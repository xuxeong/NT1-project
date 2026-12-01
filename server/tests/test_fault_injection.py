"""Fault injection contracts, isolated from developer databases."""
import asyncio
import time

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.api import faults, dispatch, vehicles, neolix
from app.main import app
from app.simulator.vehicle_sim import VehicleSimulator
from app.db.models import FaultExperimentRecord, VehicleRecord

AUTO_RECOVER = faults.auto_recover


@pytest.fixture
def experiment(monkeypatch, isolated_simulator_database):
    async def defer_automatic_recovery(experiment_id, request):
        # Manual-control tests exercise injection before an automatic attempt.
        faults.recovery_tasks.pop(experiment_id, None)
    monkeypatch.setattr(faults, "auto_recover", defer_automatic_recovery)
    monkeypatch.setattr(faults, "recovery_tasks", {})
    sim = VehicleSimulator()
    for module in (faults, dispatch, vehicles, neolix):
        monkeypatch.setattr(module, 'simulator', sim)
    monkeypatch.setattr(faults, 'db_logger', isolated_simulator_database)
    monkeypatch.setattr(faults, 'active', {})
    return sim, isolated_simulator_database


@pytest_asyncio.fixture
async def client(experiment):
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as c:
        yield c


@pytest.mark.asyncio
@pytest.mark.parametrize('body', [
    {'kind': 'unknown'}, {'kind': 'gps_error'}, {'kind': 'sensor_fault'},
    {'kind': 'network_delay', 'delay_ms': 0},
    {'kind': 'network_delay', 'delay_ms': 30001},
    {'kind': 'network_disconnect', 'vehicle_id': 'X3S1181'},
    {'kind': 'gps_error', 'vehicle_id': 'X3S1181', 'gps_offset_m': 201},
    {'kind': 'sensor_fault', 'vehicle_id': 'X3S1181', 'sensor': 'door'},
    {'kind': 'network_delay', 'extra': True},
])
async def test_invalid_input(client, body):
    assert (await client.post('/api/faults', json=body)).status_code == 422
    assert (await client.get('/api/faults')).json()['history'] == []


@pytest.mark.asyncio
async def test_disconnect_recovery_controls_and_history(client, experiment):
    row = (await client.post('/api/faults', json={'kind': 'network_disconnect'})).json()
    assert (await client.post('/api/faults', json={'kind': 'network_delay'})).status_code == 409
    for path in ('/api/vehicles', '/auth/oauth/token', '/mock/vehicles/X3S1181/pause'):
        assert (await client.get(path)).status_code == 503
    assert (await client.get('/api/vehicles', headers={'X-NT1-Control': '1'})).status_code == 200
    assert (await client.get('/api/health')).status_code == 200
    assert (await client.get('/dashboard')).status_code == 200
    assert (await client.post('/api/vehicles/reset', headers={'X-NT1-Control': '1'})).status_code == 409
    recovered = (await client.post('/api/faults/' + row['id'] + '/recover')).json()
    assert recovered['affected_requests'] == 3
    assert recovered['recovered_at_ms'] >= recovered['started_at_ms']
    assert (await client.post('/api/faults/' + row['id'] + '/recover')).json() == recovered
    assert (await client.get('/api/vehicles')).status_code == 200
    assert (await client.get('/api/faults')).json()['active'] == []
    assert (await client.post('/api/faults/missing/recover')).status_code == 404


@pytest.mark.asyncio
async def test_delay_and_early_release(client):
    row = (await client.post('/api/faults', json={'kind': 'network_delay', 'delay_ms': 150})).json()
    start = time.monotonic()
    assert (await client.get('/api/vehicles')).status_code == 200
    assert time.monotonic() - start >= .14
    await client.post('/api/faults/' + row['id'] + '/recover')
    row = (await client.post('/api/faults', json={'kind': 'network_delay', 'delay_ms': 30000})).json()
    task = asyncio.create_task(client.get('/api/vehicles'))
    await asyncio.sleep(.05)
    await client.post('/api/faults/' + row['id'] + '/recover')
    assert (await asyncio.wait_for(task, 1)).status_code == 200


@pytest.mark.asyncio
async def test_gps_only_changes_reported_coordinates(client, experiment):
    sim, logger = experiment
    v = sim.get_vehicle('X3S1181')
    original = (v.lat, v.lng)
    row = (await client.post('/api/faults', json={'kind': 'gps_error', 'vehicle_id': v.id, 'gps_offset_m': 20})).json()
    detail = (await client.get('/api/vehicles/' + v.id)).json()
    assert detail['lat'] == pytest.approx(original[0] + 20 / 111320)
    assert detail['lng'] == original[1]
    assert detail['sensors']['gnss_fix'] == 'DEGRADED'
    assert (v.lat, v.lng) == original
    with logger.session_factory() as db:
        stored = db.get(VehicleRecord, v.id)
        assert stored.lat == original[0]
    assert (await client.post('/api/faults', json={'kind': 'gps_error', 'vehicle_id': v.id})).status_code == 409
    await client.post('/api/faults/' + row['id'] + '/recover')
    assert (await client.get('/api/vehicles/' + v.id)).json()['lat'] == original[0]
    events = logger.get_event_history(vehicle_id=v.id)
    assert {'FAULT_INJECTED', 'FAULT_RECOVERED'} <= {e['event_type'] for e in events}


@pytest.mark.asyncio
@pytest.mark.parametrize('sensor', ['lidar', 'radar', 'camera', 'imu'])
async def test_sensor_pauses_and_preserves_manual_fault(client, experiment, sensor):
    sim, logger = experiment
    v = sim.get_vehicle('X3S1181')
    sim.start_dispatch_coordinate(v.id, 36.7297202, 127.4423425)
    row = (await client.post('/api/faults', json={'kind': 'sensor_fault', 'vehicle_id': v.id, 'sensor': sensor})).json()
    assert v.task.phase == 'paused' and v.speed_kmh == 0
    assert not sim.resume(v.id)
    assert not v.model_dump()['sensors'][sensor + '_ok']
    assert getattr(v.sensors, sensor + '_ok') is True
    sim.report_fault(v.id, 1, 'independent manual fault')
    await client.post('/api/faults/' + row['id'] + '/recover')
    assert v.fault_status == 1 and v.has_fault
    assert not sim.resume(v.id)
    sim.report_fault(v.id, 0)
    assert v.task.phase == 'paused'
    assert sim.resume(v.id)


@pytest.mark.asyncio
async def test_restart_closes_persisted_experiment(client, experiment):
    sim, logger = experiment
    await client.post('/api/faults', json={'kind': 'gps_error', 'vehicle_id': 'X3S1181'})
    await client.post('/api/faults', json={'kind': 'network_disconnect'})
    faults.interrupt_experiments()
    assert not faults.active
    assert sim.get_vehicle('X3S1181')._injected_gps_m == 0
    with logger.session_factory() as db:
        rows = db.query(FaultExperimentRecord).all()
        assert len(rows) == 2
        assert all(r.recovered_at_ms and r.recovery_reason == 'server_restart' for r in rows)
    assert (await client.get('/api/vehicles')).status_code == 200


@pytest.mark.asyncio
async def test_unknown_vehicle_and_history_bounds(client):
    assert (await client.post('/api/faults', json={'kind': 'gps_error', 'vehicle_id': 'missing'})).status_code == 404
    for limit in (0, 201):
        assert (await client.get('/api/faults', params={'limit': limit})).status_code == 422


def test_websocket_reports_faults_and_survives_http_disconnect(experiment, monkeypatch):
    from fastapi.testclient import TestClient
    from app import main
    sim, logger = experiment
    monkeypatch.setattr(main, 'simulator', sim)
    monkeypatch.setattr(main, 'db_logger', logger)
    with TestClient(app) as c:
        original = sim.get_vehicle('X3S1181').lat
        c.post('/api/faults', json={'kind': 'gps_error', 'vehicle_id': 'X3S1181', 'gps_offset_m': 20})
        c.post('/api/faults', json={'kind': 'sensor_fault', 'vehicle_id': 'X3S1181', 'sensor': 'camera'})
        c.post('/api/faults', json={'kind': 'network_disconnect'})
        assert c.get('/api/vehicles').status_code == 503
        with c.websocket_connect('/ws/telemetry') as ws:
            frame = ws.receive_json()
            vehicle = next(v for v in frame['vehicles'] if v['id'] == 'X3S1181')
            assert vehicle['lat'] == pytest.approx(original + 20 / 111320)
            assert vehicle['sensors']['camera_ok'] is False


@pytest.mark.asyncio
@pytest.mark.parametrize('kind', ['network_delay', 'network_disconnect', 'gps_error', 'sensor_fault'])
@pytest.mark.parametrize('mode', ['transient', 'persistent'])
async def test_condition_based_recovery(client, experiment, kind, mode):
    from starlette.requests import Request
    body = {'kind': kind, 'recovery_mode': mode, 'max_attempts': 1}
    if kind == 'network_delay':
        body['delay_ms'] = 3000
    if kind in ('gps_error', 'sensor_fault'):
        body['vehicle_id'] = 'X3S1181'
    row = (await client.post('/api/faults', json=body)).json()
    await asyncio.sleep(0)  # Complete the fixture's no-op scheduler task.
    request = Request({'type': 'http', 'app': app})
    await AUTO_RECOVER(row['id'], request)
    history = (await client.get('/api/faults')).json()['history'][0]
    check = history['last_check']
    assert check['recovered'] is (mode == 'transient')
    assert check['attempts'] == 1
    if mode == 'transient':
        assert history['recovery_reason'] == 'automatic_verified'
        assert history['status'] == 'recovered'
    else:
        assert history['recovered_at_ms'] is None
        assert check['phase'] == 'needs_inspection'
        assert row['id'] in faults.active


@pytest.mark.asyncio
async def test_sensor_recovery_fails_with_independent_fault(client, experiment):
    from starlette.requests import Request
    sim, _ = experiment
    vehicle = sim.get_vehicle('X3S1181')
    sim.report_fault(vehicle.id, 1, 'physical fault persists')
    row = (await client.post('/api/faults', json={'kind': 'sensor_fault', 'vehicle_id': vehicle.id, 'max_attempts': 1})).json()
    await asyncio.sleep(0)
    await AUTO_RECOVER(row['id'], Request({'type': 'http', 'app': app}))
    history = (await client.get('/api/faults')).json()['history'][0]
    assert history['status'] == 'active'
    assert history['last_check']['phase'] == 'needs_inspection'
    assert vehicle.fault_status == 1 and vehicle.has_fault


@pytest.mark.asyncio
async def test_removed_timer_setting_is_rejected(client):
    response = await client.post('/api/faults', json={'kind': 'network_disconnect', 'recovery_after_seconds': 10})
    assert response.status_code == 422

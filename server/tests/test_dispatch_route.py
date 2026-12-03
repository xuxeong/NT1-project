import pytest
from httpx import ASGITransport, AsyncClient

from app.api import dispatch
from app.main import app
from app.simulator.vehicle_sim import VehicleSimulator


@pytest.mark.asyncio
async def test_restored_mission_route_is_available_to_a_new_dashboard(
    isolated_simulator_database, monkeypatch,
):
    logger = isolated_simulator_database
    original = VehicleSimulator()
    vehicle_id = "X3S1181"
    plan = original.start_dispatch_coordinate(vehicle_id, 36.7297202, 127.4423425)
    original.tick_one_second()
    original.pause(vehicle_id)
    task_id = original.get_vehicle(vehicle_id).task.task_id

    restored = VehicleSimulator()
    logger.restore_or_seed_simulator(restored)
    monkeypatch.setattr(dispatch, "simulator", restored)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get(f"/api/dispatch/{vehicle_id}/route")
        assert response.status_code == 200
        data = response.json()
        assert data["task_id"] == task_id
        assert data["full_path"] == restored.coordinate_missions[vehicle_id]["path"]
        assert data["path"] == [
            {"lat": lat, "lng": lng} for lat, lng in restored.planned_path(vehicle_id)
        ]
        assert data["path"][0] != data["full_path"][0]
        assert len(data["path"]) >= 2
        assert data["path"][-1] == plan["path"][-1]
        assert restored.get_vehicle(vehicle_id).task.paused is True

        restored.stop(vehicle_id)
        # The server retains mission snapshots, but cancelled work must not be drawn.
        assert vehicle_id in restored.coordinate_missions
        empty = (await client.get(f"/api/dispatch/{vehicle_id}/route")).json()
        assert empty == {"vehicle_id": vehicle_id, "task_id": None, "path": [], "full_path": []}


@pytest.mark.asyncio
async def test_route_lookup_handles_idle_and_unknown_vehicles(monkeypatch):
    monkeypatch.setattr(dispatch, "simulator", VehicleSimulator())
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        idle = await client.get("/api/dispatch/X3S1181/route")
        assert idle.status_code == 200
        assert idle.json() == {"vehicle_id": "X3S1181", "task_id": None, "path": [], "full_path": []}
        assert (await client.get("/api/dispatch/unknown/route")).status_code == 404


@pytest.mark.asyncio
async def test_route_shrinks_without_changing_full_plan_and_clears_on_arrival(
    isolated_simulator_database, monkeypatch,
):
    sim = VehicleSimulator()
    vehicle_id = "X3S1181"
    plan = sim.start_dispatch_coordinate(vehicle_id, 36.7297202, 127.4423425)
    monkeypatch.setattr(dispatch, "simulator", sim)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        sim.tick_one_second()
        data = (await client.get(f"/api/dispatch/{vehicle_id}/route")).json()
        vehicle = sim.get_vehicle(vehicle_id)
        assert data["path"][0] == {"lat": vehicle.lat, "lng": vehicle.lng}
        assert data["path"][0] != plan["path"][0]
        assert data["path"][-1] == plan["path"][-1]
        assert data["full_path"] == plan["path"]
        for _ in range(10000):
            if vehicle.task.phase.value == "arrived":
                break
            sim.tick_one_second()
        assert vehicle.task.phase.value == "arrived"
        arrived = (await client.get(f"/api/dispatch/{vehicle_id}/route")).json()
        assert arrived["path"] == []
        assert arrived["full_path"] == []

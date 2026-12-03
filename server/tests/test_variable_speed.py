import pytest

from app.models.vehicle import TaskPhase
from app.simulator.road_network import path_length
from app.simulator.vehicle_sim import VehicleSimulator


def test_start_accelerates_and_travel_matches_reported_speed(isolated_simulator_database):
    sim = VehicleSimulator()
    vin = "X3S1181"
    sim.start_dispatch_coordinate(vin, 36.7297202, 127.4423425)
    vehicle = sim.get_vehicle(vin)
    assert vehicle.speed_kmh == 0
    previous_speed = 0
    for _ in range(3):
        before = path_length(sim.planned_path(vin))
        sim.tick_one_second()
        travelled = before - path_length(sim.planned_path(vin))
        assert previous_speed < vehicle.speed_kmh <= 15
        assert travelled == pytest.approx(vehicle.speed_kmh / 3.6, abs=0.01)
        previous_speed = vehicle.speed_kmh
    sim.pause(vin)
    position = (vehicle.lat, vehicle.lng)
    sim.tick_one_second()
    assert (vehicle.lat, vehicle.lng) == position
    assert vehicle.speed_kmh == 0
    sim.resume(vin)
    assert vehicle.speed_kmh == 0
    sim.tick_one_second()
    assert 0 < vehicle.speed_kmh <= 0.7 * 3.6 + 1e-6


def test_corner_and_destination_reduce_target_speed(monkeypatch):
    sim = VehicleSimulator()
    vin = "X3S1181"
    vehicle = sim.get_vehicle(vin)
    vehicle.speed_kmh = 15
    straight = [(36.7, 127.4), (36.701, 127.4), (36.702, 127.4)]
    monkeypatch.setattr(sim, "planned_path", lambda _: straight)
    cruise = sim._next_speed_mps(vin)
    corner = [(36.7, 127.4), (36.70001, 127.4), (36.70001, 127.401)]
    monkeypatch.setattr(sim, "planned_path", lambda _: corner)
    assert sim._next_speed_mps(vin) < cruise
    monkeypatch.setattr(sim, "planned_path", lambda _: [(36.7, 127.4), (36.70001, 127.4)])
    assert sim._next_speed_mps(vin) < cruise


def test_variable_speed_reaches_exact_destination(isolated_simulator_database):
    sim = VehicleSimulator()
    vin = "X3S1181"
    plan = sim.start_dispatch_coordinate(vin, 36.7297202, 127.4423425)
    vehicle = sim.get_vehicle(vin)
    speeds = []
    for _ in range(2000):
        sim.tick_one_second()
        speeds.append(vehicle.speed_kmh)
        if vehicle.task.phase == TaskPhase.ARRIVED:
            break
    assert vehicle.task.phase == TaskPhase.ARRIVED
    assert (vehicle.lat, vehicle.lng) == (plan["target"]["lat"], plan["target"]["lng"])
    assert vehicle.speed_kmh == 0
    assert vehicle.task.remaining_distance_m == 0
    assert max(speeds) <= 15 + 1e-6
    assert any(0 < b < a for a, b in zip(speeds, speeds[1:]))

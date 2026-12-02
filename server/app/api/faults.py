"""Local fault injection control. HTTP faults affect app traffic, not operator controls."""
import asyncio
import json
import math
import time
from typing import Literal
from uuid import uuid4

import httpx

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.responses import JSONResponse

from app.db.models import FaultExperimentRecord, FaultRecoveryCheckRecord, ClientNetworkRecoveryRecord
from app.db.repository import db_logger
from app.simulator.vehicle_sim import simulator

router = APIRouter(prefix="/faults", tags=["장애 주입 및 분석"])
active: dict[str, dict] = {}
recovery_tasks: dict[str, asyncio.Task] = {}


class FaultRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["network_delay", "network_disconnect", "gps_error", "sensor_fault"]
    vehicle_id: str | None = None
    recovery_mode: Literal["transient", "persistent", "on_reconnect"] = "transient"
    max_attempts: int = Field(3, ge=1, le=5)
    delay_ms: int = Field(3000, ge=1, le=30000)
    gps_offset_m: float = Field(20, ge=1, le=200, allow_inf_nan=False)
    sensor: Literal["lidar", "radar", "camera", "imu"] = "lidar"

    @model_validator(mode="after")
    def validate_target(self):
        if self.kind.startswith("network_") and self.vehicle_id is not None:
            raise ValueError("네트워크 장애는 앱 HTTP 전체에 적용하며 차량 ID를 지정하지 않습니다.")
        if self.kind in ("gps_error", "sensor_fault") and not self.vehicle_id:
            raise ValueError("차량 ID가 필요합니다.")
        if self.recovery_mode == "on_reconnect" and not self.kind.startswith("network_"):
            raise ValueError("앱 다시 연결 시 복구 모드는 네트워크 장애에만 사용합니다.")
        return self


def now_ms():
    return time.time_ns() // 1_000_000


def serialize(row):
    end = row.recovered_at_ms
    return {"id": row.id, "kind": row.kind, "vehicle_id": row.vehicle_id,
            "parameters": json.loads(row.parameters_json), "started_at_ms": row.started_at_ms,
            "recovered_at_ms": end, "duration_ms": max(0, (end or now_ms()) - row.started_at_ms),
            "status": "recovered" if end is not None else "active",
            "recovery_reason": row.recovery_reason, "affected_requests": row.affected_requests}


def interrupt_experiments():
    """Restart clears injected conditions; this does not assert successful app recovery."""
    db_logger.ensure_initialized()
    with db_logger.session_factory() as db:
        for row in db.query(FaultExperimentRecord).filter_by(recovered_at_ms=None).all():
            row.recovered_at_ms = now_ms()
            row.recovery_reason = "server_restart"
        db.commit()
    for task in recovery_tasks.values():
        task.cancel()
    recovery_tasks.clear()
    active.clear()
    for vehicle in simulator.get_all_vehicles():
        vehicle._injected_gps_m = 0
        vehicle._injected_sensor = None


class ClientRecoveryReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=120)
    user_id: str | None = Field(None, max_length=64)
    disconnected_at_ms: int = Field(ge=1)
    recovered_at_ms: int = Field(ge=1)
    attempts: int = Field(ge=1, le=100000)
    reason: str = Field(max_length=200)

    @model_validator(mode="after")
    def check_times(self):
        if self.recovered_at_ms < self.disconnected_at_ms:
            raise ValueError("복구 시각은 장애 감지 시각 이후여야 합니다.")
        return self


def client_recovery_dict(row):
    return {"id": row.id, "user_id": row.user_id, "disconnected_at_ms": row.disconnected_at_ms,
            "recovered_at_ms": row.recovered_at_ms, "received_at_ms": row.received_at_ms,
            "duration_ms": row.recovered_at_ms - row.disconnected_at_ms,
            "attempts": row.attempts, "reason": row.reason,
            "scope": "client_reported", "method": ("앱에서 차량·작업·알림 조회 후 동기화 완료 보고" if row.user_id else "로그인 전 앱에서 차량 조회 경로 정상 응답 확인")}


@router.post("/client-recoveries")
async def record_client_recovery(report: ClientRecoveryReport):
    db_logger.ensure_initialized()
    with db_logger.session_factory() as db:
        row = db.get(ClientNetworkRecoveryRecord, report.id)
        if row is None:
            row = ClientNetworkRecoveryRecord(**report.model_dump(), received_at_ms=now_ms())
            db.add(row)
            db.commit()
        return {"ok": True, "recovery": client_recovery_dict(row)}


@router.get("/client-recoveries")
async def get_client_recoveries(limit: int = Query(50, ge=1, le=200)):
    db_logger.ensure_initialized()
    with db_logger.session_factory() as db:
        rows = db.query(ClientNetworkRecoveryRecord).order_by(ClientNetworkRecoveryRecord.received_at_ms.desc()).limit(limit).all()
        return {"recoveries": [client_recovery_dict(row) for row in rows]}


@router.get("")
async def list_faults(limit: int = Query(50, ge=1, le=200)):
    db_logger.ensure_initialized()
    with db_logger.session_factory() as db:
        rows = db.query(FaultExperimentRecord).order_by(FaultExperimentRecord.started_at_ms.desc()).limit(limit).all()
        history = []
        for row in rows:
            item = serialize(row)
            check = db.query(FaultRecoveryCheckRecord).filter_by(experiment_id=row.id).order_by(FaultRecoveryCheckRecord.id.desc()).first()
            item["last_check"] = json.loads(check.result_json) if check else None
            history.append(item)
        return {"active": list(active.values()), "history": history,
                "analysis_scope": "최근 이력의 지속 시간·영향 요청 수. 해제는 앱 복구 성공 판정이 아닙니다."}


@router.post("", status_code=201)
async def inject_fault(req: FaultRequest, request: Request):
    vehicle = simulator.get_vehicle(req.vehicle_id) if req.vehicle_id else None
    if req.vehicle_id and vehicle is None:
        raise HTTPException(404, "차량을 찾을 수 없습니다.")
    # 같은 대상/종류는 중첩하지 않습니다. 네트워크 지연·단절도 동시 주입하지 않습니다.
    if any((item["kind"].startswith("network_") and req.kind.startswith("network_")) or
           (item["kind"] == req.kind and item["vehicle_id"] == req.vehicle_id)
           for item in active.values()):
        raise HTTPException(409, "같은 대상의 장애를 먼저 해제하세요.")
    db_logger.ensure_initialized()
    with db_logger.session_factory() as db:
        row = FaultExperimentRecord(id=str(uuid4()), kind=req.kind, vehicle_id=req.vehicle_id,
                                    parameters_json=req.model_dump_json(), started_at_ms=now_ms(), affected_requests=0)
        db.add(row)
        db.commit()
        item = serialize(row)
    active[item["id"]] = item
    if vehicle:
        if req.kind == "gps_error":
            vehicle._injected_gps_m = req.gps_offset_m
        else:
            if vehicle.task and vehicle.task.phase == "driving":
                simulator.pause(vehicle.id)
            vehicle._injected_sensor = req.sensor
        db_logger.log_event(vehicle, "FAULT_INJECTED", json.dumps(item, ensure_ascii=False),
                            task_id=vehicle.task.task_id if vehicle.task else None)
    if req.recovery_mode != "on_reconnect":
        task = asyncio.create_task(auto_recover(item["id"], request))
        recovery_tasks[item["id"]] = task
    return item


@router.post("/{experiment_id}/recover")
async def recover_fault(experiment_id: str):
    return finish_recovery(experiment_id, "manual")


def finish_recovery(experiment_id: str, reason: str):
    db_logger.ensure_initialized()
    with db_logger.session_factory() as db:
        row = db.get(FaultExperimentRecord, experiment_id)
        if row is None:
            raise HTTPException(404, "장애 실험을 찾을 수 없습니다.")
        if row.recovered_at_ms is not None:
            return serialize(row)
        row.recovered_at_ms = now_ms()
        row.recovery_reason = reason
        db.commit()
        result = serialize(row)
    active.pop(experiment_id, None)
    timer = recovery_tasks.pop(experiment_id, None)
    if timer is not None and timer is not asyncio.current_task():
        timer.cancel()
    vehicle = simulator.get_vehicle(result["vehicle_id"]) if result["vehicle_id"] else None
    if vehicle:
        if result["kind"] == "gps_error":
            vehicle._injected_gps_m = 0
        elif result["kind"] == "sensor_fault":
            vehicle._injected_sensor = None
        db_logger.log_event(vehicle, "FAULT_RECOVERED", json.dumps(result, ensure_ascii=False),
                            task_id=vehicle.task.task_id if vehicle.task else None)
    return result


def save_check(result):
    with db_logger.session_factory() as db:
        db.add(FaultRecoveryCheckRecord(experiment_id=result["experiment_id"], checked_at_ms=result["checked_at_ms"],
                                       result_json=json.dumps(result, ensure_ascii=False)))
        db.commit()
    return result


def get_experiment(experiment_id):
    db_logger.ensure_initialized()
    with db_logger.session_factory() as db:
        row = db.get(FaultExperimentRecord, experiment_id)
        if row is None:
            raise HTTPException(404, "장애 실험을 찾을 수 없습니다.")
        return serialize(row)


async def observe_condition(item, request):
    """Read current behavior without changing the injected condition."""
    if item["kind"].startswith("network_"):
        started = time.monotonic()
        try:
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=request.app), base_url="http://recovery-check") as client:
                response = await asyncio.wait_for(client.get("/api/vehicles"), timeout=1.0)
            elapsed = round((time.monotonic() - started) * 1000)
            healthy = response.status_code == 200 and isinstance(response.json(), list) and elapsed < 1000
            return healthy, f"앱용 HTTP 경로: HTTP {response.status_code}, {elapsed}ms (정상 기준 1초 미만). 서버 내부 검사이며 앱 재연결 검사는 아닙니다."
        except (TimeoutError, httpx.HTTPError, ValueError) as exc:
            return False, "정상 응답 없음: " + type(exc).__name__
    vehicle = simulator.get_vehicle(item["vehicle_id"])
    if vehicle is None:
        return False, "차량 없음"
    data = vehicle.model_dump(mode="json")
    if item["kind"] == "gps_error":
        sensors = data["sensors"]
        offset = abs(data["lat"] - vehicle.lat) * 111320
        healthy = (vehicle.sensors_available and math.isfinite(data["lat"]) and math.isfinite(data["lng"])
                   and -90 <= data["lat"] <= 90 and -180 <= data["lng"] <= 180
                   and offset < 1 and sensors["accuracy_m"] <= 5 and sensors["satellites"] >= 4
                   and sensors["gnss_fix"] == "RTK FIX")
        return healthy, f"위치 재수신: 오차 {offset:.2f}m, 정확도 {sensors['accuracy_m']}m, GNSS {sensors['gnss_fix']}, 위성 {sensors['satellites']}개"
    sensor = item["parameters"]["sensor"]
    healthy = vehicle.sensors_available and data["sensors"][sensor + "_ok"] and not vehicle.has_fault
    return bool(healthy), f"센서 상태 재조회: {sensor} 정상={data['sensors'][sensor + '_ok']}, 잔여 고장={vehicle.has_fault}"


def apply_simulated_recovery(item):
    """Reset a transient fault in the simulator adapter, never a physical device."""
    if item["parameters"].get("recovery_mode", "transient") == "persistent":
        return "지속 장애: 재연결/초기화 요청에 응답하지 않는 상황 재현"
    if item["kind"].startswith("network_"):
        active[item["id"]]["transport_reset"] = True
        return "가상 통신 채널 재연결 후 읽기 전용 상태 조회 재시도 (배차 명령 재전송 없음)"
    vehicle = simulator.get_vehicle(item["vehicle_id"])
    if vehicle is None:
        return "차량이 없어 초기화할 수 없음"
    if item["kind"] == "gps_error":
        vehicle._injected_gps_m = 0
        return "가상 GNSS 수신기 초기화 후 시뮬레이터의 현재 위치 데이터를 재수신"
    vehicle._injected_sensor = None
    return "가상 센서 드라이버 초기화 후 상태 재조회 (기존 센서값·수동 고장은 수정하지 않음)"


def restore_injection(item):
    if item["id"] not in active:
        return
    active[item["id"]].pop("transport_reset", None)
    vehicle = simulator.get_vehicle(item["vehicle_id"]) if item["vehicle_id"] else None
    if vehicle:
        if item["kind"] == "gps_error":
            vehicle._injected_gps_m = item["parameters"]["gps_offset_m"]
        elif item["kind"] == "sensor_fault":
            vehicle._injected_sensor = item["parameters"]["sensor"]


class NetworkReconnectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    trigger: Literal["client_reconnect_button", "client_idle_timeout"] = "client_reconnect_button"


@router.post("/network/reconnect")
async def reconnect_from_app(request: Request, options: NetworkReconnectRequest | None = None):
    """Start a simulated channel recovery only when explicitly requested by the app."""
    item = next((value for value in active.values() if value["kind"].startswith("network_")), None)
    if item is None:
        return {"attempted": False, "check": None, "detail": "주입된 네트워크 장애 없음. 실제 조회로 연결 상태를 확인하세요."}
    experiment_id = item["id"]
    if experiment_id in recovery_tasks:
        raise HTTPException(409, "서버가 이미 복구를 시도하고 있습니다. 잠시 후 다시 확인하세요.")
    recovery_tasks[experiment_id] = asyncio.current_task()
    await auto_recover(experiment_id, request, trigger=options.trigger if options else "client_reconnect_button")
    with db_logger.session_factory() as db:
        record = db.query(FaultRecoveryCheckRecord).filter_by(experiment_id=experiment_id).order_by(FaultRecoveryCheckRecord.id.desc()).first()
        check = json.loads(record.result_json) if record else None
    return {"attempted": True, "experiment_id": experiment_id, "check": check}


@router.post("/{experiment_id}/verify")
async def verify_recovery(experiment_id: str, request: Request):
    item = get_experiment(experiment_id)
    healthy, detail = await observe_condition(item, request)
    released = item["status"] == "recovered"
    return save_check({"experiment_id": experiment_id, "checked_at_ms": now_ms(),
                       "recovered": bool(released and healthy), "phase": "verified",
                       "method": "현재 정상 상태 재확인 (장애 상태를 변경하지 않음)",
                       "steps": [{"step": "복구 완료 기록", "passed": released, "detail": item["recovery_reason"] or "아직 복구되지 않음"},
                                 {"step": "정상 여부 검사", "passed": healthy, "detail": detail}],
                       "scope": "server_simulation", "recovery_reason": item["recovery_reason"]})


@router.post("/{experiment_id}/retry")
async def retry_recovery(experiment_id: str, request: Request):
    item = get_experiment(experiment_id)
    if item["status"] == "recovered":
        raise HTTPException(409, "이미 종료된 실험입니다. 복구 확인을 사용하세요.")
    if experiment_id in recovery_tasks:
        raise HTTPException(409, "복구 시도 중입니다.")
    recovery_tasks[experiment_id] = asyncio.create_task(auto_recover(experiment_id, request))
    return {"ok": True, "message": "복구 재시도를 시작했습니다."}


async def auto_recover(experiment_id: str, request: Request, trigger: str = "automatic"):
    item = get_experiment(experiment_id)
    steps = []
    attempts = 0
    try:
        healthy, detail = await observe_condition(item, request)
        steps.append({"step": "장애 감지", "passed": not healthy, "detail": detail})
        detected = not healthy
        for attempt in range(1, item["parameters"].get("max_attempts", 3) + 1):
            if experiment_id not in active:
                return
            attempts = attempt
            action = apply_simulated_recovery(item) if detected else "감지 임계값 내 상태이므로 이상이 없는지 재확인"
            steps.append({"step": f"복구 시도 {attempt}", "passed": True, "detail": action})
            healthy, detail = await observe_condition(item, request)
            if healthy:
                # 두 번 연속 정상 응답을 확인한 뒤에만 완료 기록을 남깁니다.
                healthy, confirmation = await observe_condition(item, request)
                detail += "; 재확인: " + confirmation
            steps.append({"step": f"시도 {attempt} 결과", "passed": bool(healthy), "detail": detail})
            if healthy:
                finish_recovery(experiment_id, "automatic_verified" if detected else "no_fault_detected")
                save_check({"experiment_id": experiment_id, "checked_at_ms": now_ms(),
                            "recovered": True, "phase": "recovered", "attempts": attempts,
                            "method": action, "steps": steps, "scope": "server_simulation", "trigger": trigger,
                            "recovery_reason": "automatic_verified" if detected else "no_fault_detected"})
                return
            restore_injection(item)
            save_check({"experiment_id": experiment_id, "checked_at_ms": now_ms(),
                        "recovered": False, "phase": "retrying", "attempts": attempts,
                        "method": action, "steps": list(steps), "scope": "server_simulation", "trigger": trigger})
            if attempt < item["parameters"].get("max_attempts", 3):
                await asyncio.sleep(1)  # 재시도 간격이며 자동 해제 시간이 아닙니다.
        save_check({"experiment_id": experiment_id, "checked_at_ms": now_ms(),
                    "recovered": False, "phase": "needs_inspection", "attempts": attempts,
                    "method": "재시도 한도 초과: 장애 유지, 원인 점검 필요", "steps": steps,
                    "scope": "server_simulation", "trigger": trigger})
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        restore_injection(item)
        save_check({"experiment_id": experiment_id, "checked_at_ms": now_ms(), "recovered": False,
                    "phase": "needs_inspection", "attempts": attempts, "method": "복구 처리 중 오류: " + type(exc).__name__,
                    "steps": steps, "scope": "server_simulation", "trigger": trigger})
    finally:
        recovery_tasks.pop(experiment_id, None)


async def stop_recovery_tasks():
    tasks = list(recovery_tasks.values())
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
    recovery_tasks.clear()


class FaultHTTPMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        headers = dict(scope.get("headers", []))
        targeted = (path.startswith(("/api/vehicles", "/api/dispatch", "/api/managers", "/mock/", "/openapi-server/", "/auth/")))
        if scope["type"] != "http" or not targeted or headers.get(b"x-nt1-control") == b"1":
            return await self.app(scope, receive, send)
        experiment = next((i for i in active.values() if i["kind"].startswith("network_")), None)
        if experiment and not experiment.get("transport_reset", False):
            with db_logger.session_factory() as db:
                row = db.get(FaultExperimentRecord, experiment["id"])
                row.affected_requests += 1
                db.commit()
            if experiment["kind"] == "network_disconnect":
                return await JSONResponse({"detail": "통신 단절 주입", "code": "INJECTED_DISCONNECT"},
                                          status_code=503, headers={"Retry-After": "1"})(scope, receive, send)
            # 해제 시 대기 요청도 깨어납니다. 명령을 중복 실행하거나 재전송하지 않습니다.
            deadline = asyncio.get_running_loop().time() + experiment["parameters"]["delay_ms"] / 1000
            while experiment["id"] in active and not experiment.get("transport_reset", False) and asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(min(0.1, max(0, deadline - asyncio.get_running_loop().time())))
        await self.app(scope, receive, send)

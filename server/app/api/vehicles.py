from typing import List
from fastapi import APIRouter, HTTPException, Query
from app.models.vehicle import VehicleState
from app.models.dispatch import ControlRequest, CommandResponse
from app.models.history import UnifiedHistoryResponse
from app.simulator.vehicle_sim import simulator
from app.db.repository import db_logger

router = APIRouter(prefix="/vehicles", tags=["Vehicles (차량 조회 및 제어)"])


@router.get("", response_model=List[VehicleState], summary="전체 가상 차량 목록 및 실시간 상태 조회")
async def get_vehicles(
    user_id: str | None = Query(None, description="담당자 계정 ID 필터. 전달 시 해당 담당자에게 할당된 차량만 반환"),
):
    """전체 차량(정차·전원 OFF·오프라인 포함)의 상태를 조회합니다.

    remaining_range_km은 배터리 기반 예상 거리이며 목적지까지의 거리가 아닙니다.
    sensors_available=false이면 센서 수치는 표시하지 않습니다.
    완료된 task도 다음 배차까지 phase=arrived로 유지하며 시작·도착 시각(ms)을 제공합니다.
    """
    vehicles = simulator.get_all_vehicles()
    if user_id and user_id.strip():
        mgr = db_logger.get_manager(user_id.strip())
        if mgr is not None:
            allowed = set(mgr["assigned_vehicle_ids"])
            vehicles = [v for v in vehicles if v.id in allowed]
    return vehicles


@router.get("/history", response_model=UnifiedHistoryResponse, summary="차량 최신 상태·배차·이벤트 통합 조회")
async def get_unified_history(
    vehicle_id: str | None = Query(None, description="차량 ID 필터. 생략하면 전체 차량"),
    limit: int = Query(50, ge=1, le=200, description="차량별 최신 배차 수 및 작업 없는 이벤트 수에 각각 적용"),
):
    """차량별 DB 최신 상태와 배차 목록, 각 배차의 전체 이벤트를 함께 반환합니다.

    latest_state는 실시간 시뮬레이터 값이 아닌 마지막 DB 저장값입니다.
    최신 상태가 없는 과거 차량도 포함하며 latest_state는 null입니다.
    기존 작업 ID 없는 이벤트는 추정 연결하지 않고 unassigned_events에 반환합니다.
    현재 메모리에 없는 차량도 저장된 이력이 있으면 조회하며 이력이 없으면 빈 배열입니다.
    기존 개별 이력 API도 유지합니다. 인증은 기존 관제 API와 동일하게 적용하지 않습니다.
    """
    return {"ok": True, **db_logger.get_unified_history(vehicle_id=vehicle_id, limit=limit)}


@router.get("/history/missions", summary="전체 또는 차량별 배차 작업(Mission) DB 이력 조회")
async def get_mission_history(
    vehicle_id: str | None = Query(None, description="특정 차량 ID 필터 (생략 시 전체 차량)"),
    limit: int = Query(50, ge=1, le=200),
):
    """PostgreSQL/SQLite DB에 영구 적재된 배차 작업(생성·일시정지·완료·취소) 이력을 조회합니다."""
    return {"ok": True, "missions": db_logger.get_mission_history(vehicle_id=vehicle_id, limit=limit)}


@router.get("/history/events", summary="전체 또는 차량별 상태·제어 이벤트 감사 로그 DB 조회")
async def get_event_history(
    vehicle_id: str | None = Query(None, description="특정 차량 ID 필터 (생략 시 전체 차량)"),
    limit: int = Query(50, ge=1, le=200),
):
    """PostgreSQL/SQLite DB에 영구 적재된 차량 이벤트(배차, 일시정지, 재개, 도착, 취소, 전원, 고장신고) 로그를 조회합니다."""
    return {"ok": True, "events": db_logger.get_event_history(vehicle_id=vehicle_id, limit=limit)}


@router.post("/reset", summary="시뮬레이터 및 DB 차량·작업 상태 초기화")
async def reset_vehicles_state():
    """모든 가상 차량의 위치·배터리·고장 상태와 DB 배차 이력을 초기 출발 상태로 리셋합니다."""
    from app.api.faults import active
    if active:
        raise HTTPException(409, detail="장애 주입을 모두 해제한 후 초기화하세요.")
    db_logger.reset_all_state(simulator)
    return {"ok": True, "message": "가상 차량 및 DB 작업 이력이 초기 상태로 리셋되었습니다."}


@router.get("/{vehicle_id}", response_model=VehicleState, summary="특정 가상 차량 상세 상태 조회")
async def get_vehicle(vehicle_id: str):
    """차량 ID·AOI·속도(km/h)·기어·배터리(%)·방위각(도)·예상 거리(km)와
    sensors, specifications 및 작업 상태를 동일한 차량 모델에서 제공합니다.
    완료 후 task.started_at_ms와 arrived_at_ms는 다음 배차까지 보존됩니다.
    """
    v = simulator.get_vehicle(vehicle_id)
    if not v:
        raise HTTPException(status_code=404, detail=f"차량 {vehicle_id}을 찾을 수 없습니다.")
    return v


@router.post("/{vehicle_id}/control", response_model=CommandResponse, summary="차량 전원 제어")
async def control_vehicle(vehicle_id: str, req: ControlRequest):
    vehicle = simulator.get_vehicle(vehicle_id)
    if vehicle is None:
        raise HTTPException(status_code=404, detail=f"차량 {vehicle_id}을 찾을 수 없습니다.")
    if req.power is False and vehicle.speed_kmh != 0:
        raise HTTPException(status_code=409, detail="정차 후 전원을 끌 수 있습니다.")
    ok = simulator.control(vehicle_id, power=req.power)
    if not ok:
        raise HTTPException(status_code=404, detail=f"차량 {vehicle_id} 제어 실패")
    return CommandResponse(ok=True, message="차량 전원 제어 명령이 처리되었습니다.", vehicle_id=vehicle_id)

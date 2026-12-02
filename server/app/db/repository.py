"""Repository helper that safely persists vehicle states, missions, and events to PostgreSQL/SQLite."""
import json
from datetime import datetime, timezone
from typing import List, Optional
from sqlalchemy.orm import sessionmaker

from app.db.database import SessionLocal, init_db
from app.db.models import (
    AoiRegionRecord,
    ManagerAccountRecord,
    ManagerNotificationRecord,
    MissionRecord,
    PoiStopRecord,
    VehicleEventRecord,
    VehicleRecord,
    utc_now,
)
from app.models.route import AoiRegion, Stop
from app.models.vehicle import Gear, TaskPhase, TaskStatus, VehicleState, VehicleTask
from app.simulator.road_network import path_length, road_path

DEFAULT_MANAGER_ACCOUNTS = [
    {
        "user_id": "manager1",
        "password": "1234",
        "name": "김관제 (1호차 담당)",
        "phone": "010-1111-2222",
        "role": "manager",
        "assigned_aoi": "C-Track 오창",
        "assigned_vehicles_csv": "X3S1181",
    },
    {
        "user_id": "manager2",
        "password": "1234",
        "name": "이순찰 (2호차 담당)",
        "phone": "010-3333-4444",
        "role": "manager",
        "assigned_aoi": "C-Track 오창",
        "assigned_vehicles_csv": "X3S1182",
    },
    {
        "user_id": "admin",
        "password": "1234",
        "name": "최총괄 (전체 관제)",
        "phone": "010-9999-0000",
        "role": "admin",
        "assigned_aoi": "C-Track 오창",
        "assigned_vehicles_csv": "X3S1181,X3S1182",
    },
]


def _timestamp_ms(value: datetime) -> int:
    """SQLite에서 시간대가 생략된 저장 시각도 UTC로 해석합니다."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return int(round(value.timestamp() * 1000))


class DatabaseLogger:
    """시뮬레이터 상태 변화와 배차 작업·이벤트 이력을 DB에 영구 적재하는 리포지토리."""

    def __init__(self, session_factory: sessionmaker = SessionLocal):
        self.session_factory = session_factory
        self._initialized = False

    def ensure_initialized(self) -> None:
        if not self._initialized:
            init_db(target_engine=self.session_factory.kw.get("bind"))
            self._initialized = True
        self.ensure_default_managers()

    def ensure_default_managers(self) -> None:
        """회원가입 없이 로그인할 수 있도록 DB에 가상 담당자 계정 초기 데이터를 적재합니다."""
        try:
            with self.session_factory() as db:
                if db.query(ManagerAccountRecord).count() > 0:
                    return
                for item in DEFAULT_MANAGER_ACCOUNTS:
                    db.add(ManagerAccountRecord(**item))
                db.commit()
        except Exception as exc:
            print(f"[DB Warning] ensure_default_managers 실패: {exc}")

    @staticmethod
    def _manager_to_dict(record: ManagerAccountRecord) -> dict:
        vehicles = [v.strip() for v in (record.assigned_vehicles_csv or "").split(",") if v.strip()]
        return {
            "user_id": record.user_id,
            "name": record.name,
            "phone": record.phone,
            "role": record.role,
            "assigned_aoi": record.assigned_aoi,
            "assigned_vehicle_ids": vehicles,
            "updated_at": record.updated_at.isoformat() if record.updated_at else None,
        }

    def authenticate_manager(self, user_id: str, password: str) -> Optional[dict]:
        """DB에 저장된 가상 담당자 계정으로 로그인을 검증합니다."""
        self.ensure_initialized()
        with self.session_factory() as db:
            record = db.query(ManagerAccountRecord).filter(ManagerAccountRecord.user_id == user_id).first()
            if record is None or record.password != password:
                return None
            return self._manager_to_dict(record)

    def get_manager(self, user_id: str) -> Optional[dict]:
        self.ensure_initialized()
        with self.session_factory() as db:
            record = db.query(ManagerAccountRecord).filter(ManagerAccountRecord.user_id == user_id).first()
            return self._manager_to_dict(record) if record else None

    def list_managers(self) -> List[dict]:
        self.ensure_initialized()
        with self.session_factory() as db:
            rows = db.query(ManagerAccountRecord).order_by(ManagerAccountRecord.user_id).all()
            return [self._manager_to_dict(r) for r in rows]

    def update_manager_contact(
        self,
        user_id: str,
        name: Optional[str] = None,
        phone: Optional[str] = None,
        assigned_aoi: Optional[str] = None,
        assigned_vehicle_ids: Optional[List[str]] = None,
    ) -> Optional[dict]:
        """담당자 연락처(전화번호·이름) 및 할당 차량·AOI 구역을 수정합니다."""
        self.ensure_initialized()
        with self.session_factory() as db:
            record = db.query(ManagerAccountRecord).filter(ManagerAccountRecord.user_id == user_id).first()
            if record is None:
                return None
            if name is not None and name.strip():
                record.name = name.strip()
            if phone is not None and phone.strip():
                record.phone = phone.strip()
            if assigned_aoi is not None and assigned_aoi.strip():
                record.assigned_aoi = assigned_aoi.strip()
            if assigned_vehicle_ids is not None:
                record.assigned_vehicles_csv = ",".join(v.strip() for v in assigned_vehicle_ids if v.strip())
            record.updated_at = utc_now()
            db.commit()
            db.refresh(record)
            return self._manager_to_dict(record)

    @staticmethod
    def _to_utc_iso(dt: Optional[datetime]) -> Optional[str]:
        if dt is None:
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        else:
            dt = dt.astimezone(timezone.utc)
        return dt.isoformat().replace("+00:00", "Z")

    @classmethod
    def _notification_to_dict(cls, r: ManagerNotificationRecord) -> dict:
        sender = (
            {
                "user_id": r.sender_user_id,
                "name": r.sender_name or "",
                "phone": r.sender_phone or "",
            }
            if r.sender_user_id
            else None
        )
        return {
            "id": r.id,
            "user_id": r.user_id,
            "manager_name": r.manager_name,
            "contact_phone": r.contact_phone,
            "vehicle_id": r.vehicle_id,
            "trigger_type": r.trigger_type,
            "sender": sender,
            "message": r.message,
            "created_at": cls._to_utc_iso(r.created_at),
        }

    def notify_vehicle_managers(
        self,
        v: VehicleState,
        trigger_type: str,
        reason_detail: str,
        target_user_id: Optional[str] = None,
        sender_user_id: Optional[str] = None,
    ) -> List[dict]:
        """차량 출발(DEPARTED)·도착(ARRIVED)·고장(FAULT_REPORT) 발생 시 담당자 연락처로 알림을 발송·기록합니다.

        - target_user_id가 지정되고 DB에 존재하는 계정이면 해당 담당자 1명에게만 발송합니다.
        - target_user_id가 생략되었거나 없는 ID이면 해당 차량에 할당된 담당자 전원에게 발송합니다.
        """
        self.ensure_initialized()
        sent: List[dict] = []
        try:
            with self.session_factory() as db:
                sender_mgr = None
                clean_sender = (sender_user_id or "").strip()
                if clean_sender:
                    sender_mgr = (
                        db.query(ManagerAccountRecord)
                        .filter(ManagerAccountRecord.user_id == clean_sender)
                        .first()
                    )

                recipients: List[ManagerAccountRecord] = []
                clean_target = (target_user_id or "").strip()
                if clean_target:
                    target_mgr = (
                        db.query(ManagerAccountRecord)
                        .filter(ManagerAccountRecord.user_id == clean_target)
                        .first()
                    )
                    if target_mgr is not None:
                        recipients = [target_mgr]

                if not recipients:
                    managers = db.query(ManagerAccountRecord).order_by(ManagerAccountRecord.user_id).all()
                    for mgr in managers:
                        assigned_vins = {
                            vin.strip() for vin in (mgr.assigned_vehicles_csv or "").split(",") if vin.strip()
                        }
                        if v.id in assigned_vins:
                            recipients.append(mgr)

                prefix = (
                    "[출발 알림]"
                    if trigger_type == "DEPARTED"
                    else "[도착 알림]"
                    if trigger_type == "ARRIVED"
                    else "[차량 이상 긴급 알림]"
                )
                for mgr in recipients:
                    msg = f"{prefix} {mgr.name}({mgr.phone})님, 담당 차량 {v.name}({v.id}): {reason_detail}"
                    notif = ManagerNotificationRecord(
                        user_id=mgr.user_id,
                        manager_name=mgr.name,
                        contact_phone=mgr.phone,
                        vehicle_id=v.id,
                        trigger_type=trigger_type,
                        sender_user_id=sender_mgr.user_id if sender_mgr else None,
                        sender_name=sender_mgr.name if sender_mgr else None,
                        sender_phone=sender_mgr.phone if sender_mgr else None,
                        message=msg,
                    )
                    db.add(notif)
                    db.flush()
                    sent.append(self._notification_to_dict(notif))
                db.commit()
        except Exception as exc:
            print(f"[DB Warning] notify_vehicle_managers 실패: {exc}")
        return sent

    def get_manager_notifications(
        self,
        user_id: Optional[str] = None,
        vehicle_id: Optional[str] = None,
        limit: int = 50,
    ) -> List[dict]:
        """발송된 담당자 연락처 알림 내역을 최신순으로 조회합니다."""
        self.ensure_initialized()
        with self.session_factory() as db:
            q = db.query(ManagerNotificationRecord)
            if user_id:
                q = q.filter(ManagerNotificationRecord.user_id == user_id)
            if vehicle_id:
                q = q.filter(ManagerNotificationRecord.vehicle_id == vehicle_id)
            rows = q.order_by(ManagerNotificationRecord.id.desc()).limit(limit).all()
            return [self._notification_to_dict(r) for r in rows]

    def sync_vehicle(self, v: VehicleState) -> None:
        """차량 최신 상태를 vehicles 테이블에 Upsert합니다."""
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                record = db.query(VehicleRecord).filter(VehicleRecord.id == v.id).first()
                if record is None:
                    record = VehicleRecord(
                        id=v.id,
                        name=v.name,
                        aoi=v.aoi,
                        power=v.power,
                        online=v.online,
                        lat=v.lat,
                        lng=v.lng,
                        heading=v.heading,
                        speed_kmh=v.speed_kmh,
                        gear=v.gear.value if hasattr(v.gear, "value") else str(v.gear),
                        battery=v.battery,
                        fault_status=v.fault_status,
                        fault_reason=v.fault_reason,
                        fault_reported_at_ms=v.fault_reported_at_ms,
                    )
                    db.add(record)
                else:
                    record.name = v.name
                    record.aoi = v.aoi
                    record.power = v.power
                    record.online = v.online
                    record.lat = v.lat
                    record.lng = v.lng
                    record.heading = v.heading
                    record.speed_kmh = v.speed_kmh
                    record.gear = v.gear.value if hasattr(v.gear, "value") else str(v.gear)
                    record.battery = v.battery
                    record.fault_status = v.fault_status
                    record.fault_reason = v.fault_reason
                    record.fault_reported_at_ms = v.fault_reported_at_ms
                    record.updated_at = utc_now()
                db.commit()
        except Exception as exc:
            print(f"[DB Warning] sync_vehicle 실패: {exc}")

    def log_mission_start(
        self,
        v: VehicleState,
        task_id: str,
        kind: str,
        target_lat: float,
        target_lng: float,
        target_name: str,
        distance_m: float,
        notify_user_id: Optional[str] = None,
        dispatcher_user_id: Optional[str] = None,
    ) -> None:
        """새 배차 작업 시작 시 mission_logs 및 vehicle_event_logs에 기록합니다."""
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                mission = MissionRecord(
                    task_id=task_id,
                    vehicle_id=v.id,
                    kind=kind,
                    start_lat=v.lat,
                    start_lng=v.lng,
                    target_lat=target_lat,
                    target_lng=target_lng,
                    target_name=target_name,
                    total_distance_m=round(distance_m, 1),
                    mission_status=1,
                    notify_user_id=notify_user_id,
                    dispatcher_user_id=dispatcher_user_id,
                    created_at=(
                        datetime.fromtimestamp(v.task.started_at_ms / 1000, timezone.utc)
                        if v.task and v.task.task_id == task_id else utc_now()
                    ),
                )
                db.add(mission)
                db.add(
                    VehicleEventRecord(
                        vehicle_id=v.id,
                        event_type="DISPATCH_START",
                        task_id=task_id,
                        lat=v.lat,
                        lng=v.lng,
                        battery=v.battery,
                        detail=f"배차 시작: {target_name} ({target_lat:.6f}, {target_lng:.6f}), 거리 {distance_m:.1f}m",
                    )
                )
                db.commit()
            self.sync_vehicle(v)
        except Exception as exc:
            print(f"[DB Warning] log_mission_start 실패: {exc}")

    def update_mission_status(
        self,
        v: VehicleState,
        task_id: Optional[str],
        mission_status: int,
        event_type: str,
        detail: str,
    ) -> None:
        """배차 작업 상태(1: 주행, 2: 일시정지, 3: 완료, 4: 취소)를 갱신하고 이벤트 로그를 남깁니다."""
        # 현재 작업이 없는 요청으로 과거의 마지막 작업을 갱신하지 않습니다.
        if not task_id:
            return
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                query = db.query(MissionRecord).filter(MissionRecord.vehicle_id == v.id)
                record = query.filter(MissionRecord.task_id == task_id).first()
                if record is not None:
                    record.mission_status = mission_status
                    record.updated_at = utc_now()
                    if mission_status == 3 and v.task and v.task.task_id == task_id and v.task.arrived_at_ms is not None:
                        record.updated_at = datetime.fromtimestamp(v.task.arrived_at_ms / 1000, timezone.utc)
                db.add(
                    VehicleEventRecord(
                        vehicle_id=v.id,
                        event_type=event_type,
                        task_id=task_id,
                        lat=v.lat,
                        lng=v.lng,
                        battery=v.battery,
                        detail=detail,
                    )
                )
                db.commit()
            self.sync_vehicle(v)
        except Exception as exc:
            print(f"[DB Warning] update_mission_status 실패: {exc}")

    def log_event(self, v: VehicleState, event_type: str, detail: str, task_id: str | None = None) -> None:
        """전원 제어, 고장 신고/해제 등 일반 차량 이벤트를 기록합니다."""
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                db.add(
                    VehicleEventRecord(
                        vehicle_id=v.id,
                        event_type=event_type,
                        task_id=task_id,
                        lat=v.lat,
                        lng=v.lng,
                        battery=v.battery,
                        detail=detail,
                    )
                )
                db.commit()
            self.sync_vehicle(v)
        except Exception as exc:
            print(f"[DB Warning] log_event 실패: {exc}")

    def get_mission_history(self, vehicle_id: Optional[str] = None, limit: int = 50) -> List[dict]:
        """저장된 배차 작업 이력을 최신순으로 조회합니다."""
        self.ensure_initialized()
        with self.session_factory() as db:
            q = db.query(MissionRecord)
            if vehicle_id:
                q = q.filter(MissionRecord.vehicle_id == vehicle_id)
            rows = q.order_by(MissionRecord.id.desc()).limit(limit).all()
            return [
                {
                    "id": r.id,
                    "task_id": r.task_id,
                    "vehicle_id": r.vehicle_id,
                    "kind": r.kind,
                    "start": {"lat": r.start_lat, "lng": r.start_lng},
                    "target": {"lat": r.target_lat, "lng": r.target_lng, "name": r.target_name},
                    "total_distance_m": r.total_distance_m,
                    "mission_status": r.mission_status,
                    "created_at": r.created_at.isoformat() if r.created_at else None,
                    "updated_at": r.updated_at.isoformat() if r.updated_at else None,
                }
                for r in rows
            ]

    def get_event_history(self, vehicle_id: Optional[str] = None, limit: int = 50) -> List[dict]:
        """저장된 차량 이벤트 감사 로그를 최신순으로 조회합니다."""
        self.ensure_initialized()
        with self.session_factory() as db:
            q = db.query(VehicleEventRecord)
            if vehicle_id:
                q = q.filter(VehicleEventRecord.vehicle_id == vehicle_id)
            rows = q.order_by(VehicleEventRecord.id.desc()).limit(limit).all()
            return [
                {
                    "id": r.id,
                    "vehicle_id": r.vehicle_id,
                    "event_type": r.event_type,
                    "task_id": r.task_id,
                    "lat": r.lat,
                    "lng": r.lng,
                    "battery": r.battery,
                    "detail": r.detail,
                    "created_at": r.created_at.isoformat() if r.created_at else None,
                }
                for r in rows
            ]

    def save_stop(self, stop: Stop) -> None:
        """등록된 POI(거점 지점)를 poi_stops 테이블에 영구 저장합니다."""
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                record = db.query(PoiStopRecord).filter(PoiStopRecord.id == stop.id).first()
                if record is None:
                    db.add(
                        PoiStopRecord(
                            id=stop.id,
                            name=stop.name,
                            lat=stop.lat,
                            lng=stop.lng,
                            high_precision=stop.high_precision,
                            has_docking=stop.has_docking,
                        )
                    )
                else:
                    record.name = stop.name
                    record.lat = stop.lat
                    record.lng = stop.lng
                    record.high_precision = stop.high_precision
                    record.has_docking = stop.has_docking
                db.commit()
        except Exception as exc:
            print(f"[DB Warning] save_stop 실패: {exc}")

    def delete_stop_record(self, stop_id: str) -> None:
        """삭제된 POI(거점 지점)를 poi_stops 테이블에서 제거합니다."""
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                db.query(PoiStopRecord).filter(PoiStopRecord.id == stop_id).delete()
                db.commit()
        except Exception as exc:
            print(f"[DB Warning] delete_stop_record 실패: {exc}")

    def save_aoi(self, region: AoiRegion) -> None:
        """생성된 AOI(운행 구역) 폴리곤을 aoi_regions 테이블에 영구 저장합니다."""
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                poly_str = json.dumps(region.polygon, ensure_ascii=False)
                record = db.query(AoiRegionRecord).filter(AoiRegionRecord.id == region.id).first()
                if record is None:
                    db.add(
                        AoiRegionRecord(
                            id=region.id,
                            name=region.name,
                            color=region.color,
                            polygon_json=poly_str,
                        )
                    )
                else:
                    record.name = region.name
                    record.color = region.color
                    record.polygon_json = poly_str
                db.commit()
        except Exception as exc:
            print(f"[DB Warning] save_aoi 실패: {exc}")

    def delete_aoi_record(self, aoi_id: str) -> None:
        """삭제된 AOI(운행 구역)를 aoi_regions 테이블에서 제거합니다."""
        self.ensure_initialized()
        try:
            with self.session_factory() as db:
                db.query(AoiRegionRecord).filter(AoiRegionRecord.id == aoi_id).delete()
                db.commit()
        except Exception as exc:
            print(f"[DB Warning] delete_aoi_record 실패: {exc}")

    def restore_or_seed_simulator(self, sim) -> dict[str, str]:
        """서버 시작 시 DB에 저장된 마지막 차량 상태, 배차 작업, AOI 구역 및 POI 거점을 시뮬레이터로 이어받거나 초기값을 적재합니다."""
        from app.simulator.vehicle_sim import calculate_bearing_deg

        self.ensure_initialized()
        actions: dict[str, str] = {}
        try:
            with self.session_factory() as db:
                # 1. AOI(운행 구역) 폴리곤 복원 (기본 AOI는 항상 유지하고 DB에 저장된 추가 AOI를 병합)
                for aoi in sim.aois.values():
                    if db.query(AoiRegionRecord).filter(AoiRegionRecord.id == aoi.id).first() is None:
                        self.save_aoi(aoi)
                aoi_rows = db.query(AoiRegionRecord).order_by(AoiRegionRecord.id).all()
                if aoi_rows:
                    restored_aois: dict[str, AoiRegion] = dict(sim.aois)
                    max_aoi_seq = 1
                    for r in aoi_rows:
                        restored_aois[r.id] = AoiRegion(
                            id=r.id,
                            name=r.name,
                            color=r.color,
                            polygon=json.loads(r.polygon_json),
                        )
                        if r.id.startswith("MOCK_AOI_"):
                            suffix = r.id.replace("MOCK_AOI_", "")
                            if suffix.isdigit():
                                max_aoi_seq = max(max_aoi_seq, int(suffix))
                    sim.aois = restored_aois
                    sim._next_aoi_seq = max_aoi_seq + 1

                # 2. POI(거점 지점) 목록 복원
                poi_rows = db.query(PoiStopRecord).order_by(PoiStopRecord.id).all()
                if poi_rows:
                    restored_stops: dict[str, Stop] = {}
                    max_stop_seq = 0
                    for r in poi_rows:
                        restored_stops[r.id] = Stop(
                            id=r.id,
                            name=r.name,
                            lat=float(r.lat),
                            lng=float(r.lng),
                            high_precision=bool(r.high_precision),
                            has_docking=bool(r.has_docking),
                        )
                        if r.id.startswith("s") and r.id[1:].isdigit():
                            max_stop_seq = max(max_stop_seq, int(r.id[1:]))
                    sim.stops = restored_stops
                    sim._next_stop_seq = max_stop_seq + 1

                for v_id, v in sim.vehicles.items():
                    record = db.query(VehicleRecord).filter(VehicleRecord.id == v_id).first()
                    if record is None:
                        self.sync_vehicle(v)
                        actions[v_id] = "seeded"
                        continue

                    v.name = record.name
                    v.aoi = record.aoi
                    v.power = bool(record.power)
                    v.online = bool(record.online)
                    v.lat = float(record.lat)
                    v.lng = float(record.lng)
                    v.heading = float(record.heading)
                    v.battery = float(record.battery)
                    v.fault_status = int(record.fault_status)
                    v.fault_reason = record.fault_reason
                    v.fault_reported_at_ms = getattr(record, "fault_reported_at_ms", None)
                    v.location_name = f"{v.lat:.6f}, {v.lng:.6f}"

                    last_mission = (
                        db.query(MissionRecord)
                        .filter(MissionRecord.vehicle_id == v_id)
                        .order_by(MissionRecord.id.desc())
                        .first()
                    )

                    if last_mission is None:
                        v.task = None
                        v.speed_kmh = 0.0
                        v.gear = Gear.P
                        v._last_task_status = TaskStatus.IDLE
                        actions[v_id] = "restored_idle"
                        continue

                    full_points = road_path(
                        (last_mission.start_lat, last_mission.start_lng),
                        (last_mission.target_lat, last_mission.target_lng),
                    )
                    full_path_dicts = [{"lat": p[0], "lng": p[1]} for p in full_points]

                    if last_mission.mission_status in (1, 2):
                        remaining_points = road_path(
                            (v.lat, v.lng),
                            (last_mission.target_lat, last_mission.target_lng),
                        )
                        rem_dist = round(path_length(remaining_points), 1)
                        total_dist = max(last_mission.total_distance_m, rem_dist, 0.1)
                        progress = max(0.0, min(100.0, round((1.0 - rem_dist / total_dist) * 100.0, 1)))

                        can_drive = (last_mission.mission_status == 1) and v.motion_allowed
                        phase = TaskPhase.DRIVING if can_drive else TaskPhase.PAUSED
                        paused = not can_drive

                        restored_task = VehicleTask(
                            task_id=last_mission.task_id,
                            kind=last_mission.kind or "point",
                            target_stop_name=last_mission.target_name,
                            target_lat=last_mission.target_lat,
                            target_lng=last_mission.target_lng,
                            phase=phase,
                            total_distance_m=round(total_dist, 1),
                            remaining_distance_m=rem_dist,
                            progress_percent=progress,
                            started_at_ms=_timestamp_ms(last_mission.created_at)
                            if last_mission.created_at
                            else (int(utc_now().timestamp() * 1000)),
                            notify_user_id=getattr(last_mission, "notify_user_id", None),
                            dispatcher_user_id=getattr(last_mission, "dispatcher_user_id", None),
                            paused=paused,
                        )
                        v.task = restored_task
                        sim._waypoints[v_id] = [list(p) for p in remaining_points[1:]]
                        sim._target_queues[v_id] = []
                        sim.coordinate_missions[v_id] = {
                            "task": restored_task,
                            "path": full_path_dicts,
                        }
                        if can_drive:
                            v.speed_kmh = 15.0
                            v.gear = Gear.D
                            if sim._waypoints[v_id]:
                                nxt = sim._waypoints[v_id][0]
                                v.heading = calculate_bearing_deg(v.lat, v.lng, nxt[0], nxt[1])
                            actions[v_id] = "resumed_driving"
                        else:
                            v.speed_kmh = 0.0
                            v.gear = Gear.P
                            if last_mission.mission_status == 1 and not can_drive:
                                last_mission.mission_status = 2
                                last_mission.updated_at = utc_now()
                                db.commit()
                            actions[v_id] = "restored_paused"
                    elif last_mission.mission_status == 3:
                        done_task = VehicleTask(
                            task_id=last_mission.task_id,
                            kind=last_mission.kind or "point",
                            target_stop_name=last_mission.target_name,
                            target_lat=last_mission.target_lat,
                            target_lng=last_mission.target_lng,
                            phase=TaskPhase.ARRIVED,
                            total_distance_m=last_mission.total_distance_m,
                            started_at_ms=_timestamp_ms(last_mission.created_at) if last_mission.created_at else 0,
                            arrived_at_ms=_timestamp_ms(last_mission.updated_at) if last_mission.updated_at else None,
                            remaining_distance_m=0.0,
                            progress_percent=100.0,
                            paused=False,
                        )
                        v.task = done_task
                        v.speed_kmh = 0.0
                        v.gear = Gear.P
                        v._last_task_status = TaskStatus.COMPLETED
                        sim.coordinate_missions[v_id] = {
                            "task": done_task,
                            "path": full_path_dicts,
                        }
                        actions[v_id] = "restored_completed"
                    else:
                        cancelled_task = VehicleTask(
                            task_id=last_mission.task_id,
                            kind=last_mission.kind or "point",
                            target_stop_name=last_mission.target_name,
                            target_lat=last_mission.target_lat,
                            target_lng=last_mission.target_lng,
                            phase=TaskPhase.PAUSED,
                            remaining_distance_m=0.0,
                            progress_percent=0.0,
                            paused=True,
                        )
                        v.task = None
                        v.speed_kmh = 0.0
                        v.gear = Gear.P
                        v._last_task_status = TaskStatus.CANCELLED
                        sim.coordinate_missions[v_id] = {
                            "task": cancelled_task,
                            "path": full_path_dicts,
                        }
                        actions[v_id] = "restored_cancelled"
        except Exception as exc:
            print(f"[DB Warning] restore_or_seed_simulator 실패: {exc}")
        return actions

    def reset_all_state(self, sim) -> None:
        """시뮬레이터 메모리 상태와 DB 테이블을 초기 출발 상태로 초기화합니다."""
        from copy import deepcopy
        from app.simulator.c_track_data import INITIAL_AOIS, INITIAL_STOPS, INITIAL_VEHICLES
        from app.api import neolix as neolix_api

        self.ensure_initialized()
        sim.vehicles = {v.id: deepcopy(v) for v in INITIAL_VEHICLES}
        sim.stops = {s.id: deepcopy(s) for s in INITIAL_STOPS}
        sim.aois = {a.id: deepcopy(a) for a in INITIAL_AOIS}
        sim._next_stop_seq = 1
        sim._next_aoi_seq = 2
        sim._target_queues.clear()
        sim._waypoints.clear()
        sim._loop_routes.clear()
        sim._loop_started.clear()
        sim.coordinate_missions.clear()
        neolix_api.missions.clear()

        try:
            with self.session_factory() as db:
                db.query(PoiStopRecord).delete()
                db.query(AoiRegionRecord).delete()
                db.query(ManagerNotificationRecord).delete()
                db.query(ManagerAccountRecord).delete()
                db.query(VehicleEventRecord).delete()
                db.query(MissionRecord).delete()
                db.query(VehicleRecord).delete()
                db.commit()
            self.ensure_default_managers()
            for aoi in sim.get_all_aois():
                self.save_aoi(aoi)
            for v in sim.get_all_vehicles():
                self.sync_vehicle(v)
        except Exception as exc:
            print(f"[DB Warning] reset_all_state 실패: {exc}")

    def get_unified_history(self, vehicle_id: str | None = None, limit: int = 50) -> dict:
        """DB의 차량 최신 상태 아래에 차량별 배차와 이벤트를 묶습니다."""
        self.ensure_initialized()
        with self.session_factory() as db:
            vehicle_ids = db.query(VehicleRecord.id.label('vehicle_id')).union(
                db.query(MissionRecord.vehicle_id), db.query(VehicleEventRecord.vehicle_id),
            ).subquery()
            query = db.query(vehicle_ids.c.vehicle_id)
            if vehicle_id:
                query = query.filter(vehicle_ids.c.vehicle_id == vehicle_id)
            result = []
            for (vin,) in query.order_by(vehicle_ids.c.vehicle_id).all():
                snapshot = db.get(VehicleRecord, vin)
                missions = (db.query(MissionRecord).filter_by(vehicle_id=vin)
                            .order_by(MissionRecord.id.desc()).limit(limit).all())
                task_ids = [mission.task_id for mission in missions]
                events = (db.query(VehicleEventRecord).filter(
                    VehicleEventRecord.vehicle_id == vin,
                    VehicleEventRecord.task_id.in_(task_ids),
                ).order_by(VehicleEventRecord.created_at, VehicleEventRecord.id).all()) if task_ids else []
                grouped = {}
                for event in events:
                    grouped.setdefault(event.task_id, []).append(self._event_data(event))
                result.append({
                    'vehicle_id': vin,
                    'latest_state': self._vehicle_data(snapshot) if snapshot else None,
                    'missions': [
                        {
                            'id': m.id, 'task_id': m.task_id, 'vehicle_id': m.vehicle_id,
                            'kind': m.kind, 'start': {'lat': m.start_lat, 'lng': m.start_lng},
                            'target': {'lat': m.target_lat, 'lng': m.target_lng, 'name': m.target_name},
                            'total_distance_m': m.total_distance_m, 'mission_status': m.mission_status,
                            'created_at': m.created_at.isoformat() if m.created_at else None,
                            'updated_at': m.updated_at.isoformat() if m.updated_at else None,
                            'events': grouped.get(m.task_id, []),
                        } for m in missions
                    ],
                    'unassigned_events': [self._event_data(event) for event in (
                        db.query(VehicleEventRecord).filter(
                            VehicleEventRecord.vehicle_id == vin,
                            VehicleEventRecord.task_id.is_(None),
                        ).order_by(VehicleEventRecord.id.desc()).limit(limit).all()
                    )],
                })
            return {'vehicles': result}

    @staticmethod
    def _vehicle_data(vehicle: VehicleRecord) -> dict:
        return {
            key: (value.isoformat() if key == 'updated_at' and value else value)
            for key in ('id', 'name', 'aoi', 'power', 'online', 'lat', 'lng', 'heading',
                        'speed_kmh', 'gear', 'battery', 'fault_status', 'fault_reason',
                        'fault_reported_at_ms', 'updated_at')
            for value in [getattr(vehicle, key)]
        }

    @staticmethod
    def _event_data(event: VehicleEventRecord) -> dict:
        return {
            "id": event.id, "vehicle_id": event.vehicle_id, "task_id": event.task_id,
            "event_type": event.event_type, "lat": event.lat, "lng": event.lng,
            "battery": event.battery, "detail": event.detail,
            "created_at": event.created_at.isoformat() if event.created_at else None,
        }


db_logger = DatabaseLogger()


def attach_simulator_hooks(sim_cls) -> None:
    """VehicleSimulator 클래스를 직접 수정하지 않고 DB 영구 적재 후크(Hook)를 연결합니다."""
    if getattr(sim_cls, "_db_hooks_attached", False):
        return
    sim_cls._db_hooks_attached = True

    orig_start_point = sim_cls.start_dispatch_point
    orig_start_coord = sim_cls.start_dispatch_coordinate
    orig_pause = sim_cls.pause
    orig_resume = sim_cls.resume
    orig_stop = sim_cls.stop
    orig_control = sim_cls.control
    orig_report_fault = sim_cls.report_fault
    orig_tick = sim_cls.tick_one_second
    orig_add_stop = sim_cls.add_stop
    orig_delete_stop = sim_cls.delete_stop
    orig_add_aoi = sim_cls.add_aoi
    orig_delete_aoi = sim_cls.delete_aoi

    def add_stop(self, name: str, lat: float, lng: float) -> Stop:
        stop = orig_add_stop(self, name, lat, lng)
        db_logger.save_stop(stop)
        return stop

    def delete_stop(self, stop_id: str) -> bool:
        ok = orig_delete_stop(self, stop_id)
        if ok:
            db_logger.delete_stop_record(stop_id)
        return ok

    def add_aoi(self, *args, **kwargs) -> AoiRegion:
        region = orig_add_aoi(self, *args, **kwargs)
        db_logger.save_aoi(region)
        return region

    def delete_aoi(self, aoi_id: str) -> bool:
        ok = orig_delete_aoi(self, aoi_id)
        if ok:
            db_logger.delete_aoi_record(aoi_id)
        return ok

    def start_dispatch_point(self, vehicle_id: str, target_stop_id: str) -> bool:
        ok = orig_start_point(self, vehicle_id, target_stop_id)
        if ok:
            v = self.vehicles.get(vehicle_id)
            target = self.stops.get(target_stop_id)
            if v and v.task and target:
                db_logger.log_mission_start(
                    v, v.task.task_id, "point", target.lat, target.lng, target.name, v.task.remaining_distance_m
                )
        return ok

    def start_dispatch_coordinate(self, vehicle_id, lat, lng, *args, **kwargs):
        plan = orig_start_coord(self, vehicle_id, lat, lng, *args, **kwargs)
        v = self.vehicles.get(vehicle_id)
        if v and v.task:
            db_logger.log_mission_start(
                v,
                v.task.task_id,
                "point",
                plan["target"]["lat"],
                plan["target"]["lng"],
                v.task.target_stop_name,
                plan["distance_m"],
                notify_user_id=v.task.notify_user_id,
                dispatcher_user_id=v.task.dispatcher_user_id,
            )
            db_logger.notify_vehicle_managers(
                v,
                "DEPARTED",
                f"목적지 '{v.task.target_stop_name}'(으)로 운행 시작 · 거리 {plan['distance_m']:.0f}m",
                target_user_id=v.task.notify_user_id,
                sender_user_id=v.task.dispatcher_user_id,
            )
        return plan

    def pause(self, vehicle_id: str) -> bool:
        ok = orig_pause(self, vehicle_id)
        if ok:
            v = self.vehicles.get(vehicle_id)
            if v and v.task:
                db_logger.update_mission_status(
                    v, v.task.task_id, 2, "PAUSE", f"주행 일시정지 ({v.lat:.6f}, {v.lng:.6f})"
                )
        return ok

    def resume(self, vehicle_id: str) -> bool:
        ok = orig_resume(self, vehicle_id)
        if ok:
            v = self.vehicles.get(vehicle_id)
            if v and v.task:
                db_logger.update_mission_status(
                    v, v.task.task_id, 1, "RESUME", f"주행 재개 ({v.lat:.6f}, {v.lng:.6f})"
                )
        return ok

    def stop(self, vehicle_id: str) -> bool:
        v = self.vehicles.get(vehicle_id)
        prev_task_id = (
            v.task.task_id if v and v.task and v.task.phase != TaskPhase.ARRIVED else None
        )
        ok = orig_stop(self, vehicle_id)
        if ok and v and prev_task_id:
            db_logger.update_mission_status(
                v, prev_task_id, 4, "CANCEL", f"작업 취소 및 정차 ({v.lat:.6f}, {v.lng:.6f})"
            )
        elif ok and v:
            db_logger.sync_vehicle(v)
        return ok

    def control(self, vehicle_id: str, power=None, *args, **kwargs) -> bool:
        v = self.vehicles.get(vehicle_id)
        task_id = v.task.task_id if v and v.task and v.task.phase != TaskPhase.ARRIVED else None
        ok = orig_control(self, vehicle_id, power, *args, **kwargs)
        if ok and power is not None:
            v = self.vehicles.get(vehicle_id)
            if v:
                db_logger.log_event(v, "POWER_CHANGE", f"전원 상태 변경: {'ON' if power else 'OFF'}", task_id=task_id)
        return ok

    def report_fault(
        self, vehicle_id: str, fault_status: int, reason=None, reporter_user_id=None
    ) -> bool:
        v = self.vehicles.get(vehicle_id)
        was_driving = bool(v and v.task and v.task.phase == TaskPhase.DRIVING)
        task_id = v.task.task_id if v and v.task and v.task.phase != TaskPhase.ARRIVED else None
        ok = orig_report_fault(self, vehicle_id, fault_status, reason, reporter_user_id=reporter_user_id)
        if ok:
            v = self.vehicles.get(vehicle_id)
            if v:
                if was_driving and v.task and v.task.phase == TaskPhase.PAUSED:
                    db_logger.update_mission_status(
                        v, v.task.task_id, 2, "PAUSE", "고장 신고로 주행 일시정지"
                    )
                event_type = "FAULT_REPORT" if v.fault_status == 1 else "FAULT_CLEAR"
                detail = (
                    f"고장 신고 접수: {reason or '사유 미기재'}"
                    if v.fault_status == 1
                    else "고장 상태 해제 (정상 복귀)"
                )
                db_logger.log_event(v, event_type, detail, task_id=task_id)
                if v.fault_status == 1:
                    db_logger.notify_vehicle_managers(
                        v,
                        "FAULT_REPORT",
                        f"고장/이상 신고 접수 ({reason or '사유 미기재'}) · 위치 ({v.lat:.6f}, {v.lng:.6f})",
                        sender_user_id=reporter_user_id,
                    )
        return ok

    def tick_one_second(self):
        active_tasks = {
            v_id: (
                v.task.task_id,
                v.task.target_stop_name,
                v.task.notify_user_id,
                v.task.dispatcher_user_id,
            )
            for v_id, v in self.vehicles.items()
            if v.task is not None and v.task.phase.value == "driving"
        }
        orig_tick(self)
        for v_id, (prev_task_id, prev_target_name, prev_notify_user_id, prev_dispatcher_user_id) in active_tasks.items():
            v = self.vehicles.get(v_id)
            if v and (v.task is None or v.task.phase.value == "arrived"):
                db_logger.update_mission_status(
                    v, prev_task_id, 3, "ARRIVED", f"목적지 도착 완료 ({v.lat:.6f}, {v.lng:.6f})"
                )
                db_logger.notify_vehicle_managers(
                    v,
                    "ARRIVED",
                    f"목적지 '{prev_target_name}' 도착 완료 · 위치 ({v.lat:.6f}, {v.lng:.6f})",
                    target_user_id=prev_notify_user_id,
                    sender_user_id=prev_dispatcher_user_id,
                )
            elif v and v.task and v.task.task_id == prev_task_id and v.task.phase == TaskPhase.PAUSED:
                db_logger.update_mission_status(
                    v, prev_task_id, 2, "PAUSE", "차량 운행 불가 상태로 자동 일시정지"
                )
        # 주행 틱으로 실제 이동했거나 상태가 변한 활성 차량만 최신 스냅샷을 DB에 갱신합니다 (정차 차량의 매초 불필요한 DB 쓰기 방지).
        for v_id in active_tasks:
            v = self.vehicles.get(v_id)
            if v is not None:
                db_logger.sync_vehicle(v)

    sim_cls.start_dispatch_point = start_dispatch_point
    sim_cls.start_dispatch_coordinate = start_dispatch_coordinate
    sim_cls.pause = pause
    sim_cls.resume = resume
    sim_cls.stop = stop
    sim_cls.control = control
    sim_cls.report_fault = report_fault
    sim_cls.tick_one_second = tick_one_second
    sim_cls.add_stop = add_stop
    sim_cls.delete_stop = delete_stop
    sim_cls.add_aoi = add_aoi
    sim_cls.delete_aoi = delete_aoi


from app.simulator.vehicle_sim import VehicleSimulator  # noqa: E402

attach_simulator_hooks(VehicleSimulator)


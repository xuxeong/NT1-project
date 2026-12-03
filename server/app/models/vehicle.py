from enum import Enum
import time
from typing import Optional
from pydantic import BaseModel, Field, PrivateAttr, computed_field, model_serializer


class ServiceType(str, Enum):
    RETAIL = "retail"        # 소매
    TRANSPORT = "transport"  # 운송/물류
    PATROL = "patrol"        # 순찰


class OperationStatus(str, Enum):
    ACTIVE = "active"        # 정상 운행
    TRIAL = "trial"          # 시범 운행
    SUSPENDED = "suspended"  # 운행 정지


class Gear(str, Enum):
    P = "P"
    R = "R"
    N = "N"
    D = "D"


class TaskPhase(str, Enum):
    IDLE = "idle"            # 대기
    DRIVING = "driving"      # 주행 중
    ARRIVED = "arrived"      # 도착 (상하차/정차)
    PAUSED = "paused"        # 일시정지


class OperationState(str, Enum):
    AVAILABLE = "available"  # 신규 배차 가능
    DRIVING = "driving"
    WAITING = "waiting"      # 기존 작업으로 배차 불가
    STOPPED = "stopped"      # 전원/연결/고장/운행 정지


class TaskStatus(str, Enum):
    IDLE = "idle"
    DRIVING = "driving"
    PAUSED = "paused"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class DrivingMode(str, Enum):
    OFF = "off"
    STANDBY = "standby"
    AUTO = "auto"


class VehicleTask(BaseModel):
    task_id: str
    route_id: Optional[str] = None
    kind: str = Field(..., description="point(지점), delivery(배송), loop(순환)")
    target_stop_id: Optional[str] = None
    target_stop_name: str
    target_lat: Optional[float] = None
    target_lng: Optional[float] = None
    phase: TaskPhase = TaskPhase.IDLE
    total_distance_m: float = Field(0.0, ge=0.0, description="배차 확정 당시 전체 계획 경로 거리(m)")
    remaining_distance_m: float = 0.0
    progress_percent: float = 0.0
    started_at_ms: int = Field(
        default_factory=lambda: time.time_ns() // 1_000_000,
        description="작업 시작 시각 (밀리초 단위 Unix 타임스탬프)",
    )
    arrived_at_ms: Optional[int] = Field(
        None, description="목적지 도착 시각(ms). 완료 전에는 null이며 다음 배차까지 보존합니다."
    )
    notify_user_id: Optional[str] = Field(
        None, description="출발·도착 알림을 받을 담당자 계정 ID (생략 시 차량 담당자 전원)"
    )
    dispatcher_user_id: Optional[str] = Field(
        None, description="배차를 실행한 담당자 계정 ID (알림 보낸 사람)"
    )
    paused: bool = False
    loops_done: int = 0
    loops_total: Optional[int] = None


class VehicleSensors(BaseModel):
    # 실제 센서 연동 전 시험 데이터. 정상 여부는 Mock의 고장 판단에도 사용합니다.
    lidar_ok: bool = True
    radar_ok: bool = True
    camera_ok: bool = True
    imu_ok: bool = True
    gnss_fix: str = "RTK FIX"
    satellites: int = Field(24, ge=0)
    accuracy_m: float = Field(0.03, ge=0)
    lidar_hz: float = Field(10.0, ge=0)
    camera_fps: float = Field(30.0, ge=0)
    temperature_c: float = 42.5


class VehicleSpecifications(BaseModel):
    # 사용자 제공 차량 소개 이미지 기준 사양입니다.
    model: str = "N3 (X3)"
    model_year: int = 2025
    manufacturer: str = "Neolix Technologies"
    platform: str = "후륜 구동 (RR) 전기 플랫폼"
    cargo_volume_m3: float = 3.0
    max_payload_kg: float = 520.0
    full_charge_range_km: float = 100.0
    battery_capacity_kwh: float = 9.6
    battery_voltage_v: float = 72.0
    battery_current_type: str = "DC"
    design_speed_upper_bound_kmh: float = 40.0  # 이미지 표기는 40km/h 미만
    charging_time_min_hours: float = 2.0
    charging_time_max_hours: float = 3.0
    charging_method: str = "OBC"
    water_resistance: str = "IPX5"
    autonomy_level: str = "SAE L4"


class VehicleState(BaseModel):
    id: str = Field(..., description="차량 고유 ID (예: X3S1181)")
    name: str = Field(..., description="차량 명칭")
    service_type: ServiceType = ServiceType.TRANSPORT
    aoi: str = Field("C-Track", description="운행 구역 (Area of Interest)")
    
    # 전원 및 네트워크
    power: bool = True
    online: bool = True
    latency_ms: int = Field(45, ge=0, description="시뮬레이터 통신 지연(ms). 앱 요청의 실제 RTT와 다릅니다.")
    
    # 주행 상태
    operation_status: OperationStatus = Field(
        OperationStatus.ACTIVE, description="운영 구분: active 정상, trial 시범, suspended 운행 정지"
    )
    lat: float = Field(..., description="현재 위도")
    lng: float = Field(..., description="현재 경도")
    heading: float = Field(0.0, ge=0.0, lt=360.0, description="차량 방위각 (0~360도, 북쪽 0도 시계방향)")
    speed_kmh: float = Field(0.0, ge=0, description="현재 속도(km/h)")
    gear: Gear = Gear.P
    battery: float = Field(100.0, ge=0.0, le=100.0, description="배터리 잔량 (%)")
    
    # 고장/이상 상태 (고장 신고 또는 센서 이상 시)
    fault_status: int = Field(0, ge=0, le=1, description="수동 고장 신고 상태 (0: 해제, 1: 접수). 센서 포함 종합 상태와 구분")
    fault_reason: Optional[str] = Field(None, description="고장 신고 또는 이상 발생 사유")
    fault_reported_at_ms: Optional[int] = Field(None, description="고장 신고 접수 시각 (밀리초 단위 Unix 타임스탬프)")
    
    sensors: VehicleSensors = Field(default_factory=VehicleSensors)
    specifications: VehicleSpecifications = Field(default_factory=VehicleSpecifications)

    # 작업 상태
    task: Optional[VehicleTask] = None
    location_name: str = "출발 대기소"
    _last_task_status: TaskStatus = PrivateAttr(default=TaskStatus.IDLE)

    _injected_gps_m: float = PrivateAttr(default=0.0)
    _injected_sensor: Optional[str] = PrivateAttr(default=None)

    @property
    def reported_lat(self) -> float:
        return self.lat + self._injected_gps_m / 111320.0

    @model_serializer(mode="wrap")
    def serialize_reported_state(self, handler):
        data = handler(self)
        data["lat"] = self.reported_lat
        if self._injected_gps_m:
            data["sensors"]["accuracy_m"] = self._injected_gps_m
            data["sensors"]["gnss_fix"] = "DEGRADED"
        if self._injected_sensor:
            data["sensors"][self._injected_sensor + "_ok"] = False
        return data

    @computed_field(description="배터리 기준 예상 주행 가능 거리(km). 만충 주행거리 × 배터리/100, 소수 첫째 자리")
    @property
    def remaining_range_km(self) -> float:
        return round(self.specifications.full_charge_range_km * self.battery / 100.0, 1)

    @computed_field(description="센서 표시 가능 여부. 전원 OFF/오프라인이면 false이며 sensors 수치는 표시하지 않음")
    @property
    def sensors_available(self) -> bool:
        return self.power and self.online

    @computed_field(description="작업 상태. 완료·취소는 다음 배차까지 유지하며 DB에 저장된 마지막 상태를 재시작 시 복원")
    @property
    def task_status(self) -> TaskStatus:
        if self.task is None:
            return self._last_task_status
        if self.task.phase == TaskPhase.ARRIVED:
            return TaskStatus.COMPLETED
        if self.task.paused or self.task.phase == TaskPhase.PAUSED:
            return TaskStatus.PAUSED
        if self.task.phase == TaskPhase.DRIVING:
            return TaskStatus.DRIVING
        return TaskStatus.IDLE

    @computed_field(description="운행 상태: available 배차 가능, driving 주행, waiting 작업 대기, stopped 운행 불가")
    @property
    def operation_state(self) -> OperationState:
        if not self.motion_allowed:
            return OperationState.STOPPED
        if self.task_status == TaskStatus.DRIVING:
            return OperationState.DRIVING
        if self.dispatch_available:
            return OperationState.AVAILABLE
        return OperationState.WAITING

    @computed_field(description="주행 모드: off 전원 꺼짐, standby 대기, auto 자동 주행. 원격 수동 제어는 미지원")
    @property
    def driving_mode(self) -> DrivingMode:
        if not self.power:
            return DrivingMode.OFF
        if self.motion_allowed and self.task_status == TaskStatus.DRIVING:
            return DrivingMode.AUTO
        return DrivingMode.STANDBY

    @property
    def motion_allowed(self) -> bool:
        return bool(self.power and self.online and not self.has_fault
                    and self.operation_status != OperationStatus.SUSPENDED)

    @property
    def has_fault(self) -> bool:
        sensors = self.sensors
        return self.fault_status == 1 or self._injected_sensor is not None or not (
            sensors.lidar_ok and sensors.radar_ok and sensors.camera_ok and sensors.imu_ok
        )

    @property
    def is_driving(self) -> bool:
        """실제 이동 중이거나 가속 직전 주행(DRIVING) 상태인지 여부"""
        return bool(self.speed_kmh != 0 or self.task_status == TaskStatus.DRIVING)

    @property
    def dispatch_available(self) -> bool:
        return bool(
            self.motion_allowed and self.speed_kmh == 0
            and (self.task is None or self.task.phase == TaskPhase.ARRIVED)
        )

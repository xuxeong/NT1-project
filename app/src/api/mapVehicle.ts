import type { Gear, LatLng, MissionStatus, Mission, OperationStatus, ServiceType, Vehicle } from '@/types/vehicle';

/**
 * 서버(관제 API GET /api/vehicles, /api/vehicles/{id})의 차량 JSON → 화면용 Vehicle.
 * 필드 대응은 docs/APP_SERVER_INTEGRATION.md 6.3을 따릅니다.
 */
export interface ServerTask {
  task_id: string;
  target_stop_name: string;
  total_distance_m: number;
  remaining_distance_m: number;
  progress_percent: number;
  started_at_ms: number;
}

export interface ServerVehicle {
  id: string;
  name: string;
  service_type: ServiceType;
  aoi: string;
  power: boolean;
  online: boolean;
  latency_ms: number;
  operation_status: OperationStatus;
  operation_state: 'available' | 'driving' | 'waiting' | 'stopped';
  lat: number;
  lng: number;
  heading: number;
  speed_kmh: number;
  gear: Gear;
  battery: number;
  remaining_range_km: number;
  fault_status: 0 | 1;
  fault_reason: string | null;
  fault_reported_at_ms: number | null;
  sensors: {
    lidar_ok: boolean;
    radar_ok: boolean;
    camera_ok: boolean;
    imu_ok: boolean;
    gnss_fix: string;
    temperature_c: number;
  };
  task_status: 'idle' | 'driving' | 'paused' | 'completed' | 'cancelled';
  task: ServerTask | null;
}

/** getCurrentMission에서 가져오는 작업 이름·ID (관제 API에는 없음) */
export interface MissionNames {
  taskId: string;
  missionSubId: number;
  startStationName: string;
  endStationName: string;
}

const MISSION_STATUS: Record<ServerVehicle['task_status'], MissionStatus> = {
  idle: null,
  driving: 1,
  paused: 2,
  completed: 3,
  cancelled: 4,
};

export function mapVehicle(s: ServerVehicle, names?: MissionNames): Vehicle {
  const sensors = s.sensors;
  const sensorsOk = sensors.lidar_ok && sensors.radar_ok && sensors.camera_ok && sensors.imu_ok;
  const position: LatLng = { lat: s.lat, lng: s.lng };

  const mission: Mission | null = s.task
    ? {
        missionSubId: names?.missionSubId ?? 0,
        startStationName: names?.startStationName ?? '출발 위치',
        endStationName: names?.endStationName ?? s.task.target_stop_name,
        routeDistanceM: s.task.total_distance_m,
        remainingDistanceM: s.task.remaining_distance_m,
        progressPercent: s.task.progress_percent,
        startedAt: s.task.started_at_ms,
      }
    : null;

  return {
    vin: s.id,
    vinId: s.name,
    parkName: s.aoi,
    position,
    gnssHead: s.heading,
    speed: s.speed_kmh,
    gear: s.gear,
    driveMode: s.power ? 1 : 0,
    realBattery: s.battery,
    mile: s.remaining_range_km,
    powerState: s.online,
    // 배차 가능 여부: 서버의 operation_state가 available일 때만 0 (batchGetVehicleList.vehicleAvailable과 같은 뜻)
    vehicleAvailable: s.operation_state === 'available' ? 0 : 1,
    // 종합 고장 상태: 신고 또는 센서 이상 (batchGetVehicleList.faultStatus와 같은 뜻)
    faultStatus: s.fault_status === 1 || !sensorsOk ? 1 : 0,
    faultReport:
      s.fault_status === 1 ? { reason: s.fault_reason, reportedAt: s.fault_reported_at_ms ?? Date.now() } : null,
    missionStatus: MISSION_STATUS[s.task_status],
    mission,
    operationStatus: s.operation_status,
    serviceType: s.service_type,
    latencyMs: s.latency_ms,
    sensors: {
      lidar_ok: sensors.lidar_ok,
      radar_ok: sensors.radar_ok,
      camera_ok: sensors.camera_ok,
      imu_ok: sensors.imu_ok,
      gnss_fix: sensors.gnss_fix,
      temperature_c: sensors.temperature_c,
    },
  };
}

import type { VehicleAction } from '@/mocks/vehicleActions';
import type { Vehicle } from '@/types/vehicle';

import { adminRequest, signedPost } from './client';
import { ApiError } from './errors';
import { mapVehicle, type MissionNames, type ServerVehicle } from './mapVehicle';

/**
 * 차량 조회·제어 (서버 통신).
 * 화면은 이 함수들(remote.ts)만 쓰고, 서버 응답 모양은 여기서 Vehicle로 바꿔 넘깁니다.
 *
 *  조회  GET  /api/vehicles?user_id=, /api/vehicles/{vin}      (관제 API, 센서·지연·진행률까지 한 번에)
 *        POST getCurrentMission                               (작업 ID·출발/도착 이름)
 *  제어  POST /mock/vehicles/{vin}/pause|resume|fault        (Mock 확장)
 *        POST vehicleCancel?vin= / powerOnOff {vin,handleType}  (NT1 공식 API)
 */
const SLV = '/openapi-server/slvapi';

// ---------------------------------------------------------------- 조회

/** 작업별로 한 번만 가져오면 되는 이름·ID 캐시 (작업이 바뀌면 task_id가 달라집니다) */
const missionNames = new Map<string, MissionNames>();
export function clearMissionCache() {missionNames.clear();}

interface CurrentMissionData {
  missionSubId: number;
  startStationName: string;
  endStationName: string;
}

async function withMission(s: ServerVehicle): Promise<Vehicle> {
  let names: MissionNames | undefined;
  if (s.task) {
    const cached = missionNames.get(s.id);
    if (cached && cached.taskId === s.task.task_id) {
      names = cached;
    } else {
      try {
        const m = await signedPost<CurrentMissionData | null>(`${SLV}/getCurrentMission`, { body: { vin: s.id } });
        if (m) {
          names = { taskId: s.task.task_id, ...m };
          missionNames.set(s.id, names);
        }
      } catch {
        // 이름을 못 가져와도 차량 상태는 보여 줍니다 (기본 문구 사용).
      }
    }
  }
  return mapVehicle(s, names);
}

/**
 * 차량 목록. 담당자 아이디(userId)를 넘기면 서버가 그 담당자에게 할당된 차량만 돌려줍니다.
 * 서버에 없는 아이디면 서버가 필터링하지 않고 전체를 돌려줍니다.
 */
export async function fetchVehicles(userId?: string): Promise<Vehicle[]> {
  const filter = userId ? `?user_id=${encodeURIComponent(userId)}` : '';
  const list = await adminRequest<ServerVehicle[]>('GET', `/api/vehicles${filter}`);
  return Promise.all(list.map(withMission));
}

/** 차량 상세. 서버에 없는 차량이면 undefined */
export async function fetchVehicle(vin: string | undefined): Promise<Vehicle | undefined> {
  if (!vin) return undefined;
  try {
    const s = await adminRequest<ServerVehicle>('GET', `/api/vehicles/${encodeURIComponent(vin)}`);
    return await withMission(s);
  } catch (e) {
    if (e instanceof ApiError && e.kind === 'notFound') return undefined;
    throw e;
  }
}

// ---------------------------------------------------------------- 제어

async function execute(vin: string, action: VehicleAction): Promise<void> {
  const id = encodeURIComponent(vin);
  switch (action) {
    case 'pause':
      await signedPost(`/mock/vehicles/${id}/pause`);
      return;
    case 'resume':
      await signedPost(`/mock/vehicles/${id}/resume`);
      return;
    case 'cancel':
      // 정차 상태에서만 가능합니다. 주행 중이면 서버가 409로 거절합니다.
      await signedPost(`${SLV}/vehicleCancel`, { query: { vin } });
      return;
    case 'powerOn':
      await signedPost(`${SLV}/powerOnOff`, { body: { vin, handleType: 1 } });
      return;
    case 'powerOff':
      await signedPost(`${SLV}/powerOnOff`, { body: { vin, handleType: 2 } });
      return;
    case 'clearFault':
      await signedPost(`/mock/vehicles/${id}/fault`, { body: { faultStatus: 0 } });
      return;
  }
}

/**
 * 제어 요청 (일시정지·재개·취소·전원·고장 해제).
 * 서버가 거절하면(409 등) ApiError를 던지고, 성공하면 서버의 바뀐 차량 상태를 돌려줍니다.
 */
export async function sendVehicleAction(vehicle: Vehicle, action: VehicleAction): Promise<Vehicle> {
  await execute(vehicle.vin, action);
  return (await fetchVehicle(vehicle.vin)) ?? vehicle;
}

/**
 * 고장 신고 (사유는 선택). 접수되면 주행 중이던 차량은 서버가 즉시 일시정지하고,
 * 그 차량 담당자들에게 고장 알림(FAULT_REPORT)과 보낸 사람(신고자) 정보를 남깁니다.
 */
export async function sendVehicleFaultReport(
  vehicle: Vehicle,
  reason: string | null,
  reporterUserId?: string,
): Promise<Vehicle> {
  const reporter = reporterUserId?.trim();
  await signedPost(`/mock/vehicles/${encodeURIComponent(vehicle.vin)}/fault`, {
    body: {
      faultStatus: 1,
      ...(reason ? { reason } : {}),
      ...(reporter ? { reporter_user_id: reporter } : {}),
    },
  });
  return (await fetchVehicle(vehicle.vin)) ?? vehicle;
}

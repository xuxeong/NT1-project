import type { DispatchPreview, DispatchRequest } from '@/types/dispatch';
import type { LatLng, Vehicle } from '@/types/vehicle';

import { adminRequest } from './client';
import { fetchVehicle } from './vehicles';

/**
 * 지도 핀 목적지 배차 (서버 통신, 연동 가이드 2장).
 *  POST /api/dispatch/preview        지도를 멈췄을 때: 도로 보정 + 경로 미리보기 (차량은 움직이지 않음)
 *  POST /api/dispatch                '출발': 배차 확정 (전원 OFF·고장·작업 중이면 409, 도로망 밖이면 422)
 *  GET  /api/dispatch/{vin}/route    진행 중인 작업의 확정 경로
 */

interface PreviewResponse {
  target: LatLng;
  distance_m: number;
  snap_distance_m: number;
  path: LatLng[];
}

/** 경로 미리보기. 도로망 밖이면 ApiError(kind: 'invalid', 서버 422) */
export async function previewDispatch(vehicle: Vehicle, target: LatLng): Promise<DispatchPreview> {
  const r = await adminRequest<PreviewResponse>('POST', '/api/dispatch/preview', {
    vehicle_id: vehicle.vin,
    target_lat: target.lat,
    target_lng: target.lng,
  });
  return { target: r.target, snapDistanceM: r.snap_distance_m, distanceM: r.distance_m, path: r.path };
}

/**
 * 배차 확정. 성공하면 주행을 시작한 차량 상태를 돌려줍니다.
 * 배차할 수 없으면 ApiError(kind: 'state', 서버 409)이고 message에 서버가 알려 준 이유가 들어 있습니다.
 *
 * request.notifyUserId(알림 받을 담당자)와 dispatcherUserId(운행시킨 사람)는 서버 배차 요청에 칸이 없어 보내지 않습니다.
 * 지금은 서버가 도착·고장 알림을 그 차량 담당자 모두에게 보냅니다.
 * TODO(서버팀 요청): 배차 요청에 notify_user_id·dispatcher_user_id를 받고, 출발(DEPARTED) 알림과 보낸 사람(sender)을 추가해 주세요.
 */
export async function sendDispatch(
  vehicle: Vehicle,
  request: DispatchRequest,
  _dispatcherUserId?: string,
): Promise<Vehicle> {
  const name = request.targetName.trim();
  await adminRequest('POST', '/api/dispatch', {
    vehicle_id: vehicle.vin,
    kind: 'point',
    target_lat: request.target.lat,
    target_lng: request.target.lng,
    ...(name ? { target_name: name } : {}),
  });
  return (await fetchVehicle(vehicle.vin)) ?? vehicle;
}

interface RouteResponse {
  vehicle_id: string;
  task_id: string | null;
  path: LatLng[];
}

/** 진행 중인 작업의 확정 경로. 작업이 없으면 빈 배열 */
export async function fetchRoute(vin: string): Promise<LatLng[]> {
  const r = await adminRequest<RouteResponse>('GET', `/api/dispatch/${encodeURIComponent(vin)}/route`);
  return r.path ?? [];
}

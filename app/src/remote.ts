/**
 * 화면이 서버 데이터를 요청하는 단 하나의 창구.
 * 화면은 여기서만 import합니다. (`@/remote`)
 *
 * - 기본: 서버팀 Mock 서버(FastAPI)와 통신합니다.
 * - app/.env.local에 EXPO_PUBLIC_USE_MOCK=1 을 적으면 서버 없이 src/mocks/의 임시 데이터로 동작합니다.
 *   이때 임시 데이터가 던지는 오류도 서버 오류와 같은 ApiError로 바꿔 주므로, 화면은 ApiError만 확인하면 됩니다.
 */
import {
  fetchMockNotifications,
  fetchMockRoute,
  fetchMockVehicle,
  fetchMockVehicleManagers,
  fetchMockVehicles,
  MockAuthError,
  MockNetworkError,
  MockRejectedError,
  MockRouteNotFoundError,
  mockLogin,
  previewMockDispatch,
  sendMockAction,
  sendMockDispatch,
  sendMockFaultReport,
} from '@/mocks/mockServer';
import { MOCK_MANAGER_ACCOUNTS } from '@/mocks/managers';

import { USE_MOCK } from './api/config';
import { ApiError } from './api/errors';
import * as dispatch from './api/dispatch';
import * as managers from './api/managers';
import * as vehicles from './api/vehicles';

/** 임시 데이터가 던지는 오류를 서버 오류(ApiError)로 바꿉니다. */
function fromMockError(e: unknown): unknown {
  if (e instanceof MockAuthError) return new ApiError('auth', '아이디 또는 비밀번호가 맞지 않아요', 401);
  if (e instanceof MockRejectedError) return new ApiError('state', '지금은 이 차량에 배차할 수 없어요', 409);
  if (e instanceof MockRouteNotFoundError) return new ApiError('invalid', '경로를 찾을 수 없어요', 422);
  if (e instanceof MockNetworkError) return new ApiError('network', '네트워크 오류');
  return e;
}

/** 임시 데이터 함수를 같은 인자·결과로 쓰되, 오류만 ApiError로 바꿔 줍니다. */
function viaMock<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  return (...args: A): Promise<R> =>
    fn(...args).catch((e: unknown) => {
      throw fromMockError(e);
    });
}

/** 담당자 아이디 → 담당 차량 ID (임시 데이터에는 서버의 user_id 필터가 없어서 앱이 걸러 줍니다) */
const mockFetchVehicles = (userId?: string) =>
  viaMock(fetchMockVehicles)(MOCK_MANAGER_ACCOUNTS.find((a) => a.userId === userId)?.assignedVehicleIds);

// ── 담당자 ──
export const login = USE_MOCK ? viaMock(mockLogin) : managers.login;
export const fetchVehicleManagers = USE_MOCK ? viaMock(fetchMockVehicleManagers) : managers.fetchVehicleManagers;
export const fetchNotifications = USE_MOCK ? viaMock(fetchMockNotifications) : managers.fetchNotifications;

// ── 차량 ──
export const fetchVehicles = USE_MOCK ? mockFetchVehicles : vehicles.fetchVehicles;
export const fetchVehicle = USE_MOCK ? viaMock(fetchMockVehicle) : vehicles.fetchVehicle;
export const sendVehicleAction = USE_MOCK ? viaMock(sendMockAction) : vehicles.sendVehicleAction;
export const sendVehicleFaultReport = USE_MOCK ? viaMock(sendMockFaultReport) : vehicles.sendVehicleFaultReport;

// ── 지도 핀 목적지 배차 ──
export const previewDispatch = USE_MOCK ? viaMock(previewMockDispatch) : dispatch.previewDispatch;
export const sendDispatch = USE_MOCK ? viaMock(sendMockDispatch) : dispatch.sendDispatch;
export const fetchRoute = USE_MOCK ? viaMock(fetchMockRoute) : dispatch.fetchRoute;

export { USE_MOCK } from './api/config';
export { ApiError, isStateConflict, userMessage } from './api/errors';
export type { ApiErrorKind } from './api/errors';

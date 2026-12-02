import type { Manager } from '@/types/manager';
import type { AppNotification } from '@/types/notification';

import { adminRequest } from './client';

/**
 * 담당자 로그인·담당자 목록·알림 (서버 통신).
 *  POST /api/managers/login                  아이디·비밀번호 확인 (틀리면 401)
 *  GET  /api/managers                        전체 담당자 (차량별 담당자 목록에 사용)
 *  GET  /api/managers/notifications?user_id= 도착·고장 알림 발송 내역 (최신순)
 * 관제 API라서 토큰·서명은 쓰지 않습니다 (서버 README: 인증 없음).
 */

interface ServerManager {
  user_id: string;
  name: string;
  phone: string;
  role: string;
  assigned_aoi: string;
  assigned_vehicle_ids: string[];
}

function toManager(m: ServerManager): Manager {
  return {
    userId: m.user_id,
    name: m.name,
    phone: m.phone,
    role: m.role === 'admin' ? 'admin' : 'manager',
    assignedAoi: m.assigned_aoi,
    assignedVehicleIds: m.assigned_vehicle_ids ?? [],
  };
}

/** 로그인. 아이디·비밀번호가 틀리면 ApiError(kind: 'auth'), 서버에 연결되지 않으면 kind: 'network' */
export async function login(userId: string, password: string): Promise<Manager> {
  const r = await adminRequest<{ manager: ServerManager }>('POST', '/api/managers/login', {
    user_id: userId.trim(),
    password,
  });
  return toManager(r.manager);
}

/** 그 차량을 담당 차량으로 가진 담당자 (목적지 선택 · 알림 받을 담당자 목록) */
export async function fetchVehicleManagers(vin: string): Promise<Manager[]> {
  const r = await adminRequest<{ managers: ServerManager[] }>('GET', '/api/managers');
  return r.managers.filter((m) => m.assigned_vehicle_ids?.includes(vin)).map(toManager);
}

interface ServerNotificationSender {
  user_id: string;
  name: string;
  phone: string;
}

interface ServerNotification {
  id: number;
  user_id: string;
  vehicle_id: string;
  trigger_type: string;
  sender?: ServerNotificationSender | null;
  message: string;
  created_at: string | null;
}

const TYPE: Record<string, AppNotification['type']> = {
  ARRIVED: 'arrived',
  FAULT_REPORT: 'faultReport',
  DEPARTED: 'departed',
};

/**
 * 서버 시각 문자열 → ms.
 * 시간대 표시가 없으면 UTC로 읽고, 소수점은 밀리초(3자리)까지만 씁니다.
 */
export function parseServerTime(value: string | null): number {
  if (!value) return Date.now();
  const iso = value.replace(/(\.\d{3})\d+/, '$1');
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`;
  const ms = Date.parse(withZone);
  return Number.isNaN(ms) ? Date.now() : ms;
}

/**
 * 내가 받은 알림 (최신순).
 * 서버에서 내려 주는 보낸 사람(sender) 정보를 앱 NotificationSender 형태로 변환합니다.
 */
export async function fetchNotifications(userId: string): Promise<AppNotification[]> {
  const r = await adminRequest<{ notifications: ServerNotification[] }>(
    'GET',
    `/api/managers/notifications?user_id=${encodeURIComponent(userId)}&limit=100`,
  );
  return r.notifications
    .filter((n) => n.trigger_type in TYPE)
    .map((n) => ({
      id: String(n.id),
      recipientUserId: n.user_id,
      vehicleId: n.vehicle_id,
      type: TYPE[n.trigger_type],
      sender: n.sender
        ? { userId: n.sender.user_id, name: n.sender.name, phone: n.sender.phone }
        : null,
      message: n.message,
      createdAt: parseServerTime(n.created_at),
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

import { useSyncExternalStore } from 'react';
import { USE_MOCK } from '@/api/config';
import { getConnection, subscribeConnection } from '@/api/connection';
import type { ChipTone } from '@/components/StatusChip';
import type { Vehicle } from '@/types/vehicle';

/** App/server HTTP measurement is shared by vehicles using the same connection. */
export function useVehicleCommunication(vehicle?: Vehicle) {
  const connection = useSyncExternalStore(subscribeConnection, getConnection, getConnection);
  const badges: Record<string, {label:string; tone:ChipTone}> = {
    degraded:{label:'통신 지연',tone:'danger'},
    disconnected:{label:'연결 끊김',tone:'danger'},
    recovering:{label:'복구 확인 중',tone:'accent'},
  };
  const badge = USE_MOCK ? null : badges[connection.phase] ?? null;
  const unavailable = !USE_MOCK && connection.phase === 'disconnected';
  const latencyMs = USE_MOCK ? vehicle?.latencyMs ?? null : connection.latencyMs;
  return {badge, latencyMs, latencyText:unavailable || latencyMs === null ? '–' : latencyMs.toLocaleString(),
    latencyUnit:unavailable || latencyMs === null ? undefined : 'ms',
    delayWarning:!USE_MOCK && ['degraded','disconnected'].includes(connection.phase)};
}

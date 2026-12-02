import { MOCK_BASE_URL } from '@/constants/server';

export interface RecoveryReport {
  id: string;
  user_id: string | null;
  disconnected_at_ms: number;
  recovered_at_ms: number;
  attempts: number;
  reason: string;
}
// Reports wait until a successful read synchronization; commands are not queued.
const pending = new Map<string, RecoveryReport>();
let flushing = false;
export function queueRecoveryReport(report: RecoveryReport) {
  pending.set(report.id, report);
  if (pending.size > 100) pending.delete(pending.keys().next().value!);
}
export async function flushRecoveryReports() {
  if (flushing || !pending.size) return;
  flushing = true;
  try {
    for (const [id, report] of pending) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch(MOCK_BASE_URL + '/api/faults/client-recoveries', {
          method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(report), signal:controller.signal,
        });
        if (!response.ok) break;
        pending.delete(id);
      } catch {break;}
      finally {clearTimeout(timer);}
    }
  } finally {flushing = false;}
}

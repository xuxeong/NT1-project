/** HTTP availability, independent of React and device Wi-Fi state. */
export type ConnectionPhase = 'unknown' | 'connected' | 'degraded' | 'disconnected' | 'recovering';
export interface ConnectionState {
  phase: ConnectionPhase;
  reason: string;
  revision: number;
  outageStartedAt: number | null;
  recoveredAt: number | null;
  latencyMs: number | null;
}
let state: ConnectionState = {phase:'unknown', reason:'', revision:0, outageStartedAt:null, recoveredAt:null, latencyMs:null};
let sequence = 0;
let ignoreBefore = 0;
let lastLatencyRequest = 0;
const listeners = new Set<() => void>();
const recoveredListeners = new Set<() => void>();
function publish(next: ConnectionState) {state = next; listeners.forEach(fn => fn());}
export const getConnection = () => state;
export function subscribeConnection(fn: () => void) {listeners.add(fn); return () => {listeners.delete(fn);};}
export function subscribeRecovered(fn: () => void) {recoveredListeners.add(fn); return () => {recoveredListeners.delete(fn);};}
export const beginRequest = () => ++sequence;
export function requestFailed(id: number, reason: string) {
  if (id <= ignoreBefore) return;
  publish({...state, phase:'disconnected', reason, revision:state.revision+1, outageStartedAt:state.outageStartedAt ?? Date.now()});
}
export function requestResponded(id: number, status: number, elapsedMs: number, measureLatency = true) {
  if (id <= ignoreBefore) return;
  if (status >= 500) {requestFailed(id, '서버에 연결하지 못했어요'); return;}
  if (status < 200 || status >= 300) return;
  if (measureLatency && id < lastLatencyRequest) return;
  const freshSample = measureLatency && id > lastLatencyRequest;
  const sample = freshSample ? {latencyMs:Math.max(0, Math.round(elapsedMs))} : {};
  if (freshSample) lastLatencyRequest = id;
  if (measureLatency && elapsedMs >= 2000) {
    publish({...state, ...sample, phase: state.phase === 'disconnected' ? 'disconnected' : 'degraded', reason:'통신 지연이 발생했어요', revision:state.revision+1, outageStartedAt:state.outageStartedAt ?? Date.now()});
  } else if (state.phase === 'unknown' && measureLatency) publish({...state, ...sample, phase:'connected'});
  else if (freshSample) publish({...state, ...sample});
}

export function beginRecovery() {ignoreBefore = sequence; publish({...state, phase:'recovering'}); return state.revision;}
export function recoveryFailed() {
  if (state.phase === 'recovering') publish({...state, phase:'disconnected', reason:'최신 상태를 불러오지 못했어요'});
}
export function finishRecovery(revision: number): boolean {
  if (revision !== state.revision) return false;
  ignoreBefore = sequence; // Ignore old requests that time out after a successful sync.
  publish({...state, phase:'connected', reason:'', recoveredAt:Date.now(), outageStartedAt:null});
  recoveredListeners.forEach(fn => fn());
  return true;
}
export function resetConnection() {
  ignoreBefore = sequence;
  publish({phase:'unknown', reason:'', revision:state.revision+1, outageStartedAt:null, recoveredAt:null, latencyMs:null});
}

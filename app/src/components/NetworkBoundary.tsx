import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { adminRequest } from '@/api/client';
import { ApiError } from '@/api/errors';
import { clearMissionCache } from '@/api/vehicles';
import { USE_MOCK } from '@/api/config';
import { flushRecoveryReports, queueRecoveryReport } from '@/api/networkReports';
import { beginRecovery, finishRecovery, getConnection, recoveryFailed, resetConnection, subscribeConnection } from '@/api/connection';
import { fetchVehicles } from '@/remote';
import { useAuth } from '@/store/auth';
import { useNotifications } from '@/store/notifications';
import { useToast } from '@/store/toast';

type StepKey = 'link' | 'repair' | 'vehicles' | 'notifications';
type Step = {key:StepKey; label:string; status:'pending'|'running'|'passed'|'failed'; detail?:string};
interface ReconnectResult {attempted:boolean; check:{recovered:boolean; method:string} | null}
const initialSteps = (): Step[] => [
  {key:'link',label:'서버 연결 확인',status:'pending'},
  {key:'repair',label:'네트워크 복구 시도',status:'pending'},
  {key:'vehicles',label:'차량·작업 정보 동기화',status:'pending'},
  {key:'notifications',label:'알림 동기화',status:'pending'},
];

const AUTO_RECOVERY_WAIT_MS = 5000;

/** A button starts recovery immediately; otherwise one attempt starts after 5 seconds. */
export function NetworkBoundary({children}: {children: ReactNode}) {
  const state = useSyncExternalStore(subscribeConnection, getConnection, getConnection);
  const {manager} = useAuth();
  const {refresh} = useNotifications();
  const {showToast} = useToast();
  const insets = useSafeAreaInsets();
  const retry = useRef<() => void>(() => {});
  const current = useRef({refresh, showToast});
  current.current = {refresh, showToast};
  const userId = manager?.userId;
  const sessionId = useRef(Date.now().toString(36) + Math.random().toString(36).slice(2));
  const [steps, setSteps] = useState<Step[]>([]);
  const [result, setResult] = useState<{ok:boolean;message:string} | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  const [autoSeconds, setAutoSeconds] = useState<number | null>(null);
  const [recoverySource, setRecoverySource] = useState<'manual'|'automatic'|null>(null);

  useLayoutEffect(() => {
    resetConnection(); setSteps([]); setResult(null); setDismissed(false); setAutoSeconds(null); setRecoverySource(null);
  }, [userId]);
  useEffect(() => {
    if (state.outageStartedAt !== null) {
      if (result?.ok) {setSteps([]);setResult(null);}
      setDismissed(false);
    }
  }, [state.outageStartedAt]);

  useEffect(() => {
    if (USE_MOCK) return;
    let stopped = false;
    let running = false;
    let attempts = 0;
    let attemptedOutage: number | null = null;
    let nextReportFlushAt = 0;
    const mark = (key:StepKey, status:Step['status'], detail?:string) => {
      if (!stopped) setSteps(previous => previous.map(step => step.key === key ? {...step,status,detail} : step));
    };
    const reconnect = async (source: 'manual'|'automatic' = 'manual') => {
      if (stopped || running || AppState.currentState !== 'active') return;
      running = true;
      attempts += 1;
      const before = getConnection();
      attemptedOutage = before.outageStartedAt;
      setAutoSeconds(null); setRecoverySource(source);
      beginRecovery();
      setSteps(initialSteps()); setResult(null); setDismissed(false); setDetailsOpen(true);
      let stage:StepKey = 'link';
      try {
        mark('link','running');
        await adminRequest('GET','/api/health');
        if (stopped) return;
        mark('link','passed','서버에 연결됐습니다.');
        stage = 'repair'; mark('repair','running');
        // Both starts use the same real recovery attempt and verification.
        const response = await adminRequest<ReconnectResult>('POST','/api/faults/network/reconnect', {trigger:source === 'automatic' ? 'client_idle_timeout' : 'client_reconnect_button'});
        if (stopped) return;
        if (response.attempted && !response.check?.recovered) {
          throw new Error(response.check?.method || '복구하지 못했습니다. 서버 장애 상태를 확인해 주세요.');
        }
        mark('repair','passed',response.check?.method || '연결 경로를 다시 확인했습니다.');
        // Ignore stale pre-button requests, then require all fresh reads to succeed.
        const revision = beginRecovery();
        stage = 'vehicles'; mark('vehicles','running');
        clearMissionCache();
        if (userId) await fetchVehicles(userId);
        else await adminRequest('GET','/api/vehicles');
        if (stopped) return;
        mark('vehicles','passed','최신 차량 위치와 작업 상태를 받았습니다.');
        stage = 'notifications'; mark('notifications','running');
        if (userId && !await current.current.refresh()) throw new Error('알림을 다시 불러오지 못했습니다.');
        if (stopped) return;
        mark('notifications','passed',userId ? '새 알림을 반영했습니다.' : '로그인 전이므로 알림 동기화를 건너뛰었습니다.');
        if (!finishRecovery(revision)) throw new Error('확인 중 통신 상태가 변경됐습니다. 다시 시도해 주세요.');
        const message = (source === 'automatic' ? '자동 복구 완료' : '복구 완료') + ' · 최신 차량·작업·알림을 확인했습니다.';
        setResult({ok:true,message});
        if (before.outageStartedAt !== null) {
          queueRecoveryReport({id:sessionId.current + '.' + before.outageStartedAt,user_id:userId ?? null,
            disconnected_at_ms:before.outageStartedAt,recovered_at_ms:Date.now(),attempts,reason:before.reason});
          void flushRecoveryReports();
        }
        attempts = 0;
        current.current.showToast('연결이 복구되어 최신 상태를 불러왔어요','info');
      } catch(error) {
        if (!stopped) {
          recoveryFailed();
          const message = error instanceof ApiError && error.status === 404 && stage === 'repair'
            ? '서버가 이전 버전입니다. 서버를 재시작해 주세요.'
            : error instanceof Error ? error.message : '복구 실패 · 다시 시도하거나 장애 상태를 확인해 주세요.';
          mark(stage,'failed',message); setResult({ok:false,message});
        }
      } finally {running = false;}
    };
    retry.current = () => {void reconnect('manual');};
    const checkAutomaticRecovery = () => {
      if (stopped) return;
      const snapshot = getConnection();
      if (AppState.currentState !== 'active' || running || snapshot.phase === 'recovering') {
        setAutoSeconds(null); return;
      }
      if (snapshot.phase === 'connected' || snapshot.phase === 'unknown' || snapshot.outageStartedAt === null) {
        attemptedOutage = null; setAutoSeconds(null);
        if (Date.now() >= nextReportFlushAt) {
          nextReportFlushAt = Date.now() + 5000;
          void flushRecoveryReports();
        }
        return;
      }
      if (attemptedOutage === snapshot.outageStartedAt) {setAutoSeconds(null);return;}
      const remaining = snapshot.outageStartedAt + AUTO_RECOVERY_WAIT_MS - Date.now();
      if (remaining <= 0) {void reconnect('automatic');return;}
      setAutoSeconds(Math.ceil(remaining / 1000));
    };
    const unsubscribe = subscribeConnection(checkAutomaticRecovery);
    const appStateSubscription = AppState.addEventListener('change', checkAutomaticRecovery);
    const timer = setInterval(checkAutomaticRecovery, 250);
    checkAutomaticRecovery();
    return () => {stopped = true;clearInterval(timer);unsubscribe();appStateSubscription.remove();retry.current = () => {};};
  }, [userId]);

  const hasFault = !['unknown','connected'].includes(state.phase);
  const visible = !USE_MOCK && (hasFault || (result !== null && !dismissed));
  const icons = {pending:'○',running:'↻',passed:'✓',failed:'✕'};
  return (
    <View style={styles.root}>
      {children}
      {visible && (
        <View style={[styles.banner,{top:insets.top + 60}]} accessibilityLiveRegion="polite">
          <View style={styles.row}>
            <View style={styles.message}>
              <Text style={styles.title}>{state.phase === 'recovering' ? (recoverySource === 'automatic' ? '자동 복구 진행 중…' : '복구 진행 중…') : hasFault ? state.reason : result?.message.startsWith('자동') ? '자동 복구 완료' : '복구 완료'}</Text>
              <Text style={styles.detail}>{result?.message || (autoSeconds !== null ? `마지막 수신 정보입니다. ${autoSeconds}초 후 자동으로 복구를 시도합니다.` : '마지막 수신 정보입니다. 다시 연결을 눌러 복구를 시작하세요.')}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="서버 연결 다시 확인" disabled={state.phase === 'recovering'} onPress={() => retry.current()} style={styles.button}>
              <Text style={styles.title}>{state.phase === 'recovering' ? '복구 중' : result?.ok ? '다시 확인' : '다시 연결'}</Text>
            </Pressable>
          </View>
          {steps.length > 0 && (
            <>
              <Pressable accessibilityRole="button" onPress={() => setDetailsOpen(value => !value)}><Text style={styles.detail}>{detailsOpen ? '복구 과정 접기' : '복구 과정 보기'}</Text></Pressable>
              {detailsOpen && steps.map(step => (
                <View key={step.key} style={styles.step}>
                  <Text style={styles.title}>{icons[step.status]} {step.label}</Text>
                  {step.detail && <Text style={styles.detail}>{step.detail}</Text>}
                </View>
              ))}
            </>
          )}
          {!hasFault && result?.ok && <Pressable accessibilityRole="button" onPress={() => setDismissed(true)}><Text style={styles.detail}>확인 · 닫기</Text></Pressable>}
        </View>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  root:{flex:1},banner:{position:'absolute',left:12,right:12,zIndex:10000,elevation:12,padding:12,borderRadius:10,backgroundColor:'#FFF3CD',gap:8},
  row:{flexDirection:'row',alignItems:'center',gap:10},message:{flex:1},title:{fontSize:13,color:'#664D03',fontWeight:'600'},
  detail:{fontSize:11,color:'#664D03',marginTop:3},step:{paddingTop:5,borderTopWidth:1,borderTopColor:'#E7D7A2'},
  button:{padding:10,borderWidth:1,borderColor:'#C49A29',borderRadius:8},
});

import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import MapView, { Polyline, type Region } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ErrorState } from '@/components/ErrorState';
import {
  BackIcon,
  CalibrateIcon,
  ChevronRightIcon,
  DestinationPinIcon,
  DiamondIcon,
  PersonIcon,
  Pin20Icon,
  WarningIcon,
} from '@/components/icons';
import { ManagerPickerSheet } from '@/components/ManagerPickerSheet';
import { OsmMap } from '@/components/OsmMap';
import { TextField } from '@/components/TextField';
import { VehicleMarker } from '@/components/VehicleMarker';
import { useAsync } from '@/hooks/useAsync';
import {
  ApiError,
  fetchVehicle,
  fetchVehicleManagers,
  isStateConflict,
  previewDispatch,
  sendDispatch,
  userMessage,
} from '@/remote';
import { useAuth } from '@/store/auth';
import { useToast } from '@/store/toast';
import { colors, radius, typography } from '@/theme';
import type { DispatchPreview } from '@/types/dispatch';
import type { LatLng, Vehicle } from '@/types/vehicle';
import { FloatingButton, PrimaryButton, StatCell, StatDivider } from '@/ui';
import { minutesToDrive, VEHICLE_SPEED_KMH } from '@/constants/vehicle';
import { splitDistance } from '@/utils/format';
import { haversineMeters, toMapCoords } from '@/utils/geo';

const DEFAULT_TARGET_NAME = '지도에서 선택한 목적지';
const MAP_DELTA = 0.004;
/** 차량과 이보다 가까운 곳은 목적지로 고를 수 없습니다 (지도를 움직이지 않고 바로 설정하는 경우 등) */
const MIN_DISPATCH_DISTANCE_M = 10;
/** 지도가 멈춘 뒤 이만큼 기다렸다가 경로를 묻습니다 (손을 떼자마자 또 움직이는 경우 요청을 아끼기 위해) */
const PREVIEW_DEBOUNCE_MS = 300;

/**
 * 목적지 선택 (Figma: 목적지 선택 · 지도 이동 중 / 위치 고정 / 경로 미리보기 / 담당자 선택 / 경로 찾기 실패).
 * 한 화면에서 진행합니다 (서버 대시보드처럼):
 * - 지도를 움직여 가운데 핀으로 목적지를 고르면, 지도가 멈출 때마다 그 위치까지의 경로(파란 대시 선)·거리·예상 소요를 바로 보여 줍니다.
 * - 같은 시트에서 목적지 이름·알림 받을 담당자를 정하고 '출발'.
 *
 * 서버(Mock 서버)와 통신합니다 (api/dispatch.ts): 미리보기 POST /api/dispatch/preview, 출발 POST /api/dispatch.
 * 서버 없이 화면만 볼 때는 app/.env.local에 EXPO_PUBLIC_USE_MOCK=1.
 */
export default function DispatchScreen() {
  const { vin } = useLocalSearchParams<{ vin: string }>();
  const insets = useSafeAreaInsets();
  const { data: vehicle, loading, error, reload } = useAsync(() => fetchVehicle(vin), [vin]);

  return (
    <View style={styles.screen}>
      {vehicle ? (
        <DispatchContent vehicle={vehicle} />
      ) : (
        <>
          <OsmMap style={styles.map} attributionStyle={styles.attribution} />
          <View style={[styles.sheet, styles.sheetCenter, { paddingBottom: 24 + insets.bottom }]}>
            {error && !loading ? (
              <ErrorState surface="sheet" error={error} onRetry={reload} />
            ) : loading ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <Text style={styles.sub}>차량을 찾을 수 없어요</Text>
            )}
          </View>
          <TopBar guide="지도를 움직여 목적지를 선택하세요" />
        </>
      )}
    </View>
  );
}

function DispatchContent({ vehicle }: { vehicle: Vehicle }) {
  const insets = useSafeAreaInsets();
  const { manager } = useAuth();
  const { showToast } = useToast();
  const mapRef = useRef<MapView>(null);

  // ── 가운데 핀 위치 ──
  const [center, setCenter] = useState<LatLng>(vehicle.position);
  const [moving, setMoving] = useState(false);

  // ── 경로 미리보기: 지도를 멈출 때마다 자동으로 다시 받습니다 ──
  const [preview, setPreview] = useState<DispatchPreview | null>(null);
  const [previewState, setPreviewState] = useState<'idle' | 'loading' | 'ok' | 'notFound' | 'error'>('idle');
  const previewRequest = useRef(0);

  // ── 출발 정보 ──
  const [targetName, setTargetName] = useState('');
  /** 사용자가 고른 담당자. 고르기 전이면 null → 기본값(defaultNotifyId) */
  const [pickedNotifyId, setPickedNotifyId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sending, setSending] = useState(false);

  // 알림 받을 담당자 목록: 그 차량 담당자. 처음에는 로그인한 본인 (본인이 담당자가 아니면 첫 번째 사람)
  const { data: managers } = useAsync(() => fetchVehicleManagers(vehicle.vin), [vehicle.vin]);
  const defaultNotifyId =
    managers?.find((m) => m.userId === manager?.userId)?.userId ?? managers?.[0]?.userId ?? null;
  const notifyUserId = pickedNotifyId ?? defaultNotifyId;
  const notifyManager = managers?.find((m) => m.userId === notifyUserId);

  const tooClose = haversineMeters(center, vehicle.position) < MIN_DISPATCH_DISTANCE_M;

  const onRegionChange = () => {
    if (moving) return;
    setMoving(true);
    // 지도를 움직이기 시작하면 이전 경로는 핀과 맞지 않으므로 지웁니다.
    previewRequest.current += 1;
    setPreview(null);
    setPreviewState('idle');
  };
  const onRegionChangeComplete = (region: Region) => {
    setCenter({ lat: region.latitude, lng: region.longitude });
    setMoving(false);
  };

  // 지도가 멈추면(잠깐 기다렸다가) 그 위치까지의 경로를 서버에 물어봅니다 (서버 대시보드와 같은 방식).
  // 늦게 도착한 이전 위치의 응답은 버립니다.
  useEffect(() => {
    if (moving || tooClose) return;
    const id = ++previewRequest.current;
    setPreviewState('loading');
    const timer = setTimeout(() => {
      previewDispatch(vehicle, center)
        .then((result) => {
          if (id !== previewRequest.current) return;
          setPreview(result);
          setPreviewState('ok');
        })
        .catch((e: unknown) => {
          if (id !== previewRequest.current) return;
          setPreview(null);
          // 서버 422: 도로망 밖이라 경로를 찾을 수 없음
          setPreviewState(e instanceof ApiError && e.kind === 'invalid' ? 'notFound' : 'error');
        });
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [center, moving, tooClose, vehicle]);

  const moveTo = (p: LatLng) =>
    mapRef.current?.animateToRegion({ latitude: p.lat, longitude: p.lng, latitudeDelta: MAP_DELTA, longitudeDelta: MAP_DELTA });

  /** '출발': 배차 요청 후 차량 상세로 돌아갑니다 */
  const depart = async () => {
    if (!preview || !notifyUserId) return;
    setSending(true);
    try {
      await sendDispatch(vehicle, { target: preview.target, targetName, notifyUserId }, manager?.userId ?? '');
      showToast('주행을 시작했어요', 'info');
      router.back();
    } catch (e) {
      showToast(userMessage(e));
      // 409: 그사이 차량 상태가 바뀌어 배차할 수 없음 → 차량 상세로 돌아가 바뀐 상태를 보여 줍니다
      // (상세 화면은 다시 보일 때 최신 상태를 불러옵니다).
      if (isStateConflict(e)) router.back();
      else setSending(false);
    }
  };

  const ready = previewState === 'ok' && preview !== null && !moving;
  const minutes = ready ? minutesToDrive(preview.distanceM) : 0;
  const [distValue, distUnit] = ready ? splitDistance(preview.distanceM) : ['–', undefined];

  // 선택한 위치 줄: 지도를 움직이는 중 / 차량 위치 / 경로 찾는 중 / 경로 없음 / 실패 / 준비됨
  let place: React.ReactNode;
  if (moving) {
    place = <PlaceRow caption="선택한 위치" title="위치를 맞추는 중…" sub="지도를 멈추면 경로가 바로 보여요" muted />;
  } else if (tooClose) {
    place = <PlaceRow caption="선택한 위치" title="지금 차량이 있는 곳이에요" sub="지도를 움직여 목적지에 핀을 맞춰 주세요" muted />;
  } else if (previewState === 'notFound') {
    place = (
      <PlaceRow tone="danger" caption="경로를 찾을 수 없어요" title="이 위치까지 갈 수 있는 도로가 없어요" sub="도로와 가까운 곳으로 핀을 옮겨 주세요" />
    );
  } else if (previewState === 'error') {
    place = (
      <PlaceRow tone="danger" caption="경로를 불러오지 못했어요" title="서버에 연결할 수 없어요" sub="지도를 조금 움직이면 다시 시도해요" />
    );
  } else if (!ready) {
    place = <PlaceRow caption="선택한 위치" title="경로를 찾는 중…" sub={formatCoord(center)} muted />;
  } else {
    place = (
      <PlaceRow
        caption="선택한 위치"
        title="지도에서 선택한 위치"
        sub={
          preview.snapDistanceM >= 1
            ? `도로 위 가장 가까운 곳(${Math.round(preview.snapDistanceM)}m)으로 맞췄어요`
            : formatCoord(preview.target)
        }
      />
    );
  }

  return (
    <>
      {/* ── 지도 ── */}
      <View style={styles.map}>
        <OsmMap
          ref={mapRef}
          style={StyleSheet.absoluteFill}
          attributionStyle={styles.attribution}
          initialRegion={{
            latitude: vehicle.position.lat,
            longitude: vehicle.position.lng,
            latitudeDelta: MAP_DELTA,
            longitudeDelta: MAP_DELTA,
          }}
          onRegionChange={onRegionChange}
          onRegionChangeComplete={onRegionChangeComplete}
        >
          {ready && (
            <>
              {/* 미리보기 경로: 흰 테두리 + 파란 대시 선 */}
              <Polyline coordinates={toMapCoords(preview.path)} strokeColor={colors.sheet} strokeWidth={9} />
              <Polyline
                coordinates={toMapCoords(preview.path)}
                strokeColor={colors.routePreview}
                strokeWidth={5}
                // 아직 출발 전이라 끊어진 선(대시)으로 그립니다 (출발 후 차량 상세에서는 실선).
                // 끝을 둥글게 하면 점처럼 보여서 각지게(butt) 그립니다.
                lineDashPattern={[60, 30]}
                lineCap="butt"
              />
            </>
          )}
          <VehicleMarker vehicle={vehicle} />
        </OsmMap>

        {/* 지도 가운데 고정 핀: 지도만 움직이고 핀은 그대로. 핀 끝이 지도 정중앙 */}
        <View pointerEvents="none" style={[styles.centerPin, moving && styles.centerPinLifted]}>
          {ready && (
            <View style={styles.centerPinLabel}>
              <PinLabel text="목적지" />
            </View>
          )}
          <DestinationPinIcon width={PIN_W} height={PIN_H} />
        </View>
        <View pointerEvents="none" style={[styles.pinShadow, moving && { opacity: 0.4 }]} />

        <FloatingButton label="차량 위치로 이동" style={styles.locate} onPress={() => moveTo(vehicle.position)}>
          <CalibrateIcon width={20} height={20} />
        </FloatingButton>
      </View>

      {/* ── 바텀 시트: 선택한 위치 · 경로 정보 · 이름 · 담당자 · 출발 (한 화면) ── */}
      <View style={styles.sheet}>
        <ScrollView
          bounces={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.sheetContent, { paddingBottom: 8 + insets.bottom }]}
        >
          <View style={styles.handle} />
          {place}

          <View style={styles.stats}>
            <StatCell label="경로 거리" value={distValue} unit={distUnit} muted={!ready} />
            <StatDivider />
            <StatCell label="예상 소요" value={ready ? `${minutes}` : '–'} unit={ready ? '분' : undefined} muted={!ready} />
            <StatDivider />
            <StatCell label="주행 속도" value={`${VEHICLE_SPEED_KMH}`} unit="km/h" />
          </View>

          <TextField
            label="목적지 이름 (선택)"
            value={targetName}
            onChangeText={setTargetName}
            placeholder={DEFAULT_TARGET_NAME}
            maxLength={30}
            returnKeyType="done"
          />

          <Pressable
            style={({ pressed }) => [styles.managerRow, pressed && { opacity: 0.8 }]}
            onPress={() => setPickerOpen(true)}
            disabled={!managers?.length}
            accessibilityRole="button"
            accessibilityLabel={`알림 받을 담당자, ${notifyManager?.name ?? '없음'}, 바꾸기`}
          >
            <View style={styles.personIcon}>
              <PersonIcon width={20} height={20} />
            </View>
            <View style={styles.rowText}>
              <Text style={styles.caption}>알림 받을 담당자</Text>
              <Text style={styles.managerName} numberOfLines={1}>
                {notifyManager?.name ?? '담당자를 불러오는 중…'}
              </Text>
              {notifyManager && (
                <Text style={styles.sub} numberOfLines={1}>
                  {notifyManager.phone} · 출발·도착 알림
                </Text>
              )}
            </View>
            <ChevronRightIcon width={20} height={20} />
          </Pressable>

          <PrimaryButton
            label="출발"
            icon={<DiamondIcon width={20} height={20} />}
            disabled={!ready || !notifyUserId}
            loading={sending}
            onPress={depart}
          />
        </ScrollView>
      </View>

      <TopBar guide={`${vehicle.vin} · 지도를 움직여 목적지를 고르세요`} />

      <ManagerPickerSheet
        visible={pickerOpen}
        managers={managers ?? []}
        selectedId={notifyUserId}
        myUserId={manager?.userId}
        onClose={() => setPickerOpen(false)}
        onConfirm={(id) => {
          setPickedNotifyId(id);
          setPickerOpen(false);
        }}
      />
    </>
  );
}

/** 뒤로 버튼 + 안내 문구 */
function TopBar({ guide }: { guide: string }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.topBar, { top: insets.top + 6 }]} pointerEvents="box-none">
      <FloatingButton label="뒤로" onPress={() => router.back()}>
        <BackIcon width={20} height={20} />
      </FloatingButton>
      <View style={styles.guide}>
        <Text style={styles.guideText}>{guide}</Text>
      </View>
      <View style={styles.topSpacer} />
    </View>
  );
}

/** 핀 위 검은 말풍선 (여기로 설정 / 목적지) */
function PinLabel({ text }: { text: string }) {
  return (
    <View style={styles.pinLabel}>
      <Text style={styles.pinLabelText}>{text}</Text>
    </View>
  );
}

/** 선택한 위치 (아이콘 + 캡션·제목·보조) */
function PlaceRow({
  caption,
  title,
  sub,
  tone,
  muted,
}: {
  caption: string;
  title: string;
  sub: string;
  tone?: 'danger';
  muted?: boolean;
}) {
  const danger = tone === 'danger';
  return (
    <View style={styles.row} accessibilityLiveRegion="polite">
      <View style={[styles.placeIcon, { backgroundColor: danger ? colors.dangerSubtle : colors.accentSubtle }]}>
        {danger ? <WarningIcon width={20} height={20} color={colors.danger} /> : <Pin20Icon width={20} height={20} />}
      </View>
      <View style={styles.rowText}>
        <Text style={[styles.caption, danger && { color: colors.danger }]}>{caption}</Text>
        <Text style={[styles.placeTitle, muted && { color: colors.textTertiary }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {sub}
        </Text>
      </View>
    </View>
  );
}


const formatCoord = (p: LatLng) => `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;

const PIN_W = 36;
const PIN_H = 48;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.sheet },
  // 지도는 시트 위 영역만 차지해서, 지도 가운데 = 보이는 영역 가운데 (가운데 핀 좌표가 정확함)
  map: { flex: 1, marginBottom: -24, backgroundColor: '#E8ECF1' },
  attribution: { bottom: 28 },

  topBar: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', alignItems: 'center', gap: 8 },
  topSpacer: { width: 40 },
  guide: {
    flex: 1,
    alignItems: 'center',
  },
  guideText: {
    ...typography.label12,
    color: colors.ink,
    backgroundColor: colors.sheet,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.pill,
    overflow: 'hidden',
  },

  // 핀 끝이 지도 정중앙(= 지도가 알려 주는 가운데 좌표)에 오도록 핀 높이만큼 올립니다. 움직이는 중에는 살짝 더 띄움
  centerPin: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: PIN_W,
    height: PIN_H,
    alignItems: 'center',
    transform: [{ translateX: -PIN_W / 2 }, { translateY: -PIN_H }],
  },
  centerPinLifted: { transform: [{ translateX: -PIN_W / 2 }, { translateY: -PIN_H - 10 }] },
  // 말풍선은 핀 위에 따로 띄워서 핀 위치가 바뀌지 않게 합니다
  centerPinLabel: { position: 'absolute', bottom: PIN_H, width: 160, left: (PIN_W - 160) / 2, alignItems: 'center' },
  pinShadow: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: 14,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(14, 17, 22, 0.25)',
    transform: [{ translateX: -7 }, { translateY: -2.5 }],
  },
  markerWrap: { alignItems: 'center' },
  pinLabel: {
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.ink,
  },
  pinLabelText: { ...typography.label12, color: colors.onInk },
  locate: { position: 'absolute', right: 16, bottom: 24 + 16, width: 44, height: 44, borderRadius: 22 },

  sheet: {
    maxHeight: '70%',
    backgroundColor: colors.sheet,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    boxShadow: '0px -4px 20px rgba(13, 18, 23, 0.07)',
  },
  sheetCenter: { minHeight: 220, alignItems: 'center', justifyContent: 'center' },
  sheetContent: { paddingHorizontal: 20, paddingTop: 8, gap: 16 },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: colors.hairline },

  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  vehicleImage: { width: 66, height: 58 },
  caption: { ...typography.caption11, color: colors.textTertiary },
  vehicleId: { ...typography.title17, color: colors.ink },
  placeIcon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  placeTitle: { ...typography.section14, color: colors.ink },
  sub: { ...typography.body13, color: colors.textSecondary },

  destBlock: { gap: 8 },
  coord: { ...typography.body13, color: colors.textTertiary },
  snapNote: { ...typography.body13, color: colors.textSecondary },
  stats: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    borderRadius: radius.lg,
    backgroundColor: colors.subtle,
  },
  managerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingLeft: 14,
    paddingRight: 10,
    borderRadius: 14,
    backgroundColor: colors.subtle,
  },
  personIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sheet,
  },
  managerName: { ...typography.section14, color: colors.ink },
  buttons: { flexDirection: 'row', gap: 10 },
  reselect: { width: 120 },
  depart: { flex: 1 },
});

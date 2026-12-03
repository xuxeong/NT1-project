import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import MapView, { Marker, Polyline } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CancelTaskDialog, ConfirmDialog } from '@/components/ConfirmDialog';
import { FaultCard } from '@/components/FaultCard';
import { FaultReportModal } from '@/components/FaultReportModal';
import { ErrorState } from '@/components/ErrorState';
import { getConnection, subscribeRecovered } from '@/api/connection';
import {
  BulbIcon,
  CalibrateIcon,
  ChevronRightIcon,
  CloseIcon,
  DiamondIcon,
  DoorIcon,
  FlagLineIcon,
  GamepadIcon,
  ListIcon,
  LogIcon,
  MonitoringIcon,
  NavigationIcon,
  PauseIcon,
  Pin20Icon,
  PlayOnAccentIcon,
  PowerIcon,
  SensorIcon,
  SpeakerIcon,
  WarningIcon,
} from '@/components/icons';
import { OsmMap } from '@/components/OsmMap';
import { SkeletonGroup, VehicleDetailSkeleton } from '@/components/Skeleton';
import { StatusChip, type ChipTone } from '@/components/StatusChip';
import { DriveTypeSheet } from '@/components/DriveTypeSheet';
import { SensorStatusSheet } from '@/components/SensorStatusSheet';
import { TaskInfoSheet } from '@/components/TaskInfoSheet';
import { VehicleMarker } from '@/components/VehicleMarker';
import { C_TRACK_CENTER, MAP_ATTRIBUTION } from '@/constants/map';
import { useAsync } from '@/hooks/useAsync';
import { useVehicleCommunication } from '@/hooks/useVehicleCommunication';
import { useUserLocation } from '@/hooks/useUserLocation';
import {
  fetchRoute,
  fetchVehicle,
  isStateConflict,
  sendVehicleAction,
  sendVehicleFaultReport,
  userMessage,
} from '@/remote';
import type { VehicleAction } from '@/mocks/vehicleActions';
import { useAuth } from '@/store/auth';
import { useNotifications } from '@/store/notifications';
import { useToast } from '@/store/toast';
import { colors, radius, typography } from '@/theme';
import type { LatLng, OperationStatus, Vehicle } from '@/types/vehicle';
import {
  ControlItem,
  FloatingButton,
  PrimaryButton,
  SecondaryButton,
  StatCell,
  StatDivider,
} from '@/ui';
import { distanceReference, formatDistance, haversineMeters, toMapCoords } from '@/utils/geo';
import { getVehicleStatus } from '@/utils/vehicleStatus';

const vehicleImage = require('../../../assets/images/vehicle-n3-card.png');

/** 운영 상태 칩 (서버 operation_status). 주행 여부가 아니라 차량을 운영에 투입했는지를 나타냅니다 */
const OPERATION: Record<OperationStatus, { label: string; tone: ChipTone }> = {
  active: { label: '정상 운영', tone: 'success' },
  trial: { label: '시범 운영', tone: 'accent' },
  suspended: { label: '운영 중지', tone: 'danger' },
};

/** 닫기: 이전 화면이 없으면(링크·알림으로 바로 열린 경우) 차량 목록으로 이동합니다. */
const closeDetail = () => (router.canGoBack() ? router.back() : router.replace('/'));

/**
 * 주행 중일 때 차량 상태를 다시 불러오는 주기 (서버 실시간 위치 갱신과 같은 1초).
 */
const LIVE_REFRESH_MS = 1000;
/** 정차·일시정지 중 대시보드 제어·장애 주입/해제를 반영하기 위한 조회 주기 (목록 탭과 같은 3초) */
const IDLE_REFRESH_MS = 3000;
/** 주행 중 남은 경로를 다시 받는 주기 (차량 위치 갱신과 같은 1초) */
const ROUTE_REFRESH_MS = 1000;




/**
 * 차량 상세 (Figma: 차량 상세 화면 · 대기 / 작업 중 / 일시 정지 / 전원 꺼짐).
 * 차량 상태에 따라 가운데 영역과 버튼이 바뀝니다.
 *
 * 서버(Mock 서버)와 통신합니다 (api/). 버튼을 누르면 서버에 요청하고, 성공하면 서버의 바뀐 상태로 갱신합니다.
 * 서버 없이 화면만 볼 때는 app/.env.local에 EXPO_PUBLIC_USE_MOCK=1 (화면 안에서만 상태가 바뀜).
 * 불러오는 중에는 회색 뼈대, 실패하면 오류 안내, 버튼 요청 중에는 버튼 로딩, 요청 실패는 토스트로 보여 줍니다.
 */
export default function VehicleDetailScreen() {
  const { vin } = useLocalSearchParams<{ vin: string }>();
  const insets = useSafeAreaInsets();
  const userLocation = useUserLocation();
  const { showToast } = useToast();
  const { refresh: refreshNotifications } = useNotifications();
  const { manager } = useAuth();
  /** 구현 범위에서 제외된 제어 기능 (NT1 11/16 확정). 화면에는 두고 누르면 안내만 합니다. */
  const comingSoon = () => showToast('추후 지원 예정인 기능이에요', 'info');
  const { data, loading, error, reload } = useAsync(() => fetchVehicle(vin), [vin]);
  const [vehicle, setVehicle] = useState<Vehicle | undefined>(undefined);
  const communication = useVehicleCommunication(vehicle);
  /** 서버 응답을 기다리는 제어 요청 (그동안 해당 버튼에 로딩 표시) */
  const [pending, setPending] = useState<VehicleAction | null>(null);
  const [taskSheetOpen, setTaskSheetOpen] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [driveTypeOpen, setDriveTypeOpen] = useState(false);
  const [sensorSheetOpen, setSensorSheetOpen] = useState(false);
  const [faultOpen, setFaultOpen] = useState(false);
  const [powerOffConfirmOpen, setPowerOffConfirmOpen] = useState(false);

  // ── 아래 시트: 지도 위에 떠 있고, 손잡이(와 차량 정보 줄)를 손가락으로 끌면 시트가 따라서 내려가고 올라옵니다.
  //    지도 크기는 그대로라서 끊김이 없고, 놓으면 접힘/펼침 중 가까운 쪽으로 붙습니다. ──
  const { height: windowHeight } = useWindowDimensions();
  /** 시트가 아래로 내려간 거리. 0 = 펼침, 최대값 = 접힘(손잡이와 차량 정보 줄만 보임) */
  const sheetOffset = useRef(new Animated.Value(0)).current;
  /** 시트 전체 높이. 처음 재기 전에는 null (그동안 시트를 보이지 않게 둠) */
  const [sheetH, setSheetH] = useState<number | null>(null);
  /** 손잡이 + 차량 정보 줄의 높이. 접으면 이 부분만 남깁니다 */
  const [headerHeight, setHeaderHeight] = useState(0);
  const [sheetCollapsed, setSheetCollapsed] = useState(false);
  // 끄는 동안 쓰는 최신 값 (PanResponder는 한 번만 만들어서 state 대신 ref로 읽음)
  const sheetLive = useRef({ offset: 0, max: 0, start: 0, collapsed: false });
  sheetLive.current.max = Math.max((sheetH ?? 0) - (headerHeight + 8 + insets.bottom), 0);

  useEffect(() => {
    const id = sheetOffset.addListener(({ value }) => {
      sheetLive.current.offset = value;
    });
    return () => sheetOffset.removeListener(id);
  }, [sheetOffset]);

  const settleSheet = (to: number) => {
    sheetLive.current.collapsed = to > 0;
    setSheetCollapsed(sheetLive.current.collapsed);
    Animated.timing(sheetOffset, {
      toValue: to,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  };
  const settleSheetRef = useRef(settleSheet);
  settleSheetRef.current = settleSheet;

  const sheetResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        sheetOffset.stopAnimation();
        sheetLive.current.start = sheetLive.current.offset;
      },
      onPanResponderMove: (_, g) => {
        const { max, start } = sheetLive.current;
        sheetOffset.setValue(Math.max(0, Math.min(max, start + g.dy))); // 아래로 끌면(dy>0) 내려감
      },
      onPanResponderRelease: (_, g) => {
        const { max, offset, collapsed } = sheetLive.current;
        const tap = Math.abs(g.dx) < 6 && Math.abs(g.dy) < 6;
        let to: number;
        if (tap) to = collapsed ? 0 : max; // 짧게 누르면 접기/펴기를 번갈아
        else if (Math.abs(g.vy) > 0.4) to = g.vy > 0 ? max : 0; // 빠르게 쓸면 쓴 방향으로
        else to = offset > max / 2 ? max : 0; // 천천히 끌었으면 가까운 쪽으로
        settleSheetRef.current(to);
      },
      onPanResponderTerminate: () => {
        const { max, offset } = sheetLive.current;
        settleSheetRef.current(offset > max / 2 ? max : 0);
      },
    }),
  ).current;

  /** 시트 높이를 잴 때마다: 접힌 상태였다면 접힌 채로 새 높이에 맞춥니다 */
  const onSheetLayout = (height: number) => {
    setSheetH(height);
    if (sheetLive.current.collapsed) {
      sheetOffset.setValue(Math.max(height - (headerHeight + 8 + insets.bottom), 0));
    }
  };

  useEffect(() => {
    if (data) setVehicle(data);
  }, [data]);

  // 목적지 선택 화면 등에서 돌아오면 최신 상태로 다시 불러옵니다 (처음 열 때는 위 useAsync가 불러옴)
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      reload();
    }, [reload]),
  );

  // 화면을 보는 동안 주기적으로 다시 불러와 차량 위치·센서·장애 주입/해제·대시보드 제어를 반영합니다.
  // 주행 중은 1초, 정차·일시정지 중은 3초 주기로 갱신하며 버튼 요청 중에는 응답과 섞이지 않도록 건너뜁니다.
  const driving = vehicle?.missionStatus === 1;
  const loaded = vehicle !== undefined;
  const pendingRef = useRef(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);
  useFocusEffect(
    useCallback(() => {
      if (!loaded) return;
      const intervalMs = driving ? LIVE_REFRESH_MS : IDLE_REFRESH_MS;
      let busy = false;
      let cancelled = false;
      const timer = setInterval(() => {
        if (pendingRef.current || busy || !['unknown','connected'].includes(getConnection().phase)) return;
        busy = true;
        const recoveredAt = getConnection().recoveredAt;
        fetchVehicle(vin)
          .then((next) => {
            if (!next || pendingRef.current || cancelled || recoveredAt !== getConnection().recoveredAt) return;
            setVehicle(next);
            // 주행 중 방금 도착했으면 알림을 바로 조회해서 도착 확인 창을 기다림 없이 띄웁니다 (평소엔 10초 주기)
            if (driving && next.missionStatus === 3) refreshNotifications();
          })
          .catch(() => {
            // 공통 연결 복구가 정상 상태를 확인한 뒤 다음 조회를 진행합니다.
          })
          .finally(() => {busy = false;});
      }, intervalMs);
      return () => {cancelled = true; clearInterval(timer);};
    }, [loaded, driving, vin, refreshNotifications]),
  );

  // 작업 중이면 확정 경로를 지도에 그립니다 (서버: GET /api/dispatch/{vehicle_id}/route).
  // 서버는 현재 위치부터 목적지까지 '남은 경로'를 주므로, 주행 중에는 1초마다 다시 받아서 지나온 선을 지웁니다.
  // 일시정지 중에는 남은 경로가 바뀌지 않아 한 번만 받습니다.
  // 작업이 끝나면 지도는 inMission 조건으로 경로를 숨기므로 따로 비우지 않습니다.
  const missionKey = vehicle?.mission?.missionSubId;
  const activeMission = vehicle?.missionStatus === 1 || vehicle?.missionStatus === 2;
  const [route, setRoute] = useState<LatLng[]>([]);
  const mapRef = useRef<MapView>(null);
  useEffect(() => {
    if (!activeMission) return;
    let cancelled = false;
    let version = 0;
    const reloadRoute = () => {
      const id = ++version;
      fetchRoute(vin)
        .then(path => !cancelled && id === version && setRoute(path))
        .catch(() => !cancelled && id === version && setRoute([]));
    };
    reloadRoute();
    const unsubscribe = subscribeRecovered(reloadRoute);
    // 주행 중: 1초마다 남은 경로 갱신 (서버 연결이 끊긴 동안에는 공통 복구가 끝날 때까지 쉼)
    const timer = driving
      ? setInterval(() => {
          if (['unknown', 'connected'].includes(getConnection().phase)) reloadRoute();
        }, ROUTE_REFRESH_MS)
      : null;
    return () => {
      cancelled = true;
      unsubscribe();
      if (timer) clearInterval(timer);
    };
  }, [vin, activeMission, missionKey, driving]);

  // 지도 따라가기: 상세 화면에 들어오면 기본으로 켜져서 차량이 지도 가운데에 오고, 움직이면 계속 따라갑니다.
  // 사용자가 지도를 손으로 움직이면(onPanDrag) 꺼지고, 시트 오른쪽 위 '차량 위치로 이동' 버튼을 누르면
  // 다시 켜지면서 차량을 가운데로 옮깁니다 (확대 정도는 그대로).
  // 이 지도는 위쪽 버튼 줄과 시트만큼 mapPadding이 있어서, 가리지 않는 영역의 가운데에 차량이 옵니다.
  const [following, setFollowing] = useState(true);
  const [mapReady, setMapReady] = useState(false);
  const followLat = vehicle?.position.lat;
  const followLng = vehicle?.position.lng;
  const centerOnVehicle = useCallback(() => {
    if (followLat === undefined || followLng === undefined) return;
    mapRef.current?.animateCamera({ center: { latitude: followLat, longitude: followLng } }, { duration: 800 });
  }, [followLat, followLng]);
  // 지도 준비가 끝났을 때, 차량 위치가 바뀔 때, 시트 높이가 정해질 때(가운데 위치가 달라짐) 다시 맞춥니다.
  useEffect(() => {
    if (mapReady && following) centerOnVehicle();
  }, [mapReady, following, centerOnVehicle, sheetH]);

  const topBar = (onSensorsPress?: () => void, onFaultPress?: () => void) => (
    <View style={[styles.topBar, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
      <FloatingButton label="닫기" onPress={closeDetail}>
        <CloseIcon width={18} height={18} color={colors.ink} />
      </FloatingButton>
      <View style={styles.topActions}>
        <FloatingButton label="센서 상태" onPress={onSensorsPress}>
          <SensorIcon width={18} height={18} />
        </FloatingButton>
        <FloatingButton
          label="고장 신고"
          style={styles.faultButton}
          onPress={onFaultPress}
        >
          <WarningIcon width={16} height={16} color={colors.danger} />
          <Text style={styles.faultLabel}>고장 신고</Text>
        </FloatingButton>
      </View>
    </View>
  );

  // 처음 불러오는 중이거나 실패: 지도(C-Track) + 시트에 회색 뼈대 또는 오류 안내
  if (!vehicle && (loading || error)) {
    return (
      <View style={styles.screen}>
        <View style={styles.mapArea}>
          <OsmMap
            key="loading"
            style={StyleSheet.absoluteFill}
            attributionStyle={styles.attribution}
            initialRegion={{
              latitude: C_TRACK_CENTER.lat,
              longitude: C_TRACK_CENTER.lng,
              latitudeDelta: 0.004,
              longitudeDelta: 0.004,
            }}
          />
          {topBar()}
        </View>
        <View style={styles.sheet}>
          <View style={[styles.sheetContent, { paddingBottom: 8 + insets.bottom }]}>
            <View style={styles.handle} />
            {error && !loading ? (
              <ErrorState surface="sheet" error={error} onRetry={reload} style={styles.sheetError} />
            ) : (
              <SkeletonGroup>
                <VehicleDetailSkeleton />
              </SkeletonGroup>
            )}
          </View>
        </View>
      </View>
    );
  }

  if (!vehicle) {
    return (
      <View style={[styles.notFound, { paddingTop: insets.top }]}>
        <Text style={styles.notFoundText}>차량을 찾을 수 없어요</Text>
        <SecondaryButton label="목록으로" onPress={closeDetail} />
      </View>
    );
  }

  /** 제어 요청을 보내고, 성공하면 바뀐 상태로 화면을 갱신합니다. 실패하면 토스트로 알리고, 409면 상태를 다시 불러옵니다. */
  const act = async (...actions: VehicleAction[]) => {
    if (pending) return;
    setPending(actions[actions.length - 1]);
    try {
      let next = vehicle;
      for (const a of actions) next = await sendVehicleAction(next, a);
      setVehicle(next);
    } catch (e) {
      showToast(userMessage(e));
      // 409: 그사이 차량 상태가 바뀜 → 최신 상태를 다시 받아 상태 칩·버튼을 맞춥니다.
      if (isStateConflict(e)) reload();
    } finally {
      setPending(null);
    }
  };

  /** 고장 신고 (FaultReportModal에서 호출). 실패하면 예외를 그대로 넘겨 화면에 오류 문구를 띄웁니다. */
  const reportFault = async (reason: string) => {
    const next = await sendVehicleFaultReport(vehicle, reason, manager?.userId ?? '');
    setVehicle(next);
    setFaultOpen(false);
    showToast('고장 신고를 접수했어요');
    // 담당자 모두에게 간 신고 알림을 목록에 바로 반영합니다 (내가 보낸 알림이라 토스트는 생략됨)
    refreshNotifications();
  };

  const poweredOff = vehicle.driveMode === 0;
  const inMission = !poweredOff && (vehicle.missionStatus === 1 || vehicle.missionStatus === 2);
  const paused = vehicle.missionStatus === 2;
  const operation = vehicle.operationStatus === 'suspended' ? OPERATION[vehicle.operationStatus] : communication.badge ?? OPERATION[vehicle.operationStatus];
  const status = getVehicleStatus(vehicle);
  const distance = formatDistance(haversineMeters(distanceReference(userLocation), vehicle.position));
  const { lat, lng } = vehicle.position;

  const onPowerPress = () => {
    if (poweredOff) {
      act('powerOn');
      return;
    }
    if (vehicle.speed > 0) {
      showToast('주행 중에는 전원을 끌 수 없어요');
      return;
    }
    setPowerOffConfirmOpen(true);
  };

  return (
    <View style={styles.screen}>
      {/* ── 지도 ── */}
      <View style={StyleSheet.absoluteFill}>
        <OsmMap
          ref={mapRef}
          key={vehicle.vin}
          style={StyleSheet.absoluteFill}
          onMapReady={() => setMapReady(true)}
          onPanDrag={() => setFollowing(false)}
          // 출처 표시는 시트를 따라 움직이도록 시트 위에 따로 그립니다 (아래 sheetAttribution)
          attributionStyle={styles.attributionHidden}
          initialRegion={{ latitude: lat, longitude: lng, latitudeDelta: 0.004, longitudeDelta: 0.004 }}
          // 위쪽 버튼 줄과 펼친 시트에 가려지지 않는 영역의 가운데에 차량이 오도록 여백을 줍니다.
          mapPadding={{ top: insets.top + 48, right: 0, bottom: Math.max((sheetH ?? windowHeight * 0.5) - 24, 0), left: 0 }}
        >
          {inMission && route.length > 1 && (
            <>
              {/* 확정 경로: 흰 테두리 + 파란 실선, 끝에 목적지 깃발 (Figma: 차량 상세 화면 · 작업 중 경로선) */}
              <Polyline coordinates={toMapCoords(route)} strokeColor={colors.sheet} strokeWidth={9} />
              <Polyline coordinates={toMapCoords(route)} strokeColor={colors.routeConfirmed} strokeWidth={5} />
              <Marker
                coordinate={toMapCoords(route)[route.length - 1]}
                anchor={{ x: 0.5, y: 0.5 }}
              >
                <View style={styles.destMarker}>
                  <FlagLineIcon width={18} height={18} color={colors.routeConfirmed} />
                </View>
              </Marker>
            </>
          )}
          <VehicleMarker vehicle={vehicle} />
        </OsmMap>
        {topBar(
          () => setSensorSheetOpen(true),
          () => setFaultOpen(true),
        )}
      </View>

      {/* ── 바텀 시트 ── */}
      <Animated.View
        style={[
          styles.sheetFloat,
          // 높이를 재기 전에는 보이지 않게 둡니다 (처음에 위로 튀어 보이지 않도록)
          { opacity: sheetH === null ? 0 : 1, transform: [{ translateY: sheetOffset }] },
        ]}
        onLayout={(e) => onSheetLayout(e.nativeEvent.layout.height)}
      >
        {/* 지도 출처 표시(OSM 이용 조건): 시트 윗변에 붙어 함께 움직여서 시트에 가려지지 않습니다 */}
        <Text style={styles.sheetAttribution}>{MAP_ATTRIBUTION}</Text>

        {/* 손잡이 + 차량 정보 줄: 여기를 끌어서 시트를 내리고 올립니다 */}
        <View
          style={styles.sheetHeader}
          onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}
          accessible
          accessibilityRole="button"
          accessibilityLabel={sheetCollapsed ? '차량 정보 펼치기' : '차량 정보 접고 지도 크게 보기'}
          {...sheetResponder.panHandlers}
        >
          <View style={styles.handle} />

          {/* 01 차량 ID · 02 운행 상태 · 03 AOI */}
          <View style={styles.infoRow}>
            <Image source={vehicleImage} style={styles.vehicleImage} resizeMode="cover" />
            <View style={styles.infoText}>
              <Text style={styles.aoi} numberOfLines={1}>
                {vehicle.parkName}
              </Text>
              <Text style={styles.vehicleId} numberOfLines={1} adjustsFontSizeToFit>
                {vehicle.vin}
              </Text>
              {/* 운행 상태는 표시만 합니다 (누를 수 없음) */}
              <View style={styles.operationChip}>
                <StatusChip label={operation.label} tone={operation.tone} />
              </View>
            </View>
          </View>
        </View>

        <ScrollView
          style={{ maxHeight: Math.max(windowHeight * 0.82 - headerHeight, 0) }}
          contentContainerStyle={[styles.sheetScrollContent, { paddingBottom: 8 + insets.bottom }]}
          bounces={false}
          showsVerticalScrollIndicator={false}
        >
          {/* 04 주행 가능 · 15 배터리 · 16 통신 지연 · 07/08 기어(속도)·주행 모드 */}
          <View style={styles.stats}>
            <StatCell label="주행 가능" value={`${Math.round(vehicle.mile)}`} unit="km" />
            <StatDivider />
            <StatCell label="배터리" value={`${Math.round(vehicle.realBattery)}`} unit="%" />
            <StatDivider />
            {poweredOff ? (
              <StatCell label="통신 지연" value="–" muted />
            ) : (
              <StatCell label="통신 지연" value={communication.latencyText} unit={communication.latencyUnit} tone={communication.delayWarning ? 'danger' : 'normal'} />
            )}
            <StatDivider />
            {poweredOff ? (
              <StatCell label="기어 · 전원 꺼짐" value={vehicle.gear} />
            ) : (
              <StatCell
                label={
                  <>
                    {inMission ? '속도 · ' : '기어 · '}
                    <Text style={{ color: colors.accent }}>AUTO</Text>
                  </>
                }
                value={inMission ? `${Math.round(vehicle.speed)}` : vehicle.gear}
                unit={inMission ? 'km/h' : undefined}
              />
            )}
          </View>

          {vehicle.faultReport && (
            <FaultCard
              report={vehicle.faultReport}
              clearing={pending === 'clearFault'}
              onClear={() => act('clearFault')}
            />
          )}

          {inMission ? (
            /* 이동 정보 카드(누르면 작업 정보) + 일시정지/주행 재개. 카드와 버튼 사이 20px */
            <View style={styles.taskArea}>
              <Pressable
                style={({ pressed }) => [styles.placeRow, styles.taskCard, pressed && { opacity: 0.85 }]}
                accessibilityRole="button"
                accessibilityLabel={`${paused ? '정차 중' : '이동 중'}, ${vehicle.mission?.endStationName ?? '목적지'}, 작업 정보 보기`}
                onPress={() => setTaskSheetOpen(true)}
              >
                <View style={styles.placeIcon}>
                  <NavigationIcon width={20} height={20} />
                </View>
                <View style={styles.placeText}>
                  <View style={styles.moveState}>
                    <Text style={styles.caption}>{paused ? '정차 중' : '이동 중'}</Text>
                    <ListIcon width={12} height={12} />
                  </View>
                  <Text style={styles.placeName} numberOfLines={1}>
                    {vehicle.mission?.endStationName ?? '목적지'}
                  </Text>
                </View>
                <StatusChip label={paused ? '일시 정지' : '작업 중'} tone={paused ? 'danger' : 'accent'} />
                <ChevronRightIcon width={20} height={20} />
              </Pressable>
              {paused ? (
                <PrimaryButton
                  label="주행 재개"
                  icon={<PlayOnAccentIcon width={20} height={20} />}
                  disabled={vehicle.faultStatus === 1}
                  loading={pending === 'resume'}
                  onPress={() => act('resume')}
                />
              ) : (
                <SecondaryButton
                  label="일시정지"
                  icon={<PauseIcon width={20} height={20} />}
                  loading={pending === 'pause'}
                  onPress={() => act('pause')}
                />
              )}
            </View>
          ) : (
            /* 현재 위치 + 주행 시작 */
            <View style={styles.middle}>
              <View style={styles.placeRow}>
                <View style={styles.placeIcon}>
                  <Pin20Icon width={20} height={20} />
                </View>
                <View style={styles.placeText}>
                  <Text style={styles.caption}>현재 위치</Text>
                  <Text style={styles.placeName} numberOfLines={1}>
                    {vehicle.parkName}
                  </Text>
                  <View style={styles.distanceRow}>
                    <Text style={styles.distanceLabel}>거리</Text>
                    <Text style={styles.distanceValue}>{distance}</Text>
                  </View>
                </View>
                {!poweredOff && <StatusChip label={status.label} tone={status.tone} />}
              </View>
              {!poweredOff && (
                <PrimaryButton
                  label="주행 시작"
                  icon={<DiamondIcon width={20} height={20} />}
                  disabled={vehicle.vehicleAvailable !== 0}
                  onPress={() => setDriveTypeOpen(true)}
                />
              )}
            </View>
          )}

          <View style={styles.divider} />

          {/* 차량 제어: 17 전원만 동작, 나머지는 추후 지원 */}
          <View style={styles.controls}>
            <Text style={styles.sectionTitle}>차량 제어</Text>
            <View style={styles.controlGrid}>
              <View style={styles.controlRow}>
                <ControlItem icon={<SpeakerIcon width={24} height={24} />} label="상호작용" onPress={comingSoon} />
                <ControlItem icon={<MonitoringIcon width={24} height={24} />} label="모니터링" onPress={comingSoon} />
                <ControlItem icon={<LogIcon width={24} height={24} />} label="작업 로그" onPress={comingSoon} />
                <ControlItem icon={<CalibrateIcon width={24} height={24} />} label="보정" onPress={comingSoon} />
              </View>
              <View style={styles.controlRow}>
                <ControlItem icon={<DoorIcon width={24} height={24} />} label="문 열기" onPress={comingSoon} />
                <ControlItem icon={<GamepadIcon width={24} height={24} />} label="원격 제어" onPress={comingSoon} />
                <ControlItem icon={<BulbIcon width={24} height={24} />} label="조명" onPress={comingSoon} />
                {poweredOff ? (
                  <ControlItem icon={<PowerIcon width={24} height={24} color={colors.accent} />} label="전원 ON" tone="accent" loading={pending === 'powerOn'} onPress={onPowerPress} />
                ) : (
                  <ControlItem icon={<PowerIcon width={24} height={24} color={colors.danger} />} label="전원 OFF" tone="danger" loading={pending === 'powerOff'} onPress={onPowerPress} />
                )}
              </View>
            </View>
          </View>
        </ScrollView>
      </Animated.View>

      {/* 차량 위치로 이동: 시트 오른쪽 위에 붙어서 시트와 함께 움직입니다 (시트 바깥은 터치가 안 되어 따로 둠) */}
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.locateWrap,
          { bottom: (sheetH ?? 0) + 26, opacity: sheetH === null ? 0 : 1, transform: [{ translateY: sheetOffset }] },
        ]}
      >
        <FloatingButton
          label={following ? '차량 따라가는 중' : '차량 위치로 이동'}
          style={[styles.locateButton, following && styles.locateButtonOn]}
          onPress={() => {
            // 이미 따라가는 중이어도 누르면 바로 가운데로 옮깁니다.
            setFollowing(true);
            centerOnVehicle();
          }}
        >
          <CalibrateIcon width={20} height={20} />
        </FloatingButton>
      </Animated.View>

      <DriveTypeSheet
        visible={driveTypeOpen}
        onClose={() => setDriveTypeOpen(false)}
        onSelectTask={() => {
          setDriveTypeOpen(false);
          router.push({ pathname: '/dispatch/[vin]', params: { vin: vehicle.vin } });
        }}
        onSelectTrial={() => {
          // 바텀 시트(Modal) 위에서는 토스트가 가려지므로 시트를 닫고 안내합니다.
          setDriveTypeOpen(false);
          showToast('시범 운행은 준비 중이에요', 'info');
        }}
      />
      <TaskInfoSheet
        visible={taskSheetOpen}
        vehicle={vehicle}
        onClose={() => setTaskSheetOpen(false)}
        onCancelPress={() => {
          setTaskSheetOpen(false);
          setCancelDialogOpen(true);
        }}
      />
      <FaultReportModal
        visible={faultOpen}
        vehicle={vehicle}
        onClose={() => setFaultOpen(false)}
        onSubmit={reportFault}
      />
      <SensorStatusSheet visible={sensorSheetOpen} vehicle={vehicle} onClose={() => setSensorSheetOpen(false)} />
      <ConfirmDialog
        visible={powerOffConfirmOpen}
        title="전원을 끌까요?"
        body={paused ? '일시정지 중인 작업은 취소돼요.' : '전원을 다시 켜기 전까지 배차할 수 없어요.'}
        confirmLabel="끄기"
        onClose={() => setPowerOffConfirmOpen(false)}
        onConfirm={() => {
          setPowerOffConfirmOpen(false);
          act('powerOff');
        }}
      />
      <CancelTaskDialog
        visible={cancelDialogOpen}
        onClose={() => setCancelDialogOpen(false)}
        onConfirm={() => {
          setCancelDialogOpen(false);
          // 서버는 정차 상태에서만 취소를 받으므로, 주행 중이면 먼저 일시정지합니다.
          if (vehicle.missionStatus === 1) act('pause', 'cancel');
          else act('cancel');
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.sheet },
  notFound: { flex: 1, padding: 24, gap: 16, justifyContent: 'center', backgroundColor: colors.subtle },
  notFoundText: { ...typography.body15, color: colors.textSecondary, textAlign: 'center' },

  // 작은 화면에서도 지도가 최소 200 높이는 보이도록 (시트가 대신 줄어들고 스크롤됨)
  mapArea: { flex: 1, minHeight: 200, marginBottom: -24, backgroundColor: '#E8ECF1' },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16 },
  topActions: { flexDirection: 'row', gap: 8 },
  // 바텀 시트가 지도 아래 24를 덮으므로 OSM 출처 표시를 그 위로 올립니다
  attribution: { bottom: 28 },
  destMarker: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.routeConfirmed,
    backgroundColor: colors.sheet,
  },
  faultButton: { paddingLeft: 12, paddingRight: 14 },
  faultLabel: { ...typography.label12, color: colors.ink },

  sheet: {
    maxHeight: '82%',
    flexShrink: 1,
    backgroundColor: colors.sheet,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    boxShadow: '0px -4px 20px rgba(13, 18, 23, 0.07)',
  },
  sheetScroll: { flexGrow: 0 },
  sheetContent: { paddingHorizontal: 20, paddingTop: 8, gap: 16 },
  // 지도 위에 떠 있고 끌어서 내리고 올리는 시트 (차량 상세)
  sheetFloat: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.sheet,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    boxShadow: '0px -4px 20px rgba(13, 18, 23, 0.07)',
  },
  sheetHeader: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 16, gap: 16 },
  sheetScrollContent: { paddingHorizontal: 20, gap: 16 },
  // 시트 오른쪽 위의 '차량 위치로 이동·따라가기' 버튼 (출처 표시 문구 위)
  locateWrap: { position: 'absolute', right: 16 },
  locateButton: { width: 44, height: 44, borderRadius: 22 },
  // 따라가는 중이면 파란 테두리로 표시합니다
  locateButtonOn: { borderWidth: 2, borderColor: colors.accent },
  // OsmMap 안의 출처 표시는 숨기고 시트 윗변에 같은 문구를 따로 그립니다
  attributionHidden: { display: 'none' },
  sheetAttribution: {
    position: 'absolute',
    right: 4,
    top: -18,
    fontSize: 10,
    color: colors.textSecondary,
    backgroundColor: 'rgba(255,255,255,0.8)',
    paddingHorizontal: 4,
  },
  handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: colors.hairline },
  // 오류 안내가 시트 가운데쯤 오도록 위아래 여백 (Figma: 차량 상세 화면 · 연결 오류)
  sheetError: { paddingTop: 72, paddingBottom: 120 },

  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  vehicleImage: { width: 120, height: 105 },
  infoText: { flex: 1, alignItems: 'flex-end', gap: 4 },
  aoi: { ...typography.body13, color: colors.textSecondary },
  vehicleId: { ...typography.id28, color: colors.ink },
  operationChip: { paddingTop: 6 },

  stats: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    borderRadius: radius.lg,
    backgroundColor: colors.subtle,
  },

  middle: { gap: 14 },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  placeIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.subtle,
  },
  placeText: { flex: 1, minWidth: 0, gap: 2 },
  caption: { ...typography.caption11, color: colors.textTertiary },
  moveState: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  placeName: { ...typography.title17, color: colors.ink },
  distanceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  distanceLabel: { ...typography.body13, color: colors.textTertiary },
  distanceValue: { ...typography.num13, color: colors.textSecondary },
  taskArea: { gap: 20 },
  // Figma: 흰 바탕 + 회색 테두리 카드 (누르면 작업 정보)
  taskCard: {
    gap: 10,
    paddingLeft: 12,
    paddingRight: 10,
    paddingVertical: 10,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.sheet,
  },

  divider: { height: 1, backgroundColor: colors.hairline },
  controls: { gap: 12 },
  sectionTitle: { ...typography.section14, color: colors.ink },
  controlGrid: { gap: 12 },
  controlRow: { flexDirection: 'row' },
});

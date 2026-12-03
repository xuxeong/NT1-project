import { useEffect, useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Marker } from 'react-native-maps';

import { colors, typography } from '@/theme';
import type { Vehicle } from '@/types/vehicle';
import { getVehicleStatus } from '@/utils/vehicleStatus';

const vehicleImage = require('../../assets/images/vehicle-n3-card.png');

/** 상태 칩 색 → 마커 테두리 색 (이용 가능 초록 · 작업 중 파랑 · 고장·오프라인·전원 꺼짐 등 빨강) */
const RING = { success: colors.success, accent: colors.accent, danger: colors.danger } as const;

const CIRCLE = 48;
const LABEL_GAP = 4;
const LABEL_H = 20;

type Props = {
  vehicle: Vehicle;
  /** 아래에 차량 ID 라벨 표시 (여러 차량이 보이는 차량 목록 지도) */
  showLabel?: boolean;
  /** 마커를 눌렀을 때 (차량 목록 지도: 차량 상세로 이동). 말풍선은 띄우지 않습니다 */
  onPress?: () => void;
};

/**
 * 지도 위 차량 마커: 흰 원 안에 N3 차량 사진, 테두리 색으로 차량 상태를 표시합니다.
 * 차량 목록 '지도로 보기', 차량 상세, 목적지 선택 지도에서 같이 씁니다.
 */
export function VehicleMarker({ vehicle, showLabel = false, onPress }: Props) {
  const { tone } = getVehicleStatus(vehicle);
  const ring = RING[tone];

  // Android 지도 마커는 그림을 한 번 찍어 두고 쓰기 때문에, 사진이 그려지고 색이 바뀔 때 잠깐만 다시 그립니다.
  const [tracking, setTracking] = useState(true);
  useEffect(() => {
    setTracking(true);
    const timer = setTimeout(() => setTracking(false), 1000);
    return () => clearTimeout(timer);
  }, [ring, showLabel, vehicle.vin]);

  const height = CIRCLE + (showLabel ? LABEL_GAP + LABEL_H : 0);
  return (
    <Marker
      coordinate={{ latitude: vehicle.position.lat, longitude: vehicle.position.lng }}
      // 차량 위치가 원의 가운데에 오도록 합니다 (라벨은 그 아래)
      anchor={{ x: 0.5, y: CIRCLE / 2 / height }}
      tracksViewChanges={tracking}
      onPress={onPress}
    >
      <View style={styles.wrap} accessibilityLabel={`${vehicle.vin} 차량`}>
        <View style={[styles.circle, { borderColor: ring }]}>
          <Image source={vehicleImage} style={styles.image} resizeMode="contain" />
        </View>
        {showLabel && (
          <View style={styles.label}>
            <Text style={styles.labelText} numberOfLines={1}>
              {vehicle.vin}
            </Text>
          </View>
        )}
      </View>
    </Marker>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  circle: {
    width: CIRCLE,
    height: CIRCLE,
    borderRadius: CIRCLE / 2,
    borderWidth: 3,
    backgroundColor: colors.sheet,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  image: { width: 36, height: 28 },
  label: {
    marginTop: LABEL_GAP,
    height: LABEL_H,
    paddingHorizontal: 8,
    borderRadius: LABEL_H / 2,
    justifyContent: 'center',
    backgroundColor: colors.ink,
  },
  labelText: { ...typography.caption11, fontFamily: typography.label12.fontFamily, color: colors.onInk },
});

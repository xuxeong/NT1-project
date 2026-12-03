import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { ApiError } from '@/api/errors';
import { WarningIcon } from '@/components/icons';
import { colors, typography } from '@/theme';
import { OutlineButton } from '@/ui';

/**
 * 불러오기 실패 원인별 제목·설명 (연결 실패 · 인증 실패 · 서버 오류).
 * 없는 차량(404)은 차량 조회가 undefined로 돌려주고 각 화면의 '차량을 찾을 수 없어요' 안내가 맡습니다.
 */
function errorCopy(error: unknown): { title: string; description: string } {
  if (error instanceof ApiError) {
    if (error.kind === 'auth') return { title: '인증에 실패했어요', description: '잠시 후 다시 시도해 주세요' };
    if (error.kind !== 'network' && error.kind !== 'timeout')
      return { title: '서버 오류가 발생했어요', description: '잠시 후 다시 시도해 주세요' };
  }
  return { title: '서버에 연결할 수 없어요', description: '네트워크 상태를 확인하고 다시 시도해 주세요' };
}

/**
 * 화면을 채울 데이터를 불러오지 못했을 때 보여 주는 안내 (Figma: Error State).
 * error를 넘기면 원인에 맞는 문구를 고르고, 모르는 오류는 연결 실패 문구를 씁니다.
 * - surface="page": 회색 배경 화면(차량 목록)에 놓을 때. 아이콘 원이 흰색
 * - surface="sheet": 흰 시트(차량 상세)에 놓을 때. 아이콘 원이 회색
 */
export function ErrorState({
  surface = 'page',
  error,
  title,
  description,
  onRetry,
  style,
}: {
  surface?: 'page' | 'sheet';
  /** 불러오기 실패 오류. 원인별 문구를 고릅니다 */
  error?: unknown;
  title?: string;
  description?: string;
  /** 없으면 다시 시도 버튼을 숨깁니다 */
  onRetry?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const copy = errorCopy(error);
  return (
    <View style={[styles.wrap, style]} accessibilityRole="alert">
      <View style={[styles.icon, { backgroundColor: surface === 'page' ? colors.sheet : colors.subtle }]}>
        <WarningIcon width={28} height={28} color={colors.ink} />
      </View>
      <View style={styles.texts}>
        <Text style={styles.title}>{title ?? copy.title}</Text>
        <Text style={styles.description}>{description ?? copy.description}</Text>
      </View>
      {onRetry && <OutlineButton label="다시 시도" onPress={onRetry} style={styles.retry} />}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 12, paddingHorizontal: 24 },
  icon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  texts: { alignItems: 'center', gap: 4 },
  title: { ...typography.title17, color: colors.ink, textAlign: 'center' },
  description: { ...typography.body13, color: colors.textSecondary, textAlign: 'center' },
  retry: { height: 44, paddingHorizontal: 28, marginTop: 8 },
});

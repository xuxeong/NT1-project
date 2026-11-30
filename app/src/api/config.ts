/**
 * 서버 통신 설정.
 * 값은 서버팀 연동 가이드(docs/APP_SERVER_INTEGRATION.md 1장)와 같아야 합니다.
 * 서버의 MOCK_APP_ID / MOCK_APP_SECRET을 바꿨다면 app/.env.local에 아래 환경 변수를 적어 주세요.
 *   EXPO_PUBLIC_MOCK_APP_ID=...
 *   EXPO_PUBLIC_MOCK_APP_SECRET=...
 * (시험용 값이라 앱에 들어 있어도 됩니다. 실제 Neolix 서버 인증 정보는 쓰지 않습니다.)
 */
export const API_CONFIG = {
  clientId: process.env.EXPO_PUBLIC_MOCK_APP_ID ?? 'student-mock-app',
  clientSecret: process.env.EXPO_PUBLIC_MOCK_APP_SECRET ?? 'student-mock-secret',
  /** 호출 주체 식별자 (X-From 헤더). 비어 있으면 안 됩니다. */
  xFrom: 'student-android',
  /** 앱 버전 (X-Version 헤더). A.B.C 형식 */
  xVersion: '1.0.0',
  /** 요청 하나가 이 시간(ms) 안에 끝나지 않으면 실패로 봅니다. */
  timeoutMs: 8000,
  /** 토큰 만료 이 시간(초) 전에 미리 새로 받습니다. */
  tokenRefreshMarginSec: 60,
} as const;

/**
 * true면 서버 없이 src/mocks/의 임시 데이터로 동작합니다 (화면 개발용).
 * app/.env.local에 EXPO_PUBLIC_USE_MOCK=1 을 적으면 켜집니다. 기본은 서버 연동입니다.
 */
export const USE_MOCK = process.env.EXPO_PUBLIC_USE_MOCK === '1';

/** 차량 상태를 다시 조회하는 간격(ms). 연동 가이드 2장의 "1Hz 폴링". 임시 데이터 모드에서는 반복하지 않습니다. */
export const POLL_INTERVAL_MS = USE_MOCK ? 0 : 1000;

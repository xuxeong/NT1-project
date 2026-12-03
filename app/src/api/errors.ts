/**
 * 서버 오류를 화면에서 다루기 쉬운 종류로 나눕니다 (연동 가이드 5장).
 *  - 학생 앱 API(/openapi-server/slvapi/*, /mock/vehicles/*): { code, msg, data }
 *      401 MOCK_AUTH / 404 MOCK_NOT_FOUND / 409 MOCK_STATE / 422 MOCK_INVALID
 *  - 관제 API(/api/*): { detail }  (404, 409, 422, 400)
 * 화면은 문구가 아니라 kind(HTTP 상태)로 판단합니다.
 */
export type ApiErrorKind =
  | 'network' // 서버에 연결하지 못함
  | 'timeout' // 응답이 너무 늦음
  | 'auth' // 401 인증 실패
  | 'notFound' // 404
  | 'state' // 409 지금 상태에서는 할 수 없는 요청
  | 'invalid' // 400·422 요청 형식 오류
  | 'server'; // 그 밖의 서버 오류

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status = 0,
    /** 학생 앱 API의 오류 코드 (예: MOCK_STATE). 관제 API는 없음 */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function kindFromStatus(status: number): ApiErrorKind {
  if (status === 401) return 'auth';
  if (status === 404) return 'notFound';
  if (status === 409) return 'state';
  if (status === 400 || status === 422) return 'invalid';
  return 'server';
}

/**
 * 토스트·안내에 보여 줄 한국어 문구 (앱 해요체로 통일).
 * 서버가 준 문구(습니다체·내부 사유)는 그대로 보여 주지 않고, 상태 코드별 앱 문구를 씁니다.
 * 409는 이유와 관계없이 한 문구로 알리고, 화면이 최신 차량 상태를 다시 불러와 바뀐 상태를 보여 줍니다.
 */
export function userMessage(error: unknown, fallback = '요청을 보내지 못했어요. 다시 시도해 주세요'): string {
  if (!(error instanceof ApiError)) return fallback;
  if (error.code === 'REQUEST_OUTCOME_UNKNOWN') return '처리 결과를 확인하지 못했어요. 연결 복구 후 차량 상태를 확인해 주세요';
  if (error.code === 'CONNECTION_UNAVAILABLE') return '연결 복구 후 차량 상태를 확인해 주세요';
  switch (error.kind) {
    case 'network':
    case 'timeout':
      return '서버에 연결할 수 없어요. 네트워크를 확인해 주세요';
    case 'auth':
      return '인증에 실패했어요. 잠시 후 다시 시도해 주세요';
    case 'notFound':
      return '정보를 찾을 수 없어요';
    case 'state':
      return '차량 상태가 바뀌어서 요청을 처리하지 못했어요';
    case 'invalid':
      return '요청을 처리하지 못했어요. 다시 시도해 주세요';
    default:
      return '서버 오류가 발생했어요. 잠시 후 다시 시도해 주세요';
  }
}

/** 409: 차량 상태가 바뀌어 요청이 거절됨. 화면은 최신 상태를 다시 불러와야 합니다. */
export function isStateConflict(error: unknown): boolean {
  return error instanceof ApiError && error.kind === 'state';
}

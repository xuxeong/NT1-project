import { MOCK_BASE_URL } from '@/constants/server';

import { API_CONFIG } from './config';
import { beginRequest, requestResponded, requestFailed, getConnection } from './connection';
import { ApiError, kindFromStatus } from './errors';
import { sha1Hex } from './sha1';

/**
 * Mock 서버 HTTP 클라이언트 (연동 가이드 1장).
 *  - 토큰 발급(GET /auth/oauth/token)과 만료 전 자동 갱신
 *  - 업무 API 공통 Query(signature·timeStamp·nonce·access_token)와 Header(X-From·X-Version)
 *  - 요청 시간 제한, 오류를 ApiError로 통일
 */

/** 서명: [secret, timeStamp, nonce]를 문자열 사전순으로 정렬해 이어 붙인 뒤 SHA-1 (소문자 16진수) */
export function makeSignature(secret: string, timeStamp: string, nonce: string): string {
  return sha1Hex([secret, timeStamp, nonce].sort().join(''));
}

function query(params: Record<string, string | number>): string {
  return Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join('&');
}

interface RawResponse {
  status: number;
  body: any;
}

async function rawFetch(url: string, init: RequestInit = {}): Promise<RawResponse> {
  const requestId = beginRequest();
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_CONFIG.timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null; // JSON이 아니면 본문 없이 상태 코드만 사용
    }
    const businessRequest = /\/(?:api\/(?:vehicles|dispatch|managers)|mock|openapi-server|auth)(?:\/|$|\?)/.test(url);
    requestResponded(requestId, response.status, Date.now() - startedAt, businessRequest);
    return { status: response.status, body };
  } catch (e) {
    const timedOut = controller.signal.aborted;
    requestFailed(requestId, timedOut ? '서버 응답 시간이 초과되었어요' : '서버와 연결이 끊겼어요');
    const mutation = isMutation(url, init.method ?? 'GET');
    throw new ApiError(timedOut ? 'timeout' : 'network', timedOut ? '응답 시간이 초과되었어요' : '네트워크 오류', 0, mutation ? 'REQUEST_OUTCOME_UNKNOWN' : undefined);
  } finally {
    clearTimeout(timer);
  }
}

function isMutation(path: string, method: string): boolean {
  if (method === 'GET') return false;
  return /\/api\/dispatch(?:$|\?)|\/api\/vehicles\/[^/]+\/control|\/mock\/vehicles\/[^/]+\/(?:pause|resume|fault)|\/(?:vehicleCancel|powerOnOff|vehicleStart)(?:\/|$|\?)/.test(path);
}
function guardMutation(path: string, method: string) {
  if (isMutation(path, method) && ['degraded','disconnected','recovering'].includes(getConnection().phase)) {
    throw new ApiError('network', '연결 복구 후 차량 상태를 확인해 주세요', 0, 'CONNECTION_UNAVAILABLE');
  }
}

/** 오류 응답에서 사람이 읽을 문구와 코드를 꺼냅니다. 학생 앱 API는 msg, 관제 API는 detail(문자열일 때만) */
function toApiError(res: RawResponse): ApiError {
  const body = res.body ?? {};
  const message =
    typeof body.msg === 'string' ? body.msg : typeof body.detail === 'string' ? body.detail : '';
  return new ApiError(kindFromStatus(res.status), message, res.status, typeof body.code === 'string' ? body.code : undefined);
}

// ---------------------------------------------------------------- 토큰

interface Token {
  value: string;
  expiresAt: number; // ms
}

let token: Token | null = null;
let tokenRequest: Promise<Token> | null = null;

async function issueToken(): Promise<Token> {
  const url =
    `${MOCK_BASE_URL}/auth/oauth/token?` +
    query({ grant_type: 'client_credentials', client_id: API_CONFIG.clientId, client_secret: API_CONFIG.clientSecret });
  const res = await rawFetch(url);
  if (res.status !== 200 || typeof res.body?.access_token !== 'string') throw toApiError(res);
  const lifetimeSec = Number(res.body.expires_in) || 3600;
  return {
    value: res.body.access_token,
    expiresAt: Date.now() + Math.max(lifetimeSec - API_CONFIG.tokenRefreshMarginSec, 1) * 1000,
  };
}

/** 유효한 토큰을 돌려줍니다. 동시에 여러 요청이 와도 토큰 발급은 한 번만 합니다. */
async function getToken(forceRefresh = false): Promise<Token> {
  if (!forceRefresh && token && token.expiresAt > Date.now()) return token;
  if (!tokenRequest) {
    tokenRequest = issueToken()
      .then((t) => (token = t))
      .finally(() => {
        tokenRequest = null;
      });
  }
  return tokenRequest;
}

/** 로그아웃·설정 변경 등으로 토큰을 버리고 싶을 때 */
export function clearToken() {
  token = null;
}

// ---------------------------------------------------------------- 업무 API (인증 필요)

interface SignedOptions {
  /** 경로에 덧붙일 Query (예: { vin }) */
  query?: Record<string, string | number>;
  /** JSON 본문 */
  body?: unknown;
}

async function sendSigned(path: string, options: SignedOptions, forceRefresh: boolean): Promise<RawResponse> {
  const t = await getToken(forceRefresh);
  guardMutation(path, 'POST');
  const timeStamp = String(Math.floor(Date.now() / 1000));
  const nonce = String(10 + Math.floor(Math.random() * 90)); // 10~99
  const url =
    `${MOCK_BASE_URL}${path}?` +
    query({
      ...options.query,
      signature: makeSignature(API_CONFIG.clientSecret, timeStamp, nonce),
      timeStamp,
      nonce,
      access_token: t.value,
    });
  const headers: Record<string, string> = { 'X-From': API_CONFIG.xFrom, 'X-Version': API_CONFIG.xVersion };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return rawFetch(url, {
    method: 'POST',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

/**
 * 학생 앱 API 호출 (/openapi-server/slvapi/*, /mock/vehicles/*).
 * 성공 응답({ code: "10000", data })의 data를 돌려줍니다.
 * 인증 실패(401)면 토큰을 새로 받아 한 번 다시 시도합니다.
 */
export async function signedPost<T>(path: string, options: SignedOptions = {}): Promise<T> {
  guardMutation(path, 'POST');
  let res = await sendSigned(path, options, false);
  if (res.status === 401) res = await sendSigned(path, options, true);
  if (res.status !== 200) throw toApiError(res);
  if (res.body?.code !== '10000') {
    throw new ApiError('server', typeof res.body?.msg === 'string' ? res.body.msg : '서버 응답 오류', res.status, res.body?.code);
  }
  return res.body.data as T;
}

// ---------------------------------------------------------------- 관제 API (/api/*, 인증 없음)

/** 관제 API 호출. 응답 본문을 그대로 돌려줍니다. */
export async function adminRequest<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  guardMutation(path, method);
  const res = await rawFetch(`${MOCK_BASE_URL}${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status < 200 || res.status >= 300) throw toApiError(res);
  return res.body as T;
}

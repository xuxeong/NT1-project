# 🔌 한정혁 작업 일지 (App Back-end / 통신)

* **담당 파트**: 모바일 앱 상태 관리 및 서버 통신 계층 개발
* **핵심 모듈**: `app/src/store/`, `app/src/api/`, `app/src/remote.ts`

---

## 📌 작업 일지 기록 공간
[2026-11-29] 앱–서버 1차 연동: 통신 계층 구현 및 로그인·알림·핀 목적지·차량 제어 연결

주요 작업 내용:
통신 계층 구현 (app/src/api/):
OAuth 토큰 발급(GET /auth/oauth/token)과 만료 전 자동 갱신, 동시 요청 시 토큰 발급 1회로 통합.
업무 API 공통 Query(signature, timeStamp, nonce, access_token)와 Header(X-From, X-Version) 부착. 서명은 Secret·타임스탬프·nonce를 문자열 사전순 정렬 후 SHA-1(순수 TS 구현, Node crypto 결과와 일치 확인).
인증 실패(401) 시 토큰 재발급 후 1회 재시도, 요청 8초 제한, 오류를 ApiError(network · timeout · auth · notFound · state · invalid · server)로 통일. 서버가 거절한 사유(409 등)는 그대로 토스트로 표시.
서버 응답 → 화면용 타입 변환 (mapVehicle.ts):
서버 차량 JSON을 Vehicle 타입으로 변환(배차 가능 여부, 고장 종합 상태(신고 또는 센서 이상), 작업 상태 코드, 고장 신고 시각, 작업 정보). 화면은 서버 필드 변경과 무관하게 Vehicle만 사용.
작업 이름·ID는 getCurrentMission으로 작업당 1회만 조회해 캐시.
기능별 서버 연동:
로그인·담당자: POST /api/managers/login, 담당자 목록(차량별 알림 받을 담당자), 로그인 후 GET /api/vehicles?user_id=로 담당 차량만 조회.
차량 조회·제어: 목록·상세 조회, 일시정지·재개·고장 신고/해제(/mock/vehicles/{vin}/*), 취소·전원(vehicleCancel, powerOnOff).
지도 핀 목적지: 경로 미리보기(/api/dispatch/preview), 출발(/api/dispatch, 목적지 이름 포함), 확정 경로(/api/dispatch/{vin}/route).
메시지 알림: GET /api/managers/notifications?user_id=를 10초마다 조회(도착 · 고장 신고).
차량 실시간 위치: 1차는 REST 방식으로 구현. 주행 중인 차량의 상세 조회(GET /api/vehicles/{vin})를 1초마다 반복해 지도 마커와 상태를 갱신. WebSocket(/ws/telemetry) 실시간 스트림은 아직 미적용(다음 작업).
화면 연결 (팀원 화면 최소 수정):
로그인 · 차량 목록 · 차량 상세 · 목적지 선택 · 알림 상태의 임시 함수 호출을 @/remote(app/src/remote.ts, 화면이 서버 데이터를 요청하는 단일 창구)로 교체하고 오류 처리를 ApiError 기준으로 변경.
팀 문서의 모듈 구성에 맞춰 폴더·파일 이름 정리: 화면의 단일 창구를 api/index.ts → remote.ts, 상태 폴더를 state/ → store/로 변경하고 이를 쓰는 화면의 import 경로만 수정(코드 내용은 변경 없음, 타입 검사·통신 테스트 재통과).
서버 없이 화면만 볼 때를 위해 임시 데이터(src/mocks/)는 유지하고, EXPO_PUBLIC_USE_MOCK=1로 전환. 임시 데이터의 오류도 ApiError로 변환해 화면 코드는 동일.
app/README.md에 서버 연동 실행 방법(.env.local, 시험용 계정, 통신 방식 요약) 추가.
차량 상세 지도 조작 개선:
차량 정보 시트를 손가락으로 끌어 내려 지도를 크게 볼 수 있도록 구현(손잡이·차량 정보 줄 드래그, 놓으면 접힘/펼침 중 가까운 쪽으로 이동, 짧게 누르면 전환).
차량 자동 따라가기를 버튼 선택 방식으로 변경: 위치 버튼으로 따라가기 켜기/끄기, 지도를 직접 움직이면 자동 해제.
기술적 고민 & 해결 (Troubleshooting):
서버 알림 시각 9시간 어긋남: 서버(SQLite)가 시각을 시간대 표시(Z) 없이 UTC로 내려 줘 그대로 읽으면 한국 시간으로 오해됨. 시간대 표시가 없으면 UTC로 읽도록 앱에서 처리.
서버에 없는 정보: 출발(DEPARTED) 알림, 알림의 보낸 사람, 배차 시 '알림 받을 담당자'·'운행시킨 사람', 고장 신고한 사람이 서버에 없어 전송하지 못함. 현재 도착·고장 알림은 차량 담당자 모두에게 가고 보낸 사람은 '정보 없음'으로 표시. 서버팀 요청 항목으로 정리.
시트 조작 시 지도 흔들림: 시트 높이에 맞춰 지도 크기를 바꾸면 지도가 다시 그려져 화면이 흔들림(영상으로 확인). 지도는 전체 화면으로 고정하고 시트만 아래로 이동하는 방식으로 변경. 시트에 가려지는 OSM 출처 표시는 시트 윗변에 붙여 함께 움직이게 함.
취소 동작: 공식 API vehicleCancel은 정차 상태에서만 가능해 주행 중 취소는 서버가 409로 거절. 서버의 비상 정차 API(/api/dispatch/{id}/stop) 사용 여부는 팀 협의 필요.
실시간 갱신 방식 (REST 조회 vs WebSocket): 서버가 REST와 WebSocket을 모두 제공해, 1차 연동은 동작 확인이 쉽고 기존 화면 구조(useAsync)를 유지할 수 있는 REST 조회로 구현. 지연과 서버 부하를 줄이기 위해 WebSocket 전환을 다음 작업으로 분리.
검증 범위: 서버 규격을 흉내 낸 임시 서버로 통신 함수 25개와 임시 데이터 모드 10개 검사, api/ 타입 검사 통과. 실제 Mock 서버·Expo Go에서의 종합 동작은 별도 확인 필요.

### [다음 작업 예정 사항]
* 서버팀 FastAPI REST API 엔드포인트 연동 (`NeolixApi.ts` 기반 HTTP 클라이언트 작성)
* WebSocket 실시간 텔레메트리 스트림(`/ws/telemetry`) 연동 및 앱 지도 마커 동기화
* 서버 상태 코드 및 오류 메시지 매핑 처리

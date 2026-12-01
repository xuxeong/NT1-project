# Neolix Mock Server (가천대학교 실습 프로젝트)

> **NT1 자율주행 실습 프로젝트**  
> Neolix 가상 자율주행 차량 관제 및 시뮬레이션 Mock 서버

---

## 📌 프로젝트 개요

본 프로젝트는 NT1 실습 프로젝트 SW Architecture를 준수하여 구현된 **FastAPI 기반 가상 차량 관제 Mock 서버**입니다.  
앱(한국어 클라이언트)으로부터 배차·제어 시험 요청을 수신하여 충북대학교 C-Track 테스트베드 경로를 따라 가상 차량의 위도·경도 및 상태를 실시간으로 갱신하고 조회 요청에 응답합니다.

* **SW Architecture 원칙 준수**: 가상 차량은 외장 기기 없이 **Mock 서버 내부의 데이터·동작 모델(`app/simulator/`)**로 완전 자립 동작합니다.
* **표준 REST API & Swagger UI**: `/docs`를 통해 모든 API를 시각적으로 테스트할 수 있습니다.
* **실시간 WebSocket 텔레메트리**: 1초 주기(1Hz)로 차량의 실시간 위치와 배터리, 속도, 상태를 브로드캐스트합니다.

---

## 🛠 기술 스택

| 구분 | 기술 | 사용 목적 |
|---|---|---|
| **Language** | Python 3.11 | Mock 서버 및 가상 차량 물리 시뮬레이션 |
| **Framework** | FastAPI, Uvicorn | 고성능 비동기 REST API 및 OpenAPI 스펙 생성 |
| **Concurrency** | asyncio | 초당 1회(1Hz) 백그라운드 가상 주행 물리 루프 |
| **Data Validation** | Pydantic v2 | 차량 상태 및 배차 요청/응답 데이터 모델링 |
| **Database** | PostgreSQL, SQLAlchemy | (연동 준비 완료) 차량 상태 이력 및 작업 로그 적재 |
| **Testing** | pytest, httpx | API 단위 및 비동기 E2E 테스트 |
| **Container** | Docker, Docker Compose | 서버 및 데이터베이스 원클릭 실행 환경 |

---

## 👥 담당 역할

* **가상 차량 물리 시뮬레이션 엔진 & 관제 대시보드**: 최수정
  * `app/simulator/vehicle_sim.py`: Haversine 구면 거리 계산, 시간당 선형 보간(Interpolation), 도착 감지, 배터리 소모 모델
  * `app/simulator/c_track_data.py`: 충북대 C-Track 기준 가상 차량(`X3S1181`, `X3S1182`) 초기 상태 모듈화
  * `app/templates/dashboard.html`: Leaflet.js & OpenStreetMap 기반 실시간 지도 관제 대시보드
* **Mock 서버 정식 API·인증 연동 & 도로망 경로 탐색**: 한승규
  * `app/api/neolix.py`: NT1 제공 정식 Neolix API(`/openapi-server/slvapi/*`), OAuth 토큰 및 SHA-1 서명 검증, Mock 일시정지/재개 확장 API
  * `app/simulator/road_network.py`: C-Track OSM 도로망(`c_track_roads.json`) 선분 투영 및 일방통행 최단경로 계산
  * `app/api/dispatch.py`: 지도 중앙 핀 목적지 경로 미리보기(`/api/dispatch/preview`) 및 좌표 배차(`/api/dispatch`)

---

## 🚀 빠른 시작 (Quick Start)

### 1. 로컬 환경에서 실행 (권장)

```bash
# 가상환경 생성 및 활성화 (선택)
python -m venv venv
# Windows:
venv\Scripts\activate
# Mac/Linux:
source venv/bin/activate

# 의존성 설치
pip install -r requirements.txt

# 서버 실행 (자동 리로드)
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

### 2. Docker Compose로 실행

```bash
docker-compose up -d --build
```

---

## 📖 API 문서 및 시연 (Swagger UI & Dashboard)

서버 실행 후 브라우저에서 아래 주소로 접속합니다:

* **실시간 지도 관제 대시보드**: [http://localhost:8000/dashboard](http://localhost:8000/dashboard)
* **Swagger API 문서 (인터랙티브 테스트)**: [http://localhost:8000/docs](http://localhost:8000/docs)
* **ReDoc 대안 문서**: [http://localhost:8000/redoc](http://localhost:8000/redoc)

### 1) 학생 앱 연동용 정식 Neolix Mock API (`app/api/neolix.py`)

> 공통 인증: `/auth/oauth/token`을 제외한 모든 API는 Query(`signature`, `timeStamp`, `nonce`, `access_token`)와 Header(`X-From`, 선택 `X-Version`)가 필요합니다.

| Method | Endpoint | 설명 |
|---|---|---|
| `GET` | `/auth/oauth/token` | App Key(`client_id`) & Secret(`client_secret`) 검증 후 시험용 토큰 발급 |
| `GET` | `/openapi-server/slvapi/getVehicleList` | 사용자 소속 가상 차량 목록 조회 (`X3S1181`, `X3S1182`) |
| `POST` | `/openapi-server/slvapi/getVehicleInfo` | 특정 차량 실시간 위치, 속도, 기어, 배터리, 주행모드 조회 (`vin` Query) |
| `POST` | `/openapi-server/slvapi/batchGetVehicleList` | 다수 차량 상태, 가용 여부(`vehicleAvailable`), 고장 상태(`faultStatus`) 일괄 조회 |
| `POST` | `/openapi-server/slvapi/getCurrentMission` | 현재 작업(배차) 상태 조회 (`1`: 주행 중, `2`: 일시정지, `3`: 완료, `4`: 취소) |
| `POST` | `/openapi-server/slvapi/getPlanningRoute` | 현재 배차된 작업의 전체 계획 경로(`routePath` 좌표 배열 및 `route` 문자열) 조회 |
| `POST` | `/openapi-server/slvapi/vehicleCancel` | 정차 상태의 현재 작업 취소 (`vin` Query) |
| `POST` | `/openapi-server/slvapi/powerOnOff` | 가상 차량 전원 켜기(`handleType=1`) / 끄기(`handleType=2`) |
| `POST` | `/openapi-server/slvapi/listStationByVin/v1` | 차량별 고정 지점 목록 조회 (`Vin` Query, 현재 좌표 배차 사용으로 빈 배열 반환) |
| `POST` | `/openapi-server/slvapi/vehicleStart/v1` | 고정 정류장 ID 기반 배차 요청 (호환용) |
| `POST` | `/mock/vehicles/{vin}/pause` | **[Mock 확장]** 주행 중인 작업 일시정지 |
| `POST` | `/mock/vehicles/{vin}/resume` | **[Mock 확장]** 일시정지된 작업 주행 재개 |
| `POST` | `/mock/vehicles/{vin}/fault` | **[Mock 확장]** 차량 고장 신고 접수(`faultStatus=1`) 및 해제(`0`) |

### 2) 지도 좌표 배차 & 관제 대시보드 API (`app/api/`)

| Method | Endpoint | 설명 |
|---|---|---|
| `GET` | `/api/dispatch/{id}/route` | 현재 작업의 확정 경로 조회. 서버 재시작 후 복원된 좌표 작업 포함 |
| `POST` | `/api/dispatch/preview` | 지도 선택 좌표의 C-Track 도로 선분 보정(Projection) 및 최단경로 미리보기 계산 |
| `POST` | `/api/dispatch` | 지도에서 선택한 목적지 좌표(`target_lat`, `target_lng`)로 배차 확정 및 주행 시작 |
| `POST` | `/api/dispatch/{id}/pause` | 관제 대시보드용 주행 일시정지 |
| `POST` | `/api/dispatch/{id}/resume` | 관제 대시보드용 주행 재개 |
| `POST` | `/api/dispatch/{id}/stop` | 관제 대시보드용 비상 정차 및 배차 취소 (`getCurrentMission`에 취소 `4`로 반영) |
| `GET` | `/api/vehicles` | 전체 가상 차량 상세 상태(센서 및 N3/X3 제원 포함) 조회 |
| `GET` | `/api/vehicles/{id}` | 특정 차량 상세 상태 조회 |
| `POST` | `/api/vehicles/{id}/control` | 차량 하드웨어 상태 제어 (전원, 도어, 조명) |
| `GET` | `/api/roads` | C-Track OSM 세부 도로망(`c_track_roads.json`) 렌더링용 좌표 조회 |
| `GET` | `/api/vehicles/history` | 차량 최신 저장 상태·배차별 이벤트 통합 조회 |
| `GET` | `/api/vehicles/history/missions` | DB에 영구 적재된 전체 또는 차량별 배차 작업(Mission) 이력 조회 |
| `GET` | `/api/vehicles/history/events` | DB에 영구 적재된 차량 상태·제어·고장 이벤트 감사 로그 조회 |
| `POST` | `/api/vehicles/reset` | 시뮬레이터 및 DB 차량·작업 상태를 초기 출발 상태로 리셋 |
| `GET` | `/tiles/{z}/{x}/{y}.png` | 모바일 앱(`react-native-maps`)용 OpenStreetMap 지도 타일 캐시·중계(Proxy) |
| `GET` | `/api/health` | 서버 상태 및 운행 중인 차량/작업 수 확인 |
| `WS` | `/ws/telemetry` | 초당 1회(1Hz) 실시간 텔레메트리 스트림 (WebSocket) |

---

## 🧪 테스트 실행

```bash
pytest
```

---

## 차량 최신 상태·배차·이벤트 통합 조회

`GET /api/vehicles/history?vehicle_id=X3S1181&limit=50`

한 번의 요청으로 DB의 차량 최신 상태, 차량별 배차 목록과 각 배차의 이벤트를 조회합니다.
기존 `/history/missions`, `/history/events`는 유지합니다.

| 파라미터 | 규칙 |
|---|---|
| `vehicle_id` | 선택. 생략하면 DB에 차량 상태 또는 이력이 있는 전체 차량 |
| `limit` | 기본 50, 1~200. 차량별 배차 수와 작업 없는 이벤트 수에 각각 적용 |

응답 예시(차량 상태와 이력의 일부 필드 생략):

```json
{
  "ok": true,
  "vehicles": [
    {
      "vehicle_id": "X3S1181",
      "latest_state": {
        "id": "X3S1181",
        "name": "1호차",
        "lat": 36.7279642,
        "lng": 127.4419241,
        "battery": 98.5,
        "power": true,
        "online": true,
        "updated_at": "2026-11-26T06:00:00"
      },
      "missions": [
        {
          "task_id": "pin_123",
          "mission_status": 4,
          "events": [
            {"event_type": "DISPATCH_START", "task_id": "pin_123"},
            {"event_type": "CANCEL", "task_id": "pin_123"}
          ]
        }
      ],
      "unassigned_events": []
    }
  ]
}
```

- `latest_state`는 `vehicles` 테이블의 마지막 저장값이며 실시간 메모리 값이 아닙니다.
  id·name·aoi·전원·온라인·위치·방향·속도·기어·배터리·고장 상태/사유·고장 신고 시각(`fault_reported_at_ms`)·저장 시각을 제공합니다.
  DB에 없는 센서·제원은 이 응답에 추가하지 않습니다.
- 차량은 ID 순입니다. 배차가 없는 차량도 포함하며 목록은 빈 배열입니다.
  과거 이력만 있고 차량 최신 상태가 없으면 `latest_state=null`입니다.
  DB에 차량과 이력이 모두 없으면 `vehicles=[]`입니다.
- 차량별 배차는 최신순, 각 배차의 전체 이벤트는 발생 시각·ID 오름차순입니다.
  `limit`으로 개별 배차의 이벤트가 잘리지 않습니다.
- 배차 시작·일시정지·재개·도착·취소 및 배차 중 전원·고장 이벤트에 `task_id`를 기록합니다.
  전원 OFF로 작업이 취소돼도 전원 이벤트는 취소 직전 작업에 연결합니다.
- 작업 없는 이벤트와 작업 ID가 없는 기존 이벤트는 차량의 `unassigned_events`에 최신순으로 표시합니다.
  과거 이벤트를 시간으로 추정해 배차에 연결하지 않습니다.
- 기존 SQLite/PostgreSQL DB는 초기화 시 nullable `task_id` 컬럼과 인덱스를 추가합니다.
  기존 차량 테이블에 `fault_reported_at_ms`가 없으면 nullable BIGINT 컬럼도 추가합니다.
  기존 데이터는 삭제하지 않습니다.
- 작업 상태는 1 주행 / 2 일시정지 / 3 완료 / 4 취소입니다.
- 현재 관제 API와 동일하게 인증은 없습니다. 잘못된 `limit`은 422입니다.
- 이 조회는 서버 재시작 후 작업 복원 기능과 별개입니다.

검증 결과: 전체 pytest 49개 통과. 임시 SQLite DB로 서버 기동 후 통합·분리 이력 API의 200 응답을 확인했습니다. PostgreSQL·기존 사용자 DB 적용·실제 앱 연동은 미검증입니다.

## 대시보드 확정 주행 경로

대시보드는 차량의 현재 작업 ID를 기준으로 서버에서 확정 경로를 불러옵니다. 화면 새로고침이나 서버 재시작 후에도 복원된 주행·일시정지 작업의 보라색 경로와 목적지 마커를 표시합니다. 새 작업으로 바뀌면 경로를 갱신하며 취소·초기화 시 이전 경로를 지웁니다.

`GET /api/dispatch/{id}/route`는 현재 작업의 `task_id`와 `path`를 반환합니다. 작업이 없으면 `task_id=null`, `path=[]`이며 없는 차량은 404입니다. 조회는 새 배차를 생성하지 않습니다.

## 도착 후 작업 시각 조회

`GET /api/vehicles`, `GET /api/vehicles/{id}` 및 차량 WebSocket 응답은 도착 후에도 완료 작업을 다음 배차까지 `task`에 보존합니다. `task_status="completed"`, `task.phase="arrived"`, 속도 0, 진행률 100%이며 운행 가능한 차량은 바로 다음 배차를 받을 수 있습니다. 최초 대기·취소 상태의 `task=null` 규칙은 유지합니다.

- `task.started_at_ms`: 배차 시작 시각(Unix 밀리초)
- `task.arrived_at_ms`: 실제 도착 시각(Unix 밀리초). 완료 전에는 `null`

두 시각의 차이로 일시정지 시간을 포함한 작업 경과 시간을 계산할 수 있습니다. 완료 뒤 틱·정지·전원 OFF/ON으로 도착 시각을 다시 기록하지 않습니다. 새 배차에는 새 작업 ID와 시작 시각을 사용하고 도착 시각은 `null`로 시작합니다.

시작·완료 시각은 기존 `mission_logs.created_at`·완료 상태의 `updated_at`에 맞춰 저장하며, 서버 재시작 시 UTC로 읽어 완료 작업과 함께 복원합니다. 새 DB 컬럼은 추가하지 않습니다. 도착 후 `/api/dispatch/{id}/route` 및 `getPlanningRoute`는 빈 경로를 반환하며 완료 작업의 일시정지·재개·취소는 거절합니다. 완료 작업은 `/api/health`의 활성 작업 수에 포함하지 않습니다.

## 장애 주입 및 복구 이력

대시보드의 **장애 주입 및 분석**에서 발생·해제와 최근 50개 이력을 조회합니다. 초기 장애 주입 버전은 임시 SQLite 서버와 앱 HTTP 연동을 검증했습니다. 조건 기반 자동 복구를 포함한 전체 pytest 84개와 기존 앱 HTTP 연동 26개가 통과했습니다. 실제 대시보드 화면 조작은 미검증입니다.

- 네트워크 지연: 앱 HTTP 요청 처리를 1~30,000ms 지연. 해제 시 대기 중 요청도 통과합니다.
- 통신 단절: 앱 HTTP 요청을 처리하기 전에 503 / INJECTED_DISCONNECT를 반환. 실제 TCP 단절·패킷 손실이나 처리 후 응답 유실 실험은 아닙니다.
- GPS 오차: 선택 차량의 보고 위도를 북쪽으로 1~200m 이동. 실제 주행·경로 계산·저장 위치는 유지하며 REST·WebSocket·명세 차량 위치 응답에 적용합니다.
- 센서 이상: LiDAR·레이더·카메라·IMU 중 하나를 비정상으로 보고하고 기존 고장 판단으로 배차·재개를 차단. 주행 중에는 일시정지하며 해제 후에도 수동 재개가 필요합니다. 원래 센서 상태와 수동 고장 신고는 덮어쓰지 않습니다.

관제 요청은 X-NT1-Control: 1 헤더로 지연·503에서 제외합니다. 이 헤더는 관제 인증 수단이 아니며 기존 로컬 관제 API와 같은 접근 정책입니다. 장애 제어 API·대시보드·지도 타일·WebSocket은 통신 주입 대상 밖입니다. 앱은 해당 우회 헤더를 보내면 안 됩니다. 통신 주입 자체는 차량의 online/주행 상태를 변경하지 않습니다.

| Method | Endpoint | 설명 |
|---|---|---|
| GET | /api/faults?limit=50 | 활성 실험과 최근 이력(최대 200개) |
| POST | /api/faults | kind와 설정값으로 장애 주입 |
| POST | /api/faults/{id}/recover | 장애 해제(반복 호출 가능) |

네트워크 예시: {"kind":"network_delay","delay_ms":3000}. GPS 예시: {"kind":"gps_error","vehicle_id":"X3S1181","gps_offset_m":20}. 센서 예시: {"kind":"sensor_fault","vehicle_id":"X3S1181","sensor":"lidar"}.

DB fault_experiments에 발생·해제 시각, 지속 시간 계산용 시각, 종류·설정·차량·영향 HTTP 요청 수를 저장합니다. 차량별 GPS·센서 주입/해제는 기존 통합 이벤트 이력에도 연결합니다. 지속 시간은 주입부터 해제까지이며 앱의 실제 복구 소요시간을 뜻하지 않습니다. 서버 재시작 시 미종료 실험은 server_restart 사유로 종료하고 주입은 재적용하지 않습니다. 장애 진행 중 전체 차량 초기화는 409로 거절합니다.

앱 코드는 이번 변경에 포함하지 않습니다. 실제 앱 HTTP 코드로 503·8초 타임아웃 후 다음 조회의 정상화와 최신 상태 조회를 확인했습니다. Android/iOS 화면의 자동 복구 표시는 후속 검증이 필요합니다.

초기 장애 주입 버전 검증(자동 복구 추가 전, 2026-12-01): 전체 pytest 74개, 기존 앱 HTTP 연동 26개, 신규 장애 연동 13개 통과. 실제 프로세스 재시작 이력 보존, WebSocket 응답, 대시보드 JS 핸들러 및 앱 타입 검사 통과. 대시보드 실제 렌더링·네이티브 앱 화면 검증과 실제 소켓 단절 실험은 포함하지 않았습니다.


### 복구 확인

호출·주행 제어는 사이드바 최상단에 배치합니다. 장애 주입 후 자동 복구 과정이 이력에 표시됩니다. **복구 확인**은 현재 상태를 다시 검사하고, 실패한 활성 장애는 **복구 재시도**로 다시 시도할 수 있습니다. 수동 장애 해제도 가능합니다. 확인은 주행 재개를 실행하지 않습니다.

POST /api/faults/{id}/verify는 확인 시각·결과·설명을 fault_recovery_checks에 저장하며 GET /api/faults가 최신 결과를 반환합니다. 통신은 서버 내부에서 관제 우회 없이 앱용 HTTP 경로를 조회해 1초 내 정상 응답 여부를 확인합니다. 실제 앱 재연결·인터넷 연결 성공 판정은 아닙니다. GPS는 보고 오차 제거, 센서는 기존 센서와 잔여 고장을 확인합니다. 복구 확인 화면의 실제 브라우저 조작은 미검증입니다.


### 조건 기반 자동 복구

시간이 지나면 주입을 해제하는 설정은 제거했습니다. 주입 직후 현재 장애를 검사하고 복구 동작 후 두 번 연속 정상 상태를 확인한 경우에만 automatic_verified로 종료합니다. 설정 가능한 값은 recovery_mode(기본 transient)와 max_attempts(기본 3, 1~5회)입니다. 재시도 간격 1초와 HTTP 검사 제한 1초는 해제 시간이 아닙니다.

- 네트워크: 서버 내 가상 통신 채널을 재연결하고 우회 헤더 없이 HTTP 차량 목록을 재조회합니다. HTTP 200·JSON 목록·응답 1초 미만을 검사합니다. 배차·제어 명령은 재전송하지 않습니다. 실제 앱의 TCP 재연결은 별도 검증이 필요합니다.
- GPS: 가상 GNSS 수신기를 초기화해 현재 시뮬레이터 좌표를 재수신합니다. 보고 위치 오차 1m 미만·정확도 5m 이하·RTK FIX·위성 4개 이상과 센서 표시 가능 상태를 확인합니다.
- 센서: 가상 센서 드라이버 초기화 후 센서 정상·잔여 고장 없음·센서 표시 가능 상태를 확인합니다. 원래 센서값이나 수동 고장을 정상으로 덮어쓰지 않습니다. 주행은 수동 재개합니다.

transient는 초기화로 회복 가능한 가상 오류, persistent는 초기화가 실패하는 지속 장애 재현입니다. 실패 시 주입을 유지하고 한도까지 재시도한 뒤 needs_inspection으로 기록합니다. POST /api/faults/{id}/retry로 재시도를 시작할 수 있습니다. 복구 시도·결과·정상 판정 근거는 fault_recovery_checks에 저장됩니다. 1초 미만 지연처럼 감지 기준 안의 상태는 no_fault_detected로 종료하며 장애 감지/수리 성공과 구분합니다.

이 기능은 가상 통신·GNSS·센서 복구 절차 검증이며 실제 장비를 수리하지 않습니다. 기존 recovery_after_seconds 요청은 허용하지 않습니다. 4종 장애의 일시/지속 모드, 잔여 고장에 따른 실패, 시간 해제 옵션 거절 회귀 테스트를 포함해 전체 84개가 통과했습니다. 앱·대시보드의 실제 화면에서 자동 복구 과정 표시는 미검증입니다.

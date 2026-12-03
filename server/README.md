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
| **Database** | PostgreSQL 15, SQLite, SQLAlchemy 2.0 | 차량 상태·배차·이벤트·담당자·알림·AOI·POI·장애 이력 영구 적재 및 재시작 복원 (10개 테이블, Docker Compose PostgreSQL 15 실검증 완료) |
| **Testing** | pytest, httpx | API 단위 및 비동기 E2E 테스트 (104개 통과) |
| **Container** | Docker, Docker Compose | 서버 및 데이터베이스 원클릭 실행 환경 |

---

## 👥 담당 역할

* **가상 차량 물리 시뮬레이션 엔진, DB 영속성, AOI/POI, 담당자 로그인·알림 & 관제 대시보드**: 최수정
  * `app/simulator/vehicle_sim.py`: Haversine 구면 거리 계산, 1Hz 선형 보간, 동적 방위각(`gnssHead`)·배터리·진행률(`progress_percent`) 연산
  * `app/db/`: SQLAlchemy 2.0 ORM 영구 적재, 시뮬레이터 비침투형 후크(`attach_simulator_hooks`), 서버 재시작 상태 이어받기(`restore_or_seed_simulator`) 및 초기 리셋(`POST /api/vehicles/reset`)
  * `app/api/routes.py`, `app/api/managers.py`: AOI 폴리곤·도로 스냅 POI 생성/삭제, 담당자 가상 계정 DB 로그인·할당 차량 필터링·출발/도착/고장 알림(`sender` 포함)
  * `app/main.py`, `app/templates/dashboard.html`: 앱용 OSM 지도 타일 캐시·중계(`/tiles/{z}/{x}/{y}.png`) 및 Leaflet 실시간 관제 대시보드(AOI 반경/직접 그리기·Pin POI·초기 리셋 확인창)
* **Mock 서버 정식 API·인증 연동, 도로망 경로 탐색 & 장애 주입/복구**: 한승규
  * `app/api/neolix.py`: NT1 제공 정식 Neolix API(`/openapi-server/slvapi/*`), OAuth 토큰 및 SHA-1 서명 검증, 제어 일관성 보완 및 Mock 일시정지/재개 확장 API
  * `app/simulator/road_network.py`: C-Track OSM 도로망(`c_track_roads.json`) 선분 투영 및 일방통행 최단경로 계산
  * `app/api/dispatch.py`, `app/api/faults.py`, `app/simulator/vehicle_sim.py`: 지도 중앙 핀 경로 미리보기·좌표 배차·잔여 경로 복원, 출발 가속 및 커브·도착 감속(가변 속도), 완료 작업·도착 시각 보존, 통합 이력 조회 및 4종 장애 주입·조건 기반 복구 시스템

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
| `GET` | `/openapi-server/slvapi/getVehicleList` | 가상 차량 목록 조회 (`userId` 생략 시 전체, 전달 시 해당 담당자에게 할당된 차량만 필터링) |
| `POST` | `/openapi-server/slvapi/getVehicleInfo` | 특정 차량 실시간 위치, 방위각(`gnssHead`), 속도, 기어, 배터리, 잔여 주행거리(`mile`) 조회 (`vin` Query) |
| `POST` | `/openapi-server/slvapi/batchGetVehicleList` | 다수 차량 상태, 가용 여부(`vehicleAvailable`), 고장 상태(`faultStatus`) 일괄 조회 |
| `POST` | `/openapi-server/slvapi/getCurrentMission` | 현재 작업(배차) 상태 조회 (`1`: 주행 중, `2`: 일시정지, `3`: 완료, `4`: 취소) |
| `POST` | `/openapi-server/slvapi/getPlanningRoute` | 현재 배차된 작업의 전체 계획 경로(`routePath` 좌표 배열 및 `route` 문자열) 조회 |
| `POST` | `/openapi-server/slvapi/vehicleCancel` | 정차 상태의 현재 작업 취소 (`vin` Query) |
| `POST` | `/openapi-server/slvapi/powerOnOff` | 가상 차량 전원 켜기(`handleType=1`) / 끄기(`handleType=2`) |
| `POST` | `/openapi-server/slvapi/listStationByVin/v1` | 차량별 등록된 POI(거점 지점) 목록 조회 (`Vin` Query, 초기 빈 배열·등록 시 즉시 반영) |
| `POST` | `/openapi-server/slvapi/vehicleStart/v1` | 정류장 ID 기반 배차 요청 (호환용) |
| `POST` | `/mock/vehicles/{vin}/pause` | **[Mock 확장]** 주행 중인 작업 일시정지 |
| `POST` | `/mock/vehicles/{vin}/resume` | **[Mock 확장]** 일시정지된 작업 주행 재개 |
| `POST` | `/mock/vehicles/{vin}/fault` | **[Mock 확장]** 차량 고장 신고 접수(`faultStatus=1`, 선택 `reason`·`reporter_user_id`) 및 해제(`0`) |

### 2) 지도 좌표 배차 & 관제 대시보드 API (`app/api/`)

| Method | Endpoint | 설명 |
|---|---|---|
| `GET` | `/api/dispatch/{id}/route` | 현재 작업의 잔여 경로(`path`) 및 전체 확정 경로(`full_path`) 조회 |
| `POST` | `/api/dispatch/preview` | 지도 선택 좌표의 C-Track 도로 선분 보정(Projection) 및 최단경로 미리보기 계산 |
| `POST` | `/api/dispatch` | 지도 목적지 좌표 배차 확정 (선택 `target_name`, `notify_user_id`, `dispatcher_user_id` 지원) |
| `POST` | `/api/dispatch/{id}/pause` | 관제 대시보드용 주행 일시정지 |
| `POST` | `/api/dispatch/{id}/resume` | 관제 대시보드용 주행 재개 |
| `POST` | `/api/dispatch/{id}/stop` | 관제 대시보드용 비상 정차 및 배차 취소 (`getCurrentMission`에 취소 `4`로 반영) |
| `GET` | `/api/vehicles` | 가상 차량 상세 상태(센서·제원·작업 포함) 조회 (`user_id` 선택 필터 지원) |
| `GET` | `/api/vehicles/{id}` | 특정 차량 상세 상태 조회 |
| `POST` | `/api/vehicles/{id}/control` | 차량 전원 제어 (`{"power": true \| false}`, 제외 기능인 도어·조명은 미지원) |
| `GET` | `/api/roads` | C-Track OSM 세부 도로망(`c_track_roads.json`) 렌더링용 좌표 조회 |
| `GET` / `POST` / `DELETE` | `/api/aois` (`/api/aois/{id}`) | C-Track AOI(운행 구역 폴리곤) 목록 조회·반경/다각형 생성·삭제 (DB 영구 저장) |
| `GET` / `POST` / `DELETE` | `/api/stops` (`/api/stops/{id}`) | Pin 기반 도로 보정 POI(거점 지점) 목록 조회·등록·삭제 (DB 영구 저장) |
| `POST` | `/api/managers/login` | DB 사전 적재 가상 담당자 계정 로그인 (`manager1`, `manager2`, `admin` / 비번 `1234`) |
| `GET` / `PATCH` | `/api/managers` (`/api/managers/{id}/contact`) | 담당자 목록·상세 조회 및 연락처·할당 차량·담당 AOI 수정 |
| `GET` | `/api/managers/notifications` | 출발(`DEPARTED`)·도착(`ARRIVED`)·고장(`FAULT_REPORT`) 알림 이력 조회 (`sender`·UTC `Z` 포함) |
| `GET` | `/api/vehicles/history` | 차량 최신 저장 상태·배차별 이벤트 통합 조회 |
| `GET` | `/api/vehicles/history/missions` | DB에 영구 적재된 전체 또는 차량별 배차 작업(Mission) 이력 조회 |
| `GET` | `/api/vehicles/history/events` | DB에 영구 적재된 차량 상태·제어·고장 이벤트 감사 로그 조회 |
| `POST` | `/api/vehicles/reset` | 시뮬레이터 및 DB 차량·작업·추가 AOI/POI 상태를 초기 출발 상태로 리셋 |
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

대시보드의 **장애 주입 및 분석**에서 네트워크 지연·단절, 차량별 GPS 오차·센서 이상을 재현하고 발생·복구 과정과 결과를 조회합니다. 호출·주행 제어는 사이드바 최상단에 배치합니다.

### 네트워크 장애 시연

1. 앱과 대시보드를 같은 서버에 연결합니다. Android 에뮬레이터에서 PC의 `localhost:8000`은 `http://10.0.2.2:8000`입니다.
2. 네트워크 지연을 선택하고 `3000ms`, **시연 · 앱 복구 대기 (5초)**로 주입합니다.
3. 앱은 실제 응답을 받은 뒤 통신 지연을 표시합니다. 차량 목록·상세 수치는 실제 업무 HTTP 응답 시간이며, 같은 연결을 쓰는 여러 차량에 동일한 값이 표시될 수 있습니다.
4. **다시 연결**을 누르면 즉시 복구를 시도합니다. 누르지 않으면 앱의 장애 감지 시각부터 5초 후 같은 절차를 한 번 시도합니다.
5. 서버 연결 확인 → 네트워크 복구 시도 → 차량·작업 동기화 → 알림 동기화 과정을 표시하고, 성공·실패 결과는 닫기 전까지 유지합니다. 실패 시 수동 재시도가 가능합니다.

5초는 복구 **시작 조건**이며 시간이 지났다는 이유로 성공 처리하지 않습니다. 백그라운드에서는 시작하지 않고, 수동·자동 시도를 중복 실행하거나 실패 후 무한 반복하지 않습니다. 배차·취소·전원 명령은 자동 재전송하지 않으며, 응답 유실 시 처리 실패로 단정하지 않고 상태 재확인을 안내합니다.

### 장애 유형과 복구 기준

| 유형 | 설정 및 동작 | 복구 확인 |
|---|---|---|
| `network_delay` | 업무 HTTP 요청을 1~30,000ms 지연 | 우회 없이 차량 목록 HTTP 200·JSON 응답, 1초 미만 |
| `network_disconnect` | 요청 처리 전에 503 반환 | 업무 HTTP 경로 정상 응답 재확인 |
| `gps_error` | 선택 차량의 보고 위치를 북쪽으로 1~200m 이동 | 오차 1m 미만·정확도 5m 이하·RTK FIX·위성 4개 이상 |
| `sensor_fault` | 선택한 LiDAR·레이더·카메라·IMU 이상, 주행 중 일시정지 | 센서 정상·잔여 고장 없음·센서 표시 가능 상태 |

GPS는 실제 주행·경로 계산·DB 저장 좌표를 바꾸지 않습니다. 센서 초기화는 기존 센서값과 수동 고장 신고를 정상으로 덮어쓰지 않으며, 복구 후 주행은 수동 재개합니다. HTTP 지연·503은 차량의 `online`이나 주행 상태를 직접 바꾸지 않습니다. 503 주입 자체는 실제 TCP 차단·패킷 손실 실험이 아닙니다.

| 재현 방식 | 동작 |
|---|---|
| `on_reconnect` | 네트워크 시연 전용. 서버는 주입을 유지하고 앱의 수동/5초 후 요청으로 복구 시도 |
| `transient` | 초기화로 회복 가능한 가상 오류. 서버가 즉시 복구를 시도하므로 앱에 보이기 전에 끝날 수 있음 |
| `persistent` | 초기화에 응답하지 않는 지속 장애. 복구 실패·점검 필요 재현 |

`max_attempts`는 서버 복구 절차의 최대 시도 횟수(1~5, 기본 3)입니다. 서버는 정상 상태를 두 번 연속 확인해야 복구를 완료하고, 실패 시 장애를 유지합니다. 감지 기준 안의 지연은 `no_fault_detected`로 종료해 실제 장애 감지·복구와 구분합니다. 네트워크 유형을 선택하면 대시보드는 시연 모드를 기본 선택합니다.

### 통신 상태 표시

앱은 업무 HTTP 응답 2초 이상을 지연으로 표시하고, 5xx·연결 실패·8초 제한 초과를 감지합니다. 차량의 정상 운영 표시 대신 **통신 지연·연결 끊김·복구 확인 중**을 표시하고, 지연 수치는 경고색, 연결 끊김은 `–`로 표시합니다. 서버의 `operation_status` 운영 설정과 가상 `latency_ms` API 필드는 유지합니다. 실제 차량 고장·전원 OFF·오프라인 및 운영 중지는 기존 우선순위로 보존합니다.

관제 대시보드 HTTP는 `X-NT1-Control: 1`로 지연·503에서 제외하고, 장애 제어·지도 타일·WebSocket은 주입 대상 밖입니다. 이 헤더는 인증 수단이 아니며 앱 업무 요청에는 사용하지 않습니다. 로컬 관제 API와 동일한 접근 정책을 사용합니다.

### API 및 이력

| Method | Endpoint | 설명 |
|---|---|---|
| GET | `/api/faults?limit=50` | 활성 장애·최근 이력·최신 복구 확인 결과(최대 200개) |
| POST | `/api/faults` | 장애 주입 |
| POST | `/api/faults/{id}/recover` | 수동 해제(반복 호출 가능) |
| POST | `/api/faults/{id}/verify` | 현재 상태 검사, 과정·결과 저장 |
| POST | `/api/faults/{id}/retry` | 실패한 활성 장애의 서버 복구 재시도 |
| POST | `/api/faults/network/reconnect` | 앱의 수동/5초 후 네트워크 복구 요청 |
| POST | `/api/faults/client-recoveries` | 앱 동기화 완료 결과 보고, ID로 중복 저장 방지 |
| GET | `/api/faults/client-recoveries?limit=50` | 앱이 보고한 복구 결과 조회 |

네트워크 주입 예시:

```json
{"kind":"network_delay","delay_ms":3000,"recovery_mode":"on_reconnect","max_attempts":3}
```

`fault_experiments`는 발생·해제 시각, 설정과 영향 요청 수를 저장합니다. `fault_recovery_checks`는 복구 단계·정상 판정 근거·결과를 저장하며, 앱 시작 원인은 `client_reconnect_button` 또는 `client_idle_timeout`으로 구분합니다. GPS·센서 주입/해제는 기존 차량 통합 이벤트 이력에도 연결합니다. 장애 진행 중 전체 차량 초기화는 409로 거절합니다.

`client_network_recoveries`는 앱의 장애 감지·동기화 완료 시각, 서버 수신 시각과 시도 횟수를 저장합니다. 클라이언트 시계 기준 지속 시간이며, 서버 내부 검사와 별도의 `client_reported` 기록입니다. 대시보드의 **앱에서 확인한 통신 복구**에서 조회합니다. 전송 대기 보고는 앱 메모리에 보관하므로 앱 종료 시 미전송 기록은 유지되지 않습니다.

가상 통신·GNSS·센서 초기화는 실제 장비 수리가 아닙니다. 서버 내부 HTTP 검사만으로 앱 복구를 성공 판정하지 않으며, 앱은 차량·작업·알림 조회까지 성공해야 완료로 표시합니다. 단일 서버 프로세스에서 주입 상태를 관리하며 재시작 시 미종료 실험은 `server_restart`로 종료합니다.

### 검증

- 최신 전체 pytest 101개, 앱 타입 검사, 실제 앱 HTTP 기존 연동 26개 통과.
- `node tests/app_connection_checks.cjs`: 실제 앱 코드에 모의 React·네이티브 서비스와 제어 시계를 연결해 5초 자동 시도·수동 우선·중복 방지·실패 유지·실측 지연 갱신 11개 통과. `app/node_modules`의 기존 TypeScript를 사용합니다.
- 이전 앱 버전에서 Android 에뮬레이터의 503·3초/10초 지연·Wi-Fi/데이터 단절과 복구, 단절 중 도착한 작업·알림의 동기화를 확인했습니다. 최신 단계·5초 자동 시도·실측 통신 표시의 네이티브 화면 재검증, iOS·실기기·대시보드 실제 브라우저 렌더링은 남아 있습니다.

---

## AOI(운행 구역) · POI(거점 지점) 관리 및 DB 재시작 복원

관제 대시보드(`/dashboard`)와 REST API(`/api/aois`, `/api/stops`)를 통해 C-Track 내 운행 구역(AOI) 폴리곤과 도로 보정 거점 지점(POI)을 생성·관리할 수 있습니다.

- **AOI 생성 (`POST /api/aois`)**: 기본 구역 `MOCK_AOI_01` (`C-Track 오창`) 외에, 중심 좌표·반경(`40~400m`) 기반 또는 지도에서 직접 클릭한 다각형 꼭짓점 좌표 배열(`polygon`)로 신규 AOI를 생성합니다. 기본 `MOCK_AOI_01`은 삭제 시 `409`로 보호됩니다.
- **Pin 기반 도로 스냅 POI 등록 (`POST /api/stops`)**: 선택한 좌표를 가장 가까운 C-Track 도로 선분 위로 자동 보정(`snap_to_road`)하여 POI(`s1`, `s2`...)로 등록합니다. 초기 시작 시에는 빈 배열(`[]`)을 유지하며, 등록된 POI는 학생 앱 지점 조회 API(`POST /openapi-server/slvapi/listStationByVin/v1`) 및 좌표 배차(`target_name`)와 연동됩니다.
- **DB 영구 적재 및 재시작 복원**: 생성·삭제된 AOI(`aoi_regions`)와 POI(`poi_stops`)는 DB에 즉시 저장되어 서버 재시작 시 `restore_or_seed_simulator()`로 자동 복원됩니다. 상단 `🔄 초기 리셋`(`POST /api/vehicles/reset`, 실행 전 `confirm` 확인 팝업 표시) 호출 시 초기 상태로 되돌릴 수 있습니다.

---

## 담당자 가상 계정 로그인 · 차량 할당 · 출발/도착/고장 알림

11/27 멘토링 요구사항에 따라 회원가입 없이 서버 DB(`manager_accounts`)에 사전 적재되는 가상 담당자 계정으로 로그인하고, 계정별 할당 차량 필터링 및 연락처 알림을 제공합니다.

### 사전 적재 가상 계정 (기본 비밀번호: `1234`)

| `user_id` | 이름 | 연락처 (`phone`) | 담당 AOI | 할당 차량 (`assigned_vehicle_ids`) |
|---|---|---|---|---|
| `manager1` | 김관제 (1호차 담당) | `010-1111-2222` | `C-Track 오창` | `["X3S1181"]` |
| `manager2` | 이순찰 (2호차 담당) | `010-3333-4444` | `C-Track 오창` | `["X3S1182"]` |
| `admin` | 최총괄 (전체 관제) | `010-9999-0000` | `C-Track 오창` | `["X3S1181", "X3S1182"]` |

### 알림 발송 및 조회 규칙 (`manager_notifications`)

- **출발(`DEPARTED`) · 도착(`ARRIVED`) 알림**: `POST /api/dispatch` 호출 시 선택 필드 `notify_user_id`(알림 받을 담당자)와 `dispatcher_user_id`(운행시킨 사람)를 전달하면 지정한 담당자 1명에게만 출발·도착 알림이 발송되고, 생략하면 해당 차량 담당자 전원에게 발송됩니다(하위 호환). 두 필드는 `mission_logs`에 함께 저장되어 서버 재시작 후 도착 시에도 유지됩니다.
- **고장 신고(`FAULT_REPORT`) 알림**: `POST /mock/vehicles/{vin}/fault` 호출 시 선택 필드 `reporter_user_id`(또는 `reporterUserId`)를 전달하면 해당 차량 담당자 전원에게 신고자 정보가 포함된 긴급 알림이 발송됩니다.
- **응답 형식 (`GET /api/managers/notifications`)**: 각 알림은 `sender: { user_id, name, phone } | null`과 타임존이 명시된 ISO UTC 시각(`created_at`, `...Z`)을 포함합니다. 기존 DB 파일에는 서버 초기화(`init_db`) 시 누락 컬럼을 비파괴적으로 자동 추가합니다.

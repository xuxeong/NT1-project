# NT1 자율주행 관제 시스템 (가천대학교 산학 실습 프로젝트)

> **가천대학교 실습 프로젝트**  
> Neolix 가상 자율주행 차량 관제 및 시뮬레이션 시스템

---

## 🏛 SW Architecture (시스템 구성도)

```mermaid
flowchart TB
    subgraph ClientLayer ["1. 클라이언트 계층 (Client Layer)"]
        App["📱 한국어 모바일 관제 앱 (Android)<br/>(React Native / Expo Router)<br/>• 담당자 로그인 및 권한별 차량 조회 (OAuth + SHA-1)<br/>• 지도 중앙 핀 목적지 선택·경로 미리보기·배차<br/>• 주행 제어(일시정지·재개·취소·전원·고장 신고)<br/>• 출발·도착·고장 알림 수신 및 통신 복구 UI"]
        Dashboard["🖥️ 실시간 지도 관제 뷰어 (/dashboard)<br/>(Leaflet.js / OpenStreetMap)<br/>• 1·2호차 실시간 위치·센서·제원 모니터링<br/>• AOI 구역·POI 정류장 등록 및 지도 핀 배차<br/>• 4종 장애 주입 및 조건 기반 자동 복구 제어"]
    end

    subgraph ServerLayer ["2. Neolix Mock 서버 계층 (FastAPI Backend)"]
        subgraph Auth ["인증 및 서명 검증 계층"]
            OAuth["GET /auth/oauth/token<br/>(App Key / Secret 검증 및 토큰 발급)"]
            SigVerify["공통 Query & Header 검증<br/>(SHA-1 signature, timeStamp, nonce,<br/>access_token, X-From, X-Version)"]
        end

        subgraph API ["REST API & 실시간 통신 라우터"]
            NeolixAPI["정식 Neolix API (/openapi-server/slvapi/*)<br/>• getVehicleList(userId 필터), getVehicleInfo, batchGetVehicleList<br/>• getCurrentMission, getPlanningRoute<br/>• vehicleStart/v1, vehicleCancel, powerOnOff"]
            MockCtrlAPI["Mock 주행 제어 & 고장 신고 (/mock/vehicles/{vin}/*)<br/>• pause / resume / fault / fault/clear"]
            DispatchAPI["관제·배차·담당자·장애 API (/api/*, /tiles/*)<br/>• /api/dispatch, /api/dispatch/preview, /api/dispatch/{id}/route<br/>• /api/aois, /api/stops, /api/managers/*, /api/faults/*<br/>• /tiles/{z}/{x}/{y}.png (OSM 지도 타일 중계)"]
            WS["실시간 텔레메트리 (/ws/telemetry)<br/>(1Hz WebSocket 브로드캐스트)"]
        end

        subgraph Core ["비즈니스 로직 & 데이터 모델"]
            Models["Pydantic v2 데이터 모델<br/>(VehicleState, N3/X3 제원, 센서, Mission, AOI/POI)"]
            Bridge["배차·알림·장애 통합 브릿지<br/>(resolve_mission, 담당자 알림 생성, 장애 주입/복구)"]
        end

        subgraph SimEngine ["3. 가상 차량 물리 시뮬레이터 (Server-Internal Model)"]
            SimLoop["asyncio 1Hz 시뮬레이션 루프<br/>(출발 가속·커브/도착 감속 가변 속도, 최고 15km/h)"]
            RoadNet["C-Track OSM 도로망 엔진 (road_network.py)<br/>• 도로 선분 최근접 투영 (snap_to_road)<br/>• 일방통행 준수 다익스트라 최단경로 탐색"]
            Physics["차량 상태·물리·장애 연산 엔진<br/>• Haversine 거리·배터리(-0.015%/s)·RTT 지터<br/>• 통신 지연/단절·GPS 오차·센서 장애 주입 및 자동 복구"]
        end
    end

    subgraph DataLayer ["4. 데이터 계층 (Data & Persistence)"]
        DB[("🗄️ SQLAlchemy ORM (PostgreSQL 15 / SQLite)<br/>10개 테이블 영속화 및 재시작 복구<br/>• 차량·배차·텔레메트리·AOI/POI<br/>• 담당자 계정/알림·장애 실험/복구 로그")]
        NT1Spec["📄 NT1 공식 제공 자료<br/>• Neolix API 명세서 (2026.11.18)<br/>• 충북대 C-Track OSM 도로망 (c_track_roads.json)<br/>• N3(X3) 차량 제원 및 디자인 에셋"]
    end

    App -->|"HTTP REST (OAuth + SHA-1)"| Auth
    Auth --> NeolixAPI
    Auth --> MockCtrlAPI
    App -->|"폴링(1~3초)·배차·알림·타일"| DispatchAPI
    Dashboard -->|"HTTP REST / WebSocket"| DispatchAPI
    Dashboard -.->|"1Hz 실시간 관제"| WS

    NeolixAPI --> Bridge
    MockCtrlAPI --> Bridge
    DispatchAPI --> Core
    Bridge --> Core
    Core --> SimEngine
    SimLoop --> Physics
    SimLoop --> RoadNet

    SimEngine -.->|"1Hz 텔레메트리 푸시"| WS
    Core -.->|"상태·이력·설정 영속화"| DB
    NT1Spec -.->|"명세·도로망·제원 반영"| ServerLayer
```

---

## 📌 프로젝트 구조 (Repository Structure)

본 저장소는 모바일 관제 앱과 가상 관제 Mock 서버를 함께 관리하는 모노레포(Monorepo) 프로젝트입니다.

```text
NT1-project/
├── app/                        # [앱팀] React Native (Expo) 모바일 관제 앱
│   ├── src/                    # 화면(Expo Router), API 클라이언트, 상태 저장소, UI 컴포넌트
│   └── README.md               # 앱 실행(Expo Go / 에뮬레이터) 및 서버 연동 가이드
├── server/                     # [서버팀] FastAPI 기반 Mock 관제 서버 & C-Track 가상 주행 시뮬레이터
│   ├── app/                    # 서버 소스코드 (시뮬레이터, REST API, DB ORM, 대시보드)
│   ├── tests/                  # 비동기 E2E·장애·영속성 자동화 테스트 (pytest 104개 + 앱 연동 체크)
│   ├── Dockerfile              # 서버 도커 빌드 파일
│   ├── docker-compose.yml      # FastAPI + PostgreSQL 15 실행 환경
│   └── README.md               # 서버 실행, API 명세 요약 및 대시보드 사용 설명서
├── docs/
│   └── APP_SERVER_INTEGRATION.md # 앱–서버 연동 가이드 및 공통 동작 규칙 명세서
├── progress/                   # 팀원별 일일 진행 상황 및 작업 일지
│   ├── README.md               # 일지 작성 가이드 및 템플릿
│   ├── choi_sujeong.md         # 최수정 작업 일지 (서버/시뮬레이션)
│   ├── han_seunggyu.md         # 한승규 작업 일지 (서버/API)
│   ├── hwang_dayoung.md        # 황다영 작업 일지 (앱/프론트엔드)
│   └── han_jeonghyeok.md       # 한정혁 작업 일지 (앱/백엔드·통신)
├── TEAM_RULES.md               # 팀 협업 규칙 및 Conventional Commits 가이드
└── README.md                   # 통합 프로젝트 개요 및 안내
```

---

## 🛠 파트별 담당 및 기술 스택

### 📱 앱 (Front-end)
* **담당**: 황다영(UI/프론트엔드), 한정혁(상태 관리 & 서버 통신)
* **위치**: [`app/`](./app/) ([앱 실행 가이드](./app/README.md))
* **스택**: TypeScript, React Native (Expo), Expo Router, `react-native-maps`, `expo-secure-store`, `expo-location`

### 🚗 서버 & 시뮬레이터 (Back-end)
* **담당**: 최수정(시뮬레이션 엔진 & AOI/POI·담당자 관제), 한승규(Mock 통신 & API·장애 주입/복구)
* **위치**: [`server/`](./server/) ([서버 실행 가이드](./server/README.md))
* **스택**: Python 3.11, FastAPI, asyncio, Pydantic v2, SQLAlchemy ORM (PostgreSQL 15 / SQLite), Docker Compose, Leaflet.js
* **실시간 대시보드**: [http://localhost:8000/dashboard](http://localhost:8000/dashboard)
* **Swagger API 문서**: [http://localhost:8000/docs](http://localhost:8000/docs)
* **앱–서버 연동 명세**: [`docs/APP_SERVER_INTEGRATION.md`](./docs/APP_SERVER_INTEGRATION.md)

---

## 🤝 팀 협업 및 커밋 규칙

* 모든 커밋은 Conventional Commits 표준을 준수합니다. 세부 규칙은 [TEAM_RULES.md](./TEAM_RULES.md)를 참고해 주세요.
* 매일 작업 후 본인의 작업 일지를 [progress/](./progress/) 폴더 내 마크다운 파일에 기록합니다.

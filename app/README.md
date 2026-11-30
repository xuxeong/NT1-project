# NT1 관제 앱 (가천대학교 실습 프로젝트)

> **NT1 자율주행 실습 프로젝트**  
> Neolix 가상 자율주행 차량을 조회·배차·관제하는 Android 앱

---

## 📌 프로젝트 개요

본 앱은 NT1 실습 프로젝트 SW Architecture를 준수하여 구현된 **React Native(Expo) 기반의 차량 관제 앱**입니다.  
서버팀의 FastAPI Mock 서버(`../server`)에 차량 조회·배차·제어 요청을 보내고, 가상 차량의 위치와 작업 상태를 화면에 보여 줍니다.

* **서버 연동 규칙 준수**: 인증, 작업 상태 코드, 제어 순서는 [`../docs/APP_SERVER_INTEGRATION.md`](../docs/APP_SERVER_INTEGRATION.md)를 따릅니다.
* **현재 단계**: 로그인·차량 목록·상세·제어·지도 핀 목적지 배차·메시지 알림이 Mock 서버와 통신합니다(`src/api/`). 서버 없이 화면만 볼 때는 임시 데이터(`src/mocks/`)로도 동작합니다 (아래 "서버 연동 실행").

---

## 🛠 기술 스택

| 구분 | 기술 | 사용 목적 |
|---|---|---|
| **Language** | TypeScript | 화면·데이터 타입 검사 |
| **Framework** | Expo SDK 58, React Native 0.88 | Android 앱 개발 및 Expo Go 실행 |
| **Navigation** | Expo Router | 파일 이름 = 화면 주소 방식의 화면 이동 |
| **Map** | react-native-maps | 차량 위치·경로 지도 표시 (배경은 Mock 서버가 중계하는 OSM 타일) |
| **Location** | expo-location | 사용자와 차량 사이 거리 계산 |
| **Font** | @expo-google-fonts (Noto Sans KR, Inter) | Figma 글자 스타일과 같은 글꼴 |
| **Icon** | react-native-svg, react-native-svg-transformer | Figma에서 내려받은 SVG 아이콘을 컴포넌트로 사용 |
| **Design** | Figma (NT1 파일) | 화면 디자인, 색상·글자 변수, 컴포넌트 |

---

## 👥 담당 역할

* **앱 화면(UI) 설계 및 프론트엔드**: 황다영
  * Figma 화면 디자인 및 디자인 토큰 정리 (`src/theme.ts`)
  * `src/app/`: 차량 목록·검색·필터, 차량 상세, 작업 경로 설정 등 화면 구현
  * `src/components/`, `src/ui.tsx`: 차량 카드, 상태 칩, 바텀 시트 등 공통 부품
* **앱 상태 관리 및 서버 통신**: 한정혁
  * `src/api/`: OAuth 토큰 발급, SHA-1 서명, Neolix Mock API·관제 API 호출, 서버 응답 → 화면용 타입 변환
  * 실시간 위치 갱신: 1초 주기 조회 (`/ws/telemetry`는 쓰지 않음)

---

## 🚀 빠른 시작 (Quick Start)

### 준비물
* Node.js 20 이상, npm
* Android 폰에 **Expo Go** 앱 설치 (Play 스토어) 또는 Android Studio 에뮬레이터

### 1. Android 폰(Expo Go)에서 실행 (권장)

```bash
cd app
npm install

# 개발 서버 실행 → 터미널에 QR 코드가 나옵니다
npx expo start
```

* 폰과 PC를 **같은 Wi-Fi**에 연결한 뒤, Expo Go 앱에서 QR 코드를 스캔합니다.
* 학교 Wi-Fi처럼 기기끼리 연결이 막혀 있으면 `npx expo start --tunnel`로 실행합니다.

### 2. Android 에뮬레이터에서 실행

```bash
# 에뮬레이터를 먼저 켠 뒤
npx expo start --android
```

### 지도 배경(OSM) 보기
* 지도 배경은 Mock 서버의 타일 중계 API(`GET /tiles/{z}/{x}/{y}.png`)로 받아 옵니다. **같은 PC에서 Mock 서버(`../server`, 8000번 포트)를 켜 두세요.** 
서버 실행 방법은 [server/README.md](../server/README.md) 참고. 서버가 꺼져 있으면 기본 지도만 보입니다.

### 서버 연동 실행
1. Mock 서버를 먼저 켭니다 (`server/README.md`, 8000번 포트, `--host 0.0.0.0`).
2. 앱을 `npx expo start`로 실행합니다. 서버 주소는 Expo 개발 서버를 띄운 PC의 주소를 따라가며, 다르면 `app/.env.local`에 적습니다.
   ```
   EXPO_PUBLIC_MOCK_BASE_URL=http://<서버_LAN_IP>:8000     # 에뮬레이터는 http://10.0.2.2:8000
   EXPO_PUBLIC_MOCK_APP_ID=student-mock-app               # 서버의 MOCK_APP_ID를 바꿨을 때만
   EXPO_PUBLIC_MOCK_APP_SECRET=student-mock-secret        # 서버의 MOCK_APP_SECRET을 바꿨을 때만
   EXPO_PUBLIC_USE_MOCK=1                                 # 서버 없이 임시 데이터로만 볼 때
   ```
3. `.env.local`을 바꾼 뒤에는 `npx expo start -c`로 다시 시작합니다.
4. 시험용 계정은 `manager1` · `manager2` · `admin`, 비밀번호는 모두 `1234`입니다 (서버 DB에 미리 들어 있음).

통신 방식 요약 (`../docs/APP_SERVER_INTEGRATION.md` 기준)
* 로그인: `POST /api/managers/login`. 로그인하면 `GET /api/vehicles?user_id=`로 담당 차량만 받습니다.
* 차량 목록·상세: `GET /api/vehicles`, `/api/vehicles/{vin}`을 주기적으로 조회합니다 (목록 3초, 주행 중인 상세 1초). 작업 이름·ID는 `getCurrentMission`으로 작업당 한 번만 가져옵니다.
* 제어: 일시정지·재개·고장 신고/해제는 `/mock/vehicles/{vin}/*`, 취소·전원은 NT1 공식 API(`vehicleCancel`, `powerOnOff`). 모두 토큰 + SHA-1 서명을 붙입니다.
* 지도 핀 목적지: 지도를 멈추면 `POST /api/dispatch/preview`, '출발'은 `POST /api/dispatch`, 진행 중인 경로는 `GET /api/dispatch/{vin}/route`.
* 알림: `GET /api/managers/notifications?user_id=`를 10초마다 조회합니다 (도착·고장 신고). 알림 시각은 서버가 'Z' 없이 UTC로 내려 주므로 앱이 UTC로 읽습니다 (`api/managers.ts`).
* 서버가 거절하면(409 등) 서버의 이유 문구를 토스트로 보여 줍니다 (`userMessage`). 서버가 꺼져 있으면 "서버에 연결할 수 없어요".
* 서버에 아직 없어서 앱이 보내지 못하는 것 (서버팀 요청): 출발(DEPARTED) 알림, 알림의 보낸 사람, 배차 때 '알림 받을 담당자'·'운행시킨 사람', 고장 신고한 사람.

---

## 📂 폴더 구조

```text
app/
├── assets/images/          # NT1 로고, N3 차량 이미지
├── assets/icons/           # Figma에서 내려받은 SVG 아이콘 (컴포넌트로 import)
├── metro.config.js         # SVG를 컴포넌트로 불러오는 설정
├── .svgrrc.js              # SVG 변환 설정
└── src/
    ├── app/                # 화면 (Expo Router). 파일 1개 = 화면 1개
    │   ├── _layout.tsx     # 글꼴 불러오기, 공통 상태(로그인·알림·필터), 화면 전환 설정
    │   ├── (tabs)/         # 하단 탭: index(차량 목록) · messages · account
    │   ├── vehicle/[vin].tsx      # 차량 상세
    │   ├── filter.tsx · region.tsx        # 차량 필터 · 운영 구역 선택
    │   └── dispatch/[vin].tsx     # 목적지 선택 (지도 가운데 핀 → 경로 미리보기 → 알림 받을 담당자 → 출발)
    ├── components/         # 여러 화면에서 쓰는 부품 (차량 카드, 바텀 시트, 확인 창, 로딩·오류 안내, 아이콘)
    ├── hooks/              # 화면에서 쓰는 훅 (사용자 위치, useAsync: 데이터 불러오기 + 로딩·오류·다시 시도)
    ├── store/              # 여러 화면이 함께 쓰는 상태 (로그인, 메시지 알림, 차량 필터, 토스트)
    ├── utils/              # 거리·경로 계산, 시각·거리 표시, 차량 상태 문구, 센서 상태 판정, 알림 문구, 와/과 조사
    ├── ui.tsx              # 공통 UI 부품 (버튼·버튼 로딩, 수치 칸, 제어 칸 등)
    ├── theme.ts            # 디자인 토큰 (Figma v2 변수 기준 색상·글꼴·글자 스타일)
    ├── types/              # 데이터 타입 (API 명세 필드명 기준), SVG import 타입
    ├── constants/          # 고정 값 (Mock 서버 주소, C-Track 좌표·지도 타일, 운영 구역, 고장 유형, 차량 주행 속도)
    ├── mocks/              # 서버 없이 화면만 볼 때(EXPO_PUBLIC_USE_MOCK=1) 쓰는 임시 데이터·동작
    │                       #   vehicles·managers·notifications: 임시 차량·담당자·알림, vehicleActions: 버튼 동작 규칙
    │                       #   dispatch: 경로 미리보기·확정 경로 흉내 (도로 보정 없이 'ㄱ'자 경로)
    │                       #   driving: 주행 흉내 (경로를 따라 이동 → 도착 처리 → 도착 알림)
    │                       #   mockServer: 서버 요청 흉내 (응답 지연, 조회·요청 실패 상황)
    └── api/                # 서버 통신 계층: index(화면이 쓰는 창구), client(토큰·서명), vehicles·dispatch·managers(요청), mapVehicle(서버 JSON → Vehicle)
```

### 프론트–통신 분담 약속
* 화면은 `src/types/vehicle.ts`의 `Vehicle` 타입만 사용합니다.
* 통신 계층(`src/api/`)은 서버 응답을 `Vehicle` 타입으로 바꿔서 화면에 넘겨 줍니다.
* 화면은 데이터를 `@/remote`(`src/remote.ts`)의 함수로만 요청합니다. 서버 응답은 `src/api/`(통신 세부 구현)에서 `Vehicle` 등 화면용 타입으로 바뀌어 넘어가므로, 서버 필드가 바뀌어도 화면은 건드리지 않습니다.
* 서버 오류는 `ApiError`(`kind`: network · timeout · auth · notFound · state · invalid · server)로 통일됩니다. 임시 데이터 모드의 오류도 같은 `ApiError`로 바뀌어 나옵니다.

### 로딩·오류 화면 확인 방법
임시 데이터 모드(`EXPO_PUBLIC_USE_MOCK=1`)에서는 `src/mocks/mockServer.ts`의 `MOCK_SCENARIO` 값을 바꿔서 확인합니다. (서버 연동 중에는 서버를 끄면 연결 오류 화면을 볼 수 있습니다.)
응답 지연 시간(`LOAD_DELAY_MS`, `ACTION_DELAY_MS`)은 화면 확인이 편하도록 지금 0초로 두었습니다. 회색 뼈대·버튼 로딩을 보려면 예) 800, 600으로 늘려 주세요.

| 값 | 상황 | 화면 |
|---|---|---|
| `'success'` (기본) | 정상 | 지연 시간 동안 회색 뼈대 후 화면 표시 |
| `'load-error'` | 차량 목록·상세 조회 실패 | "서버에 연결할 수 없어요" + 다시 시도 |
| `'action-error'` | 버튼 요청만 실패 | 버튼 로딩 후 "요청을 보내지 못했어요" 토스트 |

* 값을 바꾼 뒤에는 **앱을 새로고침**해야 반영됩니다 (에뮬레이터에서 `Ctrl + M` → Reload).
* 확인이 끝나면 **`'success'`로 되돌린 뒤 커밋**해 주세요.

### 주행·도착 화면 확인 방법
임시 데이터 모드에서는 `src/mocks/driving.ts`가 서버 시뮬레이터처럼 주행 중인 차량을 경로를 따라 움직입니다. (서버 연동 중에는 서버 시뮬레이터가 실제로 움직입니다.)
* 차량 상세 → 주행 시작 → 작업 수행 → 목적지 선택 → 출발하면, 상세 화면에서 차량이 경로를 따라 움직이고(지도가 차량을 따라감) 끝까지 가면 **도착 확인 창**이 뜹니다.
* 2호차(X3S1182)는 처음부터 주행 중이라, 로그인하고 20초쯤 뒤에 도착 확인 창을 볼 수 있습니다.
* 빠르기는 `MOCK_DRIVE_SPEEDUP`(기본 4배)으로 바꿉니다. 서버와 같은 실제 속도(15km/h)로 보려면 `1`로 두세요.
* 화면은 차량 상세(주행 중) 1초, 차량 목록 3초, 메시지 알림 10초마다 다시 불러옵니다.

### 구현 범위 메모 (NT1 11/16 피드백)
차량 상세 화면 항목 중 아래는 **구현하지 않습니다** (화면에는 두고, 누르면 "추후 지원 예정" 안내):  
10 상호작용 · 11 영상 모니터링 · 12 작업 로그 · 13 위치 보정 · 18 문 열기 · 19 원격 수동 제어 · 20 조명

---

## 🧪 검사 실행

```bash
npm run typecheck     # TypeScript 타입 검사
npx expo-doctor       # 의존성·설정 진단
```

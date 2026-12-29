# 01 — 아키텍처 설계 (선문대 셔틀버스 시간표 앱)

작성: ProjectCreator(총괄) · 2026-10-05

## 1. 구성도
```
[원본] lily.sunmoon.ac.kr/Page2/About/About08_04_02_01_0*.aspx
   │  (수동 1회 반입 — 자동 크롤 없음: robots.txt `Disallow: /Page`, §8)
   ▼
[수집] GitHub Actions (workflow_dispatch — cron 없음)  ← 무료(공개 저장소) · 서버 0
   │  tools/scraper: 파서 실행 → 정규화
   ├─▶ data/raw/<날짜>-<요일>.html   (원본 스냅샷 = 골든 픽스처·증거)
   └─▶ data/timetable.json           (앱이 읽는 계약 데이터)
   │  변경 감지: 내용 해시 비교 → **변경 시에만 커밋**(무변경이면 커밋 0)
   ▼
[배포] GitHub Pages (정적)                      ← 무료 · CORS 허용
   ├─ 앱 번들 (index.html + js/css + manifest + SW)
   └─ data/timetable.json            (배포 대상은 이 파일만 — data/raw/*.html 는 서버에 올리지 않는다)
   ▼
[앱] Vite + TS (헥사고날) · PWA(Capacitor로 Android 패키징)
   ├─ Service Worker: 앱 셸 + data/timetable.json 캐시(오프라인)
   ├─ IndexedDB: 정규화 스케줄 + 즐겨찾기 + 마지막 수집 시각
   └─ 화면: 요일 탭 · 노선 표 · **다음 버스 카운트다운** · 신선도 · 안내문
```

## 2. 기술 선택과 근거
| 결정 | 선택 | 근거 | 대안(왜 안 골랐나) |
|---|---|---|---|
| 언어/빌드 | **TypeScript + Vite** | 파서·도메인·UI를 **한 언어**로 → 골든 픽스처 테스트를 Actions와 앱이 **공유** | 별도 백엔드 언어 = 중복 구현·불일치 |
| 수집/스케줄 | **GitHub Actions + Pages** | 공개 저장소 Actions **무료**, 서버·DB 불필요, Pages는 무료·HTTPS·CORS | Cloudflare Workers(무료지만 계정·배포 추가), VPS(월 과금), Firebase Functions(과금 위험) |
| 캐시 | **Service Worker + IndexedDB** | 오프라인 MUST 충족, 서버 왕복 0 → 비용·지연 최소 | localStorage(용량·동기 API 한계) |
| 크로스플랫폼 | **PWA + Capacitor** | 웹 자산 그대로 iOS/Android. **iOS는 PWA로 무료 즉시**, Android는 기존 툴체인 재사용 | React Native/Expo(새 툴체인·iOS는 EAS 유료 경로), Flutter(Dart 신규·바이너리 큼) |
| iOS 경로 | **PWA 우선** → (선택) Xcode 설치로 Capacitor iOS 로컬 빌드 | App Store는 $99/년(비용), PWA는 무료·즉시 | 지금 App Store 등록(비용 발생) |
| 파서 위치 | **`tools/scraper` (TS) — 앱과 같은 파서 모듈 import** | 파싱 규칙 단일출처. Actions는 `tsx`로 실행 | Actions 전용 파이썬 파서(중복·불일치 위험) |
| 의존성 스코프 | **웹 번들 런타임 의존성 0** · `@capacitor/{core,android}` 는 **Android 패키징 전용** | `src/` 에서 `@capacitor` import 0건(빌드 산출물 = 자체 모듈 42개) — 공급망·오프라인 신뢰성. T10 게이트 판정(§docs/03 §7.1-5) | 웹 런타임 라이브러리 도입(번들·공급망 증가) |

## 3. 헥사고날 구조 (총괄 표준)
```
src/
  domain/                # 순수 — 브라우저·네트워크 모름
    entities/{Route,Trip,DayType,Notice,Schedule}.ts
    rules/{nextDeparture.ts, dayType.ts, serviceDay.ts}   # 다음 버스·요일·공휴일 규칙
  application/
    {getSchedule.ts, nextDepartures.ts, refreshIfStale.ts, favorites.ts}
  ports/
    {schedule_repository.ts, clock.ts, notifier.ts}
  adapters/
    in/web/             # 화면(요일 탭·표·카운트다운·신선도)
    in/static_json.ts   # Pages 의 data/timetable.json 읽기
    out/storage/indexeddb.ts
    out/net/fetch_etag.ts
    out/notify/local.ts
tools/
  scraper/{index.ts, parse.ts, http.ts}   # Actions 에서 실행 · parse.ts 는 앱 테스트와 공유
  fixtures/*.html                         # 원본 스냅샷(Actions 가 갱신)
data/
  timetable.json                          # 계약 데이터(앱 입력)
  raw/*.html                              # 원본 증거·골든
tests/
  domain/*  application/*  scraper/golden/*
.github/workflows/{scrape.yml, deploy.yml}
```
**규칙**: `domain/` 은 `fetch`·`document`·`indexedDB` 를 import 하지 않는다(경계 검사로 강제). 시간은 **포트(clock)** 로 주입해 테스트 가능·결정적으로 만든다.

## 4. 데이터 스키마 (`data/timetable.json`) — 앱-파서 계약
```jsonc
{
  "schemaVersion": 1,
  "source": {
    "url": "https://lily.sunmoon.ac.kr/Page2/About/About08_04_02_01_01_01.aspx",
    "sourceUpdatedAt": "2026-08-20",        // 원본 페이지의 "최근 업데이트"
    "fetchedAt": "2026-10-05T03:00:12+09:00",   // **"현재 커밋된 데이터를 반영한 시각"** = 마지막 *내용* 변경 시각.
                                                //   실행 시각이 아니라서, 내용이 그대로면 갱신하지 않는다(scrape.yml 이 fetchedAt 을 제외하고 비교 → 무변경 시 커밋 0건).
                                                //   앱의 "데이터 나이" 표시는 이 값 기준이다(docs/02 §1 M2).
    "contentHash": "sha256:…"               // 변경 감지·추적
  },
  "semester": { "label": "2026-2학기", "startsOn": "2026-09-01", "endsOn": "2026-12-14" },
  "dayTypes": ["weekday", "saturday", "sunday"],
  "routes": [
    {
      "id": "asan-ktx",
      "name": "아산(KTX)역",
      "path": "아산캠퍼스 > 탕정역 > 시티프라디움 > 천안아산역 > 아산캠퍼스",
      "status": "active",                       // active | suspended(=운행 중단: 천안캠퍼스)
      "columns": ["seq", "depCampus", "depStation", "arrCampus", "note"],
      // ⚠️ columns 는 **노선·요일별로 다르다**(T1 실측 2026-10-05):
      //   평일 아산KTX 5열 · 천안역 7열(데이터 33행 중 32행이 <td colspan="2"> 병합) ·
      //   천안터미널 8열(대부분 colspan="3" 병합) · 온양역/터미널 8열(**마지막 열 = 금요일 운행여부**, 값 `경유` 사용) ·
      //   토요일 아산KTX **4열(운행 특이사항 열이 없다)** · 천안캠퍼스 **표 0개(운행 중단)**
      //   → 요일별 열 구성은 `byDay[day].columns` 로 표현하고, **병합 셀(colspan)은 하나의 텍스트 값**으로 파싱한다(셀 수 강제 금지).
      "trips": [
        { "seq": 1, "depCampus": "08:05", "depStation": "08:25", "arrCampus": "08:40", "note": "0:15" },
        { "seq": 2, "depCampus": null,    "depStation": "08:35", "arrCampus": "08:50", "note": "금(X)" }
      ],
      "byDay": { "weekday": [ /* trips */ ], "saturday": [ /* … */ ], "sunday": [ /* … */ ] }
    }
  ],
  "notices": [ { "kind": "no-service", "date": "2026-10-09", "text": "한글날: 셔틀버스 운행 없음" } ],
  "busRefs": [ { "line": "970", "stop": "선문대 서문", "to": "천안터미널" } ],
  "contacts": { "team": "학생지원팀", "tel": "041-530-2152" }
}
```
- **`null` = 원본의 `Χ`(운행 없음)** — 빈 문자열과 구분(파서 규칙 고정).
- 스키마 변경은 **`schemaVersion` 증가 + 마이그레이션 함수** 필수(앱·파서 동시 배포).

## 5. 캐싱 전략 (비용 0의 핵심)
| 계층 | 방법 | 근거 |
|---|---|---|
| 앱 셸 | Service Worker **stale-while-revalidate** | 즉시 표시 + 백그라운드 갱신 |
| 데이터 | `data/timetable.json` — **캐시 우선 + `contentHash`/`fetchedAt` 비교** | 오프라인 우선, 변경 시에만 갱신 |
| 요청 절약 | 서버가 `ETag`/`Last-Modified` 주면 **304** 로 본문 생략 | 대역·시간 절약 |
| 만료 정책 | 캐시 나이 > 24h → 백그라운드 재검증, **실패해도 캐시 유지** | F8(폴백) |
| 배포 자산 | GitHub Pages 기본 CDN 캐시(자산 최대 10분) | 배포 직후 잠깐 이전 버전이 보일 수 있음 → `sw.js` 버전으로 무효화(T6) |
| 원본 서버 | **자동 요청 없음** — 사람이 저장한 스냅샷만 반입(`scrape.yml` workflow_dispatch) | robots.txt 가 `/Page`(= `/Page2/…`) 차단(§8) · 이용 예의 |

## 6. 배포/실행
| 대상 | 방법 | 비용 |
|---|---|---|
| 웹/PWA | **GitHub Pages** — `main` push → `.github/workflows/deploy.yml`(공식 Pages Actions: `configure-pages` → `upload-pages-artifact` → `deploy-pages`) | 0원 |
| 배포 게이트 | `npm ci` → `npm run lint:boundary` → `npm run test` → `npm run build` — **하나라도 실패하면 배포 잡은 실행되지 않는다**(깨진 앱·데이터 배포 금지). 계약 JSON(`data/timetable.json`)은 배포 산출물 `dist/data/` 로 동봉 | 0원 |
| 데이터 | **수동 스냅샷 반입**(`.github/workflows/scrape.yml` = `workflow_dispatch` 전용) → 파싱·검증 → 변경 시 커밋 → 위 배포가 자동 실행 | 0원 |
| Android | `npx cap sync android` → `bundleRelease` (기존 JDK17·SDK36 툴체인) → Play 내부 테스트 | 0원(Play 계정 기존) |
| iOS | **PWA(홈 화면 추가)** 지금 / Xcode 설치 시 `npx cap sync ios` 로컬 빌드(무료, 기기 설치) | 0원 (App Store 배포는 $99/yr — 후순위) |

- **Pages URL**: https://angalle.github.io/sunmoon-shuttle/ (project site → 하위 경로. `vite.config.ts` 의 `base: './'` 로 자산 경로 안전)
- ⚠️ **`schedule:`(cron) 금지** — 원본 `robots.txt` 의 `Disallow: /Page` 가 `/Page2/…`(시간표 URL 전부)를 포함해 차단한다(§8 · 결정 D5/D7). 자동 크롤 대신 **수동 스냅샷 반입**이 정본이다.
- 배포 결과·모니터링 기준·복구 절차는 `docs/02-monitoring.md`(M8·M9, R3·R5·R6, §6 신선도 점검, §7 비용)에 있다.

## 7. 리스크와 대응
| 리스크 | 영향 | 대응 |
|---|---|---|
| 원본 페이지 개편(HTML 구조 변경) | 파서 실패 → 데이터 정지 | 골든 픽스처 실패 시 Actions 실패 → 알림(02 문서) · 실패 시 **마지막 정상 데이터 유지** |
| 사이트 봇 차단/차단 정책 | 수집 중단 | 저빈도(하루 2회)·UA 명시·`robots.txt` 준수 · 필요 시 수동 스냅샷 커밋 경로 |
| 학기 개편으로 노선/요일 변경 | 표 누락 | 스키마 검증(행 수·필수 열) + 골든 재생성 PR |
| 스토어 정책(비공식·저작권) | 반려 | 출처·비공식 고지, 원본 링크, 앱 이름에 학교 공식 표기 회피 |

## 8. 사이트맵 부록 (실측 2026-10-05 — T1 조사 결과 반영)
**시간표는 노선별로 페이지가 분리**돼 있다(서버 렌더 HTML, JS 불필요):
| 노선 | URL | 표 규모(실측) |
|---|---|---|
| **아산(KTX)역** | `/Page2/About/About08_04_02_01_01_01.aspx` | 표 3개(헤더 0 + **본표 43행** = 42회차 + 특이사항 표 1) |
| **천안역** | `/Page2/About/About08_04_02_01_01_02.aspx` | 본표 **34행** |
| **천안터미널** | `/Page2/About/About08_04_02_01_02.aspx` | (미실측 — T1에서 확정) |
| **온양역/터미널** | `/Page2/About/About08_04_02_01_03.aspx` | (미실측) |
| **천안캠퍼스** | `/Page2/About/About08_04_02_01_04.aspx` | (미실측) |
- 원본 페이지에 **"최근 업데이트: 2026-08-20"** 표기 → `sourceUpdatedAt` 으로 파싱(신선도 표시의 근거).
- 부가 정보: 노선별 시내버스 참고(970·971·700·777·1200·순환5 + 승강장), 안내문(연휴·개교기념일 운행 없음, 요금·승차 위치), 공지 링크(`/Page2/Story/Notice_view.aspx?no=50242`), 시내버스 노선 PDF 6건(`/Page/Board/BDownload.aspx?fno=…`).
- **요일(평일/토/일)은 별도 URL이 아니라 페이지 내 탭** → T1에서 탭 전환 방식(JS/AJAX 여부)을 확정해야 한다(서버 렌더가 아니면 요일별 HTML 스냅샷 방법을 정한다).

### ⚠️ 수집 제약(중대 — 실측)
`https://lily.sunmoon.ac.kr/robots.txt`:
```
User-agent: *
Disallow: /Lib
Disallow: /css*
Disallow: /img*
Disallow: /image*
Disallow: /js*
Disallow: /Page          ← 접두사 규칙
```
- robots 표준(경로 **접두사** 매칭)에 따르면 **`Disallow: /Page` 는 `/Page2/...` 도 차단**한다 → **우리 대상 시간표 URL 전부가 차단 범위**다.
- **개정(2026-12-29 사용자 결정)**: 학교가 12-21 자동 수집을 거절해 예약 수집을 모두 껐다. 학기가 바뀔 때 사용자가 시켜서 공지사항의 시간표 PDF 를 확인한다(`npm run term:check`, `docs/14 §3`).
- **개정(2026-12-17 사용자 결정)**: 학교에 허락을 요청했고, 시간표 페이지를 하루 1회 자동으로 확인한다(`timetable.yml`, `docs/14 §3`). 아래는 그 전까지의 결정 기록이다.
- 따라서 **자동 크롤(Actions cron)을 기본 경로로 삼지 않는다.** 파이프라인을 다음으로 바꾼다:
  1. **수동 스냅샷 반입이 정본**: 사람이 브라우저로 페이지를 열어 HTML 저장(또는 인쇄 → PDF) → 저장소 `data/raw/` 에 커밋 → **파서가 자동 정규화 → JSON → 앱 반영**(학기 개편 시 1회면 충분 — 시간표는 학기당 1~2회 바뀐다)
  2. 자동화를 굳이 원하면 **학교(학생지원팀 041-530-2152)에 이용 허락을 문의**한 뒤 진행(정공법). 허락 전에는 자동 수집 금지.
  3. **사용자 브라우저에서 직접 fetch 하는 우회**(프록시/서버)도 하지 않는다 — 이용약관·CORS 문제를 만들 뿐 아니라 "수집 0 서버" 원칙을 깬다.
- 앱은 이 제약을 **사용자에게 정직하게 표시**한다: 데이터 출처·원본 업데이트 시각 + "원본 페이지 개편 시 수동 반영" 안내.

---

## 부록 A — 배치 v2: AI 보강 추출 구조 (2026-10-05 사용자 승인)

### 확정 결정 (사용자)
1. **배치 오케스트레이션: GitHub Actions(③)** — 기존 `scrape.yml` 을 확장한다.
2. **AI 엔진: 로컬 Ollama(①)** — 비용 0. 외부 API 키 불필요.
3. **UI 수신 형태: 기존 정적 JSON 파일 유지(①)** — 앱은 계속 `./data/timetable.json` 만 읽는다(앱·SW·오프라인 자산 재사용).

### 위 결정 조합의 필연적 구성 — **self-hosted runner (이 맥)**
GitHub Actions 는 스케줄·이력·아티팩트를 담당하되, **AI 호출 대상이 이 맥의 로컬 Ollama(`http://127.0.0.1:11434`)** 이므로 **워크플로를 이 맥에서 실행**해야 한다(= self-hosted runner 등록). 이렇게 하면 ①Actions 무료 오케스트레이션 ②로컬 AI 무료 ③JSON 파일 경로 불변 을 동시에 만족한다.
- 대안(미채택): Actions 호스티드 러너 + 터널로 이 맥 Ollama 호출 → 외부 노출·취약. 또는 외부 API → 소액 과금(사용자 거부).
- 이 맥이 꺼져 있으면 배치가 못 돈다 → **마지막 정상 JSON 유지**(AC-5) + 러너 오프라인 알림(docs/02).

### 파이프라인
`스케줄(하루 2회) 또는 수동 dispatch`
→ ① 원본 스냅샷 수집(기존 크롤러, robots 준수)
→ ② **규칙 파서로 뼈대 추출**(시각·행 수 = 기준선, AI 금지 영역)
→ ③ **AI 보강 추출**(로컬 Ollama): 규칙이 못 잡는 **날짜·기간·조건 문장**만 구조화
→ ④ **자동 검증**(규칙 baseline 대조 · 스키마 검증 · 날짜 정합 · 중복 제거 · 불일치 → `needsReview`)
→ ⑤ JSON 발행(`data/timetable.json` 커밋 → Pages 자동 배포)
→ ⑥ 앱이 그대로 읽음(앱 변경 없음)

### AI 추출 대상 (날짜 관련 동적 파라미터 — 총괄 갭 분석 결과)
현재 파서가 **못 뽑는** 것(원본 HTML 실측 근거):
| # | 원본에 있는 것 | 예시(실측) | 현재 상태 |
|---|---|---|---|
| 1 | **시점 조건부 운행 변경** | "2026-2학기부터 학교출발→천안아산역 하교버스는 전체 차량 모두 **탕정역 경유**" | JSON 미반영 |
| 2 | **방향별 소요시간** | "등교시 아산역&gt;캠퍼스 **15분** / 하교시 캠퍼스&gt;탕정역 **20분**" | 셀 노트(`0:15`)로만 부분 존재 |
| 3 | **시간창 조건부 정차** | "학기 중 평일 학생회관 승강장 정차시간 **13:30~15:30 / 19:30~막차**" | notice 문장으로만 |
| 4 | **방학/학기 시간표 구분** | 원본 메뉴에 "학기 시간표 / **방학 시간표**" 존재 | 방학 기간·별도표 **미추출** |
| 5 | **기간의 의미 해석** | "휴일 운행기간 2026.9.5.~12.13." 이 **주말 시간표 적용**을 뜻함 | 기간만 있고 적용 규칙 미연결 |
| 6 | **중복 공지·연도 없는 날짜** | `개천절[10.3~10.4]`·`개천절연휴[10.3~10.4]` 중복 / 연도 생략 표기 | 중복 2건 존재, 연도 추론 필요 |

### 스키마 방향 (하위호환)
`schemaVersion: 2` 로 올리되 **기존 필드는 그대로 유지**(앱은 v1 필드만 읽어도 동작 = 무중단). 추가:
- `dateRules[]`: `{kind: no-service|alternate-schedule|route-change|stop-time-window|term|vacation|period-meaning, start, end, dayTypes[], scope(routeIds), effect(구조화 값), note, sourceQuote, extractedBy: rule|ai, confidence, needsReview}`
- `routes[].tripNotes[]`(방향·소요시간 구조화), `routes[].stopWindows[]`
- `terms[]`: 학기/방학 기간 + 해당 시간표 소스
검증 규칙: AI 산출물은 ① `sourceQuote` 가 원본 문장 **부분문자열**일 것 ② `kind` 마다 필수 필드 존재 ③ 규칙 baseline(행 수·시각)과 **불일치 시 `needsReview=true`** ④ 날짜는 `YYYY-MM-DD`(연도 추론 결과 명시) ⑤ 중복 제거.

## 부록 A-2 (구조) — 결정 변경 (2026-10-06, 사용자 확정)

**AI 추출 실행 방식이 self-hosted runner + 로컬 Ollama → GitHub 호스티드 러너 + 외부 AI API(OpenAI 호환)로 변경됐습니다.**
- 배경: 이 맥이 꺼져 있어도 배치가 돌아야 한다는 가용성 요구가 우선(로컬 Ollama 는 이 맥 상시 가동 전제).
- 폐기: `T15`(self-hosted runner 등록 + `extract.yml` self-hosted 실행) → **아카이브**. `.github/runner/**` 는 대안(로컬 Ollama) 문서로만 보존.
- 대체: `T19`(AI 계층 `--ai=api` — `AI_BASE_URL`·`AI_MODEL`·`AI_API_KEY` env, 키 없음/401/타임아웃 시 **규칙 전용 자동 폴백**) · `T20`(`extract.yml` → `runs-on: ubuntu-latest` + `secrets.AI_API_KEY` + 변경 시에만 발행 + 아티팩트).
- 유지: 앱은 여전히 **정적 JSON만 읽는다**(앱 변경 0) · 규칙 파서가 수치 기준선 · 원문 인용(`sourceQuote`) 필수 · 검증 실패 시 발행 중단(AC-5) · AI 항목은 `extractedBy: ai` 로 구분.
- 비용: 호출은 하루 2회·회당 입력 수천 토큰 수준(날짜 관련 문장만 전송)이며 **토큰 상한·호출 수·잘림 여부를 산출물 `extraction` 메타에 기록**한다. 정확한 요금은 벤더 가격표에 따른다(총괄이 임의 수치를 확정하지 않는다).
- 시크릿: `AI_API_KEY` 는 **저장소 시크릿**으로 사용자가 설정한다(현재 미설정 — `gh secret list` 비어 있음). 미설정이어도 워크플로는 규칙 전용으로 계속 돈다.

```
GitHub Actions(호스티드 ubuntu-latest, 스케줄 05:10/17:10 KST)
  └ npm ci → npm run extract -- --ai=api
      ├ 규칙 파서(수치 기준선, AI 금지 영역)        ← 유지
      ├ AI 보강(OpenAI 호환: AI_BASE_URL/AI_MODEL/AI_API_KEY)  ← 신규(T19)
      │    └ 실패·키 없음 → 규칙 전용 자동 폴백(경고)            ← 유지
      ├ 자동 검증(인용 원문 대조·스키마·날짜 정합) → 불일치 시 발행 중단
      └ data/timetable.json(v2) 변경 시에만 커밋·푸시 → Pages 배포(deploy.yml)
앱(PWA/Capacitor) — 정적 JSON 만 읽음(변경 0)
```
- self-hosted runner 절(이 맥 LaunchAgent·`~/actions-runner-sunmoon`)은 **폐기**. 재도입 시에만 참고.

## 부록 B — 데이터 계약 v3

스케줄 JSON 의 **구조 설계는 `docs/06-data-model.md`** 가 단일 계약이다(화면 질문 → 필드 순서로 설계, 판정 우선순위·버전/호환 전략·수용기준 포함). v2 는 편별 요일 조건이 `note` 문자열로 남아 앱이 판정하지 못했고(실측 64행), v3 에서 `trips[].service` 로 구조화한다.

## 부록 C — 모바일 UX 계약

앱 셸·스플래시·화면 분리(지금/전체)·모바일 토큰은 **`docs/07-mobile-ux.md`** 가 단일 계약이다(사용자 지적: "모바일 UI 느낌이 하나도 없고 그냥 다 박아놨네"). 구현은 T24(웹 앱 셸)·T25(네이티브 정합).

## 부록 D — AI 구조화 추출 계약 (2026-10-09)
- `docs/08-ai-extraction.md` 신설: **페이지 종류 고정(시간표 전용)** 전제 아래 AI가 **열 이름→의미 키 매핑 + 행 JSON 초안**을 만들고, **검증 4종**(셀 앵커·`HH:MM` 집합 일치·행 수 일치·스키마)을 전부 통과할 때만 쓰인다.
- **규칙 파서 = 정본 유지**(Stage A) · 규칙 0건일 때만 AI 채택(Stage B, `extractedBy: "ai"`+`needsReview`) · **AI 정본 승격(Stage C)은 사용자 승인 필요**.
- **비용 가드**: 페이지 `contentHash` 가 같으면 **AI 호출 0회** · 바뀐 페이지만 · 실행당 상한 12.
- **드리프트 게이트**: 편수 ±30%·노선 소실·편수 0 전환·`byDay` 키 감소·열 키 변경 시 **발행 보류 + 알림 + 아티팩트**.
- 구현 태스크: T34(AI 추출기·검증·캐시) → T35(교차검증·드리프트 게이트).


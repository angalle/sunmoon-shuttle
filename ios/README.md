# iOS 앱 (Capacitor 7 · Swift Package Manager)

웹 자산(`dist/`)을 그대로 감싼 iOS 앱이다. Android(`android/`)와 같은 앱 ID `com.angalle.sunmoonshuttle` 을 쓴다.
2026-11-19 추가. CocoaPods 없이 **SPM** 으로 만든다(이 맥에 CocoaPods 가 없다).

## 빌드·실행 (재현)

```bash
npm run build && mkdir -p dist/data && cp data/timetable.json dist/data/
npx cap sync ios
open ios/App/App.xcodeproj        # Xcode 에서 시뮬레이터/기기를 골라 ▶
```

명령줄로 시뮬레이터 빌드만 확인할 때:

```bash
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -sdk iphonesimulator -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
```

첫 빌드는 Capacitor 패키지(capacitor-swift-pm)를 GitHub 에서 받느라 몇 분 걸린다.

## 프로젝트를 다시 만들 때

Capacitor CLI 7.6.x 버그: `cap add ios --packagemanager SPM` 이 옵션 값을 소문자로 바꾼 뒤 `'SPM'` 과 비교해서
SPM 템플릿을 쓰면서도 CocoaPods 설치 여부를 검사하고 실패한다. 검사만 통과시키고 다시 sync 하면 SPM 으로 잡힌다.

```bash
rm -rf ios
CAPACITOR_COCOAPODS_PATH=/usr/bin/true npx cap add ios --packagemanager SPM   # 마지막 "Podfile 없음" 오류는 무시
npx cap sync ios                                                            # CapApp-SPM 을 보고 SPM 으로 동기화
node scripts/generate_ios_res.mjs                                           # 앱 아이콘·스플래시(웹·안드로이드와 같은 그림)
```

그다음 아래 값을 다시 넣는다.

| 위치 | 값 | 이유 |
|---|---|---|
| `Info.plist` `CFBundleDevelopmentRegion` | `ko` | 한국어 앱 |
| `Info.plist` `UIRequiredDeviceCapabilities` | `arm64` | 템플릿의 `armv7` 은 낡은 값 |
| `Info.plist` `ITSAppUsesNonExemptEncryption` | `false` | 자체 암호화 없음(HTTPS 만) → 업로드마다 수출 규정 질문을 건너뛴다 |
| `App/PrivacyInfo.xcprivacy` (Resources 에 포함) | UserDefaults `CA92.1` · 파일 날짜 `C617.1` · 저장 공간 `E174.1` · 수집 0 · 추적 없음 | 라이브 업데이트 플러그인이 이 API 들을 쓰는데 자체 매니페스트가 없다 → 없으면 업로드 때 ITMS-91053 경고·거절 |
| `project.pbxproj` `MARKETING_VERSION` | Android `versionName` 과 같게 | 스토어 표기 버전 |

## 네이버 지도 버튼 (iOS 앱)

`mapOpenMode` 가 `native-app` 을 고른다 → `nmap://route/car?…` 로 이동.
Capacitor iOS 는 앱 밖 주소를 `UIApplication.open` 으로 넘긴다(`WebViewDelegationHandler`).
네이버 지도 앱이 없으면 열기만 조용히 실패하고(경고 없음), 1.5초 뒤 웹 길찾기가 **Safari** 로 열린다.
2026-11-20 시뮬레이터 실측: 학교 → 천안아산역 자동차 12분 · 5.5km, 왼쪽 위 "◀ 셔틀버스 Shuttle" 로 앱 복귀
(`.session-notes/T47-*.png`). 네이버 지도 앱이 설치된 실기기에서는 아직 확인하지 않았다.

## App Store 출시 (사람이 하는 단계 — Apple 계정이 필요)

1. **Xcode 서명**: `App.xcodeproj` → TARGETS `App` → Signing & Capabilities → Team 에서 개발자 계정 선택
   (Automatically manage signing 유지). 번들 ID `com.angalle.sunmoonshuttle` 이 계정에 자동 등록된다.
2. **App Store Connect** (appstoreconnect.apple.com) → 앱 → `+` 새로운 앱
   - 플랫폼 iOS · 이름 `셔틀버스 Shuttle` · 기본 언어 한국어 · 번들 ID 위에서 등록된 것 · SKU 아무 값(예: `sunmoon-shuttle`)
3. **업로드**: Xcode 상단 기기를 `Any iOS Device (arm64)` 로 → Product → Archive → Organizer 에서
   Distribute App → App Store Connect → Upload.
4. **TestFlight**: 처리(10~30분)가 끝나면 내부 테스터(본인)로 기기에서 설치해 확인.
5. **심사 제출 정보** — 문구는 `docs/05-store-listing.md` 에 있다.
   - 개인정보처리방침 URL: `https://angalle.github.io/sunmoon-shuttle/privacy.html`
   - 앱 개인정보(영양 성분표): **데이터를 수집하지 않음**
   - 스크린샷: 6.9" iPhone(1320×2868 또는 1290×2796) 최소 1장 + **13" iPad(2064×2752)** 최소 1장 — iPad 지원(`TARGETED_DEVICE_FAMILY = 1,2`)을 유지하기로 했다(2026-11-20).
     iPad Pro 13" 시뮬레이터 실측: 시간표가 화면 전체 폭으로 늘어나 동작한다(`.session-notes/T47-iPad13-첫화면.png`).
   - 카테고리: 여행(보조: 유틸리티)

**심사 위험(미리 알 것)**: 웹을 감싸기만 한 앱은 가이드라인 4.2(최소 기능)로 거절되는 일이 잦고,
학교 이름이 들어간 비공식 앱이라 5.2(지식재산) 확인을 요구받을 수 있다. 오프라인 시간표·다음 출발 강조·
네이버 지도 연결 같은 "앱으로서의 기능"을 심사 메모에 적는다.

## 앱 라이브 업데이트 (OTA · 화면만 바뀔 때) — 2026-11-23

main 에 push 하면 웹 배포와 함께 `ota/latest.json` + `ota/<버전>.zip` 이 올라가고(deploy.yml · `scripts/make_ota_bundle.mjs`),
설치된 앱(iOS·Android)이 켜질 때·화면에 돌아올 때 새 묶음을 받아 **다음 실행부터** 쓴다(`src/adapters/in/web/app/liveUpdate.ts`).
플러그인: `@capgo/capacitor-updater`(수동 모드 · 자체 호스팅 · 외부 통계 전송 끔 `statsUrl: ""`).

- 새 화면이 10초 안에 `notifyAppReady()` 를 못 부르면(깨진 묶음) 플러그인이 이전 화면으로 되돌린다.
- 스토어에서 새 네이티브 버전을 받으면 받아 둔 묶음은 버린다(`resetWhenUpdate`).
- **네이티브를 바꿀 때**(플러그인 추가·제거, 권한, 아이콘 등)는 `liveUpdate.ts` 의 `OTA_COMPAT` 을 1 올리고 스토어에 새로 올린다.
  옛 앱은 세대가 다른 묶음을 받지 않는다.
- 2026-11-23 iPhone 17 Pro 시뮬레이터 실측: 로컬 서버의 묶음을 받음 → 홈으로 나갔다 오면 새 화면 → 앱 종료 후 다시 켜도 유지.
  (검증용 빌드만 `VITE_OTA_MANIFEST_URL` 로 매니페스트 주소를 바꿨다. 배포 빌드는 기본 주소.)

## TestFlight 자동 배포 (GitHub Actions · `.github/workflows/ios-release.yml`)

`v*` 태그를 push 하면 play-release 와 함께 돈다: Release 아카이브 → 자동 서명 → App Store Connect 업로드(TestFlight).
버전: `v1.0.4` → `MARKETING_VERSION 1.0.4` · 빌드 `10004`. 시크릿이 없으면 시뮬레이터 빌드만 하고 업로드는 건너뛴다.

### 처음 한 번 (사람이 하는 단계 — 키는 직접)

1. **App Store Connect 에 앱 만들기** — 위 "App Store 출시" 2번(번들 ID `com.angalle.sunmoonshuttle`).
   번들 ID 가 목록에 없으면 [Identifiers](https://developer.apple.com/account/resources/identifiers/list) 에서 먼저 등록.
2. **API 키** — [App Store Connect → 사용자 및 액세스 → 통합 → App Store Connect API](https://appstoreconnect.apple.com/access/integrations/api)
   → 팀 키 생성 → 이름 `github-actions` · 역할 **관리자(Admin)**(클라우드 배포 인증서를 만들려면 필요) → `.p8` 내려받기(한 번만 받을 수 있다).
   같은 화면의 **Issuer ID** 와 키의 **Key ID** 를 적어 둔다.
3. **팀 ID** — [Membership](https://developer.apple.com/account#MembershipDetailsCard) 의 Team ID(10자).
4. **GitHub 시크릿 4개** (Mac 터미널 · 값을 화면에 띄우지 않는다):

```bash
gh secret set APPSTORE_API_KEY_ID        # 물으면 Key ID 입력
gh secret set APPSTORE_API_ISSUER_ID     # 물으면 Issuer ID 입력
gh secret set APPLE_TEAM_ID              # 물으면 Team ID 입력
gh secret set APPSTORE_API_PRIVATE_KEY < ~/Downloads/AuthKey_<KeyID>.p8
```

등록 후 `.p8` 은 안전한 곳(비밀 관리 도구)으로 옮긴다. 확인: Actions → `ios-release` → Run workflow → 버전 입력.

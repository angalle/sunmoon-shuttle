# App Store 등록 정보 (초안 · 2026-12-16)

번들 ID `com.angalle.sunmoonshuttle` · SKU `sunmoon-shuttle` · 기본 언어 한국어 · 무료
이 문서는 붙여 넣을 초안이다. 앱 등록·저장·제출은 사람이 한다.

## 1. 앱 정보

| 칸 | 값 | 제한 |
|---|---|---|
| 이름 | `선문대 셔틀버스 시간표 (비공식)` (Play 와 같은 이름) | 30자 |
| 부제 | `요일·정류장·방향만 고르면 끝` | 30자 |
| 카테고리 | 여행 (보조: 유틸리티) | |
| 개인정보처리방침 URL | https://angalle.github.io/sunmoon-shuttle/privacy.html | |
| 지원 URL | https://github.com/angalle/sunmoon-shuttle/issues | |
| 마케팅 URL(선택) | https://angalle.github.io/sunmoon-shuttle/ | |
| 저작권 | 본인 이름 (직접 입력) | |
| 연령 등급 | 모든 항목 "없음/아니요" → 4+ 예상 | |

## 2. 프로모션 텍스트 (170자)

```
지금 시각에 맞춰 다음 셔틀을 바로 보여 줍니다. 요일·정류장·방향만 고르면 출발과 도착 시각이 한눈에 보여요.
```

## 3. 키워드 (100자 · 쉼표 구분, 이름에 든 낱말은 뺐다)

```
선문대학교,아산,천안,천안아산역,천안역,천안터미널,온양온천,통학버스,대학교,통학,버스,KTX,sunmoon,shuttle
```

## 4. 설명

```
선문대학교 셔틀버스 시간표를 빠르게 확인하는 비공식 앱입니다.

■ 세 번만 고르면 끝
· 요일: 평일 / 토요일 / 일요일
· 정류장: 아산(KTX)역 · 천안역 · 천안터미널 · 온양역/터미널
· 방향: "바꾸기"를 누르면 "학교 → 역"과 "역 → 학교"가 바뀝니다

■ 표 하나로 출발·도착까지
· 지금 시각 기준으로 다음 버스를 바로 표시
· 출발 시각과 도착 시각을 한 줄에
· 금요일 휴무(금휴) 같은 조건을 눈에 띄게 표시

■ 편하게
· 마지막에 고른 정류장과 방향을 기억합니다
· 네이버 지도로 셔틀 노선의 출발지와 도착지 길찾기
· 라이트 · 다크 모드
· 아이패드에서는 가는 편과 오는 편을 나란히
· 운행 없는 날, 대체 시간표, 이용 안내를 한곳에서

■ 안내
· 이 앱은 선문대학교의 공식 앱이 아닌 비공식 앱입니다.
· 시간표는 학교 홈페이지에 공개된 셔틀버스 시간표를 옮겨 보여 줍니다. 실제 운행은 학교 공지와 다를 수 있으니 중요한 일정은 학교 공지를 함께 확인해 주세요.
· 회원가입·로그인이 없고, 개인정보를 수집하지 않습니다.
```

## 5. 앱이 수집하는 개인정보 (App Privacy)

**데이터를 수집하지 않음.** 추적 없음. 근거: 계정·위치·분석 도구·광고 없음, 설정은 기기 안에만 저장.

## 6. 스크린샷

| 기기 | 파일 | 크기 |
|---|---|---|
| 6.9" iPhone | `iphone-6.9/1-weekday.png` · `2-saturday.png` · `3-dark.png` | 1320×2868 |
| 13" iPad | `ipad-13/1-weekday.png` · `3-dark.png` | 2064×2752 |

iPhone 17 Pro · iPad Pro 13" 시뮬레이터에서 찍은 실제 앱 화면에 문구를 얹었다. 학기 중 화면을 보이려고 앱 시각만 2026-11-24(화)·11-28(토) 10:05 로 고정했다(시간표 데이터는 그대로).

## 7. 심사 메모 (App Review Information → Notes)

로그인이 없으므로 "로그인 필요"는 끈다. 연락처(이름·전화·이메일)는 본인이 직접 입력한다.

```
This is a free, unofficial timetable app for students who ride the Sunmoon University shuttle buses (Asan/Cheonan, South Korea). No account or login is needed, and all features are available immediately.

What the app does
- Finds the next shuttle for the current time, per day type, stop and direction.
- Shows departure and arrival times together, with conditions such as "not running on Fridays".
- Shows no-service days, substitute timetables and a notice when the school vacation starts.
- The timetable is bundled in the app, so it can be viewed without a network connection.
- Remembers the last stop and direction, supports light/dark mode, and shows both directions side by side on iPad.
- The map button opens driving directions between the two shuttle stops in Naver Map (or Safari if Naver Map is not installed). The app does not request location access.

How to test
1. Open the app. The next bus is highlighted ("다음").
2. Tap a stop name to change the stop, and tap "바꾸기" to swap the direction.
3. Tap the gear icon to change the theme.
If you open the app during the school vacation (from Dec 15, 2026), it shows a notice that the vacation timetable may not be reflected yet. This is intended.

About the content
- The app is not affiliated with or endorsed by Sunmoon University. "비공식" (unofficial) is stated in the app name, in the description and in the app. It does not use the university's logo.
- The times come from the shuttle timetable that the university publishes on its public website, and the app shows the source.

Updates
- The app may download updated timetable data and updated web content (HTML/CSS/JS) for its existing screens from our own site over HTTPS. This does not change the app's primary purpose.

Privacy
- The app collects no data and has no ads, analytics or tracking.
```

## 8. 제출 전 확인

- [ ] 실제 아이폰(TestFlight)에서 열기 · 지도 버튼 · 비행기 모드 확인
- [ ] 이름 중복이면 대안: `선문 셔틀 시간표 (비공식)`
- [ ] 겨울방학 시간표가 학교 페이지에 올라왔는지, 앱 안내줄과 맞는지

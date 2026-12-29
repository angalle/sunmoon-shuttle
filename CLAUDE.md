# 선문 셔틀

## 데이터가 앱까지 가는 길 (GitHub Actions 배치)

**데이터·시간표·배치 이야기가 나오면 먼저 [`docs/14-data-pipeline.md`](docs/14-data-pipeline.md) 를 읽는다.**

```
[학교 사이트]
  학사력.hwp ────────────────┐
  공지사항의 셔틀 시간표 PDF ┴─(학기가 바뀔 때 사람이 시켜서 · npm run term:check)──▶ data/raw ─┐
   (학기 = 평일·휴일 2개, 방학 = 1개)                                                   │
                                                                              ▼
        extract.yml (매일 저녁 예약(실제 시작은 늦을 수 있음) · 개강·방학 시작 ±3일에만 추출 · data/raw push 때도 실행)
                                                                              ▼
                          data/timetable.json ──▶ deploy.yml ──▶ 웹 + 설치된 앱(다음 실행부터)
```

- **학교에 접속하는 예약 작업은 없다**(2026-12-29 사용자 결정). `timetable.yml`·`calendar.yml` 은 꺼 두었다(`disabled_manually`). 학교가 12-21 자동 수집을 거절했고, 12-29 부터는 해외 접속이 끊겨 GitHub 에서 받을 수도 없다. 학교 허락 없이 다시 켜지 않는다.
- 학기가 바뀔 때(1년 네 번)와 개강 약 3주 뒤(고친 시간표 확인)에만 사용자가 "받아"라고 하면 국내에 있는 사용자 맥에서 `npm run term:check` 를 한 번 돌린다. 때가 됐는지는 `npm run term:due` 가 학사력으로 판정한다(학교 접속 없음). 순서는 `docs/14 §3`.
- 학기·방학은 앱이 **날짜로** 고른다(`src/domain/rules/vacation.ts`). 버스 시각의 원본은 공지사항("셔틀버스 시간표" 검색)에 붙은 **PDF** 이고 `term:check` 가 표를 읽어 넣는다. 손으로 옮기지 않는다. 없는 방학에는 학기 시간표와 경고가 나온다.
- 마지막 원본 시각은 `git log -- data/raw` 로 확인한다.

## 배포

- `main` 에 push 하면 웹과 설치된 앱의 화면이 스토어 심사 없이 바로 바뀐다. push 는 사용자 승인을 받고 한다.
- 앱 껍데기(광고 SDK·위젯·아이콘)를 바꾸면 스토어 심사가 필요하다.
- `v*` 태그는 push 하지 않는다(스토어 업로드 작업이 시작된다).

자세한 것: `docs/14-data-pipeline.md`(배치) · `docs/01-architecture.md` · `docs/06-data-model.md` · `docs/10-academic-calendar.md` · `data/raw/calendar/README.md`

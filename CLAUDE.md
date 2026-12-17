# 선문 셔틀

## 데이터가 앱까지 가는 길 (GitHub Actions 배치)

**데이터·시간표·배치 이야기가 나오면 먼저 [`docs/14-data-pipeline.md`](docs/14-data-pipeline.md) 를 읽는다.**

```
[학교 사이트]
  학사력.hwp ──(calendar.yml · 매주 월 18:10 자동)──▶ data/raw/calendar/*.txt ─┐
  셔틀 시간표 페이지 ──(timetable.yml · 매일 18:40 자동)──▶ data/raw/*.html ─────┤
  방학 기간·시각 ──(학교 그림을 보고 적음)──▶ data/raw/vacation/*.json ─────────┤
                                                                              ▼
        extract.yml (매일 저녁 예약(실제 시작은 늦을 수 있음) · 개강·방학 시작 ±3일에만 추출 · data/raw push 때도 실행)
                                                                              ▼
                          data/timetable.json ──▶ deploy.yml ──▶ 웹 + 설치된 앱(다음 실행부터)
```

- **학교에 접속하는 배치는 둘이다**: `timetable.yml`(매일, 셔틀 시간표 페이지 11개 · `tools/scraper/fetchPages.ts`)과 `calendar.yml`(매주, 학사력 파일 1개 · `scripts/calendar_fetch.sh`). `extract.yml` 은 접속하지 않고 저장된 `data/raw` 를 다시 읽는다.
- 시간표 페이지는 학교 `robots.txt` 의 `Disallow: /Page` 대상이다. 2026-12-17 에 허락을 요청했고, 사용자 결정으로 하루 1회 돌린다. **학교가 거절하거나 중단을 요청하면 바로 끈다**: `gh workflow disable timetable.yml`
- 학기·방학은 앱이 **날짜로** 고른다(`src/domain/rules/vacation.ts`). 방학 버스 시각은 학교가 그림으로만 올려서 손으로 옮긴다(2026 동계방학은 있음). 없는 방학에는 학기 시간표와 경고가 나온다.
- 마지막 원본 시각은 `git log -- data/raw` 로 확인한다.

## 배포

- `main` 에 push 하면 웹과 설치된 앱의 화면이 스토어 심사 없이 바로 바뀐다. push 는 사용자 승인을 받고 한다.
- 앱 껍데기(광고 SDK·위젯·아이콘)를 바꾸면 스토어 심사가 필요하다.
- `v*` 태그는 push 하지 않는다(스토어 업로드 작업이 시작된다).

자세한 것: `docs/14-data-pipeline.md`(배치) · `docs/01-architecture.md` · `docs/06-data-model.md` · `docs/10-academic-calendar.md` · `data/raw/calendar/README.md`

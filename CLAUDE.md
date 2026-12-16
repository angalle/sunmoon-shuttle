# 선문 셔틀

## 데이터가 앱까지 가는 길 (GitHub Actions 배치)

**데이터·시간표·배치 이야기가 나오면 먼저 [`docs/14-data-pipeline.md`](docs/14-data-pipeline.md) 를 읽는다.**

```
[학교 사이트]
  학사력.hwp ──(calendar.yml · 매주 월 18:10 자동)──▶ data/raw/calendar/*.txt ─┐
  셔틀 시간표 페이지 ──(자동 수집 없음 · 사람이 저장)──▶ data/raw/*.html ────────┤
  방학 기간·쉬는 날 ──(사람이 확인해 적음)──▶ data/raw/vacation/*.json ─────────┤
                                                                              ▼
        extract.yml (매일 저녁 예약(실제 시작은 늦을 수 있음) · 개강·방학 시작 ±3일에만 추출 · data/raw push 때도 실행)
                                                                              ▼
                          data/timetable.json ──▶ deploy.yml ──▶ 웹 + 설치된 앱(다음 실행부터)
```

- **배치는 있다. 하지만 `extract.yml` 은 학교에 접속하지 않는다.** 저장소의 `data/raw` 를 다시 읽을 뿐이라, 학교가 시간표를 바꿔도 새 원본이 들어오기 전에는 앱이 바뀌지 않는다. "배치 반영" 커밋이 있다고 새로 긁어온 것이 아니다.
- **학교에서 자동으로 받는 것은 학사력 파일 하나뿐이다**(`scripts/calendar_fetch.sh`). 방학 시작·개강·공휴일·시험 날짜가 여기서 나온다.
- **시간표 페이지(`/Page2/…`)는 프로그램으로 긁지 않는다.** 학교 `robots.txt` 가 `Disallow: /Page` 로 막았다. 학교 허락을 받으면 바꾼다(`docs/01 §8`).
- 학기·방학은 앱이 **날짜로** 고른다(`src/domain/rules/vacation.ts`). 방학 버스 시각은 아직 없어서 방학 평일에는 학기 시간표와 경고가 나온다.
- 마지막 원본 시각은 `git log -- data/raw` 로 확인한다.

## 배포

- `main` 에 push 하면 웹과 설치된 앱의 화면이 스토어 심사 없이 바로 바뀐다. push 는 사용자 승인을 받고 한다.
- 앱 껍데기(광고 SDK·위젯·아이콘)를 바꾸면 스토어 심사가 필요하다.
- `v*` 태그는 push 하지 않는다(스토어 업로드 작업이 시작된다).

자세한 것: `docs/14-data-pipeline.md`(배치) · `docs/01-architecture.md` · `docs/06-data-model.md` · `docs/10-academic-calendar.md` · `data/raw/calendar/README.md`

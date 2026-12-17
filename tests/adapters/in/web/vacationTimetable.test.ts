/**
 * 날짜로 학기/방학 시간표 고르기(docs/06 §3-2).
 * ⚠️ 여기 방학 시각(`06:06` 등)은 **지어낸 테스트 값**이다 — 발행 데이터에는 없다.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTimetable } from '../../../../src/adapters/in/web/features/schedule/data/normalize';
import {
  dayNoticeLines,
  stopOptions,
  timetableView,
  todayBoardView,
} from '../../../../src/adapters/in/web/features/schedule/store/selectors';
import type { ScheduleState } from '../../../../src/adapters/in/web/features/schedule/store/scheduleStore';

type Json = Record<string, unknown>;
const RAW = JSON.parse(readFileSync(new URL('../../../fixtures/timetable.json', import.meta.url), 'utf8')) as Json;

const KEYS = ['seq', 'depCampus', 'depStation', 'arrCampus'];
const FAKE_ROUTES = [
  {
    id: 'asan-ktx',
    name: '아산(KTX)역',
    byDay: {
      weekday: {
        columns: ['순', '아산캠퍼스 출발', '천안아산역 출발', '아산캠퍼스 도착'],
        keys: KEYS,
        trips: [
          { seq: 1, depCampus: '06:06', depStation: '06:26', arrCampus: '06:41' },
          { seq: 2, depCampus: '17:17', depStation: '17:37', arrCampus: '17:52' },
        ],
      },
    },
  },
];

function modelWith(routes: unknown): ReturnType<typeof parseTimetable> {
  return parseTimetable({ ...RAW, vacationTimetable: { ...(RAW['vacationTimetable'] as Json), routes } });
}
const FILLED = modelWith(FAKE_ROUTES);
const EMPTY = modelWith([]);

function state(now: string, model = FILLED, dayType: ScheduleState['dayType'] = 'weekday'): ScheduleState {
  return {
    status: 'ready', model, errorMessage: null, dataSource: 'network', cacheAgeMs: null, offlineReason: null,
    dayType, routeId: 'asan-ktx', nowMs: Date.parse(`${now}+09:00`),
  };
}
const times = (s: ScheduleState): string[] => timetableView(s, 'out', 'asan-ktx').rows.map((row) => row.departure);
const SEMESTER_COUNT = times(state('2026-12-10T05:00:00')).length;

describe('전환일', () => {
  it('12.14(월) 학기 마지막 날은 학기 시간표, 12.15(화)부터 방학 시간표', () => {
    expect(times(state('2026-12-14T05:00:00'))).not.toContain('06:06');
    expect(SEMESTER_COUNT).toBeGreaterThan(2);
    expect(times(state('2026-12-15T00:00:00'))).toEqual(['06:06', '17:17']);
  });

  it('2.26(금) 방학 마지막 날까지 방학 시간표, 그 뒤 평일은 학기 시간표', () => {
    expect(times(state('2027-02-26T05:00:00'))).toEqual(['06:06', '17:17']);
    expect(times(state('2027-03-01T05:00:00'))).toHaveLength(SEMESTER_COUNT);
    expect(dayNoticeLines(state('2027-03-02T05:00:00'))[0]?.text).toContain('새 학기 시간표가 아직');
  });

  it('12.14 밤 — 다음 버스는 내일의 방학 첫차다', () => {
    const next = todayBoardView(state('2026-12-14T23:50:00')).next[0];
    expect(next).toMatchObject({ dayLabel: '내일', departure: '06:06', arrival: '06:26' });
  });

  it('학기 마지막 주말(12.12)은 토요일 시간표 그대로', () => {
    expect(times(state('2026-12-12T05:00:00', FILLED, 'saturday')).length).toBeGreaterThan(0);
  });
});

describe('방학 주말·공휴일', () => {
  it.each([
    ['토요일', '2026-12-19T09:00:00', 'saturday'],
    ['일요일', '2026-12-20T09:00:00', 'sunday'],
    ['성탄절(금)', '2026-12-25T09:00:00', 'weekday'],
    ['신정(금)', '2027-01-01T09:00:00', 'weekday'],
    ['설 연휴(월)', '2027-02-08T09:00:00', 'weekday'],
    ['설 대체공휴일(화)', '2027-02-09T09:00:00', 'weekday'],
  ] as const)('%s — 시각이 있든 없든 운행 없음', (_name, now, dayType) => {
    for (const model of [FILLED, EMPTY]) {
      const view = timetableView(state(now, model, dayType), 'out', 'asan-ktx');
      expect(view.noService).toBe(true);
      expect(view.rows).toEqual([]);
      const lines = dayNoticeLines(state(now, model, dayType));
      expect(lines).toHaveLength(1);
      expect(lines[0]?.kind).toBe('no-service');
    }
  });

  it('주말 안내줄은 다음 방학 평일 첫차를 알려 준다(금요일 성탄절 → 월요일)', () => {
    expect(dayNoticeLines(state('2026-12-25T09:00:00'))[0]?.text).toContain('12-28 06:06');
  });

  it('방학 평일에 토·일 탭을 미리 봐도 학기 주말 편이 나오지 않는다', () => {
    for (const model of [FILLED, EMPTY]) {
      expect(times(state('2026-12-16T09:00:00', model, 'saturday'))).toEqual([]);
      expect(times(state('2026-12-16T09:00:00', model, 'sunday'))).toEqual([]);
    }
  });

  it('설 연휴 일요일에 평일 탭을 보면 다음 운행 평일(2.10)의 표가 나온다', () => {
    const view = timetableView(state('2027-02-07T09:00:00'), 'out', 'asan-ktx');
    expect(view.referenceDate).toBe('2027-02-10');
    expect(view.rows).toHaveLength(2);
  });

  it('학기 중 주말·공휴일 판정은 그대로다(10.09 한글날 안내문)', () => {
    expect(dayNoticeLines(state('2026-10-09T09:00:00'))[0]?.text).toContain('한글날');
    expect(times(state('2026-10-17T05:00:00', FILLED, 'saturday')).length).toBeGreaterThan(0);
  });
});

describe('방학 시각이 있을 때와 없을 때', () => {
  it('있으면 지연 경고가 사라지고 방학 기간만 안내한다', () => {
    expect(dayNoticeLines(state('2026-12-16T09:00:00'))).toEqual([{ kind: 'vacation', text: '방학 기간입니다 (12.15~2.26)' }]);
    expect(stopOptions(state('2026-12-16T09:00:00')).map((stop) => stop.id)).toEqual(['asan-ktx']);
  });

  it('없으면 학기 시간표를 숨기지 않고 경고와 함께 보여 준다', () => {
    expect(times(state('2026-12-16T09:00:00', EMPTY))).toHaveLength(SEMESTER_COUNT);
    expect(dayNoticeLines(state('2026-12-16T09:00:00', EMPTY)).map((line) => line.kind)).toEqual(['stale-schedule', 'vacation']);
  });

  it('없으면 주말 안내줄에 학기 첫차를 다음 운행으로 단정하지 않는다', () => {
    expect(dayNoticeLines(state('2026-12-19T09:00:00', EMPTY, 'saturday'))[0]?.text).not.toContain('다음 운행');
  });

  it('방학 칸이 없거나 깨진 데이터도 학기 시간표로 동작한다', () => {
    const { vacationTimetable: _drop, ...old } = RAW;
    for (const raw of [old, { ...RAW, vacationTimetable: 'x' }, { ...RAW, vacationTimetable: { start: '2026-12-15' } }]) {
      expect(times(state('2026-12-16T09:00:00', parseTimetable(raw)))).toHaveLength(SEMESTER_COUNT);
    }
    expect(times(state('2026-12-16T09:00:00', modelWith([{ id: 1 }])))).toHaveLength(SEMESTER_COUNT);
  });
});

describe('발행 데이터', () => {
  it('학교가 안내한 기간·쉬는 날만 있고, 학기 노선은 그대로다', () => {
    expect(RAW['vacationTimetable']).toMatchObject({
      start: '2026-12-15', end: '2027-02-26', closedDayTypes: ['saturday', 'sunday'], closedOnHolidays: true,
    });
    expect(RAW['schemaVersion']).toBe(3);
    expect(EMPTY.routes).toEqual(parseTimetable({ ...RAW, vacationTimetable: undefined }).routes);
  });
});

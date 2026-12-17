/**
 * T44 · T45 — 학사일정 연동 화면 안내(docs/10-academic-calendar.md §10 AC-AC3~AC7).
 *
 *  · 실제 발행물(data/timetable.json v3) 기준 날짜 시나리오:
 *    - 12.05 (기말고사 D-3): `12.08(화)부터 기말고사`
 *    - 12.08 (기말고사 시작 & 방학 D-7): 시험 → 방학 순서 2줄
 *    - 12.10 (기말고사 기간 & 방학 예고): `기말고사 기간 (12.08~12.14)` + `12.15(화)부터 동계방학 · 방학 시간표로 바뀝니다`
 *    - 12.16 (방학 시작 + 셔틀 페이지 미갱신): 갱신 지연 경고 + `방학 기간입니다 (12.15~3.01)`
 *    - 12.25 (성탄절 · 안내문 없음): `성탄절 · 운행 여부 확인 필요` + 목록 유지
 *    - 10.09 (한글날 · 안내문 no-service): 기존 `운행 없음` 1줄만(학사일정 겹침 0)
 *    - academicEvents 없는 구 v3 데이터: 회귀 0
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTimetable } from '../../../../src/adapters/in/web/features/schedule/data/normalize';
import {
  dayNoticeLines,
  staleScheduleNotice,
  timetableView,
  vacationNotice,
} from '../../../../src/adapters/in/web/features/schedule/store/selectors';
import type { ScheduleState } from '../../../../src/adapters/in/web/features/schedule/store/scheduleStore';

const RAW = JSON.parse(readFileSync(new URL('../../../fixtures/timetable.json', import.meta.url), 'utf8')) as unknown;
const REAL = parseTimetable(RAW);
/** 방학 시간표 칸(docs/06 §3-2)이 없던 발행물 — 예전 판정이 그대로인지 본다. */
const WITHOUT_VACATION = parseTimetable({ ...(RAW as Record<string, unknown>), vacationTimetable: undefined });

function state(now: string, overrides: Partial<ScheduleState> = {}): ScheduleState {
  return {
    status: 'ready',
    model: REAL,
    errorMessage: null,
    dataSource: 'network',
    cacheAgeMs: null,
    offlineReason: null,
    dayType: 'weekday',
    routeId: 'asan-ktx',
    nowMs: Date.parse(now),
    ...overrides,
  };
}

describe('T44 학사일정 화면 안내 (AC-AC3 ~ AC-AC7)', () => {
  it('AC-AC5a: 12.05(화) — 시험 시작 3일 전 예고 1줄', () => {
    const lines = dayNoticeLines(state('2026-12-05T09:00:00+09:00', { dayType: 'saturday' }));
    expect(lines).toEqual([{ kind: 'exam-upcoming', text: '12.08(화)부터 기말고사' }]);
  });

  it('AC-AC3a / AC-AC5b: 12.10 — 기말고사 기간 → 동계방학 예고 순서로 최대 2줄', () => {
    const lines = dayNoticeLines(state('2026-12-10T09:00:00+09:00'));
    expect(lines).toEqual([
      { kind: 'exam', text: '기말고사 기간 (12.08~12.14)' },
      { kind: 'vacation-upcoming', text: '12.15(화)부터 동계방학 · 방학 시간표로 바뀝니다' },
    ]);
  });

  it('12.16 실제 발행물 — 방학 시각이 아직 없으면 갱신 지연 경고 + 끝 날짜가 있는 방학 안내', () => {
    expect(dayNoticeLines(state('2026-12-16T09:00:00+09:00'))).toEqual([
      { kind: 'stale-schedule', text: '방학 시간표가 아직 반영되지 않았을 수 있어요 · 학교 공지를 확인하세요' },
      { kind: 'vacation', text: '방학 기간입니다 (12.15~2.26)' },
    ]);
  });

  it('AC-AC3b / AC-AC6: 12.16 — 학기 끝이 지났는데 방학 페이지가 미반영이면 갱신 지연 경고 + 방학 기간 안내', () => {
    const s = state('2026-12-16T09:00:00+09:00', { model: WITHOUT_VACATION });
    expect(staleScheduleNotice(s)).toBe('방학 시간표가 아직 반영되지 않았을 수 있어요 · 학교 공지를 확인하세요');
    expect(vacationNotice(s)?.text).toBe('방학 기간입니다 (12.15~3.01)');
    expect(dayNoticeLines(s)).toEqual([
      { kind: 'stale-schedule', text: '방학 시간표가 아직 반영되지 않았을 수 있어요 · 학교 공지를 확인하세요' },
      { kind: 'vacation', text: '방학 기간입니다 (12.15~3.01)' },
    ]);
  });

  it('AC-AC3c: 12.25 성탄절 — 카드 위 `성탄절 · 운행 여부 확인 필요` 1줄, 목록은 숨기지 않는다', () => {
    const view = timetableView(state('2026-12-25T09:00:00+09:00', { model: WITHOUT_VACATION }), 'out', 'asan-ktx');
    expect(view.noService).toBe(false);
    expect(view.holidayNotice).toBe('성탄절 · 운행 여부 확인 필요');
    expect(view.rows.length).toBeGreaterThan(0);
  });

  it('AC-AC4: 10.09 한글날 — 셔틀 안내문 no-service 가 우선하고 학사일정 문구가 겹치지 않는다', () => {
    const s = state('2026-10-09T09:00:00+09:00');
    const lines = dayNoticeLines(s);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.kind).toBe('no-service');
    const view = timetableView(s, 'out', 'asan-ktx');
    expect(view.noService).toBe(true);
    expect(view.holidayNotice).toBeNull();
  });

  it('AC-AC7: academicEvents 가 없는 v3 데이터도 오류 없이 빈 학사일정으로 동작한다', () => {
    const copy = structuredClone(RAW) as Record<string, unknown>;
    delete copy['academicEvents'];
    const withoutCal = parseTimetable(copy);
    expect(withoutCal.academicEvents).toEqual([]);
    expect(dayNoticeLines(state('2026-12-10T09:00:00+09:00', { model: withoutCal }))).toEqual([]);
    expect(timetableView(state('2026-12-25T09:00:00+09:00', { model: withoutCal }), 'out', 'asan-ktx').holidayNotice).toBeNull();
  });
});

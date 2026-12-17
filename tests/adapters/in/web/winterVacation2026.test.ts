/**
 * 2026 동계방학 시간표(`data/raw/vacation/2026-동계방학.json`) — 학교가 그림으로 올린 표를 옮긴 값이 화면까지 맞게 나오는가.
 * 원본 그림: https://lily.sunmoon.ac.kr/Page2/About/About08_04_03_01_01.aspx (2026-12-17 확인)
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseTimetable } from '../../../../src/adapters/in/web/features/schedule/data/normalize';
import { stopOptions, timetableView, todayBoardView } from '../../../../src/adapters/in/web/features/schedule/store/selectors';
import type { ScheduleState } from '../../../../src/adapters/in/web/features/schedule/store/scheduleStore';

const read = (path: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8')) as Record<string, unknown>;
const MODEL = parseTimetable({
  ...read('tests/fixtures/timetable.json'),
  vacationTimetable: read('data/raw/vacation/2026-동계방학.json'),
});

function state(now: string): ScheduleState {
  return {
    status: 'ready', model: MODEL, errorMessage: null, dataSource: 'network', cacheAgeMs: null, offlineReason: null,
    dayType: 'weekday', routeId: 'asan-ktx', nowMs: Date.parse(`${now}+09:00`),
  };
}
const rows = (now: string, direction: 'in' | 'out', stop: string): string[] =>
  timetableView(state(now), direction, stop).rows.map((row) => `${row.departure}→${String(row.arrival)}${row.token === null ? '' : ` ${row.token}`}`);

const EARLY = '2026-12-17T05:00:00';

describe('2026 동계방학 시간표', () => {
  it('노선은 네 개다', () => {
    expect(stopOptions(state(EARLY)).map((stop) => stop.id)).toEqual(['asan-ktx', 'cheonan-station', 'cheonan-terminal', 'onyang']);
  });

  it('천안아산역', () => {
    expect(rows(EARLY, 'out', 'asan-ktx')).toEqual(['08:05→08:25', '10:30→10:50', '12:20→12:40', '16:25→16:45', '18:30→18:50']);
    expect(rows(EARLY, 'in', 'asan-ktx')).toEqual(['08:25→08:40', '09:00→09:15', '10:50→11:05', '12:40→12:55', '16:45→17:00', '18:50→19:05']);
  });

  it('천안역', () => {
    expect(rows(EARLY, 'out', 'cheonan-station')).toEqual(['07:50→08:20', '12:20→12:50', '16:30→17:00']);
    expect(rows(EARLY, 'in', 'cheonan-station')).toEqual(['08:20→08:45', '12:50→13:15', '17:00→17:25']);
  });

  it('온양온천역', () => {
    expect(rows(EARLY, 'out', 'onyang')).toEqual(['12:25→13:00', '16:30→17:05']);
    expect(rows(EARLY, 'in', 'onyang')).toEqual(['08:10→08:40', '13:00→13:30', '17:05→17:30']);
  });

  it('천안터미널 — 2.5(금)까지는 여덟 편, 세 편에 "2.5까지" 표시', () => {
    for (const now of [EARLY, '2027-02-05T05:00:00']) {
      expect(rows(now, 'out', 'cheonan-terminal')).toEqual([
        '10:30→11:00', '12:00→12:30 2.5까지', '12:25→12:55', '16:30→17:00', '17:30→18:00 2.5까지', '18:30→19:00',
      ]);
      expect(rows(now, 'in', 'cheonan-terminal')).toEqual([
        '08:05→08:35', '08:23→08:53 2.5까지', '11:00→11:30', '12:30→13:00 2.5까지', '12:55→13:25', '17:00→17:30', '18:00→18:30 2.5까지', '19:00→19:30',
      ]);
    }
  });

  it('천안터미널 — 그 뒤 첫 운행일(2.10)부터 세 편이 빠진다', () => {
    expect(rows('2027-02-10T05:00:00', 'out', 'cheonan-terminal')).toEqual(['10:30→11:00', '12:25→12:55', '16:30→17:00', '18:30→19:00']);
    expect(rows('2027-02-10T05:00:00', 'in', 'cheonan-terminal')).toEqual(['08:05→08:35', '11:00→11:30', '12:55→13:25', '17:00→17:30', '19:00→19:30']);
  });

  it('다음 버스에도 같은 기준을 쓴다 — 2.5 는 17:30, 2.10 은 18:30', () => {
    const next = (now: string): string | undefined => todayBoardView(state(now), 'out').next.find((e) => e.routeId === 'cheonan-terminal')?.departure;
    expect(next('2027-02-05T17:00:00')).toBe('17:30');
    expect(next('2027-02-10T17:00:00')).toBe('18:30');
  });
});

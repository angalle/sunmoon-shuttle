/** 학기 전환 때를 알려 주는 판정(`npm run term:due`) — docs/14 §3 */
import { describe, expect, it } from 'vitest';

// @ts-expect-error — 실행 스크립트(.mjs)라 타입 선언이 없다
import { termDue } from '../../scripts/term_due.mjs';

const due = termDue as (timetable: unknown, today: string) => { due: boolean; reason: string };

const DATA = {
  semester: { startsOn: '2026-09-01' },
  vacationTimetable: { start: '2026-12-15', routes: [{}] },
  academicEvents: [
    { kind: 'semester-start', start: '2026-09-01', label: '개강' },
    { kind: 'vacation-start', start: '2026-12-15', label: '동계방학' },
    { kind: 'semester-start', start: '2027-03-02', label: '개강' },
    { kind: 'vacation-start', start: '2027-06-15', label: '하계방학' },
    { kind: 'holiday', start: '2027-01-01', label: '신정' },
  ],
};

describe('term_due — 새 시간표를 넣을 때인지', () => {
  it('전환일 14일 전부터 30일 뒤까지 알린다', () => {
    expect(due(DATA, '2027-02-15').due).toBe(false);
    expect(due(DATA, '2027-02-16')).toMatchObject({ due: true, reason: expect.stringContaining('2027-03-02') });
    expect(due(DATA, '2027-04-01').due).toBe(true);
    expect(due(DATA, '2027-04-02').due).toBe(false);
  });

  it('이미 넣은 학기·방학은 다시 알리지 않는다', () => {
    expect(due(DATA, '2026-12-15').due).toBe(false);
    expect(due({ ...DATA, semester: { startsOn: '2027-03-03' } }, '2027-03-02').due).toBe(false);
  });

  it('개강 15~21일 뒤에는 고친 시간표가 있는지 한 번 더 알린다', () => {
    const loaded = { ...DATA, semester: { startsOn: '2027-03-02' } };
    expect(['2027-03-16', '2027-03-17', '2027-03-23', '2027-03-24'].map((day) => due(loaded, day).due)).toEqual([false, true, true, false]);
  });

  it('방학 기간만 있고 시각이 비어 있으면 알린다', () => {
    expect(due({ ...DATA, vacationTimetable: { start: '2026-12-15', routes: [] } }, '2026-12-15').due).toBe(true);
  });

  it('매주 월요일에만 확인해도 모든 전환일 전에 한 번은 걸린다', () => {
    for (let offset = 0; offset < 7; offset += 1) {
      const days = [0, 1].map((week) => new Date(Date.UTC(2027, 1, 16 + offset + week * 7)).toISOString().slice(0, 10));
      expect(days.some((day) => day < '2027-03-02' && due(DATA, day).due), days.join()).toBe(true);
    }
  });

  it('다음 전환일을 모르면 알리는 쪽으로 실패한다', () => {
    expect(due(null, '2027-01-01').due).toBe(true);
    expect(due(DATA, '2027-08-01').due).toBe(true);
  });
});

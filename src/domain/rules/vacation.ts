/**
 * 방학 시간표 선택 — **날짜만 보고** 학기용/방학용 시간표를 고르는 유일한 곳(`docs/06 §3-2`).
 *
 * - 방학 기간(`startsOn ≤ 날짜 ≤ endsOn`)이고 방학 시각이 있으면 방학 시간표를 쓴다.
 * - 방학 시각이 아직 없으면 학기 시간표를 그대로 쓴다(빈 화면 금지 — 화면이 안내줄로 알린다).
 * - 쉬는 요일·공휴일은 방학 시각이 있든 없든 운행 없음이다(`resolveScheduleDay`).
 */
import type { Schedule, VacationTimetable } from '../entities/Schedule';
import { dayTypeFromWeekday } from './dayType';
import { formatIsoDate, type KstDay } from './kst';
import { resolveDayService, type DayServiceStatus } from './serviceDay';

/** 그 날짜가 방학이면 방학 시간표 정보를, 아니면 null. */
export function vacationOn(schedule: Schedule, day: KstDay): VacationTimetable | null {
  const vacation = schedule.vacation ?? null;
  if (vacation === null) return null;
  const date = formatIsoDate(day);
  return vacation.startsOn <= date && date <= vacation.endsOn ? vacation : null;
}

/** 방학 편별 시각이 하나라도 들어 있는가. */
export function hasVacationTimes(vacation: VacationTimetable): boolean {
  return vacation.routes.some((route) => Object.values(route.byDay).some((trips) => trips.length > 0));
}

/** 그 날짜에 방학 시간표를 써야 하는가(방학 기간 + 시각 있음). */
export function usesVacationTimetable(schedule: Schedule, day: KstDay): boolean {
  const vacation = vacationOn(schedule, day);
  return vacation !== null && hasVacationTimes(vacation);
}

/** 그 날짜에 쓸 시간표 — 방학이면 노선을 방학용으로 바꾼 시간표, 아니면 그대로. */
export function scheduleOn(schedule: Schedule, day: KstDay): Schedule {
  const vacation = vacationOn(schedule, day);
  return vacation !== null && hasVacationTimes(vacation) ? { ...schedule, routes: vacation.routes } : schedule;
}

/**
 * 그 날짜의 운행 여부 — 셔틀 안내문이 먼저고(`resolveDayService`), 안내문이 없는 방학 날짜는
 * 방학 규칙(쉬는 요일·공휴일)을 따른다.
 */
export function resolveScheduleDay(day: KstDay, schedule: Schedule): DayServiceStatus {
  const status = resolveDayService(day, schedule.notices);
  if (!status.serviceOn || status.overrideNotice !== null) return status;
  const vacation = vacationOn(schedule, day);
  if (vacation === null) return status;
  const holiday = vacation.closedDates.find((closed) => closed.start <= status.date && status.date <= closed.end);
  if (holiday !== undefined) return { ...status, serviceOn: false, reason: `${holiday.label} (방학 중 공휴일)` };
  if (vacation.closedDayTypes.includes(dayTypeFromWeekday(day.weekday))) {
    return { ...status, serviceOn: false, reason: '방학 중 주말' };
  }
  return status;
}

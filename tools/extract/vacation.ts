/**
 * 방학 시간표 — `data/raw/vacation/*.json` 을 읽어 발행본의 `vacationTimetable` 로 옮긴다(docs/06 §3-2).
 *
 * 학기 표(`routes`)는 건드리지 않는다. 옛 앱은 이 키를 무시하고, 새 앱은 날짜로 골라 쓴다.
 * 파일이 여러 개면 **시작일이 가장 늦은 것 하나**만 싣는다. 형식이 틀리면 발행을 멈춘다(조용한 손상 금지).
 * 학교가 방학 시간표를 그림으로 올려 자동으로 읽지 못한다 → 사람이 그림을 보고 이 파일에 옮긴다.
 */
import { DAY_TYPES } from '../scraper/types.js';
import type { DayTable, DayType } from '../scraper/types.js';

export interface VacationRoute {
  readonly id: string;
  readonly name: string;
  readonly path?: string;
  /** 운행하는 요일만 적는다(없는 요일 = 그 노선 운행 없음) */
  readonly byDay: Partial<Readonly<Record<DayType, DayTable>>>;
}

export interface VacationTimetableData {
  readonly label: string;
  readonly start: string;
  readonly end: string;
  readonly closedDayTypes: readonly DayType[];
  readonly closedOnHolidays: boolean;
  readonly timetableSource: string;
  /** 사람이 학교 안내를 확인한 날 */
  readonly checkedOn: string;
  /** 편별 시각 — 아직 모르면 빈 배열(앱은 학기 시간표를 계속 보여 준다) */
  readonly routes: readonly VacationRoute[];
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** 시각이 들어가는 열 — 값이 있으면 `HH:MM` 이어야 한다 */
const TIME_KEYS: readonly string[] = ['depCampus', 'depStation', 'depTerminal', 'arrCampus'];
/** 중간 정류장 열(`via…`)은 `경유` 같은 글도 오지만, 시각처럼 생겼으면 `HH:MM` 이어야 한다 */
const TIME_LIKE = /^\d+:\d+$/;

type Json = Readonly<Record<string, unknown>>;

function record(value: unknown, where: string): Json {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where}: 객체가 아닙니다`);
  return value as Json;
}

function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where}: 빈 값입니다`);
  return value;
}

function isoDate(value: unknown, where: string): string {
  const date = text(value, where);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`${where}: 날짜(YYYY-MM-DD)가 아닙니다 — ${date}`);
  }
  return date;
}

function stringList(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) throw new Error(`${where}: 문자열 배열이 아닙니다`);
  return [...(value as string[])];
}

/** 편별 조건 — 방학 표에서는 "며칠까지만 운행"(`lastDate`)만 쓴다. 모양은 학기 표의 `trip.service` 와 같다. */
function tripService(value: unknown, where: string, period: { readonly start: string; readonly end: string }): void {
  const service = record(value, where);
  const allowed = ['excludedDays', 'dayScope', 'vehicleCount', 'label', 'lastDate', 'sourceQuote'];
  for (const key of Object.keys(service)) if (!allowed.includes(key)) throw new Error(`${where}.${key}: 모르는 조건입니다`);
  const lastDate = isoDate(service['lastDate'], `${where}.lastDate`);
  if (lastDate < period.start || lastDate > period.end) throw new Error(`${where}.lastDate: 방학 기간 밖입니다 — ${lastDate}`);
  text(service['sourceQuote'], `${where}.sourceQuote`);
}

function dayTable(value: unknown, where: string, period: { readonly start: string; readonly end: string }): DayTable {
  const table = record(value, where);
  const columns = stringList(table['columns'], `${where}.columns`);
  const keys = stringList(table['keys'], `${where}.keys`);
  if (columns.length !== keys.length) throw new Error(`${where}: columns 와 keys 의 수가 다릅니다`);
  const trips = table['trips'];
  if (!Array.isArray(trips) || trips.length === 0) throw new Error(`${where}.trips: 회차가 없습니다`);
  const seen = new Set<number>();
  for (const [index, raw] of trips.entries()) {
    const at = `${where}.trips[${String(index)}]`;
    const row = record(raw, at);
    const seq = row['seq'];
    if (typeof seq !== 'number' || seen.has(seq)) throw new Error(`${at}.seq: 순번이 없거나 겹칩니다`);
    seen.add(seq);
    for (const [key, cell] of Object.entries(row)) {
      if (key === 'service') {
        tripService(cell, `${at}.service`, period);
        continue;
      }
      if (!keys.includes(key)) throw new Error(`${at}.${key}: keys 에 없는 열입니다`);
      if (typeof cell === 'string' && TIME_LIKE.test(cell) && !TIME.test(cell)) throw new Error(`${at}.${key}: HH:MM 이 아닙니다`);
    }
    for (const key of TIME_KEYS) {
      const cell = row[key] ?? null;
      if (cell !== null && (typeof cell !== 'string' || !TIME.test(cell))) throw new Error(`${at}.${key}: HH:MM 이 아닙니다`);
    }
    if (TIME_KEYS.every((key) => (row[key] ?? null) === null)) throw new Error(`${at}: 시각이 하나도 없습니다`);
  }
  return { columns, keys, trips: trips as DayTable['trips'] };
}

export function parseVacationFile(content: string): VacationTimetableData {
  const root = record(JSON.parse(content) as unknown, '$');
  const start = isoDate(root['start'], 'start');
  const end = isoDate(root['end'], 'end');
  if (end < start) throw new Error('end: 시작일보다 빠릅니다');
  const closedDayTypes = stringList(root['closedDayTypes'], 'closedDayTypes').map((day) => {
    if (!(DAY_TYPES as readonly string[]).includes(day)) throw new Error(`closedDayTypes: 모르는 요일 ${day}`);
    return day as DayType;
  });
  if (typeof root['closedOnHolidays'] !== 'boolean') throw new Error('closedOnHolidays: true/false 가 아닙니다');
  if (!Array.isArray(root['routes'])) throw new Error('routes: 배열이 아닙니다');
  const ids = new Set<string>();
  const routes = root['routes'].map((raw: unknown, index: number): VacationRoute => {
    const where = `routes[${String(index)}]`;
    const route = record(raw, where);
    const id = text(route['id'], `${where}.id`);
    if (ids.has(id)) throw new Error(`${where}.id: 겹치는 노선 ${id}`);
    ids.add(id);
    const days = Object.entries(record(route['byDay'], `${where}.byDay`)).map(([day, table]) => {
      if (!(DAY_TYPES as readonly string[]).includes(day)) throw new Error(`${where}.byDay: 모르는 요일 ${day}`);
      return [day, dayTable(table, `${where}.byDay.${day}`, { start, end })] as const;
    });
    if (days.length === 0) throw new Error(`${where}.byDay: 시간표가 없습니다`);
    return {
      id,
      name: text(route['name'], `${where}.name`),
      ...(typeof route['path'] === 'string' ? { path: route['path'] } : {}),
      byDay: Object.fromEntries(days) as VacationRoute['byDay'],
    };
  });
  return {
    label: text(root['label'], 'label'),
    start,
    end,
    closedDayTypes,
    closedOnHolidays: root['closedOnHolidays'],
    timetableSource: text(root['timetableSource'], 'timetableSource'),
    checkedOn: isoDate(root['checkedOn'], 'checkedOn'),
    routes,
  };
}

/** 여러 방학 파일 중 시작일이 가장 늦은 것(없으면 null). */
export function latestVacation(files: readonly VacationTimetableData[]): VacationTimetableData | null {
  return files.reduce<VacationTimetableData | null>((best, file) => (best === null || file.start > best.start ? file : best), null);
}

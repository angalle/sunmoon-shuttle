import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { latestVacation, parseVacationFile } from '../../tools/extract/vacation';

const BASE = {
  label: '테스트 방학', start: '2026-12-15', end: '2027-02-26', closedDayTypes: ['saturday', 'sunday'],
  closedOnHolidays: true, timetableSource: 'https://example.test/', checkedOn: '2026-12-16', routes: [] as unknown[],
};
const route = (trips: unknown[]): unknown => ({
  id: 'r', name: 'R', byDay: { weekday: { columns: ['순', '출발'], keys: ['seq', 'depCampus'], trips } },
});
const parse = (patch: object): unknown => parseVacationFile(JSON.stringify({ ...BASE, ...patch }));

describe('방학 시간표 파일', () => {
  it('저장소의 파일이 형식에 맞고 발행 데이터와 같다', () => {
    const dir = 'data/raw/vacation';
    const files = readdirSync(dir).filter((file) => file.endsWith('.json'));
    const latest = latestVacation(files.map((file) => parseVacationFile(readFileSync(`${dir}/${file}`, 'utf8'))));
    const published = JSON.parse(readFileSync('data/timetable.json', 'utf8')) as { vacationTimetable?: unknown };
    expect(published.vacationTimetable).toEqual(latest);
  });

  it('맞는 시각은 그대로 옮긴다', () => {
    expect(parse({ routes: [route([{ seq: 1, depCampus: '06:06' }])] })).toMatchObject({ routes: [{ id: 'r' }] });
  });

  it.each([
    ['없는 날짜', { end: '2027-02-30' }],
    ['끝이 시작보다 빠름', { end: '2026-12-01' }],
    ['모르는 요일', { closedDayTypes: ['토'] }],
    ['틀린 시각', { routes: [route([{ seq: 1, depCampus: '25:00' }])] }],
    ['시각 없는 편', { routes: [route([{ seq: 1, depCampus: null }])] }],
    ['틀린 중간 정류장 시각', { routes: [{ id: 'r', name: 'R', byDay: { weekday: { columns: ['순', '출발', '경유'], keys: ['seq', 'depCampus', 'viaA'], trips: [{ seq: 1, depCampus: '06:06', viaA: '8:00' }] } } }] }],
    ['방학 기간 밖의 마지막 운행일', { routes: [route([{ seq: 1, depCampus: '06:06', service: { lastDate: '2027-03-05', sourceQuote: 'x' } }])] }],
    ['날짜 없는 편별 조건', { routes: [route([{ seq: 1, depCampus: '06:06', service: { sourceQuote: 'x' } }])] }],
    ['모르는 편별 조건', { routes: [route([{ seq: 1, depCampus: '06:06', service: { lastDate: '2027-02-05', sourceQuote: 'x', until: 1 } }])] }],
    ['겹친 순번', { routes: [route([{ seq: 1, depCampus: '06:06' }, { seq: 1, depCampus: '07:07' }])] }],
    ['겹친 노선', { routes: [route([{ seq: 1, depCampus: '06:06' }]), route([{ seq: 1, depCampus: '06:06' }])] }],
    ['빈 시간표', { routes: [route([])] }],
  ])('%s 이면 거부한다', (_name, patch) => {
    expect(() => parse(patch)).toThrow();
  });

  it('파일이 여럿이면 가장 최근 방학을 쓴다', () => {
    const winter = parseVacationFile(JSON.stringify(BASE));
    const summer = parseVacationFile(JSON.stringify({ ...BASE, start: '2027-06-16', end: '2027-08-31' }));
    expect(latestVacation([summer, winter])).toBe(summer);
    expect(latestVacation([])).toBeNull();
  });
});

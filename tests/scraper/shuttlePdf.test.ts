/**
 * 학교 PDF 시간표 읽기(docs/14 §3).
 *
 * `tests/fixtures/pdf` 는 학교 PDF 의 표를 `scripts/pdf_tables.py` 로 뽑은 것이다(개인 전화번호만 가렸다).
 * 기대값은 **따로 만든 자료**다: 학기는 학교 웹페이지(`fixtures/raw/*.html`), 겨울방학은 사람이 옮겨 적은 파일.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { parseVacationFile } from '../../tools/extract/vacation';
import { parseSnapshot } from '../../tools/scraper/parse';
import { buildVacation, findAttachments, findPosts, noticeConflicts, planSemester, sameVacation } from '../../tools/scraper/pdfSource';
import { findRoute, parseSnapshotFileName } from '../../tools/scraper/routeMeta';
import { parsePdfPeriod, parseShuttlePdf } from '../../tools/scraper/shuttlePdf';
import type { PdfTable } from '../../tools/scraper/shuttlePdf';
import { renderSnapshot } from '../../tools/scraper/snapshotHtml';
import type { Snapshot } from '../../tools/scraper/types';

const RAW = 'tests/fixtures/raw';
const tablesOf = (name: string): PdfTable[] => JSON.parse(readFileSync(`tests/fixtures/pdf/${name}.json`, 'utf8')) as PdfTable[];
/** 표의 글자를 바꾼 사본 */
const edited = (name: string, edit: (text: string) => string): PdfTable[] => JSON.parse(edit(JSON.stringify(tablesOf(name)))) as PdfTable[];

const saved = readdirSync(RAW).filter((file) => file.endsWith('.html')).map((file) => ({ file, html: readFileSync(`${RAW}/${file}`, 'utf8') }));
const parsePage = ({ file, html }: { file: string; html: string }): Snapshot => {
  const { routeId, dayType } = parseSnapshotFileName(file);
  return parseSnapshot(html, findRoute(routeId), dayType);
};

describe('학기 PDF', () => {
  const pdfs = [parseShuttlePdf(tablesOf('2026-2학기-평일')), parseShuttlePdf(tablesOf('2026-2학기-휴일'))];

  it('모든 편의 모든 칸이 학교 웹페이지와 같다', () => {
    const blocks = pdfs.flatMap((pdf) => pdf.blocks);
    let trips = 0;
    for (const page of saved.map(parsePage).filter((snapshot) => snapshot.status === 'active')) {
      const block = blocks.find((candidate) => candidate.routeId === page.routeId && candidate.dayType === page.dayType);
      expect(block?.trips, `${page.routeId}/${page.dayType}`).toEqual(page.trips);
      trips += page.trips.length;
    }
    expect(trips).toBe(148);
    expect(planSemester(saved, pdfs, '2026-08-19', 'x')).toBeNull();
  });

  it('새 학기가 오면 파일 이름·시각·기간·쉬는 날이 모두 바뀌고 나머지는 이어진다', () => {
    const next = (name: string): PdfTable[] =>
      edited(name, (text) =>
        text.replaceAll('2026-2학기', '2027-1학기').replace('2026. 9. 1.(화) ~ 12. 14.(월)', '2027. 3. 2.(화) ~ 6. 14.(월)')
          .replace('2026. 9. 5.(토) ~ 12. 13.(일)', '2027. 3. 6.(토) ~ 6. 13.(일)').replace('"8:05","8:25","8:40"', '"8:06","8:26","8:41"')
          .replaceAll('*한글날[10. 9.(금)]', '*어린이날[5. 5.(수)]'));
    const files = planSemester(saved, [parseShuttlePdf(next('2026-2학기-평일')), parseShuttlePdf(next('2026-2학기-휴일'))], '2027-02-17', '평일.pdf');
    expect(files?.size).toBe(11);
    const pages = [...(files ?? [])].map(([file, html]) => ({ file, page: parsePage({ file, html }) }));
    expect(pages.every(({ file }) => file.startsWith('2027-1학기-'))).toBe(true);
    const asan = pages.find(({ file }) => file === '2027-1학기-asan-ktx-평일.html')?.page;
    expect(asan).toMatchObject({ period: { startsOn: '2027-03-02', endsOn: '2027-06-14' }, sourceUpdatedAt: '2027-02-17' });
    expect(asan?.trips[0]).toMatchObject({ depCampus: '08:06', depStation: '08:26', arrCampus: '08:41', note: '0:15' });
    expect(asan?.notices).toContainEqual(expect.objectContaining({ kind: 'no-service', date: '2027-05-05' }));
    const before = saved.map(parsePage).find((page) => page.routeId === 'asan-ktx' && page.dayType === 'weekday');
    expect([asan?.busRefs, asan?.contacts, asan?.path]).toEqual([before?.busRefs, before?.contacts, before?.path]);
  });

  it('평일·휴일 PDF 가 같은 날을 다르게 적으면 알린다', () => {
    expect(noticeConflicts(pdfs)).toEqual([]);
    const other = parseShuttlePdf(edited('2026-2학기-휴일', (text) => text.replace('일요일 시간표로 운행', '토요일 시간표로 운행')));
    expect(noticeConflicts([...pdfs.slice(0, 1), other])).toEqual([expect.stringContaining('↔ *개천절대체휴일[10. 5.(월)]: 토요일 시간표로 운행')]);
  });

  it('휴일 PDF 가 아직 없으면 반쪽만 저장하지 않고 멈춘다', () => {
    expect(() => planSemester(saved, pdfs.slice(0, 1), '2026-08-19', 'x')).toThrow(/[토일]요일 시간표가 없습니다/);
  });
});

describe('방학 PDF', () => {
  it('겨울방학: 사람이 옮겨 적은 파일과 같고, 배치가 읽을 수 있다', () => {
    const built = buildVacation(parseShuttlePdf(tablesOf('2026-동계방학')), 'https://example.test/post', '2026-12-29');
    expect(sameVacation(built, JSON.parse(readFileSync('tests/fixtures/pdf/2026-동계방학-사람이옮긴것.json', 'utf8')) as Record<string, unknown>)).toBe(true);
    expect(parseVacationFile(JSON.stringify(built))).toMatchObject({ label: '2026 동계방학', start: '2026-12-15', end: '2027-02-26', closedOnHolidays: true });
  });

  it('여름방학: 마지막 운행일은 날짜로 바꾸고, 뜻을 모르는 비고는 원문을 남긴다', () => {
    const { routes } = parseVacationFile(JSON.stringify(buildVacation(parseShuttlePdf(tablesOf('2026-하계방학')), 'https://example.test/post', '2026-12-29')));
    const trips = (id: string): readonly unknown[] => routes.find((route) => route.id === id)?.byDay.weekday?.trips ?? [];
    expect(routes.map((route) => route.byDay.weekday?.trips.length)).toEqual([6, 3, 8, 3]);
    expect(trips('cheonan-terminal')[1]).toMatchObject({ depCampus: '07:50', service: { lastDate: '2026-08-07', sourceQuote: '8/7까지만 운행' } });
    expect(trips('asan-ktx')[3]).toMatchObject({ depCampus: '13:20', note: '탕정역경유' });
  });
});

describe('지난 학기 PDF 에서 본 표기', () => {
  const holiday = (edit: (text: string) => string) => parseShuttlePdf(edited('2026-2학기-휴일', edit));

  it('토요일/공휴일 제목, 쌍점 오타, 신규추가 비고를 읽는다', () => {
    const { blocks } = holiday((text) => text.replace('"토요일 시간표"', '"토요일/공휴일 시간표"').replace('"8:20"', '"8;20"'));
    expect(blocks[0]).toMatchObject({ routeId: 'asan-ktx', dayType: 'saturday', trips: [{ depStation: '08:20' }, {}, {}, {}] });
    const weekday = parseShuttlePdf(edited('2026-2학기-평일', (text) => text.replace('"금(X)"', String.raw`"신규추가\n금(X)"`)));
    expect(weekday.blocks[0]?.trips[1]?.['note']).toBe('금(X)');
  });

  it('여러 줄로 나눠 적은 연휴도 쉬는 날에서 빠지지 않는다', () => {
    const { datedNotices } = holiday((text) => text.replace('*추석연휴[9.24(목)~9.26(토)]: 셔틀버스 운행 없음', String.raw`*추석연휴\n- [10.5(일)~8(수)]: 셔틀버스 운행 없음\n- [10.9(목)]: 토요일 시간표로 운행`));
    expect(datedNotices.slice(0, 2)).toEqual(['*추석연휴[10.5(일)~10.8(수)]: 셔틀버스 운행 없음', '*추석연휴[10.9(목)]: 토요일 시간표로 운행']);
    expect(() => holiday((text) => text.replace('*한글날[10. 9.(금)]:', '한글날 [10. 9.(금)]'))).toThrow('날짜 안내문을 해석하지 못했습니다');
  });
});

describe('PDF 모양이 바뀌면 추측하지 않고 멈춘다', () => {
  const winter = (edit: (text: string) => string) => () => parseShuttlePdf(edited('2026-동계방학', edit));
  it.each([
    ['모르는 머리글', (text: string) => text.replace('"용암마을"', '"새 정류장"'), '모르는 머리글'],
    ['시각 칸의 글자', (text: string) => text.replace('"10:50"', '"10시 50분"'), '시각이 아닙니다'],
    ['합쳐진 시각 칸', (text: string) => text.replace('"10:50"', 'null'), '합쳐져 있어'],
    ['건너뛴 순번', (text: string) => text.replace('["3",', '["4",'), '순번이 이어지지'],
    ['표 밖의 시각', (text: string) => text.replace('"유의사항 안내"', '"21:30"'), '읽지 못한 시각'],
  ])('%s', (_name, edit, message) => {
    expect(winter(edit)).toThrow(message);
  });
});

it('운행기간의 끝에 연도가 없고 해를 넘기면 다음 해로 읽는다', () => {
  expect(parsePdfPeriod('운행기간 : 2027. 12.15(수) ~ 2. 26(토)')).toMatchObject({ start: '2027-12-15', end: '2028-02-26' });
});

it('저장한 HTML 을 다시 읽으면 같은 값이 나온다', () => {
  for (const page of saved.map(parsePage).filter((snapshot) => snapshot.status === 'active')) {
    const again = parseSnapshot(renderSnapshot(page, 'x'), findRoute(page.routeId), page.dayType);
    const sorted = (snapshot: Snapshot) => ({ ...snapshot, notices: [...snapshot.notices].sort((a, b) => a.raw.localeCompare(b.raw)) });
    expect(sorted(again)).toEqual(sorted(page));
  }
});

it('공지 목록에서 시간표 글만 최근 순으로 고르고, 글에서 PDF 를 찾는다', () => {
  const row = (no: number, title: string, date: string): string =>
    `<tr><td>1</td><td class='alignL'><a href='/Page2/Story/Notice_view.aspx?no=${String(no)}&cp=1'>${title}</a></td>\n <td>학생지원팀</td>\n <td>${date}</td></tr>`;
  const html = [
    row(50242, '◆◆[셔틀버스] 2026-2학기 셔틀버스 시간표 안내', '2026-08-19'),
    row(50563, '[셔틀버스] 10월 공휴일 셔틀버스 운행 안내', '2026-10-01'),
    row(51066, '[셔틀버스] 2026-동계방학 셔틀버스 시간표 안내', '2026-12-03'),
  ].join('');
  expect(findPosts(html).map(({ no, kind }) => [no, kind])).toEqual([['51066', 'vacation'], ['50242', 'semester']]);
  expect(findAttachments('<a href="/crossviewer/index.html?fileId=32467"><img src="x.gif"> 1.셔틀버스 탑승장소 안내.pdf (1KB)</a><a href="/crossviewer/index.html?fileId=32497"><img src="x.gif"> 5. 700번 시내버스 시간표-탕정역.pdf (1KB)</a><a href="/crossviewer/index.html?fileId=38306" target="_blank"><img src="/images/fileico/icpdf.gif"> 2026-동계 방학중 셔틀시간표.pdf (82.73KB)</a>'))
    .toEqual([{ fileId: '38306', name: '2026-동계 방학중 셔틀시간표.pdf' }]);
});

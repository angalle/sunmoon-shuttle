import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { pageTargets, planUpdate } from '../../tools/scraper/fetchPages.js';
import type { Page } from '../../tools/scraper/fetchPages.js';
import { parseSnapshotFileName } from '../../tools/scraper/routeMeta.js';

const RAW_DIR = join(process.cwd(), 'tests', 'fixtures', 'raw');
const FILES = readdirSync(RAW_DIR).filter((file) => file.endsWith('.html'));
const SAVED = FILES.map((file): Page => {
  const { routeId, dayType } = parseSnapshotFileName(file);
  return { routeId, dayType, html: readFileSync(join(RAW_DIR, file), 'utf8') };
});

const edit = (change: (html: string, page: Page) => string): Page[] =>
  SAVED.map((page) => ({ ...page, html: change(page.html, page) }));

const nextTerm = (html: string): string =>
  html
    .replaceAll('2026-2학기', '2027-1학기')
    .replace(/2026\.9\.1\.?\(화\)~2026\.12\.14\.?\(월\)/g, '2027.3.2(화)~2027.6.14(월)')
    .replaceAll('2026.9.5.(토) ~ 12.13.(일)', '2027.3.6.(토) ~ 6.13.(일)');

describe('시간표 페이지 자동 수집', () => {
  it('저장된 파일과 같은 노선·요일만 받는다', () => {
    const key = (page: { routeId: string; dayType: string }): string => `${page.routeId}|${page.dayType}`;
    expect(pageTargets().map(key).sort()).toEqual(SAVED.map(key).sort());
  });

  it('페이지 토큰만 달라졌으면 저장하지 않는다', () => {
    const fetched = edit((html) => html.replace(/id="__VIEWSTATE" value="[^"]*"/, 'id="__VIEWSTATE" value="X"'));
    expect(fetched[0]?.html).not.toBe(SAVED[0]?.html);
    expect(planUpdate(SAVED, fetched)).toBeNull();
  });

  it('시각이 하나라도 바뀌면 같은 이름으로 저장한다', () => {
    const files = planUpdate(SAVED, edit((html) => html.replace('21:15', '21:10')));
    expect([...(files?.keys() ?? [])].sort()).toEqual([...FILES].sort());
  });

  it('새 학기면 파일 이름의 학기가 바뀐다', () => {
    const files = planUpdate(SAVED, edit(nextTerm));
    expect([...(files?.keys() ?? [])].sort()).toEqual(FILES.map((file) => file.replace('2026-2학기', '2027-1학기')).sort());
  });

  it('일부 페이지만 새 학기면 저장하지 않고 멈춘다', () => {
    const fetched = edit((html, page) => (page.routeId === 'asan-ktx' ? nextTerm(html) : html));
    expect(() => planUpdate(SAVED, fetched)).toThrow('페이지마다 다릅니다');
  });

  it('시간표가 사라진 페이지면 멈춘다', () => {
    const fetched = edit((html, page) => (page.routeId === 'onyang' ? '<html>점검 중</html>' : html));
    expect(() => planUpdate(SAVED, fetched)).toThrow();
  });
});

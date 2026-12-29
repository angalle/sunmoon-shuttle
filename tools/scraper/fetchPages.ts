/**
 * 학교 시간표 페이지 → `data/raw/*.html` 갱신. 평소에는 PDF 를 쓴다(`pdfSource.ts`). PDF 가 없거나 못 읽을 때의 예비다(docs/14 §3).
 *
 *   npm run fetch:timetable
 *
 * - 노선 페이지(`routeMeta.ROUTES`)만 2초 간격으로 한 번씩 받는다.
 * - 전부 받아서 파싱·조립까지 성공해야 파일을 바꾼다(일부만 새 학기인 상태를 저장하지 않는다).
 * - 화면에 쓰는 내용이 같으면 아무 파일도 바꾸지 않는다(원본 HTML 은 요청마다 토큰이 달라진다).
 */

import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assembleTimetable } from './assemble.js';
import { parseSnapshot } from './parse.js';
import { ROUTES, findRoute, parseSnapshotFileName } from './routeMeta.js';
import { ScrapeError } from './types.js';
import type { DayType, Timetable } from './types.js';

const RAW_DIR = 'data/raw';
const REQUEST_GAP_MS = 2000;
const RETRY_GAP_MS = 20_000;
const MAX_ATTEMPTS = 3;

const DAY_FILE_TOKEN: Readonly<Record<DayType, string>> = { weekday: '평일', saturday: '토요일', sunday: '일요일' };

export interface Page {
  readonly routeId: string;
  readonly dayType: DayType;
  readonly html: string;
}

export interface PageTarget {
  readonly routeId: string;
  readonly dayType: DayType;
  readonly url: string;
}

/** 받을 페이지 목록. 운행 중단 노선은 요일 구분 없이 안내 페이지 1개다. */
export function pageTargets(): PageTarget[] {
  return ROUTES.flatMap((route): PageTarget[] =>
    route.days.length === 0
      ? [{ routeId: route.id, dayType: 'weekday', url: route.url }]
      : route.days.map((day) => ({ routeId: route.id, dayType: day.dayType, url: day.url })),
  );
}

function assemble(pages: readonly Page[]): Timetable {
  const snapshots = pages.map((page) => parseSnapshot(page.html, findRoute(page.routeId), page.dayType));
  return assembleTimetable(snapshots, { fetchedAt: '' });
}

/** 저장할 파일(이름 → 내용). 내용이 그대로면 null. 새 페이지가 잘못됐으면 `ScrapeError` 를 던진다. */
export function planUpdate(saved: readonly Page[], fetched: readonly Page[]): ReadonlyMap<string, string> | null {
  const next = assemble(fetched);
  if (saved.length > 0 && JSON.stringify(assemble(saved)) === JSON.stringify(next)) return null;
  return new Map(
    fetched.map((page) => [`${next.semester.label}-${page.routeId}-${DAY_FILE_TOKEN[page.dayType]}.html`, page.html]),
  );
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 학교 파일 1개를 받는다(실패하면 20초 간격으로 3번까지). */
export async function downloadBytes(url: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new ScrapeError(`HTTP ${String(response.status)}`);
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      if (attempt === MAX_ATTEMPTS) {
        throw new ScrapeError(`받지 못했습니다: ${url} — ${error instanceof Error ? error.message : String(error)}`);
      }
      await sleep(RETRY_GAP_MS);
    }
  }
}

const download = async (url: string): Promise<string> => new TextDecoder().decode(await downloadBytes(url));

/** 노선 페이지를 받아 바뀐 파일만 저장하고, 결과를 한 줄로 돌려준다. */
export async function updateTimetablePages(): Promise<string> {
  const savedFiles = readdirSync(RAW_DIR).filter((file) => file.endsWith('.html'));
  const saved = savedFiles.map((file): Page => {
    const { routeId, dayType } = parseSnapshotFileName(file);
    return { routeId, dayType, html: readFileSync(join(RAW_DIR, file), 'utf8') };
  });

  const fetched: Page[] = [];
  for (const { routeId, dayType, url } of pageTargets()) {
    if (fetched.length > 0) await sleep(REQUEST_GAP_MS);
    fetched.push({ routeId, dayType, html: await download(url) });
  }

  const files = planUpdate(saved, fetched);
  if (files === null) {
    return `변경 없음 (${String(fetched.length)}개 페이지 확인)`;
  }
  // 새 학기면 파일 이름이 바뀐다. 지난 학기 파일이 남으면 같은 노선이 두 번 들어가므로 지운다(기록은 git 에 남는다).
  for (const file of savedFiles) if (!files.has(file)) rmSync(join(RAW_DIR, file));
  for (const [file, html] of files) writeFileSync(join(RAW_DIR, file), html);
  return `바뀜: ${[...files.keys()].join(', ')}`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  updateTimetablePages().then((result) => console.log(`학기 시간표 ${result}`)).catch((error: unknown) => {
    console.error(`[fetch:timetable] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}

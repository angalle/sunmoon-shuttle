/**
 * 학교 공지사항의 셔틀 시간표 PDF → `data/raw` (학기가 바뀔 때 `npm run term:check` 가 부른다 · docs/14 §3).
 *
 * 1) 공지사항에서 "셔틀버스 시간표"를 한 번 검색해 가장 최근의 학기 글과 방학 글을 고른다.
 * 2) 글에 붙은 PDF 를 받아 표를 읽는다(`shuttlePdf.ts`).
 * 3) 지금 저장된 것과 시각·기간·운행 없는 날이 다를 때만 파일을 바꾼다.
 *    학기 = `data/raw/<학기>-<노선>-<요일>.html`, 방학 = `data/raw/vacation/<방학>.json`
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { downloadBytes } from './fetchPages.js';
import { parsePeriod, parseSnapshot } from './parse.js';
import { ROUTES, findDay, findRoute, parseSnapshotFileName } from './routeMeta.js';
import { parseShuttlePdf } from './shuttlePdf.js';
import type { PdfBlock, PdfTable, PdfTimetable } from './shuttlePdf.js';
import { renderSnapshot } from './snapshotHtml.js';
import { DAY_LABEL_KO, ScrapeError } from './types.js';
import type { Notice, Snapshot, TripRow } from './types.js';

const ORIGIN = 'https://lily.sunmoon.ac.kr';
const BOARD_URL = `${ORIGIN}/Page2/Story/Notice.aspx`;
const SEARCH_WORD = '셔틀버스 시간표';
const REQUEST_GAP_MS = 2000;
const RAW_DIR = 'data/raw';
const VACATION_DIR = join(RAW_DIR, 'vacation');
/** 받은 PDF 를 두는 곳(커밋하지 않는다). 눈으로 대조할 때 연다. */
const PDF_DIR = join(RAW_DIR, '_pdf');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ─────────────────────────── 공지사항 ───────────────────────────

export interface Post {
  readonly no: string;
  readonly title: string;
  readonly postedOn: string;
  readonly kind: 'semester' | 'vacation';
}

export interface Attachment {
  readonly fileId: string;
  readonly name: string;
}

export const postUrl = (no: string): string => `${ORIGIN}/Page2/Story/Notice_view.aspx?no=${no}`;
const pdfUrl = (fileId: string): string => `${ORIGIN}/crossviewer/BDocumentStream.ashx?fileId=${fileId}`;

/** 검색 결과에서 시간표 글만 고른다(최근 글이 앞). 임시 운행·공휴일 안내 글은 제목 모양이 달라 빠진다. */
export function findPosts(html: string): Post[] {
  const rows = html.matchAll(/Notice_view\.aspx\?no=(\d+)[^>]*>([\s\S]*?)<\/a>\s*<\/td>\s*<td>[^<]*<\/td>\s*<td>\s*(\d{4}-\d{2}-\d{2})\s*<\/td>/g);
  return [...rows]
    .flatMap(([, no = '', rawTitle = '', postedOn = '']): Post[] => {
      const title = rawTitle.replace(/<[^>]*>/g, '').replace(/\s+/gu, ' ').trim();
      const term = /\d{4}\s*(?:-|학년도)\s*(\d학기|[동하]계\s*방학)\s*셔틀버스\s*시간표/u.exec(title)?.[1];
      return term === undefined ? [] : [{ no, title, postedOn, kind: term.endsWith('학기') ? 'semester' : 'vacation' }];
    })
    .sort((a, b) => b.postedOn.localeCompare(a.postedOn));
}

/** 글에 붙은 셔틀 시간표 PDF. 승차장 안내와 시내버스 시간표가 같이 붙기도 해서 이름으로 고른다. */
export function findAttachments(html: string): Attachment[] {
  return [...html.matchAll(/fileId=(\d+)["'][^>]*>\s*(?:<img[^>]*>)?\s*([^<]*?\.pdf)/gi)].map(([, fileId = '', name = '']) => ({ fileId, name: name.trim() }))
    .filter(({ name }) => /시간표/u.test(name) && /\d학기|[동하]계/u.test(name));
}

/** 게시판 검색 1회. 검색은 화면의 양식을 그대로 보내는 방식이라 첫 화면의 세션 쿠키와 숨은 값이 필요하다. */
async function searchPosts(): Promise<Post[]> {
  const first = await fetch(BOARD_URL, { signal: AbortSignal.timeout(60_000) });
  const form = new URLSearchParams();
  for (const [input] of (await first.text()).matchAll(/<input\b[^>]*type="hidden"[^>]*>/g)) {
    const name = /\bname="([^"]*)"/.exec(input)?.[1];
    if (name !== undefined) form.set(name, /\bvalue="([^"]*)"/.exec(input)?.[1] ?? '');
  }
  const board = 'ctl00$ContentPlaceHolder_Main$BoardList$';
  form.set('__EVENTTARGET', `${board}btnSearch`);
  form.set('__EVENTARGUMENT', '');
  form.set(`${board}txtSearch`, SEARCH_WORD);
  await sleep(REQUEST_GAP_MS);
  const result = await fetch(BOARD_URL, {
    method: 'POST',
    body: form,
    headers: { cookie: first.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ') },
    signal: AbortSignal.timeout(60_000),
  });
  const posts = findPosts(await result.text());
  if (posts.length === 0) throw new ScrapeError(`공지사항에서 시간표 글을 찾지 못했습니다 — "${SEARCH_WORD}" 로 직접 검색해 보세요: ${BOARD_URL}`);
  return posts;
}

function readTables(paths: readonly string[]): PdfTable[][] {
  const output = execFileSync('uvx', ['--quiet', '--with', 'pdfplumber==0.11.7', 'python', '-I', 'scripts/pdf_tables.py', ...paths], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(output) as PdfTable[][];
}

async function downloadPost(post: Post): Promise<{ readonly pdfs: readonly PdfTimetable[]; readonly origin: string }> {
  await sleep(REQUEST_GAP_MS);
  const files = findAttachments(new TextDecoder().decode(await downloadBytes(postUrl(post.no))));
  if (files.length === 0) throw new ScrapeError(`글에 시간표 PDF 가 없습니다 — ${post.title} ${postUrl(post.no)}`);
  mkdirSync(PDF_DIR, { recursive: true });
  const paths: string[] = [];
  for (const file of files) {
    await sleep(REQUEST_GAP_MS);
    const path = join(PDF_DIR, `${file.fileId}.pdf`);
    writeFileSync(path, await downloadBytes(pdfUrl(file.fileId)));
    paths.push(path);
  }
  return {
    pdfs: readTables(paths).map(parseShuttlePdf),
    origin: `${files.map((file) => `${file.name} (fileId ${file.fileId})`).join(', ')} · 공지 ${post.no} · ${post.postedOn}`,
  };
}

// ─────────────────────────── 학기 ───────────────────────────

const samePath = (a: string, b: string): boolean => {
  const key = (path: string): string => path.replace(/\([^)]*\)|["'\s]/gu, '');
  return key(a) === key(b);
};

/** 저장된 페이지의 값에 PDF 의 시각·기간·안내문을 얹는다. 안내문의 날짜는 저장할 HTML 을 `parseSnapshot` 이 다시 읽을 때 해석한다. */
function withPdf(previous: Snapshot, block: PdfBlock, pdf: PdfTimetable, notices: readonly string[], postedOn: string): Snapshot {
  const semester = `${pdf.label} 셔틀버스`;
  const period = parsePeriod(block.dayType === 'weekday' ? `${semester} 시간표(${pdf.periodText})` : `${semester} 휴일 운행기간 : ${pdf.periodText}`);
  const meta = findDay(findRoute(previous.routeId), previous.dayType);
  const trips = block.trips.map((trip): TripRow => {
    const extra = Object.keys(trip).filter((key) => !previous.keys.includes(key) && trip[key] !== null);
    const missing = previous.keys.filter((key) => key !== 'note' && !(key in trip));
    if (extra.length > 0 || missing.length > 0) {
      throw new ScrapeError(`${block.routeId}/${block.dayType}: 열이 달라졌습니다 — 새 열 [${extra.join(', ')}], 없어진 열 [${missing.join(', ')}]`);
    }
    return Object.fromEntries(previous.keys.map((key) => [key, trip[key] ?? null]));
  });
  return {
    ...previous,
    columns: meta?.columns.map((column) => column.label) ?? previous.columns,
    trips,
    path: block.path === null || (previous.path !== null && samePath(previous.path, block.path)) ? previous.path : block.path,
    period,
    notices: notices.map((raw): Notice => ({ kind: 'notice', text: raw, raw })),
    sourceUpdatedAt: postedOn,
  };
}

/** 앱에 영향을 주는 값만 뽑는다. 문구 표현만 다르면 바뀐 것으로 보지 않는다. */
function serviceKey(snapshots: readonly Snapshot[]): string {
  const pages = snapshots
    .filter((snapshot) => snapshot.status === 'active')
    .map((snapshot) => [snapshot.routeId, snapshot.dayType, snapshot.period?.startsOn, snapshot.period?.endsOn, snapshot.trips.map((trip) => snapshot.keys.map((key) => trip[key]))])
    .sort((a, b) => String(a).localeCompare(String(b)));
  const closed = snapshots.flatMap((snapshot) => snapshot.notices.flatMap((notice) => (notice.date === undefined ? [] : [`${notice.date}~${notice.endDate ?? ''} ${notice.kind}`])));
  return JSON.stringify([pages, [...new Set(closed)].sort()]);
}

const splitNotice = (raw: string): { readonly date: string; readonly message: string } => {
  const [, date = raw, message = ''] = /(\[[^\]]*\])\s*[:：](.*)$/u.exec(raw) ?? [];
  return { date: date.replace(/\s/gu, ''), message: message.replace(/\s/gu, '') };
};

/** 평일·휴일 PDF 가 같은 날을 다르게 적은 것(2025-2학기 추석에 있었다). 앞의 것(평일)을 쓰므로 사람에게 알린다. */
export function noticeConflicts(pdfs: readonly PdfTimetable[]): string[] {
  const first = new Map<string, string>();
  return pdfs.flatMap((pdf) => pdf.datedNotices).flatMap((raw) => {
    const { date, message } = splitNotice(raw);
    const seen = first.get(date);
    if (seen === undefined) first.set(date, raw);
    return seen === undefined || splitNotice(seen).message === message ? [] : [`${seen} ↔ ${raw}`];
  });
}

export interface SavedPage {
  readonly file: string;
  readonly html: string;
}

/**
 * 학기 PDF → 저장할 페이지(파일 이름 → 내용). 달라진 것이 없으면 null.
 * PDF 에 없는 값(시내버스 참고 · 담당 부서 · 운행 중단 안내)은 저장된 페이지의 것을 이어 쓴다.
 */
export function planSemester(saved: readonly SavedPage[], pdfs: readonly PdfTimetable[], postedOn: string, origin: string): ReadonlyMap<string, string> | null {
  const label = pdfs[0]?.label ?? '';
  if (pdfs.some((pdf) => pdf.kind !== 'semester' || pdf.label !== label)) throw new ScrapeError(`서로 다른 학기의 PDF 가 섞여 있습니다 — ${pdfs.map((pdf) => pdf.title).join(' / ')}`);

  const blocks = new Map(pdfs.flatMap((pdf) => pdf.blocks.map((block) => [`${block.routeId}|${block.dayType}`, { pdf, block }] as const)));
  if (blocks.size !== pdfs.reduce((sum, pdf) => sum + pdf.blocks.length, 0)) throw new ScrapeError('같은 노선·요일의 표가 두 번 나옵니다');

  // 같은 날의 안내가 평일·휴일 PDF 에 표현만 다르게 두 번 나온다 → 날짜가 같으면 먼저 나온 것 하나만 쓴다
  const dated = new Map(pdfs.flatMap((pdf) => pdf.datedNotices).reverse().map((raw) => [splitNotice(raw).date, raw] as const));
  const datedNotices = [...dated.values()].reverse();
  const general = pdfs.flatMap((pdf) => pdf.generalNotices);

  const before: Snapshot[] = [];
  const after: Snapshot[] = [];
  const files = new Map<string, string>();
  for (const page of saved) {
    const { routeId, dayType } = parseSnapshotFileName(page.file);
    const meta = findRoute(routeId);
    const previous = parseSnapshot(page.html, meta, dayType);
    const name = `${label}-${routeId}-${DAY_LABEL_KO[dayType]}.html`;
    before.push(previous);
    if (previous.status === 'suspended') {
      files.set(name, page.html);
      continue;
    }
    const found = blocks.get(`${routeId}|${dayType}`);
    if (found === undefined) throw new ScrapeError(`PDF 에 ${meta.name} ${DAY_LABEL_KO[dayType]} 시간표가 없습니다 — 학교가 평일·휴일 PDF 를 다 올렸는지 확인하세요`);
    blocks.delete(`${routeId}|${dayType}`);
    const undated = general.length > 0 ? general : previous.notices.filter((notice) => notice.raw.startsWith('-')).map((notice) => notice.raw);
    const hall = previous.notices.filter((notice) => !/^[-*]/u.test(notice.raw)).map((notice) => notice.raw);
    const html = renderSnapshot(withPdf(previous, found.block, found.pdf, [...datedNotices, ...undated, ...hall], postedOn), origin);
    after.push(parseSnapshot(html, meta, dayType));
    files.set(name, html);
  }
  if (blocks.size > 0) throw new ScrapeError(`앱에 없는 노선·요일이 PDF 에 있습니다 — ${[...blocks.keys()].join(', ')}`);

  const startOf = (snapshots: readonly Snapshot[]): string => snapshots.find((snapshot) => snapshot.period?.kind === 'semester')?.period?.startsOn ?? '';
  if (startOf(after) < startOf(before) || serviceKey(before) === serviceKey(after)) return null;
  return files;
}

// ─────────────────────────── 방학 ───────────────────────────

const oneYearLater = (iso: string): string => `${String(Number(iso.slice(0, 4)) + 1)}${iso.slice(4)}`;

/** 방학 표의 비고. `2/5까지만 운행` 은 날짜 조건으로 바꾸고, 소요시간(`0:25`)은 버리고, 나머지는 원문을 남긴다. */
function vacationTrip(trip: TripRow, pdf: PdfTimetable): Record<string, unknown> {
  const { note, ...rest } = trip;
  if (typeof note !== 'string' || /^\d+:\d{2}$/.test(note)) return rest;
  const until = /^(\d{1,2})\/(\d{1,2})까지만\s*운행$/u.exec(note);
  if (until === null) return { ...rest, note };
  const thisYear = `${pdf.start.slice(0, 4)}-${(until[1] ?? '').padStart(2, '0')}-${(until[2] ?? '').padStart(2, '0')}`;
  const lastDate = thisYear < pdf.start ? oneYearLater(thisYear) : thisYear;
  return { ...rest, service: { excludedDays: [], dayScope: null, vehicleCount: null, label: null, lastDate, sourceQuote: note } };
}

/** 방학 PDF → `data/raw/vacation/<방학>.json` 의 내용 */
export function buildVacation(pdf: PdfTimetable, source: string, checkedOn: string): Record<string, unknown> {
  if (pdf.kind !== 'vacation') throw new ScrapeError(`방학 시간표가 아닙니다 — ${pdf.title}`);
  const remarks = pdf.remarks.join('\n');
  if (!/토\s*\/\s*일요일\s*운행\s*없음/u.test(pdf.title)) throw new ScrapeError(`토·일요일 운행 여부를 제목에서 읽지 못했습니다 — "${pdf.title}"`);
  return {
    label: pdf.label.replace('-', ' '),
    start: pdf.start,
    end: pdf.end,
    closedDayTypes: ['saturday', 'sunday'],
    closedOnHolidays: /공휴일[^.]*셔틀버스는\s*운행하지\s*않/u.test(remarks),
    timetableSource: source,
    checkedOn,
    routes: ROUTES.flatMap((route) => {
      const block = pdf.blocks.find((candidate) => candidate.routeId === route.id);
      if (block === undefined) return [];
      const trips = block.trips.map((trip) => vacationTrip(trip, pdf));
      const columns = (findDay(route, 'weekday')?.columns ?? []).filter((column) => trips.some((trip) => column.key in trip));
      const stops = columns.filter((column) => !['seq', 'depCampus', 'arrCampus', 'note'].includes(column.key));
      const path = stops.map((column) => (column.key === 'depTerminal' ? route.name : column.label.replace(/\s*출발$/u, '')));
      return [{
        id: route.id,
        name: route.name,
        path: ['아산캠퍼스', ...path, '아산캠퍼스'].join(' > '),
        byDay: { weekday: { columns: columns.map((column) => column.label), keys: columns.map((column) => column.key), trips } },
      }];
    }),
  };
}

/** 시각·기간·운행 없는 날만 비교한다(열 이름과 경로 표현은 손으로 다듬었을 수 있다) */
export function sameVacation(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).sort(([x], [y]) => x.localeCompare(y)).map(([key, item]) => [key, canonical(item)]));
  };
  const key = (file: Record<string, unknown>): string => {
    const routes = file['routes'] as { id: string; byDay: Record<string, { trips: unknown[] }> }[];
    const trips = routes.map((route) => [route.id, Object.entries(route.byDay).map(([day, table]) => [day, table.trips])]);
    return JSON.stringify(canonical([file['start'], file['end'], file['closedDayTypes'], file['closedOnHolidays'], trips]));
  };
  return key(a) === key(b);
}

/** 한 편을 한 줄로 적는다(사람이 PDF 와 한 줄씩 대조한다) */
const formatJson = (value: unknown): string =>
  `${JSON.stringify(value, null, 2).replace(/\[[^[\]{}]*\]/g, (list) => list.replace(/\s*\n\s*/g, ' ')).replace(/\{ *\n\s*"seq"[\s\S]*?\n {12}\}/g, (trip) => trip.replace(/\s*\n\s*/g, ' '))}\n`;

// ─────────────────────────── 실행 ───────────────────────────

const countTrips = (pdfs: readonly PdfTimetable[]): string => {
  const count = (day: string): number => pdfs.flatMap((pdf) => pdf.blocks).filter((block) => block.dayType === day).reduce((sum, block) => sum + block.trips.length, 0);
  return `평일 ${String(count('weekday'))} · 토 ${String(count('saturday'))} · 일 ${String(count('sunday'))}편`;
};

function saveSemester(post: Post, pdfs: readonly PdfTimetable[], origin: string): string {
  const files = readdirSync(RAW_DIR).filter((file) => file.endsWith('.html'));
  const next = planSemester(files.map((file) => ({ file, html: readFileSync(join(RAW_DIR, file), 'utf8') })), pdfs, post.postedOn, origin);
  if (next === null) return '변경 없음';
  for (const file of files) if (!next.has(file)) rmSync(join(RAW_DIR, file));
  for (const [file, html] of next) writeFileSync(join(RAW_DIR, file), html);
  return `바뀜 → ${RAW_DIR}/${pdfs[0]?.label ?? ''}-*.html ${String(next.size)}개`;
}

function saveVacation(post: Post, pdf: PdfTimetable, today: string): string {
  const next = buildVacation(pdf, postUrl(post.no), today);
  const path = join(VACATION_DIR, `${pdf.label}.json`);
  const saved = readdirSync(VACATION_DIR).filter((file) => file.endsWith('.json')).map((file) => JSON.parse(readFileSync(join(VACATION_DIR, file), 'utf8')) as Record<string, unknown>);
  if (saved.some((file) => String(file['start']) > pdf.start || sameVacation(file, next))) return '변경 없음';
  writeFileSync(path, formatJson(next));
  return `바뀜 → ${path}`;
}

/** 최근 학기 글과 방학 글의 PDF 를 확인해 바뀐 것만 저장하고, 결과를 여러 줄로 돌려준다. */
export async function updateFromPdf(today: string): Promise<string> {
  const posts = await searchPosts();
  rmSync(PDF_DIR, { recursive: true, force: true });
  const lines: string[] = [];
  for (const kind of ['semester', 'vacation'] as const) {
    const post = posts.find((candidate) => candidate.kind === kind);
    if (post === undefined) {
      lines.push(`${kind === 'semester' ? '학기' : '방학'} 글이 최근 검색 결과에 없음`);
      continue;
    }
    const { pdfs, origin } = await downloadPost(post);
    const first = pdfs[0];
    if (first === undefined) throw new ScrapeError(`PDF 를 읽지 못했습니다 — ${post.title}`);
    const result = kind === 'semester' ? saveSemester(post, pdfs, origin) : saveVacation(post, first, today);
    lines.push(`${first.label}: ${result} (${first.start}~${first.end}, ${countTrips(pdfs)}, ${post.postedOn} 글 ${postUrl(post.no)})`);
    lines.push(...noticeConflicts(pdfs).map((text) => `  ⚠️ 학교 PDF 끼리 다름(앞의 것을 씀): ${text}`));
    if (!result.startsWith('변경 없음')) lines.push(...pdfs.flatMap((pdf) => pdf.remarks).map((text) => `  확인할 안내문: ${text}`));
  }
  return lines.join('\n  ');
}

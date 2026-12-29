/**
 * 학교 셔틀 시간표 PDF 의 표 → 노선별 편 (순수 함수 — 파일·네트워크 없음).
 *
 * 입력은 `scripts/pdf_tables.py` 가 낸 표다(병합되어 가려진 칸 = null, 빈 칸 = "").
 * 한 표에 노선 여러 개가 옆으로 나란히 있다 → 머리글 `순` 이 있는 칸마다 노선 하나로 자른다.
 * 모르는 머리글, 예상 밖의 병합, 읽지 못한 시각이 하나라도 있으면 `ScrapeError` 로 멈춘다(조용한 손상 금지).
 */
import { ScrapeError } from './types.js';
import type { CellValue, DayType, TripRow } from './types.js';

export type PdfTable = readonly (readonly (string | null)[])[];

export interface PdfBlock {
  readonly routeId: string;
  readonly dayType: DayType;
  /** 머리글 위에 적힌 `운행노선: …`(없으면 null) */
  readonly path: string | null;
  readonly trips: readonly TripRow[];
}

export interface PdfTimetable {
  readonly kind: 'semester' | 'vacation';
  /** `2026-2학기` · `2026-동계방학` */
  readonly label: string;
  /** 제목 원문 */
  readonly title: string;
  /** `2026.9.1.(화) ~ 12.14.(월)` */
  readonly periodText: string;
  readonly start: string;
  readonly end: string;
  readonly blocks: readonly PdfBlock[];
  /** `*한글날[10. 9.(금)]: 셔틀버스 운행 없음` */
  readonly datedNotices: readonly string[];
  /** 유의사항(`* 요금 결제 …`)을 웹페이지와 같은 `- …` 모양으로 옮긴 것 */
  readonly generalNotices: readonly string[];
  /** 표 밖의 안내문 — 시각에 영향을 줄 수 있어 사람이 읽어야 한다 */
  readonly remarks: readonly string[];
}

/** `19;45` 처럼 쌍점을 잘못 친 원본이 있었다(2025-2학기 휴일) */
const TIME = /^\d{1,2}[:;]\d{2}$/;
const NO_TIME = new Set(['', '-', 'Χ', 'X', 'x', 'χ']);

/** 머리글(공백 제거) → 열 키. 위에서부터 먼저 맞는 것. */
const HEADERS: readonly (readonly [RegExp, string])[] = [
  [/^순$/, 'seq'],
  [/^(아산캠퍼스|선문대)\(?출발\)?$/, 'depCampus'],
  [/^(아산캠퍼스|선문대)\(?도착\)?$/, 'arrCampus'],
  [/^(천안아산역|천안역)(출발)?$/, 'depStation'],
  [/^터미널$/, 'depTerminal'],
  [/^하이렉스파/, 'viaHairexpa'],
  [/^용암마을$/, 'viaYongam'],
  [/^두정동/, 'viaDujeong'],
  [/^홈마트/, 'viaHomeMart'],
  [/^서울대정/, 'viaSeoulJeong'],
  [/^주은아파트/, 'viaJueun'],
  [/^온양온천역$/, 'viaOnyangStation'],
  [/^아산터미널$/, 'viaAsanTerminal'],
  [/^권곡초/, 'viaGweongok'],
  [/^(비고|운행특이사항|금요일운행여부)$/, 'note'],
];
/** 시각만 올 수 있는 열. 나머지 `via…` 열에는 `경유`, `5분~10분 소요예상` 같은 글도 온다. */
const TIME_KEYS = new Set(['depCampus', 'arrCampus', 'depStation', 'depTerminal', 'viaOnyangStation', 'viaAsanTerminal']);

const squash = (text: string | null | undefined): string => (text ?? '').replace(/\s+/gu, '');
/** 칸 안에서 줄이 바뀐 글은 붙여 읽는다(`2/5까지⏎만 운행` → `2/5까지만 운행`) */
const unwrap = (text: string): string => text.replace(/\s*\n\s*/g, '').replace(/\s+/gu, ' ').trim();
const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const pad = (value: string | number): string => String(value).padStart(2, '0');

function routeOf(labels: readonly string[]): string {
  if (labels.includes('터미널')) return 'cheonan-terminal';
  if (labels.includes('온양온천역')) return 'onyang';
  if (labels.some((label) => label.startsWith('천안아산역'))) return 'asan-ktx';
  if (labels.some((label) => label.startsWith('천안역'))) return 'cheonan-station';
  throw new ScrapeError(`어느 노선의 표인지 알 수 없습니다 — 머리글: ${labels.join(' · ')}`);
}

function cellValue(cells: readonly (string | null)[], col: number, key: string, left: CellValue, leftKey: string, where: string): CellValue {
  const raw = cells[col];
  if (raw === null || raw === undefined) {
    // 가로 병합은 중간 정류장 열끼리만 있다. 그 밖의 가려진 칸은 무엇에 걸린 값인지 알 수 없다.
    if (key.startsWith('via') && leftKey.startsWith('via')) return left;
    throw new ScrapeError(`${where}: "${key}" 칸이 다른 칸과 합쳐져 있어 값을 정할 수 없습니다`);
  }
  const compact = squash(raw);
  if (NO_TIME.has(compact)) return null;
  if (key !== 'note' && TIME.test(compact)) return compact.replace(';', ':').padStart(5, '0');
  if (TIME_KEYS.has(key)) throw new ScrapeError(`${where}: "${key}" 칸이 시각이 아닙니다 — "${oneLine(raw)}"`);
  // `신규추가 금(X)`: 앞말은 안내일 뿐이고 뒤가 운행 조건이다
  return key === 'note' ? unwrap(raw).replace(/^신규\s*추가\s*(?=\S)/u, '') : unwrap(raw);
}

/** `순` 칸 하나 아래의 노선 표를 읽는다. 읽은 시각 칸은 `used` 에 표시한다. */
function readBlock(table: PdfTable, headerRow: number, seqCol: number, endCol: number, dayType: DayType, used: Set<string>): PdfBlock {
  const header = table[headerRow] ?? [];
  const columns: { key: string; label: string; col: number }[] = [];
  for (let col = seqCol; col < endCol; col += 1) {
    const label = squash(header[col]);
    if (label === '') continue;
    const key = HEADERS.find(([pattern]) => pattern.test(label))?.[1];
    if (key === undefined) {
      // 온양 표 오른쪽에는 노선 설명 열(`*운행노선↓`)이 붙어 있다
      if (label.startsWith('*')) break;
      throw new ScrapeError(`모르는 머리글입니다 — "${label}"`);
    }
    columns.push({ key, label, col });
  }
  const routeId = routeOf(columns.map((column) => column.label));

  const trips: TripRow[] = [];
  for (let row = headerRow + 1; row < table.length; row += 1) {
    const cells = table[row] ?? [];
    const seq = squash(cells[seqCol]);
    if (!/^\d+$/.test(seq)) break;
    const where = `${routeId}/${dayType} ${seq}번`;
    if (Number(seq) !== trips.length + 1) throw new ScrapeError(`${where}: 순번이 이어지지 않습니다 — 기대 ${String(trips.length + 1)}`);
    const trip: TripRow = { seq: Number(seq) };
    let [left, leftKey]: [CellValue, string] = [null, 'seq'];
    for (const { key, col } of columns.slice(1)) {
      left = cellValue(cells, col, key, left, leftKey, where);
      leftKey = key;
      trip[key] = left;
      used.add(`${String(row)}:${String(col)}`);
    }
    if (![...TIME_KEYS].some((key) => typeof trip[key] === 'string')) throw new ScrapeError(`${where}: 시각이 하나도 없습니다`);
    trips.push(trip);
  }
  if (trips.length === 0) throw new ScrapeError(`${routeId}/${dayType}: 편이 하나도 없습니다`);

  const above = (table[headerRow - 1] ?? [])[seqCol] ?? '';
  const path = /운행노선\s*:([^*<]*)/u.exec(above)?.[1];
  return { routeId, dayType, path: path === undefined ? null : unwrap(path).split('>').map((stop) => stop.trim()).join(' > '), trips };
}

/** `운행기간 : 2026. 12.15(화) ~ 2027. 2. 26(금)` · 끝 날짜의 연도는 없을 수 있다 */
export function parsePdfPeriod(text: string): { readonly periodText: string; readonly start: string; readonly end: string } {
  const match = /(\d{4})\s*\.\s*(\d{1,2})\s*\.\s*(\d{1,2})[^~]*~\s*(?:(\d{4})\s*\.\s*)?(\d{1,2})\s*\.\s*(\d{1,2})/u.exec(text);
  if (match === null) throw new ScrapeError(`운행기간을 읽지 못했습니다 — "${oneLine(text)}"`);
  const [, year = '', month = '', day = '', endYear, endMonth = '', endDay = ''] = match;
  const start = `${year}-${pad(month)}-${pad(day)}`;
  let end = `${endYear ?? year}-${pad(endMonth)}-${pad(endDay)}`;
  if (endYear === undefined && end < start) end = `${String(Number(year) + 1)}-${pad(endMonth)}-${pad(endDay)}`;
  if (end < start) throw new ScrapeError(`운행기간의 끝이 시작보다 빠릅니다 — "${oneLine(text)}"`);
  const periodText = squash(text.slice(text.indexOf(year))).replace('~', ' ~ ');
  return { periodText, start, end };
}

const DAY_HEADING: Readonly<Record<string, DayType>> = { 평일시간표: 'weekday', 토요일시간표: 'saturday', '토요일/공휴일시간표': 'saturday', 일요일시간표: 'sunday' };

const BRACKET_DATE = /\[[^\]]*\d+\s*\.\s*\d+[^\]]*\]/u;

/**
 * 날짜 안내문을 `*이름[날짜]: 내용` 한 줄 모양으로 모은다.
 * 연휴는 `*추석연휴` 아래에 `- [10.5(일)~8(수)]: …` 로 나눠 적기도 한다 → 이름을 붙이고 끝 날짜의 달을 채운다.
 */
function collectDatedNotices(lines: readonly string[]): string[] {
  const notices: string[] = [];
  let name: string | null = null;
  for (const line of lines) {
    if (/^\*[^[\]:：]+$/u.test(line)) name = line;
    if (!BRACKET_DATE.test(line)) continue;
    const full = line.startsWith('-') && name !== null ? `${name}${line.replace(/^-\s*/u, '')}` : line;
    if (!/^\*[^[]+\[[^\]]*\]\s*[:：]\s*\S/u.test(full)) throw new ScrapeError(`날짜 안내문을 해석하지 못했습니다 — "${line}"`);
    notices.push(full.replace(/(\d{1,2})(\s*\.\s*\d{1,2}[^~\]]*~\s*)(\d{1,2})(?=\s*[(\]])/u, '$1$2$1.$3'));
  }
  return notices;
}

/** PDF 하나의 표를 읽는다. */
export function parseShuttlePdf(tables: readonly PdfTable[]): PdfTimetable {
  const texts = tables.flatMap((table) => table.flatMap((row) => row.filter((cell): cell is string => cell !== null && cell.trim() !== '')));
  const title = oneLine(texts.find((text) => /셔틀버스\s*시간표/u.test(text)) ?? '');
  const name = /(\d{4})\s*-\s*(\d학기|[동하]계\s*방학)/u.exec(title);
  if (name === null) throw new ScrapeError(`제목에서 학기·방학을 찾지 못했습니다 — "${title}"`);
  const label = `${name[1] ?? ''}-${squash(name[2])}`;
  const kind = label.endsWith('학기') ? 'semester' : 'vacation';
  const period = parsePdfPeriod(texts.find((text) => squash(text).startsWith('운행기간')) ?? '');

  const blocks: PdfBlock[] = [];
  for (const table of tables) {
    // 방학 표는 평일 하나뿐이고, 학기 표는 제목(평일)이나 표 위의 줄(토요일·일요일 시간표)에 요일이 있다
    let dayType: DayType | null = kind === 'vacation' || title.includes('평일') ? 'weekday' : null;
    const used = new Set<string>();
    table.forEach((row, rowIndex) => {
      for (const cell of row) dayType = DAY_HEADING[squash(cell)] ?? dayType;
      const starts = row.flatMap((cell, col) => (squash(cell) === '순' ? [col] : []));
      starts.forEach((col, index) => {
        if (dayType === null) throw new ScrapeError(`무슨 요일 표인지 알 수 없습니다 — "${title}"`);
        blocks.push(readBlock(table, rowIndex, col, starts[index + 1] ?? row.length, dayType, used));
      });
    });
    table.forEach((row, rowIndex) => {
      row.forEach((cell, col) => {
        if (TIME.test(squash(cell)) && !used.has(`${String(rowIndex)}:${String(col)}`)) {
          throw new ScrapeError(`읽지 못한 시각이 있습니다 — ${String(rowIndex + 1)}행 "${squash(cell)}" (표 모양이 바뀐 것 같습니다)`);
        }
      });
    });
  }
  if (blocks.length === 0) throw new ScrapeError(`시간표를 찾지 못했습니다 — "${title}"`);

  const general = texts.find((text) => /^\*\s*요금\s*결제/u.test(text)) ?? '';
  return {
    kind,
    label,
    title,
    ...period,
    blocks,
    datedNotices: collectDatedNotices(texts.flatMap((text) => text.split('\n').map(oneLine))),
    generalNotices: general.split('\n').map(oneLine).filter((line) => line.startsWith('*')).map((line) => line.replace(/^\*\s*/u, '- ')),
    remarks: texts
      .filter((text) => text !== general && !BRACKET_DATE.test(text) && /운행|경유|소요시간|시간이 걸|이용/u.test(text) && squash(text).length >= 12)
      .map(oneLine)
      .filter((text) => text !== title && !/^운행기간|^운행노선|시내버스|소요예상$/u.test(text)),
  };
}

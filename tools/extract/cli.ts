/**
 * `npm run extract` 오케스트레이션 — **순수 로직**(파일 IO·시계·AI 호출은 전부 주입).
 *
 * 파이프라인(부록 A):
 *   ① 스냅샷 읽기 → ② 규칙 파서로 뼈대(v1 기준선) → ③ AI 보강(로컬 Ollama, 선택)
 *   → ④ 병합·중복 제거 → ⑤ 검증(인용·스키마·baseline·needsReview) → ⑥ 발행(JSON) + 실행 로그
 *
 * 실패 정책: **인용·스키마 실패는 발행 중단(exit 1)** · 폴백(Ollama 무응답/모델 없음)은 경고 후 규칙 전용으로 발행.
 */

import { parseSnapshot } from '../scraper/parse.js';
import { assembleTimetable } from '../scraper/assemble.js';
import { validateTimetable } from '../scraper/validate.js';
import { findRoute, parseSnapshotFileName } from '../scraper/routeMeta.js';
import type { Snapshot, Timetable } from '../scraper/types.js';
import { harvestCandidates, toSources } from './candidates.js';
import { extractRuleStructures } from './rules.js';
import { pageText } from './text.js';
import { findScheduleTable } from './tableRegion.js';
import { mergeAiDrafts } from './merge.js';
import { buildPrompt, createDisabledStructurer, DEFAULT_MODEL, DEFAULT_TIMEOUT_MS, promptTemplateSha256 } from './ai.js';
import { emptyAiExtractMeta, MAX_AI_TABLE_CALLS, parseTableCache, runAiTable, serializeTableCache } from './aiTableRun.js';
import type { AiTablePageJob, AiTableRunOutcome } from './aiTableRun.js';
import { adoptAiRows } from './aiAdopt.js';
import type { AdoptionRequest } from './aiAdopt.js';
import { checkDrift, driftTableText, forceDrift, parseBaseline, DRIFT_TRIP_THRESHOLD } from './driftGate.js';
import type { DriftReport } from './driftGate.js';
import type { AiTableExtractor } from './aiTable.js';
import type { AiStructurer, TermSource } from './types.js';
import { buildEnrichedTimetable, withAcademicEvents, withExtractionMeta, withVacationTimetable } from './enrich.js';
import {
  applyCalendarToTerms,
  baselineAcademicEvents,
  calendarDriftReasons,
  countByKind,
  crossCheckCalendar,
  detectVacationStaleSchedule,
  parseAcademicCalendar,
} from './calendar.js';
import type { AcademicEvent } from './calendar.js';
import { latestVacation, parseVacationFile } from './vacation.js';
import type { VacationTimetableData } from './vacation.js';
import { calendarPromptTemplateSha256, createDisabledCalendarClassifier } from './aiCalendar.js';
import type { AiCalendarClassifier } from './aiCalendar.js';
import { computeGapCoverage, countNeedsReview, hasFatal, validateEnriched } from './validate.js';
import { ExtractError } from './types.js';
import type {
  AiProvider,
  AiStatus,
  AiStructureResult,
  DateRule,
  EnrichedTimetable,
  ExtractionMeta,
  RuleStructures,
  SnapshotSource,
  ValidationIssue,
  CalendarExtractMeta,
} from './types.js';

/** AI 보강 모드 — `--ai=<모드>` (기본 `api`). `off` 는 `--no-ai` 와 같다. */
export type AiMode = 'api' | 'ollama' | 'off';

export const AI_MODES: readonly AiMode[] = ['api', 'ollama', 'off'];

export function isAiMode(value: string): value is AiMode {
  return (AI_MODES as readonly string[]).includes(value);
}

export interface ExtractDeps {
  /** 디렉터리의 파일 목록(글롭 확장 없이 — 셸 없이도 동작하게) */
  listFiles(dir: string): string[];
  readTextFile(path: string): string;
  writeTextFile(path: string, text: string): void;
  nowIso(): string;
  nowMs(): number;
  log(line: string): void;
  error(line: string): void;
  createStructurer(options: {
    /** 빈 문자열 = 미지정(어댑터가 환경변수·기본값으로 해석한다) */
    readonly model: string;
    readonly noAi: boolean;
    /** `api` | `ollama` | `off` */
    readonly provider: AiMode;
    readonly baseUrl?: string | undefined;
    readonly timeoutMs?: number | undefined;
  }): AiStructurer;
  /**
   * T34 AI **표 추출기** 조립(시간표 전용). 없으면 표 추출 단계를 **건너뛴다** —
   * 기존 하네스(문장 분류만 검증)와 배선 없는 실행은 그대로 동작한다.
   */
  readonly createTableExtractor?:
    | ((options: { readonly model: string; readonly noAi: boolean; readonly provider: AiMode }) => AiTableExtractor)
    | undefined;
  /**
   * T42 학사일정 **AI 분류 교차검증기** 조립. 없으면 규칙 분류만 쓴다(학사력 단계 자체는 돈다).
   */
  readonly createCalendarClassifier?:
    | ((options: { readonly model: string; readonly noAi: boolean; readonly provider: AiMode }) => AiCalendarClassifier)
    | undefined;
}

export const DEFAULT_OUT = 'data/timetable.json';
export const DEFAULT_LOG = '.session-notes/T16-extract-run.json';
export const DEFAULT_RAW_DIR = 'data/raw';
/** 기간 수집용 스냅샷(노선 표가 아닌 페이지 — 예: 방학 시간표) 기본 위치 */
export const DEFAULT_TERM_DIR = 'data/raw/terms';
/** 학사력 텍스트 정본 폴더(docs/10 §4 · `scripts/calendar_hwp_to_txt.sh` 산출물 `*.txt`) */
export const DEFAULT_CALENDAR_DIR = 'data/raw/calendar';
const DEFAULT_VACATION_DIR = 'data/raw/vacation';
/** T34: AI 표 초안 **내용 해시 캐시**(§6 — 내용이 같으면 호출 0회) */
export const DEFAULT_AI_CACHE = '.session-notes/T34-ai-table-cache.json';
/** T34: AI 표 **초안 산출물**(T35 교차검증 입력) */
export const DEFAULT_AI_DRAFT = '.session-notes/T34-ai-table-draft.json';
/** T34: AI 표 **검증 리포트**(검증 4종 판정·비용 기록) */
export const DEFAULT_AI_REPORT = '.session-notes/T34-ai-table-report.json';
/** T35: 직전 발행본(= 비교 기준). 발행 전 드리프트 게이트 §7 입력 */
export const DEFAULT_BASELINE = DEFAULT_OUT;
/** T35: 드리프트 게이트 **보류 리포트**(사유·비교 표·아티팩트 목록 — JSON) */
export const DEFAULT_DRIFT_REPORT = '.session-notes/T35-drift-report.json';
/** T35: 사람이 5분 안에 판단하는 **비교 표**(텍스트) */
export const DEFAULT_DRIFT_TABLE = '.session-notes/T35-drift-compare.txt';
export const EXTRACTOR = 'tools/extract (schema v3)';

export interface ExtractArgs {
  readonly files: readonly string[];
  readonly out: string;
  readonly logPath: string;
  /** 기간 수집용 스냅샷 경로(`--term-page`, 반복 가능). 비어 있으면 `data/raw/terms/*.html` 를 쓴다 */
  readonly termPages: readonly string[];
  /** `--ai=off`/`--no-ai` 와 동일(호환용 — 기존 로그·테스트 필드) */
  readonly noAi: boolean;
  /** AI 보강 모드(기본 `api` — OpenAI 호환 외부 API) */
  readonly aiMode: AiMode;
  /** 빈 문자열 = 미지정(어댑터가 `AI_MODEL`/기본값으로 해석) */
  readonly model: string;
  readonly dryRun: boolean;
  readonly injectFabricated: boolean;
  readonly now: string | null;
  /** T34: AI 표 캐시 파일 경로(§6) */
  readonly aiCachePath: string;
  /** T34: AI 표 초안 산출물 경로 */
  readonly aiDraftPath: string;
  /** T34: AI 표 검증 리포트 경로 */
  readonly aiReportPath: string;
  /** T35: 직전 발행본 경로(§7 드리프트 비교 기준). 빈 문자열이면 게이트를 켜지 않는다 */
  readonly baselinePath: string;
  /** T35: 드리프트 보류 리포트 경로 */
  readonly driftReportPath: string;
  /** T35: 드리프트 비교 표(텍스트) 경로 */
  readonly driftTablePath: string;
  /** T35: 보류를 해제하고 강제 발행(`aiExtract.drift.forced = true` 기록 — 조용한 우회 금지) */
  readonly forcePublish: boolean;
}

export const USAGE = [
  '사용법: npm run extract [-- --ai=api|ollama|off] [--local] [data/raw/*.html] [--out data/timetable.json]',
  '          [--model=<이름>] [--dry-run] [--log .session-notes/T16-extract-run.json] [--term-page <html>]…',
  '          [--baseline data/timetable.json] [--force-publish] [--drift-report <json>] [--drift-table <txt>]',
  '',
  '  --ai=api              OpenAI 호환 외부 API 로 AI 보강한다(기본. AI_BASE_URL·AI_MODEL·AI_API_KEY)',
  '  --ai=ollama           로컬 Ollama 로 AI 보강한다(대안. 기본 모델 ' + DEFAULT_MODEL + ')',
  '  --ai=off              AI 없이 규칙만으로 발행한다(--no-ai 와 동일)',
  '  --no-ai               `--ai=off` 와 동일(호환 유지)',
  '  --local               로컬 스냅샷만 사용한다(원격 수집 없음 — robots.txt 차단, docs/01 §8)',
  '  --model=<이름>        모델명(비우면 ollama=기본 모델 · api=AI_MODEL env)',
  '  --term-page <경로>    기간 수집용 스냅샷(예: 방학 시간표 페이지). 반복 지정 가능. 생략하면 ' + DEFAULT_TERM_DIR + '/*.html',
  '  --dry-run             발행 없이 검증만(파일 쓰기 0, 로그는 남긴다)',
  '  --out <경로>          출력 JSON 경로(기본 data/timetable.json)',
  '  --log <경로>          실행 로그 경로(기본 .session-notes/T16-extract-run.json)',
  '  --now <ISO8601+09:00> 수집 시각 고정(결정성 확인용)',
  '  --inject-fabricated   [증거용] 원본에 없는 문장을 주입해 검증 FAIL(exit 1)을 재현한다',
  '',
  '  T34 AI 표 추출(docs/08): 페이지 표를 열 의미 키·행 JSON 으로 초안화하고 검증 4종(셀 앵커·시각 집합·행 수·스키마)을',
  '   통과한 것만 산출물·캐시에 남긴다. 내용 해시가 같으면 호출 0회 · 실행당 호출 상한 ' + String(MAX_AI_TABLE_CALLS) + '회.',
  '  --ai-cache <경로>     AI 표 내용 해시 캐시(기본 ' + DEFAULT_AI_CACHE + ')',
  '  --ai-draft <경로>     AI 표 초안 산출물(기본 ' + DEFAULT_AI_DRAFT + ')',
  '  --ai-report <경로>    AI 표 검증 리포트(기본 ' + DEFAULT_AI_REPORT + ')',
  '',
  '  T35 교차검증·드리프트(docs/08 §5·§7): 규칙 정본 vs AI 초안을 **정규화 후** 행 단위로 비교한다.',
  '   ① 값 모순 = 발행 보류(exit 1) · ② key-shift · ③ null-vs-값 = 경고(발행 진행).',
  '   발행 직전 직전 발행본(--baseline)과 비교해 편수 ±' + String(DRIFT_TRIP_THRESHOLD * 100) + '% 이상 변동·노선 소실·편수 0·요일 버킷 소실·',
  '   열 키 변경 중 하나라도 걸리면 발행 보류(exit 1) + 원본/초안/비교 표 아티팩트. 규칙 0건 페이지는 AI 초안 채택 후보(Stage B).',
  '  --baseline <경로>     직전 발행본(드리프트 비교 기준 · 기본 ' + DEFAULT_BASELINE + ' · 빈 문자열이면 게이트 끔)',
  '  --force-publish       드리프트 보류를 해제하고 발행(사실을 aiExtract.drift.forced=true 로 기록 — 조용한 우회 금지)',
  '  --drift-report <경로> 드리프트·교차검증 리포트 JSON(기본 ' + DEFAULT_DRIFT_REPORT + ')',
  '  --drift-table <경로>  드리프트 비교 표 텍스트(기본 ' + DEFAULT_DRIFT_TABLE + ')',
  '',
  '  ※ 키 없음·401/403·타임아웃·5xx(재시도 1회)면 자동으로 규칙 전용으로 폴백한다(경고 기록 — 배치 유지).',
].join('\n');

const ISO_OFFSET_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseExtractArgs(argv: readonly string[]): ExtractArgs {
  const args: {
    files: string[];
    out: string;
    logPath: string;
    termPages: string[];
    noAi: boolean;
    aiMode: AiMode;
    model: string;
    dryRun: boolean;
    injectFabricated: boolean;
    now: string | null;
    aiCachePath: string;
    aiDraftPath: string;
    aiReportPath: string;
    baselinePath: string;
    driftReportPath: string;
    driftTablePath: string;
    forcePublish: boolean;
  } = {
    files: [],
    out: DEFAULT_OUT,
    logPath: DEFAULT_LOG,
    termPages: [],
    noAi: false,
    aiMode: 'api',
    model: '',
    dryRun: false,
    injectFabricated: false,
    now: null,
    aiCachePath: DEFAULT_AI_CACHE,
    aiDraftPath: DEFAULT_AI_DRAFT,
    aiReportPath: DEFAULT_AI_REPORT,
    baselinePath: DEFAULT_BASELINE,
    driftReportPath: DEFAULT_DRIFT_REPORT,
    driftTablePath: DEFAULT_DRIFT_TABLE,
    forcePublish: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === '--local' || token === '--no-ai' || token === '--dry-run' || token === '--inject-fabricated' || token === '--force-publish') {
      if (token === '--no-ai') {
        args.noAi = true;
        args.aiMode = 'off';
      }
      if (token === '--dry-run') args.dryRun = true;
      if (token === '--inject-fabricated') args.injectFabricated = true;
      if (token === '--force-publish') args.forcePublish = true;
      continue;
    }
    if (token === '--ai' || token.startsWith('--ai=')) {
      const inline = token.startsWith('--ai=') ? token.slice('--ai='.length) : undefined;
      const value = inline ?? argv[i + 1];
      if (value === undefined || value === '' || (inline === undefined && value.startsWith('--'))) {
        throw new ExtractError(`--ai 뒤에 모드가 필요합니다(${AI_MODES.join('|')})`);
      }
      if (!isAiMode(value)) throw new ExtractError(`--ai 값이 ${AI_MODES.join('|')} 가 아닙니다 — "${value}"`);
      args.aiMode = value;
      args.noAi = value === 'off';
      if (inline === undefined) i += 1;
      continue;
    }
    if (token === '--model' || token.startsWith('--model=')) {
      const inline = token.startsWith('--model=') ? token.slice('--model='.length) : undefined;
      const value = inline ?? argv[i + 1];
      if (value === undefined || value === '' || (inline === undefined && value.startsWith('--'))) {
        throw new ExtractError('--model 뒤에 모델명이 필요합니다');
      }
      args.model = value;
      if (inline === undefined) i += 1;
      continue;
    }
    if (token === '--out' || token === '--log' || token === '--now' || token === '--term-page' || token === '--ai-cache' || token === '--ai-draft' || token === '--ai-report' || token === '--baseline' || token === '--drift-report' || token === '--drift-table') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new ExtractError(`${token} 뒤에 값이 필요합니다`);
      if (token === '--out') args.out = value;
      else if (token === '--log') args.logPath = value;
      else if (token === '--term-page') args.termPages.push(value);
      else if (token === '--ai-cache') args.aiCachePath = value;
      else if (token === '--ai-draft') args.aiDraftPath = value;
      else if (token === '--ai-report') args.aiReportPath = value;
      else if (token === '--baseline') args.baselinePath = value;
      else if (token === '--drift-report') args.driftReportPath = value;
      else if (token === '--drift-table') args.driftTablePath = value;
      else {
        if (!ISO_OFFSET_PATTERN.test(value)) throw new ExtractError(`--now 값이 ISO8601(+오프셋) 형식이 아닙니다 — "${value}"`);
        args.now = value;
      }
      i += 1;
      continue;
    }
    if (token.startsWith('--')) throw new ExtractError(`알 수 없는 옵션: ${token}`);
    args.files.push(token);
  }
  return args;
}

interface RunRecord {
  generatedAt: string;
  /** 발행 계약 스키마 버전(v3) */
  schemaVersion: number;
  /** 기간 스냅샷(방학 시간표 등) 경로 — 비어 있으면 기간 미수집 */
  termPages: readonly string[];
  model: string;
  /** AI 를 실제로 어디서 받았는가(NFR-A4) */
  provider: AiProvider;
  /** 규칙 전용으로 내려간 사유(정상이면 null · `--ai=off` 는 null) */
  fallbackReason: string | null;
  aiMode: AiMode;
  /** 실제 나간 AI 호출 수(재시도 포함) */
  calls: number;
  /** 입력 상한 초과로 잘라낸 후보 문장 수 */
  truncated: number;
  /** 토큰 추정치(정확한 과금값 아님) */
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptTemplateSha256: string;
  promptChars: number;
  aiStatus: AiStatus;
  aiError: string | null;
  durationMs: number;
  aiDurationMs: number;
  files: readonly string[];
  candidates: number;
  candidatesRejected: number;
  ruleEntries: number;
  aiDrafts: number;
  aiAccepted: number;
  aiDropped: number;
  /** T23: 중복이라 규칙 항목에 병합한 AI 초안 수(폐기와 별개 집계) */
  aiMerged: number;
  aiRepairs: number;
  aiConflicts: number;
  needsReview: number;
  dedupedNotices: number;
  fatalIssues: readonly ValidationIssue[];
  reviewReasons: readonly string[];
  output: string | null;
  dryRun: boolean;
  noAi: boolean;
  /** T34 AI 표 추출 요약 — 단계가 꺼져 있으면 `enabled: false`(기존 소비자 무영향) */
  aiTable: AiTableRunRecord;
  /** T35 드리프트 게이트(§7) — 발행 직전 직전 발행본과의 비교 결과 */
  drift: DriftRunRecord;
}

/** T35 §7 드리프트 게이트 실행 기록(로그용 — 발행물 계약은 `source.extraction.aiExtract.drift`) */
export interface DriftRunRecord {
  readonly checked: boolean;
  readonly blocked: boolean;
  /** `--force-publish` 로 보류를 해제하고 발행했는가 */
  readonly forced: boolean;
  readonly reasons: readonly string[];
  readonly signals: readonly string[];
  readonly baseline: string | null;
  readonly baselineIssue: string | null;
  readonly threshold: number;
  readonly totals: { readonly before: number; readonly after: number; readonly deltaPct: number };
  readonly reportPath: string;
  readonly tablePath: string;
}

/** T34 AI 표 추출 단계의 실행 기록(로그용 — 발행물 계약은 `source.extraction.aiExtract`) */
export interface AiTableRunRecord {
  readonly enabled: boolean;
  /** 사용하지 않은 사유(`ai-off` · `not-wired` · `no-table`) */
  readonly reason: string | null;
  readonly cap: number;
  readonly pagesSent: number;
  readonly pagesSkippedByHash: number;
  readonly calls: number;
  readonly totalTokens: number;
  /** §5 교차검증 합계(정규화 후) */
  readonly agreedRows: number;
  readonly keyShiftRows: number;
  readonly nullMismatchRows: number;
  readonly contradictedRows: number;
  readonly rowSetMismatchRows: number;
  /** 정규화 전(T34 정의) — 추세 비교용 */
  readonly rawAgreedRows: number;
  readonly rawDisagreedRows: number;
  /** 하위 호환 필드(정규화 전 불일치와 같은 값) */
  readonly disagreedRows: number;
  /** §5 차단(① 값 모순·행 집합 불일치) 페이지 */
  readonly blockedPages: readonly { readonly page: string; readonly reason: string }[];
  /** Stage B 로 채택한 페이지 */
  readonly adoptedPages: readonly string[];
  readonly droppedPages: readonly string[];
  readonly cappedPages: readonly string[];
  readonly noTablePages: readonly string[];
  readonly fatalIssues: number;
  readonly model: string | null;
  readonly promptTemplateSha256: string | null;
  readonly cachePath: string;
  readonly draftPath: string;
  readonly reportPath: string;
}

export async function runExtract(argv: readonly string[], deps: ExtractDeps): Promise<number> {
  const started = deps.nowMs();
  let args: ExtractArgs;
  try {
    args = parseExtractArgs(argv);
  } catch (error) {
    deps.error(`[extract] ${error instanceof Error ? error.message : String(error)}`);
    deps.error(USAGE);
    return 1;
  }

  const files = resolveFiles(args, deps);
  if (files.length === 0) {
    deps.error(`[extract] 스냅샷 파일이 없습니다 — ${args.out} 를 만들 수 없습니다(예: npm run extract -- --local data/raw/*.html)`);
    return 1;
  }

  // ① 스냅샷 읽기
  const snapshotInputs: { file: string; routeId: string; dayType: Snapshot['dayType']; html: string }[] = [];
  const snapshots: Snapshot[] = [];
  for (const file of files) {
    let ref;
    try {
      ref = parseSnapshotFileName(file);
      findRoute(ref.routeId);
    } catch (error) {
      deps.error(`[extract] 스냅샷 이름/노선 확인 실패: ${file} — ${message(error)}`);
      return 1;
    }
    let html: string;
    try {
      html = deps.readTextFile(file);
    } catch (error) {
      deps.error(`[extract] 파일을 읽을 수 없습니다: ${file} — ${message(error)}`);
      return 1;
    }
    try {
      snapshots.push(parseSnapshot(html, findRoute(ref.routeId), ref.dayType));
    } catch (error) {
      deps.error(`[extract] 파싱 실패: ${file} — ${message(error)}`);
      return 1;
    }
    snapshotInputs.push({ file, routeId: ref.routeId, dayType: ref.dayType, html });
  }

  // ② 규칙 파서로 v1 기준선
  let base: Timetable;
  try {
    base = assembleTimetable(snapshots, { fetchedAt: args.now ?? deps.nowIso() });
  } catch (error) {
    deps.error(`[extract] 조립 실패: ${message(error)}`);
    return 1;
  }

  const sources: SnapshotSource[] = toSources(snapshotInputs);
  const { candidates, rejected } = harvestCandidates(sources);
  const promptChars = buildPrompt(candidates).length;

  // ②-b 기간 수집용 스냅샷(노선 표가 아닌 페이지 — 방학 시간표 등). 없으면 방학 기간은 null + 사유 기록.
  const termFiles = resolveTermPages(args, deps);
  const termSources: TermSource[] = [];
  for (const file of termFiles) {
    let html: string;
    try {
      html = deps.readTextFile(file);
    } catch (error) {
      deps.error(`[extract] 기간 스냅샷을 읽을 수 없습니다: ${file} — ${message(error)}`);
      return 1;
    }
    termSources.push({ file, html, text: pageText(html) });
  }
  if (termSources.length > 0) deps.log(`[extract] 기간 스냅샷 ${String(termSources.length)}개: ${termFiles.join(', ')}`);

  const rules = extractRuleStructures({ sources, base, candidates, termSources });

  // ③ AI 보강(선택)
  const structurer = args.noAi
    ? createDisabledStructurer(args.model === '' ? DEFAULT_MODEL : args.model)
    : deps.createStructurer({ model: args.model, noAi: args.noAi, provider: args.aiMode });
  const aiResult = await structurer.structure(candidates);
  const fallbackReason = resolveFallbackReason(args.aiMode, aiResult.status, aiResult.error);
  if (aiResult.status === 'unavailable' || aiResult.status === 'error') {
    deps.log(`[extract] ⚠️ AI 보강 불가(${aiResult.status}) — 규칙 전용으로 계속한다: ${fallbackReason ?? ''}`);
  }

  // ③-b AI 표 추출(T34 · docs/08 §2~§4·§6·§8) — 시간표 전용 프롬프트로 열 의미 키 매핑 + 행 초안
  //      → 검증 4종 → 통과분만 캐시·산출물. 환각(원문에 없는 값·시각·행)은 **발행 중단**(AC-AI1-1).
  const aiTable = await extractAiTable(args, deps, snapshotInputs, base);
  const aiTableFatal = aiTable.outcome?.fatalIssues ?? [];
  if (aiTableFatal.length > 0) {
    for (const issue of aiTableFatal) deps.error(`[extract]   ${issue.where}: ${issue.message}`);
    deps.error('[extract] AI 표 검증 실패(치명) — **발행하지 않는다**(원문에 없는 값·시각·행 차단, docs/08 §4)');
    writeLog(
      deps,
      args,
      buildRecord(
        args,
        files,
        candidates.length,
        { accepted: 0, dropped: [], merged: [], repairs: [], conflicts: 0 },
        rules,
        aiResult,
        deps.nowMs() - started,
        aiTableFatal,
        [],
        [],
        true,
        { candidatesRejected: rejected, promptChars, termPages: termFiles, aiTable: aiTable.record },
      ),
    );
    return 1;
  }

  // ③-c T35 §5 교차검증 **차단**(① 값 모순·행 집합 불일치) — 발행 보류 + 아티팩트(원본·초안·비교 표).
  //      경고(② key-shift·③ null-vs-값)는 위에서 로그만 남기고 규칙 정본 발행을 계속한다.
  const blockedPages = aiTable.outcome?.blockedPages ?? [];
  if (blockedPages.length > 0) {
    for (const page of blockedPages) deps.error(`[extract]   ${page.page}: ${page.reason}`);
    deps.error(
      `[extract] 교차검증 차단 — 발행 보류(${String(blockedPages.length)}페이지). 규칙 정본과 AI 초안이 **모순**된다(docs/08 §5)`,
    );
    const hold = writeHoldArtifacts(deps, args, aiTable.outcome, null, 'crosscheck-contradiction', files);
    writeLog(deps, args, buildRecord(args, files, candidates.length, { accepted: 0, dropped: [], merged: [], repairs: [], conflicts: 0 }, rules, aiResult, deps.nowMs() - started, [], [], [], true, {
      candidatesRejected: rejected,
      promptChars,
      termPages: termFiles,
      aiTable: aiTable.record,
      drift: hold.driftRecord,
    }));
    return 1;
  }

  // ③-d Stage B(docs/08 §5): 규칙이 행을 0건 만든 페이지에서만 AI 초안을 **실제로 채택**한다
  //      (검증 4종 통과 + ①·② 0건 + 계약 열 집합 일치 — `aiTableRun` 이 판정, 여기서 타임테이블에 반영).
  const adoption = adoptAiRows(base, adoptionRequests(aiTable.outcome));
  const publishBase = adoption.timetable;
  if (adoption.adopted.length > 0) {
    for (const page of adoption.adopted) {
      deps.log(`[extract] Stage B 채택 반영(${page.page}) — 노선 ${page.routeId}/${page.dayType} ${String(page.rows)}행 · extractedBy="ai" · needsReview=true`);
    }
  }

  // ②-b v1 기준선 검증 — **채택 반영본**으로 검사한다(규칙이 행을 못 만든 페이지를 AI 가 채웠으면 통과해야 한다).
  const baseIssues = validateTimetable(publishBase);
  if (baseIssues.length > 0) {
    const hasEmptyRulePage = (aiTable.outcome?.pages ?? []).some((page) => page.status === 'dropped' || page.status === 'blocked');
    deps.error(
      hasEmptyRulePage
        ? `[extract] v1 기준선 검증 실패 — ${String(baseIssues.length)}건. AI 채택이 성립하지 않아 **발행 보류**(규칙 0건 페이지 미채택, docs/08 §5)`
        : `[extract] v1 기준선 검증 실패 — ${String(baseIssues.length)}건(파서 회귀 의심)`,
    );
    for (const issue of baseIssues) deps.error(`[extract]   ${issue.where}: ${issue.message}`);
    const hold = writeHoldArtifacts(deps, args, aiTable.outcome, null, 'rule-baseline', files);
    writeLog(deps, args, buildRecord(args, files, candidates.length, { accepted: 0, dropped: [], merged: [], repairs: [], conflicts: 0 }, rules, aiResult, deps.nowMs() - started, [], [], [], true, {
      candidatesRejected: rejected,
      promptChars,
      termPages: termFiles,
      aiTable: aiTable.record,
      drift: hold.driftRecord,
    }));
    return 1;
  }

  // ④ 병합·중복 제거
  const merged = mergeAiDrafts({
    ruleDateRules: rules.dateRules,
    ruleTerms: rules.terms,
    drafts: aiResult.drafts,
    candidates,
    sources,
    base,
  });
  for (const drop of merged.dropped) {
    deps.log(`[extract] ⚠️ AI 초안 버림 — ${drop.reason}: "${drop.quote.slice(0, 60)}"`);
  }
  for (const merge of merged.merged) {
    deps.log(`[extract] ⚠️ AI 초안 병합(중복) — ${merge.reason}: "${merge.quote.slice(0, 60)}"`);
  }
  if (merged.merged.length > 0) {
    deps.log(`[extract] AI 중복 처리 — 병합 ${String(merged.merged.length)}건(규칙 항목에 인용 보존) · AI 초안끼리 중복은 버림으로 집계`);
  }
  for (const issue of merged.fatal) deps.error(`[extract] ${issue.where}: ${issue.message}`);
  if (merged.fatal.length > 0) {
    deps.error('[extract] 인용 검증 실패 — **발행하지 않는다**(위조 주입 차단)');
    writeLog(deps, args, buildRecord(args, files, 0, merged, rules, aiResult, deps.nowMs() - started, [], [], [], true));
    return 1;
  }

  // ⑤-b 학사일정(docs/10 · T42·T43) — 학사력 텍스트 → 규칙 파서 → AI 분류 교차검증 → academicEvents + 방학 기간 산정
  //      형식 위반·요일 불일치는 **발행 중단**(조용한 손상 금지). AI 실패는 규칙 분류로 계속한다.
  const calendar = await extractCalendar(args, deps);
  if (calendar.fatal !== null) {
    deps.error(`[extract] 학사력 파싱 실패 — **발행하지 않는다**: ${calendar.fatal}`);
    writeLog(deps, args, buildRecord(args, files, candidates.length, merged, rules, aiResult, deps.nowMs() - started, [], [], [], true, {
      candidatesRejected: rejected,
      promptChars,
      termPages: termFiles,
      aiTable: aiTable.record,
    }));
    return 1;
  }

  const termApplication =
    calendar.events.length > 0
      ? applyCalendarToTerms(merged.terms, calendar.events)
      : { terms: merged.terms, warnings: [] as readonly string[] };
  for (const warning of termApplication.warnings) {
    deps.log(`[extract] ⚠️ calendar-term: ${warning}`);
  }

  // ⑤-c 방학 시간표(docs/06 §3-2) — 형식이 틀리면 발행 중단
  let vacation: VacationTimetableData | null;
  try {
    vacation = latestVacation(resolveVacationFiles(deps).map((file) => parseVacationFile(deps.readTextFile(file))));
  } catch (error) {
    deps.error(`[extract] 방학 시간표 파일 오류 — **발행하지 않는다**: ${message(error)}`);
    return 1;
  }
  if (vacation !== null) {
    deps.log(`[extract] 방학 시간표: ${vacation.label} (${vacation.start}~${vacation.end}) · 노선 ${String(vacation.routes.length)}개${vacation.routes.length === 0 ? ' — 편별 시각 없음(앱은 학기 시간표를 계속 보여 준다)' : ''}`);
  }

  // ⑤ 조립 + (증거용) 위조 주입
  const parts = {
    dateRules: merged.dateRules,
    terms: termApplication.terms,
    tripNotes: rules.tripNotes,
    stopWindows: rules.stopWindows,
    tripConditions: rules.tripConditions,
    routeNotes: rules.routeNotes,
    notices: rules.notices,
    dedupedNotices: rules.dedupedNotices,
  };
  let enriched = withVacationTimetable(withAcademicEvents(buildEnrichedTimetable(publishBase, parts), calendar.events), vacation);

  if (args.injectFabricated) {
    enriched = { ...enriched, dateRules: [...enriched.dateRules, fabricatedRule(sources)] };
    deps.log('[extract] ⚠️ --inject-fabricated: 원본에 없는 문장을 주입했다(검증 FAIL 이어야 정상)');
  }

  // ⑥ 검증
  const issues = validateEnriched(enriched, { baseline: base, sources, termSources });
  const fatalIssues = issues.filter((issue) => issue.fatal);
  const reviewReasons = [
    ...issues.filter((issue) => !issue.fatal).map((issue) => `${issue.where}: ${issue.message}`),
    ...termApplication.warnings.map((warning) => `calendar: ${warning}`),
  ];
  const needsReview = countNeedsReview(enriched);

  const todayKstIso = new Date(Date.parse(base.source.fetchedAt) + 9 * 3_600_000).toISOString().slice(0, 10);
  const staleWarning =
    calendar.events.length > 0 && !(vacation !== null && vacation.routes.length > 0 && todayKstIso <= vacation.end)
      ? detectVacationStaleSchedule({
          todayIso: todayKstIso,
          terms: enriched.terms,
          academicEvents: calendar.events,
        })
      : null;
  if (staleWarning !== null) {
    deps.log(`[extract] ⚠️ 시간표 갱신 지연: ${staleWarning}`);
    if (typeof process !== 'undefined' && process.env['GITHUB_ACTIONS'] === 'true') {
      deps.log(`::warning title=시간표 갱신 지연::${staleWarning}`);
    }
  }

  // ⑥-b §7 드리프트 게이트(T35) — 발행 **직전 발행본**과 비교해 편수·노선·요일·열 키를 본다.
  const baseline = readBaseline(args, deps);
  let drift = checkDrift({
    baseline: baseline.baseline,
    baselinePath: baseline.path,
    baselineIssue: baseline.issue,
    next: enriched,
  });
  if (drift.checked && drift.blocked && args.forcePublish) {
    drift = forceDrift(drift);
    deps.log(`[extract] ⚠️ --force-publish: 드리프트 보류를 해제하고 발행한다 — 사유는 aiExtract.drift.reasons 로 남긴다(조용한 우회 금지)`);
  }
  const driftRecord = toDriftRunRecord(drift, args);
  if (drift.checked) {
    deps.log(
      `[extract] 드리프트 게이트(§7): 기준 ${drift.baseline ?? '-'} · 전체 편 수 ${String(drift.totals.before)} → ${String(drift.totals.after)} (${drift.totals.deltaPct >= 0 ? '+' : ''}${String(drift.totals.deltaPct)}%) · 신호 ${String(drift.signals.length)}건 · blocked=${String(drift.blocked)}${drift.forced ? ' (강제 발행)' : ''}`,
    );
  } else {
    deps.log(`[extract] 드리프트 게이트(§7): 켜지 않음 — ${drift.skippedReason ?? '사유 없음'}`);
  }
  for (const signal of drift.signals) deps.log(`[extract]   ⚠️ ${signal.id}: ${signal.detail}`);

  // ⑥-b' 학사일정 드리프트(docs/10 §8-5) — 직전 발행본보다 공휴일·방학 시작·개강·시험이 줄면 보류
  const calendarDrift = checkCalendarDrift(args, deps, calendar.events);
  for (const reason of calendarDrift.reasons) deps.log(`[extract]   ⚠️ calendar: ${reason}`);

  const record = buildRecord(args, files, candidates.length, merged, rules, aiResult, deps.nowMs() - started, fatalIssues, reviewReasons, issues, fatalIssues.length > 0, {
    candidatesRejected: rejected,
    needsReview,
    promptChars,
    termPages: termFiles,
    aiTable: aiTable.record,
    drift: driftRecord,
  });

  if (fatalIssues.length > 0) {
    deps.error(`[extract] 검증 실패(치명) — ${fatalIssues.length}건. **JSON 을 쓰지 않는다**`);
    for (const issue of fatalIssues) deps.error(`[extract]   ${issue.where}: ${issue.message}`);
    writeLog(deps, args, record);
    return 1;
  }

  if (calendarDrift.blocked) {
    deps.error(
      `[extract] 학사일정 드리프트 보류 — ${calendarDrift.reasons.join(' · ')}. **발행하지 않는다**. 학사력이 맞게 바뀐 것이면 --force-publish 로 발행한다(docs/10 §8)`,
    );
    writeLog(deps, args, { ...record, output: null });
    if (!args.dryRun) return 1;
    deps.log('[extract] --dry-run: 발행이 없으므로 종료코드는 0 이다(학사일정 보류 사실은 위 로그에 남겼다)');
  }

  // ⑥-c 드리프트 **보류** — 발행하지 않고 exit 1(워크플로 실패 = 알림). 원본·AI 초안·비교 표를 아티팩트로 남긴다.
  if (drift.blocked) {
    deps.error(
      `[extract] 드리프트 게이트 보류 — 신호 ${String(drift.signals.length)}건. **발행하지 않는다**(마지막 정상 JSON 유지). 사람이 비교 표를 보고 승인하면 --force-publish 로 발행한다(docs/08 §7)`,
    );
    for (const reason of drift.reasons) deps.error(`[extract]   ${reason}`);
    const hold = writeHoldArtifacts(deps, args, aiTable.outcome, drift, 'drift-gate', files);
    writeLog(deps, args, { ...record, output: null, drift: hold.driftRecord });
    if (!args.dryRun) return 1;
    deps.log('[extract] --dry-run: 발행이 없으므로 종료코드는 0 이다(보류 사실은 위 리포트·로그에 남겼다)');
  }

  const gaps = computeGapCoverage(enriched);
  const aiExtract = aiTable.outcome?.meta ?? emptyAiExtractMeta();
  const meta: ExtractionMeta = {
    extractor: EXTRACTOR,
    schemaVersion: 3,
    termSources: [...termFiles],
    model: args.noAi || aiResult.model === '' ? null : aiResult.model,
    provider: effectiveProvider(args.aiMode, aiResult.status),
    promptTemplateSha256: promptTemplateSha256(),
    promptChars: promptChars,
    aiStatus: aiResult.status,
    aiError: aiResult.error,
    calls: aiResult.usage.calls,
    truncated: aiResult.usage.truncated,
    promptTokens: aiResult.usage.promptTokens,
    completionTokens: aiResult.usage.completionTokens,
    totalTokens: aiResult.usage.totalTokens,
    fallbackReason: fallbackReason,
    candidates: candidates.length,
    ruleEntries: rules.dateRules.length + rules.terms.length,
    aiDrafts: aiResult.drafts.length,
    aiAccepted: merged.accepted,
    aiDropped: merged.dropped.length,
    aiRepairs: merged.repairs.length,
    aiConflicts: merged.conflicts,
    needsReview,
    dedupedNotices: rules.dedupedNotices,
    reviewReasons,
    gaps,
    // §8 AI 표 추출 기록 — AI 단계를 안 돌린 실행도 0 값으로 남긴다(소비자가 필드 존재를 가정)
    aiExtract: {
      ...aiExtract,
      drift: {
        checked: drift.checked,
        blocked: drift.blocked,
        ...(drift.forced ? { forced: true } : {}),
        reasons: drift.reasons,
      },
    },
    ...(calendar.meta === null
      ? {}
      : {
          calendar: {
            ...calendar.meta,
            drift: {
              checked: calendarDrift.checked,
              blocked: calendarDrift.blocked,
              ...(calendarDrift.forced ? { forced: true as const } : {}),
              reasons: calendarDrift.reasons,
            },
          },
        }),
  };
  const final: EnrichedTimetable = withExtractionMeta(enriched, meta);

  logSummary(deps, final, args, aiResult, needsReview, reviewReasons);
  writeLog(deps, args, record);

  if (args.dryRun) {
    deps.log('[extract] --dry-run: 검증만 수행했다(발행 없음)');
    return 0;
  }

  // T34 산출물(초안 JSON + 검증 리포트) — 발행이 확정된 뒤에만 쓴다(치명 실패 시 산출물 0건)
  if (aiTable.outcome !== null) writeAiTableArtifacts(deps, args, aiTable.outcome);
  // T35 산출물(드리프트 비교 표·리포트) — 정상 발행에서도 남긴다(사람이 추세를 본다)
  writeDriftArtifacts(deps, args, aiTable.outcome, drift, files);

  const serialized = `${JSON.stringify(final, null, 2)}\n`;
  try {
    deps.writeTextFile(args.out, serialized);
  } catch (error) {
    deps.error(`[extract] 출력 실패: ${args.out} — ${message(error)}`);
    return 1;
  }
  deps.log(`[extract] 발행: ${args.out} (${new TextEncoder().encode(serialized).length} bytes) · schemaVersion=3 · ${final.source.contentHash}`);
  return 0;
}

// ─────────────────────────── 학사일정(T42 · docs/10) ───────────────────────────

interface CalendarStep {
  readonly events: readonly AcademicEvent[];
  readonly meta: Omit<CalendarExtractMeta, 'drift'> | null;
  readonly fatal: string | null;
}

/** 학사력 텍스트 정본 목록 — `data/raw/calendar/*.txt`(폴더가 없으면 빈 목록 = 단계 건너뜀) */
export function resolveCalendarFiles(deps: ExtractDeps): string[] {
  try {
    return deps
      .listFiles(DEFAULT_CALENDAR_DIR)
      .filter((file) => file.endsWith('.txt'))
      .map((file) => `${DEFAULT_CALENDAR_DIR}/${file}`)
      .sort();
  } catch {
    return [];
  }
}

/** 방학 시간표 파일 — `data/raw/vacation/*.json`(폴더가 없으면 빈 목록 = 단계 건너뜀) */
export function resolveVacationFiles(deps: ExtractDeps): string[] {
  try {
    return deps
      .listFiles(DEFAULT_VACATION_DIR)
      .filter((file) => file.endsWith('.json'))
      .map((file) => `${DEFAULT_VACATION_DIR}/${file}`)
      .sort();
  } catch {
    return [];
  }
}

async function extractCalendar(args: ExtractArgs, deps: ExtractDeps): Promise<CalendarStep> {
  const files = resolveCalendarFiles(deps);
  if (files.length === 0) {
    deps.log(`[extract] 학사력: ${DEFAULT_CALENDAR_DIR}/*.txt 없음 — 학사일정 단계 건너뜀(academicEvents 미발행)`);
    return { events: [], meta: null, fatal: null };
  }
  const factory = deps.createCalendarClassifier;
  const classifier: AiCalendarClassifier =
    args.noAi || factory === undefined
      ? createDisabledCalendarClassifier(args.model === '' ? DEFAULT_MODEL : args.model)
      : factory({ model: args.model, noAi: args.noAi, provider: args.aiMode });

  const all: AcademicEvent[] = [];
  const adopted: { label: string; rule: string; ai: string }[] = [];
  const conflicts: { label: string; rule: string; ai: string }[] = [];
  const statuses: AiStatus[] = [];
  let agreed = 0;
  let missing = 0;
  let calls = 0;
  let provider: AiProvider = 'rule-only';
  let lastError: string | null = null;

  for (const file of files) {
    let text: string;
    try {
      text = deps.readTextFile(file);
    } catch (error) {
      return { events: [], meta: null, fatal: `${file} 을 읽을 수 없다 — ${message(error)}` };
    }
    let parsed;
    try {
      parsed = parseAcademicCalendar(text, file);
    } catch (error) {
      return { events: [], meta: null, fatal: message(error) };
    }
    for (const reason of parsed.weekdayMismatches) deps.log(`[extract] ⚠️ 학사력 원본 요일 오기(needsReview): ${reason}`);
    const result = await classifier.classify({ sourcePage: file, events: parsed.events });
    statuses.push(result.status);
    calls += result.calls;
    if (result.status === 'ok') provider = result.provider;
    if (result.error !== null) lastError = result.error;
    const checked = crossCheckCalendar(parsed.events, result.kinds);
    agreed += checked.agreed;
    missing += checked.missing;
    for (const entry of checked.adopted) adopted.push({ label: entry.label, rule: entry.rule, ai: entry.ai });
    for (const entry of checked.conflicts) conflicts.push({ label: entry.label, rule: entry.rule, ai: entry.ai });
    all.push(...checked.events);
    deps.log(
      `[extract] 학사력 ${file}: ${String(parsed.academicYear)}학년도 일정 ${String(parsed.events.length)}건 · AI ${result.status}` +
        (result.status === 'ok'
          ? ` (일치 ${String(checked.agreed)} · 채택 ${String(checked.adopted.length)} · 불일치 ${String(checked.conflicts.length)} · 누락 ${String(checked.missing)})`
          : result.error === null
            ? ''
            : ` — 규칙 분류로 계속: ${result.error}`),
    );
    for (const entry of checked.adopted) deps.log(`[extract]   AI 채택(needsReview): "${entry.label}" ignored → ${entry.ai}`);
    for (const entry of checked.conflicts) deps.log(`[extract]   ⚠️ 규칙·AI 불일치(규칙 유지): "${entry.label}" rule=${entry.rule} ai=${entry.ai}`);
  }

  // 같은 날짜·같은 일정명이 두 파일에 겹치면 하나만 남긴다 · 날짜순
  const seen = new Set<string>();
  const events = all
    .filter((event) => {
      const key = `${event.start}|${event.end ?? ''}|${event.label}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (a.start === b.start ? 0 : a.start < b.start ? -1 : 1));

  const status: AiStatus = statuses.every((value) => value === 'ok')
    ? 'ok'
    : statuses.includes('error')
      ? 'error'
      : (statuses.find((value) => value !== 'ok') ?? 'disabled');
  return {
    events,
    fatal: null,
    meta: {
      sources: files,
      events: events.length,
      byKind: countByKind(events),
      ai: {
        status,
        provider,
        model: status === 'ok' ? classifier.model : null,
        promptTemplateSha256: calendarPromptTemplateSha256(),
        calls,
        agreed,
        adopted,
        conflicts,
        missing,
        error: lastError,
      },
    },
  };
}

function checkCalendarDrift(
  args: ExtractArgs,
  deps: ExtractDeps,
  events: readonly AcademicEvent[],
): { checked: boolean; blocked: boolean; forced: boolean; reasons: string[] } {
  if (events.length === 0 || args.baselinePath === '') return { checked: false, blocked: false, forced: false, reasons: [] };
  let baseline: { kind: string }[] | null = null;
  try {
    baseline = baselineAcademicEvents(JSON.parse(deps.readTextFile(args.baselinePath)) as unknown);
  } catch {
    baseline = null;
  }
  if (baseline === null) return { checked: false, blocked: false, forced: false, reasons: [] };
  const reasons = calendarDriftReasons(baseline, events);
  const blocked = reasons.length > 0 && !args.forcePublish;
  return { checked: true, blocked, forced: reasons.length > 0 && args.forcePublish, reasons };
}

/** 기간 스냅샷 경로 — `--term-page` 우선, 없으면 `data/raw/terms/*.html`(없으면 빈 목록) */
export function resolveTermPages(args: ExtractArgs, deps: ExtractDeps): string[] {
  if (args.termPages.length > 0) return [...args.termPages];
  try {
    return deps
      .listFiles(DEFAULT_TERM_DIR)
      .filter((file) => file.endsWith('.html'))
      .map((file) => `${DEFAULT_TERM_DIR}/${file}`)
      .sort();
  } catch {
    // 디렉터리가 없으면 "기간 스냅샷 없음" 이다(오류 아님 — 방학 기간은 null + 사유 기록)
    return [];
  }
}

function resolveFiles(args: ExtractArgs, deps: ExtractDeps): string[] {
  if (args.files.length > 0) return [...args.files];
  return deps
    .listFiles(DEFAULT_RAW_DIR)
    .filter((file) => file.endsWith('.html'))
    .map((file) => `${DEFAULT_RAW_DIR}/${file}`)
    .sort();
}

/** T34 AI 표 추출 단계의 결과 — `outcome` 이 null 이면 단계를 돌리지 않았다(사유는 `record.reason`) */
interface AiTableStep {
  readonly outcome: AiTableRunOutcome | null;
  readonly record: AiTableRunRecord;
}

function disabledAiTableRecord(args: ExtractArgs): AiTableRunRecord {
  return {
    enabled: false,
    reason: null,
    cap: MAX_AI_TABLE_CALLS,
    pagesSent: 0,
    pagesSkippedByHash: 0,
    calls: 0,
    totalTokens: 0,
    agreedRows: 0,
    keyShiftRows: 0,
    nullMismatchRows: 0,
    contradictedRows: 0,
    rowSetMismatchRows: 0,
    rawAgreedRows: 0,
    rawDisagreedRows: 0,
    disagreedRows: 0,
    blockedPages: [],
    adoptedPages: [],
    droppedPages: [],
    cappedPages: [],
    noTablePages: [],
    fatalIssues: 0,
    model: null,
    promptTemplateSha256: null,
    cachePath: args.aiCachePath,
    draftPath: args.aiDraftPath,
    reportPath: args.aiReportPath,
  };
}

/** 드리프트 게이트를 돌리지 않은 실행의 기록값(소비자가 필드 존재를 가정한다) */
function emptyDriftRecord(args: ExtractArgs, issue: string | null): DriftRunRecord {
  return {
    checked: false,
    blocked: false,
    forced: false,
    reasons: [],
    signals: [],
    baseline: args.baselinePath === '' ? null : args.baselinePath,
    baselineIssue: issue,
    threshold: DRIFT_TRIP_THRESHOLD,
    totals: { before: 0, after: 0, deltaPct: 0 },
    reportPath: args.driftReportPath,
    tablePath: args.driftTablePath,
  };
}

function toDriftRunRecord(drift: DriftReport, args: ExtractArgs): DriftRunRecord {
  return {
    checked: drift.checked,
    blocked: drift.blocked,
    forced: drift.forced,
    reasons: drift.reasons,
    signals: drift.signals.map((signal) => `${signal.id}: ${signal.detail}`),
    baseline: drift.baseline,
    baselineIssue: drift.skippedReason,
    threshold: drift.threshold,
    totals: drift.totals,
    reportPath: args.driftReportPath,
    tablePath: args.driftTablePath,
  };
}

/** 직전 발행본 읽기 — 없거나 손상이면 `baseline: null` + 사유(추측하지 않는다: 게이트를 켜지 않는다) */
function readBaseline(args: ExtractArgs, deps: ExtractDeps): { baseline: ReturnType<typeof parseBaseline>; path: string | null; issue: string | null } {
  if (args.baselinePath === '') return { baseline: null, path: null, issue: '--baseline 이 비었다(게이트 끔)' };
  let raw: string;
  try {
    raw = deps.readTextFile(args.baselinePath);
  } catch (error) {
    return { baseline: null, path: args.baselinePath, issue: `직전 발행본을 읽을 수 없다: ${message(error)}` };
  }
  const parsed = parseBaseline(raw);
  if (parsed === null) {
    return { baseline: null, path: args.baselinePath, issue: `직전 발행본을 해석할 수 없다(형식 오류): ${args.baselinePath}` };
  }
  return { baseline: parsed, path: args.baselinePath, issue: null };
}

/** Stage B 채택 요청 — `aiTableRun` 이 채택 판정한 페이지만 넘어온다(여기서 다시 판단하지 않는다) */
function adoptionRequests(outcome: AiTableRunOutcome | null): AdoptionRequest[] {
  if (outcome === null) return [];
  const requests: AdoptionRequest[] = [];
  for (const page of outcome.pages) {
    if (page.status !== 'adopted' || page.draft === null) continue;
    requests.push({
      page: page.page,
      routeId: page.routeId,
      dayType: page.dayType,
      draft: page.draft,
      evidence: page.reason ?? '검증 4종 통과 · 교차검증 ①0 ②0',
    });
  }
  return requests;
}

/** T35 산출물 — 드리프트/교차검증 **리포트 JSON + 비교 표 텍스트**(사람이 5분 안에 판단하는 근거) */
function writeDriftArtifacts(
  deps: ExtractDeps,
  args: ExtractArgs,
  outcome: AiTableRunOutcome | null,
  drift: DriftReport,
  files: readonly string[],
): { readonly reportPath: string; readonly tablePath: string } {
  const payload = {
    generatedAt: deps.nowIso(),
    schemaVersion: 1,
    gate: 'T35-drift+crosscheck',
    published: true,
    drift,
    crossCheck: outcome === null ? null : crossCheckSummary(outcome),
    inputs: { snapshots: [...files], baseline: args.baselinePath, aiDraft: args.aiDraftPath, aiReport: args.aiReportPath },
  };
  try {
    deps.writeTextFile(args.driftReportPath, `${JSON.stringify(payload, null, 2)}\n`);
    deps.writeTextFile(args.driftTablePath, driftTableText(drift));
    deps.log(`[extract] 드리프트 산출물: 리포트 ${args.driftReportPath} · 비교 표 ${args.driftTablePath}`);
  } catch (error) {
    deps.error(`[extract] 드리프트 산출물 저장 실패: ${message(error)}`);
  }
  return { reportPath: args.driftReportPath, tablePath: args.driftTablePath };
}

/**
 * **발행 보류** 시 산출물(docs/08 §5·§7) — 원본 스냅샷 목록 · AI 초안/리포트 · 비교 표를 남겨
 * 사람이 5분 안에 판단할 수 있게 한다. **발행물(data/timetable.json)은 쓰지 않는다**.
 */
function writeHoldArtifacts(
  deps: ExtractDeps,
  args: ExtractArgs,
  outcome: AiTableRunOutcome | null,
  drift: DriftReport | null,
  reason: string,
  files: readonly string[],
): { readonly driftRecord: DriftRunRecord } {
  const reportPath = args.driftReportPath;
  const tablePath = args.driftTablePath;
  const driftRecord: DriftRunRecord =
    drift === null
      ? { ...emptyDriftRecord(args, '발행 보류(교차검증·기준선) — 드리프트 게이트까지 가지 않았다'), blocked: true, reasons: [reason] }
      : toDriftRunRecord(drift, args);
  const payload = {
    generatedAt: deps.nowIso(),
    schemaVersion: 1,
    gate: 'T35-drift+crosscheck',
    published: false,
    holdReason: reason,
    drift,
    crossCheck: outcome === null ? null : crossCheckSummary(outcome),
    blockedPages: outcome?.blockedPages ?? [],
    inputs: { snapshots: [...files], baseline: args.baselinePath === '' ? null : args.baselinePath, aiDraft: args.aiDraftPath, aiReport: args.aiReportPath },
  };
  try {
    deps.writeTextFile(reportPath, `${JSON.stringify(payload, null, 2)}\n`);
    deps.writeTextFile(
      tablePath,
      drift === null
        ? `T35 발행 보류 — 사유: ${reason}\n(드리프트 게이트 미평가 · 원본: ${files.join(', ')})\n`
        : driftTableText(drift),
    );
    if (outcome !== null) writeAiTableArtifacts(deps, args, outcome);
    deps.log(`[extract] 보류 산출물: 리포트 ${reportPath} · 비교 표 ${tablePath} · 초안 ${args.aiDraftPath} · 스냅샷 ${String(files.length)}개`);
  } catch (error) {
    deps.error(`[extract] 보류 산출물 저장 실패: ${message(error)}`);
  }
  return { driftRecord };
}

/** 교차검증 요약(리포트·보류 아티팩트 공통) */
function crossCheckSummary(outcome: AiTableRunOutcome): Record<string, unknown> {
  const meta = outcome.meta;
  return {
    agreedRows: meta.agreedRows,
    keyShiftRows: meta.keyShiftRows,
    nullMismatchRows: meta.nullMismatchRows,
    contradictedRows: meta.contradictedRows,
    rowSetMismatchRows: meta.rowSetMismatchRows,
    rawAgreedRows: meta.rawAgreedRows,
    rawDisagreedRows: meta.rawDisagreedRows,
    adoptedPages: meta.adoptedPages,
    blockedPages: outcome.blockedPages,
    perPage: outcome.reportArtifact.pages.map((page) => ({
      page: page.page,
      status: page.status,
      agreedRows: page.agreedRows,
      keyShiftRows: page.keyShiftRows,
      nullMismatchRows: page.nullMismatchRows,
      contradictedRows: page.contradictedRows,
      rawAgreedRows: page.rawAgreedRows,
      rawDisagreedRows: page.rawDisagreedRows,
    })),
  };
}

/**
 * ③-b AI 표 추출(T34) — 표 영역이 있는 페이지만 대상.
 *  - `--ai=off`: 건너뛴다(네트워크 0).  - `createTableExtractor` 미주입(기존 하네스): 건너뛴다.
 *  - 호출·검증·집계는 `aiTableRun.ts`(순수)가 하고, 여기서는 **캐시 파일 IO·로그**만 붙인다.
 */
async function extractAiTable(
  args: ExtractArgs,
  deps: ExtractDeps,
  inputs: readonly { file: string; routeId: string; dayType: Snapshot['dayType']; html: string }[],
  base: Timetable,
): Promise<AiTableStep> {
  const skeleton = disabledAiTableRecord(args);
  if (args.aiMode === 'off') {
    deps.log('[extract] AI 표 추출: --ai=off — 건너뛴다(규칙 정본만 발행)');
    return { outcome: null, record: { ...skeleton, reason: 'ai-off' } };
  }
  const factory = deps.createTableExtractor;
  if (factory === undefined) {
    deps.log('[extract] AI 표 추출: 조립 배선 없음(createTableExtractor 미주입) — 건너뛴다');
    return { outcome: null, record: { ...skeleton, reason: 'not-wired' } };
  }

  const jobs: AiTablePageJob[] = [];
  const noTablePages: string[] = [];
  for (const input of inputs) {
    const region = findScheduleTable(input.html);
    if (region === null) {
      // 시간표 표가 없는 페이지(예: 운행 중단 노선) — 표가 없으니 초안도 없다
      noTablePages.push(input.file);
      continue;
    }
    const route = base.routes.find((entry) => entry.id === input.routeId);
    jobs.push({
      request: {
        page: input.file,
        routeId: input.routeId,
        dayType: input.dayType,
        regionText: region.text,
        pageText: pageText(input.html),
      },
      region,
      ruleRows: route?.byDay[input.dayType].trips ?? [],
    });
  }
  if (jobs.length === 0) {
    deps.log(`[extract] AI 표 추출: 대상 0건(표 없는 페이지 ${String(noTablePages.length)}개) — 건너뛴다`);
    return { outcome: null, record: { ...skeleton, reason: 'no-table', noTablePages } };
  }

  const extractor = factory({ model: args.model, noAi: args.noAi, provider: args.aiMode });
  let cacheText: string | null = null;
  try {
    cacheText = deps.readTextFile(args.aiCachePath);
  } catch {
    // 캐시 파일이 없으면 빈 캐시로 시작한다(오류 아님 — 첫 실행)
    cacheText = null;
  }
  const cached = parseTableCache(cacheText);
  if (cached.invalid) {
    deps.log(`[extract] ⚠️ AI 표 캐시 파일을 읽지 못했다(${args.aiCachePath}) — 빈 캐시로 진행한다(호출 증가)`);
  }

  const outcome = await runAiTable({
    jobs,
    noTablePages,
    extractor,
    provider: args.aiMode === 'ollama' ? 'ollama' : 'api',
    cache: cached.cache,
    cap: MAX_AI_TABLE_CALLS,
    log: deps.log,
    nowIso: deps.nowIso,
    nowMs: deps.nowMs,
  });
  try {
    deps.writeTextFile(args.aiCachePath, serializeTableCache(outcome.cache));
  } catch (error) {
    deps.error(`[extract] AI 표 캐시 저장 실패: ${args.aiCachePath} — ${message(error)}`);
  }

  const meta = outcome.meta;
  const passed = outcome.pages.filter((page) => page.status === 'ok' || page.status === 'cached' || page.status === 'adopted').length;
  deps.log(
    `[extract] AI 표: 대상 ${String(jobs.length)}개(표 없음 ${String(noTablePages.length)}개) · 보낸 페이지 ${String(meta.pagesSent)} · 해시 캐시 ${String(meta.pagesSkippedByHash)} · 호출 ${String(meta.calls)}회 · 토큰(추정) ${String(meta.totalTokens)}`,
  );
  deps.log(
    `[extract] AI 표 검증 4종: 통과 ${String(passed)}개 · 폐기 ${String(outcome.dropped.length)}개 · 치명 ${String(outcome.fatalIssues.length)}건 · 상한초과 ${String(outcome.capped.length)}개`,
  );
  deps.log(
    `[extract] 교차검증(§5 정규화 후): 일치 ${String(meta.agreedRows)}행 · ② key-shift ${String(meta.keyShiftRows)}행(경고) · ③ null-vs-값 ${String(meta.nullMismatchRows)}행(경고) · ① 값 모순 ${String(meta.contradictedRows)}행${meta.contradictedRows > 0 ? '(차단)' : ''} · 정규화 전 ${String(meta.rawAgreedRows)}/${String(meta.rawAgreedRows + meta.rawDisagreedRows)}행 · Stage B 채택 ${String(meta.adoptedPages.length)}페이지`,
  );

  return {
    outcome,
    record: {
      enabled: true,
      reason: null,
      cap: MAX_AI_TABLE_CALLS,
      pagesSent: meta.pagesSent,
      pagesSkippedByHash: meta.pagesSkippedByHash,
      calls: meta.calls,
      totalTokens: meta.totalTokens,
      agreedRows: meta.agreedRows,
      keyShiftRows: meta.keyShiftRows,
      nullMismatchRows: meta.nullMismatchRows,
      contradictedRows: meta.contradictedRows,
      rowSetMismatchRows: meta.rowSetMismatchRows,
      rawAgreedRows: meta.rawAgreedRows,
      rawDisagreedRows: meta.rawDisagreedRows,
      disagreedRows: meta.disagreedRows,
      blockedPages: outcome.blockedPages,
      adoptedPages: meta.adoptedPages,
      droppedPages: outcome.dropped,
      cappedPages: outcome.capped,
      noTablePages,
      fatalIssues: outcome.fatalIssues.length,
      model: outcome.model,
      promptTemplateSha256: outcome.promptTemplateSha256,
      cachePath: args.aiCachePath,
      draftPath: args.aiDraftPath,
      reportPath: args.aiReportPath,
    },
  };
}

/** T34 산출물 — **초안 JSON + 검증 리포트**(T35 교차검증 입력). 발행 확정 뒤에만 쓴다. */
function writeAiTableArtifacts(deps: ExtractDeps, args: ExtractArgs, outcome: AiTableRunOutcome): void {
  try {
    deps.writeTextFile(args.aiDraftPath, `${JSON.stringify(outcome.draftArtifact, null, 2)}\n`);
    deps.writeTextFile(args.aiReportPath, `${JSON.stringify(outcome.reportArtifact, null, 2)}\n`);
    deps.log(`[extract] AI 표 산출물: 초안 ${args.aiDraftPath} · 검증 리포트 ${args.aiReportPath}(T35 교차검증 입력)`);
  } catch (error) {
    deps.error(`[extract] AI 표 산출물 저장 실패: ${message(error)}`);
  }
}

function fabricatedRule(sources: readonly SnapshotSource[]): DateRule {
  return {
    kind: 'no-service',
    start: '2026-01-01',
    end: null,
    yearInferred: false,
    dayTypes: [],
    scope: [],
    effect: { appliesTo: 'all-routes' },
    note: '증거용 위조 주입(--inject-fabricated)',
    sourceQuote: '원본에 없는 위조 문장: 셔틀버스 운행 없음',
    sourcePage: sources[0]?.file ?? '',
    extractedBy: 'ai',
    confidence: 1,
    needsReview: false,
  };
}

function buildRecord(
  args: ExtractArgs,
  files: readonly string[],
  candidates: number,
  merged: { readonly accepted: number; readonly dropped: readonly unknown[]; readonly merged: readonly unknown[]; readonly repairs: readonly unknown[]; readonly conflicts: number },
  rules: RuleStructures,
  aiResult: AiStructureResult,
  durationMs: number,
  fatalIssues: readonly ValidationIssue[],
  reviewReasons: readonly string[],
  allIssues: readonly ValidationIssue[],
  aborted: boolean,
  extra?: {
    readonly candidatesRejected?: number;
    readonly needsReview?: number;
    readonly promptChars?: number;
    readonly termPages?: readonly string[];
    readonly aiTable?: AiTableRunRecord;
    readonly drift?: DriftRunRecord;
  },
): RunRecord {
  return {
    generatedAt: new Date().toISOString(),
    schemaVersion: 3,
    termPages: extra?.termPages ?? [],
    model: aiResult.model,
    provider: effectiveProvider(args.aiMode, aiResult.status),
    fallbackReason: resolveFallbackReason(args.aiMode, aiResult.status, aiResult.error),
    aiMode: args.aiMode,
    calls: aiResult.usage.calls,
    truncated: aiResult.usage.truncated,
    promptTokens: aiResult.usage.promptTokens,
    completionTokens: aiResult.usage.completionTokens,
    totalTokens: aiResult.usage.totalTokens,
    promptTemplateSha256: promptTemplateSha256(),
    promptChars: extra?.promptChars ?? 0,
    aiStatus: aiResult.status,
    aiError: aiResult.error,
    durationMs,
    aiDurationMs: aiResult.durationMs,
    files,
    candidates,
    candidatesRejected: extra?.candidatesRejected ?? 0,
    ruleEntries: rules.dateRules.length + rules.terms.length,
    aiDrafts: aiResult.drafts.length,
    aiAccepted: merged.accepted,
    aiDropped: merged.dropped.length,
    aiMerged: merged.merged.length,
    aiRepairs: merged.repairs.length,
    aiConflicts: merged.conflicts,
    needsReview: extra?.needsReview ?? 0,
    dedupedNotices: rules.dedupedNotices,
    fatalIssues,
    reviewReasons,
    output: aborted ? null : args.out,
    dryRun: args.dryRun,
    noAi: args.noAi,
    aiTable: extra?.aiTable ?? disabledAiTableRecord(args),
    drift: extra?.drift ?? emptyDriftRecord(args, '기록 없음'),
  };
  void allIssues;
}

function writeLog(deps: ExtractDeps, args: ExtractArgs, record: RunRecord): void {
  if (args.logPath === '') return;
  try {
    deps.writeTextFile(args.logPath, `${JSON.stringify(record, null, 2)}\n`);
  } catch (error) {
    deps.error(`[extract] 실행 로그 저장 실패: ${args.logPath} — ${message(error)}`);
  }
}

function logSummary(
  deps: ExtractDeps,
  timetable: EnrichedTimetable,
  args: ExtractArgs,
  aiResult: AiStructureResult,
  needsReview: number,
  reviewReasons: readonly string[],
): void {
  deps.log(
    `[extract] 입력 스냅샷 ${String(args.files.length || timetable.source.pages.length)}개 · 후보 문장 ${String(timetable.source.extraction.candidates)}개 · 규칙 항목 ${String(timetable.source.extraction.ruleEntries)}개`,
  );
  deps.log(
    `[extract] AI: mode=${args.aiMode} provider=${timetable.source.extraction.provider} status=${aiResult.status} model=${aiResult.model} 초안=${String(aiResult.drafts.length)} 채택=${String(timetable.source.extraction.aiAccepted)} 버림=${String(timetable.source.extraction.aiDropped)} 인용복구=${String(timetable.source.extraction.aiRepairs)} 충돌=${String(timetable.source.extraction.aiConflicts)} (${String(aiResult.durationMs)}ms)`,
  );
  deps.log(
    `[extract] AI 비용 가드: 호출 ${String(aiResult.usage.calls)}회 · 토큰(추정) prompt ${String(aiResult.usage.promptTokens)} + completion ${String(aiResult.usage.completionTokens)} = ${String(aiResult.usage.totalTokens)} · 잘림 ${String(aiResult.usage.truncated)}건${timetable.source.extraction.fallbackReason === null ? '' : ` · 폴백 사유: ${timetable.source.extraction.fallbackReason}`}`,
  );
  for (const gap of timetable.source.extraction.gaps) {
    deps.log(`[extract] 갭 ${String(gap.gap)} ${gap.name}: ${gap.count}건 — ${gap.where}`);
  }
  const aiExtract = timetable.source.extraction.aiExtract;
  deps.log(
    `[extract] AI 표(§8 기록): 보낸 페이지 ${String(aiExtract.pagesSent)} · 해시 캐시 ${String(aiExtract.pagesSkippedByHash)} · 호출 ${String(aiExtract.calls)}회 · 토큰(추정) ${String(aiExtract.totalTokens)} · 교차검증(정규화 후) 일치 ${String(aiExtract.agreedRows)}행 · ① 값 모순 ${String(aiExtract.contradictedRows)} · ② key-shift ${String(aiExtract.keyShiftRows)} · ③ null-vs-값 ${String(aiExtract.nullMismatchRows)} · 정규화 전 ${String(aiExtract.rawAgreedRows)}/${String(aiExtract.rawAgreedRows + aiExtract.rawDisagreedRows)}행 · Stage B 채택 페이지 ${String(aiExtract.adoptedPages.length)}`,
  );
  deps.log(
    `[extract] 드리프트(§7): checked=${String(aiExtract.drift.checked)} blocked=${String(aiExtract.drift.blocked)} forced=${String(aiExtract.drift.forced ?? false)} reasons=${String(aiExtract.drift.reasons.length)}`,
  );
  deps.log(`[extract] dateRules ${String(timetable.dateRules.length)}건 · terms ${String(timetable.terms.length)}건 · notices 중복 제거 ${String(timetable.source.extraction.dedupedNotices)}건`);
  if (timetable.academicEvents !== undefined) {
    const byKind = countByKind(timetable.academicEvents);
    deps.log(
      `[extract] academicEvents ${String(timetable.academicEvents.length)}건 — ${Object.entries(byKind)
        .map(([kind, count]) => `${kind} ${String(count)}`)
        .join(' · ')}`,
    );
  }
  deps.log(
    `[extract] 편별 조건 ${String(countTripConditions(timetable))}건(원문 note 구조화) · 기간 스냅샷 ${String(timetable.source.extraction.termSources.length)}개`,
  );
  deps.log(`[extract] needsReview ${String(needsReview)}건${needsReview > 0 ? ` — ${reviewReasons.length}건의 검증 경고` : ''}`);
  for (const reason of reviewReasons) deps.log(`[extract]   ⚠️ ${reason}`);
  deps.log('[extract] 검증 통과(치명 0) · schemaVersion=3 · v1 표(행·시각·열) 보존 확인');
}

/** 산출물에서 편별 조건이 붙은 행 수를 센다(모니터링 로그용). */
function countTripConditions(timetable: EnrichedTimetable): number {
  let total = 0;
  for (const route of timetable.routes) {
    for (const dayType of ['weekday', 'saturday', 'sunday'] as const) {
      for (const row of route.byDay[dayType].trips) {
        if ('service' in row) total += 1;
      }
    }
  }
  return total;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 산출물 `extraction.provider` — **실제로 AI 를 받은 경로**.
 * `off`(의도) · 키 없음 · 실패(폴백)는 모두 `rule-only` 다(사유는 `fallbackReason`).
 */
export function effectiveProvider(mode: AiMode, status: AiStatus): AiProvider {
  if (status !== 'ok') return 'rule-only';
  if (mode === 'ollama') return 'ollama';
  if (mode === 'api') return 'api';
  return 'rule-only';
}

/** 규칙 전용으로 내려간 **사유**(정상 사용·의도된 off 는 null — 모니터링 지표, docs/02 부록 A-2) */
export function resolveFallbackReason(mode: AiMode, status: AiStatus, error: string | null): string | null {
  if (mode === 'off') return null;
  if (status === 'ok') return null;
  return error !== null && error !== '' ? error : `AI 사용 불가(${status})`;
}

export { hasFatal, DEFAULT_TIMEOUT_MS };

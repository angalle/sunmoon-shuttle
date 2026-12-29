// term_due.mjs — 새 학기·방학 시간표를 **넣을 때가 됐는지** 학사력으로 정한다(docs/14 §3).
//
//   npm run term:due [-- --json=data/timetable.json --today=YYYY-MM-DD]
//   → 표준 출력에 사유, 넣을 것이 있으면 `due=true`, 없으면 `due=false`
//
// 학교에 접속하지 않는다. 개강일·방학 시작일 14일 전부터 30일 뒤까지, 그 시간표가 아직 없으면 due=true.
// 매주 한 번 돌려도 전환일 전에 반드시 한 번은 걸린다. 판단 근거가 없으면 알리는 쪽(due=true)으로 실패한다.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { ANCHOR_KINDS, todayKst } from '../.github/scripts/schedule_gate.mjs';

/** 학교는 시간표 PDF 를 약 2주 전에 올린다(2026년: 6/2 · 8/19 · 12/3) */
export const LEAD_DAYS = 14;
export const LATE_DAYS = 30;
/** 개강 뒤에 시간표가 고쳐지곤 한다(2026-03-16 수정, 2024-09-13 변경) → 개강 15~21일 뒤 한 주 동안 다시 확인한다 */
export const RECHECK_DAYS = [15, 21];
/** 학사력의 전환일과 셔틀 시간표의 시작일이 이만큼 어긋나도 같은 학기·방학으로 본다 */
const SAME_TERM_DAYS = 14;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/**
 * @param {unknown} timetable 발행 JSON
 * @param {string} today YYYY-MM-DD (KST)
 * @returns {{ due: boolean, reason: string }}
 */
export function termDue(timetable, today) {
  const data = timetable && typeof timetable === 'object' ? timetable : {};
  const events = Array.isArray(data.academicEvents) ? data.academicEvents : [];
  const anchors = events
    .filter((event) => event && ANCHOR_KINDS.includes(event.kind) && ISO.test(event.start ?? ''))
    .sort((a, b) => dayNumber(a.start) - dayNumber(b.start));
  const t = dayNumber(today);

  for (const anchor of anchors) {
    const left = dayNumber(anchor.start) - t;
    if (left > LEAD_DAYS || left < -LATE_DAYS) continue;
    const loaded = anchor.kind === 'semester-start' ? data.semester?.startsOn : data.vacationTimetable?.start;
    if (ISO.test(loaded ?? '') && Math.abs(dayNumber(loaded) - dayNumber(anchor.start)) <= SAME_TERM_DAYS) {
      if (anchor.kind === 'semester-start' && -left >= RECHECK_DAYS[0] && -left <= RECHECK_DAYS[1]) {
        return { due: true, reason: `${anchor.start} ${anchor.label} ${String(-left)}일 뒤 — 학교가 시간표를 고쳤는지 한 번 더 확인` };
      }
      if (anchor.kind === 'semester-start' || data.vacationTimetable.routes?.length > 0) continue;
    }
    const when = left > 0 ? `${String(left)}일 전` : left === 0 ? '당일' : `${String(-left)}일 지남`;
    return { due: true, reason: `${anchor.start} ${anchor.label} (${when}) — 이 시간표가 아직 앱에 없음` };
  }

  const next = anchors.find((anchor) => dayNumber(anchor.start) - LEAD_DAYS > t);
  if (!next) return { due: true, reason: '다음 개강일·방학 시작일이 없음 — 새 학년도 학사력을 받아야 함' };
  return { due: false, reason: `할 일 없음 — 다음은 ${next.start} ${next.label}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (name, fallback) => process.argv.slice(2).find((v) => v.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const today = arg('today', todayKst());
  const { due, reason } = termDue(JSON.parse(readFileSync(arg('json', 'data/timetable.json'), 'utf8')), today);
  console.log(`${today} · ${reason}\ndue=${String(due)}`);
}

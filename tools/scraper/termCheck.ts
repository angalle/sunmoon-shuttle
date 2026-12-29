/**
 * 학기가 바뀔 때 **사람이 시켜서** 학교 원본을 한 번 확인한다(docs/14 §3). 예약으로 돌리지 않는다.
 *
 *   npm run term:check
 *
 * 학사력 파일 · 학기 시간표 페이지 · 방학 시간표 원본을 차례로 확인한다. 하나가 실패해도 나머지는 확인하고,
 * 바뀐 것만 `data/raw` 에 저장한다. 커밋·배포는 하지 않는다.
 */
import { execFileSync } from 'node:child_process';

import { updateTimetablePages } from './fetchPages.js';
import { checkVacationSource } from './vacationSource.js';

const STEPS: readonly (readonly [string, () => string | Promise<string>])[] = [
  ['학사력', () => execFileSync('bash', ['scripts/calendar_fetch.sh'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim().split('\n').slice(-1)[0] ?? ''],
  ['학기 시간표', updateTimetablePages],
  ['방학 시간표', checkVacationSource],
];

for (const [name, run] of STEPS) {
  try {
    console.log(`${name}: ${await run()}`);
  } catch (error) {
    console.error(`${name}: 실패 — ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

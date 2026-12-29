/**
 * `Snapshot` → 학교 페이지와 같은 뼈대의 HTML. `parseSnapshot` 으로 다시 읽으면 같은 값이 나온다.
 *
 * 추출 배치는 `data/raw/*.html` 을 읽는다. 학기 시간표를 PDF 로 받아도 그 뒤 단계를 그대로 쓰려고,
 * PDF 에서 읽은 표를 이 모양으로 저장한다. 첫 줄 주석에 어느 PDF 인지 적는다.
 */
import type { Snapshot } from './types.js';

const escape = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const HALL_NOTICE = '학생회관 승차 가능 시간';

export function renderSnapshot(snapshot: Snapshot, origin: string): string {
  const cells = (tag: 'th' | 'td', values: readonly unknown[]): string =>
    `<tr>${values.map((value) => `<${tag}>${escape(value === null || value === undefined ? 'Χ' : String(value))}</${tag}>`).join('')}</tr>`;
  const hall = snapshot.notices.filter((notice) => notice.raw.startsWith(HALL_NOTICE));
  const listed = snapshot.notices.filter((notice) => !notice.raw.startsWith(HALL_NOTICE));
  return [
    `<!-- 학교 PDF 에서 옮긴 표: ${origin.replaceAll('--', '- -')} -->`,
    `<h4 class="title22">${escape(snapshot.routeTitle)}</h4>`,
    ...(snapshot.path === null ? [] : [`<p>- 운행노선: ${escape(snapshot.path)}</p>`]),
    ...(snapshot.period === null ? [] : [`<h4>${escape(snapshot.period.title)}</h4>`]),
    '<table>',
    cells('th', snapshot.columns),
    ...snapshot.trips.map((trip) => cells('td', snapshot.keys.map((key) => trip[key]))),
    '</table>',
    ...hall.map((notice) => `<p>${escape(notice.raw)}</p>`),
    '<div>노선별 시내버스 참고</div>',
    ...snapshot.busRefs.map((ref) => `<div>- ${escape(ref.to)} : ${escape(ref.line)}번(${escape(ref.stop)})</div>`),
    '<div>안내사항</div>',
    ...listed.map((notice) => `<div>${escape(notice.raw)}</div>`),
    '<div class="manager_wrap">',
    ...(snapshot.contacts === null
      ? []
      : [`콘텐츠 관리 담당 : <strong>${escape(snapshot.contacts.team)}</strong> Tel : <strong>${escape(snapshot.contacts.tel)}</strong>`]),
    ...(snapshot.sourceUpdatedAt === null ? [] : [`최근 업데이트 : <strong>${snapshot.sourceUpdatedAt}</strong>`]),
    '</div>',
    '',
  ].join('\n');
}

/** 학기 전환 때 시켜서 돌리는 확인(`npm run term:due` · `npm run term:check`) — docs/14 §3 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// @ts-expect-error — 실행 스크립트(.mjs)라 타입 선언이 없다
import { termDue } from '../../scripts/term_due.mjs';
import { findSourceUrls, knownHashes, sha256 } from '../../tools/scraper/vacationSource';

const due = termDue as (timetable: unknown, today: string) => { due: boolean; reason: string };

const DATA = {
  semester: { startsOn: '2026-09-01' },
  vacationTimetable: { start: '2026-12-15', routes: [{}] },
  academicEvents: [
    { kind: 'semester-start', start: '2026-09-01', label: '개강' },
    { kind: 'vacation-start', start: '2026-12-15', label: '동계방학' },
    { kind: 'semester-start', start: '2027-03-02', label: '개강' },
    { kind: 'vacation-start', start: '2027-06-15', label: '하계방학' },
    { kind: 'holiday', start: '2027-01-01', label: '신정' },
  ],
};

describe('term_due — 새 시간표를 넣을 때인지', () => {
  it('전환일 8일 전부터 30일 뒤까지 알린다', () => {
    expect(due(DATA, '2027-02-21').due).toBe(false);
    expect(due(DATA, '2027-02-22')).toMatchObject({ due: true, reason: expect.stringContaining('2027-03-02') });
    expect(due(DATA, '2027-04-01').due).toBe(true);
    expect(due(DATA, '2027-04-02').due).toBe(false);
  });

  it('이미 넣은 학기·방학은 다시 알리지 않는다', () => {
    expect(due(DATA, '2026-12-15').due).toBe(false);
    expect(due({ ...DATA, semester: { startsOn: '2027-03-03' } }, '2027-03-02').due).toBe(false);
  });

  it('방학 기간만 있고 시각이 비어 있으면 알린다', () => {
    expect(due({ ...DATA, vacationTimetable: { start: '2026-12-15', routes: [] } }, '2026-12-15').due).toBe(true);
  });

  it('매주 월요일에만 확인해도 모든 전환일 전에 한 번은 걸린다', () => {
    for (let offset = 0; offset < 7; offset += 1) {
      const days = [0, 1].map((week) => new Date(Date.UTC(2027, 1, 22 + offset - 7 + week * 7)).toISOString().slice(0, 10));
      expect(days.some((day) => day < '2027-03-02' && due(DATA, day).due), days.join()).toBe(true);
    }
  });

  it('다음 전환일을 모르면 알리는 쪽으로 실패한다', () => {
    expect(due(null, '2027-01-01').due).toBe(true);
    expect(due(DATA, '2027-08-01').due).toBe(true);
  });
});

describe('방학 시간표 원본 찾기', () => {
  it('편집기로 올린 그림과 PDF 만 고르고 메뉴 그림·시내버스 파일은 뺀다', () => {
    const html = `
      <img src="/images/main/logo2.png"><a href="/Page/Board/BDownload.aspx?fno=31284">시내버스 970번</a>
      <a href="https://fileimage.sunmoon.ac.kr/SMHome_Images/0011/46378/x/photo_20250610142117.png">승강장</a>
      <p><img alt="" src="https://fileimage.sunmoon.ac.kr/SMHome_Images/CrossEditor/images/000013/2026-동계.jpg" /></p>
      <p><img src="https://fileimage.sunmoon.ac.kr/SMHome_Images/CrossEditor/images/000013/2026-동계.jpg"></p>
      <a class="btn" href='/files/shuttle.pdf'>방학 시간표</a>`;
    expect(findSourceUrls(html)).toEqual([
      'https://fileimage.sunmoon.ac.kr/SMHome_Images/CrossEditor/images/000013/2026-%EB%8F%99%EA%B3%84.jpg',
      'https://lily.sunmoon.ac.kr/files/shuttle.pdf',
    ]);
    expect(findSourceUrls('<p>준비 중</p>')).toEqual([]);
  });

  it('시각을 옮겨 적은 방학 파일에는 원본 해시가 있다', () => {
    const dir = 'data/raw/vacation';
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
      const content = readFileSync(`${dir}/${file}`, 'utf8');
      if ((JSON.parse(content) as { routes: unknown[] }).routes.length === 0) continue;
      expect([...knownHashes([content])][0], file).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(sha256(new TextEncoder().encode('abc'))).toMatch(/^ba7816bf/);
  });
});

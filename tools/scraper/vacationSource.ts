/**
 * 방학 시간표 원본(그림·PDF) 확인 — `npm run term:check` 가 부른다(docs/14 §3).
 *
 * 학교는 방학 시간표를 그림 한 장으로 올린다. 시각은 사람이 보고 옮기지만, **원본이 바뀌었는지**는
 * 옮길 때 적어 둔 해시(`data/raw/vacation/*.json` 의 `sourceSha256`)와 비교해 알 수 있다.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

import { downloadBytes } from './fetchPages.js';
import { ScrapeError } from './types.js';

export const VACATION_PAGE = 'https://lily.sunmoon.ac.kr/Page2/About/About08_04_03_01_01.aspx';
const VACATION_DIR = 'data/raw/vacation';
/** 새 원본을 두는 곳(커밋하지 않는다) */
const NEW_DIR = join(VACATION_DIR, '_new');

/** 방학 페이지에서 시간표 파일 주소를 찾는다: 본문 편집기로 올린 그림과 PDF 링크. */
export function findSourceUrls(html: string): string[] {
  const urls = [...html.matchAll(/<(?:img|a|iframe|embed)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)]
    .map((match) => (match[1] ?? '').replaceAll('&amp;', '&'))
    .filter((url) => /\/CrossEditor\/.+\.(?:jpe?g|png|gif|webp)(?:\?|$)/i.test(url) || /\.pdf(?:\?|$)/i.test(url))
    .map((url) => new URL(url, VACATION_PAGE).href);
  return [...new Set(urls)];
}

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** 이미 옮겨 적은 원본들의 해시 */
export function knownHashes(files: readonly string[]): Set<string> {
  return new Set(
    files.flatMap((content) => {
      const hash = (JSON.parse(content) as { sourceSha256?: unknown }).sourceSha256;
      return typeof hash === 'string' ? [hash] : [];
    }),
  );
}

/** 방학 시간표 원본을 받아 처음 보는 파일만 `_new/` 에 저장하고, 결과를 한 줄로 돌려준다. */
export async function checkVacationSource(): Promise<string> {
  const urls = findSourceUrls(new TextDecoder().decode(await downloadBytes(VACATION_PAGE)));
  if (urls.length === 0) throw new ScrapeError(`방학 시간표 그림·PDF 를 찾지 못했습니다 — 페이지를 직접 확인하세요: ${VACATION_PAGE}`);

  const known = knownHashes(
    readdirSync(VACATION_DIR).filter((file) => file.endsWith('.json')).map((file) => readFileSync(join(VACATION_DIR, file), 'utf8')),
  );
  rmSync(NEW_DIR, { recursive: true, force: true });
  const saved: string[] = [];
  for (const url of urls) {
    const bytes = await downloadBytes(url);
    const hash = sha256(bytes);
    if (known.has(hash)) continue;
    mkdirSync(NEW_DIR, { recursive: true });
    const path = join(NEW_DIR, `${hash.slice(0, 12)}${extname(new URL(url).pathname).toLowerCase()}`);
    writeFileSync(path, bytes);
    saved.push(`${path} (sha256 ${hash})`);
  }
  if (saved.length === 0) return `변경 없음 (원본 ${String(urls.length)}개 확인)`;
  return `바뀜 — 보고 옮겨야 함: ${saved.join(', ')}`;
}

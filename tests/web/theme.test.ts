/**
 * 화면 테마 선택(2026-11-23 · 설정 시트 "자동·라이트·다크") — 정적 계약 + 순수 함수.
 *
 * - 다크 값은 두 곳(① 자동 = 미디어 쿼리 ② 사용자가 다크를 고름 = `[data-theme='dark']`)에 적힌다 → 값이 같아야 한다.
 * - index.html 인라인 스크립트(깜빡임 방지)와 shared/lib/theme.ts 는 같은 저장 키를 써야 한다.
 * 런타임 확인(DOM)은 브라우저에서 한다(jsdom 미설치).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  THEME_STORAGE_KEY,
  parseThemePreference,
  readThemePreference,
} from '../../src/adapters/in/web/shared/lib/theme';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8');
const tokensCss = read('src/adapters/in/web/shared/ui/styles/tokens.css');
const indexHtml = read('index.html');

function declarations(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  expect(start).toBeGreaterThan(-1);
  const open = css.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') depth -= 1;
    if (depth === 0) {
      end = i;
      break;
    }
  }
  const out: Record<string, string> = {};
  for (const m of css.slice(open, end).matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) {
    if (m[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2].trim();
  }
  return out;
}

describe('다크 토큰 — 자동/직접 선택 두 블록이 같은 값', () => {
  it('자동 블록은 라이트를 고른 경우를 뺀다', () => {
    expect(tokensCss).toMatch(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme='light'\]\)\s*\{/);
  });

  it('직접 다크 블록이 자동 블록과 같은 이름·값을 갖는다', () => {
    const auto = declarations(tokensCss, ":root:not([data-theme='light'])");
    const explicit = declarations(tokensCss, ":root[data-theme='dark']");
    expect(Object.keys(auto).length).toBeGreaterThan(30);
    expect(explicit).toEqual(auto);
  });
});

describe('저장 키·값 해석', () => {
  it('index.html 인라인 스크립트가 같은 키를 읽는다', () => {
    expect(indexHtml).toContain(`localStorage.getItem('${THEME_STORAGE_KEY}')`);
    expect(indexHtml).toContain("t === 'light' || t === 'dark'");
  });

  it('모르는 값·없음은 auto', () => {
    expect(parseThemePreference(null)).toBe('auto');
    expect(parseThemePreference('blue')).toBe('auto');
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
  });

  it('저장소가 없거나 읽기가 던지면 auto', () => {
    expect(readThemePreference(null)).toBe('auto');
    const throwing = { getItem: (): string | null => { throw new Error('blocked'); }, setItem: (): void => undefined };
    expect(readThemePreference(throwing)).toBe('auto');
    const stored = { getItem: (): string | null => 'dark', setItem: (): void => undefined };
    expect(readThemePreference(stored)).toBe('dark');
  });
});

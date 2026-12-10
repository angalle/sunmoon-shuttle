/**
 * 테마 유틸 (shared/lib) — CSS 토큰(tokens.css)을 **읽어서** 브라우저 UI 에 반영하고,
 * 사용자가 고른 화면 테마(자동·라이트·다크)를 `<html data-theme>` 로 적용한다.
 *
 * 왜: `index.html` 의 `<meta name="theme-color">` 는 색을 하드코딩할 수밖에 없는 자리다.
 *     그 값을 코드/토큰 이중으로 관리하지 않으려고 **토큰에서 읽어** 채운다(하드코딩 금지 규율).
 *     라이트/다크 전환(`prefers-color-scheme` · 설정 시트의 테마 선택)도 브라우저 UI 색에 반영한다.
 *
 * 테마 선택(2026-11-23 사용자 결정 "설정 버튼에서 바꿀 수 있게")
 * - `auto`  : `data-theme` 없음 → tokens.css 의 `@media (prefers-color-scheme: dark)` 가 정한다(예전 동작).
 * - `light` : `data-theme="light"` → 다크 미디어 블록이 `:root:not([data-theme='light'])` 라 적용되지 않는다.
 * - `dark`  : `data-theme="dark"` → `:root[data-theme='dark']` 블록이 다크 값을 적용한다.
 * 첫 화면 깜빡임을 막으려고 `index.html` 의 인라인 스크립트가 **같은 키·같은 규칙**으로 먼저 적용한다
 * (tests/web/theme.test.ts 가 키·값이 어긋나지 않는지 묶는다).
 *
 * shared 계층 규칙: features/·store·api 를 알지 않는다(순수 DOM/CSS API 만 사용).
 */
import type { KeyValueStorage } from './storage';

export type ThemePreference = 'auto' | 'light' | 'dark';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['auto', 'light', 'dark'];

/** localStorage 키 — index.html 인라인 스크립트와 같은 값이어야 한다. */
export const THEME_STORAGE_KEY = 'sunmoon-shuttle:theme';

/** 저장값 → 선택. 모르는 값·없음은 `auto`(기기 설정을 따른다). */
export function parseThemePreference(value: string | null): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'auto';
}

export function readThemePreference(storage: KeyValueStorage | null): ThemePreference {
  if (storage === null) return 'auto';
  try {
    return parseThemePreference(storage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

/** `<html>` 에 선택을 적용한다 — `auto` 는 속성을 지워 미디어 쿼리에 맡긴다. */
export function applyThemePreference(preference: ThemePreference, root: HTMLElement = document.documentElement): void {
  if (preference === 'auto') {
    root.removeAttribute('data-theme');
    root.style.removeProperty('color-scheme');
  } else {
    root.setAttribute('data-theme', preference);
    // 스크롤바·폼 컨트롤 같은 브라우저 기본 UI 도 같은 쪽으로 맞춘다(meta color-scheme 은 "light dark").
    root.style.setProperty('color-scheme', preference);
  }
  refreshThemeColor();
}

/** 저장 + 적용. 저장이 막힌 환경(프라이빗 모드)에서도 이번 화면에는 적용된다. */
export function setThemePreference(storage: KeyValueStorage | null, preference: ThemePreference): void {
  if (storage !== null) {
    try {
      storage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // 저장 실패는 삼킨다 — 이번 화면에는 적용된다.
    }
  }
  applyThemePreference(preference);
}

/** 루트(:root)에서 CSS 변수 값을 읽는다(없으면 빈 문자열). */
export function readCssToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** `<meta name="theme-color">` 를 현재 테마의 `--color-bg` 로 맞춘다. */
export function refreshThemeColor(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta === null) return;
  const background = readCssToken('--color-bg');
  if (background === '') return; // 토큰을 못 읽으면 지금 값을 그대로 둔다(빈 값으로 덮지 않는다).
  meta.setAttribute('content', background);
}

/**
 * `<meta name="theme-color">` 를 현재 테마의 `--color-bg` 로 맞추고,
 * 시스템 테마가 바뀔 때마다 다시 맞춘다. 반환값 = 즉시 재적용 함수.
 */
export function initThemeColor(): () => void {
  refreshThemeColor();
  // 스타일시트가 늦게 적용되는 환경(개발 서버 HMR 등) 대비 — 로드 후 한 번 더.
  window.addEventListener('load', refreshThemeColor, { once: true });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshThemeColor);
  return refreshThemeColor;
}

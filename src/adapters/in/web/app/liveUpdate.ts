/**
 * 앱 라이브 업데이트(OTA) (app/) — 2026-11-23 사용자 결정 "푸시 한 번으로 웹·Android·iOS 화면이 같이 바뀌게".
 *
 * 흐름
 * 1. main push → deploy.yml 이 웹을 배포하면서 `dist/ota/<버전>.zip` + `dist/ota/latest.json` 도 올린다
 *    (scripts/make_ota_bundle.mjs).
 * 2. 앱(Capacitor)이 켜질 때·화면에 돌아올 때 `latest.json` 을 읽어, 지금 돌고 있는 화면 버전과 다르면 zip 을 받아 둔다.
 * 3. 받은 묶음은 `next()` 로 예약 → 앱이 **백그라운드로 가거나 다시 켜질 때** 바뀐다(쓰는 중에 화면이 갑자기 바뀌지 않는다).
 * 4. 새 화면이 뜨면 `notifyAppReady()` 를 부른다. 10초 안에 못 부르면(새 묶음이 깨졌으면) 플러그인이 이전 화면으로 되돌린다.
 *
 * 안전장치
 * - `OTA_COMPAT`: 네이티브 껍데기(플러그인·권한 등)와 화면 코드가 맞물리는 세대 번호. **네이티브를 바꿔 스토어에 올릴 때만** 올린다.
 *   매니페스트의 compat 이 앱의 값과 다르면 받지 않는다(옛 앱에 새 네이티브가 필요한 화면이 들어가는 것을 막는다).
 * - sha256 체크섬을 플러그인에 넘겨 받은 파일을 검증한다.
 * - 외부 통계 전송은 끈다(capacitor.config.json `statsUrl: ""`) — 개인정보처리방침 "수집 없음" 유지.
 * - 웹(브라우저)에서는 아무것도 하지 않는다. 실패는 조용히 넘어간다(앱은 지금 화면으로 계속 동작).
 *
 * 런타임 의존성 0 원칙(docs/01 §2): `@capgo/capacitor-updater` JS 를 import 하지 않고
 * Capacitor 가 주입한 전역 브리지(`window.Capacitor.Plugins.CapacitorUpdater`)로 부른다.
 */
import { isNativeApp } from '../shared/lib/platform';

/** 네이티브 껍데기 세대 — 네이티브 변경(플러그인 추가·제거 등)으로 스토어에 새로 올릴 때만 1 올린다. */
export const OTA_COMPAT = 1;

/** 지금 돌고 있는 화면 코드의 버전(빌드가 주입 — vite.config.ts BUILD_VERSION). */
export const BUNDLE_VERSION: string = String(import.meta.env.VITE_BUNDLE_VERSION ?? 'dev');

/** 매니페스트 주소 — 실기기 검증용으로만 빌드 때 `VITE_OTA_MANIFEST_URL` 로 바꿀 수 있다(배포 빌드는 기본값). */
export const OTA_MANIFEST_URL: string =
  String(import.meta.env.VITE_OTA_MANIFEST_URL ?? '') || 'https://angalle.github.io/sunmoon-shuttle/ota/latest.json';

export interface OtaManifest {
  readonly version: string;
  /** zip 주소 — 매니페스트 기준 상대 경로 가능 */
  readonly url: string;
  readonly compat: number;
  readonly sha256: string;
}

export type OtaDecision =
  | { readonly kind: 'skip'; readonly reason: 'invalid' | 'compat' | 'same' }
  | { readonly kind: 'download'; readonly version: string; readonly url: string; readonly sha256: string };

/** 매니페스트 JSON 을 검증한다 — 모양이 다르면 null. */
export function parseOtaManifest(value: unknown): OtaManifest | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const { version, url, compat, sha256 } = record;
  if (typeof version !== 'string' || version === '') return null;
  if (typeof url !== 'string' || url === '') return null;
  if (typeof compat !== 'number' || !Number.isInteger(compat)) return null;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  return { version, url, compat, sha256 };
}

/** 받을지 판단(순수) — 세대가 같고 버전이 다를 때만 받는다. */
export function decideOtaUpdate(
  manifest: OtaManifest | null,
  running: { readonly version: string; readonly compat: number },
  manifestUrl: string = OTA_MANIFEST_URL,
): OtaDecision {
  if (manifest === null) return { kind: 'skip', reason: 'invalid' };
  if (manifest.compat !== running.compat) return { kind: 'skip', reason: 'compat' };
  if (manifest.version === running.version) return { kind: 'skip', reason: 'same' };
  return { kind: 'download', version: manifest.version, url: new URL(manifest.url, manifestUrl).href, sha256: manifest.sha256 };
}

/* ── 네이티브 브리지 ── */

interface BundleInfo {
  readonly id: string;
  readonly version: string;
  readonly status: string;
}

interface UpdaterPlugin {
  notifyAppReady(): Promise<unknown>;
  download(options: { url: string; version: string; checksum?: string }): Promise<BundleInfo>;
  next(options: { id: string }): Promise<unknown>;
  list(): Promise<{ bundles: BundleInfo[] }>;
}

function updaterPlugin(): UpdaterPlugin | null {
  const cap = (window as unknown as { Capacitor?: { Plugins?: Record<string, unknown> } }).Capacitor;
  const plugin = cap?.Plugins?.['CapacitorUpdater'];
  return plugin === undefined || plugin === null ? null : (plugin as UpdaterPlugin);
}

export interface LiveUpdateOptions {
  readonly fetchJson?: (url: string) => Promise<unknown>;
  readonly plugin?: UpdaterPlugin | null;
  readonly native?: boolean;
}

/** 확인 1회 — 받을 게 있으면 받아서 다음 실행에 쓰도록 예약한다. 결과(디버그·테스트용)를 돌려준다. */
export async function checkForLiveUpdate(options: LiveUpdateOptions = {}): Promise<OtaDecision | 'unavailable' | 'error'> {
  const plugin = options.plugin === undefined ? updaterPlugin() : options.plugin;
  if (!(options.native ?? isNativeApp()) || plugin === null) return 'unavailable';
  try {
    const fetchJson =
      options.fetchJson ??
      (async (url: string): Promise<unknown> => {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
        return (await response.json()) as unknown;
      });
    const decision = decideOtaUpdate(parseOtaManifest(await fetchJson(OTA_MANIFEST_URL)), {
      version: BUNDLE_VERSION,
      compat: OTA_COMPAT,
    });
    if (decision.kind !== 'download') return decision;
    // 이미 받아 둔 같은 버전이 있으면 다시 받지 않고 예약만 한다.
    const { bundles } = await plugin.list();
    const existing = bundles.find((bundle) => bundle.version === decision.version && bundle.status !== 'error');
    const bundle =
      existing ?? (await plugin.download({ url: decision.url, version: decision.version, checksum: decision.sha256 }));
    await plugin.next({ id: bundle.id });
    return decision;
  } catch (error: unknown) {
    console.warn('[ota] 라이브 업데이트 확인 실패 — 지금 화면으로 계속 동작합니다.', error);
    return 'error';
  }
}

/** 앱 시작 시 1회 — 새 화면이 정상적으로 떴다고 알리고, 업데이트를 확인한다. 화면 복귀 때도 다시 확인한다. */
export function startLiveUpdates(): void {
  const plugin = updaterPlugin();
  if (!isNativeApp() || plugin === null) return;
  // 반드시 먼저 — 못 부르면 10초 뒤 플러그인이 이 묶음을 실패로 보고 되돌린다.
  void plugin.notifyAppReady().catch(() => undefined);
  let running = false;
  const check = (): void => {
    if (running) return;
    running = true;
    void checkForLiveUpdate({ plugin }).finally(() => {
      running = false;
    });
  };
  check();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
}

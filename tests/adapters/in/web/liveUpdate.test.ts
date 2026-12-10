/**
 * 앱 라이브 업데이트(OTA) — 판단(순수)과 플러그인 호출 순서. (src/adapters/in/web/app/liveUpdate.ts)
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  BUNDLE_VERSION,
  OTA_COMPAT,
  checkForLiveUpdate,
  decideOtaUpdate,
  parseOtaManifest,
} from '../../../../src/adapters/in/web/app/liveUpdate';

const SHA = 'a'.repeat(64);
const manifest = { version: 'v2', url: 'v2.zip', compat: OTA_COMPAT, sha256: SHA };

describe('parseOtaManifest', () => {
  it('정상 모양만 받는다', () => {
    expect(parseOtaManifest(manifest)).toEqual(manifest);
    expect(parseOtaManifest(null)).toBeNull();
    expect(parseOtaManifest({ ...manifest, sha256: 'xyz' })).toBeNull();
    expect(parseOtaManifest({ ...manifest, compat: '1' })).toBeNull();
    expect(parseOtaManifest({ ...manifest, version: '' })).toBeNull();
  });
});

describe('decideOtaUpdate', () => {
  const running = { version: 'v1', compat: OTA_COMPAT };

  it('세대 같고 버전 다르면 받는다 — zip 주소는 매니페스트 기준으로 푼다', () => {
    expect(decideOtaUpdate(parseOtaManifest(manifest), running, 'https://x.test/app/ota/latest.json')).toEqual({
      kind: 'download',
      version: 'v2',
      url: 'https://x.test/app/ota/v2.zip',
      sha256: SHA,
    });
  });

  it('같은 버전·다른 세대·깨진 매니페스트는 건너뛴다', () => {
    expect(decideOtaUpdate(parseOtaManifest({ ...manifest, version: 'v1' }), running)).toEqual({ kind: 'skip', reason: 'same' });
    expect(decideOtaUpdate(parseOtaManifest({ ...manifest, compat: OTA_COMPAT + 1 }), running)).toEqual({ kind: 'skip', reason: 'compat' });
    expect(decideOtaUpdate(null, running)).toEqual({ kind: 'skip', reason: 'invalid' });
  });
});

function fakePlugin(bundles: { id: string; version: string; status: string }[] = []) {
  return {
    notifyAppReady: vi.fn(async () => ({})),
    download: vi.fn(async (o: { url: string; version: string }) => ({ id: 'new-id', version: o.version, status: 'pending' })),
    next: vi.fn(async () => ({})),
    list: vi.fn(async () => ({ bundles })),
  };
}

describe('checkForLiveUpdate', () => {
  const newer = { ...manifest, version: `${BUNDLE_VERSION}-next` };

  it('웹(네이티브 아님)·플러그인 없음은 아무것도 안 한다', async () => {
    const plugin = fakePlugin();
    expect(await checkForLiveUpdate({ native: false, plugin, fetchJson: async () => newer })).toBe('unavailable');
    expect(await checkForLiveUpdate({ native: true, plugin: null, fetchJson: async () => newer })).toBe('unavailable');
    expect(plugin.download).not.toHaveBeenCalled();
  });

  it('새 버전이면 체크섬과 함께 받고 다음 실행에 예약한다', async () => {
    const plugin = fakePlugin();
    const result = await checkForLiveUpdate({ native: true, plugin, fetchJson: async () => newer });
    expect(result).toMatchObject({ kind: 'download', version: newer.version });
    expect(plugin.download).toHaveBeenCalledWith(expect.objectContaining({ version: newer.version, checksum: SHA }));
    expect(plugin.next).toHaveBeenCalledWith({ id: 'new-id' });
  });

  it('이미 받아 둔 같은 버전이 있으면 다시 받지 않는다', async () => {
    const plugin = fakePlugin([{ id: 'old-id', version: newer.version, status: 'success' }]);
    await checkForLiveUpdate({ native: true, plugin, fetchJson: async () => newer });
    expect(plugin.download).not.toHaveBeenCalled();
    expect(plugin.next).toHaveBeenCalledWith({ id: 'old-id' });
  });

  it('지금 버전과 같으면 받지 않는다 · 네트워크 실패는 error 로 삼킨다', async () => {
    const plugin = fakePlugin();
    expect(await checkForLiveUpdate({ native: true, plugin, fetchJson: async () => ({ ...manifest, version: BUNDLE_VERSION }) })).toEqual({ kind: 'skip', reason: 'same' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await checkForLiveUpdate({ native: true, plugin, fetchJson: async () => { throw new Error('offline'); } })).toBe('error');
    warn.mockRestore();
    expect(plugin.download).not.toHaveBeenCalled();
  });
});

describe('설정 계약', () => {
  const config = JSON.parse(readFileSync(new URL('../../../../capacitor.config.json', import.meta.url), 'utf8')) as {
    plugins: { CapacitorUpdater: Record<string, unknown> };
  };
  const updater = config.plugins.CapacitorUpdater;

  it('수동 모드 · 외부 통계 전송 끔(개인정보 "수집 없음") · 스토어 업데이트 때 받아 둔 묶음 버림', () => {
    expect(updater['autoUpdate']).toBe(false);
    expect(updater['statsUrl']).toBe('');
    expect(updater['channelUrl']).toBe('');
    expect(updater['resetWhenUpdate']).toBe(true);
  });

  it('묶음 스크립트가 같은 OTA_COMPAT 을 읽는다', () => {
    const script = readFileSync(new URL('../../../../scripts/make_ota_bundle.mjs', import.meta.url), 'utf8');
    expect(script).toContain('/export const OTA_COMPAT = (\\d+);/');
  });
});

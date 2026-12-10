#!/usr/bin/env node
/**
 * 앱 라이브 업데이트(OTA) 묶음 만들기 — `npm run build` + 데이터 동봉 **뒤에** 실행한다(deploy.yml).
 *
 *   dist/            → dist/ota/<버전>.zip (dist 내용 전부, ota/ 제외 · index.html 이 zip 맨 위)
 *                    → dist/ota/latest.json { version, url, compat, sha256 }
 *
 * 버전 = dist/bundle-version.txt (vite 빌드가 앱 코드에 넣은 값과 같다 — vite.config.ts BUILD_VERSION).
 * compat = src/adapters/in/web/app/liveUpdate.ts 의 OTA_COMPAT.
 * 앱 쪽 판단·적용: src/adapters/in/web/app/liveUpdate.ts
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = join(ROOT, 'dist');
const OTA_DIR = join(DIST, 'ota');

const fail = (message) => {
  console.error(`[ota] ${message}`);
  process.exit(1);
};

if (!existsSync(join(DIST, 'index.html'))) fail('dist/index.html 이 없습니다 — npm run build 를 먼저 실행하세요.');
const versionFile = join(DIST, 'bundle-version.txt');
if (!existsSync(versionFile)) fail('dist/bundle-version.txt 가 없습니다 — vite 빌드가 쓰는 파일입니다.');
const version = readFileSync(versionFile, 'utf8').trim();
if (!/^[0-9A-Za-z._-]+$/.test(version)) fail(`버전 형식이 이상합니다: ${version}`);

const liveUpdateSource = readFileSync(join(ROOT, 'src/adapters/in/web/app/liveUpdate.ts'), 'utf8');
const compatMatch = /export const OTA_COMPAT = (\d+);/.exec(liveUpdateSource);
if (compatMatch === null) fail('liveUpdate.ts 에서 OTA_COMPAT 을 찾지 못했습니다.');
const compat = Number(compatMatch[1]);

if (!existsSync(join(DIST, 'data', 'timetable.json'))) {
  console.warn('[ota] 경고: dist/data/timetable.json 이 없습니다 — 앱 안 데이터 사본 없이 묶습니다.');
}

rmSync(OTA_DIR, { recursive: true, force: true });
mkdirSync(OTA_DIR, { recursive: true });
const zipName = `${version}.zip`;
const zipPath = join(OTA_DIR, zipName);
// -X: 파일 속성(시각 외) 빼기 · -q: 조용히 · ota/ 는 넣지 않는다(자기 자신 포함 방지)
execFileSync('zip', ['-r', '-X', '-q', zipPath, '.', '-x', 'ota/*'], { cwd: DIST, stdio: 'inherit' });

const sha256 = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
const manifest = { version, url: zipName, compat, sha256 };
writeFileSync(join(OTA_DIR, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

const listing = execFileSync('unzip', ['-l', zipPath], { encoding: 'utf8' });
if (!/\sindex\.html\n/.test(listing)) fail('zip 맨 위에 index.html 이 없습니다.');
if (/\sota\//.test(listing)) fail('zip 에 ota/ 가 들어갔습니다.');
const size = readFileSync(zipPath).length;
console.log(`[ota] ${zipName} (${(size / 1024).toFixed(1)} KB) · compat ${String(compat)} · sha256 ${sha256.slice(0, 12)}…`);

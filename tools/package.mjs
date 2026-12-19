// Usage: node tools/package.mjs [target ...]   targets: mac-arm64 mac-x64 win7 win10 (default: all)
import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const NAME = pkg.productName;
const NEW = '45.8.1';
const OLD = '22.3.27';
const TARGETS = {
  'mac-arm64': { platform: 'darwin', arch: 'arm64', electronVersion: NEW, folder: `${NAME}-Mac-AppleSilicon` },
  'mac-x64': { platform: 'darwin', arch: 'x64', electronVersion: OLD, folder: `${NAME}-Mac-Intel` },
  win7: { platform: 'win32', arch: 'ia32', electronVersion: OLD, folder: `${NAME}-Win7-Win8兼容版-32位` },
  win10: { platform: 'win32', arch: 'x64', electronVersion: NEW, folder: `${NAME}-Win10-Win11-64位` },
};
const dist = path.join(root, 'dist');
// Build outside ~/Documents: a File Provider there re-adds Finder metadata, which codesign rejects.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-pack-'));
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TARGETS);

const KEEP = new Set(['app', 'package.json']);
const ignore = (p) => !!p && (!KEEP.has(p.split('/')[1]) || p.endsWith('.DS_Store'));

fs.mkdirSync(dist, { recursive: true });
for (const key of wanted) {
  const t = TARGETS[key];
  if (!t) throw new Error(`unknown target ${key}`);
  const t0 = Date.now();
  const [outDir] = await packager({
    dir: root,
    out: work,
    name: NAME,
    executableName: t.platform === 'win32' ? NAME : undefined,
    platform: t.platform,
    arch: t.arch,
    electronVersion: t.electronVersion,
    appVersion: pkg.version,
    buildVersion: pkg.version,
    icon: path.join(root, 'build', t.platform === 'darwin' ? 'icon.icns' : 'icon.ico'),
    asar: true,
    overwrite: true,
    prune: false,
    ignore,
    appBundleId: 'local.vocalclass.assistant',
    appCategoryType: 'public.app-category.education',
    appCopyright: '原创示例素材；钢琴采样 Salamander Grand Piano (CC BY 3.0)',
    win32metadata: { CompanyName: NAME, FileDescription: NAME, ProductName: NAME, InternalName: 'VocalClass' },
    darwinDarkModeSupport: true,
    extendInfo: { LSMinimumSystemVersion: t.electronVersion === OLD ? '10.13' : '12.0' },
  });
  const target = path.join(work, t.folder);
  fs.renameSync(outDir, target);
  for (const f of ['LICENSE', 'LICENSES.chromium.html', 'version']) {
    const src = path.join(target, f);
    if (fs.existsSync(src)) fs.renameSync(src, path.join(target, f === 'version' ? 'electron-version.txt' : `Electron-${f}`));
  }
  if (t.platform === 'darwin') {
    const appPath = path.join(target, `${NAME}.app`);
    execFileSync('xattr', ['-cr', appPath]);
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath]);
    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath]);
  }
  fs.cpSync(path.join(root, '示例素材'), path.join(target, '示例素材'), { recursive: true });
  for (const doc of ['使用说明.md', '第三方许可.md']) {
    const src = path.join(root, doc);
    if (!fs.existsSync(src)) continue;
    if (t.platform === 'darwin') fs.copyFileSync(src, path.join(target, doc));
    else fs.writeFileSync(path.join(target, doc.replace(/\.md$/, '.txt')), '\ufeff' + fs.readFileSync(src, 'utf8').replace(/\r?\n/g, '\r\n'));
  }
  const notices = path.join(target, '第三方许可附件');
  fs.mkdirSync(notices);
  for (const [src, name] of [
    ['app/assets/models/spleeter-2stems/LICENSE-spleeter.txt', 'Spleeter模型与ONNX转换许可.txt'],
    ['app/renderer/vendor/onnxruntime-web/LICENSE', 'onnxruntime-web-LICENSE.txt'],
    ['app/renderer/vendor/onnxruntime-web/ThirdPartyNotices.txt', 'onnxruntime-web-ThirdPartyNotices.txt'],
    ['app/assets/models/basic-pitch/LICENSE', 'BasicPitch模型-Apache-2.0许可.txt'],
    ['app/assets/models/basic-pitch/SOURCE.txt', 'BasicPitch模型来源与NOTICE.txt'],
    ['app/assets/models/whisper-base/LICENSE', 'Whisper模型-MIT许可.txt'],
    ['app/assets/models/whisper-base/SOURCE.txt', 'Whisper模型来源与转换说明.txt'],
  ]) {
    const text = fs.readFileSync(path.join(root, src), 'utf8');
    fs.writeFileSync(path.join(notices, name), t.platform === 'win32' ? '﻿' + text.replace(/^﻿/, '').replace(/\r?\n/g, '\r\n') : text);
  }
  fs.chmodSync(target, 0o755);
  const zip = path.join(dist, `${t.folder}.zip`);
  fs.rmSync(zip, { force: true });
  if (t.platform === 'darwin') execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', target, zip]);
  else execFileSync('python3', [path.join(root, 'tools', 'zipdir.py'), target, zip]);
  const final = path.join(dist, t.folder);
  fs.rmSync(final, { recursive: true, force: true });
  execFileSync('ditto', [target, final]);
  console.log(`${key}: ${path.relative(root, final)}  zip ${(fs.statSync(zip).size / 1048576).toFixed(1)} MB  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
fs.rmSync(work, { recursive: true, force: true });

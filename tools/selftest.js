'use strict';
// Usage: node tools/selftest.js [45|22|<path to electron binary>] [outDir] [phase,phase...]  (default engine,full,persist,layout)
const { spawnSync, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const root = path.resolve(__dirname, '..');
const which = process.argv[2] || '45';
const bins = {
  45: path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  22: path.join(root, 'node_modules/electron22/dist/Electron.app/Contents/MacOS/Electron'),
};
const bin = bins[which] || which;
const out = path.resolve(process.argv[3] || path.join(root, 'test-output', `electron${which}`));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-selftest-'));
const dataDir = path.join(work, 'data');
const sampleDir = path.join(root, '示例素材');
const tmpSong = path.join(work, '临时歌曲.wav');
const asrSrc = '/private/tmp/claude-501/s/828168262713/scratchpad/asr_eval/lanhua-vocals.wav';
const asrWav = fs.existsSync(asrSrc) ? path.join(work, 'asr-sample.wav') : null;
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(sampleDir, '小雨沙沙.mp3'), '-t', '20', tmpSong]);
if (asrWav) execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', '18', '-t', '30', '-i', asrSrc, '-ar', '16000', '-ac', '1', asrWav]);

const run = (phase) => {
  const t = Date.now();
  const args = [root, `--selftest=${phase}`, `--data-dir=${dataDir}`, `--out=${out}`, `--sample-dir=${sampleDir}`, `--tmp-song=${tmpSong}`];
  if (asrWav) args.push(`--asr-wav=${asrWav}`);
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 240000 });
  const file = path.join(out, `report-${phase}.json`);
  const rep = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  console.log(`\n=== ${phase} (exit ${r.status}, ${((Date.now() - t) / 1000).toFixed(1)}s) ${rep ? `Electron ${rep.electron} / Chrome ${rep.chrome}` : ''}`);
  if (!rep) {
    console.log('no report', r.error || '', (r.stderr || '').slice(-3000));
    return false;
  }
  if (phase === 'lesson') {
    const pdf = path.join(out, '教案-早安小太阳.pdf');
    let text = '';
    let pages = 0;
    try {
      text = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' });
      pages = Number((execFileSync('pdfinfo', [pdf], { encoding: 'utf8' }).match(/Pages:\s+(\d+)/) || [])[1] || 0);
    } catch (e) {
      text = '';
    }
    const need = ['《早安小太阳》教案', '教学目标', '教学过程', '分句学唱', '分句分析', '二班声音偏紧', '附：简谱'];
    const miss = need.filter((w) => !text.includes(w));
    rep.results.push({ name: 'PDF 内容（pdftotext 读取）：标题、目标、过程、分句分析、笔记、简谱齐全', ok: !miss.length && pages >= 1, detail: { pages, missing: miss } });
    rep.passed = rep.results.filter((x) => x.ok).length;
    rep.failed = rep.results.length - rep.passed;
    rep.ok = rep.ok && !miss.length;
  }
  rep.results.forEach((x) => console.log(`${x.ok ? 'PASS' : 'FAIL'}  ${x.name}${x.detail !== null ? `  ${JSON.stringify(x.detail)}` : ''}`));
  console.log(`passed ${rep.passed}, failed ${rep.failed}`);
  return rep.ok;
};

const phases = (process.argv[4] || 'engine,full,persist,layout').split(',');
let ok = true;
for (const ph of phases) {
  if (ph === 'persist') fs.rmSync(tmpSong, { force: true });
  ok = run(ph) && ok;
}
fs.rmSync(work, { recursive: true, force: true });
console.log(`\nOVERALL ${ok ? 'PASS' : 'FAIL'}  (screenshots: ${out})`);
process.exit(ok ? 0 : 1);

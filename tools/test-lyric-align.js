#!/usr/bin/env node
'use strict';
// Usage: node tools/test-lyric-align.js [--only 兰花草,早安小太阳] [--case plain,exact] [--verbose]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};
const ONLY = opt('--only') ? opt('--only').split(',') : null;
const CASES = opt('--case') ? opt('--case').split(',') : null;
const VERBOSE = argv.includes('--verbose');
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const SR = 44100;
const SCRATCH = '/private/tmp/claude-501/s/828168262713/scratchpad';

const LA = require(path.join(ROOT, 'app/renderer/js/lyric-align.js'));

function decode(file) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg failed on ${file}: ${r.stderr}`);
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

// Melody stem = mix - gain * accompaniment, lag and gain fitted on the intro (where only accompaniment plays).
function difference(mixFile, accFile, introSec) {
  const d = decode(mixFile);
  const a = decode(accFile);
  const w0 = Math.floor(0.5 * SR);
  const w1 = Math.floor((introSec - 0.5) * SR);
  let best = { lag: 0, c: -Infinity };
  for (let lag = -4096; lag <= 4096; lag += 1) {
    let c = 0;
    for (let i = w0; i < w1; i += 4) c += d[i] * (a[i + lag] || 0);
    if (c > best.c) best = { lag, c };
  }
  let da = 0;
  let aa = 0;
  for (let i = w0; i < w1; i++) {
    const v = a[i + best.lag] || 0;
    da += d[i] * v;
    aa += v * v;
  }
  const g = da / aa;
  const y = new Float32Array(d.length);
  let rd = 0;
  let rr = 0;
  for (let i = 0; i < d.length; i++) {
    y[i] = d[i] - g * (a[i + best.lag] || 0);
    if (i >= w0 && i < w1) {
      rd += d[i] * d[i];
      rr += y[i] * y[i];
    }
  }
  return { x: y, info: `lag ${best.lag}, gain ${g.toFixed(3)}, intro residue ${(10 * Math.log10(rr / rd)).toFixed(1)} dB` };
}

const fmt = (t) => `[${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}]`;
const toLrc = (lines) => lines.map((l) => `${fmt(Math.max(0, l.t))}${l.text}`).join('\n');

const SONGS = [
  {
    name: '兰花草',
    lead: 0.1,
    lrc: process.env.LANHUA_LRC || path.join(SCRATCH, 'lrc/兰花草.lrc'),
    audio: process.env.LANHUA_VOCALS || `${SCRATCH}/lrc/sep/vocals.wav`,
    load() { return { x: decode(this.audio), info: 'Spleeter vocals stem' }; },
  },
  {
    name: '早安小太阳',
    lead: 0,
    lrc: path.join(ROOT, 'app/assets/demo/早安小太阳.lrc'),
    load: () => difference(path.join(ROOT, 'app/assets/demo/早安小太阳-示范.wav'), path.join(ROOT, 'app/assets/demo/早安小太阳-伴奏.wav'), 8),
  },
  {
    name: '小雨沙沙',
    lead: 0,
    lrc: path.join(ROOT, '示例素材/小雨沙沙.lrc'),
    load: () => difference(path.join(ROOT, '示例素材/小雨沙沙-示范.m4a'), path.join(ROOT, '示例素材/小雨沙沙.mp3'), 5),
  },
];

function cases(ref) {
  const text = ref.filter((l) => l.text);
  const all = (f) => ref.map((l) => ({ t: f(l.t), text: l.text }));
  const half = text[Math.ceil(text.length / 2)].t;
  const drop = text[Math.floor(text.length / 2)];
  return [
    { name: 'exact', lrc: toLrc(ref), expect: ['kept'] },
    { name: 'offset +3 s', lrc: toLrc(all((t) => t + 3)), expect: ['shifted'] },
    { name: 'offset -2 s', lrc: toLrc(all((t) => t - 2)), expect: ['shifted'] },
    { name: 'scale x1.05', lrc: toLrc(all((t) => t * 1.05)), expect: ['shifted'] },
    { name: 'scale x0.95', lrc: toLrc(all((t) => t * 0.95)), expect: ['shifted'] },
    { name: 'intro +6 s (audio)', lrc: toLrc(ref), pad: 6, expect: ['shifted'] },
    { name: 'plain text', lrc: text.map((l) => l.text).join('\n'), expect: ['retimed'] },
    { name: 'one line missing', lrc: toLrc(ref.filter((l) => l !== drop)), missing: drop, expect: ['kept'] },
    {
      name: 'credit lines added',
      lrc: ['[ti:x]', '[offset:0]', '[00:00.00]歌名 - 演唱者', '[00:00.50]作词：某某', '[00:01.00]作曲：某某', '[00:01.50]编曲：某某', '[00:02.00]制作人：某某', toLrc(ref)].join('\n'),
      expect: ['kept'],
    },
    { name: 'later half +5 s (other version)', lrc: toLrc(all((t) => (t >= half ? t + 5 : t))), expect: ['retimed'] },
  ];
}

function evaluate(out, truth) {
  const got = out.lines.filter((l) => l.text);
  if (got.length !== truth.length) return { err: `line count ${got.length} != ${truth.length}` };
  const ae = got.map((l, i) => Math.abs(l.t - truth[i].t)).sort((a, b) => a - b);
  const q = (p) => ae[Math.min(ae.length - 1, Math.round((ae.length - 1) * p))];
  return { med: q(0.5), p95: q(0.95), w3: ae.filter((v) => v <= 0.3).length / ae.length, w5: ae.filter((v) => v <= 0.5).length / ae.length, n: ae.length, per: got.map((l, i) => l.t - truth[i].t) };
}

const rows = [];
for (const song of SONGS) {
  if (ONLY && !ONLY.includes(song.name)) continue;
  if (!fs.existsSync(song.lrc) || (song.audio && !fs.existsSync(song.audio))) {
    console.log(`\n## ${song.name}  (skipped: missing local fixture; set LANHUA_LRC / LANHUA_VOCALS)`);
    continue;
  }
  const { x, info } = song.load();
  const ref = LA.parse(fs.readFileSync(song.lrc, 'utf8')).lines;
  console.log(`\n## ${song.name}  (${(x.length / SR).toFixed(1)} s, ${info}, lead ${song.lead} s)`);
  for (const c of cases(ref)) {
    if (CASES && !CASES.some((k) => c.name.startsWith(k))) continue;
    let audio = x;
    if (c.pad) {
      audio = new Float32Array(x.length + c.pad * SR);
      audio.set(x.subarray(0, c.pad * SR));
      audio.set(x, c.pad * SR);
    }
    const truth = ref.filter((l) => l.text && l !== c.missing).map((l) => ({ t: l.t + (c.pad || 0), text: l.text }));
    const t0 = Date.now();
    const out = LA.align(audio, SR, c.lrc, { lead: song.lead });
    const ms = Date.now() - t0;
    const m = evaluate(out, truth);
    const ok = c.expect.includes(out.method);
    rows.push({ song: song.name, c: c.name, out, m, ms, ok });
    const tr = out.method === 'shifted' ? ` (offset ${out.offset}, scale ${out.scale})` : '';
    if (m.err) console.log(`${c.name.padEnd(32)} ${out.method}${tr}  ${m.err}`);
    else console.log(`${c.name.padEnd(32)} ${(out.method + tr).padEnd(38)} ${ok ? '' : '(expected ' + c.expect.join('/') + ') '}conf ${out.confidence.toFixed(2)}  median ${m.med.toFixed(2)}  p95 ${m.p95.toFixed(2)}  <=0.3 ${(m.w3 * 100).toFixed(0)}%  <=0.5 ${(m.w5 * 100).toFixed(0)}%  n ${m.n}  ${ms} ms`);
    if (VERBOSE && m.per) console.log('   ', m.per.map((v) => v.toFixed(2)).join(' '));
  }
}
const all = rows.filter((r) => r.m.per);
const ae = all.flatMap((r) => r.m.per.map(Math.abs));
console.log(`\nall cases: ${all.length}, method as expected ${rows.filter((r) => r.ok).length}/${rows.length}, lines ${ae.length}, <=0.3 s ${((ae.filter((v) => v <= 0.3).length / ae.length) * 100).toFixed(1)}%, <=0.5 s ${((ae.filter((v) => v <= 0.5).length / ae.length) * 100).toFixed(1)}%`);

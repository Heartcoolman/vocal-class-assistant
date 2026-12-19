#!/usr/bin/env node
'use strict';
// Usage: node tools/test-transcribe.js [--dir DIR] [--only name,...] [--lines] [--long] [--save]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};
const DIR = opt('--dir') || process.env.TRANSCRIBE_TEST_DIR || '/private/tmp/claude-501/s/828168262713/scratchpad/transcribe-test';
const ONLY = opt('--only') ? opt('--only').split(',') : null;
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const SR = 44100;

global.window = { VC: {} };
require(path.join(ROOT, 'app/renderer/js/lrc.js'));
const { transcribeCore } = require(path.join(ROOT, 'app/renderer/js/transcribe-core.js'));

function decode(file) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg failed on ${file}: ${r.stderr}`);
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

function ensureAudio() {
  if (['sun-sing', 'rain-piano', 'hop'].every((k) => fs.existsSync(path.join(DIR, `${k}-truth.json`)))) return;
  console.log('generating test audio ->', DIR);
  const r = spawnSync('python3', [path.join(__dirname, 'transcribe-synth.py'), DIR], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('transcribe-synth.py failed');
}

const truthOf = (name) => JSON.parse(fs.readFileSync(path.join(DIR, `${name}-truth.json`), 'utf8'));
const load = (f) => decode(path.isAbsolute(f) ? f : path.join(DIR, f));

function diffStem(demoFile, accFile, introSec, fit) {
  const d = decode(path.join(ROOT, demoFile));
  const a = decode(path.join(ROOT, accFile));
  const k = Math.floor(introSec * SR) - 2000;
  let da = 0;
  let aa = 0;
  for (let i = 0; i < k; i++) {
    da += d[i] * a[i];
    aa += a[i] * a[i];
  }
  const s = fit ? da / aa : 1;
  const n = Math.min(d.length, a.length);
  const m = new Float32Array(n);
  const acc = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    acc[i] = (da / aa) * a[i];
    m[i] = d[i] - s * a[i];
  }
  return { mel: m, mix: acc, residueDb: 20 * Math.log10(Math.abs(1 - aa / da)) };
}

function scoreTime(sc, b) {
  const tm = sc.tempoMap;
  if (!tm || tm.length < 2) return sc.beat0 + (b * 60) / sc.bpm;
  let i = 0;
  while (i < tm.length - 2 && b > tm[i + 1][0]) i++;
  const [b0, t0] = tm[i];
  const [b1, t1] = tm[i + 1];
  return t0 + ((b - b0) * (t1 - t0)) / (b1 - b0);
}

function beatLenAt(truth, t) {
  const bt = truth.beatTimes;
  for (let i = 1; i < bt.length; i++) if (bt[i] >= t) return bt[i] - bt[i - 1];
  return bt[bt.length - 1] - bt[bt.length - 2];
}

function match(est, ref, off, tolBeats, truth) {
  const pairs = [];
  for (let i = 0; i < est.length; i++) {
    for (let j = 0; j < ref.length; j++) {
      if (est[i].m !== ref[j].m) continue;
      const dt = Math.abs(est[i].t + off - ref[j].t);
      if (dt <= tolBeats * beatLenAt(truth, ref[j].t)) pairs.push([dt, i, j]);
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const ue = new Map();
  const ur = new Set();
  for (const [, i, j] of pairs) {
    if (ue.has(i) || ur.has(j)) continue;
    ue.set(i, j);
    ur.add(j);
  }
  return ue;
}

function evaluate(sc, truth) {
  const ref = truth.notes;
  const est = sc.notes.filter((x) => x.m != null).map((x) => ({ t: scoreTime(sc, x.b), m: x.m, w: x.w || '', b: x.b, d: x.d }));
  let best = null;
  for (let off = -0.3; off <= 0.3001; off += 0.005) {
    const mm = match(est, ref, off, 0.5, truth);
    let err = 0;
    for (const [i, j] of mm) err += Math.abs(est[i].t + off - ref[j].t);
    const sc = mm.size - err / (mm.size + 1);
    if (!best || sc > best.sc) best = { mm, off, sc };
  }
  const f1 = (h) => {
    const p = est.length ? h / est.length : 0;
    const r = h / ref.length;
    return { p, r, f: p + r ? (2 * p * r) / (p + r) : 0 };
  };
  const main = f1(best.mm.size);
  const strict = f1(match(est, ref, best.off, 0.25, truth).size);
  let lyr = 0;
  let dur = 0;
  const durErr = [];
  const deltas = new Map();
  for (const [i, j] of best.mm) {
    if (est[i].w === ref[j].w) lyr++;
    if (Math.abs(est[i].d - ref[j].d) < 1e-6) dur++;
    else durErr.push(`${ref[j].w || '~'}@${ref[j].q}:${ref[j].d}->${est[i].d}`);
    const d = est[i].b - ref[j].q;
    deltas.set(d, (deltas.get(d) || 0) + 1);
  }
  let mode = 0;
  let modeN = 0;
  for (const [d, c] of deltas) {
    if (c > modeN) {
      mode = d;
      modeN = c;
    }
  }
  const est2 = sc.notes.filter((x) => x.m != null);
  let bpmEff = sc.bpm;
  if (sc.tempoMap && est2.length > 1) {
    const a = est2[0].b;
    const b = est2[est2.length - 1].b;
    bpmEff = ((b - a) * 60) / (scoreTime(sc, b) - scoreTime(sc, a));
  }
  return {
    P: main.p,
    R: main.r,
    F1: main.f,
    F1s: strict.f,
    key: sc.keyPc === truth.keyPc,
    doOk: sc.doMidi === truth.doMidi,
    time: sc.time.join('/') === truth.time.join('/'),
    tempoErr: (100 * (bpmEff - truth.bpmMean)) / truth.bpmMean,
    lyric: lyr / ref.length,
    grid: modeN / Math.max(1, best.mm.size),
    dur: dur / Math.max(1, best.mm.size),
    durErr,
    barOk: mode % truth.time[0] === 0,
    off: best.off,
  };
}

function buildCases() {
  const sunP = truthOf('sun-piano');
  const rainP = truthOf('rain-piano');
  const lrc = window.VC.parseLRC(fs.readFileSync(path.join(ROOT, sunP.files.lrc), 'utf8'));
  const cases = [];
  const add = (name, truth, fn) => cases.push({ name, truth, fn });
  add('sun-piano-diff', sunP, () => {
    const s = diffStem(sunP.files.diff[0], sunP.files.diff[1], sunP.lines[0].t, true);
    return { mel: s.mel, mix: s.mix, lines: lrc };
  });
  add('sun-piano-diff/unfitted', sunP, () => {
    const s = diffStem(sunP.files.diff[0], sunP.files.diff[1], sunP.lines[0].t, false);
    return { mel: s.mel, mix: s.mix, lines: lrc, note: `residue ${s.residueDb.toFixed(1)} dB` };
  });
  add('rain-piano-diff', rainP, () => ({ mel: load(rainP.files.mel), mix: load(rainP.files.acc), lines: rainP.lines }));
  for (const k of ['sun-sing', 'rain-sing', 'sun-s2', 'rain-s2', 'waltz', 'hop', 'minor']) {
    const t = truthOf(k);
    add(`${k}-clean`, t, () => ({ mel: load(t.files.voice), mix: load(t.files.acc), lines: t.lines }));
    add(`${k}-bleed12`, t, () => ({ mel: load(t.files.bleed), mix: load(t.files.acc), lines: t.lines }));
    add(`${k}-bleed6`, t, () => ({ mel: load(t.files.bleed6), mix: load(t.files.acc), lines: t.lines }));
  }
  const sunS = truthOf('sun-sing');
  const rainS = truthOf('rain-sing');
  const waltz = truthOf('waltz');
  add('sun-sing-clean/no-acc', sunS, () => ({ mel: load(sunS.files.voice), lines: sunS.lines }));
  add('sun-sing-clean/no-lrc', sunS, () => ({ mel: load(sunS.files.voice), mix: load(sunS.files.acc) }));
  add('sun-sing-bleed12/no-lrc', sunS, () => ({ mel: load(sunS.files.bleed), mix: load(sunS.files.acc) }));
  add('rain-sing-bleed12/vocal-only', rainS, () => ({ mel: load(rainS.files.bleed) }));
  add('waltz-bleed12/vocal-only', waltz, () => ({ mel: load(waltz.files.bleed) }));
  add('sun-sing-fullmix/raw', sunS, () => ({ mel: load(sunS.files.mix), lines: sunS.lines }));
  add('rain-sing-fullmix/raw', rainS, () => ({ mel: load(rainS.files.mix), lines: rainS.lines }));
  return cases;
}

function pct(v) {
  return (v * 100).toFixed(1).padStart(5);
}

function main() {
  ensureAudio();
  const rows = [];
  const save = argv.includes('--save');
  for (const c of buildCases()) {
    if (ONLY && !ONLY.some((o) => c.name.includes(o))) continue;
    const inp = c.fn();
    const t0 = Date.now();
    const sc = transcribeCore(inp.mel, SR, { mix: inp.mix, lines: inp.lines });
    const ms = Date.now() - t0;
    const e = evaluate(sc, c.truth);
    if (save) fs.writeFileSync(path.join(DIR, `${c.name.replace(/\//g, '_')}.score.json`), JSON.stringify(sc, null, 1));
    rows.push({ name: c.name, e, sc, ms, audio: inp.mel.length / SR, hasLines: !!inp.lines });
    const r = sc.report;
    console.log(
      `${c.name.padEnd(30)} P${pct(e.P)} R${pct(e.R)} F1${pct(e.F1)} F1@16th${pct(e.F1s)} key ${e.key ? 'ok' : 'NO'}${e.doOk ? '' : '(do!)'} ` +
        `time ${sc.time.join('/')}${e.time ? '' : '!'} bpm ${sc.bpm}${sc.tempoMap ? '*' : ''} err ${e.tempoErr.toFixed(2)}% ` +
        `lyr ${inp.lines ? pct(e.lyric) : '  n/a'} grid ${pct(e.grid)} bar ${e.barOk ? 'ok' : 'NO'} tune ${r.tuningCents}c ` +
        `dur ${pct(e.dur)} conf ${r.confidence} ${ms}ms${inp.note ? ' ' + inp.note : ''}`
    );
    if (argv.includes('--dur') && e.durErr.length) console.log('   dur', e.durErr.join(' '));
    if (argv.includes('--lines')) for (const l of r.lines) if (l.notes !== l.chars) console.log('   line', l.index, l.text, 'notes', l.notes, 'chars', l.chars, l.fix);
  }
  if (argv.includes('--long')) {
    const t = truthOf('sun-sing');
    const mel = load(t.files.bleed);
    const mix = load(t.files.acc);
    const reps = Math.ceil((180 * SR) / mel.length);
    const L = mel.length * reps;
    const m2 = new Float32Array(L);
    const x2 = new Float32Array(L);
    const lines = [];
    for (let k = 0; k < reps; k++) {
      m2.set(mel, k * mel.length);
      x2.set(mix, k * mel.length);
      for (const l of t.lines) lines.push({ t: l.t + (k * mel.length) / SR, text: l.text });
    }
    const t0 = Date.now();
    const sc = transcribeCore(m2, SR, { mix: x2, lines });
    console.log(`long ${(L / SR).toFixed(0)}s: ${Date.now() - t0} ms, notes ${sc.report.noteCount}, bpm ${sc.bpm}, key ${sc.report.keyName}`);
  }
  return rows;
}

main();

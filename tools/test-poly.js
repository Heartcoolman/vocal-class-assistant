#!/usr/bin/env node
'use strict';
// Usage: node tools/test-poly.js [--dir DIR] [--mono DIR] [--only a,b] [--nosimd] [--save OUTDIR]
// DIR holds tools/poly-synth.py output (generated if missing); --mono points at tools/transcribe-synth.py output
// (single-voice songs, which must come out with one part under nParts 'auto').
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};
const SCRATCH = '/private/tmp/claude-501/s/828168262713/scratchpad';
const DIR = opt('--dir') || path.join(SCRATCH, 'poly/data');
const MONO = opt('--mono') || path.join(SCRATCH, 'transcribe-test');
const ONLY = opt('--only') ? opt('--only').split(',') : null;
const FFMPEG = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
const SR = 44100;
const TOL = 0.1;

global.window = { VC: {} };
require(path.join(ROOT, 'app/renderer/js/util.js'));
require(path.join(ROOT, 'app/renderer/js/score.js'));
require(path.join(ROOT, 'app/renderer/js/lrc.js'));
const { PC } = require(path.join(ROOT, 'app/renderer/js/poly-core.js'));
const ort = require(path.join(ROOT, 'node_modules/onnxruntime-web/dist/ort.node.min.js'));
if (process.env.PRM) Object.assign(PC.P, JSON.parse(process.env.PRM));

function decode(file) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg failed on ${file}: ${r.stderr}`);
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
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

function match(est, ref, off, pitch) {
  const pairs = [];
  for (let i = 0; i < est.length; i++) {
    for (let j = 0; j < ref.length; j++) {
      if (pitch && est[i].m !== ref[j].m) continue;
      const dt = Math.abs(est[i].t + off - ref[j].t);
      if (dt <= TOL) pairs.push([dt, i, j]);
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

const f1 = (h, ne, nr) => (ne + nr ? (2 * h) / (ne + nr) : 1);

function evaluate(sc, truth) {
  const estParts = [sc.notes].concat((sc.parts || []).map((p) => p.notes)).map((ns) =>
    ns.filter((x) => x.m != null).map((x) => ({ t: scoreTime(sc, x.b), m: x.m, w: x.w || '' }))
  );
  const refParts = truth.parts.map((p) => p.notes);
  const allE = [].concat(...estParts);
  const allR = [].concat(...refParts);
  let off = 0;
  let best = -1;
  for (let o = -0.3; o <= 0.3001; o += 0.005) {
    const h = match(allE, allR, o, true).size;
    if (h > best) {
      best = h;
      off = o;
    }
  }
  const parts = refParts.map((ref, k) => {
    const est = estParts[k] || [];
    const mp = match(est, ref, off, true);
    let lyr = 0;
    for (const [i, j] of mp) if (est[i].w === ref[j].w) lyr++;
    return {
      on: f1(match(est, ref, off, false).size, est.length, ref.length),
      pitch: f1(mp.size, est.length, ref.length),
      hits: mp.size,
      lyr: lyr / ref.length,
    };
  });
  const any = match(allE, allR, off, true).size;
  const bpmTrue = truth.bpmMean || truth.bpm;
  return {
    K: estParts.length,
    parts,
    assign: any ? parts.reduce((s, p) => s + p.hits, 0) / any : 0,
    bpmErr: (100 * (sc.bpm - bpmTrue)) / bpmTrue,
    key: sc.keyPc === truth.keyPc,
    time: sc.time.join('/') === truth.time.join('/'),
    off,
  };
}

async function main() {
  if (!fs.existsSync(path.join(DIR, 'duo-sun-truth.json'))) {
    console.log('generating test audio ->', DIR);
    const r = spawnSync('python3', [path.join(__dirname, 'poly-synth.py'), DIR], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('poly-synth.py failed');
  }
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = !argv.includes('--nosimd');
  const session = await ort.InferenceSession.create(fs.readFileSync(path.join(ROOT, 'app/assets/models/basic-pitch/nmp.onnx')));
  const run = async (input, b) => {
    const r = await session.run({ 'serving_default_input_2:0': new ort.Tensor('float32', input, [b, 43844, 1]) });
    return { note: r['StatefulPartitionedCall:1'].data, onset: r['StatefulPartitionedCall:2'].data };
  };
  const cases = [];
  const keys = fs.readdirSync(DIR).filter((f) => f.endsWith('-truth.json')).map((f) => f.slice(0, -11)).sort();
  for (const key of keys) {
    const truth = JSON.parse(fs.readFileSync(path.join(DIR, `${key}-truth.json`), 'utf8'));
    const f = (n) => path.join(DIR, n);
    const acc = () => decode(f(truth.files.acc));
    cases.push({ name: `${key}/voices`, truth, inp: () => ({ vocals: decode(f(truth.files.voices)), mix: acc() }) });
    cases.push({ name: `${key}/bleed12`, truth, inp: () => ({ vocals: decode(f(truth.files.bleed)), mix: acc() }) });
    cases.push({ name: `${key}/bleed6`, truth, inp: () => ({ vocals: decode(f(truth.files.bleed6)), mix: acc() }) });
    cases.push({ name: `${key}/bleed12-nomix`, truth, inp: () => ({ vocals: decode(f(truth.files.bleed)) }) });
    const tracks = (list) => list.map((p, k) => ({ part: k, pcm: decode(f(p)), sampleRate: SR }));
    cases.push({ name: `${key}/tracks`, truth, inp: () => ({ partTracks: tracks(truth.files.parts), mix: acc() }) });
    cases.push({ name: `${key}/tracks-bleed12`, truth, inp: () => ({ partTracks: tracks(truth.files.partsBleed), mix: acc() }) });
  }
  const monoCases = [];
  for (const [k, file, withAcc] of [
    ['sun-sing', 'voice', false], ['sun-sing', 'bleed6', true], ['rain-sing', 'voice', false], ['rain-sing', 'bleed', true],
    ['waltz', 'voice', false], ['waltz', 'bleed', true], ['hop', 'voice', false], ['hop', 'bleed6', true],
    ['minor', 'voice', false], ['minor', 'bleed6', true], ['sun-s2', 'voice', false], ['rain-s2', 'bleed6', true],
  ]) {
    const tp = path.join(MONO, `${k}-truth.json`);
    if (!fs.existsSync(tp)) continue;
    const t = JSON.parse(fs.readFileSync(tp, 'utf8'));
    monoCases.push({ name: `mono/${k}-${file}`, truth: t, inp: () => ({ vocals: decode(path.join(MONO, t.files[file])), mix: withAcc ? decode(path.join(MONO, t.files.acc)) : null }) });
    if (withAcc) monoCases.push({ name: `mono/${k}-${file}-nomix`, truth: t, inp: () => ({ vocals: decode(path.join(MONO, t.files[file])), mix: null }) });
  }
  const pct = (v) => (v * 100).toFixed(1).padStart(5);
  let audioSec = 0;
  let ms = 0;
  const badNorm = [];
  const agg = new Map();
  for (const c of cases.concat(monoCases)) {
    if (ONLY && !ONLY.some((o) => c.name.includes(o))) continue;
    const inp = Object.assign({ sampleRate: SR, nParts: 'auto' }, c.inp());
    if (c.truth.lines) inp.lines = c.truth.lines;
    const len = (inp.vocals || inp.partTracks[0].pcm).length / SR;
    const t0 = Date.now();
    const sc = await PC.transcribePartsCore(inp, { run });
    const dt = Date.now() - t0;
    const ns = (l) => l.map((n) => [n.b, n.d, n.m, n.w || '']);
    const keep = (x) => JSON.stringify([x.keyPc, x.doMidi, x.time, x.bpm, x.beat0, x.tempoMap, ns(x.notes), x.partName, (x.parts || []).map((q) => [q.name, ns(q.notes)]), x.phrases]);
    if (keep(window.VC.Score.normalize(JSON.parse(JSON.stringify(sc)))) !== keep(sc)) badNorm.push(c.name);
    if (opt('--save')) fs.writeFileSync(path.join(opt('--save'), c.name.replace(/\//g, '_') + '.score.json'), JSON.stringify(sc, null, 1));
    audioSec += len;
    ms += dt;
    const r = sc.report;
    if (c.name.startsWith('mono/')) {
      console.log(`${c.name.padEnd(28)} parts ${1 + (sc.parts ? sc.parts.length : 0)} ${r.partEstimate ? `r2 ${r.partEstimate.r2 == null ? '-' : r.partEstimate.r2.toFixed(2)} r3 ${r.partEstimate.r3.toFixed(2)}` : ''} ${dt}ms`);
      continue;
    }
    const e = evaluate(sc, c.truth);
    const cond = c.name.split('/')[1];
    if (!agg.has(cond)) agg.set(cond, { n: 0, on: 0, pitch: 0, lyr: 0, assign: 0, cases: 0, K: 0, bpm: 0, key: 0, time: 0 });
    const g = agg.get(cond);
    for (const p of e.parts) {
      g.n++;
      g.on += p.on;
      g.pitch += p.pitch;
      g.lyr += p.lyr;
    }
    g.cases++;
    g.assign += e.assign;
    g.K += e.K === c.truth.parts.length ? 1 : 0;
    g.bpm += Math.abs(e.bpmErr) < 2 ? 1 : 0;
    g.key += e.key ? 1 : 0;
    g.time += e.time ? 1 : 0;
    const per = e.parts.map((p, k) => `p${k} on${pct(p.on)} pit${pct(p.pitch)} lyr${pct(p.lyr)}`).join(' | ');
    console.log(
      `${c.name.padEnd(28)} K ${e.K}/${c.truth.parts.length} ${per} | assign${pct(e.assign)} key ${e.key ? 'ok' : 'NO'} time ${sc.time.join('/')}${e.time ? '' : '!'} ` +
        `bpm ${sc.bpm} (${e.bpmErr.toFixed(1)}%) off ${e.off.toFixed(3)} conf ${sc.confidence}${r.leakRemoved ? ' unmix' : ''} ${dt}ms`
    );
  }
  for (const [cond, g] of agg) {
    console.log(
      `mean ${cond.padEnd(15)} parts ${String(g.n).padStart(2)} onset F1 ${pct(g.on / g.n)} pitch F1 ${pct(g.pitch / g.n)} lyric ${pct(g.lyr / g.n)} | ` +
        `songs ${g.cases} assign ${pct(g.assign / g.cases)} K ${g.K}/${g.cases} bpm ${g.bpm}/${g.cases} key ${g.key}/${g.cases} meter ${g.time}/${g.cases}`
    );
  }
  console.log(`total ${(ms / 1000).toFixed(1)} s for ${(audioSec / 60).toFixed(1)} min of audio: ${(ms / 1000 / (audioSec / 60)).toFixed(2)} s per minute (Node, ${ort.env.wasm.simd ? 'SIMD' : 'no SIMD'})`);
  console.log(`VC.Score.normalize changes the score in ${badNorm.length} case(s)${badNorm.length ? `: ${badNorm.join(", ")}` : ""}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

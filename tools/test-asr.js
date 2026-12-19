#!/usr/bin/env node
'use strict';
// Usage: node tools/test-asr.js [size] [--dir MODEL_DIR] [--fp32] [--nosimd] [--verbose] [--save FILE]
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SCRATCH = '/private/tmp/claude-501/s/828168262713/scratchpad';
const argv = process.argv.slice(2);
const opt = (k) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : null;
};
const size = (argv.find((a) => !a.startsWith('-')) || 'base');
const fp32 = argv.includes('--fp32');
const nosimd = argv.includes('--nosimd');
const verbose = argv.includes('--verbose');
const dir = opt('--dir') || (
  fs.existsSync(path.join(ROOT, `app/assets/models/whisper-${size}/meta.json`))
    ? path.join(ROOT, `app/assets/models/whisper-${size}`)
    : path.join(SCRATCH, `asr/out/whisper-${size}`)
);
const audioFile = opt('--audio') || path.join(SCRATCH, 'lyrics-work/lanhua-vocals.f32');
const lrcFile = opt('--lrc') || path.join(SCRATCH, 'lrc/兰花草.lrc');

global.VC = {};
global.window = { VC: global.VC };
require(path.join(ROOT, 'app/renderer/js/lyric-align.js'));
require(path.join(ROOT, 'app/renderer/js/lyric-match.js'));
const { ASR } = require(path.join(ROOT, 'app/renderer/js/asr-core.js'));
const ort = require(path.join(ROOT, 'node_modules/onnxruntime-web/dist/ort.node.min.js'));

const VERSE = '我从山中来带着兰花草种在小园中希望花开早一日看三回看得花时过兰花却依然苞也无一个转眼秋天到移兰入暖房朝朝频顾惜夜夜不相忘期待春花开能将夙愿偿满庭花簇簇添得许多香';
const REF = VERSE + VERSE + VERSE;
const normCjk = (s) => global.window.VC.LyricMatch.toSimp(s).replace(/[^\u4e00-\u9fff]/g, '');

function cer(ref, hyp) {
  const n = ref.length;
  const m = hyp.length;
  const d = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) d[j] = j;
  for (let i = 1; i <= n; i++) {
    let p = d[0];
    d[0] = i;
    const rc = ref.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const tmp = d[j];
      const sub = p + (rc === hyp.charCodeAt(j - 1) ? 0 : 1);
      const del = tmp + 1;
      const ins = d[j - 1] + 1;
      d[j] = sub < del ? (sub < ins ? sub : ins) : (del < ins ? del : ins);
      p = tmp;
    }
  }
  return d[m] / n;
}

function parseLrcStarts(file) {
  if (!fs.existsSync(file)) return [];
  const txt = fs.readFileSync(file, 'utf8');
  const out = [];
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(/\[(\d+):(\d+(?:\.\d+)?)\](.*)/);
    if (!m) continue;
    const text = m[3].trim();
    if (!text) continue;
    out.push({ t: Number(m[1]) * 60 + Number(m[2]), text });
  }
  return out;
}

function disposeMap(obj) {
  if (!obj) return;
  for (const k of Object.keys(obj)) {
    const t = obj[k];
    if (t && typeof t.dispose === 'function') {
      try { t.dispose(); } catch (e) {}
    }
  }
}

async function main() {
  const suf = fp32 ? '' : '.int8';
  const encPath = path.join(dir, `encoder${suf}.onnx`);
  const decPath = path.join(dir, `decoder${suf}.onnx`);
  const metaPath = path.join(dir, 'meta.json');
  const vocabPath = path.join(dir, 'vocab.bin');
  const diskBytes = [encPath, decPath, metaPath, vocabPath].reduce((s, p) => s + fs.statSync(p).size, 0);

  ort.env.wasm.numThreads = 1;
  ort.env.wasm.simd = !nosimd;
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false };

  let peakRss = process.memoryUsage().rss;
  const bump = () => {
    const r = process.memoryUsage().rss;
    if (r > peakRss) peakRss = r;
  };
  const timer = setInterval(bump, 200);

  const tLoad = Date.now();
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const vocab = new Uint8Array(fs.readFileSync(vocabPath));
  const enc = await ort.InferenceSession.create(fs.readFileSync(encPath), opts);
  bump();
  const dec = await ort.InferenceSession.create(fs.readFileSync(decPath), opts);
  bump();
  const loadMs = Date.now() - tLoad;

  const L = meta.dims.n_text_layer;
  const H = meta.dims.n_text_head;
  const D = meta.dims.n_text_state / H;
  const emptyKV = () => {
    const kv = {};
    for (let l = 0; l < L; l++) {
      kv[`self_k${l}`] = new ort.Tensor('float32', new Float32Array(0), [H, 0, D]);
      kv[`self_v${l}`] = new ort.Tensor('float32', new Float32Array(0), [H, 0, D]);
    }
    return kv;
  };
  const runner = {
    encode: async (mel3000) => {
      const t = new ort.Tensor('float32', mel3000, [1, 80, 3000]);
      try {
        return await enc.run({ mel: t });
      } finally {
        if (typeof t.dispose === 'function') t.dispose();
        bump();
      }
    },
    decodeStep: async (tokens, kv, cross) => {
      const ownEmpty = !kv;
      const past = kv || emptyKV();
      const tt = new ort.Tensor('int64', BigInt64Array.from(tokens, (v) => BigInt(v)), [1, tokens.length]);
      const feeds = Object.assign({ tokens: tt }, past, cross);
      let out;
      try {
        out = await dec.run(feeds);
      } finally {
        if (typeof tt.dispose === 'function') tt.dispose();
        if (ownEmpty) disposeMap(past);
      }
      const logits = new Float32Array(out.logits.data);
      if (typeof out.logits.dispose === 'function') out.logits.dispose();
      const next = {};
      for (let l = 0; l < L; l++) {
        next[`self_k${l}`] = out[`new_k${l}`];
        next[`self_v${l}`] = out[`new_v${l}`];
      }
      return { logits, kv: next };
    },
    release: disposeMap,
  };

  const raw = fs.readFileSync(audioFile);
  const vocals = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const tRun = Date.now();
  const res = await ASR.recognizeCore(vocals, 44100, meta, vocab, runner);
  const runSec = (Date.now() - tRun) / 1000;
  clearInterval(timer);
  bump();

  const hyp = normCjk(res.segments.map((s) => s.text).join(''));
  const c = cer(REF, hyp);
  const refLines = parseLrcStarts(lrcFile);
  const near = (tol) => res.segments.filter((s) => refLines.some((r) => Math.abs(r.t - s.start) <= tol)).length;
  const nSeg = res.segments.length;

  console.log('model          prec  simd  diskMB  loadS  runS  peakRSS_MB  CER    chars    segs  near1s  near2s');
  console.log(
    `${meta.model.padEnd(14)} ${(fp32 ? 'fp32' : 'int8').padEnd(5)} ${(nosimd ? 'no' : 'yes').padEnd(5)} ` +
    `${(diskBytes / 1e6).toFixed(1).padStart(6)}  ${(loadMs / 1000).toFixed(2).padStart(5)}  ${runSec.toFixed(1).padStart(4)}  ` +
    `${(peakRss / 1e6).toFixed(0).padStart(10)}  ${c.toFixed(3)}  ${String(hyp.length).padStart(3)}/${REF.length}  ` +
    `${String(nSeg).padStart(4)}  ${String(near(1.0)).padStart(6)}  ${String(near(2.0)).padStart(6)}`
  );

  // Check LyricMatch discrimination on LRCLIB candidates for 兰花草 if cached.
  const candFile = path.join(SCRATCH, 'asr_eval/lrclib-lanhua.json');
  if (fs.existsSync(candFile) && nSeg > 0) {
    const cands = JSON.parse(fs.readFileSync(candFile, 'utf8')).filter((x) => x.syncedLyrics || x.plainLyrics);
    const ranked = cands.map((x) => {
      const r = global.window.VC.LyricMatch.match(res.segments, x.syncedLyrics || x.plainLyrics, { title: x.trackName });
      return { id: x.id, artist: x.artistName, track: x.trackName, dur: x.duration, score: r.score, cov: r.coverage };
    }).sort((a, b) => b.score - a.score);
    console.log('\nLRCLIB match top 5 / bottom 2:');
    for (const x of ranked.slice(0, 5).concat(ranked.slice(-2))) {
      console.log(`  score=${x.score.toFixed(3)} cov=${x.cov.toFixed(2)} #${x.id} ${x.artist} / ${x.track} (${x.dur}s)`);
    }
  }

  if (verbose) {
    console.log('\nSegments:');
    for (const s of res.segments) {
      console.log(`  ${s.start.toFixed(2).padStart(6)} - ${s.end.toFixed(2).padStart(6)}  ${s.text}`);
    }
  }
  if (opt('--save')) fs.writeFileSync(opt('--save'), JSON.stringify(res, null, 2), 'utf8');
  if (typeof enc.release === 'function') await enc.release();
  if (typeof dec.release === 'function') await dec.release();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

'use strict';
/* global ort */
const MODEL_SR = 44100;
const N = 4096;
const H = 1024;
const PAD = N - H;
const NB = N / 2 + 1;
const F = 1024;
const T = 512;
const O = 128;
const S = T - O;
const M = N / 2;

const pending = new Map();
let nextId = 1;
const read = (src, start, end) => new Promise((resolve) => {
  const id = nextId++;
  pending.set(id, resolve);
  postMessage({ type: 'read', id, src, start, end });
});
const progress = (f, next, stage) => postMessage({ type: 'progress', f, next, stage });

// ---------- FFT (complex radix-2 of size M, real FFT of size N) ----------
const REV = new Uint16Array(M);
for (let i = 0, bits = Math.log2(M); i < M; i++) {
  let r = 0;
  for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
  REV[i] = r;
}
const COS = new Float64Array(M / 2);
const SIN = new Float64Array(M / 2);
for (let k = 0; k < M / 2; k++) {
  COS[k] = Math.cos((2 * Math.PI * k) / M);
  SIN[k] = Math.sin((2 * Math.PI * k) / M);
}
const WR = new Float64Array(M + 1);
const WI = new Float64Array(M + 1);
for (let k = 0; k <= M; k++) {
  WR[k] = Math.cos((2 * Math.PI * k) / N);
  WI[k] = -Math.sin((2 * Math.PI * k) / N);
}
const WIN = new Float64Array(N);
for (let n = 0; n < N; n++) WIN[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N);

function cfft(re, im, inv) {
  for (let i = 0; i < M; i++) {
    const j = REV[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sg = inv ? 1 : -1;
  for (let size = 2; size <= M; size <<= 1) {
    const half = size >> 1;
    const step = M / size;
    for (let i = 0; i < M; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = COS[k];
        const wi = sg * SIN[k];
        const a = i + j;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

const zr = new Float64Array(M);
const zi = new Float64Array(M);
// Windowed frame x[off..off+N) -> spectrum bins 0..M into (outR, outI) at offset o.
function rfft(x, off, outR, outI, o) {
  for (let n = 0; n < M; n++) {
    zr[n] = x[off + 2 * n] * WIN[2 * n];
    zi[n] = x[off + 2 * n + 1] * WIN[2 * n + 1];
  }
  cfft(zr, zi, false);
  for (let k = 0; k <= M; k++) {
    const k1 = k % M;
    const k2 = (M - k) % M;
    const er = 0.5 * (zr[k1] + zr[k2]);
    const ei = 0.5 * (zi[k1] - zi[k2]);
    const or = 0.5 * (zi[k1] + zi[k2]);
    const oi = -0.5 * (zr[k1] - zr[k2]);
    outR[o + k] = er + WR[k] * or - WI[k] * oi;
    outI[o + k] = ei + WR[k] * oi + WI[k] * or;
  }
}
// Spectrum bins 0..M -> windowed, normalised frame added into y[off..off+N).
function irfftAdd(sr, si, o, y, off) {
  for (let k = 0; k < M; k++) {
    const ar = sr[o + k];
    const ai = si[o + k];
    const br = sr[o + M - k];
    const bi = -si[o + M - k];
    const er = 0.5 * (ar + br);
    const ei = 0.5 * (ai + bi);
    const dr = 0.5 * (ar - br);
    const di = 0.5 * (ai - bi);
    const or = dr * WR[k] + di * WI[k];
    const oi = di * WR[k] - dr * WI[k];
    zr[k] = er - oi;
    zi[k] = ei + or;
  }
  cfft(zr, zi, true);
  const g = 1 / (M * 1.5);
  for (let n = 0; n < M; n++) {
    y[off + 2 * n] += zr[n] * g * WIN[2 * n];
    y[off + 2 * n + 1] += zi[n] * g * WIN[2 * n + 1];
  }
}

// ---------- Windowed-sinc resampler ----------
function makeFilter(rIn, rOut) {
  const step = rIn / rOut;
  const fc = 0.9 * Math.min(1, rOut / rIn);
  const K = Math.ceil(24 / Math.min(1, rOut / rIn));
  const R = 256;
  const beta = 7;
  const i0 = (x) => {
    let s = 1;
    let t = 1;
    for (let k = 1; k < 30; k++) {
      t *= (x / (2 * k)) * (x / (2 * k));
      s += t;
    }
    return s;
  };
  const tab = new Float32Array(2 * K * R + 2);
  for (let i = 0; i < tab.length; i++) {
    const d = i / R - K;
    const u = d / K;
    const w = Math.abs(u) >= 1 ? 0 : i0(beta * Math.sqrt(1 - u * u)) / i0(beta);
    const s = d === 0 ? 1 : Math.sin(Math.PI * fc * d) / (Math.PI * fc * d);
    tab[i] = fc * s * w;
  }
  return { step, K, R, tab, w: new Float64Array(2 * K) };
}
// out[c][oo + j - j0] = sum_i src[c][i - base] * h(j*step - i), src zero outside [base, base+len).
function resample(flt, src, base, out, oo, j0, j1) {
  const { step, K, R, tab, w } = flt;
  const len = src[0].length;
  const nc = out.length;
  for (let j = j0; j < j1; j++) {
    const t = j * step;
    const it = Math.floor(t);
    const p0 = (t - it + 2 * K - 1) * R;
    const ib = Math.floor(p0);
    const fr = p0 - ib;
    const lo = it - K + 1;
    for (let m = 0; m < 2 * K; m++) {
      const q = ib - m * R;
      w[m] = tab[q] + fr * (tab[q + 1] - tab[q]);
    }
    const m0 = Math.max(0, base - lo);
    const m1 = Math.min(2 * K, base + len - lo);
    for (let c = 0; c < nc; c++) {
      const s = src[c < src.length ? c : 0];
      let acc = 0;
      for (let m = m0, i = lo + m0 - base; m < m1; m++, i++) acc += s[i] * w[m];
      out[c][oo + j - j0] = acc;
    }
  }
}

// ---------- Separation ----------
let sessions = null;

async function loadModels(m) {
  importScripts(m.ortUrl);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.simd = m.simd;
  const url = URL.createObjectURL(new Blob([m.wasm], { type: 'application/wasm' }));
  ort.env.wasm.wasmPaths = { [m.simd ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm']: url };
  m.wasm = null;
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false };
  const v = await ort.InferenceSession.create(new Uint8Array(m.vocals), opts);
  URL.revokeObjectURL(url);
  m.vocals = null;
  progress(0.03, 0.05, '正在载入模型');
  const a = await ort.InferenceSession.create(new Uint8Array(m.accompaniment), opts);
  m.accompaniment = null;
  sessions = { v, a };
}

async function separate(m) {
  await loadModels(m);
  const sr = m.sampleRate;
  const L = m.length;
  const L44 = sr === MODEL_SR ? L : Math.ceil((L * MODEL_SR) / sr);
  const Tn = Math.floor((L44 + PAD - 1) / H) + 1;
  const K = Math.max(1, Math.ceil((Tn - T) / S) + 1);
  const inF = sr === MODEL_SR ? null : makeFilter(sr, MODEL_SR);
  const outF = sr === MODEL_SR ? null : makeFilter(MODEL_SR, sr);

  const segLen = T * H + PAD;
  const x = [new Float32Array(segLen), new Float32Array(segLen)];
  const XR = new Float32Array(2 * T * NB);
  const XI = new Float32Array(2 * T * NB);
  const mag = new Float32Array(2 * T * F);
  const mask = new Float32Array(2 * T * NB);
  const prev = new Float32Array(2 * O * NB);
  const fade = new Float32Array(O);
  for (let j = 0; j < O; j++) fade[j] = 0.5 + 0.5 * Math.cos((Math.PI * (j + 0.5)) / O);
  const y = [new Float32Array(segLen), new Float32Array(segLen)];
  const tail = [new Float32Array(PAD), new Float32Array(PAD)];
  const magT = new ort.Tensor('float32', mag, [2, 1, T, F]);

  // Streamed output: complete 44.1 kHz vocal samples -> input-rate chunks posted to the page.
  let hist = [new Float32Array(0), new Float32Array(0)];
  let hBase = 0;
  let jNext = 0;
  const emit = (chunk, start, final) => {
    const cut = Math.max(0, -start);
    const end = Math.min(chunk[0].length, L44 - start);
    chunk = [chunk[0].subarray(cut, Math.max(cut, end)), chunk[1].subarray(cut, Math.max(cut, end))];
    start += cut;
    if (!outF) {
      if (chunk[0].length) {
        const out = [chunk[0].slice(), chunk[1].slice()];
        postMessage({ type: 'out', start, data: out }, [out[0].buffer, out[1].buffer]);
      }
      return;
    }
    const keep = hist[0].length;
    const joined = [new Float32Array(keep + chunk[0].length), new Float32Array(keep + chunk[1].length)];
    for (let c = 0; c < 2; c++) {
      joined[c].set(hist[c]);
      joined[c].set(chunk[c], keep);
    }
    hist = joined;
    const hEnd = hBase + hist[0].length;
    let j1 = final ? L : Math.min(L, Math.floor((hEnd - outF.K - 1) / outF.step));
    if (j1 > jNext) {
      const out = [new Float32Array(j1 - jNext), new Float32Array(j1 - jNext)];
      resample(outF, hist, hBase, out, 0, jNext, j1);
      postMessage({ type: 'out', start: jNext, data: out }, [out[0].buffer, out[1].buffer]);
      jNext = j1;
    }
    const drop = Math.max(0, Math.floor(jNext * outF.step) - outF.K + 1 - hBase);
    if (drop > 0) {
      hist = [hist[0].slice(drop), hist[1].slice(drop)];
      hBase += drop;
    }
  };

  for (let k = 0; k < K; k++) {
    const f0 = k * S;
    const last = k === K - 1;
    const a = f0 * H - PAD;
    for (let c = 0; c < 2; c++) x[c].fill(0);
    if (inF) {
      const j0 = Math.max(0, a);
      const j1 = Math.min(L44, a + segLen);
      if (j1 > j0) {
        const i0 = Math.max(0, Math.floor(j0 * inF.step) - inF.K + 1);
        const i1 = Math.min(L, Math.floor((j1 - 1) * inF.step) + inF.K + 1);
        const src = await read('a', i0, i1);
        resample(inF, src, i0, x, j0 - a, j0, j1);
      }
    } else {
      const i0 = Math.max(0, a);
      const i1 = Math.min(L, a + segLen);
      if (i1 > i0) {
        const src = await read('a', i0, i1);
        for (let c = 0; c < 2; c++) x[c].set(src[c < src.length ? c : 0], i0 - a);
      }
    }

    for (let c = 0; c < 2; c++) {
      for (let j = 0; j < T; j++) {
        const o = (c * T + j) * NB;
        rfft(x[c], j * H, XR, XI, o);
        const mo = (c * T + j) * F;
        for (let b = 0; b < F; b++) mag[mo + b] = Math.sqrt(XR[o + b] * XR[o + b] + XI[o + b] * XI[o + b]);
      }
    }
    const base = 0.05 + (0.92 * k) / K;
    const span = 0.92 / K;
    const v = (await sessions.v.run({ x: magT })).y.data;
    progress(base + span * 0.45, base + span * 0.9, '正在分离人声');
    const ac = (await sessions.a.run({ x: magT })).y.data;
    progress(base + span * 0.9, base + span * 1.35, '正在分离人声');

    const jEnd = last ? T : S;
    for (let c = 0; c < 2; c++) {
      for (let j = 0; j < T; j++) {
        const mo = (c * T + j) * F;
        const o = (c * T + j) * NB;
        let hi = 0;
        for (let b = 0; b < F; b++) {
          const vv = v[mo + b] * v[mo + b];
          const r = (vv + 5e-11) / (vv + ac[mo + b] * ac[mo + b] + 1e-10);
          mask[o + b] = r;
          if (b >= F - 128) hi += r;
        }
        mask.fill(hi / 128, o + F, o + NB);
        if (k > 0 && j < O) {
          const po = (c * O + j) * NB;
          const w = fade[j];
          for (let b = 0; b < NB; b++) mask[o + b] = w * prev[po + b] + (1 - w) * mask[o + b];
        }
      }
      if (!last) prev.set(mask.subarray((c * T + S) * NB, (c * T + T) * NB), c * O * NB);
    }

    for (let c = 0; c < 2; c++) {
      y[c].fill(0, PAD);
      y[c].set(tail[c]);
      for (let j = 0; j < jEnd; j++) {
        const o = (c * T + j) * NB;
        for (let b = 0; b < NB; b++) {
          XR[o + b] *= mask[o + b];
          XI[o + b] *= mask[o + b];
        }
        irfftAdd(XR, XI, o, y[c], j * H);
      }
    }
    const n = last ? jEnd * H + PAD : jEnd * H;
    emit([y[0].subarray(0, n), y[1].subarray(0, n)], a, last);
    for (let c = 0; c < 2; c++) tail[c].set(y[c].subarray(jEnd * H, jEnd * H + PAD));
  }
  progress(0.98, 1, '正在合成音轨');
  postMessage({ type: 'done' });
}

// ---------- Difference extraction ----------
const BLOCK = 1 << 18;

async function mono(src, start, end) {
  const d = await read(src, start, end);
  if (d.length === 1) return d[0];
  const out = new Float32Array(end - start);
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * (d[0][i] + d[1][i]);
  return out;
}

function xcorrPeak(a, b, maxLag) {
  let P = 1;
  while (P < a.length + maxLag + 1) P <<= 1;
  const ar = new Float64Array(P);
  const ai = new Float64Array(P);
  const br = new Float64Array(P);
  const bi = new Float64Array(P);
  ar.set(a);
  br.set(b);
  const fft = (re, im, inv) => {
    for (let i = 0, j = 0; i < P; i++) {
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
      let bit = P >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j |= bit;
    }
    for (let size = 2; size <= P; size <<= 1) {
      const half = size >> 1;
      const ang = ((inv ? 2 : -2) * Math.PI) / size;
      const wr0 = Math.cos(ang);
      const wi0 = Math.sin(ang);
      for (let i = 0; i < P; i += size) {
        let wr = 1;
        let wi = 0;
        for (let j = 0; j < half; j++) {
          const p = i + j;
          const q = p + half;
          const tr = re[q] * wr - im[q] * wi;
          const ti = re[q] * wi + im[q] * wr;
          re[q] = re[p] - tr; im[q] = im[p] - ti;
          re[p] += tr; im[p] += ti;
          const t = wr * wr0 - wi * wi0;
          wi = wr * wi0 + wi * wr0;
          wr = t;
        }
      }
    }
  };
  fft(ar, ai, false);
  fft(br, bi, false);
  for (let i = 0; i < P; i++) {
    const r = ar[i] * br[i] + ai[i] * bi[i];
    const im = ai[i] * br[i] - ar[i] * bi[i];
    ar[i] = r;
    ai[i] = im;
  }
  fft(ar, ai, true);
  let best = 0;
  let bestV = -Infinity;
  for (let l = -maxLag; l <= maxLag; l++) {
    const v = Math.abs(ar[(l + P) % P]);
    if (v > bestV) {
      bestV = v;
      best = l;
    }
  }
  return -best;
}

async function difference(m) {
  const { sampleRate: sr, lenA, lenB } = m;
  const maxLag = Math.round(2 * sr);
  const D = Math.max(1, Math.round(sr / 5512.5));
  const maxLagD = Math.ceil(maxLag / D);
  const nD = Math.floor(lenA / D);
  const E = Math.min(nD, (1 << 20) - maxLagD - 1);
  const e0 = Math.floor((nD - E) / 2) * D;
  const decim = async (src, start, len) => {
    const out = new Float32Array(len);
    const bl = Math.floor(BLOCK / D);
    for (let p = 0; p < len; p += bl) {
      const n = Math.min(bl, len - p);
      const s = start + p * D;
      const lo = Math.max(0, s);
      const hi = Math.min(src === 'a' ? lenA : lenB, s + n * D);
      if (hi <= lo) continue;
      const x = await mono(src, lo, hi);
      for (let i = 0; i < n; i++) {
        let acc = 0;
        for (let q = i * D, e = q + D; q < e; q++) {
          const z = s + q - lo;
          if (z >= 0 && z < x.length) acc += x[z];
        }
        out[p + i] = acc;
      }
    }
    return out;
  };
  const mD = await decim('a', e0, E);
  const aD = await decim('b', e0, E);
  const coarse = xcorrPeak(mD, aD, maxLagD) * D;

  const W = 4096;
  const R = 2 * D;
  const nEx = 24;
  const score = new Float64Array(2 * R + 1);
  const ovA = Math.max(0, -coarse);
  const ovB = Math.min(lenA, lenB - coarse);
  for (let e = 0; e < nEx && ovB - ovA > W + 2 * R; e++) {
    const p = Math.floor(ovA + R + ((ovB - ovA - W - 2 * R) * (e + 0.5)) / nEx);
    const x = await mono('a', p, p + W);
    const lo = Math.max(0, p + coarse - R);
    const hi = Math.min(lenB, p + coarse + R + W);
    const y = await mono('b', lo, hi);
    for (let r = -R; r <= R; r++) {
      let s = 0;
      for (let i = 0; i < W; i++) {
        const z = p + i + coarse + r - lo;
        if (z >= 0 && z < y.length) s += x[i] * y[z];
      }
      score[r + R] += s;
    }
  }
  let lag = coarse;
  let bestS = -Infinity;
  for (let r = -R; r <= R; r++) {
    if (Math.abs(score[r + R]) > bestS) {
      bestS = Math.abs(score[r + R]);
      lag = coarse + r;
    }
  }

  const n0 = Math.max(0, -lag);
  const n1 = Math.min(lenA, lenB - lag);
  const nc = m.chA;
  const sxy = new Float64Array(nc);
  const syy = new Float64Array(nc);
  for (let p = n0; p < n1; p += BLOCK) {
    const q = Math.min(n1, p + BLOCK);
    const a = await read('a', p, q);
    const b = await read('b', p + lag, q + lag);
    for (let c = 0; c < nc; c++) {
      const x = a[c];
      const y = b[Math.min(c, b.length - 1)];
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < x.length; i++) {
        s1 += x[i] * y[i];
        s2 += y[i] * y[i];
      }
      sxy[c] += s1;
      syy[c] += s2;
    }
  }
  const gains = Array.from(sxy, (v, c) => (syy[c] > 0 ? v / syy[c] : 0));

  // Cancellation check: residual / (gain * accompaniment) energy per frame (N samples, mid channel) and octave band.
  const edges = [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((f) => Math.min(M, Math.round((f * N) / sr)));
  const nBand = edges.length - 1;
  const cells = [];
  const rm = new Float32Array(N);
  const am = new Float32Array(N);
  const SR = new Float32Array(NB);
  const SI = new Float32Array(NB);
  const bandE = (x) => {
    rfft(x, 0, SR, SI, 0);
    const e = new Float64Array(nBand);
    for (let b = 0; b < nBand; b++) for (let k = edges[b]; k < edges[b + 1]; k++) e[b] += SR[k] * SR[k] + SI[k] * SI[k];
    return e;
  };
  for (let p = 0; p < lenA; p += BLOCK) {
    const q = Math.min(lenA, p + BLOCK);
    const a = await read('a', p, q);
    const lo = Math.max(p, n0);
    const hi = Math.min(q, n1);
    const b = hi > lo ? await read('b', lo + lag, hi + lag) : null;
    for (let c = 0; c < nc; c++) {
      const o = a[c];
      const y = b && b[Math.min(c, b.length - 1)];
      const g = gains[c];
      for (let i = lo; i < hi; i++) o[i - p] -= g * y[i - lo];
    }
    for (let f = Math.ceil(lo / N) * N; f + N <= hi; f += N) {
      rm.fill(0);
      am.fill(0);
      for (let c = 0; c < nc; c++) {
        const y = b[Math.min(c, b.length - 1)];
        for (let i = 0; i < N; i++) {
          rm[i] += a[c][f - p + i];
          am[i] += gains[c] * y[f - lo + i];
        }
      }
      cells.push(bandE(rm), bandE(am));
    }
    postMessage({ type: 'out', start: p, data: a }, a.map((x) => x.buffer));
  }
  const ratios = [];
  for (let bd = 0; bd < nBand; bd++) {
    let peak = 0;
    for (let i = 1; i < cells.length; i += 2) peak = Math.max(peak, cells[i][bd]);
    for (let i = 0; i < cells.length; i += 2) if (cells[i + 1][bd] > peak * 1e-3) ratios.push(cells[i][bd] / cells[i + 1][bd]);
  }
  ratios.sort((x, y) => x - y);
  const r5 = ratios.length ? ratios[Math.floor(ratios.length * 0.05)] : 1;
  postMessage({ type: 'done', lagSamples: lag, gains, residual: r5 });
}

onmessage = (e) => {
  const m = e.data;
  if (m.type === 'data') {
    const resolve = pending.get(m.id);
    pending.delete(m.id);
    resolve(m.data);
    return;
  }
  const job = m.type === 'separate' ? separate(m) : difference(m);
  job.catch((err) => postMessage({ type: 'error', message: String((err && err.message) || err) }));
};

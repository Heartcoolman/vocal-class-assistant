'use strict';
(function (root) {
  const VC = (root.VC = root.VC || {});
  const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const KEY_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const MAXC = 5;
  const TH = { rise: 6, cut: 2.5, split: 3, weak: 1.2, glide: 2, flux: 2.5, uv: 0.25 };

  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const nextPow2 = (n) => {
    let p = 1;
    while (p < n) p <<= 1;
    return p;
  };
  const percentile = (arr, q) => {
    if (!arr.length) return NaN;
    const a = Float64Array.from(arr).sort();
    const i = clamp((a.length - 1) * q, 0, a.length - 1);
    const lo = Math.floor(i);
    const hi = Math.ceil(i);
    return a[lo] + (a[hi] - a[lo]) * (i - lo);
  };
  const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const r3 = (v) => Math.round(v * 1000) / 1000;

  const fftCache = new Map();
  function fft(re, im, inverse) {
    const n = re.length;
    let t = fftCache.get(n);
    if (!t) {
      const bits = Math.round(Math.log2(n));
      const rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        for (let b = 0, v = i; b < bits; b++, v >>= 1) r = (r << 1) | (v & 1);
        rev[i] = r;
      }
      const cos = new Float64Array(n >> 1);
      const sin = new Float64Array(n >> 1);
      for (let i = 0; i < n >> 1; i++) {
        cos[i] = Math.cos((2 * Math.PI * i) / n);
        sin[i] = -Math.sin((2 * Math.PI * i) / n);
      }
      t = { rev, cos, sin };
      fftCache.set(n, t);
    }
    const { rev, cos, sin } = t;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let x = re[i];
        re[i] = re[j];
        re[j] = x;
        x = im[i];
        im[i] = im[j];
        im[j] = x;
      }
    }
    const sg = inverse ? -1 : 1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = cos[k];
          const wi = sg * sin[k];
          const a = i + j;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }

  function decimate(x, sr) {
    const k = Math.max(1, Math.round(sr / 16000));
    const n = Math.floor(x.length / k);
    const y = new Float32Array(n);
    if (k === 1) {
      y.set(x.subarray(0, n));
      return { y, sr };
    }
    const M = 8 * k;
    const taps = 2 * M + 1;
    const fc = 0.42 / k;
    const h = new Float64Array(taps);
    let s = 0;
    for (let i = 0; i < taps; i++) {
      const m = i - M;
      const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
      const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
      h[i] = sinc * w;
      s += h[i];
    }
    for (let i = 0; i < taps; i++) h[i] /= s;
    for (let j = 0; j < n; j++) {
      const c = j * k - M;
      const i0 = Math.max(0, -c);
      const i1 = Math.min(taps, x.length - c);
      let acc = 0;
      for (let i = i0; i < i1; i++) acc += h[i] * x[c + i];
      y[j] = acc;
    }
    return { y, sr: sr / k };
  }

  function normalizeLevel(y, sr) {
    const w = Math.round(sr * 0.02);
    const r = [];
    for (let i = 0; i + w <= y.length; i += w) {
      let s = 0;
      for (let j = i; j < i + w; j++) s += y[j] * y[j];
      r.push(Math.sqrt(s / w));
    }
    const ref = percentile(r, 0.95);
    if (ref > 1e-7) {
      const g = 1 / ref;
      for (let i = 0; i < y.length; i++) y[i] *= g;
    }
    return y;
  }

  function highpass(y, sr, fc) {
    const w = Math.tan((Math.PI * fc) / sr);
    const q = Math.SQRT1_2;
    const k = 1 / (1 + w / q + w * w);
    const b0 = k;
    const b1 = -2 * k;
    const a1 = 2 * (w * w - 1) * k;
    const a2 = (1 - w / q + w * w) * k;
    const o = new Float32Array(y.length);
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < y.length; i++) {
      const x = y[i];
      const v = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = v;
      o[i] = v;
    }
    return o;
  }

  function betaWeights(n, a, b) {
    const w = new Float64Array(n);
    let s = 0;
    for (let i = 0; i < n; i++) {
      const x = (i + 1) / n;
      w[i] = x >= 1 ? 0 : Math.pow(x, a - 1) * Math.pow(1 - x, b - 1);
      s += w[i];
    }
    for (let i = 0; i < n; i++) w[i] /= s;
    return w;
  }

  function pyin(x, sr, hop, onProg) {
    const tauMin = Math.max(2, Math.floor(sr / 1100));
    const tauMax = Math.ceil(sr / 65);
    const W = Math.round(sr * 0.03);
    const L = W + tauMax + 2;
    const N = nextPow2(L);
    const n = Math.floor(x.length / hop) + 1;
    const half = W >> 1;
    const pad = new Float32Array(x.length + half + L + hop);
    pad.set(x, half);
    const zr = new Float64Array(N);
    const zi = new Float64Array(N);
    const cr = new Float64Array(N);
    const ci = new Float64Array(N);
    const cum = new Float64Array(L + 1);
    const dn = new Float64Array(tauMax + 3);
    const NT = 100;
    const thr = new Float64Array(NT);
    for (let i = 0; i < NT; i++) thr[i] = (i + 1) / NT;
    const tw = betaWeights(NT, 2, 11.333);
    const trT = new Float64Array(64);
    const trV = new Float64Array(64);
    const trP = new Float64Array(64);
    const candM = new Float32Array(n * MAXC);
    const candP = new Float32Array(n * MAXC);
    const candK = new Uint8Array(n);
    const voicedP = new Float32Array(n);
    const eDb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      if (onProg && (i & 1023) === 0) onProg(i / n);
      const off = i * hop;
      cum[0] = 0;
      for (let j = 0; j < L; j++) {
        const v = pad[off + j];
        cum[j + 1] = cum[j] + v * v;
      }
      const ea = cum[W];
      eDb[i] = 10 * Math.log10(ea / W + 1e-12);
      if (ea < 1e-6) continue;
      for (let j = 0; j < N; j++) {
        zr[j] = j < W ? pad[off + j] : 0;
        zi[j] = j < L ? pad[off + j] : 0;
      }
      fft(zr, zi, false);
      for (let k = 0; k < N; k++) {
        const nk = (N - k) & (N - 1);
        const ar = (zr[k] + zr[nk]) / 2;
        const ai = (zi[k] - zi[nk]) / 2;
        const br = (zi[k] + zi[nk]) / 2;
        const bi = -(zr[k] - zr[nk]) / 2;
        cr[k] = ar * br + ai * bi;
        ci[k] = ar * bi - ai * br;
      }
      fft(cr, ci, true);
      dn[0] = 1;
      let run = 0;
      for (let tau = 1; tau <= tauMax + 1; tau++) {
        const d = Math.max(0, ea + (cum[tau + W] - cum[tau]) - (2 * cr[tau]) / N);
        run += d;
        dn[tau] = run > 0 ? (d * tau) / run : 1;
      }
      let nt = 0;
      for (let tau = tauMin; tau <= tauMax && nt < 64; tau++) {
        if (dn[tau] < dn[tau - 1] && dn[tau] <= dn[tau + 1]) {
          const a = dn[tau - 1];
          const b = dn[tau];
          const c = dn[tau + 1];
          const den = a - 2 * b + c;
          const dl = den > 0 ? clamp((a - c) / (2 * den), -0.5, 0.5) : 0;
          trT[nt] = tau + dl;
          trV[nt] = b - 0.25 * (a - c) * dl;
          trP[nt] = 0;
          nt++;
        }
      }
      if (!nt) continue;
      let gmin = 0;
      for (let j = 1; j < nt; j++) if (trV[j] < trV[gmin]) gmin = j;
      for (let s = 0; s < NT; s++) {
        let hit = -1;
        for (let j = 0; j < nt; j++) {
          if (trV[j] < thr[s]) {
            hit = j;
            break;
          }
        }
        if (hit >= 0) trP[hit] += tw[s];
        else trP[gmin] += tw[s] * 0.01;
      }
      let k = 0;
      let tot = 0;
      for (let c = 0; c < MAXC; c++) {
        let best = -1;
        for (let j = 0; j < nt; j++) if (trP[j] > 1e-4 && (best < 0 || trP[j] > trP[best])) best = j;
        if (best < 0) break;
        candM[i * MAXC + k] = 69 + 12 * Math.log2(sr / trT[best] / 440);
        candP[i * MAXC + k] = trP[best];
        tot += trP[best];
        trP[best] = 0;
        k++;
      }
      candK[i] = k;
      voicedP[i] = tot;
    }
    return { n, candM, candP, candK, voicedP, eDb };
  }

  function viterbiPitch(C) {
    const { n, candM, candP, candK, voicedP, eDb } = C;
    const vf = [];
    for (let i = 0; i < n; i++) if (voicedP[i] > 0.5) vf.push(eDb[i]);
    const refDb = vf.length ? percentile(vf, 0.95) : percentile(eDb, 0.99);
    const S = MAXC + 1;
    const SW = Math.log(0.01);
    const ST = Math.log(0.99);
    const jump = (d) => (d <= 1 ? 0 : Math.min(10, 1.2 * (d - 1)));
    let prev = new Float64Array(S).fill(-Infinity);
    let cur = new Float64Array(S);
    const back = new Int8Array(n * S);
    const emit = (i, s, ef) => {
      if (s === MAXC) return Math.log((1 - voicedP[i] * ef) * TH.uv + 1e-6);
      return s < candK[i] ? Math.log(candP[i * MAXC + s] * ef + 1e-9) : -Infinity;
    };
    const efOf = (i) => clamp((eDb[i] - (refDb - 45)) / 10, 0, 1);
    for (let s = 0; s < S; s++) prev[s] = emit(0, s, efOf(0));
    for (let i = 1; i < n; i++) {
      const ef = efOf(i);
      const kp = candK[i - 1];
      for (let s = 0; s < S; s++) {
        const e = emit(i, s, ef);
        if (e === -Infinity) {
          cur[s] = -Infinity;
          continue;
        }
        let best = -Infinity;
        let bi = MAXC;
        if (s === MAXC) {
          best = prev[MAXC] + ST;
          for (let q = 0; q < kp; q++) {
            const v = prev[q] + SW;
            if (v > best) {
              best = v;
              bi = q;
            }
          }
        } else {
          const m = candM[i * MAXC + s];
          best = prev[MAXC] + SW;
          for (let q = 0; q < kp; q++) {
            const v = prev[q] + ST - jump(Math.abs(m - candM[(i - 1) * MAXC + q]));
            if (v > best) {
              best = v;
              bi = q;
            }
          }
        }
        cur[s] = best + e;
        back[i * S + s] = bi;
      }
      const t = prev;
      prev = cur;
      cur = t;
    }
    const midi = new Float32Array(n).fill(NaN);
    const conf = new Float32Array(n);
    let s = 0;
    for (let q = 1; q < S; q++) if (prev[q] > prev[s]) s = q;
    for (let i = n - 1; i >= 0; i--) {
      if (s < MAXC) {
        midi[i] = candM[i * MAXC + s];
        conf[i] = voicedP[i];
      }
      if (i > 0) s = back[i * S + s];
    }
    return { midi, conf, refDb };
  }

  function spectralFeatures(y, sr, hop, n, withMaxFilter, midi) {
    const Wf = nextPow2(Math.round(sr * 0.032));
    const binHz = sr / Wf;
    const kLo = Math.max(1, Math.ceil(80 / binHz));
    const kHi = Math.min((Wf >> 1) - 1, Math.floor(Math.min(7000, sr / 2 - 100) / binHz));
    const kLow = Math.floor(200 / binHz);
    const win = new Float64Array(Wf);
    for (let i = 0; i < Wf; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Wf);
    const wid = new Int32Array(kHi + 1);
    for (let k = kLo; k <= kHi; k++) wid[k] = withMaxFilter ? Math.max(1, Math.round(0.03 * k)) : 0;
    const re = new Float64Array(Wf);
    const im = new Float64Array(Wf);
    const hist = [new Float64Array(kHi + 1), new Float64Array(kHi + 1), new Float64Array(kHi + 1)];
    const flux = new Float32Array(n);
    const low = new Float32Array(n);
    const harm = midi ? new Float32Array(n) : null;
    let f0 = 0;
    const sc = 400 / Wf;
    const h2 = Wf >> 1;
    for (let i = 0; i < n; i++) {
      const c = i * hop - h2;
      for (let j = 0; j < Wf; j++) {
        const p = c + j;
        re[j] = p >= 0 && p < y.length ? y[p] * win[j] : 0;
        im[j] = 0;
      }
      fft(re, im, false);
      if (harm) {
        if (midi[i] === midi[i]) f0 = 440 * Math.pow(2, (midi[i] - 69) / 12);
        let e = 1e-12;
        for (let hh = 1; f0 && hh <= 12 && hh * f0 < 5000; hh++) {
          const k = Math.round((hh * f0) / binHz);
          if (k + 1 >= h2) break;
          let mx = 0;
          for (let q = k - 1; q <= k + 1; q++) mx = Math.max(mx, re[q] * re[q] + im[q] * im[q]);
          e += mx;
        }
        harm[i] = 10 * Math.log10(e);
      }
      const Lc = hist[i % 3];
      for (let k = kLo; k <= kHi; k++) Lc[k] = Math.log(1 + sc * Math.hypot(re[k], im[k]));
      if (i < 2) continue;
      const Lp = hist[(i - 2) % 3];
      let f = 0;
      let lo = 0;
      for (let k = kLo; k <= kHi; k++) {
        let r = Lp[k];
        const w = wid[k];
        for (let q = Math.max(kLo, k - w); q <= Math.min(kHi, k + w); q++) if (Lp[q] > r) r = Lp[q];
        const d = Lc[k] - r;
        if (d > 0) f += d;
        if (k <= kLow) {
          const dl = Lc[k] - Lp[k];
          if (dl > 0) lo += dl;
        }
      }
      flux[i] = f;
      low[i] = lo;
    }
    if (harm) {
      let mx = -Infinity;
      for (let i = 0; i < n; i++) if (harm[i] > mx) mx = harm[i];
      for (let i = 0; i < n; i++) harm[i] = Math.max(harm[i], mx - 80);
    }
    return { flux, low, harm };
  }

  function energy20(y, sr, hop, n) {
    const cs = new Float64Array(y.length + 1);
    for (let i = 0; i < y.length; i++) cs[i + 1] = cs[i] + y[i] * y[i];
    const h = Math.round(sr * 0.01);
    const e = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = clamp(i * hop - h, 0, y.length);
      const b = clamp(i * hop + h, 0, y.length);
      e[i] = 10 * Math.log10((cs[b] - cs[a]) / (2 * h) + 1e-10);
    }
    return e;
  }

  function movingMax(a, r) {
    const n = a.length;
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let m = -Infinity;
      for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) if (a[j] > m) m = a[j];
      o[i] = m;
    }
    return o;
  }

  function estimateTuning(midi, conf, e20, refDb) {
    let s = 0;
    let c = 0;
    for (let i = 1; i < midi.length - 1; i++) {
      const m = midi[i];
      if (isNaN(m) || isNaN(midi[i - 1]) || isNaN(midi[i + 1])) continue;
      if (Math.abs(midi[i + 1] - midi[i - 1]) > 0.3) continue;
      const w = conf[i] * Math.pow(10, Math.min(0, e20[i] - refDb) / 10);
      s += w * Math.sin(2 * Math.PI * m);
      c += w * Math.cos(2 * Math.PI * m);
    }
    return s || c ? Math.atan2(s, c) / (2 * Math.PI) : 0;
  }

  function dpSegment(p, s, e, beta, out) {
    const n = e - s;
    const v = new Float64Array(n);
    const tmp = [];
    for (let i = 0; i < n; i++) {
      tmp.length = 0;
      for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) tmp.push(p[s + j]);
      tmp.sort((a, b) => a - b);
      v[i] = tmp[tmp.length >> 1];
    }
    if (n < 8) {
      out.push({ s, e });
      return;
    }
    const S1 = new Float64Array(n + 1);
    const S2 = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      S1[i + 1] = S1[i] + v[i];
      S2[i + 1] = S2[i] + v[i] * v[i];
    }
    const minL = 3;
    const maxL = 400;
    const F = new Float64Array(n + 1).fill(Infinity);
    const B = new Int32Array(n + 1);
    F[0] = 0;
    for (let b = minL; b <= n; b++) {
      for (let a = Math.max(0, b - maxL); a <= b - minL; a++) {
        if (F[a] === Infinity) continue;
        const L = b - a;
        const sm = S1[b] - S1[a];
        const c = F[a] + (S2[b] - S2[a] - (sm * sm) / L) + beta;
        if (c < F[b]) {
          F[b] = c;
          B[b] = a;
        }
      }
    }
    const cuts = [];
    for (let b = n; b > 0; b = B[b]) cuts.push(b);
    let a = 0;
    for (let k = cuts.length - 1; k >= 0; k--) {
      out.push({ s: s + a, e: s + cuts[k] });
      a = cuts[k];
    }
  }

  function segmentNotes(P, F, fps) {
    const n = P.midi.length;
    const { e20, flux } = F;
    const ed = F.harm;
    const voiced = new Uint8Array(n);
    const p = new Float32Array(n);
    const lm = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let m = -Infinity;
      for (let j = Math.max(0, i - 30); j <= Math.min(n - 1, i + 6); j++) if (e20[j] > m) m = e20[j];
      lm[i] = m;
    }
    for (let i = 0; i < n; i++) {
      if (!isNaN(P.midi[i]) && e20[i] > lm[i] - 18 && e20[i] > P.refDb - 40) {
        voiced[i] = 1;
        p[i] = P.midi[i] - P.tuning;
      }
    }
    for (let i = 1; i < n - 1; i++) {
      if (!voiced[i] && voiced[i - 1] && voiced[i + 1] && Math.abs(p[i - 1] - p[i + 1]) < 1) {
        voiced[i] = 1;
        p[i] = (p[i - 1] + p[i + 1]) / 2;
      }
    }
    const vflux = [];
    for (let i = 0; i < n; i++) if (voiced[i]) vflux.push(flux[i]);
    const fs = Math.max(1e-6, percentile(vflux, 0.9));
    const fluxAt = (i, r) => {
      let m = 0;
      for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) if (flux[j] > m) m = flux[j];
      return m / fs;
    };
    const rng = (a, b, f, init, arr) => {
      let m = init;
      for (let j = Math.max(0, a); j <= Math.min(n - 1, b); j++) m = f(m, (arr || e20)[j]);
      return m;
    };
    const dipAt = (i) => {
      const c = rng(i - 5, i + 1, Math.min, Infinity);
      const l = rng(i - 16, i - 4, Math.max, -Infinity);
      const r = rng(i, i + 10, Math.max, -Infinity);
      return Math.max(0, Math.min(l, r) - c);
    };
    const onsetAt = (i) => fluxAt(i, 4) + dipAt(i) / 6;
    const rise = (a, b) => rng(b, b + 8, Math.max, -Infinity, ed) - rng(a - 3, b + 2, Math.min, Infinity, ed);
    const onsetSpan = (a, b) => {
      let m = 0;
      for (let j = Math.max(0, a - 2); j <= Math.min(n - 1, b + 4); j++) if (flux[j] > m) m = flux[j];
      return m / fs + dipAt(b) / 6;
    };

    let segs = [];
    for (let i = 0; i < n; ) {
      if (!voiced[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j < n && voiced[j]) j++;
      const k0 = segs.length;
      dpSegment(p, i, j, 2.0, segs);
      for (let k = k0; k < segs.length; k++) segs[k].run = i;
      i = j;
    }
    const pitchOf = (sg) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = sg.s; i < sg.e; i++) {
        if (p[i] < lo) lo = p[i];
        if (p[i] > hi) hi = p[i];
      }
      let best = lo;
      let bd = -1;
      for (let x = lo; x <= hi + 1e-9; x += 0.05) {
        let d = 0;
        for (let i = sg.s; i < sg.e; i++) {
          const z = (x - p[i]) / 0.35;
          d += Math.exp(-0.5 * z * z);
        }
        if (d > bd) {
          bd = d;
          best = x;
        }
      }
      return best;
    };
    const finish = (sg) => {
      sg.pf = pitchOf(sg);
      sg.m = Math.round(sg.pf);
      return sg;
    };
    segs.forEach(finish);

    const merged = [];
    for (const sg of segs) {
      const pv = merged[merged.length - 1];
      if (pv && pv.run === sg.run && pv.e === sg.s && pv.m === sg.m) {
        pv.e = sg.e;
        finish(pv);
      } else merged.push(sg);
    }
    segs = merged;

    for (let changed = true; changed; ) {
      changed = false;
      for (let k = 0; k < segs.length; k++) {
        const sg = segs[k];
        if (sg.e - sg.s >= 10) continue;
        const pv = segs[k - 1];
        const nx = segs[k + 1];
        const okN = nx && nx.run === sg.run && nx.s === sg.e && Math.abs(nx.pf - sg.pf) <= 2.5 && onsetAt(sg.e) < TH.glide && nx.e - nx.s > sg.e - sg.s;
        const okP = pv && pv.run === sg.run && pv.e === sg.s && Math.abs(pv.pf - sg.pf) <= 2.5 && onsetAt(sg.s) < TH.glide && pv.e - pv.s > sg.e - sg.s;
        if (!okN && !okP) continue;
        const intoN = okN && (!okP || Math.abs(nx.pf - sg.pf) <= Math.abs(pv.pf - sg.pf));
        if (intoN) {
          nx.s = sg.s;
          segs.splice(k, 1);
        } else {
          pv.e = sg.e;
          segs.splice(k, 1);
        }
        changed = true;
        break;
      }
    }
    for (let k = 1; k < segs.length; k++) {
      if (segs[k - 1].run === segs[k].run && segs[k - 1].e === segs[k].s && segs[k - 1].m === segs[k].m) {
        segs[k - 1].e = segs[k].e;
        segs.splice(k, 1);
        k--;
      }
    }

    const out = [];
    for (const sg of segs) {
      const cands = [];
      for (let i = sg.s + 6; i < sg.e - 6; i++) {
        if (ed[i] > ed[i - 1] || ed[i] > ed[i + 1]) continue;
        if (rng(i - 3, i + 3, Math.min, Infinity, ed) < ed[i]) continue;
        const depth = Math.min(rng(i - 12, i, Math.max, -Infinity, ed), rng(i, i + 12, Math.max, -Infinity, ed)) - ed[i];
        if (depth < 2.5) continue;
        let j = i;
        let best = -Infinity;
        for (let q = i; q <= Math.min(sg.e - 2, i + 6); q++) {
          const sl = ed[q + 1] - ed[q - 1];
          if (sl > best) {
            best = sl;
            j = q;
          }
        }
        cands.push({ i: j, st: depth / 6 + 0.5 * fluxAt(j, 3), dip: depth });
      }
      for (let i = sg.s + 6; i < sg.e - 6; i++) {
        const f = flux[i] / fs;
        if (f < TH.flux) continue;
        let peak = true;
        for (let q = i - 5; q <= i + 5; q++) if (flux[q] > flux[i]) peak = false;
        if (peak && !cands.some((c) => Math.abs(c.i - i) < 6)) cands.push({ i, st: 0.6 * f + dipAt(i) / 6 });
      }
      cands.sort((a, b) => b.st - a.st);
      const cuts = [];
      const weak = [];
      for (const c of cands) {
        if (cuts.some((x) => Math.abs(x - c.i) < 8) || c.i - sg.s < 6 || sg.e - c.i < 6) continue;
        if (c.dip && c.st >= TH.cut && c.dip >= 4) cuts.push(c.i);
        else if (c.st >= TH.weak) weak.push(c);
      }
      cuts.sort((a, b) => a - b);
      let a = sg.s;
      for (const c of cuts.concat([sg.e])) {
        const piece = finish({ s: a, e: c, run: sg.run });
        piece.weak = weak.filter((w) => w.i > a + 5 && w.i < c - 5).map((w) => ({ t: w.i / fps, st: w.st }));
        out.push(piece);
        a = c;
      }
    }
    segs = out;

    for (let k = 1; k < segs.length; k++) {
      const a = segs[k - 1];
      const b = segs[k];
      const gap = b.s - a.e;
      if (gap > 0 && gap <= 12 && a.m === b.m && (onsetSpan(a.e, b.s) < (gap <= 3 ? TH.glide : TH.split) || rise(a.e, b.s) < TH.rise)) {
        a.e = b.e;
        a.weak = a.weak.concat(b.weak);
        finish(a);
        segs.splice(k, 1);
        k--;
      }
    }

    let notes = [];
    let prevEnd = -Infinity;
    for (const sg of segs) {
      if (sg.e - sg.s < 6) continue;
      const pe = notes.length ? notes[notes.length - 1].e : -1000;
      const gapF = sg.s - pe;
      let c = 0;
      let en = 0;
      for (let i = sg.s; i < sg.e; i++) {
        c += P.conf[i];
        en += e20[i];
      }
      notes.push({
        s: sg.s,
        e: sg.e,
        t0: sg.s / fps - 0.005,
        t1: sg.e / fps,
        m: sg.m,
        pf: sg.pf,
        os: gapF > 1 && gapF <= 15 ? onsetSpan(pe, sg.s) + 1 : onsetAt(sg.s) + (gapF > 1 ? 1 : 0),
        gap: Math.max(0, sg.s / fps - prevEnd),
        weak: sg.weak || [],
        conf: c / (sg.e - sg.s),
        en: en / (sg.e - sg.s),
      });
      prevEnd = sg.e / fps;
    }
    if (notes.length >= 8) {
      const ws = [];
      for (const x of notes) for (let k = 0; k < Math.round((x.t1 - x.t0) * 20 * x.conf); k++) ws.push(x.m);
      const med = percentile(ws, 0.5);
      notes = notes.filter((x) => Math.abs(x.m - med) <= 15);
    }
    for (let k = 0; k + 1 < notes.length; k++) {
      const a = notes[k];
      const b = notes[k + 1];
      const pv = notes[k - 1];
      const glide = a.e - a.s < 15 && b.os < TH.split && pv && pv.e >= a.s - 3 && (a.pf - pv.pf) * (b.pf - a.pf) > 0;
      const oct = a.e - a.s < 20 && b.s - a.e <= 3 && Math.abs(Math.abs(a.pf - b.pf) - 12) <= 0.7;
      if (((a.e - a.s < 9 || glide) && b.s - a.e <= 6 && Math.abs(a.pf - b.pf) <= 3) || oct) {
        if (a.os > b.os) {
          b.s = a.s;
          b.t0 = a.t0;
          b.os = a.os;
          b.gap = a.gap;
        }
        notes.splice(k, 1);
        k--;
      }
    }
    const enRef = percentile(notes.map((x) => x.en), 0.5);
    notes = notes.filter((x) => !(x.en < enRef - 20 || (x.en < enRef - 15 && x.t1 - x.t0 < 0.4)));
    for (let k = 1; k < notes.length; k++) {
      const a = notes[k - 1];
      const b = notes[k];
      if (b.t0 - a.t1 < 0.35 && b.os < TH.split && b.en < a.en - 6 && (b.t1 - b.t0 < 0.3 || b.en < a.en - 12)) {
        if (a.m === b.m) a.t1 = b.t1;
        notes.splice(k, 1);
        k--;
      }
    }
    for (const x of notes) {
      const i0 = Math.round(x.t0 * fps);
      const i1 = Math.min(n, Math.round(x.t1 * fps));
      const lv = percentile(Array.from(e20.subarray(i0, i1)), 0.75) - 15;
      let j = i1 - 1;
      while (j > i0 + 3 && e20[j] < lv) j--;
      x.tr = (j + 1) / fps;
    }
    return { notes, fluxScale: fs };
  }

  function onsetEnvelope(flux, fps) {
    const n = flux.length;
    const r = Math.round(fps * 0.5);
    const cs = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + flux[i];
    const o = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - r);
      const b = Math.min(n, i + r + 1);
      o[i] = Math.max(0, flux[i] - (cs[b] - cs[a]) / (b - a));
    }
    let ss = 0;
    for (let i = 0; i < n; i++) ss += o[i] * o[i];
    const sd = Math.sqrt(ss / n) || 1;
    for (let i = 0; i < n; i++) o[i] /= sd;
    return o;
  }

  function estimateTempo(o, fps) {
    const n = o.length;
    const N = nextPow2(2 * n);
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    let m = 0;
    for (let i = 0; i < n; i++) m += o[i];
    m /= n;
    for (let i = 0; i < n; i++) re[i] = o[i] - m;
    fft(re, im, false);
    for (let i = 0; i < N; i++) {
      re[i] = re[i] * re[i] + im[i] * im[i];
      im[i] = 0;
    }
    fft(re, im, true);
    const acf = new Float64Array(Math.min(n, Math.ceil((fps * 60 * 4) / 40) + 4));
    for (let i = 0; i < acf.length; i++) acf[i] = re[i] / re[0] / (1 - i / n);
    const at = (x) => {
      const i = Math.floor(x);
      return i + 1 < acf.length ? acf[i] + (acf[i + 1] - acf[i]) * (x - i) : 0;
    };
    const lo = Math.floor((fps * 60) / 220);
    const hi = Math.ceil((fps * 60) / 45);
    const S = new Float64Array(hi + 2);
    let best = lo;
    for (let L = lo; L <= hi + 1; L++) {
      const bpm = (60 * fps) / L;
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 110) / 0.75, 2));
      S[L] = (at(L) + 0.5 * at(2 * L) + 0.25 * at(4 * L)) * prior;
      if (L <= hi && S[L] > S[best]) best = L;
    }
    let P = best;
    if (best > lo && best < hi) {
      const a = S[best - 1];
      const b = S[best];
      const c = S[best + 1];
      const den = a - 2 * b + c;
      if (den < 0) P = best + clamp((a - c) / (2 * den), -0.5, 0.5);
    }
    const vals = Array.from(S.slice(lo, hi + 1)).filter((v) => v > 0);
    const conf = clamp((S[best] - percentile(vals, 0.5)) / (S[best] + 1e-9), 0, 1);
    return { P, conf };
  }

  function trackBeats(o, P) {
    const n = o.length;
    const sig = P / 32;
    const rad = Math.ceil(3 * sig);
    const local = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let j = -rad; j <= rad; j++) {
        const q = i + j;
        if (q >= 0 && q < n) s += o[q] * Math.exp(-0.5 * (j / sig) * (j / sig));
      }
      local[i] = s;
    }
    let lmax = 0;
    for (let i = 0; i < n; i++) if (local[i] > lmax) lmax = local[i];
    const lo = Math.max(1, Math.round(P / 2));
    const hi = Math.round(2 * P);
    const tx = new Float64Array(hi + 1);
    for (let d = lo; d <= hi; d++) tx[d] = -100 * Math.pow(Math.log(d / P), 2);
    const cum = new Float64Array(n);
    const back = new Int32Array(n).fill(-1);
    let started = false;
    for (let t = 0; t < n; t++) {
      let best = -Infinity;
      let bi = -1;
      for (let d = lo; d <= hi && t - d >= 0; d++) {
        const v = cum[t - d] + tx[d];
        if (v > best) {
          best = v;
          bi = t - d;
        }
      }
      if (!started || bi < 0) {
        cum[t] = local[t];
        if (local[t] > 0.01 * lmax) started = true;
      } else {
        cum[t] = local[t] + best;
        back[t] = bi;
      }
    }
    let t = Math.max(0, n - Math.round(P) - 1);
    for (let i = t; i < n; i++) if (cum[i] > cum[t]) t = i;
    const beats = [];
    for (; t >= 0; t = back[t]) beats.push(t);
    beats.reverse();
    return beats;
  }

  function makeGrid(beatsF, fps) {
    const nb = beatsF.length;
    const raw = beatsF.map((f) => f / fps);
    const sm = raw.map((_, i) => {
      const a = Math.max(0, i - 3);
      const b = Math.min(nb - 1, i + 3);
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let sxy = 0;
      const k = b - a + 1;
      for (let j = a; j <= b; j++) {
        sx += j;
        sy += raw[j];
        sxx += j * j;
        sxy += j * raw[j];
      }
      const sl = (k * sxy - sx * sy) / (k * sxx - sx * sx);
      return (sy - sl * sx) / k + sl * i;
    });
    const pA = (sm[Math.min(4, nb - 1)] - sm[0]) / Math.max(1, Math.min(4, nb - 1));
    const pB = (sm[nb - 1] - sm[Math.max(0, nb - 5)]) / Math.max(1, Math.min(4, nb - 1));
    const time = (x) => {
      if (x <= 0) return sm[0] + x * pA;
      if (x >= nb - 1) return sm[nb - 1] + (x - nb + 1) * pB;
      const i = Math.floor(x);
      return sm[i] + (sm[i + 1] - sm[i]) * (x - i);
    };
    const pos = (t) => {
      if (t <= sm[0]) return (t - sm[0]) / pA;
      if (t >= sm[nb - 1]) return nb - 1 + (t - sm[nb - 1]) / pB;
      let lo = 0;
      let hi = nb - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (sm[mid] <= t) lo = mid;
        else hi = mid;
      }
      return lo + (t - sm[lo]) / (sm[hi] - sm[lo]);
    };
    return { time, pos, n: nb };
  }

  function lineFirstNotes(notes, lines, beatSec) {
    const out = [];
    if (!lines) {
      for (let k = 0; k < notes.length; k++) {
        const pv = notes[k - 1];
        if (!pv || (notes[k].t0 - pv.tr >= Math.max(0.15, 0.3 * beatSec) && pv.t1 - pv.t0 >= 0.9 * beatSec)) out.push(notes[k]);
      }
      return out;
    }
    for (let k = 0; k < lines.length; k++) {
      if (!lines[k].syl.length) continue;
      const t0 = lines[k].t - 0.35 * beatSec;
      const t1 = k + 1 < lines.length ? lines[k + 1].t - 0.35 * beatSec : Infinity;
      const nt = notes.find((x) => x.t0 >= t0 && x.t0 < t1);
      if (nt) out.push(nt);
    }
    return out;
  }

  function analyzeRhythm(odf, low, hasMix, fps, notes, lines) {
    const o = onsetEnvelope(odf, fps);
    const tp = estimateTempo(o, fps);
    let P = tp.P;
    let grid = makeGrid(trackBeats(o, P), fps);
    const iois = [];
    for (let k = 1; k < notes.length; k++) {
      const d = notes[k].t0 - notes[k - 1].t0;
      if (d < 2.5) iois.push(d);
    }
    if (iois.length >= 8) {
      const med = percentile(iois, 0.5) / (P / fps);
      const bpm = (60 * fps) / P;
      let f = 1;
      if (med <= 0.375 && bpm / 2 >= 45) f = 2;
      else if (med >= 1.8 && bpm * 2 <= 220) f = 0.5;
      if (f !== 1) {
        P *= f;
        grid = makeGrid(trackBeats(o, P), fps);
      }
    }
    let near0 = 0;
    let nearH = 0;
    let tot = 0;
    for (const nt of notes) {
      const q = grid.pos(nt.t0);
      const ph = q - Math.floor(q);
      const w = Math.min(1, nt.t1 - nt.t0);
      tot += w;
      if (ph < 0.2 || ph > 0.8) near0 += w;
      else if (Math.abs(ph - 0.5) < 0.2) nearH += w;
    }
    let shifted = false;
    if (nearH > 1.5 * near0 && nearH > 0.3 * tot) {
      const bt = [];
      for (let i = 0; i < grid.n - 1; i++) bt.push(((grid.time(i) + grid.time(i + 1)) / 2) * fps);
      grid = makeGrid(bt, fps);
      shifted = true;
    }
    const nb = grid.n;
    const beatSec = (grid.time(nb - 1) - grid.time(0)) / Math.max(1, nb - 1);
    const zs = (a) => {
      const m = mean(a);
      const sd = Math.sqrt(mean(a.map((v) => (v - m) * (v - m)))) || 1;
      return a.map((v) => (v - m) / sd);
    };
    const peakNear = (arr, t) => {
      const f = Math.round(t * fps);
      let m = 0;
      for (let j = f - 3; j <= f + 3; j++) if (j >= 0 && j < arr.length && arr[j] > m) m = arr[j];
      return m;
    };
    const voc = new Array(nb).fill(0);
    for (const nt of notes) {
      const q = grid.pos(nt.t0);
      const i = Math.round(q);
      if (i >= 0 && i < nb && Math.abs(q - i) < 0.25) voc[i] += Math.log2(1 + (nt.t1 - nt.t0) / beatSec);
    }
    let A = zs(voc).map((v) => 0.7 * v);
    if (hasMix) {
      const aL = zs(Array.from({ length: nb }, (_, i) => peakNear(low, grid.time(i))));
      const aF = zs(Array.from({ length: nb }, (_, i) => peakNear(o, grid.time(i))));
      A = A.map((v, i) => v + aL[i] + 0.5 * aF[i]);
    }
    const ac = (lag) => {
      let s = 0;
      let c = 0;
      for (let i = 0; i + lag < nb; i++) {
        s += A[i] * A[i + lag];
        c++;
      }
      return c ? s / c : 0;
    };
    const firsts = lineFirstNotes(notes, lines, beatSec).map((nt) => grid.pos(nt.t0));
    const lens = [];
    for (let k = 1; k < firsts.length; k++) lens.push(Math.round((firsts[k] - firsts[k - 1]) * 2) / 2);
    const fitMod = (M, r) => (lens.length ? lens.filter((L) => Math.abs(L - M * Math.round(L / M) - r) < 0.26).length / lens.length : 0);
    const duple = (ac(2) + ac(4)) / 2;
    const triple = (ac(3) + ac(6)) / 2;
    let M = triple > duple + 0.15 ? 3 : 4;
    if (lens.length >= 3) {
      if (fitMod(3, 0) >= 0.75 && fitMod(2, 0) < 0.5) M = 3;
      else if (M === 3 && fitMod(2, 0) >= 0.75 && fitMod(3, 0) < 0.5) M = 4;
    }
    if (M === 4 && lens.length >= 3 && fitMod(4, 2) >= 0.6) M = 2;
    const mA = mean(A);
    let bestPh = 0;
    let bestSc = -Infinity;
    const phaseScores = [];
    for (let ph = 0; ph < M; ph++) {
      const sel = A.filter((_, i) => (i - ph) % M === 0);
      let sc = mean(sel) - mA;
      if (firsts.length) {
        let ls = 0;
        for (const q of firsts) {
          const r = q - ph;
          const pos = r - M * Math.floor(r / M + 1e-9);
          const dl = M - pos;
          if (pos < 0.26 || dl < 0.26) ls += 1;
          else if (dl <= 1.01) ls += 0.6;
          else if (dl <= 2.01) ls += 0.35;
        }
        sc += ((lines ? 2 : 1.5) * ls) / firsts.length;
      }
      phaseScores.push(sc);
      if (sc > bestSc) {
        bestSc = sc;
        bestPh = ph;
      }
    }
    if (hasMix && M === 4 && nb >= 16) {
      const L = Array.from({ length: nb }, (_, i) => peakNear(low, grid.time(i)));
      const at = (r) => mean(L.filter((_, i) => (((i - bestPh) % 4) + 4) % 4 === r));
      if (at(2) >= 0.85 * at(0) && (at(1) + at(3)) / 2 < 0.6 * at(0)) {
        M = 2;
        bestPh %= 2;
      }
    }
    const sorted = phaseScores.slice().sort((a, b) => b - a);
    return {
      grid,
      M,
      phase: bestPh,
      bpmRaw: (60 * fps) / P,
      tempoConf: tp.conf,
      meterConf: clamp(M === 3 ? triple - duple : duple - triple, 0, 1),
      downbeatConf: sorted.length > 1 ? clamp(sorted[0] - sorted[1], 0, 1) : 0,
      halfShift: shifted,
      beatSec,
    };
  }

  function snapQ(q, pen) {
    let best = 0;
    let bc = Infinity;
    const base = Math.floor(q);
    for (let g = base - 1; g <= base + 2; g += 0.25) {
      const fr = g - Math.floor(g);
      const cx = fr === 0 ? 0 : fr === 0.5 ? (pen ? pen[0] : 1) : pen ? pen[1] : 2;
      const c = Math.pow((q - g) / 0.11, 2) + 0.7 * cx;
      if (c < bc) {
        bc = c;
        best = g;
      }
    }
    return best;
  }

  function syllables(text) {
    const re = /[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ']*|\d|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
    return String(text || '').match(re) || [];
  }

  function detectKey(notes) {
    const h = new Array(12).fill(0);
    const pcOf = (m) => ((m % 12) + 12) % 12;
    notes.forEach((x) => {
      h[pcOf(x.m)] += x.d + (x.lineEnd ? 0.5 * x.d : 0);
    });
    let fin = notes[notes.length - 1];
    for (let i = notes.length - 1; i >= Math.max(0, notes.length - 4); i--) {
      if (notes[i].d >= 0.75) {
        fin = notes[i];
        break;
      }
    }
    const lastPc = fin ? pcOf(fin.m) : -1;
    if (fin) h[lastPc] += 2 * fin.d;
    const tot = h.reduce((a, b) => a + b, 0) || 1;
    const mh = mean(h);
    const corr = (prof, r) => {
      const a = [];
      for (let i = 0; i < 12; i++) a.push(prof[(i - r + 12) % 12]);
      const ma = mean(a);
      let s = 0;
      let sa = 0;
      let sh = 0;
      for (let i = 0; i < 12; i++) {
        s += (a[i] - ma) * (h[i] - mh);
        sa += (a[i] - ma) ** 2;
        sh += (h[i] - mh) ** 2;
      }
      return sa && sh ? s / Math.sqrt(sa * sh) : 0;
    };
    const inSet = (r, degs) => degs.reduce((s, d) => s + h[(r + d) % 12], 0) / tot;
    const res = [];
    for (let r = 0; r < 12; r++) {
      const maj = corr(KS_MAJOR, r);
      const min = corr(KS_MINOR, (r + 9) % 12);
      const penta = [0, 2, 4, 7, 9];
      const pentaFit = inSet(r, penta) >= 0.97 && penta.filter((d) => h[(r + d) % 12] >= 0.02 * tot).length >= 4;
      const sc = Math.max(maj, min) + 2 * (inSet(r, [0, 2, 4, 5, 7, 9, 11]) - 1) + (pentaFit ? 0.3 : 0) + (lastPc === r ? 0.1 : lastPc === (r + 9) % 12 ? 0.05 : 0);
      res.push({ pc: r, sc, mode: min > maj ? 'minor' : 'major', tonic: min > maj ? (r + 9) % 12 : r });
    }
    res.sort((a, b) => b.sc - a.sc);
    return { ...res[0], conf: clamp((res[0].sc - res[1].sc) * 3, 0, 1) };
  }

  function chooseDo(notes, keyPc) {
    let best = 60 + keyPc;
    let bc = Infinity;
    for (let k = 2; k <= 8; k++) {
      const d = keyPc + 12 * k;
      let c = 0;
      for (const x of notes) c += x.d * Math.abs(Math.floor((x.m - d) / 12));
      if (c < bc - 1e-9) {
        bc = c;
        best = d;
      }
    }
    return best;
  }

  function alignLyrics(seq, lines, grid, bar1, beatSec, report) {
    const toQ = (t) => grid.pos(t) - bar1;
    const sung = () => seq.filter((x) => x.m != null);
    const tol = 0.35 * beatSec;
    const L = lines.map((ln, k) => ({ ...ln, k, t1: k + 1 < lines.length ? lines[k + 1].t : Infinity, items: [] }));
    const notes = sung();
    for (const x of notes) {
      for (const ln of L) if (x.t0 >= ln.t - tol && x.t0 < ln.t1 - tol) x.line = ln.k;
    }
    for (const ln of L) ln.items = notes.filter((x) => x.line === ln.k);
    for (let k = 0; k + 1 < L.length; k++) {
      const a = L[k];
      const b = L[k + 1];
      if (!a.syl.length || !b.syl.length) continue;
      for (let it = 0; it < 2; it++) {
        const cost = (na, nb) => Math.abs(na - a.syl.length) + Math.abs(nb - b.syl.length);
        const c0 = cost(a.items.length, b.items.length);
        const lastA = a.items[a.items.length - 1];
        const firstB = b.items[0];
        if (lastA && cost(a.items.length - 1, b.items.length + 1) < c0 && Math.abs(lastA.t0 - b.t) < Math.max(0.5, beatSec)) {
          b.items.unshift(a.items.pop());
        } else if (firstB && cost(a.items.length + 1, b.items.length - 1) < c0 && Math.abs(firstB.t0 - b.t) < Math.max(0.5, beatSec)) {
          a.items.push(b.items.shift());
        } else break;
      }
    }
    for (const ln of L) {
      if (!ln.syl.length) continue;
      const c = ln.syl.length;
      const before = ln.items.length;
      let fix = 'ok';
      let items = ln.items;
      if (items.length && items.length < c) {
        fix = 'split';
        const cands = [];
        const md = percentile(items.map((x) => x.d), 0.5);
        for (const x of items) for (const w of x.weak) cands.push({ x, t: w.t, st: w.st + 1.5 * Math.log2(x.d / md) });
        cands.sort((a, b) => b.st - a.st);
        const trySplit = (x, q) => {
          if (!(q >= x.b + 0.25 - 1e-9 && q <= x.b + x.d - 0.25 + 1e-9)) return false;
          const i = seq.indexOf(x);
          const y = { ...x, b: q, d: x.b + x.d - q, t0: grid.time(q + bar1), weak: [], os: 1, gap: 0 };
          x.d = q - x.b;
          seq.splice(i + 1, 0, y);
          items.splice(items.indexOf(x) + 1, 0, y);
          return true;
        };
        for (const cd of cands) {
          if (items.length >= c) break;
          let q = snapQ(toQ(cd.t));
          if (!trySplit(cd.x, q)) {
            q = Math.round(toQ(cd.t) * 4) / 4;
            trySplit(cd.x, q);
          }
        }
        while (items.length < c) {
          let x = null;
          for (const y of items) if (y.d >= 0.5 && (!x || y.d > x.d)) x = y;
          if (!x) break;
          const mid = x.b + x.d / 2;
          const q = x.d >= 2 ? Math.round(mid) : x.d >= 1 ? Math.round(mid * 2) / 2 : Math.round(mid * 4) / 4;
          if (!trySplit(x, q) && !trySplit(x, x.b + Math.max(0.25, Math.floor(x.d * 2) / 4))) break;
        }
      }
      if (items.length > c) {
        fix = 'melisma';
        const med = percentile(items.map((x) => x.d), 0.5);
        const sc = items.map((x, i) => {
          if (!i) return Infinity;
          const pv = items[i - 1];
          return Math.min(5, x.os) + (x.gap > 0.03 ? 1 : 0) + 0.7 * Math.log2(x.d / med) + (x.m === pv.m && x.os >= TH.split ? 1 : 0);
        });
        const order = sc.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]).slice(0, c).map((v) => v[1]).sort((a, b) => a - b);
        order.forEach((idx, j) => (items[idx].w = ln.syl[j]));
      } else {
        items.forEach((x, j) => (x.w = ln.syl[j]));
      }
      if (items.length) items[items.length - 1].lineEnd = true;
      ln.first = items[0] || null;
      report.push({
        index: ln.k,
        t: r3(ln.t),
        text: ln.text,
        chars: c,
        notes: before,
        fix: items.length < c ? 'short' : fix,
        confidence: r3(before ? clamp(1 - Math.abs(before - c) / c, 0, 1) * mean(items.map((x) => x.conf || 0.5)) : 0),
      });
    }
    return L.filter((ln) => ln.syl.length && ln.first).map((ln) => ln.first);
  }

  function analyzeVoice(melody, sampleRate, progress, fixedTuning) {
    const mel = decimate(melody, sampleRate);
    const sr = mel.sr;
    const hop = Math.round(sr / 100);
    const fps = sr / hop;
    normalizeLevel(mel.y, sr);
    progress(0.04, '识别音高');
    const C = pyin(highpass(mel.y, sr, 100), sr, hop, (f) => progress(0.04 + 0.5 * f, '识别音高'));
    const n = C.n;
    const V = viterbiPitch(C);
    progress(0.56, '切分音符');
    const sf = spectralFeatures(mel.y, sr, hop, n, true, V.midi);
    const F = { e20: energy20(mel.y, sr, hop, n), flux: sf.flux, harm: sf.harm };
    const tuning = fixedTuning == null ? estimateTuning(V.midi, V.conf, F.e20, V.refDb) : fixedTuning;
    const seg = segmentNotes({ midi: V.midi, conf: V.conf, refDb: V.refDb, tuning }, F, fps);
    return { sr, hop, fps, n, flux: F.flux, low: sf.low, fluxScale: seg.fluxScale, tuning, notes: seg.notes };
  }

  function parseLines(raw) {
    if (!Array.isArray(raw) || !raw.length) return null;
    const lines = raw
      .filter((l) => l && isFinite(l.t))
      .map((l) => ({ t: +l.t, text: String(l.text || ''), syl: syllables(l.text) }))
      .sort((a, b) => a.t - b.t);
    return lines.some((l) => l.syl.length) ? lines : null;
  }

  function lineSpan(lines) {
    return (t) => {
      for (let k = 0; k < lines.length; k++) {
        const t1 = k + 1 < lines.length ? lines[k + 1].t : Infinity;
        if (lines[k].syl.length && t >= lines[k].t - 0.6 && t < t1 + 0.3) return true;
      }
      return false;
    };
  }

  function spanCoverage(notes, inSpan) {
    let tot = 0;
    let inn = 0;
    for (const x of notes) {
      tot += x.t1 - x.t0;
      if (inSpan(x.t0)) inn += x.t1 - x.t0;
    }
    return tot ? inn / tot : 0;
  }

  function onsetFunction(A, mix, sampleRate, notes) {
    const { sr, hop, n, fps } = A;
    if (mix && mix.length) {
      const mx = decimate(mix, sampleRate);
      normalizeLevel(mx.y, mx.sr);
      const mf = spectralFeatures(mx.y, sr, hop, n, false);
      return { odf: mf.flux, low: mf.low, hasMix: true };
    }
    const odf = Float32Array.from(A.flux);
    for (const x of notes) {
      const f = Math.round(x.t0 * fps);
      if (f >= 0 && f < n) odf[f] += A.fluxScale * Math.min(2, x.os);
    }
    return { odf, low: A.low, hasMix: false };
  }

  function firstBar(t0, R) {
    const { grid, M } = R;
    const q1 = snapQ(grid.pos(t0));
    let D = Math.ceil(q1 - 0.3);
    while ((((D - R.phase) % M) + M) % M !== 0) D++;
    if (D - q1 > M / 2 + 0.01) D -= M;
    return D;
  }

  function quantPen(notes, grid, bar1) {
    const fr = notes.map((x) => {
      const g = Math.round((grid.pos(x.t0) - bar1) * 4) / 4;
      return g - Math.floor(g);
    });
    const share = (f) => fr.filter((v) => v === f).length / fr.length;
    const s16 = share(0.25) + share(0.75);
    return [share(0.5) < 0.12 ? 2 : 1, s16 < 0.12 ? 4 : 2];
  }

  function quantizeNotes(notes, grid, bar1, M, pen) {
    const toQ = (t) => grid.pos(t) - bar1;
    pen = pen || quantPen(notes, grid, bar1);
    const items = notes.map((x) => ({ ...x, qs: snapQ(toQ(x.t0), pen), qe: snapQ(toQ(x.t1), pen) }));
    items.sort((a, b) => a.qs - b.qs);
    for (let k = 1; k < items.length; k++) {
      if (items[k].qs > items[k - 1].qs) continue;
      const a = items[k - 1];
      const b = items[k];
      const nx = items[k + 1];
      if (b.t1 - b.t0 > a.t1 - a.t0 && (!nx || nx.qs > b.qs + 0.25)) {
        a.qe = Math.min(a.qe, b.qs);
        b.qs += 0.25;
      } else if (!nx || nx.qs > a.qs + 0.25) {
        b.qs = a.qs + 0.25;
      } else {
        items.splice(k, 1);
        k--;
        continue;
      }
    }
    const cx = (q) => {
      const f = q - Math.floor(q);
      return f === 0 ? 0 : f === 0.5 ? 1 : 2;
    };
    const seq = [];
    for (let k = 0; k < items.length; k++) {
      const x = items[k];
      const nx = items[k + 1];
      const e = toQ(x.tr);
      let end;
      if (nx) {
        end = nx.qs;
        if (nx.qs - e >= 0.6) {
          let bc = Infinity;
          for (let g = x.qs + 0.25; g <= nx.qs - 0.5 + 1e-9; g += 0.25) {
            const c = Math.pow((g - e - 0.15) / 0.3, 2) + 0.7 * cx(g);
            if (c < bc) {
              bc = c;
              end = g;
            }
          }
        }
      } else {
        end = M * Math.ceil((x.qs + 0.75) / M);
        while (e > end + 1) end += M;
        if (e < end - 0.6) end = Math.max(x.qs + 0.25, Math.round((e + 0.2) * 2) / 2);
      }
      seq.push({ ...x, b: x.qs, d: end - x.qs });
      if (nx && nx.qs > end) seq.push({ b: end, d: nx.qs - end, m: null });
    }
    return seq;
  }

  function restPhrases(seq) {
    const phraseNotes = [];
    let prevRest = true;
    for (const x of seq) {
      if (x.m == null) prevRest = prevRest || x.d >= 0.75;
      else {
        if (prevRest) phraseNotes.push(x);
        prevRest = false;
      }
    }
    return phraseNotes;
  }

  function fitTempo(grid, bar1, M, b0, bEnd) {
    const i0 = Math.floor(b0 / M) * M - M;
    const i1 = Math.ceil(bEnd / M) * M + M;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let k = 0;
    for (let q = i0; q <= i1; q++) {
      const t = grid.time(q + bar1);
      sx += q;
      sy += t;
      sxx += q * q;
      sxy += q * t;
      k++;
    }
    const slope = (k * sxy - sx * sy) / (k * sxx - sx * sx);
    const icpt = (sy - slope * sx) / k;
    let maxRes = 0;
    for (let q = i0; q <= i1; q++) maxRes = Math.max(maxRes, Math.abs(grid.time(q + bar1) - (icpt + slope * q)));
    let tempoMap = null;
    if (maxRes > 0.1 * slope) {
      tempoMap = [];
      for (let q = i0; q <= i1; q += M) tempoMap.push([q, r3(grid.time(q + bar1))]);
    }
    return { tempoMap, bpm: Math.round((6000 / slope)) / 100, beat0: icpt, drift: maxRes };
  }

  function outNotes(seq) {
    return seq.map((x) => {
      const o = { b: x.b, d: x.d, m: x.m == null ? null : x.m };
      if (x.m != null && x.w) o.w = x.w;
      return o;
    });
  }

  function transcribeCore(melody, sampleRate, opts) {
    opts = opts || {};
    const progress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
    const tStart = now();
    const warnings = [];
    progress(0, '准备音频');
    const A = analyzeVoice(melody, sampleRate, progress);
    let notes = A.notes;

    const lines = parseLines(opts.lines);
    let lrcCoverage = null;
    if (lines && notes.length) {
      const inSpan = lineSpan(lines);
      lrcCoverage = spanCoverage(notes, inSpan);
      if (lrcCoverage >= 0.6) notes = notes.filter((x) => inSpan(x.t0));
      else warnings.push('歌词时间与人声位置不吻合，未按歌词裁剪音符');
    }
    if (!notes.length) throw new Error('未检测到可识别的旋律');

    progress(0.62, '分析节拍');
    const O = onsetFunction(A, opts.mix, sampleRate, notes);
    const R = analyzeRhythm(O.odf, O.low, O.hasMix, A.fps, notes, lines);
    const { grid, M } = R;

    progress(0.8, '量化节奏');
    const bar1 = firstBar(notes[0].t0, R);
    const seq = quantizeNotes(notes, grid, bar1, M);

    progress(0.88, '对齐歌词');
    const lineReport = [];
    let phraseNotes = [];
    if (lines) phraseNotes = alignLyrics(seq, lines, grid, bar1, R.beatSec, lineReport);
    if (!phraseNotes.length) phraseNotes = restPhrases(seq);

    progress(0.94, '判断调号');
    const sung = seq.filter((x) => x.m != null);
    const key = detectKey(sung);
    const keyPc = key.pc;
    const doMidi = chooseDo(sung, keyPc);

    const T = fitTempo(grid, bar1, M, seq[0].b, seq[seq.length - 1].b + seq[seq.length - 1].d);
    const { tempoMap, bpm } = T;

    const out = outNotes(seq);
    const phrases = Array.from(new Set(phraseNotes.map((x) => x.b))).sort((a, b) => a - b);

    const voicing = mean(sung.map((x) => x.conf || 0));
    const matched = lineReport.length ? lineReport.filter((l) => l.chars === l.notes).length / lineReport.length : null;
    const confParts = [voicing, R.tempoConf, key.conf, R.downbeatConf * 0.5 + 0.5];
    if (matched != null) confParts.push(matched);
    const report = {
      bpm,
      bpmRaw: Math.round(R.bpmRaw * 100) / 100,
      tempoConfidence: r3(R.tempoConf),
      tempoMap: !!tempoMap,
      tempoDriftSec: r3(T.drift),
      time: [M, 4],
      meterConfidence: r3(R.meterConf),
      downbeatConfidence: r3(R.downbeatConf),
      keyPc,
      keyName: KEY_NAMES[keyPc],
      detectedMode: key.mode,
      detectedTonic: KEY_NAMES[key.tonic],
      keyConfidence: r3(key.conf),
      tuningCents: Math.round(A.tuning * 100),
      noteCount: sung.length,
      restCount: seq.length - sung.length,
      lines: lineReport,
      lrcCoverage: lrcCoverage == null ? null : r3(lrcCoverage),
      voicingConfidence: r3(voicing),
      confidence: r3(mean(confParts)),
      durationSec: r3(melody.length / sampleRate),
      elapsedMs: 0,
      warnings,
    };
    report.elapsedMs = Math.round(now() - tStart);
    progress(1, '完成');
    return {
      format: 'vc-score',
      version: 1,
      keyPc,
      doMidi,
      time: [M, 4],
      bpm,
      beat0: r3(T.beat0),
      tempoMap,
      notes: out,
      chords: [],
      phrases,
      source: 'ai',
      report,
    };
  }

  const TC = {
    TH,
    KEY_NAMES,
    fft,
    percentile,
    mean,
    r3,
    decimate,
    normalizeLevel,
    spectralFeatures,
    energy20,
    estimateTuning,
    segmentNotes,
    analyzeRhythm,
    detectKey,
    chooseDo,
    alignLyrics,
    analyzeVoice,
    parseLines,
    lineSpan,
    spanCoverage,
    onsetFunction,
    firstBar,
    quantPen,
    quantizeNotes,
    restPhrases,
    fitTempo,
    outNotes,
  };
  VC.transcribeCore = transcribeCore;
  VC.TC = TC;
  if (typeof module === 'object' && module.exports) {
    module.exports = { transcribeCore, TH, TC };
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);

'use strict';
// Multi-part transcription: Basic Pitch posteriorgrams -> K-part Viterbi tracking -> notes per part -> shared grid.
// posteriorgrams() ports the windowing of basic_pitch/inference.py (Apache-2.0, Copyright 2022 Spotify AB), with changes.
(function (root) {
  const VC = root.VC || (root.VC = {});
  if (!VC.TC && typeof require === 'function') require('./transcribe-core.js');
  const TC = VC.TC;

  const SR = 22050;
  const HOP = 256;
  const WIN = 43844;
  const OLAP = 7680;
  const STEP = WIN - OLAP;
  const NF = 172;
  const EDGE = 15;
  const FPS = SR / HOP;
  const LO = 43 - 21;
  const HI = 86 - 21;
  const NAMES = { 2: ['高声部', '低声部'], 3: ['高声部', '中声部', '低声部'] };
  const P = { th: 0.15, J: 1.5, lam: 0.25, ron: 5, roff: 5, onW: 0.6, minRun: 6, wobble: 0.25, scoop: 0.2, glide: 0.15, actLo: 0.1, actW: 0.3, wide: 0.4, span: 11, oct: 1, sub: 1.5, k2: 0.42, k3: 0.6, homo: 0.6, ghost: 0.5 };

  function resample(x, sr) {
    if (sr === SR) return x;
    const step = sr / SR;
    const r = Math.min(1, SR / sr);
    const fc = 0.95 * r;
    const K = Math.ceil(10 / r);
    const R = 128;
    const tab = new Float32Array(2 * K * R + 2);
    for (let i = 0; i < tab.length; i++) {
      const d = i / R - K;
      const u = d / K;
      const w = Math.abs(u) >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * u);
      tab[i] = fc * (d === 0 ? 1 : Math.sin(Math.PI * fc * d) / (Math.PI * fc * d)) * w;
    }
    const n = Math.floor(x.length / step);
    const y = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const t = j * step;
      const it = Math.floor(t);
      const i0 = Math.max(0, it - K + 1);
      const i1 = Math.min(x.length - 1, it + K);
      let s = 0;
      for (let i = i0; i <= i1; i++) {
        const p = (i - t + K) * R;
        const q = Math.floor(p);
        s += x[i] * (tab[q] + (p - q) * (tab[q + 1] - tab[q]));
      }
      y[j] = s;
    }
    return y;
  }

  // run(input Float32Array [b*WIN], b) -> Promise<{ note, onset }> as [b,172,88].
  async function posteriorgrams(x, run, batch, prog) {
    const nw = Math.ceil((x.length + OLAP / 2) / STEP);
    const n = Math.max(1, Math.ceil(x.length / HOP));
    const note = new Float32Array(n * 88);
    const onset = new Float32Array(n * 88);
    for (let w0 = 0; w0 < nw; w0 += batch) {
      const b = Math.min(batch, nw - w0);
      const inp = new Float32Array(b * WIN);
      for (let k = 0; k < b; k++) {
        const s = (w0 + k) * STEP - OLAP / 2;
        const a = Math.max(0, s);
        const e = Math.min(x.length, s + WIN);
        if (e > a) inp.set(x.subarray(a, e), k * WIN + a - s);
      }
      const r = await run(inp, b);
      for (let k = 0; k < b; k++) {
        const w = w0 + k;
        const u1 = Math.min(n, Math.ceil(((w + 1) * STEP) / HOP));
        for (let u = Math.ceil((w * STEP) / HOP); u < u1; u++) {
          const f = (k * NF + EDGE + Math.round((u * HOP - w * STEP) / HOP)) * 88;
          note.set(r.note.subarray(f, f + 88), u * 88);
          onset.set(r.onset.subarray(f, f + 88), u * 88);
        }
      }
      prog((w0 + b) / nw);
    }
    return { note, onset, n };
  }

  function levels(x, n) {
    const lv = new Float32Array(n);
    for (let u = 0; u < n; u++) {
      const a = Math.max(0, u * HOP - 2 * HOP);
      const b = Math.min(x.length, u * HOP + 2 * HOP);
      let s = 1e-10;
      for (let i = a; i < b; i++) s += x[i] * x[i];
      lv[u] = 10 * Math.log10(s / Math.max(1, b - a));
    }
    return lv;
  }

  const gain = (v) => Math.min(1.6, Math.log(Math.max(v, 0.02) / P.th));

  // Viterbi over K-tuples of per-frame pitch candidates (slot 0 = rest), parts ordered high -> low without unison.
  function track(G, K) {
    const { note, onset, n } = G;
    const M = K + 3;
    const S = M + 1;
    const NS = Math.pow(S, K);
    const pw = [];
    for (let k = 0; k < K; k++) pw.push(Math.pow(S, k));
    const cand = new Int8Array(n * S).fill(-2);
    const sm = new Float32Array(88);
    for (let t = 0; t < n; t++) {
      for (let p = LO - 1; p <= HI + 1; p++) {
        let m = 0;
        for (let j = Math.max(0, t - 2); j <= Math.min(n - 1, t + 2); j++) m = Math.max(m, note[j * 88 + p]);
        sm[p] = m;
      }
      const pk = [];
      for (let p = LO; p <= HI; p++) if (sm[p] >= 0.06 && sm[p] >= sm[p - 1] && sm[p] >= sm[p + 1]) pk.push(p);
      pk.sort((a, b) => sm[b] - sm[a]);
      cand[t * S] = -1;
      for (let i = 0; i < Math.min(M, pk.length); i++) cand[t * S + 1 + i] = pk[i];
    }
    const onAt = (t, p) => {
      let m = 0;
      for (let j = Math.max(0, t - 2); j <= Math.min(n - 1, t + 2); j++) m = Math.max(m, onset[j * 88 + p]);
      return m;
    };
    const tc = new Float64Array(S * S);
    const back = new Uint8Array(n * K * NS);
    let D = new Float64Array(NS).fill(Infinity);
    let E = new Float64Array(NS);
    D[0] = 0;
    const prev = new Int8Array(S).fill(-2);
    prev[0] = -1;
    for (let t = 0; t < n; t++) {
      const cur = cand.subarray(t * S, t * S + S);
      const pv = t ? cand.subarray((t - 1) * S, t * S) : prev;
      for (let b = 0; b < S; b++) {
        const q = cur[b];
        const on = q >= 0 ? 1 - P.onW * onAt(t, q) : 1;
        for (let a = 0; a < S; a++) {
          const p = pv[a];
          let c;
          if (p === -2 || q === -2) c = Infinity;
          else if (p === -1) c = q === -1 ? 0 : P.ron * on;
          else if (q === -1) c = P.roff;
          else c = p === q ? 0 : P.J * on + P.lam * Math.abs(p - q);
          tc[a * S + b] = c;
        }
      }
      for (let k = 0; k < K; k++) {
        const bk = (t * K + k) * NS;
        const w = pw[k];
        for (let idx = 0; idx < NS; idx++) {
          const dn = Math.floor(idx / w) % S;
          const base = idx - dn * w;
          let best = Infinity;
          let arg = 0;
          for (let a = 0; a < S; a++) {
            const v = D[base + a * w] + tc[a * S + dn];
            if (v < best) {
              best = v;
              arg = a;
            }
          }
          E[idx] = best;
          back[bk + idx] = arg;
        }
        const tmp = D;
        D = E;
        E = tmp;
      }
      const va = G.act ? G.act[t] : 1;
      for (let idx = 0; idx < NS; idx++) {
        let c = 0;
        let last = 999;
        for (let k = 0; k < K; k++) {
          const p = cur[Math.floor(idx / pw[k]) % S];
          if (p === -2) {
            c = Infinity;
            break;
          }
          if (p >= 0) {
            if (p >= last) {
              c = Infinity;
              break;
            }
            if (last < 999 && last - p > P.span) c += P.wide * (last - p - P.span);
            last = p;
            c -= va * gain(note[t * 88 + p]);
          }
        }
        D[idx] += c;
      }
    }
    let s = 0;
    for (let idx = 1; idx < NS; idx++) if (D[idx] < D[s]) s = idx;
    const tr = [];
    for (let k = 0; k < K; k++) tr.push(new Int8Array(n));
    for (let t = n - 1; t >= 0; t--) {
      for (let k = 0; k < K; k++) tr[k][t] = cand[t * S + (Math.floor(s / pw[k]) % S)];
      for (let k = K - 1; k >= 0; k--) {
        const a = back[(t * K + k) * NS + s];
        s += (a - (Math.floor(s / pw[k]) % S)) * pw[k];
      }
    }
    return tr;
  }

  const runs = (a) => {
    const out = [];
    for (let i = 0; i < a.length; ) {
      let j = i;
      while (j < a.length && a[j] === a[i]) j++;
      out.push({ s: i, e: j, p: a[i] });
      i = j;
    }
    return out;
  };

  function cleanup(a) {
    const rs = runs(a);
    for (let k = 0; k < rs.length; k++) {
      const r = rs[k];
      if (r.p < 0 || r.e - r.s >= P.minRun) continue;
      const pv = rs[k - 1];
      const nx = rs[k + 1];
      const pp = pv && pv.p >= 0 ? pv.p : null;
      const np = nx && nx.p >= 0 ? nx.p : null;
      let to = -1;
      if (pp !== null && np !== null) to = Math.abs(pp - r.p) <= Math.abs(np - r.p) ? pp : np;
      else if (pp !== null) to = pp;
      else if (np !== null) to = np;
      a.fill(to, r.s, r.e);
    }
    // Vibrato flips around one pitch, scoops into a note, and glides between notes.
    const ws = runs(a);
    for (let k = 0; k + 1 < ws.length; k++) {
      const r = ws[k];
      const nx = ws[k + 1];
      if (r.p < 0 || nx.p < 0) continue;
      const len = (r.e - r.s) / FPS;
      const pp = k && ws[k - 1].p >= 0 ? ws[k - 1].p : null;
      let to = null;
      if (pp === nx.p && Math.abs(r.p - pp) === 1 && len < P.wobble) to = pp;
      else if (Math.abs(nx.p - r.p) === 1 && len < P.scoop) to = nx.p;
      else if (pp !== null && len < P.glide && r.p >= Math.min(pp, nx.p) - 1 && r.p <= Math.max(pp, nx.p) + 1) to = Math.abs(r.p - nx.p) <= Math.abs(r.p - pp) ? nx.p : pp;
      if (to === null) continue;
      r.p = to;
      a.fill(to, r.s, r.e);
    }
    return a;
  }

  // Phrases end at breaths (level 12 dB under the local peak for 0.12 s) or where every part rests for 0.3 s.
  function phrases(tr, lv) {
    const n = lv.length;
    const r = Math.round(0.5 * FPS);
    const brk = new Uint8Array(n);
    const mark = (test, len) => {
      for (let t = 0; t < n; ) {
        if (!test(t)) {
          t++;
          continue;
        }
        let e = t;
        while (e < n && test(e)) e++;
        if (e - t >= len * FPS) brk.fill(1, t, e);
        t = e;
      }
    };
    const peak = new Float32Array(n);
    for (let t = 0; t < n; t++) {
      let m = -Infinity;
      for (let j = Math.max(0, t - r); j <= Math.min(n - 1, t + r); j++) m = Math.max(m, lv[j]);
      peak[t] = m;
    }
    mark((t) => lv[t] < peak[t] - 12, 0.12);
    mark((t) => tr.every((a) => a[t] < 0), 0.3);
    const out = [];
    for (let t = 0; t < n; ) {
      if (brk[t]) {
        t++;
        continue;
      }
      let e = t;
      while (e < n && !brk[e]) e++;
      out.push([t, e]);
      t = e;
    }
    return out;
  }

  // A part that rests while others sing either rests or sings in unison with an adjacent part. Unison: a phrase
  // carried by a single line, a phrase the part does not otherwise sing in, or reaching / leaving the other pitch by step.
  function resolveUnison(tr, lv) {
    const K = tr.length;
    const src = tr.map((a) => Int8Array.from(a));
    const others = (k, t) => src.some((a, j) => j !== k && a[t] >= 0);
    const copy = (k, j, t, e) => {
      for (let i = t; i < e; i++) tr[k][i] = src[j][i];
    };
    // The upper of two parts an octave apart is masked as a harmonic of the lower one: inside a phrase the upper part
    // sings, its gaps over the lower part are filled an octave up when that stays within its range in the phrase.
    const octave = (k, p0, p1, t, e) => {
      let lo = 99;
      let hi = -1;
      for (let i = p0; i < p1; i++) {
        if (src[k][i] < 0) continue;
        lo = Math.min(lo, src[k][i]);
        hi = Math.max(hi, src[k][i]);
      }
      for (let i = t; i < e; i++) {
        const q = src[k + 1][i] + 12;
        if (src[k + 1][i] < 0 || q < lo - 2 || q > hi + 2) return;
      }
      for (let i = t; i < e; i++) tr[k][i] = src[k + 1][i] + 12;
    };
    const ph = phrases(src, lv);
    for (let i = 0; i < ph.length; i++) for (const a of tr) a.fill(-1, i ? ph[i - 1][1] : 0, ph[i][0]);
    if (ph.length) for (const a of tr) a.fill(-1, ph[ph.length - 1][1]);
    for (const [p0, p1] of ph) {
      const sung = src.map((a) => {
        let c = 0;
        for (let i = p0; i < p1; i++) if (a[i] >= 0) c++;
        return c;
      });
      let any = 0;
      let multi = 0;
      for (let i = p0; i < p1; i++) {
        const c = src.reduce((s, a) => s + (a[i] >= 0 ? 1 : 0), 0);
        if (c) any++;
        if (c > 1) multi++;
      }
      if (!any) continue;
      if (multi < 0.1 * any) {
        for (let i = p0; i < p1; i++) {
          let m = -1;
          for (const a of src) m = Math.max(m, a[i]);
          for (const a of tr) a[i] = m;
        }
        continue;
      }
      const enough = Math.max(0.3 * FPS, 0.15 * any);
      for (let k = 0; k < K; k++) {
        const a = src[k];
        const nb = [k - 1, k + 1].filter((j) => j >= 0 && j < K);
        if (sung[k] < enough) {
          const j = nb.reduce((b, x) => (sung[x] > sung[b] ? x : b), nb[0]);
          if (sung[j] >= enough) copy(k, j, p0, p1);
          continue;
        }
        for (let t = p0; t < p1; ) {
          if (a[t] >= 0 || !others(k, t)) {
            t++;
            continue;
          }
          let e = t;
          while (e < p1 && a[e] < 0 && others(k, e)) e++;
          const before = t > p0 && a[t - 1] >= 0;
          const at = before ? Math.min(e - 1, t + 4) : Math.max(t, e - 5);
          const ref = before ? a[t - 1] : e < p1 ? a[e] : -1;
          let partner = -1;
          let pd = Infinity;
          for (const j of nb) {
            if (ref < 0 || src[j][at] < 0) continue;
            if (Math.abs(src[j][at] - ref) < pd) {
              pd = Math.abs(src[j][at] - ref);
              partner = j;
            }
          }
          if (partner >= 0 && pd <= 2 && e - t >= 0.2 * FPS) copy(k, partner, t, e);
          else if (P.oct && k + 1 < K && e - t >= 0.2 * FPS) octave(k, p0, p1, t, e);
          t = e;
        }
      }
    }
    return tr;
  }

  // Level valley depth (dB) at each frame: lower of the two side peaks (30-140 ms away) minus the local minimum.
  function valleys(lv) {
    const n = lv.length;
    const v = new Float32Array(n);
    const mx = (a, b) => {
      let m = -Infinity;
      for (let j = Math.max(0, a); j <= Math.min(n - 1, b); j++) m = Math.max(m, lv[j]);
      return m;
    };
    for (let t = 0; t < n; t++) {
      let m = Infinity;
      for (let j = Math.max(0, t - 2); j <= Math.min(n - 1, t + 2); j++) m = Math.min(m, lv[j]);
      v[t] = Math.max(0, Math.min(mx(t - 12, t - 3), mx(t + 3, t + 12)) - m);
    }
    return v;
  }

  // Notes of one part track: runs of equal pitch. Level valleys and other parts' note starts inside a run are kept
  // as weak onsets, which lyric alignment may use to split re-articulated repeated notes.
  function partNotes(a, G, dip, starts) {
    const { note, onset, n } = G;
    const out = [];
    for (const r of runs(a)) {
      if (r.p < 0 || r.e - r.s < 0.08 * FPS) continue;
      const p = r.p;
      const weak = [];
      const on = (t) => {
        let m = 0;
        for (let j = t - 3; j <= t + 3; j++) m = Math.max(m, onset[j * 88 + p]);
        return m;
      };
      for (let t = r.s + 8; t < r.e - 8; t++) {
        let peak = dip[t] >= 1.5;
        for (let j = t - 5; j <= t + 5 && peak; j++) if (j !== t && dip[j] > dip[t]) peak = false;
        if (peak) weak.push({ t: (t + 2) / FPS, st: dip[t] / 6 + on(t + 2) });
      }
      for (const t of starts) {
        if (t < r.s + 8 || t >= r.e - 8 || weak.some((w) => Math.abs(w.t * FPS - t) < 6)) continue;
        let d = 0;
        for (let j = t - 4; j <= t + 2; j++) d = Math.max(d, dip[j]);
        weak.push({ t: t / FPS, st: d / 6 + on(t) });
      }
      let os = 0;
      for (let j = Math.max(0, r.s - 3); j <= Math.min(n - 1, r.s + 3); j++) os = Math.max(os, onset[j * 88 + p]);
      let c = 0;
      for (let j = r.s; j < r.e; j++) c += note[j * 88 + p];
      out.push({ t0: r.s / FPS, t1: r.e / FPS, tr: r.e / FPS, m: p + 21, os: 5 * os, conf: c / (r.e - r.s), weak, gap: 0 });
    }
    for (let k = 0; k < out.length; k++) out[k].gap = k ? Math.max(0, out[k].t0 - out[k - 1].t1) : 1;
    return out;
  }

  // Accompaniment leaking into the vocals: per-bin leak gain = 5th percentile of |V|/|A| over frames where the
  // accompaniment is loud, removed with a power mask (over-subtraction P.sub, floor -13 dB).
  function unmix(v, a) {
    const N = 1024;
    const H = 256;
    const B = N / 2 + 1;
    const L = v.length;
    const win = new Float64Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
    const nF = Math.ceil(L / H) + 1;
    const re = new Float64Array(N);
    const im = new Float64Array(N);
    const spec = (f) => {
      const c = f * H - N / 2;
      for (let i = 0; i < N; i++) {
        const p = c + i;
        re[i] = p >= 0 && p < L ? v[p] * win[i] : 0;
        im[i] = p >= 0 && p < a.length ? a[p] * win[i] : 0;
      }
      TC.fft(re, im, false);
    };
    const S = 2;
    const nS = Math.ceil(nF / S);
    const mv = new Float32Array(nS * B);
    const ma = new Float32Array(nS * B);
    for (let f = 0; f < nS; f++) {
      spec(f * S);
      for (let k = 0; k < B; k++) {
        const j = (N - k) % N;
        mv[k * nS + f] = Math.hypot(re[k] + re[j], im[k] - im[j]) / 2;
        ma[k * nS + f] = Math.hypot(im[k] + im[j], re[j] - re[k]) / 2;
      }
    }
    const g0 = new Float64Array(B);
    for (let k = 0; k < B; k++) {
      const A = ma.subarray(k * nS, (k + 1) * nS);
      const thr = TC.percentile(Array.from(A), 0.6);
      const r = [];
      for (let f = 0; f < nS; f++) if (A[f] > thr) r.push(mv[k * nS + f] / (A[f] + 1e-9));
      g0[k] = r.length ? TC.percentile(r, 0.05) : 0;
    }
    const g = new Float64Array(B);
    let gmax = 0;
    for (let k = 0; k < B; k++) {
      let s = 0;
      let c = 0;
      for (let j = Math.max(0, k - 4); j <= Math.min(B - 1, k + 4); j++) {
        s += g0[j];
        c++;
      }
      g[k] = (P.sub * s) / c;
      gmax = Math.max(gmax, g[k]);
    }
    if (gmax < 0.02) return { y: v, act: null };
    const y = new Float32Array(L);
    const act = new Float32Array(nF);
    const k0 = Math.round((80 * N) / SR);
    const k1 = Math.round((5000 * N) / SR);
    const yr = new Float64Array(N);
    const yi = new Float64Array(N);
    for (let f = 0; f < nF; f++) {
      spec(f);
      let ev = 1e-9;
      let ey = 1e-9;
      for (let k = 0; k < B; k++) {
        const j = (N - k) % N;
        const vr = (re[k] + re[j]) / 2;
        const vi = (im[k] - im[j]) / 2;
        const am = Math.hypot(im[k] + im[j], re[j] - re[k]) / 2;
        const q = (g[k] * am) / (Math.hypot(vr, vi) + 1e-12);
        const m = Math.sqrt(Math.max(0.05, 1 - q * q));
        yr[k] = m * vr;
        yi[k] = m * vi;
        if (k >= k0 && k <= k1) {
          const e = vr * vr + vi * vi;
          ev += e;
          ey += m * m * e;
        }
        if (k && k < N / 2) {
          yr[N - k] = m * vr;
          yi[N - k] = -m * vi;
        }
      }
      act[f] = Math.min(1, Math.max(0, (ey / ev - P.actLo) / P.actW));
      TC.fft(yr, yi, true);
      const c = f * H - N / 2;
      for (let i = 0; i < N; i++) {
        const p = c + i;
        if (p >= 0 && p < L) y[p] += (yr[i] * win[i]) / (N * 1.5);
      }
    }
    return { y, act };
  }

  function correlation(x, y) {
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      sxy += x[i] * y[i];
      sxx += x[i] * x[i];
      syy += y[i] * y[i];
    }
    return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
  }

  // Share of sung frames where all K tracked parts sound at distinct pitches.
  function fullShare(G, K) {
    const tr = track(G, K);
    tr.forEach(cleanup);
    let any = 0;
    let full = 0;
    for (let t = 0; t < G.n; t++) {
      let c = 0;
      for (const a of tr) if (a[t] >= 0) c++;
      if (c) any++;
      if (c === K) full++;
    }
    return any ? full / any : 0;
  }

  // A part that mostly sits an octave, twelfth or two octaves above a lower part is that part's overtone, not a voice.
  function dropGhosts(tr) {
    const out = tr.slice();
    for (let k = 0; k < out.length - 1 && out.length > 1; ) {
      const a = out[k];
      let on = 0;
      let hit = 0;
      for (let t = 0; t < a.length; t++) {
        if (a[t] < 0) continue;
        on++;
        for (let j = k + 1; j < out.length; j++) {
          const d = a[t] - out[j][t];
          if (out[j][t] >= 0 && (d === 12 || d === 19 || d === 24)) {
            hit++;
            break;
          }
        }
      }
      if (on && hit / on >= P.ghost) out.splice(k, 1);
      else k++;
    }
    return out;
  }

  function estimateParts(G) {
    const r2 = fullShare(G, 2);
    const r3 = fullShare(G, 3);
    return { K: r3 >= P.k3 ? 3 : r2 >= P.k2 ? 2 : 1, r2: TC.r3(r2), r3: TC.r3(r3) };
  }

  function frontEnd(x, sampleRate) {
    const mel = TC.decimate(x, sampleRate);
    TC.normalizeLevel(mel.y, mel.sr);
    const sr = mel.sr;
    const hop = Math.round(sr / 100);
    const n = Math.floor(mel.y.length / hop) + 1;
    const sf = TC.spectralFeatures(mel.y, sr, hop, n, true);
    return { sr, hop, fps: sr / hop, n, flux: sf.flux, low: sf.low, fluxScale: 1 };
  }

  function union(parts) {
    const all = [].concat(...parts).sort((a, b) => a.t0 - b.t0 || b.m - a.m);
    return all.filter((x, i) => !i || x.t0 - all[i - 1].t0 >= 0.03);
  }

  function setFluxScale(A, notes) {
    const v = [];
    for (const x of notes) for (let i = Math.round(x.t0 * A.fps); i < Math.min(A.n, Math.round(x.t1 * A.fps)); i++) v.push(A.flux[i]);
    A.fluxScale = Math.max(1e-6, v.length ? TC.percentile(v, 0.9) : 1);
  }

  // Shared back end: grid, quantisation, lyrics (part 0, copied to lower parts at shared onsets), key, tempo.
  function buildScore(parts, R, lines, lrcCoverage, extra, alignLower) {
    const { grid, M } = R;
    const all = union(parts);
    const bar1 = TC.firstBar(all[0].t0, R);
    const pen = TC.quantPen(all, grid, bar1);
    const seqs = parts.map((ns) => TC.quantizeNotes(ns, grid, bar1, M, pen));
    const lineReport = [];
    let phraseNotes = [];
    if (lines) phraseNotes = TC.alignLyrics(seqs[0], lines, grid, bar1, R.beatSec, lineReport);
    if (!phraseNotes.length) phraseNotes = TC.restPhrases(seqs[0]);
    // Lower parts that move with part 0 may get their own lyric alignment; others take part 0's syllable at shared starts.
    const top = seqs[0].filter((x) => x.m != null);
    const near = (b) => top.find((y) => Math.abs(y.b - b) <= 0.25);
    for (const sq of seqs.slice(1)) {
      const own = sq.filter((x) => x.m != null);
      const shared = own.filter((x) => near(x.b)).length;
      if (alignLower && lines && own.length && shared >= P.homo * own.length && own.length >= P.homo * top.length) {
        TC.alignLyrics(sq, lines, grid, bar1, R.beatSec, []);
        continue;
      }
      for (const x of own) {
        const y = near(x.b);
        if (y && y.w) x.w = y.w;
      }
    }
    const sung = [].concat(...seqs.map((sq) => sq.filter((x) => x.m != null))).sort((a, b) => a.b - b.b || b.m - a.m);
    const key = TC.detectKey(sung);
    const doMidi = TC.chooseDo(sung, key.pc);
    let b0 = Infinity;
    let b1 = -Infinity;
    for (const sq of seqs) {
      if (!sq.length) continue;
      b0 = Math.min(b0, sq[0].b);
      b1 = Math.max(b1, sq[sq.length - 1].b + sq[sq.length - 1].d);
    }
    const T = TC.fitTempo(grid, bar1, M, b0, b1);
    const voicing = TC.mean(sung.map((x) => x.conf || 0));
    const matched = lineReport.length ? lineReport.filter((l) => l.chars === l.notes).length / lineReport.length : null;
    const confParts = [voicing, R.tempoConf, key.conf, R.downbeatConf * 0.5 + 0.5];
    if (matched != null) confParts.push(matched);
    const confidence = TC.r3(TC.mean(confParts));
    const names = NAMES[seqs.length] || [];
    const score = {
      format: 'vc-score',
      version: 1,
      keyPc: key.pc,
      doMidi,
      time: [M, 4],
      bpm: T.bpm,
      beat0: TC.r3(T.beat0),
      tempoMap: T.tempoMap,
      notes: TC.outNotes(seqs[0]),
      chords: [],
      phrases: Array.from(new Set(phraseNotes.map((x) => x.b))).sort((a, b) => a - b),
      source: 'ai',
      confidence,
    };
    if (seqs.length > 1) {
      score.partName = names[0];
      score.parts = seqs.slice(1).map((sq, k) => ({ name: names[k + 1], notes: TC.outNotes(sq) }));
    }
    score.report = Object.assign(
      {
        bpm: T.bpm,
        bpmRaw: Math.round(R.bpmRaw * 100) / 100,
        tempoConfidence: TC.r3(R.tempoConf),
        tempoMap: !!T.tempoMap,
        time: [M, 4],
        meterConfidence: TC.r3(R.meterConf),
        downbeatConfidence: TC.r3(R.downbeatConf),
        keyPc: key.pc,
        keyName: TC.KEY_NAMES[key.pc],
        detectedMode: key.mode,
        keyConfidence: TC.r3(key.conf),
        noteCounts: seqs.map((sq) => sq.filter((x) => x.m != null).length),
        lines: lineReport,
        lrcCoverage: lrcCoverage == null ? null : TC.r3(lrcCoverage),
        voicingConfidence: TC.r3(voicing),
        confidence,
      },
      extra
    );
    return score;
  }

  function trimToLines(parts, lines, warnings) {
    if (!lines) return { parts, cov: null };
    const inSpan = TC.lineSpan(lines);
    const cov = TC.spanCoverage(parts[0], inSpan);
    if (cov >= 0.6) return { parts: parts.map((ns) => ns.filter((x) => inSpan(x.t0))), cov };
    warnings.push('歌词时间与人声位置不吻合，未按歌词裁剪音符');
    return { parts, cov };
  }

  function fromTracks(inp, prog) {
    const warnings = [];
    const lines = TC.parseLines(inp.lines);
    const tracks = inp.partTracks.slice().sort((a, b) => a.part - b.part);
    const K = tracks.length;
    const As = [];
    tracks.forEach((tk, k) => As.push(TC.analyzeVoice(tk.pcm, tk.sampleRate, (f, text) => prog(((k + f) / K) * 0.85, text), k ? As[0].tuning : null)));
    const tm = trimToLines(As.map((A) => A.notes), lines, warnings);
    const parts = tm.parts.filter((ns) => ns.length);
    if (!tm.parts[0].length) throw new Error('未检测到可识别的旋律');
    prog(0.88, '分析节拍');
    let best = null;
    tracks.forEach((tk, k) => {
      if (!tm.parts[k].length) return;
      const O = TC.onsetFunction(As[k], inp.mix, inp.sampleRate || tk.sampleRate, tm.parts[k]);
      const R = TC.analyzeRhythm(O.odf, O.low, O.hasMix, As[k].fps, tm.parts[k], lines);
      if (!best || R.tempoConf > best.R.tempoConf + 1e-9) best = { R, k };
    });
    prog(0.95, '合并声部');
    return buildScore(parts, best.R, lines, tm.cov, { method: 'tracks', gridFromPart: best.k, warnings });
  }

  // inp: { vocals: Float32Array, sampleRate, mix?: Float32Array, lines?, nParts?: 'auto'|1|2|3, partTracks?: [{ part, pcm, sampleRate }] }
  // opts: { run(input, batch) -> Promise<{ note, onset }>, onProgress(f, text), batch }
  async function transcribePartsCore(inp, opts) {
    const prog = opts.onProgress || (() => {});
    const t0 = Date.now();
    if (inp.partTracks && inp.partTracks.length > 1) {
      const sc = fromTracks(inp, prog);
      sc.report.durationSec = TC.r3(Math.max(...inp.partTracks.map((t) => t.pcm.length / t.sampleRate)));
      sc.report.elapsedMs = Date.now() - t0;
      prog(1, '完成');
      return sc;
    }
    const tk = inp.partTracks && inp.partTracks.length === 1 ? inp.partTracks[0] : null;
    const vocals = tk ? tk.pcm : inp.vocals;
    const sr = tk ? tk.sampleRate : inp.sampleRate;
    const mono = (extra, base) => {
      const sc = VC.transcribeCore(vocals, sr, { mix: inp.mix, lines: inp.lines, onProgress: (f, text) => prog(base + (1 - base) * f, text) });
      sc.confidence = sc.report.confidence;
      Object.assign(sc.report, extra);
      return sc;
    };
    if (tk || inp.nParts === 1) return mono({ method: 'mono' }, 0);
    prog(0.01, '准备音频');
    let x = resample(vocals, sr);
    let leak = false;
    let act = null;
    if (inp.mix && inp.mix.length) {
      const a = resample(inp.mix, sr);
      if (correlation(x, a) < 0.95) {
        const u = unmix(x, a);
        leak = !!u.act;
        x = u.y;
        act = u.act;
      }
    }
    prog(0.05, '识别多声部音高');
    const G = await posteriorgrams(x, opts.run, opts.batch || 4, (f) => prog(0.05 + 0.6 * f, '识别多声部音高'));
    G.act = act;
    prog(0.66, '分配声部');
    const est = inp.nParts === 2 || inp.nParts === 3 ? { K: inp.nParts } : estimateParts(G);
    if (est.K === 1) return mono({ method: 'mono', partEstimate: est }, 0.7);
    const all0 = track(G, est.K);
    all0.forEach(cleanup);
    const tr = dropGhosts(all0);
    if (tr.length < all0.length) est.ghosts = all0.length - tr.length;
    if (tr.length === 1) return mono({ method: 'mono', partEstimate: est }, 0.7);
    const lv = levels(x, G.n);
    resolveUnison(tr, lv);
    const dip = valleys(lv);
    const warnings = [];
    const lines = TC.parseLines(inp.lines);
    const starts = tr.map((a) => runs(a).filter((r) => r.p >= 0).map((r) => r.s));
    const tm = trimToLines(tr.map((a, k) => partNotes(a, G, dip, [].concat(...starts.filter((_, j) => j !== k)))), lines, warnings);
    const parts = tm.parts.filter((ns) => ns.length);
    if (!tm.parts[0].length) throw new Error('未检测到可识别的旋律');
    prog(0.8, '分析节拍');
    const A = frontEnd(vocals, sr);
    const all = union(parts);
    setFluxScale(A, all);
    const O = TC.onsetFunction(A, inp.mix, sr, all);
    const R = TC.analyzeRhythm(O.odf, O.low, O.hasMix, A.fps, all, lines);
    prog(0.92, '量化节奏');
    const sc = buildScore(parts, R, lines, tm.cov, { method: 'basic-pitch', partEstimate: est, leakRemoved: leak, warnings }, true);
    sc.report.durationSec = TC.r3(vocals.length / sr);
    sc.report.elapsedMs = Date.now() - t0;
    prog(1, '完成');
    return sc;
  }

  const PC = { SR, FPS, P, NAMES, resample, posteriorgrams, levels, unmix, track, cleanup, phrases, resolveUnison, valleys, partNotes, estimateParts, transcribePartsCore };
  VC.PC = PC;
  if (typeof module === 'object' && module.exports) module.exports = { PC };
})(typeof globalThis !== 'undefined' ? globalThis : self);

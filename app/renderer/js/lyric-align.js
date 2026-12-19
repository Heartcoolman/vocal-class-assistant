'use strict';
(function (root) {
  const VC = (root.VC = root.VC || {});
  const FPS = 100;
  const LEAD = 0.1;
  const ANCHOR_TOL = 1.5;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const sortNum = (a) => Float64Array.from(a).sort();
  const median = (a) => {
    if (!a.length) return NaN;
    const s = sortNum(a);
    return s.length & 1 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const percentile = (a, q) => {
    const s = sortNum(a);
    return s.length ? s[clamp(Math.round((s.length - 1) * q), 0, s.length - 1)] : NaN;
  };
  const r2 = (v) => Math.round(v * 100) / 100;

  const TAG = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;
  const CREDIT = /^(作词|作曲|编曲|词曲|填词|谱曲|原曲|演唱|原唱|翻唱|歌手|制作人|制作|监制|出品人?|发行|出版|混音|缩混|母带|录音|录音师|和声|配唱|伴唱|和音|吉他|贝斯|鼓|弦乐|键盘|钢琴|口琴|笛子|二胡|策划|统筹|后期|企划|宣传|版权|词|曲|op|sp|isrc|lyrics?|lyricist|composer|arranger|producer|written by|composed by|arranged by|produced by|vocals?)\s*[:：]/i;
  const NOTICE = /著作权|版权所有|未经.{0,12}许可|纯音乐.{0,4}请欣赏|没有填词的纯音乐/;
  const PART = /^(男|女|合|齐|领|众|男女|童|独)\s*[:：]\s*/;
  const TITLE_LINE = /^.{1,40}\s[-－—–]\s.{1,40}$/;
  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const chars = (s) => (String(s).match(/[㐀-鿿豈-﫿]|[a-z0-9']+/gi) || []).length;

  function parse(text) {
    const timed = [];
    const plain = [];
    let offset = 0;
    String(text || '').replace(/^\uFEFF/, '').split(/\r?\n|\r/).forEach((raw) => {
      const s = raw.trim();
      const off = s.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
      if (off) {
        offset = parseInt(off[1], 10) / 1000;
        return;
      }
      if (/^\[[a-z#]+:[^\]]*\]$/i.test(s)) return;
      const times = [];
      let used = 0;
      let m;
      TAG.lastIndex = 0;
      while ((m = TAG.exec(s)) && m.index === used) {
        times.push(parseInt(m[1], 10) * 60 + parseFloat(m[2].replace(':', '.')));
        used = TAG.lastIndex;
      }
      const body = s.slice(used).replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();
      if (times.length) times.forEach((t) => timed.push({ t, text: body }));
      else plain.push({ t: null, text: body });
    });
    if (!timed.length) return { lines: plain, synced: false };
    timed.forEach((l) => {
      l.t = Math.max(0, l.t - offset);
    });
    timed.sort((a, b) => a.t - b.t);
    return { lines: timed, synced: true };
  }

  function clean(lines, opts) {
    const title = norm(opts && opts.title);
    const synced = lines.some((l) => l.t != null);
    const out = [];
    let seenText = 0;
    for (const l of lines) {
      let text = String(l.text || '').trim();
      if (text) {
        if (CREDIT.test(text) || NOTICE.test(text)) continue;
        if (seenText < 3 && (TITLE_LINE.test(text) || (title && norm(text) === title && (!synced || (l.t != null && l.t < 1))))) continue;
        text = text.replace(PART, '');
        if (!norm(text)) continue;
        seenText++;
        out.push({ t: l.t, text, a: l.a });
      } else if (out.length && out[out.length - 1].text) {
        out.push({ t: l.t, text: '' });
      }
    }
    while (out.length && !out[out.length - 1].text && out[out.length - 1].t == null) out.pop();
    return out;
  }

  function biquadHP(fc, sr) {
    const w = Math.tan((Math.PI * Math.min(fc, sr * 0.4)) / sr);
    const k = 1 / (1 + w * Math.SQRT2 + w * w);
    return { k, a1: 2 * (w * w - 1) * k, a2: (1 - w * Math.SQRT2 + w * w) * k, x1: 0, x2: 0, y1: 0, y2: 0 };
  }

  function step(f, v) {
    const y = f.k * (v - 2 * f.x1 + f.x2) - f.a1 * f.y1 - f.a2 * f.y2;
    f.x2 = f.x1;
    f.x1 = v;
    f.y2 = f.y1;
    f.y1 = y;
    return y;
  }

  function levels(pw, n) {
    const e = new Float32Array(n);
    for (let i = 0; i < n; i++) e[i] = 10 * Math.log10((pw[Math.max(0, i - 1)] + pw[i] + pw[Math.min(n - 1, i + 1)]) / 3 + 1e-11);
    let mx = -Infinity;
    for (let i = 0; i < n; i++) if (e[i] > mx) mx = e[i];
    const loud = [];
    for (let i = 0; i < n; i++) if (e[i] > mx - 60) loud.push(e[i]);
    return { e, R: loud.length ? percentile(loud, 0.95) : 0 };
  }

  // Full-band (>100 Hz) level gives onsets and pauses; the >4 kHz level tells singing from
  // accompaniment bleed in a separated vocal stem, which is mostly below 2.5 kHz.
  function analyze(x, sr) {
    const H = Math.max(1, Math.round(sr / FPS));
    const n = Math.floor(x.length / H);
    const fl = [biquadHP(100, sr), biquadHP(4000, sr), biquadHP(4000, sr)];
    const pw = [new Float64Array(n), new Float64Array(n)];
    for (let i = 0, p0 = 0; i < n; i++, p0 += H) {
      let s0 = 0;
      let s1 = 0;
      for (let p = p0; p < p0 + H; p++) {
        const v = x[p];
        const y0 = step(fl[0], v);
        s0 += y0 * y0;
        const y1 = step(fl[2], step(fl[1], v));
        s1 += y1 * y1;
      }
      pw[0][i] = s0 / H;
      pw[1][i] = s1 / H;
    }
    const { e, R } = levels(pw[0], n);
    const hb = levels(pw[1], n);
    const pres = new Float32Array(n);
    const W = 30;
    for (let i = 0; i < n; i++) {
      let m = -Infinity;
      for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W); j++) if (hb.e[j] > m) m = hb.e[j];
      pres[i] = clamp((m - hb.R + 28) / 10, 0, 1);
    }
    const act = new Float32Array(n);
    for (let i = 0; i < n; i++) act[i] = clamp((e[i] - R + 16) / 8, 0, 1) * pres[i];
    // Singing time: wall time minus silences of 1.2 s or more (interludes, intro, outro).
    const A = new Float64Array(n + 1);
    for (let i = 0, run = 0; i < n; i++) {
      run = act[i] < 0.2 ? run + 1 : 0;
      A[i + 1] = A[i] + 1 / FPS;
      if (run === 120) for (let j = i - 119; j <= i; j++) A[j + 1] = A[i - 119];
      else if (run > 120) A[i + 1] = A[i];
    }
    const onsets = [];
    for (let i = 3; i < n - 3; i++) {
      const d = e[i + 2] - e[i - 2];
      if (d < 3) continue;
      let peak = true;
      for (let j = Math.max(2, i - 5); j <= Math.min(n - 3, i + 5) && peak; j++) if (j !== i && e[j + 2] - e[j - 2] > d) peak = false;
      if (!peak) continue;
      let m = i;
      while (m > Math.max(1, i - 25) && e[m - 1] <= e[m] + 0.5) m--;
      const lo = e[m];
      let hi = -Infinity;
      for (let j = i; j <= Math.min(n - 1, i + 20); j++) hi = Math.max(hi, e[j]);
      const rise = hi - lo;
      if (rise < 5) continue;
      let k = m;
      while (k < i + 2 && e[k] < lo + 0.3 * rise) k++;
      let top = -Infinity;
      for (let j = k; j <= Math.min(n - 1, k + 80); j++) top = Math.max(top, e[j]);
      const floor = top - 15;
      let g = k - 1;
      while (g >= 0 && k - g < 10 * FPS && (e[g] < floor || hb.e[g] < hb.R - 32)) g--;
      const gap = (k - 1 - g) / FPS;
      let pk = 0;
      for (let j = k; j <= Math.min(n - 1, k + 60); j++) if (pres[j] > pk) pk = pres[j];
      let near = -Infinity;
      for (let j = k; j <= Math.min(n - 1, k + 20); j++) near = Math.max(near, e[j]);
      let sus = 0;
      for (let j = k + 5; j <= k + 35; j++) if (j < n && e[j] > near - 12) sus++;
      const lv = clamp((top - R + 12) / 9, 0, 1) * pk * (0.3 + 0.7 * clamp((sus / 31 - 0.2) / 0.5, 0, 1));
      const rs = clamp((rise - 3) / 12, 0, 1);
      const bg = clamp((gap - 0.08) / 0.5, 0, 1);
      const o = { f: k, t: k / FPS, rise, top: top - R, gap, pk, lv, s: lv * (0.4 * rs + 0.6 * bg), L: lv * clamp((gap - 1) / 2, 0, 1) };
      let prev = onsets[onsets.length - 1];
      while (prev && o.f - prev.f < 30 && o.gap * FPS >= o.f - prev.f) {
        onsets.pop();
        prev = onsets[onsets.length - 1];
      }
      if (prev && o.f - prev.f < 8) {
        if (o.s > prev.s) onsets[onsets.length - 1] = o;
      } else onsets.push(o);
    }
    // Interlude starts judged on singing activity, which tolerates accompaniment bleed in the stem:
    // the strongest onset up to 0.3 s past the end of each quiet stretch gets the credit.
    const quietFrom = new Int32Array(n);
    for (let i = 0; i < n; i++) quietFrom[i] = act[i] >= 0.5 ? -1 : i > 0 && quietFrom[i - 1] >= 0 ? quietFrom[i - 1] : i;
    const best = new Map();
    for (const o of onsets) {
      const j = o.f - 31;
      if (j < 0 || quietFrom[j] < 0 || j - quietFrom[j] < FPS) continue;
      const b = best.get(quietFrom[j]);
      if (!b || o.lv > b.o.lv) best.set(quietFrom[j], { o, q: (j - quietFrom[j]) / FPS });
    }
    for (const { o, q } of best.values()) o.L = Math.max(o.L, o.lv * clamp((q - 1) / 2, 0, 1));
    let last = n - 1;
    while (last > 0 && act[last] < 0.5) last--;
    let first = 0;
    while (first < n - 1 && act[first] < 0.5) first++;
    return { n, e, R, hb, pres, act, A, onsets, first: first / FPS, last: last / FPS, duration: x.length / sr };
  }

  // Expected relative duration of each text line, interlude flags and stanza starts.
  function linePrior(lines, synced) {
    const idx = [];
    lines.forEach((l, i) => {
      if (l.text) idx.push(i);
    });
    const d = idx.map((i) => (i + 1 < lines.length ? lines[i + 1].t - lines[i].t : NaN));
    const med = synced ? median(d.filter((v) => v > 0)) : NaN;
    return idx.map((i, k) => {
      const prev = i > 0 ? lines[i - 1] : null;
      let w = chars(lines[i].text) + 1;
      let lo = w;
      let hi = w;
      if (synced && med > 0) {
        w = lo = hi = Number.isFinite(d[k]) && d[k] > 0 ? Math.max(0.25 * med, d[k]) : med;
        // A long LRC line is either followed by an interlude or covers lines this version lacks.
        if (w > 1.6 * med) {
          lo = med;
          w = 1.2 * med;
        }
      }
      const gapBefore = synced && k > 0 ? lines[i].t - lines[idx[k - 1]].t : 0;
      const verse = k === 0 || !!(prev && !prev.text);
      return { i, w, lo, hi, verse, stanza: verse || (synced && med > 0 && gapBefore > 2.2 * med), a: lines[i].a };
    });
  }

  function onsetMap(F) {
    const M = new Float32Array(F.n + 1);
    const sg = 0.1 * FPS;
    for (const o of F.onsets) {
      for (let j = Math.max(0, o.f - 30); j <= Math.min(F.n, o.f + 30); j++) {
        const v = o.s * Math.exp(-((j - o.f) ** 2) / (2 * sg * sg));
        if (v > M[j]) M[j] = v;
      }
    }
    return M;
  }

  function fitTransform(F, lines, lead) {
    const text = lines.filter((l) => l.text);
    const blank = lines.filter((l) => !l.text);
    const M = onsetMap(F);
    const c = text.reduce((s, l) => s + l.t, 0) / text.length;
    const at = (t) => {
      const f = Math.round(t * FPS);
      return f >= 0 && f < F.n ? f : -1;
    };
    const score = (a, b) => {
      let s = 0;
      for (const l of text) {
        const f = at(c + b * (l.t - c) + a + lead);
        s += f < 0 ? -0.5 : M[f];
      }
      for (const l of blank) {
        const f = at(c + b * (l.t - c) + a);
        if (f < 0) continue;
        let q = 0;
        for (let j = f + 20; j < Math.min(F.n, f + 100); j++) q += F.act[j];
        s -= (0.3 * q) / 80;
      }
      return s;
    };
    const span = Math.min(60, Math.max(10, F.duration * 0.3));
    let best = { a: 0, b: 1, s: -Infinity };
    for (let b = 0.9; b <= 1.1001; b += 0.005) {
      for (let a = -span; a <= span; a += 0.02) {
        const s = score(a, b);
        if (s > best.s) best = { a, b, s };
      }
    }
    for (let b = best.b - 0.005; b <= best.b + 0.005; b += 0.0005) {
      for (let a = best.a - 0.1; a <= best.a + 0.1; a += 0.005) {
        const s = score(a, b);
        if (s > best.s) best = { a, b, s };
      }
    }
    return { a: best.a, b: best.b, map: (t) => c + best.b * (t - c) + best.a };
  }

  function model(F, prior) {
    const O = F.onsets.filter((o) => o.top > -20);
    const N = prior.length;
    const A = (t) => F.A[clamp(Math.round(t * FPS), 0, F.n)];
    const Wsum = prior.reduce((s, p) => s + p.w, 0);
    const firstOn = O.find((o) => o.s > 0.3) || O[0];
    const k0 = Math.max(0.05, (A(F.last) - A(firstOn ? firstOn.t : 0)) / Wsum);
    const endA = A(F.last);
    const dur = (span, p, k) => {
      const r = span < k * p.lo ? Math.log((span + 0.2) / (k * p.lo + 0.2)) : span > k * p.hi ? Math.log((span + 0.2) / (k * p.hi + 0.2)) : 0;
      return 3 * r * r;
    };
    const off = (i, o) => {
      const d = Number.isFinite(prior[i].a) ? Math.abs(o.t - prior[i].a) - ANCHOR_TOL : 0;
      return d > 0 ? Math.min(8, 1.5 * d) : 0;
    };
    const node = (i, o) => o.s + (prior[i].verse ? 3 : prior[i].stanza ? 1.5 : 0.7) * o.L - off(i, o);
    const head = (o, k) => (0.6 * Math.max(0, A(o.t) - A(F.first))) / ((k * Wsum) / N);
    const tail = (o, k) => 0.5 * dur(Math.max(0, endA - A(o.t)), prior[N - 1], k);
    return { O, N, A, k0, dur, node, head, tail, prior };
  }

  // Score of a given assignment of line starts under the same model the DP maximises.
  function pathScore(m, os, k) {
    let s = m.node(0, os[0]) - m.head(os[0], k) - m.tail(os[m.N - 1], k);
    for (let i = 1; i < m.N; i++) {
      let skipL = 0;
      for (const o of m.O) if (o.t > os[i - 1].t + 0.05 && o.t < os[i].t - 0.05 && o.L > skipL) skipL = o.L;
      s += m.node(i, os[i]) - m.dur(m.A(os[i].t) - m.A(os[i - 1].t), m.prior[i - 1], k) - 1.5 * skipL;
    }
    return s;
  }

  function retime(m) {
    const { O, N, A, prior } = m;
    const M = O.length;
    if (!M || !N) return null;
    let best = null;
    for (const kf of [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4]) {
      const k = m.k0 * kf;
      const score = new Float64Array(N * M).fill(-Infinity);
      const back = new Int32Array(N * M).fill(-1);
      for (let j = 0; j < M; j++) score[j] = m.node(0, O[j]) - m.head(O[j], k);
      for (let i = 1; i < N; i++) {
        const p = prior[i - 1];
        const hiSpan = 4 * k * p.hi + 1;
        const loSpan = 0.25 * k * p.lo;
        for (let j = 1; j < M; j++) {
          const aj = A(O[j].t);
          let bs = -Infinity;
          let bj = -1;
          let skipL = 0;
          for (let jp = j - 1; jp >= 0; jp--) {
            if (jp < j - 1) skipL = Math.max(skipL, O[jp + 1].L);
            const span = aj - A(O[jp].t);
            if (span > hiSpan) break;
            if (span < loSpan || O[j].t - O[jp].t < 0.3) continue;
            const v = score[(i - 1) * M + jp];
            if (v === -Infinity) continue;
            const sc = v - m.dur(span, p, k) - 1.5 * skipL;
            if (sc > bs) {
              bs = sc;
              bj = jp;
            }
          }
          if (bj >= 0) {
            score[i * M + j] = bs + m.node(i, O[j]);
            back[i * M + j] = bj;
          }
        }
      }
      let bj = -1;
      let bs = -Infinity;
      for (let j = 0; j < M; j++) {
        const v = score[(N - 1) * M + j];
        if (v === -Infinity) continue;
        const sc = v - m.tail(O[j], k);
        if (sc > bs) {
          bs = sc;
          bj = j;
        }
      }
      if (bj < 0 || (best && bs <= best.score)) continue;
      const path = new Array(N);
      for (let i = N - 1, j = bj; i >= 0; i--) {
        path[i] = O[j];
        j = back[i * M + j];
      }
      best = { score: bs, k, path };
    }
    return best;
  }

  function pathConf(m, P, k) {
    let c = 0;
    for (let i = 0; i < m.N; i++) {
      const d = i + 1 < m.N ? m.dur(m.A(P[i + 1].t) - m.A(P[i].t), m.prior[i], k) : 0;
      c += Math.min(1, P[i].s / 0.6) * Math.exp(-d / 0.3);
    }
    return c / m.N;
  }

  // Onset within +-win s of t that the model values most, or null.
  function nearOnset(F, t, win, value) {
    let best = null;
    let bv = -Infinity;
    for (const o of F.onsets) {
      if (o.t < t - win) continue;
      if (o.t > t + win) break;
      const v = value(o) - Math.abs(o.t - t);
      if (v > bv) {
        bv = v;
        best = o;
      }
    }
    return best;
  }

  function singingEnd(F, from, to) {
    for (let f = Math.min(F.n - 1, Math.round(to * FPS)); f > Math.round(from * FPS); f--) if (F.act[f] >= 0.5) return f / FPS;
    return from;
  }

  function withBlanks(F, out, srcBlankAfter, lead) {
    const res = [];
    out.forEach((l, k) => {
      res.push(l);
      const next = k + 1 < out.length ? out[k + 1].t + lead : F.duration;
      const end = singingEnd(F, l.t + lead, next - 0.05);
      if ((srcBlankAfter[k] || next - end >= 4) && next - end >= 0.8) res.push({ t: r2(Math.min(end + 0.3, next - lead - 0.3)), text: '' });
    });
    return res;
  }

  function align(vocals, sampleRate, lyric, opts) {
    opts = opts || {};
    const lead = opts.lead != null ? opts.lead : LEAD;
    const prog = opts.onProgress || (() => {});
    const src = typeof lyric === 'string' ? parse(lyric) : { lines: (lyric && lyric.lines) || [] };
    const lines = clean(src.lines, opts);
    const textLines = lines.filter((l) => l.text);
    if (!textLines.length) throw new Error('歌词为空');
    const synced = textLines.every((l) => Number.isFinite(l.t));
    if (!synced) lines.forEach((l) => (l.t = null));
    prog(0.05, '正在分析人声');
    const F = analyze(vocals, sampleRate);
    prog(0.4, '正在匹配歌词');
    const prior = linePrior(lines, synced);
    const m = model(F, prior);
    const rt = retime(m);
    prog(0.8, '正在匹配歌词');
    if (synced) {
      const fit = fitTransform(F, lines, lead);
      const snapped = textLines.map((l, i) => nearOnset(F, fit.map(l.t) + lead, 0.4, (o) => m.node(i, o)) || { t: fit.map(l.t) + lead, s: 0, L: 0 });
      const k = rt ? rt.k : m.k0;
      if (!rt || pathScore(m, snapped, k) >= rt.score - (0.3 + 0.03 * m.N)) {
        const kept = textLines.every((l) => Math.abs(fit.map(l.t) - l.t) <= 0.15);
        prog(1, '完成');
        return {
          lines: lines.filter((l) => l.text || Number.isFinite(l.t)).map((l) => ({ t: kept ? l.t : r2(Math.max(0, fit.map(l.t))), text: l.text })),
          method: kept ? 'kept' : 'shifted',
          confidence: r2(rt ? pathConf(m, snapped, k) : 0),
          offset: kept ? 0 : r2(fit.map(0)),
          scale: kept ? 1 : Math.round(fit.b * 1000) / 1000,
        };
      }
    }
    if (!rt) throw new Error('没有检测到歌声，无法对齐歌词');
    const blankAfter = prior.map((p, k) => {
      const end = k + 1 < prior.length ? prior[k + 1].i : lines.length;
      for (let i = p.i + 1; i < end; i++) if (!lines[i].text) return true;
      return false;
    });
    const out = prior.map((p, k) => ({ t: r2(Math.max(0, rt.path[k].t - lead)), text: lines[p.i].text }));
    prog(1, '完成');
    return { lines: withBlanks(F, out, blankAfter, lead), method: 'retimed', confidence: r2(pathConf(m, rt.path, rt.k)) };
  }

  const LyricAlign = { parse, clean, analyze, align, LEAD };
  VC.LyricAlign = LyricAlign;
  if (typeof module === 'object' && module.exports) module.exports = LyricAlign;

  const isWorker = typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope;
  if (isWorker && /lyric-align\.js([?#]|$)|^blob:/.test(String(root.location && root.location.href))) {
    root.onmessage = (e) => {
      const { vocals, sampleRate, lyric, opts } = e.data;
      let last = -1;
      try {
        const result = align(vocals, sampleRate, lyric, Object.assign({}, opts, {
          onProgress: (f, text) => {
            if (f - last < 0.01) return;
            last = f;
            root.postMessage({ type: 'progress', f, text });
          },
        }));
        root.postMessage({ type: 'result', result });
      } catch (err) {
        root.postMessage({ type: 'error', message: (err && err.message) || String(err) });
      }
    };
    root.postMessage({ type: 'ready' });
  }

  if (isWorker || typeof document === 'undefined' || !document.currentScript || typeof Worker === 'undefined') return;
  const here = document.currentScript.src;
  let blobUrl = null;
  const abortError = () => new DOMException('已取消', 'AbortError');

  function mono(src) {
    const ch = typeof src.getChannelData === 'function'
      ? Array.from({ length: src.numberOfChannels }, (_, i) => src.getChannelData(i))
      : ArrayBuffer.isView(src) ? [src] : Array.from(src).filter(Boolean);
    if (!ch.length) return null;
    const n = Math.min(...ch.map((c) => c.length));
    const out = new Float32Array(n);
    for (const c of ch) for (let i = 0; i < n; i++) out[i] += c[i];
    if (ch.length > 1) for (let i = 0; i < n; i++) out[i] /= ch.length;
    return out;
  }

  function start(url) {
    return new Promise((resolve, reject) => {
      let w;
      try {
        w = new Worker(url);
      } catch (e) {
        reject(e);
        return;
      }
      w.onmessage = (e) => {
        if (e.data && e.data.type === 'ready') resolve(w);
      };
      w.onerror = (e) => {
        e.preventDefault();
        w.terminate();
        reject(new Error(e.message || '无法启动歌词对齐线程'));
      };
    });
  }

  async function spawn() {
    if (!blobUrl) {
      try {
        return await start(here);
      } catch (e) {
        if (!(root.api && root.api.readFile)) throw e;
      }
      const code = new TextDecoder().decode(await root.api.readFile('app:renderer/js/lyric-align.js'));
      blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    }
    return start(blobUrl);
  }

  // vocals: AudioBuffer, array of channels or one Float32Array. lyric: LRC / plain text, or { lines: [{ t, text, a }] } (a: approximate sung start, optional).
  VC.alignLyrics = async function (vocals, sampleRate, lyric, opts) {
    opts = opts || {};
    const { signal, onProgress } = opts;
    if (signal && signal.aborted) throw abortError();
    const x = vocals && mono(vocals);
    if (!x || !x.length) throw new Error('没有可分析的人声');
    const w = await spawn();
    if (signal && signal.aborted) {
      w.terminate();
      throw abortError();
    }
    return new Promise((resolve, reject) => {
      const finish = (fn, v) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        w.terminate();
        fn(v);
      };
      const onAbort = () => finish(reject, abortError());
      if (signal) signal.addEventListener('abort', onAbort);
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'progress') {
          if (onProgress) onProgress(m.f, m.text);
        } else if (m.type === 'result') finish(resolve, m.result);
        else if (m.type === 'error') finish(reject, new Error(m.message));
      };
      w.onerror = (e) => {
        e.preventDefault();
        finish(reject, new Error(e.message || '歌词对齐线程出错'));
      };
      const lyr = typeof lyric === 'string' ? lyric : { lines: ((lyric && lyric.lines) || []).map((l) => ({ t: l.t == null ? null : +l.t, text: String(l.text || ''), a: l.a == null ? null : +l.a })) };
      w.postMessage({ vocals: x, sampleRate, lyric: lyr, opts: { lead: opts.lead, title: opts.title } }, [x.buffer]);
    });
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);

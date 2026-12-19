'use strict';
// Offline Whisper ASR core (pure JS, works in Worker and Node; Chrome 108+).
// Log-mel spectrogram and timestamp rules mirror OpenAI Whisper (MIT).
(function (root) {
  const VC = root.VC || (root.VC = {});
  const SR = 16000;
  const N_FFT = 400;
  const HOP = 160;
  const N_MELS = 80;
  const CHUNK_SEC = 30;
  const CHUNK_FRAMES = 3000; // 30 s at 100 fps
  const N_BINS = N_FFT / 2 + 1; // 201
  const TS_PREC = 0.02;

  const DEFAULTS = {
    vadRelDb: 24,
    vadAbsDb: -48,
    minSilenceSec: 0.7,
    minSpeechSec: 0.25,
    padSec: 0.25,
    mergeGapSec: 1.8,
    maxInitialTs: 2.0,
    noSpeechHard: 0.88,
    noSpeechSoft: 0.62,
    logprobSoft: -1.0,
    repPenaltyRetry: 1.28,
    maxTokensPerWin: 200,
    compressionLimit: 2.4,
  };

  function resample16k(x, sr) {
    if (sr === SR) return x instanceof Float32Array ? x : Float32Array.from(x);
    const step = sr / SR;
    const r = Math.min(1, SR / sr);
    const fc = 0.92 * r;
    const K = Math.ceil(8 / r);
    const R = 64;
    const tab = new Float32Array(2 * K * R + 2);
    for (let i = 0; i < tab.length; i++) {
      const d = i / R - K;
      const u = d / K;
      const w = Math.abs(u) >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * u);
      tab[i] = fc * (d === 0 ? 1 : Math.sin(Math.PI * fc * d) / (Math.PI * fc * d)) * w;
    }
    const n = Math.max(1, Math.floor(x.length / step));
    const out = new Float32Array(n);
    const len = x.length;
    for (let i = 0; i < n; i++) {
      const t = i * step;
      const j0 = Math.max(0, Math.ceil(t - K));
      const j1 = Math.min(len - 1, Math.floor(t + K));
      let s = 0;
      for (let j = j0; j <= j1; j++) {
        const p = (t - j + K) * R;
        const k = p | 0;
        s += x[j] * (tab[k] + (tab[k + 1] - tab[k]) * (p - k));
      }
      out[i] = s;
    }
    return out;
  }

  // Exact 400-point real-input DFT via 25x16 Cooley-Tukey (n = 16*r + c, k = 25*q + p).
  const HANN = new Float32Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) HANN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / N_FFT));

  const W25_R = new Float32Array(25 * 13);
  const W25_I = new Float32Array(25 * 13);
  for (let r = 0; r < 25; r++) {
    for (let p = 0; p < 13; p++) {
      const a = (-2 * Math.PI * r * p) / 25;
      W25_R[r * 13 + p] = Math.cos(a);
      W25_I[r * 13 + p] = Math.sin(a);
    }
  }
  const TW_R = new Float32Array(25 * 16);
  const TW_I = new Float32Array(25 * 16);
  for (let p = 0; p < 25; p++) {
    for (let c = 0; c < 16; c++) {
      const a = (-2 * Math.PI * c * p) / 400;
      TW_R[p * 16 + c] = Math.cos(a);
      TW_I[p * 16 + c] = Math.sin(a);
    }
  }
  const W16_R = new Float32Array(16 * 16);
  const W16_I = new Float32Array(16 * 16);
  for (let q = 0; q < 16; q++) {
    for (let c = 0; c < 16; c++) {
      const a = (-2 * Math.PI * c * q) / 16;
      W16_R[q * 16 + c] = Math.cos(a);
      W16_I[q * 16 + c] = Math.sin(a);
    }
  }

  function decodeMelSparse(b64) {
    let bytes;
    if (typeof Buffer === 'function' && typeof atob !== 'function') {
      const b = Buffer.from(b64, 'base64');
      bytes = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    } else {
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = dv.getUint32(0, true);
    const rows = Array.from({ length: N_MELS }, () => []);
    for (let i = 0; i < n; i++) {
      const o = 4 + i * 8;
      rows[dv.getUint16(o, true)].push(dv.getUint16(o + 2, true), dv.getFloat32(o + 4, true));
    }
    return rows.map((list) => {
      const m = list.length / 2;
      const idx = new Uint16Array(m);
      const val = new Float32Array(m);
      for (let j = 0; j < m; j++) {
        idx[j] = list[j * 2];
        val[j] = list[j * 2 + 1];
      }
      return { idx, val };
    });
  }

  function decodeVocab(u8, nTextVocab) {
    const tokens = new Array(nTextVocab);
    let o = 0;
    for (let i = 0; i < nTextVocab; i++) {
      const len = u8[o++];
      tokens[i] = u8.subarray(o, o + len);
      o += len;
    }
    return tokens;
  }

  // Computes Whisper log-mel spectrogram [N_MELS, nFrames] (row-major).
  // Matches whisper.audio.log_mel_spectrogram(audio, 80, padding=0) with reflect padding.
  function logMel(audio, melRows, globalMax) {
    const n = audio.length;
    const pad = N_FFT >> 1; // 200
    const nFrames = Math.floor(n / HOP);
    if (nFrames <= 0) return { data: new Float32Array(0), nFrames: 0, maxLog: -10 };
    const out = new Float32Array(N_MELS * nFrames);
    const frame = new Float32Array(N_FFT);
    const trR = new Float32Array(16 * 13);
    const trI = new Float32Array(16 * 13);
    const br = new Float32Array(16);
    const bi = new Float32Array(16);
    const mag = new Float32Array(N_BINS);
    const invLn10 = 1 / Math.LN10;

    const sampleAt = (i) => {
      if (i >= 0 && i < n) return audio[i];
      if (n <= 1) return n === 1 ? audio[0] : 0;
      let j = i;
      while (j < 0 || j >= n) j = j < 0 ? -j : 2 * n - 2 - j;
      return audio[j];
    };

    let maxLog = globalMax != null ? globalMax : -Infinity;
    for (let f = 0; f < nFrames; f++) {
      const base = f * HOP - pad;
      for (let i = 0; i < N_FFT; i++) frame[i] = sampleAt(base + i) * HANN[i];
      for (let c = 0; c < 16; c++) {
        const off = c * 13;
        for (let p = 0; p < 13; p++) {
          let sr = 0;
          let si = 0;
          for (let r = 0; r < 25; r++) {
            const v = frame[r * 16 + c];
            const wi = r * 13 + p;
            sr += v * W25_R[wi];
            si += v * W25_I[wi];
          }
          trR[off + p] = sr;
          trI[off + p] = si;
        }
      }
      for (let p = 0; p < 25; p++) {
        const qMax = p === 0 ? 8 : 7;
        const pm = p <= 12 ? p : 25 - p;
        const conj = p > 12 ? -1 : 1;
        const twOff = p * 16;
        for (let c = 0; c < 16; c++) {
          const xr = trR[c * 13 + pm];
          const xi = trI[c * 13 + pm] * conj;
          const wr = TW_R[twOff + c];
          const wi = TW_I[twOff + c];
          br[c] = xr * wr - xi * wi;
          bi[c] = xr * wi + xi * wr;
        }
        for (let q = 0; q <= qMax; q++) {
          const wOff = q * 16;
          let sr = 0;
          let si = 0;
          for (let c = 0; c < 16; c++) {
            const wr = W16_R[wOff + c];
            const wi = W16_I[wOff + c];
            sr += br[c] * wr - bi[c] * wi;
            si += br[c] * wi + bi[c] * wr;
          }
          mag[q * 25 + p] = sr * sr + si * si;
        }
      }
      for (let m = 0; m < N_MELS; m++) {
        const row = melRows[m];
        let s = 0;
        for (let j = 0; j < row.idx.length; j++) s += row.val[j] * mag[row.idx[j]];
        const lg = Math.log(s < 1e-10 ? 1e-10 : s) * invLn10;
        out[m * nFrames + f] = lg;
        if (lg > maxLog) maxLog = lg;
      }
    }
    const floor = maxLog - 8.0;
    for (let i = 0; i < out.length; i++) {
      const v = out[i] < floor ? floor : out[i];
      out[i] = (v + 4.0) * 0.25;
    }
    return { data: out, nFrames, maxLog };
  }

  // Energy-based vocal activity islands [startSample, endSample] at 16 kHz.
  function detectIslands(audio, opts) {
    const win = 320; // 20 ms
    const n = Math.floor(audio.length / win);
    if (!n) return [];
    const rms = new Float32Array(n);
    const db = new Float32Array(n);
    const active = [];
    for (let i = 0; i < n; i++) {
      let s = 0;
      const o = i * win;
      for (let j = 0; j < win; j++) s += audio[o + j] * audio[o + j];
      const r = Math.sqrt(s / win);
      rms[i] = r;
      const d = r > 1e-9 ? 20 * Math.log10(r) : -180;
      db[i] = d;
      if (d > -65) active.push(d);
    }
    if (!active.length) return [];
    active.sort((a, b) => a - b);
    const p95 = active[Math.min(active.length - 1, Math.floor(0.95 * active.length))];
    const th = Math.max(opts.vadAbsDb, p95 - opts.vadRelDb);
    if (p95 < opts.vadAbsDb + 2) return [];
    const raw = new Uint8Array(n);
    for (let i = 0; i < n; i++) raw[i] = db[i] >= th ? 1 : 0;
    // Close short gaps (< minSilenceSec).
    const maxGap = Math.round(opts.minSilenceSec / 0.02);
    let lastOn = -1;
    for (let i = 0; i < n; i++) {
      if (raw[i]) {
        if (lastOn >= 0 && i - lastOn - 1 <= maxGap) {
          for (let j = lastOn + 1; j < i; j++) raw[j] = 1;
        }
        lastOn = i;
      }
    }
    const minSpeech = Math.round(opts.minSpeechSec / 0.02);
    const padF = Math.round(opts.padSec / 0.02);
    const spans = [];
    for (let i = 0; i < n; ) {
      if (!raw[i]) { i++; continue; }
      let j = i;
      while (j < n && raw[j]) j++;
      if (j - i >= minSpeech) spans.push([Math.max(0, i - padF), Math.min(n, j + padF)]);
      i = j;
    }
    const mergeGap = Math.round(opts.mergeGapSec / 0.02);
    const merged = [];
    for (const sp of spans) {
      const prev = merged[merged.length - 1];
      if (prev && sp[0] - prev[1] <= mergeGap) prev[1] = Math.max(prev[1], sp[1]);
      else merged.push(sp.slice());
    }
    return merged.map(([a, b]) => [a * win, Math.min(audio.length, b * win)]);
  }

  function hasRepetitionLoop(toks) {
    const n = toks.length;
    const maxK = Math.min(24, Math.floor(n / 3));
    for (let k = 1; k <= maxK; k++) {
      const need = k === 1 ? 5 : k === 2 ? 4 : 3;
      if (n < k * need) continue;
      let ok = true;
      for (let r = 1; r < need && ok; r++) {
        for (let j = 0; j < k; j++) {
          if (toks[n - 1 - j] !== toks[n - 1 - r * k - j]) {
            ok = false;
            break;
          }
        }
      }
      if (ok) return k;
    }
    return 0;
  }

  // Approximate zlib compression ratio via greedy LZ77 byte matching (no external dep).
  function compressionRatio(bytes) {
    const n = bytes.length;
    if (n < 24) return 1;
    let out = 0;
    let i = 0;
    while (i < n) {
      let best = 0;
      const lo = Math.max(0, i - 256);
      for (let j = i - 1; j >= lo; j--) {
        if (bytes[j] !== bytes[i]) continue;
        let l = 1;
        while (i + l < n && l < 64 && bytes[j + l] === bytes[i + l]) l++;
        if (l > best) best = l;
      }
      if (best >= 3) {
        out += 2;
        i += best;
      } else {
        out += 1;
        i += 1;
      }
    }
    return n / Math.max(1, out);
  }

  function dedupRepeatedTail(text) {
    const s = text.trim();
    if (s.length < 12) return s;
    const parts = s.split(/\s+/).filter(Boolean);
    if (parts.length >= 6) {
      for (let k = 1; k <= Math.min(6, Math.floor(parts.length / 3)); k++) {
        let reps = 1;
        while (parts.length >= (reps + 1) * k) {
          let same = true;
          for (let j = 0; j < k; j++) {
            if (parts[parts.length - 1 - j] !== parts[parts.length - 1 - reps * k - j]) { same = false; break; }
          }
          if (!same) break;
          reps++;
        }
        if (reps >= 3) {
          const keep = parts.slice(0, parts.length - (reps - 1) * k);
          return keep.join(' ');
        }
      }
    }
    return s;
  }

  function buildSuppressMask(meta) {
    const V = meta.dims.n_vocab;
    const T = meta.tokens;
    const mask = new Uint8Array(V);
    for (const id of meta.suppress || []) if (id >= 0 && id < V) mask[id] = 1;
    for (let id = T.eot + 1; id < T.ts_begin; id++) mask[id] = 1;
    mask[T.eot] = 0;
    return mask;
  }

  function applyFilters(logits, sampled, meta, suppressMask, maxEndIdx, opts, repCounts, repPenalty) {
    const V = meta.dims.n_vocab;
    const T = meta.tokens;
    const tsBegin = T.ts_begin;
    const eot = T.eot;
    for (let i = 0; i < V; i++) if (suppressMask[i]) logits[i] = -Infinity;
    if (sampled.length === 0) {
      for (const id of meta.suppressBlank || []) logits[id] = -Infinity;
    }
    if (repPenalty > 1 && repCounts) {
      for (const id of repCounts) {
        if (id < eot && logits[id] !== -Infinity) {
          logits[id] = logits[id] > 0 ? logits[id] / repPenalty : logits[id] * repPenalty;
        }
      }
    }
    const n = sampled.length;
    const lastWasTs = n >= 1 && sampled[n - 1] >= tsBegin;
    const penultWasTs = n < 2 || sampled[n - 2] >= tsBegin;
    if (lastWasTs) {
      if (penultWasTs) {
        for (let i = tsBegin; i < V; i++) logits[i] = -Infinity;
      } else {
        for (let i = 0; i < eot; i++) logits[i] = -Infinity;
      }
    }
    let lastTs = -1;
    for (let i = n - 1; i >= 0; i--) {
      if (sampled[i] >= tsBegin) { lastTs = sampled[i]; break; }
    }
    if (lastTs >= 0) {
      const minTs = lastWasTs && !penultWasTs ? lastTs : lastTs + 1;
      for (let i = tsBegin; i < minTs && i < V; i++) logits[i] = -Infinity;
    }
    if (n === 0) {
      for (let i = 0; i < tsBegin; i++) logits[i] = -Infinity;
      const lastInit = Math.min(tsBegin + maxEndIdx, tsBegin + Math.round(opts.maxInitialTs / TS_PREC));
      for (let i = lastInit + 1; i < V; i++) logits[i] = -Infinity;
    }
    for (let i = tsBegin + maxEndIdx + 1; i < V; i++) logits[i] = -Infinity;

    // If total timestamp probability exceeds best single non-timestamp token, force a timestamp.
    let maxAll = -Infinity;
    for (let i = 0; i < V; i++) if (logits[i] > maxAll) maxAll = logits[i];
    if (maxAll === -Infinity) return;
    let sumExp = 0;
    let tsSumExp = 0;
    let maxText = -Infinity;
    for (let i = 0; i < tsBegin; i++) {
      const v = logits[i];
      if (v > -Infinity) {
        if (v > maxText) maxText = v;
        sumExp += Math.exp(v - maxAll);
      }
    }
    for (let i = tsBegin; i < V; i++) {
      const v = logits[i];
      if (v > -Infinity) {
        const e = Math.exp(v - maxAll);
        sumExp += e;
        tsSumExp += e;
      }
    }
    if (tsSumExp > 0 && Math.log(tsSumExp) > (maxText - maxAll)) {
      for (let i = 0; i < tsBegin; i++) logits[i] = -Infinity;
    }
  }

  function decodeTokenBytes(ids, vocab, decoder) {
    let total = 0;
    for (let i = 0; i < ids.length; i++) total += vocab[ids[i]].length;
    const buf = new Uint8Array(total);
    let o = 0;
    for (let i = 0; i < ids.length; i++) {
      const b = vocab[ids[i]];
      buf.set(b, o);
      o += b.length;
    }
    return { bytes: buf, text: decoder.decode(buf) };
  }

  function softmaxProb(logits, idx) {
    let mx = -Infinity;
    for (let i = 0; i < logits.length; i++) if (logits[i] > mx) mx = logits[i];
    let s = 0;
    for (let i = 0; i < logits.length; i++) s += Math.exp(logits[i] - mx);
    return Math.exp(logits[idx] - mx) / s;
  }

  function logProbOf(logits, idx) {
    let mx = -Infinity;
    for (let i = 0; i < logits.length; i++) if (logits[i] > mx) mx = logits[i];
    let s = 0;
    for (let i = 0; i < logits.length; i++) if (logits[i] > -Infinity) s += Math.exp(logits[i] - mx);
    return logits[idx] - mx - Math.log(Math.max(1e-30, s));
  }

  function parseSegments(sampled, tsBegin, eot, vocab, decoder, offsetSec, maxSec, toSimp) {
    const segs = [];
    const tsPos = [];
    for (let i = 0; i < sampled.length; i++) if (sampled[i] >= tsBegin) tsPos.push(i);
    if (!tsPos.length) {
      const ids = sampled.filter((t) => t < eot);
      if (ids.length) {
        const raw = toSimp(decodeTokenBytes(ids, vocab, decoder).text).trim();
        const text = dedupRepeatedTail(raw);
        if (text) segs.push({ start: offsetSec, end: offsetSec + maxSec, text });
      }
      return { segs, singleEnding: false, lastClosedFrames: 0, lastTsFrames: 0 };
    }
    let curStart = null;
    let curIds = [];
    let lastClosedFrames = 0;
    for (let i = 0; i < sampled.length; i++) {
      const tk = sampled[i];
      if (tk >= tsBegin) {
        const t = (tk - tsBegin) * TS_PREC;
        if (curStart === null) {
          curStart = t;
          curIds = [];
        } else {
          if (curIds.length) {
            const raw = toSimp(decodeTokenBytes(curIds, vocab, decoder).text).trim();
            const text = dedupRepeatedTail(raw);
            if (text && t > curStart) {
              segs.push({
                start: Math.round((offsetSec + curStart) * 100) / 100,
                end: Math.round((offsetSec + Math.min(maxSec, t)) * 100) / 100,
                text,
              });
            }
          }
          lastClosedFrames = Math.round(t * 100);
          curStart = null;
          curIds = [];
        }
      } else if (tk < eot) {
        curIds.push(tk);
      }
    }
    const lastTsFrames = (tsPos.length ? (sampled[tsPos[tsPos.length - 1]] - tsBegin) * 2 : 0);
    const singleEnding = curStart !== null && curIds.length > 0;
    if (singleEnding && curStart < maxSec - 0.1) {
      const raw = toSimp(decodeTokenBytes(curIds, vocab, decoder).text).trim();
      const text = dedupRepeatedTail(raw);
      if (text) {
        segs.push({
          start: Math.round((offsetSec + curStart) * 100) / 100,
          end: Math.round((offsetSec + maxSec) * 100) / 100,
          text,
        });
      }
    }
    return { segs, singleEnding, lastClosedFrames, lastTsFrames };
  }

  // runner: { encode(mel3000) -> cross, decodeStep(tokensArray, kv, cross) -> { logits, kv }, release(kvOrCross) }
  async function recognizeCore(vocals, sampleRate, meta, vocabBytes, runner, opts) {
    opts = Object.assign({}, DEFAULTS, opts || {});
    const onProgress = opts.onProgress;
    const t0 = Date.now();
    const toSimp = (VC.LyricMatch && VC.LyricMatch.toSimp) ? VC.LyricMatch.toSimp : (s) => s;
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const T = meta.tokens;
    const vocab = decodeVocab(vocabBytes, T.n_text_vocab);
    const melRows = decodeMelSparse(meta.mel80SparseB64);
    const suppressMask = buildSuppressMask(meta);
    const prefix1 = [T.sot_prev].concat(meta.prompt || [], [T.sot]);
    const prefix2 = [T.zh, T.transcribe];

    if (onProgress) onProgress(0.05, '正在准备音频');
    const audio = resample16k(vocals, sampleRate);
    if (!audio.length) { if (onProgress) onProgress(1, '识别完成'); return { segments: [], model: meta.model, seconds: 0 }; }

    // Compute whole-song log-mel so global max - 8 dB clamping keeps silent spans quiet.
    const full = logMel(audio, melRows, null);
    const totalFrames = full.nFrames;
    const islands = detectIslands(audio, opts);
    if (!islands.length) { if (onProgress) onProgress(1, '识别完成'); return { segments: [], model: meta.model, seconds: Math.round((Date.now() - t0) / 100) / 10 }; }

    // Convert islands to frame ranges [fStart, fEnd].
    const frameIslands = islands.map(([a, b]) => [
      Math.max(0, Math.floor(a / HOP)),
      Math.min(totalFrames, Math.ceil(b / HOP)),
    ]).filter(([a, b]) => b - a >= 25);
    const totalWork = frameIslands.reduce((s, [a, b]) => s + (b - a), 0) || 1;
    let doneWork = 0;
    const padVal = (Math.max(-10, full.maxLog - 8.0) + 4.0) * 0.25;
    const chunk = new Float32Array(N_MELS * CHUNK_FRAMES);

    async function decodeWindow(cross, winFrames, repPenalty) {
      const maxEndIdx = Math.min(1500, Math.ceil(winFrames / 2));
      const maxTok = Math.min(opts.maxTokensPerWin, meta.dims.n_text_ctx - prefix1.length - prefix2.length - 1);
      const r1 = await runner.decodeStep(prefix1, null, cross);
      const noSpeechProb = softmaxProb(r1.logits, T.no_speech);
      const r2 = await runner.decodeStep(prefix2, r1.kv, cross);
      if (runner.release) runner.release(r1.kv);
      let kv = r2.kv;
      let logits = new Float32Array(r2.logits);
      const sampled = [];
      const textToks = [];
      let sumLp = 0;
      let looped = false;
      const work = new Float32Array(logits.length);
      for (let step = 0; step < maxTok; step++) {
        work.set(logits);
        const recent = repPenalty > 1 ? textToks.slice(-20) : null;
        applyFilters(work, sampled, meta, suppressMask, maxEndIdx, opts, recent, repPenalty);
        let best = 0;
        let bestV = -Infinity;
        for (let i = 0; i < work.length; i++) {
          if (work[i] > bestV) { bestV = work[i]; best = i; }
        }
        if (bestV === -Infinity || best === T.eot) break;
        sumLp += logProbOf(work, best);
        sampled.push(best);
        if (best < T.eot) {
          textToks.push(best);
          const k = hasRepetitionLoop(textToks);
          if (k > 0) {
            looped = true;
            // Remove the repeated tail cycles from sampled.
            let drop = k * 2;
            while (sampled.length && drop > 0) {
              if (sampled.pop() < T.eot) drop--;
            }
            break;
          }
        }
        if (step + 1 >= maxTok) break;
        const rn = await runner.decodeStep([best], kv, cross);
        if (runner.release) runner.release(kv);
        kv = rn.kv;
        logits = rn.logits;
      }
      if (runner.release) runner.release(kv);
      const textInfo = decodeTokenBytes(sampled.filter((t) => t < T.eot), vocab, decoder);
      const cr = compressionRatio(textInfo.bytes);
      const avgLp = sampled.length ? sumLp / sampled.length : -10;
      return { sampled, noSpeechProb, avgLp, cr, looped: looped || cr > opts.compressionLimit };
    }

    const segments = [];
    let winCount = 0;
    for (const [f0, f1] of frameIslands) {
      let seek = f0;
      while (seek < f1) {
        const winFrames = Math.min(CHUNK_FRAMES, f1 - seek);
        if (winFrames < 25) break;
        winCount++;
        if (onProgress) onProgress(0.08 + 0.9 * Math.min(1, doneWork / totalWork), `正在识别歌词（第 ${winCount} 段）`);
        chunk.fill(padVal);
        for (let m = 0; m < N_MELS; m++) {
          chunk.set(full.data.subarray(m * totalFrames + seek, m * totalFrames + seek + winFrames), m * CHUNK_FRAMES);
        }
        const cross = await runner.encode(chunk);
        let res = await decodeWindow(cross, winFrames, 1.0);
        if (res.looped && opts.repPenaltyRetry > 1) {
          const retry = await decodeWindow(cross, winFrames, opts.repPenaltyRetry);
          if (!retry.looped || retry.cr < res.cr) res = retry;
        }
        if (runner.release) runner.release(cross);
        const skip = res.noSpeechProb > opts.noSpeechHard || (res.noSpeechProb > opts.noSpeechSoft && res.avgLp < opts.logprobSoft);
        let advance = winFrames;
        if (!skip && res.cr <= opts.compressionLimit + 0.4) {
          const parsed = parseSegments(res.sampled, T.ts_begin, T.eot, vocab, decoder, seek / 100, winFrames / 100, toSimp);
          for (const sg of parsed.segs) segments.push(sg);
          if (seek + winFrames < f1) {
            if (parsed.singleEnding && parsed.lastTsFrames >= 200) advance = parsed.lastTsFrames;
            else if (parsed.lastClosedFrames >= 400 && parsed.lastClosedFrames < winFrames) advance = parsed.lastClosedFrames;
          }
        }
        advance = Math.max(200, advance);
        doneWork += Math.min(advance, f1 - seek);
        seek += advance;
      }
    }

    // Drop consecutive 3+ identical short hallucinated segments.
    const clean = [];
    let runTxt = '';
    let runLen = 0;
    for (const sg of segments) {
      const key = sg.text.replace(/\s+/g, '');
      if (!key) continue;
      if (key === runTxt && key.length <= 16) {
        runLen++;
        if (runLen >= 3) continue;
      } else {
        runTxt = key;
        runLen = 1;
      }
      clean.push(sg);
    }
    if (onProgress) onProgress(1, '识别完成');
    return { segments: clean, model: meta.model, seconds: Math.round((Date.now() - t0) / 100) / 10 };
  }

  const ASR = {
    SR,
    N_FFT,
    HOP,
    N_MELS,
    CHUNK_FRAMES,
    DEFAULTS,
    resample16k,
    decodeMelSparse,
    decodeVocab,
    logMel,
    detectIslands,
    compressionRatio,
    recognizeCore,
  };
  VC.ASR = ASR;
  if (typeof module === 'object' && module.exports) module.exports = { ASR };
})(typeof globalThis !== 'undefined' ? globalThis : self);

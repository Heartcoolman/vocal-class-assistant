'use strict';
/* global harness, VC */
(async () => {
  const A = await harness.args();
  const report = { electron: A.electron, chrome: A.chrome, arch: A.arch, test: A.test, results: {} };
  const R = report.results;
  const D = A.data;
  const status = (s) => {
    document.getElementById('status').textContent = s;
    console.log(s);
  };
  const load = (src) => new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = res;
    s.onerror = () => rej(new Error(`cannot load ${src}`));
    document.head.appendChild(s);
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const gc = async () => {
    for (let i = 0; i < 3; i++) {
      if (window.gc) window.gc();
      await sleep(150);
    }
  };
  const db = (x) => Math.round(1000 * 10 * Math.log10(x)) / 1000;
  const r1 = (x) => Math.round(x * 10) / 10;
  const MB = (kb) => Math.round(kb / 1024);

  // ---------- audio helpers ----------
  function parseWav(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let p = 12;
    let fmt = null;
    while (p + 8 <= u8.length) {
      const id = String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
      const sz = dv.getUint32(p + 4, true);
      if (id === 'fmt ') fmt = { tag: dv.getUint16(p + 8, true), ch: dv.getUint16(p + 10, true), sr: dv.getUint32(p + 12, true), bits: dv.getUint16(p + 22, true) };
      if (id === 'data') {
        const bps = fmt.bits / 8;
        const n = Math.floor(sz / bps / fmt.ch);
        const ch = Array.from({ length: fmt.ch }, () => new Float32Array(n));
        for (let i = 0, o = p + 8; i < n; i++) {
          for (let c = 0; c < fmt.ch; c++, o += bps) ch[c][i] = fmt.tag === 3 ? dv.getFloat32(o, true) : dv.getInt16(o, true) / 32768;
        }
        return { sr: fmt.sr, ch };
      }
      p += 8 + sz + (sz & 1);
    }
    throw new Error('bad wav');
  }
  const readWav = async (p) => parseWav(await window.api.readFile(p));
  const decode = async (p, sr) => {
    const u8 = await window.api.readFile(p);
    const buf = await new OfflineAudioContext(2, 1, sr).decodeAudioData(VC.bytesToArrayBuffer(u8));
    return { sr: buf.sampleRate, ch: Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c).slice()) };
  };
  const add = (a, b) => a.map((x, c) => {
    const y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) y[i] = x[i] + b[c][i];
    return y;
  });
  const energy = (chs, a, b) => {
    let s = 0;
    for (const x of chs) for (let i = a || 0, e = b || x.length; i < e; i++) s += x[i] * x[i];
    return s;
  };
  const errEnergy = (ref, est, off) => {
    let s = 0;
    ref.forEach((x, c) => {
      const y = est[c];
      for (let i = 0; i < x.length; i++) {
        const d = x[i] - y[i + (off || 0)];
        s += d * d;
      }
    });
    return s;
  };
  const sdr = (ref, est) => db(energy(ref) / errEnergy(ref, est));
  // Energy of the part of `est` that is a frame-wise (46 ms) scaled copy of `ref`.
  const projected = (est, ref) => {
    let e = 0;
    ref.forEach((x, c) => {
      const y = est[c];
      for (let f = 0; f + 2048 <= x.length; f += 2048) {
        let sxy = 0;
        let sxx = 0;
        for (let i = f; i < f + 2048; i++) {
          sxy += x[i] * y[i];
          sxx += x[i] * x[i];
        }
        if (sxx > 0) e += (sxy * sxy) / sxx;
      }
    });
    return e;
  };
  const median = (a) => {
    const s = a.slice().sort((p, q) => p - q);
    return s.length ? s[Math.floor(s.length / 2)] : NaN;
  };
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

  // ---------- page monitors ----------
  const mon = { on: false, last: 0, maxGap: 0, over50: 0, frames: 0, heapPeak: 0 };
  const raf = (t) => {
    if (mon.on) {
      if (mon.last) {
        const d = t - mon.last;
        mon.maxGap = Math.max(mon.maxGap, d);
        if (d > 50) mon.over50++;
        mon.frames++;
      }
      mon.last = t;
    }
    requestAnimationFrame(raf);
  };
  requestAnimationFrame(raf);
  setInterval(() => {
    if (mon.on && performance.memory) mon.heapPeak = Math.max(mon.heapPeak, performance.memory.usedJSHeapSize);
  }, 50);
  const monStart = () => Object.assign(mon, { on: true, last: 0, maxGap: 0, over50: 0, frames: 0, heapPeak: performance.memory ? performance.memory.usedJSHeapSize : 0 });

  async function timedSeparate(chs, sr, extra) {
    const prog = [];
    const t0 = performance.now();
    const res = await VC.separate(chs, sr, Object.assign({
      onProgress: (f, s) => {
        prog.push([performance.now() - t0, f, s]);
        document.getElementById('bar').style.width = `${f * 100}%`;
      },
    }, extra));
    const ms = performance.now() - t0;
    let gap = 0;
    for (let i = 1; i < prog.length; i++) gap = Math.max(gap, prog[i][0] - prog[i - 1][0]);
    let mono = true;
    for (let i = 1; i < prog.length; i++) if (prog[i][1] < prog[i - 1][1]) mono = false;
    return { res, ms, prog, maxProgressGapMs: Math.round(gap), progressMonotonic: mono, stages: [...new Set(prog.map((p) => p[2]))] };
  }

  const tile = async (sec, sr48) => {
    const sr = sr48 ? 48000 : 44100;
    const n = sec * sr;
    const out = [new Float32Array(n), new Float32Array(n)];
    for (let k = 0, p = 0; p < n; k++) {
      const tag = String(k % 50).padStart(2, '0');
      const sfx = sr48 ? '.48k.wav' : '.wav';
      const v = await readWav(`${D}/musdb7-test/${tag}.vocals${sfx}`);
      const a = await readWav(`${D}/musdb7-test/${tag}.acc${sfx}`);
      const m = Math.min(v.ch[0].length, n - p);
      for (let c = 0; c < 2; c++) for (let i = 0; i < m; i++) out[c][p + i] = v.ch[c][i] + a.ch[c][i];
      p += m;
    }
    return out;
  };

  // ---------- tests ----------
  async function testMusdb(sr48) {
    const rows = [];
    for (let k = 0; k < 50; k++) {
      const tag = String(k).padStart(2, '0');
      const sfx = sr48 ? '.48k.wav' : '.wav';
      const v = (await readWav(`${D}/musdb7-test/${tag}.vocals${sfx}`)).ch;
      const a = (await readWav(`${D}/musdb7-test/${tag}.acc${sfx}`)).ch;
      const mix = add(v, a);
      status(`musdb ${sr48 ? 48 : 44} ${tag}`);
      const { res, ms } = await timedSeparate(mix, sr48 ? 48000 : 44100);
      const ev = energy(v);
      const ea = energy(a);
      const n = v[0].length;
      rows.push({
        tag,
        vocalDb: db(ev / (2 * n)),
        inputSnrDb: db(ev / ea),
        sdrVocals: sdr(v, res.vocals),
        sdrAcc: sdr(a, res.accompaniment),
        vocalInAccDb: db(projected(res.accompaniment, v) / ev),
        vocalInAccFloorDb: db(projected(a, v) / ev),
        accInVocalsDb: db(projected(res.vocals, a) / ea),
        lengthOk: res.vocals[0].length === n && res.accompaniment[1].length === n,
        sumErr: Math.max(...[0, 1].map((c) => {
          let e = 0;
          for (let i = 0; i < n; i++) e = Math.max(e, Math.abs(res.vocals[c][i] + res.accompaniment[c][i] - mix[c][i]));
          return e;
        })),
        ms: Math.round(ms),
      });
    }
    const used = rows.filter((r) => r.vocalDb > -32);
    const pick = (key) => used.map((r) => r[key]);
    return {
      sampleRate: sr48 ? 48000 : 44100,
      tracks: rows.length,
      tracksWithVocals: used.length,
      median: { sdrVocals: median(pick('sdrVocals')), sdrAcc: median(pick('sdrAcc')), inputSnrDb: median(pick('inputSnrDb')), vocalInAccDb: median(pick('vocalInAccDb')), vocalInAccFloorDb: median(pick('vocalInAccFloorDb')), accInVocalsDb: median(pick('accInVocalsDb')) },
      mean: { sdrVocals: r1(mean(pick('sdrVocals')) * 100) / 100, sdrAcc: r1(mean(pick('sdrAcc')) * 100) / 100 },
      allLengthsOk: rows.every((r) => r.lengthOk),
      maxSumErr: Math.max(...rows.map((r) => r.sumErr)),
      rows,
    };
  }

  async function testDiff() {
    const out = {};
    const demoMix = await decode('builtin:demo/早安小太阳-示范.wav', 44100);
    const demoAcc = await decode('builtin:demo/早安小太阳-伴奏.wav', 44100);
    const run = async (name, mix, acc, truth) => {
      status(`diff ${name}`);
      const t0 = performance.now();
      const r = await VC.extractByDifference(mix.ch, acc.ch, 44100);
      const row = { lagSamples: r.lagSamples, gains: r.gains.map((g) => Math.round(g * 10000) / 10000), quality: Math.round(r.quality * 100000) / 100000, usable: r.usable, ms: Math.round(performance.now() - t0), lengthOk: r.vocals[0].length === mix.ch[0].length };
      if (truth) row.vocalSdr = sdr(truth, r.vocals);
      out[name] = row;
      return r;
    };
    out.demoNote = 'reference for the demo variants = vocals from the same-render pair (lag 0, least-squares gain)';
    const demoTruth = (await run('demo-same-render', demoMix, demoAcc, null)).vocals;
    await run('demo-acc-delay1234-x0.8-mp3-192k', demoMix, await decode(`${D}/diff/demo-acc-d1234-x0.8.mp3`, 44100), demoTruth);
    await run('demo-acc-delay1234-x0.8-wav', demoMix, await decode(`${D}/diff/demo-acc-d1234-x0.8.wav`, 44100), demoTruth);
    await run('demo-acc-early1234-wav', demoMix, await decode(`${D}/diff/demo-acc-early1234.wav`, 44100), demoTruth);
    await run('mismatch-demo-vs-other-song', demoMix, await decode(`${A.root}/示例素材/小雨沙沙.mp3`, 44100), null);
    const mv = (await readWav(`${D}/diff/musdb6-vocals.wav`)).ch;
    const mm = (await readWav(`${D}/diff/musdb6-mix.wav`)).ch;
    await run('musdb-real-vocal-acc-delay777-x1.3-mp3-128k', { ch: mm }, await decode(`${D}/diff/musdb6-acc-d777-x1.3-128k.mp3`, 44100), mv);
    await run('mismatch-musdb-wrong-acc', { ch: mm }, await readWav(`${D}/diff/musdb6-wrong-acc.wav`), mv);
    await run('musdb-acc-speed-drift-200ppm', { ch: mm }, await readWav(`${D}/scan/musdb6-acc-drift200ppm.wav`), mv);
    status('diff: model on the same musdb mix');
    const sep = await VC.separate(mm, 44100);
    out['musdb-real-vocal-model-separate-for-comparison'] = { vocalSdr: sdr(mv, sep.vocals) };
    return out;
  }

  async function testDiffScan() {
    const rows = [];
    for (let k = 0; k < 50; k++) {
      const tag = String(k).padStart(2, '0');
      const v = (await readWav(`${D}/musdb7-test/${tag}.vocals.wav`)).ch;
      const a = (await readWav(`${D}/musdb7-test/${tag}.acc.wav`)).ch;
      const vocalDb = db(energy(v) / (2 * v[0].length));
      if (vocalDb < -32) continue;
      status(`diffscan ${tag}`);
      const mix = add(v, a);
      const ok = await VC.extractByDifference(mix, (await decode(`${D}/scan/${tag}.acc-d321-x0.7-128k.mp3`, 44100)).ch, 44100);
      const wrongTag = String((k + 7) % 50).padStart(2, '0');
      const bad = await VC.extractByDifference(mix, (await decode(`${D}/scan/${wrongTag}.acc-d321-x0.7-128k.mp3`, 44100)).ch, 44100);
      const loudMix = add(v.map((x) => x.map((z) => 3 * z)), a);
      const loud = await VC.extractByDifference(loudMix, (await decode(`${D}/scan/${tag}.acc-d321-x0.7-128k.mp3`, 44100)).ch, 44100);
      rows.push({ tag, inputSnrDb: db(energy(v) / energy(a)), quality: ok.quality, usable: ok.usable, lag: ok.lagSamples, vocalSdr: sdr(v, ok.vocals), loudVocalsQuality: loud.quality, loudUsable: loud.usable, wrongQuality: bad.quality, wrongUsable: bad.usable });
    }
    const q = rows.map((r) => r.quality);
    const w = rows.map((r) => r.wrongQuality);
    return {
      pairs: rows.length,
      matched: { minQuality: Math.min(...q), medianQuality: median(q), lagsCorrect: rows.filter((r) => r.lag === 321).length, usable: rows.filter((r) => r.usable).length, medianVocalSdr: median(rows.map((r) => r.vocalSdr)), minVocalSdr: Math.min(...rows.map((r) => r.vocalSdr)) },
      matchedVocalsPlus9_5dB: { minQuality: Math.min(...rows.map((r) => r.loudVocalsQuality)), usable: rows.filter((r) => r.loudUsable).length },
      mismatched: { maxQuality: Math.max(...w), usable: rows.filter((r) => r.wrongUsable).length },
      rows,
    };
  }

  async function testSpeed(sec, sr48) {
    const sr = sr48 ? 48000 : 44100;
    status(`building ${sec}s input`);
    const x = await tile(sec, sr48);
    await gc();
    const fpBefore = await harness.footprint();
    const before = await harness.mem(true);
    const heapBefore = performance.memory.usedJSHeapSize;
    monStart();
    const wall0 = Date.now();
    const t = await timedSeparate(x, sr);
    mon.on = false;
    const after = await harness.mem(false);
    const series = await harness.cpu(wall0);
    const fpAfter = await harness.footprint();
    const memSeries = [];
    for (let i = 0; i < series.length; i += Math.max(1, Math.floor(series.length / 30))) memSeries.push([series[i][0] - wall0, MB(series[i][2])]);
    const res = t.res;
    let sumErr = 0;
    for (let c = 0; c < 2; c++) for (let i = 0; i < x[0].length; i++) sumErr = Math.max(sumErr, Math.abs(res.vocals[c][i] + res.accompaniment[c][i] - x[c][i]));
    return {
      seconds: sec,
      sampleRate: sr,
      ms: Math.round(t.ms),
      rtf: Math.round((t.ms / 1000 / sec) * 10000) / 10000,
      footprintBeforeMB: fpBefore && fpBefore.nowMB,
      footprintPeakBeforeMB: fpBefore && fpBefore.peakMB,
      footprintAfterMB: fpAfter && fpAfter.nowMB,
      footprintPeakMB: fpAfter && fpAfter.peakMB,
      rendererRssBeforeMB: MB(before.lastKB),
      rendererRssPeakMB: MB(after.peakKB),
      rendererRssPeakDeltaMB: MB(after.peakKB - before.lastKB),
      inputAndOutputArraysMB: Math.round((x[0].length * 4 * 6) / 1048576),
      jsHeapBeforeMB: Math.round(heapBefore / 1048576),
      jsHeapPeakMB: Math.round(mon.heapPeak / 1048576),
      rafFrames: mon.frames,
      rafMaxGapMs: Math.round(mon.maxGap * 10) / 10,
      rafFramesOver50ms: mon.over50,
      maxProgressGapMs: t.maxProgressGapMs,
      progressMonotonic: t.progressMonotonic,
      stages: t.stages,
      lengthOk: res.vocals[0].length === x[0].length && res.accompaniment[0].length === x[0].length,
      maxSumErr: sumErr,
      memSeriesMsMB: memSeries,
    };
  }

  async function testCancel() {
    const x = await tile(180, false);
    await gc();
    const before = await harness.mem(true);
    const ctrl = new AbortController();
    let abortAt = 0;
    let fAtAbort = 0;
    const t0 = performance.now();
    const p = VC.separate(x, 44100, {
      signal: ctrl.signal,
      onProgress: (f) => {
        if (!abortAt && f >= 0.5) {
          abortAt = performance.now();
          fAtAbort = f;
          ctrl.abort();
        }
      },
    });
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    const rejectMs = performance.now() - abortAt;
    const wall = Date.now() - (performance.now() - abortAt);
    await sleep(2000);
    const cpu = await harness.cpu(wall - 1000);
    const busyBefore = cpu.filter((c) => c[0] < wall).map((c) => c[1]);
    const after = cpu.filter((c) => c[0] >= wall);
    const idleAt = after.find((c, i) => after.slice(i).every((d) => d[1] < 30));
    await gc();
    const memAfter = await harness.mem(false);
    let preAborted = null;
    const c2 = new AbortController();
    c2.abort();
    try {
      await VC.separate(x, 44100, { signal: c2.signal });
    } catch (e) {
      preAborted = e.name;
    }
    return {
      abortedAtFraction: Math.round(fAtAbort * 1000) / 1000,
      abortedAfterMs: Math.round(abortAt - t0),
      errorName: err && err.name,
      promiseRejectedAfterAbortMs: Math.round(rejectMs * 10) / 10,
      rendererCpuBeforeAbortPct: Math.round(median(busyBefore)),
      rendererCpuSamplesAfterAbort: after.slice(0, 12).map((c) => [c[0] - wall, Math.round(c[1])]),
      cpuBelow30PctAfterMs: idleAt ? idleAt[0] - wall : null,
      rssBeforeMB: MB(before.lastKB),
      rssPeakMB: MB(memAfter.peakKB),
      rssTwoSecondsAfterAbortMB: MB(memAfter.lastKB),
      alreadyAbortedSignal: preAborted,
    };
  }

  async function testBoundary() {
    const x = (await readWav(`${D}/diff/musdb6-mix.wav`)).ch;
    const P = 7497;
    const n = x[0].length;
    const shifted = x.map((c) => {
      const y = new Float32Array(n + P);
      y.set(c, P);
      return y;
    });
    status('boundary A');
    const a = await VC.separate(x, 44100);
    status('boundary B');
    const b = await VC.separate(shifted, 44100);
    const W = 4410;
    const H = 1024;
    const S = 384;
    const centers = [];
    for (let k = 1; (k * S + 64) * H - 3072 < n; k++) centers.push((k * S + 64) * H - 3072);
    const near = [];
    const far = [];
    for (let f = 0; f + W <= n; f += W) {
      let e = 0;
      let d = 0;
      for (let c = 0; c < 2; c++) {
        for (let i = f; i < f + W; i++) {
          e += a.vocals[c][i] * a.vocals[c][i];
          const z = a.vocals[c][i] - b.vocals[c][i + P];
          d += z * z;
        }
      }
      if (e < 1e-6) continue;
      const r = db(d / e);
      (centers.some((m) => Math.abs(f + W / 2 - m) < 1.5 * 44100) ? near : far).push(r);
    }
    let jump = 0;
    let jumpAt = -1;
    const hp = [];
    for (let i = 2; i < n; i++) {
      const v = Math.abs(a.vocals[0][i] - 2 * a.vocals[0][i - 1] + a.vocals[0][i - 2]);
      hp.push(v);
      if (v > jump) {
        jump = v;
        jumpAt = i;
      }
    }
    const nearestCenter = centers.reduce((best, m) => Math.min(best, Math.abs(m - jumpAt)), Infinity);
    return {
      shiftSamples: P,
      segmentOverlapCentersSec: centers.map((m) => r1(m / 44100)),
      diffDbNearBoundaries: { median: median(near), max: Math.max(...near), windows: near.length },
      diffDbElsewhere: { median: median(far), max: Math.max(...far), windows: far.length },
      vocalsMaxSecondDifference: jump,
      vocalsMaxSecondDifferenceAtSec: r1(jumpAt / 44100),
      thatPointDistanceToNearestOverlapCenterSec: r1(nearestCenter / 44100),
    };
  }

  async function testShapes() {
    const out = {};
    const mk = (n, chs, sr) => Array.from({ length: chs }, (_, c) => {
      const y = new Float32Array(n);
      for (let i = 0; i < n; i++) y[i] = 0.3 * Math.sin((2 * Math.PI * 440 * (c + 1) * i) / sr) + 0.05 * (Math.random() - 0.5);
      return y;
    });
    for (const [name, n, chs, sr] of [['stereo-0.5s-44k', 22050, 2, 44100], ['mono-3s-22k', 66150, 1, 22050], ['stereo-3s-48k', 144000, 2, 48000], ['mono-1sample-44k', 1, 1, 44100]]) {
      status(`shape ${name}`);
      const x = mk(n, chs, sr);
      const r = await VC.separate(x, sr);
      let e = 0;
      for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) e = Math.max(e, Math.abs(r.vocals[c][i] + r.accompaniment[c][i] - x[Math.min(c, chs - 1)][i]));
      out[name] = { outChannels: [r.vocals.length, r.accompaniment.length], lengthOk: r.vocals.every((v) => v.length === n) && r.accompaniment.every((v) => v.length === n), sampleRate: r.sampleRate, maxSumErr: e, finite: r.vocals.every((v) => v.every(Number.isFinite)) };
    }
    return out;
  }

  try {
    await load(`${A.appUrl}/renderer/js/util.js`);
    await load(`${A.appUrl}/renderer/js/separate.js`);
    const tests = A.test.split(',');
    for (const t of tests) {
      const t0 = performance.now();
      if (t === 'musdb') R.musdb44k = await testMusdb(false);
      else if (t === 'musdb48') R.musdb48k = await testMusdb(true);
      else if (t === 'diff') R.diff = await testDiff();
      else if (t === 'diffscan') R.diffscan = await testDiffScan();
      else if (t === 'speed180') R.speed180 = await testSpeed(180, false);
      else if (t === 'speed180-48k') R.speed180_48k = await testSpeed(180, true);
      else if (t === 'mem240') R.mem240 = await testSpeed(240, false);
      else if (t === 'mem300-48k') R.mem300_48k = await testSpeed(300, true);
      else if (t === 'cancel') R.cancel = await testCancel();
      else if (t === 'boundary') R.boundary = await testBoundary();
      else if (t === 'shapes') R.shapes = await testShapes();
      else throw new Error(`unknown test ${t}`);
      report[`${t}Sec`] = Math.round((performance.now() - t0) / 100) / 10;
    }
  } catch (e) {
    report.error = String((e && e.stack) || e);
  }
  await harness.done(report);
})();

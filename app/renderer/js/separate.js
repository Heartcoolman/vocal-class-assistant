'use strict';
window.VC = window.VC || {};

(function (VC) {
  const here = document.currentScript.src;
  const WORKER_URL = new URL('workers/separate-worker.js', here).href;
  const ORT_URL = new URL('../vendor/onnxruntime-web/ort.wasm-core.min.js', here).href;
  const SIMD = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 30, 1, 28, 0, 65, 0, 253, 15, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 253, 186, 1, 26, 11]));
  const FILES = [
    `app:renderer/vendor/onnxruntime-web/${SIMD ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm'}`,
    'builtin:models/spleeter-2stems/vocals.fp16.onnx',
    'builtin:models/spleeter-2stems/accompaniment.fp16.onnx',
  ];
  // quality = 1 - (5th percentile of residual / accompaniment energy over frame x octave-band cells).
  // Measured: shared accompaniment (MP3, delay, gain, loud vocals) >= 0.94, unrelated accompaniment = 0.
  const MIN_QUALITY = 0.5;

  const abortError = () => new DOMException('已取消', 'AbortError');
  const own = (u8) => (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.slice().buffer);

  function run(task, transfer, sources, onOut, signal, onProgress) {
    return new Promise((resolve, reject) => {
      const w = new Worker(WORKER_URL);
      let timer = null;
      const finish = (fn, v) => {
        clearInterval(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        w.terminate();
        fn(v);
      };
      const onAbort = () => finish(reject, abortError());
      if (signal) signal.addEventListener('abort', onAbort);
      const p = { f: 0, next: 0, stage: '', at: performance.now(), dt: 1500, shown: 0 };
      const show = (f, stage) => {
        if (f < p.shown) return;
        p.shown = f;
        onProgress(f, stage);
      };
      if (onProgress) {
        timer = setInterval(() => {
          const age = performance.now() - p.at;
          if (age > 900 && p.stage) show(p.f + (p.next - p.f) * Math.min(0.9, age / p.dt), p.stage);
        }, 500);
      }
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'read') {
          const data = sources[m.src].map((c) => c.slice(m.start, m.end));
          w.postMessage({ type: 'data', id: m.id, data }, data.map((d) => d.buffer));
        } else if (m.type === 'out') {
          onOut(m.start, m.data);
        } else if (m.type === 'progress') {
          const now = performance.now();
          if (p.stage) p.dt = 0.7 * p.dt + 0.3 * (now - p.at);
          Object.assign(p, { f: m.f, next: m.next, stage: m.stage, at: now });
          if (onProgress) show(m.f, m.stage);
        } else if (m.type === 'done') {
          finish(resolve, m);
        } else if (m.type === 'error') {
          finish(reject, new Error(m.message));
        }
      };
      w.onerror = (e) => {
        e.preventDefault();
        finish(reject, new Error(e.message || '人声分离进程出错'));
      };
      w.postMessage(task, transfer);
    });
  }

  VC.separate = async (channels, sampleRate, opts) => {
    const { onProgress, signal } = opts || {};
    if (signal && signal.aborted) throw abortError();
    if (onProgress) onProgress(0, '正在载入模型');
    const [wasm, voc, acc] = (await Promise.all(FILES.map((f) => window.api.readFile(f)))).map(own);
    if (signal && signal.aborted) throw abortError();
    const L = channels[0].length;
    const vocals = [new Float32Array(L), new Float32Array(L)];
    const accompaniment = [new Float32Array(L), new Float32Array(L)];
    const task = { type: 'separate', ortUrl: ORT_URL, simd: SIMD, wasm, vocals: voc, accompaniment: acc, sampleRate, length: L };
    await run(task, [wasm, voc, acc], { a: channels }, (start, data) => {
      for (let c = 0; c < 2; c++) {
        const v = data[c];
        const x = channels[Math.min(c, channels.length - 1)];
        const a = accompaniment[c];
        vocals[c].set(v, start);
        for (let i = 0; i < v.length; i++) a[start + i] = x[start + i] - v[i];
      }
    }, signal, onProgress);
    if (onProgress) onProgress(1, '正在合成音轨');
    return { vocals, accompaniment, sampleRate };
  };

  // lagSamples: the accompaniment track is late by this many samples (vocals[n] = mix[n] - gain * acc[n + lagSamples]).
  VC.extractByDifference = async (mixChannels, accChannels, sampleRate) => {
    const L = mixChannels[0].length;
    const vocals = mixChannels.map(() => new Float32Array(L));
    const task = { type: 'difference', sampleRate, lenA: L, lenB: accChannels[0].length, chA: mixChannels.length };
    const r = await run(task, [], { a: mixChannels, b: accChannels }, (start, data) => {
      data.forEach((d, c) => vocals[c].set(d, start));
    });
    const quality = Math.max(0, Math.min(1, 1 - r.residual));
    return { vocals, lagSamples: r.lagSamples, gains: r.gains, quality, usable: quality >= MIN_QUALITY };
  };
})(window.VC);

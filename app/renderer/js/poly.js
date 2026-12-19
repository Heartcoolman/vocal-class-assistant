'use strict';
window.VC = window.VC || {};

(function (VC) {
  const here = document.currentScript.src;
  const WORKER_URL = new URL('workers/poly-worker.js', here).href;
  const ORT_URL = new URL('../vendor/onnxruntime-web/ort.wasm-core.min.js', here).href;
  const SIMD = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 30, 1, 28, 0, 65, 0, 253, 15, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 253, 186, 1, 26, 11]));
  const FILES = [`app:renderer/vendor/onnxruntime-web/${SIMD ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm'}`, 'builtin:models/basic-pitch/nmp.onnx'];
  let blob = null;

  const abortError = () => new DOMException('已取消', 'AbortError');
  const own = (u8) => (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.slice().buffer);

  function mono(src) {
    if (!src) return null;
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

  async function makeBlob() {
    if (blob) return blob;
    const dec = new TextDecoder();
    const [core, poly, worker, ortJs] = await Promise.all(
      [
        'app:renderer/js/transcribe-core.js',
        'app:renderer/js/poly-core.js',
        'app:renderer/js/workers/poly-worker.js',
        'app:renderer/vendor/onnxruntime-web/ort.wasm-core.min.js',
      ].map((p) => window.api.readFile(p))
    );
    const js = (parts) => URL.createObjectURL(new Blob(parts, { type: 'text/javascript' }));
    blob = { worker: js([dec.decode(core), '\n', dec.decode(poly), '\n', dec.decode(worker)]), ort: js([dec.decode(ortJs)]) };
    return blob;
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
        reject(new Error(e.message || '无法启动识别线程'));
      };
    });
  }

  async function spawn() {
    if (!blob) {
      try {
        return { w: await start(WORKER_URL), ortUrl: ORT_URL };
      } catch (e) {
        if (!(window.api && window.api.readFile)) throw e;
      }
    }
    const b = await makeBlob();
    return { w: await start(b.worker), ortUrl: b.ort };
  }

  // input: { vocals, sampleRate, mixChannels?, partTracks?: [{ part, pcm, sampleRate }], lines?, nParts?: 'auto'|1|2|3 }
  VC.transcribeParts = async function (input, opts) {
    input = input || {};
    opts = opts || {};
    const { signal, onProgress } = opts;
    if (signal && signal.aborted) throw abortError();
    const tracks = (Array.isArray(input.partTracks) ? input.partTracks : [])
      .map((t, i) => ({ part: t.part == null ? i : +t.part, pcm: mono(t.pcm), sampleRate: +t.sampleRate || +input.sampleRate }))
      .filter((t) => t.pcm && t.pcm.length);
    const vocals = tracks.length ? null : mono(input.vocals);
    if (!tracks.length && !(vocals && vocals.length)) throw new Error('没有可识别的音频');
    const mix = mono(input.mixChannels);
    const lines = Array.isArray(input.lines) ? input.lines.map((l) => ({ t: +l.t, text: String(l.text || '') })) : null;
    const nParts = [1, 2, 3].indexOf(input.nParts) >= 0 ? input.nParts : 'auto';
    const needModel = !tracks.length && nParts !== 1;
    if (onProgress) onProgress(0, '正在载入模型');
    const [sp, files] = await Promise.all([spawn(), needModel ? Promise.all(FILES.map((f) => window.api.readFile(f))) : null]);
    const w = sp.w;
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
        } else if (m.type === 'result') finish(resolve, m.score);
        else if (m.type === 'error') finish(reject, new Error(m.message));
      };
      w.onerror = (e) => {
        e.preventDefault();
        finish(reject, new Error(e.message || '识别线程出错'));
      };
      const msg = { input: { vocals, sampleRate: +input.sampleRate, mix, lines, nParts, partTracks: tracks.length ? tracks : null } };
      const transfer = [];
      if (vocals) transfer.push(vocals.buffer);
      if (mix) transfer.push(mix.buffer);
      for (const t of tracks) transfer.push(t.pcm.buffer);
      if (files) {
        Object.assign(msg, { model: own(files[1]), wasm: own(files[0]), ortUrl: sp.ortUrl, simd: SIMD });
        transfer.push(msg.model, msg.wasm);
      }
      w.postMessage(msg, transfer);
    });
  };
})(window.VC);

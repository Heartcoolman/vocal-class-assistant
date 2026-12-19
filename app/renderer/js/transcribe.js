'use strict';
window.VC = window.VC || {};

(function (VC) {
  const here = document.currentScript.src;
  const WORKER_URL = new URL('workers/transcribe-worker.js', here).href;
  let blobUrl = null;

  const abortError = () => new DOMException('已取消', 'AbortError');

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

  async function makeBlobUrl() {
    if (blobUrl) return blobUrl;
    const dec = new TextDecoder();
    const [core, worker] = await Promise.all(
      ['app:renderer/js/transcribe-core.js', 'app:renderer/js/workers/transcribe-worker.js'].map((p) => window.api.readFile(p))
    );
    blobUrl = URL.createObjectURL(new Blob([dec.decode(core), '\n', dec.decode(worker)], { type: 'text/javascript' }));
    return blobUrl;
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
    if (!blobUrl) {
      try {
        return await start(WORKER_URL);
      } catch (e) {
        if (!(window.api && window.api.readFile)) throw e;
      }
    }
    return start(await makeBlobUrl());
  }

  VC.transcribe = async function (melodyChannels, sampleRate, opts) {
    opts = opts || {};
    const { signal, onProgress } = opts;
    if (signal && signal.aborted) throw abortError();
    const melody = mono(melodyChannels);
    if (!melody || !melody.length) throw new Error('没有可识别的音频');
    const mix = mono(opts.mixChannels);
    const lines = Array.isArray(opts.lines) ? opts.lines.map((l) => ({ t: +l.t, text: String(l.text || '') })) : null;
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
        } else if (m.type === 'result') finish(resolve, m.score);
        else if (m.type === 'error') finish(reject, new Error(m.message));
      };
      w.onerror = (e) => {
        e.preventDefault();
        finish(reject, new Error(e.message || '识别线程出错'));
      };
      const transfer = [melody.buffer];
      if (mix) transfer.push(mix.buffer);
      w.postMessage({ melody, sampleRate, mix, lines }, transfer);
    });
  };
})(window.VC);

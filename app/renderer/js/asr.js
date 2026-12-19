'use strict';
window.VC = window.VC || {};

(function (VC) {
  const here = document.currentScript.src;
  const WORKER_URL = new URL('workers/asr-worker.js', here).href;
  const ORT_URL = new URL('../vendor/onnxruntime-web/ort.wasm-core.min.js', here).href;
  const SIMD = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 30, 1, 28, 0, 65, 0, 253, 15, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 253, 186, 1, 26, 11]));
  const MODEL_DIR = 'builtin:models/whisper-base';
  const WASM_PATH = `app:renderer/vendor/onnxruntime-web/${SIMD ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm'}`;
  const ASSETS = {
    encoder: `${MODEL_DIR}/encoder.int8.onnx`,
    decoder: `${MODEL_DIR}/decoder.int8.onnx`,
  };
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
    const [matchJs, coreJs, workerJs, ortJs] = await Promise.all(
      [
        'app:renderer/js/lyric-match.js',
        'app:renderer/js/asr-core.js',
        'app:renderer/js/workers/asr-worker.js',
        'app:renderer/vendor/onnxruntime-web/ort.wasm-core.min.js',
      ].map((p) => window.api.readFile(p))
    );
    const js = (parts) => URL.createObjectURL(new Blob(parts, { type: 'text/javascript' }));
    blob = {
      worker: js([dec.decode(matchJs), '\n', dec.decode(coreJs), '\n', dec.decode(workerJs)]),
      ort: js([dec.decode(ortJs)]),
    };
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
        reject(new Error(e.message || '无法启动歌词识别线程'));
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

  // vocals: Float32Array (mono), channel array, or AudioBuffer.
  // Returns { segments: [{ start, end, text }], model, seconds }.
  VC.recognizeLyrics = async function (vocals, sampleRate, opts) {
    opts = opts || {};
    const { signal, onProgress } = opts;
    if (signal && signal.aborted) throw abortError();
    const pcm = mono(vocals);
    if (!(pcm && pcm.length)) throw new Error('没有可识别的人声音频');
    if (onProgress) onProgress(0, '正在载入识别引擎');
    const [sp, wasm, meta, vocab] = await Promise.all([
      spawn(),
      window.api.readFile(WASM_PATH),
      window.api.readFile(`${MODEL_DIR}/meta.json`),
      window.api.readFile(`${MODEL_DIR}/vocab.bin`),
    ]);
    const w = sp.w;
    if (signal && signal.aborted) {
      w.terminate();
      throw abortError();
    }
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, v) => {
        if (done) return;
        done = true;
        if (signal) signal.removeEventListener('abort', onAbort);
        w.terminate();
        fn(v);
      };
      const onAbort = () => finish(reject, abortError());
      if (signal) signal.addEventListener('abort', onAbort);
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'read') {
          const p = ASSETS[m.key];
          if (!p) {
            w.postMessage({ type: 'asset', id: m.id, error: `未知模型文件：${m.key}` });
            return;
          }
          window.api.readFile(p).then((u8) => {
            if (done) return;
            const buf = own(u8);
            w.postMessage({ type: 'asset', id: m.id, buf }, [buf]);
          }, (err) => {
            if (!done) w.postMessage({ type: 'asset', id: m.id, error: (err && err.message) || String(err) });
          });
        } else if (m.type === 'progress') {
          if (onProgress) onProgress(m.f, m.text);
        } else if (m.type === 'result') {
          finish(resolve, m.result);
        } else if (m.type === 'error') {
          finish(reject, new Error(m.message));
        }
      };
      w.onerror = (e) => {
        e.preventDefault();
        finish(reject, new Error(e.message || '歌词识别线程出错'));
      };
      const wb = own(wasm);
      const mb = own(meta);
      const vb = own(vocab);
      w.postMessage(
        { type: 'run', vocals: pcm, sampleRate: +sampleRate || 44100, ortUrl: sp.ortUrl, simd: SIMD, wasm: wb, meta: mb, vocab: vb },
        [pcm.buffer, wb, mb, vb]
      );
    });
  };
})(window.VC);

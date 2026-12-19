'use strict';
if (!(self.VC && self.VC.ASR)) importScripts('../lyric-match.js', '../asr-core.js');

const pending = new Map();
let reqId = 0;

function readAsset(key) {
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    self.postMessage({ type: 'read', id, key });
  });
}

function disposeMap(obj) {
  if (!obj) return;
  for (const k of Object.keys(obj)) {
    const t = obj[k];
    if (t && typeof t.dispose === 'function') {
      try { t.dispose(); } catch (e) {}
    }
  }
}

async function runTask(m) {
  const send = (f, text) => self.postMessage({ type: 'progress', f, text });
  send(0, '正在载入识别引擎');
  importScripts(m.ortUrl);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.simd = m.simd;
  const wasmUrl = URL.createObjectURL(new Blob([m.wasm], { type: 'application/wasm' }));
  ort.env.wasm.wasmPaths = { [m.simd ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm']: wasmUrl };
  m.wasm = null;
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(m.meta)));
  const vocab = new Uint8Array(m.vocab);
  m.meta = null;
  m.vocab = null;
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false };

  // Load encoder and decoder sequentially so peak memory stays low on 32-bit Windows.
  send(0.02, '正在载入音频编码模型');
  let encBuf = await readAsset('encoder');
  const enc = await ort.InferenceSession.create(new Uint8Array(encBuf), opts);
  encBuf = null;
  send(0.04, '正在载入歌词解码模型');
  let decBuf = await readAsset('decoder');
  const dec = await ort.InferenceSession.create(new Uint8Array(decBuf), opts);
  decBuf = null;
  URL.revokeObjectURL(wasmUrl);

  const L = meta.dims.n_text_layer;
  const H = meta.dims.n_text_head;
  const D = meta.dims.n_text_state / H;
  const emptyKV = () => {
    const kv = {};
    for (let l = 0; l < L; l++) {
      kv[`self_k${l}`] = new ort.Tensor('float32', new Float32Array(0), [H, 0, D]);
      kv[`self_v${l}`] = new ort.Tensor('float32', new Float32Array(0), [H, 0, D]);
    }
    return kv;
  };
  const runner = {
    encode: async (mel3000) => {
      const t = new ort.Tensor('float32', mel3000, [1, 80, 3000]);
      try {
        return await enc.run({ mel: t });
      } finally {
        if (typeof t.dispose === 'function') t.dispose();
      }
    },
    decodeStep: async (tokens, kv, cross) => {
      const ownEmpty = !kv;
      const past = kv || emptyKV();
      const tt = new ort.Tensor('int64', BigInt64Array.from(tokens, (v) => BigInt(v)), [1, tokens.length]);
      const feeds = Object.assign({ tokens: tt }, past, cross);
      let out;
      try {
        out = await dec.run(feeds);
      } finally {
        if (typeof tt.dispose === 'function') tt.dispose();
        if (ownEmpty) disposeMap(past);
      }
      const logits = new Float32Array(out.logits.data);
      if (typeof out.logits.dispose === 'function') out.logits.dispose();
      const next = {};
      for (let l = 0; l < L; l++) {
        next[`self_k${l}`] = out[`new_k${l}`];
        next[`self_v${l}`] = out[`new_v${l}`];
      }
      return { logits, kv: next };
    },
    release: disposeMap,
  };

  let lastF = -1;
  let lastText = '';
  try {
    return await self.VC.ASR.recognizeCore(m.vocals, m.sampleRate, meta, vocab, runner, {
      onProgress: (f, text) => {
        if (f - lastF < 0.01 && text === lastText) return;
        lastF = f;
        lastText = text;
        send(f, text);
      },
    });
  } finally {
    if (typeof enc.release === 'function') await enc.release();
    if (typeof dec.release === 'function') await dec.release();
  }
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'asset') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error));
    else p.resolve(m.buf);
    return;
  }
  if (m.type === 'run') {
    runTask(m)
      .then((result) => self.postMessage({ type: 'result', result }))
      .catch((err) => self.postMessage({ type: 'error', message: (err && err.message) || String(err) }));
  }
};

self.postMessage({ type: 'ready' });

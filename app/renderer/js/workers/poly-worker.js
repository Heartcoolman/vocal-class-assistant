'use strict';
if (!(self.VC && self.VC.PC)) importScripts('../transcribe-core.js', '../poly-core.js');

let model = null;
let session = null;

async function run(input, batch) {
  if (!session) {
    importScripts(model.ortUrl);
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.simd = model.simd;
    const url = URL.createObjectURL(new Blob([model.wasm], { type: 'application/wasm' }));
    ort.env.wasm.wasmPaths = { [model.simd ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm']: url };
    const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false };
    session = await ort.InferenceSession.create(new Uint8Array(model.model), opts);
    URL.revokeObjectURL(url);
    model = null;
  }
  const r = await session.run({ 'serving_default_input_2:0': new ort.Tensor('float32', input, [batch, 43844, 1]) });
  return { note: r['StatefulPartitionedCall:1'].data, onset: r['StatefulPartitionedCall:2'].data };
}

self.onmessage = async (e) => {
  const m = e.data;
  model = m.model ? m : null;
  let lastF = -1;
  let lastText = '';
  try {
    const score = await self.VC.PC.transcribePartsCore(m.input, {
      run,
      onProgress: (f, text) => {
        if (f - lastF < 0.01 && text === lastText) return;
        lastF = f;
        lastText = text;
        self.postMessage({ type: 'progress', f, text });
      },
    });
    self.postMessage({ type: 'result', score });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
  }
};

self.postMessage({ type: 'ready' });

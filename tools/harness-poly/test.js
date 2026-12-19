'use strict';
(async () => {
  const A = await window.harness.args();
  const report = { electron: A.electron, chrome: A.chrome, results: [], errors: [] };
  const status = (t) => (document.getElementById('status').textContent = t);
  const dec = new TextDecoder();
  const SIMD = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 30, 1, 28, 0, 65, 0, 253, 15, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 253, 186, 1, 26, 11]));
  report.simd = SIMD;
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const decode = async (file) => {
    const u8 = await window.api.readFile(file.startsWith("/") ? file : `${A.data}/${file}`);
    const buf = await ctx.decodeAudioData(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
    const out = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const x = buf.getChannelData(c);
      for (let i = 0; i < out.length; i++) out[i] += x[i] / buf.numberOfChannels;
    }
    return out;
  };
  const inputOf = async (name) => {
    const [key, cond] = name.split('/');
    if (key === 'single') {
      const t = JSON.parse(dec.decode(await window.api.readFile(`${A.mono}/${cond}-truth.json`)));
      const d = (f) => decode(`${A.mono}/${f}`);
      return { t, inp: { vocals: await d(t.files.bleed6), sampleRate: 44100, mixChannels: [await d(t.files.acc)], lines: t.lines, nParts: 'auto' } };
    }
    const t = JSON.parse(dec.decode(await window.api.readFile(`${A.data}/${key}-truth.json`)));
    const lines = t.lines;
    if (cond === 'tracks') return { t, inp: { partTracks: await Promise.all(t.files.parts.map(async (f, k) => ({ part: k, pcm: await decode(f), sampleRate: 44100 }))), mixChannels: [await decode(t.files.acc)], lines } };
    const file = { voices: t.files.voices, bleed12: t.files.bleed, bleed6: t.files.bleed6 }[cond];
    return { t, inp: { vocals: await decode(file), sampleRate: 44100, mixChannels: [await decode(t.files.acc)], lines, nParts: 'auto' } };
  };
  const brief = (sc) => ({
    parts: 1 + (sc.parts ? sc.parts.length : 0),
    notes: [sc.notes].concat((sc.parts || []).map((p) => p.notes)).map((ns) => ns.filter((x) => x.m != null).length),
    bpm: sc.bpm,
    keyPc: sc.keyPc,
    time: sc.time.join('/'),
    confidence: sc.confidence,
  });

  let session = null;
  const run = async (input, b) => {
    if (!session) {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.simd = SIMD;
      const name = SIMD ? 'ort-wasm-simd.wasm' : 'ort-wasm.wasm';
      const wasm = await window.api.readFile(`app:renderer/vendor/onnxruntime-web/${name}`);
      ort.env.wasm.wasmPaths = { [name]: URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' })) };
      const model = await window.api.readFile('builtin:models/basic-pitch/nmp.onnx');
      session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false });
    }
    const r = await session.run({ 'serving_default_input_2:0': new ort.Tensor('float32', input, [b, 43844, 1]) });
    return { note: r['StatefulPartitionedCall:1'].data, onset: r['StatefulPartitionedCall:2'].data };
  };

  try {
    status('file worker');
    const direct = await new Promise((resolve) => {
      let w;
      try {
        w = new Worker(new URL('../../app/renderer/js/workers/poly-worker.js', location.href));
      } catch (e) {
        resolve(`throws: ${e.message}`);
        return;
      }
      const timer = setTimeout(() => resolve('no ready within 5 s'), 5000);
      w.onmessage = (e) => {
        clearTimeout(timer);
        w.terminate();
        resolve(e.data && e.data.type === 'ready' ? 'ready' : 'unexpected');
      };
      w.onerror = (e) => {
        e.preventDefault();
        clearTimeout(timer);
        resolve(`error: ${e.message}`);
      };
    });
    report.fileWorker = direct;

    for (const name of A.cases.split(',')) {
      for (const mode of ['worker', 'renderer']) {
        status(`${name} ${mode}`);
        const { inp } = await inputOf(name);
        const dur = (inp.vocals || inp.partTracks[0].pcm).length / 44100;
        const prog = [];
        const t0 = performance.now();
        let sc;
        if (mode === 'worker') sc = await VC.transcribeParts(inp, { onProgress: (f, text) => prog.push(f) });
        else {
          const core = { vocals: inp.vocals, sampleRate: 44100, mix: inp.mixChannels[0], lines: inp.lines, nParts: inp.nParts, partTracks: inp.partTracks };
          sc = await VC.PC.transcribePartsCore(core, { run, onProgress: (f) => prog.push(f) });
        }
        const ms = performance.now() - t0;
        const mono = prog.every((f, i) => !i || f >= prog[i - 1] - 1e-9);
        const same = mode === 'renderer' ? JSON.stringify(sc) === JSON.stringify(Object.assign({}, report.results[report.results.length - 1].score, { report: sc.report })) : null;
        report.results.push({ name, mode, sameAsWorker: same, ms: Math.round(ms), durationSec: +dur.toFixed(2), secPerMin: +(ms / 1000 / (dur / 60)).toFixed(2), progressMonotonic: mono, progressEnd: prog[prog.length - 1], ...brief(sc), score: sc });
      }
    }

    status('blob fallback');
    const RealWorker = window.Worker;
    window.Worker = function (url, o) {
      if (!String(url).startsWith('blob:')) throw new DOMException('file worker blocked by harness', 'SecurityError');
      return new RealWorker(url, o);
    };
    {
      const name = A.cases.split(',')[0];
      const { inp } = await inputOf(name);
      const t0 = performance.now();
      const sc = await VC.transcribeParts(inp, {});
      const ref = report.results.find((x) => x.name === name && x.mode === 'worker').score;
      report.blobFallback = { name, ms: Math.round(performance.now() - t0), sameAsFileWorker: JSON.stringify(Object.assign({}, sc, { report: null })) === JSON.stringify(Object.assign({}, ref, { report: null })) };
    }

    status('abort');
    const { inp } = await inputOf(A.cases.split(',')[0]);
    const ac = new AbortController();
    const t0 = performance.now();
    setTimeout(() => ac.abort(), 300);
    let res;
    try {
      await VC.transcribeParts(inp, { signal: ac.signal });
      res = 'finished without abort';
    } catch (e) {
      res = `${e.name}: ${e.message}`;
    }
    report.abort = { result: res, ms: Math.round(performance.now() - t0) };
    const pre = new AbortController();
    pre.abort();
    try {
      await VC.transcribeParts(inp, { signal: pre.signal });
      report.preAborted = 'finished';
    } catch (e) {
      report.preAborted = `${e.name}: ${e.message}`;
    }
  } catch (e) {
    report.errors.push(String((e && e.stack) || e));
  }
  status('done');
  await window.harness.done(report);
})();

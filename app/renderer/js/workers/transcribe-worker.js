'use strict';
if (!(self.VC && self.VC.transcribeCore)) importScripts('../transcribe-core.js');

self.onmessage = (e) => {
  const { melody, sampleRate, mix, lines } = e.data;
  let lastF = -1;
  let lastText = '';
  try {
    const score = self.VC.transcribeCore(melody, sampleRate, {
      mix,
      lines,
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

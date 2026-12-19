'use strict';
(function (VC) {
  // Salamander Grand Piano samples (every minor third, A0..C8), pitch-shifted by at most one semitone.
  const NAMES = { 0: 'C', 3: 'Ds', 6: 'Fs', 9: 'A' };
  const SAMPLE_MIDIS = [];
  for (let m = 21; m <= 108; m++) if (NAMES[m % 12] !== undefined) SAMPLE_MIDIS.push(m);

  const nearest = (midi) => SAMPLE_MIDIS.reduce((best, m) => (Math.abs(m - midi) < Math.abs(best - midi) ? m : best), SAMPLE_MIDIS[0]);
  const fileFor = (m) => `builtin:piano/${NAMES[m % 12]}${Math.floor(m / 12) - 1}.ogg`;

  // Decoded samples are shared by every Piano (AudioBuffers outlive the context that decoded them).
  const BUFFERS = {};
  const LOADING = {};

  class Piano {
    // opts.ctx / opts.out: play into an existing context (the song player's), instead of a private one.
    constructor(opts) {
      this.ctx = (opts && opts.ctx) || null;
      this.out = (opts && opts.out) || null;
      this.buffers = BUFFERS;
      this.loading = LOADING;
      this.voices = new Set();
    }

    ensureCtx() {
      if (!this.ctx) {
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
        this.out = this.ctx.createGain();
        this.out.gain.value = 0.85;
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -10;
        comp.ratio.value = 4;
        this.out.connect(comp);
        comp.connect(this.ctx.destination);
      }
      return this.ctx;
    }

    async resume() {
      const ctx = this.ensureCtx();
      if (ctx.state !== 'running') await ctx.resume();
    }

    suspend() {
      if (this.ctx && this.ctx.state === 'running' && this.voices.size === 0) this.ctx.suspend();
    }

    load(midis) {
      const ctx = this.ensureCtx();
      const need = {};
      midis.forEach((m) => {
        need[nearest(m)] = true;
      });
      return Promise.all(Object.keys(need).map((k) => {
        const m = Number(k);
        if (this.buffers[m]) return null;
        if (!this.loading[m]) {
          this.loading[m] = window.api.readFile(fileFor(m))
            .then((u8) => ctx.decodeAudioData(VC.bytesToArrayBuffer(u8)))
            .then((buf) => {
              this.buffers[m] = buf;
            });
        }
        return this.loading[m];
      }));
    }

    play(midi, when, dur, vel) {
      const ctx = this.ctx;
      const s = nearest(midi);
      const buf = this.buffers[s];
      if (!ctx || !buf) return null;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.pow(2, (midi - s) / 12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(vel, when);
      g.gain.setValueAtTime(vel, when + dur);
      g.gain.setTargetAtTime(0, when + dur, 0.07);
      src.connect(g);
      g.connect(this.out);
      src.start(when);
      src.stop(when + dur + 0.6);
      const voice = { src, g, when };
      this.voices.add(voice);
      src.onended = () => {
        this.voices.delete(voice);
        try {
          g.disconnect();
        } catch (e) { /* ignore */ }
      };
      return voice;
    }

    release(v, at) {
      const p = v.g.gain;
      if (at <= v.when) {
        try {
          v.g.disconnect();
          v.src.stop();
        } catch (e) { /* ignore */ }
        return;
      }
      p.cancelScheduledValues(at);
      p.setTargetAtTime(0, at, 0.025);
      try {
        v.src.stop(at + 0.2);
      } catch (e) { /* ignore */ }
    }

    stopAll() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      this.voices.forEach((v) => {
        const p = v.g.gain;
        if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(now);
        else p.cancelScheduledValues(now);
        p.setTargetAtTime(0, now, 0.02);
        try {
          v.src.stop(now + 0.15);
        } catch (e) { /* not started */ }
      });
    }

    get sounding() {
      return this.voices.size;
    }
  }

  VC.Piano = Piano;
})(window.VC);

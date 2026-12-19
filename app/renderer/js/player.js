'use strict';
(function (VC) {
  // Song player: one Signalsmith Stretch node per track, all driven by the same schedule.
  // Position is tracked as a chain of segments mapping audio-context output time -> source time,
  // mirroring what the stretch nodes are told, so lyrics/progress follow the source clock.
  // Nodes keep one (unconnected) input: with numberOfInputs 0 the Signalsmith 1.3.2 worklet throws
  // in its inactive branch and stops processing for good.
  const NODE_OPTIONS = { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] };

  class SongPlayer {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.analyser = null;
      this.nodes = [];
      this.gains = [];
      this.duration = 0;
      this.rate = 1;
      this.semitones = 0;
      this.track = 0;
      this.playing = false;
      this.segs = [{ t: 0, x: 0, rate: 1, active: false }];
      this.lead = 0.15;
      this.token = 0;
      this.playTok = 0;
      this.preset = 'default';
      this.suspendTimer = null;
      this.onEnded = null;
      this.onAutoStop = null;
      this.virtualTracks = 0;
      this.version = 0;
      this.changes = [];
    }

    get loaded() {
      return !!this.ctx && this.nodes.length > 0;
    }

    async close() {
      this.token++;
      this.playTok++;
      this.playing = false;
      clearTimeout(this.suspendTimer);
      const ctx = this.ctx;
      this.ctx = null;
      this.nodes = [];
      this.gains = [];
      this.duration = 0;
      this.segs = [{ t: 0, x: 0, rate: 1, active: false }];
      if (ctx) {
        try {
          await ctx.close();
        } catch (e) { /* already closed */ }
      }
    }

    // encoded: ArrayBuffer[] (one per track). Throws {trackIndex} on decode failure.
    async load(encoded) {
      await this.close();
      const token = this.token;
      const ctx = new AudioContext({ latencyHint: 'playback' });
      this.ctx = ctx;
      const stale = () => token !== this.token;
      const master = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      master.connect(analyser);
      analyser.connect(ctx.destination);

      const decoded = [];
      for (let i = 0; i < encoded.length; i++) {
        try {
          decoded.push(await ctx.decodeAudioData(encoded[i]));
        } catch (e) {
          if (stale()) return false;
          const err = new Error('decode failed');
          err.trackIndex = i;
          throw err;
        }
        if (stale()) return false;
      }

      const nodes = [];
      const gains = [];
      let lead = 0.1;
      try {
        for (let i = 0; i < decoded.length; i++) {
          const node = await SignalsmithStretch(ctx, NODE_OPTIONS);
          if (stale()) return false;
          if (this.preset !== 'default') await node.configure({ preset: this.preset });
          const ab = decoded[i];
          const chans = [];
          for (let c = 0; c < ab.numberOfChannels; c++) chans.push(ab.getChannelData(c).slice());
          await node.addBuffers(chans, chans.map((a) => a.buffer));
          lead = Math.max(lead, (await node.latency()) + 0.04);
          const g = ctx.createGain();
          g.gain.value = 0;
          node.connect(g);
          g.connect(master);
          nodes.push(node);
          gains.push(g);
        }
      } catch (e) {
        if (stale()) return false;
        throw e;
      }
      if (stale()) return false;

      this.master = master;
      this.analyser = analyser;
      this.nodes = nodes;
      this.gains = gains;
      this.lead = lead;
      this.duration = Math.max.apply(null, decoded.map((b) => b.duration));
      this.track = Math.min(this.track, nodes.length - 1 + this.virtualTracks);
      gains.forEach((g, k) => {
        g.gain.value = k === this.track ? 1 : 0;
      });
      this.segs = [{ t: 0, x: 0, rate: this.rate, active: false }];
      nodes.forEach((n) => n.schedule({ output: ctx.currentTime, input: 0, rate: this.rate, semitones: this.semitones, active: false }));
      this._suspendLater(300);
      return true;
    }

    _posAt(T) {
      let s = this.segs[0];
      for (let i = 1; i < this.segs.length; i++) {
        if (this.segs[i].t <= T) s = this.segs[i];
        else break;
      }
      const x = s.active ? s.x + Math.max(0, T - s.t) * s.rate : s.x;
      return VC.clamp(x, 0, this.duration);
    }

    // x: source position at the change; null continues the current schedule; a function adjusts that.
    _schedule(x, active) {
      const ctx = this.ctx;
      const now = ctx.currentTime;
      const t = now + this.lead;
      if (typeof x !== 'number') x = x ? x(this._posAt(t)) : this._posAt(t);
      // The stretch nodes drop every queued change whose start is not yet reached; mirror that.
      while (this.segs.length > 1 && this.segs[this.segs.length - 1].t >= now) this.segs.pop();
      const seg = { t, x, rate: this.rate, active };
      this.segs.push(seg);
      const heard = VC.heardTime(ctx);
      while (this.segs.length > 2 && this.segs[1].t <= heard) this.segs.shift();
      const change = { output: t, input: x, rate: this.rate, semitones: this.semitones, active };
      this.nodes.forEach((n) => n.schedule(change));
      this._record(t);
      return seg;
    }

    // A change at a future output time T (not before now + lead); like the nodes, drops changes at or after T.
    scheduleAt(T, x, active) {
      if (!this.loaded) return null;
      T = Math.max(T, this.ctx.currentTime + this.lead);
      while (this.segs.length > 1 && this.segs[this.segs.length - 1].t >= T) this.segs.pop();
      const seg = { t: T, x: VC.clamp(x, 0, this.duration), rate: this.rate, active };
      this.segs.push(seg);
      const change = { output: T, input: seg.x, rate: this.rate, semitones: this.semitones, active };
      this.nodes.forEach((n) => n.schedule(change));
      this._record(T);
      return seg;
    }

    // Output time at which the current schedule reaches source position x, or null if it never will.
    outputTimeOf(x) {
      const last = this.segs[this.segs.length - 1];
      if (!this.loaded || !last.active || x < last.x - 1e-4) return null;
      return last.t + (x - last.x) / last.rate;
    }

    _record(t) {
      this.version++;
      this.changes.push({ v: this.version, t });
      if (this.changes.length > 40) this.changes.shift();
    }

    // Earliest output time touched by schedule changes newer than version v.
    changedSince(v) {
      let t = Infinity;
      this.changes.forEach((c) => {
        if (c.v > v && c.t < t) t = c.t;
      });
      return t;
    }

    _lastX() {
      return this.segs[this.segs.length - 1].x;
    }

    _suspendLater(ms) {
      clearTimeout(this.suspendTimer);
      const ctx = this.ctx;
      this.suspendTimer = setTimeout(() => {
        if (ctx && ctx === this.ctx && !this.playing && ctx.state === 'running') ctx.suspend();
      }, ms || 900);
    }

    position() {
      if (!this.loaded || !this.playing) return this._lastX();
      return this._posAt(VC.heardTime(this.ctx));
    }

    async play() {
      if (!this.loaded || this.playing) return;
      clearTimeout(this.suspendTimer);
      this.playing = true;
      const tok = ++this.playTok;
      if (this.ctx.state !== 'running') {
        this.resuming = tok;
        await this.ctx.resume();
        if (this.resuming === tok) this.resuming = 0;
      }
      if (tok !== this.playTok || !this.playing || !this.loaded) return;
      const segs = this.segs;
      const last = segs[segs.length - 1];
      if (segs.length > 1 && last.resumable && last.t >= this.ctx.currentTime) {
        segs.pop();
        this._schedule(null, true);
      } else {
        const x = last.x >= this.duration - 0.05 ? 0 : last.x;
        this._schedule(x, true);
      }
    }

    pause() {
      if (!this.loaded || !this.playing) return;
      this.playing = false;
      this.playTok++;
      this._schedule(null, false).resumable = true;
      this._suspendLater();
    }

    _stopAtEnd() {
      this.pause();
      const last = this.segs[this.segs.length - 1];
      last.x = this.duration;
      last.resumable = false;
    }

    toggle() {
      if (this.playing) this.pause();
      else this.play();
    }

    seek(x) {
      if (!this.loaded) return;
      x = VC.clamp(x, 0, this.duration);
      if (this.playing && x >= this.duration - 0.05) {
        this._stopAtEnd();
        return;
      }
      this._schedule(x, this.playing);
    }

    _reschedule() {
      if (!this.loaded) return;
      this._schedule(null, this.playing);
    }

    setRate(r) {
      this.rate = r;
      this._reschedule();
    }

    setSemitones(s) {
      this.semitones = s;
      this._reschedule();
    }

    setTrack(i) {
      this.track = i;
      if (!this.loaded) return;
      const now = this.ctx.currentTime;
      this.gains.forEach((g, k) => {
        g.gain.cancelScheduledValues(now);
        g.gain.setTargetAtTime(k === i ? 1 : 0, now, 0.012);
      });
    }

    // Called every frame: stops at the end of the song.
    tick() {
      if (!this.playing || !this.loaded || this.resuming === this.playTok) return;
      const heard = VC.heardTime(this.ctx);
      const last = this.segs[this.segs.length - 1];
      if (last.t > heard) return;
      if (!last.active) {
        this.playing = false;
        this.playTok++;
        this._suspendLater();
        if (this.onAutoStop) this.onAutoStop();
        return;
      }
      if (this._posAt(heard) >= this.duration - 0.02) {
        this._stopAtEnd();
        if (this.onEnded) this.onEnded();
      }
    }

    level() {
      if (!this.analyser || !this.ctx || this.ctx.state !== 'running') return 0;
      const buf = new Float32Array(this.analyser.fftSize);
      this.analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      return Math.sqrt(sum / buf.length);
    }
  }

  VC.SongPlayer = SongPlayer;
})(window.VC);

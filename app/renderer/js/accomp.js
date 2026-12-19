'use strict';
(function (VC) {
  const S = VC.Score;
  const EPS = 1e-6;
  const mod = (a, n) => ((a % n) + n) % n;
  const TRIADS = { '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], dim: [0, 3, 6], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], sus4: [0, 5, 7] };
  // Diatonic choices for automatic harmony: [degree semitones, quality, cost]
  const DIATONIC = [[0, '', 0], [5, '', 0.05], [7, '', 0.05], [9, 'm', 0.25], [2, 'm', 0.3], [4, 'm', 0.5]];

  // Chords for scores without any: one per half bar (4/4) or per bar, chosen by melody fit with a dynamic program.
  function harmonize(s) {
    const notes = s.notes.filter((n) => n.m !== null);
    if (!notes.length) return [];
    const bar = S.barLen(s);
    const unit = bar >= 4 && s.time[1] === 4 ? bar / 2 : bar;
    const start = Math.floor(notes[0].b / bar + EPS) * bar;
    const end = notes[notes.length - 1].b + notes[notes.length - 1].d;
    const units = [];
    for (let b = start; b < end - EPS; b += unit) units.push(b);
    const fit = units.map((u0) => DIATONIC.map(([deg, q, cost]) => {
      const tones = TRIADS[q].map((x) => mod(s.keyPc + deg + x, 12));
      let score = -cost;
      let any = false;
      notes.forEach((n) => {
        const a = Math.max(n.b, u0);
        const b = Math.min(n.b + n.d, u0 + unit);
        if (b <= a + EPS) return;
        any = true;
        const strong = Math.abs(a - u0) < EPS ? 1.6 : mod(a, 1) < EPS ? 1 : 0.5;
        const w = (b - a) * strong;
        score += tones.indexOf(mod(n.m, 12)) >= 0 ? w : -0.7 * w;
      });
      return any ? score : -cost;
    }));
    const n = units.length;
    const best = [];
    const from = [];
    for (let i = 0; i < n; i++) {
      best.push([]);
      from.push([]);
      DIATONIC.forEach((c, k) => {
        let v = fit[i][k];
        if (i === 0) v += k === 0 ? 1 : 0;
        if (i === n - 1) v += k === 0 ? 2 : -1;
        if (i === n - 2 && k === 2) v += 0.6;
        let bp = -Infinity;
        let arg = 0;
        if (i > 0) {
          DIATONIC.forEach((p, j) => {
            const stay = j === k ? (mod(units[i], bar) > EPS ? 0.35 : 0.1) : 0;
            const val = best[i - 1][j] + stay;
            if (val > bp) {
              bp = val;
              arg = j;
            }
          });
        } else bp = 0;
        best[i][k] = v + bp;
        from[i][k] = arg;
      });
    }
    let k = best[n - 1].indexOf(Math.max.apply(null, best[n - 1]));
    const pick = [];
    for (let i = n - 1; i >= 0; i--) {
      pick[i] = k;
      k = from[i][k];
    }
    const out = [];
    pick.forEach((k2, i) => {
      const [deg, q] = DIATONIC[k2];
      const prev = out[out.length - 1];
      if (prev && prev.root === mod(s.keyPc + deg, 12) && prev.q === q && mod(units[i], bar) > EPS) prev.d += unit;
      else out.push({ b: units[i], d: unit, root: mod(s.keyPc + deg, 12), q });
    });
    return out;
  }

  const near = (pc, lo) => lo + mod(pc - lo, 12);

  // Piano events in beats: melody plus a left-hand pattern (bass, then broken chord tones).
  // opts.focus picks one part of a multi-part score: louder than the others, or alone with opts.only.
  function events(s, parts, opts) {
    const out = [];
    const list = S.partList(s);
    const focus = opts && opts.focus >= 0 && opts.focus < list.length ? opts.focus : -1;
    if (parts !== 'acc') {
      const seen = {};
      list.forEach((p, k) => {
        if (focus >= 0 && opts.only && k !== focus) return;
        const v = list.length === 1 ? 0.78 : focus < 0 ? 0.7 : k === focus ? 0.8 : 0.3;
        p.notes.forEach((n) => {
          if (n.m === null) return;
          const key = `${n.b}|${n.m}`;
          if (seen[key]) {
            seen[key].v = Math.max(seen[key].v, v);
            return;
          }
          seen[key] = { b: n.b, d: Math.max(0.2, n.d - 0.06), m: n.m, v, part: 'mel' };
          out.push(seen[key]);
        });
      });
    }
    if (parts !== 'mel') {
      const chords = s.chords.length ? s.chords : harmonize(s);
      const los = list.map((p, k) => S.range(S.view(s, k))).filter(Boolean).map((r) => r.lo);
      const top = los.length ? VC.clamp(Math.min.apply(null, los) - 1, 59, 67) : 64;
      const beat = s.time[1] === 8 ? 0.5 : 1;
      const perBar = s.time[0];
      chords.forEach((c, ci) => {
        const tones = TRIADS[c.q].map((x) => mod(c.root + x, 12));
        const bass = near(c.root, 41);
        const voiced = tones.map((pc) => near(pc, top - 11)).sort((a, b) => a - b);
        const last = ci === chords.length - 1;
        out.push({ b: c.b, d: c.d - 0.05, m: bass, v: 0.42, part: 'acc' });
        if (last) {
          voiced.forEach((m) => out.push({ b: c.b, d: c.d, m, v: 0.3, part: 'acc' }));
          return;
        }
        const three = perBar % 3 === 0;
        const step = three ? beat : beat / 2;
        const seq = three ? [voiced, voiced] : [voiced[1], voiced[2], voiced[0], voiced[2]];
        let k = 0;
        for (let b = c.b + step; b < c.b + c.d - EPS; b += step, k++) {
          const m = seq[k % seq.length];
          (Array.isArray(m) ? m : [m]).forEach((mm) => out.push({ b, d: step * (three ? 0.9 : 1.6), m: mm, v: three ? 0.26 : 0.3, part: 'acc' }));
        }
      });
    }
    return out.sort((a, b) => a.b - b.b);
  }

  // Plays score events on the song player's clock, following its schedule (rate, seeks, pauses, loops).
  class ScorePiano {
    constructor(player) {
      this.player = player;
      this.ctx = null;
      this.gain = null;
      this.piano = null;
      this.events = [];
      this.voices = [];
      this.seen = 0;
      this.until = 0;
      this.level = 0;
      this.ready = false;
    }

    async attach(score, parts) {
      const p = this.player;
      this.voices = [];
      this.ready = false;
      this.ctx = p.ctx;
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.level;
      this.gain.connect(p.master);
      this.piano = new VC.Piano({ ctx: this.ctx, out: this.gain });
      this.setScore(score, parts);
      const midis = [];
      for (let m = 30; m <= 96; m += 3) midis.push(m);
      await this.piano.load(midis);
      this.ready = true;
      this.reset();
    }

    build(score, parts, opts) {
      return score
        ? events(score, parts, opts).map((e) => {
          const s0 = S.secOf(score, e.b);
          return { s: s0, e: S.secOf(score, e.b + e.d), m: e.m, v: e.v };
        }).filter((e) => e.e > 0)
        : [];
    }

    setScore(score, parts, opts) {
      this.score = score;
      this.key = JSON.stringify([parts, opts || null]);
      this.next = null;
      this.events = this.build(score, parts, opts);
      this.reset();
    }

    // Switches to other parts/opts at AudioContext time `at` without cutting notes that start before it.
    queue(at, parts, opts) {
      const key = JSON.stringify([parts, opts || null]);
      if (key === this.key && !this.next) return;
      this.next = { at, key, events: this.build(this.score, parts, opts) };
      this.until = Math.min(this.until, at);
      this.voices = this.voices.filter((v) => {
        if (v.when < at - 1e-4) return true;
        this.piano.release(v.voice, at);
        return false;
      });
    }

    wants(parts, opts) {
      const key = JSON.stringify([parts, opts || null]);
      return key !== (this.next ? this.next.key : this.key);
    }

    setLevel(v) {
      if (v === this.level) return;
      this.level = v;
      if (!this.gain) return;
      const now = this.ctx.currentTime;
      this.gain.gain.cancelScheduledValues(now);
      this.gain.gain.setTargetAtTime(v, now, 0.015);
      if (!v) this.cut(now);
      else this.reset();
    }

    cut(at) {
      this.voices = this.voices.filter((v) => {
        if (v.end <= at) return false;
        this.piano.release(v.voice, at);
        return false;
      });
    }

    reset() {
      if (!this.ctx || this.ctx !== this.player.ctx) return;
      this.seen = this.player.version;
      this.cut(this.ctx.currentTime);
      this.until = this.ctx.currentTime;
    }

    tick() {
      const p = this.player;
      if (!this.ready || !this.level || !p.loaded || p.ctx !== this.ctx || this.ctx.state !== 'running') return;
      const now = this.ctx.currentTime;
      if (p.version !== this.seen) {
        const t = Math.max(now, p.changedSince(this.seen));
        this.seen = p.version;
        this.cut(t);
        this.until = Math.min(this.until, t);
      }
      const nx = this.next;
      if (nx && now >= nx.at) {
        this.events = nx.events;
        this.key = nx.key;
        this.next = null;
      }
      const horizon = now + 0.3;
      if (this.until >= horizon) return;
      const from = Math.max(this.until, now);
      const segs = p.segs;
      for (let k = 0; k < segs.length; k++) {
        const seg = segs[k];
        const segEnd = k + 1 < segs.length ? segs[k + 1].t : Infinity;
        const a = Math.max(from, seg.t);
        const b = Math.min(horizon, segEnd);
        if (!seg.active || b <= a) continue;
        if (this.next && this.next.at > a && this.next.at < b) {
          this.play(seg, segEnd, a, this.next.at, this.events, now);
          this.play(seg, segEnd, this.next.at, b, this.next.events, now);
        } else this.play(seg, segEnd, a, b, this.next && a >= this.next.at - 1e-4 ? this.next.events : this.events, now);
      }
      this.until = horizon;
      if (this.voices.length > 64) this.voices = this.voices.filter((v) => v.end > now);
    }
  }

  ScorePiano.prototype.play = function (seg, segEnd, a, b, ev, now) {
    const p = this.player;
    const xa = seg.x + (a - seg.t) * seg.rate;
    const xb = seg.x + (b - seg.t) * seg.rate;
    let i = lowerBound(ev, xa - 1e-4);
    for (; i < ev.length && ev[i].s < xb - 1e-4; i++) {
      const e = ev[i];
      const when = seg.t + (e.s - seg.x) / seg.rate;
      if (when < now - 0.005) continue;
      const end = Math.min(segEnd, seg.t + (e.e - seg.x) / seg.rate, p.duration ? seg.t + (p.duration - seg.x) / seg.rate : Infinity);
      if (end <= when + 0.02) continue;
      const voice = this.piano.play(e.m + p.semitones, when, end - when, e.v);
      if (voice) this.voices.push({ voice, when, end: end + 0.5 });
    }
  };

  function lowerBound(ev, x) {
    let lo = 0;
    let hi = ev.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ev[mid].s < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  VC.Accomp = { harmonize, events, ScorePiano };
})(window.VC);

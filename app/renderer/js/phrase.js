'use strict';
(function (VC) {
  const REPS = [[1, '1 遍'], [2, '2 遍'], [3, '3 遍'], [0, '循环']];
  const DEFAULTS = { reps: 2, follow: true, auto: true, rotate: false };
  const GROUPS = ['第一组', '第二组', '第三组'];
  // Stop a hair before the next line starts, so the sentence just sung stays on screen.
  const END_PAD = 0.04;

  // Sentence-by-sentence teaching: plays one sentence, optionally leaves the same time for the class to sing it
  // back, repeats it, then moves on. Sentence ends are scheduled on the audio clock, not by polling.
  class PhraseCoach {
    constructor(teach) {
      this.teach = teach;
      this.on = false;
      this.idx = 0;
      this.pass = 0;
      this.arm = null;
      this.gap = null;
    }

    get player() {
      return this.teach.player;
    }

    get s() {
      const prefs = this.teach.app.store.prefs;
      prefs.phrase = Object.assign({}, DEFAULTS, prefs.phrase || {});
      return prefs.phrase;
    }

    init() {
      const reps = VC.$('#ph-reps');
      REPS.forEach(([v, label]) => {
        const b = document.createElement('button');
        b.dataset.reps = v;
        b.textContent = label;
        b.addEventListener('click', () => this.set('reps', v));
        reps.appendChild(b);
      });
      VC.$('#ph-prev').innerHTML = `${VC.icon('prev')}<span>上一句</span>`;
      VC.$('#ph-next').innerHTML = `<span>下一句</span>${VC.icon('next')}`;
      VC.$('#ph-replay').innerHTML = `${VC.icon('reset')}<span>重唱这句</span>`;
      VC.$('#ph-follow').innerHTML = `${VC.icon('mic')}<span>留跟唱时间</span>`;
      VC.$('#ph-auto').innerHTML = `${VC.icon('next')}<span>自动下一句</span>`;
      VC.$('#ph-rotate').innerHTML = `${VC.icon('split')}<span>分组轮唱</span>`;
      VC.$('#ph-rotate').addEventListener('click', () => this.set('rotate', !this.s.rotate));
      VC.$('#ph-prev').addEventListener('click', () => this.go(this.idx - 1, true));
      VC.$('#ph-next').addEventListener('click', () => this.go(this.idx + 1, true));
      VC.$('#ph-replay').addEventListener('click', () => this.go(this.idx, true));
      VC.$('#ph-follow').addEventListener('click', () => this.set('follow', !this.s.follow));
      VC.$('#ph-auto').addEventListener('click', () => this.set('auto', !this.s.auto));
      this.render();
    }

    // Sentences as source-time ranges: LRC lines with text, else score phrases.
    units() {
      const t = this.teach;
      const dur = this.player.duration;
      const lines = t.lines;
      if (lines.some((l) => l.text)) {
        const out = [];
        lines.forEach((l, k) => {
          if (!l.text) return;
          const x1 = k + 1 < lines.length ? lines[k + 1].t : dur;
          if (x1 > l.t + 0.2) out.push({ x0: l.t, x1, text: l.text });
        });
        return out;
      }
      if (t.score) {
        return t.phrases.map((p) => ({
          x0: Math.max(0, VC.Score.secOf(t.score, p.b0)),
          x1: Math.min(dur, VC.Score.secOf(t.score, p.b1)),
          text: t.score.notes.filter((n) => n.b >= p.b0 && n.b < p.b1 && n.w).map((n) => n.w).join(''),
        })).filter((u) => u.x1 > u.x0 + 0.2);
      }
      return [];
    }

    // 分组轮唱 on a multi-part score: pass k is group k on part k, the pass after the last part is everyone.
    rotationFocus(pass) {
      const sc = this.teach.score;
      if (!this.on || !this.s.rotate || !VC.Score.multi(sc)) return null;
      const n = VC.Score.partList(sc).length;
      const k = pass % (n + 1);
      return k < n ? k : -1;
    }

    groupLabel(pass) {
      const f = this.rotationFocus(pass);
      if (f === null) return '';
      return f < 0 ? '全体合唱' : `${GROUPS[f]}唱${VC.Score.partList(this.teach.score)[f].name}`;
    }

    available() {
      return this.teach.status === 'ready' && this.units().length > 0;
    }

    setOn(on) {
      on = !!on && this.available();
      if (on === this.on) return;
      this.on = on;
      this.cancel();
      if (on) {
        const us = this.units();
        const pos = this.player.position();
        let i = us.findIndex((u) => pos < u.x1 - 0.05);
        if (i < 0) i = 0;
        this.idx = i;
        this.pass = 0;
        if (this.player.playing && pos < us[i].x0) this.player.seek(us[i].x0);
      }
      this.render();
      this.teach.renderHeaderActions();
    }

    set(key, v) {
      this.s[key] = v;
      this.teach.app.save();
      this.disarm();
      this.render();
    }

    // Jump to sentence i (clamped); play it from the start when asked.
    go(i, play) {
      const us = this.units();
      if (!us.length) return;
      this.idx = VC.clamp(i, 0, us.length - 1);
      this.pass = 0;
      this.cancel();
      this.player.seek(us[this.idx].x0);
      this.teach.lastIdx = null;
      if (play && !this.player.playing) this.teach.play();
      this.render();
    }

    // Before play in sentence mode: start from the current sentence unless the position is inside it.
    beforePlay() {
      if (!this.on) return;
      const us = this.units();
      const u = us[this.idx];
      if (!u) return;
      const pos = this.player.position();
      if (pos < u.x0 - 0.05 || pos >= u.x1 - 0.1) this.player.seek(u.x0);
      this.cancelGap();
    }

    onUserPause() {
      this.cancel();
      this.render();
    }

    // Removes a scheduled sentence end by scheduling plain continuation at the same moment.
    disarm() {
      const p = this.player;
      const segs = p.segs;
      const n = segs.length;
      if (this.arm && this.arm.seg && p.loaded && p.playing && n >= 2 && segs[n - 1] === this.arm.seg && segs[n - 1].t > p.ctx.currentTime) {
        const prev = segs[n - 2];
        p.scheduleAt(segs[n - 1].t, prev.x + (segs[n - 1].t - prev.t) * prev.rate, true);
      }
      this.arm = null;
    }

    cancelGap() {
      this.gap = null;
      VC.$('#follow-cue').hidden = true;
    }

    cancel() {
      this.disarm();
      this.cancelGap();
    }

    // What happens when sentence idx ends after the current pass.
    plan() {
      const s = this.s;
      const done = s.reps > 0 && this.pass + 1 >= s.reps;
      if (s.follow) return 'gap';
      if (!done) return 'loop';
      return s.auto && this.idx + 1 < this.units().length ? 'next' : 'stop';
    }

    frame() {
      if (!this.on) return;
      const p = this.player;
      const us = this.units();
      if (!p.loaded || !us.length) return;
      if (this.idx >= us.length) this.idx = us.length - 1;
      if (this.gap) {
        this.renderGap();
        return;
      }
      const heard = VC.heardTime(p.ctx);
      let u = us[this.idx];
      if (this.arm && this.arm.ver === p.version && heard >= this.arm.T) {
        const a = this.arm;
        this.arm = null;
        if (a.action === 'loop') this.pass++;
        else if (a.action === 'next') {
          this.idx++;
          this.pass = 0;
        } else if (a.action === 'gap') this.startGap(u);
        else this.pass = 0;
        this.render();
        return;
      }
      if (!p.playing) {
        this.arm = null;
        return;
      }
      if (this.arm && this.arm.ver === p.version) return;
      if (this.arm) this.arm = null;
      // A seek or play scheduled for the near future decides where playback will be, not what is heard now.
      const last = p.segs[p.segs.length - 1];
      const pos = last.t > heard ? last.x : p.position();
      if (pos < u.x0 - 0.3 || pos >= u.x1) {
        const k = us.findIndex((v) => pos >= v.x0 - 0.3 && pos < v.x1);
        if (k < 0) return;
        this.idx = k;
        this.pass = 0;
        u = us[k];
        this.render();
      }
      const action = this.plan();
      const end = action === 'gap' || action === 'stop' ? u.x1 - END_PAD : u.x1;
      const T = p.outputTimeOf(end);
      if (T === null) return;
      let seg = null;
      if (action === 'loop') seg = p.scheduleAt(T, u.x0, true);
      else if (action !== 'next') seg = p.scheduleAt(T, end, false);
      this.arm = { T: seg ? seg.t : T, action, ver: p.version, seg };
      if (action === 'loop' || action === 'next') {
        const f = this.rotationFocus(action === 'loop' ? this.pass + 1 : 0);
        if (f !== null) this.teach.queueFocus(seg ? seg.t : T, f);
      }
    }

    startGap(u) {
      const len = (u.x1 - u.x0) / this.player.rate + 0.6;
      this.gap = { start: performance.now(), len: len * 1000, u };
      VC.$('#follow-cue').hidden = false;
      this.renderGap();
    }

    renderGap() {
      const g = this.gap;
      const f = (performance.now() - g.start) / g.len;
      VC.$('#fc-bar').style.width = `${VC.clamp(f, 0, 1) * 100}%`;
      VC.$('#fc-sub').textContent = `第 ${this.idx + 1} 句 · 第 ${this.pass + 1} 遍`;
      const grp = this.groupLabel(this.pass);
      VC.$('#fc-title').textContent = grp ? `轮到${grp}啦` : '轮到小朋友唱啦';
      if (f < 1) return;
      this.cancelGap();
      const s = this.s;
      const done = s.reps > 0 && this.pass + 1 >= s.reps;
      const us = this.units();
      if (!done) this.pass++;
      else if (s.auto && this.idx + 1 < us.length) {
        this.idx++;
        this.pass = 0;
      } else {
        this.pass = 0;
        this.player.seek(us[this.idx].x0);
        this.render();
        return;
      }
      this.player.seek(us[this.idx].x0);
      this.teach.play();
      this.render();
    }

    // Space during the sing-back gap: skip the rest of the gap.
    skipGap() {
      if (!this.gap) return false;
      this.gap.len = 0;
      this.renderGap();
      return true;
    }

    render() {
      const bar = VC.$('#phrase-bar');
      bar.hidden = !this.on;
      this.teach.applyFocus();
      if (!this.on) {
        VC.$('#follow-cue').hidden = true;
        return;
      }
      const us = this.units();
      const s = this.s;
      const grp = this.groupLabel(this.pass);
      VC.$('#ph-label').innerHTML = us.length ? `<span>第 <b>${this.idx + 1}</b> 句<small> / 共 ${us.length} 句</small></span>${s.reps !== 1 ? `<small class="ph-pass">第 ${this.pass + 1} 遍${s.reps ? ` / 共 ${s.reps} 遍` : ''}</small>` : ''}${grp ? `<small class="ph-group">${VC.esc(grp)}</small>` : ''}` : '没有可分的句子';
      VC.$('#ph-rotate').hidden = !VC.Score.multi(this.teach.score);
      VC.$('#ph-rotate').classList.toggle('on', !!s.rotate);
      VC.$('#ph-prev').disabled = this.idx <= 0;
      VC.$('#ph-next').disabled = this.idx >= us.length - 1;
      VC.$$('#ph-reps button').forEach((b) => b.classList.toggle('on', Number(b.dataset.reps) === s.reps));
      VC.$('#ph-follow').classList.toggle('on', s.follow);
      VC.$('#ph-auto').classList.toggle('on', s.auto);
    }
  }

  VC.PhraseCoach = PhraseCoach;
})(window.VC);

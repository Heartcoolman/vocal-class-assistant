'use strict';
(function (VC) {
  const SOL = { 0: 'do', 2: 're', 4: 'mi', 5: 'fa', 7: 'sol', 9: 'la', 11: 'si' };
  const NUM = { 0: '1', 2: '2', 4: '3', 5: '4', 7: '5', 9: '6', 11: '7' };
  const COLOR = { 0: '#ff6b6b', 2: '#ff9f43', 4: '#ffd93d', 5: '#6bcb77', 7: '#3fd6c2', 9: '#4d96ff', 11: '#a77bff' };
  const mod12 = (d) => ((d % 12) + 12) % 12;

  VC.PATTERNS = [
    { id: 'p5', name: '五度音阶上下行', tip: '用唱名或 "lu" 连贯地唱，气息均匀', deg: [0, 2, 4, 5, 7, 5, 4, 2, 0] },
    { id: 'arp6', name: '小琶音（带六度）', tip: '跳进要轻巧，高音位置不挤不喊', deg: [0, 4, 7, 9, 7, 4, 0] },
    { id: 'arp', name: '大三和弦琶音', tip: '用 "ma" 把口腔打开', deg: [0, 4, 7, 4, 0] },
    { id: 'down5', name: '五音下行', tip: '用 "mi" 从高往下，保持头声位置', deg: [7, 5, 4, 2, 0] },
    { id: 'oct', name: '八度琶音', tip: '用 "a" 唱，提前准备高音', deg: [0, 4, 7, 12, 7, 4, 0] },
    { id: 'step3', name: '三音级进', tip: '适合低年级入门，用 "wu" 轻声唱', deg: [0, 2, 4, 2, 0] },
  ];

  const DEFAULTS = { pattern: 'p5', start: 60, bpm: 90, dir: 1, low: 57, high: 77, cue: true };
  const LIMITS = { start: [48, 72], bpm: [40, 180], low: [36, 84], high: [36, 84] };

  const numHtml = (d) => {
    const dot = d >= 12 ? '<i class="dot"></i>' : d < 0 ? '<i class="dot low"></i>' : '';
    return `${NUM[mod12(d)]}${dot}`;
  };

  class Practice {
    constructor(app) {
      this.app = app;
      this.piano = new VC.Piano();
      this.state = 'idle';
      this.key = 60;
      this.round = 0;
      this.events = [];
      this.roundEnd = 0;
      this.timer = null;
      this.loopCurrent = false;
      this.activeIdx = null;
      this.log = [];
      this.message = '';
      this.messageType = '';
    }

    get s() {
      return this.app.store.prefs.practice;
    }

    get pattern() {
      return VC.PATTERNS.find((p) => p.id === this.s.pattern) || VC.PATTERNS[0];
    }

    init() {
      const prefs = this.app.store.prefs;
      prefs.practice = Object.assign({}, DEFAULTS, prefs.practice || {});
      this.key = this.s.start;
      this.renderPatterns();
      this.renderSettings();
      this.renderBars();
      this.renderHead();
      VC.$('#pr-start').addEventListener('click', () => this.toggle());
      VC.$('#pr-stop').addEventListener('click', () => this.stop());
      VC.$('#pr-loop').addEventListener('click', () => {
        this.loopCurrent = !this.loopCurrent;
        this.renderTransport();
        this.renderHead();
      });
      this.renderTransport();
      const frame = () => {
        requestAnimationFrame(frame);
        this.frame();
      };
      requestAnimationFrame(frame);
    }

    save() {
      this.app.save();
    }

    // ---------- rendering ----------
    renderPatterns() {
      const box = VC.$('#pr-patterns');
      box.innerHTML = '<div class="pr-section-title">练声型</div>';
      VC.PATTERNS.forEach((p) => {
        const b = document.createElement('button');
        b.className = `pattern${p.id === this.s.pattern ? ' on' : ''}`;
        b.dataset.id = p.id;
        b.innerHTML = `<div class="pattern-name">${VC.esc(p.name)}</div><div class="pattern-nums">${p.deg.map((d) => `<span class="n">${numHtml(d)}</span>`).join(' ')}</div>`;
        b.addEventListener('click', () => this.selectPattern(p.id));
        box.appendChild(b);
      });
    }

    selectPattern(id) {
      if (this.state !== 'idle') this.stop();
      this.s.pattern = id;
      this.save();
      VC.$$('.pattern').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
      this.renderBars();
      this.renderHead();
    }

    renderBars() {
      const p = this.pattern;
      const lo = Math.min.apply(null, p.deg);
      const hi = Math.max.apply(null, p.deg);
      const box = VC.$('#pr-bars');
      box.innerHTML = '';
      p.deg.forEach((d, i) => {
        const h = hi === lo ? 60 : 34 + 62 * (d - lo) / (hi - lo);
        const bar = document.createElement('div');
        bar.className = 'bar';
        bar.style.setProperty('--c', COLOR[mod12(d)]);
        bar.innerHTML = `<div class="bar-col" style="height:${h}%"></div><div class="bar-num">${numHtml(d)}</div><div class="bar-sol">${SOL[mod12(d)]}</div><div class="bar-note" data-i="${i}"></div>`;
        box.appendChild(bar);
      });
      this.activeIdx = null;
      this.renderNoteNames();
    }

    renderNoteNames() {
      const p = this.pattern;
      VC.$$('.bar-note').forEach((el) => {
        el.textContent = VC.noteName(this.key + p.deg[Number(el.dataset.i)]);
      });
    }

    nextKey() {
      return this.loopCurrent ? this.key : this.key + this.s.dir;
    }

    renderHead() {
      const p = this.pattern;
      VC.$('#pr-key').textContent = VC.keyName(this.key);
      VC.$('#pr-name').textContent = p.name;
      VC.$('#pr-tip').textContent = p.tip;
      const r = VC.$('#pr-round');
      if (this.state === 'idle') {
        r.innerHTML = `从 <b>${VC.esc(VC.noteName(this.s.start))}</b> 开始<br>${this.s.dir > 0 ? '每轮升高半音' : '每轮降低半音'}`;
      } else {
        const nk = this.nextKey();
        r.innerHTML = `第 <b>${this.round}</b> 轮<br>下一轮 ${VC.esc(VC.keyName(nk))}${this.loopCurrent ? '（保持）' : ''}`;
      }
      this.renderNoteNames();
    }

    renderTransport() {
      const start = VC.$('#pr-start');
      if (this.state === 'playing') start.innerHTML = `${VC.icon('pause')}暂停`;
      else if (this.state === 'paused') start.innerHTML = `${VC.icon('play')}继续`;
      else start.innerHTML = `${VC.icon('play')}开始`;
      VC.$('#pr-stop').innerHTML = `${VC.icon('stop')}停止`;
      VC.$('#pr-stop').disabled = this.state === 'idle';
      const loop = VC.$('#pr-loop');
      loop.innerHTML = `${VC.icon('loop')}只练当前调`;
      loop.classList.toggle('on', this.loopCurrent);
    }

    setMessage(text, type) {
      this.message = text || '';
      this.messageType = type || '';
      const el = VC.$('#pr-status');
      el.textContent = this.message;
      el.className = `pr-status${this.messageType ? ` ${this.messageType}` : ''}`;
    }

    renderSettings() {
      const box = VC.$('#pr-settings');
      box.innerHTML = `
        <div class="set-card"><div class="set-title"><span>起始音</span><span id="set-start-key"></span></div>
          <div class="stepper"><button class="btn btn-step" data-step="start" data-d="-1">${VC.icon('minus')}</button><div class="step-val" id="set-start"></div><button class="btn btn-step" data-step="start" data-d="1">${VC.icon('plus')}</button></div></div>
        <div class="set-card"><div class="set-title"><span>速度</span><span>拍 / 分钟</span></div>
          <div class="stepper"><button class="btn btn-step" data-step="bpm" data-d="-5">${VC.icon('minus')}</button><div class="step-val" id="set-bpm"></div><button class="btn btn-step" data-step="bpm" data-d="5">${VC.icon('plus')}</button></div></div>
        <div class="set-card"><div class="set-title"><span>每轮结束后</span></div>
          <div class="seg" id="set-dir"><button data-dir="1">升高半音 ↑</button><button data-dir="-1">降低半音 ↓</button></div></div>
        <div class="set-card"><div class="set-title"><span>练习音域</span><span>超出即自动停止</span></div>
          <div class="range-row"><span>最高</span><div class="stepper"><button class="btn btn-step" data-step="high" data-d="-1">${VC.icon('minus')}</button><div class="step-val" id="set-high"></div><button class="btn btn-step" data-step="high" data-d="1">${VC.icon('plus')}</button></div></div>
          <div class="range-row"><span>最低</span><div class="stepper"><button class="btn btn-step" data-step="low" data-d="-1">${VC.icon('minus')}</button><div class="step-val" id="set-low"></div><button class="btn btn-step" data-step="low" data-d="1">${VC.icon('plus')}</button></div></div></div>
        <div class="set-card"><label class="switch"><span>每轮先弹主和弦</span><input type="checkbox" id="set-cue"><i></i></label></div>`;
      VC.$$('[data-step]', box).forEach((b) => b.addEventListener('click', () => this.step(b.dataset.step, Number(b.dataset.d))));
      VC.$$('#set-dir button', box).forEach((b) => b.addEventListener('click', () => {
        this.s.dir = Number(b.dataset.dir);
        this.save();
        this.updateSettings();
        this.renderHead();
      }));
      VC.$('#set-cue', box).addEventListener('change', (e) => {
        this.s.cue = e.target.checked;
        this.save();
      });
      this.updateSettings();
    }

    apply(cfg) {
      if (this.state !== 'idle') this.stop();
      Object.assign(this.s, cfg);
      this.key = this.s.start;
      this.save();
      VC.$$('.pattern').forEach((b) => b.classList.toggle('on', b.dataset.id === this.s.pattern));
      this.renderBars();
      this.updateSettings();
      this.renderHead();
    }

    step(name, d) {
      const s = this.s;
      const lim = LIMITS[name];
      s[name] = VC.clamp(s[name] + d, lim[0], lim[1]);
      if (name === 'low' && s.low > s.high - 5) s.low = s.high - 5;
      if (name === 'high' && s.high < s.low + 5) s.high = s.low + 5;
      if (name === 'start' && this.state === 'idle') this.key = s.start;
      this.save();
      this.updateSettings();
      this.renderHead();
    }

    updateSettings() {
      const s = this.s;
      VC.$('#set-start').innerHTML = `${VC.noteName(s.start)}${s.start === 60 ? '<small>中央C</small>' : ''}`;
      VC.$('#set-start-key').textContent = VC.keyName(s.start);
      VC.$('#set-bpm').textContent = s.bpm;
      VC.$('#set-high').textContent = VC.noteName(s.high);
      VC.$('#set-low').textContent = VC.noteName(s.low);
      VC.$$('#set-dir button').forEach((b) => b.classList.toggle('on', Number(b.dataset.dir) === s.dir));
      VC.$('#set-cue').checked = !!s.cue;
    }

    // ---------- engine ----------
    notesOf(key) {
      return this.pattern.deg.map((d) => key + d);
    }

    inRange(key) {
      const s = this.s;
      return this.notesOf(key).every((m) => m >= s.low && m <= s.high);
    }

    toggle() {
      if (this.state === 'playing') this.pause();
      else this.start();
    }

    async start() {
      if (this.state === 'playing') return;
      this.app.teach.pauseForPractice();
      const resuming = this.state === 'paused';
      if (!resuming) {
        this.key = this.s.start;
        this.round = 1;
        this.log = [];
        if (!this.inRange(this.key)) {
          this.setMessage(`起始音 ${VC.noteName(this.s.start)} 的练声型有音超出练习音域（${VC.noteName(this.s.low)}–${VC.noteName(this.s.high)}），请调整后再开始`, 'alert');
          this.renderHead();
          return;
        }
      }
      this.state = 'playing';
      this.stoppedByRange = null;
      this.events = [];
      this.renderTransport();
      this.setMessage('');
      const s = this.s;
      const midis = [];
      for (let m = Math.min(s.low, s.start) - 1; m <= Math.max(s.high, s.start + 19) + 1; m++) midis.push(m);
      try {
        await this.piano.resume();
        await this.piano.load(midis);
      } catch (e) {
        this.state = 'idle';
        this.renderTransport();
        this.setMessage('钢琴音色加载失败', 'alert');
        return;
      }
      if (this.state !== 'playing') return;
      this.renderHead();
      this.scheduleRound(this.piano.ctx.currentTime + 0.15);
    }

    pause() {
      if (this.state !== 'playing') return;
      this.state = 'paused';
      clearTimeout(this.timer);
      this.piano.stopAll();
      this.events = [];
      this.setHighlight(null);
      this.renderTransport();
      this.setMessage('已暂停，继续时从本轮开头弹奏');
    }

    stop(message, type, keepTail) {
      clearTimeout(this.timer);
      if (!keepTail) {
        this.piano.stopAll();
        this.events = [];
      }
      this.state = 'idle';
      this.round = 0;
      if (!keepTail) this.key = this.s.start;
      this.setHighlight(null);
      this.renderTransport();
      this.renderHead();
      this.setMessage(message || '', type);
      setTimeout(() => {
        if (this.state === 'idle') this.piano.suspend();
      }, 3000);
    }

    scheduleRound(t0) {
      const s = this.s;
      const beat = 60 / s.bpm;
      const p = this.pattern;
      const piano = this.piano;
      let t = t0;
      this.events = this.events.filter((e) => e.end > t0 - 0.05 && e.t < t0);
      if (s.cue) {
        [0, 4, 7].forEach((d) => piano.play(this.key + d, t, beat * 1.7, 0.42));
        piano.play(this.key - 12, t, beat * 1.7, 0.32);
        this.events.push({ i: -1, t, end: t + beat * 2 });
        t += beat * 2;
      }
      p.deg.forEach((d, i) => {
        const dur = (i === p.deg.length - 1 ? 2 : 1) * beat;
        piano.play(this.key + d, t, dur * 0.94, 0.85);
        this.events.push({ i, t, end: t + dur, midi: this.key + d });
        t += dur;
      });
      if (!s.cue) t += beat;
      this.roundEnd = t;
      this.log.push({ round: this.round, key: this.key, notes: this.notesOf(this.key), t0, end: t });
      this.renderHead();
      const ctx = piano.ctx;
      this.timer = setTimeout(() => this.nextRound(), Math.max(0, (t - ctx.currentTime - 0.35) * 1000));
    }

    nextRound() {
      if (this.state !== 'playing') return;
      const nk = this.nextKey();
      if (!this.inRange(nk)) {
        const s = this.s;
        this.stop(`下一轮 ${VC.keyName(nk)} 有音超出练习音域（${VC.noteName(s.low)}–${VC.noteName(s.high)}），已自动停止`, 'alert', true);
        this.stoppedByRange = { key: nk, at: this.piano.ctx.currentTime };
        return;
      }
      this.key = nk;
      this.round++;
      this.scheduleRound(this.roundEnd);
    }

    setHighlight(idx) {
      if (idx === this.activeIdx) return;
      this.activeIdx = idx;
      const bars = VC.$$('.bar');
      bars.forEach((b, i) => {
        b.classList.toggle('on', i === idx);
        b.classList.toggle('done', idx !== null && idx >= 0 && i < idx);
      });
      VC.$('#pr-bars').classList.toggle('cue', idx === -1);
      if (idx === -1) this.setMessage('先听主和弦，准备……', 'cue');
      else if (this.messageType === 'cue') this.setMessage('');
    }

    frame() {
      if (!this.events.length || !this.piano.ctx) return;
      const now = VC.heardTime(this.piano.ctx);
      let idx = null;
      for (let k = 0; k < this.events.length; k++) {
        const e = this.events[k];
        if (now >= e.t && now < e.end) {
          idx = e.i;
          break;
        }
      }
      if (idx === null && now >= this.roundEnd) this.events = this.state === 'playing' ? this.events : [];
      this.setHighlight(idx);
    }
  }

  VC.Practice = Practice;
})(window.VC);

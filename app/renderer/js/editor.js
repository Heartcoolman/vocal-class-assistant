'use strict';
(function (VC) {
  const S = VC.Score;
  const MAJOR = [0, 2, 4, 5, 7, 9, 11];
  const DURS = [[0.25, '¼ 拍'], [0.5, '½ 拍'], [0.75, '¾ 拍'], [1, '1 拍'], [1.5, '1½ 拍'], [2, '2 拍'], [3, '3 拍'], [4, '4 拍']];
  const KEYS = ['C', '♯C', 'D', '♭E', 'E', 'F', '♯F', 'G', '♭A', 'A', '♭B', 'B'];
  const TIMES = [[2, 4], [3, 4], [4, 4], [6, 8]];

  // Full-screen numbered-notation editor for checking and correcting a score (AI result or manual draft).
  class ScoreEditor {
    constructor(app) {
      this.app = app;
      this.piano = null;
      this.preview = null;
    }

    open(score, opts) {
      this.s = S.clone(score);
      this.opts = opts;
      this.p = 0;
      this.sel = this.s.notes.length ? 0 : -1;
      this.undo = [];
      this.dirty = false;
      const m = VC.$('#modal');
      m.innerHTML = `<div class="editor" data-modal-lock>
        <div class="ed-top">
          <div class="ed-title">编辑曲谱<small title="${VC.esc(opts.title || '')}">${VC.esc(opts.title || '')}</small></div>
          ${S.multi(this.s) ? `<div class="seg seg-part" id="ed-parts">${S.partList(this.s).map((pt, k) => `<button data-p="${k}">${VC.esc(pt.name)}</button>`).join('')}</div>` : ''}
          <label class="ed-prop">调<select id="ed-key">${KEYS.map((k, i) => `<option value="${i}">1 = ${k}</option>`).join('')}</select></label>
          <label class="ed-prop">拍号<select id="ed-time">${TIMES.map((t, i) => `<option value="${i}">${t[0]}/${t[1]}</option>`).join('')}</select></label>
          <label class="ed-prop">速度<input type="number" id="ed-bpm" min="30" max="240" step="1"><span>拍/分</span></label>
          <div class="ed-prop">第一拍<div class="stepper"><button class="btn btn-step" id="ed-b0-down">${VC.icon('minus')}</button><div class="step-val" id="ed-b0"></div><button class="btn btn-step" id="ed-b0-up">${VC.icon('plus')}</button></div></div>
          <span class="spacer"></span>
          <button class="btn" id="ed-cancel">取消</button>
          <button class="btn btn-primary" id="ed-save">${VC.icon('save')}保存</button>
        </div>
        <div class="ed-note">${VC.esc(opts.note || '点选音符后用下方按钮或键盘修改：数字键 0–7 改音高，↑↓ 改八度，←→ 选音符，Delete 删除，⌘Z / Ctrl+Z 撤销。')}</div>
        <div class="ed-body" id="ed-body"></div>
        <div class="ed-pal">
          <div class="pal-row">
            <span class="pal-label">音高</span>
            ${[0, 1, 2, 3, 4, 5, 6, 7].map((k) => `<button class="btn pal-num" data-deg="${k}">${k}</button>`).join('')}
            <button class="btn" data-oct="1">高八度</button><button class="btn" data-oct="-1">低八度</button>
            <button class="btn" data-semi="1">升半音</button><button class="btn" data-semi="-1">降半音</button>
          </div>
          <div class="pal-row">
            <span class="pal-label">时值</span>
            ${DURS.map(([d, l]) => `<button class="btn" data-dur="${d}">${l}</button>`).join('')}
          </div>
          <div class="pal-row">
            <span class="pal-label">歌词</span>
            <input type="text" id="ed-word" maxlength="4" placeholder="字">
            <button class="btn" id="ed-ins">${VC.icon('add')}后面加一个音</button>
            <button class="btn btn-danger" id="ed-del">删除这个音</button>
            <button class="btn" id="ed-undo">撤销</button>
            <span class="spacer"></span>
            <button class="btn" id="ed-listen">${VC.icon('play')}钢琴试听这句</button>
            ${opts.player ? `<button class="btn" id="ed-orig">${VC.icon('note')}听原曲这里</button>` : ''}
          </div>
          <div class="ed-info" id="ed-info"></div>
        </div>
      </div>`;
      m.hidden = false;
      this.bind(m);
      this.renderProps();
      this.render();
    }

    bind(m) {
      VC.$('#ed-key', m).addEventListener('change', (e) => this.edit(() => {
        const pc = Number(e.target.value);
        const shift = ((pc - this.s.keyPc + 18) % 12) - 6;
        this.s.keyPc = pc;
        this.s.doMidi += shift;
      }));
      VC.$('#ed-time', m).addEventListener('change', (e) => this.edit(() => {
        this.s.time = TIMES[Number(e.target.value)].slice();
      }));
      VC.$('#ed-bpm', m).addEventListener('change', (e) => this.edit(() => {
        const v = VC.clamp(Math.round(Number(e.target.value) || this.s.bpm), 30, 240);
        if (this.s.tempoMap) {
          const t0 = S.secOf(this.s, 0);
          this.s.tempoMap = null;
          this.s.beat0 = t0;
        }
        this.s.bpm = v;
      }));
      const nudge = (d) => this.edit(() => {
        if (this.s.tempoMap) this.s.tempoMap = this.s.tempoMap.map(([b, t]) => [b, t + d]);
        this.s.beat0 = Math.round((this.s.beat0 + d) * 100) / 100;
      });
      VC.$('#ed-b0-down', m).addEventListener('click', () => nudge(-0.05));
      VC.$('#ed-b0-up', m).addEventListener('click', () => nudge(0.05));
      VC.$$('[data-deg]', m).forEach((b) => b.addEventListener('click', () => this.setDegree(Number(b.dataset.deg))));
      VC.$$('[data-oct]', m).forEach((b) => b.addEventListener('click', () => this.shift(12 * Number(b.dataset.oct))));
      VC.$$('[data-semi]', m).forEach((b) => b.addEventListener('click', () => this.shift(Number(b.dataset.semi))));
      VC.$$('[data-dur]', m).forEach((b) => b.addEventListener('click', () => this.setDur(Number(b.dataset.dur))));
      const parts = VC.$('#ed-parts', m);
      if (parts) {
        parts.addEventListener('click', (e) => {
          const b = e.target.closest('button');
          if (b) this.setPart(Number(b.dataset.p), 0);
        });
      }
      VC.$('#ed-word', m).addEventListener('input', (e) => {
        const n = this.notes[this.sel];
        if (!n || n.m === null) return;
        this.snapshot();
        n.w = e.target.value.trim();
        this.render(true);
      });
      VC.$('#ed-ins', m).addEventListener('click', () => this.insert());
      VC.$('#ed-del', m).addEventListener('click', () => this.remove());
      VC.$('#ed-undo', m).addEventListener('click', () => this.doUndo());
      VC.$('#ed-listen', m).addEventListener('click', () => this.listen());
      const orig = VC.$('#ed-orig', m);
      if (orig) orig.addEventListener('click', () => this.listenOriginal());
      VC.$('#ed-cancel', m).addEventListener('click', () => this.close());
      VC.$('#ed-save', m).addEventListener('click', () => {
        this.stopPreview();
        const s = S.normalize(this.s);
        this.close(true);
        this.opts.onSave(s);
      });
      VC.$('#ed-body', m).addEventListener('click', (e) => {
        const n = e.target.closest('.jp-n');
        if (!n || n.classList.contains('ghost')) return;
        const row = n.closest('.jp-row');
        if (row && Number(row.dataset.p) !== this.p) this.setPart(Number(row.dataset.p), Number(n.dataset.i));
        else {
          this.sel = Number(n.dataset.i);
          this.render(true);
        }
      });
      this.onKey = (e) => this.key(e);
      document.addEventListener('keydown', this.onKey, true);
    }

    close(saved) {
      this.stopPreview();
      if (this.origPlayed && this.app.teach.player.playing) this.app.teach.toggle();
      this.origPlayed = false;
      document.removeEventListener('keydown', this.onKey, true);
      const m = VC.$('#modal');
      m.hidden = true;
      m.innerHTML = '';
      if (!saved && this.opts.onCancel) this.opts.onCancel();
    }

    key(e) {
      if (VC.$('#modal').hidden || !VC.$('.editor')) return;
      const typing = VC.isTyping();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (typing && document.activeElement.id !== 'ed-word') return;
        e.preventDefault();
        e.stopPropagation();
        this.doUndo();
        return;
      }
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (typing) document.activeElement.blur();
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key;
      let used = true;
      if (/^[0-7]$/.test(k)) this.setDegree(Number(k));
      else if (k === 'ArrowLeft') this.select(this.sel - 1);
      else if (k === 'ArrowRight') this.select(this.sel + 1);
      else if (k === 'ArrowUp') this.shift(12);
      else if (k === 'ArrowDown') this.shift(-12);
      else if (k === 'Backspace' || k === 'Delete') this.remove();
      else if (k === 'Enter') this.insert();
      else if (k === ' ') this.listen();
      else used = false;
      if (used) {
        e.preventDefault();
        e.stopPropagation();
      }
    }

    // Notes of the part being edited (part 0 is s.notes).
    get notes() {
      return S.partList(this.s)[this.p].notes;
    }

    setPart(k, sel) {
      this.p = VC.clamp(k, 0, S.partList(this.s).length - 1);
      this.sel = Math.min(sel, this.notes.length - 1);
      this.render();
    }

    snapshot() {
      this.undo.push(JSON.stringify(this.s));
      if (this.undo.length > 80) this.undo.shift();
      this.dirty = true;
    }

    edit(fn) {
      this.snapshot();
      fn();
      this.renderProps();
      this.render();
    }

    doUndo() {
      const prev = this.undo.pop();
      if (!prev) return;
      this.s = JSON.parse(prev);
      this.p = Math.min(this.p, S.partList(this.s).length - 1);
      this.sel = Math.min(this.sel, this.notes.length - 1);
      this.renderProps();
      this.render();
    }

    select(i) {
      if (!this.notes.length) return;
      this.sel = VC.clamp(i, 0, this.notes.length - 1);
      this.render(true);
    }

    ripple(from, delta) {
      for (let i = from; i < this.notes.length; i++) this.notes[i].b += delta;
    }

    setDegree(k) {
      const n = this.notes[this.sel];
      if (!n) return;
      this.snapshot();
      if (k === 0) {
        n.m = null;
        n.w = '';
      } else {
        let oct = 0;
        if (n.m !== null) oct = S.degree(this.s, n.m).oct;
        else {
          const prev = this.notes.slice(0, this.sel).reverse().find((x) => x.m !== null);
          if (prev) {
            const base = this.s.doMidi + MAJOR[k - 1];
            oct = Math.round((prev.m - base) / 12);
          }
        }
        n.m = this.s.doMidi + MAJOR[k - 1] + 12 * oct;
      }
      this.render();
      this.blip(n);
    }

    shift(semis) {
      const n = this.notes[this.sel];
      if (!n || n.m === null) return;
      this.snapshot();
      n.m = VC.clamp(n.m + semis, 36, 96);
      this.render();
      this.blip(n);
    }

    setDur(d) {
      const n = this.notes[this.sel];
      if (!n) return;
      this.snapshot();
      this.ripple(this.sel + 1, d - n.d);
      n.d = d;
      this.render();
    }

    insert() {
      const n = this.notes[this.sel];
      this.snapshot();
      const b = n ? n.b + n.d : 0;
      const d = n ? Math.min(n.d, 1) : 1;
      const note = { b, d, m: n ? n.m : this.s.doMidi, w: '' };
      this.ripple(this.sel + 1, d);
      this.notes.splice(this.sel + 1, 0, note);
      this.sel++;
      this.render();
    }

    remove() {
      const n = this.notes[this.sel];
      if (!n || this.notes.length <= 1) return;
      this.snapshot();
      this.notes.splice(this.sel, 1);
      this.ripple(this.sel, -n.d);
      this.sel = Math.min(this.sel, this.notes.length - 1);
      this.render();
    }

    renderProps() {
      VC.$('#ed-key').value = String(this.s.keyPc);
      VC.$('#ed-time').value = String(Math.max(0, TIMES.findIndex((t) => t[0] === this.s.time[0] && t[1] === this.s.time[1])));
      VC.$('#ed-bpm').value = String(Math.round(this.s.bpm));
      VC.$('#ed-b0').innerHTML = `${S.secOf(this.s, 0).toFixed(2)}<small>秒（原曲）</small>`;
    }

    render(selOnly) {
      const body = VC.$('#ed-body');
      const s = this.s;
      if (!selOnly) {
        const top = body.scrollTop;
        const phrases = S.phrases(s, this.opts.lines);
        body.innerHTML = phrases.map((p, k) => `<div class="ed-sys"><div class="ed-num">${k + 1}</div>${VC.Jianpu.systemHtml(s, p.b0, p.b1, { final: k === phrases.length - 1, parts: true })}</div>`).join('')
          || '<div class="empty">曲谱里还没有音符</div>';
        const size = VC.clamp(Math.floor((body.clientHeight / 2 - 32) / 3.6), 24, 42);
        VC.$$('.jp-sys', body).forEach((sys) => {
          sys.style.setProperty('--jp', `${size}px`);
          sys.classList.toggle('wrap', sys.scrollWidth > sys.clientWidth + 1);
          VC.Jianpu.drawArcs(s, sys);
        });
        body.scrollTop = top;
      }
      const multi = S.multi(s);
      VC.$$('.jp-row', body).forEach((r) => r.classList.toggle('dim', Number(r.dataset.p) !== this.p));
      VC.$$('#ed-parts button').forEach((b) => b.classList.toggle('on', Number(b.dataset.p) === this.p));
      VC.$$('.jp-n', body).forEach((el) => {
        const row = multi && el.closest('.jp-row');
        el.classList.toggle('sel', Number(el.dataset.i) === this.sel && (!row || Number(row.dataset.p) === this.p));
      });
      const selEl = VC.$('.jp-n.sel', body);
      if (selEl) {
        const r = selEl.getBoundingClientRect();
        const br = body.getBoundingClientRect();
        if (r.top < br.top || r.bottom > br.bottom) body.scrollTop += r.top - br.top - br.height / 3;
      }
      const n = this.notes[this.sel];
      const word = VC.$('#ed-word');
      if (document.activeElement !== word) word.value = n && n.w ? n.w : '';
      word.disabled = !n || n.m === null;
      VC.$$('[data-dur]').forEach((b) => b.classList.toggle('on', !!n && Math.abs(Number(b.dataset.dur) - n.d) < 1e-6));
      if (!n) {
        VC.$('#ed-info').textContent = '';
        return;
      }
      const bar = S.barLen(s);
      const barNo = Math.floor(n.b / bar + 1e-6);
      const beatNo = (n.b - barNo * bar) / (4 / s.time[1]) + 1;
      const what = n.m === null ? '休止' : `${S.degree(s, n.m).acc}${S.degree(s, n.m).n}（${VC.noteName(n.m)}）`;
      VC.$('#ed-info').textContent = `${multi ? `${S.partList(s)[this.p].name} · ` : ''}第 ${this.sel + 1} / ${this.notes.length} 个 · 第 ${barNo + 1} 小节第 ${+beatNo.toFixed(2)} 拍 · ${what} · ${n.d} 拍 · 原曲 ${S.secOf(s, n.b).toFixed(2)} 秒`;
    }

    ensurePiano() {
      if (!this.piano) this.piano = new VC.Piano();
      return this.piano;
    }

    async blip(n) {
      if (!n || n.m === null) return;
      const p = this.ensurePiano();
      await p.resume();
      await p.load([n.m]);
      p.play(n.m, p.ctx.currentTime + 0.02, 0.45, 0.7);
    }

    // Plays the selected note's sentence on the piano, from the selected note, highlighting as it goes.
    async listen() {
      if (this.preview) {
        this.stopPreview();
        return;
      }
      const s = this.s;
      const start = this.notes[this.sel];
      if (!start) return;
      const ph = S.phrases(s, this.opts.lines).find((p) => start.b >= p.b0 - 1e-6 && start.b < p.b1 - 1e-6);
      const end = ph ? ph.b1 : start.b + 8;
      const inRange = (n) => n.b >= start.b - 1e-6 && n.b < end - 1e-6;
      const notes = this.notes.filter(inRange);
      const others = S.partList(s).filter((pt, k) => k !== this.p).map((pt) => pt.notes.filter(inRange));
      const p = this.ensurePiano();
      await p.resume();
      await p.load(notes.concat.apply(notes, others).filter((n) => n.m !== null).map((n) => n.m));
      const t0 = p.ctx.currentTime + 0.08;
      const spb = 60 / s.bpm;
      const play = (list, v) => list.forEach((n) => {
        if (n.m !== null) p.play(n.m, t0 + (n.b - start.b) * spb, Math.max(0.1, n.d * spb - 0.04), v);
      });
      play(notes, 0.75);
      others.forEach((list) => play(list, 0.3));
      const idx = notes.map((n) => this.notes.indexOf(n));
      const pv = { t0, spb, notes, idx, raf: 0 };
      this.preview = pv;
      VC.$('#ed-listen').innerHTML = `${VC.icon('stop')}停止试听`;
      const step = () => {
        if (this.preview !== pv) return;
        const beat = (p.ctx.currentTime - t0) / spb + start.b;
        let cur = -1;
        notes.forEach((n, k) => {
          if (beat >= n.b && beat < n.b + n.d) cur = idx[k];
        });
        const sel = S.multi(s) ? `#ed-body .jp-row[data-p="${this.p}"] .jp-n` : '#ed-body .jp-n';
        VC.$$(sel).forEach((el) => el.classList.toggle('on', Number(el.dataset.i) === cur));
        if (beat >= end + 0.5) this.stopPreview();
        else pv.raf = requestAnimationFrame(step);
      };
      pv.raf = requestAnimationFrame(step);
    }

    listenOriginal() {
      const t = this.app.teach;
      const n = this.notes[this.sel];
      if (!n || t.status !== 'ready') return;
      if (t.player.playing) {
        t.toggle();
        return;
      }
      t.player.seek(Math.max(0, S.secOf(this.s, n.b) - 0.3));
      t.toggle();
      this.origPlayed = true;
    }

    stopPreview() {
      if (this.preview) {
        cancelAnimationFrame(this.preview.raf);
        this.preview = null;
      }
      if (this.piano) this.piano.stopAll();
      const b = VC.$('#ed-listen');
      if (b) b.innerHTML = `${VC.icon('play')}钢琴试听这句`;
      VC.$$('#ed-body .jp-n.on').forEach((el) => el.classList.remove('on'));
    }
  }

  VC.ScoreEditor = ScoreEditor;
})(window.VC);

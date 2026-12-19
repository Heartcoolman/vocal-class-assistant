'use strict';
(function (VC) {
  const RATES = [0.6, 0.7, 0.8, 0.9, 1.0];
  const PITCH_MIN = -6;
  const PITCH_MAX = 6;

  class Teach {
    constructor(app) {
      this.app = app;
      this.player = new VC.SongPlayer();
      this.song = null;
      this.lines = [];
      this.status = 'empty';
      this.lyricsMissing = false;
      this.openToken = 0;
      this.dragging = false;
      this.dragPos = 0;
      this.lastIdx = null;
      this.lastCount = null;
      this.lastSec = -1;
      this.lastPlaying = null;
      this.score = null;
      this.scoreError = null;
      this.phrases = [];
      this.view = 'lyrics';
      this.scorePiano = new VC.Accomp.ScorePiano(this.player);
      this.coach = new VC.PhraseCoach(this);
      this.jpPhrase = null;
      this.jpNote = null;
      this.shownFocus = null;
    }

    init() {
      if (this.app.info.cpus <= 2) this.player.preset = 'cheaper';
      this.player.onEnded = () => this.renderPlay();
      this.player.onAutoStop = () => this.renderPlay();
      VC.$('#btn-phrase').innerHTML = `${VC.icon('split')}分句教学`;
      VC.$('#btn-tools').innerHTML = `${VC.icon('tools')}曲谱与工具`;
      VC.$('#btn-phrase').addEventListener('click', () => this.coach.setOn(!this.coach.on));
      VC.$('#btn-tools').addEventListener('click', () => this.app.tools.open(this.song));
      VC.$$('#seg-view button').forEach((b) => b.addEventListener('click', () => this.setView(b.dataset.view)));
      VC.$('#seg-part').addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b) this.setPartFocus(Number(b.dataset.p));
      });
      let jpSize = '';
      new ResizeObserver(() => {
        const r = VC.$('#jp-cur');
        const k = `${r.clientWidth}x${r.clientHeight}`;
        if (k !== jpSize) {
          jpSize = k;
          this.renderJianpu(true);
        }
      }).observe(VC.$('#jp-view'));
      this.coach.init();
      VC.$('#btn-restart').innerHTML = VC.icon('restart');
      VC.$('#btn-full').innerHTML = VC.icon('full');
      VC.$('#btn-reset').innerHTML = `${VC.icon('reset')}还原`;
      VC.$('#pitch-down').innerHTML = VC.icon('minus');
      VC.$('#pitch-up').innerHTML = VC.icon('plus');
      VC.$('#btn-play').addEventListener('click', () => this.toggle());
      VC.$('#btn-restart').addEventListener('click', () => this.restart());
      VC.$('#btn-full').addEventListener('click', () => this.app.toggleFullscreen());
      VC.$('#btn-reset').addEventListener('click', () => this.resetTempoPitch());
      VC.$('#pitch-down').addEventListener('click', () => this.setSemitones(this.player.semitones - 1));
      VC.$('#pitch-up').addEventListener('click', () => this.setSemitones(this.player.semitones + 1));
      const rateBox = VC.$('#seg-rate');
      RATES.forEach((r) => {
        const b = document.createElement('button');
        b.dataset.rate = r;
        b.textContent = `${r.toFixed(1)}×`;
        b.addEventListener('click', () => this.setRate(r));
        rateBox.appendChild(b);
      });
      this.bindSeek();
      this.bindDrop();
      window.addEventListener('resize', () => this.fitLyrics());
      this.renderEmpty();
      const frame = () => {
        requestAnimationFrame(frame);
        this.frame();
      };
      requestAnimationFrame(frame);
    }

    // ---------- opening ----------
    async open(song) {
      const token = ++this.openToken;
      this.song = song;
      this.lines = [];
      this.lyricsMissing = false;
      this.score = null;
      this.scoreError = null;
      this.phrases = [];
      this.coach.setOn(false);
      this.status = 'loading';
      this.app.store.prefs.lastSong = song.id;
      this.app.save();
      this.renderHeader();
      this.showMsg('<div class="spinner"></div><div>正在加载歌曲……</div>');
      this.warmUpRender();
      this.clearLyrics();
      await this.player.close();
      const st = song.settings || (song.settings = { rate: 1, semitones: 0, track: 0 });
      this.player.rate = RATES.indexOf(st.rate) >= 0 ? st.rate : 1;
      this.player.semitones = VC.clamp(st.semitones | 0, PITCH_MIN, PITCH_MAX);
      this.player.track = VC.clamp(st.track | 0, 0, song.tracks.length - 1);
      this.player.virtualTracks = 0;
      this.renderControls();

      const exists = await window.api.exists(song.tracks.map((t) => t.path));
      if (token !== this.openToken) return;
      const missing = exists.map((ok, i) => (ok ? -1 : i)).filter((i) => i >= 0);
      if (missing.length) {
        this.status = 'missing';
        this.renderMissing(missing);
        this.app.library.render();
        return;
      }
      try {
        const files = await Promise.all(song.tracks.map((t) => window.api.readFile(t.path)));
        if (token !== this.openToken) return;
        await this.loadLyrics(song);
        if (token !== this.openToken) return;
        await this.loadScore(song);
        if (token !== this.openToken) return;
        this.player.virtualTracks = this.score ? 1 : 0;
        this.player.track = VC.clamp(st.track | 0, 0, song.tracks.length - 1 + this.player.virtualTracks);
        const ok = await this.player.load(files.map(VC.bytesToArrayBuffer));
        if (!ok || token !== this.openToken) return;
        if (this.score) await this.scorePiano.attach(this.score, this.pianoParts());
        if (token !== this.openToken) return;
      } catch (e) {
        if (token !== this.openToken) return;
        this.status = 'error';
        const idx = e && typeof e.trackIndex === 'number' ? e.trackIndex : 0;
        this.showMsg(`<div>无法播放「${VC.esc(song.tracks[idx].label)}」音轨</div><div class="sub">${VC.esc(song.tracks[idx].path)}<br>文件可能已损坏，或不是 MP3 / WAV / M4A 格式。</div><div class="actions"><button class="btn btn-primary" data-reselect="${idx}">${VC.icon('folder')}重新选择文件</button></div>`);
        return;
      }
      this.status = 'ready';
      this.hideMsg();
      this.lastIdx = null;
      this.view = this.score && st.view === 'jianpu' ? 'jianpu' : 'lyrics';
      this.renderHeader();
      this.shownFocus = this.focus();
      this.applyPiano();
      this.renderView();
      this.renderControls();
      this.renderTicks();
      this.renderLyrics(true);
      this.app.renderNowPlaying();
    }

    async loadLyrics(song) {
      this.lines = [];
      this.lyricsMissing = false;
      if (!song.lyrics) return;
      const ok = (await window.api.exists([song.lyrics]))[0];
      if (!ok) {
        this.lyricsMissing = true;
        return;
      }
      const u8 = await window.api.readFile(song.lyrics);
      this.lines = VC.parseLRC(VC.decodeText(u8));
    }

    async attachLyrics(path) {
      if (!this.song || !path) return;
      this.song.lyrics = path;
      this.app.save();
      await this.loadLyrics(this.song);
      if (this.score) this.phrases = VC.Score.phrases(this.score, this.lines);
      this.lastIdx = null;
      this.renderView();
      this.renderHeader();
      this.renderTicks();
      this.renderLyrics(true);
      this.app.library.render();
      VC.toast(this.lines.length ? `已关联歌词，共 ${this.lines.filter((l) => l.text).length} 句` : '这个文件里没有读到带时间的歌词');
    }

    async loadScore(song) {
      this.score = null;
      this.scoreError = null;
      this.phrases = [];
      if (!song.score) return;
      try {
        if (!(await window.api.exists([song.score]))[0]) throw new Error('曲谱文件找不到了');
        const u8 = await window.api.readFile(song.score);
        this.score = VC.Score.normalize(JSON.parse(VC.decodeText(u8)));
      } catch (e) {
        this.scoreError = e.message || '曲谱文件无法读取';
        return;
      }
      this.phrases = VC.Score.phrases(this.score, this.lines);
    }

    // Saves a score for the current song (user copy in the data folder) and applies it at once.
    async setScore(score) {
      const song = this.song;
      if (!song) return;
      if (score) {
        const bytes = new TextEncoder().encode(JSON.stringify(score));
        song.score = await window.api.writeUserFile(`scores/${song.id}.json`, bytes);
      } else song.score = null;
      this.app.save();
      this.app.library.render();
      const hadPiano = this.player.virtualTracks > 0;
      this.score = score ? VC.Score.normalize(score) : null;
      this.scoreError = null;
      this.phrases = this.score ? VC.Score.phrases(this.score, this.lines) : [];
      if (!this.score) {
        if (this.view === 'jianpu') this.view = 'lyrics';
        if (this.player.track >= song.tracks.length) this.player.setTrack(0);
        this.player.virtualTracks = 0;
      } else {
        this.player.virtualTracks = 1;
        if (!hadPiano || !this.scorePiano.ready) await this.scorePiano.attach(this.score, this.pianoParts());
        else this.scorePiano.setScore(this.score, this.pianoParts());
      }
      this.shownFocus = this.focus();
      this.applyPiano();
      this.persist();
      this.renderHeader();
      this.renderView();
      this.renderControls();
    }

    pianoParts() {
      const st = (this.song && this.song.settings) || {};
      return st.pianoParts || 'both';
    }

    // Part the class is working on (-1 = all): the group's part while 分组轮唱 runs, else the chosen part.
    focus() {
      const sc = this.score;
      if (!VC.Score.multi(sc)) return -1;
      const n = VC.Score.partList(sc).length;
      const r = this.coach.rotationFocus(this.coach.pass);
      if (r !== null) return r;
      const f = this.song.settings && this.song.settings.partFocus;
      return typeof f === 'number' && f >= 0 && f < n ? f : -1;
    }

    pianoOpts(focus) {
      const only = !!(this.song.settings && this.song.settings.partOnly);
      return VC.Score.multi(this.score) ? { focus, only } : undefined;
    }

    setPartFocus(k) {
      if (!this.song) return;
      this.song.settings = Object.assign({}, this.song.settings, { partFocus: k });
      this.app.save();
      this.applyFocus();
      this.renderControls();
    }

    // Re-applies the focused part to the score view and the piano when it changed.
    applyFocus() {
      const f = this.focus();
      this.applyPiano();
      if (f === this.shownFocus) return;
      this.shownFocus = f;
      this.renderParts();
      this.renderJianpu(true);
    }

    // The coming pass of 分组轮唱 starts at AudioContext time `at`: switch the piano there, not when it is heard.
    queueFocus(at, f) {
      const sp = this.scorePiano;
      if (!this.score || !sp.ready || !sp.level || !VC.Score.multi(this.score)) return;
      const [parts, opts] = this.pianoPlan(f);
      if (sp.wants(parts, opts)) sp.queue(at, parts, opts);
    }

    pianoPlan(f) {
      if (this.isPianoTrack()) return [this.pianoParts(), this.pianoOpts(f)];
      return ['mel', VC.Score.multi(this.score) ? { focus: f, only: true } : undefined];
    }

    renderParts() {
      const box = VC.$('#seg-part');
      const multi = VC.Score.multi(this.score);
      box.hidden = !multi;
      if (!multi) return;
      const names = ['全部'].concat(VC.Score.partList(this.score).map((p) => p.name));
      const sig = names.join('|');
      if (box.dataset.sig !== sig) {
        box.dataset.sig = sig;
        box.innerHTML = names.map((n, i) => `<button data-p="${i - 1}">${VC.esc(n)}</button>`).join('');
      }
      const f = this.focus();
      VC.$$('button', box).forEach((b) => b.classList.toggle('on', Number(b.dataset.p) === f));
    }

    pianoGuide() {
      return !!(this.song && this.song.settings && this.song.settings.pianoGuide);
    }

    isPianoTrack() {
      return !!this.song && this.player.track >= this.song.tracks.length;
    }

    // Piano is the whole sound on the 钢琴 track, or a quieter melody guide over an audio track.
    applyPiano() {
      const sp = this.scorePiano;
      if (!this.score || !sp.ready) {
        sp.setLevel(0);
        return;
      }
      const piano = this.isPianoTrack();
      if (piano || this.pianoGuide()) {
        const [parts, opts] = this.pianoPlan(this.focus());
        if (sp.wants(parts, opts)) sp.setScore(this.score, parts, opts);
        sp.setLevel(piano ? 0.95 : 0.7);
      } else sp.setLevel(0);
    }

    setPianoOption(key, value) {
      if (!this.song) return;
      this.song.settings = Object.assign({}, this.song.settings, { [key]: value });
      this.app.save();
      this.applyPiano();
      this.renderControls();
    }

    pianoMenu(anchor) {
      const parts = this.pianoParts();
      const guide = this.pianoGuide();
      const opt = (v, label, sub) => `<button class="menu-item${parts === v ? ' on' : ''}" data-parts="${v}"><b>${label}</b><small>${sub}</small></button>`;
      VC.popover(anchor, `<div class="menu-title">钢琴音轨弹什么</div>
        ${opt('mel', '只弹旋律', '适合学唱旋律、听准音高')}
        ${opt('both', '旋律 + 伴奏', '左手和弦伴奏，右手旋律')}
        ${opt('acc', '只弹伴奏', '孩子自己唱旋律')}
        <div class="menu-sep"></div>
        <label class="switch menu-switch"><span>播放原唱 / 伴奏时，叠加钢琴旋律</span><input type="checkbox" id="pm-guide"${guide ? ' checked' : ''}><i></i></label>${this.partMenu()}`, (box, close) => {
        VC.$$('[data-parts]', box).forEach((b) => b.addEventListener('click', () => {
          this.setPianoOption('pianoParts', b.dataset.parts);
          if (!this.isPianoTrack()) this.setTrack(this.song.tracks.length);
          close();
        }));
        VC.$('#pm-guide', box).addEventListener('change', (e) => this.setPianoOption('pianoGuide', e.target.checked));
        const only = VC.$('#pm-only', box);
        if (only) only.addEventListener('change', (e) => this.setPianoOption('partOnly', e.target.checked));
        VC.$$('[data-focus]', box).forEach((b) => b.addEventListener('click', () => {
          this.setPartFocus(Number(b.dataset.focus));
          close();
        }));
      });
    }

    partMenu() {
      if (!VC.Score.multi(this.score)) return '';
      const f = this.focus();
      const only = !!this.song.settings.partOnly;
      const items = ['全部声部'].concat(VC.Score.partList(this.score).map((p) => p.name))
        .map((n, i) => `<button class="menu-item${f === i - 1 ? ' on' : ''}" data-focus="${i - 1}"><b>${VC.esc(n)}</b></button>`).join('');
      return `<div class="menu-sep"></div><div class="menu-title">练哪个声部</div>${items}
        <label class="switch menu-switch"><span>只弹所选声部（关闭时其他声部轻声陪衬）</span><input type="checkbox" id="pm-only"${only ? ' checked' : ''}><i></i></label>`;
    }

    setView(v) {
      if (v === 'jianpu' && !this.score) return;
      this.view = v;
      this.persist();
      this.renderView();
    }

    renderView() {
      const jp = this.view === 'jianpu' && !!this.score;
      VC.$('#stage').classList.toggle('view-jianpu', jp);
      VC.$('#jp-view').hidden = !jp;
      VC.$('#seg-view').hidden = !this.score;
      VC.$$('#seg-view button').forEach((b) => b.classList.toggle('on', b.dataset.view === (jp ? 'jianpu' : 'lyrics')));
      this.renderHeaderActions();
      this.lastIdx = null;
      this.renderJianpu(true);
      this.renderLyrics(true);
    }

    renderHeaderActions() {
      const ready = this.status === 'ready';
      const ph = VC.$('#btn-phrase');
      ph.classList.toggle('on', this.coach.on);
      ph.disabled = !ready || !this.coach.available();
      VC.$('#btn-tools').disabled = !this.song;
    }

    renderJianpu(force) {
      const sc = this.score;
      if (!sc || this.view !== 'jianpu' || this.app.page !== 'teach') return;
      const pos = this.dragging ? this.dragPos : this.player.position();
      const beat = VC.Score.beatOf(sc, pos);
      const ph = this.phrases;
      let k = 0;
      while (k + 1 < ph.length && ph[k + 1].b0 <= beat + 1e-6) k++;
      const cur = VC.$('#jp-cur');
      if (force || k !== this.jpPhrase) {
        this.jpPhrase = k;
        this.jpNote = null;
        const last = k === ph.length - 1;
        cur.innerHTML = ph[k] ? VC.Jianpu.systemHtml(sc, ph[k].b0, ph[k].b1, { final: last, parts: true }) : '';
        VC.$('#jp-next').innerHTML = ph[k + 1] ? VC.Jianpu.systemHtml(sc, ph[k + 1].b0, ph[k + 1].b1, { final: k + 1 === ph.length - 1, parts: true }) : '';
        const f = this.focus();
        VC.$$('#jp-view .jp-row').forEach((r) => r.classList.toggle('dim', f >= 0 && Number(r.dataset.p) !== f));
        [[cur, 92, 30, 20], [VC.$('#jp-next'), 58, 24, 18]].forEach(([box, max, min, floor]) => {
          const sys = box.querySelector('.jp-sys');
          if (!sys) return;
          const h = box.clientHeight;
          let size = VC.Jianpu.fit(sys, Math.max(min, Math.min(max, Math.floor(h / 3.4))), min);
          while (sys.offsetHeight > h && size > floor) {
            size -= 2;
            sys.style.setProperty('--jp', `${size}px`);
            sys.classList.toggle('wrap', sys.scrollWidth > sys.clientWidth + 1);
          }
          sys.style.visibility = sys.offsetHeight > h + 2 ? 'hidden' : '';
          VC.Jianpu.drawArcs(sc, sys);
        });
      }
      const semis = this.player.semitones;
      const meta = `${VC.Score.timeLabel(sc)}　♩ = ${Math.round(sc.bpm * this.player.rate)}`;
      const key = VC.Score.keyLabel(sc, semis);
      if (VC.$('#jp-key').textContent !== key) VC.$('#jp-key').textContent = key;
      if (VC.$('#jp-meta').textContent !== meta) VC.$('#jp-meta').textContent = meta;
      const status = ph.length && beat < ph[0].b0 ? '前奏' : `${k + 1} / ${ph.length} 句`;
      if (VC.$('#jp-status').textContent !== status) VC.$('#jp-status').textContent = status;
      const multi = VC.Score.multi(sc);
      const state = VC.Score.partList(sc).map((p, k) => {
        const v = VC.Score.view(sc, k);
        let ni = VC.Score.noteAt(v, beat);
        if (ni >= 0 && v.notes[ni].m === null) ni = -1;
        return { v, ni, started: v.notes.length && beat >= v.notes[0].b ? ni : -2 };
      });
      const sig = state.map((x) => x.started).join(',');
      if (force || sig !== this.jpNote) {
        this.jpNote = sig;
        const sys = cur.querySelector('.jp-sys');
        if (sys) {
          state.forEach(({ v, ni }, k) => {
            let lastStarted = -1;
            v.notes.forEach((n, i) => {
              if (n.b <= beat) lastStarted = i;
            });
            const part = multi ? k : undefined;
            VC.Jianpu.mark(sys, ni >= 0 ? ni : -1, part);
            const sel = multi ? `.jp-row[data-p="${k}"] .jp-n` : '.jp-n';
            if (ni < 0) VC.$$(sel, sys).forEach((el) => el.classList.toggle('past', v.notes.length > 0 && Number(el.dataset.i) <= lastStarted && beat >= v.notes[0].b));
          });
        }
      }
    }

    async pickLyrics() {
      const p = await window.api.openLrc();
      if (p) await this.attachLyrics(p);
    }

    async reselectTrack(i) {
      const paths = await window.api.openAudio(false);
      if (!paths.length || !this.song) return;
      this.song.tracks[i].path = paths[0];
      this.app.save();
      this.app.library.render();
      this.open(this.song);
    }

    // ---------- actions ----------
    toggle() {
      if (this.status !== 'ready') return;
      if (this.coach.skipGap()) return;
      if (!this.player.playing) {
        this.app.practice.stop();
        this.coach.beforePlay();
      } else this.coach.onUserPause();
      this.player.toggle();
      this.renderPlay();
      this.app.renderNowPlaying();
    }

    play() {
      if (this.status !== 'ready' || this.player.playing) return;
      this.toggle();
    }

    pauseForPractice() {
      if (this.player.playing) {
        this.player.pause();
        this.renderPlay();
        this.app.renderNowPlaying();
      }
    }

    restart() {
      if (this.status !== 'ready') return;
      if (this.coach.on) {
        this.coach.go(0, true);
        return;
      }
      this.player.seek(0);
      this.lastIdx = null;
      if (!this.player.playing) this.toggle();
    }

    seekBy(d) {
      if (this.status !== 'ready') return;
      this.player.seek(this.player.position() + d);
    }

    persist() {
      if (!this.song) return;
      this.song.settings = Object.assign({}, this.song.settings, { rate: this.player.rate, semitones: this.player.semitones, track: this.player.track, view: this.view });
      this.app.save();
      this.app.library.render();
    }

    setRate(r) {
      this.player.setRate(r);
      this.persist();
      this.renderControls();
    }

    setSemitones(s) {
      s = VC.clamp(s, PITCH_MIN, PITCH_MAX);
      if (s === this.player.semitones) return;
      this.player.setSemitones(s);
      this.persist();
      this.renderControls();
    }

    setTrack(i) {
      this.player.setTrack(i);
      const t = this.song && this.song.tracks[i];
      const k = t && this.score ? VC.Score.partIndex(this.score, t.part) : -1;
      if (k >= 0) this.song.settings = Object.assign({}, this.song.settings, { partFocus: k });
      this.applyFocus();
      this.persist();
      this.renderControls();
    }

    resetTempoPitch() {
      this.player.rate = 1;
      this.player.semitones = 0;
      this.player.setRate(1);
      this.persist();
      this.renderControls();
    }

    // ---------- rendering ----------
    // The first glowing, animated lyric needs GPU shaders that the system compiles on first use
    // (about 0.2 s after a fresh install). Draw one nearly invisible copy under the loading overlay so
    // that this happens while the song loads, not when the first line should appear.
    warmUpRender() {
      if (this.warmed) return;
      this.warmed = true;
      const el = document.createElement('div');
      el.className = 'lyric lyric-cur enter render-warmup';
      el.textContent = '欢迎走进声乐课堂开心';
      VC.$('#stage').appendChild(el);
      setTimeout(() => el.remove(), 1500);
    }

    showMsg(html) {
      const m = VC.$('#stage-msg');
      m.innerHTML = html;
      m.hidden = false;
      VC.$$('[data-reselect]', m).forEach((b) => b.addEventListener('click', () => this.reselectTrack(Number(b.dataset.reselect))));
      VC.$$('[data-go]', m).forEach((b) => b.addEventListener('click', () => this.app.go(b.dataset.go)));
    }

    hideMsg() {
      VC.$('#stage-msg').hidden = true;
    }

    clearLyrics() {
      VC.$('#ly-prev').textContent = '';
      VC.$('#ly-cur').textContent = '';
      VC.$('#ly-next').textContent = '';
      VC.$('#ly-bar').parentNode.classList.add('off');
    }

    renderEmpty() {
      VC.$('#teach-title').textContent = '还没有选择歌曲';
      VC.$('#teach-sub').textContent = '';
      VC.$('#teach-badges').innerHTML = '';
      this.renderControls();
      this.showMsg(`<div>请先在「我的曲库」里选一首歌</div><div class="actions"><button class="btn btn-primary" data-go="library">打开我的曲库</button></div>`);
    }

    renderMissing(missing) {
      const song = this.song;
      const rows = missing.map((i) => `<div class="sub">「${VC.esc(song.tracks[i].label)}」：${VC.esc(song.tracks[i].path)}</div>`).join('');
      const btns = missing.map((i) => `<button class="btn btn-primary" data-reselect="${i}">${VC.icon('folder')}重新选择「${VC.esc(song.tracks[i].label)}」文件</button>`).join('');
      this.showMsg(`<div>找不到这首歌的音频文件</div>${rows}<div class="sub">文件可能被移动、改名或删除了。</div><div class="actions">${btns}<button class="btn" data-go="library">返回曲库</button></div>`);
    }

    renderHeader() {
      const song = this.song;
      if (!song) return;
      VC.$('#teach-title').textContent = song.title;
      VC.$('#teach-sub').textContent = [song.artist, song.category].filter(Boolean).join(' · ');
      const badges = song.tracks.map((t) => `<span class="badge">${VC.esc(VC.trackName(t))}${t.note ? `：${VC.esc(t.note)}` : ''}</span>`);
      if (this.lyricsMissing) badges.push('<span class="badge warn">歌词文件失效</span>');
      if (this.score) badges.push(`<span class="badge">${this.score.source === 'ai' ? 'AI 曲谱' : '有曲谱'}</span>`);
      if (VC.Score.multi(this.score)) badges.push(`<span class="badge">${VC.Score.partList(this.score).length} 个声部</span>`);
      if (this.scoreError) badges.push(`<span class="badge warn">${VC.esc(this.scoreError)}</span>`);
      VC.$('#teach-badges').innerHTML = badges.join('');
    }

    renderControls() {
      const p = this.player;
      const song = this.song;
      const ready = this.status === 'ready';
      const tracks = song ? song.tracks.map(VC.trackName) : [];
      if (song && this.score && ready) tracks.push('钢琴');
      VC.$('#grp-track').hidden = tracks.length < 2;
      const seg = VC.$('#seg-track');
      if (seg.dataset.sig !== tracks.join('|')) {
        seg.dataset.sig = tracks.join('|');
        seg.innerHTML = '';
        tracks.forEach((label, i) => {
          const b = document.createElement('button');
          const piano = song && i === song.tracks.length;
          b.innerHTML = piano ? `${VC.esc(label)}<span class="caret"></span>` : VC.esc(label);
          if (piano) b.dataset.piano = '1';
          b.addEventListener('click', () => {
            if (piano && this.isPianoTrack()) this.pianoMenu(b);
            else this.setTrack(i);
          });
          seg.appendChild(b);
        });
      }
      VC.$$('button', seg).forEach((b, i) => b.classList.toggle('on', i === p.track));
      VC.$$('#seg-rate button').forEach((b) => b.classList.toggle('on', Number(b.dataset.rate) === p.rate));
      const st = p.semitones;
      const pv = VC.$('#pitch-val');
      pv.innerHTML = st === 0 ? '原调' : `${st > 0 ? '+' : '−'}${Math.abs(st)}<small>${st > 0 ? '升' : '降'} ${Math.abs(st)} 个半音</small>`;
      pv.classList.toggle('changed', st !== 0);
      VC.$('#pitch-down').disabled = st <= PITCH_MIN;
      VC.$('#pitch-up').disabled = st >= PITCH_MAX;
      VC.$('#btn-reset').disabled = p.rate === 1 && st === 0;
      ['#btn-play', '#btn-restart'].forEach((s) => {
        VC.$(s).disabled = !ready;
      });
      VC.$('#t-dur').textContent = VC.fmtTime(p.duration);
      const pb = VC.$('[data-piano]', seg);
      if (pb) pb.title = this.isPianoTrack() ? '再点一次选择钢琴弹奏内容' : '用钢琴按曲谱弹奏';
      seg.classList.toggle('guide', this.pianoGuide() && !this.isPianoTrack() && !!this.score);
      this.renderParts();
      this.renderHeaderActions();
      this.renderPlay();
    }

    renderPlay() {
      const playing = this.player.playing;
      this.lastPlaying = playing;
      VC.$('#btn-play').innerHTML = VC.icon(playing ? 'pause' : 'play');
    }

    renderTicks() {
      const box = VC.$('#seek-ticks');
      const d = this.player.duration;
      box.innerHTML = d ? this.lines.filter((l) => l.text).map((l) => `<i style="left:${(l.t / d) * 100}%"></i>`).join('') : '';
    }

    renderLyrics(force) {
      const pos = this.dragging ? this.dragPos : this.player.position();
      const lines = this.lines;
      const cur = VC.$('#ly-cur');
      const bar = VC.$('#ly-bar');
      if (!lines.length) {
        if (force || this.lastIdx !== 'none') {
          this.lastIdx = 'none';
          VC.$('#ly-prev').textContent = '';
          VC.$('#ly-next').innerHTML = '';
          cur.className = 'lyric lyric-cur';
          cur.innerHTML = `<div class="no-lyrics"><div class="big">${this.lyricsMissing ? '歌词文件找不到了' : '这首歌还没有歌词'}</div><div class="no-lyrics-acts"><button class="btn btn-primary" id="btn-find-lrc">${VC.icon('search')}联网搜歌词</button>${VC.recognizeLyrics && this.song && this.song.tracks.length ? `<button class="btn" id="btn-asr-lrc">${VC.icon('mic')}识别歌声</button>` : ''}<button class="btn" id="btn-pick-lrc">${VC.icon('lyrics')}${this.lyricsMissing ? '重新选择 LRC 歌词' : '导入 LRC 歌词'}</button></div></div>`;
          VC.$('#btn-pick-lrc').addEventListener('click', () => this.pickLyrics());
          VC.$('#btn-find-lrc').addEventListener('click', () => this.app.tools.findLyrics(this.song));
          const asrBtn = VC.$('#btn-asr-lrc');
          if (asrBtn) asrBtn.addEventListener('click', () => this.app.tools.findLyrics(this.song, { autoRecognize: true }));
          bar.parentNode.classList.add('off');
        }
        return;
      }
      const idx = VC.lyricIndexAt(lines, pos);
      let count = null;
      if (idx === -1) {
        const remain = (lines[0].t - pos) / this.player.rate;
        if (this.player.playing && remain <= 3.5) count = Math.max(1, Math.ceil(remain));
      }
      if (force || idx !== this.lastIdx || count !== this.lastCount) {
        const changed = idx !== this.lastIdx;
        this.lastIdx = idx;
        this.lastCount = count;
        const text = (i) => (i >= 0 && i < lines.length ? lines[i].text : '');
        VC.$('#ly-prev').textContent = text(idx - 1);
        VC.$('#ly-next').textContent = text(idx + 1);
        if (idx === -1) {
          cur.className = 'lyric lyric-cur muted';
          cur.innerHTML = `♪ 前奏 ♪${count ? `<span class="countdown">${count}</span>` : ''}`;
        } else if (!lines[idx].text) {
          cur.className = 'lyric lyric-cur muted';
          cur.textContent = idx === lines.length - 1 ? '♪ 尾奏 ♪' : '♪ 间奏 ♪';
        } else {
          cur.className = 'lyric lyric-cur';
          cur.textContent = lines[idx].text;
          if (changed) {
            void cur.offsetWidth;
            cur.classList.add('enter');
          }
        }
        this.fitLyrics();
      }
      const has = idx >= 0 && lines[idx].text;
      bar.parentNode.classList.toggle('off', !has);
      if (has) {
        const end = idx + 1 < lines.length ? lines[idx + 1].t : this.player.duration;
        bar.style.width = `${VC.clamp((pos - lines[idx].t) / Math.max(0.01, end - lines[idx].t), 0, 1) * 100}%`;
      }
    }

    // A long line shrinks to fit one row (down to 60% of its normal size), and wraps only beyond that.
    fitLyrics() {
      ['#ly-prev', '#ly-cur', '#ly-next'].forEach((sel) => {
        const el = VC.$(sel);
        el.style.fontSize = '';
        el.classList.remove('wrap');
        const range = document.createRange();
        range.selectNodeContents(el);
        const over = range.getBoundingClientRect().width / Math.max(1, el.clientWidth);
        if (over <= 1) return;
        const base = parseFloat(getComputedStyle(el).fontSize);
        el.style.fontSize = `${(base * Math.max(0.6, 0.98 / over)).toFixed(1)}px`;
        if (over * 0.6 > 0.98) el.classList.add('wrap');
      });
    }

    currentLyric() {
      const idx = VC.lyricIndexAt(this.lines, this.player.position());
      return idx >= 0 ? this.lines[idx].text : null;
    }

    frame() {
      if (this.status !== 'ready') return;
      const p = this.player;
      p.tick();
      this.scorePiano.tick();
      this.coach.frame();
      const pos = this.dragging ? this.dragPos : p.position();
      const sec = Math.floor(pos);
      if (sec !== this.lastSec) {
        this.lastSec = sec;
        VC.$('#t-cur').textContent = VC.fmtTime(pos);
      }
      const pct = p.duration ? (pos / p.duration) * 100 : 0;
      VC.$('#seek-fill').style.width = `${pct}%`;
      VC.$('#seek-thumb').style.left = `${pct}%`;
      if (this.lastPlaying !== p.playing) {
        this.renderPlay();
        this.app.renderNowPlaying();
      }
      if (this.app.page === 'teach') {
        this.renderLyrics(false);
        this.renderJianpu(false);
      }
    }

    bindSeek() {
      const seek = VC.$('#seek');
      const tip = VC.$('#seek-tip');
      let lastSent = 0;
      const posFrom = (e) => {
        const r = seek.getBoundingClientRect();
        return VC.clamp((e.clientX - r.left) / r.width, 0, 1) * this.player.duration;
      };
      const update = (e, final) => {
        this.dragPos = posFrom(e);
        tip.hidden = false;
        tip.textContent = VC.fmtTime(this.dragPos);
        tip.style.left = `${(this.dragPos / this.player.duration) * 100}%`;
        const now = performance.now();
        if (final || now - lastSent > 60) {
          lastSent = now;
          this.player.seek(this.dragPos);
        }
      };
      seek.addEventListener('pointerdown', (e) => {
        if (this.status !== 'ready' || !this.player.duration) return;
        this.dragging = true;
        try {
          seek.setPointerCapture(e.pointerId);
        } catch (err) { /* synthetic pointer */ }
        update(e, true);
      });
      seek.addEventListener('pointermove', (e) => {
        if (this.dragging) update(e, false);
      });
      const end = (e) => {
        if (!this.dragging) return;
        update(e, true);
        this.dragging = false;
        tip.hidden = true;
      };
      seek.addEventListener('pointerup', end);
      seek.addEventListener('pointercancel', end);
    }

    bindDrop() {
      const page = VC.$('#page-teach');
      page.addEventListener('dragover', (e) => e.preventDefault());
      page.addEventListener('drop', (e) => {
        e.preventDefault();
        const f = e.dataTransfer.files[0];
        if (!f || !this.song) return;
        const p = this.app.pathOf(f);
        if (/\.(lrc|txt)$/i.test(p)) this.attachLyrics(p);
        else VC.toast('请把 LRC 歌词文件拖到这里；导入歌曲请到「我的曲库」');
      });
    }
  }

  VC.Teach = Teach;
})(window.VC);

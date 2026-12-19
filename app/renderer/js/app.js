'use strict';
(function (VC) {
  const app = {
    info: null,
    store: null,
    page: null,
    dirty: false,
    fullscreen: false,

    async start() {
      this.info = await window.api.info();
      this.store = await window.api.loadStore();
      const flush = () => {
        this.dirty = false;
        return window.api.saveStore(this.store);
      };
      const deb = VC.debounce(flush, 400);
      this.save = () => {
        this.dirty = true;
        deb();
      };
      this.saveNow = flush;
      window.addEventListener('beforeunload', () => {
        if (this.dirty) window.api.saveStoreSync(this.store);
      });

      VC.$('#brand-mark').innerHTML = VC.icon('note');
      this.teach = new VC.Teach(this);
      this.library = new VC.Library(this);
      this.practice = new VC.Practice(this);
      this.tools = new VC.Tools(this);
      this.lesson = new VC.Lesson(this);
      this.teach.init();
      this.library.init();
      this.practice.init();
      this.lesson.init();

      VC.$$('#tabs .tab').forEach((t) => t.addEventListener('click', () => this.go(t.dataset.page)));
      VC.$('#now-playing').addEventListener('click', (e) => {
        if (e.target.closest('.np-btn')) this.teach.toggle();
        else this.go('teach');
      });
      document.addEventListener('keydown', (e) => this.onKey(e), true);
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') document.body.classList.add('kbd');
      });
      document.addEventListener('mousedown', () => document.body.classList.remove('kbd'));
      document.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (b && e.detail > 0) b.blur();
      });
      window.api.onFullscreen((on) => this.setFullscreenState(on));
      let idleTimer = null;
      document.addEventListener('mousemove', () => {
        document.body.classList.remove('idle');
        clearTimeout(idleTimer);
        if (this.fullscreen) idleTimer = setTimeout(() => document.body.classList.add('idle'), 3000);
      });
      document.addEventListener('dragover', (e) => e.preventDefault());
      document.addEventListener('drop', (e) => e.preventDefault());

      this.go('practice');
      if (this.info.selftest) {
        const s = document.createElement('script');
        s.src = 'js/selftest.js';
        document.body.appendChild(s);
      }
    },

    pathOf(file) {
      return file.path || window.api.pathForFile(file) || '';
    },

    go(page) {
      if (page === this.page) return;
      if (this.page === 'practice' && page !== 'practice') this.practice.stop();
      this.page = page;
      VC.$$('#tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.page === page));
      VC.$$('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${page}`));
      if (page === 'teach' && !this.teach.song) {
        const songs = this.store.songs;
        const last = songs.find((s) => s.id === this.store.prefs.lastSong) || songs.find((s) => s.builtin) || songs[0];
        if (last) this.teach.open(last);
      }
      if (page === 'teach') this.teach.renderLyrics(true);
      if (page === 'library') this.library.render();
      if (page === 'lesson') this.lesson.show();
      this.renderNowPlaying();
    },

    openSong(song) {
      this.practice.stop();
      this.go('teach');
      if (this.teach.song !== song || this.teach.status !== 'ready') this.teach.open(song);
    },

    songEdited(song, audioChanged, lyricsChanged) {
      this.library.render();
      if (this.teach.song !== song) return;
      if (audioChanged) this.teach.open(song);
      else if (lyricsChanged) this.teach.attachLyrics(song.lyrics).catch(() => {});
      else this.teach.renderHeader();
      this.teach.renderControls();
    },

    async songRemoved(song) {
      if (this.teach.song === song) {
        await this.teach.player.close();
        this.teach.song = null;
        this.teach.status = 'empty';
        this.teach.lines = [];
        this.teach.clearLyrics();
        this.teach.renderEmpty();
        this.renderNowPlaying();
      }
    },

    renderNowPlaying() {
      const np = VC.$('#now-playing');
      const t = this.teach;
      const show = this.page !== 'teach' && t.song && t.status === 'ready';
      np.hidden = !show;
      if (!show) return;
      np.innerHTML = `<button class="np-btn" title="${t.player.playing ? '暂停' : '播放'}">${VC.icon(t.player.playing ? 'pause' : 'play')}</button><span class="np-title">${VC.esc(t.song.title)}</span>`;
    },

    toggleFullscreen() {
      window.api.setFullscreen(!this.fullscreen);
    },

    setFullscreenState(on) {
      this.fullscreen = on;
      document.body.classList.toggle('fullscreen', on);
      if (!on) document.body.classList.remove('idle');
      VC.$('#btn-full').innerHTML = VC.icon(on ? 'unfull' : 'full');
      VC.$('#btn-full').title = on ? '退出全屏（Esc）' : '全屏';
    },

    onKey(e) {
      if (!VC.$('#modal').hidden) {
        if (e.key === 'Escape' && !VC.$('#modal [data-modal-lock]')) VC.$('#modal').hidden = true;
        return;
      }
      if (e.key === 'Escape' && this.fullscreen) {
        e.preventDefault();
        window.api.setFullscreen(false);
        return;
      }
      if (VC.isTyping() || e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key;
      if (key === ' ' || key === 'Spacebar') {
        e.preventDefault();
        if (this.page === 'teach') this.teach.toggle();
        else if (this.page === 'practice') this.practice.toggle();
        else if (this.teach.status === 'ready') this.teach.toggle();
        return;
      }
      if (this.page === 'teach' && this.teach.coach.on && (key === 'ArrowUp' || key === 'ArrowDown')) {
        e.preventDefault();
        this.teach.coach.go(this.teach.coach.idx + (key === 'ArrowUp' ? -1 : 1), true);
        return;
      }
      if (this.page === 'teach' && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        e.preventDefault();
        this.teach.seekBy(key === 'ArrowLeft' ? -5 : 5);
      }
    },
  };

  VC.app = app;
  app.start();
})(window.VC);

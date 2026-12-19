'use strict';
(function (VC) {
  const LABELS = ['原唱', '示范', '伴奏', '音轨'];
  const DEFAULT_CATS = ['儿歌', '流行', '民歌', '考级', '合唱', '示例', '未分类'];

  const guessLabel = (name) => {
    if (/伴奏|accomp|instrumental|inst\b|karaoke|纯音乐|消音|off\s*vocal/i.test(name)) return '伴奏';
    if (/示范|范唱|demo/i.test(name)) return '示范';
    return '原唱';
  };
  const MAX_TRACKS = 6;
  const guessPart = (name) => {
    if (/高声部|第一声部|一声部|声部[一1]|soprano/i.test(name)) return '高声部';
    if (/中声部/.test(name)) return '中声部';
    if (/低声部|第二声部|二声部|声部[二2]|alto/i.test(name)) return '低声部';
    return null;
  };

  class Library {
    constructor(app) {
      this.app = app;
      this.query = '';
      this.cat = '全部';
      this.missing = {};
    }

    get songs() {
      return this.app.store.songs;
    }

    init() {
      VC.$('#search-icon').innerHTML = VC.icon('search');
      VC.$('#lib-import').innerHTML = `${VC.icon('add')}导入歌曲`;
      VC.$('#lib-import').addEventListener('click', () => this.pickAndImport());
      const search = VC.$('#lib-search');
      search.addEventListener('input', () => {
        this.query = search.value.trim();
        this.render();
      });
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          search.value = '';
          this.query = '';
          this.render();
          search.blur();
        }
      });
      this.bindDrop();
      this.checkFiles();
    }

    async checkFiles() {
      const paths = [];
      this.songs.forEach((s) => s.tracks.forEach((t) => paths.push(t.path)));
      const ok = paths.length ? await window.api.exists(paths) : [];
      let k = 0;
      this.missing = {};
      this.songs.forEach((s) => s.tracks.forEach(() => {
        if (!ok[k++]) this.missing[s.id] = true;
      }));
      this.render();
    }

    categories() {
      const set = [];
      this.songs.forEach((s) => {
        const c = s.category || '未分类';
        if (set.indexOf(c) < 0) set.push(c);
      });
      return set;
    }

    filtered() {
      const q = this.query.toLowerCase();
      return this.songs
        .filter((s) => this.cat === '全部' || (s.category || '未分类') === this.cat)
        .filter((s) => !q || (s.title || '').toLowerCase().indexOf(q) >= 0 || (s.artist || '').toLowerCase().indexOf(q) >= 0)
        .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    }

    render() {
      const cats = this.categories();
      if (this.cat !== '全部' && cats.indexOf(this.cat) < 0) this.cat = '全部';
      const chips = VC.$('#lib-chips');
      chips.innerHTML = '';
      ['全部'].concat(cats).forEach((c) => {
        const b = document.createElement('button');
        b.className = `chip${c === this.cat ? ' on' : ''}`;
        b.textContent = c;
        b.addEventListener('click', () => {
          this.cat = c;
          this.render();
        });
        chips.appendChild(b);
      });

      const grid = VC.$('#lib-grid');
      grid.innerHTML = '';
      const list = this.filtered();
      if (!list.length) {
        grid.innerHTML = this.songs.length
          ? '<div class="empty">没有找到匹配的歌曲<br>换个关键词，或切换到「全部」分类</div>'
          : '<div class="empty">曲库还是空的<br>点右上角「导入歌曲」，或把 MP3 / WAV / M4A 文件拖到这里</div>';
        return;
      }
      const currentId = this.app.teach.song && this.app.teach.song.id;
      list.forEach((s) => grid.appendChild(this.card(s, s.id === currentId)));
      if (!this.query && !this.songs.some((s) => s.builtin)) {
        const b = document.createElement('button');
        b.className = 'btn btn-ghost';
        b.style.cssText = 'height:auto;min-height:120px;border-style:dashed;align-self:stretch';
        b.textContent = '恢复内置示例曲《早安小太阳》';
        b.addEventListener('click', async () => {
          const demo = await window.api.demoSong();
          demo.addedAt = 0;
          this.songs.push(demo);
          this.app.save();
          this.checkFiles();
        });
        grid.appendChild(b);
      }
    }

    card(s, current) {
      const hue = VC.hue(s.title || '');
      const c = document.createElement('div');
      c.className = `card${current ? ' current' : ''}`;
      c.dataset.id = s.id;
      const st = s.settings || {};
      const tags = [`<span class="badge">${VC.esc(s.category || '未分类')}</span>`];
      tags.push(`<span class="badge">${s.tracks.map((t) => VC.esc(VC.trackName(t))).join(' + ')}</span>`);
      tags.push(s.lyrics ? '<span class="badge">有歌词</span>' : '<span class="badge">无歌词</span>');
      if (s.score) tags.push('<span class="badge">有曲谱</span>');
      if ((st.rate && st.rate !== 1) || st.semitones) {
        const parts = [];
        if (st.rate && st.rate !== 1) parts.push(`${st.rate.toFixed(1)}×`);
        if (st.semitones) parts.push(`${st.semitones > 0 ? '升' : '降'}${Math.abs(st.semitones)}`);
        tags.push(`<span class="badge hot">${parts.join(' · ')}</span>`);
      }
      if (this.missing[s.id]) tags.push('<span class="badge warn">文件失效，需重新选择</span>');
      c.innerHTML = `
        <div class="card-cover" style="background:linear-gradient(135deg,hsl(${hue},70%,55%),hsl(${(hue + 50) % 360},75%,42%))">
          <div class="initial">${VC.esc((s.title || '?').slice(0, 1))}</div><div class="notes">${VC.icon('note')}</div>
        </div>
        <div class="card-body">
          <div class="card-title">${VC.esc(s.title)}</div>
          <div class="card-artist">${VC.esc(s.artist || '')}</div>
          <div class="card-tags">${tags.join('')}</div>
        </div>
        <button class="btn card-edit" title="编辑">${VC.icon('edit')}</button>`;
      c.addEventListener('click', (e) => {
        if (e.target.closest('.card-edit')) {
          this.edit(s);
          return;
        }
        this.app.openSong(s);
      });
      return c;
    }

    // ---------- import ----------
    async pickAndImport() {
      const paths = await window.api.openAudio(true);
      if (paths.length) await this.importPaths(paths);
    }

    async importPaths(paths) {
      const audio = await window.api.filterAudio(paths);
      if (!audio.length) {
        VC.toast('没有可导入的音频文件（支持 MP3 / WAV / M4A）');
        return [];
      }
      const added = [];
      let dup = 0;
      let withLrc = 0;
      for (const p of audio) {
        if (this.songs.some((s) => s.tracks.some((t) => t.path === p))) {
          dup++;
          continue;
        }
        const base = VC.baseName(p);
        let title = base;
        let artist = '';
        const m = base.match(/^(.+?)\s+-\s+(.+)$/);
        if (m) {
          artist = m[1].trim();
          title = m[2].trim();
        }
        const lrc = await window.api.findLrc(p);
        if (lrc) withLrc++;
        const song = {
          id: VC.uid(),
          title,
          artist,
          category: this.cat !== '全部' ? this.cat : '未分类',
          tracks: [Object.assign({ label: guessLabel(base), path: p }, guessPart(base) ? { part: guessPart(base) } : {})],
          lyrics: lrc || null,
          settings: { rate: 1, semitones: 0, track: 0 },
          addedAt: Date.now() + added.length,
        };
        this.songs.push(song);
        added.push(song);
      }
      this.app.save();
      this.query = '';
      VC.$('#lib-search').value = '';
      this.render();
      const parts = [];
      if (added.length) parts.push(`已导入 ${added.length} 首`);
      if (withLrc) parts.push(`${withLrc} 首自动关联了同名歌词`);
      if (dup) parts.push(`${dup} 首已在曲库中`);
      VC.toast(parts.join('，'));
      return added;
    }

    bindDrop() {
      const page = VC.$('#page-library');
      const overlay = VC.$('#drop-overlay');
      let depth = 0;
      page.addEventListener('dragenter', (e) => {
        e.preventDefault();
        depth++;
        overlay.hidden = false;
      });
      page.addEventListener('dragleave', () => {
        depth = Math.max(0, depth - 1);
        if (!depth) overlay.hidden = true;
      });
      page.addEventListener('dragover', (e) => e.preventDefault());
      page.addEventListener('drop', (e) => {
        e.preventDefault();
        depth = 0;
        overlay.hidden = true;
        const paths = Array.prototype.map.call(e.dataTransfer.files, (f) => this.app.pathOf(f)).filter(Boolean);
        if (paths.length) this.importPaths(paths);
      });
    }

    // ---------- edit dialog ----------
    edit(song) {
      const draft = JSON.parse(JSON.stringify(song));
      const modal = VC.$('#modal');
      const cats = DEFAULT_CATS.concat(this.categories()).filter((c, i, a) => a.indexOf(c) === i);
      let confirmRemove = false;

      const fileRow = (i) => {
        const t = draft.tracks[i];
        const opts = LABELS.concat(LABELS.indexOf(t.label) < 0 ? [t.label] : [])
          .map((l) => `<option${l === t.label ? ' selected' : ''}>${VC.esc(l)}</option>`).join('');
        const shown = t.path.startsWith('builtin:') ? `内置示例：${VC.fileName(t.path)}` : t.path;
        const parts = ['不分声部'].concat(VC.PARTS).map((n, k) => `<option value="${k ? n : ''}"${(t.part || '') === (k ? n : '') ? ' selected' : ''}>${n}</option>`).join('');
        return `<div class="file-row"><select data-label="${i}">${opts}</select><select data-part="${i}" title="这条音轨是哪个声部的示范或伴奏">${parts}</select>
          <div class="file-path${this.missing[song.id] ? '' : ''}" data-path="${i}"><b>${VC.esc(VC.fileName(t.path))}</b>${VC.esc(shown)}</div>
          <button class="btn" data-change="${i}">更换</button>${i > 0 ? `<button class="btn btn-danger" data-del="${i}">删除</button>` : ''}</div>`;
      };

      const draw = () => {
        const lrcShown = draft.lyrics ? (draft.lyrics.startsWith('builtin:') ? `内置示例：${VC.fileName(draft.lyrics)}` : draft.lyrics) : '没有歌词（可以不选）';
        modal.innerHTML = `<div class="dialog">
          <h2>编辑歌曲</h2>
          <div class="field-row">
            <div class="field"><label>歌名</label><input type="text" id="ed-title" value="${VC.esc(draft.title)}"></div>
            <div class="field"><label>歌手</label><input type="text" id="ed-artist" value="${VC.esc(draft.artist || '')}"></div>
          </div>
          <div class="field"><label>分类（可直接输入新分类）</label><input type="text" id="ed-cat" list="cat-list" value="${VC.esc(draft.category || '')}">
            <datalist id="cat-list">${cats.map((c) => `<option value="${VC.esc(c)}">`).join('')}</datalist></div>
          <div class="field"><label>音轨（各条音轨默认从同一时间开始；分声部的示范请选择对应声部）</label>
            ${draft.tracks.map((t, i) => fileRow(i)).join('')}
            ${draft.tracks.length < MAX_TRACKS ? `<button class="btn" id="ed-add-track" style="margin-top:8px">${VC.icon('add')}${draft.tracks.length < 2 ? '添加第二条音轨（原唱 / 伴奏）' : '添加音轨（如某个声部的示范）'}</button>` : ''}
          </div>
          <div class="field"><label>歌词（UTF-8 编码的 LRC 文件）</label>
            <div class="file-row"><div class="file-path"><b>${draft.lyrics ? VC.esc(VC.fileName(draft.lyrics)) : '—'}</b>${VC.esc(lrcShown)}</div>
              <button class="btn" id="ed-lrc-find">${VC.icon('search')}联网搜索</button><button class="btn" id="ed-lrc">选择</button>${draft.lyrics ? '<button class="btn btn-danger" id="ed-lrc-clear">清除</button>' : ''}</div>
          </div>
          <div class="dialog-actions">
            <button class="btn btn-danger${confirmRemove ? ' confirm' : ''}" id="ed-remove">${confirmRemove ? '再点一次确认移出' : '移出曲库'}</button>
            <span class="hint">${confirmRemove ? '只删除曲库记录，原文件不会被删除' : ''}</span>
            <span class="spacer"></span>
            <button class="btn" id="ed-cancel">取消</button>
            <button class="btn btn-primary" id="ed-save">保存</button>
          </div></div>`;
        const keep = () => {
          draft.title = VC.$('#ed-title').value;
          draft.artist = VC.$('#ed-artist').value;
          draft.category = VC.$('#ed-cat').value;
        };
        VC.$$('[data-label]', modal).forEach((s) => s.addEventListener('change', () => {
          draft.tracks[Number(s.dataset.label)].label = s.value;
        }));
        VC.$$('[data-part]', modal).forEach((s) => s.addEventListener('change', () => {
          const t = draft.tracks[Number(s.dataset.part)];
          if (s.value) t.part = s.value;
          else delete t.part;
        }));
        VC.$$('[data-change]', modal).forEach((b) => b.addEventListener('click', async () => {
          const ps = await window.api.openAudio(false);
          if (!ps.length) return;
          keep();
          const t = draft.tracks[Number(b.dataset.change)];
          t.path = ps[0];
          delete t.note;
          draw();
        }));
        VC.$$('[data-del]', modal).forEach((b) => b.addEventListener('click', () => {
          keep();
          draft.tracks.splice(Number(b.dataset.del), 1);
          draw();
        }));
        const add = VC.$('#ed-add-track');
        if (add) {
          add.addEventListener('click', async () => {
            const ps = await window.api.openAudio(false);
            if (!ps.length) return;
            keep();
            const has = (l) => draft.tracks.some((t) => t.label === l);
            const base = VC.baseName(ps[0]);
            const part = guessPart(base);
            const label = part || draft.tracks.length >= 2 ? guessLabel(base).replace('原唱', '示范') : has('伴奏') ? '原唱' : '伴奏';
            draft.tracks.push(Object.assign({ label, path: ps[0] }, part ? { part } : {}));
            draw();
          });
        }
        VC.$('#ed-lrc').addEventListener('click', async () => {
          const p = await window.api.openLrc();
          if (!p) return;
          keep();
          draft.lyrics = p;
          draw();
        });
        VC.$('#ed-lrc-find').addEventListener('click', () => {
          keep();
          const redraw = () => {
            modal.hidden = false;
            draw();
          };
          this.app.tools.lyricSearch({ id: song.id, title: draft.title.trim() || song.title, artist: draft.artist.trim(), tracks: draft.tracks }, (p) => {
            draft.lyrics = p;
            redraw();
            VC.toast('已找到歌词并对好时间，点「保存」后生效');
          }, redraw);
        });
        const clr = VC.$('#ed-lrc-clear');
        if (clr) {
          clr.addEventListener('click', () => {
            keep();
            draft.lyrics = null;
            draw();
          });
        }
        VC.$('#ed-cancel').addEventListener('click', close);
        VC.$('#ed-remove').addEventListener('click', () => {
          if (!confirmRemove) {
            keep();
            confirmRemove = true;
            draw();
            return;
          }
          this.remove(song);
          close();
        });
        VC.$('#ed-save').addEventListener('click', () => {
          keep();
          draft.title = draft.title.trim();
          if (!draft.title) {
            VC.toast('歌名不能为空');
            return;
          }
          draft.artist = draft.artist.trim();
          draft.category = draft.category.trim() || '未分类';
          const audioChanged = JSON.stringify(draft.tracks.map((t) => t.path)) !== JSON.stringify(song.tracks.map((t) => t.path));
          const lyricsChanged = draft.lyrics !== song.lyrics;
          Object.assign(song, draft);
          if (song.settings && song.settings.track >= song.tracks.length) song.settings.track = 0;
          this.app.save();
          close();
          this.checkFiles();
          this.app.songEdited(song, audioChanged, lyricsChanged);
        });
      };
      const close = () => {
        modal.hidden = true;
        modal.innerHTML = '';
      };
      draw();
      modal.hidden = false;
      setTimeout(() => VC.$('#ed-title') && VC.$('#ed-title').focus(), 30);
    }

    remove(song) {
      const i = this.songs.indexOf(song);
      if (i >= 0) this.songs.splice(i, 1);
      this.app.save();
      this.app.songRemoved(song);
      this.render();
      VC.toast(`已将「${song.title}」移出曲库（原文件仍保留）`);
    }
  }

  VC.Library = Library;
})(window.VC);

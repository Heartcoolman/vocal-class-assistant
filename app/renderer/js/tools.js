'use strict';
(function (VC) {
  const S = VC.Score;
  const SR = 44100;
  const isVocal = (t) => !t.part && /原唱|示范|人声|范唱/.test(t.label);
  const isAcc = (t) => !t.part && /伴奏/.test(t.label);

  VC.searchLyrics = (q) => window.api.searchLyrics(q);
  const clock = (s) => {
    const r = Math.round(s);
    return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
  };
  const stamp = (t) => {
    const cs = Math.round(Math.max(0, t) * 100);
    return `[${String(Math.floor(cs / 6000)).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}]`;
  };
  const firstLines = (it) => String(it.plain || it.synced || '').split(/\r?\n/).map((l) => l.replace(/\[[^\]]*\]/g, '').trim()).filter((l) => l && l !== it.trackName).slice(0, 2).join(' / ');
  // One part-tagged demo track per part (accompaniment tracks excluded), ordered high to low.
  const partTracks = (song) => VC.PARTS.map((p) => song.tracks.findIndex((x) => x.part === p && !/伴奏/.test(x.label))).filter((i) => i >= 0);
  const ALIGNED = { kept: '时间与歌声一致，直接使用', shifted: '已整体调整时间，对上了歌声', retimed: '已按歌声逐句重新对时' };

  VC.decodeFile = async (path, rate) => {
    const u8 = await window.api.readFile(path);
    const ctx = new OfflineAudioContext(2, 1, rate || SR);
    return ctx.decodeAudioData(VC.bytesToArrayBuffer(u8));
  };

  VC.channelsOf = (ab) => {
    const out = [];
    for (let c = 0; c < ab.numberOfChannels; c++) out.push(ab.getChannelData(c));
    return out;
  };

  VC.encodeWav = (channels, rate) => {
    const n = channels[0].length;
    const ch = channels.length;
    const buf = new ArrayBuffer(44 + n * ch * 2);
    const v = new DataView(buf);
    const str = (o, s) => {
      for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
    };
    str(0, 'RIFF');
    v.setUint32(4, 36 + n * ch * 2, true);
    str(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, ch, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate * ch * 2, true);
    v.setUint16(32, ch * 2, true);
    v.setUint16(34, 16, true);
    str(36, 'data');
    v.setUint32(40, n * ch * 2, true);
    let o = 44;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < ch; c++) {
        const x = Math.max(-1, Math.min(1, channels[c][i]));
        v.setInt16(o, x < 0 ? x * 32768 : x * 32767, true);
        o += 2;
      }
    }
    return new Uint8Array(buf);
  };

  // 曲谱与工具: score file actions, AI score-making and vocal separation for the song open in the teaching page.
  class Tools {
    constructor(app) {
      this.app = app;
      this.editor = new VC.ScoreEditor(app);
      this.job = null;
    }

    get teach() {
      return this.app.teach;
    }

    open(song) {
      if (!song) return;
      const t = this.teach;
      const sc = t.score;
      const vocal = song.tracks.find(isVocal);
      const acc = song.tracks.find(isAcc);
      const aiTrack = song.tracks.find((x) => x.ai);
      const scoreInfo = sc
        ? `${sc.source === 'ai' ? 'AI 识别的曲谱' : sc.source === 'builtin' ? '内置曲谱' : '曲谱'}：${sc.notes.filter((n) => n.m !== null).length} 个音，${S.keyLabel(sc)}，${S.timeLabel(sc)}，每分钟 ${Math.round(sc.bpm)} 拍`
        : t.scoreError ? `曲谱文件有问题：${t.scoreError}` : '这首歌还没有曲谱。有了曲谱才能显示动态简谱、用钢琴弹奏和做智能备课。';
      const ready = t.status === 'ready' && t.song === song;
      const canAI = ready && !!VC.transcribe;
      const pt = VC.transcribeParts ? partTracks(song) : [];
      const canSep = ready && !!VC.separate && !aiTrack;
      const m = VC.$('#modal');
      m.innerHTML = `<div class="dialog tools-dialog">
        <h2>曲谱与工具<small>${VC.esc(song.title)}</small></h2>
        <section class="tool">
          <div class="tool-icon">${VC.icon('score')}</div>
          <div class="tool-body"><h3>曲谱</h3><p>${VC.esc(scoreInfo)}</p>
            <div class="tool-actions">
              ${sc ? '<button class="btn btn-primary" id="tl-edit">编辑曲谱</button>' : `<button class="btn" id="tl-new"${ready ? '' : ' disabled'}>按歌词新建空白曲谱</button>`}
              <button class="btn" id="tl-import">导入曲谱文件</button>
              ${sc ? '<button class="btn" id="tl-export">导出曲谱文件</button><button class="btn btn-danger" id="tl-remove">删除曲谱</button>' : ''}
            </div></div>
        </section>
        <section class="tool">
          <div class="tool-icon">${VC.icon('lyrics')}</div>
          <div class="tool-body"><h3>歌词</h3><p>${t.lines.length ? `已有歌词 ${t.lines.filter((l) => l.text).length} 句。歌词不对或时间对不上时，可以联网找别的版本，或先在本机识别歌声辅助挑词与对时。` : '这首歌还没有歌词。可以联网搜索、本机识别歌声，或导入 LRC 文件。'}</p>
            <div class="tool-actions"><button class="btn btn-primary" id="tl-lrc-find">${VC.icon('search')}联网搜歌词</button>${VC.recognizeLyrics ? `<button class="btn" id="tl-lrc-asr"${song.tracks.length ? '' : ' disabled'}>${VC.icon('mic')}识别歌声</button>` : ''}<button class="btn" id="tl-lrc-pick">导入 LRC 文件</button></div></div>
        </section>
        <section class="tool">
          <div class="tool-icon">${VC.icon('wand')}</div>
          <div class="tool-body"><h3>AI 制谱</h3>
            <p>听歌曲里的人声或示范旋律，自动识别音高、节奏、调号和速度，并按 LRC 歌词把字对到音符上。识别完成后进入编辑器核对再保存。</p>
            <div class="tool-row"><span>识别哪条音轨</span><select id="tl-src"${pt.length >= 2 ? ' disabled' : ''}>${song.tracks.map((x, i) => `<option value="${i}"${x === (vocal || song.tracks[0]) ? ' selected' : ''}>${VC.esc(VC.trackName(x))}</option>`).join('')}</select></div>
            ${VC.transcribeParts ? `<div class="tool-row"><span>声部</span><select id="tl-parts">${pt.length >= 2 ? `<option value="tracks" selected>按分声部示范音轨（${pt.map((i) => VC.esc(song.tracks[i].part)).join('、')}）</option>` : ''}<option value="auto"${pt.length >= 2 ? '' : ' selected'}>自动判断</option><option value="1">单声部旋律</option><option value="2">二声部合唱</option><option value="3">三声部合唱</option></select></div>` : ''}
            <p class="hint">${vocal && acc ? `同时有「${VC.esc(vocal.label)}」和「${VC.esc(acc.label)}」时，先用两条音轨相减提取人声，效果最好；两条对不上时自动改用 AI 人声分离。` : VC.separate ? '原唱带伴奏时，会先用 AI 把人声分出来再识别。' : ''}${t.lines.length ? '' : ' 这首歌没有歌词，识别结果不带字。'}${VC.transcribeParts ? ' 合唱录音可识别为二声部或三声部；各声部有单独的示范音轨时，在「编辑歌曲」里给音轨选好声部，识别最准。' : ''}</p>
            <div class="tool-actions"><button class="btn btn-primary" id="tl-ai"${canAI ? '' : ' disabled'}>${VC.icon('wand')}开始 AI 制谱</button></div></div>
        </section>
        <section class="tool">
          <div class="tool-icon">${VC.icon('mic')}</div>
          <div class="tool-body"><h3>人声分离</h3>
            <p>${aiTrack ? `已经分离过，生成的音轨是「${VC.esc(aiTrack.label)}」。` : '把原唱里的人声去掉，生成一条伴奏音轨，加到这首歌里，和原唱同步切换。全部在本机完成，不联网。'}</p>
            <div class="tool-row"><span>从哪条音轨分离</span><select id="tl-sep-src">${song.tracks.map((x, i) => `<option value="${i}"${x === (vocal || song.tracks[0]) ? ' selected' : ''}>${VC.esc(x.label)}</option>`).join('')}</select></div>
            <div class="tool-actions"><button class="btn btn-primary" id="tl-sep"${canSep ? '' : ' disabled'}>${VC.icon('mic')}开始分离</button>
              ${aiTrack ? '<button class="btn btn-danger" id="tl-sep-del">删除分离出的音轨</button>' : ''}</div></div>
        </section>
        ${ready ? '' : '<p class="hint">歌曲加载完成后才能使用 AI 制谱和人声分离。</p>'}
        <div class="dialog-actions"><span class="spacer"></span><button class="btn" id="tl-close">关闭</button></div>
      </div>`;
      m.hidden = false;
      const on = (id, fn) => {
        const el = VC.$(id, m);
        if (el) el.addEventListener('click', fn);
      };
      on('#tl-close', () => this.close());
      on('#tl-edit', () => this.edit());
      on('#tl-new', () => this.createDraft());
      on('#tl-import', () => this.importScore());
      on('#tl-export', () => this.exportScore());
      const partSel = VC.$('#tl-parts', m);
      if (partSel) partSel.addEventListener('change', () => {
        VC.$('#tl-src', m).disabled = partSel.value === 'tracks';
      });
      on('#tl-ai', () => {
        const v = partSel ? partSel.value : '1';
        this.runTranscribe(Number(VC.$('#tl-src', m).value), v === 'tracks' || v === 'auto' ? v : Number(v));
      });
      on('#tl-sep', () => this.runSeparate(Number(VC.$('#tl-sep-src', m).value)));
      on('#tl-sep-del', () => this.removeAiTrack());
      on('#tl-lrc-find', () => this.findLyrics(song));
      on('#tl-lrc-asr', () => this.findLyrics(song, { autoRecognize: true }));
      on('#tl-lrc-pick', () => {
        this.close();
        this.teach.pickLyrics();
      });
      let armed = false;
      on('#tl-remove', (e) => {
        if (!armed) {
          armed = true;
          e.currentTarget.textContent = '再点一次确认删除';
          e.currentTarget.classList.add('confirm');
          return;
        }
        this.close();
        this.teach.setScore(null);
        VC.toast('已删除这首歌的曲谱');
      });
    }

    close() {
      const m = VC.$('#modal');
      m.hidden = true;
      m.innerHTML = '';
    }

    edit(score, note) {
      const t = this.teach;
      const sc = score || t.score;
      if (!sc) return;
      this.editor.open(sc, {
        title: t.song.title,
        lines: t.lines,
        player: t.status === 'ready' ? t.player : null,
        note,
        onSave: async (s) => {
          await t.setScore(s);
          if (t.score && t.view !== 'jianpu') t.setView('jianpu');
          VC.toast('曲谱已保存');
        },
      });
    }

    createDraft() {
      const t = this.teach;
      const bpm = 90;
      const lines = t.lines.filter((l) => l.text);
      const beat0 = lines.length ? lines[0].t : 0;
      const notes = [];
      let next = 0;
      (lines.length ? lines : [{ t: beat0, text: '' }]).forEach((l) => {
        let b = Math.max(next, Math.round(((l.t - beat0) * bpm) / 60));
        const chars = Array.from(l.text.replace(/[\s，。、！？,.!?；;：:“”"'‘’（）()《》—-]/g, ''));
        (chars.length ? chars : Array.from('　　　　')).forEach((ch) => {
          notes.push({ b, d: 1, m: 60, w: ch.trim() });
          b += 1;
        });
        next = b;
      });
      const s = S.normalize({ format: 'vc-score', keyPc: 0, doMidi: 60, time: [4, 4], bpm, beat0, notes, source: 'manual' });
      this.edit(s, '已按歌词每个字放了一个「1」。点选音符改成正确的音高和时值，再调整速度和第一拍时间，让简谱跟上原曲。');
    }

    async importScore() {
      const p = await window.api.openFile('导入曲谱文件', '曲谱文件 (.json)', ['json']);
      if (!p) return;
      let s;
      try {
        s = S.normalize(JSON.parse(VC.decodeText(await window.api.readFile(p))));
      } catch (e) {
        VC.toast(`无法导入：${e.message || '文件格式不对'}`);
        return;
      }
      this.close();
      await this.teach.setScore(s);
      VC.toast(`已导入曲谱，共 ${s.notes.length} 个音`);
    }

    async exportScore() {
      const t = this.teach;
      if (!t.score) return;
      const bytes = new TextEncoder().encode(JSON.stringify(Object.assign({ title: t.song.title }, t.score), null, 1));
      const p = await window.api.saveFile('导出曲谱文件', `${t.song.title}.score.json`, ['json'], bytes);
      if (p) VC.toast('曲谱已导出');
    }

    // ---------- long jobs ----------
    progress(title) {
      const ctl = new AbortController();
      const m = VC.$('#modal');
      m.innerHTML = `<div class="dialog job-dialog" data-modal-lock>
        <h2>${VC.esc(title)}</h2>
        <div class="job-stage" id="job-stage">准备中……</div>
        <div class="job-track"><i id="job-bar"></i></div>
        <div class="job-meta"><span id="job-pct">0%</span><span id="job-time"></span></div>
        <div class="dialog-actions"><span class="spacer"></span><button class="btn" id="job-cancel">取消</button></div>
      </div>`;
      m.hidden = false;
      const t0 = performance.now();
      const job = {
        signal: ctl.signal,
        update: (f, text) => {
          if (job.done) return;
          VC.$('#job-bar').style.width = `${VC.clamp(f, 0, 1) * 100}%`;
          VC.$('#job-pct').textContent = `${Math.round(VC.clamp(f, 0, 1) * 100)}%`;
          if (text) VC.$('#job-stage').textContent = text;
          const sec = (performance.now() - t0) / 1000;
          VC.$('#job-time').textContent = `已用 ${Math.floor(sec / 60)} 分 ${Math.floor(sec % 60)} 秒`;
        },
        finish: () => {
          job.done = true;
          this.job = null;
          this.close();
        },
      };
      VC.$('#job-cancel').addEventListener('click', () => {
        ctl.abort();
        job.finish();
        VC.toast('已取消');
      });
      this.job = job;
      return job;
    }

    // Vocal stem for a song: difference of the vocal and accompaniment tracks when they cancel well, else AI separation.
    async vocalsFor(song, srcIdx, job, span) {
      const src = song.tracks[srcIdx];
      const accIdx = song.tracks.findIndex((x, i) => i !== srcIdx && isAcc(x));
      job.update(span[0], '正在读取音频');
      const mixAb = await VC.decodeFile(src.path, SR);
      const mix = VC.channelsOf(mixAb);
      let accCh = null;
      if (accIdx >= 0) accCh = VC.channelsOf(await VC.decodeFile(song.tracks[accIdx].path, SR));
      if (job.signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (isAcc(src)) return { vocals: mix, mix, method: 'track' };
      if (accCh && VC.extractByDifference) {
        job.update(span[0] + 0.02, '正在用原唱和伴奏相减提取人声');
        const r = await VC.extractByDifference(mix, accCh, SR);
        if (r.usable) return { vocals: r.vocals, mix: accCh, method: 'difference', quality: r.quality };
      }
      if (/示范/.test(src.label) && !accCh) return { vocals: mix, mix, method: 'track' };
      if (VC.separate) {
        const r = await VC.separate(mix, SR, {
          signal: job.signal,
          onProgress: (f, text) => job.update(span[0] + (span[1] - span[0]) * f, text || '正在分离人声'),
        });
        return { vocals: r.vocals, mix: r.accompaniment, method: 'separate', separated: r };
      }
      return { vocals: mix, mix: accCh || mix, method: 'track' };
    }

    // Part-tagged demo tracks: each decoded and, when the shared accompaniment cancels well, reduced to its voice.
    async partInputs(song, idx, job) {
      const accIdx = song.tracks.findIndex(isAcc);
      const acc = accIdx >= 0 ? VC.channelsOf(await VC.decodeFile(song.tracks[accIdx].path, SR)) : null;
      const out = [];
      for (let k = 0; k < idx.length; k++) {
        job.update((0.4 * k) / idx.length, `正在读取「${VC.trackName(song.tracks[idx[k]])}」`);
        const ch = VC.channelsOf(await VC.decodeFile(song.tracks[idx[k]].path, SR));
        if (job.signal.aborted) throw new DOMException('aborted', 'AbortError');
        const r = acc && VC.extractByDifference ? await VC.extractByDifference(ch, acc, SR) : null;
        out.push({ part: k, pcm: r && r.usable ? r.vocals : ch, sampleRate: SR });
      }
      return { tracks: out, mix: acc };
    }

    async runTranscribe(srcIdx, mode) {
      const t = this.teach;
      const song = t.song;
      if (!song || !VC.transcribe) return;
      const job = this.progress('AI 制谱');
      try {
        const prog = (from) => ({ signal: job.signal, onProgress: (f, text) => job.update(from + (1 - from) * f, text || '正在识别旋律') });
        const idx = mode === 'tracks' ? partTracks(song) : [];
        let score;
        let how;
        if (idx.length >= 2) {
          const p = await this.partInputs(song, idx, job);
          score = await VC.transcribeParts({ partTracks: p.tracks, mixChannels: p.mix, sampleRate: SR, lines: t.lines }, prog(0.4));
          if (S.multi(score) && score.parts.length + 1 === idx.length) {
            score.partName = song.tracks[idx[0]].part;
            score.parts.forEach((x, k) => { x.name = song.tracks[idx[k + 1]].part; });
          }
          how = `${idx.map((i) => VC.trackName(song.tracks[i])).join('、')}音轨`;
        } else {
          const v = await this.vocalsFor(song, srcIdx, job, [0, 0.6]);
          if (job.signal.aborted) return;
          score = mode === 1 || !VC.transcribeParts
            ? await VC.transcribe(v.vocals, SR, Object.assign({ mixChannels: v.mix, lines: t.lines }, prog(0.6)))
            : await VC.transcribeParts({ vocals: v.vocals, mixChannels: v.mix, sampleRate: SR, lines: t.lines, nParts: mode }, prog(0.6));
          how = { difference: '原唱与伴奏相减提取的人声', separate: 'AI 分离出的人声', track: `「${VC.trackName(song.tracks[srcIdx])}」音轨` }[v.method];
        }
        if (job.signal.aborted) return;
        job.finish();
        if (t.song !== song) return;
        const s = S.normalize(Object.assign({}, score, { source: 'ai' }));
        const r = score.report || {};
        const pl = S.partList(s);
        const count = (ns) => ns.filter((n) => n.m !== null).length;
        const what = S.multi(s) ? `识别出 ${pl.length} 个声部（${pl.map((p) => `${p.name} ${count(p.notes)} 个音`).join('，')}）` : `${count(s.notes)} 个音`;
        const words = s.notes.filter((n) => n.w).length;
        this.edit(s, `AI 识别完成（来源：${how}）：${what}，${S.keyLabel(s)}，${S.timeLabel(s)}，每分钟 ${Math.round(s.bpm)} 拍${words ? `，${words} 个字已对到音符上` : ''}${r.confidence != null ? `，可信度 ${Math.round(r.confidence * 100)}%` : ''}。请边听边核对，改好后保存。`);
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        job.finish();
        VC.toast(`AI 制谱没有完成：${(e && e.message) || e}`, 5000);
      }
    }

    // 联网搜歌词 + 本机歌声识别: only title, artist and duration go to LRCLIB on search; ASR and alignment run locally.
    lyricSearch(song, done, back, opts) {
      opts = opts || {};
      const m = VC.$('#modal');
      const st = {
        title: song.title,
        artist: song.artist || '',
        items: null,
        error: '',
        busy: false,
        dur: null,
        asr: null,
        vocals: null,
        draft: '',
        showDraft: false,
        matches: new Map(),
      };
      const canAsr = !!VC.recognizeLyrics && song.tracks.length > 0;
      const srcIdx = Math.max(0, song.tracks.findIndex(isVocal));
      const release = () => {
        st.vocals = null;
        st.matches.clear();
      };
      const leave = () => {
        release();
        if (back) back();
        else this.close();
      };
      const keepInputs = () => {
        const ti = VC.$('#lq-title', m);
        const ar = VC.$('#lq-artist', m);
        const dr = VC.$('#lq-draft', m);
        if (ti) st.title = ti.value;
        if (ar) st.artist = ar.value;
        if (dr) st.draft = dr.value;
      };
      const matchOf = (it) => {
        if (!(st.asr && st.asr.segments.length && VC.LyricMatch)) return null;
        const key = `${it.id}:${(it.synced || '').length}:${(it.plain || '').length}`;
        if (!st.matches.has(key)) {
          st.matches.set(key, VC.LyricMatch.match(st.asr.segments, it.synced || it.plain, { title: it.trackName }));
        }
        return st.matches.get(key);
      };
      const ranked = () => {
        if (!st.items) return [];
        const hasAsr = !!(st.asr && st.asr.segments.length && VC.LyricMatch);
        const arr = st.items.map((it, idx) => ({ it, idx, m: hasAsr ? matchOf(it) : null }));
        if (hasAsr) arr.sort((a, b) => (b.m ? b.m.score : 0) - (a.m ? a.m.score : 0) || a.idx - b.idx);
        return arr;
      };
      const firstPhrase = () => {
        const lines = String(st.draft || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (!lines.length) return '';
        let p = lines[0];
        if (p.length < 4 && lines.length > 1) p = `${p} ${lines[1]}`;
        return p.slice(0, 12).trim();
      };
      const durationOf = async () => {
        if (st.dur !== null) return st.dur;
        const t = this.teach;
        try {
          st.dur = t.song && t.song.id === song.id && t.status === 'ready' ? t.player.duration : (await VC.decodeFile(song.tracks[srcIdx].path, 8000)).duration;
        } catch (e) {
          st.dur = 0;
        }
        return st.dur;
      };
      const ensureVocals = async (job, span) => {
        if (st.vocals) return st.vocals;
        const v = await this.vocalsFor(song, srcIdx, job, span);
        st.vocals = v.vocals;
        return st.vocals;
      };
      const asrBox = () => {
        if (!canAsr) return '';
        if (!st.asr) {
          return `<div class="lq-asr"><button class="btn" id="lq-asr"${st.busy ? ' disabled' : ''}>${VC.icon('mic')}识别歌声（本机）</button><p class="hint">在本机听出唱词（不上传音频），用于按相符度排序候选、辅助对时；搜不到或断网时可作草稿修改。</p></div>`;
        }
        const n = st.asr.segments.length;
        const fp = firstPhrase();
        const head = n
          ? `已识别歌声 ${n} 段（${st.asr.seconds} 秒，${st.asr.model}）${st.items && st.items.length ? '，候选已按唱词相符度排序' : ''}`
          : '没有识别出明显的歌声（可能为纯伴奏或人声较弱），你也可以在下方直接粘贴或输入歌词。';
        const draftArea = st.showDraft
          ? `<div class="lq-draft-wrap">
              <textarea id="lq-draft" placeholder="每行一句歌词，可直接修改识别错字，或粘贴其他地方复制的歌词">${VC.esc(st.draft)}</textarea>
              <div class="lq-draft-acts">
                <button class="btn btn-primary" id="lq-use-draft">${VC.icon('lyrics')}用这段歌词对时并保存</button>
                <span class="hint">歌声识别难免有错字，改准后再保存；保存前会按歌声逐句对好时间。</span>
              </div>
            </div>`
          : '';
        return `<div class="lq-asr-box">
          <div class="lq-asr-head">
            <span>${VC.esc(head)}</span>
            <div class="lq-asr-acts">
              ${fp ? `<button class="btn" id="lq-search-first" title="将识别出的首句「${VC.esc(fp)}」填入歌名并搜索（LRCLIB 按歌名而非歌词正文检索）">${VC.icon('search')}用首句搜歌</button>` : ''}
              <button class="btn" id="lq-draft-toggle">${st.showDraft ? '收起草稿' : n ? '查看/编辑草稿' : '输入歌词'}</button>
              <button class="btn" id="lq-asr">重新识别</button>
            </div>
          </div>
          ${draftArea}
        </div>`;
      };
      const list = () => {
        if (st.busy) return '<p class="hint">正在搜索……</p>';
        if (st.error) return `<p class="lq-err">${VC.esc(st.error)}</p>`;
        if (!st.items) return '';
        if (!st.items.length) return `<p class="hint">没有找到这首歌的歌词。可以换一种写法或去掉歌手名再搜${canAsr ? '，也可以点「识别歌声」或直接编辑草稿' : ''}。</p>`;
        const rows = ranked().slice(0, 12);
        const topScore = rows[0] && rows[0].m ? rows[0].m.score : 0;
        return rows.map(({ it, m: mt }, i) => {
          const d = st.dur && it.duration ? Math.round(it.duration - st.dur) : null;
          const diff = d === null ? '' : Math.abs(d) < 2 ? '，时长一致' : `，比这首歌${d > 0 ? '长' : '短'} ${Math.abs(d)} 秒`;
          let mBadge = '';
          let best = false;
          if (mt) {
            const pct = Math.round(mt.score * 100);
            if (i === 0 && topScore >= 0.35) {
              best = true;
              mBadge = `<span class="badge ok">最相符 ${pct}%</span>`;
            } else if (mt.score >= 0.25) {
              mBadge = `<span class="badge ok">相符 ${pct}%</span>`;
            } else {
              mBadge = `<span class="badge dim">可能不同版 ${pct}%</span>`;
            }
          }
          return `<div class="lq-item${best ? ' best' : ''}" data-id="${VC.esc(String(it.id))}"><div class="lq-main"><b>${VC.esc(it.trackName)}</b><span>${VC.esc(it.artistName)}${it.albumName ? ` · ${VC.esc(it.albumName)}` : ''}</span><small>${VC.esc(firstLines(it))}</small></div>
            <div class="lq-meta"><span>${it.duration ? clock(it.duration) : ''}${diff}</span><div class="lq-badges">${mBadge}<span class="badge${it.synced ? ' hot' : ''}">${it.synced ? '带时间' : '只有文字'}</span></div></div>
            <button class="btn" data-pick="${i}">用这个</button></div>`;
        }).join('');
      };
      const draw = () => {
        const rows = ranked().slice(0, 12);
        m.innerHTML = `<div class="dialog lyric-dialog">
          <h2>联网搜歌词<small>${VC.esc(song.title)}</small></h2>
          <p class="hint">联网搜索只在点击时把歌名、歌手和歌曲时长发给公开歌词库 LRCLIB（lrclib.net），不上传音频。LRCLIB 按歌名检索，不支持按歌词正文反查。</p>
          <div class="field-row lq-form">
            <div class="field"><label>歌名</label><input type="text" id="lq-title" value="${VC.esc(st.title)}"></div>
            <div class="field"><label>歌手（可以不填）</label><input type="text" id="lq-artist" value="${VC.esc(st.artist)}"></div>
            <button class="btn btn-primary" id="lq-go"${st.busy ? ' disabled' : ''}>${VC.icon('search')}搜索</button>
          </div>
          ${asrBox()}
          <div class="lq-list">${list()}</div>
          <div class="dialog-actions"><span class="spacer"></span><button class="btn" id="lq-close">${back ? '返回' : '关闭'}</button></div>
        </div>`;
        m.hidden = false;
        VC.$('#lq-go', m).addEventListener('click', run);
        VC.$('#lq-close', m).addEventListener('click', leave);
        VC.$$('#lq-title, #lq-artist', m).forEach((el) => el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') run();
        }));
        const asrBtn = VC.$('#lq-asr', m);
        if (asrBtn) asrBtn.addEventListener('click', runRecognize);
        const sf = VC.$('#lq-search-first', m);
        if (sf) sf.addEventListener('click', () => {
          keepInputs();
          const fp = firstPhrase();
          if (!fp) return;
          st.title = fp;
          st.artist = '';
          draw();
          run();
        });
        const dt = VC.$('#lq-draft-toggle', m);
        if (dt) dt.addEventListener('click', () => {
          keepInputs();
          st.showDraft = !st.showDraft;
          draw();
        });
        const ud = VC.$('#lq-use-draft', m);
        if (ud) ud.addEventListener('click', useDraft);
        VC.$$('[data-pick]', m).forEach((b) => b.addEventListener('click', () => {
          const entry = rows[Number(b.dataset.pick)];
          if (entry) pick(entry.it);
        }));
      };
      const run = async () => {
        keepInputs();
        st.title = st.title.trim();
        st.artist = st.artist.trim();
        if (!st.title || st.busy) return;
        st.busy = true;
        st.error = '';
        draw();
        const dur = await durationOf();
        const r = await VC.searchLyrics({ title: st.title, artist: st.artist, duration: dur });
        if (!VC.$('.lyric-dialog', m)) return;
        st.busy = false;
        st.items = r && r.ok ? r.items : null;
        st.error = r && r.ok ? '' : (r && r.error) || '查询歌词失败，请稍后再试。';
        if (st.asr && ((st.items && !st.items.length) || st.error)) st.showDraft = true;
        draw();
      };
      const runRecognize = async () => {
        if (!canAsr) return;
        keepInputs();
        const job = this.progress('识别歌声');
        try {
          const hasCache = !!st.vocals;
          const vocals = await ensureVocals(job, [0, 0.35]);
          if (job.signal.aborted) return draw();
          const base = hasCache ? 0 : 0.35;
          const res = await VC.recognizeLyrics(vocals, SR, {
            signal: job.signal,
            onProgress: (f, text) => job.update(base + (1 - base) * f, text || '正在识别歌声'),
          });
          if (job.signal.aborted) return draw();
          st.asr = res;
          st.matches.clear();
          st.draft = VC.LyricMatch ? VC.LyricMatch.draft(res.segments) : res.segments.map((s) => s.text).join('\n');
          if ((st.items && !st.items.length) || st.error || st.items === null) st.showDraft = true;
          job.finish();
          draw();
        } catch (e) {
          if (!(e && e.name === 'AbortError')) {
            job.finish();
            VC.toast(`识别歌声没有完成：${(e && e.message) || e}`, 5000);
          }
          draw();
        }
      };
      const saveLrc = async (lines, headerRe, r, extraNote, job) => {
        const lrc = [`[ti:${song.title}]`, song.artist ? `[ar:${song.artist}]` : '', headerRe]
          .filter(Boolean).concat(lines.map((l) => stamp(l.t) + l.text)).join('\n');
        const path = await window.api.writeUserFile(`lyrics/${song.id}-${Date.now().toString(36)}.lrc`, new TextEncoder().encode(`${lrc}\n`));
        release();
        job.finish();
        done(path, extraNote ? Object.assign({}, r, { extraNote }) : r);
      };
      const pick = async (it) => {
        keepInputs();
        const job = this.progress('对齐歌词');
        try {
          const hasCache = !!st.vocals;
          const vocals = await ensureVocals(job, [0, 0.7]);
          if (job.signal.aborted) return draw();
          const from = hasCache ? 0.1 : 0.72;
          job.update(from, '正在按歌声对好每一句');
          const mt = matchOf(it);
          const raw = it.synced || it.plain;
          let input = raw;
          let extra = '';
          if (mt && mt.score >= 0.25 && mt.lines.length >= 2) {
            if (mt.ordered && VC.LyricAlign) {
              const orig = VC.LyricAlign.clean(VC.LyricAlign.parse(raw).lines, { title: it.trackName || song.title });
              let k = 0;
              orig.forEach((l) => {
                if (l.text && k < mt.lines.length) l.a = mt.lines[k++].t;
              });
              input = { lines: orig };
              extra = '已结合识别结果辅助对时';
            } else if (!mt.ordered) {
              input = { lines: mt.lines.map((l) => ({ t: null, text: l.text, a: l.t })) };
              extra = '已按识别结果调整段落并逐句对时';
            }
          }
          const r = await VC.alignLyrics(vocals, SR, input, {
            signal: job.signal,
            title: it.trackName || song.title,
            onProgress: (f) => job.update(from + (0.97 - from) * f),
          });
          if (job.signal.aborted) return draw();
          await saveLrc(r.lines, `[re:LRCLIB #${it.id} ${it.trackName} - ${it.artistName}]`, r, extra, job);
        } catch (e) {
          if (!(e && e.name === 'AbortError')) {
            job.finish();
            VC.toast(`歌词对齐没有完成：${(e && e.message) || e}`, 5000);
          }
          draw();
        }
      };
      const useDraft = async () => {
        keepInputs();
        const text = st.draft.trim();
        if (!text) {
          VC.toast('请先识别歌声或输入歌词');
          return;
        }
        const job = this.progress('对齐歌词草稿');
        try {
          const hasCache = !!st.vocals;
          const vocals = await ensureVocals(job, [0, 0.7]);
          if (job.signal.aborted) return draw();
          const from = hasCache ? 0.1 : 0.72;
          job.update(from, '正在按歌声逐句对时');
          let input = text;
          if (st.asr && st.asr.segments.length && VC.LyricMatch && VC.LyricAlign) {
            const mt = VC.LyricMatch.match(st.asr.segments, text);
            if (mt.ordered && mt.score >= 0.2) {
              const orig = VC.LyricAlign.clean(VC.LyricAlign.parse(text).lines);
              let k = 0;
              orig.forEach((l) => {
                if (l.text && k < mt.lines.length) l.a = mt.lines[k++].t;
              });
              input = { lines: orig };
            }
          }
          const r = await VC.alignLyrics(vocals, SR, input, {
            signal: job.signal,
            onProgress: (f) => job.update(from + (0.97 - from) * f),
          });
          if (job.signal.aborted) return draw();
          await saveLrc(r.lines, '[re:本机歌声识别]', r, '已按歌声对好草稿时间', job);
        } catch (e) {
          if (!(e && e.name === 'AbortError')) {
            job.finish();
            VC.toast(`歌词对齐没有完成：${(e && e.message) || e}`, 5000);
          }
          draw();
        }
      };
      draw();
      if (opts.autoRecognize && canAsr) runRecognize();
      else run();
    }

    findLyrics(song, opts) {
      const t = this.teach;
      this.lyricSearch(song, async (path, r) => {
        if (t.song !== song) {
          song.lyrics = path;
          this.app.save();
          this.app.library.render();
          return;
        }
        await t.attachLyrics(path);
        const how = (r && r.extraNote) || ALIGNED[r.method] || '已对好时间';
        VC.toast(`已关联歌词 ${t.lines.filter((l) => l.text).length} 句，${how}。${r.confidence < 0.6 ? '有些句子可能没对准，请播放核对。' : '请播放核对。'}`, 5000);
      }, null, opts);
    }

    async runSeparate(srcIdx) {
      const t = this.teach;
      const song = t.song;
      if (!song || !VC.separate) return;
      const job = this.progress('人声分离');
      try {
        job.update(0, '正在读取音频');
        const ab = await VC.decodeFile(song.tracks[srcIdx].path, SR);
        if (job.signal.aborted) return;
        const r = await VC.separate(VC.channelsOf(ab), SR, {
          signal: job.signal,
          onProgress: (f, text) => job.update(0.02 + 0.9 * f, text || '正在分离人声'),
        });
        if (job.signal.aborted) return;
        job.update(0.94, '正在保存伴奏音轨');
        const accPath = await window.api.writeUserFile(`stems/${song.id}-伴奏.wav`, VC.encodeWav(r.accompaniment, r.sampleRate));
        job.finish();
        if (t.song !== song) return;
        song.tracks.push({ label: 'AI伴奏', note: 'AI 人声分离生成', path: accPath, ai: true });
        this.app.save();
        this.app.library.render();
        const keepPos = t.player.position();
        await t.open(song);
        if (t.song === song && t.status === 'ready') {
          t.player.seek(keepPos);
          t.setTrack(song.tracks.length - 1);
        }
        VC.toast('已生成「AI伴奏」音轨，可在下方音轨里切换');
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        job.finish();
        VC.toast(`人声分离没有完成：${(e && e.message) || e}`, 5000);
      }
    }

    async removeAiTrack() {
      const t = this.teach;
      const song = t.song;
      const i = song.tracks.findIndex((x) => x.ai);
      if (i < 0) return;
      song.tracks.splice(i, 1);
      if (song.settings) song.settings.track = 0;
      this.app.save();
      this.close();
      this.app.library.render();
      await t.open(song);
      VC.toast('已删除分离出的音轨');
    }
  }

  VC.Tools = Tools;
})(window.VC);

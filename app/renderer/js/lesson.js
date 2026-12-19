'use strict';
(function (VC) {
  const S = VC.Score;
  const EPS = 1e-6;

  // Comfortable singing ranges commonly used as references in children's vocal teaching (MIDI note numbers).
  const AGES = [
    { id: 'k', name: '幼儿园大班', lo: 62, hi: 69, bpm: 100 },
    { id: 'g12', name: '一二年级', lo: 60, hi: 72, bpm: 112 },
    { id: 'g34', name: '三四年级', lo: 59, hi: 74, bpm: 120 },
    { id: 'g56', name: '五六年级', lo: 57, hi: 76, bpm: 132 },
  ];
  const MINUTES = [35, 40, 45];
  const INTERVAL = ['同度', '小二度', '大二度', '小三度', '大三度', '纯四度', '增四度', '纯五度', '小六度', '大六度', '小七度', '大七度', '八度'];
  const LEVEL = ['易', '中', '难'];

  const ageOf = (id) => AGES.find((a) => a.id === id) || AGES[1];
  const intervalName = (n) => (n <= 12 ? INTERVAL[n] : `${n} 个半音`);
  const keyOf = (s, semis) => S.keyLabel(s, semis);
  const semisText = (k) => (k === 0 ? '原调' : k > 0 ? `升 ${k} 个半音` : `降 ${-k} 个半音`);

  function suggestSemis(s, age) {
    const ns = [].concat.apply([], S.partList(s).map((p) => p.notes)).filter((n) => n.m !== null);
    let best = { semis: 0, cost: Infinity };
    for (let k = -6; k <= 6; k++) {
      let cost = 0;
      ns.forEach((n) => {
        cost += n.d * (Math.max(0, n.m + k - age.hi) + Math.max(0, age.lo - n.m - k));
      });
      const total = cost + Math.abs(k);
      if (total < best.cost - EPS) best = { semis: k, cost: total, out: cost };
    }
    return best;
  }

  function lcs(a, b) {
    const dp = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      let prev = 0;
      for (let j = 1; j <= b.length; j++) {
        const tmp = dp[j];
        dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
        prev = tmp;
      }
    }
    return dp[b.length];
  }

  function relation(a, b) {
    if (a.length < 3 || b.length < 3) return null;
    const durs = (x) => x.map((n) => n.d).join(',');
    if (a.length === b.length && durs(a) === durs(b)) {
      if (a.every((n, i) => n.m === b[i].m)) return 'same';
      const d = a[0].m - b[0].m;
      if (a.every((n, i) => n.m - b[i].m === d)) return 'seq';
    }
    const ta = a.map((n) => `${n.m}:${n.d}`);
    const tb = b.map((n) => `${n.m}:${n.d}`);
    return (2 * lcs(ta, tb)) / (ta.length + tb.length) >= 0.7 ? 'similar' : null;
  }

  // Song analysis for lesson planning: per-phrase difficulty, repetition and range against an age group.
  function analyze(s, lines, ageId, semis) {
    const age = ageOf(ageId);
    const sug = suggestSemis(s, age);
    const k = semis === null || semis === undefined ? sug.semis : semis;
    const spb = 60 / s.bpm;
    const beat = 4 / s.time[1] * (s.time[1] === 8 && s.time[0] % 3 === 0 ? 3 : 1);
    const bar = S.barLen(s);
    const hasWords = s.notes.some((n) => n.w);
    const r = S.range(s);
    const phrases = S.phrases(s, lines).map((p, idx) => {
      const ns = s.notes.filter((n) => n.b >= p.b0 - EPS && n.b < p.b1 - EPS);
      const ps = ns.filter((n) => n.m !== null);
      const tags = [];
      const add = (t, w) => tags.push({ t, w });
      let leap = 0;
      for (let i = 1; i < ps.length; i++) leap = Math.max(leap, Math.abs(ps[i].m - ps[i - 1].m));
      if (leap >= 8) add(`${intervalName(leap)}大跳`, 3);
      else if (leap >= 5) add(`${intervalName(leap)}跳进`, 1.5);
      const lo = ps.length ? Math.min.apply(null, ps.map((n) => n.m)) : null;
      const hi = ps.length ? Math.max.apply(null, ps.map((n) => n.m)) : null;
      if (hi !== null && hi + k > age.hi) add(`高音 ${VC.noteName(hi + k)}`, 2 + 0.5 * (hi + k - age.hi));
      if (lo !== null && lo + k < age.lo) add(`低音 ${VC.noteName(lo + k)}`, 1);
      const longest = ps.reduce((m, n) => Math.max(m, n.d * spb), 0);
      if (longest >= 2.4) add(`长音 ${longest.toFixed(1)} 秒`, 1);
      if (ps.length) {
        const span = (ps[ps.length - 1].b + ps[ps.length - 1].d - ps[0].b) * spb;
        const rest = ns.some((n, i) => i > 0 && i < ns.length - 1 && n.m === null && n.d >= 0.5 - EPS);
        if (span >= 8 && !rest) add(`一句长 ${span.toFixed(0)} 秒，中间要换气`, 1.5);
      }
      if (ps.some((n) => n.d <= 0.25 + EPS)) add('十六分音符', 1.5);
      if (ps.some((n) => [0.75, 1.5, 3].some((d) => Math.abs(n.d - d) < EPS) && !(beat === 1.5 && Math.abs(n.d - 1.5) < EPS))) add('附点节奏', 1);
      if (ps.some((n) => {
        const off = n.b / beat - Math.floor(n.b / beat + EPS);
        return off > EPS && Math.floor((n.b + n.d - EPS) / beat) > Math.floor(n.b / beat + EPS);
      })) add('切分节奏', 1.5);
      if (ps.some((n) => S.degree(s, n.m).acc)) add('变化音', 1.5);
      if (hasWords && ns.some((n, i) => i > 0 && n.m !== null && !n.w && ns[i - 1].m !== null)) add('一字多音', 1);
      if (ps.length && ps[0].b - Math.floor(ps[0].b / bar + EPS) * bar >= bar / 2 - EPS) add('弱起', 0.5);
      const score = tags.reduce((t, x) => t + x.w, 0);
      return {
        idx,
        b0: p.b0,
        b1: p.b1,
        x0: S.secOf(s, p.b0),
        x1: S.secOf(s, p.b1),
        line: p.line,
        text: p.text,
        notes: ps,
        lo,
        hi,
        leap,
        tags,
        score,
        level: score >= 3.5 ? 2 : score >= 1.5 ? 1 : 0,
        rel: null,
      };
    });
    phrases.forEach((p, i) => {
      for (let j = 0; j < i && !p.rel; j++) {
        if (phrases[j].rel && phrases[j].rel.kind === 'same') continue;
        const kind = relation(p.notes, phrases[j].notes);
        if (kind) p.rel = { kind, to: j };
      }
    });
    const maxLeap = phrases.reduce((m, p) => Math.max(m, p.leap), 0);
    const rhythm = new Set();
    phrases.forEach((p) => p.tags.forEach((t) => {
      if (/十六分|附点|切分/.test(t.t)) rhythm.add(t.t);
    }));
    const span = r ? r.hi - r.lo : 0;
    const fast = s.bpm > age.bpm;
    let stars = 1;
    if (span > age.hi - age.lo) stars++;
    if (maxLeap >= 7) stars++;
    if (rhythm.size >= 2) stars++;
    if (phrases.some((p) => p.tags.some((t) => t.t === '变化音')) || fast) stars++;
    const notes = s.notes.filter((n) => n.m !== null);
    return {
      age,
      semis: k,
      suggested: sug.semis,
      outOfRange: sug.out,
      key: keyOf(s, k),
      origKey: keyOf(s, 0),
      time: S.timeLabel(s),
      bpm: Math.round(s.bpm),
      fast,
      seconds: notes.length ? S.secOf(s, notes[notes.length - 1].b + notes[notes.length - 1].d) - S.secOf(s, notes[0].b) : 0,
      range: r && { lo: r.lo + k, hi: r.hi + k, span },
      parts: S.multi(s) ? S.partList(s).map((p, i) => {
        const pr = S.range(S.view(s, i));
        return pr && { name: p.name, lo: pr.lo + k, hi: pr.hi + k };
      }).filter(Boolean) : null,
      maxLeap,
      rhythm: Array.from(rhythm),
      phrases,
      newCount: phrases.filter((p) => !p.rel || p.rel.kind === 'similar').length,
      hard: phrases.filter((p) => p.level > 0).sort((a, b) => b.score - a.score).slice(0, 3),
      stars: Math.min(5, stars),
    };
  }

  function warmup(s, an) {
    const age = an.age;
    let pattern = an.maxLeap >= 10 ? 'oct' : an.maxLeap >= 7 ? 'arp' : an.maxLeap >= 5 ? 'arp6' : 'p5';
    if (age.id === 'k') pattern = an.maxLeap >= 7 ? 'arp' : 'step3';
    if (pattern === 'oct' && age.id === 'g12') pattern = 'arp';
    let tonic = s.doMidi + an.semis;
    while (tonic > age.lo + 2) tonic -= 12;
    while (tonic < age.lo - 2) tonic += 12;
    const start = tonic >= age.lo - 2 && tonic <= age.lo + 2 ? tonic : age.lo;
    const top = an.range ? an.range.hi : age.hi;
    const high = VC.clamp(Math.max(top, age.hi), age.hi, age.hi + 3);
    const low = Math.min(start, age.lo) - 3;
    return { pattern, start, low, high, bpm: age.id === 'k' || age.id === 'g12' ? 80 : 90, dir: 1, cue: true };
  }

  // Lesson flow for the chosen length; each step can set up the practice or teaching page.
  function plan(song, s, an, lines, minutes) {
    const vocal = Math.max(0, song.tracks.findIndex((t) => /原唱|示范|范唱|人声/.test(t.label)));
    const accIdx = song.tracks.findIndex((t) => /伴奏/.test(t.label));
    const acc = accIdx >= 0 ? accIdx : vocal;
    const piano = s ? song.tracks.length : null;
    const n = an ? an.phrases.length : lines.filter((l) => l.text).length;
    const view = s ? 'jianpu' : 'lyrics';
    const slow = an && (an.fast || an.stars >= 3) ? 0.7 : 0.8;
    const steps = [];
    const p = (o) => steps.push(o);
    const wu = s ? warmup(s, an) : null;
    const pat = wu ? VC.PATTERNS.find((x) => x.id === wu.pattern) : null;
    p({
      w: 5,
      title: '组织教学与练声',
      text: wu
        ? `练「${pat.name}」，从 ${VC.noteName(wu.start)} 开始每轮升高半音，唱到 ${VC.noteName(wu.high)} 为止。${pat.tip}。`
        : '问好后做 3 到 5 分钟练声，从中声区开始，逐步升高。',
      action: { type: 'practice', cfg: wu },
    });
    p({
      w: 4,
      title: '导入与完整聆听',
      text: `完整播放一遍示范，请学生说出歌曲的情绪，数一数一共有几句（${n} 句）。${s ? `第二遍随音乐轻拍 ${an.time} 拍的强弱。` : ''}`,
      action: { type: 'teach', track: vocal, rate: 1, view: 'lyrics' },
    });
    p({
      w: 5,
      title: '按节奏读歌词',
      text: `放伴奏，${Math.round(slow * 100)}% 速度，老师带读、学生跟读歌词。${an && an.rhythm.length ? `重点读准${an.rhythm.join('、')}。` : ''}`,
      action: { type: 'teach', track: acc, rate: slow, view: 'lyrics' },
    });
    const reps = [];
    if (an) {
      an.phrases.forEach((ph) => {
        if (ph.rel && ph.rel.kind !== 'similar') reps.push(`第 ${ph.idx + 1} 句${ph.rel.kind === 'same' ? '与' : '是'}第 ${ph.rel.to + 1} 句${ph.rel.kind === 'same' ? '旋律相同' : '的移位重复'}`);
      });
    }
    p({
      w: 12,
      title: '分句学唱',
      text: `打开分句教学：${s ? '简谱视图，' : ''}每句听 2 遍，留出学生跟唱时间，${Math.round(slow * 100)}% 速度。${reps.length ? `${reps.slice(0, 3).join('，')}，可以先唱会前面的句子再迁移。` : ''}`,
      action: { type: 'teach', track: vocal, rate: slow, view, phrase: { idx: 0, reps: 2, follow: true, auto: true } },
    });
    if (an && an.hard.length) {
      p({
        w: 6,
        title: '难点突破',
        text: an.hard.map((h) => `第 ${h.idx + 1} 句「${h.text || `第 ${h.idx + 1} 句`}」：${h.tags.filter((t) => t.w >= 1).map((t) => t.t).join('、')}`).join('；') + '。用钢琴单弹旋律，放慢循环，唱准后再回到原唱。',
        action: { type: 'teach', track: piano, rate: 0.7, view, parts: 'mel', phrase: { idx: an.hard[0].idx, reps: 0, follow: false, auto: false } },
        hard: an.hard.map((h) => h.idx),
      });
    }
    p({
      w: 5,
      title: '完整演唱',
      text: `放伴奏完整演唱${an && an.semis ? `，${semisText(an.semis)}（${an.key}）` : ''}。${an && an.fast ? '先用 90% 速度唱熟，再回到原速。' : '注意声音统一、咬字清楚。'}`,
      action: { type: 'teach', track: acc, rate: an && an.fast ? 0.9 : 1, view: 'lyrics' },
    });
    p({ w: 3, title: '小结与拓展', text: '请学生说说本课唱得最好的一句，布置回家给家人演唱。可以加入拍手或简单动作表现歌曲。', action: null });
    const total = steps.reduce((t, x) => t + x.w, 0);
    steps.forEach((x) => {
      x.min = Math.max(2, Math.round((x.w * minutes) / total));
    });
    const main = steps.find((x) => x.title === '分句学唱');
    main.min += minutes - steps.reduce((t, x) => t + x.min, 0);
    let t = 0;
    steps.forEach((x) => {
      x.at = t;
      t += x.min;
    });
    return steps;
  }

  function goals(song, an) {
    const out = [`能用自然、有弹性的声音完整演唱《${song.title}》，咬字清楚。`];
    if (an) {
      const pts = [];
      if (an.maxLeap >= 5) pts.push(`${intervalName(an.maxLeap)}跳进`);
      if (an.rhythm.length) pts.push(an.rhythm.join('、'));
      if (an.phrases.some((p) => p.tags.some((t) => t.t === '变化音'))) pts.push('变化音');
      if (pts.length) out.push(`唱准歌曲中的${pts.join('和')}。`);
      out.push(`感受 ${an.time} 拍的强弱规律，能随音乐拍出节拍。`);
    }
    out.push('在演唱中表现歌曲的情绪，体验与同伴合作演唱的乐趣。');
    return out;
  }

  VC.LessonCore = { AGES, analyze, plan, warmup, goals, suggestSemis, semisText };

  // ---------- page ----------
  class Lesson {
    constructor(app) {
      this.app = app;
      this.song = null;
      this.score = null;
      this.lines = [];
      this.error = null;
      this.tok = 0;
    }

    get prefs() {
      const p = this.app.store.prefs;
      if (!p.lesson) p.lesson = { age: 'g12', minutes: 40, song: null };
      return p.lesson;
    }

    cfg(song) {
      if (!song.lesson) song.lesson = {};
      return song.lesson;
    }

    init() {
      VC.$('#ls-pdf').innerHTML = `${VC.icon('book')}导出教案 PDF`;
      VC.$('#ls-song').addEventListener('change', (e) => {
        const song = this.app.store.songs.find((x) => x.id === e.target.value);
        if (song) this.load(song);
      });
      VC.$('#ls-age').innerHTML = AGES.map((a) => `<button data-age="${a.id}">${a.name}</button>`).join('');
      VC.$$('#ls-age button').forEach((b) => b.addEventListener('click', () => {
        this.prefs.age = b.dataset.age;
        if (this.song) this.cfg(this.song).semis = null;
        this.app.save();
        this.render();
      }));
      VC.$('#ls-min').innerHTML = MINUTES.map((m) => `<button data-min="${m}">${m} 分钟</button>`).join('');
      VC.$$('#ls-min button').forEach((b) => b.addEventListener('click', () => {
        this.prefs.minutes = Number(b.dataset.min);
        this.app.save();
        this.render();
      }));
      VC.$('#ls-pdf').addEventListener('click', () => this.exportPdf());
    }

    show() {
      const songs = this.app.store.songs;
      const sel = VC.$('#ls-song');
      sel.innerHTML = songs.map((x) => `<option value="${VC.esc(x.id)}">${VC.esc(x.title)}</option>`).join('');
      const t = this.app.teach;
      const song = (this.song && songs.includes(this.song) && this.song)
        || (t.song && songs.includes(t.song) && t.song)
        || songs.find((x) => x.id === this.prefs.song)
        || songs.find((x) => x.builtin)
        || songs[0];
      if (!song) {
        this.song = null;
        VC.$('#ls-body').innerHTML = '<div class="empty">曲库里还没有歌曲</div>';
        return;
      }
      sel.value = song.id;
      this.load(song);
    }

    async load(song) {
      const tok = ++this.tok;
      this.song = song;
      this.prefs.song = song.id;
      this.app.save();
      VC.$('#ls-body').innerHTML = '<div class="empty">正在分析……</div>';
      let score = null;
      let lines = [];
      let error = null;
      const t = this.app.teach;
      if (t.song === song && t.status === 'ready') {
        score = t.score;
        lines = t.lines;
        error = t.scoreError;
      } else {
        try {
          if (song.lyrics && (await window.api.exists([song.lyrics]))[0]) lines = VC.parseLRC(VC.decodeText(await window.api.readFile(song.lyrics)));
        } catch (e) {
          lines = [];
        }
        if (song.score) {
          try {
            score = S.normalize(JSON.parse(VC.decodeText(await window.api.readFile(song.score))));
          } catch (e) {
            error = e.message || '曲谱文件无法读取';
          }
        }
      }
      if (tok !== this.tok) return;
      this.score = score;
      this.lines = lines;
      this.error = error;
      this.render();
    }

    analysis() {
      if (!this.score) return null;
      return analyze(this.score, this.lines, this.prefs.age, this.cfg(this.song).semis);
    }

    render() {
      const song = this.song;
      if (!song) return;
      VC.$$('#ls-age button').forEach((b) => b.classList.toggle('on', b.dataset.age === this.prefs.age));
      VC.$$('#ls-min button').forEach((b) => b.classList.toggle('on', Number(b.dataset.min) === this.prefs.minutes));
      const an = this.analysis();
      this.an = an;
      this.steps = plan(song, this.score, an, this.lines, this.prefs.minutes);
      const body = VC.$('#ls-body');
      const top = body.scrollTop;
      body.innerHTML = `<div class="ls-col">${an ? this.summaryHtml(an) + this.phrasesHtml(an) : this.noScoreHtml()}</div>
        <div class="ls-col">${this.warmupHtml(an)}${this.flowHtml()}${this.notesHtml()}</div>`;
      body.scrollTop = top;
      this.bind(body);
    }

    noScoreHtml() {
      const n = this.lines.filter((l) => l.text).length;
      return `<div class="ls-card"><h3>${VC.esc(this.song.title)}</h3>
        <p class="ls-warn">${this.error ? `曲谱文件有问题：${VC.esc(this.error)}。` : '这首歌还没有曲谱，无法分析音域、跳进和节奏难点。'}</p>
        <p>${n ? `已读到 ${n} 句歌词，课堂流程按歌词分句生成。` : '这首歌也没有歌词，课堂流程只能给出通用步骤。'}</p>
        <p>在「歌曲教学」页打开「曲谱与工具」，可以用 AI 制谱自动生成曲谱，生成后这里会给出完整分析。</p>
        <div class="tool-actions"><button class="btn btn-primary" id="ls-make">${VC.icon('wand')}去 AI 制谱</button></div></div>`;
    }

    summaryHtml(an) {
      const lo = 55;
      const hi = 81;
      const pct = (m) => `${((VC.clamp(m, lo, hi) - lo) / (hi - lo)) * 100}%`;
      const r = an.parts ? { lo: Math.min.apply(null, an.parts.map((p) => p.lo)), hi: Math.max.apply(null, an.parts.map((p) => p.hi)) } : an.range;
      if (an.parts) r.span = r.hi - r.lo;
      const partText = an.parts ? `<small class="ls-parts">${an.parts.map((p) => `${VC.esc(p.name)} ${VC.noteName(p.lo)}–${VC.noteName(p.hi)}`).join('　')}</small>` : '';
      const ticks = [];
      for (let m = lo; m <= hi; m++) if ([0, 4, 7].includes(m % 12)) ticks.push(`<span style="left:${pct(m)}">${VC.noteName(m)}</span>`);
      const sugText = an.suggested === an.semis ? '（建议调）' : `（建议 ${an.suggested ? semisText(an.suggested) : '原调'}）`;
      return `<div class="ls-card">
        <div class="ls-title"><h3>${VC.esc(this.song.title)}</h3><span class="ls-stars" title="综合难度">${'★'.repeat(an.stars)}<i>${'★'.repeat(5 - an.stars)}</i></span></div>
        <div class="ls-facts">
          <div><b>${VC.esc(an.origKey)}</b><span>原调</span></div>
          <div><b>${VC.esc(an.time)}</b><span>拍号</span></div>
          <div><b>${an.bpm}</b><span>拍 / 分钟${an.fast ? '，偏快' : ''}</span></div>
          <div><b>${Math.round(an.seconds)} 秒</b><span>演唱时长</span></div>
          <div><b>${an.phrases.length} 句</b><span>其中 ${an.newCount} 句是新旋律</span></div>
        </div>
        <div class="ls-range">
          <div class="ls-range-head"><span>音域（${VC.esc(an.age.name)}参考 ${VC.noteName(an.age.lo)}–${VC.noteName(an.age.hi)}）</span><b>${r ? `${an.parts ? '全部声部 ' : ''}${VC.noteName(r.lo)}–${VC.noteName(r.hi)}，跨 ${r.span} 个半音` : ''}</b></div>${partText}
          <div class="ls-track"><i class="age" style="left:${pct(an.age.lo)};right:calc(100% - ${pct(an.age.hi)})"></i>${r ? `<i class="song${r.lo < an.age.lo || r.hi > an.age.hi ? ' out' : ''}" style="left:${pct(r.lo)};right:calc(100% - ${pct(r.hi)})"></i>` : ''}</div>
          <div class="ls-ticks">${ticks.join('')}</div>
        </div>
        <div class="ls-key">
          <span>教学用调</span>
          <div class="stepper"><button class="btn btn-step" id="ls-k-down">${VC.icon('minus')}</button><div class="step-val">${VC.esc(an.key)}<small>${semisText(an.semis)}</small></div><button class="btn btn-step" id="ls-k-up">${VC.icon('plus')}</button></div>
          <span class="ls-hint">${sugText}${an.outOfRange > 0 && an.suggested === an.semis ? ' 移调后仍有音超出参考音域，可降低要求或只唱主歌。' : ''}</span>
        </div>
      </div>`;
    }

    phrasesHtml(an) {
      const rows = an.phrases.map((p) => {
        const rel = p.rel ? `<span class="ls-rel">${p.rel.kind === 'same' ? '同' : p.rel.kind === 'seq' ? '移位' : '似'}第 ${p.rel.to + 1} 句</span>` : '';
        const tags = p.tags.filter((t) => t.w >= 1).map((t) => `<span class="ls-tag${t.w >= 2 ? ' hot' : ''}">${VC.esc(t.t)}</span>`).join('');
        return `<div class="ls-row lv${p.level}">
          <div class="ls-no">${p.idx + 1}</div>
          <div class="ls-text"><div>${VC.esc(p.text || '（无歌词）')}${rel}</div><div class="ls-tags">${tags || '<span class="ls-none">无明显难点</span>'}</div></div>
          <div class="ls-lv">${LEVEL[p.level]}</div>
          <button class="btn" data-teach="${p.idx}" title="在歌曲教学页循环这一句">教这句</button>
        </div>`;
      }).join('');
      return `<div class="ls-card"><h3>分句分析</h3><div class="ls-rows">${rows}</div></div>`;
    }

    warmupHtml(an) {
      if (!an) return '';
      const wu = warmup(this.score, an);
      const pat = VC.PATTERNS.find((x) => x.id === wu.pattern);
      return `<div class="ls-card"><h3>练声建议</h3>
        <p><b>${VC.esc(pat.name)}</b>：从 ${VC.noteName(wu.start)} 开始，每轮升高半音，最高到 ${VC.noteName(wu.high)}，每分钟 ${wu.bpm} 拍。${an.maxLeap >= 5 ? `歌曲里有${intervalName(an.maxLeap)}跳进，先用琶音练习把跳进唱准。` : '歌曲以级进为主，用音阶练习连贯的气息。'}</p>
        <div class="tool-actions"><button class="btn btn-primary" id="ls-warm">${VC.icon('play')}去练声（已按这首歌设好）</button></div></div>`;
    }

    flowHtml() {
      const rows = this.steps.map((st, i) => `<div class="ls-step">
          <div class="ls-time">${st.at}–${st.at + st.min}<small>分钟</small></div>
          <div class="ls-step-body"><b>${VC.esc(st.title)}</b><p>${VC.esc(st.text)}</p></div>
          ${st.action && (st.action.type === 'practice' ? st.action.cfg : true) ? `<button class="btn" data-step="${i}">开始</button>` : ''}
        </div>`).join('');
      return `<div class="ls-card"><h3>课堂流程（${this.prefs.minutes} 分钟）</h3><div class="ls-steps">${rows}</div></div>`;
    }

    notesHtml() {
      return `<div class="ls-card"><h3>教学笔记</h3><textarea id="ls-notes" placeholder="写下这节课的安排、学生情况或需要提醒的地方，会随教案一起导出">${VC.esc(this.cfg(this.song).notes || '')}</textarea></div>`;
    }

    bind(body) {
      const on = (sel, fn) => {
        const el = VC.$(sel, body);
        if (el) el.addEventListener('click', fn);
      };
      on('#ls-make', () => this.makeScore());
      on('#ls-warm', () => this.runAction({ type: 'practice', cfg: warmup(this.score, this.an) }));
      on('#ls-k-down', () => this.setSemis(this.an.semis - 1));
      on('#ls-k-up', () => this.setSemis(this.an.semis + 1));
      VC.$$('[data-teach]', body).forEach((b) => b.addEventListener('click', () => {
        const idx = Number(b.dataset.teach);
        this.runAction({ type: 'teach', track: this.song.tracks.length, rate: 0.8, view: 'jianpu', parts: 'mel', phrase: { idx, reps: 0, follow: false, auto: false } }, true);
      }));
      VC.$$('[data-step]', body).forEach((b) => b.addEventListener('click', () => this.runAction(this.steps[Number(b.dataset.step)].action)));
      const notes = VC.$('#ls-notes', body);
      if (notes) {
        notes.addEventListener('input', () => {
          this.cfg(this.song).notes = notes.value;
          this.app.save();
        });
      }
    }

    setSemis(k) {
      this.cfg(this.song).semis = VC.clamp(k, -6, 6);
      this.app.save();
      this.render();
    }

    async makeScore() {
      await this.openTeach();
      this.app.tools.open(this.song);
    }

    async openTeach() {
      const t = this.app.teach;
      const song = this.song;
      if (t.song !== song || t.status !== 'ready') {
        this.app.practice.stop();
        await t.open(song);
      }
      this.app.go('teach');
      return t.song === song && t.status === 'ready';
    }

    // Sets up the practice or teaching page for a lesson step. Playback is left to the teacher.
    async runAction(a, keepView) {
      if (!a) return;
      if (a.type === 'practice') {
        if (!a.cfg) {
          this.app.go('practice');
          return;
        }
        this.app.practice.apply(a.cfg);
        this.app.go('practice');
        return;
      }
      if (!(await this.openTeach())) return;
      const t = this.app.teach;
      if (t.player.playing) t.toggle();
      const an = this.an;
      t.setRate(a.rate);
      t.setSemitones(an ? an.semis : t.player.semitones);
      if (a.parts && t.score) t.setPianoOption('pianoParts', a.parts);
      let track = a.track;
      if (track === null || track === undefined || track > t.song.tracks.length - 1 + t.player.virtualTracks) track = 0;
      t.setTrack(track);
      if (t.score && (a.view || keepView)) t.setView(a.view);
      if (a.phrase && t.coach.available()) {
        this.app.store.prefs.phrase = { reps: a.phrase.reps, follow: a.phrase.follow, auto: a.phrase.auto };
        this.app.save();
        if (!t.coach.on) t.coach.setOn(true);
        t.coach.render();
        t.coach.go(Math.min(a.phrase.idx, t.coach.units().length - 1), false);
      } else if (t.coach.on) {
        t.coach.setOn(false);
        t.player.seek(0);
      } else t.player.seek(0);
      t.renderControls();
    }

    // ---------- printable lesson plan ----------
    docHtml() {
      const song = this.song;
      const an = this.an;
      const s = this.score;
      const age = AGES.find((a) => a.id === this.prefs.age);
      const steps = this.steps.map((st) => `<tr><td class="pd-t">${st.at}–${st.at + st.min} 分</td><td><b>${VC.esc(st.title)}</b><br>${VC.esc(st.text)}</td></tr>`).join('');
      const facts = an
        ? `<table class="pd-facts"><tr><th>原调</th><td>${VC.esc(an.origKey)}</td><th>教学用调</th><td>${VC.esc(an.key)}（${semisText(an.semis)}）</td></tr>
          <tr><th>拍号 / 速度</th><td>${VC.esc(an.time)}，每分钟 ${an.bpm} 拍</td><th>音域</th><td>${an.parts ? an.parts.map((p) => `${VC.esc(p.name)} ${VC.noteName(p.lo)}–${VC.noteName(p.hi)}`).join('，') + '（教学用调）' : an.range ? `${VC.noteName(an.range.lo)}–${VC.noteName(an.range.hi)}（教学用调）` : ''}</td></tr>
          <tr><th>句数</th><td>${an.phrases.length} 句，新旋律 ${an.newCount} 句</td><th>综合难度</th><td>${'★'.repeat(an.stars)}${'☆'.repeat(5 - an.stars)}</td></tr></table>`
        : '<p>（这首歌没有曲谱，未做音域和难点分析。）</p>';
      const hard = an && an.hard.length
        ? `<ol>${an.hard.map((h) => `<li>第 ${h.idx + 1} 句「${VC.esc(h.text || '')}」：${VC.esc(h.tags.map((t) => t.t).join('、'))}</li>`).join('')}</ol>`
        : '<p>无明显难点句。</p>';
      const rows = an
        ? `<table class="pd-rows"><tr><th>句</th><th>歌词</th><th>难点</th><th>难度</th></tr>${an.phrases.map((p) => `<tr><td>${p.idx + 1}</td><td>${VC.esc(p.text || '')}${p.rel ? `（${p.rel.kind === 'same' ? '同' : p.rel.kind === 'seq' ? '移位重复' : '近似'}第 ${p.rel.to + 1} 句）` : ''}</td><td>${VC.esc(p.tags.filter((t) => t.w >= 1).map((t) => t.t).join('、'))}</td><td>${LEVEL[p.level]}</td></tr>`).join('')}</table>`
        : '';
      const notes = (this.cfg(song).notes || '').trim();
      const score = s
        ? `<h2>附：简谱（${VC.esc(S.keyLabel(s, 0))}，${VC.esc(S.timeLabel(s))}）</h2>${an.phrases.map((p, k) => `<div class="pd-sys">${VC.Jianpu.systemHtml(s, p.b0, p.b1, { final: k === an.phrases.length - 1 })}</div>`).join('')}`
        : '';
      return `<h1>《${VC.esc(song.title)}》教案</h1>
        <div class="pd-sub">${VC.esc(age.name)} · ${this.prefs.minutes} 分钟${song.artist ? ` · ${VC.esc(song.artist)}` : ''}</div>
        <h2>一、教学内容分析</h2>${facts}
        <h2>二、教学目标</h2><ol>${goals(song, an).map((g) => `<li>${VC.esc(g)}</li>`).join('')}</ol>
        <h2>三、教学重点与难点</h2>${hard}
        <h2>四、教学过程</h2><table class="pd-steps">${steps}</table>
        ${rows ? `<h2>五、分句分析</h2>${rows}` : ''}
        ${notes ? `<h2>${rows ? '六' : '五'}、教学笔记</h2><p class="pd-notes">${VC.esc(notes)}</p>` : ''}
        ${score}`;
    }

    async exportPdf(target) {
      if (!this.song) return null;
      const doc = VC.$('#print-doc');
      doc.innerHTML = this.docHtml();
      document.body.classList.add('printing');
      VC.$$('.pd-sys .jp-sys', doc).forEach((sys) => {
        sys.style.setProperty('--jp', '26px');
        sys.classList.toggle('wrap', sys.scrollWidth > sys.clientWidth + 1);
        VC.Jianpu.drawArcs(this.score, sys);
      });
      try {
        const p = await window.api.printPdf(`${this.song.title}-教案.pdf`, target || null);
        if (p && !target) VC.toast('教案已导出');
        return p;
      } finally {
        document.body.classList.remove('printing');
        doc.innerHTML = '';
      }
    }
  }

  VC.Lesson = Lesson;
})(window.VC);

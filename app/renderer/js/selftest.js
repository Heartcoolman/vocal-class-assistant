'use strict';
// Automated end-to-end checks, only loaded when the app is started with --selftest=<phase>.
(async function (VC) {
  const api = window.api;
  const app = VC.app;
  const phase = app.info.selftest;
  const out = await api.selftest.arg('out');
  const results = [];
  const notes = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const check = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail: detail === undefined ? null : detail });
  };
  const shot = (n) => api.selftest.capture(`${out}/${n}.png`);
  const waitFor = async (fn, ms, step) => {
    const end = performance.now() + (ms || 5000);
    while (performance.now() < end) {
      if (fn()) return true;
      await sleep(step || 20);
    }
    return !!fn();
  };
  const curText = () => VC.$('#ly-cur').textContent.trim();
  const stampOf = (t) => {
    const cs = Math.round(t * 100);
    return `[${String(Math.floor(cs / 6000)).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}]`;
  };
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const key = (k, target) => (target || document).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const teach = app.teach;
  const player = teach.player;
  const lib = app.library;
  const pr = app.practice;

  // ---------------- engine (offline) ----------------
  // sched: [{at, change}] - each change is sent while rendering is suspended at context time `at`.
  async function renderOffline(input, sr, seconds, sched) {
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sr), sr);
    const node = await SignalsmithStretch(ctx, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    await node.addBuffers([input]);
    node.connect(ctx.destination);
    for (const s of sched.filter((c) => !c.at)) node.schedule(s.change);
    await node.latency();
    sched.filter((c) => c.at).forEach((c) => {
      ctx.suspend(c.at).then(async () => {
        node.schedule(c.change);
        await node.latency();
        ctx.resume();
      });
    });
    const buf = await ctx.startRendering();
    return buf.getChannelData(0);
  }

  function bursts(x, sr) {
    const hop = Math.round(sr * 0.004);
    const env = [];
    for (let i = 0; i + hop <= x.length; i += hop) {
      let e = 0;
      for (let k = 0; k < hop; k++) e += x[i + k] * x[i + k];
      env.push(e);
    }
    const max = Math.max.apply(null, env);
    const out = [];
    let cur = null;
    env.forEach((e, i) => {
      if (e > max * 0.05) {
        if (!cur) cur = { w: 0, s: 0 };
        cur.w += e;
        cur.s += e * (i + 0.5) * hop / sr;
      } else if (cur) {
        out.push(cur.s / cur.w);
        cur = null;
      }
    });
    if (cur) out.push(cur.s / cur.w);
    return out;
  }

  function peakFreq(x, sr, from, n) {
    let best = 0;
    let bestF = 0;
    const seg = x.subarray(from, from + n);
    const mag = (f) => {
      let re = 0;
      let im = 0;
      for (let i = 0; i < seg.length; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (seg.length - 1));
        const ph = (2 * Math.PI * f * i) / sr;
        re += seg[i] * w * Math.cos(ph);
        im -= seg[i] * w * Math.sin(ph);
      }
      return re * re + im * im;
    };
    for (let f = 300; f <= 700; f += 1) {
      const m = mag(f);
      if (m > best) {
        best = m;
        bestF = f;
      }
    }
    for (let f = bestF - 1; f <= bestF + 1; f += 0.05) {
      const m = mag(f);
      if (m > best) {
        best = m;
        bestF = f;
      }
    }
    return bestF;
  }

  async function engine() {
    const sr = 44100;
    const len = sr * 12;
    const clicks = new Float32Array(len);
    const at = [1.0, 3.0, 8.0];
    at.forEach((t) => {
      const s = Math.round(t * sr);
      for (let i = 0; i < sr * 0.05; i++) clicks[s + i] = 0.8 * Math.sin((2 * Math.PI * 1000 * i) / sr) * Math.sin((Math.PI * i) / (sr * 0.05));
    });
    const center = 0.025;
    for (const cfg of [{ rate: 1, semitones: 0 }, { rate: 0.8, semitones: 0 }, { rate: 0.8, semitones: -2 }, { rate: 0.6, semitones: 3 }]) {
      const y = await renderOffline(clicks, sr, 12 / cfg.rate + 1, [{ change: { output: 0, input: 0, rate: cfg.rate, semitones: cfg.semitones, active: true } }]);
      const got = bursts(y, sr);
      const exp = at.map((t) => (t + center) / cfg.rate);
      const err = exp.map((e, i) => (got[i] === undefined ? 99 : got[i] - e));
      const maxErr = Math.max.apply(null, err.map(Math.abs));
      check(`引擎时间对齐 rate=${cfg.rate} semitones=${cfg.semitones}（原曲 1/3/8 秒的音头应出现在 ${exp.map((e) => e.toFixed(3)).join('/')} 秒）`, got.length === 3 && maxErr < 0.03, { measured: got.map(r3), errorsSec: err.map(r3) });
    }

    // seek mid-playback, sent 0.16 s ahead as the player does: at output 5.0 s jump to input 7.5 s
    const y = await renderOffline(clicks, sr, 9, [
      { change: { output: 0, input: 0, rate: 0.8, active: true } },
      { at: 4.84, change: { output: 5.0, input: 7.5, rate: 0.8, active: true } },
    ]);
    const got = bursts(y, sr);
    const expSeek = [(1 + center) / 0.8, (3 + center) / 0.8, 5 + (8 + center - 7.5) / 0.8];
    const errS = expSeek.map((e, i) => (got[i] === undefined ? 99 : got[i] - e));
    check('引擎拖动定位：输出第 5 秒跳到原曲 7.5 秒，原曲第 8 秒音头应在 5.656 秒', got.length === 3 && Math.max.apply(null, errS.map(Math.abs)) < 0.03, { measured: got.map(r3), errorsSec: errS.map(r3) });

    // starts inactive (as after loading), plays, pauses, resumes elsewhere
    const yp = await renderOffline(clicks, sr, 9, [
      { change: { output: 0, input: 0, rate: 1, active: false } },
      { at: 0.3, change: { output: 0.46, input: 0, rate: 1, active: true } },
      { at: 2.0, change: { output: 2.16, input: 1.7, rate: 1, active: false } },
      { at: 4.0, change: { output: 4.16, input: 7.5, rate: 1, active: true } },
    ]);
    const gp = bursts(yp, sr);
    const expP = [0.46 + 1 + center, 4.16 + 0.5 + center];
    check('引擎暂停后恢复：先静止、0.46 秒开始播放，原曲 1 秒音头在 1.485 秒；暂停后在原曲 7.5 秒恢复，8 秒音头在 4.685 秒；暂停期间无声', gp.length === 2 && Math.abs(gp[0] - expP[0]) < 0.03 && Math.abs(gp[1] - expP[1]) < 0.03, { measured: gp.map(r3) });

    // every node of every freshly created context must actually run (guards the worklet start-up bug)
    const files = await Promise.all(['builtin:demo/早安小太阳-示范.wav', 'builtin:demo/早安小太阳-伴奏.wav'].map((f) => api.readFile(f)));
    const runs = [];
    for (let k = 0; k < 10; k++) {
      const p = new VC.SongPlayer();
      await p.load(files.map(VC.bytesToArrayBuffer));
      p.seek(0.5);
      p.play();
      await sleep(500);
      const its = p.nodes.map((n) => n.inputTime);
      runs.push(its.every((v) => v > 0.6) && p.level() > 0.005 ? 1 : 0);
      await p.close();
    }
    check('引擎可靠性：连续新建 10 次播放器，两条音轨每次都在运行且有声音', runs.every((v) => v === 1), runs.join(''));

    const sine = new Float32Array(sr * 4);
    for (let i = 0; i < sine.length; i++) sine[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    for (const cfg of [{ rate: 1, semitones: 0, f: 440 }, { rate: 0.8, semitones: 0, f: 440 }, { rate: 0.8, semitones: -2, f: 440 * Math.pow(2, -2 / 12) }, { rate: 0.6, semitones: 6, f: 440 * Math.pow(2, 0.5) }]) {
      const yy = await renderOffline(sine, sr, 3, [{ change: { output: 0, input: 0, rate: cfg.rate, semitones: cfg.semitones, active: true } }]);
      const f = peakFreq(yy, sr, sr, 8192);
      check(`音高 rate=${cfg.rate} semitones=${cfg.semitones}：440Hz 输入应输出 ${cfg.f.toFixed(1)}Hz`, Math.abs(f - cfg.f) < 2, { measuredHz: Math.round(f * 10) / 10 });
    }
  }

  // ---------------- full UI flow (real-time) ----------------
  async function openFromLibrary(title) {
    app.go('library');
    await sleep(100);
    const card = VC.$$('.card').find((c) => c.querySelector('.card-title').textContent === title);
    if (!card) return false;
    card.click();
    return waitFor(() => teach.status === 'ready' || teach.status === 'missing' || teach.status === 'error', 15000);
  }

  function seekByPointer(sec) {
    const seek = VC.$('#seek');
    const r = seek.getBoundingClientRect();
    const x = r.left + (sec / player.duration) * r.width;
    const y = r.top + r.height / 2;
    seek.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, pointerId: 7, bubbles: true }));
    seek.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerId: 7, bubbles: true }));
    return () => seek.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, pointerId: 7, bubbles: true }));
  }

  async function full() {
    const sampleDir = await api.selftest.arg('sample-dir');
    const tmpSong = await api.selftest.arg('tmp-song');
    check('首次启动内置示例曲', app.store.songs.some((s) => s.builtin && s.title === '早安小太阳'));
    check('启动默认进入练声页', app.page === 'practice');
    await sleep(400);
    await shot('01-练声页');
    app.go('library');
    await sleep(300);
    await shot('02-曲库');

    // --- demo song, 0.8x timing ---
    check('打开示例曲', await openFromLibrary('早安小太阳'), teach.status);
    check('示例曲有两条音轨且显示切换', player.nodes.length === 2 && !VC.$('#grp-track').hidden);
    check('示例曲歌词解析', teach.lines.filter((l) => l.text).length === 8, teach.lines.length);
    await sleep(300);
    await shot('03-歌曲教学-就绪');
    VC.$('#seg-rate [data-rate="0.8"]').click();
    check('点击 0.8× 生效', player.rate === 0.8);
    await sleep(1200);
    check('暂停闲置后音频上下文已挂起（节省 CPU）', player.ctx.state === 'suspended', player.ctx.state);
    const wall0 = performance.now();
    VC.$('#btn-play').click();
    await waitFor(() => player.segs.some((s) => s.active), 3000);
    const t0 = player.segs.find((s) => s.active).t;
    let firstLine = null;
    let firstSound = null;
    let at96 = null;
    const levels = [];
    const drift = [];
    // The moment the app writes the line into the page, independent of this loop's polling delay.
    let litByDom = null;
    const mo = new MutationObserver(() => {
      if (litByDom === null && curText() === '早上好呀小太阳') litByDom = VC.heardTime(player.ctx) - t0;
    });
    mo.observe(VC.$('#ly-cur'), { childList: true, characterData: true, subtree: true });
    const frames = [];
    let lastFrame = performance.now();
    const slow = [];
    const longTasks = [];
    let clockOff = 0;
    const po = new PerformanceObserver((list) => list.getEntries().forEach((e) => longTasks.push([r3(e.startTime / 1000 + clockOff), Math.round(e.duration)])));
    po.observe({ entryTypes: ['longtask'] });
    const rafLoop = (now) => {
      clockOff = VC.heardTime(player.ctx) - t0 - now / 1000;
      if (frames.length && now - lastFrame > 40) slow.push([r3(VC.heardTime(player.ctx) - t0), Math.round(now - lastFrame)]);
      frames.push(now - lastFrame);
      lastFrame = now;
      if (VC.heardTime(player.ctx) - t0 < 11) requestAnimationFrame(rafLoop);
    };
    requestAnimationFrame(rafLoop);
    const L = await player.nodes[0].latency();
    player.nodes[0].setUpdateInterval(0.05, (it) => {
      if (VC.heardTime(player.ctx) - t0 > 0.5) drift.push(it - (player._posAt(player.ctx.currentTime) + L));
    });
    while (VC.heardTime(player.ctx) - t0 < 11.0) {
      await sleep(10);
      const el = VC.heardTime(player.ctx) - t0;
      if (firstSound === null && player.level() > 0.003) firstSound = (performance.now() - wall0) / 1000;
      if (firstLine === null && curText() === '早上好呀小太阳') firstLine = el;
      if (at96 === null && el >= 9.6) at96 = { el: r3(el), pos: r3(player.position()), text: curText() };
      if (Math.abs(el - 9.0) < 0.02 || Math.abs(el - 5) < 0.02) levels.push(player.level());
    }
    levels.push(player.level());
    mo.disconnect();
    const fs = frames.slice(1).sort((a, b) => a - b);
    check('0.8× 播放：原曲第 8 秒的歌词在播放后约 10 秒亮起（以页面写入歌词的时刻计）', litByDom !== null && Math.abs(litByDom - 10) < 0.06, {
      litAtSec: litByDom && r3(litByDom),
      polledSec: firstLine && r3(firstLine),
      frameMsP50: Math.round(fs[fs.length >> 1]),
      frameMsMax: Math.round(fs[fs.length - 1]),
      slowFrames: slow.slice(0, 6),
      longTasks: longTasks.slice(0, 6),
    });
    po.disconnect();
    check('0.8× 播放：9.6 秒时仍未提前换句（位置约 7.68 秒）', at96 && at96.pos < 8 && at96.text !== '早上好呀小太阳', at96);
    check('有声音输出（RMS 电平）', levels.filter((l) => l > 0.005).length >= 2, levels.map((l) => r3(l)));
    check('从点击播放到出声 < 0.5 秒', firstSound !== null && firstSound < 0.5, firstSound && r3(firstSound));
    player.nodes[0].setUpdateInterval(0.1, null);
    // The engine reports mapping(t + outLatency) + inLatency; only the sum is known, so at 0.8x a fixed
    // offset of up to 0.2 x outLatency remains. Drift would show as spread, not as that offset.
    const sd = drift.slice().sort((a, b) => a - b);
    const q = (f) => Math.round(sd[Math.min(sd.length - 1, Math.floor(sd.length * f))] * 1000);
    check('歌词时钟与引擎实际播放位置一致（固定偏差 < 25ms，波动 p10–p90 < 20ms）', sd.length > 50 && Math.abs(q(0.5)) < 25 && q(0.9) - q(0.1) < 20, { reports: sd.length, medianMs: q(0.5), p10Ms: q(0.1), p90Ms: q(0.9) });
    await shot('04-歌曲教学-0.8倍第一句');

    // --- pitch down twice while playing ---
    const before = player.position();
    VC.$('#pitch-down').click();
    VC.$('#pitch-down').click();
    await sleep(1000);
    const after = player.position();
    check('播放中降两个半音：速度保持 0.8、调 -2', player.rate === 0.8 && player.semitones === -2 && VC.$('#pitch-val').textContent.indexOf('−2') === 0);
    check('降调后没有从头播放，1 秒内前进约 0.8 秒', after - before > 0.6 && after - before < 1.0, { before: r3(before), after: r3(after) });
    // --- switch track ---
    const b2 = player.position();
    VC.$$('#seg-track button')[1].click();
    await sleep(600);
    const a2 = player.position();
    check('切换到伴奏：保持位置、速度、调和播放状态', player.track === 1 && player.playing && a2 - b2 > 0.3 && a2 - b2 < 0.7 && player.rate === 0.8 && player.semitones === -2, { before: r3(b2), after: r3(a2) });
    check('切换后伴奏音轨增益为 1、示范为 0', player.gains[1].gain.value > 0.9 && player.gains[0].gain.value < 0.1, player.gains.map((g) => r3(g.gain.value)));
    // --- pause / resume ---
    VC.$('#btn-play').click();
    await sleep(500);
    const pz1 = player.position();
    await sleep(700);
    const pz2 = player.position();
    check('暂停后位置不变、歌词停住', !player.playing && Math.abs(pz2 - pz1) < 0.001, { p1: r3(pz1), p2: r3(pz2) });
    VC.$('#btn-play').click();
    await sleep(800);
    const pr1 = player.position();
    check('恢复播放从暂停处继续', player.playing && pr1 > pz2 && pr1 - pz2 < 0.9, { paused: r3(pz2), resumed: r3(pr1) });
    check('暂停后恢复仍有声音', player.level() > 0.005, r3(player.level()));
    {
      const ctx = player.ctx;
      ctx.resume = () => sleep(150).then(() => AudioContext.prototype.resume.call(ctx));
      teach.toggle();
      await waitFor(() => ctx.state === 'suspended', 3000);
      const x0 = player.position();
      teach.toggle();
      await sleep(700);
      delete ctx.resume;
      check('音频设备唤醒较慢（150 ms）时，暂停后恢复播放仍然有效', player.playing && player.position() > x0 + 0.1 && player.level() > 0.005, { pos: r3(player.position()), from: r3(x0), level: r3(player.level()) });
    }
    // --- drag to 20 s ---
    const release = seekByPointer(20);
    await sleep(40);
    const dragText = curText();
    release();
    await sleep(500);
    check('拖到原曲第 20 秒：立即显示第 4 句「花儿点头笑洋洋」', dragText === '花儿点头笑洋洋', dragText);
    check('拖动后从 20 秒附近继续播放', Math.abs(player.position() - 20 - 0.5 * 0.8) < 0.25 && curText() === '花儿点头笑洋洋', { pos: r3(player.position()) });
    await shot('05-歌曲教学-拖动到20秒');
    // --- keyboard ---
    const k1 = player.position();
    key('ArrowLeft');
    await sleep(300);
    check('左方向键后退 5 秒', Math.abs(player.position() - (k1 - 5 + 0.3 * 0.8)) < 0.25, { before: r3(k1), after: r3(player.position()) });
    key(' ');
    await sleep(200);
    check('空格暂停', !player.playing);
    app.go('library');
    const search = VC.$('#lib-search');
    search.focus();
    key(' ', search);
    await sleep(150);
    check('输入框获得焦点时空格不触发播放', document.activeElement === search && !player.playing);
    search.blur();
    app.go('teach');
    key(' ');
    await sleep(300);
    check('空格继续播放', player.playing);

    // --- fullscreen ---
    await api.setFullscreen(true);
    const fsOn = await waitFor(() => app.fullscreen && document.body.classList.contains('fullscreen'), 5000);
    await sleep(1200);
    check('进入全屏', fsOn);
    await shot('06-全屏');
    VC.$('#seg-rate [data-rate="0.9"]').click();
    VC.$('#pitch-up').click();
    VC.$$('#seg-track button')[0].click();
    const rel2 = seekByPointer(28.5);
    await sleep(30);
    rel2();
    await sleep(400);
    check('全屏下调速、升调、切音轨、拖动均生效', player.rate === 0.9 && player.semitones === -1 && player.track === 0 && curText() === '声音飞向蓝天上', { text: curText(), pos: r3(player.position()) });
    VC.$('#btn-play').click();
    await sleep(200);
    check('全屏下暂停', !player.playing);
    key('Escape');
    const fsOff = await waitFor(() => !app.fullscreen, 5000);
    await sleep(900);
    check('Esc 退出全屏', fsOff);

    // leave demo at 0.8x / -2 / 伴奏 for the restart check
    VC.$('#seg-rate [data-rate="0.8"]').click();
    VC.$('#pitch-down').click();
    VC.$$('#seg-track button')[1].click();
    // end-of-song: seek near end, play, should stop at end
    seekByPointer(player.duration - 0.6)();
    VC.$('#btn-play').click();
    await waitFor(() => !player.playing, 4000);
    check('播放到结尾自动停止', !player.playing && player.position() >= player.duration - 0.05, r3(player.position()));
    VC.$('#btn-play').click();
    await sleep(400);
    check('结尾后再按播放从头开始', player.playing && player.position() < 1, r3(player.position()));
    VC.$('#btn-play').click();
    seekByPointer(16.5)();

    // --- practice must stop song / song page must stop practice ---
    VC.$('#btn-play').click();
    await sleep(300);
    app.go('practice');
    await sleep(200);
    check('离开歌曲页时歌曲可继续（顶部显示正在播放）', player.playing && !VC.$('#now-playing').hidden);
    await shot('07-练声页-顶部正在播放');

    // --- import: real file drop onto the library page ---
    app.go('library');
    await sleep(150);
    const dropped = [`${sampleDir}/小雨沙沙.mp3`, `${sampleDir}/小雨沙沙-示范.m4a`, tmpSong, `${sampleDir}/小雨沙沙.lrc`];
    const countBefore = app.store.songs.length;
    await api.selftest.drop(dropped, Math.round(innerWidth / 2), Math.round(innerHeight / 2));
    await waitFor(() => app.store.songs.length >= countBefore + 3, 5000);
    await sleep(200);
    const added = app.store.songs.filter((s) => dropped.includes(s.tracks[0].path));
    check('拖入 MP3、M4A、WAV、LRC 到曲库页：导入 3 首歌（LRC 文件不被当作歌曲）', added.length === 3 && app.store.songs.length === countBefore + 3, added.map((s) => s.title));
    const mp3 = added.find((s) => /\.mp3$/.test(s.tracks[0].path) && s.title === '小雨沙沙');
    const m4a = added.find((s) => /\.m4a$/.test(s.tracks[0].path));
    check('MP3 自动关联同名 LRC', mp3 && /小雨沙沙\.lrc$/.test(mp3.lyrics || ''), mp3 && mp3.lyrics);
    check('M4A 无同名歌词时不关联', m4a && !m4a.lyrics);
    check('按文件名识别音轨类型（含"示范"→示范）', m4a && m4a.tracks[0].label === '示范');
    const dup = await lib.importPaths([`${sampleDir}/小雨沙沙.mp3`]);
    check('重复导入同一文件被跳过', dup.length === 0);
    app.go('library');
    const search2 = VC.$('#lib-search');
    search2.value = '小雨';
    search2.dispatchEvent(new Event('input'));
    await sleep(100);
    check('搜索歌名「小雨」', VC.$$('.card').length === 2, VC.$$('.card .card-title').map((e) => e.textContent));
    search2.value = '原创';
    search2.dispatchEvent(new Event('input'));
    await sleep(100);
    check('搜索歌手「原创」', VC.$$('.card').length === 1 && VC.$('.card .card-title').textContent === '早安小太阳');
    search2.value = '';
    search2.dispatchEvent(new Event('input'));
    VC.$$('.chip').find((c) => c.textContent === '示例').click();
    await sleep(100);
    check('按分类「示例」筛选', VC.$$('.card').length === 1);
    VC.$$('.chip').find((c) => c.textContent === '全部').click();
    await sleep(100);
    check('切回「全部」', VC.$$('.card').length === 4);
    // edit dialog: rename + category
    const tmpRec = added.find((s) => s.tracks[0].path === tmpSong);
    lib.edit(tmpRec);
    await sleep(100);
    await shot('08-编辑歌曲');
    VC.$('#ed-title').value = '临时测试歌';
    VC.$('#ed-artist').value = '测试老师';
    VC.$('#ed-cat').value = '测试分类';
    VC.$('#ed-save').click();
    await sleep(150);
    check('编辑歌名、歌手、分类并保存', tmpRec.title === '临时测试歌' && tmpRec.artist === '测试老师' && tmpRec.category === '测试分类' && VC.$$('.chip').some((c) => c.textContent === '测试分类'));
    await shot('09-曲库-导入后');

    check('打开导入的 MP3', await openFromLibrary('小雨沙沙') && teach.song === mp3 && teach.status === 'ready');
    check('当前歌曲切换后旧歌曲已停止', !player.playing);
    check('MP3 歌词 6 句', teach.lines.filter((l) => l.text).length === 6);
    check('单音轨时隐藏音轨切换', VC.$('#grp-track').hidden);
    VC.$('#btn-play').click();
    await sleep(1500);
    check('MP3 有声音', player.playing && player.level() > 0.005, { level: r3(player.level()), playing: player.playing, pos: r3(player.position()), state: player.ctx.state, segs: player.segs });
    VC.$('#seg-rate [data-rate="0.7"]').click();
    VC.$('#pitch-up').click();
    await sleep(500);
    VC.$('#btn-play').click();
    check('导入歌曲设置 0.7× / +1 已记录', mp3.settings.rate === 0.7 && mp3.settings.semitones === 1);

    VC.$$('.chip');
    app.go('library');
    await sleep(100);
    VC.$$('.card').find((c) => c.dataset.id === m4a.id).click();
    await waitFor(() => teach.song === m4a && teach.status === 'ready', 15000);
    check('打开 M4A（AAC 解码）', teach.status === 'ready' && player.duration > 30, r3(player.duration));
    await sleep(200);
    check('无歌词时显示提示和导入入口', !!VC.$('#btn-pick-lrc') && /还没有歌词/.test(VC.$('#ly-cur').textContent));
    VC.$('#btn-play').click();
    await sleep(1500);
    check('无歌词也能正常播放', player.playing && player.level() > 0.005 && player.position() > 1, r3(player.position()));
    await shot('10-无歌词');
    await api.selftest.drop([`${sampleDir}/小雨沙沙.lrc`], Math.round(innerWidth / 2), Math.round(innerHeight / 2));
    await waitFor(() => teach.lines.filter((l) => l.text).length === 6, 5000);
    check('把 LRC 拖到歌曲页后歌词出现并记入曲库', teach.lines.filter((l) => l.text).length === 6 && /小雨沙沙\.lrc$/.test(m4a.lyrics || ''));
    VC.$('#btn-play').click();

    // --- practice ---
    VC.$('#btn-play').click();
    await sleep(300);
    app.go('practice');
    pr.selectPattern('p5');
    Object.assign(app.store.prefs.practice, { start: 60, bpm: 200, dir: 1, low: 60, high: 69, cue: false });
    pr.updateSettings();
    const hl = [];
    const orig = pr.setHighlight.bind(pr);
    pr.setHighlight = (idx) => {
      if (idx !== pr.activeIdx && pr.piano.ctx) hl.push({ idx, t: VC.heardTime(pr.piano.ctx), key: pr.key });
      orig(idx);
    };
    VC.$('#pr-start').click();
    await sleep(800);
    check('开始练声时歌曲自动暂停', !player.playing);
    await shot('11-练声进行中');
    await waitFor(() => pr.state === 'idle', 20000);
    await sleep(900);
    const log1 = pr.log.map((l) => l.key);
    check('五度型 C4 起逐轮升半音，音域 C4–A4：弹 C、♯C、D 三轮后自动停止', JSON.stringify(log1) === '[60,61,62]' && pr.stoppedByRange && pr.stoppedByRange.key === 63, { keys: log1 });
    check('自动停止时显示原因', /超出练习音域/.test(VC.$('#pr-status').textContent), VC.$('#pr-status').textContent);
    // highlight sync: every scheduled note should get a highlight within 40 ms of its start
    const noteEvents = [];
    pr.log.forEach((l) => {
      const beat = 60 / 200;
      let t = l.t0;
      VC.PATTERNS[0].deg.forEach((d, i) => {
        noteEvents.push({ i, t });
        t += (i === 8 ? 2 : 1) * beat;
      });
    });
    const lags = noteEvents.map((ne) => {
      const h = hl.find((x) => x.idx === ne.i && x.t >= ne.t - 0.02 && x.t < ne.t + 0.2);
      return h ? h.t - ne.t : null;
    });
    check('练声高亮与音符同步（每个音的高亮延迟 < 40ms）', lags.every((l) => l !== null && l < 0.04 && l > -0.02), { notes: lags.length, maxLagMs: Math.round(Math.max.apply(null, lags.map((l) => (l === null ? 9 : l))) * 1000) });
    await shot('12-练声自动停止');

    pr.selectPattern('arp6');
    Object.assign(app.store.prefs.practice, { start: 63, bpm: 240, dir: -1, low: 60, high: 79, cue: true });
    pr.updateSettings();
    VC.$('#pr-start').click();
    await waitFor(() => pr.state === 'idle', 25000);
    const log2 = pr.log.map((l) => l.key);
    check('琶音型 ♭E4 起逐轮降半音（带和弦提示），最低 C4：弹 4 轮后停止', JSON.stringify(log2) === '[63,62,61,60]', { keys: log2 });

    Object.assign(app.store.prefs.practice, { start: 60, bpm: 240, dir: 1, low: 48, high: 84, cue: false });
    pr.selectPattern('arp');
    VC.$('#pr-loop').click();
    VC.$('#pr-start').click();
    await waitFor(() => pr.log.length >= 3, 15000);
    check('只练当前调：连续 3 轮保持 1=C', pr.log.slice(0, 3).every((l) => l.key === 60), pr.log.map((l) => l.key));
    VC.$('#pr-start').click();
    check('练声暂停', pr.state === 'paused');
    await sleep(400);
    check('练声暂停后无声音', pr.piano.sounding === 0, pr.piano.sounding);
    VC.$('#pr-start').click();
    await sleep(500);
    check('练声继续', pr.state === 'playing');
    VC.$('#pr-loop').click();
    await sleep(300);
    VC.$$('#tabs .tab').find((t) => t.dataset.page === 'teach').click();
    await sleep(500);
    check('切到歌曲页时练声停止且无残留声音', pr.state === 'idle' && pr.piano.sounding === 0, { state: pr.state, voices: pr.piano.sounding });
    check('切到歌曲页后歌曲未自动播放', !player.playing);

    Object.assign(app.store.prefs.practice, { start: 60, bpm: 90, dir: 1, low: 57, high: 77, cue: true });
    pr.selectPattern('p5');
    pr.updateSettings();
    const blocked = await api.selftest.blocked();
    check('模拟断网：全程没有任何网络请求（非本地请求全部拦截并计数）', blocked.length === 0, blocked.slice(0, 5));
    await app.saveNow();
    notes.demoSettings = app.store.songs.find((s) => s.builtin).settings;
  }

  // ---------------- after restart ----------------
  async function persist() {
    const tmpSong = await api.selftest.arg('tmp-song');
    const demo = app.store.songs.find((s) => s.builtin);
    check('重启后示例曲设置仍在（0.8× / 降2 / 伴奏）', demo.settings.rate === 0.8 && demo.settings.semitones === -2 && demo.settings.track === 1, demo.settings);
    const mp3 = app.store.songs.find((s) => s.title === '小雨沙沙' && /\.mp3$/.test(s.tracks[0].path));
    check('重启后导入的歌曲仍在曲库', !!mp3 && app.store.songs.length === 4, app.store.songs.map((s) => s.title));
    app.go('library');
    await waitFor(() => Object.keys(lib.missing).length > 0, 3000);
    const tmpRec = app.store.songs.find((s) => s.tracks[0].path === tmpSong);
    check('被删除的文件在曲库标记为失效', tmpRec && lib.missing[tmpRec.id] && VC.$$('.card .badge.warn').length === 1);
    await shot('13-重启后曲库');
    check('打开失效歌曲提示重新选择', await openFromLibrary('临时测试歌') && teach.status === 'missing' && !!VC.$('#stage-msg [data-reselect]'));
    await shot('14-文件失效');
    check('重启后打开导入的 MP3', await openFromLibrary('小雨沙沙') && teach.song === mp3 && teach.status === 'ready');
    check('导入歌曲的速度和调高已恢复（0.7× / +1）', player.rate === 0.7 && player.semitones === 1 && VC.$('#seg-rate .on').dataset.rate === '0.7' && /^\+1/.test(VC.$('#pitch-val').textContent));
    VC.$('#btn-play').click();
    await sleep(1200);
    check('重启后文件可正常播放', player.playing && player.level() > 0.005);
    VC.$('#btn-play').click();
    check('练声设置已保存', app.store.prefs.practice.bpm === 90 && app.store.prefs.practice.pattern === 'p5');
    // remove from library keeps file
    lib.remove(tmpRec);
    check('移出曲库只删除记录', !app.store.songs.includes(tmpRec));
    await app.saveNow();
  }

  // ---------------- v2: score, dynamic jianpu, piano, sentence teaching, editor ----------------
  async function v2() {
    await openFromLibrary('早安小太阳');
    const sc = teach.score;
    check('示例曲带内置曲谱：56 个音、1=C、4/4、每分钟 120 拍', !!sc && sc.notes.length === 56 && sc.keyPc === 0 && sc.bpm === 120 && sc.time[1] === 4, sc && { notes: sc.notes.length, key: sc.keyPc, bpm: sc.bpm });
    check('音轨里出现「钢琴」，视图可切换歌词 / 简谱', VC.$$('#seg-track button').map((b) => b.textContent).join('|') === '示范|伴奏|钢琴' && !VC.$('#seg-view').hidden);
    if (player.playing) teach.toggle();
    teach.setRate(1);
    teach.setSemitones(0);
    teach.setTrack(0);
    teach.setView('jianpu');
    player.seek(12.5);
    const tSeek = performance.now();
    await waitFor(() => !!VC.$('#jp-cur .jp-n.on'), 2000);
    notes.jianpuSeekMs = Math.round(performance.now() - tSeek);
    const on = VC.$('#jp-cur .jp-n.on');
    check('简谱视图：拖到原曲 12.5 秒，第 2 句第 2 个音「开」高亮', !!on && on.dataset.i === '8' && on.querySelector('.jp-w').textContent === '开' && VC.$('#jp-status').textContent.indexOf('2 / 8') === 0, on && { i: on.dataset.i, w: on.querySelector('.jp-w').textContent, status: VC.$('#jp-status').textContent });
    const nums = VC.$$('#jp-cur .jp-n').map((el) => el.querySelector('.jp-num').textContent + (el.querySelector('.jp-hi i') ? "'" : '')).join(' ');
    check('第 2 句简谱数字正确：4 4 3 3 2 2 1 -', nums === '4 4 3 3 2 2 1 ', nums);
    check('下一句也显示在下方', VC.$$('#jp-next .jp-n').length === 8);
    await shot('V2-01-简谱视图');

    // 0.8x: the note at source 12.0 s lights 2.5 s after playing from 10.0 s
    teach.setRate(0.8);
    player.seek(10);
    await sleep(200);
    let litAt = null;
    let t0 = 0;
    const mo = new MutationObserver(() => {
      const el = VC.$('#jp-cur .jp-n.on');
      if (litAt === null && t0 && el && el.dataset.i === '7') litAt = VC.heardTime(player.ctx) - t0;
    });
    mo.observe(VC.$('#jp-view'), { subtree: true, attributes: true, childList: true });
    teach.toggle();
    await waitFor(() => player.ctx.state === 'running', 2000);
    const seg = player.segs[player.segs.length - 1];
    t0 = seg.t;
    await waitFor(() => litAt !== null, 6000);
    mo.disconnect();
    check('0.8× 简谱跟随：原曲第 12 秒的音在播放后约 2.5 秒高亮（容差 60 ms）', litAt !== null && Math.abs(litAt - 2.5) < 0.06, { litAt: litAt && r3(litAt) });
    teach.toggle();

    // piano track: notes follow speed and transposition
    const log = [];
    const sp = teach.scorePiano;
    const origPlay = sp.piano.play.bind(sp.piano);
    sp.piano.play = (m, when, dur, vel) => {
      log.push({ m, when, dur });
      return origPlay(m, when, dur, vel);
    };
    teach.setTrack(2);
    teach.setSemitones(-2);
    VC.$$('#seg-track button')[2].click();
    await sleep(100);
    const menu = VC.$('.popover');
    check('再点「钢琴」弹出弹奏内容菜单', !!menu && VC.$$('.popover [data-parts]').length === 3);
    await shot('V2-02-钢琴菜单');
    VC.closePopover();
    player.seek(11.9);
    teach.toggle();
    await sleep(1400);
    const lv = player.level();
    teach.toggle();
    const seg2 = player.segs.find((g) => g.active && Math.abs(g.x - 11.9) < 0.01);
    const n12 = log.find((e) => e.m === 65 - 2 && seg2 && Math.abs(e.when - (seg2.t + (12 - 11.9) / 0.8)) < 0.002);
    check('钢琴音轨：降 2 个半音后，原曲第 12 秒的旋律音 4（F4）弹成 ♭E4，时刻按 0.8× 换算', !!n12, { level: r3(lv), first: log.slice(0, 4).map((e) => ({ m: e.m, when: r3(e.when) })) });
    check('钢琴音轨有声音，原音轨静音', lv > 0.01 && player.gains.every((g) => g.gain.value < 0.01), { level: r3(lv) });
    const chordNotes = log.filter((e) => e.m < 60 - 2);
    check('钢琴伴奏同时弹左手和弦与低音', chordNotes.length >= 3, chordNotes.length);
    teach.setSemitones(0);
    teach.setRate(1);
    teach.setTrack(1);
    teach.setPianoOption('pianoGuide', true);
    log.length = 0;
    player.seek(8);
    teach.toggle();
    await sleep(1200);
    teach.toggle();
    check('伴奏 + 钢琴旋律提示：伴奏音轨有声，钢琴只弹旋律', player.gains[1].gain.value > 0.9 && log.length > 0 && log.every((e) => e.m >= 60), { notes: log.map((e) => e.m) });
    teach.setPianoOption('pianoGuide', false);
    teach.setTrack(0);
    sp.piano.play = origPlay;

    // sentence teaching
    teach.setView('lyrics');
    VC.$('#btn-phrase').click();
    check('打开分句教学后出现分句工具条', teach.coach.on && !VC.$('#phrase-bar').hidden && VC.$('#ph-label').textContent.indexOf('共 8 句') >= 0, VC.$('#ph-label').textContent);
    app.store.prefs.phrase = { reps: 2, follow: false, auto: true };
    teach.coach.render();
    teach.coach.go(0, false);
    await sleep(150);
    teach.toggle();
    const tStart = performance.now();
    await sleep(5200);
    const p1 = player.position();
    const pass1 = teach.coach.pass;
    const text1 = curText();
    await sleep(4200);
    const p2 = player.position();
    const el2 = (performance.now() - tStart) / 1000;
    check('每句 2 遍：第 1 句唱完无缝回到句首再唱一遍', p1 > 8.6 && p1 < 9.6 && pass1 === 1 && text1 === '早上好呀小太阳', { pos: r3(p1), pass: pass1, text: text1 });
    // Two 4 s passes, then sentence 2 from 12 s: position = 12 + (elapsed - 8) minus the start-up latency (< 0.6 s).
    const exp2 = 12 + el2 - 8;
    check('两遍唱完自动进入第 2 句', p2 > exp2 - 0.6 && p2 < exp2 + 0.05 && teach.coach.idx === 1 && teach.coach.pass === 0, { pos: r3(p2), expectedMax: r3(exp2), idx: teach.coach.idx, sec: r3(el2) });
    teach.toggle();
    app.store.prefs.phrase = { reps: 1, follow: true, auto: true };
    teach.coach.render();
    teach.coach.go(0, false);
    await sleep(150);
    teach.toggle();
    await waitFor(() => !VC.$('#follow-cue').hidden, 6000);
    const stopPos = player.position();
    await sleep(300);
    check('留跟唱时间：唱完第 1 句停在句尾，歌词仍显示第 1 句，出现「轮到小朋友唱啦」', !player.playing && Math.abs(stopPos - 11.96) < 0.03 && curText() === '早上好呀小太阳', { stopAt: r3(stopPos), text: curText() });
    await shot('V2-03-跟唱停顿');
    const gapStart = teach.coach.gap ? teach.coach.gap.start : performance.now() - 300;
    await waitFor(() => player.playing, 8000, 5);
    const gap = (performance.now() - gapStart) / 1000;
    await sleep(400);
    check('停顿约 4.6 秒（句长 4 秒 + 0.6 秒）后自动唱第 2 句', Math.abs(gap - 4.6) < 0.25 && teach.coach.idx === 1 && player.position() > 12 && player.position() < 12.8, { gap: r3(gap), pos: r3(player.position()) });
    teach.toggle();
    key('ArrowDown');
    await sleep(300);
    check('分句模式下 ↓ 键跳到下一句并播放', teach.coach.idx === 2 && player.playing && player.position() >= 15.9, { idx: teach.coach.idx, pos: r3(player.position()) });
    teach.toggle();
    await shot('V2-04-分句工具条');
    VC.$('#btn-phrase').click();
    check('关闭分句教学后工具条隐藏', !teach.coach.on && VC.$('#phrase-bar').hidden);

    // editor
    VC.$('#btn-tools').click();
    await sleep(150);
    check('「曲谱与工具」对话框列出曲谱、歌词、AI 制谱、人声分离', VC.$$('.tools-dialog .tool h3').map((h) => h.textContent).join() === '曲谱,歌词,AI 制谱,人声分离');
    await shot('V2-05-曲谱与工具');
    VC.$('#tl-edit').click();
    await sleep(300);
    check('曲谱编辑器显示全部 8 句', VC.$$('.ed-sys').length === 8, VC.$$('.ed-sys').length);
    await shot('V2-06-曲谱编辑器');
    VC.$$('.ed-sys .jp-n')[2].click();
    key('5');
    VC.$('[data-dur="2"]').click();
    const ed = app.tools.editor;
    check('编辑器：第 3 个音改成 5、时值改 2 拍，后面的音顺延 1 拍', ed.s.notes[2].m === 67 && ed.s.notes[2].d === 2 && ed.s.notes[3].b === 4, { n2: ed.s.notes[2], n3b: ed.s.notes[3].b });
    key('z', document);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, ctrlKey: true, bubbles: true }));
    check('撤销恢复时值', ed.s.notes[2].d === 1 && ed.s.notes[3].b === 3, { d: ed.s.notes[2].d });
    VC.$('#ed-save').click();
    await waitFor(() => teach.song.score && !teach.song.score.startsWith('builtin:'), 3000);
    check('保存后曲谱写入数据目录并立即生效', /scores[\\/]demo-sun\.json$/.test(teach.song.score) && teach.score.notes[2].m === 67, teach.song.score);
    teach.song.score = 'builtin:demo/早安小太阳.score.json';
    await teach.open(teach.song);
    await app.saveNow();
  }

  // ---------------- v3: lesson prep ----------------
  async function lessonPhase() {
    await openFromLibrary('早安小太阳');
    const ls = app.lesson;
    app.store.prefs.lesson = { age: 'g12', minutes: 40, song: null };
    app.go('lesson');
    await waitFor(() => !!VC.$('#ls-body .ls-facts'), 4000);
    check('备课页默认分析正在教学的歌曲', ls.song === teach.song && VC.$('#ls-song').value === teach.song.id);
    const an = ls.an;
    check('备课分析：8 句，1=C，4/4，每分钟 120 拍，音域 C4–C5', !!an && an.phrases.length === 8 && an.origKey === '1 = C' && an.bpm === 120 && an.range.lo === 60 && an.range.hi === 72, an && { n: an.phrases.length, key: an.origKey, bpm: an.bpm, range: an.range });
    check('识别重复句：第 5 句与第 1 句旋律相同', an.phrases[4].rel && an.phrases[4].rel.kind === 'same' && an.phrases[4].rel.to === 0 && /同第 1 句/.test(VC.$$('.ls-row')[4].textContent));
    const ends = () => ls.steps[ls.steps.length - 1].at + ls.steps[ls.steps.length - 1].min;
    check('40 分钟课堂流程，各环节时间相加为 40 分钟', ls.steps.length >= 6 && ends() === 40 && VC.$$('.ls-step').length === ls.steps.length, ls.steps.map((x) => `${x.title}${x.min}`));
    await sleep(400);
    await shot('V3-01-智能备课');
    VC.$('#ls-min [data-min="45"]').click();
    check('改成 45 分钟后流程重新分配', ends() === 45 && VC.$('#ls-body h3:not(.x)') && /45 分钟/.test(VC.$('#ls-body').textContent));
    VC.$('#ls-age [data-age="k"]').click();
    const anK = ls.an;
    check('改成幼儿园大班：参考音域 D4–A4，给出移调建议并标出超出音域', anK.age.id === 'k' && anK.semis === anK.suggested && anK.stars >= 2 && VC.$('.ls-track i.song.out') !== null, { semis: anK.semis, key: anK.key, stars: anK.stars });
    VC.$('#ls-k-down').click();
    check('手动调整教学用调', ls.an.semis === anK.semis - 1 && teach.song.lesson.semis === anK.semis - 1);
    VC.$('#ls-age [data-age="g12"]').click();
    VC.$('#ls-min [data-min="40"]').click();
    check('切换年龄段后恢复建议调', ls.an.semis === ls.an.suggested && ls.an.semis === 0);

    VC.$('#ls-warm').click();
    await sleep(200);
    const ps = app.store.prefs.practice;
    check('「去练声」跳到练声页并按歌曲设好练声型、起始音和音域', app.page === 'practice' && ps.pattern === 'p5' && ps.start === 60 && ps.high === 72 && ps.bpm === 80 && /五度音阶/.test(VC.$('#pr-name').textContent), ps);
    await shot('V3-02-按歌曲设好的练声');

    app.go('lesson');
    await waitFor(() => !!VC.$('#ls-body .ls-steps'), 4000);
    const stepIdx = ls.steps.findIndex((x) => x.title === '分句学唱');
    VC.$(`[data-step="${stepIdx}"]`).click();
    await waitFor(() => app.page === 'teach' && teach.coach.on, 6000);
    check('课堂流程「分句学唱」一键进入分句教学：简谱视图、0.7×、每句 2 遍、留跟唱时间', app.page === 'teach' && teach.coach.on && teach.view === 'jianpu' && player.rate === 0.7 && teach.coach.idx === 0 && app.store.prefs.phrase.reps === 2 && app.store.prefs.phrase.follow === true && !player.playing,
      { page: app.page, rate: player.rate, view: teach.view, idx: teach.coach.idx, prefs: app.store.prefs.phrase });
    await shot('V3-03-从备课进入分句教学');
    app.go('lesson');
    await waitFor(() => !!VC.$('#ls-body [data-teach="3"]'), 4000);
    VC.$('#ls-body [data-teach="3"]').click();
    await waitFor(() => app.page === 'teach' && teach.coach.idx === 3, 6000);
    check('分句分析「教这句」：钢琴只弹旋律，循环第 4 句', teach.isPianoTrack() && teach.pianoParts() === 'mel' && teach.coach.idx === 3 && app.store.prefs.phrase.reps === 0 && Math.abs(player.position() - teach.coach.units()[3].x0) < 0.05,
      { piano: teach.isPianoTrack(), parts: teach.pianoParts(), idx: teach.coach.idx, pos: r3(player.position()) });
    teach.coach.setOn(false);
    teach.setTrack(0);
    teach.setRate(1);
    teach.setView('lyrics');

    app.go('lesson');
    await waitFor(() => !!VC.$('#ls-notes'), 4000);
    const ta = VC.$('#ls-notes');
    ta.value = '二班声音偏紧，多做哼鸣。';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    check('教学笔记随歌曲保存', teach.song.lesson.notes === '二班声音偏紧，多做哼鸣。');
    const pdf = await ls.exportPdf(`${out}/教案-早安小太阳.pdf`);
    check('导出教案 PDF', !!pdf && /教案-早安小太阳\.pdf$/.test(pdf), pdf);
    check('导出后页面恢复', !document.body.classList.contains('printing') && VC.$('#print-doc').innerHTML === '');
    await app.saveNow();
  }

  // ---------------- v3: AI score-making and vocal separation ----------------
  // Compares two scores by note onset time (seconds) and pitch.
  function compareScores(got, ref) {
    const S = VC.Score;
    const g = got.notes.filter((n) => n.m !== null).map((n) => ({ t: S.secOf(got, n.b), e: S.secOf(got, n.b + n.d), m: n.m, w: n.w }));
    const r = ref.notes.filter((n) => n.m !== null).map((n) => ({ t: S.secOf(ref, n.b), e: S.secOf(ref, n.b + n.d), m: n.m, w: n.w }));
    const used = new Set();
    let hit = 0;
    let pitch = 0;
    let word = 0;
    let dur = 0;
    r.forEach((n) => {
      let best = -1;
      let bd = 0.1;
      g.forEach((x, i) => {
        if (!used.has(i) && Math.abs(x.t - n.t) < bd) {
          bd = Math.abs(x.t - n.t);
          best = i;
        }
      });
      if (best < 0) return;
      used.add(best);
      hit++;
      const x = g[best];
      if (x.m === n.m) pitch++;
      if (x.w === n.w) word++;
      if (Math.abs((x.e - x.t) - (n.e - n.t)) <= Math.max(0.15, 0.25 * (n.e - n.t))) dur++;
    });
    const f1 = (k) => (2 * k) / (g.length + r.length);
    return { ref: r.length, got: g.length, onsetF1: r3(f1(hit)), notePitchF1: r3(f1(pitch)), lyricRate: r3(word / r.length), durRate: r3(dur / r.length) };
  }

  async function aiPhase() {
    const sampleDir = await api.selftest.arg('sample-dir');
    const ref = VC.Score.normalize(JSON.parse(VC.decodeText(await api.readFile(`${sampleDir}/../tools/fixtures/小雨沙沙.score.json`))));
    check('AI 模块已加载（VC.transcribe、VC.separate、VC.extractByDifference）', !!VC.transcribe && !!VC.separate && !!VC.extractByDifference);
    const song = {
      id: 'ai-rain',
      title: '小雨沙沙（AI 测试）',
      artist: '',
      category: '未分类',
      tracks: [{ label: '示范', path: `${sampleDir}/小雨沙沙-示范.m4a` }, { label: '伴奏', path: `${sampleDir}/小雨沙沙.mp3` }],
      lyrics: `${sampleDir}/小雨沙沙.lrc`,
      settings: { rate: 1, semitones: 0, track: 0 },
      addedAt: Date.now(),
    };
    app.store.songs.push(song);
    app.save();
    check('打开没有曲谱的歌曲：无简谱切换、无钢琴音轨', await openFromLibrary(song.title) && !teach.score && VC.$('#seg-view').hidden && VC.$$('#seg-track button').length === 2);
    VC.$('#btn-tools').click();
    await sleep(150);
    check('AI 制谱按钮可用，默认识别「示范」', !VC.$('#tl-ai').disabled && VC.$('#tl-src').value === '0');
    const t0 = performance.now();
    VC.$('#tl-ai').click();
    const sawProgress = await waitFor(() => !!VC.$('.job-dialog'), 2000);
    let maxPct = 0;
    const ok = await waitFor(() => {
      const pct = VC.$('#job-pct');
      if (pct) maxPct = Math.max(maxPct, parseInt(pct.textContent, 10) || 0);
      return !!VC.$('.editor');
    }, 120000, 100);
    const sec = (performance.now() - t0) / 1000;
    notes.aiSeconds = r3(sec);
    check('AI 制谱显示进度并完成，进入编辑器核对', sawProgress && ok, { seconds: r3(sec), maxPct });
    if (!ok) return;
    const got = app.tools.editor.s;
    const cmp = compareScores(got, ref);
    notes.aiCompare = cmp;
    notes.aiNotes = got.notes.map((n) => [r3(VC.Score.secOf(got, n.b)), n.b, n.d, n.m, n.w]);
    notes.refNotes = ref.notes.map((n) => [r3(VC.Score.secOf(ref, n.b)), n.b, n.d, n.m, n.w]);
    check('AI 制谱：调号 1=F、4/4 拍', got.keyPc === ref.keyPc && got.time[0] === 4 && got.time[1] === 4, { keyPc: got.keyPc, time: got.time });
    check('AI 制谱：速度误差小于 2%', Math.abs(got.bpm - ref.bpm) / ref.bpm < 0.02, { bpm: got.bpm, ref: ref.bpm });
    check('AI 制谱：音符起点与音高 F1 ≥ 0.9（参考曲谱 42 个音）', cmp.notePitchF1 >= 0.9, cmp);
    check('AI 制谱：歌词对位正确率 ≥ 0.9', cmp.lyricRate >= 0.9, cmp);
    check('编辑器提示 AI 识别结果与来源', /AI 识别完成/.test(VC.$('.ed-note').textContent), VC.$('.ed-note').textContent);
    await shot('AI-01-AI制谱结果');
    VC.$('#ed-save').click();
    const saved = () => ({ source: teach.score && teach.score.source, badge: /AI 曲谱/.test(VC.$('#teach-badges').textContent), view: teach.view, tracks: VC.$$('#seg-track button').length });
    await waitFor(() => { const v = saved(); return v.source === 'ai' && v.badge && v.view === 'jianpu' && v.tracks === 3; }, 8000);
    const sv = saved();
    check('保存后歌曲有了曲谱：AI 曲谱标记、钢琴音轨、简谱视图', sv.source === 'ai' && sv.badge && sv.view === 'jianpu' && sv.tracks === 3, sv);
    await sleep(300);
    await shot('AI-02-AI曲谱的动态简谱');

    // vocal separation smoke test on the same song
    VC.$('#btn-tools').click();
    await sleep(150);
    check('人声分离按钮可用', !VC.$('#tl-sep').disabled);
    VC.$('#tl-sep-src').value = '0';
    const t1 = performance.now();
    VC.$('#tl-sep').click();
    const done = await waitFor(() => song.tracks.some((t) => t.ai) && teach.song === song && teach.status === 'ready', 180000, 100);
    const sepSec = (performance.now() - t1) / 1000;
    notes.separateSeconds = r3(sepSec);
    const aiTrack = song.tracks.find((t) => t.ai);
    check('人声分离完成，生成「AI伴奏」音轨并保存到数据目录 stems 文件夹', done && !!aiTrack && /stems[\\/]ai-rain-伴奏\.wav$/.test(aiTrack.path), { seconds: r3(sepSec), path: aiTrack && aiTrack.path });
    if (!done) return;
    const ab = await VC.decodeFile(aiTrack.path, 44100);
    const orig = await VC.decodeFile(song.tracks[0].path, 44100);
    check('分离出的伴奏与原音轨等长', Math.abs(ab.duration - orig.duration) < 0.05, { stem: r3(ab.duration), orig: r3(orig.duration) });
    check('分离后切到「AI伴奏」音轨，播放位置不变', player.track === song.tracks.length - 1, { track: player.track });
    player.seek(10);
    teach.toggle();
    await sleep(1200);
    const lv = player.level();
    teach.toggle();
    check('「AI伴奏」音轨可以播放', lv > 0.003, { level: r3(lv) });
    await shot('AI-03-人声分离后的音轨');
    await app.saveNow();
  }

  // ---------------- layout: classroom screen sizes ----------------
  // An element is a problem if it lies outside the window, or is cut off by an overflow:hidden
  // ancestor, unless an ancestor scroll container can bring it into view.
  // Number of rows the longest single text run is laid out on (icons and badges beside it do not count).
  const lineCount = (el) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let most = 0;
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      most = Math.max(most, new Set(Array.from(range.getClientRects()).filter((q) => q.width > 1).map((q) => Math.round(q.top / 4))).size);
    }
    return most;
  };
  function layoutProblems(root) {
    const bad = [];
    root.querySelectorAll('button, .group-label, .range-row span, .set-title, .pattern-name').forEach((el) => {
      if (el.getBoundingClientRect().width && !el.closest('[hidden]') && el.textContent.trim() && !el.querySelector('.no-lyrics') && lineCount(el) > 1) bad.push(`"${el.textContent.trim().slice(0, 12)}" 文字折行`);
    });
    const ly = ['#ly-prev', '#ly-cur', '#ly-next'].map((s) => root.querySelector(s)).filter((el) => el && el.textContent.trim());
    ly.forEach((el, i) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const t = range.getBoundingClientRect();
      const box = el.getBoundingClientRect();
      if (t.width > box.width + 2) bad.push(`${el.id} 文字溢出`);
      if (i && ly[i - 1].getBoundingClientRect().bottom > box.top + 1) bad.push(`${ly[i - 1].id} 与 ${el.id} 重叠`);
    });
    root.querySelectorAll('button, input, .lyric, .bar-num, .bar-sol, .seg, .card-title, .pr-title, h1, h2').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.closest('[hidden]')) return;
      const name = (el.id ? `#${el.id}` : el.className.toString().split(' ')[0]) + ` "${el.textContent.trim().slice(0, 12)}"`;
      for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (/auto|scroll/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1) return;
        if (/hidden|clip/.test(cs.overflowX + cs.overflowY)) {
          const q = p.getBoundingClientRect();
          if (r.left < q.left - 1 || r.right > q.right + 1 || r.top < q.top - 1 || r.bottom > q.bottom + 1) {
            bad.push(`${name} 被裁切`);
            return;
          }
        }
      }
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) bad.push(`${name} 超出窗口`);
    });
    return bad;
  }

  // ---------------- parts: multi-part score, focus, piano, part tracks, group rotation, editor ----------------
  function lowerPart(sc) {
    const MAJ = [0, 2, 4, 5, 7, 9, 11];
    const down = (m) => {
      const rel = m - sc.doMidi;
      const oct = Math.floor(rel / 12);
      const k = MAJ.indexOf(((rel % 12) + 12) % 12);
      if (k < 0) return m - 3;
      const j = k - 2;
      return sc.doMidi + 12 * (oct + Math.floor(j / 7)) + MAJ[((j % 7) + 7) % 7];
    };
    const out = [];
    const ns = sc.notes;
    for (let i = 0; i < ns.length; i++) {
      const n = ns[i];
      const nx = ns[i + 1];
      if (n.m !== null && nx && nx.m !== null && n.d === 1 && nx.d === 1 && n.b % 2 === 0 && Math.floor(n.b / 4) === Math.floor(nx.b / 4)) {
        out.push({ b: n.b, d: 2, m: down(n.m), w: n.w });
        i++;
      } else out.push({ b: n.b, d: n.d, m: n.m === null ? null : down(n.m), w: n.w });
    }
    return out;
  }

  // ---------------- 联网搜歌词 (LRCLIB mocked; the real request is blocked by the offline guard) ----------------
  async function lyricsPhase() {
    const sampleDir = await api.selftest.arg('sample-dir');
    const refText = VC.decodeText(await api.readFile(`${sampleDir}/小雨沙沙.lrc`));
    const ref = VC.parseLRC(refText).filter((l) => l.text);
    const real = await api.searchLyrics({ title: '小雨沙沙', artist: '', duration: 42 });
    const blocked = await api.selftest.blocked();
    check('联网搜词由主进程发出，断网时返回中文提示且不抛错', real && real.ok === false && /无法连接|网络/.test(real.error || ''), real);
    check('联网请求只发往 lrclib.net，参数只有歌名、歌手和时长', blocked.length > 0 && blocked.every((u) => /^https:\/\/lrclib\.net\/api\/(search|get)\?/.test(u) && Array.from(new URL(u).searchParams.keys()).every((k) => ['track_name', 'artist_name', 'q', 'duration'].includes(k))), blocked.slice(0, 6));
    const shifted = ref.map((l) => `${stampOf(l.t + 3)}${l.text}`).join('\n');
    const plain = ['小雨沙沙', ''].concat(ref.map((l) => l.text)).join('\n');
    const queries = [];
    let reply = null;
    const origSearch = VC.searchLyrics;
    VC.searchLyrics = async (q) => {
      queries.push(q);
      await sleep(150);
      return reply;
    };
    const items = [
      { id: 101, trackName: '小雨沙沙', artistName: '童声合唱', albumName: '儿歌精选', duration: 58, instrumental: false, synced: null, plain },
      { id: 102, trackName: '小雨沙沙', artistName: '测试歌手', albumName: '', duration: 42, instrumental: false, synced: shifted, plain },
    ];
    reply = { ok: true, items, error: null };
    const song = {
      id: 'lrc-rain',
      title: '小雨沙沙（搜词测试）',
      artist: '',
      category: '未分类',
      tracks: [{ label: '示范', path: `${sampleDir}/小雨沙沙-示范.m4a` }, { label: '伴奏', path: `${sampleDir}/小雨沙沙.mp3` }],
      lyrics: null,
      settings: { rate: 1, semitones: 0, track: 0 },
      addedAt: Date.now(),
    };
    app.store.songs.push(song);
    app.save();
    const opened = await openFromLibrary(song.title);
    check('没有歌词的歌曲显示「联网搜歌词」和「导入 LRC 歌词」', opened && !!VC.$('#btn-find-lrc') && !!VC.$('#btn-pick-lrc'));
    VC.$('#btn-find-lrc').click();
    const listed = await waitFor(() => VC.$$('.lq-item').length === 2, 5000);
    const q0 = queries[0] || {};
    check('打开即按歌名和歌曲时长搜索，只传歌名、歌手、时长', listed && Object.keys(q0).sort().join() === 'artist,duration,title' && q0.title === song.title && Math.abs(q0.duration - player.duration) < 0.5, q0);
    const rows = VC.$$('.lq-item').map((el) => el.textContent.replace(/\s+/g, ' ').trim());
    check('候选列表显示歌手、时长差和是否带时间', /童声合唱/.test(rows[0]) && /长 16 秒/.test(rows[0]) && /只有文字/.test(rows[0]) && /时长一致/.test(rows[1]) && /带时间/.test(rows[1]), rows);
    await sleep(200);
    await shot('L-01-联网搜歌词');
    const verify = (lines) => {
      const got = lines.filter((l) => l.text);
      const errs = got.map((l, i) => (ref[i] ? Math.abs(l.t - ref[i].t) : 99));
      const sorted = errs.slice().sort((a, b) => a - b);
      return { n: got.length, same: got.length === ref.length && got.every((l, i) => l.text === ref[i].text), median: r3(sorted[sorted.length >> 1]), max: r3(sorted[sorted.length - 1]) };
    };
    VC.$$('[data-pick]')[1].click();
    const done1 = await waitFor(() => teach.lines.length > 0 && VC.$('#modal').hidden, 60000, 100);
    const v1 = verify(teach.lines);
    check('选「带时间」的版本：整体平移 3 秒后对上歌声，每句误差 ≤ 0.3 秒', done1 && v1.same && v1.max <= 0.3 && /整体调整/.test(VC.$('#toast').textContent), Object.assign({ toast: VC.$('#toast').textContent }, v1));
    const path1 = song.lyrics;
    const back = path1 ? VC.parseLRC(VC.decodeText(await api.readFile(path1))) : [];
    check('对好的歌词保存为本机 LRC 并关联到歌曲', /[\\/]lyrics[\\/]lrc-rain-[a-z0-9]+\.lrc$/.test(path1 || '') && verify(back).same && !!app.store.songs.find((x) => x.id === song.id).lyrics, path1);
    await sleep(300);
    await shot('L-02-歌词已对好');

    VC.$('#btn-tools').click();
    await sleep(150);
    check('曲谱与工具里有「歌词」一栏，可以联网搜索或导入', !!VC.$('#tl-lrc-find') && !!VC.$('#tl-lrc-pick') && /已有歌词 \d+ 句/.test(VC.$('.tools-dialog').textContent));
    reply = { ok: false, items: [], error: '无法连接歌词库（lrclib.net），请检查网络连接后重试。' };
    VC.$('#tl-lrc-find').click();
    const errShown = await waitFor(() => !!VC.$('.lq-err'), 5000);
    check('搜索失败时在对话框里显示原因', errShown && /无法连接歌词库/.test(VC.$('.lq-err').textContent));
    reply = { ok: true, items, error: null };
    VC.$('#lq-title').value = '小雨沙沙';
    VC.$('#lq-go').click();
    await waitFor(() => VC.$$('.lq-item').length === 2, 5000);
    check('改歌名后重新搜索', queries[queries.length - 1].title === '小雨沙沙');
    VC.$$('[data-pick]')[0].click();
    const done2 = await waitFor(() => VC.$('#modal').hidden && song.lyrics !== path1, 60000, 100);
    const v2 = verify(teach.lines);
    check('选「只有文字」的版本：按歌声逐句对时，每句误差 ≤ 0.3 秒，去掉了歌名行', done2 && v2.same && v2.max <= 0.3 && /逐句/.test(VC.$('#toast').textContent), Object.assign({ toast: VC.$('#toast').textContent }, v2));

    const path2 = song.lyrics;
    lib.edit(song);
    await sleep(150);
    VC.$('#ed-lrc-find').click();
    await waitFor(() => VC.$$('.lq-item').length === 2, 5000);
    VC.$('#lq-close').click();
    await sleep(100);
    check('曲库编辑里搜词后点「返回」回到编辑歌曲', !!VC.$('#ed-title') && !VC.$('#modal').hidden);
    VC.$('#ed-lrc-find').click();
    await waitFor(() => VC.$$('.lq-item').length === 2, 5000);
    VC.$$('[data-pick]')[1].click();
    const back2 = await waitFor(() => !!VC.$('#ed-title') && !VC.$('#modal').hidden, 60000, 100);
    const shown = back2 ? VC.$$('.file-path').map((e) => e.textContent).find((x) => /lyrics/.test(x)) || '' : '';
    check('曲库编辑里选定歌词后回到编辑歌曲，未保存前不改动歌曲', back2 && /lrc-rain-/.test(shown) && song.lyrics === path2, shown);
    VC.$('#ed-save').click();
    const saved = await waitFor(() => song.lyrics !== path2 && teach.lines.length > 0, 5000);
    check('保存后教学页换用新歌词', saved && verify(teach.lines).max <= 0.3, verify(teach.lines));

    // 本机歌声识别 + 候选排序 + 按首句搜歌 + 草稿对时（用模拟的识别结果测试界面串联，真实引擎见 asr 阶段）
    check('歌声识别与歌词匹配模块已加载', typeof VC.recognizeLyrics === 'function' && !!VC.LyricMatch);
    const origAsr = VC.recognizeLyrics;
    const mockSegs = ref.map((l, i) => ({ start: l.t, end: l.t + 3, text: i === 0 ? l.text.replace('沙', '沙') : l.text }));
    mockSegs.push({ start: 39, end: 40, text: '感谢观看请订阅点赞' });
    let asrCalls = 0;
    VC.recognizeLyrics = async (voc, sr, o) => {
      asrCalls++;
      if (o && o.onProgress) o.onProgress(0.5, '正在识别');
      await sleep(80);
      return { segments: mockSegs, model: 'whisper-base', seconds: 0.1 };
    };
    const wrong = { id: 201, trackName: '小雨沙沙', artistName: '无关版本', albumName: '', duration: 42, instrumental: false, synced: null, plain: '今天天气真好\n我们去公园玩\n蓝天白云飘呀飘\n快乐的每一天' };
    const right = { id: 202, trackName: '小雨沙沙', artistName: '匹配版本', albumName: '', duration: 42, instrumental: false, synced: null, plain };
    reply = { ok: true, items: [wrong, right], error: null };
    VC.$('#btn-tools').click();
    await sleep(150);
    check('曲谱与工具「歌词」一栏有「识别歌声」按钮', !!VC.$('#tl-lrc-asr'));
    VC.$('#tl-lrc-find').click();
    await waitFor(() => VC.$$('.lq-item').length === 2, 5000);
    check('未识别前「无关版本」排在前面', /无关版本/.test(VC.$$('.lq-item')[0].textContent));
    VC.$('#lq-asr').click();
    const ranked = await waitFor(() => !!VC.$('.lq-asr-box') && VC.$$('.lq-item').length === 2 && /匹配版本/.test(VC.$$('.lq-item')[0].textContent), 30000, 100);
    const firstRow = ranked ? VC.$$('.lq-item')[0].textContent.replace(/\s+/g, ' ') : '';
    const secondRow = ranked ? VC.$$('.lq-item')[1].textContent.replace(/\s+/g, ' ') : '';
    check('识别歌声后按唱词相符度重排候选并标出「最相符 / 可能不同版」', ranked && /最相符/.test(firstRow) && /可能不同版/.test(secondRow), [firstRow, secondRow]);
    await sleep(200);
    await shot('L-03-识别排序');

    const qBefore = queries.length;
    reply = { ok: true, items: [], error: null };
    VC.$('#lq-search-first').click();
    const draftOpen = await waitFor(() => queries.length > qBefore && !!VC.$('#lq-draft'), 5000);
    const qFirst = queries[queries.length - 1] || {};
    const draftVal = draftOpen ? VC.$('#lq-draft').value : '';
    check('点「用首句搜歌」以首句作歌名且清空歌手；无结果时自动展开草稿并过滤字幕广告', draftOpen && qFirst.title.length > 0 && qFirst.artist === '' && !/感谢观看/.test(draftVal) && draftVal.includes(ref[0].text.slice(0, 2)), { qFirst, draftLen: draftVal.length });
    await sleep(200);
    await shot('L-04-识别草稿');

    const path3 = song.lyrics;
    VC.$('#lq-use-draft').click();
    const doneDraft = await waitFor(() => VC.$('#modal').hidden && song.lyrics !== path3, 60000, 100);
    const draftLrc = doneDraft && song.lyrics ? VC.decodeText(await api.readFile(song.lyrics)) : '';
    check('用草稿对时并保存：生成本机 LRC 并关联到歌曲', doneDraft && /\[re:本机歌声识别\]/.test(draftLrc) && teach.lines.filter((l) => l.text).length >= 4, { toast: VC.$('#toast').textContent });

    const qBeforeAuto = queries.length;
    VC.$('#btn-tools').click();
    await sleep(150);
    VC.$('#tl-lrc-asr').click();
    const autoDone = await waitFor(() => !!VC.$('.lq-asr-box') && !VC.$('#modal').hidden, 30000, 100);
    await sleep(200);
    check('直接点「识别歌声」只在本地识别并展开草稿，不自动联网搜索', autoDone && queries.length === qBeforeAuto && !!VC.$('#lq-draft'), { qDelta: queries.length - qBeforeAuto, asrCalls });
    VC.$('#lq-close').click();
    VC.recognizeLyrics = origAsr;
    VC.searchLyrics = origSearch;
  }

  // ---------------- 本机歌声识别 (real Whisper ONNX in Worker) ----------------
  async function asrPhase() {
    check('识别模块已加载（VC.recognizeLyrics）', typeof VC.recognizeLyrics === 'function');
    const sampleDir = await api.selftest.arg('sample-dir');
    const asrWav = await api.selftest.arg('asr-wav');
    const ab = await VC.decodeFile(`${sampleDir}/小雨沙沙-示范.m4a`, 16000);
    const pcm10 = ab.getChannelData(0).slice(0, 16000 * 10);
    const progs = [];
    const t0 = performance.now();
    const r0 = await VC.recognizeLyrics(pcm10, 16000, { onProgress: (f, text) => progs.push({ f: r3(f), text }) });
    const sec0 = r3((performance.now() - t0) / 1000);
    check('Worker 可加载 Whisper int8 模型并完成推理（无报错、有进度）', r0 && r0.model === 'whisper-base' && Array.isArray(r0.segments) && progs.length >= 2 && progs[progs.length - 1].f === 1, { sec: sec0, segs: r0 && r0.segments.length, progs: progs.slice(0, 6) });

    // Cancel test
    const ctl = new AbortController();
    const tc = performance.now();
    let canceled = false;
    setTimeout(() => ctl.abort(), 120);
    try {
      await VC.recognizeLyrics(pcm10, 16000, { signal: ctl.signal });
    } catch (e) {
      canceled = !!(e && e.name === 'AbortError');
    }
    const cSec = r3((performance.now() - tc) / 1000);
    check('识别过程可取消，AbortError 快速返回', canceled && cSec < 2, { canceled, sec: cSec });

    if (asrWav) {
      const vab = await VC.decodeFile(asrWav, 16000);
      const vp = vab.getChannelData(0);
      const t1 = performance.now();
      const r1 = await VC.recognizeLyrics(vp, 16000);
      const sec1 = r3((performance.now() - t1) / 1000);
      const joined = (r1.segments || []).map((s) => s.text).join(' ');
      const okText = /山中|花草|小园|校园|花开|一日|三回|依然/.test(joined);
      check('真实人声片段（《兰花草》30 秒）识别出简体歌词', r1.segments.length >= 1 && okText, { sec: sec1, segs: r1.segments.length, text: joined.slice(0, 160) });
    }
  }

  // ---------------- 多声部识别 (two synthetic voices rendered from a known two-part score) ----------------
  async function renderVoices(sc, parts, sr) {
    const S = VC.Score;
    const list = S.partList(sc);
    const end = Math.max.apply(null, list.map((p) => S.secOf(sc, p.notes[p.notes.length - 1].b + p.notes[p.notes.length - 1].d))) + 1;
    const ctx = new OfflineAudioContext(1, Math.ceil(end * sr), sr);
    const wave = ctx.createPeriodicWave(new Float32Array([0, 1, 0.5, 0.33, 0.2, 0.12, 0.08]), new Float32Array(7));
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.5;
    lfo.start(0);
    parts.forEach((k) => list[k].notes.forEach((n) => {
      if (n.m === null) return;
      const t0 = S.secOf(sc, n.b);
      const t1 = S.secOf(sc, n.b + n.d) - 0.05;
      const f = 440 * Math.pow(2, (n.m - 69) / 12);
      const o = ctx.createOscillator();
      o.setPeriodicWave(wave);
      o.frequency.value = f;
      const vib = ctx.createGain();
      vib.gain.value = f * 0.006;
      lfo.connect(vib).connect(o.frequency);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.22, t0 + 0.03);
      g.gain.setValueAtTime(0.22, t1 - 0.04);
      g.gain.linearRampToValueAtTime(0, t1);
      o.connect(g).connect(ctx.destination);
      o.start(t0);
      o.stop(t1 + 0.01);
    }));
    const buf = await ctx.startRendering();
    return api.writeUserFile(`poly-test/${parts.join('-')}.wav`, VC.encodeWav([buf.getChannelData(0)], sr));
  }

  async function polyPhase() {
    const S = VC.Score;
    check('多声部识别模块已加载（VC.transcribeParts）', !!VC.transcribeParts);
    const base = S.normalize(JSON.parse(VC.decodeText(await api.readFile('builtin:demo/早安小太阳.score.json'))));
    const raw = S.clone(base);
    raw.partName = '高声部';
    raw.parts = [{ name: '低声部', notes: lowerPart(base) }];
    const ref = S.normalize(raw);
    const both = await renderVoices(ref, [0, 1], 22050);
    const hi = await renderVoices(ref, [0], 22050);
    const lo = await renderVoices(ref, [1], 22050);
    const song = {
      id: 'poly-sun',
      title: '早安小太阳（多声部识别测试）',
      artist: '',
      category: '合唱',
      tracks: [{ label: '示范', path: both }, { label: '示范', part: '高声部', path: hi }, { label: '示范', part: '低声部', path: lo }],
      lyrics: 'builtin:demo/早安小太阳.lrc',
      settings: { rate: 1, semitones: 0, track: 0 },
      addedAt: Date.now(),
    };
    app.store.songs.push(song);
    app.save();
    check('打开测试歌曲：合唱示范 + 高声部示范 + 低声部示范，尚无曲谱', await openFromLibrary(song.title) && teach.status === 'ready' && !teach.score);
    const per = (got) => [0, 1].map((k) => compareScores(S.view(got, k), S.view(ref, k)));
    const run = async (mode, src) => {
      VC.$('#btn-tools').click();
      await sleep(150);
      const sel = VC.$('#tl-parts');
      if (mode !== null) {
        sel.value = mode;
        sel.dispatchEvent(new Event('change'));
        VC.$('#tl-src').value = String(src);
      }
      const t0 = performance.now();
      VC.$('#tl-ai').click();
      const ok = await waitFor(() => !!VC.$('.editor'), 120000, 100);
      return { ok, sec: r3((performance.now() - t0) / 1000), s: ok ? app.tools.editor.s : null, note: ok ? VC.$('.ed-note').textContent : '' };
    };

    VC.$('#btn-tools').click();
    await sleep(150);
    const sel = VC.$('#tl-parts');
    check('AI 制谱的「声部」默认选「按分声部示范音轨（高声部、低声部）」，此时不选音轨', !!sel && sel.value === 'tracks' && /高声部、低声部/.test(sel.selectedOptions[0].textContent) && VC.$('#tl-src').disabled, sel && sel.selectedOptions[0].textContent);
    await shot('Y-01-多声部识别选项');
    app.tools.close();

    const a = await run(null);
    const ca = a.s && per(a.s);
    notes.polyTracks = { sec: a.sec, cmp: ca, bpm: a.s && a.s.bpm };
    check('按分声部音轨识别：得到高声部、低声部两个声部，提示声部和音符数', a.ok && S.multi(a.s) && S.partList(a.s).map((p) => p.name).join() === '高声部,低声部' && /识别出 2 个声部（高声部 \d+ 个音，低声部 \d+ 个音）/.test(a.note), a.note);
    check('按分声部音轨识别：两个声部音高 F1 ≥ 0.9，1=C，4/4，速度误差 < 2%', a.ok && ca.every((c) => c.notePitchF1 >= 0.9) && a.s.keyPc === 0 && a.s.time[0] === 4 && Math.abs(a.s.bpm - 120) / 120 < 0.02, notes.polyTracks);
    await sleep(300);
    await shot('Y-02-分轨识别结果');
    VC.$('#ed-save').click();
    await waitFor(() => !VC.$('.editor') && teach.score && S.multi(teach.score), 5000);
    await sleep(300);
    check('保存后教学页显示「2 个声部」合唱谱', S.multi(teach.score) && /2 个声部/.test(VC.$('#teach-badges').textContent) && VC.$$('#jp-cur .jp-row').length >= 2, { badges: VC.$('#teach-badges').textContent, rows: VC.$$('#jp-cur .jp-row').length, view: teach.view });

    const b = await run('auto', 0);
    const cb = b.s && per(b.s);
    notes.polyAuto = { sec: b.sec, cmp: cb, bpm: b.s && b.s.bpm, report: b.s && b.s.report && { method: b.s.report.method, partEstimate: b.s.report.partEstimate } };
    check('合唱示范音轨「自动判断」：判为两个声部', b.ok && S.multi(b.s) && b.s.parts.length === 1, notes.polyAuto.report);
    check('合唱示范音轨「自动判断」：两个声部音高 F1 ≥ 0.8，速度误差 < 2%', b.ok && cb.every((c) => c.notePitchF1 >= 0.8) && Math.abs(b.s.bpm - 120) / 120 < 0.02, notes.polyAuto);
    await sleep(300);
    await shot('Y-03-合唱音轨自动识别');
    VC.$('#ed-cancel').click();
    await sleep(100);

    const c = await run('1', 1);
    check('选「单声部旋律」识别高声部示范：结果只有一个声部', c.ok && !S.multi(c.s) && compareScores(c.s, S.view(ref, 0)).notePitchF1 >= 0.9, c.s && compareScores(c.s, S.view(ref, 0)));
    VC.$('#ed-cancel').click();
    await sleep(100);
    check('取消后教学页仍是已保存的二声部曲谱', S.multi(teach.score));
  }

  async function partsPhase() {
    const base = VC.Score.normalize(JSON.parse(VC.decodeText(await api.readFile('builtin:demo/早安小太阳.score.json'))));
    const two = VC.Score.clone(base);
    two.partName = '高声部';
    two.parts = [{ name: '低声部', notes: lowerPart(base) }];
    const song = {
      id: 'parts-sun',
      title: '早安小太阳（二声部测试）',
      artist: '',
      category: '合唱',
      tracks: [{ label: '示范', path: 'builtin:demo/早安小太阳-示范.wav' }, { label: '伴奏', path: 'builtin:demo/早安小太阳-伴奏.wav' }, { label: '示范', part: '低声部', path: 'builtin:demo/早安小太阳-示范.wav' }],
      lyrics: 'builtin:demo/早安小太阳.lrc',
      settings: { rate: 1, semitones: 0, track: 0 },
      addedAt: Date.now(),
    };
    app.store.songs.push(song);
    app.save();
    check('打开测试歌曲（3 条音轨，其中一条标为低声部示范）', await openFromLibrary(song.title) && teach.status === 'ready');
    await teach.setScore(two);
    const sc = teach.score;
    check('保存二声部曲谱：读回 2 个声部，低声部音符数正确', VC.Score.multi(sc) && sc.parts.length === 1 && sc.parts[0].notes.length === two.parts[0].notes.length && sc.partName === '高声部', sc.parts && { low: sc.parts[0].notes.length, high: sc.notes.length });
    check('标题栏显示「2 个声部」，音轨按钮显示「低声部示范」', /2 个声部/.test(VC.$('#teach-badges').textContent) && VC.$$('#seg-track button').map((b) => b.textContent).join('|') === '示范|伴奏|低声部示范|钢琴', VC.$$('#seg-track button').map((b) => b.textContent));
    teach.setView('jianpu');
    teach.setTrack(0);
    teach.setPartFocus(-1);
    check('简谱上方出现声部选择：全部 / 高声部 / 低声部', !VC.$('#seg-part').hidden && VC.$$('#seg-part button').map((b) => b.textContent).join('|') === '全部|高声部|低声部');
    player.seek(12.5);
    await waitFor(() => VC.$$('#jp-cur .jp-n.on').length === 2, 2000);
    const on0 = VC.$('#jp-cur .jp-row[data-p="0"] .jp-n.on');
    const on1 = VC.$('#jp-cur .jp-row[data-p="1"] .jp-n.on');
    const beat = VC.Score.beatOf(sc, 12.5);
    const exp1 = VC.Score.noteAt(VC.Score.view(sc, 1), beat);
    check('原曲 12.5 秒：高声部「开」与低声部对应的音同时高亮', !!on0 && on0.dataset.i === '8' && !!on1 && Number(on1.dataset.i) === exp1, { hi: on0 && on0.dataset.i, lo: on1 && on1.dataset.i, exp1 });
    const rows = VC.$$('#jp-cur .jp-bar').map((bar) => VC.$$('.jp-row', bar).map((r) => VC.$$('.jp-grp', r).map((g) => g.getBoundingClientRect().left)));
    let worst = 0;
    rows.forEach(([a, b]) => a.forEach((x, k) => {
      if (b && b[k] !== undefined) worst = Math.max(worst, Math.abs(x - b[k]));
    }));
    const sameCount = rows.every(([a, b]) => b && a.length === b.length);
    check('两个声部逐拍上下对齐（各拍起点水平偏差 < 3 像素）', sameCount && worst < 3, { bars: rows.length, worstPx: r3(worst) });
    const sysH = VC.$('#jp-cur .jp-sys').offsetHeight;
    check('当前句两行简谱完整显示在画面内', sysH <= VC.$('#jp-cur').clientHeight && VC.$('#jp-cur .jp-sys').style.visibility !== 'hidden', { sysH, box: VC.$('#jp-cur').clientHeight });
    await shot('P-01-二声部简谱');

    VC.$$('#seg-part button')[2].click();
    await sleep(50);
    const dims = VC.$$('#jp-cur .jp-row').map((r) => r.classList.contains('dim'));
    check('选「低声部」：高声部变淡，低声部正常', teach.focus() === 1 && dims.length && dims.every((d, i) => d === (VC.$$('#jp-cur .jp-row')[i].dataset.p === '0')), dims);
    await shot('P-02-聚焦低声部');

    const sp = teach.scorePiano;
    teach.setTrack(3);
    await sleep(50);
    const melEv = VC.Accomp.events(sc, 'mel', { focus: 1, only: false });
    const lowSet = sc.parts[0].notes.filter((n) => n.m !== null).length;
    const loud = melEv.filter((e) => e.v === 0.8).length;
    check('钢琴音轨（全部声部、突出低声部）：低声部力度 0.8，高声部 0.3', sp.key === JSON.stringify(['both', { focus: 1, only: false }]) && loud >= lowSet - 2 && melEv.some((e) => e.v === 0.3), { key: sp.key, loud, lowSet });
    const log = [];
    const origPlay = sp.piano.play.bind(sp.piano);
    sp.piano.play = (m, when, dur, vel) => {
      log.push({ m, when, dur, vel });
      return origPlay(m, when, dur, vel);
    };
    teach.setPianoOption('partOnly', true);
    player.seek(11.9);
    teach.toggle();
    await sleep(1300);
    teach.toggle();
    const highOnly = sc.notes.filter((n) => n.m !== null && VC.Score.secOf(sc, n.b) >= 11.9 && VC.Score.secOf(sc, n.b) < 13.2).map((n) => n.m);
    const lowHere = sc.parts[0].notes.filter((n) => n.m !== null && VC.Score.secOf(sc, n.b) >= 11.9 && VC.Score.secOf(sc, n.b) < 13.2).map((n) => n.m);
    const melLog = log.filter((e) => e.vel >= 0.75);
    check('「只弹所选声部」：只弹低声部旋律', melLog.length > 0 && melLog.every((e) => lowHere.indexOf(e.m) >= 0) && sp.key === JSON.stringify(['both', { focus: 1, only: true }]), { played: melLog.map((e) => e.m), low: lowHere, high: highOnly });
    teach.setPianoOption('partOnly', false);

    teach.setPartFocus(-1);
    teach.setTrack(2);
    check('切到「低声部示范」音轨：自动聚焦低声部', teach.focus() === 1 && VC.$('#seg-part button.on').textContent === '低声部');
    teach.setTrack(0);
    check('切回不分声部的音轨：保持上次选的声部', teach.focus() === 1);

    // 分组轮唱 on the piano track: pass 1 group 1 (高), pass 2 group 2 (低), pass 3 all; the switch must not cut the first note.
    teach.setTrack(3);
    teach.setPartFocus(-1);
    const coach = teach.coach;
    coach.setOn(true);
    coach.set('reps', 3);
    coach.set('follow', false);
    coach.set('auto', false);
    coach.set('rotate', true);
    check('分句教学出现「分组轮唱」按钮', !VC.$('#ph-rotate').hidden && VC.$('#ph-rotate').classList.contains('on'));
    coach.go(1, false);
    log.length = 0;
    const released = [];
    const origRel = sp.piano.release.bind(sp.piano);
    sp.piano.release = (v, at) => {
      released.push({ when: v.when, at });
      return origRel(v, at);
    };
    const passes = [];
    const t0 = performance.now();
    teach.play();
    const u = coach.units()[1];
    const segLen = (u.x1 - u.x0) / player.rate;
    while (performance.now() - t0 < (segLen * 3 + 1.5) * 1000) {
      const f = teach.focus();
      const label = (VC.$('#ph-label .ph-group') || {}).textContent;
      if (!passes.length || passes[passes.length - 1].pass !== coach.pass) passes.push({ pass: coach.pass, focus: f, label, dims: VC.$$('#jp-cur .jp-row.dim').map((r) => r.dataset.p).join(',') });
      await sleep(40);
    }
    if (player.playing) teach.toggle();
    const loops = player.segs.filter((g) => g.active && Math.abs(g.x - u.x0) < 0.01).map((g) => g.t);
    const firstHigh = sc.notes.find((n) => n.m !== null && Math.abs(VC.Score.secOf(sc, n.b) - u.x0) < 0.05);
    const firstLow = sc.parts[0].notes.find((n) => n.m !== null && Math.abs(VC.Score.secOf(sc, n.b) - u.x0) < 0.05);
    const startNotes = loops.map((T) => log.filter((e) => Math.abs(e.when - T - 0) < 0.03 && e.vel >= 0.25 && e.vel <= 0.85).map((e) => ({ m: e.m, v: e.vel })));
    const cutAtLoop = released.filter((r) => loops.some((T) => Math.abs(r.when - T) < 0.03 && r.at < T + 0.2));
    notes.rotation = { passes, loops: loops.map(r3), startNotes };
    const fv = (k, m) => (startNotes[k] || []).find((e) => e.m === m);
    check('分组轮唱：第 1 遍第一组（高声部），第 2 遍第二组（低声部），第 3 遍全体合唱', passes.length >= 3 && passes[0].focus === 0 && passes[1].focus === 1 && passes[2].focus === -1 && /第一组唱高声部/.test(passes[0].label) && /第二组唱低声部/.test(passes[1].label) && /全体合唱/.test(passes[2].label), passes);
    const dimSet = (x) => x.dims.split(',').filter((v, i, a) => v && a.indexOf(v) === i).join(',');
    check('每遍开始时简谱聚焦对应声部（其余声部变淡）', passes.length >= 3 && dimSet(passes[0]) === '1' && dimSet(passes[1]) === '0' && dimSet(passes[2]) === '', passes.map((x) => x.dims));
    check('换遍时钢琴同步换声部：第 1 遍句首高声部 0.8，第 2 遍低声部 0.8、高声部 0.3，第 3 遍两声部均 0.7', loops.length >= 3 && !!firstHigh && !!firstLow && fv(0, firstHigh.m) && fv(0, firstHigh.m).v === 0.8 && fv(1, firstLow.m) && fv(1, firstLow.m).v === 0.8 && fv(1, firstHigh.m) && fv(1, firstHigh.m).v === 0.3 && fv(2, firstHigh.m) && fv(2, firstHigh.m).v === 0.7 && fv(2, firstLow.m).v === 0.7, { startNotes, hi: firstHigh && firstHigh.m, lo: firstLow && firstLow.m });
    check('换遍时句首的钢琴音没有被切断', cutAtLoop.length === 0, cutAtLoop.slice(0, 4));
    await sleep(300);
    await shot('P-03-分组轮唱');
    coach.set('rotate', false);
    coach.setOn(false);
    sp.piano.release = origRel;
    sp.piano.play = origPlay;

    teach.setTrack(0);
    VC.$('#btn-tools').click();
    await sleep(150);
    VC.$('#tl-edit').click();
    await waitFor(() => !!VC.$('.editor'), 3000);
    const ed = app.tools.editor;
    check('编辑器显示两个声部，带声部切换', VC.$$('#ed-parts button').length === 2 && VC.$$('.ed-sys .jp-row').length > 0);
    const target = VC.$('.ed-sys .jp-row[data-p="1"] .jp-n:not(.ghost):not(.rest)');
    target.click();
    await sleep(50);
    const li = ed.sel;
    const before = ed.s.parts[0].notes[li].m;
    const highBefore = JSON.stringify(ed.s.notes);
    key('5');
    await sleep(50);
    check('点低声部的音即切到低声部编辑；改音高只改低声部', ed.p === 1 && ed.s.parts[0].notes[li].m === ed.s.doMidi + 7 + 12 * Math.floor((before - ed.s.doMidi) / 12) && JSON.stringify(ed.s.notes) === highBefore, { p: ed.p, li, before, after: ed.s.parts[0].notes[li].m });
    await shot('P-04-编辑器二声部');
    VC.$('#ed-save').click();
    const want = ed.s.parts[0].notes[li].m;
    await waitFor(() => !VC.$('.editor') && teach.score.parts && teach.score.parts[0].notes[li].m === want, 5000);
    check('保存后低声部的修改生效，高声部不变', teach.score.parts[0].notes[li].m === ed.s.parts[0].notes[li].m && JSON.stringify(teach.score.notes) === highBefore);
    const lowAfter = JSON.stringify(teach.score.parts[0].notes);
    app.store.prefs.lesson = { age: 'g12', minutes: 40, song: null };
    app.go('lesson');
    await waitFor(() => !!VC.$('#ls-body .ls-facts'), 4000);
    const lan = app.lesson.an;
    const lowR = VC.Score.range(VC.Score.view(teach.score, 1));
    check('智能备课列出各声部音域（高声部 C4–C5，低声部按实际最低音）', !!lan && lan.parts && lan.parts.length === 2 && lan.parts[0].lo === 60 + lan.semis && lan.parts[1].lo === lowR.lo + lan.semis && /低声部/.test(VC.$('.ls-parts').textContent), lan && { parts: lan.parts, semis: lan.semis });
    await sleep(400);
    await shot('P-05-备课二声部音域');
    app.go('teach');
    await openFromLibrary('早安小太阳');
    await openFromLibrary(song.title);
    check('重新打开：两个声部与修改都保留', VC.Score.multi(teach.score) && JSON.stringify(teach.score.parts[0].notes) === lowAfter);
    check('单声部示例曲不受影响：无声部选择，钢琴按原方式弹奏', await openFromLibrary('早安小太阳') && VC.$('#seg-part').hidden && !VC.Score.multi(teach.score) && teach.focus() === -1);
  }

  async function layout() {
    await openFromLibrary('早安小太阳');
    teach.lines[3].text = '我们一起唱呀唱让快乐的歌声飞向四面八方';
    player.seek(21);
    const sizes = [
      ['1024x768投影-窗口', 1024, 728, false],
      ['1280x720-窗口', 1280, 680, false],
      ['1366x768-窗口', 1366, 728, false],
      ['1366x768缩放125%-窗口', 1093, 582, false],
      ['1024x768投影-全屏', 1024, 768, true],
      ['1280x720-全屏', 1280, 720, true],
      ['1366x768-全屏', 1366, 768, true],
      ['1366x768缩放125%-全屏', 1093, 614, true],
    ];
    for (const [label, w, h, fs] of sizes) {
      const got = await api.selftest.size(w, h);
      await waitFor(() => innerWidth === w && innerHeight === h, 2000);
      app.setFullscreenState(fs);
      const pages = fs ? ['teach', 'teach-jp'] : ['practice', 'library', 'teach', 'teach-jp', 'lesson'];
      for (const pg of pages) {
        const jp = pg === 'teach-jp';
        app.go(jp ? 'teach' : pg);
        teach.setView(jp ? 'jianpu' : 'lyrics');
        if (jp !== teach.coach.on) teach.coach.setOn(jp);
        if (jp) player.seek(21);
        teach.lastIdx = -99;
        await sleep(pg === 'lesson' ? 700 : 350);
        const root = VC.$(`#page-${jp ? 'teach' : pg}`);
        const bad = layoutProblems(root).concat(fs ? [] : layoutProblems(VC.$('.topbar') || document.body));
        if (jp) {
          const sys = VC.$('#jp-cur .jp-sys');
          if (!sys || sys.scrollWidth > sys.clientWidth + 1 || parseFloat(sys.style.getPropertyValue('--jp')) < 24) bad.push(`简谱字号 ${sys && sys.style.getPropertyValue('--jp')}`);
          ['#jp-cur', '#jp-next'].forEach((id) => {
            const box = VC.$(id);
            const el = VC.$(`${id} .jp-sys`);
            if (!el || el.style.visibility === 'hidden') return;
            const a = box.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            if (r.top < a.top - 1 || r.bottom > a.bottom + 1) bad.push(`${id} 简谱超出所在区域 ${Math.round(r.bottom - a.bottom)}px`);
          });
          const kids = Array.from(VC.$('#phrase-bar').children).filter((el) => el.offsetParent);
          kids.forEach((el, i) => {
            const n = kids[i + 1];
            if (!n) return;
            const p = el.getBoundingClientRect();
            const q = n.getBoundingClientRect();
            if (Math.abs(p.top - q.top) < 10 && p.right > q.left + 1) bad.push(`分句工具条重叠：${el.id || el.className}`);
          });
          Array.from(VC.$('#phrase-bar').querySelectorAll('*')).forEach((el) => {
            if (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') bad.push(`文字被截断：${el.textContent}`);
          });
          if (VC.$('#ph-label').scrollWidth > VC.$('#ph-label').clientWidth + 1) bad.push('句号标签溢出');
        }
        const name = { practice: '练声页', library: '曲库页', teach: '歌曲教学页', 'teach-jp': '简谱 + 分句教学', lesson: '智能备课页' }[pg];
        check(`${label}（${w}×${h}）${name}：控件${pg === 'lesson' ? '' : '与歌词'}完整显示`, innerWidth === w && innerHeight === h && !bad.length, { window: got, problems: bad.slice(0, 8) });
        await shot(`L-${label}-${pg}`);
      }
      if (!fs) {
        for (const kind of ['tools', 'editor']) {
          app.go('teach');
          if (kind === 'tools') app.tools.open(teach.song);
          else app.tools.edit();
          await sleep(300);
          const root = VC.$(kind === 'tools' ? '.tools-dialog' : '.editor');
          const bad = root ? layoutProblems(root) : ['没有打开'];
          if (kind === 'editor') {
            const top = VC.$('.ed-top');
            const rows = new Set(Array.from(top.children).filter((el) => el.offsetWidth).map((el) => { const r = el.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 / 30); }));
            if (rows.size > 1) bad.push(`编辑器顶栏换成 ${rows.size} 行`);
            if (VC.$$('.ed-sys').filter((el) => el.getBoundingClientRect().bottom <= VC.$('#ed-body').getBoundingClientRect().bottom).length < 2) bad.push('编辑区完整显示不到 2 句');
          }
          check(`${label}（${w}×${h}）${kind === 'tools' ? '曲谱与工具对话框' : '曲谱编辑器'}：控件完整显示`, !bad.length, { problems: bad.slice(0, 8) });
          await shot(`L-${label}-${kind}`);
          if (kind === 'tools') app.tools.close();
          else app.tools.editor.close();
        }
      }
      if (teach.coach.on) teach.coach.setOn(false);
      teach.setView('lyrics');
    }
    app.setFullscreenState(false);
  }

  const started = Date.now();
  const pageErrors = [];
  window.addEventListener('error', (e) => pageErrors.push(`${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`));
  window.addEventListener('unhandledrejection', (e) => pageErrors.push(`unhandled rejection: ${(e.reason && (e.reason.stack || e.reason.message)) || e.reason}`));
  try {
    if (phase === 'engine') await engine();
    else if (phase === 'full') await full();
    else if (phase === 'persist') await persist();
    else if (phase === 'layout') await layout();
    else if (phase === 'v2') await v2();
    else if (phase === 'lesson') await lessonPhase();
    else if (phase === 'ai') await aiPhase();
    else if (phase === 'parts') await partsPhase();
    else if (phase === 'lyrics') await lyricsPhase();
    else if (phase === 'asr') await asrPhase();
    else if (phase === 'poly') await polyPhase();
  } catch (e) {
    check(`异常：${e && e.message}`, false, e && e.stack);
  }
  check('页面没有未捕获的脚本错误', pageErrors.length === 0, pageErrors.slice(0, 5));
  const report = {
    phase,
    ok: results.every((r) => r.ok),
    electron: app.info.electron,
    chrome: app.info.chrome,
    platform: `${app.info.platform}-${app.info.arch}`,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
    notes,
  };
  await api.selftest.done(`${out}/report-${phase}.json`, report);
})(window.VC);

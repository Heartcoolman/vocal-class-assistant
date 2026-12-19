'use strict';
(function (VC) {
  // vc-score v1: positions and durations in quarter notes; see README「曲谱格式」.
  const DEG = [['1', ''], ['1', '♯'], ['2', ''], ['3', '♭'], ['3', ''], ['4', ''], ['4', '♯'], ['5', ''], ['5', '♯'], ['6', ''], ['7', '♭'], ['7', '']];
  const mod = (a, n) => ((a % n) + n) % n;
  const EPS = 1e-6;
  const SHORT = [1.5, 1, 0.75, 0.5, 0.375, 0.25];

  function cleanNotes(list) {
    const out = [];
    list
      .filter((n) => n && typeof n.b === 'number' && n.d > 0)
      .map((n) => ({ b: n.b, d: n.d, m: typeof n.m === 'number' ? Math.round(n.m) : null, w: n.w ? String(n.w) : '' }))
      .sort((a, c) => a.b - c.b)
      .forEach((n) => {
        const prev = out[out.length - 1];
        if (prev && n.b < prev.b + prev.d - EPS) {
          if (n.b <= prev.b + EPS) return;
          prev.d = n.b - prev.b;
        }
        if (n.m === null) n.w = '';
        out.push(n);
      });
    return out;
  }

  const Score = {
    barLen: (s) => (s.time[0] * 4) / s.time[1],
    groupLen: (s) => (s.time[1] === 8 ? (s.time[0] % 3 === 0 ? 1.5 : 0.5) : 4 / s.time[1]),

    secOf(s, b) {
      const m = s.tempoMap;
      if (!m || m.length < 2) return s.beat0 + (b * 60) / s.bpm;
      let i = 0;
      while (i < m.length - 2 && b > m[i + 1][0]) i++;
      const [b0, t0] = m[i];
      const [b1, t1] = m[i + 1];
      return t0 + ((b - b0) * (t1 - t0)) / (b1 - b0);
    },

    beatOf(s, t) {
      const m = s.tempoMap;
      if (!m || m.length < 2) return ((t - s.beat0) * s.bpm) / 60;
      let i = 0;
      while (i < m.length - 2 && t > m[i + 1][1]) i++;
      const [b0, t0] = m[i];
      const [b1, t1] = m[i + 1];
      return b0 + ((t - t0) * (b1 - b0)) / (t1 - t0);
    },

    degree(s, midi) {
      const rel = midi - s.doMidi;
      const [n, acc] = DEG[mod(rel, 12)];
      return { n, acc, oct: Math.floor(rel / 12) };
    },

    // Index of the note sounding at beat b (rests included), or -1.
    noteAt(s, b) {
      const notes = s.notes;
      let lo = 0;
      let hi = notes.length - 1;
      let ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (notes[mid].b <= b + EPS) {
          ans = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      if (ans >= 0 && b >= notes[ans].b + notes[ans].d - EPS) return -1;
      return ans;
    },

    normalize(raw) {
      if (!raw || raw.format !== 'vc-score' || !Array.isArray(raw.notes)) throw new Error('不是本软件的曲谱文件');
      const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
      const s = {
        format: 'vc-score',
        version: 1,
        title: raw.title || '',
        keyPc: mod(Math.round(num(raw.keyPc, 0)), 12),
        doMidi: Math.round(num(raw.doMidi, 60)),
        time: Array.isArray(raw.time) && raw.time[0] > 0 && [2, 4, 8].indexOf(raw.time[1]) >= 0 ? [raw.time[0] | 0, raw.time[1]] : [4, 4],
        bpm: VC.clamp(num(raw.bpm, 100), 20, 300),
        beat0: num(raw.beat0, 0),
        tempoMap: Array.isArray(raw.tempoMap) && raw.tempoMap.length >= 2 ? raw.tempoMap.map((p) => [num(p[0], 0), num(p[1], 0)]).sort((a, c) => a[0] - c[0]) : null,
        notes: [],
        chords: [],
        phrases: Array.isArray(raw.phrases) ? raw.phrases.filter((v) => typeof v === 'number' && isFinite(v)).sort((a, c) => a - c) : [],
        source: raw.source || 'manual',
      };
      if (mod(s.doMidi, 12) !== s.keyPc) s.doMidi = s.doMidi - mod(s.doMidi - s.keyPc, 12);
      s.notes = cleanNotes(raw.notes);
      if (Array.isArray(raw.parts)) {
        s.parts = raw.parts
          .filter((p) => p && Array.isArray(p.notes))
          .map((p, k) => ({ name: String(p.name || '') || `第 ${k + 2} 声部`, notes: cleanNotes(p.notes) }))
          .filter((p) => p.notes.some((n) => n.m !== null));
        if (s.parts.length) s.partName = String(raw.partName || '') || '高声部';
        else delete s.parts;
      }
      if (Array.isArray(raw.chords)) {
        s.chords = raw.chords
          .filter((c) => c && typeof c.b === 'number' && c.d > 0 && typeof c.root === 'number')
          .map((c) => ({ b: c.b, d: c.d, root: mod(Math.round(c.root), 12), q: ['', 'm', '7', 'dim', 'm7', 'maj7', 'sus4'].indexOf(c.q) >= 0 ? c.q : '' }))
          .sort((a, c) => a.b - c.b);
      }
      return s;
    },

    clone: (s) => JSON.parse(JSON.stringify(s)),

    // Parts high to low; part 0 is s.notes. A single-part score has one part named 旋律.
    partList(s) {
      if (!s.parts || !s.parts.length) return [{ name: '旋律', notes: s.notes }];
      return [{ name: s.partName || '高声部', notes: s.notes }].concat(s.parts);
    },

    multi: (s) => !!(s && s.parts && s.parts.length),

    // The score seen as part k alone, for the single-part functions (atoms, noteAt, range).
    view(s, k) {
      const list = Score.partList(s);
      return k > 0 && k < list.length ? Object.assign({}, s, { notes: list[k].notes }) : s;
    },

    // Index of the part a track is tagged with (by name, else 高 = first, 低 = last, 中 = second).
    partIndex(s, name) {
      if (!name || !Score.multi(s)) return -1;
      const list = Score.partList(s);
      const k = list.findIndex((p) => p.name === name);
      if (k >= 0) return k;
      if (/高|一|soprano/i.test(name)) return 0;
      if (/低|alto|bass/i.test(name)) return list.length - 1;
      if (/中|二/.test(name)) return Math.min(1, list.length - 1);
      return -1;
    },

    // Splits notes into display atoms: no atom crosses a bar line, short values stay inside one beat group,
    // long values become a number plus dashes (rests repeat 0). Each atom keeps the index of its note.
    atoms(s, from, to) {
      const bar = Score.barLen(s);
      const g = Score.groupLen(s);
      const out = [];
      s.notes.forEach((n, i) => {
        if (n.b < from - EPS || n.b >= to - EPS) return;
        let pos = n.b;
        const end = n.b + n.d;
        let first = true;
        while (pos < end - EPS) {
          const barEnd = (Math.floor(pos / bar + EPS) + 1) * bar;
          const pieceEnd = Math.min(end, barEnd);
          while (pos < pieceEnd - EPS) {
            const off = mod(pos, g);
            const onGroup = off < EPS || g - off < EPS;
            const rem = pieceEnd - pos;
            let d;
            let dash = false;
            if (onGroup && rem >= g - EPS) {
              if (!first && n.m !== null && pos > barEnd - bar + EPS) dash = true;
              d = first && g === 1 && Math.abs(rem - 1.5) < EPS ? 1.5 : g;
            } else {
              const fit = Math.min(rem, onGroup ? g : g - off);
              d = SHORT.find((v) => v <= fit + EPS) || fit;
            }
            out.push({ i, b: pos, d, m: n.m, dash, tie: !first && !dash && n.m !== null, w: first ? n.w : '', bar: Math.floor(pos / bar + EPS) });
            first = false;
            pos += d;
          }
        }
      });
      out.forEach((a) => {
        a.u = a.dash || a.d >= 1 - EPS ? 0 : a.d >= 0.5 - EPS ? 1 : 2;
        a.dot = [1.5, 0.75, 0.375].some((v) => Math.abs(a.d - v) < EPS);
        a.group = Math.floor((a.b + EPS) / g);
      });
      return out;
    },

    // Sentences in beats: from LRC lines when present, else the score's phrase marks, else every two bars.
    phrases(s, lines) {
      const notes = s.notes;
      if (!notes.length) return [];
      const all = Score.partList(s).filter((p) => p.notes.length);
      const first = Math.min.apply(null, all.map((p) => p.notes[0].b));
      const last = Math.max.apply(null, all.map((p) => p.notes[p.notes.length - 1].b + p.notes[p.notes.length - 1].d));
      const snap = (b) => {
        let best = b;
        let dist = 0.75;
        notes.forEach((n) => {
          if (n.m !== null && Math.abs(n.b - b) < dist) {
            dist = Math.abs(n.b - b);
            best = n.b;
          }
        });
        return best;
      };
      let starts = [];
      if (lines && lines.some((l) => l.text)) {
        lines.forEach((l, k) => {
          if (l.text) starts.push({ b: snap(Score.beatOf(s, l.t)), line: k, text: l.text });
        });
      } else {
        let marks = s.phrases.length ? s.phrases.slice() : [];
        if (!marks.length) {
          const step = Score.barLen(s) * (Score.barLen(s) >= 4 ? 2 : 4);
          for (let b = Math.floor(first / step) * step; b < last; b += step) marks.push(b);
        }
        starts = marks.map((b) => ({ b: snap(b), line: null, text: '' }));
      }
      starts = starts.filter((p, k) => !k || p.b > starts[k - 1].b + EPS);
      return starts.map((p, k) => {
        const next = k + 1 < starts.length ? starts[k + 1].b : last;
        const b0 = k === 0 ? Math.min(p.b, first) : p.b;
        return { b0, b1: Math.max(b0, next), text: p.text, line: p.line };
      });
    },

    range(s) {
      const ms = s.notes.filter((n) => n.m !== null).map((n) => n.m);
      return ms.length ? { lo: Math.min.apply(null, ms), hi: Math.max.apply(null, ms) } : null;
    },

    keyLabel(s, semis) {
      return VC.keyName(s.keyPc + (semis || 0));
    },

    timeLabel: (s) => `${s.time[0]}/${s.time[1]}`,
  };

  VC.Score = Score;
})(window.VC);

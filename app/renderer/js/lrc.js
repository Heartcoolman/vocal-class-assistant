'use strict';
(function (VC) {
  const TAG = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

  VC.parseLRC = (text) => {
    const lines = [];
    let offset = 0;
    String(text).replace(/^﻿/, '').split(/\r?\n|\r/).forEach((raw) => {
      const off = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/i);
      if (off) {
        offset = parseInt(off[1], 10) / 1000;
        return;
      }
      const times = [];
      let rest = raw.trim();
      TAG.lastIndex = 0;
      let m;
      let consumed = 0;
      while ((m = TAG.exec(rest)) && m.index === consumed) {
        times.push(parseInt(m[1], 10) * 60 + parseFloat(m[2].replace(':', '.')));
        consumed = TAG.lastIndex;
      }
      if (!times.length) return;
      rest = rest.slice(consumed).replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '').trim();
      times.forEach((t) => lines.push({ t, text: rest }));
    });
    lines.forEach((l) => {
      l.t = Math.max(0, l.t - offset);
    });
    lines.sort((a, b) => a.t - b.t);
    return lines;
  };

  VC.lyricIndexAt = (lines, t) => {
    let lo = 0;
    let hi = lines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= t + 0.0005) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  };
})(window.VC);

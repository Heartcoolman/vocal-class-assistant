'use strict';
window.VC = window.VC || {};

(function (VC) {
  const ICONS = {
    play: '<path d="M8 5.5v13a1 1 0 0 0 1.5.86l11-6.5a1 1 0 0 0 0-1.72l-11-6.5A1 1 0 0 0 8 5.5z" fill="currentColor"/>',
    pause: '<rect x="6" y="5" width="4.5" height="14" rx="1.2" fill="currentColor"/><rect x="13.5" y="5" width="4.5" height="14" rx="1.2" fill="currentColor"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
    restart: '<path d="M5 5v14M19 6.2v11.6a.8.8 0 0 1-1.2.7L8.6 12.7a.8.8 0 0 1 0-1.4l9.2-5.8a.8.8 0 0 1 1.2.7z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    full: '<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    unfull: '<path d="M9 4v4a1 1 0 0 1-1 1H4M20 9h-4a1 1 0 0 1-1-1V4M15 20v-4a1 1 0 0 1 1-1h4M4 15h4a1 1 0 0 1 1 1v4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    minus: '<path d="M6 12h12" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
    plus: '<path d="M6 12h12M12 6v12" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
    reset: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v3.8h3.8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    note: '<path d="M9 18.5V6.2l10-2.2v12.3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><circle cx="6.5" cy="18.5" r="2.8" fill="currentColor"/><circle cx="16.5" cy="16.3" r="2.8" fill="currentColor"/>',
    search: '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M16 16l4 4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    add: '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
    loop: '<path d="M17 4l3 3-3 3M20 7H8a4 4 0 0 0-4 4v1M7 20l-3-3 3-3M4 17h12a4 4 0 0 0 4-4v-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    lyrics: '<path d="M5 6h14M5 11h14M5 16h8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    prev: '<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    next: '<path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    split: '<path d="M4 6h16M4 12h10M4 18h13" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M18 10l3 2-3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    tools: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="15" cy="7" r="2.4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="17" r="2.4" fill="none" stroke="currentColor" stroke-width="2"/>',
    piano: '<rect x="3" y="5" width="18" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 5v8M12 5v8M16 5v8M10 13v6M14 13v6M6 13v6M18 13v6" stroke="currentColor" stroke-width="1.6"/>',
    score: '<path d="M5 4h10l4 4v12H5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8.5 12h1.6M12 12h1.6M8.5 16h7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    wand: '<path d="M4 20L15 9M14 4v3M18.5 5.5l-2 2M20 10h-3M9 3l.8 1.8L11.6 5.6 9.8 6.4 9 8.2 8.2 6.4 6.4 5.6 8.2 4.8z" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 0 6.5 23" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8 8h8M8 12h6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    save: '<path d="M5 4h11l3 3v13H5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8 4v5h7V4M8 20v-6h8v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10z" fill="none" stroke="currentColor" stroke-width="2"/>',
  };

  VC.icon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  VC.$ = (sel, root) => (root || document).querySelector(sel);
  VC.$$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  VC.clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  VC.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  VC.fmtTime = (sec) => {
    sec = Math.max(0, Math.floor(sec + 1e-6));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
  };

  VC.debounce = (fn, ms) => {
    let t = null;
    const d = (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
    d.flush = () => {
      clearTimeout(t);
      fn();
    };
    return d;
  };

  const SHARP = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const KEY = ['C', '♯C', 'D', '♭E', 'E', 'F', '♯F', 'G', '♭A', 'A', '♭B', 'B'];
  VC.noteName = (midi) => `${SHARP[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
  VC.keyName = (midi) => `1 = ${KEY[((midi % 12) + 12) % 12]}`;

  VC.bytesToArrayBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

  VC.decodeText = (u8) => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(u8);
    } catch (e) {
      return new TextDecoder('gbk').decode(u8);
    }
  };

  VC.baseName = (p) => {
    const name = String(p).split(/[\\/]/).pop();
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(0, dot) : name;
  };
  VC.fileName = (p) => String(p).split(/[\\/]/).pop();
  VC.PARTS = ['高声部', '中声部', '低声部'];
  VC.trackName = (t) => (t.part ? (t.label === '音轨' ? t.part : t.part + t.label) : t.label);

  VC.hue = (str) => {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return h % 360;
  };

  VC.uid = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  let toastTimer = null;
  VC.toast = (msg, ms) => {
    const t = VC.$('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      t.hidden = true;
    }, ms || 2600);
  };

  // Small menu next to an anchor; closes on outside click or Esc. bind(box, close) wires its controls.
  VC.popover = (anchor, html, bind) => {
    VC.closePopover();
    const box = document.createElement('div');
    box.className = 'popover';
    box.innerHTML = html;
    document.body.appendChild(box);
    const r = anchor.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    box.style.left = `${VC.clamp(r.left + r.width / 2 - w / 2, 8, window.innerWidth - w - 8)}px`;
    box.style.top = `${r.top - h - 10 >= 8 ? r.top - h - 10 : r.bottom + 10}px`;
    const onDown = (e) => {
      if (!box.contains(e.target) && !anchor.contains(e.target)) VC.closePopover();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') VC.closePopover();
    };
    VC.closePopover = () => {
      box.remove();
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      VC.closePopover = () => {};
    };
    setTimeout(() => {
      document.addEventListener('pointerdown', onDown, true);
      document.addEventListener('keydown', onKey, true);
    });
    if (bind) bind(box, () => VC.closePopover());
    return box;
  };
  VC.closePopover = () => {};

  VC.heardTime = (ctx) => {
    if (ctx.state !== 'running') return ctx.currentTime;
    if (ctx.getOutputTimestamp) {
      const ts = ctx.getOutputTimestamp();
      if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
        return Math.min(ctx.currentTime, ts.contextTime + (performance.now() - ts.performanceTime) / 1000);
      }
    }
    return ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
  };

  VC.isTyping = () => {
    const a = document.activeElement;
    if (!a) return false;
    if (a.isContentEditable) return true;
    if (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT') return true;
    if (a.tagName === 'INPUT') return !['button', 'checkbox', 'radio', 'range'].includes(a.type);
    return false;
  };
})(window.VC);

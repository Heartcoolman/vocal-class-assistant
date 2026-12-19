'use strict';
(function (VC) {
  const S = VC.Score;
  const EPS = 1e-6;

  const dots = (k, cls) => (k > 0 ? `<span class="${cls}">${'<i></i>'.repeat(Math.min(k, 3))}</span>` : `<span class="${cls}"></span>`);

  function atomHtml(s, a, gs, ge) {
    let num;
    let hi = 0;
    let lo = 0;
    let acc = '';
    if (a.dash) num = '<span class="jp-dash"></span>';
    else if (a.m === null) num = '0';
    else {
      const d = S.degree(s, a.m);
      num = d.n;
      acc = d.acc;
      if (d.oct > 0) hi = d.oct;
      if (d.oct < 0) lo = -d.oct;
    }
    const cls = ['jp-n', `u${a.u}`];
    if (gs) cls.push('gs');
    if (ge) cls.push('ge');
    if (a.m === null) cls.push('rest');
    if (a.dash) cls.push('dashed');
    return `<div class="${cls.join(' ')}" data-i="${a.i}" style="flex-grow:${a.d}">${dots(hi, 'jp-hi')}<span class="jp-num">${acc ? `<sup>${acc}</sup>` : ''}${num}${a.dot ? '<b class="jp-aug"></b>' : ''}</span><span class="jp-u"><i></i><i></i></span>${dots(lo, 'jp-lo')}<span class="jp-w">${VC.esc(a.w)}</span></div>`;
  }

  const groupsHtml = (s, atoms) => {
    let html = '';
    let k = 0;
    while (k < atoms.length) {
      const grp = atoms[k].group;
      const startK = k;
      html += '<div class="jp-grp">';
      while (k < atoms.length && atoms[k].group === grp) k++;
      for (let j = startK; j < k; j++) html += atomHtml(s, atoms[j], j === startK, j === k - 1);
      html += '</div>';
    }
    return html;
  };

  const GHOST = '<div class="jp-n ghost u0"><span class="jp-hi"></span><span class="jp-num">0</span><span class="jp-u"><i></i><i></i></span><span class="jp-lo"></span><span class="jp-w"></span></div>';

  // All parts of a multi-part score stacked bar by bar; beat groups share one width so beats line up.
  function multiHtml(s, b0, b1, opts) {
    const parts = S.partList(s);
    const per = parts.map((p, k) => S.atoms(S.view(s, k), b0, b1));
    const bars = [];
    per.forEach((atoms) => atoms.forEach((a) => {
      if (bars.indexOf(a.bar) < 0) bars.push(a.bar);
    }));
    if (!bars.length) return '<div class="jp-sys empty"></div>';
    bars.sort((a, b) => a - b);
    const short = parts.map((p) => VC.esc(p.name.replace(/声部$/, '') || p.name));
    let html = '';
    bars.forEach((bar, bi) => {
      html += '<div class="jp-bar">';
      per.forEach((atoms, k) => {
        const own = atoms.filter((a) => a.bar === bar);
        html += `<div class="jp-row p${k}" data-p="${k}">${bi === 0 ? `<span class="jp-pl">${short[k]}</span>` : ''}${own.length ? groupsHtml(S.view(s, k), own) : GHOST}</div>`;
      });
      html += '</div>';
      const last = bi === bars.length - 1;
      const end = (bar + 1) * S.barLen(s);
      const endsBar = !last || per.some((atoms) => atoms.length && Math.abs(atoms[atoms.length - 1].b + atoms[atoms.length - 1].d - end) < EPS);
      if (endsBar || (opts && opts.final)) html += `<div class="jp-bl${last && opts && opts.final ? ' end' : ''}"></div>`;
    });
    return `<div class="jp-sys multi" data-n="${parts.length}">${html}<svg class="jp-arcs"></svg></div>`;
  }

  // One system (row) of numbered notation for notes starting in [b0, b1); opts.parts stacks all parts.
  function systemHtml(s, b0, b1, opts) {
    if (opts && opts.parts && S.multi(s)) return multiHtml(s, b0, b1, opts);
    const atoms = S.atoms(s, b0, b1);
    if (!atoms.length) return '<div class="jp-sys empty"></div>';
    let html = '';
    let k = 0;
    while (k < atoms.length) {
      const bar = atoms[k].bar;
      html += '<div class="jp-bar">';
      while (k < atoms.length && atoms[k].bar === bar) {
        const grp = atoms[k].group;
        const startK = k;
        html += '<div class="jp-grp">';
        while (k < atoms.length && atoms[k].bar === bar && atoms[k].group === grp) k++;
        for (let j = startK; j < k; j++) html += atomHtml(s, atoms[j], j === startK, j === k - 1);
        html += '</div>';
      }
      html += '</div>';
      const last = k >= atoms.length;
      const endsBar = last ? Math.abs(atoms[k - 1].b + atoms[k - 1].d - (bar + 1) * S.barLen(s)) < EPS : true;
      if (!last || endsBar || (opts && opts.final)) html += `<div class="jp-bl${last && opts && opts.final ? ' end' : ''}"></div>`;
    }
    return `<div class="jp-sys">${html}<svg class="jp-arcs"></svg></div>`;
  }

  // Ties (same note across atoms) and slurs (one syllable over several notes), drawn after layout.
  function drawArcs(s, sysEl) {
    const svg = sysEl.querySelector('.jp-arcs');
    if (!svg) return;
    const box = sysEl.getBoundingClientRect();
    if (!box.width) return;
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    const pos = (el) => {
      const r = el.querySelector('.jp-num').getBoundingClientRect();
      return { x: r.left - box.left + r.width / 2, y: r.top - box.top };
    };
    const arcs = [];
    const rows = sysEl.classList.contains('multi');
    const parts = rows ? S.partList(s) : [{ notes: s.notes }];
    parts.forEach((p, k) => {
      const sel = rows ? `.jp-row[data-p="${k}"] .jp-n:not(.ghost)` : '.jp-n';
      arcsOf(Array.prototype.slice.call(sysEl.querySelectorAll(sel)), p.notes, arcs);
    });
    svg.innerHTML = arcs.map(([a, b]) => {
      const p = pos(a);
      const q = pos(b);
      const y = Math.min(p.y, q.y) + 2;
      const h = Math.min(18, 6 + (q.x - p.x) * 0.08);
      return `<path d="M${p.x + 3} ${y} Q${(p.x + q.x) / 2} ${y - h} ${q.x - 3} ${y}"/>`;
    }).join('');
  }

  function arcsOf(cells, notes, arcs) {
    for (let j = 1; j < cells.length; j++) {
      const a = cells[j];
      if (a.dataset.i === cells[j - 1].dataset.i && !a.classList.contains('dashed') && !a.classList.contains('rest')) arcs.push([cells[j - 1], a]);
    }
    let start = null;
    let prevEl = null;
    const flush = () => {
      if (start && prevEl && start !== prevEl && start.dataset.i !== prevEl.dataset.i) arcs.push([start, prevEl]);
    };
    cells.forEach((el) => {
      const n = notes[Number(el.dataset.i)];
      if (!n || n.m === null) {
        flush();
        start = null;
        prevEl = null;
        return;
      }
      if (el.dataset.i !== (prevEl && prevEl.dataset.i) && n.w) {
        flush();
        start = el;
      }
      prevEl = el;
    });
    flush();
  }

  // Largest font size (px) at which the system fits its container width, within [min, max].
  function fit(sysEl, max, min) {
    sysEl.style.setProperty('--jp', `${max}px`);
    const avail = sysEl.clientWidth;
    const need = sysEl.scrollWidth;
    let size = max;
    if (need > avail + 1) size = Math.max(min, Math.floor((max * avail) / need));
    sysEl.style.setProperty('--jp', `${size}px`);
    sysEl.classList.toggle('wrap', sysEl.scrollWidth > sysEl.clientWidth + 1);
    return size;
  }

  // Marks note idx as sounding and earlier notes as sung; with part, only inside that part's row.
  function mark(sysEl, idx, part) {
    const sel = part === undefined ? '.jp-n' : `.jp-row[data-p="${part}"] .jp-n:not(.ghost)`;
    Array.prototype.forEach.call(sysEl.querySelectorAll(sel), (el) => {
      const i = Number(el.dataset.i);
      el.classList.toggle('on', i === idx);
      el.classList.toggle('past', idx >= 0 && i < idx);
    });
  }

  VC.Jianpu = { systemHtml, drawArcs, fit, mark };
})(window.VC);

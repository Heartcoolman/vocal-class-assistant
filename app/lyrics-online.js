'use strict';
// Online lyric search on LRCLIB (https://lrclib.net/docs). Only title, artist and duration leave the computer.
const { net, app } = require('electron');

const HOST = 'https://lrclib.net';
const TIMEOUT = 10000;
const GAP = 400;
const MAX_BODY = 8 << 20;

let queue = Promise.resolve();
let lastAt = 0;
let blockedUntil = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (code, message) => Object.assign(new Error(message), { code });
const waitText = (ms) => `${Math.max(1, Math.ceil(ms / 1000))} 秒`;

function netError(e) {
  const m = String((e && e.message) || e);
  if (/ERR_(CONNECTION_)?TIMED_OUT/.test(m)) return fail('timeout', '连接歌词库超时，请稍后再试。');
  if (/ERR_CERT_|ERR_SSL_|ERR_BAD_SSL/.test(m)) return fail('cert', '无法验证歌词库网站（lrclib.net）的安全证书。请检查系统日期；Windows 7 需要更新系统根证书。');
  if (/ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ADDRESS_UNREACHABLE|NETWORK_CHANGED|NETWORK_ACCESS_DENIED|CONNECTION_\w+|PROXY_\w+|TUNNEL_CONNECTION_FAILED|BLOCKED_BY_CLIENT)/.test(m)) {
    return fail('offline', '无法连接歌词库（lrclib.net），请检查网络连接后重试。');
  }
  return fail('network', `连接歌词库失败（${m.replace(/^net::/, '')}）。`);
}

function request(pathname, params) {
  const url = `${HOST}${pathname}?${new URLSearchParams(params)}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(v);
    };
    const req = net.request({ method: 'GET', url, redirect: 'follow', useSessionCookies: false });
    const timer = setTimeout(() => {
      req.abort();
      done(reject, fail('timeout', `连接歌词库超时（${TIMEOUT / 1000} 秒），请稍后再试。`));
    }, TIMEOUT);
    req.setHeader('User-Agent', `VocalClassAssistant/${app.getVersion()}`);
    req.setHeader('Accept', 'application/json');
    req.on('response', (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          req.abort();
          done(reject, fail('server', '歌词库返回的数据异常，请稍后再试。'));
        } else chunks.push(c);
      });
      res.on('end', () => {
        const h = (k) => [].concat(res.headers[k] || [])[0] || '';
        done(resolve, { status: res.statusCode, type: h('content-type'), retryAfter: parseFloat(h('retry-after')), body: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', (e) => done(reject, netError(e)));
    });
    req.on('error', (e) => done(reject, netError(e)));
    req.end();
  });
}

// Sequential requests at least GAP ms apart; honours Retry-After (with jitter) on 429 and 503.
async function call(pathname, params) {
  for (let attempt = 0; ; attempt++) {
    const wait = Math.max(lastAt + GAP, blockedUntil) - Date.now();
    if (blockedUntil > Date.now() && wait > 3000) throw fail('rate', `查询过于频繁，请 ${waitText(wait)}后再试。`);
    if (wait > 0) await sleep(wait);
    lastAt = Date.now();
    const r = await request(pathname, params);
    lastAt = Date.now();
    if (r.status === 429 || r.status === 503) {
      const ra = r.retryAfter >= 0 ? r.retryAfter : r.status === 503 ? 1 : 30;
      blockedUntil = Date.now() + ra * 1000 * (1 + Math.random() * 0.3);
      if (attempt === 0 && ra <= 3) continue;
      if (r.status === 429) throw fail('rate', `查询过于频繁，请 ${waitText(blockedUntil - Date.now())}后再试。`);
      throw fail('server', '歌词库服务器繁忙，请稍后再试。');
    }
    if (r.status === 404) return null;
    if (r.status !== 200) throw fail('server', `歌词库服务器暂时出错（HTTP ${r.status}），请稍后再试。`);
    try {
      if (!/json/i.test(r.type)) throw new Error(r.type);
      return JSON.parse(r.body);
    } catch (e) {
      throw fail('server', '歌词库返回的数据无法识别，请稍后再试。');
    }
  }
}

const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const stripNumber = (s) => s.replace(/^\s*\d{1,3}\s*(?:[-_.、．]\s*|\s+)(?=\S)/, '');
const stripBrackets = (s) => s.replace(/\s*[(（【[][^)）】\]]*[)）】\]]\s*/g, ' ').replace(/\s+/g, ' ').trim();
const firstArtist = (s) => String(s || '').split(/\s*[/、&,，;；]\s*|\s+feat\.?\s+/i)[0].trim();

function bigram(a, b) {
  if (!a || !b) return 0;
  const grams = (s) => (s.length < 2 ? [s] : Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)));
  const A = grams(a);
  const B = new Set(grams(b));
  return (2 * A.filter((g) => B.has(g)).length) / (A.length + B.size);
}

function rank(items, title, artist, duration) {
  const qt = norm(title);
  const qa = norm(artist);
  const score = (it) => {
    const tn = norm(it.trackName);
    const an = norm(it.artistName);
    let s = tn === qt ? 3 : tn.includes(qt) || qt.includes(tn) ? 2 : 1.5 * bigram(tn, qt);
    if (qa) s += an === qa ? 2 : an.includes(qa) || qa.includes(an) ? 1.5 : 0;
    if (duration > 0 && it.duration > 0) s += 2 * Math.exp(-Math.abs(it.duration - duration) / 8);
    return s + (it.synced ? 1.5 : 0);
  };
  return items
    .map((it) => ({ it, s: score(it), d: duration > 0 ? Math.abs(it.duration - duration) : 0 }))
    .sort((a, b) => b.s - a.s || a.d - b.d)
    .map((x) => x.it);
}

const toItem = (r) => ({
  id: r.id,
  trackName: String(r.trackName || r.name || ''),
  artistName: String(r.artistName || ''),
  albumName: String(r.albumName || ''),
  duration: Number(r.duration) || 0,
  instrumental: !!r.instrumental,
  synced: typeof r.syncedLyrics === 'string' && r.syncedLyrics.trim() ? r.syncedLyrics : null,
  plain: typeof r.plainLyrics === 'string' && r.plainLyrics.trim() ? r.plainLyrics : null,
});

async function search({ title, artist, duration } = {}) {
  const t1 = stripNumber(String(title || '').replace(/[《》]/g, '').trim());
  const t2 = stripBrackets(t1) || t1;
  const ar = firstArtist(artist);
  const dur = Math.round(Number(duration)) || 0;
  if (!t1) return { ok: false, items: [], error: '请先填写歌名。' };
  const plan = [];
  if (ar) plan.push({ track_name: t1, artist_name: ar });
  if (ar && t2 !== t1) plan.push({ track_name: t2, artist_name: ar });
  plan.push({ track_name: t2 });
  const q = `${t2.replace(/[-_–—·]+/g, ' ')} ${ar}`.trim();
  if (norm(q) !== norm(t2)) plan.push({ q });
  for (const params of plan) {
    const res = await call('/api/search', params);
    const items = (Array.isArray(res) ? res : []).map(toItem).filter((it) => it.synced || it.plain);
    if (items.length) return { ok: true, items: rank(items.filter((it, i) => items.findIndex((x) => x.id === it.id) === i), t2, ar, dur), error: null };
  }
  if (ar && dur >= 1 && dur <= 3600) {
    const r = await call('/api/get', { track_name: t2, artist_name: ar, duration: dur });
    const it = r && toItem(r);
    if (it && (it.synced || it.plain)) return { ok: true, items: [it], error: null };
  }
  return { ok: true, items: [], error: null };
}

function searchLyrics(query) {
  const run = queue.then(() => search(query)).catch((e) => ({ ok: false, items: [], error: e.code ? e.message : `查询歌词失败：${(e && e.message) || e}` }));
  queue = run;
  return run;
}

module.exports = { searchLyrics };

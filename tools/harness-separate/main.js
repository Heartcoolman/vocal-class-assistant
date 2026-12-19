'use strict';
// Electron harness for VC.separate / VC.extractByDifference. Launched by run.js.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');

const arg = (n, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const appRoot = path.resolve(arg('app-root', path.join(__dirname, '..', '..', 'app')));
const out = arg('out', path.join(__dirname, 'report.json'));
app.commandLine.appendSwitch('js-flags', `--expose-gc ${arg('jsflags', '').replace(/,/g, ' ')}`);
app.setPath('userData', fs.mkdtempSync(path.join(require('os').tmpdir(), 'vc-sep-harness-')));

let win = null;
let rendererPid = 0;
const mem = { peakKB: 0, samples: 0 };
const cpu = [];
setInterval(() => {
  if (!rendererPid) return;
  const m = app.getAppMetrics().find((p) => p.pid === rendererPid);
  if (!m) return;
  mem.peakKB = Math.max(mem.peakKB, m.memory.workingSetSize);
  mem.lastKB = m.memory.workingSetSize;
  mem.samples++;
  cpu.push([Date.now(), m.cpu.percentCPUUsage, m.memory.workingSetSize]);
  if (cpu.length > 2000) cpu.shift();
}, 50).unref();

const resolvePath = (p) => {
  if (p.startsWith('builtin:')) return path.join(appRoot, 'assets', ...p.slice(8).split('/'));
  if (p.startsWith('app:')) return path.join(appRoot, ...p.slice(4).split('/'));
  return p;
};
ipcMain.handle('file:read', (e, p) => fs.readFileSync(resolvePath(p)));
ipcMain.handle('harness:args', () => ({
  test: arg('test', 'all'),
  data: arg('data', ''),
  appUrl: require('url').pathToFileURL(appRoot).href,
  root: path.resolve(__dirname, '..', '..'),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  arch: process.arch,
}));
ipcMain.handle('harness:mem', (e, reset) => {
  const r = { peakKB: mem.peakKB, lastKB: mem.lastKB };
  if (reset) mem.peakKB = mem.lastKB || 0;
  return r;
});
ipcMain.handle('harness:footprint', () => {
  if (process.platform !== 'darwin' || !rendererPid) return null;
  const txt = require('child_process').execFileSync('vmmap', ['--summary', String(rendererPid)], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const mb = (re) => {
    const m = txt.match(re);
    if (!m) return null;
    const unit = { K: 1 / 1024, M: 1, G: 1024 }[m[2]];
    return Math.round(parseFloat(m[1]) * unit);
  };
  return { nowMB: mb(/Physical footprint:\s+([\d.]+)([KMG])/), peakMB: mb(/Physical footprint \(peak\):\s+([\d.]+)([KMG])/) };
});
ipcMain.handle('harness:cpu', (e, since) => cpu.filter((c) => c[0] >= since));
const blocked = [];
ipcMain.handle('harness:done', (e, report) => {
  report.nonLocalRequests = blocked;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  setTimeout(() => app.exit(0), 100);
});

app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
    const local = /^(file|blob|data|devtools):/.test(d.url);
    if (!local) blocked.push(d.url);
    cb({ cancel: !local });
  });
  win = new BrowserWindow({
    width: 480,
    height: 320,
    show: false,
    title: 'separate harness',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.on('did-finish-load', () => { rendererPid = win.webContents.getOSProcessId(); });
  win.webContents.on('console-message', (...a) => {
    const msg = a[0] && a[0].message !== undefined ? a[0].message : a[2];
    process.stdout.write(`[page] ${msg}\n`);
  });
  win.webContents.on('render-process-gone', (e, d) => {
    fs.writeFileSync(out, JSON.stringify({ crashed: d }));
    app.exit(2);
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => win.showInactive());
});

'use strict';
// Electron harness for VC.transcribeParts. Launched by run.js.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');

const arg = (n, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const appRoot = path.resolve(__dirname, '..', '..', 'app');
const out = arg('out', path.join(__dirname, 'report.json'));
app.setPath('userData', fs.mkdtempSync(path.join(require('os').tmpdir(), 'vc-poly-harness-')));

const resolvePath = (p) => {
  if (p.startsWith('builtin:')) return path.join(appRoot, 'assets', ...p.slice(8).split('/'));
  if (p.startsWith('app:')) return path.join(appRoot, ...p.slice(4).split('/'));
  return p;
};
ipcMain.handle('file:read', (e, p) => fs.readFileSync(resolvePath(p)));
ipcMain.handle('harness:args', () => ({
  data: arg('data', ''),
  cases: arg('cases', ''),
  mono: arg('mono', ''),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
}));
const blocked = [];
ipcMain.handle('harness:done', (e, report) => {
  report.nonLocalRequests = blocked;
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  setTimeout(() => app.exit(0), 100);
});

app.whenReady().then(() => {
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
    const local = /^(file|blob|data|devtools):/.test(d.url);
    if (!local) blocked.push(d.url);
    cb({ cancel: !local });
  });
  const win = new BrowserWindow({
    width: 480,
    height: 320,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (...a) => {
    const msg = a[0] && a[0].message !== undefined ? a[0].message : a[2];
    process.stdout.write(`[page] ${msg}\n`);
  });
  win.webContents.on('render-process-gone', (e, d) => {
    fs.writeFileSync(out, JSON.stringify({ crashed: d }));
    app.exit(2);
  });
  win.loadFile(path.join(__dirname, 'index.html'), arg('nosimd') ? { query: { nosimd: '1' } } : {});
});

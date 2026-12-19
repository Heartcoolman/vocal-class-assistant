'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { searchLyrics } = require('./lyrics-online');

const ASSETS = path.join(__dirname, 'assets');
const argv = process.argv;
const argValue = (name) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const selftest = argValue('selftest');
const BG = '#0f1730';
const dataDir = argValue('data-dir');
if (dataDir) app.setPath('userData', dataDir);

const AUDIO_EXT = ['mp3', 'wav', 'm4a'];
const DEMO_SONG = {
  id: 'demo-sun',
  title: '早安小太阳',
  artist: '原创示例',
  category: '示例',
  builtin: true,
  tracks: [
    { label: '示范', note: '钢琴旋律+伴奏，用钢琴和鼓的真实录音编配，非人声', path: 'builtin:demo/早安小太阳-示范.wav' },
    { label: '伴奏', note: '钢琴伴奏+鼓，用真实录音编配', path: 'builtin:demo/早安小太阳-伴奏.wav' },
  ],
  lyrics: 'builtin:demo/早安小太阳.lrc',
  score: 'builtin:demo/早安小太阳.score.json',
  settings: { rate: 1, semitones: 0, track: 0 },
  addedAt: 0,
};

let win = null;
const blockedRequests = [];

function storePath() {
  return path.join(app.getPath('userData'), 'library.json');
}

function resolvePath(p) {
  if (typeof p !== 'string' || !p) return null;
  if (p.startsWith('builtin:')) return path.join(ASSETS, ...p.slice(8).split('/'));
  if (p.startsWith('app:')) return path.join(__dirname, ...p.slice(4).split('/'));
  return p;
}

function userFile(rel) {
  const parts = String(rel).split(/[\\/]/).filter(Boolean);
  if (!parts.length || parts.some((s) => s === '..' || s === '.')) throw new Error('bad path');
  return path.join(app.getPath('userData'), ...parts);
}

function loadStore() {
  let store = null;
  try {
    store = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
  } catch (e) {
    store = null;
  }
  if (!store || !Array.isArray(store.songs)) store = { version: 1, songs: [], prefs: {} };
  if (!store.prefs) store.prefs = {};
  if (!store.seeded) {
    store.songs.unshift(JSON.parse(JSON.stringify(DEMO_SONG)));
    store.seeded = true;
    store.version = 3;
    writeStore(store);
  }
  if ((store.version || 1) < 2) {
    store.songs.forEach((s) => {
      if (s.id === DEMO_SONG.id && s.builtin && !('score' in s)) s.score = DEMO_SONG.score;
    });
    store.version = 2;
    writeStore(store);
  }
  if (store.version < 3) {
    store.songs.forEach((s) => {
      if (s.id !== DEMO_SONG.id || !s.builtin) return;
      s.tracks.forEach((t) => {
        const d = DEMO_SONG.tracks.find((x) => x.path === t.path);
        if (d) t.note = d.note;
      });
    });
    store.version = 3;
    writeStore(store);
  }
  return store;
}

function writeStore(store) {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function findLrc(audioPath) {
  const dir = path.dirname(audioPath);
  const base = path.basename(audioPath, path.extname(audioPath)).toLowerCase();
  try {
    const hit = fs.readdirSync(dir).find((f) => path.extname(f).toLowerCase() === '.lrc' && path.basename(f, path.extname(f)).toLowerCase() === base);
    return hit ? path.join(dir, hit) : null;
  } catch (e) {
    return null;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: BG,
    title: '少儿声乐教学助手',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (selftest) win.showInactive();
    else win.show();
  });
  const sendFs = () => win && win.webContents.send('fullscreen-changed', win.isFullScreen());
  win.on('enter-full-screen', sendFs);
  win.on('leave-full-screen', sendFs);
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => {
    win = null;
  });
}

ipcMain.handle('app:info', () => ({
  platform: process.platform,
  arch: process.arch,
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  cpus: os.cpus().length,
  selftest,
  userData: app.getPath('userData'),
  assets: ASSETS,
}));

ipcMain.handle('store:load', () => loadStore());
ipcMain.handle('store:demo', () => JSON.parse(JSON.stringify(DEMO_SONG)));
ipcMain.handle('store:save', (e, store) => {
  writeStore(store);
  return true;
});
ipcMain.on('store:save-sync', (e, store) => {
  try {
    writeStore(store);
    e.returnValue = true;
  } catch (err) {
    e.returnValue = false;
  }
});

ipcMain.handle('file:read', (e, p) => {
  const file = resolvePath(p);
  if (!file) throw new Error('empty path');
  return fs.readFileSync(file);
});
ipcMain.handle('file:exists', (e, paths) => paths.map((p) => {
  const file = resolvePath(p);
  try {
    return !!file && fs.statSync(file).isFile();
  } catch (err) {
    return false;
  }
}));
ipcMain.handle('file:find-lrc', (e, p) => findLrc(p));
ipcMain.handle('file:write-user', (e, rel, bytes) => {
  const file = userFile(rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  fs.renameSync(tmp, file);
  return file;
});
ipcMain.handle('file:filter-audio', (e, paths) => paths.filter((p) => {
  try {
    return AUDIO_EXT.includes(path.extname(p).slice(1).toLowerCase()) && fs.statSync(p).isFile();
  } catch (err) {
    return false;
  }
}));

ipcMain.handle('dialog:open-audio', async (e, multi) => {
  const res = await dialog.showOpenDialog(win, {
    title: multi ? '选择歌曲音频（可多选）' : '选择音频文件',
    properties: multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [{ name: '音频文件 (MP3/WAV/M4A)', extensions: AUDIO_EXT }],
  });
  return res.canceled ? [] : res.filePaths;
});
ipcMain.handle('dialog:open-lrc', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择 LRC 歌词文件',
    properties: ['openFile'],
    filters: [{ name: 'LRC 歌词', extensions: ['lrc', 'txt'] }],
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('dialog:open-file', async (e, title, name, exts) => {
  const res = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name, extensions: exts }] });
  return res.canceled ? null : res.filePaths[0];
});
ipcMain.handle('dialog:save-file', async (e, title, defaultName, exts, bytes) => {
  const res = await dialog.showSaveDialog(win, { title, defaultPath: defaultName, filters: [{ name: exts.join(' / ').toUpperCase(), extensions: exts }] });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return res.filePath;
});

ipcMain.handle('win:print-pdf', async (e, defaultName, target) => {
  let file = selftest && target ? target : null;
  if (!file) {
    const res = await dialog.showSaveDialog(win, { title: '导出教案', defaultPath: defaultName, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (res.canceled || !res.filePath) return null;
    file = res.filePath;
  }
  win.setBackgroundColor('#ffffff');
  try {
    fs.writeFileSync(file, await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.5, bottom: 0.5, left: 0.55, right: 0.55 } }));
  } finally {
    win.setBackgroundColor(BG);
  }
  return file;
});

ipcMain.handle('win:set-fullscreen', (e, on) => {
  if (win) win.setFullScreen(!!on);
  return true;
});
ipcMain.handle('win:is-fullscreen', () => !!win && win.isFullScreen());
ipcMain.handle('lyrics:search', (e, query) => searchLyrics(query));

ipcMain.handle('selftest:capture', async (e, file) => {
  const img = await win.webContents.capturePage();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, img.toPNG());
  return true;
});
// Real OS-style file drop (genuine File objects with paths) through the DevTools protocol.
ipcMain.handle('selftest:drop', async (e, paths, x, y) => {
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await dbg.sendCommand('Input.dispatchDragEvent', { type, x, y, data });
  return true;
});
ipcMain.handle('selftest:done', (e, file, report) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(report, null, 2), 'utf8');
  setTimeout(() => app.exit(report.ok ? 0 : 1), 200);
  return true;
});
ipcMain.handle('selftest:arg', (e, name) => argValue(name));
ipcMain.handle('selftest:size', (e, w, h) => {
  win.setMinimumSize(640, 480);
  win.setContentSize(w, h);
  return win.getContentSize();
});
ipcMain.handle('selftest:blocked', () => blockedRequests.slice());

function buildMenu() {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu', label: '少儿声乐教学助手' },
    { role: 'editMenu', label: '编辑' },
    { role: 'windowMenu', label: '窗口' },
  ]));
}

if (!selftest && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    if (selftest) {
      // Simulated offline mode: every request that is not local is cancelled and recorded.
      session.defaultSession.webRequest.onBeforeRequest((d, cb) => {
        const local = /^(file|blob|data|devtools):/.test(d.url);
        if (!local) blockedRequests.push(d.url);
        cb({ cancel: !local });
      });
    }
    buildMenu();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}

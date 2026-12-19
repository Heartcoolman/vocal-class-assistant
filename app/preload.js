'use strict';
const electron = require('electron');
const { contextBridge, ipcRenderer } = electron;
const webUtils = electron.webUtils;

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  loadStore: () => ipcRenderer.invoke('store:load'),
  demoSong: () => ipcRenderer.invoke('store:demo'),
  saveStore: (store) => ipcRenderer.invoke('store:save', store),
  saveStoreSync: (store) => ipcRenderer.sendSync('store:save-sync', store),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  exists: (paths) => ipcRenderer.invoke('file:exists', paths),
  findLrc: (p) => ipcRenderer.invoke('file:find-lrc', p),
  searchLyrics: (query) => ipcRenderer.invoke('lyrics:search', query),
  writeUserFile: (rel, bytes) => ipcRenderer.invoke('file:write-user', rel, bytes),
  filterAudio: (paths) => ipcRenderer.invoke('file:filter-audio', paths),
  openAudio: (multi) => ipcRenderer.invoke('dialog:open-audio', multi),
  openLrc: () => ipcRenderer.invoke('dialog:open-lrc'),
  printPdf: (defaultName, target) => ipcRenderer.invoke('win:print-pdf', defaultName, target),
  openFile: (title, name, exts) => ipcRenderer.invoke('dialog:open-file', title, name, exts),
  saveFile: (title, defaultName, exts, bytes) => ipcRenderer.invoke('dialog:save-file', title, defaultName, exts, bytes),
  setFullscreen: (on) => ipcRenderer.invoke('win:set-fullscreen', on),
  isFullscreen: () => ipcRenderer.invoke('win:is-fullscreen'),
  onFullscreen: (cb) => ipcRenderer.on('fullscreen-changed', (e, on) => cb(on)),
  pathForFile: (file) => (webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(file) : ''),
  selftest: {
    capture: (file) => ipcRenderer.invoke('selftest:capture', file),
    done: (file, report) => ipcRenderer.invoke('selftest:done', file, report),
    arg: (name) => ipcRenderer.invoke('selftest:arg', name),
    blocked: () => ipcRenderer.invoke('selftest:blocked'),
    drop: (paths, x, y) => ipcRenderer.invoke('selftest:drop', paths, x, y),
    size: (w, h) => ipcRenderer.invoke('selftest:size', w, h),
  },
});

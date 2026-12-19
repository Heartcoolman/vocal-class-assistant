'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', { readFile: (p) => ipcRenderer.invoke('file:read', p) });
contextBridge.exposeInMainWorld('harness', {
  args: () => ipcRenderer.invoke('harness:args'),
  done: (report) => ipcRenderer.invoke('harness:done', report),
});

'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  readFile: (p) => ipcRenderer.invoke('file:read', p),
});
contextBridge.exposeInMainWorld('harness', {
  args: () => ipcRenderer.invoke('harness:args'),
  mem: (reset) => ipcRenderer.invoke('harness:mem', reset),
  cpu: (since) => ipcRenderer.invoke('harness:cpu', since),
  footprint: () => ipcRenderer.invoke('harness:footprint'),
  done: (report) => ipcRenderer.invoke('harness:done', report),
});

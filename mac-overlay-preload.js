const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('host', {
  toastClose: () => ipcRenderer.send('toast-close'),
  toastExpire: () => ipcRenderer.send('toast-expire'),
  overlayDone: () => ipcRenderer.send('overlay-done'),
});

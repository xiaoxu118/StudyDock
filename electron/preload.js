'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const listener = (_event, payload) => {
    try {
      cb(payload);
    } catch (err) {
      console.error('[preload] listener error on ' + channel, err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  /* data */
  getData: () => ipcRenderer.invoke('data:get'),
  saveData: (data) => ipcRenderer.invoke('data:save', data),
  saveQuick: (payload) => ipcRenderer.invoke('quick:save', payload),

  /* windows */
  togglePin: () => ipcRenderer.invoke('window:toggle-pin'),
  hideToTray: () => ipcRenderer.invoke('window:hide-to-tray'),
  showMain: () => ipcRenderer.invoke('window:show-main'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  openQuick: () => ipcRenderer.invoke('quick:open'),
  closeQuick: () => ipcRenderer.invoke('quick:close'),
  closeBubble: () => ipcRenderer.invoke('bubble:close'),
  getRuntimeInfo: () => ipcRenderer.invoke('app:runtime-info'),
  appReady: () => ipcRenderer.invoke('app:ready'),
  resizeQuick: (size) => ipcRenderer.invoke('quick:resize', size),
  quickReady: (size) => ipcRenderer.invoke('quick:ready', size),
  bubbleAction: (action) => ipcRenderer.invoke('bubble:action', action),

  /* events */
  onCloseRequested: (cb) => subscribe('close-requested', cb),
  onPinChanged: (cb) => subscribe('pin-changed', cb),
  onDataChanged: (cb) => subscribe('data-changed', cb),
  onQuickSaved: (cb) => subscribe('quick-saved', cb),
  onMainShown: (cb) => subscribe('main-shown', cb),
  onQuickFocus: (cb) => subscribe('quick-focus', cb)
};

contextBridge.exposeInMainWorld('StudyDock', api);

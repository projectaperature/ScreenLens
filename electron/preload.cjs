const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('screenLens', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveApiKey: (apiKey, persistToEnv) => ipcRenderer.invoke('settings:saveKey', { apiKey, persistToEnv }),
  clearApiKey: (persistToEnv) => ipcRenderer.invoke('settings:clearKey', { persistToEnv }),
  testApiKey: (apiKey) => ipcRenderer.invoke('settings:testKey', { apiKey }),
  updatePrefs: (patch) => ipcRenderer.invoke('prefs:update', patch),

  listSources: () => ipcRenderer.invoke('sources:list'),
  selectSource: (sourceId) => ipcRenderer.invoke('sources:select', { sourceId }),

  searchFiles: (question) => ipcRenderer.invoke('files:search', { question }),
  revealFile: (filePath) => ipcRenderer.invoke('files:reveal', { filePath }),
  launchApp: (question) => ipcRenderer.invoke('apps:launch', { question }),
  openAppTarget: (target) => ipcRenderer.invoke('apps:openTarget', { target }),

  askStart: (payload) => ipcRenderer.invoke('ask:start', payload),
  askAbort: (requestId) => ipcRenderer.invoke('ask:abort', { requestId }),

  hideWindow: () => ipcRenderer.invoke('window:hide'),
  finishHide: () => ipcRenderer.invoke('window:finishHide'),
  setIgnoreMouse: (ignore) => ipcRenderer.invoke('window:setIgnoreMouse', { ignore: Boolean(ignore) }),
  setSettingsOpen: (open) => ipcRenderer.invoke('window:setSettingsOpen', { open: Boolean(open) }),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', { url }),
  quitApp: () => ipcRenderer.invoke('app:quit'),

  onAskEvent: (callback) => subscribe('ask:event', callback),
  onOverlayVisibility: (callback) => subscribe('overlay:visibility', callback),
  onOpenSettings: (callback) => subscribe('app:openSettings', callback),
  onOpenHistory: (callback) => subscribe('app:openHistory', callback),
});

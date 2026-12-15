const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  state: () => ipcRenderer.invoke('state'),
  openSource: (id) => ipcRenderer.invoke('open-source', id),
  startImport: (payload) => ipcRenderer.invoke('import-start', payload),
  cancelImport: () => ipcRenderer.invoke('import-cancel'),
  setSettings: (patch) => ipcRenderer.invoke('settings-set', patch),
  chooseFolder: (current) => ipcRenderer.invoke('choose-folder', current),
  chooseSound: () => ipcRenderer.invoke('choose-sound'),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  clearHistory: (id) => ipcRenderer.invoke('clear-history', id),
  devices: () => ipcRenderer.invoke('devices'),
  recheckDevices: () => ipcRenderer.invoke('devices-recheck'),
  soundUrl: () => ipcRenderer.invoke('sound-url'),
  flickrBegin: (key, secret) => ipcRenderer.invoke('flickr-begin', { key, secret }),
  flickrFinish: (code) => ipcRenderer.invoke('flickr-finish', code),
  flickrDisconnect: () => ipcRenderer.invoke('flickr-disconnect'),
  flickrCancel: () => ipcRenderer.invoke('flickr-cancel'),
  flickrUploadHistory: (id) => ipcRenderer.invoke('flickr-upload-history', id),
  flickrUploadFolder: () => ipcRenderer.invoke('flickr-upload-folder'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  on: (channel, fn) => {
    const allowed = ['sources', 'scan-progress', 'import-progress', 'import-started', 'history', 'thumbs', 'flickr-progress', 'devices'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (e, payload) => fn(payload));
  }
});

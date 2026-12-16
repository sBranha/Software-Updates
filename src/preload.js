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
  ejectSource: () => ipcRenderer.invoke('eject-source'),
  copyText: (t) => ipcRenderer.invoke('copy-text', t),
  updateCheck: () => ipcRenderer.invoke('update-check'),
  updateInstall: () => ipcRenderer.invoke('update-install'),
  updateDownload: () => ipcRenderer.invoke('update-download'),
  cloudConnect: (svc, key, secret) => ipcRenderer.invoke('cloud-connect', { svc, key, secret }),
  smugBegin: (key, secret) => ipcRenderer.invoke('smug-begin', { key, secret }),
  smugFinish: (code) => ipcRenderer.invoke('smug-finish', code),
  cloudDisconnect: (svc) => ipcRenderer.invoke('cloud-disconnect', svc),
  cloudUploadHistory: (svc, id) => ipcRenderer.invoke('cloud-upload-history', { svc, id }),
  cloudUploadFolder: (svc) => ipcRenderer.invoke('cloud-upload-folder', svc),
  cloudCancel: (svc) => ipcRenderer.invoke('cloud-cancel', svc),
  cloudHelp: (svc) => ipcRenderer.invoke('cloud-help', svc),
  cloudKeyPage: (svc) => ipcRenderer.invoke('cloud-keypage', svc),
  on: (channel, fn) => {
    const allowed = ['sources', 'scan-progress', 'import-progress', 'import-started', 'history', 'thumbs', 'flickr-progress', 'cloud-progress', 'update-state', 'flickr-links', 'ejected', 'devices'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (e, payload) => fn(payload));
  }
});

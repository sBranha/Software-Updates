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
  soundUrl: () => ipcRenderer.invoke('sound-url'),
  on: (channel, fn) => {
    const allowed = ['sources', 'scan-progress', 'import-progress', 'import-started', 'history'];
    if (!allowed.includes(channel)) return;
    ipcRenderer.on(channel, (e, payload) => fn(payload));
  }
});

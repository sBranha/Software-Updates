// Photo Import: main process.
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, Notification, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const { Store } = require('./lib/store');
const Naming = require('./lib/naming');
const Grouping = require('./lib/grouping');
const { listDcimDrives, driveFiles, CameraHelper } = require('./sources');
const { Importer } = require('./importer');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let win = null;
let tray = null;
let store = null;
let helper = null;
let quitting = false;
const sources = new Map(); // id -> source
let cameraDevices = [];
let scan = null; // { source, shots, files }
let importer = null;

const startHidden = process.argv.includes('--hidden');

function helperPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'helper', 'CameraHelper.exe')
    : path.join(__dirname, '..', 'helper', 'out', 'CameraHelper.exe');
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 860,
    minWidth: 760,
    minHeight: 600,
    backgroundColor: '#14171d',
    title: 'Photo Import',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });
  win.on('close', (e) => {
    if (!quitting && store.settings.keepInTray) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => { win = null; });
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'tray.png'));
  tray = new Tray(img);
  tray.setToolTip('Photo Import: waiting for a camera');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Photo Import', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', showWindow);
}

function applyLoginItem() {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: !!store.settings.startWithWindows, args: ['--hidden'] });
  }
}

function publicSources() {
  return [...sources.values()].map((s) => ({
    id: s.id, kind: s.kind, name: s.name, model: s.model || '', serial: s.serial || '',
    nickname: s.serial ? store.settings.cameraNicknames[s.serial] || '' : '',
    battery: s.battery == null ? null : s.battery, storages: s.storages || []
  }));
}

function announce(source) {
  const label = (source.serial && store.settings.cameraNicknames[source.serial]) || source.name;
  if (Notification.isSupported()) {
    const n = new Notification({ title: `${label} connected`, body: 'Click to choose the event and import.' });
    n.on('click', showWindow);
    n.show();
  }
  showWindow();
}

function setSources(next) {
  const before = new Set(sources.keys());
  const nextIds = new Set(next.map((s) => s.id));
  for (const id of before) if (!nextIds.has(id)) sources.delete(id);
  const added = [];
  for (const s of next) {
    if (!sources.has(s.id)) added.push(s);
    sources.set(s.id, Object.assign(sources.get(s.id) || {}, s));
  }
  if (added.length || before.size !== sources.size) send('sources', publicSources());
  if (tray) tray.setToolTip(sources.size ? `Photo Import: ${sources.size} source(s) connected` : 'Photo Import: waiting for a camera');
  for (const s of added) announce(s);
}

let driveList = [];
let cameraList = [];
function refreshAll() { setSources(cameraList.concat(driveList)); }

function pollDrives() {
  try { driveList = listDcimDrives(); } catch (e) { driveList = []; }
  refreshAll();
}

const infoCache = new Map(); // deviceId -> source or null (not a camera)
async function onDevices(devices) {
  cameraDevices = devices;
  const list = [];
  for (const d of devices) {
    if (!infoCache.has(d.id)) {
      infoCache.set(d.id, 'pending');
      try {
        const info = await helper.info(d.id);
        infoCache.set(d.id, info.storages && info.storages.length ? {
          id: `cam:${d.id}`, kind: 'camera', deviceId: d.id, name: info.name || d.name, model: info.model || d.name,
          serial: info.serial || '', battery: info.battery, storages: info.storages
        } : null);
      } catch (e) {
        infoCache.delete(d.id);
      }
    }
    const v = infoCache.get(d.id);
    if (v && v !== 'pending') list.push(v);
  }
  for (const id of [...infoCache.keys()]) if (!devices.some((d) => d.id === id)) infoCache.delete(id);
  cameraList = list;
  refreshAll();
}

function ledgerKey(f) {
  const t = f.date ? new Date(f.date) : null;
  const stamp = t && !Number.isNaN(t.getTime()) ? Math.floor(t.getTime() / 60000) : '';
  return `${String(f.name).toLowerCase()}|${f.size}|${stamp}`;
}

async function openSource(id) {
  const source = sources.get(id);
  if (!source) throw new Error('That camera or card is no longer connected.');
  let files;
  if (source.kind === 'camera') {
    try {
      const info = await helper.info(source.deviceId);
      source.battery = info.battery;
    } catch (e) { /* keep the old reading */ }
    files = await helper.files(source.deviceId, source.name, (n) => send('scan-progress', { count: n }));
  } else {
    files = await driveFiles(source, (n) => send('scan-progress', { count: n }));
  }
  for (const f of files) { f.key = ledgerKey(f); f.imported = store.isImported(f.key); }
  const shots = Grouping.shotsFromFiles(files);
  scan = { source, shots };
  const fresh = shots.filter((s) => !s.imported);
  return {
    source: publicSources().find((s) => s.id === id),
    alreadyImported: shots.length - fresh.length,
    shots: fresh.map((s) => ({
      key: s.key, time: s.time,
      kinds: [...new Set(s.files.map((f) => Naming.kindOf(f.name)))],
      name: s.files[0].name.replace(/\.[^.]+$/, ''),
      size: s.files.reduce((a, f) => a + (f.size || 0), 0)
    }))
  };
}

async function startImport({ sourceId, events }) {
  if (importer) throw new Error('An import is already running.');
  if (!scan || scan.source.id !== sourceId) throw new Error('Open the camera again and retry.');
  const st = store.settings;
  if (!st.mainFolder) throw new Error('Choose where to save photos in Settings.');
  const pattern = st.useCustomPattern ? st.customPattern : st.datePattern;
  const fresh = scan.shots.filter((s) => !s.imported);
  const items = [];
  const summary = [];
  events.forEach((ev) => {
    const shots = fresh.slice(ev.start, ev.end + 1);
    if (!shots.length) return;
    const eventIndex = summary.length;
    let files = 0;
    const folder = Naming.folderName(ev.category, new Date(shots[0].time || Date.now()), pattern);
    const base = path.join(st.mainFolder, folder);
    let count = 0;
    for (const shot of shots) {
      let any = false;
      for (const f of shot.files) {
        if (!Naming.wanted(f.name, st.fileTypes)) continue;
        any = true;
        const sub = Naming.subfolderFor(f.name, st.rawSplit);
        items.push({ src: f.path, dest: path.join(base, sub, f.name), size: f.size, date: f.date, key: f.key, eventIndex });
        files++;
      }
      if (any) count++;
    }
    if (count) summary.push({ folder, path: base, category: ev.category, count, files });
  });
  if (!items.length) throw new Error('Nothing to import with the current file type setting.');

  const backupFolder = st.backupOn && st.backupFolder ? st.backupFolder : '';
  const source = scan.source;
  importer = new Importer({ source, helper, mainFolder: st.mainFolder, backupFolder, onProgress: (p) => send('import-progress', p) });
  send('import-started', { total: items.length, events: summary });
  const started = Date.now();
  let result;
  try {
    result = await importer.run(items);
  } finally {
    importer = null;
  }
  store.markImported(result.doneKeys);
  for (const shot of scan.shots) if (shot.files.every((f) => result.doneKeys.includes(f.key) || f.imported)) shot.imported = true;

  const label = (source.serial && st.cameraNicknames[source.serial]) || source.name;
  const entry = {
    id: `imp-${started}`,
    when: new Date(started).toISOString(),
    camera: label,
    folders: summary,
    copied: result.copied,
    skipped: result.skipped,
    failed: result.failed.length,
    backup: backupFolder ? (result.backupFailed ? `${result.backupFailed} backup copies failed` : 'Backup copied') : 'Backup off',
    status: result.cancelled ? 'Stopped' : result.failed.length ? 'Finished with problems' : 'Imported',
    seconds: Math.round((Date.now() - started) / 1000)
  };
  store.addHistory(entry);
  if (st.popupOn && Notification.isSupported() && (!win || !win.isFocused())) {
    new Notification({ title: entry.status === 'Imported' ? 'Import finished' : entry.status, body: `${result.copied} files copied into ${summary.length} folder${summary.length === 1 ? '' : 's'}` }).show();
  }
  if (st.openFolderWhenDone && summary[0]) shell.openPath(summary[0].path);
  send('history', store.history);
  return Object.assign({ entry }, result, { failedList: result.failed.slice(0, 50) });
}

function registerIpc() {
  ipcMain.handle('state', () => ({
    settings: store.settings, history: store.history, sources: publicSources(),
    datePresets: Naming.DATE_PRESETS, version: app.getVersion(),
    helperAvailable: helper.available, platform: process.platform
  }));
  ipcMain.handle('open-source', (e, id) => openSource(id));
  ipcMain.handle('import-start', (e, payload) => startImport(payload));
  ipcMain.handle('import-cancel', () => { if (importer) importer.cancel(); return true; });
  ipcMain.handle('settings-set', (e, patch) => {
    const s = store.setSettings(patch);
    if ('startWithWindows' in patch) applyLoginItem();
    return s;
  });
  ipcMain.handle('choose-folder', async (e, current) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: current || undefined });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('choose-sound', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Sounds', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'aac', 'flac'] }] });
    if (r.canceled) return null;
    const src = r.filePaths[0];
    const dir = path.join(app.getPath('userData'), 'sounds');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `completion${path.extname(src).toLowerCase()}`);
    for (const f of fs.readdirSync(dir)) if (f.startsWith('completion')) fs.unlinkSync(path.join(dir, f));
    fs.copyFileSync(src, dest);
    return store.setSettings({ soundFile: dest, soundName: path.basename(src) });
  });
  ipcMain.handle('open-path', (e, p) => shell.openPath(p));
  ipcMain.handle('sound-url', () => {
    const f = store.settings.soundFile;
    return f && fs.existsSync(f) ? `file:///${f.replace(/\\/g, '/').replace(/^\/+/, '')}` : '';
  });
}

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; if (helper) helper.stop(); });
app.on('window-all-closed', () => { if (!store || !store.settings.keepInTray) app.quit(); });

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'), app.getPath('pictures'));
  helper = new CameraHelper(helperPath());
  registerIpc();
  createWindow();
  createTray();
  applyLoginItem();
  helper.on('devices', (d) => { onDevices(d).catch(() => {}); });
  helper.startWatch();
  pollDrives();
  setInterval(pollDrives, 3000);
});

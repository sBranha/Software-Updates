// CapturePace: main process.
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, Notification, nativeImage, safeStorage, clipboard } = require('electron');
const fs = require('fs');
const path = require('path');
const { Store } = require('./lib/store');
const Naming = require('./lib/naming');
const Grouping = require('./lib/grouping');
const { listDcimDrives, driveFiles, CameraHelper } = require('./sources');
const { folderJpegs, folderPhotos, highestNumber } = require('./lib/folders');
const { Importer } = require('./importer');
const { ThumbJob } = require('./thumbs');
const { Flickr, FlickrUpload } = require('./flickr');
const Cloud = require('./cloud');
const { execFile } = require('child_process');
const { Updater } = require('./updater');

// The app used to be called Photo Import. Bring its settings, history and
// "already imported" list across the first time CapturePace starts.
try {
  const oldData = path.join(app.getPath('appData'), 'Photo Import');
  const newData = app.getPath('userData');
  if (!fs.existsSync(path.join(newData, 'settings.json')) && fs.existsSync(oldData)) {
    const skip = /[\\/](Cache|Code Cache|GPUCache|DawnCache|blob_storage|Crashpad|Singleton\w*|lockfile)([\\/]|$)/;
    fs.cpSync(oldData, newData, { recursive: true, force: false, errorOnExist: false, filter: (src) => !skip.test(src.slice(oldData.length)) });
  }
} catch (e) { /* start fresh if the copy fails */ }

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
let thumbJob = null;
let flickrJob = null;
let flickrState = null; // { done, total, album, failed, finished }
let flickrPending = null; // request token while signing in
const cloudJobs = {}; // svc -> CloudUpload
const cloudState = {}; // svc -> last progress
let smugPending = null;

// After an automatic update the app restarts quietly in the tray, like it was before.
const restartFlag = path.join(app.getPath('userData'), 'restart-hidden');
let startHidden = process.argv.includes('--hidden');
try { if (fs.existsSync(restartFlag)) { startHidden = true; fs.unlinkSync(restartFlag); } } catch (e) { /* ignore */ }
let updater = null;
let justUpdated = '';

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
    backgroundColor: '#0d0b0a',
    title: 'CapturePace',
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
  tray.setToolTip('CapturePace: waiting for a camera');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open CapturePace', click: showWindow },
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
  if (tray) tray.setToolTip(sources.size ? `CapturePace: ${sources.size} source(s) connected` : 'CapturePace: waiting for a camera');
  for (const s of added) announce(s);
}

let driveList = [];
let cameraList = [];
function refreshAll() { setSources(cameraList.concat(driveList)); }

function pollDrives() {
  try { driveList = listDcimDrives(); } catch (e) { driveList = []; }
  refreshAll();
}

const infoCache = new Map(); // deviceId -> { state: 'pending'|'camera'|'none'|'error', source, at }
const deviceStatus = new Map(); // deviceId -> what the app saw, for Settings > Devices
const RETRY_MS = 10000;

function sendDevices() { send('devices', [...deviceStatus.values()]); }

async function onDevices(devices) {
  cameraDevices = devices;
  const list = [];
  for (const d of devices) {
    const c = infoCache.get(d.id);
    // Check new devices, and re-check ones that had no photos or failed (the card may not have been ready).
    const tries = c ? c.tries || 0 : 0;
    if (!c || (c.state !== 'pending' && c.state !== 'camera' && tries < 6 && Date.now() - c.at > RETRY_MS)) {
      infoCache.set(d.id, { state: 'pending', at: Date.now(), tries: tries + 1 });
      if (!deviceStatus.has(d.id)) deviceStatus.set(d.id, { id: d.id, name: d.name || d.description || 'USB device', status: 'Checking…', detail: '' });
      try {
        const info = await helper.info(d.id);
        if (info.storages && info.storages.length) {
          const source = {
            id: `cam:${d.id}`, kind: 'camera', deviceId: d.id, name: info.name || d.name, model: info.model || d.name,
            serial: info.serial || '', battery: info.battery, storages: storageLabels(info.storages)
          };
          infoCache.set(d.id, { state: 'camera', source, at: Date.now() });
          deviceStatus.set(d.id, { id: d.id, name: info.model || d.name, status: 'Ready: photos found', detail: storageLabels(info.storages).join(', ') });
        } else {
          infoCache.set(d.id, { state: 'none', at: Date.now(), tries: tries + 1 });
          const folders = (info.folders || []).join('; ');
          deviceStatus.set(d.id, { id: d.id, name: info.model || d.name, status: 'No DCIM photo folder found', detail: folders ? `Folders it shows: ${folders}` : 'It shows no folders. Check the camera\'s USB Connection setting (MTP or Mass Storage).' });
        }
      } catch (e) {
        infoCache.set(d.id, { state: 'error', at: Date.now(), tries: tries + 1 });
        deviceStatus.set(d.id, { id: d.id, name: d.name || 'USB device', status: 'Could not open it', detail: String(e.message || e).slice(0, 300) });
      }
      sendDevices();
    }
    const v = infoCache.get(d.id);
    if (v && v.state === 'camera') list.push(v.source);
  }
  for (const id of [...infoCache.keys()]) if (!devices.some((d) => d.id === id)) { infoCache.delete(id); deviceStatus.delete(id); sendDevices(); }
  cameraList = list;
  refreshAll();
}

// The Z8 names its card slots "Removable storage 10001" / "20001" over USB.
function storageLabels(names) {
  return (names || []).map((n, i) => {
    if (!/removable storage|^storage/i.test(n)) return n;
    const slot = /(\d)0*1$/.exec(n);
    return `Card ${slot && slot[1] !== '0' ? slot[1] : i + 1}`;
  });
}

// ---------- secrets ----------
function protect(text) {
  if (!text) return '';
  try { if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(text).toString('base64'); } catch (e) { /* fall through */ }
  return 'raw:' + Buffer.from(text, 'utf8').toString('base64');
}
function reveal(value) {
  if (!value) return '';
  try {
    if (value.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
    if (value.startsWith('raw:')) return Buffer.from(value.slice(4), 'base64').toString('utf8');
  } catch (e) { /* unreadable */ }
  return '';
}

function flickrClient() {
  const f = store.settings.flickr;
  if (!f || !f.token) return null;
  return new Flickr({ key: reveal(f.key), secret: reveal(f.secret), token: reveal(f.token), tokenSecret: reveal(f.tokenSecret) });
}

function publicSettings() {
  const s = Object.assign({}, store.settings);
  const f = s.flickr;
  s.flickr = { connected: !!(f && f.token), username: (f && f.username) || '', hasKey: !!(f && f.key) };
  const c = s.cloud || {};
  s.cloud = {};
  for (const svc of Object.keys(Cloud.SERVICES)) {
    const v = c[svc];
    s.cloud[svc] = { name: Cloud.SERVICES[svc].name, connected: !!(v && (v.refresh || v.access || v.token)), account: (v && v.account) || '', jpegOnly: Cloud.SERVICES[svc].jpegOnly, needsSecret: Cloud.SERVICES[svc].needsSecret, kind: Cloud.SERVICES[svc].kind };
  }
  s.cloudOn = Object.assign({}, s.cloudOn);
  return s;
}

function cloudClient(svc) {
  const v = (store.settings.cloud || {})[svc];
  if (!v) return null;
  if (svc === 'smugmug') {
    if (!v.token) return null;
    return new Cloud.SmugMug({ key: reveal(v.key), secret: reveal(v.secret), token: reveal(v.token), tokenSecret: reveal(v.tokenSecret), nick: v.nick });
  }
  if (!v.refresh && !v.access) return null;
  const session = new Cloud.OAuth2Session(svc, {
    clientId: v.clientId, clientSecret: reveal(v.clientSecret), access: reveal(v.access), refresh: reveal(v.refresh), expiresAt: v.expiresAt
  }, (t) => saveCloud(svc, { access: protect(t.access), refresh: protect(t.refresh), expiresAt: t.expiresAt }));
  return svc === 'dropbox' ? new Cloud.Dropbox(session) : svc === 'onedrive' ? new Cloud.OneDrive(session) : new Cloud.GoogleDrive(session);
}

function saveCloud(svc, patch) {
  const cloud = Object.assign({}, store.settings.cloud);
  cloud[svc] = patch === null ? undefined : Object.assign({}, cloud[svc], patch);
  if (patch === null) delete cloud[svc];
  store.setSettings({ cloud });
}

// events: [{ folder, base, files }]
function runCloud(svc, historyId, events) {
  const client = cloudClient(svc);
  if (!client || cloudJobs[svc] || !events.length) return false;
  const name = Cloud.SERVICES[svc].name;
  const note = (text) => {
    if (!historyId) return;
    const h = store.history.find((x) => x.id === historyId);
    store.updateHistory(historyId, { cloud: Object.assign({}, h && h.cloud, { [svc]: text }) });
    send('history', store.history);
  };
  note(`Uploading to ${name}`);
  cloudState[svc] = { svc, done: 0, total: events.reduce((n, e) => n + e.files.length, 0), folder: events[0].folder, failed: 0, finished: false };
  send('cloud-progress', cloudState[svc]);
  const job = new Cloud.CloudUpload({ svc, client, ledger: store.cloudLedger(), onProgress: (p) => { cloudState[svc] = p; send('cloud-progress', p); } });
  cloudJobs[svc] = job;
  job.run(events).then((r) => {
    const text = r.lastError && /Reconnect|invalid_grant/i.test(r.lastError) ? `${name}: sign-in expired. Reconnect it in Settings.`
      : r.cancelled ? `${name} upload stopped (${r.done - r.failed} of ${r.total})`
      : r.failed ? `${name}: ${r.total - r.failed} done, ${r.failed} failed${r.lastError ? ' (' + r.lastError + ')' : ''}`
      : `On ${name}: ${r.folders.join(', ')}`;
    note(text);
    if (store.settings.popupOn && Notification.isSupported()) new Notification({ title: r.failed ? `${name} upload finished with problems` : `${name} upload finished`, body: text }).show();
  }).catch((e) => {
    note(`${name} upload failed: ${e.message}`);
    send('cloud-progress', Object.assign({}, cloudState[svc], { finished: true, error: e.message }));
  }).finally(() => { delete cloudJobs[svc]; });
  return true;
}

function cloudEventsFromFolders(svc, folders) {
  const jpegOnly = Cloud.SERVICES[svc].jpegOnly;
  return folders
    .map((f) => ({ folder: Naming.sanitize(f.album || path.basename(f.path)), base: f.path, files: fs.existsSync(f.path) ? (jpegOnly ? folderJpegs(f.path) : folderPhotos(f.path)) : [] }))
    .filter((e) => e.files.length);
}

function uploadCloudFolders(svc, historyId, folders) {
  const name = Cloud.SERVICES[svc] && Cloud.SERVICES[svc].name;
  if (!name) throw new Error('Unknown service.');
  if (!cloudClient(svc)) throw new Error(`Connect ${name} in Settings first.`);
  if (cloudJobs[svc]) throw new Error(`A ${name} upload is already running. Wait for it to finish.`);
  const events = cloudEventsFromFolders(svc, folders);
  const total = events.reduce((n, e) => n + e.files.length, 0);
  if (!total) throw new Error(folders.some((f) => fs.existsSync(f.path)) ? (Cloud.SERVICES[svc].jpegOnly ? `There are no JPEGs in that folder. ${name} takes JPEGs here.` : 'There are no photos in that folder.') : 'That folder is no longer on this computer.');
  runCloud(svc, historyId, events);
  return { total, name, folders: events.map((e) => e.folder) };
}

// Safely ejects a memory card so it can be pulled out.
function ejectSource(source) {
  return new Promise((resolve, reject) => {
    if (!source || source.kind === 'camera' || !source.root) return reject(new Error('Unplug the camera when you like; nothing is being copied.'));
    const done = (err) => (err ? reject(new Error('Windows could not eject the card. Close any open photos from it and try again.')) : resolve(true));
    if (process.platform === 'win32') {
      const drive = String(source.root).replace(/[\\/]+$/, '');
      if (!/^[A-Z]:$/i.test(drive)) return reject(new Error('Unknown drive.'));
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject Shell.Application).Namespace(17).ParseName('${drive}').InvokeVerb('Eject')`], { windowsHide: true, timeout: 20000 }, (err) => done(err));
    } else if (process.platform === 'darwin') {
      execFile('diskutil', ['eject', source.root], { timeout: 20000 }, (err) => done(err));
    } else {
      execFile('udisksctl', ['unmount', '-b', source.root], { timeout: 20000 }, (err) => done(err));
    }
  });
}

function stillThere(file) {
  try {
    if (!fs.existsSync(path.parse(file).root)) return true;
    return fs.existsSync(file);
  } catch (e) {
    return true;
  }
}

// Imports made before 0.2.1 didn't record where each file went: find them in the history folders once.
function locateOldImports() {
  const legacy = [...store.ledger.entries()].filter(([, p]) => !p).map(([k]) => k);
  if (!legacy.length) return;
  const index = new Map();
  const walk = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2) walk(p, depth + 1);
      else if (e.isFile()) { try { index.set(`${e.name.toLowerCase()}|${fs.statSync(p).size}`, p); } catch (err) { /* skip */ } }
    }
  };
  for (const h of store.history) for (const f of h.folders || []) if (f.path) walk(f.path, 0);
  let found = 0;
  for (const k of legacy) {
    const [name, size] = k.split('|');
    const p = index.get(`${name}|${size}`);
    if (p) { store.ledger.set(k, p); found++; }
  }
  if (found) store.saveLedger();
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
  // A photo counts as imported only while its copy is still in the folder.
  // If the drive it went to isn't plugged in, it's assumed to still be there.
  const gone = [];
  for (const f of files) {
    f.key = ledgerKey(f);
    const saved = store.savedPath(f.key);
    if (saved === undefined) f.imported = false;
    else if (!saved) f.imported = true;
    else if (stillThere(saved)) f.imported = true;
    else { f.imported = false; gone.push(f.key); }
  }
  if (gone.length) store.forget(gone);
  const shots = Grouping.shotsFromFiles(files);
  for (const sh of shots) sh.rated = sh.files.some((f) => f.rated);
  scan = { source, shots };
  const fresh = shots.filter((s) => !s.imported);
  if (thumbJob) thumbJob.cancel();
  thumbJob = new ThumbJob({
    source, helper, shots: fresh, cacheDir: path.join(app.getPath('userData'), 'thumbs'),
    onBatch: (batch) => send('thumbs', batch)
  });
  const job = thumbJob;
  setTimeout(() => job.run().catch(() => {}), 50);
  return {
    source: publicSources().find((s) => s.id === id),
    alreadyImported: shots.length - fresh.length,
    shots: fresh.map((s) => ({
      key: s.key, time: s.time,
      kinds: [...new Set(s.files.map((f) => Naming.kindOf(f.name)))],
      name: s.files[0].name.replace(/\.[^.]+$/, ''),
      size: s.files.reduce((a, f) => a + (f.size || 0), 0),
      rated: !!s.rated
    })),
    ratedCount: fresh.filter((s) => s.rated).length,
    ratingKnown: source.kind !== 'camera' || files.some((f) => f.rated !== undefined)
  };
}

async function startImport({ sourceId, events, ratedOnly }) {
  if (importer) throw new Error('An import is already running.');
  if (thumbJob) { thumbJob.cancel(); thumbJob = null; }
  if (!scan || scan.source.id !== sourceId) throw new Error('Open the camera again and retry.');
  const st = store.settings;
  if (!st.mainFolder) throw new Error('Choose where to save photos in Settings.');
  const pattern = st.useCustomPattern ? st.customPattern : st.datePattern;
  const fresh = scan.shots.filter((s) => !s.imported);
  const items = [];
  const summary = [];
  if (typeof ratedOnly === 'boolean' && ratedOnly !== !!st.ratedOnly) store.setSettings({ ratedOnly });
  events.forEach((ev) => {
    let shots = fresh.slice(ev.start, ev.end + 1);
    if (ratedOnly) shots = shots.filter((s) => s.rated);
    if (!shots.length) return;
    const eventIndex = summary.length;
    let files = 0;
    const folder = Naming.folderName(ev.category, new Date(shots[0].time || Date.now()), pattern);
    const base = path.join(st.mainFolder, folder);
    let count = 0;
    // Optional renaming: Basketball_12-11-26_0001.JPG, numbered after any already in the folder.
    const prefix = folder.replace(/\s+/g, '_');
    let number = st.renameOn ? highestNumber(base, prefix) : 0;
    for (const shot of shots) {
      let any = false;
      if (st.renameOn) number++;
      for (const f of shot.files) {
        if (!Naming.wanted(f.name, st.fileTypes)) continue;
        any = true;
        const sub = Naming.subfolderFor(f.name, st.rawSplit);
        const name = st.renameOn ? `${prefix}_${String(number).padStart(4, '0')}${path.extname(f.name).toUpperCase()}` : f.name;
        items.push({ src: f.path, dest: path.join(base, sub, name), size: f.size, date: f.date, key: f.key, eventIndex });
        files++;
      }
      if (any) count++;
    }
    if (count) summary.push({ folder, path: base, category: ev.category, count, files, date: new Date(shots[0].time || Date.now()).toISOString() });
  });
  if (!items.length) throw new Error(ratedOnly ? 'None of these photos are rated or protected. Turn off "Only rated photos" to import them all.' : 'Nothing to import with the current file type setting.');

  // Make sure there is room before starting.
  const need = items.reduce((n, it) => n + (it.size || 0), 0);
  const roomFor = (folder) => {
    try {
      fs.mkdirSync(folder, { recursive: true });
      const sf = fs.statfsSync(folder);
      return Number(sf.bavail) * Number(sf.bsize);
    } catch (e) { return Infinity; }
  };
  const gb = (b) => (b / 1e9).toFixed(b < 10e9 ? 1 : 0) + ' GB';
  const margin = 200 * 1024 * 1024;
  const mainFree = roomFor(st.mainFolder);
  if (mainFree < need + margin) throw new Error(`Not enough space. These photos need about ${gb(need)}, but the drive with ${st.mainFolder} only has ${gb(mainFree)} free.`);
  if (st.backupOn && st.backupFolder) {
    const backupFree = roomFor(st.backupFolder);
    if (backupFree < need + margin) throw new Error(`Not enough space on the backup drive. These photos need about ${gb(need)}, but ${st.backupFolder} only has ${gb(backupFree)} free.`);
  }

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
  store.markImported(result.doneItems);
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
  const willUpload = !result.cancelled && st.flickrOn && st.fileTypes !== 'raw' && !!flickrClient();
  if (willUpload) startFlickr(entry.id, summary, result.doneItems);
  const clouds = [];
  if (!result.cancelled) {
    for (const svc of Object.keys(Cloud.SERVICES)) {
      if (!(st.cloudOn || {})[svc] || !cloudClient(svc)) continue;
      const jpegOnly = Cloud.SERVICES[svc].jpegOnly;
      const events = summary.map((ev, i) => ({
        folder: ev.folder, base: ev.path,
        files: result.doneItems
          .filter((d) => d.eventIndex === i && (!jpegOnly || Naming.kindOf(d.dest) === 'jpeg'))
          .sort((a, b) => new Date(a.date) - new Date(b.date) || (a.dest < b.dest ? -1 : 1))
          .map((d) => d.dest)
      })).filter((e) => e.files.length);
      if (runCloud(svc, entry.id, events)) clouds.push(svc);
    }
  }
  const removable = source.kind === 'camera' ? 'camera' : 'card';
  if (!result.cancelled && removable === 'card' && st.ejectWhenDone) setTimeout(() => ejectSource(source).then(() => send('ejected', { ok: true })).catch((e) => send('ejected', { ok: false, message: e.message })), 1500);
  return Object.assign({ entry, flickr: willUpload, clouds, removable, autoEject: removable === 'card' && !!st.ejectWhenDone }, result, { doneItems: undefined, failedList: result.failed.slice(0, 50) });
}

// Flickr tags and album description for an event: the category and the year as tags,
// plus the description saved for that category in Settings.
function flickrExtras(category, date) {
  const st = store.settings;
  const out = { tags: '', description: '' };
  if (st.flickrTagsOn !== false) {
    const tags = [];
    if (category) tags.push(/\s/.test(category) ? `"${category.replace(/"/g, '')}"` : category);
    const y = date ? new Date(date).getFullYear() : NaN;
    if (!Number.isNaN(y)) tags.push(String(y));
    out.tags = tags.join(' ');
  }
  out.description = ((st.flickrDescriptions || {})[category] || '').trim();
  return out;
}

function categoryOfFolder(name) {
  const cats = (store.settings.categories || []).map((c) => (typeof c === 'string' ? c : c && c.name)).filter(Boolean);
  return cats.sort((a, b) => b.length - a.length).find((c) => String(name).toLowerCase().startsWith(c.toLowerCase())) || '';
}

function startFlickr(historyId, summary, doneItems) {
  const events = summary.map((ev, i) => Object.assign({
    album: ev.folder,
    files: doneItems
      .filter((d) => d.eventIndex === i && Naming.kindOf(d.dest) === 'jpeg')
      .sort((a, b) => new Date(a.date) - new Date(b.date) || (a.dest < b.dest ? -1 : 1))
      .map((d) => d.dest)
  }, flickrExtras(ev.category, ev.date))).filter((e) => e.files.length);
  runFlickr(historyId, events);
}

function uploadFolders(historyId, folders) {
  if (!flickrClient()) throw new Error('Connect Flickr in Settings first.');
  if (flickrJob) throw new Error('A Flickr upload is already running. Wait for it to finish.');
  const events = folders
    .map((f) => {
      const album = Naming.sanitize(f.album || path.basename(f.path));
      const files = fs.existsSync(f.path) ? folderJpegs(f.path) : [];
      let date = null;
      try { date = files[0] ? fs.statSync(files[0]).mtime : null; } catch (e) { /* no date */ }
      return Object.assign({ album, files }, flickrExtras(categoryOfFolder(album), date));
    })
    .filter((e) => e.files.length);
  const total = events.reduce((n, e) => n + e.files.length, 0);
  if (!total) throw new Error(folders.some((f) => fs.existsSync(f.path)) ? 'There are no JPEGs in that folder. Flickr only takes JPEGs.' : 'That folder is no longer on this computer.');
  runFlickr(historyId, events);
  return { total, albums: events.map((e) => e.album) };
}

function runFlickr(historyId, events) {
  const client = flickrClient();
  if (!client || flickrJob || !events.length) return;
  if (historyId) store.updateHistory(historyId, { flickr: 'Uploading to Flickr' });
  flickrState = { done: 0, total: events.reduce((n, e) => n + e.files.length, 0), album: events[0].album, failed: 0, finished: false };
  send('flickr-progress', flickrState);
  flickrJob = new FlickrUpload({
    client, privacy: store.settings.flickrPrivacy, ledger: store.flickrLedger(),
    onProgress: (p) => { flickrState = p; send('flickr-progress', p); }
  });
  flickrJob.run(events).then((r) => {
    const text = r.cancelled ? `Flickr upload stopped (${r.done - r.failed} of ${r.total})`
      : r.failed ? `Flickr: ${r.total - r.failed} uploaded, ${r.failed} failed${r.lastError ? ' (' + r.lastError + ')' : ''}`
      : `Uploaded to Flickr: ${r.albums.join(', ')}`;
    const nsid = (store.settings.flickr || {}).nsid;
    const links = nsid ? (r.albumLinks || []).map((a) => ({ title: a.title, url: `https://www.flickr.com/photos/${nsid}/albums/${a.id}` })) : [];
    let copied = false;
    if (links.length && !r.cancelled && store.settings.copyFlickrLink !== false) {
      try { clipboard.writeText(links.map((l) => (links.length > 1 ? `${l.title}: ${l.url}` : l.url)).join('\n')); copied = true; } catch (e) { /* clipboard busy */ }
    }
    if (historyId) store.updateHistory(historyId, { flickr: text, flickrLinks: links });
    send('history', store.history);
    send('flickr-links', { links, copied });
    if (store.settings.popupOn && Notification.isSupported()) new Notification({ title: r.failed ? 'Flickr upload finished with problems' : 'Flickr upload finished', body: copied ? `${text}. Album link copied, ready to paste.` : text }).show();
  }).catch((e) => {
    if (historyId) store.updateHistory(historyId, { flickr: `Flickr upload failed: ${e.message}` });
    send('history', store.history);
    send('flickr-progress', Object.assign({}, flickrState, { finished: true, error: e.message }));
  }).finally(() => { flickrJob = null; });
}

function registerIpc() {
  ipcMain.handle('state', () => ({
    settings: publicSettings(), history: store.history, sources: publicSources(), flickrProgress: flickrState, cloudProgress: cloudState, update: updater ? updater.state : null, justUpdated,
    datePresets: Naming.DATE_PRESETS, version: app.getVersion(),
    helperAvailable: helper.available, platform: process.platform
  }));
  ipcMain.handle('open-source', (e, id) => openSource(id));
  ipcMain.handle('import-start', (e, payload) => startImport(payload));
  ipcMain.handle('import-cancel', () => { if (importer) importer.cancel(); return true; });
  ipcMain.handle('settings-set', (e, patch) => {
    delete patch.flickr;
    delete patch.cloud;
    store.setSettings(patch);
    if ('startWithWindows' in patch) applyLoginItem();
    if ('autoUpdate' in patch && updater && updater.au) updater.au.autoInstallOnAppQuit = !!patch.autoUpdate;
    return publicSettings();
  });
  ipcMain.handle('flickr-begin', async (e, { key, secret }) => {
    const k = String(key || '').trim(), s = String(secret || '').trim();
    if (!k || !s) throw new Error('Enter both the Flickr key and secret.');
    const client = new Flickr({ key: k, secret: s });
    const req = await client.requestToken();
    flickrPending = { key: k, secret: s, token: req.token, tokenSecret: req.secret };
    await shell.openExternal(req.url);
    return true;
  });
  ipcMain.handle('flickr-finish', async (e, code) => {
    if (!flickrPending) throw new Error('Click Connect first.');
    const p = flickrPending;
    const client = new Flickr({ key: p.key, secret: p.secret });
    const acc = await client.accessToken(p.token, p.tokenSecret, code);
    flickrPending = null;
    store.setSettings({
      flickrOn: true,
      flickr: { key: protect(p.key), secret: protect(p.secret), token: protect(acc.token), tokenSecret: protect(acc.tokenSecret), username: acc.username, nsid: acc.nsid }
    });
    return publicSettings();
  });
  ipcMain.handle('flickr-disconnect', () => { store.setSettings({ flickr: null, flickrOn: false }); return publicSettings(); });
  ipcMain.handle('flickr-upload-history', (e, id) => {
    const h = store.history.find((x) => x.id === id);
    if (!h) throw new Error('That import is no longer in the history.');
    return uploadFolders(id, (h.folders || []).map((f) => ({ album: f.folder, path: f.path })));
  });
  ipcMain.handle('flickr-upload-folder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a folder to upload to Flickr', properties: ['openDirectory', 'multiSelections'], defaultPath: store.settings.mainFolder || undefined });
    if (r.canceled || !r.filePaths.length) return null;
    return uploadFolders(null, r.filePaths.map((p) => ({ path: p })));
  });
  ipcMain.handle('flickr-cancel', () => { if (flickrJob) flickrJob.cancel(); return true; });
  ipcMain.handle('cloud-connect', async (e, { svc, key, secret }) => {
    const def = Cloud.SERVICES[svc];
    if (!def || def.kind !== 'oauth2') throw new Error('Unknown service.');
    const clientId = String(key || '').trim();
    const clientSecret = String(secret || '').trim();
    if (!clientId) throw new Error(`Paste the ${def.name} ${svc === 'dropbox' ? 'App key' : 'Client ID'} first.`);
    if (def.needsSecret && !clientSecret) throw new Error(`Paste the ${def.name} Client secret too.`);
    const t = await Cloud.signIn2(svc, { clientId, clientSecret }, (url) => shell.openExternal(url));
    saveCloud(svc, { clientId, clientSecret: protect(clientSecret), access: protect(t.access), refresh: protect(t.refresh), expiresAt: t.expiresAt });
    let account = '';
    try { account = await cloudClient(svc).account(); } catch (err) { /* name is optional */ }
    saveCloud(svc, { account });
    store.setSettings({ cloudOn: Object.assign({}, store.settings.cloudOn, { [svc]: true }) });
    if (win) { win.show(); win.focus(); }
    return publicSettings();
  });
  ipcMain.handle('smug-begin', async (e, { key, secret }) => {
    const k = String(key || '').trim(), sct = String(secret || '').trim();
    if (!k || !sct) throw new Error('Enter both the SmugMug API key and secret.');
    const client = new Cloud.SmugMug({ key: k, secret: sct });
    const req = await client.requestToken();
    smugPending = { key: k, secret: sct, token: req.token, tokenSecret: req.secret };
    shell.openExternal(req.url);
    return true;
  });
  ipcMain.handle('smug-finish', async (e, code) => {
    if (!smugPending) throw new Error('Click Connect first.');
    const p = smugPending;
    const client = new Cloud.SmugMug({ key: p.key, secret: p.secret });
    const acc = await client.accessToken(p.token, p.tokenSecret, code);
    smugPending = null;
    let account = '';
    try { account = await client.account(); } catch (err) { /* optional */ }
    saveCloud('smugmug', { key: protect(p.key), secret: protect(p.secret), token: protect(acc.token), tokenSecret: protect(acc.tokenSecret), nick: client.nick, account });
    store.setSettings({ cloudOn: Object.assign({}, store.settings.cloudOn, { smugmug: true }) });
    return publicSettings();
  });
  ipcMain.handle('cloud-disconnect', (e, svc) => {
    saveCloud(svc, null);
    store.setSettings({ cloudOn: Object.assign({}, store.settings.cloudOn, { [svc]: false }) });
    return publicSettings();
  });
  ipcMain.handle('cloud-upload-history', (e, { svc, id }) => {
    const h = store.history.find((x) => x.id === id);
    if (!h) throw new Error('That import is no longer in the history.');
    return uploadCloudFolders(svc, id, (h.folders || []).map((f) => ({ album: f.folder, path: f.path })));
  });
  ipcMain.handle('cloud-upload-folder', async (e, svc) => {
    const name = Cloud.SERVICES[svc] ? Cloud.SERVICES[svc].name : '';
    const r = await dialog.showOpenDialog(win, { title: `Choose a folder to upload to ${name}`, properties: ['openDirectory', 'multiSelections'], defaultPath: store.settings.mainFolder || undefined });
    if (r.canceled || !r.filePaths.length) return null;
    return uploadCloudFolders(svc, null, r.filePaths.map((p) => ({ path: p })));
  });
  ipcMain.handle('cloud-cancel', (e, svc) => { if (cloudJobs[svc]) cloudJobs[svc].cancel(); return true; });
  ipcMain.handle('eject-source', async () => {
    const source = scan && scan.source;
    await ejectSource(source);
    return true;
  });
  ipcMain.handle('copy-text', (e, text) => { clipboard.writeText(String(text || '')); return true; });
  ipcMain.handle('update-check', async () => (updater ? updater.check() : null));
  ipcMain.handle('update-install', () => { if (updater && updater.state.state === 'ready') { quitting = true; updater.install(); } return true; });
  ipcMain.handle('update-download', () => { shell.openExternal('https://capturepace.vercel.app/#download'); return true; });
  ipcMain.handle('cloud-help', (e, svc) => { shell.openExternal(`https://capturepace.vercel.app/#cloud-${svc}`); return true; });
  ipcMain.handle('cloud-keypage', (e, svc) => { if (Cloud.SERVICES[svc]) shell.openExternal(Cloud.SERVICES[svc].keyPage); return true; });
  ipcMain.handle('open-external', (e, url) => {
    if (/^https:\/\/(www\.)?flickr\.com\//.test(url)) shell.openExternal(url);
    return true;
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
    store.setSettings({ soundFile: dest, soundName: path.basename(src) });
    return publicSettings();
  });
  ipcMain.handle('open-path', (e, p) => shell.openPath(p));
  ipcMain.handle('devices', () => [...deviceStatus.values()]);
  ipcMain.handle('devices-recheck', () => {
    for (const [id, c] of [...infoCache.entries()]) if (c.state !== 'camera' && c.state !== 'pending') infoCache.delete(id);
    onDevices(cameraDevices).catch(() => {});
    pollDrives();
    return true;
  });
  ipcMain.handle('clear-history', (e, id) => { store.clearHistory(id || null); return store.history; });
  ipcMain.handle('sound-url', () => {
    const f = store.settings.soundFile;
    return f && fs.existsSync(f) ? `file:///${f.replace(/\\/g, '/').replace(/^\/+/, '')}` : '';
  });
}

app.on('second-instance', showWindow);
app.on('activate', () => { if (store) showWindow(); });
app.on('before-quit', () => { quitting = true; if (helper) helper.stop(); });
app.on('window-all-closed', () => { if (!store || !store.settings.keepInTray) app.quit(); });

function busy() {
  return !!(importer || flickrJob || Object.keys(cloudJobs).length);
}

// Installs a downloaded update by itself when nothing is running and the window is closed.
function maybeAutoInstall() {
  if (!updater || updater.state.state !== 'ready' || store.settings.autoUpdate === false) return false;
  if (busy() || (win && win.isVisible())) return false;
  try { fs.writeFileSync(restartFlag, '1'); } catch (e) { /* ignore */ }
  quitting = true;
  updater.install();
  return true;
}

function startUpdater() {
  let au = null;
  if (process.platform === 'win32' && app.isPackaged) {
    try { au = require('electron-updater').autoUpdater; } catch (e) { au = null; }
  }
  updater = new Updater({ current: app.getVersion(), platform: process.platform, autoUpdater: au });
  if (au) au.autoInstallOnAppQuit = store.settings.autoUpdate !== false;
  updater.on('state', (st) => send('update-state', st));
  updater.on('ready', (v) => {
    if (maybeAutoInstall()) return;
    if (Notification.isSupported()) new Notification({ title: `CapturePace ${v} is ready`, body: 'It installs when you close CapturePace, or click Restart now.' }).show();
  });
  updater.on('available', (v) => {
    if (Notification.isSupported()) new Notification({ title: `CapturePace ${v} is out`, body: 'Open CapturePace to download it.' }).show();
  });
  if (app.isPackaged) updater.start();
  setInterval(maybeAutoInstall, 10 * 60 * 1000);
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'), app.getPath('pictures'));
  helper = new CameraHelper(helperPath());
  registerIpc();
  try { locateOldImports(); } catch (e) { /* not important */ }
  createWindow();
  createTray();
  applyLoginItem();
  // Remember which version ran last, so the app can say "Updated to …" once after an update.
  const prev = store.settings.lastVersion;
  justUpdated = prev && prev !== app.getVersion() ? app.getVersion() : '';
  store.setSettings({ lastVersion: app.getVersion() });
  startUpdater();
  helper.on('devices', (d) => { onDevices(d).catch(() => {}); });
  helper.startWatch();
  pollDrives();
  setInterval(pollDrives, 3000);
});

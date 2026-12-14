// Settings, import history and the list of already-imported files,
// kept as small JSON files in the app's own folder on this computer.
const fs = require('fs');
const path = require('path');

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function defaultSettings(picturesDir) {
  return {
    categories: ['Basketball', 'Friday Football', 'Sunday Service'],
    mainFolder: picturesDir,
    backupOn: false,
    backupFolder: '',
    splitOn: true,
    gapHours: 3,
    rawSplit: true,
    fileTypes: 'both',
    datePattern: 'M-d-yy',
    customPattern: 'yyyy.MM.dd',
    useCustomPattern: false,
    cameraNicknames: {},
    thumbSize: 56,
    soundOn: true,
    soundFile: '',
    soundName: 'Default chime',
    popupOn: true,
    openFolderWhenDone: false,
    startWithWindows: true,
    keepInTray: true,
    lowBatteryWarning: 25,
    flickrOn: false,
    flickrPrivacy: 'private',
    flickr: null
  };
}

class Store {
  constructor(dir, picturesDir) {
    this.dir = dir;
    this.files = {
      settings: path.join(dir, 'settings.json'),
      history: path.join(dir, 'history.json'),
      ledger: path.join(dir, 'imported.json'),
      flickr: path.join(dir, 'flickr-uploaded.json')
    };
    this.settings = Object.assign(defaultSettings(picturesDir), readJson(this.files.settings, {}));
    this.history = readJson(this.files.history, []);
    this.ledger = new Set(readJson(this.files.ledger, []));
    this.flickrMap = readJson(this.files.flickr, {});
  }

  updateHistory(id, patch) {
    this.history = this.history.map((h) => (h.id === id ? Object.assign({}, h, patch) : h));
    writeJson(this.files.history, this.history);
  }

  // Remembers which files are already on Flickr, so a stopped upload can pick up where it left off.
  flickrLedger() {
    const map = this.flickrMap;
    const keyOf = (f) => String(f).toLowerCase();
    return {
      get: (f) => (map[keyOf(f)] || {}).id || null,
      set: (f, id) => { map[keyOf(f)] = { id, album: false }; },
      inAlbum: (f) => !!(map[keyOf(f)] || {}).album,
      markAlbum: (f) => { if (map[keyOf(f)]) map[keyOf(f)].album = true; },
      save: () => writeJson(this.files.flickr, map)
    };
  }

  setSettings(patch) {
    this.settings = Object.assign({}, this.settings, patch);
    writeJson(this.files.settings, this.settings);
    return this.settings;
  }

  addHistory(entry) {
    this.history.unshift(entry);
    this.history = this.history.slice(0, 500);
    writeJson(this.files.history, this.history);
  }

  isImported(key) {
    return this.ledger.has(key);
  }

  markImported(keys) {
    for (const k of keys) this.ledger.add(k);
    writeJson(this.files.ledger, [...this.ledger]);
  }
}

module.exports = { Store, defaultSettings, readJson, writeJson };

// Updates. The newest version's details live in a small file (latest.yml) on the
// "capturepace-latest" release. Windows downloads and installs updates by itself;
// the Mac shows that an update is ready and links to the download, because macOS
// only lets apps signed with an Apple developer account replace themselves.
const { EventEmitter } = require('events');

const FEED = 'https://github.com/sBranha/Software-Updates/releases/download/capturepace-latest';
const SITE = 'https://capturepace.vercel.app/#download';
const HOURS = 4;

function newer(a, b) {
  const pa = String(a || '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return true;
    if ((pa[i] || 0) < (pb[i] || 0)) return false;
  }
  return false;
}

function versionFromYml(text) {
  const m = /^version:\s*['"]?([0-9][^'"\s]*)/m.exec(String(text || ''));
  return m ? m[1] : '';
}

// state: idle | checking | latest | available | downloading | ready | error
class Updater extends EventEmitter {
  constructor({ current, platform, autoUpdater, log }) {
    super();
    this.current = current;
    this.platform = platform;
    this.au = autoUpdater || null; // electron-updater (Windows only)
    this.log = log || (() => {});
    this.state = { state: 'idle', current, latest: '', percent: 0, message: '', downloadUrl: SITE, canInstall: !!this.au };
    this.timer = null;
    if (this.au) this.wire();
  }

  set(patch) {
    this.state = Object.assign({}, this.state, patch);
    this.emit('state', this.state);
  }

  wire() {
    const au = this.au;
    au.autoDownload = true;
    au.autoInstallOnAppQuit = true;
    au.allowPrerelease = false;
    au.setFeedURL({ provider: 'generic', url: FEED });
    au.on('checking-for-update', () => this.set({ state: 'checking', message: '' }));
    au.on('update-not-available', () => this.set({ state: 'latest', message: '', checkedAt: Date.now() }));
    au.on('update-available', (info) => this.set({ state: 'downloading', latest: info.version, percent: 0 }));
    au.on('download-progress', (p) => this.set({ state: 'downloading', percent: Math.round(p.percent || 0) }));
    au.on('update-downloaded', (info) => { this.set({ state: 'ready', latest: info.version, percent: 100 }); this.emit('ready', info.version); });
    au.on('error', (e) => this.set({ state: 'error', message: friendly(e) }));
  }

  async check() {
    if (this.state.state === 'downloading' || this.state.state === 'ready') return this.state;
    try {
      if (this.au) {
        await this.au.checkForUpdates();
      } else {
        this.set({ state: 'checking', message: '' });
        const res = await fetch(`${FEED}/latest.yml?t=${Date.now()}`, { redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const latest = versionFromYml(await res.text());
        if (latest && newer(latest, this.current)) { this.set({ state: 'available', latest }); this.emit('available', latest); }
        else this.set({ state: 'latest', latest, checkedAt: Date.now() });
      }
    } catch (e) {
      this.set({ state: 'error', message: friendly(e) });
    }
    return this.state;
  }

  start(delayMs) {
    clearInterval(this.timer);
    setTimeout(() => this.check(), delayMs == null ? 15000 : delayMs);
    this.timer = setInterval(() => this.check(), HOURS * 3600 * 1000);
  }

  install() {
    if (this.au && this.state.state === 'ready') this.au.quitAndInstall(true, true);
  }
}

function friendly(e) {
  const m = String((e && e.message) || e || '');
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::|network|fetch failed/i.test(m)) return 'No internet connection. It will try again later.';
  if (/404/.test(m)) return 'No update information was found yet.';
  return m.split('\n')[0].slice(0, 160);
}

module.exports = { Updater, newer, versionFromYml, FEED, SITE };

// Cloud uploads: Dropbox, OneDrive, Google Drive (OAuth 2.0 with PKCE) and SmugMug (OAuth 1.0a).
// Drives get an exact copy of each event folder under "CapturePace/<event>/".
// SmugMug gets the JPEGs in an album named after the event.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { signature, enc, parseQuery } = require('./flickr');

const PORT = 53682;
const REDIRECT = `http://localhost:${PORT}/`;
const ROOT = 'CapturePace';

const SERVICES = {
  dropbox: {
    name: 'Dropbox', kind: 'oauth2', needsSecret: false, jpegOnly: false,
    authUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    scope: 'account_info.read files.content.write files.content.read files.metadata.read',
    extra: { token_access_type: 'offline' },
    keyPage: 'https://www.dropbox.com/developers/apps'
  },
  onedrive: {
    name: 'OneDrive', kind: 'oauth2', needsSecret: false, jpegOnly: false,
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'Files.ReadWrite User.Read offline_access',
    extra: { prompt: 'select_account' },
    keyPage: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade'
  },
  gdrive: {
    name: 'Google Drive', kind: 'oauth2', needsSecret: true, jpegOnly: false,
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/drive.file',
    extra: { access_type: 'offline', prompt: 'consent' },
    keyPage: 'https://console.cloud.google.com/apis/credentials'
  },
  smugmug: {
    name: 'SmugMug', kind: 'oauth1', needsSecret: true, jpegOnly: true,
    keyPage: 'https://api.smugmug.com/api/developer/apply'
  }
};

// ---------- OAuth 2.0 sign-in (browser + a one-time local page that catches the reply) ----------

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function pkce() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function authUrl(svc, clientId, challenge, state) {
  const s = SERVICES[svc];
  const q = Object.assign({
    client_id: clientId, response_type: 'code', redirect_uri: REDIRECT, state,
    code_challenge: challenge, code_challenge_method: 'S256', scope: s.scope
  }, s.extra);
  return `${s.authUrl}?${new URLSearchParams(q).toString()}`;
}

// Waits for the browser to come back to http://localhost:53682/?code=...
function waitForCode(state, timeoutMs = 5 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const servers = [];
    let done = false;
    const finish = (err, code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      setTimeout(() => servers.forEach((sv) => { try { sv.close(); } catch (e) { /* closed */ } }), 300);
      if (err) reject(err); else resolve(code);
    };
    const handler = (req, res) => {
      const u = new URL(req.url, REDIRECT);
      if (u.pathname !== '/') { res.writeHead(404); res.end(); return; }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      const err = u.searchParams.get('error_description') || u.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><title>CapturePace</title><body style="font-family:system-ui;background:#0d0b0a;color:#f6f3ef;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center"><h1 style="color:#ff7a1a">${ok ? 'Connected' : 'Not connected'}</h1><p>${ok ? 'You can close this tab and go back to CapturePace.' : 'Something went wrong. Go back to CapturePace and try again.'}</p></div>`);
      if (ok) finish(null, u.searchParams.get('code'));
      else if (err || u.searchParams.has('state')) finish(new Error(err || 'Sign-in was cancelled.'));
    };
    const timer = setTimeout(() => finish(new Error('Sign-in timed out. Click Connect to try again.')), timeoutMs);
    let listening = 0, failures = 0;
    for (const host of ['127.0.0.1', '::1']) {
      const sv = http.createServer(handler);
      sv.on('error', () => {
        failures++;
        if (failures === 2 && !listening) finish(new Error(`CapturePace could not listen on port ${PORT}. Close other apps using it and try again.`));
      });
      sv.listen(PORT, host, () => { listening++; });
      servers.push(sv);
    }
  });
}

async function tokenRequest(svc, params) {
  const res = await fetch(SERVICES[svc].tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(data.error_description || data.error_summary || data.error || `${SERVICES[svc].name} sign-in failed (${res.status}).`);
  return {
    access: data.access_token,
    refresh: data.refresh_token || '',
    expiresAt: Date.now() + (Number(data.expires_in || 3600) - 120) * 1000
  };
}

// Full sign-in: opens the browser, waits for the reply, trades the code for tokens.
async function signIn2(svc, { clientId, clientSecret }, openBrowser) {
  const { verifier, challenge } = pkce();
  const state = b64url(crypto.randomBytes(16));
  const waiting = waitForCode(state);
  await new Promise((r) => setTimeout(r, 150));
  openBrowser(authUrl(svc, clientId, challenge, state));
  const code = await waiting;
  const params = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier };
  if (clientSecret) params.client_secret = clientSecret;
  return tokenRequest(svc, params);
}

// ---------- Clients ----------

// Holds the tokens for one OAuth 2.0 service and refreshes them when they run out.
class OAuth2Session {
  constructor(svc, { clientId, clientSecret, access, refresh, expiresAt }, onTokens) {
    this.svc = svc;
    this.clientId = clientId;
    this.clientSecret = clientSecret || '';
    this.tokens = { access, refresh, expiresAt: Number(expiresAt || 0) };
    this.onTokens = onTokens || (() => {});
  }

  async access(force) {
    if (!force && this.tokens.access && Date.now() < this.tokens.expiresAt) return this.tokens.access;
    if (!this.tokens.refresh) throw new Error(`Reconnect ${SERVICES[this.svc].name} in Settings.`);
    const params = { grant_type: 'refresh_token', refresh_token: this.tokens.refresh, client_id: this.clientId };
    if (this.clientSecret) params.client_secret = this.clientSecret;
    if (this.svc === 'onedrive') params.scope = SERVICES.onedrive.scope;
    const t = await tokenRequest(this.svc, params);
    this.tokens = { access: t.access, refresh: t.refresh || this.tokens.refresh, expiresAt: t.expiresAt };
    this.onTokens(this.tokens);
    return this.tokens.access;
  }

  // fetch with the access token; retries once with a fresh token on 401.
  async fetch(url, opts = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.access(attempt > 0);
      const headers = Object.assign({}, opts.headers, { Authorization: `Bearer ${token}` });
      const res = await fetch(url, Object.assign({}, opts, { headers }));
      if (res.status !== 401 || attempt > 0) return res;
    }
    return null;
  }
}

async function errText(res, name) {
  const t = await res.text().catch(() => '');
  let msg = '';
  try {
    const j = JSON.parse(t);
    msg = j.error_summary || (j.error && (j.error.message || j.error)) || j.message || '';
  } catch (e) { msg = t.slice(0, 160); }
  return new Error(`${name}: ${typeof msg === 'string' && msg ? msg : 'error ' + res.status}`);
}

function readChunk(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, start);
    return n === length ? buf : buf.subarray(0, n);
  } finally { fs.closeSync(fd); }
}

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.heic': 'image/heic', '.tif': 'image/tiff', '.tiff': 'image/tiff' };
const mimeOf = (f) => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';

// Dropbox's API-Arg header must be plain ASCII.
const asciiJson = (o) => JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

class Dropbox {
  constructor(session) { this.s = session; this.name = 'Dropbox'; }

  async account() {
    const res = await this.s.fetch('https://api.dropboxapi.com/2/users/get_current_account', { method: 'POST' });
    if (!res.ok) throw await errText(res, this.name);
    const d = await res.json();
    return (d.name && d.name.display_name) || d.email || '';
  }

  // parts: ['Basketball 12-11-26', 'RAW', 'DSC_0001.NEF']
  async put(file, parts) {
    const dest = '/' + [ROOT, ...parts].join('/');
    const size = fs.statSync(file).size;
    const commit = { path: dest, mode: 'add', autorename: false, mute: true };
    const CH = 100 * 1024 * 1024;
    let res;
    if (size <= 140 * 1024 * 1024) {
      res = await this.s.fetch('https://content.dropboxapi.com/2/files/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': asciiJson(commit) },
        body: fs.readFileSync(file)
      });
    } else {
      let r = await this.s.fetch('https://content.dropboxapi.com/2/files/upload_session/start', {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': asciiJson({ close: false }) }, body: readChunk(file, 0, CH)
      });
      if (!r.ok) throw await errText(r, this.name);
      const id = (await r.json()).session_id;
      let offset = CH;
      while (size - offset > CH) {
        r = await this.s.fetch('https://content.dropboxapi.com/2/files/upload_session/append_v2', {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': asciiJson({ cursor: { session_id: id, offset }, close: false }) }, body: readChunk(file, offset, CH)
        });
        if (!r.ok) throw await errText(r, this.name);
        offset += CH;
      }
      res = await this.s.fetch('https://content.dropboxapi.com/2/files/upload_session/finish', {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': asciiJson({ cursor: { session_id: id, offset }, commit }) }, body: readChunk(file, offset, size - offset)
      });
    }
    if (res.ok) return 'uploaded';
    const t = await res.text();
    if (res.status === 409 && /conflict/.test(t)) return 'exists';
    throw new Error(`Dropbox: ${(t.match(/"error_summary":\s*"([^"]+)"/) || [])[1] || 'error ' + res.status}`);
  }

  where(folder) { return `Dropbox/${ROOT}/${folder}`; }
}

class OneDrive {
  constructor(session) { this.s = session; this.name = 'OneDrive'; }

  async account() {
    const res = await this.s.fetch('https://graph.microsoft.com/v1.0/me');
    if (!res.ok) throw await errText(res, this.name);
    const d = await res.json();
    return d.displayName || d.userPrincipalName || '';
  }

  async put(file, parts) {
    const p = [ROOT, ...parts].map(encodeURIComponent).join('/');
    const base = `https://graph.microsoft.com/v1.0/me/drive/root:/${p}:`;
    const size = fs.statSync(file).size;
    if (size <= 4 * 1024 * 1024) {
      const res = await this.s.fetch(`${base}/content?@microsoft.graph.conflictBehavior=fail`, {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: fs.readFileSync(file)
      });
      if (res.ok) return 'uploaded';
      if (res.status === 409) return 'exists';
      throw await errText(res, this.name);
    }
    const sess = await this.s.fetch(`${base}/createUploadSession`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'fail' } })
    });
    if (sess.status === 409) return 'exists';
    if (!sess.ok) throw await errText(sess, this.name);
    const { uploadUrl } = await sess.json();
    const CH = 320 * 1024 * 32; // 10 MiB, a multiple of 320 KiB as OneDrive requires
    for (let start = 0; start < size; start += CH) {
      const chunk = readChunk(file, start, Math.min(CH, size - start));
      const end = start + chunk.length - 1;
      const r = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(chunk.length) }, body: chunk });
      if (r.status === 409) return 'exists';
      if (!r.ok) throw await errText(r, this.name);
    }
    return 'uploaded';
  }

  where(folder) { return `OneDrive/${ROOT}/${folder}`; }
}

class GoogleDrive {
  constructor(session) { this.s = session; this.name = 'Google Drive'; this.folders = new Map(); }

  async account() {
    const res = await this.s.fetch('https://www.googleapis.com/drive/v3/about?fields=user');
    if (!res.ok) throw await errText(res, this.name);
    const d = await res.json();
    return (d.user && (d.user.displayName || d.user.emailAddress)) || '';
  }

  async find(name, parent, folder) {
    const q = [`name = '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`, `'${parent}' in parents`, 'trashed = false',
      folder ? "mimeType = 'application/vnd.google-apps.folder'" : "mimeType != 'application/vnd.google-apps.folder'"].join(' and ');
    const res = await this.s.fetch(`https://www.googleapis.com/drive/v3/files?${new URLSearchParams({ q, fields: 'files(id,name)', spaces: 'drive', pageSize: '10' })}`);
    if (!res.ok) throw await errText(res, this.name);
    const d = await res.json();
    return d.files && d.files[0] ? d.files[0].id : null;
  }

  async folder(parts) {
    let parent = 'root';
    let key = '';
    for (const name of parts) {
      key += '/' + name;
      if (this.folders.has(key)) { parent = this.folders.get(key); continue; }
      let id = await this.find(name, parent, true);
      if (!id) {
        const res = await this.s.fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] })
        });
        if (!res.ok) throw await errText(res, this.name);
        id = (await res.json()).id;
      }
      this.folders.set(key, id);
      parent = id;
    }
    return parent;
  }

  async put(file, parts) {
    const name = parts[parts.length - 1];
    const parent = await this.folder([ROOT, ...parts.slice(0, -1)]);
    if (await this.find(name, parent, false)) return 'exists';
    const size = fs.statSync(file).size;
    const start = await this.s.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mimeOf(file), 'X-Upload-Content-Length': String(size) },
      body: JSON.stringify({ name, parents: [parent] })
    });
    if (!start.ok) throw await errText(start, this.name);
    const url = start.headers.get('location');
    const body = typeof fs.openAsBlob === 'function' ? await fs.openAsBlob(file) : fs.readFileSync(file);
    const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': mimeOf(file) }, body });
    if (!res.ok) throw await errText(res, this.name);
    return 'uploaded';
  }

  where(folder) { return `Google Drive/${ROOT}/${folder}`; }
}

// SmugMug API v2, OAuth 1.0a (same signing as Flickr).
const SM_API = 'https://api.smugmug.com';
const SM_OAUTH = `${SM_API}/services/oauth/1.0a`;

class SmugMug {
  constructor({ key, secret, token, tokenSecret, nick }) {
    this.key = key; this.secret = secret; this.token = token || ''; this.tokenSecret = tokenSecret || ''; this.nick = nick || '';
    this.name = 'SmugMug';
    this.albums = null;
  }

  header(method, url, query, extra, tokenSecret) {
    const o = {
      oauth_consumer_key: this.key, oauth_nonce: crypto.randomBytes(16).toString('hex'), oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: String(Math.floor(Date.now() / 1000)), oauth_version: '1.0'
    };
    if (this.token) o.oauth_token = this.token;
    Object.assign(o, extra || {});
    o.oauth_signature = signature(method, url, Object.assign({}, query || {}, o), this.secret, tokenSecret == null ? this.tokenSecret : tokenSecret);
    return 'OAuth ' + Object.keys(o).map((k) => `${enc(k)}="${enc(o[k])}"`).join(', ');
  }

  async requestToken() {
    const url = `${SM_OAUTH}/getRequestToken`;
    const saved = this.token; this.token = '';
    const auth = this.header('GET', url, {}, { oauth_callback: 'oob' }, '');
    this.token = saved;
    const res = await fetch(url, { headers: { Authorization: auth } });
    const q = parseQuery(await res.text());
    if (!res.ok || !q.oauth_token) throw new Error('SmugMug did not accept the key and secret.');
    return { token: q.oauth_token, secret: q.oauth_token_secret, url: `${SM_OAUTH}/authorize?oauth_token=${enc(q.oauth_token)}&Access=Full&Permissions=Add` };
  }

  async accessToken(reqToken, reqSecret, verifier) {
    const url = `${SM_OAUTH}/getAccessToken`;
    this.token = reqToken;
    const res = await fetch(url, { headers: { Authorization: this.header('GET', url, {}, { oauth_verifier: String(verifier).trim() }, reqSecret) } });
    const q = parseQuery(await res.text());
    if (!res.ok || !q.oauth_token) throw new Error('That code did not work. Start again and copy the new code.');
    this.token = q.oauth_token; this.tokenSecret = q.oauth_token_secret;
    return { token: this.token, tokenSecret: this.tokenSecret };
  }

  async api(method, apiPath, query, body) {
    const url = `${SM_API}${apiPath}`;
    const qs = query && Object.keys(query).length ? '?' + Object.keys(query).map((k) => `${enc(k)}=${enc(query[k])}`).join('&') : '';
    const res = await fetch(url + qs, {
      method,
      headers: Object.assign({ Accept: 'application/json', Authorization: this.header(method, url, query) }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`SmugMug: ${data.Message || 'error ' + res.status}`);
    return data.Response || {};
  }

  async account() {
    const r = await this.api('GET', '/api/v2!authuser');
    this.nick = (r.User && r.User.NickName) || '';
    return (r.User && (r.User.Name || r.User.NickName)) || '';
  }

  async loadAlbums() {
    if (this.albums) return this.albums;
    if (!this.nick) await this.account();
    this.albums = [];
    for (let start = 1; start < 5000; start += 200) {
      const r = await this.api('GET', `/api/v2/user/${encodeURIComponent(this.nick)}!albums`, { start: String(start), count: '200' });
      const list = r.Album || [];
      for (const a of list) this.albums.push({ name: a.Name, uri: a.Uri });
      if (list.length < 200) break;
    }
    return this.albums;
  }

  async album(name) {
    const all = await this.loadAlbums();
    const found = all.find((a) => a.name === name);
    if (found) return found.uri;
    const r = await this.api('POST', `/api/v2/folder/user/${encodeURIComponent(this.nick)}!albums`, {}, { Name: name, UrlName: urlName(name), Privacy: 'Unlisted' });
    const uri = r.Album && r.Album.Uri;
    if (!uri) throw new Error('SmugMug did not create the album.');
    all.push({ name, uri });
    return uri;
  }

  async put(file, parts) {
    const albumUri = await this.album(parts[0]);
    const url = 'https://upload.smugmug.com/';
    const data = fs.readFileSync(file);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: this.header('POST', url, {}),
        Accept: 'application/json',
        'Content-Type': mimeOf(file),
        'Content-MD5': crypto.createHash('md5').update(data).digest('base64'),
        'X-Smug-AlbumUri': albumUri,
        'X-Smug-FileName': path.basename(file),
        'X-Smug-ResponseType': 'JSON',
        'X-Smug-Version': 'v2'
      },
      body: data
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || d.stat !== 'ok') throw new Error(`SmugMug: ${(d && (d.message || d.Message)) || 'upload failed (' + res.status + ')'}`);
    return 'uploaded';
  }

  where(folder) { return `SmugMug album "${folder}"`; }
}

// SmugMug album web names: start with a capital letter, then letters, digits and dashes.
function urlName(name) {
  let s = String(name).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s) s = 'Album';
  if (!/^[A-Za-z]/.test(s)) s = 'A-' + s;
  return (s[0].toUpperCase() + s.slice(1)).slice(0, 60);
}

// ---------- Upload job ----------

// events: [{ folder: 'Basketball 12-11-26', base: '<local event folder>', files: [paths] }]
class CloudUpload {
  constructor({ svc, client, ledger, onProgress }) {
    this.svc = svc;
    this.client = client;
    this.ledger = ledger; // { has(svc, file), add(svc, file), save() }
    this.onProgress = onProgress || (() => {});
    this.cancelled = false;
  }

  cancel() { this.cancelled = true; }

  async withRetry(fn) {
    const waits = [2000, 6000, 15000];
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if (i >= waits.length || this.cancelled || /Reconnect|not valid|invalid_grant/i.test(e.message)) throw e;
        await new Promise((r) => setTimeout(r, waits[i]));
      }
    }
  }

  async run(events) {
    const total = events.reduce((n, e) => n + e.files.length, 0);
    let done = 0, failed = 0, uploaded = 0;
    for (const ev of events) {
      for (const file of ev.files) {
        if (this.cancelled) break;
        this.onProgress({ svc: this.svc, done, total, folder: ev.folder, file: path.basename(file), failed });
        try {
          if (!this.ledger.has(this.svc, file)) {
            const rel = path.relative(ev.base, file).split(path.sep).filter(Boolean);
            const parts = SERVICES[this.svc].jpegOnly ? [ev.folder, path.basename(file)] : [ev.folder, ...(rel.length && !rel[0].startsWith('..') ? rel : [path.basename(file)])];
            const r = await this.withRetry(() => this.client.put(file, parts));
            if (r === 'uploaded') uploaded++;
            this.ledger.add(this.svc, file);
            if (done % 10 === 0) this.ledger.save();
          }
        } catch (e) {
          failed++;
          this.lastError = e.message;
          if (/Reconnect|invalid_grant/i.test(e.message)) { this.fatal = e.message; this.cancelled = true; }
        }
        done++;
      }
    }
    this.ledger.save();
    const result = { svc: this.svc, done, total, failed, uploaded, cancelled: this.cancelled && !this.fatal, folders: events.map((e) => this.client.where(e.folder)), lastError: this.fatal || this.lastError || '' };
    this.onProgress(Object.assign({ folder: '', file: '', finished: true }, result));
    return result;
  }
}

module.exports = { SERVICES, REDIRECT, PORT, ROOT, signIn2, OAuth2Session, Dropbox, OneDrive, GoogleDrive, SmugMug, CloudUpload, urlName, asciiJson, authUrl, pkce };

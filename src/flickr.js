// Flickr: sign-in (OAuth 1.0a), uploads, and albums.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REQUEST_URL = 'https://www.flickr.com/services/oauth/request_token';
const AUTHORIZE_URL = 'https://www.flickr.com/services/oauth/authorize';
const ACCESS_URL = 'https://www.flickr.com/services/oauth/access_token';
const REST_URL = 'https://api.flickr.com/services/rest';
const UPLOAD_URL = 'https://up.flickr.com/services/upload/';
const ALBUM_LIMIT = 999;

const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function signature(method, url, params, consumerSecret, tokenSecret) {
  const norm = Object.keys(params).sort().map((k) => `${enc(k)}=${enc(params[k])}`).join('&');
  const base = [method.toUpperCase(), enc(url), enc(norm)].join('&');
  const key = `${enc(consumerSecret)}&${enc(tokenSecret || '')}`;
  return crypto.createHmac('sha1', key).update(base).digest('base64');
}

function parseQuery(text) {
  const out = {};
  for (const part of String(text).split('&')) {
    const [k, v] = part.split('=');
    if (k) out[decodeURIComponent(k)] = decodeURIComponent((v || '').replace(/\+/g, ' '));
  }
  return out;
}

class Flickr {
  constructor({ key, secret, token, tokenSecret }) {
    this.key = key;
    this.secret = secret;
    this.token = token || '';
    this.tokenSecret = tokenSecret || '';
  }

  oauth(extra) {
    const p = {
      oauth_consumer_key: this.key,
      oauth_nonce: crypto.randomBytes(16).toString('hex'),
      oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: String(Math.floor(Date.now() / 1000)),
      oauth_version: '1.0'
    };
    if (this.token) p.oauth_token = this.token;
    return Object.assign(p, extra || {});
  }

  signedUrl(url, params, tokenSecret) {
    const all = Object.assign(this.oauth(), params);
    all.oauth_signature = signature('GET', url, all, this.secret, tokenSecret == null ? this.tokenSecret : tokenSecret);
    return `${url}?${Object.keys(all).map((k) => `${enc(k)}=${enc(all[k])}`).join('&')}`;
  }

  async requestToken() {
    const saved = this.token;
    this.token = '';
    const res = await fetch(this.signedUrl(REQUEST_URL, { oauth_callback: 'oob' }, ''));
    this.token = saved;
    const text = await res.text();
    const q = parseQuery(text);
    if (!res.ok || !q.oauth_token) throw new Error(friendly(text) || 'Flickr did not accept the key and secret.');
    return { token: q.oauth_token, secret: q.oauth_token_secret, url: `${AUTHORIZE_URL}?oauth_token=${enc(q.oauth_token)}&perms=write` };
  }

  async accessToken(reqToken, reqSecret, verifier) {
    this.token = reqToken;
    const res = await fetch(this.signedUrl(ACCESS_URL, { oauth_verifier: String(verifier).trim() }, reqSecret));
    const text = await res.text();
    const q = parseQuery(text);
    if (!res.ok || !q.oauth_token) throw new Error(friendly(text) || 'That code did not work. Start again and copy the new code.');
    this.token = q.oauth_token;
    this.tokenSecret = q.oauth_token_secret;
    return { token: q.oauth_token, tokenSecret: q.oauth_token_secret, username: q.username || q.fullname || '', nsid: q.user_nsid || '' };
  }

  async call(method, params, httpMethod) {
    const p = Object.assign({ method, format: 'json', nojsoncallback: '1' }, params || {});
    let res;
    if (httpMethod === 'POST') {
      const all = Object.assign(this.oauth(), p);
      all.oauth_signature = signature('POST', REST_URL, all, this.secret, this.tokenSecret);
      res = await fetch(REST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: Object.keys(all).map((k) => `${enc(k)}=${enc(all[k])}`).join('&')
      });
    } else {
      res = await fetch(this.signedUrl(REST_URL, p));
    }
    const data = await res.json();
    if (data.stat !== 'ok') throw new Error(data.message || `Flickr error ${data.code || res.status}`);
    return data;
  }

  async upload(file, { isPublic, isFriend, isFamily }, extra) {
    const fields = Object.assign(this.oauth(), {
      is_public: isPublic ? '1' : '0',
      is_friend: isFriend ? '1' : '0',
      is_family: isFamily ? '1' : '0',
      hidden: '1',
      content_type: '1',
      safety_level: '1'
    }, extra && extra.tags ? { tags: extra.tags } : {});
    fields.oauth_signature = signature('POST', UPLOAD_URL, fields, this.secret, this.tokenSecret);
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const blob = typeof fs.openAsBlob === 'function'
      ? await fs.openAsBlob(file, { type: 'image/jpeg' })
      : new Blob([fs.readFileSync(file)], { type: 'image/jpeg' });
    form.append('photo', blob, path.basename(file));
    const res = await fetch(UPLOAD_URL, { method: 'POST', body: form });
    const text = await res.text();
    const id = /<photoid[^>]*>(\d+)<\/photoid>/.exec(text);
    if (!id) {
      const err = /<err[^>]*msg="([^"]*)"/.exec(text);
      throw new Error(err ? err[1] : `Upload failed (${res.status})`);
    }
    return id[1];
  }

  async albums() {
    const out = [];
    for (let page = 1; page <= 20; page++) {
      const data = await this.call('flickr.photosets.getList', { per_page: '500', page: String(page) });
      const sets = (data.photosets && data.photosets.photoset) || [];
      for (const s of sets) out.push({ id: s.id, title: (s.title && s.title._content) || '', count: Number(s.photos || 0) + Number(s.videos || 0) });
      if (page >= Number(data.photosets.pages || 1)) break;
    }
    return out;
  }
}

function friendly(text) {
  const t = String(text || '');
  if (/consumer_key_unknown|Invalid API Key/i.test(t)) return 'Flickr says the API key is not valid. Check the key and secret.';
  if (/signature_invalid/i.test(t)) return 'Flickr says the secret does not match the key.';
  if (/token_rejected|verifier/i.test(t)) return 'That code did not work. Start again and copy the new code.';
  return t.length < 200 ? t : '';
}

// Uploads the JPEGs of each event to an album named like its folder, oldest first.
// Albums are capped at 999 photos; extra photos go to "<name> 2", "<name> 3", ...
class FlickrUpload {
  constructor({ client, privacy, ledger, onProgress }) {
    this.client = client;
    this.privacy = privacy || 'private';
    this.ledger = ledger; // { has(file), get(file), set(file, photoId), save() }
    this.onProgress = onProgress || (() => {});
    this.cancelled = false;
  }

  cancel() { this.cancelled = true; }

  async withRetry(fn) {
    const waits = [2000, 6000, 15000];
    for (let i = 0; ; i++) {
      try { return await fn(); } catch (e) {
        if (i >= waits.length || this.cancelled) throw e;
        await new Promise((r) => setTimeout(r, waits[i]));
      }
    }
  }

  // events: [{ album, files: [paths in shot order] }]
  async run(events) {
    const flags = {
      isPublic: this.privacy === 'public',
      isFriend: this.privacy === 'friends' || this.privacy === 'friendsfamily',
      isFamily: this.privacy === 'family' || this.privacy === 'friendsfamily'
    };
    const total = events.reduce((n, e) => n + e.files.length, 0);
    let done = 0, failed = 0;
    const albums = await this.withRetry(() => this.client.albums());
    const albumNames = [];
    const albumIds = {};
    for (const ev of events) {
      if (this.cancelled) break;
      let n = 1;
      let title = ev.album;
      let current = albums.find((a) => a.title === title);
      while (current && current.count >= ALBUM_LIMIT) {
        n++;
        title = `${ev.album} ${n}`;
        current = albums.find((a) => a.title === title);
      }
      albumNames.push(title);
      const noteAlbum = () => { if (current && current.id) albumIds[current.title] = current.id; };
      noteAlbum();
      for (const file of ev.files) {
        if (this.cancelled) break;
        this.onProgress({ done, total, album: title, file: path.basename(file), failed });
        try {
          let id = this.ledger.get(file);
          if (!id) {
            id = await this.withRetry(() => this.client.upload(file, flags, { tags: ev.tags || '' }));
            this.ledger.set(file, id);
          } else if (this.ledger.inAlbum(file)) {
            done++;
            continue;
          }
          if (!current) {
            const params = { title, primary_photo_id: id };
            if (ev.description) params.description = ev.description;
            const data = await this.withRetry(() => this.client.call('flickr.photosets.create', params, 'POST'));
            current = { id: data.photoset.id, title, count: 1 };
            albums.push(current);
          } else {
            await this.withRetry(() => this.client.call('flickr.photosets.addPhoto', { photoset_id: current.id, photo_id: id }, 'POST').catch((e) => {
              if (/already in set/i.test(e.message)) return null;
              throw e;
            }));
            current.count++;
          }
          noteAlbum();
          this.ledger.markAlbum(file);
          if (done % 10 === 0) this.ledger.save();
          if (current.count >= ALBUM_LIMIT) {
            n++;
            title = `${ev.album} ${n}`;
            current = albums.find((a) => a.title === title) || null;
            albumNames.push(title);
          }
        } catch (e) {
          failed++;
          this.lastError = e.message;
        }
        done++;
      }
    }
    this.ledger.save();
    this.onProgress({ done, total, album: '', file: '', failed, finished: true, cancelled: this.cancelled });
    const names = [...new Set(albumNames)];
    return { done, total, failed, cancelled: this.cancelled, albums: names, albumLinks: names.filter((t) => albumIds[t]).map((t) => ({ title: t, id: albumIds[t] })), lastError: this.lastError || '' };
  }
}

module.exports = { Flickr, FlickrUpload, signature, enc, parseQuery, ALBUM_LIMIT };

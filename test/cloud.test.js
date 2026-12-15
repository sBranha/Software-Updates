const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const Cloud = require('../src/cloud');

test('SmugMug album web names start with a capital letter and use dashes', () => {
  assert.strictEqual(Cloud.urlName('Basketball 12-11-26'), 'Basketball-12-11-26');
  assert.strictEqual(Cloud.urlName('2026 Sunday Service'), 'A-2026-Sunday-Service');
  assert.strictEqual(Cloud.urlName('café night!'), 'Cafe-night');
});

test('Dropbox header JSON stays plain ASCII', () => {
  const s = Cloud.asciiJson({ path: '/CapturePace/Café 12-11-26/a.jpg' });
  assert.ok(/^[\x00-\x7f]*$/.test(s));
  assert.strictEqual(JSON.parse(s).path, '/CapturePace/Café 12-11-26/a.jpg');
});

test('sign-in link carries PKCE and the local reply address', () => {
  const { challenge } = Cloud.pkce();
  const u = new URL(Cloud.authUrl('dropbox', 'abc', challenge, 'st'));
  assert.strictEqual(u.searchParams.get('code_challenge_method'), 'S256');
  assert.strictEqual(u.searchParams.get('redirect_uri'), 'http://localhost:53682/');
  assert.strictEqual(u.searchParams.get('token_access_type'), 'offline');
});

test('upload job keeps the event folder layout and skips files already sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'));
  const ev = path.join(dir, 'Basketball 12-11-26');
  fs.mkdirSync(path.join(ev, 'RAW'), { recursive: true });
  fs.mkdirSync(path.join(ev, 'JPEG'));
  const a = path.join(ev, 'RAW', 'a.NEF'), b = path.join(ev, 'JPEG', 'a.JPG');
  fs.writeFileSync(a, 'x'); fs.writeFileSync(b, 'y');
  const sent = [];
  const client = { put: async (f, parts) => { sent.push(parts.join('/')); return 'uploaded'; }, where: (f) => f };
  const seen = new Set([`dropbox|${b.toLowerCase()}`]);
  const ledger = { has: (s, f) => seen.has(`${s}|${f.toLowerCase()}`), add: (s, f) => seen.add(`${s}|${f.toLowerCase()}`), save: () => {} };
  const job = new Cloud.CloudUpload({ svc: 'dropbox', client, ledger });
  const r = await job.run([{ folder: 'Basketball 12-11-26', base: ev, files: [a, b] }]);
  assert.deepStrictEqual(sent, ['Basketball 12-11-26/RAW/a.NEF']);
  assert.strictEqual(r.failed, 0);
  assert.strictEqual(r.done, 2);
});

test('SmugMug uploads go flat into the album', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'));
  const f = path.join(dir, 'JPEG', 'b.JPG');
  fs.mkdirSync(path.dirname(f)); fs.writeFileSync(f, 'y');
  const sent = [];
  const job = new Cloud.CloudUpload({ svc: 'smugmug', client: { put: async (x, parts) => { sent.push(parts); return 'uploaded'; }, where: (x) => x }, ledger: { has: () => false, add: () => {}, save: () => {} } });
  await job.run([{ folder: 'Game', base: dir, files: [f] }]);
  assert.deepStrictEqual(sent, [['Game', 'b.JPG']]);
});

test('browser sign-in reply is caught on localhost and traded for tokens', async () => {
  const realFetch = global.fetch;
  let tokenBody = '';
  global.fetch = async (url, opts) => {
    if (String(url).includes('oauth2/token')) { tokenBody = opts.body; return new Response(JSON.stringify({ access_token: 'A', refresh_token: 'R', expires_in: 3600 }), { status: 200 }); }
    return realFetch(url, opts);
  };
  try {
    const t = await Cloud.signIn2('dropbox', { clientId: 'cid' }, (url) => {
      const state = new URL(url).searchParams.get('state');
      http.get(`http://127.0.0.1:53682/?code=C0DE&state=${state}`, (res) => res.resume());
    });
    assert.strictEqual(t.access, 'A');
    assert.strictEqual(t.refresh, 'R');
    const p = new URLSearchParams(tokenBody);
    assert.strictEqual(p.get('code'), 'C0DE');
    assert.ok(p.get('code_verifier'));
  } finally { global.fetch = realFetch; }
});

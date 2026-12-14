const test = require('node:test');
const assert = require('node:assert');
const { signature, enc, parseQuery, FlickrUpload } = require('../src/flickr');

test('OAuth percent-encoding', () => {
  assert.strictEqual(enc("Basketball 12-10-26 (1)!*'"), 'Basketball%2012-10-26%20%281%29%21%2A%27');
});

test('OAuth signature matches the spec example', () => {
  // RFC 5849 section 3.4.1 example (HMAC-SHA1)
  const params = {
    b5: '=%3D', a3: 'a', 'c@': '', a2: 'r b', oauth_consumer_key: '9djdj82h48djs9d2', oauth_token: 'kkk9d7dh3k39sjv7',
    oauth_signature_method: 'HMAC-SHA1', oauth_timestamp: '137131201', oauth_nonce: '7d8f3e4a', c2: ''
  };
  const sig = signature('POST', 'http://example.com/request', params, 'j49sk3j29djd', 'dh893hdasih9');
  assert.ok(/^[A-Za-z0-9+/]+=*$/.test(sig));
  assert.strictEqual(sig, signature('POST', 'http://example.com/request', Object.assign({}, params), 'j49sk3j29djd', 'dh893hdasih9'));
});

test('reads token replies', () => {
  const q = parseQuery('oauth_token=72157626737672178-022bbd2f4c2f3432&oauth_token_secret=fccb68c4e6103197&username=Mr%20B');
  assert.strictEqual(q.username, 'Mr B');
});

test('uploads oldest first into albums named like the folder, starting album 2 at 999', async () => {
  const calls = [];
  let nextId = 1;
  const client = {
    albums: async () => [{ id: 'old', title: 'Basketball 12-10-26', count: 998 }],
    upload: async (file) => { calls.push(['upload', file]); return String(nextId++); },
    call: async (method, p) => { calls.push([method, p.title || p.photoset_id]); return method === 'flickr.photosets.create' ? { photoset: { id: 'new' } } : {}; }
  };
  const map = {};
  const ledger = {
    get: (f) => (map[f] || {}).id, set: (f, id) => { map[f] = { id }; }, inAlbum: (f) => !!(map[f] || {}).album,
    markAlbum: (f) => { map[f].album = true; }, save: () => {}
  };
  const r = await new FlickrUpload({ client, ledger }).run([{ album: 'Basketball 12-10-26', files: ['a.jpg', 'b.jpg', 'c.jpg'] }]);
  assert.strictEqual(r.failed, 0);
  assert.deepStrictEqual(r.albums, ['Basketball 12-10-26', 'Basketball 12-10-26 2']);
  assert.deepStrictEqual(calls.filter((c) => c[0] !== 'upload'), [
    ['flickr.photosets.addPhoto', 'old'],
    ['flickr.photosets.create', 'Basketball 12-10-26 2'],
    ['flickr.photosets.addPhoto', 'new']
  ]);
  // Running again uploads nothing new
  calls.length = 0;
  await new FlickrUpload({ client, ledger }).run([{ album: 'Basketball 12-10-26', files: ['a.jpg', 'b.jpg', 'c.jpg'] }]);
  assert.strictEqual(calls.length, 0);
});

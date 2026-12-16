const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ratingFromBuffer } = require('../src/lib/exif');
const { highestNumber } = require('../src/lib/folders');
const { FlickrUpload } = require('../src/flickr');

test('reads in-camera star ratings from XMP', () => {
  assert.strictEqual(ratingFromBuffer(Buffer.from('<x:xmpmeta> xmp:Rating="3" </x:xmpmeta>')), 3);
  assert.strictEqual(ratingFromBuffer(Buffer.from('<xmp:Rating>5</xmp:Rating>')), 5);
  assert.strictEqual(ratingFromBuffer(Buffer.from('xmp:Rating="-1"')), 0);
  assert.strictEqual(ratingFromBuffer(Buffer.from('no rating here')), 0);
});

test('renamed photos continue after the highest number already in the folder', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-'));
  fs.mkdirSync(path.join(d, 'RAW'));
  fs.writeFileSync(path.join(d, 'RAW', 'Basketball_12-11-26_0012.NEF'), '');
  fs.writeFileSync(path.join(d, 'Basketball_12-11-26_0003.JPG'), '');
  assert.strictEqual(highestNumber(d, 'Basketball_12-11-26'), 12);
  assert.strictEqual(highestNumber(d, 'Football_12-11-26'), 0);
});

test('Flickr uploads carry tags and the album gets its description and link id', async () => {
  const calls = [];
  const client = {
    albums: async () => [],
    upload: async (f, flags, extra) => { calls.push(['upload', extra.tags]); return 'p' + calls.length; },
    call: async (method, params) => { calls.push([method, params.description || '']); return method === 'flickr.photosets.create' ? { photoset: { id: 'S1' } } : {}; }
  };
  const ledger = { get: () => null, set: () => {}, inAlbum: () => false, markAlbum: () => {}, save: () => {} };
  const job = new FlickrUpload({ client, ledger });
  const r = await job.run([{ album: 'Basketball 12-11-26', files: ['/a.jpg', '/b.jpg'], tags: 'Basketball 2026', description: 'Photos by Mr B' }]);
  assert.deepStrictEqual(calls[0], ['upload', 'Basketball 2026']);
  assert.deepStrictEqual(calls[1], ['flickr.photosets.create', 'Photos by Mr B']);
  assert.deepStrictEqual(r.albumLinks, [{ title: 'Basketball 12-11-26', id: 'S1' }]);
});

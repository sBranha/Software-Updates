const test = require('node:test');
const assert = require('node:assert');
const N = require('../src/lib/naming');

test('default date matches Flickr album style', () => {
  assert.strictEqual(N.formatDate(new Date(2026, 11, 4), 'M-d-yy'), '12-4-26');
  assert.strictEqual(N.formatDate(new Date(2026, 11, 11), 'M-d-yy'), '12-11-26');
});

test('other date styles', () => {
  const d = new Date(2026, 11, 4);
  assert.strictEqual(N.formatDate(d, 'MM-dd-yy'), '12-04-26');
  assert.strictEqual(N.formatDate(d, 'yyyy-MM-dd'), '2026-12-04');
  assert.strictEqual(N.formatDate(d, 'dd-MM-yy'), '04-12-26');
  assert.strictEqual(N.formatDate(d, 'Game yyyy.MM.dd'), 'Game 2026.12.04');
});

test('folder names are safe for Windows', () => {
  assert.strictEqual(N.folderName('Basketball', new Date(2026, 11, 11), 'M-d-yy'), 'Basketball 12-11-26');
  assert.strictEqual(N.folderName('Home/Away: Game?', new Date(2026, 0, 2), 'M/d/yy'), 'Home-Away- Game- 1-2-26');
  assert.strictEqual(N.sanitize('Trailing dots...'), 'Trailing dots');
});

test('RAW and JPEG subfolders', () => {
  assert.strictEqual(N.subfolderFor('DSC_0001.NEF', true), 'RAW');
  assert.strictEqual(N.subfolderFor('DSC_0001.JPG', true), 'JPEG');
  assert.strictEqual(N.subfolderFor('DSC_0001.MOV', true), 'Video');
  assert.strictEqual(N.subfolderFor('DSC_0001.NEF', false), '');
});

test('file type filter', () => {
  assert.ok(N.wanted('a.NEF', 'raw'));
  assert.ok(!N.wanted('a.JPG', 'raw'));
  assert.ok(N.wanted('a.JPG', 'jpeg'));
  assert.ok(!N.wanted('a.NEF', 'jpeg'));
  assert.ok(N.wanted('a.MOV', 'jpeg'));
  assert.ok(!N.wanted('a.XMP', 'both'));
});

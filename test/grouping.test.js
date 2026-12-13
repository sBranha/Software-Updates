const test = require('node:test');
const assert = require('node:assert');
const G = require('../src/lib/grouping');

const at = (h, m) => new Date(2026, 11, 10, h, m).toISOString();
const files = [
  { path: '\\Card 1\\DCIM\\100NCZ_8\\DSC_0001.NEF', name: 'DSC_0001.NEF', size: 10, date: at(18, 31) },
  { path: '\\Card 1\\DCIM\\100NCZ_8\\DSC_0001.JPG', name: 'DSC_0001.JPG', size: 5, date: at(18, 31) },
  { path: '\\Card 1\\DCIM\\100NCZ_8\\DSC_0002.NEF', name: 'DSC_0002.NEF', size: 10, date: at(18, 45) },
  { path: '\\Card 1\\DCIM\\100NCZ_8\\DSC_0003.NEF', name: 'DSC_0003.NEF', size: 10, date: at(21, 5) },
  { path: '\\Card 1\\DCIM\\100NCZ_8\\DSC_0004.NEF', name: 'DSC_0004.NEF', size: 10, date: new Date(2026, 11, 11, 19, 0).toISOString() }
];

test('RAW + JPEG pair counts as one photo', () => {
  const shots = G.shotsFromFiles(files);
  assert.strictEqual(shots.length, 4);
  assert.strictEqual(shots[0].files.length, 2);
});

test('splits at long breaks', () => {
  const shots = G.shotsFromFiles(files);
  assert.deepStrictEqual(G.eventStarts(shots, 3, []), [0, 3]);
  assert.deepStrictEqual(G.eventStarts(shots, 1, []), [0, 2, 3]);
  assert.deepStrictEqual(G.eventStarts(shots, 0, []), [0]);
});

test('manual split (basketball then volleyball)', () => {
  const shots = G.shotsFromFiles(files);
  const evs = G.events(shots, 0, [shots[2].key]);
  assert.strictEqual(evs.length, 2);
  assert.strictEqual(evs[0].count, 2);
  assert.strictEqual(evs[1].count, 2);
});

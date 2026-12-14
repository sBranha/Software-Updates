const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { folderJpegs } = require('../src/lib/folders');

test('finds JPEGs in the event folder and its JPEG subfolder, oldest first, skipping RAW', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-f-'));
  fs.mkdirSync(path.join(dir, 'JPEG')); fs.mkdirSync(path.join(dir, 'RAW'));
  const mk = (rel, minutes) => { const p = path.join(dir, rel); fs.writeFileSync(p, 'x'); const t = new Date(2026, 11, 10, 18, minutes); fs.utimesSync(p, t, t); return p; };
  const b = mk('JPEG/DSC_0002.JPG', 20);
  const a = mk('JPEG/DSC_0001.JPG', 10);
  mk('RAW/DSC_0001.NEF', 10);
  mk('RAW/stray.jpg', 5);
  const c = mk('loose.jpeg', 30);
  assert.deepStrictEqual(folderJpegs(dir), [a, b, c]);
});

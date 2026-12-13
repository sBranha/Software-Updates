const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Importer } = require('../src/importer');
const { dateFromBuffer } = require('../src/lib/exif');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'pi-')); }

test('copies from a card, checks sizes, skips repeats and makes a backup', async () => {
  const card = tmp(), dest = tmp(), backup = tmp();
  const src = path.join(card, 'DSC_0001.NEF');
  fs.writeFileSync(src, Buffer.alloc(1234, 7));
  const item = { src, dest: path.join(dest, 'Basketball 12-10-26', 'RAW', 'DSC_0001.NEF'), size: 1234, date: new Date(2026, 11, 10, 18, 31).toISOString(), key: 'k1', eventIndex: 0 };

  const imp = new Importer({ source: { kind: 'drive' }, mainFolder: dest, backupFolder: backup });
  const r1 = await imp.run([item]);
  assert.strictEqual(r1.copied, 1);
  assert.strictEqual(fs.statSync(item.dest).size, 1234);
  assert.ok(fs.existsSync(path.join(backup, 'Basketball 12-10-26', 'RAW', 'DSC_0001.NEF')));
  assert.strictEqual(fs.statSync(item.dest).mtime.getDate(), 10);

  const r2 = await new Importer({ source: { kind: 'drive' }, mainFolder: dest }).run([item]);
  assert.strictEqual(r2.copied, 0);
  assert.strictEqual(r2.skipped, 1);

  // Same name, different photo: keeps both
  const other = Object.assign({}, item, { size: 99 });
  fs.writeFileSync(src, Buffer.alloc(99, 1));
  const r3 = await new Importer({ source: { kind: 'drive' }, mainFolder: dest }).run([other]);
  assert.strictEqual(r3.copied, 1);
  assert.ok(fs.existsSync(path.join(dest, 'Basketball 12-10-26', 'RAW', 'DSC_0001 (2).NEF')));
});

test('reads the date taken from a JPEG', () => {
  // Minimal JPEG with an Exif block holding DateTimeOriginal
  const tiff = Buffer.alloc(80);
  tiff.write('II', 0, 'latin1'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8); // IFD0: 1 entry
  tiff.writeUInt16LE(0x8769, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(26, 18);
  tiff.writeUInt32LE(0, 22);
  tiff.writeUInt16LE(1, 26); // Exif IFD: 1 entry
  tiff.writeUInt16LE(0x9003, 28); tiff.writeUInt16LE(2, 30); tiff.writeUInt32LE(20, 32); tiff.writeUInt32LE(44, 36);
  tiff.write('2026:12:10 18:31:05\u0000', 44, 'latin1');
  const app1 = Buffer.concat([Buffer.from('Exif\u0000\u0000', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff]);
  const d = dateFromBuffer(Buffer.concat([head, app1]));
  assert.ok(d);
  assert.strictEqual(d.getFullYear(), 2026);
  assert.strictEqual(d.getHours(), 18);
  assert.strictEqual(d.getMinutes(), 31);
});

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/lib/store');

test('reads the old imported list and records where new imports go', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-store-'));
  fs.writeFileSync(path.join(dir, 'imported.json'), JSON.stringify(['dsc_0001.jpg|10|1']));
  const s = new Store(dir, dir);
  assert.strictEqual(s.savedPath('dsc_0001.jpg|10|1'), '');
  assert.strictEqual(s.savedPath('nope'), undefined);
  s.markImported([{ key: 'dsc_0002.jpg|20|2', dest: 'C:\\Photos\\a.jpg' }]);
  const again = new Store(dir, dir);
  assert.strictEqual(again.savedPath('dsc_0002.jpg|20|2'), 'C:\\Photos\\a.jpg');
  again.forget(['dsc_0002.jpg|20|2']);
  assert.strictEqual(new Store(dir, dir).savedPath('dsc_0002.jpg|20|2'), undefined);
});

test('clears history without touching the imported list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-store-'));
  const s = new Store(dir, dir);
  s.addHistory({ id: 'a' }); s.addHistory({ id: 'b' });
  s.markImported([{ key: 'k', dest: 'x' }]);
  s.clearHistory('a');
  assert.deepStrictEqual(s.history.map((h) => h.id), ['b']);
  s.clearHistory();
  assert.strictEqual(new Store(dir, dir).history.length, 0);
  assert.strictEqual(new Store(dir, dir).savedPath('k'), 'x');
});

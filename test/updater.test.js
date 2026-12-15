const test = require('node:test');
const assert = require('node:assert');
const { newer, versionFromYml, Updater } = require('../src/updater');

test('compares versions', () => {
  assert.ok(newer('0.6.1', '0.6.0'));
  assert.ok(newer('1.0.0', '0.9.9'));
  assert.ok(!newer('0.6.0', '0.6.0'));
  assert.ok(!newer('0.5.9', '0.6.0'));
});

test('reads the version from latest.yml', () => {
  assert.strictEqual(versionFromYml("version: 0.6.1\nfiles:\n  - url: x.exe\n"), '0.6.1');
  assert.strictEqual(versionFromYml("version: '0.7.0'\n"), '0.7.0');
});

test('Mac check reports a newer version', async () => {
  const real = global.fetch;
  global.fetch = async () => new Response('version: 0.9.0\n', { status: 200 });
  try {
    const u = new Updater({ current: '0.6.0', platform: 'darwin' });
    const seen = [];
    u.on('available', (v) => seen.push(v));
    const st = await u.check();
    assert.strictEqual(st.state, 'available');
    assert.deepStrictEqual(seen, ['0.9.0']);
  } finally { global.fetch = real; }
});

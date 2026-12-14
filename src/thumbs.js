// Builds small preview pictures for the photo strip, in the background.
// Camera over USB: asks the camera for its stored preview (fast, no full download).
// Memory card: reads the preview JPEG stored inside each photo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const Naming = require('./lib/naming');
const { thumbnail } = require('./lib/exif');

function pickFile(shot) {
  const order = ['jpeg', 'heif', 'raw', 'video'];
  return [...shot.files].sort((a, b) => order.indexOf(Naming.kindOf(a.name)) - order.indexOf(Naming.kindOf(b.name)))[0];
}

class ThumbJob {
  constructor({ source, helper, shots, cacheDir, onBatch }) {
    this.source = source;
    this.helper = helper;
    this.shots = shots;
    this.cacheDir = cacheDir;
    this.onBatch = onBatch;
    this.pending = {};
    this.timer = null;
    this.cancelled = false;
    this.child = null;
  }

  cachePath(file) {
    return path.join(this.cacheDir, crypto.createHash('sha1').update(file.key || file.path).digest('hex') + '.jpg');
  }

  found(shotKey, file) {
    this.pending[shotKey] = pathToFileURL(file).href;
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    this.timer = null;
    const batch = this.pending;
    this.pending = {};
    if (Object.keys(batch).length && !this.cancelled) this.onBatch(batch);
  }

  cancel() {
    this.cancelled = true;
    if (this.child) { try { this.child.kill(); } catch (e) { /* gone */ } }
  }

  async run() {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    const missing = [];
    for (const shot of this.shots) {
      const f = pickFile(shot);
      if (!f || Naming.kindOf(f.name) === 'video') continue;
      const dest = this.cachePath(f);
      if (fs.existsSync(dest)) this.found(shot.key, dest);
      else missing.push({ shot, file: f, dest });
    }
    this.flush();
    if (!missing.length || this.cancelled) return;

    if (this.source.kind === 'drive') {
      for (let i = 0; i < missing.length && !this.cancelled; i++) {
        const m = missing[i];
        const jpg = thumbnail(m.file.path);
        if (jpg) {
          try { fs.writeFileSync(m.dest, jpg); this.found(m.shot.key, m.dest); } catch (e) { /* skip */ }
        }
        if (i % 25 === 0) await new Promise((r) => setImmediate(r));
      }
      this.flush();
      return;
    }

    if (!this.helper || !this.helper.available) return;
    const planFile = path.join(os.tmpdir(), `photo-import-thumbs-${Date.now()}.json`);
    fs.writeFileSync(planFile, JSON.stringify(missing.map((m) => ({ src: m.file.path, dest: m.dest }))), 'utf8');
    await new Promise((resolve) => {
      const child = spawn(this.helper.exe, ['thumbs', this.source.deviceId, planFile], { windowsHide: true });
      this.child = child;
      readline.createInterface({ input: child.stdout }).on('line', (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch (e) { return; }
        if (msg.type === 'thumb' && missing[msg.index]) this.found(missing[msg.index].shot.key, missing[msg.index].dest);
      });
      child.on('exit', resolve);
      child.on('error', resolve);
    });
    this.child = null;
    this.flush();
    try { fs.unlinkSync(planFile); } catch (e) { /* gone */ }
  }
}

module.exports = { ThumbJob, pickFile };

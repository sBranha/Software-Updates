const fs = require('fs');
const path = require('path');
const Naming = require('./naming');
const { captureDate } = require('./exif');

// JPEGs in a folder (and its JPEG subfolder), oldest first by date taken.
// With all = true, RAW files are included too (for cloud drive copies).
function folderJpegs(dir, all) {
  const out = [];
  const walk = (d, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 2 && (all || !/^raw$/i.test(e.name))) walk(p, depth + 1);
      else if (e.isFile() && (Naming.kindOf(e.name) === 'jpeg' || (all && Naming.kindOf(e.name) === 'raw'))) out.push(p);
    }
  };
  walk(dir, 0);
  const dated = out.map((p) => {
    let t = 0;
    try { t = (captureDate(p) || fs.statSync(p).mtime).getTime(); } catch (e) { /* keep 0 */ }
    return { p, t };
  });
  dated.sort((a, b) => a.t - b.t || (a.p < b.p ? -1 : 1));
  return dated.map((d) => d.p);
}

const folderPhotos = (dir) => folderJpegs(dir, true);

module.exports = { folderJpegs, folderPhotos };

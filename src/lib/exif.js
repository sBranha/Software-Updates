// Reads the "date taken" (EXIF DateTimeOriginal) from JPEG and TIFF-based RAW files (NEF, DNG, ...).
// Only the start of the file is read, so it stays fast on big RAW files.
const fs = require('fs');

const HEAD_BYTES = 256 * 1024;

function readHead(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

function tiffStart(buf) {
  if (buf.length < 4) return -1;
  // TIFF / NEF / DNG
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[3] === 0x2a)) return 0;
  // JPEG: look for the APP1 "Exif" block
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 4 < buf.length && buf[i] === 0xff) {
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker === 0xe1 && buf.toString('latin1', i + 4, i + 10) === 'Exif\u0000\u0000') return i + 10;
      if (marker === 0xda) break;
      i += 2 + len;
    }
  }
  return -1;
}

function parseDate(text) {
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text || '');
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return Number.isNaN(d.getTime()) || d.getFullYear() < 1990 ? null : d;
}

function dateFromBuffer(buf) {
  const t = tiffStart(buf);
  if (t < 0 || t + 8 > buf.length) return null;
  const le = buf[t] === 0x49;
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const ascii = (entry) => {
    const count = u32(entry + 4);
    const off = count <= 4 ? entry + 8 : t + u32(entry + 8);
    if (off + count > buf.length) return null;
    return buf.toString('latin1', off, off + count).replace(/\u0000+$/, '');
  };
  const readIfd = (off, want) => {
    if (off + 2 > buf.length) return {};
    const n = u16(off);
    const out = {};
    for (let i = 0; i < n; i++) {
      const e = off + 2 + i * 12;
      if (e + 12 > buf.length) break;
      const tag = u16(e);
      if (want.includes(tag)) out[tag] = e;
    }
    return out;
  };
  try {
    const ifd0 = readIfd(t + u32(t + 4), [0x8769, 0x0132]);
    if (ifd0[0x8769]) {
      const exif = readIfd(t + u32(ifd0[0x8769] + 8), [0x9003, 0x9004]);
      const tag = exif[0x9003] || exif[0x9004];
      if (tag) {
        const d = parseDate(ascii(tag));
        if (d) return d;
      }
    }
    if (ifd0[0x0132]) return parseDate(ascii(ifd0[0x0132]));
  } catch (e) {
    return null;
  }
  return null;
}

// The small preview JPEG that cameras store inside each JPEG (EXIF IFD1).
function thumbnailFromBuffer(buf) {
  const t = tiffStart(buf);
  if (t < 0 || t + 8 > buf.length) return null;
  const le = buf[t] === 0x49;
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  try {
    const ifd0 = t + u32(t + 4);
    const n0 = u16(ifd0);
    const next = u32(ifd0 + 2 + n0 * 12);
    if (!next) return null;
    const ifd1 = t + next;
    if (ifd1 + 2 > buf.length) return null;
    const n1 = u16(ifd1);
    let off = 0, len = 0;
    for (let i = 0; i < n1; i++) {
      const e = ifd1 + 2 + i * 12;
      if (e + 12 > buf.length) break;
      const tag = u16(e);
      if (tag === 0x0201) off = u32(e + 8);
      if (tag === 0x0202) len = u32(e + 8);
    }
    if (!off || !len || t + off + len > buf.length) return null;
    const jpg = buf.subarray(t + off, t + off + len);
    return jpg[0] === 0xff && jpg[1] === 0xd8 ? Buffer.from(jpg) : null;
  } catch (e) {
    return null;
  }
}

function thumbnail(file) {
  try {
    return thumbnailFromBuffer(readHead(file));
  } catch (e) {
    return null;
  }
}

// In-camera star rating, from the XMP block cameras like the Z8 write (xmp:Rating).
// Returns 0 when there is none; -1 (rejected) counts as not rated.
function ratingFromBuffer(buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf || '');
  const m = /xmp:Rating\s*(?:=\s*["']|>)\s*(-?\d)/.exec(text);
  const r = m ? Number(m[1]) : 0;
  return r > 0 ? r : 0;
}

// Date taken and rating, reading the start of the file once.
function captureInfo(file) {
  try {
    const buf = readHead(file);
    return { date: dateFromBuffer(buf), rating: ratingFromBuffer(buf) };
  } catch (e) {
    return { date: null, rating: 0 };
  }
}

function captureDate(file) {
  try {
    return dateFromBuffer(readHead(file));
  } catch (e) {
    return null;
  }
}

module.exports = { captureInfo, ratingFromBuffer, captureDate, dateFromBuffer, parseDate, thumbnail, thumbnailFromBuffer };

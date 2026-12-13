// Folder and file naming. Shared by the app and its screens.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Naming = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const DATE_PRESETS = [
    { id: 'M-d-yy', label: '12-4-26' },
    { id: 'MM-dd-yy', label: '12-04-26' },
    { id: 'MM-dd-yyyy', label: '12-04-2026' },
    { id: 'yyyy-MM-dd', label: '2026-12-04' },
    { id: 'yyyy_MM_dd', label: '2026_12_04' },
    { id: 'dd-MM-yy', label: '04-12-26' }
  ];

  const RAW_EXT = ['nef', 'nrw', 'cr2', 'cr3', 'arw', 'raf', 'orf', 'rw2', 'dng', 'pef', 'srw', 'raw'];
  const JPEG_EXT = ['jpg', 'jpeg'];
  const HEIF_EXT = ['hif', 'heif', 'heic'];
  const VIDEO_EXT = ['mov', 'mp4', 'm4v', 'avi', 'mts', 'nev'];

  function pad(n) { return String(n).padStart(2, '0'); }

  // Pattern tokens: yyyy yy MM M dd d. Anything else is kept as typed.
  function formatDate(date, pattern) {
    const d = date instanceof Date ? date : new Date(date);
    const y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate();
    const p = pattern && String(pattern).trim() ? String(pattern) : 'M-d-yy';
    return p.replace(/yyyy|yy|MM|M|dd|d/g, (t) => ({
      yyyy: String(y), yy: String(y).slice(2), MM: pad(m), M: String(m), dd: pad(day), d: String(day)
    })[t]);
  }

  // Windows won't allow these characters in folder names.
  function sanitize(name) {
    const clean = String(name || '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '');
    return clean || 'Photos';
  }

  function folderName(category, date, pattern) {
    return sanitize(`${String(category || 'Photos').trim()} ${formatDate(date, pattern)}`);
  }

  function ext(name) {
    const m = /\.([^.\\/]+)$/.exec(String(name));
    return m ? m[1].toLowerCase() : '';
  }

  function kindOf(name) {
    const e = ext(name);
    if (RAW_EXT.includes(e)) return 'raw';
    if (JPEG_EXT.includes(e)) return 'jpeg';
    if (HEIF_EXT.includes(e)) return 'heif';
    if (VIDEO_EXT.includes(e)) return 'video';
    return 'other';
  }

  // Which subfolder a file goes in inside its event folder.
  function subfolderFor(name, rawSplit) {
    const k = kindOf(name);
    if (!rawSplit) return '';
    if (k === 'raw') return 'RAW';
    if (k === 'jpeg' || k === 'heif') return 'JPEG';
    if (k === 'video') return 'Video';
    return '';
  }

  // fileTypes: 'both' | 'raw' | 'jpeg'. Video always comes along.
  function wanted(name, fileTypes) {
    const k = kindOf(name);
    if (k === 'other') return false;
    if (k === 'video') return true;
    if (fileTypes === 'raw') return k === 'raw';
    if (fileTypes === 'jpeg') return k === 'jpeg' || k === 'heif';
    return true;
  }

  return { DATE_PRESETS, formatDate, sanitize, folderName, kindOf, subfolderFor, wanted, ext };
});

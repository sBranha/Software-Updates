// Turns a card's files into "shots" (a RAW + JPEG pair counts as one photo)
// and splits the shots into events by time gaps and manual splits.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Grouping = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function stemKey(path) {
    const norm = String(path).replace(/\\/g, '/');
    const dir = norm.slice(0, norm.lastIndexOf('/') + 1).toLowerCase();
    const base = norm.slice(norm.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '').toLowerCase();
    return dir + base;
  }

  // files: [{path, name, size, date (ISO or ms), key, imported?}]
  function shotsFromFiles(files) {
    const map = new Map();
    for (const f of files) {
      const k = stemKey(f.path);
      let s = map.get(k);
      if (!s) { s = { key: k, files: [], time: null, imported: true }; map.set(k, s); }
      s.files.push(f);
      const t = f.date ? new Date(f.date).getTime() : NaN;
      if (!Number.isNaN(t) && (s.time === null || t < s.time)) s.time = t;
      if (!f.imported) s.imported = false;
    }
    const shots = [...map.values()];
    for (const s of shots) if (s.time === null) s.time = 0;
    shots.sort((a, b) => a.time - b.time || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return shots;
  }

  // Returns the index of the first shot of each event.
  // shots: sorted list; gapHours: 0 turns automatic splitting off; manual: array of shot keys that start an event.
  function eventStarts(shots, gapHours, manual) {
    const starts = new Set();
    if (!shots.length) return [];
    starts.add(0);
    const gap = Number(gapHours) > 0 ? Number(gapHours) * 3600 * 1000 : 0;
    const manualSet = new Set(manual || []);
    for (let i = 1; i < shots.length; i++) {
      if (gap && shots[i].time - shots[i - 1].time >= gap) starts.add(i);
      if (manualSet.has(shots[i].key)) starts.add(i);
    }
    return [...starts].sort((a, b) => a - b);
  }

  function events(shots, gapHours, manual) {
    const starts = eventStarts(shots, gapHours, manual);
    return starts.map((start, i) => {
      const end = (i + 1 < starts.length ? starts[i + 1] : shots.length) - 1;
      return { start, end, count: end - start + 1, firstTime: shots[start].time, lastTime: shots[end].time, startKey: shots[start].key };
    });
  }

  return { stemKey, shotsFromFiles, eventStarts, events };
});

/* CapturePace: screens. */
(function () {
  const api = window.api;
  const $screen = document.getElementById('screen');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const S = {
    settings: {}, history: [], sources: [], datePresets: [], version: '', platform: '',
    screen: 'import', view: 'waiting', sourceId: null, scanCount: 0, scan: null,
    manual: [], selected: null, activeEvent: 0, eventCats: {}, adding: false, draft: '',
    battDismissed: false, progress: null, importEvents: [], result: null, error: '', thumbs: {}, devices: [], flickr: null, flickrCode: '', flickrKey: '', flickrSecret: '', flickrStep: '', flickrBusy: false,
    cloud: {}, cloudForm: {}, update: null
  };

  // ---------- helpers ----------
  const pattern = () => (S.settings.useCustomPattern ? S.settings.customPattern : S.settings.datePattern);
  const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (ms) => new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' });
  const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');
  const rgbOf = (label) => (label ? Icons.colorFor(label, S.settings.categories) : ['#8f8070', '143,128,112']);
  const source = () => S.sources.find((s) => s.id === S.sourceId) || (S.scan && S.scan.source);
  const camLabel = (s) => (s ? (s.nickname || s.name || s.model || 'Camera') : '');

  function events() {
    if (!S.scan) return [];
    const gap = S.settings.splitOn ? S.settings.gapHours : 0;
    const list = Grouping.events(S.scan.shots, gap, S.manual);
    return list.map((ev) => {
      const cat = S.eventCats[ev.startKey] || null;
      return Object.assign(ev, { category: cat, folder: cat ? Naming.folderName(cat, new Date(ev.firstTime || Date.now()), pattern()) : null });
    });
  }

  function toast(title, body, ok) {
    const t = document.getElementById('toast');
    t.innerHTML = `<div class="icon-box" style="width:36px;height:36px;border-radius:18px;background:${ok === false ? 'rgba(255,107,107,.18)' : 'rgba(61,220,132,.18)'}">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="${ok === false ? '#ff8f8f' : '#3ddc84'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="${ok === false ? 'M12 8v5M12 16h.01M12 3l10 18H2z' : 'M5 12.5l4.5 4.5L19 7.5'}"/></svg></div>
      <div class="grow"><div class="title">${esc(title)}</div><div class="sub">${esc(body || '')}</div></div>
      <button class="ghost" style="min-height:32px;padding:0 10px" data-act="close-toast" aria-label="Close">×</button>`;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, 8000);
  }

  let audioCtx = null;
  async function playSound(force) {
    if (!force && !S.settings.soundOn) return;
    try {
      const url = await api.soundUrl();
      if (url) { const a = new Audio(url); await a.play(); return; }
    } catch (e) { /* fall back to the chime */ }
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const now = audioCtx.currentTime;
      [523.25, 659.25, 783.99].forEach((hz, i) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = now + 0.02 + i * 0.13;
        o.type = 'sine'; o.frequency.value = hz;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.2, t + 0.025);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);
        o.connect(g); g.connect(audioCtx.destination); o.start(t); o.stop(t + 0.4);
      });
    } catch (e) { /* no audio */ }
  }

  // ---------- screens ----------
  function renderUpdateBar() {
    const bar = document.getElementById('update-bar');
    if (!bar) return;
    const u = S.update;
    const show = u && (u.state === 'ready' || u.state === 'available');
    bar.hidden = !show;
    if (!show) return;
    bar.innerHTML = u.state === 'ready'
      ? `<img src="logo.svg" width="20" height="20" alt=""><div class="grow"><b>CapturePace ${esc(u.latest)} is ready.</b> <span class="sub">${S.settings.autoUpdate === false ? 'It installs when you restart.' : 'It installs by itself next time CapturePace is closed or idle.'}</span></div><button class="btn primary" data-act="update-install">Restart now</button>`
      : `<img src="logo.svg" width="20" height="20" alt=""><div class="grow"><b>CapturePace ${esc(u.latest)} is out.</b> <span class="sub">Download it and drag it into Applications to update.</span></div><button class="btn primary" data-act="update-download">Download</button>`;
  }

  function updateSettings() {
    const u = S.update || { state: 'idle' };
    const mac = S.platform === 'darwin';
    const status = {
      idle: 'Checks for updates when CapturePace starts and every few hours.',
      checking: 'Checking for updates…',
      latest: `You have the newest version.`,
      available: `Version ${u.latest} is out.`,
      downloading: `Downloading version ${u.latest}… ${u.percent || 0}%`,
      ready: `Version ${u.latest} is downloaded and ready to install.`,
      error: `Couldn't check: ${u.message || 'unknown problem'}`
    }[u.state] || '';
    const on = S.settings.autoUpdate !== false;
    return `<div class="panel"><div class="setting"><img src="logo.svg" width="24" height="24" alt=""><div class="grow"><div class="title">Updates</div><div class="sub">CapturePace ${esc(S.version)} · ${esc(status)}</div></div>
      ${u.state === 'ready' ? '<button class="btn primary" data-act="update-install">Restart now</button>' : u.state === 'available' ? '<button class="btn primary" data-act="update-download">Download</button>' : `<button class="btn" data-act="update-check" ${u.state === 'checking' || u.state === 'downloading' ? 'disabled' : ''}>Check now</button>`}</div>
      ${mac ? '<div class="sub">On a Mac, CapturePace tells you when there\'s a new version and links you to the download.</div>'
        : `<div class="setting"><div class="grow"><div class="title" style="font-size:14px">Install updates automatically</div><div class="sub">New versions download in the background and install when CapturePace isn't busy importing or uploading.</div></div>
        <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="Install updates automatically" data-act="toggle" data-arg="autoUpdate" style="background:${on ? '#ff7a1a' : '#3d3127'}"><span></span></button></div>`}</div>`;
  }

  function render() {
    renderUpdateBar();
    document.querySelectorAll('nav .ghost').forEach((b) => b.classList.toggle('active', b.id === 'nav-' + S.screen));
    if (S.screen === 'settings') return renderSettings();
    if (S.screen === 'history') return renderHistory();
    if (S.view === 'loading') return renderLoading();
    if (S.view === 'pick') return renderPick();
    if (S.view === 'importing' || S.view === 'done') return renderImporting();
    return renderWaiting();
  }

  const CAMERA_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#ffa45c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';

  function renderWaiting() {
    const list = S.sources.map((s) => `
      <button class="panel" style="flex-direction:row;align-items:center;text-align:left;color:var(--text)" data-act="open-source" data-arg="${esc(s.id)}">
        <div class="icon-box">${CAMERA_SVG}</div>
        <div class="grow"><div class="title">${esc(camLabel(s))}</div><div class="sub">${esc(s.kind === 'camera' ? (s.model + (s.storages.length ? ' · ' + s.storages.join(', ') : '')) : 'Memory card')}</div></div>
        <span class="live"></span>
      </button>`).join('');
    $screen.innerHTML = `<div class="waiting">
      <div class="big-icon"><svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#ffa45c" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg></div>
      <h1>${S.sources.length ? 'Choose what to import' : 'Plug in your camera'}</h1>
      <div class="sub" style="max-width:460px">${S.sources.length ? 'Pick a camera or memory card.' : 'Connect your camera by USB and turn it on, or insert a memory card. CapturePace opens it automatically.'}</div>
      ${S.error ? `<div class="alert" style="max-width:460px">${esc(S.error)}</div>` : ''}
      <div class="source-list">${list}</div>
      ${!S.sources.length && S.devices.some((d) => !/^Ready/.test(d.status)) ? `<div class="panel" style="width:min(460px,100%);text-align:left">
        <div class="title">Your computer sees: ${esc(S.devices.filter((d) => !/^Ready/.test(d.status)).map((d) => d.name).join(', '))}</div>
        <div class="sub">${esc(S.devices.filter((d) => !/^Ready/.test(d.status)).map((d) => d.status).join('; '))}. If it's your camera, set its USB Connection to MTP or Mass Storage, then click Check again.</div>
        <div class="row"><button class="btn" data-act="recheck">Check again</button><button class="btn" data-act="goto-settings">Details</button></div></div>` : ''}
      ${S.flickr && !S.flickr.finished ? `<div style="width:min(460px,100%)">${flickrPanel()}</div>` : ''}
      ${cloudPanels(true) ? `<div style="width:min(460px,100%);display:flex;flex-direction:column;gap:12px">${cloudPanels(true)}</div>` : ''}
      ${S.platform === 'win32' && !S.helperAvailable ? '<div class="sub">USB camera support is missing from this install. Memory cards still work.</div>' : ''}
    </div>`;
  }

  function renderLoading() {
    $screen.innerHTML = `<div class="waiting">
      <svg class="spin" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#ffa45c" stroke-width="2.2" stroke-linecap="round"><path d="M12 3a9 9 0 1 1-9 9"/></svg>
      <h1>Reading ${esc(camLabel(source()) || 'the card')}…</h1>
      <div class="sub">${S.scanCount ? fmtNum(S.scanCount) + ' files found so far' : 'Looking for photos'}</div>
    </div>`;
  }

  function ratedRow() {
    const on = !!S.settings.ratedOnly;
    const n = S.scan.ratedCount || 0;
    const known = S.scan.ratingKnown !== false;
    const sub = on
      ? (n ? `Only the ${fmtNum(n)} photos you rated or protected in the camera will be imported.` : (known ? 'None of these photos are rated or protected. Turn this off to import everything.' : 'This camera doesn\'t share ratings over USB. Put the card in a card reader to import only rated photos.'))
      : `Imports every new photo.${n ? ` ${fmtNum(n)} of them are rated or protected.` : ''}`;
    return `<div class="panel"><div class="setting"><span style="font-size:20px;color:#ffa45c" aria-hidden="true">★</span><div class="grow"><div class="title">Only rated or protected photos</div><div class="sub">${esc(sub)}</div></div>
      <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="Only rated or protected photos" data-act="toggle" data-arg="ratedOnly" style="background:${on ? '#ff7a1a' : '#3d3127'}"><span></span></button></div></div>`;
  }

  function renderPick() {
    const src = source();
    const shots = S.scan.shots;
    const evs = events();
    if (S.activeEvent >= evs.length) S.activeEvent = 0;
    const active = evs[S.activeEvent];
    const multi = evs.length > 1;
    const battery = src && src.battery != null ? src.battery : null;
    const low = battery != null && battery < (S.settings.lowBatteryWarning || 25);

    if (!shots.length) {
      $screen.innerHTML = `<div class="waiting"><div class="big-icon">${CAMERA_SVG}</div><h1>Nothing new on ${esc(camLabel(src))}</h1>
        <div class="sub">${fmtNum(S.scan.alreadyImported)} photos on it were imported before.</div>
        <button class="btn" data-act="back-to-sources">Back</button></div>`;
      return;
    }

    // Photo strip
    const startSet = new Set(evs.map((e) => e.start));
    const evOf = (i) => { let k = 0; for (let j = 0; j < evs.length; j++) if (i >= evs[j].start) k = j; return evs[k]; };
    const size = S.settings.thumbSize || 44;
    let strip = '';
    shots.forEach((s, i) => {
      const ev = evOf(i);
      const [, rgb] = rgbOf(ev.category);
      const sel = S.selected === i;
      if (i > 0 && startSet.has(i)) strip += '<div class="divider" aria-hidden="true"></div>';
      const th = S.thumbs[s.key];
      strip += `<button class="tile${th ? ' has-thumb' : ''}" id="shot-${i}" data-key="${esc(s.key)}" data-act="pick-shot" data-arg="${i}" title="${esc(s.name)} · ${esc(day(s.time))} ${esc(time(s.time))}"
        style="width:${Math.round(size * 1.5)}px;height:${size}px;font-size:${Math.max(10, Math.round(size * 0.28))}px;border:${sel ? '3px solid #fff' : `2px solid rgba(${rgb},.75)`};background:${th ? `url('${th}') center/cover, ` : ''}rgba(${rgb},${sel ? '.55' : '.22'});${sel ? `box-shadow:0 0 0 3px rgba(255,255,255,.18),0 6px 16px rgba(${rgb},.45)` : ''}">
        <span class="num">${i + 1}</span>${size >= 40 ? `<small>${esc(time(s.time).replace(/\s?[AP]M/i, ''))}</small>` : ''}</button>`;
    });
    const sel = S.selected;
    const canSplit = sel != null && sel > 0 && !startSet.has(sel);
    const canRemove = sel != null && S.manual.includes(shots[sel] && shots[sel].key);
    const help = sel == null ? 'Click the first photo of a new event, then Split here.'
      : canSplit ? `Photo ${sel + 1} (${time(shots[sel].time)}) picked. Split here starts a new event at it.`
      : canRemove ? `Photo ${sel + 1} starts an event you split. Remove split to undo.` : `Photo ${sel + 1} already starts an event.`;

    const tabs = multi ? `<div class="event-tabs">${evs.map((ev, i) => {
      const [c, rgb] = rgbOf(ev.category);
      const on = i === S.activeEvent;
      return `<button class="event-tab" data-act="pick-event" data-arg="${i}" style="border:${on ? `2px solid ${c}` : '1px solid #3d3127'};background:${on ? `rgba(${rgb},.12)` : 'var(--panel)'}">
        <span style="font-size:14px;font-weight:700">Event ${i + 1} · ${esc(day(ev.firstTime))}</span>
        <span class="sub">${fmtNum(ev.count)} photos · ${esc(time(ev.firstTime))}–${esc(time(ev.lastTime))}</span>
        <span style="display:inline-flex;align-items:center;gap:6px;font-weight:600;color:${c}"><span class="dot" style="background:${c}"></span>${esc(ev.category || 'Choose a category')}</span></button>`;
    }).join('')}</div>` : '';

    const cats = S.settings.categories.map((label) => {
      const [c, rgb] = rgbOf(label);
      const on = active && label === active.category;
      return `<button class="cat" data-act="pick-cat" data-arg="${esc(label)}" style="border:${on ? `2px solid ${c}` : '1px solid #3d3127'};background:${on ? `rgba(${rgb},.16)` : 'var(--panel)'};${on ? `box-shadow:0 0 0 4px rgba(${rgb},.14),0 10px 28px rgba(${rgb},.28)` : ''}">
        ${Icons.svg(label, c)}<span>${esc(label)}</span>
        <span class="x" data-act="remove-cat" data-arg="${esc(label)}" title="Remove ${esc(label)}" role="button" aria-label="Remove ${esc(label)}">×</span></button>`;
    }).join('');

    const chips = (S.settings.rawSplit ? [S.settings.fileTypes !== 'jpeg' ? 'RAW' : '', S.settings.fileTypes !== 'raw' ? 'JPEG' : ''].filter(Boolean) : [])
      .map((n) => `<span class="chip">${n}</span>`).join('');
    const dests = evs.map((ev) => {
      const [c] = rgbOf(ev.category);
      return `<div class="dest-line"><svg width="20" height="20" viewBox="0 0 24 24" fill="${c}"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        ${ev.folder ? `<b>${esc(ev.folder)}</b>` : `<b style="color:var(--muted)">${multi ? `Event ${evs.indexOf(ev) + 1}: ` : ''}choose a category</b>`}<span class="sub">${fmtNum(ev.count)} photos</span>${chips && ev.folder ? `<span style="display:flex;gap:6px">${chips}</span>` : ''}</div>`;
    }).join('');

    const [ac, argb] = active && active.category ? rgbOf(active.category) : ['#ff7a1a', '79,140,255'];
    const missing = evs.filter((e) => !e.category).length;
    $screen.innerHTML = `<div class="wrap">
      <div class="panel" style="flex-direction:row;align-items:center;gap:14px">
        <div class="icon-box">${CAMERA_SVG}</div>
        <div class="grow"><div class="title">${esc(camLabel(src))} connected</div>
          <div class="sub">${esc(src && src.kind === 'camera' ? src.model : 'Memory card')}${src && src.storages && src.storages.length ? ' · ' + esc(src.storages.join(', ')) : ''} · ${fmtNum(shots.length)} new photos${S.scan.alreadyImported ? ` · ${fmtNum(S.scan.alreadyImported)} already imported (skipped)` : ''}</div></div>
        ${battery != null ? `<span class="pill" title="Camera battery" style="background:${low ? 'rgba(255,107,107,.16)' : 'rgba(61,220,132,.14)'};color:${low ? '#ff8f8f' : '#3ddc84'}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="17" height="10" rx="2"/><path d="M22 11v2"/><rect x="4" y="9" width="${Math.max(1, Math.round(battery / 100 * 13))}" height="6" fill="currentColor" stroke="none"/></svg>${battery}%</span>` : ''}
        <span class="live"></span>
      </div>
      ${low && !S.battDismissed ? `<div class="alert" role="alert"><div class="grow">Camera battery is at ${battery}%. Plug in the charger or swap batteries before a big import.</div><button class="btn" data-act="dismiss-batt">Got it</button></div>` : ''}

      <div class="panel">
        <div class="row" style="justify-content:space-between">
          <div><div class="title">Your photos, in the order you shot them</div><div class="sub">${esc(help)}</div></div>
          <div class="row">
            ${canRemove ? '<button class="btn" data-act="remove-split">Remove split</button>' : ''}
            <button class="btn" data-act="split-here" ${canSplit ? '' : 'disabled'} style="${canSplit ? 'background:#ffd23f;border-color:#ffd23f;color:#0b0d11' : ''}">Split here</button>
          </div>
        </div>
        <div class="strip" id="strip">${strip}</div>
        <div class="row" style="justify-content:space-between">
          <label class="row sub" style="gap:10px">Thumbnail size <input type="range" min="32" max="140" step="4" value="${size}" data-change="thumb" style="width:160px;accent-color:#ffa45c"></label>
          <div class="row" style="gap:6px"><span class="sub">Jump to</span>${evs.map((ev, i) => { const [c] = rgbOf(ev.category); return `<button class="btn" style="min-height:32px" data-act="jump" data-arg="${ev.start}"><span class="dot" style="background:${c}"></span>Event ${i + 1}</button>`; }).join('')}</div>
        </div>
        ${tabs}
      </div>

      <div style="display:flex;flex-direction:column;gap:12px">
        <h1>${multi ? `What was event ${S.activeEvent + 1}?` : "What's the event?"}</h1>
        <div class="cats">${cats}<button class="cat add" data-act="start-add"><span style="font-size:22px;line-height:1">+</span><span>Add category</span></button></div>
        ${S.adding ? `<div class="add-row"><input class="text" id="new-cat" placeholder="New category, e.g. Volleyball" value="${esc(S.draft)}" data-change="draft">
          <button class="btn primary" data-act="save-add">Add</button><button class="btn" data-act="cancel-add">Cancel</button></div>` : ''}
      </div>

      ${ratedRow()}
      ${flickrRow()}
      ${cloudRow()}
      <div class="panel">
        <div class="sub">Will save to ${esc(S.settings.mainFolder)}</div>
        ${dests}
        ${S.settings.backupOn && S.settings.backupFolder ? `<div class="sub" style="padding-top:10px;border-top:1px solid var(--line)">Backup copy also goes to ${esc(S.settings.backupFolder)}</div>` : ''}
      </div>
    </div>
    <div class="footer"><span class="note">${missing ? (multi ? `Pick a category for ${missing === evs.length ? 'each event' : missing + ' more event' + (missing === 1 ? '' : 's')}` : 'Pick a category to import') : 'Photos stay on the card. Nothing is deleted.'}</span>
      <button class="btn" data-act="back-to-sources">Cancel</button>
      <button class="btn big" data-act="start-import" ${missing ? 'disabled' : ''} style="background:${ac};border-color:${ac};color:#0b0d11;font-weight:800;box-shadow:0 6px 20px rgba(${argb},.45)">Import ${fmtNum(S.settings.ratedOnly ? (S.scan.ratedCount || 0) : shots.length)} ${S.settings.ratedOnly ? 'rated ' : ''}photos →</button>
    </div>`;
    if (S.adding) { const i = document.getElementById('new-cat'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  }

  function removePanel() {
    const r = S.result || {};
    if (r.removable === 'camera') return `<div class="panel" style="flex-direction:row;align-items:center;gap:12px"><span style="color:#3ddc84;font-size:20px" aria-hidden="true">✓</span><div class="grow"><div class="title">You can unplug the camera</div><div class="sub">Everything is copied. Uploads keep going from the folder on this computer.</div></div></div>`;
    const ej = S.ejected;
    return `<div class="panel" style="flex-direction:row;align-items:center;gap:12px"><span style="color:#3ddc84;font-size:20px" aria-hidden="true">✓</span><div class="grow"><div class="title">${ej === 'done' ? 'Card ejected. Safe to remove.' : 'Safe to remove the card'}</div><div class="sub">${ej === 'done' ? 'You can pull the card out now.' : ej === 'working' || r.autoEject ? 'Ejecting the card…' : 'Everything is copied. Eject it first so the computer finishes with it.'}${ej && ej !== 'done' && ej !== 'working' ? ' ' + esc(ej) : ''}</div></div>
      ${ej !== 'done' && !r.autoEject ? `<button class="btn" data-act="eject" ${ej === 'working' ? 'disabled' : ''}>Eject card</button>` : ''}</div>`;
  }

  function renderImporting() {
    const p = S.progress || { done: 0, total: 1, perEvent: [] };
    const pct = p.total ? p.done / p.total : 0;
    const finished = S.view === 'done';
    const r = S.result;
    const ring = '#ffa45c';
    const bars = S.importEvents.map((ev, i) => {
      const [c] = rgbOf(ev.category);
      const done = p.perEvent[i] || 0, total = p.perEventTotal[i] || 1;
      return `<div style="display:flex;flex-direction:column;gap:6px"><div class="row" style="justify-content:space-between;font-size:13px">
        <b style="color:${c}">${esc(ev.folder)}</b><span class="sub">${fmtNum(done)} / ${fmtNum(total)} files</span></div>
        <div class="bar"><span style="width:${Math.round(100 * done / total)}%;background:${c}"></span></div></div>`;
    }).join('');
    const status = finished
      ? (r.cancelled ? 'Stopped. Run the import again to pick up where it left off.' : r.failed ? `Finished with ${r.failed} problem${r.failed === 1 ? '' : 's'}` : 'All done')
      : `${fmtNum(p.done)} of ${fmtNum(p.total)} files`;
    $screen.innerHTML = `<div class="wrap">
      <h2>${finished ? (r.cancelled ? 'Import stopped' : 'Imported') : 'Importing'} ${S.importEvents.length > 1 ? S.importEvents.length + ' events' : ''}</h2>
      <div class="panel" style="flex-direction:row;align-items:center;gap:28px;flex-wrap:wrap">
        <div class="ring-wrap"><svg width="132" height="132" viewBox="0 0 132 132"><circle cx="66" cy="66" r="54" fill="none" stroke="#2b231c" stroke-width="12"/>
          <circle cx="66" cy="66" r="54" fill="none" stroke="${ring}" stroke-width="12" stroke-linecap="round" stroke-dasharray="339.3" stroke-dashoffset="${(339.3 * (1 - pct)).toFixed(1)}" transform="rotate(-90 66 66)" style="filter:drop-shadow(0 0 8px rgba(255,122,26,.45));transition:stroke-dashoffset .2s linear"/></svg>
          <div class="pct">${Math.round(pct * 100)}%</div></div>
        <div class="grow" style="min-width:240px;display:flex;flex-direction:column;gap:12px">
          <div style="font-size:18px;font-weight:800;display:flex;align-items:center;gap:8px">${finished ? '' : '<svg class="spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ffa45c" stroke-width="2.4" stroke-linecap="round"><path d="M12 3a9 9 0 1 1-9 9"/></svg>'}${esc(status)}</div>
          ${bars}
          ${!finished && p.file ? `<div class="sub">${esc(p.file)}</div>` : ''}
        </div>
      </div>
      <div class="row" style="align-items:stretch">
        <div class="panel grow" style="flex-direction:row;align-items:center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3ddc84" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><div><div class="title">Every copy checked</div><div class="sub">File size matches the card</div></div></div>
        <div class="panel grow" style="flex-direction:row;align-items:center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ffa45c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 7h6"/></svg><div><div class="title">Stays on card</div><div class="sub">Nothing is deleted</div></div></div>
        ${S.settings.backupOn && S.settings.backupFolder ? `<div class="panel grow" style="flex-direction:row;align-items:center"><div><div class="title">Backup</div><div class="sub">${finished ? esc(r.entry.backup) : 'Copying to ' + esc(S.settings.backupFolder)}</div></div></div>` : ''}
      </div>
      ${finished && !r.cancelled ? removePanel() : ''}
      ${finished && (r.flickr || S.flickr) ? flickrPanel() : ''}
      ${finished && S.flickrLinks && S.flickrLinks.length ? `<div class="panel"><div class="row"><div class="grow"><div class="title">Flickr album link${S.flickrLinks.length > 1 ? 's' : ''}${S.flickrCopied ? ' copied' : ''}</div><div class="sub">${S.flickrLinks.map((l) => esc(l.url)).join('<br>')}</div></div><button class="btn" data-act="copy-links">Copy again</button></div></div>` : ''}
      ${finished ? cloudPanels(false) : ''}
      ${finished && r.failedList && r.failedList.length ? `<div class="panel"><div class="title">Files that didn't copy</div><div class="problems">${r.failedList.map((f) => `${esc(f.name)}: ${esc(f.message)}`).join('<br>')}</div></div>` : ''}
    </div>
    <div class="footer">
      ${finished ? `${S.importEvents.map((ev, i) => `<button class="btn" data-act="open-folder" data-arg="${i}">Open ${esc(ev.folder)}</button>`).join('')}<button class="btn primary" data-act="after-import">Done</button>`
        : '<button class="btn" data-act="cancel-import">Stop import</button>'}
    </div>`;
  }

  function renderHistory() {
    const connected = !!(S.settings.flickr && S.settings.flickr.connected);
    const busy = !!(S.flickr && !S.flickr.finished);
    const rows = S.history.map((h) => {
      const when = new Date(h.when);
      const folders = (h.folders || []).map((f, i) => `<button class="btn" style="min-height:34px" data-act="open-path" data-arg="${esc(f.path)}">Open ${esc(f.folder)}</button>`).join('')
        + (connected ? `<button class="btn" style="min-height:34px" data-act="flickr-history" data-arg="${esc(h.id)}" ${busy ? 'disabled' : ''}>${FLICKR_DOTS} Upload to Flickr</button>` : '')
        + (h.flickrLinks && h.flickrLinks.length ? `<button class="btn" style="min-height:34px" data-act="copy-history-links" data-arg="${esc(h.id)}">Copy Flickr link</button>` : '')
        + cloudConnected().map((svc) => `<button class="btn" style="min-height:34px" data-act="cloud-history" data-arg="${svc}|${esc(h.id)}" ${cloudBusy(svc) ? 'disabled' : ''}>${cloudDot(svc)} Upload to ${esc(cloudName(svc))}</button>`).join('');
      const color = h.status === 'Imported' ? '#3ddc84' : '#ffd23f';
      return `<div class="panel hist"><div class="row" style="justify-content:space-between">
        <div><div class="title">${esc((h.folders || []).map((f) => f.folder).join(' + '))}</div>
        <div class="sub">${esc(when.toLocaleString())} · ${fmtNum(h.copied)} files copied${h.skipped ? `, ${fmtNum(h.skipped)} already there` : ''} · ${esc(h.camera)} · ${esc(h.backup)}</div></div>
        <div class="row" style="gap:10px"><span style="font-size:12px;font-weight:700;color:${color}">${esc(h.status)}</span>
        <button class="ghost" style="min-height:32px;padding:0 10px" data-act="remove-history" data-arg="${esc(h.id)}" aria-label="Remove this entry" title="Remove from history">×</button></div></div>
        ${h.flickr ? `<div class="sub">${esc(h.flickr)}</div>` : ''}
        ${h.cloud ? Object.values(h.cloud).map((t) => `<div class="sub">${esc(t)}</div>`).join('') : ''}
        <div class="row" style="gap:8px">${folders}</div></div>`;
    }).join('');
    $screen.innerHTML = `<div class="wrap"><div class="row" style="justify-content:space-between"><h2>Import history</h2>
      <div class="row" style="gap:8px">${connected ? `<button class="btn" data-act="flickr-folder" ${busy ? 'disabled' : ''}>${FLICKR_DOTS} Upload a folder to Flickr</button>` : ''}${cloudConnected().map((svc) => `<button class="btn" data-act="cloud-folder" data-arg="${svc}" ${cloudBusy(svc) ? 'disabled' : ''}>${cloudDot(svc)} Upload a folder to ${esc(cloudName(svc))}</button>`).join('')}${S.history.length ? '<button class="btn" data-act="clear-history">Clear history</button>' : ''}</div></div>
      ${S.flickr ? flickrPanel() : ''}
      ${cloudPanels(false)}
      ${connected ? '<div class="sub">Uploads skip photos that are already on Flickr, so nothing is doubled. Albums are named after the folder.</div>' : ''}
      ${S.history.length ? '<div class="sub">Clearing history only removes this list. Your photos and folders stay where they are, and photos already imported are still skipped.</div>' : ''}${rows || '<div class="panel sub">No imports yet. They show up here after your first one.</div>'}</div>`;
  }

  function sw(key, label, help, extra) {
    const on = !!S.settings[key];
    return `<div class="panel"><div class="setting"><div class="grow"><div class="title">${label}</div><div class="sub">${help}</div></div>
      <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-act="toggle" data-arg="${key}" style="background:${on ? '#ff7a1a' : '#3d3127'}"><span></span></button></div>${on && extra ? extra : ''}</div>`;
  }

  function renderSettings() {
    const st = S.settings;
    const cams = {};
    for (const [serial, nick] of Object.entries(st.cameraNicknames || {})) cams[serial] = { serial, nick, model: '' };
    for (const s of S.sources) if (s.kind === 'camera' && s.serial) cams[s.serial] = { serial: s.serial, nick: (st.cameraNicknames || {})[s.serial] || '', model: s.model };
    const camRows = Object.values(cams).map((c) => `<div class="row">${CAMERA_SVG}
      <input class="text plain" style="max-width:220px" value="${esc(c.nick)}" placeholder="${esc(c.model || 'Nickname')}" data-change="nick" data-arg="${esc(c.serial)}" aria-label="Nickname for camera ${esc(c.serial)}">
      <span class="sub">${esc(c.model)} · serial …${esc(String(c.serial).slice(-4))}</span></div>`).join('') || '<div class="sub">Plug in a camera to give it a nickname.</div>';
    const exampleDate = new Date(2026, 11, 4);
    const preview = Naming.folderName('Basketball', exampleDate, pattern());
    $screen.innerHTML = `<div class="wrap">
      <h2>Settings</h2>
      <div class="panel"><div class="title">Cameras</div><div class="sub">Each camera is recognized by its serial number.</div>${camRows}</div>
      <div class="panel"><div class="row" style="justify-content:space-between"><div><div class="title">USB devices the computer sees</div><div class="sub">What CapturePace found on each one. Useful if a camera isn't recognized.</div></div><button class="btn" data-act="recheck">Check again</button></div>
        ${S.devices.length ? S.devices.map((d) => `<div style="border-top:1px solid var(--line);padding-top:10px"><div class="row" style="justify-content:space-between"><b>${esc(d.name)}</b><span style="font-size:12px;font-weight:700;color:${/^Ready/.test(d.status) ? '#3ddc84' : '#ffd23f'}">${esc(d.status)}</span></div>${d.detail ? `<div class="sub" style="overflow-wrap:anywhere">${esc(d.detail)}</div>` : ''}</div>`).join('') : '<div class="sub">No cameras or phones are connected by USB right now.</div>'}</div>
      <div class="panel"><div class="setting"><div class="grow"><div class="title">Save folders to</div><div class="sub">${esc(st.mainFolder || 'Not set')}</div></div><button class="btn" data-act="choose-main">Browse…</button></div></div>
      ${sw('backupOn', 'Backup copy', 'Copy every import to a second drive too.', `<div class="setting"><div class="grow sub">Backup folder: <b style="color:var(--text)">${esc(st.backupFolder || 'Not chosen yet')}</b></div><button class="btn" data-act="choose-backup">Browse…</button></div>`)}
      ${sw('splitOn', 'Split a card into events', 'Starts a new event at long breaks in your shooting. You can always split by hand too.', `<div class="row"><span class="sub">New event after a gap of</span><div class="seg">${[1, 2, 3, 6].map((h) => `<button class="${st.gapHours === h ? 'on' : ''}" data-act="gap" data-arg="${h}">${h} hr</button>`).join('')}</div></div>`)}
      ${sw('renameOn', 'Rename photos', `Names each photo after its folder, numbered in shooting order. Example: <b style="color:var(--text)">${esc(preview.replace(/\s+/g, '_'))}_0001.JPG</b>. A RAW and its JPEG get the same number.`)}
      ${sw('rawSplit', 'RAW and JPEG subfolders', 'Inside each event folder, RAW files go in RAW and JPEGs go in JPEG.')}
      <div class="panel"><div class="title">File types to import</div><div class="seg">${[['both', 'RAW + JPEG'], ['raw', 'RAW only'], ['jpeg', 'JPEG only']].map(([k, l]) => `<button class="${st.fileTypes === k ? 'on' : ''}" data-act="filetypes" data-arg="${k}">${l}</button>`).join('')}</div><div class="sub">Videos are always included.</div></div>
      <div class="panel"><div class="title">Folder date</div><div class="sub">The day the photos were taken. Example: <b style="color:var(--text)">${esc(preview)}</b></div>
        <div class="seg">${S.datePresets.map((d) => `<button class="${!st.useCustomPattern && st.datePattern === d.id ? 'on' : ''}" data-act="datefmt" data-arg="${d.id}">${d.label}</button>`).join('')}<button class="${st.useCustomPattern ? 'on' : ''}" data-act="datefmt" data-arg="custom">Custom…</button></div>
        ${st.useCustomPattern ? `<input class="text plain" style="max-width:280px" value="${esc(st.customPattern)}" data-change="custom" aria-label="Custom date pattern"><div class="sub">Use yyyy or yy for the year, MM or M for the month, dd or d for the day.</div>` : ''}</div>
      ${flickrSettings()}
      ${cloudSettings()}
      ${sw('soundOn', 'Sound when done', 'Plays once after all photos finish importing.', `<div class="setting"><div class="grow sub">Sound: <b style="color:var(--text)">${esc(st.soundName || 'Default chime')}</b></div><button class="btn" data-act="test-sound">Test</button><button class="btn" data-act="choose-sound">Browse…</button><button class="btn" data-act="default-sound">Use default</button></div>`)}
      ${sw('popupOn', 'Pop-up when done', 'Shows a notification when an import finishes.')}
      ${sw('openFolderWhenDone', 'Open the folder when done', 'Opens the new event folder in File Explorer.')}
      ${sw('ejectWhenDone', 'Eject the card when done', 'After a card-reader import, ejects the card so it\'s safe to pull out. Otherwise there\'s an Eject button when it finishes.')}
      ${sw('startWithWindows', 'Start with the computer', 'Runs quietly in the background so it opens as soon as you plug in the camera.')}
      ${sw('keepInTray', 'Keep running when closed', 'Closing the window leaves CapturePace in the tray, watching for your camera.')}
      ${updateSettings()}
      <div class="sub">CapturePace ${esc(S.version)} · settings are saved on this computer.</div>
    </div>`;
  }

  // ---------- Cloud uploads ----------
  const CLOUD = ['dropbox', 'onedrive', 'gdrive', 'smugmug'];
  const CLOUD_COLOR = { dropbox: '#0061fe', onedrive: '#28a8ea', gdrive: '#1fa463', smugmug: '#6db944' };
  const cloudInfo = (svc) => (S.settings.cloud || {})[svc] || {};
  const cloudName = (svc) => cloudInfo(svc).name || svc;
  const cloudConnected = () => CLOUD.filter((svc) => cloudInfo(svc).connected);
  const cloudBusy = (svc) => !!(S.cloud[svc] && !S.cloud[svc].finished);
  const cloudDot = (svc) => `<span aria-hidden="true" style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${CLOUD_COLOR[svc]}"></span>`;
  const form = (svc) => (S.cloudForm[svc] = S.cloudForm[svc] || { key: '', secret: '', code: '', step: '', busy: false });

  function cloudRow() {
    const list = cloudConnected();
    if (!list.length) {
      return `<div class="panel" style="flex-direction:row;align-items:center;gap:12px">${CLOUD.map(cloudDot).join('')}
        <div class="grow"><div class="title">Also send to Dropbox, OneDrive, Google Drive or SmugMug</div><div class="sub">Not set up yet.</div></div>
        <button class="btn" data-act="goto-settings">Set up</button></div>`;
    }
    return `<div class="panel"><div class="title">Also send to</div>${list.map((svc) => {
      const on = !!(S.settings.cloudOn || {})[svc];
      const jpegOnly = cloudInfo(svc).jpegOnly;
      return `<div class="setting">${cloudDot(svc)}<div class="grow"><div class="title" style="font-size:14px">${esc(cloudName(svc))}</div>
        <div class="sub">${jpegOnly ? 'JPEGs, into an album named like each folder' : 'A copy of each event folder, RAW and JPEG, in CapturePace/'}</div></div>
        <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="Send to ${esc(cloudName(svc))}" data-act="cloud-toggle" data-arg="${svc}" style="background:${on ? '#ff7a1a' : '#3d3127'}"><span></span></button></div>`;
    }).join('')}</div>`;
  }

  function cloudPanels(runningOnly) {
    return CLOUD.filter((svc) => S.cloud[svc] && (!runningOnly || !S.cloud[svc].finished)).map((svc) => {
      const p = S.cloud[svc];
      const name = cloudName(svc);
      const pct = p.total ? p.done / p.total : 0;
      const status = p.error ? `Stopped: ${p.error}`
        : p.finished ? (p.cancelled ? `Stopped after ${fmtNum(p.done - p.failed)} of ${fmtNum(p.total)}`
          : p.failed ? `${fmtNum(p.total - p.failed)} done, ${fmtNum(p.failed)} failed${p.lastError ? ': ' + p.lastError : ''}`
          : `All ${fmtNum(p.total)} photos are on ${name}${p.uploaded != null && p.uploaded < p.total ? ` (${fmtNum(p.total - p.uploaded)} were already there)` : ''}`)
        : `${fmtNum(p.done)} of ${fmtNum(p.total)} · ${p.folder || ''}${p.file ? ' · ' + p.file : ''}`;
      return `<div class="panel"><div class="row">${cloudDot(svc)}<div class="grow"><div class="title">${p.finished ? name : 'Uploading to ' + esc(name)}</div><div class="sub">${esc(status)}</div></div>
        ${!p.finished ? `<button class="btn" data-act="cloud-stop" data-arg="${svc}">Stop upload</button>` : ''}</div>
        ${!p.finished ? `<div class="bar"><span style="width:${(pct * 100).toFixed(1)}%;background:#ff7a1a"></span></div>` : ''}</div>`;
    }).join('');
  }

  const CLOUD_HELP = {
    dropbox: 'Create a free app at Dropbox (Scoped access, Full Dropbox), turn on the files.content.write permission, and add the redirect URI http://localhost:53682/. Then paste its App key here.',
    onedrive: 'Register an app with Microsoft (personal accounts allowed), add the platform "Mobile and desktop applications" with redirect URI http://localhost, and paste its Application (client) ID here.',
    gdrive: 'In Google Cloud, turn on the Google Drive API, create an OAuth client of type Desktop app, and paste its Client ID and Client secret here.',
    smugmug: 'You need a SmugMug account. Apply for an API key, then paste the Key and Secret here.'
  };

  function cloudSettings() {
    return `<div class="panel"><div class="title">Cloud uploads</div><div class="sub">Each service needs a free developer key the first time. <a href="#" data-act="cloud-help" data-arg="dropbox">The guide</a> walks through it step by step.</div></div>` + CLOUD.map((svc) => {
      const info = cloudInfo(svc);
      const name = cloudName(svc);
      if (info.connected) {
        const on = !!(S.settings.cloudOn || {})[svc];
        return `<div class="panel"><div class="setting">${cloudDot(svc)}<div class="grow"><div class="title">${esc(name)}</div><div class="sub">Connected${info.account ? ` as <b style="color:var(--text)">${esc(info.account)}</b>` : ''}</div></div>
          <button class="btn" data-act="cloud-disconnect" data-arg="${svc}">Disconnect</button></div>
          <div class="setting"><div class="grow"><div class="title" style="font-size:14px">Send to ${esc(name)} after import</div><div class="sub">${info.jpegOnly ? 'JPEGs go into an album named like the folder (unlisted).' : 'Each event folder is copied to CapturePace/ in your ' + esc(name) + ', RAW and JPEG folders included.'} Photos already there are skipped.</div></div>
          <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="Send to ${esc(name)} after import" data-act="cloud-toggle" data-arg="${svc}" style="background:${on ? '#ff7a1a' : '#3d3127'}"><span></span></button></div></div>`;
      }
      const f = form(svc);
      const keyLabel = svc === 'dropbox' ? 'App key' : svc === 'onedrive' ? 'Application (client) ID' : svc === 'gdrive' ? 'Client ID' : 'API key';
      const body = svc === 'smugmug' && f.step === 'code'
        ? `<div class="sub">SmugMug opened in your browser. Approve CapturePace, then copy the 6-digit code it shows and paste it here.</div>
          <div class="row"><input class="text plain" style="max-width:200px" placeholder="123456" value="${esc(f.code)}" data-change="cloud-code" data-arg="${svc}" aria-label="SmugMug code">
          <button class="btn primary" data-act="smug-finish" ${f.busy ? 'disabled' : ''}>Finish</button><button class="btn" data-act="cloud-restart" data-arg="${svc}">Start over</button></div>`
        : `<div class="row"><input class="text plain" style="max-width:300px" placeholder="${keyLabel}" value="${esc(f.key)}" data-change="cloud-key" data-arg="${svc}" aria-label="${esc(name)} ${keyLabel}">
          ${info.needsSecret ? `<input class="text plain" type="password" style="max-width:220px" placeholder="${svc === 'gdrive' ? 'Client secret' : 'Secret'}" value="${esc(f.secret)}" data-change="cloud-secret" data-arg="${svc}" aria-label="${esc(name)} secret">` : ''}
          <button class="btn primary" data-act="cloud-connect" data-arg="${svc}" ${f.busy ? 'disabled' : ''}>${f.busy ? 'Waiting for the browser…' : 'Connect'}</button></div>
          ${f.busy && svc !== 'smugmug' ? `<div class="sub">${esc(name)} opened in your browser. Sign in and allow CapturePace; this updates by itself.</div>` : ''}`;
      return `<div class="panel"><div class="setting">${cloudDot(svc)}<div class="grow"><div class="title">${esc(name)}</div>
        <div class="sub">${esc(CLOUD_HELP[svc])} <a href="#" data-act="cloud-keypage" data-arg="${svc}">Open the ${esc(name)} developer page</a> · <a href="#" data-act="cloud-help" data-arg="${svc}">Step-by-step guide</a></div></div></div>${body}</div>`;
    }).join('');
  }

  // ---------- Flickr ----------
  const FLICKR_DOTS = '<span class="flickr-dots" aria-hidden="true"><i style="background:#ff7a1a"></i><i style="background:#ff6b9a"></i></span>';
  const PRIVACY = [['private', 'Only me'], ['family', 'Family'], ['friends', 'Friends'], ['friendsfamily', 'Friends & family'], ['public', 'Public']];

  function flickrRow() {
    const f = S.settings.flickr || {};
    if (!f.connected) {
      return `<div class="panel" style="flex-direction:row;align-items:center;gap:14px">${FLICKR_DOTS}
        <div class="grow"><div class="title">Send to Flickr</div><div class="sub">Not set up yet.</div></div>
        <button class="btn" data-act="goto-settings">Set up Flickr</button></div>`;
    }
    const on = !!S.settings.flickrOn;
    const rawOnly = S.settings.fileTypes === 'raw';
    const privacy = (PRIVACY.find((p) => p[0] === S.settings.flickrPrivacy) || PRIVACY[0])[1];
    return `<div class="panel" style="flex-direction:row;align-items:center;gap:14px;${on ? 'border-color:rgba(255,107,154,.45);background:rgba(255,107,154,.08)' : ''}">${FLICKR_DOTS}
      <div class="grow"><div class="title">Send to Flickr</div>
      <div class="sub">${rawOnly ? 'Flickr takes JPEGs. Set File types to RAW + JPEG or JPEG only to use this.' : `After the copy finishes, uploads the JPEGs oldest first to an album named like each folder · ${esc(privacy)}`}</div></div>
      <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="Send to Flickr" data-act="toggle" data-arg="flickrOn" style="background:${on ? '#ff6b9a' : '#3d3127'}"><span></span></button></div>`;
  }

  function flickrPanel() {
    const p = S.flickr;
    if (!p) return `<div class="panel" style="flex-direction:row;align-items:center;gap:12px">${FLICKR_DOTS}<div class="grow"><div class="title">Flickr</div><div class="sub">Getting ready to upload…</div></div></div>`;
    const pct = p.total ? Math.round(100 * p.done / p.total) : 0;
    const status = p.error ? `Upload failed: ${p.error}`
      : p.finished ? (p.cancelled ? `Stopped after ${fmtNum(p.done)} of ${fmtNum(p.total)}` : p.failed ? `${fmtNum(p.total - p.failed)} uploaded, ${fmtNum(p.failed)} failed` : `All ${fmtNum(p.total)} uploaded`)
      : `${fmtNum(p.done)} of ${fmtNum(p.total)} · album ${p.album}`;
    return `<div class="panel"><div class="row">${FLICKR_DOTS}<div class="grow"><div class="title">${p.finished ? 'Flickr' : 'Uploading to Flickr'}</div><div class="sub">${esc(status)}</div></div>
      ${!p.finished ? '<button class="btn" data-act="flickr-stop">Stop upload</button>' : ''}</div>
      <div class="bar"><span style="width:${pct}%;background:#ff6b9a"></span></div>
      ${!p.finished ? '<div class="sub">You can unplug the camera. Uploading uses the copies on your computer.</div>' : ''}</div>`;
  }

  function miniSwitch(key, title, sub) {
    const on = S.settings[key] !== false;
    return `<div class="setting"><div class="grow"><div class="title" style="font-size:14px">${esc(title)}</div><div class="sub">${esc(sub)}</div></div>
      <button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${on}" aria-label="${esc(title)}" data-act="toggle-default-on" data-arg="${key}" style="background:${on ? '#ff7a1a' : '#3d3127'}"><span></span></button></div>`;
  }

  function flickrSettings() {
    const f = S.settings.flickr || {};
    if (f.connected) {
      return `<div class="panel"><div class="setting">${FLICKR_DOTS}<div class="grow"><div class="title">Flickr</div><div class="sub">Connected as <b style="color:var(--text)">${esc(f.username || 'your account')}</b></div></div>
        <button class="btn" data-act="flickr-disconnect">Disconnect</button></div>
        <div class="setting"><div class="grow"><div class="title" style="font-size:14px">Send to Flickr after import</div><div class="sub">JPEGs only, full size, oldest first. Albums are named like the folder; past 999 photos it starts "… 2".</div></div>
        <button class="switch ${S.settings.flickrOn ? 'on' : ''}" role="switch" aria-checked="${!!S.settings.flickrOn}" aria-label="Send to Flickr after import" data-act="toggle" data-arg="flickrOn" style="background:${S.settings.flickrOn ? '#ff6b9a' : '#3d3127'}"><span></span></button></div>
        <div class="row"><span class="sub">Who can see new uploads</span><div class="seg">${PRIVACY.map(([k, l]) => `<button class="${S.settings.flickrPrivacy === k ? 'on' : ''}" data-act="flickr-privacy" data-arg="${k}">${l}</button>`).join('')}</div></div>
        ${miniSwitch('copyFlickrLink', 'Copy the album link when done', 'Ready to paste into a text, email or post.')}
        ${miniSwitch('flickrTagsOn', 'Add tags', 'Tags each photo with its category and year, like "Basketball 2026".')}
        <div class="title" style="font-size:14px">Album descriptions</div><div class="sub">Written once per category and added to every new album for it. Leave blank for none.</div>
        ${(S.settings.categories || []).map((c) => `<div class="row"><span style="min-width:140px;font-weight:600">${esc(c)}</span><input class="text plain" style="flex:1" placeholder="e.g. Photos by Mr B" value="${esc((S.settings.flickrDescriptions || {})[c] || '')}" data-change="flickr-desc" data-arg="${esc(c)}" aria-label="Album description for ${esc(c)}"></div>`).join('')}</div>`;
    }
    const waiting = S.flickrStep === 'code';
    return `<div class="panel"><div class="setting">${FLICKR_DOTS}<div class="grow"><div class="title">Flickr</div>
      <div class="sub">Connect once and every import can go straight to Flickr. You need a free API key from Flickr: <a href="#" data-act="flickr-keypage">get one here</a> (choose Non-Commercial), then paste the Key and Secret below.</div></div></div>
      ${waiting ? `<div class="sub">Flickr opened in your browser. Click <b>OK, I'll authorize it</b>, then copy the 9-digit code it shows and paste it here.</div>
        <div class="row"><input class="text plain" style="max-width:220px" placeholder="123-456-789" value="${esc(S.flickrCode)}" data-change="flickr-code" aria-label="Flickr code">
        <button class="btn primary" data-act="flickr-finish" ${S.flickrBusy ? 'disabled' : ''}>Finish</button><button class="btn" data-act="flickr-restart">Start over</button></div>`
      : `<div class="row"><input class="text plain" style="max-width:300px" placeholder="Key" value="${esc(S.flickrKey)}" data-change="flickr-key" aria-label="Flickr key">
        <input class="text plain" type="password" style="max-width:220px" placeholder="Secret" value="${esc(S.flickrSecret)}" data-change="flickr-secret" aria-label="Flickr secret">
        <button class="btn primary" data-act="flickr-begin" ${S.flickrBusy ? 'disabled' : ''}>Connect</button></div>`}
      <div class="sub">The key, secret and sign-in are stored encrypted on this computer.</div></div>`;
  }

  // ---------- actions ----------
  async function save(patch) {
    S.settings = await api.setSettings(patch);
    render();
  }

  async function openSource(id) {
    S.sourceId = id; S.view = 'loading'; S.scanCount = 0; S.error = '';
    S.manual = []; S.selected = null; S.activeEvent = 0; S.eventCats = {}; S.battDismissed = false; S.adding = false; S.thumbs = {};
    S.screen = 'import';
    render();
    try {
      S.scan = await api.openSource(id);
      S.view = 'pick';
    } catch (e) {
      S.error = cleanError(e);
      S.view = 'waiting';
    }
    render();
  }

  function cleanError(e) { return String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }

  async function startImport() {
    const evs = events();
    S.importEvents = evs.map((e) => ({ category: e.category, folder: e.folder }));
    S.progress = { done: 0, total: 1, perEvent: evs.map(() => 0), perEventTotal: evs.map(() => 1) };
    S.view = 'importing'; S.result = null; S.flickr = null; S.cloud = {}; S.flickrLinks = null; S.flickrCopied = false; S.ejected = '';
    render();
    try {
      const result = await api.startImport({ sourceId: S.sourceId, ratedOnly: !!S.settings.ratedOnly, events: evs.map((e) => ({ start: e.start, end: e.end, category: e.category })) });
      S.result = Object.assign({}, result, { failed: result.failed.length });
      S.importEvents = result.entry.folders.map((f) => ({ category: f.category, folder: f.folder, path: f.path }));
      S.view = 'done';
      render();
      if (!result.cancelled) {
        playSound(false);
        if (S.settings.popupOn) toast('Import finished', `${fmtNum(result.copied)} files copied into ${S.importEvents.length} folder${S.importEvents.length === 1 ? '' : 's'}`, !result.failed.length);
      }
    } catch (e) {
      S.view = 'pick';
      render();
      toast('Could not import', cleanError(e), false);
    }
  }

  const actions = {
    'close-toast': () => { document.getElementById('toast').hidden = true; },
    'open-source': (id) => openSource(id),
    'back-to-sources': () => { S.view = 'waiting'; S.scan = null; render(); },
    'dismiss-batt': () => { S.battDismissed = true; render(); },
    'pick-shot': (i) => { S.selected = Number(i); render(); },
    'split-here': () => {
      const k = S.scan.shots[S.selected].key;
      const prev = events().find((e) => S.selected >= e.start && S.selected <= e.end);
      if (prev && prev.category && !S.eventCats[k]) S.eventCats[k] = prev.category;
      S.manual = S.manual.concat(k);
      S.activeEvent = events().findIndex((e) => e.startKey === k);
      render();
    },
    'remove-split': () => { const k = S.scan.shots[S.selected].key; S.manual = S.manual.filter((x) => x !== k); S.activeEvent = 0; render(); },
    'jump': (i) => { const el = document.getElementById('shot-' + i); if (el) el.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' }); },
    'pick-event': (i) => { S.activeEvent = Number(i); render(); },
    'pick-cat': (label) => {
      const evs = events();
      const ev = evs[S.activeEvent];
      if (!ev) return;
      S.eventCats[ev.startKey] = label;
      const next = events().findIndex((e, i) => i > S.activeEvent && !e.category);
      if (next >= 0) S.activeEvent = next;
      render();
    },
    'remove-cat': (label) => {
      if (!confirm(`Remove the category "${label}"? Folders you already imported aren't touched.`)) return;
      save({ categories: S.settings.categories.filter((c) => c !== label) });
    },
    'start-add': () => { S.adding = true; S.draft = ''; render(); },
    'cancel-add': () => { S.adding = false; render(); },
    'save-add': async () => {
      const name = Naming.sanitize(S.draft).trim();
      if (!S.draft.trim()) return;
      S.adding = false;
      const cats = S.settings.categories.includes(name) ? S.settings.categories : S.settings.categories.concat(name);
      const ev = events()[S.activeEvent];
      if (ev) S.eventCats[ev.startKey] = name;
      await save({ categories: cats });
    },
    'start-import': () => startImport(),
    'cancel-import': () => api.cancelImport(),
    'open-folder': (i) => { const ev = S.importEvents[Number(i)]; if (ev && ev.path) api.openPath(ev.path); },
    'open-path': (p) => api.openPath(p),
    'after-import': () => { if (S.sources.some((s) => s.id === S.sourceId)) openSource(S.sourceId); else { S.view = 'waiting'; render(); } },
    'toggle': (key) => save({ [key]: !S.settings[key] }),
    'toggle-default-on': (key) => save({ [key]: S.settings[key] === false }),
    'gap': (h) => save({ gapHours: Number(h) }),
    'filetypes': (k) => save({ fileTypes: k }),
    'datefmt': (k) => save(k === 'custom' ? { useCustomPattern: true } : { useCustomPattern: false, datePattern: k }),
    'choose-main': async () => { const f = await api.chooseFolder(S.settings.mainFolder); if (f) save({ mainFolder: f }); },
    'choose-backup': async () => { const f = await api.chooseFolder(S.settings.backupFolder); if (f) save({ backupFolder: f }); },
    'choose-sound': async () => { const s = await api.chooseSound(); if (s) { S.settings = s; render(); playSound(true); } },
    'default-sound': () => save({ soundFile: '', soundName: 'Default chime' }),
    'test-sound': () => playSound(true),
    'clear-history': async () => {
      if (!confirm('Clear the whole import history? Your photos and folders are not touched.')) return;
      S.history = await api.clearHistory(); render();
    },
    'remove-history': async (id) => { S.history = await api.clearHistory(id); render(); },
    'flickr-history': async (id) => {
      try { const r = await api.flickrUploadHistory(id); toast('Uploading to Flickr', `${fmtNum(r.total)} JPEGs to ${r.albums.join(', ')}. Ones already there are skipped.`); }
      catch (e) { toast('Could not upload', cleanError(e), false); }
    },
    'flickr-folder': async () => {
      try { const r = await api.flickrUploadFolder(); if (r) toast('Uploading to Flickr', `${fmtNum(r.total)} JPEGs to ${r.albums.join(', ')}. Ones already there are skipped.`); }
      catch (e) { toast('Could not upload', cleanError(e), false); }
    },
    'recheck': async () => { await api.recheckDevices(); toast('Checking again', 'Give it a few seconds.'); },
    'goto-settings': () => { S.screen = 'settings'; render(); },
    'flickr-keypage': () => api.openExternal('https://www.flickr.com/services/apps/create/apply/'),
    'flickr-privacy': (k) => save({ flickrPrivacy: k }),
    'eject': async () => {
      S.ejected = 'working'; render();
      try { await api.ejectSource(); S.ejected = 'done'; toast('Card ejected', 'Safe to remove the card.'); }
      catch (e) { S.ejected = cleanError(e); }
      render();
    },
    'copy-links': async () => {
      const links = S.flickrLinks || [];
      await api.copyText(links.map((l) => (links.length > 1 ? `${l.title}: ${l.url}` : l.url)).join('\n'));
      toast('Link copied', 'Paste it in a text, email or post.');
    },
    'copy-history-links': async (id) => {
      const h = S.history.find((x) => x.id === id);
      const links = (h && h.flickrLinks) || [];
      await api.copyText(links.map((l) => (links.length > 1 ? `${l.title}: ${l.url}` : l.url)).join('\n'));
      toast('Link copied', 'Paste it in a text, email or post.');
    },
    'update-check': async () => { S.update = await api.updateCheck(); render(); },
    'update-install': () => api.updateInstall(),
    'update-download': () => api.updateDownload(),
    'cloud-toggle': (svc) => save({ cloudOn: Object.assign({}, S.settings.cloudOn, { [svc]: !(S.settings.cloudOn || {})[svc] }) }),
    'cloud-keypage': (svc) => api.cloudKeyPage(svc),
    'cloud-help': (svc) => api.cloudHelp(svc),
    'cloud-stop': (svc) => api.cloudCancel(svc),
    'cloud-restart': (svc) => { const f = form(svc); f.step = ''; f.code = ''; render(); },
    'cloud-disconnect': async (svc) => {
      if (!confirm(`Disconnect ${cloudName(svc)}? Photos already uploaded stay there.`)) return;
      S.settings = await api.cloudDisconnect(svc); render();
    },
    'cloud-connect': async (svc) => {
      const f = form(svc);
      f.busy = true; render();
      try {
        if (svc === 'smugmug') { await api.smugBegin(f.key, f.secret); f.step = 'code'; }
        else {
          S.settings = await api.cloudConnect(svc, f.key, f.secret);
          f.key = ''; f.secret = '';
          toast(`${cloudName(svc)} connected`, cloudInfo(svc).account ? `Signed in as ${cloudInfo(svc).account}` : 'Ready to upload');
        }
      } catch (e) { toast(`Could not connect ${cloudName(svc)}`, cleanError(e), false); }
      f.busy = false; render();
    },
    'smug-finish': async () => {
      const f = form('smugmug');
      f.busy = true; render();
      try {
        S.settings = await api.smugFinish(f.code);
        f.step = ''; f.code = ''; f.key = ''; f.secret = '';
        toast('SmugMug connected', cloudInfo('smugmug').account ? `Signed in as ${cloudInfo('smugmug').account}` : 'Ready to upload');
      } catch (e) { toast('SmugMug sign-in failed', cleanError(e), false); }
      f.busy = false; render();
    },
    'cloud-history': async (arg) => {
      const [svc, id] = String(arg).split('|');
      try { const r = await api.cloudUploadHistory(svc, id); toast(`Uploading to ${r.name}`, `${fmtNum(r.total)} photos from ${r.folders.join(', ')}. Ones already there are skipped.`); }
      catch (e) { toast(`Could not upload to ${cloudName(svc)}`, cleanError(e), false); }
    },
    'cloud-folder': async (svc) => {
      try { const r = await api.cloudUploadFolder(svc); if (r) toast(`Uploading to ${r.name}`, `${fmtNum(r.total)} photos from ${r.folders.join(', ')}. Ones already there are skipped.`); }
      catch (e) { toast(`Could not upload to ${cloudName(svc)}`, cleanError(e), false); }
    },
    'flickr-stop': () => api.flickrCancel(),
    'flickr-restart': () => { S.flickrStep = ''; S.flickrCode = ''; render(); },
    'flickr-disconnect': async () => {
      if (!confirm('Disconnect Flickr? Photos already on Flickr stay there.')) return;
      S.settings = await api.flickrDisconnect(); render();
    },
    'flickr-begin': async () => {
      S.flickrBusy = true; render();
      try { await api.flickrBegin(S.flickrKey, S.flickrSecret); S.flickrStep = 'code'; }
      catch (e) { toast('Could not connect to Flickr', cleanError(e), false); }
      S.flickrBusy = false; render();
    },
    'flickr-finish': async () => {
      S.flickrBusy = true; render();
      try {
        S.settings = await api.flickrFinish(S.flickrCode);
        S.flickrStep = ''; S.flickrCode = ''; S.flickrKey = ''; S.flickrSecret = '';
        toast('Flickr connected', `Signed in as ${S.settings.flickr.username || 'your account'}`);
      } catch (e) { toast('Flickr sign-in failed', cleanError(e), false); }
      S.flickrBusy = false; render();
    }
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    e.stopPropagation();
    if (el.tagName === 'A') e.preventDefault();
    const fn = actions[el.dataset.act];
    if (fn) fn(el.dataset.arg);
  });

  let changeTimer = null;
  document.addEventListener('input', (e) => {
    const el = e.target;
    const kind = el.dataset && el.dataset.change;
    if (!kind) return;
    if (kind === 'draft') { S.draft = el.value; return; }
    if (kind === 'flickr-key') { S.flickrKey = el.value.trim(); return; }
    if (kind === 'flickr-secret') { S.flickrSecret = el.value.trim(); return; }
    if (kind === 'flickr-code') { S.flickrCode = el.value.trim(); return; }
    if (kind === 'flickr-desc') {
      S.settings.flickrDescriptions = Object.assign({}, S.settings.flickrDescriptions, { [el.dataset.arg]: el.value });
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => api.setSettings({ flickrDescriptions: S.settings.flickrDescriptions }), 500);
      return;
    }
    if (kind === 'cloud-key') { form(el.dataset.arg).key = el.value.trim(); return; }
    if (kind === 'cloud-secret') { form(el.dataset.arg).secret = el.value.trim(); return; }
    if (kind === 'cloud-code') { form(el.dataset.arg).code = el.value.trim(); return; }
    if (kind === 'thumb') { S.settings.thumbSize = Number(el.value); render(); clearTimeout(changeTimer); changeTimer = setTimeout(() => api.setSettings({ thumbSize: S.settings.thumbSize }), 400); return; }
    clearTimeout(changeTimer);
    changeTimer = setTimeout(async () => {
      if (kind === 'nick') S.settings = await api.setSettings({ cameraNicknames: Object.assign({}, S.settings.cameraNicknames, { [el.dataset.arg]: el.value.trim() }) });
      if (kind === 'custom') {
        S.settings = await api.setSettings({ customPattern: el.value });
        render();
        const again = document.querySelector('[data-change="custom"]');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      }
    }, 350);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'new-cat') actions['save-add']();
    if (e.key === 'Escape' && S.adding) actions['cancel-add']();
  });

  document.getElementById('nav-import').onclick = () => { S.screen = 'import'; render(); };
  document.getElementById('nav-history').onclick = () => { S.screen = 'history'; render(); };
  document.getElementById('nav-settings').onclick = () => { S.screen = 'settings'; render(); };

  api.on('sources', (list) => {
    const before = new Set(S.sources.map((s) => s.id));
    S.sources = list;
    const added = list.filter((s) => !before.has(s.id));
    if (S.view === 'waiting' && S.screen === 'import' && added.length) { openSource(added[0].id); return; }
    const gone = S.sourceId && !list.some((s) => s.id === S.sourceId);
    if (gone && ['pick', 'loading', 'done'].includes(S.view)) { S.view = 'waiting'; S.scan = null; S.error = ''; S.sourceId = null; }
    if (S.screen !== 'settings' || added.length) render();
  });
  api.on('scan-progress', (p) => { S.scanCount = p.count; if (S.view === 'loading') render(); });
  api.on('import-started', (p) => {
    S.importEvents = p.events.map((f) => ({ category: f.category, folder: f.folder, path: f.path }));
    S.progress = { done: 0, total: p.total, perEvent: p.events.map(() => 0), perEventTotal: p.events.map((e) => e.files || 1), file: '' };
    S.eventTotalsPending = true;
    render();
  });
  api.on('import-progress', (p) => {
    if (!S.progress) return;
    S.progress.done = p.done; S.progress.total = p.total; S.progress.file = p.file;
    if (p.eventIndex != null) S.progress.perEvent[p.eventIndex] = (S.progress.perEvent[p.eventIndex] || 0) + 1;
    if (S.view === 'importing' && S.screen === 'import') render();
  });
  api.on('thumbs', (batch) => {
    Object.assign(S.thumbs, batch);
    if (S.view !== 'pick' || S.screen !== 'import') return;
    for (const [key, url] of Object.entries(batch)) {
      const el = document.querySelector(`.tile[data-key="${CSS.escape(key)}"]`);
      if (!el) continue;
      el.classList.add('has-thumb');
      el.style.background = `url('${url}') center/cover, ${el.style.backgroundColor || 'transparent'}`;
    }
  });
  api.on('flickr-progress', (p) => {
    S.flickr = p;
    if (((S.view === 'done' || S.view === 'waiting') && S.screen === 'import') || S.screen === 'history') render();
  });
  api.on('ejected', (p) => {
    S.ejected = p.ok ? 'done' : (p.message || 'Could not eject the card.');
    if (S.result) S.result.autoEject = false;
    toast(p.ok ? 'Card ejected' : 'Card not ejected', p.ok ? 'Safe to remove the card.' : S.ejected, p.ok);
    render();
  });
  api.on('flickr-links', (p) => {
    S.flickrLinks = p.links; S.flickrCopied = p.copied;
    if (p.copied) toast('Flickr album link copied', 'Paste it in a text, email or post.');
    if (S.view === 'done' && S.screen === 'import') render();
  });
  api.on('update-state', (u) => {
    S.update = u;
    renderUpdateBar();
    if (S.screen === 'settings') render();
  });
  api.on('cloud-progress', (p) => {
    if (!p || !p.svc) return;
    S.cloud[p.svc] = p;
    if (((S.view === 'done' || S.view === 'waiting') && S.screen === 'import') || S.screen === 'history') render();
  });
  api.on('devices', (list) => {
    S.devices = list || [];
    if (S.screen === 'settings' || (S.screen === 'import' && S.view === 'waiting')) render();
  });
  api.on('history', (h) => { S.history = h; if (S.screen === 'history') render(); });

  api.state().then((st) => {
    S.flickr = st.flickrProgress;
    S.cloud = Object.assign({}, st.cloudProgress);
    S.update = st.update;
    if (st.justUpdated) setTimeout(() => toast(`Updated to CapturePace ${st.justUpdated}`, 'The update installed by itself. Your settings and history are all here.'), 800);
    Object.assign(S, { settings: st.settings, history: st.history, sources: st.sources, datePresets: st.datePresets, version: 'v' + st.version, platform: st.platform, helperAvailable: st.helperAvailable });
    document.getElementById('version').textContent = S.version;
    api.devices().then((d) => { S.devices = d || []; if (S.screen === 'settings' || S.view === 'waiting') render(); });
    if (S.sources.length === 1) openSource(S.sources[0].id); else render();
  });
})();

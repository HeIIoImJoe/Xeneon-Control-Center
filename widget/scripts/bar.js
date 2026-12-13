// The top bar: a panel setting (not a tile) that shows chosen small parts in one pill or strip, fixed while the pages
// swipe. Parts come from a shared registry that any script, and plugins, can add to.
//
// ---------- How to add a bar part (for every app, now and later) ----------
// In the script that owns the app, after its tiles:
//
//   barPart('myapp', {
//     label: 'My app status',  // its name in the editor's Top bar page, under "Add a part"
//     group: 'My app',         // the section it sits in: the same names as Add a tile (tiles.js CATALOG_GROUPS)
//     icon: 'bolt',            // an icon name from core.js ICONS
//     cells: 3,                // how wide it is, in panel cells (the pill is as wide as its parts)
//     fields: [['key', 'Label', 'check']],  // its own settings, as editor field() rows (optional)
//     render(node, part) {     // build into node; part holds its settings
//       const text = h('span.bpText');
//       node.append(text);
//       return (d) => {        // called with S.data whenever it changes: read what it needs from d here,
//         setText(text, ...);  // so the companion keeps sending it
//         node.hidden = !...;  // hide when the app is missing or there is nothing to show
//       };
//     },
//     tap(part) { ... }        // optional: a tap on the part (not on its own buttons)
//   });
//
// An app whose tile already has a compact summary can register in one line:
//   barSummaryPart('myapp', 'myTileType', { group: 'My app' });
// Plugins declare "barParts" in their manifest; plugins.js registers them (see PLUGIN-SDK.md).
// A part should never write to a device unless the owner taps it, and never show personal details (tracking codes...).

const BAR_PARTS = {};
function barPart(kind, def) { BAR_PARTS[kind] = { cells: 3, group: 'Other', icon: 'star', fields: [], ...def, kind }; }

// From a tile type's compact summary: an icon and the summary, hidden while it has nothing to say; a tap opens the full tile.
function barSummaryPart(kind, type, extra) {
  const c = TYPES[type] && TYPES[type].compact;
  if (!c || !c.summary) return;
  const quiet = (extra && extra.quiet) || [];
  barPart(kind, {
    label: c.label, icon: c.icon, ...extra,
    render(node, x) {
      const t = { ...x, id: 'bar-' + x.id, type }, text = h('span.bpText');
      node.append(icon((extra && extra.icon) || c.icon), text);
      return (d) => {
        let s = '';
        try { s = c.summary(d, t) || ''; } catch (e) { s = ''; }
        setText(text, s);
        node.hidden = !s || quiet.includes(s);
      };
    },
    tap: (x) => openTileSheet({ ...x, id: 'bar-' + x.id, type })
  });
}

/* ---------- The bar's setting ---------- */

// panel().bar = { on, shape: 'wrap' | 'pill' | 'strip', rows: 1 | 2, parts: [{ id, kind, ...settings }] }.
// wrap: a pill the page's tiles fit around; pill: a pill in a row of its own; strip: the whole width.
const barShape = (p) => { const b = (p || panel()).bar || {}; return b.shape || (b.wrap === false ? 'strip' : 'wrap'); };
const barParts = () => (((panel() && panel().bar) || {}).parts || []).filter((x) => BAR_PARTS[x.kind]);
// The pill's width in cells: its parts' widths, at least 2, at most the panel.
function barCells() {
  const cols = Math.round(panel().w / CELL);
  // A part not registered yet (a plugin still loading) counts at the usual width, so the pill does not jump later.
  const parts = (((panel() && panel().bar) || {}).parts || []);
  if (panel().bar && panel().bar.width) return clamp(panel().bar.width, 2, cols); // set by hand on the Top bar page
  return clamp(parts.reduce((n, x) => n + ((BAR_PARTS[x.kind] && BAR_PARTS[x.kind].cells) || 3), 0), 2, cols);
}

// One part, built and wired to update with the rest of the panel.
function barPartNode(x, onRun) {
  const def = BAR_PARTS[x.kind], node = h('div.bpPart.bp-' + x.kind);
  if (def.tap) {
    node.classList.add('bpTap');
    node.addEventListener('click', (e) => { if (!S.editing && !e.target.closest('button')) def.tap(x); });
  }
  try {
    const run = watch(() => def.render(node, x));
    if (run) { onRun(run); watch(() => run(S.data)); }
  } catch (e) { console.error(e); node.hidden = true; }
  return node;
}

function barPill(parts, onRun) {
  const pill = h('div.tpPill.barPill');
  for (const x of parts) pill.append(barPartNode(x, onRun));
  return pill;
}

// Draws the bar into #topbar (core.js drawTopBar has sized it): returns nothing; its parts update with the tiles.
function drawBarParts(bar, size, onRun) {
  const shape = barShape(), w = shape === 'strip' ? size.cols : barCells();
  const holder = h('div.barHolder.shape-' + shape + ((panel().bar || {}).width ? '.fixedWidth' : ''));
  // It spans the whole bar, so the pill sits exactly in the middle of the screen however wide its parts make it;
  // the tiles under it are found by measuring it (core.js watchBarSpan).
  put(holder, { x: 0, y: 0, w: size.cols, h: size.rows });
  const pill = barPill(barParts(), onRun);
  // A width set by hand is in cells, as wide as that many tiles side by side.
  if (shape !== 'strip' && (panel().bar || {}).width) pill.style.width = 'calc(' + w + ' * (100% + var(--gap)) / ' + size.cols + ' - var(--gap))';
  holder.append(pill);
  // While editing, a tap on the bar opens its page instead of working its parts.
  if (S.editing) holder.querySelector('.barPill').append(h('div.cover.barCover', { onclick: () => openTopBar() }));
  bar.replaceChildren(holder);
}

/* ---------- Older layouts: the top bar pill tile and tiles in the bar ---------- */

// A panel whose bar held a "Top bar pill" tile gets those parts as its setting; other tiles that were in the bar go back
// to the first page. The pill's tile type stays registered (idle.js), so old packs still load.
function migrateBar(config) {
  for (const p of Object.values((config && config.panels) || {})) {
    if (!p || !Array.isArray(p.tiles)) continue;
    const inBar = p.tiles.filter((t) => t.bar && !t.parent);
    if (!inBar.length && (!p.bar || p.bar.parts)) continue;
    p.bar = p.bar || { on: false };
    if (!p.bar.parts) {
      const parts = [];
      const add = (kind, extra) => parts.push({ id: 'p' + Math.random().toString(36).slice(2, 8), kind, ...extra });
      for (const t of inBar.filter((x) => x.type === 'topPill')) {
        add('time', t.hour12 ? { hour12: true } : {});
        if (!t.noDate) add('date');
        if (t.city) add('weather', { city: t.city, ...(t.fahrenheit ? { fahrenheit: true } : {}) });
        if (!t.noMusic) add('music', t.from ? { from: t.from } : {});
      }
      p.bar.parts = parts.length ? parts : [{ id: 'p1', kind: 'time' }, { id: 'p2', kind: 'date' }, { id: 'p3', kind: 'music' }];
    }
    if (!p.bar.shape) p.bar.shape = p.bar.wrap === false ? 'strip' : 'wrap';
    delete p.bar.wrap;
    p.tiles = p.tiles.filter((t) => !(t.bar && t.type === 'topPill'));
    for (const t of p.tiles) if (t.bar) { delete t.bar; delete t.x; delete t.y; delete t.page; }
  }
}

/* ---------- Built-in parts: everyday, music, readings, network, timers ---------- */

barPart('time', { label: 'Time', group: 'Everyday', icon: 'clock', cells: 2, fields: [['hour12', '12-hour clock', 'check']],
  render(node, x) { const t = h('b.tpTime'); node.append(t); return () => setText(t, timeText(x.hour12)); } });

barPart('date', { label: 'Date', group: 'Everyday', icon: 'calendar', cells: 2,
  render(node) { const t = h('span.tpDate'); node.append(t); return () => setText(t, dateText()); } });

barPart('weather', { label: 'Weather', group: 'Everyday', icon: 'weather', cells: 2,
  fields: [['city', 'Town or city', 'text'], ['fahrenheit', 'Fahrenheit', 'check']],
  render(node, x) {
    const sky = h('span.tpSky'), temp = h('b.tpTemp');
    node.classList.add('tpWeather');
    node.append(sky, temp);
    return () => {
      node.hidden = !x.city;
      if (!x.city) return;
      const w = weather(x.city, x.fahrenheit);
      setText(sky, w.icon || '');
      setText(temp, w.now);
    };
  } });

barPart('timer', { label: 'Running timer', group: 'Everyday', icon: 'timer', cells: 2,
  render(node) {
    const t = h('b.tpTime');
    node.append(icon('timer'), t);
    return () => {
      // The soonest timer running on any timer tile (tiles.js keeps them as timer:<tile id>).
      let end = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith('timer:')) continue;
        try { const v = JSON.parse(localStorage.getItem(k)); if (v && v.end > Date.now() && (!end || v.end < end)) end = v.end; } catch (e) { /* not a timer */ }
      }
      node.hidden = !end;
      if (end) setText(t, clock(Math.ceil((end - Date.now()) / 1000)));
    };
  } });

barPart('music', { label: 'Now playing, with controls', group: 'Windows audio and media', icon: 'music', cells: 6,
  fields: [['from', 'Music from', 'select', () => [['', 'Anything playing in Windows'], ['ytm', 'YouTube Music'], ['spotify', 'Spotify']]], ['noArt', 'Hide the album art', 'check']],
  render(node, x) {
    const service = PLAYER_SERVICE[x.from || ''];
    const art = h('img.tpArt', { alt: '' }), song = h('span.tpSong'), who = h('span.tpWho');
    const play = press('play', 'Play or pause', () => act(service, 'toggle'));
    node.classList.add('tpMusic');
    node.append(...(x.noArt ? [] : [art]), h('span.tpWords', null, song, who),
      h('span.tpControls', null, press('previous', 'Previous', () => act(service, 'previous')), play, press('next', 'Next', () => act(service, 'next'))));
    const showArt = artFollower(art, service);
    return (d) => {
      const m = playingNow(d, x.from);
      node.hidden = !m;
      if (!m) return;
      setText(song, m.title);
      setText(who, m.artist || '');
      setIcon(play.firstChild, m.playing ? 'pause' : 'play');
      if (!x.noArt) showArt(m);
    };
  } });

const barReadingChoices = () => Object.values(metrics()).sort((a, b) => a.name.localeCompare(b.name)).map((m) => [m.id, m.name]);
barPart('reading', { label: 'A reading (CPU, GPU, memory, temperatures, FPS...)', group: 'Windows system tools', icon: 'gauge', cells: 2,
  fields: [['metric', 'Reading', 'select', barReadingChoices], ['short', 'Short name (empty: none)', 'text']],
  render(node, x) {
    const name = h('span.tpDate'), value = h('b.tpTime');
    node.append(name, value);
    setText(name, x.short || '');
    return () => {
      const m = x.metric && metrics()[x.metric];
      node.hidden = !m;
      if (!m) return;
      const [v, unit] = reading(m, {});
      setText(value, v + unit);
      node.dataset.sev = readingSeverity(m) || '';
    };
  } });

barPart('network', { label: 'Network: ping and speed', group: 'Windows system tools', icon: 'ethernet', cells: 3,
  fields: [['noPing', 'Hide the ping', 'check'], ['noSpeed', 'Hide the speeds', 'check']],
  render(node, x) {
    const text = h('span.bpText');
    node.append(icon('ethernet'), text);
    return () => {
      const all = metrics(), out = [];
      const say = (m, mark) => { if (m) { const [v, unit] = reading(m, {}); out.push(mark + v + ' ' + unit); } };
      if (!x.noPing) say(all.ping, '');
      if (!x.noSpeed) { say(all.down, '↓'); say(all.up, '↑'); }
      setText(text, out.join('  '));
      node.hidden = !out.length;
    };
  } });

/* ---------- The editor's Top bar page ---------- */

const BAR_SHAPES = [['wrap', 'A pill: only the tiles under it get shorter'], ['pill', 'A pill: the whole top row starts below it'], ['strip', 'A full-width strip']];

function openTopBar() {
  if (typeof openDrawer !== 'function') return;
  openDrawer('Top bar', (body) => {
    const p = panel();
    const bar = p.bar = p.bar || { on: false };
    if (!bar.parts) bar.parts = [];
    if (!bar.shape) bar.shape = barShape(p);
    const look = { on: !!bar.on, shape: bar.shape, height: bar.height || barHeight() || 44, width: bar.width || 0 };
    body.append(section('Top bar', 'A row of small parts above the pages: it stays put while they swipe'));
    body.append(field(look, ['on', 'Show the top bar', 'check'], () => {
      bar.on = look.on;
      if (bar.on && !bar.parts.length) bar.parts = [{ id: newId(), kind: 'time' }, { id: newId(), kind: 'date' }, { id: newId(), kind: 'music' }];
      commit();
    }));
    if (!bar.on) return;
    if (!barRows()) body.append(h('p.sub', null, 'This screen is too short for the top bar, so it is hidden here.'));
    body.append(
      field(look, ['shape', 'Shape', 'select', () => BAR_SHAPES], () => { bar.shape = look.shape; commit(); }),
      field(look, ['height', 'Height (pixels)', 'range', [30, 120]], () => { bar.height = look.height; commit(); }),
      ...(look.shape === 'strip' ? [] : [field(look, ['width', 'Width in cells (0: fit its parts)', 'range', [0, Math.round(p.w / CELL)]], () => { if (look.width >= 2) bar.width = look.width; else { delete bar.width; look.width = 0; } commit(); })]));

    // A preview of the bar as it is now.
    body.append(section('Parts', 'Drag ≡ to change the order. Tap a part for its settings.'));
    const preview = h('div.barPreview');
    preview.append(barPill(barParts(), () => {}));
    body.append(preview);

    const list = h('div.barParts');
    bar.parts.forEach((x, i) => {
      const def = BAR_PARTS[x.kind];
      const open = S.barOpen === x.id;
      const grip = h('button.round.barGrip', { 'aria-label': 'Drag to move' }, '≡');
      const row = h('div.barPartRow' + (open ? '.open' : ''), null,
        grip,
        h('button.barPartName', { onclick: () => { S.barOpen = open ? null : x.id; drawer(); } },
          icon(def ? def.icon : 'warning'), h('span', null, def ? def.label : x.kind + ' (not available on this PC)')),
        press('trash', 'Remove', () => { bar.parts.splice(i, 1); commit(); drawer(); }));
      list.append(row);
      if (open && def && def.fields.length) {
        const form = h('div.barPartForm');
        for (const f of def.fields) { const node = field(x, f, () => { commit(); drawer(); }); if (node) form.append(node); }
        list.append(form);
      }
      barDragRow(grip, row, list, i, bar.parts);
    });
    if (!bar.parts.length) list.append(h('p.sub', null, 'No parts yet: add some below.'));
    body.append(list);

    // Add a part, grouped like Add a tile.
    body.append(section('Add a part'));
    const known = [...CATALOG_SECTIONS, ...CATALOG_GROUPS].map((g) => g[0]);
    const defs = Object.values(BAR_PARTS);
    const groups = [...new Set([...known, ...defs.map((d) => d.group)])].filter((g) => defs.some((d) => d.group === g));
    for (const g of groups) {
      body.append(h('div.field.wide.addGroup', null, h('span.catalogHead', null, h('b', null, g)), h('div.catalog', null,
        defs.filter((d) => d.group === g).map((d) => h('button', { onclick: () => {
          const x = { id: newId(), kind: d.kind };
          bar.parts.push(x);
          if (d.fields.length) S.barOpen = x.id;
          commit();
          drawer();
        } }, icon(d.icon), h('span', null, d.label))))));
    }
  });
}

// Dragging a part's grip up or down moves it in the list.
function barDragRow(grip, row, list, index, parts) {
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { grip.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
    const rows = [...list.querySelectorAll('.barPartRow')];
    let to = index;
    row.classList.add('moving');
    const move = (m) => {
      row.style.transform = 'translateY(' + (m.clientY - e.clientY) + 'px)';
      to = rows.findIndex((r) => { const b = r.getBoundingClientRect(); return m.clientY < b.top + b.height / 2; });
      if (to < 0) to = rows.length - 1;
      else if (to > index) to--;
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      row.classList.remove('moving');
      row.style.transform = '';
      if (to !== index) { parts.splice(to, 0, parts.splice(index, 1)[0]); commit(); }
      drawer();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
}

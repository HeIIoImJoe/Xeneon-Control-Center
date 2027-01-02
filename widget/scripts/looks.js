// Customise: each tile's own look and behaviour, on top of the theme. Everything lives on the tile in the layout
// (t.custom, t.act, and the older t.color, t.bg and t.textSize), so it survives updates and goes with export and import.
//
//   t.custom = { bg: 'solid'|'gradient'|'glass'|'image'|'none', bg2, pic: { slot, at }, dim, radius, density: 'compact'|'roomy',
//              icons: 'accent'|'soft'|'bold'|'boxed'|'hidden', variant, hide: [part], order: [part] }
//   t.act  = { refresh: seconds, tap: 'full'|'popout'|'none', hold: 'full'|'popout'|'customise'|'settings' }
//
// A tile with neither costs nothing: tileNode (core.js) calls tileLook only when one is set. The look is drawn with
// inline variables and data-* attributes on the tile itself (styles/looks.css), plus one shared <style> for the fields
// a tile hides or reorders, so it goes wherever the tile is drawn: the page, the full-size sheet and pop-out windows.
//
// ---------- For each app (add a line here when an app gains a tile) ----------
// LOOK_TYPES[type] = { variants: [[id, label]], parts: [[key, label, selector, orderable]] }
//   variants: extra layouts drawn by looks.css (.tile[data-variant=id]). A type's own "Show as" select (fields 'style',
//             'layout', 'view' or 'show') is offered under Layout as well, so those need no entry here.
//   parts:    things a person may hide, and, when orderable (flex siblings), move up or down. selector is relative to
//             the tile ("> .top" = a direct child). "Title row" (> .top) is offered on every tile that has one.
// LOOK_ADDINS[type] = keyboard add-in ids (companion OverlayAddins) that show the same app on the Centerpiece.

const LOOK_BGS = [['', 'Theme'], ['solid', 'Solid'], ['gradient', 'Gradient'], ['glass', 'Glass'], ['image', 'Picture'], ['none', 'None']];
const LOOK_RADII = [['', 'Theme'], [0, 'Square'], [8, 'Slight'], [18, 'Round'], [30, 'Rounder']];
const LOOK_DENSITY = [['compact', 'Compact'], ['', 'Normal'], ['roomy', 'Roomy']];
const LOOK_TEXT = [['small', 'Smaller'], ['', 'Normal'], ['large', 'Larger'], ['huge', 'Largest']];
const LOOK_ICONS = [['', 'Theme'], ['accent', 'Accent colour'], ['soft', 'Soft'], ['bold', 'Bold'], ['boxed', 'Boxed'], ['hidden', 'Hidden']];
// Slower only: a tile can't redraw faster than its service sends. Slower saves a little power on busy tiles.
const LOOK_REFRESH = [['', 'Live'], [2, '2 s'], [5, '5 s'], [15, '15 s'], [60, '1 min']];
const LOOK_TAP = [['', 'Its own buttons'], ['full', 'Open full size'], ['popout', 'Pop out'], ['quick', 'Quick menu'], ['none', 'Nothing']];
const LOOK_HOLD = [['', 'Nothing'], ['full', 'Open full size'], ['popout', 'Pop out'], ['quick', 'Quick menu'], ['customise', 'Customise'], ['settings', 'Tile settings']];
const LOOK_COPY = ['color', 'bg', 'textSize'];
// Tiles that keep time with each redraw, and folders: a slower refresh would only make them wrong.
const LOOK_TIMED = new Set(['folder', 'clock', 'worldclock', 'timer', 'stopwatch', 'countdown']); // the older keys that are part of a tile's look
// Tiles drawn in the preview as a plain card: they would start a second player, camera or plugin.
const LOOK_NO_PREVIEW = new Set(['plugin', 'streamsplayer', 'cameras', 'bambuCam', 'clip', 'nvidia', 'moments']);

const LOOK_PRESS = {
  variants: [['', 'Icon and name'], ['iconOnly', 'Icon only'], ['nameOnly', 'Name only']],
  parts: [['state', 'On or off line', '.press .words > .sub']]
};
const LOOK_TYPES = {
  media: {
    variants: [['', 'Art and text'], ['art', 'Art only'], ['minimal', 'Minimal']],
    parts: [['art', 'Album art', '> .art'], ['artist', 'Artist', '.info > .sub'], ['seek', 'Seek bar', '> .seek'], ['times', 'Times', '.seek .times'], ['controls', 'Buttons', '> .controls'], ['queue', 'Up next', '> .queue']]
  },
  weather: {
    variants: [['', 'Full'], ['now', 'Now only'], ['big', 'Big temperature']],
    parts: [['sky', 'Sky effects', '> .skyFx'], ['words', 'Conditions', '.weatherText > span:nth-of-type(1)'], ['range', 'High and low', '.weatherText > span:nth-of-type(2)'],
      ['hours', 'Next hours', '> .forecast.hours', true], ['days', 'Next days', '> .forecast:not(.hours)', true]]
  },
  clock: { parts: [['date', 'Date', '> .sub'], ['secs', 'Seconds', '.secs']] },
  sensor: { parts: [['title', 'Title', '> .label'], ['names', 'Reading names', '.reading > .sub'], ['units', 'Units', '.reading small'], ['stats', 'Low, average, high', '.graphStats']] },
  calendarNext: { parts: [['after', 'What comes after', '.calAfter']] },
  toggle: LOOK_PRESS, button: LOOK_PRESS, folder: { variants: LOOK_PRESS.variants, parts: [['count', 'Tile count', '.press > .sub']] },
  capbutton: LOOK_PRESS, obsbutton: LOOK_PRESS, menu: { variants: LOOK_PRESS.variants },
  issTracker: { parts: [['home', 'Location button', '.top > .wmHomeBtn'], ['crew', 'Crew button', '.top > .issCrew'], ['stats', 'Speed and height', '.issStats'], ['pass', 'Next pass', '.issPass'], ['zoom', 'Zoom buttons', '.wmZoom']] },
  liveQuakes: { parts: [['home', 'Location button', '.top > .wmHomeBtn'], ['legend', 'Age key', '.quLegend'], ['zoom', 'Zoom buttons', '.wmZoom'], ['side', 'Biggest and count', '.quSide'], ['ticker', 'Ticker', '> .quTicker']] },
  worldwatch: { parts: [['status', 'Last updated', '.top > .sub'], ['legend', 'Key', '.wwLegend'], ['zoom', 'Zoom buttons', '.wmZoom'], ['timeline', 'Timeline', '.wwTimeline'], ['side', 'Counts and top stories', '.wwSide'], ['ticker', 'Ticker', '> .wwTicker']] }
};
const LOOK_ADDINS = {
  media: ['media'], clock: ['clock'], worldclock: ['clock'], timer: ['timer'], stopwatch: ['timer'], countdown: ['timer'], parcels: ['parcels'], discord: ['discord'],
  controllers: ['batteries'], buds: ['batteries'], webcam: ['webcam'], obs: ['obs'], obsscenes: ['obs'], obsstats: ['obs'], obsaudio: ['obs'], obsbutton: ['obs'], hass: ['hass'], hassroom: ['hass'], hasshouse: ['hassHouse'],
  calendar: ['calendar'], calendarNext: ['calendar'], calendarWeek: ['calendar'], streamslive: ['streams'], streamschat: ['streams'], puffco: ['puffco'], puffcoDabs: ['puffcoDabs'],
  whatsapp: ['whatsapp'], itstatus: ['it'], itmon: ['it'], railBoard: ['train'], tripTime: ['trip'], issTracker: ['issNow'], liveQuakes: ['quakeBig'], worldwatch: ['worldwatch'], speed: ['network'], top: ['monitors']
};
const LOOK_VARIANT_FIELDS = ['style', 'layout', 'view', 'show'];

/* ---------- Drawing a tile's look ---------- */

// Hidden and reordered fields: one rule set per tile id, written to a single <style> once per change.
const lookRules = new Map();
let lookRulesDirty = false;
function lookRule(id, text) {
  if ((lookRules.get(id) || '') === text) return;
  if (text) lookRules.set(id, text); else lookRules.delete(id);
  if (lookRulesDirty) return;
  lookRulesDirty = true;
  queueMicrotask(() => {
    lookRulesDirty = false;
    let el = document.getElementById('tileLooks');
    if (!el) { el = document.createElement('style'); el.id = 'tileLooks'; document.head.append(el); }
    el.textContent = [...lookRules.values()].join('\n');
  });
}
const lookParts = (t) => {
  const own = (LOOK_TYPES[t.type] && LOOK_TYPES[t.type].parts) || [];
  return [['title', 'Title row', '> .top', true], ...own.filter((p) => p[0] !== 'title')].concat(own.filter((p) => p[0] === 'title'));
};
function lookCss(t) {
  const l = t.custom || {}, hide = l.hide || [], order = l.order || [];
  if (!hide.length && !order.length) return '';
  const at = '[data-look="' + CSS.escape(t.id) + '"] ';
  const out = [];
  for (const [key, , sel, orderable] of lookParts(t)) {
    // Each part's selector is relative to the tile: a leading '>' is a direct child of it.
    const full = sel.split(',').map((s) => at + s.trim()).join(', ');
    if (hide.includes(key)) out.push(full + ' { display: none !important; }');
    else if (orderable && order.includes(key)) out.push(full + ' { order: ' + (order.indexOf(key) + 1) + '; }');
  }
  return out.join('\n');
}

// Pictures from the background library, fetched once with the key and kept as blob addresses.
const lookPics = new Map();
function lookPicture(pic) {
  if (!pic || !pic.slot) return Promise.resolve('');
  const key = pic.slot + '-' + (pic.at || 1);
  if (!lookPics.has(key)) lookPics.set(key, fetch(API.replace(/\/api$/, '') + '/media/background?slot=' + encodeURIComponent(pic.slot) + '&v=' + encodeURIComponent(pic.at || 1), { headers: { 'X-Key': window.CC_KEY || '' } })
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('HTTP ' + r.status)))).then((b) => URL.createObjectURL(b))
    .catch((e) => { lookPics.delete(key); if (typeof panelLog === 'function') panelLog('tile picture failed: ' + e.message); return ''; }));
  return lookPics.get(key);
}

// The look on one tile node. opts.noAct: draw only (the full-size sheet, the preview). Safe to call on any node.
function tileLook(t, node, opts) {
  // A popped-out tile's spot on the panel is a Put back card (popout.js): colours only, no layout or hidden parts.
  const away = typeof poppedOut === 'function' && poppedOut(t);
  const l = away ? { ...t.custom, variant: '', hide: [], order: [] } : t.custom || {}, s = node.style;
  if (l.radius !== undefined && l.radius !== '') s.setProperty('--radius', Number(l.radius) + 'px');
  if (l.density) node.dataset.density = l.density;
  if (l.icons) node.dataset.icons = l.icons;
  if (l.variant) node.dataset.variant = l.variant;
  if (l.bg) node.dataset.bgs = l.bg;
  const tile = t.bg || 'var(--tile)';
  // Its own colour: dimmer words and dividers follow its text colour, not the theme's (a dark tile in a light theme).
  if (t.bg && (l.bg === 'solid' || l.bg === 'gradient')) {
    s.setProperty('--muted', 'color-mix(in srgb, var(--text) 72%, transparent)');
    s.setProperty('--line', 'color-mix(in srgb, var(--text) 16%, transparent)');
  }
  if (l.bg === 'solid') s.background = 'color-mix(in srgb, ' + tile + ' var(--opacity), transparent)';
  else if (l.bg === 'gradient') {
    const two = l.bg2 || 'var(--accent)';
    s.background = 'linear-gradient(135deg, ' + tile + ', ' + two + ')';
  } else if (l.bg === 'glass') {
    s.background = 'color-mix(in srgb, ' + tile + ' 40%, transparent)';
    s.backdropFilter = 'blur(16px) saturate(1.3)';
    s.boxShadow = 'inset 0 1px 0 rgb(255 255 255 / 14%), inset 0 0 0 1px rgb(255 255 255 / 8%), 0 8px 24px rgb(0 0 0 / 22%)';
  } else if (l.bg === 'none') { s.background = 'transparent'; s.boxShadow = 'none'; s.border = '0'; s.backdropFilter = 'none'; }
  else if (l.bg === 'image') {
    // Darkened towards the bottom so the words stay readable; the dim is the person's own choice.
    const dim = clamp(Number(l.dim === undefined ? 45 : l.dim), 0, 85) / 100;
    s.setProperty('--text', '#fff');
    s.backgroundColor = 'rgb(0 0 0 / 50%)';
    lookPicture(l.pic).then((url) => {
      if (!url) return;
      s.backgroundImage = 'linear-gradient(rgb(0 0 0 / ' + (dim * 0.6).toFixed(2) + '), rgb(0 0 0 / ' + dim.toFixed(2) + ')), url("' + url + '")';
      s.backgroundSize = 'cover';
      s.backgroundPosition = 'center';
    });
  }
  const css = away ? '' : lookCss(t);
  if (css) node.dataset.look = t.id;
  lookRule(t.id, css);
  if (!away && (!opts || !opts.noAct)) lookActs(t, node);
}

// A slower refresh: the tile redraws at most once per chosen interval, with the latest data, and still tells the
// companion which services it reads in between (core.js SEEN), so they keep sending.
function lookRun(t, node, run) {
  const every = clamp(Number(t.act && t.act.refresh) || 0, 0, 60) * 1000;
  if (!every) return run;
  const reads = new Set();
  let last = 0, timer = 0;
  node.addEventListener('pointerdown', () => { last = 0; }, true); // a tap on it shows its result straight away
  const go = (d) => {
    last = Date.now();
    const seen = new Proxy(d, { get(o, k) { if (typeof k === 'string') reads.add(k); return o[k]; } });
    return run(seen);
  };
  return (d) => {
    if (!node.isConnected && last) return;
    if (!last || Date.now() - last >= every) return go(d);
    if (watching) for (const k of reads) SEEN.add(k);
    if (!timer) timer = setTimeout(() => { timer = 0; if (node.isConnected) watch(() => { try { go(S.data); } catch (e) { console.error(e); } }); }, every - (Date.now() - last));
  };
}

// What a tap and a long press do. Only tiles that changed them get listeners.
function lookActs(t, node) {
  const a = { ...(t.act || {}) };
  // In a pop-out window only "open full size", "quick menu" and "nothing" make sense; the rest belong to the panel.
  if (lookInPopout()) { if (a.tap === 'popout') delete a.tap; if (a.hold && !['full', 'quick'].includes(a.hold)) delete a.hold; }
  if (!a.tap && !a.hold) return;
  let held = 0, from = null, swallow = 0;
  const run = (what) => {
    if (what === 'full') openTileSheet(t, tileName(t));
    else if (what === 'popout') lookPopOut(t);
    else if (what === 'quick') openQuick();
    else if (what === 'customise') openCustomise(t);
    else if (what === 'settings') { S.editing = true; S.selected = t.id; layout(); openTile(t); }
  };
  if (a.hold) {
    const stop = () => { clearTimeout(held); held = 0; from = null; };
    node.addEventListener('pointerdown', (e) => {
      if (S.editing || e.button > 0) return;
      from = { x: e.clientX, y: e.clientY };
      held = setTimeout(() => { held = 0; from = null; swallow = Date.now(); run(a.hold); }, 600);
    });
    node.addEventListener('pointermove', (e) => { if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) stop(); });
    node.addEventListener('pointerup', stop);
    node.addEventListener('pointercancel', stop);
    node.addEventListener('contextmenu', (e) => {
      if (S.editing || byMouse()) return; // a mouse's right click opens the quick menu (quick.js)
      e.preventDefault();
      clearTimeout(held); held = 0; from = null;
      if (Date.now() - swallow < 800) return; // a touch long press: the timer already ran it
      swallow = Date.now(); run(a.hold);
    });
  }
  // Capture phase: a tap's own action replaces whatever was under the finger; a long press's release is not a tap.
  node.addEventListener('click', (e) => {
    if (S.editing) return;
    if (Date.now() - swallow < 800) { e.stopPropagation(); e.preventDefault(); return; }
    if (!a.tap) return;
    e.stopPropagation(); e.preventDefault();
    if (a.tap !== 'none') run(a.tap);
  }, true);
}

// Pop-out windows (popout.js): offered on the panel only, for tiles that can pop out. A pop-out window draws its tile
// with tileNode too, so the look goes with it; editing and popping out again stay with the panel.
const lookInPopout = () => typeof popout !== 'undefined' && !!popout;
const lookCanPopOut = (t) => typeof popoutSheet === 'function' && !lookInPopout() && (!t || typeof canPopOut !== 'function' || canPopOut(t));
function lookPopOut(t) {
  if (lookCanPopOut(t)) popoutSheet(t);
  else toast('This tile cannot pop out here.');
}

/* ---------- The Customise sheet ---------- */

const lookOf = (t) => t.custom || (t.custom = {});
const actOf = (t) => t.act || (t.act = {});
// Drops empty values, and the objects themselves once empty, so a reset tile is exactly as it was.
function lookTidy(t) {
  for (const k of ['custom', 'act']) {
    const o = t[k];
    if (!o) continue;
    for (const [key, v] of Object.entries(o)) if (v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length)) delete o[key];
    if (!Object.keys(o).length) delete t[k];
  }
}
function lookIsSet(t) { return !!(t.custom || t.act || LOOK_COPY.some((k) => t[k]) || t.simple); }

// The pixel size a tile is drawn at, from the page when it is showing there.
function lookSize(t) {
  const on = document.querySelector('#stage .tile[data-id="' + CSS.escape(t.id) + '"]');
  if (on && on.offsetWidth) return { w: on.offsetWidth, h: on.offsetHeight };
  const g = gridSize(), grid = $('grid'), gap = Number(theme().gap) || 0;
  const cw = (grid.offsetWidth - gap * (g.cols - 1)) / g.cols, ch = (grid.offsetHeight - gap * (g.rows - 1)) / g.rows;
  return { w: Math.round((t.w || 4) * cw + ((t.w || 4) - 1) * gap), h: Math.round((t.h || 3) * ch + ((t.h || 3) - 1) * gap) };
}

// A live copy of the tile, at its real size and scaled to fit the sheet.
function lookPreview(t) {
  const box = h('div.lookPreview'), size = lookSize(t);
  const node = h('div.tile.lookPreviewTile');
  Object.assign(node.style, { width: size.w + 'px', height: size.h + 'px' });
  if (t.color) { node.style.setProperty('--accent', t.color); node.style.setProperty('--ink', inkOn(t.color)); }
  if (t.bg) { node.style.setProperty('--tile', t.bg); node.style.setProperty('--text', inkOn(t.bg)); }
  // The preview gets its own id for its rules, so hiding a field there and on the page are the same rules.
  tileLook({ ...t, id: 'preview-' + t.id }, node, { noAct: true });
  const spot = { x: 0, y: 0, w: t.w || 4, h: t.h || 3 };
  // A YouTube Music tile showing its music video would start a second player: it gets the plain card too.
  const video = t.type === 'media' && t.from !== 'windows' && t.from !== 'spotify' && localStorage.getItem('video:' + t.id) === '1';
  if (LOOK_NO_PREVIEW.has(t.type) || !TYPES[t.type] || video) node.append(h('div.lookCard', null, icon((tileEntry(t) || [])[2] || 'apps'), h('b', null, t.label || tileName(t)), h('span.sub', null, 'Shown with your look on the page')));
  else {
    let run = null;
    try { run = watch(() => buildTile(t, node, spot)); } catch (e) { node.append(h('span.sub', null, 'No preview for this tile')); }
    if (run) {
      const live = (d) => { if (!node.isConnected) sheetUpdaters.delete(live); else run(d); };
      sheetUpdaters.add(live);
      try { watch(() => run(S.data)); } catch (e) { console.error(e); }
    }
  }
  node.inert = true; // a look, not a second set of buttons
  box.append(node);
  const fit = () => {
    const room = box.clientWidth || 360, scale = Math.min(1, room / size.w, 220 / size.h);
    node.style.transform = 'scale(' + scale.toFixed(3) + ')';
    box.style.height = Math.ceil(size.h * scale) + 'px';
  };
  requestAnimationFrame(fit);
  return box;
}

// A row of chip buttons for one setting. get() is the current value; set(v) stores it.
function lookChips(label, choices, get, set, note) {
  const now = get();
  return h('div.field.wide.lookRow', null, h('span', null, label), h('div.chips', null, choices.map(([v, name]) =>
    h('button' + (String(now === undefined || now === null ? '' : now) === String(v) ? '.on' : ''), { onclick: () => { set(v); } }, name))), note ? h('small.sub', null, note) : null);
}

let lookCopying = null; // the tile whose style is being copied, while the copy list shows
function openCustomise(tile) {
  const id = tile.id;
  lookCopying = null;
  openDrawer('Customise', (body) => {
    const t = panel().tiles.find((x) => x.id === id);
    if (!t) return body.append(h('p', null, 'This tile was removed.'));
    const done = () => { lookTidy(t); commit(); if (drawer) drawer(); };
    const L = (k, v) => { lookOf(t)[k] = v; done(); };
    const A = (k, v) => { actOf(t)[k] = v; done(); };
    if (lookCopying) return lookCopyView(t, body);
    body.append(h('div.field.wide.lookHead', null, h('b', null, t.label || tileName(t)), h('small.sub', null, tileApp(t))));
    body.append(lookPreview(t));
    body.append(h('div.field.wide', null, h('div.chips', null,
      h('button', { disabled: !lookIsSet(t), onclick: () => {
        delete t.custom; delete t.act; for (const k of LOOK_COPY) delete t[k]; delete t.simple;
        done(); toast('Back to the theme\'s look.');
      } }, icon('restart'), 'Reset to default'),
      h('button', { onclick: () => { lookCopying = { look: true, layout: false, to: new Set() }; drawer(); } }, icon('copy'), 'Copy style to other tiles'),
      S.editing ? null : h('button', { onclick: () => { S.editing = true; S.selected = t.id; layout(); openTile(t); } }, icon('edit'), 'Tile settings'))));

    const l = t.custom || {}, a = t.act || {};
    body.append(section('Look', 'On top of the theme: anything left on Theme follows the panel\'s look'));
    body.append(h('label.field.color', null, h('span', null, 'Accent colour'), h('div.lookColour', null,
      h('input', { type: 'color', value: t.color || lookVar('--accent'), onchange: (e) => { t.color = e.target.value; done(); } }),
      t.color ? h('button.pill', { onclick: () => { delete t.color; done(); } }, 'Theme') : null)));
    body.append(lookChips('Background', LOOK_BGS, () => l.bg || '', (v) => {
      // Solid with no colour of its own would look like the theme: start from the theme's tile colour.
      if ((v === 'solid' || v === 'gradient') && !t.bg) { t.bg = lookVar('--tile'); lookOf(t).bgAuto = true; }
      if (v !== 'solid' && v !== 'gradient' && (t.custom || {}).bgAuto) { delete t.bg; delete t.custom.bgAuto; }
      L('bg', v);
    }));
    if (l.bg === 'solid' || l.bg === 'gradient') body.append(h('label.field.color', null, h('span', null, l.bg === 'gradient' ? 'From' : 'Colour'),
      h('input', { type: 'color', value: t.bg || lookVar('--tile'), onchange: (e) => { t.bg = e.target.value; delete lookOf(t).bgAuto; done(); } })));
    if (l.bg === 'gradient') body.append(h('label.field.color', null, h('span', null, 'To'),
      h('input', { type: 'color', value: l.bg2 || lookVar('--accent'), onchange: (e) => L('bg2', e.target.value) })));
    if (l.bg === 'image') body.append(lookPictures(t, done), h('label.field.range', null, h('span', null, 'Darken the picture'),
      h('input', { type: 'range', min: 0, max: 85, value: l.dim === undefined ? 45 : l.dim, onchange: (e) => L('dim', Number(e.target.value)) })));
    body.append(lookChips('Corners', LOOK_RADII, () => (l.radius === undefined ? '' : l.radius), (v) => L('radius', v === '' ? '' : Number(v))));
    body.append(lookChips('Density', LOOK_DENSITY, () => l.density || '', (v) => L('density', v), 'Space between things inside the tile; the edges keep their room'));
    body.append(lookChips('Text size', LOOK_TEXT, () => t.textSize || '', (v) => { if (v) t.textSize = v; else delete t.textSize; done(); }));
    body.append(lookChips('Icons', LOOK_ICONS, () => l.icons || '', (v) => L('icons', v)));

    // Layout: the app's own "Show as" choices, then any drawn by looks.css.
    const type = TYPES[t.type] || { fields: [] }, own = (type.fields || []).filter((f) => LOOK_VARIANT_FIELDS.includes(f[0]) && f[2] === 'select' && (!f[4] || f[4](t)));
    const opts = (f) => (typeof f[3] === 'function' ? f[3](t) : f[3] || []); // a field's options: a list, or made by a function
    const variants = (LOOK_TYPES[t.type] && LOOK_TYPES[t.type].variants) || [];
    if (own.length || variants.length || type.extras) {
      body.append(section('Layout'));
      for (const f of own) body.append(lookChips(f[1], opts(f).map((c) => (Array.isArray(c) ? [c[0], String(c[1]).split(':')[0]] : [c, c])), () => t[f[0]] || ([].concat(opts(f)[0] || ''))[0], (v) => { t[f[0]] = v; done(); }));
      if (variants.length) body.append(lookChips(own.length ? 'Arrangement' : 'Show', variants, () => l.variant || '', (v) => L('variant', v)));
      if (type.extras) body.append(lookChips('When big', [['', 'Show extra detail'], [true, 'Keep it simple']], () => (t.simple ? true : ''), (v) => { if (v) t.simple = true; else delete t.simple; done(); }));
    }
    lookFieldsSection(t, body, done);
    lookBehaviour(t, body, a, A, done);
  });
}

// The theme's value of a variable, as a #rrggbb a colour input can take.
function lookVar(name) {
  const v = getComputedStyle($('stage') || document.documentElement).getPropertyValue(name).trim();
  const c = document.createElement('canvas').getContext('2d');
  c.fillStyle = '#000'; c.fillStyle = v || '#000';
  return /^#[0-9a-f]{6}$/i.test(c.fillStyle) ? c.fillStyle : '#333333';
}

// Pictures from the panel's background library (the Look page fills it).
function lookPictures(t, done) {
  const box = h('div.field.wide.lookPics', null, h('span', null, 'Picture'), h('p.sub', null, 'Loading...'));
  backgroundList().then((items) => {
    const pics = (items || []).filter((x) => x.slot && x.slot[0] !== 'v');
    if (!pics.length) return box.lastChild.replaceWith(h('p.sub', { style: { whiteSpace: 'normal' } }, 'Add a picture to the background library under Look first.'));
    const now = (t.custom || {}).pic || {};
    box.lastChild.replaceWith(h('div.lookPicRow', null, pics.map((p) => {
      const b = h('button.lookPic' + (now.slot === p.slot ? '.on' : ''), { 'aria-label': p.name || 'Picture', onclick: () => { lookOf(t).pic = { slot: p.slot, at: p.at }; done(); } });
      lookPicture({ slot: p.slot, at: p.at }).then((url) => { if (url) b.style.backgroundImage = 'url("' + url + '")'; });
      return b;
    })));
  }, () => box.lastChild.replaceWith(h('p.sub', null, 'The background library could not be read.')));
  return box;
}

// What shows, and in what order: parts this tile really has (checked on the preview), each with a switch and arrows.
function lookFieldsSection(t, body, done) {
  const probe = body.querySelector('.lookPreviewTile');
  const has = (sel) => { try { return !!probe && sel.split(',').some((s) => probe.querySelector(':scope ' + s.trim())); } catch (e) { return false; } };
  const l = t.custom || {}, hide = l.hide || [];
  const parts = lookParts(t).filter(([key, , sel]) => hide.includes(key) || has(sel));
  if (!parts.length) return;
  const movable = parts.filter((p) => p[3]);
  const order = [...(l.order || []).filter((k) => movable.some((p) => p[0] === k)), ...movable.map((p) => p[0]).filter((k) => !(l.order || []).includes(k))];
  body.append(section('What shows', movable.length > 1 ? 'Hide what you don\'t need; arrows move a part up or down' : 'Hide what you don\'t need'));
  for (const [key, label, , orderable] of parts) {
    const shown = !hide.includes(key), i = order.indexOf(key);
    body.append(h('div.field.wide.lookPart', null, h('span', null, label), h('div.chips', null,
      h('button' + (shown ? '.on' : ''), { onclick: () => { lookOf(t).hide = shown ? [...hide, key] : hide.filter((k) => k !== key); done(); } }, shown ? 'Shown' : 'Hidden'),
      orderable && movable.length > 1 ? h('button', { 'aria-label': 'Move up', disabled: i <= 0, onclick: () => { const o = order.slice(); [o[i - 1], o[i]] = [o[i], o[i - 1]]; lookOf(t).order = o; done(); } }, h('span.lookUp', null, icon('down'))) : null,
      orderable && movable.length > 1 ? h('button', { 'aria-label': 'Move down', disabled: i < 0 || i >= order.length - 1, onclick: () => { const o = order.slice(); [o[i + 1], o[i]] = [o[i], o[i + 1]]; lookOf(t).order = o; done(); } }, icon('down')) : null)));
  }
}

// Behaviour: refresh, tap and long press, then the app's pop-ups, alert sounds, top bar part and keyboard add-in,
// all in one place (each also stays where it was).
function lookBehaviour(t, body, a, A, done) {
  body.append(section('Behaviour'));
  if (TYPES[t.type] && !LOOK_TIMED.has(t.type)) body.append(lookChips('Refresh', LOOK_REFRESH, () => a.refresh || '', (v) => A('refresh', v === '' ? '' : Number(v)), 'Slower redraws save power. A tile never refreshes faster than its app sends'));
  const pop = (list) => list.filter(([v]) => v !== 'popout' || lookCanPopOut(t));
  body.append(lookChips('Tap', pop(LOOK_TAP), () => a.tap || '', (v) => A('tap', v), a.tap === 'none' ? 'The tile only shows; its buttons do nothing' : null));
  body.append(lookChips('Long press', pop(LOOK_HOLD), () => a.hold || '', (v) => A('hold', v)));

  const app = tileApp(t);
  const pops = ((TYPES[t.type] && TYPES[t.type].fields) || []).filter((f) => /^pop[- ]?ups?\b/i.test(f[1]) && (!f[4] || f[4](t)));
  const sounds = app && typeof SOUND_KINDS !== 'undefined' && SOUND_KINDS.some((k) => soundApp(k) === app) && (app !== 'Everyday' || t.type === 'timer');
  if (pops.length || sounds) {
    body.append(section('Pop-ups and alert sounds'));
    for (const f of pops) body.append(...[field(t, f, done)].filter(Boolean));
    if (sounds) body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => openSounds(app) }, icon('bell'), 'Alert sounds for ' + app))));
  }

  // The app's top bar parts: in the bar or not, from here.
  const parts = typeof BAR_PARTS === 'object' ? Object.values(BAR_PARTS).filter((p) => p.group === app && p.kind !== 'myapp') : [];
  if (parts.length) {
    const p = panel(), bar = p.bar || {};
    body.append(section('Top bar', bar.on === false || !bar.parts ? 'The top bar is off for this panel: adding a part turns it on' : null));
    for (const part of parts) {
      const inBar = (bar.parts || []).some((x) => x.kind === part.kind);
      body.append(lookChips(part.label, [[true, 'In the top bar'], ['', 'Not shown']], () => (inBar ? true : ''), (v) => {
        p.bar = p.bar || { on: true, shape: 'wrap', rows: 1, parts: [] };
        p.bar.parts = p.bar.parts || [];
        if (v && !inBar) { p.bar.parts.push({ id: newId(), kind: part.kind }); p.bar.on = true; }
        if (!v) p.bar.parts = p.bar.parts.filter((x) => x.kind !== part.kind);
        done();
      }));
    }
    body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { if (!S.editing) { S.editing = true; layout(); } openTopBar(); } }, icon('layers'), 'Top bar settings'))));
  }
  lookKeyboard(t, body);
}

// The same app on the Centerpiece keyboard's screen: on or off, and its own options. A tap here writes to the keyboard.
let lookOverlay = null, lookSaving = false;
function lookKeyboard(t, body) {
  const c = typeof cpNow === 'function' && cpNow(), o0 = c && c.plugged && c.overlay;
  if (!o0 || !o0.catalog) return;
  const o = lookOverlay && lookOverlay.at > Date.now() - 4000 ? lookOverlay.o : o0;
  const ids = t.type === 'plugin' ? o.catalog.filter((x) => x.id.startsWith('plugin:' + t.plugin + ':')).map((x) => x.id)
    : t.type === 'sensor' ? [...(t.ids || []), 'monitors'] : LOOK_ADDINS[t.type] || [];
  const list = o.catalog.filter((x) => ids.includes(x.id));
  if (!list.length) return;
  body.append(section('Centerpiece keyboard', o.on ? 'Shows on the keyboard\'s screen, under the keys' : 'The keyboard overlay is off: adding turns nothing on by itself'));
  // Each tap starts from the newest list the keyboard sent, and waits for the one before, so two quick taps both land.
  const newest = () => { const c2 = cpNow(), live = c2 && c2.overlay; return (lookOverlay && (!live || lookOverlay.at > Date.now() - 4000) ? lookOverlay.o : live) || o; };
  const change = async (fn) => {
    if (lookSaving) return toast('One moment: the keyboard is still saving.');
    const items = newest().items.map((i) => ({ ...i }));
    if (fn(items) === false) return;
    lookSaving = true;
    try { const r = await act('centerpiece', 'overlaySet', { items }); if (r) lookOverlay = { o: r, at: Date.now() }; }
    finally { lookSaving = false; }
    if (drawer) drawer();
  };
  for (const add of list) {
    const it = o.items.find((i) => i.p === add.id);
    body.append(lookChips(add.name, [[true, 'On the keyboard'], ['', 'Not shown']], () => (it ? true : ''), (v) => change((items) => {
      const at = items.find((i) => i.p === add.id);
      if (v && !at) items.push({ p: add.id, w: add.w, h: add.h, x: add.x >= 0 ? add.x : Math.round((CP_SW - add.w) / 2 / 8) * 8, y: add.y >= 0 ? add.y : Math.round((CP_SH - add.h) / 2 / 8) * 8 });
      else if (!v && at) items.splice(items.indexOf(at), 1);
      else return false;
    })));
    if (it) for (const op of add.options || []) if (!op.slider && op.choices) body.append(lookChips(op.label, op.choices, () => cpOptGet(it, op), (v) => change((items) => {
      const at = items.find((i) => i.p === add.id);
      if (!at) return false;
      cpOptSet(at, op.key, v);
    })));
  }
  body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { closeDrawer(); cpOverlay(); } }, icon('screen'), 'Place it on the keyboard'))));
}

// Copy this tile's style to others: the look always; layout and shown fields only to tiles of the same kind.
function lookCopyView(t, body) {
  const c = lookCopying;
  const others = panel().tiles.filter((x) => x.id !== t.id);
  body.append(h('div.field.wide.lookHead', null, h('b', null, 'Copy the style of ' + (t.label || tileName(t))), h('small.sub', null, 'Choose the tiles to copy it to')));
  body.append(lookChips('Copy', [['look', 'Look only'], ['all', 'Look, layout and fields']], () => (c.layout ? 'all' : 'look'), (v) => { c.layout = v === 'all'; drawer(); },
    c.layout ? 'Layout and fields only go to tiles of the same kind' : 'Accent, background, corners, density, text size and icons'));
  const pages = [...new Set(others.map((x) => (x.parent ? 'In folders' : 'Page ' + ((x.page || 0) + 1))))];
  for (const pg of pages) {
    body.append(section(pg));
    body.append(h('div.field.wide', null, h('div.chips.lookCopyList', null, others.filter((x) => (x.parent ? 'In folders' : 'Page ' + ((x.page || 0) + 1)) === pg).map((x) =>
      h('button' + (c.to.has(x.id) ? '.on' : ''), { onclick: () => { if (c.to.has(x.id)) c.to.delete(x.id); else c.to.add(x.id); drawer(); } },
        x.type === t.type ? icon('check') : null, (x.label || tileName(x)) + ' ' + (x.w || '?') + 'x' + (x.h || '?'))))));
  }
  body.append(h('div.field.wide', null, h('div.chips', null,
    h('button.on', { disabled: !c.to.size, onclick: () => {
      const src = t.custom || {}, n = c.to.size;
      for (const x of panel().tiles.filter((y) => c.to.has(y.id))) {
        // The look always; layout and fields from the source only to the same kind, else the tile keeps its own.
        const same = x.type === t.type, from = same && c.layout ? src : (x.custom || {}), next = {};
        for (const k of ['bg', 'bg2', 'pic', 'dim', 'radius', 'density', 'icons']) if (src[k] !== undefined) next[k] = JSON.parse(JSON.stringify(src[k]));
        for (const k of ['variant', 'hide', 'order']) if (from[k] !== undefined) next[k] = JSON.parse(JSON.stringify(from[k]));
        x.custom = next;
        for (const k of LOOK_COPY) { if (t[k] !== undefined) x[k] = t[k]; else delete x[k]; }
        if (same && c.layout) { if (t.simple) x.simple = true; else delete x.simple; for (const f of LOOK_VARIANT_FIELDS) if (t[f] !== undefined && (TYPES[t.type].fields || []).some((g) => g[0] === f)) x[f] = t[f]; }
        lookTidy(x);
      }
      lookCopying = null;
      commit();
      if (drawer) drawer();
      toast('Style copied to ' + n + (n === 1 ? ' tile.' : ' tiles.'));
    } }, icon('copy'), c.to.size ? 'Copy to ' + c.to.size + (c.to.size === 1 ? ' tile' : ' tiles') : 'Choose tiles'),
    h('button', { onclick: () => { lookCopying = null; drawer(); } }, 'Back'))));
}

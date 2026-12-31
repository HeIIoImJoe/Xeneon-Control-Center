// Theme packs (docs\THEMES.md): each one restyles every tile, keeping how every tile works.
// A pack is two things:
//   - a preset for the Look settings (colours, corners, spacing, depth, font, tile opacity), written into the layout when
//     the pack is applied, exactly as the colour presets are;
//   - a style sheet, styles\themes\<id>.css, whose rules all sit under :root[data-style="<id>"]: tile edges and shadows,
//     meters, rings, graphs, sliders, round buttons, fonts for numbers and labels, pop-up cards, the top bar pill and the
//     idle clock. It also sets the theme variables (--t-*) that plugins receive (plugins.js pluginTheme).
// Only the chosen pack's sheet is loaded: with no pack (Classic) nothing here costs anything.
//
// What wins, from strongest to weakest:
//   1. a tile's own highlight and tile colours (tile settings);
//   2. Less movement (it turns off any pack animation as well);
//   3. Glass, Glowing tiles and Tinted tiles from Look: they take over the tile's surface and edge from the pack;
//   4. the Look settings (colours, corners, spacing, font, opacity, text size): the pack set them as a starting point,
//      and anything changed afterwards is kept;
//   5. the pack's sheet;
//   6. main.css.
// The background picture, video or wallpaper is never changed by a pack; it shows behind the pack's tiles. The idle
// screen stays black against burn-in: a pack only changes its clock's font and tint.

const STYLE_PACKS = {
  linen: {
    name: 'Linen', note: 'Clean and flat on warm paper',
    look: { mode: 'light', bg: '#e6e1d8', tile: '#fbfaf7', text: '#1c2026', accent: '#2457c5', depth: 'flat', radius: 12, gap: 10, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { edge: 'rgb(28 32 38 / 14%)', shadow: 'none', meter: 3, numbers: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 600 }
  },
  inkwell: {
    name: 'Inkwell', note: 'True black for OLED, thin hairlines',
    look: { mode: 'dark', bg: '#000000', tile: '#000000', text: '#e8e8e8', accent: '#4fb8ff', depth: 'flat', radius: 16, gap: 10, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { edge: '#2b2b2b', shadow: 'none', meter: 2, numbers: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 300 }
  },
  frostline: {
    name: 'Frostline', note: 'Frosted glass over a cool sky or your picture',
    look: { mode: 'dark', bg: '#0b1522', tile: '#1a2a40', text: '#f2f7fc', accent: '#8dd8ff', depth: 'glass', radius: 22, gap: 12, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { stage: 'radial-gradient(circle at 15% 0%, #2c4f84, transparent 60%), radial-gradient(circle at 90% 100%, #1b6a72, transparent 60%), #0b1522',
      surface: 'rgb(26 42 64 / 66%)', edge: 'rgb(255 255 255 / 22%)', shadow: '0 6px 16px rgb(0 0 0 / 25%)', meter: 5, numbers: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 600 }
  },
  neondusk: {
    name: 'Neon Dusk', note: 'Glowing edges and a magenta to cyan sunset',
    look: { mode: 'dark', bg: '#0d0618', tile: '#1a0c2e', text: '#fbefff', accent: '#ff4fd2', depth: 'flat', radius: 14, gap: 12, opacity: 100, font: 'Bahnschrift' },
    card: { stage: 'linear-gradient(to top, rgb(255 79 210 / 24%), transparent 55%), #0d0618', edge: 'rgb(255 79 210 / 60%)', shadow: '0 0 12px rgb(255 79 210 / 30%)',
      meter: 4, meterFill: 'linear-gradient(to right, #ff4fd2, #2de2ff)', numbers: 'Bahnschrift, sans-serif', weight: 600, upper: true }
  },
  sorbet: {
    name: 'Sorbet', note: 'Soft pastel tiles, round and friendly',
    look: { mode: 'light', bg: '#f4ecf1', tile: '#ffffff', text: '#2a2230', accent: '#7a45c4', depth: 'flat', radius: 26, gap: 12, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { tints: ['#ffe4d6', '#dff3e8', '#e1ecfb', '#efe3fb', '#fff3cf'], edge: 'rgb(110 70 120 / 10%)', shadow: '0 4px 12px rgb(110 70 120 / 14%)', meter: 7,
      numbers: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 700 }
  },
  editorial: {
    name: 'Editorial', note: 'White cards on cool grey, serif titles, one calm accent',
    look: { mode: 'light', bg: '#eceef2', tile: '#ffffff', text: '#15181f', accent: '#4f46e5', depth: 'flat', radius: 20, gap: 12, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { shadow: '0 1px 2px rgb(16 24 40 / 3%), 0 12px 32px -16px rgb(16 24 40 / 10%)', meter: 4, meterTrack: '#e7e6fc',
      numbers: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 400 }
  },
  phosphor: {
    name: 'Phosphor', note: 'A green-screen terminal in monospace',
    look: { mode: 'dark', bg: '#010702', tile: '#04130a', text: '#a4ffbe', accent: '#3dff7f', depth: 'flat', radius: 4, gap: 8, opacity: 100, font: 'Cascadia Mono' },
    card: { edge: 'rgb(61 255 127 / 35%)', shadow: 'none', meter: 6, meterFill: 'repeating-linear-gradient(to right, #3dff7f 0 5px, transparent 5px 7px)', numbers: '"Cascadia Mono", Consolas, monospace', weight: 600, upper: true, scan: true }
  },
  blueprint: {
    name: 'Blueprint', note: 'Drafting blue, a fine grid and line-drawn tiles',
    look: { mode: 'dark', bg: '#0a2747', tile: '#0d3159', text: '#eaf4ff', accent: '#ffd25e', depth: 'flat', radius: 8, gap: 10, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { stage: 'linear-gradient(to right, rgb(214 234 255 / 10%) 1px, transparent 1px) 0 0 / 12px 12px, linear-gradient(to bottom, rgb(214 234 255 / 10%) 1px, transparent 1px) 0 0 / 12px 12px, #0a2747',
      edge: 'rgb(214 234 255 / 42%)', shadow: 'none', meter: 3, meterTrack: 'rgb(214 234 255 / 14%)', numbers: 'Bahnschrift, sans-serif', weight: 400, upper: true }
  },
  swiss: {
    name: 'Swiss', note: 'White, bold black rules and one red',
    look: { mode: 'light', bg: '#e4e4e0', tile: '#ffffff', text: '#111111', accent: '#d4261c', depth: 'flat', radius: 3, gap: 8, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { edge: '', shadow: 'inset 0 3px 0 #111111', meter: 5, meterTrack: 'rgb(17 17 17 / 10%)', numbers: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 800 }
  },
  ember: {
    name: 'Ember', note: 'Warm charcoal lit by a low amber glow',
    look: { mode: 'dark', bg: '#100b08', tile: '#1d1511', text: '#f7ece2', accent: '#ffa24a', depth: 'flat', radius: 16, gap: 10, opacity: 100, font: 'Segoe UI Variable Text' },
    card: { stage: 'radial-gradient(120% 70% at 50% 115%, rgb(255 162 74 / 24%), transparent 70%), #100b08', edge: 'rgb(255 176 112 / 14%)', shadow: '0 6px 18px rgb(0 0 0 / 30%)', meter: 5,
      meterFill: 'linear-gradient(to right, #ff5a36, #ffa24a)', numbers: '"Segoe UI Variable Display", "Segoe UI", sans-serif', weight: 300 }
  }
};
// No pack: main.css alone, with the Look settings the app has always started with.
const STYLE_CLASSIC = {
  name: 'Classic', note: 'The original look, with every Look option',
  look: { mode: 'dark', bg: '#0c0f13', tile: '#1b2129', text: '#edf1f5', accent: '#ff7a45', depth: 'soft', radius: 18, gap: 10, opacity: 100, font: 'Segoe UI Variable Text' },
  card: { edge: 'rgb(255 255 255 / 6%)', shadow: '0 2px 6px rgb(0 0 0 / 18%)', meter: 5, numbers: 'Bahnschrift, sans-serif', weight: 600 }
};
const stylePack = (id) => (id && Object.prototype.hasOwnProperty.call(STYLE_PACKS, id) ? STYLE_PACKS[id] : null);

// Loads the pack's sheet and switches to it once it has loaded, so the panel never shows half of a pack. The old sheet
// stays until then. An unknown id (a pack from a newer version) is Classic.
let styleWant = null;
function applyStyle(t) {
  const id = stylePack(t && t.style) ? t.style : '';
  if (id === styleWant) return;
  styleWant = id;
  const root = document.documentElement, old = $('styleSheet');
  if (!id) { delete root.dataset.style; if (old) old.remove(); styleChanged(); return; }
  const next = h('link', { rel: 'stylesheet', href: 'styles/themes/' + id + '.css' });
  next.addEventListener('load', () => {
    if (styleWant !== id) { next.remove(); return; }
    const was = $('styleSheet');
    if (was && was !== next) was.remove();
    next.id = 'styleSheet';
    root.dataset.style = id;
    styleChanged();
  });
  next.addEventListener('error', () => {
    next.remove();
    if (styleWant === id) styleWant = null; // tried again on the next applyTheme
    if (typeof panelLog === 'function') panelLog('theme ' + id + ' did not load');
  });
  document.head.append(next);
}
// The notch's edge (core.js shapeNotch) is drawn from the pack's edge colour: draw it again.
function styleChanged() {
  if (S.config && S.config.panels && panel() && typeof shapeNotches === 'function') shapeNotches();
  dispatchEvent(new Event('xcc-style')); // what draws with the theme's colours and fonts itself (canvas dials, strip arrows)
}

// The pack's edge as a colour an SVG can use (core.js shapeNotch), or null for the depth's own edge.
function styleEdge() {
  const root = document.documentElement;
  if (!root.dataset.style || root.dataset.depth === 'glass' || root.hasAttribute('data-glow')) return null;
  const css = getComputedStyle(root), width = parseFloat(css.getPropertyValue('--t-edge-width')) || 0;
  if (!width) return null;
  // Custom properties come back as written (color-mix, var): a probe gives the computed colour.
  const probe = styleEdge.probe || (styleEdge.probe = h('i', { hidden: true }));
  if (!probe.isConnected) root.append(probe);
  probe.style.color = 'var(--t-edge)';
  return [getComputedStyle(probe).color, width * 2]; // half the stroke is clipped away
}

/* ---------- Look page: a card per pack with a rendered sample, Apply by tapping, Revert ---------- */

let lookBefore = null; // the look when the Look page was opened, for Revert
function styleOpened() { lookBefore = null; }

// A small sample of the pack: a reading with a meter, a ring and a lit button, drawn with the pack's own colours,
// edges, meter and number font.
function styleThumb(p) {
  const l = p.look, c = p.card;
  const tint = (i) => (c.tints ? c.tints[i % c.tints.length] : c.surface || l.tile);
  const tile = (i, ...kids) => h('i.lkTile', { style: { background: tint(i), borderRadius: Math.round(l.radius / 3) + 'px', boxShadow: [c.edge ? 'inset 0 0 0 1px ' + c.edge : '', c.shadow !== 'none' ? c.shadow : ''].filter(Boolean).join(', ') || 'none' } }, ...kids);
  const meter = h('i.lkMeter', { style: { height: c.meter + 'px', background: c.meterTrack || (l.mode === 'light' ? 'rgb(0 0 0 / 10%)' : 'rgb(255 255 255 / 14%)') } },
    h('i', { style: { background: c.meterFill || l.accent } }));
  return h('span.lkThumb', { 'aria-hidden': 'true', style: { background: c.stage || l.bg, color: l.text, fontFamily: '"' + l.font + '", sans-serif', '--lk-accent': l.accent } },
    tile(0, h('b.lkNum', { style: { fontFamily: c.numbers, fontWeight: c.weight } }, '42', h('small', null, '%')), h('small.lkLabel', { style: { textTransform: c.upper ? 'uppercase' : 'none' } }, 'CPU'), meter),
    tile(1, h('i.lkRing', { style: { background: 'conic-gradient(' + l.accent + ' 0 250deg, ' + (l.mode === 'light' ? 'rgb(0 0 0 / 10%)' : 'rgb(255 255 255 / 14%)') + ' 0)', '--lk-hole': (c.meter > 5 ? 62 : 74) + '%' } })),
    tile(2, h('i.lkButton', { style: { background: l.accent, borderRadius: l.radius < 8 ? '3px' : '50%' } })),
    c.scan ? h('i.lkScan') : null);
}

// The pack's Look settings, applied as a fresh start: the background picture, text size, Less movement and the screen's
// own transparency stay as they were.
function lookOfPack(id) {
  const p = stylePack(id) || STYLE_CLASSIC;
  return Object.assign({}, p.look, { style: stylePack(id) ? id : '', glow: false, gradient: false });
}

function styleSection(body, t) {
  if (!lookBefore) lookBefore = JSON.parse(JSON.stringify(t));
  styleCardsSheet();
  body.append(section('Theme', 'Restyles every tile: shapes, edges, meters, graphs and fonts. It sets the colours and corners below as a starting point; anything you change afterwards stays.'));
  const now = stylePack(t.style) ? t.style : '';
  const card = (id, p) => h('button.styleCard', {
    'aria-pressed': String(now === id), 'aria-label': 'Theme: ' + p.name,
    onclick: () => { if (now === id) return; Object.assign(t, lookOfPack(id)); commit(); drawer(); }
  }, styleThumb(p), h('span.lkWords', null, h('b', null, p.name), h('small', null, p.note)));
  body.append(h('div.field.wide', null, h('div.styleCards', null, card('', STYLE_CLASSIC), ...Object.entries(STYLE_PACKS).map(([id, p]) => card(id, p)))));
  const keys = new Set([...Object.keys(lookBefore), ...Object.keys(t)]);
  const changed = [...keys].some((k) => k !== 'image' && JSON.stringify(t[k]) !== JSON.stringify(lookBefore[k])); // an inline picture can be megabytes
  if (changed) body.append(h('div.field.wide', null, h('div.chips', null, h('button', {
    onclick: () => { for (const k of Object.keys(t)) delete t[k]; Object.assign(t, JSON.parse(JSON.stringify(lookBefore))); commit(); drawer(); }
  }, icon('undo'), 'Revert to the look you had before'))));
}

// Depth with a pack on: the pack draws its own edges, so the choice is those or Glass.
function depthChoices(t) {
  const all = [['flat', 'Flat'], ['soft', 'Soft'], ['raised', 'Raised'], ['outline', 'Outline'], ['none', 'No outline (borderless)'], ['glass', 'Glass (best over a background image)']];
  const p = stylePack(t.style);
  if (!p) return all;
  const list = p.look.depth === 'glass' ? [['glass', 'Glass (the theme\'s own)'], ['flat', 'Solid tiles']] : [[p.look.depth, 'The theme\'s own edges'], ['glass', 'Glass (best over a background image)']];
  list.push(['none', 'No outline (borderless)']);
  // A depth from elsewhere (a layout pack, an older layout) stays choosable, so the field shows what is saved.
  if (t.depth && !list.some(([v]) => v === t.depth)) list.push((all.find(([v]) => v === t.depth) || [t.depth, t.depth]).slice());
  return list;
}

// The cards' own small sheet, loaded the first time the Look page opens.
function styleCardsSheet() {
  if ($('styleCardsSheet')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: 'styles/themes/cards.css', id: 'styleCardsSheet' }));
}

// Pop-outs (companion\PopOut.cs): any tile in a window of its own on one of the PC's screens, as an ordinary window
// or pinned on top. On the panel, a popped-out tile's place shows a Put back card. In the pop-out window this page,
// opened with ?popout=<tile id>&panel=<name>, shows only that tile, filling the window, live and with its own pop-ups;
// the panel's alerts, rules, pages and editing stay with the panel (see `popout` in core.js).

const popoutData = () => (S.data && S.data.popouts) || {};
const popoutEntry = (t) => (popoutData().list || []).find((p) => p.tile === t.id && p.panel === S.panel);
const poppedOut = (t) => !popout && !!t && !!popoutEntry(t);
const popoutName = (t) => t.label || (typeof tileName === 'function' ? tileName(t) : '') || 'Tile';
const canPopOut = (t) => !!t && t.type !== 'folder' && !!TYPES[t.type];

/* ---------- On the panel ---------- */

// Redraws when a tile on this panel is popped out or put back (from its window, the tray or another screen).
let popoutSeen = null;
function checkPopouts() {
  if (popout || !S.config || S.dragging) return;
  const now = JSON.stringify((popoutData().list || []).filter((p) => p.panel === S.panel).map((p) => p.tile + ':' + p.mode).sort());
  if (now === popoutSeen) return;
  const first = popoutSeen === null;
  popoutSeen = now;
  if (!first || now !== '[]') layout();
}

// What stands in a popped-out tile's place: where it went, and Put back.
function popoutCard(t, node, spot) {
  const e = popoutEntry(t);
  node.classList.add('popAway');
  if (spot.w < 3 || spot.h < 1.5) node.classList.add('small');
  node.append(h('div.popAwayBox', null,
    h('span.popAwayIcon', null, icon('open')),
    h('div.popAwayWords', null, h('b', null, popoutName(t)),
      h('span.sub', null, e && e.mode === 'pinned' ? 'Pinned on top of your PC screen' : 'In a window on your PC')),
    h('button.pill.quiet.popBack', { onclick: (ev) => { ev.stopPropagation(); popoutBack(t); } }, icon('back'), h('span', null, 'Put back'))));
  return () => {};
}

async function popoutBack(t) {
  const r = await act('popouts', 'back', { panel: S.panel, tile: t.id });
  if (r !== undefined) pollSoon();
}

// The tile's size on the panel, in the panel's pixels: the window starts that size on the PC screen.
function popoutSize(t) {
  const node = document.querySelector('#grid > .tile[data-id="' + CSS.escape(t.id) + '"]');
  if (node && node.offsetWidth > 40) return { w: node.offsetWidth, h: node.offsetHeight };
  return { w: Math.round(t.w * CELL), h: Math.round(t.h * CELL) };
}

// For tap / long-press actions (looks.js): opens the chooser; does nothing inside a pop-out window or for folders.
function popOutTile(t) {
  if (popout || !canPopOut(t)) return false;
  popoutSheet(t);
  return true;
}

// Pop out: a window or pinned on top, on which screen.
function popoutSheet(t) {
  const d = popoutData(), name = popoutName(t);
  const pop = popup('Pop out ' + name);
  if (d.available === false) {
    pop.body.append(h('p.sub.popNote', null, 'Pop-outs need Microsoft Edge WebView2 Runtime. It comes with Windows 11 and with Microsoft Edge; install either, then try again.'));
    return;
  }
  const screens = d.screens || [];
  const was = popoutEntry(t);
  const pick = { mode: was ? was.mode : 'window', screen: was && was.screen ? was.screen : ((screens.find((s) => s.main) || {}).id || '') };
  const box = h('div.popChoose');
  pop.body.append(box);
  const modes = [
    ['window', 'In a window', 'A normal window with a title bar. Move it, resize it or minimise it like any app.', 'screen'],
    ['pinned', 'Pinned on top', 'No title bar and always on top, moved by its grip. Hides while a full-screen game is in front.', 'pin']];
  const draw = () => box.replaceChildren(
    h('div.popModes', null, modes.map(([id, title, text, ic]) => h('button.popMode' + (pick.mode === id ? '.on' : ''), { onclick: () => { pick.mode = id; draw(); } },
      h('span.popModeIcon', null, icon(ic)), h('span.popModeWords', null, h('b', null, title), h('span.sub', null, text))))),
    screens.length > 1 ? h('div.popScreens', null, h('b.popLabel', null, 'Screen'),
      h('div.chips', null, screens.map((s) => h('button.chip' + (pick.screen === s.id ? '.on' : ''), { onclick: () => { pick.screen = s.id; draw(); } }, s.name)))) : null,
    h('div.popGo', null,
      h('button.pill', { onclick: async () => {
        const size = popoutSize(t);
        const r = await act('popouts', 'open', { panel: S.panel, tile: t.id, mode: pick.mode, screen: pick.screen, label: name, w: size.w, h: size.h });
        if (r === undefined) return;
        pop.close();
        toast(name + ' is on your PC screen. Tap Put back here, or in its window, to bring it back.');
        pollSoon();
      } }, icon('open'), h('span', null, was ? 'Move it' : 'Pop out')),
      was ? h('button.pill.quiet', { onclick: () => { pop.close(); popoutBack(t); } }, icon('back'), h('span', null, 'Put back')) : null));
  draw();
}

/* ---------- In the pop-out window ---------- */

let popoutBuilt = '', popoutRoomy = false, popoutScale = 1;

// The one tile, at its size on the panel, scaled to fill the window. Rebuilt only when the tile or the look changed;
// a resize just fits it again.
function popoutLayout() {
  const grid = $('grid');
  document.documentElement.dataset.popout = new URLSearchParams(location.search).has('pinned') ? 'pinned' : 'window';
  if ($('dots')) $('dots').hidden = true;
  if ($('topbar')) $('topbar').hidden = true;
  const p = S.config.panels[S.panel];
  const t = p && p.tiles.find((x) => x.id === popout);
  if (!t || !TYPES[t.type]) {
    popoutBuilt = '';
    updaters = [];
    popoutFit(420, 180);
    grid.style.gridTemplateColumns = grid.style.gridTemplateRows = '1fr';
    grid.replaceChildren(h('div.offline', null, h('b', null, 'This tile is no longer on the panel'), h('span', null, 'Close this window to tidy it away.')));
    return;
  }
  document.title = popoutName(t) + ' - Control Center';
  const gap = Number(theme().gap) || 0, cols = Math.round(p.w / CELL), rows = Math.round(p.h / CELL);
  const cw = (p.w - 2 * gap - (cols - 1) * gap) / cols, ch = (p.h - 2 * gap - (rows - 1) * gap) / rows;
  const natW = t.w * cw + (t.w - 1) * gap, natH = t.h * ch + (t.h - 1) * gap;
  popoutFit(natW, natH);
  const key = JSON.stringify([t, S.rev, theme()]);
  if (key === popoutBuilt && grid.firstChild) return update();
  popoutBuilt = key;
  updaters = [];
  grid.style.gridTemplateColumns = 'repeat(' + t.w + ', 1fr)';
  grid.style.gridTemplateRows = 'repeat(' + t.h + ', 1fr)';
  grid.replaceChildren(tileNode(t, { x: 0, y: 0, w: t.w, h: t.h }));
  update();
}

// Fills the window: the scale that fits the tile's own size, kept while a pop-up has made the window bigger.
function popoutFit(natW, natH) {
  const [w, h] = view(), stage = $('stage');
  if (!popoutRoomy) popoutScale = Math.max(0.2, Math.min(w / natW, h / natH));
  const k = popoutScale;
  Object.assign(stage.style, { width: w / k + 'px', height: h / k + 'px', transform: 'scale(' + k + ')', left: '0' });
  S.scale = k;
}

// A pop-up or sheet in a small window: the window grows to give it room and goes back to its size afterwards.
if (popout) addEventListener('DOMContentLoaded', () => {
  const sheet = $('sheet');
  if (!sheet || typeof MutationObserver !== 'function') return;
  new MutationObserver(() => {
    const open = !sheet.hidden;
    if (open === popoutRoomy) return;
    popoutRoomy = open;
    api('do', { service: 'popouts', action: 'room', args: { panel: S.panel, tile: popout, on: open } }).catch(() => {});
  }).observe(sheet, { attributes: true, attributeFilter: ['hidden'] });
});

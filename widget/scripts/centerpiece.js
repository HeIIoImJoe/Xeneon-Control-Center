// Finalmouse: the Centerpiece keyboard (skins on its screen, a skin library on the PC, key actuation) and Finalmouse mice (DPI, lift-off, Bhop mode, and on a ULX polling rate and motion sync).
// (Unreal .pak skins, MP4/MOV/AVI videos and PNG/JPEG pictures), and change key actuation and rapid trigger.
// The keyboard is only spoken to when the tile first shows (to see what it holds), on Refresh, and for a change you tap.

const CP_BASE = () => API.replace(/\/api$/, '') + '/media/keyboard';
const cpPics = new Map(); // address -> blob URL, fetched once with the key
function cpPic(query, node) {
  const set = (url) => { node.style.backgroundImage = url ? 'url("' + url + '")' : ''; node.classList.toggle('pic', !!url); };
  if (!query) return set('');
  if (cpPics.has(query)) return set(cpPics.get(query));
  node.dataset.want = query;
  fetch(CP_BASE() + '?' + query, { headers: { 'X-Key': window.CC_KEY || '' } })
    .then((r) => (r.ok ? r.blob() : null))
    .then((b) => { const url = b ? URL.createObjectURL(b) : ''; cpPics.set(query, url); if (node.dataset.want === query) set(url); })
    .catch(() => {});
}
const cpNow = (d) => (d || S.data).centerpiece;
const cpKind = (ext) => (ext === 'pak' ? 'Skin' : ['mp4', 'mov', 'avi'].includes(ext) ? 'Video' : 'Picture');
const cpKindIcon = (ext) => (ext === 'pak' ? 'palette' : ['mp4', 'mov', 'avi'].includes(ext) ? 'video' : 'picture');
const cpSize = (n) => (n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
let cpAsked = false; // the keyboard is read once when a tile first shows; after that only on Refresh or a change

// A skin's face: its picture when there is one, else its kind.
function cpFace(cls, item, thumb) {
  const node = h('span.cpFace' + (cls || ''), null, icon(cpKindIcon(item && item.ext)));
  cpPic(thumb, node);
  return node;
}

/* ---------- The skins: on the keyboard, in the library, and from the panel's backgrounds ---------- */

function cpSkins() {
  const at = sheetLayer(true);
  const body = h('div.cpSheet');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Keyboard skins'),
    h('button.pill.quiet', { onclick: () => act('centerpiece', 'refresh') }, 'Refresh'),
    h('button.pill', { onclick: () => { act('centerpiece', 'add'); toast('Choose skins in the window on your PC.'); } }, 'Add from PC')), body);
  let backgrounds = null, shown = '';
  backgroundList().then((b) => { backgrounds = b; draw(true); }).catch(() => { backgrounds = []; });
  const draw = (force) => {
    if (!body.isConnected) return clearInterval(timer);
    const c = cpNow();
    const key = JSON.stringify([c && c.slots, c && c.active, c && c.library, c && c.doing, c && c.error, c && c.note, backgrounds && backgrounds.length]);
    if (!force && key === shown) return;
    shown = key;
    if (!c || !c.plugged) { body.replaceChildren(h('p.cpNote', null, 'The Centerpiece keyboard is not plugged in.')); return; }
    const slots = c.slots || [];
    body.replaceChildren(
      cpStatus(c),
      h('div.rowHead', null, h('b', null, 'On the keyboard'), h('span.sub', null, 'Tap one to show it. The keyboard holds five.')),
      h('div.cpGrid', null, slots.length ? slots.map((s) => cpSlotCard(c, s)) : [h('p.cpNote', null, c.doing ? 'Reading the keyboard...' : 'Tap Refresh to see what the keyboard holds.')]),
      h('div.rowHead', null, h('b', null, 'Your skins'), h('span.sub', null, 'Kept on this PC. Tap one to put it on the keyboard.')),
      h('div.cpGrid', null, (c.library || []).map((item) => cpLibraryCard(c, item)),
        h('button.cpCard.cpAdd', { onclick: () => { act('centerpiece', 'add'); toast('Choose skins in the window on your PC.'); } },
          h('span.cpFace', null, icon('add')), h('span.cpName', null, 'Add from PC'), h('span.sub', null, '.pak, MP4, MOV, AVI, PNG or JPEG'))),
      ...(backgrounds && backgrounds.length ? [
        h('div.rowHead', null, h('b', null, 'From your backgrounds'), h('span.sub', null, 'Copy one of the panel\'s backgrounds into your skins')),
        h('div.cpGrid', null, backgrounds.map((b) => {
          const face = h('span.cpFace', null, icon(b.slot[0] === 'v' ? 'video' : 'picture'));
          if (b.slot[0] === 'p') fetch(API.replace(/\/api$/, '') + '/media/background?slot=' + b.slot + '&v=' + b.at, { headers: { 'X-Key': window.CC_KEY || '' } })
            .then((r) => r.blob()).then((x) => { face.style.backgroundImage = 'url("' + URL.createObjectURL(x) + '")'; face.classList.add('pic'); }).catch(() => {});
          return h('button.cpCard', { onclick: async () => { const id = await act('centerpiece', 'fromBackground', { slot: b.slot }); if (id) toast('Added to your skins.'); } },
            face, h('span.cpName', null, b.name || (b.slot[0] === 'v' ? 'Background video' : 'Background picture')), h('span.sub', null, 'Add to your skins'));
        }))] : []));
  };
  const timer = setInterval(() => draw(false), 500);
  draw(true);
  if (!cpNow() || !cpNow().slots) act('centerpiece', 'refresh');
}

function cpStatus(c) {
  if (c.doing) {
    const share = c.size ? c.sent / c.size : 0;
    return h('div.cpBusy', { style: { '--level': share } }, h('span', null, c.doing + (c.size ? ' ' + Math.round(share * 100) + '%' : '...')));
  }
  if (c.error) return h('div.cpMsg.bad', null, icon('warning'), h('span', null, c.error), h('button', { onclick: () => act('centerpiece', 'dismiss') }, icon('close')));
  if (c.note) return h('div.cpMsg', null, icon('check'), h('span', null, c.note), h('button', { onclick: () => act('centerpiece', 'dismiss') }, icon('close')));
  if (c.otherApp) return h('div.cpMsg', null, icon('warning'), h('span', null, 'Centerpiece Companion is running. Close it from its tray icon before putting skins on or changing keys.'));
  return h('span');
}

function cpSlotCard(c, s) {
  const on = c.active === s.slot;
  return h('button.cpCard' + (on ? '.on' : '') + (s.empty ? '.empty' : ''), {
    disabled: s.empty || !!c.doing,
    onclick: () => { if (!on) act('centerpiece', 'select', { slot: s.slot }); }
  }, cpFace('', s, s.empty ? '' : 'thumb=' + s.id), h('span.cpName', null, s.empty ? 'Empty' : s.name),
  h('span.sub', null, 'Slot ' + s.slot + (s.empty ? '' : ' · ' + cpKind(s.ext)) + (on ? ' · On show' : '')));
}

function cpLibraryCard(c, item) {
  let armed = false;
  const bin = h('button.cpBin', { 'aria-label': 'Remove from your skins', onclick: (e) => {
    e.stopPropagation();
    if (!armed) { armed = true; bin.classList.add('armed'); setTimeout(() => { armed = false; bin.classList.remove('armed'); }, 3000); toast('Tap the bin again to remove "' + item.name + '" from this PC.'); return; }
    act('centerpiece', 'forget', { id: item.id });
  } }, icon('trash'));
  return h('div.cpCard', { role: 'button', onclick: () => cpInstall(item) },
    cpFace('', item, ['png', 'jpg'].includes(item.ext) ? 'item=' + item.id : ''), h('span.cpName', null, item.name),
    h('span.sub', null, cpKind(item.ext) + ' · ' + cpSize(item.size)), bin);
}

// Choose the slot it goes into. The one on show is never written over; replacing a skin asks twice.
function cpInstall(item) {
  const c = cpNow();
  if (!c || !c.slots) { toast('Refresh first, so the keyboard\'s slots are known.'); return; }
  let show = true;
  openSheet('Put "' + item.name + '" on the keyboard', async () => [
    { heading: 'Once it is copied', note: '' },
    { title: 'Show it straight away', icon: 'screen', active: true, stay: true, choice: 'show', tap: () => { show = true; } },
    { title: 'Just keep it in the slot', icon: 'layers', stay: true, choice: 'show', tap: () => { show = false; } },
    { heading: 'Where it goes', note: 'A skin already in a slot is replaced, and cannot be copied back off the keyboard' },
    ...c.slots.map((s) => {
      const on = c.active === s.slot;
      return {
        title: 'Slot ' + s.slot + ': ' + (s.empty ? 'empty' : s.name),
        sub: on ? 'On show now: switch to another skin to replace this one' : s.empty ? 'Free' : 'Replaces ' + s.name,
        icon: on ? 'lock' : s.empty ? 'add' : 'warning',
        confirm: !s.empty,
        tap: on ? () => toast('That skin is on show. Switch to another one first.') : () => act('centerpiece', 'install', { id: item.id, slot: s.slot, show, replacing: s.empty ? '' : s.id })
      };
    })
  ], true);
}

/* ---------- Key actuation ---------- */

// The keyboard's keys, left to right and top to bottom: [x, y, width] in hundredths of a key, and their names.
const CP_KEYS = [[0, 0, 100], [100, 0, 100], [200, 0, 100], [300, 0, 100], [400, 0, 100], [500, 0, 100], [600, 0, 100], [700, 0, 100], [800, 0, 100], [900, 0, 100], [1000, 0, 100], [1100, 0, 100], [1200, 0, 100], [1300, 0, 200], [1600, 0, 100], [1700, 0, 100],
  [0, 100, 150], [150, 100, 100], [250, 100, 100], [350, 100, 100], [450, 100, 100], [550, 100, 100], [650, 100, 100], [750, 100, 100], [850, 100, 100], [950, 100, 100], [1050, 100, 100], [1150, 100, 100], [1250, 100, 100], [1350, 100, 150], [1600, 100, 100], [1700, 100, 100],
  [0, 200, 175], [175, 200, 100], [275, 200, 100], [375, 200, 100], [475, 200, 100], [575, 200, 100], [675, 200, 100], [775, 200, 100], [875, 200, 100], [975, 200, 100], [1075, 200, 100], [1175, 200, 100], [1275, 200, 225],
  [0, 300, 225], [225, 300, 100], [325, 300, 100], [425, 300, 100], [525, 300, 100], [625, 300, 100], [725, 300, 100], [825, 300, 100], [925, 300, 100], [1025, 300, 100], [1125, 300, 100], [1225, 300, 275], [1600, 300, 100],
  [0, 400, 125], [125, 400, 125], [250, 400, 125], [375, 400, 625], [1000, 400, 125], [1125, 400, 125], [1250, 400, 125], [1500, 400, 100], [1600, 400, 100], [1700, 400, 100]];
const CP_NAMES = ['Esc', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 'Back', 'Prev', 'Next', 'Tab', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\', 'Play', 'Vol',
  'Caps', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', '\'', 'Enter', 'Shift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', 'Shift', '↑', 'Ctrl', 'Win', 'Alt', 'Space', 'Alt', 'L1', 'Ctrl', '←', '↓', '→'];
const CP_GROUPS = [['All', () => CP_KEYS.map((k, i) => i)], ['WASD', () => [18, 33, 34, 35]], ['Letters', () => CP_NAMES.map((n, i) => (/^[A-Z]$/.test(n) ? i : -1)).filter((i) => i >= 0)],
  ['Numbers', () => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]], ['Arrows', () => [57, 65, 66, 67]], ['None', () => []]];

function cpKeys() {
  const at = sheetLayer(true);
  const body = h('div.cpSheet.cpKeys', null, h('p.cpNote', null, 'Reading the keyboard\'s key settings...'));
  const title = h('b', null, 'Key actuation');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), title,
    h('button.pill.quiet', { onclick: () => load() }, 'Read again')), body);
  let tuning = null;
  const picked = new Set();
  // What will change: null leaves a setting as it is.
  const want = { actuation: null, rapid: null, sensitivity: null };

  const load = async () => {
    body.replaceChildren(h('p.cpNote', null, 'Reading the keyboard\'s key settings...'));
    const t = await act('centerpiece', 'readKeys');
    if (!body.isConnected) return;
    if (!t) { body.replaceChildren(h('p.cpNote', null, 'The keyboard\'s settings could not be read.')); return; }
    tuning = t;
    draw();
  };

  const board = h('div.cpBoard');
  const keyNodes = CP_KEYS.map(([x, y, w], i) => {
    const n = h('button.cpKey', { style: { left: x / 18 + '%', top: y / 5 + '%', width: 'calc(' + w / 18 + '% - 6px)', height: 'calc(20% - 6px)' },
      onclick: () => { if (picked.has(i)) picked.delete(i); else picked.add(i); draw(); } },
    h('span.cpKeyName', null, CP_NAMES[i]), h('span.cpKeyValue'));
    board.append(n);
    return n;
  });

  const draw = () => {
    if (!tuning) return;
    title.textContent = 'Key actuation · profile ' + tuning.profile + (tuning.name ? ' (' + tuning.name + ')' : '');
    tuning.keys.forEach((k, i) => {
      const n = keyNodes[i];
      n.classList.toggle('on', picked.has(i));
      n.classList.toggle('rt', k.rt);
      n.style.setProperty('--depth', (k.a - 0.2) / 3.7);
      setText(n.lastChild, k.a.toFixed(1) + (k.rt ? ' RT' : ''));
    });
    const sel = [...picked].map((i) => tuning.keys[i]);
    const same = (f) => (sel.length && sel.every((k) => k[f] === sel[0][f]) ? sel[0][f] : null);
    const changes = sel.filter((k) => (want.actuation !== null && Math.abs(k.a - want.actuation) > 0.01) || (want.rapid !== null && k.rt !== want.rapid) || (want.sensitivity !== null && Math.abs(k.s - want.sensitivity) > 0.01)).length;
    const nowA = same('a'), nowRt = same('rt'), nowS = same('s');
    const step = (field, min, max, now) => {
      const value = want[field] !== null ? want[field] : now;
      const set = (v) => { want[field] = Math.round(clamp(v, min, max) * 10) / 10; draw(); };
      return h('div.cpStep', null,
        h('button.round', { disabled: !sel.length, onclick: () => set((value === null ? 1 : value) - 0.1), 'aria-label': 'Less' }, icon('remove')),
        h('span.cpValue' + (want[field] !== null ? '.set' : ''), null, value === null ? (sel.length ? 'Mixed' : '-') : value.toFixed(1) + ' mm'),
        h('button.round', { disabled: !sel.length, onclick: () => set((value === null ? 1 : value) + 0.1), 'aria-label': 'More' }, icon('add')),
        want[field] !== null ? h('button.pill.quiet', { onclick: () => { want[field] = null; draw(); } }, 'Leave') : null);
    };
    let armed = false;
    const apply = h('button.pill.cpApply', { disabled: !changes, onclick: async () => {
      if (!armed) { armed = true; apply.textContent = 'Tap again to save to the keyboard'; return; }
      apply.disabled = true; apply.textContent = 'Saving...';
      const args = { keys: [...picked] };
      for (const f of ['actuation', 'rapid', 'sensitivity']) if (want[f] !== null) args[f] = want[f];
      const t = await act('centerpiece', 'applyKeys', args);
      if (!body.isConnected) return;
      if (t) { tuning = t; want.actuation = want.rapid = want.sensitivity = null; toast('Saved on the keyboard.'); }
      else await load();
      draw();
    } }, changes ? 'Apply to ' + changes + (changes === 1 ? ' key' : ' keys') : sel.length ? 'Choose a new value' : 'Tap keys to choose them');

    body.replaceChildren(
      h('div.cpChips', null, CP_GROUPS.map(([name, keys]) => h('button.chip', { onclick: () => { picked.clear(); keys().forEach((i) => picked.add(i)); draw(); } }, name)),
        h('span.sub', null, sel.length ? sel.length + ' chosen' : 'Nothing chosen')),
      board,
      h('div.cpControls', null,
        h('div.cpControl', null, h('b', null, 'Actuation'), h('span.sub', null, 'How far down a key goes before it counts'), step('actuation', 0.2, 3.9, nowA)),
        h('div.cpControl', null, h('b', null, 'Rapid trigger'), h('span.sub', null, 'Lets go as soon as the key starts rising'),
          h('div.cpSeg', null, [['Leave', null], ['On', true], ['Off', false]].map(([label, v]) =>
            h('button' + ((want.rapid === v) ? '.on' : ''), { disabled: !sel.length, onclick: () => { want.rapid = v; draw(); } }, label + (v !== null && nowRt === v && want.rapid === null ? ' (now)' : ''))))),
        h('div.cpControl', null, h('b', null, 'Sensitivity'), h('span.sub', null, 'Rapid trigger travel'), step('sensitivity', 0.2, 1.0, nowS)),
        apply));
  };
  load();
}

/* ---------- The mouse ---------- */

const CP_BHOP = ['Off', 'Scroll up', 'Scroll down', 'Both'];
const cpMouseLine = (m) => (m ? [m.family, m.dpi ? m.dpi + ' DPI' : '', m.lod ? 'LOD ' + m.lod.toFixed(1) + ' mm' : '', m.polling ? m.polling + ' Hz' : '', m.battery != null ? m.battery + '%' : ''].filter(Boolean).join(' · ') : '');

// Each setting changes when tapped, then shows what the mouse kept.
function cpMouse() {
  const at = sheetLayer(true);
  const body = h('div.cpSheet', null, h('p.cpNote', null, 'Reading the mouse...'));
  const title = h('b', null, 'Mouse');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), title, h('button.pill.quiet', { onclick: () => load() }, 'Read again')), body);
  let m = null, dpi = 0, busy = false;
  const mice = (cpNow() && cpNow().mice) || [];
  let which = mice[0] || '';
  const chooser = () => (mice.length > 1 ? h('div.cpChips', null, mice.map((x) => h('button.chip' + (x === which ? '.on' : ''), { onclick: () => { if (x !== which) { which = x; load(); } } }, x === 'slx' ? 'Starlight X' : 'ULX'))) : '');
  const load = async () => {
    body.replaceChildren(h('p.cpNote', null, 'Reading the mouse...'));
    const r = await act('centerpiece', 'readMouse', { which });
    if (!body.isConnected) return;
    if (!r) { body.replaceChildren(chooser(), h('p.cpNote', null, 'The mouse did not answer. Wake it with a click, then tap Read again.')); return; }
    m = r; dpi = m.dpi || 800; draw();
  };
  const set = async (what, value) => {
    if (busy) return;
    busy = true; body.classList.add('busy');
    const r = await act('centerpiece', 'setMouse', { which, what, value });
    busy = false; body.classList.remove('busy');
    if (!body.isConnected) return;
    if (r) { m = r; dpi = m.dpi || dpi; }
    draw();
  };
  const chips = (list, now, what, label) => h('div.cpChips', null, list.map((v) =>
    h('button.chip' + (now === v ? '.on' : ''), { onclick: () => { if (now !== v) set(what, v); } }, label ? label(v) : String(v))));
  const section = (name, sub, ...kids) => h('div.cpControl', null, h('b', null, name), h('span.sub', null, sub), ...kids);
  const draw = () => {
    title.textContent = m.family + (m.firmware ? ' · firmware ' + m.firmware : '') + (m.battery != null ? ' · ' + m.battery + '%' : '');
    const lods = m.family === 'ULX' ? [0.7, 1, 2] : [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2];
    const step = (d) => { dpi = clamp(dpi + d, 100, 12800); draw(); };
    body.replaceChildren(chooser(), h('div.cpControls.cpMouse', null,
      section('DPI', 'Tap a preset, or fine-tune and tap Set',
        chips([400, 800, 1600, 3200, 6400], m.dpi, 'dpi'),
        h('div.cpStep', null, h('button.round', { onclick: () => step(-50), 'aria-label': 'Less' }, icon('remove')),
          h('span.cpValue' + (dpi !== m.dpi ? '.set' : ''), null, dpi),
          h('button.round', { onclick: () => step(50), 'aria-label': 'More' }, icon('add')),
          dpi !== m.dpi ? h('button.pill', { onclick: () => set('dpi', dpi) }, 'Set ' + dpi) : null)),
      section('Lift-off distance', 'How high the mouse can lift before it stops tracking',
        chips(lods, m.lod === null ? null : Math.round(m.lod * 10) / 10, 'lod', (v) => v.toFixed(1) + ' mm')),
      m.bhop !== null && m.bhop !== undefined ? section('Bhop mode', 'Scrolling that keeps repeating, for bunny hopping',
        chips([0, 1, 2, 3], m.bhop, 'bhop', (v) => CP_BHOP[v]),
        m.bhop ? chips([100, 500, 1000, 1500], m.bhopMs, 'bhopMs', (v) => v + ' ms') : null) : null,
      m.polling ? section('Polling rate', 'Higher is smoother but uses more battery', chips([500, 1000, 2000, 4000, 8000], m.polling, 'polling', (v) => v + ' Hz')) : null,
      m.motionSync !== null && m.motionSync !== undefined ? section('Motion sync', 'Lines sensor readings up with polling', chips([1, 0], m.motionSync, 'motionSync', (v) => (v ? 'On' : 'Off'))) : null));
  };
  load();
}

/* ---------- The tile ---------- */

TYPES.centerpiece = {
  fields: [['label', 'Title', 'text']],
  build(t, node, spot) {
    const title = h('b'), status = h('span.sub');
    const hero = h('div.cpHero'), heroName = h('span.cpHeroName'), msg = h('div.cpTileMsg');
    const strip = h('div.cpStrip');
    const mouseText = h('span'), mouseRow = h('button.cpMouseRow', { onclick: cpMouse }, icon('mouse'), mouseText);
    node.classList.add('centerpiece');
    node.classList.toggle('short', spot.h < 4);
    node.classList.toggle('narrow', spot.w < 6);
    hero.append(heroName);
    node.append(
      h('div.top', null, icon('keyboard'), title, status,
        press('mouse', 'Mouse settings', cpMouse), press('gauge', 'Key actuation', cpKeys), press('layers', 'Skins', cpSkins)),
      hero, strip, mouseRow, msg);
    let shown = '';
    return (d) => {
      const c = cpNow(d);
      setText(title, t.label || 'Finalmouse');
      mouseRow.hidden = !c || !c.mouse;
      setText(mouseText, c && c.mouseNow ? cpMouseLine(c.mouseNow) : 'Mouse: tap to see its settings');
      node.classList.toggle('missing', !c || !c.plugged);
      if (c && c.plugged && !c.slots && !c.doing && !cpAsked) { cpAsked = true; act('centerpiece', 'refresh'); }
      const key = JSON.stringify(c ? [c.plugged, c.slots, c.active, c.doing, Math.round((c.sent / (c.size || 1)) * 50), c.error, c.note] : null);
      if (key === shown) return;
      shown = key;
      if (!c || !c.plugged) {
        setText(status, 'Not plugged in');
        heroName.textContent = 'Plug in the Centerpiece keyboard';
        cpPic('', hero); strip.replaceChildren(); msg.replaceChildren();
        return;
      }
      const slots = c.slots || [], now = slots.find((s) => s.slot === c.active);
      setText(status, c.doing ? c.doing + (c.size ? ' ' + Math.round((c.sent / c.size) * 100) + '%' : '...') : now ? 'Slot ' + now.slot + ' · ' + cpKind(now.ext) : '');
      heroName.textContent = now ? now.name : c.doing ? 'Reading the keyboard...' : 'Tap Skins to see what is on the keyboard';
      cpPic(now ? 'thumb=' + now.id : '', hero);
      strip.replaceChildren(...slots.map((s) => {
        const on = s.slot === c.active;
        return h('button.cpSlot' + (on ? '.on' : '') + (s.empty ? '.empty' : ''), { disabled: s.empty || !!c.doing, 'aria-label': 'Show ' + (s.empty ? 'slot ' + s.slot : s.name),
          onclick: () => { if (!on) act('centerpiece', 'select', { slot: s.slot }); } },
        cpFace('', s, s.empty ? '' : 'thumb=' + s.id), h('span.cpSlotName', null, s.empty ? 'Empty' : s.name));
      }));
      msg.replaceChildren(c.error || c.doing ? cpStatus(c) : '');
    };
  }
};

CATALOG_GROUPS.push(['Finalmouse', 'The Centerpiece keyboard and Finalmouse mice plugged into this PC: skins, key actuation and mouse settings']);
CATALOG.push(
  ['Finalmouse', 'Finalmouse keyboard and mouse', 'keyboard', { type: 'centerpiece', w: 8, h: 5 }],
  ['Finalmouse', 'Finalmouse (wide)', 'keyboard', { type: 'centerpiece', w: 14, h: 4 }]);

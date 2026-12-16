// Nanoleaf lights.

const lightList = () => (S.data.lights && S.data.lights.list) || [];
// The rooms as Nanoleaf Desktop has them, each light on its own (older companions send none).
const lightRooms = (d) => ((d || S.data).lights && (d || S.data).lights.rooms) || null;
// A light by id, whether it is in the list (rooms as one) or only in a room.
const lightById = (d, id) => { const x = (d || S.data).lights || {}; return (x.list || []).concat(...(x.rooms || []).map((r) => r.lights)).find((l) => l.id === id); };
// Why a light can't be used right now, in a few words.
// Pressing their switch makes Nanoleaf Desktop jump to the front for a moment; focus is handed straight back.
const WINDOW_ONLY = '⚠ On/off only. Switching flicks Nanoleaf Desktop to the front for a moment';
// Lights on old firmware are switched through Nanoleaf Desktop's window, which has to be open on its Rooms page.
const lightWhy = (l) => !l ? '' : !l.offline ? (l.windowOnly ? WINDOW_ONLY : '') : /minimised/i.test(l.problem || '') ? 'Restore Nanoleaf window'
  : /Rooms page/i.test(l.problem || '') ? 'Open Nanoleaf Rooms page' : /Open Nanoleaf Desktop's window/i.test(l.problem || '') ? 'Open Nanoleaf Desktop'
  : /firmware/i.test(l.problem || '') ? 'Nanoleaf app only' : l.problem === 'Connecting' ? 'Connecting...' : 'Not answering';
function lightColumn(l, f, more) {
  const why = h('span.lightWhy'), power = h('span.lightPower');
  const node = h('div.column', null, f.node, why, power, more);
  return { node, update(d) {
    const now = lightById(d, l.id), p = nlWatts(nlFor(l.id, d));
    f.update(d); setText(why, lightWhy(now)); why.classList.toggle('warn', !!(now && !now.offline && now.windowOnly));
    setText(power, wattsText(p)); power.title = p && p.estimated ? 'Estimated by Nanoleaf' : '';
  } };
}
const COLORS = [['Warm white', '#ffc98a', 2700], ['Soft white', '#ffe3c4', 4000], ['Cool white', '#eef4ff', 6500], ['Red', '#ff1a1a'], ['Orange', '#ff6a00'], ['Yellow', '#ffd000'],
  ['Green', '#12d63a'], ['Teal', '#00c8b4'], ['Blue', '#1450ff'], ['Purple', '#8a2cff'], ['Pink', '#ff3fb0']];

function lightSource(id) {
  const of = (d) => id ? [lightById(d, id)].filter((l) => l && !l.offline) : ((d.lights && d.lights.list) || []).filter((l) => !l.offline);
  return {
    label: id ? (lightById(null, id) || { name: 'Light' }).name : 'All lights', icon: 'light', offText: 'Off', slow: 250,
    get: (d) => { const l = of(d), on = l.filter((x) => x.on); return l.length ? { value: (on[0] || l[0]).brightness, muted: !on.length } : null; },
    set: (value) => act('lights', 'brightness', { id, value }),
    tap: (off) => act('lights', 'power', { id, value: !off })
  };
}

function setLightColor(id, hex, kelvin) {
  const n = parseInt(hex.slice(1), 16);
  return act('lights', 'color', { id, r: n >> 16, g: (n >> 8) & 255, b: n & 255, kelvin: kelvin || 0 });
}

// Stays open after each pick, over whatever list it was opened from.
function lightSheet(id, name) {
  // One highlight across both groups: a scene and a colour can't both be showing.
  openSheet(name, async () => [
    { heading: 'Scenes', note: 'Moving effects saved on the light' },
    ...await rowsOf(act('lights', 'effects', { id }), (e) => ({ title: e.name, icon: 'star', active: e.active, stay: true, choice: 'look', tap: pick('lights', 'effect', { id, name: e.name }) })),
    { heading: 'Colours', note: 'One steady colour' },
    ...COLORS.map(([title, hex, kelvin]) => ({ title, color: hex, stay: true, choice: 'look', tap: () => setLightColor(id, hex, kelvin) })),
    // Playlists, the scene maker, paint, circadian, 4D, identify and power: only what these lights support.
    ...nlRows(id)
  ], true);
}

const lightRow = (l) => ({ title: l.name, sub: l.offline ? l.problem || 'Not answering' : l.windowOnly ? '⚠ On/off only. Nanoleaf flicks to front' : l.effects ? 'Scenes and colours' : 'Colours', icon: 'light', stay: true, tap: () => lightSheet(l.id, l.name) });

// One room's lights switched together: the room's own id when it has one, otherwise each light that answers.
function roomPower(r, value) {
  if (r.id) return act('lights', 'power', { id: r.id, value });
  return Promise.all(r.lights.filter((l) => !l.offline).map((l) => act('lights', 'power', { id: l.id, value })));
}

TOGGLES.lights = ['Nanoleaf', 'light', 'light', (d) => (d.lights && d.lights.list && d.lights.list.length ? d.lights.list.some((l) => l.on) : undefined), (on) => act('lights', 'power', { value: on }), () => menus.lights[2]()];

menus.lights = ['Scenes and colours', 'palette', () => openSheet('Lights', async () => [
  ...(S.data.lights && S.data.lights.appRunning ? [{ heading: 'Screen sync', note: 'PC mirror: the Desk lights follow this PC. TV mirror: the living room follows the TV. Tap a running one to stop' },
    ...(tvOf(S.data) ? [{ title: 'TV mirror', sub: tvOn(S.data) === undefined ? "Can't reach the TV controller" : tvOn(S.data) ? 'Running: tap to stop' : 'The TV and the ' + tvOf(S.data)[0].room + ' lights', icon: 'screen', active: !!tvOn(S.data), stay: true, tap: async () => { await setTvMirror(!tvOn(S.data)); } }] : []),
    { title: 'What each covers', sub: 'Lights left out, and why', icon: 'screen', stay: true, tap: () => screenSyncPopup() },
    ...MIRROR_MODES.map(([mode, sub]) => { const m = mirrorOf(S.data), on = !!(m && m.running && m.mode === mode); return { title: mode, sub: on ? 'Running' : sub, icon: 'screen', active: on, stay: true, tap: async () => { await setMirror(!on, mode); } }; })] : []),
  ...(lightRooms() ? lightRooms().flatMap((r, i) => [{ heading: r.name, note: i ? '' : 'Rooms as in Nanoleaf Desktop. Tap a light for its scenes and colours' }, ...r.lights.map(lightRow)])
    : [{ heading: 'Each light', note: 'Tap one for its scenes and colours' }, ...lightList().map(lightRow)]),
  ...(lightList().length > 1 ? [{ heading: 'All lights', note: 'One colour on every light' },
    ...COLORS.map(([title, hex, kelvin]) => ({ title, color: hex, stay: true, choice: true, tap: () => setLightColor('', hex, kelvin) }))] : []),
  ...(nlAll().length ? [{ heading: 'Nanoleaf Desktop', note: 'Playlists, making scenes, circadian, 4D and power' }, { title: 'Playlists and more', icon: 'playlist', stay: true, tap: () => menus.nanoleafMore[2]() }] : [])
])];

/* ---------- Screen sync: Nanoleaf Desktop mirrors the screen to the lights ---------- */

const MIRROR_MODES = [['4D', 'Follows the screen edges'], ['Tranquility', 'Slow, calm colours from the screen'], ['Flow', 'Colours flow across the lights'], ['Chameleon', 'One colour matching the screen']];
const mirrorOf = (d) => (d && d.lights && d.lights.mirror) || null;

const setMirror = (on, mode) => act('lights', 'mirror', { value: on, mode: mode || '' });

// A row of buttons: tap a mode to sync the lights to the screen in that mode, tap the lit one to stop.
function mirrorBar() {
  const buttons = MIRROR_MODES.map(([mode]) => h('button.pill.quiet', { onclick: () => { const m = mirrorOf(S.data); setMirror(!(m && m.running && m.mode === mode), mode); } }, mode));
  const tv = h('button.pill.quiet', { onclick: () => setTvMirror(!tvOn(S.data)) }, 'TV mirror');
  const node = h('div.mirrorBar', null, h('span', null, 'PC mirror'), ...buttons, tv);
  const update = () => {
    const m = mirrorOf(S.data);
    node.hidden = !(S.data.lights && S.data.lights.appRunning);
    buttons.forEach((b, i) => b.classList.toggle('quiet', !(m && m.running && m.mode === MIRROR_MODES[i][0])));
    tv.hidden = !tvOf(S.data);
    tv.classList.toggle('quiet', !tvOn(S.data));
  };
  update();
  return { node, update };
}

// Screen sync opens the choice of the PC mirror (Nanoleaf Desktop, the Desk lights) or the TV mirror (the 4D controller and the
// living room), and shows on while either runs. The PC and TV switches each switch one straight away.
const pcOn = (d) => { const m = mirrorOf(d); return m ? !!m.running : undefined; };
const anyOn = (d) => { const p = pcOn(d), t = tvOn(d); return p || t ? true : p === undefined && t === undefined ? undefined : false; };
TOGGLES.screenSync = ['Screen sync', 'screen', 'screen', (d) => anyOn(d), () => screenSyncPopup(), () => screenSyncPopup(), () => ['Tap to choose PC or TV', screenSyncPopup]];
TOGGLES.pcSync = ['PC mirror', 'screen', 'screen', (d) => pcOn(d), (on) => setMirror(on), () => screenSyncPopup()];
TOGGLES.tvSync = ['TV mirror', 'screen', 'screen', (d) => tvOn(d), (on) => setTvMirror(on), () => screenSyncPopup(), () => ["Can't read it: tap for details", screenSyncPopup]];

// Every light across the whole panel; new lights appear by themselves.
menus.lightwall = ['Nanoleaf', 'light', () => {
  const list = h('div.columns'), sheet = $('sheet'), sync = mirrorBar(), watts = h('span.lightPower');
  let key = null, faders = [];
  let switches = [];
  const allOn = h('button.pill', { onclick: () => act('lights', 'power', { value: true }) }, 'All on');
  const allOff = h('button.pill', { onclick: () => act('lights', 'power', { value: false }) }, 'All off');
  const column = (l) => lightColumn(l, fader(lightSource(l.id)), press('palette', l.name + ' scenes and colours', () => lightSheet(l.id, l.name)));
  const refresh = () => {
    sync.update();
    const total = nlWatts(nlAll());
    setText(watts, total ? 'Using ' + wattsText(total) : ''); watts.title = total && total.estimated ? 'Partly estimated by Nanoleaf' : '';
    const rooms = lightRooms(), lights = lightList();
    const next = rooms ? JSON.stringify(rooms.map((r) => [r.name, r.id, r.lights.map((l) => l.id + l.name)])) : lights.map((l) => l.id + l.name).join();
    if (next !== key) {
      key = next;
      list.classList.toggle('lightRooms', !!rooms);
      if (rooms && rooms.length) {
        // A box per room, as in Nanoleaf Desktop, with a switch for the whole room.
        faders = []; switches = [];
        list.replaceChildren(...rooms.map((r) => {
          const cols = r.lights.map(column);
          faders.push(...cols);
          const sw = h('button.pill.quiet', { onclick: () => roomPower(r, !r.lights.some((l) => !l.offline && l.on)) });
          switches.push([sw, r]);
          const box = h('section.lightRoom', null, h('div.lightRoomTop', null, h('b', null, r.name), sw), h('div.lightRoomCols', null, ...cols.map((c) => c.node)));
          box.style.setProperty('--n', String(r.lights.length));
          return box;
        }));
      } else {
        faders = lights.map(column); switches = [];
        // No lights yet: what to do, with the button that does it, in a normal-sized sheet.
        list.replaceChildren(...(lights.length ? faders.map((c) => c.node)
          : [h('div.lwEmpty', null, h('span.connMark.big', null, icon('light')), h('b', null, 'No lights yet'),
            h('span.sub', null, 'Add your Nanoleaf lights once, and every light shows here with its own slider.'),
            typeof connSetupButton === 'function' ? connSetupButton('nanoleaf', 'Add lights', 'add') : null)]));
      }
      const none = !lights.length && !(rooms && rooms.length);
      allOn.hidden = allOff.hidden = none;
      sheet.classList.toggle('wide', !none);
    }
    faders.forEach((f) => f.update(S.data));
    // Each room's switch says what tapping it does, from the room as it is now.
    for (const [sw, r] of switches) {
      const now = (lightRooms() || []).find((x) => x.name === r.name) || r;
      Object.assign(r, now);
      const up = now.lights.filter((l) => !l.offline);
      sw.disabled = !up.length;
      setText(sw, !up.length ? 'Offline' : (up.some((l) => l.on) ? 'Turn off' : 'Turn on') + (up.some((l) => l.windowOnly) ? ' ⚠' : ''));
      sw.title = up.some((l) => l.windowOnly) ? 'Includes a light switched through Nanoleaf Desktop, which jumps to the front for a moment' : '';
    }
  };
  sheet.replaceChildren(h('div.sheetTop', null, press('back', 'Back', closeSheet), h('b', null, 'Lights'), allOn, allOff, sync.node, watts), list);
  sheet.classList.remove('full');
  sheet.classList.add('wide');
  sheet.hidden = false;
  refresh();
  const timer = setInterval(() => { if (list.isConnected && !sheet.hidden) refresh(); else clearInterval(timer); }, 500);
}];

TYPES.lights = {
  fields: [],
  compact: {
    label: 'Lights', icon: 'light', when: (s) => (s.w * CELL) / Math.max(1, lightList().length) < 80,
    summary: () => { const l = lightList(), on = l.filter((x) => x.on).length; return !l.length ? 'No lights yet' : on ? on + ' of ' + l.length + ' on' : 'All off'; }
  },
  build(t, node, spot) {
    const list = h('div.columns');
    let key = null, faders = [];
    node.append(list);
    return (d) => {
      const lights = lightList(), next = lights.map((l) => l.id + l.name).join();
      if (next !== key) {
        key = next;
        faders = lights.map((l) => lightColumn(l, fader(lightSource(l.id)), spot.h > 3 && press('palette', l.name + ' scenes and colours', () => lightSheet(l.id, l.name))));
        list.replaceChildren(...(lights.length ? faders.map((c) => c.node)
          : [h('p.problem', null, 'Pair your Nanoleaf lights on your PC: open the editor from the tray icon, then Connections.')]));
      }
      faders.forEach((f) => f.update(d));
    };
  }
};

CATALOG.push(['Nanoleaf', 'Lights button', 'light', { type: 'menu', what: 'lightwall', w: 2, h: 2 }], ['Nanoleaf', 'Nanoleaf lights', 'light', { type: 'lights', w: 4, h: 4 }], ['Nanoleaf', 'All lights slider', 'light', { type: 'fader', source: 'light', w: 2, h: 4 }],
  ['Nanoleaf', 'Lights switch', 'light', { type: 'toggle', what: 'lights', w: 2, h: 2 }], ['Nanoleaf', 'Scenes and colours', 'palette', { type: 'menu', what: 'lights', w: 2, h: 2 }],
  ['Nanoleaf', 'Screen sync: PC or TV', 'screen', { type: 'toggle', what: 'screenSync', w: 2, h: 2 }], ['Nanoleaf', 'PC mirror switch', 'screen', { type: 'toggle', what: 'pcSync', w: 2, h: 2 }], ['Nanoleaf', 'TV mirror switch', 'screen', { type: 'toggle', what: 'tvSync', w: 2, h: 2 }]);
CONTROLS_EXTRA.push(['PC mirror on', 'lights.mirror', { value: true }], ['PC mirror off', 'lights.mirror', { value: false }],
  ['TV mirror on', 'lights.screenSync', { which: 'tv', value: true }], ['TV mirror off', 'lights.screenSync', { which: 'tv', value: false }]);
CONTROLS_EXTRA.push(['All lights on', 'lights.power', { value: true }], ['All lights off', 'lights.power', { value: false }], ['All lights 30%', 'lights.brightness', { value: 30 }], ['All lights 100%', 'lights.brightness', { value: 100 }]);

/* ---------- Pairing, on the Connections page ---------- */

function lightCard() {
  const lamps = (S.data.lights && S.data.lights.lamps) || [];
  const refresh = () => setTimeout(() => { if (drawer) drawer(); }, 3200);
  const usb = lightList().some((l) => l.id === 'usb');
  const x0 = S.data.lights || {}, app = x0.app || [];
  const note = h('p'), button = h('button');
  let seen = lamps.length;
  button.onclick = async () => {
    const busy = S.data.lights && S.data.lights.pairing;
    await act('lights', busy ? 'stopPairing' : 'pairAll');
    setTimeout(show, 600);
  };
  const show = () => {
    const x = S.data.lights || {}, count = (x.lamps || []).length;
    // Never redraw while someone is typing in this box.
    if (count !== seen && !document.activeElement.closest('.card input')) { seen = count; if (drawer) drawer(); return; }
    setText(button, x.pairing ? 'Stop pairing' : 'Pair Wi-Fi lights');
    setText(note, !x.pairing ? '' : x.waiting && x.waiting.length ? 'Waiting for ' + x.waiting.length + ': ' + x.waiting.join(', ') : 'Looking for lights...');
  };
  const timer = setInterval(() => { if (button.isConnected) show(); else clearInterval(timer); }, 1000);
  show();
  return h('div.card', null, h('b', null, 'Nanoleaf'),
    usb ? h('p', null, 'USB lightstrip: connected, no pairing needed.') : null,
    h('p', null, x0.appRunning ? 'Through Nanoleaf Desktop (Thread and Bluetooth lights): ' + (app.length ? app.length + ' found. Names and rooms come from the Nanoleaf app.' : 'none besides the ones paired below.')
      : 'Thread lights such as bulbs and strips appear by themselves while Nanoleaf Desktop is running on this PC.'),
    // Lights that need a look fold into one line, so a long list does not stretch the card.
    (() => {
      const bad = app.filter((l) => l.problem);
      return bad.length ? h('details.lightProblems', null, h('summary', null, bad.length + (bad.length === 1 ? ' light needs' : ' lights need') + ' a look'),
        ...bad.map((l) => h('p', null, h('b', null, l.name), ': ' + l.problem + '.'))) : null;
    })(),
    h('ol', null, h('li', null, 'Press Pair Wi-Fi lights. It keeps trying for 10 minutes.'),
      h('li', null, 'In the Nanoleaf app, open each light\'s settings and choose Connect to API. For Shapes you can hold the power button for 5 to 7 seconds instead.'),
      h('li', null, 'Each light joins by itself within a few seconds.')),
    button, note,
    lamps.length ? h('p', null, 'Lights with the same room name work as one.') : null,
    ...lamps.map((l) => h('div.step', null,
      h('input', { type: 'text', value: l.name, 'aria-label': 'Light name', onchange: (e) => act('lights', 'rename', { id: l.id, name: e.target.value }) }),
      h('input', { type: 'text', value: l.room || '', placeholder: 'Room', 'aria-label': 'Room for ' + l.name, onchange: (e) => { act('lights', 'room', { id: l.id, name: e.target.value }); } }),
      press('trash', 'Remove ' + l.name, async () => { await act('lights', 'remove', { id: l.id }); refresh(); }))));
}
/* ---------- Backgrounds: switch between the saved videos and pictures from the Edge ---------- */

menus.backgrounds = ['Backgrounds', 'picture', () => openSheet('Backgrounds', async () => {
  const items = await backgroundList().catch(() => []);
  const t = theme();
  const on = (x) => (x.slot[0] === 'v' ? !!t.video && (t.videoSlot || 'v1') === x.slot : t.picSlot === x.slot);
  const row = (x) => ({ title: x.name || (x.slot[0] === 'v' ? 'Video ' : 'Picture ') + x.slot[1], icon: x.slot[0] === 'v' ? 'video' : 'picture', active: on(x), choice: 'bg', stay: true, tap: () => useBackground(x) });
  const videos = items.filter((x) => x.slot[0] === 'v'), pictures = items.filter((x) => x.slot[0] === 'p');
  return [
    ...(videos.length ? [{ heading: 'Videos' }, ...videos.map(row)] : []),
    ...(pictures.length ? [{ heading: 'Pictures' }, ...pictures.map(row)] : []),
    ...(items.length ? [] : [{ heading: 'Nothing saved yet', note: 'Add videos and pictures in the editor, under Look' }]),
    { heading: 'Plain' }, { title: 'No picture or video', icon: 'close', active: !t.video && !t.picSlot && !t.image, choice: 'bg', stay: true, tap: () => useBackground(null) },
    { heading: 'Themes', note: 'Colours for the tiles and text' },
    ...Object.entries(THEMES).map(([name, x]) => ({ title: name, color: x.accent, active: t.accent === x.accent && t.tile === x.tile, choice: 'theme', stay: true, tap: () => { S.config.theme = Object.assign(theme(), x); commit(); } }))
  ];
}, true)];

CATALOG.push(['Panel', 'Backgrounds and themes', 'picture', { type: 'menu', what: 'backgrounds', w: 2, h: 2 }]);

/* ---------- Everything else Nanoleaf Desktop offers: layouts, scene maker, paint, playlists, circadian, 4D, power ---------- */
// Drawn from what each light reports (companion\Lights.cs), never from a list of models: a new light shows its own
// shape and only the controls it supports.

const nlAll = (d) => { const x = (d || S.data).lights; return (x && x.nanoleaf) || []; };
// The Nanoleaf Desktop lights an id names: one light, a room, or all of them ('').
const nlFor = (id, d) => nlAll(d).filter((x) => !id || x.ids.indexOf(id) >= 0);
const nlBySerial = (serial) => nlAll().find((x) => x.serial === serial);
// Actions on several lights say which ones failed.
const nlDone = (r) => { if (r && r.failed && r.failed.length) toast(r.failed.join(' ')); return r; };
function nlWatts(list) {
  const known = list.filter((x) => x.power);
  return known.length ? { watts: Math.round(known.reduce((n, x) => n + x.power.watts, 0) * 10) / 10, estimated: known.some((x) => x.power.estimated) } : null;
}
const wattsText = (p) => !p ? '' : (p.estimated ? '~' : '') + p.watts + ' W';
const cap1 = (s) => (s || '').charAt(0).toUpperCase() + (s || '').slice(1);
// The id a light's own scenes and colours use: the one the lights list knows it by.
const nlLightId = (x) => x.ids.find((i) => lightById(null, i)) || x.ids[0];

function hexToHsv(hex) {
  const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const top = Math.max(r, g, b), low = Math.min(r, g, b), d = top - low;
  let hue = 0;
  if (d) hue = top === r ? ((g - b) / d) % 6 : top === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: Math.round(((hue * 60) + 360) % 360), s: Math.round(top ? (d / top) * 100 : 0), v: Math.round(top * 100) };
}

// Styles for these controls live here, so the shared style sheet stays as it is.
document.head.append(h('style', null, `
.nlBody { display: flex; flex-direction: column; gap: 12px; overflow: auto; padding: 4px 2px 14px; }
.nlRow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.nlRow > .pill { margin-top: 0; padding: 10px 18px; }
.nlRow > b { min-width: 7em; }
.nlNote { margin: 0; font-size: 0.8em; opacity: 0.7; }
.nlGrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
.nlField { display: flex; flex-direction: column; gap: 4px; font-size: 0.85em; }
.nlBody input[type=number], .nlBody input[type=text], .nlBody select { padding: 8px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; font: inherit; }
.nlBody select option { color: #000; }
.nlField input[type=range] { width: 100%; }
.nlSwatch { width: 38px; height: 38px; border-radius: 50%; border: 2px solid var(--line); }
.nlSwatch.on { box-shadow: 0 0 0 3px var(--accent); }
.nlLayout { width: 100%; max-height: 46vh; touch-action: none; }
.nlLayout .part { stroke: color-mix(in srgb, var(--text) 35%, transparent); stroke-width: 2; vector-effect: non-scaling-stroke; }
.nlZones { display: flex; flex-wrap: wrap; gap: 3px; }
.nlZones .part { flex: 1 0 22px; height: 44px; border-radius: 4px; border: 1px solid var(--line); }
.lightPower { font-size: 0.72em; text-align: center; opacity: 0.65; }
.lightPower:empty { display: none; }
.nlTiles { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; padding: 10px; overflow: auto; }
.nlTile { display: flex; flex-direction: column; gap: 4px; align-items: stretch; padding: 8px; border-radius: 12px; background: color-mix(in srgb, var(--text) 6%, transparent); color: inherit; font: inherit; text-align: left; }
.nlTile svg { flex: 1; min-height: 60px; }
.nlTile .nlZones .part { height: 18px; flex-basis: 8px; }
.nlTile .sub { font-size: 0.75em; opacity: 0.65; }
`));

// A drawing of a light from its layout: panels with their real shapes and places, or a strip's zones in a row.
// fill(id) gives each part's colour; tap(id) makes the parts tappable (paint mode).
function layoutDrawing(shape, fill, tap) {
  if (!shape) return null;
  if (shape.zones) {
    return h('div.nlZones', null, Array.from({ length: shape.zones }, (_, i) => h('div.part', { 'data-id': String(i), style: { background: fill(i) }, onpointerdown: tap ? () => tap(i) : null })));
  }
  const ns = 'http://www.w3.org/2000/svg', side = shape.side || panelSide(shape.panels || []), b = shape.bounds || { xMin: 0, xMax: 0, yMin: 0, yMax: 0 }, pad = side;
  const svg = document.createElementNS(ns, 'svg');
  // Nanoleaf's y axis points up; the screen's points down.
  svg.setAttribute('viewBox', [b.xMin - pad, -(b.yMax + pad), b.xMax - b.xMin + 2 * pad, b.yMax - b.yMin + 2 * pad].join(' '));
  svg.setAttribute('class', 'nlLayout');
  for (const [id, x, y, turn, kind] of shape.panels || []) {
    const k = String(kind).toLowerCase();
    // Sides by shape; a mini triangle is half size; lines and anything unknown are drawn round.
    const sides = panelSides(k);
    const len = /mini|small/.test(k) ? side / 2 : side;
    let node;
    if (sides) {
      // A little smaller than the real panel, so neighbours show a gap.
      const r = 0.9 * len / (2 * Math.sin(Math.PI / sides)), start = (turn || 0) * Math.PI / 180 + (sides === 4 ? Math.PI / 4 : Math.PI / 2);
      node = document.createElementNS(ns, 'polygon');
      node.setAttribute('points', Array.from({ length: sides }, (_, i) => { const a = start + (i * 2 * Math.PI) / sides; return (x + r * Math.cos(a)).toFixed(1) + ',' + (-y - r * Math.sin(a)).toFixed(1); }).join(' '));
    } else {
      node = document.createElementNS(ns, 'circle');
      node.setAttribute('cx', x); node.setAttribute('cy', -y); node.setAttribute('r', len / 3);
    }
    node.setAttribute('class', 'part');
    node.dataset.id = String(id);
    node.style.fill = fill(id);
    if (tap) node.addEventListener('pointerdown', () => tap(id));
    svg.append(node);
  }
  return svg;
}
const panelSides = (k) => (/hex/.test(k) ? 6 : /tri/.test(k) ? 3 : /square|canvas|skylight/.test(k) ? 4 : 0);
// Some lights report no side length (Shapes say 0): worked out from how far apart neighbouring full-size panels sit.
function panelSide(panels) {
  const big = panels.filter((p) => !/mini|small/.test(String(p[4]).toLowerCase()));
  const use = big.length > 1 ? big : panels;
  let d = Infinity;
  for (let i = 0; i < use.length; i++) for (let j = i + 1; j < use.length; j++) d = Math.min(d, Math.hypot(use[i][1] - use[j][1], use[i][2] - use[j][2]));
  if (!Number.isFinite(d) || d <= 0) return 100;
  // Centres of two panels sharing an edge: a triangle's side is √3 times that distance, a hexagon's 1/√3, a square's the same.
  const n = use.length ? panelSides(String(use[0][4]).toLowerCase()) : 0;
  return n === 3 ? d * Math.sqrt(3) : n === 6 ? d / Math.sqrt(3) : d;
}
const shapeIds = (shape) => (shape.zones ? Array.from({ length: shape.zones }, (_, i) => i) : (shape.panels || []).map((p) => p[0]));
const colourPart = (node, colour) => { if (node.tagName === 'DIV') node.style.background = colour; else node.style.fill = colour; };

// A pop-up over the sheet that redraws while it is open.
function nlPopup(title, build) {
  const pop = popup(title);
  const body = h('div.nlBody');
  pop.body.append(body);
  const update = build(body, pop);
  if (update) {
    update();
    const timer = setInterval(() => { if (!body.isConnected) clearInterval(timer); else update(); }, 700);
  }
  return pop;
}

// Extra rows for a light's (or a room's) sheet: only what these lights support.
function nlRows(id) {
  // Lights Nanoleaf Desktop refuses (old firmware) or can't reach get no extra controls.
  const devs = nlFor(id).filter((x) => x.controllable);
  if (!devs.length) return [];
  const many = devs.length > 1, rows = [];
  const lists = (S.data.lights && S.data.lights.playlists) || [];
  if (lists.length && devs.some((x) => x.geometry === 'panels'))
    rows.push({ heading: 'Playlists', note: 'Scenes one after another. Light panels play these' },
      ...lists.map((p) => ({ title: p.name, sub: p.type === 4 ? p.count + (p.count === 1 ? ' scene' : ' scenes') : 'Built into Nanoleaf', icon: 'playlist', stay: true, choice: 'look', tap: async () => nlDone(await act('lights', 'playlist', { id, uuid: p.uuid })) })));
  rows.push({ heading: 'More', note: many ? 'For ' + (id ? 'the lights in ' + ((lightById(null, id) || {}).name || 'this room') : 'every light') : '' });
  if (devs.some((x) => x.make)) rows.push({ title: 'Make a scene', sub: 'Your colours and a motion these lights support', icon: 'edit', stay: true, tap: () => sceneMaker(id) });
  for (const x of devs.filter((d) => d.paint && d.shape)) rows.push({ title: 'Paint' + (many ? ' ' + x.name : ''), sub: 'Colour each ' + (x.geometry === 'zones' ? 'zone' : 'panel') + ' (' + x.parts + ')', icon: 'palette', stay: true, tap: () => paintMode(x.serial) });
  for (const x of devs.filter((d) => d.make)) rows.push({ title: 'Scenes made here' + (many ? ': ' + x.name : ''), sub: 'Play, rename or delete them', icon: 'star', stay: true, tap: () => madeScenes(x.serial) });
  for (const x of devs.filter((d) => d.circadian)) rows.push({ title: 'Circadian lighting' + (many ? ': ' + x.name : ''), sub: circadianSummary(x), icon: 'weather', stay: true, tap: () => circadianPopup(x.serial) });
  for (const x of devs.filter((d) => d.fourD)) rows.push({ title: '4D' + (many ? ': ' + x.name : ''), sub: 'Mode ' + x.fourD.mode + (x.fourD.rhythm ? ', rhythm on' : '') + '. Camera and Sync+', icon: 'camera', stay: true, tap: () => fourDPopup(x.serial) });
  rows.push({ title: 'Identify', sub: 'Flash ' + (many ? 'these lights' : 'the light') + ' to find ' + (many ? 'them' : 'it'), icon: 'light', stay: true, tap: async () => nlDone(await act('lights', 'identify', { id })) });
  const p = nlWatts(devs);
  if (p) rows.push({ title: 'Power: ' + wattsText(p), sub: p.estimated ? 'Estimated: Nanoleaf only measures light panels' : 'Measured by the lights', icon: 'plug', stay: true });
  return rows;
}

function circadianSummary(x) {
  const on = x.fixtures.filter((f) => f.circadian);
  return !x.circadianConfig ? 'Not set up yet' : on.length ? 'On' + (x.fixtures.length > 1 ? ': ' + on.map((f) => f.name).join(', ') : '') : 'Off';
}
const clockText = (m) => (m === undefined || m === null) ? '?' : String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const offsetText = (m) => !m ? '' : ' (' + Math.abs(m) + ' min ' + (m > 0 ? 'after' : 'before') + ')';

/* Circadian: a switch per fixture (front and back apart), and the warm-to-cool timing. */
function circadianPopup(serial) {
  nlPopup('Circadian lighting', (body) => {
    const start = nlBySerial(serial) || {}, cfg = start.circadianConfig || {};
    const switches = h('div.nlRow'), info = h('p.nlNote');
    const num = (key, label, min, max, fallback) => h('label.nlField', null, h('span', null, label),
      h('input', { type: 'number', min, max, step: 1, value: cfg[key] !== undefined && cfg[key] !== null ? cfg[key] : fallback, 'data-key': key }));
    const fields = [num('morningTargetK', 'Morning white (K)', 1200, 6500, 3000), num('daylightTargetK', 'Daytime white (K)', 1200, 6500, 5000), num('eveningTargetK', 'Evening white (K)', 1200, 6500, 2700),
      num('riseRampMinutes', 'Warm-up in the morning (min)', 0, 600, 60), num('fallRampMinutes', 'Wind-down in the evening (min)', 0, 600, 60), num('morningRampMinutes', 'Back to morning white (min)', 0, 600, 30)];
    const save = h('button.pill', { onclick: async () => {
      const config = {};
      for (const f of fields) { const i = f.querySelector('input'); if (i.value === '') return toast('Fill in every time and colour.'); config[i.dataset.key] = Math.round(Number(i.value)); }
      // Keep how the light follows the day: sunrise and sunset, or fixed times.
      const now = (nlBySerial(serial) || {}).circadianConfig || {};
      for (const k of ['sunriseOffsetMinutes', 'sunsetOffsetMinutes', 'riseTimeOfDayMinutes', 'fallTimeOfDayMinutes']) if (now[k] !== undefined && now[k] !== null) config[k] = now[k];
      const r = await act('lights', 'circadianConfig', { serial, config });
      if (r && r.clamped) toast('Saved, changed to what this light can show: ' + Object.keys(r.clamped).map((k) => k.replace('TargetK', '') + ' ' + ((r.clamped[k] && r.clamped[k].applied) || '?') + ' K').join(', ') + '.');
      else if (r !== undefined) toast('Timing saved.');
    } }, 'Save timing');
    body.append(h('p.nlNote', null, 'The light moves from cool white in the day to warm white in the evening by itself.'), switches, info, h('div.nlGrid', null, fields), h('div.nlRow', null, save));
    let key = '';
    return () => {
      const x = nlBySerial(serial);
      if (!x) return;
      const k = JSON.stringify([x.fixtures, x.circadianConfig]);
      if (k === key) return;
      key = k;
      const usable = x.fixtures.filter((f) => f.circadian !== null), many = usable.length > 1;
      switches.replaceChildren(...usable.map((f) => h('button.pill' + (f.circadian ? '' : '.quiet'),
        { onclick: () => act('lights', 'circadian', many ? { serial, fixture: f.id, value: !f.circadian } : { serial, value: !f.circadian }) },
        (many ? cap1(f.name) + ': ' : '') + (f.circadian ? 'On' : 'Off'))));
      const c = x.circadianConfig;
      setText(info, !c ? 'Not set up on this light yet: save the timing first, then switch it on.'
        : c.mode === 'explicit' ? 'Follows fixed times: warms up from ' + clockText(c.riseTimeOfDayMinutes) + ', winds down from ' + clockText(c.fallTimeOfDayMinutes) + '.'
          : 'Follows sunrise' + offsetText(c.sunriseOffsetMinutes) + ' and sunset' + offsetText(c.sunsetOffsetMinutes) + '.');
    };
  });
}

/* 4D controller (NL69): mode, rhythm, camera picture, and which lights join through Sync+. */
const FOURD_MODES = ['off', '1D', '2D', '3D', '4D'];
const CAMERA = [['relativeBrightness', 'Dynamic range', -20, 100], ['contrast', 'Contrast', 0, 100], ['saturation', 'Saturation', 0, 100], ['whiteBalance', 'White balance (K)', 2800, 6500],
  ['exposureCompensation', 'Exposure compensation', -64, 64], ['gain', 'Gain', 0, 128], ['gamma', 'Gamma', 0, 500], ['hueShift', 'Hue shift', -180, 180]];
function fourDPopup(serial) {
  nlPopup('4D', (body) => {
    const modes = FOURD_MODES.map((m) => h('button.pill.quiet', { onclick: () => act('lights', 'fourD', { serial, mode: m }) }, m === 'off' ? 'Off' : m));
    const rhythm = h('button.pill.quiet', { onclick: () => { const x = nlBySerial(serial); act('lights', 'rhythm', { serial, value: !(x && x.fourD && x.fourD.rhythm) }); } }, 'Rhythm');
    let armed = false;
    const reset = h('button.pill.quiet', { onclick: () => { if (!armed) { armed = true; setText(reset, 'Tap again to reset'); return; } armed = false; setText(reset, 'Reset camera'); act('lights', 'camera', { serial, reset: true }); } }, 'Reset camera');
    const sliders = CAMERA.map(([k, label, min, max]) => {
      const value = h('b', null, ''), input = h('input', { type: 'range', min, max, step: 1, onchange: (e) => act('lights', 'camera', { serial, parameters: { [k]: Number(e.target.value) } }), oninput: (e) => setText(value, e.target.value) });
      return { k, input, value, node: h('label.nlField', null, h('span', null, label, ' ', value), input) };
    });
    const sync = h('div.nlRow');
    body.append(h('div.nlRow', null, h('b', null, 'Mode'), ...modes), h('div.nlRow', null, h('b', null, 'Music'), rhythm, h('span.nlNote', null, 'Lights react to sound as well as the screen')),
      h('div.nlRow', null, h('b', null, 'Camera'), h('button.pill.quiet', { onclick: () => act('lights', 'camera', { serial, preset: 'cinematic' }) }, 'Cinematic'),
        h('button.pill.quiet', { onclick: () => act('lights', 'camera', { serial, preset: 'vivid' }) }, 'Vivid'), reset),
      h('div.nlGrid', null, sliders.map((s) => s.node)),
      h('div.nlRow', null, h('b', null, 'Sync+'), h('span.nlNote', null, 'Lights in this room that follow the screen')), sync);
    let syncKey = '';
    return () => {
      const x = nlBySerial(serial);
      if (!x || !x.fourD) return;
      modes.forEach((b, i) => b.classList.toggle('quiet', x.fourD.mode !== FOURD_MODES[i]));
      rhythm.classList.toggle('quiet', !x.fourD.rhythm);
      setText(rhythm, x.fourD.rhythm ? 'Rhythm on' : 'Rhythm off');
      for (const s of sliders) {
        const v = x.camera && x.camera[s.k];
        s.node.hidden = v === undefined || v === null;
        if (s.node.hidden || document.activeElement === s.input) continue;
        s.input.value = v; setText(s.value, v);
      }
      const k = JSON.stringify(x.sync);
      if (k === syncKey) return;
      syncKey = k;
      const list = x.sync || [];
      sync.replaceChildren(...(list.length ? [...list.map((r) => h('button.pill' + (r.enabled ? '' : '.quiet'), { onclick: () => act('lights', 'syncPlus', { serial, receiver: r.id, value: !r.enabled }) }, r.name + (r.enabled ? ': on' : ': off'))),
        h('button.pill.quiet', { onclick: () => act('lights', 'syncPlus', { serial, value: true }) }, 'All on'), h('button.pill.quiet', { onclick: () => act('lights', 'syncPlus', { serial, value: false }) }, 'All off')]
        : [h('span.nlNote', null, 'No lights are set up for Sync+ yet. Add them in Nanoleaf Desktop.')]));
    };
  });
}

/* Colour picks shared by the scene maker and paint mode: the usual colours and any other. */
function colourPicker(current, choose) {
  const swatches = COLORS.map(([title, hex]) => h('button.nlSwatch', { 'aria-label': title, title, style: { background: hex }, onclick: () => choose(hex) }));
  const other = h('input', { type: 'color', value: current() || '#ffffff', 'aria-label': 'Any colour', onchange: (e) => choose(e.target.value) });
  const node = h('div.nlRow', null, ...swatches, other);
  return { node, update: () => { const c = current(); swatches.forEach((s, i) => s.classList.toggle('on', COLORS[i][1] === c)); } };
}

/* The scene maker: a palette and a motion the chosen lights support, previewed on them, then saved. */
async function sceneMaker(id) {
  const pop = popup('Make a scene');
  const body = h('div.nlBody', null, h('p', null, 'Asking the lights what they can do...'));
  pop.body.append(body);
  const info = await act('lights', 'sceneCaps', { id });
  if (!body.isConnected) return;
  if (!info) { pop.close(); return; }
  const caps = info.caps || {}, motions = (caps.motions || []).filter((m) => m.name);
  if (!motions.length) { body.replaceChildren(h('p', null, 'These lights have no motions to choose from.')); return; }
  const most = Math.max(1, caps.maxPaletteSize || 1);
  let motion = motions.find((m) => /fade|flow/i.test(m.name)) || motions[0], options = {};
  const palette = ['#ff6a00', '#8a2cff', '#1450ff'].slice(0, most);
  const effect = () => {
    const e = { motionId: motion.name, palette: { type: 'HSV', colors: palette.map(hexToHsv) } };
    if (Object.keys(options).length) e.motionOptions = Object.assign({}, options);
    return e;
  };
  const name = h('input', { type: 'text', placeholder: 'Scene name', 'aria-label': 'Scene name', maxLength: 40 });
  const optionField = (o) => {
    const now = options[o.name] !== undefined ? options[o.name] : o.defaultValue, title = o.title || o.name;
    const set = (v) => { options[o.name] = v; };
    if (o.values && o.values.length)
      return h('label.nlField', null, h('span', null, title), h('select', { onchange: (e) => set(e.target.value) }, o.values.map((v) => h('option', { value: v, selected: v === now }, v))));
    if (o.type === 'bool') return h('label.nlField', null, h('span', null, title), h('select', { onchange: (e) => set(e.target.value === 'yes') }, h('option', { value: 'yes', selected: !!now }, 'Yes'), h('option', { value: 'no', selected: !now }, 'No')));
    if (o.type === 'string') return h('label.nlField', null, h('span', null, title), h('input', { type: 'text', value: now === undefined ? '' : now, onchange: (e) => set(e.target.value) }));
    const lo = o.minValue !== undefined ? o.minValue : 0, hi = o.maxValue !== undefined ? o.maxValue : Math.max(100, Number(now) || 0), value = h('b', null, String(now));
    return h('label.nlField', null, h('span', null, title + ' ', value),
      h('input', { type: 'range', min: lo, max: hi, step: o.type === 'int' ? 1 : (hi - lo) / 100, value: now, oninput: (e) => setText(value, e.target.value), onchange: (e) => set(Number(e.target.value)) }));
  };
  const preview = async () => nlDone(await act('lights', 'preview', { scenes: info.serials.map((device) => ({ device, effect: effect() })) }));
  const save = async () => {
    const n = name.value.trim();
    if (!n) return toast('Give the scene a name first.');
    const r = await act('lights', 'saveScene', { scenes: info.serials.map((device) => ({ device, effect: Object.assign(effect(), { name: n }) })) });
    if (r !== undefined) { if (!nlDone(r)) toast('Saved ' + n + '. It is with the other scenes now.'); }
  };
  const draw = () => {
    const kinds = [['color', 'Motions'], ['rhythm', 'With sound']];
    body.replaceChildren(...[
      h('p.nlNote', null, 'For ' + info.names.join(', ') + '. Only what ' + (info.names.length > 1 ? 'all of these lights support' : 'this light supports') + ' is shown.'),
      ...kinds.map(([type, label]) => {
        const list = motions.filter((m) => (m.type || 'color') === type);
        return list.length ? h('div.nlRow', null, h('b', null, label), ...list.map((m) => h('button.pill' + (m === motion ? '' : '.quiet'), { title: m.description || '', onclick: () => { motion = m; options = {}; draw(); } }, m.title || m.name))) : null;
      }),
      h('div.nlRow', null, h('b', null, 'Colours'), ...palette.map((c, i) => h('button.nlSwatch', { style: { background: c }, title: 'Remove', 'aria-label': 'Remove this colour', onclick: () => { if (palette.length > 1) { palette.splice(i, 1); draw(); } } })),
        h('span.nlNote', null, palette.length + ' of ' + most + (palette.length > 1 ? '. Tap one to remove it' : ''))),
      palette.length < most ? colourPicker(() => '', (hex) => { palette.push(hex); draw(); }).node : null,
      motion.options && motion.options.length ? h('div.nlGrid', null, motion.options.map(optionField)) : null,
      h('div.nlRow', null, h('button.pill', { onclick: preview }, 'Preview on the lights'), name, h('button.pill', { onclick: save }, 'Save'))].filter(Boolean)); // rows a light lacks are left out
  };
  draw();
}

/* Paint mode: tap a panel or zone to colour it; the light follows live, then it saves as a still scene. */
async function paintMode(serial) {
  const pop = popup('Paint');
  const body = h('div.nlBody', null, h('p', null, 'Loading the layout...'));
  pop.body.append(body);
  const info = await act('lights', 'nlInfo', { serial });
  if (!body.isConnected) return;
  if (!info) { pop.close(); return; }
  const shape = (nlBySerial(serial) || {}).shape;
  if (!shape) { body.replaceChildren(h('p', null, 'This light did not report a layout.')); return; }
  const ids = shapeIds(shape), colours = {};
  let brush = '#ff6a00', live = true, timer = 0;
  for (const i of ids) colours[i] = '#ffc98a';
  const staticData = () => ids.map((i) => { const n = parseInt(colours[i].slice(1), 16); return { id: i, r: n >> 16, g: (n >> 8) & 255, b: n & 255 }; });
  const send = () => { clearTimeout(timer); timer = setTimeout(async () => nlDone(await act('lights', 'preview', { scenes: [{ device: serial, effect: { staticData: staticData() } }] })), 350); };
  let drawing = null;
  const paint = (i, quiet) => {
    colours[i] = brush;
    const node = drawing && drawing.querySelector('[data-id="' + i + '"]');
    if (node) colourPart(node, brush);
    if (live && !quiet) send();
  };
  drawing = layoutDrawing(shape, (i) => colours[i], paint);
  const picker = colourPicker(() => brush, (hex) => { brush = hex; picker.update(); });
  const liveButton = h('button.pill', { onclick: () => { live = !live; liveButton.classList.toggle('quiet', !live); setText(liveButton, live ? 'Live on the light' : 'Not live'); if (live) send(); } }, 'Live on the light');
  const name = h('input', { type: 'text', placeholder: 'Scene name', 'aria-label': 'Scene name', maxLength: 40 });
  body.replaceChildren(h('p.nlNote', null, info.name + ': tap ' + (shape.zones ? 'a zone' : 'a panel') + ' to colour it.'), drawing, picker.node,
    h('div.nlRow', null, h('button.pill.quiet', { onclick: () => { for (const i of ids) paint(i, true); if (live) send(); } }, 'Fill all'), liveButton, name,
      h('button.pill', { onclick: async () => {
        const n = name.value.trim();
        if (!n) return toast('Give the scene a name first.');
        const r = await act('lights', 'saveScene', { scenes: [{ device: serial, effect: { name: n, staticData: staticData() } }] });
        if (r !== undefined) toast('Saved ' + n + '.');
      } }, 'Save')));
  picker.update();
}

/* Scenes made on this panel: only these can be renamed or deleted here. */
async function madeScenes(serial) {
  const pop = popup('Scenes made here');
  const body = h('div.nlBody', null, h('p', null, 'Loading...'));
  pop.body.append(body);
  const draw = async () => {
    const info = await act('lights', 'nlInfo', { serial });
    if (!body.isConnected) return;
    if (!info) { pop.close(); return; }
    const x = nlBySerial(serial);
    const made = info.made.filter((n) => info.scenes.indexOf(n) >= 0);
    body.replaceChildren(h('p.nlNote', null, info.name + '. Scenes from the Nanoleaf app are left alone.'),
      ...(made.length ? made.map((n) => {
        const input = h('input', { type: 'text', value: n, 'aria-label': 'Name', maxLength: 40 });
        let armed = false;
        const del = h('button.pill.quiet', { onclick: async () => { if (!armed) { armed = true; setText(del, 'Tap again to delete'); return; } if (await act('lights', 'deleteScene', { serial, name: n }) !== undefined) draw(); } }, 'Delete');
        return h('div.nlRow', null, h('button.pill', { onclick: () => act('lights', 'effect', { id: x ? nlLightId(x) : 'nl:' + serial, name: n }) }, 'Play'), input,
          h('button.pill.quiet', { onclick: async () => { const to = input.value.trim(); if (to && to !== n && await act('lights', 'renameScene', { serial, name: n, newName: to }) !== undefined) draw(); } }, 'Rename'), del);
      }) : [h('p', null, 'None yet. Make one with Make a scene or Paint.')]));
  };
  draw();
}

/* Power in the PC readings (core.js metrics), so gauges and rules can use it.
   Read only while a tile or rule uses it, so the lights service can rest otherwise. */
function nanoleafPowerUsed() {
  const uses = (id) => typeof id === 'string' && id.indexOf('nl:power') === 0;
  if (((S.config && S.config.rules) || []).some((r) => uses(r.metric))) return true;
  const walk = (t) => (t.ids || []).some(uses) || uses(t.metric) || (t.tiles || []).some(walk);
  return Object.values((S.config && S.config.panels) || {}).some((p) => (p.tiles || []).some(walk));
}
function nanoleafPower() {
  if (!S.data) return [];
  if (nanoleafPowerUsed()) return (S.data.lights && S.data.lights.power) || [];
  const was = watching;
  watching = 0;
  try { return (S.data.lights && S.data.lights.power) || []; } finally { watching = was; }
}

/* A tile of every Nanoleaf light drawn from its own layout: new lights appear with their real shape. */
TYPES.nanoleafLayouts = {
  fields: [],
  build(t, node) {
    const grid = h('div.nlTiles'), openNl = appButton('nanoleaf'); // while Nanoleaf Desktop is closed (core.js)
    node.append(grid, openNl);
    let key = null, cards = [];
    return (d) => {
      openNl.show(d.lights && d.lights.appRunning ? {} : d);
      const list = nlAll(d), next = JSON.stringify(list.map((x) => [x.serial, x.name, x.shape]));
      if (next !== key) {
        key = next;
        cards = list.map((x) => {
          const sub = h('span.sub');
          const pic = x.shape ? layoutDrawing(x.shape, () => 'var(--line)') : h('div', null, icon('light'));
          const card = h('button.nlTile', { onclick: () => lightSheet(nlLightId(x), x.name) }, h('b', null, x.name), pic, sub);
          return { serial: x.serial, card, sub, pic };
        });
        grid.replaceChildren(...(cards.length ? cards.map((c) => c.card) : [h('p.problem', null, 'Lights appear here while Nanoleaf Desktop is running on this PC.')]));
      }
      for (const c of cards) {
        const now = list.find((x) => x.serial === c.serial);
        if (!now) continue;
        const l = lightById(d, nlLightId(now)), lit = !!(l && l.on && !l.offline);
        setText(c.sub, (!l || l.offline ? 'Not answering' : lit ? 'On ' + Math.round(l.brightness || 0) + '%' : 'Off') + (now.power ? ' · ' + wattsText(now.power) : '') + (now.fourD ? ' · 4D ' + now.fourD.mode : ''));
        c.pic.style.opacity = lit ? '1' : '0.45';
        c.pic.querySelectorAll('.part').forEach((p) => colourPart(p, lit ? 'var(--accent)' : 'var(--line)'));
      }
    };
  }
};
menus.nanoleafMore = ['Nanoleaf', 'playlist', () => openSheet('Nanoleaf', async () => nlRows(''), true)];
CATALOG.push(['Nanoleaf', 'Light layouts', 'light', { type: 'nanoleafLayouts', w: 4, h: 3 }], ['Nanoleaf', 'Playlists and more', 'playlist', { type: 'menu', what: 'nanoleafMore', w: 2, h: 2 }]);

/* ---------- Rule step: flash lights, play a scene or playlist, set 4D (editor.js lists it with the other steps) ---------- */
// Saved as a built-in control step ({ kind: 'control', text: 'lights.flash', body }), so the companion runs it like any other.

const NL_STEPS = [['flash', 'Flash a colour', 'lights.flash'], ['hold', 'Show a colour for a while', 'lights.flash'], ['scene', 'Play a scene', 'lights.effect'],
  ['playlist', 'Play a playlist', 'lights.playlist'], ['fourD', 'Set 4D mode', 'lights.fourD']];
function nanoleafStep(step) {
  if (!step.nl) { step.nl = 'flash'; step.text = 'lights.flash'; step.body = JSON.stringify({ id: '', color: '#ff1a1a', seconds: 3, style: 'flash' }); }
  return step;
}
function nanoleafStepControls(step, changed) {
  let args = {};
  try { args = JSON.parse(step.body || '{}'); } catch (e) { args = {}; }
  const kind = step.nl || 'flash';
  const save = () => { const k = NL_STEPS.find((s) => s[0] === step.nl) || NL_STEPS[0]; step.text = k[2]; if (step.nl === 'flash' || step.nl === 'hold') args.style = step.nl; step.body = JSON.stringify(args); changed(); };
  const select = (label, options, value, set) => h('select', { 'aria-label': label, onchange: (e) => { set(e.target.value); save(); } }, options.map(([v, n]) => h('option', { value: v, selected: v === value }, n)));
  const what = h('select', { 'aria-label': 'Nanoleaf action', onchange: (e) => {
    step.nl = e.target.value;
    args = step.nl === 'flash' || step.nl === 'hold' ? { id: args.id || '', color: args.color || '#ff1a1a', seconds: step.nl === 'hold' ? 30 : 3 } : step.nl === 'fourD' ? { mode: '4D' } : { id: args.id || '' };
    save(); drawer();
  } }, NL_STEPS.map(([v, n]) => h('option', { value: v, selected: v === kind }, n)));
  if (kind === 'fourD') {
    const cams = nlAll().filter((x) => x.fourD);
    return [what, cams.length ? select('4D controller', [['', 'Choose a 4D controller'], ...cams.map((x) => [x.serial, x.name])], args.serial || '', (v) => { args.serial = v; })
      : h('span', null, 'No 4D controller found yet'), select('Mode', FOURD_MODES.map((m) => [m, m === 'off' ? 'Off' : m]), args.mode || '4D', (v) => { args.mode = v; })];
  }
  const rooms = lightRooms() || [];
  const targets = [['', 'All lights'], ...rooms.filter((r) => r.id).map((r) => [r.id, r.name + ' (room)']), ...[].concat(...rooms.map((r) => r.lights)).map((l) => [l.id, l.name])];
  if (args.id && !targets.some((t) => t[0] === args.id)) targets.push([args.id, 'A light not found now']);
  const target = select('Lights', targets, args.id || '', (v) => { args.id = v; });
  if (kind === 'scene') return [what, target, h('input', { type: 'text', value: args.name || '', placeholder: 'Scene name, as in the Nanoleaf app', 'aria-label': 'Scene name', onchange: (e) => { args.name = e.target.value.trim(); save(); } })];
  if (kind === 'playlist') {
    const lists = (S.data.lights && S.data.lights.playlists) || [];
    return [what, target, select('Playlist', [['', lists.length ? 'Choose a playlist' : 'No playlists found'], ...lists.map((p) => [p.uuid, p.name])], args.uuid || '', (v) => { args.uuid = v; })];
  }
  return [what, target, h('input', { type: 'color', value: args.color || '#ff1a1a', 'aria-label': 'Colour', onchange: (e) => { args.color = e.target.value; save(); } }),
    h('input', { type: 'number', min: 1, max: 3600, value: args.seconds || 3, 'aria-label': 'Seconds', title: 'Seconds', onchange: (e) => { args.seconds = Number(e.target.value) || 3; save(); } })];
}

/* ---------- Top bar part (bar.js): lights on or off, with a switch (it only changes the lights when tapped) ---------- */
barPart('nanoleaf', { label: 'Lights: on or off', group: 'Nanoleaf', icon: 'light', cells: 3,
  render(node) {
    const text = h('span.bpText');
    let anyOn = false;
    const power = press('power', 'Lights on or off', () => act('lights', 'power', { value: !anyOn }));
    node.append(icon('light'), text, power);
    return (d) => {
      const l = (d.lights && d.lights.list) || [], on = l.filter((x) => x.on).length;
      anyOn = on > 0;
      node.hidden = !l.length;
      setText(text, on ? on + ' of ' + l.length + ' on' : 'All off');
      power.classList.toggle('on', anyOn);
    };
  } });

/* ---------- Two screen syncs: PC mirror (Nanoleaf Desktop, the Desk lights) and TV mirror (the 4D TV controller and its Sync+ lights) ---------- */

const syncOf = (d) => (d && d.lights && d.lights.screenSync) || null;
const tvOf = (d) => { const s = syncOf(d); return s && s.tv && s.tv.length ? s.tv : null; };
const setTvMirror = async (on) => nlDone(await act('lights', 'screenSync', { which: 'tv', value: on }));
// The TV mirror is on when the 4D controller is mirroring; unknown while it can't be reached.
const tvOn = (d) => { const t = tvOf(d); if (!t) return undefined; const known = t.filter((c) => c.on !== null); return known.length ? known.some((c) => c.on) : undefined; };
const leftText = (left) => left.map((l) => l.name + ': ' + l.why).join('. ');

// Both mirrors, what they cover and which lights are left out and why.
function screenSyncPopup() {
  nlPopup('Screen sync', (body) => {
    const pc = h('button.pill', { onclick: () => { const m = mirrorOf(S.data); setMirror(!(m && m.running)); } }, '');
    const pcModes = MIRROR_MODES.map(([mode]) => h('button.pill.quiet', { onclick: () => setMirror(true, mode) }, mode));
    const tv = h('button.pill', { onclick: () => setTvMirror(!tvOn(S.data)) }, '');
    const tvModes = FOURD_MODES.filter((m) => m !== 'off').map((m) => h('button.pill.quiet', { onclick: () => act('lights', 'tvMode', { mode: m }) }, m));
    const pcNote = h('p.nlNote'), tvNote = h('p.nlNote'), tvRow = h('div');
    tvRow.append(h('div.nlRow', null, h('b', null, 'TV mirror'), tv), h('div.nlRow', null, h('b', null, 'Mode'), ...tvModes, h('span.nlNote', null, '4D follows the screen edges, 1D is one colour')), tvNote);
    body.append(h('div.nlRow', null, h('b', null, 'PC mirror'), pc), h('div.nlRow', null, h('b', null, 'Mode'), ...pcModes), pcNote, tvRow);
    return () => {
      const s = syncOf(S.data), m = mirrorOf(S.data);
      if (!s) return;
      const pcOn = !!(m && m.running);
      setText(pc, pcOn ? 'On: tap to stop' : 'Off: tap to start');
      pc.classList.toggle('quiet', !pcOn);
      pcModes.forEach((b) => b.classList.toggle('quiet', !(pcOn && m.mode === b.textContent)));
      setText(pcNote, 'Nanoleaf Desktop mirrors this PC to the ' + s.pc.room + ' lights (pick which ones in its Screen Mirror settings).' +
        (s.pc.problem ? ' ' + s.pc.problem + '.' : '') + (s.pc.left.length ? ' Left out: ' + leftText(s.pc.left) + '.' : ''));
      tvRow.hidden = !s.tv.length;
      if (!s.tv.length) return;
      const on = tvOn(S.data);
      setText(tv, on === undefined ? "Can't read it: tap to try" : on ? 'On: tap to stop and put the lights back' : 'Off: tap to start');
      tv.classList.toggle('quiet', !on);
      // Running: the mode it is in now. Off: the mode it starts in.
      const live = on ? (s.tv.find((c) => c.on) || {}).mode : '';
      tvModes.forEach((b) => b.classList.toggle('quiet', b.textContent !== (live || s.tvMode)));
      setText(tvNote, s.tv.map((c) => c.name + ' mirrors the TV to the ' + c.room + ' lights with Sync+.' + (c.problem ? ' ' + c.problem : '') +
        (c.left.length ? ' Left out: ' + leftText(c.left) + '.' : '')).join(' ') + ' Off puts each light back to how it looked before.');
    };
  });
}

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
  const why = h('span.lightWhy');
  const node = h('div.column', null, f.node, why, more);
  return { node, update(d) { const now = lightById(d, l.id); f.update(d); setText(why, lightWhy(now)); why.classList.toggle('warn', !!(now && !now.offline && now.windowOnly)); } };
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
    ...COLORS.map(([title, hex, kelvin]) => ({ title, color: hex, stay: true, choice: 'look', tap: () => setLightColor(id, hex, kelvin) }))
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
  ...(S.data.lights && S.data.lights.appRunning ? [{ heading: 'Screen sync', note: 'Nanoleaf Desktop matches your lights to the screen. Tap the running mode to stop' },
    ...MIRROR_MODES.map(([mode, sub]) => { const m = mirrorOf(S.data), on = !!(m && m.running && m.mode === mode); return { title: mode, sub: on ? 'Running' : sub, icon: 'screen', active: on, stay: true, tap: async () => { await setMirror(!on, mode); } }; })] : []),
  ...(lightRooms() ? lightRooms().flatMap((r, i) => [{ heading: r.name, note: i ? '' : 'Rooms as in Nanoleaf Desktop. Tap a light for its scenes and colours' }, ...r.lights.map(lightRow)])
    : [{ heading: 'Each light', note: 'Tap one for its scenes and colours' }, ...lightList().map(lightRow)]),
  ...(lightList().length > 1 ? [{ heading: 'All lights', note: 'One colour on every light' },
    ...COLORS.map(([title, hex, kelvin]) => ({ title, color: hex, stay: true, choice: true, tap: () => setLightColor('', hex, kelvin) }))] : [])
])];

/* ---------- Screen sync: Nanoleaf Desktop mirrors the screen to the lights ---------- */

const MIRROR_MODES = [['4D', 'Follows the screen edges'], ['Tranquility', 'Slow, calm colours from the screen'], ['Flow', 'Colours flow across the lights'], ['Chameleon', 'One colour matching the screen']];
const mirrorOf = (d) => (d && d.lights && d.lights.mirror) || null;

const setMirror = (on, mode) => act('lights', 'mirror', { value: on, mode: mode || '' });

// A row of buttons: tap a mode to sync the lights to the screen in that mode, tap the lit one to stop.
function mirrorBar() {
  const buttons = MIRROR_MODES.map(([mode]) => h('button.pill.quiet', { onclick: () => { const m = mirrorOf(S.data); setMirror(!(m && m.running && m.mode === mode), mode); } }, mode));
  const node = h('div.mirrorBar', null, h('span', null, 'Screen sync'), ...buttons);
  const update = () => {
    const m = mirrorOf(S.data);
    node.hidden = !(S.data.lights && S.data.lights.appRunning);
    buttons.forEach((b, i) => b.classList.toggle('quiet', !(m && m.running && m.mode === MIRROR_MODES[i][0])));
  };
  update();
  return { node, update };
}

TOGGLES.screenSync = ['Screen sync', 'screen', 'screen', (d) => { const m = mirrorOf(d); return m ? !!m.running : undefined; }, (on) => setMirror(on), () => menus.lights[2]()];

// Every light across the whole panel; new lights appear by themselves.
menus.lightwall = ['Nanoleaf', 'light', () => {
  const list = h('div.columns'), sheet = $('sheet'), sync = mirrorBar();
  let key = null, faders = [];
  let switches = [];
  const column = (l) => lightColumn(l, fader(lightSource(l.id)), press('palette', l.name + ' scenes and colours', () => lightSheet(l.id, l.name)));
  const refresh = () => {
    sync.update();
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
        list.replaceChildren(...(lights.length ? faders.map((c) => c.node)
          : [h('p.problem', null, 'No lights yet. Add them in the editor, under Connections.')]));
      }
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
  sheet.replaceChildren(h('div.sheetTop', null, press('back', 'Back', closeSheet), h('b', null, 'Lights'),
    h('button.pill', { onclick: () => act('lights', 'power', { value: true }) }, 'All on'), h('button.pill', { onclick: () => act('lights', 'power', { value: false }) }, 'All off'), sync.node), list);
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
  ['Nanoleaf', 'Screen sync switch', 'screen', { type: 'toggle', what: 'screenSync', w: 2, h: 2 }]);
CONTROLS_EXTRA.push(['Screen sync on', 'lights.mirror', { value: true }], ['Screen sync off', 'lights.mirror', { value: false }]);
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
    ...app.filter((l) => l.problem).map((l) => h('p.problem', null, l.name + ': ' + l.problem + '.')),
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

CATALOG.push(['Everyday', 'Backgrounds and themes', 'picture', { type: 'menu', what: 'backgrounds', w: 2, h: 2 }]);
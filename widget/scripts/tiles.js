// Every tile type. build(tile, node, spot) fills the node and returns a function that refreshes it.

const CONTROLS_EXTRA = []; // built-in controls other files add for custom buttons

/* ---------- Things a slider can control ---------- */

const SONAR = { master: ['Master', 'speaker'], game: ['Game', 'game'], chatRender: ['Chat', 'chat'], media: ['Media', 'music'], aux: ['Aux', 'apps'], chatCapture: ['Mic', 'mic'] };
const level = (x) => (x ? { value: x.volume, muted: x.muted } : null);
const sonarChannel = (d, id) => ((d.sonar && d.sonar.channels) || []).find((c) => c.id === id);
// The screens that can show HDR, and the one a switch is for: the one chosen in its settings, or the only one.
const hdrScreens = (d) => (d.display && d.display.hdrScreens) || [];
const hdrOf = (d, t) => { const all = hdrScreens(d); return t && t.screen ? all.find((x) => x.id === t.screen) : all.length === 1 ? all[0] : null; };
const monitorsOf = (d) => ((d.display && d.display.monitors) || []).filter((m) => m.brightness !== null);

function source(src, tile) {
  const [kind, ...rest] = (src || 'out').split(':');
  const id = rest.join(':');
  switch (kind) {
    case 'out':
    case 'in':
      return {
        label: kind === 'out' ? 'Speakers' : 'Microphone', icon: kind === 'out' ? 'speaker' : 'mic', iconOff: kind === 'out' ? 'speakerOff' : 'micOff',
        get: (d) => level(d.audio && d.audio[kind]),
        set: (value) => act('audio', 'volume', { flow: kind, value }), tap: (value) => act('audio', 'mute', { flow: kind, value })
      };
    case 'chatmix': return chatMixSource; // game or voices (soundmore.js)
    case 'sonar':
      return {
        label: SONAR[id][0], icon: SONAR[id][1], iconOff: id === 'chatCapture' ? 'micOff' : 'speakerOff',
        get: (d) => level(sonarChannel(d, id)),
        set: (value) => act('sonar', 'volume', { channel: id, value }), tap: (value) => act('sonar', 'mute', { channel: id, value })
      };
    case 'app':
      return {
        label: id, icon: 'apps', iconOff: 'speakerOff',
        get: (d) => level(((d.audio && d.audio.apps) || []).find((a) => a.id === id)),
        set: (value) => act('audio', 'appVolume', { app: id, value }), tap: (value) => act('audio', 'appMute', { app: id, value })
      };
    case 'bright':
      return {
        label: id ? 'Brightness' : 'All screens', icon: 'brightness', slow: 400,
        get: (d) => { const m = monitorsOf(d).find((x) => !id || x.id === id); return m ? { value: m.brightness } : null; },
        set: (value) => act('display', 'brightness', { id, value }), double: () => screenPopup()
      };
    case 'kbright': return cpBrightSource; // the Centerpiece keyboard's screen (centerpiece.js)
    case 'light': return lightSource(id);
    case 'webcamZoom':
      return {
        label: 'Webcam zoom', icon: 'zoom', slow: 250,
        get: (d) => { const v = webcamZoomNow(webcamNow(d)); return v === undefined ? null : { value: v }; }, set: (v) => webcamDo('go', { zoom: 100 + v * 3 })
      };
    case 'ytm':
      return {
        label: 'YouTube Music', icon: 'music', slow: 520,
        get: (d) => (d.ytm && d.ytm.title ? { value: d.ytm.volume } : null), set: (value) => act('ytm', 'volume', { value })
      };
    case 'script': {
      const key = 'slider:' + tile.id;
      return {
        label: 'Script', icon: 'script', slow: 400,
        get: () => ({ value: Number(localStorage.getItem(key)) || 0 }),
        set: (value) => { localStorage.setItem(key, value); runSteps(tile.steps, { value: String(value) }); }
      };
    }
  }
  return { label: '', icon: 'remove', get: () => null, set() {} };
}

// Narrow mixer columns: a name that does not fit gives way to a short one ("Mic", "Chrome") rather than "Microph...".
// The whole name shows with the mouse resting on it, or on a long press.
const MIXER_SHORT = { Speakers: 'Out', Microphone: 'Mic' };
const mixerShort = (name) => MIXER_SHORT[name] || name.replace(/^(Microsoft|Google|Mozilla|Adobe|NVIDIA|SteelSeries|Corsair)\s+/i, '').split(/[\s:\-\u2013]+/).filter(Boolean)[0] || name;
function fitMixerName(label) {
  const full = label.dataset.full;
  setText(label, full);
  const cut = label.scrollWidth > label.clientWidth + 1;
  if (cut) setText(label, mixerShort(full));
  // Too narrow even for that (many apps at once): the column's icon says which it is, so no stub of a name ("Cl...").
  if (cut && label.scrollWidth > label.clientWidth + 1) setText(label, '');
  if (cut) label.title = full; else label.removeAttribute('title');
}
// After the fader's column is on the page.
function mixerName(f) {
  const label = f.label, full = label.textContent;
  if (!full || label.dataset.full) return;
  label.dataset.full = full;
  // The press that brought this up must not also mute (core.js fader checks namedAt).
  f.node.addEventListener('contextmenu', (e) => { if (byMouse()) return; e.preventDefault(); if (label.textContent !== full) { f.node.namedAt = Date.now(); toast(full); } });
  fitMixerName(label);
}
// Names are checked again whenever the mixer changes size (and the watch ends once the tile is gone).
// A column coming or going changes every other column's width too, which the size watch does not see.
const refitMixerNames = (list) => list.querySelectorAll('.label[data-full]').forEach(fitMixerName);
function watchMixerNames(list) {
  const ro = new ResizeObserver(() => { if (!list.isConnected) { ro.disconnect(); return; } list.querySelectorAll('.label[data-full]').forEach(fitMixerName); });
  ro.observe(list);
}

function sourceOptions() {
  const d = S.data;
  return [
    ['out', 'Speakers'], ['in', 'Microphone'],
    ...Object.entries(SONAR).map(([id, [name]]) => ['sonar:' + id, 'Sonar ' + name]), ['chatmix', 'Sonar balance between game and voices'],
    ['bright', 'Brightness, all screens'], ...monitorsOf(d).map((m) => ['bright:' + m.id, 'Brightness, ' + m.name]),
    ['kbright', 'Centerpiece keyboard screen'],
    ['light', 'All lights'], ...[...lightList(), ...lightGroups()].map((l) => ['light:' + l.id, 'Light: ' + l.name]),
    ['webcamZoom', 'Webcam zoom'], ['ytm', 'YouTube Music volume'], ...((d.audio && d.audio.apps) || []).map((a) => ['app:' + a.id, 'App: ' + a.name]),
    ['script', 'Custom script']
  ];
}

ICONS.swap = 0xE8AB;

/* ---------- Swapping between your own two or three outputs ---------- */

// Picked in the Audio output list. Kept for Windows and for Sonar apart: with Sonar on, Windows plays into Sonar and
// Sonar decides which headphones or speakers are heard.
const favOutputs = (kind) => (S.config && S.config.favOutputs && S.config.favOutputs[kind]) || [];
function starOutput(kind, x) {
  const all = S.config.favOutputs || (S.config.favOutputs = {}), list = favOutputs(kind);
  if (list.some((f) => f.id === x.id)) all[kind] = list.filter((f) => f.id !== x.id);
  else if (list.length >= 3) return toast('Up to three. Take one off first.');
  else all[kind] = [...list, { id: x.id, name: x.name }];
  save();
}
const outName = (name) => String(name || '').replace(/ \(.*$/, '');
const throughSonar = () => /sonar/i.test((S.data.audio && S.data.audio.out && S.data.audio.out.name) || '') && !!sonarChannel(S.data, 'master');
const canSwapOutput = () => favOutputs(throughSonar() ? 'sonar' : 'win').length > 1;
async function swapOutput() {
  const sonar = throughSonar(), favs = favOutputs(sonar ? 'sonar' : 'win');
  if (favs.length < 2) return sonar ? sonarSheet('master') : menus.output[2]();
  const list = await act(...(sonar ? ['sonar', 'outputs', { channel: 'master' }] : ['audio', 'devices', { flow: 'out' }]));
  if (!Array.isArray(list)) return;
  const now = sonar ? (list.find((x) => x.active) || {}).id : S.data.audio.out && S.data.audio.out.id;
  const there = favs.filter((f) => list.some((x) => x.id === f.id)), at = there.findIndex((f) => f.id === now);
  const next = there[(at + 1) % there.length];
  if (!next || next.id === now) return toast('The other one is not plugged in or turned on.');
  const ok = sonar ? await act('sonar', 'output', { channel: 'master', id: next.id }) : await setOutput('out', next.id);
  if (ok !== undefined) toast('Sound now plays on ' + outName(next.name) + '.');
}
// Once you have picked a device for calls here, choosing one for sound leaves calls where they are.
const callsApart = (flow) => !!(S.config.favOutputs && S.config.favOutputs['calls:' + flow]);
const setOutput = (flow, id) => act('audio', 'setDefault', { flow, id, ...(callsApart(flow) ? { use: 'sound' } : {}) });
function swapButton() {
  const b = press('swap', 'Swap sound output (hold for every device)', () => { if (Date.now() - held > 900) swapOutput(); });
  let held = 0;
  b.classList.add('swapOut');
  b.addEventListener('contextmenu', (e) => { if (byMouse()) return; e.preventDefault(); e.stopPropagation(); held = Date.now(); menus.output[2](); });
  return b;
}

/* ---------- Live levels ---------- */

// One ask at a time for every meter on screen: two tiles with meters cost no more than one.
const LEVELS = { at: 0, asked: 0, got: null };
async function soundLevels() {
  if (Date.now() - LEVELS.at < 90) return LEVELS.got;
  if (Date.now() - LEVELS.asked < 2000) return null; // an answer lost for 2 s no longer blocks
  const asked = LEVELS.asked = Date.now();
  try { LEVELS.got = (await api('do', { service: 'audio', action: 'meters', args: {} })).result; LEVELS.at = Date.now(); } catch (e) { return null; } finally { if (LEVELS.asked === asked) LEVELS.asked = 0; }
  return LEVELS.got;
}
// Calls draw(levels) about eight times a second while the tile is on screen, and stops once it is gone.
function meterLoop(node, draw) {
  const born = Date.now();
  const timer = setInterval(async () => {
    if (!node.isConnected) { if (Date.now() - born > 3000) clearInterval(timer); return; }
    if (!S.online || document.hidden || panelQuiet === 'unseen' || !node.checkVisibility({ visibilityProperty: true })) return;
    const m = await soundLevels();
    if (m) draw({ out: m.out, in: m.in, ...Object.fromEntries(Object.entries(m.apps || {}).map(([k, v]) => ['app:' + k, v])) });
  }, 120);
}

/* ---------- Saved mixes and the row under a mixer ---------- */

const MIX_NAMES = ['Gaming', 'Work', 'Music', 'Films', 'Calls', 'Quiet', 'Streaming', 'Evening'];
const mixesNow = () => (S.data.audio && S.data.audio.mixes) || [];
let mixSpeakers = false; // save which speakers are in use too
const saveMixSheet = () => openSheet('Save this mix', async () => [
  { title: 'Bring back these speakers too', sub: 'Using the mix then also switches to ' + (outName(S.data.audio && S.data.audio.out && S.data.audio.out.name) || 'them'), icon: 'headphones', stay: true, toggles: true, isOn: () => mixSpeakers, active: mixSpeakers, tap: () => { mixSpeakers = !mixSpeakers; } },
  { heading: 'Save the levels now as', note: 'The speakers and every app you can see' },
  ...MIX_NAMES.map((name) => ({ title: name, icon: 'mixer', sub: mixesNow().includes(name) ? 'Tap twice to replace the saved one' : '', confirm: mixesNow().includes(name),
    tap: () => act('audio', 'saveMix', mixSpeakers ? { name, speakers: true } : { name }).then((r) => { if (r !== undefined) toast(name + ' mix saved.'); }) })),
  { heading: 'Remove a saved mix', note: 'Tap twice' },
  ...mixesNow().map((name) => ({ title: name, icon: 'trash', confirm: true, tap: pick('audio', 'removeMix', { name }) }))
]);
const onlyAppSheet = () => openSheet('Hear one app', async () => [
  { heading: 'Mute every other app', note: 'Tap the one you want to hear' },
  ...((S.data.audio && S.data.audio.apps) || []).map((a) => ({ title: a.name, icon: 'apps', tap: pick('audio', 'only', { app: a.id }) })),
  { heading: 'Undo', note: S.data.audio && S.data.audio.only ? 'Apps you had muted yourself stay muted' : 'Every app is heard again' },
  { title: S.data.audio && S.data.audio.only ? 'Put every app back' : 'Unmute every app', icon: 'speaker', tap: pick('audio', 'only', { app: '' }) }
]);
function mixerTools(spot) {
  const tight = spot.w < 8; // icons alone, their names on a long press or the mouse
  const mixes = h('div.mixChips'), device = h('button.tileChip', { onclick: () => menus.output[2]() }, icon('headphones'), h('span'));
  const node = h('div.mixerTools', null, mixes, h('button.tileChip.line', { onclick: saveMixSheet, title: 'Save this mix' }, icon('add'), tight ? null : h('span', null, 'Save this mix')),
    h('button.tileChip.line', { onclick: onlyAppSheet, title: 'Hear one app' }, icon('speakerOff'), tight ? null : h('span', null, 'Hear one app')), h('i.toolGap'), device);
  let key = null;
  node.update = (d) => {
    setText(device.lastChild, outName(d.audio && d.audio.out && d.audio.out.name) || 'No device');
    const names = mixesNow(), on = d.audio && d.audio.mixOn, k = names.join('|') + '>' + on;
    if (k === key) return;
    key = k;
    mixes.replaceChildren(...names.map((name) => h('button.tileChip' + (name === on ? '.on' : ''), {
      onclick: () => act('audio', 'useMix', { name }).then((r) => { if (r !== undefined) toast(name + ' mix is on.'); })
    }, h('span', null, name))));
  };
  return node;
}
// What a mixer says in place of its apps when the sound could not be read; '' when it was.
const noSound = (d) => (d.audio && d.audio.error ? 'Sound could not be read just now' : !('audio' in d) ? 'Loading...' : '');
const chimes = () => fader({ label: 'Windows', icon: 'bell', get: (d) => level(d.audio && d.audio.sounds), set: (value) => act('audio', 'sounds', { value }), tap: (value) => act('audio', 'soundsMute', { value }) });
// The device a speaker or microphone slider moves, in small letters under its name.
function deviceName(f, flow) {
  const dev = h('span.faderDev');
  f.label.after(dev);
  return (d) => setText(dev, outName(d.audio && d.audio[flow] && d.audio[flow].name));
}

/* ---------- Switches ---------- */

const TOGGLES = {
  mic: ['Microphone', 'mic', 'micOff', (d) => d.audio && d.audio.in && !d.audio.in.muted, (on) => act('audio', 'mute', { flow: 'in', value: !on })],
  speaker: ['Speakers', 'speaker', 'speakerOff', (d) => d.audio && d.audio.out && !d.audio.out.muted, (on) => act('audio', 'mute', { flow: 'out', value: !on })],
  wifi: ['Wi-Fi', 'wifi', 'wifi', (d) => d.network && d.network.wifi, (on) => act('network', 'wifi', { value: on }), () => menus.networks[2]()],
  bluetooth: ['Bluetooth', 'bluetooth', 'bluetooth', (d) => d.network && d.network.bluetooth, (on) => act('network', 'bluetooth', { value: on }), () => menus.devices[2]()],
  hotspot: ['Hotspot', 'hotspot', 'hotspot', (d) => d.network && d.network.hotspot, (on) => act('network', 'hotspot', { value: on })],
  nightLight: ['Night light', 'moon', 'moon', (d) => d.display && d.display.nightLight, (on) => act('display', 'nightLight', { value: on }), () => screenPopup()],
  awake: ['Keep awake', 'coffee', 'coffee', (d) => d.power && d.power.awake, (on) => act('power', 'awake', { value: on })],
  discordMic: ['Discord mic', 'mic', 'micOff', (d) => d.discord && d.discord.status === 'connected' && !d.discord.mute, (on) => act('discord', 'mute', { value: !on })],
  discordDeafen: ['Discord audio', 'headphones', 'speakerOff', (d) => d.discord && d.discord.status === 'connected' && !d.discord.deaf, (on) => act('discord', 'deafen', { value: !on })],
  streamer: ['Streamer mode', 'video', 'video', (d) => d.sonar && d.sonar.streamer, (on) => act('sonar', 'mode', { value: on })],
  hdr: ['HDR', 'screen', 'screen', (d, t) => { const x = hdrOf(d, t); return x ? x.on : d.display && !(t && t.screen) && typeof d.display.hdr === 'boolean' ? d.display.hdr : undefined; },
    (on, t) => { const x = hdrOf(S.data, t); return x ? act('display', 'hdr', { id: x.id, value: on }) : (quickClose(), screenPopup()); }, () => screenPopup()], // several screens and none chosen: asks which
  hold: ['Hold pop-ups', 'moon', 'moon', () => !!holding(), (on) => { if (on) { holdPopups(Date.now() + 3600000, ''); toast('Pop-ups wait for an hour. Calls, the doorbell, timers and meetings still show.'); } else holdEnd(); update(); }, () => holdSheet()],
  radios: ['Wi-Fi and Bluetooth', 'hotspot', 'hotspot', (d) => (d.network && typeof d.network.wifi === 'boolean' ? d.network.wifi || !!d.network.bluetooth : undefined), async (on) => {
    // Turning both off can cut this panel's own devices off, so it asks again.
    if (!on && Date.now() - radiosArmed > 4000) { radiosArmed = Date.now(); return toast('Tap again to turn Wi-Fi and Bluetooth off.'); }
    radiosArmed = 0;
    await act('network', 'wifi', { value: on });
    return act('network', 'bluetooth', { value: on });
  }]
};
let radiosArmed = 0;

/* ---------- Lists that open over the panel ---------- */

const pick = (service, action, args) => () => act(service, action, args);
// A list from the companion; anything else (an error, or nothing yet) is an empty list rather than a crash.
const rowsOf = async (promise, map) => { const r = await promise; return Array.isArray(r) ? r.map(map) : []; };
const endpointRows = async (flow) => {
  const inTile = !!inlineAsk; // a list inside a tile is filled again by the tile itself after a tap (menu, below)
  // Windows is given 8 seconds to list its devices, so the sheet never sits on "Loading..." for good.
  const late = new Promise((done) => setTimeout(() => done('late'), 8000));
  const answer = await Promise.race([act('audio', 'devices', { flow }).catch(() => null), late]);
  const rows = await rowsOf(answer, (x) => ({
    title: x.name, sub: S.data.audio && S.data.audio[flow] && S.data.audio[flow].id === x.id ? 'In use now' : '', icon: flow === 'in' ? 'mic' : 'headphones',
    active: S.data.audio && S.data.audio[flow] && S.data.audio[flow].id === x.id, tap: () => setOutput(flow, x.id)
  }));
  const found = Array.isArray(answer) ? answer : [];
  const now = S.data.audio && S.data.audio[flow] && S.data.audio[flow].id, together = !callsApart(flow) && found.some((x) => x.calls && x.id === now);
  const extra = found.length < 2 ? [] : [
    { heading: 'For calls only', note: 'Discord and calls can use a different one from everything else' },
    { title: 'Same as everything else', icon: 'call', active: together, stay: true, choice: true, tap: () => {
      if (callsApart(flow)) { delete S.config.favOutputs['calls:' + flow]; save(); }
      if (now) setOutput(flow, (S.data.audio && S.data.audio[flow] && S.data.audio[flow].id) || now);
    } },
    ...found.map((x) => ({ title: x.name, icon: 'call', active: x.calls && !together, stay: true, choice: true, tap: () => {
      (S.config.favOutputs || (S.config.favOutputs = {}))['calls:' + flow] = true; save();
      act('audio', 'setDefault', { flow, id: x.id, use: 'calls' });
    } })),
    ...(flow === 'in' ? [] : [
      { heading: 'Swap button', note: 'Pick two or three: the swap button moves between them. Hold it for this list' },
      ...found.map((x) => ({ title: x.name, icon: 'star', active: favOutputs('win').some((f) => f.id === x.id), stay: true, toggles: true, isOn: () => favOutputs('win').some((f) => f.id === x.id), tap: () => starOutput('win', x) })),
      ...(sonarChannel(S.data, 'master') ? [{ title: 'Sonar\'s own devices', sub: 'Where Sonar sends the sound, and what to swap between', icon: 'mixer', stay: true, tap: () => sonarSheet('master') }] : [])
    ])
  ];
  const kind = flow === 'in' ? 'input' : 'output';
  return [
    flow === 'in' ? { heading: 'Recording devices', note: 'The microphone apps use unless they choose their own' } : { heading: 'Playback devices', note: 'Where Windows plays sound unless an app chooses its own' },
    // An empty list says so in words, with a way to ask again and Windows' own sound settings.
    ...(rows.length ? rows : [
      { title: answer === 'late' ? 'Windows did not answer' : 'No ' + kind + ' devices found', sub: answer === 'late' ? 'Try again in a moment' : 'Check the ' + (flow === 'in' ? 'microphone' : 'speakers or headphones') + ' are plugged in and turned on', icon: 'warning' },
      { title: 'Refresh', sub: 'Ask Windows for the list again', icon: 'restart', stay: true, tap: () => { if (!inTile) menus[flow === 'in' ? 'input' : 'output'][2](); } },
      { title: 'Sound settings', sub: 'Opens Windows sound settings', icon: 'settings', tap: openSettings('sound') }
    ]),
    ...extra
  ];
};
const openSettings = (page) => pick('actions', 'run', { steps: [{ kind: 'open', text: 'ms-settings:' + page }] });

// Splits a list into headed groups, in the order given: groups = [[heading, note, test], ...]; a row goes in the first group it passes.
function grouped(list, groups, row) {
  const used = new Set();
  return groups.flatMap(([heading, note, test]) => {
    const mine = list.filter((x) => !used.has(x) && test(x));
    mine.forEach((x) => used.add(x));
    return mine.length ? [{ heading, note }, ...mine.map(row)] : [];
  });
}

// What a small menu tile's list holds, said under its name (menus from other files included; a menu not named here
// shows no line).
const MENU_HINTS = {
  monitorInput: 'Choose the cable', power: 'Lock, sleep, restart', networks: 'Join a network', devices: 'Paired devices', music: 'Playlists and queue',
  discord: 'Servers and channels', moments: 'Clips and capture', nvidia: 'Clips and capture', vpn: 'Countries and servers', lights: 'Scenes and colours',
  obs: 'Switch scene', food: 'Your orders', parcels: 'Your parcels', wallpapers: 'Choose a wallpaper', backgrounds: 'Choose a background', cameras: 'Camera wall'
};

// Menus that can show their list inside a big tile, and how often (seconds) the list is refreshed there.
// Monitors are asked only when the tile appears and after a tap: asking them can make a game stutter. The sound devices are
// asked again when the one in use changes, too.
const INLINE_MENUS = { output: 60, input: 60, monitorInput: Infinity, networks: 60, devices: 15, power: 3600, lights: 30, music: 30, discord: 300 };

// Which service each menu shows, and whether its sheet is drawn once more when that service had been resting and its answer
// arrives (core.js sheetFor). Files that add a menu of their own need do nothing.
const MENU_NEEDS = { output: ['audio', 1], input: ['audio', 1], networks: ['network', 1], devices: ['network', 1], music: ['ytm', 1], vpn: ['vpn', 1], moments: ['moments', 1], nvidia: ['nvidia', 1],
  buds: ['buds', 1], lights: ['lights', 1], obs: ['obs', 1], bambu: ['bambu'], cameras: ['cameras'], clip: ['clip'], puffco: ['puffco'] };
const menuOpens = (what, m) => {
  const [service, redraw] = MENU_NEEDS[what] || [], open = m && m[2];
  if (service && open) m[2] = (...args) => (inlineSheet ? open(...args) : sheetFor(service, () => open(...args), !!redraw));
  return m;
};
const menus = new Proxy({}, { set(all, what, m) { all[what] = menuOpens(what, m); return true; } });
Object.assign(menus, {
  hold: ['Hold pop-ups', 'moon', () => holdSheet()],
  output: ['Audio output', 'headphones', () => openSheet('Audio output', async () => [...await endpointRows('out'),
    { heading: 'One app somewhere else', note: 'Windows keeps this list, in its own settings' },
    { title: 'Choose where each app plays', icon: 'apps', tap: openSettings('apps-volume') }])],
  input: ['Audio input', 'mic', () => openSheet('Audio input', () => endpointRows('in'))],
  monitorInput: ['Monitor input', 'screen', () => openSheet('Monitor input', async () => {
    const inputs = (await act('display', 'inputs')) || [];
    return [...new Set(inputs.map((x) => x.monitor))].flatMap((monitor) => [
      { heading: monitor, note: 'Which cable this screen shows' },
      ...inputs.filter((x) => x.monitor === monitor).map((x) => ({
        title: x.name, sub: x.active ? 'Showing now' : 'Tap twice to switch', icon: 'screen', active: x.active, confirm: !x.active, tap: pick('display', 'input', { id: x.id, code: x.code })
      }))
    ]);
  })],
  networks: ['Wi-Fi networks', 'wifi', () => openSheet('Wi-Fi networks', async () => grouped((await act('network', 'networks')) || [], [
    ['Saved networks', 'Tap one to join it', (x) => x.known],
    ['Other networks', 'Opens Windows settings to enter the password', () => true]
  ], (x) => ({ title: x.name, sub: x.signal ? (x.signal >= 70 ? 'Strong' : x.signal >= 40 ? 'Fair' : 'Weak') + ' signal, ' + x.signal + '%' : '', icon: 'wifi', active: !!(S.data.network && S.data.network.viaWifi && S.data.network.connection === x.name), tap: x.known ? pick('network', 'join', { name: x.name }) : openSettings('network-wifi') })))],
  devices: ['Bluetooth devices', 'bluetooth', () => openSheet('Bluetooth devices', async () => grouped((await act('network', 'devices')) || [], [
    ['Connected', 'Battery levels where the device shares them', (x) => x.connected],
    ['Paired, not connected', 'Tap one to manage it in Windows settings', () => true]
  ], (x) => {
    const battery = metrics()['bat:' + x.name], buds = typeof budsSummary === 'function' ? budsSummary(x.name) : '';
    const level = x.connected ? buds || (battery ? battery.value + '%' : '') : '';
    return { title: x.name, sub: level, icon: 'bluetooth', active: x.connected, tap: openSettings('bluetooth') };
  }))],
  music: ['Music library', 'playlist', () => openSheet('YouTube Music', async () => [
    ...(ownMusic() ? [{ title: 'Open the full player', sub: 'Browse, search, queue and lyrics', icon: 'full', stay: true, tap: () => { closeSheet(); openMusic(); } }] : [{ title: 'Use TileDock\'s own player', sub: 'YouTube Music without the Desktop App', icon: 'music', stay: true, tap: ownPlayerSheet }]),
    { heading: 'Browse', note: 'Tap a song in any list to play it' },
    { title: 'Up next', sub: 'The queue after this song', icon: 'list', stay: true, tap: () => openSheet('Up next', async () => [{ heading: 'Queue', note: 'Tap a song to skip to it' }, ...((S.data.ytm && S.data.ytm.queue) || []).map((t) => ({ title: t.title, sub: t.artist, img: t.art, tap: pick('ytm', 'queue', { value: t.index }) }))]) },
    { title: 'Playlists', sub: 'Your saved playlists', icon: 'playlist', stay: true, tap: () => openSheet('Playlists', async () => [{ heading: 'Your playlists', note: 'Tap one to play it from the start' }, ...await rowsOf(act('ytm', 'playlists'), (p) => ({ title: p.title, icon: 'playlist', tap: pick('ytm', 'playPlaylist', { id: p.id }) }))]) },
    { title: 'Recently played', sub: 'Songs you played lately', icon: 'clock', stay: true, tap: () => openSheet('Recently played', async () => [{ heading: 'Recently played', note: 'Tap a song to play it' }, ...await rowsOf(act('ytm', 'recent'), (t) => ({ title: t.title, sub: t.artist, img: t.art, tap: pick('ytm', 'playSong', { id: t.id }) }))]) }
  ])],
  power: ['Power', 'power', () => openSheet('Power', async () => [
    { heading: 'Screen and session', note: 'Step away from the PC' },
    { title: 'Lock', icon: 'lock', tap: pick('power', 'lock') }, { title: 'Turn screens off', icon: 'screen', tap: pick('power', 'screenOff') },
    { title: 'Sign out', sub: 'Closes your apps', icon: 'signOut', confirm: true, tap: pick('power', 'signOut') },
    { heading: 'Power', note: 'Tap twice to confirm' },
    { title: 'Sleep', icon: 'sleep', confirm: true, tap: pick('power', 'sleep') },
    { title: 'Restart', icon: 'restart', confirm: true, tap: pick('power', 'restart') }, { title: 'Shut down', icon: 'power', confirm: true, tap: pick('power', 'shutDown') },
    ...powerLaterRows()
  ])]
});

// Stays open, so a preset and a device can both be changed; each group shows its own current choice.
function sonarSheet(channel) {
  const name = SONAR[channel][0], mic = channel === 'chatCapture';
  openSheet('Sonar ' + name, async () => {
    // Sonar not answering: say why and what to do, rather than "Nothing to show."
    const d = S.data.sonar;
    if (!d || d.error || !(d.channels || []).length) return [
      { heading: 'SteelSeries Sonar', note: (d && d.error) || 'Not connected' },
      { title: 'SteelSeries Sonar isn\'t running', sub: 'Open SteelSeries GG and turn Sonar on', icon: 'warning', tap: () => openApp('gg') },
      { title: 'Try again', sub: 'Ask Sonar for its devices and presets', icon: 'restart', stay: true, tap: () => sonarSheet(channel) }
    ];
    const [presets, outputs] = await Promise.all([channel === 'master' ? [] : act('sonar', 'presets', { channel }), act('sonar', 'outputs', { channel })]);
    const preset = (p) => ({ title: p.name, icon: p.favorite ? 'star' : 'mixer', active: p.active, stay: true, choice: true, tap: pick('sonar', 'preset', { id: p.id }) });
    const list = presets || [];
    const favourites = list.some((p) => p.favorite);
    // Devices first: there are only a few, while the presets can run to hundreds.
    return [
      { title: 'Prism lighting', sub: 'Colours on your SteelSeries devices, and following Nanoleaf', icon: 'light', stay: true, tap: prismPage },
      { heading: mic ? 'Microphone' : 'Output device', note: mic ? 'Which microphone Sonar listens to' : 'Where the ' + name + ' channel plays' },
      ...(outputs || []).map((o) => ({ title: o.name, icon: mic ? 'mic' : 'headphones', active: o.active, stay: true, choice: true, tap: pick('sonar', 'output', { channel, id: o.id }) })),
      ...(channel === 'master' ? [{ heading: 'Swap button', note: 'Pick two or three: the swap button moves between them' },
        ...(outputs || []).map((o) => ({ title: o.name, icon: 'star', active: favOutputs('sonar').some((f) => f.id === o.id), stay: true, toggles: true, isOn: () => favOutputs('sonar').some((f) => f.id === o.id), tap: () => starOutput('sonar', o) }))] : []),
      ...grouped(list, favourites
        ? [['Favourite EQ presets', 'Sound presets for ' + name + ' you starred in Sonar', (p) => p.favorite], ['Other EQ presets', 'Every other sound preset for ' + name, () => true]]
        : [['EQ presets', 'Sound presets for the ' + name + ' channel', () => true]], preset)
    ];
  });
}

/* ---------- Readings ---------- */

function reading(m, tile) {
  if (m.id.startsWith('disk:')) {
    const free = m.max - m.value;
    if (tile.diskUnit === 'percent') return [Math.round(100 * m.value / m.max), '% used'];
    if (tile.diskUnit === 'tb') return [(free / 1000).toFixed(2), 'TB free'];
    return [Math.round(free), 'GB free'];
  }
  return [Math.abs(m.value) < 10 && !Number.isInteger(m.value) ? m.value.toFixed(1) : Math.round(m.value), m.unit || ''];
}

// "disk:*" or "bat:*" stands for every reading of that kind
function chosen(tile) {
  const all = metrics();
  return (tile.ids || []).flatMap((id) => (id.endsWith('*') ? Object.values(all).filter((m) => m.id.startsWith(id.slice(0, -1))) : all[id] ? [all[id]] : []));
}

// How worrying a reading is, for the colour of its meter and a small warning mark: 'warn', 'bad' or ''.
// Batteries worry when low; load, memory, storage used and temperatures when high. Other readings never do.
function readingSeverity(m) {
  const v = m.value, id = m.id || '';
  if (!Number.isFinite(v)) return '';
  if (/^bat:/.test(id)) return /charging/i.test(m.name || '') ? '' : v <= 10 ? 'bad' : v <= 20 ? 'warn' : '';
  if (/^disk:/.test(id)) { const used = m.max > 0 ? v / m.max : 0; return used >= 0.97 ? 'bad' : used >= 0.9 ? 'warn' : ''; } // value is GB used of max
  if (m.unit === '%' && m.max === 100 && (/^(cpu|gpu|ram)/.test(id) || /^nv:\d+:load$/.test(id))) return v >= 97 ? 'bad' : v >= 90 ? 'warn' : '';
  if (m.unit === '\u00B0C') return v >= 95 ? 'bad' : v >= 85 ? 'warn' : '';
  return '';
}

// The line runs the graph's whole width even before a full minute is kept, so a fresh graph is not a sliver at one side.
function graph(values, max) {
  const top = max || Math.max(1, ...values) * 1.15, span = Math.max(1, values.length - 1);
  return values.map((v, i) => (i * 100 / span).toFixed(1) + ',' + (40 - clamp(v / top, 0, 1) * 38).toFixed(1)).join(' ');
}

// Names for a narrow tile, where "Download" would be cut to "Do..." and "CPU load" to "CPU l...": an arrow says which
// way at a glance, and the part's own short name is enough. The whole name shows with the mouse resting on it.
const SHORT_NAMES = { down: '↓', up: '↑', cpu: 'CPU', gpu: 'GPU', ram: 'RAM' };

// Process names as Windows gives them: one in capitals ("OUTLOOK") reads as shouting next to "Spotify", so it gets a capital
// letter only. Short ones ("VLC", "OBS") are left alone, as those are names said letter by letter.
const TOP_BY = [['', 'Processor', 'top', 'value'], ['memory', 'Memory', 'topMemory', 'mb'], ['disk', 'Disk', 'topDisk', 'disk']];
const topAppName = (name) => (/^[A-Z][A-Z0-9]{4,}$/.test(name) ? name[0] + name.slice(1).toLowerCase() : name);

/* ---------- Tile types ---------- */

const LOOK = [['label', 'Name', 'text'], ['icon', 'Icon', 'icon']];
// Extra ways to lay out a set of readings (styles in main.css under "Reading views").
const VIEWS = [['cards', 'Small cards'], ['columns', 'Bar chart'], ['list', 'Simple list']];

// Lays out n readings in a view: cards get the grid whose cells are closest to a comfortable shape.
// Too little room for cards or columns falls back to a list or bars rather than squashing them.
function fitView(list, style, n, spot, titled) {
  const W = spot.w * CELL - 36, H = spot.h * CELL - 28 - (titled ? 30 : 0);
  let use = style, cols = 1;
  if (style === 'cards') {
    let best = -Infinity;
    for (let c = 1; c <= Math.max(1, n); c++) {
      const r = Math.ceil(n / c), cw = W / c, ch = H / r, shape = cw / ch;
      const score = -Math.abs(Math.log(shape / 1.6)) - (c * r - n) * 0.35;
      if (score > best) { best = score; cols = c; }
    }
    if (W / cols < 100 || H / Math.ceil(n / cols) < 64) use = 'list';
  }
  if (style === 'columns' && W / Math.max(1, n) < 46) use = 'bar';
  for (const s of ['cards', 'columns', 'list', 'bar']) list.classList.toggle(s, s === use);
  list.style.setProperty('--cols', cols);
}

// Graphs, rings and big numbers: side by side on a wide tile, one above another on a tall one,
// and a grid when there are several, whichever leaves each reading closest to a comfortable shape.
function fitFlow(list, style, n, spot, titled) {
  const W = spot.w * CELL - 36, H = spot.h * CELL - 28 - (titled ? 30 : 0);
  const pick = (ideal) => {
    let cols = n, best = -Infinity;
    for (let c = 1; c <= n; c++) {
      const r = Math.ceil(n / c), score = -Math.abs(Math.log((W / c) / (H / r) / ideal)) - (c * r - n) * 0.4;
      if (score > best) { best = score; cols = c; }
    }
    return cols;
  };
  let cols = pick(style === 'ring' ? 1 : style === 'graph' ? 1.2 : 1.4);
  // Rings too small to hold their name ("CPU..." on a 2x2): the name goes under each ring, so a ring and its name
  // are taller than wide, and two of them sit side by side.
  const under = style === 'ring' && Math.min(W / cols, H / Math.ceil(n / cols)) < 120;
  if (under) cols = pick(0.8);
  list.classList.toggle('under', under);
  list.classList.toggle('flow', n > 1);
  list.classList.toggle('stacked', n > 1 && cols === 1);
  list.style.setProperty('--cols', cols);
}

/* ---------- A finished timer pops up whatever page is showing ---------- */

let timerRingKey = '', timerSoundAt = 0;
function checkTimers() {
  if (inWidget && !slotIsReal()) return;
  const done = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith('timer:')) continue;
    let v;
    try { v = JSON.parse(localStorage.getItem(key)); } catch (e) { continue; }
    // One that ran out hours ago (the panel was off) is not worth ringing for now.
    if (!v || !v.end || v.end > Date.now() || Date.now() - v.end >= 6 * 3600000) continue;
    const next = nextTurn(v); // work and rest by turns goes straight on (soundmore.js)
    if (next) { localStorage.setItem(key, JSON.stringify(next)); safely(() => timerTurned(next)); continue; }
    if (!v.told) { v.told = 1; localStorage.setItem(key, JSON.stringify(v)); safely(() => timerEnded(key, v)); }
    done.push([key, v]);
  }
  const ringKey = done.map(([k]) => k).join();
  // A sound when a timer runs out, then again every 10 seconds for two minutes until it is answered
  if (done.length && Date.now() - timerSoundAt >= 10000 && Date.now() - Math.max(...done.map(([, v]) => v.end)) < 120000) {
    timerSoundAt = Date.now();
    alertSound('timer', ringKey + ':' + Math.floor(Date.now() / 10000));
  }
  if (ringKey === timerRingKey) return;
  timerRingKey = ringKey;
  let box = $('timerRing');
  if (!done.length) { if (box) box.remove(); return; }
  if (!box) { box = h('div.timerRing.noSwipe', { id: 'timerRing' }); $('stage').append(box); }
  const answer = (key, next) => () => { localStorage.setItem(key, JSON.stringify(next())); timerRingKey = null; checkTimers(); update(); };
  box.replaceChildren(h('div.timerShade', { onclick: () => done.forEach(([k]) => answer(k, () => ({ left: 0 }))()) }), h('div.timerCards', null, done.map(([key, v]) => {
    const tile = ((panel() && panel().tiles) || []).find((x) => 'timer:' + x.id === key);
    const name = v.name || (tile && tile.label) || 'Timer';
    return h('div.timerCard', null, icon('timer'), h('b', null, "Time's up"),
      h('span.sub', null, name + (v.length ? ', ' + (v.length >= 60 ? Math.round(v.length / 60) + ' min' : Math.round(v.length) + ' s') : '') + ', finished ' + new Date(v.end).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
      h('div.timerButtons', null,
        h('button.pill', { onclick: answer(key, () => ({ left: 0 })) }, 'Stop'),
        h('button.pill.quiet', { onclick: answer(key, () => ({ end: Date.now() + 60000, length: 60 })) }, '+1 min'),
        h('button.pill.quiet', { onclick: answer(key, () => ({ end: Date.now() + 300000, length: 300 })) }, '+5 min')));
  })));
}
setInterval(() => { try { checkTimers(); } catch (e) { console.error(e); } }, 1000);

/* ---------- Screens: a small pop-up from a double tap on brightness ---------- */

// [name, icon, brightness, Night light]
const SCREEN_PRESETS = [['Day', 'brightness', 100, false], ['Evening', 'moon', 60, true], ['Night', 'moon', 25, true], ['Dim', 'moon', 5, true]];

function screenPopup() {
  const pop = popup('Screens');
  const chip = (label, mark, tap) => h('button.chip', { onclick: tap }, icon(mark), h('span', null, label));
  const night = chip('Night light', 'moon', () => {
    const on = !(S.data.display && S.data.display.nightLight);
    night.classList.toggle('on', on);
    act('display', 'nightLight', { value: on });
  });
  const hdr = h('div.chips'), hdrHead = h('span.popHead', null, 'HDR');
  let hdrKey = null;
  const hdrChips = () => {
    const all = hdrScreens(S.data), key = JSON.stringify(all);
    if (key === hdrKey) return;
    hdrKey = key;
    hdrHead.hidden = hdr.hidden = !all.length;
    hdr.replaceChildren(...all.map((x) => { const b = chip(x.name, 'screen', () => { x.on = !x.on; hdrKey = null; act('display', 'hdr', { id: x.id, value: x.on }); hdrChips(); }); b.classList.toggle('on', x.on); b.setAttribute('aria-pressed', String(x.on)); return b; }));
  };
  let armed = 0;
  const off = chip('Screens off', 'power', () => {
    if (Date.now() - armed > 3000) { armed = Date.now(); setText(off.lastChild, 'Tap again'); setTimeout(() => setText(off.lastChild, 'Screens off'), 3000); return; }
    pop.close();
    act('display', 'sleep');
  });
  const presets = SCREEN_PRESETS.map(([name, mark, value, warm]) => chip(name, mark, () => {
    act('display', 'brightness', { id: '', value });
    act('display', 'nightLight', { value: warm }).catch(() => {});
    toast(name + ': ' + value + '%' + (warm ? ' with Night light' : ''));
  }));
  const all = fader({ ...source('bright'), across: true, double: null });
  const list = h('div.scrList', null, h('p.sub', null, 'Asking your screens...'));
  if (pop.node === $('sheet')) pop.node.classList.add('wide');
  pop.body.append(h('div.popTop', null, all.node, h('div.chips', null, night, off)), hdrHead, hdr, h('span.popHead', null, 'Presets'), h('div.chips', null, ...presets), list);
  const faders = [all];
  const contrast = {};

  (async () => {
    const screens = (await act('display', 'screens')) || [];
    if (!list.isConnected) return;
    const groups = screens.map((m) => {
      const parts = [h('b', null, m.name)];
      if (m.brightness === null || m.brightness === undefined) parts.push(h('p.sub', null, 'This screen does not take brightness from Windows.'));
      else {
        const b = fader({ label: 'Brightness', icon: 'brightness', across: true, slow: 400,
          get: (d) => { const x = monitorsOf(d).find((y) => y.id === m.id); return x ? { value: x.brightness } : null; },
          set: (value) => act('display', 'brightness', { id: m.id, value }) });
        faders.push(b);
        parts.push(b.node);
      }
      if (m.contrast !== null && m.contrast !== undefined) {
        contrast[m.id] = m.contrast;
        const c = fader({ label: 'Contrast', icon: 'contrast', across: true, slow: 400,
          get: () => ({ value: contrast[m.id] }), set: (value) => { contrast[m.id] = value; act('display', 'contrast', { id: m.id, value }); } });
        faders.push(c);
        parts.push(c.node);
      }
      const inputs = h('div.chips.scrInputs');
      parts.push(inputs);
      return [m, inputs, h('div.scrOne', null, ...parts)];
    });
    list.replaceChildren(...(groups.length ? groups.map((g) => g[2]) : [h('p.sub', null, 'No screens answered.')]));
    tick();
    // Which cable each screen shows: slower to ask, so it fills in afterwards. Two taps switch, in case it is this screen.
    const found = (await act('display', 'inputs')) || [];
    for (const [m, row] of groups) {
      const mine = found.filter((x) => x.id === m.id);
      if (!mine.length) continue;
      row.replaceChildren(h('span.sub', null, 'Input'), ...mine.map((x) => {
        let ready = 0;
        const b = h('button.chip' + (x.active ? '.on' : ''), { onclick: () => {
          if (x.active) return;
          if (Date.now() - ready > 3000) { ready = Date.now(); toast('Tap ' + x.name + ' again to switch ' + m.name + '.'); return; }
          act('display', 'input', { id: m.id, code: x.code });
          row.querySelectorAll('.chip').forEach((n) => n.classList.toggle('on', n === b));
        } }, h('span', null, x.name));
        return b;
      }));
    }
  })();

  const tick = () => {
    if (!pop.node.isConnected || $('sheet').hidden) return clearInterval(timer);
    for (const f of faders) f.update(S.data);
    night.classList.toggle('on', !!(S.data.display && S.data.display.nightLight));
    hdrChips();
  };
  const timer = setInterval(tick, 250);
  tick();
}

const queueSheet = () => openSheet('Up next', async () => [{ heading: 'Queue', note: 'Tap a song to skip to it' }, ...((S.data.ytm && S.data.ytm.queue) || []).map((t) => ({ title: t.title, sub: t.artist, img: t.art, tap: pick('ytm', 'queue', { value: t.index }) }))]);
const playerSheet = () => openSheet('Player', async () => [{ heading: 'Open players', note: 'Which one this tile shows and controls' },
  ...((S.data.media && S.data.media.players) || []).map((p) => ({ title: p.name, sub: p.playing ? 'Playing' : 'Paused', icon: p.playing ? 'play' : 'pause', active: p.id === S.data.media.player, tap: pick('media', 'choose', { id: p.id }) })),
  { title: 'Follow Windows', sub: 'Whichever Windows says is in use', icon: 'music', tap: pick('media', 'choose', { id: '' }) }]);

function face(tile, name, label) {
  const mark = icon(tile.icon || name), text = h('span.label', null, tile.label || label);
  return { mark, text, all: [mark, text] };
}

// What a slider with nothing to control says where its number goes, so an empty tile does not look broken.
const FADER_NONE = {
  out: 'No device', in: 'No device', sonar: 'Not connected', chatmix: () => (chatMix.got && !chatMix.got.on ? 'Off in Sonar' : 'Not connected'), app: 'Not playing', bright: 'Not available', light: 'Not connected',
  ytm: (d) => (d.ytm && !d.ytm.error && !d.ytm.status ? 'Nothing playing' : 'Not connected')
};

const TYPES = {
  fader: {
    fields: [['source', 'Controls', 'select', sourceOptions], ...LOOK, ['steps', 'Script steps ($value holds the level)', 'steps', null, (t) => t.source === 'script'],
      ['nudge', 'Show - and + buttons', 'check'], ['meter', 'Show the live level', 'check', null, (t) => /^(out|in|app:.*)?$/.test(t.source || '')]],
    build(t, node, spot) {
      const s = source(t.source, t), src = t.source || 'out', flow = src === 'out' || src === 'in' ? src : null;
      const look = { label: t.label || s.label, icon: t.icon || s.icon, across: spot.w > spot.h };
      const f = src === 'chatmix' ? chatMixSlider(look) : fader({ ...s, ...look, iconOff: t.icon ? null : s.iconOff });
      const number = f.node.querySelector('.number'), none = FADER_NONE[(t.source || 'out').split(':')[0]] || 'Not available';
      node.classList.add('faderTile');
      node.append(f.node);
      const across = spot.w > spot.h, named = flow && (across ? spot.w >= 6 : spot.h >= 4) && deviceName(f, flow);
      // Beside or under the slider: swap between your own outputs (once two are picked), and one step down or up.
      const swap = src === 'out' && (across ? spot.w >= 5 : spot.h >= 4) && swapButton();
      const side = h('div.faderSide', null, t.nudge ? press('remove', 'One step down', () => f.nudge(-2)) : null, t.nudge ? press('add', 'One step up', () => f.nudge(2)) : null, swap || null);
      if (t.nudge || swap) node.append(side);
      if (t.nudge && !across && spot.h < 3) node.classList.add('faderTight'); // the buttons leave no room for the name
      node.classList.toggle('faderAcross', across);
      if (t.meter && (flow || src.startsWith('app:'))) {
        const m = h('i.meter');
        let peak = 0;
        f.node.append(m);
        meterLoop(node, (l) => { peak = Math.max(Math.sqrt(l[src] || 0), peak * 0.7); m.style.setProperty('--peak', peak.toFixed(3)); });
      }
      return (d) => {
        if (named) named(d);
        if (swap) swap.hidden = !canSwapOutput();
        side.hidden = !t.nudge && !(swap && !swap.hidden);
        if (!t.label && t.source && t.source.startsWith('bright:')) { const m = monitorsOf(d).find((x) => t.source === 'bright:' + x.id); if (m) setText(f.label, m.name); }
        f.update(d);
        if (f.node.classList.contains('missing')) setText(number, typeof none === 'function' ? none(d) : none);
      };
    }
  },

  toggle: {
    fields: [['what', 'Switches', 'select', () => Object.entries(TOGGLES).map(([id, x]) => [id, x[0]])],
      ['screen', 'Screen', 'select', () => [['', 'Ask which when there are several'], ...hdrScreens(S.data).map((x) => [x.id, x.name])], (t) => t.what === 'hdr'],
      ['light', 'Lights', 'select', () => [['', 'Every light'], ...lightPlaces(S.data).map((p) => [p.id, p.name])], (t) => t.what === 'lights'], ...LOOK, ['iconOn', 'Icon when on', 'icon'], ['labelOn', 'Name when on', 'text']],
    build(t, node, spot) {
      // offer (optional): when the switch can't be used, (d) => [words, tap] says why and what a tap does instead
      // named (optional): (d, t) => the name when it depends on what was chosen for the tile
      const [label, on, off, get, set, details, offer, named] = TOGGLES[t.what] || TOGGLES.mic;
      const f = face(t, on, label);
      const status = h('span.sub');
      let state, instead = null, working = false;
      // A hotspot or a radio can take many seconds: the tile says it is at it rather than looking as if the tap was missed.
      const wait = (p) => {
        if (!p || !p.then) return;
        const slow = setTimeout(() => { working = true; node.classList.add('working'); update(); }, 500);
        Promise.resolve(p).catch(() => {}).then(() => { clearTimeout(slow); working = false; node.classList.remove('working'); update(); });
      };
      node.classList.add('switch');
      // A 2x2 switch keeps its name to one line and shows its state on the icon's ring (main.css), not in a line of text
      // that would sit on the tile's edge; words that offer something to tap still show.
      if (spot.w <= 2 && spot.h <= 2) node.classList.add('ringOnly');
      // Any low switch (3x2 too) keeps its name to one line, so a wrapped name ("Keyboard / legends") cannot push the
      // state off the bottom; a long name steps down a size first, as on a 2x2.
      const oneLine = spot.h <= 2;
      node.classList.add('pressTile', ...(oneLine ? ['oneLine'] : []));
      const main = h('button.press', { onclick: () => { if (typeof state === 'boolean') wait(set(!state, t)); else if (instead) instead[1](); } }, f.mark, h('span.words', null, f.text, status));
      node.append(main);
      if (details && spot.w > 2) node.append(press('more', 'Details', () => details(t)));
      return (d) => {
        state = get(d, t);
        instead = typeof state !== 'boolean' && offer ? offer(d) : null;
        node.classList.toggle('on', state === true);
        node.classList.toggle('missing', typeof state !== 'boolean');
        status.classList.toggle('offer', !!instead);
        setText(status, working ? 'Working...' : instead ? instead[0] : typeof state !== 'boolean' ? 'Not available' : t.what === 'wifi' && state && d.network.viaWifi ? d.network.connection : t.what === 'hotspot' && state ? d.network.hotspotClients + ' connected' : state ? 'On' : 'Off');
        setIcon(f.mark, state ? t.iconOn || t.icon || on : t.icon || off);
        const name = state && t.labelOn ? t.labelOn : t.label || (named && named(d, t)) || label;
        if (f.text.textContent !== name || !f.text.dataset.sized) {
          setText(f.text, name);
          f.text.dataset.sized = '1';
          // On a low switch a long name steps down a size to stay whole on its one line (measured once drawn).
          if (oneLine) requestAnimationFrame(() => { f.text.classList.remove('long'); f.text.classList.toggle('long', f.text.scrollWidth > f.text.clientWidth + 1); });
        }
        const said = f.text.textContent + (status.textContent ? ': ' + status.textContent : '');
        if (main.title !== said) main.title = said; // the whole name and state, also for a screen reader
      };
    }
  },

  menu: {
    fields: [['what', 'Opens', 'select', () => Object.entries(menus).map(([id, x]) => [id, x[0]])], ...LOOK],
    build(t, node, spot) {
      const [label, name, open] = menus[t.what] || menus.output;
      // Big enough for the list itself: show it in the tile, kept fresh, instead of a button that opens it.
      if (INLINE_MENUS[t.what] && spot.w >= 5 && spot.h >= 4 && !t.simple) {
        const box = h('div.inlineList');
        node.classList.add('inlineMenu');
        node.append(box);
        let at = 0, device = '';
        const need = (MENU_NEEDS[t.what] || [])[0], flow = t.what === 'output' ? 'out' : t.what === 'input' ? 'in' : null;
        const fill = () => {
          if (!box.isConnected && at) return;
          at = Date.now(); inlineSheet = box; inlineAsk = { why: '' };
          try { open(); } finally { inlineSheet = inlineAsk = null; }
        };
        // Tapping a row changes something: show the result shortly after.
        box.addEventListener('click', (e) => {
          const row = e.target.closest('.row');
          if (row && row.textContent.includes('Tap again')) return; // waiting for the confirming tap
          setTimeout(fill, 900);
        });
        box.append(h('p.sub', null, 'Loading...'));
        setTimeout(fill, 0);
        return (d) => {
          const x = need && d[need], now = (flow && x && x[flow] && x[flow].id) || '', changed = !!device && !!now && now !== device; // reading it keeps the service awake
          if (now) device = now;
          if ((changed || Date.now() - at > INLINE_MENUS[t.what] * 1000) && !S.editing) fill();
        };
      }
      const status = h('span.sub'), f = face(t, name, label);
      // menuTile: a chevron in the corner says a tap opens a list (pass-a.css).
      node.classList.add('pressTile', 'menuTile');
      node.append(h('button.press', { onclick: () => open() }, f.mark, h('span.words', null, f.text, status)));
      // Room for one more button: the thing most often wanted from this list, without opening it.
      const wide = spot.w >= 4 && !t.simple;
      const swap = wide && t.what === 'output' && swapButton();
      const quick = swap || (wide && t.what === 'power' && press('lock', 'Lock this PC', pick('power', 'lock')));
      if (quick) { quick.classList.add('menuQuick'); node.append(quick); }
      const connected = () => {
        const all = Object.values(metrics()).filter((m) => m.id.startsWith('bat:'));
        return all.slice(0, 2).map((m) => m.name.replace(/ \(charging\)/, '') + ' ' + Math.round(m.value) + '%').join(', ') + (all.length > 2 ? ', +' + (all.length - 2) : '');
      };
      return (d) => {
        if (swap) { swap.hidden = !canSwapOutput(); node.classList.toggle('hasQuick', !swap.hidden); } else if (quick) node.classList.add('hasQuick');
        const flow = t.what === 'output' ? 'out' : t.what === 'input' ? 'in' : null;
        // With no state of its own to show, the line under the name says what the list holds.
        // (.hint: a 2x2 tile leaves it out, as it would be cut.)
        const device = flow && d.audio && d.audio[flow] ? d.audio[flow].name.split(' (')[0] : '';
        const more = t.what === 'hold' ? (holding() ? 'Until ' + holdUntil(holding().until) : '') : t.what === 'networks' ? d.network && d.network.viaWifi && d.network.connection : t.what === 'devices' && spot.w >= 4 ? connected() : '';
        status.classList.toggle('hint', !device);
        setText(status, device || more || MENU_HINTS[t.what] || '');
      };
    }
  },

  media: {
    fields: [['from', 'Player', 'select', () => [['ytm', 'YouTube Music'], ['spotify', 'Spotify'], ['windows', 'Anything playing in Windows']]], ['noVolume', 'Hide the player\'s volume', 'check']],
    build(t, node, spot) {
      const spotify = t.from === 'spotify', ytm = t.from !== 'windows' && !spotify, service = ytm ? 'ytm' : spotify ? 'spotify' : 'media';
      const art = h('img', { alt: '' }), title = h('b'), artist = h('span.sub');
      const seek = wheelStep(h('input', { type: 'range', min: 0, value: 0, 'aria-label': 'Seek' }), 5), now = h('span'), total = h('span'); // 5 s a wheel click
      const play = press('play', 'Play or pause', () => act(service, 'toggle'));
      play.classList.add('main');
      const like = ytm && press('like', 'Like', () => act('ytm', 'like'));
      const roomy = spot.h >= 4 && spot.w >= 6; // room for every button
      const shuffle = (ytm || spotify || roomy) && press('shuffle', 'Shuffle', () => act(service, 'shuffle'));
      const repeat = (spotify || roomy) && press('repeat', 'Repeat', () => (ytm ? act('ytm', 'repeat', { value: ((Number(lastM.repeat) || 0) + 1) % 3 }) : act(service, 'repeat')));
      const upNext = ytm && spot.w >= 8 && spot.h >= 6 && spot.w < 11 && press('list', 'Up next', () => (ownMusic() ? openMusic('Queue') : queueSheet()));
      // The player's own volume, not the whole PC's. For Windows' player that is the app it belongs to.
      const volApp = () => { const id = spotify ? 'spotify' : String(lastM.player || '').toLowerCase(); return id && ((S.data.audio && S.data.audio.apps) || []).find((a) => id.includes(a.id.toLowerCase())); };
      const vol = !t.noVolume && spot.w >= 8 && spot.h >= 4 && fader(ytm ? { ...source('ytm'), label: 'Volume', icon: 'speaker' }
        : { label: 'Volume', icon: 'speaker', iconOff: 'speakerOff', get: () => level(volApp()), set: (value) => { const a = volApp(); if (a) act('audio', 'appVolume', { app: a.id, value }); }, tap: (value) => { const a = volApp(); if (a) act('audio', 'appMute', { app: a.id, value }); } });
      const players = !ytm && !spotify && spot.w >= 6 && spot.h >= 4 && h('div.playerPick');
      let playersKey = '';
      const setup = h('button.pill', {
        onclick: async () => {
          if (spotify) return act('spotify', 'open');
          ownPlayerSheet();
        }
      }, spotify ? 'Open Spotify' : 'Set up');
      const openYtm = ytm && appButton('ytm'); // while YouTube Music Desktop App is closed (core.js)
      const movie = ytm && musicVideo(t, node);
      let held = false, artKey = '';
      seek.addEventListener('input', () => { held = true; setText(now, clock(seek.value)); paint(); });
      seek.addEventListener('change', () => { act(service, 'seek', { value: Number(seek.value) }); setTimeout(() => { held = false; }, 1500); });
      // Let go where it started, there is no "change" to say so.
      for (const end of ['pointerup', 'pointercancel']) seek.addEventListener(end, () => setTimeout(() => { held = false; }, 1500));
      const paint = () => seek.style.setProperty('--level', seek.max > 0 ? seek.value / seek.max : 0);

      // Shapes: short (one row), narrow (no art), tall (art on top), and with room to spare YouTube Music also lists what plays next.
      const shape = ytm && !t.simple && spot.w >= 11 && spot.h >= 6 ? 'big' : ytm && !t.simple && spot.w >= 11 && spot.h >= 4 ? 'side' : spot.h >= 6 ? 'tall' : '';
      node.classList.add('media', spot.h < 4 ? 'short' : 'full', spot.w < 5 && spot.h < 6 ? 'narrow' : 'roomy', ...(shape ? [shape] : []));
      // Art beside the song is as wide as it may be (44% of the tile) yet shorter than the tile: rather than a gap under it,
      // the seek bar and buttons run the whole width under the art and the song (6x4, for one).
      if (!shape && spot.h >= 4 && spot.w >= 5 && spot.h * CELL - 26 - 0.44 * spot.w * CELL > 60) node.classList.add('controlsUnder');
      // TileDock's own player: the way to its full screen on every size. On the cover, or in the corner where no cover shows.
      const browse = ytm && press('full', 'Browse music', () => openMusic());
      if (browse) browse.classList.add('mzCorner');
      const queue = (shape === 'big' || shape === 'side') && h('div.queue');
      let queueKey = '';
      node.append(...[
        h('button.art',{ 'aria-label': 'Browse music', onclick: () => { if (ytm) (ownMusic() ? openMusic() : menus.music[2]()); else if (spotify) act('spotify', 'open'); else playerSheet(); } }, art, icon('music'), ytm ? h('span.mzBadge', null, icon('full')) : null),
        movie && movie.screen,
        h('div.info', null, movie && movie.versions, players || null, title, artist, setup, openYtm),
        h('div.seek', null, seek, h('div.times', null, now, total)),
        h('div.controls', null, upNext || null, shuffle || null, press('previous', 'Previous', () => act(service, 'previous')), play, press('next', 'Next', () => act(service, 'next')), ...(like && repeat ? [repeat, like] : [like || repeat || null])),
        queue, vol && vol.node, browse
      ].filter(Boolean)); // only YouTube Music has a video screen
      if (ytm) node.querySelector('.info').addEventListener('click', (e) => { if (ownMusic() && !e.target.closest('button')) openMusic(); });
      if (vol) { vol.node.classList.add('mediaVol'); node.classList.add('withVol'); }
      let lastM = {};
      const showTime = () => {
        const x = lastM;
        setIcon(play.firstChild, x.playing ? 'pause' : 'play');
        if (!held) { seek.max = Math.round(x.length || 0); seek.value = Math.round(x.position || 0); setText(now, clock(x.position)); paint(); }
        setText(total, clock(x.length));
      };
      const drawQueue = (m) => {
        const list = (m.queue || []).slice(0, 15);
        const key = list.map((q) => q.index + q.title).join();
        if (key === queueKey) return;
        queueKey = key;
        queue.replaceChildren(h('b.queueHead', null, 'Up next'), ...(list.length ? list.map((q) => {
          const img = h('img', { alt: '' });
          setImage(img, q.art);
          return h('button.queueRow', { onclick: () => act('ytm', 'queue', { value: q.index }) }, img, h('span.words', null, h('span', null, q.title), h('span.sub', null, q.artist)));
        }) : [h('span.sub', null, 'Nothing queued')]));
      };

      return async (d) => {
        const m = d[service] && !d[service].error ? d[service] : {};
        const idle = spotify ? { closed: 'Spotify is closed', idle: 'Spotify is open' }[m.status]
          : { setup: 'YouTube Music', pairing: 'Code ' + m.code, closed: 'YouTube Music is closed' }[m.status];
        const failed = !!(d[service] && d[service].error), waiting = !(service in d);
        setText(title, m.title || idle || (failed ? 'Could not be read' : waiting ? 'Loading...' : 'Nothing playing'));
        setText(artist, m.title ? m.artist : failed ? (spotify ? 'Spotify' : ytm ? 'YouTube Music' : 'Windows') + ' did not say what is playing. Trying again.' : waiting ? '' : (spotify ? { idle: 'Play a song in Spotify to control it from here' }
          : { setup: 'Not set up yet', pairing: 'Check it matches, then choose Allow in YouTube Music' })[m.status]
          || (m.title || idle ? '' : spotify ? 'Play a song in Spotify to control it here' : ytm ? (ownMusic() ? 'Tap here to pick some music' : 'Play a song in YouTube Music to control it here') : 'Play something on this PC to control it here'));
        setup.hidden = spotify ? m.status !== 'closed' : m.status !== 'setup';
        if (openYtm) openYtm.show(m.title ? {} : d);
        node.classList.toggle('empty', !m.title);
        node.classList.toggle('ownMusic', ytm && !!m.own);
        if (movie) movie.update(m);
        if (queue) drawQueue(m);
        lastM = m;
        showTime();
        if (ytm) like.classList.toggle('lit', !!m.liked);
        // YouTube Music gives 0, 1 or 2; Windows' players none, list or track. A player that offers neither shows no dead button.
        const again = ytm ? ['none', 'list', 'track'][Number(m.repeat) || 0] : m.repeat;
        if (shuffle) { shuffle.classList.toggle('lit', !!m.shuffle); if (!ytm && !spotify) shuffle.hidden = !m.canShuffle; }
        if (repeat) { repeat.classList.toggle('lit', again === 'list' || again === 'track'); setIcon(repeat.firstChild, again === 'track' ? 'repeatOne' : 'repeat'); if (!ytm && !spotify) repeat.hidden = !m.canRepeat; }
        if (vol) { vol.update(d); node.classList.toggle('withVol', !vol.node.classList.contains('missing') && !!m.title); }
        if (players) {
          const open = m.players && m.players.length > 1 ? m.players : [], k = open.map((p) => p.id + p.playing).join('|') + m.player;
          if (k !== playersKey) {
            playersKey = k;
            players.replaceChildren(...open.slice(0, spot.w >= 8 ? 3 : 2).map((p) => h('button.tileChip' + (p.id === m.player ? '.on' : ''), { onclick: () => act('media', 'choose', { id: p.id }) }, h('span', null, p.name))),
              ...(open.length > (spot.w >= 8 ? 3 : 2) ? [h('button.tileChip', { onclick: playerSheet }, h('span', null, '+' + (open.length - (spot.w >= 8 ? 3 : 2))))] : []));
          }
        }
        if (ytm) setImage(art, m.art);
        else if ((m.art || '') !== artKey) { const key = artKey = m.art || '', got = await coverArt(service, key); if (artKey === key) setImage(art, got); }
      };
    }
  },

  mixer: {
    fields: [['master', 'Add the speakers', 'check'], ['tools', 'Saved mixes, hear one app and the output, under the sliders', 'check'], ['sounds', 'Add Windows\' own sounds', 'check']],
    compact: { label: 'App mixer', icon: 'apps', when: (s) => s.w <= 2, summary: (d) => { const n = ((d.audio && d.audio.apps) || []).length; return noSound(d) || (n ? n + (n === 1 ? ' app' : ' apps') + ' playing' : 'Nothing playing'); } },
    build(t, node, spot) {
      const columns = {}, list = h('div.columns'), fixed = [...(t.master ? [fader(source('out'))] : []), ...(t.sounds ? [chimes()] : [])];
      const tools = (t.tools || spot.h >= 6) && spot.w >= 6 && !t.simple && mixerTools(spot);
      const named = t.master && spot.h >= 4 && deviceName(fixed[0], 'out');
      list.append(...fixed.map((f) => f.node));
      node.append(list);
      if (tools) { node.classList.add('withTools'); node.append(tools); }
      fixed.forEach(mixerName);
      watchMixerNames(list);
      return (d) => {
        fixed.forEach((f) => f.update(d));
        if (named) named(d);
        if (tools) tools.update(d);
        // Which apps are making sound right now, not only which could.
        for (const a of (d.audio && d.audio.apps) || []) if (columns[a.id]) columns[a.id].node.classList.toggle('sounding', !!a.playing && !a.muted);
        const apps = (d.audio && d.audio.apps) || [];
        const had = Object.keys(columns).join();
        for (const a of apps) {
          if (columns[a.id]) continue;
          const img = h('img', { alt: '', onerror: () => img.removeAttribute('src') }); // a bad icon shows nothing, not a broken-image box
          const f = columns[a.id] = fader({ ...source('app:' + a.id), label: a.name, img });
          f.node.dataset.src = 'app:' + a.id;
          list.append(f.node);
          mixerName(f);
          act('audio', 'icon', { app: a.id }).then((src) => { if (src) img.src = src; });
        }
        for (const [id, f] of Object.entries(columns)) {
          if (!apps.some((a) => a.id === id)) { f.node.remove(); delete columns[id]; } else f.update(d);
        }
        list.classList.toggle('none', !apps.length && (!fixed.length || !!noSound(d)));
        list.dataset.none = noSound(d) || 'No app is making sound';
        // After the list has its final shape: the first apps arrive while "No app is making sound" still takes the room.
        if (Object.keys(columns).join() !== had) refitMixerNames(list);
      };
    }
  },

  // Like Sonar's mixer, for Windows itself: speakers, microphone and every app making sound, with live levels.
  winmixer: {
    fields: [['noMic', 'Hide the microphone', 'check'], ['noMeters', 'Hide the level meters', 'check'], ['tools', 'Saved mixes, hear one app and the output, under the sliders', 'check'], ['sounds', 'Add Windows\' own sounds', 'check']],
    compact: {
      // Speakers, microphone and each app playing need about 75 pixels apiece.
      label: 'Windows mixer', icon: 'mixer', when: (s, t) => (s.w * CELL) / ((t.noMic ? 1 : 2) + Math.max(1, ((S.data.audio && S.data.audio.apps) || []).length)) < 75,
      summary: (d) => { const o = d.audio && d.audio.out; return o ? 'Speakers ' + (o.muted ? 'muted' : o.volume + '%') : ''; }
    },
    build(t, node, spot) {
      const list = h('div.columns.winmixer'), columns = {}, peaks = {};
      const tall = spot.h > 3;
      const column = (id, f, extra) => {
        const meter = h('i.meter');
        if (!t.noMeters) f.node.append(meter);
        const c = { f, meter, node: h('div.column' + (extra ? '.withRound' : ''), null, f.node, extra) };
        columns[id] = c;
        mixerName(f);
        return c;
      };
      // Two outputs picked for swapping: the button swaps them, and holding it opens the list as before.
      const choose = tall && press('headphones', 'Choose the speakers or headphones', () => { if (Date.now() - heldAt > 900) (canSwapOutput() ? swapOutput : menus.output[2])(); });
      let heldAt = 0;
      if (choose) choose.addEventListener('contextmenu', (e) => { if (byMouse()) return; e.preventDefault(); e.stopPropagation(); heldAt = Date.now(); menus.output[2](); });
      const out = column('out', fader(source('out')), choose);
      const mic = !t.noMic && column('in', fader(source('in')), tall && press('mic', 'Choose the microphone', () => menus.input[2]()));
      const apps = h('div.columns'), own = t.sounds && column('sounds', chimes());
      const names = tall ? [deviceName(out.f, 'out'), ...(mic ? [deviceName(mic.f, 'in')] : [])] : [];
      const tools = (t.tools || spot.h >= 6) && spot.w >= 6 && !t.simple && mixerTools(spot);
      list.append(out.node, ...(mic ? [mic.node] : []), ...(own ? [own.node] : []), h('span.mixerLine'), apps);
      node.append(list);
      if (tools) { node.classList.add('withTools'); node.append(tools); }
      watchMixerNames(list);

      // Levels arrive several times a second while the tile is on screen; the bars fall back smoothly.
      if (!t.noMeters) meterLoop(node, (levels) => {
        for (const [id, c] of Object.entries(columns)) {
          const now = Math.sqrt(levels[id] || 0); // closer to how loud it sounds
          peaks[id] = Math.max(now, (peaks[id] || 0) * 0.7);
          c.meter.style.setProperty('--peak', peaks[id].toFixed(3));
        }
      });

      return (d) => {
        const running = (d.audio && d.audio.apps) || [];
        names.forEach((n) => n(d));
        if (tools) tools.update(d);
        const had = Object.keys(columns).join();
        for (const a of running) {
          if (columns['app:' + a.id]) continue;
          const img = h('img', { alt: '', onerror: () => img.removeAttribute('src') }); // a bad icon shows nothing, not a broken-image box
          const c = column('app:' + a.id, fader({ ...source('app:' + a.id), label: a.name, img }));
          apps.append(c.node);
          act('audio', 'icon', { app: a.id }).then((src) => { if (src) img.src = src; });
        }
        for (const [id, c] of Object.entries(columns)) {
          if (!id.startsWith('app:')) { c.f.update(d); continue; }
          if (!running.some((a) => 'app:' + a.id === id)) { c.node.remove(); delete columns[id]; } else c.f.update(d);
        }
        apps.classList.toggle('none', !running.length);
        apps.dataset.none = noSound(d) || 'No app is making sound';
        // The apps' share of the width, so every column is as wide as the speakers' and the mixer fills a wide tile.
        apps.style.setProperty('--apps', Math.max(1, running.length));
        // Names are fitted once the columns have their final widths. Fitted before (the first apps arriving while
        // "No app is making sound" and a one-column share still held the room, as at app start), they were blanked and
        // nothing measured them again, since the mixer itself kept its size.
        if (Object.keys(columns).join() !== had) refitMixerNames(list);
      };
    }
  },

  sonar: {
    fields: [['channels', 'Channels', 'checks', () => Object.entries(SONAR).map(([id, [name]]) => [id, name])], ['presets', 'EQ presets under the sliders', 'check']],
    // Each slider needs about 80 pixels; with less, show the master level and open the full mixer when tapped.
    compact: {
      label: 'Sonar', icon: 'mixer',
      when: (s, t) => (s.w * CELL) / (t.channels && t.channels.length ? t.channels.length : 6) < 80,
      summary: (d) => { const m = sonarChannel(d, 'master'); return d.sonar && d.sonar.error ? 'Not running' : m ? (m.muted ? 'Muted' : 'Master ' + m.volume + '%') : 'Not connected'; }
    },
    build(t, node, spot) {
      const ids = t.channels && t.channels.length ? t.channels : Object.keys(SONAR);
      // With streamer mode on, Sonar keeps two mixes: what you hear and what your viewers hear.
      let viewers = false, picked = ids.find((id) => id !== 'master') || 'game', presets = [], askedAt = 0, drawn = '';
      const canPick = (t.presets || spot.h >= 6) && spot.w >= 6 && spot.h >= 4 && !t.simple;
      const columns = ids.filter((id) => SONAR[id]).map((id) => {
        const s = source('sonar:' + id), mix = () => (viewers ? { mix: 'streaming' } : {});
        const f = fader({ ...s, get: (d) => { const c = sonarChannel(d, id); return c && viewers ? { value: c.streamVolume, muted: c.streamMuted } : level(c); },
          set: (value) => act('sonar', 'volume', { channel: id, value, ...mix() }), tap: (value) => act('sonar', 'mute', { channel: id, value, ...mix() }) });
        // The preset in use, under its channel: a tap lists that channel's starred presets below, a second tap opens them all.
        const now = canPick && id !== 'master' && h('button.sonarNow', { title: SONAR[id][0] + ' preset', onclick: () => { if (picked === id) sonarSheet(id); else { picked = id; drawn = ''; draw(); } } }, h('span', null, ''));
        return { id, f, now, node: h('div.column', null, f.node, spot.h > 3 && press('mixer', SONAR[id][0] + ' presets and output', () => sonarSheet(id)), canPick ? now || h('span.sonarNow') : null) };
      });
      const hear = h('div.sonarHear', { hidden: true }, ...[['You hear', false], ['Viewers hear', true]].map(([name, v]) => h('button.tileChip', { onclick: () => { viewers = v; mark(); update(); } }, h('span', null, name))));
      const mark = () => [...hear.children].forEach((b, i) => b.classList.toggle('on', !!i === viewers));
      mark();
      const stars = h('div.sonarStars'), foot = h('div.mixerTools', null, stars, h('i.toolGap'), press('light', 'Prism lighting', prismPage), canSwapOutput() ? swapButton() : null);
      const ask = async () => {
        askedAt = Date.now();
        try { presets = (await api('do', { service: 'sonar', action: 'presetsNow', args: {} })).result || []; }
        catch (e) {
          askedAt = Date.now() - 50000; // again in ten seconds
          if (!drawn) stars.replaceChildren(h('span.sub', null, 'Presets could not be read. Trying again.'));
          return;
        }
        draw();
      };
      const draw = () => {
        const k = JSON.stringify([presets, picked]);
        if (k === drawn) return;
        drawn = k;
        for (const c of columns) if (c.now) { const p = presets.find((x) => x.channel === c.id && x.active); setText(c.now.firstChild, p ? p.name : 'No preset'); c.now.classList.toggle('on', c.id === picked); }
        const mine = presets.filter((p) => p.channel === picked && (p.favorite || p.active)), show = mine.slice(0, Math.max(2, Math.floor(spot.w / 2.4) - 1));
        stars.replaceChildren(h('span.sub', null, SONAR[picked][0] + ' presets'), ...show.map((p) => h('button.tileChip' + (p.active ? '.on' : ''), { onclick: async () => {
          if (await act('sonar', 'preset', { id: p.id }) === undefined) return;
          presets = presets.map((x) => (x.channel === picked ? { ...x, active: x.id === p.id } : x)); draw();
        } }, h('span', null, p.name))), h('button.tileChip.line', { onclick: () => sonarSheet(picked) }, h('span', null, mine.length > 1 ? 'All presets' : 'Star some in Sonar, or see all')));
      };
      let sheetWas = false;
      const problem = h('p.problem'), openGg = appButton('gg'); // while SteelSeries GG is closed (core.js)
      node.classList.add('sonarMix');
      node.append(...(spot.h >= 4 && spot.w >= 4 ? [hear] : []), h('div.columns', null, columns.map((c) => c.node)), ...(canPick ? [foot] : []), problem, openGg);
      if (canPick) node.classList.add('withTools');
      return (d) => {
        const live = !!(d.sonar && d.sonar.streamer);
        if (!live) viewers = false;
        hear.hidden = !live;
        node.classList.toggle('hearing', live);
        if (canPick && d.sonar && !d.sonar.error && (Date.now() - askedAt > 60000 || (Date.now() - askedAt > 3000 && $('sheet').hidden && sheetWas)) && node.checkVisibility()) { sheetWas = false; ask(); }
        if (!$('sheet').hidden) sheetWas = true; // a preset may have been changed in the list: asked again once it closes
        columns.forEach((c) => c.f.update(d));
        // No channels at all (Sonar not answering yet): say so, rather than six empty sliders and no word why.
        const none = !(d.sonar && d.sonar.error) && !((d.sonar && d.sonar.channels) || []).length;
        node.classList.toggle('sonarOff', none || !!(d.sonar && d.sonar.error));
        setText(problem, (d.sonar && d.sonar.error) || (none ? 'Waiting for SteelSeries Sonar. Is GG running with Sonar on?' : ''));
        openGg.show(d.sonar && d.sonar.error ? d : {});
      };
    }
  },

  sensor: {
    // Each style named with the job it does best, so the choice is easy.
    fields: [['ids', 'Readings', 'metrics'], ['style', 'Show as', 'select', () => [['number', 'Big numbers: the value at a glance'], ['bar', 'Bars: how full (storage, batteries)'], ['ring', 'Rings: a share of the whole'], ['graph', 'Graphs: the last minute, to see change'], ...VIEWS.map(([v, n]) => [v, n + (v === 'columns' ? ': compare readings side by side' : v === 'cards' ? ': several readings, each with a bar' : ': names and values only')])]],
      ['diskUnit', 'Storage shown as', 'select', () => [['gb', 'GB free'], ['tb', 'TB free'], ['percent', 'Percent used']], (t) => (t.ids || []).some((i) => i.startsWith('disk:'))],
      ['span', 'Graphs show', 'select', () => [['', 'The last minute'], ['hour', 'The last hour']], (t) => t.style === 'graph'], ['label', 'Title', 'text']],
    build(t, node, spot) {
      const pastOf = (id) => (t.span === 'hour' && S.hour[id] && S.hour[id].list.length > 1 ? S.hour[id].list : S.history[id]) || [];
      // Why nothing shows, in words that say what to do about it.
      const why = () => {
        const id = (t.ids || [])[0] || '';
        return !id ? 'Pick readings in this tile\'s settings' : id.startsWith('bat:') ? 'No battery found. Connect a wireless device'
          : /fps/.test(id) ? 'No game running' : /^(icue|temp|nv):/.test(id) ? 'Waiting for the sensor' : 'No reading';
      };
      const list = h('div.readings.' + (!t.style || t.style === 'number' ? 'plain' : t.style));
      // Room to spare: graphs also show the low, average and high of the last minute.
      const stats = t.style === 'graph' && spot.h >= 4 && spot.w >= 4 && !t.simple;
      node.classList.add('sensor');
      node.append(...(t.label ? [h('span.label', null, t.label)] : []), list);
      let key = '', rows = [];
      return () => {
        const found = chosen(t), next = found.map((m) => m.id).join('|');
        if (next !== key || !rows.length) {
          key = next;
          rows = found.map(() => {
            const r = { name: h('span.sub'), value: h('b'), unit: h('small') };
            r.node = h('div.reading', null, r.name, h('span.value', null, r.value, r.unit));
            if (t.style === 'graph') {
              r.node.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 100 40" preserveAspectRatio="none"><polyline/></svg>');
              r.line = r.node.querySelector('polyline');
              if (stats) { r.stats = h('div.graphStats.sub'); r.node.append(r.stats); }
            }
            return r;
          });
          // Nothing to show: the words sit in the middle of the tile whatever its style (pass-a.css).
          list.replaceChildren(...(rows.length ? rows.map((r) => r.node) : [h('span.sub.noReading', null, why())]));
          list.classList.toggle('single', rows.length === 1);
          if (VIEWS.some(([v]) => v === t.style)) fitView(list, t.style, rows.length, spot, !!t.label);
          else if (t.style !== 'bar') fitFlow(list, t.style || 'number', rows.length, spot, !!t.label);
        }
        found.forEach((m, i) => {
          const [value, unit] = reading(m, t), r = rows[i];
          const full = (t.names && t.names[m.id]) || m.name.replace(': used', ':');
          const short = spot.w <= 2 && !(t.names && t.names[m.id]) && SHORT_NAMES[m.id];
          setText(r.name, short || full);
          r.name.classList.toggle('glyph', !!short && short.length === 1); // an arrow, drawn bigger (pass-a.css)
          if (r.name.title !== full) r.name.title = full;
          setText(r.value, value);
          setText(r.unit, unit);
          r.node.style.setProperty('--level', clamp(m.value / (m.max || Math.max(1, ...(S.history[m.id] || [1]))), 0, 1));
          const sev = readingSeverity(m);
          if ((r.node.dataset.sev || '') !== sev) { if (sev) r.node.dataset.sev = sev; else delete r.node.dataset.sev; }
          if (r.line) r.line.setAttribute('points', graph(pastOf(m.id), m.max));
          if (r.stats) {
            const past = pastOf(m.id), f = (v) => reading({ ...m, value: v }, t)[0];
            setText(r.stats, past.length > 1 ? 'Low ' + f(Math.min(...past)) + '   Average ' + f(past.reduce((a, b) => a + b, 0) / past.length) + '   High ' + f(Math.max(...past)) : '');
          }
        });
      };
    }
  },

  button: {
    fields: [...LOOK, ['steps', 'When tapped', 'steps'], ['toggles', 'Switches between on and off', 'check'],
      ['stepsOff', 'When switched off', 'steps', null, (t) => t.toggles], ['labelOn', 'Name when on', 'text', null, (t) => t.toggles], ['iconOn', 'Icon when on', 'icon', null, (t) => t.toggles],
      ['follow', 'Light up with', 'select', () => [['', 'Nothing'], ...Object.entries(TOGGLES).map(([id, x]) => [id, x[0]])]],
      ['stepsHold', 'When held down', 'steps'], ['ask', 'Ask before running', 'check'],
      ['answer', 'Show what a script or web request answers', 'check', null, (t) => [t.steps, t.stepsOff, t.stepsHold].some((x) => (x || []).some((s) => s.kind === 'powershell' || s.kind === 'http'))],
      ['offAfter', 'Switch back by itself after (minutes): lights, sound, voice and scenes only', 'number', null, (t) => t.toggles && !t.follow]],
    build(t, node, spot) {
      const key = 'button:' + t.id, said = t.answer && spot.w >= 3 && spot.h >= 2 && h('span.sub.answer');
      const f = face(t, 'bolt', 'Button');
      node.classList.add('pressTile');
      if (t.toggles) node.classList.add('switch');
      const real = t.follow && TOGGLES[t.follow];
      if (real) node.classList.add('switch');
      // Following a real switch: the button shows what is so, whoever changed it, not just what it last did.
      const isOn = () => (real ? real[3](S.data) === true : t.toggles && localStorage.getItem(key) === '1');
      const draw = () => {
        node.classList.toggle('on', !!isOn());
        setIcon(f.mark, (isOn() && t.iconOn) || t.icon || 'bolt');
        setText(f.text, (isOn() && t.labelOn) || t.label || 'Button');
      };
      let askedAt = 0, asked = '', heldAt = 0, holding = 0, markTimer = 0;
      // which: tap, off or hold. A yes counts only for the one that was asked about.
      const run = async (steps, which) => {
        if (t.ask && (asked !== which || Date.now() - askedAt > 4000)) { askedAt = Date.now(); asked = which; return toast((which === 'hold' ? 'Hold it again to run what holding ' + (t.label || 'this button') + ' does.' : 'Tap again to run ' + (t.label || 'this button') + '.')); }
        askedAt = 0;
        node.classList.add('busy');
        const ok = await runSteps(steps, t.answer ? { answer: true } : undefined);
        node.classList.remove('busy');
        if (t.answer && ok !== undefined) { const words = typeof ok === 'string' && ok ? ok : 'Done, with no answer'; if (said) setText(said, words); else toast(words); }
        // A short tick or cross, so a button with nothing to see still says how it went.
        clearTimeout(markTimer);
        node.dataset.ran = ok === undefined ? 'bad' : 'ok';
        markTimer = setTimeout(() => { delete node.dataset.ran; }, 1500);
        return ok;
      };
      const button = h('button.press', {
        onclick: async () => {
          if (Date.now() - heldAt < 900) return; // the release of a long press
          const steps = (isOn() && t.toggles ? t.stepsOff : t.steps) || [];
          if (!steps.length && !t.toggles) return toast('Choose what this button does in its settings.');
          const was = isOn();
          if (await run(steps, isOn() && t.toggles ? 'off' : 'tap') !== undefined && t.toggles && !real) { localStorage.setItem(key, was ? '0' : '1'); buttonBack(t, !was); draw(); }
        }
      }, said ? [f.mark, h('span.words', null, f.text, said)] : f.all);
      // A long press set under Customise wins over this one.
      if ((t.stepsHold || []).length && !(t.act && t.act.hold)) {
        const stop = () => { clearTimeout(holding); holding = 0; };
        const hold = () => { stop(); if (S.editing || Date.now() - heldAt < 900) return; heldAt = Date.now(); run(t.stepsHold, 'hold'); };
        let from = null;
        button.addEventListener('pointerdown', (e) => { if (S.editing || e.button > 0) return; from = [e.clientX, e.clientY]; holding = setTimeout(hold, 600); });
        button.addEventListener('pointermove', (e) => { if (holding && Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 10) stop(); });
        button.addEventListener('pointerup', stop);
        button.addEventListener('pointercancel', stop);
        button.addEventListener('contextmenu', (e) => { if (S.editing || byMouse()) return; e.preventDefault(); hold(); });
      }
      node.append(button);
      draw();
      return real ? draw : undefined;
    }
  },

  folder: {
    fields: LOOK,
    build(t, node) {
      const count = panel().tiles.filter((x) => x.parent === t.id).length;
      node.append(h('button.press', { onclick: () => { S.folder = t.id; layout(); } }, face(t, 'folder', 'Folder').all, h('span.sub', null, count + (count === 1 ? ' tile' : ' tiles'))));
    }
  },

  clock: {
    fields: [['style', 'Show as', 'select', () => [['digital', 'Digits'], ['analog', 'Clock face']]], ['hour12', '12-hour clock', 'check', null, (t) => t.style !== 'analog'], ['noDate', 'Hide the date', 'check'],
      ['zone', 'Second place', 'select', () => [['', 'None'], ...zoneNames().map((z) => [z, z.replace(/_/g, ' ').replace('/', ': ')])]],
      ['week', 'Week number', 'check'], ['month', 'Month calendar (needs a tile 6 wide and 4 high)', 'check']],
    build(t, node, spot) {
      if (t.month && spot.w >= 6 && spot.h >= 4) return clockMonth(t, node, spot);
      return clockExtras(t, node, spot, this.face(t, node, spot));
    },
    face(t, node, spot) {
      if (t.style === 'analog') return analogClock(t, node, spot);
      const time = h('b'), date = h('span.sub'), secs = spot.w >= 6 && spot.h >= 4 && !t.simple && h('span.secs');
      if (t.noDate) date.hidden = true;
      // clockTile: the digits are sized for this tile alone (pass-a.css), not for the weather and countdown that share .clock.
      node.classList.add('clock', 'clockTile', ...(t.hour12 ? ['h12'] : []));
      node.append(secs ? h('div.clockTime', null, time, secs) : time, date);
      // A narrow clock has no room for "Wednesday 16 December": a shorter date stays whole ("Wed 16 Dec" on a 2x2).
      const dateStyle = { weekday: spot.w < 3 ? 'short' : 'long', day: 'numeric', month: spot.w < 4 ? 'short' : 'long' };
      // A square-ish clock (4x4) is held back by its width, not its height: the date takes two big lines, weekday
      // over day and month, so the tile is filled rather than half empty (pass-a.css .twoLine).
      const twoLine = !secs && spot.h >= 4 && spot.w >= 3 && spot.w < spot.h * 1.6;
      if (twoLine) node.classList.add('twoLine');
      return () => {
        const now = new Date();
        setText(time, now.toLocaleTimeString([], { hour: t.hour12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: !!t.hour12 }));
        if (secs) setText(secs, String(now.getSeconds()).padStart(2, '0'));
        setText(date, twoLine ? now.toLocaleDateString([], { weekday: 'long' }) + '\n' + now.toLocaleDateString([], { day: 'numeric', month: 'long' })
          : now.toLocaleDateString([], dateStyle));
      };
    }
  },

  weather: {
    fields: [['city', 'Town or city', 'text'], ['fahrenheit', 'Fahrenheit', 'check'], ['plainSky', 'No sky effects (sun, clouds, rain, lightning)', 'check'], ['mph', 'Wind in miles per hour', 'check']],
    build(t, node, spot) {
      const now = h('b'), text = h('span.sub'), range = h('span.sub'), mark = h('span.skyNow');
      // Room to spare: the next days, and on a tall tile the next hours too.
      const days = spot.w >= 6 && spot.h >= 4 && !t.simple && h('div.forecast');
      const hours = days && spot.h >= 6 && h('div.forecast.hours');
      // The sky right now, drawn behind everything: a few layers the CSS animates for each kind of weather.
      const fx = !t.plainSky && h('div.skyFx', { 'aria-hidden': 'true' }, h('i.skyGlow'), h('i.skyCloud.a'), h('i.skyCloud.b'), h('i.skyCloud.c'), h('i.skyFall'), h('i.skyFall.near'), h('i.skyFlash'));
      const airy = days && (!hours || spot.h >= 7), strip = airy && h('div.weatherFacts'); // hours and days already fill a tile 6 high
      let key = '';
      node.addEventListener('click', (e) => { if (!S.editing && t.city && !e.target.closest('button')) weatherSheet(t); });
      node.classList.add('clock', 'weather');
      if (!t.city && typeof tileWait === 'function') tileWait(t, node, 'No town chosen yet', 'weather'); // connections.js
      node.append(...(fx ? [fx] : []), h('div.weatherNow', null, days ? mark : null, h('div.weatherText', null, now, text, range)), ...(strip ? [strip] : []), ...(hours ? [hours] : []), ...(days ? [days] : []));
      return () => {
        const w = weather(t.city, t.fahrenheit);
        if (fx) {
          if (node.dataset.sky !== (w.mood || '')) node.dataset.sky = w.mood || '';
          node.classList.toggle('night', !!w.night);
        }
        setText(now, w.now);
        setText(text, w.text);
        setText(range, w.stale ? 'From ' + w.at + ', no connection' : w.range);
        setText(mark, w.icon || '');
        if (strip) { const facts = w.days ? weatherFacts(w, t) : []; setText(strip, facts.slice(0, spot.w >= 8 ? 4 : 2).join('   ')); }
        const next = JSON.stringify([w.days, w.hours]);
        if (!days || next === key) return;
        key = next;
        days.replaceChildren(...(w.days || []).map((d) => h('div', null, h('span.sub', null, d.day), h('span.sky', null, d.icon), h('b', null, d.hi), h('span.sub', null, d.lo), airy && spot.h >= 5 && d.rain >= 20 ? h('span.wet', null, d.rain + '%') : null)));
        if (hours) hours.replaceChildren(...(w.hours || []).slice(0, clamp(Math.floor(spot.w * 0.7), 4, 12)).map((x) => h('div', null, h('span.sub', null, x.time), h('span.sky', null, x.icon), h('b', null, x.temp), airy && x.rain >= 20 ? h('span.wet', null, x.rain + '%') : null)));
      };
    }
  },

  timer: {
    fields: [['label', 'Name', 'text']],
    build(t, node, spot) {
      const key = 'timer:' + t.id;
      const read = () => JSON.parse(localStorage.getItem(key) || '{"left":300}');
      const write = (v) => { localStorage.setItem(key, JSON.stringify(v)); draw(); };
      const left = (v) => (v.end ? Math.max(0, (v.end - Date.now()) / 1000) : v.left);
      const time = h('b', { role: 'button', title: 'Set a time', onclick: () => timerSheet(t, write) }), extra = spot.w >= 4 && spot.h >= 4 && !t.simple;
      const ring = extra && h('i.timerBar'), ends = extra && h('span.sub.timerEnds'), name = t.label && spot.h >= 3 && h('span.sub', null, t.label);
      const go = press('play', 'Start or pause', () => { const v = read(); if (!v.end && !(left(v) > 0)) return toast('Add some time first.'); write(v.end ? { left: left(v), length: v.length } : { end: Date.now() + left(v) * 1000, length: v.length > left(v) ? v.length : left(v) }); });
      const add = (s) => { const v = read(); write(v.end && left(v) > 0 ? { end: v.end + s * 1000, length: (v.length || 0) + s } : { left: (v.end ? 0 : v.left) + s, length: !v.end && v.length ? v.length + s : undefined }); };
      const draw = () => {
        const v = read(), rest = left(v);
        setText(time, clock(Math.ceil(rest)));
        node.classList.toggle('done', !!v.end && rest === 0);
        if (extra) {
          ring.style.setProperty('--level', v.length ? clamp(rest / v.length, 0, 1).toFixed(3) : 0);
          setText(ends, v.end && rest > 0 ? 'Ends at ' + new Date(v.end).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : rest > 0 ? (v.length > rest ? 'Paused' : 'Tap the time to change it') : 'Tap the time to set it');
        }
        setIcon(go.firstChild, v.end && rest > 0 ? 'pause' : 'play');
      };
      node.classList.add('timer', 'timerTile');
      // A long, low timer: the time on the left and its buttons together on the right, not spread across the tile.
      if (spot.w >= spot.h * 3) node.classList.add('beside');
      // A narrow timer keeps start and reset; +1 and +5 need more room.
      const roomy = spot.w >= 3;
      node.append(...(name ? [name] : []), time, ...(extra ? [ring, ends] : []), h('div.controls', null, roomy && h('button.round', { onclick: () => add(60) }, '+1'), roomy && h('button.round', { onclick: () => add(300) }, '+5'), go, press('close', 'Reset', () => write({ left: 0 }))));
      // Room to spare: one tap starts a common length.
      if (spot.w >= 6 && spot.h >= 4 && !t.simple) node.append(h('div.presets', null, [1, 3, 5, 10, 15, 30, 60].map((m) => h('button', { onclick: () => write({ end: Date.now() + m * 60000, length: m * 60 }) }, m < 60 ? m + ' min' : '1 hour'))));
      return draw;
    }
  },

  top: {
    fields: [['by', 'Busiest by', 'select', () => [...TOP_BY.map(([id, name]) => [id, name]), ['auto', 'Whichever is under strain']]], ['style', 'Show as', 'select', () => [['bar', 'Bars'], ['ring', 'Rings'], ...VIEWS]], ['count', 'How many apps', 'select', () => [['', 'As many as fit'], ...[1, 2, 3, 4, 5, 6, 8].map((n) => [String(n), String(n)])]], ['label', 'Title', 'text']],
    build(t, node, spot) {
      const style = t.style || 'bar', two = style === 'bar' && spot.w >= 8 && spot.h >= 3;
      const list = h('div.readings.' + style + (two ? '.twoCols' : ''));
      // How many fit: rows of bars, cards in a grid, columns or rings side by side.
      const W = spot.w * CELL - 36, H = spot.h * CELL - 60;
      const fit = { bar: (spot.h * 2 - 2) * (two ? 2 : 1), list: spot.h * 3 - 2, cards: Math.floor(W / 125) * Math.max(1, Math.floor(H / 75)),
        columns: Math.floor(W / 64), ring: Math.floor(W / Math.max(80, H)) }[style];
      const count = Number(t.count) || clamp(fit, 1, 8);
      node.classList.add('sensor', 'topApps');
      // A tall list of bars: rows sit together under the title, in bigger text, rather than spread far apart.
      if (style === 'bar' && !two && spot.h >= 6) node.classList.add('tallList');
      // On a tile with room, one button moves between processor, memory and disk without opening the settings.
      let by = t.by === 'auto' ? '' : t.by || '', auto = t.by === 'auto';
      // Memory once it is nearly full, else the processor; a tap on the button takes over.
      const strain = (d) => { const m = ((d.system && d.system.metrics) || []).find((x) => x.id === 'ram'); if (m) by = m.value >= (by === 'memory' ? 80 : 88) ? 'memory' : ''; };
      const roomy = spot.w >= 4 && spot.h >= 4 && !t.simple, now = () => TOP_BY.find((x) => x[0] === by) || TOP_BY[0];
      const change = roomy && h('button.tileChip', { onclick: () => { auto = false; by = TOP_BY[(TOP_BY.indexOf(now()) + 1) % TOP_BY.length][0]; update(); } }, h('span'));
      const title = h('span.label', null, t.label || 'Busiest apps'), empty = h('span.sub.noReading', null, 'Measuring...');
      let shown = [], toldAt = 0, told = '', since = 0;
      // The PC looks at its processes only while this tile is on screen and says so. (Visibility is looked at last: it makes the browser work out every style.)
      const tell = () => { if ((told !== by || Date.now() - toldAt > 10000) && S.online && !document.hidden && node.isConnected && node.checkVisibility()) { told = by; toldAt = Date.now(); api('do', { service: 'system', action: 'watchTop', args: { by } }).catch(() => {}); } };
      node.append(change ? h('div.topHead', null, title, change) : title, list, empty);
      return (d) => {
        if (auto) strain(d);
        tell();
        const [, words, key, field] = now(), apps = shown = ((d.system && d.system[key]) || []).slice(0, count);
        if (change) setText(change.firstChild, words);
        if (empty.hidden !== apps.length > 0) empty.hidden = apps.length > 0;
        if (apps.length) since = 0; else since = since || Date.now();
        if (!apps.length) setText(empty, (d.system && d.system.error) || Date.now() - since > 15000 ? 'This PC could not be read just now' : 'Measuring...');
        const most = Math.max(1, ...apps.map((a) => a[field] || 0));
        list.classList.toggle('single', apps.length === 1);
        if (VIEWS.some(([v]) => v === style)) fitView(list, style, apps.length, spot, true);
        // Rows are kept and only their text and level change, so the list never blinks as it updates.
        while (list.children.length > apps.length) list.lastChild.remove();
        while (list.children.length < apps.length) {
          const at = list.children.length, pic = roomy && (style === 'bar' || style === 'list') && h('img.topPic', { alt: '', hidden: true });
          const row = h('div.reading', { role: 'button', onclick: () => { if (!S.editing && shown[at] && shown[at].title) topAppSheet(shown[at]); } }, h('span.sub', null, pic || null, h('span')), h('span.value', null, h('b'), h('small', null, '%')));
          row.pic = pic;
          list.append(row);
        }
        apps.forEach((a, i) => {
          const row = list.children[i];
          const v = a[field] || 0, [amount, unit] = field === 'mb' ? topAmount(v).split(' ') : [String(v), field === 'disk' ? 'MB/s' : '%'];
          setText(row.firstChild.lastChild, a.title || topAppName(a.name));
          if (row.pic) topIcon(a.name, row.pic);
          setText(row.lastChild.firstChild, amount);
          setText(row.lastChild.lastChild, unit);
          const level = String(clamp(v / (field === 'value' ? 100 : most), 0, 1));
          if (row.style.getPropertyValue('--level') !== level) row.style.setProperty('--level', level);
        });
      };
    }
  },

  speed: {
    fields: [],
    build: speedTile
  }
};

// Any length, or an alarm at a time today or tomorrow, on a keypad: tiles have no keyboard on a touch screen.
function timerSheet(t, write) {
  const pop = popup(t.label || 'Timer'), out = h('b.timerTyped'), note = h('p.sub');
  let typed = '', alarm = false;
  const two = (s) => s.padStart(2, '0');
  const value = () => {
    const s = typed.padStart(alarm ? 4 : 6, '0');
    if (!alarm) return Number(s.slice(0, 2)) * 3600 + Number(s.slice(2, 4)) * 60 + Number(s.slice(4));
    const hh = Number(s.slice(0, 2)), mm = Number(s.slice(2));
    if (typed.length < 3 || hh > 23 || mm > 59) return 0;
    const at = new Date(); at.setHours(hh, mm, 0, 0);
    if (at <= new Date()) at.setDate(at.getDate() + 1);
    return (at - Date.now()) / 1000;
  };
  const start = (s) => { write({ end: Date.now() + s * 1000, length: s }); pop.close(); };
  const go = h('button.pill', { onclick: () => { const s = value(); if (s > 0) start(s); } }, 'Start');
  const kind = [['Timer', false], ['Ring at a time', true]].map(([name, v]) => h('button.chip', { onclick: () => { alarm = v; typed = ''; draw(); } }, name));
  const draw = () => {
    const s = typed.padStart(alarm ? 4 : 6, '0'), ok = value() > 0;
    setText(out, alarm ? s.slice(0, 2) + ':' + s.slice(2) : s.slice(0, 2) + ':' + s.slice(2, 4) + ':' + s.slice(4));
    kind.forEach((b, i) => b.classList.toggle('on', !!i === alarm));
    go.disabled = !ok;
    setText(note, !typed ? (alarm ? 'Type the time on a 24-hour clock, such as 0730' : 'Type hours, minutes and seconds: 130 is 1 minute 30') : ok ? 'Rings at ' + new Date(Date.now() + value() * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'That is not a time');
  };
  const type = (d) => { const n = (typed + d).replace(/^0+(?=\d)/, alarm ? '$&' : ''); if (n.length <= (alarm ? 4 : 6)) typed = n; draw(); };
  pop.body.classList.add('timerSet');
  pop.body.append(h('div.timerPad', null, [...'123456789'].map((d) => h('button', { onclick: () => type(d) }, d)), h('button', { onclick: () => { typed = ''; draw(); } }, 'Clear'), h('button', { onclick: () => type('0') }, '0'), h('button', { onclick: () => { typed = typed.slice(0, -1); draw(); } }, icon('back'))), h('div.timerSide', null, h('div.chips', null, kind), out, note, go,
    h('div.chips', null, timerOwnChips(t, (v) => { write(v); pop.close(); }), [1, 3, 5, 10, 15, 20, 30, 45, 60].map((m) => h('button.chip', { onclick: () => start(m * 60) }, m < 60 ? m + ' min' : '1 hour')))));
  draw();
}

// One app from Busiest apps: what it uses, and closing it.
function topAppSheet(a) {
  const close = (force) => async () => {
    const r = await act('system', 'closeApp', { name: a.name, force });
    if (r === 'closed') toast(a.title + ' is closed.');
    else if (r === 'open') openSheet(a.title, async () => [{ heading: 'It is still open', note: 'It may be asking you to save something. Look at your PC first' },
      { title: 'End it anyway', sub: 'Unsaved work in it is lost. Tap twice', icon: 'close', confirm: true, tap: close(true) }]);
  };
  openSheet(a.title, async () => [
    { heading: 'Using now', note: a.value + '% processor, ' + topAmount(a.mb) + ' memory' + (a.disk == null ? '' : ', ' + a.disk + ' MB/s disk') },
    ...(a.closes ? [{ title: 'Close ' + a.title, sub: 'Asks it to close, so it can offer to save. Tap twice', icon: 'close', confirm: true, tap: close(false) }]
      : [{ title: 'This one stays open', sub: 'Windows, a game or this app needs it', icon: 'lock', stay: true }]),
    { title: 'Open Task Manager', icon: 'chip', tap: pick('system', 'taskManager') }
  ]);
}
const topAmount = (mb) => (mb >= 1000 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB');
const topIcons = new Map(); // process name -> picture, asked for once each
function topIcon(name, img) {
  if (img.dataset.app === name) return;
  img.dataset.app = name;
  img.hidden = true;
  if (!topIcons.has(name)) topIcons.set(name, api('do', { service: 'system', action: 'appIcon', args: { name } }).then((r) => r.result || '', () => ''));
  topIcons.get(name).then((src) => { if (img.dataset.app === name && src) { img.src = src; img.hidden = false; } });
}

// Simple tiles whose text and buttons grow with the tile.
for (const k of ['fader', 'toggle', 'menu', 'button', 'folder', 'sensor', 'clock', 'weather', 'timer', 'top']) TYPES[k].grow = true;
// Tiles that add more on a big tile (a forecast, a queue, quick buttons); the editor offers to keep them plain.
for (const k of ['sensor', 'clock', 'weather', 'timer', 'media', 'menu']) TYPES[k].extras = true;

// What each tile type may put in a layout pack (companion\Packs.cs), on top of its size, place, name, icon and colours.
// An allow-list: a setting not named here never leaves this PC. Left out on purpose: anything naming a device or
// account (printer serials, camera ids, Discord pins, monitor ids), your town, notes and checklist items, your teams.
// Commands (steps) are separate: they go in only when the person exporting ticks Include custom commands.
// A type missing here shares nothing but its place; a type can also set share: [...] itself.
const TILE_SHARE = {
  fader: ['source', 'nudge', 'meter'], toggle: ['what'], menu: ['what'], media: ['from', 'noVolume'], mixer: ['master', 'tools', 'sounds'], winmixer: ['noMic', 'noMeters', 'tools', 'sounds'], sonar: ['channels', 'presets'],
  sensor: ['ids', 'names', 'style', 'diskUnit', 'span'], button: ['toggles', 'follow', 'ask'], folder: [], clock: ['style', 'hour12', 'noDate', 'week', 'month'], weather: ['fahrenheit', 'plainSky', 'mph'],
  timer: [], top: ['style', 'count', 'by'], speed: [],
  bambu: ['camera'], bambuCam: [], buds: [], webcam: [], moments: ['noClips'], nvidia: ['noClips'], capbutton: ['what'], clips: ['from'],
  centerpiece: ['style'], fmmouse: ['style'], clip: [], discord: ['look', 'layout', 'style', 'noCards', 'confirmLeave'],
  stopwatch: [], note: ['size'], checklist: ['daily'], countdown: ['when'], worldclock: ['zones', 'hour12'],
  food: [], games: ['layout', 'source', 'noHeader'], cameras: [], lights: [], stickies: [], parcels: ['style', 'bigOnly'],
  sports: ['sports', 'leagues', 'tours', 'alerts', 'sound'], vpn: ['vpn', 'country', 'favs'],
  controllers: ['warnAt', 'noPopups'], whatsapp: ['hidePreview', 'noPopups', 'noCallPopups'], puffco: ['fahrenheit', 'noExtras', 'noReady', 'noEnding', 'noLowBattery', 'noCharged', 'noClean'], puffcoDabs: ['days', 'noClean'],
  // IT tiles: monitored hosts, status page addresses and the products searched for never travel (it.js).
  itstatus: ['services', 'quiet'], itmon: ['quiet'], itthreats: ['sources', 'alerts'], itmetrics: [], ittools: [], itlinks: []
};

const zoneNames = () => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return ['Europe/London', 'Europe/Paris', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney']; } };
// ISO week: the one holding this week's Thursday.
function weekNumber(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  return Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}
function clockLine(t) {
  const now = new Date(), parts = t.week ? ['Week ' + weekNumber(now)] : [];
  if (t.zone) try { parts.push(t.zone.split('/').pop().replace(/_/g, ' ') + ' ' + now.toLocaleTimeString([], { timeZone: t.zone, hour: t.hour12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: !!t.hour12 })); } catch (e) { /* a zone this screen does not know */ }
  return parts.join('   ');
}
function clockExtras(t, node, spot, tick) {
  if (!t.week && !t.zone) return tick;
  const line = h('span.sub.clockLine');
  node.append(line);
  node.classList.add('hasLine');
  return (d) => { tick(d); setText(line, clockLine(t)); };
}
// The time on the left and this month on the right, with today marked. Drawn again only when the day changes.
function clockMonth(t, node, spot) {
  const side = h('div.clockSide'), grid = h('div.clockMonth');
  node.classList.add('clock', 'withMonth');
  const tick = clockExtras(t, side, spot, TYPES.clock.face({ ...t, noDate: false }, side, { w: Math.floor(spot.w / 2), h: spot.h }));
  node.append(side, grid);
  let day = '';
  return (d) => {
    tick(d);
    const now = new Date(), key = now.toDateString();
    if (key === day) return;
    day = key;
    const first = new Date(now.getFullYear(), now.getMonth(), 1), lead = (first.getDay() + 6) % 7, count = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    grid.replaceChildren(h('b.clockMonthName', null, now.toLocaleDateString([], { month: 'long', year: 'numeric' })),
      ...Array.from({ length: 7 }, (_, i) => h('span.sub', null, new Date(2024, 0, i + 1).toLocaleDateString([], { weekday: 'narrow' }))), // 1 January 2024 was a Monday
      ...Array.from({ length: lead }, () => h('i')),
      ...Array.from({ length: count }, (_, i) => h('span.day' + (i + 1 === now.getDate() ? '.today' : ''), null, String(i + 1))));
  };
}

// A clock face; the second hand is left off when the tile is kept simple.
function analogClock(t, node, spot) {
  const date = h('span.sub');
  const ticks = Array.from({ length: 12 }, (_, i) => '<line x1="50" y1="' + (i % 3 ? 7 : 5) + '" x2="50" y2="' + (i % 3 ? 10 : 13) + '" transform="rotate(' + i * 30 + ' 50 50)"/>').join('');
  const face = h('div.face12');
  face.innerHTML = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="47"/>' + ticks +
    '<line class="hour" x1="50" y1="54" x2="50" y2="28"/><line class="min" x1="50" y1="56" x2="50" y2="14"/>' +
    (t.simple ? '' : '<line class="sec" x1="50" y1="60" x2="50" y2="10"/>') + '<circle class="hub" cx="50" cy="50" r="2.5"/></svg>';
  const hand = (c) => face.querySelector('.' + c);
  node.classList.add('clock', 'analog', spot.w / spot.h < 1.6 ? 'stacked' : 'beside');
  node.append(face);
  if (!t.noDate) node.append(date);
  return () => {
    const now = new Date(), s = now.getSeconds(), m = now.getMinutes() + s / 60, hr = (now.getHours() % 12) + m / 60;
    hand('hour').setAttribute('transform', 'rotate(' + hr * 30 + ' 50 50)');
    hand('min').setAttribute('transform', 'rotate(' + m * 6 + ' 50 50)');
    if (hand('sec')) hand('sec').setAttribute('transform', 'rotate(' + s * 6 + ' 50 50)');
    setText(date, now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }));
  };
}

/* ---------- Speed test: Cloudflare does the measuring, this draws it ---------- */

function speedTile(t, node, spot) {
  node.classList.add('speedTile');
  const canvas = h('canvas'), ctx = canvas.getContext('2d');
  const row = (name, unit) => {
    const v = h('b', null, '-');
    return { v, row: h('div.speedRow', null, h('span.sub', null, name), h('span.speedValue', null, v, h('small', null, unit))) };
  };
  const rows = { down: row('Download', 'Mbps'), up: row('Upload', 'Mbps'), latency: row('Ping', 'ms'), jitter: row('Jitter', 'ms') };
  const note = h('span.sub.speedNote');
  const stats = h('div.speedStats', null, Object.values(rows).map((r) => r.row), note);
  let s = {}, wasRunning = false;
  node.append(h('button.speedPress', { title: 'Speed test', onclick: () => act('speed', s.state === 'running' ? 'stop' : 'start') }, canvas, stats));

  // Room to spare: who provides the connection, and the tests before this one.
  const past = spot && spot.h >= 6 && spot.w >= 4 && !t.simple && h('div.speedPast');
  if (past) { node.classList.add('withPast'); node.append(past); }
  let pastKey = '';
  const drawPast = (list, isp) => {
    const k = JSON.stringify([list[0], list.length, isp]);
    if (k === pastKey) return;
    pastKey = k;
    const top = Math.max(1, ...list.map((x) => x.down));
    past.replaceChildren(h('span.sub', null, list.length ? 'Earlier tests' + (isp || list[0].isp ? ' on ' + (isp || list[0].isp) : '') : 'Your tests are kept here'),
      ...list.slice(0, Math.max(2, Math.floor((spot.h - 4) * 1.6))).map((x) => {
        const row = h('div.speedOld', null, h('span.sub', null, new Date(x.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })), h('b', null, num(x.down)), h('b.up', null, num(x.up)), h('span.sub', null, num(x.latency) + ' ms'));
        row.style.setProperty('--level', (x.down / top).toFixed(3));
        return row;
      }));
  };

  const UP = '#e879f9', MAX = 2500, TICKS = [0, 10, 50, 100, 250, 500, 1000, 2500];
  const frac = (v) => clamp(Math.log10(1 + Math.max(0, v)) / Math.log10(1 + MAX), 0, 1);
  const num = (v) => (v == null ? '-' : v >= 100 ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(1));
  const trace = [];
  let shown = 0, bar = 0, spin = 0, raf = 0, prev = 0, traceAt = 0, drawnKey = null;

  function paint(running, phase) {
    const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W || !H) return;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const css = getComputedStyle(node);
    const accent = css.getPropertyValue('--accent').trim() || '#4cc2ff', ink = css.getPropertyValue('--text').trim() || '#fff';
    const font = css.getPropertyValue('--numbers').trim() || 'sans-serif';
    const wide = W / H >= 1.5;
    stats.hidden = !wide;
    const size = wide ? Math.min(H, W * 0.45) : Math.min(W, H);
    const cx = wide ? size / 2 + 4 : W / 2, cy = H / 2 + size * 0.05, r = size * 0.4, lw = Math.max(5, r * 0.13);
    const tint = (p) => (p === 'up' ? UP : accent);

    // The run so far, as a soft wave along the bottom.
    if (trace.length > 1) {
      const band = H * 0.4, step = W / 239, y = (v) => H - 2 - frac(v) * band;
      for (let i = 1; i < trace.length; i++) {
        const x1 = W - (trace.length - i) * step, x2 = x1 + step, a = trace[i - 1], b = trace[i];
        ctx.fillStyle = tint(b.p);
        ctx.globalAlpha = 0.16;
        ctx.beginPath(); ctx.moveTo(x1, H); ctx.lineTo(x1, y(a.v)); ctx.lineTo(x2, y(b.v)); ctx.lineTo(x2, H); ctx.fill();
        ctx.strokeStyle = tint(b.p); ctx.globalAlpha = 0.55; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x1, y(a.v)); ctx.lineTo(x2, y(b.v)); ctx.stroke();
      }
    }

    const a0 = Math.PI * 0.75, sweep = Math.PI * 1.5, f = frac(shown), a = a0 + sweep * f, color = tint(phase);
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.13; ctx.strokeStyle = ink; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.arc(cx, cy, r, a0, a0 + sweep); ctx.stroke();

    // Scale marks; numbers only when there is room for them (a 2x2 dial is too small: they crowd the GO).
    ctx.lineWidth = 2;
    ctx.font = Math.round(r * 0.12) + 'px ' + font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const v of TICKS) {
      const t = a0 + sweep * frac(v), c = Math.cos(t), sn = Math.sin(t);
      ctx.globalAlpha = 0.35; ctx.strokeStyle = ink;
      ctx.beginPath(); ctx.moveTo(cx + c * (r + lw * 0.95), cy + sn * (r + lw * 0.95)); ctx.lineTo(cx + c * (r + lw * 1.45), cy + sn * (r + lw * 1.45)); ctx.stroke();
      if (r > 80) { ctx.globalAlpha = 0.5; ctx.fillStyle = ink; ctx.fillText(v >= 1000 ? v / 1000 + 'G' : v, cx + c * (r - lw * 1.7), cy + sn * (r - lw * 1.7)); }
    }

    // The reading itself, glowing while it moves.
    if (f > 0.003) {
      ctx.globalAlpha = 1; ctx.strokeStyle = color; ctx.lineWidth = lw;
      ctx.shadowColor = color; ctx.shadowBlur = running ? lw * 1.8 : lw * 0.7;
      ctx.beginPath(); ctx.arc(cx, cy, r, a0, a); ctx.stroke();
      ctx.shadowBlur = 0;
    }
    // Pings: a comet circling the dial.
    if (running && phase === 'latency') {
      const head = a0 + sweep * ((spin * 0.55) % 1);
      for (let k = 0; k < 14; k++) {
        ctx.globalAlpha = 0.9 * (1 - k / 14); ctx.strokeStyle = accent; ctx.lineWidth = lw * (1 - k / 28);
        ctx.beginPath(); ctx.arc(cx, cy, r, Math.max(a0, head - (k + 1) * 0.045), Math.max(a0, head - k * 0.045)); ctx.stroke();
      }
    }
    // Data flowing: inwards for download, outwards for upload.
    if (running && (phase === 'down' || phase === 'up') && f > 0.03) {
      for (let k = 0; k < 6; k++) {
        let p = (spin * (0.35 + f * 0.9) + k / 6) % 1;
        if (phase === 'down') p = 1 - p;
        const t = a0 + (a - a0) * p;
        ctx.globalAlpha = 0.85 * Math.sin(p * Math.PI); ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(cx + Math.cos(t) * r, cy + Math.sin(t) * r, lw * 0.2, 0, Math.PI * 2); ctx.fill();
      }
    }
    // Tip of the needle.
    if (f > 0.003 || running) {
      const tx = cx + Math.cos(a) * r, ty = cy + Math.sin(a) * r;
      ctx.globalAlpha = 1; ctx.fillStyle = ink; ctx.shadowColor = color; ctx.shadowBlur = lw;
      ctx.beginPath(); ctx.arc(tx, ty, lw * 0.62, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
    }

    // How far through the test, in the gap at the bottom of the dial.
    if (running || (bar > 0.002 && bar < 0.998)) {
      const bw = r * 0.95, bx = cx - bw / 2, by = cy + r * 0.78;
      ctx.lineWidth = Math.max(3, lw * 0.35);
      ctx.globalAlpha = 0.15; ctx.strokeStyle = ink; ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + bw, by); ctx.stroke();
      ctx.globalAlpha = 0.9; ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + Math.max(1, bw * bar), by); ctx.stroke();
    }

    // Big number in the middle.
    let big, caption;
    if (running && phase === 'latency') { big = s.latency != null ? num(s.latency) : '...'; caption = 'ms ping'; }
    else if (running) { big = num(shown); caption = phase === 'up' ? 'Mbps up' : 'Mbps down'; }
    else if (s.state === 'error') { big = 'GO'; caption = 'Failed. Try again'; }
    else if (s.down != null) { big = num(shown); caption = 'Mbps down'; }
    else { big = 'GO'; caption = 'Tap to test'; }
    ctx.globalAlpha = 1; ctx.fillStyle = ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '600 ' + Math.round(r * (big.length > 4 ? 0.4 : 0.5)) + 'px ' + font;
    ctx.fillText(big, cx, cy - r * 0.04);
    // Never smaller than 13 px, so "Tap to test" can be read on a small dial.
    ctx.globalAlpha = 0.65; ctx.font = Math.max(13, Math.round(r * 0.16)) + 'px ' + font;
    ctx.fillText(caption, cx, cy + r * 0.38);
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    raf = 0;
    if (!canvas.isConnected) return;
    const dt = Math.min(100, now - (prev || now));
    prev = now;
    const running = s.state === 'running', phase = running ? s.phase : '';
    const target = running ? (phase === 'down' || phase === 'up' ? s.live || 0 : 0) : (s.down || 0);
    shown += (target - shown) * (1 - Math.exp(-dt / 200));
    bar += ((s.progress || 0) - bar) * (1 - Math.exp(-dt / 300));
    spin += dt / 1000;
    if (running && phase !== 'latency' && now - traceAt > 50) {
      traceAt = now;
      trace.push({ v: shown, p: phase });
      if (trace.length > 240) trace.shift();
    }
    paint(running, phase);
    if (running || Math.abs(target - shown) > 0.05 || Math.abs((s.progress || 0) - bar) > 0.002) raf = requestAnimationFrame(frame);
  }

  const wake = () => { if (!raf) { prev = 0; raf = requestAnimationFrame(frame); } };
  new ResizeObserver(wake).observe(canvas);
  // A theme pack's sheet arrives after the tile is built: the dial reads its colours and font when drawn.
  onRestyle(canvas, wake);

  return (d) => {
    s = d.speed || {};
    const running = s.state === 'running';
    if (running && !wasRunning) { trace.length = 0; shown = 0; bar = 0; }
    wasRunning = running;
    for (const k of Object.keys(rows)) {
      setText(rows[k].v, num(s[k]));
      rows[k].row.classList.toggle('live', running && (s.phase === k || (k === 'latency' && s.phase === 'latency')));
    }
    if (past && !running) drawPast(s.past || [], s.isp);
    note.classList.toggle('says', s.state === 'error');
    const last = (s.past || [])[0];
    const busy = [s.busyDown, s.busyUp].filter((v) => v != null).map((v) => Math.round(v));
    setText(note, running ? (s.phase === 'latency' ? 'Measuring ping' : s.phase === 'up' ? 'Measuring upload' : 'Measuring download') + ' - tap to stop'
      : s.state === 'error' ? s.error || 'The test failed.'
      : s.state === 'stopped' ? 'Stopped - tap to test again'
      : s.state === 'done' ? (busy.length ? 'Ping under load ' + busy.join(' / ') + ' ms - ' : '') + s.at + (s.usedMb ? ' - used ' + s.usedMb + ' MB' : '')
      : last ? 'Last: ' + num(last.down) + ' down, ' + num(last.up) + ' up, ' + new Date(last.at).toLocaleDateString([], { day: 'numeric', month: 'short' })
      : 'Tap to test with Cloudflare');
    // Drawn again only when something on the dial changed (or while it runs): an idle dial was redrawn, with a style
    // read, after every reading the panel got.
    const key = [s.state, s.phase, s.down, s.up, s.live, s.progress, s.latency].join();
    if (running || key !== drawnKey) { drawnKey = key; wake(); }
  };
}

/* ---------- Music videos: muted, kept in time with the sound from YouTube Music ---------- */

function musicVideo(tile, node) {
  const key = 'video:' + tile.id, page = 'http://localhost:47820';
  let wanted = localStorage.getItem(key) === '1', frame = null, current = {}, hideTimer = 0;
  const blocked = new Set();

  const choose = (on) => {
    if (on && !current.video) return toast('This song has no video.');
    if (on && blocked.has(current.video)) return toast('This video can only be watched on YouTube.');
    wanted = on;
    localStorage.setItem(key, on ? '1' : '0');
    if (inWidget) settle(); // YouTube Music plays the other version
    update(current);
    if (on) showControls();
  };
  const song = h('button', { onclick: () => choose(false) }, 'Song'), video = h('button', { onclick: () => choose(true) }, 'Video');
  const full = press('full', 'Bigger', () => { theater(!node.classList.contains('theater')); showControls(); });
  let scrim = null;

  // Bigger: the video floats over the panel at its own 16:9 shape, growing out of the tile and shrinking back into it.
  // Tapping beside it puts it back. animate: false snaps (when the video is switched off).
  function theater(on, animate = true) {
    if (on === node.classList.contains('theater')) return;
    const scale = S.scale || 1, first = node.getBoundingClientRect();
    if (on) {
      const box = node.offsetParent || node.parentElement, W = box.clientWidth, H = box.clientHeight;
      const w = Math.min(W * 0.9, H * 0.9 * 16 / 9), hgt = w * 9 / 16;
      Object.assign(node.style, { left: (W - w) / 2 + 'px', top: (H - hgt) / 2 + 'px', width: w + 'px', height: hgt + 'px' });
      node.classList.add('theater', 'noSwipe');
      scrim = h('div.videoScrim.noSwipe', { onclick: () => theater(false) });
      node.before(scrim);
    } else {
      node.classList.remove('theater', 'noSwipe');
      for (const k of ['left', 'top', 'width', 'height']) node.style[k] = '';
      if (scrim) { const s = scrim; scrim = null; if (animate) { s.classList.add('out'); setTimeout(() => s.remove(), 260); } else s.remove(); }
    }
    setIcon(full.firstChild, on ? 'shrink' : 'full');
    if (!animate) return;
    // From where it was to where it is now, by scaling the box (it lands exactly, so the stretch in between is brief).
    const last = node.getBoundingClientRect();
    if (!last.width || !last.height) return;
    node.animate([
      { transformOrigin: '0 0', transform: 'translate(' + (first.left - last.left) / scale + 'px,' + (first.top - last.top) / scale + 'px) scale(' + first.width / last.width + ',' + first.height / last.height + ')' },
      { transformOrigin: '0 0', transform: 'none' }
    ], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  // Beside Bigger, with its own mark: while the video shows, the cover that leads to the full player is not there.
  const browse = press('playlist', 'Browse music', () => openMusic());
  browse.classList.add('mzVideo');
  const versions = h('div.versions', null, h('div.pair', null, song, video), browse, full);
  const screen = h('div.screen', { onclick: () => (node.classList.contains('show') ? node.classList.remove('show') : showControls()) });

  function showControls() {
    node.classList.add('show');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => node.classList.remove('show'), 5000);
  }
  node.addEventListener('pointerdown', (e) => { if (frame && !e.target.closest('.screen')) showControls(); });

  // On the panel (in iCUE or its own window), Video asks YouTube Music itself to play the song's video version from the
  // same spot, and Song asks for the song back, as its own Song/Video switch does: the sound never leaves YouTube Music,
  // and the screen here only follows it, muted. In the editor it just follows, so nothing changes what is playing.
  const swapped = new Set(); // auto-swaps already asked for this song, so a refusal is not asked again and again
  let swapping = '', again = false, entry = '', gone = 0;
  // After a tap: YouTube Music plays whichever version the tile shows.
  const settle = () => { if (current.other && wanted !== !!current.isVideo) swap(current.other); };
  const swap = (id) => {
    if (!id) return;
    if (swapping) { again = true; return; } // a tap while one is under way: sorted out once it is done
    swapping = id;
    swapped.add(id);
    const to = current.isVideo ? 'song' : 'video';
    // The versions differ in length: say why the timing moved (see YtmService.SwapVersion).
    act('ytm', 'version', { id }).then((mode) => {
      if (mode === 'synced') toast('Synced to the ' + to + ': it is a different length.');
      else if (mode === 'start') toast('The ' + to + ' started from the top: the versions do not line up.');
    }).finally(() => {
      swapping = '';
      pollSoon();
      if (again) { again = false; setTimeout(settle, 1500); } // once the new state is in
    });
  };
  const post = (msg) => { if (frame) frame.contentWindow.postMessage(msg, page); };
  const follow = () => post({ follow: { id: current.video, position: current.position, playing: current.playing, at: current.at } });
  const listen = (e) => {
    if (!node.isConnected) return window.removeEventListener('message', listen);
    if (!frame || e.source !== frame.contentWindow || e.origin !== page) return;
    const d = e.data || {};
    if (d.status === 'blocked') {
      blocked.add(d.video);
      toast('This video can only be watched on YouTube.');
      update(current);
    }
  };
  window.addEventListener('message', listen);
  // Swiping to another page (or opening a folder) drops the tile: stop listening once it is gone for good.
  const madeAt = Date.now();
  let wasShown = false;
  const watchGone = setInterval(() => {
    if (node.isConnected) { wasShown = true; return; }
    if (!wasShown && Date.now() - madeAt < 10000) return; // not placed on the page yet
    clearInterval(watchGone);
    window.removeEventListener('message', listen);
  }, 2000);

  function update(m) {
    current = m;
    // A new queue entry (the song and its video count as one): it may be swapped again, even if heard before.
    const now = m.id ? [m.id, m.other].sort().join() : [m.video, m.other].sort().join();
    if (m.video && now !== entry) { entry = now; swapped.clear(); }
    const can = !!(wanted && m.video && !blocked.has(m.video) && !S.editing && slotIsReal());
    // Between songs YouTube Music briefly reports no video: keep the screen (and Bigger) for a moment rather than drop it.
    if (can) gone = 0;
    else if (frame && wanted && !S.editing && !gone) { gone = Date.now(); setTimeout(() => update(current), 4100); }
    const on = can || (!!frame && !!gone && Date.now() - gone < 4000 && wanted && !S.editing);
    versions.hidden = !m.title;
    video.classList.toggle('none', !m.video || blocked.has(m.video));
    video.classList.toggle('on', on);
    song.classList.toggle('on', !on);
    full.hidden = !on;
    node.classList.toggle('video', on);
    if (on && !frame) {
      frame = h('iframe', { src: page + '/video.html', allow: 'autoplay; encrypted-media', title: 'Music video', tabIndex: -1, onload: follow });
      screen.append(frame);
    } else if (!on && frame) {
      frame.remove();
      frame = null;
      gone = 0;
      theater(false, false);
      node.classList.remove('show');
      return;
    }
    if (!can) return; // waiting to see whether the next song has a video
    // Each new song plays as its video while Video is chosen (once a song: if YouTube Music says no, the screen follows the song).
    if (inWidget && !m.isVideo && m.other && m.playing && !swapped.has(m.other)) swap(m.other);
    // While YouTube Music changes over it briefly starts the new version from 0: the screen carries on by itself until it is back.
    if (!swapping) follow();
  }

  return { screen, versions, update };
}

/* ---------- Weather (Open-Meteo, only when a town is set) ---------- */

const forecasts = {};
const SKY = [[0, 'Clear', '☀️'], [1, 'Mostly clear', '🌤️'], [2, 'Partly cloudy', '⛅'], [3, 'Cloudy', '☁️'], [48, 'Fog', '🌫️'], [57, 'Drizzle', '🌦️'], [67, 'Rain', '🌧️'], [77, 'Snow', '❄️'], [82, 'Showers', '🌦️'], [86, 'Snow showers', '🌨️'], [99, 'Thunderstorm', '⛈️']];
const sky = (code) => SKY.find(([c]) => code <= c) || SKY[SKY.length - 1];
const skyIcon = (code, night) => (night && code <= 1 ? '🌙' : night && code === 2 ? '☁️' : sky(code)[2]); // no sun after dark
// The look behind the weather tile, from the WMO weather code.
const skyMood = (code) => code <= 1 ? 'clear' : code === 2 ? 'partly' : code === 3 ? 'cloudy' : code <= 48 ? 'fog' : code <= 57 ? 'drizzle'
  : code <= 67 || (code >= 80 && code <= 82) ? 'rain' : code <= 86 ? 'snow' : 'storm';

function weather(city, fahrenheit) {
  if (!city) return { now: '--', text: 'Set a town in this tile\'s settings', range: '' };
  const key = city + (fahrenheit ? 'F' : 'C');
  const f = forecasts[key] || (forecasts[key] = { now: '--', text: 'Loading...', range: '', next: 0 });
  if (Date.now() > f.next) {
    f.next = Date.now() + 15 * 60000;
    loadWeather(city, fahrenheit).then((w) => Object.assign(f, w, { stale: false, at: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }),
      // Once there is a forecast, an outage keeps it and says how old it is.
      (e) => Object.assign(f, f.days ? { stale: true } : { text: e.message }, { next: e.unknown ? Infinity : Date.now() + 60000 })); // a town that does not exist is not asked for again
  }
  return f;
}

const towns = {};
async function loadWeather(city, fahrenheit) {
  const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error('Weather is unavailable'); return r.json(); };
  // Where a town is never changes, so it is looked up once.
  if (!towns[city]) {
    const found = await get('https://geocoding-api.open-meteo.com/v1/search?count=1&name=' + encodeURIComponent(city));
    if (!found.results) throw Object.assign(new Error('Town not found. Check its name in this tile\'s settings'), { unknown: true });
    towns[city] = found.results[0];
  }
  const { latitude, longitude, name, admin1, country } = towns[city];
  const w = await get('https://api.open-meteo.com/v1/forecast?latitude=' + latitude + '&longitude=' + longitude +
    '&current=temperature_2m,weather_code,is_day,apparent_temperature,wind_speed_10m,wind_gusts_10m,relative_humidity_2m&daily=temperature_2m_max,temperature_2m_min,weather_code,sunrise,sunset,precipitation_probability_max,uv_index_max&hourly=temperature_2m,weather_code,precipitation_probability&minutely_15=precipitation&forecast_minutely_15=13&forecast_days=6&timezone=auto' + (fahrenheit ? '&temperature_unit=fahrenheit' : ''));
  const deg = (n) => Math.round(n) + '°';
  // The next twelve hours from now, in the place's own time.
  const nowHour = w.current.time ? w.current.time.slice(0, 13) : '';
  const from = Math.max(0, w.hourly.time.findIndex((x) => x.slice(0, 13) >= nowHour));
  const first = (k) => (w.daily[k] || [])[0]; // the extras are never worth losing the forecast for
  // Times are the place's own and written alike, so they compare as text.
  const dark = (x) => { const i = w.daily.time.indexOf(x.slice(0, 10)), up = (w.daily.sunrise || [])[i], down = (w.daily.sunset || [])[i]; return !!up && !!down && (x < up || x >= down); };
  const chance = w.hourly.precipitation_probability || [], wet = chance.slice(from, from + 12).findIndex((c) => c >= 50);
  return {
    // Rain by the quarter hour, for soundmore.js: [when it starts, mm in it]. Each figure is given for the 15 minutes before it.
    zone: (w.utc_offset_seconds || 0) * 1000, quarters: ((w.minutely_15 || {}).time || []).slice(0, -1).map((x, i) => [x, (w.minutely_15.precipitation || [])[i + 1] || 0]),
    place: [name, admin1, country].filter((x, i, all) => x && all.indexOf(x) === i).join(', '),
    feels: deg(w.current.apparent_temperature), wind: w.current.wind_speed_10m, gusts: w.current.wind_gusts_10m, humidity: w.current.relative_humidity_2m,
    sunrise: (first('sunrise') || '').slice(11, 16), sunset: (first('sunset') || '').slice(11, 16), uv: first('uv_index_max'), rainDay: first('precipitation_probability_max'),
    rainAt: wet < 0 ? '' : wet === 0 ? 'now' : 'from ' + w.hourly.time[from + wet].slice(11, 16),
    now: deg(w.current.temperature_2m), text: name + ', ' + sky(w.current.weather_code)[1].toLowerCase(), icon: skyIcon(w.current.weather_code, w.current.is_day === 0),
    mood: skyMood(w.current.weather_code), night: w.current.is_day === 0,
    range: 'High ' + deg(w.daily.temperature_2m_max[0]) + ', low ' + deg(w.daily.temperature_2m_min[0]),
    days: w.daily.time.map((d, i) => ({ day: i === 0 ? 'Today' : new Date(d + 'T12:00').toLocaleDateString([], { weekday: 'short' }), icon: sky(w.daily.weather_code[i])[2], hi: deg(w.daily.temperature_2m_max[i]), lo: deg(w.daily.temperature_2m_min[i]), rain: (w.daily.precipitation_probability_max || [])[i], sky: sky(w.daily.weather_code[i])[1] })),
    hours: w.hourly.time.slice(from, from + 12).map((x, i) => ({ time: x.slice(11, 16), icon: skyIcon(w.hourly.weather_code[from + i], dark(x)), temp: deg(w.hourly.temperature_2m[from + i]), rain: chance[from + i] }))
  };
}
const windText = (kmh, t) => (typeof kmh !== 'number' ? '-' : t.mph ? Math.round(kmh / 1.609) + ' mph' : Math.round(kmh) + ' km/h');
const weatherFacts = (w, t) => [w.rainAt ? 'Rain likely ' + w.rainAt : (w.rainDay || 0) + '% chance of rain', 'Feels ' + w.feels, 'Wind ' + windText(w.wind, t), 'Sunset ' + w.sunset];
function weatherSheet(t) {
  const w = weather(t.city, t.fahrenheit), pop = popup(w.place || t.city);
  if (!w.days) { pop.body.append(h('p.sub', null, w.text)); return; }
  const fact = (name, value) => h('div.wxFact', null, h('span.sub', null, name), h('b', null, value));
  pop.body.classList.add('wxSheet');
  pop.body.append(h('div.wxNow', null, h('span.sky', null, w.icon), h('b', null, w.now), h('div', null, h('span', null, w.text.replace(/^.*, /, '').replace(/^./, (c) => c.toUpperCase())), h('span.sub', null, w.range + (w.stale ? '. From ' + w.at + ', no connection' : '')))),
    h('div.wxFacts', null, fact('Feels like', w.feels), fact('Rain today', (w.rainDay || 0) + '%' + (w.rainAt ? ', ' + w.rainAt : '')), fact('Wind', windText(w.wind, t)), fact('Gusts', windText(w.gusts, t)),
      fact('Humidity', Math.round(w.humidity) + '%'), fact('UV today', String(Math.round(w.uv || 0))), fact('Sunrise', w.sunrise), fact('Sunset', w.sunset)), ...weatherMore(t, w),
    h('div.wxHours', null, w.hours.map((x) => h('div', null, h('span.sub', null, x.time), h('span.sky', null, x.icon), h('b', null, x.temp), h('span.wet', null, x.rain ? x.rain + '%' : '')))),
    ...w.days.map((d) => h('div.wxDay', null, h('b', null, d.day), h('span.sky', null, d.icon), h('span', null, d.sky), h('span.wet', null, d.rain ? d.rain + '% rain' : ''), h('b', null, d.hi), h('span.sub', null, d.lo))));
}

/* ---------- What the Add screen offers: [group, name, icon, tile] ---------- */

// The Add screen's sections, in this order, each with a line on what it needs. Other files add tiles to these by name.
// CATALOG_SECTIONS keeps this order and these lines even if another file pushes or splices CATALOG_GROUPS later.
const CATALOG_GROUPS = [
  ['Windows audio and media', 'Built in: speakers, microphone, app volumes and whatever is playing'],
  ['Windows system tools', 'Built in: switches, screens, power and readings from this PC'],
  ['Panel', 'The panel itself: backgrounds and themes, and folders'],
  ['Everyday', 'Clocks, timers, notes and weather: no setup needed'],
  ['Shortcuts', 'Your own buttons and sliders'],
  ['Spotify', 'Needs the Spotify desktop app'],
  ['YouTube Music', 'Needs YouTube Music Desktop App, connected under Connections'],
  ['SteelSeries Sonar', 'Needs SteelSeries GG with Sonar on'],
  ['Games and controllers', 'Steam and Xbox games on this PC, PC Game Pass, and controller batteries'],
  ['SteelSeries Moments', 'Needs SteelSeries GG with Moments on. Buttons press your Moments hotkeys'],
  ['NVIDIA capture', 'Needs NVIDIA App with the overlay on. Buttons press your NVIDIA hotkeys'],
  ['Discord', 'Needs the Discord app, connected under Connections'],
  ['WhatsApp', 'Needs the WhatsApp app with its Windows notifications on'],
  ['Nanoleaf', 'Needs Nanoleaf lights, added under Connections'],
  ['Cameras and doorbell', 'RTSP cameras need VLC; cameras and the Tapo doorbell are set up under Connections'],
  ['Galaxy Buds', 'Needs Galaxy Buds connected to this PC over Bluetooth'],
  ['Bambu Lab printers', 'Any Bambu Lab 3D printer on your network, added under Connections'],
  ['Centerpiece and Finalmouse', 'The Centerpiece keyboard and Finalmouse mice plugged into this PC: skins, key actuation and mouse settings. The mouse tiles work without the keyboard'],
  ['MSI monitor', 'An MSI OLED monitor whose USB cable (upstream port) is plugged into this PC'],
  ['Puffco', 'Puffco Peak or Proxy, paired over Bluetooth'],
  ['Food delivery', 'Uber Eats and Deliveroo: sign in to the websites on this PC, or let Phone Link pass on your phone\'s notifications'],
  ['Parcels', 'Parcels from the shops and carriers you sign in to on this PC'],
  ['Sports', 'Live scores, results and fixtures: no setup needed'],
  ['IT and security', 'Status pages, your own monitors, security feeds and network tools: no setup needed'],
  ['VPN', 'Needs Proton VPN or NordVPN on this PC'],
  ['Web clip', 'A live view of part of any web page, set up under Connections'],
  ['Plugins', 'Tiles from data\\plugins on this PC. Each asks before it can use anything']
];
const CATALOG_SECTIONS = CATALOG_GROUPS.map((g) => g.slice());

const CATALOG = [
  ['Windows audio and media', 'Now playing', 'play', { type: 'media', from: 'windows', w: 6, h: 4 }],
  ['Windows audio and media', 'Windows mixer', 'mixer', { type: 'winmixer', tools: true, w: 8, h: 4 }],
  ['Windows audio and media', 'App mixer', 'apps', { type: 'mixer', master: true, tools: true, w: 7, h: 4 }],
  ['Windows audio and media', 'Volume slider', 'speaker', { type: 'fader', source: 'out', w: 2, h: 4 }],
  ['Windows audio and media', 'Audio output', 'headphones', { type: 'menu', what: 'output', w: 4, h: 2 }],
  ['Windows audio and media', 'Microphone switch', 'mic', { type: 'toggle', what: 'mic', w: 2, h: 2 }],
  ['Spotify', 'Spotify player', 'music', { type: 'media', from: 'spotify', w: 8, h: 4 }],
  ['YouTube Music', 'YouTube Music player', 'music', { type: 'media', from: 'ytm', w: 8, h: 4 }],
  ['YouTube Music', 'Music library', 'playlist', { type: 'menu', what: 'music', w: 2, h: 2 }],
  ['YouTube Music', 'YouTube Music volume', 'music', { type: 'fader', source: 'ytm', w: 2, h: 4 }],
  ['SteelSeries Sonar', 'Sonar mixer', 'mixer', { type: 'sonar', presets: true, w: 9, h: 5 }],
  ['SteelSeries Sonar', 'Sonar channel slider', 'speaker', { type: 'fader', source: 'sonar:game', w: 2, h: 4 }],
  ['SteelSeries Sonar', 'Streamer mode', 'video', { type: 'toggle', what: 'streamer', w: 2, h: 2 }],
  ['Discord', 'Discord voice', 'chat', { type: 'discord', w: 7, h: 8 }],
  ['Discord', 'Mute microphone', 'mic', { type: 'toggle', what: 'discordMic', w: 2, h: 2 }],
  ['Discord', 'Deafen', 'headphones', { type: 'toggle', what: 'discordDeafen', w: 2, h: 2 }],
  ['Discord', 'Servers and channels', 'call', { type: 'menu', what: 'discord', w: 2, h: 2 }],
  ['Windows system tools', 'Any readings', 'gauge', { type: 'sensor', ids: ['cpu', 'ram'], style: 'ring', w: 4, h: 2 }],
  ['Windows system tools', 'FPS', 'game', { type: 'sensor', ids: ['icue:fps'], style: 'number', w: 2, h: 2 }],
  ['Windows system tools', 'Network', 'ethernet', { type: 'sensor', ids: ['down', 'up'], style: 'graph', w: 4, h: 2 }],
  ['Windows system tools', 'Ping', 'globe', { type: 'sensor', ids: ['ping'], style: 'graph', w: 4, h: 2 }],
  ['Windows system tools', 'Storage', 'disk', { type: 'sensor', ids: ['disk:*'], style: 'bar', w: 4, h: 4 }],
  ['Windows system tools', 'Batteries', 'battery', { type: 'sensor', ids: ['bat:*'], style: 'bar', w: 4, h: 2 }],
  ['Windows system tools', 'Busiest apps', 'chip', { type: 'top', w: 4, h: 4 }],
  ['Windows system tools', 'Memory by app', 'memory', { type: 'top', by: 'memory', w: 4, h: 4 }],
  ['Windows system tools', 'Speed test', 'gauge', { type: 'speed', w: 4, h: 2 }],
  ['Windows system tools', 'Switch', 'wifi', { type: 'toggle', what: 'wifi', w: 2, h: 2 }],
  ['Windows system tools', 'Brightness', 'brightness', { type: 'fader', source: 'bright', w: 2, h: 4 }],
  ['Windows system tools', 'Monitor input', 'screen', { type: 'menu', what: 'monitorInput', w: 2, h: 2 }],
  ['Windows system tools', 'Power', 'power', { type: 'menu', what: 'power', w: 2, h: 2 }],
  ['Shortcuts', 'Custom button', 'bolt', { type: 'button', w: 2, h: 2 }],
  ['Panel', 'Folder', 'folder', { type: 'folder', w: 2, h: 2 }],
  ['Shortcuts', 'Custom slider', 'script', { type: 'fader', source: 'script', w: 2, h: 4 }],
  ['Everyday', 'Clock', 'clock', { type: 'clock', w: 4, h: 2 }],
  ['Everyday', 'Clock and month', 'calendar', { type: 'clock', month: true, week: true, w: 7, h: 4 }],
  ['Everyday', 'Weather', 'weather', { type: 'weather', w: 4, h: 2 }],
  ['Everyday', 'Timer', 'timer', { type: 'timer', w: 4, h: 2 }],
  ['Everyday', 'Hold pop-ups', 'moon', { type: 'toggle', what: 'hold', w: 2, h: 2 }]
];

// A starting layout: most useful first, keeping whatever fits the slot.
// Positions fill the extra large slot exactly; other sizes pack the same tiles in order.
const START = [
  // Only tiles that work on any PC: apps that need setting up (YouTube Music, Sonar, Discord, Spotify) are added by choice.
  [0, 0, 8, 4, { type: 'media', from: 'windows' }], [0, 4, 8, 4, { type: 'winmixer' }], [8, 0, 7, 4, { type: 'top' }], [8, 4, 7, 4, { type: 'stopwatch' }],
  [15, 0, 2, 4, { type: 'fader', source: 'bright' }], [17, 0, 4, 2, { type: 'clock' }], [17, 2, 4, 2, { type: 'menu', what: 'output' }],
  [15, 4, 4, 2, { type: 'sensor', ids: ['cpu', 'ram'], style: 'ring' }], [15, 6, 4, 2, { type: 'sensor', ids: ['down', 'up'], style: 'graph' }],
  [26, 0, 2, 2, { type: 'toggle', what: 'mic' }], [28, 0, 2, 2, { type: 'toggle', what: 'awake' }], [26, 2, 2, 2, { type: 'toggle', what: 'nightLight' }], [28, 2, 2, 2, { type: 'toggle', what: 'bluetooth' }],
  [19, 4, 5, 4, { type: 'mixer' }], [21, 0, 5, 4, { type: 'sensor', ids: ['disk:*'], style: 'bar' }], [24, 4, 4, 2, { type: 'sensor', ids: ['bat:*'], style: 'bar' }],
  [28, 4, 2, 2, { type: 'menu', what: 'power' }], [24, 6, 2, 2, { type: 'toggle', what: 'wifi' }], [26, 6, 2, 2, { type: 'toggle', what: 'hotspot' }], [28, 6, 2, 2, { type: 'menu', what: 'monitorInput' }]
];

// all: keep the tiles that do not fit too (unplaced), for a caller that spreads them over pages (core.js ensurePanel).
function defaultTiles(size, all) {
  const exact = size.cols === 30 && size.rows === 8;
  const list = START.map(([x, y, w, h, t]) => ({ id: newId(), ...t, w: t.type === 'discord' && size.cols === 8 ? 8 : w, h: Math.min(h, size.rows >= 8 ? 8 : 4), ...(exact ? { x, y } : {}) }));
  const spots = place(list, size);
  return list.filter((t) => all || spots[t.id]).map((t) => ({ ...t, ...spots[t.id] }));
}

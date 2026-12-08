// Connection to the companion app, shared state, layout and the reusable touch controls.
const API = 'http://localhost:47820/api';
// ?panel=<name> on the companion's own address: the full-screen window the companion opens on the Xeneon Edge
// when iCUE is not used (companion\Standalone.cs). It behaves exactly like the widget in iCUE.
const standalone = location.port === '47820' && new URLSearchParams(location.search).has('panel');
const inWidget = location.port !== '47820' || standalone; // otherwise this is the editor page in a browser
// On a screen other than the Xeneon Edge (or in a floating window) the panel takes the window's own shape, in whole cells.
const fitScreen = standalone && new URLSearchParams(location.search).has('fit');

const S = {
  data: {}, online: null, problem: '',
  config: null, rev: 0, panel: 'main', folder: null,
  editing: false, selected: null,
  sensors: {}, history: {}
};

/* ---------- Small helpers ---------- */

const $ = (id) => document.getElementById(id);

// h('div.name', { onclick }, 'text', child)
function h(spec, props, ...kids) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  // Pictures from other sites go without the page's address: Google's image servers (YouTube Music covers) refuse
  // localhost, which the panel window and the editor send (inside iCUE no address is sent). Not page-wide: YouTube players need it.
  if (node.tagName === 'IMG') node.referrerPolicy = 'no-referrer';
  for (const [key, value] of Object.entries(props || {})) {
    if (key === 'style') for (const [k, v] of Object.entries(value)) { if (k.startsWith('--')) node.style.setProperty(k, v); else node.style[k] = v; }
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return node;
}

const setText = (node, text) => { if (node.textContent !== String(text)) node.textContent = text; };
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const newId = () => Math.random().toString(36).slice(2, 10);

function setImage(img, url) {
  if ((img.getAttribute('src') || '') === (url || '')) return;
  img.onerror = () => { img.style.visibility = 'hidden'; };
  img.onload = () => { img.style.visibility = ''; };
  if (url) img.src = url; else img.removeAttribute('src');
}

function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hours = Math.floor(s / 3600), mins = Math.floor(s / 60) % 60;
  return (hours ? hours + ':' + String(mins).padStart(2, '0') : mins) + ':' + String(s % 60).padStart(2, '0');
}

// Black or white text, whichever reads better on a colour.
function inkOn(hex) {
  const n = parseInt((hex || '#000000').slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? '#111418' : '#ffffff';
}

/* ---------- Icons: the icon font built into Windows ---------- */

const ICONS = {
  speaker: 0xE767, speakerOff: 0xE74F, mic: 0xE720, micOff: 0xF781, headphones: 0xE7F6, play: 0xE768, pause: 0xE769, next: 0xE893, previous: 0xE892,
  shuffle: 0xE8B1, repeat: 0xE8EE, repeatOne: 0xE8ED, like: 0xE8E1, heart: 0xEB51, heartFull: 0xEB52, music: 0xE8D6, playlist: 0xE90B, list: 0xEA37,
  wifi: 0xE701, bluetooth: 0xE702, hotspot: 0xE88A, ethernet: 0xE839, globe: 0xE774, brightness: 0xE706, moon: 0xE708, coffee: 0xEC32,
  power: 0xE7E8, lock: 0xE72E, restart: 0xE72C, signOut: 0xF3B1, sleep: 0xE708, screen: 0xE7F4, chip: 0xE950, memory: 0xEEA0, gauge: 0xEC4A, disk: 0xEDA2, battery: 0xE83F,
  game: 0xE7FC, chat: 0xE8BD, people: 0xE716, person: 0xE77B, call: 0xE717, hangUp: 0xE778, mixer: 0xE9E9, apps: 0xE71D, folder: 0xE8B7, file: 0xE8A5,
  link: 0xE71B, keyboard: 0xE765, script: 0xE756, bolt: 0xE945, star: 0xE734, home: 0xE80F, clock: 0xE917, timer: 0xE916, weather: 0xE753,
  camera: 0xE722, video: 0xE714, picture: 0xE91B, mail: 0xE715, calendar: 0xE787, calculator: 0xE8EF, light: 0xEA80, pin: 0xE718, flag: 0xE7C1, shop: 0xE719,
  bell: 0xEA8F, full: 0xE740, shrink: 0xE73F, add: 0xE710, remove: 0xE738, trash: 0xE74D, edit: 0xE70F, copy: 0xE8C8, settings: 0xE713, palette: 0xE790, back: 0xE72B, close: 0xE711, check: 0xE73E, more: 0xE712, undo: 0xE7A7, plug: 0xE703, rule: 0xE945, download: 0xE896, upload: 0xE898,
  printer: 0xE749, mouse: 0xE962, shield: 0xEA18, parcel: 0xE7B8, stop: 0xE71A, layers: 0xE81E, warning: 0xE7BA, contrast: 0xE7A1, open: 0xE8A7
};

// name is a key from ICONS, or an image as a data: address
function icon(name) {
  const node = h('span.icon');
  setIcon(node, name);
  return node;
}

function setIcon(node, name) {
  if (node.dataset.name === name) return;
  node.dataset.name = name || '';
  if (name && name.startsWith('data:')) node.replaceChildren(h('img', { src: name, alt: '' }));
  else node.textContent = name && ICONS[name] ? String.fromCodePoint(ICONS[name]) : '';
}

/* ---------- Companion ---------- */

// The downloaded widget carries no key. It asks the PC to connect, shows a code, and keeps the key once allowed there.
const KEY_STORE = 'cc-key';
if (!window.CC_KEY) window.CC_KEY = localStorage.getItem(KEY_STORE) || '';
const pairing = { id: '', code: '' };

async function pairStep() {
  try {
    if (!pairing.id) {
      const r = await fetch(API + '/pair/start', { method: 'POST' });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      Object.assign(pairing, { id: data.id, code: data.code });
      return;
    }
    const data = await (await fetch(API + '/pair/check?id=' + encodeURIComponent(pairing.id))).json();
    if (data.status === 'allowed') {
      localStorage.setItem(KEY_STORE, data.key);
      window.CC_KEY = data.key;
      Object.assign(pairing, { id: '', code: '' });
    } else if (data.status === 'gone') Object.assign(pairing, { id: '', code: '' }); // expired: a new code next time
  } catch (e) { /* the companion is restarting; try again shortly */ }
}

async function api(path, body) {
  const response = await fetch(API + '/' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'X-Key': window.CC_KEY || '', 'Content-Type': 'application/json' } : { 'X-Key': window.CC_KEY || '' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: response.status });
  return data;
}

// Runs a control and reports a failure on screen. Resolves to undefined when it failed.
// Tells the companion's log what happened on the panel, where there is no console to read.
const panelLogged = new Set();
function panelLog(text) {
  text = String(text).slice(0, 400);
  if (!inWidget || panelLogged.has(text) || panelLogged.size > 50) return; // each message once, and not too many
  panelLogged.add(text);
  api('log', { text }).catch(() => {});
}
window.addEventListener('error', (e) => panelLog('error: ' + e.message + ' at ' + (e.filename || '').split('/').pop() + ':' + e.lineno));
window.addEventListener('unhandledrejection', (e) => panelLog('error: ' + ((e.reason && e.reason.message) || e.reason)));

async function act(service, action, args) {
  try {
    const { result } = await api('do', { service, action, args: args || {} });
    pollSoon();
    return result === undefined ? null : result;
  } catch (e) {
    toast(e instanceof TypeError ? 'The companion app is not running.' : e.message);
  }
}

let pollTimer = 0, polling = false, recordedAt = 0;
// A request already waiting gets the change the moment it happens, so only start one if none is.
function pollSoon() {
  if (polling) return;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 60);
}

// Which parts of the companion's data the tiles on screen read (each is one service). Only reads made while drawing
// the screen count, so a button pressed later does not keep a service busy.
const SEEN = new Set();
let watching = 0;
function watched(data) {
  return new Proxy(data, { get(t, k) { if (watching && typeof k === 'string' && k in t) SEEN.add(k); return t[k]; } });
}
function watch(fn) { watching++; try { return fn(); } finally { watching--; } }

async function poll() {
  clearTimeout(pollTimer);
  if (polling) return;
  polling = true;
  const started = Date.now();
  try {
    // The companion holds the request until something changes (at most 1.5 seconds).
    // Tell the companion which services this screen showed since the last ask, so the rest can rest.
    const want = SEEN.size ? 'want=' + encodeURIComponent([...SEEN].join(',')) : '';
    SEEN.clear();
    const data = await api(S.online && S.data.version !== undefined ? 'state?after=' + S.data.version + (want ? '&' + want : '') : 'state' + (want ? '?' + want : ''));
    S.data = watched(data);
    if ((!inWidget || standalone) && S.pages && S.pages !== data.pages && !saveTimer) return location.reload();    S.pages = data.pages;
    const wasOffline = !S.online;
    S.online = true;
    if (!S.config) await loadConfig();
    else if (data.rev !== S.rev && !saveTimer && !S.dragging) { await loadConfig(); configReplaced(); }
    else if (wasOffline) layout();
    // Graphs keep one reading per second however often changes arrive.
    if (Date.now() - recordedAt >= 950) { recordedAt = Date.now(); recordHistory(); }
    update();
    watch(runRules); // rules watch readings whatever page is showing
    checkDoorbell();
    checkDiscordNotes();
    checkDiscordCalls();
    checkNoteAlarms();
    checkTimers();
    if (typeof checkFood === 'function') checkFood();
    if (typeof checkParcels === 'function') checkParcels();
    if (typeof checkUpdate === 'function') checkUpdate();
  } catch (e) {
    const unpaired = e.status === 401 && inWidget;
    if (unpaired) {
      if (localStorage.getItem(KEY_STORE) === window.CC_KEY && window.CC_KEY) localStorage.removeItem(KEY_STORE); // the PC's key changed
      await pairStep();
    }
    const problem = unpaired ? (pairing.code ? 'pair:' + pairing.code : 'Asking your PC to connect...')
      : e instanceof TypeError ? 'Start Xeneon Control Center on your PC. This panel reconnects by itself.' : e.message;
    if (S.online !== false || S.problem !== problem) {
      S.online = false;
      S.problem = problem;
      layout();
    }
  }
  polling = false;
  clearTimeout(pollTimer);
  // Straight back to waiting, but never redrawing more than about five times a second.
  pollTimer = setTimeout(poll, S.online ? Math.max(30, 200 - (Date.now() - started)) : pairing.id ? 1500 : 3000);
}

async function loadConfig() {
  const { rev, config } = await api('config');
  S.rev = rev;
  S.config = config || { theme: {}, panels: {}, rules: [] };
  ensurePanel();
  applyTheme();
  layout();
}

function setPanel(name) {
  if (name === S.panel) return;
  S.panel = name;
  S.folder = null;
  if (S.config) { ensurePanel(); layout(); }
}

const panel = () => S.config.panels[S.panel];

function ensurePanel() {
  if (panel()) return;
  const [w, h] = inWidget && slotIsReal() ? nativeSize() : [2536, 696];
  S.config.panels[S.panel] = { w, h, tiles: [] };
  panel().tiles = defaultTiles(gridSize());
  save();
}

let saveTimer = 0, saving = Promise.resolve();
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // One save at a time, each saying which version it was based on.
    saving = saving.then(async () => {
      try { S.rev = (await api('config?base=' + S.rev, S.config)).rev; saveTimer = 0; }
      catch (e) {
        saveTimer = 0;
        if (e.status !== 409) return toast('Could not save: ' + e.message);
        // Another screen changed the layout first: take theirs rather than overwrite it.
        toast('The layout was changed on another screen, so this one was reloaded.');
        await loadConfig();
        if (typeof configReplaced === 'function') configReplaced();
      }
    });
  }, 400);
}

/* ---------- iCUE sensors and FPS ---------- */

function connectSensors() {
  const plugin = window.plugins && window.plugins.Sensorsdataprovider;
  if (!plugin || S.sensorPlugin) return;
  S.sensorPlugin = plugin;
  const waiting = {};
  let next = 1;
  plugin.asyncResponse.connect((id, value) => { if (waiting[id]) { waiting[id](value); delete waiting[id]; } });
  const ask = (method, ...args) => new Promise((resolve) => {
    const id = next++;
    waiting[id] = resolve;
    setTimeout(() => { if (waiting[id]) { delete waiting[id]; resolve(''); } }, 5000);
    plugin[method](id, ...args);
  });
  const add = async (id) => {
    const [name, device, unit, value] = await Promise.all(
      ['getSensorName', 'getSensorDeviceName', 'getSensorUnits', 'getSensorValue'].map((m) => ask(m, id)));
    S.sensors[id] = { id: 'icue:' + id, name: (device ? device + ' ' : '') + name, unit, value: parseFloat(value), max: unit === '%' ? 100 : 0 };
  };
  ask('getAllSensorIds').then((ids) => Array.from(ids || []).forEach(add));
  plugin.sensorAdded.connect(add);
  plugin.sensorRemoved.connect((id) => { delete S.sensors[id]; });
  plugin.sensorValueChanged.connect((id, value) => { if (S.sensors[id]) S.sensors[id].value = parseFloat(value); });
  plugin.sensorUnitsChanged.connect((id, unit) => { if (S.sensors[id]) S.sensors[id].unit = unit; });
  setInterval(() => { // lets the editor in the browser list and preview the same readings
    if (S.online) api('do', { service: 'sensors', action: 'push', args: { list: Object.values(S.sensors) } }).catch(() => {});
  }, 3000);
}

function connectFps() {
  const plugin = window.plugins && window.plugins.Fpsdataprovider;
  if (!plugin || S.fpsPlugin) return;
  S.fpsPlugin = plugin;
  const set = (value) => { S.sensors.fps = { id: 'icue:fps', name: 'FPS', unit: 'fps', value, max: 0 }; };
  set(plugin.currentFps || 0);
  plugin.fpsUpdated.connect(set);
  plugin.fpsAvailabilityChanged.connect((on) => { if (!on) set(0); });
}

// Every reading from this PC and from iCUE, as { id: { name, value, unit, max } }
// 'hardware' (companion\Hardware.cs) adds NVIDIA readings, and with the optional extra sensors the CPU, fans and FPS,
// so the panel has them without iCUE too.
function metrics() {
  const all = {};
  const local = Object.values(S.sensors);
  for (const m of [...((S.data.system && S.data.system.metrics) || []), ...((S.data.hardware && S.data.hardware.list) || []),
    ...(local.length ? local : S.data.sensors || [])]) {
    if (Number.isFinite(m.value)) all[m.id] = m;
  }
  // FPS from the helper stands in for iCUE's, so FPS tiles work either way.
  if (all.fps) { if (!all['icue:fps']) all['icue:fps'] = { ...all.fps, id: 'icue:fps' }; delete all.fps; }
  // Tiles and rules made with iCUE's readings keep working without iCUE: each stands in for the matching reading here.
  for (const [id, hint] of Object.entries(icueHints())) {
    if (all[id]) continue;
    const m = standIn(readingKind(hint), all);
    if (m) all[id] = { ...m, id, alias: true };
  }
  return all;
}

// What each 'icue:<id>' in the layout measured: iCUE's own name for it (the companion remembers these while the
// widget runs in iCUE) plus the name the tile or rule gives it.
let hintsKey = '', hintsConfig = null, hints = {};
function icueHints() {
  const known = (S.data.hardware && S.data.hardware.icueNames) || {};
  const key = S.rev + ':' + Object.keys(known).length;
  if (key === hintsKey && S.config === hintsConfig) return hints;
  const found = {};
  const add = (id, text) => { if (id && id.startsWith('icue:') && id !== 'icue:fps') found[id] = (found[id] || known[id] || '') + ' ' + (text || ''); };
  const walk = (t) => { for (const id of t.ids || []) add(id, (t.names || {})[id] || t.label || t.title); (t.tiles || []).forEach(walk); };
  for (const p of Object.values((S.config && S.config.panels) || {})) (p.tiles || []).forEach(walk);
  for (const r of (S.config && S.config.rules) || []) add(r.metric, r.name);
  hintsKey = key; hintsConfig = S.config;
  hints = found;
  return hints;
}

// Which part and which measure a name is about: "4080 Super Temp" is the graphics card's temperature, "14900k Load" the CPU's load.
function readingKind(text) {
  const s = (text || '').toLowerCase();
  const gpu = /gpu|graphics|geforce|rtx|gtx|radeon|nvidia|arc a\d|\b[2-9]0[5-9]0\b|\bsuper\b|\bti\b|\brx ?\d{4}/.test(s);
  const cpu = !gpu && /cpu|processor|ryzen|intel|core i|\bi[3579]\b|\d{4,5}k[fs]?\b|package|tctl|tdie/.test(s);
  const what = /temp|°c/.test(s) ? 'temp' : /fan|rpm/.test(s) ? 'fan' : /power|watt/.test(s) ? 'power' : /clock|mhz|freq/.test(s) ? 'clock'
    : /load|usage|util|%/.test(s) ? 'load' : /memory|\bram\b/.test(s) ? 'memory' : '';
  return { part: gpu ? 'gpu' : cpu ? 'cpu' : '', what };
}

function standIn({ part, what }, all) {
  const list = Object.values(all).filter((m) => !m.alias && !m.id.startsWith('icue:'));
  const named = (re, unit) => list.find((m) => re.test(m.name) && (!unit || m.unit === unit));
  if (part === 'cpu') {
    if (what === 'load') return all.cpu;
    if (what === 'temp') return named(/^CPU Package$/, '°C') || named(/^CPU Core Max$/, '°C') || named(/^CPU/, '°C');
    if (what === 'power') return named(/^CPU Package$/, 'W');
    return null;
  }
  if (part === 'gpu') return what ? list.find((m) => /gpu/i.test(m.name) && readingKind(m.name + ' ' + m.unit).what === what) : null;
  if (what === 'memory') return all.ram;
  return null;
}

function recordHistory() {
  for (const m of Object.values(metrics())) {
    const list = S.history[m.id] || (S.history[m.id] = []);
    list.push(m.value);
    if (list.length > 60) list.shift();
  }
}

/* ---------- Rules ---------- */

const ruleState = {};
function runRules() {
  if (!inWidget || S.editing || !slotIsReal()) return;
  const all = metrics();
  for (const rule of S.config.rules || []) {
    const m = all[rule.metric];
    if (!rule.on || !m) continue;
    const met = rule.op === 'below' ? m.value < rule.value : m.value > rule.value;
    if (met && ruleState[rule.id] === false) act('actions', 'run', { rule: rule.id, cooldown: rule.cooldown || 60, steps: rule.steps || [] });
    ruleState[rule.id] = met;
  }
}

/* ---------- Theme ---------- */

const THEMES = {
  Slate: { mode: 'dark', bg: '#0c0f13', tile: '#1b2129', text: '#edf1f5', accent: '#ff7a45' },
  Graphite: { mode: 'dark', bg: '#101010', tile: '#232323', text: '#f2f2f2', accent: '#e8e8e8' },
  Harbour: { mode: 'dark', bg: '#071b22', tile: '#10303a', text: '#e2f1f2', accent: '#f2c14e' },
  Plum: { mode: 'dark', bg: '#150f1d', tile: '#291f36', text: '#f0eaf6', accent: '#7fd1ae' },
  Midnight: { mode: 'dark', bg: '#05070f', tile: '#121a2b', text: '#e6ecff', accent: '#5b9dff' },
  Ember: { mode: 'dark', bg: '#120b09', tile: '#24150f', text: '#f6ebe4', accent: '#ff5a36' },
  Forest: { mode: 'dark', bg: '#0b130e', tile: '#17261c', text: '#e6f2e9', accent: '#9bd65b' },
  Arctic: { mode: 'dark', bg: '#242933', tile: '#2e3440', text: '#eceff4', accent: '#88c0d0' },
  Rose: { mode: 'dark', bg: '#170c12', tile: '#2a1621', text: '#f7e9f0', accent: '#ff7eb6' },
  OLED: { mode: 'dark', bg: '#000000', tile: '#0e0e0e', text: '#ffffff', accent: '#ffd60a' },
  Neon: { mode: 'dark', bg: '#0a0014', tile: '#1c0b30', text: '#f6e9ff', accent: '#ff2bd6' },
  Cyber: { mode: 'dark', bg: '#03080b', tile: '#0d1b22', text: '#dffbff', accent: '#00e5ff' },
  Synthwave: { mode: 'dark', bg: '#140a24', tile: '#2a1245', text: '#ffe9f7', accent: '#ff9e3d' },
  Matrix: { mode: 'dark', bg: '#000a03', tile: '#07170c', text: '#d8ffe2', accent: '#39ff6a' },
  Ocean: { mode: 'dark', bg: '#031621', tile: '#0b2a3c', text: '#e1f4ff', accent: '#2ec4ff' },
  Lava: { mode: 'dark', bg: '#0f0505', tile: '#250c0a', text: '#ffeae4', accent: '#ff3d1f' },
  Gold: { mode: 'dark', bg: '#0d0b07', tile: '#1f1a10', text: '#f8f0dc', accent: '#e5b84b' },
  Hornet: { mode: 'dark', bg: '#0a0a0a', tile: '#1a1a1a', text: '#f4f4f4', accent: '#ffcc00' },
  Violet: { mode: 'dark', bg: '#0e0a1a', tile: '#1d1733', text: '#eee9ff', accent: '#a78bfa' },
  Steel: { mode: 'dark', bg: '#10151b', tile: '#1f2933', text: '#e7edf3', accent: '#7dd3fc' },
  Lavender: { mode: 'light', bg: '#d7d0e8', tile: '#f7f4fd', text: '#1d1730', accent: '#6d4fd8' },
  Peach: { mode: 'light', bg: '#ecd3c5', tile: '#fdf5f0', text: '#2b1c15', accent: '#e4572e' },
  Ice: { mode: 'light', bg: '#cfe3ec', tile: '#f4fbfe', text: '#102229', accent: '#0e86b8' },
  Daylight: { mode: 'light', bg: '#cfd6dc', tile: '#f7f9fa', text: '#171c21', accent: '#d9480f' },
  Mint: { mode: 'light', bg: '#bcd3c9', tile: '#f1f7f4', text: '#14231d', accent: '#17694a' },
  Cobalt: { mode: 'light', bg: '#c9d3e3', tile: '#f4f7fc', text: '#121a2a', accent: '#2457d6' },
  Sand: { mode: 'light', bg: '#ddd2bf', tile: '#faf6ee', text: '#2a2219', accent: '#b4532a' }
};
const DEFAULT_THEME = { ...THEMES.Slate, bgOpacity: 100, picture: 100, opacity: 100, gap: 10, radius: 18, text: THEMES.Slate.text, scale: 100, depth: 'soft', font: 'Segoe UI Variable Text', image: '' };
const theme = () => Object.assign({}, DEFAULT_THEME, S.config && S.config.theme);

function applyTheme() {
  const t = theme(), root = document.documentElement.style;
  const vars = { bg: t.bg, tile: t.tile, text: t.text, accent: t.accent, ink: inkOn(t.accent), opacity: t.opacity + '%', 'bg-opacity': (t.image || t.video || t.picSlot ? 100 : t.bgOpacity) + '%', picture: (t.image || t.video || t.picSlot ? t.picture : t.bgOpacity) + '%', gap: t.gap + 'px', radius: t.radius + 'px', scale: t.scale / 100, font: '"' + t.font + '"' };
  for (const [name, value] of Object.entries(vars)) root.setProperty('--' + name, value);
  document.documentElement.dataset.mode = t.mode;
  document.documentElement.dataset.depth = t.depth;
  // A picture from the library (fetched with the key, like the video), or one kept in the layout by earlier versions.
  if (t.picSlot) backdropPicture(t.picSlot + '-' + (t.picAt || 1));
  else { backdropPicture(''); $('backdrop').style.backgroundImage = t.image ? 'url("' + t.image + '")' : ''; }
  backdropVideo(t.video ? (t.videoSlot || 'v1') + '-' + (t.videoAt || 1) : '');
  const r = document.documentElement;
  r.style.setProperty('--blur', (t.blur || 0) + 'px');
  r.style.setProperty('--blur-scale', 1 + (t.blur || 0) / 250);
  r.toggleAttribute('data-glow', !!t.glow);
  r.toggleAttribute('data-gradient', !!t.gradient);
  r.toggleAttribute('data-calm', !!t.calm);
}

// A looping, muted video behind the tiles. It is fetched once with the key (as every picture from the companion is,
// since iCUE's browser will not load the companion's addresses directly) and played from memory, so nothing
// downloads again and redrawing tiles or saving the layout never restarts it. The element is made once.
let videoWant = '';
async function backdropVideo(version) {
  let v = $('backdropVideo');
  videoWant = version;
  if (!version) { if (v) { URL.revokeObjectURL(v.src); v.removeAttribute('src'); v.load(); v.remove(); } return; }
  if (v && v.dataset.version === version) return;
  if (!v) {
    v = h('video', { id: 'backdropVideo', autoplay: true, loop: true, playsInline: true, preload: 'auto', disablePictureInPicture: true, 'aria-hidden': 'true' });
    v.muted = true;
    v.addEventListener('error', () => {
      const code = v.error && v.error.code;
      panelLog('background video error ' + code + ' ' + ((v.error && v.error.message) || ''));
      if (code === 4) toast('This screen cannot play that video. Choose it again in the editor so it is converted to WebM.');
    });
    v.addEventListener('playing', () => { if (!v.dataset.told) { v.dataset.told = 1; panelLog('background video playing ' + v.videoWidth + 'x' + v.videoHeight); } });
    // Kept going if something pauses it (a sleeping screen waking, for one), unless a tile's video has the screen.
    v.addEventListener('pause', () => { if (v.isConnected && v.src && !document.hidden && !backdropHeld()) v.play().catch(() => {}); });
    $('backdrop').append(v);
  }
  v.dataset.version = version;
  for (let tries = 0; tries < 4; tries++) {
    try {
      const [slot, at] = version.split('-');
      const r = await fetch(API.replace(/\/api$/, '') + '/media/background?slot=' + slot + '&v=' + at, { headers: { 'X-Key': window.CC_KEY || '' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const blob = await r.blob();
      if (videoWant !== version) return; // changed again while this one loaded
      const old = v.src;
      v.src = URL.createObjectURL(blob);
      if (old.startsWith('blob:')) URL.revokeObjectURL(old);
      delete v.dataset.told;
      if (!backdropHeld()) v.play().catch((e) => panelLog('background video would not start: ' + e.message));
      return;
    } catch (e) {
      panelLog('background video download failed: ' + e.message);
      await new Promise((r) => setTimeout(r, 10000 * (tries + 1)));
      if (videoWant !== version) return;
    }
  }
}
// One video at a time. Two playing at once (the background, and a skin moving in the keyboard tile) made squares of the
// page flicker away on some PCs: Windows' video overlays misbehave with several monitors and other apps open. So while
// a tile's video is on screen the background holds still on its frame, and it carries on when that video goes.
const backdropHolders = new Set();
const backdropHeld = () => { for (const el of backdropHolders) if (!el.isConnected || el.paused || el.offsetParent === null) backdropHolders.delete(el); return backdropHolders.size > 0; };
function holdBackdrop(el, on) {
  if (on) backdropHolders.add(el); else backdropHolders.delete(el);
  applyBackdropHold();
}
function applyBackdropHold() {
  const v = $('backdropVideo');
  if (!v || !v.src) return;
  if (backdropHeld()) { if (!v.paused) v.pause(); } else if (v.paused && !document.hidden) v.play().catch(() => {});
}
setInterval(applyBackdropHold, 1000); // also notices a tile video that went away with its page

// A picture behind the tiles from the background library, fetched once with the key and shown from memory.
let pictureWant = '', pictureUrl = '';
async function backdropPicture(version) {
  if (version === pictureWant) return;
  pictureWant = version;
  if (!version) { if (pictureUrl) { URL.revokeObjectURL(pictureUrl); pictureUrl = ''; } return; }
  const [slot, at] = version.split('-');
  try {
    const r = await fetch(API.replace(/\/api$/, '') + '/media/background?slot=' + slot + '&v=' + at, { headers: { 'X-Key': window.CC_KEY || '' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const url = URL.createObjectURL(await r.blob());
    if (pictureWant !== version) { URL.revokeObjectURL(url); return; }
    if (pictureUrl) URL.revokeObjectURL(pictureUrl);
    pictureUrl = url;
    $('backdrop').style.backgroundImage = 'url("' + url + '")';
  } catch (e) { panelLog('background picture failed: ' + e.message); pictureWant = ''; }
}

// The background library: what each of the ten slots holds. Shared by the editor and the panel's menu.
async function backgroundList() {
  const r = await fetch(API.replace(/\/api$/, '') + '/media/background?list=1', { headers: { 'X-Key': window.CC_KEY || '' } });
  if (!r.ok) throw new Error('The backgrounds could not be listed.');
  return r.json();
}

// Shows one slot behind the tiles (or none), and saves the choice.
function useBackground(item) {
  const t = S.config.theme = theme();
  delete t.image;
  if (!item) { delete t.video; delete t.picSlot; }
  else if (item.slot[0] === 'v') { t.video = item.name || 'Video'; t.videoSlot = item.slot; t.videoAt = item.at; delete t.picSlot; }
  else { t.picSlot = item.slot; t.picAt = item.at; delete t.video; }
  commit();
}

/* ---------- Slot size and grid ---------- */

const SLOTS = [[840, 344], [840, 696], [1688, 696], [2536, 696], [696, 416], [696, 840], [696, 1688], [696, 2536]];
const CELL = 85;
const view = () => [document.documentElement.clientWidth, document.documentElement.clientHeight];
const slotIsReal = () => fitScreen || view()[0] >= 600; // iCUE also draws small previews

function nativeSize() {
  const [w, h] = view();
  if (fitScreen) return [Math.max(4, Math.round(w / CELL)) * CELL, Math.max(2, Math.round(h / CELL)) * CELL];
  const score = ([a, b]) => Math.abs(Math.log((a / b) / (w / h))) * 10 + Math.abs(Math.log(a / w));
  return SLOTS.slice().sort((a, b) => score(a) - score(b))[0];
}

function gridSize() {
  const { w, h } = panel();
  return { cols: Math.round(w / CELL), rows: Math.round(h / CELL) };
}

// Draws the panel at its real pixel size, then scales it to the space available.
function fitStage() {
  if (!S.config) return;
  const [w, h] = view();
  const p = panel(), stage = $('stage');
  const scale = inWidget ? Math.min(w / p.w, h / p.h) : Math.min((w - 48) / p.w, (h * 0.5) / p.h, 1);
  stage.style.width = (inWidget ? w / scale : p.w) + 'px';
  stage.style.height = (inWidget ? h / scale : p.h) + 'px';
  stage.style.transform = 'scale(' + scale + ')';
  S.scale = scale;
  stage.style.left = inWidget ? '0' : Math.max(24, (w - p.w * scale) / 2) + 'px';
  document.documentElement.style.setProperty('--stage-bottom', p.h * scale + 88 + 'px');
}

// Keeps each tile where it was put when it fits, otherwise moves it to the first free space.
function place(tiles, { cols, rows }, taken) {
  const used = new Set((taken || []).flatMap(cells));
  const spots = {};
  function cells({ x, y, w, h }) {
    const list = [];
    for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) list.push(i + ',' + j);
    return list;
  }
  const free = (s) => s.x >= 0 && s.y >= 0 && s.x + s.w <= cols && s.y + s.h <= rows && cells(s).every((c) => !used.has(c));
  const take = (t, s) => { spots[t.id] = s; cells(s).forEach((c) => used.add(c)); };
  const later = [];
  for (const t of tiles) {
    const s = { x: t.x, y: t.y, w: Math.min(t.w, cols), h: Math.min(t.h, rows) };
    if (Number.isInteger(t.x) && free(s)) take(t, s); else later.push([t, s]);
  }
  const wide = cols >= rows;
  for (const [t, s] of later) {
    search: for (let a = 0; a < (wide ? cols : rows); a++) {
      for (let b = 0; b < (wide ? rows : cols); b++) {
        const spot = { ...s, x: wide ? a : b, y: wide ? b : a };
        if (free(spot)) { take(t, spot); break search; }
      }
    }
  }
  return spots;
}

/* ---------- Drawing ---------- */

let updaters = [];
const BACK = { x: 0, y: 0, w: 2, h: 2 };

function layout() {
  const grid = $('grid');
  updaters = [];
  document.documentElement.toggleAttribute('data-editing', S.editing);
  if (!S.online || !S.config) {
    if ($('dots')) $('dots').hidden = true;
    if (!S.config) { // no layout yet to size the panel by: fill the screen, so the message below can be seen
      const [w, h] = view(), stage = $('stage');
      Object.assign(stage.style, { width: w + 'px', height: h + 'px', left: '0', transform: '' });
    }
    const code = (S.problem || '').startsWith('pair:') ? S.problem.slice(5) : '';
    if (code) grid.replaceChildren(h('div.offline.pairing', null, h('b', null, 'Connect this screen to your PC'),
      h('strong.pairCode', null, code.slice(0, 3) + ' ' + code.slice(3)),
      h('span', null, 'On your PC, click the Xeneon Control Center notification (or open the editor from its tray icon) and choose Allow next to this code.')));
    else if (inWidget || S.online === false) grid.replaceChildren(h('div.offline', null, h('b', null, S.online === null ? 'Connecting' : 'Companion not connected'), h('span', null, S.problem)));
    return;
  }
  fitStage();
  const size = gridSize();
  grid.style.gridTemplateColumns = 'repeat(' + size.cols + ', 1fr)';
  grid.style.gridTemplateRows = 'repeat(' + size.rows + ', 1fr)';

  if (S.pageOf !== S.panel) { S.pageOf = S.panel; S.page = Number(localStorage.getItem('page:' + S.panel)) || 0; }
  S.page = clamp(S.page || 0, 0, pageCount() - 1);
  drawDots();
  const tiles = panel().tiles.filter(onScreen);
  const spots = place(tiles, size, S.folder ? [BACK] : []);
  const nodes = [];
  if (S.folder) {
    const back = h('button.tile.press', { id: 'folderBack', onclick: () => { S.folder = null; layout(); } }, icon('back'), h('span.label', null, 'Back'));
    put(back, BACK);
    nodes.push(back);
  }
  for (const t of tiles) {
    if (!spots[t.id]) continue;
    const node = h('div.tile', { 'data-id': t.id });
    put(node, spots[t.id]);
    if (t.color) { node.style.setProperty('--accent', t.color); node.style.setProperty('--ink', inkOn(t.color)); }
    if (t.bg) { node.style.setProperty('--tile', t.bg); node.style.setProperty('--text', inkOn(t.bg)); }
    const type = TYPES[t.type];
    if (type) {
      const run = watch(() => buildTile(t, node, spots[t.id]));
      if (run) updaters.push(run);
    }
    if (S.editing) editTile(node, t, spots[t.id]);
    nodes.push(node);
  }
  grid.replaceChildren(...nodes);
  S.hidden = tiles.length - Object.keys(spots).length;
  update();
  if (S.editing) drawBar();
}

/* ---------- Tiles that fit their size ---------- */

// How much bigger text gets on a large tile: 1 up to about 4x2.5 cells, rising to 1.7 at full height and half the panel wide or more.
const growFor = (s) => clamp(1 + (Math.min(s.w / 4, s.h / 2.5) - 1) * 0.3, 1, 1.7);
// The text size each tile can choose in the editor.
const TEXT_SIZES = { small: 0.85, large: 1.2, huge: 1.45 };

// Builds a tile for its spot. Types may set grow (text scales with size) and compact(spot) (too small for the full
// control: show a summary that opens the full control over the panel instead).
function buildTile(t, node, spot) {
  const type = TYPES[t.type];
  node.dataset.w = spot.w;
  node.dataset.h = spot.h;
  if (type.compact && type.compact.when(spot, t)) return compactTile(t, node, type);
  const size = TEXT_SIZES[t.textSize] || 1;
  if (type.grow) node.classList.add('grow');
  if (type.grow || size !== 1) node.style.fontSize = ((type.grow ? growFor(spot) : 1) * size).toFixed(3) + 'em';
  return type.build(t, node, spot);
}

function compactTile(t, node, type) {
  const c = type.compact, sub = h('span.sub');
  node.classList.add('compact');
  node.append(h('button.press', { onclick: () => openTileSheet(t) }, icon(t.icon || c.icon), h('span.words', null, h('span.label', null, t.label || c.label), sub)));
  return (d) => setText(sub, c.summary ? c.summary(d, t) || '' : 'Tap to open');
}

// The full version of a tile over the whole panel, kept up to date while it shows.
const sheetUpdaters = new Set();
function openTileSheet(t, title) {
  const type = TYPES[t.type], g = gridSize();
  const at = sheetLayer(true);
  const body = h('div.tile.sheetTile');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, t.label || title || type.compact.label)), body);
  const spot = { x: 0, y: 0, w: g.cols, h: Math.max(2, g.rows - 1) };
  body.dataset.w = spot.w;
  body.dataset.h = spot.h;
  const run = type.build(t, body, spot);
  if (!run) return;
  const live = (d) => { if (!body.isConnected) sheetUpdaters.delete(live); else run(d); };
  sheetUpdaters.add(live);
  run(S.data);
}

/* ---------- Pages: swipe sideways for another set of tiles ---------- */

const pageCount = () => Math.max(1, (panel() && panel().pages) || 1);
// Tiles showing right now: the open folder's, or the current page's.
const onScreen = (t) => (S.folder ? (t.parent || null) === S.folder : !t.parent && (t.page || 0) === S.page);

function goPage(n, dir) {
  n = clamp(n, 0, pageCount() - 1);
  const g = $('grid');
  if (n === S.page) {
    // Nothing further that way: a small nudge says so.
    g.classList.remove('edgeLeft', 'edgeRight', 'fromLeft', 'fromRight'); void g.offsetWidth; g.classList.add(dir > 0 ? 'edgeRight' : 'edgeLeft');
    return;
  }
  S.page = n;
  S.folder = null;
  S.selected = null;
  localStorage.setItem('page:' + S.panel, n);
  layout();
  g.classList.remove('edgeLeft', 'edgeRight', 'fromLeft', 'fromRight'); void g.offsetWidth; g.classList.add(dir > 0 ? 'fromRight' : 'fromLeft');
  if (drawer) drawer();
}

function drawDots() {
  let dots = $('dots');
  if (!dots) { dots = h('div', { id: 'dots' }); $('stage').append(dots); }
  const count = pageCount();
  dots.hidden = count < 2 || !!S.folder || (inWidget && S.editing);
  if (dots.hidden) return;
  dots.replaceChildren(...Array.from({ length: count }, (_, i) =>
    h('button' + (i === S.page ? '.on' : ''), { 'aria-label': 'Page ' + (i + 1), onclick: () => goPage(i, i > S.page ? 1 : -1) })));
}

function watchSwipes() {
  const stage = $('stage'), grid = $('grid');
  let from = null, swipedAt = 0;
  // Tiles only take taps, so a sideways swipe anywhere turns the page. The exceptions are controls that are
  // themselves dragged sideways (a sideways slider, a seek bar) and layers marked noSwipe. Up and down is left
  // to vertical sliders and scrolling lists; a vertical slider lets go as soon as the finger heads sideways.
  stage.addEventListener('pointerdown', (e) => {
    from = null;
    if (S.editing || S.folder || pageCount() < 2 || !$('sheet').hidden) return;
    if (e.target.closest('.fader.across, input, textarea, select, #dots, .noSwipe')) return;
    from = { x: e.clientX, y: e.clientY, id: e.pointerId, live: false };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!from || e.pointerId !== from.id) return;
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    // A vertical slider already being dragged keeps the gesture.
    if (!from.live && S.faderDrag === e.pointerId) { from = null; return; }
    if (!from.live && Math.abs(dx) > 18 && Math.abs(dx) > Math.abs(dy) * 1.2) { from.live = true; S.pageSwipe = e.pointerId; }
    if (from.live) grid.style.transform = 'translateX(' + dx * 0.45 / (S.scale || 1) + 'px)';
  });
  const end = (e) => {
    if (S.pageSwipe === e.pointerId) setTimeout(() => { S.pageSwipe = null; });
    if (!from || e.pointerId !== from.id) return;
    const dx = e.clientX - from.x, live = from.live;
    from = null;
    grid.style.transform = '';
    if (!live) return;
    swipedAt = Date.now();
    if (Math.abs(dx) > Math.min(110, stage.getBoundingClientRect().width * 0.1)) goPage(S.page + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  // A swipe that began on a button is not a press.
  stage.addEventListener('click', (e) => { if (Date.now() - swipedAt < 400) { e.stopPropagation(); e.preventDefault(); } }, true);
}

function put(node, s) {
  node.style.gridColumn = s.x + 1 + ' / span ' + s.w;
  node.style.gridRow = s.y + 1 + ' / span ' + s.h;
}

function update() {
  watch(() => {
    for (const run of [...updaters, ...sheetUpdaters]) {
      try { run(S.data); } catch (e) { console.error(e); }
    }
  });
  armStrips();
  if (!inWidget) showPairing();
}

// A sideways strip with more than fits gets an arrow at each end to tap, so dragging sideways stays a page swipe.
function armStrips() {
  for (const strip of document.querySelectorAll('#stage .hStrip')) {
    if (!strip.arrows) {
      const go = (dir) => (e) => { e.stopPropagation(); strip.scrollBy({ left: dir * strip.clientWidth * 0.75, behavior: 'smooth' }); };
      const left = h('button.stripArrow.left', { onclick: go(-1), 'aria-label': 'Scroll back', hidden: true }, icon('back'));
      const right = h('button.stripArrow.right', { onclick: go(1), 'aria-label': 'Scroll on', hidden: true }, icon('back'));
      const show = () => {
        const more = strip.scrollWidth > strip.clientWidth + 2;
        left.hidden = !more || strip.scrollLeft <= 2;
        right.hidden = !more || strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2;
      };
      // The tile may refill the strip at any time; put the arrows back at its ends straight away.
      const place = () => {
        if (strip.firstChild !== left) strip.prepend(left);
        if (strip.lastChild !== right) strip.append(right);
        show();
      };
      strip.arrows = { show };
      new MutationObserver(place).observe(strip, { childList: true });
      strip.addEventListener('scroll', show, { passive: true });
      place();
    }
    strip.arrows.show();
  }
}

// In the editor on the PC: a screen asking to connect, with its code to compare, and Allow.
function showPairing() {
  const waiting = S.data.pairing || [];
  let bar = $('pairBar');
  const key = waiting.map((p) => p.id).join();
  if (!waiting.length) { if (bar) bar.remove(); return; }
  if (bar && bar.dataset.key === key) return;
  if (bar) bar.remove();
  const p = waiting[0];
  const answer = async (allow) => {
    try { await api('pair/allow', { id: p.id, allow }); toast(allow ? 'The screen is connected.' : 'Request ignored.'); }
    catch (e) { toast(e.message); }
    pollSoon();
  };
  bar = h('div', { id: 'pairBar' }, h('span', null, 'A screen wants to connect. Its code:'), h('b', null, p.code.slice(0, 3) + ' ' + p.code.slice(3)),
    h('button.yes', { onclick: () => answer(true) }, 'Allow'), h('button', { onclick: () => answer(false) }, 'Ignore'));
  bar.dataset.key = key;
  document.body.append(bar);
}

/* ---------- Touch controls ---------- */

// A bar you drag anywhere on; tapping mutes. Dragging is relative, so a touch never makes the value jump.
let quietUntil = 0;
function quietClicks(ms) { quietUntil = Date.now() + ms; }

// o: { get(data) -> { value, muted } or null, set(value), tap(muted), double(), max, label, icon, iconOff, across, live }
function fader(o) {
  const fill = h('div.fill'), number = h('span.number'), mark = icon(o.icon), label = h('span.label', null, o.label || '');
  const node = h('div.fader' + (o.across ? '.across' : ''), null, fill, h('div.face', null, o.img || mark, label, number));
  const max = o.max || 100;
  let held = null, heldUntil = 0, current = null, sentAt = 0, sendTimer = 0, tapTimer = 0, lastTap = null;

  const draw = (value, muted) => {
    node.style.setProperty('--level', clamp(value / max, 0, 1));
    node.classList.toggle('muted', !!muted);
    setText(number, muted ? o.offText || 'Muted' : Math.round(value) + (o.unit === undefined ? '%' : o.unit));
    if (!o.img) setIcon(mark, muted && o.iconOff ? o.iconOff : o.icon);
  };
  const send = (value) => {
    clearTimeout(sendTimer);
    const wait = (o.slow || 70) - (Date.now() - sentAt);
    if (wait > 0) { sendTimer = setTimeout(() => send(value), wait); return; }
    sentAt = Date.now();
    o.set(value);
  };

  node.addEventListener('pointerdown', (e) => {
    if (S.editing || !current) return;
    node.setPointerCapture(e.pointerId);
    const box = node.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY, value: current.value };
    let moved = false;
    const touch = e.pointerType !== 'mouse';
    // A second touch soon after a tap, near the same spot, is the second half of a double tap.
    const second = !!(o.double && lastTap && Date.now() - lastTap.at < 650 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < (touch ? 90 : 30));
    let gone = false;
    const move = (m) => {
      // Heading sideways on an upright slider is a page swipe: hand it over and do nothing here.
      if (gone || S.pageSwipe === e.pointerId) { gone = true; return; }
      const travel = o.across ? (m.clientX - from.x) / box.width : (from.y - m.clientY) / box.height;
      // A fingertip wobbles during a tap, more so on the second tap of a double tap; that is still a tap.
      const wobble = Math.hypot(m.clientX - from.x, m.clientY - from.y) < (touch ? (second ? 60 : o.double ? 30 : 18) : 4);
      if (!moved && (Math.abs(travel) < 0.03 || wobble)) return;
      if (!moved && !o.across && Math.abs(m.clientX - from.x) > Math.abs(m.clientY - from.y)) return;
      moved = true;
      S.faderDrag = e.pointerId;
      held = clamp(Math.round(from.value + travel * max), 0, max);
      heldUntil = Infinity;
      draw(held, false);
      send(held);
    };
    const up = () => {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      if (S.faderDrag === e.pointerId) S.faderDrag = null;
      if (gone || S.pageSwipe === e.pointerId) return;
      if (moved) { lastTap = null; heldUntil = Date.now() + (o.slow ? 2500 : 1200); return; }
      if (!o.double) { if (o.tap) o.tap(!current.muted); return; }
      if (second) {
        clearTimeout(tapTimer); tapTimer = 0; lastTap = null;
        // A touch screen sends a late click to wherever the finger was, which would land on the new pop-up.
        quietClicks(touch ? 600 : 250);
        o.double();
        return;
      }
      lastTap = { at: Date.now(), x: from.x, y: from.y };
      // With a double tap on offer, a single tap waits a moment to see whether a second one follows.
      if (o.tap) tapTimer = setTimeout(() => { tapTimer = 0; if (current) o.tap(!current.muted); }, 650);
    };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
  });

  return {
    node, label,
    update(data) {
      current = o.get(data);
      node.classList.toggle('missing', !current);
      if (!current) { setText(number, ''); node.style.setProperty('--level', 0); return; }
      if (Date.now() < heldUntil) { current = { value: held, muted: false }; return; }
      draw(current.value, current.muted);
    }
  };
}

const press = (name, label, onclick) => h('button.round', { onclick, 'aria-label': label }, icon(name));

function toast(text) {
  const node = $('toast');
  node.textContent = text;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, 5000);
}

// A full-panel list. load() resolves to rows: { title, sub, icon, img, active, tap, confirm, stay, choice }
// or headings that start a group: { heading, note }. Choices are separate in each group.
// layered: open over a sheet that is already showing, so Back returns to it.
// While a big menu tile draws, openSheet fills that tile instead of opening over the panel.
let inlineSheet = null;

async function openSheet(title, load, layered) {
  const inline = inlineSheet;
  inlineSheet = null;
  // In a tile: keep what is showing until the fresh list is ready, so a refresh does not flicker.
  const list = inline ? h('div.rows') : h('div.rows', null, h('p', null, 'Loading...'));
  const at = inline ? { node: inline, close: () => {} }
    : layered ? sheetLayer() : (() => { const sheet = $('sheet'); sheet.replaceChildren(); sheet.classList.remove('full', 'wide'); sheet.hidden = false; return { node: sheet, close: closeSheet }; })();
  if (!inline) at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, title)), list);
  const rows = await load();
  if (inline) { if (!inline.isConnected) return; inline.replaceChildren(h('b.inlineTitle', null, title), list); }
  if (!list.isConnected) return;
  if (!rows || !rows.some((r) => !r.heading)) { list.replaceChildren(h('p', null, 'Nothing to show.')); return; }
  let group = 0;
  // A heading with nothing under it is left out.
  const shown = rows.filter((r, i) => !r.heading || (rows[i + 1] && !rows[i + 1].heading));
  list.replaceChildren(...shown.map((r) => {
    if (r.heading) { group++; return h('div.rowHead', null, h('b', null, r.heading), r.note ? h('span.sub', null, r.note) : null); }
    const sub = h('span.sub', null, r.sub || '');
    let armed = false;
    const node = h('button.row' + (r.active ? '.active' : ''), {
      onclick: () => {
        if (r.confirm && !armed) { armed = true; sub.textContent = 'Tap again to confirm'; return; }
        if (!r.stay) at.close();
        else if (r.choice) {
          // A choice that keeps the list open shows as the current one in its group straight away.
          list.querySelectorAll('.row.active[data-group="' + node.dataset.group + '"]').forEach((n) => n.classList.remove('active'));
          node.classList.add('active');
        }
        if (r.tap) r.tap();
      }
    }, r.img ? h('img', { src: r.img, alt: '' }) : r.color ? h('i.swatch', { style: { background: r.color } }) : icon(r.icon || 'list'), h('div', null, h('span', null, r.title), sub));
    // choice: 'name' shares one highlight with every row of that name, whatever group it is in.
    node.dataset.group = typeof r.choice === 'string' ? r.choice : group;
    return node;
  }));
}

// A layer over whatever sheet is showing; closing it returns to that sheet. With no sheet showing it is the sheet itself.
// Sheets float as a card over the tiles; full: true covers the whole panel instead (camera walls, big tiles).
function sheetLayer(full) {
  const sheet = $('sheet');
  if (sheet.hidden) { sheet.replaceChildren(); sheet.classList.remove('wide'); sheet.classList.toggle('full', !!full); sheet.hidden = false; return { node: sheet, close: closeSheet }; }
  const wasFull = sheet.classList.contains('full');
  if (full) sheet.classList.add('full');
  // In a card the layer takes the card's place, so the card fits whatever it shows.
  const flow = !sheet.classList.contains('full');
  const under = [...sheet.children].filter((n) => n.style.visibility !== 'hidden' && n.style.display !== 'none');
  under.forEach((n) => { if (flow) n.style.display = 'none'; else n.style.visibility = 'hidden'; });
  const layer = h('div.sheetLayer');
  sheet.append(layer);
  return { node: layer, close: () => {
    layer.querySelectorAll('video').forEach((v) => v.pause());
    layer.remove();
    under.forEach((n) => { n.style.visibility = ''; n.style.display = ''; });
    sheet.classList.toggle('full', wasFull);
  } };
}

function closeSheet() {
  $('sheet').querySelectorAll('video').forEach((v) => v.pause());
  $('sheet').hidden = true;
}

// A video or picture in a pop-up. src: an address, or a path on the companion like /media/clip?t=...
// buttons: [label, onclick] shown beside the title (e.g. open in the browser).
function mediaPopup(title, src, video, buttons) {
  const pop = popup(title, (buttons || []).map(([label, onclick]) => h('button.pill.quiet', { onclick }, label)));
  if (pop.node === $('sheet')) pop.node.classList.add('wide');
  const box = h('div.player');
  const say = (text) => box.replaceChildren(h('p.problem', null, text));
  const failed = (e) => {
    const m = e && e.target && e.target.error;
    panelLog('pop-up ' + (video ? 'video' : 'picture') + ' failed' + (m ? ' (code ' + m.code + ': ' + m.message + ')' : '') + ': ' + String(box.firstChild && box.firstChild.src).slice(0, 80));
    showFailed();
  };
  const showFailed = () => say(video ?'This screen cannot play that video. Use the buttons above to watch it on your PC.' : 'The picture did not load.');
  // src may come later (a copy being made): until then the box shows what is happening.
  const load = (address) => {
    const url = address.startsWith('/') ? API.replace(/\/api$/, '') + address : address;
    box.replaceChildren(video
      ? h('video', { src: url, controls: true, autoplay: true, playsInline: true, preload: 'auto', onerror: failed })
      : h('img', { src: url, alt: '', onerror: failed }));
  };
  if (src) load(src);
  pop.body.append(box);
  return { ...pop, load, say };
}

// Whether this screen plays H.264 video (iCUE's widget engine does not), and AV1 in WebM.
const canPlay = (type) => { try { return document.createElement('video').canPlayType(type) !== ''; } catch (e) { return false; } };
const playsMp4 = canPlay('video/mp4; codecs="avc1.640028"'), playsAv1 = canPlay('video/webm; codecs="av01.0.08M.08"');
setTimeout(() => panelLog('video support: H.264 ' + playsMp4 + ', AV1 ' + playsAv1 + ', VP9 ' + canPlay('video/webm; codecs="vp9"')), 3000);

// Alert sounds: each kind of pop-up can play a sound on the PC (the panel itself has no speaker), chosen under Sounds.
// Only the panel on the Edge asks for them (not the editor in a browser), and the PC plays one key once if two screens ask.
const SOUND_KINDS = [['parcels', 'Parcels'], ['food', 'Food orders'], ['door', 'Doorbell'], ['timer', 'Timers'], ['sports', 'Sports alerts'], ['discord', 'Discord messages and calls']];
const SOUND_CHOICES = [['off', 'Off'], ['chime', 'Chime'], ['bell', 'Bell'], ['doorbell', 'Ding-dong'], ['fanfare', 'Fanfare'], ['pop', 'Pop'], ['alarm', 'Alarm beeps'], ['marimba', 'Marimba'], ['harp', 'Harp sweep'], ['ping', 'Ping'], ['arcade', 'Arcade coin'], ['horn', 'Goal horn'], ['whistle', 'Referee whistle'], ['crowd', 'Crowd cheer'], ['charge', 'Stadium organ'], ['buzzer', 'Final buzzer'], ['sad', 'Sad trombone'], ['windows', 'Windows notification']];
// Sports moments that can each have their own sound; empty means the Sports alerts sound
const SPORT_MOMENTS = [['goal', 'Your side scores'], ['against', 'Other side scores'], ['win', 'Your side wins'], ['loss', 'Your side loses'], ['start', 'Kick-off, lights out'], ['lead', 'Lead change'], ['end', 'Full time, result, flag']];
const soundSettings = () => (S.config && S.config.sounds) || {};
function playSound(name, key, evenHere) {
  if (!name || name === 'off' || (!evenHere && (!inWidget || soundSettings().off))) return;
  const volume = soundSettings().volume == null ? 70 : soundSettings().volume;
  api('do', { service: 'sounds', action: 'play', args: { sound: name, volume, key: key || '' } }).catch(() => {});
}
// fallback: the sound when this kind has not been chosen yet (a sports tile with "Play a sound with alerts" ticked)
function alertSound(kind, key, fallback) {
  playSound(soundSettings()[kind] || fallback || 'off', kind + ':' + (key || ''));
}

// A small card over the tiles for quick controls, closed by tapping outside it.
function popup(title, extra) {
  const at = sheetLayer();
  const body = h('div.popBody');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, title), ...(extra || [])), body);
  return { node: at.node, body, close: at.close };
}

/* ---------- Start ---------- */

function start() {
  document.documentElement.dataset.place = inWidget ? 'widget' : 'editor';
  if (!inWidget) document.title = 'Control Center editor';
  if (standalone) {
    document.title = 'Control Center panel';
    setTimeout(() => toast('Running without iCUE. Turn off iCUE\'s own dashboard on the Edge, or close iCUE, so it is not running underneath this.'), 1500);
  }
  applyTheme();
  layout();
  window.addEventListener('resize', () => {
    if (!S.config) return;
    if (inWidget && slotIsReal()) matchSlot();
    layout();
  });
  startEditing();
  watchSwipes();
  // Tapping beside a pop-up card closes it.
  $('scrim').addEventListener('click', () => { closeSheet(); });
  // Clicks are ignored for a moment after a gesture opens something (see quietClicks).
  document.addEventListener('click', (e) => { if (Date.now() < quietUntil) { e.stopPropagation(); e.preventDefault(); } }, true);
  poll().then(() => { if (S.config && inWidget && slotIsReal() && matchSlot()) layout(); });
}

// Remembers the size of the slot this panel sits in, so the editor can show it exactly.
function matchSlot() {
  const [w, h] = nativeSize(), p = panel();
  if (p.w === w && p.h === h) return false;
  p.w = w; p.h = h;
  save();
  return true;
}

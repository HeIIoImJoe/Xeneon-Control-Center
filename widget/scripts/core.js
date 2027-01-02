// Connection to the companion app, shared state, layout and the reusable touch controls.
const API = 'http://localhost:47820/api';
// ?panel=<name> on the companion's own address: the full-screen window the companion opens on the Xeneon Edge
// when iCUE is not used (companion\Standalone.cs). It behaves exactly like the widget in iCUE.
// ?popout=<tile id>: one tile in a window of its own on a PC screen (companion\PopOut.cs, scripts\popout.js). It reads
// and draws like a panel, but leaves alerts, rules, pages and editing to the panel itself.
const popout = location.port === '47820' && new URLSearchParams(location.search).get('popout') || null;
const standalone = location.port === '47820' && new URLSearchParams(location.search).has('panel') && !popout;
const inWidget = location.port !== '47820' || standalone || !!popout; // otherwise this is the editor page in a browser
// On a screen other than the Xeneon Edge (or in a floating window) the panel takes the window's own shape, in whole cells.
const fitScreen = standalone && new URLSearchParams(location.search).has('fit');
// The panel window the app opens itself (Standalone.cs adds screen=1). The same address opened by hand in a browser
// only shows the panel: it never takes its window size as the screen's, which would make tiles stop fitting on the Edge.
const panelWindow = standalone && new URLSearchParams(location.search).has('screen');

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
  link: 0xE71B, keyboard: 0xE765, legends: 0xE8D2, script: 0xE756, bolt: 0xE945, star: 0xE734, home: 0xE80F, clock: 0xE917, timer: 0xE916, weather: 0xE753,
  camera: 0xE722, video: 0xE714, picture: 0xE91B, mail: 0xE715, calendar: 0xE787, calculator: 0xE8EF, light: 0xEA80, pin: 0xE718, flag: 0xE7C1, shop: 0xE719,
  bell: 0xEA8F, full: 0xE740, shrink: 0xE73F, add: 0xE710, remove: 0xE738, trash: 0xE74D, edit: 0xE70F, copy: 0xE8C8, settings: 0xE713, palette: 0xE790, back: 0xE72B, close: 0xE711, check: 0xE73E, more: 0xE712, undo: 0xE7A7, plug: 0xE703, rule: 0xE945, download: 0xE896, upload: 0xE898,
  printer: 0xE749, mouse: 0xE962, shield: 0xEA18, parcel: 0xE7B8, stop: 0xE71A, layers: 0xE81E, warning: 0xE7BA, contrast: 0xE7A1, open: 0xE8A7, down: 0xE70D, chart: 0xE9D2, sort: 0xE8CB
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
// Pairing (companion\Pairing.cs): this screen asks, the PC shows a code in a window, and the code is typed here.
const pairing = { id: '', digits: 8, typed: '', note: '', error: '', paused: false };

async function pairStep() {
  try {
    if (!pairing.id) {
      if (pairing.paused) return; // a request ended (cancelled on the PC, too many tries): ask again only on a tap
      // pad=1: this screen can type a code. Older widgets, which cannot, are told to update instead (companion\Pairing.cs).
      const r = await fetch(API + '/pair/start?pad=1', { method: 'POST' });
      const data = await r.json();
      if (!r.ok) { Object.assign(pairing, { error: data.error || 'Your PC did not accept the request.', wantFile: false }); return pairPadDraw(); }
      Object.assign(pairing, { id: data.id, digits: data.digits || 8, typed: '', note: '', error: '' });
      if (pairing.wantFile) { pairing.wantFile = false; return pairShowFile(); }
      return pairPadDraw();
    }
    const data = await (await fetch(API + '/pair/check?id=' + encodeURIComponent(pairing.id))).json();
    if (data.status === 'gone') pairEnded('That request ended (cancelled or timed out on your PC).');
  } catch (e) { /* the companion is restarting; try again shortly */ }
}

// The widget file in the app's folder is set up for this PC and connects by itself. Only while a request is open, so
// a page cannot open folders on the PC at will.
async function pairShowFile() {
  if (!pairing.id) { Object.assign(pairing, { wantFile: true, paused: false, note: '', error: '' }); pairPadDraw(); return pollSoon(); } // after a new request

  try {
    const r = await fetch(API + '/pair/show-file', { method: 'POST', body: JSON.stringify({ id: pairing.id }) });
    pairing.note = r.ok ? 'The folder is open on your PC, with the file selected.' : 'Wait a moment, then tap Show me the file again.';
  } catch (e) { pairing.note = 'Could not reach your PC. Try again.'; }
  pairPadDraw();
}

function pairEnded(note) {
  Object.assign(pairing, { id: '', typed: '', note, paused: true });
  pairPadDraw();
}

// The typed code goes to the PC: right gives this screen the key; wrong leaves fewer tries.
async function pairSend() {
  if (!pairing.id || pairing.typed.length !== pairing.digits) return;
  const code = pairing.typed;
  pairing.typed = '';
  try {
    const r = await fetch(API + '/pair/answer', { method: 'POST', body: JSON.stringify({ id: pairing.id, code }) });
    const data = await r.json();
    if (data.status === 'allowed') {
      localStorage.setItem(KEY_STORE, data.key);
      window.CC_KEY = data.key;
      Object.assign(pairing, { id: '', typed: '', note: '', error: '' });
      pollSoon();
      return;
    }
    if (data.status === 'wrong') pairing.note = 'That is not the code. ' + data.left + (data.left === 1 ? ' try' : ' tries') + ' left.';
    else return pairEnded(data.error || 'That request ended (cancelled or timed out on your PC).');
  } catch (e) { pairing.note = 'Could not reach your PC. Try again.'; }
  pairPadDraw();
}

// The number pad, big enough for a finger on the Xeneon Edge. It is drawn once and updated in place, so the panel's
// redraws never swallow a tap.
// It covers the whole window, over any wallpaper, whatever the panel's size or shape.
function pairPad() {
  const key = (label, act, cls) => h('button.pairKey' + (cls || ''), { onclick: act }, label);
  const type = (d) => () => { if (pairing.typed.length < pairing.digits) { pairing.typed += d; pairing.note = ''; pairPadDraw(); if (pairing.typed.length === pairing.digits) pairSend(); } };
  const steps = (...lines) => h('ol.pairSteps', null, ...lines.map((line) => h('li', null, line)));
  // A widget copied into iCUE (not a page from the companion) can be swapped for the app's own file, which needs no code.
  const fromFile = location.port !== '47820';
  return h('div', { id: 'pairScreen' }, h('div.pairCard', null,
    h('div.pairText', null,
      h('b.pairTitle', null, 'Connect this screen to your PC'),
      steps("A code window has opened on your PC's main screen.", 'Type its 8 digits here.'),
      h('strong.pairCode'), h('span.pairNote'),
      h('button.pairAgain', { onclick: () => { Object.assign(pairing, { paused: false, note: '', error: '' }); pairPadDraw(); pollSoon(); } }, 'Ask for a new code'),
      fromFile ? h('div.pairInstall', null,
        h('b', null, 'Or use the widget made for this PC. It connects without a code:'),
        steps('Tap Show me the file. Its folder opens on your PC.', 'In iCUE, import Control Center.icuewidget and choose Replace.'),
        h('button.pairShow', { onclick: pairShowFile }, 'Show me the file')) : ''),
    h('div.pairKeys', null, ...'123456789'.split('').map((d) => key(d, type(d))),
      key('Clear', () => { pairing.typed = ''; pairPadDraw(); }, '.small'), key('0', type('0')),
      key('Back', () => { pairing.typed = pairing.typed.slice(0, -1); pairPadDraw(); }, '.small'))));
}
function pairPadDraw() {
  const pad = $('pairScreen');
  if (!pad) return;
  const open = !!pairing.id; // a code window is showing on the PC
  const shown = (pairing.typed + '-'.repeat(pairing.digits)).slice(0, pairing.digits);
  pad.querySelector('.pairCode').textContent = shown.slice(0, 4) + ' ' + shown.slice(4);
  pad.querySelector('.pairNote').textContent = open ? pairing.note : pairing.note || pairing.error || 'Asking your PC for a code...';
  pad.querySelector('.pairNote').classList.toggle('alone', !open);
  for (const n of [pad.querySelector('.pairText > .pairSteps'), pad.querySelector('.pairCode'), pad.querySelector('.pairKeys')]) n.hidden = !open;
  pad.querySelector('.pairAgain').hidden = !pairing.paused;
}
// A keyboard works too, where there is one.
document.addEventListener('keydown', (e) => {
  if (!$('pairScreen') || !pairing.id) return;
  if (/^[0-9]$/.test(e.key) && pairing.typed.length < pairing.digits) { pairing.typed += e.key; pairPadDraw(); if (pairing.typed.length === pairing.digits) pairSend(); }
  else if (e.key === 'Backspace') { pairing.typed = pairing.typed.slice(0, -1); pairPadDraw(); }
});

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
  const ask = inlineAsk;
  try {
    const { result } = await api('do', { service, action, args: args || {} });
    pollSoon();
    return result === undefined ? null : result;
  } catch (e) {
    if (ask) { ask.why = e instanceof TypeError ? 'The companion app is not running.' : e.message; return; } // said in the tile's own list
    toast(e instanceof TypeError ? 'The companion app is not running.' : e.message);
    if (ffmpegNeeded(e.message)) ffmpegPopup(e.message);
  }
}

/* ---------- Install FFmpeg extension: one tap fetches the converter (companion\FfmpegSetup.cs) ---------- */
// Moving keyboard skins from wallpapers, video stills and clips the panel can play need FFmpeg. It is not shipped with the app;
// one pinned build is downloaded on request and checked before it is used.
const ffmpegNeeded = (text) => /\(ffmpeg|ffmpeg\)|converter/i.test(String(text || '')) && /not set up|needs/i.test(String(text || ''));
function ffmpegOffer(after) {
  const what = 'Moving skins from wallpapers, video stills and clip playback on this screen need FFmpeg. One tap downloads it to this app (about 114 MB: the FFmpeg 9.1 essentials build from gyan.dev, downloaded from its GitHub page and checked before it is used).';
  const note = h('span.sub', { style: { whiteSpace: 'normal' } }, what);
  const btn = h('button.pill', null, 'Install FFmpeg extension');
  btn.onclick = async () => {
    btn.disabled = true;
    await act('wallpapers', 'ffmpegInstall');
    while (box.isConnected) {
      const r = await act('wallpapers', 'ffmpegState');
      const s = (r && r.setup) || {};
      if (s.state === 'downloading') note.textContent = 'Downloading FFmpeg: ' + Math.round((s.progress || 0) * 100) + '%';
      else if (s.state === 'installing') note.textContent = s.note || 'Unpacking FFmpeg...';
      else if (s.state === 'done' || (r && r.ready)) { note.textContent = s.note || 'FFmpeg is installed.'; btn.hidden = true; if (after) after(); return; }
      else if (s.state === 'failed') { note.textContent = s.note || 'Installing FFmpeg did not finish.'; btn.textContent = 'Try again'; btn.disabled = false; return; }
      await new Promise((ok) => setTimeout(ok, 1000));
    }
  };
  const box = h('div.ffOffer', { style: { display: 'flex', gap: '0.8em', alignItems: 'center', flexWrap: 'wrap' } }, btn, note);
  return box;
}
function ffmpegPopup(why) {
  const pop = popup('Install FFmpeg extension');
  pop.body.append(h('p.sub', { style: { whiteSpace: 'normal' } }, why), ffmpegOffer());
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
let drawn = new Set(); // what the last drawing of the tiles read
let asked = null; // the services named in the last ask (null: none yet, which asks for them all)
const READINGS = ['system', 'hardware', 'sensors'];
// Only ever shown, never a pop-up or a sound: these rest while nobody can see the panel.
const RESTS = new Set([...READINGS, 'audio', 'sonar', 'display', 'network']);
function watched(data) {
  return new Proxy(data, { get(t, k) { if (watching && typeof k === 'string' && k in t) SEEN.add(k); return t[k]; } });
}
function watch(fn) { watching++; try { return fn(); } finally { watching--; } }
function unwatched(fn) { const was = watching; watching = 0; try { return fn(); } finally { watching = was; } }

// Readings needed whatever page shows: a switched-on rule watches one, a graph on another page keeps its last minute and
// hour, or a plugin may read them. The ping, which asks the internet, only while something shows it, graphs it or watches it.
const readingRules = () => (popout ? [] : ((S.config && S.config.rules) || []).filter((r) => r.on && r.when !== 'foreground' && r.when !== 'event' && r.metric));
const pluginReads = () => typeof pluginMay === 'function' && unwatched(() => pluginList().some((p) => pluginMay(p.id, 'metrics:read')));
function keptServices() {
  if (!inWidget) return [...READINGS, 'ping']; // the editor's pickers list every reading
  const panels = (S.config && S.config.panels) || {}, rules = readingRules();
  const names = new Set([S.panel, S.home, ...(popout ? [] : ((S.config && S.config.rules) || []).filter((r) => r.on && r.when === 'foreground').map((r) => r.panel))]);
  const tiles = [...names].flatMap((n) => (panels[n] && panels[n].tiles) || []).filter((t) => !popout || t.id === popout);
  const bar = !popout && panel() && panel().bar && panel().bar.on ? panel().bar.parts || [] : [];
  const all = unwatched(metrics), plugins = pluginReads();
  // A gauge with no fixed top is drawn against its own last minute, so that is kept too.
  const past = (t) => t.type === 'sensor' && (t.style === 'graph' || (!!t.style && t.style !== 'number' && (t.ids || []).some((id) => all[id] && !all[id].max)));
  const kept = tiles.some(past) || rules.length || plugins ? [...READINGS] : [];
  if (typeof happensNeeds === 'function') kept.push(...unwatched(happensNeeds)); // what "When this happens" rules watch (happens.js)
  if (plugins || rules.some((r) => r.metric === 'ping') || bar.some((x) => (x.kind === 'network' && !x.noPing) || x.metric === 'ping')
    || tiles.some((t) => (t.ids || []).includes('ping') && (popout || onScreen(t) || past(t)))) kept.push('system', 'ping');
  return kept;
}
// Something new came on screen (a page, a sheet): the companion hears it now rather than at the next ask, up to 1.5 seconds away.
function wantNow(names) {
  if (!asked || !S.online) return;
  names.forEach((k) => asked.add(k));
  api('state?want=' + encodeURIComponent([...asked].join(','))).catch(() => {});
}
// A check that breaks is written down once and stops only itself: it must not read as "the PC is not answering".
const broken = new Set();
function safely(fn) {
  try { return fn(); } catch (e) { const k = String(e && e.stack || e).slice(0, 300); if (!broken.has(k)) { broken.add(k); console.error(e); } }
}
// Whether a reply holds news the tiles should show at once. The rest waits for the redraw at the next full second: this PC's
// readings and a song's position, which change every second, and services no tile here shows.
function newsFor(changed, was, now) {
  if (!inWidget || !changed) return true; // the editor, or a companion that does not say
  const song = (x) => JSON.stringify({ ...x, position: 0 });
  return changed.some((k) => drawn.has(k) && !READINGS.includes(k) && (!/^(media|ytm|spotify)$/.test(k) || song(was[k]) !== song(now[k])));
}
// Every tile is drawn again at each full second, which is also what moves the clocks on. Nothing while nobody can see it.
let draws = 0;
(function eachSecond() {
  setTimeout(eachSecond, 1005 - (Date.now() % 1000));
  if (S.config && S.online && panelQuiet !== 'unseen') update();
})();

async function poll() {
  clearTimeout(pollTimer);
  if (polling) return;
  polling = true;
  const started = Date.now();
  try {
    // The companion holds the request until something changes (at most 1.5 seconds).
    // Tell the companion which services this screen showed since the last ask, so the rest can rest.
    const again = S.online && S.data.version !== undefined, unseen = panelQuiet === 'unseen';
    const names = new Set([...SEEN, ...[...drawn].filter((k) => !unseen || !RESTS.has(k)), ...(S.config ? keptServices() : []), ...sheetService()]);
    SEEN.clear();
    // Naming none is an answer too: a page of clocks needs nothing read.
    const want = names.size || again ? 'want=' + encodeURIComponent([...names].join(',')) : '';
    asked = want ? names : null;
    const data = await api(again ? 'state?after=' + S.data.version + '&' + want : 'state' + (want ? '?' + want : ''));
    if (!asked) asked = new Set(Object.keys(data));
    const was = S.data, drew = draws;
    S.data = watched(data);
    if ((!inWidget || standalone || popout) && S.pages && S.pages !== data.pages && !saveTimer) return location.reload();    S.pages = data.pages;
    const wasOffline = !S.online;
    S.online = true;
    if (!S.config) await loadConfig();
    else if (data.rev !== S.rev && !saveTimer && !S.dragging) { await loadConfig(); safely(configReplaced); }
    else if (wasOffline) safely(layout);
    // Graphs keep one reading per second however often changes arrive.
    if (Date.now() - recordedAt >= 950) { recordedAt = Date.now(); safely(recordHistory); }
    if (((was.foreground || {}).locked || false) !== ((data.foreground || {}).locked || false)) safely(applyQuiet);
    if (draws === drew && panelQuiet !== 'unseen' && newsFor(data.changed, was, data)) safely(update);
    safely(sheetFresh);
    if (typeof checkPopouts === 'function') safely(checkPopouts); // a tile popped out or put back (popout.js)
    if (!popout) { // a pop-out window leaves these to the panel, so nothing shows or sounds twice
      safely(() => watch(runRules)); // rules watch readings whatever page is showing
      safely(() => checkHappens()); // and what they wait for (happens.js)
      safely(() => holdTick());
      // Looked up by name each time and each on its own, so one that breaks leaves the others and the panel working.
      safely(() => checkDoorbell());
      safely(() => checkDiscordNotes());
      safely(() => checkDiscordCalls());
      safely(() => checkNoteAlarms());
      safely(() => checkTimers());
      if (typeof checkFood === 'function') safely(() => checkFood());
      if (typeof checkParcels === 'function') safely(() => checkParcels());
      if (typeof checkUpdate === 'function') safely(() => checkUpdate());
    }
  } catch (e) {
    const unpaired = e.status === 401 && inWidget;
    if (unpaired) {
      if (localStorage.getItem(KEY_STORE) === window.CC_KEY && window.CC_KEY) localStorage.removeItem(KEY_STORE); // the PC's key changed
      await pairStep();
    }
    const problem = unpaired ? 'pair' // the connect card shows why, when the PC refused (companion\Pairing.cs)
      : e instanceof TypeError ? 'Start TileDock on your PC. This panel reconnects by itself.' : e.message;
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
  migrateBar(S.config); // bar.js: the top bar pill tile and tiles in the bar become the bar's setting
  ensurePanel();
  applyFit();
  applyTheme();
  layout();
}

function setPanel(name) {
  S.home = name; // the panel this screen was set to show (app rules may show another for a while)
  if (name === S.panel) return;
  S.panel = name;
  S.folder = null;
  if (S.config) { ensurePanel(); layout(); }
}

const panel = () => S.config.panels[S.panel];

function ensurePanel() {
  if (popout || panel()) return; // a pop-out never brings back a panel that was removed
  // A new panel on a screen of its own (not an iCUE widget) gets cells sized to that screen, as "Fit to this screen".
  S.config.panels[S.panel] = { w: 2536, h: 696, tiles: [], ...(standalone && !fitScreen ? { fit: true, fitted: true } : {}) };
  if (inWidget && slotIsReal()) [panel().w, panel().h] = nativeSize();
  // Bigger cells hold fewer tiles: the suggested ones that do not fit go on further pages rather than being left out.
  panel().tiles = defaultTiles(gridSize(), !!panel().fit);
  if (panel().fit) reflowPages(panel());
  save();
}

// "Fit to this screen", or back to the usual size (editor, Panels): the screen showing the panel takes it up once.
// Its cells change, so tiles that no longer fit their page move on to pages after it, and none is lost.
function applyFit() {
  const p = panel();
  if (!p || !inWidget || !slotIsReal() || !!p.fit === !!p.fitted || (S.home && S.panel !== S.home)) return false;
  if (p.fit) p.fitted = true; else delete p.fitted;
  matchSlot();
  reflowPages(p);
  save();
  return true;
}
function reflowPages(p) {
  const size = { cols: Math.round(p.w / CELL), rows: Math.round(p.h / CELL) };
  const top = p.tiles.filter((t) => !t.parent && !t.bar);
  const pages = Math.max(1, p.pages || 1);
  let carry = [], n = 0;
  for (; n < 99 && (n < pages || carry.length); n++) {
    // This page's own tiles keep their places where they can; ones carried over take whatever room is left.
    const here = top.filter((t) => (t.page || 0) === n).concat(carry.map((t) => ({ ...t, x: null })));
    const spots = place(here, size, []), byId = new Map(top.map((t) => [t.id, t]));
    carry = [];
    for (const { id } of here) {
      const t = byId.get(id);
      if (!spots[id]) { carry.push(t); continue; }
      t.x = spots[id].x; t.y = spots[id].y;
      if (n) t.page = n; else delete t.page;
    }
  }
  if (n > pages) p.pages = n;
}

let saveTimer = 0, saving = Promise.resolve();
function save() {
  if (S.editing && S.saved) S.saved = JSON.stringify(S.config); // what the next Undo step goes back to
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // One save at a time, each saying which version it was based on.
    saving = saving.catch(() => {}).then(async () => { // a reload that failed must not stop later saves
      try { S.rev = (await api('config?base=' + S.rev, S.config)).rev; saveTimer = 0; }
      catch (e) {
        saveTimer = 0;
        if (e.status !== 409) return toast('Could not save: ' + e.message);
        // Another screen changed the layout first: take theirs rather than overwrite it.
        try { await loadConfig(); } catch (x) { return toast('The layout was changed on another screen. It is read again as soon as the app answers.'); } // poll() does that
        toast('The layout was changed on another screen, so this one was reloaded.');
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
    ...(local.length ? local : S.data.sensors || []),
    // Nanoleaf power use, the total and each light; ones Nanoleaf only estimates say "(estimated)" (lights.js).
    ...(typeof nanoleafPower === 'function' ? nanoleafPower() : []),
    // Home Assistant sensors (hass.js) and OBS's stats (obs.js), so rules and gauges can use them.
    // Both send their news by themselves once connected, so they count as shown only where one of their readings is.
    ...(typeof hassMetrics === 'function' ? (readingUsed('hass:') ? hassMetrics() : unwatched(hassMetrics)) : []),
    ...(typeof obsMetrics === 'function' ? (readingUsed('obs:') ? obsMetrics() : unwatched(obsMetrics)) : [])]) {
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

// Whether a tile, bar part, rule or plugin uses readings whose id starts so.
function readingUsed(start) {
  if (!inWidget) return true;
  const uses = (id) => typeof id === 'string' && id.startsWith(start), c = S.config || {};
  const walk = (t) => (t.ids || []).some(uses) || uses(t.metric) || (t.tiles || []).some(walk);
  return Object.values(c.panels || {}).some((p) => (p.tiles || []).some(walk) || ((p.bar && p.bar.parts) || []).some(walk)) || (c.rules || []).some((r) => uses(r.metric)) || pluginReads();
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

S.hour = {};
function recordHistory() {
  // Readings nobody asked for are left as they last were: a graph must not draw them as a flat line.
  const live = !asked || READINGS.some((k) => asked.has(k));
  for (const m of Object.values(metrics())) {
    if (!live && !/^(icue|hass|obs|nl):/.test(m.id)) continue;
    const list = S.history[m.id] || (S.history[m.id] = []);
    list.push(m.value);
    if (list.length > 60) list.shift();
    // The last hour too, thinned to the average of each half minute, for graphs that look further back.
    const long = S.hour[m.id] || (S.hour[m.id] = { list: [], sum: 0, n: 0, from: Date.now() });
    long.sum += m.value; long.n++;
    if (Date.now() - long.from >= 30000) { long.list.push(long.sum / long.n); if (long.list.length > 120) long.list.shift(); long.sum = long.n = 0; long.from = Date.now(); }
  }
}

/* ---------- Rules ---------- */

const ruleState = {};
function runRules() {
  // While editing, app rules wait; the app in front is looked at afresh once editing ends.
  if (!inWidget || S.editing || !slotIsReal()) { appRule.app = null; return; }
  runAppRules();
  const rules = readingRules();
  if (!rules.length) return; // no reading is watched, so none is asked for
  const all = metrics();
  for (const rule of rules) {
    const m = all[rule.metric];
    if (!m) continue;
    const met = rule.op === 'below' ? m.value < rule.value : m.value > rule.value;
    if (met && ruleState[rule.id] === false) runSteps(rule.steps || [], { rule: rule.id, cooldown: rule.cooldown || 60 });
    ruleState[rule.id] = met;
  }
}

// App rules: { when: 'foreground', app, panel, show: 'page:2' or 'folder:<id>', back, everywhere }. When that app comes to the
// front this screen shows the page or folder, and goes back to where it was when the app leaves the front (unless back is false).
// Only the latest app counts, so the most recent match wins; the place to go back to is the one from before the first match.
const appRule = { active: null, shown: null, before: null, app: null };
const appName = (s) => String(s || '').trim().replace(/\.exe$/i, '').toLowerCase();
const viewNow = () => ({ panel: S.panel, page: S.page, folder: S.folder });
const sameView = (a, b) => !!a && !!b && a.panel === b.panel && a.page === b.page && (a.folder || null) === (b.folder || null);

function showView(v) {
  if (!S.config.panels[v.panel]) return false;
  if (v.folder && !S.config.panels[v.panel].tiles.some((t) => t.id === v.folder && t.type === 'folder')) return false;
  const turn = v.panel === S.panel && v.page !== S.page ? (v.page > S.page ? 1 : -1) : 0;
  S.panel = v.panel;
  S.pageOf = v.panel; // a page chosen by a rule is not remembered as this screen's own
  S.page = v.page;
  S.folder = v.folder || null;
  S.selected = null;
  layout();
  if (turn) { const g = $('grid'); g.classList.remove('edgeLeft', 'edgeRight', 'fromLeft', 'fromRight'); void g.offsetWidth; g.classList.add(turn > 0 ? 'fromRight' : 'fromLeft'); }
  return true;
}

function runAppRules() {
  const fg = S.data.foreground;
  const now = appName(fg && fg.app);
  if (!fg || now === appRule.app) return;
  appRule.app = now;
  const home = S.home || S.panel;
  const rule = (S.config.rules || []).filter((r) => r.on && r.when === 'foreground' && appName(r.app) && appName(r.app) === now
    && (r.everywhere || (r.panel || home) === home)).pop();
  if (rule) {
    const [kind, value] = String(rule.show || 'page:0').split(':');
    const target = { panel: rule.panel || home, page: kind === 'page' ? Number(value) || 0 : 0, folder: kind === 'folder' ? value : null };
    // A folder opens on the page it sits on.
    if (target.folder) { const f = ((S.config.panels[target.panel] || {}).tiles || []).find((t) => t.id === target.folder); target.page = (f && f.page) || 0; }
    if (!S.config.panels[target.panel]) return;
    target.page = clamp(target.page, 0, Math.max(1, S.config.panels[target.panel].pages || 1) - 1);
    // Someone moved on since the last rule: what they chose is the place to go back to now.
    if (!appRule.active || !sameView(viewNow(), appRule.shown)) appRule.before = viewNow();
    if (!sameView(viewNow(), target) && !showView(target)) return;
    appRule.active = rule.id;
    appRule.shown = viewNow();
    // Not going back: a plain move, so a later rule returns here.
    if (rule.back === false) appRule.active = appRule.shown = appRule.before = null;
    return;
  }
  if (!appRule.active) return;
  // The app left the front: back to where this screen was, if it still shows what the rule put up.
  if (appRule.before && sameView(viewNow(), appRule.shown) && !S.editing) showView(appRule.before);
  appRule.active = appRule.shown = appRule.before = null;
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
  const vars = { bg: t.bg, tile: t.tile, text: t.text, accent: t.accent, ink: inkOn(t.accent), opacity: t.opacity + '%', 'bg-opacity': (t.image || t.video || t.picSlot || t.wall ? 100 : t.bgOpacity) + '%', picture: (t.image || t.video || t.picSlot || t.wall ? t.picture : t.bgOpacity) + '%', gap: t.gap + 'px', radius: t.radius + 'px', scale: t.scale / 100, font: '"' + t.font + '"' };
  for (const [name, value] of Object.entries(vars)) root.setProperty('--' + name, value);
  document.documentElement.dataset.mode = t.mode;
  document.documentElement.dataset.depth = t.depth;
  // A picture from the library (fetched with the key, like the video), or one kept in the layout by earlier versions.
  // A Wallpaper Engine wallpaper (wallpapers.js) takes the place of the library's picture or video.
  const wallVideo = typeof backdropWall === 'function' ? backdropWall(t.wall || null) : '';
  if (popout) { backdropPicture(''); backdropVideo(''); } // a pop-out shows its tile only: no wallpaper to draw
  else if (t.wall) { backdropPicture(''); $('backdrop').style.backgroundImage = ''; backdropVideo(wallVideo); }
  else {
    if (t.picSlot) backdropPicture(t.picSlot + '-' + (t.picAt || 1));
    else { backdropPicture(''); $('backdrop').style.backgroundImage = t.image ? 'url("' + t.image + '")' : ''; }
    backdropVideo(t.video ? (t.videoSlot || 'v1') + '-' + (t.videoAt || 1) : '');
  }
  const r = document.documentElement;
  r.style.setProperty('--blur', (t.blur || 0) + 'px');
  r.style.setProperty('--blur-scale', 1 + (t.blur || 0) / 250);
  r.toggleAttribute('data-blur', (Number(t.blur) || 0) > 0);
  r.toggleAttribute('data-glow', !!t.glow);
  r.toggleAttribute('data-gradient', !!t.gradient);
  r.toggleAttribute('data-calm', !!t.calm);
  if (t.sheet) r.dataset.sheet = t.sheet; else delete r.dataset.sheet; // the menus' background (main.css)
  if (typeof applyStyle === 'function') applyStyle(t); // theme packs (themes.js)
}

// A looping, muted video behind the tiles. It is fetched once with the key (as every picture from the companion is,
// since iCUE's browser will not load the companion's addresses directly) and played from memory, so nothing
// downloads again and redrawing tiles or saving the layout never restarts it. The element is made once.
let videoWant = '';
async function backdropVideo(version) {
  let v = $('backdropVideo');
  videoWant = version;
  if (!version) { if (v) { URL.revokeObjectURL(v.dataset.frozen || v.src); v.removeAttribute('src'); v.load(); v.remove(); } return; }
  if (v && v.dataset.version === version) return;
  if (!v) {
    // No autoplay: it is started below, and only when nothing holds it still.
    v = h('video', { id: 'backdropVideo', loop: true, playsInline: true, preload: 'auto', disablePictureInPicture: true, 'aria-hidden': 'true' });
    v.muted = true;
    v.addEventListener('error', () => {
      const code = v.error && v.error.code;
      panelLog('background video error ' + code + ' ' + ((v.error && v.error.message) || ''));
      // A Wallpaper Engine video this screen cannot play gets a WebM copy made (wallpapers.js).
      if (code === 4 && String(v.dataset.version).startsWith('w|') && typeof wallVideoFailed === 'function') { wallVideoFailed(); return; }
      if (code === 4) toast('This screen cannot play that video. Choose it again in the editor so it is converted to WebM.');
    });
    v.addEventListener('loadedmetadata', () => { if (typeof wpPlaceBackdrop === 'function') wpPlaceBackdrop(); });
    v.addEventListener('playing', () => { if (!v.dataset.told) { v.dataset.told = 1; panelLog('background video playing ' + v.videoWidth + 'x' + v.videoHeight); } });
    // Kept going if something pauses it (a sleeping screen waking, for one), unless a tile's video has the screen.
    v.addEventListener('pause', () => { if (v.isConnected && v.src && !document.hidden && !backdropHeld()) v.play().catch(() => {}); });
    $('backdrop').append(v);
  }
  v.dataset.version = version;
  for (let tries = 0; tries < 4; tries++) {
    try {
      const [slot, at] = version.split('-');
      const url = version.startsWith('w|') ? wpVideoUrl(version) : API.replace(/\/api$/, '') + '/media/background?slot=' + slot + '&v=' + at;
      const r = await fetch(url, { headers: { 'X-Key': window.CC_KEY || '' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const blob = await r.blob();
      if (videoWant !== version) return; // changed again while this one loaded
      const old = v.dataset.frozen || v.src; // a held one keeps its address aside (freezeBackdrop)
      delete v.dataset.frozen; delete v.dataset.frozenAt; v.removeAttribute('poster');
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
const backdropHeld = () => { for (const el of backdropHolders) if (!el.isConnected || el.paused || el.offsetParent === null) backdropHolders.delete(el); return backdropHolders.size > 0 || !!panelQuiet; };
function holdBackdrop(el, on) {
  if (on) backdropHolders.add(el); else backdropHolders.delete(el);
  applyBackdropHold();
}
// Quiet: nobody can see the panel (the screensaver is over it, the PC is locked) or a full-screen game is in front. A moving
// background, or anything that animates without end, keeps the GPU drawing the whole screen 30 to 60 times a second, so
// meanwhile the background video holds still on its frame and endless animations pause where they are: all of them when
// nobody can see, only the decorative ones (weather skies, the ISS glow, map pulses, sports and delivery art) in a game,
// where the panel is still used. Readings, tickers and everything else carry on, and it all moves again when that ends.
let panelQuiet = '';
const quietPaused = new Set();
const QUIET_GAME = new Set(['skySpin', 'skyDrift', 'skyDriftB', 'skyDriftC', 'skyMist', 'skyRain', 'skySnow', 'skyTwinkle', 'skyFlash',
  'iss-breathe', 'ww-pulse', 'qu-pulse', 'spBob', 'spDrift', 'spGlow', 'foodRide', 'parcelRoll']);
// A CSS animation is held with the element's own animation-play-state rather than pause(): once script has paused or
// played a CSS animation its stylesheet's play state (a ticker holding still on hover) would be ignored for good.
const quietEls = new Map();
function quietPause(a) {
  const el = a.effect && a.effect.target;
  if (typeof CSSAnimation !== 'undefined' && a instanceof CSSAnimation && el && el.style && !a.effect.pseudoElement) {
    if (!quietEls.has(el)) quietEls.set(el, el.style.animationPlayState);
    el.style.animationPlayState = 'paused';
  } else a.pause();
  quietPaused.add(a);
}
function quietResume(a) {
  quietPaused.delete(a);
  const el = a.effect && a.effect.target;
  if (el && quietEls.has(el)) {
    el.style.animationPlayState = quietEls.get(el);
    quietEls.delete(el);
    for (const b of [...quietPaused]) if (b.effect && b.effect.target === el) quietPaused.delete(b); // moving again too; paused again below if they should be
  } else { try { if (a.playState === 'paused') a.play(); } catch (e) {} }
}
function applyQuiet() {
  const fg = S.data && S.data.foreground;
  const now = document.documentElement.hasAttribute('data-idle') || (fg && fg.locked) ? 'unseen' : fg && fg.game ? 'game' : '';
  if (now !== panelQuiet) {
    // Lifted, or eased from unseen to game: whatever should move again carries on from where it stopped.
    for (const a of [...quietPaused]) if (!now || (now === 'game' && !QUIET_GAME.has(a.animationName))) quietResume(a);
    const back = panelQuiet === 'unseen';
    panelQuiet = now;
    document.documentElement.toggleAttribute('data-quiet', !!now);
    if (back && S.config && S.online) update(); // on show again: what changed meanwhile, at once
  }
  if (now) for (const a of document.getAnimations()) {
    if (a.playState !== 'running' || quietPaused.has(a)) continue;
    const timing = a.effect && a.effect.getTiming ? a.effect.getTiming() : null, el = a.effect && a.effect.target;
    if (!timing || timing.iterations !== Infinity || (el && el.closest && el.closest('#idle'))) continue; // the screensaver is meant to move
    if (now === 'game' && !QUIET_GAME.has(a.animationName)) continue;
    quietPause(a);
  }
  for (const a of quietPaused) if (!a.effect || !a.effect.target || !a.effect.target.isConnected) quietPaused.delete(a);
  for (const el of quietEls.keys()) if (!el.isConnected) quietEls.delete(el);
}
// While quiet the background video does not just pause: the frame on show becomes its poster (drawn in the same place)
// and the video lets go of its decoder and frame buffers, memory and graphics time a game can use. It carries on from
// the same moment when quiet ends.
function freezeBackdrop(v, on) {
  if (on) {
    if (v.dataset.frozen || !v.src || !v.videoWidth) return;
    try {
      const c = document.createElement('canvas');
      c.width = v.videoWidth; c.height = v.videoHeight;
      c.getContext('2d').drawImage(v, 0, 0);
      v.poster = c.toDataURL('image/jpeg', 0.92);
    } catch (e) { return; } // no still to show: it only pauses
    v.dataset.frozen = v.src;
    v.dataset.frozenAt = v.currentTime;
    v.pause();
    v.removeAttribute('src');
    v.load();
  } else if (v.dataset.frozen) {
    const src = v.dataset.frozen, at = Number(v.dataset.frozenAt) || 0;
    delete v.dataset.frozen; delete v.dataset.frozenAt;
    v.addEventListener('playing', () => { if (!v.dataset.frozen) v.removeAttribute('poster'); }, { once: true });
    v.src = src;
    v.currentTime = at;
    if (!backdropHeld()) v.play().catch(() => {}); // a tile video holding the screen keeps it still
  }
}
function applyBackdropHold() {
  applyQuiet();
  const v = $('backdropVideo');
  if (v) freezeBackdrop(v, !!panelQuiet);
  if (!v || !v.src) return;
  if (backdropHeld()) { if (!v.paused) v.pause(); } else if (v.paused && !document.hidden) v.play().catch(() => {});
}
new MutationObserver(() => applyQuiet()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-idle'] });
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
  delete t.wall; // a Wallpaper Engine wallpaper (wallpapers.js)
  if (!item) { delete t.video; delete t.picSlot; }
  else if (item.slot[0] === 'v') { t.video = item.name || 'Video'; t.videoSlot = item.slot; t.videoAt = item.at; delete t.picSlot; }
  else { t.picSlot = item.slot; t.picAt = item.at; delete t.video; }
  commit();
}

/* ---------- Slot size and grid ---------- */

const SLOTS = [[840, 344], [840, 696], [1688, 696], [2536, 696], [696, 416], [696, 840], [696, 1688], [696, 2536]];
const CELL = 85;
// The page's size, kept until it changes: many checks after each reading ask for it (slotIsReal), and reading it fresh
// made the browser lay the page out again each time.
let viewSize = null;
const view = () => viewSize || (viewSize = [document.documentElement.clientWidth, document.documentElement.clientHeight]);
addEventListener('resize', () => { viewSize = null; });
new ResizeObserver(() => { viewSize = null; }).observe(document.documentElement);
const slotIsReal = () => !popout && (!standalone || panelWindow) && (fitScreen || view()[0] >= 600); // iCUE also draws small previews

function nativeSize() {
  const [w, h] = view();
  if (fitScreen || (S.config && panel() && panel().fit)) return [Math.max(4, Math.round(w / CELL)) * CELL, Math.max(2, Math.round(h / CELL)) * CELL];
  const score = ([a, b]) => Math.abs(Math.log((a / b) / (w / h))) * 10 + Math.abs(Math.log(a / w));
  return SLOTS.slice().sort((a, b) => score(a) - score(b))[0];
}

// The pages' grid: the panel's cells. The top bar gives up no rows: the tiles under it are drawn a little shorter.
function gridSize() {
  const { w, h } = panel();
  return { cols: Math.round(w / CELL), rows: Math.round(h / CELL) };
}

/* ---------- The top bar: a row of tiles above the pages that stays put while they swipe ---------- */

// panel().bar = { on, rows }. It shows only when at least two rows are left for the pages.
function barRows() {
  const p = panel(), b = p && p.bar;
  if (!b || !b.on) return 0;
  const rows = clamp(b.rows || 1, 1, 2);
  return Math.round(p.h / CELL) - rows >= 2 ? rows : 0;
}
const barSize = () => ({ cols: Math.round(panel().w / CELL), rows: barRows() });
// The bar holds parts (bar.js), not tiles: older layouts' tiles in it are moved out when they load (migrateBar).
const barTiles = () => [];
// Shaped as a pill the page fits around (the default), the bar takes only the cells of its pill and the pages' tiles
// wrap around it; as a pill in its own row or a full-width strip, it takes whole rows.
const barWraps = () => barRows() > 0 && barShape() === 'wrap';
// The bar hangs from the top edge, only as tall as its parts need, in the panel's pixels.
// Set by hand on the Top bar page (bar.height, in the panel's pixels), or slim / taller.
const barHeight = () => (!barRows() ? 0 : panel().bar.height ? clamp(panel().bar.height, 30, 120) : Math.round(CELL * (barRows() === 2 ? 0.8 : 0.52)));
// Where the bar's pill is across the grid, in the grid's pixels ({ l, r }), measured once drawn (watchBarSpan);
// until then, its share of the cells. Empty (l === r) when every part is hidden.
function barSpan() {
  const grid = $('grid'), cols = Math.round(panel().w / CELL), gap = Number(theme().gap) || 0;
  if (S.barSpan && S.barSpan.of === S.panel) return S.barSpan;
  const pitch = (grid.clientWidth + gap) / cols, w = barShape() === 'strip' ? cols : barCells(), l = (grid.clientWidth - (w * pitch - gap)) / 2;
  return { l, r: l + w * pitch - gap }; // centred, as bar.js drawBarParts draws it
}
// Whether a tile's spot is under the bar: in the top row and across the pill (as a wrapping pill), or anywhere in the
// top row (as a pill in its own row or a strip). Those tiles start just below the bar, a little shorter.
function underBar(s) {
  if (!barRows() || s.y !== 0) return false;
  const span = barSpan();
  if (!(span.r > span.l)) return false;
  if (!barWraps()) return true;
  // A wrapping pill keeps a gap around it: a tile reaching into that gap is notched too.
  const grid = $('grid'), cols = Math.round(panel().w / CELL), gap = Number(theme().gap) || 0, pitch = (grid.clientWidth + gap) / cols;
  return s.x * pitch < span.r + gap && span.l - gap < (s.x + s.w) * pitch - gap;
}

/* A wrapping pill: the tiles under it keep their full height and the top of the screen, with a notch cut out of their
   top edge where the pill hangs, its width and height plus a gap all round, with rounded corners (clip-path). Their
   insides move down below the notch only when something would sit in it (S.barPush). */
// The notch's outline for a tile w x h with corners r: the notch runs from x = a to b and is d deep.
function notchPath(w, h, r, a, b, d, inner) {
  const f = (n) => Math.round(n * 10) / 10;
  const out = Math.min(r, d / 3, 14); // where the notch meets the tile's top edge
  let left = a < r + out, right = b > w - r - out;
  if (left && b > w - r - out - 2 * inner) right = true;
  if (right && a < r + out + 2 * inner) left = true;
  const qi = Math.max(0, Math.min(inner, d - out, (b - a) / 2)), rr = Math.max(0, Math.min(r, (h - d) / 2));
  // Every outline has the same commands (a cut side's notch corners are folded flat, zero-sized), so a notch that
  // changes, as the pill grows or shrinks, slides smoothly from one to the next (main.css clip-path transition).
  const L = (x, y) => 'L' + f(x) + ',' + f(y), A = (q, x, y, sweep) => 'A' + f(q) + ',' + f(q) + ' 0 0 ' + sweep + ' ' + f(x) + ',' + f(y);
  const tl = left ? rr : r, yl = left ? d : 0, tr = right ? rr : r, yr = right ? d : 0;
  const ax = left ? tl : a, bx = right ? w - tr : b, ol = left ? 0 : out, orr = right ? 0 : out, ql = left ? 0 : qi, qr = right ? 0 : qi;
  // A side cut by the notch is only h - d tall, so its bottom corner is no rounder than its top one.
  const br = right ? rr : r, bl = left ? rr : r;
  return ['M0,' + f(yl + tl), A(tl, tl, yl, 1),
    L(ax - ol, yl), A(ol, ax, yl + ol, 1), L(ax, d - ql), A(ql, ax + ql, d, 0),
    L(bx - qr, d), A(qr, bx, d - qr, 0), L(bx, yr + orr), A(orr, bx + orr, yr, 1),
    L(w - tr, yr), A(tr, w, yr + tr, 1),
    L(w, h - br), A(br, w - br, h, 1), L(bl, h), A(bl, 0, h - bl, 1), 'Z'].join(' ');
}
// The notch for one tile, in its own pixels, or null when the pill does not reach it.
function notchFor(node) {
  const span = barSpan(), gap = Number(theme().gap) || 0, w = node.offsetWidth, h = node.offsetHeight;
  const a = Math.max(0, span.l - gap - node.offsetLeft), b = Math.min(w, span.r + gap - node.offsetLeft);
  if (!(b > a) || !w) return null;
  // As deep as the pill, so the tile is a gap below it; a tile keeps at least 24 px of its own (the pill lies over the rest).
  const d = Math.max(0, Math.min(barHeight(), h - 24));
  return { w, h, a, b, d };
}
// Shapes a tile under a wrapping pill, and draws its edge along the notch (the theme's own edge is a box-shadow,
// which the clip would cut away there).
function shapeNotch(node) {
  const n = node.isConnected && node.classList.contains('notched') ? notchFor(node) : null;
  if (!n) { node.style.removeProperty('clip-path'); node.style.removeProperty('--notch-edge'); delete node.dataset.notch; return null; }
  const r = Math.min(Number(theme().radius) || 0, n.w / 2, n.h / 2), gap = Number(theme().gap) || 0;
  const pillR = Math.min((Number(theme().radius) || 0) * 1.6, barHeight());
  const path = notchPath(n.w, n.h, r, n.a, n.b, n.d, pillR + gap);
  const depth = theme().depth, packEdge = typeof styleEdge === 'function' ? styleEdge() : null; // a theme pack's own edge (themes.js)
  const edge = depth === 'none' ? ['none', 0] : packEdge ? packEdge : depth === 'outline' ? [getComputedStyle(document.documentElement).getPropertyValue('--line').trim() || 'rgba(255,255,255,0.2)', 4]
    : [depth === 'glass' ? 'rgba(255,255,255,0.14)' : depth === 'raised' ? 'rgba(255,255,255,0.1)' : 'rgba(255,255,255,0.06)', 2];
  if (node.dataset.notch === path + edge) return n; // unchanged since last time
  node.dataset.notch = path + edge;
  node.style.clipPath = 'path("' + path + '")';
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n.w + ' ' + n.h + '" preserveAspectRatio="none"><path d="' + path + '" fill="none" stroke="' + edge[0] + '" stroke-width="' + edge[1] + '"/></svg>';
  node.style.setProperty('--notch-edge', 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")');
  return n;
}
// Whether anything the tile shows sits inside its notch.
function notchCovers(node, n, shift = 0) { // shift: how far its insides were moved down already
  const k = S.scale || 1, t = node.getBoundingClientRect(), words = document.createRange();
  for (const e of node.querySelectorAll('*')) {
    if (e.closest('.cover') || (e.children.length && !(e instanceof SVGSVGElement))) continue; // what shows: words, icons, pictures
    if (e instanceof SVGElement && !(e instanceof SVGSVGElement)) continue;
    // Words are measured as the words themselves: a title's box often runs the tile's whole width.
    const text = !(e instanceof SVGElement) && !['IMG', 'CANVAS', 'VIDEO', 'INPUT', 'IFRAME'].includes(e.tagName) && e.textContent.trim();
    if (!text && !(e instanceof SVGSVGElement) && !['IMG', 'CANVAS', 'VIDEO', 'INPUT', 'IFRAME', 'BUTTON'].includes(e.tagName)) continue; // backdrops, bars
    if (text) words.selectNodeContents(e);
    const r = text ? words.getBoundingClientRect() : e.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const x0 = (r.left - t.left) / k, x1 = (r.right - t.left) / k, y0 = (r.top - t.top) / k - shift;
    if (y0 < n.d && x1 > n.a && x0 < n.b && shows(e, node)) return true;
  }
  return false;
}
// A tile whose insides moved below the notch: its title, and the icon just before it, go back up into the free corner
// beside the pill when they fit there (sliding right, past the pill, if that is where the room is), level with the
// titles of the tiles beside it. The rest stays below the notch. Undone first, so it is measured where it really sits.
// Where something sits in its tile, in the panel's pixels (words measured as the words themselves).
function tileBox(node, e) {
  const k = S.scale || 1, t = node.getBoundingClientRect(), words = document.createRange();
  {
    const text = !(e instanceof SVGElement) && e.tagName !== 'IMG' && e.textContent.trim();
    if (text) words.selectNodeContents(e);
    const r = text ? words.getBoundingClientRect() : e.getBoundingClientRect();
    return { x0: (r.left - t.left) / k, x1: (r.right - t.left) / k, y0: (r.top - t.top) / k, y1: (r.bottom - t.top) / k };
  }
}
const stillBox = (e) => getComputedStyle(e).position === 'static';
// A tile's title: the highest bold or label words in it whose top is between lo and hi.
function tileTitle(node, lo, hi) {
  let title = null, tb = null;
  for (const e of node.querySelectorAll('b, strong, .label, h1, h2, h3')) {
    if (e.closest('.cover') || !e.textContent.trim() || !stillBox(e) || !shows(e, node)) continue;
    const b = tileBox(node, e);
    if (!(b.x1 > b.x0) || b.y0 < lo || b.y0 > hi) continue;
    if (!tb || b.y0 < tb.y0 - 1) { title = e; tb = b; }
  }
  return title && { e: title, b: tb };
}
function unlift(node) { for (const e of node.querySelectorAll('.notchLift')) { e.classList.remove('notchLift'); e.style.removeProperty('top'); e.style.removeProperty('left'); } }
// mid: the middle height of the titles of the unmoved tiles in the top row, to line up with, when there are any.
function liftTitle(node, n, shift, mid) {
  unlift(node);
  if (!n || !(shift > 0)) return;
  const box = (e) => tileBox(node, e), still = stillBox;
  // The title, in its first row (just below the notch).
  const found = tileTitle(node, shift - 2, shift + n.d);
  if (!found) return;
  const title = found.e, tb = found.b;
  // A title with its own line under it ("5 in channel") stays where it is: lifted alone it would leave that line behind.
  const block = title.parentElement;
  if (block && block !== node) for (const e of block.children) {
    if (e === title || !still(e) || !shows(e, node) || !e.textContent.trim()) continue;
    const b = box(e);
    if (b.y0 >= tb.y1 - 2 && b.y0 - tb.y1 < 24 && b.x0 < tb.x1 && b.x1 > tb.x0) return;
  }
  // The icon just before it on the same line, if any.
  const group = [title];
  let icon = null, ib = null;
  for (const e of node.querySelectorAll('.icon, svg, img')) {
    if (e.closest('.cover') || title.contains(e) || e.contains(title) || (e.matches('svg, img') && e.closest('.icon')) || !still(e) || !shows(e, node)) continue;
    const b = box(e), mid = (b.y0 + b.y1) / 2;
    if (mid < tb.y0 || mid > tb.y1 || b.x1 > tb.x0 + 1 || tb.x0 - b.x1 > 40) continue;
    if (!ib || b.x1 > ib.x1) { icon = e; ib = b; }
  }
  if (icon) group.unshift(icon);
  // Words right after it on the same line ("Who's live 4 live") go up with it, or they would be left behind on their
  // own; a button there keeps the title where it is.
  let x1 = tb.x1;
  if (block && block !== node) for (const e of block.children) {
    if (e === title || group.includes(e) || !still(e) || !shows(e, node) || !e.textContent.trim()) continue;
    const b = box(e);
    if (b.y0 >= tb.y1 || b.y1 <= tb.y0 || b.x0 < x1 - 2 || b.x0 - x1 > 30) continue;
    if (e.matches('button, input, select, [role=button], .pill, .round') || e.querySelector('button')) return;
    group.push(e); x1 = b.x1;
  }
  const x0 = ib ? Math.min(ib.x0, tb.x0) : tb.x0, room = 6;
  // Beside the pill on its left with the words or not at all: never sent off across the pill for them.
  if (x1 > tb.x1 && tb.x1 <= n.a - room && x1 > n.a - room) return;
  let dx = 0;
  if (x1 <= n.a - room || x0 >= n.b + room) dx = 0; // already clear of the pill
  else if (n.b + room + (x1 - x0) <= n.w - Math.max(8, x0)) dx = (n.b + n.w - (x1 - x0)) / 2 - x0; // room on the right of the pill: centred in it
  else return;
  // Up by as much as the insides moved down, or to the height of the other titles in the row when that is close.
  let up = shift;
  if (mid != null) { const want = (tb.y0 + tb.y1) / 2 - mid; if (Math.abs(want - shift) < 30 && tb.y0 - want >= 0) up = want; }
  // Where it would land must be clear of the tile's other words and buttons (with wide gaps the moved-down row can
  // still reach up there, and buttons placed absolutely never move down at all): otherwise it stays in its row.
  const to = { x0: x0 + dx - 4, x1: x1 + dx + 4, y0: Math.min(tb.y0, ib ? ib.y0 : tb.y0) - up - 3, y1: Math.max(tb.y1, ib ? ib.y1 : tb.y1) - up + 3 };
  const k = S.scale || 1, nt = node.getBoundingClientRect();
  for (const e of node.querySelectorAll('button, input, select, textarea, [role=button], .pill, .round, .icon, svg, img, b, strong, .label, small, span')) {
    if (group.some((g) => g === e || g.contains(e) || e.contains(g)) || e.closest('.cover')) continue;
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    // A button by its whole face, words by the words themselves.
    const b = e.matches('button, input, select, textarea, [role=button], .pill, .round')
      ? { x0: (r.left - nt.left) / k, x1: (r.right - nt.left) / k, y0: (r.top - nt.top) / k, y1: (r.bottom - nt.top) / k } : box(e);
    if (b.x1 <= to.x0 || b.x0 >= to.x1 || b.y1 <= to.y0 || b.y0 >= to.y1 || !shows(e, node)) continue;
    return;
  }
  for (const e of group) { e.classList.add('notchLift'); e.style.top = -up + 'px'; if (dx) e.style.left = dx + 'px'; }
}
// Whether an element is really seen: not hidden, nor faded out by itself or what holds it.
function shows(e, top) {
  if (getComputedStyle(e).visibility === 'hidden') return false;
  for (let p = e; p && p !== top; p = p.parentElement) if (Number(getComputedStyle(p).opacity) === 0) return false;
  return true;
}
// After a draw, or when the pill changes: notch the tiles under it and move down the insides of those it would cover.
let notchRedraw = 0;
function shapeNotches() {
  if (!barWraps()) return;
  const push = (S.barPush && S.barPush.of === S.panel) ? S.barPush : (S.barPush = { of: S.panel, ids: new Set() });
  let again = false;
  const lift = [];
  const measured = !!S.barSpan && S.barSpan.of === S.panel; // until the pill is measured, only a guess: no redraws for it
  for (const node of $('grid').children) {
    if (!node.dataset.spot) continue;
    const id = node.dataset.id || node.id, under = underBar(JSON.parse(node.dataset.spot));
    node.classList.toggle('notched', under);
    const n = shapeNotch(node);
    if (!n) node.classList.remove('notched'); // square-cornered without its clip otherwise
    if (!measured) continue;
    const shift = parseFloat(node.style.getPropertyValue('--notch-push')) || 0;
    unlift(node); // measured where it really sits
    // Once moved down, its insides stay down while the notch stays where it is: what a tile shows comes and goes with
    // its data, and it would swing back and forth. Only when the notch moves is it looked at again.
    const keys = push.keys || (push.keys = {});
    const key = n ? [n.a, n.b, n.d].map(Math.round).join() : '';
    if (push.ids.has(id) ? !n || (keys[id] !== key && !notchCovers(node, n, shift)) : n && notchCovers(node, n)) {
      if (push.ids.has(id)) push.ids.delete(id); else { push.ids.add(id); keys[id] = key; }
      again = true;
      continue;
    } else if (push.ids.has(id)) keys[id] = key;
    if (push.ids.has(id)) lift.push([node, n, shift]);
  }
  if (lift.length) {
    // The titles of the top row's tiles that stay where they are, to line the lifted ones up with.
    const mids = [];
    for (const node of $('grid').children) {
      if (!node.dataset.spot || JSON.parse(node.dataset.spot).y !== 0 || parseFloat(node.style.getPropertyValue('--notch-push'))) continue;
      const tt = tileTitle(node, 0, 80);
      if (tt) mids.push((tt.b.y0 + tt.b.y1) / 2);
    }
    mids.sort((p, q) => p - q);
    const mid = mids.length ? mids[mids.length >> 1] : null;
    for (const [node, n, shift] of lift) liftTitle(node, n, shift, mid);
  }
  if (again) { clearTimeout(notchRedraw); notchRedraw = setTimeout(notchRelayout, 0); }
}
// Draws again for the moved insides, but not while something in a tile is being typed into (it would be lost).
function notchRelayout() {
  const at = document.activeElement;
  if (at && at !== document.body && $('grid').contains(at) && at.matches('input, textarea, [contenteditable], select')) {
    notchRedraw = setTimeout(notchRelayout, 2000);
    return;
  }
  layout();
}
// How far a tile under the bar moves down: to just below the pill, half a gap from it (the grid already starts a gap
// down from the top edge, where the pill hangs from).
function barInset() {
  const gap = Number(theme().gap) || 0;
  return barHeight() ? Math.max(0, barHeight() - gap + Math.ceil(gap / 2)) : 0;
}
// One cell's height in the grid, in the panel's pixels.
function cellHeight() {
  const rows = gridSize().rows, gap = Number(theme().gap) || 0;
  return ($('grid').clientHeight - (rows - 1) * gap) / rows;
}// The pill's width changes with its parts (a song starts, a call ends): the tiles under it change too, sliding into place.
let barSpanWatch = null, barSpanRedraw = 0;
function watchBarSpan(bar) {
  if (barSpanWatch) barSpanWatch.disconnect();
  const pill = bar && bar.querySelector('.barPill');
  if (!pill || typeof ResizeObserver !== 'function') return;
  barSpanWatch = new ResizeObserver(() => {
    if (!pill.isConnected) return;
    const g = $('topbar').getBoundingClientRect(), p = pill.getBoundingClientRect(), k = S.scale || 1; // the bar does not move with a swipe
    const span = p.width ? { l: (p.left - g.left) / k, r: (p.right - g.left) / k, of: S.panel } : { l: 0, r: 0, of: S.panel };
    S.barSpan = span;
    if (barWraps()) { shapeNotches(); return; } // the notches follow the pill, sliding with it (main.css)
    const nodes = [...$('grid').children].filter((n) => n.dataset.spot);
    const changed = nodes.filter((n) => underBar(JSON.parse(n.dataset.spot)) !== n.classList.contains('underBar'));
    if (!changed.length) return;
    for (const n of changed) n.classList.toggle('underBar');
    // Once they have slid, they are built again for their new height.
    clearTimeout(barSpanRedraw);
    barSpanRedraw = setTimeout(() => { if (S.barSpan === span) layout(); }, 320);
  });
  barSpanWatch.observe(pill);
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
  if ((S.online || S.problem !== 'pair') && $('pairScreen')) $('pairScreen').remove();
  if (!S.online || !S.config) {
    if ($('dots')) $('dots').hidden = true;
    if ($('topbar')) { $('topbar').hidden = true; grid.style.top = ''; }
    if (!S.config) { // no layout yet to size the panel by: fill the screen, so the message below can be seen
      const [w, h] = view(), stage = $('stage');
      Object.assign(stage.style, { width: w + 'px', height: h + 'px', left: '0', transform: '' });
    }
    if (S.problem === 'pair') { grid.replaceChildren(); if (!$('pairScreen')) document.body.append(pairPad()); pairPadDraw(); }
    else if (inWidget || S.online === false) grid.replaceChildren(h('div.offline', null, h('b', null, S.online === null ? 'Connecting' : 'Companion not connected'), h('span', null, S.problem)));
    return;
  }
  if (popout) return popoutLayout(); // just the one tile (popout.js)
  fitStage();
  const size = gridSize();
  grid.style.gridTemplateColumns = 'repeat(' + size.cols + ', 1fr)';
  grid.style.gridTemplateRows = 'repeat(' + size.rows + ', 1fr)';
  // Tiles still marked for the old top bar (from an older pack or backup) go back to the page (bar.js).
  if (panel().tiles.some((t) => t.bar)) migrateBar({ panels: { [S.panel]: panel() } });
  const barHidden = drawTopBar();

  if (S.pageOf !== S.panel) { S.pageOf = S.panel; S.page = Number(localStorage.getItem('page:' + S.panel)) || 0; }
  S.page = clamp(S.page || 0, 0, pageCount() - 1);
  drawDots();
  const tiles = panel().tiles.filter(onScreen);
  const spots = place(tiles, size, S.folder ? [BACK] : []);
  grid.style.setProperty('--bar-inset', barInset() + 'px');
  const nodes = [];
  if (S.folder) {
    const node = h('button.tile.press', { id: 'folderBack', onclick: () => { S.folder = null; layout(); } }, icon('back'), h('span.label', null, 'Back'));
    put(node, BACK);
    node.dataset.spot = JSON.stringify(BACK);
    node.classList.toggle(barWraps() ? 'notched' : 'underBar', underBar(BACK));
    if (barWraps() && S.barPush && S.barPush.of === S.panel && S.barPush.ids.has('folderBack')) {
      node.classList.add('notchPush');
      node.style.setProperty('--notch-push', barHeight() + 'px');
    }
    nodes.push(node);
  }
  for (const t of tiles) if (spots[t.id]) nodes.push(tileNode(t, spots[t.id]));
  grid.replaceChildren(...nodes);
  if (barWraps()) shapeNotches(); // straight away, then again once the pill is measured (watchBarSpan)
  watchBarSpan($('topbar'));
  S.hidden = tiles.length - Object.keys(spots).length + barHidden;
  update();
  if (S.editing) drawBar();
}

// One tile, ready for the pages' grid or the top bar (area 'bar').
function tileNode(t, spot, area) {
  const node = h('div.tile', { 'data-id': t.id });
  put(node, spot);
  // Under the top bar, it starts just below it and lays out its insides for the shorter height.
  // Under a wrapping pill it keeps its height, notched round the pill (shapeNotches), and only its insides move down,
  // when they would sit in the notch; under the other shapes the whole tile starts below the bar.
  const under = area !== 'bar' && !popout && underBar(spot), wraps = barWraps();
  const pushed = under && wraps && !!S.barPush && S.barPush.of === S.panel && S.barPush.ids.has(t.id);
  node.dataset.spot = JSON.stringify(spot);
  if (under) node.classList.add(wraps ? 'notched' : 'underBar');
  // A tile keeps at least 24 px of its own: under a bar taller than that allows, the pill sits over its top.
  const gap = Number(theme().gap) || 0, cellPx = under ? cellHeight() : 0, room = spot.h * cellPx + (spot.h - 1) * gap;
  const inset = !under || (wraps && !pushed) ? 0 : Math.min(wraps ? barHeight() : barInset(), Math.max(0, room - 24));
  if (pushed) { node.classList.add('notchPush'); node.style.setProperty('--notch-push', inset + 'px'); }
  else if (under && !wraps && inset < barInset()) node.style.setProperty('--bar-inset', inset + 'px');
  const inside = inset ? { ...spot, h: Math.max(0.3, spot.h - inset / (cellPx + gap)) } : spot;
  // A one-row tile under the bar has room for one line: it shows as a slim strip (main.css .slimBar).
  if (inside.h < 0.75) node.classList.add('slimBar');
  if (t.color) { node.style.setProperty('--accent', t.color); node.style.setProperty('--ink', inkOn(t.color)); }
  if (t.bg) { node.style.setProperty('--tile', t.bg); node.style.setProperty('--text', inkOn(t.bg)); }
  // A Customised tile (looks.js); the rest pay nothing. A popped-out tile's Put back card keeps its own taps.
  if (t.custom || t.act) tileLook(t, node, typeof poppedOut === 'function' && poppedOut(t) ? { noAct: true } : null);
  const type = TYPES[t.type];
  if (type && typeof poppedOut === 'function' && poppedOut(t)) popoutCard(t, node, inside); // on a PC screen for now (popout.js)
  else if (type) {
    const run = watch(() => buildTile(t, node, inside));
    if (run) updaters.push(t.act && t.act.refresh ? lookRun(t, node, run) : run);
    // A tile waiting for its service to be connected shows a Set up button (connections.js).
    const wait = typeof connTileWatch === 'function' && connTileWatch(t, node);
    if (wait) updaters.push(wait);
  }
  if (S.editing) editTile(node, t, spot, area);
  return node;
}

// The top bar: its own grid above the pages, outside the one that swipes, so it stays put. It takes whole rows of the
// panel's cells, so its tiles are as tall as on the pages. Returns how many of its tiles did not fit.
function drawTopBar() {
  if (typeof pluginBarSync === 'function') pluginBarSync((run) => updaters.push(run)); // plugins' bar parts (plugins.js)
  const rows = barRows(), grid = $('grid');
  let bar = $('topbar');
  if (!rows) {
    if (bar) { bar.hidden = true; bar.replaceChildren(); }
    grid.style.top = '';
    holdMark();
    return 0;
  }
  if (!bar) { bar = h('div', { id: 'topbar' }); grid.before(bar); }
  bar.hidden = false;
  // It hangs from the top edge over the pages' top row; the tiles under it start just below it (underBar).
  bar.classList.toggle('wrap', barWraps());
  grid.style.top = '';
  bar.style.height = barHeight() + 'px';
  const size = { cols: barSize().cols, rows: 1 };
  bar.style.gridTemplateColumns = 'repeat(' + size.cols + ', 1fr)';
  bar.style.gridTemplateRows = 'repeat(' + size.rows + ', 1fr)';
  drawBarParts(bar, size, (run) => updaters.push(run)); // bar.js
  holdMark(); // "Hold pop-ups" is on (happens.js)
  return 0;
}

/* ---------- Tiles that fit their size ---------- */

// How much bigger text gets on a large tile: 1 up to about 4x2.5 cells, rising to 1.7 at full height and half the panel wide or more.
const growFor = (s) => clamp(1 + (Math.min(s.w / 4, s.h / 2.5) - 1) * 0.3, 1, 1.7);
// The text size each tile can choose in the editor.
const TEXT_SIZES = { small: 0.85, large: 1.2, huge: 1.45 };

// Builds a tile for its spot. Types may set grow (text scales with size) and compact(spot) (too small for the full
// control: show a summary that opens the full control over the panel instead).
// Two facts about a tile's own parts as classes: 'waits' while a waiting cover (.connWait) lies on it, 'says' while its
// .problem line has words. With :has() in the styles instead, adding one thing to a tile of 1,500 games cost 50 ms.
const tileParts = new MutationObserver((list) => {
  for (const node of new Set(list.map((m) => (m.target.closest ? m.target : m.target.parentElement || $('grid')).closest('.tile')))) if (node) markParts(node);
});
function markParts(node) {
  let waits = false, says = false;
  for (const part of node.children) {
    if (part.classList.contains('connWait')) waits = true;
    if (!part.classList.contains('problem')) continue;
    if (part.firstChild) says = true;
    if (!part.watched) { part.watched = true; tileParts.observe(part, { childList: true, characterData: true, subtree: true }); }
  }
  if (node.classList.contains('waits') !== waits) node.classList.toggle('waits', waits);
  if (node.classList.contains('says') !== says) node.classList.toggle('says', says);
}
function watchParts(node) { tileParts.observe(node, { childList: true }); markParts(node); }

function buildTile(t, node, spot) {
  watchParts(node);
  const type = TYPES[t.type];
  node.dataset.w = spot.w;
  node.dataset.h = Math.max(1, Math.round(spot.h));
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
  if (t.color) { body.style.setProperty('--accent', t.color); body.style.setProperty('--ink', inkOn(t.color)); }
  if (t.custom && typeof tileLook === 'function') tileLook(t, body, { noAct: true }); // its Customise look (looks.js)
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, t.label || title || type.compact.label)), body);
  const spot = { x: 0, y: 0, w: g.cols, h: Math.max(2, g.rows - 1) };
  watchParts(body);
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
// Tiles showing right now: the open folder's, or the current page's (top bar tiles are drawn apart).
const onScreen = (t) => (S.folder ? (t.parent || null) === S.folder : !t.parent && !t.bar && (t.page || 0) === S.page);
// Swiping past the last page comes round to the first, and back (on unless turned off under Pages).
const pagesLoop = () => !!panel() && panel().loop !== false && pageCount() > 1;

function goPage(n, dir) {
  const count = pageCount();
  n = pagesLoop() ? ((n % count) + count) % count : clamp(n, 0, count - 1);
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
    S.scrollDrag = null; // a new press: any list drag before it is over, even one whose tile was redrawn mid-drag (vScroll)
    if (S.editing || S.folder || pageCount() < 2 || !$('sheet').hidden) return;
    if (e.target.closest('.fader.across, input, textarea, select, #dots, .noSwipe')) return;
    from = { x: e.clientX, y: e.clientY, id: e.pointerId, live: false };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!from || e.pointerId !== from.id) return;
    const dx = e.clientX - from.x, dy = e.clientY - from.y;
    // A vertical slider already being dragged keeps the gesture.
    if (!from.live && S.faderDrag === e.pointerId) { from = null; return; }
    // So does a list being dragged up and down with the mouse (vScroll).
    if (!from.live && S.scrollDrag === e.pointerId) { from = null; return; }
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
  draws++;
  const others = [...SEEN];
  SEEN.clear();
  watch(() => {
    for (const run of [...updaters, ...sheetUpdaters]) {
      try { run(S.data); } catch (e) { console.error(e); }
    }
  });
  drawn = new Set(SEEN);
  others.forEach((k) => SEEN.add(k));
  if (asked && [...drawn].some((k) => !asked.has(k))) wantNow([...drawn]);
  armStrips();
  if (!inWidget) showPairing();
  // What a tile shows changes with its data: check again, a little later, whether it reaches into a notch.
  if (barWraps() && !notchCheck) notchCheck = setTimeout(() => { notchCheck = 0; if (!S.dragging) shapeNotches(); }, 1500);
}
let notchCheck = 0;

// A sideways strip with more than fits gets an arrow at each end to tap, so dragging sideways stays a page swipe.
function armStrips() {
  for (const strip of document.querySelectorAll('#stage .hStrip')) {
    if (!strip.arrows) {
      const go = (dir) => (e) => { e.stopPropagation(); strip.scrollBy({ left: dir * strip.clientWidth * 0.75, behavior: 'smooth' }); };
      const left = h('button.stripArrow.left', { onclick: go(-1), 'aria-label': 'Scroll back', hidden: true }, icon('back'));
      const right = h('button.stripArrow.right', { onclick: go(1), 'aria-label': 'Scroll on', hidden: true }, icon('back'));
      const show = () => {
        const more = strip.scrollWidth > strip.clientWidth + 2;
        const l = !more || strip.scrollLeft <= 2, r = !more || strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2;
        if (left.hidden !== l) left.hidden = l;
        if (right.hidden !== r) right.hidden = r;
      };
      // Measured once a frame at most, and only when the strip changed: measuring it after every reading made the
      // browser lay the page out again five times a second (most of the main page's style work).
      let frame = 0;
      const check = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; show(); }); };
      // The tile may refill the strip at any time; put the arrows back at its ends straight away.
      const place = () => {
        if (strip.firstChild !== left) strip.prepend(left);
        if (strip.lastChild !== right) strip.append(right);
        check();
      };
      strip.arrows = { show: check };
      const own = (n) => n === left || n === right || left.contains(n) || right.contains(n);
      new MutationObserver((list) => { if (list.some((m) => !own(m.target))) place(); })
        .observe(strip, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'class'] });
      new ResizeObserver(check).observe(strip);
      strip.addEventListener('scroll', check, { passive: true });
      // A theme pack's sheet or a font arriving later can change how wide the strip's insides are, with no change to it.
      onRestyle(strip, check);
      place();
    }
  }
}

// A list that scrolls up and down: by finger (the browser's own scrolling: the panel lets fingers pan up and down only),
// by dragging with the mouse (with a short glide after letting go), and by the wheel. A sideways drag over it stays a
// page swipe. No scrollbar: soft fades at the top and bottom edges say there is more (main.css .vScroll).
// What draws with the theme's colours and fonts itself (canvas dials, strip arrows) is told when a theme pack's sheet or a
// font arrives, which can be after the tile was built. One list for all: entries for tiles since rebuilt are dropped.
const restyleHooks = new Set();
function onRestyle(node, fn) {
  const now = Date.now();
  if (restyleHooks.size > 100) for (const e of restyleHooks) if (!e.node.isConnected && now - e.at > 5000) restyleHooks.delete(e);
  restyleHooks.add({ node, fn, at: now });
}
function restyled() { for (const e of restyleHooks) { if (e.node.isConnected) e.fn(); else if (Date.now() - e.at > 5000) restyleHooks.delete(e); } }
addEventListener('xcc-style', restyled);
if (document.fonts) document.fonts.addEventListener('loadingdone', restyled);

function vScroll(node) {
  if (node.vScroll) return node;
  node.vScroll = true;
  node.classList.add('vScroll');
  const fades = () => {
    node.classList.toggle('moreUp', node.scrollTop > 2);
    node.classList.toggle('moreDown', node.scrollTop + node.clientHeight < node.scrollHeight - 2);
  };
  node.addEventListener('scroll', fades, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(fades).observe(node);
  new MutationObserver(fades).observe(node, { childList: true });
  let drag = null, glide = 0, draggedAt = 0;
  node.addEventListener('pointerdown', (e) => {
    cancelAnimationFrame(glide);
    drag = null;
    if (e.pointerType !== 'mouse' || e.button !== 0 || S.editing || e.target.closest('input, textarea, select, .fader, [data-wheel], .hStrip')) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, top: node.scrollTop, live: false, v: 0, lastY: e.clientY, lastT: e.timeStamp };
  });
  node.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y, k = S.scale || 1;
    if (!drag.live) {
      if (Math.hypot(dx, dy) < 6) return;
      // Mostly sideways: the page swipe's, not ours.
      if (Math.abs(dy) <= Math.abs(dx)) { drag = null; return; }
      drag.live = true;
      S.scrollDrag = e.pointerId; // the page swipe leaves this gesture alone (core.js watchSwipes)
      try { node.setPointerCapture(e.pointerId); } catch (err) { /* not a live pointer */ }
      node.classList.add('dragging');
      const sel = window.getSelection && window.getSelection();
      if (sel) sel.removeAllRanges();
    }
    node.scrollTop = drag.top - dy / k;
    const dt = Math.max(1, e.timeStamp - drag.lastT);
    drag.v = 0.8 * ((e.clientY - drag.lastY) / dt / k) + 0.2 * drag.v; // px per ms, smoothed
    drag.lastY = e.clientY; drag.lastT = e.timeStamp;
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const was = drag;
    drag = null;
    if (!was.live) return;
    draggedAt = Date.now();
    node.classList.remove('dragging');
    setTimeout(() => { if (S.scrollDrag === e.pointerId) S.scrollDrag = null; });
    // A short glide, slowing down, when let go while moving.
    let v = e.timeStamp - was.lastT < 80 ? was.v : 0, at = performance.now();
    const step = (now) => {
      const dt = now - at; at = now;
      v *= Math.pow(0.995, dt);
      if (Math.abs(v) < 0.02) return;
      node.scrollTop -= v * dt;
      glide = requestAnimationFrame(step);
    };
    if (Math.abs(v) > 0.1) glide = requestAnimationFrame(step);
  };
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
  // A picture in it is not picked up and dragged away (the browser's own drag would scroll the list by itself).
  node.addEventListener('dragstart', (e) => e.preventDefault());
  // Letting go after a drag is not a tap on whatever is under the pointer.
  node.addEventListener('click', (e) => { if (Date.now() - draggedAt < 250) { e.stopPropagation(); e.preventDefault(); } }, true);
  fades();
  return node;
}

// In the editor on the PC: a screen asking to connect, with its code to compare, and Allow.
function showPairing() {
  const waiting = S.data.pairing || [];
  let bar = $('pairBar');
  const key = waiting.map((p) => p.from).join();
  if (!waiting.length) { if (bar) bar.remove(); return; }
  if (bar && bar.dataset.key === key) return;
  if (bar) bar.remove();
  // Nothing to allow here: the code is in a window on this PC, and is typed on the screen that asks (companion\Pairing.cs).
  bar = h('div', { id: 'pairBar' }, h('span', null, 'A screen is asking to connect' + (waiting[0].from ? ', from ' + waiting[0].from : '') +
    '. Its code is in a window on this PC: type it on that screen. If you did not ask, choose Cancel in that window.'));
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

  // The scroll wheel moves it one step (1 unless o.wheel) per click, sent like a drag.
  wheelStep(node, { step: o.wheel || 1, min: 0, max, get: () => (S.editing || !current ? null : Date.now() < heldUntil && held !== null ? held : current.value),
    set: (v) => { held = v; heldUntil = Date.now() + 1500; draw(v, false); send(v); } });

  // One step down or up from a button: quick taps add up, and are sent no faster than a drag.
  const nudge = (by) => {
    if (S.editing || !current) return;
    held = clamp(Math.round((Date.now() < heldUntil && held !== null ? held : current.value) + by), 0, max);
    heldUntil = Date.now() + (o.slow ? 2500 : 1500);
    draw(held, false);
    send(held);
  };

  node.addEventListener('pointerdown', (e) => {
    if (S.editing || !current || e.button > 0) return; // a right click is not a tap
    node.setPointerCapture(e.pointerId);
    const box = node.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY, value: current.value, at: Date.now() };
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
      if (S.twoFinger) return; // a two-finger tap opens the quick menu (quick.js)
      if (gone || S.pageSwipe === e.pointerId) return;
      if (moved) { lastTap = null; heldUntil = Date.now() + (o.slow ? 2500 : 1200); return; }
      // A long press that showed the column's whole name (tiles.js mixerName) is not a tap.
      if (node.namedAt && node.namedAt >= from.at) return;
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
    node, label, nudge,
    update(data) {
      current = o.get(data);
      node.classList.toggle('missing', !current);
      if (!current) { setText(number, ''); node.style.setProperty('--level', 0); return; }
      if (Date.now() < heldUntil) { current = { value: held, muted: false }; return; }
      draw(current.value, current.muted);
    }
  };
}

/* ---------- The scroll wheel on sliders: one click, one step ---------- */

// Every range input takes the wheel by itself (the listener below): one click moves it one step (its own step, or 1%
// of its range when it has none), firing input straight away and change once the wheel rests, as a drag does.
// wheelStep(input, step) gives a range input another step (the media seek bar: 5 seconds).
// wheelStep(node, { step, min, max, get, set }) makes a custom slider take it: get() is its value now (null: not now),
// set(value) is called once per click and should send the way a drag does (throttled, as fader() does).
// Only wheels over the slider count, and sideways scrolls are left alone. In a list with more than fits, the wheel scrolls
// the list and the slider is dragged or tapped instead, or a long list of lights could not be scrolled past its sliders.
const WHEEL_SLIDERS = new WeakMap();
function wheelStep(node, o) {
  WHEEL_SLIDERS.set(node, typeof o === 'number' ? { step: o } : o || {});
  node.dataset.wheel = '1';
  return node;
}
function inLongList(node) {
  for (let n = node.parentElement; n && n !== document.body; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(n).overflowY)) return true;
  return false;
}
function wheelClicks(e, node) {
  // A mouse wheel sends about 100 a click; a touchpad sends small amounts, which add up to clicks.
  if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) { node.wheelRest = 0; return -Math.sign(e.deltaY) * Math.max(1, Math.round(Math.abs(e.deltaY) / (e.deltaMode !== 0 ? Math.abs(e.deltaY) : 100))); }
  node.wheelRest = (node.wheelRest || 0) + e.deltaY;
  if (Math.abs(node.wheelRest) < 100) return 0;
  const n = -Math.sign(node.wheelRest);
  node.wheelRest = 0;
  return n;
}
document.addEventListener('wheel', (e) => {
  const node = e.target && e.target.closest && e.target.closest('input[type=range], [data-wheel]');
  if (!node || node.disabled || Math.abs(e.deltaX) > Math.abs(e.deltaY) || inLongList(node)) return;
  e.preventDefault();
  const o = WHEEL_SLIDERS.get(node) || {};
  const clicks = wheelClicks(e, node);
  if (!clicks) return;
  // Not more than about 25 steps a second, however fast the wheel spins.
  if (Date.now() - (node.wheelAt || 0) < 40) return;
  node.wheelAt = Date.now();
  if (node.tagName === 'INPUT') {
    const min = Number(node.min || 0), max = Number(node.max === '' ? 100 : node.max);
    const step = o.step || (node.step && node.step !== 'any' ? Number(node.step) : (max - min) / 100) || 1;
    const before = Number(node.value);
    // Kept on the input's own steps (counted from its min), as a drag would leave it.
    const next = clamp(Math.round((before + clicks * step - min) / step) * step + min, min, max);
    if (next === before) return;
    node.value = String(+next.toFixed(6));
    node.dispatchEvent(new Event('input', { bubbles: true }));
    clearTimeout(node.wheelTimer);
    node.wheelTimer = setTimeout(() => node.dispatchEvent(new Event('change', { bubbles: true })), 300);
    return;
  }
  const now = o.get ? o.get() : null;
  if (now === null || now === undefined) return;
  const step = o.step || 1;
  const next = clamp(now + clicks * step, o.min === undefined ? 0 : o.min, o.max === undefined ? 100 : o.max);
  if (next !== now) o.set(next);
}, { passive: false, capture: true });

const press = (name, label, onclick) => h('button.round', { onclick, 'aria-label': label }, icon(name));

// "Open <app>" on a tile whose app is closed. The companion opens only apps it knows (companion\Apps.cs).
const APP_NAMES = { ytm: 'YouTube Music', discord: 'Discord', spotify: 'Spotify', gg: 'SteelSeries GG', proton: 'Proton VPN', nord: 'NordVPN', nanoleaf: 'Nanoleaf Desktop', nvidia: 'NVIDIA App', phonelink: 'Phone Link' };
// True only once the companion has seen that the app is installed and not running, so nothing flickers while it looks.
const appClosed = (d, id) => { const a = d && d.apps; return !!(a && a.installed && a.installed[id] && a.running && a.running[id] === false); };
async function openApp(id) {
  if (await act('apps', 'launch', { app: id }) !== undefined) toast('Opening ' + (APP_NAMES[id] || 'the app') + ' on your PC...');
}
// A button that shows itself only while the app is closed: call its show(d) from the tile's update.
function appButton(id) {
  const button = h('button.pill.openApp', { hidden: true, onclick: (e) => { e.stopPropagation(); openApp(id); } }, icon('open'), h('span', null, 'Open ' + APP_NAMES[id]));
  button.show = (d) => { button.hidden = !appClosed(d, id); return !button.hidden; };
  return button;
}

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
let inlineSheet = null, inlineAsk = null; // inlineAsk: { why } while a list inside a tile asks, so a refusal is told there and not as a pop-up

// A menu's sheet shows one service (tiles.js MENU_NEEDS). With only its button on the page nothing asks for that service, so
// the sheet does: from when it opens until it closes. If the answer differs from what the sheet was drawn with, it is
// drawn once more, unless it was touched meanwhile.
let sheetNeed = null;
function sheetFor(service, open, redraw) {
  const was = sheetService().length ? sheetNeed : null, slept = !!asked && !asked.has(service), before = JSON.stringify(S.data[service]), result = open();
  const layer = result && result.node !== $('sheet') && result.node, node = $('sheet').hidden ? null : layer || $('sheet').firstElementChild;
  // under: a page opened over another one; going back, that one's readings are asked for again.
  sheetNeed = node ? { service, node, open, before, until: slept && redraw ? Date.now() + 3000 : 0, under: was && was.node !== node && was.node.isConnected ? was : null } : null;
  if (node && slept) wantNow([service]);
  return result;
}
const sheetService = () => {
  while (sheetNeed && ($('sheet').hidden || !sheetNeed.node.isConnected)) sheetNeed = $('sheet').hidden ? null : sheetNeed.under;
  return sheetNeed ? [sheetNeed.service] : [];
};
function sheetFresh() {
  if (!sheetService().length || !sheetNeed.until) return;
  if (Date.now() > sheetNeed.until || sheetNeed.touched) { sheetNeed.until = 0; return; }
  if (JSON.stringify(S.data[sheetNeed.service]) === sheetNeed.before) return;
  const { service, open } = sheetNeed;
  closeSheet();
  sheetFor(service, open, false);
}
document.addEventListener('pointerdown', () => { if (sheetNeed) sheetNeed.touched = true; }, true);

async function openSheet(title, load, layered) {
  const inline = inlineSheet;
  inlineSheet = null;
  // In a tile: keep what is showing until the fresh list is ready, so a refresh does not flicker.
  const list = inline ? h('div.rows') : h('div.rows', null, h('p', null, 'Loading...'));
  const at = inline ? { node: inline, close: () => {} }
    : layered ? sheetLayer() : (() => { const sheet = $('sheet'); sheet.replaceChildren(); sheet.classList.remove('full', 'wide'); sheet.hidden = false; return { node: sheet, close: closeSheet }; })();
  if (!inline) at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, title)), list);
  const ask = inline && inlineAsk, rows = await load();
  if (inline) { if (!inline.isConnected) return; inline.replaceChildren(h('b.inlineTitle', null, title), list); }
  if (!list.isConnected) return;
  if (ask && ask.why) { list.replaceChildren(h('p', null, 'This list could not be read just now: ' + ask.why)); return; }
  if (!rows || !rows.some((r) => !r.heading)) { list.replaceChildren(h('p', null, 'Nothing to show.')); return; }
  fillRows(list, rows, at.close);
  if (!inline) roomySheet(list);
}

// Draws openSheet's rows into a list; close runs for a row that does not stay. Pages use it too (lights.js).
function fillRows(list, rows, close) {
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
        if (!r.stay) close();
        else if (r.toggles) setTimeout(() => node.classList.toggle('active', r.isOn ? r.isOn() : !node.classList.contains('active')));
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

// A button that wants a second tap within three seconds before it does anything.
function twoTap(selector, name, label, run) {
  let armed = 0;
  const text = h('span', null, label), calm = () => { armed = 0; if (button.classList.contains('armed')) { setText(text, button.label); button.classList.remove('armed'); } };
  const button = h('button' + selector, { onclick: () => {
    if (Date.now() - armed > 3000) { armed = Date.now(); setText(text, 'Tap again'); button.classList.add('armed'); setTimeout(() => { if (Date.now() - armed >= 2990) calm(); }, 3000); return; }
    calm(); run();
  } }, icon(name), text);
  button.label = label;
  button.say = (words) => { button.label = words; if (!button.classList.contains('armed')) setText(text, words); };
  return button;
}

// A menu that is a whole page: a top bar and columns that scroll by themselves, one under another on a narrow panel.
// build gets the columns' box and returns what keeps it up to date, run twice a second while the page is open.
function sheetPage(title, tools, build) {
  const at = sheetLayer(true), box = h('div.pgCols');
  at.node.replaceChildren(h('div.sheetTop.pgTop', null, press('back', 'Back', at.close), h('b', null, title), ...tools), box);
  const update = build(box, at);
  update();
  const timer = setInterval(() => { if (!box.isConnected || $('sheet').hidden) clearInterval(timer); else safely(update); }, 500);
  return { ...at, box, update };
}
const pgCard = (title, note, ...kids) => h('section.pgCard', null, title ? h('div.pgHead', null, h('b', null, title), note instanceof Node ? note : note ? h('span.sub', null, note) : null) : null, ...kids);

// A list too long for the floating card gets the whole panel, so its choices show at once. at.close puts the card back.
function roomySheet(list) {
  if (list.scrollHeight - list.clientHeight > 4) $('sheet').classList.add('full');
}

// A layer over whatever sheet is showing; closing it returns to that sheet. With no sheet showing it is the sheet itself.
// Sheets float as a card over the tiles; full: true covers the whole panel instead (camera walls, big tiles).
function sheetLayer(full) {
  const sheet = $('sheet');
  // A fresh sheet drops every class the last one added (wide, the mouse's dark fmSheet, Discord's dcVol...), or the
  // next pop-up opened would wear that sheet's look.
  if (sheet.hidden) { sheet.replaceChildren(); sheet.className = ''; sheet.classList.toggle('full', !!full); sheet.hidden = false; return { node: sheet, close: closeSheet }; }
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

// A floating sheet stays inside the panel below the top bar (--sheet-top, used in the stylesheet), so the bar stays in
// view, and never runs past the bottom: what does not fit scrolls. Anything that scrolls and has more below its bottom
// edge gets .moreBelow, which the stylesheet shows as a soft fade. Watched here once for every way a sheet is opened
// (openSheet, sheetLayer, popup and the files that fill #sheet themselves).
(function watchSheet() {
  const sheet = $('sheet');
  if (!sheet) return;
  let queued = 0;
  const scrolls = (n) => { const y = getComputedStyle(n).overflowY; return y === 'auto' || y === 'scroll'; };
  const check = () => {
    queued = 0;
    if (sheet.hidden) return;
    const bar = $('topbar');
    const top = bar && !bar.hidden && !sheet.classList.contains('full') ? bar.offsetTop + bar.offsetHeight : 0;
    if (sheet.style.getPropertyValue('--sheet-top') !== top + 'px') sheet.style.setProperty('--sheet-top', top + 'px');
    for (const n of [sheet, ...sheet.querySelectorAll('*')]) {
      const more = n.clientHeight > 0 && n.scrollHeight - n.scrollTop - n.clientHeight > 4 && scrolls(n);
      if (more !== n.classList.contains('moreBelow')) n.classList.toggle('moreBelow', more);
    }
  };
  const soon = () => { if (!queued) queued = requestAnimationFrame(check); };
  new MutationObserver(soon).observe(sheet, { attributes: true, attributeFilter: ['hidden', 'class'], childList: true, subtree: true });
  sheet.addEventListener('scroll', soon, { capture: true, passive: true });
  window.addEventListener('resize', soon);
})();

// A video or picture in a pop-up. src: an address, or a path on the companion like /media/clip?t=...
// buttons: [label, onclick] shown beside the title (e.g. open in the browser).
function mediaPopup(title, src, video, buttons) {
  const pop = popup(title, [...(buttons || []).map(([label, onclick]) => h('button.pill.quiet', { onclick }, label)), ...(video ? [speakerButton('clips')] : [])]);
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
      ? speakerFor('clips', h('video', { src: url, controls: true, autoplay: true, playsInline: true, preload: 'auto', onerror: failed }))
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
// [kind, label, app]: app is the Add section the kind belongs to (its block under Sounds). Files may push [kind, label]
// alone: SOUND_APPS, then the kind's name, decide its app (see soundApp).
const SOUND_KINDS = [['timer', 'Timer finished', 'Everyday'], ['discord', 'Calls and messages', 'Discord'], ['door', 'Doorbell rings', 'Cameras and doorbell'],
  ['food', 'Order updates', 'Food delivery'], ['parcels', 'Parcel updates', 'Parcels'], ['sports', 'Any sports alert', 'Sports']];
const SOUND_APPS = { controllers: 'Games and controllers', whatsapp: 'WhatsApp', puffco: 'Puffco', monitors: 'IT and security', status: 'IT and security', threats: 'IT and security' };
// The sound a kind (or kind_part) plays when none is chosen, as its alertSound fallback, so Sounds shows it as on. Optional.
// Puffco's Ready glows unless something else is picked; a monitor of your own going down (and back up) is heard too.
const SOUND_DEFAULTS = { puffco_ready: 'glow', monitors_down: 'pulse', monitors_up: 'allclear' };
// The sound a kind (or kind_part) gets when it is first switched on under Sounds; Chime where none is given. New apps:
// give each event a sound that fits it here, adding an original one to SOUND_CHOICES (and SoundSynth.cs) if none does.
const SOUND_SUGGEST = { timer: 'kitchen', discord_call: 'ring', discord_note: 'blip', door: 'doorbell', food: 'counter', parcels: 'knock',
  controllers: 'lowbatt', whatsapp: 'blip', puffco_ending: 'tick', puffco_low: 'lowbatt', puffco_full: 'charged', puffco_clean: 'sparkle',
  status_down: 'pulse', status_up: 'allclear', threats: 'headsup' };
// Kinds whose alerts can each have their own sound, told apart by the start of the key ("ready:..."): saved as kind_part,
// and an empty one plays the kind's own sound. Sports moments are saved as sport_<moment> and played by sports.js itself.
const SOUND_PARTS = {
  puffco: [['ready', 'Ready to use'], ['ending', 'Session ending'], ['low', 'Battery low'], ['full', 'Fully charged'], ['clean', 'Time to clean']],
  discord: [['call', 'Calls'], ['note', 'Messages and mentions']],
  monitors: [['down', 'A monitor goes down'], ['up', 'A monitor is back up']],
  status: [['down', 'A service has an incident'], ['up', 'A service recovers']]
};
function soundApp(entry) {
  const [kind, , app] = entry;
  if (app) return app;
  if (SOUND_APPS[kind]) return SOUND_APPS[kind];
  if (/^puff/i.test(kind)) return 'Puffco';
  if (/^(controller|pad)/i.test(kind)) return 'Games and controllers';
  if (/^whatsapp/i.test(kind)) return 'WhatsApp';
  if (/^(monitor|status|threat|it)/i.test(kind)) return 'IT and security';
  return 'Other alerts';
}
// [id, label, group]: every sound the companion makes (SoundSynth.cs), in picker order within SOUND_GROUPS.
// Never rename an id: saved settings name them.
const SOUND_GROUPS = ['Gentle', 'Clear', 'Urgent', 'Sports and fun'];
const SOUND_CHOICES = [['off', 'Off'],
  ['chime', 'Chime', 'Gentle'], ['glow', 'Ready glow', 'Gentle'], ['blip', 'Message blip', 'Gentle'], ['tick', 'Soft tick', 'Gentle'],
  ['marimba', 'Marimba', 'Gentle'], ['harp', 'Harp sweep', 'Gentle'], ['allclear', 'All clear', 'Gentle'], ['headsup', 'Heads-up', 'Gentle'], ['charged', 'Charged', 'Gentle'], ['sparkle', 'Sparkle clean', 'Gentle'],
  ['homechime', 'Home chime', 'Gentle'], ['meeting', 'Meeting tone', 'Gentle'], ['platform', 'Platform chime', 'Gentle'],
  ['ping', 'Ping', 'Clear'], ['pop', 'Pop', 'Clear'], ['bell', 'Bell', 'Clear'], ['doorbell', 'Ding-dong', 'Clear'], ['counter', 'Order-up bell', 'Clear'],
  ['knock', 'Knock knock', 'Clear'], ['ring', 'Call ring', 'Clear'], ['lowbatt', 'Low battery', 'Clear'], ['arcade', 'Arcade coin', 'Clear'], ['onair', 'On air', 'Clear'], ['golive', 'Go live', 'Clear'], ['resupply', 'Supply drop', 'Clear'], ['windows', 'Windows notification', 'Clear'],
  ['alarm', 'Alarm beeps', 'Urgent'], ['kitchen', 'Kitchen timer', 'Urgent'], ['pulse', 'Alert pulse', 'Urgent'], ['buzzer', 'Final buzzer', 'Urgent'],
  ['fanfare', 'Fanfare', 'Sports and fun'], ['horn', 'Goal horn', 'Sports and fun'], ['whistle', 'Referee whistle', 'Sports and fun'],
  ['crowd', 'Crowd cheer', 'Sports and fun'], ['charge', 'Stadium organ', 'Sports and fun'], ['sad', 'Sad trombone', 'Sports and fun']];
// Sports moments that can each have their own sound; empty means the Sports alerts sound
const SPORT_MOMENTS = [['goal', 'Your side scores'], ['against', 'Other side scores'], ['win', 'Your side wins'], ['loss', 'Your side loses'], ['start', 'Kick-off, lights out'], ['lead', 'Lead change'], ['end', 'Full time, result, flag']];
const soundSettings = () => (S.config && S.config.sounds) || {};
function playSound(name, key, evenHere) {
  if (!name || name === 'off' || (!evenHere && (!inWidget || soundSettings().off))) return;
  const volume = soundSettings().volume == null ? 70 : soundSettings().volume;
  // A Test plays on the speaker shown in the editor even before that choice is saved ("" is Windows' default)
  const device = evenHere ? { device: soundSettings().device || '' } : {};
  api('do', { service: 'sounds', action: 'play', args: { sound: name, volume, key: key || '', ...device } }).catch(() => {});
}
// fallback: the sound when this kind has not been chosen yet (a sports tile with "Play a sound with alerts" ticked)
// through: it is heard even while pop-ups are held (happens.js)
function alertSound(kind, key, fallback, line, through) {
  if (alertMuted(kind) || (!through && holdsNow(kind, '', key))) return; // muted from a pop-up's Mute: no sound or keyboard card either
  const s = soundSettings(), part = String(key || '').split(':')[0];
  alertFlash(s, kind, part, key, line);
  const own = SOUND_PARTS[kind] && SOUND_PARTS[kind].some((p) => p[0] === part) ? s[kind + '_' + part] : '';
  playSound(own || s[kind] || fallback || SOUND_DEFAULTS[kind + '_' + part] || SOUND_DEFAULTS[kind] || 'off', kind + ':' + (key || ''));
}

// A brief card on the Centerpiece keyboard's screen when an alert fires: off by default, switched on per alert row on
// the Sounds page (sounds.flash, keyed like the row: kind or kind_part). Works whether that row's sound is on or off. Only the
// panel sends it, and the companion drops a repeat of the same key within a minute. line: what happened, if the app has it.
function alertFlash(s, kind, part, key, line) {
  const f = s.flash || {};
  // Sports moments are rows of their own (sport_<moment>, Sounds page), falling back to the Sports alerts row
  const own = kind === 'sports' && f['sport_' + part] ? 'sport_' + part
    : SOUND_PARTS[kind] && SOUND_PARTS[kind].some((p) => p[0] === part) ? kind + '_' + part : kind;
  if (!inWidget || s.off || !f[own]) return; // 'Alert sounds on' off quiets the flashes too
  const entry = SOUND_KINDS.find((x) => x[0] === kind) || [kind, kind];
  const partLabel = ((SOUND_PARTS[kind] || []).find((p) => p[0] === part) || [])[1];
  api('do', { service: 'centerpiece', action: 'overlayFlash', args: { word: entry[2] || entry[1], line: String(line || partLabel || entry[1]).slice(0, 60), key: kind + ':' + (key || '') } }).catch(() => {});
}

// A small card over the tiles for quick controls, closed by tapping outside it.
function popup(title, extra) {
  const at = sheetLayer();
  const body = h('div.popBody');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, title), ...(extra || [])), body);
  return { node: at.node, body, close: at.close };
}

/* ---------- Pop-ups: a close x and Mute on each ---------- */
// Every pop-up card (.spAlert) gets a small x and a Mute button. Mutes are kept with the sounds (S.config.sounds.mute:
// kind -> until, in ms; 0 means until turned back on), so every screen and the editor's Sounds page see them.
const ALERT_NAMES = { sports: 'Sports', parcels: 'Parcels', food: 'Food order', calendar: 'Calendar', it: 'IT monitor', streams: 'Streams and videos',
  transport: 'Travel', controllers: 'Controller', hass: 'Home Assistant', obs: 'OBS', puffco: 'Puffco', whatsapp: 'WhatsApp' };
const ALERT_MUTE_TIMES = [[15, '15 minutes'], [60, '1 hour'], [240, '4 hours'], [480, '8 hours'], [1440, '24 hours'], [0, 'Until I turn them back on']];
const alertName = (kind) => ALERT_NAMES[kind] || kind;
// Only the person's own mutes. Pop-ups held for a while, or by a focus (notes.js holdPopup), are caught in alertControls.
function alertMuted(kind) {
  /* holdPopup: asked through happens.js holdsNow */
  const until = (soundSettings().mute || {})[kind];
  return until === 0 || (typeof until === 'number' && until > Date.now());
}
// minutes: how long (0: until turned back on); null unmutes.
function alertMute(kind, minutes) {
  if (!S.config) return;
  const s = S.config.sounds = S.config.sounds || {};
  const m = { ...(s.mute || {}) };
  for (const [k, until] of Object.entries(m)) if (until && until <= Date.now()) delete m[k]; // ended ones are tidied away
  if (minutes == null) delete m[kind]; else m[kind] = minutes ? Date.now() + minutes * 60000 : 0;
  s.mute = m;
  save();
}
// Adds the x and Mute to a pop-up. close is the pop-up's own close (so its queue moves on). through: shown even while
// pop-ups are held; any other waits on the list then (happens.js).
function alertControls(box, close, kind, through) {
  if (!through && alertHoldBox(box, close, kind)) return;
  const menu = h('div.saMuteMenu', { hidden: true },
    h('b', null, 'Mute ' + alertName(kind) + ' pop-ups'),
    h('div.saMuteTimes', null, ALERT_MUTE_TIMES.map(([min, label]) => h('button.pill.quiet', { onclick: (e) => {
      e.stopPropagation();
      alertMute(kind, min);
      toast(alertName(kind) + ' pop-ups and their sounds are muted ' + (min ? 'for ' + label : 'until you turn them back on (Sounds, in the editor)') + '.');
      box.saHold = false; close();
    } }, label))));
  const toggle = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; box.saHold = !menu.hidden; box.classList.toggle('saMenuOpen', !menu.hidden); };
  box.append(h('div.saTools', null,
    h('button.saTool', { 'aria-label': 'Mute ' + alertName(kind) + ' pop-ups', title: 'Mute', onclick: toggle }, icon('speakerOff')),
    h('button.saTool', { 'aria-label': 'Close', title: 'Close', onclick: (e) => { e.stopPropagation(); box.saHold = false; close(); } }, icon('close'))), menu);
}
// Closes a pop-up after ms, but not while its Mute menu is open (it waits until that is closed).
function alertLater(box, close, ms) {
  const tick = () => { if (!box.isConnected) return; if (box.saHold) setTimeout(tick, 1500); else close(); };
  setTimeout(tick, ms);
}

/* ---------- Start ---------- */

function start() {
  document.documentElement.dataset.place = inWidget ? 'widget' : 'editor';
  if (!inWidget) document.title = 'TileDock editor';
  if (standalone) {
    document.title = 'TileDock panel';
    // Said on this screen's first start only (the companion cannot tell whether iCUE's own dashboard is on); the
    // Panels page in the editor keeps the reminder.
    if (!localStorage.getItem('icueNoticeShown')) {
      localStorage.setItem('icueNoticeShown', '1');
      setTimeout(() => toast('Running without iCUE. Turn off iCUE\'s own dashboard on the Edge, or close iCUE, so it is not running underneath this.'), 1500);
    }
  }
  applyTheme();
  layout();
  window.addEventListener('resize', () => {
    if (!S.config) return;
    if (inWidget && slotIsReal()) matchSlot();
    layout();
  });
  startEditing();
  if (!popout) watchSwipes(); // a pop-out has no pages to swipe
  // Tapping beside a pop-up card closes it.
  $('scrim').addEventListener('click', () => { closeSheet(); });
  // Clicks are ignored for a moment after a gesture opens something (see quietClicks).
  document.addEventListener('click', (e) => { if (Date.now() < quietUntil) { e.stopPropagation(); e.preventDefault(); } }, true);
  poll().then(() => { if (S.config && inWidget && slotIsReal() && matchSlot()) layout(); });
}

// Remembers the size of the slot this panel sits in, so the editor can show it exactly.
function matchSlot() {
  // Not while an app rule shows another panel here: this screen's size belongs to its own panel.
  if (S.home && S.panel !== S.home) return false;
  const [w, h] = nativeSize(), p = panel();
  if (p.w === w && p.h === h) return false;
  p.w = w; p.h = h;
  save();
  return true;
}

// On the Xeneon Edge without iCUE, a tap on the panel hands the focus straight back to the game or app in front
// (companion\Standalone.cs), except while a text box here has it, so the touch keyboard can still type into it.
if (standalone) (() => {
  const isText = (e) => !!e && e.matches && e.matches('textarea, [contenteditable=""], [contenteditable="true"], input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=color]):not([type=file])');
  let was = false;
  const tell = (on) => { if (on === was) return; was = on; api('typing', { on }).catch(() => {}); };
  document.addEventListener('focusin', (e) => tell(isText(e.target)));
  document.addEventListener('focusout', () => setTimeout(() => tell(document.hasFocus() && isText(document.activeElement)), 0));
  window.addEventListener('blur', () => tell(false));
  // A tap back on the text box that still had the focus brings the window back without a focusin.
  window.addEventListener('focus', () => tell(isText(document.activeElement)));
})();

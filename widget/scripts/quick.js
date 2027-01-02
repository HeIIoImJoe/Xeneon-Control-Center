// The quick menu: a right click, or a tap with two fingers, anywhere on the panel opens the same small menu beside the
// pointer, on every page. It lists the tiles you chose, and beside them the chosen one's options as live sliders,
// switches and buttons. A tile need not be on the page that shows.
//
// S.config.quickMenu is your own menu: [{ app, name, icon, items }], app being a name in QUICK_APPS or '' for a group of
// your own. Without items a group has the usual ones, and without quickMenu the menu follows the tiles on your pages.
// An item is a string, or an object { do: string, label } (renamed) or { label, icon, steps } (the person's own action):
//   level:<slider source>  switch:<TOGGLES id>  menu:<menus id>  cap:<CAPTURE_BUTTONS id>
//   do:<QUICK_DO id>, with @<tile id> for one that belongs to a certain tile
// Nothing here runs or reads anything until the menu is opened.

/* ---------- Actions that are not already a slider, switch or list elsewhere ---------- */

// Every tile on any page, this panel's first.
const quickTiles = () => [...(panel() ? panel().tiles : []), ...Object.values(S.config.panels).filter((p) => p !== panel()).flatMap((p) => p.tiles || [])];
const quickPrinter = () => bambuFind((quickTiles().find((t) => t.serial && /^bambu/.test(t.type)) || {}).serial) || bambuFind();
const quickPlayer = () => {
  const from = (quickTiles().find((t) => t.type === 'media') || {}).from;
  return from === 'windows' ? 'media' : from === 'spotify' ? 'spotify' : from || ownMusic() ? 'ytm' : 'media';
};
const quickTimer = (t, v) => { localStorage.setItem('timer:' + t.id, JSON.stringify(v)); update(); };
const quickTell = (words, go) => async () => { if (await go() !== undefined) toast(words); };
const quickPrint = (run) => () => { const p = quickPrinter(); return p ? run(p) : toast('No printer yet.'); };

// id: [name, icon, run(tile), how, the tile type it belongs to]. how: 'stay' keeps the menu open, 'twice' also asks for a second tap.
const QUICK_DO = {
  play: ['Play or pause', 'play', () => act(quickPlayer(), 'toggle'), 'stay'],
  previous: ['Previous', 'previous', () => act(quickPlayer(), 'previous'), 'stay'],
  next: ['Next', 'next', () => act(quickPlayer(), 'next'), 'stay'],
  queue: ['Up next', 'list', () => (ownMusic() ? openMusic('Queue') : queueSheet())],
  browse: ['Browse music', 'full', () => openMusic()],
  player: ['Choose the player', 'music', () => playerSheet()],
  swap: ['Swap speakers', 'swap', () => swapOutput()],
  onlyApp: ['Hear one app', 'speakerOff', () => onlyAppSheet()],
  saveMix: ['Save this mix', 'mixer', () => saveMixSheet()],
  sonar: ['Sonar presets and output', 'mixer', () => sonarSheet('master')],
  prism: ['Prism lighting', 'light', () => prismPage()],
  clipFolder: ['Open the clips folder', 'folder', () => act('moments', 'folder'), 'stay'],
  nvidiaFolder: ['Open the clips folder', 'folder', () => act('nvidia', 'folder'), 'stay'],
  printer: ['Printer settings', 'settings', () => bambuPage((quickPrinter() || {}).serial || '')],
  printSpeed: ['Print speed', 'gauge', quickPrint((p) => bambuControls(p).speed.onclick())],
  printLight: ['Printer light', 'light', quickPrint((p) => act('bambu', 'light', { serial: p.serial, on: !p.light })), 'stay'],
  printPause: ['Pause or resume the print', 'pause', quickPrint((p) => act('bambu', p.state === 'pause' ? 'resume' : 'pause', { serial: p.serial })), 'stay'],
  printStop: ['Stop the print', 'stop', quickPrint((p) => act('bambu', 'stop', { serial: p.serial })), 'twice'],
  printCamera: ['Printer camera', 'video', quickPrint((p) => openCamera('bambu:' + p.serial))],
  leave: ['Leave voice', 'hangUp', () => act('discord', 'leave'), 'stay'],
  missed: ['What you missed', 'chat', () => dcMissedSheet()],
  screens: ['Screens', 'screen', () => screenPopup()],
  screensOff: ['Screens off', 'power', () => act('display', 'sleep'), 'twice'],
  lock: ['Lock this PC', 'lock', () => act('power', 'lock')],
  msi: ['All MSI settings', 'screen', () => msiSheet()],
  taskManager: ['Task Manager', 'chip', () => act('system', 'taskManager')],
  speed: ['Test the speed', 'gauge', () => act('speed', 'start')],
  obsRecord: ['Start or stop recording', 'video', () => act('obs', 'record', { to: (obsNow().record || {}).active ? 'stop' : 'start' }), 'twice'],
  obsReplay: ['Save the replay', 'restart', quickTell('Saving the replay...', () => act('obs', 'replay', { to: 'save' })), 'stay'],
  obsMark: ['Mark this moment', 'flag', quickTell('Marked.', () => act('obs', 'mark')), 'stay'],
  obsAudio: ['OBS sound', 'mixer', () => obsAudioSheet()],
  obsItems: ['Scene items', 'layers', () => obsItemsSheet()],
  keyOverlay: ['Keyboard overlay', 'screen', () => cpOverlay()],
  puffHeat: ['Start or stop heating', 'bolt', () => puffAct('heat', { on: !(puffDevice() || {}).heating }), 'twice'],
  puffStealth: ['Stealth', 'moon', () => puffAct('stealth', { on: !(puffDevice() || {}).stealth }), 'stay'],
  puffLantern: ['Lantern', 'light', () => puffAct('lantern', { on: !(puffDevice() || {}).lantern }), 'stay'],
  puffDabs: ['Dabs and cleaning', 'calendar', () => puffDabsSheet()],
  webcamCentre: ['Recentre the webcam', 'centre', () => webcamDo('centre'), 'stay'],
  budsAgain: ['Reconnect the Buds', 'restart', quickTell('Your Buds answered.', () => act('buds', 'reconnect')), 'stay'],
  pads: ['Controllers', 'game', () => padSheet()],
  friends: ['Steam friends', 'people', () => gmFriendsSheet()],
  bigPicture: ['Steam Big Picture', 'screen', () => act('games', 'bigPicture', { on: true })],
  joinNext: ['Join the next meeting', 'video', () => { const e = calUpcoming(calData(), Date.now()).find((x) => x.join); if (e) calJoin(e); else toast('No meeting with a link is coming up.'); }],
  outlook: ['Open Outlook', 'calendar', () => calOpenOutlook()],
  parcelsNow: ['Check your parcels', 'repeat', quickTell('Checking your parcels.', () => act('parcels', 'refresh')), 'stay'],
  travel: ['Trains you follow', 'train', () => trFollowSheet()],
  place: ['Your location', 'home', () => worldHomeSheet()],
  worldFeed: ['World feed', 'list', () => wwFeedSheet()],
  worldMoney: ['World markets', 'gauge', () => wwMoneySheet()],
  liveNews: ['Live news channels', 'video', () => wwLiveSheet(quickTiles().find((t) => QUICK_ABOUT[t.type] === 'world') || {})],
  sounds: ['Alert sounds', 'bell', () => openSounds()],
  updates: ['Updates', 'download', () => updateSheet()],
  // These belong to one tile, wherever it is, so each such tile has its own.
  timerSet: ['Set a time', 'timer', (t) => timerSheet(t, (v) => quickTimer(t, v)), '', 'timer'],
  ...Object.fromEntries([5, 15, 30].map((m) => ['timer' + m, [m + ' minutes', 'timer', (t) => quickTimer(t, { end: Date.now() + m * 60000, length: m * 60 }), '', 'timer']])),
  press: ['Press it', 'bolt', null, 'stay', 'button'],
  folder: ['Open the folder', 'folder', (t) => { if (!panel().tiles.includes(t)) return toast('That folder is on another panel.'); S.folder = t.id; layout(); }, '', 'folder'],
  note: ['Edit the note', 'edit', (t) => noteEdit(t), '', 'note'],
  newNote: ['New note', 'add', (t) => nbCreate(t), '', 'stickies'],
  count: ['Change the date', 'calendar', (t) => countdownSheet(t), '', 'countdown'],
  zones: ['World clocks', 'globe', (t) => zoneSheet(t), '', 'worldclock'],
  weather: ['The whole forecast', 'weather', (t) => weatherSheet(t), '', 'weather'],
  freeTimes: ['My free times', 'copy', (t) => calFreeSheet(t), '', 'calendar'],
  hass: ['On or off', 'power', (t) => (hassRuns(t.entity) ? hassRun(t.entity) : hassCall(t.entity, 'toggle')), 'stay', 'hass'],
  itCheck: ['Check them all now', 'restart', (t) => act('it', 'check', { tile: t.id }), 'stay', 'itmon'],
  patch: ['Patch Tuesday', 'shield', (t) => itPatchSheet(t), '', 'itthreats'],
  issPass: ['When it passes over', 'clock', (t) => issPassSheet(t), '', 'issTracker'],
  issCrew: ['Who is up there', 'people', () => issCrewSheet()],
  quakes: ['All the earthquakes', 'list', (t) => quSheet(t), '', 'liveQuakes'],
  views: ['Views', 'more', (t) => wwViewSheet(t), '', 'worldwatch'],
  builds: ['All the builds', 'list', (t) => ldSheet(t), '', 'loadouts'],
  myBuilds: ['My builds', 'star', (t) => ldSheet(t, LD_MINE), '', 'loadouts'],
  waAll: ['All messages', 'chat', (t) => waAllSheet(waNow() || {}, t.hidePreview), '', 'whatsapp']
};

/* ---------- The tiles in the menu, and their usual options ---------- */

const quickEach = (...ids) => () => quickTiles().flatMap((t) => ids.filter((id) => QUICK_DO[id][4] === t.type).map((id) => 'do:' + id + '@' + t.id));
// app: [name, icon, the part of the app's data it shows, its usual options]
const QUICK_APPS = {
  everyday: ['Everyday', 'star', '', () => ['level:out', 'level:bright', 'switch:mic', 'switch:hold', 'do:play', 'do:screens', myLooks().length ? 'menu:looks' : 'menu:backgrounds', 'menu:power']],
  sonar: ['Sonar', 'mixer', 'sonar', ['level:sonar:master', 'level:sonar:game', 'level:sonar:chatRender', 'level:sonar:media', 'level:sonar:chatCapture', 'level:chatmix', 'do:sonar', 'do:prism', 'do:swap', 'switch:streamer']],
  moments: ['Moments', 'video', 'moments', ['cap:moments:clip', 'cap:moments:desktop', 'cap:moments:mic', 'cap:moments:toggle', 'menu:moments', 'do:clipFolder']],
  printer: ['Printer', 'printer', 'bambu', ['do:printLight', 'do:printPause', 'do:printSpeed', 'do:printCamera', 'do:printer', 'do:printStop']],
  lights: ['Lights', 'light', 'lights', ['level:light', 'switch:lights', 'menu:lights', 'switch:pcSync', 'switch:tvSync', 'menu:nanoleafMore', 'do:prism']],
  media: ['Music', 'music', 'ytm', () => [quickPlayer() === 'ytm' ? 'level:ytm' : 'level:out', 'do:previous', 'do:play', 'do:next', ...(quickPlayer() === 'ytm' ? ['do:queue', 'do:browse'] : ['do:player']), 'menu:output']],
  discord: ['Discord', 'chat', 'discord', ['level:sonar:chatRender', 'level:in', 'switch:discordMic', 'switch:discordDeafen', 'do:leave', 'menu:discord', 'do:missed']],
  button: ['Your buttons', 'bolt', '', quickEach('press')],
  cameras: ['Cameras', 'video', 'cameras', ['menu:cameras', 'menu:doorbell', 'menu:cctv']],
  sound: ['PC sound', 'speaker', 'audio', ['level:out', 'level:in', 'switch:mic', 'menu:output', 'menu:input', 'do:swap', 'do:onlyApp', 'do:saveMix']],
  nvidia: ['NVIDIA capture', 'video', 'nvidia', ['cap:nvidia:save', 'cap:nvidia:replay', 'cap:nvidia:record', 'cap:nvidia:screenshot', 'menu:nvidia', 'do:nvidiaFolder']],
  screens: ['Screens', 'screen', 'display', ['level:bright', 'switch:nightLight', 'switch:hdr', 'do:screens', 'menu:monitorInput', 'do:msi', 'do:screensOff']],
  puffco: ['Puffco', 'bolt', 'puffco', ['do:puffHeat', 'do:puffStealth', 'do:puffLantern', 'menu:puffco', 'do:puffDabs']],
  webcam: ['Webcam', 'video', 'webcam', () => ['do:webcamCentre', 'switch:webcamTracking', 'level:webcamZoom', ...webcamSpots().map((x) => ({ label: x.name, icon: 'pin', steps: [{ kind: 'control', text: 'panel.webcam', body: JSON.stringify({ id: x.id }) }] })), 'menu:webcam']],
  buds: ['Galaxy Buds', 'headphones', 'buds', ['level:out', 'switch:budsAnc', 'switch:budsAmbient', 'menu:buds', 'do:budsAgain']],
  obs: ['OBS', 'video', 'obs', ['do:obsReplay', 'do:obsMark', 'menu:obs', 'do:obsAudio', 'do:obsItems', 'do:obsRecord']],
  keyboard: ['Centerpiece', 'game', 'centerpiece', ['level:kbright', 'switch:cpLegends', 'do:keyOverlay', 'menu:setups']],
  games: ['Games', 'game', 'games', ['level:sonar:game', 'level:sonar:chatRender', 'cap:moments:clip', 'menu:setups', 'do:friends', 'do:pads', 'do:bigPicture', 'switch:hold']],
  hass: ['Home Assistant', 'home', 'hass', () => quickTiles().filter((t) => t.type === 'hass' && (hassToggles(t.entity) || hassRuns(t.entity))).map((t) => 'do:hass@' + t.id)],
  calendar: ['Calendar', 'calendar', 'calendar', () => ['do:joinNext', 'do:outlook', ...quickEach('freeTimes')()]],
  whatsapp: ['WhatsApp', 'chat', 'whatsapp', () => [...quickEach('waAll')(), 'switch:waWeb', 'switch:hold']],
  timer: ['Timers', 'timer', '', quickEach('timer5', 'timer15', 'timer30', 'timerSet')],
  notes: ['Notes', 'edit', 'notes', quickEach('newNote', 'note')],
  weather: ['Weather and dates', 'weather', '', quickEach('weather', 'zones', 'count')],
  network: ['Network', 'globe', 'network', ['switch:wifi', 'switch:bluetooth', 'switch:hotspot', 'menu:networks', 'menu:devices', 'do:speed']],
  vpn: ['VPN', 'shield', 'vpn', ['switch:vpn', 'menu:vpn', 'menu:networks']],
  parcels: ['Parcels', 'download', 'parcels', ['do:parcelsNow', 'menu:parcels']],
  travel: ['Travel', 'train', 'transport', ['do:travel']],
  world: ['World and space', 'globe', 'worldwatch', () => [...quickEach('views')(), 'do:worldFeed', 'do:worldMoney', 'do:liveNews', ...quickEach('issPass', 'quakes')(), 'do:issCrew', 'do:place']],
  loadouts: ['COD loadouts', 'game', 'loadouts', quickEach('builds', 'myBuilds')],
  it: ['IT monitoring', 'shield', 'it', quickEach('itCheck', 'patch')],
  folder: ['Folders', 'folder', '', quickEach('folder')],
  looks: ['Looks', 'palette', 'wallpapers', ['menu:looks', 'menu:backgrounds', 'menu:wallpapers', 'level:bright']],
  pc: ['This PC', 'chip', 'system', ['switch:awake', 'do:taskManager', 'do:lock', 'do:screensOff', 'menu:power']]
};
// Which of these a tile's type, switch or menu belongs to, where it is not the name above.
const QUICK_ABOUT = Object.fromEntries(Object.entries({
  sound: 'mixer winmixer out in app mic speaker output input', sonar: 'chatmix streamer', media: 'ytm music', moments: 'clips', printer: 'bambu bambuCam bambuLight',
  discord: 'discordMic discordDeafen', lights: 'light nanoleafLayouts nanoleafMore lightwall screenSync pcSync tvSync', screens: 'bright msi monitorInput nightLight hdr',
  network: 'wifi bluetooth hotspot radios networks devices speed', pc: 'power awake sensor top', obs: 'obsscenes obsaudio obsstats obsbutton', cameras: 'doorbell cctv',
  keyboard: 'centerpiece fmmouse cpLegends kbright setups', puffco: 'puffcoDabs', buds: 'budsAnc budsAmbient', webcam: 'webcamTracking', games: 'controllers',
  calendar: 'calendarNext calendarWeek', travel: 'tflStatus tflArrivals railBoard busStop tripTime', world: 'worldwatch worldfeed worldmarkets worldlive issTracker liveQuakes',
  whatsapp: 'waWeb', looks: 'looks backgrounds wallpapers', notes: 'note stickies', weather: 'worldclock countdown', it: 'itmon itthreats'
}).flatMap(([app, names]) => names.split(' ').map((n) => [n, app])));
const quickAbout = (t) => {
  const what = t.type === 'fader' ? (t.source || 'out').split(':')[0] : t.type === 'capbutton' ? t.what.split(':')[0] : t.type === 'clips' ? (t.from === 'nvidia' ? 'nvidia' : 'moments') : ['toggle', 'menu'].includes(t.type) ? t.what : t.type;
  return QUICK_ABOUT[what] || what;
};
// The usual menu: everyday things, then the tiles you have on any page, eight in all. The rest are a tap away in its settings.
const quickGroups = () => {
  if (S.config.quickMenu) return S.config.quickMenu;
  const have = new Set(quickTiles().map(quickAbout));
  return Object.keys(QUICK_APPS).filter((app) => app === 'everyday' || have.has(app)).slice(0, 8).map((app) => ({ app }));
};
const quickApp = (g) => (Object.prototype.hasOwnProperty.call(QUICK_APPS, g.app) ? QUICK_APPS[g.app] : ['My actions', 'star', '', []]);
const quickUsual = (g) => { const list = quickApp(g)[3]; return [...new Set(typeof list === 'function' ? list() : list)]; };
const quickItems = (g) => g.items || quickUsual(g);

/* ---------- One item ---------- */

// Lists named after their app alone would not say what opens.
const QUICK_LISTS = { moments: 'Moments clips', nvidia: 'NVIDIA clips', discord: 'Servers and channels', vpn: 'VPN countries', buds: 'Buds settings', webcam: 'Webcam page', puffco: 'Puffco settings', bambu: 'Printer settings' };

// { label, icon, and one of: level (a slider), on + set (a switch), run + how (a button) }, or null for something no longer there.
function quickItem(item) {
  const x = typeof item === 'string' ? { do: item } : item || {};
  if (x.steps) return { label: x.label || 'Your action', icon: x.icon || 'bolt', how: 'stay', run: () => runSteps(x.steps) };
  const [, kind, id] = /^(\w+):(.+)$/.exec(x.do || '') || [], named = (it) => (x.label ? { ...it, label: x.label } : it);
  const of = (all) => (Object.prototype.hasOwnProperty.call(all, id) ? all[id] : null);
  if (kind === 'level') {
    const [from, ...rest] = id.split(':'), s = from === 'sonar' && !SONAR[rest.join(':')] ? null : source(id, {});
    if (!s || !s.label) return null;
    // An app or a screen goes by its name, not its id.
    const known = ['app', 'bright'].includes(from) && rest.length && sourceOptions().find((o) => o[0] === id);
    return named({ label: known ? known[1].replace(/^(App: |Brightness, )/, '') : s.label, icon: s.icon, level: s, mix: id === 'chatmix' });
  }
  if (kind === 'switch') { const s = of(TOGGLES); return s && named({ label: s[0], icon: s[1], off: s[2], on: s[3], set: s[4] }); }
  if (kind === 'menu') { const m = menus[id]; return m ? named({ label: QUICK_LISTS[id] || m[0], icon: m[1], run: () => m[2]() }) : null; }
  if (kind === 'cap') {
    const c = of(CAPTURE_BUTTONS);
    return c && named({ label: c[2], icon: c[3], how: 'stay', run: () => (captureReady(c[0], null, c[1]) ? capPress(c[0], c[1], capSaid) : toast(captureStatus(c[0]))), on: (d) => capOn(id, d[c[0]] || {}) });
  }
  if (kind === 'do') {
    const [name, tileId] = id.split('@'), a = Object.prototype.hasOwnProperty.call(QUICK_DO, name) && QUICK_DO[name];
    const t = a && a[4] ? quickTiles().find((x) => x.id === tileId && x.type === a[4]) : {};
    if (!a || !t) return null;
    // The button as its tile has it, so asking first, on and off, and its answer all work as they do there.
    if (name === 'press') { const own = h('div'); TYPES.button.build(t, own, { w: 2, h: 2 }); return named({ label: t.label || 'Button', icon: t.icon || a[1], how: 'stay', run: () => own.querySelector('button').onclick() }); }
    const own = t.label || (name === 'hass' ? hassName(t.entity) : ''), only = quickTiles().filter((x) => x.type === a[4]).length < 2;
    return named({ label: own && ['hass', 'note', 'folder'].includes(name) ? own : !a[4] || only || !own ? a[0] : own + ': ' + a[0], icon: a[1], run: () => a[2](t), how: a[3] });
  }
  return null;
}

/* ---------- The menu ---------- */

const quickAt = { x: 0, y: 0, touch: false }; // the last press: where the menu opens, and whether a finger made it
const byMouse = () => !quickAt.touch;
let quickBox = null; // { shade, node, live } while the menu is open

function quickClose() {
  if (!quickBox) return;
  quickBox.shade.remove(); quickBox.node.remove(); sheetUpdaters.delete(quickBox.live);
  quickBox = null;
}

// The part of the app's data an action reads. Away from its tile nothing else asks for it.
const quickNeed = (item) => { const id = typeof item === 'string' ? item : item.do, app = id && Object.values(QUICK_APPS).find((a) => a[2] && (typeof a[3] === 'function' ? a[3]() : a[3]).includes(id)); return app ? app[2] : ''; };

function quickRow(x, need) {
  const run = () => { if (x.how !== 'stay') quickClose(); return need && x.how !== 'stay' ? sheetFor(need, x.run, false) : x.run(); };
  if (x.level) {
    const look = { label: x.label, across: true, double: null }, f = x.mix ? chatMixSlider(look) : fader({ ...x.level, ...look });
    return { node: f.node, ready: (d) => { f.update(d); return !f.node.classList.contains('missing'); } };
  }
  if (x.how === 'twice') return { node: twoTap('.quickDo', x.icon, x.label, run), ready: () => true };
  const node = h('button.quickDo', null, icon(x.icon), h('span', null, x.label));
  let on;
  node.onclick = () => (x.set ? x.set(!on) : run());
  return { node, ready: (d) => {
    if (!x.on) return true;
    on = x.on(d);
    if (x.set) { setIcon(node.firstChild, on ? x.icon : x.off); node.setAttribute('aria-pressed', String(!!on)); }
    node.classList.toggle('on', !!on);
    return !x.set || on !== undefined && on !== null;
  } };
}

// The one menu, the same wherever it is opened. Tiles down the side, the chosen one's options beside them.
// app: the one to open at (the top bar), in the menu for now if it is not one of yours.
function openQuick(app) {
  quickClose();
  const own = quickGroups(), groups = app && !own.some((g) => g.app === app) ? [...own, { app }] : own, { x, y } = quickAt, title = h('b'), list = h('div.quickList'), none = h('p.sub.quickNone'), rail = h('div.quickRail');
  let at = Math.max(0, groups.findIndex((g) => (app ? g.app === app : (g.name || g.app) === localStorage.getItem('quickApp')))), rows = [], born = 0;
  const shade = h('div.quickShade', { onclick: quickClose });
  const node = h('div.quickMenu.noSwipe', { role: 'dialog', 'aria-label': 'Quick menu' }, rail, h('div.quickSide', null,
    h('div.quickTop', null, title, popout ? null : press('edit', 'Change this menu', () => { const now = at; quickClose(); openQuickEdit(own[now] ? now : null); }), press('close', 'Close', quickClose)), list, none));
  // Beside the pointer, and wholly inside the panel, whatever the menu's height.
  const put = () => {
    const r = $('stage').getBoundingClientRect(), k = S.scale || 1;
    node.style.left = clamp((x - r.left) / k + 6, 8, Math.max(8, r.width / k - node.offsetWidth - 8)) + 'px';
    node.style.top = clamp((y - r.top) / k + 6, 8, Math.max(8, r.height / k - node.offsetHeight - 8)) + 'px';
  };
  const live = (d) => {
    const away = [];
    for (const r of rows) { if (r.need) for (const k of r.need.split(' ')) d[k]; const ready = r.ready(d); r.node.hidden = !ready; if (!ready) away.push(r.label); }
    // What is not there now is named, once its app has had time to answer.
    setText(none, !rows.length ? (groups.length ? 'Nothing here yet.' : 'This menu is empty.') + ' The pencil adds to it.' : away.length && Date.now() - born > 2500 ? 'Not available now: ' + away.join(', ') : '');
    put();
  };
  const show = (i) => {
    const g = groups[at = i];
    born = Date.now();
    rows = g ? quickItems(g).map((item) => [quickItem(item), quickNeed(item)]).filter(([it]) => it).map(([it, need]) => ({ label: it.label, need, ...quickRow(it, need) })) : [];
    title.textContent = g ? g.name || quickApp(g)[0] : 'Quick menu';
    list.replaceChildren(...rows.map((r) => r.node));
    list.scrollTop = 0;
    [...rail.children].forEach((b, n) => b.setAttribute('aria-pressed', String(n === i)));
    watch(() => live(S.data));
    pollSoon();
  };
  rail.append(...groups.map((g, i) => h('button', { onclick: () => { localStorage.setItem('quickApp', g.name || g.app); show(i); } }, icon(g.icon || quickApp(g)[1]), h('span', null, g.name || quickApp(g)[0]))));
  rail.hidden = groups.length < 2;
  quickBox = { shade, node, live };
  $('stage').append(shade, node);
  sheetUpdaters.add(live);
  show(at);
}

// Opens the menu, unless the panel is being edited or something must be answered first.
function quickAsk(el) {
  if (S.editing || !S.config || !panel() || el.closest('#note, .nbRinging, .quickMenu')) return false;
  openQuick();
  return true;
}

(function watchQuick() {
  const stage = $('stage'), down = new Map();
  let first = null;
  stage.addEventListener('pointerdown', (e) => {
    Object.assign(quickAt, { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' });
    if (!quickAt.touch) return;
    if (e.isPrimary) { down.clear(); S.twoFinger = false; first = { el: e.target, at: Date.now(), x: e.clientX, y: e.clientY }; }
    down.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // A third finger, or a second one that comes late or far away, is two hands at work rather than one tap.
    if (!first || down.size !== 2 || Date.now() - first.at > 250 || Math.hypot(e.clientX - first.x, e.clientY - first.y) > 320) { if (down.size > 1) first = null; }
    else first.two = true;
  }, true);
  stage.addEventListener('pointermove', (e) => { const p = down.get(e.pointerId); if (p && first && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 18) first = null; }, true);
  const up = (e) => {
    if (!down.delete(e.pointerId)) return;
    if (e.type === 'pointercancel' || (first && Date.now() - first.at > 500)) first = null;
    if (first && first.two) S.twoFinger = true; // the sliders under the fingers leave this one alone (core.js)
    if (down.size || !S.twoFinger) return;
    const { el, x, y } = first || {};
    first = null;
    setTimeout(() => { S.twoFinger = false; });
    if (!el) return;
    Object.assign(quickAt, { x, y });
    if (quickAsk(el)) quietClicks(600);
  };
  stage.addEventListener('pointerup', up, true);
  stage.addEventListener('pointercancel', up, true);
  // After the panel's own handlers: a part with a right click of its own (a chat name, a house chip) keeps it.
  stage.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.quickMenu')) return e.preventDefault();
    if (e.defaultPrevented || quickAt.touch || e.target.closest('input, textarea, select, [contenteditable]')) return;
    Object.assign(quickAt, { x: e.clientX, y: e.clientY });
    if (quickAsk(e.target)) e.preventDefault();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') quickClose(); });
})();

/* ---------- The same controls in the top bar ---------- */

// One item as a small button: a level mutes and shows its number, a switch turns on and off, the rest are pressed.
function barControl(item, x, app) {
  const it = quickItem(item), need = quickNeed(item);
  if (!it || it.how === 'twice') return null; // something that asks for a second tap is too easy to hit up here
  const s = it.level, number = h('span.bpText'), name = h('span.bpText', null, x.words ? it.label : '');
  let now;
  const b = press(it.icon, it.label, () => {
    if (s) { if (s.tap && !it.mix) s.tap(!now.muted); else openQuick(app); } else if (it.set) it.set(!now);
    else if (need && it.how !== 'stay') sheetFor(need, it.run, false); else it.run();
  });
  return { node: h('span.bpControl', null, b, name, s && !x.noLevels ? number : null), update: (d) => {
    if (need) d[need]; // keeps the companion sending it
    if (!s && !it.on) return true;
    now = s ? s.get(d) : it.on(d);
    if (now === undefined || now === null) return !!it.run;
    const on = s ? !now.muted : !!now, off = s ? s.iconOff : it.off;
    setIcon(b.firstChild, !on && off ? off : it.icon);
    b.classList.toggle('on', !s && on);
    b.classList.toggle('alert', !on && !!off && off !== it.icon); // muted
    if (s) setText(number, it.mix ? chatMixWords(chatMix.got.value) : Math.round(now.value) + '%');
    return true;
  } };
}

// items: what it shows, or a function of the part. app: whose page of the quick menu a tap beside the buttons opens.
function barQuick(kind, app, def, items) {
  barPart(kind, { ...def,
    render(node, x) {
      const all = (typeof items === 'function' ? items(x) : items).map((i) => barControl(i, x, app)).filter(Boolean);
      node.append(...all.map((c) => c.node));
      return (d) => {
        for (const c of all) c.node.hidden = !c.update(d);
        node.hidden = all.every((c) => c.node.hidden) || !!(def.away && def.away(d));
      };
    },
    tap: () => openQuick(app) });
}
const barHide = [['noLevels', 'Hide the percentages', 'check']];
const capAway = (service) => (d) => !d[service] || !!d[service].error;
barQuick('sonarMic', 'sonar', { label: 'Sonar microphone: mute', group: 'SteelSeries Sonar', icon: 'mic', cells: 2, fields: barHide }, ['level:sonar:chatCapture']);
barQuick('sonar', 'sonar', { label: 'Sonar volumes: tap one to mute it', group: 'SteelSeries Sonar', icon: 'mixer', cells: 6,
  fields: [...barHide, ...Object.entries(SONAR).map(([id, [name]]) => ['no_' + id, 'Hide ' + name, 'check'])] }, (x) => Object.keys(SONAR).filter((id) => !x['no_' + id]).map((id) => 'level:sonar:' + id));
barQuick('sonarMix', 'sonar', { label: 'Sonar balance, presets and speakers', group: 'SteelSeries Sonar', icon: 'chat', cells: 4 }, ['level:chatmix', 'do:sonar', 'do:swap', 'switch:streamer']);
barQuick('sound', 'sound', { label: 'Speakers and microphone: mute', group: 'Windows audio and media', icon: 'speaker', cells: 3, fields: barHide }, ['level:out', 'level:in']);
barQuick('ytmMore', 'media', { label: 'YouTube Music: volume, up next, browse', group: 'YouTube Music', icon: 'music', cells: 3, fields: barHide, away: capAway('ytm') }, ['level:ytm', 'do:queue', 'do:browse']);
barQuick('screens', 'screens', { label: 'Screens: brightness, night light, HDR', group: 'Windows system tools', icon: 'brightness', cells: 4, fields: barHide }, ['level:bright', 'switch:nightLight', 'switch:hdr']);
barQuick('moments', 'moments', { label: 'Moments: clip, record, your clips', group: 'SteelSeries Moments', icon: 'video', cells: 3, away: capAway('moments') }, ['cap:moments:clip', 'cap:moments:desktop', 'menu:moments']);
barQuick('nvidia', 'nvidia', { label: 'NVIDIA: save, record, your clips', group: 'NVIDIA capture', icon: 'video', cells: 3, away: capAway('nvidia') }, ['cap:nvidia:save', 'cap:nvidia:record', 'menu:nvidia']);
barQuick('cameras', 'cameras', { label: 'Open the cameras or doorbell', group: 'Cameras and doorbell', icon: 'video', cells: 2 }, ['menu:cameras', 'menu:doorbell']);
barQuick('webcam', 'webcam', { label: 'Webcam: recentre, tracking, zoom', group: 'Webcam', icon: 'video', cells: 3, fields: barHide, away: (d) => !webcamNow(d) }, ['do:webcamCentre', 'switch:webcamTracking', 'level:webcamZoom', 'menu:webcam']);
barQuick('looks', 'looks', { label: 'Your looks and backgrounds', group: 'Panel', icon: 'palette', cells: 2 }, ['menu:looks', 'menu:backgrounds']);
barQuick('hold', 'everyday', { label: 'Hold pop-ups', group: 'Everyday', icon: 'moon', cells: 2 }, ['switch:hold']);
barQuick('quick', 'everyday', { label: 'Any slider, switch or button', group: 'Shortcuts', icon: 'bolt', cells: 2,
  fields: [['do', 'What it is', 'select', () => [['', 'Choose one'], ...quickChoices({ app: '' }).flatMap(([set, all]) => all.filter(([, , id]) => typeof id === 'string' && quickItem(id).how !== 'twice').map(([name, , id]) => [id, set + ': ' + name]))]],
    ['words', 'Show its name', 'check'], ...barHide] }, (x) => (x.do ? [x.do] : []));
// Apps whose tile already says it in a few words.
barSummaryPart('itmon', 'itmon', { label: 'Your monitors', group: 'IT and security' });
barSummaryPart('itthreats', 'itthreats', { label: 'New security threats', group: 'IT and security' });
barSummaryPart('markets', 'worldmarkets', { label: 'World markets', group: 'World', cells: 5 });
barSummaryPart('games', 'games', { label: 'Game running or downloading', group: 'Games and controllers', cells: 4 });
barSummaryPart('stickies', 'stickies', { label: 'Notes', group: 'Everyday' });

/* ---------- Changing the menu ---------- */

// What can be added to a group, in sets of [name, icon, item].
function quickChoices(g) {
  const of = (list) => list.map((id) => [id, quickItem(id)]).filter(([, x]) => x).map(([id, x]) => [x.label, x.icon, id]);
  return [
    [quickApp(g)[0], of(quickUsual(g))],
    ['Sliders', sourceOptions().filter(([id]) => id !== 'script').map(([id, name]) => [name, source(id, {}).icon, 'level:' + id])],
    ['Switches', of(Object.keys(TOGGLES).map((id) => 'switch:' + id))],
    ['Clips and recording', of(Object.keys(CAPTURE_BUTTONS).map((id) => 'cap:' + id)).map(([name, glyph, id]) => [(id.startsWith('cap:nvidia') ? 'NVIDIA: ' : 'Moments: ') + name, glyph, id])],
    ['Actions', of(Object.keys(QUICK_DO).filter((id) => !QUICK_DO[id][4]).map((id) => 'do:' + id))],
    ['Your own tiles', of(quickEach(...Object.keys(QUICK_DO))())],
    ['Lists and pages', of(Object.keys(menus).map((id) => 'menu:' + id))],
    ['Built-in controls', controlList().map(([name, text, args]) => [name, 'bolt', { label: name, steps: [{ kind: 'control', text, body: JSON.stringify(args) }] }])]
  ].filter((set) => set[1].length);
}

// at: the group to show, or null for the list of them.
function openQuickEdit(at = null) {
  let find = '';
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const turn = (list, done) => (i) => {
    const move = (by) => { [list[i], list[i + by]] = [list[i + by], list[i]]; done(); };
    return [h('button', { 'aria-label': 'Move up', disabled: !i, onclick: () => move(-1) }, h('span.lookUp', null, icon('down'))),
      h('button', { 'aria-label': 'Move down', disabled: i === list.length - 1, onclick: () => move(1) }, icon('down')),
      h('button', { 'aria-label': 'Remove', onclick: () => { list.splice(i, 1); done(); } }, icon('trash'))];
  };
  openDrawer('Quick menu', (body) => {
    const groups = copy(quickGroups()), keep = () => { S.config.quickMenu = groups; commit(); }, done = () => { keep(); drawer(); };
    const go = (i) => { at = i; find = ''; drawer(); $('drawer').scrollTop = 0; }, g = at === null ? null : groups[at];
    if (!g) {
      const ends = turn(groups, done), has = new Set(groups.map((x) => x.app));
      body.append(section('Tiles in the menu', 'Right-click, or tap with two fingers, anywhere. Tap a tile here to choose its options'));
      groups.forEach((x, i) => body.append(h('div.field.wide.quickEdit', null, h('button.quickDo', { onclick: () => go(i) }, icon(x.icon || quickApp(x)[1]), h('span', null, x.name || quickApp(x)[0])), h('div.chips', null, ends(i)))));
      const add = (x) => { groups.push(x); keep(); go(groups.length - 1); };
      body.append(section('Add a tile', 'It need not be on a page'), h('div.field.wide', null, h('div.chips', null,
        Object.entries(QUICK_APPS).filter(([app]) => !has.has(app) && quickUsual({ app }).length).map(([app, [name, glyph]]) => h('button', { onclick: () => add({ app }) }, icon(glyph), name)),
        h('button', { onclick: () => add({ app: '', name: 'My actions', items: [] }) }, icon('add'), 'A group of your own'))));
      if (S.config.quickMenu) body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { delete S.config.quickMenu; commit(); drawer(); } }, icon('undo'), 'Back to the usual menu'))));
      return;
    }
    const list = copy(quickItems(g)), saved = () => { g.items = list; keep(); }, changed = () => { g.items = list; done(); }, ends = turn(list, changed);
    body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => go(null) }, icon('back'), 'All tiles in the menu'))),
      h('label.field.wide', null, h('span', null, 'Name'), h('input', { type: 'text', value: g.name || quickApp(g)[0], onchange: (e) => { const v = e.target.value.trim(); if (v && v !== quickApp(g)[0]) g.name = v; else delete g.name; done(); } })),
      field(g, ['icon', 'Icon', 'icon'], done), section('Its options', g.items ? 'Your own list' : 'The usual list. Change anything and it becomes your own'));
    list.forEach((item, i) => {
      const x = quickItem(item), plain = quickItem(typeof item === 'string' ? item : { ...item, label: '' });
      body.append(h('div.field.wide.quickEdit', null, icon(x ? x.icon : 'warning'),
        h('input', { type: 'text', value: x ? x.label : 'Not here now', disabled: !x, 'aria-label': 'Name', onchange: (e) => {
          const label = e.target.value.trim(), own = { ...(typeof item === 'string' ? { do: item } : item), label };
          list[i] = own.steps || (label && label !== plain.label) ? own : own.do; changed();
        } }), h('div.chips', null, ends(i))));
      if (item.steps) body.append(field(item, ['icon', 'Icon', 'icon'], changed), stepsField(item, 'steps', 'What it does, in order', saved));
    });
    body.append(h('div.field.wide', null, h('div.chips', null,
      h('button', { onclick: () => { list.push({ label: 'My action', icon: 'bolt', steps: [{ kind: 'open' }] }); changed(); } }, icon('add'), 'Your own action'),
      g.items && g.app ? h('button', { onclick: () => { delete g.items; done(); } }, icon('undo'), 'Back to the usual list') : null)));
    const has = new Set(list.map((x) => (typeof x === 'string' ? x : x.do))), sets = quickChoices(g), box = h('div.quickAdd');
    const draw = () => box.replaceChildren(...sets.map(([name, all]) => [name, all.filter((c) => !has.has(c[2]) && c[0].toLowerCase().includes(find.toLowerCase()))]).filter((s) => s[1].length).map(([name, all]) =>
      h('details', { open: !!find }, h('summary', null, name + ' (' + all.length + ')'), h('div.chips', null, all.map(([label, glyph, item]) => h('button', { onclick: () => { list.push(item); changed(); } }, icon(glyph), label))))));
    body.append(section('Add an option', 'From any tile'), h('label.field.wide', null, h('span', null, 'Find'), h('input', { type: 'search', value: find, placeholder: 'volume, clip, light...', oninput: (e) => { find = e.target.value.trim(); draw(); } })), h('div.field.wide', null, box));
    draw();
  });
}

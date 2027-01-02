// Nanoleaf lights.

const lightList = () => (S.data.lights && S.data.lights.list) || [];
// The rooms as Nanoleaf Desktop has them, each light on its own (older companions send none).
const lightRooms = (d) => ((d || S.data).lights && (d || S.data).lights.rooms) || null;
// A light by id, whether it is in the list (rooms as one) or only in a room.
// The PC lightstrip has one id over USB and another through Nanoleaf Desktop; either one finds it.
const lightById = (d, id) => { const x = (d || S.data).lights || {}, all = (x.list || []).concat(x.groups || [], ...(x.rooms || []).map((r) => r.lights)); return all.find((l) => l.id === id) || all.find((l) => l.strip && (id === 'usb' || id === 'nl:' + l.serial)); };
// Groups of lights made here, each used like a room.
const lightGroups = (d) => ((d || S.data).lights || {}).groups || [];
// Makes a group, or changes one (group). near: the room shown now, whose lights come first. done: given the group's id.
function lightGroupEdit(group, near, done) {
  const pop = popup(group ? 'Edit ' + group.name : 'New group of lights'), rooms = (lightRooms() || []).slice().sort((a, b) => (b.name === near) - (a.name === near));
  const picked = new Set(group ? group.lights : []);
  const input = h('input', { type: 'text', maxLength: 40, value: group ? group.name : '', placeholder: 'Ceiling lights, shelves...', 'aria-label': 'Name of this group', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') save.click(); } });
  const save = h('button.pill', { onclick: async () => {
    if (!input.value.trim()) return toast('Give the group a name first.');
    if (!picked.size) return toast('Choose at least one light.');
    save.disabled = true;
    const r = await act('lights', 'groupSave', { id: group ? group.id : '', name: input.value.trim(), lights: [...picked] });
    save.disabled = false;
    if (r) { pop.close(); done(r.id); }
  } }, 'Save');
  const chip = (l) => h('button' + (picked.has(l.id) ? '.on' : ''), { 'aria-pressed': String(picked.has(l.id)), onclick: (e) => { const b = e.currentTarget, on = !picked.has(l.id); if (on) picked.add(l.id); else picked.delete(l.id); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } }, l.name);
  pop.body.classList.add('hassAdd');
  pop.body.append(h('div.step', null, input, save), h('p.sub', null, 'Tap the lights that belong together. The group gets its own switch, brightness, colours and scenes.'),
    ...rooms.flatMap((r) => [h('b', null, r.name), h('div.chips', null, r.lights.map(chip))]));
  if (group) {
    let sure = false;
    pop.body.append(h('button.pill.quiet', { onclick: async (e) => { if (!sure) { sure = true; setText(e.currentTarget, 'Tap again to delete the group'); return; } if (await act('lights', 'groupDelete', { id: group.id }) !== undefined) pop.close(); } }, 'Delete this group'));
  } else input.focus();
}
// Rooms come from Nanoleaf; a light moved here stays where it was put until it is sent back.
function lightMove(l) {
  const pop = popup('Move ' + l.name), here = (lightRooms() || []).find((r) => r.lights.some((x) => x.id === l.id)) || {};
  const go = async (name) => { if (await act('lights', 'room', { id: l.id, name }) !== undefined) pop.close(); };
  const input = h('input', { type: 'text', maxLength: 40, placeholder: 'A new room', 'aria-label': 'Name of a new room', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') add.click(); } });
  const add = h('button.pill', { onclick: () => (input.value.trim() ? go(input.value.trim()) : toast('Give the room a name first.')) }, 'Move');
  const names = [...new Set((lightRooms() || []).map((r) => r.name))].filter((n) => n !== 'Default Room');
  pop.body.classList.add('hassAdd');
  pop.body.append(h('p.sub', null, 'It stays in the room you choose here. Nothing changes in the Nanoleaf app.'),
    h('div.chips', null, names.map((n) => h('button' + (n === here.name ? '.on' : ''), { 'aria-pressed': String(n === here.name), onclick: () => (n === here.name ? pop.close() : go(n)) }, n))), h('div.step', null, input, add));
  if (l.moved) pop.body.append(h('button.pill.quiet', { onclick: () => go('') }, 'Use its Nanoleaf room again'));
}
// Other lights that can copy a Nanoleaf light (Followers in LightRooms.cs), and the page each one opens.
const lightFollowers = () => (S.data.lights || {}).followers || [];
const FOLLOWER_PAGES = { prism: () => prismPage(), puffco: () => { puffTab = 'lights'; sheetFor('puffco', () => puffcoSheet(() => lightsPage(''))); } };
function followerRow(f) {
  const now = () => lightFollowers().find((x) => x.id === f.id) || f, lamps = () => (S.data.lights || {}).lamps || [], light = () => lamps().find((l) => l.id === now().light) || lamps()[0];
  const state = h('span.sub'), sw = h('button.pgSwitch', { role: 'switch', 'aria-label': f.name + ' copies Nanoleaf', onclick: () => act('lights', 'follow', { id: f.id, value: !now().on, light: light().id }) }, h('i'));
  return { node: h('div.pgPick', null, h('button', { 'aria-label': f.name + ' settings', onclick: FOLLOWER_PAGES[f.id] }, h('b', null, f.name), state), sw), update() {
    const x = now(), l = light();
    sw.disabled = !l; sw.classList.toggle('on', x.on); sw.setAttribute('aria-checked', String(x.on));
    setText(state, !l ? 'Connect a Nanoleaf light over Wi-Fi first' : x.on ? x.note || 'Copying ' + l.name : 'Not copying');
  } };
}
// Why a light can't be used right now, in a few words.
// Pressing their switch makes Nanoleaf Desktop jump to the front for a moment; focus is handed straight back.
const WINDOW_ONLY = '⚠ On/off only. Switching flicks Nanoleaf Desktop to the front for a moment';
// Lights on old firmware are switched through Nanoleaf Desktop's window, which has to be open on its Rooms page.
const lightWhy = (l) => !l ? '' : !l.offline ? (l.windowOnly ? WINDOW_ONLY : '') : /minimised/i.test(l.problem || '') ? 'Restore Nanoleaf window'
  : /Rooms page/i.test(l.problem || '') ? 'Open Nanoleaf Rooms page' : /Open Nanoleaf Desktop's window/i.test(l.problem || '') ? 'Open Nanoleaf Desktop'
  : /^Not found through/.test(l.problem || '') ? 'Not found, check power' : /key/.test(l.problem || '') ? 'Needs setting up again'
  : /firmware/i.test(l.problem || '') ? 'Nanoleaf app only' : /pair it again/i.test(l.problem || '') ? 'Pair it again' : l.problem === 'Connecting' ? 'Connecting...' : 'Not answering';
function lightColumn(l, f, more) {
  const why = h('span.lightWhy'), power = h('span.lightPower');
  // Only its switch works from here: a switch in place of the slider and the colours.
  const sw = h('button.lightSwitch', { hidden: true, 'aria-label': l.name + ' on or off', onclick: () => { const x = lightById(null, l.id); act('lights', 'power', { id: l.id, value: !(x && x.on) }); } }, icon('power'), h('b', null, l.name), h('span', null, ''));
  const node = h('div.column', null, f.node, sw, why, power, more);
  return { node, update(d) {
    const now = lightById(d, l.id), p = nlWatts(nlFor(l.id, d));
    const only = !!now && !!now.windowOnly;
    sw.hidden = !only; f.node.hidden = only; if (more) more.hidden = only;
    if (only) { sw.classList.toggle('on', !!now.on); setText(sw.lastChild, now.on ? 'On' : 'Off'); }
    f.update(d); setText(why, lightWhy(now)); why.classList.toggle('warn', !!(now && !now.offline && now.windowOnly));
    setText(power, wattsText(p)); const est = p && p.estimated ? 'Estimated by Nanoleaf' : ''; if (power.title !== est) power.title = est;
  } };
}
// Switching any of these brings Nanoleaf Desktop to the front for a moment.
const lightsFlick = (list) => (list.some((l) => l.windowOnly && !l.offline) ? ' ⚠' : '');
const FLICK_WHY = 'Includes a light switched through Nanoleaf Desktop, which jumps to the front for a moment';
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

// The last scenes picked on this screen, newest first: { id, light, name, from }, from being the other light it is on, if any. Kept in the browser, not in the layout.
const LIGHT_SCENES_KEY = 'cc-light-scenes';
let lightScenes = (() => { try { const x = JSON.parse(localStorage.getItem(LIGHT_SCENES_KEY) || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } })();
function playScene(id, light, name, from) {
  lightScenes = [{ id, light, name, from }, ...lightScenes.filter((s) => s.id !== id || s.name !== name)].slice(0, 12);
  try { localStorage.setItem(LIGHT_SCENES_KEY, JSON.stringify(lightScenes)); } catch (e) { /* storage off: they last until a reload */ }
  return from ? act('lights', 'sharedScene', { id, from, name }) : act('lights', 'effect', { id, name });
}
const lightSwatch = (id, [title, hex, kelvin]) => h('button.lightDot', { 'aria-label': title, title, style: { background: hex }, onclick: () => setLightColor(id, hex, kelvin) });
const LIGHT_DOTS = [0, 2, 3, 4, 6, 8, 9, 10].map((i) => COLORS[i]);

// Any colour, or any white from warm to cool. Sent when a slider is let go.
function colourSliders(id) {
  const range = (label, min, max, value, cls, send) => h('label.nlField.anyColour', null, h('span', null, label), h('input' + cls, { type: 'range', min, max, value, 'aria-label': label, onchange: (e) => { e.target.blur(); send(Number(e.target.value)); } }));
  let hue = 30, depth = 100;
  const hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
  const colour = () => { // hue and depth at full brightness, as red, green and blue
    const f = (n) => { const k = (n + hue / 60) % 6; return 255 * (1 - depth / 100 * Math.max(0, Math.min(k, 4 - k, 1))); };
    setLightColor(id, hex(f(5), f(3), f(1)));
  };
  // Between the three whites already offered: warm 2700, soft 4000 and cool 6500 kelvin.
  const white = (k) => {
    const [a, b] = k < 4000 ? [COLORS[0], COLORS[1]] : [COLORS[1], COLORS[2]], f = (k - a[2]) / (b[2] - a[2]);
    const at = (i) => { const x = parseInt(a[1].slice(i, i + 2), 16), y = parseInt(b[1].slice(i, i + 2), 16); return x + (y - x) * f; };
    setLightColor(id, hex(at(1), at(3), at(5)), k);
  };
  return [range('Colour', 0, 359, hue, '.hueBar', (v) => { hue = v; colour(); }), range('Strength', 5, 100, depth, '', (v) => { depth = v; colour(); }),
    range('White: warm to cool', 2700, 6500, 4000, '.warmBar', white), h('p.nlNote', null, 'Lights that only do white, or only one white, get as close as they can.')];
}

const lightSheet = (id) => lightsPage(id);

const lightRow = (l) => ({ title: l.name, sub: l.offline ? l.problem || 'Not answering' : l.windowOnly ? '⚠ On/off only. Nanoleaf flicks to front' : l.effects ? 'Scenes and colours' : 'Colours', icon: 'light', stay: true, tap: () => lightSheet(l.id, l.name) });

// One room's lights switched together: the room's own id when it has one, otherwise each light that answers.
function roomPower(r, value, more) {
  if (r.id) return act('lights', 'power', { id: r.id, value, ...more });
  return Promise.all(r.lights.filter((l) => !l.offline).map((l) => act('lights', 'power', { id: l.id, value, ...more })));
}

// Rooms and groups a switch tile can be for. A room without an id of its own is found by its name.
const lightPlaces = (d) => [...(lightRooms(d) || []).map((r) => ({ id: r.id || 'own:' + r.name, name: r.name, lights: r.lights, room: r })),
  ...lightGroups(d).map((g) => ({ id: g.id, name: g.name, lights: g.lights.map((id) => lightById(d, id)).filter(Boolean), room: g }))];
const lightPlace = (d, t) => { const same = (id) => id.replace(/^own:/, 'room:'); return t && t.light ? lightPlaces(d).find((p) => same(p.id) === same(t.light)) : null; };
// t.light: only that room or group. Held, the tile opens the lights page there (soundmore.js).
TOGGLES.lights = ['Nanoleaf', 'light', 'light', (d, t) => {
  if (!t || !t.light) return d.lights && d.lights.list && d.lights.list.length ? d.lights.list.some((l) => l.on) : undefined;
  const p = lightPlace(d, t), up = p ? p.lights.filter((l) => !l.offline) : [];
  return up.length ? up.some((l) => l.on) : undefined;
}, (on, t) => { if (!t || !t.light) return act('lights', 'power', { value: on }); const p = lightPlace(S.data, t); return p && roomPower(p.room, on); },
(t) => (t && t.light ? lightSwitchPage(t) : menus.lights[2]()), null, (d, t) => (lightPlace(d, t) || {}).name];
const lightSwitchPage = (t) => lightsPage((lightPlace(S.data, t) || {}).id || '');
// Each room and group gets its own line in Add a tile.
function lightCatalog() {
  for (let i = CATALOG.length - 1; i >= 0; i--) if (CATALOG[i][3].what === 'lights' && CATALOG[i][3].light) CATALOG.splice(i, 1);
  const at = CATALOG.findIndex((c) => c[3].type === 'toggle' && c[3].what === 'lights');
  CATALOG.splice(at + 1, 0, ...lightPlaces().filter((p) => p.name !== 'Default Room').map((p) => ['Nanoleaf', p.name + ' switch', 'light', { type: 'toggle', what: 'lights', light: p.id, w: 2, h: 2 }]));
}

/* ---------- Turn off later, saved looks, and a light lent for a while (companion\LightLooks.cs) ---------- */

const lightClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const lightSleep = (d) => { const s = ((d || S.data).lights || {}).sleep; return s && s.at ? s : null; };
const lightSleepWords = (s) => { const m = Math.ceil((s.at - Date.now()) / 60000); return m > 1 ? 'Off in ' + m + ' min' : 'Dimming'; };
const lightSleepCancel = async () => { if (await act('lights', 'sleepCancel', {}) !== undefined) toast('The lights stay on.'); };
const LIGHT_HOUSE_KEY = 'cc-lights-sleep-house';
const lightHouse = () => { try { return localStorage.getItem(LIGHT_HOUSE_KEY) === '1'; } catch (e) { return false; } };
// Home Assistant's lights, when it is connected: { id: 'hass:light.x', name }.
const lightHassAll = () => (typeof hassAll === 'undefined' || !hassUp() ? [] : hassAll.entities.filter((e) => hassDomain(e.id) === 'light' && e.s !== 'unavailable').map((e) => ({ id: 'hass:' + e.id, name: e.n, on: e.s === 'on' })));
async function lightSleepSet(minutes) {
  // Lights a House check tile leaves on are left on here too.
  const leave = [...new Set(tilesOfType('hasshouse').flatMap((t) => t.keepOn || []))];
  const s = await act('lights', 'sleep', { minutes, house: lightHouse() && lightHassAll().length > 0, leave });
  if (s) toast('The lights go off at ' + lightClock(s.at) + '. This PC has to stay on until then.');
}
function lightSleepRows() {
  if (!lightList().length) return [];
  const s = lightSleep(), hass = lightHassAll().length;
  if (s) return [{ heading: 'Turn off later', note: 'Dims over the last minute, then off at ' + lightClock(s.at) + (s.house ? ', Home Assistant too' : '') }, { title: 'Cancel, leave the lights on', sub: lightSleepWords(s), icon: 'close', tap: lightSleepCancel }];
  return [{ heading: 'Turn off later', note: 'Dims over the last minute. This PC has to stay on until then' + (lightList().some((l) => l.windowOnly) ? '. Lights that only switch on and off are left out' : '') },
    ...[15, 30, 60].map((m) => ({ title: 'In ' + (m === 60 ? '1 hour' : m + ' minutes'), sub: 'At ' + lightClock(Date.now() + m * 60000), icon: 'clock', tap: () => lightSleepSet(m) })),
    ...(hass ? [{ title: 'Home Assistant\'s lights too', sub: 'All but those House check leaves on', icon: 'home', active: lightHouse(), stay: true, toggles: true, isOn: lightHouse,
      tap: () => { try { localStorage.setItem(LIGHT_HOUSE_KEY, lightHouse() ? '0' : '1'); } catch (e) { /* storage off: not kept */ } } }] : [])];
}

const lightLooks = (d) => ((d || S.data).lights || {}).looks || [];
async function playLook(look) {
  const r = await act('lights', 'look', { id: look.id });
  if (r && r.failed) toast(look.name + ': ' + r.failed.slice(0, 3).join('. ') + (r.failed.length > 3 ? ' and ' + (r.failed.length - 3) + ' more' : '') + '. The rest changed.');
}
function lightLookRows() {
  const looks = lightLooks();
  if (!lightList().length) return [];
  return [{ heading: 'Your looks', note: 'How every light was when you saved it' }, ...looks.map((l) => ({ title: l.name, sub: l.lights + (l.lights === 1 ? ' light' : ' lights'), icon: 'light', stay: true, tap: () => playLook(l) })),
    { title: 'Save how it is now', icon: 'add', stay: true, tap: lightLookSave },
    ...(looks.length ? [{ title: 'Delete a look', icon: 'trash', stay: true, tap: () => openSheet('Delete a look', () => looks.map((l) => ({ title: l.name, icon: 'trash', confirm: true, tap: () => act('lights', 'lookDelete', { id: l.id }) })), true) }] : [])];
}
function lightLookSave() {
  const pop = popup('Save how it is now'), rooms = lightRooms();
  const own = (rooms ? rooms.flatMap((r) => r.lights) : lightList()).filter((l, i, all) => !l.offline && all.findIndex((x) => x.id === l.id) === i);
  // Home Assistant's lights: the ones on your tiles to start with, the others a tap away.
  const shown = ((S.data.hass || {}).entities) || {}, list = [...own.filter((l) => !l.windowOnly).map((l) => ({ id: l.id, name: l.name, on: true })), ...lightHassAll().map((l) => ({ ...l, on: !!shown[l.id.slice(5)] }))];
  const picked = new Set(list.filter((l) => l.on).map((l) => l.id)), out = own.filter((l) => l.windowOnly).map((l) => l.name);
  const input = h('input', { type: 'text', maxLength: 40, placeholder: 'Film, work, gaming...', 'aria-label': 'Name of this look', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') save.click(); } });
  const save = h('button.pill', { onclick: async () => {
    if (!input.value.trim()) return toast('Give it a name first.');
    if (!picked.size) return toast('Choose at least one light.');
    save.disabled = true;
    const r = await act('lights', 'lookSave', { name: input.value.trim(), ids: [...picked] });
    save.disabled = false;
    if (r) { toast(input.value.trim() + ' saved.' + (r.missing > 0 ? ' ' + r.missing + (r.missing === 1 ? ' light did' : ' lights did') + ' not answer and ' + (r.missing === 1 ? 'is' : 'are') + ' left out.' : '')); pop.close(); }
  } }, 'Save');
  pop.body.classList.add('hassAdd');
  pop.body.append(h('div.step', null, input, save), h('p.sub', null, 'Keeps on or off, brightness, and the colour or scene of the lights below. The same name again replaces the old one.'),
    h('div.chips', null, list.map((l) => h('button' + (picked.has(l.id) ? '.on' : ''), { 'aria-pressed': String(picked.has(l.id)), onclick: (e) => { const b = e.currentTarget, on = !picked.has(l.id); if (on) picked.add(l.id); else picked.delete(l.id); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } }, l.name))));
  if (out.length) pop.body.append(h('p.sub', null, 'Left out, as they only switch on and off: ' + out.join(', ') + '.'));
  input.focus();
}
// Each look among the controls a button can use (editor.js). Only ever added to: an open list picks by its place.
function lightControls() {
  if (typeof CONTROLS === 'undefined') return;
  for (const l of lightLooks()) if (!CONTROLS.some((c) => c[1] === 'lights.look' && c[2].id === l.id)) CONTROLS.push(['Lights as saved: ' + l.name, 'lights.look', { id: l.id }]);
}

// A light that may show one colour for a while and then go back: Nanoleaf's through Nanoleaf Desktop, or one of Home Assistant's.
function lightLendList(saved) {
  const rooms = lightRooms(), own = (rooms ? rooms.flatMap((r) => r.lights) : []).filter((l) => !l.windowOnly && l.id !== 'usb'), list = [...own.map((l) => [l.id, l.name]), ...lightHassAll().map((l) => [l.id, l.name + ' (Home Assistant)'])];
  if (typeof hassFetch === 'function') hassFetch();
  for (const id of saved || []) if (id && !list.some((x) => x[0] === id)) list.push([id, lightWindowOnly().some((l) => l.id === id) ? 'The light chosen before (cannot be used, see below)' : 'The light chosen before (not found now)']);
  return [['', 'Off'], ...list];
}
// Never one that only works through Nanoleaf Desktop's window: that would bring the window up over a game or a call.
const lightWindowOnly = () => { const rooms = lightRooms(); return [...(rooms ? rooms.flatMap((r) => r.lights) : []), ...lightList()].filter((l, i, all) => l.windowOnly && all.findIndex((x) => x.id === l.id) === i); };
const lightLend = (id, color, seconds) => (lightWindowOnly().some((l) => l.id === id) ? Promise.resolve({ skipped: 'window' }) : id.startsWith('hass:') ? act('hass', 'lend', { entity: id.slice(5), color, seconds }) : tvOn(S.data) ? Promise.resolve({ skipped: 'mirror' }) : act('lights', 'lend', { id, color, seconds }));
const lightLendEnd = (id) => (id.startsWith('hass:') ? act('hass', 'lendEnd', { entity: id.slice(5) }) : act('lights', 'lendEnd', { id }));

// A light while an app uses the microphone (happens.js micApps): switched on in the Lights tile, for the usual call apps or the ones picked.
const CALL_LIGHT_KEY = 'cc-call-light', CALL_COLOURS = { '': '#ff1a1a', white: '#ffe3c4' };
const callLight = { on: 0, off: 0, at: 0, tried: false, busy: false, fails: 0, asks: 0, askAt: 0 };
const callLightTile = () => tilesOfType('lights').find((t) => t.callLight);
const callLightLit = (id) => { try { if (id === undefined) return localStorage.getItem(CALL_LIGHT_KEY) || ''; if (id) localStorage.setItem(CALL_LIGHT_KEY, id); else localStorage.removeItem(CALL_LIGHT_KEY); } catch (e) { /* storage off */ } return id || ''; };
keepService('mic', () => !!callLightTile());
async function checkCallLight() {
  if (callLight.busy || !inWidget || popout || S.editing || !slotIsReal()) return;
  if (!S.online) { callLight.at = 0; return; } // the app is starting again and puts lights back: lit afresh if the call goes on
  const t = callLightTile(), lit = callLightLit();
  if (!t && !lit) return;
  const apps = t ? micApps(S.data) : [], now = Date.now(), c = callLight;
  if (!apps) return; // not known yet
  const only = (t && t.callApps) || [], on = only.length ? apps.some((a) => only.includes(a.app)) : !!t && (typeof micCalls === 'function' ? micCalls(S.data) || [] : apps).length > 0; // none picked: the usual call apps (soundmore.js)
  callLight.busy = true;
  try {
    if (on) {
      c.off = c.asks = c.askAt = 0; c.on = c.on || now;
      if (now - c.on < 3000 || c.tried || (lit === t.callLight && c.at && now - c.at < 55 * 60000)) return; // three seconds, so a passing check of the microphone does nothing
      if (lit && lit !== t.callLight) await lightLendEnd(lit); // the companion goes on trying if it does not answer
      const r = await lightLend(t.callLight, CALL_COLOURS[t.callColor || ''] || CALL_COLOURS[''], 3600);
      if (r !== undefined && !(r && r.skipped)) { c.at = now; c.fails = 0; callLightLit(t.callLight); }
      else if (lit === t.callLight && ++c.fails < 5) c.at = now - 54 * 60000; // still lit from before: again in a minute
      else c.tried = true; // not reached: said once, not again in this call
    } else {
      c.on = 0; c.tried = false; c.fails = 0; c.off = c.off || now;
      if (lit && (!t || now - c.off >= 8000) && now >= c.askAt && c.asks < 5) {
        // Remembered until it is really back. The companion keeps trying by itself; this only asks how it went.
        const r = await lightLendEnd(lit);
        if (r === undefined || (r && r.waiting)) c.askAt = now + 15000 * ++c.asks; else { callLightLit(''); c.at = c.asks = c.askAt = 0; }
      }
    }
  } finally { callLight.busy = false; }
}
/* ---------- A Wi-Fi light that was reset forgets this app: the panel says so, and connects it again ---------- */

const lampAgainOpen = () => { const n = $('lampAgain'); return !!n && n.checkVisibility(); }; // a closed sheet is only hidden
const resetLamps = () => ((S.data.lights && S.data.lights.lamps) || []).filter((l) => /pair it again/i.test(l.problem || ''));
let resetLater = new Set(); // "Not now", until that light has worked again
function checkResetLamps() {
  const list = resetLamps(), ids = list.map((l) => l.id), bar = $('lampBar');
  if (S.data.lights) resetLater = new Set([...resetLater].filter((id) => ids.includes(id)));
  const say = !inWidget || popout || S.editing || !slotIsReal() || lampAgainOpen() ? [] : list.filter((l) => !resetLater.has(l.id)), key = say.map((l) => l.id).join();
  if (bar && bar.dataset.key === key) return;
  if (bar) bar.remove();
  if (!say.length) return;
  document.body.append(h('div.askBar', { id: 'lampBar', role: 'alert', 'data-key': key }, icon('light'), h('span', null, say.map((l) => l.name).join(', ') + (say.length > 1 ? ' need' : ' needs') + ' reconnecting'),
    h('button.yes', { onclick: () => { $('lampBar').remove(); reconnectLamps(); } }, 'Reconnect'),
    h('button', { onclick: () => { say.forEach((l) => resetLater.add(l.id)); $('lampBar').remove(); } }, 'Not now')));
}
// Asks each light for a new key until it gives one, which it does once Connect to API is pressed in the Nanoleaf app.
function reconnectLamps() {
  const names = resetLamps().map((l) => l.name);
  act('lights', 'pairAll');
  let asked = Date.now(), done = false;
  nlPopup('Reconnect ' + (names.length === 1 ? names[0] : 'lights'), (body, pop) => {
    const state = h('b', { 'aria-live': 'polite' }), again = h('button.pill', { onclick: () => { asked = Date.now(); act('lights', 'pairAll'); } }, 'Try again');
    body.append(h('div', { id: 'lampAgain' }, h('p', null, 'It was reset or set up again, so it no longer knows this app. Its name, room and tiles are kept.'),
      h('p', null, "In the Nanoleaf app, open the light's settings and press Connect to API."), state, again));
    return () => {
      if (done) return;
      const left = resetLamps().map((l) => l.name), looking = !!(S.data.lights && S.data.lights.pairing) || Date.now() - asked < 8000;
      if (!left.length) { done = true; toast(names.join(', ') + ' connected again'); if (lampAgainOpen()) pop.close(); return; }
      setText(state, looking ? 'Waiting for ' + left.join(', ') + '...' : 'Not connected yet: ' + left.join(', '));
      again.hidden = looking;
    };
  });
}
setInterval(() => { if (S.config) safely(() => { lightControls(); checkCallLight(); checkResetLamps(); }); }, 2000);
window.FIELD_KINDS = window.FIELD_KINDS || {};
// A light to lend: a list, and which lights are not on it and why.
FIELD_KINDS.lendLight = (target, key, label, value, apply, options) => {
  const out = lightWindowOnly().map((l) => l.name);
  return h('label.field.select', null, h('span', null, label), h('select', { onchange: (e) => { apply(e.target.value); if (drawer) drawer(); } }, options().map(([id, name]) => h('option', { value: id, selected: id === (value || '') }, name))),
    out.length ? h('span.sub', null, 'Not offered, as they only work through Nanoleaf Desktop\'s window: ' + out.join(', ') + '.') : null);
};
FIELD_KINDS.callApps = (target, key, label, value, apply) => {
  const on = value || [], list = [...new Set([...on, ...micPick().map((x) => x[0])])];
  return h('div.field.wide', null, h('span', null, label), h('div.chips', null, list.length ? list.map((name) => h('button' + (on.includes(name) ? '.on' : ''), { onclick: () => { const next = on.includes(name) ? on.filter((x) => x !== name) : [...on, name]; apply(next.length ? next : null); if (drawer) drawer(); } }, name)) : null),
    h('span.sub', null, list.length ? 'None picked means the usual call apps: Discord, Teams, Zoom, WhatsApp and browsers.' : 'The usual call apps: Discord, Teams, Zoom, WhatsApp and browsers. Others show here once they have used the microphone.'));
};

// The whole page of controls; in a menu tile, which has no room for it, a list.
menus.lights = ['Scenes and colours', 'palette', () => !inlineSheet ? lightsPage('') : openSheet('Lights', async () => [
  ...lightSleepRows(), ...lightLookRows(),
  ...(S.data.lights && S.data.lights.appRunning ? [{ heading: 'Screen sync', note: 'PC mirror: the Desk lights follow this PC. TV mirror: the living room follows the TV. Tap a running one to stop' },
    ...(tvOf(S.data) ? [{ title: 'TV mirror', sub: tvOn(S.data) === undefined ? "Can't reach the TV controller" : tvOn(S.data) ? 'Running: tap to stop' : 'The TV and the ' + tvOf(S.data)[0].room + ' lights', icon: 'screen', active: !!tvOn(S.data), stay: true, tap: async () => { await setTvMirror(!tvOn(S.data)); } }] : []),
    { title: 'What each covers', sub: 'Lights left out, and why', icon: 'screen', stay: true, tap: () => screenSyncPopup() },
    ...MIRROR_MODES.map(([mode, sub]) => { const m = mirrorOf(S.data), on = !!(m && m.running && m.mode === mode); return { title: mode, sub: on ? 'Running' : sub, icon: 'screen', active: on, stay: true, tap: async () => { await setMirror(!on, mode); } }; })] : []),
  ...(lightRooms() ? lightRooms().flatMap((r, i) => [{ heading: r.name, note: i ? '' : 'Rooms as in Nanoleaf. Tap a light for its scenes and colours' }, ...r.lights.map(lightRow)])
    : [{ heading: 'Each light', note: 'Tap one for its scenes and colours' }, ...lightList().map(lightRow)]),
  ...(lightList().length > 1 ? [{ heading: 'All lights', note: 'One colour on every light' },
    ...COLORS.map(([title, hex, kelvin]) => ({ title, color: hex, stay: true, choice: true, tap: () => setLightColor('', hex, kelvin) }))] : []),
  ...(nlAll().length ? [{ heading: 'Nanoleaf Desktop', note: 'Playlists, making scenes, circadian, 4D and power' }, { title: 'Playlists and more', icon: 'playlist', stay: true, tap: () => menus.nanoleafMore[2]() }] : [])
])];

/* ---------- Screen sync: Nanoleaf Desktop mirrors the screen to the lights ---------- */

const MIRROR_MODES = [['4D', 'Follows the screen edges'], ['Tranquility', 'Slow, calm colours from the screen'], ['Flow', 'Colours flow across the lights'], ['Chameleon', 'One colour matching the screen']];
const mirrorOf = (d) => (d && d.lights && d.lights.mirror) || null;

const setMirror = (on, mode) => act('lights', 'mirror', { value: on, mode: mode || '' });

// Screen sync opens the choice of the PC mirror (Nanoleaf Desktop, the Desk lights) or the TV mirror (the 4D controller and the
// living room), and shows on while either runs. The PC and TV switches each switch one straight away.
// With Nanoleaf Desktop closed it is off, and switching it on opens the app first.
const pcOn = (d) => { const m = mirrorOf(d); return m ? !!m.running : syncOf(d) && d.lights.appRunning === false ? false : undefined; };
const anyOn = (d) => { const p = pcOn(d), t = tvOn(d); return p || t ? true : p === undefined && t === undefined ? undefined : false; };
TOGGLES.screenSync = ['Screen sync', 'screen', 'screen', (d) => anyOn(d), () => screenSyncPopup(), () => screenSyncPopup(), () => ['Tap to choose PC or TV', screenSyncPopup]];
TOGGLES.pcSync = ['PC mirror', 'screen', 'screen', (d) => pcOn(d), (on) => setMirror(on), () => screenSyncPopup()];
TOGGLES.tvSync = ['TV mirror', 'screen', 'screen', (d) => tvOn(d), (on) => setTvMirror(on), () => screenSyncPopup(), () => ["Can't read it: tap for details", screenSyncPopup]];

/* ---------- The page: every light, its colours and scenes, both screen syncs and the timers, at once ---------- */

// Off starts it and on stops it. With Nanoleaf Desktop closed the companion opens it first and starts once it is ready.
function syncCard(which) {
  const pc = which === 'pc', start = (on, mode) => (pc ? setMirror(on, mode) : setTvMirror(on));
  const state = h('span.pgState'), go = h('button.pill.pgGo', { onclick: () => { const x = look(); start(!(x.on || x.opening)); } }), note = h('p.nlNote');
  const modes = (pc ? MIRROR_MODES : [['4D', 'Follows the screen edges'], ['3D', ''], ['2D', ''], ['1D', 'One colour for the whole screen']]).map(([mode, why]) =>
    h('button', { title: why, onclick: () => (pc ? setMirror(true, mode) : act('lights', 'tvMode', { mode })) }, mode));
  const more = pc ? null : h('button.pill.quiet', { onclick: () => { const x = nlAll().find((l) => l.fourD); if (x) fourDPopup(x.serial); } }, icon('camera'), h('span', null, 'Camera, music and Sync+ lights'));
  const node = pgCard(pc ? 'Sync with this PC' : 'Sync with the TV', state, go, h('div.pgSeg', null, ...modes), note, more);
  const look = () => {
    const s = syncOf(S.data), m = mirrorOf(S.data), closed = !(S.data.lights && S.data.lights.appRunning);
    if (!s) return { closed };
    if (pc) return { closed, on: !!(m && m.running), mode: m && m.running ? m.mode : '', opening: s.pc.opening, said: s.pc.said, problem: closed ? '' : s.pc.problem, left: s.pc.left };
    const on = tvOn(S.data);
    return { closed, on, unknown: !closed && on === undefined, mode: (on && (s.tv.find((c) => c.on) || {}).mode) || s.tvMode, opening: s.tvOpening, said: s.tvSaid, problem: s.tv.map((c) => c.problem).filter(Boolean).join(' '), left: s.tv.flatMap((c) => c.left), room: s.tv.map((c) => c.room).join(' and '), none: !closed && !s.tv.length };
  };
  return { node, update() {
    const x = look();
    node.hidden = !!x.none;
    node.classList.toggle('on', !!x.on);
    setText(state, x.opening ? 'Starting' : x.on ? 'On' : x.unknown ? 'Not answering' : 'Off');
    setText(go, x.opening ? 'Opening Nanoleaf Desktop. Tap to cancel' : x.on ? (pc ? 'Stop' : 'Stop and put the lights back') : x.closed ? 'Open Nanoleaf Desktop and start' : 'Start');
    go.classList.toggle('quiet', !!x.on || !!x.opening);
    modes.forEach((b) => { const on = b.textContent === x.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    setText(note, [x.said && !x.on ? 'It did not start: ' + x.said : '', x.problem || '', pc ? 'Uses the lights picked under Screen Mirror in Nanoleaf Desktop.' : x.room ? 'The ' + x.room + ' lights that are set up in Sync+.' : 'The TV camera and the lights set up in Sync+.',
      x.left && x.left.length ? 'Left out: ' + leftText(x.left) + '.' : ''].filter(Boolean).join(' '));
    if (more) more.hidden = !nlAll().some((l) => l.fourD);
  } };
}

// pick: the light or room to show first; '' is every light.
function lightsPage(pick) {
  const allPower = (value) => act('lights', 'power', { value });
  const on = h('button.pill', { onclick: () => allPower(true) }, 'All on'), off = h('button.pill', { onclick: () => allPower(false) }, 'All off'), openNl = appButton('nanoleaf'), watts = h('span.lightPower');
  let newGroup; const more = h('button.pill.quiet', { onclick: () => newGroup() }, 'New group'), thread = h('button.pill.quiet', { onclick: (e) => lightThreadCheck(e.currentTarget) }, 'Check for Thread lights');
  return sheetFor('lights', () => sheetPage('Lights', [on, off, more, thread, openNl, watts], (box) => {
    const rail = h('nav.pgRail', { 'aria-label': 'Rooms and lights' }), main = h('div.pgCol'), scenes = h('div.pgCol.pgWide'), side = h('div.pgCol');
    const empty = h('div.lwEmpty', null, h('span.connMark.big', null, icon('light')), h('b', null, 'No lights yet'), h('span.sub', null, 'Add your Nanoleaf lights once, and every light shows here with its own controls.'),
      typeof connSetupButton === 'function' ? connSetupButton('nanoleaf', 'Add lights', 'add') : null);
    const syncs = [syncCard('pc'), syncCard('tv')], timers = h('div.rows.pgRows'), looks = h('div.rows.pgRows');
    side.append(...syncs.map((s) => s.node), h('section.pgCard', null, looks), h('section.pgCard', null, timers));
    let followers = [], railKey = '', mainKey = '', sceneKey = '', sideKey = '', keys = [], parts = [], asked = 0;
    // A target: { id, name, lights }. A room that has no id of its own is switched light by light.
    const rooms = () => lightRooms() || [], targets = () => [{ id: '', name: 'Every light', lights: rooms().length ? rooms().flatMap((r) => r.lights) : lightList() }, ...rooms().map((r) => ({ id: r.id || 'own:' + r.name, name: r.name, lights: r.lights, room: r })), ...lightGroups().map((g) => ({ id: g.id, name: g.name, lights: g.lights.map((id) => lightById(null, id)).filter(Boolean), group: g }))];
    const roomOf = (t) => { const r = rooms().find((x) => t.lights.length && t.lights.every((l) => x.lights.includes(l))); return r ? r.id || 'own:' + r.name : ''; };
    const target = () => { const l = lightById(null, pick); return targets().find((t) => t.id === pick) || (l ? { id: pick, name: l.name, lights: [l], one: true } : targets()[0]); };
    const power = (t, value) => (t.room ? roomPower(t.room, value) : act('lights', 'power', { id: t.id, value }));
    newGroup = () => { const t = target(); lightGroupEdit(null, t.room ? t.name : (rooms().find((r) => r.lights.some((l) => l.id === t.id)) || {}).name, choose); };
    const lit = (t) => t.lights.some((l) => !l.offline && l.on), up = (t) => t.lights.filter((l) => !l.offline);
    const choose = (id) => { pick = id; update(); };
    // Rooms folded to one line, remembered on this screen.
    let folded = new Set(); try { folded = new Set(JSON.parse(localStorage.getItem('cc-lights-folded') || '[]')); } catch (e) { /* no storage: all open */ }
    const fold = (name) => { if (!folded.delete(name)) folded.add(name); try { localStorage.setItem('cc-lights-folded', JSON.stringify([...folded])); } catch (e) { /* no storage: lost at the next start */ } drawRail(); update(); };
    const railRow = (t, sub) => {
      const state = h('span.sub'), sw = h('button.pgSwitch', { role: 'switch', 'aria-label': t.name + ' on or off', onclick: () => { const x = keys.find((k) => k.t.id === t.id).t; power(x, !lit(x)); } }, h('i'));
      const node = h('div.pgPick' + (sub ? '.sub' : ''), null, h('button', { onclick: () => choose(t.id) }, h('b', null, t.name), state), t.room && h('button.pgFold' + (folded.has(t.name) ? '.shut' : ''), { 'aria-label': (folded.has(t.name) ? 'Show the lights in ' : 'Hide the lights in ') + t.name, 'aria-expanded': String(!folded.has(t.name)), onclick: () => fold(t.name) }, icon('down')), sw);
      return { t, node, state, sw };
    };
    const drawRail = () => {
      const all = targets(), groups = all.filter((t) => t.group); // a group stands under its room, or at the top when it spans rooms
      const list = all.filter((t) => !t.group).flatMap((t) => t.room && folded.has(t.name) ? [railRow(t)] : [railRow(t), ...groups.filter((g) => roomOf(g) === t.id).map((g) => railRow(g, true)), ...(t.id === '' && all.length > 1 ? [] : t.lights.map((l) => railRow({ id: l.id, name: l.name, lights: [l], one: true }, true)))]);
      keys = list;
      followers = lightFollowers().filter((f) => FOLLOWER_PAGES[f.id]).map(followerRow);
      const rows = list.map((k) => k.node);
      rail.replaceChildren(rows[0], ...(followers.length ? [h('b.pgLabel', null, 'Copy a Nanoleaf light'), ...followers.map((f) => f.node), h('b.pgLabel', null, 'Rooms')] : []), ...rows.slice(1));
    };
    // The chosen light or room: its picture, brightness and colours.
    const drawMain = (t) => {
      parts = [];
      const old = t.one && t.lights[0].windowOnly, dev = t.one && nlFor(t.id).find((x) => x.shape), plain = t.id.startsWith('own:') ? null : t.id;
      const cards = [];
      if (old) {
        const c = lightColumn(t.lights[0], fader(lightSource(t.id)));
        parts.push(c);
        cards.push(pgCard(t.name, 'On and off only', h('div.pgOld', null, c.node), h('p.nlNote', null, 'Colours and scenes only work in the Nanoleaf app: this light\'s software is too old for them here.')));
      } else {
        const many = !t.one && t.lights.length > 1, sliders = (many ? t.lights.filter((l) => !l.windowOnly) : t.lights).map((l) => fader({ ...lightSource(l.id), across: true }));
        const whole = many && plain !== null && (plain === '' || lightById(null, plain)) ? fader({ ...lightSource(plain), label: 'All together', across: true }) : null;
        parts.push(...sliders, ...(whole ? [whole] : []));
        cards.push(pgCard(t.name, 'Slide for brightness, tap for on or off', dev && layoutDrawing(dev.shape, () => 'var(--accent)'), whole && whole.node, ...sliders.map((s) => s.node), t.group && h('button.pill.quiet', { onclick: () => lightGroupEdit(target().group || t.group, '', choose) }, 'Edit group')));
        const ids = plain === null ? t.lights.filter((l) => !l.windowOnly).map((l) => l.id) : null, colour = (c) => (ids ? ids.forEach((id) => setLightColor(id, c[1], c[2])) : setLightColor(plain, c[1], c[2]));
        cards.push(pgCard('Colour', '', h('div.pgDots', null, ...COLORS.map((c) => h('button', { title: c[0], onclick: () => colour(c) }, h('i', { style: { background: c[1] } }), h('span', null, c[0])))), ...(ids ? [] : colourSliders(plain))));
      }
      if (t.one) cards[0].append(h('button.pill.quiet', { onclick: () => lightMove(rooms().flatMap((r) => r.lights).find((l) => l.id === t.id) || t.lights[0]) }, 'Move to another room'));
      main.replaceChildren(...cards);
    };
    // Scenes saved on the lights, then playlists and everything else these lights can do.
    const drawScenes = async (t) => {
      const turn = ++asked, list = h('div.rows.pgRows');
      if ((t.one && t.lights[0].windowOnly) || t.id.startsWith('own:')) { scenes.replaceChildren(pgCard('Scenes', '', h('p.nlNote', null, t.one ? 'Not from here for this light.' : 'Choose a light in this room to see its scenes.'))); return; }
      scenes.replaceChildren(pgCard('Scenes', '', h('p.nlNote', null, 'Asking the lights...')));
      const found = (await act('lights', 'effects', { id: t.id })) || [];
      if (turn !== asked || !scenes.isConnected) return;
      const last = new Map(lightScenes.filter((s) => s.id === t.id).map((s, i) => [s.name, i])), order = (e) => (last.has(e.name) ? last.get(e.name) : 99);
      const now = t.one ? t.lights[0].effect : '';
      fillRows(list, [...(found.length ? [{ heading: 'Scenes', note: t.one ? 'Your last ones come first' : 'Lights without the scene take it or its colours from one that has it' }] : []),
        ...found.slice().sort((a, b) => order(a) - order(b)).map((e) => ({ title: e.name, icon: 'star', active: e.active || (!!now && now === e.name), stay: true, choice: 'look', tap: () => playScene(t.id, t.name, e.name) })), ...nlRows(t.id)], () => {});
      const others = t.id ? ((await act('lights', 'sharedScenes', { id: t.id })) || []).filter((s) => !found.some((e) => e.name === s.name)) : [];
      if (turn !== asked || !scenes.isConnected) return;
      if (others.length) {
        const more = h('div.rows.pgRows');
        fillRows(more, [{ heading: 'Scenes from other lights', note: 'Played here without saving them on these lights' }, ...others.map((s) => ({ title: s.name, sub: 'From ' + s.light, icon: 'star', stay: true, choice: 'look', tap: () => playScene(t.id, t.name, s.name, s.from) }))], () => {});
        list.append(...more.childNodes);
      }
      scenes.replaceChildren(h('section.pgCard', null, list.children.length ? list : h('p.nlNote', null, S.data.lights && S.data.lights.appRunning ? 'No scenes are saved on these lights.' : 'Open Nanoleaf Desktop to see the scenes on lights that connect through it.')));
    };
    const update = () => {
      const t = target(), all = targets(), none = !all[0].lights.length;
      if (box.firstChild !== (none ? empty : rail)) box.replaceChildren(...(none ? [empty] : [rail, main, scenes, side]));
      on.hidden = off.hidden = none; more.hidden = !rooms().length || all[0].lights.length < 2; thread.hidden = !((S.data.lights || {}).account || {}).thread;
      openNl.show(S.data.lights && S.data.lights.appRunning ? {} : S.data);
      const total = nlWatts(nlAll());
      setText(watts, total ? 'Using ' + wattsText(total) : '');
      if (none) return;
      const rk = JSON.stringify(all.map((x) => [x.id, x.name, x.lights.map((l) => l.id + l.name)]).concat(lightFollowers().map((f) => f.id)));
      if (rk !== railKey) { railKey = rk; drawRail(); }
      followers.forEach((f) => f.update());
      for (const k of keys) {
        k.t = k.t.one ? { ...k.t, lights: [lightById(null, k.t.id)].filter(Boolean) } : all.find((x) => x.id === k.t.id) || k.t;
        const alive = up(k.t), l = k.t.lights[0], yes = lit(k.t);
        k.node.classList.toggle('on', k.t.id === t.id);
        k.node.firstChild.setAttribute('aria-pressed', String(k.t.id === t.id));
        k.sw.disabled = !alive.length; k.sw.classList.toggle('on', yes); k.sw.setAttribute('aria-checked', String(yes));
        k.sw.title = alive.some((x) => x.windowOnly) ? FLICK_WHY : '';
        setText(k.state, k.t.one ? (!l ? 'Gone' : l.offline ? lightWhy(l) : (l.on ? (l.windowOnly ? 'On' : Math.round(l.brightness) + '%') : 'Off') + (l.windowOnly ? ' ⚠' : '')) : !alive.length ? 'Not answering' : alive.filter((x) => x.on).length + ' of ' + k.t.lights.length + ' on');
      }
      const mk = JSON.stringify([t.id, t.name, t.lights.map((l) => [l.id, l.name, l.windowOnly]), !!(t.one && nlFor(t.id).some((x) => x.shape))]);
      if (mk !== mainKey) { mainKey = mk; drawMain(t); }
      parts.forEach((p) => p.update(S.data));
      const nl = nlFor(t.id.startsWith('own:') ? '-' : t.id), sk = JSON.stringify([t.id, up(t).length > 0, !!(S.data.lights || {}).appRunning, nl.map((x) => [x.serial, x.controllable, !!x.make, !!x.paint, !!x.circadian, !!x.fourD]), ((S.data.lights || {}).playlists || []).length]);
      if (sk !== sceneKey) { sceneKey = sk; drawScenes(t); }
      syncs.forEach((s) => s.update());
      const s = lightSleep(), dk = JSON.stringify([lightLooks().map((l) => [l.id, l.name, l.lights]), s && [s.at, lightSleepWords(s)], lightHassAll().length > 0]);
      if (dk !== sideKey) { sideKey = dk; fillRows(looks, lightLookRows(), () => {}); fillRows(timers, lightSleepRows(), () => {}); }
    };
    return update;
  }));
}
menus.lightwall = ['Nanoleaf', 'light', () => lightsPage('')];

// All on, All off and the screen mirror, then colours for every light on a wide tile and the last scenes picked.
// stack: down the side of a short tile, as many as its height holds.
function lightBar(spot, stack) {
  const text = (label, run) => h('button.lightKey', { onclick: run }, label);
  const on = text('All on', () => act('lights', 'power', { value: true })), off = text('All off', () => act('lights', 'power', { value: false }));
  const mirror = text('Mirror', () => { const m = mirrorOf(S.data); setMirror(!(m && m.running)); });
  // On a tile with room for only one or two: one button that says what it does now.
  let lit = false;
  const either = text('All off', () => act('lights', 'power', { value: !lit }));
  mirror.title = 'Mirror this PC\'s screen to the lights';
  const scenes = text('Scenes', () => menus.lights[2]()), recent = h('div.lightRecent');
  const later = text('', lightSleepCancel); // only while the lights are to go off later: counts down, a tap cancels
  later.classList.add('on'); later.hidden = true;
  const node = stack ? h('div.lightSide', null, ...(stack > 2 ? [on, off, scenes] : [either, scenes].slice(0, stack)), later)
    : h('div.lightBar', null, on, off, later, mirror, spot.w >= 10 && h('div.lightDots', null, ...LIGHT_DOTS.map((c) => lightSwatch('', c))), spot.w >= 6 && recent);
  let key = '';
  return { node, update(d) {
    const x = d.lights || {}, m = mirrorOf(d), all = x.list || [];
    mirror.hidden = !x.appRunning || !m;
    mirror.classList.toggle('on', !!(m && m.running));
    lit = all.some((l) => l.on && !l.offline);
    const s = lightSleep(d);
    later.hidden = !s;
    if (s) { setText(later, stack ? lightSleepWords(s).replace('Off in ', '') : lightSleepWords(s)); later.setAttribute('aria-label', lightSleepWords(s) + ', tap to cancel'); later.title = 'Tap to leave the lights on'; }
    if (stack) (stack > 1 ? scenes : either).hidden = !!s; // its place on a short tile
    off.disabled = !lit;
    const flick = lightsFlick(all);
    setText(on, 'All on' + flick); setText(off, 'All off' + flick);
    setText(either, (lit ? 'All off' : 'All on') + flick);
    if (on.title !== (flick && FLICK_WHY)) on.title = off.title = either.title = flick && FLICK_WHY;
    const mine = lightScenes.filter((s) => { const l = lightById(d, s.id); return l && !l.offline; }), looks = lightLooks(d), next = JSON.stringify([mine, looks]);
    if (next === key) return;
    key = next;
    recent.replaceChildren(...looks.map((l) => h('button.lightKey', { title: 'The lights as saved: ' + l.name, onclick: () => playLook(l) }, icon('light'), h('span', null, l.name))), ...mine.map((s) => h('button.lightKey', { title: s.name + ' on ' + s.light, onclick: () => playScene(s.id, s.light, s.name, s.from) }, icon('star'), h('span', null, s.name))));
  } };
}

TYPES.lights = {
  fields: [['callLight', 'Light during a call', 'lendLight', () => lightLendList(tilesOfType('lights').map((t) => t.callLight))],
    ['callColor', 'It shows', 'select', () => [['', 'Red, so others know'], ['white', 'Soft white, for your face']], (t) => t.callLight],
    ['callApps', 'Only for these apps', 'callApps', null, (t) => t.callLight]],
  compact: {
    label: 'Lights', icon: 'light', when: (s) => (s.w * CELL) / Math.max(1, lightList().length) < 80,
    summary: (d) => { const l = lightList(), on = l.filter((x) => x.on).length; return !(d || S.data).lights ? 'Loading' : (d || S.data).lights.error ? 'Could not be read' : !l.length ? 'No lights yet' : lightSleep(d) ? lightSleepWords(lightSleep(d)) : on ? on + ' of ' + l.length + ' on' : 'All off'; }
  },
  build(t, node, spot) {
    const list = h('div.columns');
    let key = null, faders = [], bar = null;
    node.append(list);
    return (d) => {
      // The bar: a row above the sliders on a tile four or more high, a stack beside them on a shorter one with the width for it.
      const lights = lightList(), stack = spot.h > 3 ? 0 : clamp(Math.floor((spot.h * CELL - 24) / 52), 1, 3);
      const next = lights.map((l) => l.id + l.name).join() + (d.lights ? '' : 'loading') + ((d.lights || {}).error || '');
      if (next !== key) {
        key = next;
        if (bar) bar.node.remove();
        bar = lights.length && (!stack || (spot.w * CELL - 112) / lights.length >= 76) ? lightBar(spot, stack) : null;
        node.classList.toggle('withBar', !!bar && !stack);
        if (bar && stack) node.append(bar.node); else if (bar) node.prepend(bar.node);
        faders = lights.map((l) => lightColumn(l, fader(lightSource(l.id)), spot.h > 2 && press('palette', l.name + ' scenes and colours', () => lightSheet(l.id, l.name))));
        list.replaceChildren(...(lights.length ? faders.map((c) => c.node)
          : !d.lights ? [h('p.problem', null, 'Loading')] : d.lights.error ? [h('p.problem', null, 'The lights could not be read: ' + d.lights.error)]
          : [h('div.lwEmpty', null, spot.h > 2 && h('span.connMark', null, icon('light')), h('b', null, 'No lights yet'), spot.h > 2 && h('span.sub', null, 'Add your Nanoleaf lights once and each gets a slider here.'),
            typeof connSetupButton === 'function' && connSetupButton('nanoleaf', 'Add lights', 'add'))]));
      }
      if (bar) bar.update(d);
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

// Looks for the Thread lights now, and lists which of them answer this PC. b: the button tapped.
async function lightThreadCheck(b) {
  const was = b.textContent;
  b.disabled = true; setText(b, 'Checking...');
  const r = await act('lights', 'accountThread');
  b.disabled = false; setText(b, was);
  if (!r || !b.isConnected) return;
  const up = r.lights.filter((l) => !l.problem), down = r.lights.filter((l) => l.problem), pop = popup('Thread lights');
  const list = (title, rows) => rows.length ? [h('div.rowHead', null, h('b', null, title)), ...rows.map((l) => h('div.row', null, h('div', null, h('b', null, l.name), h('span.sub', null, [l.room, l.problem].filter(Boolean).join(': ')))))] : [];
  pop.body.append(h('p', null, r.lights.length ? up.length + ' of ' + r.lights.length + ' Thread lights answer this PC.' : 'There are no Thread lights in your Nanoleaf account.'), h('div.rows', null, ...list('Not answering', down), ...list('Answering', up)));
}

/* ---------- Pairing, on the Connections page ---------- */

// The Nanoleaf account: one sign-in brings the names, rooms and scenes set in Nanoleaf's phone app, and this PC then
// switches the Thread lights itself. Until someone signs in, none of it runs.
function lightAccount() {
  const x = S.data.lights || {}, a = x.account;
  if (!a) return null; // an older companion
  const redraw = () => setTimeout(() => { if (drawer) drawer(); }, 1200);
  const mark = JSON.stringify([a.on, a.opening, a.problem === 'Sign in again']);
  const box = h('div.nlAccount');
  // Signed in or out from the other window: draw again, but never while someone is typing here.
  const watcher = setInterval(() => {
    if (!box.isConnected) return clearInterval(watcher);
    const n = (S.data.lights || {}).account || {};
    if (JSON.stringify([n.on, n.opening, n.problem === 'Sign in again']) !== mark && !document.activeElement.closest('.nlAccount input')) { clearInterval(watcher); if (drawer) drawer(); }
  }, 1000);
  if (a.on) {
    const line = h('p'), warn = h('p.problem'), left = h('p');
    const show = () => {
      const n = (S.data.lights || {}).account || a;
      setText(line, n.lights + (n.lights === 1 ? ' light in ' : ' lights in ') + n.rooms + (n.rooms === 1 ? ' room' : ' rooms') + (n.synced ? ', synced ' + n.synced : '') + '.' +
        (n.thread ? ' Thread lights answering this PC: ' + n.threadUp + ' of ' + n.thread + '.' : ''));
      setText(warn, n.problem === 'Sign in again' ? 'Sign in again to keep names, rooms and scenes in step. Your lights still work.' : n.problem ? n.problem + '.' : ''); warn.hidden = !n.problem;
      const u = n.unpaired || [];
      setText(left, u.length ? 'Still to pair below: ' + u.join(', ') + '.' : ''); left.hidden = !u.length;
    };
    show();
    const live = setInterval(() => (box.isConnected ? show() : clearInterval(live)), 1000);
    box.append(...[h('b', null, a.problem === 'Sign in again' ? 'Nanoleaf account: the sign-in ran out' : 'Nanoleaf account: signed in'), line, warn, left,
      h('div.step', null,
        h('button', { onclick: async (e) => {
          const b = e.currentTarget;
          b.disabled = true; b.textContent = 'Syncing...';
          await act('lights', 'accountSync');
          b.disabled = false; b.textContent = 'Sync now';
        } }, 'Sync now'),
        a.thread ? h('button', { onclick: (e) => lightThreadCheck(e.currentTarget) }, 'Check for Thread lights') : null,
        h('button', { onclick: async () => { if (await act('lights', 'accountSignOut') !== undefined) { toast('Signed out of Nanoleaf. Lights paired here stay.'); redraw(); } } }, 'Sign out')),
      a.problem === 'Sign in again' ? lightSignIn(redraw) : null].filter(Boolean));
    return box;
  }
  box.append(...[h('b', null, 'Nanoleaf account'),
    h('p', null, 'Sign in once and your names, rooms and scenes come from the Nanoleaf phone app, with changes there showing here. Thread lights such as bulbs and strips are switched by this PC directly, so Nanoleaf Desktop can stay closed. Your account is only read, never changed.'),
    a.problem ? h('p.problem', null, a.problem + '.') : null,
    a.opening ? h('p', null, 'Finish signing in in the window on this PC.') : lightSignIn(redraw)].filter(Boolean));
  return box;
}
function lightSignIn(redraw) {
  const email = h('input', { type: 'email', placeholder: 'Nanoleaf email', 'aria-label': 'Nanoleaf email', autocomplete: 'off', spellcheck: false });
  const password = h('input', { type: 'password', placeholder: 'Nanoleaf password', 'aria-label': 'Nanoleaf password', autocomplete: 'off' });
  const go = h('button', { onclick: async () => {
    go.disabled = true; go.textContent = 'Signing in...';
    const ok = await act('lights', 'accountSignIn', { email: email.value, password: password.value });
    go.disabled = false; go.textContent = 'Sign in';
    if (ok === undefined) return;
    password.value = '';
    toast('Signed in to Nanoleaf.');
    redraw();
  } }, 'Sign in');
  password.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  const by = (name) => h('button', { onclick: async () => { if (await act('lights', 'accountWith', { provider: name.toLowerCase() }) !== undefined) { toast('A Nanoleaf sign-in window is opening on this PC.'); redraw(); } } }, name);
  return h('div.steps', null, h('div.step', null, email, password, go),
    h('p', null, 'The password goes straight to Nanoleaf and is not kept. If you use Google, Apple or Facebook, sign in on Nanoleaf\'s own page:'),
    h('div.step', null, by('Google'), by('Apple'), by('Facebook')));
}

function lightCard() {
  const lamps = (S.data.lights && S.data.lights.lamps) || [];
  const refresh = () => setTimeout(() => { if (drawer) drawer(); }, 3200);
  const usb = !!lightById(null, 'usb');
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
    lightAccount(),
    x0.account && x0.account.on && !x0.appRunning ? null : h('p', null, x0.appRunning ? 'Through Nanoleaf Desktop (Thread and Bluetooth lights): ' + (app.length ? app.length + ' found. Names and rooms come from the Nanoleaf app.' : 'none besides the ones paired below.')
      : 'Without an account, Thread lights such as bulbs and strips appear while Nanoleaf Desktop is running on this PC.'),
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
    ...lamps.filter((l) => l.problem).map((l) => h('p.problem', null, l.name + ' was reset, so it needs pairing again. It keeps its name, room and tiles.')),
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
  build(t, node, spot) {
    const bar = spot && spot.h >= 4 && spot.w >= 4 ? lightBar({ w: Math.min(9, spot.w), h: spot.h }, 0) : null;
    if (bar) { bar.node.hidden = true; node.classList.add('withBar'); node.append(bar.node); }
    const grid = h('div.nlTiles'), openNl = appButton('nanoleaf'); // while Nanoleaf Desktop is closed (core.js)
    node.append(grid, openNl);
    // Whole cards only. Where cards with a slider do not all fit, each keeps its picture and switch (a tap on it has the
    // rest), and what still does not fit goes behind "+N more", the page with every light.
    const cols = Math.max(1, Math.floor(((spot ? spot.w : 6) * CELL - 28) / 148)), tall = (spot ? spot.h : 6) * CELL - (bar ? 96 : 30);
    const rowsOfCards = (need) => Math.max(1, Math.floor((tall + 8) / (need + 8)));
    let key = null, cards = [];
    return (d) => {
      openNl.show(d.lights && d.lights.appRunning ? {} : d);
      const x0 = d.lights, all = nlAll(d), tight = Math.ceil(all.length / cols) > rowsOfCards(168) || tall < 168, room = cols * rowsOfCards(tight ? 104 : 168);
      const list = all.length > room ? all.slice(0, Math.max(1, room - 1)) : all, extra = all.length - list.length;
      const why = all.length ? '' : !x0 ? 'Loading' : x0.error && !x0.list ? 'The lights could not be read: ' + x0.error : x0.appRunning ? 'Nanoleaf Desktop has no lights to show yet.' : 'Lights appear here while Nanoleaf Desktop is running on this PC.';
      const next = JSON.stringify([why, extra, tight, list.map((x) => [x.serial, x.name, x.shape])]);
      if (bar) { bar.node.hidden = !list.length; bar.update(d); }
      if (next !== key) {
        key = next;
        cards = list.map((x) => {
          const sub = h('span.sub');
          const pic = x.shape ? layoutDrawing(x.shape, () => 'var(--line)') : h('div', null, icon('light'));
          const id = nlLightId(x), face = h('button.nlTileFace', { 'aria-label': x.name + ' scenes and colours', onclick: () => lightSheet(id, x.name) }, h('b', null, x.name), pic, sub);
          // Its own switch and brightness, and on a card with the width, its last scenes and a few colours.
          const power = press('power', x.name + ' on or off', () => { const l = lightById(null, id); act('lights', 'power', { id, value: !(l && l.on) }); });
          const slide = fader({ ...lightSource(id), label: '', icon: 'brightness', across: true }), more = h('div.nlTileMore');
          const card = h('div.nlTile' + (tight ? '.tight' : ''), null, face, h('div.nlTileKeys', null, power, slide.node), more);
          return { serial: x.serial, id, name: x.name, card, sub, pic, power, slide, more, moreKey: '' };
        });
        grid.style.gridTemplateColumns = 'repeat(' + Math.min(cols, all.length || 1) + ', minmax(0, 1fr))';
        const moreKey = extra > 0 && h('button.nlTile.nlMore', { onclick: () => menus.lightwall[2]() }, h('b', null, '+' + extra + ' more'));
        if (moreKey && cols === 1 && room === 1) { cards[0].card.classList.add('withMore'); cards[0].card.append(moreKey); }
        grid.replaceChildren(...(cards.length ? cards.map((c) => c.card).concat(moreKey && !moreKey.parentNode ? moreKey : []) : [h('p.problem', null, why)]));
      }
      for (const c of cards) {
        const now = list.find((x) => x.serial === c.serial);
        if (!now) continue;
        const l = lightById(d, nlLightId(now)), lit = !!(l && l.on && !l.offline);
        const dead = !l || l.offline;
        c.power.hidden = dead;
        c.power.classList.toggle('on', lit);
        c.slide.node.hidden = dead || !!l.windowOnly;
        c.slide.update(d);
        const roomy = !dead && !l.windowOnly && spot && spot.h >= 4 && (spot.w * CELL - 28) / Math.min(list.length, cols) >= 230 && rowsOfCards(222) >= Math.ceil(list.length / cols);
        const mine = lightScenes.filter((s) => s.id === c.id).slice(0, 2), moreKey = roomy ? JSON.stringify(mine) : '';
        if (moreKey !== c.moreKey) {
          c.moreKey = moreKey;
          c.more.replaceChildren(...(roomy ? [...mine.map((s) => h('button.lightKey', { onclick: () => playScene(s.id, s.light, s.name, s.from) }, icon('star'), h('span', null, s.name))), ...LIGHT_DOTS.map((x) => lightSwatch(c.id, x))] : []));
        }
        setText(c.sub, (!l || l.offline ? 'Not answering' : lit ? 'On ' + Math.round(l.brightness || 0) + '%' : 'Off') + (now.power ? ' · ' + wattsText(now.power) : '') + (now.fourD ? ' · 4D ' + now.fourD.mode : ''));
        c.pic.style.opacity = lit ? '1' : '0.45';
        c.pic.querySelectorAll('.part').forEach((p) => colourPart(p, lit ? 'var(--accent)' : 'var(--line)'));
      }
    };
  }
};
menus.nanoleafMore = ['Nanoleaf', 'playlist', () => (inlineSheet ? openSheet('Nanoleaf', async () => nlRows('')) : lightsPage(''))];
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
  const targets = [['', 'All lights'], ...rooms.filter((r) => r.id).map((r) => [r.id, r.name + ' (room)']), ...lightGroups().map((g) => [g.id, g.name + ' (group)']), ...[].concat(...rooms.map((r) => r.lights)).map((l) => [l.id, l.name])];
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

// Both syncs on their own, for the Screen sync switch and a list in a tile.
function screenSyncPopup() {
  nlPopup('Screen sync', (body) => {
    const cards = [syncCard('pc'), syncCard('tv')];
    body.append(...cards.map((c) => c.node));
    return () => cards.forEach((c) => c.update());
  });
}

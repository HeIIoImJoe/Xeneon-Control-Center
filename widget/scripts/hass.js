// Home Assistant (companion\HomeAssistant.cs): any entity on a tile (switches and lights with brightness and colour,
// scripts and scenes, sensors with a graph, climate and covers), a room tile, readings for rules and gauges, and
// pop-ups for chosen binary sensors and sensor limits. The companion only sends the entities the layout uses.

const hassNow = (d) => (d || S.data).hass || {};
const hassUp = (d) => hassNow(d).status === 'connected';
const hassEntity = (d, id) => (hassNow(d).entities || {})[id] || null;
const hassDomain = (id) => String(id || '').split('.')[0];

function hassStatus(d) {
  const x = hassNow(d);
  if (x.status === 'connected') return '';
  if (!(d || S.data).hass) return 'Loading';
  if (x.error && !x.status) return 'Home Assistant could not be read: ' + x.error;
  if (!x.status || x.status === 'setup') return 'Connect Home Assistant under Connections in the editor';
  if (x.status === 'connecting') return 'Connecting to Home Assistant...';
  return x.problem || 'Home Assistant is not connected';
}

// Sends a service call. Only what the companion allows (no unlocking, no alarms) goes through.
const hassCall = (entity, service, data) => act('hass', 'call', { entity, domain: hassDomain(entity), service, data: data || {} });

/* ---------- The whole list, for pickers in the editor ---------- */

const hassAll = { at: 0, entities: [], areas: [], busy: false };
async function hassFetch(force) {
  if (hassAll.busy || (!force && Date.now() - hassAll.at < 600000) || !hassUp()) return;
  hassAll.busy = true;
  try {
    const { result } = await api('do', { service: 'hass', action: 'entities', args: {} });
    Object.assign(hassAll, { at: Date.now(), entities: result.entities || [], areas: result.areas || [] });
    hassControls();
    hassOffers();
    if (typeof drawer === 'function' && drawer && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('#drawer input'))) drawer();
  } catch (e) { hassAll.at = Date.now() - 540000; } // try again in a minute
  hassAll.busy = false;
}
const hassKnow = (id) => hassEntity(null, id) || hassAll.entities.find((x) => x.id === id) || null;
// Home Assistant's lights, plugs, scenes and scripts among the built-in controls a button can use (editor.js, CONTROLS). Steps
// that run by themselves are offered lights and scenes only (happens.js, mayAlone). Only ever added to: an open list picks by its place.
function hassControls() {
  if (typeof CONTROLS === 'undefined') return;
  const add = (id, name, words, service) => {
    const args = { entity: id, domain: hassDomain(id), service, data: {} }, body = JSON.stringify(args), old = CONTROLS.find((c) => c[1] === 'hass.call' && JSON.stringify(c[2]) === body), label = name + words;
    if (old) old[0] = label; else CONTROLS.push([label, 'hass.call', args]);
  };
  for (const [domain, ways] of [['scene', [['', 'turn_on']]], ['script', [[' (script)', 'turn_on']]], ['light', [[' on', 'turn_on'], [' off', 'turn_off'], [' on or off', 'toggle']]], ['switch', [[' on', 'turn_on'], [' off', 'turn_off'], [' on or off', 'toggle']]]]) {
    for (const e of hassAll.entities) if (hassDomain(e.id) === domain) for (const [words, service] of ways) add(e.id, e.n, words, service);
  }
}
const hassName = (id) => { const e = hassEntity(null, id) || hassAll.entities.find((x) => x.id === id); return e ? e.n : id; };

const HASS_DOMAINS = { light: 'Lights', switch: 'Switches', input_boolean: 'Helpers', fan: 'Fans', script: 'Scripts', scene: 'Scenes', button: 'Buttons',
  input_button: 'Buttons', sensor: 'Sensors', binary_sensor: 'Binary sensors', climate: 'Climate', cover: 'Covers', media_player: 'Media players', lock: 'Locks', vacuum: 'Vacuums' };

// The editor's entity picker: type to search by name or id. options: the domains to offer (all of the above when empty).
window.FIELD_KINDS = window.FIELD_KINDS || {};
FIELD_KINDS.hassEntity = (target, key, label, value, apply, options) => {
  hassFetch();
  const domains = (typeof options === 'function' ? options(target) : options) || Object.keys(HASS_DOMAINS);
  const list = hassAll.entities.filter((e) => domains.includes(hassDomain(e.id)));
  const id = 'hassList' + Math.random().toString(36).slice(2, 8);
  const shown = (e) => e.n + ' · ' + e.id;
  const input = h('input', { type: 'text', list: id, value: value ? (list.find((e) => e.id === value) ? shown(list.find((e) => e.id === value)) : value) : '',
    placeholder: hassUp() ? (list.length ? 'Type to search ' + list.length + ' entities' : 'Loading the entities...') : 'Connect Home Assistant first', autocomplete: 'off',
    onchange: (e) => {
      const text = e.target.value.trim();
      const hit = list.find((x) => shown(x) === text) || list.find((x) => x.id === text) || list.find((x) => x.n.toLowerCase() === text.toLowerCase());
      if (hit || !text) apply(hit ? hit.id : null);
      else toast('No entity is called that. Pick one from the list.');
      if (drawer) drawer();
    } });
  return h('label.field.wide.hassPick', null, h('span', null, label), input,
    h('datalist', { id }, list.slice(0, 2000).map((e) => h('option', { value: shown(e) }, (e.area ? e.area + ', ' : '') + (e.s || '') + (e.u ? ' ' + e.u : '')))));
};
FIELD_KINDS.hassArea = (target, key, label, value, apply) => {
  hassFetch();
  return h('label.field.select', null, h('span', null, label), h('select', { onchange: (e) => { apply(e.target.value || null); if (drawer) drawer(); } },
    h('option', { value: '' }, hassAll.areas.length ? 'Choose a room' : hassUp() ? 'Loading the rooms...' : 'Connect Home Assistant first'),
    hassAll.areas.map((a) => h('option', { value: a.id, selected: a.id === value }, a.name))));
};

// Several entities, as chips: none chosen until tapped. options: [[id, name], ...] or a function giving that.
FIELD_KINDS.hassMany = (target, key, label, value, apply, options) => {
  hassFetch();
  const list = typeof options === 'function' ? options(target) : options, on = value || [];
  return h('div.field.wide', null, h('span', null, label), h('div.chips', null, list.length ? list.map(([id, name]) => h('button' + (on.includes(id) ? '.on' : ''), { onclick: () => {
    const next = on.includes(id) ? on.filter((x) => x !== id) : [...on, id];
    apply(next.length ? next : null);
    if (drawer) drawer();
  } }, name)) : h('span.sub', null, hassUp() ? 'Loading...' : 'Connect Home Assistant first')));
};

/* ---------- How each entity reads ---------- */

// "12 min", "2 h 5 min": how long something has been so.
function hassFor(ms) {
  const m = Math.max(0, Math.floor(ms / 60000)), hours = Math.floor(m / 60);
  return hours >= 48 ? Math.floor(hours / 24) + ' days' : hours ? hours + ' h' + (m % 60 && hours < 10 ? ' ' + (m % 60) + ' min' : '') : m + ' min';
}
// A door, window, gate or lock, and whether it is open or unlocked now.
const hassDoor = (id, e) => { const d = hassDomain(id), dc = (e && e.dc) || ''; return d === 'lock' || (d === 'binary_sensor' && dc === 'lock') || (d === 'cover' && /^(garage|gate|door|window)$/.test(dc)) || (d === 'binary_sensor' && hassPart(dc) === 'door'); };
const hassOpen = (id, e) => !!e && hassDoor(id, e) && (hassDomain(id) === 'binary_sensor' ? e.s === 'on' : hassDomain(id) === 'lock' ? /^(unlocked|open|jammed)$/.test(e.s) : /^(open|opening|closing)$/.test(e.s));
// A plug's or machine's power, in watts, or null.
const hassWatts = (e) => { const v = e && /^k?W$/.test(e.u || '') && e.s !== '' ? Number(e.s) : NaN; return Number.isFinite(v) ? v * (e.u === 'kW' ? 1000 : 1) : null; };

const HASS_ON = { door: ['Open', 'Closed'], window: ['Open', 'Closed'], garage_door: ['Open', 'Closed'], opening: ['Open', 'Closed'], lock: ['Unlocked', 'Locked'],
  motion: ['Motion', 'Clear'], occupancy: ['Occupied', 'Clear'], presence: ['Home', 'Away'], smoke: ['Smoke!', 'Clear'], gas: ['Gas!', 'Clear'],
  carbon_monoxide: ['CO!', 'Clear'], moisture: ['Wet!', 'Dry'], problem: ['Problem', 'OK'], battery: ['Low', 'Normal'], connectivity: ['Connected', 'Offline'] };
// Which sound (under Sounds, Home Assistant) a binary sensor's alert plays.
function hassPart(dc) {
  if (/door|window|opening|garage/.test(dc || '')) return 'door';
  if (/motion|occupancy|presence|vibration/.test(dc || '')) return 'motion';
  if (/smoke|gas|carbon/.test(dc || '')) return 'smoke';
  if (/moisture/.test(dc || '')) return 'leak';
  return 'other';
}
function hassIcon(id, e) {
  const d = hassDomain(id), dc = (e && e.dc) || '';
  if (d === 'light') return 'light';
  if (d === 'switch' || d === 'input_boolean') return 'power';
  if (d === 'fan') return 'weather';
  if (d === 'script') return 'script';
  if (d === 'scene') return 'palette';
  if (d === 'button') return 'bolt';
  if (d === 'climate') return 'gauge';
  if (d === 'vacuum') return 'restart';
  if (d === 'todo') return 'list';
  if (d === 'cover') return 'layers';
  if (d === 'media_player') return 'music';
  if (d === 'lock') return 'lock';
  if (d === 'binary_sensor') return /door|window|opening|garage/.test(dc) ? 'home' : /motion|occupancy|presence/.test(dc) ? 'person' : /smoke|gas|carbon|moisture|problem/.test(dc) ? 'warning' : 'bell';
  if (/temperature/.test(dc)) return 'weather';
  if (/power|energy|current|voltage/.test(dc)) return 'bolt';
  if (/battery/.test(dc)) return 'battery';
  return 'gauge';
}
function hassState(id, e) {
  if (!e) return '';
  const d = hassDomain(id), s = e.s;
  if (s === 'unavailable' || s === 'unknown') return s === 'unknown' ? 'Unknown' : 'Unavailable';
  if (d === 'binary_sensor') { const w = HASS_ON[e.dc]; return w ? (s === 'on' ? w[0] : w[1]) : s === 'on' ? 'On' : 'Off'; }
  if (d === 'sensor' || d === 'number' || d === 'input_number') {
    const n = Number(s);
    return Number.isFinite(n) ? (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10) + (e.u ? (e.u === '%' || e.u.startsWith('°') ? '' : ' ') + e.u : '') : s;
  }
  if (d === 'climate') { const a = e.a || {}; return (a.current_temperature != null ? a.current_temperature + '°' : '') + (a.hvac_action ? ' · ' + a.hvac_action : s ? ' · ' + s : ''); }
  if (d === 'cover') { const p = e.a && e.a.current_position; return s.charAt(0).toUpperCase() + s.slice(1) + (p != null && s !== 'closed' ? ' ' + p + '%' : ''); }
  if (d === 'light' && s === 'on' && e.a && e.a.brightness != null) return 'On ' + Math.round(e.a.brightness / 2.55) + '%';
  if (d === 'scene' || d === 'script' || d === 'button') return '';
  if (d === 'vacuum') return ({ cleaning: 'Cleaning', docked: 'On its dock', returning: 'Going home', paused: 'Paused', idle: 'Stopped', error: 'Stuck, needs help' }[s] || s) + (e.a && e.a.battery_level != null ? ' · ' + e.a.battery_level + '%' : '');
  if (d === 'media_player' || d === 'lock') return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
  return s === 'on' ? 'On' : s === 'off' ? 'Off' : s;
}
const hassToggles = (id) => ['light', 'switch', 'input_boolean', 'fan'].includes(hassDomain(id));
const hassRuns = (id) => ['script', 'scene', 'button', 'input_button'].includes(hassDomain(id));
const hassDims = (e) => !!e && !!e.a && (e.a.supported_color_modes || []).some((m) => m !== 'onoff');
const hassColours = (e) => !!e && e.a && (e.a.supported_color_modes || []).some((m) => /^(hs|xy|rgb|rgbw|rgbww)$/.test(m));
const hassWhites = (e) => !!e && e.a && (e.a.supported_color_modes || []).includes('color_temp');

function hassRun(id) {
  const d = hassDomain(id);
  return hassCall(id, d === 'button' || d === 'input_button' ? 'press' : 'turn_on');
}

const HASS_HUES = [['#ff3b30', [255, 59, 48]], ['#ff9500', [255, 149, 0]], ['#ffcc00', [255, 204, 0]], ['#34c759', [52, 199, 89]], ['#00c7be', [0, 199, 190]],
  ['#0a84ff', [10, 132, 255]], ['#5e5ce6', [94, 92, 230]], ['#bf5af2', [191, 90, 242]], ['#ff375f', [255, 55, 95]]];
const HASS_WHITES = [['Warm', 2700, '#ffc27a'], ['Soft', 3500, '#ffdcae'], ['Neutral', 4500, '#fff1df'], ['Cool', 6000, '#e9f1ff']];
const hassWhite = (id, e, k) => hassCall(id, 'turn_on', { color_temp_kelvin: clamp(k, (e && e.a && e.a.min_color_temp_kelvin) || 2000, (e && e.a && e.a.max_color_temp_kelvin) || 6500) });

// What a media player says it can do (Home Assistant's supported_features bits).
const HASS_MEDIA = { set: 4, mute: 8, previous: 16, next: 32, on: 128 };
const hassCan = (e, what) => !!e && !!e.a && ((e.a.supported_features || 0) & HASS_MEDIA[what]) !== 0;
const hassPlay = (id) => { const e = hassEntity(null, id); return hassCall(id, e && (e.s === 'off' || e.s === 'standby') && hassCan(e, 'on') ? 'turn_on' : 'media_play_pause'); };
const hassPlaying = (e) => (e && e.a && [e.a.media_title, e.a.media_artist].filter(Boolean).join(', ')) || '';

// A thermostat's target, stepped by taps and sent a moment after the last one. shown(text) draws it.
// A thermostat that heats and cools has two targets instead: one stepper each (key), told of each other (other), as Home
// Assistant wants both in one go. They never cross.
function hassStepper(id, shown, key) {
  key = key || 'temperature';
  let want = null, timer = 0;
  const o = { shown, other: null, value: (e) => (want !== null ? want : e && e.a ? e.a[key] : null), step: (dir) => {
    const e = hassEntity(null, id); if (!e || e.a[key] == null) return;
    const st = e.a.target_temp_step || 0.5, other = o.other && o.other.value(e);
    let least = e.a.min_temp || 5, most = e.a.max_temp || 35;
    if (other != null) { if (key === 'target_temp_low') most = other - st; else least = other + st; }
    want = +clamp(Math.round((o.value(e) + dir * st) / st) * st, least, most).toFixed(2);
    o.shown(want + '°');
    clearTimeout(timer);
    timer = setTimeout(() => {
      hassCall(id, 'set_temperature', o.other ? { [key]: want, [key === 'target_temp_low' ? 'target_temp_high' : 'target_temp_low']: o.other.value(hassEntity(null, id)) } : { temperature: want });
      setTimeout(() => { want = null; }, 4000);
    }, 900);
  } };
  return o;
}
const hassRange = (e) => !!e && !!e.a && e.a.temperature == null && e.a.target_temp_low != null && e.a.target_temp_high != null;
// A way into the house: the panel closes it, never opens it (the companion refuses).
const hassWayIn = (e) => /^(garage|gate|door)$/.test((e && e.dc) || '');

// Colours and whites for a light, in a small card.
function hassColourSheet(id) {
  const e = hassEntity(null, id);
  const pop = popup(hassName(id));
  pop.body.classList.add('hassColours');
  if (hassColours(e)) pop.body.append(h('div.hassSwatches', null, HASS_HUES.map(([css, rgb]) => h('button.hassSwatch', { style: { background: css }, 'aria-label': 'Colour ' + css,
    onclick: () => hassCall(id, 'turn_on', { rgb_color: rgb }) }))));
  if (hassWhites(e) || hassColours(e)) pop.body.append(h('div.hassSwatches', null, HASS_WHITES.map(([name, k, css]) => h('button.hassSwatch.white', { style: { background: css }, onclick: () => hassWhite(id, e, k) }, name))));
  if (!hassColours(e) && !hassWhites(e)) pop.body.append(h('p', null, 'This light has no colours.'));
}

/* ---------- A sparkline from Home Assistant's history ---------- */

const hassHistories = {};
function hassHistory(id, hours) {
  const key = id + '|' + hours, c = hassHistories[key];
  if (c && Date.now() - c.at < 300000) return c.promise;
  const promise = api('do', { service: 'hass', action: 'history', args: { entity: id, hours } }).then((r) => (r.result && r.result.points) || []).catch(() => []);
  hassHistories[key] = { at: Date.now(), promise };
  return promise;
}
// marks: levels to draw as lines across it, where they fall inside what the graph shows.
function sparkline(points, svg, marks) {
  if (points.length < 2) { svg.innerHTML = ''; return; }
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const px = (x) => ((x - x0) / (x1 - x0 || 1)) * 100, py = (y) => 38 - ((y - y0) / (y1 - y0 || 1)) * 34;
  const line = points.map((p) => px(p[0]).toFixed(1) + ',' + py(p[1]).toFixed(1)).join(' ');
  svg.innerHTML = '<polyline class="area" points="0,40 ' + line + ' 100,40"/><polyline class="line" points="' + line + '"/>' +
    (marks || []).filter((m) => m >= y0 && m <= y1).map((m) => '<line class="mark" x1="0" x2="100" y1="' + py(m).toFixed(1) + '" y2="' + py(m).toFixed(1) + '"/>').join('');
}

/* ---------- The entity tile ---------- */

const HASS_OPEN_FOR = [['', 'Off'], ['2', 'After 2 minutes'], ['5', 'After 5 minutes'], ['10', 'After 10 minutes'], ['15', 'After 15 minutes'], ['30', 'After 30 minutes'], ['60', 'After an hour']];
const hassPower = (t) => hassDomain(t.entity) === 'sensor' && /^k?W$/.test((hassKnow(t.entity) || {}).u || '');
const HASS_POPS = [
  ['leftOpen', 'Tell me when it is left open or unlocked', 'select', () => HASS_OPEN_FOR, (t) => hassDoor(t.entity, hassKnow(t.entity))],
  ['done', 'Tell me when it finishes (a washing machine on a measuring plug)', 'check', null, hassPower],
  ['doneOn', 'Running above, in W (10 if empty)', 'text', null, (t) => t.done && hassPower(t)],
  ['doneOff', 'Finished below, in W (3 if empty)', 'text', null, (t) => t.done && hassPower(t)],
  ['doneFor', 'Below that for', 'select', () => [['2', '2 minutes'], ['1', '1 minute'], ['5', '5 minutes'], ['10', '10 minutes']], (t) => t.done && hassPower(t)],
  ['noPop', 'Pop-up when it opens or detects something', 'checkOff', null, (t) => hassDomain(t.entity) === 'binary_sensor'],
  ['cam', 'Show this camera with it', 'select', () => [['', 'None'], ...cameraList().map((c) => [c.id, c.name]), ...hassCameras()], (t) => hassDomain(t.entity) === 'binary_sensor' && !t.noPop && cameraList().length + hassCameras().length > 0],
  ['camGame', 'Words only while a game is on', 'check', null, (t) => hassDomain(t.entity) === 'binary_sensor' && !t.noPop && !!t.cam],
  ['camKeep', 'Keep a picture each time (on this PC, for 7 days)', 'check', null, (t) => hassDomain(t.entity) === 'binary_sensor' && !t.noPop && !!t.cam],
  ['part', 'Alert sound', 'select', () => [['', 'By its kind'], ...SOUND_PARTS.hass], (t) => hassDomain(t.entity) === 'binary_sensor' && !t.noPop],
  // Text, not number: an emptied number box saves 0, and 0 can be a real limit (0 °C).
  ['above', 'Pop-up above (leave empty for none)', 'text', null, (t) => hassDomain(t.entity) === 'sensor'],
  ['below', 'Pop-up below (leave empty for none)', 'text', null, (t) => hassDomain(t.entity) === 'sensor'],
  ['noLimitPop', 'Pop-up when it goes past a limit', 'checkOff', null, (t) => hassDomain(t.entity) === 'sensor' && (hassLimit(t.above) !== null || hassLimit(t.below) !== null)]
];
function hassLimit(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

TYPES.hass = {
  fields: [['entity', 'Entity', 'hassEntity', (t) => (t.want ? t.want.split(',') : null)], ['label', 'Title', 'text'],
    ['hours', 'Graph of the last', 'select', () => [['6', '6 hours'], ['1', 'Hour'], ['24', '24 hours'], ['72', '3 days']], (t) => hassDomain(t.entity) === 'sensor'],
    ['noGraph', 'Leave out the graph', 'check', null, (t) => hassDomain(t.entity) === 'sensor'], ...HASS_POPS],
  compact: { label: 'Home Assistant', icon: 'home', when: (s, t) => s.w <= 2 && s.h <= 2 && !hassToggles(t.entity) && !hassRuns(t.entity),
    summary: (d, t) => { const e = hassEntity(d, t.entity); return e ? hassState(t.entity, e) : hassStatus(d) || 'Choose an entity'; } },
  build(t, node, spot) {
    const id = t.entity || '', domain = hassDomain(id);
    const mark = icon(hassIcon(id, null)), name = h('b'), state = h('span.hassState');
    node.classList.toggle('counting', !!t.leftOpen);
    node.classList.add('hassTile', 'hass-' + (domain || 'none'), spot.w >= spot.h * 2 ? 'wide' : 'tall');
    const problem = h('p.problem');
    if (!id) {
      node.append(h('div.top', null, icon('home'), h('b', null, t.label || 'Home Assistant')), h('p.problem', null, 'Choose an entity in this tile\'s settings.'));
      return () => {};
    }
    let extra = null, update = () => {};
    if (hassToggles(id)) {
      // A big switch; a light that dims gets a brightness slider (drag or wheel), and colours when it has them.
      const button = h('button.hassSwitch', { onclick: () => hassCall(id, 'toggle'), 'aria-label': 'Turn on or off' }, mark, h('span.hassWords', null, name, state));
      const slider = (domain === 'light' || domain === 'fan') && spot.h >= 2 && spot.w >= 3 && fader({
        label: domain === 'fan' ? 'Speed' : 'Brightness', icon: domain === 'fan' ? 'weather' : 'brightness', across: true, slow: 300,
        get: (d) => { const e = hassEntity(d, id); if (!e || (domain === 'light' && !hassDims(e)) || (domain === 'fan' && e.a.percentage == null)) return null;
          return { value: e.s !== 'on' ? 0 : domain === 'fan' ? e.a.percentage : Math.round((e.a.brightness || 0) / 2.55), muted: e.s !== 'on' }; },
        set: (v) => (domain === 'fan' ? hassCall(id, v > 0 ? 'set_percentage' : 'turn_off', v > 0 ? { percentage: v } : {}) : v > 0 ? hassCall(id, 'turn_on', { brightness_pct: v }) : hassCall(id, 'turn_off')),
        tap: () => hassCall(id, 'toggle'), offText: 'Off'
      });
      const colour = domain === 'light' && press('palette', 'Colours', () => hassColourSheet(id));
      extra = h('div.hassControls', null, slider ? slider.node : null, colour || null);
      // On a tile with the room, the colours themselves: whites first, then as many hues as fit in one row.
      const strip = domain === 'light' && spot.w >= 5 && spot.h >= 3 && h('div.hassStrip', { hidden: true });
      let stripKey = '';
      const drawStrip = (e) => {
        const hue = hassColours(e), white = hassWhites(e), k = e && e.s === 'on' ? hue + '|' + white : '';
        strip.hidden = !k || !(hue || white);
        if (k === stripKey) return;
        stripKey = k;
        const list = [...(white || hue ? HASS_WHITES.filter((x, i) => (hue ? i % 3 === 0 : true)).map(([name, kelvin, css]) => [name + ' white', css, () => hassWhite(id, hassEntity(null, id), kelvin)]) : []),
          ...(hue ? HASS_HUES.map(([css, rgb]) => ['Colour ' + css, css, () => hassCall(id, 'turn_on', { rgb_color: rgb })]) : [])];
        strip.replaceChildren(...list.slice(0, Math.floor((spot.w * CELL - 36) / 54)).map(([name, css, run]) => h('button.hassSwatch', { style: { background: css }, 'aria-label': name, onclick: run })));
      };
      node.append(...[button, strip, extra].filter(Boolean));
      update = (d, e) => {
        if (strip) drawStrip(e);
        button.classList.toggle('on', !!e && e.s === 'on');
        if (slider) { slider.update(d); slider.node.hidden = !e || (domain === 'light' && !hassDims(e)); }
        if (colour) colour.hidden = !(hassColours(e) || hassWhites(e)) || e.s !== 'on';
        if (e && e.a && e.a.rgb_color && e.s === 'on') node.style.setProperty('--hass', 'rgb(' + e.a.rgb_color.join(',') + ')'); else node.style.removeProperty('--hass');
      };
    } else if (hassRuns(id)) {
      const button = h('button.hassRun', { onclick: async () => { if (await hassRun(id) !== undefined) { button.classList.add('done'); setTimeout(() => button.classList.remove('done'), 1200); } } },
        mark, h('span.hassWords', null, name, state));
      node.append(button);
      update = (d, e) => setText(state, domain === 'scene' ? 'Tap to set' : domain === 'script' ? (e && e.s === 'on' ? 'Running...' : 'Tap to run') : 'Tap to press');
    } else if (domain === 'climate') {
      // The temperature now, and the target with steps either side; sent a moment after the last tap.
      const mode = h('button.pill.quiet.hassMode'), small = spot.w < 4 || spot.h < 3;
      if (small) mode.append(icon('gauge')); // no room for its words beside the target: they go under it
      const row = (key, name) => {
        const target = h('b.hassTarget'), label = h('small', null, name), stepper = hassStepper(id, (text) => setText(target, text), key);
        const down = press('remove', 'Lower' + (key ? ' ' + name.toLowerCase() : ''), () => stepper.step(-1)), up = press('add', 'Raise' + (key ? ' ' + name.toLowerCase() : ''), () => stepper.step(1));
        const box = h(key && spot.h < 4 ? 'button.hassTargetBox' : 'div.hassTargetBox', null, label, target);
        return { node: h('div.hassStep', null, down, box, up), box, label, target, stepper, draw(e) { const to = stepper.value(e); setText(target, to != null ? to + '°' : '-'); down.disabled = up.disabled = to == null; } };
      };
      // One target, or two for a thermostat that heats and cools: a row each, or on a low tile one row that a tap on the figure swaps.
      const one = row('', 'Target'), low = row('target_temp_low', 'Heat to'), high = row('target_temp_high', 'Cool to');
      low.stepper.other = high.stepper; high.stepper.other = low.stepper;
      let cooling = false, ranged = null;
      const arrange = () => { one.node.hidden = ranged; low.node.hidden = !ranged || (spot.h < 4 && cooling); high.node.hidden = !ranged || (spot.h < 4 && !cooling); };
      if (spot.h < 4) low.box.onclick = high.box.onclick = () => { cooling = !cooling; arrange(); };
      mode.onclick = () => openSheet('Mode', async () => {
        const e = hassEntity(null, id);
        return ((e && e.a.hvac_modes) || []).map((m) => ({ title: m.replace(/_/g, ' '), icon: m === 'off' ? 'power' : 'gauge', active: e.s === m, tap: () => hassCall(id, 'set_hvac_mode', { hvac_mode: m }) }));
      });
      extra = h('div.hassClimate', null, h('div.hassSteps', null, one.node, low.node, high.node), mode);
      node.classList.toggle('snug', small);
      node.append(...(small ? [h('div.top', null, mark, name, state), extra] : [h('div.top', null, mark, name), h('div.hassBig', null, state), extra]));
      update = (d, e) => {
        const a = (e && e.a) || {};
        setText(state, a.current_temperature != null ? a.current_temperature + '°' : hassState(id, e));
        if (hassRange(e) !== ranged) { ranged = hassRange(e); arrange(); }
        for (const r of [one, low, high]) if (!r.node.hidden) r.draw(e);
        const words = e ? (e.s || '').replace(/_/g, ' ') + (a.hvac_action && a.hvac_action !== e.s ? ' · ' + a.hvac_action : '') : '';
        if (small) { mode.setAttribute('aria-label', 'Mode: ' + words); setText(one.label, e && e.s === 'off' ? 'Off' : 'Target'); } else setText(mode, words);
      };
    } else if (domain === 'cover') {
      const canPos = (e) => !!e && ((e.a.supported_features || 0) & 4) === 4;
      const slider = spot.w >= 3 && spot.h >= 3 && fader({ label: 'Open', icon: 'layers', across: true, slow: 600,
        get: (d) => { const e = hassEntity(d, id); return canPos(e) ? { value: e.a.current_position || 0, muted: false } : null; },
        set: (v) => hassCall(id, 'set_cover_position', { position: v }), tap: () => hassCall(id, 'toggle') });
      const open = press('back', 'Open', () => hassCall(id, 'open_cover'));
      extra = h('div.hassCover', null, open, press('stop', 'Stop', () => hassCall(id, 'stop_cover')), press('back', 'Close', () => hassCall(id, 'close_cover')));
      node.append(...[h('div.top', null, mark, name, state), slider && slider.node, extra].filter(Boolean));
      update = (d, e) => { open.hidden = hassWayIn(e); if (slider) { slider.update(d); slider.node.hidden = !canPos(e) || hassWayIn(e); } };
    } else if (domain === 'media_player') {
      // What is on, with previous, play or pause and next, and the volume where the player has one.
      const song = h('b.hassSong'), artist = h('span.sub'), play = press('play', 'Play or pause', () => hassPlay(id));
      const previous = press('previous', 'Previous', () => hassCall(id, 'media_previous_track')), next = press('next', 'Next', () => hassCall(id, 'media_next_track'));
      const volume = spot.w >= 3 && spot.h >= 3 && fader({ label: 'Volume', icon: 'speaker', iconOff: 'speakerOff', across: true, slow: 300,
        get: (d) => { const e = hassEntity(d, id); return hassCan(e, 'set') && e.a.volume_level != null ? { value: Math.round(e.a.volume_level * 100), muted: !!e.a.is_volume_muted } : null; },
        set: (v) => hassCall(id, 'volume_set', { volume_level: v / 100 }),
        tap: (muted) => { if (hassCan(hassEntity(null, id), 'mute')) hassCall(id, 'volume_mute', { is_volume_muted: muted }); } });
      extra = h('div.hassMedia', null, previous, play, next);
      node.append(...[h('div.top', null, mark, name, state), h('div.hassNow', null, song, artist), extra, volume && volume.node].filter(Boolean));
      update = (d, e) => {
        const a = (e && e.a) || {};
        setText(song, a.media_title || (e && /playing|paused/.test(e.s) ? a.app_name || 'No title given' : 'Nothing playing'));
        setText(artist, a.media_title ? a.media_artist || a.app_name || '' : '');
        setIcon(play.firstChild, e && e.s === 'playing' ? 'pause' : 'play');
        previous.hidden = !hassCan(e, 'previous');
        next.hidden = !hassCan(e, 'next');
        if (volume) { volume.update(d); volume.node.hidden = !e || !hassCan(e, 'set') || a.volume_level == null; }
      };
    } else if (domain === 'lock') {
      // Whether it is locked, and Lock with a second tap. Unlocking is left to Home Assistant itself.
      const button = h('button.pill.hassLock');
      let armed = 0;
      const calm = () => { armed = 0; setText(button, 'Lock'); };
      button.onclick = () => {
        if (!armed) { armed = setTimeout(calm, 4000); setText(button, 'Tap again to lock'); return; }
        clearTimeout(armed);
        calm();
        hassCall(id, 'lock');
      };
      setText(button, 'Lock');
      node.append(h('div.top', null, mark, name), h('div.hassBig', null, state), button);
      update = (d, e) => { button.hidden = !e || e.s !== 'unlocked'; node.classList.toggle('active', !!e && /^(unlocked|open|jammed)$/.test(e.s)); };
    } else if (domain === 'vacuum') {
      const go = press('play', 'Start cleaning: tap twice', () => sure()), hold = press('pause', 'Pause', () => hassCall(id, 'pause')), home = press('home', 'Send home', () => hassCall(id, 'return_to_base'));
      const sure = hassTwice(go, 'Tap again to start cleaning', () => hassCall(id, 'start'));
      node.append(h('div.top', null, mark, name), h('div.hassBig', null, state), h('div.hassMedia', null, go, hold, home));
      update = (d, e) => { go.hidden = !e || e.s === 'cleaning'; hold.hidden = !e || e.s !== 'cleaning'; home.hidden = !e || e.s === 'docked' || e.s === 'returning'; node.classList.toggle('active', !!e && e.s === 'cleaning'); };
    } else {
      // A reading: big, with its graph; binary sensors show their word in colour.
      const graph = domain === 'sensor' && !t.noGraph && spot.h >= (t.done ? 3 : 2) && spot.w >= 3 && h('div.hassGraph');
      const svg = graph && document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      if (svg) { svg.setAttribute('viewBox', '0 0 100 40'); svg.setAttribute('preserveAspectRatio', 'none'); graph.append(svg); }
      const run = t.done && hassDomain(id) === 'sensor' && h('span.sub.hassRunning');
      node.append(...[h('div.top', null, mark, name), h('div.hassBig', null, state), run, graph].filter(Boolean));
      const marks = () => { const e = hassEntity(null, id), l = hassLevels(t), k = e && e.u === 'kW' ? 1000 : 1; return t.done ? [l.on / k, l.off / k] : null; };
      let points = [], last = null, loadedAt = 0;
      const hours = Number(t.hours || 6);
      const load = () => { loadedAt = Date.now(); hassHistory(id, hours).then((p) => { points = p.slice(); if (svg && svg.isConnected) sparkline(points, svg, marks()); }); };
      update = (d, e) => {
        node.classList.toggle('alarm', domain === 'binary_sensor' && !!e && e.s === 'on' && /smoke|gas|carbon|moisture|problem/.test(e.dc || ''));
        node.classList.toggle('active', domain === 'binary_sensor' && !!e && e.s === 'on');
        if (run) setText(run, e && hassUp(d) ? hassRunWords(t) : '');
        if (!svg || !e || !hassUp(d)) return;
        if (Date.now() - loadedAt > 300000) load();
        const v = Number(e.s);
        // Live readings join the history between loads, so the line keeps moving.
        if (Number.isFinite(v) && v !== last) {
          last = v;
          if (points.length) { points.push([Date.now(), v]); const from = Date.now() - hours * 3600000; while (points.length > 2 && points[0][0] < from) points.shift(); sparkline(points, svg, marks()); }
        }
      };
    }
    node.prepend(problem);
    return (d) => {
      const e = hassEntity(d, id), up = hassUp(d);
      node.classList.toggle('missing', !up || !e || e.s === 'unavailable');
      problem.hidden = up && !!e;
      setText(problem, !up ? hassStatus(d) : 'Home Assistant has no ' + id + '. Choose another in this tile\'s settings.');
      setIcon(mark, hassIcon(id, e));
      setText(name, t.label || (e ? e.n : id));
      if (!hassRuns(id) && domain !== 'climate') setText(state, hassState(id, e) + (t.leftOpen && e && e.t && hassOpen(id, e) ? ' · ' + hassFor(Date.now() - e.t) : '')); // those two write their own
      update(d, e);
    };
  }
};

// The first tap asks (a toast, and the button lights up), the second within 4 seconds does it.
function hassTwice(button, ask, run) {
  let armed = 0;
  const calm = () => { clearTimeout(armed); armed = 0; button.classList.remove('armed'); };
  return () => { if (armed) { calm(); run(); return; } armed = setTimeout(calm, 4000); button.classList.add('armed'); toast(ask); };
}

/* ---------- House check: what is on, open or unlocked in the whole home ---------- */

const hassCount = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
// "Front door unlocked, 1 window or door open, 5 lights on", or what is fine; only ever about what the home has.
function hassHouseWords(x) {
  const n = (k) => x.on[k].length, name = (k) => hassName(x.on[k][0]);
  const bad = [n('alarm') === 1 ? name('alarm') + ': ' + hassState(x.on.alarm[0], hassEntity(null, x.on.alarm[0])).toLowerCase() : n('alarm') ? n('alarm') + ' alarms' : '',
    n('locks') === 1 ? name('locks') + ' unlocked' : n('locks') ? n('locks') + ' locks open' : '', n('open') === 1 ? name('open') + ' open' : n('open') ? n('open') + ' doors or windows open' : '',
    n('lights') ? hassCount(n('lights'), 'light') + ' on' : '', n('plugs') ? hassCount(n('plugs'), 'plug') + ' on' : ''].filter(Boolean);
  if (bad.length) return bad;
  const has = x.has, lost = x.lost.length, fine = [has.lights ? 'Lights off' : '', has.open && !lost ? 'everything closed' : '', has.locks && !lost ? 'locked' : ''].filter(Boolean).join(', ');
  return [fine ? fine.charAt(0).toUpperCase() + fine.slice(1) : has.lights + has.open + has.locks + has.plugs ? 'Nothing on or open' : 'No lights, doors or locks in Home Assistant'];
}
const hassHouse = (d) => hassNow(d).house || null;
// Kept fresh only while a House check is being drawn: the companion stops 20 seconds after the last ask.
let hassHouseAsked = 0;
function hassHouseAsk() {
  if (!hassUp() || Date.now() - hassHouseAsked < 8000) return;
  hassHouseAsked = Date.now();
  api('do', { service: 'hass', action: 'house', args: {} }).catch(() => { hassHouseAsked = Date.now() - 6000; });
}

TYPES.hasshouse = {
  fields: [['label', 'Title', 'text'], ['noPlugs', 'Leave out plugs and switches', 'check'],
    ['keepOn', 'Lights "Lights off" leaves on', 'hassMany', () => hassAll.entities.filter((e) => hassDomain(e.id) === 'light').map((e) => [e.id, e.n])],
    ['plugsOff', 'Plugs it turns off as well', 'hassMany', () => hassAll.entities.filter((e) => hassDomain(e.id) === 'switch').map((e) => [e.id, e.n])]],
  compact: { label: 'House check', icon: 'home', when: (s) => s.w <= 2 || s.h < 2, summary: (d) => { hassHouseAsk(); const x = hassHouse(d); return !hassUp(d) ? hassStatus(d) : x ? hassHouseWords(x).join(', ') : 'Looking'; } },
  build(t, node, spot) {
    const title = h('b'), words = h('div.hassHouseLine'), chips = h('div.hassChips'), problem = h('p.problem', { hidden: true }), low = spot.h < 3;
    node.classList.add('hassTile', 'hassHouse');
    const off = h('button.pill.quiet.hassOff', { hidden: true }, icon('power'), spot.w >= 6 && h('span', null, 'Lights off'));
    const offWords = off.children[1];
    // Exactly what it counted: the lights listed but for those kept on, and the plugs chosen in its settings.
    const goes = () => { const x = hassHouse(); return x ? [...x.on.lights.filter((id) => !(t.keepOn || []).includes(id)), ...x.on.plugs.filter((id) => (t.plugsOff || []).includes(id))] : []; };
    const says = (ids) => { const l = ids.filter((id) => hassDomain(id) === 'light').length, p = ids.length - l; return [l && hassCount(l, 'light'), p && hassCount(p, 'plug')].filter(Boolean).join(' and '); };
    let armed = 0;
    const calm = () => { clearTimeout(armed); armed = 0; if (offWords) setText(offWords, 'Lights off'); off.classList.remove('armed'); };
    off.onclick = () => {
      if (!armed) { armed = setTimeout(calm, 4000); off.classList.add('armed'); if (offWords) setText(offWords, 'Tap again'); toast('Tap again to turn off ' + says(goes()) + '.'); return; }
      calm();
      const ids = goes();
      if (ids.length) act('hass', 'lightsOff', { ids });
    };
    node.append(h('div.top', null, icon('home'), title, off), problem, words, ...(low ? [] : [chips]));
    let key = '';
    return (d) => {
      hassHouseAsk();
      const x = hassHouse(d), up = hassUp(d);
      setText(title, t.label || 'House check');
      problem.hidden = up && !!x;
      if (!problem.hidden) setText(problem, up ? 'Looking...' : hassStatus(d));
      words.hidden = chips.hidden = !problem.hidden;
      node.classList.toggle('missing', !up);
      if (!up || !x) { off.hidden = true; key = ''; return; }
      const seen = t.noPlugs ? { ...x, on: { ...x.on, plugs: [] } } : x, goer = goes();
      off.hidden = !goer.length;
      off.setAttribute('aria-label', 'Turn off ' + says(goer) + ': tap twice');
      const next = JSON.stringify([seen.on, x.lost, x.has, Object.keys(seen.on).map((k) => seen.on[k].map((id) => { const e = hassEntity(d, id); return e && [e.n, e.s]; }))]);
      node.classList.toggle('alarm', !!x.on.alarm.length);
      if (next === key) return;
      key = next;
      const parts = hassHouseWords(seen);
      words.replaceChildren(...parts.map((p, i) => h('b' + (i < x.on.alarm.length + x.on.locks.length ? '.warn' : ''), null, p)), ...(x.lost.length ? [h('span.sub', null, hassCount(x.lost.length, 'door or lock', 'doors or locks') + (x.lost.length === 1 ? ' does' : ' do') + ' not answer')] : []));
      if (low) return;
      const kindOf = (id) => (seen.on.alarm.includes(id) ? 'alarm' : '');
      const rooms = (id) => { const e = hassEntity(d, id), a = e && e.area && (hassAll.areas.find((r) => r.id === e.area) || {}).name; return kindOf(id) === 'alarm' ? (a ? a + ' · ' : '') + hassState(id, e) : a || hassState(id, e); };
      chips.replaceChildren(...[['alarm', '.alert'], ['locks', '.alert'], ['open', '.on'], ['lights', '.on'], ['plugs', '.on']].flatMap(([kind, cls]) => seen.on[kind].map((id) => {
        const e = hassEntity(d, id), name = hassName(id);
        // A light turns off with one tap, as in a room. Anything else opens its own card, where a lock can be locked.
        return h('button.hassChip' + cls, { 'data-name': name, 'data-group': rooms(id), onclick: () => (kind === 'lights' ? hassCall(id, 'turn_off') : openTileSheet({ id: 'house-' + id, type: 'hass', entity: id })) },
          icon(hassIcon(id, e)), h('span', null, h('b', null, name), h('small', null, rooms(id))));
      })));
      itFitGrid(chips, 'House check', (n) => n.dataset.name);
    };
  }
};

/* ---------- A to-do or shopping list ---------- */

const hassTodos = {}; // list id: { at, count, items, busy, fault }
async function hassTodoRead(id, after) {
  const c = hassTodos[id] || (hassTodos[id] = { at: 0, items: null });
  if (c.busy) { c.again = true; return; }
  c.busy = true;
  try {
    const { result } = await api('do', { service: 'hass', action: 'todo', args: { entity: id } });
    Object.assign(c, { at: Date.now(), items: result.items || [], fault: '' });
  } catch (e) { Object.assign(c, { at: Date.now(), fault: e.message || 'no answer' }); }
  c.busy = false;
  if (c.again) { c.again = false; return hassTodoRead(id, after); }
  if (after) after();
}
const hassLists = () => [...new Set([...tilesOfType('hasstodo').map((t) => t.entity), ...hassAll.entities.filter((e) => hassDomain(e.id) === 'todo').map((e) => e.id)].filter(Boolean))];
const hassTodoCan = (id, bit) => { const e = hassEntity(null, id); return !e || !e.a || e.a.supported_features == null || (e.a.supported_features & bit) !== 0; }; // 1 add, 4 tick
async function hassTodoAdd(id, text) {
  if (await act('hass', 'todoAdd', { entity: id, text }) === undefined) return false;
  toast(text + ' is on ' + hassName(id) + '.');
  hassTodoRead(id);
  return true;
}
// Type something new, or tap what was on the list before to put it back.
function hassTodoSheet(id) {
  const pop = popup('Add to ' + hassName(id));
  const input = h('input', { type: 'text', maxLength: 200, placeholder: 'What to add', 'aria-label': 'What to add', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') add(); } });
  const add = async () => { const text = input.value.trim(); if (text && await hassTodoAdd(id, text)) input.value = ''; };
  const old = h('div.chips');
  pop.body.classList.add('hassAdd');
  pop.body.append(h('div.step', null, input, h('button.pill', { onclick: add }, 'Add')), h('p.sub', null, 'Type on the PC\'s keyboard, or tap something that was on the list before.'), old);
  const done = ((hassTodos[id] || {}).items || []).filter((x) => x.done), open = new Set(((hassTodos[id] || {}).items || []).filter((x) => !x.done).map((x) => x.text.toLowerCase())), seen = new Set();
  const again = done.filter((x) => { const k = x.text.toLowerCase(); return !open.has(k) && !seen.has(k) && seen.add(k); }).slice(0, 40);
  old.replaceChildren(...(again.length ? again.map((x) => h('button', { onclick: async (e) => { const b = e.currentTarget; b.disabled = true; if (await act('hass', 'todoSet', { entity: id, id: x.id, done: false }) === undefined) b.disabled = false; else { b.remove(); toast(x.text + ' is back on the list.'); hassTodoRead(id); } } }, x.text)) : [h('span.sub', null, 'Nothing ticked off yet.')]));
  input.focus();
}

TYPES.hasstodo = {
  fields: [['entity', 'List', 'hassEntity', ['todo']], ['label', 'Title', 'text']],
  compact: { label: 'To-do list', icon: 'list', when: (s) => s.w <= 2 || s.h < 3, summary: (d, t) => { const e = hassEntity(d, t.entity); return !e ? hassStatus(d) || 'Choose a list' : Number(e.s) ? e.s + ' to do' : e.s === '0' ? 'All done' : hassState(t.entity, e); } },
  build(t, node, spot) {
    const id = t.entity || '', title = h('b'), count = h('span.sub', { hidden: spot.w < 4 }), rows = h('div.hassTodo'), problem = h('p.problem', { hidden: true }), add = press('add', 'Add to the list', () => hassTodoSheet(id));
    node.classList.add('hassTile', 'hassList');
    node.append(h('div.top', null, icon('list'), title, count, add), problem, rows);
    let key = '', asked = null, ticked = {};
    const read = () => hassTodoRead(id, () => { if (node.isConnected) draw(S.data); });
    const tick = async (x) => {
      ticked[x.id] = Date.now();
      draw(S.data);
      const ok = await act('hass', 'todoSet', { entity: id, id: x.id, done: true }) !== undefined;
      if (!ok) delete ticked[x.id];
      await read();
    };
    const draw = (d) => {
      const e = hassEntity(d, id), up = hassUp(d), c = hassTodos[id] || {};
      const why = !up ? hassStatus(d) : !id ? 'Choose a list in this tile\'s settings.' : !e ? 'Home Assistant has no such list. Choose another in this tile\'s settings.' : e.s === 'unavailable' ? 'The list is not available in Home Assistant just now.' : c.fault ? 'The list could not be read: ' + c.fault : '';
      problem.hidden = !why;
      setText(problem, why);
      node.classList.toggle('missing', !up || !e);
      add.hidden = !!why || !hassTodoCan(id, 1);
      setText(title, t.label || (e ? e.n : 'To-do list'));
      const open = (c.items || []).filter((x) => !x.done && !ticked[x.id]);
      setText(count, why || !c.items ? '' : open.length ? open.length + ' to do' : '');
      const next = JSON.stringify([why, !!c.items, open]);
      if (next === key) return;
      key = next;
      rows.replaceChildren(...(why ? [] : !c.items ? [h('p.sub', null, 'Loading...')] : !open.length ? [h('p.sub', null, 'All done.')] : open.map((x) => h('button.hassItem', { disabled: !hassTodoCan(id, 4), 'aria-label': 'Tick off ' + x.text, 'data-name': x.text, onclick: () => tick(x) }, h('i'), h('span', null, x.text), x.due ? h('small', null, hassDue(x.due)) : null))));
      itFitGrid(rows, title.textContent, (n) => n.dataset.name);
    };
    return (d) => {
      const e = hassEntity(d, id), c = hassTodos[id];
      // Read when it appears, when the number of open items changes, and every 10 minutes while it shows (a new name changes no number).
      if (e && hassUp(d) && e.s !== 'unavailable' && (asked !== e.s || !c || Date.now() - c.at > 600000)) { asked = e.s; for (const k in ticked) if (Date.now() - ticked[k] > 5000) delete ticked[k]; read(); }
      draw(d);
    };
  }
};
function hassDue(due) {
  const day = new Date(due.length === 10 ? due + 'T00:00' : due), days = Math.round((new Date(day).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  return days < 0 ? 'Late' : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : day.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/* ---------- A room: its area's lights, switches, readings and scenes together ---------- */

TYPES.hassroom = {
  fields: [['area', 'Room', 'hassArea'], ['label', 'Title', 'text'], ['noReadings', 'Leave out the readings', 'check'], ['noScenes', 'Leave out the scenes and scripts', 'check'],
    ['dim', 'Hold a light to dim it', 'check'], ['pop', 'Pop-up for smoke, gas and leaks in this room', 'check'], ['popDoors', 'Pop-up when a door or window opens in this room', 'check'],
    ['leftOpen', 'Tell me when a door or window here is left open', 'select', () => HASS_OPEN_FOR], ['house', 'House check button', 'check'],
    ['vacuum', 'Robot vacuum', 'hassEntity', ['vacuum'], () => hassAll.entities.some((e) => hassDomain(e.id) === 'vacuum')]],
  build(t, node, spot) {
    const title = h('b'), readings = h('span.sub.hassRoomReadings'), chips = h('div.hassChips'), problem = h('p.problem');
    node.classList.add('hassTile', 'hassRoom');
    // Everything in the room that is on: lights, switches and fans. Not helpers, locks, blinds or heating.
    const lit = () => { const room = (hassNow().rooms || {})[t.area]; return room ? room.ids.filter((id) => { const e = hassEntity(null, id); return e && e.s === 'on' && ['light', 'switch', 'fan'].includes(hassDomain(id)); }) : []; };
    let armed = 0;
    const offWords = h('span', null, 'Room off'), calm = () => { armed = 0; setText(offWords, 'Room off'); off.classList.remove('armed'); };
    const off = h('button.pill.quiet.hassOff', { hidden: true, onclick: () => {
      if (!armed) { armed = setTimeout(calm, 4000); setText(offWords, 'Tap again'); off.classList.add('armed'); return; }
      clearTimeout(armed);
      calm();
      lit().forEach((id) => hassCall(id, 'turn_off'));
    } }, icon('power'), spot.w >= 6 && offWords);
    off.setAttribute('aria-label', 'Turn this room off: tap twice');
    const house = t.house && spot.w >= 4 && press('check', 'House check', () => openTileSheet({ id: 'house-' + t.id, type: 'hasshouse' }));
    const vacuum = t.vacuum && spot.w >= 4 && press('restart', 'Vacuum', () => openSheet(hassName(t.vacuum), async () => {
      const e = hassEntity(null, t.vacuum);
      if (!e) return [];
      const busy = e.s === 'cleaning', can = !!((e.a.supported_features || 0) & 16384), word = hassState(t.vacuum, e);
      return [...(busy ? [{ title: 'Pause', sub: word, icon: 'pause', tap: () => hassCall(t.vacuum, 'pause') }] : [
        ...(can ? [{ title: 'Clean this room', sub: word, icon: 'home', confirm: true, tap: () => hassCall(t.vacuum, 'clean_area', { area: t.area }) }] : []),
        { title: 'Clean everywhere', sub: can ? '' : word, icon: 'play', confirm: true, tap: () => hassCall(t.vacuum, 'start') }]),
        ...(e.s === 'docked' || e.s === 'returning' ? [] : [{ title: 'Send home', icon: 'back', tap: () => hassCall(t.vacuum, 'return_to_base') }])];
    }));
    if (spot.w < 6 && (vacuum || house)) readings.hidden = true; // no room beside the buttons
    node.append(h('div.top', null, ...[icon('home'), title, readings, vacuum, house, off].filter(Boolean)), problem, chips);
    const steppers = {}, wide = spot.w >= 6;
    let heldAt = 0; // a light chip held to dim: letting go is not a tap as well
    // The small buttons a chip carries on a wide tile: heating down and up, a blind up, stop and down, music play and next.
    const small = (glyph, label, run, cls) => h('button.round' + (cls || ''), { 'aria-label': label, onclick: (e) => { e.stopPropagation(); run(); } }, icon(glyph));
    const controls = (id, e, words) => {
      const d = hassDomain(id);
      if (!wide) return null;
      if (d === 'climate' && e.a && e.a.temperature != null) {
        const s = steppers[id] || (steppers[id] = hassStepper(id));
        const now = hassState(id, e);
        s.shown = (text) => setText(words, now + ' · to ' + text);
        s.shown(s.value(e) + '°');
        return [small('remove', 'Lower ' + e.n, () => s.step(-1)), small('add', 'Raise ' + e.n, () => s.step(1))];
      }
      if (d === 'cover') return [...(hassWayIn(e) ? [] : [small('back', 'Open ' + e.n, () => hassCall(id, 'open_cover'), '.up')]),
        small('stop', 'Stop ' + e.n, () => hassCall(id, 'stop_cover')), small('back', 'Close ' + e.n, () => hassCall(id, 'close_cover'), '.down')];
      if (d === 'media_player') return [small(e.s === 'playing' ? 'pause' : 'play', 'Play or pause ' + e.n, () => hassPlay(id)), ...(hassCan(e, 'next') ? [small('next', 'Next on ' + e.n, () => hassCall(id, 'media_next_track'))] : [])];
      return null;
    };
    let key = '';
    return (d) => {
      const x = hassNow(d), room = (x.rooms || {})[t.area];
      setText(title, t.label || (room ? room.name : 'Room'));
      const why = !hassUp(d) ? hassStatus(d) : !t.area ? 'Choose a room in this tile\'s settings.' : !room ? 'Home Assistant has no such room (or this account cannot read rooms).' : !room.ids.length ? 'Nothing to show in this room.' : '';
      problem.hidden = !why;
      setText(problem, why);
      node.classList.toggle('missing', !!why && (!room || !hassUp(d)));
      off.hidden = !room || !lit().length || spot.w < 4;
      if (!room) { chips.replaceChildren(); key = ''; setText(readings, ''); return; }
      const ents = room.ids.map((id) => [id, hassEntity(d, id)]).filter(([, e]) => e);
      // The room's temperature and humidity up top.
      setText(readings, t.noReadings || !hassUp(d) ? '' : ents.filter(([id, e]) => hassDomain(id) === 'sensor' && /temperature|humidity/.test(e.dc)).slice(0, 3).map(([id, e]) => hassState(id, e)).join(' · '));
      const shown = ents.filter(([id, e]) => hassToggles(id) || (!t.noScenes && hassRuns(id)) || ['climate', 'cover', 'media_player', 'lock'].includes(hassDomain(id)) ||
        (hassDomain(id) === 'binary_sensor' && /door|window|opening|motion|occupancy|smoke|gas|carbon|moisture/.test(e.dc || '')));
      const next = JSON.stringify(shown.map(([id, e]) => [id, e.s, e.n, e.a && [e.a.brightness, e.a.temperature, e.a.current_temperature, e.a.current_position, e.a.media_title, e.a.hvac_action]]));
      if (next === key) return;
      key = next;
      chips.replaceChildren(...shown.map(([id, e]) => {
        const on = e.s === 'on' || e.s === 'open' || e.s === 'heat' || e.s === 'cool' || e.s === 'playing';
        const dims = t.dim && hassDomain(id) === 'light' && hassDims(e);
        const tap = dims ? () => { if (Date.now() - heldAt > 700) hassCall(id, 'toggle'); } : hassToggles(id) ? () => hassCall(id, 'toggle') : hassRuns(id) ? () => hassRun(id) : () => openTileSheet({ id: 'room-' + id, type: 'hass', entity: id });
        const words = h('small', null, (hassDomain(id) === 'media_player' && hassPlaying(e)) || hassState(id, e)), extra = controls(id, e, words);
        const name = e.n.replace(new RegExp('^' + (room.name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'i'), '');
        const hold = dims ? (ev) => { ev.preventDefault(); ev.stopPropagation(); heldAt = Date.now(); openTileSheet({ id: 'room-' + id, type: 'hass', entity: id }); } : null;
        // A chip with buttons of its own cannot be a button itself.
        return h((extra ? 'div.hassChip.has' : 'button.hassChip') + (on ? '.on' : '') + (hassDomain(id) === 'binary_sensor' && e.s === 'on' ? '.alert' : ''), { onclick: tap, oncontextmenu: hold, 'data-name': name },
          icon(hassIcon(id, e)), h('span', null, h('b', null, name), words), ...(extra || []));
      }));
      itFitGrid(chips, title.textContent, (n) => n.dataset.name); // what does not fit goes behind "+N more" (it.js)
    };
  }
};

/* ---------- Readings for rules and gauges ---------- */

// Numeric entities the layout uses; in the editor, also every numeric entity, so the readings picker can offer them.
function hassMetrics() {
  const x = S.data.hass;
  if (!x || x.status !== 'connected') return [];
  const out = [], seen = new Set();
  const add = (id, n, s, u) => {
    const v = Number(s);
    if (seen.has(id) || s === '' || s === null || !Number.isFinite(v)) return;
    seen.add(id);
    out.push({ id: 'hass:' + id, name: n + ' (Home Assistant)', unit: u || '', value: v, max: u === '%' ? 100 : 0 });
  };
  for (const [id, e] of Object.entries(x.entities || {})) if (/^(sensor|number|input_number)$/.test(hassDomain(id))) add(id, e.n, e.s, e.u);
  if (!inWidget) for (const e of hassAll.entities) if (/^(sensor|number|input_number)$/.test(hassDomain(e.id))) add(e.id, e.n, e.s, e.u);
  return out;
}

/* ---------- Pop-ups and alert sounds ---------- */

SOUND_KINDS.push(['hass', 'Home Assistant alerts', 'Home Assistant']);
SOUND_PARTS.hass = [['door', 'Doors and windows'], ['motion', 'Motion'], ['smoke', 'Smoke and gas'], ['leak', 'Leaks'], ['threshold', 'Readings past a limit'], ['done', 'An appliance has finished'], ['other', 'Other sensors']];
// The sound a row starts on when it is switched on (SoundSynth.cs names).
Object.assign(SOUND_SUGGEST, { hass_door: 'homechime', hass_motion: 'blip', hass_smoke: 'pulse', hass_leak: 'headsup', hass_threshold: 'headsup', hass_done: 'homechime', hass_other: 'homechime' });
const HASS_LOOK = { door: ['🚪', '#0a84ff', 'OPEN'], motion: ['🏃', '#7c66dc', 'MOTION'], smoke: ['🔥', '#e5484d', 'SMOKE'], leak: ['💧', '#00a2c7', 'LEAK'], threshold: ['📈', '#f5a524', 'LIMIT'], done: ['✅', '#30a46c', 'FINISHED'], other: ['🏠', '#30a46c', 'ALERT'] };

// For rules (happens.js): the sensor's id is saved as 'hass:<id>', so the companion watches it even without a tile (Pinned).
const hassDoneTiles = () => tilesOfType('hass').filter((t) => t.done && t.entity);
watchFor({ group: 'Home Assistant', needs: ['hass'], events: {
  'hass:sensor': { label: 'A door opens, or a sensor detects something', pick: () => { hassFetch(); return hassAll.entities.filter((e) => hassDomain(e.id) === 'binary_sensor').map((e) => ['hass:' + e.id, e.n]); } },
  'hass:done': { label: 'An appliance has finished', pick: () => hassDoneTiles().map((t) => [t.entity, t.label || hassName(t.entity)]) } } });

function hassPop(part, word, line, key, tap, more) {
  const [mark, color] = HASS_LOOK[part] || HASS_LOOK.other;
  if (typeof devAlert === 'function') devAlert({ kind: 'hass', mark, word, line, color, tap, ...more });
  alertSound('hass', part + ':' + key);
}

// Smoke, gas, carbon monoxide and water leaks: shown and heard whatever else is going on. Not held, not lost to a mute of Home
// Assistant or to another pop-up, and not kept back because this camera was shown a moment ago. Only the person's own Mute on
// such a pop-up, or a sound set to Off under Sounds, quiets them.
ALERT_NAMES.hassalarm = 'Smoke, gas and leak';
Object.assign(SOUND_DEFAULTS, { hass_smoke: 'pulse', hass_leak: 'headsup' });
const HASS_ALARM = { smoke: 'SMOKE', gas: 'GAS', carbon_monoxide: 'CARBON MONOXIDE', moisture: 'WATER LEAK' };
// list: { dc, kind, part, name, key, open, cam, keep }, all that went off since the last look, on one card.
function hassAlarms(list) {
  if (!list.length || alertMuted('hassalarm') || (inWidget && !slotIsReal())) return;
  const only = (x) => [...new Set(x)], [mark, color] = HASS_LOOK[list[0].kind], word = only(list.map((x) => HASS_ALARM[x.dc])).join(' AND '), line = only(list.map((x) => x.name)).join(', ');
  const seen = list.find((x) => x.cam), a = { kind: 'hassalarm', mark, word, line, sub: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), color, tap: list[0].open, tapLabel: 'Sensor', through: true };
  if (!seen || cameraAlert({ ...a, id: seen.cam, tap: seen.open, keep: seen.keep }) !== true) {
    const old = $('hassAlarm');
    if (old) old.remove();
    devAlert(a);
    const box = $('devAlert');
    if (box) { box.id = 'hassAlarm'; box.style.zIndex = 10; } // a name of its own, so the next pop-up does not take its place
  }
  for (const x of only(list.map((y) => y.kind)).map((kind) => list.find((y) => y.kind === kind))) {
    const s = soundSettings(), key = x.part + ':' + x.key, own = s['hass_' + x.part] || s['hass_' + x.kind];
    alertFlash(s, 'hass', x.part, key, x.name);
    playSound(own || (s.hass && s.hass !== 'off' ? s.hass : '') || SOUND_DEFAULTS['hass_' + x.kind], 'hass:' + key);
  }
}

/* Left open: once when a door has been open as long as the tile says, and once more after as long again. */
const HASS_LEFT = 'cc-hass-left', HASS_RUN = 'cc-hass-runs';
const hassKept = (key) => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { return {}; } };
const hassKeep = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage off: it may tell again after a reload */ } };
let hassLeft = null;
function checkLeftOpen(tiles) {
  const wants = new Map();
  for (const t of tilesOfType('hassroom')) if (Number(t.leftOpen)) for (const id of ((hassNow().rooms || {})[t.area] || {}).ids || []) if (hassDoor(id, hassEntity(null, id)) && hassDomain(id) !== 'lock') wants.set(id, { id: t.id + '-' + id, type: 'hass', entity: id, leftOpen: t.leftOpen });
  for (const t of tiles) if (Number(t.leftOpen)) wants.set(t.entity, t); // the sensor's own tile comes first
  if (!wants.size) return;
  hassLeft = hassLeft || hassKept(HASS_LEFT);
  const now = Date.now(), today = new Date().toDateString();
  for (const [id, t] of wants) {
    const e = hassEntity(null, id), was = hassLeft[id];
    if (!e || e.s === 'unavailable' || e.s === 'unknown' || !e.t) continue; // gone quiet is not closed
    if (!hassOpen(id, e)) { if (was && was.n) { hassLeft[id] = { skip: was.skip }; hassKeep(HASS_LEFT, hassLeft); } continue; }
    const wait = Number(t.leftOpen) * 60000, told = was && was.t === e.t ? was : { t: e.t, n: 0, skip: was && was.skip };
    if (told.skip === today || told.n >= 2 || now - (told.n ? told.at : e.t) < wait) continue;
    hassLeft[id] = { t: e.t, n: told.n + 1, at: now, skip: told.skip };
    hassKeep(HASS_LEFT, hassLeft);
    hassPop('door', hassDomain(id) === 'lock' || e.dc === 'lock' ? 'STILL UNLOCKED' : 'STILL OPEN', e.n, id + ':left:' + now, () => openTileSheet({ ...t, id: 'pop-' + t.id }),
      { sub: 'For ' + hassFor(now - e.t), more: ['Not today', () => { hassLeft[id] = { ...hassLeft[id], skip: today }; hassKeep(HASS_LEFT, hassLeft); }] });
  }
}

/* An appliance on a measuring plug: running above one level, finished once it has stayed below another for a while. */
function hassLevels(t) {
  const on = hassLimit(t.doneOn), off = hassLimit(t.doneOff), top = on === null ? 10 : on;
  return { on: top, off: Math.min(off === null ? 3 : off, top), wait: (Number(t.doneFor) || 2) * 60000 };
}
let hassRunning = null;
function hassRunWords(t) {
  const r = (hassRunning = hassRunning || hassKept(HASS_RUN))[t.entity];
  if (!r) return 'Not running';
  if (r.from) return 'Running ' + hassFor(Date.now() - r.from);
  const at = new Date(r.done), day = at.toDateString() === new Date().toDateString() ? '' : at.toLocaleDateString([], { weekday: 'short' }) + ' ';
  return 'Finished ' + day + at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function checkRuns(tiles) {
  const seen = new Set();
  for (const t of tiles) {
    if (!t.done || seen.has(t.entity)) continue;
    seen.add(t.entity);
    const e = hassEntity(null, t.entity), w = hassWatts(e);
    if (w === null) continue; // no reading: neither running nor finished
    hassRunning = hassRunning || hassKept(HASS_RUN);
    const l = hassLevels(t), now = Date.now(), r = hassRunning[t.entity] || {};
    let next = r;
    if (w > l.on) { if (!r.from) next = { from: now, low: 0 }; else if (r.low) next = { ...r, low: 0 }; }
    else if (r.from && w < l.off) {
      if (!r.low) next = { ...r, low: Math.max(r.from, Math.min(now, e.t || now)) };
      else if (now - r.low >= l.wait) {
        next = { done: r.low };
        // A blip is not a wash: under a minute says nothing.
        if (r.low - r.from >= 60000) happened('hass:done', t.entity);
        if (r.low - r.from >= 60000) hassPop('done', 'FINISHED', t.label || e.n, t.entity + ':' + r.low, () => openTileSheet({ ...t, id: 'pop-' + t.id }), { sub: 'It ran for ' + hassFor(r.low - r.from) });
        else next = null;
      }
    } else if (r.low) next = { ...r, low: 0 }; // between the two levels it is still going
    if (next === r) continue;
    if (next) hassRunning[t.entity] = next; else delete hassRunning[t.entity];
    hassKeep(HASS_RUN, hassRunning);
  }
}

let hassSeen = null;
const hassLimits = {}; // tile id: 'in' | 'above' | 'below'
function checkHass() {
  const x = hassNow();
  if (!x.status) return;
  if (!inWidget && hassUp() && Date.now() - hassAll.at > 600000) hassFetch();
  const tiles = tilesOfType('hass');
  const top = (x.events || []).reduce((m, e) => Math.max(m, e.seq), 0);
  if (hassSeen === null || top < hassSeen) hassSeen = top;
  const alarms = [];
  for (const e of x.events || []) {
    if (e.seq <= hassSeen) continue;
    if (Date.now() - e.at > 120000) continue;
    happened('hass:sensor', 'hass:' + e.id);
    const ent = hassEntity(null, e.id) || { n: e.id, dc: '' }, kind = hassPart(ent.dc), own = tiles.filter((t) => t.entity === e.id);
    // A sensor with a tile of its own follows that tile's switch; otherwise its room's tile may ask for it.
    const mine = own.length ? own.filter((t) => !t.noPop) : tilesOfType('hassroom').filter((t) => (kind === 'door' ? t.popDoors : (kind === 'smoke' || kind === 'leak') && t.pop) && (((x.rooms || {})[t.area] || {}).ids || []).includes(e.id))
      .map((t) => ({ id: t.id + '-' + e.id, type: 'hass', entity: e.id }));
    if (!mine.length) continue;
    const part = mine[0].part || kind;
    const w = HASS_ON[ent.dc], word = w ? w[0].replace('!', '').toUpperCase() : HASS_LOOK[part][2], open = () => openTileSheet({ ...mine[0], id: 'pop-' + mine[0].id });
    const shows = mine.find((t) => t.cam && !(t.camGame && (S.data.foreground || {}).game));
    if (HASS_ALARM[ent.dc]) {
      alarms.push({ dc: ent.dc, kind, part, name: ent.n, key: e.id + ':' + e.seq, open, cam: shows && shows.cam, keep: shows && shows.camKeep ? () => keepPicture('cam', shows.cam, ent.n, camName(shows.cam)) : null });
      continue;
    }
    if (shows) {
      // At most once a minute for a camera, counted from when its last pop-up closed: a tree in the wind is not news.
      if ($('camAlert') || Date.now() - (camAlertAt[shows.cam] || 0) < 60000) continue;
      const keep = shows.camKeep ? () => keepPicture('cam', shows.cam, ent.n, camName(shows.cam)) : null, shown = cameraAlert({ kind: 'hass', word, line: ent.n, sub: new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), color: HASS_LOOK[part][1], id: shows.cam, tap: open, tapLabel: 'Sensor', keep });
      if (shown === true) alertSound('hass', part + ':' + e.id + ':' + e.seq);
      else if (keep && inWidget && slotIsReal()) { camAlertAt[shows.cam] = Date.now(); cameraReady(shows.cam, (live) => { if (live) keep(); }); } // held or muted, but the picture is still wanted
      continue;
    }
    hassPop(part, word, ent.n, e.id + ':' + e.seq, open);
  }
  hassSeen = top;
  hassAlarms(alarms); // last, so nothing from the same moment covers them
  if (hassUp()) { checkLeftOpen(tiles); checkRuns(tiles); }
  // Limits on sensor tiles: once when a reading goes past one, again after it has come back.
  for (const t of tiles) {
    const above = hassLimit(t.above), below = hassLimit(t.below);
    if (hassDomain(t.entity) !== 'sensor' || t.noLimitPop || (above === null && below === null)) continue;
    const e = hassEntity(null, t.entity), v = e ? Number(e.s) : NaN;
    if (!Number.isFinite(v)) continue;
    const now = above !== null && v > above ? 'above' : below !== null && v < below ? 'below' : 'in';
    const was = hassLimits[t.id];
    hassLimits[t.id] = now;
    if (was === undefined || now === was || now === 'in') continue; // the first look sets where it is
    hassPop('threshold', now === 'above' ? 'TOO HIGH' : 'TOO LOW', e.n + ' is ' + hassState(t.entity, e) + ' (limit ' + (now === 'above' ? above : below) + ')', t.id + ':' + now + ':' + Date.now(),
      () => openTileSheet({ ...t, id: 'pop-' + t.id }));
  }
}
setInterval(() => { try { if (S.config && S.online) checkHass(); } catch (e) { console.error(e); } }, 1000);

/* ---------- Connections (editor) ---------- */

function hassCard() {
  const x = hassNow();
  const url = h('input', { type: 'text', value: x.url || '', placeholder: 'http://homeassistant.local:8123', 'aria-label': 'Home Assistant address', autocomplete: 'off' });
  const token = h('input', { type: 'password', placeholder: x.saved ? 'Token saved (paste to change)' : 'Long-lived access token', 'aria-label': 'Home Assistant token', autocomplete: 'off' });
  const connect = h('button', null, x.saved ? 'Connect again' : 'Connect Home Assistant');
  const note = h('p');
  connect.onclick = async () => {
    connect.disabled = true;
    setText(connect, 'Checking...');
    const r = await act('hass', 'connect', { url: url.value, token: token.value });
    connect.disabled = false;
    setText(connect, 'Connect again');
    token.value = '';
    if (r) {
      setText(note, r.status === 'connected' ? 'Connected.' : r.problem || 'Not connected yet.');
      if (r.status === 'connected') { toast('Home Assistant is connected.'); hassAll.at = 0; setTimeout(() => hassFetch(true), 1500); }
    }
  };
  const forget = x.saved && h('button.quiet', { onclick: async () => { await act('hass', 'forget'); setTimeout(() => { if (drawer) drawer(); }, 500); } }, 'Forget');
  return h('div.card', null, h('b', null, 'Home Assistant' + (hassUp() ? ': connected' : '')),
    h('ol', null,
      h('li', null, 'In Home Assistant, open your profile (your name, bottom left), then the Security tab.'),
      h('li', null, 'Under Long-lived access tokens, choose Create token, name it TileDock, and copy it.'),
      h('li', null, 'Type Home Assistant\'s address below (the one you open it at), paste the token and press Connect.')),
    h('div.step', null, url, token, connect, forget || null),
    hassUp() ? h('p', null, (x.count || 0) + ' entities' + (x.version ? ', Home Assistant ' + x.version : '') + (x.rest ? '. Connected over REST: changes show within a few seconds.' : '.'))
      : x.status && x.status !== 'setup' ? h('p', null, x.problem || x.status) : null,
    note,
    h('p', null, 'The panel can switch lights, switches and fans, run scenes and scripts, and set thermostats and covers, control media players and lock a door. It cannot unlock doors, open garage doors or gates, or change alarms.'),
    h('p', null, 'The token stays on this PC, encrypted for your Windows account.'));
}

/* ---------- Add ---------- */

CATALOG_GROUPS.push(['Home Assistant', 'Needs Home Assistant on your network, connected under Connections with a long-lived token. Lights, switches, sensors, rooms and more']);
CATALOG.push(
  ['Home Assistant', 'Light or switch', 'light', { type: 'hass', want: 'light,switch,input_boolean,fan', w: 4, h: 3 }],
  ['Home Assistant', 'Sensor with graph', 'gauge', { type: 'hass', want: 'sensor', w: 4, h: 3 }],
  ['Home Assistant', 'Door, motion or leak sensor', 'home', { type: 'hass', want: 'binary_sensor', w: 3, h: 2 }],
  ['Home Assistant', 'Scene or script', 'palette', { type: 'hass', want: 'scene,script,button', w: 3, h: 2 }],
  ['Home Assistant', 'Thermostat', 'gauge', { type: 'hass', want: 'climate', w: 4, h: 4 }],
  ['Home Assistant', 'Blind or cover', 'layers', { type: 'hass', want: 'cover', w: 4, h: 3 }],
  ['Home Assistant', 'Media player', 'music', { type: 'hass', want: 'media_player', w: 4, h: 3 }],
  ['Home Assistant', 'Door lock', 'lock', { type: 'hass', want: 'lock', w: 3, h: 2 }],
  ['Home Assistant', 'Any entity', 'home', { type: 'hass', w: 3, h: 2 }],
  ['Home Assistant', 'Room', 'home', { type: 'hassroom', w: 8, h: 4, dim: true, pop: true, house: true }],
  ['Home Assistant', 'House check', 'check', { type: 'hasshouse', w: 6, h: 4 }]);
// Tiles for things only some homes have join the list once Home Assistant says it has one.
function hassOffers() {
  for (const [domain, entry] of [['todo', ['Home Assistant', 'To-do or shopping list', 'list', { type: 'hasstodo', w: 4, h: 4 }]], ['vacuum', ['Home Assistant', 'Robot vacuum', 'restart', { type: 'hass', want: 'vacuum', w: 3, h: 3 }]]]) {
    if (hassAll.entities.some((e) => hassDomain(e.id) === domain) && !CATALOG.some((c) => c[1] === entry[1] && c[0] === entry[0])) CATALOG.push(entry);
  }
}
// A layout pack carries how a tile looks, never which entities or rooms (they are the person's own).
Object.assign(TILE_SHARE, { hass: ['want', 'hours', 'noGraph', 'noPop', 'noLimitPop', 'camGame', 'camKeep', 'leftOpen', 'done', 'doneOn', 'doneOff', 'doneFor'], hassroom: ['noReadings', 'noScenes', 'dim', 'pop', 'popDoors', 'leftOpen', 'house'],
  hasshouse: ['noPlugs'], hasstodo: [] });

/* ---------- Top bar part (bar.js): one entity's state ---------- */

barPart('hass', { label: 'Home Assistant entity', group: 'Home Assistant', icon: 'home', cells: 3,
  fields: [['entity', 'Entity', 'hassEntity'], ['showName', 'Show its name', 'check']],
  render(node, part) {
    const mark = icon('home'), text = h('span.bpText');
    node.append(mark, text);
    return (d) => {
      const e = part.entity && hassEntity(d, part.entity);
      node.hidden = !e;
      if (!e) return;
      setIcon(mark, hassIcon(part.entity, e));
      node.classList.toggle('hassOn', e.s === 'on');
      setText(text, (part.showName || hassRuns(part.entity) ? e.n + (hassRuns(part.entity) ? '' : ' ') : '') + hassState(part.entity, e));
    };
  },
  // Switches toggle on a tap; anything else opens its tile.
  tap: (part) => { if (!part.entity) return; if (hassToggles(part.entity)) hassCall(part.entity, 'toggle'); else if (hassRuns(part.entity)) hassRun(part.entity); else openTileSheet({ id: 'bar-' + part.id, type: 'hass', entity: part.entity }); } });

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
  if (!x.status || x.status === 'setup') return 'Connect Home Assistant under Connections in the editor';
  if (x.status === 'connecting') return 'Connecting to Home Assistant...';
  return x.problem || 'Home Assistant is not connected';
}

// Sends a service call. Only what the companion allows (no locks or alarms) goes through.
const hassCall = (entity, service, data) => act('hass', 'call', { entity, domain: hassDomain(entity), service, data: data || {} });

/* ---------- The whole list, for pickers in the editor ---------- */

const hassAll = { at: 0, entities: [], areas: [], busy: false };
async function hassFetch(force) {
  if (hassAll.busy || (!force && Date.now() - hassAll.at < 600000) || !hassUp()) return;
  hassAll.busy = true;
  try {
    const { result } = await api('do', { service: 'hass', action: 'entities', args: {} });
    Object.assign(hassAll, { at: Date.now(), entities: result.entities || [], areas: result.areas || [] });
    if (typeof drawer === 'function' && drawer && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('#drawer input'))) drawer();
  } catch (e) { hassAll.at = Date.now() - 540000; } // try again in a minute
  hassAll.busy = false;
}
const hassName = (id) => { const e = hassEntity(null, id) || hassAll.entities.find((x) => x.id === id); return e ? e.n : id; };

const HASS_DOMAINS = { light: 'Lights', switch: 'Switches', input_boolean: 'Helpers', fan: 'Fans', script: 'Scripts', scene: 'Scenes', button: 'Buttons',
  input_button: 'Buttons', sensor: 'Sensors', binary_sensor: 'Binary sensors', climate: 'Climate', cover: 'Covers' };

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

/* ---------- How each entity reads ---------- */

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
  if (d === 'cover') return 'layers';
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

// Colours and whites for a light, in a small card.
function hassColourSheet(id) {
  const e = hassEntity(null, id);
  const pop = popup(hassName(id));
  pop.body.classList.add('hassColours');
  const hues = [['#ff3b30', [255, 59, 48]], ['#ff9500', [255, 149, 0]], ['#ffcc00', [255, 204, 0]], ['#34c759', [52, 199, 89]], ['#00c7be', [0, 199, 190]],
    ['#0a84ff', [10, 132, 255]], ['#5e5ce6', [94, 92, 230]], ['#bf5af2', [191, 90, 242]], ['#ff375f', [255, 55, 95]]];
  const whites = [['Warm', 2700, '#ffc27a'], ['Soft', 3500, '#ffdcae'], ['Neutral', 4500, '#fff1df'], ['Cool', 6000, '#e9f1ff']];
  if (hassColours(e)) pop.body.append(h('div.hassSwatches', null, hues.map(([css, rgb]) => h('button.hassSwatch', { style: { background: css }, 'aria-label': 'Colour ' + css,
    onclick: () => hassCall(id, 'turn_on', { rgb_color: rgb }) }))));
  if (hassWhites(e) || hassColours(e)) pop.body.append(h('div.hassSwatches', null, whites.map(([name, k, css]) => h('button.hassSwatch.white', { style: { background: css },
    onclick: () => hassCall(id, 'turn_on', { color_temp_kelvin: clamp(k, (e.a && e.a.min_color_temp_kelvin) || 2000, (e.a && e.a.max_color_temp_kelvin) || 6500) }) }, name))));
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
function sparkline(points, svg) {
  if (points.length < 2) { svg.innerHTML = ''; return; }
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const px = (x) => ((x - x0) / (x1 - x0 || 1)) * 100, py = (y) => 38 - ((y - y0) / (y1 - y0 || 1)) * 34;
  const line = points.map((p) => px(p[0]).toFixed(1) + ',' + py(p[1]).toFixed(1)).join(' ');
  svg.innerHTML = '<polyline class="area" points="0,40 ' + line + ' 100,40"/><polyline class="line" points="' + line + '"/>';
}

/* ---------- The entity tile ---------- */

const HASS_POPS = [
  ['noPop', 'Pop-up when it opens or detects something', 'checkOff', null, (t) => hassDomain(t.entity) === 'binary_sensor'],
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
      node.append(button, extra);
      update = (d, e) => {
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
      const target = h('b.hassTarget'), mode = h('button.pill.quiet.hassMode');
      let want = null, timer = 0;
      const step = (dir) => () => {
        const e = hassEntity(null, id); if (!e || e.a.temperature == null) return;
        const st = e.a.target_temp_step || 0.5;
        want = +clamp(Math.round(((want !== null ? want : e.a.temperature) + dir * st) / st) * st, e.a.min_temp || 5, e.a.max_temp || 35).toFixed(2);
        setText(target, want + '°');
        clearTimeout(timer);
        timer = setTimeout(() => { hassCall(id, 'set_temperature', { temperature: want }); setTimeout(() => { want = null; }, 4000); }, 900);
      };
      mode.onclick = () => openSheet('Mode', async () => {
        const e = hassEntity(null, id);
        return ((e && e.a.hvac_modes) || []).map((m) => ({ title: m.replace(/_/g, ' '), icon: m === 'off' ? 'power' : 'gauge', active: e.s === m, tap: () => hassCall(id, 'set_hvac_mode', { hvac_mode: m }) }));
      });
      extra = h('div.hassClimate', null, press('remove', 'Lower', step(-1)), h('div.hassTargetBox', null, h('small', null, 'Target'), target), press('add', 'Raise', step(1)), mode);
      node.append(h('div.top', null, mark, name), h('div.hassBig', null, state), extra);
      update = (d, e) => {
        const a = (e && e.a) || {};
        setText(state, a.current_temperature != null ? a.current_temperature + '°' : hassState(id, e));
        if (want === null) setText(target, a.temperature != null ? a.temperature + '°' : '-');
        setText(mode, e ? (e.s || '').replace(/_/g, ' ') + (a.hvac_action ? ' · ' + a.hvac_action : '') : '');
      };
    } else if (domain === 'cover') {
      const canPos = (e) => !!e && ((e.a.supported_features || 0) & 4) === 4;
      const slider = spot.w >= 3 && spot.h >= 3 && fader({ label: 'Open', icon: 'layers', across: true, slow: 600,
        get: (d) => { const e = hassEntity(d, id); return canPos(e) ? { value: e.a.current_position || 0, muted: false } : null; },
        set: (v) => hassCall(id, 'set_cover_position', { position: v }), tap: () => hassCall(id, 'toggle') });
      extra = h('div.hassCover', null, press('back', 'Open', () => hassCall(id, 'open_cover')), press('stop', 'Stop', () => hassCall(id, 'stop_cover')), press('back', 'Close', () => hassCall(id, 'close_cover')));
      node.append(...[h('div.top', null, mark, name, state), slider && slider.node, extra].filter(Boolean));
      update = (d, e) => { if (slider) { slider.update(d); slider.node.hidden = !canPos(e); } };
    } else {
      // A reading: big, with its graph; binary sensors show their word in colour.
      const graph = domain === 'sensor' && !t.noGraph && spot.h >= 2 && spot.w >= 3 && h('div.hassGraph');
      const svg = graph && document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      if (svg) { svg.setAttribute('viewBox', '0 0 100 40'); svg.setAttribute('preserveAspectRatio', 'none'); graph.append(svg); }
      node.append(...[h('div.top', null, mark, name), h('div.hassBig', null, state), graph].filter(Boolean));
      let points = [], last = null, loadedAt = 0;
      const hours = Number(t.hours || 6);
      const load = () => { loadedAt = Date.now(); hassHistory(id, hours).then((p) => { points = p.slice(); if (svg && svg.isConnected) sparkline(points, svg); }); };
      update = (d, e) => {
        node.classList.toggle('alarm', domain === 'binary_sensor' && !!e && e.s === 'on' && /smoke|gas|carbon|moisture|problem/.test(e.dc || ''));
        node.classList.toggle('active', domain === 'binary_sensor' && !!e && e.s === 'on');
        if (!svg || !e || !hassUp(d)) return;
        if (Date.now() - loadedAt > 300000) load();
        const v = Number(e.s);
        // Live readings join the history between loads, so the line keeps moving.
        if (Number.isFinite(v) && v !== last) {
          last = v;
          if (points.length) { points.push([Date.now(), v]); const from = Date.now() - hours * 3600000; while (points.length > 2 && points[0][0] < from) points.shift(); sparkline(points, svg); }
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
      if (!hassRuns(id)) setText(state, hassState(id, e));
      update(d, e);
    };
  }
};

/* ---------- A room: its area's lights, switches, readings and scenes together ---------- */

TYPES.hassroom = {
  fields: [['area', 'Room', 'hassArea'], ['label', 'Title', 'text'], ['noReadings', 'Leave out the readings', 'check'], ['noScenes', 'Leave out the scenes and scripts', 'check']],
  build(t, node, spot) {
    const title = h('b'), readings = h('span.sub.hassRoomReadings'), chips = h('div.hassChips'), problem = h('p.problem');
    node.classList.add('hassTile', 'hassRoom');
    node.append(h('div.top', null, icon('home'), title, readings), problem, chips);
    let key = '';
    return (d) => {
      const x = hassNow(d), room = (x.rooms || {})[t.area];
      setText(title, t.label || (room ? room.name : 'Room'));
      const why = !hassUp(d) ? hassStatus(d) : !t.area ? 'Choose a room in this tile\'s settings.' : !room ? 'Home Assistant has no such room (or this account cannot read rooms).' : !room.ids.length ? 'Nothing to show in this room.' : '';
      problem.hidden = !why;
      setText(problem, why);
      node.classList.toggle('missing', !!why && !room);
      if (!room) { chips.replaceChildren(); return; }
      const ents = room.ids.map((id) => [id, hassEntity(d, id)]).filter(([, e]) => e);
      // The room's temperature and humidity up top.
      setText(readings, t.noReadings ? '' : ents.filter(([id, e]) => hassDomain(id) === 'sensor' && /temperature|humidity/.test(e.dc)).slice(0, 3).map(([id, e]) => hassState(id, e)).join(' · '));
      const shown = ents.filter(([id, e]) => hassToggles(id) || (!t.noScenes && hassRuns(id)) || hassDomain(id) === 'climate' || hassDomain(id) === 'cover' ||
        (hassDomain(id) === 'binary_sensor' && /door|window|opening|motion|occupancy|smoke|gas|carbon|moisture/.test(e.dc || '')));
      const next = JSON.stringify(shown.map(([id, e]) => [id, e.s, e.n, e.a && e.a.brightness]));
      if (next === key) return;
      key = next;
      chips.replaceChildren(...shown.slice(0, Math.max(4, spot.w * Math.max(1, spot.h - 1))).map(([id, e]) => {
        const on = e.s === 'on' || e.s === 'open' || e.s === 'heat' || e.s === 'cool';
        const tap = hassToggles(id) ? () => hassCall(id, 'toggle') : hassRuns(id) ? () => hassRun(id) : () => openTileSheet({ id: 'room-' + id, type: 'hass', entity: id });
        return h('button.hassChip' + (on ? '.on' : '') + (hassDomain(id) === 'binary_sensor' && e.s === 'on' ? '.alert' : ''), { onclick: tap },
          icon(hassIcon(id, e)), h('span', null, h('b', null, e.n.replace(new RegExp('^' + (room.name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'i'), '')), h('small', null, hassState(id, e))));
      }));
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
SOUND_PARTS.hass = [['door', 'Doors and windows'], ['motion', 'Motion'], ['smoke', 'Smoke and gas'], ['leak', 'Leaks'], ['threshold', 'Readings past a limit'], ['other', 'Other sensors']];
// The sound a row starts on when it is switched on (SoundSynth.cs names).
Object.assign(SOUND_SUGGEST, { hass_door: 'homechime', hass_motion: 'blip', hass_smoke: 'pulse', hass_leak: 'headsup', hass_threshold: 'headsup', hass_other: 'homechime' });
const HASS_LOOK = { door: ['🚪', '#0a84ff', 'OPEN'], motion: ['🏃', '#7c66dc', 'MOTION'], smoke: ['🔥', '#e5484d', 'SMOKE'], leak: ['💧', '#00a2c7', 'LEAK'], threshold: ['📈', '#f5a524', 'LIMIT'], other: ['🏠', '#30a46c', 'ALERT'] };

function hassPop(part, word, line, key, tap) {
  const [mark, color] = HASS_LOOK[part] || HASS_LOOK.other;
  if (typeof devAlert === 'function') devAlert({ kind: 'hass', mark, word, line, color, tap });
  alertSound('hass', part + ':' + key);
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
  for (const e of x.events || []) {
    if (e.seq <= hassSeen) continue;
    const mine = tiles.filter((t) => t.entity === e.id && !t.noPop);
    if (!mine.length || Date.now() - e.at > 120000) continue;
    const ent = hassEntity(null, e.id) || { n: e.id, dc: '' };
    const part = mine[0].part || hassPart(ent.dc);
    const w = HASS_ON[ent.dc];
    hassPop(part, w ? w[0].replace('!', '').toUpperCase() : HASS_LOOK[part][2], ent.n, e.id + ':' + e.seq, () => openTileSheet({ ...mine[0], id: 'pop-' + mine[0].id }));
  }
  hassSeen = top;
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
      h('li', null, 'Under Long-lived access tokens, choose Create token, name it Control Center, and copy it.'),
      h('li', null, 'Type Home Assistant\'s address below (the one you open it at), paste the token and press Connect.')),
    h('div.step', null, url, token, connect, forget || null),
    hassUp() ? h('p', null, (x.count || 0) + ' entities' + (x.version ? ', Home Assistant ' + x.version : '') + (x.rest ? '. Connected over REST: changes show within a few seconds.' : '.'))
      : x.status && x.status !== 'setup' ? h('p', null, x.problem || x.status) : null,
    note,
    h('p', null, 'The panel can switch lights, switches and fans, run scenes and scripts, and set thermostats and covers. It cannot unlock doors, open garage doors or gates, or change alarms.'),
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
  ['Home Assistant', 'Any entity', 'home', { type: 'hass', w: 3, h: 2 }],
  ['Home Assistant', 'Room', 'home', { type: 'hassroom', w: 8, h: 4 }]);
// A layout pack carries how a tile looks, never which entities or rooms (they are the person's own).
Object.assign(TILE_SHARE, { hass: ['want', 'hours', 'noGraph', 'noPop', 'noLimitPop'], hassroom: ['noReadings', 'noScenes'] });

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

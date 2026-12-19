// UK transport: London (TfL), National Rail departures, buses outside London (Bus Open Data Service) and driving time.
// The companion reads them (services "transport" and "traffic": companion\Transport*.cs). Keys and trip addresses stay
// on the PC, encrypted: the panel only ever gets trip names and times, and opens routes by trip id.
// Packs carry only display settings (TYPES[x].share): never stops, stations, your trains or trips.

const trData = (d) => (d || S.data).transport || null;
const tfData = (d) => (d || S.data).traffic || null;
const trClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const trAgo = (ms) => { const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? 'just now' : Math.round(s / 60) + ' min ago'; };

// Glyphs (Segoe Fluent Icons) for transport.
Object.assign(ICONS, { train: 0xE7C0, bus: 0xE806, car: 0xE804, route: 0xE8F0, qr: 0xED14 });

// TfL lines: name, colour (for the line marks) and kind.
const TFL_LINES = {
  bakerloo: ['Bakerloo', '#b26300', 'tube'], central: ['Central', '#dc241f', 'tube'], circle: ['Circle', '#ffc80a', 'tube'], district: ['District', '#007d32', 'tube'],
  'hammersmith-city': ['Hammersmith & City', '#f589a6', 'tube'], jubilee: ['Jubilee', '#838d93', 'tube'], metropolitan: ['Metropolitan', '#9b0058', 'tube'],
  northern: ['Northern', '#000000', 'tube'], piccadilly: ['Piccadilly', '#0019a8', 'tube'], victoria: ['Victoria', '#039be5', 'tube'], 'waterloo-city': ['Waterloo & City', '#76d0bd', 'tube'],
  elizabeth: ['Elizabeth line', '#6950a1', 'elizabeth-line'], dlr: ['DLR', '#00afad', 'dlr'],
  liberty: ['Liberty', '#5d6061', 'overground'], lioness: ['Lioness', '#faa61a', 'overground'], mildmay: ['Mildmay', '#0077ad', 'overground'],
  suffragette: ['Suffragette', '#5bb972', 'overground'], weaver: ['Weaver', '#823a62', 'overground'], windrush: ['Windrush', '#ed1b00', 'overground']
};
const trLineColour = (id, mode) => (TFL_LINES[id] ? TFL_LINES[id][1] : mode === 'bus' ? '#dc241f' : '#888');
// TfL severity codes are not in order of how bad they are, so each gets a rank (0 worst ... 4 fine):
// 0 special service, 1 closed, 2 suspended, 3 part suspended, 4 planned closure, 5 part closure, 6 severe delays, 7 reduced
// service, 8 bus service, 9 minor delays, 10 good service, 11 part closed, 12 exit only, 13 no step-free access, 14 change of
// frequency, 15 diverted, 16 not running, 17 issues reported, 18 no issues, 19 information, 20 service closed (for the night).
const TR_SEV_RANK = { 1: 0, 2: 0, 16: 0, 3: 1, 4: 1, 5: 1, 11: 1, 6: 1, 0: 2, 7: 2, 8: 2, 9: 2, 12: 2, 14: 2, 15: 2, 17: 2, 13: 3, 19: 3, 10: 4, 18: 4, 20: 4 };
const trSevRank = (sev) => (TR_SEV_RANK[sev] === undefined ? 2 : TR_SEV_RANK[sev]);
const trSevClass = (sev) => (sev === 20 ? 'quiet' : trSevRank(sev) >= 3 ? 'good' : trSevRank(sev) === 2 ? 'warn' : 'bad');
// For alerts: closed for the night counts as fine, so closing and opening times raise nothing.
const trSevFine = (sev) => trSevRank(sev) >= 3;
const trLineMark = (id, mode, text) => h('span.trMark', { style: { '--trline': trLineColour(id, mode) } }, text || '');

/* ---------- Pickers in tile and bar part settings (editor field kinds) ---------- */

window.FIELD_KINDS = window.FIELD_KINDS || {};

// A search box with a list to tap. pick(row) saves; name(row) and sub(row) show each result.
function trPicker(label, current, hint, search, name, sub, pick, clear) {
  const box = h('input', { type: 'search', placeholder: hint, autocomplete: 'off', 'aria-label': label });
  const list = h('div.trResults');
  const run = async () => {
    const q = box.value.trim();
    if (q.length < 2) { list.replaceChildren(); return; }
    list.replaceChildren(h('span.sub', null, 'Searching...'));
    const rows = await search(q);
    if (rows === undefined) { list.replaceChildren(); return; }
    list.replaceChildren(...(rows.length ? rows.map((r) => h('button.trResult', { onclick: (e) => { e.preventDefault(); pick(r); if (drawer) drawer(); } },
      h('b', null, name(r)), h('span.sub', null, sub(r)))) : [h('span.sub', null, 'Nothing found. Try fewer words.')]));
  };
  let timer = 0;
  box.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 450); };
  box.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); run(); } };
  return h('div.field.wide.trPick', null, h('span', null, label),
    h('div.trNow', null, current ? h('b', null, current) : h('span.sub', null, 'None chosen'),
      current && clear ? h('button.quiet', { onclick: (e) => { e.preventDefault(); clear(); if (drawer) drawer(); } }, 'Remove') : null),
    box, list);
}

// A TfL station or bus stop (London). Saves stop (the id) and stopName.
FIELD_KINDS.tflStop = (target, key, label, value, apply) => trPicker(label, value ? target.stopName || value : '', 'Type a station or stop, like Liverpool Street',
  (q) => act('transport', 'tflSearch', { q }),
  (r) => r.name + (r.indicator ? ' (stop ' + r.indicator + ')' : ''),
  (r) => (r.modes || []).map((m) => ({ tube: 'Tube', 'elizabeth-line': 'Elizabeth line', overground: 'Overground', dlr: 'DLR', bus: 'Bus' }[m])).filter(Boolean).join(', ') + (r.towards ? ' · towards ' + r.towards : ''),
  (r) => { target.stopName = r.name + (r.indicator ? ' (' + r.indicator + ')' : ''); apply(r.id); },
  () => { delete target.stopName; apply(null); });

// A National Rail station. key is "crs" or "to"; the name goes in stationName or toName.
FIELD_KINDS.railStation = (target, key, label, value, apply) => {
  const nameKey = key === 'to' ? 'toName' : 'stationName';
  return trPicker(label, value ? (target[nameKey] || '') + ' (' + value + ')' : '', key === 'to' ? 'Only trains calling at... (optional)' : 'Type a station, like Chelmsford',
    (q) => act('transport', 'railSearch', { q }), (r) => r.name, (r) => r.crs,
    (r) => { target[nameKey] = r.name; apply(r.crs); },
    () => { delete target[nameKey]; apply(null); });
};

// A bus stop outside London (NaPTAN), in the area chosen beside it.
const TR_AREAS = [['150,158,159', 'Essex, Southend and Thurrock'], ['150', 'Essex'], ['158', 'Southend-on-Sea'], ['159', 'Thurrock'], ['050', 'Cambridgeshire'], ['060', 'Hertfordshire'],
  ['390', 'Suffolk'], ['290', 'Norfolk'], ['240', 'Kent'], ['400', 'Surrey'], ['140', 'East Sussex'], ['440', 'West Sussex'], ['490', 'Greater London']];
FIELD_KINDS.busStop = (target, key, label, value, apply) => {
  const area = h('select', { 'aria-label': 'Area', onchange: (e) => { target.area = e.target.value; } },
    TR_AREAS.map(([id, name]) => h('option', { value: id, selected: (target.area || '150,158,159') === id }, name)));
  const pick = trPicker(label, value ? target.stopName || value : '', 'Type a stop, street or town, like Chelmsford bus station',
    (q) => act('transport', 'busSearch', { q, area: target.area || '150,158,159' }),
    (r) => r.name + (r.indicator ? ' (' + r.indicator + ')' : ''),
    (r) => [r.locality, r.bearing ? 'heading ' + r.bearing : '', r.atco].filter(Boolean).join(' · '),
    (r) => { target.stopName = r.name + (r.indicator ? ' (' + r.indicator + ')' : '') + (r.locality ? ', ' + r.locality : ''); apply(r.atco); },
    () => { delete target.stopName; apply(null); });
  pick.insertBefore(h('label.trArea', null, h('span.sub', null, 'Area'), area), pick.children[2]);
  return pick;
};

// A pinned trip (or all of them), by id: the list comes from the companion without addresses.
FIELD_KINDS.trip = (target, key, label, value, apply) => {
  const trips = (tfData() && tfData().trips) || [];
  return h('label.field.select', null, h('span', null, label), h('select', { onchange: (e) => { apply(e.target.value || null); if (drawer) drawer(); } },
    h('option', { value: '' }, trips.length ? 'All pinned trips' : 'No trips yet: add one below'),
    trips.map((t) => h('option', { value: t.id, selected: t.id === value }, t.name))));
};

// What a missing setup says on a tile, with the way to it. conn: a connection id (its guided page), or the tile
// itself (its own settings).
function trSetup(node, title, text, conn) {
  return h('div.trEmpty', null, h('b', null, title), text ? h('span.sub', null, text) : null,
    // The guided set-up (connections.js): the editor's page, or a sheet on the panel.
    conn && conn.type ? (typeof tileSetupButton === 'function' ? tileSetupButton(conn) : null)
      : conn && typeof connSetupButton === 'function' ? connSetupButton(conn) : null);
}

// Draws only when what is shown changed (once a minute for countdowns).
function trDraw(body, value, make) {
  const next = JSON.stringify([value, Math.floor(Date.now() / 30000)]);
  if (body.trKey === next) return false;
  body.trKey = next;
  const at = body.scrollTop;
  body.replaceChildren(...make().filter(Boolean));
  body.scrollTop = at;
  return true; // drawn again
}

const trMins = (ms) => { const m = Math.round((ms - Date.now()) / 60000); return m <= 0 ? 'Due' : m + ' min'; };

/* ---------- London: line status ---------- */

const trLineList = () => Object.entries(TFL_LINES).map(([id, [name]]) => [id, name]);
const trPinned = (t) => (t.lines && t.lines.length ? t.lines : Object.keys(TFL_LINES));
const trLines = (d, t) => { const x = trData(d); return x && x.tfl ? x.tfl.lines.filter((l) => trPinned(t).includes(l.id)) : []; };

// A sheet whose first rows are facts, not actions: they show as heading lines (openSheet's headings), and the
// list gets classes so pass-c.css can style them (bigger, coloured, wrapping) without touching other sheets.
async function trInfoSheet(title, rows, ...classes) {
  await openSheet(title, async () => rows.filter(Boolean));
  const list = [...$('sheet').querySelectorAll('.rows')].pop();
  if (list) list.classList.add('trSheet', ...classes);
}

const TR_TFL_STATUS = 'https://tfl.gov.uk/tube-dlr-overground/status/';

// The status in its colour, with TfL's reason under it when there is one, then the way to TfL's own page.
// itOpen (it.js) hands the address to the browser on the PC.
function trLineSheet(l) {
  const also = (l.also || []).length ? 'Also: ' + l.also.join(', ') : '';
  trInfoSheet(l.name, [
    { heading: l.status, note: [l.reason, also].filter(Boolean).join(' ') },
    { title: 'TfL status page', sub: 'Every line, in the browser on your PC', icon: 'open', tap: () => itOpen(TR_TFL_STATUS) }
  ], 'trSev', trSevClass(l.sev));
}

TYPES.tflStatus = {
  fields: [['label', 'Title', 'text'], ['lines', 'Lines to show', 'checks', trLineList], ['fold', 'Fold lines with good service into one row', 'check'],
    ['noPopups', 'Pop-up when a line\'s status changes', 'checkOff']],
  share: ['label', 'lines', 'fold', 'noPopups'],
  compact: { label: 'Line status', icon: 'train', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const l = trLines(d, t); if (!l.length) return ''; const bad = l.filter((x) => !trSevFine(x.sev)); return bad.length ? (bad.length === 1 ? bad[0].name + ': ' + bad[0].status : bad.length + ' lines disrupted') : 'Good service'; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.trBody.trLines');
    // A narrow tile has no room for name and status side by side: each line stacks them, lines with good service
    // fold into one row so the disrupted ones come first, and the header drops the TfL time to keep its title.
    const narrow = spot.w <= 3, fold = t.fold || narrow;
    node.classList.add('trTile');
    node.classList.toggle('narrow', narrow);
    node.append(h('div.top', null, icon('train'), h('b', null, t.label || (narrow ? 'Lines' : 'Line status')), sub), body);
    return (d) => {
      const x = trData(d), lines = trLines(d, t);
      setText(sub, x && x.tfl && x.tfl.at ? 'TfL · ' + trClock(x.tfl.at) : '');
      trDraw(body, [lines, x && x.tfl && x.tfl.problem, fold], () => {
        if (!x || !x.tfl || (!lines.length && !x.tfl.problem)) return [h('div.trEmpty', null, h('span.sub', null, 'Asking TfL...'))];
        if (!lines.length) return [trSetup(node, 'TfL did not answer', x.tfl.problem)];
        const rows = lines.slice().sort((a, b) => trSevRank(a.sev) - trSevRank(b.sev));
        const bad = rows.filter((l) => !trSevFine(l.sev)), good = rows.filter((l) => trSevFine(l.sev));
        const row = (l) => h('button.trLine.' + trSevClass(l.sev), { onclick: () => trLineSheet(l) }, trLineMark(l.id, l.mode), h('b', null, l.name), h('span.trStatus', null, l.status));
        return [
          ...bad.map(row),
          ...(fold && good.length ? [h('div.trLine.good.trFold', null, h('span.trMark.trAll'), h('b', null, bad.length ? (narrow ? 'Other lines' : 'Every other line') : 'All lines'), h('span.trStatus', null, 'Good service'))] : good.map(row)),
          x.tfl.problem ? h('span.sub.trNote', null, x.tfl.problem) : null
        ];
      });
    };
  }
};

/* ---------- London: live arrivals at a pinned station or stop ---------- */

function trArrivalSheet(a) {
  openSheet(a.line + ' to ' + a.dest, async () => [
    { title: trMins(a.at) + ' · ' + trClock(a.at), sub: a.platform || '', icon: 'clock', stay: true },
    a.where ? { title: a.where, sub: 'Where it is now', icon: 'pin', stay: true } : null,
    a.towards && a.towards !== a.dest ? { title: 'Towards ' + a.towards, icon: 'route', stay: true } : null
  ].filter(Boolean));
}

const trFilter = (text) => String(text || '').toLowerCase().split(/[,;]/).map((s) => s.trim()).filter(Boolean);

TYPES.tflArrivals = {
  fields: [['label', 'Title', 'text'], ['stop', 'Station or stop', 'tflStop'],
    ['lineFilter', 'Only these lines or routes (like "Central, 25"; empty for all)', 'text'], ['platform', 'Only platforms or directions containing (like "Eastbound")', 'text']],
  share: ['label'],
  compact: { label: 'Departures', icon: 'train', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const a = trArrivals(d, t)[0]; return a ? a.line + ' ' + trMins(a.at) : ''; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.trBody.trBoard');
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    node.append(h('div.top', null, icon('train'), h('b', null, t.label || t.stopName || 'Departures'), sub), body);
    return (d) => {
      const x = trData(d), s = x && t.stop ? (x.stops || {})[t.stop] : null, list = trArrivals(d, t);
      setText(sub, s && s.at ? 'Live · ' + trClock(s.at) : '');
      trDraw(body, [t.stop, list.map((a) => [a.line, a.dest, a.platform, Math.round((a.at - Date.now()) / 60000)]), s && s.problem], () => {
        if (!t.stop) return [trSetup(node, 'Pick a station or stop', '', t)];
        if (!s) return [h('div.trEmpty', null, h('span.sub', null, 'Asking TfL...'))];
        if (!list.length) return [h('div.trEmpty', null, h('b', null, s.problem ? 'TfL did not answer' : 'Nothing due'), h('span.sub', null, s.problem || 'No arrivals in the next half hour.'))];
        return [...list.slice(0, 12).map((a) => h('button.trRow', { onclick: () => trArrivalSheet(a) },
          trLineMark(a.lineId, a.mode, a.mode === 'bus' ? a.line : ''), h('div.trWhat', null, h('b', null, a.dest), h('span.sub', null, [a.mode === 'bus' ? '' : a.line, a.platform].filter(Boolean).join(' · '))),
          h('b.trWhen', null, trMins(a.at)))),
          s.problem ? h('span.sub.trNote', null, 'Showing the last list: ' + s.problem) : null];
      });
    };
  }
};

function trArrivals(d, t) {
  const x = trData(d), s = x && t.stop ? (x.stops || {})[t.stop] : null;
  if (!s) return [];
  const lines = trFilter(t.lineFilter), plat = String(t.platform || '').trim().toLowerCase(), now = Date.now();
  return (s.arrivals || []).filter((a) => a.at > now - 30000 && (!lines.length || lines.includes(String(a.line).toLowerCase()) || lines.includes(a.lineId))
    && (!plat || String(a.platform).toLowerCase().includes(plat) || String(a.dir).toLowerCase().includes(plat)));
}

/* ---------- National Rail: departures for a pinned station ---------- */

const trBoardKey = (t) => (t.crs || '') + '|' + (t.to || '');
const trBoard = (d, t) => { const x = trData(d); return x && x.rail && t.crs ? (x.rail.boards || {})[trBoardKey(t)] : null; };
const trWatched = (t) => String(t.myTrains || '').match(/\b([01]?\d|2[0-3])[:.]?([0-5]\d)\b/g) || [];
const trHHmm = (s) => { const m = String(s).match(/([01]?\d|2[0-3])[:.]?([0-5]\d)/); return m ? m[1].padStart(2, '0') + ':' + m[2] : ''; };
const trIsMine = (t, tr) => trWatched(t).map(trHHmm).includes(tr.std);
// "On time", "10:07 (+7)", "Cancelled", "Delayed".
const trExpected = (tr) => (tr.cancelled ? 'Cancelled' : /^\d\d:\d\d/.test(tr.etd) ? tr.etd.replace('*', '') + (tr.delay ? ' (+' + tr.delay + ')' : '') : tr.etd || '');
const trTrainClass = (tr) => (tr.cancelled ? 'bad' : tr.delay >= 5 || (tr.delayed && !tr.delay) ? 'warn' : tr.delay > 0 ? 'late' : 'good');

function trTrainSheet(tr, board) {
  openSheet(tr.std + ' to ' + tr.dest, async () => [
    { title: trExpected(tr), sub: [tr.platform ? 'Platform ' + tr.platform : board && board.platforms === false ? 'Platforms are not shown at this station' : 'Platform not yet known', tr.operator, tr.length ? tr.length + ' coaches' : ''].filter(Boolean).join(' · '),
      icon: tr.cancelled ? 'warning' : 'clock', stay: true },
    tr.reason ? { title: tr.reason, icon: 'warning', stay: true } : null,
    (tr.calls || []).length ? { heading: 'Calling at' } : null,
    ...(tr.calls || []).map((c) => ({ title: c.name, sub: c.cancelled ? 'Cancelled' : c.st + (c.et && c.et !== 'On time' ? ' · ' + c.et : ''), icon: 'pin', stay: true }))
  ].filter(Boolean));
}

TYPES.railBoard = {
  fields: [['label', 'Title', 'text'], ['crs', 'Station', 'railStation'], ['to', 'Only trains calling at (optional)', 'railStation'],
    ['myTrains', 'Your trains: their times from this station (like 07:42, 17:15)', 'text'],
    ['delayMins', 'Count your train as late from', 'select', () => [['', '5 minutes (usual)'], ['3', '3 minutes'], ['10', '10 minutes'], ['15', '15 minutes']]],
    ['noPopups', 'Pop-up when your train is late or cancelled', 'checkOff']],
  share: ['label', 'delayMins', 'noPopups'],
  compact: { label: 'Trains', icon: 'train', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const b = trBoard(d, t), tr = b && (b.trains || [])[0]; return tr ? tr.std + ' ' + tr.dest + ' · ' + trExpected(tr) : ''; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.trBody.trBoard.trRail');
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    node.append(h('div.top', null, icon('train'), h('b', null, t.label || (t.stationName ? t.stationName + (t.toName ? ' to ' + t.toName : '') : 'Trains')), sub), body);
    return (d) => {
      const x = trData(d), b = trBoard(d, t);
      setText(sub, b && b.at ? 'National Rail · ' + trClock(b.at) : '');
      trDraw(body, [t.crs, t.myTrains, b && [b.trains, b.problem, b.needsKey, b.messages]], () => {
        if (!t.crs) return [trSetup(node, 'Pick a station', '', t)];
        if (!x || !b) return [h('div.trEmpty', null, h('span.sub', null, 'Asking National Rail...'))];
        if (b.needsKey) return [trSetup(node, 'Needs a National Rail key', 'Free from the Rail Data Marketplace. Add it in Connections, under Travel.', 'rail')];
        const trains = b.trains || [];
        if (!trains.length) return [h('div.trEmpty', null, h('b', null, b.problem ? 'National Rail did not answer' : 'No trains'), h('span.sub', null, b.problem || 'Nothing in the next two hours.'))];
        return [
          ...trains.map((tr) => h('button.trRow.trTrain.' + trTrainClass(tr) + (trIsMine(t, tr) ? '.mine' : ''), { onclick: () => trTrainSheet(tr, b) },
            h('b.trStd', null, tr.std), h('div.trWhat', null, h('b', null, tr.dest), h('span.sub', null, [tr.platform ? 'Plat ' + tr.platform : '', tr.operator].filter(Boolean).join(' · '))),
            h('b.trWhen', null, trExpected(tr)))),
          ...(b.messages || []).slice(0, 1).map((m) => h('span.sub.trNote.trMsg', null, icon('warning'), m)),
          b.problem ? h('span.sub.trNote', null, 'Showing the last board: ' + b.problem) : null,
          h('span.sub.trCredit', null, 'Data: National Rail Enquiries')
        ];
      });
    };
  }
};

/* ---------- Buses outside London ---------- */

const trBus = (d, t) => { const x = trData(d); return x && x.bus && t.atco ? (x.bus.stops || {})[t.atco] : null; };
const trBusRows = (d, t) => {
  const s = trBus(d, t), lines = trFilter(t.lines);
  return s ? (s.departures || []).filter((r) => !lines.length || lines.includes(String(r.line).toLowerCase())) : [];
};
const trBusWhen = (r) => (r.live ? trMins(r.est) : trClock(r.sched));

TYPES.busStop = {
  fields: [['label', 'Title', 'text'], ['atco', 'Bus stop', 'busStop'], ['lines', 'Only these routes (like "42, X30"; empty for all)', 'text'],
    ['region', 'Timetable region', 'select', () => [['', 'Worked out from the stop'], ['south_east', 'South East (Essex, Kent...)'], ['east_anglia', 'East Anglia'], ['london', 'London'],
      ['east_midlands', 'East Midlands'], ['west_midlands', 'West Midlands'], ['north_east', 'North East'], ['north_west', 'North West'], ['south_west', 'South West'],
      ['yorkshire', 'Yorkshire'], ['wales', 'Wales'], ['scotland', 'Scotland']]]],
  share: ['label', 'region'],
  compact: { label: 'Bus stop', icon: 'bus', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const r = trBusRows(d, t)[0]; return r ? r.line + ' ' + trBusWhen(r) : ''; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.trBody.trBoard'), note = h('span.sub.trNote');
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    node.append(h('div.top', null, icon('bus'), h('b', null, t.label || t.stopName || 'Bus stop'), sub), body, note);
    return (d) => {
      const x = trData(d), s = trBus(d, t), rows = trBusRows(d, t);
      setText(sub, s && s.at ? (s.live >= 0 ? 'Live · ' : 'Timetable · ') + trClock(s.at) : '');
      setText(note, !s ? '' : s.problem ? s.problem : s.liveOn ? (s.live > 0 ? 'Live times are estimates from where each bus is.' : 'No buses seen nearby yet: timetable times.') : 'Timetable times. Add a free BODS key in Connections for live times.');
      trDraw(body, [t.atco, rows.map((r) => [r.line, r.dest, trBusWhen(r), r.live]), s && s.timetable], () => {
        if (!t.atco) return [trSetup(node, 'Pick a bus stop', '', t)];
        if (!s || (!rows.length && (s.timetable === 'building' || s.timetable === ''))) return [h('div.trEmpty', null, h('b', null, 'Getting the timetable'), h('span.sub', null, 'The first time takes a few minutes: the region\'s timetables are read once a week.'))];
        if (s.timetable === 'missing') return [trSetup(node, 'Not in this region\'s timetable', 'Pick the right timetable region.', t)];
        if (s.timetable && s.timetable !== 'ready') return [trSetup(node, 'No timetable yet', s.timetable)];
        if (!rows.length) return [h('div.trEmpty', null, h('b', null, 'No buses due'), h('span.sub', null, 'Nothing in the next three hours.'))];
        return rows.slice(0, 12).map((r) => h('div.trRow' + (r.live ? '.live' : ''), null, h('span.trMark.trBusNo', null, r.line), h('div.trWhat', null, h('b', null, r.dest),
          h('span.sub', null, r.live ? 'Due ' + trClock(r.sched) + (Math.round((r.est - r.sched) / 60000) > 1 ? ', about ' + Math.round((r.est - r.sched) / 60000) + ' min late' : '') : 'Timetable')),
          h('b.trWhen', null, r.live ? h('i.trLive') : null, trBusWhen(r))));
      });
    };
  }
};

/* ---------- Driving time ---------- */

const trTrips = (d, t) => { const x = tfData(d); const all = (x && x.trips) || []; return t && t.trip ? all.filter((r) => r.id === t.trip) : all; };
const trProvider = { google: 'Google, live traffic', tomtom: 'TomTom, live traffic', ors: 'OpenRouteService, no traffic' };
const trTripLine = (r) => (r.mins < 0 ? '' : r.usual > 0 && r.mins - r.usual >= 2 ? 'usually ' + r.usual + ' min, +' + (r.mins - r.usual) + ' now' : r.usual > 0 ? 'about usual' : '');

function trOpen(r, app) { act('traffic', 'open', { id: r.id, app }); toast('Opening ' + (app === 'waze' ? 'Waze' : 'Google Maps') + ' on your PC.'); }

// The route as a QR code for the phone's camera.
async function trQr(r, app) {
  const x = await act('traffic', 'qr', { id: r.id, app });
  if (!x || !x.rows) return;
  const n = x.rows.length, q = 4, size = n + q * 2;
  let path = '';
  x.rows.forEach((row, y) => { for (let i = 0; i < n; i++) if (row[i] === '1') path += 'M' + (i + q) + ' ' + (y + q) + 'h1v1h-1z'; });
  const svg = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="' + path + '" fill="#000"/></svg>', 'image/svg+xml').documentElement;
  const at = popup(r.name + ': ' + (app === 'waze' ? 'Waze' : 'Google Maps') + ' on your phone');
  at.body.append(h('div.trQr', null, svg, h('span.sub', null, 'Point your phone\'s camera at the code, then tap the link it shows.')));
}

// Quiet pills: with several trips, a row of solid accent buttons per trip outshouted the times themselves.
// Side by side cards on a short tile keep small labels, with "Google" left out (pass-c.css); the title names each in full.
const trTripButtons = (r) => h('div.trGo', null,
  h('button.pill.quiet', { title: 'Open in Waze', onclick: (e) => { e.stopPropagation(); trOpen(r, 'waze'); } }, icon('route'), h('span', null, 'Waze')),
  h('button.pill.quiet', { title: 'Open in Google Maps', onclick: (e) => { e.stopPropagation(); trOpen(r, 'google'); } }, icon('globe'), h('span', null, h('span.trLong', null, 'Google '), 'Maps')),
  h('button.pill.quiet', { title: 'Open on your phone', onclick: (e) => { e.stopPropagation(); trPhoneMenu(r); } }, icon('qr'), h('span', null, 'Phone')));

function trPhoneMenu(r) {
  openSheet('Open on your phone', async () => [
    { title: 'Waze', sub: 'Shows a QR code', icon: 'qr', tap: () => trQr(r, 'waze') },
    { title: 'Google Maps', sub: 'Shows a QR code', icon: 'qr', tap: () => trQr(r, 'google') }]);
}

function trTripSheet(r) {
  const x = tfData() || {};
  // The time and when to leave are one header line, not rows that look like buttons; the actions below are then
  // in the same places on every trip, whatever facts it has.
  const head = r.mins >= 0 ? r.mins + ' min' + (r.km > 0 ? ' · ' + r.km + ' km' : '') + (r.leaveBy ? ' · leave by ' + trClock(r.leaveBy) : '') : r.problem || 'No time yet';
  const note = [r.mins >= 0 ? r.problem : '', trTripLine(r), r.noTraffic > 0 && r.live ? r.noTraffic + ' min without traffic' : '',
    r.leaveBy && r.arriveBy ? 'to arrive by ' + r.arriveBy : '', trProvider[r.provider] || '', r.at ? 'checked ' + trClock(r.at) : ''].filter(Boolean).join(' · ');
  trInfoSheet(r.name, [
    { heading: head, note },
    { title: 'Open in Waze', sub: 'On your PC', icon: 'route', tap: () => trOpen(r, 'waze') },
    { title: 'Open in Google Maps', sub: 'On your PC', icon: 'globe', tap: () => trOpen(r, 'google') },
    { title: 'Waze on your phone', sub: 'A QR code', icon: 'qr', tap: () => trQr(r, 'waze') },
    { title: 'Google Maps on your phone', sub: 'A QR code', icon: 'qr', tap: () => trQr(r, 'google') },
    { title: 'Check again now', sub: x.provider === 'google' ? 'Counts as one Google check' : '', icon: 'restart', tap: () => act('traffic', 'refresh', { id: r.id }) }
  ], 'trTripInfo');
}

TYPES.tripTime = {
  fields: [['label', 'Title', 'text'], ['trip', 'Trip', 'trip'], ['noSlow', 'Pop-up when the drive is much slower than usual', 'checkOff'],
    ['noLeave', 'Pop-up when it\'s time to leave (trips with an arrive-by time)', 'checkOff']],
  form: (t, body) => body.append(trTripForm()),
  share: ['label', 'noSlow', 'noLeave'],
  compact: { label: 'Trip time', icon: 'car', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const r = trTrips(d, t).find((x) => x.mins >= 0); return r ? r.name + ' ' + r.mins + ' min' : ''; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.trBody.trTrips');
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    // A short tile shows whole trips only, one per swipe, instead of slicing the next card in half.
    node.classList.toggle('short', spot.h <= 3);
    node.append(h('div.top', null, icon('car'), h('b', null, t.label || 'Trip time'), sub), body);
    return (d) => {
      const x = tfData(d), list = trTrips(d, t);
      setText(sub, x && x.provider ? trProvider[x.provider] : '');
      const drawn = trDraw(body, [x && x.provider, list, spot.h], () => {
        if (!x) return [h('div.trEmpty', null, h('span.sub', null, 'Starting...'))];
        if (!list.length) return [trSetup(node, 'No trips yet', 'Add one, like home to work.', t)];
        if (!x.provider) return [trSetup(node, 'Needs a route service', 'Add a Google, TomTom or OpenRouteService key in Connections, under Travel.', 'traffic')];
        const one = list.length === 1;
        return list.map((r) => h('button.trTrip' + (r.slow ? '.slow' : '') + (one ? '.one' : ''), { onclick: () => trTripSheet(r) },
          h('div.trTripHead', null, h('b', null, r.name), h('b.trTripMins', null, r.mins >= 0 ? r.mins + ' min' : r.problem ? '—' : '...')),
          h('span.sub', null, r.problem || [trTripLine(r), r.leaveBy ? 'leave by ' + trClock(r.leaveBy) : ''].filter(Boolean).join(' · ')),
          one || spot.h >= 3 ? trTripButtons(r) : null));
      });
      // Measured again only when the cards were drawn again: measuring after every reading laid the page out twice each time.
      if (drawn) trFitTrips(node, body);
    };
  }
};

// Taller list tiles: as many whole trip cards as fit share the height (the rest a swipe away), so no card is cut in half
// at the bottom edge. Short and wide tiles have their own layouts.
function trFitTrips(node, body) {
  requestAnimationFrame(() => {
    const cards = [...body.children].filter((c) => c.classList.contains('trTrip') && !c.classList.contains('one'));
    const on = cards.length > 1 && !node.classList.contains('short') && !node.classList.contains('wide');
    body.classList.toggle('trFit', false);
    if (!on) return;
    const gap = 8, room = body.clientHeight, tall = Math.max(...cards.map((c) => c.offsetHeight));
    const k = Math.max(1, Math.min(cards.length, Math.floor((room + gap) / (tall + gap))));
    body.style.setProperty('--trk', k);
    body.classList.toggle('trFit', true);
  });
}

// Adding and changing trips (tile settings and Connections). Addresses go straight to the companion, encrypted.
function trTripForm() {
  const wrap = h('div.field.wide.trTripsForm', null, h('span', null, 'Pinned trips'), h('span.sub', null, 'Loading...'));
  (async () => {
    const trips = (await act('traffic', 'trips')) || [];
    const days = [['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['7', 'Sun']];
    const editor = (r) => {
      r = r || { days: '12345' };
      const name = h('input', { type: 'text', value: r.name || '', placeholder: 'Name, like To work', 'aria-label': 'Trip name' });
      const from = h('input', { type: 'text', value: r.from || '', placeholder: 'From: an address or postcode', autocomplete: 'off', 'aria-label': 'From' });
      const to = h('input', { type: 'text', value: r.to || '', placeholder: 'To: an address or postcode', autocomplete: 'off', 'aria-label': 'To' });
      const arrive = h('input', { type: 'time', value: r.arriveBy || '', 'aria-label': 'Arrive by' });
      let chosen = r.days || '';
      const chips = h('div.chips', null, days.map(([n, label]) => {
        const b = h('button' + (chosen.includes(n) ? '.on' : ''), { onclick: (e) => { e.preventDefault(); chosen = chosen.includes(n) ? chosen.replace(n, '') : chosen + n; b.classList.toggle('on', chosen.includes(n)); } }, label);
        return b;
      }));
      const save = h('button', { onclick: async (e) => {
        e.preventDefault();
        if (await act('traffic', 'saveTrip', { id: r.id || '', name: name.value, from: from.value, to: to.value, arriveBy: arrive.value, days: chosen }) !== undefined) { toast('Trip saved.'); if (drawer) drawer(); }
      } }, r.id ? 'Save trip' : 'Add trip');
      return h('div.trTripEdit', null, name, from, to, h('label.trArrive', null, h('span.sub', null, 'Arrive by (optional, for "leave by")'), arrive),
        h('span.sub', null, 'Days'), chips, h('div.chips', null, save,
          r.id ? h('button.quiet', { onclick: async (e) => { e.preventDefault(); if (await act('traffic', 'deleteTrip', { id: r.id }) !== undefined) { toast('Trip removed.'); if (drawer) drawer(); } } }, 'Remove') : null));
    };
    wrap.replaceChildren(h('span', null, 'Pinned trips'),
      ...trips.map((r) => h('details.trTripItem', null, h('summary', null, r.name || 'Trip'), editor(r))),
      trips.length < 12 ? h('details.trTripItem', { open: !trips.length }, h('summary', null, 'Add a trip'), editor(null)) : null,
      h('span.sub', null, 'Addresses stay on this PC, encrypted. They are never in layouts, packs, logs or diagnostic reports.'));
  })();
  return wrap;
}

/* ---------- Pop-ups ---------- */

SOUND_KINDS.push(['transport', 'Travel alerts', 'Travel']);
SOUND_PARTS.transport = [['line', 'A line gets worse'], ['lineok', 'A line is back to good service'], ['train', 'Your train is late or cancelled'],
  ['trip', 'A drive is much slower than usual'], ['leave', 'Time to leave']];
// Your train and leaving time play the platform chime until another sound is chosen (Heads-up where it is missing).
const TR_CHIME = SOUND_CHOICES.some(([id]) => id === 'platform') ? 'platform' : 'headsup';
SOUND_DEFAULTS.transport_train = TR_CHIME;
SOUND_DEFAULTS.transport_leave = TR_CHIME;

// Each alert once per screen (kept two days), even after a reload. Line states too, so a reload does not re-announce.
const TR_SEEN_KEY = 'cc-transport-seen', TR_LINES_KEY = 'cc-transport-lines';
const trStore = (key) => { try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { return {}; } };
const trSeen = trStore(TR_SEEN_KEY);
let trLineWas = trStore(TR_LINES_KEY);
function trMark(key) {
  const now = Date.now();
  trSeen[key] = now;
  for (const [k, at] of Object.entries(trSeen)) if (now - at > 2 * 86400000) delete trSeen[k];
  try { localStorage.setItem(TR_SEEN_KEY, JSON.stringify(trSeen)); } catch (e) { /* storage off: alerts may repeat after a reload */ }
}

function trHolders(types) {
  const found = [];
  const walk = (t) => { if (types.includes(t.type)) found.push(t); (t.tiles || []).forEach(walk); };
  ((panel() && panel().tiles) || []).forEach(walk);
  return found;
}

const trAlerts = [];
function trNextAlert() {
  if (document.querySelector('.trAlert')) return;
  const a = trAlerts.shift();
  if (!a) return;
  if (alertMuted('transport')) return trNextAlert(); // muted from a pop-up's Mute
  const box = h('div.spAlert.small.noSwipe.trAlert', { style: { '--team': a.colour } });
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => { box.remove(); trNextAlert(); }, 350); };
  box.append(h('div.trAlertRow', null, h('button.saCard', { onclick: () => { close(); if (a.tap) a.tap(); } }, h('span.saFx', null, a.mark),
    h('div.saText', null, h('b.saWord', null, a.word), h('span.saLine', null, a.line), a.sub ? h('span.sub', null, a.sub) : null)),
  ...(a.buttons || [])));
  alertControls(box, close, 'transport');
  $('stage').append(box);
  alertSound('transport', a.sound);
  alertLater(box, close, 20000);
}
const trPush = (a) => { trAlerts.push(a); trAlerts.splice(0, Math.max(0, trAlerts.length - 4)); trNextAlert(); };

function checkTransport() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const today = new Date().toDateString(), now = Date.now();
  // Line status: a change on a pinned line, once the first answer has been seen.
  const x = trData(), statusTiles = trHolders(['tflStatus']).filter((t) => !t.noPopups);
  if (x && x.tfl && x.tfl.lines && x.tfl.lines.length) {
    const watched = new Set(statusTiles.flatMap(trPinned)), next = {};
    for (const l of x.tfl.lines) {
      next[l.id] = l.sev;
      const was = trLineWas[l.id];
      if (was === undefined || was === l.sev || !watched.has(l.id)) continue;
      const worse = !trSevFine(l.sev) && (trSevFine(was) || trSevRank(l.sev) < trSevRank(was)), better = trSevFine(l.sev) && l.sev !== 20 && !trSevFine(was);
      if (!worse && !better) continue;
      trPush({ colour: trLineColour(l.id), mark: worse ? '⚠️' : '✅', word: (l.name + (TFL_LINES[l.id] && TFL_LINES[l.id][2] === 'tube' ? ' line' : '')).toUpperCase(),
        line: worse ? l.status : 'Good service again', sub: worse ? l.reason.slice(0, 160) : '', sound: (worse ? 'line:' : 'lineok:') + l.id + ':' + l.sev, tap: () => trLineSheet(l) });
    }
    trLineWas = next;
    try { localStorage.setItem(TR_LINES_KEY, JSON.stringify(next)); } catch (e) { /* see trMark */ }
  }
  // Your trains: late by the tile's threshold, or cancelled.
  for (const t of trHolders(['railBoard']).filter((t) => !t.noPopups && trWatched(t).length)) {
    const b = trBoard(null, t);
    if (!b || !b.trains) continue;
    const limit = Number(t.delayMins) || 5;
    for (const tr of b.trains.filter((tr) => trIsMine(t, tr))) {
      const state = tr.cancelled ? 'cancelled' : tr.delay >= limit ? 'late' : tr.delayed && !tr.delay ? 'delayed' : '';
      const key = 'train:' + t.crs + ':' + tr.std + ':' + today + ':' + state;
      if (!state || trSeen[key]) continue;
      trMark(key);
      trPush({ colour: state === 'cancelled' ? '#dc3c3d' : '#f5a524', mark: '🚆', word: state === 'cancelled' ? 'YOUR TRAIN IS CANCELLED' : 'YOUR TRAIN IS LATE',
        line: tr.std + ' to ' + tr.dest + ' · ' + trExpected(tr), sub: tr.reason || (tr.platform ? 'Platform ' + tr.platform : ''), sound: 'train:' + tr.id + ':' + state, tap: () => trTrainSheet(tr, b) });
    }
  }
  // Trips: much slower than usual, and time to leave.
  const tripTiles = trHolders(['tripTime']), y = tfData();
  if (y && y.trips && tripTiles.length) {
    const slowOn = tripTiles.filter((t) => !t.noSlow), leaveOn = tripTiles.filter((t) => !t.noLeave);
    const covers = (list, r) => list.some((t) => !t.trip || t.trip === r.id);
    for (const r of y.trips) {
      if (r.slow && covers(slowOn, r) && !trSeen['slow:' + r.id + ':' + today]) {
        trMark('slow:' + r.id + ':' + today);
        trPush({ colour: '#f5a524', mark: '🚗', word: 'SLOW DRIVE', line: r.name + ': ' + r.mins + ' min', sub: 'Usually ' + r.usual + ' min' + (r.leaveBy ? '. Leave by ' + trClock(r.leaveBy) : ''),
          sound: 'trip:' + r.id, tap: () => trTripSheet(r), buttons: [h('button.pill.big', { onclick: () => trOpen(r, 'waze') }, icon('route'), h('span', null, 'Waze'))] });
      }
      if (r.leaveBy && covers(leaveOn, r) && now >= r.leaveBy - 5 * 60000 && now < r.leaveBy + 10 * 60000 && !trSeen['leave:' + r.id + ':' + today]) {
        trMark('leave:' + r.id + ':' + today);
        trPush({ colour: '#30a46c', mark: '🚗', word: now >= r.leaveBy ? 'TIME TO LEAVE' : 'LEAVE IN ' + Math.max(1, Math.round((r.leaveBy - now) / 60000)) + ' MIN',
          line: r.name + ': ' + r.mins + ' min now', sub: r.arriveBy ? 'To arrive by ' + r.arriveBy : '', sound: 'leave:' + r.id, tap: () => trTripSheet(r),
          buttons: [h('button.pill.big', { onclick: () => trOpen(r, 'waze') }, icon('route'), h('span', null, 'Waze'))] });
      }
    }
  }
}

setInterval(() => { try { if (S.config && S.data) checkTransport(); } catch (e) { console.error(e); } }, 5000);

/* ---------- Add ---------- */

CATALOG_GROUPS.push(['Travel', 'UK transport: TfL line status and arrivals (no key), National Rail departures, buses outside London, and driving time with traffic']);
CATALOG.push(
  ['Travel', 'Line status', 'train', { type: 'tflStatus', w: 5, h: 6 }],
  ['Travel', 'London departures', 'train', { type: 'tflArrivals', w: 6, h: 4 }],
  ['Travel', 'Train departures', 'train', { type: 'railBoard', w: 8, h: 4 }],
  ['Travel', 'Bus stop', 'bus', { type: 'busStop', w: 6, h: 4 }],
  ['Travel', 'Trip time', 'car', { type: 'tripTime', w: 6, h: 3 }]);

if (typeof PACK_NEEDS !== 'undefined') Object.assign(PACK_NEEDS, {
  tflArrivals: ['Pick a station or stop', 'tile'], railBoard: ['Pick your station', 'tile'], busStop: ['Pick your bus stop', 'tile'], tripTime: ['Add your trips', 'tile'] });

/* ---------- Top bar parts (bar.js) ---------- */

// The next train not yet gone (a late one counts until its expected time), across midnight too: "HH:mm" minus now, in
// minutes, wrapped into -12 h ... +12 h.
const trFromNow = (hhmm) => {
  const m = /^(\d\d):(\d\d)/.exec(hhmm || '');
  if (!m) return NaN;
  const now = new Date();
  let diff = Number(m[1]) * 60 + Number(m[2]) - (now.getHours() * 60 + now.getMinutes());
  if (diff < -720) diff += 1440;
  if (diff > 720) diff -= 1440;
  return diff;
};
const trNextTrain = (b) => (b && (b.trains || []).find((x) => { const e = trFromNow(x.etd); return Math.max(trFromNow(x.std), isNaN(e) ? -Infinity : e) >= 0; })) || null;

barPart('transportTrain', { label: 'Next train', group: 'Travel', icon: 'train', cells: 5,
  fields: [['crs', 'Station', 'railStation'], ['to', 'Only trains calling at (optional)', 'railStation']],
  render(node, part) {
    const text = h('span.bpText');
    node.append(icon('train'), text);
    return (d) => {
      const tr = trNextTrain(trBoard(d, part));
      node.hidden = !tr;
      if (!tr) return;
      setText(text, tr.std + ' ' + tr.dest + (tr.platform ? ' · P' + tr.platform : '') + ' · ' + trExpected(tr));
      node.dataset.state = trTrainClass(tr);
    };
  },
  tap(part) { const b = trBoard(null, part), tr = trNextTrain(b); if (tr) trTrainSheet(tr, b); } });

barPart('transportLines', { label: 'Line status', group: 'Travel', icon: 'train', cells: 4,
  fields: [['lines', 'Lines', 'checks', trLineList], ['showGood', 'Show "Good service" too', 'check']],
  render(node, part) {
    const text = h('span.bpText');
    node.append(icon('train'), text);
    return (d) => {
      const lines = trLines(d, part), bad = lines.filter((l) => !trSevFine(l.sev)).sort((a, b) => trSevRank(a.sev) - trSevRank(b.sev));
      node.hidden = !lines.length || (!bad.length && !part.showGood);
      setText(text, !bad.length ? 'Good service' : bad.length === 1 ? bad[0].name + ': ' + bad[0].status : bad[0].name + ': ' + bad[0].status + ' +' + (bad.length - 1));
      node.dataset.state = bad.length ? trSevClass(bad[0].sev) : 'good';
    };
  },
  tap(part) {
    const lines = trLines(null, part).filter((l) => !trSevFine(l.sev));
    openSheet('Line status', async () => (lines.length ? lines : trLines(null, part)).map((l) => ({ title: l.name + ': ' + l.status, sub: l.reason, icon: 'train', tap: () => trLineSheet(l) })));
  } });

barPart('transportTrip', { label: 'Trip time', group: 'Travel', icon: 'car', cells: 4,
  fields: [['trip', 'Trip', 'trip']],
  render(node, part) {
    const text = h('span.bpText');
    node.append(icon('car'), text);
    return (d) => {
      const r = trTrips(d, part).find((x) => x.mins >= 0);
      node.hidden = !r;
      if (!r) return;
      setText(text, r.name + ' ' + r.mins + ' min' + (r.leaveBy && r.leaveBy - Date.now() < 3 * 3600000 ? ' · leave ' + trClock(r.leaveBy) : ''));
      node.dataset.state = r.slow ? 'warn' : 'good';
    };
  },
  tap(part) { const r = trTrips(null, part)[0]; if (r) trTripSheet(r); } });

/* ---------- Connections (connections.js): Travel ---------- */

// A key box: saved encrypted by the companion; the box never shows it again.
function trKeyCard(service, which, steps, note, has, extra) {
  const box = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Key', placeholder: has ? 'Key saved. Paste a new one to replace it' : 'Paste the key' });
  const save = async (key) => { if (await act(service, 'key', { which, key }) !== undefined) { box.value = ''; toast(key ? 'Key saved.' : 'Key removed.'); connRedraw(); } };
  return h('div.card', null, h('ol', null, steps.map((s) => h('li', null, ...[].concat(s)))),
    h('div.step', null, box, h('button', { onclick: () => { if (box.value.trim()) save(box.value.trim()); else box.focus(); } }, 'Save'),
      has ? h('button.quiet', { onclick: () => save('') }, 'Remove') : null),
    ...(extra || []), h('p', null, note));
}
const trLink = (url, text) => h('a', { href: url, target: '_blank', rel: 'noreferrer' }, text);

function trTrafficCard() {
  const x = tfData() || { keys: {} }, k = x.keys || {};
  const setting = (key, label, options, value) => h('label.field.select', null, h('span', null, label), h('select', { onchange: async (e) => { await act('traffic', 'settings', { [key]: key === 'provider' ? e.target.value : Number(e.target.value) }); connRedraw(); } },
    options.map(([id, name]) => h('option', { value: id, selected: String(value) === id }, name))));
  const keyRow = (which, label, has) => {
    const box = h('input', { type: 'password', autocomplete: 'off', 'aria-label': label, placeholder: has ? label + ': saved. Paste a new one to replace it' : label });
    const save = async (key) => { if (await act('traffic', 'key', { which, key }) !== undefined) { box.value = ''; toast(key ? 'Key saved.' : 'Key removed.'); connRedraw(); } };
    return h('div.step', null, box, h('button', { onclick: () => { if (box.value.trim()) save(box.value.trim()); else box.focus(); } }, 'Save'), has ? h('button.quiet', { onclick: () => save('') }, 'Remove') : null);
  };
  return h('div.card', null,
    h('p', null, 'Any one of these is enough. Google and TomTom include live traffic; OpenRouteService gives a time without traffic.'),
    h('div.trProv', null, h('b', null, 'Google (live traffic, needs billing on)'),
    h('ol', null,
      h('li', null, 'Open ', trLink('https://console.cloud.google.com/projectcreate', 'Google Cloud'), ', create a project, and turn on billing for it (a card is needed).'),
      h('li', null, 'Enable the ', trLink('https://console.cloud.google.com/apis/library/routes.googleapis.com', 'Routes API'), '.'),
      h('li', null, 'Under ', trLink('https://console.cloud.google.com/google/maps-apis/credentials', 'Keys & Credentials'), ', choose Create credentials, API key. Restrict it to the Routes API.'),
      h('li', null, 'Paste it below.')),
    keyRow('google', 'Google API key', k.google),
    h('p.sub', null, 'Each traffic check is one "Compute Routes Pro" call: 5,000 a month are free, then about $10 per 1,000. Checks run every ' + (x.every || 10) + ' minutes, only while a trip shows. This app stops at ' + (x.googleCap || 4500) + ' a month (' + (x.googleCalls || 0) + ' used this month)' + ((x.googleCap || 4500) <= 5000 ? ', so it stays free.' : ': above 5,000, Google charges for each extra check.'))),
    h('div.trProv', null, h('b', null, 'TomTom (live traffic, no card)'),
    h('ol', null, h('li', null, 'Sign up at ', trLink('https://developer.tomtom.com/user/register', 'developer.tomtom.com'), ' and copy the key from your dashboard.'), h('li', null, 'Paste it below. The free tier is plenty for one panel.')),
    keyRow('tomtom', 'TomTom key', k.tomtom)),
    h('div.trProv', null, h('b', null, 'OpenRouteService (no traffic, no card)'),
    h('ol', null, h('li', null, 'Sign up at ', trLink('https://account.heigit.org/signup', 'openrouteservice.org'), ' and create a key (the free Standard plan).'), h('li', null, 'Paste it below.')),
    keyRow('ors', 'OpenRouteService key', k.ors)),
    setting('provider', 'Use', [['auto', 'The best one with a key'], ['google', 'Google'], ['tomtom', 'TomTom'], ['ors', 'OpenRouteService']], x.choice || 'auto'),
    setting('every', 'Check every', [['5', '5 minutes'], ['10', '10 minutes'], ['15', '15 minutes'], ['30', '30 minutes']], x.every || 10),
    setting('googleCap', 'Google checks a month, at most', [['1000', '1,000'], ['2500', '2,500'], ['4500', '4,500 (stays in the free 5,000)'], ['10000', '10,000 (about $50)']], x.googleCap || 4500),
    h('p.sub', null, 'Waze has no public travel-time service, so its button opens the route in Waze instead.'),
    trTripForm());
}

if (typeof CONNECTIONS !== 'undefined') CONNECTIONS.push(
  { id: 'tfl', section: 'Travel', name: 'TfL (London)', mark: 'train', used: 'Line status and live arrivals for the tube, Overground, Elizabeth line, DLR and London buses. Works without a key.',
    links: [['Open the TfL API portal', 'https://api-portal.tfl.gov.uk/signup']],
    state: () => { const x = trData(); return x && x.tfl && x.tfl.problem ? connProblem(x.tfl.problem) : x && x.tfl && x.tfl.key ? CONN_LIVE : { kind: 'info', word: 'No key needed' }; },
    card: () => trKeyCard('transport', 'tfl', [['TfL works without a key. A free key only raises how often it may be asked.'],
      ['Optional: sign up at the ', trLink('https://api-portal.tfl.gov.uk/signup', 'TfL API portal'), ', subscribe to the free product, and copy your primary key.'], ['Paste it below.']],
    'The key stays on this PC, encrypted for your Windows account.', !!(trData() && trData().tfl && trData().tfl.key)) },
  { id: 'rail', section: 'Travel', name: 'National Rail', mark: 'train', used: 'Train departures: times, platforms, delays and cancellations, and alerts for your trains.',
    links: [['Open the Rail Data Marketplace', 'https://raildata.org.uk/']],
    state: () => { const x = trData(); if (!x || !x.rail || !x.rail.key) return CONN_SETUP; const bad = Object.values(x.rail.boards || {}).find((b) => b.problem); return bad ? connProblem(bad.problem) : CONN_LIVE; },
    card: () => trKeyCard('transport', 'rail', [
      ['Create a free account at the ', trLink('https://raildata.org.uk/', 'Rail Data Marketplace'), ' and accept its terms.'],
      ['Search the products for "Live Departure Board" (the one by Rail Delivery Group, free) and subscribe.'],
      ['Open that product\'s Specification tab and copy the Consumer key under "API access credentials".'], ['Paste it below.']],
    'The key stays on this PC, encrypted for your Windows account. Data: National Rail Enquiries.', !!(trData() && trData().rail && trData().rail.key)) },
  { id: 'bods', section: 'Travel', name: 'Bus Open Data', mark: 'bus', used: 'Live bus positions outside London, for estimated arrivals at your stops. Timetables work without it.',
    links: [['Open the Bus Open Data Service', 'https://data.bus-data.dft.gov.uk/account/signup/']],
    state: () => { const x = trData(); if (!x || !x.bus || !x.bus.key) return { kind: 'setup', word: 'Optional' }; const bad = Object.values(x.bus.stops || {}).find((b) => b.problem); return bad ? connProblem(bad.problem) : CONN_LIVE; },
    card: () => trKeyCard('transport', 'bods', [
      ['Create a free account at the ', trLink('https://data.bus-data.dft.gov.uk/account/signup/', 'Bus Open Data Service'), ': choose that you want to use data (a data consumer).'],
      ['Confirm your email, sign in, and open Account settings: your API key is there.'], ['Paste it below.']],
    'The key stays on this PC, encrypted for your Windows account.', !!(trData() && trData().bus && trData().bus.key)) },
  { id: 'traffic', section: 'Travel', name: 'Driving time', mark: 'car', used: 'Trip times with traffic, leave-by times and slow-drive alerts. Waze and Google Maps buttons work without a key.',
    state: () => { const x = tfData(); if (!x || !x.provider) return CONN_SETUP; const bad = (x.trips || []).find((r) => r.problem); return bad ? connProblem(bad.problem) : CONN_LIVE; },
    card: trTrafficCard });

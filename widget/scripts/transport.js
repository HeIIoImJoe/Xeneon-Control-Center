// UK transport: London (TfL), National Rail departures, buses outside London (Bus Open Data Service) and driving time.
// The companion reads them (services "transport" and "traffic": companion\Transport*.cs). Keys and trip addresses stay
// on the PC, encrypted: the panel only ever gets trip names and times, and opens routes by trip id.
// Packs carry only display settings (TYPES[x].share): never stops, stations, your trains or trips.

const trData = (d) => (d || S.data).transport || null;
const tfData = (d) => (d || S.data).traffic || null;
const trClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// Glyphs (Segoe Fluent Icons) for transport.
Object.assign(ICONS, { train: 0xE7C0, bus: 0xE806, car: 0xE804, route: 0xE8F0, qr: 0xED14, trSwap: 0xE8AB });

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

// Where a stop's name is saved: stopName for a tile's own stop, stop2Name or atco2Name for its second one.
const trNameKey = (key) => (key === 'stop' || key === 'atco' ? 'stopName' : key + 'Name');

// A TfL station or bus stop (London). Saves stop (the id) and stopName.
FIELD_KINDS.tflStop = (target, key, label, value, apply) => trPicker(label, value ? target[trNameKey(key)] || value : '', 'Type a station or stop, like Liverpool Street',
  (q) => act('transport', 'tflSearch', { q }),
  (r) => r.name + (r.indicator ? ' (stop ' + r.indicator + ')' : ''),
  (r) => (r.modes || []).map((m) => ({ tube: 'Tube', 'elizabeth-line': 'Elizabeth line', overground: 'Overground', dlr: 'DLR', bus: 'Bus' }[m])).filter(Boolean).join(', ') + (r.towards ? ' · towards ' + r.towards : ''),
  (r) => { target[trNameKey(key)] = r.name + (r.indicator ? ' (' + r.indicator + ')' : ''); apply(r.id); },
  () => { delete target[trNameKey(key)]; apply(null); });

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
  const pick = trPicker(label, value ? target[trNameKey(key)] || value : '', 'Type a stop, street or town, like Chelmsford bus station',
    (q) => act('transport', 'busSearch', { q, area: target.area || '150,158,159' }),
    (r) => r.name + (r.indicator ? ' (' + r.indicator + ')' : ''),
    (r) => [r.locality, r.bearing ? 'heading ' + r.bearing : '', r.atco].filter(Boolean).join(' · '),
    (r) => { target[trNameKey(key)] = r.name + (r.indicator ? ' (' + r.indicator + ')' : '') + (r.locality ? ', ' + r.locality : ''); apply(r.atco); },
    () => { delete target[trNameKey(key)]; apply(null); });
  pick.insertBefore(h('label.trArea', null, h('span.sub', null, 'Area'), area), pick.children[2]);
  return pick;
};

// A pinned trip (or all of them), by id: the list comes from the companion without addresses.
FIELD_KINDS.trip = (target, key, label, value, apply) => {
  const trips = (tfData() && tfData().trips) || [];
  return h('label.field.select', null, h('span', null, label), h('select', { onchange: (e) => { apply(e.target.value || null); if (drawer) drawer(); } },
    h('option', { value: '' }, key === 'trip2' || key === 'drive' ? 'None' : trips.length ? 'All pinned trips' : 'No trips yet: add one below'),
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

// A list too long for its tile ends at a whole row, with "+N more" under it where there is room for the words. The rest is
// a swipe away, as before. Used by the travel and World Watch lists after they are drawn. total: how many there are, when the
// list holds only the first ones.
function trWhole(list, total) {
  requestAnimationFrame(() => {
    if (!list.isConnected) return;
    let more = list.nextElementSibling;
    if (!more || !more.classList.contains('trLeft')) { more = h('span.sub.trLeft'); list.after(more); }
    more.hidden = true; list.style.maxHeight = ''; list.classList.remove('trCut');
    const room = list.clientHeight, at = (n) => n.offsetTop + n.offsetHeight - (n.offsetParent === list ? 0 : list.offsetTop);
    const rows = [...list.children].filter((n) => n.offsetHeight), whole = rows.filter((n) => at(n) <= room + 1);
    if (!whole.length || whole.length === rows.length) return;
    const end = Math.max(...whole.map(at)), items = (l) => l.filter((n) => n.tagName === 'BUTTON' && !n.classList.contains('trMore')).length;
    const left = (total || items(rows)) - items(whole);
    list.style.maxHeight = end + 'px'; list.classList.add('trCut');
    if (!left) return;
    setText(more, '+' + left + ' more'); more.hidden = false;
    if (list.clientHeight < end - 1) more.hidden = true; // no room for the words: the whole rows matter more
  });
}

// A small button in a tile's title row: 44 px to tap, without making the row taller (tiles-c.css .trHdr).
const trHdr = (name, label, tap) => h('button.round.trHdr.noSwipe', { title: label, 'aria-label': label, onclick: (e) => { e.stopPropagation(); tap(e.currentTarget); } }, icon(name));

// What a tile is switched to for now (its second stop, the way back, later trains). Not saved: a tile always opens as set
// up.
const trNowOn = new WeakMap(); // tile -> { second } or { back, from }
const trOn = (t) => trNowOn.get(t) || {};
// The companion reads only what shows: each tile and bar part says once a minute what it is showing ("lines", a stop, a
// board, or a list of trip ids), and sooner while it has no reading yet.
const trLookAt = {};
function trLook(key, have) {
  const trips = Array.isArray(key), id = trips ? 'trips:' + key : key;
  if (Date.now() - (trLookAt[id] || 0) < (have ? 60000 : 10000)) return;
  trLookAt[id] = Date.now();
  api('do', { service: trips ? 'traffic' : 'transport', action: 'look', args: trips ? { ids: key } : { key } }).catch(() => {});
}
// A followed departure or drive is asked for whatever page shows: the companion keeps reading just that one (checkFollows).
function trLookFollow(f) {
  const id = 'follow:' + f.look;
  if (Date.now() - (trLookAt[id] || 0) < 60000) return;
  trLookAt[id] = Date.now();
  api('do', { service: f.kind === 'trip' ? 'traffic' : 'transport', action: 'look', args: f.kind === 'trip' ? { ids: [f.look], follow: true } : { key: f.look, follow: true } }).catch(() => {});
}
const trLookLines = (d) => { const x = trData(d); trLook('lines', !!(x && x.tfl && x.tfl.at)); };
const trLookStop = (d, t) => { const x = trData(d); if (t.stop) trLook('stop:' + String(t.stop).trim().toUpperCase(), !!(x && (x.stops || {})[t.stop])); };
const trLookBoard = (d, t) => { if (t.crs) trLook('rail:' + trBoardKey(t).toUpperCase(), !!trBoard(d, t)); };
const trLookBus = (d, t) => { if (t.atco) trLook('bus:' + String(t.atco).trim().toUpperCase(), !!trBus(d, t)); };
const trLookTrips = (list) => { if (list.length) trLook(list.map((r) => r.id), list.every((r) => r.at || r.problem)); };
const trSwitch = (t, on) => { trNowOn.set(t, { ...trOn(t), ...on }); layout(); };
// The tile as its second stop would have it: every line, since the filters are for the first.
const trStopNow = (t) => (t.stop2 && trOn(t).second ? { ...t, stop: t.stop2, stopName: t.stop2Name, lineFilter: '', platform: '' } : t);
const trBusNow = (t) => (t.atco2 && trOn(t).second ? { ...t, atco: t.atco2, stopName: t.atco2Name, lines: '' } : t);
const trOtherStop = (t, name) => trHdr('trSwap', 'Show ' + (name || 'the other stop'), () => trSwitch(t, { second: !trOn(t).second }));

// "Time to leave" pop-ups for a stop or station, off unless turned on (checkTransport).
const TR_LEAVE_DAYS = ['leaveDays', 'On', 'select', () => [['', 'Every day'], ['wd', 'Weekdays'], ['we', 'Weekends']], (t) => t.leave];
const TR_WALK_SHOW = ['walkShow', 'Show when to set off, from your walking time', 'check'];
const trWalkField = (to) => ['walk', 'Minutes it takes you to walk to the ' + to, 'number', null, (t) => t.leave || t.walkShow];
const trLeaveFields = [['leave', 'Pop-up when it\'s time to leave', 'check'], ['leaveTimes', 'Times you want to be at the stop (like 08:05, 17:40)', 'text', null, (t) => t.leave], TR_LEAVE_DAYS, TR_WALK_SHOW, trWalkField('stop')];
const trWalk = (t) => Math.max(0, Math.min(60, Number(t.walk) || 0));
// For each departure time (0: not one to catch): 'gone' when you could not walk there in time, "leave in 4 min" on the
// first you can, else ''. Only when the tile is set to show it.
function trSetOff(t, times) {
  let first = true;
  return times.map((at) => {
    if (!t.walkShow || !trWalk(t) || !at) return '';
    const mins = Math.floor((at - trWalk(t) * 60000 - Date.now()) / 60000);
    if (mins < 0) return 'gone';
    if (!first) return '';
    first = false;
    return mins ? 'leave in ' + mins + ' min' : 'leave now';
  });
}
const trGone = (go) => (go === 'gone' ? '.gone' : '');
const trGo = (go) => (go && go !== 'gone' ? h('b.trSetOff', null, go) : null);

/* ---------- Following one departure, or a slow drive ---------- */

// One train, tube, bus or drive the person tapped Follow on: { kind, look, name, at, walk, until, ... }. Kept on this
// screen, so a reload goes on with it; it ends by itself when the departure has gone.
const TR_FOLLOW_KEY = 'cc-transport-follow', TR_FOLLOW_MOST = 4;
let trFollows = (() => { try { const l = JSON.parse(localStorage.getItem(TR_FOLLOW_KEY) || '[]'); return Array.isArray(l) ? l.filter((f) => f && f.until > Date.now()) : []; } catch (e) { return []; } })();
const trFollowKeep = () => { try { localStorage.setItem(TR_FOLLOW_KEY, JSON.stringify(trFollows)); } catch (e) { /* storage off: it is followed until a reload */ } };
const trFollowIs = (id) => trFollows.some((f) => f.id === id);
const trFollowWords = (f) => (f.kind === 'trip' ? f.name : f.name + ' · ' + (f.delayed ? 'delayed, no new time yet' : f.at - Date.now() < 60000 ? 'going now' : trClock(f.at)));
function trFollowStop(id) { trFollows = trFollows.filter((f) => f.id !== id); trFollowKeep(); update(); }
function trFollowStart(f) {
  if (trFollows.length >= TR_FOLLOW_MOST) return toast('You can follow ' + TR_FOLLOW_MOST + ' at once. Stop one first.');
  trFollows.push(f); trFollowKeep(); update();
  if (f.kind === 'trip') return toast('A pop-up will say when it is back to usual.');
  if (f.delayed) return toast('Following. It is delayed: a pop-up will say when there is a new time.');
  // Already too late to set off in time: said now, and there is no "time to leave" to wait for.
  const go = f.at - f.walk * 60000;
  if (go < Date.now()) { f.left = true; trFollowKeep(); return toast('Following. It goes in ' + Math.max(0, Math.round((f.at - Date.now()) / 60000)) + ' min, less than your ' + f.walk + ' min walk.'); }
  toast('Following. A pop-up will say when to set off, about ' + trClock(go) + '.');
}
// The Follow row of a departure's page. make() gives what to follow; walk: the tile's walking time, else it asks.
function trFollowRow(id, what, walk, make) {
  if (trFollowIs(id)) return { title: 'Stop following', sub: 'No more pop-ups about it', icon: 'close', tap: () => trFollowStop(id) };
  const start = (n) => trFollowStart({ id, walk: n, until: make().at + 3 * 3600000, ...make() });
  return { title: 'Follow this ' + what, sub: walk ? 'Says when to set off, ' + walk + ' min before' : 'Says when to set off', icon: 'bell',
    tap: () => (walk ? start(walk) : setTimeout(() => openSheet('How long to get there?', async () => [3, 5, 8, 10, 15, 20, 30].map((n) => ({ title: n + ' minutes', icon: 'clock', tap: () => start(n) }))), 0)) };
}
// A train called "Delayed", with no new time.
const trNoTime = (tr) => !!tr.delayed && !tr.delay;
// The board a followed train is on, if it has been read in the last 5 minutes.
const trFollowBoard = (f) => { const x = trData(), b = f.kind === 'train' && x ? ((x.rail || {}).boards || {})[f.board] : null; return b && b.trains && Date.now() - b.at < 5 * 60000 ? b : null; };
// How it stands in the last reading: { at, platform, delay, delayed, cancelled }, or null when it is not listed.
function trFollowNow(f) {
  const x = trData();
  if (!x) return null;
  if (f.kind === 'train') { const b = ((x.rail || {}).boards || {})[f.board], tr = b && (b.trains || []).find((r) => r.std === f.std && r.dest === f.dest); return tr ? { at: trTrainAt(tr), platform: tr.platform || '', delay: tr.delay || 0, delayed: trNoTime(tr), cancelled: tr.cancelled, reason: tr.reason, read: b.at || 0 } : null; }
  if (f.kind === 'tube') { const s = (x.stops || {})[f.stop], a = s && (s.arrivals || []).find((r) => r.vehicle === f.vehicle && r.lineId === f.lineId); return a ? { at: a.at } : null; }
  const s = ((x.bus || {}).stops || {})[f.stop], r = s && (s.departures || []).find((y) => y.trip === f.trip && y.day === f.day);
  return r ? { at: r.live ? r.est : r.sched } : null;
}
const trFollowMark = { train: '🚆', tube: '🚇', bus: '🚌', trip: '🚗' };
function checkFollows(now) {
  for (const f of trFollows.slice()) {
    const say = (word, line, sub, colour, sound) => trPush({ colour: colour || '#30a46c', mark: trFollowMark[f.bus ? 'bus' : f.kind], word, line, sub, sound: (sound || 'leave') + ':' + f.id + ':' + word, tap: () => trFollowSheet(),
      buttons: trFollowIs(f.id) ? [h('button.pill.big', { onclick: (e) => { trFollowStop(f.id); e.currentTarget.remove(); } }, icon('close'), h('span', null, 'Stop following'))] : [] });
    const end = () => { trFollows = trFollows.filter((y) => y !== f); trFollowKeep(); };
    if (f.kind === 'trip') {
      const r = ((tfData() || {}).trips || []).find((y) => y.id === f.look);
      if (r && r.at > f.from && r.usual > 0 && r.mins >= 0 && r.mins <= Math.max(r.usual + 2, r.usual * 1.1)) { end(); say('THE ROAD HAS CLEARED', r.name + ': ' + r.mins + ' min', 'Usually ' + r.usual + ' min. There by ' + trClock(now + r.mins * 60000) + ' if you leave now', '', 'trip'); continue; }
      if (now > f.until) { end(); say('STILL SLOW', f.name + (r && r.mins >= 0 ? ': ' + r.mins + ' min' : ''), 'Followed for 3 hours, and stopped now', '#f5a524', 'trip'); continue; }
      trLookFollow(f);
      continue;
    }
    // Over a minute after its time. Not while a fresh board still lists the train, nor while it is delayed with no new
    // time and no fresh board says it has gone.
    const x = trFollowNow(f), was = JSON.stringify(f), fresh = !!trFollowBoard(f);
    if (now > f.until || (now > Math.max(f.at, x ? x.at : 0) + 60000 && !(fresh ? x : f.delayed))) { end(); update(); continue; }
    trLookFollow(f);
    if (x) {
      if (x.cancelled) { end(); say('YOUR TRAIN IS CANCELLED', f.name, x.reason || 'Tap your board for the next one', '#dc3c3d', 'train'); continue; }
      f.at = x.at;
      if (f.kind === 'train') {
        if (x.platform && x.platform !== f.platform) { say(f.platform ? 'NOW PLATFORM ' + x.platform : 'PLATFORM ' + x.platform, trFollowWords(f), f.platform ? 'It was platform ' + f.platform : '', f.platform ? '#f5a524' : '', 'train'); f.platform = x.platform; trPlatSay(trPlatKey(f.board.split('|')[0], f), x.platform, x.read); }
        if (x.delayed) { if (!f.delayed) { f.delayed = true; say('YOUR TRAIN IS DELAYED', f.name, (x.reason ? x.reason + '. ' : '') + 'No new time yet: a pop-up will say when there is one', '#f5a524', 'train'); } }
        else if (f.delayed) { f.delayed = false; f.delay = x.delay; say(x.delay ? x.delay + ' MIN LATE' : 'ON TIME AGAIN', trFollowWords(f), x.reason || '', x.delay ? '#f5a524' : '', 'train'); }
        else if (x.delay >= f.delay + 5) { say(x.delay + ' MIN LATE', trFollowWords(f), x.reason || '', '#f5a524', 'train'); f.delay = x.delay; } else if (x.delay < f.delay) f.delay = x.delay;
      }
    }
    if (!f.left && !f.delayed && now >= f.at - (f.walk + 1) * 60000) {
      f.left = true;
      say('TIME TO LEAVE', trFollowWords(f), [f.platform ? 'Platform ' + f.platform : '', f.walk + ' min walk', x ? '' : 'From the last reading'].filter(Boolean).join(' · '));
    }
    if (JSON.stringify(f) !== was) trFollowKeep();
  }
}
function trFollowSheet() {
  openSheet('What you follow', async () => (trFollows.length ? trFollows.map((f) => ({ title: trFollowWords(f), sub: 'Tap to stop following' + (f.kind === 'trip' || f.delayed ? '' : ' · set off about ' + trClock(f.at - f.walk * 60000)), icon: f.kind === 'trip' ? 'car' : f.bus || f.kind === 'bus' ? 'bus' : 'train', tap: () => trFollowStop(f.id) }))
    : [{ title: 'Nothing now', sub: 'Tap a train, tube or bus on its tile, then Follow', icon: 'train', stay: true }]));
}

const trMins = (ms) => { const m = Math.round((ms - Date.now()) / 60000); return m <= 0 ? 'Due' : m + ' min'; };

/* ---------- London: line status ---------- */

const trLineList = () => Object.entries(TFL_LINES).map(([id, [name]]) => [id, name]);
const trPinned = (t) => (t.lines && t.lines.length ? t.lines : Object.keys(TFL_LINES));
const trShut = (l) => l.sev === 20; // closed for the night: nothing wrong, but no trains either
// How the lines are, in a few words, when none is disrupted.
const trCalm = (lines) => { const shut = lines.filter(trShut).length; return !shut ? 'Good service' : shut === lines.length ? 'Closed for the night' : 'Good service, ' + shut + ' closed'; };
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

// Works on this tile's lines over the next week, the coming weekend first, and what is closed at the stops on this
// panel's tiles. Read from TfL only when opened.
function trWeekend(now) {
  const from = new Date(now); from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() + (from.getDay() === 0 ? -1 : 6 - from.getDay()));
  const to = new Date(from); to.setDate(to.getDate() + 2); to.setHours(3, 0, 0, 0); // trains run past midnight
  return [from.getTime(), to.getTime()];
}
const trDay = (ms) => new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
// TfL's days start at 04:30, so an end in the small hours belongs to the day before.
const trDates = ([a, b]) => { const x = trDay(a), y = trDay(b - 5 * 3600000); return x === y ? x : x + ' to ' + y; };
function trWorksSheet(t) {
  const detail = (title, status, note) => trInfoSheet(title, [{ heading: status, note }, { title: 'TfL status page', sub: 'Every line, in the browser on your PC', icon: 'open', tap: () => itOpen(TR_TFL_STATUS) }]);
  openSheet('Planned works', async () => {
    const tiles = trHolders(['tflArrivals']), stops = [...new Set(tiles.flatMap((x) => [x.stop, x.stop2]).filter(Boolean))];
    const x = await act('transport', 'planned', { stops });
    if (!x) return [{ title: 'TfL did not answer', sub: 'Try again in a minute.', icon: 'warning', stay: true }];
    const [a, b] = trWeekend(Date.now()), pinned = trPinned(t), works = x.works.filter((w) => pinned.includes(w.id));
    const inWeekend = (p) => p[0] < b && p[1] > a;
    const row = (w, periods) => { const when = periods.map(trDates).join(', '); return { title: w.name + ': ' + w.status, sub: [when, w.reason].filter(Boolean).join(' · '), icon: 'warning', tap: () => detail(w.name, w.status, [when, w.reason].filter(Boolean).join('. ')) }; };
    const now = works.map((w) => row(w, w.periods.filter(inWeekend))).filter((r, i) => works[i].periods.some(inWeekend));
    const later = works.map((w) => row(w, w.periods.filter((p) => !inWeekend(p)))).filter((r, i) => works[i].periods.some((p) => !inWeekend(p)));
    return [
      { heading: 'This weekend', note: trDates([a, b]) },
      ...(now.length ? now : [{ title: 'Nothing planned on ' + (t.lines && t.lines.length ? 'your lines' : 'any line'), icon: 'check', stay: true }]),
      { heading: 'Other days this week' }, ...later,
      ...(stops.length ? [{ heading: 'Your stops and stations', note: 'Closures and lifts' },
        ...(!x.stopsRead ? [{ title: 'TfL did not answer for your stops', icon: 'warning', stay: true }]
          : x.stops.length ? x.stops.map((s) => ({ title: s.place || 'Notice', sub: s.text, icon: 'warning', tap: () => detail(s.place || 'Notice', 'TfL says', s.text) }))
            : [{ title: 'Nothing reported', icon: 'check', stay: true }])] : [])
    ];
  });
}

TYPES.tflStatus = {
  fields: [['label', 'Title', 'text'], ['lines', 'Lines to show', 'checks', trLineList], ['fold', 'Fold lines with good service into one row', 'check'],
    ['noPopups', 'Pop-up when a line\'s status changes', 'checkOff'],
    ['alertTimes', 'Only at these times (like 07:00-09:30, 16:30-19:00; empty for all day). One comes as each starts if a line is already bad', 'text', null, (t) => !t.noPopups], ['alertDays', 'On', 'select', () => TR_LEAVE_DAYS[3](), (t) => t.alertTimes && !t.noPopups],
    ['planAlert', 'Pop-up in the evening when your lines have works tomorrow (one read of TfL a day)', 'check']],
  share: ['label', 'lines', 'fold', 'noPopups', 'alertTimes', 'alertDays', 'planAlert'],
  compact: { label: 'Line status', icon: 'train', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { trLookLines(d); const l = trLines(d, t); if (!l.length) return ''; const bad = l.filter((x) => !trSevFine(x.sev)); return bad.length ? (bad.length === 1 ? bad[0].name + ': ' + bad[0].status : bad.length + ' lines disrupted') : trCalm(l); } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.trBody.trLines');
    // A narrow tile has no room for name and status side by side: each line stacks them, lines with good service
    // fold into one row so the disrupted ones come first, and the header drops the TfL time to keep its title.
    const narrow = spot.w <= 3, fold = t.fold || narrow;
    node.classList.add('trTile');
    node.classList.toggle('narrow', narrow);
    // Works for the weekend and TfL's own page. A narrow tile has room for the first only.
    const works = trHdr('calendar', 'This weekend and planned works', () => trWorksSheet(t));
    const room = spot.w >= 5;
    node.append(h('div.top', null, icon('train'), h('b', null, t.label || (narrow ? 'Lines' : 'Line status')), sub, works,
      room ? trHdr('open', 'TfL status page, in the browser on your PC', () => itOpen(TR_TFL_STATUS)) : null), body);
    return (d) => {
      const x = trData(d), lines = trLines(d, t);
      trLookLines(d);
      setText(sub, x && x.tfl && x.tfl.at ? (room ? 'TfL · ' : '') + trClock(x.tfl.at) : '');
      const drawn = trDraw(body, [lines, x && x.tfl && x.tfl.problem, fold], () => {
        if (!x || !x.tfl || (!lines.length && !x.tfl.problem)) return [h('div.trEmpty', null, h('span.sub', null, 'Asking TfL...'))];
        if (!lines.length) return [trSetup(node, 'TfL did not answer', x.tfl.problem)];
        const rows = lines.slice().sort((a, b) => trSevRank(a.sev) - trSevRank(b.sev));
        const bad = rows.filter((l) => !trSevFine(l.sev)), good = rows.filter((l) => trSevFine(l.sev) && !(fold && trShut(l))), shut = fold ? rows.filter(trShut) : [];
        const row = (l) => h('button.trLine.' + trSevClass(l.sev), { onclick: () => trLineSheet(l) }, trLineMark(l.id, l.mode), h('b', null, l.name), h('span.trStatus', null, l.status),
          !narrow && l.reason && !trSevFine(l.sev) ? h('span.sub.trWhy', null, l.reason) : null);
        const alone = !bad.length && (!shut.length || !good.length);
        return [
          ...bad.map(row),
          ...(shut.length ? [h('div.trLine.quiet.trFold', null, h('span.trMark'), h('b', null, alone ? 'All lines' : shut.length === 1 ? shut[0].name : shut.length + ' lines'), h('span.trStatus', null, 'Closed for the night'))] : []),
          ...(fold && good.length ? [h('div.trLine.good.trFold', null, h('span.trMark.trAll'), h('b', null, alone ? 'All lines' : narrow ? 'Other lines' : 'Every other line'), h('span.trStatus', null, 'Good service'))] : good.map(row)),
          x.tfl.problem ? h('span.sub.trNote', null, x.tfl.problem) : null
        ];
      });
      // TfL's reason under the disrupted lines, worst first, as many as leave the whole list showing.
      if (drawn && !narrow) requestAnimationFrame(() => { const why = [...body.querySelectorAll('.trWhy')], over = () => body.scrollHeight > body.clientHeight + 1; body.classList.remove('one'); if (over()) body.classList.add('one'); while (why.length && over()) why.pop().remove(); });
      if (drawn) trWhole(body);
    };
  }
};

/* ---------- London: live arrivals at a pinned station or stop ---------- */

function trArrivalSheet(a, t) {
  openSheet(a.line + ' to ' + a.dest, async () => {
    // Its next stops, asked for when the sheet opens. TfL does not have them for every train.
    const calls = (a.vehicle && await act('transport', 'vehicle', { id: a.vehicle, line: a.lineId })) || [];
    return [
      { title: trMins(a.at) + ' · ' + trClock(a.at), sub: a.platform || '', icon: 'clock', stay: true },
      a.where ? { title: a.where, sub: 'Where it is now', icon: 'pin', stay: true } : null,
      a.towards && a.towards !== a.dest ? { title: 'Towards ' + a.towards, icon: 'route', stay: true } : null,
      // Without a vehicle number it cannot be told from the next one.
      t && t.stop && /[1-9]/.test(a.vehicle || '') ? trFollowRow(trTubeId(a), a.mode === 'bus' ? 'bus' : 'train on the ' + a.line, trWalk(t), () => ({ kind: 'tube', bus: a.mode === 'bus', look: 'stop:' + String(t.stop).trim().toUpperCase(), stop: t.stop, vehicle: a.vehicle, lineId: a.lineId, name: a.line + ' to ' + a.dest, at: a.at })) : null,
      { heading: 'Its next stops', note: 'Expected times' },
      ...calls.map((c) => ({ title: c.name, sub: trClock(c.at) + ' · ' + trMins(c.at), icon: 'pin', stay: true }))
    ].filter(Boolean);
  });
}
const trTubeId = (a) => 'tube:' + a.lineId + ':' + a.vehicle;
// What TfL says is wrong at a stop.
function trNewsSheet(name, news) {
  openSheet(name || 'Notices', async () => news.map((n) => ({ title: n.text, sub: n.to ? 'Until ' + trDay(n.to - 5 * 3600000) : '', icon: 'warning', stay: true })));
  const list = [...$('sheet').querySelectorAll('.rows')].pop();
  if (list) list.classList.add('trNews');
}

const trFilter = (text) => String(text || '').toLowerCase().split(/[,;]/).map((s) => s.trim()).filter(Boolean);

TYPES.tflArrivals = {
  fields: [['label', 'Title', 'text'], ['stop', 'Station or stop', 'tflStop'],
    ['lineFilter', 'Only these lines or routes (like "Central, 25"; empty for all)', 'text'], ['platform', 'Only platforms or directions containing (like "Eastbound")', 'text'],
    ['stop2', 'A second stop, one tap away (optional; shows every line)', 'tflStop'],
    ['lineState', 'Say when one of its lines is disrupted', 'check'], ...trLeaveFields],
  share: ['label', 'lineState'],
  compact: { label: 'Departures', icon: 'train', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { trLookStop(d, t); const a = trArrivals(d, t)[0]; return a ? a.line + ' ' + trMins(a.at) : ''; } },
  build(own, node, spot) {
    const t = trStopNow(own), second = t !== own;
    const sub = h('span.sub'), body = h('div.trBody.trBoard');
    let news = [], bad = [];
    const state = h('button.trStrip', { hidden: true, onclick: () => (bad.length === 1 ? trLineSheet(bad[0]) : openSheet('Lines here', async () => bad.map((l) => ({ title: l.name + ': ' + l.status, sub: l.reason, icon: 'train', tap: () => setTimeout(() => trLineSheet(l), 0) })))) }, icon('warning'), h('b'));
    const warn = trHdr('warning', 'What TfL says about this stop', () => trNewsSheet(t.stopName, news));
    warn.classList.add('trWarn'); warn.hidden = true;
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    node.append(h('div.top', null, icon('train'), h('b', null, (!second && t.label) || t.stopName || 'Departures'), sub, warn,
      own.stop && own.stop2 ? trOtherStop(own, second ? own.stopName : own.stop2Name) : null), ...(t.lineState ? [state] : []), body);
    return (d) => {
      const x = trData(d), s = x && t.stop ? (x.stops || {})[t.stop] : null, list = trArrivals(d, t);
      trLookStop(d, t);
      if (t.lineState) {
        trLookLines(d);
        bad = trStopLines(d, t, list).filter((l) => !trSevFine(l.sev)).sort((a, b) => trSevRank(a.sev) - trSevRank(b.sev));
        state.hidden = !bad.length;
        if (bad.length) { setText(state.lastChild, bad[0].name + ': ' + bad[0].status + (bad.length > 1 ? ', and ' + (bad.length - 1) + ' more' : '')); state.dataset.state = trSevClass(bad[0].sev); }
      }
      news = (s && s.news) || [];
      warn.hidden = !news.length;
      // On a small tile the buttons take the room of the time, not of the stop's name.
      setText(sub, s && s.at && !(spot.w <= 4 && (news.length || own.stop2)) ? 'Live · ' + trClock(s.at) : '');
      const drawn = trDraw(body, [t.stop, list.map((a) => [trFollowIs(trTubeId(a)), a.line, a.dest, a.platform, Math.round((a.at - Date.now()) / 60000)]), s && s.problem], () => {
        if (!t.stop) return [trSetup(node, 'Pick a station or stop', '', t)];
        if (!s) return [h('div.trEmpty', null, h('span.sub', null, 'Asking TfL...'))];
        if (!list.length) return [h('div.trEmpty', null, h('b', null, s.problem ? 'TfL did not answer' : 'Nothing due'), h('span.sub', null, s.problem || 'No arrivals in the next half hour.'))];
        const go = trSetOff(t, list.map((a) => a.at));
        return [...list.slice(0, 12).map((a, i) => h('button.trRow' + trGone(go[i]), { onclick: () => trArrivalSheet(a, t) },
          trLineMark(a.lineId, a.mode, a.mode === 'bus' ? a.line : ''), h('div.trWhat', null, h('b', null, a.dest), h('span.sub', null, trFollowTag(trTubeId(a)), trGo(go[i]), [a.mode === 'bus' ? '' : a.line, a.platform].filter(Boolean).join(' · '))),
          h('b.trWhen', null, trMins(a.at)))),
          list.length > 12 ? h('span.sub.trNote', null, '+' + (list.length - 12) + ' more later') : null,
          s.problem ? h('span.sub.trNote', null, 'Showing the last list: ' + s.problem) : null];
      });
      if (drawn) trWhole(body, list.length);
    };
  }
};

// The lines that call at a stop: those seen on its board (kept, since a line that stops running leaves the board just when
// it matters), and those the tile is set to.
const trLinesAt = {};
function trStopLines(d, t, list) {
  const ids = trLinesAt[t.stop] = trLinesAt[t.stop] || new Set();
  for (const a of list) if (TFL_LINES[a.lineId]) ids.add(a.lineId);
  const own = trFilter(t.lineFilter), x = trData(d);
  return ((x && x.tfl && x.tfl.lines) || []).filter((l) => (own.length ? own.includes(l.name.toLowerCase()) || own.includes(l.id) : ids.has(l.id)));
}
const trFollowTag = (id) => (trFollowIs(id) ? h('b.trSetOff.trFollowed', null, 'Following') : null);

function trArrivals(d, t) {
  const x = trData(d), s = x && t.stop ? (x.stops || {})[t.stop] : null;
  if (!s) return [];
  const lines = trFilter(t.lineFilter), plat = String(t.platform || '').trim().toLowerCase(), now = Date.now();
  return (s.arrivals || []).filter((a) => a.at > now - 30000 && (!lines.length || lines.includes(String(a.line).toLowerCase()) || lines.includes(a.lineId))
    && (!plat || String(a.platform).toLowerCase().includes(plat) || String(a.dir).toLowerCase().includes(plat)));
}

/* ---------- National Rail: departures for a pinned station ---------- */

const trBoardKey = (t) => (t.crs || '') + '|' + (t.to || '') + (t.from ? '|' + t.from : '');
// The board as switched: the way back (your trains are times from your own station, so none are marked), or later trains.
const trRailNow = (t) => {
  const on = trOn(t);
  if (on.from && trFromNow(on.from) < 0) on.from = ''; // that time has come: the next trains again
  if (!on.back && !on.from) return t;
  return { ...t, ...(on.back ? { crs: t.to, to: t.crs, stationName: t.toName, toName: t.stationName, myTrains: '', label: '' } : {}), from: on.from || '' };
};
const trBoard = (d, t) => { const x = trData(d); return x && x.rail && t.crs ? (x.rail.boards || {})[trBoardKey(t)] : null; };
const trWatched = (t) => String(t.myTrains || '').match(/\b([01]?\d|2[0-3])[:.]?([0-5]\d)\b/g) || [];
const trHHmm = (s) => { const m = String(s).match(/([01]?\d|2[0-3])[:.]?([0-5]\d)/); return m ? m[1].padStart(2, '0') + ':' + m[2] : ''; };
const trIsMine = (t, tr) => trWatched(t).map(trHHmm).includes(tr.std);
// "On time", "10:07 (+7)", "Cancelled", "Delayed".
const trExpected = (tr) => (tr.cancelled ? 'Cancelled' : /^\d\d:\d\d/.test(tr.etd) ? tr.etd.replace('*', '') + (tr.delay ? ' (+' + tr.delay + ')' : '') : tr.etd || '');
const trTrainClass = (tr) => (tr.cancelled ? 'bad' : tr.delay >= 5 || (tr.delayed && !tr.delay) ? 'warn' : tr.delay > 0 ? 'late' : 'good');

// When a train reaches the station the board is filtered to, in ms; 0 when it is not said.
function trThere(tr, name) {
  const want = String(name || '').trim().toLowerCase(), c = want && (tr.calls || []).find((x) => String(x.name).trim().toLowerCase() === want);
  if (!c || c.cancelled || tr.cancelled) return 0;
  const at = /^\d\d:\d\d/.test(c.et) ? c.et : !c.et || /on time/i.test(c.et) ? c.st : ''; // "Delayed": nobody knows yet
  const n = trFromNow(at);
  return isNaN(n) ? 0 : Math.floor(Date.now() / 60000) * 60000 + n * 60000;
}
const trThereName = (b, t) => (b && b.toName) || (t && t.toName) || '';
const trTrainId = (tr, board) => 'train:' + board + ':' + tr.std + ':' + tr.dest;
const TR_CLAIM_PAGE = 'https://www.nationalrail.co.uk/help-and-assistance/compensation-and-refunds/';

// t: the tile it was tapped on, for its walking time and the board it is on (later trains have their own).
function trTrainSheet(tr, board, t) {
  const key = t && t.crs ? trBoardKey(t) : board && board.crs ? board.crs + '|' + (board.to || '') : '', there = trThere(tr, trThereName(board, t));
  openSheet(tr.std + ' to ' + tr.dest, async () => [
    { title: trExpected(tr), sub: [tr.platform ? 'Platform ' + tr.platform : board && board.platforms === false ? 'Platforms are not shown at this station' : 'Platform not yet known', tr.operator, tr.length ? tr.length + ' coaches' : ''].filter(Boolean).join(' · '),
      icon: tr.cancelled ? 'warning' : 'clock', stay: true },
    tr.reason ? { title: tr.reason, icon: 'warning', stay: true } : null,
    there ? { title: 'At ' + trThereName(board, t) + ' by ' + trClock(there), sub: 'Tap to copy it for a message', icon: 'copy', tap: () => copyText('On the ' + tr.std + ' to ' + tr.dest + ', at ' + trThereName(board, t) + ' about ' + trClock(there) + '.') } : null,
    key && !tr.cancelled ? trFollowRow(trTrainId(tr, key), 'train', trWalk(t || {}), () => ({ kind: 'train', look: 'rail:' + key.toUpperCase(), board: key, std: tr.std, dest: tr.dest, name: tr.std + ' to ' + tr.dest, platform: tr.platform || '', delay: tr.delay || 0, delayed: trNoTime(tr), at: trTrainAt(tr) })) : null,
    tr.cancelled || tr.delay >= 15 ? { title: 'Money back for this delay', sub: 'How to claim. Each company sets its limit', icon: 'open', tap: () => itOpen(TR_CLAIM_PAGE) } : null,
    (tr.calls || []).length ? { heading: 'Calling at' } : null,
    ...(tr.calls || []).map((c) => ({ title: c.name, sub: c.cancelled ? 'Cancelled' : c.st + (c.et && c.et !== 'On time' ? ' · ' + c.et : ''), icon: 'pin', stay: true })),
    { heading: 'On your PC' },
    { title: 'National Rail', sub: 'Disruptions, in the browser on your PC', icon: 'open', tap: () => itOpen(TR_RAIL_PAGE) }
  ].filter(Boolean));
}
const TR_RAIL_PAGE = 'https://www.nationalrail.co.uk/status-and-disruptions/';

TYPES.railBoard = {
  fields: [['label', 'Title', 'text'], ['crs', 'Station', 'railStation'], ['to', 'Only trains calling at (optional)', 'railStation'],
    ['myTrains', 'Your trains: their times from this station (like 07:42, 17:15)', 'text'],
    ['delayMins', 'Count your train as late from', 'select', () => [['', '5 minutes (usual)'], ['3', '3 minutes'], ['10', '10 minutes'], ['15', '15 minutes']]],
    ['noPopups', 'Pop-up when your train is late or cancelled', 'checkOff'],
    ['platAlert', 'Pop-up with the platform of your trains, when it is given or changes', 'check', null, (t) => trWatched(t).length > 0],
    ['leave', 'Pop-up when it\'s time to leave for your trains', 'check'], TR_LEAVE_DAYS, TR_WALK_SHOW, ['walk', 'Minutes it takes you to walk to the station', 'number', null, (t) => t.leave || t.walkShow || t.drive],
    ['arrive', 'Show when each train gets there', 'check', null, (t) => t.to],
    ['drive', 'Compare with driving: a pinned trip to the same place. The drive is checked while this tile shows; with Google each check is one of the month\'s', 'trip', null, (t) => t.to],
    ['onward', 'Minutes from the last station to where you are going', 'number', null, (t) => t.to && t.drive]],
  share: ['label', 'delayMins', 'noPopups', 'platAlert', 'arrive'],
  compact: { label: 'Trains', icon: 'train', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { trLookBoard(d, t); const b = trBoard(d, t), tr = b && (b.trains || [])[0]; return tr ? tr.std + ' ' + tr.dest + ' · ' + trExpected(tr) : ''; } },
  build(own, node, spot) {
    const t = trRailNow(own);
    const sub = h('span.sub'), body = h('div.trBody.trBoard.trRail');
    // Train or car: only the usual way, and the next trains (a pinned trip goes one way).
    const versus = own.drive && own.to && t === own ? h('button.trStrip.trVs', { hidden: true, onclick: () => { const r = trTrips(null, { trip: own.drive })[0]; if (r) trTripSheet(r); } }, icon('car'), h('b'), h('span.sub')) : null;
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    node.append(h('div.top', null, icon('train'), h('b', null, t.label || (t.stationName ? t.stationName + (t.toName ? ' to ' + t.toName : '') : 'Trains')), sub,
      t.from ? trHdr('back', 'Back to the next trains', () => trSwitch(own, { from: '' })) : null,
      own.crs && own.to ? trHdr('trSwap', trOn(own).back ? 'Back to your usual way' : 'The way back', () => trSwitch(own, { back: !trOn(own).back, from: '' })) : null,
      spot.w >= 6 ? trHdr('open', 'National Rail disruptions, in the browser on your PC', () => itOpen(TR_RAIL_PAGE)) : null), ...(versus ? [versus] : []), body);
    return (d) => {
      const x = trData(d), b = trBoard(d, t);
      if (t.from && trFromNow(t.from) < 0) { setTimeout(() => trSwitch(own, { from: '' }), 0); return; }
      trLookBoard(d, t);
      if (versus) {
        const r = trTrips(d, { trip: own.drive })[0], v = trVersus(own, b, r);
        if (r) trLookTrips([r]);
        versus.hidden = !v;
        if (v) { setText(versus.children[1], v[0]); setText(versus.children[2], v[1]); versus.dataset.state = v[2] || ''; }
      }
      setText(sub, t.from ? 'From ' + t.from : b && b.at ? (spot.w <= 5 && own.to ? '' : 'National Rail · ') + trClock(b.at) : '');
      const drawn = trDraw(body, [t.crs, t.myTrains, trFollows.filter((f) => f.kind === 'train').map((f) => f.id), b && [b.trains, b.problem, b.needsKey, b.messages]], () => {
        if (!t.crs) return [trSetup(node, 'Pick a station', '', t)];
        if (!x || !b) return [h('div.trEmpty', null, h('span.sub', null, 'Asking National Rail...'))];
        if (b.needsKey) return [trSetup(node, 'Needs a National Rail key', 'Free from the Rail Data Marketplace. Add it in Connections, under Travel.', 'rail')];
        const trains = b.trains || [];
        if (!trains.length) return [h('div.trEmpty', null, h('b', null, b.problem ? 'National Rail did not answer' : 'No trains'), h('span.sub', null, b.problem || 'Nothing in the next two hours.'))];
        const go = trSetOff(t, trains.map((tr) => (tr.cancelled ? 0 : trTrainAt(tr))));
        // Which gets there first is said only when it is not simply the next one.
        const there = trains.map((tr) => (t.arrive && t.to ? trThere(tr, trThereName(b, t)) : 0)), run = trains.findIndex((tr, i) => there[i]);
        const best = there.reduce((m, at, i) => (at && (m < 0 || at < there[m]) ? i : m), -1), first = best !== run ? best : -1;
        return [
          ...trains.map((tr, i) => h('button.trRow.trTrain.' + trTrainClass(tr) + (trIsMine(t, tr) ? '.mine' : '') + trGone(go[i]), { onclick: () => trTrainSheet(tr, b, t) },
            h('b.trStd', null, tr.std), h('div.trWhat', null, h('b', null, tr.dest), h('span.sub', null, trFollowTag(trTrainId(tr, trBoardKey(t))), trGo(go[i]), [tr.platform ? 'Plat ' + tr.platform : '', tr.operator].filter(Boolean).join(' · '))),
            there[i] ? h('div.trWhenBoth', null, h('b.trWhen', null, trExpected(tr)), h('span.sub', null, i === first ? h('b.trSetOff', null, 'First there') : 'there ', trClock(there[i]))) : h('b.trWhen', null, trExpected(tr)))),
          // The board goes two hours ahead, so a last train further off than that has nothing after it to ask for.
          ...[trains[trains.length - 1].std].filter((last) => last !== t.from && trFromNow(last) > 0 && trFromNow(last) < 119)
            .map((last) => h('button.trRow.trMore', { onclick: () => trSwitch(own, { from: last }) }, icon('clock'), 'Later trains, from ' + last)),
          ...(b.messages || []).slice(0, 3).map((m) => h('span.sub.trNote.trMsg', null, icon('warning'), m)),
          b.problem ? h('span.sub.trNote', null, 'Showing the last board: ' + b.problem) : null,
          h('span.sub.trCredit', null, 'Data: National Rail Enquiries')
        ];
      });
      if (drawn) trWhole(body);
    };
  }
};

// Train or car, now: [what is quicker, the two times, state], or null while there is nothing to say. The train is the one that
// gets there first of those that can still be walked to, plus the minutes at the other end.
function trVersus(t, b, r) {
  if (!r) return ['The trip to compare is gone', 'Pick one in this tile\'s settings'];
  if (!b || !b.trains) return null;
  const now = Date.now(), name = trThereName(b, t), tr = b.trains.filter((x) => trThere(x, name) && trTrainAt(x) >= now + trWalk(t) * 60000 - 60000).sort((x, y) => trThere(x, name) - trThere(y, name))[0];
  const car = r.mins >= 0 && !trTripOld(r) ? now + r.mins * 60000 : 0, train = tr ? trThere(tr, name) + Math.max(0, Number(t.onward) || 0) * 60000 : 0;
  const says = [car ? 'Car there ' + trClock(car) : r.problem ? 'Car: ' + r.problem : trTripOld(r) ? 'Car: last checked ' + trClock(r.at) : 'Car: being checked', train ? tr.std + ' train there ' + trClock(train) : b.trains.length ? 'Train: no arrival time given' : 'No trains'].join(' · ');
  if (!car || !train) return ['Train or car', says];
  const diff = Math.round((train - car) / 60000);
  return [Math.abs(diff) < 3 ? 'About the same now' : (diff > 0 ? 'Car' : 'Train') + ' is ' + Math.abs(diff) + ' min quicker', says, Math.abs(diff) < 3 ? '' : 'good'];
}

/* ---------- Buses outside London ---------- */

const trBus = (d, t) => { const x = trData(d); return x && x.bus && t.atco ? (x.bus.stops || {})[t.atco] : null; };
const trBusRows = (d, t) => {
  const s = trBus(d, t), lines = trFilter(t.lines);
  return s ? (s.departures || []).filter((r) => !lines.length || lines.includes(String(r.line).toLowerCase())) : [];
};
const trBusWhen = (r) => (r.live ? trMins(r.est) : trClock(r.sched));
const trFar = (m) => (m < 950 ? Math.max(50, Math.round(m / 50) * 50) + ' m' : (m / 1000).toFixed(1) + ' km');

const trBusId = (r, t) => 'bus:' + t.atco + ':' + r.trip + ':' + r.day;
// One bus: how far off it is, and its stops from there (or from your stop, on timetable times) to the end of its trip.
function trBusSheet(r, t) {
  openSheet(r.line + ' to ' + r.dest, async () => {
    const x = r.trip && await act('transport', 'busTrip', { atco: t.atco, trip: r.trip, day: r.day }), stops = (x && x.stops) || [];
    const late = Math.round((r.est - r.sched) / 60000), shown = stops.slice(0, 40);
    return [
      { title: r.live ? trMins(r.est) + ' · about ' + trClock(r.est) : 'Due ' + trClock(r.sched), sub: r.live ? 'Due ' + trClock(r.sched) + (late > 1 ? ', about ' + late + ' min late' : '') : 'Timetable time: this bus is not seen live', icon: 'clock', stay: true },
      r.live && r.metres >= 0 ? { title: trFar(r.metres) + ' away' + (r.stopsAway > 0 ? ', ' + r.stopsAway + (r.stopsAway === 1 ? ' stop' : ' stops') + ' before yours' : ''), sub: 'In a straight line, from its last position', icon: 'bus', stay: true } : null,
      r.trip && t.atco ? trFollowRow(trBusId(r, t), 'bus', trWalk(t), () => ({ kind: 'bus', look: 'bus:' + String(t.atco).trim().toUpperCase(), stop: t.atco, trip: r.trip, day: r.day, name: r.line + ' to ' + r.dest, at: r.live ? r.est : r.sched })) : null,
      { heading: 'Its stops', note: r.live ? 'Estimated times' : 'Timetable times' },
      ...shown.map((s) => ({ title: s.name || 'A stop without a name', sub: trClock(s.at) + (s.mine ? ' · your stop' : ''), icon: s.mine ? 'star' : 'pin', active: s.mine, stay: true })),
      stops.length > shown.length ? { title: '+' + (stops.length - shown.length) + ' more', icon: 'list', stay: true } : null
    ].filter(Boolean);
  });
}

TYPES.busStop = {
  fields: [['label', 'Title', 'text'], ['atco', 'Bus stop', 'busStop'], ['lines', 'Only these routes (like "42, X30"; empty for all)', 'text'],
    ['region', 'Timetable region', 'select', () => [['', 'Worked out from the stop'], ['south_east', 'South East (Essex, Kent...)'], ['east_anglia', 'East Anglia'], ['london', 'London'],
      ['east_midlands', 'East Midlands'], ['west_midlands', 'West Midlands'], ['north_east', 'North East'], ['north_west', 'North West'], ['south_west', 'South West'],
      ['yorkshire', 'Yorkshire'], ['wales', 'Wales'], ['scotland', 'Scotland']]],
    ['atco2', 'A second stop, one tap away (optional; shows every route)', 'busStop'], ...trLeaveFields],
  share: ['label', 'region'],
  compact: { label: 'Bus stop', icon: 'bus', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { trLookBus(d, t); const r = trBusRows(d, t)[0]; return r ? r.line + ' ' + trBusWhen(r) : ''; } },
  build(own, node, spot) {
    const t = trBusNow(own), second = t !== own;
    const sub = h('span.sub'), body = h('div.trBody.trBoard'), note = h('span.sub.trNote');
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    node.append(h('div.top', null, icon('bus'), h('b', null, (!second && t.label) || t.stopName || 'Bus stop'), sub,
      own.atco && own.atco2 ? trOtherStop(own, second ? own.stopName : own.atco2Name) : null), body, note);
    return (d) => {
      const x = trData(d), s = trBus(d, t), rows = trBusRows(d, t);
      trLookBus(d, t);
      setText(sub, s && s.at ? (s.live >= 0 ? 'Live · ' : 'Timetable · ') + trClock(s.at) : '');
      setText(note, !s ? '' : s.problem ? s.problem : s.liveOn ? (s.live > 0 ? 'Live times are estimates from where each bus is.' : 'No buses seen nearby yet: timetable times.') : 'Timetable times. Add a free BODS key in Connections for live times.');
      const drawn = trDraw(body, [t.atco, rows.map((r) => [trFollowIs(trBusId(r, t)), r.line, r.dest, trBusWhen(r), r.live]), s && s.timetable], () => {
        if (!t.atco) return [trSetup(node, 'Pick a bus stop', '', t)];
        if (!s && second) return [h('div.trEmpty', null, h('span.sub', null, 'Reading this stop...'))];
        if (!s || (!rows.length && (s.timetable === 'building' || s.timetable === ''))) return [h('div.trEmpty', null, h('b', null, 'Getting the timetable'), h('span.sub', null, 'The first time takes a few minutes: the region\'s timetables are read once a week.'))];
        if (s.timetable === 'missing') return [trSetup(node, 'Not in this region\'s timetable', 'Pick the right timetable region.', t)];
        if (s.timetable && s.timetable !== 'ready') return [trSetup(node, 'No timetable yet', s.timetable)];
        if (!rows.length) return [h('div.trEmpty', null, h('b', null, 'No buses due'), h('span.sub', null, 'Nothing in the next three hours.'))];
        const go = trSetOff(t, rows.map((r) => (r.live ? r.est : r.sched)));
        return rows.slice(0, 12).map((r, i) => h('button.trRow' + (r.live ? '.live' : '') + trGone(go[i]), { onclick: () => trBusSheet(r, t) }, h('span.trMark.trBusNo', null, r.line), h('div.trWhat', null, h('b', null, r.dest),
          h('span.sub', null, trFollowTag(trBusId(r, t)), trGo(go[i]), r.live ? 'Due ' + trClock(r.sched) + (Math.round((r.est - r.sched) / 60000) > 1 ? ', about ' + Math.round((r.est - r.sched) / 60000) + ' min late' : '') : 'Timetable')),
          h('b.trWhen', null, r.live ? h('i.trLive') : null, trBusWhen(r)))).concat(rows.length > 12 ? [h('span.sub.trNote', null, '+' + (rows.length - 12) + ' more later')] : []);
      });
      if (drawn) trWhole(body, rows.length);
    };
  }
};

/* ---------- Driving time ---------- */

const trTrips = (d, t) => { const x = tfData(d); const all = (x && x.trips) || []; return t && t.trip ? [t.trip, t.trip2].map((id) => all.find((r) => r.id === id)).filter((r, i, l) => r && l.indexOf(r) === i) : all; };
const trProvider = { google: 'Google, live traffic', tomtom: 'TomTom, live traffic', ors: 'OpenRouteService, no traffic' };
const trTripLine = (r) => (r.mins < 0 ? '' : r.usual > 0 && r.mins - r.usual >= 2 ? 'usually ' + r.usual + ' min, +' + (r.mins - r.usual) + (trTripOld(r) ? ' then' : ' now') : r.usual > 0 ? 'about usual' : '');

// What holds the drive up, where the route service says (TomTom does, Google does not).
const trWhy = (r) => (r.why || []).map((w) => w.what + ' +' + w.mins + ' min').join(', ');

// A reading too old to call "now": the trip has not been on a screen, or the service stopped answering.
const trTripOld = (r) => !!r.at && Date.now() - r.at > Math.max(20, ((tfData() || {}).every || 10) * 1.5) * 60000;
// With its day, once that is not today.
const trChecked = (r) => 'checked ' + (new Date(r.at).toDateString() === new Date().toDateString() ? '' : new Date(r.at).toLocaleDateString([], { weekday: 'short' }) + ' ') + trClock(r.at);
const trTripNote = (r, t) => [trTripOld(r) ? trChecked(r) : t && t.arrive && r.mins >= 0 ? 'there ' + trClock(Date.now() + r.mins * 60000) : '', r.leaveBy ? 'leave by ' + trClock(r.leaveBy) : '', trTripLine(r), trWhy(r)].filter(Boolean).join(' · ');

function trOpen(r, app) { act('traffic', 'open', { id: r.id, app }); toast('Opening ' + (app === 'waze' ? 'Waze' : 'Google Maps') + ' on your PC.'); }

// The route as a QR code for the phone's camera.
async function trQr(r, app) {
  const x = await act('traffic', 'qr', r.place ? { place: r.place, app } : { id: r.id, app });
  if (!x || !x.rows) return;
  trQrShow(r.name + ': ' + (app === 'waze' ? 'Waze' : 'Google Maps') + ' on your phone', x.rows);
}
function trQrShow(title, rows) {
  const n = rows.length, q = 4, size = n + q * 2;
  let path = '';
  rows.forEach((row, y) => { for (let i = 0; i < n; i++) if (row[i] === '1') path += 'M' + (i + q) + ' ' + (y + q) + 'h1v1h-1z'; });
  const svg = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="' + path + '" fill="#000"/></svg>', 'image/svg+xml').documentElement;
  const at = popup(title);
  at.body.append(h('div.trQr', null, svg, h('span.sub', null, 'Point your phone\'s camera at the code, then tap the link it shows.')));
}

// Quiet pills: with several trips, a row of solid accent buttons per trip outshouted the times themselves.
// Side by side cards on a short tile keep small labels, with "Google" left out (pass-c.css); the title names each in full.
const trCalculate = (r) => { act('traffic', 'refresh', { id: r.id }); toast('Working out the drive...'); };
const trTripButtons = (r, t) => h('div.trGo', null,
  h('button.pill.quiet', { title: 'Calculate the drive now', onclick: (e) => { e.stopPropagation(); trCalculate(r); } }, icon('restart'), h('span', null, 'Calculate')),
  h('button.pill.quiet', { title: 'Open in Waze', onclick: (e) => { e.stopPropagation(); trOpen(r, 'waze'); } }, icon('route'), h('span', null, 'Waze')),
  h('button.pill.quiet', { title: 'Open in Google Maps', onclick: (e) => { e.stopPropagation(); trOpen(r, 'google'); } }, icon('globe'), h('span', null, h('span.trLong', null, 'Google '), 'Maps')),
  h('button.pill.quiet', { title: 'Open on your phone', onclick: (e) => { e.stopPropagation(); if (t && t.phoneApp) trQr(r, t.phoneApp); else trPhoneMenu(r); } }, icon('qr'), h('span', null, 'Phone')));

function trPhoneMenu(r) {
  openSheet('Open on your phone', async () => [
    { title: 'Waze', sub: 'Shows a QR code', icon: 'qr', tap: () => trQr(r, 'waze') },
    { title: 'Google Maps', sub: 'Shows a QR code', icon: 'qr', tap: () => trQr(r, 'google') }]);
}

// The ways to drive it now, or back again: one check, made when this opens.
function trRoutesSheet(r, back) {
  openSheet(r.name + (back ? ', the way back' : ', other routes'), async () => {
    const x = await act('traffic', 'routes', { id: r.id, back: !!back });
    if (!x || !(x.routes || []).length) return [{ title: 'No answer', sub: 'Try again in a minute.', icon: 'warning', stay: true }];
    return [{ heading: x.routes.length > 1 ? 'Quickest first' : 'One way found', note: trProvider[x.provider] || '' },
      ...x.routes.map((y) => ({ title: y.mins + ' min' + (y.km > 0 ? ' · ' + y.km + ' km' : ''), icon: 'route', stay: true,
        sub: [y.via ? 'By ' + y.via : '', trWhy(y) || (x.live && y.noTraffic > 0 && y.mins > y.noTraffic ? '+' + (y.mins - y.noTraffic) + ' min for traffic' : '')].filter(Boolean).join(' · ') }))];
  });
}

function trTripSheet(r) {
  const x = tfData() || {};
  // The time and when to leave are one header line, not rows that look like buttons; the actions below are then
  // in the same places on every trip, whatever facts it has.
  const head = r.mins >= 0 ? r.mins + ' min' + (r.km > 0 ? ' · ' + r.km + ' km' : '') + (r.leaveBy ? ' · leave by ' + trClock(r.leaveBy) : '') : r.problem || 'No time yet';
  const note = [r.mins >= 0 ? r.problem : '', trTripLine(r), trWhy(r), r.noTraffic > 0 && r.live ? r.noTraffic + ' min without traffic' : '',
    r.leaveBy && r.arriveBy ? 'to arrive by ' + r.arriveBy : '', trProvider[r.provider] || '', r.at ? trChecked(r) : ''].filter(Boolean).join(' · ');
  trInfoSheet(r.name, [
    { heading: head, note },
    { title: 'Open in Waze', sub: 'On your PC', icon: 'route', tap: () => trOpen(r, 'waze') },
    { title: 'Open in Google Maps', sub: 'On your PC', icon: 'globe', tap: () => trOpen(r, 'google') },
    { title: 'Waze on your phone', sub: 'A QR code', icon: 'qr', tap: () => trQr(r, 'waze') },
    { title: 'Google Maps on your phone', sub: 'A QR code', icon: 'qr', tap: () => trQr(r, 'google') },
    { title: 'Other routes', sub: x.provider === 'google' ? 'Counts as one Google check' : 'Times now', icon: 'route', tap: () => trRoutesSheet(r) },
    { title: 'The way back', sub: x.provider === 'google' ? 'Counts as one Google check' : 'Time now', icon: 'trSwap', tap: () => trRoutesSheet(r, true) },
    r.mins >= 0 && !trTripOld(r) ? { title: 'Copy when you will be there', sub: '"Leaving now, there about ' + trClock(Date.now() + r.mins * 60000) + '"', icon: 'copy', tap: () => copyText('Leaving now, there about ' + trClock(Date.now() + r.mins * 60000) + '.') } : null,
    // No traffic, no difference: OpenRouteService gives the same time at any hour.
    x.provider === 'google' || x.provider === 'tomtom' ? { title: 'If I leave later', sub: 'Counts as 4 ' + (x.provider === 'google' ? 'Google' : 'TomTom') + ' checks', icon: 'clock', tap: () => trLaterSheet(r) } : null,
    trFollowIs('trip:' + r.id) ? trFollowRow('trip:' + r.id) : r.live && r.usual > 0 && r.mins > Math.max(r.usual + 2, r.usual * 1.1)
      ? { title: 'Tell me when it clears', sub: x.provider !== 'google' ? 'For up to 3 hours' : ('For 3 hours, at most ' + (Math.floor(180 / (x.every || 10)) + 1) + ' Google checks'), icon: 'bell', tap: () => trFollowStart({ id: 'trip:' + r.id, kind: 'trip', look: r.id, name: r.name, from: r.at, at: 0, walk: 0, until: Date.now() + 3 * 3600000 }) } : null,
    x.provider ? { title: 'Somewhere else from here', sub: 'A place you copied, or one in your calendar', icon: 'pin', tap: () => setTimeout(() => trPlaceSheet(r), 0) } : null,
    { title: 'Calculate now', sub: x.provider === 'google' ? 'Counts as one Google check' : '', icon: 'restart', tap: () => trCalculate(r) }
  ], 'trTripInfo');
}

// The same drive, leaving later. Asked for with a tap; the reading now is the one already here.
function trLaterSheet(r) {
  openSheet(r.name + ', leaving later', async () => {
    const x = await act('traffic', 'later', { id: r.id });
    if (!x || !(x.times || []).length) return [{ title: 'No answer', sub: 'Try again in a minute.', icon: 'warning', stay: true }];
    const now = r.mins >= 0 && !trTripOld(r) ? [{ at: r.at, mins: r.mins, now: true }] : [], all = now.concat(x.times), best = Math.min(...all.map((y) => y.mins));
    return [{ heading: 'What the drive should take', note: (trProvider[x.provider] || '').replace('live traffic', 'its usual traffic for the hour') },
      ...all.map((y) => ({ title: (y.now ? 'Now' : 'At ' + trClock(y.at)) + ': ' + y.mins + ' min', sub: 'There about ' + trClock((y.now ? Date.now() : y.at) + y.mins * 60000) + (y.mins === best && all.some((z) => z.mins > best) ? ' · the quickest' : ''), icon: 'clock', active: y.mins === best && all.some((z) => z.mins > best), stay: true })),
      x.problem ? { title: 'Not every time was answered', sub: x.problem, icon: 'warning', stay: true } : null].filter(Boolean);
  });
}

// A one-off place, from where this trip starts. The place is shown first and goes to the route service only with the tap
// after that; it is never kept.
const trProvName = () => ({ google: 'Google', tomtom: 'TomTom', ors: 'OpenRouteService' }[(tfData() || {}).provider] || 'your route service');
function trPlaceSheet(r) {
  const x = S.data.calendar, now = Date.now(), soon = ((x && x.events) || []).filter((e) => e.where && !e.allDay && e.end > now && e.start < now + 24 * 3600000 && !/https?:|teams|zoom|meet\.|online|webex/i.test(e.where)).slice(0, 6);
  openSheet('Where to, from the start of ' + r.name + '?', async () => [
    { title: 'The place you copied', sub: 'Reads the clipboard on your PC now', icon: 'copy', tap: () => setTimeout(async () => { const p = await act('notes', 'paste'); if (p) trPlaceAsk(r, String(p.text || '')); }, 0) },
    ...(soon.length ? [{ heading: 'In your calendar' }, ...soon.map((e) => ({ title: e.where, sub: trClock(e.start) + (e.title ? ' · ' + e.title : ''), icon: 'calendar', tap: () => setTimeout(() => trPlaceAsk(r, e.where), 0) }))] : [])]);
}
function trPlaceAsk(r, text) {
  const to = text.split(/\s*[\r\n]+\s*/).filter(Boolean).join(', ').replace(/\s+/g, ' ').trim();
  if (to.length < 3 || to.length > 160 || /^https?:|:\/\//i.test(to)) return toast(to ? 'That does not look like an address. Copy an address or postcode first.' : 'The clipboard has no text. Copy an address or postcode first.');
  const google = (tfData() || {}).provider === 'google';
  openSheet(to, async () => [
    { title: 'Time to drive there now', sub: 'Sends this place to ' + trProvName() + (google ? ', one check' : ''), icon: 'car', tap: () => setTimeout(() => trPlaceTime(r, to), 0) },
    { title: 'Waze on your phone', sub: 'A QR code, made on this PC', icon: 'qr', tap: () => trQr({ name: 'The way there', place: to }, 'waze') },
    { title: 'Google Maps on your phone', sub: 'A QR code, made on this PC', icon: 'qr', tap: () => trQr({ name: 'The way there', place: to }, 'google') }]);
}
function trPlaceTime(r, to) {
  openSheet(to, async () => {
    const x = await act('traffic', 'place', { id: r.id, to });
    if (!x || !(x.routes || []).length) return [{ title: 'No answer', sub: 'Try a fuller address, or again in a minute.', icon: 'warning', stay: true }];
    const y = x.routes[0], there = trClock(Date.now() + y.mins * 60000);
    return [{ title: y.mins + ' min' + (y.km > 0 ? ' · ' + y.km + ' km' : ''), sub: 'There about ' + there + ' · ' + (trProvider[x.provider] || ''), icon: 'car', stay: true },
      { title: 'Copy when you will be there', sub: '"Leaving now, there about ' + there + '"', icon: 'copy', tap: () => copyText('Leaving now, there about ' + there + '.') },
      { title: 'Waze on your phone', sub: 'A QR code', icon: 'qr', tap: () => trQr({ name: 'The way there', place: to }, 'waze') },
      { title: 'Google Maps on your phone', sub: 'A QR code', icon: 'qr', tap: () => trQr({ name: 'The way there', place: to }, 'google') }];
  });
}

TYPES.tripTime = {
  fields: [['label', 'Title', 'text'], ['trip', 'Trip', 'trip'], ['trip2', 'A second trip beside it', 'trip', null, (t) => t.trip],
    ['phoneApp', 'The Phone button opens', 'select', () => [['', 'Ask each time'], ['waze', 'Waze'], ['google', 'Google Maps']]], ['arrive', 'Show when you would get there', 'check'], ['noSlow', 'Pop-up when the drive is much slower than usual', 'checkOff'],
    ['noLeave', 'Pop-up when it\'s time to leave (trips with an arrive-by time)', 'checkOff']],
  form: (t, body) => body.append(trTripForm()),
  share: ['label', 'phoneApp', 'arrive', 'noSlow', 'noLeave'],
  compact: { label: 'Trip time', icon: 'car', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const l = trTrips(d, t), r = l.find((x) => x.mins >= 0); trLookTrips(l); return r ? r.name + ' ' + r.mins + ' min' : ''; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.trBody.trTrips');
    node.classList.add('trTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    // A short tile shows whole trips only, one per swipe, instead of slicing the next card in half.
    node.classList.toggle('short', spot.h <= 3);
    node.append(h('div.top', null, icon('car'), h('b', null, t.label || 'Trip time'), sub), body);
    return (d) => {
      const x = tfData(d), list = trTrips(d, t);
      trLookTrips(list);
      setText(sub, x && x.provider ? trProvider[x.provider] : '');
      const drawn = trDraw(body, [x && x.provider, list, spot.h], () => {
        if (!x) return [h('div.trEmpty', null, h('span.sub', null, 'Starting...'))];
        if (!list.length) return [trSetup(node, 'No trips yet', 'Add one, like home to work.', t)];
        if (!x.provider) return [trSetup(node, 'Needs a route service', 'Add a Google, TomTom or OpenRouteService key in Connections, under Travel.', 'traffic')];
        const one = list.length === 1;
        return list.map((r) => h('button.trTrip' + (r.slow && !trTripOld(r) ? '.slow' : '') + (one ? '.one' : ''), { onclick: () => trTripSheet(r) },
          h('div.trTripHead', null, h('b', null, r.name), h('b.trTripMins', null, r.mins >= 0 ? r.mins + ' min' : r.problem ? '—' : '...')),
          h('span.sub', null, r.problem || trTripNote(r, t)),
          one || spot.h >= 3 ? trTripButtons(r, t) : null));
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
  ['trip', 'A drive is much slower than usual, or has cleared'], ['leave', 'Time to leave']];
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

// Which of a line status tile's times it is now, with the day it began ("07:00-09:30:Tue Dec 29 2026"), or ''. A stretch may run past midnight.
function trInTimes(t, d) {
  const n = d.getHours() * 60 + d.getMinutes();
  for (const m of String(t.alertTimes || '').matchAll(/([01]?\d|2[0-3])[:.]?([0-5]\d)\s*(?:-|–|to)\s*([01]?\d|2[0-3])[:.]?([0-5]\d)/g)) {
    const a = Number(m[1]) * 60 + Number(m[2]), b = Number(m[3]) * 60 + Number(m[4]), late = b <= a && n < b;
    if (b > a ? n < a || n >= b : n < a && !late) continue;
    const day = new Date(d); if (late) day.setDate(day.getDate() - 1);
    const we = day.getDay() === 0 || day.getDay() === 6;
    if (!t.alertDays || (t.alertDays === 'we') === we) return m[0] + ':' + day.toDateString();
  }
  return '';
}
// The day a train leaves by the timetable, so one after midnight is the same train on both sides of it.
const trTrainDay = (tr) => new Date(Date.now() + trFromNow(tr.std) * 60000).toDateString();
// The last platform told for a train: key -> [platform, when told, when that board was read]. Kept on this screen, as trSeen is.
const TR_PLAT_KEY = 'cc-transport-platforms', trPlatTold = trStore(TR_PLAT_KEY);
const trPlatKey = (crs, tr) => crs + ':' + tr.std + ':' + tr.dest + ':' + trTrainDay(tr);
function trPlatSay(key, platform, read) {
  const now = Date.now();
  trPlatTold[key] = [platform, now, read || 0];
  for (const [k, v] of Object.entries(trPlatTold)) if (now - v[1] > 2 * 86400000) delete trPlatTold[k];
  try { localStorage.setItem(TR_PLAT_KEY, JSON.stringify(trPlatTold)); } catch (e) { /* storage off: see trMark */ }
}

// The evening before: works on a tile's lines tomorrow, from one read of TfL after 18:00. Tried again in 10 minutes when
// TfL does not answer.
let trWorksTried = 0, trWorksAsking = false;
async function checkWorks(now) {
  const d = new Date(now), key = 'works:' + d.toDateString();
  const tiles = trHolders(['tflStatus']).filter((t) => t.planAlert);
  if (!tiles.length || d.getHours() < 18 || trSeen[key] || trWorksAsking || now - trWorksTried < 10 * 60000 || alertMuted('transport')) return;
  trWorksTried = now; trWorksAsking = true;
  let x = null;
  try { x = (await api('do', { service: 'transport', action: 'planned', args: { stops: [] } })).result; } catch (e) { /* tried again later */ }
  trWorksAsking = false;
  if (!x || !x.works) return;
  trMark(key);
  const a = new Date(now); a.setDate(a.getDate() + 1); a.setHours(5, 0, 0, 0);
  const from = a.getTime(), to = from + 21 * 3600000, mine = new Set(tiles.flatMap(trPinned));
  const works = x.works.filter((w) => mine.has(w.id) && w.periods.some((p) => p[0] < to && p[1] > from));
  if (works.length) trPush({ colour: trLineColour(works[0].id), mark: '🚧', word: 'WORKS TOMORROW', line: works.slice(0, 2).map((w) => w.name + ': ' + w.status).join(', ') + (works.length > 2 ? ', and ' + (works.length - 2) + ' more' : ''), sub: works[0].reason.slice(0, 160), sound: 'line:' + key, tap: () => trWorksSheet(tiles[0]) });
}

function checkTransport() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const today = new Date().toDateString(), now = Date.now();
  checkFollows(now);
  // Line status: a change on a pinned line, once the first answer has been seen.
  const x = trData(), statusTiles = trHolders(['tflStatus']).filter((t) => !t.noPopups);
  if (x && x.tfl && x.tfl.lines && x.tfl.lines.length) {
    // Tiles set to certain times count only then; as each stretch starts, one pop-up if a line is already bad.
    for (const t of statusTiles.filter((t) => t.alertTimes && now - x.tfl.at < 5 * 60000)) {
      const slot = trInTimes(t, new Date(now)), key = slot && 'start:' + slot + ':' + trPinned(t).join();
      if (!slot || trSeen[key]) continue;
      trMark(key);
      const bad = x.tfl.lines.filter((l) => trPinned(t).includes(l.id) && !trSevFine(l.sev)).sort((a, b) => trSevRank(a.sev) - trSevRank(b.sev));
      if (bad.length) trPush({ colour: trLineColour(bad[0].id), mark: '⚠️', word: bad.length === 1 ? bad[0].name.toUpperCase() : bad.length + ' LINES DISRUPTED', line: bad.slice(0, 2).map((l) => (bad.length > 1 ? l.name + ': ' : '') + l.status).join(', ') + (bad.length > 2 ? ', and ' + (bad.length - 2) + ' more' : ''),
        sub: bad[0].reason.slice(0, 160), sound: 'line:' + key, tap: () => (bad.length === 1 ? trLineSheet(bad[0]) : openSheet('Lines disrupted', async () => bad.map((l) => ({ title: l.name + ': ' + l.status, sub: l.reason, icon: 'train', tap: () => setTimeout(() => trLineSheet(l), 0) })))) });
    }
    const watched = new Set(statusTiles.filter((t) => !t.alertTimes || trInTimes(t, new Date(now))).flatMap(trPinned)), next = {};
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
  checkWorks(now);
  // Your trains' platforms, once given, in the 45 minutes before they go. A followed train says its own.
  for (const t of trHolders(['railBoard']).filter((t) => t.platAlert && trWatched(t).length)) {
    const b = trBoard(null, t);
    for (const tr of ((b && b.trains) || []).filter((tr) => trIsMine(t, tr) && !tr.cancelled && tr.platform && !trFollowIs(trTrainId(tr, trBoardKey(t))))) {
      // Against the last one told, so a change back is told too. An older reading, from another board, does not count.
      const base = trPlatKey(t.crs, tr), left = trTrainAt(tr) - now, told = trPlatTold[base], was = told ? told[0] : '';
      if (left > 45 * 60000 || (left < 0 && !trNoTime(tr)) || was === tr.platform || (told && (b.at || 0) < told[2])) continue;
      trPlatSay(base, tr.platform, b.at);
      trPush({ colour: was ? '#f5a524' : '#30a46c', mark: '🚆', word: (was ? 'NOW PLATFORM ' : 'PLATFORM ') + tr.platform, line: tr.std + ' to ' + tr.dest + ' · ' + trExpected(tr), sub: was ? 'It was platform ' + was : '', sound: 'train:plat:' + base + tr.platform, tap: () => trTrainSheet(tr, b, t) });
    }
  }
  // Your trains: late by the tile's threshold, or cancelled.
  for (const t of trHolders(['railBoard']).filter((t) => !t.noPopups && trWatched(t).length)) {
    const b = trBoard(null, t);
    if (!b || !b.trains) continue;
    const limit = Number(t.delayMins) || 5;
    for (const tr of b.trains.filter((tr) => trIsMine(t, tr) && !trFollowIs(trTrainId(tr, trBoardKey(t))))) {
      const state = tr.cancelled ? 'cancelled' : tr.delay >= limit ? 'late' : tr.delayed && !tr.delay ? 'delayed' : '';
      const key = 'train:' + t.crs + ':' + tr.std + ':' + trTrainDay(tr) + ':' + state;
      if (!state || trSeen[key]) continue;
      trMark(key);
      trPush({ colour: state === 'cancelled' ? '#dc3c3d' : '#f5a524', mark: '🚆', word: state === 'cancelled' ? 'YOUR TRAIN IS CANCELLED' : 'YOUR TRAIN IS LATE',
        line: tr.std + ' to ' + tr.dest + ' · ' + trExpected(tr), sub: tr.reason || (tr.platform ? 'Platform ' + tr.platform : ''), sound: 'train:' + tr.id + ':' + state, tap: () => trTrainSheet(tr, b) });
    }
  }
  // Time to leave for your train: its expected time less the walk. Off unless turned on.
  const dayOn = (t) => { const n = new Date().getDay(), we = n === 0 || n === 6; return !t.leaveDays || (t.leaveDays === 'we') === we; };
  const goNow = (key, go, by, a, late) => { // late: told right up to by, as its time was not known before
    if (now < go - 5 * 60000 || now >= (late ? by : Math.min(go + 10 * 60000, by)) || trSeen[key]) return;
    trMark(key);
    trPush({ colour: '#30a46c', word: now >= go ? 'TIME TO LEAVE' : 'LEAVE IN ' + Math.max(1, Math.round((go - now) / 60000)) + ' MIN', sound: key, ...a });
  };
  const walkText = (t) => (trWalk(t) ? trWalk(t) + ' min walk' : '');
  for (const t of trHolders(['railBoard']).filter((t) => t.leave && dayOn(t) && trWatched(t).length)) {
    const b = trBoard(null, t);
    for (const tr of ((b && b.trains) || []).filter((tr) => trIsMine(t, tr) && !tr.cancelled)) {
      const at = trTrainAt(tr), id = t.crs + ':' + tr.std + ':' + trTrainDay(tr), key = 'go:' + id, delayed = 'train:' + id + ':delayed';
      // No new time yet: said once (here if the late pop-ups are off), and what was said about the old time no longer counts.
      if (trNoTime(tr)) {
        const first = !trSeen[delayed] && !trFollowIs(trTrainId(tr, trBoardKey(t)));
        if (!first && !trSeen[key]) continue;
        delete trSeen[key]; trMark(delayed);
        if (first) trPush({ colour: '#f5a524', mark: '🚆', word: 'YOUR TRAIN IS DELAYED', line: tr.std + ' to ' + tr.dest, sub: 'No new time yet: a pop-up will say when to leave', sound: 'train:' + id + ':delayed', tap: () => trTrainSheet(tr, b, t) });
        continue;
      }
      goNow(key, at - trWalk(t) * 60000, at, { mark: '🚆', line: tr.std + ' to ' + tr.dest + ' · ' + trExpected(tr),
        sub: [tr.platform ? 'Platform ' + tr.platform : '', walkText(t)].filter(Boolean).join(' · '), tap: () => trTrainSheet(tr, b) }, !!trSeen[delayed]);
    }
  }
  // Time to leave for a stop: the first tube or bus at or after the time you want to be there, less the walk.
  for (const t of trHolders(['tflArrivals', 'busStop']).filter((t) => t.leave && dayOn(t))) {
    const bus = t.type === 'busStop', list = bus ? trBusRows(null, t).map((r) => ({ at: r.live ? r.est : r.sched, line: r.line, dest: r.dest, live: r.live, tap: () => trBusSheet(r, t) }))
      : trArrivals(null, t).map((a) => ({ at: a.at, line: a.line, dest: a.dest, live: true, tap: () => trArrivalSheet(a) }));
    for (const hhmm of new Set((String(t.leaveTimes || '').match(/\b([01]?\d|2[0-3])[:.]?([0-5]\d)\b/g) || []).map(trHHmm))) {
      const due = Math.floor(now / 60000) * 60000 + trFromNow(hhmm) * 60000, next = list.filter((r) => r.at >= due - 30000).sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > due + 60 * 60000) continue;
      goNow('go:' + (t.atco || t.stop) + ':' + hhmm + ':' + new Date(due).toDateString(), next.at - trWalk(t) * 60000, next.at, { mark: bus ? '🚌' : '🚇', line: next.line + ' to ' + next.dest + ' · ' + trClock(next.at),
        sub: [next.live ? 'Live time' : 'Timetable time', walkText(t)].filter(Boolean).join(' · '), tap: next.tap });
    }
  }
  // Trips: much slower than usual, and time to leave.
  const tripTiles = trHolders(['tripTime']), y = tfData();
  if (y && y.trips && tripTiles.length) {
    const slowOn = tripTiles.filter((t) => !t.noSlow), leaveOn = tripTiles.filter((t) => !t.noLeave);
    const covers = (list, r) => list.some((t) => !t.trip || t.trip === r.id || t.trip2 === r.id);
    for (const r of y.trips) {
      if (r.slow && !trTripOld(r) && covers(slowOn, r) && !trSeen['slow:' + r.id + ':' + today]) {
        trMark('slow:' + r.id + ':' + today);
        trPush({ colour: '#f5a524', mark: '🚗', word: 'SLOW DRIVE', line: r.name + ': ' + r.mins + ' min', sub: 'Usually ' + r.usual + ' min' + (r.leaveBy ? '. Leave by ' + trClock(r.leaveBy) : ''),
          sound: 'trip:' + r.id, tap: () => trTripSheet(r), buttons: [h('button.pill.big', { onclick: () => trOpen(r, 'waze') }, icon('route'), h('span', null, 'Waze'))] });
      }
      if (r.leaveBy && covers(leaveOn, r) && now >= r.leaveBy - 5 * 60000 && now < r.leaveBy + 10 * 60000 && !trSeen['leave:' + r.id + ':' + today]) {
        trMark('leave:' + r.id + ':' + today);
        trPush({ colour: '#30a46c', mark: '🚗', word: now >= r.leaveBy ? 'TIME TO LEAVE' : 'LEAVE IN ' + Math.max(1, Math.round((r.leaveBy - now) / 60000)) + ' MIN',
          line: r.name + ': ' + r.mins + ' min' + (trTripOld(r) ? ' when checked at ' + trClock(r.at) : ' now'), sub: r.arriveBy ? 'To arrive by ' + r.arriveBy : '', sound: 'leave:' + r.id, tap: () => trTripSheet(r),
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
// When a train goes: its expected time, or its timetable time if that is later or all there is.
const trTrainAt = (tr) => { const e = trFromNow(tr.etd); return (Math.floor(Date.now() / 60000) + Math.max(trFromNow(tr.std), isNaN(e) ? -Infinity : e)) * 60000; };
const trNextTrain = (b) => (b && (b.trains || []).find((x) => { const e = trFromNow(x.etd); return Math.max(trFromNow(x.std), isNaN(e) ? -Infinity : e) >= 0; })) || null;

barPart('transportTrain', { label: 'Next train', group: 'Travel', icon: 'train', cells: 5,
  fields: [['crs', 'Station', 'railStation'], ['to', 'Only trains calling at (optional)', 'railStation']],
  render(node, part) {
    const text = h('span.bpText');
    node.append(icon('train'), text);
    return (d) => {
      trLookBoard(d, part);
      const tr = trNextTrain(trBoard(d, part));
      node.hidden = !tr;
      if (!tr) return;
      setText(text, tr.std + ' ' + tr.dest + (tr.platform ? ' · P' + tr.platform : '') + ' · ' + trExpected(tr));
      node.dataset.state = trTrainClass(tr);
    };
  },
  tap(part) { const b = trBoard(null, part), tr = trNextTrain(b); if (tr) trTrainSheet(tr, b); } });

barPart('transportFollow', { label: 'The one you follow', group: 'Travel', icon: 'train', cells: 5,
  render(node) {
    const text = h('span.bpText'), pic = icon('train');
    node.append(pic, text);
    return () => {
      const f = trFollows.filter((x) => x.kind !== 'trip').sort((a, b) => a.at - b.at)[0] || trFollows[0];
      node.hidden = !f;
      if (!f) return;
      setIcon(pic, f.kind === 'trip' ? 'car' : f.bus || f.kind === 'bus' ? 'bus' : 'train');
      const mins = Math.round((f.at - f.walk * 60000 - Date.now()) / 60000);
      setText(text, f.kind === 'trip' ? f.name + ': waiting for it to clear' : trFollowWords(f) + (f.platform ? ' · P' + f.platform : '') + (f.left || f.delayed || mins < 0 ? '' : mins ? ' · leave in ' + mins + ' min' : ' · leave now'));
    };
  },
  tap: () => trFollowSheet() });

barPart('transportLines', { label: 'Line status', group: 'Travel', icon: 'train', cells: 4,
  fields: [['lines', 'Lines', 'checks', trLineList], ['showGood', 'Show "Good service" too', 'check']],
  render(node, part) {
    const text = h('span.bpText');
    node.append(icon('train'), text);
    return (d) => {
      trLookLines(d);
      const lines = trLines(d, part), bad = lines.filter((l) => !trSevFine(l.sev)).sort((a, b) => trSevRank(a.sev) - trSevRank(b.sev));
      node.hidden = !lines.length || (!bad.length && !part.showGood);
      setText(text, !bad.length ? trCalm(lines) : bad.length === 1 ? bad[0].name + ': ' + bad[0].status : bad[0].name + ': ' + bad[0].status + ' +' + (bad.length - 1));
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
      const l = trTrips(d, part), r = l.find((x) => x.mins >= 0);
      trLookTrips(l);
      node.hidden = !r;
      if (!r) return;
      setText(text, r.name + ' ' + r.mins + ' min' + (r.leaveBy && r.leaveBy - Date.now() < 3 * 3600000 ? ' · leave ' + trClock(r.leaveBy) : ''));
      node.dataset.state = r.slow && !trTripOld(r) ? 'warn' : 'good';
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
    h('p.sub', null, 'Each traffic check is one "Compute Routes Pro" call: 5,000 a month are free, then about $10 per 1,000. ' + (x.daily ? 'Each trip is checked once a day, and when you tap Calculate.' : 'Checks run every ' + (x.every || 10) + ' minutes, only while a trip shows.') + ' This app stops at ' + (x.googleCap || 4500) + ' a month (' + (x.googleCalls || 0) + ' used this month)' + ((x.googleCap || 4500) <= 5000 ? ', so it stays free.' : ': above 5,000, Google charges for each extra check.'))),
    h('div.trProv', null, h('b', null, 'TomTom (live traffic, no card)'),
    h('ol', null, h('li', null, 'Sign up at ', trLink('https://developer.tomtom.com/user/register', 'developer.tomtom.com'), ' and copy the key from your dashboard.'), h('li', null, 'Paste it below. The free tier is plenty for one panel.')),
    keyRow('tomtom', 'TomTom key', k.tomtom)),
    h('div.trProv', null, h('b', null, 'OpenRouteService (no traffic, no card)'),
    h('ol', null, h('li', null, 'Sign up at ', trLink('https://account.heigit.org/signup', 'openrouteservice.org'), ' and create a key (the free Standard plan).'), h('li', null, 'Paste it below.')),
    keyRow('ors', 'OpenRouteService key', k.ors)),
    setting('provider', 'Use', [['auto', 'The best one with a key'], ['google', 'Google'], ['tomtom', 'TomTom'], ['ors', 'OpenRouteService']], x.choice || 'auto'),
    setting('every', 'Check each trip', [['1440', 'Once a day, and when you tap Calculate'], ['5', 'Every 5 minutes'], ['10', 'Every 10 minutes'], ['15', 'Every 15 minutes'], ['30', 'Every 30 minutes']], x.daily ? 1440 : x.every || 10),
    x.daily ? h('label.field', null, h('span', null, 'Daily check from (empty: the first time you look each day, after 05:00)'), h('input', { type: 'time', value: x.dailyAt || '', onchange: async (e) => { await act('traffic', 'settings', { dailyAt: e.target.value }); connRedraw(); } })) : null,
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

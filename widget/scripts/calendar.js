// Calendar: classic Outlook on this PC (read locally, no sign-in) or a published calendar (ICS) link.
// The companion (service "calendar", companion\Calendar.cs) reads it; meeting links stay on the PC and open there on Join.
// Titles and places are work data: shown on the panel only, never logged, and never put in layouts or packs
// (TILE_SHARE carries only the settings below). "Hide titles" shows "Busy" instead, for screenshots.

const calData = (d) => (d || S.data).calendar || null;
const calTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const calDayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const CAL_JOIN = { teams: 'Teams', zoom: 'Zoom', meet: 'Meet' };
const CAL_REMIND = [['1', '1 minute before'], ['2', '2 minutes before'], ['5', '5 minutes before'], ['10', '10 minutes before'], ['15', '15 minutes before'], ['30', '30 minutes before']];

// Every tile and bar part that shows the calendar shares these: the pop-ups follow them from any page.
const CAL_FIELDS = [['hideTitles', 'Hide titles and places (for screenshots)', 'check'],
  ['remind', 'Reminder', 'select', () => [['', '5 minutes before (usual)'], ...CAL_REMIND]],
  ['noPopups', 'Pop-up before each meeting', 'checkOff'], ['noStart', 'Pop-up when a meeting starts', 'checkOff'],
  ['leftPop', 'Pop-up 5 minutes before a meeting ends, when another follows it', 'check']];
// More a tap on a meeting can offer, set on any calendar tile and shared by them all (calAny).
const CAL_TAPS = [['holdPops', 'Offer to hold pop-ups until a meeting ends', 'check'], ['takeNotes', 'Offer to take notes when you tap a meeting', 'check'], ['travel', 'Offer to say when to leave for a meeting (uses your pinned trips)', 'check']];
// The button that lists your free times, on the agenda and the week strip.
const calHours = (from, to) => () => Array.from({ length: to - from + 1 }, (_, i) => [String(from + i), String(from + i).padStart(2, '0') + ':00']);
const CAL_FREE = [['freeTimes', 'A button that copies your free times', 'check'],
  ['workFrom', 'My day starts at', 'select', () => [['', '09:00 (usual)'], ...calHours(5, 12)()], (t) => !!t.freeTimes], ['workTo', 'My day ends at', 'select', () => [['', '17:00 (usual)'], ...calHours(13, 23)()], (t) => !!t.freeTimes]];

// What a layout pack may carry (plugins.js reads TYPES[type].share): settings only, never titles or the link.
const CAL_SHARE = ['days', 'noAllDay', 'parcels', 'hideTitles', 'remind', 'noPopups', 'noStart', 'leftPop', 'takeNotes', 'travel', 'holdPops', 'freeTimes', 'workFrom', 'workTo'];

const calTitle = (e, hide) => (e.private ? 'Private appointment' : hide && e.parcel ? 'Parcel due' : hide ? (e.busy === 'free' ? 'Free' : 'Busy') : e.title || '(No title)');
const calWhere = (e, hide) => (hide || e.private ? '' : e.where || '');
const calNow = (e, now) => e.start <= now && now < e.end;

// "in 5 min", "in 2 h 10 min", "now, 20 min left".
function calIn(e, now) {
  if (calNow(e, now)) { const left = Math.ceil((e.end - now) / 60000); return 'now, ' + (left >= 60 ? Math.floor(left / 60) + ' h ' + (left % 60) + ' min' : left + ' min') + ' left'; }
  if (e.end <= now) return 'ended at ' + calTime(e.end);
  const m = Math.ceil((e.start - now) / 60000);
  if (m <= 0) return 'now';
  if (m < 60) return 'in ' + m + ' min';
  if (m < 24 * 60) return 'in ' + Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  return calDayName(e.start) + ' ' + calTime(e.start);
}

function calDayName(ms) {
  const today = calDayStart(Date.now()), day = calDayStart(ms), diff = Math.round((day - today) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

// "29 Dec to 4 Jan": a run of days, from the start of its first.
const calRange = (from, days) => { const f = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' }); return days < 2 ? f(from) : f(from) + ' to ' + f(calDayStart(from + (days - 1) * 86400000 + 43200000)); };
const CAL_AHEAD = 15; // days the companion reads, today included (Calendar.cs)

// Back and forward buttons for a tile's header. step: how many days each moves. It goes back to today by itself after 2 minutes.
function calPager(step, name) {
  const p = { off: 0, at: 0 }, last = Math.floor((CAL_AHEAD - 1) / step) * step;
  const go = (by) => { p.off = Math.max(0, Math.min(last, p.off + by)); p.at = Date.now(); update(); };
  const back = press('back', 'Back a ' + name, () => go(-step)), next = press('next', 'Forward a ' + name, () => go(step));
  next.replaceChildren(icon('back')); next.classList.add('calFwd');
  p.node = h('span.calPager', null, back, next);
  p.tick = (ready) => { if (p.off && Date.now() - p.at > 120000) p.off = 0; p.node.hidden = !ready || !last; back.classList.toggle('off', !p.off); next.classList.toggle('off', p.off >= last); };
  return p;
}

const calWhen = (e) => (e.allDay ? 'All day' : calTime(e.start) + ' – ' + calTime(e.end));

// Timed events still to come or going on, in order (all-day events are never "the next meeting").
const calUpcoming = (c, now) => (c && c.events ? c.events.filter((e) => !e.allDay && e.end > now && e.busy !== 'free') : []);

// The one to show as next: the meeting going on, unless another has begun since, or starts within 15 minutes and before
// this one ends. So a long "Focus time" never hides the meeting inside it.
function calPick(list, now) {
  const on = list.filter((e) => calNow(e, now)), current = on[on.length - 1];
  if (!current) return list[0];
  return list.find((e) => e.start > now && e.start - now <= 15 * 60000 && e.start < current.end) || current;
}
// "Free until 14:00", or nothing while a meeting is on.
function calFree(list, now) {
  if (list.some((e) => calNow(e, now))) return '';
  return list[0] && list[0].start < calDayStart(calDayStart(now) + 129600000) ? 'Free until ' + calTime(list[0].start) : 'Free for the rest of today';
}

// Why nothing can be shown, with what to do: { title, text, outlook (show Open Outlook) }.
function calStatus(c) {
  if (!c) return { title: 'Starting...', text: '' };
  if (c.source) return null;
  if (c.error) return { title: 'The calendar could not be read', text: 'It tries again by itself.' };
  if (c.problem && c.outlook === 'running') return { title: 'Outlook could not be read', text: c.problem };
  if (c.problem && c.ics) return { title: 'The calendar link did not work', text: c.problem };
  if (c.outlook === 'closed') return { title: 'Outlook is closed', text: c.newOutlook ? 'This reads classic Outlook. The new Outlook cannot share its calendar with other apps.' : 'Your calendar shows here while classic Outlook is open.', outlook: true };
  if (c.outlook === 'newOnly') return { title: 'Only the new Outlook is here', text: 'It cannot share its calendar with other apps. Add a published calendar (ICS) link instead.', link: true };
  return { title: 'No calendar yet', text: 'Open classic Outlook on this PC, or add a published calendar (ICS) link.', link: true };
}

const calWhy = (c) => (calStatus(c) || { title: '' }).title; // the same, in a few words for a small tile

const calOpenOutlook = () => { act('calendar', 'openOutlook'); toast('Opening Outlook on your PC.'); };
const calJoin = (e) => { act('calendar', 'join', { id: e.id }); toast('Opening ' + (CAL_JOIN[e.join] || 'the meeting') + ' on your PC.'); calRoutineStart(e); };
const calJoinButton = (e) => (e.join ? h('button.pill.calJoin', { onclick: (ev) => { ev.stopPropagation(); calJoin(e); } }, icon('video'), h('span', null, 'Join')) : null);

// Which calendar an event is from, when there are others beside the main one: a dot in that calendar's colour, and its name.
const calFrom = (e) => { const x = e.from && ((calData() || {}).more || []).find((m) => m.from === e.from); return x ? h('i.calFrom', { 'data-from': e.from, title: x.name, 'aria-label': x.name }) : null; };
const calFromName = (e) => { const x = e.from && ((calData() || {}).more || []).find((m) => m.from === e.from); return x ? x.name : ''; };
// Whether any calendar tile or bar part on this panel asks for something.
const calAny = (key) => calHolders().some((t) => t[key]);

/* ---------- Meeting routine: steps that run when Join is tapped, and others when "Meeting over" is ---------- */

// Kept on this screen until "Meeting over" is tapped (or three hours past the end): the meeting's id and end only.
const CAL_ROUTINE_KEY = 'cc-calendar-routine';
let calRoutineNow = (() => { try { return JSON.parse(localStorage.getItem(CAL_ROUTINE_KEY)) || null; } catch (e) { return null; } })();
function calRoutineKeep(x) {
  calRoutineNow = x;
  try { if (x) localStorage.setItem(CAL_ROUTINE_KEY, JSON.stringify(x)); else localStorage.removeItem(CAL_ROUTINE_KEY); } catch (e) { /* storage off: only until a reload */ }
}
const calRoutineTile = () => calHolders().find((t) => (t.joinSteps || []).length || (t.overSteps || []).length);
// The routine to end, while there is one and the tile still has steps for it.
function calRoutineOn() {
  if (calRoutineNow && Date.now() > calRoutineNow.end + 3 * 3600000) calRoutineKeep(null);
  const t = calRoutineNow && calRoutineTile();
  return t && (t.overSteps || []).length ? calRoutineNow : null;
}
// "Play or pause" is one button, so it could start music that was off. It is looked at first: joining only ever pauses
// what plays, and afterwards only what joining paused plays on. Unknown counts as not playing.
const CAL_PLAYS = { 'ytm.toggle': 'ytm', 'media.toggle': 'media' };
async function calRun(steps, before) {
  const plays = [...new Set(steps.filter((s) => s.kind === 'control' && CAL_PLAYS[s.text]).map((s) => CAL_PLAYS[s.text]))], on = {};
  if (plays.length) {
    try {
      const ask = () => api('state?want=' + plays.join(','));
      await ask();
      await new Promise((done) => setTimeout(done, 1300)); // a player nobody was looking at is read again first
      const d = await ask();
      plays.forEach((k) => { on[k] = !!(d && d[k] && d[k].playing); });
    } catch (e) { /* not known: left alone */ }
  }
  const paused = [];
  const go = steps.filter((s) => {
    const k = s.kind === 'control' && CAL_PLAYS[s.text];
    if (!k) return true;
    if (!before) { if (on[k]) paused.push(k); return on[k]; }
    return !on[k] && before.includes(k);
  });
  if (go.length) await act('actions', 'run', { steps: go });
  return paused;
}
async function calRoutineStart(e) {
  const t = calRoutineTile();
  if (!t || (calRoutineNow && calRoutineNow.id === e.id)) return; // joined again: the steps have run
  calRoutineKeep({ id: e.id, end: e.end, paused: [] });
  update();
  const paused = await calRun(t.joinSteps || [], null);
  if (calRoutineNow && calRoutineNow.id === e.id) calRoutineKeep({ ...calRoutineNow, paused });
}
function calRoutineEnd() {
  const t = calRoutineTile(), was = calRoutineNow;
  if (!t || !was) return;
  calRoutineKeep(null);
  update();
  calRun(t.overSteps || [], was.paused || []);
  toast('Meeting over: your steps are running.');
}
const calOverButton = () => (calRoutineOn() ? h('button.pill.calOver', { onclick: (ev) => { ev.stopPropagation(); calRoutineEnd(); } }, icon('check'), h('span', null, 'Meeting over')) : null);

/* ---------- Notes for a meeting ---------- */

// One sticky note for each meeting: made the first time, opened again after that.
async function calNotes(e, hide) {
  if (typeof nbEdit !== 'function') return;
  const no = await dcNotesTrouble(); // discord.js
  if (no) return toast(no);
  const id = 'cal-' + e.id, t = { id: 'calendar', type: 'stickies' };
  closeSheet();
  if (nbNote(id)) return nbEdit(t, id);
  nbEdit(t, { id, text: (hide || e.private ? 'Meeting' : calTitle(e, false)) + '\n' + new Date(e.start).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }) + ', ' + calWhen(e) + '\n\n',
    color: 'blue', size: 'medium', stack: 'WORK', todo: false, items: [], x: 0.05, y: 0.06, z: nbTopZ(), pinned: false, alarm: 0, created: Date.now(), fresh: true }, true);
}

/* ---------- When to leave for a meeting, from a pinned trip (transport.js) ---------- */

// S.config.calTrips: meeting id -> { trip, end }. The meeting's own place is never sent anywhere: only the chosen trip is looked up.
const calTripOf = (e) => ((S.config && S.config.calTrips) || {})[e.id] || null;
const calTripReading = (e) => { const x = calTripOf(e); return x ? (((typeof tfData === 'function' && tfData()) || {}).trips || []).find((r) => r.id === x.trip) || null : null; };
function calTripSet(e, trip) {
  const all = {};
  for (const [id, x] of Object.entries((S.config || {}).calTrips || {})) if (x.end > Date.now() && id !== e.id) all[id] = x; // past ones are tidied away
  if (trip) all[e.id] = { trip, end: e.end };
  if (Object.keys(all).length) S.config.calTrips = all; else delete S.config.calTrips;
  save();
  if (trip) calTripLook(trip, true);
  update();
}
// Asked once a minute at most, and only in the hour and a half before a meeting that has a trip (or as one is chosen).
const calTripAsked = {};
function calTripLook(trip, now) {
  if (!now && Date.now() - (calTripAsked[trip] || 0) < 60000) return;
  calTripAsked[trip] = Date.now();
  api('do', { service: 'traffic', action: 'look', args: { ids: [trip], follow: true } }).then(() => wantNow(['traffic'])).catch(() => {});
}
// { at, mins, name } once the trip has a fresh time, else null.
function calLeave(e) {
  const r = calTripReading(e);
  return r && r.mins >= 0 && r.at && !trTripOld(r) ? { at: e.start - r.mins * 60000, mins: r.mins, name: r.name } : null;
}
function calTripRows(e) {
  const trips = ((typeof tfData === 'function' && tfData()) || {}).trips || [], x = calTripOf(e);
  return [{ heading: 'Travel to this', note: trips.length ? 'Which of your pinned trips takes you there? You are told when to leave' : 'Pin a trip first, in a Trip time tile\'s settings' },
    ...trips.map((r) => ({ title: r.name, sub: r.mins >= 0 && r.at && !trTripOld(r) ? r.mins + ' min now' : '', icon: 'pin', active: !!x && x.trip === r.id, tap: () => { calTripSet(e, r.id); toast('You will be told when to leave for it.'); } })),
    x ? { title: 'I am not travelling', icon: 'remove', tap: () => calTripSet(e, null) } : null].filter(Boolean);
}

/* ---------- Free times, to paste into a message ---------- */

// The gaps of at least `least` minutes in your working hours, today and the next working days: [{ from, to }].
function calGaps(c, opts) {
  const now = opts.now || Date.now(), out = [], quarter = 15 * 60000;
  const busy = (c.events || []).filter((e) => e.busy !== 'free').sort((a, b) => a.start - b.start);
  for (let i = 0, days = 0; i < CAL_AHEAD && days < 5; i++) {
    const day = new Date(calDayStart(now) + i * 86400000 + 43200000);
    if (day.getDay() === 0 || day.getDay() === 6) continue;
    days++;
    let at = new Date(day).setHours(opts.from, 0, 0, 0);
    const end = new Date(day).setHours(opts.to, 0, 0, 0);
    if (at < now) at = Math.ceil(now / quarter) * quarter;
    for (const e of busy) {
      if (e.end <= at || e.start >= end) continue;
      if (e.start - at >= opts.least * 60000) out.push({ from: at, to: Math.min(e.start, end) });
      at = Math.max(at, e.end);
    }
    if (end - at >= opts.least * 60000) out.push({ from: at, to: end });
  }
  return out;
}
// "Wed 31 Dec: 10:00 to 11:30, 14:00 to 17:00", a line for each day.
function calGapText(list) {
  const days = new Map();
  for (const g of list) { const k = calDayStart(g.from); days.set(k, [...(days.get(k) || []), calTime(g.from) + ' to ' + calTime(g.to)]); }
  return [...days].map(([k, times]) => new Date(k).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ': ' + times.join(', ')).join('\r\n');
}
function calFreeSheet(t) {
  const c = calData();
  if (calStatus(c)) return toast(calWhy(c) + '.');
  const pop = popup('My free times'), body = h('div.calFreeList'), off = new Set();
  let least = 30;
  const more = c.more || [], names = [c.source === 'ics' && !more.length ? 'your published calendar' : c.source === 'ics' ? (c.ics ? 'your published calendar' : '') : 'Outlook', ...more.filter((m) => m.readAt).map((m) => m.name)].filter(Boolean);
  const missing = more.filter((m) => !m.readAt).map((m) => m.name);
  const draw = () => {
    const list = calGaps(calData() || c, { from: Number(t.workFrom) || 9, to: Number(t.workTo) || 17, least }), key = (g) => g.from + '-' + g.to;
    const out = [];
    let day = 0;
    for (const g of list) {
      if (calDayStart(g.from) !== day) { day = calDayStart(g.from); out.push(h('div.rowHead', null, h('b', null, calDayName(day)))); }
      const on = !off.has(key(g));
      out.push(h('button.row' + (on ? '.active' : ''), { 'aria-pressed': String(on), onclick: () => { if (on) off.add(key(g)); else off.delete(key(g)); draw(); } }, icon(on ? 'check' : 'add'), h('div', null, h('span', null, calTime(g.from) + ' to ' + calTime(g.to)))));
    }
    const chosen = list.filter((g) => !off.has(key(g)));
    body.replaceChildren(h('div.calFreeTop', null, ...[[30, '30 min or more'], [60, '1 hour or more']].map(([n, l]) => h('button.pill' + (least === n ? '' : '.quiet'), { onclick: () => { least = n; draw(); } }, l)),
      h('button.pill.calFreeCopy', { disabled: !chosen.length, onclick: () => { copyText(calGapText(chosen)); pop.close(); } }, icon('copy'), h('span', null, 'Copy'))),
    h('p.sub', null, 'From ' + names.join(' and ') + (c.stale ? ', as it was at ' + calTime(c.readAt) : '') + '. Only the times are copied, never a title or place.' + (missing.length ? ' ' + missing.join(' and ') + ' could not be read, so check it yourself.' : '')),
    h('div.rows', null, ...(out.length ? out : [h('p', null, 'No free time that long in your working hours in the next five working days.')])));
  };
  pop.body.append(body);
  draw();
}
const calFreeButton = (t) => (t.freeTimes ? h('div.calPager', null, press('copy', 'My free times', () => calFreeSheet(t))) : null);

// t: the tile, for the Add a calendar link button (its settings hold the link).
function calEmpty(s, t) {
  return h('div.calEmpty', null, h('span.calMark', null, '📅'), h('b', null, s.title), s.text ? h('span.sub', null, s.text) : null,
    s.outlook ? h('button.pill.openApp', { onclick: (e) => { e.stopPropagation(); calOpenOutlook(); } }, icon('open'), h('span', null, 'Open Outlook')) : null,
    s.link && t && typeof connTileSettings === 'function' ? h('button.pill.connSetup.noSwipe', { onclick: (e) => { e.stopPropagation(); connTileSettings(t); } }, icon('link'), h('span', null, 'Add a calendar link')) : null);
}

// A note under the list: the copy shown is from before Outlook closed, or a problem with an otherwise working source.
const calNote = (c) => (!c ? '' : c.stale ? 'Outlook is closed: this is from ' + calTime(c.readAt) + '.' : c.problem || '');

// The first row under the heading is the event's status ("In 25 min", "Ended at 14:00"): pass-c.css draws it as a
// label, not a button (the list gets the calSheetList class once drawn). Join goes once the event is over.
async function calSheet(e, hide) {
  await openSheet(calTitle(e, hide), async () => {
    const now = Date.now(), status = calIn(e, now);
    return [
      { heading: calDayName(e.start), note: calWhen(e) },
      { title: status.charAt(0).toUpperCase() + status.slice(1), sub: [calWhere(e, hide), calFromName(e), e.recurring ? 'Repeats' : '', e.busy === 'tentative' ? 'Tentative' : ''].filter(Boolean).join(' · '), icon: 'clock', stay: true },
      e.join && e.end > now ? { title: 'Join on ' + CAL_JOIN[e.join], sub: 'Opens on your PC', icon: 'video', tap: () => calJoin(e) } : null,
      calRoutineOn() ? { title: 'Meeting over', sub: 'Runs the steps you set for it', icon: 'check', tap: calRoutineEnd } : null,
      calAny('holdPops') && calNow(e, now) && typeof holdPopups === 'function' && !holding() ? { title: 'Hold pop-ups until it ends', sub: 'They wait on a list. Calls, alarms and timers still show', icon: 'bell', tap: () => { holdPopups(e.end, 'Until the meeting ends'); toast('Pop-ups wait until ' + calTime(e.end) + '.'); } } : null,
      calAny('takeNotes') && typeof nbEdit === 'function' ? { title: nbNote('cal-' + e.id) ? 'Open your notes' : 'Take notes', sub: 'A sticky note for this meeting, on this PC', icon: 'edit', tap: () => calNotes(e, hide) } : null,
      calAny('travel') && !e.allDay && e.start > now ? { title: calTripOf(e) ? 'Travelling: ' + ((calTripReading(e) || {}).name || 'your trip') : 'I travel to this', sub: calLeave(e) ? 'Leave by ' + calTime(calLeave(e).at) + ', ' + calLeave(e).mins + ' min now' : calTripOf(e) ? 'You are told when to leave' : 'Says when to leave', icon: 'pin', tap: () => { wantNow(['traffic']); openSheet('Travel', async () => calTripRows(e)); } } : null,
      calData() && calData().source === 'outlook' ? { title: 'Open Outlook', sub: 'The calendar, on your PC', icon: 'open', tap: calOpenOutlook } : null
    ].filter(Boolean);
  });
  const list = [...$('sheet').querySelectorAll('.rows')].pop();
  if (list) list.classList.add('calSheetList');
}

// The published-link box, in each calendar tile's settings. The link is kept by the companion, encrypted, not in the layout.
function calLinkForm(t, body) {
  const c = calData() || {};
  const box = h('input', { type: 'password', autocomplete: 'off', placeholder: c.ics ? 'Link saved. Paste a new one to replace it' : 'https://outlook.office365.com/owa/calendar/.../calendar.ics' });
  const save = async (url) => { if (await act('calendar', 'icsLink', { url }) !== undefined) { box.value = ''; toast(url ? 'Calendar link saved.' : 'Calendar link removed.'); } };
  body.append(h('label.field.wide', null,
    h('span', null, 'Published calendar (ICS) link, used when classic Outlook is not open. In Outlook on the web: Settings, Calendar, Shared calendars, Publish a calendar'), box,
    h('div.chips', null, h('button', { onclick: (e) => { e.preventDefault(); if (box.value.trim()) save(box.value.trim()); } }, 'Save link'),
      h('button', { onclick: (e) => { e.preventDefault(); save(''); } }, 'Remove'))));
  calMoreForm(body);
}

// Other calendars beside the main one (home beside work): a name and a private link each, up to three.
function calMoreForm(body) {
  const box = h('div.field.wide.calMoreForm');
  const draw = () => {
    const list = (calData() || {}).more || [];
    const name = h('input', { type: 'text', maxLength: 24, placeholder: 'Name, like Home', 'aria-label': 'Calendar name', autocomplete: 'off' });
    const link = h('input', { type: 'password', placeholder: 'Its private iCal (ICS) link', 'aria-label': 'Calendar link', autocomplete: 'off' });
    const later = () => setTimeout(() => { if (box.isConnected) draw(); }, 2500);
    const add = async (e) => { e.preventDefault(); if (await act('calendar', 'addMore', { name: name.value, url: link.value.trim() }) !== undefined) { name.value = link.value = ''; toast('Calendar added.'); later(); } };
    box.replaceChildren(h('span', null, 'Other calendars to show beside it. In Google Calendar: Settings, the calendar, Integrate calendar, Secret address in iCal format. Anyone with that link can read the calendar, so it is kept encrypted on this PC and never shown again'),
      ...list.map((m) => h('div.waLinkRow', null, h('i.calFrom', { 'data-from': m.from }), h('span', null, m.name), h('span.sub', null, m.problem || ''),
        h('button', { onclick: async (e) => { e.preventDefault(); if (await act('calendar', 'dropMore', { id: m.id }) !== undefined) { toast(m.name + ' is removed.'); later(); } } }, 'Remove'))),
      ...(list.length < 3 ? [name, link, h('div.chips', null, h('button', { onclick: add }, 'Add calendar'))] : []));
  };
  draw();
  body.append(box);
}

// Draws only when what is shown has changed (once a minute for countdowns). While the list is Outlook's last copy
// (Outlook closed since), an Open Outlook button follows it.
function calDraw(body, value, make) {
  const c = calData(), stale = !!(c && c.stale && c.outlook === 'closed');
  const next = JSON.stringify([value, stale, Math.floor(Date.now() / 60000)]);
  if (body.calKey === next) return;
  body.calKey = next;
  const at = body.scrollTop;
  body.replaceChildren(...make().filter(Boolean),
    ...(stale ? [h('button.pill.openApp.calReopen', { onclick: (e) => { e.stopPropagation(); calOpenOutlook(); } }, icon('open'), h('span', null, 'Open Outlook'))] : []));
  body.scrollTop = at;
  return true;
}

// The agenda shows whole rows only: finished meetings give way first, then rows that would be cut at the bottom are
// hidden, and a "+N more" button in the header (top) opens them in a sheet. In the header it takes no row of its own, so the list fills to the bottom.
// Measured after layout; a tile with no size yet is left as drawn.
function calFit(body, hide, top) {
  requestAnimationFrame(() => {
    const old = top.querySelector('.calMore');
    if (old) old.remove();
    const kids = [...body.children], rows = kids.filter((n) => n.matches('.calRow, .calDay'));
    const tail = kids.filter((n) => !rows.includes(n));
    rows.forEach((n) => { n.hidden = false; });
    const box = body.getBoundingClientRect();
    if (!box.height || !rows.length || rows[rows.length - 1].getBoundingClientRect().bottom <= box.bottom + 1) return;
    // Room for Open Outlook when it follows the list.
    const limit = box.bottom + 1 - tail.reduce((sum, n) => sum + n.offsetHeight + 6, 0);
    const last = rows[rows.length - 1], over = () => last.getBoundingClientRect().bottom > limit;
    for (const n of rows) { if (!over()) break; if (n !== last && n.matches('.past')) n.hidden = true; }
    rows.forEach((n, i) => { const next = rows.slice(i + 1).find((x) => !x.hidden || x.matches('.calDay')); if (n.matches('.calDay') && !(next && next.calEvent)) n.hidden = true; });
    const left = rows.filter((n) => !n.hidden);
    let cut = left.findIndex((n) => n.getBoundingClientRect().bottom > limit);
    if (cut < 0) cut = left.length;
    if (cut < 1) cut = 1; // always keep the first row
    while (cut > 1 && left[cut - 1].matches('.calDay')) cut--; // never leave a day heading with no row under it
    left.slice(cut).forEach((n) => { n.hidden = true; });
    const rest = rows.filter((n) => n.hidden && n.calEvent).map((n) => n.calEvent);
    if (!rest.length) return;
    top.append(h('button.calMore', { onclick: () => openSheet('More events', async () => rest.map((e) => ({
      title: calTitle(e, hide), sub: [calDayName(e.start), calWhen(e)].filter(Boolean).join(' · '), icon: e.parcel ? 'parcel' : e.join ? 'video' : 'calendar', tap: () => (e.parcel ? calParcelOpen(e.parcel) : calSheet(e, hide)) }))) },
    '+' + rest.length + ' more'));
  });
}

/* ---------- Parcels due, in the agenda (a switch, off until picked) ---------- */

// The day a parcel is due, from the carrier's own words, or 0 when they do not name one clearly. "Tomorrow" and "Friday" count
// from the day they were read: p.seen, or for words that are the parcel's own news, when that news came (p.updated). A date
// stands by itself, so long as the month is in words: 4/1 could be either way round.
const CAL_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], CAL_WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
function calParcelDay(p, now) {
  const words = String((p && p.eta) || '').toLowerCase().trim();
  if (!words || p.stage === 'delivered') return 0;
  const plus = (ms, n) => { const d = new Date(calDayStart(ms)); d.setDate(d.getDate() + n); return d.getTime(); };
  const iso = /\b(\d{4})-(\d\d)-(\d\d)\b/.exec(words);
  if (iso) return new Date(+iso[1], iso[2] - 1, +iso[3]).getTime();
  const months = words.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/g) || [];
  if (months.length) {
    const m = months.length === 1 && !/\d\s*(-|\u2013|to|and|or)\s*(\d|[a-z]{3,9}\s+\d)/.test(words.replace(/\d{1,2}(:\d\d)?\s*([ap]m)?\s*(-|\u2013|to)\s*\d{1,2}(:\d\d|\s*[ap]m)(\s*[ap]m)?/g, '')) && /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3})[a-z]*|\b([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(words.replace(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s*/g, ''));
    const month = m ? CAL_MONTHS.indexOf(m[2] || m[3]) : -1, day = m ? +(m[1] || m[4]) : 0;
    if (month < 0 || day < 1 || day > 31) return 0;
    // The year is not said: the one that puts it nearest to today.
    const y = new Date(now).getFullYear(), at = [y - 1, y, y + 1].map((x) => new Date(x, month, day)).filter((d) => d.getMonth() === month);
    return at.length ? at.reduce((a, b) => (Math.abs(a - now) <= Math.abs(b - now) ? a : b)).getTime() : 0;
  }
  const read = p.seen || (String(p.headline || '').toLowerCase().includes(words) ? p.updated : 0);
  if (!read || /\b(-|or|to|between)\s+(today|tomorrow|sun|mon|tue|wed|thu|fri|sat)/.test(words)) return 0;
  if (/\b(today|tonight)\b/.test(words)) return /\btomorrow\b/.test(words) ? 0 : plus(read, 0);
  if (/\btomorrow\b/.test(words)) return plus(read, 1);
  const days = CAL_WEEKDAYS.map((d, i) => (new RegExp('\\b' + d + '(day|sday|nesday|rsday|urday)?\\b').test(words) ? i : -1)).filter((i) => i >= 0);
  return days.length === 1 && !/\bnext\b/.test(words) ? plus(read, (days[0] - new Date(read).getDay() + 7) % 7) : 0;
}
// Rows for the agenda, made like all-day events. A tracking code is never part of one, even where it is the parcel's name.
function calParcels(d, now) {
  const all = (d.parcels && d.parcels.parcels) || [];
  return all.map((p) => {
    const at = calParcelDay(p, now), name = p.title && !(p.tracking && p.title.replace(/\s/g, '').toLowerCase().includes(String(p.tracking).replace(/\s/g, '').toLowerCase())) ? String(p.title).slice(0, 80) : '';
    return at && { id: 'parcel:' + p.key, parcel: p.key, title: 'Parcel due' + (name ? ': ' + name : ''), start: at, end: calDayStart(at + 129600000), allDay: true, busy: 'free' };
  }).filter(Boolean);
}
function calParcelOpen(key) {
  const p = ((S.data.parcels || {}).parcels || []).find((x) => x.key === key);
  if (p) parcelSheet(p); else toast('This parcel is no longer on the list.');
}

/* ---------- Agenda: today and the next few days ---------- */

TYPES.calendar = {
  fields: [['label', 'Title', 'text'], ['days', 'Days to show', 'select', () => [['', 'Today and the next 2 days'], ['1', 'Today'], ['2', 'Today and tomorrow'], ['5', '5 days'], ['7', 'A week'], ['14', 'Two weeks']]],
    ['noAllDay', 'Leave out all-day events', 'check'], ['parcels', 'Show parcels that are due', 'check'], ...CAL_FIELDS, ...CAL_TAPS, ...CAL_FREE],
  form: calLinkForm,
  share: CAL_SHARE,
  compact: { label: 'Agenda', icon: 'calendar', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const c = calData(d), n = calUpcoming(c, Date.now()).filter((e) => e.start < calDayStart(Date.now()) + 86400000).length; return !c || !c.source ? calWhy(c) : n ? n + ' more today' : 'Nothing more today'; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.calBody'), note = h('span.sub.calNote');
    node.classList.add('calTile');
    // A narrow agenda keeps time and title on each row and leaves out the until/where line (pass-c.css).
    node.classList.toggle('narrow', spot.w <= 3);
    const span = Number(t.days) || 3, pager = spot.w >= 5 && spot.h >= 3 ? calPager(span, span === 1 ? 'day' : span === 7 ? 'week' : span + ' days') : null;
    const top = h('div.top', null, icon('calendar'), h('b', null, t.label || 'Agenda'), sub, spot.w >= 5 ? calFreeButton(t) : null, pager && pager.node);
    node.append(top, body, note);
    return (d) => {
      const c = calData(d), now = Date.now(), status = calStatus(c);
      if (pager) pager.tick(!status);
      const off = pager ? pager.off : 0, days = Math.min(span, CAL_AHEAD - off), from = calDayStart(calDayStart(now) + off * 86400000 + 43200000), until = calDayStart(from + days * 86400000 + 43200000);
      const list = status ? [] : c.events.filter((e) => e.end > from && e.start < until && !(t.noAllDay && e.allDay));
      if (t.parcels && !status) { // the parcels are read only while this is on and the tile shows
        const due = calParcels(d, now).filter((e) => e.end > from && e.start < until), day = (e) => Math.max(calDayStart(e.start), from);
        if (due.length) list.push(...due), list.sort((a, b) => day(a) - day(b) || !!b.allDay - !!a.allDay || !!a.parcel - !!b.parcel || a.start - b.start);
      }
      setText(sub, status ? '' : off ? calRange(from, days) : c.source === 'ics' ? 'Published calendar' : 'Outlook');
      setText(note, calNote(c));
      const drawn = calDraw(body, [status, list, t.hideTitles, off], () => {
        if (status) return [calEmpty(status, t)];
        if (!list.length) return [h('div.calEmpty', null, h('span.calMark', null, '☕'), h('b', null, 'Nothing on'), h('span.sub', null, off ? 'No events ' + (days > 1 ? 'from ' : 'on ') + calRange(from, days) + '.' : days === 1 ? 'No more events today.' : 'No events in the next ' + days + ' days.'))];
        const out = [];
        let day = null;
        for (const e of list) {
          const dayOf = Math.max(calDayStart(e.start), from);
          if (dayOf !== day) { day = dayOf; out.push(h('div.calDay', null, calDayName(dayOf))); }
          const state = calNow(e, now) ? '.now' : e.end <= now ? '.past' : '';
          out.push(Object.assign(h('button.calRow' + state, { 'data-busy': e.busy, onclick: () => (e.parcel ? calParcelOpen(e.parcel) : calSheet(e, t.hideTitles)) },
            h('span.calWhen', null, e.parcel ? icon('parcel') : e.allDay ? 'All day' : calTime(e.start)),
            h('div', null, h('b', null, calFrom(e), calTitle(e, t.hideTitles)), h('span.sub', null, [e.allDay ? '' : calTime(e.end) === calTime(e.start) ? '' : 'until ' + calTime(e.end), calWhere(e, t.hideTitles)].filter(Boolean).join(' · '))),
            e.end > now ? calJoinButton(e) : null), { calEvent: e }));
        }
        return out;
      });
      if (drawn) calFit(body, t.hideTitles, top);
    };
  }
};

/* ---------- The next meeting, with a countdown and Join ---------- */

TYPES.calendarNext = {
  fields: [['label', 'Title', 'text'], ['free', 'Say when you are free until', 'check'], ...CAL_FIELDS, ...CAL_TAPS,
    ['joinSteps', 'When I tap Join, also (pauses music only if it is playing)', 'steps'], ['overSteps', 'When I tap Meeting over (a button that shows once you have joined)', 'steps']],
  form: calLinkForm,
  share: [...CAL_SHARE, 'free'],
  // 3 by 2 has room for the countdown, the title and Join, without the heading.
  compact: { label: 'Next meeting', icon: 'calendar', when: (s) => s.w <= 3 && s.h <= 2 && !(s.w === 3 && s.h === 2),
    summary: (d) => { const c = calData(d), now = Date.now(), n = calPick(calUpcoming(c, now), now); return calWhy(c) || (n ? calIn(n, now) : 'No more meetings'); } },
  build(t, node, spot) {
    const body = h('div.calNext');
    node.classList.add('calTile', 'calNextTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    const small = spot.w === 3 && spot.h === 2, more = spot.h >= 5 ? Math.floor((spot.h * 88 - 300) / 70) : 0;
    node.classList.toggle('small', small);
    const free = h('span.sub');
    if (!small) node.append(h('div.top', null, icon('calendar'), h('b', null, t.label || 'Next meeting'), t.free ? free : null));
    node.append(body);
    return (d) => {
      const c = calData(d), now = Date.now(), status = calStatus(c);
      const all = status ? [] : calUpcoming(c, now), e = calPick(all, now), then = all.filter((n) => n !== e && n.start >= e.start), after = then[0];
      if (t.free) setText(free, status ? '' : calFree(all, now));
      const over = !status && calRoutineOn(), leave = e && t.travel && !calNow(e, now) ? calLeave(e) : null;
      calDraw(body, [status, e, then.slice(0, Math.max(1, more)), t.hideTitles, e && calIn(e, now), over && over.id, leave], () => {
        if (status) return [calEmpty(status, t)];
        if (!e) return [over ? calOverButton() : null, h('div.calEmpty', null, h('span.calMark', null, '☕'), h('b', null, 'No more meetings'), h('span.sub', null, 'Nothing in the next two weeks.'))];
        const soon = e.start - now < 15 * 60000;
        return [
          h('b.calCount' + (calNow(e, now) ? '.now' : soon ? '.soon' : ''), null, calIn(e, now)),
          h('button.calWhat', { onclick: () => calSheet(e, t.hideTitles) }, h('b', null, calFrom(e), calTitle(e, t.hideTitles)),
            h('span.sub', null, [leave ? 'Leave by ' + calTime(leave.at) : '', calDayName(e.start) === 'Today' ? '' : calDayName(e.start), calWhen(e), calWhere(e, t.hideTitles)].filter(Boolean).join(' · '))),
          // Once joined there is one thing left to do, so on a small tile it takes Join's place.
          over ? h('div.calBoth', null, small ? null : calJoinButton(e), calOverButton()) : calJoinButton(e),
          // A tall tile lists what follows; the others name the one after.
          more && after ? h('div.calThen', null, h('span.sub', null, 'Then'), ...then.slice(0, more).map((n) => h('button.calRow', { 'data-busy': n.busy, onclick: () => calSheet(n, t.hideTitles) },
            h('span.calWhen', null, calTime(n.start)), h('div', null, h('b', null, calTitle(n, t.hideTitles)), h('span.sub', null, calDayName(n.start))))))
          : after && !small ? h('span.sub.calAfter', null, 'Then ' + calTime(after.start) + (t.hideTitles || after.private ? '' : ': ' + calTitle(after, false))) : null
        ];
      });
    };
  }
};

/* ---------- Week strip: the next seven days ---------- */

TYPES.calendarWeek = {
  fields: [['label', 'Title', 'text'], ...CAL_FIELDS, ...CAL_TAPS, ...CAL_FREE],
  form: calLinkForm,
  share: CAL_SHARE,
  compact: { label: 'Week', icon: 'calendar', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const c = calData(d); if (!c || !c.source) return calWhy(c); const end = calDayStart(Date.now()) + 7 * 86400000; return c.events.filter((e) => e.start < end && e.end > Date.now()).length + ' this week'; } },
  build(t, node, spot) {
    const body = h('div.calWeek');
    // A two-row strip has no room for event names: each day shows a dot per event and the count instead.
    const dots = spot.h <= 2;
    node.classList.add('calTile', 'calWeekTile');
    node.classList.toggle('dots', dots);
    const range = h('span.sub'), pager = calPager(7, 'week'), title = h('b'), name = t.label || 'Next 7 days';
    node.append(h('div.top', null, icon('calendar'), title, range, spot.w >= 6 ? calFreeButton(t) : null, pager.node), body);
    return (d) => {
      const c = calData(d), now = Date.now(), status = calStatus(c);
      pager.tick(!status);
      const today = calDayStart(calDayStart(now) + pager.off * 86400000 + 43200000);
      // The dates go beside the name where there is room, and in its place on a narrow strip showing the second week.
      setText(title, pager.off && spot.w < 8 ? calRange(today, 7) : name);
      setText(range, status || spot.w < 8 ? '' : calRange(today, 7));
      // Events that fit a column: each one is a time line over a title of up to two lines.
      const per = Math.max(1, Math.floor((spot.h * 88 - 150) / 56));
      const chip = (e) => h('span.calChip' + (e.end <= now ? '.past' : calNow(e, now) ? '.now' : ''), { 'data-busy': e.busy },
        e.allDay ? null : h('i.calChipAt', null, calTime(e.start)), h('span', null, calFrom(e), calTitle(e, t.hideTitles)));
      // What a column has room for, the meeting to join first. Finished ones give way first, and the order stays.
      const fits = (list, live) => {
        const rest = list.filter((e) => e !== live), n = per - (live ? 1 : 0);
        const keep = new Set([...rest.filter((e) => e.end > now), ...rest.filter((e) => e.end <= now).reverse()].slice(0, n));
        return [...(live ? [live] : []), ...rest.filter((e) => keep.has(e))];
      };
      const dotRow = (list) => h('span.calDots', null, ...list.slice(0, 3).map((e) => h('i.calDot' + (e.end <= now ? '.past' : ''), { 'data-busy': e.busy })),
        list.length > 3 ? h('span.sub', null, '+' + (list.length - 3)) : null);
      calDraw(body, [status, status ? null : c.events, t.hideTitles, pager.off], () => {
        if (status) return [calEmpty(status, t)];
        return Array.from({ length: 7 }, (_, i) => {
          // Noon, so a day that changes the clocks still lands on its own date.
          const start = calDayStart(today + i * 86400000 + 43200000), end = calDayStart(start + 86400000 + 43200000);
          const list = c.events.filter((e) => e.start < end && e.end > start);
          const date = new Date(start);
          // Join, beside the date, for the meeting going on or about to start (columns wide enough for it).
          const live = spot.w < 7 ? null : list.find((e) => e.join && !e.allDay && e.start - now < 10 * 60000 && e.end > now);
          const join = live && calJoinButton(live);
          if (join) { join.classList.add('calColJoin'); join.setAttribute('aria-label', 'Join ' + calTitle(live, t.hideTitles)); }
          return h('button.calCol' + (start === calDayStart(now) ? '.today' : ''), { onclick: () => !list.length ? toast('Nothing on ' + (start === calDayStart(now) ? 'today' : date.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })) + '.') : openSheet(calDayName(start), async () => list.map((e) => ({
            title: calTitle(e, t.hideTitles), sub: [calWhen(e), calWhere(e, t.hideTitles)].filter(Boolean).join(' · '), icon: e.join ? 'video' : 'calendar', tap: () => calSheet(e, t.hideTitles) }))) },
            h('span.calDow', null, date.toLocaleDateString([], { weekday: 'short' })), h('b.calDate', null, String(date.getDate())),
            ...(dots ? [list.length ? dotRow(list) : null] : fits(list, live).map(chip)),
            !dots && list.length > per ? h('span.sub.calMoreN', null, '+' + (list.length - per) + ' more') : null, join,
            list.length ? null : h('span.sub.calFree', null, 'Free'));
        });
      });
    };
  }
};

/* ---------- Reminders: a pop-up before each meeting and when it starts ---------- */

// Sounds for them, under Sounds > Calendar. The reminder plays "Meeting tone" until another sound is chosen.
SOUND_KINDS.push(['calendar', 'Meetings', 'Calendar']);
SOUND_PARTS.calendar = [['soon', 'Reminder before a meeting'], ['start', 'Meeting starting now']];
SOUND_DEFAULTS.calendar_soon = SOUND_CHOICES.some(([id]) => id === 'meeting') ? 'meeting' : 'chime';

// Each meeting pops up once per screen, even after the panel reloads (kept for two days, by meeting id and start only).
const CAL_SEEN_KEY = 'cc-calendar-seen';
const calSeen = (() => { try { return JSON.parse(localStorage.getItem(CAL_SEEN_KEY) || '{}'); } catch (e) { return {}; } })();
function calMark(key) {
  const now = Date.now();
  calSeen[key] = now;
  for (const [k, at] of Object.entries(calSeen)) if (now - at > 2 * 86400000) delete calSeen[k];
  try { localStorage.setItem(CAL_SEEN_KEY, JSON.stringify(calSeen)); } catch (e) { /* storage full or off: pop-ups may repeat after a reload */ }
}

// The tiles and bar parts on this panel whose settings the pop-ups follow.
function calHolders() {
  const found = [];
  const walk = (t) => { if (/^calendar/.test(t.type)) found.push(t); (t.tiles || []).forEach(walk); };
  ((panel() && panel().tiles) || []).forEach(walk);
  if (typeof barParts === 'function') found.push(...barParts().filter((p) => p.kind === 'calendar'));
  return found;
}

const calAlerts = [], calAgain = {}; // calAgain: meeting id -> when to remind again (until the panel reloads)
function calNextAlert() {
  if (document.querySelector('.calAlert')) return;
  const a = calAlerts.shift();
  if (!a) return;
  if (alertMuted('calendar')) return calNextAlert(); // muted from a pop-up's Mute
  const e = a.event, now = Date.now();
  if (a.card) return calCardAlert(a, now);
  const box = h('div.spAlert.small.noSwipe.calAlert', { style: { '--team': a.start ? '#30a46c' : '#3b82f6' } });
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => { box.remove(); calNextAlert(); }, 350); };
  box.append(h('div.calAlertRow', null,
    h('button.saCard', { onclick: () => { close(); calSheet(e, a.hide); } }, h('span.saFx', null, a.start ? '🟢' : '📅'),
      h('div.saText', null, h('b.saWord', null, a.start ? 'STARTING NOW' : 'MEETING ' + calIn(e, now).toUpperCase()), h('span.saLine', null, calTitle(e, a.hide)),
        h('span.sub', null, [calWhen(e), calWhere(e, a.hide)].filter(Boolean).join(' · ')))),
    // A later reminder: five more minutes when there is time for it, otherwise a minute before the start.
    !a.start && e.start - now > 100000 ? h('button.pill.quiet.calSnooze', { onclick: () => { calAgain[e.id] = e.start - now > 7 * 60000 ? now + 300000 : e.start - 60000; close(); toast('It reminds you again at ' + calTime(calAgain[e.id]) + '.'); } },
      e.start - now > 7 * 60000 ? 'Snooze 5 min' : 'Again 1 min before') : null,
    e.join ? h('button.pill.calJoin.big', { onclick: () => { close(); calJoin(e); } }, icon('video'), h('span', null, 'Join')) : null));
  alertControls(box, close, 'calendar');
  $('stage').append(box);
  alertSound('calendar', (a.start ? 'start:' : 'soon:') + e.id);
  alertLater(box, close, a.start ? 15000 : 20000);
}

// The other calendar pop-ups: a meeting running out, one that has ended, and time to leave. a.card: { mark, color, word, line, sub, buttons(close) }.
function calCardAlert(a) {
  const box = h('div.spAlert.small.noSwipe.calAlert', { style: { '--team': a.card.color } });
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => { box.remove(); calNextAlert(); }, 350); };
  box.append(h('div.calAlertRow', null, h('button.saCard', { onclick: () => { close(); calSheet(a.event, a.hide); } }, h('span.saFx', null, a.card.mark),
    h('div.saText', null, h('b.saWord', null, a.card.word), h('span.saLine', null, a.card.line), a.card.sub ? h('span.sub', null, a.card.sub) : null)), ...a.card.buttons(close).filter(Boolean)));
  alertControls(box, close, 'calendar');
  $('stage').append(box);
  if (a.card.sound) alertSound('calendar', a.card.sound);
  alertLater(box, close, 20000);
}
const calAlertButton = (ic, word, tap) => h('button.pill.calJoin.big', { onclick: tap }, icon(ic), h('span', null, word));

function calCheckMore(c, holders, hide, now) {
  const timed = c.events.filter((e) => !e.allDay && e.busy !== 'free');
  // Five minutes left, only when something follows within a quarter of an hour. No sound.
  if (holders.some((t) => t.leftPop)) for (const e of timed) {
    const left = e.end - now, key = 'left:' + e.id;
    if (e.start > now || left > 5 * 60000 || left < 2 * 60000 || calSeen[key]) continue;
    const next = timed.find((n) => n.id !== e.id && n.start >= e.end - 60000 && n.start <= e.end + 15 * 60000);
    calMark(key);
    if (next) calAlerts.push({ event: next, hide, card: { mark: '⏳', color: '#f5a524', word: Math.round(left / 60000) + ' MINUTES LEFT', line: 'Next: ' + calTitle(next, hide), sub: 'Starts at ' + calTime(next.start),
      buttons: (close) => [next.join ? calAlertButton('video', 'Join next', () => { close(); calJoin(next); }) : null] } });
  }
  // The meeting that was joined has reached its end: the steps for that wait for a tap, as meetings overrun.
  const on = calRoutineOn();
  if (on && now >= on.end && now < on.end + 10 * 60000 && !calSeen['over:' + on.id]) {
    calMark('over:' + on.id);
    const e = c.events.find((x) => x.id === on.id);
    if (e) calAlerts.push({ event: e, hide, card: { mark: '🏁', color: '#30a46c', word: 'MEETING OVER?', line: calTitle(e, hide), sub: 'It was due to end at ' + calTime(e.end),
      buttons: (close) => [calAlertButton('check', 'Meeting over', () => { close(); calRoutineEnd(); })] } });
  }
  // Time to leave, for a meeting with a trip.
  if (holders.some((t) => t.travel)) for (const e of timed) {
    if (!calTripOf(e) || e.start < now || e.start - now > 150 * 60000) continue;
    calTripLook(calTripOf(e).trip);
    const go = calLeave(e), key = 'leave:' + e.id;
    if (!go || calSeen[key] || now < go.at - 5 * 60000) continue;
    calMark(key);
    const mins = Math.round((go.at - now) / 60000);
    calAlerts.push({ event: e, hide, card: { mark: '🚗', color: '#30a46c', word: mins > 0 ? 'LEAVE IN ' + mins + ' MIN' : 'TIME TO LEAVE', line: calTitle(e, hide), sub: go.name + ': ' + go.mins + ' min now. It starts at ' + calTime(e.start), sound: 'soon:' + e.id, buttons: () => [] } });
  }
}

function checkCalendar() {
  // A copy of the widget that is not on a screen leaves reminders to the one that is (before marking them seen).
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const holders = calHolders();
  if (!holders.length) return;
  const c = calData();
  if (!c || !c.events || !c.source) return;
  const now = Date.now();
  const soonOn = holders.filter((t) => !t.noPopups), startOn = holders.some((t) => !t.noStart);
  const remind = soonOn.length ? Math.max(...soonOn.map((t) => Number(t.remind) || 5)) : 0;
  const hide = holders.some((t) => t.hideTitles); // the safer choice when tiles disagree
  for (const e of c.events) {
    if (e.allDay || e.busy === 'free') continue;
    const lead = e.start - now, soonKey = 'soon:' + e.id, startKey = 'start:' + e.id;
    if (remind && lead > 30000 && lead <= remind * 60000 && !calSeen[soonKey]) {
      calMark(soonKey);
      calAlerts.push({ event: e, hide });
    }
    if (calAgain[e.id] && now >= calAgain[e.id]) { delete calAgain[e.id]; if (lead > 30000) calAlerts.push({ event: e, hide }); }
    if (startOn && lead <= 30000 && lead > -120000 && !calSeen[startKey]) {
      calMark(startKey);
      calMark(soonKey); // a reminder that has not shown yet is too late now
      calAlerts.push({ event: e, start: true, hide });
    }
  }
  calCheckMore(c, holders, hide, now);
  calAlerts.splice(0, Math.max(0, calAlerts.length - 4));
  calNextAlert();
}

setInterval(() => { try { if (S.config && S.data) checkCalendar(); } catch (e) { console.error(e); } }, 5000);

/* ---------- Add ---------- */

CATALOG_GROUPS.push(['Calendar', 'Your Outlook calendar: classic Outlook open on this PC, or a published calendar (ICS) link. No sign-in']);
CATALOG.push(
  ['Calendar', 'Agenda', 'calendar', { type: 'calendar', w: 6, h: 6 }],
  ['Calendar', 'Next meeting', 'calendar', { type: 'calendarNext', free: true, w: 6, h: 3 }],
  ['Calendar', 'Week strip', 'calendar', { type: 'calendarWeek', w: 14, h: 4 }]);

/* ---------- Top bar part (bar.js): the next meeting with its countdown ---------- */

barPart('calendar', { label: 'Next meeting', group: 'Calendar', icon: 'calendar', cells: 5, fields: CAL_FIELDS,
  render(node, part) {
    const text = h('span.bpText'), join = h('button.round.bpJoin', { hidden: true, 'aria-label': 'Join' }, icon('video'));
    node.append(icon('calendar'), text, join);
    let shown = null;
    join.onclick = (ev) => { ev.stopPropagation(); if (shown) calJoin(shown); };
    return (d) => {
      const now = Date.now(), e = calPick(calUpcoming(calData(d), now), now);
      // Shown for the rest of today's meetings and anything in the next 12 hours.
      const show = e && (e.start < calDayStart(now) + 86400000 || e.start - now < 12 * 3600000);
      node.hidden = !show;
      shown = show ? e : null;
      if (!show) return;
      setText(text, (part.hideTitles || e.private ? calTime(e.start) : calTitle(e, false)) + ' · ' + calIn(e, now));
      node.classList.toggle('calSoon', e.start - now < 10 * 60000);
      join.hidden = !(e.join && e.start - now < 15 * 60000);
    };
  },
  tap(part) { const now = Date.now(), e = calPick(calUpcoming(calData(), now), now); if (e) calSheet(e, part.hideTitles); } });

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
  ['noPopups', 'Pop-up before each meeting', 'checkOff'], ['noStart', 'Pop-up when a meeting starts', 'checkOff']];

// What a layout pack may carry (plugins.js reads TYPES[type].share): settings only, never titles or the link.
const CAL_SHARE = ['days', 'noAllDay', 'hideTitles', 'remind', 'noPopups', 'noStart'];

const calTitle = (e, hide) => (e.private ? 'Private appointment' : hide ? (e.busy === 'free' ? 'Free' : 'Busy') : e.title || '(No title)');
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

const calWhen = (e) => (e.allDay ? 'All day' : calTime(e.start) + ' – ' + calTime(e.end));

// Timed events still to come or going on, in order (all-day events are never "the next meeting").
const calUpcoming = (c, now) => (c && c.events ? c.events.filter((e) => !e.allDay && e.end > now && e.busy !== 'free') : []);

// Why nothing can be shown, with what to do: { title, text, outlook (show Open Outlook) }.
function calStatus(c) {
  if (!c) return { title: 'Starting...', text: '' };
  if (c.source) return null;
  if (c.problem && c.outlook === 'running') return { title: 'Outlook could not be read', text: c.problem };
  if (c.problem && c.ics) return { title: 'The calendar link did not work', text: c.problem };
  if (c.outlook === 'closed') return { title: 'Outlook is closed', text: c.newOutlook ? 'This reads classic Outlook. The new Outlook cannot share its calendar with other apps.' : 'Your calendar shows here while classic Outlook is open.', outlook: true };
  if (c.outlook === 'newOnly') return { title: 'Only the new Outlook is here', text: 'It cannot share its calendar with other apps. Add a published calendar (ICS) link instead.', link: true };
  return { title: 'No calendar yet', text: 'Open classic Outlook on this PC, or add a published calendar (ICS) link.', link: true };
}

const calOpenOutlook = () => { act('calendar', 'openOutlook'); toast('Opening Outlook on your PC.'); };
const calJoin = (e) => { act('calendar', 'join', { id: e.id }); toast('Opening ' + (CAL_JOIN[e.join] || 'the meeting') + ' on your PC.'); };
const calJoinButton = (e) => (e.join ? h('button.pill.calJoin', { onclick: (ev) => { ev.stopPropagation(); calJoin(e); } }, icon('video'), h('span', null, 'Join')) : null);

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
      { title: status.charAt(0).toUpperCase() + status.slice(1), sub: [calWhere(e, hide), e.recurring ? 'Repeats' : '', e.busy === 'tentative' ? 'Tentative' : ''].filter(Boolean).join(' · '), icon: 'clock', stay: true },
      e.join && e.end > now ? { title: 'Join on ' + CAL_JOIN[e.join], sub: 'Opens on your PC', icon: 'video', tap: () => calJoin(e) } : null,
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

// The agenda shows whole rows only: rows that would be cut at the bottom are hidden and a "+N more" button in the
// header (top) opens the rest in a sheet. In the header it takes no row of its own, so the list fills to the bottom.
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
    let cut = rows.findIndex((n) => n.getBoundingClientRect().bottom > limit);
    if (cut < 1) cut = 1; // always keep the first row
    while (cut > 1 && rows[cut - 1].matches('.calDay')) cut--; // never leave a day heading with no row under it
    const rest = rows.slice(cut).filter((n) => n.calEvent).map((n) => n.calEvent);
    rows.slice(cut).forEach((n) => { n.hidden = true; });
    if (!rest.length) return;
    top.append(h('button.calMore', { onclick: () => openSheet('More events', async () => rest.map((e) => ({
      title: calTitle(e, hide), sub: [calDayName(e.start), calWhen(e)].filter(Boolean).join(' · '), icon: e.join ? 'video' : 'calendar', tap: () => calSheet(e, hide) }))) },
    '+' + rest.length + ' more'));
  });
}

/* ---------- Agenda: today and the next few days ---------- */

TYPES.calendar = {
  fields: [['label', 'Title', 'text'], ['days', 'Days to show', 'select', () => [['', 'Today and the next 2 days'], ['1', 'Today'], ['2', 'Today and tomorrow'], ['5', '5 days'], ['7', 'A week'], ['14', 'Two weeks']]],
    ['noAllDay', 'Leave out all-day events', 'check'], ...CAL_FIELDS],
  form: calLinkForm,
  share: CAL_SHARE,
  compact: { label: 'Agenda', icon: 'calendar', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const c = calData(d), n = calUpcoming(c, Date.now()).filter((e) => e.start < calDayStart(Date.now()) + 86400000).length; return !c || !c.source ? '' : n ? n + ' more today' : 'Nothing more today'; } },
  build(t, node, spot) {
    const sub = h('span.sub'), body = h('div.calBody'), note = h('span.sub.calNote');
    node.classList.add('calTile');
    // A narrow agenda keeps time and title on each row and leaves out the until/where line (pass-c.css).
    node.classList.toggle('narrow', spot.w <= 3);
    const top = h('div.top', null, icon('calendar'), h('b', null, t.label || 'Agenda'), sub);
    node.append(top, body, note);
    return (d) => {
      const c = calData(d), now = Date.now(), status = calStatus(c);
      const days = Number(t.days) || 3, until = calDayStart(now) + days * 86400000;
      const list = status ? [] : c.events.filter((e) => e.end > calDayStart(now) && e.start < until && !(t.noAllDay && e.allDay));
      setText(sub, status ? '' : c.source === 'ics' ? 'Published calendar' : 'Outlook');
      setText(note, calNote(c));
      const drawn = calDraw(body, [status, list, t.hideTitles], () => {
        if (status) return [calEmpty(status, t)];
        if (!list.length) return [h('div.calEmpty', null, h('span.calMark', null, '☕'), h('b', null, 'Nothing on'), h('span.sub', null, days === 1 ? 'No more events today.' : 'No events in the next ' + days + ' days.'))];
        const out = [];
        let day = null;
        for (const e of list) {
          const dayOf = Math.max(calDayStart(e.start), calDayStart(now));
          if (dayOf !== day) { day = dayOf; out.push(h('div.calDay', null, calDayName(dayOf))); }
          const state = calNow(e, now) ? '.now' : e.end <= now ? '.past' : '';
          out.push(Object.assign(h('button.calRow' + state, { 'data-busy': e.busy, onclick: () => calSheet(e, t.hideTitles) },
            h('span.calWhen', null, e.allDay ? 'All day' : calTime(e.start)),
            h('div', null, h('b', null, calTitle(e, t.hideTitles)), h('span.sub', null, [e.allDay ? '' : calTime(e.end) === calTime(e.start) ? '' : 'until ' + calTime(e.end), calWhere(e, t.hideTitles)].filter(Boolean).join(' · '))),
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
  fields: [['label', 'Title', 'text'], ...CAL_FIELDS],
  form: calLinkForm,
  share: CAL_SHARE,
  compact: { label: 'Next meeting', icon: 'calendar', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const n = calUpcoming(calData(d), Date.now())[0]; return n ? calIn(n, Date.now()) : ''; } },
  build(t, node, spot) {
    const body = h('div.calNext');
    node.classList.add('calTile', 'calNextTile');
    node.classList.toggle('wide', spot.w >= spot.h * 2.2);
    node.append(h('div.top', null, icon('calendar'), h('b', null, t.label || 'Next meeting')), body);
    return (d) => {
      const c = calData(d), now = Date.now(), status = calStatus(c);
      const list = status ? [] : calUpcoming(c, now), e = list[0], after = list[1];
      calDraw(body, [status, e, after && after.start, t.hideTitles, e && calIn(e, now)], () => {
        if (status) return [calEmpty(status, t)];
        if (!e) return [h('div.calEmpty', null, h('span.calMark', null, '☕'), h('b', null, 'No more meetings'), h('span.sub', null, 'Nothing in the next two weeks.'))];
        const soon = e.start - now < 15 * 60000;
        return [
          h('b.calCount' + (calNow(e, now) ? '.now' : soon ? '.soon' : ''), null, calIn(e, now)),
          h('button.calWhat', { onclick: () => calSheet(e, t.hideTitles) }, h('b', null, calTitle(e, t.hideTitles)),
            h('span.sub', null, [calDayName(e.start) === 'Today' ? '' : calDayName(e.start), calWhen(e), calWhere(e, t.hideTitles)].filter(Boolean).join(' · '))),
          calJoinButton(e),
          after ? h('span.sub.calAfter', null, 'Then ' + calTime(after.start) + (t.hideTitles || after.private ? '' : ': ' + calTitle(after, false))) : null
        ];
      });
    };
  }
};

/* ---------- Week strip: the next seven days ---------- */

TYPES.calendarWeek = {
  fields: [['label', 'Title', 'text'], ...CAL_FIELDS],
  form: calLinkForm,
  share: CAL_SHARE,
  compact: { label: 'Week', icon: 'calendar', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const c = calData(d); if (!c || !c.source) return ''; const end = calDayStart(Date.now()) + 7 * 86400000; return c.events.filter((e) => e.start < end && e.end > Date.now()).length + ' this week'; } },
  build(t, node, spot) {
    const body = h('div.calWeek');
    // A two-row strip has no room for event names: each day shows a dot per event and the count instead.
    const dots = spot.h <= 2;
    node.classList.add('calTile', 'calWeekTile');
    node.classList.toggle('dots', dots);
    node.append(h('div.top', null, icon('calendar'), h('b', null, t.label || 'This week')), body);
    return (d) => {
      const c = calData(d), now = Date.now(), status = calStatus(c), today = calDayStart(now);
      // Events that fit a column: each one is a time line over a title of up to two lines.
      const per = Math.max(1, Math.floor((spot.h * 88 - 150) / 56));
      const chip = (e) => h('span.calChip' + (e.end <= now ? '.past' : calNow(e, now) ? '.now' : ''), { 'data-busy': e.busy },
        e.allDay ? null : h('i.calChipAt', null, calTime(e.start)), h('span', null, calTitle(e, t.hideTitles)));
      const dotRow = (list) => h('span.calDots', null, ...list.slice(0, 3).map((e) => h('i.calDot' + (e.end <= now ? '.past' : ''), { 'data-busy': e.busy })),
        list.length > 3 ? h('span.sub', null, '+' + (list.length - 3)) : null);
      calDraw(body, [status, status ? null : c.events, t.hideTitles], () => {
        if (status) return [calEmpty(status, t)];
        return Array.from({ length: 7 }, (_, i) => {
          // Noon, so a day that changes the clocks still lands on its own date.
          const start = calDayStart(today + i * 86400000 + 43200000), end = calDayStart(start + 86400000 + 43200000);
          const list = c.events.filter((e) => e.start < end && e.end > start);
          const date = new Date(start);
          return h('button.calCol' + (i === 0 ? '.today' : ''), { onclick: () => list.length && openSheet(calDayName(start), async () => list.map((e) => ({
            title: calTitle(e, t.hideTitles), sub: [calWhen(e), calWhere(e, t.hideTitles)].filter(Boolean).join(' · '), icon: e.join ? 'video' : 'calendar', tap: () => calSheet(e, t.hideTitles) }))) },
            h('span.calDow', null, date.toLocaleDateString([], { weekday: 'short' })), h('b.calDate', null, String(date.getDate())),
            ...(dots ? [list.length ? dotRow(list) : null] : list.slice(0, per).map(chip)),
            !dots && list.length > per ? h('span.sub.calMoreN', null, '+' + (list.length - per) + ' more') : null,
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

const calAlerts = [];
function calNextAlert() {
  if (document.querySelector('.calAlert')) return;
  const a = calAlerts.shift();
  if (!a) return;
  if (alertMuted('calendar')) return calNextAlert(); // muted from a pop-up's Mute
  const e = a.event, now = Date.now();
  const box = h('div.spAlert.small.noSwipe.calAlert', { style: { '--team': a.start ? '#30a46c' : '#3b82f6' } });
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => { box.remove(); calNextAlert(); }, 350); };
  box.append(h('div.calAlertRow', null,
    h('button.saCard', { onclick: () => { close(); calSheet(e, a.hide); } }, h('span.saFx', null, a.start ? '🟢' : '📅'),
      h('div.saText', null, h('b.saWord', null, a.start ? 'STARTING NOW' : 'MEETING ' + calIn(e, now).toUpperCase()), h('span.saLine', null, calTitle(e, a.hide)),
        h('span.sub', null, [calWhen(e), calWhere(e, a.hide)].filter(Boolean).join(' · ')))),
    e.join ? h('button.pill.calJoin.big', { onclick: () => { close(); calJoin(e); } }, icon('video'), h('span', null, 'Join')) : null));
  alertControls(box, close, 'calendar');
  $('stage').append(box);
  alertSound('calendar', (a.start ? 'start:' : 'soon:') + e.id);
  alertLater(box, close, a.start ? 15000 : 20000);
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
    if (startOn && lead <= 30000 && lead > -120000 && !calSeen[startKey]) {
      calMark(startKey);
      calMark(soonKey); // a reminder that has not shown yet is too late now
      calAlerts.push({ event: e, start: true, hide });
    }
  }
  calAlerts.splice(0, Math.max(0, calAlerts.length - 4));
  calNextAlert();
}

setInterval(() => { try { if (S.config && S.data) checkCalendar(); } catch (e) { console.error(e); } }, 5000);

/* ---------- Add ---------- */

CATALOG_GROUPS.push(['Calendar', 'Your Outlook calendar: classic Outlook open on this PC, or a published calendar (ICS) link. No sign-in']);
CATALOG.push(
  ['Calendar', 'Agenda', 'calendar', { type: 'calendar', w: 6, h: 6 }],
  ['Calendar', 'Next meeting', 'calendar', { type: 'calendarNext', w: 6, h: 3 }],
  ['Calendar', 'Week strip', 'calendar', { type: 'calendarWeek', w: 14, h: 4 }]);

/* ---------- Top bar part (bar.js): the next meeting with its countdown ---------- */

barPart('calendar', { label: 'Next meeting', group: 'Calendar', icon: 'calendar', cells: 5, fields: CAL_FIELDS,
  render(node, part) {
    const text = h('span.bpText'), join = h('button.round.bpJoin', { hidden: true, 'aria-label': 'Join' }, icon('video'));
    node.append(icon('calendar'), text, join);
    let shown = null;
    join.onclick = (ev) => { ev.stopPropagation(); if (shown) calJoin(shown); };
    return (d) => {
      const now = Date.now(), e = calUpcoming(calData(d), now)[0];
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
  tap(part) { const e = calUpcoming(calData(), Date.now())[0]; if (e) calSheet(e, part.hideTitles); } });

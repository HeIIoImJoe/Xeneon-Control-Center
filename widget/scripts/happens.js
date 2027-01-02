// Parts every tile's file can use: holding pop-ups for a while, steps that run when something happens, and which apps are
// using the microphone. Loaded right after core.js. Nothing here asks the PC for anything until it is switched on.

/* ---------- Hold pop-ups ---------- */

// Kept with the sounds (S.config.sounds.hold: { until, from, why }), so every screen holds together. Always has an end.
const HOLD_MOST = 12 * 3600000;
const HOLD_THROUGH = ['timer', 'door', 'calendar', 'notes', 'held']; // always shown; calls and smoke or leak alarms are too (holdLets)
const held = []; // what waits on this screen, oldest first: { kind, word, line, sub, tap, at }. In memory only, as it may hold messages.
const HELD_MOST = 60;
let holdOn = null, heldNew = 0; // the hold as last seen, and how many have come since it began

function holding() {
  const x = S.config && S.config.sounds && S.config.sounds.hold;
  if (x && x.until > Date.now()) return x;
  const f = typeof nbFocus === 'function' ? nbFocus() : null; // focus on a task (notes.js) holds them too, on this screen
  return f && f.end > Date.now() ? { until: f.end, from: f.from, why: f.words, focus: true } : null;
}
function holdPopups(until, why) {
  const now = Date.now();
  if (!S.config || !(until > now)) return;
  const s = S.config.sounds = S.config.sounds || {};
  s.hold = { until: Math.min(Math.round(until), now + HOLD_MOST), from: now, why: String(why || '').slice(0, 60) };
  save();
  holdTick();
}
function holdEnd() {
  if (S.config && S.config.sounds && S.config.sounds.hold) { delete S.config.sounds.hold; save(); }
  if ((holding() || {}).focus && typeof nbFocusEnd === 'function') nbFocusEnd(false);
  holdTick();
}
const heldCount = () => held.length;

// Calls, and smoke, gas or water in the house, never wait.
const holdLets = (kind, word, key) => HOLD_THROUGH.includes(kind) || /^(call|smoke|leak)(:|$)/.test(key || '')
  || (kind === 'whatsapp' && word === 'WHATSAPP CALL') || (kind === 'hass' && /SMOKE|LEAK|GAS|CARBON|WATER|FLOOD|FIRE/.test(word || ''));
function holdsNow(kind, word, key) {
  const x = holding();
  if (!x || holdLets(kind, word, key)) return false;
  return !x.focus || typeof holdPopup !== 'function' || holdPopup(kind); // a focus may let messages through (notes.js)
}
// True when this pop-up has to wait: it is listed, and must not be shown.
function alertHold(kind, a, key) {
  if (!holdsNow(kind, a.word, key)) return false;
  held.push({ kind, word: a.word || alertName(kind), line: a.line || '', sub: a.sub || '', tap: a.tap, at: Date.now() });
  if (held.length > HELD_MOST) held.shift();
  heldNew++;
  holdMark();
  return true;
}
// A pop-up card that is already built (core.js alertControls): its words go on the list, and it closes unseen so the next one
// in its queue gets its turn.
function alertHoldBox(box, close, kind) {
  const text = (q) => { const n = box.querySelector(q); return n ? n.textContent.trim() : ''; }, card = box.querySelector('.saCard');
  if (!alertHold(kind, { word: text('.saWord'), line: text('.saLine'), sub: text('.sub'), tap: card && (() => card.click()) })) return false;
  box.style.display = 'none';
  setTimeout(close, 0);
  return true;
}

const holdUntil = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
// Asked with every answer from the PC, at most every 1.5 seconds: the marker, and one card once it is over.
function holdTick() {
  const now = holding();
  if (holdOn && !now && !S.editing) {
    const n = heldNew, focus = holdOn.focus;
    holdOn = null; heldNew = 0;
    if (n) setTimeout(() => {
      const names = [...new Set(held.map((x) => alertName(x.kind)))];
      devAlert({ kind: 'held', mark: '\u{1F514}', word: n + (n === 1 ? ' POP-UP WAITED' : ' POP-UPS WAITED'), line: names.slice(0, 3).join(', ') + (names.length > 3 ? ' and more' : ''), sub: 'Tap to see', tap: holdSheet });
    }, focus ? 7000 : 0); // a focus says first that its time is up
  }
  if (now && !holdOn) heldNew = 0;
  if (now || !S.editing) holdOn = now;
  holdMark();
}
// Shown while it is on: a part at the end of the top bar's pill, or a small tab at the top edge on a panel without the bar.
function holdMark() {
  if (!inWidget || popout) return;
  const x = holding(), bar = $('topbar'), pill = bar && !bar.hidden && bar.querySelector('.barPill'), old = $('holdMark');
  if (!x) { if (old) old.remove(); return; }
  const words = holdUntil(x.until), place = pill || $('stage');
  let node = old;
  if (!node || node.parentElement !== place) {
    if (old) old.remove();
    node = h('button' + (pill ? '.bpPart.bpTap' : '.holdTab') + '.noSwipe', { id: 'holdMark', onclick: (e) => { e.stopPropagation(); if (!S.editing) holdSheet(); } }, icon('moon'), h('b'), h('small'));
    const cover = pill && pill.querySelector('.barCover');
    if (cover) cover.before(node); else place.append(node);
  }
  node.setAttribute('aria-label', 'Pop-ups are held until ' + words + (held.length ? ', ' + held.length + ' waiting' : ''));
  setText(node.children[1], words);
  setText(node.children[2], held.length ? held.length + ' waiting' : '');
}

const holdMeeting = () => { // the next meeting still to start today, when a calendar is connected and read
  const now = Date.now(), list = typeof calUpcoming === 'function' ? calUpcoming(S.data.calendar, now) : [];
  return list.filter((e) => e.start > now + 60000 && e.start < now + HOLD_MOST).sort((a, b) => a.start - b.start)[0];
};
const heldAgo = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : 'at ' + holdUntil(at); };
function holdSheet() {
  return openSheet('Hold pop-ups', () => {
    const x = holding(), m = holdMeeting(), start = (min) => () => { holdPopups(Date.now() + min * 60000, ''); toast('Pop-ups wait until ' + holdUntil(Date.now() + min * 60000) + '.'); };
    const again = () => setTimeout(() => { const t = document.querySelector('#sheet:not([hidden]) .sheetTop b'); if (t && t.textContent === 'Hold pop-ups') holdSheet(); }, 0);
    return [
      ...(x ? [{ heading: 'On until ' + holdUntil(x.until), note: x.why || '' }, { title: 'Show pop-ups again now', icon: 'bell', tap: holdEnd }] : []),
      { heading: held.length ? 'Waiting for you' : '' },
      ...held.slice().reverse().map((a) => ({ title: a.line || a.word, sub: [a.line ? alertName(a.kind) + (a.sub ? ': ' + a.sub : '') : '', heldAgo(a.at)].filter(Boolean).join(' · '), icon: 'bell', stay: !a.tap,
        tap: () => { const i = held.indexOf(a); if (i >= 0) held.splice(i, 1); holdMark(); if (a.tap) a.tap(); else again(); } })),
      ...(held.length ? [{ title: 'Clear the list', icon: 'trash', stay: true, tap: () => { held.length = 0; holdMark(); again(); } }] : []),
      { heading: x ? 'Change the end' : 'Hold them for', note: 'Calls, the doorbell, timers, reminders, meetings and smoke or leak alarms still show' },
      ...[[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours']].map(([min, title]) => ({ title, sub: 'Until ' + holdUntil(Date.now() + min * 60000), icon: 'clock', tap: start(min) })),
      ...(m ? [{ title: 'Until the next meeting', sub: 'Until ' + holdUntil(m.start), icon: 'calendar', tap: () => { holdPopups(m.start, 'Until the next meeting'); toast('Pop-ups wait until ' + holdUntil(m.start) + '.'); } }] : [])
    ];
  });
}
ALERT_NAMES.held = 'Waiting';

/* ---------- Steps ---------- */

// What steps may do with nobody tapping. The companion checks the same list and has the last word (Windows.cs, MayRunByItself).
const MAY_ALONE = new Set(['lights.power', 'lights.brightness', 'lights.color', 'lights.effect', 'lights.flash', 'lights.playlist', 'lights.fourD', 'lights.mirror', 'lights.screenSync', 'lights.look',
  'audio.volume', 'audio.mute', 'audio.appVolume', 'audio.appMute', 'audio.useMix', 'audio.setDefault', 'sonar.volume', 'sonar.mute', 'sonar.preset',
  'discord.mute', 'discord.deafen', 'discord.join', 'discord.leave', 'media.pause', 'media.play', 'sounds.play']);
function mayAlone(step) {
  if (step.kind === 'wait') return true;
  if (step.kind !== 'control') return false;
  if (/^panel\./.test(step.text || '')) return !!PANEL_STEPS[step.text.slice(6)] && !['panel.page', 'panel.webcam'].includes(step.text); // turning the page or a webcam needs a tap
  if (step.text === 'hass.call') { try { return /^(light|scene)\./.test(JSON.parse(step.body).entity); } catch (e) { return false; } }
  return MAY_ALONE.has(step.text);
}
// Steps the panel does itself, without the PC: { text: 'panel.hold', body: '{"minutes":30}' }. Other files may add to it.
const PANEL_STEPS = {
  hold: (a) => holdPopups(Date.now() + (Number(a.minutes) || 30) * 60000, ''),
  holdEnd: () => holdEnd(),
  page: (a) => { if (!showView({ panel: a.panel || S.panel, page: Number(a.page) || 0, folder: a.folder || null })) toast('That page or folder is no longer there.'); }
};
const panelRan = {}; // rule -> when its panel steps last ran: they never reach the PC, whose cooldown covers the rest
function panelSteps(steps, rule, cooldown) {
  const mine = (s) => s.kind === 'control' && /^panel\./.test(s.text || ''), all = steps.filter(mine);
  const early = rule && all.length && Date.now() - (panelRan[rule] || 0) < Math.max(5, cooldown || 0) * 1000;
  if (rule && all.length && !early) panelRan[rule] = Date.now();
  for (const s of early ? [] : all) { const run = PANEL_STEPS[s.text.slice(6)]; let a = {}; try { a = JSON.parse(s.body || '{}'); } catch (e) { /* no settings */ } if (run) safely(() => run(a)); }
  return steps.filter((s) => !mine(s));
}
// Lights that need Nanoleaf Desktop's window are never touched without a tap; the PC names them (Lights.cs).
function stepsSaid(r) {
  if (r && Array.isArray(r.skipped)) toast('Left alone: ' + r.skipped.join(', ') + '. Without a tap, only lights that do not need Nanoleaf Desktop\'s window are changed.');
  return r;
}
// Steps after a tap, or for a reading rule or the doorbell, which give extra.rule and extra.cooldown (seconds): the PC then knows
// nobody tapped. Resolves to undefined when they failed, as act does.
async function runSteps(steps, extra) {
  const x = extra || {}, rest = panelSteps(steps || [], x.rule, x.cooldown);
  return rest.length || !(steps || []).length ? stepsSaid(await act('actions', 'run', { ...x, steps: rest })) : true;
}
// Steps with nobody tapping. rule: a name of their own, so the same thing seen by two screens runs once in each cooldown (seconds).
async function autoSteps(rule, steps, cooldown) {
  if (!inWidget || popout || S.editing || !slotIsReal() || !(steps || []).length) return false;
  if (!steps.every(mayAlone)) { toast('A rule was not run: by itself it may only change lights, sound, voice and scenes.'); return false; }
  const rest = panelSteps(steps, 'auto:' + rule, cooldown || 5);
  return rest.length ? stepsSaid(await act('actions', 'auto', { rule: 'auto:' + rule, cooldown: cooldown || 5, steps: rest })) : true;
}

/* ---------- When this happens, do that ---------- */

// Rules { id, when: 'event', on, event, only, steps, cooldown } in S.config.rules, beside the reading and app rules (core.js).
const HAPPENS = [], happensMemo = new Map();
function watchFor(source) { HAPPENS.push(source); }
const eventRules = () => (popout || !inWidget ? [] : ((S.config && S.config.rules) || []).filter((r) => r.on && r.when === 'event' && r.event));
const happensSource = (event) => HAPPENS.find((x) => x.events[event]);
const ruleOn = (start) => eventRules().some((r) => r.event.startsWith(start));
const happensUsed = () => { const on = eventRules(); return on.length ? HAPPENS.filter((x) => on.some((r) => x.events[r.event])) : []; };
const KEPT = []; // [service, () => whether something wants it read whatever page shows]
const keepService = (name, when) => { KEPT.push([name, when]); };
// The services to read for what is switched on here (core.js keptServices).
const happensNeeds = () => (popout ? [] : [...happensUsed().flatMap((x) => x.needs || []), ...KEPT.filter(([, when]) => { try { return when(); } catch (e) { return false; } }).map(([name]) => name)]);

function happened(event, what) {
  if (!inWidget || popout || S.editing || !slotIsReal()) return;
  for (const r of eventRules()) {
    if (r.event !== event || (r.only && r.only !== String(what))) continue;
    if ((r.days === 'work') !== (r.days ? ![0, 6].includes(new Date().getDay()) : false)) continue;
    if ((r.steps || []).length) autoSteps('rule:' + r.id, r.steps, r.cooldown || 10);
  }
}
function checkHappens() {
  const used = !inWidget || S.editing || !slotIsReal() ? [] : happensUsed();
  for (const x of happensMemo.keys()) if (!used.includes(x)) happensMemo.delete(x); // switched off, or being edited: starts afresh
  for (const x of used) {
    if (!x.check) continue;
    if (!happensMemo.has(x)) happensMemo.set(x, {});
    safely(() => watch(() => x.check(S.data, happened, happensMemo.get(x))));
  }
}

/* ---------- The microphone ---------- */

// The apps using a microphone now, less those to leave out. null: not known yet. Reading it is what asks for it.
function micApps(d, ignore) {
  const m = (d || S.data).mic;
  if (!m) return null;
  const out = (ignore || []).map((x) => String(x).toLowerCase());
  return (m.apps || []).filter((a) => !out.includes(a.app.toLowerCase()));
}
// Apps seen using it on this screen, to pick from. Names only.
const micSeen = new Set();
const micPick = () => { for (const a of (unwatched(() => S.data.mic) || {}).apps || []) micSeen.add(a.app); return [...micSeen].sort().map((a) => [a, a]); };
watchFor({
  group: 'Sound', needs: ['mic'],
  events: { 'mic:on': { label: 'An app starts using the microphone', pick: micPick }, 'mic:off': { label: 'An app stops using the microphone', pick: micPick } },
  check(d, say, memo) {
    const apps = micApps(d);
    if (!apps) return;
    const now = apps.map((a) => a.app);
    if (memo.was) { for (const a of now) if (!memo.was.includes(a)) say('mic:on', a); for (const a of memo.was) if (!now.includes(a)) say('mic:off', a); }
    memo.was = now;
  }
});

/* ---------- The PC and the clock ---------- */

watchFor({
  group: 'This PC', needs: ['foreground'],
  events: { 'game:front': { label: 'A full-screen game comes to the front' }, 'game:left': { label: 'You leave a full-screen game' }, 'pc:locked': { label: 'The PC is locked' }, 'pc:unlocked': { label: 'The PC is unlocked' } },
  check(d, say, memo) {
    const f = d.foreground;
    if (!f) return;
    const game = !!f.game, locked = !!f.locked;
    if (memo.at) {
      if (locked !== memo.locked) say(locked ? 'pc:locked' : 'pc:unlocked');
      // A menu or a chat in front for a moment is not leaving the game: it counts once it has lasted 20 seconds.
      if (game && !memo.game) { memo.game = true; say('game:front'); }
      if (game) memo.away = 0;
      else if (memo.game && !memo.away) memo.away = Date.now();
      else if (memo.game && Date.now() - memo.away >= 20000) { memo.game = false; memo.away = 0; say('game:left'); }
    } else memo.game = game;
    memo.at = 1; memo.locked = locked;
  }
});
watchFor({
  group: 'This PC',
  events: { clock: { label: 'At a time of day', time: true } },
  check(d, say, memo) {
    const now = Date.now(), was = memo.at || now;
    memo.at = now;
    if (now <= was || now - was > 10 * 60000) return; // the panel was off or asleep: a time long past is not made up for
    for (let m = Math.floor(was / 60000) + 1; m <= Math.floor(now / 60000); m++) { const t = new Date(m * 60000); say('clock', String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0')); }
  }
});

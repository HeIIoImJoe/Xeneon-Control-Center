// More for the sound, system, clock, weather and timer tiles. Every part is a switch in the tile's settings that is off until
// picked, and does nothing while off. Loaded after tiles.js, whose tiles these add to; shared parts are in happens.js.

// Adds settings and behaviour to a tile type. more(t, node, spot, tick) may return its own refresh, which calls tick itself.
function addTo(type, fields, more, share) {
  const T = TYPES[type], build = T.build;
  T.fields = [...T.fields, ...fields];
  if (more) T.build = function (t, node, spot) { const tick = build.call(this, t, node, spot); return more(t, node, spot, tick) || tick; };
  TILE_SHARE[type] = [...(TILE_SHARE[type] || []), ...(share || fields.map((f) => f[0]))];
}
const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
// The tiles of these types on this panel, on any page, that have a setting on.
const tilesWith = (types, key) => (popout || !S.config ? [] : types.flatMap(tilesOfType).filter((t) => t[key]));
const mayAct = () => inWidget && !popout && !S.editing && S.online && slotIsReal();

/* ---------- Later: something set to happen once, at a time ---------- */

// Kept on this screen (cc-later: { id: { at, kind, args } }), so a reload does not lose it. One due while the panel was
// closed, or the PC asleep, is done when it next can be, unless it is then too late.
const LATER_DOES = {
  switch: (a, late) => {
    const x = TOGGLES[a.what];
    if (!x || x[3](S.data, a) === a.to || (late > MIC_LATE && a.to && MIC_OPENS.includes(a.what))) return;
    const place = a.what === 'lights' && lightPlace(S.data, a);
    return place ? roomPower(place.room, a.to, { byItself: true }) : a.what === 'lights' ? a.light ? undefined : act('lights', 'power', { value: a.to, byItself: true }) : x[4](a.to, a); // nobody tapped: Lights.cs then leaves windows alone
  }
};
const LATER_STALE = { switch: 5 * 60000, steps: 5 * 60000 }; // kind -> how late it may still be done, in ms
// Whatever could let people hear you is never switched on more than a few seconds late: you may be back and talking by then.
const MIC_LATE = 15000, MIC_OPENS = ['mic', 'discordMic', 'discordDeafen']; // the last is "Discord audio": undeafening opens the microphone too
function opensMic(s) {
  if (s.kind !== 'control') return false;
  if (s.text === 'discord.join') return true;
  let a = {}; try { a = JSON.parse(s.body || '{}'); } catch (e) { /* no settings */ }
  if (a.value) return false;
  return s.text === 'discord.mute' || s.text === 'discord.deafen' || (s.text === 'audio.mute' && a.flow === 'in') || (s.text === 'sonar.mute' && a.channel === 'chatCapture');
}
let laterKept; // undefined: not read yet
const laterAll = () => { if (laterKept === undefined) laterKept = stored('cc-later', {}) || {}; return laterKept; };
function laterKeep() { try { localStorage.setItem('cc-later', JSON.stringify(laterAll())); } catch (e) { /* no storage: lost at a reload */ } }
const laterGet = (id) => laterAll()[id];
function laterSet(id, at, kind, args) { laterAll()[id] = { at, kind, args }; laterKeep(); }
function laterDrop(id) { if (laterAll()[id]) { delete laterAll()[id]; laterKeep(); } }
function laterTick() {
  const due = Object.entries(laterAll()).filter(([, x]) => x.at <= Date.now());
  if (!due.length || !mayAct()) return;
  for (const [id, x] of due) {
    const late = Date.now() - x.at;
    laterDrop(id);
    if (LATER_DOES[x.kind] && late <= (LATER_STALE[x.kind] || Infinity)) safely(() => LATER_DOES[x.kind](x.args || {}, late));
  }
}

/* ---------- Which apps are a call ---------- */

// The apps people talk in. A game's own voice chat holds the microphone for as long as the game runs, so it is not one.
const CALL_APPS = /^(discord|ms-?teams|teams|zoom|slack|webex|ciscocollabhost|atmgr|skype|whatsapp|telegram|signal|chrome|msedge|firefox|brave|opera)/i;
const micCalls = (d) => { const apps = micApps(d); return apps && apps.filter((a) => CALL_APPS.test(a.app)); };

/* ---------- Mixers: music down while you are in a call ---------- */

const ducking = () => tilesWith(['mixer', 'winmixer'], 'duck').length > 0;
keepService('mic', ducking);
const DUCK = 'cc-duck'; // true while this screen has asked for it. What was turned down, and from where, the PC keeps (Audio.cs)
let duckBusy = false;
async function duckTick() {
  const down = stored(DUCK, null), on = ducking();
  if ((!on && !down) || duckBusy || !mayAct()) return;
  const calls = on ? unwatched(() => micCalls()) : [];
  if (!calls || !!down === calls.length > 0) return;
  duckBusy = true;
  try {
    if (calls.length) {
      localStorage.setItem(DUCK, 'true'); // before the answer, so a reload meanwhile still puts it back
      if (await act('audio', 'duck', { busy: calls.map((a) => a.app) }) === undefined) localStorage.removeItem(DUCK);
    } else if ((await act('audio', 'unduck', {})) !== undefined) localStorage.removeItem(DUCK);
  } finally { duckBusy = false; }
}
for (const type of ['mixer', 'winmixer']) addTo(type, [['duck', 'Turn music and videos down while you are in a call', 'check']]);

/* ---------- Sonar: game on one side, voices on the other ---------- */

// Asked for every five seconds while a slider for it is on screen, and only then.
const chatMix = { at: 0, got: null, sentAt: 0 };
async function chatMixAsk() {
  if (Date.now() - chatMix.at < 5000 || !S.online || panelQuiet === 'unseen') return;
  chatMix.at = Date.now();
  try { const r = (await api('do', { service: 'sonar', action: 'balance', args: {} })).result; if (Date.now() - chatMix.sentAt > 1500) chatMix.got = r; } catch (e) { chatMix.got = null; }
}
const chatMixSource = {
  label: 'Game / voices', icon: 'game', unit: '',
  get: (d) => { if (d.sonar && d.sonar.error) return null; chatMixAsk(); return chatMix.got && chatMix.got.on ? { value: (chatMix.got.value + 100) / 2 } : null; },
  set: (value) => { chatMix.sentAt = Date.now(); chatMix.got = { on: true, value: value * 2 - 100 }; act('sonar', 'setBalance', { value: value * 2 - 100 }); },
  tap: () => { chatMixSource.set(50); update(); }
};
const chatMixWords = (v) => (Math.abs(v) < 3 ? 'Even' : (v < 0 ? 'Game +' : 'Voices +') + Math.round(Math.abs(v)));
function chatMixSlider(look) {
  const f = fader({ ...chatMixSource, ...look }), n = f.node.querySelector('.number');
  // The number is a side and by how much, not a level. Watched, as a drag draws it without a refresh.
  const words = () => { if (chatMix.got && chatMix.got.on && !f.node.classList.contains('missing')) setText(n, chatMixWords(chatMix.got.value)); };
  new MutationObserver(words).observe(n, { childList: true, characterData: true, subtree: true });
  f.node.classList.add('chatMix');
  return f;
}
addTo('sonar', [['balance', 'Balance between the game and voices, under the sliders (a tile 5 high)', 'check']], (t, node, spot, tick) => {
  if (!t.balance || spot.h < 5 || spot.w < 4) return;
  const f = chatMixSlider({ across: true }), row = h('div.chatMixRow', null, f.node), foot = node.querySelector('.mixerTools');
  if (foot) foot.before(row); else node.append(row);
  node.classList.add('withTools');
  return (d) => { tick(d); f.update(d); row.hidden = !!(d.sonar && d.sonar.error); };
});

/* ---------- Switches: on for a while, press and hold, and who is listening ---------- */

// Those that can go back by themselves. HDR is left out, as it is switched by a key press.
const SPELL = ['mic', 'speaker', 'wifi', 'bluetooth', 'hotspot', 'nightLight', 'awake', 'discordMic', 'discordDeafen', 'streamer', 'lights', 'screenSync', 'pcSync', 'tvSync'];
const spellId = (what, t) => 'switch:' + what + (what === 'lights' && t && t.light ? ':' + t.light : '');
function spellSheet(t) {
  const x = TOGGLES[t.what], on = x[3](S.data, t) === true, id = spellId(t.what, t), now = laterGet(id), to = now ? now.args.to : on, name = t.label || (x[7] && x[7](S.data, t)) || x[0];
  return openSheet(name, () => [
    ...(now ? [{ heading: (on ? 'On' : 'Off') + ' until ' + hhmm(now.at), note: 'Then it goes ' + (now.args.to ? 'on' : 'off') }, { title: 'Leave it ' + (on ? 'on' : 'off'), icon: 'check', tap: () => { laterDrop(id); update(); } }] : []),
    { heading: to ? 'Off for' : 'On for', note: 'Then it goes back by itself, while the panel is open' },
    ...[[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [240, '4 hours']].map(([min, title]) => ({ title, sub: 'Until ' + hhmm(Date.now() + min * 60000), icon: 'clock', tap: async () => {
      if ((x[3](S.data, t) === true) === to && await x[4](!to, t) === undefined) return; // it did not switch, and act has said why
      laterSet(id, Date.now() + min * 60000, 'switch', { what: t.what, to, ...(t.what === 'lights' && t.light ? { light: t.light } : {}) });
      update();
    } }))
  ]);
}
// Held down: the other way while it is held. What to go back to is kept until the PC has done it, so a panel that reloads
// meanwhile still lets go. One change is sent at a time: a slow "on" must not land after the "off".
const PUSH = 'cc-push', PUSH_ONES = ['mic', 'discordMic'], PUSH_KNOWN = 2500;
let pushLine = Promise.resolve(), pushLetGo = false, pushTries = 0;
const pushLeft = {}; // what -> { to, at }: how it was left just now. The panel's own reading can be a second or two behind
const pushSend = (what, on) => (pushLine = pushLine.catch(() => {}).then(() => TOGGLES[what][4](on)));
const pushWas = (what) => { const x = pushLeft[what]; return x && Date.now() - x.at < PUSH_KNOWN ? x.to : TOGGLES[what][3](S.data); };
function pushStart(what, was) {
  pushLetGo = false; pushTries = 0;
  localStorage.setItem(PUSH, JSON.stringify({ what, to: was }));
  return pushSend(what, !was);
}
async function pushBack() {
  const p = stored(PUSH, null);
  if (!p || pushLetGo || !TOGGLES[p.what]) return;
  pushLetGo = true;
  pushLeft[p.what] = { to: p.to, at: Date.now() };
  const r = await pushSend(p.what, p.to);
  if (!pushLetGo) return; // held again meanwhile: that press lets go by itself
  pushLeft[p.what] = { to: p.to, at: Date.now() };
  if (r === undefined && ++pushTries < 4) { pushLetGo = false; setTimeout(pushBack, 1500 * pushTries); } else localStorage.removeItem(PUSH);
}
addTo('toggle', [
  ['spell', 'Hold it to switch it for a while', 'check', null, (t) => SPELL.includes(t.what) && !(t.push && PUSH_ONES.includes(t.what))],
  ['push', 'Hold it to talk, or to cough: it goes back when you let go', 'check', null, (t) => PUSH_ONES.includes(t.what || 'mic')],
  ['who', 'Say which app is using the microphone', 'check', null, (t) => PUSH_ONES.includes(t.what || 'mic')]
], (t, node, spot, tick) => {
  const what = t.what || 'mic', push = t.push && PUSH_ONES.includes(what), spell = !push && t.spell && SPELL.includes(what), who = t.who && PUSH_ONES.includes(what), page = what === 'lights' && !spell, main = node.querySelector('.press');
  if ((push || spell || page) && main && !(t.act && t.act.hold)) {
    let timer = 0, heldAt = 0;
    const end = () => { clearTimeout(timer); timer = 0; if (heldAt && push) pushBack(); if (heldAt) heldAt = Date.now(); };
    main.addEventListener('pointerdown', () => {
      if (S.editing) return;
      heldAt = 0; clearTimeout(timer);
      timer = setTimeout(() => {
        if (page) { if (S.pageSwipe == null) { heldAt = Date.now(); lightSwitchPage(t); } return; }
        const was = push ? pushWas(what) : TOGGLES[what][3](S.data, t);
        if (typeof was !== 'boolean' || S.pageSwipe != null) return;
        heldAt = Date.now();
        if (!push) return spellSheet({ ...t, what });
        pushStart(what, was);
      }, push ? 300 : 600);
    });
    for (const e of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture']) main.addEventListener(e, end);
    // The click that follows a hold must not switch it again.
    node.addEventListener('click', (e) => { if (heldAt && Date.now() - heldAt < 900) { e.stopPropagation(); e.preventDefault(); } else if (push && !S.editing) { const now = TOGGLES[what][3](S.data); if (typeof now === 'boolean') pushLeft[what] = { to: !now, at: Date.now() }; } heldAt = 0; }, true);
  }
  if (!spell && !who) return;
  const sub = node.querySelector('.words > .sub');
  return (d) => {
    tick(d);
    const till = spell && laterGet(spellId(what, t)), calls = who ? micApps(d) : null;
    if (sub && till) setText(sub, 'Until ' + hhmm(till.at));
    else if (sub && calls && calls.length) setText(sub, topAppName(calls[0].app) + (calls.length > 1 ? ' and ' + (calls.length - 1) + ' more' : '') + (calls.length > 1 ? ' are' : ' is') + ' using it');
  };
});
window.addEventListener('blur', () => pushBack());
document.addEventListener('visibilitychange', () => { if (document.hidden) pushBack(); });

/* ---------- A sleep timer for what is playing, small jumps, and what you heard ---------- */

// { service, at, song, faded: { from, last } }. at: when it stops; song: stop when this song ends instead.
const SLEEP = 'cc-sleep';
let sleepKept;
const sleepNow = () => { if (sleepKept === undefined) sleepKept = stored(SLEEP, null); return sleepKept; };
function sleepSet(x) { sleepKept = x; try { if (x) localStorage.setItem(SLEEP, JSON.stringify(x)); else localStorage.removeItem(SLEEP); } catch (e) { /* no storage */ } }
const sleepNear = () => { const x = sleepNow(); return !!x && !x.song && x.at - Date.now() < 75000; };
keepService('audio', sleepNear);
for (const s of ['media', 'ytm', 'spotify']) keepService(s, () => { const x = sleepNow(); return !!x && x.service === s && (!!x.song || sleepNear()); });
// A song and its video may name the same artists in another order: they count as one song.
const songKey = (m) => (m && m.title ? m.title + '|' + (m.artist || '').split(/\s*(?:,|&)\s*/).filter(Boolean).sort().join() : '');
const SLEEP_FADE = 60000;
let sleepBusy = false;
async function sleepTick() {
  const x = sleepNow();
  if (!x || sleepBusy || !mayAct()) return;
  const m = unwatched(() => S.data[x.service]) || {}, out = unwatched(() => S.data.audio && S.data.audio.out);
  if (!x.song && Date.now() - x.at > 10 * 60000) { // the panel was closed or the PC asleep at the time: whatever plays now is not what it was set for
    const f = x.faded, back = f && !f.stopped && f.from !== null;
    if (back && !unwatched(() => S.data.audio)) return; // the volume is not read yet; it is asked for while this is kept
    sleepBusy = true;
    try { if (back && out && Math.abs(out.volume - f.last) <= 3) await act('audio', 'volume', { flow: 'out', value: f.from }); sleepSet(null); } finally { sleepBusy = false; }
    return;
  }
  const over = x.song ? songKey(m) !== x.song || (m.playing && m.length > 0 && m.length - m.position <= 1.5) : Date.now() >= x.at;
  sleepBusy = true;
  try {
    if (over) {
      const from = x.faded && x.faded.from, touched = x.faded && out && Math.abs(out.volume - x.faded.last) > 3;
      sleepSet(null);
      if (m.title && m.playing) await act(x.service, x.service === 'ytm' ? 'toggle' : 'pause');
      if (from !== undefined && from !== null && !touched) { await new Promise((r) => setTimeout(r, 1500)); await act('audio', 'volume', { flow: 'out', value: from }); }
      update();
    } else if (!x.song && x.at - Date.now() < SLEEP_FADE && out && !out.muted) {
      const f = x.faded || { from: out.volume, last: out.volume, step: 0 };
      if (f.stopped) return;
      if (Math.abs(out.volume - f.last) > 3) { sleepSet({ ...x, faded: { from: null, last: 0, stopped: true } }); return; } // someone changed it: leave it alone
      const step = Math.min(11, Math.floor((SLEEP_FADE - (x.at - Date.now())) / 5000)); // twelve steps, five seconds apart
      if (step === f.step) return;
      const last = Math.max(1, Math.round(f.from * (1 - (step / 12) * 0.9)));
      if (await act('audio', 'volume', { flow: 'out', value: last }) !== undefined) sleepSet({ ...x, faded: { from: f.from, last, step } });
    }
  } finally { sleepBusy = false; }
}
function sleepStop() { // cancelled part-way through the fade: the volume goes back
  const x = sleepNow();
  sleepSet(null);
  if (x && x.faded && !x.faded.stopped && x.faded.from !== null) act('audio', 'volume', { flow: 'out', value: x.faded.from });
  update();
}

const HEARD = 'cc-heard'; // [{ title, artist, at }], newest first. On this screen only.
let heardLast = null;
function heardSee(m) {
  const k = songKey(m);
  if (!k || !m.playing || k === heardLast) return;
  heardLast = k;
  const list = stored(HEARD, []) || [];
  if (list[0] && songKey(list[0]) === k) return;
  try { localStorage.setItem(HEARD, JSON.stringify([{ title: m.title, artist: m.artist || '', at: Date.now() }, ...list].slice(0, 40))); } catch (e) { /* no storage */ }
}
function mediaMore(t, service) {
  const m = S.data[service] || {}, x = sleepNow(), list = t.heard ? (stored(HEARD, []) || []).filter((s, i, all) => !i || songKey(s) !== songKey(all[i - 1])) : [];
  return openSheet(t.sleep && t.heard ? 'Sleep timer and songs' : t.sleep ? 'Sleep timer' : 'Played here', () => [
    ...(t.sleep ? [
      ...(x ? [{ heading: x.song ? 'Pauses when this song ends' : 'Pauses at ' + hhmm(x.at) }, { title: 'Cancel', icon: 'close', tap: sleepStop }] : []),
      { heading: x ? 'Change it to' : 'Pause after', note: 'It gets quieter over the last minute, then your volume goes back' },
      ...[[15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [90, '1 hour 30']].map(([min, title]) => ({ title, sub: 'At ' + hhmm(Date.now() + min * 60000), icon: 'moon', tap: () => { sleepStop(); sleepSet({ service, at: Date.now() + min * 60000 }); update(); } })),
      ...(m.title ? [{ title: 'When this song ends', sub: m.title, icon: 'music', tap: () => { sleepStop(); sleepSet({ service, song: songKey(m) }); update(); } }] : [])] : []),
    ...(t.heard ? [{ heading: 'Played while this tile was showing', note: 'Tap one to copy its name' },
      ...(list.length ? list.map((s) => ({ title: s.title, sub: [s.artist, new Date(s.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · '), icon: 'music', tap: () => heardCopy(s) })) : [{ title: 'Nothing yet', sub: 'Songs appear here as they play', icon: 'music', stay: true }]),
      ...(list.length ? [{ title: 'Clear the list', icon: 'trash', confirm: true, tap: () => { localStorage.removeItem(HEARD); heardLast = null; } }] : [])] : [])
  ]);
}
function heardCopy(s) {
  const words = s.artist ? s.artist + ' - ' + s.title : s.title, box = h('textarea', { value: words, style: { position: 'fixed', opacity: 0 } });
  document.body.append(box); box.select();
  const ok = document.execCommand('copy'); box.remove();
  toast(ok ? 'Copied: ' + words : words);
}
addTo('media', [['sleep', 'Sleep timer button', 'check'], ['skip', 'Buttons to go back 10 and on 30 seconds', 'check'], ['heard', 'Keep a list of what played (this screen only)', 'check']], (t, node, spot, tick) => {
  if (!t.sleep && !t.skip && !t.heard) return;
  const service = t.from === 'spotify' ? 'spotify' : t.from === 'windows' ? 'media' : 'ytm', bar = node.querySelector('.controls'), main = bar.querySelector('.main');
  const jump = (by) => () => { const m = S.data[service] || {}; if (!(m.length > 0)) return toast('This player does not say where it is.'); act(service, 'seek', { value: clamp(Math.round((m.position || 0) + by), 0, Math.max(0, m.length - 1)) }); };
  const by = (n, words) => h('button.round.skipBy', { 'aria-label': words, onclick: jump(n) }, h('b', null, (n > 0 ? '+' : '\u2212') + Math.abs(n)));
  // A tile 4 or 5 wide fits five buttons: the sleep timer, or the two jumps.
  const skips = t.skip && (spot.w >= 6 || (spot.w >= 4 && !t.sleep && !t.heard)) ? [by(-10, 'Back 10 seconds'), by(30, 'On 30 seconds')] : [];
  if (spot.h < 4 || spot.w < 4) return (d) => { if (t.heard) heardSee(d[service] || {}); return tick(d); }; // a low player has room for two buttons
  if (skips.length) {
    main.before(skips[0]); main.after(skips[1]);
    // The row has room for about one button in 62 pixels: shuffle and repeat give way on a narrower tile.
    if (spot.w < 9) node.classList.add('skipping');
    // More buttons than fit beside the cover, which was squeezed until it lay over the song: they go under both.
    if (node.matches('.full.roomy:not(.tall)')) node.classList.add('controlsUnder');
  }
  const more = (t.sleep || t.heard) && press(t.sleep ? 'moon' : 'list', t.sleep ? 'Sleep timer' : 'Played here', () => mediaMore(t, service)), till = t.sleep && h('small.sleepAt');
  if (more) { more.classList.add('sleepBtn'); if (till) more.append(till); bar.append(more); }
  return (d) => {
    const r = tick(d), m = d[service] || {}, x = t.sleep && sleepNow(), mine = !!x && x.service === service;
    if (t.heard) heardSee(m);
    skips.forEach((b) => { b.disabled = !(m.length > 0); });
    if (till) { more.classList.toggle('lit', mine); setText(till, !mine ? '' : x.song ? 'end' : hhmm(x.at)); }
    return r;
  };
}, ['sleep', 'skip', 'heard']);

/* ---------- Buttons that go back by themselves ---------- */

const backId = (t) => 'button:' + t.id;
LATER_DOES.steps = async (a, late) => {
  const steps = late > MIC_LATE ? a.steps.filter((s) => !opensMic(s)) : a.steps;
  if (steps.length) { const r = await autoSteps(a.rule, steps, 5); if (r === undefined || r === false) return; }
  localStorage.setItem(a.key, '0');
  layout();
};
// After a button that switches has been tapped (tiles.js): on, it is set to go off; off, that is dropped.
function buttonBack(t, on) {
  const min = Number(t.offAfter) || 0;
  if (!on || !min || t.follow) return laterDrop(backId(t));
  if (!(t.stepsOff || []).every(mayAlone)) return toast('It will not switch back by itself: by itself it may only change lights, sound, voice and scenes.');
  laterSet(backId(t), Date.now() + min * 60000, 'steps', { rule: backId(t), steps: t.stepsOff || [], key: 'button:' + t.id });
}

/* ---------- Readings: tell me, and the last hour ---------- */

ALERT_NAMES.sensor = 'Readings';
SOUND_KINDS.push(['sensor', 'A reading passes its limit', 'Reading']);
SOUND_APPS.sensor = 'Windows system tools';
SOUND_SUGGEST.sensor = 'headsup';
const warners = () => tilesWith(['sensor'], 'warnWay').filter((t) => Number(t.warn)); // an empty level is saved as 0, and means none
for (const s of READINGS) keepService(s, () => warners().length > 0);
const warnState = new Map(); // tile + reading -> { over, told, fine }
function warnTick() {
  const tiles = warners();
  if (!tiles.length) { warnState.clear(); return; }
  if (!mayAct()) return;
  const now = Date.now();
  unwatched(() => {
    for (const t of tiles) for (const m of chosen(t)) {
      const k = t.id + '|' + m.id, s = warnState.get(k) || {}, shown = Number(reading(m, t)[0]), over = t.warnWay === 'below' ? shown < Number(t.warn) : shown > Number(t.warn);
      warnState.set(k, s);
      if (!over) { s.over = 0; s.fine = s.fine || now; if (now - s.fine > 5 * 60000) s.told = false; continue; }
      s.fine = 0; s.over = s.over || now;
      if (s.told || now - s.over < 60000) continue;
      s.told = true;
      const name = (t.names && t.names[m.id]) || m.name, [v, u] = reading(m, t);
      devAlert({ kind: 'sensor', mark: '\u{1F4CA}', word: String(name).toUpperCase(), line: v + (u ? ' ' + u : '') + ', ' + (t.warnWay === 'below' ? 'below ' : 'above ') + t.warn + ' for a minute', color: '#e0a100', tap: () => sensorMore(t) });
      alertSound('sensor', k + ':' + now, null, name + ' ' + v + ' ' + u);
      return; // one at a time
    }
  });
}
function sensorMore(t) {
  const p = popup(t.label || 'The last hour'), all = chosen(t).slice(0, 6), apps = h('div.rows', null, h('p.sub', null, 'Measuring...'));
  p.body.classList.add('sensorMore');
  p.body.append(...(all.length ? all.map((m) => {
    const hour = S.hour[m.id], list = hour && hour.list.length > 1 ? hour.list : S.history[m.id] || [], word = (v) => reading({ ...m, value: v }, t).join(' ').replace(' %', '%').trim(), box = h('div.sensorHour');
    box.innerHTML = '<svg viewBox="0 0 100 40" preserveAspectRatio="none"><polyline/></svg>';
    if (list.length > 1) box.querySelector('polyline').setAttribute('points', graph(list, m.max));
    box.prepend(h('div.sensorHead', null, h('b', null, (t.names && t.names[m.id]) || m.name), h('span', null, word(m.value)),
      h('span.sub', null, list.length > 1 ? 'Low ' + word(Math.min(...list)) + ', high ' + word(Math.max(...list)) + (hour && hour.list.length > 1 ? ', ' + Math.max(1, Math.round(hour.list.length / 2)) + ' min' : ', the last minute') : 'Nothing kept yet')));
    return box;
  }) : [h('p.sub', null, 'No reading just now.')]), h('b.sensorApps', null, 'Busiest apps now'), apps);
  let tries = 0;
  const fill = () => {
    if (!apps.isConnected) return;
    if (tries++ % 5 === 0) api('do', { service: 'system', action: 'watchTop', args: { by: '' } }).catch(() => {});
    const list = unwatched(() => (S.data.system && S.data.system.top) || []).slice(0, 5);
    if (list.length) apps.replaceChildren(...list.map((a) => h('button.row', { onclick: () => topAppSheet(a) }, icon('chip'), h('div', null, h('span', null, a.title || topAppName(a.name)), h('span.sub', null, a.value + '% processor, ' + topAmount(a.mb) + ' memory')))));
    else if (tries > 8) apps.replaceChildren(h('p.sub', null, 'This PC did not say just now.'));
    if (tries < 60) setTimeout(fill, 2000);
  };
  fill();
}
addTo('sensor', [['warnWay', 'Tell me when a reading here stays', 'select', () => [['', 'Do not tell me'], ['above', 'Above the level'], ['below', 'Below the level']]],
  ['warn', 'Level, in the numbers this tile shows', 'number', null, (t) => t.warnWay], ['more', 'Tap for the last hour and the busiest apps', 'check']], (t, node) => {
  if (!t.more) return;
  node.classList.add('tapsOpen');
  node.addEventListener('click', (e) => { if (!S.editing && !e.target.closest('button')) sensorMore(t); });
});

/* ---------- Speed test: against what you pay for, and once a day ---------- */

const DAILY = 'cc-speed-day';
const dailyAt = (t) => { const m = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/.exec(String(t.daily || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
function dailySpeed() {
  const t = tilesWith(['speed'], 'daily').find((x) => dailyAt(x) !== null);
  if (!t || !mayAct()) return;
  const now = new Date(), mins = now.getHours() * 60 + now.getMinutes() - dailyAt(t), day = now.toDateString();
  if (mins < 0 || mins > 180 || stored(DAILY, '') === day) return;
  const f = unwatched(() => S.data.foreground) || {}, dc = unwatched(() => S.data.discord) || {}, sp = unwatched(() => S.data.speed) || {};
  if (f.game || f.locked || dc.channel || sp.state === 'running') return; // looked at again each minute, for three hours
  localStorage.setItem(DAILY, JSON.stringify(day));
  act('speed', 'start');
}
addTo('speed', [['plan', 'The download speed you pay for, in Mbps', 'number'], ['daily', 'Test by itself once a day at (such as 13:30). A fast line can use 1 GB a test', 'text']], (t, node, spot, tick) => {
  if (!(t.plan > 0)) return;
  const line = h('span.sub.speedPlan'), under = h('span.sub.speedPlan.under'); // beside the dial, or under it on a tile with no room beside
  node.querySelector('.speedStats').append(line);
  if (spot.h < 6 && spot.h >= 4) node.append(under);
  return (d) => {
    tick(d);
    const s = d.speed || {}, last = s.state === 'done' && s.down != null ? s.down : ((s.past || [])[0] || {}).down;
    for (const x of [line, under]) setText(x, last > 0 && s.state !== 'running' ? Math.round((100 * last) / t.plan) + '% of ' + t.plan : '');
  };
}, []);

/* ---------- Clock: what is next, and breaks ---------- */

// The soonest of the next meeting today and any timer or alarm running on this screen.
function clockNext(d) {
  const all = [], e = holdMeeting();
  void (d && d.calendar); // looked at here, so the calendar is asked for while this clock is on screen
  if (e) all.push([e.start, typeof calTitle === 'function' ? calTitle(e, tilesOfType('calendar').some((c) => c.hide)) : 'Meeting']);
  for (const t of tilesOfType('timer')) { const v = stored('timer:' + t.id, null); if (v && v.end > Date.now()) all.push([v.end, v.name || t.label || 'Timer']); }
  all.sort((a, b) => a[0] - b[0]);
  return all.length ? hhmm(all[0][0]) + ' ' + all[0][1] : '';
}
ALERT_NAMES.breaks = 'Break';
SOUND_KINDS.push(['breaks', 'Time for a break', 'Break']);
SOUND_APPS.breaks = 'Everyday';
SOUND_SUGGEST.breaks = 'marimba';
const breakers = () => tilesWith(['clock'], 'breaks');
keepService('foreground', () => breakers().length > 0);
const sitting = { from: 0, told: 0 };
function breakTick() {
  const t = breakers()[0], f = t && unwatched(() => S.data.foreground);
  if (!t) { sitting.from = 0; return; }
  if (!f || !mayAct()) return;
  const now = Date.now();
  if (!sitting.from || f.locked || f.idleMin >= 5) { sitting.from = now; return; }
  const min = Number(t.breaks), dc = unwatched(() => S.data.discord) || {};
  if (now - sitting.from < min * 60000 || now - sitting.told < 10 * 60000 || f.game || dc.channel) return;
  sitting.told = now;
  devAlert({ kind: 'breaks', mark: '\u{1F33F}', word: 'TIME FOR A BREAK', line: 'About ' + Math.round((now - sitting.from) / 60000) + ' minutes without one', color: '#2fa36b', more: ['Not today', () => { sitting.from = now; sitting.told = new Date().setHours(23, 59, 0, 0); }] });
  alertSound('breaks', 'break:' + now);
}
addTo('clock', [['next', 'Show what is next: a meeting, alarm or timer', 'check'],
  ['breaks', 'Remind me to take a break', 'select', () => [['', 'No'], ['30', 'After 30 minutes'], ['45', 'After 45 minutes'], ['60', 'After an hour'], ['90', 'After an hour and a half']]]], (t, node, spot, tick) => {
  if (!t.next || spot.w < 3) return;
  const old = node.querySelector('.clockLine'), side = node.querySelector('.clockSide') || node, line = old && spot.h < 4 ? old : h('span.sub.clockLine.clockNext');
  if (line !== old) { side.append(line); side.classList.add('hasLine'); }
  return (d) => { tick(d); const next = clockNext(d); if (next || line !== old) setText(line, next); };
});

/* ---------- Weather: rain soon, what to take, tomorrow, air and pollen ---------- */

// Times come as the place's own, written "2026-01-31T15:15"; w.zone is how far that is from UTC, in ms.
const placeMs = (s, w) => Date.parse(s + ':00Z') - (w.zone || 0);
// Rain in the next two hours: { from, to } as the place's own times and ms; null when none is due. to is '' when it goes on past them.
function rainSoon(w, now) {
  const q = 15 * 60000, list = (w.quarters || []).map(([t, mm]) => ({ t, mm, at: placeMs(t, w) })).filter((x) => x.at + q > now && x.at < now + 2 * 3600000), i = list.findIndex((x) => x.mm >= 0.1);
  if (i < 0) return null;
  const dry = list.findIndex((x, n) => n > i && x.mm < 0.1);
  return { at: list[i].at, from: list[i].t.slice(11, 16), to: dry < 0 ? '' : list[dry].t.slice(11, 16), now: list[i].at <= now };
}
const rainWords = (r) => (!r ? '' : r.now ? (r.to ? 'Rain until ' + r.to : 'Rain for 2 hours or more') : 'Rain from ' + r.from + (r.to ? ' to ' + r.to : ''));
// The one thing worth taking or wearing, from the next twelve hours.
function weatherAdvice(w, t) {
  if (!w.hours || !w.hours.length) return '';
  const c = (s) => { const n = parseInt(s, 10); return t.fahrenheit ? ((n - 32) * 5) / 9 : n; };
  if (w.rainAt) return w.rainAt === 'now' ? 'Take an umbrella' : 'Umbrella ' + w.rainAt;
  if (w.gusts >= 60) return 'Strong gusts, ' + windText(w.gusts, t);
  const low = w.hours.reduce((a, b) => (c(b.temp) < c(a.temp) ? b : a)), drop = c(w.now) - c(low.temp);
  if (c(low.temp) <= 5 && drop >= 5) return 'Cold later: ' + low.temp + ' at ' + low.time;
  if (w.uv >= 6 && !w.night) return 'Strong sun, UV ' + Math.round(w.uv);
  if (c(low.temp) <= 3) return 'Wrap up, ' + low.temp + ' at ' + low.time;
  return w.hours.some((x) => x.rain >= 30) ? 'A small chance of rain' : 'Dry for the next 12 hours';
}
const airs = {}; // town -> { next, ... }
const AIR_BANDS = [[20, 'good'], [40, 'fair'], [60, 'moderate'], [80, 'poor'], [100, 'very poor'], [Infinity, 'extremely poor']];
const POLLEN = { grass: [30, 50, 150], birch: [40, 80, 200] }; // where medium, high and very high begin, in grains per cubic metre
const pollenWord = (kind, n) => ['low', 'medium', 'high', 'very high'][POLLEN[kind].filter((x) => n >= x).length];
function airNow(city) {
  const a = airs[city] || (airs[city] = { next: 0 }), town = towns[city];
  if (!town || Date.now() < a.next) return a;
  a.next = Date.now() + 3600000;
  fetch('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + town.latitude + '&longitude=' + town.longitude + '&current=european_aqi,grass_pollen,birch_pollen&timezone=auto')
    .then((r) => { if (!r.ok) throw new Error('air'); return r.json(); }).then((r) => {
      const c = r.current || {};
      a.aqi = c.european_aqi; a.word = c.european_aqi == null ? '' : AIR_BANDS.find(([top]) => c.european_aqi <= top)[1];
      a.pollen = Object.keys(POLLEN).filter((k) => c[k + '_pollen'] != null).map((k) => ({ kind: k, n: c[k + '_pollen'], word: pollenWord(k, c[k + '_pollen']) }));
      a.failed = false;
    }).catch(() => { a.failed = true; a.next = Date.now() + 5 * 60000; });
  return a;
}
function airWords(a) {
  if (!a.word) return a.failed ? 'Air quality could not be read' : '';
  const worst = (a.pollen || []).filter((p) => p.word !== 'low').sort((x, y) => y.n / POLLEN[y.kind][0] - x.n / POLLEN[x.kind][0])[0];
  return 'Air ' + a.word + (worst ? ', ' + worst.kind + ' pollen ' + worst.word : '');
}
// The first dry stretch by day, in the hours already read: for a walk or the washing.
function dryHours(w) {
  let best = null, run = null;
  for (const x of w.hours || []) {
    const hr = Number(x.time.slice(0, 2)), ok = (x.rain || 0) < 25 && hr >= 7 && hr < 21;
    if (ok) run = run ? { ...run, n: run.n + 1 } : { from: x.time, n: 1 }; else run = null;
    if (run && (!best || run.n > best.n)) best = run;
  }
  return best && best.n >= 2 ? 'from ' + best.from + ', ' + best.n + ' h' : '';
}
addTo('weather', [['soon', 'Rain in the next two hours, to the quarter hour', 'check'], ['rainPop', 'Tell me shortly before it rains', 'check'], ['advice', 'What to take, in one line', 'check'], ['evening', 'Show tomorrow from 18:00', 'check'], ['air', 'Air quality and pollen', 'check']],
  (t, node, spot, tick) => {
    if (!t.soon && !t.advice && !t.evening && !t.air) return;
    const [now, text, range] = node.querySelector('.weatherText').children, mark = node.querySelector('.skyNow'), air = t.air && spot.h >= 3 && h('span.sub.wxAir');
    if (air) range.after(air);
    if (air && spot.h < 6) node.querySelectorAll('.weatherFacts').forEach((n) => n.remove()); // its place is taken
    return (d) => {
      tick(d);
      const w = weather(t.city, t.fahrenheit);
      if (air) setText(air, t.city ? airWords(airNow(t.city)) : '');
      if (!w.days) return;
      const next = t.evening && new Date().getHours() >= 18 && w.days[1];
      if (next) {
        setText(now, next.hi); setText(text, 'Tomorrow, ' + next.sky.toLowerCase()); setText(range, 'Low ' + next.lo + (next.rain >= 20 ? ', ' + next.rain + '% rain' : ''));
        if (mark && mark.isConnected) setText(mark, next.icon);
      }
      const rain = t.soon && !w.stale ? rainWords(rainSoon(w, Date.now())) : '';
      const line = rain || (!next && t.advice && !w.stale ? weatherAdvice(w, t) : '');
      if (line) setText(range, line);
    };
  });
// Its page: the rain by the quarter hour, the best dry hours, and the air.
function weatherMore(t, w) {
  const parts = [], rain = t.soon && rainSoon(w, Date.now()), dry = t.advice && dryHours(w), a = t.air && airs[t.city];
  if (t.soon) {
    const list = (w.quarters || []).filter(([x]) => placeMs(x, w) + 900000 > Date.now()).slice(0, 8), top = Math.max(0.5, ...list.map(([, mm]) => mm));
    parts.push(h('div.wxSoon', null, h('b', null, rain ? rainWords(rain) : 'No rain due in the next 2 hours'), rain ? h('div.wxBars', null, list.map(([x, mm]) => h('div', { title: mm + ' mm' }, h('i', { style: { height: Math.round((100 * mm) / top) + '%' } }), h('span.sub', null, x.slice(14, 16) === '00' || x.slice(14, 16) === '30' ? x.slice(11, 16) : '')))) : null));
  }
  if (t.advice) parts.push(h('p.sub', null, weatherAdvice(w, t) + (dry ? '. Longest dry spell by day: ' + dry : '')));
  if (a && a.word) parts.push(h('p.sub', null, 'Air quality ' + a.word + ' (' + Math.round(a.aqi) + ' on the European index)' + (a.pollen.length ? '. ' + a.pollen.map((p, i) => (i ? p.kind : p.kind[0].toUpperCase() + p.kind.slice(1)) + ' pollen ' + p.word).join(', ') : '') + '. From CAMS ENSEMBLE through Open-Meteo.'));
  return parts;
}
ALERT_NAMES.weather = 'Weather';
SOUND_KINDS.push(['weather', 'Rain is on its way', 'Rain']);
SOUND_APPS.weather = 'Everyday';
SOUND_SUGGEST.weather = 'harp';
const RAIN_TOLD = 'cc-rain-told';
function rainTick() {
  const tiles = tilesWith(['weather'], 'rainPop').filter((t) => t.city);
  if (!tiles.length || !mayAct() || (unwatched(() => S.data.foreground) || {}).locked) return;
  for (const t of tiles) {
    const w = weather(t.city, t.fahrenheit), r = !w.stale && rainSoon(w, Date.now()), told = stored(RAIN_TOLD, {}) || {}, key = t.city.toLowerCase();
    if (!r) continue;
    // Told once a spell: showers with under three hours between them are one.
    const fresh = !(Date.now() - (told[key] || 0) < 3 * 3600000);
    if (r.now || r.at - Date.now() < 45 * 60000) { told[key] = Date.now(); try { localStorage.setItem(RAIN_TOLD, JSON.stringify(told)); } catch (e) { /* no storage */ } } else continue;
    if (!fresh || r.now) continue;
    devAlert({ kind: 'weather', mark: '\u{1F327}', word: 'RAIN IN ' + Math.max(5, Math.round((r.at - Date.now()) / 300000) * 5) + ' MIN', line: rainWords(r), sub: t.city, color: '#3b82f6', tap: () => weatherSheet(t) });
    alertSound('weather', 'rain:' + key + ':' + r.at, null, rainWords(r));
  }
}

/* ---------- Timers: your own buttons, work and rest, and steps at the end ---------- */

// "Pasta 10, Tea 4, Eggs 6:30" as [{ name, s }], at most six.
const ownTimers = (t) => String(t.mine || '').split(',').map((x) => /^\s*(.*?)\s*(\d{1,3})(?::(\d{2}))?\s*(?:min|m)?\s*$/.exec(x)).filter(Boolean)
  .map((m) => ({ name: m[1].slice(0, 16), s: Number(m[2]) * 60 + Number(m[3] || 0) })).filter((x) => x.s > 0).slice(0, 6);
const roundsOf = (t) => { const m = /^(\d+)-(\d+)-(\d+)$/.exec(t.rounds || ''); return m ? { work: +m[1], rest: +m[2], times: +m[3] } : null; };
const roundsStart = (r) => ({ end: Date.now() + r.work * 60000, length: r.work * 60, turn: 1, ...r });
const turnWords = (v) => (!v || !v.turn ? '' : v.turn % 2 ? 'Work ' + (v.turn + 1) / 2 + ' of ' + v.times : 'Rest');
// A finished timer (tiles.js checkTimers): the next turn, or null when that was the last.
function nextTurn(v) {
  if (!v.turn || v.turn >= v.times * 2 - 1) return null;
  const turn = v.turn + 1, min = turn % 2 ? v.work : v.rest;
  // After the panel was closed a while it does not race through the turns it missed.
  return Date.now() - v.end > 60000 ? null : { ...v, turn, length: min * 60, end: v.end + min * 60000 };
}
function timerTurned(v) {
  devAlert({ kind: 'timer', mark: v.turn % 2 ? '\u{1F4BC}' : '\u2615', word: v.turn % 2 ? 'BACK TO IT' : 'TIME TO REST', line: Math.round(v.length / 60) + ' minutes' + (v.turn % 2 ? ', ' + turnWords(v).toLowerCase() : ''), color: v.turn % 2 ? '#3b82f6' : '#2fa36b' });
  alertSound('timer', 'turn:' + v.end);
}
// Once for each timer that runs out, on this screen: its own steps, and any rule waiting for it.
function timerEnded(key, v) {
  if (Date.now() - v.end > 60000) return; // seen again after a reload
  const t = tilesOfType('timer').find((x) => 'timer:' + x.id === key);
  if (t && (t.done || []).length) autoSteps(key, t.done, 5);
  happened('timer:end', t ? t.id : '');
}
watchFor({ group: 'Everyday', events: { 'timer:end': { label: 'A timer finishes', pick: () => tilesOfType('timer').map((t) => [t.id, t.label || 'Timer']) } } });
addTo('timer', [['mine', 'Your own times, such as: Pasta 10, Tea 4, Eggs 6:30', 'text'],
  ['rounds', 'Work and rest by turns', 'select', () => [['', 'No'], ['25-5-4', '25 and 5 minutes, 4 times'], ['50-10-3', '50 and 10 minutes, 3 times'], ['90-15-2', '90 and 15 minutes, twice'], ['15-3-4', '15 and 3 minutes, 4 times']]],
  ['done', 'When it ends', 'autosteps']], (t, node, spot, tick) => {
  const own = ownTimers(t), rounds = roundsOf(t);
  if (!own.length && !rounds) return;
  const key = 'timer:' + t.id, start = (v) => { localStorage.setItem(key, JSON.stringify(v)); update(); };
  const go = [...(rounds ? [h('button', { onclick: () => start(roundsStart(rounds)) }, rounds.work + ' / ' + rounds.rest)] : []),
    ...own.map((x) => h('button', { onclick: () => start({ end: Date.now() + x.s * 1000, length: x.s, name: x.name }) }, x.name || clock(x.s)))];
  if (spot.w >= 4 && spot.h >= 4 && !t.simple) {
    const old = node.querySelector('.presets'), room = Math.floor((spot.w * CELL - 36) / 100);
    if (old) old.prepend(...go), [...old.children].slice(room).forEach((b) => b.remove());
    else node.append(h('div.presets', null, go.slice(0, room)));
  }
  const ends = node.querySelector('.timerEnds');
  return (d) => {
    tick(d);
    const v = stored(key, null), words = v && v.end > Date.now() && (v.turn ? turnWords(v) : v.name);
    if (ends && words) setText(ends, words + ', ends at ' + hhmm(v.end));
  };
}, ['rounds']);

// Your own times and the turns, in the sheet a timer opens, so a small timer has them too.
const timerOwnChips = (t, start) => [...(roundsOf(t) ? [h('button.chip', { onclick: () => start(roundsStart(roundsOf(t))) }, 'Work and rest')] : []),
  ...ownTimers(t).map((x) => h('button.chip', { onclick: () => start({ end: Date.now() + x.s * 1000, length: x.s, name: x.name }) }, (x.name ? x.name + ' ' : '') + clock(x.s)))];

/* ---------- Power: shut down, restart or sleep later ---------- */

const LATER_WORDS = { shutDown: 'Shut down', restart: 'Restart', sleep: 'Sleep' };
keepService('power', () => true); // every screen warns, whichever one it was set from. The PC keeps this ready anyway, and sends it only when it changes
const powerCancel = async () => { if (await act('power', 'later', { what: '' }) !== undefined) toast('Cancelled. The PC stays on.'); };
function powerLaterRows() {
  const x = S.data.power && S.data.power.later;
  return [{ heading: 'Later', note: x ? LATER_WORDS[x.what] + ' at ' + hhmm(x.at) : 'You are told two minutes before' }, ...(x ? [{ title: 'Cancel it', icon: 'close', tap: powerCancel }] : []),
    ...Object.entries(LATER_WORDS).map(([what, name]) => ({ title: name + ' later', icon: 'clock', stay: true, tap: () => openSheet(name + ' later', () => [{ heading: name + ' in', note: 'Tap twice to confirm. You can cancel until then' },
      ...[[15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [90, '1 hour 30'], [120, '2 hours'], [180, '3 hours']].map(([min, title]) => ({ title, sub: 'At ' + hhmm(Date.now() + min * 60000), icon: 'clock', confirm: true,
        tap: async () => { if (await act('power', 'later', { what, minutes: min }) === undefined) return; toast(name + ' at ' + hhmm(Date.now() + min * 60000) + '. Cancel it under Power.'); } }))]) }))];
}
// Two minutes before: a card of its own at the bottom, so no other pop-up replaces it, with a sound. It stays until the time, a tap
// or Cancel, on every screen, also while editing, while pop-ups are held, or over the idle screen.
let powerTold = 0, powerCard = null;
function powerTick() {
  if (!inWidget || popout || !slotIsReal()) return;
  if (!S.online && powerCard && powerCard.at > Date.now()) return; // no word from the PC for a moment: it still counts
  const x = S.online ? (unwatched(() => S.data.power) || {}).later : null, near = x && LATER_WORDS[x.what] && x.at > Date.now() && x.at - Date.now() <= 125000;
  if (powerCard && (!near || powerCard.at !== x.at)) powerCard.close();
  if (!near || powerTold === x.at) return;
  powerTold = x.at;
  const words = LATER_WORDS[x.what] + ' at ' + hhmm(x.at);
  const box = h('div.spAlert.small.noSwipe.devAlert.powerWarn', { role: 'alert', style: { '--team': '#e0a100', top: 'auto', bottom: '18px', gap: '12px', alignItems: 'center' } },
    h('button.saCard', { onclick: () => card.close() }, h('span.saFx', null, '\u23FB'), h('div.saText', null, h('b.saWord', null, words.toUpperCase()), h('span.saLine', null, 'Save what you are doing'))),
    h('button.pill.saMore', { onclick: () => { card.close(); powerCancel(); } }, 'Cancel'));
  const card = powerCard = { at: x.at, close: () => { if (powerCard === card) powerCard = null; box.classList.add('out'); setTimeout(() => box.remove(), 350); } };
  if (typeof idleWake === 'function') idleWake(true, 'shutdown warning');
  $('stage').append(box);
  alertSound('power', 'later:' + x.at, null, words, true);
}
ALERT_NAMES.power = 'Power';
SOUND_KINDS.push(['power', 'The PC is about to shut down, restart or sleep', 'Power']);
SOUND_APPS.power = 'Windows system tools';
SOUND_DEFAULTS.power = SOUND_SUGGEST.power = 'headsup';

/* ---------- Rules to start from ---------- */

const step = (text, body) => ({ kind: 'control', text, body: JSON.stringify(body || {}) });
const RULE_IDEAS = () => [
  ['Pause the music when I lock the PC', { event: 'pc:locked', steps: [step('media.pause')] }],
  ['Quiet speakers at 22:30', { event: 'clock', only: '22:30', steps: [step('audio.volume', { flow: 'out', value: 20 })] }],
  ['Hold pop-ups when a game comes to the front', { event: 'game:front', steps: [step('panel.hold', { minutes: 60 })] }],
  ['Show pop-ups again when I leave the game', { event: 'game:left', steps: [step('panel.holdEnd')] }],
  ...(typeof lightList === 'function' && lightList().length ? [
    ['Flash the lights when a timer finishes', { event: 'timer:end', steps: [{ ...step('lights.flash', { id: '', color: '#30a46c', seconds: 3, style: 'flash' }), nl: 'flash' }] }],
    ['Lights off when I lock the PC', { event: 'pc:locked', steps: [step('lights.power', { value: false })] }],
    ['Lights at 30% when a game comes to the front', { event: 'game:front', steps: [step('lights.brightness', { value: 30 })] }]] : [])
];

/* ---------- Every second, and every ten ---------- */

let moreSlow = 0;
function moreTick() {
  if (!inWidget || popout || !S.config) return;
  safely(laterTick); safely(sleepTick); safely(powerTick);
  if (Date.now() - moreSlow < 10000) return;
  moreSlow = Date.now();
  safely(warnTick); safely(breakTick); safely(rainTick); safely(dailySpeed);
}
if (inWidget && !popout) { setInterval(moreTick, 1000); setInterval(() => safely(duckTick), 2000); setTimeout(() => safely(pushBack), 4000); }

/* ---------- Prism lighting (SteelSeries GG), opened from Sonar ---------- */
const PRISM_KINDS = [['solid', 'One colour'], ['shift', 'Moving colours'], ['breathe', 'Breathing'], ['screen', 'Your screen'], ['off', 'Off']], PRISM_SPEEDS = ['Slow', 'Medium', 'Fast'];
const prismKind = { SINGLE_COLOR: 'solid', COLOR_SHIFT: 'shift', BREATHE: 'breathe', REFLECT: 'screen', OFF: 'off' };
const prismBar = (colours) => { const c = colours && colours.length ? colours : ['#000000']; return c.length > 1 ? 'linear-gradient(90deg, ' + c.join(', ') + ')' : c[0]; };
function prismPage() {
  const mine = h('button.pill.quiet', { onclick: () => act('prism', 'mine') }, 'Back to my own lighting');
  return sheetFor('prism', () => sheetPage('Prism lighting', [mine], (box) => {
    const has = () => { const d = S.data.prism; return d && !d.error && d.looks ? d : null; };
    const problem = h('span.sub'), gg = appButton('gg'), empty = h('div.lwEmpty', null, h('span.connMark.big', null, icon('light')), h('b', null, 'SteelSeries Prism'), problem, gg);
    const left = h('div.pgCol'), main = h('div.pgCol.pgWide'), side = h('div.pgCol');
    let device = '', kind = 'solid', colours = [], speed = 1, key = '';
    const plain = () => kind === 'off' || kind === 'screen'; // no colours to choose
    const send = () => { if (plain() || colours.length) act('prism', 'set', { device, kind, colours: plain() ? [] : colours, speed }); };
    const start = () => { // from what the device shows now
      const d = has(), x = d && (d.devices.find((v) => v.id === device) || d.devices[0]);
      kind = (x && !x.preset && prismKind[x.kind]) || 'solid';
      colours = x && !plain() ? [...new Set(x.colours)].filter((c) => c !== '#000000').slice(0, 6) : [];
    };
    const chip = (name, on, tap) => h('button.pill' + (on ? '' : '.quiet'), { 'aria-pressed': String(!!on), onclick: tap }, name);
    const again = () => { key = ''; update(); };
    const tap = (hex) => {
      if (plain()) kind = 'solid';
      if (kind === 'solid') colours = [hex];
      else if (!colours.includes(hex)) colours = [...colours, hex].slice(-6);
      else if (colours.length > 1) colours = colours.filter((c) => c !== hex);
      send(); again();
    };
    const bright = fader({ label: 'Brightness', icon: 'light', across: true, slow: 800, get: () => { const d = has(); return d ? { value: d.level, muted: false } : null; }, set: (value) => act('prism', 'level', { value }), tap: () => {} });
    const draw = (d) => {
      const sync = h('button.pgSwitch' + (d.sync ? '.on' : ''), { role: 'switch', 'aria-checked': String(d.sync), 'aria-label': 'Follow Nanoleaf', disabled: !d.lights.length, onclick: () => act('prism', 'sync', { value: !d.sync }) }, h('i'));
      const join = h('button.pgSwitch' + (d.pc ? '.on' : ''), { role: 'switch', 'aria-checked': String(!!d.pc), 'aria-label': 'Join PC screen sync', onclick: () => act('prism', 'pc', { value: !d.pc }) }, h('i'));
      const light = d.lights.some((l) => l.id === d.light) ? d.light : (d.lights[0] || {}).id;
      const looks = h('div.rows.pgRows'), ready = h('div.rows.pgRows');
      fillRows(looks, d.looks.map((l) => ({ title: l.name, sub: l.name === 'TileDock' ? 'What you set here' : l.name === 'TileDock screen' ? 'Used during PC screen sync' : '', icon: 'star', active: l.active, stay: true, choice: 'look', tap: () => act('prism', 'look', { id: l.id }) })), () => {});
      const shown = d.devices.filter((x) => !device || x.id === device);
      fillRows(ready, d.presets.map((p) => ({ title: p.name, color: prismBar(p.colours), active: shown.length > 0 && shown.every((x) => x.preset === p.id), stay: true, choice: 'ready', tap: () => act('prism', 'preset', { device, id: p.id }) })), () => {});
      left.replaceChildren(
        pgCard('Follow Nanoleaf', sync, h('p.nlNote', null, !d.lights.length ? 'Connect a Nanoleaf light over Wi-Fi first.' : d.sync && d.note ? d.note + '. Your devices keep their last colours.' : 'Your devices take the colours, brightness and on or off of this light, within a few seconds.'),
          d.lights.length > 1 ? h('div.nlRow', null, ...d.lights.map((l) => chip(l.name, l.id === light, () => act('prism', 'sync', { value: d.sync, light: l.id })))) : null),
        pgCard('Join PC screen sync', join, h('p.nlNote', null, d.screen ? 'Showing your screen now. Your lighting comes back when PC screen sync stops.' : 'When Nanoleaf PC screen sync starts, your devices show the screen too. When it stops, your lighting comes back.')),
        pgCard('Looks saved in GG', '', looks));
      const pick = colourPicker(() => (plain() ? '' : colours[colours.length - 1] || ''), tap);
      [...pick.node.querySelectorAll('.nlSwatch')].forEach((b, i) => { const on = !plain() && colours.includes(COLORS[i][1]); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      main.replaceChildren(
        pgCard('Devices', '', h('div.nlRow', null, ...[{ id: '', name: 'All' }, ...d.devices].map((x) => chip(x.name, x.id === device, () => { device = x.id; start(); again(); }))),
          ...shown.map((x) => h('div.prismNow', null, h('span', null, x.name + (x.kind === 'REFLECT' ? ': your screen' : '')), x.kind === 'REFLECT' ? null : h('i', { style: { background: prismBar(x.colours) } })))),
        pgCard('Lighting', '', h('div.nlRow', null, ...PRISM_KINDS.map(([k, name]) => chip(name, k === kind && !shown.some((x) => x.preset), () => { kind = k; if (k === 'solid') colours = colours.slice(-1); send(); again(); }))), pick.node,
          h('p.nlNote', null, kind === 'shift' || kind === 'breathe' ? 'Tap up to six colours. Tap one again to take it out.' : kind === 'screen' ? 'Prism matches the colours on your screen. Tap a colour to go back to one.' : 'Tap a colour.'),
          kind === 'shift' || kind === 'breathe' ? h('div.nlRow', null, ...PRISM_SPEEDS.map((name, i) => chip(name, i === speed, () => { speed = i; send(); again(); }))) : null, bright.node));
      side.replaceChildren(pgCard('Ready-made', 'From Prism', ready));
    };
    let first = true;
    const update = () => {
      const d = has();
      mine.hidden = !d || !d.ours;
      if (!d || !d.devices.length) {
        setText(problem, d ? 'No lit SteelSeries devices are connected.' : (S.data.prism && S.data.prism.error) || 'Asking SteelSeries GG...');
        gg.show(S.data.prism && S.data.prism.error ? S.data : {});
        if (box.firstChild !== empty) box.replaceChildren(empty);
        key = '';
        return;
      }
      if (device && !d.devices.some((x) => x.id === device)) device = '';
      if (first) { first = false; start(); }
      if (box.firstChild !== left) box.replaceChildren(left, main, side);
      const k = JSON.stringify([d.looks, d.devices, d.pc, d.screen, d.sync, d.light, d.lights, d.note]);
      if (k !== key) { key = k; draw(d); }
      bright.update(S.data);
    };
    return update;
  }));
}

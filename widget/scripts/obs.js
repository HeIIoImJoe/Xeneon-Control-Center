// OBS Studio (companion\Obs.cs, over obs-websocket v5): scenes, stream, record and replay buffer with timers, audio
// sources with mute and volume, and OBS's stats. Pop-ups for going live, recording, drops, replays and performance.

APP_NAMES.obs = 'OBS Studio'; // the Open OBS Studio button (core.js appButton, companion\Apps.cs)

const obsNow = (d) => (d || S.data).obs || {};
const obsUp = (d) => obsNow(d).status === 'connected';
const obsTypes = ['obs', 'obsscenes', 'obsaudio', 'obsbutton', 'obsstats'];

// How long an output has run, in ms: OBS's own count when last asked, plus the time since while it runs.
function obsElapsed(o) {
  if (!o || !o.active) return 0;
  const running = (o.state === 'live' || o.state === 'recording' || o.state === 'reconnecting') && !o.paused;
  return (o.ms || 0) + (running && o.at ? Math.max(0, Date.now() - o.at) : 0);
}
const obsTime = (o) => clock(obsElapsed(o) / 1000);

// One line on how OBS is: for tiles and the top bar.
function obsStatus(d) {
  const o = obsNow(d);
  if (o.error) return 'OBS could not be read. Trying again...';
  switch (o.status) {
    case 'connected': return '';
    case undefined: return 'Starting...';
    case 'setup': return 'Connect OBS under Connections in the editor';
    case 'connecting': return 'Connecting to OBS...';
    default: return o.problem || 'OBS is not connected';
  }
}

// Asks the companion without a message on screen when it fails (stills of scenes).
async function obsAsk(action, args) {
  try { return (await api('do', { service: 'obs', action, args: args || {} })).result; } catch (e) { return null; }
}

// Taking a scene: straight to air, or lined up first in OBS's Studio Mode when the tile asks for that.
const obsTake = (t, name) => act('obs', t.previewFirst && obsNow().studio ? 'preview' : 'scene', { name });
const OBS_PREVIEW = ['previewFirst', 'In OBS\'s Studio Mode, a tap lines a scene up first (then press Transition)', 'check'];

// A stop asks for a second tap within 3 seconds (unless the tile says otherwise), so a stray touch never ends a stream.
// Going live asks too: a stream cannot be taken back.
function obsArmed(button, t, go, live) {
  let armed = 0;
  return () => {
    const o = obsNow();
    const stopping = button.dataset.on === '1';
    if ((stopping ? !t.noConfirm : live && o && o.status === 'connected') && Date.now() - armed > 3000) {
      armed = Date.now();
      button.classList.add('armed');
      toast(stopping ? 'Tap again to stop.' : 'Tap again to go live.');
      setTimeout(() => button.classList.remove('armed'), 3000);
      return;
    }
    armed = 0;
    button.classList.remove('armed');
    if (!o || o.status !== 'connected') return toast(obsStatus() || 'OBS is not connected.');
    go();
  };
}

/* ---------- Marked moments, a break, and the card before going live ---------- */

const obsAny = (key) => obsTypes.flatMap((x) => tilesOfType(x)).find((t) => t[key]);
const obsRuns = (o) => !!((o.stream && o.stream.active) || (o.record && o.record.active));
const obsStamp = (ms) => { const s = Math.floor(ms / 1000), two = (n) => String(n).padStart(2, '0'); return Math.floor(s / 3600) + ':' + two(Math.floor(s / 60) % 60) + ':' + two(s % 60); };
// Where a moment is: in the recording where there is one (that is the file to look in), otherwise in the stream.
const obsMarkAt = (m) => obsStamp(m.record >= 0 ? m.record : m.stream);

async function obsMark(t) {
  const m = await act('obs', 'mark');
  if (!m) return;
  toast('Marked at ' + obsMarkAt(m) + (m.chapter ? ', with a chapter in the recording.' : '.'));
  // A Twitch marker too, when asked for and allowed. If Twitch says no the moment is still on the list here.
  if (t.markTwitch && m.stream >= 0 && typeof stHas === 'function' && stHas('twitch', 'channel:manage:broadcast')) api('do', { service: 'streams', action: 'marker', args: {} }).catch(() => {});
}
const obsMarksText = (list) => list.map((m) => [m.record >= 0 ? obsStamp(m.record) + (m.stream >= 0 ? ' (stream ' + obsStamp(m.stream) + ')' : '') : obsStamp(m.stream), m.word].filter(Boolean).join('  ')).join('\r\n');
const obsMarkRows = (get) => {
  const box = h('div.rows.obsMarks');
  let key = '';
  const draw = () => {
    const list = get(), next = JSON.stringify(list.map((m) => m.n));
    if (next === key) return;
    key = next;
    box.replaceChildren(...list.map((m) => {
      const word = h('input', { type: 'text', maxLength: 60, value: m.word || '', placeholder: 'A word to remember it by', 'aria-label': 'Note for ' + obsMarkAt(m), autocomplete: 'off' });
      word.onchange = () => { m.word = word.value.trim(); act('obs', 'markWord', { n: m.n, word: word.value }); };
      return h('div.obsMarkRow', null, h('b', null, obsMarkAt(m)), word);
    }));
  };
  draw();
  return { node: box, draw };
};
const obsCopyMarks = (get) => h('button.pill', { onclick: () => copyText(obsMarksText(get())) }, icon('copy'), h('span', null, 'Copy the list'));
function obsMarksSheet() {
  const at = sheetLayer(), get = () => obsNow().marks || [], rows = obsMarkRows(get);
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Marked moments')),
    h('p.sub', null, 'Kept until the next stream or recording starts, or the app closes.'), h('div.obsCopy', null, obsCopyMarks(get)), rows.node);
  const timer = setInterval(() => { if (!rows.node.isConnected || $('sheet').hidden) return clearInterval(timer); rows.draw(); }, 1000);
}

// How the last stream or recording went: only numbers OBS gave.
const obsWent = (l) => [obsStamp(l.ms), l.lostPct + '% of frames lost', l.kbps ? (l.kbps / 1000).toFixed(1) + ' Mb/s' : ''].filter(Boolean).join(' · ');
function obsLastSheet() {
  const l = obsNow().last;
  if (!l) return;
  const at = sheetLayer(), marks = l.marks || [], rows = obsMarkRows(() => marks);
  const line = (k, v) => h('span.obsStat', null, h('small', null, k), h('b', null, v));
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, l.what === 'stream' ? 'Last stream' : 'Last recording')),
    h('div.obsStats.big.obsLast', null, line('Length', obsStamp(l.ms)), line('Frames lost', l.lostPct + '%'), l.kbps ? line('Average bitrate', (l.kbps / 1000).toFixed(1) + ' Mb/s') : null, line('Highest OBS CPU', l.cpu + '%'), l.file ? line('File', l.file) : null),
    ...(marks.length ? [h('div.obsCopy', null, h('b', null, 'Marked moments'), obsCopyMarks(() => marks)), rows.node] : [h('p.sub', null, 'No moments were marked.')]));
}

// A break: the chosen scene, the microphones muted, and a countdown. Back undoes only what the break did (companion\Obs.cs).
async function obsBreak(t) {
  const o = obsNow();
  if (o.pause) return act('obs', 'back');
  if (!t.breakScene) return toast('Choose a break scene in this tile\'s settings.');
  const mics = t.breakMics ? [] : (o.inputs || []).filter((i) => obsIsMic(i.kind)).map((i) => i.name);
  const said = await act('obs', 'break', { scene: t.breakScene, mics, minutes: Number(t.breakMins) || 0, clock: t.breakClock || '' });
  if (said) toast(said);
}
// "4:12", "Over by 0:30", or how long it has been when no length was set.
function obsBreakTime(p) {
  const left = p.until ? p.until - Date.now() : 0;
  return !p.until ? clock((Date.now() - p.since) / 1000) : left >= 0 ? clock(Math.ceil(left / 1000)) : 'Over by ' + clock(-left / 1000);
}
const OBS_BREAK = (when) => [['breakScene', 'Break button: the scene to show', 'select', () => [['', when ? 'Choose a scene' : 'No break button'], ...(obsNow().scenes || []).map((n) => [n, n])], when],
  ['breakMins', 'Break: how many minutes (empty for no countdown)', 'number', null, when || ((t) => !!t.breakScene)], ['breakMics', 'Break: leave the microphones on', 'check', null, when || ((t) => !!t.breakScene)],
  ['breakClock', 'Break: also show the countdown on the stream, in the OBS text source named', 'text', null, when || ((t) => !!t.breakScene)]];

// Everything to look at before going live, on one card. It only ever tells: Go live is there whatever it says.
function obsGoCard(t) {
  const at = sheetLayer(), list = h('div.rows'), go = h('button.pill.obsGo', null, icon('globe'), h('span', null, 'Go live'));
  go.onclick = async () => { at.close(); await act('obs', 'stream', { to: 'start' }); };
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Ready to go live?')), list, h('div.obsGoRow', null, h('button.pill.quiet', { onclick: at.close }, 'Not yet'), go));
  let key = '';
  const draw = () => {
    const o = obsNow(), mics = (o.inputs || []).filter((i) => obsIsMic(i.kind)), open = mics.filter((i) => !i.muted), disk = (o.stats || {}).disk || 0, rb = o.replay || {}, rec = o.record || {};
    const info = typeof stMyInfo === 'function' ? stMyInfo() : null;
    const rows = [
      { ok: open.length > 0, icon: open.length ? 'mic' : 'micOff', title: !mics.length ? 'No microphone in OBS' : open.length ? open.map((i) => i.name).join(', ') + (open.length === 1 ? ' is on' : ' are on') : 'Every microphone is muted', sub: mics.length && !open.length ? 'Tap to unmute ' + mics[0].name : '', tap: mics.length && !open.length ? () => act('obs', 'mute', { input: mics[0].name, muted: false }) : null },
      { ok: true, icon: 'layers', title: 'Starting on ' + (o.scene || 'an unknown scene'), sub: 'Tap to choose another', tap: () => menus.obs[2]() },
      info ? { ok: !!info.title, icon: 'edit', title: info.title || 'No title', sub: [info.game || 'No category', info.edit ? 'tap to change' : ''].filter(Boolean).join(', '), tap: info.edit } : null,
      rb.available ? { ok: rb.active, icon: 'restart', title: rb.active ? 'Replay buffer is on' : 'Replay buffer is off', sub: rb.active ? '' : 'Tap to start it', tap: rb.active ? null : () => act('obs', 'replay', { to: 'start' }) } : null,
      { ok: !(disk > 0 && disk < 10), icon: 'disk', title: disk > 0 ? obsDisk(disk) + ' where OBS records' : 'Disk space not known', sub: rec.active ? 'Recording' : 'Not recording. Tap to record too', tap: rec.active ? null : () => act('obs', 'record', { to: 'start' }) }
    ].filter(Boolean);
    const next = JSON.stringify([rows, obsUp()]);
    if (next === key) return;
    key = next;
    go.disabled = !obsUp();
    list.replaceChildren(...rows.map((r) => h('button.row.obsCheck' + (r.ok ? '' : '.warn'), { onclick: () => r.tap && r.tap() }, icon(r.icon), h('div', null, h('span', null, r.title), h('span.sub', null, r.sub || '')), icon(r.ok ? 'check' : 'warning'))));
  };
  draw();
  const timer = setInterval(() => { if (!list.isConnected || $('sheet').hidden) return clearInterval(timer); if ((obsNow().stream || {}).active) { clearInterval(timer); return at.close(); } draw(); }, 500);
}

// Hold to talk: the microphone is open only while the button is held. The PC mutes it by itself when the "still held"
// messages stop, whatever happened to this screen. Each press has its own number: a "still held" that arrives after the
// "let go" of its press opens nothing.
function obsTalkButton(button, input) {
  let timer = 0, press = '', mic = '';
  const end = () => { if (!timer) return; clearInterval(timer); timer = 0; button.classList.remove('talking'); act('obs', 'talk', { input: mic, on: false, press }); };
  const say = async () => { const mine = press; try { await api('do', { service: 'obs', action: 'talk', args: { input: mic, on: true, press } }); } catch (e) { if (mine !== press) return; const was = timer; clearInterval(timer); timer = 0; button.classList.remove('talking'); if (was) toast(e.message); } };
  button.addEventListener('pointerdown', (e) => {
    e.stopPropagation(); // a long press here is talking, not the panel's "hold to edit" (editor.js) or a swipe
    if (timer || e.button) return;
    if (!obsUp()) return toast(obsStatus() || 'OBS is not connected.');
    if (!input()) return toast('Choose a microphone in this tile\'s settings.');
    try { button.setPointerCapture(e.pointerId); } catch (x) { /* not a real pointer */ }
    button.classList.add('talking');
    mic = input();
    press = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    timer = setInterval(() => { if (!button.isConnected || document.hidden) return end(); say(); }, 1000);
    say();
  });
  for (const on of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(on, end);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
}

// The stream, record, pause and replay buttons, each showing its state and timer. more, with the room: 1 adds Transition
// while OBS is in Studio Mode, 2 the virtual camera too.
function obsControls(t, compact, more) {
  const make = (cls, ic, label) => {
    const b = h('button.obsBtn.' + cls, { 'aria-label': label }, icon(ic), h('span.obsBtnText', null, label), h('span.obsBtnTime'));
    return b;
  };
  const stream = make('stream', 'globe', 'Go live'), rec = make('rec', 'video', 'Record'), pause = make('pause', 'pause', 'Pause');
  const replay = make('replay', 'restart', 'Replay'), save = make('save', 'download', 'Save replay');
  const live = obsArmed(stream, t, () => act('obs', 'stream', { to: stream.dataset.on === '1' ? 'stop' : 'start' }), true);
  stream.onclick = () => (t.goCard && stream.dataset.on !== '1' && obsUp() ? obsGoCard(t) : live()); // the card's own Go live is the second tap
  rec.onclick = obsArmed(rec, t, () => act('obs', 'record', { to: rec.dataset.on === '1' ? 'stop' : 'start' }));
  pause.onclick = () => act('obs', 'record', { to: pause.dataset.on === '1' ? 'resume' : 'pause' });
  replay.onclick = obsArmed(replay, t, () => act('obs', 'replay', { to: replay.dataset.on === '1' ? 'stop' : 'start' }));
  save.onclick = async () => { if (await act('obs', 'replay', { to: 'save' }) !== undefined) toast('Saving the replay...'); };
  const cam = make('cam', 'camera', 'Virtual camera'), cut = make('cut', 'next', 'Transition');
  cam.onclick = () => act('obs', 'virtualcam', { to: cam.dataset.on === '1' ? 'stop' : 'start' });
  cut.onclick = () => act('obs', 'transition');
  const mark = make('mark', 'flag', 'Mark'), rest = make('rest', 'coffee', 'Break');
  mark.onclick = () => obsMark(t);
  rest.onclick = () => obsBreak(t);
  const node = h('div.obsControls' + (compact ? '.compact' : ''), null, cut, stream, rec, pause, replay, save, t.marks ? mark : null, t.breakScene ? rest : null, cam);
  const put = (b, on, text, time) => {
    b.dataset.on = on ? '1' : '';
    b.classList.toggle('on', !!on);
    setText(b.querySelector('.obsBtnText'), text);
    setText(b.querySelector('.obsBtnTime'), time || '');
  };
  return {
    node,
    update(d) {
      const o = obsNow(d), up = obsUp(d), s = o.stream || {}, r = o.record || {}, rb = o.replay || {};
      node.classList.toggle('off', !up);
      put(stream, s.active, s.state === 'reconnecting' ? 'Reconnecting' : s.state === 'starting' ? 'Starting...' : s.state === 'stopping' ? 'Stopping...' : s.active ? 'Live' : 'Go live', s.active ? obsTime(s) : '');
      stream.classList.toggle('warn', s.state === 'reconnecting');
      put(rec, r.active, r.state === 'stopping' ? 'Saving...' : r.paused ? 'Paused' : r.active ? 'Recording' : 'Record', r.active ? obsTime(r) : '');
      put(pause, r.paused, r.paused ? 'Resume' : 'Pause');
      pause.hidden = !r.active;
      put(replay, rb.active, rb.active ? 'Replay on' : 'Replay');
      replay.hidden = !rb.available;
      save.hidden = !rb.active;
      cut.hidden = !(more && o.studio);
      cam.hidden = !(more > 1 && o.vcam && o.vcam.available);
      if (t.marks) { mark.hidden = !obsRuns(o); put(mark, false, 'Mark', (o.marks || []).length ? String(o.marks.length) : ''); }
      if (t.breakScene) put(rest, o.pause, o.pause ? 'I\'m back' : 'Break', o.pause ? obsBreakTime(o.pause) : '');
      put(cam, o.vcam && o.vcam.active, o.vcam && o.vcam.active ? 'Virtual camera on' : 'Virtual camera');
    }
  };
}

// Small stills of scenes, by name, kept a minute so a redrawn tile does not ask OBS again.
const obsShots = new Map();
async function obsShot(name, maxAge) {
  const had = obsShots.get(name);
  if (had && Date.now() - had.at < maxAge) return had.url;
  const url = await obsAsk('shot', { name });
  if (!url) return had ? had.url : '';
  if (obsShots.size > 60) obsShots.clear();
  obsShots.set(name, { url, at: Date.now() });
  return url;
}

// The scenes as a grid of buttons; the one on air is lit, and in Studio Mode the one lined up next is outlined.
// cut: with a Transition button at the end while Studio Mode is on. t.pics: a still on each button, taken when the tile appears and again when its scene is tapped.
function obsSceneGrid(t, max, cut) {
  const grid = h('div.obsScenes' + (t.pics ? '.pics' : ''));
  let key = '';
  const picture = async (b, maxAge) => {
    const url = await obsShot(b.dataset.name, maxAge);
    if (url) b.style.backgroundImage = 'url("' + url + '")';
  };
  return {
    node: grid,
    update(d) {
      const o = obsNow(d), all = o.scenes || [], list = all.slice(0, max || 99), rest = all.length - list.length;
      const next = JSON.stringify([list, rest, o.status, cut && o.studio]);
      if (next !== key) {
        key = next;
        const buttons = list.map((name) => {
          const b = h('button.obsScene', { onclick: () => { obsTake(t, name); if (t.pics) setTimeout(() => picture(b, 0), 1200); } }, h('span', null, name));
          b.dataset.name = name;
          return b;
        });
        grid.replaceChildren(...buttons, ...(rest > 0 ? [h('button.obsScene', { onclick: () => menus.obs[2]() }, h('span', null, '+' + rest + ' more'))] : []),
          ...(cut && o.studio && obsUp(d) ? [h('button.obsScene.cut', { onclick: () => act('obs', 'transition') }, h('span', null, icon('next'), ' Transition'))] : []),
          ...(!all.length && obsUp(d) ? [h('p.problem', null, 'No scenes in OBS yet.')] : []));
        // One at a time, so OBS is never asked for a pile of them at once.
        if (t.pics && obsUp(d)) (async () => { for (const b of buttons.slice(0, 24)) { await picture(b, 60000); if (!grid.isConnected || !grid.contains(b)) return; } })();
      }
      grid.querySelectorAll('.obsScene').forEach((b) => { b.classList.toggle('on', b.dataset.name === o.scene); b.classList.toggle('next', !!o.studio && b.dataset.name === o.preview && o.preview !== o.scene); });
    }
  };
}

// The picture going out: a small still every 3 seconds, only while its tile is on screen and only when switched on.
function obsPicture() {
  const img = h('img.obsPicture', { alt: 'The scene on air', hidden: true });
  let busy = false, turn = 0;
  return {
    node: img,
    async tick() {
      if (!obsUp()) { img.hidden = true; return; } // never an old picture as if it were live
      if (busy || document.hidden || turn++ % 3) return;
      busy = true;
      const url = await obsAsk('shot', {});
      busy = false;
      if (url && obsUp()) { img.src = url; img.hidden = false; }
    }
  };
}

// One switch for each source of the scene on air: lit while it shows.
function obsItemButton(o, i) {
  return h('button.obsItem' + (i.on ? '.on' : ''), { 'aria-label': (i.on ? 'Hide ' : 'Show ') + i.name, onclick: () => act('obs', 'item', { scene: o.itemsOf, id: i.id, on: !i.on }) },
    icon(i.on ? 'check' : 'remove'), h('span', null, i.name));
}

// The switches in a strip under the scenes. It gives way when the scenes need the room (they are in the scene menu too).
function obsSources(grid) {
  const node = h('div.obsItems.hStrip', { hidden: true });
  let key = '';
  return {
    node,
    update(d) {
      const o = obsNow(d), list = obsUp(d) ? o.items || [] : [];
      const next = JSON.stringify([o.itemsOf, list, (o.scenes || []).length]);
      if (next === key) return;
      key = next;
      node.replaceChildren(h('span.sub', null, 'Sources'), ...list.map((i) => obsItemButton(o, i)));
      node.hidden = !list.length;
      requestAnimationFrame(() => { if (!node.hidden && node.isConnected && grid.scrollHeight > grid.clientHeight + 1) node.hidden = true; });
    }
  };
}

// The same switches as a list, over the panel. It follows OBS while it is open.
function obsItemsSheet() {
  const at = sheetLayer(), title = h('b'), rows = h('div.rows');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), title), rows);
  let key = '';
  const draw = () => {
    const o = obsNow(), next = JSON.stringify([o.itemsOf, o.items]);
    if (next === key) return;
    key = next;
    setText(title, 'Sources in ' + (o.itemsOf || 'this scene'));
    rows.replaceChildren(...(o.items || []).map((i) => h('button.row' + (i.on ? '.active' : ''), { onclick: () => act('obs', 'item', { scene: o.itemsOf, id: i.id, on: !i.on }) },
      icon(i.on ? 'check' : 'remove'), h('div', null, h('span', null, i.name), h('span.sub', null, i.on ? 'Showing' : 'Hidden')))), ...((o.items || []).length ? [] : [h('p', null, 'This scene has no sources.')]));
  };
  draw();
  const timer = setInterval(() => { if (!rows.isConnected) return clearInterval(timer); draw(); }, 500);
}

// Hearing a source on this PC (OBS's audio monitoring), and its noise filter.
function obsHear(i) {
  if (i.monitor === 'only') return openSheet(i.name, async () => [
    { heading: 'Only you hear this', note: 'It is not on the stream or the recording' },
    { title: 'You and the stream', icon: 'headphones', tap: () => act('obs', 'monitor', { input: i.name, to: 'both' }) },
    { title: 'Only the stream', icon: 'globe', tap: () => act('obs', 'monitor', { input: i.name, to: 'none' }) }]);
  const to = i.monitor === 'none' ? 'both' : 'none';
  act('obs', 'monitor', { input: i.name, to }).then((r) => { if (r !== undefined) toast(to === 'both' ? 'You hear ' + i.name + ' on this PC. The stream still does too.' : 'You no longer hear ' + i.name + ' through OBS.'); });
}
function obsAudioButtons(i) {
  const small = (on, code, word, label, tap) => h('button.obsAudioBtn' + (on ? '.on' : ''), { 'aria-label': label, onclick: tap }, h('span.icon', null, String.fromCodePoint(code)), h('small', null, word));
  return [
    i.monitor ? small(i.monitor !== 'none', ICONS.headphones, i.monitor === 'only' ? 'Only you' : 'Hear', (i.monitor === 'none' ? 'Hear ' : 'Stop hearing ') + i.name, () => obsHear(i)) : null,
    i.noise ? small(i.noise.on, 0xE71C, 'Noise', 'Noise filter for ' + i.name, () => act('obs', 'noise', { input: i.name, filter: i.noise.name, on: !i.noise.on })) : null
  ].filter(Boolean);
}

// Every audio source, for the ones a tile has no room for: a tap mutes.
function obsAudioSheet() {
  const at = sheetLayer(), rows = h('div.rows');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'OBS audio')), rows);
  let key = '';
  const draw = () => {
    const list = obsNow().inputs || [], next = JSON.stringify(list);
    if (next === key) return;
    key = next;
    rows.replaceChildren(...list.map((i) => h('button.row' + (i.muted ? '' : '.active'), { onclick: () => act('obs', 'mute', { input: i.name, muted: !i.muted }) },
      icon(i.muted ? 'speakerOff' : 'speaker'), h('div', null, h('span', null, i.name), h('span.sub', null, i.muted ? 'Muted' : i.vol + '%')))));
  };
  draw();
  const timer = setInterval(() => { if (!rows.isConnected) return clearInterval(timer); draw(); }, 500);
}

const obsIsMic = (kind) => /input_capture|mic|audio_input/.test(kind || '');

// OBS's audio levels for every mixer on screen. They come apart from the panel's data, so a moving level redraws only its
// own bar and not every tile. OBS's part of the app holds each answer until a level moves, or a second (companion\Obs.cs).
const obsMeters = new Set();
let obsLevelling = false;
async function obsLevels() {
  if (obsLevelling) return;
  obsLevelling = true;
  for (let after = 0; ;) {
    for (const m of obsMeters) if (!m.box.isConnected) obsMeters.delete(m);
    if (!obsMeters.size || !obsUp() || document.hidden) break;
    const at = Date.now();
    let r = null;
    try { r = (await api('do', { service: 'obsmeters', action: 'levels', args: { after } })).result; } catch (e) { /* asked again below */ }
    if (r) { after = r.n; obsMeters.forEach((m) => m.draw(r.levels || {})); }
    await new Promise((done) => setTimeout(done, r ? Math.max(50, 200 - (Date.now() - at)) : 2000));
  }
  obsMeters.forEach((m) => m.draw({}));
  obsLevelling = false;
}

// Audio sources: a fader each (drag or wheel for volume, tap to mute), with OBS's level meter while it shows.
// extras: with the Hear and noise filter buttons beside each fader.
function obsMixer(t, across, max, extras) {
  const box = h('div.obsMixer' + (across ? '.across' : ''));
  const faders = {};
  let key = null; // so the first draw always happens, with no sources too
  const meters = { box, draw(levels) { for (const [name, f] of Object.entries(faders)) f.meter.style.setProperty('--meter', levels[name] || 0); } };
  const kindIcon = (k) => (obsIsMic(k) ? ['mic', 'micOff'] : ['speaker', 'speakerOff']);
  return {
    node: box,
    update(d) {
      const o = obsNow(d), all = (o.inputs || []).filter((i) => !(t.hide || []).includes(i.name)), list = all.slice(0, max || 99), rest = all.length - list.length;
      const next = list.map((i) => i.name + '|' + i.kind + (extras ? JSON.stringify([i.monitor, i.noise]) : '')).join(',') + '|' + rest + (obsUp(d) ? '' : 'off');
      if (next !== key) {
        key = next;
        for (const k of Object.keys(faders)) delete faders[k];
        box.replaceChildren(...list.map((i) => {
          const [on, off] = kindIcon(i.kind);
          const f = fader({
            label: i.name, icon: on, iconOff: off, across, unit: '%',
            get: (dd) => { const x = (obsNow(dd).inputs || []).find((y) => y.name === i.name); return x ? { value: x.vol, muted: x.muted } : null; },
            set: (v) => act('obs', 'volume', { input: i.name, value: v }),
            tap: (muted) => act('obs', 'mute', { input: i.name, muted })
          });
          const meter = h('i.obsMeter');
          f.node.append(meter);
          f.meter = meter;
          faders[i.name] = f;
          const buttons = extras ? obsAudioButtons(i) : [];
          return buttons.length ? h('div.obsChannel', null, f.node, h('div.obsAudioBtns', null, ...buttons)) : f.node;
        }));
        const last = box.lastChild, moreBtn = rest > 0 ? [h('button.obsMore', { 'aria-label': rest + ' more audio sources', onclick: obsAudioSheet }, '+' + rest + ' more')] : [];
        // Beside the last level bar when they lie flat, so it takes no height from anything.
        if (rest > 0 && across && last && !extras) { const row = h('div.obsChannel'); last.replaceWith(row); row.append(last, ...moreBtn); } else box.append(...moreBtn);
        box.classList.toggle('none', !list.length && obsUp(d));
      }
      for (const f of Object.values(faders)) f.update(d);
      if (!t.noMeters && box.isConnected && obsUp(d)) { obsMeters.add(meters); obsLevels(); }
    }
  };
}

// The largest share of frames lost in the last 10 seconds, and what lost them.
function obsDrops(s) {
  const pct = Math.max(s.dropPct || 0, s.encodePct || 0, s.lagPct || 0);
  return { pct, why: !pct ? '' : pct === s.dropPct ? 'network' : pct === s.encodePct ? 'encoder' : 'graphics card' };
}
const obsDisk = (gb) => (gb >= 1024 ? (gb / 1024).toFixed(1) + ' TB' : Math.round(gb) + ' GB') + ' left';

// The numbers OBS reports: CPU, FPS, dropped and late frames (with the reason), bitrate, and the disk it records to.
// room: 0 leaves the disk out unless it is nearly full, 1 has it, 2 has a line for each reason frames are lost.
function obsStatsLine(d, room = 1) {
  const o = obsNow(d), s = o.stats || {};
  if (!obsUp(d)) return [];
  const drop = obsDrops(s), live = o.stream && o.stream.active, low = s.disk > 0 && s.disk < 10;
  return [['CPU', (s.cpu || 0) + '%', s.cpu >= 85], ['FPS', String(s.fps || 0), false],
    ...(room < 2 ? [['Dropped', drop.pct + '%' + (drop.why ? ' (' + drop.why + ')' : ''), drop.pct >= 2]]
      : [...(live ? [['Lost by the network', (s.dropPct || 0) + '%', s.dropPct >= 2]] : []), ['Lost by the encoder', (s.encodePct || 0) + '%', s.encodePct >= 2], ['Lost by the graphics card', (s.lagPct || 0) + '%', s.lagPct >= 2]]),
    ...(o.stream && o.stream.active ? [['Bitrate', s.kbps ? (s.kbps >= 1000 ? (s.kbps / 1000).toFixed(1) + ' Mb/s' : s.kbps + ' kb/s') : '-', false]] : []),
    ['Render', (s.renderMs || 0) + ' ms', false],
    ...(s.disk > 0 && (room || low) ? [['Disk', obsDisk(s.disk), low]] : []),
    ...(room > 1 && live && s.congestion > 0 ? [['Connection strain', s.congestion + '%', s.congestion >= 50]] : [])];
}

// The same numbers in a box, drawn only when one has changed.
function obsDrawStats(box, d, room) {
  const list = obsStatsLine(d, room), key = JSON.stringify(list);
  if (box.obsKey === key) return;
  box.obsKey = key;
  box.replaceChildren(...list.map(([k, v, bad]) => h('span.obsStat' + (bad ? '.bad' : ''), null, h('small', null, k), h('b', null, v))));
}

// Tiles redraw when data arrives; the timers also tick on their own, while something runs (or always, when asked).
function obsTicker(node, run, always) {
  const timer = setInterval(() => {
    if (!node.isConnected) return clearInterval(timer);
    const o = obsNow();
    if (always || o.pause || (o.stream && o.stream.active) || (o.record && o.record.active)) run(S.data);
  }, 1000);
}

const OBS_POPUPS = [
  ['noLive', 'Pop-up when the stream starts or stops', 'checkOff'],
  ['noRec', 'Pop-up when recording starts or stops', 'checkOff'],
  ['noDrop', 'Pop-up when the stream drops or reconnects', 'checkOff'],
  ['noReplay', 'Pop-up when a replay is saved', 'checkOff'],
  ['noPerf', 'Pop-up for dropped frames or high CPU', 'checkOff'],
  ['dropAt', 'Dropped frames warning at (% of frames, 2 if empty)', 'number', null, (t) => !t.noPerf],
  ['cpuAt', 'High CPU warning at (% used by OBS, 90 if empty)', 'number', null, (t) => !t.noPerf],
  ['warnMic', 'Pop-up when a stream or recording starts with every microphone muted', 'check'],
  ['warnDisk', 'Pop-up when less than 10 GB is left while recording', 'check'],
  ['summary', 'Say how it went when a stream or recording ends (tap the pop-up)', 'check']
];
const OBS_MARK = [['marks', 'A Mark button while something runs, to find moments again', 'check'], ['markTwitch', 'Mark on Twitch too, while live (needs Twitch\'s mod tools allowed)', 'check', null, (t) => !!t.marks || t.what === 'mark']];

TYPES.obs = {
  fields: [['label', 'Title', 'text'], ['noAudio', 'Leave out the audio sources', 'check'], ['noStats', 'Leave out the stats', 'check'],
    ['noMeters', 'Leave out the level meters', 'check'], ['noConfirm', 'Stop with one tap (no second tap to confirm)', 'check'],
    ['picture', 'Show the picture going out: a small still from OBS every 3 seconds (tiles 5 rows or taller)', 'check'], OBS_PREVIEW,
    ['goCard', 'Show a checklist before going live', 'check'], ...OBS_MARK, ...OBS_BREAK(), ...OBS_POPUPS],
  compact: { label: 'OBS Studio', icon: 'video', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const o = obsNow(d); if (!obsUp(d)) return obsStatus(d); const p = [];
      if (o.stream && o.stream.active) p.push('Live ' + obsTime(o.stream)); if (o.record && o.record.active) p.push((o.record.paused ? 'Paused ' : 'Rec ') + obsTime(o.record));
      return p.length ? p.join(' · ') : o.scene || 'Ready'; } },
  build(t, node, spot) {
    const wide = spot.w >= 10, tall = spot.h >= 5;
    const dot = h('span.obsDot'), title = h('b', null, t.label || 'OBS Studio'), sceneName = h('span.sub.obsNowScene');
    const open = appButton('obs');
    const problem = h('p.problem.obsProblem');
    // Icons only on a short narrow tile; a wide one has the full-width row under the scenes and mixer (pass-b.css).
    const controls = obsControls(t, spot.h <= 3 && !wide, wide && spot.h >= 4 ? (spot.w >= 12 ? 2 : 1) : 0);
    const scenes = obsSceneGrid({ previewFirst: t.previewFirst }, wide && tall ? 24 : wide ? 12 : 8), sources = obsSources(scenes.node);
    const picture = t.picture && tall ? obsPicture() : null;
    const mixer = !t.noAudio && spot.h >= 4 && obsMixer(t, !wide, wide ? 6 : 3);
    // A narrow three-row tile has no room for the stats as well: they wrapped and cut the second row of scenes.
    // They still show on a wide or taller tile, and on the OBS stats tile.
    const stats = !t.noStats && (spot.h >= 4 || (spot.h >= 3 && wide)) && h('div.obsStats');
    node.classList.add('obsTile', wide ? 'wide' : 'narrow', tall ? 'tall' : 'short');
    node.append(h('div.top', null, dot, title, sceneName, open), problem,
      h('div.obsBody', null, h('div.obsMain', null, h('div.obsLeft', null, picture && picture.node, scenes.node, sources.node), controls.node), mixer ? mixer.node : null));
    if (stats) node.append(stats);
    const run = (d) => {
      const o = obsNow(d), up = obsUp(d), why = obsStatus(d);
      node.classList.toggle('missing', !up);
      open.show(d);
      problem.hidden = up;
      setText(problem, why);
      dot.className = 'obsDot' + (o.stream && o.stream.active ? ' live' : o.record && o.record.active ? ' rec' : up ? ' on' : '');
      setText(sceneName, up ? o.scene || '' : '');
      controls.update(d);
      scenes.update(d);
      sources.update(d);
      if (mixer) mixer.update(d);
      if (stats) obsDrawStats(stats, d, wide ? 1 : 0);
    };
    if (picture) picture.tick();
    obsTicker(node, (d) => { controls.update(d); if (picture) picture.tick(); }, !!picture);
    return run;
  }
};

TYPES.obsscenes = {
  fields: [['label', 'Title', 'text'], ['pics', 'A picture on each scene button, taken when the tile appears', 'check'], OBS_PREVIEW, ...OBS_POPUPS],
  compact: { label: 'OBS scenes', icon: 'layers', when: (s) => s.w <= 2 && s.h <= 2, summary: (d) => (obsUp(d) ? obsNow(d).scene : obsStatus(d)) },
  build(t, node, spot) {
    const problem = h('p.problem.obsProblem'), scenes = obsSceneGrid(t, 99, true), open = appButton('obs');
    const sources = spot.h >= 4 ? obsSources(scenes.node) : null;
    node.classList.add('obsTile', 'obsScenesTile');
    // Whole rows only: the rows share the height (pass-b.css), so a part of the next row never peeks in at the bottom.
    // The rest scroll, and the menu button lists every scene.
    // The strip of sources under them takes 52 px, and only where every scene still fits.
    const count = (d) => (obsNow(d).scenes || []).length + (obsNow(d).studio ? 1 : 0);
    const space = spot.h * 90 - 72, strip = sources && ((d) => (obsNow(d).items || []).length && Math.ceil(count(d) / colsFit) * 50 <= space - 58);
    let room = space, rowsFit = 1;
    const fit = () => {
      const roomFit = Math.max(1, Math.round((room + 6) / 62));
      rowsFit = (room - (roomFit - 1) * 6) / roomFit < 44 ? Math.max(1, roomFit - 1) : roomFit;
    };
    fit();
    const colsFit = Math.max(1, Math.floor((spot.w * 88 - 18) / 124));
    // A few scenes on a roomy tile spread over at least two rows (or as many as keep buttons under ~96 px tall),
    // so they use the height instead of one strip along the top; many scenes keep every column and scroll.
    const shape = (n) => {
      const rows = Math.min(rowsFit, Math.max(Math.ceil(n / colsFit), Math.min(2, n), Math.floor(room / 96)));
      const cols = Math.max(1, Math.min(colsFit, Math.ceil(n / rows)));
      scenes.node.style.setProperty('--rows', rows);
      scenes.node.style.setProperty('--cols', cols);
      return rows * cols; // how many show without scrolling
    };
    // The list of every scene; it says how many are out of sight when some are.
    const all = press('more', 'All scenes', () => menus.obs[2]()), more = h('button.pill.quiet.obsMoreScenes', { hidden: true, onclick: () => menus.obs[2]() });
    node.classList.toggle('slim', spot.w <= 2);
    node.append(h('div.top', null, icon('layers'), h('b', null, t.label || 'Scenes'), more, all), problem, open, scenes.node);
    if (sources) node.append(sources.node);
    return (d) => {
      const up = obsUp(d);
      node.classList.toggle('missing', !up);
      problem.hidden = up;
      setText(problem, obsStatus(d));
      open.show(up ? {} : d);
      const withStrip = !!(strip && strip(d));
      room = withStrip ? space - 58 : space;
      fit();
      scenes.update(d);
      if (sources) sources.update(withStrip ? d : {});
      const hidden = up ? count(d) - shape(count(d)) : 0;
      more.hidden = hidden <= 0;
      all.hidden = hidden > 0;
      setText(more, '+' + hidden + ' more');
    };
  }
};

TYPES.obsaudio = {
  fields: [['label', 'Title', 'text'], ['hideText', 'Sources to leave out (comma separated)', 'text'], ['noMeters', 'Leave out the level meters', 'check'], ...OBS_POPUPS],
  build(t, node, spot) {
    const hide = (t.hideText || '').split(',').map((x) => x.trim()).filter(Boolean);
    const across = spot.w > spot.h * 1.6 && spot.h <= 3;
    const mixer = obsMixer({ ...t, hide }, across, across ? Math.max(1, spot.h) : Math.max(1, Math.floor(spot.w / 1.5)), across ? spot.w >= 5 : spot.h >= 4);
    const problem = h('p.problem.obsProblem'), open = appButton('obs');
    node.classList.add('obsTile', 'obsAudioTile');
    // Upright faders on a tile four rows or taller have room for a title, so it reads as OBS's mixer and not Windows'.
    if (!across && spot.h >= 4) node.append(h('div.top', null, icon('mixer'), h('b', null, t.label || 'OBS audio')));
    node.append(problem, open, mixer.node);
    return (d) => {
      const up = obsUp(d);
      open.show(up ? {} : d);
      node.classList.toggle('missing', !up);
      problem.hidden = up;
      setText(problem, obsStatus(d));
      mixer.update(d);
    };
  }
};

TYPES.obsstats = {
  fields: [['label', 'Title', 'text'], ...OBS_POPUPS],
  compact: { label: 'OBS stats', icon: 'gauge', when: (s) => s.w <= 2 && s.h <= 2,
    summary: (d) => obsStatsLine(d).slice(0, 2).map(([k, v]) => k + ' ' + v).join(' · ') || obsStatus(d) },
  build(t, node, spot) {
    const list = h('div.obsStats.big'), problem = h('p.problem.obsProblem'), open = appButton('obs');
    const room = spot.w * spot.h >= 18 ? 2 : spot.w * spot.h >= 12 ? 1 : 0;
    node.classList.add('obsTile', 'obsStatsTile');
    node.append(h('div.top', null, icon('gauge'), h('b', null, t.label || 'OBS stats')), problem, open, list);
    return (d) => {
      const up = obsUp(d);
      open.show(up ? {} : d);
      node.classList.toggle('missing', !up);
      problem.hidden = up;
      setText(problem, obsStatus(d));
      obsDrawStats(list, d, room);
    };
  }
};

// One button: stream, record, pause, replay (start or save) or a scene.
const OBS_BUTTONS = [['stream', 'Go live / end stream'], ['record', 'Record / stop'], ['pause', 'Pause / resume recording'], ['replay', 'Replay buffer on / off'], ['save', 'Save replay'], ['scene', 'Switch to a scene'],
  ['mark', 'Mark this moment'], ['break', 'Break / I\'m back'], ['talk', 'Hold to talk']];
TYPES.obsbutton = {
  fields: [['what', 'Button', 'select', () => OBS_BUTTONS], ['scene', 'Scene', 'select', () => [['', 'Choose a scene'], ...(obsNow().scenes || []).map((n) => [n, n])], (t) => t.what === 'scene'],
    ['label', 'Title', 'text'], ['noConfirm', 'Stop with one tap (no second tap to confirm)', 'check', null, (t) => !['scene', 'save', 'pause', 'mark', 'break', 'talk'].includes(t.what)],
    ['mic', 'Microphone', 'select', () => [['', 'Choose a microphone'], ...(obsNow().inputs || []).filter((i) => obsIsMic(i.kind)).map((i) => [i.name, i.name])], (t) => t.what === 'talk'],
    ['goCard', 'Show a checklist before going live', 'check', null, (t) => t.what === 'stream'], [OBS_MARK[1][0], OBS_MARK[1][1], 'check', null, (t) => t.what === 'mark'],
    ...OBS_BREAK((t) => t.what === 'break'), ...OBS_POPUPS],
  build(t, node) {
    const what = t.what || 'record';
    const ic = { stream: 'globe', record: 'video', pause: 'pause', replay: 'restart', save: 'download', scene: 'layers', mark: 'flag', break: 'coffee', talk: 'mic' }[what] || 'video';
    const label = h('span.label'), time = h('span.sub');
    const button = h('button.press.obsOne', null, icon(ic), h('span.words', null, label, time));
    const live = what === 'stream' && t.goCard ? obsArmed(button, t, () => act('obs', 'stream', { to: button.dataset.on === '1' ? 'stop' : 'start' }), true) : null;
    if (what === 'talk') obsTalkButton(button, () => t.mic || '');
    button.onclick = what === 'scene' ? () => (t.scene ? act('obs', 'scene', { name: t.scene }) : toast('Choose a scene in this tile\'s settings.'))
      : what === 'save' ? () => act('obs', 'replay', { to: 'save' }).then((r) => { if (r !== undefined) toast('Saving the replay...'); })
      : what === 'pause' ? () => act('obs', 'record', { to: 'togglePause' })
      : what === 'mark' ? () => obsMark(t) : what === 'break' ? () => obsBreak(t) : what === 'talk' ? null
      : what === 'stream' && t.goCard ? () => (button.dataset.on !== '1' && obsUp() ? obsGoCard(t) : live())
      : obsArmed(button, t, () => act('obs', what, { to: button.dataset.on === '1' ? 'stop' : 'start' }), what === 'stream');
    node.classList.add('obsTile', 'obsButtonTile', 'obs-' + what);
    node.append(button);
    const run = (d) => {
      const o = obsNow(d), up = obsUp(d), s = o.stream || {}, r = o.record || {}, rb = o.replay || {};
      node.classList.toggle('missing', !up);
      let on = false, text = t.label || '', sub = up ? '' : obsStatus(d);
      if (what === 'stream') { on = s.active; text = text || (on ? 'Live' : 'Go live'); if (on) sub = s.state === 'reconnecting' ? 'Reconnecting ' + obsTime(s) : obsTime(s); }
      else if (what === 'record') { on = r.active; text = text || (r.paused ? 'Paused' : on ? 'Recording' : 'Record'); if (on) sub = obsTime(r); }
      else if (what === 'pause') { on = r.paused; text = text || (r.paused ? 'Resume' : 'Pause'); if (up) sub = r.active ? obsTime(r) : 'Not recording'; }
      else if (what === 'replay') { on = rb.active; text = text || (on ? 'Replay on' : 'Replay buffer'); if (up && !rb.available) sub = 'Turn it on in OBS\'s Output settings'; }
      else if (what === 'save') { text = text || 'Save replay'; if (up && !rb.active) sub = 'Replay buffer is off'; }
      else if (what === 'mark') { text = text || 'Mark'; const n = (o.marks || []).length; if (up) sub = !obsRuns(o) ? 'Nothing is running' : n ? 'Last at ' + obsMarkAt(o.marks[n - 1]) : obsTime(o.record && o.record.active ? o.record : o.stream); }
      else if (what === 'break') { on = up && !!o.pause; text = on ? 'I\'m back' : text || 'Break'; if (on) sub = obsBreakTime(o.pause); else if (up && !t.breakScene) sub = 'Choose a scene'; }
      else if (what === 'talk') { on = up && !!t.mic && o.talking === t.mic; text = text || (on ? 'Talking' : 'Hold to talk'); if (up) sub = t.mic || 'Choose a microphone'; }
      else { on = up && o.scene === t.scene; text = text || t.scene || 'Scene'; if (up && !t.scene) sub = 'None chosen'; else if (up && on) sub = 'On air'; }
      button.dataset.on = on ? '1' : '';
      node.classList.toggle('on', !!on);
      node.classList.toggle('live', what === 'stream' && !!on);
      setText(label, text);
      setText(time, sub);
    };
    obsTicker(node, run);
    return run;
  }
};

menus.obs = ['OBS scenes', 'layers', () => openSheet('OBS scenes', async () => {
  const o = obsNow();
  if (!obsUp()) return [{ title: 'OBS is not connected', sub: obsStatus(), icon: 'video' }];
  return [...(o.scenes || []).map((name) => ({ title: name, sub: name === o.scene ? 'On air' : '', icon: 'layers', active: name === o.scene, tap: () => act('obs', 'scene', { name }) })),
    ...((o.marks || []).length ? [{ heading: 'This time' }, { title: o.marks.length + (o.marks.length === 1 ? ' marked moment' : ' marked moments'), sub: 'See, name or copy them', icon: 'flag', tap: obsMarksSheet }] : []),
    ...(o.last && obsAny('summary') ? [{ heading: 'Last time' }, { title: o.last.what === 'stream' ? 'Last stream' : 'Last recording', sub: obsWent(o.last), icon: 'gauge', tap: obsLastSheet }] : []),
    ...((o.items || []).length ? [...(o.studio ? [{ title: 'Transition', sub: 'Puts ' + (o.preview || 'the preview') + ' on air', icon: 'next', tap: () => act('obs', 'transition') }] : []), { heading: 'The scene on air' }, { title: 'Show or hide sources', sub: o.items.filter((i) => i.on).length + ' of ' + o.items.length + ' showing', icon: 'check', stay: true, tap: obsItemsSheet }] : [])];
})];

/* ---------- Pop-ups and alert sounds ---------- */

// Each kind of OBS event can have its own sound under Sounds (silent until chosen).
SOUND_KINDS.push(['obs', 'OBS alerts', 'OBS Studio']);
SOUND_PARTS.obs = [['live', 'Stream started or back'], ['ended', 'Stream stopped'], ['drop', 'Stream dropped or reconnecting'], ['rec', 'Recording started'],
  ['recstop', 'Recording stopped'], ['replay', 'Replay saved'], ['perf', 'Dropped frames or high CPU']];
// The sound a row starts on when it is switched on (SoundSynth.cs names).
Object.assign(SOUND_SUGGEST, { obs_live: 'onair', obs_rec: 'onair', obs_ended: 'allclear', obs_recstop: 'charged', obs_drop: 'pulse', obs_replay: 'blip', obs_perf: 'headsup' });
// Which switch turns each event's pop-up off.
const OBS_SWITCH = { live: 'noLive', ended: 'noLive', drop: 'noDrop', rec: 'noRec', recstop: 'noRec', replay: 'noReplay', perf: 'noPerf' };
const OBS_LOOK = { live: ['🔴', '#e5484d'], ended: ['⏹️', '#8b8d98'], drop: ['📡', '#f5a524'], rec: ['⏺️', '#e5484d'], recstop: ['💾', '#30a46c'], replay: ['⏪', '#7c66dc'], perf: ['⚠️', '#f5a524'] };

// OBS tiles (and the bar parts) on this panel decide: an event pops up while any of them has its switch on.
function obsPopsFor(part) {
  const tiles = obsTypes.flatMap((x) => tilesOfType(x));
  const bar = ((panel() && panel().bar && panel().bar.on && panel().bar.parts) || []).some((p) => /^obs/.test(p.kind));
  if (!tiles.length) return bar;
  return tiles.some((t) => !t[OBS_SWITCH[part]]);
}

function obsPop(part, word, line, key, tap) {
  const [mark, color] = OBS_LOOK[part] || ['🎥', 'var(--accent)'];
  if (typeof devAlert === 'function') devAlert({ kind: 'obs', mark, word, line, color, tap: tap || (() => menus.obs[2]()) });
  alertSound('obs', part + ':' + key);
}

// Two things to put right before the take is lost, for tiles that ask: every microphone muted as a stream or recording
// starts (muting later is a choice), and little room left to record. Once each until everything has stopped.
const obsWarned = { mic: false, disk: false };
function obsWarn(o) {
  const run = [o.stream, o.record].find((x) => x && x.active);
  if (!run) { obsWarned.mic = obsWarned.disk = false; return; }
  const tiles = obsTypes.flatMap((x) => tilesOfType(x)), ms = obsElapsed(run), mics = (o.inputs || []).filter((i) => obsIsMic(i.kind)), disk = (o.stats || {}).disk;
  if (!obsWarned.mic && ms > 5000) {
    obsWarned.mic = true;
    if (ms < 60000 && mics.length && mics.every((i) => i.muted) && tiles.some((t) => t.warnMic)) obsPop('perf', 'MICROPHONE MUTED', 'OBS is running with ' + (mics.length > 1 ? 'every microphone' : mics[0].name) + ' muted', 'mic:' + Date.now());
  }
  if (!obsWarned.disk && o.record && o.record.active && disk > 0 && disk < 10 && tiles.some((t) => t.warnDisk)) {
    obsWarned.disk = true;
    obsPop('perf', 'DISK NEARLY FULL', obsDisk(disk) + ' where OBS records', 'disk:' + Date.now());
  }
}

let obsSeen = null;
const obsPerf = { frames: 0, cpu: 0 };
function checkObs() {
  const o = obsNow();
  if (!o.status) return;
  const list = o.events || [];
  const top = list.reduce((m, e) => Math.max(m, e.seq), 0);
  if (obsSeen === null || top < obsSeen) { obsSeen = top; return; } // the first look (or the companion restarted): nothing is new
  for (const e of list) {
    if (e.seq <= obsSeen) continue;
    const went = o.last && obsAny('summary') && e.part === { stream: 'ended', record: 'recstop' }[o.last.what] && Math.abs(o.last.at - e.at) < 5000;
    if (Date.now() - e.at < 120000 && (obsPopsFor(e.part) || went)) obsPop(e.part, e.word, went ? obsWent(o.last) : e.line || '', e.seq, went ? obsLastSheet : null);
  }
  obsSeen = top;
  // Performance: once when it crosses the tiles' limit, again only after it has been fine for a while.
  if (!obsUp()) return;
  obsWarn(o);
  const s = o.stats || {}, tiles = obsTypes.flatMap((x) => tilesOfType(x)).filter((t) => !t.noPerf);
  if (!tiles.length) return;
  const dropAt = Math.min(...tiles.map((t) => Number(t.dropAt) > 0 ? Number(t.dropAt) : 2));
  const cpuAt = Math.min(...tiles.map((t) => Number(t.cpuAt) > 0 ? Number(t.cpuAt) : 90));
  const busy = (o.stream && o.stream.active) || (o.record && o.record.active);
  const { pct: drop, why } = obsDrops(s);
  if (busy && drop >= dropAt && !obsPerf.frames) {
    obsPerf.frames = Date.now();
    obsPop('perf', 'DROPPED FRAMES', drop + '% of frames lost by the ' + why + ' in the last 10 seconds', 'frames:' + obsPerf.frames);
  } else if (obsPerf.frames && drop < dropAt / 2 && Date.now() - obsPerf.frames > 60000) obsPerf.frames = 0;
  if (s.cpu >= cpuAt && !obsPerf.cpu) {
    obsPerf.cpu = Date.now();
    obsPop('perf', 'HIGH CPU', 'OBS is using ' + Math.round(s.cpu) + '% of the processor', 'cpu:' + obsPerf.cpu);
  } else if (obsPerf.cpu && s.cpu < cpuAt - 15 && Date.now() - obsPerf.cpu > 60000) obsPerf.cpu = 0;
}
setInterval(() => { try { if (S.config && S.online) checkObs(); } catch (e) { console.error(e); } }, 1000);

// OBS's numbers in the readings list, for rules and gauges.
function obsMetrics() {
  const o = S.data.obs;
  if (!o || o.status !== 'connected' || !o.stats) return [];
  const s = o.stats;
  return [{ id: 'obs:cpu', name: 'OBS CPU', unit: '%', value: s.cpu, max: 100 }, { id: 'obs:fps', name: 'OBS FPS', unit: 'fps', value: s.fps, max: 0 },
    { id: 'obs:dropped', name: 'OBS dropped frames', unit: '%', value: Math.max(s.dropPct || 0, s.encodePct || 0, s.lagPct || 0), max: 100 },
    ...(o.stream && o.stream.active ? [{ id: 'obs:kbps', name: 'OBS bitrate', unit: 'kb/s', value: s.kbps || 0, max: 0 }] : [])];
}

/* ---------- Connections (editor) ---------- */

function obsCard() {
  const o = obsNow();
  const host = h('input', { type: 'text', value: o.host || 'localhost:4455', placeholder: 'localhost:4455', 'aria-label': 'OBS address', autocomplete: 'off' });
  const password = h('input', { type: 'password', placeholder: o.hasPassword ? 'Password saved (type to change)' : 'Server password', 'aria-label': 'OBS WebSocket password', autocomplete: 'off' });
  const connect = h('button', null, o.saved ? 'Connect again' : 'Connect OBS');
  const note = h('p');
  connect.onclick = async () => {
    connect.disabled = true;
    setText(connect, 'Connecting...');
    const r = await act('obs', 'connect', { host: host.value, password: password.value });
    connect.disabled = false;
    setText(connect, 'Connect again');
    password.value = '';
    if (r) { setText(note, r.status === 'connected' ? 'Connected to OBS.' : r.problem || 'Not connected yet.'); if (r.status === 'connected') toast('OBS is connected.'); }
  };
  const forget = o.saved && h('button.quiet', { onclick: async () => { await act('obs', 'forget'); setTimeout(() => { if (drawer) drawer(); }, 500); } }, 'Forget');
  const state = obsUp() ? 'connected' + (o.version ? ' (OBS ' + o.version + ')' : '') : o.status && o.status !== 'setup' ? (o.problem || o.status) : '';
  return h('div.card', null, h('b', null, 'OBS Studio' + (obsUp() ? ': connected' : '')),
    h('ol', null,
      h('li', null, 'In OBS Studio 28 or later, open Tools, then WebSocket Server Settings.'),
      h('li', null, 'Tick Enable WebSocket server. Press Show Connect Info to see the port and password.'),
      h('li', null, 'Type the password below and press Connect. Leave the address as it is when OBS runs on this PC.')),
    h('div.step', null, host, password, connect, forget || null),
    state && !obsUp() ? h('p', null, state) : null, note, (() => { const b = appButton('obs'); b.show(S.data); return b; })(),
    h('p', null, 'The password stays on this PC, encrypted for your Windows account.'));
}

/* ---------- Add ---------- */

CATALOG_GROUPS.push(['OBS Studio', 'Needs OBS Studio 28 or later with its WebSocket server on, connected under Connections. Scenes, going live, recording, replays and audio']);
CATALOG.push(
  ['OBS Studio', 'OBS control', 'video', { type: 'obs', warnMic: true, warnDisk: true, w: 10, h: 5 }],
  ['OBS Studio', 'OBS scenes', 'layers', { type: 'obsscenes', w: 6, h: 3, pics: true }],
  ['OBS Studio', 'OBS audio mixer', 'mixer', { type: 'obsaudio', w: 6, h: 4 }],
  ['OBS Studio', 'OBS stats', 'gauge', { type: 'obsstats', w: 4, h: 2 }],
  ['OBS Studio', 'Go live button', 'globe', { type: 'obsbutton', what: 'stream', w: 2, h: 2 }],
  ['OBS Studio', 'Record button', 'video', { type: 'obsbutton', what: 'record', w: 2, h: 2 }],
  ['OBS Studio', 'Save replay button', 'download', { type: 'obsbutton', what: 'save', w: 2, h: 2 }],
  ['OBS Studio', 'Scene button', 'layers', { type: 'obsbutton', what: 'scene', w: 2, h: 2 }],
  ['OBS Studio', 'Mark this moment button', 'flag', { type: 'obsbutton', what: 'mark', w: 2, h: 2 }],
  ['OBS Studio', 'Break button', 'coffee', { type: 'obsbutton', what: 'break', breakMins: 5, w: 2, h: 2 }],
  ['OBS Studio', 'Hold to talk button', 'mic', { type: 'obsbutton', what: 'talk', w: 2, h: 2 }],
  ['OBS Studio', 'Scene menu', 'layers', { type: 'menu', what: 'obs', w: 2, h: 2 }]);
// What a layout pack may carry (tiles.js): never scene or source names, which are the person's own.
Object.assign(TILE_SHARE, { obs: ['noAudio', 'noStats', 'noMeters', 'noConfirm', 'picture', 'previewFirst', 'noLive', 'noRec', 'noDrop', 'noReplay', 'noPerf', 'dropAt', 'cpuAt', 'warnMic', 'warnDisk', 'goCard', 'marks', 'markTwitch', 'summary'],
  obsscenes: ['pics', 'previewFirst', 'noLive', 'noRec', 'noDrop', 'noReplay', 'noPerf'], obsaudio: ['noMeters'], obsstats: [], obsbutton: ['what', 'noConfirm', 'goCard', 'markTwitch', 'summary'] });

/* ---------- Top bar parts (bar.js) ---------- */

// A red dot with the stream's time, and the recording's: hidden while nothing runs (unless "Show when off air").
barPart('obs', { label: 'OBS live and recording', group: 'OBS Studio', icon: 'video', cells: 3,
  fields: [['always', 'Show when off air', 'check']],
  render(node, part) {
    const dot = h('span.bpDot'), text = h('span.bpText');
    node.append(dot, text);
    const run = (d) => {
      const o = obsNow(d), s = o.stream || {}, r = o.record || {}, bits = [];
      if (s.active) bits.push((s.state === 'reconnecting' ? 'RECONNECTING ' : 'LIVE ') + obsTime(s));
      if (r.active) bits.push((r.paused ? 'PAUSED ' : 'REC ') + obsTime(r));
      node.hidden = !bits.length && !(part.always && o.status && o.status !== 'setup');
      dot.className = 'bpDot' + (s.state === 'reconnecting' || r.paused ? ' warn' : bits.length ? ' bad obsPulse' : obsUp(d) ? ' on' : '');
      setText(text, bits.length ? bits.join(' · ') : obsUp(d) ? 'Off air' : 'OBS off');
    };
    obsTicker(node, run);
    return run;
  },
  tap: () => menus.obs[2]() });

barPart('obsscene', { label: 'OBS scene', group: 'OBS Studio', icon: 'layers', cells: 3,
  render(node) {
    const text = h('span.bpText');
    node.append(icon('layers'), text);
    return (d) => {
      const o = obsNow(d);
      node.hidden = !obsUp(d) || !o.scene;
      setText(text, o.scene || '');
    };
  },
  tap: () => menus.obs[2]() });

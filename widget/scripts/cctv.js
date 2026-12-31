// A CCTV recorder (Annke, Hikvision and others made by them): playing its recordings, saving clips, and motion pop-ups.
// Its cameras join the others in home.js once the recorder is signed in to; companion\Cctv.cs does the talking.

const cctvNow = (d) => (d || S.data || {}).cctv || {};
const cctvCam = (ch) => cameraList().find((c) => c.ch === ch);
// Only cameras still shown in TileDock can be played, under the names given to them here.
const cctvCams = () => cameraList().filter((c) => c.ch).sort((a, b) => a.ch - b.ch);

// Times are the recorder's own clock in milliseconds, written as if it were UTC: this screen's time zone never comes into it.
const CCTV_DAY = 86400000;
const cctvClock = () => Date.now() - new Date().getTimezoneOffset() * 60000 + (cctvNow().ahead || 0);
const cctvIso = (ms) => new Date(ms).toISOString().slice(0, 19);
const cctvMidnight = (ms) => Math.floor(ms / CCTV_DAY) * CCTV_DAY;
const cctvTime = (ms, seconds) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds === false ? {} : { second: '2-digit' }), hourCycle: 'h23', timeZone: 'UTC' });
const cctvDate = (ms) => {
  const back = Math.round((cctvMidnight(cctvClock()) - cctvMidnight(ms)) / CCTV_DAY);
  return back === 0 ? 'Today' : back === 1 ? 'Yesterday' : new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
};
// "30 s", "2 min 5 s"
const cctvLong = (ms) => { const s = Math.round(ms / 1000), m = Math.floor(s / 60); return m ? m + ' min' + (s % 60 ? ' ' + s % 60 + ' s' : '') : s + ' s'; };

/* ---------- Recordings: one camera's day, with its picture ---------- */

let cctvOpened = null; // the open sheet's state, one at a time
keepService('cctv', () => !!cctvOpened || cctvPops().length > 0 || !!cctvSaving);

// The strip of a day: what is recorded, and where something moved. One drawing, shown whole or a part at a time.
function cctvStrip() {
  const make = (tag, cls) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); if (cls) n.setAttribute('class', cls); return n; };
  const svg = make('svg', 'cctvStrip'), blocks = make('path', 'cctvBlocks'), clip = make('path', 'cctvClip'), moves = make('path', 'cctvMoves');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.append(blocks, clip, moves);
  const bars = (list, top, bottom) => list.map(([a, b]) => 'M' + a + ' ' + top + 'H' + b + 'V' + bottom + 'H' + a + 'Z').join('');
  return { svg,
    // least: the narrowest mark worth drawing, in seconds, so short movements can still be seen
    draw: (x, least) => {
      const s = (ms) => Math.round((ms - x.day) / 1000);
      blocks.setAttribute('d', bars(x.blocks.map(([a, b]) => [s(a), s(b)]), 0, 100));
      moves.setAttribute('d', bars(x.motion.map((m) => [s(m), s(m) + least]), 0, 45));
    },
    clip: (x) => clip.setAttribute('d', x.clip ? bars([x.clip.map((t) => (t - x.day) / 1000)], 0, 100) : ''),
    view: (from, seconds) => svg.setAttribute('viewBox', from + ' 0 ' + seconds + ' 100') };
}

// ch: the camera's number on the recorder; at: when to start, on its clock (a minute ago when not given).
function openCctv(ch, at) {
  const cams = cctvCams();
  if (!cams.length) return toast(cctvNow().set ? 'Your recorder\'s cameras are not in TileDock. Sign in to it again under Connections.' : 'Sign in to your recorder first: in the editor on your PC, Connections, Cameras.');
  if (cctvOpened) cctvOpened.shut();
  const layer = sheetLayer(true), now = cctvClock();
  const x = cctvOpened = { sid: newId(), ch: cams.some((c) => c.ch === ch) ? ch : cams[0].ch, at: at || now - 60000, day: 0, speed: 1, paused: false, blocks: [], motion: [], clip: null, asked: 0 };
  const quietAct = (action, args) => api('do', { service: 'cctv', action, args }).catch(() => {});
  x.close = () => { if (x.closed) return; x.closed = true; clearInterval(x.timer); cctvOpened = null; quietAct('stop', { sid: x.sid }); };

  /* The picture */
  const picture = cameraView('cctv:play:' + x.sid, () => toggle()), view = [...cameraViews].pop();
  view.fast = true;
  const say = h('span.cctvSay', { hidden: true });
  const frame = h('div.cctvPic', null, picture, say);
  view.heard = (item) => {
    if (x.closed || x.asking || x.holding) return;
    // The companion let go (this screen was hidden for a while, or it restarted): ask for the same moment again.
    if (item.status === 'removed') { if (Date.now() - x.asked > 3000) play(); return; }
    x.ended = item.ended; x.problem = item.problem;
    if (!x.paused) x.at = item.at;
    setText(say, item.ended ? (item.problem || (x.at > cctvClock() - 120000 ? 'That is everything up to now' : 'No more recordings')) : item.problem || (item.waiting ? 'Loading…' : ''));
    say.hidden = !say.textContent || !picture.classList.contains('live');
    if (!picture.classList.contains('live') && item.ended) setText(view.note, say.textContent);
    if (cctvMidnight(x.at) !== x.day) day(); else place();
  };
  const play = async () => {
    x.asked = Date.now(); x.ended = false;
    const turn = x.turn = (x.turn || 0) + 1;
    x.asking = true;
    await act('cctv', 'play', { sid: x.sid, ch: x.ch, at: cctvIso(x.at), speed: x.speed, paused: x.paused });
    if (turn === x.turn) x.asking = false;
  };
  const go = (ms) => { x.at = Math.min(ms, cctvClock() - 5000); if (x.paused) x.paused = false; if (cctvMidnight(x.at) !== x.day) day(); place(); buttons(); play(); };
  const toggle = () => {
    if (x.ended) return go(x.at - 10000);
    x.paused = !x.paused;
    buttons();
    if (x.paused) quietAct('pause', { sid: x.sid }); else play();
  };

  /* Cameras and day */
  const chips = h('div.cctvCams.noSwipe', null, cams.map((c) => h('button', { onclick: () => { if (x.ch === c.ch) return; x.ch = c.ch; x.clip = null; buttons(); view.frame = 0; picture.classList.remove('live'); setText(view.note, 'Connecting...'); day(); play(); } }, c.name)));
  const when = h('b.cctvDay'), time = h('span.cctvTime');
  const back = press('previous', 'The day before', () => go(x.at - CCTV_DAY)), ahead = press('next', 'The day after', () => go(Math.min(x.at + CCTV_DAY, cctvClock() - 60000)));
  const dayRow = h('div.cctvRow', null, back, when, ahead, time);

  /* The two strips: the whole day, and half an hour either side to land on a moment */
  const whole = cctvStrip(), near = cctvStrip(), head = h('i.cctvHead');
  whole.view(0, 86400);
  const dayBar = h('div.cctvBar.noSwipe', { 'aria-label': 'The day: tap a time' }, whole.svg, head, h('div.cctvMarks', null, ...[0, 3, 6, 9, 12, 15, 18, 21].map((n) => h('span', { style: { left: n / 24 * 100 + '%' } }, String(n).padStart(2, '0')))));
  const nearMarks = h('div.cctvMarks'), nearBar = h('div.cctvBar.near.noSwipe', { 'aria-label': 'Close up: drag to a moment' }, near.svg, h('i.cctvHead', { style: { left: '50%' } }), nearMarks);
  const note = h('span.sub.cctvNote');
  // Dragging moves only the time shown; the recorder is asked once, when the finger lifts.
  const drag = (bar, to) => {
    bar.onpointerdown = (e) => {
      const box = bar.getBoundingClientRect(), from = x.at, start = e.clientX; let moved = false;
      x.holding = true;
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* a made-up tap in a test */ }
      const move = (ev) => { if (Math.abs(ev.clientX - start) > 4) moved = true; x.at = clamp(to(ev, box, from, start, moved), x.day, Math.min(x.day + CCTV_DAY - 1000, cctvClock() - 5000)); place(); };
      const end = () => { bar.onpointermove = bar.onpointerup = bar.onpointercancel = null; x.holding = false; go(x.at); };
      bar.onpointermove = move; bar.onpointerup = (ev) => { move(ev); end(); }; bar.onpointercancel = end;
    };
  };
  drag(dayBar, (e, box) => x.day + (e.clientX - box.left) / box.width * CCTV_DAY);
  // A tap goes to the time under the finger; a drag pulls the strip along.
  drag(nearBar, (e, box, from, start, moved) => (moved ? from - (e.clientX - start) / box.width * 3600000 : from + ((e.clientX - box.left) / box.width - 0.5) * 3600000));

  /* Buttons */
  const pill = (glyph, words, run) => h('button.pill.quiet', { onclick: run }, icon(glyph), h('span', null, words));
  const skip = (s) => h('button.pill.quiet', { 'aria-label': (s < 0 ? 'Back ' : 'Forward ') + Math.abs(s) + ' seconds', onclick: () => go(x.at + s * 1000) }, (s < 0 ? '−' : '+') + Math.abs(s) + ' s');
  // Three seconds before the movement, so its start is seen.
  const jump = (way) => {
    const hit = way > 0 ? x.motion.find((m) => m - 3000 > x.at + 1500) : [...x.motion].reverse().find((m) => m - 3000 < x.at - 4000);
    if (hit) go(hit - 3000); else toast(x.motion.length ? 'No ' + (way > 0 ? 'later' : 'earlier') + ' movement this day.' : 'No movement was logged this day.');
  };
  const playKey = h('button.pill.cctvPlay', { onclick: toggle }, icon('pause'), h('span'));
  const keys = h('div.cctvKeys', null, pill('previous', 'Movement', () => jump(-1)), skip(-30), skip(-10), playKey, skip(10), skip(30), h('button.pill.quiet', { onclick: () => jump(1) }, h('span', null, 'Movement'), icon('next')));
  const speeds = h('div.cctvSpeeds', null, [1, 2, 4, 8].map((n) => h('button', { 'aria-label': n + ' times speed', onclick: () => { if (x.speed === n) return; x.speed = n; buttons(); if (!x.paused) play(); } }, n + '×')));
  const snap = pill('camera', 'Save picture', async () => { snap.disabled = true; const r = await act('cctv', 'still', { sid: x.sid }); snap.disabled = false; if (r && r.file) toast('Saved to Pictures, TileDock'); });
  const cut = pill('video', 'Save a clip', () => { x.clip = [Math.max(x.day, x.at - 10000), Math.min(x.at + 20000, cctvClock() - 5000)]; buttons(); place(); });
  const tools = h('div.cctvRow', null, speeds, h('span.cctvGap'), snap, cut);
  const clipWords = h('span.cctvClipWords');
  const clipSave = h('button.pill', { onclick: async () => {
    clipSave.disabled = true;
    const r = await act('cctv', 'clip', { ch: x.ch, from: cctvIso(x.clip[0]), to: cctvIso(x.clip[1]) });
    clipSave.disabled = false;
    if (!r) return;
    cctvSaving = true; x.clip = null; buttons(); place();
    toast('Saving the clip. You can carry on.');
  } }, 'Save');
  const edge = (n, words) => h('button.pill.quiet', { onclick: () => { x.clip[n] = x.at; if (x.clip[1] <= x.clip[0]) x.clip[1 - n] = x.at + (n ? -10000 : 10000); buttons(); place(); } }, words);
  const clipRow = h('div.cctvRow', null, clipWords, h('span.cctvGap'), edge(0, 'Start here'), edge(1, 'End here'), clipSave, press('close', 'No clip', () => { x.clip = null; buttons(); place(); }));

  function buttons() {
    [...chips.children].forEach((b, i) => b.classList.toggle('on', cams[i].ch === x.ch));
    [...speeds.children].forEach((b) => b.classList.toggle('on', parseInt(b.textContent, 10) === x.speed));
    setIcon(playKey.firstChild, x.paused ? 'play' : 'pause'); setText(playKey.lastChild, x.paused ? 'Play' : 'Pause');
    tools.hidden = !!x.clip; clipRow.hidden = !x.clip;
    if (x.clip) setText(clipWords, cctvTime(x.clip[0]) + ' to ' + cctvTime(x.clip[1]) + ', ' + cctvLong(x.clip[1] - x.clip[0]));
    whole.clip(x); near.clip(x);
  }
  // Everything that follows the time shown.
  function place() {
    const s = (x.at - x.day) / 1000;
    setText(time, cctvTime(x.at));
    head.style.left = s / 864 + '%';
    near.view(s - 1800, 3600);
    const first = Math.ceil((s - 1800) / 600) * 600, marks = [];
    for (let t = first; t < s + 1800; t += 600) marks.push([(t - s + 1800) / 36, cctvTime(x.day + t * 1000, false)]);
    while (nearMarks.children.length < marks.length) nearMarks.append(h('span'));
    [...nearMarks.children].forEach((n, i) => { n.hidden = !marks[i]; if (marks[i]) { n.style.left = marks[i][0] + '%'; setText(n, marks[i][1]); } });
    ahead.disabled = x.day + CCTV_DAY > cctvClock();
  }
  // Reads the day being shown: what is recorded, and the movements.
  async function day(again) {
    const ch = x.ch, at = cctvMidnight(x.at);
    if (!again) { x.day = at; x.blocks = []; x.motion = []; setText(when, cctvDate(at)); setText(note, 'Reading the day…'); draw(); }
    const ask = (action) => api('do', { service: 'cctv', action, args: { ch, day: cctvIso(at).slice(0, 10) } }).then((y) => y.result, (e) => ({ error: e.message })), gone = () => x.closed || ch !== x.ch || at !== x.day;
    let r = await ask('day');
    if (gone()) return;
    if (r.error) { if (!again) setText(note, r.error); return; }
    x.blocks = r.blocks;
    draw();
    if (!x.blocks.length) return setText(note, 'Nothing is recorded this day.');
    if (!again) setText(note, 'Looking for movement…');
    r = await ask('moves');
    if (gone()) return;
    if (r.error) { if (!again) setText(note, r.error); return; }
    x.motion = r.motion;
    const n = x.motion.length;
    setText(note, r.motionProblem || (n ? n + (n === 1 ? ' movement' : ' movements') + ' marked' : 'No movement was logged. It may be switched off for this camera on the recorder.'));
    draw();
  }
  function draw() { whole.draw(x, 120); near.draw(x, 8); place(); }

  const shut = x.shut = () => { x.close(); layer.node.replaceChildren(); layer.close(); };
  const live = pill('video', 'Live', () => { const c = cctvCam(x.ch); shut(); if (c) openCamera(c.id); });
  layer.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', shut), h('b', null, 'Recordings'), live),
    h('div.cctv', null, frame, h('div.cctvSide', null, chips, dayRow, dayBar, nearBar, note, keys, tools, clipRow)));
  x.timer = setInterval(() => {
    // Closed some other way (the sheet hidden or replaced): stop at once rather than play on unseen.
    if (!layer.node.isConnected || !frame.isConnected || $('sheet').hidden) return x.close();
    if (x.day === cctvMidnight(cctvClock()) && Date.now() - (x.freshAt || (x.freshAt = Date.now())) > 60000) { x.freshAt = Date.now(); day(true); }
  }, 1000);
  buttons(); day(); play();
  act('cctv', 'open');
  return x;
}

menus.cctv = ['Recordings', 'clock', () => openCctv()];
CATALOG.push(['Cameras and doorbell', 'CCTV recordings button', 'clock', { type: 'menu', what: 'cctv', w: 2, h: 2 }]);

/* ---------- A clip being saved, and motion pop-ups: looked at once a second, from what the companion has already said ---------- */

let cctvSaving = false; // a clip this screen asked for
function checkCctvClip() {
  const c = cctvSaving && cctvNow().clip;
  if (!c || !c.done) return;
  cctvSaving = false;
  toast(c.error ? 'The clip was not saved: ' + c.error : 'Clip saved to Videos, TileDock');
}

// S.config.cctv = { pop: [camera numbers], every: minutes between two pop-ups for one camera }. None until chosen.
const cctvSet = () => (S.config && S.config.cctv) || {};
const cctvPops = () => cctvSet().pop || [];
const cctvMovedAt = {}, cctvShownAt = {};
function checkCctvMotion() {
  const moved = cctvNow().motion || {};
  for (const [ch, at] of Object.entries(moved)) {
    if (cctvMovedAt[ch] === at) continue;
    cctvMovedAt[ch] = at;
    const c = cctvCam(Number(ch));
    if (!c || !cctvPops().includes(c.ch) || Date.now() - at > 20000 || at - (cctvShownAt[ch] || 0) < (cctvSet().every || 5) * 60000) continue;
    if (!inWidget || popout || !slotIsReal()) continue;
    cctvShownAt[ch] = at;
    alertSound('cctv', ch + ':' + at, undefined, c.name);
    const then = cctvClock() - 5000;
    cameraAlert({ kind: 'cctv', mark: 'camera', word: 'MOVEMENT', line: c.name, sub: cctvTime(then, false), id: c.id, seconds: 15, tap: () => openCctv(c.ch, then), tapLabel: 'Recording' });
  }
}
setInterval(() => { try { if (S.config && S.online) { checkCctvClip(); checkCctvMotion(); } } catch (e) { console.error(e); } }, 1000);
SOUND_KINDS.push(['cctv', 'Movement on a CCTV camera', 'Cameras and doorbell']);
SOUND_SUGGEST.cctv = 'headsup';
ALERT_NAMES.cctv = 'CCTV movement';

barPart('cctv', { label: 'CCTV: recordings and last movement', group: 'Cameras and doorbell', icon: 'video', cells: 3,
  render(node) {
    const text = h('span.bpText');
    node.append(icon('video'), text);
    return (d) => {
      const c = cctvNow(d), last = Object.entries(c.motion || {}).sort((a, b) => b[1] - a[1])[0], cam = last && cctvCam(Number(last[0]));
      node.hidden = !c.set;
      setText(text, c.problem ? 'CCTV: sign in again' : cam ? cam.name + ' ' + new Date(last[1]).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'CCTV');
    };
  },
  tap: () => openCctv() });

/* ---------- Setup, on the Cameras page under Connections (home.js camerasSetup) ---------- */

function cctvSetup(refresh) {
  const c = watch(() => cctvNow());
  const input = (type, hint, value) => h('input', { type, placeholder: hint, 'aria-label': hint, value: value || '', autocomplete: 'off', spellcheck: false });
  const host = input('text', 'Its address, like 192.168.1.20', c.host), user = input('text', 'User name'), pass = input('password', 'Password');
  const join = h('button', { onclick: async () => {
    join.disabled = true; setText(join, 'Asking the recorder...');
    const r = await act('cctv', 'signIn', { host: host.value, user: user.value, pass: pass.value });
    join.disabled = false; setText(join, 'Sign in');
    if (!r) return;
    pass.value = '';
    toast(r.cams + (r.cams === 1 ? ' camera is' : ' cameras are') + ' ready.');
    refresh();
  } }, 'Sign in');
  const form = [h('p', null, 'For Annke, Hikvision and other recorders made by them, on your home network. The sign-in is kept encrypted on this PC. TileDock only looks: it never changes the recorder. A view-only user on the recorder is safest, though it may not see the motion marks.'), host, user, pass, join];
  if (!c.set) return [section('CCTV recorder', 'Live cameras, and playing back what it recorded'), h('div.card', null, h('b', null, 'Your recorder'), ...form)];
  const dark = (c.cams || []).filter((x) => !x.video).map((x) => (cctvCam(x.ch) || x).name);
  const out = h('button', {}, 'Sign out');
  out.onclick = hassTwice(out, 'Tap again to sign out. Its cameras leave TileDock; the recorder keeps recording.', async () => { if (await act('cctv', 'signOut') !== undefined) refresh(); });
  const again = h('details', { open: !!c.problem }, h('summary', null, 'Sign in again'), ...form);
  const o = cctvSet(), pops = cctvPops();
  return [section('CCTV recorder', 'Live cameras, and playing back what it recorded'),
    h('div.card', null, h('b', null, (c.model || 'Recorder') + ' at ' + c.host + (c.problem ? '' : ': ready')),
      c.problem ? h('p', null, c.problem) : null,
      dark.length ? h('p', null, 'No picture from ' + dark.join(', ') + '. Check its cable and power.') : null,
      h('div.step', null, h('button', { onclick: () => openCctv() }, icon('clock'), 'Open recordings'), out), again),
    h('div.field.wide', null, h('span', null, 'Pop-up when something moves on'), h('div.chips', null, cctvCams().map((x) => {
      const on = pops.includes(x.ch);
      return h('button' + (on ? '.on' : ''), { onclick: () => { S.config.cctv = { ...cctvSet(), pop: on ? pops.filter((n) => n !== x.ch) : [...pops, x.ch] }; commit(); if (drawer) drawer(); } }, x.name);
    }))),
    ...(pops.length ? [field(S.config.cctv, ['every', 'Minutes between pop-ups for one camera (5 if empty)', 'number'], commit),
      h('div.field.wide', null, soundRow(S.config.sounds = S.config.sounds || {}, 'Sound with the pop-up (plays on the PC)', 'cctv', '', ''))] : []),
    pops.length ? h('p.hint', null, 'Movement is what the recorder calls it: rain, trees and headlights can set it off.') : null].filter(Boolean);
}

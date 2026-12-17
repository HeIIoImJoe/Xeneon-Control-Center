// Game capture: SteelSeries Moments and NVIDIA Instant Replay. Buttons press each app's own hotkey on the PC;
// recent clips come from the folder each app saves to, and play in a pop-up when tapped.

const CAPTURE = {
  moments: { name: 'Moments', icon: 'video', group: 'SteelSeries Moments' },
  nvidia: { name: 'NVIDIA', icon: 'camera', group: 'NVIDIA capture' }
};

// What each button does: [service, action, name, icon, note].
const CAPTURE_BUTTONS = {
  'moments:clip': ['moments', 'clip', 'Clip it', 'video', (s) => 'Saves the last ' + capLength(s.clipLength)],
  'moments:desktop': ['moments', 'desktop', 'Desktop capture', 'screen', (s) => (s.desktop ? 'On: recording outside games' : 'Off: records outside games')],
  'moments:mic': ['moments', 'mic', 'Mic in clips', 'mic', (s) => (s.micMuted ? 'Muted' : 'On')],
  'moments:toggle': ['moments', 'toggle', 'Moments on/off', 'power', (s) => (s.status === 'disabled' ? 'Off: tap to turn on' : 'On: tap to turn off')],
  'nvidia:save': ['nvidia', 'save', 'Save replay', 'video', () => 'Saves the last few minutes'],
  'nvidia:replay': ['nvidia', 'replay', 'Instant Replay', 'restart', () => 'Turns it on or off'],
  'nvidia:record': ['nvidia', 'record', 'Record', 'video', () => 'Starts or stops a recording'],
  'nvidia:screenshot': ['nvidia', 'screenshot', 'Screenshot', 'picture', () => 'Saves the screen']
};

// Whether a button's setting is on now (lit), and the icon it shows in that state.
function capOn(id, s) {
  if (id === 'moments:desktop') return !!s.desktop;
  if (id === 'moments:toggle') return !!s.status && s.status !== 'disabled';
  return false;
}
const capMark = (id, s, mark) => (id === 'moments:mic' && s.micMuted ? 'micOff' : mark);

const capLength =(seconds) => (!seconds ? 'few minutes' : seconds >= 60 ? Math.round(seconds / 60) + ' min' : seconds + ' s');

// "Recording Call of Duty", or what is missing.
function captureStatus(service, d) {
  const s = (d || S.data)[service];
  if (!s) return 'Waiting for the companion';
  if (s.error) return s.error;
  if (service === 'moments') {
    if (s.status === 'disabled') return 'Switched off';
    if (s.desktop) return 'Recording the desktop';
    return s.recording ? 'Recording ' + (s.game || 'your game') : 'Starts recording when a game opens';
  }
  if (s.status === 'missing') return 'NVIDIA App is not installed';
  return s.status === 'ready' ? 'Overlay on' : 'Overlay off: turn it on in NVIDIA App';
}

// The same in a few words, for a small button tile; tapping it still shows the full line.
function captureShort(service, d) {
  const s = (d || S.data)[service];
  if (!s) return 'Not connected';
  if (s.error) return 'Not available';
  if (service === 'moments') return s.status === 'disabled' ? 'Switched off' : 'Not ready';
  if (s.status === 'missing') return 'Not installed';
  return s.status === 'ready' ? 'Ready' : 'Overlay off';
}

// Whether a button can work now. Moments on/off works whenever Moments is there; everything else needs it switched on.
const captureReady = (service, d, action) => {
  const s = (d || S.data)[service];
  if (!s || s.error) return false;
  if (service === 'moments') return action === 'toggle' || s.status !== 'disabled';
  return s.status === 'ready';
};

// "5 min ago", "Yesterday 21:07", "3 Nov"
function capAgo(at) {
  const when = new Date(at), mins = Math.round((Date.now() - when) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return mins + ' min ago';
  if (mins < 24 * 60) return Math.round(mins / 60) + ' h ago';
  const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (mins < 48 * 60) return 'Yesterday ' + time;
  return when.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ', ' + time;
}

// Recent clips, without a message on screen when the app is not there.
async function capClips(service, count) {
  try { return (await api('do', { service, action: 'clips', args: { count } })).result || []; } catch (e) { return []; }
}

const capThumbs = new Map();
async function capThumb(service, path) {
  if (!capThumbs.has(path)) capThumbs.set(path, api('do', { service, action: 'thumb', args: { path } }).then((r) => r.result || '', () => ''));
  return capThumbs.get(path);
}

// Plays on the panel in a pop-up, with buttons to watch it in the browser or the PC's own player instead.
const capOpen = (service, clip) => async () => {
  // A screen without H.264 (iCUE) gets a WebM copy, made on the PC the first time.
  const direct = clip.picture || playsMp4;
  const src = direct ? await act(service, 'watch', { path: clip.path }) : null;
  if (direct && !src) return;
  const pop = mediaPopup((clip.game || clip.name) + ', ' + capAgo(clip.at), src, !clip.picture, [
    ['Open in browser', () => act(service, 'browser', { path: clip.path }).then((r) => { if (r !== undefined) toast('Opened in your browser on the PC'); })],
    ['Play on PC', () => act(service, 'open', { path: clip.path }).then((r) => { if (r !== undefined) toast('Playing on your PC'); })]
  ]);
  if (!clip.picture) pop.body.append(capTrimBar(service, clip, pop));
  if (direct) return;
  pop.say('Getting the clip ready for this screen...');
  while (pop.node.isConnected && !$('sheet').hidden) {
    let r;
    try { r = (await api('do', { service, action: 'panel', args: { path: clip.path, av1: playsAv1 } })).result || {}; }
    catch (e) { pop.say(e.message || 'The clip could not be made ready for this screen.'); if (ffmpegNeeded(e.message)) ffmpegPopup(e.message); return; }
    if (r.src) { pop.load(r.src); return; }
    pop.say('Getting the clip ready for this screen: ' + Math.round((r.progress || 0) * 100) + '%. Only the first time; it plays straight away after that.');
    await new Promise((done) => setTimeout(done, 1000));
  }
};

// Under a playing clip: a scrub bar with a crop on it. Drag the playhead to move through the clip; drag the two handles
// at its ends to keep only the part between them (the video follows each handle, and plays that part on a loop). Then
// save that part as a copy, or share it on Discord; uncropped, Share sends the whole clip.
function capTrimBar(service, clip, pop) {
  const marks = { from: null, to: null };
  let v = null, dur = 0, drag = null, shown = false;
  const time = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  const sel = h('div.capSel'), head = h('div.capHead'), hFrom = h('div.capHandle.from'), hTo = h('div.capHandle.to');
  const track = h('div.capScrub.noSwipe', { role: 'slider', 'aria-label': 'Clip position and crop' }, h('div.capRail'), sel, head, hFrom, hTo);
  const label = h('b.capSpan'), now = h('span.capNow');
  const save = h('button.pill', { onclick: () => capTrim(service, clip, marks) }, icon('download'), h('span', null, 'Save trimmed copy'));
  const reset = h('button.pill.quiet', { onclick: () => { marks.from = marks.to = null; draw(); } }, icon('undo'), h('span', null, 'Whole clip'));
  const a = () => marks.from || 0, b = () => (marks.to !== null ? marks.to : dur);
  const pct = (s) => (dur ? Math.max(0, Math.min(100, s / dur * 100)) : 0) + '%';
  const draw = () => {
    const cut = marks.from !== null || marks.to !== null;
    sel.style.left = hFrom.style.left = pct(a());
    hTo.style.left = pct(b());
    sel.style.width = 'calc(' + pct(b()) + ' - ' + pct(a()) + ')';
    head.style.left = pct(v ? v.currentTime : 0);
    track.classList.toggle('ready', dur > 0);
    setText(label, !dur ? 'Loading the clip...' : cut ? time(a()) + ' to ' + time(b()) + ' (' + time(b() - a()) + ')' : 'Drag the ends of the bar to crop');
    setText(now, v && dur ? time(v.currentTime) + ' / ' + time(dur) : '');
    save.disabled = !cut; reset.disabled = !cut;
  };
  // The player may come later (a copy being made for this screen): look for it until it is there.
  const find = setInterval(() => {
    // Stops once the pop-up has gone (the bar was on screen and no longer is).
    if (track.isConnected) shown = true; else if (shown) { clearInterval(find); return; }
    const found = pop.node.querySelector('video');
    if (!found || found === v) return;
    v = found;
    const meta = () => { if (isFinite(v.duration) && v.duration > 0) { dur = v.duration; draw(); } };
    v.addEventListener('loadedmetadata', meta); meta();
    v.addEventListener('timeupdate', () => {
      // Cropped: play the kept part on a loop, so what is kept can be watched before saving.
      if (!drag && (marks.from !== null || marks.to !== null) && (v.currentTime >= b() - 0.05 || v.currentTime < a() - 0.5)) v.currentTime = a();
      draw();
    });
  }, 300);
  const at = (e) => { const r = track.getBoundingClientRect(); return Math.max(0, Math.min(dur, (e.clientX - r.left) / r.width * dur)); };
  track.addEventListener('pointerdown', (e) => {
    if (!dur) return;
    const r = track.getBoundingClientRect(), x = e.clientX - r.left;
    const near = (s) => Math.abs(x - (dur ? s / dur * r.width : 0));
    // A handle within reach of the finger is taken first; anywhere else moves the playhead.
    drag = near(a()) < 36 && near(a()) <= near(b()) ? 'from' : near(b()) < 36 ? 'to' : 'head';
    try { track.setPointerCapture(e.pointerId); } catch (err) { }
    track.classList.add('dragging');
    move(e);
  });
  const move = (e) => {
    if (!drag || !v) return;
    const s = at(e);
    if (drag === 'from') marks.from = Math.min(s, b() - 1) <= 0.2 ? null : Math.round(Math.min(s, b() - 1) * 10) / 10;
    else if (drag === 'to') marks.to = Math.max(s, a() + 1) >= dur - 0.2 ? null : Math.round(Math.max(s, a() + 1) * 10) / 10;
    v.currentTime = drag === 'from' ? a() : drag === 'to' ? b() : s;
    draw();
  };
  track.addEventListener('pointermove', move);
  const end = () => { if (!drag) return; const was = drag; drag = null; track.classList.remove('dragging'); if (v && was !== 'head') { v.currentTime = a(); v.play().catch(() => {}); } };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  draw();
  return h('div.capTrim', null, h('div.capTrimTop', null, label, now), track,
    h('div.capTrimButtons', null, reset, save,
      h('button.pill', { onclick: () => capShare(service, clip, marks, v) }, icon('upload'), h('span', null, 'Share to Discord'))));
}

const capRange = (marks) => ({ from: marks.from || 0, to: marks.to || 0 });

// Saves the marked part next to the clip (it then shows in the clip list too).
async function capTrim(service, clip, marks) {
  const args = { path: clip.path, ...capRange(marks) };
  toast('Saving the trimmed copy...');
  for (;;) {
    let r;
    try { r = (await api('do', { service, action: 'trim', args })).result || {}; }
    catch (e) { toast(e.message); if (ffmpegNeeded(e.message)) ffmpegPopup(e.message); return; }
    if (r.done) { toast('Saved: ' + r.name + ' (' + r.mb + ' MB)'); return; }
    await new Promise((done) => setTimeout(done, 1000));
  }
}

// Discord's own app offers no way to post a file for you, so the clip goes on the PC's clipboard and Discord opens at
// the channel picked here: one paste (Ctrl+V) and Enter in Discord sends it.
async function capShare(service, clip, marks, v) {
  const at = sheetLayer();
  const body = h('div.popBody.capShare');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Share to Discord')), body);
  const say = (text, sub) => body.replaceChildren(h('div.capShareSay', null, h('b', null, text), sub ? h('span.sub', null, sub) : ''));
  const range = capRange(marks);
  const length = v && isFinite(v.duration) ? v.duration : 0;
  const part = length && (range.from || range.to) ? ((range.to || length) - range.from) / length : 1;
  const guess = (clip.mb || 0) * part;
  const go = async (fit) => {
    say('Getting the clip ready...');
    for (;;) {
      if (!body.isConnected) return;
      let r;
      try { r = (await api('do', { service, action: 'share', args: { path: clip.path, ...range, fit } })).result || {}; }
      catch (e) { say('Could not get the clip ready', e.message); if (ffmpegNeeded(e.message)) ffmpegPopup(e.message); return; }
      if (r.done) return pickChannel(r);
      say('Getting the clip ready: ' + Math.round((r.progress || 0) * 100) + '%', fit ? 'Making it fit under 10 MB' : '');
      await new Promise((done) => setTimeout(done, 1000));
    }
  };
  const row = (title, sub, mark, tap) => h('button.row', { onclick: tap }, icon(mark), h('span.rowText', null, h('b', null, title), sub ? h('span.sub', null, sub) : ''));
  const pickChannel = async (r) => {
    const opened = (where) => { toast('In Discord: Ctrl+V, then Enter to send'); at.close(); };
    say('Loading your servers...');
    let servers;
    try { servers = (await api('do', { service: 'discord', action: 'servers' })).result || []; } catch (e) { servers = null; }
    const head = h('div.capShareSay', null, h('b', null, 'Ready: ' + r.mb + ' MB, on the clipboard'), h('span.sub', null, 'Pick where to send it, then paste it in Discord with Ctrl+V'));
    const list = h('div.capShareList');
    const showServers = () => list.replaceChildren(
      row('Just open Discord', 'Pick the chat there', 'open', () => { pick('actions', 'run', { steps: [{ kind: 'open', text: 'discord://' }] })(); opened(); }),
      ...(servers || []).map((s) => row(s.name, '', 'people', () => showChannels(s))));
    const showChannels = async (s) => {
      list.replaceChildren(h('p.sub', null, 'Loading channels...'));
      let chans = [];
      try { chans = ((await api('do', { service: 'discord', action: 'channels', args: { server: s.id } })).result || []).filter((c) => !c.voice); } catch (e) { }
      list.replaceChildren(row('Back to servers', s.name, 'back', showServers),
        ...chans.map((c) => row('# ' + c.name, s.name, 'chat', () => act('discord', 'open', { channel: c.id, guild: s.id }).then((x) => { if (x !== undefined) opened(); }))));
    };
    showServers();
    if (servers === null) list.prepend(h('p.sub', null, 'Discord is not connected here, so its channels cannot be listed.'));
    body.replaceChildren(head, list);
  };
  if (guess > 9.7) {
    body.replaceChildren(h('div.capShareSay', null, h('b', null, 'About ' + Math.round(guess) + ' MB'), h('span.sub', null, 'Discord takes up to 10 MB without Nitro')),
      h('div.capShareList', null,
        row('Make it fit under 10 MB', 'Lower quality, for any Discord account', 'shrink', () => go(true)),
        row('Full quality', 'Needs Nitro for files over 10 MB', 'full', () => go(false))));
  } else go(false);
}

// The menu: the controls, then the newest clips with pictures. Tapping a clip plays it on the PC.
function captureSheet(service) {
  const x = CAPTURE[service];
  return openSheet(x.name, async () => {
    const s = S.data[service] || {};
    const buttons = Object.entries(CAPTURE_BUTTONS).filter(([id]) => id.startsWith(service + ':'));
    const clips = await capClips(service, 18);
    const thumbs = await Promise.all(clips.map((c) => capThumb(service, c.path)));
    return [
      { heading: 'Capture', note: captureStatus(service) },
      ...buttons.map(([id, [svc, action, name, mark, note]]) => {
        const key = s.keys && s.keys[action];
        return { title: name, sub: note(s) + (key ? ' (' + key + ')' : ''), icon: capMark(id, s, mark), stay: true, active: capOn(id, s),
          tap: () => (captureReady(svc, null, action) ? act(svc, action).then((r) => { if (r !== undefined) toast(name + ': done'); }) : toast(captureStatus(service))) };
      }),
      { heading: 'Recent clips', note: clips.length ? 'Tap one to play it here' : 'Nothing saved yet' },
      ...clips.map((c, i) => ({ title: c.game || c.name, sub: capAgo(c.at) + (c.picture ? ', screenshot' : ', ' + Math.round(c.mb) + ' MB'), img: thumbs[i] || undefined, icon: thumbs[i] ? undefined : c.picture ? 'picture' : 'video', stay: true, tap: capOpen(service, c) })),
      { title: 'Open the folder', sub: s.folder || '', icon: 'folder', stay: true, tap: () => act(service, 'folder') }
    ];
  });
}

menus.moments = ['Moments', 'video', () => captureSheet('moments')];
menus.nvidia = ['NVIDIA capture', 'camera', () => captureSheet('nvidia')];

// A strip of the newest clips, refreshed every half minute while on screen.
function clipStrip(service, count, node) {
  const strip = h('div.clipStrip');
  let shown = null, started = Date.now();
  const load = async () => {
    // A strip that was redrawn away stops asking; one on another page waits until it shows
    if (!strip.isConnected) { if (Date.now() - started > 5000) clearInterval(timer); return; }
    if (shown !== null && strip.offsetParent === null) return;
    const clips = await capClips(service, count);
    const key = clips.map((c) => c.path).join('|');
    if (key === shown) return;
    shown = key;
    strip.replaceChildren(...clips.map((c) => {
      const pic = h('span.clipPic'), cell = h('button.clipCell', { onclick: capOpen(service, c), 'aria-label': 'Play ' + (c.game || c.name) },
        pic, h('span.clipText', null, h('b', null, c.game || c.name), h('span.sub', null, capAgo(c.at))));
      capThumb(service, c.path).then((url) => { if (url) pic.style.backgroundImage = 'url("' + url + '")'; else pic.append(icon(c.picture ? 'picture' : 'video')); });
      return cell;
    }));
    if (!clips.length) strip.append(h('p.problem', null, 'No clips yet'));
  };
  const timer = setInterval(load, 30000);
  setTimeout(load, 50);
  return strip;
}

/* ---------- Tiles ---------- */

// The app's main tile: status, its buttons, and the newest clips.
function captureTile(service, buttonIds) {
  return {
    fields: [['label', 'Title', 'text'], ['noClips', 'Hide recent clips', 'check']],
    build(t, node, spot) {
      const x = CAPTURE[service], title = h('b'), status = h('span.sub');
      const buttons = buttonIds.map((id) => {
        const [svc, action, name, mark] = CAPTURE_BUTTONS[id];
        const b = h('button', { onclick: async () => {
          if (!captureReady(svc, null, action)) return toast(captureStatus(svc));
          b.classList.add('sent');
          setTimeout(() => b.classList.remove('sent'), 900);
          await act(svc, action);
        } }, icon(mark), h('span', null, name));
        return [id, b, mark];
      });
      node.classList.add('capture');
      node.classList.toggle('short', spot.h < 3);
      node.append(h('div.top', null, icon(x.icon), title, status, press('more', x.name + ' clips and controls', () => captureSheet(service))),
        h('div.captureButtons', null, buttons.map(([, b]) => b)));
      // One row of the newest clips, more rows on a tall tile.
      const perRow = Math.max(2, Math.min(6, Math.floor(spot.w / 2)));
      if (!t.noClips && spot.h >= 3) node.append(clipStrip(service, perRow * (spot.h >= 6 ? Math.floor((spot.h - 1) / 2.5) : 1), node));
      return (d) => {
        const s = d[service] || {};
        setText(title, t.label || x.name);
        setText(status, captureStatus(service, d));
        node.classList.toggle('live', !!(s.recording || s.desktop));
        // Dim the whole tile only when the app is not there; otherwise just the buttons that can't work now.
        node.classList.toggle('missing', !d[service] || !!s.error || s.status === 'missing');
        for (const [id, b, mark] of buttons) {
          b.classList.toggle('on', capOn(id, s));
          b.classList.toggle('missing', !captureReady(service, d, CAPTURE_BUTTONS[id][1]));
          const want = capMark(id, s, mark);
          if (b.dataset.mark !== want) { b.dataset.mark = want; b.firstChild.replaceWith(icon(want)); }
        }
      };
    }
  };
}

TYPES.moments = captureTile('moments', ['moments:clip', 'moments:desktop', 'moments:mic', 'moments:toggle']);
TYPES.nvidia = captureTile('nvidia', ['nvidia:save', 'nvidia:replay', 'nvidia:record', 'nvidia:screenshot']);
// Too narrow for four buttons: a summary that opens the full tile.
for (const service of ['moments', 'nvidia'])
  TYPES[service].compact = { label: CAPTURE[service].name, icon: CAPTURE[service].icon, when: (s) => s.w <= 3, summary: (d) => captureStatus(service, d) };

// One big button.
TYPES.capbutton = {
  fields: [['what', 'Button', 'select', () => Object.entries(CAPTURE_BUTTONS).map(([id, b]) => [id, CAPTURE[b[0]].name + ': ' + b[2]])], ...LOOK],
  build(t, node) {
    const [svc, action, name, mark, note] = CAPTURE_BUTTONS[t.what] || CAPTURE_BUTTONS['moments:clip'];
    const id = CAPTURE_BUTTONS[t.what] ? t.what : 'moments:clip';
    const lasting = id === 'moments:desktop' || id === 'moments:toggle';
    const f = face(t, mark, name), status = h('span.sub');
    node.classList.add('switch', 'capButton');
    node.append(h('button.press', { onclick: async () => {
      if (!captureReady(svc, null, action)) return toast(captureStatus(svc));
      if (!lasting) {
        node.classList.add('on');
        setTimeout(() => node.classList.remove('on'), 900);
      }
      await act(svc, action);
    } }, f.mark, h('span.words', null, f.text, status)));
    return (d) => {
      const s = d[svc] || {}, ready = captureReady(svc, d, action);
      node.classList.toggle('missing', !ready);
      // A few words, the same at every size; tapping it shows the full line.
      setText(status, ready ? note(s) : captureShort(svc, d));
      if (lasting) node.classList.toggle('on', capOn(id, s));
    };
  }
};

TYPES.capbutton.grow = true;

// The newest clips as a grid of pictures.
TYPES.clips = {
  fields: [['from', 'Clips from', 'select', () => [['moments', 'SteelSeries Moments'], ['nvidia', 'NVIDIA']]], ['label', 'Title', 'text']],
  build(t, node, spot) {
    const service = t.from === 'nvidia' ? 'nvidia' : 'moments', x = CAPTURE[service];
    node.classList.add('capture', 'clipsTile');
    node.append(h('div.top', null, icon('folder'), h('b', null, t.label || x.name + ' clips'), press('more', 'All clips', () => captureSheet(service))),
      clipStrip(service, Math.max(2, Math.floor(spot.w / 2.5) * Math.max(1, Math.floor((spot.h - 1) / 2))), node));
    return () => {};
  }
};

CATALOG.push(
  ['SteelSeries Moments', 'Moments', 'video', { type: 'moments', w: 8, h: 4 }],
  ['SteelSeries Moments', 'Clip it button', 'video', { type: 'capbutton', what: 'moments:clip', w: 2, h: 2 }],
  ['SteelSeries Moments', 'Desktop capture button', 'screen', { type: 'capbutton', what: 'moments:desktop', w: 2, h: 2 }],
  ['SteelSeries Moments', 'Clip mic mute button', 'mic', { type: 'capbutton', what: 'moments:mic', w: 2, h: 2 }],
  ['SteelSeries Moments', 'Moments on/off button', 'power', { type: 'capbutton', what: 'moments:toggle', w: 2, h: 2 }],
  ['SteelSeries Moments', 'Recent Moments clips', 'folder', { type: 'clips', from: 'moments', w: 8, h: 4 }],
  ['SteelSeries Moments', 'Moments menu', 'video', { type: 'menu', what: 'moments', w: 2, h: 2 }],
  ['NVIDIA capture', 'NVIDIA capture', 'camera', { type: 'nvidia', w: 8, h: 4 }],
  ['NVIDIA capture', 'Save replay button', 'video', { type: 'capbutton', what: 'nvidia:save', w: 2, h: 2 }],
  ['NVIDIA capture', 'Instant Replay on/off button', 'restart', { type: 'capbutton', what: 'nvidia:replay', w: 2, h: 2 }],
  ['NVIDIA capture', 'Record button', 'video', { type: 'capbutton', what: 'nvidia:record', w: 2, h: 2 }],
  ['NVIDIA capture', 'Screenshot button', 'picture', { type: 'capbutton', what: 'nvidia:screenshot', w: 2, h: 2 }],
  ['NVIDIA capture', 'Recent NVIDIA captures', 'folder', { type: 'clips', from: 'nvidia', w: 8, h: 4 }],
  ['NVIDIA capture', 'NVIDIA menu', 'camera', { type: 'menu', what: 'nvidia', w: 2, h: 2 }]);

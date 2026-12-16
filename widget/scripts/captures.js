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

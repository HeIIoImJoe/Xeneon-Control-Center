// Game capture: SteelSeries Moments and NVIDIA Instant Replay. Buttons press each app's own hotkey on the PC;
// recent clips come from the folder each app saves to, and play in a pop-up when tapped.

ICONS.starFull = 0xE735; // Windows' filled star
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

// Recent clips. capList says why when it cannot; capClips just gives none, for the menu.
const capList = async (service, count, fav) => (await api('do', { service, action: 'clips', args: { count, ...(fav ? { fav } : {}) } })).result || [];
async function capClips(service, count) {
  try { return await capList(service, count); } catch (e) { return []; }
}
const capProblem = (e) => (e instanceof TypeError ? 'The companion app is not running.' : /SteelSeries|Moments|NVIDIA|capture folder/.test(e.message) ? e.message : 'Your clips could not be read just now.');

// Clip strips on screen, so a clip just saved or deleted shows at once instead of at the next half minute. They all ask
// together, so the PC looks through the folder once for all of them; ones redrawn away are let go.
const capStrips = new Set();
const capTidy = () => { for (const s of capStrips) if (!s.node.isConnected && Date.now() - s.at > 5000) capStrips.delete(s); };
const capRefresh = () => { capTidy(); for (const s of capStrips) if (s.node.isConnected) s.load(); };
setInterval(capRefresh, 30000);

// After Clip it, Save replay or Screenshot: watches the folder for up to 20 seconds and tells say('saving' | 'saved' | 'none', clip).
// "Saved" is only ever said about a new file that has stopped growing. If the folder cannot be read, it says nothing.
const CAP_SAVES = ['clip', 'save', 'screenshot'];
async function capAfter(service, before, say) {
  let old, last = null;
  try { old = (await before)[0]; } catch (e) { return; }
  say('saving');
  for (let i = 0; i < 10; i++) {
    await new Promise((done) => setTimeout(done, 2000));
    let now;
    try { now = (await capList(service, 1))[0]; } catch (e) { continue; }
    if (!now || (old && (now.path === old.path || now.at < old.at))) continue;
    if (last && last.path === now.path && last.mb === now.mb) { capRefresh(); say('saved', now); return; }
    last = now;
  }
  say('none');
}
// Presses the button and, for the ones that save a file, watches for it.
async function capPress(service, action, say) {
  const before = say && CAP_SAVES.includes(action) ? capList(service, 1) : null;
  if (before) before.catch(() => {});
  const r = await act(service, action);
  if (r !== undefined && before) capAfter(service, before, say);
  return r;
}
const capSaid = (what, clip) => { if (what === 'saved') toast('Saved: ' + (clip.game || clip.name)); else if (what === 'none') toast('No new file has appeared yet.'); };
// What each button's last press came to, for half a minute: kept here as a tile is made anew when the page is turned.
const capLast = new Map();
const capLastOf = (id) => { const l = capLast.get(id); return l && (l.what === 'saving' || Date.now() - l.at < 30000) ? l : null; };

const capThumbs = new Map();
async function capThumb(service, path) {
  if (!capThumbs.has(path)) capThumbs.set(path, api('do', { service, action: 'thumb', args: { path } }).then((r) => r.result || '', () => '').then((u) => { if (!u) setTimeout(() => capThumbs.delete(path), 60000); return u; })); // none yet: asked again after a minute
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
  pop.node.querySelector('.sheetTop').append(capStar(service, clip), capDelete(service, clip, pop));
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

// A star that marks a clip as a favourite; the PC keeps the list (companion\Capture.cs).
function capStar(service, clip) {
  const b = h('button.round.clipStar', { onclick: async (e) => {
    e.stopPropagation();
    clip.fav = !clip.fav; show();
    if (await act(service, 'fav', { path: clip.path, on: clip.fav }) === undefined) { clip.fav = !clip.fav; show(); }
    else capRefresh();
  } }, icon('star'));
  const show = () => { b.classList.toggle('on', !!clip.fav); b.setAttribute('aria-label', clip.fav ? 'Remove from favourites' : 'Add to favourites'); setIcon(b.firstChild, clip.fav ? 'starFull' : 'star'); };
  show();
  return b;
}

// To the PC's Recycle Bin, on a second tap.
function capDelete(service, clip, pop) {
  const label = h('span', null, 'Delete');
  let armed = 0;
  const b = h('button.pill.quiet.clipDelete', { onclick: async () => {
    if (Date.now() - armed > 4000) {
      armed = Date.now(); b.classList.add('armed'); setText(label, 'Tap again to delete');
      setTimeout(() => { if (Date.now() - armed >= 4000) { b.classList.remove('armed'); setText(label, 'Delete'); } }, 4100);
      return;
    }
    b.disabled = true;
    pop.node.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); }); // lets go of the file
    const r = await act(service, 'delete', { path: clip.path });
    pop.close();
    if (r === undefined) return;
    toast('Moved to the Recycle Bin on your PC.');
    capRefresh();
  } }, icon('trash'), label);
  return b;
}

// Under a playing clip: a scrub bar with a crop on it. Drag the playhead to move through the clip; drag the two handles
// at its ends to keep only the part between them (the video follows each handle, and plays that part on a loop). Then
// save that part as a copy, or share it on Discord; uncropped, Share sends the whole clip.
// Each clip's crop is kept on this screen, so opening the clip again shows it as it was left. shortcut: the last 50 clips.
const CAP_MARKS = 'cc-cap-marks';
function capKeep(path, marks) {
  const all = stored(CAP_MARKS, {});
  delete all[path];
  if (marks.from !== null || marks.to !== null || marks.tall) all[path] = marks;
  for (const old of Object.keys(all).slice(0, -50)) delete all[old];
  try { localStorage.setItem(CAP_MARKS, JSON.stringify(all)); } catch (e) { /* it opens whole next time */ }
}
function capTrimBar(service, clip, pop) {
  const marks = { from: null, to: null, ...stored(CAP_MARKS, {})[clip.path] }, keep = () => capKeep(clip.path, marks);
  let v = null, dur = 0, drag = null, shown = false;
  const time = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  const sel = h('div.capSel'), head = h('div.capHead'), hFrom = h('div.capHandle.from'), hTo = h('div.capHandle.to');
  const track = h('div.capScrub.noSwipe', { role: 'slider', 'aria-label': 'Clip position and crop' }, h('div.capRail'), sel, head, hFrom, hTo);
  const label = h('b.capSpan'), now = h('span.capNow');
  const save = h('button.pill', { onclick: () => capTrim(service, clip, marks) }, icon('download'), h('span', null, 'Save trimmed copy'));
  // Only the middle of the picture, upright: the player shows what is kept.
  const tall = h('button.pill.quiet', { 'aria-pressed': 'false', onclick: () => { marks.tall = !marks.tall; showTall(); draw(); keep(); } }, icon('screen'), h('span', null, 'Tall, for a phone'));
  const showTall = () => { const box = pop.node.querySelector('.player'); if (box) box.classList.toggle('capTall', !!marks.tall); };
  const reset = h('button.pill.quiet', { onclick: () => { marks.from = marks.to = null; draw(); keep(); } }, icon('undo'), h('span', null, 'Whole clip'));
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
    save.disabled = !cut && !marks.tall; reset.disabled = !cut;
    setText(save.lastChild, marks.tall ? 'Save tall copy' : 'Save trimmed copy');
    tall.classList.toggle('on', !!marks.tall); setIcon(tall.firstChild, marks.tall ? 'check' : 'screen'); tall.setAttribute('aria-pressed', String(!!marks.tall));
  };
  // The player may come later (a copy being made for this screen): look for it until it is there.
  const find = setInterval(() => {
    // Stops once the pop-up has gone (the bar was on screen and no longer is).
    if (track.isConnected) shown = true; else if (shown) { clearInterval(find); return; }
    const found = pop.node.querySelector('video');
    if (!found || found === v) return;
    v = found;
    const meta = () => { if (isFinite(v.duration) && v.duration > 0) { dur = v.duration; if (marks.from && v.currentTime < marks.from) v.currentTime = marks.from; draw(); } };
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
  const end = () => { if (!drag) return; const was = drag; drag = null; track.classList.remove('dragging'); if (was !== 'head') keep(); if (v && was !== 'head') { v.currentTime = a(); v.play().catch(() => {}); } };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  showTall(); draw();
  return h('div.capTrim', null, h('div.capTrimTop', null, label, now), track,
    h('div.capTrimButtons', null, reset, tall, save,
      h('button.pill', { onclick: () => capShare(service, clip, marks, v) }, icon('upload'), h('span', null, 'Share to Discord'))));
}

const capRange = (marks) => ({ from: marks.from || 0, to: marks.to || 0, ...(marks.tall ? { tall: true } : {}) });

// Saves the marked part next to the clip (it then shows in the clip list too).
async function capTrim(service, clip, marks) {
  const args = { path: clip.path, ...capRange(marks) };
  toast(marks.tall ? 'Saving the tall copy...' : 'Saving the trimmed copy...');
  for (;;) {
    let r;
    try { r = (await api('do', { service, action: 'trim', args })).result || {}; }
    catch (e) { toast(e.message); if (ffmpegNeeded(e.message)) ffmpegPopup(e.message); return; }
    if (r.done) { toast('Saved: ' + r.name + ' (' + r.mb + ' MB)'); capRefresh(); return; }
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
      row('Post without pasting next time', 'Set up a channel of your own server once', 'link', () => capPlaces(service)),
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
  // Channels set up to post to: one tap, and nothing to paste.
  let places = [];
  try { places = (await api('do', { service, action: 'places' })).result || []; } catch (e) { /* the usual way still works */ }
  if (!body.isConnected) return;
  const paste = () => { if (guess > 9.7) bySize(); else go(false); };
  if (places.length) {
    body.replaceChildren(h('div.capShareSay', null, h('b', null, 'Post this clip'), h('span.sub', null, guess > 9.7 ? 'Made to fit under 10 MB, which every server takes' : 'Everyone in that channel can see it')),
      h('div.capShareList', null, ...places.map((p) => row('Post to ' + p.name, 'Sends it now', 'upload', () => capPost(service, clip, { ...range, fit: guess > 9.7 }, p, body, at.close))),
        row('Another chat', 'You paste it in Discord with Ctrl+V', 'chat', paste), row('Places to post to', 'Add or remove one', 'settings', () => capPlaces(service))));
    return;
  }
  paste();
  function bySize() {
    body.replaceChildren(h('div.capShareSay', null, h('b', null, 'About ' + Math.round(guess) + ' MB'), h('span.sub', null, 'Discord takes up to 10 MB without Nitro')),
      h('div.capShareList', null,
        row('Make it fit under 10 MB', 'Lower quality, for any Discord account', 'shrink', () => go(true)),
        row('Full quality', 'Needs Nitro for files over 10 MB', 'full', () => go(false))));
  }
}

// Posts through the place's webhook (companion\Capture.cs ClipPost). It goes on when this page is closed, and then says so at the bottom.
async function capPost(service, clip, args, place, body, close) {
  const go = Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => x.toString(16).padStart(2, '0')).join('');
  const say = (text, sub, ...buttons) => { if (body.isConnected) body.replaceChildren(h('div.capShareSay', null, h('b', null, text), sub ? h('span.sub', null, sub) : ''), h('div.capTrimButtons', null, ...buttons)); };
  say('Getting the clip ready...');
  for (;;) {
    let r;
    try { r = (await api('do', { service, action: 'post', args: { id: place.id, go, path: clip.path, ...args } })).result || {}; }
    catch (e) {
      if (!body.isConnected) toast('The clip was not posted. ' + e.message);
      const big = /a file this big/.test(e.message) && !args.fit; // that server takes less than most
      say('The clip was not posted', e.message, big ? h('button.pill', { onclick: () => capPost(service, clip, { ...args, fit: true }, place, body, close) }, 'Make it fit under 10 MB') : null); if (ffmpegNeeded(e.message)) ffmpegPopup(e.message); return;
    }
    if (r.done) {
      if (!body.isConnected) { toast('Posted to ' + place.name + '.'); return; }
      const back = h('button.pill.quiet', { onclick: async () => { back.disabled = true; if (await act(service, 'unpost', { id: place.id, message: r.message }) === undefined) { back.disabled = false; return; } say('Taken back', 'The post is gone from ' + place.name + '.', h('button.pill', { onclick: close }, 'Done')); } }, icon('undo'), h('span', null, 'Take it back'));
      say('Posted to ' + place.name, r.mb + ' MB', r.message ? back : null, h('button.pill', { onclick: close }, 'Done'));
      return;
    }
    say((r.what === 'sending' ? 'Sending it: ' : 'Getting the clip ready: ') + Math.round((r.progress || 0) * 100) + '%', 'It goes on if you close this.');
    await new Promise((done) => setTimeout(done, 700));
  }
}

// The channels clips can be posted to. The address comes from the PC's clipboard, so it is never typed or shown here.
function capPlaces(service) {
  const pop = popup('Places to post clips');
  const draw = async () => {
    let places;
    try { places = (await api('do', { service, action: 'places' })).result || []; } catch (e) { pop.body.replaceChildren(h('p.problem', null, e.message)); return; }
    const add = h('button.pill', { onclick: async () => {
      add.disabled = true;
      const r = await act(service, 'placeAdd');
      if (r === undefined) { add.disabled = false; return; }
      toast('Added: ' + r.name); draw();
    } }, icon('add'), h('span', null, 'Add from the clipboard'));
    pop.body.replaceChildren(h('div.capShareSay', null, h('b', null, places.length ? 'Add another' : 'Post clips to a channel in one tap'),
      h('span.sub', null, 'On your PC, in a Discord server you manage: Server Settings, Integrations, Webhooks, New Webhook. Choose the channel, tap Copy Webhook URL, then come back here.'),
      h('span.sub', null, 'Anyone with that address can post there, so it is kept with your sign-ins on this PC and never shown.')), h('div.capTrimButtons.capLeft', null, add),
      h('div.capShareList', null, ...places.map((p) => {
        const sub = h('span.sub', null, 'Tap to remove'); let armed = 0;
        return h('button.row', { onclick: async () => { if (Date.now() - armed > 4000) { armed = Date.now(); setText(sub, 'Tap again to remove it here'); return; } if (await act(service, 'placeRemove', { id: p.id }) !== undefined) draw(); } }, icon('chat'), h('span.rowText', null, h('b', null, p.name), sub));
      })));
  };
  draw();
}

/* ---------- Sorting the new clips: Keep, Star or Bin, one after another ---------- */

// "New" is since the last one sorted on this panel, or the last day when none has been.
const capSortKey = (service) => 'cc-sorted:' + service;
const capNew = (service, clips) => { const since = Number(localStorage.getItem(capSortKey(service))) || Date.now() - 86400000; return clips.filter((c) => +new Date(c.at) > since).reverse(); };

// Oldest first, so stopping halfway leaves the rest new. The last three choices can be undone: a clip put in the bin is moved
// there only when it is no longer one of those, or when this page is left. If the panel goes off before then, it stays, and is new again.
async function capSort(service) {
  let list;
  try { list = capNew(service, await capList(service, 60)); } catch (e) { toast(capProblem(e)); return; }
  if (!list.length) { toast('No new clips since you last sorted them.'); return; }
  const start = localStorage.getItem(capSortKey(service)), past = [], starred = new Set();
  let i = 0, turn = 0, over = false, binned = 0, moving = Promise.resolve();
  const at = sheetLayer(true), title = h('b'), sub = h('span.sub'), box = h('div.player');
  const big = (kind, mark, words, what) => h('button.capChoice.' + kind, { onclick: () => choose(what) }, icon(mark), h('span', null, words));
  const undo = h('button.pill.quiet', { onclick: () => back() }, icon('undo'), h('span', null, 'Undo'));
  const side = h('div.capSortSide', null, big('keep', 'check', 'Keep', 'keep'), big('star', 'star', 'Star', 'star'), big('bin', 'trash', 'Bin', 'bin'));
  const root = h('div.capSort', null, box, side);
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('div.capSortTitle', null, title, sub), speakerButton('clips'), undo), root);
  const mark = () => {
    const bin = past.find((x) => x.what === 'bin'), upTo = bin ? +new Date(bin.clip.at) - 1 : i ? +new Date(list[i - 1].at) : Number(start) || 0;
    if (upTo) localStorage.setItem(capSortKey(service), upTo); else localStorage.removeItem(capSortKey(service));
  };
  const settle = (x) => { if (x.what === 'bin') moving = moving.then(async () => { if (await act(service, 'delete', { path: x.clip.path }) !== undefined) binned++; }); };
  const choose = (what) => {
    if (over || i >= list.length) return;
    const clip = list[i], x = { what, clip };
    if (what === 'star' && !clip.fav) { x.set = clip.fav = true; act(service, 'fav', { path: clip.path, on: true }); }
    if (clip.fav && what !== 'bin' && !clip.picture) starred.add(clip.path);
    past.push(x);
    if (past.length > 3) settle(past.shift());
    i++; mark(); show();
  };
  const back = () => {
    const x = past.pop();
    if (!x || over) return;
    if (x.set) { x.clip.fav = false; act(service, 'fav', { path: x.clip.path, on: false }); }
    starred.delete(x.clip.path);
    i--; mark(); show();
  };
  const say = (text) => box.replaceChildren(h('p.problem', null, text));
  const show = async () => {
    const mine = ++turn, clip = list[i], stale = () => mine !== turn || over;
    undo.disabled = !past.length;
    side.hidden = !clip;
    root.classList.toggle('done', !clip);
    if (!clip) {
      const bins = past.filter((x) => x.what === 'bin').length;
      setText(title, 'All sorted'); setText(sub, '');
      box.replaceChildren(h('div.capSorted', null, h('b', null, list.length + (list.length === 1 ? ' clip sorted' : ' clips sorted')),
        h('span', null, bins ? 'The last ' + (bins === 1 ? 'one' : bins) + ' you binned can still be undone. Done moves ' + (bins === 1 ? 'it' : 'them') + ' to the Recycle Bin on your PC.' : ''),
        h('div.capTrimButtons', null, starred.size > 1 ? h('button.pill.quiet', { onclick: () => { const picked = [...starred]; at.close(); capBest(service, picked); } }, icon('video'), h('span', null, 'Join the starred ones')) : null, h('button.pill', { onclick: at.close }, 'Done'))));
      return;
    }
    setText(title, (i + 1) + ' of ' + list.length); setText(sub, (clip.game || clip.name) + ', ' + capAgo(clip.at) + (clip.fav ? ', starred' : ''));
    say('Getting the clip...');
    const failed = () => { if (!stale()) say(clip.picture ? 'The picture did not load.' : 'This screen cannot play that clip. You can still sort it.'); };
    const play = (src) => { const url = src.startsWith('/') ? API.replace(/\/api$/, '') + src : src; box.replaceChildren(clip.picture ? h('img', { src: url, alt: '', onerror: failed }) : speakerFor('clips', h('video', { src: url, controls: true, autoplay: true, loop: true, playsInline: true, onerror: failed }))); };
    try {
      if (clip.picture || playsMp4) { const r = (await api('do', { service, action: 'watch', args: { path: clip.path } })).result; if (!stale()) play(r); return; }
      for (;;) {
        const r = (await api('do', { service, action: 'panel', args: { path: clip.path, av1: playsAv1 } })).result || {};
        if (stale()) return;
        if (r.src) { play(r.src); break; }
        say('Getting the clip ready for this screen: ' + Math.round((r.progress || 0) * 100) + '%. You can sort it without waiting.');
        await new Promise((done) => setTimeout(done, 1000));
        if (stale()) return;
      }
      const next = list[i + 1]; // only the next one is made ready ahead of time
      if (next && !next.picture) api('do', { service, action: 'panel', args: { path: next.path, av1: playsAv1 } }).catch(() => {});
    } catch (e) { if (!stale()) { say(e.message || 'The clip could not be shown.'); if (ffmpegNeeded(e.message)) ffmpegPopup(e.message); } }
  };
  // However the page is left, what is in the bin goes there then.
  const watch = setInterval(async () => {
    if (root.isConnected && !$('sheet').hidden) return;
    clearInterval(watch); over = true; turn++;
    box.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); }); // lets go of the file
    past.forEach(settle); past.length = 0;
    await moving;
    if (i) mark();
    if (binned) toast(binned + (binned === 1 ? ' clip' : ' clips') + ' moved to the Recycle Bin on your PC.');
    capRefresh();
  }, 400);
  show();
}

/* ---------- Best of: starred clips joined into one video ---------- */

// picked: the paths to start with; otherwise the starred clips of the last day.
async function capBest(service, picked) {
  const pop = popup('Join starred clips');
  pop.body.replaceChildren(h('p.sub', null, 'Looking for starred clips...'));
  let clips;
  try { clips = (await capList(service, 60, true)).filter((c) => !c.picture).reverse(); } catch (e) { pop.body.replaceChildren(h('p.problem', null, capProblem(e))); return; }
  if (clips.length < 2) { pop.body.replaceChildren(h('p.problem', null, 'Star at least two clips first, then join them here.')); return; }
  const on = new Set(clips.filter((c) => (picked ? picked.includes(c.path) : Date.now() - new Date(c.at) < 86400000)).slice(-20).map((c) => c.path));
  const go = h('button.pill', { onclick: async () => {
    const paths = clips.filter((c) => on.has(c.path)).map((c) => c.path), name = 'Best of ' + new Date(clips.find((c) => c.path === paths[paths.length - 1]).at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const say = (text, sub) => { if (pop.body.isConnected) pop.body.replaceChildren(h('div.capShareSay', null, h('b', null, text), h('span.sub', null, sub || ''))); };
    for (;;) {
      let r;
      try { r = (await api('do', { service, action: 'join', args: { paths, name } })).result || {}; }
      catch (e) { if (pop.body.isConnected) say('The clips were not joined', e.message); else toast(e.message); if (ffmpegNeeded(e.message)) ffmpegPopup(e.message); return; }
      if (r.done) { capRefresh(); say('Saved: ' + r.name, r.mb + ' MB, beside your clips'); if (!pop.body.isConnected) toast('Saved: ' + r.name); return; }
      say('Joining ' + paths.length + ' clips: ' + Math.round((r.progress || 0) * 100) + '%', 'It goes on if you close this.');
      await new Promise((done) => setTimeout(done, 1000));
    }
  } }, icon('video'), h('span'));
  const list = h('div.capShareList', null, ...clips.slice().reverse().map((c) => {
    const pic = h('span.capPic'), b = h('button.row', { onclick: () => { if (on.has(c.path)) on.delete(c.path); else on.add(c.path); draw(); } }, pic, h('span.rowText', null, h('b', null, c.game || c.name), h('span.sub', null, capAgo(c.at))), icon('check'));
    capThumb(service, c.path).then((u) => { if (u) pic.style.backgroundImage = 'url("' + u + '")'; });
    b.dataset.path = c.path;
    return b;
  }));
  const draw = () => {
    for (const b of list.children) { b.classList.toggle('on', on.has(b.dataset.path)); b.setAttribute('aria-pressed', String(on.has(b.dataset.path))); }
    go.disabled = on.size < 2 || on.size > 20;
    setText(go.lastChild, on.size > 20 ? 'Up to 20 at once' : on.size < 2 ? 'Pick at least two' : 'Join ' + on.size + ' clips');
  };
  draw();
  pop.body.replaceChildren(h('p.sub', null, 'Joined in the order they were made, oldest first. The clips themselves stay as they are.'), h('div.capTrimButtons.capLeft', null, go), list);
}

/* ---------- Clearing out old clips ---------- */

const capSize = (mb) => (mb >= 1024 ? Math.round(mb / 102.4) / 10 + ' GB' : Math.round(mb) + ' MB');
const capClear = (service) => openSheet('Clear out old clips', async () => {
  let s;
  try { s = (await api('do', { service, action: 'sizes', args: { days: [30, 90, 180] } })).result; } catch (e) { return [{ title: 'Your clips could not be counted', sub: e.message, icon: 'warning', stay: true }]; }
  const rows = s.old.filter((o) => o.count);
  return [{ heading: s.count + (s.count === 1 ? ' clip' : ' clips') + ', ' + capSize(s.mb), note: 'Starred clips, and files the recorder did not name, are never cleared out' },
    ...(rows.length ? rows.map((o) => ({ title: capOld(o.count) + ' over ' + o.days + ' days old', sub: capSize(o.mb), icon: 'trash', stay: true, tap: () => capClearAsk(service, s, o) }))
      : [{ title: 'Nothing to clear out', sub: 'Every clip is starred, or less than 30 days old', icon: 'check', stay: true, tap: () => {} }])];
}, true);
const capOld = (n) => n + ' unstarred ' + (n === 1 ? 'clip' : 'clips');
// The second tap, on a page of its own: from which folder, how many, and what the Recycle Bin can take.
function capClearAsk(service, s, o) {
  const pop = popup('Clear out old clips'), n = o.fits, p = (text, kind) => h('p' + (kind || ''), null, text);
  const go = h('button.pill', { hidden: !n, onclick: async () => {
    closeSheet();
    toast('Moving them to the Recycle Bin...');
    const r = await act(service, 'clearOld', { days: o.days, count: o.count });
    if (r === undefined) return;
    toast(r.left ? r.gone + ' moved, ' + r.left + ' left. ' + r.why : r.gone + (r.gone === 1 ? ' clip' : ' clips') + ' moved to the Recycle Bin on your PC.');
    capRefresh();
  } }, 'Move ' + n + ' to the Recycle Bin');
  pop.body.append(h('div.capAsk', null, p(capOld(o.count) + ' over ' + o.days + ' days old, ' + capSize(o.mb) + ', from:'), ...s.folders.map((f) => p(f, '.capPath')),
    n < o.count ? p(n ? 'Your Recycle Bin has room for ' + n + ' of them, ' + capSize(o.fitsMb) + '. The rest stay where they are.' : 'Your Recycle Bin has no room for them. Empty it first.') : null,
    o.binKnown ? null : p('The size of your Recycle Bin could not be read. A large clear-out can empty older things from it for good.', '.problem'),
    h('div.cdRow', null, go, h('button.pill.quiet', { onclick: closeSheet }, 'Keep them'))));
}

// The menu: the controls, then the newest clips with pictures. Tapping a clip plays it on the PC.
function captureSheet(service) {
  const x = CAPTURE[service];
  return openSheet(x.name, async () => {
    const s = S.data[service] || {};
    const buttons = Object.entries(CAPTURE_BUTTONS).filter(([id]) => id.startsWith(service + ':'));
    const all = await capClips(service, 60), clips = all.slice(0, 18), fresh = capNew(service, all).length;
    const thumbs = await Promise.all(clips.map((c) => capThumb(service, c.path)));
    return [
      { heading: 'Capture', note: captureStatus(service) },
      ...buttons.map(([id, [svc, action, name, mark, note]]) => {
        const key = s.keys && s.keys[action];
        return { title: name, sub: note(s) + (key ? ' (' + key + ')' : ''), icon: capMark(id, s, mark), stay: true, active: capOn(id, s),
          tap: () => (captureReady(svc, null, action) ? capPress(svc, action, capSaid).then((r) => { if (r !== undefined && !CAP_SAVES.includes(action)) toast(name + ': done'); }) : toast(captureStatus(service))) };
      }),
      ...(all.length ? [{ heading: 'Your clips' },
        { title: 'Sort the new ones', sub: fresh ? fresh + ' since last time: keep, star or bin each in one tap' : 'None since last time', icon: 'list', stay: true, tap: () => capSort(service) },
        { title: 'Join starred clips', sub: 'One video of the best ones', icon: 'video', stay: true, tap: () => capBest(service) },
        { title: 'Clear out old clips', sub: 'Unstarred ones, to the Recycle Bin', icon: 'trash', stay: true, tap: () => capClear(service) },
        { title: 'Places to post to', sub: 'Discord channels, for one-tap posting', icon: 'link', stay: true, tap: () => capPlaces(service) }] : []),
      { heading: 'Recent clips', note: clips.length ? 'Tap one to play it here' : 'Nothing saved yet' },
      ...clips.map((c, i) => ({ title: c.game || c.name, sub: capAgo(c.at) + (c.picture ? ', screenshot' : ', ' + Math.round(c.mb) + ' MB'), img: thumbs[i] || undefined, icon: thumbs[i] ? undefined : c.picture ? 'picture' : 'video', stay: true, tap: capOpen(service, c) })),
      { title: 'Open the folder', sub: s.folder || '', icon: 'folder', stay: true, tap: () => act(service, 'folder') }
    ];
  });
}

menus.moments = ['Moments', 'video', () => captureSheet('moments')];
menus.nvidia = ['NVIDIA capture', 'camera', () => captureSheet('nvidia')];

// A strip of the newest clips, refreshed every half minute while on screen. pickOf: a tile whose strip scrolls back
// through older clips gives what to show, { fav, game }; only the pictures scrolled into view are fetched.
function clipStrip(service, count, node, pickOf) {
  const strip = h('div.clipStrip' + (pickOf ? '.scrolls' : ''), null, h('p.problem', null, 'Looking for clips...'));
  const opens = appButton(service === 'moments' ? 'gg' : 'nvidia');
  let shown = null, asked = 0;
  const seen = pickOf && new IntersectionObserver((all) => { for (const e of all) if (e.isIntersecting && e.target.draw) { e.target.draw(); e.target.draw = null; seen.unobserve(e.target); } }, { root: strip, rootMargin: '200px' });
  if (pickOf) vScroll(strip);
  const load = async () => {
    if (!strip.isConnected) return; // redrawn away; one on another page waits until it shows
    if (shown !== null && strip.offsetParent === null) return;
    const want = pickOf ? pickOf() : {}, mine = ++asked;
    let clips;
    try { clips = await capList(service, pickOf ? 60 : count, want.fav); }
    catch (e) {
      if (mine !== asked || (shown && shown !== 'problem')) return; // what was there before is better than nothing
      shown = 'problem';
      opens.show(S.data);
      strip.replaceChildren(h('p.problem', null, capProblem(e)), opens);
      return;
    }
    if (mine !== asked) return; // a filter was tapped meanwhile
    if (pickOf) pickOf(clips);
    if (want.game) clips = clips.filter((c) => capSame(c.game, want.game));
    const key = JSON.stringify([want, clips.map((c) => [c.path, c.fav])]);
    if (key === shown) { [...strip.querySelectorAll('.clipCell .sub')].forEach((s, i) => { if (clips[i]) setText(s, capAgo(clips[i].at)); }); return; } // the same clips, a little older
    shown = key;
    strip.replaceChildren(...clips.map((c) => {
      const pic = h('span.clipPic'), cell = h('button.clipCell', { onclick: capOpen(service, c), 'aria-label': 'Play ' + (c.game || c.name) },
        pic, h('span.clipText', null, h('b', null, c.game || c.name), h('span.sub', null, capAgo(c.at))));
      const draw = () => capThumb(service, c.path).then((url) => { if (url) pic.style.backgroundImage = 'url("' + url + '")'; else pic.append(icon(c.picture ? 'picture' : 'video')); });
      if (!pickOf) { draw(); return cell; }
      const box = h('div.clipBox', null, cell, capStar(service, c));
      box.draw = draw;
      seen.observe(box);
      return box;
    }));
    if (!clips.length) strip.append(h('p.problem', null, want.fav ? 'No favourites yet. Tap the star on a clip.' : want.game ? 'No clips of ' + want.game + ' yet' : 'No clips yet'));
  };
  capTidy();
  capStrips.add({ node: strip, load, at: Date.now() });
  strip.reload = load;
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
          capPress(svc, action, capSaid);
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
  build(t, node, spot) {
    const [svc, action, name, mark, note] = CAPTURE_BUTTONS[t.what] || CAPTURE_BUTTONS['moments:clip'];
    const id = CAPTURE_BUTTONS[t.what] ? t.what : 'moments:clip';
    const lasting = id === 'moments:desktop' || id === 'moments:toggle';
    const f = face(t, mark, name), status = h('span.sub');
    const watchBtn = h('button.pill.capWatch', { hidden: true, onclick: () => { const l = capLastOf(id); if (l && l.clip) capOpen(svc, l.clip)(); } }, icon('play'), h('span', null, 'Watch'));
    const after = (what, clip) => {
      capLast.set(id, { what, clip, at: Date.now() });
      update();
      if (what !== 'saving') setTimeout(update, 30100);
    };
    node.classList.add('switch', 'capButton');
    node.append(h('button.press', { onclick: async () => {
      if (!captureReady(svc, null, action)) return toast(captureStatus(svc));
      if (!lasting) {
        node.classList.add('on');
        setTimeout(() => node.classList.remove('on'), 900);
      }
      await capPress(svc, action, after);
    } }, f.mark, h('span.words', null, f.text, status)), watchBtn);
    const show = (d) => {
      const s = d[svc] || {}, ready = captureReady(svc, d, action), last = capLastOf(id); // saving, saved (with Watch beside it) or no new file
      node.classList.toggle('missing', !ready);
      // A few words, the same at every size; tapping it shows the full line.
      const rec = id === 'moments:clip' && ready && (s.recording || s.desktop);
      node.classList.toggle('capRec', rec); // a red dot, at any size
      setText(status, last ? { saving: 'Saving...', saved: 'Saved', none: 'No new file yet' }[last.what]
        : id === 'moments:clip' && ready && spot.w >= 4 ? (rec ? 'Recording' + (s.recording && s.game ? ' ' + s.game : s.desktop ? ' the desktop' : '') : 'Not recording now') + ' \u00b7 ' + note(s).toLowerCase()
        : ready ? note(s) : captureShort(svc, d));
      watchBtn.hidden = !(last && last.what === 'saved');
      node.classList.toggle('capSaved', !watchBtn.hidden);
      if (lasting) node.classList.toggle('on', capOn(id, s));
    };
    return show;
  }
};

TYPES.capbutton.grow = true;

// The same game, however the two spell it: Moments says "Call of Duty®", its files "Call-of-Duty".
const capPlain = (g) => String(g || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const capSame = (a, b) => !!capPlain(a) && capPlain(a) === capPlain(b);
const capPicks = new Map(); // what each clips tile is showing, until the panel is reloaded

// The newest clips as a grid of pictures.
TYPES.clips = {
  fields: [['from', 'Clips from', 'select', () => [['moments', 'SteelSeries Moments'], ['nvidia', 'NVIDIA']]], ['label', 'Title', 'text'], ['sort', 'Button to sort new clips', 'check']],
  build(t, node, spot) {
    const service = t.from === 'nvidia' ? 'nvidia' : 'moments', x = CAPTURE[service];
    node.classList.add('capture', 'clipsTile');
    const state = capPicks.get(t.id) || { fav: false, game: '' };
    capPicks.set(t.id, state);
    let newest = '';
    // The game being played, or else the one the newest clip is of. What Moments last said counts only while something on
    // screen keeps it up to date (asked, core.js): it may be days old.
    const current = () => { const s = (!asked || asked.has(service)) && S.data[service] || {}; return (s.recording && s.game) || newest; };
    const wide = spot.w >= 8;
    const gameBtn = h(wide ? 'button.pill.quiet' : 'button.round', { hidden: true, 'aria-label': 'Only this game', onclick: () => { state.game = state.game ? '' : current(); show(); strip.reload(); } }, icon('game'), wide ? h('span', null, 'This game') : null);
    const favBtn = press('star', 'Only favourites', () => { state.fav = !state.fav; show(); strip.reload(); });
    let fresh = 0;
    const sortBtn = t.sort && spot.w >= 5 ? h('button.pill.capNew', { hidden: true, onclick: () => capSort(service) }) : null;
    const show = () => {
      if (sortBtn) { sortBtn.hidden = !fresh; setText(sortBtn, fresh + ' new'); sortBtn.setAttribute('aria-label', 'Sort ' + fresh + ' new clips'); }
      gameBtn.hidden = spot.w < 5 || !(state.game || current());
      gameBtn.classList.toggle('on', !!state.game); favBtn.classList.toggle('on', state.fav);
      setIcon(favBtn.firstChild, state.fav ? 'starFull' : 'star');
      if (wide) setText(gameBtn.lastChild, state.game || 'This game');
    };
    const strip = clipStrip(service, 0, node, (clips) => {
      if (clips) { if (!state.fav) fresh = capNew(service, clips).length; if (!state.fav) newest = (clips.find((c) => c.game) || {}).game || ''; show(); }
      return { ...state };
    });
    strip.style.setProperty('--rows', Math.max(1, Math.floor((spot.h - 1) / 2)));
    if (spot.w < 5) favBtn.hidden = true;
    node.append(h('div.top', null, icon('folder'), h('b', null, t.label || x.name + ' clips'), sortBtn, gameBtn, favBtn,
      spot.w >= 6 ? press('open', 'Open the folder on your PC', () => act(service, 'folder')) : null, press('more', 'All clips', () => captureSheet(service))), strip);
    show();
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

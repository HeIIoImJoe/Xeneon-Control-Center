// Cameras and the doorbell.

/* ---------- Live pictures: one request fetches the newest frame of every camera on screen ---------- */

const cameraViews = new Set();
let camerasRunning = false;

const cameraList = () => (S.data.cameras && S.data.cameras.list) || [];
const cameraFault = () => (S.data.cameras && !S.data.cameras.list && S.data.cameras.error) || '';

function cameraView(id, onclick) {
  const canvas = h('canvas'), name = h('span.label'), note = h('span.sub', null, 'Connecting...');
  const node = h('button.camera', { onclick }, canvas, name, note);
  const view = { id, canvas, node, note, frame: 0, born: Date.now() };
  if (id.startsWith('hass:')) view.every = 1;
  view.rename = () => setText(name, id.startsWith('bambu:') ? bambuCameraName(id) : id.startsWith('hass:') ? hassName(id.slice(5)) : id.startsWith('cctv:hd:') ? camName(id) : (cameraList().find((c) => c.id === id) || { name: '' }).name);
  view.rename();
  cameraViews.add(view);
  runCameras();
  return node;
}

async function runCameras() {
  if (camerasRunning) return;
  camerasRunning = true;
  while (cameraViews.size) {
    const started = Date.now();
    for (const v of cameraViews) if (!v.node.isConnected && started - v.born > 3000) cameraViews.delete(v);
    const seen = [...cameraViews].filter((v) => v.node.checkVisibility({ visibilityProperty: true }));
    // One that fills the panel (v.fast) is asked for alone: the wall behind it cannot be seen.
    const fast = seen.filter((v) => v.fast), showing = fast.length ? fast : seen;
    // One that has said several times why it has no picture is asked less often (drawFrames).
    const visible = showing.filter((v) => !(v.restUntil > started));
    if (!visible.length || !S.online || !slotIsReal()) { await new Promise((r) => setTimeout(r, 500)); continue; }
    // Several views may show one camera; ask for what the furthest behind has.
    // ...and at the size it is actually shown (real screen pixels), so no time goes on shrinking big pictures.
    const shownWidth = (v) => Math.round(v.node.getBoundingClientRect().width * (window.devicePixelRatio || 1));
    // iCUE's browser sometimes shows a half-drawn page (the whole panel flashes) when large parts of it change
    // more than about twice a second. Measured on the Edge: a wall updated together once a second, or one camera
    // twice a second, never flashed; anything faster did.
    // Other browsers, which do not, show one that fills the panel as smoothly as the camera sends it, up to 30 a second.
    const smooth = fast.length && location.port === '47820';
    const want = [...new Set(visible.map((v) => v.id))].map((id) => {
      const views = visible.filter((v) => v.id === id);
      return { id, frame: Math.min(...views.map((v) => v.frame)), w: Math.max(...views.map(shownWidth)), ...(views.some((v) => v.sound) ? { sound: true } : {}), ...(smooth ? { fast: true } : {}), ...(views[0].every ? { every: Math.min(...views.map((v) => v.every)) } : {}) };
    });
    try { await drawFrames(want, visible); }
    catch (e) { await new Promise((r) => setTimeout(r, 1500)); }
    const gap = new Set(showing.map((v) => v.id)).size > 1 ? 1000 : smooth ? 33 : 500;
    await new Promise((r) => setTimeout(r, Math.max(5, gap - (Date.now() - started))));
  }
  camerasRunning = false;
}

async function drawFrames(want, views) {
  const response = await fetch(API + '/frames', { method: 'POST', headers: { 'X-Key': window.CC_KEY || '', 'Content-Type': 'application/json' }, body: JSON.stringify({ want }) });
  if (!response.ok) throw new Error('No pictures');
  const data = await response.arrayBuffer();
  const size = new DataView(data).getInt32(0, true);
  const items = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size)));
  let at = 4 + size;
  const pictures = await Promise.all(items.map((item) => {
    if (!item.size) return null;
    const bytes = new Uint8Array(data, at, item.size);
    at += item.size;
    return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  }));
  // Every camera changes in the same screen update: separate ones made iCUE flicker.
  await new Promise(requestAnimationFrame);
  items.forEach((item, i) => {
    const live = item.status === 'live', picture = pictures[i];
    for (const v of views.filter((x) => x.id === item.id)) {
      if (v.heard) v.heard(item); // a recording: where it has got to (cctv.js)
      if (picture) drawPicture(v, picture, item);
      v.node.classList.toggle('live', live && v.frame > 0);
      // No picture ten times running: a camera still connecting every 2 seconds, one with a problem every 8 (the companion
      // lets go of a camera nobody has asked for in 10). The doorbell wakes for a short time only, so it never waits.
      v.dry = live || v.id === 'doorbell' ? 0 : (v.dry || 0) + 1;
      v.restUntil = v.dry < 10 ? 0 : Date.now() + (/^(connecting|off)$/.test(item.status) ? 2000 : 8000);
      setText(v.note, live ? '' : item.status === 'removed' ? 'This camera was removed' : item.status === 'connecting' || item.status === 'off' ? 'Connecting...' : item.status);
    }
    if (picture) picture.close();
  });
}

// Black bars around a picture (letterboxing, or a black edge the camera adds), as the part worth showing: { x, y, w, h } in pixels.
// A dark night picture is not mistaken for bars: a bar must be near-black almost all the way along, and something has to be left.
const borderProbe = document.createElement('canvas');
function pictureArea(picture) {
  const W = 120, H = Math.max(8, Math.round(W * picture.height / picture.width));
  borderProbe.width = W; borderProbe.height = H;
  const pen = borderProbe.getContext('2d', { willReadFrequently: true });
  pen.drawImage(picture, 0, 0, W, H);
  const px = pen.getImageData(0, 0, W, H).data;
  const dark = (x, y) => { const i = (y * W + x) * 4; return Math.max(px[i], px[i + 1], px[i + 2]) < 22; };
  const rowDark = (y) => { let n = 0; for (let x = 0; x < W; x++) n += dark(x, y); return n > W * 0.96; };
  const colDark = (x, y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) n += dark(x, y); return n > (y1 - y0) * 0.96; };
  let top = 0, bottom = H, left = 0, right = W;
  while (top < H * 0.3 && rowDark(top)) top++;
  while (bottom > H * 0.7 && rowDark(bottom - 1)) bottom--;
  while (left < W * 0.3 && colDark(left, top, bottom)) left++;
  while (right > W * 0.7 && colDark(right - 1, top, bottom)) right--;
  // Bars that run to the limit are a dark or blank picture, not bars: leave that direction alone.
  if (top >= H * 0.3 || bottom <= H * 0.7) { top = 0; bottom = H; }
  if (left >= W * 0.3 || right <= W * 0.7) { left = 0; right = W; }
  // A pixel more off each trimmed side hides the soft edge where the bar meets the picture.
  if (top) top++; if (bottom < H) bottom--; if (left) left++; if (right < W) right--;
  const sx = picture.width / W, sy = picture.height / H;
  return { x: left * sx, y: top * sy, w: (right - left) * sx, h: (bottom - top) * sy };
}

// Fills the space when only a little has to be trimmed to do so; otherwise fits inside it with its own rounded corners.
// Drawn no larger than needed, and in ordinary memory so it needs no graphics layer of its own.
function drawPicture(v, picture, item) {
  if (!v.area || Date.now() - v.areaAt > 4000 || v.areaFrom !== picture.width + 'x' + picture.height) {
    const found = pictureArea(picture), old = v.area;
    // Small changes are noise from the picture itself: keep the crop steady.
    if (!old || ['x', 'y', 'w', 'h'].some((k) => Math.abs(found[k] - old[k]) > picture.width * 0.02)) v.area = found;
    v.areaAt = Date.now();
    v.areaFrom = picture.width + 'x' + picture.height;
  }
  let { x, y, w, h } = v.area;
  const boxW = v.node.clientWidth, boxH = v.node.clientHeight;
  if (!boxW || !boxH) return;
  const ratio = w / h, box = boxW / boxH;
  let showW, showH;
  if (Math.abs(Math.log(ratio / box)) < Math.log(1.22)) {
    // Close enough: trim the long side and fill the whole space.
    if (ratio > box) { const keep = h * box; x += (w - keep) / 2; w = keep; } else { const keep = w / box; y += (h - keep) / 2; h = keep; }
    showW = boxW; showH = boxH;
  } else if (ratio > box) { showW = boxW; showH = boxW / ratio; } else { showH = boxH; showW = boxH * ratio; }
  const width = Math.round(Math.min(w, Math.max(160, showW))), height = Math.round(width * showH / showW);
  if (v.canvas.width !== width || v.canvas.height !== height) { v.canvas.width = width; v.canvas.height = height; }
  const size = Math.round(showW) + 'x' + Math.round(showH);
  if (v.shown !== size) {
    v.shown = size;
    Object.assign(v.canvas.style, { width: Math.round(showW) + 'px', height: Math.round(showH) + 'px' });
    // The name sits on the picture, not in the space beside it.
    v.node.style.setProperty('--pic-x', Math.round((boxW - showW) / 2) + 'px');
    v.node.style.setProperty('--pic-y', Math.round((boxH - showH) / 2) + 'px');
  }
  // willReadFrequently keeps the canvas in ordinary memory, not on the graphics card: several camera canvases
  // redrawn on the card made iCUE's browser drop parts of the page, so the whole panel flashed.
  v.pen = v.pen || v.canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  v.pen.drawImage(picture, x, y, w, h, 0, 0, width, height);
  v.frame = item.frame;
}
// Columns that make the pictures as large as possible in a space of this shape.
function cameraColumns(count, width, height) {
  let best = 1, most = 0;
  for (let columns = 1; columns <= count; columns++) {
    const size = Math.min(width / columns, (height / Math.ceil(count / columns)) * 16 / 9);
    if (size > most) { most = size; best = columns; }
  }
  return best;
}

// door says how the doorbell appears: 'live' (already being woken), 'start' (wake it now) or nothing (wake it when tapped).
// every: seconds between the still pictures of Home Assistant's cameras.
function cameraWall(ids, width, height, onclick, door, every) {
  return h('div.cameras', { style: { gridTemplateColumns: 'repeat(' + cameraColumns(ids.length, width, height) + ', 1fr)' } },
    ids.map((id) => {
      if (id === 'doorbell' && door !== 'live') return doorbellCell(door === 'start');
      const node = cameraView(id, () => onclick(id));
      if (every && id.startsWith('hass:')) [...cameraViews].pop().every = every;
      return node;
    }));
}

// "Last ring 14:05", with the day when it was not today; '' when none has been heard since TileDock started.
function lastRing() {
  const at = S.data.doorbell && S.data.doorbell.at;
  if (!at) return '';
  const when = new Date(at), today = new Date().toDateString() === when.toDateString();
  return 'Last ring ' + (today ? '' : when.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ', ') + when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// The doorbell's place among the cameras. It runs on a battery, so it is live for a minute at a time.
function doorbellCell(startNow) {
  const cell = h('div.doorCell'), ring = h('span.doorRing', null, lastRing());
  let timer = 0, guard = 0;
  const hush = () => { clearInterval(guard); guard = 0; if (talking) { talking = false; act('doorbell', 'talk', { value: false }); } };
  const later = (seconds) => { clearTimeout(timer); timer = setTimeout(rest, seconds * 1000); };
  // Talking from here: longer on screen, and the microphone goes off if this picture leaves the screen.
  const talk = (on) => {
    clearInterval(guard);
    guard = on ? setInterval(() => { if (!cell.isConnected || !cell.checkVisibility({ visibilityProperty: true })) rest(); }, 1000) : 0;
    later(on ? 180 : 60);
  };
  const rest = (text) => {
    clearTimeout(timer);
    if (guard) hush();
    cell.replaceChildren(ring, h('button.camera', { onclick: start }, icon('bell'), h('span.sub', null, text || 'Tap for live view'), h('span.label', null, 'Doorbell')));
  };
  const start = async () => {
    const view = cameraView('doorbell', () => menus.doorbell[2]());
    setText(view.querySelector('.label'), 'Doorbell');
    cell.replaceChildren(ring, view, talkButton(talk));
    later(60);
    if (await act('doorbell', 'open') === undefined) rest('Could not connect. Tap to try again');
  };
  if (startNow) start(); else rest();
  return cell;
}

// Fills the panel with one camera; tap it to go back to where it was opened from. Snapshot saves the picture on the PC;
// Sound plays the camera's own sound through the PC, off until tapped and off again when this closes.
function openCamera(id) {
  const at = sheetLayer(true), mine = cameraList().find((c) => c.id === id), ch = mine && mine.ch;
  // One of the CCTV recorder's is shown from its large picture, and has recordings.
  const shown = ch ? 'cctv:hd:' + ch : id;
  const wall = cameraWall([shown], 1, 1, () => { quiet(); at.node.replaceChildren(); at.close(); });
  const view = [...cameraViews].find((v) => wall.contains(v.node));
  if (view && !id.startsWith('hass:')) view.fast = true; // Home Assistant's are still pictures
  const quiet = () => { if (view && view.sound) { view.sound = false; act('cameras', 'quiet', { id }); } };
  const snap = h('button.pill.quiet', { onclick: async () => {
    snap.disabled = true;
    const r = await act('cameras', 'snapshot', { id: shown });
    snap.disabled = false;
    if (r && r.file) toast('Saved to Pictures, TileDock');
  } }, icon('camera'), h('span', null, 'Snapshot'));
  const sound = view && !ch && !/^(bambu|hass):/.test(id) && h('button.pill.quiet', { onclick: () => {
    if (view.sound) quiet(); else view.sound = true;
    sound.classList.toggle('quiet', !view.sound);
    setIcon(sound.firstChild, view.sound ? 'speaker' : 'speakerOff');
    setText(sound.lastChild, view.sound ? 'Sound on' : 'Sound off');
  } }, icon('speakerOff'), h('span', null, 'Sound off'));
  const past = camKept(id) && h('button.pill.quiet', { onclick: () => stillsSheet('cam', id, 'Earlier: ' + camName(id)) }, icon('clock'), h('span', null, 'Earlier'));
  const tape = ch && h('button.pill.quiet', { onclick: () => { at.node.replaceChildren(); at.close(); openCctv(ch); } }, icon('clock'), h('span', null, 'Recordings'));
  at.node.replaceChildren(wall, h('div.camTools', null, ...[tape, past, snap, sound, (sound || id === 'doorbell') && speakerCameras()].filter(Boolean)));
}

const camName = (id) => (id === 'doorbell' ? 'Doorbell' : id.startsWith('cctv:hd:') ? (cameraList().find((c) => c.ch === Number(id.slice(8))) || { name: 'Camera' }).name : id.startsWith('bambu:') ? bambuCameraName(id) : id.startsWith('hass:') ? hassName(id.slice(5)) : (cameraList().find((c) => c.id === id) || { name: 'Camera' }).name);
// A sensor's tile keeps what this camera saw (hass.js, camKeep).
const camKept = (id) => tilesOfType('hass').some((t) => t.cam === id && t.camKeep);

/* ---------- A pop-up with a live picture: who is there, or how a print came out ---------- */

const camAlertAt = {}; // camera: when its pop-up last showed or closed
// a: { kind, mark, word, line, sub, color, id, seconds, tap, tapLabel, keep }. keep(): called once, when the picture is live.
// Closes seconds after the picture first shows (or after 30 seconds without one), unless kept open. False when it did not show,
// 'held' when pop-ups are on hold and it is on that list instead. through: an alarm, never held, and no other takes its place.
function cameraAlert(a) {
  if ((inWidget && typeof slotIsReal === 'function' && !slotIsReal()) || alertMuted(a.kind)) return false;
  if (!a.through && typeof alertHold === 'function' && alertHold(a.kind, a)) return 'held';
  const old = $('camAlert');
  if (old && old.through && !a.through) return false;
  if (old) old.shut(true);
  const seconds = a.seconds || 20, started = Date.now();
  const picture = cameraView(a.id, () => { close(); openCamera(a.id); }), view = [...cameraViews].pop();
  let live = 0, held = false, gone = false, kept = false;
  const quiet = () => { if (view.sound) { view.sound = false; act('cameras', 'quiet', { id: a.id }); } };
  const pill = (glyph, words, run) => { const b = h('button.pill.quiet', { onclick: () => run(b) }, icon(glyph), h('span', null, words)); return b; };
  const hold = pill('pin', 'Keep open', (b) => { held = !held; b.classList.toggle('quiet', !held); setText(b.lastChild, held ? 'Kept open' : 'Keep open'); live = Date.now(); });
  const sound = !/^(bambu|hass):/.test(a.id) && a.id !== 'doorbell' && pill('speakerOff', 'Sound', (b) => { if (view.sound) quiet(); else view.sound = true; b.classList.toggle('quiet', !view.sound); setIcon(b.firstChild, view.sound ? 'speaker' : 'speakerOff'); });
  const snap = pill('camera', 'Save picture', async (b) => { b.disabled = true; const r = await act('cameras', 'snapshot', { id: a.id }); b.disabled = false; if (r && r.file) toast('Saved to Pictures, TileDock'); });
  const more = a.tap && pill('more', a.tapLabel || 'Open', () => { close(); a.tap(); });
  const box = h('div.spAlert.small.noSwipe.camAlert', { id: 'camAlert', style: { '--team': a.color || 'var(--accent)' } },
    h('div.saCard', null, picture, h('div.camAlertSide', null,
      h('div.saText', null, h('b.saWord', null, a.word), h('span.saLine', null, a.line), a.sub ? h('span.sub', null, a.sub) : null),
      h('div.camAlertButtons', null, ...[hold, sound, snap, more].filter(Boolean)))));
  const close = (now) => { if (gone) return; gone = true; clearInterval(timer); quiet(); camAlertAt[a.id] = Date.now(); box.classList.add('out'); if (now) box.remove(); else setTimeout(() => box.remove(), 350); };
  box.shut = close;
  if (a.through) { box.through = true; box.style.zIndex = 10; }
  const timer = setInterval(() => {
    if (!box.isConnected) return close(true);
    if (!live && picture.classList.contains('live')) live = Date.now();
    if (live && !kept && a.keep) { kept = true; a.keep(); }
    if (!held && !view.sound && !box.saHold && Date.now() - (live || started) > (live ? seconds : 30) * 1000) close();
  }, 500);
  camAlertAt[a.id] = started;
  alertControls(box, close, a.kind, true); // looked at above whether it is held
  $('stage').append(box);
  return true;
}
// Watches a camera nobody is looking at until it has a picture, 25 seconds at most, then runs then(). For pictures to keep.
function cameraReady(id, then) {
  const started = Date.now(), ask = async () => {
    let live = false;
    try {
      const r = await fetch(API + '/frames', { method: 'POST', headers: { 'X-Key': window.CC_KEY || '', 'Content-Type': 'application/json' }, body: JSON.stringify({ want: [{ id, frame: 0, w: 160, every: 1 }] }) }), data = await r.arrayBuffer();
      live = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, new DataView(data).getInt32(0, true))))[0].status === 'live';
    } catch (e) { /* tried again below */ }
    if (live || Date.now() - started > 25000) then(live); else setTimeout(ask, 1500);
  };
  ask();
}

/* ---------- Pictures kept on this PC (companion Stills): 7 days, then they are deleted ---------- */

const keepPicture = (kind, id, name, note, anyway) => api('do', { service: 'cameras', action: 'keep', args: { kind, id, name, note, anyway } }).catch(() => null);

async function stillsSheet(kind, id, title) {
  const at = sheetLayer(true), grid = h('div.stills'), note = h('p.sub', null, 'Kept on this PC only. Pictures are deleted after 7 days.');
  const wipe = h('button.pill.quiet.stillWipe', { hidden: true }, icon('trash'), h('span', null, 'Delete all'));
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, title), wipe), note, grid);
  const list = await act('cameras', 'stills', { kind, id: id || '' });
  if (!grid.isConnected) return;
  const all = (list && list.list) || [];
  if (!list) return setText(note, 'These could not be read just now.');
  if (!all.length) return setText(note, kind === 'print' ? 'Nothing yet. The next print that ends while the panel is open shows here.' : 'Nothing yet. The next time the sensor goes off, its picture shows here.');
  wipe.hidden = false;
  wipe.onclick = hassTwice(wipe, 'Tap again to delete all ' + all.length + '. This cannot be undone.', async () => { if (await act('cameras', 'stillsDelete', { kind, id: id || '' }) !== undefined) { toast('Deleted.'); at.close(); } });
  const when = (x) => { const d = new Date(x.at), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(x.at).setHours(0, 0, 0, 0)) / 86400000); return (days === 0 ? 'Today' : days === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
  // Each picture is asked for as it scrolls into view.
  const look = new IntersectionObserver((seen) => seen.forEach((s) => {
    if (!s.isIntersecting) return;
    look.unobserve(s.target);
    api('do', { service: 'cameras', action: 'still', args: { key: s.target.dataset.key } }).then(({ result }) => { s.target.querySelector('.stillPic').replaceChildren(h('img', { src: result, alt: '' })); }, () => setText(s.target.querySelector('.stillPic'), 'Gone'));
  }), { root: grid });
  grid.replaceChildren(...all.map((x) => {
    const card = h('button.still', { 'data-key': x.key, onclick: () => stillOpen(x, when(x), card) }, h('span.stillPic', null, x.picture ? '' : 'No picture'), h('b', null, x.name), h('span.sub', null, when(x) + (x.note ? ' · ' + x.note : '')));
    if (x.picture) look.observe(card);
    return card;
  }));
}
function stillOpen(x, when, card) {
  const at = sheetLayer(true), img = card.querySelector('img');
  const gone = h('button.pill.quiet.stillWipe', null, icon('trash'), h('span', null, 'Delete'));
  gone.onclick = hassTwice(gone, 'Tap again to delete this.', async () => { if (await act('cameras', 'stillsDelete', { key: x.key }) !== undefined) { card.remove(); at.close(); } });
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, x.name), h('span.sub', null, when + (x.note ? ' · ' + x.note : '')), gone), h('div.stillBig', null, img ? h('img', { src: img.src, alt: '' }) : h('p', null, 'No picture was kept.')));
}

const hassCameras = () => { hassFetch(); return hassAll.entities.filter((e) => hassDomain(e.id) === 'camera').map((e) => ['hass:' + e.id, e.n]); };

TYPES.cameras = {
  fields: [['cams', 'Cameras', 'checks', () => [...cameraList().map((c) => [c.id, c.name]), ...(doorbellReady() ? [['doorbell', 'Doorbell']] : [])]],
    ['hassCams', 'Cameras in Home Assistant (still pictures, no sound)', 'hassMany', () => hassCameras(), () => hassCameras().length > 0],
    ['hassOnly', 'Only the ones from Home Assistant', 'check', null, (t) => (t.hassCams || []).length > 0 && cameraList().length + (doorbellReady() ? 1 : 0) > 0],
    ['hassEvery', 'New picture every', 'select', () => [['', '10 seconds'], ['1', 'Second'], ['60', 'Minute (battery cameras)']], (t) => (t.hassCams || []).length > 0]],
  // Each picture needs about 160 by 100 pixels; smaller than that, a button opens the wall over the panel.
  compact: {
    label: 'Cameras', icon: 'video',
    when: (s, t) => (s.w * s.h * CELL * CELL) / Math.max(1, (t.hassCams || []).length + (t.hassOnly ? 0 : (t.cams && t.cams.length) || cameraList().length + (doorbellReady() ? 1 : 0))) < 16000,
    summary: (d, t) => { const n = (t.hassCams || []).length + (t.hassOnly && (t.hassCams || []).length ? 0 : (t.cams && t.cams.length) || cameraList().length); return !(d || S.data).cameras ? 'Loading' : cameraFault() ? 'Could not be read' : n ? n + (n === 1 ? ' camera' : ' cameras') : 'Add cameras in the editor'; }
  },
  build(t, node, spot) {
    let key = null;
    node.classList.add('camerasTile');
    node.classList.toggle('lowCams', spot.h < 3); // the doorbell's place keeps its name and last ring only
    return () => {
      const ring = node.querySelector('.doorRing');
      if (ring) setText(ring, lastRing());
      const all = [...cameraList().map((c) => c.id), ...(doorbellReady() ? ['doorbell'] : [])];
      const ha = t.hassCams || [], ids = [...(t.hassOnly && ha.length ? [] : t.cams && t.cams.length ? all.filter((id) => t.cams.includes(id)) : all), ...ha];
      const waiting = ids.length ? '' : !S.data.cameras ? 'Loading' : cameraFault() ? 'The cameras could not be read: ' + cameraFault() : '';
      const next = ids.join() + cameraList().map((c) => c.name).join() + ha.map((id) => hassName(id.slice(5))).join() + waiting;
      if (next === key) return;
      key = next;
      node.querySelectorAll(':scope > .cameras, :scope > .camEmpty, :scope > .problem').forEach((n) => n.remove());
      if (waiting) { node.prepend(h('p.problem', null, waiting)); return; }
      // No cameras yet: what the tile is for and a button to add them, like other tiles waiting to be set up.
      node.prepend(ids.length ? cameraWall(ids, spot.w, spot.h, openCamera, undefined, Number(t.hassEvery) || 10)
        : h('div.camEmpty', null, h('span.connMark', null, icon('video')), h('b', null, 'No cameras yet'),
          h('span.sub', null, 'Add them in the editor on your PC, under Connections.'),
          typeof connSetupButton === 'function' ? connSetupButton('cameras', 'Add cameras', 'add') : null));
    };
  }
};

// A small button that shows every camera across the whole panel.
menus.cameras = ['Cameras', 'video', () => {
  const ids = [...cameraList().map((c) => c.id), ...(doorbellReady() ? ['doorbell'] : [])];
  if (!ids.length) return toast('Add your cameras in the editor on your PC first.');
  $('sheet').replaceChildren(h('div.sheetTop', null, press('back', 'Back', closeSheet), h('b', null, 'Cameras')), cameraWall(ids, panel().w, panel().h - 80, openCamera, 'start'));
  $('sheet').classList.add('full');
  $('sheet').hidden = false;
}];

CATALOG.push(['Cameras and doorbell', 'Camera wall', 'video', { type: 'cameras', w: 8, h: 4 }], ['Cameras and doorbell', 'Cameras button', 'video', { type: 'menu', what: 'cameras', w: 2, h: 2 }]);

/* ---------- Doorbell: live view, talking back and the ring pop-up ---------- */

// The doorbell runs on a battery, so its video always closes by itself. Talking keeps it open.
let ringSeen = null, ringTimer = 0, talking = false;

const doorbellReady = () => !!(S.data.doorbell && S.data.doorbell.video);

function closeDoorbell() {
  clearTimeout(ringTimer);
  if (talking) act('doorbell', 'talk', { value: false });
  talking = false;
  document.querySelectorAll('.talk.alert').forEach((b) => { b.classList.remove('alert'); setText(b, 'Talk'); });
  $('door').hidden = true;
  $('door').replaceChildren();
}

function closeDoorbellAfter(seconds) {
  clearTimeout(ringTimer);
  ringTimer = setTimeout(closeDoorbell, seconds * 1000);
}

// after(on): what happens once talking starts or stops; the ring pop-up keeps itself open longer.
function talkButton(after) {
  const button = h('button.pill.talk', { onclick: async () => {
    const on = !talking;
    button.disabled = true;
    const ok = await act('doorbell', 'talk', { value: on });
    button.disabled = false;
    if (ok === undefined || !button.isConnected) return;
    talking = on;
    button.classList.toggle('alert', on);
    button.textContent = on ? 'Stop talking' : 'Talk';
    if (after) after(on); else closeDoorbellAfter(on ? 180 : 60);
  } }, 'Talk');
  return button;
}

// Shows the doorbell over the panel; title is null for a live view nobody rang for.
function showDoor(title, at, seconds) {
  const o = S.config.doorbell || {}, live = doorbellReady();
  const all = cameraList().map((c) => c.id), ids = [...(live ? ['doorbell'] : []), ...(o.cams || []).filter((id) => all.includes(id))];
  const w = panel().w, height = panel().h;
  closeDoorbell();
  $('door').replaceChildren(
    h('div.doorText', null, icon('bell'), h('b', null, title || 'Doorbell'), at && h('span', null, new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
      h('div.doorButtons', null, live && talkButton(), h('button.pill.quiet', { onclick: closeDoorbell }, 'Close'))),
    ...(ids.length ? [cameraWall(ids, w > height ? w * 0.65 : w, w > height ? height : height * 0.6, () => {}, 'live')] : []));
  $('door').hidden = false;
  $('door').classList.toggle('upright', height > w);
  closeDoorbellAfter(seconds);
  if (live) act('doorbell', 'open');
}

menus.doorbell = ['Doorbell', 'bell', () => {
  if (!doorbellReady()) return toast('Set up the doorbell\'s video in the editor first, under Connections.');
  showDoor(null, null, 90);
}];
CATALOG.push(['Cameras and doorbell', 'Doorbell button', 'bell', { type: 'menu', what: 'doorbell', w: 2, h: 2 }]);

function checkDoorbell() {
  const bell = S.data.doorbell;
  if (!bell || bell.error) return;
  const fresh = bell.at && Date.now() - bell.at < 20000;
  if (bell.at !== ringSeen && fresh) showDoorbell(bell.at, bell.from);
  ringSeen = bell.at;
}

function showDoorbell(at, from) {
  const o = S.config.doorbell || {};
  showDoor('Someone is at the door', at, o.seconds || 45);
  if (!inWidget || slotIsReal()) alertSound('door', String(at));
  if (inWidget && slotIsReal() && from !== 'test' && (o.steps || []).length) runSteps(o.steps, { rule: 'doorbell', cooldown: 15 });
}
/* ---------- Setup, in the editor on the PC ---------- */

// Camera and doorbell setup lives on its page under Connections, like every other service; this opens it there.
function openCameras() { openConnections('cameras'); }

// The setup itself: the doorbell, then the cameras. Filled into the Connections page (or a drawer of its own when
// that page is a pop-up on the panel). body.append leaves out null and false.
function camerasSetup(body) {
  {
    const o = S.config.doorbell = S.config.doorbell || {};
    const refresh = () => setTimeout(() => { if (drawer) drawer(); }, 1600);
    const box = h('textarea', { placeholder: 'rtsp://...', 'aria-label': 'Camera addresses', spellcheck: false, autocomplete: 'off' });
    const add = async (lines) => {
      for (const url of lines) if (await act('cameras', 'add', { url }) === undefined) return false;
      refresh();
      return true;
    };
    const tapoPassword = h('input', { type: 'password', placeholder: 'Tapo account password', 'aria-label': 'Tapo account password', autocomplete: 'off' });
    const tapo = ['IP address, like 192.168.1.50', 'Camera account username', 'Camera account password'].map((hint, i) =>
      h('input', { type: i === 2 ? 'password' : 'text', placeholder: hint, 'aria-label': hint, autocomplete: 'off', spellcheck: false }));

    body.append(
      section('Doorbell', 'A Tapo doorbell: a pop-up when it rings, with its video and talk'),
      h('div.card', null, h('b', null, 'Doorbell video and talk' + (doorbellReady() ? ': ready' : '')),
        h('p', null, 'In the Tapo app, turn on Me, then Third-Party Compatibility. Then type the password you sign in to the Tapo app with. Battery doorbells need no Camera Account. Only a scrambled form is kept, encrypted on this PC.'), tapoPassword,
        h('button', { onclick: async (e) => {
          const button = e.currentTarget;
          button.disabled = true;
          button.textContent = 'Checking with the doorbell...';
          const ok = await act('doorbell', 'signIn', { password: tapoPassword.value });
          button.disabled = false;
          button.textContent = 'Connect';
          if (ok === undefined) return;
          tapoPassword.value = '';
          toast('The doorbell is connected.');
          refresh();
        } }, 'Connect'),
        doorbellReady() ? h('button', { onclick: () => menus.doorbell[2]() }, 'View the doorbell now') : null),
      h('div.card', null, h('b', null, 'Tapo doorbell'),
        h('p', null, S.data.doorbell && S.data.doorbell.problem ? 'Not listening: ' + S.data.doorbell.problem
          : S.data.doorbell && S.data.doorbell.at ? 'Last ring: ' + new Date(S.data.doorbell.at).toLocaleString() : 'Listening. No ring heard yet.'),
        h('p', null, 'If Windows asks about network access for TileDock, allow it on private networks or rings cannot arrive.'),
        S.data.doorbell && S.data.doorbell.found ? h('p', null, 'Found: ' + (S.data.doorbell.found.model || 'doorbell') + ' at ' + S.data.doorbell.found.ip + ', open connections ' + S.data.doorbell.found.ports) : null,
        h('button', { onclick: () => act('doorbell', 'ring') }, 'Test the pop-up')),
      ...(cameraList().length ? [h('div.field.wide', null, h('span', null, 'Show these cameras when the doorbell rings'), h('div.chips', null, cameraList().map((c) => {
        const on = (o.cams || []).includes(c.id);
        return h('button' + (on ? '.on' : ''), { onclick: () => { o.cams = on ? o.cams.filter((id) => id !== c.id) : [...(o.cams || []), c.id]; commit(); drawer(); } }, c.name);
      })))] : []),
      field(o, ['seconds', 'Seconds on screen (45 if empty)', 'number'], commit),
      // Its sound, the same setting as under Sounds.
      h('div.field.wide', null, soundRow(S.config.sounds = S.config.sounds || {}, 'Sound when it rings (plays on the PC)', 'door', '', '', 'doorbell')),
      soundSettings().off ? h('p.hint', null, 'All alert sounds are switched off under Alert sounds.') : null,
      field(o, ['steps', 'Also do this when it rings', 'steps'], commit),
      ...(typeof cctvSetup === 'function' ? cctvSetup(refresh) : []),
      section('Cameras', 'RTSP cameras need VLC on this PC'),
      h('div.card', null, h('b', null, 'Your cameras'),
        ...(cameraList().length ? cameraList().map((c) => h('div.step', null,
          h('input', { type: 'text', value: c.name, 'aria-label': 'Camera name', onchange: (e) => act('cameras', 'rename', { id: c.id, name: e.target.value }) }),
          press('trash', 'Remove ' + c.name, async () => { await act('cameras', 'remove', { id: c.id }); refresh(); }))) : [h('p', null, 'None yet.')]),
        S.data.cameras && S.data.cameras.problem ? h('p', null, S.data.cameras.problem) : null,
        h('p', null, 'Paste camera addresses here, one per line. They are stored encrypted on this PC and are not shown again.'), box,
        h('button', { onclick: async () => { const lines = box.value.split(/\s+/).filter(Boolean); if (lines.length && await add(lines)) box.value = ''; } }, 'Add cameras')),
      h('div.card', null, h('b', null, 'Add a mains-powered Tapo camera'),
        h('p', null, 'Not for the doorbell. In the Tapo app, open the camera\'s settings, then Advanced settings, then Camera account, and create one.'), ...tapo,
        h('button', { onclick: async () => {
          const [ip, user, password] = tapo.map((i) => i.value.trim());
          if (!ip || !user || !password) return toast('Fill in all three boxes.');
          if (await add(['rtsp://' + encodeURIComponent(user) + ':' + encodeURIComponent(password) + '@' + ip + ':554/stream2'])) tapo.forEach((i) => { i.value = ''; });
        } }, 'Add Tapo camera')));
  }
}

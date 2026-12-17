// Cameras and the doorbell.

/* ---------- Live pictures: one request fetches the newest frame of every camera on screen ---------- */

const cameraViews = new Set();
let camerasRunning = false;

const cameraList = () => (S.data.cameras && S.data.cameras.list) || [];

function cameraView(id, onclick) {
  const canvas = h('canvas'), name = h('span.label'), note = h('span.sub', null, 'Connecting...');
  const node = h('button.camera', { onclick }, canvas, name, note);
  const view = { id, canvas, node, note, frame: 0, born: Date.now() };
  view.rename = () => setText(name, id.startsWith('bambu:') ? bambuCameraName(id) : (cameraList().find((c) => c.id === id) || { name: '' }).name);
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
    const visible = [...cameraViews].filter((v) => v.node.checkVisibility({ visibilityProperty: true }));
    if (!visible.length || !S.online || !slotIsReal()) { await new Promise((r) => setTimeout(r, 500)); continue; }
    // Several views may show one camera; ask for what the furthest behind has.
    // ...and at the size it is actually shown (real screen pixels), so no time goes on shrinking big pictures.
    const shownWidth = (v) => Math.round(v.node.getBoundingClientRect().width * (window.devicePixelRatio || 1));
    const want = [...new Set(visible.map((v) => v.id))].map((id) => {
      const views = visible.filter((v) => v.id === id);
      return { id, frame: Math.min(...views.map((v) => v.frame)), w: Math.max(...views.map(shownWidth)) };
    });
    try { await drawFrames(want, visible); }
    catch (e) { await new Promise((r) => setTimeout(r, 1500)); }
    // iCUE's browser sometimes shows a half-drawn page (the whole panel flashes) when large parts of it change
    // more than about twice a second. Measured on the Edge: a wall updated together once a second, or one camera
    // twice a second, never flashed; anything faster did.
    const gap = want.length > 1 ? 1000 : 500;
    await new Promise((r) => setTimeout(r, Math.max(20, gap - (Date.now() - started))));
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
      if (picture) drawPicture(v, picture, item);
      v.node.classList.toggle('live', live && v.frame > 0);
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
function cameraWall(ids, width, height, onclick, door) {
  return h('div.cameras', { style: { gridTemplateColumns: 'repeat(' + cameraColumns(ids.length, width, height) + ', 1fr)' } },
    ids.map((id) => (id === 'doorbell' && door !== 'live' ? doorbellCell(door === 'start') : cameraView(id, () => onclick(id)))));
}

// The doorbell's place among the cameras. It runs on a battery, so it is live for a minute at a time.
function doorbellCell(startNow) {
  const cell = h('div.doorCell');
  let timer = 0;
  const rest = (text) => {
    clearTimeout(timer);
    cell.replaceChildren(h('button.camera', { onclick: start }, icon('bell'), h('span.sub', null, text || 'Tap for live view'), h('span.label', null, 'Doorbell')));
  };
  const start = async () => {
    const view = cameraView('doorbell', () => menus.doorbell[2]());
    setText(view.querySelector('.label'), 'Doorbell');
    cell.replaceChildren(view);
    clearTimeout(timer);
    timer = setTimeout(rest, 60000);
    if (await act('doorbell', 'open') === undefined) rest('Could not connect. Tap to try again');
  };
  if (startNow) start(); else rest();
  return cell;
}

// Fills the panel with one camera; tap it to go back to where it was opened from.
function openCamera(id) {
  const at = sheetLayer(true);
  at.node.replaceChildren(cameraWall([id], 1, 1, () => { at.node.replaceChildren(); at.close(); }));
}

TYPES.cameras = {
  fields: [['cams', 'Cameras', 'checks', () => [...cameraList().map((c) => [c.id, c.name]), ...(doorbellReady() ? [['doorbell', 'Doorbell']] : [])]]],
  // Each picture needs about 160 by 100 pixels; smaller than that, a button opens the wall over the panel.
  compact: {
    label: 'Cameras', icon: 'video',
    when: (s, t) => (s.w * s.h * CELL * CELL) / Math.max(1, (t.cams && t.cams.length) || cameraList().length + (doorbellReady() ? 1 : 0)) < 16000,
    summary: (d, t) => { const n = (t.cams && t.cams.length) || cameraList().length; return n ? n + (n === 1 ? ' camera' : ' cameras') : 'Add cameras in the editor'; }
  },
  build(t, node, spot) {
    let key = null;
    node.classList.add('camerasTile');
    return () => {
      const all = [...cameraList().map((c) => c.id), ...(doorbellReady() ? ['doorbell'] : [])];
      const ids = t.cams && t.cams.length ? all.filter((id) => t.cams.includes(id)) : all;
      const next = ids.join() + cameraList().map((c) => c.name).join();
      if (next === key) return;
      key = next;
      node.querySelectorAll(':scope > .cameras, :scope > .camEmpty').forEach((n) => n.remove());
      // No cameras yet: what the tile is for and a button to add them, like other tiles waiting to be set up.
      node.prepend(ids.length ? cameraWall(ids, spot.w, spot.h, openCamera)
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
  $('door').hidden = true;
  $('door').replaceChildren();
}

function closeDoorbellAfter(seconds) {
  clearTimeout(ringTimer);
  ringTimer = setTimeout(closeDoorbell, seconds * 1000);
}

function talkButton() {
  const button = h('button.pill.talk', { onclick: async () => {
    const on = !talking;
    button.disabled = true;
    const ok = await act('doorbell', 'talk', { value: on });
    button.disabled = false;
    if (ok === undefined || !button.isConnected) return;
    talking = on;
    button.classList.toggle('alert', on);
    button.textContent = on ? 'Stop talking' : 'Talk';
    closeDoorbellAfter(on ? 180 : 60);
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
  if (inWidget && slotIsReal() && from !== 'test' && (o.steps || []).length) act('actions', 'run', { rule: 'doorbell', cooldown: 15, steps: o.steps });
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
        h('p', null, 'If Windows asks about network access for Xeneon Control Center, allow it on private networks or rings cannot arrive.'),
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

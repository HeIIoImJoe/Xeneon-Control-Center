// Arranging tiles and changing how everything looks. Works on the touchscreen and in the browser editor.

let drawer = null; // redraws whatever the drawer is showing
let undo = [];

function startEditing() {
  S.editing = !inWidget;
  if (!inWidget) return;
  // Hold a finger on any tile that is not a slider to start editing.
  let timer = 0, from = null;
  $('stage').addEventListener('pointerdown', (e) => {
    if (S.editing || !$('sheet').hidden || e.target.closest('.fader, input')) return;
    from = e;
    timer = setTimeout(() => { S.editing = true; layout(); }, 900);
  });
  $('stage').addEventListener('pointermove', (e) => { if (from && Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > 12) clearTimeout(timer); });
  for (const end of ['pointerup', 'pointercancel']) $('stage').addEventListener(end, () => clearTimeout(timer));
}

function stopEditing() {
  S.editing = false;
  S.selected = null;
  closeDrawer();
  $('bar').hidden = true;
  layout();
}

// Call after changing S.config: saves, keeps the previous version for Undo, and redraws.
function commit() {
  if (S.saved) undo = [...undo, S.saved].slice(-20);
  S.saved = JSON.stringify(S.config);
  save();
  applyTheme();
  layout();
}

function undoLast() {
  if (!undo.length) return;
  S.saved = undo.pop();
  S.config = JSON.parse(S.saved);
  if (!panel()) S.panel = Object.keys(S.config.panels)[0];
  if (S.folder && !panel().tiles.some((t) => t.id === S.folder)) S.folder = null;
  save();
  applyTheme();
  layout();
  if (drawer) drawer();
}

// Another screen saved a change while this one was editing.
function configReplaced() {
  S.saved = null;
  if (drawer) drawer();
}

/* ---------- Moving and resizing ---------- */

const siblings = () => panel().tiles.filter(onScreen);

// Taking a tile out of a folder puts it on the folder's page.
function leaveFolder(t) {
  const folder = panel().tiles.find((x) => x.id === t.parent);
  t.parent = null;
  delete t.x;
  if (folder && folder.page) t.page = folder.page; else delete t.page;
}

function settle(first) {
  const tiles = [first, ...siblings().filter((t) => t !== first)].filter(Boolean);
  const spots = place(tiles, gridSize(), S.folder ? [BACK] : []);
  for (const t of tiles) if (spots[t.id]) Object.assign(t, spots[t.id]);
}

function editTile(node, t, spot) {
  node.classList.toggle('selected', S.selected === t.id);
  const grip = h('div.grip', { 'aria-label': 'Resize' });
  const cover = h('div.cover', null, grip);
  node.append(cover);

  cover.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    cover.setPointerCapture(e.pointerId);
    const resizing = e.target === grip, { cols, rows } = gridSize();
    const box = $('grid').getBoundingClientRect(), zoom = box.width / $('grid').offsetWidth;
    const cw = box.width / cols, ch = box.height / rows;
    let dx = 0, dy = 0, moved = false;
    S.dragging = true;
    const move = (m) => {
      dx = m.clientX - e.clientX; dy = m.clientY - e.clientY;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      moved = true;
      node.classList.add('moving');
      if (resizing) {
        node.style.width = Math.max(60, (spot.w * cw + dx) / zoom) + 'px';
        node.style.height = Math.max(60, (spot.h * ch + dy) / zoom) + 'px';
      } else node.style.transform = 'translate(' + dx / zoom + 'px,' + dy / zoom + 'px)';
    };
    const up = (m) => {
      cover.removeEventListener('pointermove', move);
      S.dragging = false;
      if (!moved) {
        S.selected = t.id;
        layout();
        openTile(t);
        return;
      }
      if (resizing) {
        t.w = clamp(Math.round(spot.w + dx / cw), 2, cols - spot.x);
        t.h = clamp(Math.round(spot.h + dy / ch), 2, rows - spot.y);
        Object.assign(t, { x: spot.x, y: spot.y });
      } else {
        const under = document.elementsFromPoint(m.clientX, m.clientY).map((n) => n.closest('.tile')).find((n) => n && n !== node);
        const target = under && panel().tiles.find((x) => x.id === under.dataset.id);
        if (under && under.id === 'folderBack') leaveFolder(t);
        else if (target && target.type === 'folder' && t.type !== 'folder') { t.parent = target.id; delete t.x; }
        else { t.x = clamp(Math.round(spot.x + dx / cw), 0, cols - spot.w); t.y = clamp(Math.round(spot.y + dy / ch), 0, rows - spot.h); t.w = spot.w; t.h = spot.h; }
      }
      if ((t.parent || null) === S.folder) settle(t);
      commit();
    };
    cover.addEventListener('pointermove', move);
    cover.addEventListener('pointerup', up, { once: true });
    cover.addEventListener('pointercancel', () => { cover.removeEventListener('pointermove', move); S.dragging = false; layout(); }, { once: true });
  });
}

/* ---------- Toolbar ---------- */

function drawBar() {
  if (!S.saved) S.saved = JSON.stringify(S.config);
  const tool = (name, label, onclick, disabled) => h('button.tool', { onclick, disabled: !!disabled }, icon(name), h('span', null, label));
  $('bar').hidden = false;
  $('bar').replaceChildren(
    tool('add', 'Add', openAdd), tool('apps', 'Pages', openPages), tool('palette', 'Look', openLook), tool('rule', 'Rules', openRules), tool('bell', 'Sounds', openSounds), tool('gauge', 'Sensors', () => sensorsSheet()), tool('download', 'Backups', openBackups), tool('restart', 'Updates', () => updateSheet()),
    ...(inWidget ? [] : [tool('plug', 'Connections', openConnections), tool('video', 'Cameras', openCameras), tool('screen', 'Panels', openPanels)]),
    tool('undo', 'Undo', undoLast, !undo.length),
    ...(inWidget ? [tool('check', 'Done', stopEditing)] : []),
    ...(S.hidden > 0 ? [h('span.note', null, S.hidden + (S.hidden === 1 ? ' tile does' : ' tiles do') + ' not fit')] : []));
}

function openDrawer(title, fill) {
  drawer = () => {
    const body = h('div.form');
    fill(body);
    const top = $('drawer').scrollTop;
    $('drawer').replaceChildren(h('div.drawerTop', null, h('b', null, title), press('close', 'Close', closeDrawer)), body);
    $('drawer').scrollTop = top;
  };
  $('drawer').hidden = false;
  $('drawer').scrollTop = 0;
  drawer();
}

function closeDrawer() {
  drawer = null;
  $('drawer').hidden = true;
  if (S.selected) { S.selected = null; layout(); }
}

/* ---------- Form fields: [key, label, kind, options, when] ---------- */

function field(target, [key, label, kind, options, when], done, live) {
  if (when && !when(target)) return null;
  const set = (value) => { if (value === '' || value === null) delete target[key]; else target[key] = value; };
  const apply = (value) => { set(value); done(); };
  const wrap = (...kids) => h('label.field.' + kind, null, h('span', null, label), ...kids);
  const value = target[key];

  switch (kind) {
    case 'text': return wrap(h('input', { type: 'text', value: value || '', onchange: (e) => apply(e.target.value) }));
    case 'textarea': return h('label.field.wide', null, h('span', null, label), h('textarea', { rows: 6, value: value || '', onchange: (e) => apply(e.target.value) }));
    case 'number': return wrap(h('input', { type: 'number', value: value === undefined ? '' : value, onchange: (e) => apply(Number(e.target.value)) }));
    case 'check': return wrap(h('input', { type: 'checkbox', checked: !!value, onchange: (e) => { apply(e.target.checked); drawer(); } }));
    case 'select': return wrap(h('select', { onchange: (e) => { apply(e.target.value); drawer(); } },
      options().map(([id, name]) => h('option', { value: id, selected: id === value }, name))));
    case 'range': return wrap(h('input', { type: 'range', min: options[0], max: options[1], value, oninput: (e) => { set(Number(e.target.value)); if (live) live(); }, onchange: (e) => apply(Number(e.target.value)) }));
    case 'color': return wrap(h('span.pair', null,
      h('input', { type: 'color', value: value || options || (key === 'bg' ? theme().tile : theme().accent), oninput: (e) => { set(e.target.value); if (live) live(); }, onchange: (e) => apply(e.target.value) }),
      value && !options && h('button', { onclick: (e) => { e.preventDefault(); apply(null); drawer(); } }, 'Use theme')));
    case 'icon': return iconField(label, value, apply);
    case 'image': return wrap(imageButton(2536, (data) => { apply(data); drawer(); }), value && h('button', { onclick: (e) => { e.preventDefault(); apply(null); drawer(); } }, 'Remove'));
    case 'checks': return h('div.field.wide', null, h('span', null, label), h('div.chips', null, options().map(([id, name]) => {
      const list = value && value.length ? value : options().map((o) => o[0]);
      return h('button' + (list.includes(id) ? '.on' : ''), { onclick: () => { apply(options().map((o) => o[0]).filter((o) => (o === id ? !list.includes(id) : list.includes(o)))); drawer(); } }, name);
    })));
    case 'video': return videoField(target, label, done);
    case 'metrics': return metricsField(target, label, done);
    case 'steps': return stepsField(target, key, label, done);
  }
}

function iconField(label, value, apply) {
  const list = h('div.icons', { hidden: true });
  const show = () => {
    list.hidden = !list.hidden;
    if (list.childElementCount) return;
    const choose = (name) => { apply(name); drawer(); };
    list.append(h('button', { onclick: () => choose(null) }, 'Auto'), imageButton(160, choose, 'Image'),
      ...Object.keys(ICONS).map((name) => h('button' + (name === value ? '.on' : ''), { title: name, 'aria-label': name, onclick: () => choose(name) }, icon(name))));
  };
  return h('div.field' , null, h('span', null, label), h('button', { onclick: show }, value ? icon(value) : 'Choose'), list);
}

function imageButton(size, done, text) {
  const input = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    if (!input.files[0]) return;
    try {
      const image = await createImageBitmap(input.files[0]);
      const scale = Math.min(1, size / Math.max(image.width, image.height));
      const canvas = h('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      done(size > 500 ? canvas.toDataURL('image/jpeg', 0.82) : canvas.toDataURL('image/png'));
    } catch (e) { toast('That image could not be opened.'); }
  } });
  return h('span', null, h('button', { onclick: (e) => { e.preventDefault(); input.click(); } }, text || 'Choose image'), input);
}

// Five videos and five pictures kept by the companion; tap one to show it behind the tiles.
function backgroundLibrary(t) {
  const box = h('div.field.wide.bgLibrary', null, h('span', null, 'Backgrounds'), h('p.sub', null, 'Loading...'));
  const base = API.replace(/\/api$/, '') + '/media/background';
  const send = async (query, body) => {
    const r = await fetch(base + '?' + query, { method: 'POST', headers: { 'X-Key': window.CC_KEY || '' }, body });
    if (!r.ok) { const e = await r.json().catch(() => ({})); const x = new Error(e.error || 'That could not be saved.'); x.status = r.status; throw x; }
  };
  const active = (slot) => (slot[0] === 'v' ? !!t.video && (t.videoSlot || 'v1') === slot : t.picSlot === slot);
  const refresh = async () => {
    let items = [];
    try { items = await backgroundList(); } catch (e) { box.lastChild.textContent = e.message; return; }
    const of = (slot) => items.find((x) => x.slot === slot);
    const thumbs = [];
    const card = (slot) => {
      const item = of(slot), video = slot[0] === 'v';
      const pick = h('input', { type: 'file', hidden: true, accept: video ? 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v' : 'image/*', onchange: async () => {
        const file = pick.files[0];
        if (!file) return;
        pick.value = '';
        const name = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
        try {
          if (video) {
            toast('Sending ' + file.name + '...');
            // The companion converts it to WebM when ffmpeg is set up; otherwise this browser re-records it (in real time).
            try { await send('slot=' + slot + '&ext=' + (file.name.split('.').pop() || 'mp4') + '&needWebm=1&name=' + encodeURIComponent(name), file); }
            catch (e) { if (e.status !== 415) throw e; toast('Converting ' + file.name + ' here. This takes as long as the video.'); await send('slot=' + slot + '&ext=webm&name=' + encodeURIComponent(name), await toWebm(file)); }
          } else {
            const image = await createImageBitmap(file);
            const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
            const canvas = h('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
            canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
            const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', 0.88));
            await send('slot=' + slot + '&ext=jpg&name=' + encodeURIComponent(name), blob);
          }
          const fresh = (await backgroundList()).find((x) => x.slot === slot);
          useBackground(fresh);
          toast((video ? 'Video' : 'Picture') + ' saved and shown.');
          drawer();
        } catch (e) { toast(e.message || 'That could not be saved.'); }
      } });
      const face = h('button.bgFace' + (item && active(slot) ? '.on' : ''), { onclick: (e) => { e.preventDefault(); if (item) { useBackground(item); drawer(); } else pick.click(); } },
        item ? (video ? icon('video') : null) : icon('add'), h('span', null, item ? item.name || (video ? 'Video ' : 'Picture ') + slot[1] : video ? 'Add video' : 'Add picture'));
      if (item && !video) thumbs.push([face, slot, item.at]);
      return h('div.bgSlot', null, face, pick, item && h('div.bgTools', null,
        h('button', { onclick: (e) => { e.preventDefault(); pick.click(); } }, 'Change'),
        h('button', { onclick: async (e) => { e.preventDefault(); await send('slot=' + slot + '&remove=1').catch(() => {}); if (active(slot)) useBackground(null); drawer(); } }, 'Remove')));
    };
    box.replaceChildren(h('span', null, 'Backgrounds'),
      h('p.sub', null, 'Keep up to five videos and five pictures, and tap one to show it. You can also switch between them on the Edge with a Backgrounds button.'),
      h('b.bgHead', null, 'Videos'), h('div.bgRow', null, ['v1', 'v2', 'v3', 'v4', 'v5'].map(card)),
      h('b.bgHead', null, 'Pictures'), h('div.bgRow', null, ['p1', 'p2', 'p3', 'p4', 'p5'].map(card)),
      h('button.bgNone' + (!t.video && !t.picSlot && !t.image ? '.on' : ''), { onclick: (e) => { e.preventDefault(); useBackground(null); drawer(); } }, 'No picture or video'));
    // Small previews of the pictures, fetched with the key.
    for (const [face, slot, at] of thumbs)
      fetch(base + '?slot=' + slot + '&v=' + at, { headers: { 'X-Key': window.CC_KEY || '' } }).then((r) => r.blob()).then((b) => { face.style.backgroundImage = 'url("' + URL.createObjectURL(b) + '")'; face.classList.add('pic'); }).catch(() => {});
  };
  refresh();
  return box;
}

// A video behind the tiles: sent to the companion, which keeps the file and streams it to each screen.
function videoField(t, label, done) {
  const send = async (query, body) => {
    const r = await fetch(API.replace(/\/api$/, '') + '/media/background?' + query, { method: 'POST', headers: { 'X-Key': window.CC_KEY || '' }, body });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The video could not be saved.');
  };
  const input = h('input', { type: 'file', accept: 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v', hidden: true, onchange: async () => {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    try {
      // The screen's browser has no MP4 (H.264) decoder, so anything but WebM is re-recorded as WebM here first.
      const webm = /\.webm$/i.test(file.name) ? file : await toWebm(file);
      toast('Sending ' + file.name + ' (' + Math.max(1, Math.round(webm.size / 1048576)) + ' MB)...');
      await send('ext=webm', webm);
      t.video = file.name;
      t.videoAt = Date.now();
      done();
      drawer();
      toast('Background video set. It loops, muted, behind the tiles.');
    } catch (e) { toast(e.message); }
  } });
  return h('label.field.image', null, h('span', null, label), h('span', null,
    h('button', { onclick: (e) => { e.preventDefault(); input.click(); } }, t.video ? 'Change video' : 'Choose video'), input,
    t.video ? h('button', { onclick: async (e) => { e.preventDefault(); try { await send('remove=1'); } catch (x) { /* already gone */ } delete t.video; delete t.videoAt; done(); drawer(); } }, 'Remove') : null,
    t.video ? h('small.sub', null, ' ' + t.video) : null));
}

// Plays the video once and records it as VP9 WebM, which the screen can play.
// It runs in real time, so a 30 second clip takes about 30 seconds. Big videos are scaled to the screen's width.
async function toWebm(file) {
  const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!type) throw new Error('This browser cannot convert videos. Save it as a WebM and choose that instead.');
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.src = url;
  try {
    await new Promise((ok, fail) => { video.onloadedmetadata = ok; video.onerror = () => fail(new Error('That video could not be opened here either.')); });
    // The video's own stream keeps every frame even when this tab is in the background.
    // Only videos wider than the screen go through a canvas, to be scaled down.
    let stream, draw = () => {};
    const scale = Math.min(1, 2560 / video.videoWidth);
    const pixels = video.videoWidth * video.videoHeight * scale * scale;
    if (scale === 1 && video.captureStream) stream = new MediaStream(video.captureStream().getVideoTracks());
    else {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(video.videoWidth * scale / 2) * 2;
      canvas.height = Math.round(video.videoHeight * scale / 2) * 2;
      const ctx = canvas.getContext('2d');
      stream = canvas.captureStream(30);
      draw = () => {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (!video.ended) requestAnimationFrame(draw);
      };
    }
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: Math.min(16e6, Math.max(4e6, pixels * 6)) });
    const parts = [];
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise((ok) => { recorder.onstop = ok; });
    // On the page (almost invisibly) so Chrome decodes it at full speed.
    video.style.cssText = 'position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0.01;pointer-events:none';
    document.body.append(video);
    let shown = -1;
    video.ontimeupdate = () => {
      const pct = Math.floor(video.currentTime / video.duration * 10) * 10;
      if (pct !== shown) { shown = pct; toast('Converting ' + file.name + ' for the screen... ' + pct + '%. Keep this page open.'); }
    };
    await video.play();
    draw();
    recorder.start(1000);
    await new Promise((ok) => { video.onended = ok; });
    await new Promise((r) => setTimeout(r, 120));
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((tr) => tr.stop());
    return new Blob(parts, { type: 'video/webm' });
  } finally {
    video.pause();
    video.remove();
    video.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

function metricsField(target, label, done) {
  const ids = target.ids || [];
  // Stand-ins for iCUE readings show only where they are already chosen.
  const all = [{ id: 'disk:*', name: 'All drives' }, { id: 'bat:*', name: 'All batteries' }, ...Object.values(metrics()).filter((m) => !m.alias || ids.includes(m.id))];
  for (const id of ids) if (!all.some((m) => m.id === id)) all.unshift({ id, name: id.replace('icue:', '') + ' (not available now)' });
  const rename = ids.filter((id) => !id.endsWith('*')).map((id) => {
    const m = all.find((x) => x.id === id);
    return h('input', { type: 'text', placeholder: m.name, 'aria-label': 'Name for ' + m.name, value: (target.names || {})[id] || '', onchange: (e) => { target.names = { ...target.names, [id]: e.target.value }; done(); } });
  });
  return h('div.field.wide', null, h('span', null, label),
    h('div.chips', null, all.map((m) => h('button' + (ids.includes(m.id) ? '.on' : ''), { onclick: () => { target.ids = ids.includes(m.id) ? ids.filter((i) => i !== m.id) : [...ids, m.id]; done(); drawer(); } }, m.name))),
    rename.length ? h('div.renames', null, h('span', null, 'Your own names'), rename) : null);
}

/* ---------- Custom actions ---------- */

const STEP_KINDS = [['open', 'Open an app, file or website'], ['keys', 'Press keys'], ['control', 'Use a built-in control'], ['powershell', 'Run PowerShell'], ['http', 'Send a web request'], ['wait', 'Wait']];
const CONTROLS = [
  ['Mute microphone', 'audio.mute', { flow: 'in', value: true }], ['Unmute microphone', 'audio.mute', { flow: 'in', value: false }],
  ['Mute speakers', 'audio.mute', { flow: 'out', value: true }], ['Unmute speakers', 'audio.mute', { flow: 'out', value: false }],
  ['Mute Discord microphone', 'discord.mute', { value: true }], ['Unmute Discord microphone', 'discord.mute', { value: false }],
  ['Deafen Discord', 'discord.deafen', { value: true }], ['Undeafen Discord', 'discord.deafen', { value: false }], ['Leave Discord voice', 'discord.leave', {}],
  ['Play or pause music', 'ytm.toggle', {}], ['Next song', 'ytm.next', {}], ['Play or pause anything', 'media.toggle', {}],
  ['Sonar game volume 50%', 'sonar.volume', { channel: 'game', value: 50 }], ['Sonar media volume 20%', 'sonar.volume', { channel: 'media', value: 20 }],
  ['Brightness 100%', 'display.brightness', { value: 100 }], ['Brightness 30%', 'display.brightness', { value: 30 }],
  ['Night light on', 'display.nightLight', { value: true }], ['Night light off', 'display.nightLight', { value: false }],
  ['Keep awake on', 'power.awake', { value: true }], ['Keep awake off', 'power.awake', { value: false }], ['Turn screens off', 'power.screenOff', {}], ['Lock', 'power.lock', {}],
  ...CONTROLS_EXTRA
];

function stepsField(target, key, label, done) {
  const steps = target[key] || [];
  const changed = () => { target[key] = steps; done(); };
  const text = (step, name, hint, tag) => h(tag || 'input', { value: step[name] || '', placeholder: hint, 'aria-label': hint, spellcheck: false, onchange: (e) => { step[name] = e.target.value; changed(); } });
  const controls = (step) => {
    switch (step.kind) {
      case 'open': return [text(step, 'text', 'C:\\Games\\game.exe or https://...'), text(step, 'args', 'Arguments (optional)')];
      case 'keys': return [text(step, 'text', 'ctrl+shift+m, win+alt+b, f13')];
      case 'powershell': return [text(step, 'text', 'PowerShell script', 'textarea')];
      case 'wait': return [h('input', { type: 'number', min: 0, max: 60, step: 0.5, value: step.seconds || 1, 'aria-label': 'Seconds', onchange: (e) => { step.seconds = Number(e.target.value); changed(); } })];
      case 'http': return [
        h('select', { 'aria-label': 'Method', onchange: (e) => { step.method = e.target.value; changed(); } }, ['POST', 'GET', 'PUT', 'DELETE'].map((m) => h('option', { value: m, selected: m === step.method }, m))),
        text(step, 'text', 'http://localhost:8123/api/...'), text(step, 'body', 'JSON to send (optional)', 'textarea')];
      case 'control': {
        const now = CONTROLS.findIndex((c) => c[1] === step.text && JSON.stringify(c[2]) === step.body);
        return [h('select', { 'aria-label': 'Control', onchange: (e) => { const c = CONTROLS[e.target.value]; step.text = c[1]; step.body = JSON.stringify(c[2]); changed(); } },
          h('option', { value: '', disabled: true, selected: now < 0 }, 'Choose a control'), CONTROLS.map((c, i) => h('option', { value: i, selected: i === now }, c[0])))];
      }
    }
    return [];
  };
  return h('div.field.wide', null, h('span', null, label),
    h('div.steps', null, steps.map((step, i) => h('div.step', null,
      h('select', { 'aria-label': 'Step', onchange: (e) => { steps[i] = { kind: e.target.value }; changed(); drawer(); } }, STEP_KINDS.map(([id, name]) => h('option', { value: id, selected: id === step.kind }, name))),
      ...controls(step), press('trash', 'Remove step', () => { steps.splice(i, 1); changed(); drawer(); })))),
    h('div.chips', null,
      h('button', { onclick: () => { steps.push({ kind: 'open' }); changed(); drawer(); } }, 'Add step'),
      steps.length ? h('button', { onclick: async () => { if (await act('actions', 'run', { steps, value: '50' }) !== undefined) toast('It ran.'); } }, 'Test') : null));
}

/* ---------- Drawers ---------- */

function openAdd() {
  openDrawer('Add a tile', (body) => {
    // Groups in the set order; any group not listed there goes last.
    const known = CATALOG_GROUPS.map((g) => g[0]);
    const groups = [...new Set([...known, ...CATALOG.map((c) => c[0])])].filter((g) => CATALOG.some((c) => c[0] === g));
    for (const group of groups) {
      const note = (CATALOG_GROUPS.find((g) => g[0] === group) || [])[1];
      body.append(h('div.field.wide', null, h('span.catalogHead', null, h('b', null, group), note ? h('small', null, note) : null), h('div.catalog', null, CATALOG.filter((c) => c[0] === group).map(([, name, mark, tile]) =>
        h('button', { onclick: () => {
          const t = { id: newId(), ...JSON.parse(JSON.stringify(tile)), parent: S.folder };
          if (!S.folder && S.page) t.page = S.page;
          const spot = place([...siblings(), t], gridSize(), S.folder ? [BACK] : [])[t.id];
          if (!spot) return toast('There is no room for that. Make space or remove a tile first.');
          if (S.folder && t.type === 'folder') return toast('Folders cannot go inside folders.');
          panel().tiles.push(Object.assign(t, spot));
          S.selected = t.id;
          commit();
          if (TYPES[t.type].fields.length) openTile(t);
        } }, icon(mark), name)))));
    }
  });
}

function openTile(tile) {
  const id = tile.id;
  openDrawer('Tile', (body) => {
    const t = panel().tiles.find((x) => x.id === id);
    if (!t) return body.append(h('p', null, 'This tile was removed.'));
    body.append(h('div.field.wide', null, h('div.chips', null,
      h('button', { onclick: () => {
        const copy = { ...JSON.parse(JSON.stringify(t)), id: newId() };
        delete copy.x;
        const spot = place([...siblings(), copy], gridSize(), S.folder ? [BACK] : [])[copy.id];
        if (!spot) return toast('There is no room for a copy.');
        panel().tiles.push(Object.assign(copy, spot));
        commit();
      } }, icon('copy'), 'Duplicate'),
      t.type === 'folder' && h('button', { onclick: () => { S.folder = t.id; closeDrawer(); layout(); } }, icon('folder'), 'Open'),
      t.parent && h('button', { onclick: () => { leaveFolder(t); commit(); closeDrawer(); } }, icon('upload'), 'Move out of folder'),
      h('button', { onclick: () => {
        panel().tiles = panel().tiles.filter((x) => x !== t && x.parent !== t.id);
        commit();
        closeDrawer();
      } }, icon('trash'), t.type === 'folder' ? 'Remove folder and its tiles' : 'Remove'))));
    if (!t.parent && pageCount() > 1) {
      body.append(h('div.field.wide', null, h('span', null, 'Page'), h('div.chips', null, Array.from({ length: pageCount() }, (_, i) =>
        h('button' + ((t.page || 0) === i ? '.on' : ''), { onclick: () => {
          if ((t.page || 0) === i) return;
          const moved = { ...t, page: i };
          delete moved.x;
          const others = panel().tiles.filter((x) => !x.parent && (x.page || 0) === i);
          const spot = place([...others, moved], gridSize(), [])[t.id];
          if (!spot) return toast('There is no room on page ' + (i + 1) + '.');
          Object.assign(t, spot);
          if (i) t.page = i; else delete t.page;
          commit();
          goPage(i, i > S.page ? 1 : -1);
          S.selected = t.id;
          layout();
        } }, 'Page ' + (i + 1))))));
    }
    const fields = [...TYPES[t.type].fields,
      ['textSize', 'Text size', 'select', () => [['', 'Normal'], ['small', 'Smaller'], ['large', 'Larger'], ['huge', 'Largest']]],
      ...(TYPES[t.type].extras ? [['simple', 'Keep it simple when big (no extra detail)', 'check']] : []),
      ['color', 'Highlight colour', 'color'], ['bg', 'Tile colour', 'color']];
    for (const f of fields) body.append(...[field(t, f, commit)].filter(Boolean));
  });
}

function openLook() {
  openDrawer('Look', (body) => {
    const t = S.config.theme = theme();
    body.append(h('div.field.wide', null, h('span', null, 'Themes'), h('div.themes', null, Object.entries(THEMES).map(([name, x]) =>
      h('button', { style: { background: x.bg, color: x.text }, onclick: () => { Object.assign(t, x); commit(); drawer(); } },
        h('i', { style: { background: x.tile } }), h('i', { style: { background: x.accent } }), name)))));
    body.append(backgroundLibrary(t));
    const pictured = () => !!(t.image || t.video || t.picSlot);
    const fields = [
      ['accent', 'Highlight', 'color', t.accent], ['bg', 'Background', 'color', t.bg], ['tile', 'Tiles', 'color', t.tile], ['text', 'Text', 'color', t.text],
      // With a picture or video it fills the panel, and only its brightness changes; without one the colour can let iCUE's own background through.
      pictured() ? ['picture', 'Picture brightness', 'range', [10, 100]] : ['bgOpacity', 'Background opacity', 'range', [0, 100]],
      ...(pictured() ? [['blur', 'Soften the background', 'range', [0, 30]]] : []),
      ['opacity', 'Tile opacity', 'range', [20, 100]], ['gap', 'Spacing', 'range', [2, 24]], ['radius', 'Corners', 'range', [0, 42]], ['scale', 'Text size', 'range', [80, 140]],
      ['depth', 'Depth', 'select', () => [['flat', 'Flat'], ['soft', 'Soft'], ['raised', 'Raised'], ['outline', 'Outline'], ['glass', 'Glass (best over a background image)']]],
      ['font', 'Font', 'select', () => ['Segoe UI Variable Text', 'Bahnschrift', 'Cascadia Mono', 'Consolas', 'Candara', 'Corbel', 'Trebuchet MS', 'Verdana', 'Georgia', 'Segoe Print'].map((f) => [f, f.replace(' Variable Text', '')])],
      ['glow', 'Glowing tiles (a soft glow in the highlight colour)', 'check'],
      ['gradient', 'Tinted tiles (a wash of the highlight colour)', 'check'],
      ['calm', 'Less movement (turns off animations)', 'check']
    ];
    const hadPicture = pictured();
    const changed = () => { commit(); if (pictured() !== hadPicture) drawer(); };
    for (const f of fields) body.append(field(t, f, changed, applyTheme));
  });
}

function openRules() {
  openDrawer('Rules', (body) => {
    const rules = S.config.rules = S.config.rules || [];
    const all = Object.values(metrics());
    body.append(h('p', null, 'Rules run while the panel is open on your Edge, each time a reading crosses its limit.'));
    for (const rule of rules) {
      const options = () => (all.some((m) => m.id === rule.metric) ? all : [{ id: rule.metric, name: rule.metric }, ...all]).map((m) => [m.id, m.name]);
      body.append(h('div.rule', null,
        field(rule, ['on', 'On', 'check'], commit), field(rule, ['metric', 'When', 'select', options], commit),
        field(rule, ['op', 'Is', 'select', () => [['above', 'above'], ['below', 'below']]], commit), field(rule, ['value', 'Limit', 'number'], commit),
        field(rule, ['cooldown', 'Seconds between runs', 'number'], commit), field(rule, ['steps', 'Do this', 'steps'], commit),
        h('button', { onclick: () => { S.config.rules = rules.filter((r) => r !== rule); commit(); drawer(); } }, 'Remove rule')));
    }
    body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { rules.push({ id: newId(), on: false, metric: 'cpu', op: 'above', value: 90, cooldown: 60, steps: [] }); commit(); drawer(); } }, 'Add rule'))));
  });
}

// A sound on the PC for each kind of pop-up, the same on every panel
function openSounds() {
  openDrawer('Sounds', (body) => {
    const s = S.config.sounds = S.config.sounds || {};
    if (s.volume == null) s.volume = 70;
    body.append(h('p', null, 'Play a sound on this PC when a pop-up shows on the panel. Sports tiles with "Play a sound with alerts" ticked use a chime until you choose one here. Sticky-note reminders keep their own chime (set in a notes tile), but follow the switch and speaker here.'));
    const on = { value: !s.off };
    body.append(field(on, ['value', 'Alert sounds on', 'check'], () => { if (on.value) delete s.off; else s.off = true; commit(); drawer(); }));
    // The speaker: Windows' default, or one playback device (if it is unplugged, the default plays instead)
    const speakers = [['', "Windows' default speaker"]];
    if (s.device) speakers.push([s.device, s.deviceName || 'The chosen speaker']);
    const where = field(s, ['device', 'Play on', 'select', () => speakers], () => { const got = speakers.find(([id]) => id === s.device); if (s.device) s.deviceName = got ? got[1] : ''; else delete s.deviceName; commit(); });
    body.append(where);
    act('audio', 'devices', { flow: 'out' }).then((list) => {
      if (!list || !where.isConnected) return;
      speakers.length = 1;
      for (const d of list) speakers.push([d.id, d.name]);
      if (s.device && !list.some((d) => d.id === s.device)) speakers.push([s.device, (s.deviceName || 'The chosen speaker') + ' (not connected)']);
      const sel = where.querySelector('select');
      if (sel) sel.replaceChildren(...speakers.map(([v, l]) => h('option', { value: v, selected: v === (s.device || '') }, l)));
    });
    body.append(field(s, ['volume', 'Volume', 'range', [5, 100]], commit));
    for (const [kind, label] of SOUND_KINDS) {
      body.append(h('div.soundRow', null,
        field(s, [kind, label, 'select', () => SOUND_CHOICES], commit),
        h('button', { onclick: () => playSound(s[kind] && s[kind] !== 'off' ? s[kind] : 'chime', 'test:' + Date.now(), true) }, 'Test')));
      if (kind !== 'sports') continue;
      // Each sports moment can have its own sound, or follow the Sports alerts one
      const group = h('div.soundGroup', null, h('b', null, 'Sports moments'), h('small', null, 'Your side means a team or player you follow in a sports tile. Goals include touchdowns, runs and birdies.'));
      body.append(group);
      for (const [moment, label2] of SPORT_MOMENTS) {
        const id = 'sport_' + moment;
        group.append(h('div.soundRow', null,
          field(s, [id, label2, 'select', () => [['', 'Same as Sports alerts'], ...SOUND_CHOICES]], () => { if (!s[id]) delete s[id]; commit(); }),
          h('button', { onclick: () => { const pick = s[id] || s.sports; playSound(pick && pick !== 'off' ? pick : 'chime', 'test:' + Date.now(), true); } }, 'Test')));
      }
    }
  });
}

function openPanels() {
  openDrawer('Panels', (body) => {
    const names = Object.keys(S.config.panels);
    const go = (name) => { S.panel = name; S.folder = null; S.selected = null; layout(); drawer(); };
    const size = { value: panel().w + 'x' + panel().h };
    body.append(
      h('p', null, 'Each widget on your Edge shows the panel named in its iCUE settings. Use different names for different layouts.'),
      h('div.field.wide', null, h('span', null, 'Editing'), h('div.chips', null, names.map((n) => h('button' + (n === S.panel ? '.on' : ''), { onclick: () => go(n) }, n)),
        h('button', { onclick: () => {
          const name = (prompt('Name for the new panel') || '').trim();
          if (!name || S.config.panels[name]) return;
          S.config.panels[name] = { w: panel().w, h: panel().h, tiles: [] };
          S.panel = name;
          panel().tiles = defaultTiles(gridSize());
          commit();
          go(name);
        } }, 'New panel'))),
      field(size, ['value', 'Size', 'select', () => SLOTS.map(([w, h2], i) => [w + 'x' + h2, ['Small', 'Medium', 'Large', 'Extra large'][i % 4] + (i < 4 ? '' : ', vertical')])
        // A panel shown on another screen, or floating, takes that window's own shape (see fitScreen).
        .concat(SLOTS.some(([w, h2]) => w === panel().w && h2 === panel().h) ? [] : [[panel().w + 'x' + panel().h, 'Its own screen (' + Math.round(panel().w / CELL) + ' x ' + Math.round(panel().h / CELL) + ' cells)']])], () => { [panel().w, panel().h] = size.value.split('x').map(Number); S.folder = null; commit(); }),
      h('div.field.wide', null, h('div.chips', null,
        h('button', { onclick: () => { panel().tiles = defaultTiles(gridSize()); S.folder = null; commit(); } }, 'Start again with the suggested layout'),
        names.length > 1 && h('button', { onclick: () => { delete S.config.panels[S.panel]; S.panel = Object.keys(S.config.panels)[0]; commit(); go(S.panel); } }, 'Remove this panel'))));
  });
}

/* ---------- Pages ---------- */

function openPages() {
  openDrawer('Pages', (body) => {
    const count = pageCount(), here = S.page;
    const onPage = (i) => panel().tiles.filter((t) => !t.parent && (t.page || 0) === i);
    const setPage = (t, i) => { if (i) t.page = i; else delete t.page; };
    // Swaps two pages by swapping the page number on their tiles.
    const swap = (a, b) => {
      const first = onPage(a), second = onPage(b);
      first.forEach((t) => setPage(t, b));
      second.forEach((t) => setPage(t, a));
      commit();
      goPage(b, b > a ? 1 : -1);
    };
    let armed = false;
    const remove = h('button', { onclick: () => {
      if (!armed && onPage(here).length) { armed = true; remove.lastChild.textContent = 'Tap again to remove page ' + (here + 1) + ' and its ' + onPage(here).length + ' tiles'; return; }
      const gone = new Set(onPage(here).map((t) => t.id));
      panel().tiles = panel().tiles.filter((t) => !gone.has(t.id) && !gone.has(t.parent));
      panel().tiles.forEach((t) => { if (!t.parent && (t.page || 0) > here) setPage(t, t.page - 1); });
      panel().pages = count - 1;
      if (panel().pages < 2) delete panel().pages;
      S.page = Math.max(0, here - 1);
      commit();
      goPage(S.page, -1);
      drawer();
    } }, icon('trash'), h('span', null, 'Remove this page'));
    body.append(
      h('p', null, inWidget ? 'Swipe left or right across the panel to change page. Each page has its own tiles.' : 'On your Edge, swipe left or right across the panel to change page. Each page has its own tiles. Pick a page here to edit it.'),
      h('div.field.wide', null, h('span', null, 'Showing'), h('div.chips', null,
        Array.from({ length: count }, (_, i) => h('button' + (i === here ? '.on' : ''), { onclick: () => goPage(i, i > here ? 1 : -1) }, 'Page ' + (i + 1) + ' (' + onPage(i).length + ')')),
        h('button', { onclick: () => { panel().pages = count + 1; commit(); goPage(count, 1); } }, icon('add'), 'Add page'))),
      count > 1 && h('div.field.wide', null, h('span', null, 'Page ' + (here + 1)), h('div.chips', null,
        here > 0 && h('button', { onclick: () => swap(here, here - 1) }, icon('back'), 'Move earlier'),
        here < count - 1 && h('button', { onclick: () => swap(here, here + 1) }, 'Move later'),
        remove)));
  });
}

/* ---------- Backups ---------- */

let backups = null;

async function backupCall(args) {
  try {
    backups = await api('backups', args);
    return backups;
  } catch (e) {
    toast(e instanceof TypeError ? 'The companion app is not running.' : e.message);
  } finally { if (drawer) drawer(); }
}

// After a restore: take the restored layout as it is now, so nothing older overwrites it.
async function afterRestore() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  undo = [];
  S.saved = null;
  S.folder = null;
  await loadConfig();
  if (!panel()) setPanel(Object.keys(S.config.panels)[0]);
  toast('Layout restored. Your previous one was saved as a backup first.');
  if (drawer) drawer();
}

function openBackups() {
  backups = null;
  api('backups').then((r) => { backups = r; if (drawer) drawer(); }).catch(() => {});
  openDrawer('Backups', (body) => {
    const name = h('input', { type: 'text', placeholder: 'Name (optional)', 'aria-label': 'Backup name', maxLength: 40 });
    const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => {
      const f = file.files[0];
      if (!f) return;
      let layout;
      try { layout = JSON.parse(await f.text()); } catch (e) { return toast('That file is not a layout backup.'); }
      if (await backupCall({ layout })) afterRestore();
    } });
    body.append(
      h('p', null, 'A backup holds every panel, page, tile, theme and rule. Sign-ins and passwords are not in it. One is also made by itself each day you make changes, and the newest 30 of those are kept.'),
      h('div.field.wide', null, h('span', null, 'Save the layout as it is now'), h('div.chips', null, name,
        h('button', { onclick: async () => { const r = await backupCall({ save: name.value.trim() }); if (r) toast('Saved ' + r.made.replace(/\.json$/, '')); } }, icon('download'), 'Save backup'),
        h('button', { onclick: () => backupCall({ open: true }) }, icon('folder'), 'Open backups folder on PC'))),
      !inWidget && h('div.field.wide', null, h('span', null, 'Files'), h('div.chips', null,
        h('button', { onclick: downloadLayout }, icon('download'), 'Download a copy'),
        h('button', { onclick: () => file.click() }, icon('upload'), 'Restore from a file'), file)));
    if (!backups) return body.append(h('p', null, 'Loading backups...'));
    if (!backups.list.length) return body.append(h('p', null, 'No backups yet.'));
    body.append(h('div.field.wide', null, h('span', null, 'Saved backups (in ' + backups.folder + ')'),
      h('div.backups', null, backups.list.map((b) => {
        let armed = false;
        const go = h('button', { onclick: async () => {
          if (!armed) { armed = true; go.textContent = 'Tap again to restore'; return; }
          if (await backupCall({ restore: b.name })) afterRestore();
        } }, 'Restore');
        return h('div.backup', null, h('div', null, h('b', null, b.name.replace(/\.json$/, '').replace(/^auto /, 'Daily ')), h('span.sub', null, b.at + ' - ' + b.kb + ' KB')), go);
      }))));
  });
}

function downloadLayout() {
  const blob = new Blob([JSON.stringify(S.config, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: 'Control Center layout ' + new Date().toISOString().slice(0, 10) + '.json' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function openConnections() {
  openDrawer('Connections', (body) => {
    const d = S.data.discord || {}, y = S.data.ytm || {};
    const id = h('input', { type: 'text', placeholder: 'Application ID', 'aria-label': 'Discord application ID', autocomplete: 'off' });
    const secret = h('input', { type: 'password', placeholder: 'Client secret', 'aria-label': 'Discord client secret', autocomplete: 'off' });
    const connect = (button, service, action, args, name) => async () => {
      button.disabled = true;
      const ok = await act(service, action, args());
      button.disabled = false;
      if (ok !== undefined) { toast(name + ' is connected.'); setTimeout(() => { if (drawer) drawer(); }, 1500); }
    };
    const discord = h('button', null, d.status === 'setup' ? 'Connect Discord' : 'Connect again');
    discord.onclick = connect(discord, 'discord', 'connect', () => ({ id: id.value, secret: secret.value }), 'Discord');
    const music = h('button', null, y.status === 'setup' ? 'Connect YouTube Music' : 'Connect again');
    music.onclick = connect(music, 'ytm', 'pair', () => ({}), 'YouTube Music');
    body.append(
      h('div.card', null, h('b', null, 'Discord' + (d.status === 'connected' ? ': connected' : '')),
        h('ol', null,
          h('li', null, 'Open ', h('a', { href: 'https://discord.com/developers/applications', target: '_blank', rel: 'noreferrer' }, 'Discord\'s developer page'), ' and create a New Application. Any name works.'),
          h('li', null, 'On its OAuth2 page, add the redirect http://localhost and save.'),
          h('li', null, 'Copy the Client ID and Client Secret from that page into the boxes below.'),
          h('li', null, 'Press Connect, then choose Authorize in the Discord app.')),
        id, secret, discord, h('p', null, 'These stay on this PC, encrypted for your Windows account.')),
      h('div.card', null, h('b', null, 'YouTube Music' + (y.status === 'connected' ? ': connected' : '')),
        h('ol', null, h('li', null, 'In YouTube Music Desktop App, open Settings, then Integrations, and turn on "Enable companion authorization".'), h('li', null, 'Press Connect, then choose Allow in that app.')), music),
      lightCard(),
      bambuCard(),
      clipCard(),
      h('div.card', null, h('b', null, 'SteelSeries Sonar' + (S.data.sonar && !S.data.sonar.error ? ': connected' : '')), h('p', null, (S.data.sonar && S.data.sonar.error) || 'Works by itself while SteelSeries GG is running.')));
  });
}

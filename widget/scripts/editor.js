// Arranging tiles and changing how everything looks. Works on the touchscreen and in the browser editor.

let drawer = null; // redraws whatever the drawer is showing
let undo = [];

function startEditing() {
  S.editing = !inWidget;
  if (!inWidget || popout) return; // a pop-out window is not edited: its tile is arranged on the panel
  // Hold a finger on any tile that is not a slider to start editing.
  let timer = 0, from = null;
  $('stage').addEventListener('pointerdown', (e) => {
    clearTimeout(timer);
    if (S.editing || !$('sheet').hidden || e.target.closest('.fader, input, select, textarea')) return;
    // With a mouse, holding the button on a control (a button, a link, a scrollbar) is using it, not asking to edit.
    if (e.pointerType === 'mouse' && (onScrollbar(e) || controlUnder(e.target))) return;
    from = e;
    timer = setTimeout(() => { S.editing = true; layout(); }, 900);
  });
  // Moving more than a few pixels (dragging a list, starting a swipe) is not a hold.
  $('stage').addEventListener('pointermove', (e) => { if (from && Math.hypot(e.clientX - from.clientX, e.clientY - from.clientY) > 8) clearTimeout(timer); });
  for (const end of ['pointerup', 'pointercancel']) $('stage').addEventListener(end, () => clearTimeout(timer));
  // Scrolling with the wheel while holding is not a hold either.
  $('stage').addEventListener('wheel', () => clearTimeout(timer), { passive: true });
}

// A button or link inside a tile (not the tile itself, which a hold on is meant for).
function controlUnder(target) {
  const c = target.closest('button, a[href], [role="button"], [role="slider"], summary');
  return !!c && !c.classList.contains('tile') && !c.classList.contains('cover');
}

// Whether a mouse press landed on an element's own scrollbar (outside its content box).
function onScrollbar(e) {
  const el = e.target;
  if (!(el instanceof Element) || (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)) return false;
  const r = el.getBoundingClientRect(), k = el.offsetWidth ? r.width / el.offsetWidth : 1;
  const x = (e.clientX - r.left) / k - el.clientLeft, y = (e.clientY - r.top) / k - el.clientTop;
  return x > el.clientWidth || y > el.clientHeight;
}

function stopEditing() {
  S.editing = false;
  S.selected = null;
  undo = []; S.saved = null; // the next time starts from the layout as it is then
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
  undo = []; // those steps belong to the layout that was replaced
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

function editTile(node, t, spot, area) {
  node.classList.toggle('selected', S.selected === t.id);
  const grip = h('div.grip', { 'aria-label': 'Resize' });
  // Hold a tile, then tap this to pop it out onto a PC screen (popout.js). Its own press, never the start of a drag.
  const pop = area !== 'bar' && typeof canPopOut === 'function' && canPopOut(t)
    ? h('button.coverPop', { 'aria-label': 'Pop out', title: 'Pop out onto a PC screen', onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); popoutSheet(t); } }, icon('open'))
    : null;
  const cover = h('div.cover', null, grip, pop);
  node.append(cover);
  const inBar = area === 'bar';

  cover.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    cover.setPointerCapture(e.pointerId);
    const resizing = e.target === grip, { cols, rows } = inBar ? barSize() : gridSize();
    const holder = inBar ? $('topbar') : $('grid');
    const box = holder.getBoundingClientRect(), zoom = box.width / holder.offsetWidth;
    const cw = box.width / cols, ch = box.height / rows;
    let dx = 0, dy = 0, moved = false;
    S.dragging = true;
    const move = (m) => {
      dx = m.clientX - e.clientX; dy = m.clientY - e.clientY;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      moved = true;
      node.classList.add('moving');
      if (resizing) {
        node.style.width = clamp((spot.w * cw + dx) / zoom, 60, Math.max(60, holder.clientWidth - node.offsetLeft)) + 'px';
        node.style.height = clamp((spot.h * ch + dy) / zoom, 60, Math.max(60, holder.clientHeight - node.offsetTop)) + 'px';
      } else {
        // It follows the finger but stays on the page, so it never hangs off the screen's edge (or under the toolbar).
        const x = clamp(dx / zoom, -node.offsetLeft, holder.clientWidth - node.offsetLeft - node.offsetWidth);
        const y = clamp(dy / zoom, -node.offsetTop, holder.clientHeight - node.offsetTop - node.offsetHeight);
        node.style.transform = 'translate(' + x + 'px,' + y + 'px)';
      }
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
        t.h = clamp(Math.round(spot.h + dy / ch), Math.min(2, rows), rows - spot.y);
        Object.assign(t, { x: spot.x, y: spot.y });
      } else if (inBar) {
        t.x = clamp(Math.round(spot.x + dx / cw), 0, cols - spot.w); t.y = clamp(Math.round(spot.y + dy / ch), 0, rows - spot.h); t.w = spot.w; t.h = spot.h;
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
    tool('add', 'Add', openAdd), typeof newSheet === 'function' ? tool('star', 'New', () => newSheet()) : '', tool('apps', 'Pages', openPages), tool('layers', 'Top bar', openTopBar), tool('list', 'Quick menu', () => openQuickEdit()), tool('palette', 'Look', openLook), tool('rule', 'Rules', openRules), tool('bell', 'Alert sounds', () => openSounds()), tool('gauge', 'Sensors', () => sensorsSheet()), tool('download', 'Backups', openBackups), tool('restart', 'Updates', () => updateSheet()),
    tool('plug', 'Connections', () => openConnections()),
    ...(inWidget ? [] : [tool('screen', 'Panels', openPanels)]),
    tool('undo', 'Undo', undoLast, !undo.length),
    ...(inWidget ? [tool('check', 'Done', stopEditing)] : []),
    ...(S.hidden > 0 ? [h('span.note', null, S.hidden + (S.hidden === 1 ? ' tile does' : ' tiles do') + ' not fit')] : []));
}

function openDrawer(title, fill) {
  drawer = () => {
    const body = h('div.form');
    // Leaves out false, null and undefined, so a page can write cond && part (DOM append would show them as text).
    body.append = (...kids) => Element.prototype.append.apply(body, kids.filter((k) => k !== false && k !== null && k !== undefined));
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
  if ((kind === 'select' || kind === 'checks') && Array.isArray(options)) { const list = options; options = () => list; } // a plain list will do as well
  const set = (value) => { if (value === '' || value === null) delete target[key]; else target[key] = value; };
  const apply = (value) => { set(value); done(); };
  const wrap = (...kids) => h('label.field.' + kind, null, h('span', null, label), ...kids);
  const value = target[key];

  switch (kind) {
    case 'text': return wrap(h('input', { type: 'text', value: value || '', placeholder: key === 'label' && label === 'Title' ? 'Leave empty for the usual name' : '', onchange: (e) => apply(e.target.value) }));
    case 'textarea': return h('label.field.wide', null, h('span', null, label), h('textarea', { rows: 6, value: value || '', onchange: (e) => apply(e.target.value) }));
    case 'number': return wrap(h('input', { type: 'number', value: value === undefined ? '' : value, onchange: (e) => apply(Number(e.target.value)) }));
    case 'check': return wrap(h('input', { type: 'checkbox', checked: !!value, onchange: (e) => { apply(e.target.checked); drawer(); } }));
    // A switch that is on by default and stores its "turned off" key (noPopups and the like), so older saves still read right.
    case 'checkOff': return h('label.field.check', null, h('span', null, label), h('input', { type: 'checkbox', checked: !value, onchange: (e) => { apply(e.target.checked ? null : true); drawer(); } }));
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
    case 'autosteps': return stepsField(target, key, label, done, true); // run with nobody tapping (happens.js autoSteps)
    // Kinds an app script adds (hass.js: hassEntity, hassArea): (target, key, label, value, apply, options).
    default: return window.FIELD_KINDS && FIELD_KINDS[kind] ? FIELD_KINDS[kind](target, key, label, value, apply, options) : null;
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
  const box = h('div.field.wide.bgLibrary', null, h('p.sub', null, 'Loading...'));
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
        h('button', { onclick: async (e) => { e.preventDefault(); await send('slot=' + slot + '&remove=1').catch(() => {}); if (active(slot)) useBackground(null); drawer(); } }, 'Remove')),
        typeof wpSlotButton === 'function' ? wpSlotButton(slot) : null); // wallpapers.js
    };
    box.replaceChildren(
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
    // Each reading shows its value now, so it is clear what it measures before it is picked.
    h('div.chips.metricChips', null, all.map((m) => h('button' + (ids.includes(m.id) ? '.on' : ''), { onclick: () => { target.ids = ids.includes(m.id) ? ids.filter((i) => i !== m.id) : [...ids, m.id]; done(); drawer(); } },
      m.name, Number.isFinite(m.value) ? h('small.metricNow', null, reading(m, target).join(' ').trim()) : null))),
    rename.length ? h('div.renames', null, h('span', null, 'Your own names'), rename) : null);
}

/* ---------- Custom actions ---------- */

const STEP_KINDS = [['open', 'Open an app, file or website'], ['keys', 'Press keys'], ['control', 'Use a built-in control'], ['powershell', 'Run PowerShell'], ['http', 'Send a web request'], ['wait', 'Wait'],
  ['nanoleaf', 'Nanoleaf lights: flash, scene, playlist, 4D']]; // saved as a 'control' step marked nl (lights.js)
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
  ['Pause what is playing', 'media.pause', {}], ['Play', 'media.play', {}],
  ['Speakers volume to...', 'audio.volume', { flow: 'out', value: 30 }, 'level'], ['Microphone volume to...', 'audio.volume', { flow: 'in', value: 80 }, 'level'],
  ...['master', 'game', 'chatRender', 'media', 'aux'].map((id) => ['Sonar ' + SONAR[id][0].toLowerCase() + ' volume to...', 'sonar.volume', { channel: id, value: 40 }, 'level']),
  ['Brightness of all screens to...', 'display.brightness', { value: 50 }, 'level'],
  ['Hold pop-ups for 30 minutes', 'panel.hold', { minutes: 30 }], ['Hold pop-ups for 1 hour', 'panel.hold', { minutes: 60 }], ['Hold pop-ups for 3 hours', 'panel.hold', { minutes: 180 }], ['Show pop-ups again', 'panel.holdEnd', {}],
  ...(typeof MSI_MODES === 'undefined' ? [] : [...MSI_MODES.map(([value, name]) => ['Monitor picture: ' + name, 'msi.mode', { value }]),
    ...['eyeCare', 'darkBoost'].flatMap((what) => MSI_CHOICES[what][1].map(([value, name]) => ['Monitor ' + MSI_CHOICES[what][0].toLowerCase() + ': ' + name.toLowerCase(), 'msi.set', { what, value }]))]),
  ...CONTROLS_EXTRA
];
const CONTROL_GROUPS = { audio: 'Sound', sonar: 'Sonar', discord: 'Discord', ytm: 'Music', media: 'Music', display: 'Screens', msi: 'MSI monitor', power: 'This PC', lights: 'Nanoleaf lights', hass: 'Home Assistant', centerpiece: 'Keyboard and mouse', webcam: 'Webcam', panel: 'This panel' };

// The controls named after what this PC has: its speakers and microphones, saved mixes, and Sonar's presets. Asked for once,
// when steps are first opened in the editor.
const pcControls = { at: 0, list: [] };
async function pcControlsFetch() {
  if (pcControls.at) return;
  pcControls.at = Date.now();
  const ask = (service, action, args) => api('do', { service, action, args: args || {} }).then((r) => (Array.isArray(r.result) ? r.result : [])).catch(() => []);
  const [out, mic, presets, hdr] = await Promise.all([ask('audio', 'devices', { flow: 'out' }), ask('audio', 'devices', { flow: 'in' }), S.data.sonar ? ask('sonar', 'presetsNow') : [], ask('display', 'hdrScreens')]);
  pcControls.list = [...out.map((x) => ['Play sound on ' + x.name, 'audio.setDefault', { id: x.id }]), ...mic.map((x) => ['Use the microphone ' + x.name, 'audio.setDefault', { id: x.id }]),
    ...hdr.flatMap((x) => [true, false].map((value) => ['HDR ' + (value ? 'on' : 'off') + ': ' + x.name, 'display.hdr', { id: x.id, value }])),
    ...presets.filter((x) => SONAR[x.channel]).map((x) => ['Sonar ' + SONAR[x.channel][0].toLowerCase() + ' preset: ' + x.name, 'sonar.preset', { id: x.id }])];
  if (pcControls.list.length && drawer && !$('drawer').contains(document.activeElement)) drawer();
}
// The pages and folders of the panel being edited, for a step that goes to one.
const viewControls = () => { const p = panel(); return !p ? [] : [...((p.pages || 1) > 1 ? Array.from({ length: p.pages }, (_, i) => ['Go to page ' + (i + 1), 'panel.page', { panel: S.panel, page: i }]) : []),
  ...p.tiles.filter((t) => t.type === 'folder').map((t) => ['Open the folder ' + (t.label || 'Folder'), 'panel.page', { panel: S.panel, page: t.page || 0, folder: t.id }]), ...lookControls(), ...webcamControls()]; };
const controlList = (alone) => [...CONTROLS, ...viewControls(), ...mixesNow().map((name) => ['Mix: ' + name, 'audio.useMix', { name }]), ...pcControls.list]
  .filter((c) => !alone || mayAlone({ kind: 'control', text: c[1], body: JSON.stringify(c[2]) }));
// The control a step uses: the very same one, or the one whose level it changes.
function controlOf(list, step) {
  const same = list.findIndex((c) => c[1] === step.text && JSON.stringify(c[2]) === step.body);
  if (same >= 0) return same;
  let a = {};
  try { a = JSON.parse(step.body || '{}'); } catch (e) { return -1; }
  return list.findIndex((c) => c[3] === 'level' && c[1] === step.text && JSON.stringify({ ...c[2], value: 0 }) === JSON.stringify({ ...a, value: 0 }));
}

// alone: steps that run with nobody tapping, so only what such steps may do is offered (happens.js mayAlone).
function stepsField(target, key, label, done, alone) {
  const steps = target[key] || [], kinds = alone ? STEP_KINDS.filter(([id]) => ['control', 'wait', 'nanoleaf'].includes(id)) : STEP_KINDS;
  pcControlsFetch();
  const changed = () => { target[key] = steps; done(); };
  const text = (step, name, hint, tag) => h(tag || 'input', { value: step[name] || '', placeholder: hint, 'aria-label': hint, spellcheck: false, onchange: (e) => { step[name] = e.target.value; changed(); } });
  const controls = (step) => {
    if (step.nl) return nanoleafStepControls(step, changed);
    switch (step.kind) {
      case 'open': return [text(step, 'text', 'C:\\Games\\game.exe or https://...'), text(step, 'args', 'Arguments (optional)')];
      case 'keys': return [text(step, 'text', 'ctrl+shift+m, win+alt+b, f13')];
      case 'powershell': return [text(step, 'text', 'PowerShell script', 'textarea')];
      case 'wait': return [h('input', { type: 'number', min: 0, max: 60, step: 0.5, value: step.seconds || 1, 'aria-label': 'Seconds', onchange: (e) => { step.seconds = Number(e.target.value); changed(); } })];
      case 'http': return [
        h('select', { 'aria-label': 'Method', onchange: (e) => { step.method = e.target.value; changed(); } }, ['POST', 'GET', 'PUT', 'DELETE'].map((m) => h('option', { value: m, selected: m === step.method }, m))),
        text(step, 'text', 'http://localhost:8123/api/...'), text(step, 'body', 'JSON to send (optional)', 'textarea')];
      case 'control': {
        const list = controlList(alone), now = controlOf(list, step), groups = new Map();
        list.forEach((c, i) => { const g = CONTROL_GROUPS[c[1].split('.')[0]] || 'Other'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(h('option', { value: i, selected: i === now }, c[0])); });
        const args = now >= 0 && list[now][3] === 'level' ? JSON.parse(step.body) : null;
        return [h('select', { 'aria-label': 'Control', onchange: (e) => { const c = list[e.target.value]; step.text = c[1]; step.body = JSON.stringify(c[2]); changed(); drawer(); } },
          h('option', { value: '', disabled: true, selected: now < 0 }, step.text ? 'A control not found now' : 'Choose a control'), [...groups].map(([g, options]) => h('optgroup', { label: g }, options))),
        args && h('input', { type: 'number', min: 0, max: 100, value: args.value, 'aria-label': 'Level, 0 to 100', onchange: (e) => { args.value = clamp(Math.round(Number(e.target.value)) || 0, 0, 100); e.target.value = args.value; step.body = JSON.stringify(args); changed(); } })].filter(Boolean);
      }
    }
    return [];
  };
  return h('div.field.wide', null, h('span', null, label),
    h('div.steps', null, steps.map((step, i) => h('div.step', null,
      h('select', { 'aria-label': 'Step', onchange: (e) => { steps[i] = e.target.value === 'nanoleaf' ? nanoleafStep({ kind: 'control' }) : { kind: e.target.value }; changed(); drawer(); } },
        kinds.map(([id, name]) => h('option', { value: id, selected: id === (step.nl ? 'nanoleaf' : step.kind) }, name))),
      ...controls(step), press('trash', 'Remove step', () => { steps.splice(i, 1); changed(); drawer(); })))),
    h('div.chips', null,
      h('button', { onclick: () => { steps.push({ kind: alone ? 'control' : 'open' }); changed(); drawer(); } }, 'Add step'),
      steps.length ? h('button', { onclick: async () => { if (await runSteps(steps, { value: '50' }) !== undefined) toast('It ran.'); } }, 'Test') : null),
    alone ? h('small', null, 'These run by themselves, so they can change lights, sound, voice and scenes. They cannot press keys, open apps or run scripts.') : null);
}

/* ---------- Drawers ---------- */

function openAdd() {
  openDrawer('Add a tile', (body) => {
    pluginCatalog(); // installed plugins (plugins.js)
    lightCatalog(); // a switch for each room and group of lights (lights.js)
    // Sections in the set order (tiles.js, CATALOG_SECTIONS); any other group goes last.
    const known = [...CATALOG_SECTIONS, ...CATALOG_GROUPS];
    const groups = [...new Set([...known.map((g) => g[0]), ...CATALOG.map((c) => c[0])])].filter((g) => CATALOG.some((c) => c[0] === g));
    // A row of section names that jump down to each, so a short screen need not scroll through all of them.
    const heads = {};
    body.append(h('div.field.wide.addJump', null, h('span', null, 'Jump to'), h('div.chips', null, groups.map((g) =>
      h('button', { onclick: () => { if (heads[g]) heads[g].scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, g)))));
    for (const group of groups) {
      const note = (known.find((g) => g[0] === group) || [])[1];
      body.append(heads[group] = h('div.field.wide.addGroup', null, h('span.catalogHead', null, h('b', null, group), note ? h('small', null, note) : null), h('div.catalog', null, CATALOG.filter((c) => c[0] === group).map(([, name, mark, tile]) =>
        h('button', { onclick: async () => {
          // A plugin shows what it asks for first, and is added only once allowed.
          if (tile.type === 'plugin' && (!pluginInfo(tile.plugin) || pluginNeedsOk(pluginInfo(tile.plugin))) && !(await pluginAllow(tile.plugin))) return;
          const t = { id: newId(), ...JSON.parse(JSON.stringify(tile)), parent: S.folder };
          if (!S.folder && S.page) t.page = S.page;
          const spot = place([...siblings(), t], gridSize(), S.folder ? [BACK] : [])[t.id];
          if (!spot) return toast('There is no room for that. Make space or remove a tile first.');
          if (S.folder && t.type === 'folder') return toast('Folders cannot go inside folders.');
          panel().tiles.push(Object.assign(t, spot));
          S.selected = t.id;
          commit();
          if (TYPES[t.type].fields.length || TYPES[t.type].form) openTile(t);
          if (typeof connAfterAdd === 'function') connAfterAdd(t); // connections.js: asks to connect what it needs
        } }, icon(mark), name)))));
    }
    pluginAddExtras(body);
  });
}

function openTile(tile) {
  const id = tile.id;
  openDrawer(tileName(tile), (body) => {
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
      // Onto a PC screen, in a window or pinned on top (popout.js); or back again.
      typeof canPopOut === 'function' && canPopOut(t) && !t.bar && h('button', { onclick: () => popoutSheet(t) }, icon('open'), poppedOut(t) ? 'Popped out: move or put back' : 'Pop out'),
      t.type === 'folder' && h('button', { onclick: () => { S.folder = t.id; closeDrawer(); layout(); } }, icon('folder'), 'Open'),
      t.parent && h('button', { onclick: () => { leaveFolder(t); commit(); closeDrawer(); } }, icon('upload'), 'Move out of folder'),
      h('button', { onclick: () => {
        panel().tiles = panel().tiles.filter((x) => x !== t && x.parent !== t.id);
        commit();
        closeDrawer();
      } }, icon('trash'), t.type === 'folder' ? 'Remove folder and its tiles' : 'Remove'))));
    if (!t.parent && pageCount() > 1) {
      body.append(h('div.field.wide', null, h('span', null, 'Page'), h('div.chips', null, Array.from({ length: pageCount() }, (_, i) =>
        h('button' + (!t.bar && (t.page || 0) === i ? '.on' : ''), { onclick: () => {
          if (!t.bar && (t.page || 0) === i) return;
          const moved = { ...t, page: i };
          delete moved.x;
          delete moved.bar;
          const others = panel().tiles.filter((x) => !x.parent && !x.bar && (x.page || 0) === i);
          const spot = place([...others, moved], gridSize(), [])[t.id];
          if (!spot) return toast('There is no room on page ' + (i + 1) + '.');
          Object.assign(t, spot);
          delete t.bar;
          if (i) t.page = i; else delete t.page;
          commit();
          goPage(i, i > S.page ? 1 : -1);
          S.selected = t.id;
          layout();
        } }, 'Page ' + (i + 1))))));
    }
    // Its own settings first, then a link to its app's alert sounds, then how it looks.
    const app = tileApp(t);
    const sounds = app && SOUND_KINDS.some((k) => soundApp(k) === app) && (app !== 'Everyday' || t.type === 'timer');
    if (TYPES[t.type].fields.length || TYPES[t.type].form || sounds) body.append(section('Settings'));
    if (TYPES[t.type].form) TYPES[t.type].form(t, body, commit); // a plugin's own settings (plugins.js)
    for (const f of TYPES[t.type].fields) body.append(...[field(t, f, commit)].filter(Boolean));
    if (['issTracker', 'liveQuakes', 'worldwatch'].includes(t.type)) body.append(worldHomeField()); // iss.js
    if (sounds) body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => openSounds(app) }, icon('bell'), 'Alert sounds for ' + app))));
    // Its look and behaviour: colours, background, layout, what shows, taps, refresh (looks.js).
    body.append(section('Look and behaviour', lookIsSet(t) ? 'Customised' : 'Follows the theme'));
    body.append(h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => openCustomise(t) }, icon('palette'), 'Customise'))));
  });
}

// The Add entry a tile came from: same type, and the same kind of menu, player, slider or plugin.
function tileEntry(t) {
  if (t.type === 'plugin') pluginCatalog(); // plugin entries join CATALOG only when asked (plugins.js)
  const same = CATALOG.filter((c) => c[3].type === t.type);
  const sameAs = (c, k) => c[3][k] === undefined || (k === 'source' ? String(c[3][k]).split(':')[0] === String(t[k] || '').split(':')[0] : k === 'ids' ? JSON.stringify(c[3][k]) === JSON.stringify(t[k]) : c[3][k] === t[k]);
  return same.find((c) => ['what', 'from', 'source', 'plugin', 'ids'].every((k) => sameAs(c, k))) || same.find((c) => ['what', 'from', 'source', 'plugin'].every((k) => sameAs(c, k))) || same[0];
}
const tileApp = (t) => { const e = tileEntry(t); return e ? e[0] : ''; };
const tileName = (t) => { const e = tileEntry(t); return e ? e[1] : 'Tile'; };

// A heading inside a drawer, with an optional line under it.
function section(title, note) {
  return h('div.field.wide.section', null, h('b', null, title), note ? h('small', null, note) : null);
}

function openLook() {
  styleOpened(); // Revert goes back to the look as it is now (themes.js)
  openDrawer('Look', (body) => {
    const t = S.config.theme = theme();
    looksSection(body); // your saved looks, and day and night (mylooks.js)
    styleSection(body, t); // theme packs (themes.js)
    body.append(section('Colour presets', 'Colours only: the theme and everything else stay'));
    body.append(h('div.field.wide', null, h('div.themes', null, Object.entries(THEMES).map(([name, x]) =>
      h('button', { style: { background: x.bg, color: x.text }, onclick: () => { Object.assign(t, x); commit(); drawer(); } },
        h('i', { style: { background: x.tile } }), h('i', { style: { background: x.accent } }), name)))));
    const pictured = () => !!(t.image || t.video || t.picSlot || t.wall);
    const hadPicture = pictured();
    const changed = () => { commit(); if (pictured() !== hadPicture) drawer(); };
    const add = (list) => { for (const f of list) body.append(field(t, f, changed, applyTheme)); };
    body.append(section('Background'), backgroundLibrary(t), typeof wallpaperButton === 'function' && wallpaperButton()); // wallpapers.js
    // With a picture or video it fills the panel, and only its brightness changes; without one the colour can let iCUE's own background through.
    add([pictured() ? ['picture', 'Picture brightness', 'range', [10, 100]] : ['bgOpacity', 'Background opacity', 'range', [0, 100]],
      ...(pictured() ? [['blur', 'Soften the background', 'range', [0, 30]]] : [])]);
    body.append(section('Colours'));
    add([['accent', 'Highlight', 'color', t.accent], ['bg', 'Background', 'color', t.bg], ['tile', 'Tiles', 'color', t.tile], ['text', 'Text', 'color', t.text]]);
    body.append(section('Tiles and text'));
    add([
      ['opacity', 'Tile opacity', 'range', [0, 100]], ['gap', 'Spacing', 'range', [2, 24]], ['radius', 'Corners', 'range', [0, 42]], ['scale', 'Text size', 'range', [80, 140]],
      ['depth', 'Depth', 'select', () => depthChoices(t)], // themes.js
      ['sheet', 'Menu background', 'select', () => SHEET_LOOKS],
      ['font', 'Font', 'select', () => ['Segoe UI Variable Text', 'Bahnschrift', 'Cascadia Mono', 'Consolas', 'Candara', 'Corbel', 'Trebuchet MS', 'Verdana', 'Georgia', 'Segoe Print'].map((f) => [f, f.replace(' Variable Text', '')])],
      ['glow', 'Glowing tiles (a soft glow in the highlight colour)', 'check'],
      ['gradient', 'Tinted tiles (a wash of the highlight colour)', 'check'],
      ['calm', 'Less movement (turns off animations)', 'check']
    ]);
    idleSettings(body);
  });
}

// What sub menus and pop-up lists are filled with; drawn by main.css from data-sheet.
const SHEET_LOOKS = [['', 'Solid'], ['glass', 'Glass (blurs what is behind)'], ['clear', 'See-through'], ['tint', 'Tinted with the highlight colour'], ['black', 'Black']];

// The idle screen (idle.js) and its screensavers (screensavers.js): dimmed, moving a few pixels each minute, against OLED burn-in.
function idleSettings(body) {
  const s = S.config.idle = S.config.idle || {};
  if (s.level == null) s.level = 60;
  if (s.ddcLevel == null) s.ddcLevel = 10;
  if (s.popups == null) s.popups = true;
  const minutes = (list) => () => [['', 'Never'], ...list.map((m) => [String(m), m + (m === 1 ? ' minute' : ' minutes')])];
  const add = (list) => { for (const f of list) body.append(...[field(s, f, commit)].filter(Boolean)); };
  body.append(section('Idle screen', 'Protects OLED screens like the Xeneon Edge from burn-in: after a while the panel shows a dimmed screensaver that moves a few pixels every minute. The first touch wakes it and presses nothing.'));
  add([
    ['after', 'After this long without a touch', 'select', minutes([1, 2, 5, 10, 15, 30, 60])],
    ['lock', 'When the PC is locked', 'check'],
    ['pcIdle', 'When the PC has had no mouse or keyboard input for', 'select', minutes([5, 10, 15, 30, 60])],
    ['level', 'Brightness of the idle screen', 'range', [10, 100]],
    ['hour12', '12-hour clock', 'check'],
    ['noMusic', 'Hide what is playing', 'check'],
    ['noArt', 'Hide the album art', 'check', (x) => !x.noMusic],
    ['popups', 'Pop-ups wake the idle screen (scores, devices, deliveries, monitors)', 'check'],
    ['ddc', 'Also turn down the screen\'s own brightness (panel without iCUE, on its own screen)', 'check'],
    ['ddcLevel', 'Screen brightness while idle', 'range', [0, 60], (x) => x.ddc]
  ]);

  // The screensavers, each as a small live preview at this panel's shape; tap one to choose it.
  const p = panel(), shape = p && p.w && p.h ? p.w / p.h : 2560 / 720;
  const chosen = SAVERS[s.saver] ? s.saver : 'clock';
  body.append(section('Screensaver', 'Each one is dimmed to the brightness above, moves against burn-in, and draws at a capped frame rate only while the panel is showing.'));
  const scenes = [];
  body.append(h('div.field.wide', null, h('div.saverPicks', { style: { '--saver-shape': shape } }, SAVER_KINDS.map(([kind, name]) => {
    const scene = saverScene(kind, s, { preview: true });
    scenes.push(scene);
    return h('button.saverPick' + (kind === chosen ? '.on' : ''), { onclick: () => { s.saver = kind; commit(); drawer(); } }, scene.node,
      h('span', null, h('b', null, name), h('small', null, kind === chosen ? 'Chosen' : '')));
  }))));
  // Started once they are on the page, so each can measure its box.
  requestAnimationFrame(() => { for (const x of scenes) if (x.node.isConnected) { x.start(); x.tick(playingNow(S.data || {}, '')); } });

  add([
    ['rotate', 'Change screensaver every', 'select', minutes([5, 10, 15, 30, 60])],
    ['rotateWith', 'Change between', 'checks', () => SAVER_KINDS, (x) => !!x.rotate]
  ]);
  const uses = (kind) => s.saver === kind || (!!s.rotate && (!s.rotateWith || !s.rotateWith.length || s.rotateWith.includes(kind)));

  if (uses('photos')) {
    body.append(section('Photo slideshow', 'Pictures from one folder on this PC and its sub-folders (JPEG, PNG, GIF, BMP and WebP). The folder stays on this PC: it is not saved in layouts, layout packs or diagnostics.'));
    const where = h('b'), count = h('small'), note = h('small.sub');
    const update = () => {
      if (!where.isConnected) return clearInterval(timer);
      const ph = watch(() => (S.data && S.data.photos) || {});
      setText(where, ph.set ? ph.name || 'Your folder' : 'No folder chosen');
      setText(count, ph.set ? (ph.scanning && !ph.count ? 'Looking for photos...' : ph.count + (ph.count === 1 ? ' photo' : ' photos')) : '');
      setText(note, ph.picking ? 'Choose the folder in the window on your PC.' : ph.error || ph.note || '');
    };
    const timer = setInterval(update, 1000);
    body.append(h('div.field.wide', null, h('div.photoFolder', null, icon('folder'), where, count,
      h('div.chips', null, h('button', { onclick: () => act('photos', 'pick') }, icon('folder'), 'Choose a folder on this PC'),
        h('button', { onclick: () => act('photos', 'rescan') }, icon('restart'), 'Look again'),
        h('button', { onclick: () => act('photos', 'clear') }, icon('trash'), 'Forget the folder'))), note));
    update();
    add([
      ['photoSecs', 'Each photo shows for', 'select', () => [['10', '10 seconds'], ['', '20 seconds'], ['30', '30 seconds'], ['60', '1 minute'], ['120', '2 minutes'], ['300', '5 minutes']]],
      ['photoFit', 'Fit', 'select', () => [['', 'Fill the screen with wide photos, show others whole'], ['fill', 'Always fill the screen (crops)'], ['whole', 'Always show the whole photo']]],
      ['noKenBurns', 'Slow zoom and pan (Ken Burns)', 'checkOff']
    ]);
  }
  if (uses('aurora')) {
    body.append(section('Aurora'));
    add([['auroraStyle', 'Colours', 'select', () => [['', 'Aurora (greens and violet)'], ['ocean', 'Ocean blues'], ['sunset', 'Sunset'], ['ember', 'Embers'], ['accent', 'My highlight colour'], ['gradient', 'Slow gradient through every colour']]]]);
  }
  if (uses('stars')) {
    body.append(section('Starfield'));
    add([['starSpeed', 'Speed', 'select', () => [['', 'Slow'], ['medium', 'Medium'], ['fast', 'Fast']]]]);
  }
  if (uses('world')) {
    const list = Array.isArray(s.cities) && s.cities.length ? s.cities : SAVER_DEFAULT_CITIES.slice();
    body.append(section('World clocks', 'Up to ' + SAVER_MAX_CITIES + ' cities, shown in the order you pick them.'));
    body.append(h('div.field.wide', null, h('div.chips', null, SAVER_CITIES.map(([zone, name]) => h('button' + (list.includes(zone) ? '.on' : ''), {
      onclick: () => {
        const next = list.includes(zone) ? list.filter((z) => z !== zone) : list.length >= SAVER_MAX_CITIES ? list : [...list, zone];
        if (next.length === list.length && !list.includes(zone)) return toast('Up to ' + SAVER_MAX_CITIES + ' cities.');
        s.cities = next.length ? next : null;
        if (!s.cities) delete s.cities;
        commit(); drawer();
      }
    }, name)))));
  }
  if (['photos', 'aurora', 'stars'].some(uses)) add([['noSaverClock', 'Show the clock over photos, the aurora and the stars', 'checkOff']]);
  add([['fps', 'Smoothness of moving screensavers (lower uses less power)', 'select', () => [['12', '12 frames a second'], ['', '24 frames a second'], ['30', '30 frames a second']]]]);
  body.append(h('div.field.wide', null, h('div.chips', null,
    h('button', { onclick: () => { closeDrawer(); idleNow(); } }, icon('moon'), 'Try it now'))));
}

function openRules() {
  openDrawer('Rules', (body) => {
    const rules = S.config.rules = S.config.rules || [];
    const all = Object.values(metrics());
    body.append(h('p', null, 'Rules run while the panel is open on your Edge: when something happens, each time a reading crosses its limit, or when an app comes to the front of your PC.'));
    body.append(h('div.field.wide', null, h('div.chips', null,
      h('button', { onclick: () => { rules.push({ id: newId(), when: 'event', on: false, event: '', cooldown: 10, steps: [] }); commit(); drawer(); } }, icon('add'), 'Add "when this happens"'),
      h('button', { onclick: () => { rules.push({ id: newId(), on: false, metric: 'cpu', op: 'above', value: 90, cooldown: 60, steps: [] }); commit(); drawer(); } }, icon('add'), 'Add a reading rule'),
      h('button', { onclick: () => { rules.push({ id: newId(), when: 'foreground', on: true, app: '', panel: S.panel, show: 'page:' + S.page, back: true }); commit(); drawer(); } }, icon('add'), 'Add an app rule'),
      h('button', { onclick: openLook }, icon('moon'), 'Day and night looks'))));
    if (!rules.length) body.append(h('p.sub', null, 'No rules yet. A reading rule can, say, run a script when the CPU runs hot; an app rule can show your games page when a game comes to the front.'));
    const ideas = RULE_IDEAS().filter(([, r]) => !rules.some((x) => x.event === r.event && (x.only || '') === (r.only || '') && JSON.stringify((x.steps || []).map((s) => s.text)) === JSON.stringify(r.steps.map((s) => s.text))));
    if (ideas.length) body.append(h('div.field.wide.ruleIdeas', null, h('span', null, 'Or start from one of these. It is added switched off.'), h('div.chips', null, ideas.map(([name, r]) =>
      h('button', { onclick: () => { rules.push({ id: newId(), when: 'event', on: false, cooldown: 10, ...r }); commit(); drawer(); toast('Added below, switched off. Check it, then turn it on.'); } }, icon('add'), name)))));
    for (const rule of rules) {
      if (rule.when === 'foreground') { body.append(appRuleForm(rule)); continue; }
      if (rule.when === 'event') { body.append(eventRuleForm(rule)); continue; }
      const options = () => (all.some((m) => m.id === rule.metric) ? all : [{ id: rule.metric, name: rule.metric }, ...all]).map((m) => [m.id, m.name]);
      body.append(h('div.rule', null, h('b.ruleTitle', null, 'When a reading crosses a limit'),
        field(rule, ['on', 'On', 'check'], commit), field(rule, ['metric', 'When', 'select', options], commit),
        field(rule, ['op', 'Is', 'select', () => [['above', 'above'], ['below', 'below']]], commit), field(rule, ['value', 'Limit', 'number'], commit),
        field(rule, ['cooldown', 'Seconds between runs', 'number'], commit), field(rule, ['steps', 'Do this', 'steps'], commit),
        h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { S.config.rules = rules.filter((r) => r !== rule); commit(); drawer(); } }, icon('trash'), 'Remove rule')))));
    }
  });
}

// When this happens, do that (happens.js): one of the things the tiles notice, and steps that may run by themselves.
function eventRuleForm(rule) {
  const all = HAPPENS.flatMap((x) => Object.entries(x.events).map(([id, e]) => ({ id, group: x.group, ...e }))), e = all.find((x) => x.id === rule.event);
  const groups = [...new Set(all.map((x) => x.group))], pick = e && e.pick ? unwatched(() => { try { return e.pick() || []; } catch (x) { return []; } }) : null;
  if (pick && rule.only && !pick.some(([id]) => id === rule.only)) pick.push([rule.only, rule.onlyName || rule.only]);
  const change = (id) => { rule.event = id; delete rule.only; delete rule.onlyName; delete rule.days; if (id === 'clock') rule.only = '22:00'; commit(); drawer(); };
  return h('div.rule.eventRule', null, h('b.ruleTitle', null, 'When this happens'),
    field(rule, ['on', 'On', 'check'], commit),
    h('label.field.select', null, h('span', null, 'When'), h('select', { onchange: (x) => change(x.target.value) }, h('option', { value: '', disabled: true, selected: !e }, rule.event && !e ? 'Something this version does not know' : 'Choose what'),
      groups.map((g) => h('optgroup', { label: g }, all.filter((x) => x.group === g).map((x) => h('option', { value: x.id, selected: x.id === rule.event }, x.label)))))),
    e && e.time ? h('label.field', null, h('span', null, 'At'), h('input', { type: 'time', value: rule.only || '', onchange: (x) => { if (x.target.value) { rule.only = x.target.value; commit(); } } })) : null,
    e && e.time ? field(rule, ['days', 'On', 'select', () => [['', 'Every day'], ['work', 'Monday to Friday'], ['weekend', 'Saturday and Sunday']]], commit) : null,
    pick && field(rule, ['only', 'Which', 'select', () => [['', 'Any'], ...pick]], () => { const p = pick.find(([id]) => id === rule.only); if (p) rule.onlyName = p[1]; else delete rule.onlyName; commit(); }),
    e && !e.time ? field(rule, ['cooldown', 'Seconds before it can run again', 'number'], commit) : null,
    field(rule, ['steps', 'Do this', 'autosteps'], commit),
    h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { S.config.rules = S.config.rules.filter((r) => r !== rule); commit(); drawer(); } }, icon('trash'), 'Remove rule'))));
}

// When an app comes to the front of the PC, show a page or a folder; and go back when it leaves (core.js, runAppRules).
// Only the program's name is kept, never a window title.
function appRuleForm(rule) {
  const of = () => S.config.panels[rule.panel] || panel();
  const shows = () => {
    const p = of();
    return [...Array.from({ length: Math.max(1, p.pages || 1) }, (_, i) => ['page:' + i, 'Page ' + (i + 1)]),
      ...p.tiles.filter((t) => t.type === 'folder').map((t) => ['folder:' + t.id, 'Folder: ' + (t.label || 'Folder')])];
  };
  const picks = h('div.chips');
  const pick = h('button', { onclick: async (e) => {
    e.preventDefault();
    picks.replaceChildren(h('span.sub', null, 'Looking...'));
    const list = await act('foreground', 'apps');
    if (!picks.isConnected) return;
    picks.replaceChildren(...(list && list.length ? list.map((a) => h('button' + (appName(a.app) === appName(rule.app) ? '.on' : ''),
      { onclick: () => { rule.app = a.app; commit(); drawer(); } }, a.name)) : [h('span.sub', null, 'No apps with a window were found.')]));
  } }, icon('apps'), 'Pick from the apps open now');
  const fg = S.data.foreground;
  return h('div.rule.appRule', null, h('b.ruleTitle', null, 'When an app is in front'),
    field(rule, ['on', 'On', 'check'], commit),
    field(rule, ['app', 'When this app is in front (its program name, such as notepad)', 'text'], commit),
    h('div.field.wide', null, h('div.chips', null, pick, fg && fg.app ? h('span.sub', null, 'In front now: ' + (fg.name || fg.app)) : null), picks),
    field(rule, ['panel', 'Panel', 'select', () => Object.keys(S.config.panels).map((n) => [n, n])], () => { rule.show = 'page:0'; commit(); }),
    field(rule, ['show', 'Show', 'select', shows], commit),
    field(rule, ['back', 'Go back to where it was when the app leaves the front', 'check'], commit),
    field(rule, ['everywhere', 'Also on screens set to show other panels', 'check'], commit),
    h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { S.config.rules = S.config.rules.filter((r) => r !== rule); commit(); drawer(); } }, icon('trash'), 'Remove rule'))));
}

// Alert sounds: a sound on the PC for each kind of pop-up, the same on every panel. One block per app, in the Add
// screen's order, each alert with on/off, a sound and Test. focus: an app to show first (from a tile's settings).
let soundsAll = false;
function openSounds(focus) {
  soundsAll = !focus;
  openDrawer('Alert sounds', (body) => {
    const s = S.config.sounds = S.config.sounds || {};
    if (s.volume == null) s.volume = 70;
    body.append(h('p', null, 'Pop-ups on the panel can play a sound on this PC (the panel has no speaker of its own). Each app has its own alerts below.'));
    // Pop-ups muted with the Mute button on a pop-up: listed here so they can be turned back on.
    const muted = Object.entries(s.mute || {}).filter(([kind]) => alertMuted(kind));
    if (muted.length) {
      body.append(section('Muted pop-ups'));
      for (const [kind, until] of muted) {
        body.append(h('div.muteRow', null, h('span', null, alertName(kind) + ' pop-ups: ' + (until ? 'muted until ' + new Date(until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'muted until turned back on')),
          h('button.pill.small', { onclick: () => { alertMute(kind, null); drawer(); } }, 'Turn back on')));
      }
    }
    const hold = holding();
    if (hold) body.append(section('Held pop-ups'), h('div.muteRow', null, h('span', null, 'Pop-ups wait until ' + holdUntil(hold.until)), h('button.pill.small', { onclick: () => { holdEnd(); drawer(); } }, 'Show them again')));
    body.append(section('For every alert'));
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

    // Apps in the Add screen's order; anything unknown last.
    const order = CATALOG_SECTIONS.map((g) => g[0]);
    const rank = (app) => (order.includes(app) ? order.indexOf(app) : app === 'Other alerts' ? 1e4 : 9e3);
    const apps = [...new Set(SOUND_KINDS.map(soundApp))].sort((a, b) => rank(a) - rank(b));
    const shown = soundsAll || !apps.includes(focus) ? apps : [focus];
    if (shown.length < apps.length) body.append(h('div.field.wide', null, h('div.chips', null,
      h('button', { onclick: () => { soundsAll = true; drawer(); } }, icon('apps'), 'Show all ' + apps.length + ' apps'))));
    const grid = h('div.field.wide.soundApps');
    body.append(grid);
    for (const app of shown) {
      const block = h('div.soundApp', null, h('div.soundAppHead', null, h('b', null, app)));
      for (const entry of SOUND_KINDS.filter((k) => soundApp(k) === app)) {
        const [kind, label] = entry;
        const parts = kind === 'sports' ? SPORT_MOMENTS : SOUND_PARTS[kind];
        // A kind split into parts shows only its parts (each falls back to the kind's own sound), except Sports,
        // whose moments are a few of its many alerts.
        if (!parts || kind === 'sports') block.append(soundRow(s, label, kind, SOUND_DEFAULTS[kind] || '', undefined, SOUND_SUGGEST[kind]));
        if (kind === 'sports') block.append(h('small.soundHint', null, 'Sports tiles with "Play a sound with alerts" ticked use a chime until you choose a sound here. Your side means a team or player you follow; goals include touchdowns, runs and birdies.'));
        for (const [part, partLabel] of parts || [])
          block.append(kind === 'sports' ? soundRow(s, partLabel, 'sport_' + part, s.sports || '', 'Same as above')
            : soundRow(s, partLabel, kind + '_' + part, s[kind] || SOUND_DEFAULTS[kind + '_' + part] || SOUND_DEFAULTS[kind] || '',
              undefined, SOUND_SUGGEST[kind + '_' + part] || SOUND_SUGGEST[kind]));
      }
      if (app === 'Everyday') block.append(h('small.soundHint', null, 'Sticky-note reminders keep their own chime (set in a notes tile), but follow the switch, speaker and volume above.'));
      grid.append(block);
    }

    // Every sound, grouped, each with its own play button (at the volume and on the speaker above), to find one to pick.
    body.append(section('Hear every sound', 'Plays on this PC at the volume and on the speaker above.'));
    body.append(h('div.field.wide.soundLibrary', null, SOUND_GROUPS.map((group) => h('div.soundGroup', null, h('b', null, group),
      h('div.chips', null, SOUND_CHOICES.filter((c) => c[2] === group).map(([id, name]) =>
        h('button', { 'aria-label': 'Play ' + name, onclick: () => playSound(id, 'test:' + Date.now(), true) }, icon('play'), name)))))));
  });
}

// One alert: on/off, its sound and Test. key is where it is saved in S.config.sounds; inherit is what it plays
// while nothing is saved there; same names that choice when it is offered in the list (Sports moments); first is the
// sound offered before any is chosen (chime if not given).
// Off saves 'off' and remembers the sound in sounds.last, so turning it on again brings it back.
function soundRow(s, label, key, inherit, same, first) {
  const own = s[key], live = (x) => x && x !== 'off';
  const isOn = own ? own !== 'off' : live(inherit);
  const last = (s.last || {})[key];
  const pick = live(own) ? own : same ? '' : last || (live(inherit) ? inherit : first || 'chime');
  const remember = (v) => { s.last = { ...(s.last || {}), [key]: v }; };
  const forget = () => { if (s.last) { delete s.last[key]; if (!Object.keys(s.last).length) delete s.last; } };
  const options = (list) => list.map(([id, name]) => h('option', { value: id, selected: id === pick }, name));
  const toggle = h('input', { type: 'checkbox', checked: isOn, 'aria-label': label + ' on', onchange: (e) => {
    if (!e.target.checked) { if (live(own)) remember(own); s[key] = 'off'; }
    else if (last) { s[key] = last; forget(); }
    else if (live(inherit)) delete s[key];
    else s[key] = live(pick) ? pick : first || 'chime';
    commit(); drawer();
  } });
  const choose = h('select', { 'aria-label': label + ' sound', onchange: (e) => {
    if (e.target.value) s[key] = e.target.value; else delete s[key];
    forget();
    commit(); drawer();
  } }, [...options(same ? [['', same]] : []),
    ...SOUND_GROUPS.map((g) => h('optgroup', { label: g }, options(SOUND_CHOICES.filter((c) => c[2] === g))))]);
  const test = h('button', { onclick: () => playSound(live(pick) ? pick : live(inherit) ? inherit : first || 'chime', 'test:' + Date.now(), true) }, icon('play'), 'Test');
  // Also show it on the Centerpiece keyboard's screen (needs the keyboard overlay on); off by default
  const flash = h('label.soundFlash', { title: 'Show a brief alert on the Centerpiece keyboard screen' }, h('input', { type: 'checkbox', checked: !!(s.flash || {})[key],
    'aria-label': label + ' on the keyboard', onchange: (e) => {
      s.flash = { ...(s.flash || {}) };
      if (e.target.checked) s.flash[key] = true; else delete s.flash[key];
      if (!Object.keys(s.flash).length) delete s.flash;
      commit();
    } }), h('span', null, 'Keyboard'));
  return h('div.alertRow' + (isOn ? '' : '.off'), null, h('label.soundOn', null, toggle, h('span', null, label)), choose, test, flash);
}

function openPanels() {
  openDrawer('Panels', (body) => {
    const names = Object.keys(S.config.panels);
    const go = (name) => { S.panel = name; S.folder = null; S.selected = null; layout(); drawer(); };
    const size = { value: panel().w + 'x' + panel().h };
    body.append(
      h('p', null, 'Each widget on your Edge shows the panel named in its iCUE settings. Use different names for different layouts.'),
      h('p.sub', null, 'Showing a panel without iCUE, on the Edge or another screen? Turn off iCUE\'s own dashboard on the Edge, or close iCUE, so it is not running underneath.'),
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
        .concat(SLOTS.some(([w, h2]) => w === panel().w && h2 === panel().h) ? [] : [[panel().w + 'x' + panel().h, 'Its own screen (' + Math.round(panel().w / CELL) + ' x ' + Math.round(panel().h / CELL) + ' cells)']])], () => { [panel().w, panel().h] = size.value.split('x').map(Number); delete panel().fit; delete panel().fitted; S.folder = null; commit(); }),
      // Bigger cells on a small screen (core.js applyFit): the screen showing this panel takes it up, and tiles that no
      // longer fit move to new pages.
      h('div.field.wide', null, h('span', null, 'Cell size'),
        h('p.sub', null, panel().fit ? 'Sized to the screen that shows this panel, so buttons stay finger-sized. Tiles that did not fit moved to new pages, and stay there if you go back to the usual size.'
          : 'On a small screen, such as 1920 x 480 or 1280 x 400, fitting gives bigger cells so buttons stay finger-sized. Tiles that no longer fit move to new pages.'),
        h('div.chips', null, h('button', { onclick: () => {
          if (panel().fit) delete panel().fit; else panel().fit = true;
          S.folder = null;
          if (inWidget && applyFit()) layout(); // on the Edge, this screen is the one that shows it
          commit();
          drawer();
        } }, panel().fit ? 'Use the usual size' : 'Fit to this screen'))),
      h('div.field.wide', null, h('div.chips', null,
        h('button', { onclick: () => { panel().tiles = defaultTiles(gridSize()); S.folder = null; commit(); } }, 'Start again with the suggested layout'),
        names.length > 1 && h('button', { onclick: () => { delete S.config.panels[S.panel]; S.panel = Object.keys(S.config.panels)[0]; commit(); go(S.panel); } }, 'Remove this panel'))));
    if (window.RoundScreen) body.append(...RoundScreen.editorSection()); // round.js: round cooler screens
  });
}

/* ---------- Pages ---------- */

function openPages() {
  openDrawer('Pages', (body) => {
    const count = pageCount(), here = S.page;
    const onPage = (i) => panel().tiles.filter((t) => !t.parent && !t.bar && (t.page || 0) === i);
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
    const loop = { value: panel().loop !== false };
    body.append(field(loop, ['value', 'Loop: swiping on from the last page comes back to the first, and the other way', 'check'], () => { if (loop.value) delete panel().loop; else panel().loop = false; commit(); }));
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
      section('Save the layout as it is now'), h('div.field.wide', null, h('div.chips.backupSave', null, name,
        h('button', { onclick: async () => { const r = await backupCall({ save: name.value.trim() }); if (r) toast('Saved ' + r.made.replace(/\.json$/, '')); } }, icon('download'), 'Save backup'),
        h('button', { onclick: () => backupCall({ open: true }) }, icon('folder'), 'Open backups folder on PC'))),
      section('Layout packs', 'Share your layout with nothing private in it'), h('div.field.wide', null, h('div.chips', null,
        h('button', { onclick: packExportSheet }, icon('download'), 'Export pack'),
        h('button', { onclick: packImportSheet }, icon('upload'), 'Import pack'))),
      !inWidget && section('Files'), !inWidget && h('div.field.wide', null, h('div.chips', null,
        h('button', { onclick: downloadLayout }, icon('download'), 'Download a copy'),
        h('button', { onclick: () => file.click() }, icon('upload'), 'Restore from a file'), file)));
    if (!backups) return body.append(h('p', null, 'Loading backups...'));
    if (!backups.list.length) return body.append(h('p', null, 'No backups yet.'));
    body.append(section('Saved backups', 'In ' + backups.folder), h('div.field.wide', null,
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
  const a = h('a', { href: URL.createObjectURL(blob), download: 'TileDock layout ' + new Date().toISOString().slice(0, 10) + '.json' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// Connections: an overview and a guided page per service, on the PC and on the Edge (connections.js).

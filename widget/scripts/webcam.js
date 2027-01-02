// Insta360 Link webcam: pan, tilt and zoom, saved positions, its AI modes and picture settings (companion\Webcam.cs).
// It is only moved while an app is using its picture: asleep, it takes some of a move and not the rest.
//
// S.config.webcam = { spots: [{ id, name, pan, tilt, zoom }], flip: true when its picture is mirrored, so left and right are swapped }

Object.assign(ICONS, { zoom: 0xE71E, contrast: 0xE7A1, up: 0xE70E, left: 0xE76B, right: 0xE76C, centre: 0xE81D });

const WEBCAM_MODES = [['normal', 'Normal', 'video'], ['tracking', 'Tracking', 'person'], ['whiteboard', 'Whiteboard', 'edit'], ['overhead', 'Overhead', 'down'], ['deskview', 'DeskView', 'screen']];
const webcamNow = (d) => { const w = (d || S.data).webcam; return w && w.present && w.awake ? w : null; };
const webcamMode = (w) => (WEBCAM_MODES.find((m) => m[0] === w.mode) || WEBCAM_MODES[0])[1];
// [a few words, the whole line]
function webcamSaid(d) {
  const w = (d || S.data).webcam;
  if (w === undefined) return ['Checking...', ''];
  if (!w || w.error) return ['Not available', 'The webcam could not be read just now. Trying again.'];
  if (!w.present) return ['Not connected', 'Plug in an Insta360 Link to control it here.'];
  if (!w.awake) return ['Off', 'It wakes when an app uses its picture, such as Discord or OBS. Then you can move it from here.'];
  if (w.looking) return ['Nobody in view', 'Tracking starts when it sees a person.'];
  return [w.mode === 'normal' ? 'On' : webcamMode(w), ''];
}
async function webcamDo(action, args) {
  const now = await act('webcam', action, args);
  if (now) S.data = { ...S.data, webcam: now };
  return now;
}

/* ---------- Saved positions ---------- */

const webcamSpots = () => (S.config && S.config.webcam && S.config.webcam.spots) || [];
const webcamPlace = () => { const w = webcamNow(); return w && [w.pan, w.tilt, w.zoom].every((v) => typeof v === 'number') ? { pan: w.pan, tilt: w.tilt, zoom: w.zoom } : null; };
const webcamAt = (x) => { const p = webcamPlace(); return !!p && Math.abs(p.pan - x.pan) < 3 && Math.abs(p.tilt - x.tilt) < 3 && Math.abs(p.zoom - x.zoom) < 3; };
const webcamNoPlace = () => toast(webcamNow() ? 'Choose Normal first: in this mode the webcam moves itself.' : 'Turn the webcam on first, in an app that uses it.');
function webcamSave(name) {
  const place = webcamPlace();
  if (!place) { webcamNoPlace(); return null; }
  const list = [...webcamSpots()];
  let n = list.length + 1;
  while (list.some((x) => x.name === 'Position ' + n)) n++;
  const spot = { id: newId(), name: (name || '').trim().slice(0, 30) || 'Position ' + n, ...place };
  S.config.webcam = { ...S.config.webcam, spots: [...list, spot] };
  save();
  return spot;
}
function webcamGo(id) {
  const x = webcamSpots().find((s) => s.id === id);
  return x ? webcamDo('go', { pan: x.pan, tilt: x.tilt, zoom: x.zoom }) : toast('That position is no longer saved.');
}
PANEL_STEPS.webcam = (a) => webcamGo(a.id); // for buttons and the quick menu; never by itself (happens.js mayAlone)
const webcamControls = () => webcamSpots().map((x) => ['Webcam position: ' + x.name, 'panel.webcam', { id: x.id }]);
CONTROLS_EXTRA.push(['Webcam: recentre', 'webcam.centre', {}], ...WEBCAM_MODES.map(([id, name]) => ['Webcam: ' + name.toLowerCase().replace('deskview', 'DeskView') + (id === 'normal' ? ' mode, AI off' : ''), 'webcam.mode', { value: id }]));

/* ---------- The pieces the tile and the page share: each has show(w), w being null while it cannot be moved ---------- */

// One step per tap; held, it keeps going, each step after the last one was taken.
function webcamPad() {
  const arrow = (name, label, pan, tilt) => {
    const step = () => webcamDo('step', { pan: S.config.webcam && S.config.webcam.flip ? -pan : pan, tilt });
    const b = press(name, label, (e) => { if (!e.detail) step(); }); // detail 0: the Enter or Space key
    let held = 0;
    b.addEventListener('pointerdown', async (e) => {
      if (e.button > 0 || (S.editing && !b.closest('#sheet'))) return;
      const mine = held = e.pointerId + 1;
      for (let wait = 350; held === mine && b.isConnected; wait = 120) {
        if (!await step()) return;
        await new Promise((done) => setTimeout(done, wait));
      }
    });
    for (const over of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(over, () => { held = 0; });
    return b;
  };
  const all = [arrow('up', 'Tilt up', 0, 4), arrow('left', 'Turn left', -6, 0), press('centre', 'Recentre', () => webcamDo('centre')), arrow('right', 'Turn right', 6, 0), arrow('down', 'Tilt down', 0, -4)];
  const node = h('div.wcPad', null, all);
  node.show = (w) => all.forEach((b) => { b.disabled = !w; });
  return node;
}
const webcamZoomNow = (w) => (w && typeof w.zoom === 'number' ? Math.round((w.zoom - 100) / 3) : undefined);
function webcamBar(label, ico, put) {
  const bar = msiSlider(label, ico, put), show = bar.show, input = bar.querySelector('input');
  bar.show = (v) => { input.disabled = v === undefined; bar.classList.toggle('wcOff', input.disabled); show(v); };
  return bar;
}
function webcamZoom() {
  const bar = webcamBar('Zoom', 'zoom', (v) => webcamDo('go', { zoom: 100 + v * 3 })), show = bar.show;
  bar.show = (w) => show(webcamZoomNow(w));
  return bar;
}
function webcamModeRow() {
  const all = WEBCAM_MODES.map(([id, name, ico]) => [id, h('button', { onclick: () => webcamDo('mode', { value: id }) }, icon(ico), h('span', null, name))]);
  const node = h('div.wcModes', null, all.map((x) => x[1]));
  node.show = (w) => all.forEach(([id, b]) => { b.disabled = !w; b.classList.toggle('on', !!w && w.mode === id); b.setAttribute('aria-pressed', String(!!w && w.mode === id)); });
  return node;
}
function webcamSpotRow() {
  const node = h('div.wcSpots');
  let drawn = '', all = [];
  node.show = (w) => {
    const key = JSON.stringify(webcamSpots());
    if (key !== drawn) {
      drawn = key;
      all = webcamSpots().map((x) => [x, h('button', { onclick: () => webcamGo(x.id) }, h('span', null, x.name))]);
      node.replaceChildren(...all.map((x) => x[1]), h('button.wcAdd', { 'aria-label': 'Save this position', onclick: () => { const x = webcamSave(''); if (x) toast(x.name + ' saved. Rename it on the webcam page.'); } }, icon('add'), h('span', null, all.length ? 'Save' : 'Save this position')));
    }
    all.forEach(([x, b]) => { b.disabled = !w; b.classList.toggle('on', !!w && webcamAt(x)); });
  };
  return node;
}

/* ---------- The full page ---------- */

const WEBCAM_PICTURE = [['brightness', 'Brightness', 'brightness'], ['contrast', 'Contrast', 'contrast'], ['saturation', 'Colour', 'palette'], ['sharpness', 'Sharpness', 'star'], ['warmth', 'White balance', 'weather'], ['focus', 'Focus', 'centre']];
function webcamPage() {
  return sheetPage('Webcam', [], (box) => {
    const said = h('span.sub'), line = h('p.nlNote'), pad = webcamPad(), zoom = webcamZoom(), modes = webcamModeRow();
    const name = h('input', { type: 'text', maxlength: 30, placeholder: 'Name, such as Desk', 'aria-label': 'Name for this position' }), list = h('div.wcList');
    const keep = h('button.pill', { onclick: () => { const x = webcamSave(name.value); if (x) { name.value = ''; toast(x.name + ' saved.'); } } }, icon('add'), 'Save where it points now');
    const flip = h('button.pill.quiet', { onclick: () => { S.config.webcam = { ...S.config.webcam, flip: !(S.config.webcam || {}).flip }; save(); } }, icon('swap'), 'Swap left and right');
    let drawn = '', gos = [];
    const spots = (w) => {
      const key = JSON.stringify(webcamSpots());
      if (key !== drawn && !list.contains(document.activeElement)) {
        drawn = key; gos = [];
        list.replaceChildren(...webcamSpots().map((x) => {
          const go = press('play', 'Go to ' + x.name, () => webcamGo(x.id));
          const change = (to) => { S.config.webcam = { ...S.config.webcam, spots: webcamSpots().flatMap((s) => (s.id !== x.id ? [s] : to ? [{ ...s, ...to }] : [])) }; save(); document.activeElement.blur(); };
          gos.push([x, go]);
          return h('div.wcSpot', null, go, h('input', { type: 'text', maxlength: 30, value: x.name, 'aria-label': 'Name of this position', onchange: (e) => change({ name: e.target.value.trim() || x.name }) }),
            twoTap('.pill.quiet', 'check', 'Update', () => { const p = webcamPlace(); if (!p) return webcamNoPlace(); change(p); toast(x.name + ' now points here.'); }), twoTap('.pill.quiet', 'trash', 'Delete', () => change(null)));
        }));
      }
      gos.forEach(([x, b]) => { b.disabled = !w; b.classList.toggle('on', !!w && webcamAt(x)); });
      keep.disabled = !w;
    };
    const bars = WEBCAM_PICTURE.map(([what, label, ico]) => {
      const put = (args) => webcamDo('picture', { what, ...args }), from = (p) => (p.value - p.min) / (p.max - p.min) * 100;
      const bar = webcamBar(label, ico, (v) => { const p = (webcamNow() || {})[what]; if (p) put({ value: Math.round(p.min + (p.max - p.min) * v / 100) }); });
      const auto = ['warmth', 'focus'].includes(what) ? h('button.pill.quiet', { 'aria-label': label + ': automatic', onclick: () => { const p = (webcamNow() || {})[what]; if (p) put({ value: p.value, auto: !p.auto }); } }, 'Auto') : null;
      return [what, (w) => { const p = w && w[what]; bar.show(p ? Math.round(from(p)) : undefined); if (auto) { auto.disabled = !p; auto.classList.toggle('on', !!p && p.auto); auto.setAttribute('aria-pressed', String(!!p && p.auto)); } }, h('div.wcBar', null, bar, auto)];
    });
    box.append(h('div.pgCol', null, pgCard('Move', said, line, pad, zoom, flip), pgCard('AI modes', '', modes, h('p.nlNote', null, 'Tracking follows a person, so someone has to be in view. Moving it by hand ends the mode.'))),
      h('div.pgCol', null, pgCard('Saved positions', '', h('div.wcSave', null, name, keep), list, h('p.nlNote', null, 'Your own buttons and the quick menu can go to these too.'))),
      h('div.pgCol', null, pgCard('Picture', '', ...bars.map((b) => b[2]), twoTap('.pill.quiet', 'restart', 'Back to usual', async () => {
        for (const what of ['brightness', 'contrast', 'saturation', 'sharpness']) if (!await webcamDo('picture', { what, value: 50 })) return;
        for (const what of ['warmth', 'focus']) { const p = (webcamNow() || {})[what]; if (p) await webcamDo('picture', { what, value: p.value, auto: true }); }
      }))));
    return () => {
      const w = webcamNow(), [short, long] = webcamSaid();
      setText(said, short); setText(line, long); line.hidden = !long;
      for (const x of [pad, zoom, modes]) x.show(w);
      const swapped = !!(S.config.webcam || {}).flip; flip.classList.toggle('on', swapped); flip.setAttribute('aria-pressed', String(swapped));
      spots(w); bars.forEach((b) => b[1](w));
    };
  });
}
MENU_NEEDS.webcam = ['webcam'];
MENU_HINTS.webcam = 'Move it, positions, picture';
menus.webcam = ['Webcam', 'video', webcamPage];
TOGGLES.webcamTracking = ['Webcam tracking', 'person', 'person', (d) => { const w = webcamNow(d); return w ? w.mode === 'tracking' : undefined; }, (on) => webcamDo('mode', { value: on ? 'tracking' : 'normal' }), () => menus.webcam[2]()];

/* ---------- Pop-ups: it came on, or was left on ---------- */

ALERT_NAMES.webcam = 'Webcam';
SOUND_KINDS.push(['webcam', 'Webcam comes on or is left on', 'Webcam']);
SOUND_SUGGEST.webcam = 'onair';
const webcamTiles = () => tilesOfType('webcam').filter((t) => t.onPopup || Number(t.leftAt) > 0);
keepService('webcam', () => webcamTiles().length > 0);
const webcamSeen = { on: null, since: 0, told: false }; // on is null until the first reading, so opening the panel is not news
function checkWebcam() {
  const tiles = webcamTiles(), w = S.data.webcam;
  if (!tiles.length || !w || w.error) return;
  const on = !!(w.present && w.awake), was = webcamSeen.on;
  const tell = (word, line, key) => { devAlert({ kind: 'webcam', mark: '\u{1F4F7}', word, line, color: '#e0442e', tap: () => menus.webcam[2]() }); alertSound('webcam', key + ':' + Date.now()); };
  if (on !== was) Object.assign(webcamSeen, { on, since: Date.now(), told: false });
  if (on && was === false && tiles.some((t) => t.onPopup)) tell('WEBCAM ON', 'An app is using your webcam', 'on');
  const after = Math.min(...tiles.map((t) => Number(t.leftAt)).filter((n) => n > 0)) * 60000;
  if (on && !webcamSeen.told && Date.now() - webcamSeen.since >= after) { webcamSeen.told = true; tell('WEBCAM STILL ON', 'For ' + Math.round(after / 60000) + ' minutes now', 'left'); }
}
setInterval(() => { if (S.config) safely(checkWebcam); }, 2000);

/* ---------- The tile ---------- */

TYPES.webcam = {
  fields: [['label', 'Title', 'text'], ['onPopup', 'Pop-up when the webcam comes on', 'check'], ['leftAt', 'Pop-up when it has been on for this many minutes (empty: never)', 'number']],
  compact: { label: 'Webcam', icon: 'video', when: (s) => s.w < 4 || s.h < 3, summary: (d) => webcamSaid(d)[0] },
  build(t, node, spot) {
    node.classList.add('webcam');
    const wide = spot.w >= 6, all = wide && (spot.w >= 9 || spot.h >= 6);
    const title = h('b'), status = h('span.sub'), why = h('p.wcWhy');
    const pad = webcamPad(), zoom = spot.h >= 4 || wide ? webcamZoom() : null, spots = wide || spot.h >= 6 ? webcamSpotRow() : null, modes = all ? webcamModeRow() : null;
    const parts = [pad, zoom, spots, modes].filter(Boolean);
    node.append(h('div.top', null, icon('video'), title, status, press('more', 'Webcam page', () => menus.webcam[2]())), why,
      wide ? h('div.wcBody.wide', null, pad, vScroll(h('div.wcSide', null, zoom, spots, modes))) : h('div.wcBody', null, pad, zoom, spots));
    return (d) => {
      const w = webcamNow(d), [short, long] = webcamSaid(d);
      setText(title, t.label || 'Webcam'); setText(status, short); setText(why, long);
      why.hidden = !long || !!w; // with the webcam on, the few words say enough
      node.classList.toggle('wcAway', !w);
      parts.forEach((x) => x.show(w));
    };
  }
};
CATALOG_GROUPS.push(['Webcam', 'Needs an Insta360 Link webcam']);
CATALOG.push(
  ['Webcam', 'Webcam', 'video', { type: 'webcam', w: 6, h: 4, onPopup: true }],
  ['Webcam', 'Webcam with its AI modes', 'video', { type: 'webcam', w: 9, h: 4, onPopup: true }],
  ['Webcam', 'Webcam page', 'video', { type: 'menu', what: 'webcam', w: 2, h: 2 }],
  ['Webcam', 'Webcam tracking', 'person', { type: 'toggle', what: 'webcamTracking', w: 2, h: 2 }],
  ['Webcam', 'Webcam zoom', 'zoom', { type: 'fader', source: 'webcamZoom', w: 2, h: 4 }]);

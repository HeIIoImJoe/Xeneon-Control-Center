// Puffco Peak and Proxy: battery, state, heater temperature, heat profiles, stealth, lantern and lights.
// Each device is paired with this PC once, from here; after that the companion connects by itself.
// Extra profiles live on this PC and run as the device's "temporary" profile, so the four on the device stay as they are.

const puffNow = (d) => (d || S.data).puffco || null;
const puffDevice = (d) => { const p = puffNow(d); return p && p.device ? p.device : null; };
const puffTemp = (c, t) => (c === null || c === undefined ? '-' : t && t.fahrenheit ? Math.round(c * 9 / 5 + 32) + '°F' : Math.round(c) + '°C');
const puffTime = (s) => { s = Math.max(0, Math.round(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
// Sheets follow the tiles: °F when a Puffco tile on this panel shows °F.
// Every Puffco tap goes through here: it keeps the device connected for three minutes after (see checkPuffco).
let puffUsedAt = 0;
const puffAct = (action, args) => { puffUsedAt = Date.now(); return act('puffco', action, args); };
const puffUnits = () => ({ fahrenheit: tilesOfType('puffco').some((t) => t.fahrenheit) });
const PUFF_TEMP = [204.4, 340], PUFF_TIME = [15, 120]; // puffco.app's limits: 400-644 °F, 15-120 seconds

// A button that needs a second tap within four seconds (anything that starts or stops heating).
function puffConfirm(button, label, armedLabel, run) {
  let armed = 0;
  button.onclick = async () => {
    if (Date.now() - armed > 4000) {
      armed = Date.now();
      button.classList.add('armed');
      setText(button.lastChild, armedLabel);
      setTimeout(() => { if (Date.now() - armed >= 4000) { button.classList.remove('armed'); setText(button.lastChild, label()); } }, 4100);
      return;
    }
    armed = 0;
    button.classList.remove('armed');
    try { await run(); } catch (e) { toast(e.message || 'Puffco did not answer'); }
  };
}

// The saved lights that fit the connected model (a plain colour fits both).
function puffFits(p, x) {
  const proxy = x && x.product === 'Proxy';
  return ((p && p.presets) || []).filter((l) => (proxy ? l.proxy : l.peak));
}

// Colour, saved light, or (when editing) leave it as it is. choice: { color, light }.
function puffLightChoice(choice, keepLabel) {
  const p = puffNow(), x = puffDevice();
  const wrap = h('div.nlField', null, h('span', null, 'Light'));
  const draw = () => {
    const keep = keepLabel ? h('button.pill' + (!choice.color && !choice.light ? '' : '.quiet'), { onclick: () => { choice.color = ''; choice.light = ''; draw(); } }, keepLabel) : null;
    const picker = colourPicker(() => choice.color, (c) => { choice.color = c; choice.light = ''; draw(); });
    picker.update();
    const saved = puffFits(p, x).map((l) => h('button.pill' + (choice.light === l.id ? '' : '.quiet'), { onclick: () => { choice.light = l.id; choice.color = ''; draw(); } }, icon('light'), l.name));
    wrap.replaceChildren(h('span', null, 'Light'), keep, picker.node, saved.length ? h('div.nlRow', null, ...saved) : null);
  };
  draw();
  return wrap;
}

// A temperature and a time, with steps big enough to hit on a touch screen.
function puffStepper(label, value, range, step, show, set) {
  const out = h('b');
  const input = h('input', { type: 'range', min: range[0], max: range[1], step: 'any', value });
  const put = (v) => { v = Math.max(range[0], Math.min(range[1], v)); input.value = v; set(v); setText(out, show(v)); };
  input.oninput = () => put(Number(input.value));
  put(value);
  return h('div.nlField.puffStep', null, h('span', null, label, ' ', out),
    h('div.nlRow', null, h('button.round', { 'aria-label': 'Less', onclick: () => put(Number(input.value) - step) }, icon('remove')), input,
      h('button.round', { 'aria-label': 'More', onclick: () => put(Number(input.value) + step) }, icon('add'))));
}

// Edits a profile: one of the device's four (index) or one of the extras on this PC (custom).
function puffEditor(o) {
  const u = puffUnits();
  const pop = popup(o.title);
  pop.body.classList.add('nlBody');
  const v = { name: o.name || '', temp: o.temp || 232, time: o.time || 45, color: '', light: o.light || '' };
  if (o.custom) v.color = o.color || '';
  const name = h('input', { type: 'text', value: v.name, maxLength: 31, placeholder: 'Name', 'aria-label': 'Name' });
  const stepTemp = u.fahrenheit ? 5 / 1.8 : 5;
  pop.body.append(
    h('label.nlField', null, h('span', null, 'Name'), name),
    puffStepper('Temperature', v.temp, PUFF_TEMP, stepTemp, (c) => puffTemp(c, u), (c) => { v.temp = c; }),
    puffStepper('Time', v.time, PUFF_TIME, 5, puffTime, (s) => { v.time = Math.round(s); }),
    puffLightChoice(v, o.custom ? 'No light of its own' : 'Keep its light'),
    h('div.nlRow', null, h('button.pill', { onclick: async () => {
      const args = { name: name.value.trim(), temp: v.temp, time: v.time, color: v.color, light: v.light };
      if (!args.name) return toast('Give it a name first.');
      const r = o.custom ? await puffAct('saveCustom', Object.assign({ id: o.id || '' }, args)) : await puffAct('editProfile', Object.assign({ index: o.index }, args));
      if (r !== undefined) { toast('Saved ' + args.name); pop.close(); }
    } }, icon('check'), 'Save'),
    o.note ? h('span.sub', null, o.note) : null));
}

function puffLightPopup(target, label) {
  const pop = popup(label);
  pop.body.classList.add('nlBody');
  const choice = { color: '', light: '' };
  pop.body.append(puffLightChoice(choice), h('div.nlRow', null, h('button.pill', { onclick: async () => {
    if (!choice.color && !choice.light) return toast('Pick a colour or a saved light.');
    if (await puffAct('light', { target, color: choice.color, light: choice.light }) !== undefined) { toast(label + ' set'); pop.close(); }
  } }, icon('check'), 'Use this')));
}

function puffBrightness(x) {
  const pop = popup('Brightness');
  pop.body.classList.add('nlBody');
  let value = x.brightness || 100;
  pop.body.append(puffStepper('Brightness', value, [15, 100], 5, (n) => Math.round(n) + '%', (n) => { value = n; }),
    h('div.nlRow', null, h('button.pill', { onclick: async () => { if (await puffAct('brightness', { value }) !== undefined) pop.close(); } }, icon('check'), 'Set')));
}

// Keeps a copy of one of the device's lights (a mood made in Puffco's app, say) to use anywhere later.
function puffSaveLight(target, suggested) {
  const pop = popup('Save this light');
  pop.body.classList.add('nlBody');
  const name = h('input', { type: 'text', value: suggested, maxLength: 40, 'aria-label': 'Name' });
  pop.body.append(h('label.nlField', null, h('span', null, 'Name'), name), h('div.nlRow', null, h('button.pill', { onclick: async () => {
    if (!name.value.trim()) return toast('Give it a name first.');
    if (await puffAct('saveLight', { target, name: name.value.trim() }) !== undefined) { toast('Saved'); pop.close(); }
  } }, icon('check'), 'Save')));
}

function puffTargets(x) {
  return [['lantern', 'Lantern']].concat((x.profiles || []).map((f, i) => [String(i), f.name || 'Profile ' + (i + 1)]));
}

// What to do with one extra profile.
function puffCustomSheet(c) {
  return openSheet(c.name, async () => {
    c = ((puffNow() || {}).custom || []).find((k) => k.id === c.id) || c; // fresh after a pin or an edit
    const x = puffDevice(), u = puffUnits();
    return [
      { heading: puffTemp(c.temp, u) + ' · ' + puffTime(c.time), note: 'Runs without changing the four profiles on the device.' },
      x ? { title: 'Heat up now', sub: 'Starts heating ' + (x.name || x.product), icon: 'bolt', confirm: true, tap: () => puffAct('runCustom', { id: c.id }) }
        : { title: 'Connect a Puffco to run it', icon: 'bluetooth' },
      c.pin ? { title: 'Unpin from the tile', sub: 'Stays here in the list', icon: 'pin', tap: () => puffAct('pinCustom', { id: c.id, on: false }) }
        : { title: 'Pin to the tile', sub: 'Shows next to the four on the device', icon: 'pin', tap: () => puffAct('pinCustom', { id: c.id, on: true }) },
      c.pin > 1 ? { title: 'Move earlier on the tile', icon: 'layers', tap: () => puffAct('movePin', { id: c.id, dir: -1 }) } : null,
      c.pin && c.pin < puffPinned().length ? { title: 'Move later on the tile', icon: 'layers', tap: () => puffAct('movePin', { id: c.id, dir: 1 }) } : null,
      { title: 'Edit', icon: 'edit', tap: () => puffEditor({ title: 'Edit ' + c.name, custom: true, id: c.id, name: c.name, temp: c.temp, time: c.time, color: c.color, light: c.light }) },
      { title: 'Delete', sub: 'Only from this PC', icon: 'trash', confirm: true, tap: () => puffAct('deleteCustom', { id: c.id }) }
    ].filter(Boolean);
  }, true);
}

function puffPresetSheet(l) {
  return openSheet(l.name, async () => {
    const x = puffDevice();
    const fits = x && puffFits(puffNow(), x).some((f) => f.id === l.id);
    const rows = [{ heading: 'Use it for', note: fits ? '' : 'Saved from the other model, so it cannot go on this one.' }];
    if (x && fits) puffTargets(x).forEach(([target, label]) => rows.push({ title: label, icon: 'light', tap: () => puffAct('light', { target, light: l.id }) }));
    rows.push({ heading: 'Saved light' });
    if (l.mode) rows.push({ title: 'Edit this mood', icon: 'edit', tap: () => puffMoodMaker(l) });
    rows.push({ title: 'Delete', sub: 'Only from this PC', icon: 'trash', confirm: true, tap: () => puffAct('deletePreset', { id: l.id }) });
    return rows;
  }, true);
}

// The other paired device to switch to (Peak <-> Proxy), or null with only one paired.
function puffOther(p) {
  const paired = ((p || puffNow() || {}).devices || []).filter((d) => d.paired);
  if (paired.length < 2) return null;
  return paired.find((d) => !d.active) || null;
}
const puffSwitch = (d) => { toast('Switching to ' + (d.name || d.product) + '...'); return puffAct('use', { address: d.address }); };

// Extra profiles pinned to the tile, in their order.
const puffPinned = (p) => ((p || puffNow() || {}).custom || []).filter((c) => c.pin > 0).sort((a, b) => a.pin - b.pin);

const PUFF_MOODS = [['fade', 'Fade', 'The whole light blends through your colours'], ['chase', 'Chase', 'Your colours run around the light'],
  ['spin', 'Spin', 'A beam sweeping round, like a lighthouse'], ['pulse', 'Pulse', 'One colour breathing in and out'],
  ['strobe', 'Strobe', 'Each colour flashes on and off'], ['haze', 'Haze', 'Your colours melted together across the light, drifting slowly'], ['rainbow', 'Rainbow', 'Every colour, blending']];
const PUFF_RAINBOW = ['#ff0000', '#ffaa00', '#00ff00', '#00c8ff', '#3c00ff', '#ff00c8'];
const puffMany = (mode) => mode === 'fade' || mode === 'spin' || mode === 'chase' || mode === 'strobe' || mode === 'haze';

// Makes (or edits) a mood of the panel's own: a pattern, up to six colours and a tempo. Saved like any light.
function puffMoodMaker(l) {
  const pop = popup(l ? 'Edit ' + l.name : 'Make a mood');
  pop.body.classList.add('nlBody');
  const kept = ((l && l.colors) || []).filter(Boolean);
  const v = { mode: (l && l.mode) || 'fade', colors: kept.length ? kept : ['#ff3b30', '#5e5ce6'], tempo: (l && l.tempo) || 0.35, reverse: !!(l && l.reverse), pick: '' };
  const name = h('input', { type: 'text', value: l ? l.name : '', maxLength: 40, placeholder: 'Name', 'aria-label': 'Name' });
  const modes = h('div.nlRow'), colours = h('div.nlField');
  const draw = () => {
    modes.replaceChildren(...PUFF_MOODS.map(([id, label]) => h('button.pill' + (v.mode === id ? '' : '.quiet'), { onclick: () => { v.mode = id; draw(); } }, label)));
    const many = puffMany(v.mode);
    const list = many ? v.colors : v.colors.slice(0, 1);
    const picker = colourPicker(() => v.pick, (c) => { if (many) { if (v.colors.length < 6) v.colors = v.colors.concat(c); } else v.colors = [c]; draw(); });
    picker.update();
    colours.replaceChildren(h('span', null, v.mode === 'rainbow' ? 'Colours: all of them' : many ? 'Colours (tap one to take it out, up to six)' : 'Colour'),
      v.mode === 'rainbow' ? null : h('div.nlRow', null, ...list.map((c, i) => h('button.pill.quiet', { style: { '--puff': c }, 'aria-label': 'Remove colour',
        onclick: () => { if (many && v.colors.length > 1) { v.colors = v.colors.filter((_, j) => j !== i); draw(); } } }, h('i.puffDot'), c))),
      v.mode === 'rainbow' ? null : picker.node,
      many ? h('div.nlRow', null, h('button.pill.quiet', { onclick: () => { v.colors = PUFF_RAINBOW.slice(); draw(); } }, icon('palette'), 'Rainbow colours'),
        v.mode === 'chase' || v.mode === 'haze' ? h('button.pill' + (v.reverse ? '' : '.quiet'), { onclick: () => { v.reverse = !v.reverse; draw(); } }, icon('undo'), v.reverse ? 'Other way: on' : 'Other way') : null) : null,
      h('span.sub', null, PUFF_MOODS.find((m) => m[0] === v.mode)[2]));
  };
  draw();
  pop.body.append(h('label.nlField', null, h('span', null, 'Name'), name), h('div.nlField', null, h('span', null, 'Pattern'), modes), colours,
    puffStepper('Speed', Math.round(v.tempo * 100), [10, 100], 10, (n) => Math.round(n) + '%', (n) => { v.tempo = n / 100; }),
    h('div.nlRow', null, h('button.pill', { onclick: async () => {
      const args = { id: l ? l.id : '', name: name.value.trim(), mode: v.mode, colors: puffMany(v.mode) ? v.colors : v.colors.slice(0, 1), tempo: v.tempo, reverse: (v.mode === 'chase' || v.mode === 'haze') && v.reverse };
      if (!args.name) return toast('Give it a name first.');
      const id = await puffAct('makeMood', args);
      if (id === undefined) return;
      pop.close();
      toast('Saved ' + args.name + '. Choose where it goes.');
      puffPresetSheet({ id, name: args.name, mode: args.mode, colors: args.colors, tempo: args.tempo, reverse: args.reverse, peak: true, proxy: true });
    } }, icon('check'), 'Save'), h('span.sub', null, 'Fits both the Peak and the Proxy.')));
}

function puffcoSheet() {
  puffUsedAt = Date.now();
  return openSheet('Puffco', async () => {
    const p = puffNow() || {}, x = puffDevice(), u = puffUnits();
    const rows = [];
    const other = puffOther(p);
    if (other) rows.push({ title: 'Switch to ' + (other.name || other.product), sub: other.product, icon: 'bluetooth', tap: () => puffSwitch(other) });
    if (x) {
      rows.push({ heading: 'Heat profiles on ' + (x.name || x.product), note: 'Tap one to change its name, heat, time or light.' });
      (x.profiles || []).forEach((f, i) => rows.push({ title: f.name || 'Profile ' + (i + 1), sub: puffTemp(f.temp, u) + ' · ' + puffTime(f.time) + (f.mood ? ' · mood light' : ''),
        color: f.color || undefined, icon: 'bolt', active: x.profile === i,
        tap: () => puffEditor({ title: 'Profile ' + (i + 1), index: i, name: f.name, temp: f.temp, time: f.time }) }));
    }
    rows.push({ heading: 'Extra profiles on this PC', note: 'As many as you like. They run without changing the four on the device.' });
    puffPinned(p).concat((p.custom || []).filter((c) => !(c.pin > 0))).forEach((c) => rows.push({ title: c.name,
      sub: puffTemp(c.temp, u) + ' · ' + puffTime(c.time) + (c.pin ? ' · on the tile' : ''), color: c.color || undefined, icon: c.pin ? 'pin' : 'bolt',
      active: x && x.running === c.id, stay: true, tap: () => puffCustomSheet(c) }));
    rows.push({ title: 'New profile', icon: 'add', tap: () => puffEditor({ title: 'New profile', custom: true }) });
    if (x) rows.push({ title: 'Copy one from the device', sub: 'Keeps its heat, time and light here', icon: 'copy', stay: true, tap: () => openSheet('Copy a profile', async () =>
      (x.profiles || []).map((f, i) => ({ title: f.name || 'Profile ' + (i + 1), icon: 'copy', tap: () => puffAct('copyProfile', { index: i }) })), true) });
    if (x) {
      rows.push({ heading: 'Lights' });
      rows.push({ title: 'Lantern light', sub: x.lanternMood ? 'A mood light' : x.lanternColor ? 'One colour' : 'Tap to choose', color: x.lanternColor || undefined, icon: 'light',
        tap: () => puffLightPopup('lantern', 'Lantern light') });
      rows.push({ title: 'Brightness', sub: x.brightness ? x.brightness + '%' : '', icon: 'brightness', tap: () => puffBrightness(x) });
      rows.push({ title: 'Make a mood', sub: 'Fade, spin, pulse or rainbow, in your colours', icon: 'add', tap: () => puffMoodMaker() });
      rows.push({ title: 'Keep every mood from the device', sub: 'Copies of the moods made in Puffco\'s app, to use anywhere', icon: 'download',
        tap: async () => { const n = await puffAct('saveAllLights', {}); if (n !== undefined) toast(n ? 'Kept ' + n + (n === 1 ? ' mood' : ' moods') : 'Nothing new to keep'); } });
      rows.push({ title: 'Save one light from the device', sub: 'Pick which one and name it', icon: 'download', stay: true,
        tap: () => openSheet('Save which light?', async () => puffTargets(x).map(([target, label]) => ({ title: label, icon: 'light', tap: () => puffSaveLight(target, label + ' light') })), true) });
    }
    const saved = (p.presets || []);
    if (saved.length) {
      rows.push({ heading: 'Saved lights' });
      saved.forEach((l) => rows.push({ title: l.name, sub: l.mode ? PUFF_MOODS.find((m) => m[0] === l.mode)[1] + ' · made here' : l.peak && l.proxy ? 'Fits both' : l.proxy ? 'From the Proxy' : 'From the Peak',
        color: l.colors && l.mode !== 'rainbow' ? l.colors[0] : undefined, icon: 'light', stay: true, tap: () => puffPresetSheet(l) }));
    }
    rows.push({ heading: 'Devices near this PC', note: 'Pair each one once. After that the panel connects by itself, with no setup.' });
    for (const d of p.devices || []) {
      const what = d.name || d.product;
      if (d.paired) rows.push({ title: what, sub: d.product + (d.active ? ' · connected' : ' · paired'), icon: 'bluetooth', active: d.active || p.chosen === d.address,
        tap: () => puffAct('use', { address: d.address }) });
      else if (d.pairingMode) rows.push({ title: 'Pair ' + what, sub: 'In pairing mode now: tap to pair with this PC', icon: 'link',
        tap: async () => { toast('Pairing with ' + what + '...'); const r = await puffAct('pair', { address: d.address }); toast(String(r || '')); } });
      else rows.push({ title: what, sub: 'Not paired. Put it in pairing mode, then tap Pair here.', icon: 'bluetooth' });
    }
    if (!(p.devices || []).length) rows.push({ title: 'No Puffco found', sub: p.radio || 'Wake your Peak or Proxy and bring it near this PC', icon: 'bluetooth' });
    if (p.chosen) rows.push({ title: 'Connect to any paired device', sub: 'Instead of always the one chosen above', icon: 'undo', tap: () => puffAct('use', { address: '' }) });
    if (p.pairing) rows.push({ heading: 'Last pairing', note: p.pairing });
    return rows;
  });
}

menus.puffco = ['Puffco', 'bolt', puffcoSheet];

/* ---------- Pop-ups ---------- */

// Ready (preheat done), a session ending, battery low, fully charged: each once per event, on whatever page shows.
// A Puffco tile turns each one off. To see them off its page the panel keeps reading the Puffco, which keeps it
// connected; "Let go" hands it back to the phone app instead.
SOUND_KINDS.push(['puffco', 'Puffco ready, ending, battery']);
const puffWas = { state: -1, ending: false, low: false, full: null, cycle: 0 }; // full: null until first seen, so a Puffco already full on the charger does not pop

function checkPuffco() {
  const tiles = tilesOfType('puffco');
  if (!tiles.length) return;
  const on = (key) => tiles.some((t) => !t[key]);
  // Off its page the panel stays connected for three minutes after the last tap, and through a heat cycle plus three
  // minutes after it ends, so Ready and ending still pop up; then it lets go so Puffco's phone app can connect.
  const x0 = puffDevice();
  if (x0 && x0.heating) puffWas.heatAt = Date.now();
  // One minute of asking here, then the companion's own two minutes before it lets go: three minutes in all.
  const keep = Date.now() - Math.max(puffUsedAt, puffWas.heatAt || 0) < 60000;
  if (keep) SEEN.add('puffco'); // asks the companion for the Puffco every poll, which keeps the link up
  const x = puffDevice();
  if (!x) { puffWas.state = -1; return; }
  const name = x.name || x.product || 'Puffco';
  const pop = (key, word, sub, color) => {
    devAlert({ mark: '🔥', word, line: name, sub, color, tap: () => puffcoSheet() });
    alertSound('puffco', key, key.startsWith('ready:') ? 'chime' : undefined); // Ready chimes unless a sound (or Off) is picked under Sounds
  };
  const state = typeof x.stateId === 'number' ? x.stateId : -1;
  if (state === 7 && puffWas.state !== 7) { puffWas.cycle = Date.now(); puffWas.ending = false; }
  if (state === 8 && puffWas.state === 7) {
    if (on('noReady')) pop('ready:' + puffWas.cycle, 'READY', 'Preheat done: ready to use', '#30a46c');
  }
  const left = x.total && x.elapsed !== null && x.elapsed !== undefined ? x.total - x.elapsed : null;
  if (state === 8 && left !== null && left <= 10 && left > 0 && !puffWas.ending) {
    puffWas.ending = true;
    if (on('noEnding')) pop('ending:' + puffWas.cycle, 'ENDING', Math.round(left) + ' seconds left', '#f5a524');
  }
  puffWas.state = state;
  if (typeof x.battery === 'number') {
    if (x.charging || x.battery > 30) puffWas.low = false;
    else if (x.battery <= 20 && !puffWas.low) { puffWas.low = true; if (on('noLowBattery')) pop('low:' + Date.now(), 'LOW BATTERY', Math.round(x.battery) + '% left', '#e0a100'); }
  }
  const full = !!x.charging && x.chargeText === 'Full';
  if (full && puffWas.full === false && on('noCharged')) pop('full:' + Date.now(), 'CHARGED', 'Fully charged', '#30a46c');
  if (puffWas.full === null || full || !x.charging) puffWas.full = full; // stays set until unplugged, so topping up does not pop again
}

setInterval(() => { try { if (S.config) checkPuffco(); } catch (e) { console.error(e); } }, 1000);

TYPES.puffco = {
  fields: [['label', 'Title', 'text'], ['fahrenheit', 'Show °F', 'check'], ['noExtras', 'Hide pinned extra profiles', 'check'],
    ['noReady', 'Pop-up when it is ready', 'checkOff'], ['noEnding', 'Pop-up when a session is ending', 'checkOff'],
    ['noLowBattery', 'Pop-up when the battery is low', 'checkOff'], ['noCharged', 'Pop-up when it is fully charged', 'checkOff']],
  compact: { label: 'Puffco', icon: 'bolt', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const x = puffDevice(d); return x ? (x.heating ? x.state + ' · ' : '') + (x.battery === null || x.battery === undefined ? '-' : Math.round(x.battery) + '%') : 'Not connected'; } },
  build(t, node, spot) {
    // Laid out like a heat dial: a ring that fills through the heat cycle, the temperature large in the middle, the
    // device's four profiles as glowing pills in their own colours, then the extra profiles and the controls.
    const title = h('b'), status = h('span.sub'), battery = h('span.puffBattery');
    const temp = h('b.puffTemp'), state = h('span.puffState'), timer = h('span.puffTimer');
    const dial = h('div.puffDial');
    dial.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="puffTrack" cx="50" cy="50" r="44" pathLength="100"/>'
      + '<circle class="puffArc" cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="0 100"/></svg>';
    const arc = dial.querySelector('.puffArc');
    dial.append(h('div.puffCenter', null, temp, state, timer));
    const profiles = h('div.puffProfiles'), empty = h('div.puffEmpty');
    const heat = h('button.puffHeat', null, icon('bolt'), h('span', null, 'Start'));
    const stealth = h('button', { onclick: () => { const x = puffDevice(); if (x) puffAct('stealth', { on: !x.stealth }); } }, icon('moon'), h('span', null, 'Stealth'));
    const lantern = h('button', { onclick: () => { const x = puffDevice(); if (x) puffAct('lantern', { on: !x.lantern }); } }, icon('light'), h('span', null, 'Lantern'));
    puffConfirm(heat, () => { const x = puffDevice(); return x && x.heating ? 'Stop' : 'Start'; }, 'Tap again',
      () => { const x = puffDevice(); return puffAct('heat', { on: !(x && x.heating) }); });
    const live = h('div.puffLive', null, dial, h('div.puffSide', null, profiles), h('div.puffButtons', null, heat, stealth, lantern));
    node.classList.add('puffco');
    node.classList.toggle('short', spot.h < 4);
    node.classList.toggle('narrow', spot.w < 5);
    const swap = press('bluetooth', 'Switch between your Puffcos', () => { const o = puffOther(); if (o) puffSwitch(o); });
    node.append(h('div.puffGlow'), h('div.top', null, icon('bolt'), title, status, battery, swap, press('more', 'Profiles, lights and devices', () => puffcoSheet())), live, empty);
    let profKey = '';
    return (d) => {
      const p = puffNow(d), x = puffDevice(d);
      swap.hidden = !puffOther(p);
      setText(title, t.label || (x ? x.name || x.product : 'Puffco'));
      node.classList.toggle('missing', !x);
      live.hidden = !x;
      empty.hidden = !!x;
      if (!x) {
        setText(battery, '');
        node.style.removeProperty('--puff-now');
        const paired = p && (p.devices || []).find((v) => v.paired);
        const ready = p && (p.devices || []).find((v) => !v.paired && v.pairingMode);
        setText(status, !p ? '' : paired ? 'Connecting...' : 'Not paired');
        const words = !p ? 'Starting...' : p.radio ? p.radio : paired ? 'Connecting to ' + (paired.name || paired.product) + '...'
          : ready ? (ready.name || ready.product) + ' is in pairing mode.' : (p.devices || []).length ? 'Put your Puffco in pairing mode to pair it with this PC.' : 'Wake your Peak or Proxy and bring it near this PC.';
        empty.replaceChildren(h('span.sub', null, words),
          ready ? h('button.parcelConnect', { onclick: async () => { toast('Pairing...'); const r = await puffAct('pair', { address: ready.address }); toast(String(r || '')); } }, icon('link'), 'Pair ' + (ready.name || ready.product)) : null,
          p && p.error && !ready ? h('span.sub', null, p.error) : null);
        return;
      }
      const running = x.running && (p.custom || []).find((c) => c.id === x.running);
      const chosen = x.profile >= 0 && x.profiles ? x.profiles[x.profile] : null;
      const now = running || chosen;
      // The glow and the ring take the chosen profile's colour; a mood light (several colours) glows violet.
      const colour = now ? now.color : null;
      if (colour) node.style.setProperty('--puff-now', colour); else if (now && now.mood) node.style.setProperty('--puff-now', '#b07cff'); else node.style.removeProperty('--puff-now');
      const tiny = spot.w < 5 && spot.h < 4; // no dial: the temperature goes up top
      setText(status, tiny ? puffTemp(x.heater, t) + (x.heating && x.total ? ' · ' + puffTime(x.total - x.elapsed) : '') : now && !x.heating ? now.name : x.state);
      setText(battery, (x.charging ? '⚡' : '') + (x.battery === null ? '-' : Math.round(x.battery) + '%'));
      setText(temp, puffTemp(x.heater, t));
      setText(state, x.heating ? x.state + (running ? ' · ' + running.name : '') : x.state && x.state !== 'Ready' ? x.state : x.chargeText && x.charging ? x.chargeText : x.dabs ? '~' + Math.round(x.dabs) + ' dabs left' : x.state);
      setText(timer, x.heating && x.total ? puffTime(x.total - x.elapsed) : now ? puffTemp(now.temp, t) + ' · ' + puffTime(now.time) : '');
      // The ring: how far through the heat cycle; between cycles, how close the heater is to the chosen profile's heat.
      const share = x.heating && x.total ? x.elapsed / x.total : 0; // between cycles the ring rests empty
      const fill = Math.round(clamp(share || 0, 0, 1) * 100);
      arc.setAttribute('stroke-dasharray', fill + ' ' + (100 - fill));
      arc.style.opacity = fill ? '' : '0'; // a round cap would leave a dot at zero
      node.classList.toggle('heating', !!x.heating);
      if (!heat.classList.contains('armed')) setText(heat.lastChild, x.heating ? 'Stop' : 'Start');
      stealth.classList.toggle('on', !!x.stealth);
      lantern.classList.toggle('on', !!x.lantern);
      // The device's four, then the pinned extra profiles (tap twice: those start heating). Never redrawn under a half-confirmed tap.
      const pinned = t.noExtras ? [] : puffPinned(p);
      const next = JSON.stringify([x.profiles, x.profile, pinned, x.running, t.fahrenheit]);
      if (next !== profKey && !profiles.querySelector('.armed')) {
        profKey = next;
        const pill = (f, cls) => h('button.puffProfile' + cls + (f.color ? '' : f.mood || f.light ? '.mood' : ''), { style: f.color ? { '--puff': f.color } : {} },
          h('i.puffDot'), h('b', null, f.name), h('span.sub', null, puffTemp(f.temp, t) + (f.time ? ' · ' + puffTime(f.time) : '')));
        profiles.replaceChildren(...(x.profiles || []).map((f, i) => {
          const b = pill(Object.assign({}, f, { name: f.name || 'Profile ' + (i + 1) }), x.profile === i ? '.on' : '');
          b.onclick = () => puffAct('profile', { index: i });
          return b;
        }), ...pinned.map((c) => {
          const b = pill(c, '.puffPinned' + (x.running === c.id ? '.on' : ''));
          // puffConfirm swaps the last child's text: the temperature line becomes "Tap to heat" while armed.
          puffConfirm(b, () => puffTemp(c.temp, t) + ' · ' + puffTime(c.time), 'Tap to heat', () => puffAct('runCustom', { id: c.id }));
          return b;
        }));
      }
    };
  }
};

CATALOG.push(
  ['Puffco', 'Puffco', 'bolt', { type: 'puffco', w: 6, h: 5 }],
  ['Puffco', 'Puffco profiles, lights and pairing', 'bolt', { type: 'menu', what: 'puffco', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): state and battery ---------- */
barSummaryPart('puffco', 'puffco', { label: 'Puffco: state and battery', group: 'Puffco', quiet: ['Not connected'] });

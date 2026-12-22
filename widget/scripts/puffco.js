// Puffco Peak and Proxy: battery, state, heater temperature, heat profiles, stealth, lantern and lights.
// Each device is paired with this PC once, from here; after that the companion connects by itself.
// Extra profiles live on this PC and run as the device's "temporary" profile, so the four on the device stay as they are.

const puffNow = (d) => (d || S.data).puffco || null;
const puffDevice = (d) => { const p = puffNow(d); return p && p.device ? p.device : null; };
const puffHas = (v) => typeof v === 'number' && isFinite(v); // a reading that arrived: never print null, undefined or NaN
const puffTemp = (c, t) => (!puffHas(c) ? '–' : t && t.fahrenheit ? Math.round(c * 9 / 5 + 32) + '°F' : Math.round(c) + '°C');
const puffTime = (s) => { if (!puffHas(s)) return '–'; s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
// Sheets follow the tiles: °F when a Puffco tile on this panel shows °F.
// Every Puffco tap goes through here: it keeps the device connected for three minutes after (see checkPuffco).
let puffUsedAt = 0;
const puffAct = (action, args) => { puffUsedAt = Date.now(); return act('puffco', action, args); };
const puffUnits = () => ({ fahrenheit: tilesOfType('puffco').some((t) => t.fahrenheit) });
const PUFF_TEMP = [204.4, 340], PUFF_TIME = [15, 120]; // puffco.app's limits: 400-644 °F, 15-120 seconds

// Vapour setting per profile, as puffco.app names them (its Vapor enum). Extreme needs the Peak's 3DXL
// chamber: it is offered with that chamber on, or when it is the setting already saved (so an edit keeps it).
const PUFF_VAPOR = [[0, 'Smooth', 'For flavour'], [0.5, 'Bold', 'Denser, still flavourful'], [1, 'Intense', 'Big clouds'], [1.5, 'Extreme', 'The most vapour, 3DXL chamber only']];
const puffVaporName = (v) => { const k = PUFF_VAPOR.find((m) => m[0] === v); return k ? k[1] : ''; };
const puffVaporUsable = (x, saved) => PUFF_VAPOR.filter((m) => m[0] < 1.5 || !!(x && x.extremeOk) || saved === m[0]);

// Picks the vapour setting for one of the device's four profiles; the companion reads it back after writing.
function puffVaporSheet(index) {
  puffUsedAt = Date.now();
  return openSheet('Vapour', async () => {
    const x = puffDevice();
    if (!x || !x.profiles || !x.profiles[index]) return [{ heading: 'Not connected' }];
    const f = x.profiles[index];
    return [{ heading: f.name || 'Profile ' + (index + 1), note: 'How strong and dense the vapour feels.' }].concat(puffVaporUsable(x, f.vapor).map(([v, name, sub]) => ({
      title: name, sub, icon: 'gauge', active: f.vapor === v,
      tap: async () => { const r = await puffAct('vapor', { index, level: v }); if (r !== undefined) toast((f.name || 'Profile ' + (index + 1)) + ': ' + puffVaporName(r.vapor)); } })));
  }, true);
}

function puffBoost(x) {
  const pop = popup('Boost');
  pop.body.classList.add('nlBody');
  const u = puffUnits();
  const v = { temp: puffHas(x.boostTemp) ? x.boostTemp : 5, time: puffHas(x.boostTime) ? x.boostTime : 15 };
  pop.body.append(
    puffStepper('Extra heat', v.temp, [1, 20], u.fahrenheit ? 1 / 1.8 : 1, (c) => '+' + (u.fahrenheit ? Math.round(c * 1.8) + '°F' : Math.round(c) + '°C'), (c) => { v.temp = c; }),
    puffStepper('Extra time', v.time, [1, 60], 1, (s) => '+' + Math.round(s) + ' s', (s) => { v.time = Math.round(s); }),
    h('div.nlRow', null, h('button.pill', { onclick: async () => { if (await puffAct('boost', v) !== undefined) { toast('Boost set'); pop.close(); } } }, icon('check'), 'Set'),
      h('span.sub', null, 'What the + buttons add during a session (and a double press on the device). The same for every profile, as in Puffco\'s app.')));
}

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
  // Vapour: on one of the device's four (when the device has vapour control) it is sent after the rest and read back;
  // an extra profile keeps it on this PC and puts it on the temporary profile each time it runs.
  const x = puffDevice();
  let vapor = null;
  if (o.custom || (o.vapor !== undefined && o.vapor !== null && x)) {
    v.vapor = puffHas(o.vapor) ? o.vapor : 0;
    vapor = h('div.nlField', null);
    const draw = () => vapor.replaceChildren(h('span', null, 'Vapour'), h('div.nlRow', null, ...puffVaporUsable(x, o.vapor).map(([n, label]) =>
      h('button.pill' + (v.vapor === n ? '' : '.quiet'), { onclick: () => { v.vapor = n; draw(); } }, label))));
    draw();
  }
  // Boost is one setting for every profile on the device (as in Puffco's app): shown here so it is easy to find.
  const boost = x && puffHas(x.boostTemp) ? h('div.nlField', null, h('span', null, 'Boost (all profiles)'), h('div.nlRow', null,
    h('button.pill.quiet', { onclick: () => puffBoost(x) }, icon('add'), '+' + (u.fahrenheit ? Math.round(x.boostTemp * 1.8) + '°F' : Math.round(x.boostTemp) + '°C') + ' · +' + Math.round(x.boostTime || 0) + ' s'))) : null;
  pop.body.append(
    h('label.nlField', null, h('span', null, 'Name'), name),
    puffStepper('Temperature', v.temp, PUFF_TEMP, stepTemp, (c) => puffTemp(c, u), (c) => { v.temp = c; }),
    puffStepper('Time', v.time, PUFF_TIME, 5, puffTime, (s) => { v.time = Math.round(s); }),
    puffLightChoice(v, o.custom ? 'No light of its own' : 'Keep its light'),
    vapor,
    boost,
    h('div.nlRow', null, h('button.pill', { onclick: async () => {
      const args = { name: name.value.trim(), temp: v.temp, time: v.time, color: v.color, light: v.light };
      if (!args.name) return toast('Give it a name first.');
      let r = o.custom ? await puffAct('saveCustom', Object.assign({ id: o.id || '', vapor: v.vapor }, args)) : await puffAct('editProfile', Object.assign({ index: o.index }, args));
      if (r !== undefined && !o.custom && vapor && v.vapor !== o.vapor) r = await puffAct('vapor', { index: o.index, level: v.vapor });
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
      { title: 'Edit', icon: 'edit', tap: () => puffEditor({ title: 'Edit ' + c.name, custom: true, id: c.id, name: c.name, temp: c.temp, time: c.time, color: c.color, light: c.light, vapor: c.vapor }) },
      { title: 'Delete', sub: 'Only from this PC', icon: 'trash', confirm: true, tap: () => puffAct('deleteCustom', { id: c.id }) }
    ].filter(Boolean);
  }, true);
}

function puffPresetSheet(l) {
  return openSheet(l.name, async () => {
    const x = puffDevice();
    const fits = x && puffFits(puffNow(), x).some((f) => f.id === l.id);
    const rows = [{ heading: 'Use it for', note: fits ? '' : 'Saved from the other model, so it cannot go on this one.' }];
    if (x && fits) rows.push({ title: 'Show it now', sub: 'On the lantern, switched on', icon: 'play', tap: () => puffShow({ light: l.id }, l.name) });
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
// The companion's connect error, in plain words.
const puffWhy = (e) => (!e ? '' : /unreachable|not in range/i.test(e) ? 'Out of reach, asleep, or connected to the phone app'
  : /accessdenied|no reply|characteristic/i.test(e) ? 'It did not answer: the phone app may be connected' : 'Could not connect');
const puffSwitch = (d) => { toast('Switching to ' + (d.name || d.product) + '...'); return puffAct('use', { address: d.address }); };

// The heat cycle between readings, as Puffco's app shows it. Preheating: the ring follows the device's own preheat
// estimate, but never fills before the device says ready (it stops at 95%), and never shows less than the heater's
// share of the climb (seen live 2026-12-13: the Proxy pauses near 177 °C before the last rise). Heating: the countdown
// runs on locally from the last reading and snaps back to each new one, so it ticks every second instead of jumping.
const puffClock = { elapsed: null, total: null, at: 0, from: null, state: -1 };
let puffTarget = null; // the quick heat's temperature, while its cycle runs (profile -1 has no stored heat to read)
function puffCycle(x, target) {
  if (x.stateId !== puffClock.state) { puffClock.state = x.stateId; puffClock.from = x.stateId === 7 && puffHas(x.heater) ? x.heater : null; }
  const timed = puffHas(x.total) && puffHas(x.elapsed) && x.total > 0;
  // Counted on from when the device was read (readAt, the companion's clock: the same PC), not from when the panel
  // noticed the change, which ran a second or two behind.
  if (timed && (x.elapsed !== puffClock.elapsed || x.total !== puffClock.total)) { puffClock.elapsed = x.elapsed; puffClock.total = x.total; puffClock.at = x.readAt > 0 ? Math.min(Date.now(), x.readAt) : Date.now(); }
  const run = x.stateId === 7 || x.stateId === 8 ? Math.max(0, Math.min(3, (Date.now() - puffClock.at) / 1000)) : 0; // at most 3 s past the last reading
  const e = timed ? Math.min(x.total, x.elapsed + run) : 0;
  if (x.stateId === 7) {
    const from = Math.min(puffHas(puffClock.from) ? puffClock.from : puffHas(x.heater) ? x.heater : 0, (target || 0) - 1);
    const warm = puffHas(target) && puffHas(x.heater) ? clamp((x.heater - from) / (target - from), 0, 1) : 0;
    return { share: Math.min(0.95, Math.max(timed ? e / x.total : 0, warm)), left: null, pre: true };
  }
  if (!x.heating || !timed) return null;
  return { share: e / x.total, left: x.total - e, pre: false };
}

// Extra profiles pinned to the tile, in their order.
const puffPinned = (p) => ((p || puffNow() || {}).custom || []).filter((c) => c.pin > 0).sort((a, b) => a.pin - b.pin);

const PUFF_MOODS = [['fade', 'Fade', 'The whole light blends through your colours'], ['chase', 'Chase', 'Your colours run around the light'],
  ['spin', 'Spin', 'A beam sweeping round, like a lighthouse'], ['pulse', 'Pulse', 'One colour breathing in and out'],
  ['strobe', 'Strobe', 'Each colour flashes on and off'], ['haze', 'Haze', 'Your colours melted together across the light, drifting slowly'], ['rainbow', 'Rainbow', 'Every colour, blending'],
  ['lava', 'Lava', 'Puffco\'s own flowing look in up to three of your colours. Starts from a flowing mood made in Puffco\'s app, kept with "Keep every mood from the device"']];
// Ready-made moods: Lava in Puffco's own flowing style, and the panel's palette patterns. One tap shows one on the lantern.
const PUFF_READY = [
  ['Ember', 'lava', ['#ff2a00', '#ff8c00', '#ffd000']], ['Ocean', 'lava', ['#0040ff', '#00c8ff', '#00ffb4']],
  ['Galaxy', 'lava', ['#7a00ff', '#ff00c8', '#00c8ff']], ['Toxic', 'lava', ['#b4ff00', '#00ff6a', '#f6ff00']],
  ['Blossom', 'lava', ['#ff4fa3', '#ffd1e8', '#ff2a68']], ['Sunset', 'fade', ['#ff5e3a', '#ff2a68', '#ffb400'], 0.25],
  ['Aurora', 'haze', ['#00ffa3', '#00b3ff', '#8f00ff'], 0.3], ['Candy', 'chase', ['#ff4fd8', '#4fd1ff', '#ffe14f'], 0.45],
  ['Siren', 'spin', ['#ff0000', '#0040ff'], 0.6], ['Calm', 'pulse', ['#5e5ce6'], 0.2], ['Rainbow', 'rainbow', [], 0.4],
  ['Embers', 'haze', ['#ff2a00', '#ff8c00'], 0.25]];
// A random mood: mostly the flowing kinds, in three colours spread round the colour wheel.
function puffRandomMood() {
  const modes = ['lava', 'lava', 'lava', 'fade', 'haze', 'haze', 'chase', 'spin', 'rainbow'];
  const mode = modes[Math.floor(Math.random() * modes.length)];
  const hex = (hue) => { const f = (n) => { const k = (n + hue / 60) % 6; return Math.round(255 * (1 - Math.max(0, Math.min(k, 4 - k, 1)))); }; return '#' + [f(5), f(3), f(1)].map((v) => v.toString(16).padStart(2, '0')).join(''); };
  const base = Math.random() * 360, step = 25 + Math.random() * 95;
  const colors = [0, 1, 2].map((i) => hex((base + i * step) % 360));
  return { mode, colors, tempo: 0.2 + Math.random() * 0.35, reverse: Math.random() < 0.5 };
}
const puffShow = async (args, label) => { const r = await puffAct('show', args); if (r !== undefined && label) toast(label + ' on the lantern'); return r; };
const PUFF_RAINBOW = ['#ff0000', '#ffaa00', '#00ff00', '#00c8ff', '#3c00ff', '#ff00c8'];
const puffMany = (mode) => mode === 'fade' || mode === 'spin' || mode === 'chase' || mode === 'strobe' || mode === 'haze' || mode === 'lava';
const puffMost = (mode) => (mode === 'lava' ? 3 : 6); // lava's engine takes exactly three colours

// Makes (or edits) a mood of the panel's own: a pattern, up to six colours and a tempo. Saved like any light.
function puffMoodMaker(l) {
  const pop = popup(l ? 'Edit ' + l.name : 'Make a mood');
  pop.body.classList.add('nlBody');
  const kept = ((l && l.colors) || []).filter(Boolean);
  const v = { mode: (l && l.mode) || 'fade', colors: kept.length ? kept : ['#ff3b30', '#5e5ce6'], tempo: (l && l.tempo) || 0.35, reverse: !!(l && l.reverse), pick: '' };
  const name = h('input', { type: 'text', value: l ? l.name : '', maxLength: 40, placeholder: 'Name', 'aria-label': 'Name' });
  const modes = h('div.nlRow'), colours = h('div.nlField');
  const speed = puffStepper('Speed', Math.round(v.tempo * 100), [10, 100], 10, (n) => Math.round(n) + '%', (n) => { v.tempo = n / 100; });
  const draw = () => {
    modes.replaceChildren(...PUFF_MOODS.map(([id, label]) => h('button.pill' + (v.mode === id ? '' : '.quiet'), { onclick: () => { v.mode = id; draw(); } }, label)));
    const many = puffMany(v.mode);
    const list = many ? v.colors : v.colors.slice(0, 1);
    if (v.colors.length > puffMost(v.mode)) v.colors = v.colors.slice(0, puffMost(v.mode));
    speed.hidden = v.mode === 'lava'; // lava keeps Puffco's own pace
    const picker = colourPicker(() => v.pick, (c) => { if (many) { if (v.colors.length < puffMost(v.mode)) v.colors = v.colors.concat(c); } else v.colors = [c]; draw(); });
    picker.update();
    colours.replaceChildren(h('span', null, v.mode === 'rainbow' ? 'Colours: all of them' : many ? 'Colours (tap one to take it out, up to ' + (puffMost(v.mode) === 3 ? 'three' : 'six') + ')' : 'Colour'),
      v.mode === 'rainbow' ? null : h('div.nlRow', null, ...list.map((c, i) => h('button.pill.quiet', { style: { '--puff': c }, 'aria-label': 'Remove colour',
        onclick: () => { if (many && v.colors.length > 1) { v.colors = v.colors.filter((_, j) => j !== i); draw(); } } }, h('i.puffDot'), c))),
      v.mode === 'rainbow' ? null : picker.node,
      many ? h('div.nlRow', null, v.mode === 'lava' ? null : h('button.pill.quiet', { onclick: () => { v.colors = PUFF_RAINBOW.slice(); draw(); } }, icon('palette'), 'Rainbow colours'),
        v.mode === 'chase' || v.mode === 'haze' ? h('button.pill' + (v.reverse ? '' : '.quiet'), { onclick: () => { v.reverse = !v.reverse; draw(); } }, icon('undo'), v.reverse ? 'Other way: on' : 'Other way') : null) : null,
      h('span.sub', null, PUFF_MOODS.find((m) => m[0] === v.mode)[2]));
  };
  draw();
  pop.body.append(h('label.nlField', null, h('span', null, 'Name'), name), h('div.nlField', null, h('span', null, 'Pattern'), modes), colours, speed,
    h('div.nlRow', null, h('button.pill.quiet', { onclick: () => puffShow({ mode: v.mode, colors: puffMany(v.mode) ? v.colors : v.colors.slice(0, 1), tempo: v.tempo, reverse: v.reverse }, 'Trying it') }, icon('play'), 'Try it'),
      h('button.pill', { onclick: async () => {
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
    const k = puffDabs();
    if (k) rows.push({ title: 'Dabs and cleaning', sub: k.today + ' today · ' + puffCleanLine(k), icon: 'calendar', stay: true, tap: () => puffDabsSheet() });
    if (!x || x.reconnecting) {
      const d = (p.devices || []).find((v) => v.paired && (v.address === p.chosen || !p.chosen));
      if (d) rows.push({ title: x ? 'Reconnecting to ' + (d.name || d.product) + '…' : 'Reconnect to ' + (d.name || d.product), sub: x ? 'The link dropped; it comes back by itself' : puffWhy(p.error) || 'Not connected',
        icon: 'bluetooth', tap: x ? undefined : () => { toast('Connecting…'); puffAct('reconnect', {}); } });
    }
    if (x) {
      rows.push({ heading: 'Heat profiles on ' + (x.name || x.product), note: 'Tap one to change its name, heat, time or light.' });
      (x.profiles || []).forEach((f, i) => rows.push({ title: f.name || 'Profile ' + (i + 1), sub: puffTemp(f.temp, u) + ' · ' + puffTime(f.time) + (x.vaporOk && puffVaporName(f.vapor) ? ' · ' + puffVaporName(f.vapor) : '') + (f.mood ? ' · mood light' : ''),
        color: f.color || undefined, icon: 'bolt', active: x.profile === i,
        tap: () => puffEditor({ title: 'Profile ' + (i + 1), index: i, name: f.name, temp: f.temp, time: f.time, vapor: x.vaporOk ? f.vapor : undefined }) }));
      if (puffHas(x.boostTemp)) rows.push({ title: 'Boost', sub: '+' + (u.fahrenheit ? Math.round(x.boostTemp * 1.8) + '°F' : Math.round(x.boostTemp) + '°C') + ' · +' + Math.round(x.boostTime || 0) + ' s',
        icon: 'add', tap: () => puffBoost(x) });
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
      rows.push({ title: 'Brightness', sub: puffHas(x.brightness) ? x.brightness + '%' : '', icon: 'brightness', tap: () => puffBrightness(x) });
      rows.push({ title: 'Random light', sub: 'A new mood on the lantern each tap', icon: 'shuffle', stay: true, tap: () => { const m = puffRandomMood(); puffShow(m, 'Random ' + PUFF_MOODS.find((k) => k[0] === m.mode)[1]); } });
      rows.push({ title: 'Ready-made moods', sub: 'Tap one to see it on the lantern', icon: 'palette', stay: true, tap: () => openSheet('Ready-made moods', async () => PUFF_READY.map(([name, mode, colors, tempo]) => ({
        title: name, sub: PUFF_MOODS.find((k) => k[0] === mode)[1], color: colors[0], icon: 'light', stay: true,
        tap: () => puffShow({ mode, colors, tempo: tempo || 0.35 }, name) })).concat([{ heading: 'Keep one', note: 'Make a mood with the same pattern and colours, then save it, to put it on a profile.' }]), true) });
      rows.push({ title: 'Make a mood', sub: 'Lava, fade, spin, pulse or rainbow, in your colours', icon: 'add', tap: () => puffMoodMaker() });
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
    // On (the default): the link stays open off screen, so the page is ready when you scroll to it. Off: it is let go after
    // two minutes off screen, so Puffco's phone app can connect.
    rows.push({ title: 'Stay connected', sub: p.stay !== false ? 'On: ready whenever you scroll to it; your phone app cannot connect meanwhile' : 'Off: let go after 2 minutes off screen, so your phone app can connect',
      icon: 'link', stay: true, active: p.stay !== false, tap: () => puffAct('stay', { on: p.stay === false }) });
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
    devAlert({ kind: 'puffco', mark: '🔥', word, line: name, sub, color, tap: () => puffcoSheet() });
    alertSound('puffco', key); // Ready plays its SOUND_DEFAULTS sound unless a sound (or Off) is picked under Sounds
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
    ['noLowBattery', 'Pop-up when the battery is low', 'checkOff'], ['noCharged', 'Pop-up when it is fully charged', 'checkOff'],
    ['noClean', 'Pop-up when it is time to clean', 'checkOff']],
  compact: { label: 'Puffco', icon: 'bolt', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const x = puffDevice(d); return !x ? 'Not connected' : x.reconnecting ? 'Reconnecting…' : (x.heating && x.state ? x.state + ' · ' : '') + (puffHas(x.battery) ? Math.round(x.battery) + '%' : '–'); } },
  build(t, node, spot) {
    // Laid out like a heat dial: a ring that fills through the heat cycle, the temperature large in the middle, the
    // device's four profiles as glowing pills in their own colours, then the extra profiles and the controls.
    const title = h('b'), status = h('span.sub'), battery = h('span.puffBattery');
    const temp = h('b.puffTemp'), state = h('span.puffState'), timer = h('span.puffTimer');
    const dial = h('div.puffDial');
    dial.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="puffTrack" cx="50" cy="50" r="44" pathLength="100"/>'
      + '<circle class="puffArc" cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="0 100"/>'
      + '<circle class="puffSession" cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="0 100"/></svg>';
    const arc = dial.querySelector('.puffArc'), session = dial.querySelector('.puffSession');
    dial.append(h('div.puffCenter', null, temp, state, timer));
    const profiles = h('div.puffProfiles');
    // Not connected, or between connections: one slim bar in place of stale or empty readings.
    const spin = h('i.puffSpin'), barName = h('b'), barWords = h('span.sub'), barWhy = h('span.sub.puffWhy');
    const barButton = h('button.puffBarButton', null, icon('bluetooth'), h('span', null, 'Reconnect'));
    const empty = h('div.puffBar', null, spin, h('div.puffBarText', null, barName, barWords, barWhy), barButton);
    let connectingUntil = 0, triesAt = 0, barAction = null;
    barButton.onclick = () => { if (barAction) barAction(); };
    const heat = h('button.puffHeat', null, icon('bolt'), h('span', null, 'Start'));
    const stealth = h('button', { onclick: () => { const x = puffDevice(); if (x) puffAct('stealth', { on: !x.stealth }); } }, icon('moon'), h('span', null, 'Stealth'));
    const lantern = h('button', { onclick: () => { const x = puffDevice(); if (x) puffAct('lantern', { on: !x.lantern }); } }, icon('light'), h('span', null, 'Lantern'));
    puffConfirm(heat, () => { const x = puffDevice(); return x && x.heating ? 'Stop' : 'Start'; }, 'Tap again',
      () => { const x = puffDevice(); return puffAct('heat', { on: !(x && x.heating) }); });
    // Quick heat: drag round the ring to set the heat, OK, then the time, OK, then Go. A one-off: nothing is saved.
    const quickBtn = h('button.puffQuick', null, icon('timer'), h('span', null, 'Quick'));
    // Vapour: the selected profile's setting (devices and chambers that have it only); tap to change it.
    const vaporBtn = h('button.puffVapor', { hidden: true, onclick: () => { const x = puffDevice(); if (x && x.profile >= 0) puffVaporSheet(x.profile); else toast('Pick one of the four profiles first.'); } },
      icon('gauge'), h('span', null, 'Vapour'));
    // Once the session starts (Ready): more heat or more time, by the Boost amounts (set under Boost), as in Puffco's app.
    const addRun = async (action) => {
      const r = await puffAct(action, {});
      if (r) toast(action === 'addHeat' ? 'Heat +' + puffAdd(r.heat) + ' this session' : 'Time +' + Math.round(r.time) + ' s this session');
    };
    const puffAdd = (c) => (t.fahrenheit ? Math.round(c * 1.8) + '°F' : Math.round(c) + '°C'); // a difference, so no +32
    const addHeatBtn = h('button.puffAdd', { hidden: true, onclick: () => addRun('addHeat') }, icon('add'), h('span', null, 'Heat'));
    const addTimeBtn = h('button.puffAdd', { hidden: true, onclick: () => addRun('addTime') }, icon('add'), h('span', null, 'Time'));
    const buttons = h('div.puffButtons', null, heat, quickBtn, addHeatBtn, addTimeBtn, vaporBtn, stealth, lantern);
    const qBack = h('button', null, icon('close'), h('span', null, 'Cancel'));
    const qNext = h('button.puffHeat', null, icon('check'), h('span', null, 'OK'));
    // At the Go step: the vapour setting for this one heat (tap to go Smooth, Bold, Intense), when the device has it.
    const qVapor = h('button', { hidden: true }, icon('gauge'), h('span', null, 'Smooth'));
    qVapor.onclick = () => { if (!quick) return; const all = puffVaporUsable(puffDevice()); const i = all.findIndex((m) => m[0] === quick.vapor); quick.vapor = all[(i + 1) % all.length][0]; puffUsedAt = Date.now(); qDraw(); };
    const quickBar = h('div.puffButtons.puffQuickBar', { hidden: true }, qBack, qVapor, qNext);
    const knob = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    knob.setAttribute('class', 'puffKnob'); knob.setAttribute('r', '6');
    dial.querySelector('svg').append(knob);
    let quick = null, qLast = null, lastD = null, update = null; // quick: { step: 'temp' | 'time' | 'go', temp (°C), time (s) }
    const qFrac = () => (quick.step === 'go' ? 1 : quick.step === 'temp' ? (quick.temp - PUFF_TEMP[0]) / (PUFF_TEMP[1] - PUFF_TEMP[0]) : (quick.time - PUFF_TIME[0]) / (PUFF_TIME[1] - PUFF_TIME[0]));
    const qSet = (f) => {
      f = clamp(f, 0, 1);
      if (quick.step === 'temp') {
        let c = PUFF_TEMP[0] + f * (PUFF_TEMP[1] - PUFF_TEMP[0]);
        c = t.fahrenheit ? (Math.round((c * 9 / 5 + 32) / 5) * 5 - 32) * 5 / 9 : Math.round(c); // 5 °F or 1 °C steps
        quick.temp = clamp(c, PUFF_TEMP[0], PUFF_TEMP[1]);
      } else if (quick.step === 'time') quick.time = clamp(Math.round((PUFF_TIME[0] + f * (PUFF_TIME[1] - PUFF_TIME[0])) / 5) * 5, PUFF_TIME[0], PUFF_TIME[1]);
    };
    const qDraw = () => {
      const f = clamp(qFrac(), 0, 1), fill = Math.round(f * 100), a = 2 * Math.PI * f;
      arc.setAttribute('stroke-dasharray', fill + ' ' + (100 - fill));
      arc.style.opacity = fill ? '' : '0';
      knob.setAttribute('cx', (50 + 44 * Math.cos(a)).toFixed(2));
      knob.setAttribute('cy', (50 + 44 * Math.sin(a)).toFixed(2));
      node.classList.toggle('quickGo', quick.step === 'go');
      setText(temp, quick.step === 'time' ? puffTime(quick.time) : puffTemp(quick.temp, t));
      setText(state, quick.step === 'temp' ? 'Drag to set the heat' : quick.step === 'time' ? 'Drag to set the time' : 'Quick heat');
      setText(timer, quick.step === 'time' ? puffTemp(quick.temp, t) : quick.step === 'go' ? puffTime(quick.time) : '');
      setText(qNext.lastChild, quick.step === 'go' ? 'Go' : 'OK');
      setText(qBack.lastChild, quick.step === 'temp' ? 'Cancel' : 'Back');
      qNext.replaceChild(icon(quick.step === 'go' ? 'bolt' : 'check'), qNext.firstChild);
      const qx = puffDevice();
      qVapor.hidden = quick.step !== 'go' || !(qx && qx.vaporOk);
      setText(qVapor.lastChild, puffVaporName(quick.vapor) || 'Smooth');
    };
    const quickEnd = (redraw) => {
      quick = null;
      node.classList.remove('quick', 'quickGo');
      buttons.hidden = false; quickBar.hidden = true;
      if (redraw && update && lastD) update(lastD);
    };
    quickBtn.onclick = () => {
      const x = puffDevice();
      if (!x || x.heating) return;
      const now = x.profile >= 0 && x.profiles ? x.profiles[x.profile] : null;
      quick = { step: 'temp', temp: clamp(now && puffHas(now.temp) ? now.temp : 250, PUFF_TEMP[0], PUFF_TEMP[1]), time: clamp(now && puffHas(now.time) ? Math.round(now.time / 5) * 5 : 45, PUFF_TIME[0], PUFF_TIME[1]),
        vapor: now && puffHas(now.vapor) ? (x && x.extremeOk ? now.vapor : Math.min(1, now.vapor)) : 0 };
      puffUsedAt = Date.now();
      node.classList.add('quick');
      buttons.hidden = true; quickBar.hidden = false;
      qDraw();
    };
    qNext.onclick = () => {
      if (!quick) return;
      puffUsedAt = Date.now();
      if (quick.step === 'temp') quick.step = 'time';
      else if (quick.step === 'time') quick.step = 'go';
      else { const qx = puffDevice(); const args = { temp: quick.temp, time: quick.time }; if (qx && qx.vaporOk) args.vapor = quick.vapor; quickEnd(true); puffTarget = args.temp; puffAct('runQuick', args); return; }
      qDraw();
    };
    qBack.onclick = () => { if (!quick) return; if (quick.step === 'temp') return quickEnd(true); quick.step = quick.step === 'go' ? 'time' : 'temp'; qDraw(); };
    // Drag (or tap) round the ring: the top is the lowest, all the way round the highest; it stops at the ends.
    const qAt = (e) => {
      const r = dial.getBoundingClientRect();
      let f = ((Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI);
      if (qLast !== null && qLast > 0.75 && f < 0.25) f = 1; else if (qLast !== null && qLast < 0.25 && f > 0.75) f = 0;
      qLast = f; qSet(f); qDraw();
    };
    dial.addEventListener('pointerdown', (e) => { if (!quick || quick.step === 'go') return; e.preventDefault(); e.stopPropagation(); puffUsedAt = Date.now(); dial.setPointerCapture(e.pointerId); qLast = null; qAt(e); });
    dial.addEventListener('pointermove', (e) => { if (quick && quick.step !== 'go' && dial.hasPointerCapture(e.pointerId)) { e.stopPropagation(); qAt(e); } });
    const live = h('div.puffLive', null, dial, h('div.puffSide', null, profiles), buttons, quickBar);
    node.classList.add('puffco');
    node.classList.toggle('short', spot.h < 4);
    node.classList.toggle('narrow', spot.w < 5);
    node.classList.toggle('flat', spot.h < 3); // two rows: the reconnect bar drops its second line
    // Tall and not wide (6x8): the dial goes above the profiles so they get the whole width; side by side they were
    // tall empty cards with their names cut.
    node.classList.toggle('stack', spot.w >= 5 && spot.w < 8 && spot.h >= 7);
    const swap = press('bluetooth', 'Switch between your Puffcos', () => { const o = puffOther(); if (o) puffSwitch(o); });
    node.append(h('div.puffGlow'), h('div.top', null, icon('bolt'), title, status, battery, swap, press('more', 'Profiles, lights and devices', () => puffcoSheet())), live, empty);
    let profKey = '';
    // While heating the tile redraws four times a second between readings, so the countdown and the ring move smoothly.
    let shown = false;
    const ticker = setInterval(() => {
      if (!node.isConnected) { if (shown) clearInterval(ticker); return; }
      shown = true;
      const x = lastD && puffDevice(lastD);
      if (x && x.heating && !quick && update) update(lastD);
    }, 250);
    update = (d) => {
      lastD = d;
      const p = puffNow(d), x = puffDevice(d);
      swap.hidden = !puffOther(p);
      setText(title, t.label || (x ? x.name || x.product : 'Puffco'));
      const down = !x || !!x.reconnecting;
      node.classList.toggle('missing', down);
      node.classList.remove('reconnecting');
      live.hidden = down;
      empty.hidden = !down;
      if (down) {
        if (quick) quickEnd(false);
        setText(battery, '');
        setText(status, '');
        node.style.removeProperty('--puff-now');
        const list = (p && p.devices) || [];
        const paired = (x && list.find((v) => v.address === x.address)) || list.find((v) => v.paired && v.address === p.chosen) || list.find((v) => v.paired);
        const ready = list.find((v) => !v.paired && v.pairingMode);
        if (x && connectingUntil) connectingUntil = 0;
        if (connectingUntil && p && p.error && p.tries > triesAt) connectingUntil = 0; // the attempt asked for has failed
        const connecting = Date.now() < connectingUntil;
        const nameOf = (v) => (v ? v.name || v.product || 'Puffco' : 'Puffco');
        let name, words, why = '', button = null, busy = false;
        if (!p) { name = 'Puffco'; words = 'Starting…'; busy = true; }
        else if (p.radio) { name = 'Puffco'; words = p.radio; }
        else if (x && x.reconnecting) { name = nameOf(x); words = 'Reconnecting…'; busy = true; }
        else if (paired && (connecting || !p.error)) { name = nameOf(paired); words = 'Connecting…'; busy = true; }
        else if (paired) { name = nameOf(paired); words = 'Not connected'; why = puffWhy(p.error); button = 'Reconnect'; }
        else if (ready) { name = nameOf(ready); words = 'In pairing mode'; button = 'Pair'; }
        else if (list.length) { name = 'Puffco'; words = 'Not paired'; why = 'Put it in pairing mode to pair it with this PC'; }
        else { name = 'Puffco'; words = 'Not connected'; why = 'Wake your Peak or Proxy and bring it near this PC'; }
        setText(barName, name);
        setText(barWords, words);
        setText(barWhy, why);
        barWhy.hidden = !why;
        spin.hidden = !busy;
        empty.classList.toggle('busy', busy);
        barButton.hidden = !button;
        if (button) setText(barButton.lastChild, button);
        const glyph = button === 'Pair' ? 'link' : 'bluetooth';
        if (barButton.dataset.icon !== glyph) { barButton.dataset.icon = glyph; barButton.firstChild.replaceWith(icon(glyph)); }
        barAction = button === 'Reconnect' ? () => { connectingUntil = Date.now() + 30000; triesAt = (p && p.tries) || 0; puffAct('reconnect', {}); spin.hidden = false; setText(barWords, 'Connecting…'); barButton.hidden = true; }
          : button === 'Pair' ? async () => { toast('Pairing…'); const r = await puffAct('pair', { address: ready.address }); if (r) toast(String(r)); } : null;
        return;
      }
      connectingUntil = 0;
      if (quick && x.heating) quickEnd(false); // started from elsewhere: show the cycle
      quickBtn.hidden = !!x.heating;
      const running = x.running && (p.custom || []).find((c) => c.id === x.running);
      const chosen = x.profile >= 0 && x.profiles ? x.profiles[x.profile] : null;
      const now = running || chosen;
      // The glow and the ring take the chosen profile's colour; a mood light (several colours) glows violet.
      const colour = now ? now.color : null;
      if (colour) node.style.setProperty('--puff-now', colour); else if (now && now.mood) node.style.setProperty('--puff-now', '#b07cff'); else node.style.removeProperty('--puff-now');
      const tiny = spot.w < 5 && spot.h < 4; // no dial: the temperature goes up top
      const target = running ? running.temp : x.profile >= 0 ? (chosen && chosen.temp) : puffTarget;
      const cyc = x.heating ? puffCycle(x, target) : null;
      if (!x.heating) puffClock.state = x.stateId;
      setText(status, tiny ? puffTemp(x.heater, t) + (cyc && cyc.left !== null ? ' · ' + puffTime(cyc.left) : '') : now && !x.heating ? now.name || '' : x.state || '');
      setText(battery, puffHas(x.battery) ? (x.charging ? '⚡' : '') + Math.round(x.battery) + '%' : '');
      setText(temp, puffTemp(x.heater, t));
      if (quick) { // the ring is being set: the readings wait
        setText(status, now && !x.heating ? now.name || '' : x.state || '');
        setText(battery, puffHas(x.battery) ? (x.charging ? '⚡' : '') + Math.round(x.battery) + '%' : '');
        qDraw();
        return;
      }
      setText(state, x.heating ? x.state + (running ? ' · ' + running.name : '') : x.state && x.state !== 'Ready' ? x.state : x.chargeText && x.charging ? x.chargeText : puffHas(x.dabs) && x.dabs > 0 ? '~' + Math.round(x.dabs) + ' dabs left' : x.state || '');
      setText(timer, cyc && cyc.pre ? (puffHas(target) ? 'to ' + puffTemp(target, t) : '') : cyc && cyc.left !== null ? puffTime(cyc.left) : now ? puffTemp(now.temp, t) + (puffHas(now.time) ? ' · ' + puffTime(now.time) : '') : '');
      // The ring: how far through the heat cycle; between cycles, how close the heater is to the chosen profile's heat.
      const share = cyc ? cyc.share : 0; // between cycles the ring rests empty
      // Preheating: an orange line fills the ring. Ready (the session): the orange closes the circle and a green line
      // runs round over it with the session's time, as in Puffco's app.
      const enjoy = !!x.heating && x.stateId === 8;
      node.classList.toggle('preheat', !!(cyc && cyc.pre));
      node.classList.toggle('enjoy', enjoy);
      const fill = enjoy ? 100 : Math.round(clamp(share || 0, 0, 1) * 1000) / 10;
      arc.setAttribute('stroke-dasharray', fill + ' ' + (100 - fill));
      arc.style.opacity = fill ? '' : '0'; // a round cap would leave a dot at zero
      const lap = enjoy ? Math.round(clamp(share || 0, 0, 1) * 1000) / 10 : 0;
      session.setAttribute('stroke-dasharray', lap + ' ' + (100 - lap));
      session.style.opacity = lap ? '' : '0';
      node.classList.toggle('heating', !!x.heating);
      if (!heat.classList.contains('armed')) setText(heat.lastChild, x.heating ? 'Stop' : 'Start');
      stealth.classList.toggle('on', !!x.stealth);
      lantern.classList.toggle('on', !!x.lantern);
      const vName = x.vaporOk && chosen ? puffVaporName(chosen.vapor) : '';
      vaporBtn.hidden = !vName || !!x.heating;
      const inSession = !!x.heating && x.stateId === 8;
      addHeatBtn.hidden = addTimeBtn.hidden = !inSession;
      setText(addHeatBtn.lastChild, puffAdd(puffHas(x.boostTemp) ? x.boostTemp : 5));
      setText(addTimeBtn.lastChild, Math.round(puffHas(x.boostTime) ? x.boostTime : 10) + ' s');
      setText(vaporBtn.lastChild, vName || 'Vapour');
      // The device's four, then the pinned extra profiles (tap twice: those start heating). Never redrawn under a half-confirmed tap.
      const pinned = t.noExtras ? [] : puffPinned(p);
      const next = JSON.stringify([x.profiles, x.profile, pinned, x.running, t.fahrenheit]);
      if (next !== profKey && !profiles.querySelector('.armed')) {
        profKey = next;
        const pill = (f, cls) => h('button.puffProfile' + cls + (f.color ? '' : f.mood || f.light ? '.mood' : ''), { style: f.color ? { '--puff': f.color } : {} },
          h('i.puffDot'), h('b', null, f.name || 'Profile'), h('span.sub', null, puffTemp(f.temp, t) + (puffHas(f.time) ? ' · ' + puffTime(f.time) : '') + (x.vaporOk && puffVaporName(f.vapor) ? ' · ' + puffVaporName(f.vapor) : '')));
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
    return update;
  }
};

CATALOG.push(
  ['Puffco', 'Puffco', 'bolt', { type: 'puffco', w: 6, h: 5 }],
  ['Puffco', 'Puffco profiles, lights and pairing', 'bolt', { type: 'menu', what: 'puffco', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): state and battery ---------- */
barSummaryPart('puffco', 'puffco', { label: 'Puffco: state and battery', group: 'Puffco', quiet: ['Not connected', 'Reconnecting…', '–'] });

/* ---------- Dab tracker and cleaning reminder (companion\PuffcoDabs.cs) ---------- */
// Counts come from the device's own odometer; the companion keeps a day-by-day history per device on this PC. The
// cleaning reminder works as in puffco.app: every 100 dabs unless set otherwise (or every so many days), and "Cleaned"
// only saves the current count here. Nothing is written to the device.

// The tracker for the connected Puffco (or the last one seen); null until a device has been counted once.
const puffDabs = (d) => { const p = puffNow(d), k = p && p.tracker; return k && puffHas(k.total) ? k : null; };
const puffDays = (n) => (n === 1 ? '1 day' : n + ' days');
// "34 of 100 since cleaning", "Time to clean", or the days when the reminder goes by days only.
function puffCleanLine(k) {
  if (k.due) return 'Time to clean';
  if (k.every > 0) return k.since + ' of ' + k.every + ' since cleaning';
  return k.since + ' since cleaning' + (k.cleanDays > 0 ? ' · ' + puffDays(k.daysSince) + ' ago' : '');
}
// As in puffco.app: green with over a quarter left, yellow over a tenth, then red.
function puffCleanTone(k) {
  if (k.due) return '#ff5a50';
  if (!(k.every > 0)) return '#30a46c';
  const left = (k.every - k.since) / k.every;
  return left >= 0.26 ? '#30a46c' : left >= 0.1 ? '#f5a524' : '#ff5a50';
}
const puffCleaned = async () => { if (await puffAct('dabsCleaned', {}) !== undefined) toast('Marked as cleaned. Counting from zero.'); };
const puffSnooze = async () => { if (await puffAct('dabsSnooze', {}) !== undefined) toast('Reminding you again in 10 dabs.'); };

function puffDabsSheet() {
  return openSheet('Dabs and cleaning', async () => {
    const k = puffDabs();
    if (!k) return [{ title: 'Nothing counted yet', sub: 'Connect your Puffco once and its dabs are counted from then on', icon: 'bluetooth' }];
    const rows = [
      { heading: k.connected ? 'Counted on this PC' : 'Last seen', note: 'From the device\'s own count; the history is kept on this PC.' },
      { title: k.today + ' today · ' + k.week + ' this week', sub: 'Average ' + k.average + ' a day' + (k.averageFrom === 'device' ? ' (the device\'s lifetime average)' : ' over ' + puffDays(k.trackedDays)), icon: 'calendar' },
      { title: k.total.toLocaleString() + ' in all', sub: 'Since the device was new', icon: 'bolt' },
      { heading: 'Cleaning', note: puffCleanLine(k) + ' · last cleaned ' + (k.daysSince < 1 ? 'today' : puffDays(k.daysSince) + ' ago') },
      { title: 'Mark as cleaned', sub: 'Starts the count again from zero', icon: 'check', confirm: true, tap: puffCleaned }
    ];
    if (k.due) rows.push({ title: 'Remind me later', sub: 'In 10 more dabs' + (k.cleanDays > 0 ? ', or tomorrow' : ''), icon: 'clock', tap: puffSnooze });
    rows.push({ heading: 'Remind me every', note: 'Puffco suggests every 100 dabs.' });
    for (const n of [25, 50, 75, 100, 150, 200, 0]) rows.push({ title: n ? n + ' dabs' : 'Not by dabs', icon: 'rule', choice: 'every', active: (k.every || 0) === n, stay: true,
      tap: () => puffAct('dabsSettings', { every: n }) });
    rows.push({ heading: 'And every', note: 'Whichever comes first.' });
    for (const n of [0, 3, 7, 14, 30]) rows.push({ title: n ? puffDays(n) : 'Not by days', icon: 'calendar', choice: 'days', active: (k.cleanDays || 0) === n, stay: true,
      tap: () => puffAct('dabsSettings', { days: n }) });
    return rows;
  });
}

// Pop-up (with its own sound under Sounds, Puffco: Time to clean) once per reminder, while a Puffco or dab tile is on
// this panel and its "Pop-up when it is time to clean" is on. Snoozing or marking as cleaned starts a new reminder.
function checkPuffClean() {
  const tiles = tilesOfType('puffco').concat(tilesOfType('puffcoDabs'));
  if (!tiles.length) return;
  const k = puffDabs();
  if (!k || !k.due) return;
  let shown = '';
  try { shown = localStorage.getItem('puffCleanShown') || ''; } catch (e) { }
  if (shown === k.dueId) return;
  try { localStorage.setItem('puffCleanShown', k.dueId); } catch (e) { }
  if (!tiles.some((t) => !t.noClean)) return;
  devAlert({ kind: 'puffco', mark: '🧽', word: 'TIME TO CLEAN', line: (puffDevice() && (puffDevice().name || puffDevice().product)) || 'Puffco',
    sub: k.dueWhy === 'days' ? puffDays(k.daysSince) + ' since the last clean' : k.since + ' dabs since the last clean', color: '#2de2ff',
    tap: () => puffDabsSheet(), more: ['Cleaned', puffCleaned] });
  alertSound('puffco', 'clean:' + k.dueId);
}
setInterval(() => { try { if (S.config) checkPuffClean(); } catch (e) { console.error(e); } }, 3000);

TYPES.puffcoDabs = {
  fields: [['label', 'Title', 'text'], ['days', 'Chart', 'select', () => [['', 'Last 7 days'], ['30', 'Last 30 days']]], ['noClean', 'Pop-up when it is time to clean', 'checkOff']],
  compact: { label: 'Dabs', icon: 'calendar', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const k = puffDabs(d); return !k ? 'Not counted yet' : k.due ? 'Time to clean' : k.today + ' today'; } },
  build(t, node, spot) {
    node.classList.add('puffDabs');
    const title = h('b'), status = h('span.sub');
    const stat = (label) => { const v = h('b'); return [h('div.pdStat', null, v, h('span.sub', null, label)), v]; };
    const [todayBox, today] = stat('today'), [weekBox, week] = stat('this week'), [avgBox, avg] = stat('a day'), [totalBox, total] = stat('in all');
    const chart = h('div.pdChart', { 'aria-hidden': 'true' });
    const meter = h('i.pdMeter', null, h('i'));
    const cleanText = h('span.pdCleanText');
    const cleaned = h('button.pdCleaned', null, icon('check'), h('span', null, 'Cleaned'));
    puffConfirm(cleaned, () => 'Cleaned', 'Tap again', puffCleaned);
    const snooze = h('button', { onclick: puffSnooze }, icon('clock'), h('span', null, 'Later'));
    const clean = h('div.pdClean', null, h('div.pdCleanTop', null, cleanText, snooze, cleaned), meter);
    const empty = h('div.pdEmpty', null, h('b', null, 'Not counted yet'), h('span.sub', null, 'Connect your Puffco once and its dabs are counted from then on.'));
    const body = h('div.pdBody', null, h('div.pdStats', null, todayBox, weekBox, avgBox, totalBox), chart, clean);
    node.append(h('div.top', null, icon('calendar'), title, status, press('more', 'Dabs and cleaning', () => puffDabsSheet())), body, empty);
    node.classList.toggle('short', spot.h < 4);
    let key = '';
    return (d) => {
      const k = puffDabs(d);
      setText(title, t.label || 'Dabs');
      body.hidden = !k; empty.hidden = !!k;
      if (!k) { setText(status, ''); return; }
      const n = t.days === '30' ? 30 : 7;
      const next = JSON.stringify([k, n, spot.w]);
      if (next === key) return;
      key = next;
      setText(status, k.connected ? '' : 'last seen');
      setText(today, String(k.today)); setText(week, String(k.week)); setText(avg, String(k.average)); setText(total, k.total.toLocaleString());
      const days = (k.days || []).slice(-n), top = Math.max(1, ...days);
      // Each bar has its day under it: the weekday over 7 days ("Mon", or "M" on a narrow tile), and over 30 days
      // the date every seventh day counting back from today, so the bars read as days.
      const dayOf = (i) => new Date(Date.now() - (days.length - 1 - i) * 86400000);
      const label = (i) => (n === 7 ? dayOf(i).toLocaleDateString(undefined, { weekday: spot.w >= 4 ? 'short' : 'narrow' })
        : (days.length - 1 - i) % 7 === 0 ? String(dayOf(i).getDate()) : '');
      chart.replaceChildren(...days.map((v, i) => h('div.pdDay', null,
        h('div.pdBar', null, h('i' + (i === days.length - 1 ? '.today' : ''), { style: { height: Math.max(3, Math.round(v / top * 100)) + '%' }, title: v + ' dabs' })),
        h('span.pdDayName', null, label(i)))));
      setText(cleanText, puffCleanLine(k));
      node.style.setProperty('--pd-tone', puffCleanTone(k));
      node.classList.toggle('due', !!k.due);
      meter.firstChild.style.width = (k.every > 0 ? Math.min(100, Math.round(k.since / k.every * 100)) : 0) + '%';
      meter.hidden = !(k.every > 0);
      snooze.hidden = !k.due;
    };
  }
};
CATALOG.push(['Puffco', 'Dab tracker and cleaning', 'calendar', { type: 'puffcoDabs', w: 5, h: 4 }]);

// Top bar part: dabs today, with a badge when it is time to clean (a tap opens the sheet).
barPart('puffcoDabs', { label: 'Puffco: dabs today and cleaning', group: 'Puffco', icon: 'calendar', cells: 3,
  render(node) {
    const text = h('span.bpText'), badge = h('span.pdBadge', null, 'Clean');
    node.append(icon('calendar'), text, badge);
    return (d) => {
      const k = puffDabs(d);
      node.hidden = !k;
      if (!k) return;
      setText(text, k.today + (k.today === 1 ? ' dab today' : ' dabs today'));
      badge.hidden = !k.due;
    };
  },
  tap: () => puffDabsSheet() });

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

// The heat cycle between readings, as Puffco's app shows it. Preheating: the ring is the device's own climb to the heat
// being run (x.warm, worked out in the companion), and closes only when the device says ready. Its preheat time is an
// estimate and only fills in when no target is known. Heating: the countdown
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
    if (puffHas(x.warm)) return { share: Math.min(0.99, x.warm), left: null, pre: true };
    const from = Math.min(puffHas(puffClock.from) ? puffClock.from : puffHas(x.heater) ? x.heater : 0, (target || 0) - 1);
    const warm = puffHas(target) && puffHas(x.heater) ? clamp((x.heater - from) / (target - from), 0, 1) : 0;
    return { share: Math.min(0.95, Math.max(timed ? e / x.total : 0, warm)), left: null, pre: true };
  }
  if (!x.heating || !timed) return null;
  return { share: e / x.total, left: x.total - e, pre: false };
}

// What the device is aiming for: the profile's heat (base), and the target now, which a boost or added heat moves up.
function puffAim(x, fallback) {
  const base = puffHas(x.base) && x.base > 0 ? x.base : puffHas(fallback) ? fallback : null;
  const target = Math.max(puffHas(x.target) ? x.target : 0, base === null ? 0 : base + (x.heating && puffHas(x.addedHeat) ? x.addedHeat : 0)) || null;
  return { base, target, boosted: !!x.heating && base !== null && target > base + 0.5 };
}
// Where a heat has got to, which sets its colour: climb (blue), on (green), boost (red) or end (the last cooling seconds).
// Leaving "on" takes a bigger drop than reaching it, so a degree or two of wobble does not flicker the colour.
function puffPhase(x, aim, was) {
  if (!x.heating) return '';
  if (x.stateId === 9) return 'end';
  const left = puffHas(x.total) && puffHas(x.elapsed) ? x.total - x.elapsed : null, closing = x.stateId === 8 && left !== null && left < 8;
  if (closing && puffHas(x.heater) && aim.target && x.heater < aim.target - 8) return 'end'; // the heater lets go before the time is up, boosted or not
  if (aim.boosted) return 'boost';
  if (puffHas(x.heater) && aim.target && x.heater >= aim.target - (was === 'on' ? 8 : 4)) return 'on';
  return closing ? 'end' : 'climb';
}
const PUFF_PHASES = { climb: 'Heating up', on: 'On target', boost: 'Boosted', end: 'Finishing' };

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
// The last moods and lights shown on the lantern from this screen, newest first: { name, args, colors, mode }.
const PUFF_MOODS_KEY = 'cc-puffco-moods';
let puffRecent = (() => { try { const x = JSON.parse(localStorage.getItem(PUFF_MOODS_KEY) || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } })();
function puffRemember(args, name) {
  const saved = args.light && ((puffNow() || {}).presets || []).find((l) => l.id === args.light);
  const colors = (args.colors || (saved && saved.colors) || [args.color || (saved && saved.color)]).filter(Boolean), mode = args.mode || (saved && saved.mode) || '';
  puffRecent = [{ name, args, colors, mode }, ...puffRecent.filter((m) => m.name !== name)].slice(0, 10);
  try { localStorage.setItem(PUFF_MOODS_KEY, JSON.stringify(puffRecent)); } catch (e) { /* storage off: they last until a reload */ }
}
const puffShow = async (args, label) => {
  const r = await puffAct('show', args);
  if (r !== undefined && label) { toast(label + ' on the lantern'); if (label !== 'Trying it') puffRemember(args, label); }
  return r;
};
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

// The Puffco sheet: a line about the device, then four tabs. Everything here also shows inside a menu tile.
let puffTab = 'profiles';
const PUFF_TABS = [['profiles', 'Profiles', 'bolt'], ['lights', 'Lights', 'light'], ['heat', 'Boost and alerts', 'gauge'], ['devices', 'Devices', 'bluetooth']];
const puffPaint = (colors, mode) => (mode === 'rainbow' ? 'conic-gradient(#ff4d6d, #ffb84d, #5ee07a, #4dc3ff, #b07cff, #ff4d6d)'
  : colors && colors.length > 1 ? 'linear-gradient(135deg, ' + colors.join(', ') + ')' : (colors && colors[0]) || 'conic-gradient(#ff4d6d, #ffb84d, #5ee07a, #4dc3ff, #b07cff, #ff4d6d)');

function puffToggle(title, sub, on, tap) {
  return h('button.puffToggle' + (on ? '.on' : ''), { role: 'switch', 'aria-checked': String(!!on), onclick: tap }, h('div', null, h('b', null, title), sub ? h('span.sub', null, sub) : null), h('i'));
}
const puffSection = (title, note, ...kids) => h('section.puffSec', null, h('div.puffSecHead', null, h('b', null, title), note ? h('span.sub', null, note) : null), ...kids);
const puffPill = (glyph, label, tap, cls) => h('button.pill' + (cls === undefined ? '.quiet' : cls), { onclick: tap }, icon(glyph), h('span', null, label));

function puffTabProfiles(p, x, u) {
  const card = (f, on, vapour, ...actions) => h('div.puffCard' + (on ? '.on' : '') + (f.color ? '' : '.mood'), { style: f.color ? { '--puff': f.color } : {} },
    h('div.puffCardTop', null, h('i.puffDot'), h('b', null, f.name || 'Profile')),
    h('div.puffCardHeat', null, h('b', null, puffTemp(f.temp, u)), h('span', null, puffHas(f.time) ? puffTime(f.time) : '')),
    h('span.sub', null, vapour || (f.color ? 'Its own colour' : f.mood || f.light ? 'Mood light' : 'No light of its own')),
    h('div.puffCardButtons', null, ...actions));
  const out = [];
  if (x) out.push(puffSection('On ' + (x.name || x.product), x.heating ? 'Heating now. A change applies to the next heat.' : 'Start on the tile runs the one in use.', h('div.puffCards', null, ...(x.profiles || []).map((f, i) => {
    const named = Object.assign({}, f, { name: f.name || 'Profile ' + (i + 1) });
    return card(named, x.profile === i, x.vaporOk ? puffVaporName(f.vapor) : '',
      x.profile === i ? h('span.puffInUse', null, icon('check'), 'In use') : h('button', { onclick: () => puffAct('profile', { index: i }) }, 'Use'),
      h('button', { onclick: () => puffEditor({ title: 'Profile ' + (i + 1), index: i, name: f.name, temp: f.temp, time: f.time, vapor: x.vaporOk ? f.vapor : undefined }) }, 'Edit'));
  }))));
  const extras = puffPinned(p).concat((p.custom || []).filter((c) => !(c.pin > 0)));
  out.push(puffSection('Extra profiles on this PC', 'As many as you like. They run without changing the four on the device.',
    extras.length ? h('div.puffCards', null, ...extras.map((c) => {
      const go = h('button.puffGo', null, 'Heat');
      puffConfirm(go, () => 'Heat', 'Tap again', () => puffAct('runCustom', { id: c.id }));
      go.disabled = !x || !!x.heating;
      return card(c, x && x.running === c.id, (puffHas(c.vapor) && puffVaporName(c.vapor) || '') + (c.pin ? (puffVaporName(c.vapor) ? ', on the tile' : 'On the tile') : ''), go, h('button', { onclick: () => puffCustomSheet(c) }, 'Options'));
    })) : null,
    h('div.puffRow', null, puffPill('add', 'New profile', () => puffEditor({ title: 'New profile', custom: true }), ''),
      x ? puffPill('copy', 'Copy one from the device', () => openSheet('Copy a profile', async () =>
        (x.profiles || []).map((f, i) => ({ title: f.name || 'Profile ' + (i + 1), sub: puffTemp(f.temp, u) + ' · ' + puffTime(f.time), color: f.color || undefined, icon: 'copy', tap: () => puffAct('copyProfile', { index: i }) })), true)) : null)));
  return out;
}

function puffTabLights(p, x) {
  const out = [];
  const chip = (name, sub, paint, tap) => h('button.puffMood', { onclick: tap }, h('i', { style: { background: paint } }), h('div', null, h('b', null, name), h('span.sub', null, sub)));
  if (x) {
    const bright = h('input', { type: 'range', min: 15, max: 100, step: 5, value: x.brightness || 100, 'aria-label': 'Brightness' }), shown = h('b', null, (x.brightness || 100) + '%');
    bright.oninput = () => setText(shown, bright.value + '%');
    bright.onchange = () => { bright.blur(); puffAct('brightness', { value: Number(bright.value) }); };
    out.push(puffSection('Lantern', null, h('div.puffPair', null,
      puffToggle('Lantern', x.lanternMood ? 'Showing a mood' : x.lanternColor ? 'Showing one colour' : '', x.lantern, () => puffAct('lantern', { on: !x.lantern })),
      puffToggle('Stealth', 'Lights off while it heats', x.stealth, () => puffAct('stealth', { on: !x.stealth }))),
      h('label.puffSlide', null, icon('brightness'), h('span', null, 'Brightness'), bright, shown),
      h('div.puffRow', null, puffPill('palette', 'Choose a colour', () => puffLightPopup('lantern', 'Lantern light')), puffPill('add', 'Make a mood', () => puffMoodMaker()),
        puffPill('shuffle', 'Surprise me', () => { const m = puffRandomMood(); puffShow(m, 'Random ' + PUFF_MOODS.find((k) => k[0] === m.mode)[1]); }))));
    // The lantern copies one Nanoleaf light, as Prism does (soundmore.js prismPage).
    const f = p.follow;
    if (f) {
      const light = f.lights.some((l) => l.id === f.light) ? f.light : (f.lights[0] || {}).id;
      const sw = puffToggle('Follow Nanoleaf', !f.lights.length ? 'Connect a Nanoleaf light over Wi-Fi first' : f.on && f.note ? f.note : 'The lantern copies its colours, brightness and on or off', f.on, () => puffAct('follow', { value: !f.on, light }));
      sw.disabled = !f.lights.length;
      out.push(puffSection('Copy a Nanoleaf light', 'Waits during a heat. Choosing a light by hand stops it.', h('div.puffPair', null, sw),
        f.lights.length > 1 ? h('div.puffRow', null, ...f.lights.map((l) => puffPill(l.id === light ? 'check' : 'light', l.name, () => puffAct('follow', { value: f.on, light: l.id }), l.id === light ? '' : undefined))) : null));
    }
    out.push(puffSection('Ready-made moods', 'Tap one to see it on the lantern.', h('div.puffMoods', null, ...PUFF_READY.map(([name, mode, colors, tempo]) =>
      chip(name, PUFF_MOODS.find((k) => k[0] === mode)[1], puffPaint(colors, mode), () => puffShow({ mode, colors, tempo: tempo || 0.35 }, name))))));
  }
  const saved = p.presets || [];
  if (saved.length || x) out.push(puffSection('Saved lights', saved.length ? 'Tap one to use, edit or delete it.' : 'Nothing saved yet. Make a mood, or keep the ones already on the device.',
    saved.length ? h('div.puffMoods', null, ...saved.map((l) => chip(l.name, l.mode ? PUFF_MOODS.find((m) => m[0] === l.mode)[1] + ', made here' : l.peak && l.proxy ? 'Fits both' : l.proxy ? 'From the Proxy' : 'From the Peak',
      l.mode ? puffPaint(l.colors, l.mode) : puffPaint(l.colors), () => puffPresetSheet(l)))) : null,
    x ? h('div.puffRow', null, puffPill('download', 'Keep every mood from the device', async () => { const n = await puffAct('saveAllLights', {}); if (n !== undefined) toast(n ? 'Kept ' + n + (n === 1 ? ' mood' : ' moods') : 'Nothing new to keep'); }),
      puffPill('download', 'Save one light', () => openSheet('Save which light?', async () => puffTargets(x).map(([target, label]) => ({ title: label, icon: 'light', tap: () => puffSaveLight(target, label + ' light') })), true))) : null));
  return out;
}

// Boost amounts, then the options every Puffco tile on this panel shares.
function puffTabHeat(p, x, u) {
  const out = [];
  if (x && puffHas(x.boostTemp)) {
    const v = { temp: x.boostTemp, time: puffHas(x.boostTime) ? x.boostTime : 15 };
    out.push(puffSection('Boost', 'What the + buttons and a double press on the device add. The same for every profile.', h('div.puffPair', null,
      puffStepper('Extra heat', v.temp, [1, 20], u.fahrenheit ? 1 / 1.8 : 1, (c) => '+' + (u.fahrenheit ? Math.round(c * 1.8) + '°F' : Math.round(c) + '°C'), (c) => { v.temp = c; }),
      puffStepper('Extra time', v.time, [1, 60], 1, (s) => '+' + Math.round(s) + ' s', (s) => { v.time = Math.round(s); })),
      h('div.puffRow', null, puffPill('check', 'Save boost', async () => { if (await puffAct('boost', v) !== undefined) toast('Boost saved'); }, ''))));
  }
  const tiles = tilesOfType('puffco');
  if (tiles.length) {
    // key: a tile option; off: the option is kept as "no..." so set means off.
    const option = (title, sub, key, off) => {
      const on = off ? !tiles.every((t) => t[key]) : tiles.some((t) => t[key]);
      return puffToggle(title, sub, on, () => { const set = off ? on : !on; tiles.forEach((t) => { if (set) t[key] = true; else delete t[key]; }); save(); layout(); puffRedraw(); });
    };
    out.push(puffSection('Tell me when', 'Pop-ups on this panel. Their sounds are under Sounds.', h('div.puffPair', null,
      option('It is ready', 'Preheat done', 'noReady', true), option('A session is ending', '10 seconds left', 'noEnding', true), option('The battery is low', '20% or less', 'noLowBattery', true),
      option('It is fully charged', '', 'noCharged', true), option('It is time to clean', '', 'noClean', true),
      puffToggle('It is ready to swab', (PUFF_SWAB.find((s) => s[0] === ((tiles.find((t) => t.swab) || {}).swab || '')) || PUFF_SWAB[0])[1], tiles.some((t) => t.swab), () => { const on = tiles.some((t) => t.swab); tiles.forEach((t) => { if (on) delete t.swab; else t.swab = '1'; }); save(); layout(); puffRedraw(); }))));
    out.push(puffSection('On the tile', null, h('div.puffPair', null, option('Heat colours', 'Blue heating, green on target, red boosted', 'noHeat', true),
      option('Pinned extra profiles', 'Next to the four on the device', 'noExtras', true), option('Fahrenheit', '', 'fahrenheit', false))));
  }
  const k = puffDabs();
  if (k) out.push(puffSection('Dabs and cleaning', null, h('button.puffLine', { onclick: () => puffDabsSheet() }, icon('calendar'), h('div', null, h('b', null, k.today + ' today, ' + k.week + ' this week'), h('span.sub', null, puffCleanLine(k))), h('span.puffMore', null, 'Open'))));
  return out;
}

function puffTabDevices(p, x) {
  const line = (d) => {
    const what = d.name || d.product;
    const b = d.active ? h('span.puffInUse', null, icon('check'), x && x.reconnecting ? 'Reconnecting' : 'Connected')
      : d.paired ? puffPill('bluetooth', 'Connect', () => (p.chosen === d.address ? (toast('Connecting…'), puffAct('reconnect', {})) : puffSwitch(d)))
        : d.pairingMode ? puffPill('link', 'Pair', async () => { toast('Pairing with ' + what + '…'); const r = await puffAct('pair', { address: d.address }); toast(String(r || '')); }, '') : null;
    return h('div.puffLine' + (d.active ? '.on' : ''), null, icon('bluetooth'), h('div', null, h('b', null, what), h('span.sub', null, d.product + (d.paired ? (d.active || !p.error || p.chosen !== d.address ? ', paired' : '. ' + puffWhy(p.error)) : d.pairingMode ? ', in pairing mode now' : ', not paired. Put it in pairing mode to pair it.'))), b);
  };
  const list = p.devices || [];
  return [puffSection('Your Puffcos', 'Pair each one once. After that it connects by itself.', ...(list.length ? list.map(line) : [h('p.sub', null, p.radio || 'None found. Wake your Peak or Proxy and bring it near this PC.')]), p.pairing ? h('p.sub', null, 'Last pairing: ' + p.pairing) : null),
    puffSection('Connection', null, h('div.puffPair', null,
      puffToggle('Stay connected', p.stay !== false ? 'Always ready here. Your phone app cannot connect meanwhile.' : 'Let go after 2 minutes off screen, so your phone app can connect.', p.stay !== false, () => puffAct('stay', { on: p.stay === false })),
      puffToggle('Any paired device', p.chosen ? 'Off: only the one you last chose' : 'Connects to whichever is in range', !p.chosen, () => { const d = (p.devices || []).find((v) => v.active) || (p.devices || []).find((v) => v.paired); puffAct('use', { address: p.chosen ? '' : d ? d.address : '' }); })))];
}

let puffRedraw = () => {};
// back: where its Back button goes, when it was opened from another page.
function puffcoSheet(back) {
  puffUsedAt = Date.now();
  const inline = inlineSheet;
  inlineSheet = null;
  if (inline && inline.querySelector('.puffSheet')) return; // already in the tile, and it keeps itself fresh
  let node;
  if (inline) node = inline;
  else {
    $('sheet').replaceChildren(); $('sheet').hidden = true;
    const pop = popup('Puffco');
    pop.node.classList.add('wide');
    if (typeof back === 'function') pop.node.querySelector('.sheetTop button').addEventListener('click', back);
    node = pop.body;
  }
  const head = h('div.puffHead'), tabs = h('div.puffTabs', { role: 'tablist' }), body = h('div.puffPane');
  const root = h('div.puffSheet', null, head, tabs, body);
  node.replaceChildren(root);
  let key = '';
  const draw = (force) => {
    const p = puffNow() || {}, x0 = puffDevice(), x = x0 && !x0.reconnecting ? x0 : null, u = puffUnits();
    const live = x0 ? [x0.name, x0.reconnecting, x0.state, Math.round(x0.battery || 0), x0.charging] : null;
    const next = JSON.stringify([puffTab, live, x && [x.profiles, x.profile, x.stealth, x.lantern, x.lanternColor, x.lanternMood, x.brightness, x.boostTemp, x.boostTime, x.running], p.custom, (p.presets || []).map((l) => [l.id, l.name]),
      (p.devices || []).map((d) => [d.address, d.name, d.active, d.paired, d.pairingMode]), p.chosen, p.stay, p.follow, p.error, p.pairing, p.radio, u, tilesOfType('puffco').map((t) => [t.swab, t.noReady, t.noEnding, t.noLowBattery, t.noCharged, t.noClean, t.noHeat, t.noExtras])]);
    // Never redrawn under a half-confirmed tap or a slider being dragged.
    if (!force && (next === key || body.querySelector('.armed') || body.querySelector('input:active, input:focus'))) return;
    key = next;
    const other = puffOther(p);
    head.replaceChildren(...[h('div', null, h('b', null, x0 ? x0.name || x0.product : 'Not connected'),
      h('span.sub', null, !x0 ? puffWhy(p.error) || p.radio || 'Wake your Puffco and bring it near this PC' : x0.reconnecting ? 'Reconnecting…' : x0.product + ', ' + String(x0.state || '').toLowerCase() + ', battery ' + Math.round(x0.battery || 0) + '%' + (x0.charging ? ', charging' : ''))),
      other ? puffPill('bluetooth', (x0 ? 'Switch to ' : 'Connect ') + (other.name || other.product), () => puffSwitch(other)) : null].filter(Boolean));
    tabs.replaceChildren(...PUFF_TABS.map(([id, label, glyph]) => h('button' + (puffTab === id ? '.on' : ''), { role: 'tab', 'aria-selected': String(puffTab === id), onclick: () => { puffTab = id; puffUsedAt = Date.now(); body.scrollTop = 0; draw(true); } }, icon(glyph), h('span', null, label))));
    body.replaceChildren(...{ profiles: puffTabProfiles, lights: puffTabLights, heat: puffTabHeat, devices: puffTabDevices }[puffTab](p, x, u));
  };
  puffRedraw = () => { if (root.isConnected) draw(true); };
  draw(true);
  const timer = setInterval(() => { if (!root.isConnected || $('sheet').hidden && !inline) return clearInterval(timer); draw(false); }, 700);
}

menus.puffco = ['Puffco', 'bolt', puffcoSheet];

/* ---------- Pop-ups ---------- */

// Ready (preheat done), a session ending, battery low, fully charged: each once per event, on whatever page shows.
// A Puffco tile turns each one off. To see them off its page the panel keeps reading the Puffco, which keeps it
// connected; "Let go" hands it back to the phone app instead.
SOUND_KINDS.push(['puffco', 'Puffco ready, ending, battery']);
SOUND_PARTS.puffco.push(['swab', 'Time to swab']);
SOUND_SUGGEST.puffco_swab = 'sparkle';
TILE_SHARE.puffco.push('swab');
const puffWas = { state: -1, saw: -1, ending: false, low: false, full: null, cycle: 0, ready: false, endedAt: 0, room: '', roomTill: 0, roomOff: false }; // full: null until first seen, so a Puffco already full on the charger does not pop

// Nothing is asked for here: a rule is not a screen. The companion reads slowly for it, and only with Stay connected on (Puffco.cs, Ruled).
watchFor({ group: 'Puffco (with Stay connected on)', needs: [], events: { 'puffco:start': { label: 'You start a heat' }, 'puffco:ready': { label: 'The Puffco is ready' }, 'puffco:end': { label: 'A session ends' } } });

const PUFF_SWAB = [['', 'Off'], ['1', '1 minute after a session'], ['2', '2 minutes after'], ['3', '3 minutes after'], ['5', '5 minutes after']];
// Once, so long after a session that got hot: the chamber is quickest to swab while still warm.
function puffSwab(tiles) {
  if (!puffWas.endedAt) return;
  const minutes = Number((tiles.find((t) => t.swab) || {}).swab) || 0;
  if (Date.now() - puffWas.endedAt < minutes * 60000) return;
  puffWas.endedAt = 0;
  if (!minutes) return;
  devAlert({ kind: 'puffco', mark: '🧽', word: 'SWAB IT NOW', line: 'A dry cotton swab round the chamber', sub: 'Warm, not hot. Let it cool before taking it apart', color: '#2de2ff' });
  alertSound('puffco', 'swab:' + Date.now());
}

// A light that follows a heat the person started: the profile's colour on the way up, green when ready, then back to how it was.
// It only ever follows. The light lets go by itself if this PC stops part-way.
function puffRoom(tiles, x) {
  const id = (tiles.find((t) => t.roomLight) || {}).roomLight || '', w = puffWas, now = Date.now();
  if (popout || S.editing || !slotIsReal()) return;
  const state = x && !x.reconnecting ? x.stateId : x ? w.state : -1; // a dropped link for a moment changes nothing
  if (!id || !(state === 7 || state === 8)) { if (w.room) lightLendEnd(w.room); w.room = ''; w.roomStep = 0; w.roomOff = false; return; }
  if (w.roomOff) return; // could not be reached, or was following the screen: left alone for this heat
  const left = state === 8 && puffHas(x.total) && puffHas(x.elapsed) ? Math.max(5, Math.ceil(x.total - x.elapsed)) : state === 8 ? 120 : 240;
  if (w.roomStep === state && now + left * 1000 < w.roomTill + 3000) return; // sent already, and no time added since
  const one = (x.profiles || [])[x.profile] || ((puffNow() || {}).custom || []).find((c) => c.id === x.running) || {};
  w.room = id; w.roomStep = state; w.roomTill = now + (left + 5) * 1000;
  lightLend(id, state === 8 ? '#12d63a' : /^#[0-9a-f]{6}$/i.test(one.color || '') ? one.color : '#1450ff', left + 5).then((r) => { if (r === undefined || (r && r.skipped)) { w.roomOff = true; w.room = ''; } });
}

// What the Puffco just did, for rules and the swab reminder, with or without a tile.
function puffEvents(x) {
  const w = puffWas, state = x && typeof x.stateId === 'number' ? x.stateId : -1;
  if (!x) w.saw = -1;
  if (state < 0 || state === w.saw) return;
  if (state === 7) happened('puffco:start', '');
  if (state === 8) { w.ready = true; if (w.saw === 7) happened('puffco:ready', ''); }
  if (state < 7 || state > 9) { if (w.saw >= 7) happened('puffco:end', ''); if (w.ready) w.endedAt = Date.now(); w.ready = false; }
  w.saw = state;
}

function checkPuffco() {
  const tiles = tilesOfType('puffco');
  puffEvents(puffDevice());
  if (!tiles.length) { puffWas.endedAt = 0; if (puffWas.room) puffRoom([], null); return; }
  const on = (key) => tiles.some((t) => !t[key]);
  // Off its page the panel stays connected for three minutes after the last tap, and through a heat cycle plus three
  // minutes after it ends, so Ready and ending still pop up; then it lets go so Puffco's phone app can connect.
  const x0 = puffDevice();
  if (x0 && x0.heating) puffWas.heatAt = Date.now();
  // One minute of asking here, then the companion's own two minutes before it lets go: three minutes in all.
  const keep = Date.now() - Math.max(puffUsedAt, puffWas.heatAt || 0) < 60000;
  if (keep) SEEN.add('puffco'); // asks the companion for the Puffco every poll, which keeps the link up
  const x = puffDevice();
  puffSwab(tiles);
  if (!x) { puffWas.state = -1; puffRoom(tiles, null); return; }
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
  puffRoom(tiles, x);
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
    ['noHeat', 'Blue, green and red heat colours', 'checkOff'],
    ['noReady', 'Pop-up when it is ready', 'checkOff'], ['noEnding', 'Pop-up when a session is ending', 'checkOff'],
    ['noLowBattery', 'Pop-up when the battery is low', 'checkOff'], ['noCharged', 'Pop-up when it is fully charged', 'checkOff'],
    ['noClean', 'Pop-up when it is time to clean', 'checkOff'],
    ['swab', 'Remind me to swab it', 'select', () => PUFF_SWAB], ['roomLight', 'Light that follows the heat', 'lendLight', () => lightLendList(tilesOfType('puffco').map((t) => t.roomLight))]],
  compact: { label: 'Puffco', icon: 'bolt', when: (s) => s.w <= 3 && s.h <= 2,
    // While it heats: the temperature against the target, then the time left. Otherwise the battery.
    summary: (d, t) => {
      const x = puffDevice(d);
      if (!x) return 'Not connected';
      if (x.reconnecting) return 'Reconnecting…';
      if (x.heating) {
        const aim = puffAim(x), cyc = puffCycle(x, aim.target);
        if (cyc && cyc.left !== null) return (aim.boosted ? 'Boosted ' : '') + puffTemp(x.heater, t) + ' · ' + puffTime(cyc.left);
        return puffTemp(x.heater, t) + (aim.target ? ' of ' + puffTemp(aim.target, t) : '');
      }
      return puffHas(x.battery) ? Math.round(x.battery) + '%' : '–';
    } },
  build(t, node, spot) {
    // Laid out like a temperature gauge: a notch marks the target and the heat climbs to it, blue on the way, green when it
    // is there, red while boosted (the notch moves up and the heat follows). The thin inner ring is the session time left. The
    // device's four profiles as glowing pills in their own colours, then the extra profiles and the controls.
    const title = h('b'), status = h('span.sub'), battery = h('span.puffBattery');
    const temp = h('b.puffTemp'), state = h('span.puffState'), timer = h('span.puffTimer');
    const dial = h('div.puffDial');
    dial.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle class="puffTrack" cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="75 25"/>'
      + '<circle class="puffArc" cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="0 100"/>'
      + '<circle class="puffSession" cx="50" cy="50" r="36.5" pathLength="100" stroke-dasharray="0 100"/>'
      + '<g class="puffNotch"><line x1="86" y1="50" x2="100" y2="50"/></g></svg><i class="puffRipple"></i>';
    const arc = dial.querySelector('.puffArc'), session = dial.querySelector('.puffSession'), notch = dial.querySelector('.puffNotch');
    const gauge = (c) => clamp((c - 20) / 330, 0, 1); // 20 to 350 °C round three quarters of a circle
    let phase = '', aimWas = null;
    const ripple = () => { dial.classList.remove('hit'); void dial.offsetWidth; dial.classList.add('hit'); };
    dial.append(h('div.puffCenter', null, temp, state), timer);
    const profiles = h('div.puffProfiles');
    // Not connected, or between connections: one slim bar in place of stale or empty readings.
    const spin = h('i.puffSpin'), barName = h('b'), barWords = h('span.sub'), barWhy = h('span.sub.puffWhy');
    const barButton = h('button.puffBarButton', null, icon('bluetooth'), h('span', null, 'Reconnect'));
    const empty = h('div.puffBar', null, spin, h('div.puffBarText', null, barName, barWords, barWhy), barButton);
    let connectingUntil = 0, triesAt = 0, barAction = null;
    barButton.onclick = () => { if (barAction) barAction(); };
    const heat = h('button.puffHeat', null, icon('bolt'), h('span', null, 'Start'));
    const stealth = h('button.puffExtra', { onclick: () => { const x = puffDevice(); if (x) puffAct('stealth', { on: !x.stealth }); } }, icon('moon'), h('span', null, 'Stealth'));
    const lantern = h('button.puffExtra', { onclick: () => { const x = puffDevice(); if (x) puffAct('lantern', { on: !x.lantern }); } }, icon('light'), h('span', null, 'Lantern'));
    puffConfirm(heat, () => { const x = puffDevice(); return x && x.heating ? 'Stop' : 'Start'; }, 'Tap again',
      () => puffAct('heat', { on: true }));
    // Starting takes a second tap; stopping is the safe way round, so it is one tap at any moment while it heats.
    const start = heat.onclick;
    heat.onclick = () => { const x = puffDevice(); if (!x || !x.heating) return start(); heat.classList.remove('armed'); return puffAct('heat', { on: false }); };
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
      const f = clamp(qFrac(), 0, 1), fill = Math.round(f * 750) / 10, a = 1.5 * Math.PI * f;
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
      node.dataset.heat = ''; session.style.opacity = '0'; notch.style.opacity = '0';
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
    // Drag (or tap) round the gauge: lower left is the lowest, lower right the highest; the gap below goes to the nearer end.
    const qAt = (e) => {
      const r = dial.getBoundingClientRect();
      const turn = (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) / (2 * Math.PI) - 0.375 + 2) % 1;
      let f = turn <= 0.75 ? turn / 0.75 : turn < 0.875 ? 1 : 0;
      if (qLast !== null && qLast > 0.75 && f < 0.25) f = 1; else if (qLast !== null && qLast < 0.25 && f > 0.75) f = 0;
      qLast = f; qSet(f); qDraw();
    };
    dial.addEventListener('pointerdown', (e) => { if (!quick || quick.step === 'go') return; e.preventDefault(); e.stopPropagation(); puffUsedAt = Date.now(); dial.setPointerCapture(e.pointerId); qLast = null; qAt(e); });
    dial.addEventListener('pointermove', (e) => { if (quick && quick.step !== 'go' && dial.hasPointerCapture(e.pointerId)) { e.stopPropagation(); qAt(e); } });
    // A row of lights for the lantern on a wide tile: the last ones used, then ready-made ones until the row is full.
    const moods = spot.w >= 10 && spot.h >= 4 ? h('div.puffRecent', { 'aria-label': 'Lantern lights' }) : null;
    let moodKey = '';
    if (moods && spot.h === 4) node.classList.add('puffLow'); // three profiles to a row, so both rows and the lights fit
    const drawMoods = (p, x) => {
      moods.hidden = spot.h === 4 && (x.profiles || []).length + (t.noExtras ? 0 : puffPinned(p).length) > 6;
      const fits = (m) => !m.args.light || puffFits(p, x).some((l) => l.id === m.args.light);
      const last = puffRecent.filter(fits), ready = PUFF_READY.map(([name, mode, colors, tempo]) => ({ name, mode, colors, args: { mode, colors, tempo: tempo || 0.35 } })).filter((m) => !last.some((l) => l.name === m.name));
      const list = last.concat(ready).slice(0, clamp(Math.floor(spot.w * 0.55), 4, 8)), key = JSON.stringify(list);
      if (key === moodKey) return;
      moodKey = key;
      moods.replaceChildren(...list.map((m) => h('button.puffMoodDot', { title: m.name, 'aria-label': m.name + ' on the lantern', style: { background: puffPaint(m.colors, m.mode) }, onclick: () => puffShow(m.args, m.name) })));
    };
    const live = h('div.puffLive', null, dial, h('div.puffSide', null, profiles, moods), buttons, quickBar);
    node.classList.add('puffco');
    node.classList.toggle('short', spot.h < 4);
    node.classList.toggle('narrow', spot.w < 5);
    node.classList.toggle('tight', spot.w < 8); // Stealth and Lantern show only their icons
    node.classList.toggle('roomy', spot.w >= 8 && spot.h >= 7); // room for a bigger dial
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
        node.dataset.heat = ''; phase = ''; aimWas = null;
        const list = (p && p.devices) || [];
        const paired = (x && list.find((v) => v.address === x.address)) || list.find((v) => v.paired && v.address === p.chosen) || list.find((v) => v.paired);
        const ready = list.find((v) => !v.paired && v.pairingMode);
        if (x && connectingUntil) connectingUntil = 0;
        if (connectingUntil && p && p.error && p.tries > triesAt) connectingUntil = 0; // the attempt asked for has failed
        const connecting = Date.now() < connectingUntil;
        const nameOf = (v) => (v ? v.name || v.product || 'Puffco' : 'Puffco');
        let name, words, why = '', button = null, busy = false;
        if (!p) { name = 'Puffco'; words = 'Loading…'; busy = true; }
        else if (p.error && !p.devices) { name = 'Puffco'; words = 'It could not be read: ' + p.error; }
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
      const own = running ? running.temp : x.profile >= 0 ? (chosen && chosen.temp) : puffTarget;
      const aim = puffAim(x, own), target = aim.target;
      const cyc = x.heating ? puffCycle(x, target) : null;
      if (!x.heating) puffClock.state = x.stateId;
      const phaseNow = puffPhase(x, aim, phase);
      // One ripple as it reaches the target, and one when a boost moves it; nothing keeps moving in between.
      if (phaseNow !== phase && phaseNow === 'on' || phaseNow === 'boost' && aimWas !== null && target > aimWas + 0.5) ripple();
      phase = phaseNow; aimWas = x.heating ? target : null;
      node.dataset.heat = t.noHeat ? '' : phase;
      const word = PUFF_PHASES[phase] || x.state || '', timeLeft = cyc && cyc.left !== null ? puffTime(cyc.left) : '';
      setText(status, tiny ? puffTemp(x.heater, t) + (timeLeft ? ' · ' + timeLeft : '') : x.heating ? word + (timeLeft && spot.h < 4 ? ' · ' + timeLeft : '') + (running ? ' · ' + running.name : '') : now ? now.name || '' : x.state || '');
      setText(battery, puffHas(x.battery) ? (x.charging ? '⚡' : '') + Math.round(x.battery) + '%' : '');
      if (moods) drawMoods(p, x);
      setText(temp, puffTemp(x.heater, t));
      if (quick) { // the ring is being set: the readings wait
        setText(status, now && !x.heating ? now.name || '' : x.state || '');
        qDraw();
        return;
      }
      setText(state, puffHas(target) ? 'Target ' + puffTemp(target, t) : x.state || '');
      // In the gauge's gap: the time left in a session, what it is doing on the way up, or how it is while it rests.
      const toGo = phase === 'climb' && puffHas(x.heater) && target ? Math.max(0, Math.round((target - x.heater) * (t.fahrenheit ? 1.8 : 1))) : 0;
      setText(timer, timeLeft || (toGo ? toGo + '° to go' : x.heating ? word : x.state && x.state !== 'Ready' ? x.state : x.charging && x.chargeText ? x.chargeText : puffHas(x.dabs) && x.dabs > 0 ? '~' + Math.round(x.dabs) + ' dabs' : x.state || ''));
      timer.classList.toggle('big', !!timeLeft);
      // Dabs left on this charge stay up top while the dial has something else to say.
      if (spot.w >= 8 && puffHas(x.dabs) && x.dabs > 0 && !/^~/.test(timer.textContent)) setText(battery, battery.textContent + ' · about ' + Math.round(x.dabs) + (Math.round(x.dabs) === 1 ? ' dab left' : ' dabs left'));
      const fill = puffHas(x.heater) ? Math.round(gauge(x.heater) * 750) / 10 : 0;
      arc.setAttribute('stroke-dasharray', fill + ' ' + (100 - fill));
      arc.style.opacity = fill ? '' : '0'; // a round cap would leave a dot at zero
      notch.style.opacity = puffHas(target) ? '' : '0';
      if (puffHas(target)) notch.style.transform = 'rotate(' + (gauge(target) * 270).toFixed(1) + 'deg)';
      const lap = timeLeft ? Math.round((1 - clamp(cyc.share || 0, 0, 1)) * 750) / 10 : 0;
      session.setAttribute('stroke-dasharray', lap + ' ' + (100 - lap));
      session.style.opacity = lap ? '' : '0';
      node.classList.toggle('heating', !!x.heating);
      if (!heat.classList.contains('armed')) setText(heat.lastChild, x.heating ? 'Stop' : 'Start');
      setIcon(heat.firstChild, x.heating ? 'stop' : 'bolt');
      stealth.classList.toggle('on', !!x.stealth);
      lantern.classList.toggle('on', !!x.lantern);
      const vName = x.vaporOk && chosen ? puffVaporName(chosen.vapor) : '';
      vaporBtn.hidden = !vName || !!x.heating;
      const inSession = !!x.heating && x.stateId === 8;
      addHeatBtn.hidden = addTimeBtn.hidden = !inSession;
      stealth.hidden = inSession && spot.w < 5;
      lantern.hidden = inSession && spot.w < 8; // room for the two + buttons; it is also under Lights
      setText(addHeatBtn.lastChild, puffAdd(puffHas(x.boostTemp) ? x.boostTemp : 5));
      setText(addTimeBtn.lastChild, Math.round(puffHas(x.boostTime) ? x.boostTime : 10) + ' s');
      setText(vaporBtn.lastChild, vName || 'Vapour');
      // The device's four, then the pinned extra profiles (tap twice: those start heating). Never redrawn under a half-confirmed tap.
      // Two rows high there is one row of profiles a finger can hit: the device's own; the extras are in the menu.
      const pinned = t.noExtras || tiny && spot.h < 3 ? [] : puffPinned(p);
      node.classList.toggle('many', (x.profiles || []).length + pinned.length > 4);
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
// "Late night, 246°": a heat as noted here. Only while heat notes are on (the sheet below), and only sessions this PC was connected for.
const puffHeatName = (x) => (x.name || 'A quick heat') + ', ' + puffTemp(x.temp, puffUnits());
const puffHeatLast = (k) => { const x = k && k.heats && k.heats.list[0]; return x && Date.now() - x.at < 15 * 60000 ? x : null; }; // the last one, while it is fresh in mind
const puffLike = (x) => puffAct('heatLike', { at: x.at, value: !x.liked });
function puffHeatRows(k) {
  const n = k.heats, day = (ms) => new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (!n) return [{ heading: 'Which heat do I like?', note: 'Off. Kept on this PC only' }, { title: 'Note each heat', sub: 'Which profile and temperature each session used, with a thumbs up if you liked it', icon: 'star', stay: true, tap: async () => { await puffAct('dabsSettings', { notes: true }); toast('Heats are noted from now on.'); } }];
  return [{ heading: 'Which heat do I like?', note: 'From the ' + n.count + (n.count === 1 ? ' session' : ' sessions') + ' this PC saw. Kept on this PC only' },
    ...(n.used ? [{ title: 'Most used: ' + puffHeatName(n.used), sub: n.used.count + (n.used.count === 1 ? ' time' : ' times'), icon: 'bolt', stay: true }] : [{ title: 'Nothing noted yet', sub: 'The next session shows here', icon: 'bolt', stay: true }]),
    ...(n.liked ? [{ title: 'Liked most: ' + puffHeatName(n.liked), sub: 'Liked ' + n.liked.count + (n.liked.count === 1 ? ' time' : ' times'), icon: 'star', stay: true }] : []),
    ...(n.list.length ? [{ heading: 'Last sessions', note: 'Tap one you liked' }] : []),
    ...n.list.map((x) => { let on = x.liked; return { title: puffHeatName(x), sub: day(x.at) + (x.time ? ' · ' + puffTime(x.time) : ''), icon: 'star', active: on, stay: true, toggles: true, isOn: () => on, tap: () => { puffLike({ ...x, liked: on }); on = !on; } }; }),
    { heading: 'Heat notes' }, { title: 'Stop noting heats', sub: 'Keeps what is there', icon: 'close', tap: () => puffAct('dabsSettings', { notes: false }) },
    ...(n.count ? [{ title: 'Delete all heat notes', sub: 'The dab counts stay', icon: 'trash', confirm: true, tap: () => puffAct('heatForget', {}) }] : [])];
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
    rows.push(...puffHeatRows(k));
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
    const liked = h('button.pdLike', { hidden: true, onclick: () => { const x = puffHeatLast(puffDabs()); if (x) puffLike(x); } }, icon('star'), h('span', null, 'Liked it')); // for 15 minutes after a session, while heats are noted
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
    node.append(h('div.top', null, icon('calendar'), title, status, liked, press('more', 'Dabs and cleaning', () => puffDabsSheet())), body, empty);
    node.classList.toggle('short', spot.h < 4);
    let key = '';
    return (d) => {
      const k = puffDabs(d);
      setText(title, t.label || 'Dabs');
      const last = puffHeatLast(k);
      liked.hidden = !last || spot.w < 4;
      liked.classList.toggle('small', spot.w < 7);
      if (last) { liked.classList.toggle('on', last.liked); liked.setAttribute('aria-pressed', String(!!last.liked)); liked.setAttribute('aria-label', 'Liked it: ' + puffHeatName(last)); liked.title = puffHeatName(last); }
      body.hidden = !k; empty.hidden = !!k;
      if (!k) {
        const p = puffNow(d), failed = p && p.error && !p.devices;
        setText(status, '');
        setText(empty.firstChild, !p ? 'Loading' : failed ? 'Could not be read' : 'Not counted yet');
        setText(empty.lastChild, !p ? '' : failed ? p.error : 'Connect your Puffco once and its dabs are counted from then on.');
        return;
      }
      const n = t.days === '30' ? 30 : 7;
      // How many this charge has left, as the device works it out; only while it is connected.
      const x = k.connected ? puffDevice(d) : null, left = x && puffHas(x.dabs) && x.dabs > 0 ? Math.round(x.dabs) : 0;
      const next = JSON.stringify([k, n, spot.w, left]);
      if (next === key) return;
      key = next;
      setText(status, !k.connected ? 'last seen' : !left ? '' : spot.w >= 5 ? 'about ' + left + ' left on this charge' : left + ' left');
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

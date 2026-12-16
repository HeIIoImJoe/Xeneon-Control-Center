/* ---------- MSI OLED monitor (companion\MsiMonitor.cs): picture profiles and OLED care ---------- */
// Talks to the monitor's own USB control link (the cable from the monitor's USB-B/upstream port to this PC).

const msiNow = (d) => (d || S.data).msi || null;
const MSI_MODES = [[0, 'User'], [1, 'Shooter'], [2, 'Racing'], [3, 'Strategy'], [4, 'Role-playing'], [5, 'Vivid'],
  [11, 'Reading'], [12, 'Cinema'], [13, 'Office'], [14, 'sRGB'], [15, 'Adobe RGB'], [16, 'Display P3'], [17, 'Eco']];
const msiModeName = (v) => (MSI_MODES.find((m) => m[0] === v) || [0, ''])[1];
// What each setting offers, as the monitor's own menu names them (values from display-control-lite, MIT).
const MSI_CHOICES = {
  colourTemp: ['Colour temperature', [[0, 'Cool'], [1, 'Normal'], [2, 'Warm'], [3, 'Custom']]],
  input: ['Input', [[0, 'HDMI 1'], [1, 'HDMI 2'], [2, 'DisplayPort'], [3, 'USB-C']]],
  contrastEnhance: ['Detail enhancement', [[0, 'Off'], [1, 'Low'], [2, 'Medium'], [3, 'High'], [4, 'Maximum']]],
  darkBoost: ['Dark scene enhancer', [[0, 'Off'], [1, 'Level 1'], [2, 'Level 2'], [3, 'Level 3']]],
  eyeCare: ['Blue light filter', [[0, 'Off'], [1, 'On']]],
  sharpness: ['Sharpness', [0, 1, 2, 3, 4, 5].map((v) => [v, String(v)])],
  hdrProfile: ['HDR profile', [[0, 'True Black 400'], [1, 'Peak 1000 nits'], [2, 'Brighter EOTF']]],
  pixelShift: ['Pixel shift', [[0, 'Slow'], [1, 'Normal'], [2, 'Fast']]],
  stillDim: ['Still image dimming', [[0, 'Off'], [1, 'On']]],
  stillStart: ['Still image: start after', [[0, '50 s'], [1, '100 s']]],
  stillFade: ['Still image: fade over', [[0, '120 s'], [1, '240 s']]],
  stillLevel: ['Still image: dimming amount', [0, 1, 2, 3, 4, 5, 6].map((v) => [v, String(v + 1)])],
  logoDim: ['Logo dimming', [[0, 'Off'], [1, 'On']]],
  logoLevel: ['Logo dimming amount', [[0, 'Level 1'], [1, 'Level 2']]],
  taskbarDim: ['Taskbar dimming', [[0, 'Off'], [1, 'On']]],
  taskbarLevel: ['Taskbar dimming amount', [[0, 'Level 1'], [1, 'Level 2'], [2, 'Level 3']]],
  barDim: ['Black bar dimming', [[0, 'Off'], [1, 'On']]],
  barLevel: ['Black bar dimming amount', [[0, 'Level 1'], [1, 'Level 2'], [2, 'Level 3']]],
  reminder: ['Panel refresh reminder', [[0, 'Auto'], [1, 'After 24 hours of use']]],
  powerLed: ['Power light', [[0, 'Off'], [1, 'On']]]
};
const MSI_PICTURE = ['colourTemp', 'contrastEnhance', 'darkBoost', 'eyeCare', 'sharpness', 'hdrProfile', 'input'];
const MSI_OLED = ['pixelShift', 'stillDim', 'stillStart', 'stillFade', 'stillLevel', 'logoDim', 'logoLevel', 'taskbarDim', 'taskbarLevel', 'barDim', 'barLevel', 'reminder', 'powerLed'];

const msiSet = (what, value) => act('msi', 'set', { what, value });
function msiAgo(iso) {
  if (!iso) return 'Not run from here yet';
  const hrs = (Date.now() - Date.parse(iso)) / 3600000;
  return 'Last refresh ' + (hrs < 1 ? 'under an hour ago' : hrs < 48 ? Math.round(hrs) + ' h ago' : Math.round(hrs / 24) + ' days ago');
}

// Two taps: the panel refresh turns the screen dark for about 6 minutes.
function msiRefreshButton() {
  const label = h('span', null, 'Panel refresh');
  const b = h('button.pill.quiet.msiRefresh', null, icon('star'), label);
  let armed = 0;
  b.onclick = async () => {
    if (Date.now() - armed > 4000) {
      armed = Date.now(); b.classList.add('armed'); setText(label, 'Tap again: dark for ~6 min');
      setTimeout(() => { if (Date.now() - armed >= 4000) { b.classList.remove('armed'); setText(label, 'Panel refresh'); } }, 4100);
      return;
    }
    armed = 0; b.classList.remove('armed'); setText(label, 'Panel refresh');
    const r = await act('msi', 'panelRefresh');
    if (r !== undefined) toast('Panel refresh started: the MSI screen goes dark for about 6 minutes');
  };
  return b;
}

function msiSheet() {
  openSheet('MSI monitor', async () => {
    const m = msiNow(), v = (m && m.values) || {};
    const group = (key) => {
      const [title, list] = MSI_CHOICES[key];
      if (v[key] === undefined) return [];
      return [{ heading: title },
        ...list.map(([val, name]) => ({ title: name, icon: MSI_OLED.includes(key) ? 'screen' : 'contrast', active: v[key] === val, stay: true, choice: key,
          tap: async () => { if (await msiSet(key, val) !== undefined) toast(title + ': ' + name); } }))];
    };
    return [
      { heading: 'Picture profile', note: 'The monitor\'s own presets' },
      ...MSI_MODES.map(([val, name]) => ({ title: name, icon: 'palette', active: v.mode === val, stay: true, choice: 'mode',
        tap: async () => { if (await act('msi', 'mode', { value: val }) !== undefined) toast('Picture: ' + name); } })),
      { heading: 'OLED care', note: msiAgo(m && m.refreshedAt) },
      { title: 'Panel refresh', sub: 'The screen goes dark for about 6 minutes', icon: 'star', confirm: true,
        tap: async () => { if (await act('msi', 'panelRefresh') !== undefined) toast('Panel refresh started'); } },
      ...MSI_OLED.flatMap(group),
      ...MSI_PICTURE.flatMap(group)
    ];
  }, true);
}

TYPES.msi = {
  fields: [['label', 'Title', 'text']],
  compact: { label: 'MSI monitor', icon: 'screen', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const m = msiNow(d); if (!m || !m.present) return 'Not connected'; const v = m.values || {}; return (msiModeName(v.mode) || 'MSI') + (v.brightness !== undefined ? ' · ' + v.brightness + '%' : ''); },
    tap: () => msiSheet() },
  build(t, node) {
    node.classList.add('msiTile');
    const title = h('b'), sub = h('span.sub');
    const modes = h('div.cpChips.msiModes');
    const range = h('input.msiRange', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': 'Brightness' });
    const level = h('span.msiLevel');
    const shift = h('div.cpChips.msiShift');
    const when = h('span.sub.msiWhen');
    const more = h('button.pill.quiet', { onclick: msiSheet }, 'All settings');
    const note = h('p.cpNote.msiNote');
    node.append(h('div.top', null, icon('screen'), title, sub),
      h('div.msiRow', null, icon('brightness'), range, level), modes,
      h('div.msiRow', null, h('span.msiLabel', null, 'Pixel shift'), shift),
      h('div.msiRow', null, msiRefreshButton(), when, more), note);
    let dragging = false, sendAt = 0;
    range.addEventListener('pointerdown', () => { dragging = true; });
    range.addEventListener('pointerup', () => { dragging = false; });
    range.addEventListener('input', () => {
      setText(level, range.value + '%');
      clearTimeout(sendAt); sendAt = setTimeout(() => msiSet('brightness', +range.value), 250);
    });
    const PICK = [0, 1, 5, 14, 16, 17]; // User, Shooter, Vivid, sRGB, Display P3, Eco on the tile; the rest in All settings
    let key = '';
    return (d) => {
      const m = msiNow(d);
      setText(title, t.label || (m && m.id && m.id.name) || 'MSI monitor');
      node.classList.toggle('missing', !m || !m.present);
      if (!m || !m.present) { setText(sub, 'Connect the monitor\'s USB cable to this PC'); note.hidden = true; return; }
      const v = m.values || {};
      setText(sub, (msiModeName(v.mode) || '') + (v.hdr ? ' · HDR' : ''));
      if (!dragging && v.brightness !== undefined) { range.value = v.brightness; setText(level, v.brightness + '%'); }
      setText(when, msiAgo(m.refreshedAt));
      note.hidden = m.canChange !== false;
      setText(note, m.busy ? 'Busy: close MSI Gaming Intelligence to use these controls.' : 'This MSI model has not been checked yet, so its settings are shown but not changed.');
      const k = JSON.stringify([v.mode, v.pixelShift]);
      if (k === key) return;
      key = k;
      modes.replaceChildren(...PICK.map((val) => h('button.chip' + (v.mode === val ? '.on' : ''), { onclick: async () => { if (await act('msi', 'mode', { value: val }) !== undefined) toast('Picture: ' + msiModeName(val)); } }, msiModeName(val))));
      shift.replaceChildren(...MSI_CHOICES.pixelShift[1].map(([val, name]) => h('button.chip' + (v.pixelShift === val ? '.on' : ''), { onclick: () => msiSet('pixelShift', val) }, name)));
    };
  }
};
CATALOG.push(['MSI monitor', 'Picture profiles, brightness and OLED care', 'screen', { type: 'msi', w: 7, h: 4 }]);
barSummaryPart('msi', 'msi', { label: 'MSI monitor: picture profile and brightness', group: 'MSI monitor', quiet: ['Not connected'] });

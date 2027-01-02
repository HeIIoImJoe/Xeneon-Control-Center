/* ---------- MSI OLED monitor (companion\MsiMonitor.cs): picture profiles and OLED care ---------- */
// Talks to the monitor's own USB control link (the cable from the monitor's USB-B/upstream port to this PC).

const msiNow = (d) => (d || S.data).msi || null;
const MSI_MODES = [[0, 'User'], [1, 'Shooter'], [2, 'Racing'], [3, 'Strategy'], [4, 'Role-playing'], [5, 'Vivid'],
  [11, 'Reading'], [12, 'Cinema'], [13, 'Office'], [14, 'sRGB'], [15, 'Adobe RGB'], [16, 'Display P3'], [17, 'Eco']];
// Why there is nothing to show, as [a few words, the whole line]; null when the monitor answers.
const msiMissing = (d) => { const m = msiNow(d); return !m ? ['Checking...', 'Checking the monitor...'] : m.error ? ['Not available', 'The monitor could not be read just now. Trying again.']
  : !m.present ? ['Not connected', 'Connect the monitor\'s USB cable (its upstream USB port) to this PC.'] : null; };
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
const MSI_LOCKED = 'This MSI model has not been checked yet, so its settings are shown but not changed.';

// A slider with its name and value. put(value) is called a moment after the finger stops; show(value) moves it unless it is being dragged.
function msiSlider(label, ico, put) {
  const value = h('b.msiValue');
  const input = h('input.msiRange', { type: 'range', min: 0, max: 100, step: 1, 'aria-label': label });
  let dragging = false, timer = 0;
  input.addEventListener('pointerdown', () => { dragging = true; });
  for (const over of ['pointerup', 'pointercancel']) input.addEventListener(over, () => { dragging = false; });
  input.addEventListener('input', () => {
    setText(value, input.value + '%'); input.style.setProperty('--f', input.value + '%');
    clearTimeout(timer); timer = setTimeout(() => { timer = 0; put(+input.value); }, 250);
  });
  const node = h('div.msiSlider', null, h('div.msiSliderTop', null, icon(ico), h('span', null, label), value), input);
  node.show = (v) => { if (!dragging && !timer && v !== undefined) { input.value = v; input.style.setProperty('--f', v + '%'); setText(value, v + '%'); } };
  return node;
}

const msiCare = (m) => (m && m.later ? 'Refreshes when you lock the PC' : msiAgo(m && m.refreshedAt));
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
          confirm: key === 'input' && v[key] !== val, // another input can leave the screen black
          tap: async () => { if (await msiSet(key, val) !== undefined) toast(title + ': ' + name); } }))];
    };
    return [
      { heading: 'Picture profile', note: m && m.canChange === false ? MSI_LOCKED : 'The monitor\'s own presets' },
      ...MSI_MODES.map(([val, name]) => ({ title: name, icon: 'palette', active: v.mode === val, stay: true, choice: 'mode',
        tap: async () => { if (await act('msi', 'mode', { value: val }) !== undefined) toast('Picture: ' + name); } })),
      { heading: 'OLED care', note: msiCare(m) },
      m && m.later
        ? { title: 'Do not refresh when I lock the PC', sub: 'It is set to run once, two minutes after you lock', icon: 'close', active: true, tap: async () => { if (await act('msi', 'refreshLater', { on: false }) !== undefined) toast('It will not run by itself.'); } }
        : { title: 'Refresh when I lock the PC', sub: 'Once, two minutes after locking. The screen is dark for about 6 minutes', icon: 'moon', confirm: true,
          tap: async () => { if (await act('msi', 'refreshLater', { on: true }) !== undefined) toast('Set. Lock the PC when you leave (Windows key and L), and it runs two minutes later.'); } },
      { title: 'Panel refresh', sub: 'The screen goes dark for about 6 minutes', icon: 'star', confirm: true,
        tap: async () => { if (await act('msi', 'panelRefresh') !== undefined) toast('Panel refresh started'); } },
      ...MSI_OLED.flatMap(group),
      ...MSI_PICTURE.flatMap(group)
    ];
  }, true).then(() => {
    // All thirteen presets fit on the sheet: four narrower columns of shorter rows instead of two (they ran off the bottom).
    for (const b of document.querySelectorAll('#sheet .sheetTop > b')) if (b.textContent === 'MSI monitor' && b.parentNode.nextElementSibling) {
      const rows = b.parentNode.nextElementSibling, m = msiNow();
      rows.classList.add('msiRows');
      if (rows.querySelector('.msiSheetBars') || !m || !m.values) continue;
      rows.classList.toggle('msiSheetLocked', m.canChange === false);
      rows.prepend(h('div.msiSheetBars', null, [['brightness', 'Brightness', 'brightness'], ['contrast', 'Contrast', 'contrast']].filter(([key]) => m.values[key] !== undefined).map(([key, label, ico]) => {
        const bar = msiSlider(label, ico, async (val) => { if (await msiSet(key, val) === undefined) bar.show(((msiNow() || {}).values || {})[key]); });
        bar.show(m.values[key]);
        return bar;
      })));
    }
  });
}

// One tile, several layouts: it chooses what to show from its size, so every setting it shows is one tap away.
//   one column (up to 7 wide): brightness, the profiles, OLED care; taller tiles add contrast and the dimming toggles
//   two columns (8 to 12 wide): Picture | OLED care
//   three columns (13 wide and up): Picture | OLED care | Colour and HDR
const MSI_GAME = [0, 1, 2, 3, 4, 5], MSI_PRO = [11, 12, 13, 14, 15, 16, 17];
const MSI_PICK = [0, 1, 5, 14, 16, 17]; // when there is only room for six
const MSI_DIM = [['stillDim', 'Still image'], ['logoDim', 'Logos'], ['taskbarDim', 'Taskbar'], ['barDim', 'Black bars']];
const MSI_SHORT = { 'Role-playing': 'RPG', 'Display P3': 'P3', 'Adobe RGB': 'Adobe', 'Peak 1000 nits': 'Peak 1000', 'True Black 400': 'True Black', 'Brighter EOTF': 'Brighter', Medium: 'Med', Maximum: 'Max', DisplayPort: 'DP',
  'After 24 hours of use': 'After 24 h of use' }; // the long one was cut ("After 24 hours of...") in a narrow column

TYPES.msi = {
  fields: [['label', 'Title', 'text']],
  compact: { label: 'MSI monitor', icon: 'screen', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const m = msiNow(d); const no = msiMissing(d); if (no) return no[0]; const v = m.values || {}; return (msiModeName(v.mode) || 'MSI') + (v.brightness !== undefined ? ' · ' + v.brightness + '%' : ''); },
    tap: () => msiSheet() },
  build(t, node, spot) {
    const W = (spot && spot.w) || 5, H = (spot && spot.h) || 8;
    const cols = W >= 13 ? 3 : W >= 8 ? 2 : 1;
    const tall = H >= 7, mid = H >= 5;
    node.classList.add('msiTile', 'msiCols' + cols);
    if (cols === 1 && H >= 8) node.classList.add('msiTall'); // a slider or a setting to a line, so contrast and dark scenes fit above the panel care
    node.classList.toggle('msiShort', H < 5);
    // Under 5 wide the profile badge goes (the chosen profile is lit in the grid) so the monitor's name is not cut to
    // "MPG...", and "Last refresh" goes too: it is in All MSI settings, under OLED care.
    node.classList.toggle('msiNarrow', W < 5);
    let lastKey = '';
    let v = {}; // the values shown: the monitor's, changed at once when tapped so the tile answers before the monitor does
    const ups = []; // each control's redraw from v
    // Refused, or no answer: the tile goes back to what the monitor says.
    const put = (key, val) => msiSet(key, val).then((r) => { if (r === undefined) lastKey = ''; });
    const send = (key, val) => { v[key] = val; ups.forEach((u) => u()); put(key, val); };

    const head = (text, extra) => h('div.msiHead', null, h('span', null, text), extra || null);
    const card = (...kids) => h('div.msiCard', null, ...kids.filter(Boolean));
    const seg = (key, short) => {
      const list = MSI_CHOICES[key][1];
      let armed = {};
      const node2 = h('div.msiSeg', { style: { gridTemplateColumns: 'repeat(' + list.length + ', 1fr)' } },
        list.map(([val, name]) => h('button', { 'data-v': val, onclick: (e) => {
          // Another input can leave this screen black, so it takes a second tap within 4 seconds.
          if (key === 'input' && v[key] !== val && !(armed.val === val && Date.now() - armed.at < 4000)) {
            const b = e.currentTarget;
            armed = { val, at: Date.now() };
            node2.querySelectorAll('.armed').forEach((x) => x.classList.remove('armed'));
            b.classList.add('armed');
            setTimeout(() => { if (Date.now() - armed.at >= 4000 || armed.val !== val) b.classList.remove('armed'); }, 4100);
            return toast('Tap again to switch the monitor to ' + name + '.');
          }
          armed = {};
          node2.querySelectorAll('.armed').forEach((x) => x.classList.remove('armed'));
          send(key, val);
        } }, short && MSI_SHORT[name] || name)));
      ups.push(() => node2.querySelectorAll('button').forEach((b) => b.classList.toggle('on', v[key] === +b.dataset.v)));
      return node2;
    };
    const row = (label, control) => h('div.msiField', null, h('span.msiLabel', null, label), control);
    const toggle = (key, label) => {
      const b = h('button.msiToggle', { onclick: () => send(key, v[key] ? 0 : 1) }, h('i'), h('span', null, label));
      ups.push(() => { b.classList.toggle('on', !!v[key]); b.hidden = v[key] === undefined; });
      return b;
    };
    const slider = (key, label, ico) => {
      const bar = msiSlider(label, ico, (val) => { v[key] = val; put(key, val); });
      ups.push(() => bar.show(v[key]));
      return bar;
    };
    const modes = (list, perRow) => {
      const grid = h('div.msiModes', { style: { gridTemplateColumns: 'repeat(' + perRow + ', 1fr)' } },
        list.map((val) => h('button', { 'data-v': val, onclick: async () => { const was = v.mode; v.mode = val; ups.forEach((u) => u()); if (await act('msi', 'mode', { value: val }) === undefined) { v.mode = was; ups.forEach((u) => u()); } } },
          MSI_SHORT[msiModeName(val)] && perRow > 2 ? MSI_SHORT[msiModeName(val)] : msiModeName(val))));
      ups.push(() => grid.querySelectorAll('button').forEach((b) => b.classList.toggle('on', v.mode === +b.dataset.v)));
      return grid;
    };

    // Picture: brightness, contrast on taller tiles, then the profiles (all of them when there is room).
    const allModes = mid && (cols > 1 || tall);
    const perRow = cols === 1 ? (H >= 8 ? 5 : 4) : W >= 10 ? 4 : 3;
    const picture = card(head('Picture'), slider('brightness', 'Brightness', 'brightness'), mid && (cols > 1 || H >= 8) ? slider('contrast', 'Contrast', 'contrast') : null,
      cols > 1 && allModes ? h('div.msiSub', null, 'Gaming') : null, modes(allModes ? (cols === 1 ? MSI_GAME.concat(MSI_PRO) : MSI_GAME) : MSI_PICK, allModes ? perRow : (W >= 12 ? 6 : 3)),
      cols > 1 && allModes ? h('div.msiSub', null, 'Professional') : null, cols > 1 && allModes ? modes(MSI_PRO, perRow) : null,
      cols === 1 && H >= 8 ? row('Dark scenes', seg('darkBoost', true)) : null);

    // OLED care: pixel shift, the four dimming switches, and the panel refresh with when it last ran.
    // "Last refresh" and "31 h ago" apart, so a short tile can keep just the time beside the button.
    const whenLead = h('span.msiWhenLead'), whenAgo = h('span'), when = h('span.msiWhen', null, whenLead, whenAgo);
    const beside = cols === 2 && tall; // two columns: "Last refresh" goes in the heading, as under the button it was cut
    const oled = card(head('OLED care', beside ? when : null), row('Pixel shift', seg('pixelShift')),
      // Two columns 4 high also show the dimming switches: the column was only pixel shift over empty space.
      (cols > 1 ? H >= 4 : tall && mid) ? h('div.msiToggles', null, MSI_DIM.map(([k, l]) => toggle(k, l))) : null,
      cols > 1 && tall ? row('Still image dimming amount', seg('stillLevel')) : null,
      cols > 1 && tall ? row('Taskbar dimming amount', seg('taskbarLevel')) : null,
      // The black bar amount fills what was an empty band above Panel refresh on the 8-high tiles.
      cols > 1 && tall ? row('Black bar dimming amount', seg('barLevel')) : null,
      cols > 1 && tall ? row('Refresh reminder', seg('reminder', true)) : null,
      h('div.msiRefreshRow', null, msiRefreshButton(), beside ? null : when));

    // Colour and HDR, on the widest tiles.
    const colour = cols === 3 ? card(head('Colour and HDR'), row('Colour temperature', seg('colourTemp')), row('Detail', seg('contrastEnhance', true)),
      row('Dark scenes', seg('darkBoost', true)), row('HDR profile', seg('hdrProfile', true)), mid ? h('div.msiToggles', null, toggle('eyeCare', 'Blue light filter'), toggle('powerLed', 'Power light')) : null,
      tall ? row('Input', seg('input', true)) : null) : null;

    const title = h('b'), badge = h('span.msiBadge'), hdr = h('span.msiBadge.hdr', { hidden: true }, 'HDR');
    badge.hidden = true;
    const note = h('p.cpNote.msiNote');
    const body = vScroll(h('div.msiBody', null, picture, cols === 1 && !mid ? null : oled, colour));
    node.append(h('div.msiTop', null, icon('screen'), title, badge, hdr, press('more', 'All MSI settings', msiSheet)), body, note);
    if (cols === 1 && !mid) picture.append(h('div.msiRefreshRow', null, msiRefreshButton(), when));

    ups.push(() => { setText(badge, msiModeName(v.mode) || ''); badge.hidden = v.mode === undefined; hdr.hidden = !v.hdr; });
    return (d) => {
      const m = msiNow(d);
      setText(title, t.label || (m && m.id && m.id.name) || 'MSI monitor');
      node.classList.toggle('missing', !m || !m.present);
      note.hidden = !!(m && m.present && m.canChange !== false && !m.busy);
      node.classList.toggle('msiLocked', !!m && m.canChange === false); // its readings show, its controls do not press
      setText(note, msiMissing(d) ? msiMissing(d)[1]
        : m.busy ? 'Busy: close MSI Gaming Intelligence to use these controls.' : MSI_LOCKED);
      const ago = msiCare(m), lead = ago.startsWith('Last refresh ') ? 'Last refresh ' : '';
      setText(whenLead, lead); setText(whenAgo, ago.slice(lead.length));
      if (!m || !m.present) { badge.hidden = hdr.hidden = true; lastKey = ''; }
      if (!m || !m.present || (m.busy && lastKey)) return; // busy for a moment: the last readings stay
      const k = JSON.stringify(m.values || {});
      if (k === lastKey) return;
      lastKey = k;
      v = Object.assign({}, m.values || {});
      ups.forEach((u) => u());
    };
  }
};
CATALOG.push(['MSI monitor', 'Picture profiles, brightness and OLED care', 'screen', { type: 'msi', w: 5, h: 8 }]);
CATALOG.push(['MSI monitor', 'Wide: picture and OLED care side by side', 'screen', { type: 'msi', w: 10, h: 8 }]);
CATALOG.push(['MSI monitor', 'Everything: picture, OLED care, colour and HDR', 'screen', { type: 'msi', w: 15, h: 8 }]);
barSummaryPart('msi', 'msi', { label: 'MSI monitor: picture profile and brightness', group: 'MSI monitor', quiet: ['Not connected', 'Checking...', 'Not available'] });

// For action buttons, beside the picture modes, blue light filter and dark scenes (editor.js).
CONTROLS_EXTRA.push(['Monitor brightness (MSI only) to...', 'msi.set', { what: 'brightness', value: 50 }, 'level']);

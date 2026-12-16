// Samsung Galaxy Buds: each earbud's battery and the case, noise control, equaliser and Find my earbuds.

const BUDS_NOISE = [[0, 'Off', 'speaker'], [1, 'Noise cancelling', 'headphones'], [2, 'Ambient sound', 'people'], [3, 'Adaptive', 'bolt']];
const BUDS_NOISE_NOTES = ['No noise control', 'Blocks out the sound around you', 'Lets the sound around you in', 'Changes with your surroundings'];
const BUDS_EQ =['Normal', 'Bass boost', 'Soft', 'Dynamic', 'Clear', 'Treble boost'];
const budsNow = (d) => { const b = (d || S.data).buds; return b && b.connected ? b : null; };
// Connected to Windows but another app (usually Samsung's Galaxy Buds app) holds the channel this app reads them through.
const budsBusy = (d) => { const b = (d || S.data).buds; return b && !b.connected && b.busy ? b.busy : null; };
// Only Samsung's own app is offered a Close button; anything else is named but left alone.
const budsCloseHolder = (after) => h('button.pill.budsCloseHolder', { onclick: async (e) => { e.currentTarget.disabled = true; await act('buds', 'closeHolder'); if (after) after(); } }, icon('close'), h('span', null, 'Close Galaxy Buds app'));
const budsBusyWords = (by) => ['In use by the ' + by, 'Only one app can read your Buds at a time. Close the ' + by + ' to see them here.'];
const budsName = (b) => (b ? b.name.replace(/^.*?'s\s+/, '') : 'Galaxy Buds');
const budsWhere = { ear: 'In ear', out: 'Out', case: 'In case' };

// "L 87%, R 80%" for anything that lists the Buds by name.
function budsSummary(name) {
  const b = budsNow();
  if (!b || b.name !== name) return '';
  const parts = [['L', b.left], ['R', b.right]].filter(([, s]) => s).map(([k, s]) => k + ' ' + s.battery + '%');
  if (b.case) parts.push('case ' + b.case + '%');
  return parts.join(', ');
}

// The menu stays open after a choice and redraws from what the Buds report, so several changes can be made in a row.
function budsSheet() {
  // Not connected: one full-width card saying so, with a button to Bluetooth settings (a half-width list row before,
  // its words cut and no clear way on).
  if (!budsNow()) {
    const at = sheetLayer();
    at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Galaxy Buds')),
      h('div.budsSheetAway', null, icon('headphones'), h('b', null, budsBusy() ? budsBusyWords(budsBusy())[0] : 'Your Galaxy Buds are not connected'),
        h('span.sub', null, budsBusy() ? budsBusyWords(budsBusy())[1] : 'Connect them to this PC over Bluetooth.'),
        budsBusy() === 'Galaxy Buds app' ? budsCloseHolder(at.close)
          : h('button.pill', { onclick: () => { at.close(); pick('actions', 'run', { steps: [{ kind: 'open', text: 'ms-settings:bluetooth' }] })(); } }, icon('bluetooth'), h('span', null, 'Bluetooth settings'))));
    return Promise.resolve();
  }
  const title = budsName(budsNow());
  const isOpen = () => { const sheet = $('sheet'), top = sheet.querySelector('.sheetTop b'); return !sheet.hidden && top && top.textContent === title; };
  const change = (action, value) => async () => {
    const sheet = $('sheet');
    sheet.classList.add('budsBusy');
    try {
      await act('buds', action, { value });
      const now = await act('buds', 'state');
      if (now !== undefined) S.data = { ...S.data, buds: now };
    } finally { sheet.classList.remove('budsBusy'); }
    if (!isOpen()) return; // closed while the Buds were answering
    const rows = $('sheet').querySelector('.rows'), scroll = rows ? rows.scrollTop : 0;
    await budsSheet();
    const again = $('sheet').querySelector('.rows');
    if (again) again.scrollTop = scroll;
  };
  return openSheet(title, async () => {
    const b = budsNow();
    if (!b) return [{ title: 'Your Galaxy Buds are not connected', sub: 'Connect them to this PC over Bluetooth', icon: 'bluetooth', tap: pick('actions', 'run', { steps: [{ kind: 'open', text: 'ms-settings:bluetooth' }] }) }];
    return [
      { heading: 'Noise control', note: 'How much of the sound around you comes through' },
      ...BUDS_NOISE.map(([v, name, mark]) => ({ title: name, sub: BUDS_NOISE_NOTES[v], icon: mark, active: b.noise === v, stay: true, tap: change('noise', v) })),
      { heading: 'Equaliser', note: 'The sound preset saved on the Buds' },
      ...BUDS_EQ.map((name, v) => ({ title: name, icon: 'mixer', active: b.eq === v, stay: true, tap: change('eq', v) })),
      { heading: 'Find my earbuds', note: 'Makes both earbuds beep loudly' },
      b.finding
        ? { title: 'Stop the beeping', icon: 'close', stay: true, tap: change('find', false) }
        : { title: 'Start beeping', sub: 'Take them out of your ears first', icon: 'bell', confirm: true, stay: true, tap: change('find', true) }
    ];
  });
}

menus.buds = ['Galaxy Buds', 'headphones', budsSheet];

const budsMode = (mode) => (d) => { const b = budsNow(d); return b && b.noise !== null && b.noise !== undefined ? b.noise === mode : undefined; };
TOGGLES.budsAnc = ['Noise cancelling', 'headphones', 'headphones', budsMode(1), (on) => act('buds', 'noise', { value: on ? 1 : 0 }), () => menus.buds[2]()];
TOGGLES.budsAmbient = ['Ambient sound', 'people', 'people', budsMode(2), (on) => act('buds', 'noise', { value: on ? 2 : 0 }), () => menus.buds[2]()];

TYPES.buds = {
  fields: [['label', 'Title', 'text']],
  build(t, node, spot) {
    const title = h('b'), status = h('span.sub');
    const side = (label) => {
      const r = { value: h('b'), where: h('span.sub') };
      r.node = h('div.budsSide', null, h('span.budsKey', null, label), h('span.value', null, r.value, h('small', null, '%')), r.where);
      return r;
    };
    const sides = { left: side('L'), right: side('R'), case: side('Case') };
    const modes = BUDS_NOISE.map(([v, name, mark]) => {
      const b = h('button', { onclick: () => act('buds', 'noise', { value: v }), title: name }, icon(mark), h('span', null, v === 1 ? 'ANC' : v === 2 ? 'Ambient' : name));
      return [v, b];
    });
    // Not connected: one clear message with a way to Bluetooth settings, in place of empty L, R and Case boxes that
    // were nearly invisible and, on big tiles, mostly empty space.
    const awayWords = h('b'), awaySub = h('span.sub', null, 'Connect them to this PC over Bluetooth'), away = h('div.budsAway', null, icon('headphones'), awayWords,
      awaySub,
      h('button.pill.budsBt', { onclick: pick('actions', 'run', { steps: [{ kind: 'open', text: 'ms-settings:bluetooth' }] }) }, icon('bluetooth'), h('span', null, 'Bluetooth settings')), budsCloseHolder());
const closeHolderBtn = away.querySelector('.budsCloseHolder'), btBtn = away.querySelector('.budsBt');
    const sidesBox = h('div.budsSides', null, Object.values(sides).map((r) => r.node)), modesBox = h('div.budsModes', null, modes.map(([, b]) => b));
    node.classList.add('buds');
    node.classList.toggle('short', spot.h < 3);
    node.append(
      h('div.top', null, icon('headphones'), title, status, press('more', 'Equaliser and more', () => menus.buds[2]())),
      sidesBox, modesBox, away);
    return (d) => {
      const b = budsNow(d), raw = d.buds;
      setText(title, t.label || budsName(raw));
      setText(status, b ? (b.eq !== null && b.eq !== undefined ? BUDS_EQ[b.eq] || '' : '') : '');
      const by = budsBusy(d);
      const small = spot.h < 3; // 2-row tiles: short words so the heading and its button both fit
      setText(awayWords, by ? (small ? 'In use by ' + (by === 'Galaxy Buds app' ? 'Buds app' : by) : budsBusyWords(by)[0]) : raw ? 'Connecting...' : 'Not connected');
      setText(closeHolderBtn.lastChild, small ? 'Close app' : 'Close Galaxy Buds app');
      setText(awaySub, by ? budsBusyWords(by)[1] : 'Connect them to this PC over Bluetooth');
      node.classList.toggle('budsBusy', !!by);
      closeHolderBtn.hidden = by !== 'Galaxy Buds app'; btBtn.hidden = !closeHolderBtn.hidden;
      if (closeHolderBtn.hidden) closeHolderBtn.disabled = false;
      node.classList.toggle('missing', !b);
      node.classList.toggle('budsOff', !b);
      sidesBox.hidden = modesBox.hidden = !b;
      away.hidden = !!b;
      for (const [key, r] of Object.entries(sides)) {
        const s = !b ? null : key === 'case' ? (b.case ? { battery: b.case } : null) : b[key];
        r.node.classList.toggle('gone', !s);
        r.node.style.setProperty('--level', s ? s.battery / 100 : 0);
        setText(r.value, s ? s.battery : '-');
        setText(r.where, !b ? '' : !s ? (key === 'case' ? 'Not known' : 'Not connected') : key === 'case' ? '' : budsWhere[s.where] || '');
      }
      for (const [v, btn] of modes) btn.classList.toggle('on', !!b && b.noise === v);
    };
  }
};

CATALOG.push(
  ['Galaxy Buds', 'Galaxy Buds', 'headphones', { type: 'buds', w: 6, h: 4 }],
  ['Galaxy Buds', 'Buds menu', 'headphones', { type: 'menu', what: 'buds', w: 2, h: 2 }],
  ['Galaxy Buds', 'Buds noise cancelling', 'headphones', { type: 'toggle', what: 'budsAnc', w: 2, h: 2 }],
  ['Galaxy Buds', 'Buds ambient sound', 'people', { type: 'toggle', what: 'budsAmbient', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): earbud batteries ---------- */
barPart('buds', { label: 'Galaxy Buds batteries', group: 'Galaxy Buds', icon: 'headphones', cells: 3,
  render(node) {
    const text = h('span.bpText');
    node.append(icon('headphones'), text);
    return (d) => {
      const b = budsNow(d);
      node.hidden = !b;
      if (!b) return;
      setText(text, [['L', b.left], ['R', b.right]].filter(([, s]) => s).map(([k, s]) => k + ' ' + s.battery + '%').join('  '));
    };
  },
  tap: () => budsSheet() });

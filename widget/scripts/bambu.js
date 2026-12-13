// Bambu Lab 3D printers: progress, temperatures, filament, and print controls over the printer's own local connection.

const BAMBU_STATES = { idle: 'Ready', prepare: 'Getting ready', running: 'Printing', pause: 'Paused', finish: 'Finished', failed: 'Failed', slicing: 'Slicing' };
const BAMBU_SPEEDS = [[1, 'Silent', '50%, quieter and slower'], [2, 'Standard', '100%'], [3, 'Sport', '124%'], [4, 'Ludicrous', '166%, fastest']];
// What the printer is doing at the moment (its "stage" number).
const BAMBU_STAGES = ['Printing', 'Levelling the bed', 'Heating the bed', 'Sweeping the axes', 'Changing filament', 'Paused', 'Paused: filament ran out',
  'Heating the nozzle', 'Calibrating extrusion', 'Scanning the bed', 'Checking the first layer', 'Identifying the build plate', 'Calibrating the lidar',
  'Homing', 'Cleaning the nozzle', 'Checking the nozzle temperature', 'Paused by you', 'Paused: front cover fell', 'Calibrating the lidar',
  'Calibrating flow', 'Paused: nozzle temperature problem', 'Paused: bed temperature problem', 'Unloading filament', 'Paused', 'Loading filament',
  'Calibrating motor noise', 'Paused: AMS lost', 'Paused: heatbreak fan too slow', 'Paused: chamber temperature problem', 'Cooling the chamber',
  'Paused by the G-code', 'Checking motor noise', 'Paused: nozzle covered in filament', 'Paused: cutter problem', 'Paused: first layer problem', 'Paused: nozzle clog'];

const bambuList = (d) => ((d || S.data).bambu && (d || S.data).bambu.printers) || [];
const bambuFind = (serial, d) => { const all = bambuList(d); return all.find((p) => p.serial === serial) || (!serial ? all[0] : null) || null; };
const bambuBusy = (p) => p && (p.state === 'running' || p.state === 'prepare' || p.state === 'pause');
const bambuPlace = (s) => (s.unit ? 'AMS ' + s.unit + ', slot ' + s.slot : 'External spool');

function bambuStatus(p) {
  if (!p) return 'Not added';
  if (p.status === 'refused') return 'Access code refused';
  if (p.status === 'offline') return 'Offline';
  if (!p.state) return 'Connecting...';
  if (p.error && p.state !== 'idle' && p.state !== 'finish') return 'Needs attention';
  if (bambuBusy(p) && p.stage > 0 && p.stage < BAMBU_STAGES.length) return BAMBU_STAGES[p.stage];
  return BAMBU_STATES[p.state] || p.state;
}

// "1 h 23 min left, done at 14:05"
function bambuTime(p) {
  if (!p || !bambuBusy(p) || !p.remaining) return '';
  const m = Math.round(p.remaining), left = m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
  const done = new Date(Date.now() + m * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return left + ' left, done at ' + done;
}

const bambuTemp = (t) => (t ? Math.round(t.now) + '\u00b0' + (t.target ? ' / ' + Math.round(t.target) + '\u00b0' : '') : '-');

// Runs a control, then redraws the open menu from the printer's next report.
function bambuSheet(serial) {
  const all = bambuList();
  if (!serial && all.length > 1) {
    return openSheet('Printers', async () => [
      { heading: 'Your printers', note: 'Choose one to control' },
      ...bambuList().map((p) => ({ title: p.name, sub: bambuStatus(p) + (bambuBusy(p) ? ', ' + Math.round(p.percent) + '%' : ''), icon: 'printer', stay: true, tap: () => bambuSheet(p.serial) }))]);
  }
  const first = bambuFind(serial);
  const title = first ? first.name : 'Bambu Lab printer';
  const isOpen = () => { const sheet = $('sheet'), top = sheet.querySelector('.sheetTop b'); return !sheet.hidden && top && top.textContent === title; };
  const run = (action, args) => async () => {
    const p = bambuFind(serial);
    const done = await act('bambu', action, { serial: p ? p.serial : '', ...args });
    if (done === undefined) return;
    setTimeout(async () => {
      if (!isOpen()) return;
      const rows = $('sheet').querySelector('.rows'), scroll = rows ? rows.scrollTop : 0;
      await bambuSheet(serial || (p && p.serial));
      const again = $('sheet').querySelector('.rows');
      if (again) again.scrollTop = scroll;
    }, 1500);
  };
  return openSheet(title, async () => {
    const p = bambuFind(serial);
    if (!p) return [{ title: 'No printer added yet', sub: 'Tap to add one', icon: 'printer', tap: () => { if (typeof connGo === 'function') connGo('bambu'); } }];
    if (!p.state) return [{ title: bambuStatus(p), sub: p.problem || 'Waiting for the printer', icon: p.status === 'online' ? 'printer' : 'warning' }];
    const busy = bambuBusy(p);
    const watch = p.camera ? [{ title: 'Watch the camera', sub: 'Fills the screen; tap it to come back', icon: 'video', stay: true, tap: () => openCamera('bambu:' + p.serial) }] : [];
    const rows = [...watch,{ heading: 'Print', note: busy ? (p.job || 'Current print') + (p.layers ? ', layer ' + p.layer + ' of ' + p.layers : '') : 'Nothing printing right now' }];
    if (busy) {
      rows.push(p.state === 'pause'
        ? { title: 'Resume', sub: bambuTime(p), icon: 'play', stay: true, tap: run('resume') }
        : { title: 'Pause', sub: bambuTime(p), icon: 'pause', stay: true, tap: run('pause') });
      rows.push({ title: 'Stop the print', sub: 'Cancels it for good', icon: 'stop', confirm: true, stay: true, tap: run('stop') });
    } else rows.push({ title: bambuStatus(p), sub: p.job ? 'Last print: ' + p.job : '', icon: 'printer' });
    if (p.error || p.alerts.length) {
      rows.push({ heading: 'Alerts', note: 'Codes from the printer; Bambu Handy and the printer screen explain them' });
      if (p.error) rows.push({ title: 'Print error ' + p.error, icon: 'warning' });
      for (const a of p.alerts) rows.push({ title: 'HMS ' + a, icon: 'warning' });
    }
    rows.push({ heading: 'Speed', note: 'Changes the current print straight away' },
      ...BAMBU_SPEEDS.map(([v, name, note]) => ({ title: name, sub: note, icon: 'gauge', active: p.speed === v, stay: true, choice: 'speed', tap: run('speed', { value: v }) })));
    if (p.hasLight) rows.push({ heading: 'Light', note: 'The light inside the printer' },
      { title: p.light ? 'Turn the light off' : 'Turn the light on', icon: 'light', active: p.light, stay: true, tap: run('light', { on: !p.light }) });
    rows.push({ heading: 'Temperatures', note: 'Now, then what it is heading for' },
      ...p.nozzles.map((t, i) => ({ title: (p.nozzles.length > 1 ? (i === 0 ? 'Right nozzle' : 'Left nozzle') : 'Nozzle') + ': ' + bambuTemp(t), icon: 'bolt' })),
      ...(p.bed ? [{ title: 'Bed: ' + bambuTemp(p.bed), icon: 'bolt' }] : []),
      ...(p.chamber ? [{ title: 'Chamber: ' + bambuTemp(p.chamber), icon: 'bolt' }] : []),
      { title: 'Fans: part ' + p.fans.part + '%, aux ' + p.fans.aux + '%, chamber ' + p.fans.chamber + '%', icon: 'weather' });
    const spools = p.spools.filter((s) => !s.empty);
    if (spools.length) rows.push({ heading: 'Filament', note: 'Loaded in the AMS and on the back' + (p.humidity.length ? '. AMS humidity level ' + p.humidity.join(', ') : '') },
      ...spools.map((s) => ({ title: (s.name || s.type) + (s.active ? ' (in use)' : ''), sub: bambuPlace(s) + (s.remain >= 0 ? ', about ' + s.remain + '% left' : ''), color: s.color || undefined, active: s.active })));
    rows.push({ heading: 'Printer', note: (p.model ? p.model + ', ' : '') + p.ip + (p.wifi ? ', Wi-Fi ' + p.wifi : '') },
      { title: 'Ask for a full update', sub: 'Normally it arrives by itself', icon: 'restart', stay: true, tap: run('refresh') });
    return rows;
  });
}

menus.bambu = ['3D printer', 'printer', () => bambuSheet('')];

TOGGLES.bambuLight = ['Printer light', 'light', 'light', (d) => { const p = bambuFind('', d); return p && p.hasLight ? p.light : undefined; }, (on) => act('bambu', 'light', { on }), () => menus.bambu[2]()];

TYPES.bambu = {
  fields: [['serial', 'Printer', 'select', () => [['', 'The first printer'], ...bambuList().map((p) => [p.serial, p.name])]], ['label', 'Title', 'text'], ['camera', 'Show the camera (hides itself when the printer sends no picture)', 'check']],
  build(t, node, spot) {
    if (t.camera === undefined) t.camera = !t.noCamera; // on unless turned off
    const cam = h('div.bambuCam');
    // camFor: the camera on show. lastLive: when it last had a picture. gaveUp: when it was hidden for having none.
    let camFor = null, lastLive = 0, gaveUp = 0;
    const camera = (p) => {
      const now = Date.now();
      if (camFor && cam.querySelector('.camera.live')) lastLive = now;
      if (camFor && now - lastLive > 60000) gaveUp = now; // a minute without a picture: hide it
      if (gaveUp && now - gaveUp > 300000) gaveUp = 0; // and look again every five minutes
      const want = t.camera && !gaveUp && spot.w >= 8 && spot.h >= 3 && p && p.camera ? 'bambu:' + p.serial : null;
      if (want === camFor) return;
      camFor = want;
      lastLive = now;
      cam.replaceChildren(...(want ? [cameraWall([want], 1, 1, () => openCamera(want))] : []));
      node.classList.toggle('withCam', !!want);
    };
    const born = Date.now();
    const watch = setInterval(() => {
      if (node.isConnected) camera(bambuFind(t.serial));
      else if (Date.now() - born > 5000) clearInterval(watch); // the tile was replaced
    }, 2000);
    const title = h('b'), status = h('span.sub');
    const percent = h('b'), job = h('span.bambuJob'), layer = h('span.sub'), time = h('span.sub');
    const temps = h('div.bambuTemps'), spools = h('div.bambuSpools');
    const pause = h('button', { onclick: () => { const p = bambuFind(t.serial); act('bambu', p && p.state === 'pause' ? 'resume' : 'pause', { serial: p ? p.serial : '' }); } }, icon('pause'), h('span', null, 'Pause'));
    let armed = 0;
    const stop = h('button', { onclick: () => {
      const p = bambuFind(t.serial);
      if (Date.now() - armed > 3000) { armed = Date.now(); setText(stop.lastChild, 'Tap again'); setTimeout(() => setText(stop.lastChild, 'Stop'), 3000); return; }
      armed = 0;
      setText(stop.lastChild, 'Stop');
      act('bambu', 'stop', { serial: p ? p.serial : '' });
    } }, icon('stop'), h('span', null, 'Stop'));
    const light = h('button', { onclick: () => { const p = bambuFind(t.serial); act('bambu', 'light', { serial: p ? p.serial : '', on: !(p && p.light) }); } }, icon('light'), h('span', null, 'Light'));
    node.classList.add('bambu');
    node.classList.toggle('short', spot.h < 3);
    node.classList.toggle('narrow', spot.w < 6);
    node.append(cam, h('div.bambuInfo', null,
      h('div.top', null, icon('printer'), title, status, press('more', 'Printer controls', () => bambuSheet(t.serial))),
      h('div.bambuMain', null, h('span.value', null, percent, h('small', null, '%')), h('div.bambuWhat', null, job, layer, time)),
      h('div.bambuBar'),
      temps, spools,
      h('div.bambuButtons', null, pause, stop, light)));
    return (d) => {
      const p = bambuFind(t.serial, d), busy = bambuBusy(p), shown = !!(p && p.state);
      // The camera sits beside the details when the tile has room for both.
      camera(p);
      setText(title, t.label || (p ? p.name : 'Bambu Lab printer'));
      setText(status, bambuStatus(p));
      node.classList.toggle('missing', !shown || p.status !== 'online');
      node.classList.toggle('idle', !busy);
      node.classList.toggle('alert', !!(p && p.error));
      const pct = p && (busy || p.state === 'finish') ? p.percent : 0;
      node.style.setProperty('--level', pct / 100);
      setText(percent, shown && (busy || p.state === 'finish') ? Math.round(pct) : '-');
      setText(job, !p ? 'Add your printer under Connections' : !shown ? p.problem || 'Waiting for the printer' : p.job || (busy ? 'Printing' : 'Nothing printing'));
      setText(layer, busy && p.layers ? 'Layer ' + p.layer + ' of ' + p.layers : '');
      setText(time, busy ? bambuTime(p) : p && p.state === 'finish' ? 'Finished' : '');
      const tempText = !shown ? [] : [...p.nozzles.map((n, i) => [p.nozzles.length > 1 ? (i === 0 ? 'R' : 'L') : 'Nozzle', n]), ['Bed', p.bed], ['Chamber', p.chamber]].filter(([, v]) => v);
      const key = JSON.stringify(tempText);
      if (temps.dataset.key !== key) {
        temps.dataset.key = key;
        temps.replaceChildren(...tempText.map(([k, v]) => h('span.bambuTemp', null, h('small', null, k), ' ', bambuTemp(v))));
      }
      const loaded = shown ? p.spools.filter((s) => !s.empty) : [];
      const spoolKey = JSON.stringify(loaded.map((s) => [s.color, s.type, s.active]));
      if (spools.dataset.key !== spoolKey) {
        spools.dataset.key = spoolKey;
        spools.replaceChildren(...loaded.map((s) => {
          const chip = h('span.bambuSpool' + (s.active ? '.on' : ''), { title: bambuPlace(s) + ': ' + (s.name || s.type) }, h('i'), s.type);
          chip.style.setProperty('--spool', s.color || '#888');
          return chip;
        }));
      }
      setIcon(pause.firstChild, p && p.state === 'pause' ? 'play' : 'pause');
      setText(pause.lastChild, p && p.state === 'pause' ? 'Resume' : 'Pause');
      pause.disabled = stop.disabled = !busy;
      light.hidden = !(p && p.hasLight);
      light.classList.toggle('on', !!(p && p.light));
    };
  }
};

const bambuCameraName = (id) => ((bambuFind(id.slice(6)) || {}).name || 'Printer') + ' camera';

// Just the printer's camera, kept apart from the CCTV cameras.
TYPES.bambuCam = {
  fields: [['serial', 'Printer', 'select', () => [['', 'The first printer'], ...bambuList().map((p) => [p.serial, p.name])]]],
  build(t, node, spot) {
    let showing; // undefined, so the first draw happens even with no printer (id null)
    node.classList.add('camerasTile', 'bambuCamTile');
    return (d) => {
      const p = bambuFind(t.serial, d), id = p ? 'bambu:' + p.serial : null;
      if (id === showing) return;
      showing = id;
      node.replaceChildren(id ? cameraWall([id], spot.w, spot.h, () => openCamera(id)) : h('p.problem', null, 'Add your printer in the editor under Connections.'));
    };
  }
};

// For the editor's Connections drawer.
function bambuCard() {
  const x0 = S.data.bambu || {}, found = x0.found || [], mine = x0.printers || [];
  const add = (fields, button) => async () => {
    button.disabled = true;
    setText(button, 'Checking...');
    const ok = await act('bambu', 'add', fields());
    button.disabled = false;
    setText(button, 'Add');
    if (ok !== undefined) { toast('Printer added.'); setTimeout(() => { if (drawer) drawer(); }, 1200); }
  };
  const foundRows = found.map((f) => {
    const code = h('input', { type: 'password', placeholder: 'Access code', 'aria-label': 'Access code for ' + f.name, autocomplete: 'off' });
    const button = h('button', null, 'Add');
    button.onclick = add(() => ({ serial: f.serial, ip: f.ip, code: code.value }), button);
    return [h('p', null, h('b', null, f.name || 'Printer'), ' ' + [f.model, f.ip].filter(Boolean).join(', ')), h('div.step', null, code, button)];
  }).flat();
  const ip = h('input', { type: 'text', placeholder: 'IP address', 'aria-label': 'Printer IP address', autocomplete: 'off' });
  const serial = h('input', { type: 'text', placeholder: 'Serial number', 'aria-label': 'Printer serial number', autocomplete: 'off' });
  const code = h('input', { type: 'password', placeholder: 'Access code', 'aria-label': 'Printer access code', autocomplete: 'off' });
  const manual = h('button', null, 'Add');
  manual.onclick = add(() => ({ ip: ip.value, serial: serial.value, code: code.value }), manual);
  // New printers appear while the drawer is open, but never redraw under someone typing.
  let seen = found.length + ':' + mine.length;
  const timer = setInterval(() => {
    if (!manual.isConnected) return clearInterval(timer);
    const x = S.data.bambu || {}, now = (x.found || []).length + ':' + (x.printers || []).length;
    if (now !== seen && !document.activeElement.closest('.card input')) { seen = now; if (drawer) drawer(); }
  }, 1500);
  return h('div.card', null, h('b', null, 'Bambu Lab printers'),
    h('ol', null,
      h('li', null, 'On the printer\'s screen, open Settings, then Network (WLAN on P1 and A1 printers), and note the Access Code.'),
      h('li', null, 'Type it next to your printer below and press Add. Printers on this network show up by themselves.')),
    h('p', null, 'Watching works in any mode. To pause, stop or change speed and the light from here, newer printer software needs LAN only mode with Developer mode turned on in the same settings.'),
    ...mine.map((p) => [h('p', null, [p.model, p.ip, bambuStatus(p)].filter(Boolean).join(', ') + (p.problem ? '. ' + p.problem : '')),
      p.camera ? h('p', null, 'Camera: ready. It shows on the 3D printer tile when the tile is wide enough, or add the Printer camera tile.')
        : p.cameraOff ? h('p', null, 'Camera: off for your network. On the printer\'s screen, open Settings, then Network, and turn on LAN Only Liveview. That turns off the camera in Bambu\'s app, and only one viewer can watch at a time.') : null,
      h('div.step', null,
      h('input', { type: 'text', value: p.name, 'aria-label': 'Printer name', onchange: (e) => act('bambu', 'rename', { serial: p.serial, name: e.target.value }) }),
      press('trash', 'Remove ' + p.name, async () => { await act('bambu', 'remove', { serial: p.serial }); setTimeout(() => { if (drawer) drawer(); }, 800); }))]).flat(),
    ...(foundRows.length ? [h('p', null, 'Found on your network:'), ...foundRows] : [h('p', null, mine.length ? '' : 'Looking for printers on your network...')]),
    h('details', null, h('summary', null, 'Add one by its address instead'), h('div.step', null, ip, serial, code, manual)),
    h('p', null, 'Access codes stay on this PC, encrypted for your Windows account.'));
}

CATALOG.push(
  ['Bambu Lab printers', '3D printer', 'printer', { type: 'bambu', w: 10, h: 4, camera: true }],
  ['Bambu Lab printers', 'Printer camera', 'video', { type: 'bambuCam', w: 6, h: 4 }],
  ['Bambu Lab printers', 'Printer menu', 'printer', { type: 'menu', what: 'bambu', w: 2, h: 2 }],
  ['Bambu Lab printers', 'Printer light', 'light', { type: 'toggle', what: 'bambuLight', w: 2, h: 2 }]);

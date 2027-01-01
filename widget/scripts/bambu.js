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

// What the printer's error codes mean, worked out from Bambu Lab's own public list (e.bambulab.com/query.php, read
// 2026-12-29). Codes that are not here are shown as they are. 0701 to 0707 are further AMS units with the same endings.
const BAMBU_ERRORS = {
  '0300-4000': 'Could not find the bed height, so the print stopped', '0300-4002': 'Bed levelling failed, so the print stopped', '0300-4005': 'The hotend fan is not running at the right speed',
  '0300-4006': 'The nozzle is clogged', '0300-4008': 'The AMS could not change the filament', '0300-4009': 'Could not find the home position', '0300-400C': 'The print was cancelled',
  '0300-400D': 'Could not carry on after the power cut', '0300-8000': 'Paused for an unknown reason. You can resume it', '0300-8001': 'Paused by you', '0300-8002': 'The first layer looks wrong. Check it before you resume',
  '0300-8003': 'The print may have come loose (spaghetti). Check it before you resume', '0300-8004': 'The filament ran out. Load some more', '0300-8005': 'The front cover fell off. Put it back on',
  '0300-8006': 'The build plate marker was not seen. Check the plate is straight', '0300-8007': 'The power went off during a print. Check it is still stuck down before you resume',
  '0300-8008': 'Nozzle temperature problem', '0300-8009': 'Bed temperature problem', '0300-800A': 'Filament is piling up in the waste chute. Clear it', '0300-800B': 'The filament cutter is stuck',
  '0300-800C': 'The printer missed some steps. Check nothing is blocking the print head', '0300-800D': 'Filament is not coming out properly', '0300-800E': 'The print file is gone. Check the storage card',
  '0300-800F': 'The door is open', '0300-8010': 'The hotend fan is not running at the right speed', '0300-8011': 'The wrong build plate is fitted for this print', '0300-8013': 'Paused by the print file. Resume it when ready',
  '0300-8014': 'The nozzle is covered in filament, or the build plate is not on properly', '0300-8016': 'The nozzle is clogged', '0300-8017': 'Something is on the bed. Clear it, then resume', '0300-8018': 'Chamber temperature problem',
  '0300-8019': 'No build plate was found', '0500-4001': 'Could not reach Bambu Cloud', '0500-4003': 'The printer could not read the print file', '0500-4006': 'Not enough storage space for this print',
  '0500-400B': 'The print file did not download. Check the network', '0500-400C': 'No storage card. Put one in and start again', '0500-400E': 'The print was cancelled', '0500-4015': 'Not enough storage space for this print',
  '0500-4037': 'This file was sliced for another printer', '0500-4038': 'This file was sliced for another nozzle size', '0500-403F': 'The print did not download. Check the network', '0500-8013': 'The print file is gone. Check the storage card',
  '0700-8001': 'Could not cut the filament. Check the cutter', '0700-8002': 'The filament cutter is stuck', '0700-8003': 'Could not pull the filament out of the extruder', '0700-8004': 'The AMS could not pull the filament back. Check the spool turns freely',
  '0700-8005': 'The AMS could not feed the filament. Trim its end flat and put it back', '0700-8006': 'The filament is not reaching the extruder. Check for a tangle', '0700-8007': 'Filament is not coming out. The extruder may be clogged',
  '0700-8010': 'The AMS motor is struggling. Check for a tangle or a stuck spool', '0700-8011': 'The AMS filament ran out. Put a new spool in the same slot', '0700-8013': 'Clearing out the old filament took too long. Check for a clog',
  '07FF-8001': 'Could not cut the filament. Check the cutter', '07FF-8002': 'The filament cutter is stuck', '07FF-8004': 'Could not pull the filament back. Check the spool turns freely',
  '07FF-8005': 'Could not feed the filament. Trim its end flat and check the spool', '07FF-8010': 'The spool on the back may be stuck', '07FF-8011': 'The filament on the back ran out. Load some more', '07FF-8013': 'Clearing out the old filament took too long. Check for a clog'
};
const bambuWords = (code) => BAMBU_ERRORS[String(code || '').replace(/^070[1-7]/, '0700')] || '';
// Somebody cancelled or paused it: nothing is wrong.
const bambuOwnDoing = (code) => /^(0300-400C|0500-400E|0300-8001)$/.test(code || '');
// The printer's own messages (HMS) that are serious: the third group is 0001 or 0002 for those, higher for notes.
const bambuSerious = (p) => ((p && p.alerts) || []).filter((a) => /^\w{4}-\w{4}-000[12]-/.test(a));
// One line about what is wrong, or ''.
function bambuTrouble(p) {
  if (!p || !p.state) return '';
  if (p.error && !bambuOwnDoing(p.error)) return bambuWords(p.error) || 'Error ' + p.error;
  const a = bambuSerious(p);
  return a.length ? 'Printer message ' + a[0] + (a.length > 1 ? ', +' + (a.length - 1) + ' more' : '') : '';
}

const bambuList = (d) => ((d || S.data).bambu && (d || S.data).bambu.printers) || [];
const bambuFind = (serial, d) => { const all = bambuList(d); return all.find((p) => p.serial === serial) || (!serial ? all[0] : null) || null; };
const bambuBusy = (p) => p && (p.state === 'running' || p.state === 'prepare' || p.state === 'pause');
const bambuPlace = (s) => (s.unit ? 'AMS ' + s.unit + ', slot ' + s.slot : 'External spool');

function bambuStatus(p) {
  if (!p) return 'Not added';
  if (p.status === 'refused') return 'Access code refused';
  if (p.status === 'offline') return 'Offline';
  if (!p.state || p.status !== 'online') return 'Connecting...';
  if (p.error && p.state !== 'idle' && p.state !== 'finish') return 'Needs attention';
  if (bambuBusy(p) && p.stage > 0 && p.stage < BAMBU_STAGES.length) return BAMBU_STAGES[p.stage];
  return BAMBU_STATES[p.state] || p.state;
}

const bambuUp = (p) => !!p && p.status === 'online';
// "1 h 23 min left, done at 14:05"; while the printer cannot be reached, when it was last heard.
function bambuTime(p) {
  if (p && p.state && !bambuUp(p)) return p.heard ? 'Last heard at ' + new Date(p.heard).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  if (!p || !bambuBusy(p) || !p.remaining) return '';
  const m = Math.round(p.remaining), left = m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
  const done = new Date(Date.now() + m * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return left + ' left, done at ' + done;
}

const bambuTemp = (t) => (t ? Math.round(t.now) + '\u00b0' + (t.target ? ' / ' + Math.round(t.target) + '\u00b0' : '') : '-');

// The page of controls; in a menu tile, which has no room for it, a list that the tile redraws by itself.
function bambuSheet(serial) {
  if (!inlineSheet) return bambuPage(serial);
  const all = bambuList();
  if (!serial && all.length > 1) {
    return openSheet('Printers', async () => [
      { heading: 'Your printers', note: 'Choose one to control' },
      ...bambuList().map((p) => ({ title: p.name, sub: bambuStatus(p) + (bambuBusy(p) ? ', ' + Math.round(p.percent) + '%' : ''), icon: 'printer', stay: true, tap: () => bambuSheet(p.serial) }))]);
  }
  const first = bambuFind(serial);
  const title = first ? first.name : 'Bambu Lab printer';
  const run = (action, args) => () => { const p = bambuFind(serial); return act('bambu', action, { serial: p ? p.serial : '', ...args }); };
  return openSheet(title, async () => {
    const p = bambuFind(serial);
    if (!p) return [{ title: 'No printer added yet', sub: 'Tap to add one', icon: 'printer', tap: () => { if (typeof connGo === 'function') connGo('bambu'); } }];
    if (!p.state || !bambuUp(p)) return [{ title: bambuStatus(p), sub: p.problem || 'Waiting for the printer', icon: p.status === 'online' ? 'printer' : 'warning' },
      ...(p.state ? [{ title: (BAMBU_STATES[p.state] || p.state) + (bambuBusy(p) ? ', ' + Math.round(p.percent) + '%' : '') + (p.job ? ': ' + p.job : ''), sub: bambuTime(p), icon: 'clock' }] : [])];
    const busy = bambuBusy(p);
    const watch = p.camera ? [{ title: 'Watch the camera', sub: 'Fills the screen; tap it to come back', icon: 'video', stay: true, tap: () => openCamera('bambu:' + p.serial) }] : [];
    const rows = [...watch,{ heading: 'Print', note: busy ? (p.job || 'Current print') + (p.layers ? ', layer ' + p.layer + ' of ' + p.layers : '') : 'Nothing printing right now' }];
    if (busy) {
      rows.push(p.state === 'pause'
        ? { title: 'Resume', sub: bambuTime(p), icon: 'play', stay: true, tap: run('resume') }
        : { title: 'Pause', sub: bambuTime(p), icon: 'pause', stay: true, tap: run('pause') });
      rows.push({ title: 'Stop the print', sub: 'Cancels it for good', icon: 'stop', confirm: true, stay: true, tap: run('stop') });
    } else rows.push({ title: bambuStatus(p), sub: p.job ? 'Last print: ' + p.job : '', icon: 'printer' });
    if (tilesOfType('bambu').concat(tilesOfType('bambuCam')).some((t) => t.keepPrints)) rows.push({ title: 'Past prints', sub: 'With a picture of each', icon: 'clock', stay: true, tap: () => stillsSheet('print', 'bambu:' + p.serial, 'Past prints') });
    if (p.error || p.alerts.length) {
      rows.push({ heading: 'Alerts', note: 'Bambu Handy and the printer screen say more about each code' });
      if (p.error) rows.push({ title: bambuWords(p.error) || 'Print error ' + p.error, sub: bambuWords(p.error) ? 'Code ' + p.error : '', icon: 'warning' });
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

/* ---------- The page: the camera and the print, heat and fans, filament, and the printer itself, at once ---------- */

const BAMBU_CHECKS = { first_layer_inspector: ['Check the first layer', 'Stops early when it looks wrong'], spaghetti_detector: ['Watch for spaghetti', 'Spots a print that came loose'], buildplate_marker_detector: ['Check the build plate', 'Looks for the right plate first'] };
const BAMBU_MOST = { nozzle: 300, bed: 100, chamber: 60 };

function bambuPage(serial) {
  const now = () => bambuFind(serial), send = (action, args) => { const p = now(); return act('bambu', action, { serial: p ? p.serial : '', ...args }); };
  const first = now(), all = bambuList(), status = h('span.pgState');
  const others = all.length > 1 ? all.map((x) => h('button.pill.quiet' + (first && x.serial === first.serial ? '.on' : ''), { onclick: () => { at.close(); bambuPage(x.serial); } }, x.name)) : [];
  const at = sheetPage(first ? first.name : 'Bambu Lab printer', [status, ...others], (box) => {
    const empty = h('div.lwEmpty', null, h('span.connMark.big', null, icon('printer')), h('b'), h('span.sub'), typeof connSetupButton === 'function' ? connSetupButton('bambu', 'Add printer', 'add') : null);
    // The print
    const view = h('div.pgView'), job = h('b.bambuJob'), percent = h('span.pgBig'), time = h('span.sub'), layer = h('span.sub'), bar = h('div.bambuBar'), c = bambuControls({ serial });
    const print = h('section.pgCard', null, view, h('div.pgPrint', null, percent, h('div.bambuWhat', null, job, time, layer)), bar, h('div.bambuButtons', null, c.pause, c.stop, c.light), h('div.pgSeg', null, ...c.speeds));
    // What needs saying first: something wrong, or controls the printer will turn down
    const wrong = h('div.pgNotes'), clear = h('button.pill.quiet', { onclick: () => send('clearError') }, 'Clear this message');
    const locked = pgCard('Some controls may be refused', '', h('p.nlNote', null, 'This printer only takes most controls from Bambu\'s own apps. To use them here, turn on LAN only mode and then Developer mode on the printer, under Settings, Network. LAN only mode stops Bambu Handy and printing over the cloud, so it is your choice. Watching works either way.'));
    const troubles = pgCard('Needs attention', '', wrong, clear);
    const left = h('div.pgCol', null, troubles, print), heat = h('div.pgCol'), spools = h('div.pgCol'), side = h('div.pgCol');
    let camFor = null, heatKey = '', fanKey = '', spoolKey = '', sideKey = '', heats = [], fans = [];
    // Choosing a temperature does nothing by itself: the button under it does, with a second tap.
    const heater = (name, part, nozzle, read) => {
      let want = 0, touched = 0, target = 0;
      const most = BAMBU_MOST[part], temp = h('span.pgBig'), going = h('span.sub'), input = h('input', { type: 'range', min: 0, max: most, step: 5, value: 0, 'aria-label': name + ' temperature', oninput: () => { want = Number(input.value); touched = Date.now(); say(); } });
      const set = twoTap('.pill', 'bolt', '', () => { send('temp', { part, nozzle, value: want }); touched = 0; }), off = h('button.pill.quiet', { onclick: () => { send('temp', { part, nozzle, value: 0 }); touched = 0; } }, 'Off');
      const say = () => { set.say(!want ? 'Choose a temperature' : (want === target ? 'Set to ' : 'Heat to ') + want + '\u00b0'); set.disabled = !want || want === target; };
      const node = h('div.pgHeat', null, h('div.pgHeatTop', null, h('b', null, name), temp, going), input, h('div.nlRow', null, set, off));
      return { node, update(p) {
        const t = read(p);
        if (!t) return;
        target = Math.round(t.target);
        setText(temp, Math.round(t.now) + '\u00b0'); setText(going, t.target ? 'heading for ' + Math.round(t.target) + '\u00b0' : 'off');
        node.classList.toggle('on', t.target > 0);
        off.disabled = !t.target;
        if (Date.now() - touched > 20000 && document.activeElement !== input && want !== t.target) { want = t.target; input.value = want; }
        say();
      } };
    };
    const allOff = h('button.pill.quiet', { onclick: () => send('heatOff') }, 'Turn all heaters off'), heatList = h('div.pgHeats'), fanList = h('div.pgFans');
    heat.append(pgCard('Heat', allOff, heatList, h('p.nlNote', null, 'A heater you turn on here stays on until you turn it off or a print changes it.')), pgCard('Fans', 'The printer moves these itself during a print', fanList));
    const spoolList = h('div.pgSpools'), unload = twoTap('.pill.quiet', 'close', 'Unload', () => send('unload')), damp = h('p.nlNote');
    spools.append(pgCard('Filament', unload, spoolList, damp));
    const home = twoTap('.pill.quiet', 'home', 'Send the print head home', () => send('home')), rows = h('div.rows.pgRows'), info = h('p.nlNote');
    side.append(locked, pgCard('Printer', '', rows, home, info));
    // The Discord status is for whichever printer is printing (Presence.cs), so its two switches are not kept per printer.
    const onDiscord = () => (S.data.discord || {}).status === 'connected', flip = (what) => { S.config[what] = !S.config[what]; save(); };
    const past = () => tilesOfType('bambu').concat(tilesOfType('bambuCam')).some((t) => t.keepPrints);
    return () => {
      const p = now(), up = bambuUp(p), ready = !!(p && p.state), busy = bambuBusy(p), paused = !!p && p.state === 'pause';
      setText(status, p ? bambuStatus(p) : '');
      if (!ready) {
        if (box.firstChild !== empty) { box.replaceChildren(empty); camFor = null; view.replaceChildren(); }
        setText(empty.children[1], p ? bambuStatus(p) : 'No printer added yet');
        setText(empty.children[2], p ? p.problem || 'Waiting for the printer' : 'Add your printer once, and its camera and controls show here.');
        if (empty.children[3]) empty.children[3].hidden = !!p;
        return;
      }
      if (box.firstChild !== left) box.replaceChildren(left, heat, spools, side);
      box.classList.toggle('pgDead', !up);
      const cam = up && p.camera ? 'bambu:' + p.serial : null;
      if (cam !== camFor) { camFor = cam; view.hidden = !cam; view.replaceChildren(...(cam ? [cameraWall([cam], 1, 1, () => openCamera(cam))] : [])); }
      setText(percent, busy ? Math.round(p.percent) + '%' : bambuStatus(p)); percent.classList.toggle('pgWord', !busy);
      setText(job, p.job || 'Nothing printing'); setText(time, up ? bambuTime(p) : p.problem || bambuTime(p)); setText(layer, busy && p.layers ? 'Layer ' + p.layer + ' of ' + p.layers : !busy && p.job ? 'Last print' : '');
      bar.hidden = !busy; bar.style.setProperty('--level', p.percent / 100);
      c.update(p);
      const said = [...(p.error ? [bambuWords(p.error) ? bambuWords(p.error) + ' (code ' + p.error + ')' : 'Print error ' + p.error] : []), ...p.alerts.map((a) => 'Printer message ' + a)];
      troubles.hidden = !said.length; clear.hidden = !p.error;
      if (wrong.dataset.said !== said.join('|')) { wrong.dataset.said = said.join('|'); wrong.replaceChildren(...said.map((x) => h('p', null, icon('warning'), h('span', null, x)))); }
      locked.hidden = !p.locked;
      const hk = p.nozzles.length + ':' + !!p.bed + ':' + !!p.chamberHeat;
      if (hk !== heatKey) {
        heatKey = hk;
        heats = [...p.nozzles.map((t, i) => heater(p.nozzles.length > 1 ? (i ? 'Left nozzle' : 'Right nozzle') : 'Nozzle', 'nozzle', i, (x) => x.nozzles[i])), ...(p.bed ? [heater('Bed', 'bed', 0, (x) => x.bed)] : []), ...(p.chamberHeat && p.chamber ? [heater('Chamber', 'chamber', 0, (x) => x.chamber)] : [])];
        heatList.replaceChildren(...heats.map((x) => x.node));
      }
      heats.forEach((x) => x.update(p));
      allOff.disabled = !up || (busy && !paused) || ![...p.nozzles, p.bed, p.chamberHeat && p.chamber].some((t) => t && t.target > 0);
      const list = p.fanList || [], fk = list.map((f) => f.id).join();
      if (fk !== fanKey) {
        fanKey = fk;
        fans = list.map((f) => fader({ label: f.name + ' fan', icon: 'weather', offText: 'Off', across: true, slow: 600, wheel: 10,
          get: () => { const x = ((now() || {}).fanList || []).find((y) => y.id === f.id); return x ? { value: x.value, muted: !x.value } : null; }, set: (value) => send('fan', { fan: f.id, value }), tap: (was) => send('fan', { fan: f.id, value: was ? 0 : 100 }) }));
        fanList.replaceChildren(...fans.map((f) => f.node));
        fanList.parentNode.hidden = !fans.length;
      }
      fans.forEach((f) => f.update(S.data));
      const canChange = up && (!busy || paused), sk = JSON.stringify([p.spools, canChange]);
      if (sk !== spoolKey) {
        spoolKey = sk;
        spoolList.replaceChildren(...(p.spools.length ? p.spools.map((s) => {
          const load = s.unit && !s.empty && !s.active ? twoTap('.pill.quiet', 'play', 'Load', () => send('load', { unit: s.unit, slot: s.slot })) : null;
          if (load) load.disabled = !canChange;
          return h('div.pgSpool' + (s.active ? '.on' : '') + (s.empty ? '.empty' : ''), null, h('i', { style: { background: s.color || 'transparent' } }), h('div', null, h('b', null, s.empty ? 'Empty' : s.name || s.type), h('span.sub', null, bambuPlace(s) + (s.active ? ', in use' : '')),
            s.remain >= 0 && !s.empty && s.tagged !== false ? h('span.pgLeft', { role: 'img', 'aria-label': 'About ' + s.remain + '% left', style: { '--level': s.remain / 100 } }, h('span', null, s.remain + '%')) : null), load);
        }) : [h('p.nlNote', null, 'The printer reports no filament.')]));
      }
      unload.disabled = !canChange || !p.spools.some((s) => s.active);
      setText(damp, [p.humidity.length ? 'AMS dampness level ' + p.humidity.join(', ') + ' of 5.' : '', busy && !paused ? 'Filament can be changed once the print is paused or done.' : 'Loading heats the nozzle and moves filament.'].filter(Boolean).join(' '));
      home.disabled = !up || busy;
      const kk = JSON.stringify([p.checks, p.timelapse, past(), S.config.discordPrints, S.config.discordPrintNoName, onDiscord()]);
      if (kk !== sideKey) {
        sideKey = kk;
        const swap = (title, sub, on, run, mark) => ({ title, sub, icon: mark || 'camera', active: on, stay: true, toggles: true, tap: run });
        fillRows(rows, [...(p.checks || []).filter((x) => BAMBU_CHECKS[x.name]).map((x) => swap(...BAMBU_CHECKS[x.name], x.on, () => send('check', { name: x.name, on: !(((now() || {}).checks || []).find((y) => y.name === x.name) || {}).on }))),
          ...(typeof p.timelapse === 'boolean' ? [swap('Record a timelapse', 'From the next print', p.timelapse, () => send('timelapse', { on: !(now() || {}).timelapse }))] : []),
          ...(past() ? [{ title: 'Past prints', sub: 'With a picture of each', icon: 'clock', stay: true, tap: () => stillsSheet('print', 'bambu:' + p.serial, 'Past prints') }] : []),
          swap('Show prints on Discord', onDiscord() ? 'On your profile while printing. Takes turns with a song' : 'Connect Discord first, under Connections', !!S.config.discordPrints, () => flip('discordPrints'), 'chat'),
          ...(S.config.discordPrints ? [swap('Hide the print\'s name', 'Discord then only says 3D printing and how far it is', !!S.config.discordPrintNoName, () => flip('discordPrintNoName'), 'lock')] : []),
          { title: 'Ask for a full update', sub: 'Normally it arrives by itself', icon: 'restart', stay: true, tap: () => send('refresh') }], () => {});
      }
      setText(info, [p.model, p.chamber && !p.chamberHeat ? 'chamber ' + Math.round(p.chamber.now) + '\u00b0' : '', p.wifi ? 'Wi-Fi ' + p.wifi : '', p.cameraOff ? 'Camera: turn on LAN Only Liveview on the printer (Settings, Network)' : ''].filter(Boolean).join(', '));
    };
  });
  return at;
}

menus.bambu = ['3D printer', 'printer', () => bambuSheet('')];

TOGGLES.bambuLight = ['Printer light', 'light', 'light', (d) => { const p = bambuFind('', d); return bambuUp(p) && p.hasLight ? p.light : undefined; }, (on) => act('bambu', 'light', { on }), () => menus.bambu[2]()];

// Pause, stop (second tap), light and speed for a tile, kept up to date by update(p).
function bambuControls(t) {
  const now = () => bambuFind(t.serial), serial = () => { const p = now(); return p ? p.serial : ''; };
  const pause = h('button', { onclick: () => { const p = now(); act('bambu', p && p.state === 'pause' ? 'resume' : 'pause', { serial: serial() }); } }, icon('pause'), h('span', null, 'Pause'));
  const stop = twoTap('', 'stop', 'Stop', () => act('bambu', 'stop', { serial: serial() }));
  const light = h('button', { onclick: () => { const p = now(); act('bambu', 'light', { serial: serial(), on: !(p && p.light) }); } }, icon('light'), h('span', null, 'Light'));
  const speeds = BAMBU_SPEEDS.map(([v, name, note]) => h('button', { title: note, onclick: () => act('bambu', 'speed', { serial: serial(), value: v }) }, name));
  const speed = h('button', { onclick: () => { const p = now(); openSheet('Print speed', async () => BAMBU_SPEEDS.map(([v, name, note]) => ({ title: name, sub: note, icon: 'gauge', active: !!p && p.speed === v, stay: true, choice: 'speed', tap: () => act('bambu', 'speed', { serial: serial(), value: v }) }))); } }, icon('gauge'), h('span', null, 'Speed'));
  return { pause, stop, light, speed, speeds, update(p) {
    const up = bambuUp(p), busy = bambuBusy(p) && up;
    setIcon(pause.firstChild, p && p.state === 'pause' ? 'play' : 'pause');
    setText(pause.lastChild, p && p.state === 'pause' ? 'Resume' : 'Pause');
    pause.disabled = stop.disabled = speed.disabled = !busy;
    light.hidden = !(p && p.hasLight);
    light.disabled = !up;
    light.classList.toggle('on', !!(p && p.light));
    const set = BAMBU_SPEEDS.find(([v]) => p && p.speed === v);
    setText(speed.lastChild, busy && set ? set[1] : 'Speed');
    speeds.forEach((b, i) => { b.disabled = !busy; b.classList.toggle('on', busy && !!set && set[0] === BAMBU_SPEEDS[i][0]); });
  } };
}

const BAMBU_POPS = [['popDone', 'Tell me when a print finishes', 'check'], ['popFailed', 'Tell me when a print fails', 'check'], ['popAttention', 'Tell me when the printer needs attention', 'check'],
  ['popCool', 'Tell me when the plate has cooled', 'check'], ['coolAt', 'Cooled means a bed of', 'select', () => [['', '30\u00b0'], ['25', '25\u00b0'], ['35', '35\u00b0'], ['40', '40\u00b0']], (t) => t.popCool],
  ['popLow', 'Tell me when a spool is nearly empty', 'check'],
  ['popPhoto', 'Show the camera when a print ends', 'check', null, (t) => t.popDone || t.popFailed], ['photoLight', 'Turn the printer\'s light on for that picture', 'check', null, (t) => (t.popDone || t.popFailed) && (t.popPhoto || t.keepPrints)],
  ['keepPrints', 'Keep a list of past prints (on this PC, pictures for 7 days)', 'check']];

// Cooling after a print, for a tile that asks (popCool): the bed's temperature now, or 0 when it is cool, somebody is
// heating it, or it has been two hours (a warm room may never get there).
const bambuHot = {}; // serial: since when it has been seen cooling
const bambuCoolAt = (t) => Number(t.coolAt) || 30;
function bambuCooling(p, at) {
  const over = p && (p.state === 'finish' || p.state === 'failed') && p.bed;
  if (!over || p.bed.target > 0 || p.bed.now <= at) return 0;
  const since = bambuHot[p.serial] || (bambuHot[p.serial] = Date.now());
  return Date.now() - since > 7200000 ? 0 : p.bed.now;
}
const bambuKept = (key) => { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { return {}; } };
const bambuKeep = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage off: only until a reload */ } };

TYPES.bambu = {
  fields: [['serial', 'Printer', 'select', () => [['', 'The first printer'], ...bambuList().map((p) => [p.serial, p.name])]], ['label', 'Title', 'text'], ['camera', 'Show the camera (hides itself when the printer sends no picture)', 'check'], ...BAMBU_POPS],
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
    const percent = h('b'), value = h('span.value', null, percent, h('small', null, '%')), job = h('span.bambuJob'), layer = h('span.sub'), time = h('span.sub');
    const temps = h('div.bambuTemps'), spools = h('div.bambuSpools');
    const c = bambuControls(t), trouble = h('span.bambuTrouble', { hidden: true });
    // Every speed in one row where there is height for it; one button that opens them on a lower tile.
    const speedRow = spot.w >= 8 && spot.h >= 5 ? h('div.bambuButtons.bambuSpeeds', null, ...c.speeds) : null;
    const setup = typeof connSetupButton === 'function' ? connSetupButton('bambu', 'Add printer', 'add') : null;
    node.classList.add('bambu');
    node.classList.toggle('short', spot.h < 3);
    node.classList.toggle('narrow', spot.w < 6);
    node.classList.toggle('low', spot.h === 3);
    node.append(cam, h('div.bambuInfo', null,
      h('div.top', null, icon('printer'), title, status, press('more', 'Printer controls', () => bambuSheet(t.serial))),
      h('div.bambuMain', null, value, h('div.bambuWhat', null, job, trouble, layer, time), setup),
      h('div.bambuBar'),
      temps, spools, speedRow,
      h('div.bambuButtons', null, c.pause, c.stop, c.light, spot.w >= 8 && !speedRow && c.speed)));
    return (d) => {
      const p = bambuFind(t.serial, d), busy = bambuBusy(p), shown = !!(p && p.state);
      // The camera sits beside the details when the tile has room for both.
      camera(p);
      setText(title, t.label || (p ? p.name : 'Bambu Lab printer'));
      const failed = !p && d && d.bambu && d.bambu.error;
      setText(status, p ? bambuStatus(p) : failed ? 'Not answering' : d && d.bambu ? 'Not added' : '');
      node.classList.toggle('missing', !shown || p.status !== 'online');
      node.classList.toggle('idle', !busy);
      const wrong = bambuTrouble(p);
      node.classList.toggle('alert', !!(p && p.error) || !!wrong);
      setText(trouble, wrong);
      trouble.hidden = !wrong;
      if (setup) setup.hidden = !!p || !(d && d.bambu) || !!failed;
      const pct = p && (busy || p.state === 'finish') ? p.percent : 0;
      node.style.setProperty('--level', pct / 100);
      value.hidden = !(shown && (busy || p.state === 'finish'));
      setText(percent, Math.round(pct));
      setText(job, !p ? (failed ? 'The printer could not be read: ' + failed : d && d.bambu ? 'No printer added yet' : 'Loading') : !shown ? p.problem || 'Waiting for the printer' : p.job || (busy ? 'Printing' : 'Nothing printing'));
      setText(layer, busy && p.layers ? 'Layer ' + p.layer + ' of ' + p.layers : '');
      setText(time, busy || shown && !bambuUp(p) ? (spot.w < 5 ? bambuTime(p).replace(/, done at.*/, '') : bambuTime(p)) : t.popCool && bambuCooling(p, bambuCoolAt(t)) ? 'Cooling, ' + p.bed.now + '\u00b0' : p && p.state === 'finish' ? 'Finished' : '');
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
      c.update(p);
    };
  }
};

const bambuCameraName = (id) => ((bambuFind(id.slice(6)) || {}).name || 'Printer') + ' camera';

// Just the printer's camera, kept apart from the CCTV cameras.
TYPES.bambuCam = {
  fields: [['serial', 'Printer', 'select', () => [['', 'The first printer'], ...bambuList().map((p) => [p.serial, p.name])]], ...BAMBU_POPS],
  build(t, node, spot) {
    let showing; // undefined, so the first draw happens even with no printer (id null)
    node.classList.add('camerasTile', 'bambuCamTile');
    // A slim strip under the picture: how far the print is, and its light, pause and stop.
    const c = bambuControls(t), percent = h('b'), left = h('span.sub');
    const strip = h('div.bambuStrip', { hidden: true }, h('div.bambuStripText', null, percent, left), h('div.bambuButtons', null, c.light, c.pause, c.stop));
    const room = spot.w >= 4 && spot.h >= 3;
    node.classList.toggle('narrow', spot.w < 6);
    return (d) => {
      const p = bambuFind(t.serial, d), failed = d && d.bambu && d.bambu.error, id = p ? 'bambu:' + p.serial : failed ? 'failed' : d && d.bambu ? null : 'loading';
      if (id !== showing) {
        showing = id;
        node.replaceChildren(...(p ? [cameraWall([id], spot.w, spot.h, () => openCamera(id)), strip] : id ? [h('p.problem', null, failed ? 'The printer could not be read: ' + failed : 'Loading')]
          : [h('div.camEmpty', null, h('b', null, 'No printer yet'), h('span', null, 'Add your Bambu Lab printer once and its camera shows here.'), typeof connSetupButton === 'function' && connSetupButton('bambu', 'Add printer', 'add'))]));
      }
      const up = bambuUp(p), busy = bambuBusy(p) && up, m = busy && p.remaining ? Math.round(p.remaining) : 0;
      strip.hidden = !room || !p || !p.state;
      if (strip.hidden) return;
      setText(percent, busy ? Math.round(p.percent) + '%' : bambuStatus(p));
      setText(left, !up ? bambuTime(p) : bambuTrouble(p) || (m ? (m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min') + ' left' : busy ? bambuStatus(p) : t.popCool && bambuCooling(p, bambuCoolAt(t)) ? 'Cooling, ' + p.bed.now + '\u00b0' : ''));
      c.pause.hidden = c.stop.hidden = !busy;
      c.update(p);
    };
  }
};

/* ---------- Pop-ups and sounds: finished, failed, needs attention ---------- */

SOUND_KINDS.push(['bambu', '3D printer alerts', '3D printer']);
SOUND_PARTS.bambu = [['done', 'A print finishes'], ['failed', 'A print fails'], ['attention', 'The printer needs attention'], ['cool', 'The plate has cooled'], ['low', 'A spool is nearly empty']];
Object.assign(SOUND_DEFAULTS, { bambu_done: 'allclear', bambu_failed: 'pulse', bambu_attention: 'headsup' });
Object.assign(SOUND_SUGGEST, { bambu_done: 'allclear', bambu_failed: 'pulse', bambu_attention: 'headsup' });
ALERT_NAMES.bambu = '3D printer';

// Only printers that a tile on this panel shows, and only what changes while the panel is open: the first look at a
// printer just notes how it is. The companion sends such changes whatever page is up (Bambu.cs, Changed). Each kind is switched on by the tile: a newly added one has them on, one from before 2.59.0 stays quiet.
const bambuWas = {}, BAMBU_FROM = 'cc-bambu-from', BAMBU_LOW = 'cc-bambu-low';
barPart('bambu', { label: 'Print progress and time left', group: 'Bambu Lab printers', icon: 'printer', cells: 4,
  fields: [['serial', 'Printer', 'select', () => [['', 'The first printer'], ...bambuList().map((p) => [p.serial, p.name])]], ['busy', 'Only while it prints', 'check']],
  render(node, x) {
    const text = h('span.bpText');
    node.append(icon('printer'), text);
    return (d) => {
      const p = bambuFind(x.serial, d), busy = bambuBusy(p);
      node.hidden = !p || (x.busy && !busy);
      setText(text, busy ? Math.round(p.percent) + '%' + (bambuTime(p) ? ' \u00b7 ' + bambuTime(p).split(',')[0] : '') : bambuStatus(p));
    };
  },
  tap: (x) => { const p = bambuFind(x.serial); if (p) bambuSheet(p.serial); } });

// A print has ended: its camera in the pop-up and a line under Past prints, whichever the tile asks for. Gives back whether the pop-up showed.
function bambuEnded(p, mine, asks, a) {
  const from = bambuKept(BAMBU_FROM)[p.serial], m = from && from.job === p.job ? Math.round((Date.now() - from.at) / 60000) : 0;
  const took = m > 0 ? 'Took ' + (m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min') : '', note = [p.state === 'finish' ? 'Finished' : bambuOwnDoing(p.error) ? 'Cancelled' : 'Failed', took.toLowerCase()].filter(Boolean).join(', ');
  const id = 'bambu:' + p.serial, keeps = mine.some((t) => t.keepPrints), name = p.job || 'A print', shows = asks && mine.some((t) => t.popPhoto) && p.camera;
  const lit = p.hasLight && !p.light && p.camera && (shows || keeps) && mine.some((t) => t.photoLight);
  if (lit) act('bambu', 'light', { serial: p.serial, on: true });
  const dark = () => { if (lit) act('bambu', 'light', { serial: p.serial, on: false }); };
  const keep = (anyway) => keepPicture('print', id, name, note, anyway);
  const shown = shows && cameraAlert({ kind: 'bambu', ...a, sub: a.sub || took, id, tap: () => bambuSheet(p.serial), tapLabel: 'Printer', keep: () => setTimeout(async () => { if (keeps) await keep(true); dark(); }, lit ? 4000 : 1500) });
  if (shown === true) return true;
  if (!keeps) dark(); else if (!p.camera) keep(true); else cameraReady(id, (live) => setTimeout(async () => { await keep(true); dark(); }, live ? 2500 : 0)); // nobody sees it, but the picture is wanted
  return !!shown;
}
// Spools the printer itself can judge, once each until a fuller one is in that slot.
function bambuLowSpools(p, mine) {
  if (!mine.some((t) => t.popLow)) return;
  const told = bambuKept(BAMBU_LOW);
  let changed = false;
  for (const s of p.spools || []) {
    const key = p.serial + ':' + s.unit + '.' + s.slot, what = s.type + s.color;
    if (s.empty || s.tagged === false || s.remain < 0) continue;
    if (s.remain > 20 && told[key]) { delete told[key]; changed = true; }
    if (s.remain > 10 || told[key] === what) continue;
    told[key] = what; changed = true;
    const name = s.name || s.type, list = typeof hassLists === 'function' ? hassLists()[0] : '';
    devAlert({ kind: 'bambu', mark: '🧵', word: 'SPOOL NEARLY EMPTY', line: name + ', ' + bambuPlace(s), sub: 'About ' + s.remain + '% left, the printer says', color: '#f5a524', tap: () => bambuSheet(p.serial),
      more: list ? ['Add to list', () => hassTodoAdd(list, name + ' filament')] : null });
    alertSound('bambu', 'low:' + key + ':' + Date.now(), '', name + ' nearly empty');
    break; // one pop-up at a time; another low spool follows on the next look
  }
  if (changed) bambuKeep(BAMBU_LOW, told);
}
const bambuPick = () => bambuList().map((p) => [p.serial, p.name]);
watchFor({ group: '3D printer', needs: [], events: { 'bambu:done': { label: 'A print finishes', pick: bambuPick }, 'bambu:failed': { label: 'A print fails', pick: bambuPick }, 'bambu:start': { label: 'A print starts', pick: bambuPick } } });
function checkBambu() {
  const tiles = tilesOfType('bambu').concat(tilesOfType('bambuCam')), ruled = ruleOn('bambu:');
  if (!tiles.length && !ruled) return;
  for (const p of bambuList()) {
    if (p.status !== 'online' || !p.state) continue;
    const mine = tiles.filter((t) => bambuFind(t.serial) === p);
    if (!mine.length && !ruled) continue;
    const error = p.error && !bambuOwnDoing(p.error) ? p.error : '';
    const stuck = p.state === 'pause' && /^Paused(:| by the G)/.test(BAMBU_STAGES[p.stage] || '') ? BAMBU_STAGES[p.stage].replace(/^Paused: (.)/, (x, c) => c.toUpperCase()) : '';
    const now = { state: p.state, wrong: error || stuck }, was = bambuWas[p.serial];
    bambuWas[p.serial] = now;
    now.hot = Math.max(0, ...mine.filter((t) => t.popCool).map((t) => bambuCooling(p, bambuCoolAt(t))));
    if (!/^(finish|failed)$/.test(p.state)) delete bambuHot[p.serial];
    bambuLowSpools(p, mine);
    if (!was) continue;
    const busy = (s) => /^(running|prepare|pause)$/.test(s);
    if (busy(p.state) !== busy(was.state) && (busy(p.state) || p.state === 'finish' || (p.state === 'failed' && !bambuOwnDoing(p.error)))) happened('bambu:' + (busy(p.state) ? 'start' : p.state === 'finish' ? 'done' : 'failed'), p.serial);
    if ((p.state === 'running' || p.state === 'prepare') && !/^(running|prepare|pause)$/.test(was.state)) bambuKeep(BAMBU_FROM, { ...bambuKept(BAMBU_FROM), [p.serial]: { job: p.job, at: Date.now() } });
    const ended = (now.state === 'finish' || now.state === 'failed') && was.state !== now.state && /^(running|prepare|pause)$/.test(was.state);
    const pop = (part, key, mark, word, sub, color) => {
      const asks = mine.some((t) => t[key]), line = p.name + (p.job ? ': ' + p.job : '');
      const pictured = ended && (key === 'popDone' || key === 'popFailed') && bambuEnded(p, mine, asks, { mark, word, line, sub, color });
      if (!asks) return;
      if (!pictured) devAlert({ kind: 'bambu', mark, word, line, sub, color, tap: () => bambuSheet(p.serial) });
      alertSound('bambu', part + ':' + p.serial + ':' + Date.now(), '', p.name + ' ' + word.toLowerCase());
    };
    if (now.state === 'finish' && was.state !== 'finish') pop('done', 'popDone', '✅', 'PRINT FINISHED', '', '#30a46c');
    else if (was.hot && !now.hot && was.state === now.state && p.bed && !(p.bed.target > 0) && p.bed.now <= Math.max(...mine.filter((t) => t.popCool).map(bambuCoolAt))) pop('cool', 'popCool', '❄️', 'PLATE HAS COOLED', 'The bed is at ' + p.bed.now + '\u00b0', '#00a2c7');
    else if (now.state === 'failed' && was.state !== 'failed') { if (bambuOwnDoing(p.error)) { if (ended) bambuEnded(p, mine, false, {}); } else pop('failed', 'popFailed', '❌', 'PRINT FAILED', error ? bambuTrouble(p) : '', '#e5484d'); }
    else if (now.wrong && now.wrong !== was.wrong && p.state !== 'failed') pop('attention', 'popAttention', '⚠️', 'NEEDS ATTENTION', error ? bambuTrouble(p) : stuck, '#f5a524');
  }
}
setInterval(() => { try { if (S.config && S.online) checkBambu(); } catch (e) { console.error(e); } }, 1000);
Object.assign(TILE_SHARE, { bambu: ['camera', 'popDone', 'popFailed', 'popAttention', 'popCool', 'coolAt', 'popLow', 'popPhoto', 'photoLight', 'keepPrints'], bambuCam: ['popDone', 'popFailed', 'popAttention', 'popCool', 'coolAt', 'popLow', 'popPhoto', 'photoLight', 'keepPrints'] });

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
  ['Bambu Lab printers', '3D printer', 'printer', { type: 'bambu', w: 10, h: 4, camera: true, popDone: true, popFailed: true, popAttention: true }],
  ['Bambu Lab printers', 'Printer camera', 'video', { type: 'bambuCam', w: 6, h: 4, popDone: true, popFailed: true, popAttention: true }],
  ['Bambu Lab printers', 'Printer menu', 'printer', { type: 'menu', what: 'bambu', w: 2, h: 2 }],
  ['Bambu Lab printers', 'Printer light', 'light', { type: 'toggle', what: 'bambuLight', w: 2, h: 2 }]);

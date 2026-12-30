// Updates: a newer version on GitHub, and a widget in iCUE that is older than the app it talks to.

const upd = () => (S.data && S.data.update) || {};
// True when this screen runs a widget package that is not the one the app came with (so iCUE needs the new one).
const widgetStale = () => inWidget && !!window.CC_WIDGET && !!upd().widget && window.CC_WIDGET !== upd().widget;
let updateLater = '';

function updateSheet() {
  // Drawn again after a check, and every moment while an update installs, so what it offers is always current.
  const again = (wait) => setTimeout(() => { const s = $('sheet'), top = s && s.querySelector('.sheetTop b'); if (s && !s.hidden && top && top.textContent === 'Updates') updateSheet(); }, wait);
  return openSheet('Updates', async () => {
    const u = upd(), rows = [];
    if (u.state === 'installing' || u.state === 'restarting') again(1500);
    if (widgetStale()) {
      rows.push({ heading: 'Import the new widget', note: 'The app was updated, and the panel needs its new widget too' },
        { title: '1. Show the file on your PC', sub: 'Opens the app folder with Control Center.icuewidget selected', icon: 'folder', stay: true, tap: () => { act('update', 'showWidget'); toast('The folder is open on your PC.'); } },
        { title: '2. In iCUE, open this Xeneon Edge', sub: 'Remove the TileDock widget (your layout is kept on the PC)', icon: 'screen', stay: true },
        { title: '3. Add the new widget', sub: 'Drag Control Center.icuewidget into iCUE\'s widgets, place it, then choose Allow on the PC if it asks', icon: 'add', stay: true });
    }
    rows.push({ heading: 'This app', note: 'Version ' + (u.current || '?') + (u.checked ? ' · checked ' + new Date(u.checked).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '') });
    if (u.state === 'installing') rows.push({ title: 'Installing ' + u.latest + '...', sub: 'Downloading: ' + (u.progress || 0) + '%. The app restarts by itself', icon: 'download', stay: true });
    else if (u.state === 'restarting') rows.push({ title: 'Restarting with ' + u.latest, sub: 'The panel reconnects in a few seconds', icon: 'restart', stay: true });
    else if (u.available) {
      rows.push({ title: 'Install version ' + u.latest, sub: 'Downloads it from GitHub, checks it, and restarts the app. Your layout and sign-ins stay as they are', icon: 'download', active: true, confirm: true, stay: true,
        tap: async () => { await act('update', 'install'); if (S.data && S.data.update) Object.assign(S.data.update, { state: 'installing', progress: 0 }); toast('Downloading ' + u.latest + '. The app restarts by itself when it is done.'); again(500); } });
      if (u.notes) rows.push({ heading: 'What\'s new in ' + u.latest, note: u.notes.replace(/\*\*|__|`/g, '').slice(0, 600) });
    } else rows.push({ title: 'Up to date', sub: u.problem || 'You have the latest version', icon: 'check', stay: true });
    if (typeof newSheet === 'function' && inWidget) rows.push({ title: 'New for your tiles', sub: 'What the tiles you have can do that is not switched on yet', icon: 'star', tap: () => newSheet() });
    if (u.state === 'failed') rows.push({ title: 'The update did not install', sub: u.problem || '', icon: 'warning', stay: true });
    rows.push({ title: 'Check now', sub: 'Updates are looked for every few hours', icon: 'restart', stay: true, tap: async () => { const fresh = await act('update', 'check'); if (fresh && S.data) S.data.update = fresh; toast(upd().available ? 'Version ' + upd().latest + ' is available.' : upd().problem || 'You have the latest version.'); again(0); } },
      { title: 'Release notes on GitHub', sub: 'Opens in your browser on the PC', icon: 'open', tap: () => act('update', 'page') });
    // Help: what the food and parcel readers use (scrapers.json, fixed without a release), and a redacted report for support.
    const sc = (S.data && S.data.scrapers) || {};
    rows.push({ heading: 'Help', note: sc.version ? 'Food and parcel site readers: version ' + sc.version + (sc.source === 'downloaded' ? ' (fixed since this release)' : '') : '' },
      { title: 'Copy diagnostic report', sub: 'Versions, screens, helpers and recent log lines, with names, addresses, accounts and keys removed. Paste it into a support request', icon: 'copy', stay: true,
        tap: async () => { const r = await act('diagnostics', 'copy'); if (r) toast('Copied ' + r.lines + ' lines to the clipboard on the PC, with private details removed.'); } });
    return rows;
  });
}

// A small bar at the top of the screen while there is something to do; "Later" hides it until the next version.
function checkUpdate() {
  const u = upd(), stale = widgetStale();
  const what = stale ? 'widget:' + window.CC_WIDGET : u.available ? 'app:' + u.latest : '';
  let bar = $('updateBar');
  if (!what || what === updateLater || (S.editing && inWidget)) { if (bar) bar.remove(); return; }
  const words = stale ? 'New panel widget: import Control Center.icuewidget in iCUE' : u.state === 'installing' ? 'Installing ' + u.latest + '... ' + (u.progress || 0) + '%' : 'Update ' + u.latest + ' is available';
  if (bar && bar.dataset.words === words) return;
  if (!bar) { bar = h('div.noSwipe', { id: 'updateBar' }); document.body.append(bar); }
  bar.dataset.words = words;
  bar.replaceChildren(icon(stale ? 'screen' : 'download'), h('span', null, words),
    h('button', { onclick: () => updateSheet() }, stale ? 'How' : 'Install'),
    h('button.quiet', { 'aria-label': 'Later', onclick: () => { updateLater = what; bar.remove(); } }, 'Later'));
}

// Readings without iCUE (companion\Hardware.cs): NVIDIA works by itself; CPU temperature, fans and FPS are a one-tap extra.
function sensorsSheet() {
  return openSheet('Sensors', async () => {
    const hw = (S.data && S.data.hardware) || {}, x = hw.extras || {}, rows = [];
    rows.push({ heading: 'Without iCUE', note: 'Inside iCUE the panel gets temperatures, fans and FPS from iCUE. These work without it' },
      { title: hw.nvidia ? 'NVIDIA graphics card' : 'No NVIDIA graphics card found', sub: hw.nvidia ? 'Temperature, load, fan, power and memory. Nothing to set up' : 'Other graphics cards are read by the extra sensors below', icon: 'chip', stay: true });
    // Opt-in only: nothing here runs until the person taps Set up. PawnIO is a kernel driver from another developer, and
    // strict anti-cheats judge drivers, so the note says so before the tap.
    rows.push({ heading: 'Extra sensors (optional)', note: 'CPU temperature, motherboard fans and temperatures, drive temperatures and FPS. Windows only lets programs read these with admin rights' },
      { title: 'About PawnIO', sub: 'For the CPU readings this installs PawnIO, a free, signed driver made by another developer (not this app). Strict anti-cheats (for example Vanguard or FACEIT) may object to extra drivers, so leave this off if you play games that use them', icon: 'warning', stay: true });
    if (x.state === 'downloading') rows.push({ title: 'Downloading...', sub: 'LibreHardwareMonitor, PresentMon and the PawnIO driver from GitHub, checked before use', icon: 'download', stay: true });
    else if (x.state === 'installing') rows.push({ title: 'Waiting for you on the PC', sub: 'Choose Yes when Windows asks, then Install in the PawnIO window if it opens', icon: 'warning', stay: true });
    else if (x.installed) {
      // Set up before 2.57 (the task runs the main program, or a helper in data\sensors that any program could swap), or a
      // newer helper ships. One tap moves it into the protected folder under Program Files.
      if (x.oldTask) rows.push({ title: 'Move sensors to a protected folder', sub: 'So no other program can change what runs with admin rights. Windows asks for permission once', icon: 'restart', active: true, confirm: true,
        tap: () => { act('hardware', 'setup'); toast('Choose Yes when Windows asks on the PC.'); } });
      rows.push({ title: x.running ? 'Extra sensors are on' : 'Extra sensors are set up', sub: x.running ? 'They start by themselves when you sign in to Windows' : 'Starting... they also start by themselves at sign-in', icon: 'check', stay: true },
        { title: 'Remove extra sensors', sub: 'Windows asks for permission once. PawnIO can be removed in Windows Settings, Apps', icon: 'trash', confirm: true, tap: () => { act('hardware', 'remove'); toast('Choose Yes on the PC to remove it.'); } });
    } else {
      rows.push({ title: 'Set up extra sensors', sub: 'Off until you tap here. Downloads about 11 MB, then Windows asks once for permission and installs the PawnIO driver. Uses very little of your PC', icon: 'download', active: true, confirm: true,
        tap: () => { act('hardware', 'setup'); toast('Downloading. Then choose Yes when Windows asks on the PC.'); } });
    }
    if (x.state === 'failed') rows.push({ title: 'That did not work', sub: x.problem || '', icon: 'warning', stay: true });
    return rows;
  });
}

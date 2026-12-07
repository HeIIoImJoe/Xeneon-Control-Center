// Updates: a newer version on GitHub, and a widget in iCUE that is older than the app it talks to.

const upd = () => (S.data && S.data.update) || {};
// True when this screen runs a widget package that is not the one the app came with (so iCUE needs the new one).
const widgetStale = () => inWidget && !!window.CC_WIDGET && !!upd().widget && window.CC_WIDGET !== upd().widget;
let updateLater = '';

function updateSheet() {
  return openSheet('Updates', async () => {
    const u = upd(), rows = [];
    if (widgetStale()) {
      rows.push({ heading: 'Import the new widget', note: 'The app was updated, and the panel needs its new widget too' },
        { title: '1. Show the file on your PC', sub: 'Opens the app folder with Control Center.icuewidget selected', icon: 'folder', stay: true, tap: () => { act('update', 'showWidget'); toast('The folder is open on your PC.'); } },
        { title: '2. In iCUE, open this Xeneon Edge', sub: 'Remove the Control Center widget (your layout is kept on the PC)', icon: 'screen', stay: true },
        { title: '3. Add the new widget', sub: 'Drag Control Center.icuewidget into iCUE\'s widgets, place it, then choose Allow on the PC if it asks', icon: 'add', stay: true });
    }
    rows.push({ heading: 'This app', note: 'Version ' + (u.current || '?') + (u.checked ? ' · checked ' + new Date(u.checked).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '') });
    if (u.state === 'installing') rows.push({ title: 'Installing ' + u.latest + '...', sub: 'Downloading: ' + (u.progress || 0) + '%. The app restarts by itself', icon: 'download', stay: true });
    else if (u.state === 'restarting') rows.push({ title: 'Restarting with ' + u.latest, sub: 'The panel reconnects in a few seconds', icon: 'restart', stay: true });
    else if (u.available) {
      rows.push({ title: 'Install version ' + u.latest, sub: 'Downloads it from GitHub, checks it, and restarts the app. Your layout and sign-ins stay as they are', icon: 'download', active: true, confirm: true,
        tap: () => { act('update', 'install'); toast('Downloading ' + u.latest + '. The app restarts by itself when it is done.'); } });
      if (u.notes) rows.push({ heading: 'What\'s new in ' + u.latest, note: u.notes.replace(/\*\*|__|`/g, '').slice(0, 600) });
    } else rows.push({ title: 'Up to date', sub: u.problem || 'You have the latest version', icon: 'check', stay: true });
    if (u.state === 'failed') rows.push({ title: 'The update did not install', sub: u.problem || '', icon: 'warning', stay: true });
    rows.push({ title: 'Check now', sub: 'Updates are looked for every few hours', icon: 'restart', stay: true, tap: async () => { await act('update', 'check'); toast(upd().available ? 'Version ' + upd().latest + ' is available.' : upd().problem || 'You have the latest version.'); } },
      { title: 'Release notes on GitHub', sub: 'Opens in your browser on the PC', icon: 'open', tap: () => act('update', 'page') });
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

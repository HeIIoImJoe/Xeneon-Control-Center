// Finalmouse: the Centerpiece keyboard (skins on its screen, a skin library on the PC, key actuation) and Finalmouse mice (DPI, lift-off, Bhop mode, and on a ULX polling rate and motion sync).
// (Unreal .pak skins, MP4/MOV/AVI videos and PNG/JPEG pictures), and change key actuation and rapid trigger.
// The keyboard is only spoken to when the tile first shows (to see what it holds), on Refresh, and for a change you tap.

const CP_BASE = () => API.replace(/\/api$/, '') + '/media/keyboard';
const cpPics = new Map(); // address -> blob URL, fetched once with the key
const cpMiss = new Map(); // address -> when it last failed (the picture may not be saved yet, or the companion was still starting): tried again after a few seconds
function cpPic(query, node) {
  const set = (url) => { node.style.backgroundImage = url ? 'url("' + url + '")' : ''; node.classList.toggle('pic', !!url); };
  node.dataset.want = query; // also when cleared or cached: a picture still on its way for the old skin is then not put in
  if (!query) return set('');
  if (cpPics.has(query)) return set(cpPics.get(query));
  const tryNow = () => {
    if (cpPics.has(query)) { if (node.dataset.want === query) set(cpPics.get(query)); return; }
    if (Date.now() - (cpMiss.get(query) || 0) < 4000) return;
    cpMiss.set(query, Date.now());
    fetch(CP_BASE() + '?' + query, { headers: { 'X-Key': window.CC_KEY || '' } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => { if (!b || !b.size) return; const url = URL.createObjectURL(b); cpPics.set(query, url); cpMiss.delete(query); if (node.dataset.want === query) set(url); })
      .catch(() => {});
  };
  tryNow();
  // Keep trying for a while if it failed, while this picture is still on screen
  let tries = 0;
  const again = setInterval(() => { if (cpPics.has(query) || !node.isConnected && tries > 0 || ++tries > 12) { clearInterval(again); if (cpPics.has(query) && node.dataset.want === query) set(cpPics.get(query)); return; } tryNow(); }, 5000);
}
const cpNow = (d) => (d || S.data).centerpiece;
const cpKind = (ext) => (ext === 'pak' ? 'Skin' : ['mp4', 'mov', 'avi'].includes(ext) ? 'Video' : 'Picture');
const cpKindIcon = (ext) => (ext === 'pak' ? 'palette' : ['mp4', 'mov', 'avi'].includes(ext) ? 'video' : 'picture');
const cpSize = (n) => (n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
// Switching skins. A tap is ignored while the companion has not yet answered the last one (the buttons only grey out
// once the companion says it is busy), so a quick second tap never asks for another switch. The slot marked as on show
// is always the one the keyboard last confirmed; the one being switched to says so until the keyboard confirms it.
let cpTapAt = 0;
function cpSelect(c, slot) {
  if (!c || c.doing || slot === c.active || Date.now() - cpTapAt < 2500) return;
  cpTapAt = Date.now();
  act('centerpiece', 'select', { slot });
}
const cpBusyText = (c) => {
  const to = c.switching && (c.slots || []).find((s) => s.slot === c.switching);
  if (to) return 'Switching to ' + (to.name || 'slot ' + to.slot) + '...';
  return c.doing + (c.size ? ' ' + Math.round((c.sent / c.size) * 100) + '%' : '...');
};
// The brightness of the keyboard's own screen: read when a slider for it first shows and then every ten minutes, changed only by a slider,
// a custom button or a game set-up. The same answer says how much power its USB socket gives.
let cpBrightAt = 0;
function cpBrightRead(c) {
  if (c.doing || Date.now() - cpBrightAt < 10 * 60 * 1000) return;
  cpBrightAt = Date.now();
  api('do', { service: 'centerpiece', action: 'brightness', args: {} }).catch(() => { cpBrightAt -= 9 * 60 * 1000; }); // no answer: again in a minute
}
const cpBrightSource = {
  label: 'Keyboard screen', icon: 'brightness', slow: 400,
  get: (d) => { const c = cpNow(d); if (!c || !c.plugged) return null; cpBrightRead(c); return c.bright == null ? null : { value: c.bright }; },
  set: (value) => act('centerpiece', 'brightness', { value })
};
const cpPower = (c) => (c.usb == null || c.usb > 2 ? '' : c.usb === 2 ? 'This USB socket holds the brightness down. A stronger one gives the full range.' : 'This USB socket gives too little power for the keyboard\'s screen. Try another one.');
// A new name for a keyboard or mouse profile. go(name) answers undefined when it did not work.
function cpNameAsk(now, max, go) {
  const pop = popup('Name this profile');
  const typed = h('input', { type: 'text', value: now, maxLength: max, 'aria-label': 'Profile name', autocomplete: 'off', spellcheck: false, onkeydown: (e) => { if (e.key === 'Enter') ok.click(); } });
  const ok = h('button.pill', { onclick: async () => {
    const name = typed.value.trim();
    if (!name) return toast('Give the profile a name.');
    ok.disabled = true;
    const r = await go(name);
    ok.disabled = false;
    if (r !== undefined && pop.node.isConnected) pop.close();
  } }, 'Save');
  pop.body.append(h('div.cpPath', null, typed, ok));
  typed.focus();
}
let cpAsked = false; // the keyboard is read once when a tile first shows (and once more if the companion restarts and forgets it); after that only on Refresh or a change

// A skin's face: its picture when there is one, else its kind.
function cpFace(cls, item, thumb) {
  const node = h('span.cpFace' + (cls || ''), null, icon(cpKindIcon(item && item.ext)));
  cpPic(thumb, node);
  return node;
}

/* ---------- The skins: on the keyboard, in the library, and from the panel's backgrounds ---------- */

function cpSkins() {
  const at = sheetLayer(true);
  const body = h('div.cpSheet');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Keyboard skins'),
    h('button.pill.quiet', { onclick: () => { act('centerpiece', 'refresh'); setTimeout(loadFolders, 1200); } }, 'Refresh'), // also looks through the skin folders again
    typeof wpSetFrom === 'function' ? h('button.pill.quiet', { onclick: () => wpSetFrom({ to: 'cp' }) }, 'Wallpaper Engine') : null, // wallpapers.js
    h('button.pill.quiet', { onclick: setupsSheet }, 'Game set-ups'),
    typeof kfFromStudio === 'function' ? h('button.pill.quiet', { onclick: kfFromStudio }, 'Interactive (beta)') : null, // keyfx.js
    h('button.pill', { onclick: () => { act('centerpiece', 'add'); toast('Choose skins in the window on your PC.'); } }, 'Add from PC')), body);
  let backgrounds = null, shown = '';
  const glow = fader({ ...cpBrightSource, across: true });
  glow.node.classList.add('cpGlow');
  // Down when the PC is not used, back up with the first key press or mouse move. The companion does it, so it works with this page closed.
  const dimRow = (c) => {
    if (!c.plugged || !c.dim) return '';
    const { minutes, to } = c.dim;
    const chip = (label, on, args) => h('button.chip' + (on ? '.on' : ''), { 'aria-pressed': String(on), onclick: () => { if (!on) act('centerpiece', 'dimIdle', args); } }, label);
    return h('div.cpChips.cpDim', null, h('span.sub', null, 'Dim when the PC is not used'),
      CP_SLEEP.map(([m, l]) => chip(m ? l : 'Off', minutes === m, { minutes: m, to })),
      minutes ? [h('span.sub', null, 'down to'), ...[5, 10, 20, 30].map((v) => chip(v + '%', to === v, { minutes, to: v }))] : null);
  };
  backgroundList().then((b) => { backgrounds = b; draw(true); }).catch(() => { backgrounds = []; });
  // Skin folders on the PC (sub-folders included): listed once when the sheet opens, again after a change
  let fold = null, folderCount = -1;
  const opened = new Set();
  const typed = h('input', { type: 'text', placeholder: 'C:\Skins', 'aria-label': 'Skin folder on this PC', autocomplete: 'off', spellcheck: false });
  const loadFolders = () => api('do', { service: 'centerpiece', action: 'folders', args: {} })
    .then((r) => { fold = (r && r.result) || { folders: [], items: [] }; draw(true); if (fold.scanning) setTimeout(loadFolders, 1500); })
    .catch(() => { fold = { folders: [], items: [] }; draw(true); });
  const addTyped = async () => {
    const path = typed.value.trim();
    if (!path) return;
    const r = await act('centerpiece', 'addFolder', { path });
    if (r) { typed.value = ''; fold = r; toast('Folder added. Looking through it...'); setTimeout(loadFolders, 1200); draw(true); }
  };
  const folderSection = () => {
    const head = h('div.rowHead', null, h('b', null, 'Skin folders'), h('span.sub', null, 'Folders on this PC, sub-folders included. The skins stay where they are.'));
    if (!fold) return [head, h('p.cpNote', null, 'Looking at your skin folders...')];
    const groups = new Map();
    for (const it of fold.items || []) { if (!groups.has(it.folder)) groups.set(it.folder, []); groups.get(it.folder).push(it); }
    return [head,
      h('div.cpFolders', null,
        ...(fold.folders || []).map((f) => h('span.cpFolder', null, icon('folder'), h('span', null, f),
          h('button', { 'aria-label': 'Stop using this folder', onclick: async () => { const r = await act('centerpiece', 'removeFolder', { path: f }); if (r) { fold = r; draw(true); } } }, icon('close')))),
        h('button.pill', { onclick: () => { act('centerpiece', 'pickFolder'); toast('Choose a folder in the window on your PC.'); } }, 'Choose a folder on PC')),
      h('div.cpPath', null, typed, h('button.pill', { onclick: addTyped }, 'Add folder')),
      ...[...groups].map(([name, list]) => {
        const open = opened.has(name);
        return h('div.cpGroup', null,
          h('button.cpGroupHead' + (open ? '.on' : ''), { onclick: () => { if (open) opened.delete(name); else opened.add(name); draw(true); } },
            icon('folder'), h('b', null, name), h('span.sub', null, list.length + (list.length === 1 ? ' skin' : ' skins')), h('span.cpGroupMore', null, open ? 'Hide' : 'Show')),
          open ? h('div.cpGrid', null, list.map((it) => h('div.cpCard', { role: 'button', onclick: () => cpInstall(it) },
            cpFace('', it, it.ext === 'pak' ? '' : 'folder=' + it.id), h('span.cpName', null, it.name), h('span.sub', null, cpKind(it.ext) + ' · ' + cpSize(it.size)),
            it.ext === 'pak' && typeof kfPak === 'function' ? h('button.cpBin', { 'aria-label': 'See what is inside', onclick: (e) => { e.stopPropagation(); kfPak(it); } }, icon('layers')) : null))) : null);
      }),
      (fold.folders || []).length && !(fold.items || []).length ? h('p.cpNote', null, fold.scanning ? 'Looking through your folders...' : 'No skins found in these folders yet.') : null].filter(Boolean); // spread into replaceChildren, where a null would show as the word "null"
  };
  loadFolders();
  // The skins and games that come with the app: read when the sheet opens and again when your skins change (for "In your skins").
  let included = null, includedFor = null;
  const includedShown = new Set(); // the ones whose cards were drawn: only those count as seen
  let includedTimer = 0;
  const loadIncluded = () => api('do', { service: 'centerpiece', action: 'included', args: {} })
    .then((r) => {
      included = (r && r.result) || []; cpIncludedList = included; draw(true);
      // A download in progress is looked at again every second, until it is done or has failed.
      clearTimeout(includedTimer);
      if (included.some((x) => x.downloading) && body.isConnected) includedTimer = setTimeout(loadIncluded, 1000);
    }).catch(() => { included = []; draw(true); });
  cpIncludedReload = loadIncluded;
  const draw = (force) => {
    if (!body.isConnected) {
      clearInterval(timer);
      // Leaving the sheet: what was marked new or updated has been seen.
      const ids = (included || []).filter((x) => x.fresh && includedShown.has(x.id)).map((x) => x.id);
      if (ids.length) act('centerpiece', 'includedSeen', { ids });
      included = null; // a late answer after closing changes nothing
      return;
    }
    const lib = JSON.stringify(cpNow() && cpNow().library);
    if (lib !== includedFor) { includedFor = lib; loadIncluded(); }
    const c = cpNow();
    const key = JSON.stringify([included, cpIncludedFilter, c && c.slots, c && c.active, c && c.switching, c && c.library, c && c.native && (c.native.designs || []).join(), c && c.doing, c && c.error, c && c.note, c && c.usb, c && c.dim, backgrounds && backgrounds.length, fold && (fold.items || []).length, fold && (fold.folders || []).join(), [...opened].join()]);
    glow.update(S.data);
    if (c && c.folders !== folderCount) { if (folderCount !== -1) loadFolders(); folderCount = c.folders; }
    if (!force && key === shown) return;
    shown = key;
    // Without the keyboard, the included skins can still be looked at and added to your skins.
    if (!c || !c.plugged) { wpFill(body, h('p.cpNote', null, 'The Centerpiece keyboard is not plugged in.'), ...cpIncludedSection(included, () => draw(true), includedShown), ...(typeof cpCommunityPart === 'function' ? cpCommunityPart(() => draw(true)) : [])); return; }
    const slots = c.slots || [];
    body.replaceChildren(
      cpStatus(c),
      glow.node, cpPower(c) ? h('p.sub.cpPower', null, icon('warning'), cpPower(c)) : '', dimRow(c),
      h('div.rowHead', null, h('b', null, 'On the keyboard'), h('span.sub', null, 'Tap one to show it. The keyboard holds five.')),
      h('div.cpGrid', null, slots.length ? slots.map((s) => (typeof wpCpSlot === 'function' ? wpCpSlot(cpSlotCard(c, s), s, c) : cpSlotCard(c, s))) : [h('p.cpNote', null, c.doing ? 'Reading the keyboard...' : 'Tap Refresh to see what the keyboard holds.')]),
      h('div.rowHead', null, h('b', null, 'Your skins'), h('span.sub', null, 'Kept on this PC. Tap one to put it on the keyboard.')),
      h('div.cpGrid', null, (c.library || []).map((item) => cpLibraryCard(c, item)),
        h('button.cpCard.cpAdd', { onclick: () => { act('centerpiece', 'add'); toast('Choose skins in the window on your PC.'); } },
          h('span.cpFace', null, icon('add')), h('span.cpName', null, 'Add from PC'), h('span.sub.cpWrap', null, '.pak, MP4, MOV, AVI, PNG or JPEG'))),
      ...cpIncludedSection(included, () => draw(true), includedShown),
      ...(typeof cpCommunityPart === 'function' ? cpCommunityPart(() => draw(true)) : []), // community skins (community.js)
      ...folderSection(),
      ...(backgrounds && backgrounds.length ? [
        h('div.rowHead', null, h('b', null, 'From your backgrounds'), h('span.sub', null, 'Copy one of the panel\'s backgrounds into your skins')),
        h('div.cpGrid', null, backgrounds.map((b) => {
          const face = h('span.cpFace', null, icon(b.slot[0] === 'v' ? 'video' : 'picture'));
          if (b.slot[0] === 'p') cpBackgroundPic(b).then((url) => { if (url) { face.style.backgroundImage = 'url("' + url + '")'; face.classList.add('pic'); } });
          return h('button.cpCard', { onclick: async () => { const id = await act('centerpiece', 'fromBackground', { slot: b.slot }); if (id) toast('Added to your skins.'); } },
            face, h('span.cpName', null, b.name || (b.slot[0] === 'v' ? 'Background video' : 'Background picture')), h('span.sub', null, 'Add to your skins'));
        }))] : []));
  };
  const timer = setInterval(() => draw(false), 500);
  draw(true);
  if (!cpNow() || !cpNow().slots) act('centerpiece', 'refresh');
}

// A panel background's picture for the skins sheet, fetched once per version and kept. The sheet is drawn again on every
// change (each second while a skin downloads), and each draw used to fetch every picture again into a new blob URL.
const cpBgPics = new Map(); // slot@at -> promise of a blob URL ('' if it failed)
function cpBackgroundPic(b) {
  const key = b.slot + '@' + b.at;
  if (!cpBgPics.has(key)) {
    for (const [k, p] of cpBgPics) if (k.startsWith(b.slot + '@')) { cpBgPics.delete(k); p.then((u) => u && URL.revokeObjectURL(u)); } // an older version of it
    const p = fetch(API.replace(/\/api$/, '') + '/media/background?slot=' + b.slot + '&v=' + b.at, { headers: { 'X-Key': window.CC_KEY || '' } })
      .then((r) => (r.ok ? r.blob() : null)).then((x) => (x && x.size ? URL.createObjectURL(x) : '')).catch(() => '');
    cpBgPics.set(key, p);
    p.then((u) => { if (!u && cpBgPics.get(key) === p) cpBgPics.delete(key); }); // a failed one is tried again next time
  }
  return cpBgPics.get(key);
}

// ---------- Included with the app (CenterpieceIncluded.cs): skins and games shipped in the app's skins folder ----------

let cpIncludedFilter = 'all';
let cpIncludedList = []; // the latest list, for the sheet of one skin
let cpIncludedReload = () => {};
// The Download button of one entry (its size on it), its progress, or why it failed, in plain words.
function cpIncDownload(x, after) {
  if (x.downloading) return h('span.sub.cpIncState', null, 'Downloading... ' + x.progress + '%');
  const btn = h('button.pill', { onclick: async (e) => {
    e.stopPropagation(); btn.disabled = true;
    await act('centerpiece', 'includedDownload', { id: x.id });
    cpIncludedReload(); if (after) after();
  } }, (x.oldDownload ? 'Download update' : 'Download') + ' · ' + cpSize(x.size));
  return h('span.cpIncDl', null, btn, x.error ? h('span.sub.cpIncError', null, x.error) : null);
}
const cpIncludedKind = (x) => (x.kind === 'game' ? 'Game' : 'Interactive skin');
// A game's first controls, short enough for its card ("Space: jump · ←/→: move").
const cpControlsLine = (x) => (x.controls || []).slice(0, 2).map(([k, v]) => k + ': ' + v).join(' · ');

function cpIncludedSection(list, redraw, shownIds) {
  if (list && !list.length) return [];
  const head = h('div.rowHead', null, h('b', null, 'Included with the app'), h('span.sub', null, 'Made for this keyboard. Each one downloads when you tap Download, so it needs an internet connection; new ones arrive with app updates.'));
  if (!list) return [head, h('p.cpNote', null, 'Reading the included skins...')];
  const filters = h('div.kfRow', null, ...[['all', 'All'], ['skin', 'Skins'], ['game', 'Games']].map(([id, name]) =>
    h('button.pill' + (cpIncludedFilter === id ? '' : '.quiet'), { onclick: () => { cpIncludedFilter = id; redraw(); } }, name)));
  const shown = list.filter((x) => cpIncludedFilter === 'all' || x.kind === cpIncludedFilter);
  if (shownIds) shown.forEach((x) => shownIds.add(x.id));
  return [head, filters, h('div.cpGrid', null, shown.length ? shown.map((x) => h('div.cpCard', { role: 'button', onclick: () => cpIncluded(x) },
    cpFace('', { ext: 'pak' }, x.picture ? 'included=' + x.id : ''), h('span.cpName', null, x.name),
    h('span.sub', null, cpIncludedKind(x) + ' · ' + cpSize(x.size) + (x.downloaded ? ' · Downloaded' : '') + (x.inLibrary ? ' · In your skins' : '')),
    x.kind === 'game' && (x.controls || []).length ? h('span.sub.cpControlsLine', null, cpControlsLine(x)) : null,
    x.downloaded ? null : cpIncDownload(x),
    x.fresh ? h('span.cpBadge', null, x.fresh === 'new' ? 'New' : 'Updated') : null))
    : [h('p.cpNote', null, cpIncludedFilter === 'game' ? 'No games yet: they come with app updates.' : 'None of these yet.')])];
}

// One included skin or game: its moving preview (or picture), what it does, its controls, and where it goes.
function cpIncluded(x) {
  const at = sheetLayer(true);
  const body = h('div.cpSheet.cpIncSheet');
  // The buttons follow the latest list: Download (then its progress) until the file is here, then the usual two, and Remove download.
  const actions = h('span', { style: { display: 'contents' } });
  const renderActions = () => {
    const now = cpIncludedList.find((y) => y.id === x.id) || x;
    if (!now.downloaded) { actions.replaceChildren(cpIncDownload(now, renderActions)); return; }
    const add = h('button.pill.quiet', { disabled: now.inLibrary, onclick: async () => {
      add.disabled = true;
      const id = await act('centerpiece', 'includedAdd', { id: x.id });
      if (id) { now.inLibrary = true; setText(add, 'In your skins'); toast('Added to your skins.'); } else add.disabled = false;
    } }, now.inLibrary ? 'In your skins' : 'Add to my skins');
    const remove = h('button.pill.quiet', { onclick: async () => {
      remove.disabled = true;
      await act('centerpiece', 'includedRemove', { id: x.id });
      cpIncludedReload();
    } }, 'Remove download');
    actions.replaceChildren(add,
      h('button.pill', { onclick: () => (cpNow() && cpNow().plugged ? cpInstall({ id: 'inc-' + x.id, name: x.name }) : toast('Plug in the Centerpiece keyboard first.')) }, 'Install to slot...'), remove);
  };
  renderActions();
  const refresh = setInterval(() => {
    if (!actions.isConnected) { clearInterval(refresh); return; }
    const now = cpIncludedList.find((y) => y.id === x.id);
    if (now) { const key = JSON.stringify([now.downloaded, now.downloading, now.progress, now.error, now.inLibrary]); if (key !== refresh.key) { refresh.key = key; renderActions(); } }
  }, 700);
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, x.name), actions), body);
  const view = h('div.cpIncView');
  cpPic(x.picture ? 'included=' + x.id : '', view);
  if (x.video) {
    fetch(CP_BASE() + '?included=' + encodeURIComponent(x.id) + '&what=video', { headers: { 'X-Key': window.CC_KEY || '' } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!b || !view.isConnected) return;
        const url = URL.createObjectURL(b);
        const v = h('video', { src: url, autoplay: true, muted: true, loop: true, playsInline: true, 'aria-label': x.name + ' preview' });
        v.muted = true;
        view.replaceChildren(v);
        const gone = setInterval(() => { if (!view.isConnected) { clearInterval(gone); URL.revokeObjectURL(url); } }, 2000);
      }).catch(() => {});
  }
  wpFill(body, view,
    x.description ? h('p', null, x.description) : null,
    x.interact ? [h('div.rowHead', null, h('b', null, x.kind === 'game' ? 'How to play' : 'How it reacts')), h('p.sub', null, x.interact)] : null,
    (x.controls || []).length ? h('div.cpControls', null, x.controls.map(([k, v]) => h('div', null, h('kbd', null, k), h('span', null, v)))) : null,
    h('p.sub', null, [cpIncludedKind(x) + ' · version ' + x.version + ' · ' + cpSize(x.size), x.credits, x.license ? 'Licence: ' + x.license : ''].filter(Boolean).join(' · ')),
    h('p.sub', null, 'It goes into a slot you choose; the skin on show is never replaced. "Add to my skins" keeps a copy with your own skins. "Remove download" deletes the downloaded file; skins already in a slot or in your skins stay.'));
}

// Export a library skin to share it: the skin, its design (for the interactive skins editor) and a README
// (CenterpieceExport.cs). On the PC a folder picker opens; on the panel it saves to Documents\Xeneon Control Center\Exported skins.
async function cpExport(item) {
  const at = sheetLayer();
  const body = h('div.cpExportSheet', null, h('p.cpNote', null, 'Reading the skin...'));
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Export "' + item.name + '"')), body);
  const info = await act('centerpiece', 'exportInfo', { id: item.id });
  if (!body.isConnected) return;
  if (!info) { wpFill(body, h('p.cpNote', null, 'This skin could not be read.')); return; }
  let design = info.design;
  const rights = info.wallpaper ? h('div.cpMsg.bad', null, icon('warning'), h('span', null, 'This skin uses art from a Wallpaper Engine wallpaper; check its creator\'s permission before sharing, and credit them.'))
    : info.others ? h('p.sub', null, 'If its picture or video is someone else\'s work (a wallpaper, a game, a film), check their permission before sharing it.') : null;
  const go = h('button.pill', { onclick: async () => {
    go.disabled = true;
    let r = await act('centerpiece', 'export', { id: item.id, design, ask: !inWidget });
    // The folder picker is open on the PC: ask for the result until it closes (an hour at most, or until the companion stops answering).
    for (let tries = 0; r && r.waiting && body.isConnected && tries < 6000; tries++) {
      await new Promise((ok) => setTimeout(ok, 600));
      let answer;
      try { answer = (await api('do', { service: 'centerpiece', action: 'exportResult', args: {} })).result; } catch (e) { r = null; break; }
      r = answer || { waiting: true };
    }
    if (r && r.busy) toast('A window to choose a file is already open on your PC: finish with it first.');
    go.disabled = false;
    if (!body.isConnected || !r || r.cancelled || r.busy || r.waiting) return;
    if (r.error) { wpFill(done, h('div.cpMsg.bad', null, icon('warning'), h('span', null, r.error))); return; }
    wpFill(done, h('div.cpMsg', null, icon('check'), h('span', null, 'Saved in ' + r.folder + ':')),
      h('ul.cpExportFiles', null, r.files.map((f) => h('li', null, f))),
      h('button.pill.quiet', { onclick: () => { act('centerpiece', 'exportOpen'); if (inWidget) toast('Opened on your PC.'); } }, icon('folder'), ' Open folder'));
  } }, icon('download'), inWidget ? ' Save to Documents' : ' Choose a folder...');
  const done = h('div.cpExportSheet');
  wpFill(body, h('p', null, cpKind(info.ext) + ' · a copy of the skin and a README with how to put it on a keyboard.'),
    info.design ? h('label.wpCheck', null, h('input', { type: 'checkbox', checked: true, onchange: (e) => { design = e.target.checked; } }),
      ' Also export its design, so others can change its layers and key effects in Interactive skins (beta). Nothing from this PC goes in it.') : null,
    rights, h('div.kfRow', null, go), done,
    info.ext === 'pak' && typeof cpCommunitySubmit === 'function' ? h('div.kfRow', null, h('button.pill.quiet', { onclick: () => { at.close(); cpCommunitySubmit(item); } }, icon('people'), ' Submit Community Skins via Discord...'),
      h('span.sub', null, 'Checks it, then saves a package to send to the app\'s maker on Discord.')) : null,
    inWidget ? h('p.sub', null, 'Saved to Documents\\Xeneon Control Center\\Exported skins on your PC.') : null);
}

function cpStatus(c) {
  if (c.doing) {
    const share = c.size ? c.sent / c.size : 0;
    return h('div.cpBusy', { style: { '--level': share } }, h('span', null, cpBusyText(c)));
  }
  if (c.error) return h('div.cpMsg.bad', null, icon('warning'), h('span', null, c.error), h('button', { onclick: () => act('centerpiece', 'dismiss') }, icon('close')));
  if (c.note) return h('div.cpMsg', null, icon('check'), h('span', null, c.note), h('button', { onclick: () => act('centerpiece', 'dismiss') }, icon('close')));
  if (c.otherApp) return h('div.cpMsg', null, icon('warning'), h('span', null, 'Centerpiece Companion is running. Close it from its tray icon before putting skins on or changing keys.'));
  return h('span');
}

function cpSlotCard(c, s) {
  const on = c.active === s.slot;
  return h('button.cpCard' + (on ? '.on' : '') + (s.empty ? '.empty' : ''), {
    disabled: s.empty || !!c.doing,
    onclick: () => { if (!on) cpSelect(cpNow(), s.slot); }
  }, cpFace('', s, s.empty ? '' : 'thumb=' + s.id), h('span.cpName', null, s.empty ? 'Empty' : s.name),
  h('span.sub', null, 'Slot ' + s.slot + (s.empty ? '' : ' · ' + cpKind(s.ext)) + (on ? ' · On show' : c.doing && c.switching === s.slot ? ' · Switching...' : '')));
}

function cpLibraryCard(c, item) {
  let armed = false;
  const bin = h('button.cpBin', { 'aria-label': 'Remove from your skins', onclick: (e) => {
    e.stopPropagation();
    if (!armed) { armed = true; bin.classList.add('armed'); setTimeout(() => { armed = false; bin.classList.remove('armed'); }, 3000); toast('Tap the bin again to remove "' + item.name + '" from this PC.'); return; }
    act('centerpiece', 'forget', { id: item.id });
  } }, icon('trash'));
  // Interactive skins built here keep their design (and Unreal's picture of it); pictures can become one (keyfx.js).
  const designed = item.ext === 'pak' && ((c.native && c.native.designs) || []).includes(item.id);
  const fx = typeof kfOpen === 'function' && (item.ext === 'pak' || ['png', 'jpg', 'jpeg'].includes(item.ext))
    ? h('button.cpBin.cpFx', { 'aria-label': designed ? 'Change its layers and key effects' : item.ext === 'pak' ? 'See what is inside' : 'Make it an interactive skin (beta)', onclick: (e) => {
      e.stopPropagation();
      if (designed) kfOpen({ kind: 'interactive', id: item.id }, item.name);
      else if (item.ext === 'pak') kfPak(item);
      else kfOpen({ kind: 'picture', id: item.id }, item.name);
    } }, icon(item.ext === 'pak' && !designed ? 'layers' : 'bolt')) : null;
  const share = h('button.cpBin.cpExport' + (fx ? '.withFx' : ''), { 'aria-label': 'Export to share', onclick: (e) => { e.stopPropagation(); cpExport(item); } }, icon('download'));
  return h('div.cpCard', { role: 'button', onclick: () => cpInstall(item) },
    cpFace('', item, item.ext === 'pak' ? (designed ? 'item=' + item.id : '') : 'item=' + item.id), h('span.cpName', null, item.name),
    // The size on its own line (it was cut to "· 76..."), and the buttons in a row under the card, off the picture.
    h('span.sub.cpKindLine', null, designed ? 'Interactive skin (beta)' : cpKind(item.ext)), h('span.sub', null, cpSize(item.size)),
    h('div.cpCardActions', null, fx, share, bin));
}

// Choose the slot it goes into. The one on show is never written over; replacing a skin asks twice.
function cpInstall(item) {
  const c = cpNow();
  if (!c || !c.slots) { toast('Refresh first, so the keyboard\'s slots are known.'); return; }
  let show = true;
  openSheet('Put "' + item.name + '" on the keyboard', async () => [
    { heading: 'Once it is copied', note: '' },
    { title: 'Show it straight away', icon: 'screen', active: true, stay: true, choice: 'show', tap: () => { show = true; } },
    { title: 'Keep the skin on show now', sub: 'The keyboard shows a new skin by itself, so the app switches back', icon: 'layers', stay: true, choice: 'show', tap: () => { show = false; } },
    { heading: 'Where it goes', note: 'A skin already in a slot is replaced, and cannot be copied back off the keyboard' },
    ...c.slots.map((s) => {
      const on = c.active === s.slot;
      return {
        title: 'Slot ' + s.slot + ': ' + (s.empty ? 'empty' : s.name),
        sub: on ? 'On show now: switch to another skin to replace this one' : s.empty ? 'Free' : 'Replaces ' + s.name,
        icon: on ? 'lock' : s.empty ? 'add' : 'warning',
        confirm: !s.empty,
        tap: on ? () => toast('That skin is on show. Switch to another one first.') : () => act('centerpiece', 'install', { id: item.id, slot: s.slot, show, replacing: s.empty ? '' : s.id })
      };
    })
  ], true);
}

/* ---------- Key actuation ---------- */

// Starting points for the chosen keys; nothing is sent until Apply.
const CP_PRESETS = [['Typing', { actuation: 2, rapid: false, sensitivity: null }], ['Gaming', { actuation: 1, rapid: true, sensitivity: 0.4 }], ['Fastest', { actuation: 0.2, rapid: true, sensitivity: 0.2 }]];

// The keyboard's keys, left to right and top to bottom: [x, y, width] in hundredths of a key, and their names.
const CP_KEYS = [[0, 0, 100], [100, 0, 100], [200, 0, 100], [300, 0, 100], [400, 0, 100], [500, 0, 100], [600, 0, 100], [700, 0, 100], [800, 0, 100], [900, 0, 100], [1000, 0, 100], [1100, 0, 100], [1200, 0, 100], [1300, 0, 200], [1600, 0, 100], [1700, 0, 100],
  [0, 100, 150], [150, 100, 100], [250, 100, 100], [350, 100, 100], [450, 100, 100], [550, 100, 100], [650, 100, 100], [750, 100, 100], [850, 100, 100], [950, 100, 100], [1050, 100, 100], [1150, 100, 100], [1250, 100, 100], [1350, 100, 150], [1600, 100, 100], [1700, 100, 100],
  [0, 200, 175], [175, 200, 100], [275, 200, 100], [375, 200, 100], [475, 200, 100], [575, 200, 100], [675, 200, 100], [775, 200, 100], [875, 200, 100], [975, 200, 100], [1075, 200, 100], [1175, 200, 100], [1275, 200, 225],
  [0, 300, 225], [225, 300, 100], [325, 300, 100], [425, 300, 100], [525, 300, 100], [625, 300, 100], [725, 300, 100], [825, 300, 100], [925, 300, 100], [1025, 300, 100], [1125, 300, 100], [1225, 300, 275], [1600, 300, 100],
  [0, 400, 125], [125, 400, 125], [250, 400, 125], [375, 400, 625], [1000, 400, 125], [1125, 400, 125], [1250, 400, 125], [1500, 400, 100], [1600, 400, 100], [1700, 400, 100]];
const CP_NAMES = ['Esc', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 'Back', 'Prev', 'Next', 'Tab', 'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '[', ']', '\\', 'Play', 'Vol',
  'Caps', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', '\'', 'Enter', 'Shift', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/', 'Shift', '↑', 'Ctrl', 'Win', 'Alt', 'Space', 'Alt', 'L1', 'Ctrl', '←', '↓', '→'];
const CP_GROUPS = [['All', () => CP_KEYS.map((k, i) => i)], ['WASD', () => [18, 33, 34, 35]], ['Letters', () => CP_NAMES.map((n, i) => (/^[A-Z]$/.test(n) ? i : -1)).filter((i) => i >= 0)],
  ['Numbers', () => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]], ['Arrows', () => [57, 65, 66, 67]], ['None', () => []]];

function cpKeys() {
  const at = sheetLayer(true);
  const body = h('div.cpSheet.cpKeys', null, h('p.cpNote', null, 'Reading the keyboard\'s key settings...'));
  const title = h('b', null, 'Key actuation');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), title,
    h('button.pill.quiet', { onclick: () => load() }, 'Read again')), body);
  let tuning = null;
  const picked = new Set();
  // What will change: null leaves a setting as it is.
  const want = { actuation: null, rapid: null, sensitivity: null };

  const load = async () => {
    body.replaceChildren(h('p.cpNote', null, 'Reading the keyboard\'s key settings...'));
    const t = await act('centerpiece', 'readKeys');
    if (!body.isConnected) return;
    if (!t) { body.replaceChildren(h('p.cpNote', null, 'The keyboard\'s settings could not be read.')); return; }
    tuning = t;
    draw();
  };

  const board = h('div.cpKeyBoard');
  const boardWrap = h('div.cpKeyWrap', null, board);
  // Live depth: each key fills up on the board as it goes down, several at once. The companion keeps none of it, and stops
  // reading two seconds after this page stops asking.
  let live = false;
  const shown = new Map(); // key: when it goes back to normal, 0 while it is down
  const valueOf = (i) => { const k = tuning.keys[i]; return k.a.toFixed(1) + (k.rt ? ' RT' : '') + (tuning.socd && tuning.socd.on && tuning.socd.keys.includes(i) ? ' SOCD' : ''); };
  const liveClear = (i) => { const n = keyNodes[i]; n.classList.remove('down', 'hit', 'past'); n.style.removeProperty('--press'); setText(n.lastChild, valueOf(i)); shown.delete(i); };
  const liveShow = (keys) => {
    for (const [i, depth, deepest, up] of keys) {
      // Let go: how deep it went stays for a moment, as a tap is over quickly
      const n = keyNodes[i], at = up ? deepest : depth;
      n.classList.add('down');
      n.classList.toggle('past', !!up);
      n.classList.toggle('hit', at >= tuning.keys[i].a);
      n.style.setProperty('--press', clamp((at - 0.2) / 3.7, 0.03, 1)); // the same scale as --depth, so it meets the line when it counts
      setText(n.lastChild, at.toFixed(1) + ' mm');
      shown.set(i, up ? Date.now() + 1200 : 0);
    }
    for (const [i, until] of shown) if (until && Date.now() > until) liveClear(i);
  };
  // SOCD, as on XPANEL: on or off, and its two keys, taken from the keys chosen on the board.
  const socdSheet = () => {
    const pop = popup('SOCD');
    const fill = (busy) => {
      const x = tuning.socd, two = [...picked], names = (l) => l.map((i) => CP_NAMES[i]).join(' and ');
      const send = async (args) => {
        fill(true);
        const t = await act('centerpiece', 'setSocd', args);
        if (t) { tuning = t; if (body.isConnected) draw(); }
        if (pop.node.isConnected) fill();
      };
      pop.body.replaceChildren(
        h('div.cpMsg.bad.cpSocdWarn', null, icon('warning'), h('span', null, 'Some games, such as CS2, do not allow SOCD. Using it there can get you penalised or banned. Turn it off before you play them.')),
        !x ? h('p.sub', null, 'This keyboard\'s firmware has no SOCD. Finalmouse\'s XPANEL site can update it.') : h('div.cpSocd' + (busy ? '.busy' : ''), null,
          h('p.sub', null, 'When both keys are held, the keyboard picks one instead of sending both.'),
          h('div.cpSeg', null, [['On', true], ['Off', false]].map(([label, v]) => h('button' + (x.on === v ? '.on' : ''), { onclick: () => { if (x.on !== v) send({ on: v }); } }, label))),
          h('b', null, 'Keys: ' + (x.keys.length ? names(x.keys) : 'none')),
          h('div.cpChips', null,
            h('button.chip', { disabled: two.length !== 2, onclick: () => send({ keys: two }) }, two.length === 2 ? 'Use ' + names(two) : 'Choose two keys on the board first'),
            x.keys.length ? h('button.chip', { onclick: () => send({ keys: [] }) }, 'Clear the keys') : null)));
    };
    fill();
  };
  const open = () => body.isConnected && !$('sheet').hidden; // closing the whole sheet only hides it
  const liveSet = async (on) => {
    if (on === live) return;
    live = on;
    draw();
    while (live && open()) {
      // A box over the page (a name being typed, SOCD): not asked, or typing in it would choose keys
      if (getComputedStyle(board).visibility === 'hidden') { await new Promise((ok) => setTimeout(ok, 200)); continue; }
      const r = await api('do', { service: 'centerpiece', action: 'watchKeys', args: {} }).then((x) => x.result, () => null);
      if (!live || !open()) break;
      if (!r) { toast('The keyboard stopped answering.'); live = false; draw(); break; }
      const fresh = r.pressed.filter((i) => !picked.has(i));
      if (fresh.length) { fresh.forEach((i) => picked.add(i)); draw(); }
      liveShow(r.keys);
      await new Promise((ok) => setTimeout(ok, 50));
    }
    live = false;
    [...shown.keys()].forEach(liveClear);
  };
  const keyNodes = CP_KEYS.map(([x, y, w], i) => {
    const n = h('button.cpKey', { style: { left: x / 18 + '%', top: y / 5 + '%', width: 'calc(' + w / 18 + '% - 6px)', height: 'calc(20% - 6px)' },
      onclick: () => { if (picked.has(i)) picked.delete(i); else picked.add(i); draw(); } },
    h('span.cpKeyName', null, CP_NAMES[i]), h('span.cpKeyValue'));
    board.append(n);
    return n;
  });

  const draw = () => {
    if (!tuning) return;
    title.textContent = 'Key actuation · profile ' + tuning.profile + (tuning.name ? ' (' + tuning.name + ')' : '');
    tuning.keys.forEach((k, i) => {
      const n = keyNodes[i];
      n.classList.toggle('on', picked.has(i));
      n.classList.toggle('rt', k.rt);
      n.style.setProperty('--depth', (k.a - 0.2) / 3.7);
      if (!shown.has(i)) setText(n.lastChild, valueOf(i));
    });
    const sel = [...picked].map((i) => tuning.keys[i]);
    const same = (f) => (sel.length && sel.every((k) => k[f] === sel[0][f]) ? sel[0][f] : null);
    const changes = sel.filter((k) => (want.actuation !== null && Math.abs(k.a - want.actuation) > 0.01) || (want.rapid !== null && k.rt !== want.rapid) || (want.sensitivity !== null && Math.abs(k.s - want.sensitivity) > 0.01)).length;
    const nowA = same('a'), nowRt = same('rt'), nowS = same('s');
    const step = (field, min, max, now) => {
      const value = want[field] !== null ? want[field] : now;
      const set = (v) => { want[field] = Math.round(clamp(v, min, max) * 10) / 10; draw(); };
      return h('div.cpStep', null,
        h('button.round', { disabled: !sel.length, onclick: () => set((value === null ? 1 : value) - 0.1), 'aria-label': 'Less' }, icon('remove')),
        h('span.cpValue' + (want[field] !== null ? '.set' : ''), null, value === null ? (sel.length ? 'Mixed' : '-') : value.toFixed(1) + ' mm'),
        h('button.round', { disabled: !sel.length, onclick: () => set((value === null ? 1 : value) + 0.1), 'aria-label': 'More' }, icon('add')),
        want[field] !== null ? h('button.pill.quiet', { onclick: () => { want[field] = null; draw(); } }, 'Leave') : null);
    };
    let armed = false;
    // The settings from before the last change, kept on this PC. Used again, it goes forward again.
    const undo = tuning.undo && h('button.pill.quiet', { onclick: async () => {
      if (!undo.armed) { undo.armed = true; undo.textContent = 'Tap again: ' + tuning.undo.keys + (tuning.undo.keys === 1 ? ' key goes back' : ' keys go back'); return; }
      undo.disabled = true; undo.textContent = 'Putting back...';
      const t = await act('centerpiece', 'undoKeys');
      if (!body.isConnected) return;
      if (t) { tuning = t; toast('The earlier key settings are back.'); draw(); } else await load();
    } }, icon('back'), 'Put back ' + new Date(tuning.undo.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
    const apply = h('button.pill.cpApply', { disabled: !changes, onclick: async () => {
      if (!armed) { armed = true; apply.textContent = 'Tap again to save to the keyboard'; return; }
      apply.disabled = true; apply.textContent = 'Saving...';
      const args = { keys: [...picked] };
      for (const f of ['actuation', 'rapid', 'sensitivity']) if (want[f] !== null) args[f] = want[f];
      const t = await act('centerpiece', 'applyKeys', args);
      if (!body.isConnected) return;
      if (t) { tuning = t; want.actuation = want.rapid = want.sensitivity = null; toast('Saved on the keyboard.'); }
      else await load();
      draw();
    } }, changes ? 'Apply to ' + changes + (changes === 1 ? ' key' : ' keys') : sel.length ? 'Choose a new value' : 'Tap keys to choose them');

    // The keyboard's own profiles: each keeps its own key settings, and a tap switches the keyboard to it
    const profiles = (tuning.profiles || []).length > 1 ? h('div.cpChips.cpProfiles', null, h('span.sub', null, 'Profile'),
      tuning.profiles.map((p) => h('button.chip' + (p.n === tuning.profile ? '.on' : ''), { onclick: async () => {
        if (p.n === tuning.profile) return;
        body.classList.add('busy');
        const t = await act('centerpiece', 'keysProfile', { value: p.n });
        body.classList.remove('busy');
        if (!body.isConnected) return;
        if (t) { tuning = t; picked.clear(); want.actuation = want.rapid = want.sensitivity = null; toast('Keyboard on profile ' + p.n + (p.name ? ' (' + p.name + ')' : '') + '.'); }
        draw();
      } }, p.n + (p.name ? ' · ' + p.name : ''))),
      press('edit', 'Rename this profile', () => cpNameAsk(tuning.name || '', 20, async (name) => {
        const t = await act('centerpiece', 'renameKeys', { profile: tuning.profile, name });
        if (t && body.isConnected) { tuning = t; draw(); }
        return t || undefined;
      }))) : null;

    body.replaceChildren(
      h('div.cpKeysTop', null,
        h('div.cpChips', null, CP_GROUPS.map(([name, keys]) => h('button.chip', { onclick: () => { picked.clear(); keys().forEach((i) => picked.add(i)); draw(); } }, name)),
          h('button.chip' + (live ? '.on' : ''), { 'aria-pressed': String(live), onclick: () => liveSet(!live) }, live ? 'Stop live depth' : 'Live depth'),
          h('button.chip' + (tuning.socd && tuning.socd.on ? '.on' : ''), { onclick: socdSheet }, tuning.socd && tuning.socd.on ? 'SOCD on' : 'SOCD'),
          h('span.sub', null, sel.length ? sel.length + ' chosen' : 'Nothing chosen')),
        profiles),
      boardWrap,
      h('div.cpControls', null,
        h('div.cpChips.cpPresets', null, CP_PRESETS.map(([name, x]) => h('button.chip' + (Object.keys(x).every((f) => want[f] === x[f]) ? '.on' : ''), { disabled: !sel.length, onclick: () => { Object.assign(want, x); draw(); } }, name))),
        h('div.cpControl', null, h('b', null, 'Actuation'), h('span.sub', null, 'How far down a key goes before it counts'), step('actuation', 0.2, 3.9, nowA)),
        h('div.cpControl', null, h('b', null, 'Rapid trigger'), h('span.sub', null, 'Lets go as soon as the key starts rising'),
          // Only for keys that all have it the same way: a mix of on and off keys is locked, so one tap never evens them out by surprise.
          sel.length && nowRt === null && want.rapid === null ? h('span.sub.cpLocked', null, 'Locked: the chosen keys are a mix of on and off. Choose keys that are all the same to change it')
            : h('div.cpSeg', null, [['On', true], ['Off', false]].map(([label, v]) => {
              const shown = want.rapid !== null ? want.rapid : nowRt;
              return h('button' + (sel.length && shown === v ? '.on' : ''), { disabled: !sel.length, onclick: () => { want.rapid = v === nowRt ? null : v; draw(); } }, label);
            }))),
        h('div.cpControl', null, h('b', null, 'Sensitivity'), h('span.sub', null, 'Rapid trigger travel'), step('sensitivity', 0.2, 1.0, nowS)),
        undo || '', apply));
    board.classList.toggle('live', live);
  };
  load();
}

/* ---------- The mouse ---------- */

const CP_BHOP = ['Off', 'Scroll up', 'Scroll down', 'Both'];
const cpMouseLine = (m) => (m ? [m.family, m.dpi ? m.dpi + ' DPI' : '', m.lod ? 'LOD ' + m.lod.toFixed(1) + ' mm' : '', m.polling ? m.polling + ' Hz' : '', m.battery != null ? m.battery + '%' : ''].filter(Boolean).join(' · ') : '');

// A plain top-down mouse in outline, drawn here (not Finalmouse's artwork), in XPANEL's pale blue.
const CP_MOUSE_SVG = '<svg viewBox="0 0 200 320" class="fmMouse" aria-hidden="true"><defs><linearGradient id="fmGlow" x1="0" y1="0" x2="0" y2="1">'
  + '<stop offset="0" stop-color="#cfe9ff" stop-opacity=".22"/><stop offset="1" stop-color="#cfe9ff" stop-opacity=".04"/></linearGradient></defs>'
  + '<path d="M100 8C52 8 22 40 20 104c-2 60 4 120 16 160 12 38 36 48 64 48s52-10 64-48c12-40 18-100 16-160C178 40 148 8 100 8Z" fill="url(#fmGlow)" stroke="#cfe9ff" stroke-width="2.5"/>'
  + '<path d="M100 8v118M22 120c30 8 126 8 156 0" fill="none" stroke="#cfe9ff" stroke-opacity=".7" stroke-width="2"/>'
  + '<rect x="92" y="40" width="16" height="40" rx="8" fill="none" stroke="#cfe9ff" stroke-width="2"/>'
  + '<path d="M20 150h-6M20 190h-6" stroke="#cfe9ff" stroke-width="5" stroke-linecap="round"/>'
  + '<g stroke="#cfe9ff" stroke-opacity=".18" fill="none">' + [150, 180, 210, 240, 270].map((y) => '<path d="M40 ' + y + 'h120"/>').join('') + '</g></svg>';
const CP_TABS = [['dpi', 'DPI'], ['clicks', 'TMR-DS™ Actuation', (m) => !!m.clicks], ['lod', 'LOD'], ['polling', 'Polling Rate', (m) => !!m.polling],
  ['motion', 'Motion Sync', (m) => m.motionSync !== null && m.motionSync !== undefined], ['bhop', 'Bhop Mode', (m) => m.bhop !== null && m.bhop !== undefined], ['profiles', 'Profiles', (m) => m.profiles && m.profiles.length], ['led', 'Dongle LED', (m) => !!m.led]];
const CP_LED_MODES = [[0, 'OFF'], [1, 'BATTERY LEVEL'], [2, 'CUSTOM COLOR'], ['levels', 'COLOR PER LEVEL'], [4, 'TMR-DS']];
const CP_LED_HINTS = { 1: 'A battery bar in the dongle’s own colors.', 2: 'The same battery bar, in one color you choose.', levels: 'The battery bar changes to your color as the battery drops. The app does this, so it works while the app is running.' };
const CP_LED_LEVELS = ['1–20%', '21–40%', '41–60%', '61–80%', '81–100%'];
const CP_LED_COLORS = [0xffffff, 0xff2a2a, 0xff8a00, 0xffe000, 0x2ed12e, 0x00d0ff, 0x0050ff, 0x8a2be2, 0xff3fbf];

// The lift-off distances a mouse offers; 0.7 to 0.9 mm on a Starlight X came with firmware 1.1.
const cpLods = (m) => (m.family === 'ULX' ? [0.7, 1, 2] : [...(/^(0|1\.0)\./.test(m.firmware || '0.') ? [] : [0.7, 0.8, 0.9]), 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 2]);
const cpLod = (m) => (m.lod == null ? null : Math.round(m.lod * 10) / 10);

// Each setting changes when tapped, then shows what the mouse kept. Styled after Finalmouse's XPANEL.
function cpMouse(start) {
  const at = sheetLayer(true);
  at.node.classList.add('fmSheet');
  const body = h('div.fmBody', null, h('p.fmNote', null, 'Reading the mouse...'));
  const title = h('b', null, 'Mouse');
  const mice = (cpNow() && cpNow().mice) || [];
  let which = mice[0] || '', m = null, tab = typeof start === 'string' ? start : 'dpi', level = 4, busy = false, custom = false, dpi = 800;
  const head = h('div.sheetTop.fmTop');
  const drawHead = () => head.replaceChildren(press('back', 'Back', at.close), title,
    ...(mice.length > 1 ? mice.map((x) => h('button.fmBox.small' + (x === which ? '.on' : ''), { onclick: () => { if (x !== which) { which = x; load(); } } }, x === 'slx' ? 'Starlight X' : 'ULX')) : []),
    h('button.fmBox.small', { onclick: () => load() }, 'Read again'));
  drawHead();
  at.node.replaceChildren(head, body);

  const load = async () => {
    drawHead();
    body.replaceChildren(h('p.fmNote', null, 'Reading the mouse...'));
    const r = await act('centerpiece', 'readMouse', { which });
    if (!body.isConnected) return;
    if (!r) { body.replaceChildren(h('p.fmNote', null, 'The mouse did not answer. Wake it with a click, then tap Read again.')); return; }
    m = r; dpi = m.dpi || 800;
    if (!CP_TABS.some(([k, , ok]) => k === tab && (!ok || ok(m)))) tab = 'dpi';
    draw();
  };
  const set = async (what, value, side) => {
    if (busy) return;
    busy = true; body.classList.add('busy');
    const r = what === 'levels' ? await act('centerpiece', 'mouseLevels', { on: true, colors: value }) : await act('centerpiece', 'setMouse', { which, what, value, side });
    busy = false; body.classList.remove('busy');
    if (!body.isConnected) return;
    if (r) { m = r; dpi = m.dpi || dpi; }
    draw();
    // A new profile's values can arrive a moment late: read once more, quietly
    if (r && what === 'profile') setTimeout(async () => {
      if (!body.isConnected || busy) return;
      const again = await act('centerpiece', 'readMouse', { which });
      if (again && body.isConnected && !busy) { m = again; dpi = m.dpi || dpi; draw(); }
    }, 2500);
  };
  const box = (label, on, tap, cls) => h('button.fmBox' + (cls || '') + (on ? '.on' : ''), { onclick: tap }, label);
  const seg = (list, now, tap, disabled) => h('div.fmSeg', null, list.map(([v, label]) => h('button' + (now === v ? '.on' : ''), { disabled: !!disabled, onclick: () => { if (now !== v) tap(v); } }, label)));
  const battery = () => (m.battery == null ? h('div') : h('div.fmBattery', null, h('span', null, (m.charging ? '⚡ ' : '') + m.battery + '%'), h('div.fmCell', null, h('i', { style: { height: m.battery + '%' } }))));
  const hex = (c) => '#' + c.toString(16).padStart(6, '0');
  // The nine usual colours and any other
  const colors = (now, choose) => h('div.fmSwatches', null, CP_LED_COLORS.map((c) => h('button' + (now === c ? '.on' : ''), { style: { background: hex(c) }, 'aria-label': 'Color ' + hex(c), onclick: () => { if (now !== c) choose(c); } })),
    h('label.fmAny' + (CP_LED_COLORS.includes(now) ? '' : '.on'), null, h('input', { type: 'color', value: hex(now), 'aria-label': 'Any color', onchange: (e) => choose(parseInt(e.target.value.slice(1), 16)) }), 'Any'));
  const stage = (left, right) => h('div.fmStage', null, h('div.fmSide', null, left), h('div.fmMouseBox', { innerHTML: CP_MOUSE_SVG }), h('div.fmSide.right', null, right));

  // One click's TMR-DS panel: mode, a depth gauge (tap or drag), intent trigger, rapid trigger sensitivity and release point.
  const clickPanel = (side, c) => {
    if (!c) return h('p.fmNote', null, 'Not reported');
    const analog = c.mode !== 'mechanical';
    const locked = !analog || c.mode === 'ultraclick'; // Ultraclick fires at the top of the press, so its depth is fixed
    const gauge = h('div.fmGauge.noSwipe' + (locked ? '.off' : ''));
    const ticks = [];
    for (let v = 10; v <= 40; v += 1) ticks.push(h('i' + (v % 10 === 0 ? '.major' : v % 5 === 0 ? '.mid' : '') + (c.depth != null && v / 100 <= c.depth + 1e-6 ? '.lit' : ''), { style: { top: (v - 10) / 30 * 100 + '%' } }, v % 10 === 0 ? h('span', null, (v / 100).toFixed(2)) : null));
    gauge.append(...ticks, h('b.fmKnob', { style: { top: ((c.depth || 0.1) - 0.1) / 0.3 * 100 + '%' } }));
    let preview = null;
    const pick = (e) => { const r = gauge.getBoundingClientRect(); return Math.round(clamp((e.clientY - r.top) / r.height, 0, 1) * 30 + 10) / 100; };
    gauge.addEventListener('pointerdown', (e) => {
      if (locked) { why.classList.remove('flash'); void why.offsetWidth; why.classList.add('flash'); return; }
      if (busy) return;
      gauge.setPointerCapture(e.pointerId);
      const show = (v) => { preview = v; gauge.lastChild.style.top = (v - 0.1) / 0.3 * 100 + '%'; value.textContent = v.toFixed(2); };
      show(pick(e));
      const move = (ev) => show(pick(ev));
      const up = () => { gauge.removeEventListener('pointermove', move); gauge.removeEventListener('pointerup', up); gauge.removeEventListener('pointercancel', up); if (preview != null && preview !== c.depth) set('clickDepth', preview, side); };
      gauge.addEventListener('pointermove', move); gauge.addEventListener('pointerup', up); gauge.addEventListener('pointercancel', up);
    });
    const value = h('span', null, c.mode === 'ultraclick' ? '0.10' : c.depth != null ? c.depth.toFixed(2) : '-');
    const why = h('p.fmHint.fmWhy', null, c.mode === 'ultraclick' ? 'Ultraclick fires at the very top of the press, so the depth is fixed. Choose TMR ANALOG to set it.' : c.mode === 'mechanical' ? 'Mechanical clicks use the switch itself. Choose TMR ANALOG to set a depth.' : '');
    const nudge = (d) => { const v = Math.round(clamp((c.depth || 0.1) + d, 0.1, 0.4) * 100) / 100; if (v !== c.depth) set('clickDepth', v, side); };
    return h('div.fmClick' + (side === 'r' ? '.right' : ''), null,
      h('div.fmDial', null,
      h('h3', null, side === 'l' ? 'Left Click' : 'Right Click'),
      seg([['mechanical', 'MECHANICAL'], ['analog', 'TMR ANALOG'], ['ultraclick', 'ULTRACLICK ⚡']], c.mode, (v) => set('clickMode', v === 'mechanical' ? 0 : v === 'analog' ? 1 : 2, side)),
      !c.calibrated ? h('p.fmNote.small', null, 'This click has no TMR calibration. Analog mode needs calibrating in XPANEL first.') : null,
      h('div.fmDepth', null,
        h('button.fmStep', { disabled: locked, onclick: () => nudge(-0.01), 'aria-label': 'Shallower' }, '−'),
        gauge,
        h('button.fmStep', { disabled: locked, onclick: () => nudge(0.01), 'aria-label': 'Deeper' }, '+')),
      h('div.fmValue', null, value, h('small', null, 'mm')), locked ? why : null),
      h('div.fmOpts', null,
      h('button.fmIntent' + (c.intent ? '.on' : ''), { disabled: !analog, onclick: () => set('clickIntent', c.intent ? 0 : 1, side) },
        h('b', null, 'INTENT TRIGGER'), h('span.fmToggle', null, h('em', null, c.intent ? 'ON' : 'OFF'), h('i'))),
      h('div.fmRow', null, h('b.fmLabel', null, 'SMART RAPID TRIGGER™'), h('span.fmAlways', null, 'ALWAYS ON')),
      c.sens != null ? h('div.fmRow', null, h('span', null, 'Sensitivity'),
        h('div.fmMini', null, h('button.fmStep', { onclick: () => { if (c.sens > 150) set('clickSens', Math.max(150, c.sens - 10), side); } }, '−'),
          h('span', null, c.sens + ' µm'), h('button.fmStep', { onclick: () => { if (c.sens < 250) set('clickSens', Math.min(250, c.sens + 10), side); } }, '+'))) : null,
      h('div.fmRow', null, h('b', null, 'Release Point'), h('span.fmHint', null, 'Normal is default')),
      seg([[0, 'Normal'], [1, 'Early'], [2, 'Late']], c.release, (v) => set('clickRelease', v, side), !analog),
      h('p.fmHint', null, ['Releases at the physical release point of the switch.', 'Releases earlier, allowing for faster resets of your actuation.', 'Releases later, for a firmer hold.'][c.release] || '')));
  };

  const draw = () => {
    title.textContent = [m.family, m.firmware, m.asleep ? 'asleep' : m.signal && m.signal.toLowerCase() + ' signal'].filter(Boolean).join(' · ');
    const tabs = h('div.fmTabs', null, CP_TABS.filter(([, , ok]) => !ok || ok(m)).map(([k, label]) => box(label, tab === k, () => { tab = k; custom = false; draw(); }, '.tab')));
    let content;
    if (tab === 'clicks') content = h('div.fmStage.clicks', null, clickPanel('l', m.clicks.l), h('div.fmMouseBox', { innerHTML: CP_MOUSE_SVG }), clickPanel('r', m.clicks.r));
    else if (tab === 'dpi') content = stage(h('div.fmList', null, [400, 800, 1600, 3200, 6400].map((v) => box(String(v), !custom && m.dpi === v, () => { custom = false; if (m.dpi !== v) set('dpi', v); })),
      box('CUSTOM', custom || ![400, 800, 1600, 3200, 6400].includes(m.dpi), () => { custom = true; draw(); }),
      custom || ![400, 800, 1600, 3200, 6400].includes(m.dpi) ? h('div.fmCustom', null,
        h('div.fmMini', null, h('button.fmStep', { onclick: () => { dpi = clamp(dpi - 50, 100, 12800); draw(); } }, '−'), h('span', null, dpi), h('button.fmStep', { onclick: () => { dpi = clamp(dpi + 50, 100, 12800); draw(); } }, '+')),
        box('APPLY', false, () => set('dpi', dpi), '.apply')) : null), battery());
    else if (tab === 'lod') {
      const opts = cpLods(m), now = cpLod(m);
      content = stage(h('div.fmList' + (opts.length > 4 ? '.grid' : ''), null, opts.map((v) => box((v % 1 ? v.toFixed(1) : v) + 'mm', now === v, () => { if (now !== v) set('lod', v); }))), battery());
    } else if (tab === 'polling') content = stage(h('div.fmList', null, [500, 1000, 2000, 4000, 8000].map((v) => box(v + ' Hz', m.polling === v, () => { if (m.polling !== v) set('polling', v); }))), battery());
    else if (tab === 'motion') content = stage(h('div.fmList', null, [[1, 'ON'], [0, 'OFF']].map(([v, l]) => box(l, m.motionSync === v, () => { if (m.motionSync !== v) set('motionSync', v); }))), battery());
    else if (tab === 'bhop') content = stage(h('div.fmList', null, CP_BHOP.map((l, v) => box(l.toUpperCase(), m.bhop === v, () => { if (m.bhop !== v) set('bhop', v); })),
      m.bhop ? h('div.fmSub', null, h('b.fmLabel', null, 'TIMEOUT'), seg([[100, '100 ms'], [500, '500 ms'], [1000, '1000 ms'], [1500, '1500 ms']], m.bhopMs, (v) => set('bhopMs', v))) : null), battery());
    else if (tab === 'led') {
      const lv = m.led.levels, now = lv && lv.on ? 'levels' : m.led.mode;
      content = stage(h('div.fmList', null, CP_LED_MODES.filter(([v]) => v !== 'levels' || lv).map(([v, l]) => box(l, now === v, () => { if (now === v) return; if (v === 'levels') set('levels', lv.colors); else set('ledMode', v); })),
      h('div.fmSub', null, h('b.fmLabel', null, 'BRIGHTNESS'), seg([[10, '10%'], [25, '25%'], [50, '50%'], [75, '75%'], [100, '100%']], m.led.brightness, (v) => set('ledBrightness', v)))),
      h('div.fmLed', null, battery(), h('div.fmLedSide', null,
        CP_LED_HINTS[now] ? h('p.fmHint', null, CP_LED_HINTS[now]) : null,
        now === 'levels' ? h('div.fmLevels', null, CP_LED_LEVELS.map((l, i) => h('button' + (level === i ? '.on' : ''), { onclick: () => { level = i; draw(); } }, h('i', { style: { background: hex(lv.colors[i]) } }), l)).reverse()) : null,
        now === 'levels' ? colors(lv.colors[level], (c) => set('levels', lv.colors.map((x, i) => (i === level ? c : x)))) : now === 2 ? colors(m.led.color, (c) => set('ledColor', c)) : null,
        now === 'levels' && lv.pending ? h('p.fmHint.fmWait', null, 'The mouse is asleep. Its light changes soon after you next move it.') : null)));
    }
    else content = stage(h('div.fmList.wide', null, m.profiles.map((p) => h('div.fmProfileRow', null, box(p.name, p.active, () => { if (!p.active) set('profile', p.index); }, '.profile'),
      h('button.fmStep', { 'aria-label': 'Rename ' + p.name, onclick: () => cpNameAsk(p.name, 31, async (name) => {
        const r = await act('centerpiece', 'renameMouse', { which, profile: p.index, name });
        if (r && body.isConnected) { m = r; draw(); }
        return r || undefined;
      }) }, icon('edit')),
      p.active ? null : h('button.fmStep', { 'aria-label': 'Remove ' + p.name, onclick: (e) => {
        const b = e.currentTarget;
        if (!b.classList.contains('armed')) { b.classList.add('armed'); setTimeout(() => b.classList.remove('armed'), 3000); toast('Tap again to remove "' + p.name + '". Its settings come back if you add it again.'); return; }
        set('profileRemove', p.index);
      } }, icon('trash')))),
      m.spare == null ? null : box('ADD A PROFILE', false, () => set('profileAdd', m.spare)),
      h('p.fmHint', null, 'All mouse settings are stored in the active profile.')), battery());
    body.replaceChildren(tabs, content);
  };
  load();
}

/* ---------- The tile ---------- */

// The skin on show, moving: when it is a video whose file is in the library or a skin folder, it loops muted in the preview.
// On a screen without H.264 (iCUE) a WebM copy is made on the PC the first time, as for clips.
// The keyboard overlay: plugins placed anywhere on the keyboard's own screen (1920 x 550 under the keys), UK legends, a Caps Lock glow.
// The board below is the keyboard to scale: add a plugin, drag it where you want it, pull its corner to size it.
const CP_TIMERS = [[60, '1 min'], [300, '5 min'], [600, '10 min'], [1500, '25 min'], [3600, '1 hour']];
// Keyboard screen time-out: minutes with no keyboard or mouse use on the PC (0 = never)
const CP_SLEEP = [[0, 'Never'], [1, '1 min'], [2, '2 min'], [5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min']];
const CP_SW = 1920, CP_SH = 550, CP_SNAP = 8;
const CP_CAPS_LOOKS = [['glow', 'Glow'], ['fill', 'Fill'], ['outline', 'Outline'], ['bar', 'Bar'], ['dot', 'Dot'], ['text', 'CAPS']];
const CP_CAPS_COLOURS = [0xffc400, 0xffffff, 0xff3b30, 0xff8a00, 0x2ed12e, 0x00d0ff, 0x2f6bff, 0xa24bff, 0xff3fbf];
// Legend style: the colours offered for the legends and for keys that change on layer 1 ('' = the theme's text / no tint)
const CP_LEGEND_COLOURS = ['#ffffff', '#ffe08a', '#ffc400', '#9effb8', '#2de2ff', '#ff9ad5', '#111111'];
const CP_LEGEND_WEIGHTS = { regular: 'Regular', medium: 'Medium', bold: 'Bold' }, CP_LEGEND_EFFECTS = { none: 'None', outline: 'Outline', shadow: 'Shadow' };
// The Caps Lock key on the screen (the same grid the companion uses), a little inside its edges
const cpCapsSpot = () => { const [x, y, w] = CP_KEYS[32]; return { x: Math.round(x * CP_SW / 1800) + 4, y: Math.round(y * CP_SH / 500) + 4, w: Math.round(w * CP_SW / 1800) - 8, h: 102 }; };
// A plugin's small choices live in its "s" as key=value;key=value (the first choice of each is the default)
const cpOptGet = (it, op) => { const m = (it.s || '').split(';').map((x) => x.split('=')).find(([k]) => k === op.key); return m ? m[1] : op.choices[0][0]; };
const cpOptSet = (it, key, value) => { const kept = (it.s || '').split(';').filter((x) => x && x.split('=')[0] !== key); it.s = [...kept, key + '=' + value].join(';'); };
// A slider option (such as opacity): saved when let go, so the keyboard is not redrawn on every step
const cpOptSlider = (it, op, redo) => {
  const [min, max, step] = op.slider;
  const m = (it.s || '').split(';').map((x) => x.split('=')).find(([k]) => k === op.key);
  const now = m ? Number(m[1]) : (it.s || '').split(';').includes('box=off') ? min : max; // older 'no background' = 0
  const value = h('span.cpOvHint', null, now + '%');
  const input = h('input.cpOvSlider', { type: 'range', min, max, step, value: now, 'aria-label': op.label,
    oninput: () => { value.textContent = input.value + '%'; }, onchange: () => { cpOptSet(it, op.key, input.value); redo(); } });
  return [h('span.cpOvLabel', null, op.label), input, value];
};
function cpOverlay() {
  const at = sheetLayer(true);
  at.node.classList.add('fmSheet');
  let o = (cpNow() && cpNow().overlay) || null, items = o ? o.items.map((i) => ({ ...i })) : [], picked = -1, dragging = false, saving = 0, pending = 0, previewLayer = 0;
  const onOff = h('div.fmList.row');
  at.node.replaceChildren(h('div.sheetTop.fmTop', null, press('back', 'Back', at.close), h('b', null, 'Keyboard overlay'), onOff));
  if (!o) { at.node.append(h('p.fmNote', null, 'Update the companion app to use the keyboard overlay.')); return; }

  // The keyboard: keys drawn faintly, the real overlay picture over them, then a frame for each plugin to drag
  const board = h('div.cpBoard');
  const keys = CP_KEYS.map(([x, y, w], i) => h('div.cpBoardKey', { style: { left: (x / 18) + '%', top: (y / 5) + '%', width: (w / 18) + '%', height: '20%' } }, h('span', null, CP_NAMES[i])));
  const pic = h('img.cpBoardPic', { alt: '' });
  const frames = h('div.cpBoardFrames');
  board.append(...keys, pic, frames);
  const status = h('p.fmNote');
  const tools = h('div.cpOvTools');
  const add = h('div.cpOvAdd');
  const opts = h('div.cpOvOpts');
  at.node.append(h('div.fmBody.cpOverlay', null, h('div.cpBoardWrap', null, board), tools, add, opts, status));

  const nameOf = (p) => (o.catalog.find((c) => c.id === p) || { name: p }).name;
  // One setting group per row: its label first, its choices beside it (they wrap under each other, never under the label).
  const row = (label, ...kids) => h('div.cpOvRow', null, h('span.cpOvLabel', null, label), h('div.cpOvCtl', null, ...kids.filter((k) => k !== '' && k != null)));
  const box = (label, on, tap, cls) => h('button.fmBox.small' + (cls || '') + (on ? '.on' : ''), { onclick: tap }, label);
  const refresh = async () => {
    const url = await act('centerpiece', 'overlayPreview', previewLayer ? { layer: 1 } : null);
    if (url && board.isConnected) pic.src = url;
  };
  const send = async (args) => {
    const mine = ++saving; pending++;
    const r = await act('centerpiece', 'overlaySet', args);
    pending--;
    if (r && mine === saving) { o = r; if (!dragging) items = o.items.map((i) => ({ ...i })); draw(); }
    refresh();
  };
  const saveItems = () => send({ items });

  const place = (f, it) => Object.assign(f.style, { left: (it.x / CP_SW * 100) + '%', top: (it.y / CP_SH * 100) + '%', width: (it.w / CP_SW * 100) + '%', height: (it.h / CP_SH * 100) + '%' });
  const snap = (v) => Math.round(v / CP_SNAP) * CP_SNAP;

  // Dragging: the frame follows the finger; the picture is redrawn when it is let go
  const grab = (e, index, mode) => {
    e.preventDefault(); e.stopPropagation();
    picked = index; drawTools();
    frames.querySelectorAll('.cpFrame').forEach((n, i) => n.classList.toggle('on', i === index));
    const it = items[index], start = { ...it }, scale = CP_SW / board.clientWidth, x0 = e.clientX, y0 = e.clientY, node = e.currentTarget.closest('.cpFrame');
    dragging = true;
    node.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = (ev.clientX - x0) * scale, dy = (ev.clientY - y0) * scale;
      if (mode === 'move') { it.x = clamp(snap(start.x + dx), 0, CP_SW - it.w); it.y = clamp(snap(start.y + dy), 0, CP_SH - it.h); }
      else { it.w = clamp(snap(start.w + dx), 48, CP_SW - it.x); it.h = clamp(snap(start.h + dy), 48, CP_SH - it.y); }
      place(node, it);
    };
    const up = () => {
      node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up);
      dragging = false;
      if (it.x !== start.x || it.y !== start.y || it.w !== start.w || it.h !== start.h) saveItems();
    };
    node.addEventListener('pointermove', move); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
  };

  const drawFrames = () => frames.replaceChildren(...items.map((it, i) => {
    const f = h('div.cpFrame' + (i === picked ? '.on' : ''), { onpointerdown: (e) => grab(e, i, 'move') },
      h('span.cpFrameName', null, nameOf(it.p)),
      h('div.cpFrameSize', { onpointerdown: (e) => grab(e, i, 'size') }));
    place(f, it);
    return f;
  }));

  const drawTools = () => {
    if (picked < 0 || !items[picked]) { tools.replaceChildren(h('span.cpOvHint', null, 'Tap a plugin to choose it, drag it to move it, pull its corner to size it.')); return; }
    const it = items[picked];
    const redo = () => { drawFrames(); drawTools(); saveItems(); };
    if (it.p === 'caps') {
      // The Caps Lock light: its look and colour, and a way back to the Caps Lock key
      tools.replaceChildren(h('b', null, nameOf(it.p)),
        ...CP_CAPS_LOOKS.map(([s, l]) => box(l, (it.s || 'glow') === s, () => { it.s = s; redo(); })),
        ...CP_CAPS_COLOURS.map((c) => h('button.cpSwatch' + ((it.c == null ? 0xffc400 : it.c) === c ? '.on' : ''), { style: { background: '#' + c.toString(16).padStart(6, '0') }, onclick: () => { it.c = c; redo(); }, 'aria-label': 'Colour' })),
        box('On Caps Lock', false, () => { Object.assign(it, cpCapsSpot()); redo(); }),
        box('Remove', false, () => { items.splice(picked, 1); picked = -1; redo(); }, '.danger'));
      return;
    }
    tools.replaceChildren(h('b', null, nameOf(it.p)), h('span.cpOvHint', null, it.w + ' x ' + it.h),
      box('Key size', false, () => { it.w = 104; it.h = 104; it.x = clamp(it.x, 0, CP_SW - it.w); it.y = clamp(it.y, 0, CP_SH - it.h); drawFrames(); saveItems(); }),
      box('Wide', false, () => { it.w = 420; it.h = 104; it.x = clamp(it.x, 0, CP_SW - it.w); it.y = clamp(it.y, 0, CP_SH - it.h); drawFrames(); saveItems(); }),
      box('Tall', false, () => { it.w = 96; it.h = 397; it.x = clamp(it.x, 0, CP_SW - it.w); it.y = clamp(it.y, 0, CP_SH - it.h); drawFrames(); saveItems(); }),
      box('Remove', false, () => { items.splice(picked, 1); picked = -1; drawFrames(); drawTools(); saveItems(); }, '.danger'),
      ...(((o.catalog.find((c) => c.id === it.p) || {}).options) || []).flatMap((op) => op.slider ? cpOptSlider(it, op, redo) : [h('span.cpOvLabel', null, op.label),
        ...op.choices.map(([v, l]) => box(l, cpOptGet(it, op) === v, () => { cpOptSet(it, op.key, v); redo(); }))]));
  };

  const draw = () => {
    onOff.replaceChildren(box('ON', o.on, () => { if (!o.on) send({ on: true }); }), box('OFF', !o.on, () => { if (o.on) send({ on: false }); }));
    if (!dragging) drawFrames();
    drawTools();
    // Grouped as the companion's add-in registry groups them (Keyboard, Everyday, PC, Apps, Plugins), each under a label
    const order = ['Keyboard', 'Everyday', 'PC', 'Apps', 'Plugins'], groupOf = (c) => c.group || 'Apps';
    const rank = (c) => (order.includes(groupOf(c)) ? order.indexOf(groupOf(c)) : order.length);
    const sorted = [...o.catalog].sort((a, b) => rank(a) - rank(b));
    const addBox = (c) => box(c.name, false, () => {
        // New plugins start where their add-in says (lined up with the keys), or in the middle; drag them from there
        const it = c.id === 'caps' ? { p: 'caps', s: 'glow', c: 0xffc400, ...cpCapsSpot() }
          : { p: c.id, w: c.w, h: c.h, x: c.x >= 0 ? c.x : snap((CP_SW - c.w) / 2), y: c.y >= 0 ? c.y : snap((CP_SH - c.h) / 2) };
        items.push(it); picked = items.length - 1; drawFrames(); drawTools(); saveItems();
      });
    const groups = [...new Set(sorted.map(groupOf))];
    add.replaceChildren(h('span.cpOvHead', null, 'Add a plugin'), ...groups.map((g) => row(g, ...sorted.filter((c) => groupOf(c) === g).map(addBox))));
    opts.replaceChildren(
      row('Legends',
        box('Keyboard\'s own', o.legends && !o.uk, () => send({ legends: true, uk: false })),
        box('UK', o.legends && o.uk, () => send({ legends: true, uk: true })),
        box('Hidden', !o.legends, () => send({ legends: false }))),
      ...legendStyle(),
      row('Plugins', box(o.show ? 'Shown' : 'Hidden', o.show, () => send({ show: !o.show }))),
      ...keyJobs(),
      row('Timer', ...CP_TIMERS.map(([s, l]) => box(l, false, () => send0('overlayTimer', { seconds: s }))),
        o.timerEnd ? box('Stop', false, () => send0('overlayTimer', { seconds: 0 })) : ''),
      o.sleep == null ? '' : row('Screen sleep', h('span.cpOvHint.cpOvWide', null, 'Let the screen sleep after no input:'),
        ...CP_SLEEP.map(([m, l]) => box(l, o.sleep === m, () => { if (o.sleep !== m) send({ sleep: m }); }))));
    const c = cpNow() || {};
    setText(status, (c.otherApp ? 'Centerpiece Companion is running: close it first, as it draws its own overlay. ' : '')
      + (o.on ? (o.status || 'On') : 'Off: the keyboard is left as it is.')
      + (o.on && o.sleep ? ' After ' + o.sleep + (o.sleep === 1 ? ' minute' : ' minutes') + ' with no keyboard or mouse use, or when the PC locks or its screens turn off, the overlay stops updating so the keyboard\'s own sleep timer can turn its screen off; using the PC brings it back.' : '')
      + ' Ctrl+Alt+P shows or hides the plugins, Ctrl+Alt+F11 the legends. Ctrl+Up picks now playing, Discord or the timer: then Left, Right and Space control it, Esc lets go.'
      + (o.hotkeys && o.hotkeys !== 'ready' ? ' ' + (o.hotkeys === 'taken' ? 'Those shortcuts are in use by another app.' : o.hotkeys + '.') : ''));
  };
  // What each key does while L1 is held: pick a key for a job and the keyboard is changed and saved, as Centerpiece
  // Companion's key editor does (layer 1 only). The job leaves any other key it was on.
  let keyMsg = '';
  const keyJobs = () => {
    const kj = o.keyJobs;
    if (!kj) return [];
    const taken = {};
    kj.jobs.forEach((j) => j.keys.forEach((k) => { taken[k] = j.name; }));
    const pick = async (job, value) => {
      keyMsg = 'Changing the keyboard...'; draw();
      try {
        if (value === '') { for (const k of job.keys) { const r = await act('centerpiece', 'overlayKeyJob', { key: k, job: '' }); if (!r) break; o = r; } }
        else { const r = await act('centerpiece', 'overlayKeyJob', { key: +value, job: job.id, move: true }); if (r) o = r; }
        keyMsg = '';
      } catch (e) { keyMsg = (e && e.message) || 'The keyboard did not take the change.'; }
      draw(); refresh();
    };
    return [row('L1 keys',
      h('span.cpOvHint.cpOvWide', null, 'What each key does while L1 is held. Changes are saved on the keyboard; a key can do one thing, so picking a key that already has a job replaces it.'),
      ...kj.jobs.map((j) => h('label.cpKeyJob', null, h('span', null, j.name),
        h('select', { 'aria-label': j.name + ': key', onchange: (e) => pick(j, e.target.value) },
          h('option', { value: '', selected: !j.keys.length }, j.keys.length ? 'Not on a key (clear)' : 'Not on a key'),
          ...kj.keys.filter((k) => k.free).map((k) => h('option', { value: k.key, selected: j.keys[0] === k.key },
            k.name + (taken[k.key] && taken[k.key] !== j.name ? '  (now ' + taken[k.key] + ')' : k.now ? '  (now ' + k.now + ')' : '')))),
        j.keys.length > 1 ? h('span.cpOvHint', null, 'also on ' + j.keys.slice(1).map((k) => (kj.keys[k] || {}).name).join(', ')) : '')),
      keyMsg ? h('span.cpOvHint.cpOvWide', null, keyMsg) : '')];
  };
  // One style for every legend the app draws (UK, or around plugins): the picture above shows it; Layer 1 shows it with L1 held
  const legendStyle = () => {
    const st = o.legendStyle, ch = o.styleChoices;
    if (!st || !ch || !o.legends) return [];
    const set = (part) => send({ legendStyle: { ...st, ...part } });
    const swatch = (c, on, tap, label) => h('button.cpSwatch' + (on ? '.on' : '') + (c ? '' : '.cpSwatchNone'), { style: c ? { background: c } : {}, onclick: tap, 'aria-label': label, title: label });
    return [
      row('Legend font', ...ch.fonts.map((f) => h('button.fmBox.small' + (st.font === f ? '.on' : ''), { onclick: () => set({ font: f }), style: { fontFamily: f } }, f))),
      row('Size', ...ch.sizes.map((n) => box(n + '%', st.size === n, () => set({ size: n })))),
      row('Weight', ...ch.weights.map((w) => box(CP_LEGEND_WEIGHTS[w] || w, st.weight === w, () => set({ weight: w })))),
      row('Colour', swatch('', st.colour === '', () => set({ colour: '' }), 'Theme text colour'), h('span.cpOvHint', null, 'Theme'),
        ...CP_LEGEND_COLOURS.map((c) => swatch(c, st.colour === c, () => set({ colour: c }), c))),
      row('Edge', ...ch.effects.map((e) => box(CP_LEGEND_EFFECTS[e] || e, st.effect === e, () => set({ effect: e })))),
      row('Layer 1 keys', swatch('', st.layer1 === '', () => set({ layer1: '' }), 'Same colour'), h('span.cpOvHint', null, 'Same'),
        ...CP_LEGEND_COLOURS.map((c) => swatch(c, st.layer1 === c, () => set({ layer1: c }), c)),
        box(previewLayer ? 'Showing layer 1' : 'Show layer 1', !!previewLayer, () => { previewLayer = previewLayer ? 0 : 1; draw(); refresh(); }),
        previewLayer ? h('span.cpOvHint.cpOvWide', null, 'F keys and \\ are left blank here: while L1 is held the keyboard draws those itself.') : '')];
  };
  const send0 = async (action, args) => { const r = await act('centerpiece', action, args); if (r) { o = r; draw(); } refresh(); };

  draw();
  refresh();
  // Live picture while the sheet is open (only drawn on request)
  const tick = setInterval(() => {
    if (!board.isConnected) { clearInterval(tick); return; }
    if (dragging) return;
    const now = cpNow() && cpNow().overlay;
    if (now && !pending && JSON.stringify(now) !== JSON.stringify(o)) { o = now; draw(); }
    refresh();
  }, 3000);
}

async function cpPreview(id, video, hero, still) {
  for (let i = 0; i < 400; i++) {
    let r;
    try { r = (await api('do', { service: 'centerpiece', action: 'preview', args: { mp4: playsMp4, av1: playsAv1 } })).result; } catch (e) { return; }
    if (still() !== id || !r || r.missing) return;
    if (r.src) {
      video.src = r.src.startsWith('/') ? API.replace(/\/api$/, '') + r.src : r.src;
      hero.prepend(video);
      video.play().catch(() => {});
      return;
    }
    await new Promise((done) => setTimeout(done, 2000));
  }
}

// Skin Studio skins, drawn live. Centerpiece Companion's Skin Studio makes .pak skins from project files it ships with;
// when the skin on show is one of those, the companion hands over the project and Studio's own renderer (read from the
// copy of Centerpiece Companion on this PC), and the preview draws it full size and moving. Tapping it splashes, like a
// key press does on the keyboard. Nothing here talks to the keyboard.
const CP_STUDIO = () => API.replace(/\/api$/, '') + '/media/studio';
const CP_STUDIO_JS = ['model.js', 'space-effects.js', 'collection-v2-effects.js', 'games.js', 'collection-effects.js', 'motion.js', 'render.js'];
let cpStudioJs = null;
const cpStudioSkins = new Map(); // project id -> promise of the project, images ready
function cpStudioGet(query, how) {
  return fetch(CP_STUDIO() + '?' + query, { headers: { 'X-Key': window.CC_KEY || '' } }).then((r) => { if (!r.ok) throw Error('missing'); return r[how](); });
}
function cpStudioReady() {
  if (window.StudioRender) return Promise.resolve();
  if (!cpStudioJs) cpStudioJs = (async () => {
    for (const f of CP_STUDIO_JS) {
      const code = await cpStudioGet('js=' + f, 'text');
      const s = document.createElement('script');
      s.textContent = code;
      document.head.append(s);
    }
    if (!window.StudioRender || !window.StudioModel) throw Error('renderer');
  })().catch((e) => { cpStudioJs = null; throw e; });
  return cpStudioJs;
}
function cpStudioSkin(id) {
  if (!cpStudioSkins.has(id)) {
    const p = cpStudioReady().then(() => cpStudioGet('skin=' + encodeURIComponent(id), 'json')).then(async (raw) => {
      const project = window.StudioModel.validate(raw);
      await window.StudioRender.prepareImages(project);
      return project;
    });
    p.catch(() => cpStudioSkins.delete(id));
    if (cpStudioSkins.size > 3) cpStudioSkins.delete(cpStudioSkins.keys().next().value);
    cpStudioSkins.set(id, p);
  }
  return cpStudioSkins.get(id);
}

// Starts drawing project <id> in the hero; returns a stop function.
function cpStudioLive(id, hero, still) {
  let stopped = false, frame = 0;
  const canvas = h('canvas.cpVideo.cpLive', { width: 1920, height: 550, 'aria-hidden': 'true' });
  const stop = () => { stopped = true; cancelAnimationFrame(frame); canvas.remove(); };
  cpStudioSkin(id).then((project) => {
    if (stopped || still() !== id) return;
    const R = window.StudioRender, ctx = canvas.getContext('2d');
    const duration = project.duration > 0 ? project.duration : 60, fps = Math.min(24, project.fps || 24); // 24 a second: smooth, and light on the PC
    let clock = 0, last = 0, painted = 0, seq = 0, down = null, lastTap = 0, cost = 0, slow = 0;
    const events = [];
    // Every press is replayed each frame for as long as its reactions last (up to 30 seconds on the koi pond), so a run
    // of taps used to pile up until a frame took 50+ ms and iCUE's widget browser gave up. Now: taps closer than a
    // third of a second are ignored, only the last few presses are kept, and a frame that takes long makes the next wait.
    const MAX_PRESSES = 3, GAP = 350;
    const longest = Math.max(3, ...project.rules.map((r) => (Number(r.duration) || 0) + (Number(r.delay) || 0)));
    const uses = new Set(project.rules.map((r) => r.trigger));
    const at = () => clock % duration;
    const opts = () => ({ rules: project.rules, motionTime: clock, duration, loop: true, toggleBase: {}, gameTime: clock,
      gameEvents: events.map((e) => ({ ...e, time: e.clock })) });
    const live = () => events.map((e) => ({ ...e, time: at() - (clock - e.clock) }));
    const press = (type, ev) => {
      const box = canvas.getBoundingClientRect();
      // The canvas fills the hero as a cover picture: work back from the tap to the skin's own 1920 x 550 points
      const scale = Math.max(box.width / 1920, box.height / 550);
      const x = Math.max(0, Math.min(1920, 960 + (ev.clientX - box.left - box.width / 2) / scale));
      const y = Math.max(0, Math.min(550, 275 + (ev.clientY - box.top - box.height / 2) / scale));
      let origins;
      try { origins = R.captureMotionOrigins(project, at(), live(), opts()); } catch (e) { origins = undefined; }
      events.push({ id: ++seq, type, key: 'KeyA', x, y, clock, timelineTime: at(), origins, strength: 1 });
      trim();
    };
    const trim = () => {
      // Keep the last few presses (each with its release), and nothing older than its longest reaction
      let downs = 0, from = 0;
      for (let i = events.length - 1; i >= 0; i--) if (events[i].type === 'keyDown' && ++downs > MAX_PRESSES) { from = i + 1; break; }
      while (from < events.length && events[from].type !== 'keyDown') from++;
      if (from) events.splice(0, from);
      while (events.length && clock - events[0].clock > longest) events.shift();
    };
    canvas.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      if (performance.now() - lastTap < GAP || cost > 60) return; // too soon, or still catching up
      lastTap = performance.now();
      down = ev;
      press('keyDown', ev);
      if (uses.has('pointer')) press('pointer', ev);
    });
    const release = (ev) => { if (down && (uses.has('keyUp') || project.rules.some((r) => r.effect === 'investigate'))) press('keyUp', ev); down = null; };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointerleave', release);
    canvas.addEventListener('pointercancel', release);
    let gone = 0;
    const tick = (now) => {
      if (stopped) return;
      // The tile was rebuilt (a page change, editing): this copy ends instead of waiting in the background
      if (!hero.isConnected) { if (!gone) gone = now; else if (now - gone > 2000) { stop(); return; } } else gone = 0;
      frame = requestAnimationFrame(tick);
      if (!canvas.isConnected || hero.offsetParent === null || document.hidden) { last = 0; return; }
      if (last) clock += Math.min(0.1, (now - last) / 1000);
      last = now;
      // A slow frame stretches the wait before the next, so the panel's page always has time to breathe
      if (now - painted < Math.max(1000 / fps - 2, cost * 2)) return;
      painted = now;
      if (events.length) trim();
      // Drawn at the size it shows on screen (as sharp as the panel can show, and far less work than 1920 x 550)
      const shown = Math.max(canvas.clientWidth, canvas.clientHeight * 1920 / 550) * (window.devicePixelRatio || 1);
      const want = Math.max(320, Math.min(1920, Math.round(shown)));
      if (Math.abs(canvas.width - want) > 8) { canvas.width = want; canvas.height = Math.round(want * 550 / 1920); }
      const began = performance.now();
      try { ctx.setTransform(canvas.width / 1920, 0, 0, canvas.height / 550, 0, 0); R.draw(ctx, project, at(), live(), opts()); }
      catch (e) { stop(); return; } // a skin this renderer cannot draw: the keyboard's picture shows instead
      cost = cost * 0.7 + (performance.now() - began) * 0.3;
      // Still too heavy for this PC after letting go of the reactions: back to the still picture rather than risk the panel
      if (cost > 60) { if (events.length) events.splice(0, events.length - 1); if (++slow > 48) stop(); } else slow = 0;
    };
    hero.prepend(canvas);
    frame = requestAnimationFrame(tick);
  }).catch(() => {});
  return stop;
}

// Sizes: the tile fits what it shows to its space. Under 4 high the big preview and slot names go;
// under 6 wide the slot strip goes. "Show as" picks less to show: just the keyboard, or just the row of skins.
const cpSizeClasses = (node, spot) => {
  node.classList.toggle('short', spot.h < 4);
  node.classList.toggle('low', spot.h < 3);
  node.classList.toggle('narrow', spot.w < 6);
  node.classList.toggle('tiny', spot.w < 4 || spot.h < 2);
  // Under 8 wide the "Slot 2 · Skin" line beside the name goes, so the name stays whole ("Finalmouse Sl..." before).
  node.classList.toggle('noStatus', spot.w < 8);
  node.classList.toggle('cramped', spot.w < 5); // under 5 wide even the legends button gives way
  // Very wide and only 4 or 5 high: the preview keeps the keyboard's own shape beside the slots, instead of a thin
  // band that zoomed into the middle of the skin.
  node.classList.toggle('cpWide', spot.h >= 4 && spot.w >= spot.h * 5);
};

TYPES.centerpiece = {
  fields: [['label', 'Title', 'text'], ['style', 'Show as', 'select', () => [['', 'Keyboard and mouse'], ['keyboard', 'Just the keyboard'], ['strip', 'Just the row of skins']]],
    ['popLowBattery', 'Pop-up when the mouse battery is low', 'check', null, (t) => !t.style], ['popCharged', 'Pop-up when the mouse is charged', 'check', null, (t) => !t.style]],
  build(t, node, spot) {
    const style = t.style || '';
    const title = h('b'), status = h('span.sub');
    const worded = (b, word) => { b.dataset.word = word; return b; }; // shown beside the icon on big tiles
    const hero = h('div.cpHero'), heroName = h('span.cpHeroName'), msg = h('div.cpTileMsg');
    const strip = h('div.cpStrip');
    const mouseText = h('span'), mouseRow = h('button.cpMouseRow', { onclick: cpMouse }, icon('mouse'), mouseText);
    const video = h('video.cpVideo', { loop: true, autoplay: true, playsInline: true, preload: 'auto', disablePictureInPicture: true, 'aria-hidden': 'true' });
    video.muted = true;
    video.addEventListener('error', () => { video.remove(); holdBackdrop(video, false); });
    video.addEventListener('playing', () => holdBackdrop(video, node.offsetParent !== null));
    video.addEventListener('pause', () => holdBackdrop(video, false));
    node.classList.add('centerpiece');
    node.classList.toggle('stripOnly', style === 'strip');
    cpSizeClasses(node, spot);
    hero.append(heroName);
    let cpLegendsNow;
    const legendsBtn = cpLegendsButton(() => { if (typeof cpLegendsNow === 'boolean') cpLegendsSet(!cpLegendsNow); });
    legendsBtn.hidden = true;
    legendsBtn.classList.add('cpLegendsBtn');
    worded(legendsBtn, 'Legends');
    // Under 6 wide only the first buttons fit beside the name (they ran past the edge at 4x3): the rest (marked cpMore)
    // stay on the wider sizes. The legends button keeps showing down to 5 wide, as it shows whether legends are on;
    // under 5 wide it goes too. Mouse settings (or key actuation without the mouse) and Skins always show.
    const more = (b) => { b.classList.add('cpMore'); return b; };
    const keysBtn = worded(press('gauge', 'Key actuation', cpKeys), 'Keys');
    const wide = node.classList.contains('cpWide') && style !== 'strip';
    // On the picture of the skin: the overlay's own switch, and the keyboard's profiles. The profiles are read from the keyboard
    // only when asked for, by the tap on Profiles.
    const overlayKey = h('button.chip.cpQuick', { onclick: (e) => { e.stopPropagation(); const o = (cpNow() || {}).overlay; act('centerpiece', 'overlaySet', { on: !(o && o.on) }); } }, 'Overlay');
    const profileKeys = h('div.cpChips.cpQuickProfiles');
    const quickRow = style !== 'strip' && spot.w >= 6 && spot.h >= 4 ? h('div.cpQuickRow.noSwipe', { onclick: (e) => e.stopPropagation() }, overlayKey, profileKeys) : null;
    // With the room for it, a row of controls: the keyboard's screen, overlay and profiles, and beside them the mouse with all it can change here.
    const roomyTile = style !== 'strip' && !wide && spot.w >= 8 && spot.h >= 6;
    const glow = roomyTile && fader({ ...cpBrightSource, across: true }), power = h('p.sub.cpPower');
    const mouseBox = roomyTile && style === '' && spot.w >= 14 ? h('div.cpDeckMouse') : null;
    const drawMouse = mouseBox && TYPES.fmmouse.build({ type: 'fmmouse' }, mouseBox, { w: Math.floor(spot.w / 2), h: 3 });
    const deck = roomyTile ? h('div.cpDeck', null, h('div.cpDeckKeys', null, glow.node, quickRow, power), mouseBox) : null;
    node.classList.toggle('cpWords', roomyTile && spot.w >= 16);
    if (quickRow && !deck) hero.append(quickRow);
    let quickKey = '';
    const drawQuick = (c) => {
      const k = c && c.plugged ? JSON.stringify([c.overlay && !!c.overlay.on, c.tuning && [c.tuning.profile, c.tuning.profiles]]) : '';
      quickRow.hidden = !k;
      overlayKey.hidden = !k || !c.overlay;
      profileKeys.hidden = !k;
      if (k === quickKey) return;
      quickKey = k;
      if (!k) return;
      overlayKey.classList.toggle('on', !!(c.overlay && c.overlay.on));
      setText(overlayKey, 'Overlay ' + (c.overlay && c.overlay.on ? 'on' : 'off'));
      const slow = async (button, action, args) => { profileKeys.classList.add('busy'); await act('centerpiece', action, args); profileKeys.classList.remove('busy'); };
      const list = (c.tuning && c.tuning.profiles) || [];
      profileKeys.replaceChildren(...(!c.tuning ? [h('button.chip', { title: 'Read the keyboard\'s profiles', onclick: (e) => slow(e.currentTarget, 'readKeys') }, 'Profiles')]
        : list.length < 2 ? [] : list.map((p) => h('button.chip' + (p.n === c.tuning.profile ? '.on' : ''), { title: p.name || 'Profile ' + p.n, 'aria-label': 'Keyboard profile ' + p.n + (p.name ? ', ' + p.name : ''),
          onclick: (e) => { if (p.n !== cpNow().tuning.profile) slow(e.currentTarget, 'keysProfile', { value: p.n }); } }, spot.w >= 12 && p.name ? p.name : 'P' + p.n))));
    };
    node.append(...[
      h('div.top', null, ...[icon('keyboard'), title, status,
        style === '' ? worded(press('mouse', 'Mouse settings', cpMouse), 'Mouse') : null, style === '' ? more(keysBtn) : keysBtn, more(worded(press('screen', 'Keyboard overlay', cpOverlay), 'Overlay')), legendsBtn, worded(press('layers', 'Skins', cpSkins), 'Skins'),
        typeof wpSetFrom === 'function' ? more(worded(press('picture', 'Wallpaper Engine', () => wpSetFrom({ to: 'cp' })), 'Wallpapers')) : null].filter(Boolean)),
      wide ? h('div.cpWideBody', null, hero, strip) : null,
      style === 'strip' || wide ? null : hero, wide ? null : strip, deck, style === '' && !mouseBox ? mouseRow : null, msg].filter(Boolean));
    let shown = '', moving = '', drawing = '', stopDrawing = null, videoHeld = false;
    return (d) => {
      const c = cpNow(d);
      cpLegendsNow = cpLegendsOn(d);
      legendsBtn.hidden = typeof cpLegendsNow !== 'boolean'; // only while the overlay is on: the Keyboard overlay button turns it on
      cpLegendsShow(legendsBtn, cpLegendsNow);
      // "Finalmouse" only where the mouse shows too: the keyboard-only and skin-row tiles are the Centerpiece's
      setText(title, t.label || (style === 'keyboard' || style === 'strip' ? 'Centerpiece' : 'Finalmouse'));
      mouseRow.hidden = !c || !c.mouse;
      setText(mouseText, c && c.mouseNow ? cpMouseLine(c.mouseNow) : 'Mouse: tap to see its settings');
      if (quickRow) drawQuick(c);
      if (deck) {
        deck.hidden = !c || !c.plugged && !c.mouse;
        deck.firstChild.hidden = !c || !c.plugged;
        glow.update(d);
        setText(power, c && c.plugged ? cpPower(c) : '');
        // A mouse tile on the same page already shows it
        if (mouseBox) { mouseBox.hidden = !c || !c.mouse || !!(node.parentNode && node.parentNode.querySelector(':scope > .fmTileMouse')); if (!mouseBox.hidden) drawMouse(d); }
      }
      node.classList.toggle('missing', !c || !c.plugged);
      if (c && c.slots) cpAsked = false; // it knows the keyboard: if that is ever forgotten (a companion restart), read it once more
      else if (c && c.plugged && !c.doing && !cpAsked) { cpAsked = true; act('centerpiece', 'refresh'); }
      // A video skin on show moves in the preview while this page is on screen
      const now0 = c && c.slots && c.slots.find((s) => s.slot === c.active);
      const roomy = style !== 'strip' && !node.classList.contains('short') && now0 && !now0.empty;
      const studioHere = roomy && now0.ext === 'pak' && c.studio && c.studio[now0.slot];
      const want = roomy && ['mp4', 'mov', 'avi'].includes(now0.ext) ? now0.id : '';
      if (want !== moving) {
        moving = want;
        video.remove(); video.removeAttribute('src');
        if (want) cpPreview(want, video, hero, () => moving);
      }
      // In the editor a Studio skin is drawn live (taps make it react). Not inside iCUE: drawn live there it crashed
      // iCUE (2.36.0-2.36.1), and as a looping video it made the panel flicker (2.37.0), so the panel shows the
      // full-size picture the companion draws of it.
      const studio = !inWidget && studioHere || '';
      if (studio !== drawing) {
        drawing = studio;
        if (stopDrawing) stopDrawing();
        stopDrawing = studio ? cpStudioLive(studio, hero, () => drawing) : null;
      }
      // Whether the tile is on screen is a layout read, so it is only asked while a video skin is in the tile (most of the
      // time there is none, and this ran on every update).
      if (video.isConnected) {
        const seen = node.offsetParent !== null;
        if (!seen) video.pause(); else if (video.paused) video.play().catch(() => {});
        // While the skin moves here, the panel's background video holds still (two videos at once made the page flicker)
        holdBackdrop(video, !video.paused && seen);
      } else if (videoHeld) holdBackdrop(video, false);
      videoHeld = video.isConnected && !video.paused;
      const key = JSON.stringify(c ? [c.plugged, c.slots, c.active, c.switching, c.doing, Math.round((c.sent / (c.size || 1)) * 50), c.error, c.note] : null);
      if (key === shown) return;
      shown = key;
      if (!c || !c.plugged) {
        const failed = c && c.error && c.plugged === undefined;
        setText(status, !c ? 'Loading' : failed ? 'Could not be read' : 'Not plugged in');
        heroName.textContent = !c ? 'Loading' : failed ? c.error : 'Plug in the Centerpiece keyboard';
        cpPic('', hero); strip.replaceChildren(); msg.replaceChildren();
        return;
      }
      const slots = c.slots || [], now = slots.find((s) => s.slot === c.active);
      setText(status, c.doing ? cpBusyText(c) : now ? 'Slot ' + now.slot + ' · ' + cpKind(now.ext) : '');
      heroName.textContent = now ? now.name : c.doing ? 'Reading the keyboard...' : 'Tap Skins to see what is on the keyboard';
      cpPic(now ? 'thumb=' + now.id + (now.big ? '&big=1' : '') : '', hero);
      // An interactive .pak skin the keyboard has no picture of yet: a placeholder, not an empty box
      hero.classList.toggle('cpPak', !!now && now.ext === 'pak' && now.pic === false);
      strip.replaceChildren(...slots.map((s) => {
        const on = s.slot === c.active;
        return h('button.cpSlot' + (on ? '.on' : '') + (s.empty ? '.empty' : ''), { disabled: s.empty || !!c.doing, 'aria-label': 'Show ' + (s.empty ? 'slot ' + s.slot : s.name),
          onclick: () => { if (!on) cpSelect(cpNow(), s.slot); } },
        cpFace('', s, s.empty ? '' : 'thumb=' + s.id), h('span.cpSlotName', null, s.empty ? 'Empty' : s.name));
      }));
      msg.replaceChildren(c.error || c.doing ? cpStatus(c) : '');
    };
  }
};

// Just a Finalmouse mouse, for anyone without the keyboard. It reads the mouse once when it first shows and then every
// ten minutes (for the battery); it never changes anything itself. Tapping it opens the mouse settings.
let fmAskedAt = 0, fmFailed = false; // fmFailed: the mouse did not answer the last read (asleep, or out of reach)
function fmRead(c) {
  if (!c || !c.mouse || !(c.mice || []).length || Date.now() - fmAskedAt < 10 * 60 * 1000) return;
  fmAskedAt = Date.now();
  api('do', { service: 'centerpiece', action: 'readMouse', args: { which: c.mice[0] } }).then(() => { fmFailed = false; }, () => { fmFailed = true; });
}
// The mouse the shown settings came from.
const fmWhich = (m) => (/ulx/i.test((m && m.family) || '') ? 'ulx' : 'slx');

// One pop-up when the mouse drops to 20%, and again only after it has been above 30%. It uses the reading the tile already
// has: nothing extra is asked of the mouse.
SOUND_KINDS.push(['fmmouse', 'Mouse battery low', 'Centerpiece and Finalmouse']);
SOUND_DEFAULTS.fmmouse = SOUND_SUGGEST.fmmouse = 'lowbatt';
ALERT_NAMES.fmmouse = 'Mouse';
// "Charged" comes once each time it is put on its cable.
SOUND_KINDS.push(['fmcharged', 'Mouse charged', 'Centerpiece and Finalmouse']);
SOUND_DEFAULTS.fmcharged = SOUND_SUGGEST.fmcharged = 'chime';
const fmLow = new Set(), fmFull = new Set();
function checkFmMouse() {
  const tiles = [...tilesOfType('fmmouse'), ...tilesOfType('centerpiece').filter((t) => !t.style)];
  if (tiles.some((t) => t.popLowBattery || t.popCharged)) fmRead(cpNow());
  const m = tiles.length && (cpNow() || {}).mouseNow;
  if (!m || m.battery == null) return;
  if (!m.charging) fmFull.delete(m.family);
  else if (m.battery >= 100 && !fmFull.has(m.family) && tiles.some((t) => t.popCharged)) {
    fmFull.add(m.family);
    devAlert({ kind: 'fmmouse', mark: '🖱️', word: 'CHARGED', line: m.family, sub: 'You can unplug it', color: '#2fa36b', tap: () => cpMouse() });
    alertSound('fmcharged', m.family + ':' + Date.now(), '', m.family + ' is charged');
  }
  if (m.battery > 30) fmLow.delete(m.family);
  else if (m.battery <= 20 && !m.charging && !fmLow.has(m.family)) {
    if (!tiles.some((t) => t.popLowBattery)) return; // switched on later, it still tells
    fmLow.add(m.family);
    devAlert({ kind: 'fmmouse', mark: '🖱️', word: 'LOW BATTERY', line: m.family, sub: m.battery + '% left', color: '#e0a100', tap: () => cpMouse() });
    alertSound('fmmouse', m.family + ':' + Date.now(), '', m.family + ' at ' + m.battery + '%');
  }
}
setInterval(() => { try { if (S.config && S.online) checkFmMouse(); } catch (e) { console.error(e); } }, 5000);

TYPES.fmmouse = {
  fields: [['label', 'Title', 'text'], ['style', 'Show as', 'select', () => [['', 'A card'], ['line', 'One line'], ['button', 'A button']]], ['popLowBattery', 'Pop-up when the battery is low', 'check'], ['popCharged', 'Pop-up when it is charged', 'check']],
  build(t, node, spot) {
    const style = t.style || '';
    node.classList.add('fmTileMouse', 'fmStyle-' + (style || 'card'));
    cpSizeClasses(node, spot);
    const title = h('b'), sub = h('span.sub');
    const art = h('div.fmTileArt', { innerHTML: CP_MOUSE_SVG });
    const cell = h('i'), level = h('span'), battery = h('div.fmTileBattery', null, h('div.fmTileCell', null, cell), level);
    const stats = h('div.fmTileStats'), line = h('span.fmTileLine');
    // A line tile two or more rows high lets its settings run onto a second line instead of cutting them short.
    node.classList.toggle('fmTwoLines', style === 'line' && spot.h >= 2);
    // The stat cards: as many columns as fit the space beside the battery (and the mouse picture, on taller tiles),
    // then balanced so no card sits alone on a row (BHOP was left on its own at 6x3). Only the rows that fit are
    // shown, first cards first; the rest are in the mouse settings.
    const statRoom = spot.w * CELL - 40 - (spot.w < 4 ? 0 : 40) - (spot.h < 4 || spot.w < 6 ? 0 : (spot.h * CELL - 80) * 0.625 + 14);
    const statCols = Math.max(1, Math.floor((statRoom + 8) / 108));
    const fitStats = (cards) => {
      const shown = cards.slice(0, statCols * (spot.h < 3 ? 1 : Math.floor((spot.h * CELL - 88) / 70)));
      const cols = Math.ceil(shown.length / Math.ceil(shown.length / statCols || 1)) || 1;
      stats.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
      return shown;
    };
    node.setAttribute('role', 'button');
    node.addEventListener('click', (e) => { if (!e.target.closest('button, .fmPick')) cpMouse(); });
    // Changing a setting here: a tap on that figure swaps the figures for its choices, a second picks one.
    let picking = '', saving = false, draw = () => {};
    const open = (what) => { picking = picking === what ? '' : what; draw(); };
    const choose = async (what, value, same) => {
      if (saving) return;
      if (same) { picking = ''; draw(); return; }
      saving = true;
      stats.classList.add('busy');
      await act('centerpiece', 'setMouse', { which: fmWhich((cpNow() || {}).mouseNow), what, value });
      saving = false;
      stats.classList.remove('busy');
      picking = '';
      draw();
    };
    // Each: its name, and its choices as [value, words, on now].
    const PICKS = {
      dpi: ['DPI', (m) => [...new Set([400, 800, 1600, 3200, 6400, m.dpi])].filter(Boolean).sort((a, b) => a - b).map((v) => [v, String(v), m.dpi === v])],
      lod: ['Lift-off', (m) => cpLods(m).map((v) => [v, v + ' mm', cpLod(m) === v])],
      polling: ['Polling', (m) => [500, 1000, 2000, 4000, 8000].map((v) => [v, v + ' Hz', m.polling === v])],
      motionSync: ['Motion sync', (m) => [[1, 'On', m.motionSync === 1], [0, 'Off', m.motionSync === 0]]],
      bhop: ['Bhop', (m) => CP_BHOP.map((l, v) => [v, l, m.bhop === v])],
      profile: ['Profile', (m) => (m.profiles || []).map((p) => [p.index, p.name || 'Profile ' + (p.index + 1), p.active])]
    };
    const choices = (m) => {
      const [name, options] = PICKS[picking], list = options(m);
      return [h('div.fmPick', null, h('div.fmPickTop', null, h('span', null, name)), ...list.map(([v, label, on]) => h('button.chip' + (on ? '.on' : ''), { onclick: () => choose(picking, v, on) }, label)),
        h('button.chip', { 'aria-label': 'Back', onclick: () => open('') }, icon('close')))];
    };
    if (style === 'button') node.append(icon('mouse'), title, sub);
    else if (style === 'line') node.append(icon('mouse'), title, line);
    else node.append(h('div.top', null, icon('mouse'), title, sub, press('settings', 'Mouse settings', cpMouse)), h('div.fmTileBody', null, art, battery, stats));
    if (!style) { sub.setAttribute('role', 'button'); sub.addEventListener('click', (e) => { const m = (cpNow() || {}).mouseNow; if (m && sub.classList.contains('fmProfiles')) { e.stopPropagation(); open('profile'); } }); }
    let shown = '';
    const update = (d) => {
      const c = cpNow(d);
      fmRead(c);
      const m = c && c.mouseNow;
      setText(title, t.label || (m ? m.family : 'Finalmouse'));
      node.classList.toggle('missing', !c || !c.mouse);
      draw = () => { shown = ''; update(S.data); };
      // It did not answer the last time it was asked: the figures are from before, and say from when.
      const old = m && fmFailed && !(c.mouseAt > fmAskedAt) ? (c.mouseAt ? 'Last read ' + new Date(c.mouseAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Not answering') : '';
      node.classList.toggle('old', !!old);
      const lost = !c ? 'Loading' : c.error && !c.mice ? 'The mouse could not be read' : !c.mouse ? 'No Finalmouse plugged in' : '';
      const key = JSON.stringify([lost, m, picking, !m && fmFailed, old]);
      if (key === shown) return;
      shown = key;
      if (lost) { setText(sub, lost); setText(line, lost); stats.replaceChildren(); level.textContent = ''; cell.style.height = '0%'; return; }
      if (!m) {
        setText(sub, fmFailed ? 'The mouse did not answer' : 'Reading the mouse...');
        setText(line, fmFailed ? 'The mouse did not answer. Click it, then tap here' : 'Tap to see its settings');
        stats.replaceChildren(...(fmFailed && !style ? [h('p.problem', null, 'It may be asleep. Click it, then tap here to read it.')] : []));
        return;
      }
      const active = (m.profiles || []).find((p) => p.active);
      sub.classList.toggle('fmProfiles', !old && !style && (m.profiles || []).length > 1); // tap it to change profile
      setText(sub, old || (style === 'button' ? (m.battery != null ? (m.charging ? '⚡ ' : '') + m.battery + '%' : m.asleep ? 'Asleep' : 'Settings') : active ? active.name : m.firmware || ''));
      // The name is already the title beside it (it showed twice), so the line starts with the settings; a title of
      // the tile's own keeps the mouse's name in the line.
      setText(line, [t.label ? m.family : '', cpMouseLine(Object.assign({}, m, { family: '' })), active ? active.name : '', old].filter(Boolean).join(' · '));
      const b = m.battery != null ? m.battery : 0;
      cell.style.height = b + '%';
      cell.classList.toggle('low', b <= 20 && !m.charging);
      level.textContent = m.battery != null ? (m.charging ? '⚡' : '') + m.battery + '%' : m.asleep ? 'Asleep' : '';
      // A figure with choices is a button that opens them in place; the rest open the mouse settings, as the whole tile does.
      const stat = (label, value, what) => (value == null || value === '' ? null : h((what ? 'button' : 'div') + '.fmTileStat', what ? { onclick: () => (what === 'clicks' ? cpMouse('clicks') : open(what)), 'aria-label': 'Change ' + label } : null, h('span', null, label), h('b', null, String(value))));
      if (picking && !style) { stats.style.gridTemplateColumns = 'minmax(0, 1fr)'; stats.replaceChildren(...choices(m)); return; }
      const click = m.clicks && (m.clicks.l || m.clicks.r);
      stats.replaceChildren(...fitStats([
        stat('DPI', m.dpi, 'dpi'),
        stat('LOD', m.lod != null ? m.lod + ' mm' : null, 'lod'),
        m.polling ? stat('Polling', m.polling + ' Hz', 'polling') : null,
        click ? stat('Clicks', click.mode === 'mechanical' ? 'Mechanical' : click.mode === 'ultraclick' ? 'Ultraclick' : (click.depth != null ? click.depth.toFixed(2) + ' mm' : 'Analog'), 'clicks') : null,
        stat('Bhop', CP_BHOP[m.bhop] || null, 'bhop'),
        m.motionSync != null ? stat('Motion', m.motionSync ? 'On' : 'Off', 'motionSync') : null,
        stat('Signal', m.asleep ? 'Asleep' : m.signal)
      ].filter(Boolean)));
    };
    return update;
  }
};

// Keyboard legends on or off from the panel: the same overlaySet { legends } as the overlay sheet and Ctrl+Alt+F11, so all
// three agree. Off is Hidden; on brings back the last choice (Keyboard's own or UK), which the companion keeps (uk is untouched).
// Undefined (not a switch) while the overlay is off or the keyboard is unplugged.
const cpLegendsOn = (d) => { const c = cpNow(d), o = c && c.plugged && c.overlay; return o && o.on ? !!o.legends : undefined; };
const cpLegendsSet = (on) => act('centerpiece', 'overlaySet', { legends: on });
// What a tap does instead while the overlay is off: turn it on (the companion says why if it can't, e.g. Companion running)
const cpLegendsOffer = (d) => { const c = cpNow(d); return c && c.plugged && c.overlay && !c.overlay.on ? ['Overlay off · tap', () => act('centerpiece', 'overlaySet', { on: true })] : null; };
// The legends button on the Centerpiece tile and the top bar part: an "A" keycap glyph (legends), filled with the accent
// while on (the icon then takes --ink, as every on button does, so it stays readable under each theme).
const cpLegendsButton = (tap) => { const b = press('legends', 'Keyboard legends: on/off', tap); b.title = 'Keyboard legends: on/off'; return b; };
const cpLegendsShow = (b, on) => {
  b.classList.toggle('on', on === true);
  if (typeof on === 'boolean') b.setAttribute('aria-pressed', String(on)); else b.removeAttribute('aria-pressed'); // overlay off: a tap offers to turn it on
  b.title = typeof on === 'boolean' ? 'Keyboard legends: ' + (on ? 'on' : 'off') : 'Keyboard legends: on/off';
};
TOGGLES.cpLegends = ['Keyboard legends', 'legends', 'legends', cpLegendsOn, cpLegendsSet, () => cpOverlay(), cpLegendsOffer];

barPart('cpLegends', { label: 'Keyboard legends: on or off', group: 'Centerpiece and Finalmouse', icon: 'keyboard', cells: 3,
  render(node) {
    const text = h('span.bpText');
    let on;
    const button = cpLegendsButton(() => {
      if (typeof on === 'boolean') cpLegendsSet(!on);
      else { const o = cpLegendsOffer(S.data); if (o) o[1](); }
    });
    node.append(icon('keyboard'), text, button);
    return (d) => {
      on = cpLegendsOn(d);
      const c = cpNow(d);
      node.hidden = !c || !c.plugged || !c.overlay;
      setText(text, typeof on === 'boolean' ? (on ? 'Legends on' : 'Legends off') : 'Overlay off');
      cpLegendsShow(button, on);
    };
  } });

/* ---------- A set-up for a game: keyboard skin, key profile, mouse and lights, offered when that program comes to the front ---------- */

// Kept in S.config.setups: { id, app, name, skin: { id, name }, keys, bright, mouse, dpi, polling, look }, each part only when it was picked.
// Nothing changes until the card is tapped, and then only what differs. The same settings as the buttons on these pages use.
ALERT_NAMES.setup = 'Game set-ups';
const setups = () => (S.config && S.config.setups) || [];
const setupState = { app: '', at: 0, open: 0, seen: [] }; // seen: programs that came to the front, newest first, on this screen only
const setupFor = (app) => setups().find((s) => appName(s.app) === app);
keepService('foreground', () => setups().length > 0 || Date.now() - setupState.open < 60000);
keepService('centerpiece', () => Date.now() - setupState.open < 60000 || (!!setupFor(setupState.app) && Date.now() - setupState.at < 30000));
const setupLook = (id) => (typeof lightLooks === 'function' ? lightLooks() : []).find((l) => l.id === id);
const setupKeys = (c, n) => { const p = ((c.tuning || {}).profiles || []).find((x) => x.n === n); return (p && p.name) || 'Profile ' + n; };

// What would change, as { word, run }. A setting not read yet counts as different, and is read before it is written.
function setupDiff(s) {
  const c = cpNow() || {}, out = [], m = c.mouseNow && fmWhich(c.mouseNow) === s.mouse ? c.mouseNow : null;
  if (s.dpi && (c.mice || []).includes(s.mouse) && (!m || m.dpi !== s.dpi)) out.push({ word: s.dpi + ' DPI', run: () => act('centerpiece', 'setMouse', { which: s.mouse, what: 'dpi', value: s.dpi }) });
  if (s.polling && (c.mice || []).includes(s.mouse) && (!m || m.polling !== s.polling)) out.push({ word: s.polling + ' Hz', run: () => act('centerpiece', 'setMouse', { which: s.mouse, what: 'polling', value: s.polling }) });
  if (s.keys && c.plugged && (!c.tuning || c.tuning.profile !== s.keys)) out.push({ word: 'keys: ' + setupKeys(c, s.keys), run: async () => {
    const t = c.tuning || await act('centerpiece', 'readKeys');
    return t && t.profile === s.keys ? true : t ? act('centerpiece', 'keysProfile', { value: s.keys }) : undefined;
  } });
  if (s.bright != null && c.plugged && c.bright !== s.bright) out.push({ word: 'keyboard at ' + s.bright + '%', run: () => act('centerpiece', 'brightness', { value: s.bright }) });
  if (s.look && setupLook(s.look)) out.push({ word: 'lights: ' + setupLook(s.look).name, run: () => playLook(setupLook(s.look)) });
  if (s.skin && c.plugged && c.slots) {
    const slot = c.slots.find((x) => x.id === s.skin.id && !x.empty);
    if (!slot) out.push({ word: s.skin.name + ' is no longer on the keyboard', gone: true, run: () => true });
    else if (slot.slot !== c.active) out.push({ word: s.skin.name, run: () => act('centerpiece', 'select', { slot: slot.slot }) }); // last: it runs on by itself
  }
  return out;
}
async function setupUse(s) {
  const failed = [];
  for (const x of setupDiff(s)) if (await x.run() === undefined && !/^lights/.test(x.word)) failed.push(x.word);
  toast(failed.length ? 'Not changed: ' + failed.join(', ') + '.' : s.name + ' set-up is on.');
}
const SETUP_DAY_KEY = 'cc-setup-day';
function setupToday(id, mark) { // offered already today?
  const day = new Date().toDateString();
  let x = {};
  try { x = JSON.parse(localStorage.getItem(SETUP_DAY_KEY) || '{}'); } catch (e) { /* unreadable: starts again */ }
  if (x.day !== day) x = { day, ids: [] };
  if (mark && !x.ids.includes(id)) { x.ids.push(id); try { localStorage.setItem(SETUP_DAY_KEY, JSON.stringify(x)); } catch (e) { /* storage off */ } }
  return x.ids.includes(id);
}
function setupCard(s, diff) {
  if (alertMuted('setup')) return;
  const old = $('setupAlert');
  if (old) old.remove();
  const box = h('div.spAlert.small.noSwipe.devAlert', { id: 'setupAlert', style: { '--team': 'var(--accent)' } },
    h('button.saCard', { onclick: () => { close(); setupUse(s); } }, h('span.saFx', null, icon('keyboard')),
      h('div.saText', null, h('b.saWord', null, 'USE YOUR SET-UP?'), h('span.saLine', null, s.name), h('span.sub', null, diff.map((x) => x.word).join(', ')))));
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => box.remove(), 350); };
  alertControls(box, close, 'setup');
  $('stage').append(box);
  alertLater(box, close, 15000);
}
function checkSetups() {
  if (!inWidget || popout || !slotIsReal() || (!setups().length && Date.now() - setupState.open > 60000)) return;
  const f = unwatched(() => S.data.foreground), app = appName(f && f.app), now = Date.now();
  if (!app) return;
  if (app !== setupState.app) {
    setupState.app = app; setupState.at = now;
    setupState.seen = [{ app: f.app, name: f.name || f.app }, ...setupState.seen.filter((x) => appName(x.app) !== app)].slice(0, 8);
  }
  const s = setupFor(app);
  if (!s || S.editing || f.locked || now - setupState.at < 2000 || now - setupState.at > 30000 || setupToday(s.id)) return;
  if (!unwatched(cpNow)) return; // asked for now, here in a moment
  const diff = unwatched(() => setupDiff(s));
  if (!diff.some((x) => !x.gone)) return;
  setupToday(s.id, true);
  setupCard(s, diff);
}
setInterval(() => { if (S.config) safely(checkSetups); }, 2000);

const setupWords = (s) => [s.skin && s.skin.name, s.keys && 'keys: ' + setupKeys(cpNow() || {}, s.keys), s.bright != null && 'keyboard at ' + s.bright + '%', s.dpi && s.dpi + ' DPI', s.polling && s.polling + ' Hz', s.look && setupLook(s.look) && 'lights: ' + setupLook(s.look).name].filter(Boolean).join(', ');
function setupsSheet() {
  setupState.open = Date.now();
  return openSheet('Game set-ups', () => [
    { heading: 'Your set-ups', note: 'Offered for 15 seconds when the game comes to the front, once a day. Nothing changes until you tap' },
    ...setups().map((s) => ({ title: s.name, sub: setupWords(s), icon: 'keyboard', stay: true, tap: () => setupOne(s) })),
    { title: 'Save how it is now for a game', sub: 'Keyboard skin, key profile, mouse and a saved light look', icon: 'add', stay: true, tap: setupSave }
  ], true);
}
const setupOne = (s) => openSheet(s.name, () => [{ title: 'Use it now', sub: setupWords(s), icon: 'check', tap: () => setupUse(s) },
  { title: 'Delete', icon: 'trash', confirm: true, tap: () => { S.config.setups = setups().filter((x) => x.id !== s.id); save(); closeSheet(); setupsSheet(); } }], true);
async function setupSave() {
  setupState.open = Date.now();
  const pop = popup('Save how it is now'), body = pop.body;
  body.classList.add('hassAdd');
  body.append(h('p.sub', null, 'Reading the keyboard and the mouse...'));
  for (let i = 0; i < 12 && !(S.data.centerpiece && S.data.foreground); i++) await new Promise((ok) => setTimeout(ok, 250));
  const c = cpNow() || {}, which = (c.mice || [])[0], quiet = (action, args) => api('do', { service: 'centerpiece', action, args }).then((r) => r.result, () => null);
  const m = which ? await quiet('readMouse', { which }) || c.mouseNow : null, t = c.plugged ? await quiet('readKeys', {}) || c.tuning : null, glow = c.plugged ? await quiet('brightness', {}) : null;
  if (!body.isConnected) return;
  checkSetups(); // the program in front now is among those to pick from
  const skin = (c.slots || []).find((x) => x.slot === c.active && !x.empty), looks = typeof lightLooks === 'function' ? lightLooks() : [];
  const parts = [skin && ['Skin: ' + skin.name, { skin: { id: skin.id, name: skin.name } }], t && t.profile && ['Keys: ' + setupKeys({ tuning: t }, t.profile), { keys: t.profile }], glow && glow.bright != null && ['Keyboard at ' + glow.bright + '%', { bright: glow.bright }],
    m && m.dpi && [m.dpi + ' DPI', { mouse: which, dpi: m.dpi }], m && m.polling && [m.polling + ' Hz', { mouse: which, polling: m.polling }]].filter(Boolean);
  const on = new Set(parts);
  let app = null, look = '';
  const chip = (label, isOn, tap) => { const b = h('button' + (isOn() ? '.on' : ''), { onclick: () => { tap(); redraw(); } }, label); b.isOn = isOn; return b; };
  const redraw = () => body.querySelectorAll('.chips button').forEach((b) => b.classList.toggle('on', b.isOn()));
  const typed = h('input', { type: 'text', maxLength: 60, placeholder: 'Or type its program, such as cs2', 'aria-label': 'The game\'s program', autocomplete: 'off', spellcheck: false, oninput: () => { app = null; redraw(); } });
  const save1 = h('button.pill', { onclick: () => {
    const name = typed.value.trim(), who = app || (name && { app: name, name: name.replace(/\.exe$/i, '') });
    if (!who) return toast('Choose the game first.');
    if (!on.size && !look) return toast('Choose at least one thing to keep.');
    const s = Object.assign({ id: newId(), app: who.app, name: who.name }, ...[...on].map((x) => x[1]), look ? { look } : {});
    S.config.setups = [...setups().filter((x) => appName(x.app) !== appName(s.app)), s];
    save(); toast('Saved for ' + s.name + '.'); closeSheet(); setupsSheet();
  } }, 'Save');
  body.replaceChildren(h('b', null, 'For which game?'), setupState.seen.length ? h('div.chips', null, setupState.seen.map((x) => chip(x.name, () => app === x, () => { app = x; typed.value = ''; }))) : '', h('div.step', null, typed, save1),
    h('b', null, 'What to keep'), parts.length ? h('div.chips', null, parts.map((x) => chip(x[0], () => on.has(x), () => (on.has(x) ? on.delete(x) : on.add(x))))) : h('p.sub', null, 'The keyboard and the mouse did not answer. Wake them and open this again.'),
    ...(looks.length ? [h('b', null, 'Lights, as you saved them'), h('div.chips', null, looks.map((l) => chip(l.name, () => look === l.id, () => { look = look === l.id ? '' : l.id; })))] : []));
}
CONTROLS_EXTRA.push(['Keyboard screen brightness to...', 'centerpiece.brightness', { value: 50 }, 'level'],
  ...[1, 2, 3, 4, 5].map((slot) => ['Show the keyboard skin in slot ' + slot, 'centerpiece.select', { slot }]),
  ...[1, 2, 3].map((value) => ['Keyboard key profile ' + value, 'centerpiece.keysProfile', { value }]),
  ...[400, 800, 1600, 3200].map((value) => ['Mouse at ' + value + ' DPI', 'centerpiece.setMouse', { what: 'dpi', value }]));
menus.setups = ['Game set-ups', 'keyboard', setupsSheet];

// Its Add section, 'Centerpiece and Finalmouse', is listed in tiles.js (CATALOG_GROUPS).
CATALOG.push(
  ['Centerpiece and Finalmouse', 'Keyboard legends', 'keyboard', { type: 'toggle', what: 'cpLegends', w: 2, h: 2 }],
  ['Centerpiece and Finalmouse', 'Finalmouse keyboard and mouse', 'keyboard', { type: 'centerpiece', w: 8, h: 5, popLowBattery: true, popCharged: true }],
  ['Centerpiece and Finalmouse', 'Finalmouse (wide)', 'keyboard', { type: 'centerpiece', w: 14, h: 4, popLowBattery: true, popCharged: true }],
  ['Centerpiece and Finalmouse', 'Finalmouse (everything)', 'keyboard', { type: 'centerpiece', w: 16, h: 7, popLowBattery: true, popCharged: true }],
  ['Centerpiece and Finalmouse', 'Keyboard screen brightness', 'brightness', { type: 'fader', source: 'kbright', w: 2, h: 4 }],
  ['Centerpiece and Finalmouse', 'Centerpiece keyboard', 'keyboard', { type: 'centerpiece', style: 'keyboard', w: 6, h: 4 }],
  ['Centerpiece and Finalmouse', 'Centerpiece skin row', 'layers', { type: 'centerpiece', style: 'strip', w: 10, h: 2 }],
  ['Centerpiece and Finalmouse', 'Game set-ups', 'keyboard', { type: 'menu', what: 'setups', w: 2, h: 2 }],
  ['Centerpiece and Finalmouse', 'Finalmouse mouse', 'mouse', { type: 'fmmouse', w: 6, h: 3, popLowBattery: true, popCharged: true }],
  ['Centerpiece and Finalmouse', 'Finalmouse mouse (line)', 'mouse', { type: 'fmmouse', style: 'line', w: 8, h: 1, popLowBattery: true, popCharged: true }],
  ['Centerpiece and Finalmouse', 'Finalmouse mouse button', 'mouse', { type: 'fmmouse', style: 'button', w: 2, h: 2, popLowBattery: true, popCharged: true }]);

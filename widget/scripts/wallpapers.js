// ---------- Wallpaper Engine wallpapers: on the panel's background and the Centerpiece keyboard (companion\Wallpapers.cs) ----------
// Yours: what Steam and Wallpaper Engine keep on this PC (Wallpaper Engine itself never has to run).
// Workshop: browse and search with your own Steam Web API key; Get opens the item in Steam, which downloads it, and the
// panel offers to apply it when it arrives. Nothing is downloaded or shared by this app.
// The crop tool keeps one crop for the Edge (at this panel's shape) and one for the keyboard (1920 x 550), per wallpaper.

const WP_CP = 1920 / 550;
// replaceChildren writes null as text: leave out what is not there.
const wpFill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
const wpNow = (d) => (d || S.data).wallpapers || {};
const wpBase = () => API.replace(/\/api$/, '') + '/media/wallpaper';
const wpPanelShape = () => { const p = panel(); return p && p.w && p.h ? p.w / p.h : 2560 / 720; };
// What a wallpaper shows as here, said on its card and in the crop tool (nothing fails silently).
const wpTypeName = (p) => (p.type === 'web' ? 'Web' : p.type === 'application' ? 'App' : 'Scene');
const wpKind = (p) => (p.recorded ? wpTypeName(p) + ': recorded from Wallpaper Engine, looping' : p.kind === 'video' ? 'Video'
  : wpTypeName(p) + (p.layered ? ': a sharp still from its layers, or its animated preview' : p.kind === 'gif' ? ': its animated preview' : ': shown as a still') + (p.type === 'application' ? ', it only runs in Wallpaper Engine' : ', tap Record for the real motion'));
const wpBadgeText = (p) => (p.recorded ? 'Recorded' : p.kind === 'video' ? 'Video' : p.kind === 'gif' ? wpTypeName(p) + ': animated preview' : wpTypeName(p) + ': still');
const wpSource = { workshop: 'From the Workshop', mine: 'Made by you', builtin: 'Comes with Wallpaper Engine' };
const WP_SHAPES = [['', 'Any shape'], ['Ultrawide 3440 x 1440', 'Ultrawide 3440'], ['Ultrawide 2560 x 1080', 'Ultrawide 2560'], ['Dual 3840 x 1080', 'Dual 3840 x 1080'], ['Dual 5120 x 1440', 'Dual 5120 x 1440'], ['3840 x 2160', '4K'], ['2560 x 1440', '1440p'], ['1920 x 1080', '1080p']];

// A crop: x, y the middle of what shows (0-1 across the picture), z the zoom over just filling the frame.
// Places a picture or video (natural size w x ht) in a box W x H, and says how much of it shows.
function wpPlace(el, w, ht, W, H, c) {
  if (!w || !ht || !W || !H) return 1;
  c = c || { x: 0.5, y: 0.5, z: 1 };
  const s = Math.max(W / w, H / ht) * clamp(c.z || 1, 1, 8), dw = w * s, dh = ht * s;
  const left = clamp(W / 2 - c.x * dw, W - dw, 0), top = clamp(H / 2 - c.y * dh, H - dh, 0);
  Object.assign(el.style, { position: 'absolute', inset: 'auto', left: left + 'px', top: top + 'px', width: dw + 'px', height: dh + 'px', objectFit: 'fill', maxWidth: 'none' });
  return (W * H) / (dw * dh);
}
// The crop as fractions of the picture (for the keyboard copy), after the same clamping.
function wpRect(w, ht, W, H, c) {
  const s = Math.max(W / w, H / ht) * clamp(c.z || 1, 1, 8), dw = w * s, dh = ht * s;
  const left = clamp(W / 2 - c.x * dw, W - dw, 0), top = clamp(H / 2 - c.y * dh, H - dh, 0);
  return { x: -left / dw, y: -top / dh, w: W / dw, h: H / dh };
}
const wpShown = (a, b) => Math.min(a, b) / Math.max(a, b); // how much of a picture of shape a fills a frame of shape b at its least zoom
const wpNatural = (el) => (el.tagName === 'VIDEO' ? [el.videoWidth, el.videoHeight] : [el.naturalWidth, el.naturalHeight]);

/* ---------- Behind the tiles ---------- */

// Called by applyTheme (core.js) with theme().wall or null. A video goes through the background video player (one
// video at a time, paused while a tile's video plays); a GIF, picture or still goes in a picture of its own.
let wpShowing = '', wpPicUrl = '';
function backdropWall(wall) {
  const key = wall ? [wall.id, wall.v, wall.still ? (wall.scene ? 'c' : 's') : wall.kind, wall.webm ? 'w' : ''].join('|') : '';
  if (key !== wpShowing) {
    wpShowing = key;
    const old = $('backdropWall');
    if (old) old.remove();
    if (wpPicUrl) { URL.revokeObjectURL(wpPicUrl); wpPicUrl = ''; }
    if (wall && (wall.still || wall.kind !== 'video')) {
      const img = h('img', { id: 'backdropWall', alt: '', 'aria-hidden': 'true', onload: () => wpPlaceBackdrop() });
      $('backdrop').append(img);
      // A layered scene shown sharp: the full-size still drawn from its layers (its crop was set on that picture).
      const what = wall.still ? (wall.scene ? 'scene' : 'still') : 'preview';
      const pic = (w) => fetch(wpBase() + '?id=' + encodeURIComponent(wall.id) + '&what=' + w + '&v=' + wall.v, { headers: { 'X-Key': window.CC_KEY || '' } });
      pic(what).then((r) => (r.ok || what !== 'scene' ? r : pic('preview')))
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
        .then((b) => { if (wpShowing !== key) return; wpPicUrl = URL.createObjectURL(b); img.src = wpPicUrl; })
        .catch((e) => panelLog('wallpaper picture failed: ' + e.message));
    }
  }
  wpPlaceBackdrop();
  return wall && !wall.still && wall.kind === 'video' ? 'w|' + wall.id + '|' + (wall.webm ? 'webm' : 'video') + '|' + wall.v : '';
}

// Where the background video player fetches a wallpaper's video (core.js backdropVideo).
const wpVideoUrl = (version) => { const [, id, what, v] = version.split('|'); return wpBase() + '?id=' + encodeURIComponent(id) + '&what=' + what + '&v=' + v; };

function wpPlaceBackdrop() {
  const t = theme(), wall = t.wall, box = $('backdrop');
  const el = wall && (wall.still || wall.kind !== 'video' ? $('backdropWall') : $('backdropVideo'));
  const v = $('backdropVideo');
  if (v && v !== el) v.removeAttribute('style');
  if (!el || !box) return;
  const [w, ht] = wpNatural(el);
  wpPlace(el, w, ht, box.clientWidth, box.clientHeight, wall.edge);
}
window.addEventListener('resize', () => { if (theme().wall) wpPlaceBackdrop(); });

// The screen could not play the wallpaper's own video (iCUE has no H.264): ask for a WebM copy, and switch to it when ready.
let wpCopying = '';
async function wallVideoFailed() {
  const t = theme(), wall = t.wall;
  if (!wall || wall.webm || wpCopying === wall.id) return false;
  wpCopying = wall.id;
  toast('This screen cannot play that video as it is. Making a copy it can play...');
  for (let i = 0; i < 600; i++) {
    const r = await act('wallpapers', 'panelCopy', { id: wall.id });
    if (!r) break;
    if (r.ready || (r.done && !r.error)) {
      const now = theme();
      if (now.wall && now.wall.id === wall.id) { now.wall.webm = true; S.config.theme = now; commit(); }
      break;
    }
    if (r.error) { toast(r.error); break; }
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  wpCopying = '';
  return true;
}

/* ---------- The Wallpapers screen ---------- */

let wpTab = 'yours', wpFind = '', wpRefresh = null, wpCloseBrowser = null;
const wpQuery = { sort: 'trend', q: '', type: '', shape: '', questionable: false };
// Where a chosen wallpaper goes when the screen was opened for one place: null (anywhere), { to: 'cp' } (the keyboard,
// slot chosen after), { to: 'cp', slot: 1-5 } (that keyboard slot) or { to: 'edge', slot: 'v1'-'p5' } (that background slot).
let wpTarget = null;
const wpTargetName = (t) => (!t ? '' : t.to === 'cp' ? (t.slot ? 'keyboard skin slot ' + t.slot : 'the Centerpiece keyboard') : (t.slot[0] === 'v' ? 'background video ' : 'background picture ') + t.slot[1]);

// "Set from Wallpaper Engine" (the Centerpiece tile, its slots, the panel's background slots): the Wallpapers screen
// aimed at one place, or Wallpaper Engine's guided page under Connections when it is not installed.
async function wpSetFrom(target) {
  // The wallpapers part is only read while something shows it: ask for it, and give it a moment, before deciding.
  if (!S.data.wallpapers) {
    watch(() => S.data.wallpapers);
    act('wallpapers', 'scan');
    if (typeof pollSoon === 'function') pollSoon();
    for (let i = 0; i < 12 && !S.data.wallpapers; i++) await new Promise((ok) => setTimeout(ok, 250));
  }
  if (S.data.wallpapers && !wpNow().found && typeof connGo === 'function') { connGo('wallpaperengine'); return; }
  openWallpapers('yours', target);
}

function openWallpapers(tab, target) {
  if (tab) wpTab = tab;
  wpTarget = target || null;
  const at = sheetLayer(true);
  const body = h('div.wpBody');
  const tabs = h('div.wpTabs');
  // In the editor the screen opens on the panel's preview at the top of the page: brought into view, and the page put
  // back where it was (the Look page's background slots, say) once it closes.
  const scroller = document.scrollingElement, was = scroller.scrollTop;
  if (!inWidget && $('sheet').getBoundingClientRect().top < 0) $('sheet').scrollIntoView({ block: 'start', behavior: 'smooth' });
  const close = () => { stop(); at.close(); if (!inWidget && was) scroller.scrollTo({ top: was, behavior: 'smooth' }); };
  wpCloseBrowser = close;
  wpFill(at.node, h('div.sheetTop', null, press('back', 'Back', close), h('b', null, 'Wallpapers'),
    wpTarget ? h('span.sub', null, 'Choose one for ' + wpTargetName(wpTarget)) : null, tabs), body);
  // Keeps the companion reading while this is open.
  let seen = '';
  const timer = setInterval(() => {
    if (!body.isConnected) return stop();
    watch(() => S.data.wallpapers);
    drawTabs();
    // Redrawn when what is shown changes (a wallpaper arrives, the list is first read), not while typing a search.
    const d = wpNow(), now = JSON.stringify([!!S.data.wallpapers, d.count, d.waiting, d.watching, (d.papers || []).map((p) => p.v).join(), theme().wall && theme().wall.id]);
    if (now !== seen) { seen = now; if (!(document.activeElement && body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT')) draw(); }
  }, 1000);
  // Only the newest screen's own Back forgets the target (another one may have opened on top of it).
  const stop = () => { clearInterval(timer); if (wpCloseBrowser === close) { wpRefresh = null; wpCloseBrowser = null; wpTarget = null; } };
  watch(() => S.data.wallpapers);
  act('wallpapers', 'scan');
  let tabKey = '';
  const drawTabs = () => {
    const d = wpNow(), key = [wpTab, d.count, d.waiting].join();
    if (key === tabKey) return;
    tabKey = key;
    const tabBtn = (id, label) => h('button.pill' + (wpTab === id ? '.on' : '.quiet'), { onclick: () => { wpTab = id; tabKey = ''; drawTabs(); draw(); } }, label);
    wpFill(tabs, tabBtn('yours', 'Yours' + (d.count ? ' (' + d.count + ')' : '')), tabBtn('workshop', 'Workshop'),
      d.waiting ? tabBtn('waiting', 'Waiting for Steam (' + d.waiting + ')') : null);
  };
  const draw = () => { if (!body.isConnected) return; (wpTab === 'workshop' ? wpWorkshop : wpTab === 'waiting' ? wpWaiting : wpYours)(body); };
  wpRefresh = draw;
  drawTabs();
  draw();
}

function wpCostNote(kind, still) {
  if (still) return 'Still image: costs nothing once it is showing.';
  if (kind === 'video') return 'Video: decoded by the graphics card, usually a few percent of it, and a little processor time. Paused while a tile plays a video.';
  return 'Animated preview: drawn by the processor. Large GIFs cost more than a video; choose Still image to save power.';
}

// What is on this PC.
function wpYours(body) {
  const d = wpNow();
  if (!S.data.wallpapers) { wpFill(body, h('p', null, 'Looking for wallpapers...')); return; }
  const search = h('input.wpSearch', { type: 'search', placeholder: 'Find', value: wpFind, 'aria-label': 'Find a wallpaper', oninput: () => { wpFind = search.value; fill(); } });
  const grid = h('div.wpGrid');
  const t = theme();
  const fill = () => {
    const q = wpFind.trim().toLowerCase();
    const list = (d.papers || []).filter((p) => !q || p.title.toLowerCase().includes(q) || (p.tags || []).some((x) => x.toLowerCase().includes(q)));
    wpFill(grid, ...list.map((p) => {
      const img = h('img', { alt: '', loading: 'lazy' });
      wpThumb(img, p);
      const on = t.wall && t.wall.id === p.id;
      return h('button.wpCard' + (on ? '.on' : ''), { onclick: () => wpCrop(p) }, h('div.wpPic', null, img, h('span.wpBadge', null, wpBadgeText(p))),
        h('b', null, p.title), h('span.sub', null, on ? 'On the panel now' : wpSource[p.source] || ''));
    }));
    if (!list.length) wpFill(grid, h('p.sub', null, q ? 'Nothing matches.' : 'No wallpapers yet.'));
  };
  fill();
  const off = t.wall ? h('button.pill.quiet', { onclick: () => { useBackground(null); wpRefresh && wpRefresh(); } }, 'Take the wallpaper off the panel') : null;
  wpFill(body, 
    !d.found ? h('p.problem', null, 'Wallpaper Engine was not found in your Steam libraries. Install it from Steam to use its wallpapers here. ',
      typeof connGo === 'function' ? h('button.pill', { onclick: () => connGo('wallpaperengine') }, 'Show me how') : null) : null,
    d.found && d.ffmpeg === false ? h('div.problem', null, ffmpegOffer()) : null,
    h('div.wpBar', null, search, off, t.wall ? wpMeasureButton() : null, h('span.sub', null, 'Wallpaper Engine does not need to be running. Scene and web wallpapers show their preview, not the full live wallpaper.')),
    d.waiting ? h('p.sub', null, d.waiting + ' more you subscribed to are not downloaded yet: Steam downloads them while it is open.') : null,
    grid);
}

// Small pictures come with the key, so they are fetched and shown from memory.
const wpThumbs = new Map();
function wpThumb(img, p) {
  const key = p.id + '|' + p.v;
  if (wpThumbs.has(key)) { img.src = wpThumbs.get(key); return; }
  fetch(wpBase() + '?id=' + encodeURIComponent(p.id) + '&what=thumb&v=' + p.v, { headers: { 'X-Key': window.CC_KEY || '' } })
    .then((r) => (r.ok ? r.blob() : null)).then((b) => { if (!b) return; const u = URL.createObjectURL(b); wpThumbs.set(key, u); img.src = u; }).catch(() => {});
}

// What showing it costs on this PC: the whole PC's use with the wallpaper moving, then paused, a few seconds each.
let wpMeasured = '';
function wpMeasureButton() {
  const note = h('span.sub', null, wpMeasured);
  const b = h('button.pill.quiet', { onclick: async () => {
    const t = theme(), wall = t.wall;
    if (!wall) return;
    b.disabled = true;
    setText(note, 'Measuring for 10 seconds. Leave the panel as it is...');
    const el = wall.still || wall.kind !== 'video' ? $('backdropWall') : $('backdropVideo');
    // The background video starts again by itself when paused, unless something holds it (core.js holdBackdrop).
    const holder = { isConnected: true, paused: false, offsetParent: document.body };
    const playing = await act('wallpapers', 'measure', { seconds: 5 });
    if (el) { if (el.tagName === 'VIDEO') holdBackdrop(holder, true); else el.style.display = 'none'; }
    const paused = await act('wallpapers', 'measure', { seconds: 5 });
    if (el) { if (el.tagName === 'VIDEO') holdBackdrop(holder, false); else el.style.display = ''; }
    b.disabled = false;
    if (!playing || !paused) { setText(note, ''); return; }
    const diff = (a, z) => (a == null || z == null ? null : Math.max(0, Math.round((a - z) * 10) / 10));
    const cpu = diff(playing.cpu, paused.cpu), gpu = diff(playing.gpu, paused.gpu), dec = diff(playing.decode, paused.decode);
    wpMeasured = 'Showing it costs about ' + cpu + '% of the processor' + (gpu != null ? ', ' + gpu + '% of the graphics card' + (dec ? ' and ' + dec + '% of its video decoder' : '') : '') + ' (whole PC, measured just now)';
    setText(note, wpMeasured);
  } }, icon('gauge'), ' Measure the cost');
  return h('span.wpMeasure', null, b, note);
}

/* ---------- The Workshop ---------- */

let wpResults = null, wpNext = '', wpLoading = false, wpError = '';
async function wpSearch(more) {
  if (wpLoading) return;
  wpLoading = true;
  wpError = '';
  if (wpRefresh) wpRefresh();
  try {
    const args = { sort: wpQuery.sort, q: wpQuery.q, tags: wpQuery.type ? [wpQuery.type] : [], shape: wpQuery.shape, questionable: wpQuery.questionable, cursor: more ? wpNext : '' };
    const { result } = await api('do', { service: 'wallpapers', action: 'query', args });
    if (result && result.needKey) wpResults = { needKey: true, items: [] };
    else {
      wpResults = { ...result, items: more && wpResults && wpResults.items ? wpResults.items.concat(result.items || []) : result.items || [] };
      wpNext = result.next && result.next !== args.cursor && (result.items || []).length ? result.next : '';
    }
  } catch (e) { wpError = e.message || 'The Workshop could not be reached.'; }
  wpLoading = false;
  if (wpRefresh) wpRefresh();
}

function wpWorkshop(body) {
  const d = wpNow();
  if (!wpResults && !wpLoading && !wpError) { wpSearch(false); return; }
  if (wpResults && wpResults.needKey) {
    wpFill(body, h('div.wpKey', null, h('b', null, 'Browsing the Workshop needs your Steam Web API key'), wpKeySteps(),
      inWidget && !standalone ? (typeof connSetupButton === 'function' ? connSetupButton('steam', 'Set up Steam') : null) : wpKeyBox(() => { wpResults = null; wpSearch(false); })));
    return;
  }
  const chips = (list, key) => h('div.wpChips', null, list.map(([v, label]) => h('button.pill' + (wpQuery[key] === v ? '.on' : '.quiet'), { onclick: () => { wpQuery[key] = v; wpResults = null; wpSearch(false); } }, label)));
  const q = h('input.wpSearch', { type: 'search', placeholder: 'Search the Workshop', value: wpQuery.q, 'aria-label': 'Search the Workshop',
    onkeydown: (e) => { if (e.key === 'Enter') { wpQuery.q = q.value.trim(); wpResults = null; wpSearch(false); } } });
  const go = h('button.pill', { onclick: () => { wpQuery.q = q.value.trim(); wpResults = null; wpSearch(false); } }, icon('globe'), ' Search');
  const shape = wpPanelShape();
  const items = (wpResults && wpResults.items) || [];
  const watching = new Set(d.watching || []);
  const grid = h('div.wpGrid', null, items.map((x) => {
    const fit = x.w && x.h ? wpShown(x.w / x.h, shape) : 0;
    const fitText = !fit ? 'Size not given' : fit > 0.85 ? 'Fits the Edge' : 'The Edge shows ' + Math.round(fit * 100) + '% of it';
    const installed = x.installed || (d.papers || []).some((p) => p.id === x.id);
    const action = installed ? h('button.pill', { onclick: (e) => { e.stopPropagation(); const p = (wpNow().papers || []).find((y) => y.id === x.id); if (p) wpCrop(p); } }, 'Crop and apply')
      : watching.has(x.id) ? h('button.pill.quiet', { onclick: (e) => { e.stopPropagation(); act('wallpapers', 'get', { id: x.id }); } }, 'Waiting for Steam...')
      : h('button.pill', { onclick: async (e) => { e.stopPropagation(); if (await act('wallpapers', 'get', { id: x.id })) toast('Opened in Steam: press Subscribe there, and it appears here when Steam has downloaded it.'); } }, icon('download'), ' Get in Steam');
    return h('div.wpCard.ws', null,
      h('div.wpPic', null, x.preview ? h('img', { src: API.replace(/\/api$/, '') + x.preview, alt: '', loading: 'lazy' }) : null, x.type ? h('span.wpBadge', null, x.type === 'Video' ? 'Video' : x.type + ': preview only') : null),
      h('b', null, x.title), h('span.sub', null, [x.res || '', fitText].filter(Boolean).join(' · ')),
      x.rating === 'Questionable' ? h('span.sub.wpWarn', null, 'Rated Questionable') : null, action);
  }));
  wpFill(body, 
    d.mock ? h('p.wpMock', null, 'Sample results: add your Steam Web API key to browse the real Workshop. ', typeof connSetupButton === 'function' ? connSetupButton('steam', 'Set up Steam') : null) : null,
    h('div.wpBar', null, q, go, chips([['trend', 'Trending'], ['subs', 'Most subscribed'], ['top', 'Top rated'], ['recent', 'Newest']], 'sort')),
    h('div.wpBar', null, chips([['', 'Any type'], ['Video', 'Video'], ['Scene', 'Scene'], ['Web', 'Web']], 'type'), chips(WP_SHAPES, 'shape'),
      h('label.wpCheck', null, h('input', { type: 'checkbox', checked: wpQuery.questionable, onchange: (e) => { wpQuery.questionable = e.target.checked; wpResults = null; wpSearch(false); } }), ' Include Questionable')),
    h('p.sub', null, 'Video wallpapers play as they are. Scene and web wallpapers show their preview here. Get opens the item in Steam: subscribing there downloads it, for owners of Wallpaper Engine.'),
    wpError ? h('p.problem', null, wpError) : null,
    wpLoading && !items.length ? h('p', null, 'Loading...') : grid,
    wpNext ? h('button.pill.quiet.wpMore', { disabled: wpLoading, onclick: () => wpSearch(true) }, wpLoading ? 'Loading...' : 'More') : null);
}

// Subscribed in Steam but not downloaded yet.
let wpWaitList = null;
function wpWaiting(body) {
  if (!wpWaitList) {
    wpFill(body, h('p', null, 'Loading...'));
    act('wallpapers', 'waiting', { page: 0 }).then((r) => { wpWaitList = r || { items: [] }; if (wpRefresh) wpRefresh(); setTimeout(() => { wpWaitList = null; }, 60000); });
    return;
  }
  wpFill(body, h('p.sub', null, 'You subscribed to these in Steam, and Steam has not downloaded them yet. Keep Steam open and they appear under Yours by themselves.'),
    h('div.wpGrid', null, wpWaitList.items.map((x) => h('div.wpCard.ws', null,
      h('div.wpPic', null, x.preview ? h('img', { src: API.replace(/\/api$/, '') + x.preview, alt: '', loading: 'lazy' }) : null),
      h('b', null, x.title), h('span.sub', null, x.type || ''),
      h('button.pill.quiet', { onclick: () => act('wallpapers', 'get', { id: x.id }) }, 'Open in Steam')))),
    wpWaitList.total > wpWaitList.items.length ? h('p.sub', null, 'And ' + (wpWaitList.total - wpWaitList.items.length) + ' more.') : null);
}

/* ---------- The Steam Web API key (shared with the Games tile), on the Connections page ---------- */

function wpKeySteps() {
  return h('ol', null,
    h('li', null, 'Sign in to Steam in your browser and open ', h('a', { href: 'https://steamcommunity.com/dev/apikey', target: '_blank', rel: 'noreferrer' }, 'steamcommunity.com/dev/apikey'), '.'),
    h('li', null, 'For the domain name, type localhost. Agree to the terms and press Register.'),
    h('li', null, 'Copy the key it shows into the box below and press Save. (Steam asks for Steam Guard on your account, and only gives keys to accounts that have bought something.)'));
}

function wpKeyBox(done) {
  const has = (S.data.games && S.data.games.steam && S.data.games.steam.key) || wpNow().key;
  const box = h('input', { type: 'password', placeholder: has ? 'Key saved. Paste a new one to replace it' : 'Steam Web API key', 'aria-label': 'Steam Web API key', autocomplete: 'off' });
  const save = h('button', { onclick: async () => {
    if (!box.value.trim()) { box.focus(); return; }
    if (await act('games', 'steamKey', { key: box.value.trim() }) !== undefined) { toast('Key saved.'); if (done) done(); }
    box.value = '';
  } }, 'Save');
  const remove = has ? h('button.quiet', { onclick: async () => { await act('games', 'steamKey', { key: '' }); toast('Key removed.'); if (done) done(); } }, 'Remove') : null;
  return h('div', null, h('div.step', null, box, save, remove), h('p', null, 'The key stays on this PC, encrypted for your Windows account. It is the same key the Games tile uses.'));
}

function wallpapersCard() {
  const has = (S.data.games && S.data.games.steam && S.data.games.steam.key) || wpNow().key;
  return h('div.card', null, h('b', null, 'Steam Web API key' + (has ? ': saved' : '')),
    h('p', null, 'Lets the Wallpapers screen browse and search the Steam Workshop for Wallpaper Engine, and the Games tile show your Steam profile and play time.'),
    wpKeySteps(), wpKeyBox(() => setTimeout(() => { if (drawer) drawer(); }, 600)));
}

// On the editor's Look page, under the background library.
function wallpaperButton() {
  const w = theme().wall;
  return h('div.field.wide', null, h('span', null, 'Wallpaper Engine'),
    h('span', null, h('button', { onclick: (e) => { e.preventDefault(); openWallpapers('yours'); } }, w ? 'Change wallpaper' : 'Choose a wallpaper'),
      w ? h('small.sub', null, ' ' + w.title + (w.still ? ' (still image)' : '')) : null));
}

/* ---------- The crop tool ---------- */

// A Wallpaper Engine scene can become an interactive keyboard skin (keyfx.js): its layers, its own effects where the
// keyboard has one, and key effects added on top.
// Interactive skins from a layered Wallpaper Engine scene (KF_FROM_WALLPAPER in keyfx.js): its layers and effects, mapped as close as the keyboard can draw them.
const wpInteractiveButton = (p, go) => (p.layered && typeof kfOpen === 'function' && typeof KF_FROM_WALLPAPER !== 'undefined' && KF_FROM_WALLPAPER
  ? h('div.wpInteractive', null, h('button.pill.quiet', { onclick: go }, icon('bolt'), ' Make an interactive skin (beta)'),
    h('p.sub', null, 'Built from the scene\'s layers, with effects that answer your key presses, run by the keyboard itself.')) : null);

// The size of one of a wallpaper's pictures (preview, scene), or null.
const wpPicSize = (p, what) => new Promise((done) => {
  fetch(wpBase() + '?id=' + encodeURIComponent(p.id) + '&what=' + what + '&v=' + p.v, { headers: { 'X-Key': window.CC_KEY || '' } })
    .then((r) => (r.ok ? r.blob() : null)).then((b) => {
      if (!b) return done(null);
      const url = URL.createObjectURL(b), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); done([img.naturalWidth, img.naturalHeight]); };
      img.onerror = () => { URL.revokeObjectURL(url); done(null); };
      img.src = url;
    }).catch(() => done(null));
});

// The square preview Wallpaper Engine keeps is the middle of the scene: a part of the scene, as a part of the preview.
async function wpSceneToPreview(p, rect, sceneShape) {
  const size = await wpPicSize(p, 'preview');
  if (!size || !size[1]) return rect;
  return wpRectToPreview(rect, sceneShape, size[0] / size[1]);
}
// The other way: a part of the preview, as a part of the scene.
function wpRectToScene(rect, sceneShape, shape) {
  let { x, y, w, h: ht } = rect;
  if (shape < sceneShape) { const part = shape / sceneShape, off = (1 - part) / 2; x = off + x * part; w *= part; }
  else if (shape > sceneShape) { const part = sceneShape / shape, off = (1 - part) / 2; y = off + y * part; ht *= part; }
  return { x, y, w, h: ht };
}
// A crop (centre and zoom) that shows this part of a picture of w x ht in a frame of W x H.
const wpCropFromRect = (r, w, ht, W, H) => ({ x: clamp(r.x + r.w / 2, 0, 1), y: clamp(r.y + r.h / 2, 0, 1), z: clamp(W / (w * Math.max(W / w, H / ht) * r.w), 1, 8) });
// A crop set on one of a scene's pictures, moved to the other so the same part shows (a crop from before the panel showed scenes sharp is on the preview).
function wpCropOnto(c, from, to, size, shape) {
  const [fw, fh] = size[from], [tw, th] = size[to];
  if (!fw || !tw) return c;
  const rect = wpRect(fw, fh, shape, 1, c);
  const r = to === 'scene' ? wpRectToScene(rect, tw / th, fw / fh) : wpRectToPreview(rect, fw / fh, tw / th);
  return { ...wpCropFromRect(r, tw, th, shape, 1), on: to };
}

function wpRectToPreview(rect, sceneShape, shape) {
  let { x, y, w, h: ht } = rect;
  if (shape < sceneShape) { const part = shape / sceneShape, off = (1 - part) / 2; x = (x - off) / part; w /= part; }
  else if (shape > sceneShape) { const part = sceneShape / shape, off = (1 - part) / 2; y = (y - off) / part; ht /= part; }
  // Kept inside the preview, the same shape.
  if (w > 1) { ht /= w; w = 1; }
  if (ht > 1) { w /= ht; ht = 1; }
  return { x: clamp(x, 0, 1 - w), y: clamp(y, 0, 1 - ht), w, h: ht };
}

function wpCrop(p) {
  const target = wpTarget; // opened for one place: only its frame and its button
  const d = wpNow();
  const saved = (d.crops && d.crops[p.id]) || {};
  const t = theme();
  let trying = null; // the theme shown by "Try it", never saved
  const onPanel = () => S.config.theme !== trying && theme().wall && theme().wall.id === p.id;
  const crops = { edge: { x: 0.5, y: 0.5, z: 1, ...(onPanel() ? t.wall.edge : saved.edge) }, cp: { x: 0.5, y: 0.5, z: 1, ...saved.cp } };
  let still = onPanel() ? !!t.wall.still : false;
  // A layered scene not recorded: the panel shows it sharp, as the full-size still drawn from its layers, unless its
  // small animated preview was chosen (or a video slot is being filled, which plays the preview).
  const layered = p.kind !== 'video' && p.layered && !p.recorded;
  let sceneFailed = false; // it could not be drawn from its layers: the preview stands in
  const lay = () => layered && !sceneFailed;
  let sharp = layered && (target ? target.to === 'edge' && String(target.slot || '')[0] === 'p' : !(onPanel() && t.wall.scene === false));
  let edgeOn = 'preview'; // the picture in the Edge frame: 'scene' or 'preview' (a video's still counts as 'preview')
  const picSize = {}; // the scene's two pictures, for moving a crop between them
  const sizes = { edge: [0, 0], cp: [0, 0] }; // each frame's picture: the keyboard's can be the scene itself, the panel's is what the panel plays
  const pop = sheetLayer(true);
  const body = h('div.wpCrop');
  wpFill(pop.node, h('div.sheetTop', null, press('back', 'Back', () => { pop.close(); if (wpRefresh) wpRefresh(); }), h('b', null, p.title),
    h('span.sub', null, wpKind(p))), body);

  // The frames show what each place would get: a video or recording playing (muted, looping, one download for both), a
  // scene drawn sharp from its layers, or the animated preview.
  let loadError = ''; // loadError: why the wallpaper could not be shown (then said under the buttons)
  let sceneShown = false; // the scene drawn from its layers (not its square preview) is in the frames
  const media = [];
  const frames = {};
  const frame = (which, shape, label) => {
    const box = h('div.wpFrame', { style: { aspectRatio: String(shape), width: 'min(100%, ' + Math.round(40 * shape) + 'vh)' } });
    const info = h('span.sub');
    frames[which] = { box, info, shape };
    let pts = new Map(), last = null;
    const move = (dx, dy) => {
      const [w, ht] = sizes[which], W = box.clientWidth, H = box.clientHeight;
      if (!w) return;
      const s = Math.max(W / w, H / ht) * crops[which].z;
      crops[which].x = clamp(crops[which].x - dx / (w * s), 0, 1);
      crops[which].y = clamp(crops[which].y - dy / (ht * s), 0, 1);
      changed(which);
    };
    const zoom = (f) => { crops[which].z = clamp(crops[which].z * f, 1, 8); changed(which); };
    box.addEventListener('pointerdown', (e) => { box.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); last = null; e.preventDefault(); });
    box.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const before = pts.get(e.pointerId);
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2) {
        // Two fingers: pinch to zoom.
        const [a, b] = [...pts.values()], dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (last) zoom(dist / last);
        last = dist;
      } else if (pts.size === 1) move(e.clientX - before[0], e.clientY - before[1]);
    });
    const up = (e) => { pts.delete(e.pointerId); last = null; };
    box.addEventListener('pointerup', up);
    box.addEventListener('pointercancel', up);
    box.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.pow(1.0015, -e.deltaY)); }, { passive: false });
    return h('div.wpSide', null, h('div.wpHead', null, h('b', null, label),
      press('remove', 'Zoom out', () => zoom(1 / 1.15)), press('add', 'Zoom in', () => zoom(1.15)),
      h('button.pill.quiet', { onclick: () => { crops[which] = { x: 0.5, y: 0.5, z: 1 }; changed(which); } }, 'Fill')), box, info);
  };
  const place = () => {
    for (const [which, f] of Object.entries(frames)) {
      const el = f.box.firstChild;
      const size = sizes[which];
      if (!el || !size[0]) continue;
      const shown = wpPlace(el, size[0], size[1], f.box.clientWidth, f.box.clientHeight, crops[which]);
      // A small preview filling a big screen looks soft: say so (the Edge is 2560 wide, the keyboard 1920).
      const need = which === 'edge' ? 2560 : 1920, have = wpRect(size[0], size[1], f.box.clientWidth, f.box.clientHeight, crops[which]).w * size[0];
      setText(f.info, ((which === 'cp' && sceneShown) || (which === 'edge' && lay() && edgeOn === 'scene') ? 'The scene, drawn from its layers. ' : which === 'edge' && lay() ? 'Its small animated preview. ' : '') + 'Shows ' + Math.round(shown * 100) + '% of the wallpaper (' + size[0] + ' x ' + size[1] + ').' + (have < need * 0.5 ? ' It is small for this screen, so it will look soft.' : '') + ' Drag to move, pinch or scroll to zoom.');
    }
  };
  let saveTimer = 0;
  const changed = (which) => {
    place();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      act('wallpapers', 'crop', { id: p.id, which, crop: crops[which] });
      // On the panel already: the Edge follows the crop as it changes.
      if (which === 'edge' && onPanel() && !!theme().wall.scene === (edgeOn === 'scene')) { const now = theme(); now.wall.edge = { ...crops.edge }; S.config.theme = now; commit(); }
    }, 400);
  };
  window.addEventListener('resize', place);

  const costText = () => (lay() ? (sharp ? 'Sharp still, drawn full size from the scene\'s layers: costs nothing once it is showing. Record it for sharp motion.'
    : 'Animated preview: a small, low-resolution picture stretched to the panel, drawn by the processor. Record it for sharp motion.') : wpCostNote(p.kind, still));
  const stillBox = h('input', { type: 'checkbox', checked: still, onchange: () => {
    still = stillBox.checked; setText(cost, costText());
    if (p.kind === 'video' && frames.edge) load('edge', still ? 'still' : 'video'); // the panel's frame shows what the panel will
    if (onPanel()) apply();
  } });
  // A layered scene: sharp (the default) or its animated preview. The crop moves with the picture, then the panel follows.
  const animBox = h('input', { type: 'checkbox', checked: !sharp, onchange: async () => {
    sharp = !animBox.checked; setText(cost, costText());
    const live = onPanel();
    await load('edge', sharp ? 'scene' : 'preview');
    if (live) apply();
  } });
  const cost = h('p.sub', null, costText());
  // What the panel plays: for a layered scene, its sharp still (crop on the scene) or its animated preview.
  const wallNow = () => ({ id: p.id, title: p.title, kind: p.kind, type: p.type, v: p.v, still: lay() ? sharp : still, ...(lay() ? { scene: sharp } : {}), edge: { ...crops.edge } });
  const apply = () => {
    const now = theme();
    delete now.video; delete now.picSlot; delete now.image;
    now.wall = wallNow();
    S.config.theme = now;
    commit();
    toast('"' + p.title + '" is on the panel' + (lay() && sharp ? ', sharp, as a still drawn from its layers.' : now.wall.still ? ' as a still image.' : p.kind === 'video' ? '. It loops, muted, behind the tiles.' : '. It is the wallpaper\'s preview, looping.'));
    drawButtons();
  };
  // A look on this screen before applying it everywhere.
  const tryIt = () => {
    if (trying) return;
    const was = S.config.theme;
    trying = S.config.theme = { ...theme(), wall: wallNow() };
    delete trying.video; delete trying.picSlot; delete trying.image;
    applyTheme();
    if (p.recorded) toast(still ? 'A still from its recording.' : 'Its recording from Wallpaper Engine, looping.');
    else if (lay() && sharp) toast('A sharp still, drawn from its layers. Tap Record for the real motion.');
    else if (p.kind !== 'video' && !still) toast(p.kind === 'gif' ? 'Its animated preview. Tap Record for the real motion.' : 'Its preview picture. Tap Record for the real motion.');
    $('sheet').style.visibility = 'hidden';
    setTimeout(() => {
      $('sheet').style.visibility = '';
      // Put back only if nothing replaced the layout meanwhile (a newer one from another screen is the real one).
      if (S.config.theme === trying) S.config.theme = was;
      trying = null;
      applyTheme();
    }, 6000);
  };

  // The keyboard: a copy cropped to its screen goes into its skin library, then the tile's slot picker puts it on.
  const kbNote = h('span.sub', { style: { whiteSpace: 'normal' } }); // it can be a couple of sentences
  const keyboard = async (stillKb) => {
    const f = frames.cp;
    const size = sizes.cp;
    if (!size[0]) { setText(kbNote, loadError || 'Wait for the wallpaper to load.'); return; }
    let rect = wpRect(size[0], size[1], f.box.clientWidth, f.box.clientHeight, crops.cp);
    act('wallpapers', 'crop', { id: p.id, which: 'cp', crop: crops.cp });
    // A moving skin of a scene not recorded comes from its animated preview, the middle of the scene shown here.
    if (sceneShown && !stillKb) rect = await wpSceneToPreview(p, rect, size[0] / size[1]);
    let r = await act('wallpapers', 'keyboard', { id: p.id, rect, still: stillKb });
    while (r && !r.done && pop.node.isConnected) {
      setText(kbNote, 'Making the keyboard copy... ' + Math.round((r.progress || 0) * 100) + '%');
      await new Promise((ok) => setTimeout(ok, 1000));
      r = await act('wallpapers', 'job', { key: 'keyboard:' + p.id });
    }
    if (!r || !r.done) { setText(kbNote, ''); return; } // closed while it was being made: the copy still lands in the library
    if (r.error) { setText(kbNote, r.error); return; }
    { const [made, soft] = String(r.note || 'Done').split('|'); setText(kbNote, made + ', added to your keyboard skins.' + (soft ? ' ' + soft : '')); }
    if (target && target.to === 'cp' && target.slot) {
      // If the slot cannot take it now, the skin stays in the library: say so, with Try again (no new copy is made).
      const put = async () => {
        const ok = await wpToCpSlot(r.result, p.title, target.slot, cpShow);
        if (ok === true) { wpDone(pop); return; }
        wpFill(kbNote, '"' + p.title + '" is in your keyboard skins, but it could not go into slot ' + target.slot + ': ' + ok + ' ',
          h('button.pill', { onclick: once(put) }, 'Try again'));
      };
      await put();
    }
    else { if (target) wpDone(pop); wpToKeyboard(r.result, p.title); } // closed first: the slot picker opens on the sheet
  };
  let busy = false; // one copy at a time from this tool
  const once = (fn) => async (...a) => { if (busy) return; busy = true; try { await fn(...a); } finally { busy = false; } };
  let cpShow = true;
  // An interactive skin: the editor opens on the part of the scene in the keyboard's frame.
  const interactive = () => {
    const f = frames.cp;
    const size = sizes.cp;
    if (!size[0] || !f) { setText(kbNote, loadError || 'Wait for the wallpaper to load.'); return; }
    if (!p.recorded && !sceneShown) { setText(kbNote, 'This scene could not be drawn from its layers, so it cannot become an interactive skin.'); return; }
    act('wallpapers', 'crop', { id: p.id, which: 'cp', crop: crops.cp });
    kfOpen({ kind: 'wallpaper', id: p.id, rect: wpRect(size[0], size[1], f.box.clientWidth, f.box.clientHeight, crops.cp) }, p.title);
  };

  // A background slot of the panel ("Set from Wallpaper Engine" under it): a copy cropped to the panel goes into it.
  const slotNote = h('span.sub');
  let slotHolds = null; // what the slot holds now, if anything
  if (target && target.to === 'edge') backgroundList().then((list) => { slotHolds = list.find((x) => x.slot === target.slot) || false; drawButtons(); }).catch(() => { slotHolds = false; });
  const toEdgeSlot = async () => {
    const f = frames.edge;
    const size = sizes.edge;
    if (!size[0]) { setText(slotNote, loadError || 'Wait for the wallpaper to load.'); return; }
    const rect = wpRect(size[0], size[1], f.box.clientWidth, f.box.clientHeight, crops.edge);
    act('wallpapers', 'crop', { id: p.id, which: 'edge', crop: crops.edge });
    const P = panel() || {};
    let r = await act('wallpapers', 'edgeSlot', { id: p.id, rect, slot: target.slot, w: P.w || 2560, h: P.h || 720, scene: edgeOn === 'scene' });
    while (r && !r.done && pop.node.isConnected) {
      setText(slotNote, 'Making the copy for the panel... ' + Math.round((r.progress || 0) * 100) + '%');
      await new Promise((ok) => setTimeout(ok, 1000));
      r = await act('wallpapers', 'job', { key: 'edge:' + target.slot });
    }
    if (!r || !r.done) { setText(slotNote, ''); return; }
    if (r.error) { setText(slotNote, r.error); return; }
    // Shown straight away, as a picture or video added to the slot by hand is.
    const fresh = (await backgroundList().catch(() => [])).find((x) => x.slot === target.slot);
    if (fresh) useBackground(fresh);
    toast('"' + p.title + '" is in ' + wpTargetName(target) + (fresh ? ' and on the panel.' : '.'));
    wpDone(pop);
  };
  // Replacing what a slot holds takes a second tap.
  const twice = (label, again, go) => {
    let armed = false;
    const b = h('button.pill', { onclick: () => {
      if (!again || armed) { go(); return; }
      armed = true; setText(b, again);
      setTimeout(() => { armed = false; if (b.isConnected) setText(b, label); }, 4000);
    } }, label);
    return b;
  };
  const cpState = () => { const c = S.data.centerpiece; return !c ? 'The Centerpiece keyboard part is not running.' : !c.plugged ? 'The Centerpiece keyboard is not plugged in. The copy still goes into its skin library.' : ''; };
  const buttons = h('div.wpBar');
  const drawTarget = () => {
    if (target.to === 'edge') {
      const video = target.slot[0] === 'v', held = slotHolds && (slotHolds.name || 'what it holds');
      return wpFill(buttons, h('div.wpGroup', null, h('b', null, 'Edge panel: ' + wpTargetName(target)),
        video && p.kind === 'image' ? h('p.sub', null, 'This wallpaper is a still picture, so it cannot go in a video slot. Go back and choose a picture slot for it.')
          : twice('Save to ' + wpTargetName(target), held ? 'Tap again to replace "' + held + '"' : '', once(toEdgeSlot)),
        h('p.sub', null, (video ? (p.kind === 'video' ? 'The video, cropped to the panel, loops behind the tiles (up to 3 minutes of it).' : 'The animated preview, cropped to the panel, loops behind the tiles.')
          : 'A still picture cropped to the panel. Costs nothing once it is showing.') + (held ? ' It replaces "' + held + '".' : '')),
        slotNote));
    }
    const c = S.data.centerpiece, s = target.slot && c && (c.slots || []).find((x) => x.slot === target.slot);
    const onShow = target.slot && c && c.active === target.slot;
    const go = (stillKb) => once(() => keyboard(stillKb));
    const again = s && !s.empty ? 'Tap again to replace "' + s.name + '"' : '';
    wpFill(buttons, h('div.wpGroup', null, h('b', null, 'Centerpiece keyboard' + (target.slot ? ': skin slot ' + target.slot : '')),
      onShow ? h('p.problem', null, 'Slot ' + target.slot + ' is on show on the keyboard now, and the skin on show is never written over. Switch to another skin first, or choose another slot.') : null,
      onShow ? null : p.kind === 'image' ? null : twice('Make a moving skin', again, go(false)),
      onShow ? null : twice(p.kind === 'image' ? 'Make a skin' : 'Make a still skin', again, go(true)),
      onShow ? null : wpInteractiveButton(p, () => interactive()),
      target.slot && !onShow ? h('label.wpCheck', null, h('input', { type: 'checkbox', checked: cpShow, onchange: (e) => { cpShow = e.target.checked; } }), ' Show it straight away', h('span.sub', null, ' (if not, the keyboard shows it for a moment and the app switches back)')) : null,
      h('p.sub', null, (p.kind === 'image' ? '' : 'A moving skin is a loop of up to 30 seconds that the keyboard plays by itself: nothing runs on the PC, and it sleeps with the keyboard. ')
        + (target.slot ? (s && !s.empty && !onShow ? 'It replaces "' + s.name + '" in slot ' + target.slot + '. ' : '') : 'You choose the slot once it is made. ') + (cpState() || '')),
      kbNote));
  };
  const drawButtons = () => target ? drawTarget() : wpFill(buttons,
    h('div.wpGroup', null, h('b', null, 'Edge panel'),
      h('button.pill', { onclick: apply }, onPanel() ? 'Update the panel' : 'Show on the panel'),
      h('button.pill.quiet', { onclick: tryIt }, 'Try it here for 6 s'),
      lay() ? h('label.wpCheck', null, animBox, ' Animated preview (low resolution)') : h('label.wpCheck', null, stillBox, ' Still image'), onPanel() ? h('button.pill.quiet', { onclick: () => { useBackground(null); drawButtons(); } }, 'Take it off') : null, cost),
    h('div.wpGroup', null, h('b', null, 'Centerpiece keyboard'),
      p.kind === 'image' ? null : h('button.pill', { onclick: () => keyboard(false) }, 'Make a moving skin'),
      h('button.pill' + (p.kind === 'image' ? '' : '.quiet'), { onclick: () => keyboard(true) }, 'Make a still skin'),
      wpInteractiveButton(p, () => interactive()),
      h('p.sub', null, (p.kind === 'image' ? '' : 'A moving skin is a loop of up to 30 seconds that the keyboard plays by itself: nothing runs on the PC, and it sleeps with the keyboard. ') + (cpState() || '')),
      kbNote),
    h('button.pill.quiet', { onclick: () => act('wallpapers', 'openFolder', { id: p.id }) }, icon('folder'), ' Show in folder'));
  drawButtons();

  // Scenes and web wallpapers (not videos) can be recorded from Wallpaper Engine for their real motion.
  const recBox = (p.kind === 'video' && !p.recorded) || p.type === 'application' ? null : wpRecordBox(p, pop, target); // apps are programs: Wallpaper Engine does not play them in a window
  wpFill(body, h('div.wpFrames', null, !target || target.to === 'edge' ? frame('edge', wpPanelShape(), 'Edge panel') : null,
    !target || target.to === 'cp' ? frame('cp', WP_CP, 'Centerpiece keyboard') : null), recBox, buttons);

  // The keyboard's frame shows a scene (not recorded) as the scene itself, drawn from its layers: its real shape, as still
  // and interactive skins are made from it (its preview stands in if it cannot be drawn). The panel's frame shows what the
  // panel plays: the preview, or a video's still.
  const urls = [];
  const get = (w) => fetch(wpBase() + '?id=' + encodeURIComponent(p.id) + '&what=' + w + '&v=' + p.v, { headers: { 'X-Key': window.CC_KEY || '' } });
  // The Edge frame's crop is kept on the picture it shows: one set on the other picture of the scene is moved across.
  const edgeLoaded = async () => {
    if (!layered) return;
    picSize[edgeOn] = sizes.edge;
    const was = crops.edge.on === 'scene' ? 'scene' : 'preview';
    if (was === edgeOn) return;
    if (!picSize[was]) picSize[was] = await wpPicSize(p, was);
    crops.edge = picSize[was] ? wpCropOnto(crops.edge, was, edgeOn, picSize, frames.edge.shape) : { ...crops.edge, on: edgeOn };
    if (edgeOn !== 'scene') delete crops.edge.on;
  };
  const loads = { edge: 0, cp: 0 }; // only the newest load of a frame lands
  // A video (or a recording) plays in the frames, muted and looping: downloaded once for both (with the key in a header,
  // as the panel's own background video is), freed when the tool closes.
  let videoUrl = null;
  const playVideo = (which, n) => (videoUrl || (videoUrl = get('video').then((r) => {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.blob();
  }).then((b) => { const u = URL.createObjectURL(b); urls.push(u); return u; }))).then((url) => new Promise((done) => {
    if (n !== loads[which]) { done(); return; }
    const v = h('video', { src: url, draggable: false, style: { visibility: 'hidden' } });
    v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
    media.push(v);
    v.onloadedmetadata = () => {
      if (n !== loads[which]) { done(); return; }
      sizes[which] = [v.videoWidth, v.videoHeight];
      place(); v.style.visibility = ''; v.play().catch(() => {}); done();
    };
    v.onerror = () => { done(); if (n === loads[which]) load(which, 'still'); }; // cannot play here: its still instead
    frames[which].box.replaceChildren(v);
  }));
  const load = (which, what) => {
    const n = ++loads[which];
    if (what === 'video') return playVideo(which, n).catch(() => { videoUrl = null; if (n === loads[which]) load(which, 'still'); });
    return (what === 'scene' ? get('scene').then((r) => (r.ok ? r : get('preview'))) : get(what))
      .then((r) => {
        if (!r.ok) throw new Error(r.status === 404 && p.kind === 'video' ? 'A still of this video needs the converter (ffmpeg).' : 'HTTP ' + r.status);
        if (n !== loads[which]) return null;
        if (which === 'cp') { sceneShown = /[?&]what=scene/.test(r.url); drawButtons(); }
        if (which === 'edge') {
          edgeOn = /[?&]what=scene/.test(r.url) ? 'scene' : 'preview';
          if (what === 'scene' && edgeOn !== 'scene') { sceneFailed = true; sharp = false; setText(cost, costText()); drawButtons(); }
        }
        return r.blob();
      })
      .then((b) => new Promise((done) => {
        if (!b || n !== loads[which]) { done(); return; }
        const url = URL.createObjectURL(b);
        urls.push(url);
        const f = frames[which];
        const img = h('img', { src: url, alt: '', draggable: false, style: { visibility: 'hidden' } });
        media.push(img);
        img.onload = async () => {
          if (n !== loads[which]) { done(); return; }
          sizes[which] = [img.naturalWidth, img.naturalHeight];
          if (which === 'edge') await edgeLoaded();
          place(); img.style.visibility = ''; done();
        };
        img.onerror = () => done();
        f.box.replaceChildren(img);
      }))
      .catch((e) => { loadError = e.message; wpFill(frames[which].box, h('p.problem', null, e.message)); });
  };
  // A video moves in the frames (the panel's frame shows a still when the panel is set to a still image).
  const shownAs = p.kind === 'video' ? 'video' : 'preview';
  if (frames.edge) load('edge', sharp ? 'scene' : p.kind === 'video' && still ? 'still' : shownAs);
  if (frames.cp) load('cp', p.kind !== 'video' && p.layered && !p.recorded ? 'scene' : shownAs);
  // Frees the pictures and stops the videos when the tool closes.
  const watchClose = setInterval(() => {
    if (pop.node.isConnected) return;
    clearInterval(watchClose); window.removeEventListener('resize', place);
    media.forEach((m) => { if (m.tagName === 'VIDEO') { m.pause(); m.removeAttribute('src'); m.load(); } });
    urls.forEach((u) => URL.revokeObjectURL(u));
  }, 2000);
}


// "Record from Wallpaper Engine" (WallpaperRecord.cs): Wallpaper Engine plays the wallpaper in a window of its own, that
// window is recorded and made into a loop, and from then on the wallpaper is used as that video everywhere here.
function wpRecordBox(p, pop, target) {
  const box = h('div.wpGroup');
  const note = h('span.sub');
  let seconds = 10, running = false;
  const pick = h('select', { 'aria-label': 'How long to record', onchange: () => { seconds = +pick.value; } },
    ...[5, 10, 15, 20, 30].map((s) => h('option', { value: s, selected: s === seconds }, s + ' s')));
  const key = 'record:' + p.id;
  const reopen = async () => {
    // The list is read again after a recording: the wallpaper comes back as a recorded video.
    for (let i = 0; i < 20; i++) {
      const fresh = (watch(() => wpNow()).papers || []).find((x) => x.id === p.id); // watched: the list is only kept fresh while read
      if (fresh && (!!fresh.recorded !== !!p.recorded || fresh.v !== p.v)) { pop.close(); wpTarget = target; wpCrop(fresh); return; } // new, or recorded again
      await new Promise((ok) => setTimeout(ok, 500)); // the companion rescans by itself once the recording is in
    }
  };
  const go = async () => {
    if (running) return;
    running = true; draw();
    let r = await act('wallpapers', 'record', { id: p.id, seconds });
    while (r && !r.done && pop.node.isConnected) {
      setText(note, (r.stage || 'Recording') + '... ' + Math.round((r.progress || 0) * 100) + '%');
      await new Promise((ok) => setTimeout(ok, 1000));
      r = await act('wallpapers', 'job', { key });
    }
    running = false; draw();
    if (!r || !r.done) return;
    if (r.error) { setText(note, r.error); return; }
    setText(note, (r.note || 'Recorded') + '.');
    reopen();
  };
  const forget = async () => { await act('wallpapers', 'forgetRecording', { id: p.id }); reopen(); };
  const draw = () => wpFill(box, h('b', null, 'Record from Wallpaper Engine'),
    running ? h('button.pill.quiet', { onclick: () => act('wallpapers', 'cancel', { key }) }, 'Stop') : h('button.pill' + (p.recorded ? '.quiet' : ''), { onclick: go }, p.recorded ? 'Record again' : 'Record'),
    running ? null : pick,
    p.recorded && !running ? h('button.pill.quiet', { onclick: forget }, 'Use the preview instead') : null,
    h('p.sub', null, (p.recorded ? 'This is a recording of the wallpaper as Wallpaper Engine draws it. ' : 'Particles, rain and other moving parts only run in Wallpaper Engine. ')
      + 'Record starts Wallpaper Engine for a few seconds (and closes it again if it was closed), plays this wallpaper in a window of its own on your PC, silenced, and makes that into a loop. It stops at once if Wallpaper Engine shows nothing or runs into trouble, and keeps what you had. Your desktop wallpaper and Wallpaper Engine\'s settings stay as they are. The recording stays on this PC.'),
    note);
  draw();
  return box;
}
// After a keyboard copy is in the skin library: the Centerpiece tile's own slot picker (the skin on show is never replaced).
async function wpToKeyboard(libraryId, name) {
  if (typeof cpInstall !== 'function') return;
  const c = S.data.centerpiece;
  if (!c || !c.plugged) { toast('Added to your keyboard skins. Put it on from the Centerpiece tile when the keyboard is plugged in.'); return; }
  if (!c.slots) {
    toast('Reading the keyboard\'s skin slots...');
    await act('centerpiece', 'refresh');
    for (let i = 0; i < 20 && !(S.data.centerpiece && S.data.centerpiece.slots); i++) await new Promise((ok) => setTimeout(ok, 500));
  }
  cpInstall({ id: libraryId, name });
}

// "Set from Wallpaper Engine" under one keyboard slot: straight into that slot (the owner chose it, and tapped twice to
// replace a skin). The companion looks again before writing and never writes over the skin on show.
// Returns true once the copy is on its way, or why it could not go (the skin stays in the library either way).
async function wpToCpSlot(libraryId, name, slot, show) {
  let c = S.data.centerpiece;
  if (!c || !c.plugged) return 'The keyboard is not plugged in.';
  if (!c.slots) {
    await act('centerpiece', 'refresh');
    for (let i = 0; i < 20 && !(S.data.centerpiece && S.data.centerpiece.slots && !S.data.centerpiece.doing); i++) await new Promise((ok) => setTimeout(ok, 500));
    c = S.data.centerpiece;
  }
  const s = c && (c.slots || []).find((x) => x.slot === slot);
  if (!s) return 'The keyboard\'s skin slots could not be read.';
  if (c.active === slot) return 'Slot ' + slot + ' is on show now. Switch to another skin first.';
  try { await api('do', { service: 'centerpiece', action: 'install', args: { id: libraryId, slot, show, replacing: s.empty ? '' : s.id } }); }
  catch (e) { return e instanceof TypeError ? 'The companion app is not running.' : e.message; }
  pollSoon();
  toast('Sending "' + name + '" to skin slot ' + slot + '...');
  return true;
}

// After a wallpaper went where it was asked for: back to where "Set from Wallpaper Engine" was tapped.
function wpDone(pop) {
  pop.close();
  if (wpCloseBrowser) wpCloseBrowser();
  if (typeof drawer === 'function' && drawer) setTimeout(() => { if (drawer) drawer(); }, 300);
}

// Under each of the panel's background slots (editor.js) and each keyboard skin slot (centerpiece.js).
function wpSlotButton(slot) {
  return h('button.wpSlotBtn', { onclick: (e) => { e.preventDefault(); e.stopPropagation(); wpSetFrom({ to: 'edge', slot }); } }, icon('picture'), 'Set from Wallpaper Engine');
}
function wpCpSlot(card, s, c) {
  // A short label on one line (the full one wrapped to two under each slot); the full words stay for a screen reader.
  return h('div.wpSlotWrap', null, card, h('button.wpSlotBtn', { disabled: !!(c && c.doing), 'aria-label': 'Set from Wallpaper Engine', title: 'Set from Wallpaper Engine',
    onclick: (e) => { e.stopPropagation(); wpSetFrom({ to: 'cp', slot: s.slot }); } }, icon('picture'), 'Wallpaper Engine'));
}

// The guided page under Connections (connections.js) when Wallpaper Engine is not installed.
function wpEngineCard() {
  const d = wpNow();
  return h('div.card', null, h('b', null, 'Wallpaper Engine' + (d.found ? ': found' : '')),
    h('p', null, 'Wallpaper Engine is an app on Steam. Once it is installed, its wallpapers (and the ones you subscribe to in the Workshop) can go behind the tiles and on the Centerpiece keyboard. Wallpaper Engine does not need to be running for that.'),
    h('ol', null,
      h('li', null, 'Open Steam on this PC and sign in.'),
      h('li', null, 'Get Wallpaper Engine from the Steam store and let it install. ', h('button.pill', { onclick: () => { act('wallpapers', 'store'); toast('Opened in Steam on your PC.'); } }, 'Open it in Steam')),
      h('li', null, 'Subscribe to a few wallpapers in its Workshop, or use the ones it comes with.'),
      h('li', null, 'Press Look again. To browse the Workshop from here too, add a Steam Web API key on the Steam page under Connections.')),
    h('div.step', null, h('button', { onclick: () => { act('wallpapers', 'scan'); toast('Looking for Wallpaper Engine...'); connRedraw(1500); } }, 'Look again'),
      d.found ? h('button', { onclick: () => openWallpapers('yours') }, 'Open Wallpapers') : null));
}

/* ---------- When a wallpaper you got arrives ---------- */

const wpHandled = new Set(JSON.parse(localStorage.getItem('wpArrived') || '[]'));
setInterval(() => {
  const d = S.data && S.data.wallpapers;
  if (!d || !d.arrived || !d.arrived.length || !S.config) return;
  for (const a of d.arrived) {
    if (wpHandled.has(a.id)) continue;
    wpHandled.add(a.id);
    localStorage.setItem('wpArrived', JSON.stringify([...wpHandled].slice(-200)));
    alertSound('wallpaper', a.id);
    if ((S.config.wallpapers || {}).noPopup) continue;
    const pop = popup('Wallpaper downloaded');
    pop.body.append(h('p', null, '"' + a.title + '" is ready.'),
      h('div.wpBar', null,
        h('button.pill', { onclick: () => { pop.close(); act('wallpapers', 'dismiss', { id: a.id }); const p = (wpNow().papers || []).find((x) => x.id === a.id); if (p) { openWallpapers('yours'); wpCrop(p); } } }, 'Crop and apply'),
        h('button.pill.quiet', { onclick: () => { pop.close(); act('wallpapers', 'dismiss', { id: a.id }); } }, 'Later')));
  }
}, 2000);

/* ---------- Add, menus, sounds and the top bar ---------- */

menus.wallpapers = ['Wallpapers', 'picture', () => openWallpapers()];
CATALOG_GROUPS.push(['Wallpapers', 'Wallpaper Engine wallpapers behind the tiles and on the Centerpiece keyboard. Browsing the Workshop needs a Steam Web API key, added under Connections']);
CATALOG.push(['Wallpapers', 'Wallpapers', 'picture', { type: 'menu', what: 'wallpapers', w: 2, h: 2 }]);
SOUND_KINDS.push(['wallpaper', 'A wallpaper you got from the Workshop is downloaded', 'Wallpapers']);

// While Steam downloads something you got: how many; then that it is ready. Hidden otherwise.
barPart('wallpapers', { label: 'Wallpaper downloads', group: 'Wallpapers', icon: 'picture', cells: 3,
  render(node) {
    const text = h('span.bpText');
    node.append(icon('download'), text);
    return (d) => {
      const w = wpNow(d), getting = (w.watching || []).length, ready = (w.arrived || []).length;
      node.hidden = !getting && !ready;
      setText(text, ready ? (ready === 1 ? 'Wallpaper ready' : ready + ' wallpapers ready') : 'Steam: getting ' + getting + (getting === 1 ? ' wallpaper' : ' wallpapers'));
    };
  },
  tap: () => openWallpapers('yours') });

document.head.append(h('style', null, `
.wpTabs { display: flex; gap: 8px; margin-left: auto; flex-wrap: wrap; }
.wpBody { padding: 4px 4px 20px; overflow-y: auto; flex: 1; min-height: 0; }
.wpBar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 6px 0; }
.wpChips { display: flex; flex-wrap: wrap; gap: 6px; }
.wpSearch { min-width: 240px; flex: 0 1 360px; }
.wpCheck { display: inline-flex; align-items: center; gap: 6px; }
.wpGrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; margin-top: 8px; }
.wpCard { display: flex; flex-direction: column; gap: 4px; text-align: left; padding: 8px; border-radius: calc(var(--radius) * 0.6); background: color-mix(in srgb, var(--tile) 85%, var(--text) 8%); color: var(--text); border: 2px solid transparent; min-width: 0; }
.wpCard.on { border-color: var(--accent); }
.wpCard b { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wpCard .pill { align-self: flex-start; margin-top: 4px; }
.wpPic { position: relative; aspect-ratio: 16 / 9; border-radius: 8px; overflow: hidden; background: #0006; }
.wpPic img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wpBadge { position: absolute; left: 6px; bottom: 6px; padding: 2px 8px; border-radius: 99px; background: #000a; color: #fff; font-size: 0.8em; }
.wpWarn { color: var(--accent); }
.wpMock { padding: 8px 12px; border-radius: 8px; background: color-mix(in srgb, var(--accent) 25%, transparent); }
.wpKey { max-width: 760px; }
.wpMore { margin: 14px auto; display: block; }
.wpMeasure { display: inline-flex; align-items: center; gap: 8px; }
.wpCrop { display: flex; flex-direction: column; gap: 10px; overflow-y: auto; flex: 1; min-height: 0; padding: 4px; }
.wpFrames { display: flex; gap: 16px; flex-wrap: wrap; }
.wpSide { flex: 1 1 420px; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.wpHead { display: flex; align-items: center; gap: 8px; }
.wpHead b { margin-right: auto; }
.wpFrame { position: relative; width: 100%; overflow: hidden; border-radius: 10px; background: #000; touch-action: none; cursor: grab; outline: 2px solid var(--accent); }
.wpFrame img { user-select: none; pointer-events: none; }
.wpGroup { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex: 1 1 420px; padding: 8px; border-radius: 10px; background: color-mix(in srgb, var(--tile) 80%, transparent); }
.wpGroup > b { width: 100%; }
.wpGroup > p { width: 100%; margin: 0; }
#backdropWall { position: absolute; pointer-events: none; }
.wpSlotWrap { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.wpSlotWrap > .cpCard { flex: 1; }
.wpSlotBtn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 0.85em; padding: 4px 8px; }
.wpSlotBtn svg { width: 1.1em; height: 1.1em; }
`));

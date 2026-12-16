// Game library: Steam and Xbox games on this PC, plus PC Game Pass. Launch, install, close, favourite, sort into
// categories and hide. The companion (service "games") finds the games; the full list is fetched only when it changes.

const GM = { games: [], rev: 0, loading: false, avatar: '', source: {}, layout: {}, pick: {} };
const GM_SOURCES = [['all', 'All'], ['pinned', 'Pinned'], ['steam', 'Steam'], ['xbox', 'Xbox'], ['epic', 'Epic'], ['bnet', 'Battle.net'], ['custom', 'Other']]; // Game Pass is part of Xbox
const gmSrc = (t) => { const s = GM.source[t.id] || t.source || 'all'; return s === 'pass' ? 'xbox' : s; };
const GM_LABEL = { steam: 'STEAM', xbox: 'XBOX', pass: 'GAME PASS', epic: 'EPIC', bnet: 'BATTLE.NET', free: 'FREE', custom: 'PC' };
const gmData = () => S.data.games || {};

async function gmLoad() {
  if (GM.loading || Date.now() < (GM.retryAt || 0)) return;
  GM.loading = true;
  const r = await act('games', 'library');
  GM.loading = false;
  if (!r || !r.games) GM.retryAt = Date.now() + 15000; // it failed: ask again in a while, not on every refresh
  if (r && r.games) { GM.games = r.games; GM.rev = r.rev; GM.avatar = r.avatar || ''; if (r.building) setTimeout(() => { GM.rev = -1; }, 3000); update(); }
}

const gmRunning = (g) => (gmData().running || []).includes(g.key);
const gmDownload = (g) => (gmData().downloads || []).find((x) => x.key === g.key);
const gmFav = (g) => (gmData().fav || []).includes(g.key);
const gmHidden = (g) => (gmData().hidden || []).includes(g.key);
const gmHours = (m) => m >= 60 ? Math.round(m / 60) + ' h played' : m > 0 ? Math.round(m) + ' min played' : '';
const gmDay = (ms) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });
const gmWhere = (g) => ({ steam: 'Steam', xbox: g.pass ? 'Xbox · Game Pass' : 'Xbox', epic: 'Epic Games', bnet: 'Battle.net', pass: 'Game Pass', custom: 'Added by you',
  free: g.freeNow ? 'Free on Epic until ' + gmDay(g.until) : 'Free on Epic from ' + gmDay(g.from) })[g.source] || '';

// The games a tile shows, after its source choice and the settings.
function gmList(t) {
  const d = gmData(), s = d.settings || {}, src = gmSrc(t);
  return GM.games.filter((g) => {
    if (gmHidden(g)) return false;
    if (!g.installed && !gmDownload(g) && s.uninstalled === false && g.source !== 'free') return false;
    if (g.source === 'pass' && s.pass === false) return false;
    if (g.source === 'free' && s.free === false) return false;
    if (src === 'all') return true;
    if (src === 'pinned') return gmFav(g);
    if (src === 'epic') return g.source === 'epic' || g.source === 'free';
    if (src === 'xbox') return g.source === 'xbox' || g.source === 'pass';
    return g.source === src;
  });
}

function gmPin(g, on) {
  act('games', 'fav', { key: g.key, on }).then((r) => { if (r !== undefined) toast(on ? g.name + ' pinned.' : g.name + ' unpinned.'); });
}

// Most wanted first: playing, favourites, recent, installed, the rest.
function gmRank(list) {
  const d = gmData(), recent = d.recent || [], fav = d.fav || [];
  const score = (g) => (gmRunning(g) ? 4e13 : 0) + (fav.includes(g.key) ? 2e13 : 0) + (recent.includes(g.key) ? 1e13 - recent.indexOf(g.key) * 1e9 : 0) + (g.installed ? 5e12 : 0) + (g.last || 0) / 1000;
  return [...list].sort((a, b) => score(b) - score(a));
}

/* ---------- A poster ---------- */

// Covers come through the companion, which keeps them on disk (iCUE's panel does not lazy-load pictures by itself).
// Each picture is fetched once per screen and kept, so drawing a poster again never flashes.
const GM_ART = new Map(); // store address -> blob: address, or a promise of one
let gmArtBusy = 0;
const gmArtWaiting = [];
function gmArt(url) {
  if (!url) return Promise.reject(new Error('no picture'));
  const had = GM_ART.get(url);
  if (had) return typeof had === 'string' ? Promise.resolve(had) : had;
  const p = new Promise((done, fail) => gmArtWaiting.push({ url, done, fail }));
  GM_ART.set(url, p);
  p.then((u) => { GM_ART.set(url, u); gmArtTrim(); }, () => { const none = Promise.reject(new Error('no picture')); none.catch(() => {}); GM_ART.set(url, none); });
  gmArtNext();
  return p;
}
// The panel (iCUE's above all) has little memory, so kept covers are capped: past GM_ART_MAX the oldest that no
// picture on screen shows are let go, and posters no longer on screen are forgotten (rebuilt when shown again).
const GM_ART_MAX = 300;
let gmArtTrimAbove = GM_ART_MAX;
function gmArtTrim() {
  if (GM_ART.size <= gmArtTrimAbove) return;
  for (const [id, p] of GM_POSTERS) if (!p.node.isConnected) GM_POSTERS.delete(id);
  const shown = new Set();
  for (const img of document.querySelectorAll('img[src^="blob:"]')) shown.add(img.src);
  for (const el of document.querySelectorAll('[style*="blob:"]')) { const m = /url\("?(blob:[^")]+)/.exec(el.style.backgroundImage); if (m) shown.add(m[1]); }
  let left = GM_ART.size - 50; // the newest 50 stay: one may be on its way onto a picture right now
  for (const [url, v] of GM_ART) {
    if (GM_ART.size <= GM_ART_MAX * 0.8 || left-- <= 0) break;
    if (typeof v !== 'string' || shown.has(v)) continue; // still coming, failed, or on screen
    GM_ART.delete(url);
    URL.revokeObjectURL(v);
  }
  gmArtTrimAbove = Math.max(GM_ART_MAX, GM_ART.size + 50); // all on screen: look again only after 50 more
}
function gmArtNext() {
  while (gmArtBusy < 6 && gmArtWaiting.length) {
    const job = gmArtWaiting.shift();
    gmArtBusy++;
    fetch(API.replace(/\/api$/, '') + '/media/art?u=' + encodeURIComponent(job.url))
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
      .then((b) => job.done(URL.createObjectURL(b)), job.fail)
      .finally(() => { gmArtBusy--; gmArtNext(); });
  }
}
// Shows a game's cover on an <img>: the poster, else the wide picture, else just the name.
function gmShowArt(img, g, box) {
  if (img.dataset.state) return;
  img.dataset.state = 'loading';
  const ready = (u, wide) => { img.src = u; img.dataset.state = 'done'; if (box) box.classList.add('loaded'); if (wide && box) box.classList.add('wideArt'); };
  const have = GM_ART.get(g.art);
  if (typeof have === 'string') { ready(have); return; }
  gmArt(g.art).then((u) => ready(u), () => gmArt(g.wide).then((u) => ready(u, true), () => { img.dataset.state = 'none'; img.remove(); }));
}
// Loads covers that are on screen or nearly, as lists scroll.
function gmLazy(root) {
  if (!root || !root.isConnected) return;
  const box = root.getBoundingClientRect(), pad = 900 * (S.scale || 1);
  for (const img of root.querySelectorAll('img.gmCover:not([data-state])')) {
    const r = img.parentNode.getBoundingClientRect();
    if (r.right > box.left - pad && r.left < box.right + pad && r.bottom > box.top - pad && r.top < box.bottom + pad) gmShowArt(img, img._game, img.parentNode);
  }
}
function gmWatchLazy(root) {
  let queued = false;
  const run = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; gmLazy(root); }); };
  root.addEventListener('scroll', run, { capture: true, passive: true });
  run(); setTimeout(run, 250); setTimeout(run, 1000);
  return run;
}

// Posters are kept and reused while nothing about them changes, so redraws keep their pictures and scroll places.
const GM_POSTERS = new Map();
// slot: which row or list it is in; the same game can be in several rows at once.
function gmPoster(t, g, height, slot) {
  const dl = gmDownload(g), fav = gmFav(g);
  const sig = [g.name, g.installed, fav, gmRunning(g), !!dl, (g.friends || []).length, height].join('|');
  const id = t.id + '|' + (slot || '') + '|' + g.key;
  const had = GM_POSTERS.get(id);
  if (had && had.sig === sig) {
    if (dl && had.bar) had.bar.style.width = (dl.total ? dl.done / dl.total * 100 : 0) + '%';
    had.node._game = g;
    return had.node;
  }
  const img = h('img.gmCover', { alt: '', draggable: false });
  img._game = g;
  const box = h('div.gmArt', null, img, h('span.gmName', null, g.name));
  if (typeof GM_ART.get(g.art) === 'string') gmShowArt(img, g, box);
  const bar = dl ? h('i', { style: { width: (dl.total ? dl.done / dl.total * 100 : 0) + '%' } }) : null;
  const node = h('button.gmPoster' + (g.installed ? '' : '.notHere') + (gmRunning(g) ? '.running' : ''), {
    style: { height: height + 'px', width: Math.round(height * 2 / 3) + 'px' }, 'aria-label': g.name, onclick: () => gmOpen(t, node._game)
  }, box,
    fav ? h('span.gmPin', { role: 'button', 'aria-label': 'Unpin', onclick: (e) => { e.stopPropagation(); gmPin(g, false); } }, icon('pin')) : null,
    h('span.gmSource.' + g.source, null, GM_LABEL[g.source] || ''),
    g.source === 'free' ? h('span.gmFree' + (g.freeNow ? '.now' : ''), null, g.freeNow ? 'FREE NOW · until ' + gmDay(g.until) : 'FREE FROM ' + gmDay(g.from)) : null,
    gmRunning(g) ? h('span.gmRibbon', null, 'PLAYING') : null,
    !g.installed && !dl && g.source !== 'free' ? h('span.gmGet', null, icon('download')) : null,
    dl ? h('span.gmBar', null, bar) : null,
    g.friends && g.friends.length ? h('span.gmFriends', null, g.friends.slice(0, 4).map((f) => h('img', { src: f.avatar, alt: f.name, title: f.name })), g.friends.length > 4 ? h('b', null, '+' + (g.friends.length - 4)) : null) : null);
  node._game = g;
  // Hold a poster to pin or unpin it.
  let hold = 0, at = null;
  node.addEventListener('pointerdown', (e) => { at = [e.clientX, e.clientY]; clearTimeout(hold); hold = setTimeout(() => { node._held = true; gmPin(node._game, !gmFav(node._game)); }, 650); });
  node.addEventListener('pointermove', (e) => { if (at && Math.hypot(e.clientX - at[0], e.clientY - at[1]) > 12) clearTimeout(hold); });
  node.addEventListener('pointerup', () => clearTimeout(hold));
  node.addEventListener('pointercancel', () => clearTimeout(hold));
  node.addEventListener('click', (e) => { if (node._held) { node._held = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  GM_POSTERS.set(id, { sig, node, bar });
  return node;
}

/* ---------- The tile ---------- */

TYPES.games = {
  fields: [['label', 'Title', 'text'], ['layout', 'Layout', 'select', [['shelves', 'Shelves of posters'], ['showcase', 'Showcase: one game up front']]],
    ['source', 'Show', 'select', GM_SOURCES.map(([v, l]) => [v, l === 'All' ? 'All games' : l])], ['noHeader', 'Hide the header', 'check']],
  compact: {
    label: 'Games', icon: 'game', when: (s) => s.w < 5 || s.h < 3,
    summary: (d) => {
      const x = d.games || {};
      if (x.rev && x.rev !== GM.rev && !GM.loading) gmLoad();
      const playing = GM.games.find((g) => (x.running || []).includes(g.key));
      if (playing) return 'Playing ' + playing.name;
      const dl = (x.downloads || [])[0];
      if (dl) return 'Downloading ' + dl.name + ' ' + Math.round(dl.done / dl.total * 100) + '%';
      const n = GM.games.filter((g) => g.installed).length;
      return n + ' installed';
    }
  },
  build(t, node, spot) {
    node.classList.add('gm');
    const height = spot.h * CELL;
    const body = h('div.gmBody');
    const avatar = h('img.gmAvatar', { alt: '' });
    const who = h('span.gmWho');
    const chips = GM_SOURCES.map(([id, label]) => h('button.gmChip', { onclick: () => { GM.source[t.id] = id; key = ''; draw(); } }, label));
    const layoutBtn = h('button.gmRound', { 'aria-label': 'Change layout', onclick: () => { GM.layout[t.id] = layout() === 'showcase' ? 'shelves' : 'showcase'; key = ''; draw(); } }, icon('apps'));
    const dlNote = h('button.gmDl', { onclick: () => { const dl = (gmData().downloads || [])[0]; const g = dl && GM.games.find((x) => x.key === dl.key); if (g) gmOpen(t, g); } });
    const top = h('div.gmTop', null, avatar, who, h('div.gmChips.noSwipe.hStrip', null, chips), h('span.gmSpacer'), dlNote, layoutBtn,
      h('button.gmRound', { 'aria-label': 'Games settings', onclick: () => gmSettings(t) }, icon('settings')));
    if (!t.noHeader && spot.h >= 4) node.append(top);
    node.append(body);
    const layout = () => GM.layout[t.id] || t.layout || 'shelves';

    let key = '';
    const draw = () => {
      const d = gmData();
      if (d.rev && d.rev !== GM.rev && !GM.loading) gmLoad();
      // A game was just added (or got a new cover) from this tile: open its card once the library has it.
      const w = GM.waitAdd;
      if (w && w.t === t && d.added && d.added.at > w.since) {
        const g = GM.games.find((x) => x.key === d.added.key && (!w.ok || w.ok(x)));
        if (g) { GM.waitAdd = null; gmOpen(t, g); }
        else if (Date.now() - w.since > 600000) GM.waitAdd = null;
      }
      const src = gmSrc(t);
      chips.forEach((c, i) => c.classList.toggle('on', GM_SOURCES[i][0] === src));
      const [name, pic] = gmAccount(src);
      avatar.hidden = !pic;
      if (pic && avatar._pic !== pic) {
        avatar._pic = pic;
        if (/^(data|blob):/.test(pic)) avatar.src = pic;
        else gmArt(pic).then((u) => { if (avatar._pic === pic) avatar.src = u; }, () => { if (avatar._pic === pic) avatar.hidden = true; });
      }
      setText(who, name);
      const dl = (d.downloads || [])[0];
      dlNote.hidden = !dl;
      if (dl) setText(dlNote, '↓ ' + dl.name + ' ' + (dl.total ? Math.round(dl.done / dl.total * 100) : 0) + '%');
      // Download progress moves the bars in place; only a download starting or ending redraws.
      for (const x of d.downloads || []) for (const [id, p] of GM_POSTERS) if (p.bar && id.endsWith('|' + x.key)) p.bar.style.width = (x.total ? x.done / x.total * 100 : 0) + '%';
      const k = JSON.stringify([GM.rev, src, layout(), d.running, (d.downloads || []).map((x) => x.key), d.fav, d.hidden, d.cats, d.recent, d.settings, GM.games.length]);
      if (k === key) return;
      key = k;
      // Nothing loaded yet: an icon and a title over the state, not a lone grey line.
      if (!GM.games.length) { body.replaceChildren(h('div.gmEmpty.gmWaiting', null, icon('game'), h('b', null, d.error ? 'Games could not be read' : 'Game library'), h('span', null, d.error ? d.error : GM.loading || d.rev ? 'Finding your games...' : 'Waiting for the companion...'))); return; }
      if (layout() === 'showcase') gmShowcase(t, body, height);
      else gmShelves(t, body, spot);
    };
    return draw;
  }
};

// The account shown at the top left: the one for the store being shown (Steam for All and Pinned).
function gmAccount(src) {
  const d = gmData(), acc = d.accounts || {}, prof = (d.steam || {}).profile;
  if (src === 'xbox' || src === 'pass') return acc.xbox ? [acc.xbox.name, acc.xbox.avatar] : ['', ''];
  if (src === 'epic') return (d.epic || {}).name ? [d.epic.name, ''] : ['', ''];
  if (src === 'bnet') return acc.bnet ? [acc.bnet.name, ''] : ['', ''];
  return [(prof && prof.name) || (d.steam || {}).user || '', (prof && prof.avatar) || GM.avatar];
}

/* ---------- Shelves: a row of posters for each group ---------- */

const gmRowsOf = (n) => [...n.querySelectorAll('.gmShelf')].map((s) => [s.firstChild.firstChild.textContent, s.lastChild]);

function gmShelves(t, body, spot) {
  const d = gmData(), list = gmList(t), byKey = (k) => list.find((g) => g.key === k);
  gmSaveScroll(body); // before posters move into the new rows
  const src = gmSrc(t);
  if (src === 'pinned') { gmGrid(t, body, spot, (d.fav || []).map(byKey).filter(Boolean), 'Pinned', 'hold a poster to unpin it', 'Nothing pinned yet. Hold any poster, or use Pin on a game\'s card.'); return; }
  const rows = [];
  const add = (title, games, sub) => { if (games.length) rows.push([title, games, sub]); };
  const now = [...list.filter(gmRunning), ...list.filter((g) => gmDownload(g) && !gmRunning(g))];
  add(now.some(gmRunning) ? now.some(gmDownload) ? 'Playing and downloading' : 'Playing now' : 'Downloading', now);
  add('Pinned', (d.fav || []).map(byKey).filter(Boolean), 'Hold a poster to pin or unpin');
  add('Free on Epic', [...list.filter((g) => g.source === 'free' && g.freeNow), ...list.filter((g) => g.source === 'free' && !g.freeNow)], 'Claim them in the Epic launcher');
  const recent = [...new Set([...(d.recent || []).map(byKey).filter(Boolean), ...[...list].filter((g) => g.last > 0).sort((a, b) => b.last - a.last)])].slice(0, 14);
  add('Recently played', recent);
  for (const [name, keys] of Object.entries(d.cats || {})) add(name, (keys || []).map(byKey).filter(Boolean));
  add('Installed', gmRank(list.filter((g) => g.installed)));
  add('In your Steam library', gmRank(list.filter((g) => g.source === 'steam' && !g.installed && !gmDownload(g))), 'Tap to install');
  add('In your Xbox library', gmRank(list.filter((g) => g.source === 'xbox' && !g.installed)), 'Tap to install in the Xbox app');
  add('In your Epic library', gmRank(list.filter((g) => g.source === 'epic' && !g.installed)), 'Tap to install in the Epic launcher');
  add('Games on Battle.net', list.filter((g) => g.source === 'bnet' && !g.installed), 'Battle.net shows Install for the ones you own');
  // On the Xbox tab, Game Pass comes last as a grid that scrolls up and down, so many fit on one screen.
  const pass = list.filter((g) => g.source === 'pass');
  if (src !== 'xbox') add('PC Game Pass', pass, 'Tap to get it in the Xbox app');
  // Posters sized so whole rows fit: two on a tall tile, one on a short one.
  const rowsFit = spot.h >= 7 ? 2 : 1, room = spot.h * CELL - (spot.h >= 4 && !t.noHeader ? 86 : 30);
  const posterH = clamp(Math.floor(room / rowsFit - 66), 120, 300);
  const shelves = h('div.gmShelves');
  shelves.style.setProperty('--posterH', posterH + 'px');
  shelves.append(...rows.map(([title, games, sub]) => h('section.gmShelf', null,
    h('div.gmShelfHead', null, h('b', null, title), h('span.sub', null, games.length + (sub ? ' · ' + sub : ''))),
    h('div.gmRow.hStrip', null, games.map((g) => gmPoster(t, g, posterH, title))))));
  if (src === 'xbox' && pass.length) {
    const gridH = Math.round(posterH * 0.8);
    shelves.append(h('section.gmPassGrid', null,
      h('div.gmShelfHead', null, h('b', null, 'PC Game Pass'), h('span.sub', null, pass.length + ' games · Tap one to get it in the Xbox app')),
      h('div.gmWrap', null, gmRank(pass).map((g) => gmPoster(t, g, gridH, 'grid:PC Game Pass')))));
  }
  if (!rows.length && !(src === 'xbox' && pass.length)) shelves.append(h('div.gmEmpty', null, 'No games to show. Check Show in the tile settings, or hidden games in Games settings.'));
  gmSwap(body, shelves);
}

// A wrapping grid that scrolls up and down: many games on one screen (Game Pass).
function gmGrid(t, body, spot, games, title, sub, empty) {
  const room = spot.h * CELL - (spot.h >= 4 && !t.noHeader ? 86 : 30);
  const rowsFit = spot.h >= 7 ? 3 : spot.h >= 5 ? 2 : 1;
  const posterH = clamp(Math.floor((room - 40) / rowsFit - 16), 110, 240);
  const grid = h('div.gmShelves.gmGrid', null,
    h('div.gmShelfHead', null, h('b', null, title), h('span.sub', null, games.length + (games.length === 1 ? ' game' : ' games') + ' · ' + sub)),
    games.length ? h('div.gmWrap', null, games.map((g) => gmPoster(t, g, posterH, 'grid:' + title))) : h('div.gmEmpty', null, empty || 'No games to show.'));
  gmSwap(body, grid);
}

// Puts a new list in place, keeping where it was scrolled to (up and down, and each row sideways).
function gmSaveScroll(body) {
  const old = body.querySelector('.gmShelves');
  body._scroll = old ? { kind: old.className, top: old.scrollTop, lefts: new Map(gmRowsOf(old).map(([k, row]) => [k, row.scrollLeft])) } : null;
}
function gmSwap(body, list) {
  const was = body._scroll;
  body.replaceChildren(h('div.nbScroll.gmScroll', null, list, nbArrows(list)));
  if (was && was.kind === list.className) {
    list.scrollTop = was.top;
    for (const [k, row] of gmRowsOf(list)) if (was.lefts.has(k)) row.scrollLeft = was.lefts.get(k);
  }
  gmWatchLazy(list);
}

/* ---------- Showcase: the chosen game up front, the rest either side ---------- */

function gmShowcase(t, body, height) {
  const list = gmRank(gmList(t)).slice(0, 120);
  if (!list.length) { body.replaceChildren(h('div.gmEmpty', null, 'No games to show.')); return; }
  let at = Math.max(0, list.findIndex((g) => g.key === GM.pick[t.id]));
  const back = h('div.gmHero');
  const track = h('div.gmTrack');
  const info = h('div.gmInfo');
  const stage = h('div.gmShow.noSwipe', null, back, track, info);
  const posterH = clamp(Math.round(height * 0.5), 140, 360);
  const cards = list.map((g, i) => { const p = gmPoster(t, g, posterH, 'show'); p.onclick = (e) => { if (moved) return; if (i === at) gmOpen(t, g); else go(i); }; return p; });
  track.append(...cards);
  const place = (drag) => {
    cards.forEach((c, i) => {
      const off = i - at + (drag || 0);
      const far = Math.abs(off);
      c.style.transform = 'translateX(' + (off * posterH * 0.62 + Math.sign(off) * Math.min(1, far) * posterH * 0.16) + 'px) scale(' + (far < 0.5 ? 1.18 : Math.max(0.6, 0.92 - far * 0.06)) + ')';
      c.style.zIndex = 100 - Math.round(far * 2);
      c.style.opacity = far > 7 ? 0 : 1 - Math.min(0.55, far * 0.09);
      c.classList.toggle('picked', far < 0.5);
    });
  };
  const show = () => {
    const g = list[at];
    GM.pick[t.id] = g.key;
    back.style.backgroundImage = '';
    gmArt(g.wide).then((u) => { if (GM.pick[t.id] === g.key) back.style.backgroundImage = 'url("' + u + '")'; }, () => {});
    const run = gmRunning(g);
    info.replaceChildren(h('b', null, g.name), h('span.sub', null, [gmWhere(g), gmHours(g.minutes), g.last ? 'Last played ' + new Date(g.last).toLocaleDateString([], { day: 'numeric', month: 'short' }) : ''].filter(Boolean).join(' · ')),
      h('div.gmButtons', null, gmMain(t, g), run ? h('button.gmBtn.quiet', { onclick: () => gmClose(g) }, icon('close'), ' Close game') : null,
        h('button.gmBtn.quiet', { onclick: () => gmOpen(t, g) }, icon('more'), ' More')));
    place();
    gmLazy(stage); setTimeout(() => gmLazy(stage), 450);
  };
  const go = (i) => { at = clamp(i, 0, list.length - 1); show(); };
  // Drag or flick sideways, or turn the mouse wheel.
  let from = null, moved = false;
  stage.addEventListener('pointerdown', (e) => { if (e.target.closest('.gmInfo')) return; from = { x: e.clientX, at }; moved = false; track.classList.add('dragging'); });
  stage.addEventListener('pointermove', (e) => {
    if (!from) return;
    const dx = (e.clientX - from.x) / (S.scale || 1);
    if (Math.abs(dx) > 10) moved = true;
    if (moved) place(dx / (posterH * 0.62));
  });
  const end = (e) => {
    if (!from) return;
    track.classList.remove('dragging');
    const dx = (e.clientX - from.x) / (S.scale || 1);
    from = null;
    if (moved) go(at - Math.round(dx / (posterH * 0.62)));
    setTimeout(() => { moved = false; }, 0);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  let wheelAt = 0;
  stage.addEventListener('wheel', (e) => { e.preventDefault(); if (Date.now() - wheelAt < 120) return; wheelAt = Date.now(); go(at + (e.deltaY + e.deltaX > 0 ? 1 : -1)); }, { passive: false });
  body.replaceChildren(stage);
  show();
  setTimeout(() => gmLazy(stage), 50);
}

// The main button for a game: Play, Install, Resume download, or Get on Game Pass.
function gmMain(t, g) {
  if (gmRunning(g)) return h('button.gmBtn', { onclick: () => act('games', 'play', { key: g.key }) }, icon('game'), ' Switch to it');
  if (g.installed) return h('button.gmBtn', { onclick: () => { act('games', 'play', { key: g.key }); toast('Starting ' + g.name + '...'); } }, icon('play'), ' Play');
  if (gmDownload(g)) return h('button.gmBtn', { onclick: () => act('games', 'install', { key: g.key }) }, icon('download'), ' See download');
  if (g.source === 'custom') return h('button.gmBtn', { disabled: true }, icon('close'), ' The .exe is not there any more');
  if (g.source === 'free') return h('button.gmBtn', { onclick: () => { act('games', 'play', { key: g.key }); toast('Opening ' + g.name + ' in the Epic launcher.'); } }, icon('download'), g.freeNow ? ' Claim free on Epic' : ' See it on Epic');
  if (g.source === 'pass') return h('button.gmBtn', { onclick: () => { act('games', 'install', { key: g.key }); toast('Opening ' + g.name + ' in the Xbox app.'); } }, icon('download'), ' Get with Game Pass');
  if (g.source === 'xbox') return h('button.gmBtn', { onclick: () => { act('games', 'install', { key: g.key }); toast('Opening ' + g.name + ' in the Xbox app.'); } }, icon('download'), ' Install in the Xbox app');
  if (g.source === 'epic') return h('button.gmBtn', { onclick: () => { act('games', 'install', { key: g.key }); toast('The Epic launcher asks where to install ' + g.name + '.'); } }, icon('download'), ' Install');
  if (g.source === 'bnet') return h('button.gmBtn', { onclick: () => { act('games', 'install', { key: g.key }); toast('Opening ' + g.name + ' in Battle.net.'); } }, icon('download'), ' Open in Battle.net');
  return h('button.gmBtn', { onclick: () => { act('games', 'install', { key: g.key }); toast('Steam asks where to install ' + g.name + '.'); } }, icon('download'), ' Install');
}

let gmClosing = '';
function gmClose(g) {
  if (gmClosing !== g.key) { gmClosing = g.key; toast('Tap Close game again to close ' + g.name + '. Unsaved progress may be lost.'); setTimeout(() => { gmClosing = ''; }, 4000); return; }
  gmClosing = '';
  act('games', 'close', { key: g.key }).then((r) => { if (r) toast('Closing ' + g.name + '.'); });
}

/* ---------- A game's card: everything you can do with it ---------- */

function gmLayer() {
  const old = $('gmLayer');
  if (old) old.remove();
  const layer = h('div.gmLayer.noSwipe', { id: 'gmLayer' });
  const close = () => layer.remove();
  layer.append(h('div.nbShade', { onclick: close }));
  $('stage').append(layer);
  return { layer, close };
}

function gmOpen(t, g) {
  const { layer, close } = gmLayer();
  const card = h('div.gmCard');
  // Details from the game's store, fetched once when the card opens.
  let info = null;
  act('games', 'info', { key: g.key }).then((r) => { info = r || { about: '' }; if (layer.isConnected) draw(); });
  const draw = () => {
    const d = gmData(), fav = gmFav(g), run = gmRunning(g), dl = gmDownload(g);
    const cats = Object.entries(d.cats || {});
    const inCats = cats.filter(([, keys]) => (keys || []).includes(g.key)).map(([n]) => n);
    const setCats = (names) => act('games', 'category', { key: g.key, cats: names }).then(() => setTimeout(draw, 300));
    const cover = h('img.gmCover', { alt: '' });
    const art = h('div.gmCardArt', null, cover);
    gmShowArt(cover, g, null);
    const newCat = h('input.gmInput', { type: 'text', maxLength: 30, placeholder: 'New category', onkeydown: (e) => { if (e.key === 'Enter') makeCat(); } });
    const makeCat = async () => {
      const name = newCat.value.trim();
      if (!name) { newCat.focus(); return; }
      if (await act('games', 'addCategory', { name, keys: [g.key] })) { toast(g.name + ' added to ' + name + '.'); setTimeout(draw, 300); }
    };
    card.replaceChildren(art, h('div.gmCardText', null,
      h('div.gmCardHead', null, h('b', null, g.name), h('button.gmRound', { 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('span.sub', null, [gmWhere(g), g.installed ? 'Installed' : 'Not installed', gmHours(g.minutes), g.last ? 'Last played ' + new Date(g.last).toLocaleDateString() : ''].filter(Boolean).join(' · ')),
      run ? h('p.gmState.on', null, 'Playing now') : null,
      dl ? h('p.gmState', null, 'Downloading: ' + (dl.total ? Math.round(dl.done / dl.total * 100) : 0) + '% of ' + (dl.total / 1073741824).toFixed(1) + ' GB') : null,
      g.friends && g.friends.length ? h('p.gmState', null, 'Friends playing: ' + g.friends.map((f) => f.name).join(', ')) : null,
      g.source === 'custom' ? gmCustomEdit(t, g, close) : null,
      h('div.gmButtons', null, gmMain(t, g), run ? h('button.gmBtn.danger', { onclick: () => gmClose(g) }, icon('close'), ' Close game') : null,
        h('button.gmBtn.quiet' + (fav ? '.lit' : ''), { onclick: () => act('games', 'fav', { key: g.key, on: !fav }).then(() => setTimeout(draw, 300)) }, icon('pin'), fav ? ' Pinned' : ' Pin'),
        h('button.gmBtn.quiet', { onclick: () => act('games', 'store', { key: g.key }) }, icon('link'), { steam: ' Steam page', epic: ' Epic page', free: ' Epic page', bnet: ' Battle.net', custom: ' Show in folder' }[g.source] || ' Xbox app page'),
        h('button.gmBtn.quiet', { onclick: () => { act('games', 'hide', { key: g.key, on: true }); toast(g.name + ' hidden. Bring it back in Games settings.'); close(); } }, icon('remove'), ' Hide')),
      h('span.gmGroup', null, 'Categories'),
      h('div.gmCats', null, cats.map(([name]) => h('button.gmChip' + (inCats.includes(name) ? '.on' : ''), { onclick: () => setCats(inCats.includes(name) ? inCats.filter((x) => x !== name) : [...inCats, name]) }, name)),
        h('span.gmNewCat', null, newCat, h('button.gmRound', { 'aria-label': 'Make the category', onclick: makeCat }, icon('add')))),
      gmInfo(info)));
  };
  layer.append(card);
  draw();
}

// The store's description and facts, under the buttons.
function gmInfo(info) {
  if (!info) return h('p.sub.gmAbout', null, 'Getting details...');
  const facts = [info.developer && 'By ' + info.developer, info.publisher && info.publisher !== info.developer && 'Published by ' + info.publisher,
    info.released && 'Released ' + info.released, info.genres, info.score ? 'Metacritic ' + info.score : ''].filter(Boolean);
  if (!info.about && !facts.length) return null;
  return h('div.gmAbout', null, facts.length ? h('span.sub', null, facts.join(' · ')) : null, info.about ? h('p', null, info.about) : null,
    info.from ? h('span.sub', null, 'From ' + info.from) : null);
}

// A game you added: its name (which finds the cover), the cover, and removing it.
function gmCustomEdit(t, g, close) {
  const name = h('input.gmInput', { type: 'text', value: g.name, maxLength: 80, onkeydown: (e) => { if (e.key === 'Enter') save(); } });
  const save = async () => {
    const v = name.value.trim();
    if (!v) { name.focus(); return; }
    if (v === g.name) return;
    if (await act('games', 'renameCustom', { key: g.key, name: v }) !== undefined) { toast('Renamed. Looking for its cover...'); GM.waitAdd = { t, since: Date.now() - 1, ok: (x) => x.name === v }; close(); }
  };
  const ownCover = (g.art || '').startsWith('localart:');
  return h('div.gmCustom', null,
    g.guessed ? h('p.gmState', null, 'Is this the right name? The cover is found by name, so fix it if not.') : null,
    h('div.gmKeyRow', null, name, h('button.gmBtn', { onclick: save }, 'Save name')),
    h('div.gmButtons', null,
      h('button.gmBtn.quiet', { onclick: () => act('games', 'coverCustom', { key: g.key }).then((r) => { if (r) { toast('Choose the picture in the window on your PC.'); GM.waitAdd = { t, since: Date.now() - 1, ok: (x) => x.art !== g.art }; close(); } }) }, icon('picture'), ' Choose cover'),
      ownCover ? h('button.gmBtn.quiet', { onclick: () => act('games', 'coverCustom', { key: g.key, reset: true }).then(() => { toast('Using the cover found by name.'); close(); }) }, 'Find cover by name') : null,
      h('button.gmBtn.quiet.danger', { onclick: () => act('games', 'removeCustom', { key: g.key }).then((r) => { if (r !== undefined) { toast(g.name + ' removed from the library. Its files are untouched.'); close(); } }) }, icon('remove'), ' Remove')));
}

// Settings: adding a game by its .exe.
function gmAddSection(t) {
  return [h('span.gmGroup', null, 'Your own games'),
    h('p.sub', null, 'Add any game by its .exe. A window opens on your PC to choose it; the name and cover are found for you.'),
    h('div.gmButtons', null, h('button.gmBtn', { onclick: () => act('games', 'addCustom').then((r) => {
      if (!r) return;
      toast('Choose the game\'s .exe in the window on your PC.');
      GM.waitAdd = { t, since: Date.now() - 1 };
    }) }, icon('add'), ' Add a game'))];
}

/* ---------- Settings ---------- */

function gmSettings(t) {
  const { layer, close } = gmLayer();
  const box = h('div.gmCard.gmSettings');
  let draw = () => {
    const d = gmData(), s = d.settings || {}, st = d.steam || {}, prof = st.profile;
    const toggle = (k, label, sub) => h('button.gmToggle' + (s[k] !== false ? '.on' : ''), { onclick: () => act('games', 'settings', { [k]: s[k] === false }).then(() => setTimeout(draw, 400)) },
      h('span.gmSwitch'), h('span', null, h('b', null, label), h('span.sub', null, sub)));
    const keyBox = h('input.gmInput', { type: 'password', placeholder: st.key ? 'Key saved. Paste a new one to replace it' : 'Steam Web API key (optional)', autocomplete: 'off' });
    const hidden = GM.games.filter(gmHidden);
    const cats = Object.keys(d.cats || {});
    box.replaceChildren(
      h('div.gmCardHead', null, h('b', null, 'Games settings'), h('button.gmRound', { 'aria-label': 'Close', onclick: close }, icon('close'))),
      h('div.gmCols', null,
        h('div.gmCol', null,
          h('span.gmGroup', null, 'Show'),
          toggle('uninstalled', 'Games that are not installed', 'Games you own on Steam, Xbox and Epic, to install from here'),
          toggle('pass', 'PC Game Pass', 'Every game in PC Game Pass, to get in the Xbox app'),
          toggle('free', 'Free games on Epic', 'This week\'s free games and the next ones, to claim in the Epic launcher'),
          toggle('bnet', 'Games on Battle.net', 'Blizzard and Call of Duty games, to install or buy in Battle.net'),
          h('span.gmGroup', null, 'Steam'),
          prof ? h('p.sub', null, 'Signed in as ' + prof.name + (prof.playing ? ', playing ' + prof.playing : '')) : st.user ? h('p.sub', null, 'Steam account: ' + st.user) : h('p.sub', null, st.found ? '' : 'Steam is not installed, so its status and Big Picture buttons are not shown. Install Steam on this PC to use them.'),
          // Without Steam its buttons would do nothing: only the Xbox app's stays.
          !st.found ? h('div.gmButtons', null, h('button.gmBtn.quiet', { onclick: () => act('games', 'xbox') }, icon('game'), ' Open Xbox app')) : null,
          !st.found ? null : h('div.gmButtons', null, ['online', 'away', 'invisible', 'offline'].map((x) => h('button.gmBtn.quiet' + (prof && ((x === 'online' && prof.state === 1) || (x === 'away' && prof.state === 3)) ? '.lit' : ''), { onclick: () => { act('games', 'status', { status: x }); toast('Steam status: ' + x + '.'); } }, x[0].toUpperCase() + x.slice(1)))),
          !st.found ? null : h('div.gmButtons', null, h('button.gmBtn.quiet', { onclick: () => act('games', 'bigPicture', { on: true }) }, icon('screen'), ' Big Picture'), h('button.gmBtn.quiet', { onclick: () => act('games', 'bigPicture', { on: false }) }, icon('close'), ' Leave Big Picture'),
            h('button.gmBtn.quiet', { onclick: () => act('games', 'steam') }, icon('game'), ' Open Steam'), h('button.gmBtn.quiet', { onclick: () => act('games', 'xbox') }, icon('game'), ' Open Xbox app'))),
        h('div.gmCol', null,
          h('span.gmGroup', null, 'Steam Web API key'),
          h('p.sub', null, 'Optional. Adds your Steam profile, every game you own with play time, and friends playing. Get one at steamcommunity.com/dev/apikey; it stays on this PC.'),
          h('div.gmKeyRow', null, keyBox, h('button.gmBtn', { onclick: async () => { if (!keyBox.value.trim()) { keyBox.focus(); return; } if (await act('games', 'steamKey', { key: keyBox.value })) { } keyBox.value = ''; toast('Key saved. Steam details arrive within a minute.'); setTimeout(draw, 600); } }, 'Save'),
            st.key ? h('button.gmBtn.quiet', { onclick: () => act('games', 'steamKey', { key: '' }).then(() => { toast('Key removed.'); setTimeout(draw, 400); }) }, 'Remove') : null),
          d.problem ? h('p.gmState.bad', null, d.problem) : null,
          ...(t ? gmAddSection(t) : []),
          ...gmXboxSignIn(d, draw),
          ...gmEpicSignIn(d, draw),
          cats.length ? h('span.gmGroup', null, 'Categories') : null,
          cats.length ? h('div.gmCats', null, cats.map((c) => h('button.gmChip', { onclick: () => act('games', 'removeCategory', { name: c }).then(() => { toast(c + ' removed. Its games stay in your library.'); setTimeout(draw, 300); }) }, c, ' ×'))) : null,
          h('span.gmGroup', null, 'Hidden games'),
          hidden.length ? h('div.gmCats', null, hidden.map((g) => h('button.gmChip', { onclick: () => act('games', 'hide', { key: g.key, on: false }).then(() => setTimeout(draw, 300)) }, g.name, ' ↺')), h('button.gmChip.on', { onclick: () => act('games', 'unhideAll').then(() => setTimeout(draw, 300)) }, 'Show all')) : h('p.sub', null, 'None. Hide a game from its card.'))));
  };
  layer.append(box);
  // The settings scroll inside the card, which stays on the panel; while more is below, the bottom edge fades.
  const more = () => requestAnimationFrame(() => { const cols = box.querySelector('.gmCols'); if (cols) cols.classList.toggle('gmMore', cols.scrollHeight - cols.scrollTop - cols.clientHeight > 4); });
  box.addEventListener('scroll', more, { capture: true, passive: true });
  const draw0 = draw;
  draw = () => { draw0(); more(); };
  draw();
  // Follow the Microsoft sign-in as it happens elsewhere (the code, then signed in).
  let seen = JSON.stringify(gmData().xboxLive || {});
  const follow = setInterval(() => {
    if (!layer.isConnected) { clearInterval(follow); return; }
    const now = JSON.stringify(gmData().xboxLive || {});
    if (now !== seen) { seen = now; draw(); }
  }, 1000);
}

// Xbox: sign in once with the Microsoft account, by entering a code at microsoft.com/link (on a phone or this PC).
function gmXboxSignIn(d, draw) {
  const x = d.xboxLive || {}, p = x.pending;
  if (x.signedIn) return [h('span.gmGroup', null, 'Xbox library'),
    h('p.sub', null, 'Signed in' + (x.name ? ' as ' + x.name : '') + '. ' + (x.games ? x.games + ' Xbox games found' + (x.owned ? ', ' + x.owned + ' of them bought' : '') + '; the ones that run on PC and are not installed are in the library.' : 'Fetching your Xbox games...')),
    x.problem ? h('p.gmState.bad', null, x.problem) : null,
    h('div.gmButtons', null, h('button.gmBtn.quiet', { onclick: () => act('games', 'libraryRefresh').then(() => toast('Checking your Xbox, Epic and Steam games again...')) }, 'Refresh'),
      h('button.gmBtn.quiet', { onclick: () => act('games', 'xboxSignOut').then(() => { toast('Signed out of Xbox.'); setTimeout(draw, 400); }) }, 'Sign out'))];
  if (p && p.until > Date.now()) return [h('span.gmGroup', null, 'Xbox library'),
    h('p.sub', null, 'On your phone or this PC, go to ' + p.url.replace(/^https:\/\/(www\.)?/, '') + ', enter this code and sign in with your Microsoft account:'),
    h('b.gmCode', null, p.code),
    h('div.gmButtons', null, h('button.gmBtn.quiet', { onclick: () => { act('games', 'xboxLink'); toast('The Microsoft page is open in your browser.'); } }, icon('link'), ' Open it on this PC'),
      h('button.gmBtn.quiet', { onclick: () => act('games', 'xboxSignInCancel').then(() => setTimeout(draw, 300)) }, 'Cancel'))];
  return [h('span.gmGroup', null, 'Xbox library'),
    h('p.sub', null, 'Optional. Adds the Xbox games you own or have played that run on PC, to install from here. You sign in on Microsoft\'s own page; your password never comes here.'),
    x.problem ? h('p.gmState.bad', null, x.problem) : null,
    h('div.gmButtons', null, h('button.gmBtn', { onclick: () => act('games', 'xboxSignIn').then((r) => { if (r) setTimeout(draw, 200); }) }, icon('link'), ' Sign in with Microsoft'))];
}

// Epic: sign in once on Epic's own page (in the PC's browser), then paste the code it shows. The password never comes here.
function gmEpicSignIn(d, draw) {
  const e = d.epic || {};
  if (e.signedIn) return [h('span.gmGroup', null, 'Epic Games'),
    h('p.sub', null, 'Signed in' + (e.name ? ' as ' + e.name : '') + '. ' + (e.games ? e.games + ' games you own are in the library.' : 'Fetching the games you own...')),
    e.problem ? h('p.gmState.bad', null, e.problem) : null,
    h('div.gmButtons', null, h('button.gmBtn.quiet', { onclick: () => act('games', 'epicSignOut').then(() => { toast('Signed out of Epic.'); setTimeout(draw, 400); }) }, 'Sign out'))];
  const code = h('input.gmInput', { type: 'text', placeholder: 'Paste the code from Epic\'s page', autocomplete: 'off', spellcheck: false });
  const save = async () => {
    if (!code.value.trim()) { code.focus(); return; }
    const r = await act('games', 'epicSignIn', { code: code.value });
    code.value = '';
    if (r) { toast('Signed in to Epic' + (r.name ? ' as ' + r.name : '') + '. Your games arrive in a minute.'); setTimeout(draw, 600); }
  };
  return [h('span.gmGroup', null, 'Epic Games library'),
    h('p.sub', null, 'Optional. Adds the Epic games you own but have not installed. 1: Sign in opens Epic\'s page in your browser on this PC. 2: After signing in, copy the authorizationCode it shows. 3: Paste it here. The code works once.'),
    e.problem ? h('p.gmState.bad', null, e.problem) : null,
    h('div.gmKeyRow', null, h('button.gmBtn.quiet', { onclick: () => { act('games', 'epicLogin'); toast('Epic\'s sign-in page is open in your browser.'); } }, icon('link'), ' Sign in'),
      code, h('button.gmBtn', { onclick: save }, 'Save'))];
}

CATALOG.push(['Games and controllers', 'Game library', 'game', { type: 'games', w: 30, h: 8 }], ['Games and controllers', 'Game library (small)', 'game', { type: 'games', w: 10, h: 4 }]);

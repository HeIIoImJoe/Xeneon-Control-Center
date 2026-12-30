// COD loadouts: the builds most used in Call of Duty now, and your own, kept on this PC (companion\Loadouts.cs reads
// ggranked.com's public pages, each at most once every six hours). Nothing here touches the game: no keys, no reading of it,
// nothing drawn over it. The only thing known about it is whether it is running, which the Games library already says.

// A tile's own choice is kept as t.builds: t.page is the panel page it is on.
const LD_PAGES = [['wz', 'Warzone', 'All'], ['br', 'Warzone', 'Battle Royale'], ['res', 'Warzone', 'Resurgence'], ['mw', 'MW4', 'Multiplayer']];
const LD_MINE = 'mine';
const LD_SHORT = { wz: 'Warzone', br: 'BR', res: 'Resurgence', mw: 'MW4' }; // the tile's own tabs
const ldName = (page) => { if (page === LD_MINE) return 'My loadouts'; const x = LD_PAGES.find((p) => p[0] === page) || LD_PAGES[0]; return x[0] === 'wz' ? 'Warzone' : x[2]; };
const ldGame = (page) => (page === 'mw' ? 'mw' : 'wz');
const LD_CLASSES = [['AR', 'Assault rifle'], ['SMG', 'SMG'], ['LMG', 'LMG'], ['Sniper', 'Sniper'], ['Marksman', 'Marksman'], ['Shotgun', 'Shotgun'], ['Pistol', 'Pistol']];
const LD_FAR = ['AR', 'LMG', 'Marksman', 'Sniper'], LD_NEAR = ['SMG', 'Shotgun'];
const LD_SLOTS = ['Optic', 'Muzzle', 'Barrel', 'Underbarrel', 'Magazine', 'Rear Grip', 'Stock', 'Laser', 'Ammunition', 'APEX'];
const LD_MORE = ['Fire Mods', 'Bolt', 'Comb', 'Trigger Action', 'Guard', 'Carry Handle']; // a box for these only when the gun has them
const LD_FEW = 1000; // under this many players a K/D says little
const LD_ABOUT = 'Player stats: ggranked. Not affiliated with Activision.';
const LD = { got: {}, open: null, over: {}, on: null }; // on: the game runs, or null while that is not known
const ldData = (d) => (d || S.data).loadouts || {};
const ldMine = (d) => ldData(d).mine || [];

// Simple marks for the classes, drawn here: near or far, one shot or many. No pictures from the game or the site.
const LD_MARKS = {
  AR: 'M4 17 12 9l8 8M4 11l8-8 8 8', SMG: 'M4 7h9M4 12h14M4 17h7M17 7h3M15 17h5', LMG: 'M4 5h16M4 10h16M4 15h16M4 20h16', Sniper: 'M12 2v7M12 15v7M2 12h7M15 12h7M12 5a7 7 0 1 0 .01 0',
  Marksman: 'M12 5a7 7 0 1 0 .01 0M12 11.5a.6 .6 0 1 0 .01 0', Shotgun: 'M12 5v.5M6 8.5v.5M18 8.5v.5M12 12v.5M6 15.5v.5M18 15.5v.5M12 19v.5', Pistol: 'M6 12h12M14 8l4 4-4 4'
};
function ldMark(cls) {
  const n = h('span.ldMark', { 'aria-hidden': 'true' });
  n.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + (LD_MARKS[cls] || 'M5 12h14') + '"/></svg>';
  return n;
}

/* ---------- Reading: the companion keeps the pages and decides when one is asked for again ---------- */

// What is kept of a page, asked of the companion while something on screen shows it. Cheap to call at every update.
function ldPage(key) {
  const x = LD.got[key] || (LD.got[key] = { at: 0, stamp: null }), st = (ldData().pages || {})[key] || {};
  const stamp = [st.good, st.error, st.reading, ldData().beat].join('|');
  if (!x.busy && x.stamp !== stamp) {
    if (Date.now() - x.at < 700) { if (!x.later) x.later = setTimeout(() => { x.later = 0; update(); ldNews(); }, 750); } else ldAsk(key, false, stamp);
  }
  return x;
}
async function ldAsk(key, refresh, stamp) {
  const x = LD.got[key] || (LD.got[key] = { at: 0, stamp: null });
  Object.assign(x, { busy: true, at: Date.now(), stamp });
  try {
    const { result } = await api('do', { service: 'loadouts', action: 'page', args: { page: key, refresh: !!refresh } });
    Object.assign(x, { data: result.data, state: result.state, lost: '' });
    if (refresh) toast(result.due ? 'Reading ggranked again.' : 'Read a short while ago. It can be read again ' + ldAt(result.state.next) + '.');
  } catch (e) { x.lost = e instanceof TypeError ? 'The companion app is not running.' : e.message; if (refresh) toast(x.lost); }
  x.busy = false;
  update();
  ldNews();
}
const ldAt = (ms) => { const d = new Date(ms), at = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? 'at ' + at : 'on ' + d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' at ' + at; };
const ldAge = (ms) => { const m = Math.max(0, Math.round((Date.now() - ms) / 60000)); return m < 60 ? m + ' min' : m < 2880 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days'; };
const LD_WHY = { offline: 'No answer from ggranked', shut: 'ggranked is not working just now', gone: 'ggranked has moved this page', changed: 'ggranked has changed its page', blocked: 'ggranked asked for a pause' };
// One line under a list: the site's own time, or what is wrong and how old this is.
function ldLine(x) {
  const st = x.state || {}, d = x.data;
  if (!d) return '';
  if (st.error) return LD_WHY[st.error] + '. This list is ' + ldAge(d.updated || st.good) + ' old';
  return d.updated ? 'Updated ' + new Date(d.updated).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'Read ' + ldAge(st.good) + ' ago';
}
function ldEmpty(x) {
  const st = x.state || {};
  if (x.lost) return ['Builds could not be read', x.lost];
  if (st.paused > Date.now() && !st.error) return ['Reading is paused', 'ggranked asked for a break. It goes on ' + ldAt(st.paused) + '. My loadouts still works.'];
  if (st.error) return [LD_WHY[st.error], 'It tries again by itself ' + ldAt(st.next) + '. My loadouts still works.'];
  return ['Reading the builds...', 'From ggranked. One moment.'];
}

/* ---------- Lists ---------- */

const ldKd = (v) => (v === null || v === undefined ? '-' : v.toFixed(2));
const ldPct = (v) => (v === null || v === undefined ? '-' : v + '%');
const ldFew = (t) => (t.few === 'all' ? 0 : Number(t.few) || LD_FEW);
// { list, hidden }: a page's builds after the tile's class, order and smallest number of players.
function ldList(t, page) {
  const all = (((LD.got[page] || {}).data || {}).builds || []).filter((b) => !t.cls || b.cls === t.cls), few = ldFew(t);
  const list = all.filter((b) => b.players >= few);
  if (t.order === 'kd') list.sort((a, b) => b.kd - a.kd);
  return { list, hidden: all.length - list.length };
}
const ldParts = (b) => (b.parts || []).filter((p) => p[1]);
const ldSame = (a, b) => (a.slug || a.gun) === (b.slug || b.gun) && (a.game || 'wz') === (b.game || 'wz') && JSON.stringify(ldParts(a)) === JSON.stringify(ldParts(b));
const ldSaved = (b) => ldMine().find((m) => ldSame(m, b));

async function ldStar(b) {
  const was = ldSaved(b);
  if (was) return ldDelete(was);
  const r = await act('loadouts', 'save', { gun: b.gun, slug: b.slug, cls: b.cls, game: b.game, parts: ldParts(b) });
  if (r) toast(b.gun + ' is in My loadouts.');
}
async function ldDelete(b) {
  const r = await act('loadouts', 'delete', { id: b.id });
  if (r && r.was) undoToast((r.was.name || r.was.gun) + ' is out of My loadouts.', () => act('loadouts', 'save', { ...r.was, place: r.place }));
  return r;
}

// One build: the gun, its figures and every attachment under its slot. row: where it stands in the list.
function ldCard(b, row, opt) {
  const o = opt || {}, saved = o.mine || ldSaved(b), parts = ldParts(b);
  const figures = b.share === undefined ? '' : (o.kd ? 'K/D ' + ldKd(b.kd) + ' · ' + ldPct(b.share) + ' kills' : ldPct(b.share) + ' kills · K/D ' + ldKd(b.kd));
  return h('div.ldCard' + (o.big ? '.big' : ''), { 'data-cls': b.cls || '' },
    h('button.ldOpen', { 'aria-label': (b.name || b.gun) + ', all about it', onclick: () => ldBuildSheet(b) }),
    h('div.ldHead', null, ldMark(b.cls), h('div.ldGun', null, h('b', null, (row ? row + '  ' : '') + (b.name || b.gun)), h('span.sub', null, [b.name ? b.gun : '', b.apex ? 'APEX' : '', b.cls, figures].filter(Boolean).join(' · '))),
      o.noStar ? (o.mine ? null : h('span.sub', null, 'ggranked')) : h('button.ldStar' + (saved ? '.on' : ''), { 'aria-label': saved ? 'Take out of My loadouts' : 'Add to My loadouts', onclick: () => (o.mine ? ldDelete(b) : ldStar(b)) }, icon('star'))),
    parts.length ? h('div.ldParts', null, parts.map(([slot, what]) => h('span.ldPart', null, h('i', null, slot), h('span', null, what)))) : h('span.sub.ldNote', null, b.note || 'No attachments written down'));
}

/* ---------- Sheets ---------- */

// A layer that is drawn again when something new arrives, and keeps the companion's reading awake while it is open.
function ldLayer(title, draw, extra) {
  const pop = popup(title, extra);
  if (!pop.node.classList.contains('sheetLayer')) pop.node.classList.add('wide');
  pop.body.classList.add('ldSheet');
  const x = { pop, draw: () => { if (pop.body.isConnected) draw(pop.body, pop); } };
  LD.open = [...(LD.open || []).filter((y) => y.pop.body.isConnected), x];
  x.draw();
  return pop;
}
const ldOpen = () => { LD.open = (LD.open || []).filter((x) => x.pop.body.isConnected && !$('sheet').hidden); return LD.open.length > 0; };
let ldSeen = '';
function ldNews() { if (ldOpen()) for (const x of LD.open) x.draw(); }
// Redrawn only when what it shows is new, so a tap is never lost to a redraw.
const ldFresh = (box, key, make) => { if (box.dataset.k === key) return; box.dataset.k = key; box.replaceChildren(...make().filter(Boolean)); };
const ldMineKey = () => JSON.stringify(ldMine());

const ldChip = (on, label, tap) => h('button.itTab' + (on ? '.on' : ''), { onclick: tap }, label);
const ldFoot = (words, open) => h('div.ldFoot', null, h('span.sub', null, words), open ? h('button.pill.quiet', { onclick: () => act('loadouts', 'open', { page: open }) }, icon('open'), 'Open on ggranked') : null);

// The whole list, with every way to sort it. What is chosen here is this sheet's own; the tile's own is in Options.
function ldSheet(t0, start) {
  const t = { cls: t0.cls, order: t0.order, few: t0.few }, at = { page: start || ldShown(t0) };
  return ldLayer('COD loadouts', (box) => {
    const mine = at.page === LD_MINE, x = mine ? {} : ldPage(at.page), again = () => { delete box.dataset.k; ldNews(); };
    ldFresh(box, JSON.stringify([at, t, mine || [x.state, x.lost, !!x.data], ldMineKey()]), () => {
      const { list, hidden } = mine ? { list: ldMine(), hidden: 0 } : ldList(t, at.page), few = ldFew(t);
      return [
        h('div.itTabs', null, LD_PAGES.map(([id]) => ldChip(at.page === id, ldName(id), () => { at.page = id; again(); })), ldChip(mine, 'My loadouts', () => { at.page = LD_MINE; again(); })),
        mine ? h('div.itTabs', null, h('button.pill', { onclick: () => ldEdit() }, icon('add'), 'Type your own'))
          : h('div.itTabs', null, ldChip(!t.cls, 'All guns', () => { t.cls = ''; again(); }), LD_CLASSES.slice(0, 6).map(([id, name]) => ldChip(t.cls === id, name, () => { t.cls = id; again(); })),
            h('span.ldGap'), ldChip(t.order !== 'kd', 'Most kills', () => { t.order = ''; again(); }), ldChip(t.order === 'kd', 'Best K/D', () => { t.order = 'kd'; again(); }),
            h('button.itTab', { onclick: () => ldPairSheet(t, at.page) }, 'Pick two for me')),
        list.length ? h('div.ldGrid', null, list.map((b, i) => ldCard(mine ? b : { ...b, game: ldGame(at.page) }, mine ? 0 : i + 1, { mine, kd: t.order === 'kd' })))
          : h('div.ldEmpty', null, ...(mine ? ['Nothing saved yet', 'Tap the star on a build, or type your own.'] : x.data ? ['No build of that kind in the list', hidden ? 'All ' + hidden + ' have under ' + few.toLocaleString() + ' players.' : 'The list holds the 24 most used.'] : ldEmpty(x)).map((w, i) => h(i ? 'span.sub' : 'b', null, w))),
        mine ? ldFoot(LD_ABOUT) : h('div.ldFoot', null, h('span.sub', null, [ldLine(x), hidden && list.length ? hidden + ' with under ' + few.toLocaleString() + ' players left out, too few for a fair K/D' : '', LD_ABOUT].filter(Boolean).join(' · ')),
          h('button.pill.quiet', { onclick: () => ldAsk(at.page, true, null) }, icon('restart'), 'Refresh'), h('button.pill.quiet', { onclick: () => act('loadouts', 'open', { page: at.page }) }, icon('open'), 'Open on ggranked'))];
    });
  });
}

// One build, large enough to copy from across the desk.
function ldBuildSheet(b) {
  const own = !!b.id;
  const pop = ldLayer(b.name || b.gun, (box) => {
    const now = own ? ldMine().find((m) => m.id === b.id) || b : b, saved = ldSaved(now);
    ldFresh(box, JSON.stringify([now, !!saved]), () => [
      h('div.ldWhat', null, ldMark(now.cls), h('b', null, now.gun), h('span.sub', null, [now.apex ? 'APEX' : '', now.cls, now.game === 'mw' ? 'MW4' : 'Warzone'].filter(Boolean).join(' · '))),
      ldParts(now).length ? h('div.ldBig', null, ldParts(now).map(([slot, what]) => h('div', null, h('span.sub', null, slot), h('b', null, what)))) : null,
      now.note ? h('p.ldNoteBig', null, now.note) : null,
      now.share !== undefined ? h('div.ldFigures', null, [['Share of kills', ldPct(now.share)], ['K/D', ldKd(now.kd)], ['Accuracy', ldPct(now.acc)], ['Players', (now.players || 0).toLocaleString()]].map(([k, v]) => h('div', null, h('b', null, v), h('span.sub', null, k)))) : null,
      h('div.ldFoot', null, h('button.pill', { onclick: () => { if (own) { pop.close(); ldDelete(now); } else ldStar(now).then(ldNews); } }, icon(own ? 'trash' : 'star'), own ? 'Delete' : saved ? 'Take out of My loadouts' : 'Add to My loadouts'),
        own ? h('button.pill.quiet', { onclick: () => { pop.close(); ldEdit(now); } }, icon('edit'), 'Change') : null,
        now.slug ? h('button.pill.quiet', { onclick: () => ldGunSheet(now.game || 'wz', now.slug, now.gun) }, icon('chart' in ICONS ? 'chart' : 'list'), 'All about the ' + now.gun) : null)
    ]);
  });
  return pop;
}

// A gun: how it stands, when it was last changed, and its most used builds. Its page is read when this opens.
function ldGunSheet(game, slug, name) {
  const key = 'gun:' + game + ':' + slug;
  return ldLayer(name, (box) => {
    const x = ldPage(key), d = x.data;
    ldFresh(box, JSON.stringify([x.state, x.lost, !!d, ldMineKey()]), () => (!d ? [h('div.ldEmpty', null, ...ldEmpty(x).map((w, i) => h(i ? 'span.sub' : 'b', null, w)))] : [
      h('div.ldFigures', null, [['Tier', d.tier || '-'], ['Rank', d.rank ? d.rank + ' of ' + d.of : '-'], ['Share of kills', ldPct(d.share)], ['K/D', ldKd(d.kd)], ['Accuracy', ldPct(d.acc)], ['Players', (d.players || 0).toLocaleString()]].map(([k, v]) => h('div', null, h('b', null, v), h('span.sub', null, k)))),
      d.change ? h('p.ldChange' + (/^buff/i.test(d.change) ? '.up' : /^nerf/i.test(d.change) ? '.down' : ''), null, d.change + ' on ' + d.changed) : null,
      h('div.rowHead', null, h('b', null, 'Its most used builds'), h('span.sub', null, 'Share of the kills made with this gun')),
      h('div.ldGrid', null, d.builds.map((b, i) => ldCard({ ...b, gun: d.gun, slug, cls: d.cls, game }, i + 1))),
      ldFoot([ldLine(x), LD_ABOUT].filter(Boolean).join(' · '), key)]));
  });
}

// One gun for range and one for close up, dealt from the list: the more used, the likelier. Never the pair just shown.
function ldDeal(list, last) {
  const pick = (classes, not) => {
    const all = list.filter((b) => classes.includes(b.cls)), some = all.filter((b) => b.gun !== not), from = some.length ? some : all;
    let at = Math.random() * from.reduce((n, b) => n + Math.sqrt(b.share || 0.01), 0);
    return from.find((b) => (at -= Math.sqrt(b.share || 0.01)) <= 0) || from[0];
  };
  return [pick(LD_FAR, last && last[0] && last[0].gun), pick(LD_NEAR, last && last[1] && last[1].gun)];
}
function ldPairSheet(t, page) {
  let pair = null;
  const deal = () => { pair = ldDeal(ldList({ few: t.few }, page).list, pair); };
  return ldLayer('Two for me · ' + ldName(page), (box) => {
    const x = ldPage(page);
    if (!pair && x.data) deal();
    ldFresh(box, JSON.stringify([pair, x.state, ldMineKey()]), () => (!pair ? [h('div.ldEmpty', null, ...ldEmpty(x).map((w, i) => h(i ? 'span.sub' : 'b', null, w)))] : [
      h('div.ldPair', null, ['For range', 'For close up'].map((w, i) => h('div', null, h('span.sub', null, w), pair[i] ? ldCard({ ...pair[i], game: ldGame(page) }, 0, { big: true }) : h('div.ldEmpty', null, h('span.sub', null, 'None in this list'))))),
      h('div.ldFoot', null, h('button.pill', { onclick: () => { deal(); ldNews(); } }, icon('repeat'), 'Another pair'))]));
  });
}

/* ---------- Type your own ---------- */

const ldPlain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// The guns and attachments the site has named so far, for the buttons under a box. Typing something else always works.
function ldGuns(game) {
  const out = new Map(), add = (b) => { if (b.slug && !b.apex && !out.has(b.slug)) out.set(b.slug, { gun: b.gun, slug: b.slug, cls: b.cls }); };
  for (const b of ((ldPage(game + 'Guns').data || {}).guns || [])) add(b);
  for (const [id] of LD_PAGES) if (ldGame(id) === game) for (const b of (((LD.got[id] || {}).data || {}).builds || [])) add(b);
  return [...out.values()];
}
function ldFits(game, slug, slot) {
  const d = slug ? ldPage('gun:' + game + ':' + slug).data : null;
  return d ? (d.fits || []).filter((x) => x[0] === slot).map((x) => x[1]) : [];
}
function ldEdit(was) {
  const b = was ? { ...was } : { game: 'wz', slug: '', cls: '', parts: [] }, inputs = {};
  // Every slot this build has, whether the form knows it or not, so that changing one thing never loses another.
  const parts = b.parts || [], slots = [...new Set([...LD_SLOTS, ...LD_MORE, ...parts.map((p) => p[0])])], boxes = {};
  const first = (s) => parts.find((p) => p[0] === s), rest = parts.filter((p) => first(p[0]) !== p);
  let on = 'gun';
  const chips = h('div.itTabs.ldOffer'), keys = h('div'), note = h('span.sub', null, '');
  const box = (id, label, value, max) => {
    const i = h('input.itInput', { type: 'text', value: value || '', placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: false, maxLength: max, onfocus: () => pick(id), onclick: () => pick(id), oninput: () => { setText(note, ''); if (id === 'gun') known(); offer(); } });
    if (id === 'note') i.dataset.sentence = '1'; else i.dataset.words = '1';
    inputs[id] = i;
    return boxes[id] = h('label.ldBox', null, h('span.sub', null, label), i);
  };
  const known = () => { const g = ldGuns(b.game).find((x) => ldPlain(x.gun) === ldPlain(inputs.gun.value)); b.slug = g ? g.slug : ''; b.cls = g ? g.cls : ''; };
  const pick = (id) => { if (on !== id || !keys.firstChild) { on = id; keys.replaceChildren(touchKeys(inputs[id])); offer(); } };
  const offer = () => {
    for (const s of slots) if (!LD_SLOTS.includes(s)) boxes[s].hidden = !inputs[s].value && on !== s && !first(s) && !ldFits(b.game, b.slug, s).length;
    const slot = slots.find((s) => s === on), typed = ldPlain(inputs[on] && inputs[on].value);
    const all = on === 'gun' ? ldGuns(b.game).map((g) => g.gun) : slot ? ldFits(b.game, b.slug, slot) : [];
    const some = all.filter((x) => !typed || ldPlain(x).includes(typed)), list = (some.length && !all.some((x) => ldPlain(x) === typed) ? some : all).slice(0, 14);
    const words = !slot ? '' : !b.slug ? 'Pick a gun from the list to see what fits it, or just type.' : list.length ? '' : 'Reading what fits it, or just type.';
    ldFresh(chips, JSON.stringify([on, list, words]), () => (list.length ? list.map((x) => h('button.itTab', { onpointerdown: (e) => e.preventDefault(), onclick: () => { inputs[on].value = x; if (on === 'gun') known(); offer(); } }, x)) : [h('span.sub', null, words || (on === 'note' ? 'Anything to remember, such as a sensitivity.' : on === 'name' ? 'Your own name for it. The gun is used when this is empty.' : 'Type a gun.'))]));
  };
  const games = h('div.itTabs'), drawGames = () => games.replaceChildren(...[['wz', 'Warzone'], ['mw', 'MW4']].map(([id, name]) => ldChip(b.game === id, name, () => { b.game = id; known(); drawGames(); offer(); })));
  const save = async () => {
    if (!inputs.gun.value.trim()) { setText(note, 'Give it a gun first.'); inputs.gun.focus(); return; }
    const r = await act('loadouts', 'save', { id: b.id, name: inputs.name.value, note: inputs.note.value, gun: inputs.gun.value, slug: b.slug, cls: b.cls, game: b.game, parts: slots.map((s) => [s, inputs[s].value]).concat(rest) });
    if (r) { pop.close(); toast('Saved in My loadouts.'); }
  };
  const part = (s) => (first(s) || [])[1];
  const pop = popup(was ? 'Change this loadout' : 'Type your own', [h('button.pill', { onclick: save }, icon('check'), 'Save')]);
  if (!pop.node.classList.contains('sheetLayer')) pop.node.classList.add('wide');
  pop.body.classList.add('ldSheet', 'ldEdit');
  pop.body.append(h('div.ldForm', null, box('gun', 'Gun', b.gun, 40), box('name', 'Your name for it', b.name, 40), box('note', 'Note', b.note, 200), games, slots.map((s) => box(s, s, part(s), 60))), note, chips, keys);
  LD.open = [...(LD.open || []), { pop, draw: () => { if (pop.body.isConnected) offer(); } }];
  drawGames();
  pick('gun');
  setTimeout(() => inputs.gun.focus(), 50);
  return pop;
}

/* ---------- The game running, and the message about your guns ---------- */

// Warzone and MW4 start from one app called Call of Duty; older games in the series are left alone.
const LD_COD = (name) => { const n = String(name || '').replace(/[®™©]/g, '').trim(); return /^call of duty$/i.test(n) || /warzone/i.test(n) || /modern warfare (4|iv)\b/i.test(n); };
function ldRunning(d) {
  const on = ((d || S.data).games || {}).running;
  if (!on) return null; // the companion has only just started
  if (!on.length) return false;
  if (on.includes('steam:1938090')) return true;
  if (!GM.games.length) { gmLoad(); return null; }
  return GM.games.some((g) => on.includes(g.key) && LD_COD(g.name));
}
// The page a tile shows now: My loadouts while the game runs, if asked for and not tapped away from.
function ldShown(t, d) {
  if (t.onGame && LD.on && !LD.over[t.id] && ldMine(d).length) return LD_MINE;
  return t.builds === LD_MINE || LD_PAGES.some((p) => p[0] === t.builds) ? t.builds : 'wz';
}
const ldTiles = () => tilesOfType('loadouts');
const ldAlerting = () => ldTiles().some((t) => t.alert);
keepService('loadouts', () => ldOpen() || ldAlerting());
keepService('games', () => ldTiles().some((t) => t.onGame));

ALERT_NAMES.loadouts = 'COD loadouts';
SOUND_KINDS.push(['loadouts', 'A gun of yours changes', 'COD loadouts']);
SOUND_PARTS.loadouts = [['buffed', 'A gun of yours is buffed'], ['nerfed', 'A gun of yours is nerfed'], ['out', 'It leaves the top builds']];
SOUND_DEFAULTS.loadouts = 'resupply'; // heard once the message itself is switched on
SOUND_SUGGEST.loadouts = 'resupply';
const LD_WORDS = { buffed: ['GUN BUFFED', '⬆️', '#4cc38a'], nerfed: ['GUN NERFED', '⬇️', '#ff6b5e'], out: ['OUT OF THE TOP BUILDS', '📉', '#e0a100'] };
function ldTick() {
  if (popout || !S.config || S.editing || (inWidget && !slotIsReal())) return;
  const was = LD.on;
  const runs = ldTiles().some((t) => t.onGame) ? ldRunning() : null;
  if (runs !== null || !ldTiles().some((t) => t.onGame)) LD.on = runs; // not known for a moment: as it was
  if (was !== LD.on) {
    if (!LD.on) LD.over = {};
    update();
    const t = LD.on && was === false && ldTiles().find((x) => x.onGame === 'open');
    if (t && ldMine().length && $('sheet').hidden) ldSheet(t, LD_MINE);
  }
  if (!ldAlerting() || $('devAlert')) return;
  const x = (ldData().news || []).find((n) => !LD['told:' + n.id]);
  if (!x) return;
  LD['told:' + x.id] = true;
  api('do', { service: 'loadouts', action: 'told', args: { id: x.id } }).catch(() => {});
  const [word, mark, color] = LD_WORDS[x.what] || LD_WORDS.out;
  devAlert({ kind: 'loadouts', mark, word, line: x.gun, sub: [x.game === 'mw' ? 'MW4' : 'Warzone', x.day].filter(Boolean).join(' · '), color, tap: () => ldGunSheet(x.game, x.slug, x.gun) });
  alertSound('loadouts', x.what + ':' + x.id, '', x.gun);
}
setInterval(() => { try { ldTick(); } catch (e) { console.error(e); } }, 5000);
setInterval(() => { if (ldOpen()) { const k = JSON.stringify(ldData()); if (k !== ldSeen) { ldSeen = k; ldNews(); } } }, 1000);

/* ---------- The tile ---------- */

const ldGo = (t, page) => { if (t.onGame && LD.on) LD.over[t.id] = true; tileSave(t, { builds: page === 'wz' ? undefined : page }); };
function ldOptions(t) {
  return openSheet('COD loadouts', async () => [
    { heading: 'Show' }, ...[...LD_PAGES.map(([id, game, name]) => [id, game + ': ' + name.toLowerCase()]), [LD_MINE, 'My loadouts']].map(([id, name]) => ({ title: name, icon: id === LD_MINE ? 'star' : 'game', active: ldShown(t) === id, tap: () => ldGo(t, id) })),
    { heading: 'Guns' }, ...[['', 'All guns'], ...LD_CLASSES.slice(0, 6)].map(([id, name]) => ({ title: name, icon: 'list', active: (t.cls || '') === id, tap: () => tileSave(t, { cls: id }) })),
    { heading: 'Order' }, ...[['', 'Most kills first'], ['kd', 'Best K/D first']].map(([id, name]) => ({ title: name, icon: 'sort' in ICONS ? 'sort' : 'list', active: (t.order || '') === id, tap: () => tileSave(t, { order: id }) })),
    { heading: 'More', note: LD_ABOUT },
    { title: 'Pick two for me', sub: 'One gun for range, one for close up', icon: 'repeat', tap: () => setTimeout(() => ldPairSheet(t, ldShown(t) === LD_MINE ? 'wz' : ldShown(t))) },
    { title: 'Type your own', sub: 'It goes in My loadouts', icon: 'add', tap: () => setTimeout(() => ldEdit()) },
    { title: 'See the whole list', icon: 'full', tap: () => setTimeout(() => ldSheet(t)) }]);
}

function ldSummary(d, t) {
  const page = ldShown(t, d);
  if (page === LD_MINE) { const m = ldMine(d); return m.length ? m[0].name || m[0].gun : 'Nothing saved yet'; }
  const x = ldPage(page), b = ldList(t, page).list[0];
  return b ? b.gun + ' ' + (t.order === 'kd' ? ldKd(b.kd) + ' K/D' : ldPct(b.share)) : x.data ? 'None of that kind' : ldEmpty(x)[0];
}

TYPES.loadouts = {
  fields: [['label', 'Title', 'text'],
    ['builds', 'Show', 'select', () => [['', 'Warzone: all'], ['br', 'Warzone: Battle Royale'], ['res', 'Warzone: Resurgence'], ['mw', 'MW4: Multiplayer'], [LD_MINE, 'My loadouts']]],
    ['cls', 'Only this kind of gun', 'select', () => [['', 'All guns'], ...LD_CLASSES.slice(0, 6)]],
    ['order', 'Order by', 'select', () => [['', 'Most kills'], ['kd', 'Best K/D']]],
    ['few', 'Leave out builds with few players (their K/D says little)', 'select', () => [['', 'Under 1,000 players'], ['2000', 'Under 2,000 players'], ['5000', 'Under 5,000 players'], ['all', 'Show them all']]],
    ['onGame', 'When Warzone or MW4 starts', 'select', () => [['', 'Change nothing'], ['tile', 'This tile shows My loadouts'], ['open', 'My loadouts opens over the tiles']]],
    ['alert', 'Tell me when a gun in My loadouts is buffed, nerfed or leaves the top builds (looks once a day, at the first 12 guns)', 'check']],
  share: ['builds', 'cls', 'order', 'few', 'onGame'],
  compact: { label: 'COD loadouts', icon: 'game', when: (s) => s.w <= 3 || s.h <= 1, summary: (d, t) => ldSummary(d, t) },
  build(t, node, spot) {
    const small = spot.h <= 2, wide = spot.w >= 9 && !small;
    const title = h('b'), chips = h('div.itTabs.ldTabs' + (spot.w < 13 ? '.short' : '')), body = h('div.ldGrid.fit'), foot = h('span.sub.ldLine'), more = h('button.foodMore', { hidden: true, onclick: () => ldSheet(t) });
    node.classList.add('ldTile');
    node.classList.toggle('small', small);
    node.append(...(small ? [body] : [h('div.top', null, icon('game'), title, wide ? chips : h('span.sub.ldPageName'), more, press('settings', 'What this shows', () => ldOptions(t))), body, foot]));
    let key = '', size = '';
    // Long names go on a line of their own; a card that then runs over gets smaller letters rather than a cut-off build.
    // Measured again when the tile has another height than last time (a new layout settles after the first drawing).
    const fit = () => {
      size = body.clientHeight + '|' + body.clientWidth;
      for (const c of body.children) c.classList.remove('tight');
      for (const c of [...body.children].filter((x) => x.lastChild.offsetTop + x.lastChild.scrollHeight > x.clientHeight - 10)) if (c.classList.contains('ldCard')) c.classList.add('tight');
    };
    return (d) => {
      if (t.onGame) void (d.games || {}).running;
      const page = ldShown(t, d), mine = page === LD_MINE, x = mine ? {} : ldPage(page), saved = ldMine(d);
      const next = JSON.stringify([page, mine || [x.state, x.lost, !!x.data], saved, mine ? 0 : Math.floor(Date.now() / 600000)]);
      if (next === key) { if (size !== body.clientHeight + '|' + body.clientWidth) fit(); return; }
      key = next;
      const { list, hidden } = mine ? { list: saved, hidden: 0 } : ldList(t, page);
      const across = Math.max(1, Math.floor((spot.w * CELL - 26) / 350)), room = spot.h * CELL - (small ? 22 : 118), most = Math.max(1, Math.floor((room + 10) / 156)), fits = across * most;
      const rows = Math.max(1, Math.min(most, Math.ceil(list.length / across))); // few builds: taller cards, with the slots named
      body.classList.toggle('list', room / rows >= 200);
      setText(title, t.label || 'COD loadouts');
      if (wide) chips.replaceChildren(...LD_PAGES.map(([id]) => ldChip(page === id, spot.w >= 13 ? ldName(id) : LD_SHORT[id], () => ldGo(t, id))), ldChip(mine, 'Mine', () => ldGo(t, LD_MINE)));
      else if (!small) setText(node.querySelector('.ldPageName'), spot.w >= 6 ? ldName(page) : '');
      more.hidden = list.length <= fits;
      setText(more, '+' + (list.length - fits) + (spot.w < 13 ? '' : ' more'));
      body.style.setProperty('--across', String(Math.min(across, Math.max(1, list.length))));
      body.style.setProperty('--rows', String(rows));
      const why = mine ? ['Nothing saved yet', 'Star a build, or type your own in this tile\'s menu.'] : x.data ? ['No build of that kind', hidden ? 'All ' + hidden + ' have under ' + ldFew(t).toLocaleString() + ' players.' : 'It is not among the 24 most used.'] : ldEmpty(x);
      body.replaceChildren(...(list.length ? list.slice(0, fits).map((b, i) => ldCard(mine ? b : { ...b, game: ldGame(page) }, mine || small ? 0 : i + 1, { mine, kd: t.order === 'kd', noStar: small })) : [h('div.ldEmpty', null, h('b', null, why[0]), h('span.sub', null, why[1]))]));
      fit();
      setText(foot, mine ? 'Kept on this PC' : [ldLine(x), spot.w >= 6 || !x.data ? 'Player stats: ggranked' : 'ggranked', spot.w >= 9 && hidden && list.length ? hidden + ' under ' + ldFew(t).toLocaleString() + ' players left out' : ''].filter(Boolean).join(' · '));
    };
  }
};
CATALOG.push(['Games and controllers', 'COD loadouts', 'game', { type: 'loadouts', w: 9, h: 5 }],
  ['Games and controllers', 'My COD loadouts', 'star', { type: 'loadouts', builds: LD_MINE, w: 6, h: 4 }]);

/* ---------- Top bar part (bar.js): the top build, or the first of yours ---------- */
barPart('loadouts', { label: 'COD loadout', group: 'Games and controllers', icon: 'game', cells: 3,
  fields: [['builds', 'Show', 'select', () => [['', 'Top build: Warzone'], ['br', 'Top build: Battle Royale'], ['res', 'Top build: Resurgence'], ['mw', 'Top build: Multiplayer'], [LD_MINE, 'First of My loadouts']]]],
  render(node, x) {
    const text = h('span.bpText');
    node.append(icon('game'), text);
    return (d) => { const page = x.builds || 'wz', s = page === LD_MINE ? (ldMine(d).length ? ldSummary(d, { builds: page }) : '') : ldPage(page).data ? ldSummary(d, { builds: page }) : ''; setText(text, s); node.hidden = !s; };
  },
  tap: (x) => ldSheet({ id: 'bar-' + x.id, builds: x.builds }) });

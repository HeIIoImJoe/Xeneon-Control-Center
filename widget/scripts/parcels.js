// Parcels: Shop (which follows the orders in your e-mail), Amazon, and tracking numbers added by hand (Royal Mail, DPD, Evri, UPS...).

const PARCEL_STEPS = [['ordered', 'Ordered', '🧾'], ['transit', 'On its way', '🚚'], ['out', 'Out for delivery', '📍'], ['delivered', 'Delivered', '📦']];
const PARCEL_LOOK = { ordered: ['Preparing', '🧾'], transit: ['On its way', '🚚'], collect: ['Ready to collect', '🏪'], out: ['Out for delivery', '📍'], delivered: ['Delivered', '📦'], problem: ['Needs a look', '⚠️'] };
const PARCEL_SOURCE = { shop: 'Shop', amazon: 'Amazon', manual: 'Tracking number' };
const parcelList = (d) => (((d || S.data).parcels || {}).parcels) || [];
const parcelStep = (p) => p.stage === 'collect' ? 2 : p.stage === 'problem' ? 1 : Math.max(0, PARCEL_STEPS.findIndex((s) => s[0] === p.stage));
const parcelColor = (p) => p.color || (p.source === 'amazon' ? '#ff9900' : p.source === 'shop' ? '#5a31f4' : 'var(--accent)');
// "Royal Mail Tracked 48" is a carrier too; Shop and Amazon parcels say who sent them when the carrier is not known yet.
const parcelBy = (p) => p.carrier || PARCEL_SOURCE[p.source] || '';

function parcelAgo(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

// With no parcel to show: '' when something was read and there is none, or else why nobody can say yet.
function parcelWhy(d) {
  const p = (d || S.data).parcels, sites = parcelSites(d), any = (state) => sites.some((s) => s.state === state);
  if (!p) return 'Loading...';
  if (p.error && !p.sites) return 'Not answering';
  if (any('on') || p.numbers) return '';
  return any('off') || any('signing') ? 'Checking...' : any('error') ? 'Not answering' : any('signedOut') ? 'Signed out' : 'Nothing followed';
}
const PARCEL_WHY = { '': 'No parcels on the way', 'Loading...': 'Loading...', 'Checking...': 'Looking for parcels...', 'Not answering': 'Could not check for parcels', 'Signed out': 'Signed out', 'Nothing followed': 'Nothing followed yet' };

// Small tiles and switches: what is happening with the most pressing parcel.
function parcelSummary(d) {
  const n = (stage) => parcelList(d).filter((p) => p.stage === stage).length;
  const going = n('transit') + n('ordered');
  return n('out') ? n('out') + ' out for delivery' : n('collect') ? n('collect') + ' ready to collect' : n('problem') ? n('problem') + (n('problem') === 1 ? ' needs a look' : ' need a look')
    : going ? going + ' on its way' : parcelWhy(d) || 'Nothing on its way';
}

// The same for a tile with room: "1 to collect · 2 on the way".
function parcelCounts(list) {
  const n = (...stages) => list.filter((p) => stages.includes(p.stage)).length, problem = n('problem');
  return [[problem, problem === 1 ? ' needs a look' : ' need a look'], [n('collect'), ' to collect'], [n('out', 'transit', 'ordered'), ' on the way']].filter(([x]) => x).map(([x, words]) => x + words).join(' · ');
}

// A pop-up when a parcel is out for delivery, ready to collect, delivered, or has a problem.
const PARCEL_WORDS = { out: 'OUT FOR DELIVERY', delivered: 'DELIVERED', collect: 'READY TO COLLECT', problem: 'PARCEL UPDATE', transit: 'DISPATCHED' };
// Smaller pop-ups for every other tracking update ("Arrived at the depot"), unless a parcel tile says big steps only.
let parcelSeen = null, parcelSaid = {};
watchFor({ group: 'Parcels', needs: ['parcels'], events: { 'parcel:out': { label: 'A parcel is out for delivery' }, 'parcel:delivered': { label: 'A parcel is delivered' }, 'parcel:collect': { label: 'A parcel is ready to collect' } } });

/* "Might send it back": kept with the layout, as delivered parcels leave the list by themselves the next day. */
const parcelBacks = () => (S.config && S.config.parcelReturns) || [];
const parcelBackDay = (x) => new Date(x.until).toLocaleDateString([], { day: 'numeric', month: 'short' });
function parcelBackSave(list) { if (list.length) S.config.parcelReturns = list; else delete S.config.parcelReturns; save(); update(); }
function parcelBackAdd(p, days) {
  const end = new Date(p.updated || Date.now());
  end.setDate(end.getDate() + days);
  end.setHours(23, 59, 0, 0);
  const x = { key: p.key, title: (p.title || 'Parcel').slice(0, 80), by: p.seller || parcelBy(p), until: +end };
  parcelBackSave([...parcelBacks().filter((y) => y.key !== p.key), x].slice(-30));
  toast('It stays on the tile as "Return by ' + parcelBackDay(x) + '". You are told three days before.');
}
const parcelBackDone = (x) => parcelBackSave(parcelBacks().filter((y) => y.key !== x.key));
const parcelBackSheet = (x) => openSheet(x.title, async () => [{ heading: 'Return by ' + parcelBackDay(x), note: [x.by, 'counted from the day it arrived'].filter(Boolean).join(' · ') },
  { title: 'Sent back, or keeping it', sub: 'Takes the reminder off', icon: 'check', tap: () => parcelBackDone(x) }]);
function parcelBackTick() {
  if (!parcelBacks().length || S.editing || (inWidget && !slotIsReal())) return;
  const now = Date.now();
  if (parcelBacks().some((x) => now > x.until + 3 * 86400000)) parcelBackSave(parcelBacks().filter((x) => now <= x.until + 3 * 86400000)); // the day has gone
  if (new Date().getHours() < 9) return;
  for (const x of parcelBacks()) {
    if (x.told || now > x.until || x.until - now > 3 * 86400000) continue;
    x.told = true;
    save();
    queueAlert({ sport: 'parcels', mark: '\u21a9\ufe0f', word: 'SEND BACK BY ' + parcelBackDay(x).toUpperCase(), line: x.title, sub: x.by, sound: true, tap: () => parcelBackSheet(x) });
  }
}
const parcelBackRow = (x) => h('button.parcelRow.return', { onclick: () => parcelBackSheet(x) }, h('span.parcelEmoji', null, '\u21a9\ufe0f'),
  h('span.parcelText', null, h('span.parcelTitle', null, h('span.parcelBy', null, x.by || 'Return'), h('span.parcelName', null, x.title)), h('b.parcelStage', null, 'Return by ' + parcelBackDay(x)),
    h('span.parcelDetail', null, x.until < Date.now() ? 'That day has gone' : Math.ceil((x.until - Date.now()) / 86400000) + ' days left')));
function checkParcels() {
  parcelBackTick();
  const list = parcelList();
  const first = parcelSeen === null;
  if (first) parcelSeen = {};
  const tiles = ((panel() || {}).tiles || []).filter((t) => t.type === 'parcels');
  const everyUpdate = tiles.length ? tiles.some((t) => !t.bigOnly) : true;
  for (const p of list) {
    const was = parcelSeen[p.key], said = parcelSaid[p.key], now = p.detail || p.headline || '';
    parcelSeen[p.key] = p.stage;
    // "Could not read the page this time" is not news, and must not make the next real read look new either.
    const placeholder = !now || /^(No news yet|Not found yet|Waiting for tracking details|Could not read|.* does not know this number)/.test(now);
    if (!placeholder) parcelSaid[p.key] = now;
    if (!first && was === p.stage && said !== undefined && !placeholder && now !== said && everyUpdate && p.stage !== 'delivered') {
      const alert = { sport: 'parcels', mark: (PARCEL_LOOK[p.stage] || PARCEL_LOOK.ordered)[1], team: { color: parcelColor(p) }, word: 'TRACKING UPDATE',
        line: parcelBy(p) + ' · ' + (p.title || 'Parcel').slice(0, 60), sub: now.slice(0, 140), small: true, sound: true, tap: () => parcelSheet(p) };
      if (typeof queueAlert === 'function') queueAlert(alert); else toast(alert.word + ': ' + alert.sub);
      continue;
    }
    if (first || was === p.stage || !PARCEL_WORDS[p.stage]) continue;
    if (was === undefined && p.stage !== 'out' && p.stage !== 'problem') continue; // a new parcel already on its way is no news
    if (p.stage === 'transit' && was !== 'ordered') continue;
    if (['out', 'delivered', 'collect'].includes(p.stage)) happened('parcel:' + p.stage);
    const alert = {
      sport: 'parcels', mark: PARCEL_LOOK[p.stage][1], team: { color: parcelColor(p) }, word: PARCEL_WORDS[p.stage],
      line: parcelBy(p) + (p.seller && p.seller !== parcelBy(p) ? ' · ' + p.seller : ''),
      sub: [p.title, p.detail || p.headline].filter(Boolean).join(' · ').slice(0, 140),
      big: p.stage === 'out' || p.stage === 'delivered', small: p.stage === 'transit', sound: true, tap: () => parcelSheet(p),
      more: p.stage === 'delivered' ? doorButton('parcels') : null
    };
    if (typeof queueAlert === 'function') queueAlert(alert);
    else toast(alert.word + ': ' + alert.sub);
  }
}

// The tiles whose settings hold this parcel's own number. A number followed from another panel's tile is not ours to remove.
const parcelBare = (line) => line.replace(/^\s*[A-Za-z ]+:/, '').split(',')[0].replace(/\s/g, '').toUpperCase();
const parcelOwn = (p) => p.source === 'manual' && p.tracking && tilesOfType('parcels').some((t) => (t.numbers || '').split('\n').some((x) => parcelBare(x) === p.tracking.toUpperCase()));
function parcelRemove(p) {
  const changed = tilesOfType('parcels').filter((t) => {
    const lines = (t.numbers || '').split('\n'), kept = lines.filter((x) => parcelBare(x) !== p.tracking.toUpperCase());
    t.numbers = kept.join('\n');
    return kept.length < lines.length;
  });
  if (!changed.length) return;
  save();
  changed.forEach(parcelSend);
  toast('Removed. It is no longer followed.');
}

// Everything known about one parcel.
function parcelSheet(p) {
  return openSheet(p.title || 'Parcel', async () => {
    const now = parcelList().find((x) => x.key === p.key) || p;
    const rows = [{ heading: PARCEL_LOOK[now.stage][0] + ' · ' + parcelBy(now), note: [now.headline !== PARCEL_LOOK[now.stage][0] ? now.headline : '', now.eta ? 'Due ' + now.eta : ''].filter(Boolean).join(' · ') }];
    for (const e of now.events || []) rows.push({ title: e.text || '', sub: e.at || '', icon: e.stage === 'delivered' ? 'check' : e.stage === 'problem' ? 'warning' : 'parcel', stay: true });
    if (!(now.events || []).length && now.detail) rows.push({ title: now.detail, sub: parcelAgo(now.updated), icon: 'parcel', stay: true });
    if (now.link) rows.push({ title: 'Open the tracking page', sub: 'In your browser on the PC', icon: 'open', tap: () => act('parcels', 'open', { key: now.key }) });
    if (now.stage === 'delivered') {
      const back = parcelBacks().find((x) => x.key === now.key);
      rows.push({ heading: 'Might send it back?', note: 'Counted from the day it arrived. The shop says how long you really have' }, ...(back ? [{ title: 'Return by ' + parcelBackDay(back), sub: 'Tap to take the reminder off', icon: 'check', active: true, tap: () => parcelBackDone(back) }]
        : [14, 30].map((days) => ({ title: 'Remind me: ' + days + ' days', sub: 'A pop-up three days before', icon: 'calendar', tap: () => parcelBackAdd(now, days) }))));
      rows.push({ heading: 'This parcel' });
    }
    const own = parcelOwn(now);
    if (own) rows.push({ title: 'Remove this tracking number', sub: 'Stops following it', icon: 'trash', confirm: true, tap: () => parcelRemove(now) });
    rows.push({ title: 'Hide this parcel', sub: 'Until the panel restarts', icon: 'close', tap: () => act('parcels', 'dismiss', { key: now.key }) });
    return rows;
  });
}

const PARCEL_SITE_WORDS = { on: 'Following your orders', signedOut: 'Signed out', signing: 'Signing in...', off: 'Starting...', stopped: 'Not following' };
function parcelSites(d) {
  return ((((d || S.data).parcels || {}).sites) || []).map((s) => ({ ...s, ok: s.state === 'on', words: s.state === 'error' ? s.note || 'Not answering' : PARCEL_SITE_WORDS[s.state] || s.state }));
}

// The list gets a class once drawn, so pass-c.css can let its long notes wrap instead of cutting them off.
async function parcelSettings(t) {
  await openSheet('Parcel tracking', async () => {
    const rows = [{ heading: 'Where parcels come from', note: 'Shop follows the orders it finds in your e-mail; Amazon is read from Your Orders' }];
    for (const s of parcelSites()) {
      rows.push({ title: s.name, sub: s.words + (s.ok ? '' : ' · tap to sign in'), icon: s.ok ? 'check' : 'person', active: s.ok,
        tap: () => { act('parcels', 'signin', { site: s.id }); toast('Sign in to ' + s.name + ' in the Edge window on your PC, then close it.'); } });
      if (s.state !== 'stopped') rows.push({ title: 'Stop following ' + s.name, sub: 'Its parcels leave the panel', icon: 'close', confirm: true, tap: () => act('parcels', 'stop', { site: s.id }) });
    }
    rows.push({ heading: 'Tracking numbers', note: 'Add them in a parcel tile\'s settings, one per line. Royal Mail, Parcelforce, DPD, Evri, UPS, Yodel, DHL, InPost and FedEx' },
      ...(t ? [{ title: 'Add a tracking number', sub: 'Typed, or pasted from what you copied on the PC', icon: 'add', tap: () => parcelAdd(t) }] : []),
      { title: 'Check everything now', sub: 'Otherwise every few minutes', icon: 'repeat', tap: () => { act('parcels', 'refresh'); toast('Checking your parcels'); } });
    return rows;
  });
  const list = [...$('sheet').querySelectorAll('.rows')].pop();
  if (list) list.classList.add('parcelSheetList');
}

menus.parcels = ['Parcel tracking', 'parcel', () => parcelSettings()];

// "Due Tomorrow by 9 pm": the carrier's own words, on the row unless it already says them.
function parcelDue(p) {
  const eta = typeof p.eta === 'string' ? p.eta.trim() : '';
  if (!eta || p.stage === 'delivered' || (p.headline || '').toLowerCase().includes(eta.toLowerCase()) || (p.detail || '').toLowerCase().includes(eta.toLowerCase())) return '';
  return /^(due|arriving|expected|estimated|by|delivery)\b/i.test(eta) ? eta[0].toUpperCase() + eta.slice(1) : 'Due ' + eta;
}

function parcelRow(p, history, narrow) {
  const step = parcelStep(p), look = PARCEL_LOOK[p.stage] || PARCEL_LOOK.ordered, due = parcelDue(p);
  // The first event is usually the line above it again.
  const past = history ? (p.events || []).filter((e) => e.text && e.text !== p.detail && e.text !== p.headline).slice(0, history) : [];
  return h('button.parcelRow.' + p.stage, { style: { '--parcel': parcelColor(p) }, onclick: () => parcelSheet(p) },
    h('span.parcelEmoji', null, look[1]),
    h('span.parcelText', null,
      h('span.parcelTitle', null, h('span.parcelBy', null, parcelBy(p)), h('span.parcelName', null, p.title || 'Parcel')),
      h('b.parcelStage', null, p.stage === 'transit' || p.stage === 'ordered' ? p.headline || look[0] : look[0]),
      h('span.parcelDetail', null, [narrow ? due : '', p.stage === 'transit' || p.stage === 'ordered' ? '' : p.headline !== look[0] ? p.headline : '', p.detail].filter(Boolean).join(' · ') || parcelAgo(p.updated))),
    h('span.parcelSide', null, due && !narrow ? h('b.parcelDue', null, due) : null,
      h('span.parcelBar', { style: { '--at': String(step / (PARCEL_STEPS.length - 1)) } }, PARCEL_STEPS.map((s, i) => h('i' + (i <= step ? '.on' : ''))))),
    past.length ? h('span.parcelPast', null, past.map((e) => h('span', null, h('em', null, e.at || ''), h('span', null, e.text)))) : null);
}

const parcelSent = {}; // tile id -> the numbers the companion has taken
// Tracking numbers added on the panel: the same list as the one in the tile's settings, one per line.
function parcelSend(t) {
  const text = (t.numbers || '').trim();
  if (parcelSent[t.id] === text) return;
  parcelSent[t.id] = text;
  act('parcels', 'numbers', { tile: t.id, text }).then((r) => { if (r === undefined) delete parcelSent[t.id]; }); // not taken: sent again next time
}
function parcelAdd(tile) {
  const pop = popup('Add a tracking number');
  const box = h('input.itInput', { type: 'text', placeholder: 'Tracking number', 'aria-label': 'Tracking number', autocomplete: 'off', spellcheck: false, maxLength: 60, onkeydown: (e) => { if (e.key === 'Enter') add(); } });
  const name = h('input.itInput', { type: 'text', placeholder: 'What it is (optional)', 'aria-label': 'What it is', autocomplete: 'off', maxLength: 40, onkeydown: (e) => { if (e.key === 'Enter') add(); } });
  name.dataset.words = '1'; // a capital only at the start of each word
  const keys = h('div'), say = h('span.sub', null, 'It joins the numbers in this tile\'s settings, where you can also take it off again.');
  const show = (input) => keys.replaceChildren(touchKeys(input));
  box.onfocus = () => show(box);
  name.onfocus = () => show(name);
  const add = () => {
    const number = box.value.trim().replace(/[\r\n,]+/g, ' ');
    if (!/\d/.test(number) || number.replace(/[^a-z0-9]/gi, '').length < 6) { say.textContent = 'That does not look like a tracking number yet.'; return; }
    const t = tilesOfType('parcels').find((x) => x.id === tile.id); // the layout may have been read again since this opened
    if (!t) { say.textContent = 'This tile is no longer on the panel, so the number was not added.'; return; }
    const lines = (t.numbers || '').split('\n').map((x) => x.trim()).filter(Boolean);
    const bare = (x) => x.split(',')[0].replace(/\s/g, '').toUpperCase();
    if (lines.some((x) => bare(x) === bare(number))) { say.textContent = 'That number is already on this tile.'; return; }
    t.numbers = [...lines, number + (name.value.trim() ? ', ' + name.value.trim().replace(/,/g, ' ') : '')].join('\n');
    save();
    parcelSend(t);
    pop.close();
    toast('Added. Its tracking shows here once the carrier answers.');
  };
  // Read only on this tap, and only a tracking number leaves the companion: what else was copied stays there, unread by the panel.
  const paste = async () => {
    say.textContent = 'Looking at what you copied...';
    const r = await act('parcels', 'paste');
    if (!say.isConnected) return;
    const found = (r && r.found) || [];
    if (!found.length) { say.textContent = (r && r.error) || 'The clipboard could not be read.'; return; }
    box.value = found[0].number;
    say.textContent = found.length > 1 ? 'More than one number was found. Pick the one you want, then tap Add.' : 'Looks like ' + found[0].carrier + '. Tap Add to follow it.';
    if (found.length > 1) say.append(h('span.parcelFound', null, found.map((x, i) => h('button.itTab' + (i ? '' : '.on'), { onclick: (e) => { box.value = x.number; for (const b of e.currentTarget.parentElement.children) b.classList.toggle('on', b === e.currentTarget); } }, x.carrier + ' ' + x.number))));
  };
  pop.body.append(h('div.itForm', null, box, name, h('button.pill', { onclick: add }, 'Add'), h('button.pill.quiet', { onclick: paste, 'aria-label': 'Paste what I copied on the PC' }, 'Paste')), say, keys);
  show(box);
  setTimeout(() => box.focus(), 50);
}

// The scrolling line: every parcel, round and round.
function parcelTicker(list) {
  const items = list.map((p) => h('span.parcelTick.' + p.stage, { style: { '--parcel': parcelColor(p) }, onclick: () => parcelSheet(p) },
    h('span', null, (PARCEL_LOOK[p.stage] || PARCEL_LOOK.ordered)[1]), h('b', null, parcelBy(p)), h('span', null, (p.title || 'Parcel').slice(0, 48)),
    h('em', null, p.stage === 'transit' || p.stage === 'ordered' ? p.headline : PARCEL_LOOK[p.stage][0]), p.detail ? h('span.sub', null, p.detail) : null));
  const run = h('div.parcelRun', null, ...items, ...items.map((x) => { const c = x.cloneNode(true); c.onclick = x.onclick; return c; }));
  run.style.setProperty('--secs', String(Math.max(20, list.length * 9)) + 's');
  return h('div.parcelTicker', null, run);
}

TYPES.parcels = {
  fields: [['label', 'Title', 'text'], ['style', 'Show as', 'select', () => [['', 'A list'], ['ticker', 'A scrolling ticker']]],
    ['numbers', 'Tracking numbers, one per line. Add a name after a comma ("AB123456789GB, New boots"), or the carrier first if it is not found ("dpd: 1550...")', 'textarea'],
    ['delivered', 'Hide parcels delivered today', 'check'],
    ['bigOnly', 'Pop up only for the big steps (out for delivery, delivered, problems), not every tracking update', 'check'], doorField],
  compact: { label: 'Parcels', icon: 'parcel', when: (s) => s.w <= 3 && s.h <= 2, summary: (d) => parcelSummary(d) },
  build(t, node, spot) {
    // The tile's tracking numbers live in the companion, which checks them on each carrier's site.
    const text = (t.numbers || '').trim();
    parcelSend(t);
    const ticker = t.style === 'ticker' || spot.h <= 1 || (spot.h <= 2 && spot.w >= 8);
    const body = h('div.parcelBody'), count = h('span.sub.parcelCount');
    const extra = h('button.foodMore.parcelMore', { hidden: true, 'aria-label': 'All parcels', onclick: () => openSheet('Parcels', async () => parcelList().filter((p) => !(t.delivered && p.stage === 'delivered')).map((p) => ({ title: p.title, sub: (PARCEL_LOOK[p.stage] || PARCEL_LOOK.ordered)[0] + ' · ' + parcelBy(p) + (p.detail ? ' · ' + p.detail : ''), icon: 'parcel', tap: () => parcelSheet(p) }))
      .concat(parcelBacks().slice().sort((a, b) => a.until - b.until).map((x) => ({ title: x.title, sub: ['Return by ' + parcelBackDay(x), x.by].filter(Boolean).join(' · '), icon: 'undo' in ICONS ? 'undo' : 'parcel', tap: () => parcelBackSheet(x) })))) });
    node.classList.add('parcelTile');
    node.classList.toggle('ticking', ticker);
    if (ticker) node.append(h('span.parcelMark', null, icon('parcel')), body);
    else node.append(h('div.top', null, icon('parcel'), h('b', null, t.label || 'Parcels'), count, extra, spot.w >= 6 ? press('add', 'Add a tracking number', () => parcelAdd(t)) : null, press('settings', 'Parcel tracking', () => parcelSettings(t))), body);
    let key = '';
    return (d) => {
      const list = parcelList(d).filter((p) => !(t.delivered && p.stage === 'delivered'));
      const sites = parcelSites(d), backs = ticker ? [] : parcelBacks().slice().sort((a, b) => a.until - b.until);
      const why = parcelWhy(d);
      // Once a minute for "5 min ago". The ticker shows no times, and drawing it again would send it back to the start.
      const next = JSON.stringify([list, sites, why, backs, ticker ? 0 : Math.floor(Date.now() / 60000)]);
      if (next === key) return;
      key = next;
      // A site that has signed the panel out gets a button to sign back in, whatever else the tile shows.
      const lost = sites.filter((s) => s.state === 'signedOut' || s.state === 'error');
      const connect = (s) => h('button.parcelConnect', { onclick: (e) => { e.stopPropagation(); act('parcels', 'signin', { site: s.id }); toast('Sign in to ' + s.name + ' in the Edge window on your PC, then close it.'); } }, icon('person'), 'Connect to ' + s.name);
      extra.hidden = true;
      node.classList.remove('lost');
      count.textContent = spot.w < 6 ? parcelCounts(list).split(' · ')[0] : parcelCounts(list);
      if (!list.length && !backs.length) {
        const missing = sites.filter((s) => !s.ok && s.state !== 'stopped' && s.state !== 'signing' && s.state !== 'off');
        if (ticker) { body.replaceChildren(h('div.parcelLine', null, ...missing.map(connect), h('span.parcelQuiet', null, PARCEL_WHY[why]))); return; }
        // Two cells high there is room for the words only; the settings button is beside them.
        const small = spot.h <= 2, words = (text) => (small ? text.split('. ')[0].replace(/\.*$/, '.') : text);
        body.replaceChildren(h('div.foodEmpty', null, small ? null : h('span.foodEmoji', null, '📦'), h('b', null, PARCEL_WHY[why]),
          h('span.sub', null, words(why === 'Loading...' ? 'One moment.'
            : why === 'Checking...' ? 'Reading ' + sites.filter((s) => s.state === 'off' || s.state === 'signing').map((s) => s.name).join(' and ') + '.'
            : why === 'Not answering' ? (foodLostWords(lost) || 'The part of the app that follows parcels has a problem') + '. It tries again by itself.'
            : why === 'Signed out' ? foodLostWords(lost) + '. Sign in again, or add tracking numbers in this tile\'s settings.'
            : why ? 'Add tracking numbers in this tile\'s settings, or connect Shop or Amazon under Parcel tracking.'
            : 'Following ' + sites.filter((s) => s.ok).map((s) => s.name).concat(text ? ['your tracking numbers'] : []).join(', ') + '. Add tracking numbers in this tile\'s settings.')),
          missing.length && !small ? h('div.foodButtons', null, missing.map(connect)) : null));
        return;
      }
      if (ticker) { body.replaceChildren(lost.length ? h('div.parcelLine', null, ...lost.map(connect), parcelTicker(list)) : parcelTicker(list)); return; }
      // A tile two cells high has no room for the signed-out line as well: the header says it instead, beside the settings button.
      const line = lost.length && spot.h > 2;
      if (lost.length && !line) { count.textContent = lost.some((s) => s.state === 'signedOut') ? 'Signed out' : 'No answer'; node.classList.add('lost'); }
      const room = spot.h * CELL - 64 - (line ? 64 : 0), rows = Math.max(1, Math.floor((room + 8) / 86));
      // Height left over goes to each parcel's earlier events, up to three.
      const all = list.length + backs.length;
      const history = all < rows ? clamp(Math.floor(((room - 16) / all - 86) / 22), 0, 3) : 0;
      extra.hidden = all <= rows;
      if (!extra.hidden && spot.w < 6 && !(lost.length && !line)) count.textContent = ''; // no room for both
      setText(extra, '+' + (all - rows) + (spot.w < 6 ? '' : ' more'));
      body.replaceChildren(...(line ? [h('div.parcelLost', null, h('span.sub', null, foodLostWords(lost)), ...lost.map(connect))] : []),
        ...list.slice(0, rows).map((p) => parcelRow(p, history, spot.w < 6)), ...backs.slice(0, Math.max(0, rows - list.length)).map(parcelBackRow));
    };
  }
};
CATALOG.push(['Parcels', 'Parcel tracking', 'parcel', { type: 'parcels', w: 6, h: 4 }],
  ['Parcels', 'Parcel ticker', 'parcel', { type: 'parcels', style: 'ticker', w: 12, h: 1 }],
  ['Parcels', 'Parcel tracking settings', 'settings', { type: 'menu', what: 'parcels', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): how many parcels are coming (never tracking codes) ---------- */
barSummaryPart('parcels', 'parcels', { label: 'Parcels on their way', group: 'Parcels', quiet: ['Nothing on its way', ...Object.keys(PARCEL_WHY)] });

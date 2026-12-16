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

// Small tiles and switches: what is happening with the most pressing parcel.
function parcelSummary(d) {
  const list = parcelList(d).filter((p) => p.stage !== 'delivered');
  if (!list.length) return 'Nothing on its way';
  const out = list.filter((p) => p.stage === 'out').length;
  return out ? out + ' out for delivery' : list.length + ' on its way';
}

// A pop-up when a parcel is out for delivery, ready to collect, delivered, or has a problem.
const PARCEL_WORDS = { out: 'OUT FOR DELIVERY', delivered: 'DELIVERED', collect: 'READY TO COLLECT', problem: 'PARCEL UPDATE', transit: 'DISPATCHED' };
// Smaller pop-ups for every other tracking update ("Arrived at the depot"), unless a parcel tile says big steps only.
let parcelSeen = null, parcelSaid = {};
function checkParcels() {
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
    const alert = {
      sport: 'parcels', mark: PARCEL_LOOK[p.stage][1], team: { color: parcelColor(p) }, word: PARCEL_WORDS[p.stage],
      line: parcelBy(p) + (p.seller && p.seller !== parcelBy(p) ? ' · ' + p.seller : ''),
      sub: [p.title, p.detail || p.headline].filter(Boolean).join(' · ').slice(0, 140),
      big: p.stage === 'out' || p.stage === 'delivered', small: p.stage === 'transit', sound: true, tap: () => parcelSheet(p)
    };
    if (typeof queueAlert === 'function') queueAlert(alert);
    else toast(alert.word + ': ' + alert.sub);
  }
}

// Everything known about one parcel.
function parcelSheet(p) {
  return openSheet(p.title || 'Parcel', async () => {
    const now = parcelList().find((x) => x.key === p.key) || p;
    const rows = [{ heading: PARCEL_LOOK[now.stage][0] + ' · ' + parcelBy(now), note: [now.headline !== PARCEL_LOOK[now.stage][0] ? now.headline : '', now.eta ? 'Due ' + now.eta : ''].filter(Boolean).join(' · ') }];
    for (const e of now.events || []) rows.push({ title: e.text || '', sub: e.at || '', icon: e.stage === 'delivered' ? 'check' : e.stage === 'problem' ? 'warning' : 'parcel', stay: true });
    if (!(now.events || []).length && now.detail) rows.push({ title: now.detail, sub: parcelAgo(now.updated), icon: 'parcel', stay: true });
    if (now.link) rows.push({ title: 'Open the tracking page', sub: 'In your browser on the PC', icon: 'open', tap: () => act('parcels', 'open', { key: now.key }) });
    rows.push({ title: 'Hide this parcel', sub: 'Until the panel restarts', icon: 'close', tap: () => act('parcels', 'dismiss', { key: now.key }) });
    return rows;
  });
}

const PARCEL_SITE_WORDS = { on: 'Following your orders', signedOut: 'Signed out', signing: 'Signing in...', off: 'Starting...', stopped: 'Not following' };
function parcelSites(d) {
  return ((((d || S.data).parcels || {}).sites) || []).map((s) => ({ ...s, ok: s.state === 'on', words: s.state === 'error' ? s.note || 'Not answering' : PARCEL_SITE_WORDS[s.state] || s.state }));
}

// The list gets a class once drawn, so pass-c.css can let its long notes wrap instead of cutting them off.
async function parcelSettings() {
  await openSheet('Parcel tracking', async () => {
    const rows = [{ heading: 'Where parcels come from', note: 'Shop follows the orders it finds in your e-mail; Amazon is read from Your Orders' }];
    for (const s of parcelSites()) {
      rows.push({ title: s.name, sub: s.words + (s.ok ? '' : ' · tap to sign in'), icon: s.ok ? 'check' : 'person', active: s.ok,
        tap: () => { act('parcels', 'signin', { site: s.id }); toast('Sign in to ' + s.name + ' in the Edge window on your PC, then close it.'); } });
      if (s.state !== 'stopped') rows.push({ title: 'Stop following ' + s.name, sub: 'Its parcels leave the panel', icon: 'close', confirm: true, tap: () => act('parcels', 'stop', { site: s.id }) });
    }
    rows.push({ heading: 'Tracking numbers', note: 'Add them in a parcel tile\'s settings, one per line. Royal Mail, Parcelforce, DPD, Evri, UPS, Yodel, DHL, InPost and FedEx' },
      { title: 'Check everything now', sub: 'Otherwise every few minutes', icon: 'repeat', tap: () => { act('parcels', 'refresh'); toast('Checking your parcels'); } });
    return rows;
  });
  const list = [...$('sheet').querySelectorAll('.rows')].pop();
  if (list) list.classList.add('parcelSheetList');
}

menus.parcels = ['Parcel tracking', 'parcel', () => parcelSettings()];

function parcelRow(p) {
  const step = parcelStep(p), look = PARCEL_LOOK[p.stage] || PARCEL_LOOK.ordered;
  return h('button.parcelRow.' + p.stage, { style: { '--parcel': parcelColor(p) }, onclick: () => parcelSheet(p) },
    h('span.parcelEmoji', null, look[1]),
    h('span.parcelText', null,
      h('span.parcelTitle', null, h('span.parcelBy', null, parcelBy(p)), h('span.parcelName', null, p.title || 'Parcel')),
      h('b.parcelStage', null, p.stage === 'transit' || p.stage === 'ordered' ? p.headline || look[0] : look[0]),
      h('span.parcelDetail', null, [p.stage === 'transit' || p.stage === 'ordered' ? '' : p.headline !== look[0] ? p.headline : '', p.detail].filter(Boolean).join(' · ') || parcelAgo(p.updated))),
    h('span.parcelBar', { style: { '--at': String(step / (PARCEL_STEPS.length - 1)) } }, PARCEL_STEPS.map((s, i) => h('i' + (i <= step ? '.on' : '')))));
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

const parcelSent = {};
TYPES.parcels = {
  fields: [['label', 'Title', 'text'], ['style', 'Show as', 'select', () => [['', 'A list'], ['ticker', 'A scrolling ticker']]],
    ['numbers', 'Tracking numbers, one per line. Add a name after a comma ("AB123456789GB, New boots"), or the carrier first if it is not found ("dpd: 1550...")', 'textarea'],
    ['delivered', 'Hide parcels delivered today', 'check'],
    ['bigOnly', 'Pop up only for the big steps (out for delivery, delivered, problems), not every tracking update', 'check']],
  compact: { label: 'Parcels', icon: 'parcel', when: (s) => s.w <= 3 && s.h <= 2, summary: (d) => parcelSummary(d) },
  build(t, node, spot) {
    // The tile's tracking numbers live in the companion, which checks them on each carrier's site.
    const text = (t.numbers || '').trim();
    if (parcelSent[t.id] !== text) { parcelSent[t.id] = text; act('parcels', 'numbers', { tile: t.id, text }); }
    const ticker = t.style === 'ticker' || spot.h <= 1 || (spot.h <= 2 && spot.w >= 8);
    const body = h('div.parcelBody'), count = h('span.sub.parcelCount');
    node.classList.add('parcelTile');
    node.classList.toggle('ticking', ticker);
    if (ticker) node.append(h('span.parcelMark', null, icon('parcel')), body);
    else node.append(h('div.top', null, icon('parcel'), h('b', null, t.label || 'Parcels'), count, press('settings', 'Parcel tracking', () => parcelSettings())), body);
    let key = '';
    return (d) => {
      const list = parcelList(d).filter((p) => !(t.delivered && p.stage === 'delivered'));
      const sites = parcelSites(d);
      const next = JSON.stringify([list, sites, Math.floor(Date.now() / 60000)]);
      if (next === key) return;
      key = next;
      // A site that has signed the panel out gets a button to sign back in, whatever else the tile shows.
      const lost = sites.filter((s) => s.state === 'signedOut' || s.state === 'error');
      const connect = (s) => h('button.parcelConnect', { onclick: (e) => { e.stopPropagation(); act('parcels', 'signin', { site: s.id }); toast('Sign in to ' + s.name + ' in the Edge window on your PC, then close it.'); } }, icon('person'), 'Connect to ' + s.name);
      const going = list.filter((p) => p.stage !== 'delivered').length;
      count.textContent = going ? going + ' on the way' : '';
      if (!list.length) {
        const missing = sites.filter((s) => !s.ok && s.state !== 'stopped' && s.state !== 'signing' && s.state !== 'off');
        if (ticker) { body.replaceChildren(h('div.parcelLine', null, ...missing.map(connect), h('span.parcelQuiet', null, 'No parcels on the way'))); return; }
        body.replaceChildren(h('div.foodEmpty', null, h('span.foodEmoji', null, '📦'), h('b', null, 'No parcels on the way'),
          h('span.sub', null, 'Following ' + (sites.filter((s) => s.ok).map((s) => s.name).concat(text ? ['your tracking numbers'] : []).join(', ') || 'nothing yet') + '. Add tracking numbers in this tile\'s settings.'),
          missing.length ? h('div.foodButtons', null, missing.map(connect)) : null));
        return;
      }
      if (ticker) { body.replaceChildren(lost.length ? h('div.parcelLine', null, ...lost.map(connect), parcelTicker(list)) : parcelTicker(list)); return; }
      const rows = Math.max(1, Math.floor((spot.h * CELL - 64 - (lost.length ? 48 : 0)) / 78));
      body.replaceChildren(...(lost.length ? [h('div.parcelLost', null, h('span.sub', null, 'Signed out of ' + lost.map((s) => s.name).join(' and ')), ...lost.map(connect))] : []),
        ...list.slice(0, rows).map(parcelRow),
        list.length > rows ? h('button.parcelMore', { onclick: () => openSheet('Parcels', async () => parcelList().map((p) => ({ title: p.title, sub: (PARCEL_LOOK[p.stage] || PARCEL_LOOK.ordered)[0] + ' · ' + parcelBy(p) + (p.detail ? ' · ' + p.detail : ''), icon: 'parcel', tap: () => parcelSheet(p) }))) }, '+' + (list.length - rows) + ' more') : '');
    };
  }
};
CATALOG.push(['Parcels', 'Parcel tracking', 'parcel', { type: 'parcels', w: 6, h: 4 }],
  ['Parcels', 'Parcel ticker', 'parcel', { type: 'parcels', style: 'ticker', w: 12, h: 1 }],
  ['Parcels', 'Parcel tracking settings', 'settings', { type: 'menu', what: 'parcels', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): how many parcels are coming (never tracking codes) ---------- */
barSummaryPart('parcels', 'parcels', { label: 'Parcels on their way', group: 'Parcels', quiet: ['Nothing on its way'] });

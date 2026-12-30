// Food orders: Uber Eats and Deliveroo, followed from their notifications (Phone Link brings the phone's to this PC).

const FOOD_STEPS = [['placed', 'Order placed', '🧾'], ['preparing', 'Preparing', '👩‍🍳'], ['onway', 'On the way', '🛵'], ['arriving', 'Arriving', '📍'], ['delivered', 'Delivered', '🍽️']];
const FOOD_LOOK = { 'Uber Eats': { color: '#06c167', mark: 'Uber Eats' }, Deliveroo: { color: '#00ccbc', mark: 'deliveroo' } };
const foodOrders = (d) => ((d || S.data).food && (d || S.data).food.orders) || [];

function foodClock(ms) { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }

// "Arriving about 19:47 (in 12 min)" from what the last update said.
function foodEta(o) {
  if (!o.eta || o.stage === 'delivered') return '';
  const mins = Math.round((o.eta.at - Date.now()) / 60000);
  const when = o.eta.late ? foodClock(o.eta.at) + ' - ' + foodClock(o.eta.late) : foodClock(o.eta.at);
  return (mins > 0 ? 'Due ' + when + ' · in ' + mins + ' min' : mins > -10 ? 'Due about now' : 'Due ' + when);
}

function foodAgo(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : foodClock(ms);
}

// With no order to show: '' when something was read and there is none, or else why nobody can say yet.
function foodWhy(d) {
  const f = (d || S.data).food, sources = foodSources(d), any = (state) => sources.some((s) => s.state === state);
  if (!f) return 'Loading...';
  if (f.error && !sources.length) return 'Not answering';
  if (any('on') || (f.phoneLink && (!f.access || f.access === 'Allowed'))) return '';
  return any('checking') || any('signing') ? 'Checking...' : any('error') ? 'Not answering' : any('signedOut') ? 'Signed out' : any('off') ? 'Not signed in' : 'Not following';
}
const FOOD_WHY = { '': 'No orders on the way', 'Loading...': 'Loading...', 'Checking...': 'Looking for orders...', 'Not answering': 'Could not check for orders', 'Signed out': 'Signed out', 'Not signed in': 'Not signed in yet', 'Not following': 'Not following any site' };

// A short line for switches and small tiles.
function foodSummary(d) {
  const o = foodOrders(d)[0];
  if (!o) return foodWhy(d) || 'No orders';
  const step = FOOD_STEPS[o.step] || FOOD_STEPS[0], mins = o.eta && Math.round((o.eta.at - Date.now()) / 60000);
  return step[1] + (o.eta && o.stage !== 'delivered' ? ' · ' + (mins > 0 ? mins + ' min' : 'due now') : '');
}

// A pop-up at every step of an order (placed, preparing, out for delivery, arriving, delivered), on whatever page is
// showing. Orders already known when the panel starts only pop up if their news is under two minutes old.
const FOOD_WORDS = { placed: 'ORDER PLACED', preparing: 'PREPARING', onway: 'OUT FOR DELIVERY', arriving: 'ARRIVING NOW', delivered: 'DELIVERED!' };
let foodSeen = null;
watchFor({ group: 'Food', needs: ['food'], events: { 'food:onway': { label: 'Food is on its way' }, 'food:arriving': { label: 'Food is arriving' }, 'food:delivered': { label: 'Food is delivered' } } });

// "See the door": the camera chosen on a food or parcel tile, when it is still there. The doorbell runs on a battery, so it
// is woken by the tap and never by the pop-up.
const doorPick = () => [['', 'No button'], ...(doorbellReady() ? [['doorbell', 'Doorbell']] : []), ...cameraList().map((c) => [c.id, c.name])];
const doorField = ['door', 'Pop-ups at the door get a "See the door" button', 'select', () => doorPick(), (t) => t.door || doorPick().length > 1];
keepService('cameras', () => ['food', 'parcels'].some((type) => tilesOfType(type).some((t) => S.editing || (t.door && t.door !== 'doorbell')))); // their names only; no picture is fetched
function doorButton(type) {
  const ids = doorPick().map((x) => x[0]), t = tilesOfType(type).find((x) => x.door && ids.includes(x.door));
  return t ? ['See the door', () => (t.door === 'doorbell' ? menus.doorbell[2]() : openCamera(t.door))] : null;
}

function checkFood() {
  const orders = foodOrders();
  const first = foodSeen === null;
  if (first) foodSeen = {};
  for (const o of orders) {
    const was = foodSeen[o.key];
    foodSeen[o.key] = o.stage + (o.problem ? '!' : '');
    if (was === foodSeen[o.key]) continue;
    if ((first || was === undefined) && Date.now() - o.updated > 120000) continue;
    if (!first && ['onway', 'arriving', 'delivered'].includes(o.stage) && (was || '').replace('!', '') !== o.stage) happened('food:' + o.stage);
    const step = FOOD_STEPS[o.step] || FOOD_STEPS[0];
    const look = FOOD_LOOK[o.app] || {};
    const alert = {
      sport: 'food', mark: o.problem ? '⚠️' : step[2], team: { color: look.color },
      word: o.problem ? 'ORDER UPDATE' : FOOD_WORDS[o.stage] || 'ORDER UPDATE',
      line: o.app + (o.place ? ' · ' + o.place : ''),
      sub: [o.title, o.courier && (o.stage === 'onway' || o.stage === 'arriving') && !o.title.includes(o.courier) ? o.courier + ' is bringing it' : '', foodEta(o)].filter(Boolean).join(' · ').slice(0, 140),
      big: o.stage === 'arriving' || o.stage === 'delivered', small: o.stage === 'placed' || o.stage === 'preparing', sound: true,
      more: o.stage === 'arriving' || o.stage === 'delivered' ? doorButton('food') : null
    };
    if (typeof queueAlert === 'function') queueAlert(alert);
    else toast(alert.word + ': ' + alert.line);
  }
}

// Hiding an order takes a second tap: there is no way to bring it back.
let foodHiding = '';
function foodHide(o) {
  if (foodHiding !== o.key) { foodHiding = o.key; toast('Tap again to hide this order.'); setTimeout(() => { if (foodHiding === o.key) foodHiding = ''; }, 4000); return; }
  foodHiding = '';
  act('food', 'dismiss', { key: o.key });
}
// The order's own page, on the PC: the map, the items, and calling or messaging the rider are there.
function foodOpen(o) { act('food', 'open', { key: o.key }).then((r) => { if (r) toast('Opened in the browser on your PC.'); }); }

function foodCard(o, spot, roomy) {
  const look = FOOD_LOOK[o.app] || { color: 'var(--accent)', mark: o.app };
  const step = Math.max(0, o.step);
  const card = h('div.foodCard' + (o.problem ? '.trouble' : '') + (o.stage === 'delivered' ? '.done' : ''), { style: { '--food': look.color } },
    h('div.foodTop', null,
      h('span.foodBrand', null, look.mark),
      h('b.foodPlace', null, o.place || 'Your order'),
      h('span.sub', null, foodAgo(o.updated)),
      o.page ? h('button.foodPage', { 'aria-label': 'Open the order on the PC', onclick: () => foodOpen(o) }, icon('open'), spot.w >= 8 ? h('span', null, 'Open order') : null) : null,
      h('button.round.foodHide', { 'aria-label': 'Hide this order', onclick: () => foodHide(o) }, icon('close'))),
    h('div.foodStage', null, h('span.foodEmoji', null, FOOD_STEPS[step][2]), h('b', null, o.problem ? 'Needs a look' : FOOD_STEPS[step][1]),
      o.courier && step >= 2 && step < 4 ? h('span.sub', null, o.courier + ' is bringing it') : null),
    h('div.foodTrack', { style: { '--at': String(step / (FOOD_STEPS.length - 1)) } },
      h('i.foodLine'), h('i.foodFill'),
      FOOD_STEPS.map(([k, name], i) => h('span.foodDot' + (i < step ? '.past' : i === step ? '.now' : ''), { title: name })),
      step >= 2 && step < 4 ? h('span.foodRider', null, '🛵') : null),
    h('div.foodEta', null, foodEta(o)),
    h('p.foodSaid', null, o.title + (o.text ? ' — ' + o.text : '')));
  if (roomy && o.updates && o.updates.length > 1)
    card.append(h('div.foodUpdates', null, o.updates.slice(1, 4).map((u) => h('div', null, h('span.sub', null, foodClock(u.at)), h('span', null, u.title)))));
  return card;
}

// Where orders come from: each website you are signed in to, and phone notifications through Phone Link.
const FOOD_SITE_WORDS = { on: 'Following your orders', signedOut: 'Signed out', error: '', signing: 'Signing in...', checking: 'Checking...', off: 'Not signed in', stopped: 'Not following' };
function foodSources(d) {
  const f = (d || S.data).food || {}, web = f.web || {};
  return (web.sites || []).map((s) => ({ ...s, ok: s.state === 'on', words: s.state === 'error' ? s.note || 'Not answering' : FOOD_SITE_WORDS[s.state] || s.state }));
}

// A site that failed is not the same as one that signed you out.
const foodLostWords = (lost) => [['Signed out of ', lost.filter((s) => s.state === 'signedOut')], ['No answer from ', lost.filter((s) => s.state !== 'signedOut')]]
  .filter(([, l]) => l.length).map(([w, l]) => w + l.map((s) => s.name).join(' and ')).join(' · ');

// The list gets a class once drawn, so pass-c.css can size the sheet to a short list instead of a wide empty card.
async function foodSheet() {
  await openSheet('Order tracking', async () => {
    const f = S.data.food || {};
    const rows = [{ heading: 'Websites', note: 'Signed in, the panel follows your orders straight from Uber Eats and Deliveroo' }];
    for (const s of foodSources()) {
      rows.push({ title: s.name, sub: s.words + (s.state === 'on' ? '' : ' \u00b7 tap to sign in'), icon: s.ok ? 'check' : 'person', active: s.ok,
        tap: () => { act('food', 'signin', { site: s.id }); toast('Sign in to ' + s.name + ' in the Edge window on your PC, then close it.'); } });
      if (s.state !== 'stopped' && s.state !== 'off') rows.push({ title: 'Stop following ' + s.name, sub: 'Signs this panel out of ' + s.name, icon: 'close', confirm: true, tap: () => act('food', 'signout', { site: s.id }) });
    }
    if ((f.usual || []).length) rows.push({ heading: 'The last places you ordered from', note: f.usual.map((u) => u.place).join(', ') }, { title: 'Forget them', sub: 'They are kept on this PC only', icon: 'trash', confirm: true, tap: () => act('food', 'usualForget') });
    rows.push({ heading: 'Phone notifications', note: 'A backup for anything the websites miss' },
      { title: 'Phone Link', sub: f.phoneLink ? 'Running: order notifications from your phone are read too' : 'Not running \u00b7 tap to open it', icon: 'call', active: !!f.phoneLink, tap: () => act('food', 'phoneLink') });
    return rows;
  });
  const list = [...$('sheet').querySelectorAll('.rows')].pop();
  if (list) list.classList.add('foodSheetList', ...(list.querySelectorAll('.row').length === 1 ? ['oneRow'] : []));
}

menus.food = ['Order tracking', 'shop', () => foodSheet()];

TYPES.food = {
  share: ['usual'],
  fields: [['label', 'Title', 'text'], ['usual', 'With no order on its way, show the last places you ordered from', 'check'], doorField],
  compact: { label: 'Food order', icon: 'shop', when: (s) => s.w <= 4 && s.h <= 2, summary: (d) => foodSummary(d) },
  build(t, node, spot) {
    const body = h('div.foodList'), status = h('span.foodSources'), extra = h('button.foodMore', { hidden: true, onclick: () => openSheet('Food orders', async () => foodOrders().map((o) => ({
      title: o.app + (o.place ? ' · ' + o.place : ''), sub: [(FOOD_STEPS[o.step] || FOOD_STEPS[0])[1], foodEta(o)].filter(Boolean).join(' · ') + (o.page ? ' · tap to open on the PC' : ''), icon: 'shop', stay: !o.page, tap: o.page ? () => foodOpen(o) : null }))) });
    node.classList.add('foodTile');
    node.append(h('div.top', null, icon('shop'), h('b', null, t.label || 'Food orders'), extra, status, press('settings', 'Order tracking', () => foodSheet())), body);
    let key = '';
    return (d) => {
      const f = d.food || {}, orders = foodOrders(d), sources = foodSources(d);
      // Redraw when anything changes, and once a minute so the countdown moves.
      const next = JSON.stringify([orders, !d.food, f.error, f.phoneLink, f.access, sources, t.usual && f.usual, Math.floor(Date.now() / 60000)]);
      if (next === key) return;
      key = next;
      const connect = (s) => h('button.parcelConnect', { onclick: () => { act('food', 'signin', { site: s.id }); toast('Sign in to ' + s.name + ' in the Edge window on your PC, then close it.'); } }, icon('person'), 'Connect to ' + s.name);
      status.replaceChildren(...sources.map((s) => h('span' + (s.ok ? '.ok' : ''), { title: s.words }, s.name)));
      extra.hidden = true;
      if (!orders.length) {
        const following = sources.filter((s) => s.ok).map((s) => s.name);
        const why = foodWhy(d), lostNow = sources.filter((s) => s.state === 'signedOut' || s.state === 'error');
        const hint = why === 'Loading...' ? 'One moment.'
          : why === 'Checking...' ? 'Reading your orders from ' + sources.filter((s) => s.state === 'checking' || s.state === 'signing').map((s) => s.name).join(' and ') + '.'
          : why === 'Not answering' || why === 'Signed out' ? (foodLostWords(lostNow) || 'The part of the app that follows orders has a problem') + '. ' + (why === 'Signed out' ? 'Sign in again to follow your orders.' : 'It tries again by itself.')
          : following.length ? 'Following ' + following.join(' and ') + '. Order and it shows here as it is made and delivered.'
          : f.phoneLink ? 'Phone Link is passing on your phone\'s order notifications. Sign in to the websites for more detail.'
          : 'Sign in to Uber Eats or Deliveroo, or open Phone Link, so the panel can follow your orders.' + (f.access && f.access !== 'Allowed' ? ' Windows is not letting this app read notifications, so phone orders cannot show.' : '');
        const missing = sources.filter((s) => !s.ok && s.state !== 'stopped' && s.state !== 'checking' && s.state !== 'signing');
        const usual = t.usual ? (f.usual || []).slice(0, Math.max(1, Math.floor((spot.w * CELL - 36) / 200)) * Math.max(1, Math.floor((spot.h * CELL - 210) / 58))) : [];
        body.replaceChildren(h('div.foodEmpty' + (usual.length ? '.foodAgain' : ''), null, usual.length ? null : h('span.foodEmoji', null, '\ud83d\udef5'), h('b', null, FOOD_WHY[why]), usual.length ? null : h('span.sub', null, hint),
          usual.length && spot.h > 2 ? h('div.foodUsual', null, usual.map((u) => h('button.pill.quiet', { onclick: () => act('food', 'usual', { key: u.key }).then((r) => { if (r) toast('Your last order from ' + u.place + ' is open on the PC. Order again from there.'); }) }, h('b', null, u.place), h('span.sub', null, u.app)))) : null,
          missing.length ? h('div.foodButtons', null, missing.map(connect)) : null));
        return;
      }
      const roomy = spot.h >= 5;
      const shown = orders.slice(0, spot.w >= 14 || spot.h >= 6 ? 2 : 1);
      extra.hidden = orders.length <= shown.length;
      setText(extra, '+' + (orders.length - shown.length) + ' more');
      body.classList.toggle('two', shown.length > 1 && spot.w >= 14);
      // A website that has signed the panel out gets a button to sign back in, above the orders.
      const lost = sources.filter((s) => s.state === 'signedOut' || s.state === 'error');
      body.replaceChildren(...shown.map((o) => foodCard(o, spot, roomy)));
      if (lost.length) body.prepend(h('div.foodLost', null, h('span.sub', null, foodLostWords(lost)), ...lost.map(connect)));
    };
  }
};
CATALOG.push(['Food delivery', 'Uber Eats and Deliveroo orders', 'shop', { type: 'food', w: 6, h: 4 }],
  ['Food delivery', 'Order tracking settings', 'settings', { type: 'menu', what: 'food', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): the order's step and minutes left ---------- */
barSummaryPart('food', 'food', { label: 'Food order and arrival', group: 'Food delivery', quiet: ['No orders', ...Object.keys(FOOD_WHY)] });

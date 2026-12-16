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

// A short line for switches and small tiles.
function foodSummary(d) {
  const o = foodOrders(d)[0];
  if (!o) return 'No orders';
  const step = FOOD_STEPS[o.step] || FOOD_STEPS[0];
  return step[1] + (o.eta && o.stage !== 'delivered' ? ' · ' + Math.max(0, Math.round((o.eta.at - Date.now()) / 60000)) + ' min' : '');
}

// A pop-up at every step of an order (placed, preparing, out for delivery, arriving, delivered), on whatever page is
// showing. Orders already known when the panel starts only pop up if their news is under two minutes old.
const FOOD_WORDS = { placed: 'ORDER PLACED', preparing: 'PREPARING', onway: 'OUT FOR DELIVERY', arriving: 'ARRIVING NOW', delivered: 'DELIVERED!' };
let foodSeen = null;
function checkFood() {
  const orders = foodOrders();
  const first = foodSeen === null;
  if (first) foodSeen = {};
  for (const o of orders) {
    const was = foodSeen[o.key];
    foodSeen[o.key] = o.stage + (o.problem ? '!' : '');
    if (was === foodSeen[o.key]) continue;
    if ((first || was === undefined) && Date.now() - o.updated > 120000) continue;
    const step = FOOD_STEPS[o.step] || FOOD_STEPS[0];
    const look = FOOD_LOOK[o.app] || {};
    const alert = {
      sport: 'food', mark: o.problem ? '⚠️' : step[2], team: { color: look.color },
      word: o.problem ? 'ORDER UPDATE' : FOOD_WORDS[o.stage] || 'ORDER UPDATE',
      line: o.app + (o.place ? ' · ' + o.place : ''),
      sub: [o.title, o.courier && (o.stage === 'onway' || o.stage === 'arriving') && !o.title.includes(o.courier) ? o.courier + ' is bringing it' : '', foodEta(o)].filter(Boolean).join(' · ').slice(0, 140),
      big: o.stage === 'arriving' || o.stage === 'delivered', small: o.stage === 'placed' || o.stage === 'preparing', sound: true
    };
    if (typeof queueAlert === 'function') queueAlert(alert);
    else toast(alert.word + ': ' + alert.line);
  }
}

function foodCard(o, spot, roomy) {
  const look = FOOD_LOOK[o.app] || { color: 'var(--accent)', mark: o.app };
  const step = Math.max(0, o.step);
  const card = h('div.foodCard' + (o.problem ? '.trouble' : '') + (o.stage === 'delivered' ? '.done' : ''), { style: { '--food': look.color } },
    h('div.foodTop', null,
      h('span.foodBrand', null, look.mark),
      h('b.foodPlace', null, o.place || 'Your order'),
      h('span.sub', null, foodAgo(o.updated)),
      h('button.round.foodHide', { 'aria-label': 'Hide this order', onclick: () => act('food', 'dismiss', { key: o.key }) }, icon('close'))),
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
    rows.push({ heading: 'Phone notifications', note: 'A backup for anything the websites miss' },
      { title: 'Phone Link', sub: f.phoneLink ? 'Running: order notifications from your phone are read too' : 'Not running \u00b7 tap to open it', icon: 'call', active: !!f.phoneLink, tap: () => act('food', 'phoneLink') });
    return rows;
  });
  const list = [...$('sheet').querySelectorAll('.rows')].pop();
  if (list) list.classList.add('foodSheetList', ...(list.querySelectorAll('.row').length === 1 ? ['oneRow'] : []));
}

menus.food = ['Order tracking', 'shop', () => foodSheet()];

TYPES.food = {
  fields: [['label', 'Title', 'text']],
  compact: { label: 'Food order', icon: 'shop', when: (s) => s.w <= 4 && s.h <= 2, summary: (d) => foodSummary(d) },
  build(t, node, spot) {
    const body = h('div.foodList'), status = h('span.foodSources');
    node.classList.add('foodTile');
    node.append(h('div.top', null, icon('shop'), h('b', null, t.label || 'Food orders'), status, press('settings', 'Order tracking', () => foodSheet())), body);
    let key = '';
    return (d) => {
      const f = d.food || {}, orders = foodOrders(d), sources = foodSources(d);
      // Redraw when anything changes, and once a minute so the countdown moves.
      const next = JSON.stringify([orders, f.phoneLink, f.access, sources, Math.floor(Date.now() / 60000)]);
      if (next === key) return;
      key = next;
      const connect = (s) => h('button.parcelConnect', { onclick: () => { act('food', 'signin', { site: s.id }); toast('Sign in to ' + s.name + ' in the Edge window on your PC, then close it.'); } }, icon('person'), 'Connect to ' + s.name);
      status.replaceChildren(...sources.map((s) => h('span' + (s.ok ? '.ok' : ''), { title: s.words }, s.name)));
      if (!orders.length) {
        const following = sources.filter((s) => s.ok).map((s) => s.name);
        const hint = following.length ? 'Following ' + following.join(' and ') + '. Order and it shows here as it is made and delivered.'
          : f.phoneLink ? 'Phone Link is passing on your phone\'s order notifications. Sign in to the websites for more detail.'
          : 'Sign in to Uber Eats or Deliveroo, or open Phone Link, so the panel can follow your orders.';
        const missing = sources.filter((s) => !s.ok && s.state !== 'stopped' && s.state !== 'checking' && s.state !== 'signing');
        body.replaceChildren(h('div.foodEmpty', null, h('span.foodEmoji', null, '\ud83d\udef5'), h('b', null, 'No orders on the way'), h('span.sub', null, hint),
          missing.length ? h('div.foodButtons', null, missing.map(connect)) : null));
        return;
      }
      const roomy = spot.h >= 5;
      const shown = orders.slice(0, spot.w >= 14 || spot.h >= 6 ? 2 : 1);
      body.classList.toggle('two', shown.length > 1 && spot.w >= 14);
      // A website that has signed the panel out gets a button to sign back in, above the orders.
      const lost = sources.filter((s) => s.state === 'signedOut' || s.state === 'error');
      body.replaceChildren(...shown.map((o) => foodCard(o, spot, roomy)));
      if (lost.length) body.prepend(h('div.foodLost', null, h('span.sub', null, 'Signed out of ' + lost.map((s) => s.name).join(' and ')), ...lost.map(connect)));
    };
  }
};
CATALOG.push(['Food delivery', 'Uber Eats and Deliveroo orders', 'shop', { type: 'food', w: 6, h: 4 }],
  ['Food delivery', 'Order tracking settings', 'settings', { type: 'menu', what: 'food', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): the order's step and minutes left ---------- */
barSummaryPart('food', 'food', { label: 'Food order and arrival', group: 'Food delivery', quiet: ['No orders'] });

// Game controllers (battery from Windows' own controller reports) and WhatsApp (from the desktop app's notifications).

// Tiles of one type on this panel, folders included, so pop-ups follow the tile's settings from any page.
function tilesOfType(type) {
  const found = [];
  const walk = (t) => { if (t.type === type) found.push(t); (t.tiles || []).forEach(walk); };
  ((panel() && panel().tiles) || []).forEach(walk);
  return found;
}

// A small card at the top of the panel for a few seconds, with no sound. Tapping it runs tap().
function devAlert(a) {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const old = $('devAlert');
  if (old) old.remove();
  const box = h('div.spAlert.small.noSwipe.devAlert', { id: 'devAlert', style: { '--team': a.color || 'var(--accent)' } },
    h('button.saCard', { onclick: () => { close(); if (a.tap) a.tap(); } },
      h('span.saFx', null, a.mark),
      h('div.saText', null, h('b.saWord', null, a.word), h('span.saLine', null, a.line), a.sub ? h('span.sub', null, a.sub) : null)));
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => box.remove(), 350); };
  $('stage').append(box);
  setTimeout(close, 6000);
}

/* ---------- Controllers ---------- */

const padsNow = (d) => (((d || S.data).controllers || {}).list) || [];
const padLow = new Set();

// "62%", "Charging 40%", or why there is no number.
function padBattery(p) {
  if (p.battery === null || p.battery === undefined) return p.power === 'notpresent' ? 'Wired' : 'Connected';
  return (p.power === 'charging' ? 'Charging ' : '') + p.battery + '%';
}

// Sounds for these pop-ups, chosen under Sounds (silent until one is picked).
SOUND_KINDS.push(['controllers', 'Controller battery low'], ['whatsapp', 'WhatsApp messages']);

// A pop-up once when a controller drops to the tile's "Warn at" level (15% unless set) on battery; it can pop again
// after charging, or once it is 10% above that level. Controller tiles can turn the pop-ups off.
function checkControllers() {
  const tiles = tilesOfType('controllers');
  const quiet = tiles.length && tiles.every((t) => t.noPopups);
  const warn = tiles.length ? Math.max(...tiles.map((t) => Number(t.warnAt) > 0 ? Math.min(90, Number(t.warnAt)) : 15)) : 15;
  for (const p of padsNow()) {
    if (p.battery === null || p.battery === undefined) continue;
    if (p.battery > warn + 10 || p.power === 'charging') padLow.delete(p.id);
    else if (p.battery <= warn && p.power === 'discharging' && !padLow.has(p.id)) {
      padLow.add(p.id);
      if (quiet) continue;
      devAlert({ mark: '🎮', word: 'LOW BATTERY', line: p.name, sub: p.battery + '% left', color: '#e0a100' });
      alertSound('controllers', p.id + ':' + Date.now());
    }
  }
}

TYPES.controllers = {
  fields: [['label', 'Title', 'text'], ['warnAt', 'Warn at (% battery, 15 if empty)', 'number'], ['noPopups', 'Pop-up when a battery is low', 'checkOff']],
  compact: { label: 'Controllers', icon: 'game', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const p = padsNow(d); return p.length ? p.map((x) => padBattery(x)).join(' · ') : 'None connected'; } },
  build(t, node, spot) {
    const list = h('div.padList');
    node.classList.add('pads');
    node.append(h('div.top', null, icon('game'), h('b', null, t.label || 'Controllers')), list);
    let key = '';
    return (d) => {
      const pads = padsNow(d);
      const next = JSON.stringify(pads);
      if (next === key) return;
      key = next;
      node.classList.toggle('missing', !pads.length);
      if (!pads.length) { list.replaceChildren(h('div.padEmpty.sub', null, 'No controller connected. Turn one on, or plug it in.')); return; }
      list.replaceChildren(...pads.slice(0, Math.max(1, Math.floor(spot.h * 1.5))).map((p) => {
        const known = p.battery !== null && p.battery !== undefined;
        return h('div.budsSide.padRow' + (known ? '' : '.unknown') + (known && p.battery <= (Number(t.warnAt) > 0 ? Number(t.warnAt) : 15) ? '.low' : ''), { style: { '--level': known ? p.battery / 100 : 0 } },
          h('span.budsKey', null, p.name),
          h('span.value', null, h('b', null, known ? String(p.battery) : 'On'), known ? h('small', null, '%') : null),
          h('span.sub', null, known ? (p.power === 'charging' ? 'Charging' : p.wireless ? 'Wireless' : '') : p.scuf ? 'Battery not reported' : padBattery(p)));
      }));
    };
  }
};

/* ---------- WhatsApp ---------- */

const waNow = (d) => (d || S.data).whatsapp || null;
const waClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
let waSeen = null;

// A pop-up for each new message while a WhatsApp tile is on this panel (unless that tile turns pop-ups off).
function checkWhatsApp() {
  const w = waNow();
  if (!w || !w.chats) return;
  const first = waSeen === null;
  const now = new Set(w.chats.map((c) => c.id));
  if (!first) {
    const tiles = tilesOfType('whatsapp');
    const pop = tiles.some((t) => !t.noPopups), hide = tiles.length && tiles.every((t) => t.hidePreview);
    for (const c of w.chats) {
      if (waSeen.has(c.id) || !pop || Date.now() - c.at > 120000) continue;
      devAlert({ mark: '💬', word: 'WHATSAPP', line: c.chat, sub: hide ? (c.count > 1 ? c.count + ' new messages' : 'New message') : (c.text || '').slice(0, 120),
        color: '#25d366', tap: () => act('whatsapp', 'open') });
      alertSound('whatsapp', String(c.id));
    }
  }
  waSeen = now;
}

TYPES.whatsapp = {
  fields: [['label', 'Title', 'text'], ['hidePreview', 'Hide message previews', 'check'], ['noPopups', 'Pop-up for new messages', 'checkOff']],
  compact: { label: 'WhatsApp', icon: 'chat', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const w = waNow(d); return !w ? '' : w.unread ? w.unread + ' unread' : 'No new messages'; } },
  build(t, node, spot) {
    const count = h('span.waCount'), list = h('div.waList');
    node.classList.add('waTile');
    node.append(h('div.top', null, icon('chat'), h('b', null, t.label || 'WhatsApp'), count, press('open', 'Open WhatsApp', () => act('whatsapp', 'open'))), list);
    let key = '';
    return (d) => {
      const w = waNow(d) || {};
      const next = JSON.stringify([w, Math.floor(Date.now() / 60000)]);
      if (next === key) return;
      key = next;
      setText(count, w.unread ? String(w.unread) : '');
      count.hidden = !w.unread;
      if (w.access && w.access !== 'Allowed') {
        list.replaceChildren(h('div.waEmpty', null, h('b', null, 'Notifications are blocked'), h('span.sub', null, 'Allow this app to read notifications under Windows Settings, Privacy, Notifications.')));
        return;
      }
      const chats = w.chats || [];
      if (!chats.length) {
        list.replaceChildren(h('div.waEmpty', null, h('span.waMark', null, '💬'), h('b', null, 'No new messages'),
          h('span.sub', null, w.running === false ? 'Open WhatsApp on this PC, with its notifications on.' : 'New WhatsApp messages show here until you read them.')));
        return;
      }
      list.replaceChildren(...chats.slice(0, Math.max(1, spot.h * 2 - 1)).map((c) => h('div.waChat', null,
        h('button.waOpen', { onclick: () => act('whatsapp', 'open') },
          h('span.waTop', null, h('b', null, c.chat), c.count > 1 ? h('span.waBadge', null, String(c.count)) : null, h('span.sub', null, waClock(c.at))),
          t.hidePreview ? null : h('span.waText', null, c.text || '')),
        h('button.round.waClear', { 'aria-label': 'Clear', onclick: () => act('whatsapp', 'clear', { chat: c.chat }) }, icon('close')))));
    };
  }
};

// Their Add sections ('Games and controllers', 'WhatsApp') are listed in tiles.js (CATALOG_GROUPS).
CATALOG.push(
  ['Games and controllers', 'Controller battery', 'game', { type: 'controllers', w: 4, h: 3 }],
  ['WhatsApp', 'WhatsApp messages', 'chat', { type: 'whatsapp', w: 6, h: 4 }]);

// Pop-ups run whatever page is showing, from the data the panel already polls.
setInterval(() => { try { if (S.config) { checkControllers(); checkWhatsApp(); } } catch (e) { console.error(e); } }, 2000);

/* ---------- Top bar parts (bar.js): controller batteries and WhatsApp unread ---------- */
barSummaryPart('controllers', 'controllers', { label: 'Controller batteries', group: 'Games and controllers', quiet: ['None connected'] });
barSummaryPart('whatsapp', 'whatsapp', { label: 'WhatsApp unread', group: 'WhatsApp', quiet: ['No new messages'] });

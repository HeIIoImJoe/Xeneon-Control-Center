// Game controllers (battery from Windows' own controller reports), and the pop-up card WhatsApp's alerts share (whatsapp.js).

// Tiles of one type on this panel, folders included, so pop-ups follow the tile's settings from any page.
function tilesOfType(type) {
  const found = [];
  const walk = (t) => { if (t.type === type) found.push(t); (t.tiles || []).forEach(walk); };
  ((panel() && panel().tiles) || []).forEach(walk);
  return found;
}

// A small card at the top of the panel for a few seconds, with no sound. Tapping it runs tap(). through: shown even while pop-ups are held.
function devAlert(a) {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const kind = a.kind || 'controllers'; // which app it is from, for its Mute
  if (alertMuted(kind)) return;
  if (!a.through && alertHold(kind, a)) return; // held for now: it is on the list (happens.js)
  const old = $('devAlert');
  if (old) old.remove();
  const box = h('div.spAlert.small.noSwipe.devAlert', { id: 'devAlert', style: { '--team': a.color || 'var(--accent)' } },
    h('button.saCard', { onclick: () => { close(); if (a.tap) a.tap(); } },
      h('span.saFx', null, a.mark),
      h('div.saText', null, h('b.saWord', null, a.word), h('span.saLine', null, a.line), a.sub ? h('span.sub', null, a.sub) : null)),
    // a.more: [label, fn], a second button beside the card (WhatsApp Web on WhatsApp's pop-ups).
    a.more ? h('button.pill.saMore', { onclick: () => { close(); a.more[1](); } }, a.more[0]) : null);
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => box.remove(), 350); };
  alertControls(box, close, kind, true);
  $('stage').append(box);
  alertLater(box, close, 6000);
}

/* ---------- Controllers ---------- */

const padsNow = (d) => (((d || S.data).controllers || {}).list) || [];
const padLow = new Set();

// "62%", "Charging 40%", or why there is no number.
function padBattery(p) {
  if (p.battery === null || p.battery === undefined) return p.power === 'notpresent' ? 'Wired' : 'Connected';
  return (p.power === 'charging' ? 'Charging ' : '') + p.battery + '%';
}

// "about 9 h left", once the companion has watched the level fall far enough to say (Controllers.cs).
const padLeft = (p) => (p.left ? 'about ' + (p.left < 60 ? p.left + ' min' : Math.round(p.left / 30) / 2 + ' h') + ' left' : '');
const padWord = (d) => { const c = (d || S.data).controllers; return !c ? 'Looking for controllers...' : c.error ? 'Controllers could not be read just now.' : 'No controller connected. Turn one on, or plug it in.'; };

// Every controller, however many the tile has room for, and Windows' own pages for them.
function padSheet() {
  const go = (text, args) => pick('actions', 'run', { steps: [{ kind: 'open', text, args: args || '' }] });
  return openSheet('Controllers', async () => [
    ...(padsNow().length ? padsNow().map((p) => ({ title: p.name, sub: [p.scuf ? 'Battery not reported' : padBattery(p), padLeft(p), p.wireless ? 'Wireless' : 'Wired'].filter((x, i, all) => x && all.indexOf(x) === i).join(', '), icon: 'game', stay: true })) : [{ title: padWord(), icon: 'game', stay: true }]),
    { heading: 'On your PC', note: 'These open on your main screen' },
    { title: 'Test sticks and buttons', sub: 'Pick one there, then Properties', icon: 'gauge', tap: go('control.exe', 'joy.cpl') },
    { title: 'Bluetooth settings', sub: 'To pair or connect a controller', icon: 'bluetooth', tap: go('ms-settings:bluetooth') }
  ]);
}

// Sounds for these pop-ups, chosen under Sounds (silent until one is picked).
SOUND_KINDS.push(['controllers', 'Controller battery low']);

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
    summary: (d) => { const p = padsNow(d); return p.length ? p.map((x) => padBattery(x)).join(' · ') : !d.controllers || d.controllers.error ? 'No reading yet' : 'None connected'; } },
  build(t, node, spot) {
    const list = h('div.padList');
    node.classList.add('pads');
    node.append(h('div.top', null, icon('game'), h('b', null, t.label || 'Controllers'), press('more', 'All controllers and settings', padSheet)), list);
    let key = '';
    return (d) => {
      const pads = padsNow(d), word = padWord(d), here = () => key === next;
      const next = JSON.stringify([pads, word]);
      if (next === key) return;
      key = next;
      node.classList.toggle('missing', !pads.length);
      if (!pads.length) { list.replaceChildren(h('div.padEmpty.sub', null, word)); return; }
      // The last place says how many more there are, when they do not all fit.
      const draw = (fit) => list.replaceChildren(...pads.slice(0, fit).map((p) => {
        const known = p.battery !== null && p.battery !== undefined;
        return h('div.budsSide.padRow' + (known ? '' : '.unknown') + (known && p.battery <= (Number(t.warnAt) > 0 ? Number(t.warnAt) : 15) ? '.low' : ''), { style: { '--level': known ? p.battery / 100 : 0 } },
          h('span.budsKey', null, p.name),
          h('span.value', null, h('b', null, known ? String(p.battery) : 'On'), known ? h('small', null, '%') : null),
          h('span.sub', null, known ? (p.power === 'charging' ? 'Charging' : padLeft(p) || (p.wireless ? 'Wireless' : '')) : p.scuf ? 'Battery not reported' : padBattery(p)));
      }), pads.length > fit ? h('button.padMore', { onclick: padSheet }, '+' + (pads.length - fit) + ' more') : '');
      const trim = (fit) => {
        draw(fit);
        const end = list.lastElementChild;
        if (fit > 1 && end && end.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom + 1) trim(fit - 1);
      };
      trim(pads.length);
      requestAnimationFrame(() => { if (here()) trim(pads.length); }); // measured again once the tile is on the panel
    };
  }
};

// Its Add section ('Games and controllers') is listed in tiles.js (CATALOG_GROUPS).
CATALOG.push(['Games and controllers', 'Controller battery', 'game', { type: 'controllers', w: 4, h: 3 }]);

// Pop-ups run whatever page is showing, from the data the panel already polls.
setInterval(() => { try { if (S.config) { checkControllers(); checkBuds(); } } catch (e) { console.error(e); } }, 2000);

/* ---------- Top bar part (bar.js): controller batteries ---------- */
barSummaryPart('controllers', 'controllers', { label: 'Controller batteries', group: 'Games and controllers', quiet: ['None connected', 'No reading yet'] });

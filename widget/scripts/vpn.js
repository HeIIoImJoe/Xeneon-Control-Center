// VPN: Proton VPN (pressed through its own window) and NordVPN (its command line). One tap connects to the fastest
// server or a chosen country, another disconnects.

const VPN_COUNTRIES = [
  ['United Kingdom', 'UK'], ['United States', 'US'], ['Netherlands', 'NL'], ['Germany', 'DE'], ['France', 'FR'], ['Ireland', 'IE'],
  ['Spain', 'ES'], ['Italy', 'IT'], ['Switzerland', 'CH'], ['Sweden', 'SE'], ['Norway', 'NO'], ['Canada', 'CA'],
  ['Japan', 'JP'], ['Australia', 'AU'], ['Singapore', 'SG'], ['Brazil', 'BR'], ['India', 'IN'], ['Mexico', 'MX'],
  // Names both apps' lists use the same way; one they spell differently is left to the app's own window.
  ['Albania', 'AL'], ['Argentina', 'AR'], ['Austria', 'AT'], ['Belgium', 'BE'], ['Bulgaria', 'BG'], ['Chile', 'CL'], ['Colombia', 'CO'], ['Costa Rica', 'CR'],
  ['Croatia', 'HR'], ['Cyprus', 'CY'], ['Denmark', 'DK'], ['Egypt', 'EG'], ['Estonia', 'EE'], ['Finland', 'FI'], ['Georgia', 'GE'], ['Greece', 'GR'],
  ['Hong Kong', 'HK'], ['Hungary', 'HU'], ['Iceland', 'IS'], ['Indonesia', 'ID'], ['Israel', 'IL'], ['Latvia', 'LV'], ['Lithuania', 'LT'], ['Luxembourg', 'LU'],
  ['Malaysia', 'MY'], ['Malta', 'MT'], ['Moldova', 'MD'], ['New Zealand', 'NZ'], ['Nigeria', 'NG'], ['Peru', 'PE'], ['Philippines', 'PH'], ['Poland', 'PL'],
  ['Portugal', 'PT'], ['Romania', 'RO'], ['Serbia', 'RS'], ['Slovakia', 'SK'], ['Slovenia', 'SI'], ['South Africa', 'ZA'], ['South Korea', 'KR'], ['Taiwan', 'TW'],
  ['Thailand', 'TH'], ['Ukraine', 'UA'], ['United Arab Emirates', 'AE'], ['Vietnam', 'VN']
];
const VPN_FIRST = 18; // the ones above the line in the menu
const VPN_LOOK = { proton: { color: '#6d4aff', short: 'Proton' }, nord: { color: '#4687ff', short: 'Nord' } };
const vpnList = (d) => ((d || S.data).vpn && (d || S.data).vpn.vpns) || [];
const vpnPick = (d, id) => { const all = vpnList(d); return all.find((v) => v.id === id) || all.find((v) => v.status === 'connected') || all[0] || null; };
const vpnCountry = (code) => { const c = VPN_COUNTRIES.find(([, k]) => k === code); return c ? c[0] : code || ''; };

function vpnLong(ms) {
  const m = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
}

// What the tile and switches say: "Protected · UK#885", "Connecting...", "Not protected".
function vpnStatus(d, v) {
  const s = (d || S.data).vpn || {};
  if (!v && !s.vpns) return { state: 'none', text: s.error ? 'Not available' : 'Checking...', sub: s.error ? 'Your VPN could not be read just now. Trying again.' : 'Looking for your VPN app' };
  if (!v) return { state: 'none', text: 'No VPN app found', sub: 'Install Proton VPN or NordVPN' };
  if (s.busy && s.busyWhat === v.id) return { state: 'busy', text: s.busy === 'connecting' ? 'Connecting...' : 'Disconnecting...', sub: v.name };
  if (v.status === 'connecting') return { state: 'busy', text: 'Connecting...', sub: v.name };
  if (v.status === 'connected') return { state: 'on', text: 'Protected', sub: [v.country ? vpnCountry(v.country) : '', v.server, s.since ? vpnLong(s.since) : ''].filter(Boolean).join(' · ') };
  return { state: 'off', text: 'Not protected', sub: vpnPauseText(s, v) || s.problem || v.name + ' is off' };
}

// A pause, in words. It always comes under "Not protected": nothing here may read as if the VPN were on.
function vpnPauseText(s, v) {
  const p = s.pause;
  if (!p || (v && p.vpn !== v.id)) return '';
  const min = Math.ceil((p.until - Date.now()) / 60000);
  return min > 0 && p.state === 'on' ? 'Paused, ' + min + ' min left' : 'Pause over. Your VPN is still off';
}

// While a full-screen game is in front, connecting or disconnecting takes a second tap: it drops the game's connection,
// and Proton VPN may bring its window up.
const vpnInGame = () => !!(S.data.foreground && S.data.foreground.game);
let vpnAsked = { what: '', at: 0 };
function vpnDo(action, args) {
  const what = action + ':' + args.vpn + ':' + (args.country || '');
  if (vpnInGame() && !(vpnAsked.what === what && Date.now() - vpnAsked.at < 5000)) {
    vpnAsked = { what, at: Date.now() };
    toast('A game is running. This interrupts its connection and may bring up the VPN app. Tap again to go ahead.');
    return;
  }
  vpnAsked = { what: '', at: 0 };
  return act('vpn', action, args);
}

function vpnGo(v, country) {
  if (!v) return;
  if (!country && v.status === 'connected') return vpnDo('disconnect', { vpn: v.id });
  // Asking again would drop the connection first (Proton VPN), for some seconds without it.
  if (country && v.status === 'connected' && vpnCountry(v.country) === country) return toast('Already connected to ' + country + '.');
  return vpnDo('connect', { vpn: v.id, country: country || '' });
}

const vpnPause = (v, minutes) => vpnDo('pause', { vpn: v.id, minutes });

/* ---------- Pop-ups: it turned off by itself, a chosen program opened without it, or a pause is over ---------- */

ALERT_NAMES.vpn = 'VPN';
SOUND_KINDS.push(['vpn', 'VPN is off', 'VPN']);
SOUND_SUGGEST.vpn = 'pulse';
const vpnApps = (t) => String(t.askFor || '').split(',').map((x) => x.trim()).filter(Boolean);
const vpnSeen = { dropped: undefined, app: '', pause: '' };
// It stays until it is answered or the VPN is back.
function vpnAlert(line, sub, v, key, pause) {
  devAlert({ kind: 'vpn', mark: '\u26a0\ufe0f', word: pause ? 'PAUSE OVER' : 'VPN IS OFF', line, sub, color: '#ff6b5e', tap: () => vpnSheet(), more: v ? ['Connect', () => vpnDo('connect', { vpn: v.id, country: (pause && pause.country) || '' })] : undefined, through: true }); // shown while pop-ups are held too (happens.js)
  const box = $('devAlert');
  if (box) { box.saHold = true; box.dataset.vpn = pause ? 'pause' : '1'; }
  alertSound('vpn', key, '', line, true);
}
// Called with the notes' check on every reading, whatever page shows (notes.js).
function checkVpn() {
  const s = S.data.vpn, tiles = tilesOfType('vpn');
  if (!s || !s.vpns) return;
  const box = $('devAlert'), up = s.vpns.find((v) => v.status === 'connected');
  const p = s.pause, over = p && p.state === 'over' ? p.vpn + p.until : ''; // "over" once no game is going on (Vpn.cs)
  if (box && (up ? box.dataset.vpn : !p && box.dataset.vpn === 'pause')) { box.saHold = false; box.remove(); }
  const first = vpnSeen.dropped === undefined; // a page just loaded does not tell old news
  if (over && !up && over !== vpnSeen.pause) vpnAlert('Your VPN is still off', 'You are not protected', s.vpns.find((v) => v.id === p.vpn), 'pause:' + over, p);
  vpnSeen.pause = over;
  if (s.dropped !== vpnSeen.dropped) {
    vpnSeen.dropped = s.dropped || null;
    if (s.dropped && (!first || Date.now() - s.dropped < 60000) && tiles.some((t) => t.dropAlert)) vpnAlert('Your VPN is no longer connected', 'You are not protected', vpnPick(null, tiles[0].vpn), 'off:' + s.dropped);
  }
  // Once each time a chosen program comes to the front with the VPN off.
  const f = S.data.foreground || {}, now = appName(f.app);
  if (now === vpnSeen.app) return;
  vpnSeen.app = now;
  const t = now && !up && !s.busy && !(p && p.state === 'on') && tiles.find((x) => vpnApps(x).some((a) => appName(a) === now || a.toLowerCase() === String(f.name || '').toLowerCase()));
  if (t) vpnAlert((f.name || f.app) + ' is open and your VPN is off', 'You are not protected', vpnPick(null, t.vpn), 'app:' + now + ':' + Date.now());
}

// The address websites see, asked for only on a tap (companion: vpn address).
const vpnAddress = async () => { const r = await act('vpn', 'address'); return r && r.ip ? r.ip : ''; };
const vpnRate = (v) => (v && v.status === 'connected' && typeof v.down === 'number' ? '\u2193 ' + vpnSpeed(v.down) + '  \u2191 ' + vpnSpeed(v.up) : '');
const vpnSpeed = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB/s' : Math.round(b / 1024) + ' KB/s');

function vpnSheet(prefer) {
  return openSheet('VPN', async () => {
    const all = vpnList(), none = vpnStatus(null, null);
    if (!all.length && !(S.data.vpn || {}).vpns) return [{ heading: none.text, note: none.sub }, { title: 'Look again', icon: 'restart', stay: true, tap: () => vpnSheet() }];
    // No VPN app: where to get one, instead of a lone row with nothing to tap ("More countries" opened to this).
    const get = (url) => () => (typeof connOpenUrl === 'function' ? connOpenUrl(url) : window.open(url, '_blank', 'noreferrer'));
    if (!all.length) return [{ heading: 'No VPN app found', note: 'This works with Proton VPN or NordVPN. Install one on this PC, open it once, and its countries show here.' },
      { title: 'Get Proton VPN', sub: 'protonvpn.com/download', icon: 'open', tap: get('https://protonvpn.com/download') },
      { title: 'Get NordVPN', sub: 'nordvpn.com/download', icon: 'open', tap: get('https://nordvpn.com/download/') }];
    // In a game each of these rows asks for its second tap here, in the row.
    const confirm = vpnInGame(), change = (action, args) => () => act('vpn', action, args);
    const country = (v) => ([name, code]) => ({
      title: name, sub: v.status === 'connected' && v.country === code ? 'Connected now' : '', icon: 'globe', confirm,
      active: v.status === 'connected' && v.country === code, tap: change('connect', { vpn: v.id, country: name })
    });
    return [...all.flatMap((v) => {
      const st = vpnStatus(null, v);
      return [
        { heading: v.name, note: st.text + (st.state === 'on' && st.sub ? ' · ' + st.sub : '') },
        v.status === 'connected'
          ? { title: 'Disconnect', sub: 'Turn ' + v.name + ' off', icon: 'close', confirm, tap: change('disconnect', { vpn: v.id }) }
          : { title: 'Fastest server', sub: 'Connect to the quickest server for you', icon: 'bolt', confirm, tap: change('connect', { vpn: v.id }) },
        ...vpnPauseRows(v, confirm),
        ...(v.id === 'nord' ? [{ title: 'Your Dedicated IP', sub: 'Only with that add-on on your Nord plan', icon: 'globe', confirm, tap: change('connect', { vpn: v.id, country: 'Dedicated IP' }) }] : []),
        ...VPN_COUNTRIES.slice(0, VPN_FIRST).map(country(v)),
        { heading: 'More countries', note: v.name + ' says so if your plan has no servers there' },
        ...VPN_COUNTRIES.slice(VPN_FIRST).map(country(v)),
        { title: 'Open ' + v.name, sub: 'For every country, city and setting', icon: 'open', confirm, tap: () => act('vpn', 'open', { vpn: v.id }) }
      ];
    }), ...vpnAskRows(), { heading: 'Your address' }, { title: 'Check my public address', sub: 'Asks api.ipify.org what websites see', icon: 'globe', stay: true,
      tap: async () => { const ip = await vpnAddress(); if (ip) toast('Websites see ' + ip); } }];
  });
}

// Pause while it is on; while it is paused, or the pause is over, a way to put that away.
function vpnPauseRows(v, confirm) {
  const p = (S.data.vpn || {}).pause;
  if (p && p.vpn === v.id && v.status !== 'connected') return [{ title: 'Stay off', sub: 'Forget the pause, and do not ask about it', icon: 'close', tap: () => act('vpn', 'stayOff', { vpn: v.id }) }];
  if (v.status !== 'connected') return [];
  return [5, 15, 60].map((m) => ({ title: 'Pause for ' + (m === 60 ? '1 hour' : m + ' minutes'), sub: 'Not protected. Asks you to connect at ' + new Date(Date.now() + m * 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), icon: 'pause', confirm, tap: () => act('vpn', 'pause', { vpn: v.id, minutes: m }) }));
}
// "Ask when these open": the programs lately in front, ticked onto the VPN tile's own list.
function vpnAskRows() {
  const t = tilesOfType('vpn')[0];
  if (!t || typeof nbApps === 'undefined') return [];
  const mine = vpnApps(t), has = (app) => mine.some((a) => appName(a) === app);
  const all = new Map([...mine.map((a) => [appName(a), a]), ...nbApps]);
  return [{ heading: 'Ask when these open with the VPN off', note: all.size ? 'A pop-up offers to connect' : 'Bring a program to the front on the PC once, and it shows here' },
    ...[...all].map(([app, name]) => ({ title: name, icon: 'apps', active: has(app), stay: true, tap: () => {
      const at = tilesOfType('vpn')[0]; if (!at) return;
      const now = vpnApps(at), on = now.some((a) => appName(a) === app);
      tileSave(at, { askFor: (on ? now.filter((a) => appName(a) !== app) : [...now, app]).join(', ') });
      vpnSheet();
    } }))];
}

menus.vpn = ['VPN', 'shield', () => vpnSheet()];

function vpnPauseSheet(v) {
  if (v) return openSheet('Pause ' + v.name, async () => [{ heading: 'You are not protected while it is paused', note: 'It does not connect again by itself' }, ...vpnPauseRows(v, vpnInGame())]);
}

TOGGLES.vpn = ['VPN', 'shield', 'shield', (d) => { const v = vpnPick(d); return v ? v.status === 'connected' : undefined; },
  (on) => { const v = vpnPick(); return v && vpnDo(on ? 'connect' : 'disconnect', { vpn: v.id }); }, () => vpnSheet()];

TYPES.vpn = {
  fields: [
    ['vpn', 'VPN app', 'select', () => [['', 'Whichever is installed'], ['proton', 'Proton VPN'], ['nord', 'NordVPN']]],
    ['country', 'Connect to', 'select', () => [['', 'Fastest server'], ...VPN_COUNTRIES.map(([n]) => [n, n])]],
    ['favs', 'Quick countries (comma separated, e.g. UK, US, NL)', 'text'],
    ['dropAlert', 'Tell me if the VPN turns off by itself', 'check'],
    ['askFor', 'Ask when these programs open with it off (comma separated)', 'text'],
    ['label', 'Title', 'text']
  ],
  build(t, node, spot) {
    const title = h('b'), sub = h('span.sub'), state = h('span.vpnState');
    const ring = h('button.vpnShield', { 'aria-label': 'Connect or disconnect', onclick: () => vpnGo(vpnPick(null, t.vpn), t.country) }, icon('shield'), h('i.vpnPulse'));
    const favs = (t.favs || 'UK, US, NL, DE').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean).map((k) => k === 'GB' ? 'UK' : k);
    const chips = spot.w >= 5 && spot.h >= 3 && h('div.vpnChips', null, favs.slice(0, Math.max(2, Math.floor(spot.w / 1.6))).map((code) => {
      const b = h('button.vpnChip', { onclick: () => vpnGo(vpnPick(null, t.vpn), vpnCountry(code)) }, code);
      b.dataset.code = code;
      return b;
    }), h('button.vpnChip.more', { onclick: () => vpnSheet(), 'aria-label': 'More countries' }, icon('more')));
    // From 6x4: what goes through the tunnel now, and a button that asks which address websites see.
    const roomy = spot.w >= 6 && spot.h >= 4, rate = h('span.sub.vpnRate'), addressText = h('span', null, 'Check my address');
    let told = 0; // the companion measures the traffic only while a tile like this one says it shows it
    const tell = () => { if (Date.now() - told > 10000 && S.online && !document.hidden && node.isConnected && node.checkVisibility()) { told = Date.now(); api('do', { service: 'vpn', action: 'rates' }).catch(() => {}); } };
    let link = ''; // what the connection was when the address was asked for: another one has another address
    const address = h('button.pill.quiet.vpnAddress', { hidden: !roomy, onclick: async () => {
      const asked = link;
      setText(addressText, 'Checking...');
      const ip = await vpnAddress();
      setText(addressText, asked === link && ip || 'Check my address');
      if (ip) setTimeout(() => setText(addressText, 'Check my address'), 60000); // not left on show
    } }, icon('globe'), addressText);
    // Pause, on a tile with room; while paused, the way back is the shield.
    const pause = roomy ? h('button.pill.quiet.vpnAddress', { hidden: true, onclick: () => vpnPauseSheet(vpnPick(null, t.vpn)) }, icon('pause'), h('span', null, 'Pause')) : null;
    // Proton VPN is pressed through its own window, so it must be running; NordVPN's command line needs its app too.
    const opens = { proton: appButton('proton'), nord: appButton('nord') };
    node.classList.add('vpnTile', spot.w >= 5 && spot.h <= 2 ? 'row' : spot.w >= 4 ? 'wide' : 'tall');
    // A small tile two rows high (3x2): a smaller shield and type, so the circle, the state and its line all fit.
    node.classList.toggle('mini', spot.w < 5 && spot.h <= 2);
    node.append(ring, h('div.vpnText', null, title, state, sub, rate, opens.proton, opens.nord, roomy ? h('div.vpnDoes', null, address, pause) : address), ...(chips ? [chips] : []));
    return (d) => {
      const v = vpnPick(d, t.vpn), st = vpnStatus(d, v);
      for (const [id, b] of Object.entries(opens)) b.show(v && v.id === id && v.running === false && v.status !== 'connected' ? d : {});
      node.dataset.state = st.state;
      node.classList.toggle('vpnPaused', st.state === 'off' && !!vpnPauseText(d.vpn || {}, v));
      const now = [st.state, v && v.id, v && v.server].join();
      if (now !== link) { link = now; setText(addressText, 'Check my address'); }
      if (chips) chips.hidden = !v;
      address.hidden = !roomy || !v;
      if (pause) pause.hidden = st.state !== 'on';
      if (v) node.style.setProperty('--vpn', VPN_LOOK[v.id] ? VPN_LOOK[v.id].color : 'var(--accent)');
      setText(title, t.label || (v ? v.name : 'VPN'));
      setText(state, st.text);
      setText(sub, st.sub);
      if (roomy && v && v.status === 'connected') tell();
      setText(rate, roomy ? vpnRate(v) : '');
      if (chips) chips.querySelectorAll('.vpnChip[data-code]').forEach((b) => b.classList.toggle('on', !!v && v.status === 'connected' && v.country === b.dataset.code));
    };
  }
};

CATALOG.push(
  ['VPN', 'VPN', 'shield', { type: 'vpn', w: 6, h: 3 }],
  ['VPN', 'VPN switch', 'shield', { type: 'toggle', what: 'vpn', w: 2, h: 2 }],
  ['VPN', 'VPN countries', 'globe', { type: 'menu', what: 'vpn', w: 2, h: 2 }]);

/* ---------- Top bar part (bar.js): protected or not ---------- */
barPart('vpn', { label: 'VPN status', group: 'VPN', icon: 'shield', cells: 3,
  render(node) {
    const dot = h('span.bpDot'), text = h('span.bpText');
    node.append(dot, text);
    return (d) => {
      const v = vpnPick(d), st = vpnStatus(d, v);
      node.hidden = st.state === 'none';
      dot.className = 'bpDot' + (st.state === 'on' ? '.on' : st.state === 'busy' ? '.warn' : '.bad').replace('.', ' ');
      setText(text, st.text);
    };
  },
  tap: () => vpnSheet() });

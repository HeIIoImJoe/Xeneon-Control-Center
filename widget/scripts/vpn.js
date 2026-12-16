// VPN: Proton VPN (pressed through its own window) and NordVPN (its command line). One tap connects to the fastest
// server or a chosen country, another disconnects.

const VPN_COUNTRIES = [
  ['United Kingdom', 'UK'], ['United States', 'US'], ['Netherlands', 'NL'], ['Germany', 'DE'], ['France', 'FR'], ['Ireland', 'IE'],
  ['Spain', 'ES'], ['Italy', 'IT'], ['Switzerland', 'CH'], ['Sweden', 'SE'], ['Norway', 'NO'], ['Canada', 'CA'],
  ['Japan', 'JP'], ['Australia', 'AU'], ['Singapore', 'SG'], ['Brazil', 'BR'], ['India', 'IN'], ['Mexico', 'MX']
];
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
  if (!v) return { state: 'none', text: 'No VPN app found', sub: 'Install Proton VPN or NordVPN' };
  if (s.busy && s.busyWhat === v.id) return { state: 'busy', text: s.busy === 'connecting' ? 'Connecting...' : 'Disconnecting...', sub: v.name };
  if (v.status === 'connecting') return { state: 'busy', text: 'Connecting...', sub: v.name };
  if (v.status === 'connected') return { state: 'on', text: 'Protected', sub: [v.country ? vpnCountry(v.country) : '', v.server, s.since ? vpnLong(s.since) : ''].filter(Boolean).join(' · ') };
  return { state: 'off', text: 'Not protected', sub: s.problem || v.name + ' is off' };
}

function vpnGo(v, country) {
  if (!v) return;
  if (!country && v.status === 'connected') return act('vpn', 'disconnect', { vpn: v.id });
  return act('vpn', 'connect', { vpn: v.id, country: country || '' });
}

function vpnSheet(prefer) {
  return openSheet('VPN', async () => {
    const all = vpnList();
    // No VPN app: where to get one, instead of a lone row with nothing to tap ("More countries" opened to this).
    const get = (url) => () => (typeof connOpenUrl === 'function' ? connOpenUrl(url) : window.open(url, '_blank', 'noreferrer'));
    if (!all.length) return [{ heading: 'No VPN app found', note: 'This works with Proton VPN or NordVPN. Install one on this PC, open it once, and its countries show here.' },
      { title: 'Get Proton VPN', sub: 'protonvpn.com/download', icon: 'open', tap: get('https://protonvpn.com/download') },
      { title: 'Get NordVPN', sub: 'nordvpn.com/download', icon: 'open', tap: get('https://nordvpn.com/download/') }];
    return all.flatMap((v) => {
      const st = vpnStatus(null, v);
      return [
        { heading: v.name, note: st.text + (st.state === 'on' && st.sub ? ' · ' + st.sub : '') },
        v.status === 'connected'
          ? { title: 'Disconnect', sub: 'Turn ' + v.name + ' off', icon: 'close', tap: () => act('vpn', 'disconnect', { vpn: v.id }) }
          : { title: 'Fastest server', sub: 'Connect to the quickest server for you', icon: 'bolt', tap: () => act('vpn', 'connect', { vpn: v.id }) },
        ...VPN_COUNTRIES.map(([name, code]) => ({
          title: name, sub: v.status === 'connected' && v.country === code ? 'Connected now' : '', icon: 'globe',
          active: v.status === 'connected' && v.country === code, tap: () => act('vpn', 'connect', { vpn: v.id, country: name })
        })),
        { title: 'Open ' + v.name, sub: 'For every country, city and setting', icon: 'open', tap: () => act('vpn', 'open', { vpn: v.id }) }
      ];
    });
  });
}

menus.vpn = ['VPN', 'shield', () => vpnSheet()];

TOGGLES.vpn = ['VPN', 'shield', 'shield', (d) => { const v = vpnPick(d); return v ? v.status === 'connected' : undefined; },
  (on) => { const v = vpnPick(); return v && act('vpn', on ? 'connect' : 'disconnect', { vpn: v.id }); }, () => vpnSheet()];

TYPES.vpn = {
  fields: [
    ['vpn', 'VPN app', 'select', () => [['', 'Whichever is installed'], ['proton', 'Proton VPN'], ['nord', 'NordVPN']]],
    ['country', 'Connect to', 'select', () => [['', 'Fastest server'], ...VPN_COUNTRIES.map(([n]) => [n, n])]],
    ['favs', 'Quick countries (comma separated, e.g. UK, US, NL)', 'text'],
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
    // Proton VPN is pressed through its own window, so it must be running; NordVPN's command line needs its app too.
    const opens = { proton: appButton('proton'), nord: appButton('nord') };
    node.classList.add('vpnTile', spot.w >= 5 && spot.h <= 2 ? 'row' : spot.w >= 4 ? 'wide' : 'tall');
    // A small tile two rows high (3x2): a smaller shield and type, so the circle, the state and its line all fit.
    node.classList.toggle('mini', spot.w < 5 && spot.h <= 2);
    node.append(ring, h('div.vpnText', null, title, state, sub, opens.proton, opens.nord), ...(chips ? [chips] : []));
    return (d) => {
      const v = vpnPick(d, t.vpn), st = vpnStatus(d, v);
      for (const [id, b] of Object.entries(opens)) b.show(v && v.id === id && v.running === false && v.status !== 'connected' ? d : {});
      node.dataset.state = st.state;
      if (v) node.style.setProperty('--vpn', VPN_LOOK[v.id] ? VPN_LOOK[v.id].color : 'var(--accent)');
      setText(title, t.label || (v ? v.name : 'VPN'));
      setText(state, st.text);
      setText(sub, st.sub);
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

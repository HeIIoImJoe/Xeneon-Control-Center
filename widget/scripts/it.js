// IT and security tiles: official service status pages, your own monitors, public threat feeds and network tools.
// The companion (service "it", companion\ItTools.cs) reads the tiles' settings from the layout and does every check;
// the panel only draws. The subnet calculator and password generator run here and keep nothing.

const IT_SERVICES = [['github', 'GitHub'], ['cloudflare', 'Cloudflare'], ['discord', 'Discord'], ['atlassian', 'Atlassian'], ['openai', 'OpenAI'], ['claude', 'Claude'],
  ['dropbox', 'Dropbox'], ['zoom', 'Zoom'], ['slack', 'Slack'], ['m365', 'Microsoft 365'], ['azure', 'Azure'], ['aws', 'AWS'], ['gcloud', 'Google Cloud'], ['gworkspace', 'Google Workspace'],
  ['figma', 'Figma'], ['reddit', 'Reddit'], ['1password', '1Password'], ['digitalocean', 'DigitalOcean'], ['vercel', 'Vercel'], ['npm', 'npm'], ['linear', 'Linear'],
  ['nable', 'N-able']];
const IT_DEFAULT = ['github', 'cloudflare', 'discord', 'slack', 'm365', 'azure', 'aws', 'gcloud'];
const IT_LEVELS = { major: 0, down: 0, minor: 1, warn: 1, maint: 2, unknown: 3, wait: 4, ok: 5, up: 5 };
const IT_FEEDS = [['kev', 'Exploited (CISA)'], ['high', 'High scores'], ['nvd', 'CVE search'], ['sonicwall', 'SonicWall'], ['radar', 'Outages (Radar)']];

const itData = (d) => (d || S.data).it || {};
const IT_THREAT_MAP = 'https://securitycenter.sonicwall.com/m/page/capture-labs-threat-metrics';
const itOpen = (url) => { act('it', 'open', { url }); toast('Opened in the browser on your PC.'); };
// No answer for this tile yet: why, in place of "nothing set up". '' once the companion has answered for it.
const itWait = (d, map, t) => { const it = itData(d); return (it[map] || {})[t.id] ? '' : it.error ? 'Could not be read' : 'Loading...'; };
const itWaitBox = (why, d) => itEmpty(why, why === 'Loading...' ? 'Waiting for the first answer.' : itData(d).error);
const itDot = (level) => h('i.itDot', { 'data-level': level });
const itHead = (name, title, ...more) => h('div.top', null, icon(name), h('b', null, title), ...more);

// Draws only when what is shown has changed.
function itDraw(body, value, make) {
  const next = JSON.stringify(value);
  if (body.itKey === next) return;
  body.itKey = next;
  const at = body.scrollTop;
  body.replaceChildren(...make().filter(Boolean));
  body.scrollTop = at;
}

const itEmpty = (title, text) => h('div.itEmpty', null, h('b', null, title), h('span', null, text));

// Tabs that would wrap onto a second row (a small tile) stay on one row: the ones that do not fit move into a
// More tab, which lists them in a sheet. Measured after layout, so it runs again whenever the picked tab changes.
function itFitTabs(tabs) {
  requestAnimationFrame(() => {
    const old = tabs.querySelector('.itTabMore');
    if (old) old.remove();
    const all = [...tabs.querySelectorAll('.itTab')];
    all.forEach((b) => { b.hidden = false; });
    if (all.length < 2 || !tabs.offsetWidth) return;
    const top = all[0].offsetTop;
    if (!all.some((b) => b.offsetTop > top)) return;
    const more = h('button.itTab.itTabMore');
    tabs.append(more);
    const label = () => {
      const on = all.find((b) => b.hidden && b.classList.contains('on'));
      more.classList.toggle('on', !!on);
      more.textContent = (on ? on.textContent : 'More') + ' ▾';
    };
    all.forEach((b) => { if (b.offsetTop > top) b.hidden = true; });
    label();
    for (let i = all.length - 1; i > 0 && more.offsetTop > top; i--) { all[i].hidden = true; label(); }
    more.onclick = () => openSheet('Show', async () => all.filter((b) => b.hidden).map((b) => ({ title: b.textContent, icon: b.classList.contains('on') ? 'check' : 'list', tap: () => b.click() })));
  });
}

// A grid of buttons shows whole rows only: what would be cut at the bottom goes into a "+N more" button in the last
// place, which lists the rest in a sheet. name(n) gives each button's title there; data-group, if set, its group.
function itFitGrid(body, title, name) {
  requestAnimationFrame(() => {
    const old = body.querySelector('.itMore');
    if (old) old.remove();
    const kids = [...body.children];
    kids.forEach((n) => { n.hidden = false; });
    const box = body.getBoundingClientRect();
    if (!box.height || kids.length < 2 || kids[kids.length - 1].getBoundingClientRect().bottom <= box.bottom + 1) return;
    // The More button takes the last place that fits, and moves back until it is whole itself.
    let cut = Math.max(0, kids.findIndex((n) => n.getBoundingClientRect().bottom > box.bottom + 1) - 1);
    let rest = [];
    const label = h('b');
    const more = h('button.itLink.itMore', { onclick: () => openSheet(title, async () => rest.map((n) => ({ title: name(n), sub: n.dataset.group || '', icon: 'open', tap: () => n.click() }))) }, label);
    body.append(more);
    do {
      rest = kids.slice(cut);
      kids.forEach((n, i) => { n.hidden = i >= cut; });
      label.textContent = '+' + rest.length + ' more';
      body.insertBefore(more, rest[0]);
    } while (cut-- > 0 && more.getBoundingClientRect().bottom > box.bottom + 1);
  });
}

/* ---------- Service status ---------- */

const itStatusList = (d, t) => {
  const it = itData(d);
  return ((it.statusTiles || {})[t.id] || []).map((id) => (it.status || {})[id]).filter(Boolean);
};

function itStatusSummary(list) {
  const bad = list.filter((s) => s.level === 'major' || s.level === 'minor').length;
  if (bad) return bad + ' with problems';
  if (list.some((s) => s.level === 'wait')) return 'Checking...';
  const unknown = list.filter((s) => s.level === 'unknown').length;
  if (unknown) return unknown + ' not reachable';
  const maint = list.filter((s) => s.level === 'maint').length;
  return maint ? maint + ' in maintenance' : list.length ? 'All running' : '';
}

// The trouble going on now, and the earlier ones this PC saw (kept by the companion).
const itPast = (d, id) => ((itData(d).past || {})[id] || []);
function itTroubleFor(d, s) {
  const now = itPast(d, s.id)[0];
  return now && !now.to && (s.level === 'major' || s.level === 'minor') ? 'for ' + (now.atLeast ? 'at least ' : '') + (Date.now() - now.from < 60000 ? 'under a minute' : itSince(now.from)) : '';
}
function itPastRow(x) {
  const from = new Date(x.from), mins = Math.round((x.to - x.from) / 60000);
  return { title: from.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + from.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' · ' + (x.atLeast ? 'at least ' : '') + (mins < 1 ? 'a minute' : itSince(Date.now() - mins * 60000)), sub: x.text, icon: 'clock', stay: true };
}

function itStatusSheet(s) {
  return openSheet(s.name, async () => {
    const now = (itData().status || {})[s.id] || s, past = itPast(null, s.id).filter((x) => x.to), lasting = itTroubleFor(null, now);
    return [
      { heading: now.text, note: [lasting, now.items.length ? '' : 'Nothing listed on the status page'].filter(Boolean).join(' · ') },
      ...now.items.map((x) => ({ title: x.title, sub: x.sub, icon: 'warning', stay: !x.link, tap: x.link ? () => itOpen(x.link) : null })),
      { heading: 'Open' },
      { title: 'Open the status page', sub: 'In the browser on your PC', icon: 'open', tap: () => itOpen(now.link) },
      IT_GUIDE_FOR[now.id] ? { title: 'Quick fixes', sub: 'When it is your end, not theirs', icon: 'gauge', tap: () => itGuidePop(IT_GUIDE_FOR[now.id]) } : null,
      { title: 'Check Downdetector', sub: 'Reports from other users, in the browser on your PC', icon: 'open', tap: () => itOpen('https://downdetector.co.uk/') },
      ...((itData().loud || []).includes(now.id) ? itPauseRows(now.id, (itData().paused || {})[now.id], now.level === 'minor' || now.level === 'major') : []),
      ...(past.length ? [{ heading: 'Earlier trouble', note: 'Seen by this PC while the app was running' }, ...past.map(itPastRow)] : [])
    ].filter(Boolean);
  });
}

TYPES.itstatus = {
  fields: [['label', 'Title', 'text'],
    ['services', 'Services to watch', 'checks', () => IT_SERVICES],
    ['custom', 'Other status pages, one per line: "Name, https://status.example.com". Statuspage, status.io and StatusDashboard pages work. Add regions=UK,EU (or products=...) at the end to show only some', 'textarea'],
    ['awsRegions', 'AWS: only these regions (e.g. London, Ireland). Empty for all', 'text'],
    ['nableRegions', 'N-able: only these regions (Americas, Europe, APAC). Global services always show. Empty for all', 'text'],
    ['nableProducts', 'N-able: only these products (e.g. N-central, N-sight, Cove, Take Control). Empty for all', 'text'],
    ['quiet', 'No pop-ups from this tile\'s services', 'check']],
  compact: { label: 'Service status', icon: 'shield', when: (s) => s.w <= 3 && s.h <= 2, summary: (d, t) => itWait(d, 'statusTiles', t) || itStatusSummary(itStatusList(d, t)) || 'Nothing pinned' },
  build(t, node) {
    const summary = h('span.sub'), body = h('div.itBody.itStatus');
    node.classList.add('itTile');
    node.append(itHead('shield', t.label || 'Service status', summary), body);
    return (d) => {
      const list = itStatusList(d, t).slice().sort((a, b) => IT_LEVELS[a.level] - IT_LEVELS[b.level]);
      setText(summary, itStatusSummary(list));
      const lasting = list.map((s) => itTroubleFor(d, s)), held = list.map((s) => itPaused((itData(d).paused || {})[s.id]));
      const why = itWait(d, 'statusTiles', t);
      itDraw(body, [list, lasting, why, held], () => list.length
        ? list.map((s, i) => h('button.itCard', { 'data-level': held[i] ? 'paused' : s.level, onclick: () => itStatusSheet(s) }, itDot(held[i] ? 'wait' : s.level), h('div', null, h('b', null, s.name), h('span.sub', null, [held[i], s.text].filter(Boolean).join(' · ')), lasting[i] ? h('span.sub.itLasting', null, lasting[i]) : null)))
        : [why ? itWaitBox(why, d) : itEmpty('Nothing pinned', 'Choose services in this tile\'s settings.')]);
    };
  }
};

/* ---------- Monitors ---------- */

const IT_KINDS = { ping: 'Ping', tcp: 'TCP port', http: 'Web', dns: 'DNS', tls: 'Certificate', snmp: 'SNMP', domain: 'Domain', support: 'Support date' };
const itDated = (m) => m.kind === 'domain' || m.kind === 'support';

const itMonList = (d, t) => {
  const it = itData(d);
  return ((it.monitorTiles || {})[t.id] || []).map((key) => ({ key, ...(it.monitors || {})[key] })).filter((m) => m.name);
};

function itMonSummary(list) {
  const down = list.filter((m) => m.state === 'down').length, warn = list.filter((m) => m.state === 'warn').length;
  return down ? down + ' down' : warn ? warn + ' to look at' : list.some((m) => m.state === 'wait') ? 'Checking...' : list.length ? 'All up' : '';
}

const itSince = (ms) => { const m = Math.max(0, Math.floor((Date.now() - ms) / 60000)); return m < 1 ? 'just now' : m < 60 ? m + ' min' : m < 2880 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : Math.floor(m / 1440) + ' days'; };

// The last results as a line, with a red mark for each one that failed.
function itSpark(values) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'itSpark');
  svg.setAttribute('viewBox', '0 0 120 30');
  svg.setAttribute('preserveAspectRatio', 'none');
  const max = Math.max(10, ...values), step = 120 / 59, start = 60 - values.length;
  const add = (tag, attributes) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attributes)) n.setAttribute(k, v); svg.append(n); };
  let run = [];
  const flush = () => {
    if (run.length) add('polyline', { points: run.length === 1 ? run[0] + ' ' + run[0] : run.join(' '), class: 'line' });
    run = [];
  };
  values.forEach((v, i) => {
    const x = ((start + i) * step).toFixed(1);
    if (v < 0) { flush(); add('rect', { x: Math.min(118, x), y: 2, width: 2, height: 26, class: 'fail' }); } else run.push(x + ',' + (28 - (v / max) * 25).toFixed(1));
  });
  flush();
  return svg;
}

// "99.8% · 24 h": checks answered, out of the hours there are checks for.
const itUptime = (m) => { const u = m.uptime; return u && u.day !== null && u.dayChecks >= 5 ? u.day + '% · ' + (u.hours >= 23 ? 24 : u.hours) + ' h' : ''; };

// Asks for a check, then draws the open sheet again with its answer.
async function itCheckNow(key) {
  const at = () => ((itData().monitors || {})[key] || {}).at, was = at(), top = $('sheet').firstChild;
  toast('Checking it now.');
  await act('it', 'check', { key });
  for (let i = 0; i < 40 && at() === was; i++) await new Promise((r) => setTimeout(r, 500));
  if (at() !== was && !$('sheet').hidden && $('sheet').firstChild === top && top) itMonSheet(key);
}

// "Working on it": pop-ups held back for a while. It is still checked, and there is no "for ever".
const itPaused = (until) => (until === undefined || until === null ? '' : until ? 'Paused until ' + new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Paused until it is back');
function itPauseRows(key, until, bad) {
  const set = (minutes, said) => ({ icon: minutes < 0 ? 'bell' : 'timer', tap: async () => { if (await act('it', 'pause', { key, minutes }) !== undefined) toast(said); } });
  if (itPaused(until)) return [{ heading: 'Pop-ups' }, { title: 'Turn its pop-ups back on', sub: itPaused(until) + '. It is still checked', ...set(-1, 'Its pop-ups are on again.') }];
  const note = 'You are told if it is still not right when the pause ends';
  return [{ heading: 'Working on it? Pause its pop-ups', note }, { title: 'For 30 minutes', ...set(30, 'Paused for 30 minutes.') }, { title: 'For 2 hours', ...set(120, 'Paused for 2 hours.') },
    bad ? { title: 'Until it is back', sub: 'You are told when it is', ...set(0, 'Paused until it is back.') } : null].filter(Boolean);
}

// One tap runs the checks that belong together and says in a sentence what was seen.
async function itDiagnose(key) {
  const m = (itData().monitors || {})[key];
  if (!m) return;
  const pop = popup('What is wrong here?'), at = new Date();
  pop.body.append(h('div.itResults', null, h('b', null, m.name), h('span.sub', null, 'Trying the name, ping, the port, the check itself and this PC\'s own internet. About five seconds...')));
  const r = await act('it', 'diagnose', { key });
  if (!pop.body.isConnected) return;
  if (!r || r.error) { pop.body.replaceChildren(h('span.itNote', null, (r && r.error) || 'The checks could not be run. Try again.')); return; }
  const time = (d) => d.toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const ticket = [m.name + ' (' + IT_KINDS[m.kind] + ' ' + m.target + ')', m.state === 'down' && m.since ? 'Down since ' + time(new Date(m.since)) + ', for ' + itSince(m.since) : '', 'Checked ' + time(at) + ' from this PC', '', r.answer, '',
    ...r.rows.map((x) => x.name + ': ' + x.detail)].filter((x, i, l) => x || l[i - 1]).join('\n');
  pop.body.replaceChildren(h('div.itResults.itWrong', null, h('b.itAnswer', null, r.answer), h('span.sub', null, m.name + ' · checked at ' + at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
    h('div.itForm', null, h('button.pill', { onclick: () => itCopy(ticket) }, icon('copy'), 'Copy for the ticket'), h('button.pill.quiet', { onclick: () => { pop.close(); itDiagnose(key); } }, icon('restart'), 'Check again')),
    ...r.rows.map((x) => h('div.itRow', null, itDot({ ok: 'ok', warn: 'warn', bad: 'down' }[x.level] || 'wait'), h('div', null, h('b', null, x.name), h('span.sub.itWrap', null, x.detail))))));
}

/* ---------- Waking another PC on this network ---------- */
const itHostOf = (m) => { const s = String(m.target).replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, ''); return s.replace(/:\d+$/, ''); };
const itOwnNetwork = (host) => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d/.test(host) || /^[a-z0-9-]+(\.local|\.lan|\.home)?$/i.test(host) && !/^\d+$/.test(host);
const itWakes = () => itData().wakes || [];
async function itWakeSave(host, name) {
  const r = await act('it', 'net.wakeSave', { host, name });
  if (r) toast(r.error || (name || host) + ' can be woken from here now.');
  return !!(r && !r.error);
}
// Sends the wake-up and waits, up to three minutes, for it to answer. Nothing is asked once the pop-up is closed.
async function itWake(w) {
  const pop = popup('Wake ' + w.name), said = h('b', null, 'Wake-up sent. Waiting for it to answer...'), sub = h('span.sub', null, '');
  pop.body.append(h('div.itResults', null, said, sub));
  const r = await act('it', 'net.wake', { host: w.ip }), from = Date.now();
  if (!r || r.error) { setText(said, (r && r.error) || 'The wake-up could not be sent.'); return; }
  while (Date.now() - from < 180000) {
    const a = await act('it', 'net.awake', { host: w.ip });
    if (!said.isConnected || $('sheet').hidden) return;
    const s = Math.round((Date.now() - from) / 1000);
    if (a && a.ms >= 0) { setText(said, s < 3 ? 'It is awake.' : 'Awake after ' + s + ' seconds.'); setText(sub, ''); return; }
    if (!a || a.error) { setText(said, (a && a.error) || 'It could not be watched.'); return; }
    setText(sub, s + ' seconds so far. A PC usually takes 20 to 90.');
    await new Promise((done) => setTimeout(done, 3000));
  }
  setText(said, 'No answer after three minutes.');
  setText(sub, 'Wake on LAN may be off in its Windows network settings or its BIOS, or it ignores ping.');
}
function itWakePop() {
  const pop = popup('Wake a device'), list = h('div.itResults');
  pop.body.append(list);
  const draw = (devices) => list.replaceChildren(...(devices.length ? devices.map((w) => {
    const wake = h('button.itTab', { onclick: () => { if (wake.dataset.sure) { pop.close(); itWake(w); } else { wake.dataset.sure = '1'; setText(wake, 'Tap again'); } } }, 'Wake');
    return h('div.itWakeRow', null, h('div.itRow', null, h('div', null, h('b', null, w.name), h('span.sub', null, w.ip))), wake,
      h('button.itTab', { onclick: async () => { if (await act('it', 'net.wakeForget', { host: w.ip })) draw(devices.filter((x) => x !== w)); } }, 'Forget'));
  }) : [h('span.sub', null, 'None saved yet. Tap Find devices while it is on, then "Save to wake" beside it.')]));
  draw(itWakes());
}

function itMonSheet(key) {
  const m = (itData().monitors || {})[key];
  if (!m) return;
  return openSheet(m.name, async () => {
    const now = (itData().monitors || {})[key] || m, host = itHostOf(now), wake = itWakes().find((w) => w.ip === host || w.name === host), good = now.history.filter((v) => v >= 0);
    return [
      { heading: now.state === 'down' ? 'Down' : now.state === 'warn' ? 'Look at this' : now.state === 'up' ? 'Up' : 'Checking', note: now.since ? 'for ' + itSince(now.since) : '' },
      { title: now.detail, sub: IT_KINDS[now.kind] + ' · ' + now.target + (itDated(now) ? ' · looked up once a day' : ' · every ' + (now.every < 120 ? now.every + ' s' : Math.round(now.every / 60) + ' min')), icon: now.state === 'down' || itDated(now) && now.state === 'warn' ? 'warning' : 'check', stay: true },
      good.length ? { title: 'Last ' + now.history.length + ' checks: ' + (now.history.length - good.length) + ' failed', sub: 'Average ' + Math.round(good.reduce((a, b) => a + b, 0) / good.length) + ' ms, slowest ' + Math.max(...good) + ' ms', icon: 'gauge', stay: true } : null,
      now.uptime ? { title: 'Answered ' + (now.uptime.day === null ? 'no checks today' : now.uptime.day + '% in ' + (now.uptime.hours >= 23 ? 'the last day' : 'the last ' + now.uptime.hours + ' h')) + ', ' + now.uptime.month + '% in ' + (now.uptime.days > 1 ? now.uptime.days + ' days' : 'one day'),
        sub: now.uptime.monthChecks.toLocaleString() + ' checks, counted only while the app was running', icon: 'gauge', stay: true } : null,
      itDated(now) ? null : { title: 'What is wrong here?', sub: 'Name, ping, port and this PC\'s own internet, in one tap', icon: 'find', tap: () => itDiagnose(key) },
      wake && now.state !== 'up' ? { title: 'Wake it up', sub: 'Asks it to switch on, then waits for its answer', icon: 'power', confirm: true, stay: false, tap: () => itWake(wake) } : null,
      !wake && !itDated(now) && now.state === 'up' && itOwnNetwork(host) ? { title: 'Save it, to wake it later', sub: 'Keeps its network address on this PC, so it can be switched on from here', icon: 'power', tap: () => itWakeSave(host, now.name) } : null,
      { title: 'Check now', sub: 'Without waiting for the next turn', icon: 'restart', stay: true, tap: () => itCheckNow(key) },
      now.kind === 'http' ? { title: 'Open in the browser', sub: 'On your PC', icon: 'open', tap: () => act('it', 'openMonitor', { key }) } : null,
      itDated(now) ? null : { title: 'How to fix it', sub: 'Quick checks and commands', icon: 'gauge', tap: () => itGuidePop(IT_GUIDE_FOR[now.kind]) },
      itDated(now) ? null : { title: 'Troubleshoot this host', sub: 'Trace, ports, certificate and more', icon: 'globe', tap: () => itToolsPop(now.target.replace(/:\d+$/, '')) },
      ...(now.quiet ? [] : itPauseRows(key, now.paused, now.state === 'down')),
      ...(now.rows || []).map((r) => ({ title: r.name, sub: r.value, icon: r.level === 'warn' || r.level === 'bad' ? 'warning' : 'check', stay: true }))
    ].filter(Boolean);
  });
}

const IT_MONITOR_HELP = 'What to watch, one per line: "Router, ping 192.168.1.1", "tcp server:3389", "https://example.com keyword=Welcome", "dns example.com MX", "tls example.com", "domain example.com" (when it runs out), "support windows-server 2016" (when its updates stop), "snmp 192.168.1.2" (add profile=name or oid=1.3.6...). Add every=30s or every=5m before any keyword.';

TYPES.itmon = {
  fields: [['label', 'Title', 'text'], ['monitors', IT_MONITOR_HELP, 'textarea'], ['quiet', 'No pop-ups from this tile\'s monitors', 'check'],
    ['certs', 'Also pop up when a certificate, domain or support date (tls, domain, support) has under 14 days left, and again at 3 days', 'check']],
  share: ['quiet', 'certs'],
  // SNMP sign-ins are kept by the companion, encrypted, not in the layout.
  form(t, body) { itSnmpForm(body); },
  compact: { label: 'Monitors', icon: 'gauge', when: (s) => s.w <= 3 && s.h <= 2, summary: (d, t) => itWait(d, 'monitorTiles', t) || itMonSummary(itMonList(d, t)) || 'No monitors yet' },
  build(t, node, spot) {
    const summary = h('span.sub'), body = h('div.itBody.itMons');
    node.classList.add('itTile');
    node.classList.toggle('narrow', spot.w < 6);
    const again = spot.h > 2 ? press('restart', 'Check all of them now', () => { act('it', 'check', { tile: t.id }); toast('Checking them all now.'); }) : null;
    if (again) again.classList.add('itAgain');
    node.append(itHead('gauge', t.label || 'Monitors', summary, again), body);
    return (d) => {
      const list = itMonList(d, t), problems = (itData(d).problems || {})[t.id] || [];
      if (again) again.hidden = !list.length;
      setText(summary, itMonSummary(list));
      // Down ones first, then the ones to look at, otherwise the order they were written in.
      const rank = (m) => (m.state === 'down' ? 0 : m.state === 'warn' ? 1 : 2), why = itWait(d, 'monitorTiles', t);
      const sorted = [...list].sort((a, b) => rank(a) - rank(b));
      itDraw(body, [sorted, problems, why], () => [
        ...sorted.map((m) => h('button.itMon', { 'data-level': itPaused(m.paused) ? 'paused' : m.state, onclick: () => itMonSheet(m.key) }, itDot(itPaused(m.paused) ? 'wait' : m.state),
          h('div.itName', null, h('b', null, m.name), h('span.sub', null, [itPaused(m.paused), m.detail].filter(Boolean).join(' · '))), spot.w >= 8 && itUptime(m) ? h('span.sub.itUp', null, itUptime(m)) : null, itSpark(m.history), h('span.itMs', null, m.ms >= 0 ? m.ms + ' ms' : itDated(m) ? '' : '-'))),
        ...problems.map((p) => h('span.sub.itNote', null, p)),
        list.length || problems.length ? null : why ? itWaitBox(why, d) : itEmpty('No monitors yet', 'Add hosts and sites in this tile\'s settings.')
      ]);
    };
  }
};

// Pop-ups for a monitor going down or coming back, a pinned service having trouble or recovering, and new exploited
// vulnerabilities. Your own monitors sound by default (Alert pulse down, All clear back up: SOUND_DEFAULTS); services
// and threats are silent unless a sound is chosen for them under Sounds.
SOUND_KINDS.push(['monitors', 'Monitors down and back up'], ['status', 'Service incidents and recoveries'], ['threats', 'New exploited and high-score vulnerabilities']);
const IT_ALERTS = { monitor: 'monitors', status: 'status', threat: 'threats' };
let itSeen = null;
const itAlerts = [];

// "When this happens, do that" (happens.js): a monitor or a service changing for the worse or the better. One whose
// pop-ups are paused is being worked on, so it sets nothing off.
const itNames = (map) => () => Object.values(itData()[map] || {}).map((x) => [x.name, x.name]);
watchFor({ group: 'IT', needs: ['it'],
  events: { 'monitor:down': { label: 'A monitor goes down', pick: itNames('monitors') }, 'monitor:up': { label: 'A monitor comes back', pick: itNames('monitors') },
    'service:trouble': { label: 'A service has trouble', pick: itNames('status') }, 'service:ok': { label: 'A service is running again', pick: itNames('status') } },
  check(d, say, memo) {
    const it = d.it;
    if (!it || it.error) return;
    const look = (key, bad, known, paused, name, down, up) => {
      if (!known) return;
      if (memo[key] !== undefined && memo[key] !== bad && !paused) say(bad ? down : up, name);
      memo[key] = bad;
    };
    for (const [k, m] of Object.entries(it.monitors || {})) if (!itDated(m)) look('m' + k, m.state === 'down', m.state !== 'wait', itPaused(m.paused), m.name, 'monitor:down', 'monitor:up');
    for (const [k, s] of Object.entries(it.status || {})) look('s' + k, s.level === 'major' || s.level === 'minor', s.level !== 'wait' && s.level !== 'unknown', itPaused((it.paused || {})[k]), s.name, 'service:trouble', 'service:ok');
  } });

function itAlertTap(e) {
  if (e.kind === 'monitor') return itMonSheet(e.key);
  if (e.kind === 'status') { const s = (itData().status || {})[e.key]; return s && itStatusSheet(s); }
  if (e.items.length === 1) return itThreatSheet(e.items[0]);
  return openSheet(e.word === 'NEW CVE' ? 'New high-score CVEs' : 'New exploited vulnerabilities', async () => e.items.map((x) => ({ title: x.title, sub: x.id + (x.score ? ' · ' + x.score.toFixed(1) : '') + ' · ' + x.sub, icon: 'warning', tap: () => itOpen(x.link) })));
}

function itNextAlert() {
  if (document.querySelector('.itAlert')) return;
  const e = itAlerts.shift();
  if (!e) return;
  if (alertMuted('it')) return itNextAlert(); // muted from a pop-up's Mute
  const box = h('div.spAlert.small.noSwipe.itAlert', { style: { '--team': e.kind === 'threat' ? '#f5a524' : e.bad ? '#e5484d' : '#30a46c' } });
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => { box.remove(); itNextAlert(); }, 350); };
  box.append(h('button.saCard', { onclick: () => { close(); itAlertTap(e); } }, h('span.saFx', null, e.kind === 'threat' ? '🛡️' : e.bad ? '⚠️' : '✅'),
    h('div.saText', null, h('b.saWord', null, e.word), h('span.saLine', null, e.line), h('span.sub', null, e.sub))));
  alertControls(box, close, 'it');
  $('stage').append(box);
  // Monitors and services each have a down and an up sound (SOUND_PARTS); threats have one
  alertSound(IT_ALERTS[e.kind], (e.kind === 'threat' ? '' : e.bad ? 'down:' : 'up:') + e.key + ':' + e.seq);
  alertLater(box, close, e.bad ? 9000 : 5000);
}

/* ---------- Threat feeds ---------- */

const itThreats = (d, t) => (itData(d).threats || {})[t.id] || {};
const itFeeds = (t) => IT_FEEDS.filter(([id]) => !t.sources || !t.sources.length || t.sources.includes(id));
const itPicked = {}; // tile id -> the feed showing

const itChance = (x) => (typeof x.chance !== 'number' ? '' : x.chance < 1 ? 'under 1%' : Math.round(x.chance) + '%');
const itHandled = (t, x) => !!(t && x.id && (t.handled || []).includes(x.id));

function itThreatSheet(x, t, after) {
  return openSheet(x.id || 'Advisory', async () => [
    { title: x.title, sub: [x.score ? 'CVSS ' + x.score.toFixed(1) : '', x.exploited ? 'exploited (listed by CISA)' : '', x.sub, x.date].filter(Boolean).join(' · '), icon: 'warning', stay: true },
    itChance(x) ? { title: itChance(x) + ' chance of attacks using it in the next 30 days', sub: 'EPSS score from FIRST', icon: 'gauge', stay: true } : null,
    { title: 'Read it in full', sub: 'In the browser on your PC', icon: 'open', tap: () => itOpen(x.link) },
    t && x.id ? { title: itHandled(t, x) ? 'Not handled after all' : 'Mark as handled', sub: 'Dims it on this tile. Nothing is sent anywhere', icon: itHandled(t, x) ? 'undo' : 'check', tap: () => {
      const rest = (t.handled || []).filter((id) => id !== x.id);
      const next = itHandled(t, x) ? rest : [...rest, x.id].slice(-300);
      if (next.length) t.handled = next; else delete t.handled;
      save();
      if (after) after();
    } } : null
  ].filter(Boolean));
}

// "December: 2 Microsoft flaws already being used", until they are all handled or the next Patch Tuesday.
const itPatchLine = (p, t) => {
  if (!p) return '';
  const left = p.items.filter((x) => !itHandled(t, x)).length, month = new Date(p.day).toLocaleDateString([], { month: 'long', timeZone: 'UTC' });
  if (!p.items.length) return Date.now() - p.day < 7 * 86400000 ? month + ': no Microsoft flaws known to be in use' : '';
  return left ? month + ': ' + left + ' Microsoft flaw' + (left > 1 ? 's' : '') + ' already being used' : '';
};
const itPatchSheet = (t, after) => openSheet('Patch Tuesday', async () => {
  const p = itThreats(S.data, t).patch || { items: [] };
  return [{ heading: 'Already being used', note: 'From Microsoft\'s update guide' }, ...p.items.slice().sort((a, b) => itHandled(t, a) - itHandled(t, b)).map((x) => ({ title: x.title,
    sub: [itHandled(t, x) ? 'Handled' : '', x.id, x.score ? 'CVSS ' + x.score.toFixed(1) : '', x.exploited ? 'also on CISA\'s list' : '', x.sub].filter(Boolean).join(' · '), icon: itHandled(t, x) ? 'check' : 'warning', tap: () => itThreatSheet(x, t, after) }))];
});

function itThreatRows(feed, data, t, after) {
  const row = (x) => h('button.itRow' + (itHandled(t, x) ? '.itDone' : ''), { onclick: () => itThreatSheet(x, t, after) },
    h('div', null, h('b', null, x.title), h('span.sub', null, [itHandled(t, x) ? 'Handled' : '', x.id, itChance(x) && (feed !== 'kev' || x.chance >= 1) && itChance(x) + ' chance of attack', x.sub].filter(Boolean).join(' · '))),
    h('span.itDate', null, x.exploited && feed === 'high' ? h('i.itNew.itKev', null, 'Exploited') : x.fresh && feed !== 'high' ? h('i.itNew', null, 'New') : null, x.date),
    x.score ? h('i.itScore' + (x.score >= 9 ? '.crit' : ''), null, x.score.toFixed(1)) : null);
  if (feed === 'radar') {
    if (!data.radar && data.connected) return [itEmpty('Waiting for Cloudflare', 'The first answer is on its way.')];
    if (!data.radar) { const e = itEmpty('Not connected', 'A free Cloudflare token shows attack and outage trends here.'); if (typeof connSetupButton === 'function') e.append(connSetupButton('radar', 'Set up Cloudflare Radar')); return [e]; }
    const line = (x) => h('button.itRow', { onclick: () => itOpen(x.link) }, h('div', null, h('b', null, x.title), h('span.sub', null, x.sub)));
    return [...data.radar.attacks.map(line), ...data.radar.outages.map(line), data.radar.outages.length ? null : h('span.sub.itNote', null, 'No internet outages in the last week.')];
  }
  if (feed === 'nvd' && !data.keywords) return [itEmpty('No keywords', 'Add product names to search for in this tile\'s settings.')];
  const list = data[feed], least = (data.minScore || 8.5).toFixed(1);
  const rows = !list ? [itEmpty('Loading', feed === 'high' ? 'Reading the last week of CVEs from NVD. The first time takes about a minute.' : 'Asking for the latest entries...')]
    : list.length ? list.map(row) : [itEmpty('Nothing found', feed === 'kev' ? 'No entry matches your vendors.' : feed === 'high' ? 'No CVE scored ' + least + ' or more in the last week.' : 'No entries in the last 90 days.')];
  if (feed === 'high' && list && list.length) rows.unshift(h('span.sub.itNote', null, data.highCount + ' scored ' + least + '+ this week' + (data.highExploited ? ' · ' + data.highExploited + ' exploited' : '') + ' · checked every 2 h'));
  // SonicWall's map page is only linked, never framed: it is heavy to draw and its terms do not allow showing it elsewhere.
  if (feed === 'sonicwall') rows.unshift(h('button.pill.quiet.itMap', { onclick: () => itOpen(IT_THREAT_MAP) }, 'SonicWall threat map'));
  return rows;
}

TYPES.itthreats = {
  share: ['sources', 'alerts', 'patch'],
  fields: [['label', 'Title', 'text'], ['sources', 'Feeds', 'checks', () => IT_FEEDS],
    ['vendors', 'CISA: only these vendors or products (e.g. Microsoft, Fortinet, Cisco). Empty for all', 'text'],
    ['keywords', 'CVE search: product keywords, comma separated (up to 6)', 'text'],
    ['alerts', 'Pop-up when CISA adds an exploited vulnerability', 'select', () => [['', 'Only for the vendors above'], ['on', 'Always'], ['off', 'Never']]],
    ['minScore', 'High scores: lowest CVSS score to pull', 'select', () => [['', '8.5'], ['7', '7.0'], ['8', '8.0'], ['9', '9.0'], ['9.5', '9.5']]],
    ['highAlerts', 'High scores: pop up', 'select', () => [['', 'When one becomes exploited'], ['new', 'Also for new ones (grouped, about 150 a day at 8.5)'], ['off', 'Never']]],
    ['patch', 'Patch Tuesday: a line with Microsoft\'s flaws that are already being used', 'check']],
  // The Radar token is kept by the companion, encrypted, not in the layout.
  form(t, body) {
    if (!itFeeds(t).some(([id]) => id === 'radar')) return;
    const box = h('input', { type: 'password', autocomplete: 'off', placeholder: itData().radarConnected ? 'Token saved. Paste a new one to replace it' : 'Cloudflare API token with Radar read access' });
    const save = async (value) => { if (await act('it', 'radarToken', { token: value }) !== undefined) { box.value = ''; toast(value ? 'Token saved.' : 'Token removed.'); } };
    body.append(h('label.field.wide', null, h('span', null, 'Cloudflare Radar (free token: dash.cloudflare.com, My Profile, API Tokens, Create token, then the Read Cloudflare Radar data template)'), box,
      h('div.chips', null, h('button', { onclick: (e) => { e.preventDefault(); if (box.value.trim()) save(box.value.trim()); } }, 'Save token'),
        h('button', { onclick: (e) => { e.preventDefault(); save(''); } }, 'Remove'))));
  },
  compact: { label: 'Threat feeds', icon: 'warning', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const x = itThreats(d, t), n = (x.kev || []).filter((e) => e.fresh && !itHandled(t, e)).length; return n ? n + ' new exploited' : x.highCount ? x.highCount + ' high-score CVEs' : itWait(d, 'threats', t) || 'Tap to open'; } },
  build(t, node, spot) {
    const feeds = itFeeds(t), body = h('div.itBody.itFeed'), problem = h('span.sub.itNote');
    let feed = itPicked[t.id] && feeds.some(([id]) => id === itPicked[t.id]) ? itPicked[t.id] : (feeds[0] || [])[0];
    const tabs = h('div.itTabs.noSwipe', null, feeds.map(([id, name]) => h('button.itTab' + (id === feed ? '.on' : ''), { onclick: (e) => {
      feed = itPicked[t.id] = id;
      tabs.querySelectorAll('.itTab').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
      body.scrollTop = 0;
      draw(S.data);
      itFitTabs(tabs);
    } }, name)));
    node.classList.add('itTile');
    const patch = t.patch && spot.h > 2 ? h('button.itPatch', { hidden: true, onclick: () => itPatchSheet(t, () => draw(S.data)) }) : null;
    node.append(itHead('warning', t.label || 'Threat feeds'), ...(patch ? [patch] : []), tabs, body, problem);
    itFitTabs(tabs);
    const draw = (d) => {
      const data = { ...itThreats(d, t), connected: !!itData(d).radarConnected };
      setText(problem, (data.problems || []).join(' · '));
      if (patch) { const say = itPatchLine(data.patch, t); patch.hidden = !say; setText(patch, say); }
      const err = itData(d).error;
      itDraw(body, [feed, data[feed], data.keywords, data.connected, t.handled, err], () => err ? [itWaitBox('Could not be read', d)] : itThreatRows(feed, data, t, () => draw(S.data)));
    };
    return draw;
  }
};

/* ---------- Threat metrics ---------- */

// SonicWall Capture Labs' monthly figures, fetched by the companion and drawn here. Nothing moves until tapped.
const IT_REGIONS = [['ww', 'Worldwide'], ['nam', 'N. America'], ['eur', 'Europe'], ['apj', 'Asia-Pacific']];
const IT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const itView = {}; // tile id -> { region, kind }

// Rough continent outlines as longitude,latitude pairs: enough to place a dot, without a map library.
const IT_LAND = [
  '-168,66 -156,71 -128,70 -95,72 -80,73 -62,60 -55,52 -65,45 -70,42 -76,35 -81,31 -80,25 -84,30 -90,29 -97,26 -97,20 -87,21 -83,15 -83,9 -78,9 -80,8 -86,11 -95,16 -105,20 -110,24 -117,33 -124,40 -124,48 -135,58 -150,61 -165,55 -158,58 -166,60',
  '-78,9 -72,12 -60,10 -50,2 -35,-6 -39,-13 -41,-22 -48,-28 -58,-35 -62,-39 -65,-45 -69,-52 -74,-52 -73,-40 -71,-30 -70,-18 -76,-14 -81,-5 -79,2',
  '-55,60 -43,60 -20,70 -20,80 -35,83 -62,82 -73,78 -55,72',
  '-9,37 -9,43 -1,44 -2,48 -5,48 2,51 8,54 8,57 11,56 13,55 19,54 24,57 30,60 22,60 18,63 24,66 21,65 17,62 18,59 13,56 11,59 5,59 5,62 14,68 27,71 41,67 44,68 68,69 73,73 100,77 112,74 140,73 160,70 180,69 180,65 170,60 162,58 156,51 156,60 142,59 135,55 141,52 140,48 133,43 129,35 126,35 125,39 118,39 122,37 119,32 122,30 120,27 114,22 108,21 106,18 109,13 105,9 100,13 99,9 104,1 100,4 98,10 98,16 94,17 90,22 86,20 80,15 80,10 77,8 73,17 70,22 66,25 57,25 51,30 48,30 51,24 56,26 59,22 52,17 43,13 39,21 34,28 36,36 27,37 27,41 41,41 40,47 32,46 28,44 29,41 23,40 22,37 20,40 13,46 16,41 18,40 16,38 10,44 4,43 0,39 -2,37',
  '-6,36 10,37 11,33 20,31 32,31 35,28 43,12 51,12 40,-3 40,-15 35,-24 28,-33 18,-34 12,-18 14,-10 9,-1 9,4 -8,4 -17,12 -17,21 -10,30',
  '113,-22 122,-17 130,-12 137,-12 136,-16 141,-12 146,-19 153,-27 150,-37 140,-38 131,-32 115,-34',
  '-6,50 1,51 -2,56 -5,58 -6,56 -3,53', '-10,52 -6,52 -6,55 -10,54', '-24,64 -14,64 -15,66 -23,66',
  '44,-25 50,-15 49,-12 44,-17', '130,31 136,34 141,35 142,40 145,44 141,45 140,40 136,37', '166,-46 174,-41 178,-38 173,-35 175,-40',
  '95,5 106,-6 104,-6 95,3', '109,1 115,7 119,5 116,-4 110,-3', '131,-1 141,-2 150,-10 141,-9 134,-4', '105,-6 114,-8 106,-7', '120,18 122,18 126,7 122,7'
];
const IT_PLACES = { 'United States': [-98, 39], Canada: [-105, 56], Mexico: [-102, 23], 'Puerto Rico': [-66, 18], Bahamas: [-77, 25], Belize: [-89, 17], 'El Salvador': [-89, 14], Jamaica: [-77, 18],
  Brazil: [-52, -10], Argentina: [-64, -34], Colombia: [-73, 4], Ecuador: [-78, -1], Paraguay: [-58, -23], Peru: [-75, -10], Chile: [-71, -30], 'United Kingdom': [-2, 54], Ireland: [-8, 53], France: [2, 46],
  Germany: [10, 51], Netherlands: [5, 52], Belgium: [4, 51], Switzerland: [8, 47], Austria: [14, 47], Italy: [12, 43], Spain: [-4, 40], Portugal: [-8, 39], Norway: [9, 61], Sweden: [15, 62], Finland: [26, 63],
  Denmark: [10, 56], Poland: [19, 52], Czechia: [15, 50], Hungary: [19, 47], Romania: [25, 46], Ukraine: [32, 49], Russia: [90, 60], 'Türkiye': [35, 39], Israel: [35, 31], Jordan: [36, 31],
  'Saudi Arabia': [45, 24], 'United Arab Emirates': [54, 24], Iran: [53, 32], Egypt: [30, 27], Nigeria: [8, 9], 'South Africa': [25, -29], Seychelles: [55, -5], India: [79, 22], Bangladesh: [90, 24],
  China: [104, 35], 'Hong Kong': [114, 22], Taiwan: [121, 24], 'South Korea': [128, 36], Japan: [138, 36], Vietnam: [108, 15], Philippines: [122, 13], Singapore: [104, 1], Malaysia: [102, 4],
  Indonesia: [115, -2], Thailand: [101, 15], Australia: [134, -25], 'New Zealand': [172, -42] };
const IT_VIEWS = { ww: '0 4 360 140', nam: '10 8 120 80', eur: '160 16 72 48', apj: '226 28 130 104' };

function itMap(region, origins) {
  const point = ([lon, lat]) => (lon + 180) + ',' + (90 - lat);
  const unit = Number(IT_VIEWS[region].split(' ')[2]) / 360; // dots stay the same size however far the view is zoomed
  const land = IT_LAND.map((ring) => '<polygon points="' + ring.split(' ').map((p) => point(p.split(',').map(Number))).join(' ') + '"/>').join('');
  const dots = origins.filter(([name]) => IT_PLACES[name]).map(([name, share]) => {
    const [x, y] = point(IT_PLACES[name]).split(',');
    return '<circle cx="' + x + '" cy="' + y + '" r="' + ((2.6 + Math.sqrt(Number(share) || 0) * 0.8) * unit).toFixed(2) + '"/>';
  }).join('');
  return h('div.itmMap', { innerHTML: '<svg viewBox="' + IT_VIEWS[region] + '" aria-hidden="true"><g class="itmLand">' + land + '</g><g class="itmDots">' + dots + '</g></svg>' });
}

const itFigure = (n) => {
  for (const [size, word] of [[1e12, ' trillion'], [1e9, ' billion'], [1e6, ' million'], [1e3, 'k']]) if (n >= size) return (n / size).toFixed(n / size >= 100 ? 0 : 1) + word;
  return String(Math.round(n));
};
const itWhen = (month) => (IT_MONTHS[Number(month.slice(2)) - 1] || '?') + " '" + month.slice(0, 2);

// The latest month against the same month a year before, which is how SonicWall's page compares them.
function itChange(kind, region) {
  const v = (kind.series || {})[region] || [], now = v[v.length - 1], then = v[v.length - 13];
  return now >= 0 && then > 0 ? (now - then) / then * 100 : null;
}

// Threats going up is the bad direction. The arrow and sign say it without the colour.
function itTrend(change) {
  if (change === null) return h('span.itmTrend', null, '–');
  const up = change >= 0.5, down = change <= -0.5;
  return h('span.itmTrend' + (up ? '.up' : down ? '.down' : ''), null, (up ? '▲ +' : down ? '▼ ' : '') + Math.round(change) + '%');
}

// This year against last, January to December, on one scale.
function itChart(kind, region) {
  const values = kind.series[region] || [], last = kind.months[kind.months.length - 1], year = last.slice(0, 2), before = String(Number(year) - 1).padStart(2, '0');
  const line = (y) => IT_MONTHS.map((_, i) => { const at = kind.months.indexOf(y + String(i + 1).padStart(2, '0')); return at >= 0 && values[at] >= 0 ? values[at] : null; });
  const now = line(year), then = line(before), top = Math.max(1, ...now.concat(then).filter((v) => v !== null)) * 1.08;
  const x = (i) => (i + 0.5) / 12 * 100, y = (v) => 100 - v / top * 100;
  const path = (list, cls) => {
    let d = '', pen = 'M';
    list.forEach((v, i) => { if (v === null) { pen = 'M'; return; } d += pen + x(i).toFixed(2) + ' ' + y(v).toFixed(2); pen = 'L'; });
    return '<path class="' + cls + '" d="' + d + '"/>';
  };
  const key = () => [h('span.itmKey.now', null, h('i'), '20' + year), h('span.itmKey', null, h('i'), '20' + before)];
  const readout = h('div.itmLegend', null, key());
  const newest = now.reduce((found, v, i) => v === null ? found : i, -1);
  const cross = h('i.itmCross', { hidden: true });
  const plot = h('div.itmPlot.noSwipe', { role: 'img' }, h('div', { innerHTML: '<svg viewBox="0 0 100 100" preserveAspectRatio="none"><path class="itmGrid" d="M0 1H100M0 50H100M0 99.5H100"/>' + path(then, 'itmThen') + path(now, 'itmNow') + '</svg>' }),
    newest >= 0 ? h('i.itmEnd', { style: { left: x(newest) + '%', top: y(now[newest]) + '%' } }) : null,
    h('span.itmScale', null, itFigure(top)), h('span.itmScale.mid', null, itFigure(top / 2)), cross);
  plot.setAttribute('aria-label', kind.name + ', 20' + year + ' against 20' + before);
  const show = (e) => {
    const box = plot.getBoundingClientRect(), i = Math.max(0, Math.min(11, Math.floor((e.clientX - box.left) / box.width * 12)));
    cross.hidden = false;
    cross.style.left = x(i) + '%';
    readout.replaceChildren(h('b', null, IT_MONTHS[i]), ...[[year, now[i], '.now'], [before, then[i], '']].map(([y2, v, cls]) => h('span.itmKey' + cls, null, h('i'), '20' + y2 + ' ' + (v === null ? 'no figure yet' : itFigure(v)))));
  };
  plot.addEventListener('pointerdown', show);
  plot.addEventListener('pointermove', show);
  plot.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'mouse') return; cross.hidden = true; readout.replaceChildren(...key()); });
  return [readout, plot, h('div.itmAxis', null, IT_MONTHS.map((m) => h('span', null, m)))];
}

function itMetricsBody(data, view, pick) {
  const kinds = data.kinds || [];
  if (!kinds.length) return [itEmpty(data.problem || 'Loading', data.problem ? 'Trying again shortly.' : 'Asking SonicWall for the latest figures...')];
  const kind = kinds.find((k) => k.name === view.kind) || kinds[0];
  const region = kind.series[view.region] ? view.region : 'ww';
  const values = kind.series[region] || [], months = kind.months;
  const now = values[values.length - 1], then = values[values.length - 13];
  const origins = (kind.origins || {})[region] || [];
  const unit = kind.name === 'Encrypted traffic' ? ' connections' : '';
  return [
    h('div.itmList.noSwipe', null, kinds.map((k) => h('button.itmKind' + (k === kind ? '.on' : ''), { onclick: () => pick({ kind: k.name }) }, h('span', null, k.name), itTrend(itChange(k, region))))),
    h('div.itmMain', null,
      h('div.itmTotal', null, h('b', null, now >= 0 ? itFigure(now) + unit : 'No figure'), itTrend(itChange(kind, region))),
      h('span.sub', null, itWhen(months[months.length - 1]) + (then >= 0 ? ' · ' + itFigure(then) + ' in ' + itWhen(months[months.length - 13] || months[0]) : '')),
      ...itChart(kind, region)),
    h('div.itmSide', null,
      itMap(region, origins),
      h('b.itmHead', null, 'Top origins'),
      origins.length ? h('div.itmOrigins', null, origins.map(([name, share]) => h('div.itmOrigin', null, h('span', null, name), h('i', null, h('i', { style: { width: Math.max(0, Math.min(100, share)) + '%' } })), h('em', null, Math.round(share) + '%'))))
        : h('span.sub', null, 'SonicWall gives no origins for this one.'))
  ];
}

TYPES.itmetrics = {
  fields: [['label', 'Title', 'text']],
  compact: { label: 'Threat metrics', icon: 'warning', when: (s) => s.h <= 2,
    summary: (d) => { const k = ((itData(d).metrics || {}).kinds || [])[0], c = k ? itChange(k, 'ww') : null; return !k ? (itData(d).error || (itData(d).metrics || {}).problem ? 'Could not be read' : 'Loading...') : c === null ? 'Tap to open' : k.name + ' ' + (c > 0 ? '+' : '') + Math.round(c) + '%'; } },
  build(t, node) {
    const view = itView[t.id] || (itView[t.id] = { region: 'ww', kind: '' });
    const body = h('div.itmBody'), problem = h('span.sub.itNote');
    const pick = (change) => { Object.assign(view, change); draw(S.data); };
    const regions = h('div.itmRegions.noSwipe', null, IT_REGIONS.map(([id, name]) => h('button.itTab', { onclick: () => pick({ region: id }) }, name)));
    node.classList.add('itTile');
    node.append(itHead('warning', t.label || 'Threat metrics', regions), body,
      h('div.itmFoot', null, h('span.sub', null, 'Data: SonicWall Capture Labs'), problem, h('button.pill.quiet.itMap', { onclick: () => itOpen(IT_THREAT_MAP) }, 'SonicWall threat map')));
    const draw = (d) => {
      const data = itData(d).metrics || {};
      regions.querySelectorAll('.itTab').forEach((b, i) => b.classList.toggle('on', IT_REGIONS[i][0] === view.region));
      setText(problem, (data.kinds || []).length && data.problem ? data.problem : '');
      itDraw(body, [view.region, view.kind, data, itData(d).error], () => itData(d).error ? [itWaitBox('Could not be read', d)] : itMetricsBody(data, view, pick));
    };
    return draw;
  }
};

/* ---------- Tools ---------- */

function itCopy(text) {
  const done = () => toast('Copied.');
  const fallback = () => {
    const area = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (ok) done(); else toast('This screen cannot copy.');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
}

function itDnsPop() {
  const pop = popup('DNS lookup');
  const name = h('input.itInput', { type: 'text', placeholder: 'Host name or IP address', autocomplete: 'off', spellcheck: false, onkeydown: (e) => { if (e.key === 'Enter') go(); } });
  const type = h('select.itInput.short', { 'aria-label': 'Record type' }, ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'].map((x) => h('option', { value: x }, x)));
  const out = h('div.itResults');
  const go = async () => {
    if (!name.value.trim()) return;
    out.replaceChildren(h('span.sub', null, 'Asking...'));
    const r = await act('it', 'dns', { name: name.value, type: type.value });
    if (!r) return out.replaceChildren();
    out.replaceChildren(...(r.error ? [h('span.itNote', null, r.error)] : [...r.records.map((x) => h('button.itRow', { onclick: () => itCopy(x) }, h('b', null, x))), h('span.sub', null, r.type + ' answered in ' + r.ms + ' ms. Tap to copy.')]));
  };
  pop.body.append(h('div.itForm', null, name, type, h('button.pill', { onclick: go }, 'Look up'),
    h('button.pill.quiet', { onclick: () => { if (name.value.trim()) itOpen('https://lookup.icann.org/en/lookup?name=' + encodeURIComponent(name.value.trim())); } }, 'Whois')), out);
  setTimeout(() => name.focus(), 50);
}

// IPv4 only. Takes "192.168.1.10/24", "192.168.1.10 255.255.255.0" or an address alone (/24).
function itSubnet(text) {
  const parse = (s) => { const p = s.split('.'); return p.length === 4 && p.every((x) => /^\d{1,3}$/.test(x) && +x < 256) ? p.reduce((a, x) => a * 256 + +x, 0) : null; };
  const m = text.trim().match(/^([\d.]+)\s*(?:\/\s*(\d{1,2})|[\s/]+([\d.]+))?$/);
  if (!m) return null;
  const ip = parse(m[1]);
  let bits = m[2] !== undefined ? +m[2] : 24;
  if (m[3]) {
    const mask = parse(m[3]);
    if (mask === null) return null;
    const binary = mask.toString(2).padStart(32, '0');
    if (!/^1*0*$/.test(binary)) return null;
    bits = binary.replace(/0/g, '').length;
  }
  if (ip === null || bits > 32) return null;
  const size = Math.pow(2, 32 - bits), network = Math.floor(ip / size) * size, broadcast = network + size - 1;
  const show = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / Math.pow(2, s)) % 256).join('.');
  const a = Math.floor(ip / 16777216), b = Math.floor(ip / 65536) % 256;
  const kind = a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) ? 'Private' : a === 127 ? 'Loopback' : a === 169 && b === 254 ? 'Link-local' : a === 100 && b >= 64 && b < 128 ? 'Carrier NAT' : a >= 224 ? 'Multicast or reserved' : 'Public';
  return [
    ['Network', show(network) + '/' + bits], ['Netmask', show(4294967296 - size)], ['Wildcard', show(size - 1)],
    ['First host', show(bits >= 31 ? network : network + 1)], ['Last host', show(bits >= 31 ? broadcast : broadcast - 1)],
    ['Broadcast', bits >= 31 ? 'None' : show(broadcast)], ['Usable hosts', (bits >= 31 ? size : size - 2).toLocaleString()], ['Type', kind]
  ];
}

function itSubnetPop(start) {
  const pop = popup('Subnet calculator');
  const box = h('input.itInput', { type: 'text', value: start || '192.168.1.10/24', autocomplete: 'off', spellcheck: false, oninput: () => draw() });
  const out = h('div.itGrid');
  const draw = () => {
    const rows = itSubnet(box.value);
    out.replaceChildren(...(rows ? rows.map(([k, v]) => h('button.itFact', { onclick: () => itCopy(v) }, h('span.sub', null, k), h('b', null, v))) : [h('span.itNote', null, 'Type an IPv4 address, like 10.0.0.5/22')]));
  };
  const bits = (change) => {
    const rows = itSubnet(box.value); // the prefix as understood, however the mask was typed
    if (!rows) return;
    box.value = box.value.trim().match(/^[\d.]+/)[0] + '/' + clamp(+rows[0][1].split('/')[1] + change, 0, 32);
    draw();
  };
  pop.body.append(h('div.itForm', null, box, h('button.pill.quiet', { onclick: () => bits(-1) }, 'Bigger'), h('button.pill.quiet', { onclick: () => bits(1) }, 'Smaller')), out);
  draw();
}

// Made here with the browser's secure random numbers. Never sent to the companion, saved or logged.
const IT_SETS = [['upper', 'A-Z', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'], ['lower', 'a-z', 'abcdefghijklmnopqrstuvwxyz'], ['digits', '0-9', '0123456789'], ['symbols', '!@#', '!@#$%^&*()-_=+[]{};:,.?']];
const itPassOptions = { length: 20, upper: true, lower: true, digits: true, symbols: true, plain: true };
let itPassShown = null;

function itRandom(below) {
  const n = new Uint32Array(1), limit = 4294967296 - (4294967296 % below);
  do { crypto.getRandomValues(n); } while (n[0] >= limit); // no number more likely than another
  return n[0] % below;
}

function itPassword(o) {
  const sets = IT_SETS.filter(([id]) => o[id]).map(([, , chars]) => (o.plain ? chars.replace(/[Il1O0]/g, '') : chars));
  if (!sets.length) return '';
  const all = sets.join('');
  for (;;) {
    let out = '';
    for (let i = 0; i < o.length; i++) out += all[itRandom(all.length)];
    // At least one of each kind chosen.
    if (sets.every((s) => [...out].some((c) => s.includes(c)))) return out;
  }
}

function itPasswordPop() {
  const pop = popup('Password generator');
  const out = h('output.itPass'), size = h('b');
  const make = () => { out.textContent = itPassword(itPassOptions) || 'Choose at least one kind'; size.textContent = itPassOptions.length + ' characters'; };
  // Switches: a tick and the accent when on, an outline when off (pass-c.css), so the two states differ in any theme.
  const toggle = (id, label) => h('button.itTab.itSwitch' + (itPassOptions[id] ? '.on' : ''), { 'aria-pressed': String(!!itPassOptions[id]), onclick: (e) => {
    itPassOptions[id] = !itPassOptions[id];
    e.currentTarget.classList.toggle('on', itPassOptions[id]);
    e.currentTarget.setAttribute('aria-pressed', String(itPassOptions[id]));
    make();
  } }, label);
  const step = (by) => { itPassOptions.length = clamp(itPassOptions.length + by, 8, 64); make(); };
  pop.body.append(out,
    h('div.itForm', null, h('button.pill.quiet', { onclick: () => step(-4) }, 'Shorter'), size, h('button.pill.quiet', { onclick: () => step(4) }, 'Longer')),
    h('div.itForm', null, IT_SETS.map(([id, label]) => toggle(id, label)), toggle('plain', 'No look-alikes')),
    h('div.itForm', null, h('button.pill', { onclick: make }, 'New one'), h('button.pill.quiet', { onclick: () => itCopy(out.textContent) }, 'Copy')));
  itPassShown = out;
  make();
}

// The checks that need nothing typed, run by one tap on the tile, with their answer in place of the addresses.
const IT_RUNS = [['net.connect', 'Connection'], ['net.pc', 'PC health'], ['net.wifi', 'Wi-Fi']];
const itRan = {}; // tile id -> { name, busy, at, rows, note, error }

TYPES.ittools = {
  fields: [['label', 'Title', 'text']],
  compact: { label: 'IT tools', icon: 'globe', when: (s) => s.w <= 3 && s.h <= 2, summary: (d) => { const p = (itData(d).tools || {}).public; return (p && p.ip) || 'Tap to open'; } },
  build(t, node, spot) {
    const body = h('div.itBody.itGrid');
    const run = async (action, name) => {
      if (itRan[t.id] && itRan[t.id].busy) return;
      const mine = itRan[t.id] = { name, busy: true };
      draw(S.data);
      const r = await act('it', action, { host: '' });
      if (itRan[t.id] !== mine) return; // closed meanwhile
      itRan[t.id] = { name, at: Date.now(), rows: (r && r.rows) || [], note: (r && r.note) || '', error: !r ? 'It did not work.' : r.error || '' };
      if (node.isConnected) draw(S.data);
    };
    const back = () => { delete itRan[t.id]; draw(S.data); };
    const runs = spot.h < 3 ? [] : IT_RUNS.slice(0, spot.w >= 7 ? 3 : spot.w >= 5 ? 2 : 1).map(([action, name]) => h('button.itTab.itRun', { 'aria-label': 'Check: ' + name, onclick: () => run(action, name) }, icon('play'), name));
    node.classList.add('itTile');
    node.append(itHead('globe', t.label || 'IT tools', h('span.itRuns', null, runs)), body,
      h('div.itTabs', null, h('button.itTab.on', { onclick: () => itToolsPop() }, 'Troubleshoot'), h('button.itTab', { onclick: () => itSmtpPop() }, 'SMTP test'), h('button.itTab', { onclick: () => itGuidePop() }, 'Quick fixes'), h('button.itTab', { onclick: itDnsPop }, 'DNS and whois'), h('button.itTab', { onclick: () => {
        const nic = ((itData().tools || {}).local || [])[0];
        itSubnetPop(nic && nic.ip ? nic.ip + '/' + nic.prefix : '');
      } }, 'Subnet'), h('button.itTab', { onclick: itPasswordPop }, 'Password')));
    const draw = (d) => {
      const tools = itData(d).tools || {}, p = tools.public, local = tools.local || [], ran = itRan[t.id];
      body.classList.toggle('itRanBody', !!ran);
      node.classList.toggle('itRanTile', !!ran && spot.h <= 5); // the answer gets the room of the buttons below it
      itDraw(body, ran ? [ran] : [p, local, itData(d).error], () => {
        if (!ran && itData(d).error) return [itWaitBox('Could not be read', d)];
        if (ran) return [
          h('div.itRanTop', null, h('b', null, ran.name), h('span.sub', null, ran.busy ? 'Checking...' : ran.error || 'at ' + new Date(ran.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })), h('button.itTab', { onclick: back }, 'Back')),
          ...(ran.rows || []).map((x) => h('button.itRow', { onclick: () => itCopy(x.detail || x.name) }, itDot({ ok: 'ok', warn: 'warn', bad: 'down' }[x.level] || 'wait'), h('div', null, h('b', null, x.name), h('span.sub.itWrap', null, x.detail)))),
          ran.note ? h('span.sub.itNote', null, ran.note) : null];
        const fact = (k, v) => v && h('button.itFact', { onclick: () => itCopy(v) }, h('span.sub', null, k), h('b', null, v));
        return [
          fact('Public IP', p ? p.ip || p.error : 'Checking...'), p && fact('Provider', p.isp && p.isp + (p.asn ? ' (' + p.asn + ')' : '')), p && fact('Near', p.place),
          ...local.flatMap((n) => [fact(n.name, n.ip && n.ip + '/' + n.prefix), fact('Gateway', n.gateway), fact('DNS servers', n.dns)])
        ];
      });
    };
    return draw;
  }
};

setInterval(() => {
  // A generated password is wiped as soon as its pop-up is gone.
  if (itPassShown && (!itPassShown.isConnected || $('sheet').hidden)) { itPassShown.textContent = ''; itPassShown = null; }
  const events = itData().events;
  if (!events) return;
  const newest = events.length ? events[events.length - 1].seq : 0;
  if (itSeen === null) { itSeen = newest; return; }
  const fresh = events.filter((e) => e.seq > itSeen);
  itSeen = Math.max(itSeen, newest);
  if (!fresh.length || (inWidget && !slotIsReal())) return;
  itAlerts.push(...fresh);
  itAlerts.splice(0, itAlerts.length - 5);
  itNextAlert();
}, 1000);

CATALOG_GROUPS.push(['IT and security', 'Status pages, your own monitors, security feeds and network tools: no setup needed']);
CATALOG.push(
  ['IT and security', 'Service status', 'shield', { type: 'itstatus', services: IT_DEFAULT.slice(), w: 8, h: 4 }],
  ['IT and security', 'Monitors', 'gauge', { type: 'itmon', certs: true, w: 8, h: 4 }],
  ['IT and security', 'Threat feeds', 'warning', { type: 'itthreats', w: 8, h: 4 }],
  ['IT and security', 'Threat metrics', 'warning', { type: 'itmetrics', w: 16, h: 8 }],
  ['IT and security', 'IT tools', 'globe', { type: 'ittools', w: 6, h: 4 }]);

/* ---------- Top bar part (bar.js): one dot for every status page you follow ---------- */
barPart('itstatus', { label: 'Service status dot', group: 'IT and security', icon: 'shield', cells: 2,
  render(node) {
    const dot = h('span.bpDot'), text = h('span.bpText');
    node.append(dot, text);
    return (d) => {
      const list = Object.values(itData(d).status || {});
      node.hidden = !list.length;
      const bad = list.some((s) => s.level === 'major'), warn = list.some((s) => s.level === 'minor' || s.level === 'unknown');
      // Green only when every one has answered and runs; grey while asking, and for planned work.
      const say = itStatusSummary(list), fine = say === 'All running';
      dot.className = 'bpDot' + (bad ? ' bad' : warn ? ' warn' : fine ? ' on' : '');
      setText(text, fine ? 'OK' : say);
    };
  } });

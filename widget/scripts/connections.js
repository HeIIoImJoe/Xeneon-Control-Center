// Connections (editor, on the PC and on the Edge): every service the panel signs in to, as a grid of cards (its mark,
// its name, and whether it is live), and a guided page for each. A page reuses the service's own card (lights.js,
// bambu.js, obs.js, hass.js, streams.js, wallpapers.js, clip.js), so its fields, its actions and how its secrets are
// kept stay where they are.

let connShowing = null; // the id of the page showing, or null for the overview

const CONN_LIVE = { kind: 'live', word: 'Connection live' };
const CONN_SETUP = { kind: 'setup', word: 'Set up' };
const connWarn = (word) => ({ kind: 'warn', word });
// A problem's own text, in one short word: red when the person has to act, amber when it may come back by itself.
function connProblem(text) {
  const s = String(text || '');
  if (/did not accept|not accepted|rejected/i.test(s)) return { kind: 'bad', word: 'Key not accepted' };
  if (/expir|revoked|invalid (token|key)|unauthori|\b40[13]\b/i.test(s)) return { kind: 'bad', word: 'Expired' };
  if (/sign in|log in|signed out/i.test(s)) return { kind: 'bad', word: 'Sign in again' };
  if (/took too long|is busy/i.test(s)) return connWarn('Slow to answer');
  return connWarn('Can\'t reach');
}

// A web page the steps point to: on the Edge it opens in the browser on the PC, where the person can sign in.
function connOpenUrl(url) {
  if (inWidget) { act('it', 'open', { url }); toast('Opened in the browser on your PC.'); }
  else window.open(url, '_blank', 'noreferrer');
}

const connRedraw = (ms) => setTimeout(() => { if (drawer) drawer(); }, ms || 800);

/* ---------- Cards that lived in editor.js (unchanged, apart from their titles moving to the page) ---------- */

function connDiscordCard() {
  const d = S.data.discord || {};
  const id = h('input', { type: 'text', placeholder: 'Application ID', 'aria-label': 'Discord application ID', autocomplete: 'off' });
  const secret = h('input', { type: 'password', placeholder: 'Client secret', 'aria-label': 'Discord client secret', autocomplete: 'off' });
  const button = h('button', null, d.status === 'setup' ? 'Connect Discord' : 'Connect again');
  button.onclick = async () => {
    button.disabled = true;
    const ok = await act('discord', 'connect', { id: id.value, secret: secret.value });
    button.disabled = false;
    if (ok !== undefined) { toast('Discord is connected.'); connRedraw(1500); }
  };
  return h('div.card', null,
    h('ol', null,
      h('li', null, 'Open ', h('a', { href: 'https://discord.com/developers/applications', target: '_blank', rel: 'noreferrer' }, 'Discord\'s developer page'), ' and create a New Application. Any name works.'),
      h('li', null, 'On its OAuth2 page, add the redirect http://localhost and save.'),
      h('li', null, 'Copy the Client ID and Client Secret from that page into the boxes below.'),
      h('li', null, 'Press Connect, then choose Authorize in the Discord app.')),
    h('div.step', null, id, secret, button), h('p', null, 'These stay on this PC, encrypted for your Windows account.'));
}

function connYtmCard() {
  const y = S.data.ytm || {}, own = connYtmOwn(y);
  if (y.own) return own;
  const button = h('button', null, y.status === 'setup' ? 'Connect YouTube Music' : 'Connect again');
  button.onclick = async () => {
    button.disabled = true;
    const ok = await act('ytm', 'pair', {});
    button.disabled = false;
    if (ok !== undefined) { toast('YouTube Music is connected.'); connRedraw(1500); }
  };
  return h('div.card', null,
    h('ol', null, h('li', null, 'In YouTube Music Desktop App, open Settings, then Integrations, and turn on "Enable companion authorization".'), h('li', null, 'Press Connect, then choose Allow in that app.')),
    h('div.step', null, button), own);
}

// YouTube Music in a window of the app's own (companion YtmWeb.cs), without the Desktop App.
function connYtmOwn(y) {
  const go = (label, mark, action, said) => { const b = h('button', { onclick: async () => { b.disabled = true; const ok = await act('ytm', action, {}); b.disabled = false; if (ok !== undefined) { toast(said); connRedraw(1500); } } }, icon(mark), label); return b; };
  return h('div.card', null, h('b', null, 'TileDock\'s own YouTube Music player'),
    h('p', null, y.own ? 'The YouTube Music tiles use this player. Tap a tile\'s cover for the full screen: browse, search, queue and lyrics.'
      : 'Play YouTube Music without the Desktop App, using less memory. It only runs while a YouTube Music tile is in use.'),
    h('div.step', null, go('Sign in', 'person', 'ownSignIn', 'Sign in on your main screen, then close that window.'),
      y.own ? go('Use the Desktop App instead', 'undo', 'ownOff', 'Back to the YouTube Music Desktop App.') : go('Use this player', 'music', 'ownOn', 'The YouTube Music tiles now use TileDock\'s own player.'),
      go('Sign out and forget', 'trash', 'ownForget', 'Signed out, and its folder deleted from this PC.')),
    h('p', null, 'You sign in on Google\'s own page. TileDock never reads your password. The music stops when TileDock closes.'));

}

function connSonarCard() {
  const x = S.data.sonar;
  return h('div.card', null, h('p', null, (x && x.error) || 'Works by itself while SteelSeries GG is running, with Sonar turned on. There is nothing to type.'));
}

// The Cloudflare Radar token, the same one the Threat feeds tile's settings hold (it.js).
function connRadarCard() {
  const has = !!(S.data.it && S.data.it.radarConnected);
  const box = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Cloudflare API token', placeholder: has ? 'Token saved. Paste a new one to replace it' : 'Cloudflare API token' });
  const save = async (value) => { if (await act('it', 'radarToken', { token: value }) !== undefined) { box.value = ''; toast(value ? 'Token saved.' : 'Token removed.'); connRedraw(); } };
  return h('div.card', null,
    h('ol', null,
      h('li', null, 'Open ', h('a', { href: 'https://dash.cloudflare.com/profile/api-tokens', target: '_blank', rel: 'noreferrer' }, 'Cloudflare\'s API tokens page'), ' (a free account is enough) and choose Create token.'),
      h('li', null, 'Pick the Read Cloudflare Radar data template, then Continue and Create token.'),
      h('li', null, 'Paste the token below and press Save.')),
    h('div.step', null, box, h('button', { onclick: () => { if (box.value.trim()) save(box.value.trim()); else box.focus(); } }, 'Save'),
      has ? h('button.quiet', { onclick: () => save('') }, 'Remove') : null),
    h('p', null, 'The token stays on this PC, encrypted for your Windows account. Only the Threat feeds tile\'s Radar tab uses it.'));
}

function connCamerasCard(opts) {
  // In the editor the whole setup is on this page. As a pop-up on the panel, a summary and a button to it, so camera
  // passwords are not typed in a small sheet.
  if (!(opts && opts.sheet) && typeof camerasSetup === 'function') {
    const box = h('div.camSetup');
    box.append = (...kids) => Element.prototype.append.apply(box, kids.filter((k) => k !== false && k !== null && k !== undefined));
    camerasSetup(box);
    return box;
  }
  const n = typeof cameraList === 'function' ? cameraList().length : 0;
  return h('div.card', null,
    h('p', null, n ? n + (n === 1 ? ' camera added.' : ' cameras added.') : 'RTSP cameras need VLC on this PC. The Tapo doorbell needs your Tapo account and the doorbell\'s camera account.'),
    h('div.step', null, h('button', { onclick: () => openDrawer('Cameras and doorbell', camerasSetup) }, icon('video'), 'Open cameras and doorbell')));
}

// streams.js draws Twitch, Kick, YouTube and the pinned list as one group; each gets its own page here.
const connStreams = (i) => () => { const all = typeof streamsCard === 'function' ? streamsCard() : null; return all && all.children[i] ? all.children[i] : null; };

/* ---------- The list, in the Add screen's order ---------- */

const CONNECTIONS = [
  { id: 'ytm', section: 'Music and audio', name: 'YouTube Music', mark: 'music', used: 'The YouTube Music player, library and volume tiles.',
    state: () => { const y = S.data.ytm || {}; return y.status === 'connected' ? CONN_LIVE : y.status === 'closed' ? connWarn('App closed') : y.status === 'pairing' ? connWarn('Waiting') : CONN_SETUP; },
    card: connYtmCard },
  { id: 'sonar', section: 'Music and audio', name: 'SteelSeries Sonar', mark: 'mixer', used: 'The Sonar mixer, channel sliders and Streamer mode.',
    state: () => { const x = S.data.sonar; return !x ? CONN_SETUP : x.error ? connWarn('App closed') : CONN_LIVE; }, card: connSonarCard },
  { id: 'steam', section: 'Gaming', name: 'Steam', mark: 'game', used: 'Your Steam profile and play time on the Games tile, and browsing Wallpaper Engine wallpapers.',
    links: [['Open the Steam key page', 'https://steamcommunity.com/dev/apikey']],
    state: () => ((S.data.games && S.data.games.steam && S.data.games.steam.key) || (typeof wpNow === 'function' && wpNow().key) ? CONN_LIVE : CONN_SETUP),
    card: () => (typeof wallpapersCard === 'function' ? wallpapersCard() : null) },
  { id: 'wallpaperengine', section: 'Gaming', name: 'Wallpaper Engine', mark: 'picture', used: 'Wallpapers behind the tiles and on the Centerpiece keyboard ("Set from Wallpaper Engine").',
    state: () => (typeof wpNow === 'function' && wpNow().found ? CONN_LIVE : CONN_SETUP),
    card: () => (typeof wpEngineCard === 'function' ? wpEngineCard() : null) },
  { id: 'discord', section: 'Messaging', name: 'Discord', mark: 'chat', used: 'Discord voice, mute and deafen, servers and channels, and messages.',
    links: [['Open Discord\'s developer page', 'https://discord.com/developers/applications']],
    state: () => { const d = S.data.discord || {}; return d.status === 'connected' ? CONN_LIVE : d.status === 'closed' ? (d.problem && /auth|token|expir/i.test(d.problem) ? connProblem(d.problem) : connWarn('App closed')) : CONN_SETUP; },
    card: connDiscordCard },
  { id: 'nanoleaf', section: 'Lights and home', name: 'Nanoleaf', mark: 'light', used: 'Lights buttons and sliders, scenes and colours, and screen sync.',
    state: () => { const x = S.data.lights || {}; if (x.account && x.account.on && x.account.problem === 'Sign in again') return { kind: 'bad', word: 'Sign in again' }; return (x.lamps || []).length || (x.app || []).length || (typeof lightList === 'function' && lightList().some((l) => l.id === 'usb')) ? ((x.app || []).some((l) => l.problem) ? connWarn('Needs a look') : CONN_LIVE) : CONN_SETUP; },
    card: () => (typeof lightCard === 'function' ? lightCard() : null) },
  { id: 'cameras', section: 'Lights and home', name: 'Cameras and doorbell', mark: 'camera', used: 'The camera wall, Cameras button and the doorbell pop-up.',
    state: () => { const b = S.data.doorbell; return b && b.problem ? connProblem(b.problem) : (typeof cameraList === 'function' && cameraList().length) || (typeof doorbellReady === 'function' && doorbellReady()) ? CONN_LIVE : CONN_SETUP; },
    card: connCamerasCard },
  { id: 'hass', section: 'Lights and home', name: 'Home Assistant', mark: 'home', used: 'Lights, switches, sensors, scenes, thermostats, covers and rooms from Home Assistant.',
    state: () => { const x = typeof hassNow === 'function' ? hassNow() : {}; return x.status === 'connected' ? CONN_LIVE : x.status === 'connecting' ? connWarn('Connecting') : x.saved ? connProblem(x.problem || x.status) : CONN_SETUP; },
    card: () => (typeof hassCard === 'function' ? hassCard() : null) },
  { id: 'bambu', section: 'Devices', name: 'Bambu Lab printers', mark: 'printer', used: 'The 3D printer tile, its camera, menu and light.',
    state: () => { const p = (S.data.bambu && S.data.bambu.printers) || []; return !p.length ? CONN_SETUP : p.some((x) => x.problem) ? connProblem(p.find((x) => x.problem).problem) : CONN_LIVE; },
    card: () => (typeof bambuCard === 'function' ? bambuCard() : null) },
  { id: 'radar', section: 'IT and security', name: 'Cloudflare Radar', mark: 'shield', used: 'The Radar tab on the Threat feeds tile (attack and outage trends).',
    links: [['Open Cloudflare\'s token page', 'https://dash.cloudflare.com/profile/api-tokens']],
    state: () => (S.data.it && S.data.it.radarConnected ? CONN_LIVE : CONN_SETUP), card: connRadarCard },
  { id: 'clip', section: 'Web', name: 'Web clip', mark: 'globe', used: 'The Web clip tile and button: part of a web page, such as a few dashboard charts.',
    state: () => { const c = S.config.clip || {}, y = S.data.clip || {}; return !c.url ? CONN_SETUP : y.status === 'error' ? connProblem(y.detail) : y.status === 'signin' ? { kind: 'bad', word: 'Sign in again' } : y.status === 'starting' || y.status === 'loading' ? connWarn('Opening') : CONN_LIVE; },
    card: () => (typeof clipCard === 'function' ? clipCard() : null) },
  { id: 'obs', section: 'Streaming', name: 'OBS Studio', mark: 'screen', used: 'OBS control, scenes, the audio mixer, stats, and the go live, record and replay buttons.',
    state: () => { const o = typeof obsNow === 'function' ? obsNow() : {}; return o.status === 'connected' ? CONN_LIVE : o.status === 'connecting' ? connWarn('Connecting') : o.status === 'off' ? connWarn('App closed') : o.saved ? connProblem(o.problem || o.status) : CONN_SETUP; },
    card: () => (typeof obsCard === 'function' ? obsCard() : null) },
  { id: 'twitch', section: 'Streaming', name: 'Twitch', mark: 'video', used: 'Who\'s live, chat and moderation, and the stream player.',
    // The sign-in page only while a code waits; the developer console only before there is an app.
    links: () => { const t = (typeof stData === 'function' && stData().twitch) || {}; return t.code ? [['Open twitch.tv/activate', 'https://www.twitch.tv/activate']] : !t.builtIn && !t.clientId ? [['Open Twitch\'s developer console', 'https://dev.twitch.tv/console/apps/create']] : []; },
    state: () => { const t = (typeof stData === 'function' && stData().twitch) || {}; return t.signedIn ? (t.problem ? connProblem(t.problem) : CONN_LIVE) : t.code ? connWarn('Waiting for the code') : CONN_SETUP; },
    card: connStreams(0) },
  { id: 'kick', section: 'Streaming', name: 'Kick', mark: 'bolt', used: 'Who\'s live on Kick, and sending and moderating Kick chat.',
    links: [['Open Kick\'s developer settings', 'https://kick.com/settings/developer']],
    state: () => { const k = (typeof stData === 'function' && stData().kick) || {}; return k.app ? (k.problem ? connProblem(k.problem) : CONN_LIVE) : CONN_SETUP; },
    card: connStreams(1) },
  { id: 'youtube', section: 'Streaming', name: 'YouTube', mark: 'play', used: 'Seeing when a pinned YouTube channel goes live, and pinning channels by @handle. New videos need no key.',
    links: [['Open the Google Cloud console', 'https://console.cloud.google.com/apis/library/youtube.googleapis.com']],
    state: () => ((typeof stData === 'function' && (stData().youtube || {}).key) ? CONN_LIVE : { kind: 'setup', word: 'Optional' }), card: connStreams(2) },
  { id: 'pins', section: 'Streaming', name: 'Pinned streamers', mark: 'pin', used: 'The streamers and channels Who\'s live, chat and the stream player follow.',
    state: () => { const n = (typeof stPinned === 'function' ? stPinned() : []).length; return n ? { kind: 'info', word: n + ' pinned' } : CONN_SETUP; },
    card: connStreams(3) }
];

// Reads made inside watch() tell the companion which services to keep sending (core.js).
const connState = (c) => { try { return watch(() => c.state()) || CONN_SETUP; } catch (e) { return CONN_SETUP; } };
const connBadge = (st) => h('span.connState.' + st.kind, null, st.kind === 'setup' ? null : h('i.connDot'), st.word);

// back: where to return once the connection is live (the tile's settings, or the panel); none from the overview.
function openConnections(id, back) {
  connShowing = id && CONNECTIONS.some((c) => c.id === id) ? id : null;
  const c = CONNECTIONS.find((x) => x.id === connShowing);
  const opts = { back: c && typeof back === 'function' ? back : null, redraw: () => { if (drawer) drawer(); } };
  openDrawer(c ? c.name : 'Connections', (body) => (c ? connPage(body, c, opts) : connOverview(body)));
}

const connOk = (st) => st.kind === 'live' || st.kind === 'info';

function connOverview(body) {
  body.classList.add('connOverview');
  const cards = [];
  body.append(h('p.connIntro', null, 'Tap a service to set it up or check on it. What you type stays on this PC, encrypted for your Windows account.'));
  const sections = [...new Set(CONNECTIONS.map((c) => c.section))];
  for (const name of sections) {
    body.append(h('div.field.wide.connGroup', null, h('span.catalogHead', null, h('b', null, name)),
      h('div.connGrid', null, CONNECTIONS.filter((c) => c.section === name).map((c) => {
        const badge = h('span.connBadge', null, connBadge(connState(c)));
        cards.push([c, badge]);
        return h('button.connCard', { onclick: () => openConnections(c.id) }, h('span.connMark', null, icon(c.mark)), h('b', null, c.name), badge);
      }))));
  }
  // Keep the dots current while the overview is open.
  let last = '';
  const timer = setInterval(() => {
    if (!body.isConnected) return clearInterval(timer);
    const now = cards.map(([c]) => JSON.stringify(connState(c))).join();
    if (now === last) return;
    last = now;
    for (const [c, badge] of cards) badge.replaceChildren(connBadge(connState(c)));
  }, 1500);
}

function connPage(body, c, opts) {
  opts = opts || {};
  const st = connState(c);
  const result = h('p.connResult', { role: 'status' });
  const test = h('button', null, icon('restart'), 'Test connection');
  test.onclick = async () => {
    test.disabled = true;
    setText(result, 'Checking...');
    result.className = 'connResult';
    // Ask the companion again (a few rounds, so a slow service has time to answer), then say what it found.
    for (let i = 0; i < 3; i++) { connState(c); pollSoon(); await new Promise((r) => setTimeout(r, 700)); }
    const now = connState(c);
    test.disabled = false;
    result.className = 'connResult ' + now.kind;
    setText(result, now.kind === 'live' ? 'Working: ' + c.name + ' answered.' : now.kind === 'setup' ? 'Not set up yet. Follow the steps below.' : now.kind === 'info' ? now.word + '.' : now.word + '. ' + (c.id === 'obs' || c.id === 'hass' ? 'Check the address and that it is running, then press Connect again.' : 'Follow the steps below again.'));
    const badge = body.querySelector('.connHero .connState');
    if (badge) badge.replaceWith(connBadge(opts.sheet && now.kind === 'setup' ? { ...now, word: 'Not set up yet' } : now));
  };
  const links = (typeof c.links === 'function' ? c.links() : c.links) || [];
  const card = c.card(opts);
  if (card) {
    card.classList.add('connSteps');
    // The page shows the name; the card's own title (which can carry an account name) goes.
    const title = card.querySelector(':scope > b');
    if (title) title.remove();
    // Once it works, the setup steps fold away.
    const steps = card.querySelector(':scope > ol');
    if (steps && st.kind === 'live') { const fold = h('details.connFold', null, h('summary', null, 'Setup steps')); steps.replaceWith(fold); fold.append(steps); }
    // As a sheet on the panel, before it is set up, the card's first button is the way to set it up ("Open cameras
    // and doorbell", "Pair Wi-Fi lights"): it looks like the main button (pass-e.css), not a faint row.
    const main = opts.sheet && st.kind === 'setup' && [...card.querySelectorAll('button')].find((b) => !b.closest('details'));
    if (main) main.classList.add('connMain');
  }
  // A printer test with no printer added only says "not set up", so it waits for the first printer.
  const canTest = c.id !== 'pins' && !(c.id === 'bambu' && st.kind === 'setup');
  body.append(
    opts.sheet ? null : h('div.connTop', null, h('button.connBack', { onclick: () => openConnections() }, icon('back'), 'All connections')),
    // As a sheet the name is already in its title bar, and the state reads as a plain line, not a link-like "Set up ›".
    h('div.connHero', null, h('span.connMark.big', null, icon(c.mark)),
      h('div.connWho', null, opts.sheet ? null : h('b', null, c.name), connBadge(opts.sheet && st.kind === 'setup' ? { ...st, word: 'Not set up yet' } : st)),
      canTest ? test : null),
    result,
    h('p.connUsed', null, h('b', null, 'Used for: '), c.used),
    links.length && st.kind !== 'live' ? h('div.connLinks', null, links.map(([label, url]) => h('button', { onclick: () => connOpenUrl(url) }, icon('open'), label))) : null,
    card || h('p', null, 'This part of the panel is not installed.'));
  // On the Edge, links in the steps open on the PC; a box being typed in scrolls up clear of the on-screen keyboard.
  body.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="http"]');
    if (a && inWidget) { e.preventDefault(); connOpenUrl(a.href); }
  });
  // When it goes live: back to where the person came from, saying so; otherwise the page redraws with its new state.
  let was = st.kind;
  const follow = setInterval(() => {
    if (!body.isConnected) return clearInterval(follow);
    const now = connState(c);
    if (now.kind === was || (document.activeElement && body.contains(document.activeElement) && document.activeElement.matches('input, textarea'))) return;
    const wentLive = connOk(now) && !connOk({ kind: was });
    was = now.kind;
    if (wentLive && opts.back) { clearInterval(follow); toast('Connection live'); setTimeout(() => { if (body.isConnected) opts.back(); }, 1200); return; }
    if (wentLive) toast(c.name + ': connection live');
    if (opts.redraw) opts.redraw();
  }, 1000);
  body.addEventListener('focusin', (e) => {
    if (!inWidget || !e.target.matches('input:not([type="checkbox"]), textarea')) return;
    setTimeout(() => e.target.scrollIntoView({ block: 'start', behavior: 'smooth' }), 250);
  });
}

/* ---------- Asking to connect: when a tile is added, and on the tile while it waits ---------- */

// Which connection a tile cannot work without, or null.
function connFor(t) {
  const ty = t.type, w = t.what || '', src = t.source || '';
  if ((ty === 'media' && t.from === 'ytm') || (ty === 'fader' && src === 'ytm') || (ty === 'menu' && w === 'music')) return 'ytm';
  if (ty === 'discord' || w === 'discordMic' || w === 'discordDeafen' || (ty === 'menu' && w === 'discord')) return 'discord';
  if (ty === 'lights' || ty === 'nanoleafLayouts' || (ty === 'fader' && src === 'light') || ['lights', 'lightwall', 'screenSync', 'pcSync', 'tvSync', 'nanoleafMore'].includes(w)) return 'nanoleaf';
  if (ty === 'cameras' && (t.hassCams || []).length && !((S.data.cameras || {}).list || []).length) return 'hass';
  if (ty === 'cameras' || (ty === 'menu' && (w === 'cameras' || w === 'doorbell'))) return 'cameras';
  if (/^hass/.test(ty)) return 'hass';
  if (ty === 'bambu' || ty === 'bambuCam' || w === 'bambu' || w === 'bambuLight') return 'bambu';
  if (ty === 'clip' || (ty === 'menu' && w === 'clip')) return 'clip';
  if (/^obs/.test(ty) || (ty === 'menu' && w === 'obs')) return 'obs';
  if (ty === 'streamslive' || ty === 'streamsplayer') return 'pins';
  if (ty === 'streamschat' && t.mod) return 'twitch';
  if (ty === 'railBoard') return 'rail'; // transport.js
  if (ty === 'tripTime') return 'traffic';
  return null;
}

// What a tile still needs connected: { id, name, mark, go } or null. An app that is closed or out of reach is set up,
// so it is not asked about again; an expired sign-in is.
function connNeeds(t) {
  if (t.type === 'plugin') return connPluginNeeds(t);
  const id = connFor(t), c = id && CONNECTIONS.find((x) => x.id === id);
  if (!c) return null;
  if (id === 'twitch' && typeof stData === 'function' && ((stData().twitch || {}).signedIn || (stData().kick || {}).signedIn)) return null;
  if (!connKnown(c)) return null; // its data has not arrived yet: never ask about something that may well be connected
  if (connFailed(c)) return null; // it could not be read this time: the tile says so itself
  const st = connState(c);
  return st.kind === 'setup' || st.kind === 'bad' ? c : null;
}

// The part of the companion's data each connection's state reads (pinned streamers live in the layout).
const CONN_DATA = { ytm: 'ytm', sonar: 'sonar', steam: 'games', discord: 'discord', nanoleaf: 'lights', cameras: 'cameras', hass: 'hass', bambu: 'bambu',
  radar: 'it', clip: 'clip', obs: 'obs', twitch: 'streams', kick: 'streams', youtube: 'streams', rail: 'transport', traffic: 'traffic', wallpaperengine: 'wallpapers' };
// A service that threw sends { error } and nothing else (Core.cs, Service).
const connFailed = (c) => { const x = CONN_DATA[c.id] && watch(() => S.data[CONN_DATA[c.id]]); return !!x && !!x.error && Object.keys(x).length === 1; };
const connKnown = (c) => !CONN_DATA[c.id] || (S.data && watch(() => S.data[CONN_DATA[c.id]]) !== undefined);

// A plugin that names needsConnection in its manifest: its settings there must be filled (a secret one, kept on the PC).
function connPluginNeeds(t) {
  const p = typeof pluginInfo === 'function' && pluginInfo(t.plugin), n = p && p.needsConnection;
  if (!n || !(n.settings || []).length) return null;
  const all = p.settings || [], vals = t.settings || {};
  const empty = (key) => {
    const s = all.find((x) => x.key === key) || {};
    if (s.type === 'secret') return !(t.secrets || []).includes(key);
    const v = vals[key] !== undefined ? vals[key] : s.default;
    return v === undefined || v === null || v === '';
  };
  return n.settings.some(empty) ? { id: 'plugin:' + p.id, name: n.label || p.name, mark: p.icon || 'link', go: () => connTileSettings(t) } : null;
}

// A tile's own settings, from anywhere: on the panel this starts editing first.
function connTileSettings(t) {
  if (!S.editing) { S.editing = true; layout(); }
  closeSheet();
  openTile(t);
}

// Opens a connection's guided page: in the editor's drawer while editing, otherwise as a sheet on the panel.
function connGo(x, back) {
  if (x && x.go) return x.go();
  const c = CONNECTIONS.find((y) => y.id === (x && x.id ? x.id : x));
  if (!c) return;
  if (S.editing || !inWidget) return openConnections(c.id, back || closeDrawer);
  const pop = sheetLayer(false);
  const draw = () => {
    const body = h('div.form.connSheet');
    body.append = (...kids) => Element.prototype.append.apply(body, kids.filter((k) => k !== false && k !== null && k !== undefined));
    connPage(body, c, { sheet: true, back: () => { pop.close(); if (back) back(); }, redraw: () => { if (body.isConnected) draw(); } });
    pop.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', pop.close), h('b', null, c.name)), body);
  };
  draw();
}

// The button a waiting tile shows in place of "set this up under Connections". x: a connection id, or connNeeds' answer.
// It carries a short word too ("Set up", "Add"), which a cover two cells wide shows in place of the full words
// (main.css); the full words stay in its title, for a screen reader and a long press.
function connSetupButton(x, label, glyph) {
  const c = x && x.name ? x : CONNECTIONS.find((y) => y.id === x);
  const words = label || 'Set up ' + (c ? c.name : '');
  const short = /^set up\b/i.test(words) ? 'Set up' : words.length <= 8 ? words : words.split(' ')[0];
  return h('button.pill.connSetup.noSwipe', { title: words, 'aria-label': words, onclick: (e) => { e.stopPropagation(); e.preventDefault(); connGo(c); } },
    icon(glyph || 'link'), h('span.csFull', null, words), h('span.csShort', null, short));
}

// After a tile is added (editor.js): once its service has had a moment to answer, ask if it still needs connecting.
function connAfterAdd(t) {
  const first = connFor(t), c = first && CONNECTIONS.find((x) => x.id === first);
  if (c) connState(c);
  pollSoon();
  setTimeout(() => {
    t = panel().tiles.find((x) => x.id === t.id);
    if (!t) return;
    const need = connNeeds(t);
    if (!need) return;
    const type = TYPES[t.type] || {};
    const back = () => { if (panel().tiles.some((x) => x.id === t.id) && ((type.fields || []).length || type.form)) openTile(t); else closeDrawer(); };
    connAsk(need, () => (need.go ? need.go() : openConnections(need.id, back)));
  }, 1600);
}

// A friendly prompt: "<Service> needs connecting", Set up now or Later.
function connAsk(need, go) {
  const old = document.getElementById('connAsk');
  if (old) old.remove();
  const before = document.activeElement;
  const close = () => { box.remove(); if (before && before.isConnected && before.focus) before.focus(); };
  const box = h('div', { id: 'connAsk', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'connAskTitle' },
    h('div.connAskCard', null,
      h('span.connMark.big', null, icon(need.mark || 'link')),
      h('b', { id: 'connAskTitle' }, need.name + ' needs connecting'),
      h('p', null, 'The tile you added stays empty until ' + need.name + ' is set up. It only takes a minute, and you can do it later from the tile.'),
      h('div.connAskButtons', null,
        h('button.on', { onclick: () => { close(); go(); } }, icon('link'), 'Set up now'),
        h('button', { onclick: close }, 'Later'))));
  box.addEventListener('click', (e) => { if (e.target === box) close(); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  document.body.append(box);
  box.querySelector('button.on').focus();
}

// On the panel, a tile whose service is not connected shows what it waits for and a Set up button, over its own
// content (core.js calls this for every tile). Mod chat still reads chat without a sign-in, so it asks inside instead.
const CONN_WAIT = {
  pins: ['Nothing pinned yet', 'Pin streamers', 'pin'], cameras: ['No cameras yet', 'Add cameras', 'add'], bambu: ['No printer added yet', 'Add a printer', 'add'],
  nanoleaf: ['No lights yet', 'Add lights', 'add'], clip: ['No page chosen yet', 'Set up Web clip']
};
function connTileWatch(t, node) {
  if (t.type !== 'plugin' && (!connFor(t) || connFor(t) === 'twitch')) return null;
  return () => {
    const need = connNeeds(t);
    let box = node.querySelector(':scope > .connWait:not(.tileWait)');
    node.classList.toggle('connWaiting', !!need);
    if (!need) { if (box) box.remove(); return; }
    const st = need.go ? { kind: 'setup' } : connState(need), key = need.id + ':' + st.kind + ':' + (st.word || '');
    if (box && box.dataset.key === key) return;
    // An expired sign-in says so; the CONN_WAIT words are for a service never set up.
    const [text, button, glyph] = st.kind !== 'setup' ? [need.name + ': ' + (st.word || 'needs connecting'), 'Fix it'] : CONN_WAIT[need.id] || [need.name + ' needs connecting', 'Set up'];
    const fresh = h('div.connWait.noSwipe', { 'data-key': key, onclick: (e) => { e.stopPropagation(); connGo(need); } },
      h('span.connMark', null, icon(need.mark || 'link')), waitName(t, need.name), h('b', null, text), connSetupButton(need, button, glyph));
    if (box) box.replaceWith(fresh); else node.append(fresh);
  };
}

// A tile still missing one of its own settings (a note's words, a countdown's date, a weather town) waits the same
// way, with a button that opens the tile's settings. An empty text takes the cover away.
function tileWait(t, node, text, glyph) {
  const box = node.querySelector(':scope > .tileWait');
  if (!text) { if (box) box.remove(); return; }
  if (box && box.dataset.key === text) return;
  const fresh = h('div.connWait.tileWait.noSwipe', { 'data-key': text, onclick: (e) => { e.stopPropagation(); connTileSettings(t); } },
    h('span.connMark', null, icon(t.icon || waitEntry(t)[2] || glyph || 'edit')), waitName(t), h('b', null, text), tileSetupButton(t));
  if (box) box.replaceWith(fresh); else node.append(fresh);
}

// What a waiting tile is, for a cover too small for its sentence (main.css shows this in place of it): the tile's
// own title, else its name in the Add list, else the service's name.
const waitEntry = (t) => (typeof tileEntry === 'function' && tileEntry(t)) || [];
const waitName = (t, fallback) => h('span.waitName', null, t.label || waitEntry(t)[1] || fallback || '');

// "Set up" for a tile's own settings: the tile's page in the editor (on the Edge, the editor opens there).
function tileSetupButton(t, label) {
  return h('button.pill.connSetup.noSwipe', { onclick: (e) => { e.stopPropagation(); e.preventDefault(); connTileSettings(t); } }, icon('settings'), label || 'Set up');
}
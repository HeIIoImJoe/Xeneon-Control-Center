// Streaming: Twitch, Kick and YouTube. Who's live among your pinned streamers, new YouTube videos, chat, and watching on the
// panel or in the PC's browser. YouTube: uploads from each channel's public feed; live through the Data API with the
// person's own key (companion\Streams.cs).
// The companion (service "streams", companion\Streams.cs) checks who is live with the official APIs, holds the sign-ins
// (DPAPI) and proxies pictures from the platforms' CDNs (/media/streams). Twitch chat is read here, anonymously, over
// Twitch's IRC WebSocket (no sign-in). Kick chat is read over Kick's own chat socket: Kick's API has no way to read chat
// and its terms forbid other automated access, and the owner chose to read it anyway. Moderation: streamsmod.js.
// Watching: widget\stream.html, a keyless page on localhost that hosts Twitch's embed (Twitch accepts only localhost
// there, so not inside iCUE's widget, whose page is a file) or Kick's player. Pop out opens the channel in the PC's browser.
// Layout: S.config.streams = { pinned: [{ p, name, alert }], startMuted }. Tiles keep their own settings.

const stData = (d) => (d || S.data).streams || {};
const ST_SITES = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };
const ST_HOME = 'http://localhost:47820';
// The player page has its own port (companion\Server.cs StartPlayer): another origin, so Twitch's script in it cannot
// read the panel's key. Twitch still accepts it, as its parent is on localhost too.
const ST_PLAYER = 'http://localhost:47831';
const stCfg = () => { if (!S.config.streams) S.config.streams = {}; return S.config.streams; };
const stPinned = () => ((S.config && S.config.streams && S.config.streams.pinned) || []);
const stPic = (url) => (url ? API.replace(/\/api$/, '') + '/media/streams?u=' + encodeURIComponent(url) : '');
// A channel's page, or (YouTube) a video's.
function stUrl(p, name, video) {
  if (p === 'youtube') return video ? 'https://www.youtube.com/watch?v=' + encodeURIComponent(video) : 'https://www.youtube.com/' + (name.startsWith('UC') ? 'channel/' + encodeURIComponent(name) : '@' + encodeURIComponent(name.replace(/^@/, '')));
  return (p === 'kick' ? 'https://kick.com/' : 'https://www.twitch.tv/') + (p === 'twitch' && video ? 'videos/' : '') + encodeURIComponent(p === 'twitch' && video ? video : name);
}
// Twitch's embed accepts only a page on localhost (its frame-ancestors rule), so not iCUE's widget (a file page).
// Kick's and YouTube's players play inside the companion's player page wherever the panel runs.
const stCanEmbed = (p) => p !== 'twitch' || location.origin === ST_HOME;
const stName = (name) => String(name || '').trim().toLowerCase().replace(/^.*(?:twitch\.tv|kick\.com)\//, '').replace(/^[@#]/, '').replace(/[^a-z0-9_\-].*$/, '').slice(0, 25);
// A YouTube channel: its id (UC..., kept in its own case) or an @handle, from a link or typed.
function stYtName(text) {
  const s = String(text || '').trim(), id = s.match(/(?:^|channel\/)(UC[\w-]{22})(?:$|[/?#])/), handle = s.match(/(?:^|youtube\.com\/)@?(@?[\w.-]{3,30})(?:$|[/?#])/);
  if (id) return id[1];
  if (handle && !/youtube\.com\/(watch|channel|c\/|user)/.test(s)) return ('@' + handle[1].replace(/^@/, '')).toLowerCase();
  return '';
}

function stPopOut(p, name, video) {
  act('streams', 'open', { url: stUrl(p, name, video) });
  toast('Opening ' + (video ? 'the video' : name + ' on ' + ST_SITES[p]) + ' in the browser on your PC.');
}

// The signed-in window (companion StreamsWeb.cs): Twitch, Kick or YouTube in an Edge window of its own over the panel,
// whose sign-ins stay. The players in the panel cannot sign in (see stFrame), so an 18+ stream, which asks for
// one, plays there instead.
async function stSignedIn(p, name, video) {
  if (await act('streams', 'webOpen', { url: stUrl(p, name, video) }) === undefined) return;
  toast('Opened in the signed-in window. Sign in there once if asked; it stays signed in. Close it with its X.');
}
// Twitch's player asks for a sign-in on 18+ streams. Kick's and YouTube's play in the panel; their players' Signed in
// button moves one there if it asks.
const stNeedsSignIn = (e) => !!(e && e.mature && e.p === 'twitch');

const stViewers = (n) => (n >= 10000 ? Math.round(n / 1000) + 'K' : n >= 1000 ? (n / 1000).toFixed(1) + 'K' : String(n || 0));
function stUptime(since) {
  if (!since) return '';
  const m = Math.max(0, Math.floor((Date.now() - since) / 60000));
  return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0');
}

// "twitch:name, kick:name, name" (no site means Twitch); twitch.tv and kick.com links work too.
function stParse(text) {
  const out = [];
  for (const raw of String(text || '').split(/[,\s]+/)) {
    if (!raw) continue;
    const p = /^kick[:]|kick\.com\//i.test(raw) ? 'kick' : 'twitch';
    const name = stName(raw.replace(/^(twitch|kick):/i, ''));
    if (name && !out.some((c) => c.p === p && c.name === name)) out.push({ p, name });
  }
  return out.slice(0, 20);
}

// Why the live list cannot show some streamers, with what to do.
function stProblems(d) {
  const s = stData(d), list = [];
  const pins = stPinned();
  if (pins.some((x) => x.p === 'twitch') && s.twitch && s.twitch.problem) list.push(s.twitch.problem);
  if (pins.some((x) => x.p === 'kick') && s.kick && s.kick.problem) list.push(s.kick.problem);
  if (pins.some((x) => x.p === 'youtube') && s.youtube && s.youtube.problem) list.push(s.youtube.problem);
  return list;
}

// Why there is nothing to say about who is live: nothing pinned, a site to set up, a failed check, or no check yet. Null
// once the checks work, so "Nobody is live" is only ever said when it is known. t: the tile.
function stBlocked(d, t) {
  const s = stData(d), pins = stPinned(), has = (p) => pins.some((x) => x.p === p) || (p === 'twitch' && !!(t && t.follows));
  if (!pins.length && !(t && t.follows)) return { mark: '📺', title: 'Nothing pinned', short: 'Nothing pinned', lines: ['Pin Twitch and Kick streamers and YouTube channels in this tile\'s settings.'] };
  const lines = [...new Set(['twitch', 'kick', 'youtube'].filter((p) => has(p) && s[p] && s[p].problem).map((p) => s[p].problem))];
  const setup = has('twitch') && s.twitch && s.twitch.problem && !s.twitch.signedIn ? 'twitch' : has('kick') && s.kick && s.kick.problem && !s.kick.app ? 'kick' : has('youtube') && s.youtube && s.youtube.problem && !s.youtube.key ? 'youtube' : '';
  if (setup) return { mark: '🔌', title: 'Live checks need setting up', short: 'Needs setting up', lines, setup };
  if (lines.length || s.error) return { mark: '📡', title: 'Who is live could not be checked', short: 'Could not check', lines: lines.length ? lines : ['It tries again by itself.'] };
  return s.at ? null : { mark: '📡', title: 'Checking who is live...', short: 'Checking...', lines: [] };
}
const stBlockedCard = (x) => h('div.calEmpty', null, h('span.calMark', null, x.mark), h('b', null, x.title), ...x.lines.map((l) => h('span.sub', null, l)),
  x.setup && typeof connSetupButton === 'function' ? connSetupButton(x.setup) : null);

function stAvatar(e, cls) {
  const img = h('img.stAvatar' + (cls || ''), { alt: '' });
  if (e.avatar) setImage(img, stPic(e.avatar)); else img.style.visibility = 'hidden';
  return h('span.stAvatarBox' + (cls || ''), { 'data-site': e.p, 'data-letter': (e.display || e.name || '?')[0].toUpperCase() }, img);
}

/* ---------- Pinned streamers (shared by every tile; edited in the Who's live tile settings and under Connections) ---------- */

function stPinForm(t, body) {
  const box = h('div.field.wide.stPins');
  const draw = () => {
    const pins = stPinned();
    const name = h('input', { type: 'text', placeholder: 'Channel name or link (YouTube: @handle or channel link)', 'aria-label': 'Channel name', autocomplete: 'off' });
    const site = h('select', { 'aria-label': 'Site' }, h('option', { value: 'twitch' }, 'Twitch'), h('option', { value: 'kick' }, 'Kick'), h('option', { value: 'youtube' }, 'YouTube'));
    const add = (e) => {
      e.preventDefault();
      const p = /kick\.com\//i.test(name.value) ? 'kick' : /youtube\.com\//i.test(name.value) ? 'youtube' : /twitch\.tv\//i.test(name.value) ? 'twitch' : site.value;
      const n = p === 'youtube' ? stYtName(name.value) : stName(name.value);
      if (!n) return toast(p === 'youtube' ? 'Type a YouTube @handle, or paste the channel\'s link.' : 'Type a channel name.');
      if (pins.some((x) => x.p === p && x.name === n)) return toast(n + ' is already pinned.');
      stCfg().pinned = [...pins, { p, name: n, alert: true }];
      save();
      act('streams', 'check');
      draw();
    };
    name.onkeydown = (e) => { if (e.key === 'Enter') add(e); };
    box.replaceChildren(h('span', null, 'Pinned streamers and channels (shared by every Streaming tile). The bell turns the go-live and new-video pop-ups and sounds on or off for each.'),
      ...pins.map((x, i) => h('div.stPinRow', null, h('span.stSite', { 'data-site': x.p }, ST_SITES[x.p]), h('b', null, x.name),
        h('label.stBell', { title: 'Alert when live' }, h('input', { type: 'checkbox', checked: x.alert !== false, onchange: (e) => { stCfg().pinned[i] = { ...x, alert: e.target.checked }; save(); act('streams', 'check'); } }), icon('bell')),
        h('button.quiet', { onclick: (e) => { e.preventDefault(); stCfg().pinned = pins.filter((_, j) => j !== i); save(); act('streams', 'check'); draw(); } }, 'Remove'))),
      h('div.chips', null, site, name, h('button', { onclick: add }, 'Pin')));
  };
  draw();
  body.append(box);
}

/* ---------- Watching ---------- */

// Where past Twitch streams were left (on this screen), and the newest one of a channel, asked for on a tap.
const stVods = (() => { try { return JSON.parse(localStorage.getItem('cc-st-vods') || '{}'); } catch (e) { return {}; } })();
function stVodAt(id, secs) {
  const at = Math.max(0, Math.floor(secs) - 5);
  if (stVods[id] === at || (!at && !stVods[id])) return;
  delete stVods[id];
  if (at) stVods[id] = at;
  for (const old of Object.keys(stVods).slice(0, -20)) delete stVods[old];
  try { localStorage.setItem('cc-st-vods', JSON.stringify(stVods)); } catch (e) { /* it starts from the beginning next time */ }
}
async function stLastStream(e) {
  const v = await act('streams', 'lastStream', { channel: e.name });
  if (v === undefined) return;
  if (!v) return toast((e.display || e.name) + ' keeps no past streams on Twitch.');
  stWatch({ p: 'twitch', name: e.name, display: e.display, title: (e.display || e.name) + ': ' + (v.title || 'last stream') + (v.at ? ' (' + stAgo(v.at) + ')' : ''), video: v.id });
}
const stLastButton = (e, cls) => h('button.pill.quiet.stLast' + (cls || ''), { onclick: (ev) => { ev.stopPropagation(); stLastStream(e); } }, icon('play'), h('span', null, 'Last stream'));

// The player page for a channel, on the companion (it has a web address that Twitch accepts).
const stPlayerSrc = (p, name, opts) => ST_PLAYER + '/stream.html?p=' + p + '&c=' + encodeURIComponent(name) + '&muted=' + (opts.muted ? 1 : 0)
  + (opts.video ? '&v=' + encodeURIComponent(opts.video) + (p === 'twitch' && stVods[opts.video] ? '&t=' + stVods[opts.video] : '') : '')
  + (opts.chat ? '&chat=1' : '') + (opts.only ? '&only=chat' : '') + (opts.volume != null ? '&volume=' + opts.volume : '');

// Sandboxed, and the sites' players inside inherit it: no pop-ups and no navigating the panel away. The panel is an Edge
// kiosk, which opens any pop-up in its own single window: Twitch's "Log in" on an 18+ stream replaced the whole panel
// with Twitch's sign-in page, with no way back on the touchscreen. Without allow-storage-access-by-user-activation the
// players' storage-access request is refused quietly instead of asking every time.
// Sign-ins happen in the signed-in window (stSignedIn) instead.
function stFrame(src) {
  speakerApply(); // the streams' speaker, once the player is on the page (speakers.js)
  return h('iframe.stFrame', { src, sandbox: 'allow-scripts allow-same-origin allow-presentation', allow: 'autoplay; fullscreen; encrypted-media', allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin' });
}

// Messages from player frames: their state (muted, volume, qualities), to the controls that asked.
const stPlayers = new Map(); // frame window -> callback
window.addEventListener('message', (e) => {
  const cb = stPlayers.get(e.source);
  if (cb && e.origin === ST_PLAYER && e.data && e.data.stream) cb(e.data.stream);
});

// Mute, volume and quality for a player frame (Kick's player has no API: only mute, by reloading it).
function stControls(p, frame, startMuted, onProblem) {
  const state = { muted: startMuted, volume: 0.5 };
  const send = (cmd, value) => frame.contentWindow && frame.contentWindow.postMessage({ cmd, value }, ST_PLAYER);
  const mute = h('button.round', { 'aria-label': 'Sound', onclick: (e) => { e.stopPropagation(); state.muted = !state.muted; send('muted', state.muted); draw(); } }, icon('speaker'));
  const vol = h('input.stVol', { type: 'range', min: 0, max: 100, value: 50, 'aria-label': 'Volume', hidden: p === 'kick',
    oninput: (e) => { state.volume = Number(e.target.value) / 100; if (state.volume > 0) state.muted = false; send('volume', state.volume); draw(); } });
  const quality = h('select.stQuality', { hidden: true, 'aria-label': 'Quality', onchange: (e) => send('quality', e.target.value) });
  const draw = () => { setIcon(mute.firstChild, state.muted || state.volume === 0 ? 'speakerOff' : 'speaker'); vol.value = Math.round(state.volume * 100); };
  const heard = (s) => {
    if (s.problem && onProblem) onProblem(s.problem);
    if (typeof s.muted === 'boolean') state.muted = s.muted;
    if (typeof s.volume === 'number') state.volume = s.volume;
    if (s.video && typeof s.time === 'number') stVodAt(String(s.video), s.time);
    if (s.qualities && s.qualities.length) {
      const now = [...quality.options].map((o) => o.value).join();
      if (now !== s.qualities.map((x) => x.id).join()) quality.replaceChildren(...s.qualities.map((x) => h('option', { value: x.id }, x.name)));
      quality.hidden = false;
      if (s.quality) quality.value = s.quality;
    }
    draw();
  };
  frame.addEventListener('load', () => stPlayers.set(frame.contentWindow, heard));
  draw();
  // listen: hear the frame from as soon as it is on the page. A player that fails says so before its load event.
  return { nodes: [mute, vol, quality], listen: () => { if (frame.contentWindow) stPlayers.set(frame.contentWindow, heard); }, forget: () => stPlayers.delete(frame.contentWindow) };
}

// The full-panel player: video, controls, chat beside it (ours for Twitch, the site's own for Kick and YouTube live) and Pop out.
// e: { p, name, display, video (YouTube), title, since (live) }.
function stWatch(e) {
  const { p, name, display, video } = e;
  // 18+: Twitch asks for a sign-in the panel cannot keep. Once the signed-in window has been used, straight there.
  if (stNeedsSignIn(e) && (stData().web || {}).used) { stSignedIn(p, name, video); return; }
  const at = sheetLayer(true);
  const muted = !!(S.config.streams && S.config.streams.startMuted);
  let chatOn = false, frame = null, controls = null, chatBox = null, chatView = null;
  const stage = h('div.stWatchStage'), side = h('div.stWatchChat', { hidden: true });
  // YouTube has chat only while live.
  const chatBtn = h('button.pill.quiet', { hidden: (p === 'youtube' && !e.since) || (p === 'twitch' && !!video), onclick: () => { chatOn = !chatOn; drawChat(); } }, icon('chat'), h('span', null, 'Chat'));
  const out = h('button.pill.quiet', { onclick: () => stPopOut(p, name, video) }, icon('open'), h('span', null, 'Pop out'));
  // Someone you follow, not pinned yet: one tap keeps them, with their go-live pop-up.
  const pin = p !== 'youtube' && !stPinned().some((x) => x.p === p && x.name === name) ? h('button.pill.quiet.stPin', { onclick: () => {
    stCfg().pinned = [...stPinned(), { p, name, alert: true }]; save(); act('streams', 'check'); pin.remove(); toast((display || name) + ' is pinned.');
  } }, icon('pin'), h('span', null, 'Pin')) : null;
  const leave = () => { if (controls) controls.forget(); if (chatView) chatView.stop(); at.close(); };
  // Age-gated or sign-in-only: the same stream in the signed-in window, where a sign-in stays.
  // Named for what it opens, so it does not read as a "you are signed in" state.
  const signed = h('button.pill.quiet', { title: 'Watch in the signed-in window, which keeps your sign-in', onclick: () => { leave(); stSignedIn(p, name, video); } },
    icon('person'), h('span', null, 'Signed-in window'));
  const top = h('div.sheetTop', null, press('back', 'Back', leave),
    h('b', null, video && e.title ? e.title : display || name), h('span.stSite', { 'data-site': p }, ST_SITES[p]), pin);
  if (stNeedsSignIn(e)) {
    // Not yet: our own card, rather than Twitch's sign-in gate, which the panel cannot keep a sign-in for.
    stage.append(h('div.stCannot', null, h('b', null, '18+ stream: sign in once to watch'),
      h('span.sub', null, 'Twitch asks you to sign in for 18+ streams. The panel itself cannot sign in, so sign in once in the signed-in window, which keeps it: it opens over the panel, with the stream and its chat.'),
      h('div.step', null, h('button.pill', { onclick: () => { leave(); stSignedIn(p, name, video); } }, icon('person'), h('span', null, 'Sign in in the Twitch window')),
        h('button.pill.quiet', { onclick: () => stPopOut(p, name) }, icon('open'), h('span', null, 'Pop out to your browser')))));
    top.append(h('span.stGrow'), out);
  } else if (p === 'youtube' && !video && !(e.live && /^UC[\w-]{22}$/.test(name))) {
    stage.append(h('div.stCannot', null, h('b', null, 'Nothing to play'), h('button.pill', { onclick: () => stPopOut(p, name) }, icon('open'), h('span', null, 'Open the channel'))));
    top.append(h('span.stGrow'), signed, out);
  } else if (stCanEmbed(p)) {
    frame = stFrame(stPlayerSrc(p, name, { muted, video }));
    // The player page's own message is small text in the corner of a black stage; say it here, readably, with the
    // two ways on: try again, or watch it in the browser.
    const failed = (text) => {
      if (stage.querySelector('.stCannot')) return;
      const card = h('div.stCannot.stFailed', null, h('b', null, 'The stream did not load'), h('span.sub', null, text),
        h('div.stFailButtons', null, h('button.pill', { onclick: () => { card.remove(); frame.src = stPlayerSrc(p, name, { muted, video }); controls.listen(); } }, icon('restart'), h('span', null, 'Try again')),
          h('button.pill.quiet', { onclick: () => stPopOut(p, name, video) }, icon('open'), h('span', null, 'Pop out'))));
      stage.append(card);
    };
    controls = stControls(p, frame, muted, failed);
    stage.append(frame);
    top.append(h('span.stGrow'), ...controls.nodes, speakerButton('streams'), chatBtn, signed, out);
  } else {
    stage.append(h('div.stCannot', null, h('b', null, 'Twitch plays on the panel only in its own window'),
      h('span.sub', null, 'Inside iCUE the panel is a local file, and Twitch\'s player accepts only web pages. Pop it out to watch in your PC\'s browser, or use the panel without iCUE (tray menu, Choose how to use it).'),
      h('button.pill', { onclick: () => stPopOut(p, name) }, icon('open'), h('span', null, 'Pop out to the browser'))));
    top.append(h('span.stGrow'), chatBtn, signed, out);
  }
  const drawChat = () => {
    chatBtn.classList.toggle('on', chatOn);
    side.hidden = !chatOn;
    if (!chatOn) { if (chatView) { chatView.stop(); chatView = null; } side.replaceChildren(); chatBox = null; return; }
    if (chatBox) return;
    if (p !== 'youtube') {
      chatView = stChatView({ id: 'watch-' + name, channels: p + ':' + name, font: '' }, { tools: true, compact: false, own: true });
      chatBox = chatView.node;
    } else chatBox = stFrame(stPlayerSrc(p, name, { only: true, video }));
    side.append(chatBox);
  };
  at.node.replaceChildren(top, h('div.stWatch', null, stage, side));
  // On the page now, so the player can be heard from the start (a failing player says so before its load event).
  if (controls) controls.listen();
}

/* ---------- Twitch chat, read anonymously over IRC (one connection for the whole panel) ---------- */
// Lines from both sites are kept by 'site:channel' (msg.key), the last 300 of each.

const stChat = { ws: null, joined: new Set(), want: new Set(), listeners: new Set(), lines: new Map(), rooms: {}, badges: null, roomBadges: {}, wait: 1000, timer: 0, open: false };

// IRC tag values escape ; space \ and newlines.
const stUnescape = (v) => (v || '').replace(/\\(.)/g, (_, c) => ({ s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' }[c] || c));

function stIrcParse(line) {
  const m = { tags: {}, prefix: '', command: '', params: [] };
  let i = 0;
  if (line[0] === '@') {
    const end = line.indexOf(' ');
    for (const pair of line.slice(1, end).split(';')) { const eq = pair.indexOf('='); m.tags[eq < 0 ? pair : pair.slice(0, eq)] = eq < 0 ? '' : stUnescape(pair.slice(eq + 1)); }
    i = end + 1;
  }
  if (line[i] === ':') { const end = line.indexOf(' ', i); m.prefix = line.slice(i + 1, end); i = end + 1; }
  const rest = line.slice(i), colon = rest.indexOf(' :');
  const head = (colon < 0 ? rest : rest.slice(0, colon)).split(' ').filter(Boolean);
  m.command = head.shift() || '';
  m.params = head;
  if (colon >= 0) m.params.push(rest.slice(colon + 2));
  return m;
}

// Text with Twitch emotes as pictures: [text | { emote, name }]. Positions count characters (code points).
function stEmoteParts(text, tag) {
  if (!tag) return [text];
  const chars = Array.from(text), spots = [];
  for (const group of tag.split('/')) {
    const [id, where] = group.split(':');
    if (!/^[\w-]+$/.test(id || '') || !where) continue;
    for (const r of where.split(',')) { const [a, b] = r.split('-').map(Number); if (b >= a && b < chars.length) spots.push([a, b, id]); }
  }
  spots.sort((x, y) => x[0] - y[0]);
  const out = [];
  let at = 0;
  for (const [a, b, id] of spots) {
    if (a < at) continue;
    if (a > at) out.push(chars.slice(at, a).join(''));
    out.push({ emote: 'https://static-cdn.jtvnw.net/emoticons/v2/' + id + '/default/dark/1.0', name: chars.slice(a, b + 1).join('') });
    at = b + 1;
  }
  if (at < chars.length) out.push(chars.slice(at).join(''));
  return out;
}

const ST_SUBS = { sub: 'sub', resub: 'sub', subgift: 'sub', submysterygift: 'sub', giftpaidupgrade: 'sub', anongiftpaidupgrade: 'sub', primepaidupgrade: 'sub' };

function stHandle(m) {
  if (m.command === 'PING') { stSend('PONG :' + (m.params[0] || 'tmi.twitch.tv')); return; }
  if (m.command === 'RECONNECT') { stChatClose(); return; }
  const ch = (m.params[0] || '').replace(/^#/, '');
  if (m.tags['room-id'] && ch) stChat.rooms[ch] = m.tags['room-id'];
  if (m.command === 'ROOMSTATE') { stRoomBadges(ch); return; }
  if (m.command === 'CLEARMSG') { stEmit({ type: 'delete', key: 'twitch:' + ch, id: m.tags['target-msg-id'] }); return; }
  if (m.command === 'CLEARCHAT') { stEmit({ type: 'clear', key: 'twitch:' + ch, user: m.tags['target-user-id'] || '' }); return; }
  if (m.command !== 'PRIVMSG' && m.command !== 'USERNOTICE') return;
  let text = m.params[1] || '', action = false;
  if (/^\x01ACTION /.test(text)) { action = true; text = text.slice(8).replace(/\x01$/, ''); }
  const kind = m.command === 'USERNOTICE' ? (m.tags['msg-id'] === 'raid' ? 'raid' : ST_SUBS[m.tags['msg-id']] || 'notice') : 'msg';
  const msg = {
    type: 'line', p: 'twitch', ch, key: 'twitch:' + ch, id: m.tags.id || newId(), at: Number(m.tags['tmi-sent-ts']) || Date.now(), kind, action,
    login: m.tags.login || m.prefix.split('!')[0], user: m.tags['display-name'] || m.tags.login || m.prefix.split('!')[0], uid: m.tags['user-id'] || '',
    color: /^#[0-9a-f]{6}$/i.test(m.tags.color || '') ? m.tags.color : '', badges: (m.tags.badges || '').split(',').filter(Boolean),
    first: m.tags['first-msg'] === '1', system: kind !== 'msg' ? m.tags['system-msg'] || '' : '', viewers: Number(m.tags['msg-param-viewerCount']) || 0,
    parts: stEmoteParts(text, m.tags.emotes), text
  };
  stArrive(msg);
}


function stEmit(e) { for (const fn of stChat.listeners) { try { fn(e); } catch (x) { console.error(x); } } }
function stSend(line) { if (stChat.ws && stChat.ws.readyState === 1) stChat.ws.send(line + '\r\n'); }

function stChatClose() {
  if (stChat.ws) { try { stChat.ws.onclose = null; stChat.ws.close(); } catch (e) { /* closed already */ } }
  stChat.ws = null; stChat.open = false; stChat.joined.clear();
  clearTimeout(stChat.timer);
  if (stChat.want.size) stChat.timer = setTimeout(stChatSync, stChat.wait);
}

// Opens, joins and parts to match the channels the panel wants (chat tiles anywhere on it, and open chat views).
function stChatSync() {
  if (!stChat.want.size) { if (stChat.ws) { stChat.ws.onclose = null; stChat.ws.close(); stChat.ws = null; stChat.open = false; stChat.joined.clear(); } return; }
  if (!stChat.ws) {
    const ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    stChat.ws = ws;
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n');
      ws.send('PASS SCHMOOPIIE\r\n'); // Twitch's anonymous read-only login: any justinfan nick, no account
      ws.send('NICK justinfan' + (10000 + Math.floor(Math.random() * 89999)) + '\r\n');
      stChat.open = true; stChat.wait = 1000;
      stChatSync();
    };
    ws.onmessage = (e) => { for (const line of String(e.data).split('\r\n')) if (line) { try { stHandle(stIrcParse(line)); } catch (x) { console.error(x); } } };
    ws.onerror = () => { };
    ws.onclose = () => { stChat.wait = Math.min(60000, stChat.wait * 2); stChatClose(); stEmit({ type: 'state' }); };
    return;
  }
  if (!stChat.open) return;
  const join = [...stChat.want].filter((c) => !stChat.joined.has(c)), part = [...stChat.joined].filter((c) => !stChat.want.has(c));
  if (join.length) { stSend('JOIN ' + join.map((c) => '#' + c).join(',')); join.forEach((c) => stChat.joined.add(c)); }
  if (part.length) { stSend('PART ' + part.map((c) => '#' + c).join(',')); part.forEach((c) => { stChat.joined.delete(c); stChat.lines.delete('twitch:' + c); }); }
  stEmit({ type: 'state' });
}

// Badge pictures come from Twitch's API, so only with a sign-in; without one, badges show as short letters.
async function stRoomBadges(ch) {
  const s = stData();
  if (!s.twitch || !s.twitch.signedIn) return;
  try {
    if (!stChat.badges) stChat.badges = (await api('do', { service: 'streams', action: 'badges', args: { room: '' } })).result || {};
    const room = stChat.rooms[ch];
    if (room && !stChat.roomBadges[room]) stChat.roomBadges[room] = (await api('do', { service: 'streams', action: 'badges', args: { room } })).result || {};
    stEmit({ type: 'badges', ch });
  } catch (e) { /* letters instead */ }
}


// A message (or event) has arrived from either site: kept, marked (mentions, blocked terms), shown and alerted.
function stArrive(msg) {
  const list = stChat.lines.get(msg.key) || [];
  list.push(msg);
  if (list.length > 300) list.splice(0, list.length - 300);
  stChat.lines.set(msg.key, list);
  try { stMarkLine(msg); } catch (e) { console.error(e); }
  stEmit(msg);
  stCheckChatAlert(msg);
}

// Mentions of your words or your own name, and (streamsmod.js) the channel's blocked terms.
function stMarkLine(msg) {
  if (msg.kind !== 'msg') return;
  const s = stData();
  const words = stChatHolders().filter((t) => stParse(t.channels).some((c) => c.p + ':' + c.name === msg.key))
    .flatMap((t) => String(t.words || '').split(',')).map((w) => w.trim().toLowerCase()).filter((w) => w.length >= 2);
  const me = msg.p === 'kick' ? s.kick && s.kick.login : s.twitch && s.twitch.login;
  if (me) words.push(String(me).toLowerCase());
  const text = ' ' + msg.text.toLowerCase().replace(/[^\p{L}\p{N}_@]+/gu, ' ') + ' ';
  msg.hit = words.some((w) => text.includes(' ' + w + ' ') || text.includes(' @' + w + ' '));
  if (typeof stTermsCheck === 'function') stTermsCheck(msg);
}

/* ---------- Kick chat, read over Kick's own chat socket (one connection for the whole panel) ---------- */
// Kick's official API has no way to read chat from an app like this, and its terms forbid other automated access: the
// owner chose to read it anyway. Like Kick's own page, it asks kick.com for the channel's chat room and for the socket's
// key (StreamsMod.cs, kickRoom), then listens. It only reads: sending and moderating go through Kick's official API.
const stKick = { ws: null, open: false, conn: '', want: new Set(), rooms: {}, joined: new Map(), looking: new Set(), problem: {}, wait: 1000, timer: 0 };

async function stKickLookup(slug) {
  if (stKick.rooms[slug] || stKick.looking.has(slug)) return;
  stKick.looking.add(slug);
  try {
    const room = (await api('do', { service: 'streams', action: 'kickRoom', args: { channel: slug } })).result;
    // No room (no such channel, or Kick said nothing): a problem like any other, asked again in a minute. Before, the
    // empty answer counted as not looked up yet and the lookup ran again at once, over and over.
    if (!room) throw new Error('Kick has no chat room for ' + slug + '.');
    stKick.rooms[slug] = room;
    delete stKick.problem[slug];
    stKick.looking.delete(slug);
    stKickSync();
  } catch (e) {
    stKick.problem[slug] = (e && e.message) || 'Kick did not answer.';
    setTimeout(() => stKick.looking.delete(slug), 60000); // try again in a minute
  }
  stEmit({ type: 'state' });
}

function stKickClose(retry) {
  if (stKick.ws) { try { stKick.ws.onclose = null; stKick.ws.close(); } catch (e) { /* closed already */ } }
  stKick.ws = null; stKick.open = false; stKick.conn = ''; stKick.joined.clear();
  clearTimeout(stKick.timer);
  if (retry && stKick.want.size) stKick.timer = setTimeout(stKickSync, stKick.wait);
}

function stKickSend(o) { if (stKick.ws && stKick.ws.readyState === 1) stKick.ws.send(JSON.stringify(o)); }

function stKickSync() {
  if (!stKick.want.size) { stKickClose(false); return; }
  for (const slug of stKick.want) stKickLookup(slug);
  const known = [...stKick.want].map((slug) => stKick.rooms[slug]).filter((r) => r && r.key && r.cluster);
  if (!known.length) return;
  const conn = known[0].cluster + '/' + known[0].key;
  if (stKick.ws && stKick.conn !== conn) stKickClose(false);
  if (!stKick.ws) {
    const ws = new WebSocket('wss://ws-' + encodeURIComponent(known[0].cluster) + '.pusher.com/app/' + encodeURIComponent(known[0].key) + '?protocol=7&client=js&version=8.4.0&flash=false');
    stKick.ws = ws; stKick.conn = conn;
    ws.onmessage = (e) => { try { stKickHandle(JSON.parse(e.data)); } catch (x) { console.error(x); } };
    ws.onerror = () => { };
    ws.onclose = () => { stKick.wait = Math.min(60000, stKick.wait * 2); stKickClose(true); stEmit({ type: 'state' }); };
    return;
  }
  if (!stKick.open) return;
  for (const slug of stKick.want) {
    const r = stKick.rooms[slug];
    if (r && !stKick.joined.has(slug)) { stKick.joined.set(slug, String(r.room)); stKickSend({ event: 'pusher:subscribe', data: { auth: '', channel: 'chatrooms.' + r.room + '.v2' } }); }
  }
  for (const [slug, room] of [...stKick.joined]) {
    if (stKick.want.has(slug)) continue;
    stKick.joined.delete(slug);
    stKickSend({ event: 'pusher:unsubscribe', data: { channel: 'chatrooms.' + room + '.v2' } });
    stChat.lines.delete('kick:' + slug);
  }
  stEmit({ type: 'state' });
}

function stKickSlug(channel) {
  const room = (String(channel || '').match(/^chatrooms\.(\d+)/) || [])[1];
  for (const [slug, r] of stKick.joined) if (r === room) return slug;
  return null;
}

// Kick writes emotes into the text as [emote:id:name].
function stKickParts(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(/\[emote:(\d+):([^\]]*)\]/g)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push({ emote: 'https://files.kick.com/emotes/' + m[1] + '/fullsize', name: m[2] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function stKickHandle(m) {
  if (m.event === 'pusher:connection_established') { stKick.open = true; stKick.wait = 1000; stKickSync(); return; }
  if (m.event === 'pusher:ping') { stKickSend({ event: 'pusher:pong', data: {} }); return; }
  const slug = stKickSlug(m.channel);
  if (!slug) return;
  let d = m.data;
  if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { return; } }
  d = d || {};
  const key = 'kick:' + slug, ev = String(m.event || '').replace(/^App\\Events\\/, '');
  const base = { type: 'line', p: 'kick', ch: slug, key, action: false, first: false, viewers: 0, color: '', badges: [], login: '', uid: '' };
  if (ev === 'ChatMessageEvent') {
    const s = d.sender || {}, who = s.identity || {}, text = String(d.content || '');
    stArrive({ ...base, id: String(d.id || newId()), at: Date.parse(d.created_at) || Date.now(), kind: 'msg', login: s.slug || '', user: s.username || '?', uid: String(s.id || ''),
      color: /^#[0-9a-f]{6}$/i.test(who.color || '') ? who.color : '', badges: (who.badges || []).map((b) => b.type + '/' + (b.count || 1)), system: '',
      parts: stKickParts(text), text: text.replace(/\[emote:\d+:([^\]]*)\]/g, '$1') });
  } else if (ev === 'MessageDeletedEvent') stEmit({ type: 'delete', key, id: String((d.message && d.message.id) || d.id || '') });
  else if (ev === 'UserBannedEvent') stEmit({ type: 'clear', key, user: String((d.user && d.user.id) || '') });
  else if (ev === 'ChatroomClearEvent') stEmit({ type: 'clear', key, user: '' });
  else if (ev === 'SubscriptionEvent' || ev === 'GiftedSubscriptionsEvent' || ev === 'StreamHostEvent') {
    const system = ev === 'SubscriptionEvent' ? (d.username || 'Someone') + ' subscribed' + (d.months > 1 ? ' for ' + d.months + ' months' : '')
      : ev === 'GiftedSubscriptionsEvent' ? (d.gifter_username || 'Someone') + ' gifted ' + ((d.gifted_usernames || []).length || 1) + ' subs'
        : (d.host_username || 'Someone') + ' is raiding with ' + (Number(d.number_viewers) || 0) + ' viewers';
    stArrive({ ...base, id: newId(), at: Date.now(), kind: ev === 'StreamHostEvent' ? 'raid' : 'sub', user: d.username || d.gifter_username || d.host_username || '', system, parts: [], text: '' });
  }
}

// Which Twitch and Kick channels the panel's chat tiles (and open chat views) want.
const stViews = new Set();
function stChatHolders() {
  const found = [];
  const walk = (t) => { if (t.type === 'streamschat') found.push(t); (t.tiles || []).forEach(walk); };
  ((S.config && panel() && panel().tiles) || []).forEach(walk);
  return found;
}
function stChatWanted() {
  const want = { twitch: new Set(), kick: new Set() };
  for (const v of [...stViews]) if (!v.node.isConnected) v.stop();
  for (const t of [...stChatHolders(), ...[...stViews].map((v) => v.tile)]) for (const c of stParse(t.channels)) want[c.p].add(c.name);
  return want;
}
// Whether a chat tile of this panel that shows the person's own Twitch channel has a switch on.
const stMe = () => String((stData().twitch || {}).login || '').toLowerCase();
const stShowsMe = (t) => !!stMe() && stParse(t.channels).some((c) => c.p === 'twitch' && c.name === stMe());
const stSwitched = (field) => stChatHolders().some((t) => t[field] && stShowsMe(t));
let stWatchKey = '', stWatchSent = 0;
setInterval(() => {
  try {
    if (!S.config) return;
    const want = stChatWanted();
    if ([...want.twitch].join() !== [...stChat.want].join()) { stChat.want = want.twitch; stChatSync(); }
    if ([...want.kick].join() !== [...stKick.want].join()) { stKick.want = want.kick; stKickSync(); }
    // The companion hears which chats are open (for moderation: StreamsMod.cs) when that changes, and every minute.
    const follows = stSwitched('newFollows'), key = [...want.twitch].sort().join() + '|' + [...want.kick].sort().join() + (follows ? '|follows' : '');
    if (key !== stWatchKey || (key !== '|' && Date.now() - stWatchSent > 60000)) {
      stWatchKey = key; stWatchSent = Date.now();
      api('do', { service: 'streams', action: 'watch', args: { twitch: [...want.twitch], kick: [...want.kick], ...(follows ? { follows: true } : {}) } }).catch(() => { });
    }
  } catch (e) { console.error(e); }
}, 2000);

/* ---------- The chat view (tiles and the full sheet) ---------- */

const ST_BADGE_LETTERS = { broadcaster: ['B', '#e91916'], moderator: ['M', '#00ad03'], vip: ['V', '#e005b9'], subscriber: ['S', '#8205b4'], founder: ['F', '#8205b4'], partner: ['✓', '#9146ff'], staff: ['T', '#000'], og: ['OG', '#1d6b3a'], verified: ['✓', '#53a318'], sub_gifter: ['G', '#b45309'] };
const ST_FONTS = [['', 'Normal'], ['s', 'Small'], ['l', 'Large'], ['xl', 'Extra large']];

function stBadges(msg) {
  // Pictures for Twitch (with a sign-in); letters otherwise.
  const room = msg.p === 'twitch' && stChat.rooms[msg.ch], own = room && stChat.roomBadges[room], all = msg.p === 'twitch' && stChat.badges;
  return msg.badges.slice(0, 4).map((b) => {
    const pic = (own && own[b]) || (all && all[b]);
    if (pic) return h('img.stBadge', { src: stPic(pic.img), alt: pic.title, title: pic.title });
    const letter = ST_BADGE_LETTERS[b.split('/')[0]];
    return letter ? h('span.stBadgeText', { style: { background: letter[1] } }, letter[0]) : null;
  }).filter(Boolean);
}

function stLine(msg, opts) {
  if (msg.kind !== 'msg') {
    const what = msg.kind === 'raid' ? '🚀 ' + (msg.system || msg.user + ' is raiding') : msg.kind === 'sub' ? '⭐ ' + (msg.system || msg.user + ' subscribed') : msg.system;
    return h('div.stLine.stEvent.' + msg.kind, { 'data-id': msg.id, 'data-uid': msg.uid, 'data-key': msg.key }, opts.multi ? h('span.stCh', null, msg.ch) : null,
      h('span', null, what), msg.text ? h('span.stText', null, ' ', ...stParts(msg.parts)) : null);
  }
  return h('div.stLine' + (msg.first ? '.first' : '') + (msg.action ? '.action' : '') + (msg.hit ? '.hit' : '') + (msg.flag ? '.flag' : ''), { 'data-id': msg.id, 'data-uid': msg.uid, 'data-key': msg.key, title: msg.flag ? 'Blocked term: ' + msg.flag : null },
    opts.times ? h('span.stTime', null, new Date(msg.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : null,
    opts.multi ? h('span.stCh', null, msg.ch) : null,
    ...stBadges(msg), h('b.stUser', { style: { color: stReadable(msg.color) } }, msg.user), msg.action ? ' ' : ': ',
    h('span.stText', msg.action && msg.color ? { style: { color: stReadable(msg.color) } } : null, ...stParts(msg.parts)),
    msg.first ? h('span.stFirst', null, 'First message') : null);
}

// Whether the look on screen has dark text (a light theme), looked at again at most every 5 seconds.
let stDarkText = { at: 0, on: false };
function stLightLook() {
  if (Date.now() - stDarkText.at > 5000) {
    const c = (getComputedStyle(document.body).color.match(/[\d.]+/g) || []).map(Number);
    stDarkText = { at: Date.now(), on: c.length > 2 && c[0] + c[1] + c[2] < 384 };
  }
  return stDarkText.on;
}

// A chatter's own colour, lightened when it would be too dark to read on the panel (as Twitch itself does), and darkened
// when it would be too pale on a light theme.
function stReadable(hex) {
  if (!hex) return 'var(--accent)';
  const n = parseInt(hex.slice(1), 16), lum = (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  if (stLightLook()) return lum > 0.35 ? 'color-mix(in srgb, ' + hex + ' ' + Math.round(75 - lum * 35) + '%, black)' : hex;
  return lum < 0.45 ? 'color-mix(in srgb, ' + hex + ' ' + Math.round(30 + lum * 80) + '%, white)' : hex;
}

const stParts = (parts) => parts.map((x) => (typeof x === 'string' ? x : h('img.stEmote', { src: stPic(x.emote), alt: x.name, title: x.name })));

// One chat view. t: a chat tile's settings (or a made-up one); opts.tools: the send box (and moderation) when signed in with tools.
// t.mod: the moderator view (compact, with filters, held AutoMod messages and the channel's tools; streamsmod.js).
function stChatView(t, opts) {
  const modView = !!t.mod;
  const node = h('div.stChat.noSwipe' + (t.font ? '.font-' + t.font : '') + (modView ? '.stModView' : ''));
  const channels = stParse(t.channels);
  let tab = t.view === 'tabs' && channels.length > 1 ? channels[0] : null, filter = '';
  const tabs = h('div.stTabs.hStrip', { hidden: !tab }); // sideways, with tap arrows when long (core.js armStrips): a sideways drag stays a page swipe
  const modBar = h('div.stModBar', { hidden: true }), heldBox = h('div.stHeldBox', { hidden: true });
  const list = vScroll(h('div.stLines')), paused = h('button.pill.stPaused', { hidden: true, onclick: () => { stick = true; unseen = 0; paused.hidden = true; scrollDown(true); } });
  const status = h('div.stStatus');
  const holder = h('div.stLinesBox', null, list, paused), strip = h('div.stStrip.hStrip', { hidden: true }), ready = h('div.stStrip.hStrip', { hidden: true });
  const send = h('form.stSend', { hidden: true });
  node.append(tabs, modBar, strip, heldBox, status, holder, ready, send);
  let stick = true, unseen = 0, lastTouch = 0, queue = [], frame = 0;
  const max = opts.compact ? 120 : 300;
  const shownCh = () => (tab ? [tab] : channels);
  const shown = () => shownCh().map((c) => c.p + ':' + c.name);
  const multi = () => shown().length > 1;
  const passes = (m) => (m.kind !== 'follow' || !!t.newFollows) && (!filter || (typeof ST_FILTERS === 'object' && ST_FILTERS[filter] ? ST_FILTERS[filter].test(m) : true));
  const lineOpts = () => ({ multi: multi(), times: t.times });
  // The channel the send box and the tools act on: the tab showing, or the only channel.
  const target = () => tab || (channels.length === 1 ? channels[0] : null);

  const scrollDown = (smooth) => {
    list.scrollTo({ top: list.scrollHeight, behavior: smooth && !document.hidden ? 'smooth' : 'auto' });
  };
  ['wheel', 'touchstart', 'pointerdown'].forEach((ev) => list.addEventListener(ev, () => { lastTouch = Date.now(); }, { passive: true }));
  list.addEventListener('scroll', () => {
    const atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 30;
    if (atEnd) { if (!stick) { stick = true; unseen = 0; paused.hidden = true; } }
    else if (Date.now() - lastTouch < 1500) stick = false; // only a hand on the list pauses it, never our own scrolling
  });

  // New lines are drawn once a frame, however fast the chat goes.
  const flush = () => {
    frame = 0;
    const want = shown(), add = queue.filter((m) => want.includes(m.key) && passes(m));
    queue = [];
    if (!add.length) return;
    list.append(...add.map((m) => stLine(m, lineOpts())));
    while (list.childElementCount > max) list.firstElementChild.remove();
    if (!status.hidden) drawStatus(); // "Waiting for messages" goes once the first arrive
    if (stick) scrollDown(true);
    else { unseen += add.length; paused.hidden = false; setText(paused, 'Chat paused · ' + (unseen > 99 ? '99+' : unseen) + ' new'); }
  };
  const redraw = () => {
    const all = shown().flatMap((k) => stChat.lines.get(k) || []).filter(passes).sort((a, b) => a.at - b.at).slice(-max);
    list.replaceChildren(...all.map((m) => stLine(m, lineOpts())));
    stick = true; unseen = 0; paused.hidden = true;
    scrollDown(false);
  };
  // Still connecting after 20 seconds: say so, and why it may be, with a Retry, rather than "Connecting..." for ever.
  let connectingSince = 0, slowTimer = 0;
  const retry = () => {
    stChat.wait = 1000; stKick.wait = 1000;
    if (stChat.want.size) { stChatClose(); stChatSync(); }
    if (stKick.want.size) { stKickClose(false); stKickSync(); }
    connectingSince = 0; drawStatus();
  };
  const drawStatus = () => {
    const sc = shownCh(), parts = [];
    const twitchWait = sc.some((c) => c.p === 'twitch') && !stChat.open;
    const kickWait = sc.some((c) => c.p === 'kick' && !stKick.problem[c.name]) && !stKick.open;
    if (!twitchWait && !kickWait) { connectingSince = 0; clearTimeout(slowTimer); }
    else if (!connectingSince) { connectingSince = Date.now(); clearTimeout(slowTimer); slowTimer = setTimeout(() => { if (node.isConnected) drawStatus(); }, 20500); }
    const slow = connectingSince && Date.now() - connectingSince >= 20000;
    const sites = [twitchWait ? 'Twitch' : '', kickWait ? 'Kick' : ''].filter(Boolean).join(' and ');
    if (!channels.length) parts.push('Add Twitch or Kick channels in this tile\'s settings.');
    if (slow) parts.push(sites + ' chat is not answering. The internet connection, a VPN or a firewall may be blocking it (Twitch: irc-ws.chat.twitch.tv; Kick: ws-*.pusher.com). It keeps trying by itself.');
    else if (twitchWait) parts.push('Connecting to Twitch chat...');
    for (const c of sc) if (c.p === 'kick' && stKick.problem[c.name]) parts.push('Kick chat for ' + c.name + ': ' + stKick.problem[c.name]);
    if (!slow && kickWait) parts.push('Connecting to Kick chat...');
    if (channels.length && !parts.length && !list.childElementCount) parts.push(filter ? 'No messages match this filter yet.' : 'Waiting for messages in ' + sc.map((c) => c.name).join(', ') + '...');
    setText(status, parts.join(' '));
    if (slow) status.append(' ', h('button.pill.quiet', { onclick: retry }, 'Retry'));
    status.hidden = !parts.length;
    if (typeof stDrawStrip === 'function') stDrawStrip({ strip, t, shown: shown(), filter, layered: () => node.closest('#sheet'), setFilter: (f) => { filter = f; redraw(); drawStatus(); } });
    if (typeof stDrawModBar === 'function') stDrawModBar({ bar: modBar, held: heldBox, modView, target: target(), shown: sc, filter, layered: () => node.closest('#sheet'), setFilter: (f) => { filter = f; redraw(); drawStatus(); } });
  };
  if (tab) {
    const draw = () => tabs.replaceChildren(...channels.map((c) => h('button.stTab' + (c === tab ? '.on' : ''), { onclick: () => { tab = c; draw(); redraw(); drawStatus(); drawSend(); } }, h('i.stDot', { 'data-site': c.p }), c.name)));
    draw();
  }

  // Sending, when signed in with chat tools. Never sent without a tap on Send.
  const drawSend = () => {
    const s = stData(), to = target();
    const can = opts.tools && to && (to.p === 'twitch' ? stHas('twitch', 'user:write:chat') : s.kick && s.kick.signedIn && stHas('kick', 'chat:write'));
    send.hidden = !can;
    if (typeof stDrawReady === 'function') stDrawReady(ready, t, can ? to : null);
    if (!can || send.dataset.to === to.p + ':' + to.name) return;
    send.dataset.to = to.p + ':' + to.name;
    const box = h('input', { type: 'text', maxLength: 500, placeholder: 'Message ' + to.name + ' on ' + ST_SITES[to.p], 'aria-label': 'Message', autocomplete: 'off' });
    const go = h('button.pill', { type: 'submit' }, 'Send');
    send.onsubmit = async (e) => {
      e.preventDefault();
      const text = box.value.trim();
      if (!text) return;
      go.disabled = true;
      const r = await act('streams', 'send', { p: to.p, channel: to.name, text });
      go.disabled = false;
      if (r) box.value = '';
    };
    send.replaceChildren(box, go);
  };

  // A tap (or a long press) on a message: the chatter's card, with the moderation a moderator may use (streamsmod.js).
  const openCard = (e) => {
    const line = e.target.closest('.stLine');
    if (!line || S.editing) return false;
    const msg = (stChat.lines.get(line.dataset.key) || []).find((m) => m.id === line.dataset.id);
    if (msg && msg.uid) { stModCard(msg, node.closest('#sheet'), !!t.keep); return true; }
    return false;
  };
  list.addEventListener('click', openCard);
  list.addEventListener('contextmenu', (e) => { if (openCard(e)) e.preventDefault(); });

  let goneAt = 0;
  const listener = (e) => {
    // A view whose tile or sheet has gone stops listening (and, for the watch sheet's chat, lets its channel go).
    if (!node.isConnected) { if (!goneAt) goneAt = Date.now(); else if (Date.now() - goneAt > 5000) view.stop(); return; }
    goneAt = 0;
    if (e.type === 'line') { queue.push(e); if (!frame) frame = requestAnimationFrame(flush); }
    else if (e.type === 'delete') { if (shown().includes(e.key)) list.querySelectorAll('[data-key="' + CSS.escape(e.key) + '"][data-id="' + CSS.escape(e.id || '') + '"]').forEach((n) => n.classList.add('deleted')); }
    else if (e.type === 'clear') { if (shown().includes(e.key)) list.querySelectorAll('[data-key="' + CSS.escape(e.key) + '"]' + (e.user ? '[data-uid="' + CSS.escape(e.user) + '"]' : '')).forEach((n) => n.classList.add('deleted')); }
    else if (e.type === 'badges') redraw();
    else drawStatus();
  };
  stChat.listeners.add(listener);
  const view = { node, tile: { channels: t.channels }, stop: () => { stChat.listeners.delete(listener); stViews.delete(view); }, update: () => { drawStatus(); drawSend(); } };
  if (opts.own) stViews.add(view); // a chat not in any tile (the watch sheet) keeps its channel joined while it shows
  redraw();
  drawStatus();
  drawSend();
  return view;
}

// A player left in a closed sheet would keep playing out of sight (closing only hides the sheet): remove it.
setInterval(() => {
  const sheet = $('sheet');
  if (sheet) sheet.querySelectorAll('iframe.stFrame').forEach((f) => { if (sheet.hidden || !f.isConnected) f.remove(); });
}, 1000);

/* ---------- Chat alerts: mentions, first-time chatters, raids, subs and (streamsmod.js) messages AutoMod holds ---------- */

SOUND_KINDS.push(['streams', 'A pinned streamer goes live', 'Streaming'], ['uploads', 'A pinned YouTube channel posts a new video', 'Streaming'], ['chat', 'Chat alerts', 'Streaming']);
SOUND_PARTS.chat = [['mention', 'A message mentions your words'], ['first', 'A first-time chatter'], ['raid', 'A raid'], ['sub', 'Subs and gifts'], ['automod', 'AutoMod holds a message (moderators)']];
const stHasSound = (id) => SOUND_CHOICES.some(([x]) => x === id);
// Going live and new videos are heard out of the box (each can be turned off under Sounds); chat alerts only once chosen.
SOUND_DEFAULTS.streams = stHasSound('golive') ? 'golive' : 'onair';
SOUND_DEFAULTS.uploads = 'ping';
Object.assign(SOUND_SUGGEST, { streams: SOUND_DEFAULTS.streams, uploads: 'ping', chat_mention: 'blip', chat_first: 'pop', chat_raid: 'fanfare', chat_sub: 'charged', chat_automod: 'headsup' });

const ST_CHAT_POPS = [['noMention', 'Pop-up when a message mentions your words'], ['noFirst', 'Pop-up for first-time chatters'], ['noRaid', 'Pop-up for raids'], ['noSub', 'Pop-up for subs and gifts'], ['noAutomod', 'Pop-up when AutoMod holds a message (channels you moderate)']];
const ST_PART_SWITCH = { mention: 'noMention', first: 'noFirst', raid: 'noRaid', sub: 'noSub', automod: 'noAutomod' };

function stCheckChatAlert(msg) {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const holders = stChatHolders().filter((t) => stParse(t.channels).some((c) => c.p + ':' + c.name === msg.key));
  if (!holders.length) return;
  const part = msg.kind === 'raid' ? 'raid' : msg.kind === 'sub' ? 'sub' : msg.kind === 'msg' ? (msg.hit ? 'mention' : msg.first ? 'first' : null) : null;
  if (!part || !holders.some((t) => !t[ST_PART_SWITCH[part]])) return;
  stQueueAlert({ part, msg });
}

// At most one pop-up (and sound) per kind every 20 seconds; the rest are counted onto the next.
const stAlerts = [], stLastAlert = {}, stMissed = {};
function stQueueAlert(a) {
  const key = a.part || 'live';
  if (a.part && Date.now() - (stLastAlert[key] || 0) < 20000) { stMissed[key] = (stMissed[key] || 0) + 1; return; }
  stLastAlert[key] = Date.now();
  a.more = stMissed[key] || 0;
  stMissed[key] = 0;
  stAlerts.push(a);
  stAlerts.splice(0, Math.max(0, stAlerts.length - 4));
  stNextAlert();
}

const ST_COLOURS = { twitch: '#9146ff', kick: '#53fc18', youtube: '#ff0033' };
function stAgo(ms) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 60 ? m + ' min ago' : m < 48 * 60 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
}
const ST_WORDS = { mention: ['💬', 'MENTION'], first: ['👋', 'FIRST MESSAGE'], raid: ['🚀', 'RAID'], sub: ['⭐', 'NEW SUB'] };

function stNextAlert() {
  if (document.querySelector('.stAlert')) return;
  const a = stAlerts.shift();
  if (!a) return;
  if (alertMuted('streams')) return stNextAlert(); // muted from a pop-up's Mute
  const site = a.live ? a.live.p : a.video ? 'youtube' : a.msg ? a.msg.p : 'twitch';
  const box = h('div.spAlert.small.noSwipe.stAlert', { style: { '--team': ST_COLOURS[site] } });
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => { box.remove(); stNextAlert(); }, 350); };
  if (a.video) {
    const v = a.video;
    box.append(h('div.calAlertRow', null,
      h('button.saCard', { onclick: () => { close(); stWatch(v); } }, h('img.stAlertThumb', { src: stPic(v.thumb), alt: '' }),
        h('div.saText', null, h('b.saWord', null, v.short ? 'NEW SHORT' : 'NEW VIDEO'), h('span.saLine', null, v.title || ''), h('span.sub', null, 'YouTube · ' + (v.display || v.name)))),
      h('button.pill.calJoin.big', { onclick: () => { close(); stWatch(v); } }, icon('play'), h('span', null, 'Watch')),
      h('button.pill.quiet.big', { onclick: () => { close(); stPopOut('youtube', v.name, v.video); } }, icon('open'), h('span', null, 'Pop out'))));
    alertSound('uploads', 'video:' + v.video);
  } else if (a.live) {
    const e = a.live;
    const thumb = e.thumb ? h('img.stAlertThumb', { src: stPic(e.thumb), alt: '' }) : stAvatar(e);
    box.append(h('div.calAlertRow', null,
      h('button.saCard', { onclick: () => { close(); stWatch(e); } }, thumb,
        h('div.saText', null, h('b.saWord', null, (e.display || e.name).toUpperCase() + ' IS LIVE'), h('span.saLine', null, e.title || ''),
          h('span.sub', null, [ST_SITES[e.p], e.game].filter(Boolean).join(' · ')))),
      h('button.pill.calJoin.big', { onclick: () => { close(); stWatch(e); } }, icon('play'), h('span', null, 'Watch')),
      h('button.pill.quiet.big', { onclick: () => { close(); stPopOut(e.p, e.name, e.video); } }, icon('open'), h('span', null, 'Pop out'))));
    alertSound('streams', 'live:' + e.p + ':' + e.name + ':' + e.since);
  } else if (a.held) {
    stHeldAlert(box, a.held, close); // streamsmod.js
    alertSound('chat', 'automod:' + a.held.id);
  } else {
    const m = a.msg, [fx, word] = ST_WORDS[a.part];
    box.append(h('div.calAlertRow', null, h('button.saCard', { onclick: () => { close(); stChatSheetFor(m.key); } }, h('span.saFx', null, fx),
      h('div.saText', null, h('b.saWord', null, word + (a.more ? ' +' + a.more : '')),
        h('span.saLine', null, a.part === 'raid' || a.part === 'sub' ? m.system || m.user : m.user + ': ' + m.text),
        h('span.sub', null, ST_SITES[m.p] + ' · ' + m.ch)))));
    alertSound('chat', a.part + ':' + m.id);
  }
  alertControls(box, close, 'streams');
  $('stage').append(box);
  alertLater(box, close, a.live || a.video ? 20000 : 9000);
}

// The chat for one channel ('site:name') over the whole panel (from an alert).
function stChatSheetFor(key) {
  const t = stChatHolders().find((x) => stParse(x.channels).some((c) => c.p + ':' + c.name === key));
  openTileSheet(t ? { ...t, id: 'sheet-' + t.id, view: '', channels: key } : { id: 'sheet-' + key, type: 'streamschat', channels: key }, 'Chat');
}

/* ---------- Live alerts ---------- */

const ST_SEEN_KEY = 'cc-streams-seen';
const stSeen = (() => { try { return JSON.parse(localStorage.getItem(ST_SEEN_KEY) || '{}'); } catch (e) { return {}; } })();
function stMark(key) {
  const now = Date.now();
  stSeen[key] = now;
  for (const [k, at] of Object.entries(stSeen)) if (now - at > 3 * 86400000) delete stSeen[k];
  try { localStorage.setItem(ST_SEEN_KEY, JSON.stringify(stSeen)); } catch (e) { /* storage off: an alert may repeat after a reload */ }
}

function stLiveHolders() {
  const found = [];
  const walk = (t) => { if (t.type === 'streamslive' || t.type === 'streamsplayer') found.push(t); (t.tiles || []).forEach(walk); };
  ((panel() && panel().tiles) || []).forEach(walk);
  if (typeof barParts === 'function') found.push(...barParts().filter((p) => p.kind === 'streams'));
  return found;
}

function stCheckLive() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const s = stData(), holders = stLiveHolders();
  // New YouTube videos: once each, only while new (an hour), and Shorts only if some holder shows them.
  if (s.videos && holders.some((t) => !t.noUploads)) {
    const shorts = holders.some((t) => !t.noUploads && !t.noShorts);
    for (const v of s.videos) {
      const pin = stPinned().find((x) => x.p === 'youtube' && x.name === v.name), key = 'ytv:' + v.video;
      if (!pin || stSeen[key]) continue;
      stMark(key);
      if (pin.alert === false || Date.now() - v.at > 60 * 60000 || (v.short && !shorts)) continue;
      stQueueAlert({ video: v });
    }
  }
  if (!s.live || !holders.some((t) => !t.noPopups)) return;
  for (const e of s.live) {
    const pin = stPinned().find((x) => x.p === e.p && x.name === e.name);
    const key = e.p + ':' + e.name + ':' + (e.since || 0);
    if (!pin || stSeen[key]) continue;
    stMark(key);
    // A stream that started well before this panel came up is not news.
    if (pin.alert === false || (e.since && Date.now() - e.since > 10 * 60000)) continue;
    stQueueAlert({ live: e });
  }
}
setInterval(() => { try { if (S.config && S.data) stCheckLive(); } catch (e) { console.error(e); } }, 5000);

/* ---------- Tiles ---------- */

// The cards fill the tile: as many columns as fit its width and as many rows as fit its height, each card keeping
// about the shape of a 16:9 picture over its three lines of words. More cards than fit scroll up and down (vScroll),
// so a sideways swipe still turns the page.
function stFitCards(body, thumbs) {
  const fit = () => {
    const W = body.clientWidth, H = body.clientHeight, gap = 10;
    if (!W || !H) return;
    const card = body.querySelector('.stCard:not(.off) .stInfo') || body.querySelector('.stInfo');
    const info = (card ? card.offsetHeight : 52) + 24; // the words, the card's padding and the gap under the picture
    const count = Math.max(1, body.querySelectorAll('.stCard:not(.off)').length); // offline pins are one short line each
    let best = null, smallest = null;
    for (let cols = 1; cols <= 12; cols++) {
      const w = (W - (cols - 1) * gap) / cols;
      if (cols > 1 && w < (thumbs ? 250 : 230)) break;
      // The picture may give up to a fifth of its height (it is cropped to fill, not squashed).
      const h = thumbs ? (w - 16) * 9 / 16 * 0.8 + info : info - 8;
      smallest = { cols, rows: 1, used: 0 };
      if (h > H) continue; // a card taller than the tile would lose most of its picture
      const rows = Math.max(1, Math.floor((H + gap) / (h + gap)));
      // As many cards in view as there are to show; with the same number in view, the bigger cards.
      const used = Math.min(count, cols * rows);
      if (!best || used > best.used) best = { cols, rows, used };
    }
    // No card with a picture fits and only one would show, squeezed (a short, narrow tile): list rows without pictures.
    const list = thumbs && !best && smallest && smallest.cols === 1 && count > 1;
    const pics = thumbs && !list;
    body.classList.toggle('stNoPics', list);
    if (list) {
      const rowH = info - 8, rows = Math.max(1, Math.floor((H + gap) / (rowH + gap)));
      const cols = Math.max(1, Math.min(Math.floor((W + gap) / (230 + gap)), Math.ceil(count / rows)));
      best = { cols, rows, used: 0 };
    }
    best = best || smallest;
    body.style.setProperty('--cols', best.cols);
    // With pictures, the rows share the height (the picture takes what the words leave); without, cards keep their size.
    // In the list (no pictures) the rows share the height too, so the last row is never cut at the bottom; the rest scroll.
    body.style.setProperty('--row', pics || list ? Math.floor((H - (best.rows - 1) * gap) / best.rows) + 'px' : 'auto');
  };
  // Measured on the next frame, not inside the observer: resizing the cards there would re-trigger it in the same frame.
  let frame = 0;
  const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); };
  if (typeof ResizeObserver === 'function') new ResizeObserver(later).observe(body);
  new MutationObserver(later).observe(body, { childList: true });
  fit();
}

// "Tue 19:00" (or "today 19:00") for a stream still to come.
function stWhen(ms) {
  const d = new Date(ms), days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  return (days === 0 ? 'today' : days === 1 ? 'tomorrow' : days < 7 ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' })) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// Everyone a tile counts as live: the pinned ones, most viewers first, then (when it asks for them) the rest you follow.
function stLiveNow(d, t) {
  const s = stData(d), pinned = (s.live || []).slice().sort((a, b) => b.viewers - a.viewers);
  return [...pinned, ...(t && t.follows ? (s.follows || []).filter((f) => !pinned.some((e) => e.p === f.p && e.name === f.name)) : [])];
}

// Who's live: the pinned streamers who are live, with thumbnail, title, game, viewers and time live.
TYPES.streamslive = {
  fields: [['label', 'Title', 'text'], ['show', 'Show', 'select', () => [['', 'Live streamers only'], ['all', 'Offline pinned streamers too']]],
    ['catchUp', 'Watch last stream, on offline Twitch channels', 'check', null, (t) => t.show === 'all'],
    ['follows', 'Everyone I follow on Twitch who is live, after the pinned ones (needs a Twitch sign-in from this version or later)', 'check'],
    ['noThumbs', 'Leave out thumbnails', 'check'], ['noVideos', 'Show new videos from pinned YouTube channels (last 2 days)', 'checkOff'], ['noShorts', 'Leave out YouTube Shorts', 'check'],
    ['noPopups', 'Pop-up when a pinned streamer goes live', 'checkOff'], ['noUploads', 'Pop-up when a pinned YouTube channel posts a new video', 'checkOff']],
  form: stPinForm,
  compact: { label: 'Who\'s live', icon: 'video', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d, t) => { const n = stLiveNow(d, t).length; return n ? n + ' live' : (stBlocked(d, t) || { short: 'Nobody live' }).short; } },
  build(t, node, spot) {
    const body = vScroll(h('div.stLive')), sub = h('span.sub');
    node.classList.add('stTile');
    node.append(h('div.top', null, icon('video'), h('b', null, t.label || 'Who\'s live'), sub), body);
    stFitCards(body, !t.noThumbs);
    let key = '';
    return (d) => {
      const s = stData(d), live = stLiveNow(d, t), off = t.show === 'all' ? s.off || [] : [];
      const vids = t.noVideos ? [] : (s.videos || []).filter((v) => Date.now() - v.at < 2 * 86400000 && !(t.noShorts && v.short)).sort((a, b) => b.at - a.at).slice(0, 8);
      setText(sub, live.length ? live.length + ' live' : '');
      // The soonest streams still to come, from the channels' own Twitch schedules.
      const coming = (s.off || []).filter((e) => e.next > Date.now()).sort((a, b) => a.next - b.next).slice(0, 3);
      const askAgain = t.follows && s.twitch && !(s.twitch.scopes || []).includes('user:read:follows'), blocked = stBlocked(d, t);
      const next = JSON.stringify([live, off, vids, coming, askAgain, stProblems(d), blocked, stPinned().length, Math.floor(Date.now() / 60000)]);
      if (next === key) return;
      key = next;
      const problems = [...stProblems(d), ...(askAgain ? [(s.twitch.signedIn ? 'Sign in to Twitch again' : 'Sign in to Twitch') + ' under Connections to see everyone you follow.'] : [])].map((p) => h('p.stProblem', null, p));
      // Nothing can be said yet (no sign-in or app, a failed check): why, and what to do, not "Nobody is live".
      if (blocked && (!stPinned().length && !t.follows || !live.length && !off.length && !vids.length)) return body.replaceChildren(stBlockedCard(blocked));
      const nobody = h('div.calEmpty', null, h('span.calMark', null, '🌙'), h('b', null, 'Nobody is live'), h('span.sub', null, 'Checked at ' + new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
        ...coming.map((e) => h('span.sub', null, 'Next: ' + (e.display || e.name) + ', ' + stWhen(e.next))),
        askAgain ? h('span.sub', null, (s.twitch.signedIn ? 'Sign in to Twitch again' : 'Sign in to Twitch') + ' to see everyone you follow.') : null,
        askAgain && typeof connSetupButton === 'function' ? connSetupButton('twitch', 'Sign in to Twitch') : null);
      if (!live.length && !off.length && !vids.length) return body.replaceChildren(nobody);
      const videoCards = vids.map((v) => h('div.stCard.stVideo', { onclick: () => stWatch(v) },
        t.noThumbs ? null : h('div.stThumb', null, h('img', { src: stPic(v.thumb), alt: '' }), h('span.stLiveTag.new', null, v.short ? 'SHORT' : 'NEW')),
        h('div.stInfo', null, stAvatar(v),
          h('div.stWords', null, h('b', null, v.display || v.name, ' ', h('span.stSite', { 'data-site': 'youtube' }, 'YouTube')), h('span.stTitle', null, v.title || ''), h('span.sub', null, stAgo(v.at))),
          h('button.round.stOut', { 'aria-label': 'Pop out', onclick: (ev) => { ev.stopPropagation(); stPopOut('youtube', v.name, v.video); } }, icon('open')))));
      body.replaceChildren(...problems, ...(live.length || off.length ? [] : [h('p.stProblem', null, 'Nobody is live right now.')]), ...live.map((e) => h('div.stCard', { onclick: () => stWatch(e) },
        t.noThumbs ? null : h('div.stThumb', null, e.thumb ? h('img', { src: stPic(e.thumb) + '&t=' + Math.floor(Date.now() / 240000), alt: '' }) : null,
          h('span.stLiveTag', null, 'LIVE'), h('span.stViewers', null, '👁 ' + stViewers(e.viewers))),
        h('div.stInfo', null, stAvatar(e),
          h('div.stWords', null, h('b', null, e.display || e.name, ' ', h('span.stSite', { 'data-site': e.p }, ST_SITES[e.p])), h('span.stTitle', null, e.title || ''),
            h('span.sub', null, [e.game, t.noThumbs ? stViewers(e.viewers) + ' watching' : '', stUptime(e.since)].filter(Boolean).join(' · '),
              // The viewer count is on the picture; when a short tile leaves the pictures out (stNoPics), it shows here.
              t.noThumbs ? null : h('span.stWatching', null, ' · ' + stViewers(e.viewers) + ' watching'))),
          h('button.round.stOut', { 'aria-label': 'Pop out', onclick: (ev) => { ev.stopPropagation(); stPopOut(e.p, e.name, e.video); } }, icon('open'))))),
      ...off.map((e) => h('div.stCard.off', { onclick: () => stPopOut(e.p, e.name) }, h('div.stInfo', null, stAvatar(e),
        h('div.stWords', null, h('b', null, e.display || e.name, ' ', h('span.stSite', { 'data-site': e.p }, ST_SITES[e.p])), h('span.sub', null, e.missing ? 'Channel not found' : e.next > Date.now() ? 'Next: ' + stWhen(e.next) + (e.nextTitle ? ' · ' + e.nextTitle : '') : 'Offline')),
        t.catchUp && e.p === 'twitch' && !e.missing ? stLastButton(e) : null,
        // Says what a tap does: the page opens in the PC's browser.
        e.missing ? null : h('span.stOut.stOpens', { 'aria-hidden': 'true' }, icon('open'))))),
      ...videoCards);
    };
  }
};

// Chat: Twitch and Kick channels, merged or a tab each, with a moderator view (streamsmod.js).
TYPES.streamschat = {
  fields: [['label', 'Title', 'text'], ['channels', 'Channels: twitch:name or kick:name, separated by commas (no site means Twitch)', 'text'],
    ['view', 'Several channels', 'select', () => [['', 'Merged into one list'], ['tabs', 'A tab per channel']]],
    ['mod', 'Moderator view: compact, with filters, AutoMod and the channel\'s mod tools', 'check'], ['font', 'Text size', 'select', () => ST_FONTS], ['times', 'Show the time of each message', 'check'],
    ['words', 'Alert words and names, separated by commas (your Twitch name is included when signed in)', 'text'], ...ST_CHAT_POPS.map(([k, l]) => [k, l, 'checkOff']),
    ['keep', 'Questions to answer: keep a message from its card, and show only messages with a question mark', 'check'],
    ['lines', 'Your ready messages, with | between them (a tap, then a second tap sends)', 'text'],
    ['newFollows', 'Your own channel: a line when someone follows', 'check'], ['polls', 'Your own channel: polls, in Mod tools (Twitch affiliates and partners)', 'check'],
    ['ads', 'Your own channel: when the next ad runs, with Snooze (Twitch affiliates and partners)', 'check']],
  compact: { label: 'Chat', icon: 'chat', when: (s) => s.w <= 3 && s.h <= 2, summary: (d, t) => stParse(t.channels).map((c) => c.name).join(', ') || 'No channels' },
  build(t, node, spot) {
    node.classList.add('stTile', 'stChatTile');
    const channels = stParse(t.channels), names = channels.map((c) => c.name).join(', '), sub = h('span.sub', null, names);
    // One Twitch channel on a wide tile: chat modes, Clip and Marker in the header (streamsmod.js), where the sign-in allows them.
    const tools = channels.length === 1 && channels[0].p === 'twitch' && spot.w >= 8 && typeof stHeadTools === 'function' ? stHeadTools(channels[0].name) : null;
    node.append(h('div.top', null, icon('chat'), h('b', null, t.label || 'Chat'), sub, tools && tools.node));
    const view = stChatView(t, { tools: spot.h >= 5, compact: spot.h < 8 });
    node.append(view.node);
    return (d) => {
      const s = stData(d), on = channels.length === 1 ? [...(s.live || []), ...(s.follows || [])].find((e) => e.p === channels[0].p && e.name === channels[0].name) : null;
      setText(sub, names + (on ? ' · ' + stViewers(on.viewers) + ' watching' + (on.since ? ' · ' + stUptime(on.since) : '') : ''));
      if (tools) tools.update(!!on);
      view.update();
    };
  }
};

// A player on the panel: one channel, or whichever pinned streamer is live (most viewers first). An automatic pick stays
// until that streamer goes offline or another face is tapped, so it never changes the stream someone is watching.
const stPicks = new Map(); // tile id -> 'site:name', until the panel reloads
const stPaused = new Map(); // the same, for a tile whose stream was paused: it stays so when the page is drawn again
const stOnPanel = () => !$('sheet').hidden && !!$('sheet').querySelector('iframe.stFrame'); // a stream is playing over the page
TYPES.streamsplayer = {
  fields: [['label', 'Title', 'text'], ['channel', 'Channel: twitch:name or kick:name (empty: the pinned streamer with the most viewers who is live)', 'text'],
    ['sound', 'Start with sound', 'check'], ['chat', 'Chat beside the video (tiles 12 or more wide)', 'check'], ['catchUp', 'While the chosen Twitch channel is offline: Watch last stream', 'check', null, (t) => (stParse(t.channel)[0] || {}).p === 'twitch'], ['noPopups', 'Pop-up when a pinned streamer goes live', 'checkOff']],
  build(t, node, spot) {
    node.classList.add('stTile', 'stPlayerTile');
    const box = h('div.stPlayerBox'), side = h('div.stPlayerChat', { hidden: true }), bar = h('div.stPlayerBar'), faces = h('div.stSwitch.hStrip');
    node.classList.toggle('stSnug', !!spot && spot.w < 12);
    const wide = !!spot && spot.w >= 12, roomy = !!spot && spot.w >= 8;
    node.append(h('div.stPlayerMain', null, box, side), bar);
    let showing = null, controls = null, faceKey = '', chatView = null, chatKey = '', anyway = '', away = false, blocked = null, pick = null; // null, so the first draw always happens (an empty pick is '')
    const idOf = (e) => e.p + ':' + e.name;
    const choose = (e) => { stPicks.set(t.id, idOf(e)); update(); };
    const live = () => (stData().live || []).slice().sort((x, y) => y.viewers - x.viewers);
    const pickSheet = () => openSheet('Live now', async () => live().map((e) => ({ title: e.display || e.name, sub: [ST_SITES[e.p], e.game, stViewers(e.viewers) + ' watching'].filter(Boolean).join(' · '), icon: 'video', active: !!pick && idOf(pick) === idOf(e), tap: () => choose(e) })));
    // The chat beside the video: ours for Twitch and Kick, YouTube's own for its live streams.
    const drawChat = () => {
      const on = wide && !!t.chat && !!pick && (pick.p !== 'youtube' || !!pick.video), key = on ? idOf(pick) + (pick.video || '') : '';
      if (key === chatKey) return;
      chatKey = key;
      if (chatView) { chatView.stop(); chatView = null; }
      side.hidden = !on;
      if (!on) return side.replaceChildren();
      if (pick.p === 'youtube') return side.replaceChildren(stFrame(stPlayerSrc('youtube', pick.name, { only: true, video: pick.video })));
      chatView = stChatView({ id: 'player-' + t.id, channels: idOf(pick), font: '' }, { tools: spot.h >= 5, compact: true, own: true });
      side.replaceChildren(chatView.node);
    };
    const say = (title, text, ...buttons) => h('div.stCannot', null, h('b', null, title), text ? h('span.sub', null, text) : null, buttons.length ? h('div.stFailButtons', null, ...buttons.filter(Boolean)) : null);
    const button = (ic, word, tap, quiet) => h('button.pill' + (quiet ? '.quiet' : ''), { onclick: tap }, icon(ic), h('span', null, word));
    const draw = (offline) => {
      if (controls) { controls.forget(); controls = null; }
      away = false;
      if (!pick && blocked) { box.replaceChildren(stBlockedCard(blocked)); bar.replaceChildren(); return; }
      if (!pick) { box.replaceChildren(h('div.calEmpty', null, h('span.calMark', null, '🌙'), h('b', null, 'Nobody is live'), h('span.sub', null, 'Your pinned streamers show here when they go live.'))); bar.replaceChildren(); return; }
      const p = pick, name = p.display || p.name;
      const out = h('button.round', { 'aria-label': 'Pop out', onclick: () => stPopOut(p.p, p.name, p.video) }, icon('open'));
      const big = h('button.round', { 'aria-label': 'Full panel', onclick: () => { stWatch(p); if (box.querySelector('iframe') && stOnPanel()) elsewhere(); } }, icon('full'));
      const site = h('span.stSite', { 'data-site': p.p }, ST_SITES[p.p]);
      // With an automatic pick the name opens the list of who is live, for tiles too narrow for the faces.
      const title = fixed ? h('b', null, name) : h('button.stWho', { 'aria-label': name + '. Tap to switch streamer', onclick: pickSheet }, h('b', null, name));
      const chat = wide && (p.p !== 'youtube' || p.video) ? h('button.round' + (t.chat ? '.on' : ''), { 'aria-label': 'Chat beside the video', onclick: () => { t.chat = !t.chat || undefined; save(); chat.classList.toggle('on', !!t.chat); drawChat(); } }, icon('chat')) : null;
      const fill = (...more) => bar.replaceChildren(...[title, site, roomy && !fixed ? faces : h('span.stGrow'), ...more, chat, out].filter(Boolean));
      if (offline) { // a pinned channel known to be offline: no player to load for it
        box.replaceChildren(say(name + ' is offline', p.next > Date.now() ? 'Next stream: ' + stWhen(p.next) + '.' : 'It plays here when the stream starts.', t.catchUp && p.p === 'twitch' ? stLastButton(p) : null, button('play', 'Load anyway', () => { anyway = idOf(p); update(); }, true)));
        return fill();
      }
      if (stNeedsSignIn(p)) {
        box.replaceChildren(say(name + ' is an 18+ stream', 'Twitch asks you to sign in to watch it, and the panel itself cannot sign in. The signed-in window keeps yours.', button('person', 'Watch in the signed-in window', () => stSignedIn(p.p, p.name))));
        return fill();
      }
      if (!stCanEmbed(p.p)) {
        box.replaceChildren(say(name, 'Twitch plays here only when the panel runs in its own window, not in iCUE.', button('open', 'Pop out', () => stPopOut(p.p, p.name))));
        return fill();
      }
      const clear = () => { if (controls) controls.forget(); controls = null; };
      // Over the page now: one player is enough. It plays here again when that closes (see below).
      const elsewhere = () => { clear(); away = true; box.replaceChildren(say(name, 'Playing over the panel.')); fill(big); };
      const rest = () => { clear(); box.replaceChildren(say(name, 'Paused. Play carries on from the live moment.', button('play', 'Play', () => { stPaused.delete(t.id); load(!t.sound); }))); fill(big); };
      const load = (muted) => {
        if (controls) controls.forget();
        const frame = stFrame(stPlayerSrc(p.p, p.name, { muted, video: p.video }));
        // The player page's own message runs past the frame's edges on a small tile; show it here instead, wrapped to fit.
        const failed = (text) => {
          if (box.querySelector('.stPlayerProblem')) return;
          box.append(h('div.stPlayerProblem', null, h('span.sub', null, text), button('restart', 'Try again', () => load(muted))));
        };
        controls = stControls(p.p, frame, muted, failed);
        box.replaceChildren(frame);
        controls.listen();
        // Pause takes the player off the page, so it uses no internet or graphics; Play picks the stream up live.
        const pause = h('button.round', { 'aria-label': 'Pause', onclick: () => { stPaused.set(t.id, idOf(p)); rest(); } }, icon('pause'));
        fill(pause, ...controls.nodes, speakerButton('streams', true), big);
      };
      if (stPaused.get(t.id) === idOf(p)) return rest();
      stPaused.delete(t.id);
      if (stOnPanel() && !box.closest('#sheet')) return elsewhere();
      load(!t.sound);
    };
    let fixed = null;
    return (d) => {
      const s = stData(d), list = live();
      fixed = stParse(t.channel)[0] || null;
      const known = fixed && [...(s.live || []), ...(s.off || [])].find((e) => idOf(e) === idOf(fixed)), offline = !!fixed && (s.off || []).some((e) => idOf(e) === idOf(fixed) && !e.missing) && anyway !== idOf(fixed);
      pick = fixed ? { ...(known || {}), ...fixed } : list.find((e) => idOf(e) === stPicks.get(t.id)) || list[0] || null;
      if (!fixed && pick) stPicks.set(t.id, idOf(pick)); // stays with this one
      const want = pick ? idOf(pick) + (offline ? ' offline' : '') : JSON.stringify(blocked = stBlocked(d));
      if (want !== showing || (away && !stOnPanel())) { showing = want; draw(offline); }
      drawChat();
      if (chatView) chatView.update();
      const key = fixed || !roomy ? '' : JSON.stringify([list.map((e) => [e.p, e.name, e.avatar]), want]);
      if (key !== faceKey) {
        faceKey = key;
        faces.replaceChildren(...(list.length > 1 && key ? list.map((e) => h('button.stFace' + (pick && idOf(e) === idOf(pick) ? '.on' : ''), { 'aria-label': 'Watch ' + (e.display || e.name), onclick: () => choose(e) }, stAvatar(e))) : []));
      }
    };
  }
};

/* ---------- Add ---------- */

CATALOG_GROUPS.push(['Streaming', 'Twitch, Kick and YouTube: who is live among your pinned streamers, new YouTube videos, chat, and watching on the panel or in your browser. Live checks are set up under Connections']);
CATALOG.push(
  ['Streaming', 'Who\'s live', 'video', { type: 'streamslive', w: 8, h: 5 }],
  ['Streaming', 'Chat', 'chat', { type: 'streamschat', w: 6, h: 6 }],
  // The same Chat tile with the moderator view on (filters, AutoMod, mod tools), so moderation is easy to find in Add.
  ['Streaming', 'Chat moderation', 'shield', { type: 'streamschat', w: 6, h: 6, mod: true, label: 'Mod chat' }],
  ['Streaming', 'Stream player', 'play', { type: 'streamsplayer', w: 8, h: 5 }]);
// What a layout pack may carry (tiles.js): never channels, words or the pinned list, which are the person's own.
Object.assign(TILE_SHARE, { streamslive: ['show', 'follows', 'catchUp', 'noThumbs', 'noVideos', 'noShorts', 'noPopups', 'noUploads'], streamschat: ['view', 'mod', 'font', 'times', 'noMention', 'noFirst', 'noRaid', 'noSub', 'noAutomod', 'keep', 'newFollows', 'polls', 'ads'], streamsplayer: ['sound', 'chat', 'noPopups', 'catchUp'] });

/* ---------- Top bar part (bar.js): how many are live, with their pictures ---------- */

barPart('streams', { label: 'Live streamers', group: 'Streaming', icon: 'video', cells: 3,
  fields: [['always', 'Show when nobody is live', 'check'], ['ads', 'When your own channel\'s next ad runs (Twitch affiliates and partners)', 'check'], ['noPopups', 'Pop-up when a pinned streamer goes live', 'checkOff'],
    ['noUploads', 'Pop-up when a pinned YouTube channel posts a new video', 'checkOff']],
  render(node, part) {
    const faces = h('span.stFaces'), text = h('span.bpText'), dot = h('span.bpDot.bad.obsPulse');
    node.append(dot, faces, text);
    let key = '';
    return (d) => {
      const live = (stData(d).live || []).slice().sort((a, b) => b.viewers - a.viewers);
      const ad = part.ads && typeof stAdWords === 'function' ? stAdWords() : '';
      node.hidden = !live.length && !ad && !(part.always && stPinned().length);
      dot.hidden = !live.length;
      setText(text, [live.length ? live.length + ' live' : ad ? '' : 'Nobody live', ad].filter(Boolean).join(' · '));
      const next = live.slice(0, 3).map((e) => e.p + e.name + e.avatar).join();
      if (next !== key) { key = next; faces.replaceChildren(...live.slice(0, 3).map((e) => stAvatar(e, '.small'))); }
    };
  },
  tap: (x) => openTileSheet({ ...x, id: 'bar-' + x.id, type: 'streamslive', show: '' }, 'Who\'s live') });

/* ---------- Connections (editor) ---------- */

function streamsCard() {
  const s = stData(), tw = s.twitch || {}, k = s.kick || {};
  const redraw = () => setTimeout(() => { if (typeof drawer === 'function' && drawer) drawer(); }, 800);
  // While a Twitch code is showing, keep the card fresh until the sign-in finishes.
  if (tw.code && !streamsCard.timer) streamsCard.timer = setInterval(() => { const n = stData().twitch || {}; if (!n.code) { clearInterval(streamsCard.timer); streamsCard.timer = 0; redraw(); } }, 2000);
  const clientId = h('input', { type: 'text', placeholder: tw.clientId ? 'Client ID saved (paste to change)' : 'Client ID', 'aria-label': 'Twitch Client ID', autocomplete: 'off' });
  const tools = h('input', { type: 'checkbox', checked: !!tw.tools });
  const twitchBox = h('div.card', null, h('b', null, 'Twitch' + (tw.signedIn ? ': signed in as ' + (tw.name || tw.login) : '')),
    tw.builtIn ? null : h('ol', null,
      h('li', null, 'Open ', h('a', { href: 'https://dev.twitch.tv/console/apps/create', target: '_blank', rel: 'noreferrer' }, 'Twitch\'s developer console'), ' (it needs two-factor sign-in on your account) and register an application. Any name; OAuth Redirect URL: http://localhost; Category: Application Integration; Client Type: Public.'),
      h('li', null, 'Copy its Client ID into the box below and press Save. A Client ID is not a secret; there is no secret to copy.')),
    tw.builtIn ? null : h('div.step', null, clientId, h('button', { onclick: async () => { if (await act('streams', 'twitchClient', { id: clientId.value }) !== undefined) { toast('Twitch Client ID saved.'); redraw(); } } }, 'Save')),
    tw.code ? h('p.stCode', null, 'On twitch.tv/activate (open in your browser), sign in and enter ', h('b', null, tw.code), '.') : null,
    h('label.field.check', null, h('span', null, 'Chat tools: sending messages, and moderating where you are the broadcaster or a moderator (delete, timeouts, bans, warnings, chat modes, AutoMod, unban requests, shoutouts, raids), clips and stream markers'), tools),
    h('div.step', null,
      h('button', { disabled: !tw.clientId, onclick: async () => { if (await act('streams', 'twitchSignIn', { tools: tools.checked }) !== undefined) { toast('Twitch opened in your browser. Enter the code shown here.'); redraw(); } } }, tw.signedIn ? 'Sign in again' : 'Sign in to Twitch'),
      tw.signedIn ? h('button.quiet', { onclick: async () => { await act('streams', 'twitchSignOut'); redraw(); } }, 'Sign out') : null),
    tw.codeProblem ? h('p', null, tw.codeProblem) : tw.problem && tw.signedIn ? h('p', null, tw.problem) : null,
    tw.signedIn && tw.tools && !(tw.scopes || []).includes('moderator:manage:chat_settings') ? h('p', null, 'This sign-in is from before the moderation tools: press Sign in again (chat tools ticked) to add them.') : null,
    tw.signedIn && !(tw.scopes || []).includes('user:read:follows') ? h('p', null, 'To see everyone you follow who is live' + (tw.tools ? ', and to make clips and stream markers' : '') + ', press Sign in again once.') : null,
    h('p', null, 'You sign in on twitch.tv itself; this app never sees your password. Signing in lets it see which pinned streamers are live (every 90 seconds). Chat reads without any sign-in.'));
  const kickId = h('input', { type: 'text', placeholder: k.app ? 'Client ID saved (paste to change)' : 'Client ID', 'aria-label': 'Kick Client ID', autocomplete: 'off' });
  const kickSecret = h('input', { type: 'password', placeholder: k.app ? 'Secret saved' : 'Client Secret', 'aria-label': 'Kick Client Secret', autocomplete: 'off' });
  const kickBox = h('div.card', null, h('b', null, 'Kick' + (k.app ? ': connected' : '') + (k.signedIn ? ', signed in' + (k.login ? ' as ' + k.login : '') : '')),
    h('ol', null,
      h('li', null, 'On kick.com open Settings, then ', h('a', { href: 'https://kick.com/settings/developer', target: '_blank', rel: 'noreferrer' }, 'Developer'), ' (it needs two-factor sign-in), and create an app. Redirect URL: ', h('code', null, k.redirect || 'http://localhost:47820/auth/kick'), '. Tick the scopes "Read user information", "Write to chat" and both moderation scopes (bans, and chat messages) for the mod tools.'),
      h('li', null, 'Copy its Client ID and Client Secret into the boxes below and press Save.')),
    h('div.step', null, kickId, kickSecret, h('button', { onclick: async () => { if (await act('streams', 'kickApp', { id: kickId.value, secret: kickSecret.value }) !== undefined) { toast('Kick app saved.'); redraw(); } } }, 'Save'),
      k.app ? h('button.quiet', { onclick: async () => { await act('streams', 'kickApp', { id: '', secret: '' }); redraw(); } }, 'Forget') : null),
    k.app ? h('div.step', null, h('button', { onclick: async () => { if (await act('streams', 'kickSignIn') !== undefined) toast('Kick opened in your browser. Allow it there.'); } }, k.signedIn ? 'Sign in again' : 'Sign in to send chat messages (optional)'),
      k.signedIn ? h('button.quiet', { onclick: async () => { await act('streams', 'kickSignOut'); redraw(); } }, 'Sign out') : null) : null,
    k.problem && k.app ? h('p', null, k.problem) : null,
    k.signedIn && !(k.scopes || []).includes('moderation:ban') ? h('p', null, 'This sign-in has no moderation: tick the moderation scopes on your Kick app, then press Sign in again.') : null,
    h('p', null, 'Kick needs your own app for its official API (every Kick sign-in needs an app secret, which a shared app cannot hide). The id and secret stay on this PC, encrypted for your Windows account. Kick chat is read from Kick\'s own chat connection, which Kick\'s terms do not allow; moderating uses Kick\'s official API.'));
  const y = s.youtube || {};
  const ytKey = h('input', { type: 'password', placeholder: y.key ? 'Key saved (paste to change)' : 'API key', 'aria-label': 'YouTube API key', autocomplete: 'off' });
  const ytBox = h('div.card', null, h('b', null, 'YouTube' + (y.key ? ': API key saved' : '')),
    h('p', null, 'New videos need no setup: each pinned channel\'s public feed is read every 10 minutes. To see when a channel goes live, and to pin channels by @handle, add your own free YouTube Data API key:'),
    h('ol', null,
      h('li', null, 'In the ', h('a', { href: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', target: '_blank', rel: 'noreferrer' }, 'Google Cloud console'), ', create a project and enable the YouTube Data API v3.'),
      h('li', null, 'Under Credentials, create an API key and restrict it to the YouTube Data API v3.'),
      h('li', null, 'Paste it below and press Save. A live check costs about 1 of the 10,000 free daily units, every 90 seconds.')),
    h('div.step', null, ytKey, h('button', { onclick: async () => { if (await act('streams', 'youtubeKey', { key: ytKey.value }) !== undefined) { toast('YouTube API key saved.'); redraw(); } } }, 'Save'),
      y.key ? h('button.quiet', { onclick: async () => { await act('streams', 'youtubeKey', { key: '' }); redraw(); } }, 'Forget') : null),
    h('p', null, 'The key stays on this PC, encrypted for your Windows account.'));
  const web = s.web || {};
  const webBox = h('div.card', null, h('b', null, 'Signed-in window' + (web.open ? ': open' : '')),
    h('p', null, 'The panel itself cannot sign in to these sites, so 18+ streams (Twitch asks you to sign in for them) open in a window of their own over the panel instead. Sign in there once, yourself; it stays signed in. Each stream\'s player also has a Signed in button for any stream that asks you to sign in.'),
    web.edge === false ? h('p', null, 'It needs Microsoft Edge, which is not installed.') : h('div.step', null,
      h('button', { onclick: () => stSignedIn('twitch', 'login') }, 'Sign in to Twitch'),
      h('button', { onclick: async () => { if (await act('streams', 'webOpen', { url: 'https://kick.com/' }) !== undefined) toast('Kick opened in the signed-in window.'); } }, 'Open Kick'),
      h('button', { onclick: async () => { if (await act('streams', 'webOpen', { url: 'https://www.youtube.com/' }) !== undefined) toast('YouTube opened in the signed-in window.'); } }, 'Open YouTube'),
      web.open ? h('button.quiet', { onclick: async () => { await act('streams', 'webClose'); redraw(); } }, 'Close it') : null,
      web.used ? h('button.quiet', { onclick: async () => { const said = await act('streams', 'webForget'); if (said) toast(said); redraw(); } }, 'Sign out and forget') : null),
    h('p', null, 'Its sign-ins live only in its own folder on this PC (data\\streams-web). The app never reads them, and they never go into diagnostics, layout packs or backups. Sign out and forget deletes the folder.'));
  const pins = h('div.card', null, h('b', null, 'Pinned streamers and channels'));
  stPinForm(null, pins);
  pins.append(h('label.field.check', null, h('span', null, 'Start streams muted when watching on the panel'),
    h('input', { type: 'checkbox', checked: !!(S.config.streams && S.config.streams.startMuted), onchange: (e) => { stCfg().startMuted = e.target.checked || undefined; save(); } })));
  return h('div', null, twitchBox, kickBox, ytBox, webBox, pins);
}

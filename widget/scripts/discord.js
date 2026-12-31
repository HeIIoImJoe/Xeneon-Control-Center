// Discord: the voice tile with chat tabs, browsing and pinning channels, the soundboard, and notification pop-ups.

const dc = () => S.data.discord || {};
const dcLive = () => dc().status === 'connected';
const dcCan = (what) => !!(dc().can && dc().can[what]);
const DC_RECONNECT = 'Press Connect again in the editor (Connections, Discord) and allow the new permissions in Discord.';
const dcViews = {}; // tile id -> 'voice' or the id of the chat it shows; kept while the tile is rebuilt
const dcNames = {}; // channel id -> name, for chats opened from a list
const dcLastChat = {}; // tile id -> the chat last shown, kept beside the call when the tile shows both

// Asks the companion without a message on screen when it fails.
async function dcAsk(action, args) {
  try { return (await api('do', { service: 'discord', action, args: args || {} })).result; } catch (e) { return null; }
}

const dcTime = (at) => {
  const d = new Date(at);
  if (isNaN(d)) return '';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + time;
};

// The companion keeps a few chats open, one for each tile that shows one (companion\Discord.cs).
const dcChat = (x, id) => (x.chat && x.chat.id === id ? x.chat : (x.chats || []).find((c) => c.id === id)) || null;
// Which chats are on screen, by tile, and when each was last drawn. The companion hears that and every tile's pinned
// chats together, when they change and now and then (it forgets on restart): it counts new messages in the pinned ones
// nobody is looking at.
const dcShown = new Map(); // tile id -> { channel, at }
let dcTold = '', dcToldAt = 0;
function dcTell() {
  if (!dcLive()) { dcTold = ''; return; }
  const now = Date.now(), tiles = tilesOfType('discord');
  for (const [id, x] of dcShown) if (now - x.at > 4000) dcShown.delete(id);
  const channels = [...new Set(tiles.flatMap((t) => (t.pins || []).filter((p) => !p.voice).map((p) => p.id)))];
  const looking = [...new Set([...dcShown.values()].map((x) => x.channel).filter(Boolean))], voice = [...new Set(tiles.flatMap((t) => (t.watchVoice || []).map((p) => p.id)))].slice(0, 5);
  const words = [...new Set(tiles.flatMap((t) => String(t.words || '').split(',').map((w) => w.trim().toLowerCase()).filter((w) => w.length > 1)))].slice(0, 10), log = tiles.some((t) => t.callLog);
  const more = { ...(voice.length ? { voice } : {}), ...(words.length ? { words } : {}), ...(log ? { log } : {}) }, told = JSON.stringify([channels, looking, more]);
  if (!tiles.length && !dcShown.size && !dcTold) return; // no Discord here: another screen's pins stay as they are
  if (told === dcTold && !(dcShown.size && now - dcToldAt > 60000)) return;
  dcTold = told; dcToldAt = now;
  dcAsk('pins', { channels, looking, ...more });
}

// A pop-out and the editor have no say in the pins, but someone may be reading a chat there: each tells of its own, at
// once when that changes and every minute while it shows one. The companion takes one that went silent as gone.
const dcScreen = () => (popout ? 'popout:' + popout : !inWidget ? 'editor' : standalone && !slotIsReal() ? 'window' : '');
let dcReadTold = '[]', dcReadAt = 0;
function dcLooking(screen) {
  if (!dcLive()) { dcReadTold = '[]'; return; }
  const now = Date.now();
  for (const [id, x] of dcShown) if (now - x.at > 4000) dcShown.delete(id);
  const looking = document.hidden ? [] : [...new Set([...dcShown.values()].map((x) => x.channel).filter(Boolean))], told = JSON.stringify(looking);
  if (told === dcReadTold && (!looking.length || now - dcReadAt < 60000)) return;
  dcReadTold = told; dcReadAt = now;
  dcAsk('looking', { screen, looking });
}

function dcOpenChat(t, channel, name) {
  if (name) dcNames[channel] = name;
  if (!dcCan('chat')) return toast(DC_RECONNECT);
  if (t) { dcViews[t.id] = channel; update(); }
  act('discord', 'chat', { channel });
}

// Whether any Discord tile on this panel asks for something (its switches are shared by the pop-ups they turn on).
const dcAny = (key) => tilesOfType('discord').some((t) => t[key]);
const dcWatched = (t, id) => (t.watchVoice || []).some((p) => p.id === id);

function dcSave(t, change) { change(); save(); update(); }
const dcPinned = (t, id) => (t.pins || []).some((p) => p.id === id);

// Servers you use often, kept at the top of every server list. Shared by all Discord tiles and menus.
const dcServerPins = () => S.config.dcServers || [];
const dcServerPinned = (id) => dcServerPins().includes(id);
function dcToggleServer(s) {
  const pins = dcServerPins(), on = !pins.includes(s.id);
  S.config.dcServers = on ? [...pins, s.id] : pins.filter((id) => id !== s.id);
  save();
  layout(); // redraws server rails and lists shown in tiles
  toast(on ? s.name + ' is pinned to the top.' : s.name + ' is no longer pinned.');
}
// Pinned servers first, in the order they were pinned, then the rest in Discord's order.
const dcSortServers = (list) => {
  const pins = dcServerPins();
  return [...list.filter((s) => pins.includes(s.id)).sort((a, b) => pins.indexOf(a.id) - pins.indexOf(b.id)), ...list.filter((s) => !pins.includes(s.id))];
};

/* ---------- Browsing servers and channels ---------- */

function dcBrowse(t) {
  openSheet('Discord', async () => {
    const all = (await act('discord', 'servers')) || [];
    const row = (s) => ({ title: s.name, sub: dcServerPinned(s.id) ? 'Pinned' : '', img: s.icon, icon: 'chat', stay: true, tap: () => dcServer(t, s) });
    const pinned = dcSortServers(all).filter((s) => dcServerPinned(s.id)), rest = all.filter((s) => !dcServerPinned(s.id));
    return [
      { title: 'Direct messages', sub: dcDms().length ? dcDms().length + ' recent' : 'Appear as messages arrive', icon: 'person', stay: true, tap: () => dcDmSheet(t) },
      ...(pinned.length ? [{ heading: 'Pinned servers', note: 'Tap one to see its channels' }, ...pinned.map(row)] : []),
      { heading: pinned.length ? 'All servers' : 'Servers', note: pinned.length ? '' : 'Tap one to see its channels. Pin the ones you use often to keep them here at the top' },
      ...rest.map(row)
    ];
  });
}

function dcServer(t, s) {
  const here = dc().channel && dc().channel.id;
  openSheet(s.name, async () => {
    const list = (await act('discord', 'channels', { server: s.id })) || [];
    const tag = (c) => [here === c.id ? 'You are here' : '', t && dcPinned(t, c.id) ? 'Pinned' : '', t && (t.defVoice === c.id || t.defChat === c.id) ? 'Default' : ''].filter(Boolean).join(', ');
    return [
      dcServerPinned(s.id)
        ? { title: 'Unpin this server', sub: 'Pinned to the top of your server lists', icon: 'remove', tap: () => { dcToggleServer(s); dcBrowse(t); } }
        : { title: 'Pin this server', sub: 'Keeps it at the top of your server lists', icon: 'pin', tap: () => { dcToggleServer(s); dcBrowse(t); } },
      { heading: 'Voice channels', note: 'Tap one to join it' },
      // Joining keeps this server's list open, with the new channel lit.
      ...list.filter((c) => c.voice).map((c) => ({ title: c.name, sub: tag(c), icon: 'speaker', active: here === c.id, stay: true, choice: 'voice', tap: () => act('discord', 'join', { channel: c.id }) })),
      { heading: 'Text channels', note: t ? 'Tap one to read it here' : 'Tap one to open it in Discord' },
      ...list.filter((c) => !c.voice).map((c) => ({ title: c.name, sub: tag(c), icon: 'chat', stay: true, tap: () => { closeSheet(); if (t) dcOpenChat(t, c.id, c.name); else act('discord', 'open', { channel: c.id, guild: s.id }); } })),
      ...(t ? [{ heading: 'Tabs and defaults', note: 'Discord does not share its categories with other apps' },
        { title: 'Pin channels or set defaults', sub: 'Choose from this server', icon: 'pin', stay: true, tap: () => dcPinSheet(t, s, list) }] : [])
    ];
  }, true);
}

function dcDmSheet(t) {
  openSheet('Direct messages', async () => [
    { heading: 'Recent', note: DC_DM_NOTE },
    ...dcDms().map((d) => ({ title: d.name || 'Direct message', sub: [d.group ? 'Group chat' : '', t && dcPinned(t, d.id) ? 'Pinned' : ''].filter(Boolean).join(', '), img: d.icon, icon: d.group ? 'people' : 'person', stay: true,
      tap: () => dcDmOptions(t, d) }))
  ], true);
}

function dcDmOptions(t, d) {
  const name = d.name || 'Direct message';
  openSheet(name, async () => [
    ...(t ? [{ title: 'Read it here', icon: 'chat', tap: () => { closeSheet(); dcOpenChat(t, d.id, name); } }] : []),
    { title: 'Open in Discord', icon: 'link', tap: () => act('discord', 'open', { channel: d.id }) },
    { title: 'Call', sub: d.group ? 'Starts or joins the group call' : 'Starts or joins a call with ' + name, icon: 'call', tap: () => act('discord', 'join', { channel: d.id }) },
    ...(t ? [dcPinned(t, d.id)
      ? { title: 'Remove the tab', icon: 'remove', tap: () => dcSave(t, () => { t.pins = t.pins.filter((p) => p.id !== d.id); }) }
      : { title: 'Pin as a tab', sub: 'Shows new messages on the tab', icon: 'pin', tap: () => dcSave(t, () => { t.pins = [...(t.pins || []), { id: d.id, name, guild: '@me', voice: false }]; }) }] : []),
    { title: 'Remove from this list', sub: 'It comes back when a new message arrives', icon: 'trash', tap: () => act('discord', 'forgetDm', { channel: d.id }) }
  ], true);
}

function dcPinSheet(t, s, list) {
  openSheet('Pin from ' + s.name, async () => [
    { heading: 'Voice channels', note: 'Tap one for its options' },
    ...list.filter((c) => c.voice).map((c) => ({ title: c.name, sub: [dcPinned(t, c.id) ? 'Pinned' : '', t.defVoice === c.id ? 'Default voice' : ''].filter(Boolean).join(', '), icon: 'speaker', stay: true, tap: () => dcChannelOptions(t, s, c) })),
    { heading: 'Text channels', note: 'Tap one for its options' },
    ...list.filter((c) => !c.voice).map((c) => ({ title: c.name, sub: [dcPinned(t, c.id) ? 'Pinned' : '', t.defChat === c.id ? 'Opens on load' : ''].filter(Boolean).join(', '), icon: 'chat', stay: true, tap: () => dcChannelOptions(t, s, c) }))
  ], true);
}

function dcChannelOptions(t, s, c) {
  const pin = { id: c.id, name: c.name, guild: s.id, voice: c.voice };
  const def = c.voice ? 'defVoice' : 'defChat';
  openSheet(c.name, async () => [
    { heading: s.name, note: c.voice ? 'Voice channel' : 'Text channel' },
    dcPinned(t, c.id)
      ? { title: 'Remove the tab', icon: 'remove', tap: () => dcSave(t, () => { t.pins = t.pins.filter((p) => p.id !== c.id); }) }
      : { title: 'Pin as a tab', sub: c.voice ? 'Tap the tab to join it' : 'Shows new messages on the tab', icon: 'pin', tap: () => dcSave(t, () => { t.pins = [...(t.pins || []), pin]; }) },
    t[def] === c.id
      ? { title: c.voice ? 'Stop using as the default' : 'Stop opening on load', icon: 'remove', tap: () => dcSave(t, () => { delete t[def]; delete t[def + 'Name']; }) }
      : { title: c.voice ? 'Make the default voice channel' : 'Open this chat on load', sub: c.voice ? 'Shown while you are not in voice' : 'The tile starts on this chat', icon: 'star', tap: () => dcSave(t, () => { t[def] = c.id; t[def + 'Name'] = c.name; }) }
    , c.voice && (dcWatched(t, c.id)
      ? { title: 'Stop telling me when someone joins', icon: 'remove', tap: () => dcSave(t, () => { t.watchVoice = t.watchVoice.filter((p) => p.id !== c.id); if (!t.watchVoice.length) delete t.watchVoice; }) }
      : { title: 'Tell me when someone joins', sub: 'A pop-up when the empty channel gets company. Five channels at most', icon: 'bell', tap: () => {
        if ((t.watchVoice || []).length >= 5) return toast('Five channels at most. Take one off first.');
        dcSave(t, () => { t.watchVoice = [...(t.watchVoice || []), { id: c.id, name: c.name, guild: s.id }]; });
        toast('You will be told when someone joins ' + c.name + '.');
      } })
  ].filter(Boolean), true);
}

menus.discord = ['Discord', 'call', () => dcBrowse(null)];

/* ---------- Missed notifications ---------- */

// The PC app keeps Discord's last 10 notifications. Missed: newer than the last look at the list, on this screen.
let dcLooked = Number(localStorage.getItem('cc-dc-notes-seen')) || Date.now();
const dcMissed = () => (dc().notes || []).filter((n) => n.at > dcLooked);
function dcLook(at) { dcLooked = Math.max(dcLooked, at); try { localStorage.setItem('cc-dc-notes-seen', dcLooked); } catch (e) { /* no storage: only until a reload */ } update(); }
const dcCount = (n) => (n >= 10 ? '10+' : String(n));
// A notification's conversation on the panel, over the page: Discord stays where it is on the PC, so a game keeps the front.
function dcReadHere(n) {
  if (!dcCan('chat')) return toast(DC_RECONNECT);
  const t = { ...(tilesOfType('discord')[0] || {}), type: 'discord', id: 'read-' + n.channel, label: '', layout: 'tabs' };
  dcViews[t.id] = n.channel;
  act('discord', 'chat', { channel: n.channel });
  openTileSheet(t, n.title || 'Discord');
}
async function dcMissedSheet() {
  const list = [...(dc().notes || [])].sort((a, b) => b.at - a.at), from = dcLooked;
  dcLook(Date.now());
  await openSheet('Discord notifications', async () => (list.length ? [
    { heading: 'The last ' + (list.length === 1 ? 'one' : list.length), note: 'Tap one to open it in Discord on your PC' },
    ...list.map((n) => ({ title: n.title || n.author || 'Discord', sub: (n.at > from ? 'New, ' : '') + dcTime(n.at) + (n.body ? ': ' + n.body : ''), icon: 'chat', img: n.icon || undefined, active: n.at > from, tap: () => act('discord', 'open', { channel: n.channel }) }))
  ] : [{ heading: 'Nothing yet', note: 'New messages that Discord notifies you about show here' }]));
  if (dcCan('chat')) [...$('sheet').querySelectorAll('.rows .row')].slice(0, list.length).forEach((row, i) => { if (list[i].channel) row.append(h('span.dcRead', { onclick: (e) => { e.stopPropagation(); closeSheet(); dcReadHere(list[i]); } }, 'Read here')); });
}

/* ---------- Choosing what to share ---------- */

// Straight to the game that was last in front, full screen. If it cannot be shared, the list of open apps comes up.
async function dcShareGame() {
  const g = dc().game;
  if (!g) return dcSharePicker();
  toast('Asking Discord to share ' + g.name + '...');
  const r = await act('discord', 'share', { pid: g.pid });
  if (r === undefined) dcSharePicker();
  else if (r === 'picker') toast('Discord did not start ' + g.name + ' by itself. Pick it in Discord on your PC.');
}

function dcSharePicker() {
  if (!dc().channel) return toast('Join a voice channel first.');
  openSheet('Share your screen', async () => {
    const g = dc().game, rest = ((await act('discord', 'windows')) || []).filter((w) => !g || w.pid !== g.pid);
    const apps = [...rest.filter((w) => w.game), ...rest.filter((w) => !w.game)]; // games first
    return [
      ...(g ? [{ heading: 'Your game' }, { title: 'Share ' + g.name, sub: 'It goes live straight away if Discord knows this game', icon: 'game', tap: dcShareGame }] : []),
      ...(apps.length ? [{ heading: 'Open apps', note: 'Games go live straight away; for other apps Discord asks you to pick the window on your PC' }] : []),
      ...apps.map((w) => ({ title: w.app, sub: w.title, icon: 'apps', tap: async () => {
        toast('Asking Discord to share ' + w.app + '...');
        // Discord only starts a recognised game this way; otherwise the companion opens Discord's picker instead.
        if ((await act('discord', 'share', { pid: w.pid })) === 'picker') toast('Discord only starts games directly. Pick ' + w.app + ' in Discord on your PC.');
      } })),
      // With no apps listed above, "an app not listed here" would point at nothing.
      apps.length ? { heading: 'Something else', note: 'A whole screen, or an app not listed here' } : { heading: 'Pick what to share', note: 'A whole screen or any app window' },
      { title: 'Choose in Discord', sub: 'Opens Discord\'s own picker on your PC', icon: 'screen', tap: async () => { await act('discord', 'share'); toast('Pick what to share in Discord on your PC.'); } }
    ];
  });
}

/* ---------- Soundboard ---------- */

async function dcSounds(t) {
  openSheet('Soundboard', async () => {
    const all = (await act('discord', 'sounds')) || [];
    const fav = (t && t.sounds) || [], guild = dc().channel && dc().channel.guild;
    const row = (s) => ({ title: (s.emoji ? s.emoji + '  ' : '') + s.name, icon: 'speaker', stay: true, tap: () => dcPlay(s) });
    return [
      ...(t ? [{ heading: 'Favourites', note: 'Shown as buttons on the tile' }, { title: 'Choose favourites', icon: 'star', stay: true, tap: () => dcFavourites(t, all) }] : []),
      ...grouped(all, [
        ['Favourites', 'Tap to play', (s) => fav.some((f) => f.id === s.id)],
        ['This server', 'Tap to play', (s) => s.guild === guild],
        ['Discord', 'Tap to play', (s) => s.guild === '0'],
        ['Other servers', dc().premium ? 'Tap to play' : 'Needs Nitro', () => true]
      ], row)
    ];
  });
}

function dcPlay(s) {
  if (!dc().channel) return toast('Join a voice channel first.');
  act('discord', 'play', { guild: s.guild, sound: s.id });
}

function dcFavourites(t, all) {
  const at = sheetLayer();
  const rows = h('div.rows');
  const draw = () => rows.replaceChildren(...all.map((s) => {
    const on = (t.sounds || []).some((f) => f.id === s.id);
    return h('button.row' + (on ? '.active' : ''), {
      onclick: () => dcSave(t, () => {
        t.sounds = on ? t.sounds.filter((f) => f.id !== s.id) : [...(t.sounds || []), { id: s.id, guild: s.guild, name: s.name, emoji: s.emoji }];
        draw();
      })
    }, icon(on ? 'star' : 'add'), h('div', null, h('span', null, (s.emoji ? s.emoji + '  ' : '') + s.name), h('span.sub', null, on ? 'Favourite' : '')));
  }));
  draw();
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Favourite sounds')), rows);
}

/* ---------- One person: volume, mute for you, reset ---------- */

function dcPerson(u) {
  if (u.self) return;
  const at = sheetLayer();
  const me = (data) => ((data.discord && data.discord.users) || []).find((p) => p.id === u.id);
  const img = h('img.dcBig', { alt: '' });
  setImage(img, u.avatar);
  const f = fader({ label: 'Volume', icon: 'speaker', iconOff: 'speakerOff', max: 200, across: true,
    get: (data) => { const p = me(data); return p ? { value: p.volume, muted: p.muted } : null; },
    set: (value) => act('discord', 'userVolume', { user: u.id, value }), tap: (value) => act('discord', 'userMute', { user: u.id, value }) });
  // A mark at 100% on the 0 to 200% bar, as on the tile's rows.
  f.node.classList.add('dcVol');
  f.node.append(h('i.dcNormal', { title: '100%: normal volume' }, h('span', null, '100%')));
  // Mute and Reset are equals, so they look alike.
  const mute = h('button.pill.quiet', { onclick: () => { const p = me(S.data); if (p) act('discord', 'userMute', { user: u.id, value: !p.muted }); } });
  const reset = h('button.pill.quiet', { onclick: () => act('discord', 'userReset', { user: u.id }) }, 'Reset to 100%');
  const focus = h('button.pill.quiet', { onclick: () => { if (dcFocused()) dcFocusEnd(); else dcFocusOn(u); tick(); } });
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, u.name)),
    h('div.dcPerson', null, img, f.node, h('div.dcButtons', null, mute, reset, dcAny('focusOne') || dcFocused() ? focus : null), h('p.sub.dcNote', null, 'Only changes what you hear. Drag the bar for 0 to 200%.')));
  const tick = () => {
    if (!f.node.isConnected || $('sheet').hidden) return clearInterval(timer); // closed: it must not shut the next sheet when this person leaves
    f.update(S.data);
    const p = me(S.data);
    if (!p) return at.close();
    setText(mute, p.muted ? 'Unmute for me' : 'Mute for me');
    setText(focus, dcFocused() ? 'Hear everyone again' : 'Hear mostly them');
  };
  const timer = setInterval(tick, 250);
  tick();
}

// "Hear mostly them": everyone else in the call goes down to 30% for you, and back to where each was afterwards. Discord
// remembers a person's volume for good, so the old ones are kept on this screen until every one of them is put back:
// someone who has left is put right when next seen in a call. One is forgotten only when Discord has taken the volume.
const DC_FOCUS_KEY = 'cc-dc-focus', DC_FOCUS_AT = 30;
const dcFocusRead = () => { try { return JSON.parse(localStorage.getItem(DC_FOCUS_KEY)) || {}; } catch (e) { return {}; } };
let dcFocus = dcFocusRead(); // { on: the call, who, back: { person: volume } }
function dcFocusKeep() { try { if (Object.keys(dcFocus.back || {}).length || dcFocus.on) localStorage.setItem(DC_FOCUS_KEY, JSON.stringify(dcFocus)); else localStorage.removeItem(DC_FOCUS_KEY); } catch (e) { /* no storage: only until a reload */ } }
const dcFocused = () => !!dcFocus.on;
function dcFocusOn(u) {
  const x = dc();
  if (!x.channel) return;
  const others = (x.users || []).filter((p) => !p.self && p.id !== u.id && p.volume > DC_FOCUS_AT);
  if (!others.length) return toast('Everyone else is already quieter than that, or not here.');
  dcFocus = { on: x.channel.id, who: u.name, back: { ...(dcFocus.back || {}) } };
  for (const p of others) { if (dcFocus.back[p.id] === undefined) dcFocus.back[p.id] = p.volume; act('discord', 'userVolume', { user: p.id, value: DC_FOCUS_AT }); }
  dcFocusKeep();
  toast('Everyone but ' + u.name + ' is at ' + DC_FOCUS_AT + '% for you.');
}
function dcFocusEnd() { dcFocus = { back: dcFocus.back || {} }; dcFocusRestore(); dcFocusKeep(); }
function dcFocusRestore() {
  for (const p of dc().users || []) if (dcFocus.back && dcFocus.back[p.id] !== undefined && !(dcFocusTried[p.id] > Date.now())) dcFocusPut(p.id, dcFocus.back[p.id]);
}
let dcFocusTried = {}; // person -> when to try again: not while Discord is being asked, and half a minute after it failed
async function dcFocusPut(id, value) {
  dcFocusTried[id] = Infinity;
  const done = await act('discord', 'userVolume', { user: id, value }) !== undefined;
  if (done) delete dcFocusTried[id]; else dcFocusTried[id] = Date.now() + 30000;
  if (!done || dcFocus.on || !dcFocus.back) return; // turned down again meanwhile: still to be put back
  delete dcFocus.back[id];
  dcFocusKeep();
}
// Windows of the same browser (the panel in a window, a pop-out, the editor) share the list.
window.addEventListener('storage', (e) => { if (e.key === DC_FOCUS_KEY) dcFocus = dcFocusRead(); });
// Leaving the call ends it, and anyone still turned down is put back when seen.
function dcFocusCheck() {
  if (!dcFocus.on && !Object.keys(dcFocus.back || {}).length || !dcLive()) return;
  if (dcFocus.on && (dc().channel || {}).id !== dcFocus.on) { dcFocus.on = ''; dcFocusKeep(); }
  if (!dcFocus.on) dcFocusRestore();
}

// Who joined and left this call, and how long you have been in it.
const dcSpan = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60 ? (m % 60) + ' min' : ''); };
function dcLogSheet() {
  const x = dc(), l = x.log;
  if (!l || !x.channel) return;
  openSheet(x.channel.name, async () => [
    { heading: 'This call', note: l.since ? 'You joined at ' + new Date(l.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ', ' + dcSpan(Date.now() - l.since) + ' ago' : 'You were already in it when this list began' },
    ...(l.list.length ? [...l.list].reverse().map((e) => ({ title: e.name, sub: (e.joined ? 'Joined' : 'Left') + ' at ' + new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), icon: e.joined ? 'add' : 'remove', stay: true }))
      : [{ title: 'Nobody has joined or left since', icon: 'people', stay: true }])]);
}

/* ---------- Messages drawn the way Discord shows them ---------- */
// Everything here comes from the message the companion read over Discord's local connection (companion\Discord.cs
// Message). Message text and addresses are never logged or written anywhere: they only become nodes on screen.

// Pictures load through the companion (/media/discord: Discord's own hosts only, pictures only, with size limits).
// Anything from another host gets no picture.
const DC_HOSTS = /^(cdn\.discordapp\.com|media\.discordapp\.net|images-ext-[12]\.discordapp\.net)$/;
function dcPic(url, full) {
  let u;
  try { u = new URL(url); } catch (e) { return ''; }
  if (u.protocol !== 'https:' || u.port || !DC_HOSTS.test(u.hostname)) return '';
  // Discord resizes its own copies on request: the full view asks for the panel's width at most.
  if (full && u.hostname === 'media.discordapp.net' && !u.searchParams.has('width')) u.searchParams.set('width', '2560');
  return API.replace(/\/api$/, '') + '/media/discord?' + (full ? 'full=1&' : '') + 'u=' + encodeURIComponent(u.href);
}
// A video plays straight from Discord (the companion copies pictures only), so only from Discord's own hosts.
const dcVideoOk = (url) => { try { const u = new URL(url); return u.protocol === 'https:' && !u.port && DC_HOSTS.test(u.hostname); } catch (e) { return false; } };

// Opens a link from a message in the PC's browser. Well-known sites open at once; for any other the companion answers
// "ask", and the panel shows where it goes before opening it.
async function dcLink(url) {
  const r = await act('discord', 'browse', { url });
  if (r === 'ask') {
    let host = '';
    try { host = new URL(url).hostname; } catch (e) { return; }
    const pop = popup('Open this link?');
    pop.body.append(h('div.dcAsk', null,
      h('p', null, 'This opens ', h('b', null, host), ' in your browser on the PC.'),
      h('p.sub.dcAskUrl', null, url.length > 300 ? url.slice(0, 300) + '...' : url),
      h('div.dcButtons', null,
        h('button.pill.yes', { onclick: async () => { pop.close(); if ((await act('discord', 'browse', { url, confirmed: true })) !== undefined) toast('Opened in your browser on the PC'); } }, 'Open on the PC'),
        h('button.pill.quiet', { onclick: pop.close }, 'Cancel'))));
  } else if (r !== undefined) toast('Opened in your browser on the PC');
}

// Pictures and GIF videos load only when scrolled near, and GIF videos play only while on screen, so a long chat
// full of them costs little. One watcher per chat list.
function dcLazy(root) {
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((seen) => {
    // The tile was rebuilt and this list is gone: let go of everything it watched.
    if (!root.isConnected) { io.disconnect(); return; }
    for (const e of seen) {
      const n = e.target;
      if (n.tagName === 'VIDEO') {
        if (e.isIntersecting) { if (!n.getAttribute('src')) n.src = n.dataset.src; n.play().catch(() => {}); } else n.pause();
      } else if (n.dataset.anim) {
        // An animated avatar: moving while on screen, its still picture otherwise.
        if (e.isIntersecting) n.src = n.dataset.anim; else if (n.getAttribute('src')) n.src = n.dataset.src;
      } else if (e.isIntersecting) { n.src = n.dataset.src; io.unobserve(n); }
    }
  }, { root, rootMargin: '400px 0px' }) : null;
  const lazy = (n, src, anim) => {
    if (!src) return n;
    if (!io) { n.src = src; if (n.tagName === 'VIDEO') n.play().catch(() => {}); return n; }
    n.dataset.src = src;
    if (anim) n.dataset.anim = anim;
    io.observe(n);
    return n;
  };
  // A message leaving the list: stop watching its pictures and videos, and let its videos go.
  lazy.forget = (node) => {
    for (const n of node.querySelectorAll('[data-src]')) {
      if (io) io.unobserve(n);
      if (n.tagName === 'VIDEO') { n.pause(); n.removeAttribute('src'); n.load(); }
    }
  };
  return lazy;
}

const dcSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : b >= 1024 ? Math.round(b / 1024) + ' KB' : b > 0 ? b + ' bytes' : '');

// A Discord timestamp (<t:1700000000:R>) in the style it asks for.
function dcStamp(sec, style) {
  const d = new Date(sec * 1000);
  if (isNaN(d)) return '';
  if (style === 'R') {
    const s = (d - Date.now()) / 1000, a = Math.abs(s);
    const [n, unit] = a < 60 ? [s, 'second'] : a < 3600 ? [s / 60, 'minute'] : a < 86400 ? [s / 3600, 'hour'] : a < 2592000 ? [s / 86400, 'day'] : a < 31536000 ? [s / 2592000, 'month'] : [s / 31536000, 'year'];
    try { return new Intl.RelativeTimeFormat([], { numeric: 'auto' }).format(Math.round(n), unit); } catch (e) { return d.toLocaleString(); }
  }
  const o = { t: { timeStyle: 'short' }, T: { timeStyle: 'medium' }, d: { dateStyle: 'short' }, D: { dateStyle: 'long' }, F: { dateStyle: 'full', timeStyle: 'short' } }[style] || { dateStyle: 'long', timeStyle: 'short' };
  try { return d.toLocaleString([], o); } catch (e) { return d.toLocaleString(); }
}

const dcEmojiUrl = (id, animated, size) => 'https://cdn.discordapp.com/emojis/' + id + '.' + (animated ? 'gif' : 'webp') + '?size=' + (size || 48) + (animated ? '' : '&quality=lossless');

// Discord's markdown, inline: the earliest match wins, and at the same place the first pattern listed.
const DC_INLINE = new RegExp([
  '\\\\([^\\w\\s])', // 1: an escaped character
  '(`+)([\\s\\S]*?[^`])\\2(?!`)', // 2, 3: code
  '\\[([^\\]\\n]+)\\]\\(<?(https?:\\/\\/[^\\s)>]+)>?\\)', // 4, 5: [text](link)
  '<(https?:\\/\\/[^\\s>]+)>', // 6: a link without preview
  '(https?:\\/\\/[^\\s<]+[^\\s<.,:;"\'()\\]!?*_~|])', // 7: a bare link
  '<@!?(\\d+)>', // 8: a person
  '<@&(\\d+)>', // 9: a role
  '<#(\\d+)>', // 10: a channel
  '<(a?):(\\w+):(\\d+)>', // 11, 12, 13: a custom emoji
  '<t:(-?\\d+)(?::([tTdDfFR]))?>', // 14, 15: a timestamp
  '@(everyone|here)\\b', // 16
  '\\|\\|([\\s\\S]+?)\\|\\|', // 17: spoiler
  '\\*\\*([\\s\\S]+?)\\*\\*(?!\\*)', // 18: bold
  '__([\\s\\S]+?)__(?!_)', // 19: underline
  '~~([\\s\\S]+?)~~', // 20: strikethrough
  '\\*(?=\\S)([\\s\\S]*?\\S)\\*(?!\\*)', // 21: italics
  '\\b_(?=\\S)([\\s\\S]*?\\S)_\\b' // 22: italics
].join('|'), 'g');

function dcInline(text, m, ctx, depth) {
  const out = [];
  if (depth > 6) { out.push(text); return out; }
  const re = new RegExp(DC_INLINE.source, 'g');
  let at = 0, x;
  const inner = (s) => dcInline(s, m, ctx, depth + 1);
  while ((x = re.exec(text))) {
    if (x.index > at) out.push(text.slice(at, x.index));
    at = re.lastIndex;
    if (x[1] !== undefined) out.push(x[1]);
    else if (x[2] !== undefined) out.push(h('code.dcInlineCode', null, x[3].replace(/^ (.*) $/, '$1')));
    else if (x[4] !== undefined) out.push(h('span.dcLink', { title: x[5], onclick: (e) => { e.stopPropagation(); dcLink(x[5]); } }, inner(x[4])));
    else if (x[6] !== undefined || x[7] !== undefined) { const u = x[6] || x[7]; out.push(h('span.dcLink', { onclick: (e) => { e.stopPropagation(); dcLink(u); } }, u)); }
    else if (x[8] !== undefined) {
      const name = (m.names && m.names[x[8]]) || 'unknown-user';
      out.push(h('span.dcMention' + (x[8] === dc().me ? '.me' : ''), null, '@' + name));
    } else if (x[9] !== undefined) {
      const r = (m.roles && m.roles[x[9]]) || { name: 'unknown-role', color: '' };
      out.push(h('span.dcMention.role', { style: r.color ? { '--role': r.color } : {} }, '@' + r.name));
    } else if (x[10] !== undefined) {
      const id = x[10], name = (m.channels && m.channels[id]) || 'channel';
      out.push(h('span.dcMention', { onclick: (e) => { e.stopPropagation(); if (ctx.openChannel) ctx.openChannel(id, name); } }, '#' + name));
    } else if (x[11] !== undefined) {
      out.push(ctx.lazy(h('img.dcEmoji', { alt: ':' + x[12] + ':', title: ':' + x[12] + ':', onerror: (e) => e.target.replaceWith(':' + x[12] + ':') }), dcPic(dcEmojiUrl(x[13], x[11] === 'a', ctx.jumbo ? 96 : 48))));
    } else if (x[14] !== undefined) out.push(h('span.dcStamp', null, dcStamp(Number(x[14]), x[15])));
    else if (x[16] !== undefined) out.push(h('span.dcMention' + (m.mentionsMe ? '.me' : ''), null, '@' + x[16]));
    else if (x[17] !== undefined) out.push(h('span.dcSpoiler', { onclick: (e) => { if (!e.currentTarget.classList.contains('open')) { e.stopPropagation(); e.currentTarget.classList.add('open'); } } }, h('span.dcSpoilerIn', null, inner(x[17]))));
    else if (x[18] !== undefined) out.push(h('b', null, inner(x[18])));
    else if (x[19] !== undefined) out.push(h('u', null, inner(x[19])));
    else if (x[20] !== undefined) out.push(h('s', null, inner(x[20])));
    else if (x[21] !== undefined) out.push(h('i', null, inner(x[21])));
    else if (x[22] !== undefined) out.push(h('i', null, inner(x[22])));
    if (re.lastIndex === x.index) re.lastIndex++; // never stuck on an empty match
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

// Only emoji (up to 27, as Discord counts): drawn big.
const dcJumbo = (text) => {
  const rest = text.replace(/<a?:\w+:\d+>/g, 'X').replace(/\s+/g, '');
  if (!rest) return false;
  try { return /^(?:X|\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️)+$/u.test(rest) && [...rest].filter((c) => c === 'X' || /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(c)).length <= 27; } catch (e) { return false; }
};

// Discord's markdown, by blocks: code blocks, quotes, headings, small text and lists; inline styles within each.
function dcMarkdown(text, m, ctx) {
  const out = [];
  // Plain lines run together as one block (keeping their line breaks); headings, small text and list items stand alone.
  const draw = (arr, into) => {
    let para = [];
    const flush = () => { if (para.length) { into.push(h('div.dcLine', null, para)); para = []; } };
    for (const line of arr) {
      const hd = /^(#{1,3}) (.+)$/.exec(line), sub = /^-# (.+)$/.exec(line), li = /^(\s*)[-*] (.+)$/.exec(line);
      const node = hd ? h('div.dcH' + hd[1].length, null, dcInline(hd[2], m, ctx, 0))
        : sub ? h('div.dcSub', null, dcInline(sub[1], m, ctx, 0))
        : li ? h('div.dcLi', { style: { paddingLeft: (1 + Math.min(3, Math.floor(li[1].length / 2))) * 14 + 'px' } }, dcInline(li[2], m, ctx, 0))
        : null;
      if (node) { flush(); into.push(node); continue; }
      if (para.length) para.push('\n');
      para.push(...dcInline(line, m, ctx, 0));
    }
    flush();
  };
  // "> " quotes one line; ">>> " quotes everything after it.
  const lines = (part) => {
    const arr = part.split('\n');
    let plain = [], quoted = [];
    const flushPlain = () => { if (plain.length) { draw(plain, out); plain = []; } };
    const flushQuote = () => { if (quoted.length) { const kids = []; draw(quoted, kids); out.push(h('div.dcQuote', null, kids)); quoted = []; } };
    for (let k = 0; k < arr.length; k++) {
      const multi = /^>>> ?([\s\S]*)$/.exec(arr[k]);
      if (multi) { flushPlain(); flushQuote(); quoted = [multi[1], ...arr.slice(k + 1)]; break; }
      if (/^> /.test(arr[k]) || arr[k] === '>') { flushPlain(); quoted.push(arr[k].slice(2)); } else { flushQuote(); plain.push(arr[k]); }
    }
    flushPlain();
    flushQuote();
  };
  const re = /```(?:([\w+#.-]*)\n)?([\s\S]*?)```/g;
  let at = 0, x;
  while ((x = re.exec(text))) {
    if (x.index > at) lines(text.slice(at, x.index).replace(/^\n|\n$/g, ''));
    out.push(h('pre.dcCode', null, h('code', null, x[2].replace(/\n$/, ''))));
    at = re.lastIndex;
  }
  if (at < text.length) lines(text.slice(at).replace(/^\n/, ''));
  return out;
}

// The full-screen view of a picture or video from a message: tap outside it or Back to close, arrows for the others.
function dcLightbox(items, index, title, opened) {
  const shown = opened || new Set(); // indexes of spoilers already revealed
  const at = sheetLayer(true);
  let i = index;
  const stage = h('div.dcStage', { onclick: (e) => { if (e.target === stage) at.close(); } });
  const name = h('span.sub');
  const prev = press('previous', 'Previous', () => show(i - 1)), next = press('next', 'Next', () => show(i + 1));
  const draw = (x) => {
    setText(name, x.name || '');
    if ((x.kind === 'video' || x.kind === 'gif') && !dcVideoOk(x.url)) stage.replaceChildren(h('p.problem', null, 'This video is not on Discord\'s own servers. Use Open on the PC to watch it there.'));
    else if (x.kind === 'video' || x.kind === 'gif') {
      // Videos come straight from Discord when tapped (the companion's copy is for pictures only).
      const v = h('video', { src: x.url, controls: x.kind === 'video', autoplay: true, loop: x.kind === 'gif', muted: x.kind === 'gif', playsInline: true, preload: 'auto',
        onerror: () => stage.replaceChildren(h('p.problem', null, 'This screen cannot play that video. Use Open on the PC to watch it there.')) });
      if (dcPic(x.thumb)) v.poster = dcPic(x.thumb);
      if (x.kind === 'video') speakerFor('discord', v); // a GIF has no sound
      stage.replaceChildren(v);
    } else {
      // The full-size copy, else the small one already seen in the list.
      const src = dcPic(x.url, true), small = dcPic(x.thumb);
      const failed = () => stage.replaceChildren(h('p.problem', null, 'The picture did not load.'));
      const img = h('img', { alt: '', onerror: () => { if (small && img.src !== small) img.src = small; else failed(); } });
      if (!src && !small) return failed();
      img.src = src || small;
      // A spoiler not yet revealed in the list stays blurred here too until tapped.
      const k = i;
      if (x.spoiler && !shown.has(k)) { img.classList.add('dcBlur'); img.onclick = () => { shown.add(k); img.classList.remove('dcBlur'); }; }
      stage.replaceChildren(img);
    }
  };
  const show = (n) => {
    i = (n + items.length) % items.length;
    stage.querySelectorAll('video').forEach((v) => v.pause());
    draw(items[i]);
    prev.hidden = next.hidden = items.length < 2;
  };
  at.node.replaceChildren(h('div.dcLight', null, h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, title), name,
    items.some((x) => x.kind === 'video') ? speakerButton('discord') : null, h('button.pill.quiet', { onclick: () => dcLink(items[i].url) }, 'Open on the PC')), h('div.dcLightBody', null, prev, stage, next)));
  show(i);
}

// Pictures, videos, GIFs, stickers and files under a message.
function dcMedia(m, ctx) {
  const all = m.media || [];
  // A picture with no copy on Discord's hosts shows as a file to open on the PC instead.
  const visual = all.filter((x) => (x.kind === 'image' || x.kind === 'video' || x.kind === 'gif') && dcPic(x.thumb));
  const stickers = all.filter((x) => x.kind === 'sticker'), files = all.filter((x) => x.kind === 'file' || ((x.kind === 'image' || x.kind === 'video') && !dcPic(x.thumb)));
  const parts = [];
  if (visual.length) {
    const one = visual.length === 1, opened = new Set(); // spoilers revealed in the list stay revealed in the full view
    parts.push(h('div.dcGallery' + (one ? '.one' : ''), null, visual.map((x, n) => {
      const ratio = x.w > 0 && x.h > 0 ? x.w / x.h : 16 / 9;
      const pic = ctx.lazy(h('img', { alt: '', onerror: () => pic.replaceWith(icon(x.kind === 'video' ? 'video' : 'picture')), onload: ctx.grew }), dcPic(x.thumb));
      // GIFs play in the list where this screen can play them (iCUE's own engine cannot); only while on screen.
      const moving = x.kind === 'gif' && playsMp4 && dcVideoOk(x.url) ? ctx.lazy(h('video', { muted: true, loop: true, playsInline: true, preload: 'none', onerror: (e) => e.target.remove() }), x.url) : null;
      const veil = x.spoiler ? h('span.dcVeil', null, 'SPOILER') : null;
      const box = h('button.dcPic.' + x.kind, {
        onclick: () => {
          if (veil && !box.classList.contains('open')) { box.classList.add('open'); opened.add(n); return; }
          dcLightbox(visual, n, m.author, opened);
        },
        // One picture shows at its own shape, up to 420 by 300; several sit side by side at the same height.
        style: one ? (() => { const r = Math.max(0.4, Math.min(2.6, ratio)), hh = Math.min(300, 420 / r); return { width: Math.round(hh * r) + 'px', height: Math.round(hh) + 'px' }; })()
          : { aspectRatio: String(Math.max(0.4, Math.min(2.6, ratio))) }
      }, pic, moving, x.kind === 'video' ? h('span.dcPlay', null, icon('play')) : x.kind === 'gif' || x.gif ? h('span.dcBadge', null, 'GIF') : null, veil);
      if (veil) box.classList.add('spoiler');
      return box;
    })));
  }
  for (const s of stickers) parts.push(ctx.lazy(h('img.dcSticker', { alt: s.name, title: s.name, onerror: (e) => e.target.replaceWith(h('span.sub', null, '[sticker: ' + s.name + ']')) }), dcPic(s.url)));
  // Sound files and voice messages play here, straight from Discord's hosts, only when tapped (preload none).
  for (const a of all.filter((x) => x.kind === 'audio')) {
    const ok = dcVideoOk(a.url);
    parts.push(h('div.dcAudio', null,
      h('div.dcAudioTop', null, icon(a.voice ? 'mic' : 'music'), h('span.dcFileName', null, a.voice ? 'Voice message' : a.name || 'Audio'),
        h('span.sub', null, [a.seconds ? clock(a.seconds) : '', dcSize(a.size)].filter(Boolean).join(', ')),
        ok ? speakerButton('discord', true) : null, h('button.dcAudioOpen', { 'aria-label': 'Open on the PC', onclick: () => dcLink(a.url) }, icon('download'))),
      ok ? speakerFor('discord', h('audio', { src: a.url, controls: true, preload: 'none' })) : null));
  }
  if (files.length) parts.push(h('div.dcFiles', null, files.map((x) => h('button.dcFile', { onclick: () => dcLink(x.url) },
    icon(x.kind === 'video' ? 'video' : x.kind === 'image' ? 'picture' : 'file'), h('span', null, h('span.dcFileName', null, x.name || 'File'), h('span.sub', null, dcSize(x.size))), icon('download')))));
  return parts.length ? h('div.dcMedia', null, parts) : null;
}

// A link preview or bot card: the colour bar, site, author, title, text, fields and pictures.
function dcEmbed(e, m, ctx) {
  const big = e.play ? e.thumb || e.image : e.image;
  const side = !e.play && e.thumb && !e.image ? e.thumb : '';
  const authorIcon = e.authorIcon ? ctx.lazy(h('img.dcEmbedIcon', { alt: '' }), dcPic(e.authorIcon)) : null;
  const ratio = (w, hh) => String(w > 0 && hh > 0 ? Math.max(0.5, Math.min(2.6, w / hh)) : 16 / 9);
  const bigBox = big ? h('button.dcEmbedPic' + (e.play ? '.play' : ''), {
    style: { aspectRatio: e.play ? ratio(e.tw, e.th) : ratio(e.iw, e.ih) },
    onclick: () => (e.play && e.url ? dcLink(e.url) : dcLightbox([{ kind: 'image', url: big, thumb: big }], 0, e.title || m.author))
  }, ctx.lazy(h('img', { alt: '', onload: ctx.grew, onerror: (x) => x.target.remove() }), dcPic(big)), e.play ? h('span.dcPlay', null, icon('play')) : null) : null;
  return h('div.dcEmbed', { style: e.color ? { '--bar': e.color } : {} },
    h('div.dcEmbedMain', null,
      e.provider ? h('span.dcEmbedProvider', null, e.provider) : null,
      e.author ? h('span.dcEmbedAuthor', null, authorIcon, e.author) : null,
      e.title ? h(e.url ? 'span.dcEmbedTitle.dcLink' : 'span.dcEmbedTitle', e.url ? { onclick: () => dcLink(e.url) } : null, dcInline(e.title, m, ctx, 3)) : null,
      e.desc ? h('div.dcEmbedText', null, dcMarkdown(e.desc, m, ctx)) : null,
      (e.fields || []).length ? h('div.dcFields', null, e.fields.map((f) => h('div.dcField' + (f.inline ? '.inline' : ''), null, h('b', null, dcInline(f.name, m, ctx, 3)), h('div', null, dcMarkdown(f.value, m, ctx))))) : null,
      bigBox,
      e.footer ? h('span.dcEmbedFooter', null, e.footer) : null),
    side ? h('button.dcEmbedThumb', { onclick: () => dcLightbox([{ kind: 'image', url: side, thumb: side }], 0, e.title || m.author) }, ctx.lazy(h('img', { alt: '' }), dcPic(side))) : null);
}

function dcReactions(m, ctx) {
  const list = m.reactions || [];
  if (!list.length) return null;
  // Shown as Discord shows them; tapping one does nothing (the panel only reads).
  return h('div.dcReacts', null, list.map((r) => h('span.dcReact' + (r.me ? '.me' : ''), { title: r.emoji },
    r.id ? ctx.lazy(h('img.dcEmoji', { alt: r.emoji, onerror: (e) => e.target.replaceWith(':' + r.emoji + ':') }), dcPic(dcEmojiUrl(r.id, r.animated, 48))) : h('span', null, r.emoji),
    h('span', null, r.count > 999 ? Math.round(r.count / 100) / 10 + 'k' : String(r.count || 1)))));
}

// The quoted line above a reply: who it answers and the start of what they said. Tapping it scrolls to it.
// Discord's local connection does not send the original with the reply, so it is found among the messages shown.
function dcReplyLine(r, ctx) {
  if (!r) return null;
  const o = r.missing ? ctx.byId && ctx.byId.get(r.id) : r;
  if (!o) return h('div.dcReply', null, h('span.dcReplyCurve'), h('i.sub', null, 'Replying to an earlier message'));
  const media = (o.media || []).length || (o.embeds || []).length;
  const line = (o.text || '').replace(/\n/g, ' ').slice(0, 200);
  const face = ctx.lazy(h('img', { alt: '' }), dcPic(o.avatar));
  return h('div.dcReply', { onclick: () => ctx.jump(r.id) }, h('span.dcReplyCurve'), face,
    h('b', { style: o.color ? { color: o.color } : {} }, o.author || 'Someone'),
    h('span.dcReplyText', null, line ? dcInline(line, o, Object.assign({}, ctx, { openChannel: null }), 5) : media ? h('i', null, 'Click to see attachment') : ''));
}

// Messages Discord writes itself (pins, joins, boosts), as its one grey line. Types Discord did not explain show their text.
const DC_SYSTEM = { 6: 'pinned a message to this channel.', 7: 'joined the server.', 8: 'boosted the server!', 9: 'boosted the server! It reached level 1.',
  10: 'boosted the server! It reached level 2.', 11: 'boosted the server! It reached level 3.', 18: 'started a thread.', 46: 'ended a poll.' };

// Bot buttons and menus, read-only like the rest; a link button opens its address.
function dcButtons(m, ctx) {
  const list = m.buttons || [];
  if (!list.length) return null;
  return h('div.dcButtonsRow', null, list.map((b) => h('span.dcBtn' + (b.url ? '.link' : '') + (b.menu ? '.menu' : '') + '.s' + (b.style || 1), b.url ? { onclick: () => dcLink(b.url) } : null,
    b.emojiId ? ctx.lazy(h('img.dcEmoji', { alt: b.emoji }), dcPic(dcEmojiUrl(b.emojiId, b.animated, 48))) : b.emoji ? h('span', null, b.emoji) : null,
    b.label ? h('span', null, b.label) : null, b.url ? icon('open') : b.menu ? icon('more') : null)));
}

// A poll, read-only: the question, each answer's share of the votes, and a tick on yours.
function dcPoll(m, ctx) {
  const p = m.poll;
  if (!p || !p.question) return null;
  const total = p.answers.reduce((n, a) => n + (a.count || 0), 0);
  const ends = p.ends ? Date.parse(p.ends) : 0;
  const note = p.done || (ends && ends < Date.now()) ? 'Poll closed' : ends ? 'Ends ' + new Date(ends).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  return h('div.dcPoll', null, h('div.dcPollQ', null, p.question),
    p.answers.map((a) => {
      const share = total ? Math.round((a.count || 0) * 100 / total) : 0;
      return h('div.dcPollA' + (a.me ? '.me' : ''), null, h('div.dcPollBar', { style: { width: share + '%' } }),
        h('span.dcPollText', null,
          a.emojiId ? ctx.lazy(h('img.dcEmoji', { alt: a.emoji }), dcPic(dcEmojiUrl(a.emojiId, a.animated, 48))) : a.emoji ? h('span', null, a.emoji + ' ') : null,
          a.text || ''),
        h('span.dcPollN', null, (a.me ? '✓ ' : '') + share + '%'));
    }),
    h('div.sub', null, total + (total === 1 ? ' vote' : ' votes') + (p.multi ? ' · pick several' : '') + (note ? ' · ' + note : '')));
}

// One message. same: it follows the same person within a few minutes, so no name or picture again.
function dcMessage(m, same, ctx) {
  const jumbo = !!m.text && dcJumbo(m.text);
  const c = Object.assign({}, ctx, { jumbo });
  const blocks = m.text ? dcMarkdown(m.text, m, c) : [];
  // "(edited)" follows the last line of text, as in Discord.
  if (m.edited && blocks.length) blocks[blocks.length - 1].append(h('span.dcEdited', null, ' (edited)'));
  const text = blocks.length ? h('div.dcText' + (jumbo ? '.jumbo' : ''), null, blocks) : null;
  // A kind of message Discord added that the panel does not know, with nothing it can show (seen live: types 35 and 67).
  if (![0, 19, 20, 23].includes(m.type || 0) && !DC_SYSTEM[m.type] && !m.text && !(m.media || []).length && !(m.embeds || []).length && !(m.buttons || []).length && !m.poll) {
    return h('div.dcMsg.dcSystem', { 'data-id': m.id }, h('div.dcRow', null, h('span.dcSysIcon', null, icon('chat')),
      h('div.dcBubble', null, h('span', null, h('b', { style: m.color ? { color: m.color } : {} }, m.author), ' sent something Discord only shows in its own app. '), h('span.sub', null, dcTime(m.at)))));
  }
  if (DC_SYSTEM[m.type]) {
    return h('div.dcMsg.dcSystem', { 'data-id': m.id }, h('div.dcRow', null, h('span.dcSysIcon', null, icon(m.type === 6 ? 'pin' : m.type === 46 ? 'list' : 'person')),
      h('div.dcBubble', null, h('span', null, h('b', { style: m.color ? { color: m.color } : {} }, m.author), ' ' + DC_SYSTEM[m.type] + ' '), h('span.sub', null, dcTime(m.at)))));
  }
  const still = dcPic(m.avatar), anim = m.avatarAnim ? dcPic(m.avatarAnim) : '';
  const face = same ? h('span.dcGap') : ctx.lazy(h('img.dcFace', { alt: '', onerror: (e) => { const n = e.target; if (n.dataset.anim) { delete n.dataset.anim; n.src = n.dataset.src; } } }), still, anim);
  // A forward: Discord's local connection sends no copy of what was forwarded, so say where to see it.
  const forward = m.forwarded ? h('div.dcForward', null, h('span.sub', null, icon('next'), ' Forwarded'),
    !text && !(m.media || []).length && !(m.embeds || []).length ? h('i.sub', null, 'Discord only shows forwarded messages in its own app.') : null) : null;
  return h('div.dcMsg' + (same ? '.same' : '') + (m.mentionsMe ? '.mine' : ''), { 'data-id': m.id },
    dcReplyLine(m.reply, ctx),
    h('div.dcRow', null, face,
      h('div.dcBubble', null,
        same ? null : h('div.dcWho', null, h('b', { style: m.color ? { color: m.color } : {} }, m.author), m.bot ? h('span.dcBot', null, 'APP') : null, h('span.sub', null, dcTime(m.at))),
        forward, text, dcMedia(m, ctx), ...(m.embeds || []).map((e) => dcEmbed(e, m, ctx)), dcPoll(m, ctx), dcButtons(m, ctx), dcReactions(m, ctx))));
}

/* ---------- Your own microphone and speakers in Discord ---------- */

function dcVoiceSettings() {
  const at = sheetLayer();
  const side = (key, label, ic, max) => fader({ label, icon: ic, max, across: true,
    get: (data) => { const v = data.discord && data.discord[key]; return v ? { value: v.volume, muted: false } : null; },
    set: (value) => act('discord', key + 'Volume', { value }) });
  const mic = side('input', 'Microphone volume', 'mic', 100), out = side('output', 'Speaker volume', 'speaker', 200);
  // Like the people's rows: the speaker bar runs to 200%, so it gets the 100% mark; until Discord sends a level,
  // each bar says so (pass-e.css) rather than showing a bare coloured strip.
  out.node.classList.add('dcVol');
  out.node.append(h('i.dcNormal', { title: '100%: normal volume' }, h('span', null, '100%')));
  const lists = h('div.dcDevices'), clean = h('div.dcDevices');
  let key = '', cleanKey = '';
  // Only the switches this Discord reports.
  const drawClean = () => {
    const v = dc().voice || {}, list = [['noise', 'Noise suppression', 'Takes out fans and keyboard clicks'], ['echo', 'Echo cancellation', 'Stops others hearing themselves'], ['gain', 'Automatic gain', 'Evens out how loud you are']].filter(([k]) => typeof v[k] === 'boolean');
    const k = JSON.stringify(v);
    if (k === cleanKey) return;
    cleanKey = k;
    clean.replaceChildren(...(list.length ? [h('span.dcGroup', null, 'Clean up your voice')] : []), ...list.map(([key, name, sub]) => h('button.row' + (v[key] ? '.active' : ''), { onclick: () => act('discord', key, { value: !v[key] }) },
      icon(v[key] ? 'check' : 'remove'), h('div', null, h('span', null, name), h('span.sub', null, (v[key] ? 'On. ' : 'Off. ') + sub)))));
  };
  const drawLists = () => {
    const x = dc();
    const k = JSON.stringify([x.input, x.output].map((v) => v && [v.device, v.devices]));
    if (k === key) return;
    key = k;
    const group = (v, title, action) => {
      if (!v) return [];
      // Discord sometimes names a device it no longer lists; then none is lit.
      const listed = v.devices.some((d) => d.id === v.device);
      return [h('span.dcGroup', null, title), ...(listed ? [] : [h('p.sub', null, 'Discord is using a device it does not list here (it may be unplugged). Pick one to switch.')]), ...v.devices.map((d) => h('button.row' + (d.id === v.device ? '.active' : ''), {
        onclick: () => { act('discord', action, { id: d.id }); toast('Discord now uses ' + d.name + '.'); }
      }, icon(d.id === v.device ? 'check' : title === 'Microphone' ? 'mic' : 'speaker'), h('div', null, h('span', null, d.name))))];
    };
    lists.replaceChildren(...group(x.input, 'Microphone', 'inputDevice'), ...group(x.output, 'Speakers or headphones', 'outputDevice'));
  };
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Your voice settings')),
    h('div.dcVoiceScroll', null, h('div.dcVoice', null, mic.node, out.node, h('p.sub.dcNote', null, 'These change Discord itself: your microphone level for everyone, and how loud Discord plays for you (up to 200%).')), clean, lists));
  const tick = () => {
    if (!at.node.isConnected) return clearInterval(timer);
    mic.update(S.data);
    out.update(S.data);
    drawLists();
    drawClean();
  };
  const timer = setInterval(tick, 250);
  tick();
}

/* ---------- Direct messages and group chats ---------- */

const dcDms = () => dc().dms || [];
const DC_DM_NOTE = 'Discord does not give other apps a list of your DMs, so each one appears here once a message arrives in it.';

// Calls ringing in a DM, shown once each in the middle of the panel until joined or dismissed.
const dcCallsShown = new Set();
function checkDiscordCalls() {
  if (!inWidget || !slotIsReal()) return;
  const calls = dc().calls || [];
  for (const id of [...dcCallsShown]) if (!calls.some((c) => c.channel === id)) dcCallsShown.delete(id); // ended: ring again next time
  const fresh = calls.find((c) => !dcCallsShown.has(c.channel));
  if (!fresh) return;
  dcCallsShown.add(fresh.channel);
  dcShowCall(fresh);
}

function dcShowCall(c) {
  alertSound('discord', 'call:' + c.channel);
  const box = $('note');
  const close = () => { box.hidden = true; box.dataset.count = 0; clearTimeout(dcNoteTimer); };
  const img = h('img', { alt: '' });
  setImage(img, c.icon || (c.people[0] && c.people[0].avatar));
  const who = c.people.map((p) => p.name).join(', ');
  box.replaceChildren(h('div.noteCard.dcCall', null,
    h('div.noteHead', null, icon('call'), h('span', null, 'Discord call')),
    h('div.noteBody', null, img, h('div', null, h('b', null, c.group ? c.name : who), h('p', null, c.group ? who + (c.people.length === 1 ? ' is' : ' are') + ' in a call' : 'is calling you'))),
    h('div.noteButtons', null,
      h('button.pill.yes', { onclick: () => { act('discord', 'join', { channel: c.channel }); close(); } }, icon('call'), ' Join call'),
      h('button.pill.quiet', { onclick: close }, 'Not now'))));
  box.hidden = false;
  clearTimeout(dcNoteTimer);
  dcNoteTimer = setTimeout(close, 30000);
}

/* ---------- Servers and channels inside a wide tile ---------- */

const dcLists = { servers: null, serversAt: 0, channels: {} }; // shared by every tile; channels by server id
const dcPicked = {}; // tile id -> server shown on its side

function dcSide(t) {
  const rail = h('div.dcRail'), head = h('b'), list = h('div.dcChannels');
  const pinServer = h('span.dcPin', { title: 'Pin this server to the top', onclick: () => { const s = (dcLists.servers || []).find((x) => x.id === dcPicked[t.id]); if (s) dcToggleServer(s); } }, String.fromCodePoint(ICONS.pin));
  const node = h('div.dcSide', null, rail, h('div.dcChannelPane', null, h('div.dcServerName', null, head, pinServer), list));
  let railKey = '', listKey = '';

  const load = (id) => {
    const entry = dcLists.channels[id];
    if (entry && (entry.loading || Date.now() - entry.at < (entry.failed ? 10000 : 300000))) return;
    dcLists.channels[id] = Object.assign(entry || { list: null }, { loading: true });
    dcAsk('channels', { server: id }).then((list) => { dcLists.channels[id] = { list: list || (entry && entry.list) || null, failed: !list, at: Date.now(), loading: false }; update(); });
  };

  const update = () => {
    const x = dc();
    if (!dcLists.servers && Date.now() - dcLists.serversAt > 10000) {
      dcLists.serversAt = Date.now();
      dcAsk('servers').then((list) => { if (list) { dcLists.servers = list; update(); } });
    }
    const servers = dcSortServers(dcLists.servers || []);
    // Start on the server you are talking in, else the one whose chat is open, else the first.
    if (!dcPicked[t.id] && servers.length) dcPicked[t.id] = (x.channel && x.channel.guild) || (x.chat && x.chat.guild) || servers[0].id;
    const picked = dcPicked[t.id];
    const here = x.channel && x.channel.guild;

    const pinCount = servers.filter((s) => dcServerPinned(s.id)).length;
    const rk = servers.map((s) => s.id).join() + picked + here + pinCount;
    if (rk !== railKey) {
      railKey = rk;
      // Direct messages first, like Discord's own home button.
      const home = h('button.dcHome' + (picked === '@me' ? '.on' : ''), { 'aria-label': 'Direct messages', onclick: () => { dcPicked[t.id] = '@me'; update(); } }, icon('person'));
      rail.replaceChildren(home, h('i.dcRailLine'), ...servers.flatMap((s, i) => {
        const img = h('img', { alt: '' });
        setImage(img, s.icon);
        const initials = s.name.split(/\s+/).map((w) => [...w][0] || '').join('').slice(0, 3);
        const button = h('button' + (s.id === picked ? '.on' : '') + (s.id === here ? '.here' : ''), { 'aria-label': s.name, onclick: () => { dcPicked[t.id] = s.id; update(); } },
          s.icon ? img : h('span', null, initials));
        // A line under the pinned servers, like Discord's own divider.
        return pinCount && i === pinCount - 1 && pinCount < servers.length ? [button, h('i.dcRailLine')] : [button];
      }));
      pinServer.classList.toggle('on', dcServerPinned(picked));
      pinServer.title = dcServerPinned(picked) ? 'Unpin this server' : 'Pin this server to the top';
      const on = rail.querySelector('.on');
      if (on && !rail.dataset.scrolled) { rail.dataset.scrolled = 1; on.scrollIntoView({ block: 'center' }); }
    }
    if (!picked) return;
    const view = dcViews[t.id];
    pinServer.hidden = picked === '@me';
    if (picked === '@me') {
      setText(head, 'Direct messages');
      const dms = dcDms();
      const lk = JSON.stringify(['@me', dms, view, x.unread, t.pins]);
      if (lk === listKey) return;
      listKey = lk;
      list.replaceChildren(...dms.map((d) => {
        const img = h('img.dcDmFace', { alt: '' });
        setImage(img, d.icon);
        const count = x.unread && x.unread[d.id];
        return h('button.dcChannel' + (view === d.id ? '.on' : ''), {
          onclick: () => { if (view === d.id) { dcViews[t.id] = 'voice'; window.update(); } else dcOpenChat(t, d.id, d.name); }
        }, d.icon ? img : icon(d.group ? 'people' : 'person'), h('span', null, d.name || 'Direct message'), count ? h('i.badge', null, count > 99 ? '99+' : count) : null,
          h('span.dcPin.dcMore', { onclick: (e) => { e.stopPropagation(); dcDmOptions(t, d); } }, String.fromCodePoint(ICONS.more)));
      }), ...(dms.length ? [] : [h('p.sub.dcHint', null, DC_DM_NOTE)]));
      return;
    }
    load(picked);
    const server = servers.find((s) => s.id === picked);
    setText(head, server ? server.name : '');
    const entry = dcLists.channels[picked], channels = entry && entry.list;
    const lk = JSON.stringify([picked, channels ? channels.map((c) => c.id + c.name) : !!(entry && entry.failed), x.channel && x.channel.id, view, x.unread, t.pins]);
    if (lk === listKey) return;
    listKey = lk;
    if (!channels) { list.replaceChildren(h('p.sub.dcHint', null, entry && entry.failed ? 'This server\'s channels could not be read. Trying again...' : 'Loading...')); return; }
    const row = (c) => {
      const on = c.voice ? x.channel && x.channel.id === c.id : view === c.id;
      const count = !c.voice && x.unread && x.unread[c.id];
      const pin = h('span.dcPin' + (dcPinned(t, c.id) ? '.on' : ''), {
        onclick: (e) => {
          e.stopPropagation();
          dcSave(t, () => { t.pins = dcPinned(t, c.id) ? t.pins.filter((p) => p.id !== c.id) : [...(t.pins || []), { id: c.id, name: c.name, guild: picked, voice: c.voice }]; });
        }
      }, String.fromCodePoint(ICONS.pin));
      return h('button.dcChannel' + (on ? '.on' : ''), {
        onclick: () => {
          if (c.voice) { dcViews[t.id] = 'voice'; if (!on) act('discord', 'join', { channel: c.id }); window.update(); }
          else if (view === c.id) { dcViews[t.id] = 'voice'; window.update(); }
          else dcOpenChat(t, c.id, c.name);
        }
      }, icon(c.voice ? 'speaker' : 'chat'), h('span', null, c.name), count ? h('i.badge', null, count > 99 ? '99+' : count) : null, pin);
    };
    const voice = channels.filter((c) => c.voice), text = channels.filter((c) => !c.voice);
    list.replaceChildren(
      ...(voice.length ? [h('span.dcGroup', null, 'Voice'), ...voice.map(row)] : []),
      ...(text.length ? [h('span.dcGroup', null, 'Text'), ...text.map(row)] : []),
      ...(channels.length ? [] : [h('p.sub', null, 'No channels you can see.')]));
  };
  return { node, update };
}

/* ---------- The tile ---------- */

function dcFlags(u) {
  const out = [];
  if (u.serverDeaf) out.push(['speakerOff', 'server']); else if (u.selfDeaf) out.push(['speakerOff', '']);
  if (u.serverMute) out.push(['micOff', 'server']); else if (u.selfMute) out.push(['micOff', '']);
  if (u.camera) out.push(['video', '']);
  if (u.live) out.push(['screen', 'live']);
  return out;
}

function dcDrawFlags(node, u) {
  const key = dcFlags(u).map((f) => f.join(':')).join();
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.replaceChildren(...dcFlags(u).map(([name, kind]) => h('span.icon' + (kind ? '.' + kind : ''), null, String.fromCodePoint(ICONS[name]))));
}

// A pinned channel's button, with the count of its new messages.
const dcTab = (p, on, count, tap) => h('button' + (on ? '.on' : '') + (p.temp ? '.temp' : ''), { onclick: tap }, icon(p.voice ? 'speaker' : 'chat'), h('span', null, p.name), count ? h('i.badge', null, count > 99 ? '99+' : count) : null);

TYPES.discord = {
  fields: [
    ['look', 'Style', 'select', () => [['standard', 'Standard: like Discord, with tabs and channels'], ['compact', 'Compact: bigger buttons and text, less detail']]],
    ['layout', 'Call and chat', 'select', () => [['tabs', 'One at a time (tabs switch)'], ['call', 'Side by side, call bigger'], ['chat', 'Side by side, chat bigger']]],
    ['style', 'People as', 'select', () => [['rows', 'Rows with volume bars'], ['tiles', 'Big tiles']]],
    ['noCards', 'No card behind each person (cards keep names readable over a background)', 'check'],
    ['confirmLeave', 'Tap Leave twice', 'check'],
    ['callLog', 'Show how long you have been in the call, and who joined and left (tap the channel name)', 'check'],
    ['focusOne', 'Offer "Hear mostly them" when you tap a person', 'check'],
    ['words', 'Pop up when a pinned chat says any of these words (commas between them)', 'text'],
    ['later', 'Offer "Later" on notifications: a reminder to answer', 'check']
  ],
  build(t, node, spot) {
    node.classList.add('discord');
    if (!t.noCards) node.classList.add('dcCards');
    // Too small for the call: a few big buttons, and the whole tile over the panel on tap.
    if (spot && (spot.w < 5 || spot.h < 3)) return dcMini(t, node, spot);
    const compact = t.look === 'compact';
    node.classList.toggle('dcCompact', compact);
    if (dcViews[t.id] === undefined) {
      dcViews[t.id] = t.defChat || 'voice';
      if (t.defChat) { dcNames[t.defChat] = t.defChatName; setTimeout(() => dcCan('chat') && act('discord', 'chat', { channel: t.defChat }), 400); }
    }
    const title = h('b'), sub = h('span.sub');
    let armed = 0;
    const leave = press('hangUp', 'Leave voice', () => {
      if (t.confirmLeave && Date.now() - armed > 3000) { armed = Date.now(); leave.classList.add('armed'); toast('Tap Leave again to leave the channel.'); setTimeout(() => leave.classList.remove('armed'), 3000); return; }
      armed = 0;
      leave.classList.remove('armed');
      act('discord', 'leave');
    });
    leave.classList.add('dcLeave'); // red, as in Discord, so it reads as hanging up
    const mic = press('mic', 'Mute microphone', () => act('discord', 'mute', { value: !dc().mute }));
    const deaf = press('headphones', 'Deafen', () => act('discord', 'deafen', { value: !dc().deaf }));
    const cam = press('video', 'Camera', () => (dcCan('video') ? act('discord', 'video') : toast(DC_RECONNECT)));
    const share = press('screen', 'Share your screen', () => (!dcCan('share') ? toast(DC_RECONNECT) : dc().share ? act('discord', 'share') : dcSharePicker()));
    const mode = h('button.dcMode', { onclick: () => act('discord', 'mode', { ptt: !dc().ptt }) });
    // "VA" and "PTT" puzzle people; a tile with room for them says the words in full.
    const modeWords = !compact && !!spot && spot.w >= 7;
    const sounds = press('music', 'Soundboard', () => dcSounds(t));
    const voice = press('settings', 'Your microphone and speakers', dcVoiceSettings);
    const browse = press('list', 'Servers and channels', () => dcBrowse(t));
    const join = press('call', 'Join your default channel', () => t.defVoice && act('discord', 'join', { channel: t.defVoice }));
    join.classList.add('on');
    const tabs = h('div.dcTabs.hStrip'), chips = h('div.dcChips.hStrip'), people = h('div.people'), chat = h('div.dcChat'), note = h('p.problem');
    // One tap to share the full-screen game: with its name where there is room, otherwise the game symbol.
    const gameWide = !!spot && spot.w >= 11, gameName = h('span', { hidden: !gameWide });
    const game = h(gameWide ? 'button.dcMode.dcGame' : 'button.round.dcGame', { hidden: true, onclick: dcShareGame }, icon('game'), gameName);
    const controls = h('div.dcControls', null, mic, deaf, cam, share, game, mode, sounds, voice);
    const missedText = h('span'), missed = h('button.dcMissed', { hidden: true, onclick: dcMissedSheet }, icon('bell'), missedText);
    // Half a screen wide or more: servers and channels sit down the left, so no list needs opening (Standard style only).
    const wide = !compact && !!spot && spot.w >= 12 && spot.h >= 5;
    const side = wide ? dcSide(t) : null;
    const main = wide ? h('div.dcMain') : node;
    // Call and chat side by side when asked for and there is room for both (about 9 cells beside the channel list).
    const room = spot ? spot.w - (wide ? 5 : 0) : 0;
    const split = (t.layout === 'call' || t.layout === 'chat') && room >= 9 && spot.h >= 4;
    const body = h('div.dcBody' + (split ? '.split.' + t.layout + 'Big' : ''), null, people, chat);
    const openDc = appButton('discord'); // while the Discord app is closed (core.js)
    // While Discord is closed, the empty call area says so in its middle, with the button to open it.
    const closedBox = h('div.dcClosedBox', { hidden: true }, h('span.connMark', null, icon('chat')), h('b', null, 'Discord is closed'),
      h('span.sub', null, 'Open it on this PC to see your call and chats here.'), openDc);
    main.append(h('div.top', null, t.callLog ? h('button.dcTitle.dcLogOpen', { onclick: dcLogSheet }, title, sub) : h('div.dcTitle', null, title, sub), missed, browse, join, leave), controls, tabs, chips, body, note, closedBox);
    if (wide) { node.classList.add('dcWide'); node.append(side.node, main); }

    const rows = {};
    let tabKey = '', chipKey = '', peek = { at: 0, users: [], id: '' }, chatKey = '', chatSeen = '', chatAsked = Date.now() - 3500;

    const drawTabs = (x) => {
      const view = dcViews[t.id];
      const pins = t.pins || [];
      const extra = view !== 'voice' && !pins.some((p) => p.id === view) ? [{ id: view, name: dcNames[view] || (dcChat(x, view) || {}).name || 'Chat', voice: false, temp: true }] : [];
      // The voice channel you are in (or your default one): when it is pinned, its tab stands in for the first tab, lit.
      const homeId = x.channel ? x.channel.id : t.defVoice;
      const homePinned = !!homeId && pins.some((p) => p.voice && p.id === homeId);
      const list = [...(homePinned ? [] : [{ id: 'voice', name: x.channel ? x.channel.name : t.defVoiceName || 'Voice', voice: true, home: true }]), ...pins, ...extra];
      const key = JSON.stringify([list, view, x.unread, x.channel && x.channel.id]);
      if (key === tabKey) return;
      tabKey = key;
      tabs.replaceChildren(...list.map((p) => {
        const count = !p.voice && x.unread && x.unread[p.id];
        const on = p.home ? view === 'voice' : p.voice ? view === 'voice' && homeId === p.id : view === p.id;
        return dcTab(p, on, count, () => {
          if (p.home) { dcViews[t.id] = 'voice'; update(); return; }
          if (p.voice) { dcViews[t.id] = 'voice'; update(); if (!x.channel || x.channel.id !== p.id) act('discord', 'join', { channel: p.id }); return; }
          if (view === p.id && p.temp) { dcViews[t.id] = 'voice'; update(); return; }
          dcOpenChat(t, p.id, p.name);
        });
      }));
    };

    const drawChips = (x) => {
      const list = dcViews[t.id] === 'voice' && x.channel ? t.sounds || [] : [];
      const key = JSON.stringify(list);
      if (key === chipKey) return;
      chipKey = key;
      chips.replaceChildren(...list.map((s) => h('button', { onclick: () => dcPlay(s) }, (s.emoji ? s.emoji + ' ' : '') + s.name)));
    };

    const drawPeople = (users, preview) => {
      const tiles = t.style === 'tiles';
      people.classList.toggle('dcTiles', tiles);
      for (const u of users) {
        const id = u.id + (tiles ? ':t' : ':r') + (preview ? ':p' : '');
        if (!rows[id]) {
          const img = h('img', { alt: '' }), flags = h('span.dcFlags');
          if (tiles || preview) {
            const name = h('span.label');
            rows[id] = { node: h('button.dcCard', { onclick: () => !preview && dcPerson(rows[id].u) }, h('span.dcAvatar', null, img), name, flags), img, flags, name };
          } else {
            const f = fader({ label: u.name, img, max: 200, across: true,
              get: (data) => { const me = ((data.discord && data.discord.users) || []).find((p) => p.id === u.id); return me && !me.self ? { value: me.volume, muted: me.muted } : null; },
              set: (value) => act('discord', 'userVolume', { user: u.id, value }), tap: () => dcPerson(rows[id].u) });
            f.node.querySelector('.face').append(flags);
            // Discord's volumes run to 200%, so the normal 100% sits half way: a mark there says so.
            f.node.classList.add('dcVol');
            f.node.append(h('i.dcNormal', { title: '100%: normal volume' }, h('span', null, '100%')));
            rows[id] = { node: f.node, img, flags, name: f.label, f };
          }
          people.append(rows[id].node);
        }
        const r = rows[id];
        r.u = u;
        r.seen = true;
        setImage(r.img, u.avatar);
        if (r.f) r.f.update(S.data);
        r.node.classList.toggle('self', !!u.self);
        r.node.classList.toggle('speaking', !!u.speaking);
        r.node.classList.toggle('mutedForMe', !!u.muted);
        setText(r.name, u.name + (u.self ? ' (you)' : ''));
        dcDrawFlags(r.flags, u);
      }
      for (const id of Object.keys(rows)) { if (!rows[id].seen) { rows[id].node.remove(); delete rows[id]; } else rows[id].seen = false; }
    };

    // The chat list: each message's node is kept while the message is unchanged, so pictures are not fetched again
    // and the list is not rebuilt every second. At most the last 60 messages (the companion keeps no more).
    vScroll(chat);
    const msgNodes = new Map(); // message id -> { sig, node }
    const chatName = h('b'), chatOpen = h('button.pill.quiet', null, 'Open in Discord');
    const chatHead = h('div.dcChatTop', null, icon('chat'), chatName, chatOpen);
    let stick = true; // following the newest message: stays at the bottom as pictures load and messages arrive
    chat.addEventListener('scroll', () => { stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60; }, { passive: true });
    const ctx = {
      lazy: dcLazy(chat),
      grew: () => { if (stick) chat.scrollTop = chat.scrollHeight; },
      jump: (id) => {
        const n = [...chat.querySelectorAll('.dcMsg')].find((x) => x.dataset.id === id);
        if (!n) return toast('That message is further back than the panel shows.');
        n.scrollIntoView({ block: 'center', behavior: 'smooth' });
        n.classList.add('flash');
        setTimeout(() => n.classList.remove('flash'), 1600);
      },
      openChannel: (id, name) => dcOpenChat(t, id, name)
    };

    const drawChat = (x, view) => {
      const c = dcChat(x, view);
      const list = ((c && c.messages) || []).slice(-60);
      const key = view + ':' + (c ? c.name : '') + JSON.stringify(list);
      if (key === chatKey) return;
      chatKey = key;
      if (chatSeen !== view) { for (const v of msgNodes.values()) ctx.lazy.forget(v.node); msgNodes.clear(); stick = true; }
      chatSeen = view;
      setText(chatName, (c && c.name) || dcNames[view] || 'Chat');
      chatOpen.onclick = () => act('discord', 'open', { channel: view, guild: c && c.guild });
      const byId = new Map(list.map((m) => [m.id, m]));
      ctx.byId = byId;
      const want = list.map((m, i) => {
        const p = list[i - 1];
        // Discord runs messages together when the same person writes again within seven minutes, unless it is a reply.
        const same = !!p && p.author === m.author && !m.reply && !DC_SYSTEM[m.type] && !DC_SYSTEM[p.type] && Math.abs(new Date(m.at) - new Date(p.at)) < 420000;
        // A reply's quoted line comes from the message it answers, so that message is part of what decides a redraw.
        const to = m.reply && m.reply.missing ? byId.get(m.reply.id) : null;
        const sig = (same ? 's' : 'n') + JSON.stringify(m) + (to ? JSON.stringify([to.author, to.text, to.avatar, to.color, (to.media || []).length]) : '');
        const had = msgNodes.get(m.id);
        if (had && had.sig === sig) return had.node;
        if (had) ctx.lazy.forget(had.node); // changed: drawn again
        const node = dcMessage(m, same, ctx);
        msgNodes.set(m.id, { sig, node });
        return node;
      });
      const ids = new Set(list.map((m) => m.id));
      for (const [id, v] of [...msgNodes]) if (!ids.has(id)) { ctx.lazy.forget(v.node); msgNodes.delete(id); }
      if (!want.length) want.push(h('p.problem', null, c ? 'No recent messages.' : 'Loading...'));
      // Only what changed moves: the nodes already in place stay put.
      if (chat.firstChild !== chatHead) chat.prepend(chatHead);
      let ref = chatHead.nextSibling;
      for (const n of want) { if (n === ref) ref = ref.nextSibling; else chat.insertBefore(n, ref); }
      while (ref) { const nx = ref.nextSibling; ref.remove(); ref = nx; }
      if (stick) chat.scrollTop = chat.scrollHeight;
    };

    return (d) => {
      const x = d.discord || {}, live = x.status === 'connected';
      const view = live ? dcViews[t.id] : 'voice';
      const inChat = view !== 'voice';
      setText(title, live ? (x.channel ? x.channel.name : 'Not in voice') : 'Discord');
      setText(sub, live && x.channel ? (x.users || []).length + ' in channel' + (t.callLog && x.log && x.log.since ? ', ' + dcSpan(Date.now() - x.log.since) : '') + (x.ptt ? ', push to talk' : '') : '');
      for (const b of [controls, tabs, browse]) b.hidden = !live;
      leave.hidden = !live || !x.channel;
      join.hidden = !live || !!x.channel || !t.defVoice;
      setIcon(mic.firstChild, x.mute || x.deaf ? 'micOff' : 'mic');
      mic.classList.toggle('alert', !!(x.mute || x.deaf));
      deaf.classList.toggle('alert', !!x.deaf);
      cam.classList.toggle('on', !!x.video);
      share.classList.toggle('on', !!x.share);
      cam.classList.toggle('off', !dcCan('video'));
      share.classList.toggle('off', !dcCan('share'));
      const news = live ? dcMissed().length : 0;
      missed.hidden = !news;
      setText(missedText, dcCount(news) + (spot && spot.w >= 6 ? ' missed' : ''));
      missed.setAttribute('aria-label', dcCount(news) + ' missed notifications');
      game.hidden = !(live && x.channel && x.game && !x.share && dcCan('share'));
      if (x.game) { setText(gameName, 'Share ' + x.game.name); game.setAttribute('aria-label', 'Share ' + x.game.name); }
      setText(mode, x.ptt ? (modeWords ? 'Push to talk' : 'PTT') : modeWords ? 'Voice activity' : 'VA');
      mode.classList.toggle('on', !!x.ptt);
      mode.setAttribute('aria-label', x.ptt ? 'Push to talk: tap for voice activity' : 'Voice activity: tap for push to talk');

      if (live) { drawTabs(x); drawChips(x); } else chips.replaceChildren();
      // The servers column waits for Discord's server list: until it has one, it would be an empty grey panel.
      if (side) {
        if (live) side.update(x);
        side.node.hidden = !live || !(dcLists.servers && dcLists.servers.length);
      }
      // Side by side, the chat stays on the one picked last (or the default) while the call stays in view.
      if (view !== 'voice') dcLastChat[t.id] = view;
      const chatView = split ? (view !== 'voice' ? view : dcLastChat[t.id] || t.defChat || '') : inChat ? view : '';
      if (node.isConnected) dcShown.set(t.id, { channel: live && dcCan('chat') ? chatView : '', at: Date.now() }); // told to the companion: dcTell
      if (dcScreen()) { dcLooking(dcScreen()); dcFocusCheck(); } // the panel does both after each reading (checkDiscordNotes)
      chat.hidden = !live || (!chatView && !split);
      people.hidden = !live || (!split && inChat);
      if (live && chatView && dcCan('chat')) {
        // Ask again if the companion does not have it (a restart, or many chats opened since).
        if (!dcChat(x, chatView) && Date.now() - chatAsked > 5000) { chatAsked = Date.now(); dcAsk('chat', { channel: chatView }); }
        drawChat(x, chatView);
        setText(note, '');
        if (!split) return;
      } else if (live && chatView) {
        chat.hidden = true;
        setText(note, DC_RECONNECT);
        if (!split) return;
      } else if (live && split) {
        if (chatKey !== 'empty') { chatKey = 'empty'; chat.replaceChildren(h('p.problem', null, 'Pick a text channel or DM to show its chat here, beside the call.')); }
      } else chatKey = '';
      let users = (live && x.users) || [];
      let preview = false;
      if (live && !x.channel && t.defVoice) {
        // Who is in your usual channel while you are not in voice.
        if (Date.now() - peek.at > 15000 || peek.id !== t.defVoice) {
          peek.at = Date.now(); peek.id = t.defVoice;
          dcAsk('peek', { channel: t.defVoice }).then((list) => { if (list) { peek.users = list; update(); } });
        }
        users = peek.users;
        preview = true;
        setText(title, t.defVoiceName || 'Default channel');
        setText(sub, (users.length ? users.length + ' here now' : 'Nobody here yet') + '. Your default channel');
      }
      drawPeople(users, preview);
      setText(note, live ? (x.channel || users.length ? '' : t.defVoice ? '' : 'Tap the list button to browse servers and join a voice channel.')
        : x.status === 'setup' ? 'Set up Discord once on your PC: open the editor from the tray icon, then Connections.' : x.error || x.problem || 'Discord is closed.');
      if (preview && !users.length) setText(note, '');
      const closed = openDc.show(live || x.status === 'setup' ? {} : d);
      closedBox.hidden = !closed;
      body.hidden = closed;
      note.hidden = closed;
    };
  }
};

// A small Discord tile: who is talking, your pinned channels (tap to join, or to open the chat), mute, deafen and leave,
// and the whole tile over the panel on tap.
function dcMini(t, node, spot) {
  node.classList.add('dcMini');
  node.classList.toggle('dcTiny', spot.w <= 2);
  const title = h('b'), sub = h('span.sub'), faces = h('div.dcFaces');
  const mic = press('mic', 'Mute microphone', () => act('discord', 'mute', { value: !dc().mute }));
  const deaf = press('headphones', 'Deafen', () => act('discord', 'deafen', { value: !dc().deaf }));
  let armed = 0;
  const leave = press('hangUp', 'Leave voice', () => {
    if (t.confirmLeave && Date.now() - armed > 3000) { armed = Date.now(); leave.classList.add('armed'); toast('Tap Leave again to leave the channel.'); setTimeout(() => leave.classList.remove('armed'), 3000); return; }
    armed = 0; leave.classList.remove('armed'); act('discord', 'leave');
  });
  leave.classList.add('dcLeave');
  const join = press('call', 'Join your default channel', () => t.defVoice && act('discord', 'join', { channel: t.defVoice }));
  join.classList.add('on');
  const more = press('full', 'Open the full Discord tile', () => openTileSheet(t, 'Discord'));
  const missedText = h('span'), missed = h('button.dcMissed', { hidden: true, onclick: dcMissedSheet }, icon('bell'), missedText);
  const game = press('game', 'Share your game', dcShareGame);
  const pin = press('pin', 'Pin channels to this tile', () => dcBrowse(t)); // until there is one
  const buttons = h('div.dcControls', null, mic, deaf, game, leave, join, missed, pin, more);
  const tabs = h('div.dcTabs' + (spot.h >= 4 ? '.dcTabsTall' : '.hStrip'));
  const showFaces = spot.h >= 3 && spot.w >= 3;
  const openDc = appButton('discord'); // while the Discord app is closed (core.js)
  node.append(h('button.dcTitle', { onclick: () => openTileSheet(t, 'Discord') }, title, sub), ...(showFaces ? [faces] : []), tabs, buttons, openDc);
  let faceKey = '', tabKey = '';
  return (d) => {
    const x = d.discord || {}, live = x.status === 'connected';
    openDc.show(live || x.status === 'setup' ? {} : d);
    setText(title, live ? (x.channel ? x.channel.name : 'Not in voice') : 'Discord');
    setText(sub, live ? (x.channel ? (x.users || []).length + ' in channel' : t.defVoiceName ? 'Tap the phone to join ' + t.defVoiceName : 'Tap to open') : x.status === 'setup' ? 'Set up in the editor' : 'Discord is closed');
    buttons.hidden = !live;
    const pins = live && spot.h >= 2 ? t.pins || [] : [], here = x.channel ? x.channel.id : '';
    pin.hidden = !!pins.length || !!x.channel || spot.w < 3 || spot.h < 2;
    tabs.hidden = !pins.length;
    node.classList.toggle('dcPins', !!pins.length && spot.h < 3); // two cells high: the line under the name makes room
    const key = JSON.stringify([pins, here, pins.map((p) => (x.unread || {})[p.id])]);
    if (key !== tabKey) {
      tabKey = key;
      tabs.replaceChildren(...pins.map((p) => dcTab(p, p.voice && p.id === here, !p.voice && x.unread && x.unread[p.id], () => {
        if (p.voice && p.id !== here) return act('discord', 'join', { channel: p.id });
        if (p.voice) dcViews[t.id] = 'voice'; else { if (!dcCan('chat')) return toast(DC_RECONNECT); dcOpenChat(t, p.id, p.name); }
        openTileSheet(t, 'Discord');
      })));
    }
    // The count sits on a button where one more fits, and in the text under the name otherwise.
    const news = live ? dcMissed().length : 0, fits = spot.w >= 4 || !x.channel && spot.w >= 3;
    missed.hidden = !news || !fits;
    setText(missedText, dcCount(news));
    missed.setAttribute('aria-label', dcCount(news) + ' missed notifications');
    if (news && !fits) setText(sub, dcCount(news) + ' missed');
    game.hidden = !(live && x.channel && x.game && !x.share && dcCan('share') && spot.w >= 6);
    if (x.game) game.setAttribute('aria-label', 'Share ' + x.game.name);
    mic.hidden = deaf.hidden = !x.channel;
    leave.hidden = !x.channel;
    more.hidden = spot.w <= 2 && !!x.channel; // no room beside three buttons: a tap on the name opens it too
    join.hidden = !!x.channel || !t.defVoice;
    setIcon(mic.firstChild, x.mute || x.deaf ? 'micOff' : 'mic');
    mic.classList.toggle('alert', !!(x.mute || x.deaf));
    deaf.classList.toggle('alert', !!x.deaf);
    if (!showFaces) return;
    const users = (live && x.users) || [];
    // Three cells high with pins there is one row for faces: as many as fit, and how many more.
    const row = pins.length && spot.h === 3 ? Math.floor((spot.w * 85 - 36) / 52) : 12, most = users.length > row && row < 12 ? row - 1 : row;
    const who = JSON.stringify([most, users.map((u) => [u.id, u.avatar, u.speaking, u.selfMute || u.serverMute])]);
    if (who === faceKey) return;
    faceKey = who;
    faces.replaceChildren(...users.slice(0, most).map((u) => {
      const img = h('img', { alt: u.name, title: u.name });
      setImage(img, u.avatar);
      return h('span.dcFace' + (u.speaking ? '.speaking' : '') + (u.selfMute || u.serverMute ? '.muted' : ''), null, img);
    }), ...(users.length > most ? [h('span.sub', null, '+' + (users.length - most))] : []));
  };
}

/* ---------- Notifications, in the middle of whichever page is showing ---------- */

let dcNoteSeen = Date.now(), dcNoteTimer = 0;

function checkDiscordNotes() {
  if (!inWidget || !slotIsReal()) return;
  dcTell();
  dcFocusCheck();
  dcMoreNotes();
  const fresh = (dc().notes || []).filter((n) => n.at > dcNoteSeen && Date.now() - n.at < 30000);
  if (!fresh.length) return;
  if (!$('note').hidden && $('note').querySelector('.dcCall')) return; // a call is ringing there: this waits its turn
  dcNoteSeen = Math.max(...fresh.map((n) => n.at));
  dcShowNote(fresh[fresh.length - 1], fresh.length - 1);
}

// Someone in a channel you watch, and a watched word in a pinned chat. Each shows once on this screen.
let dcJoinSeen = Date.now(), dcHitSeen = Date.now();
const DC_QUIET_KEY = 'cc-dc-not-today';
const dcToday = () => new Date().toDateString();
const dcQuiet = () => { try { const q = JSON.parse(localStorage.getItem(DC_QUIET_KEY)) || {}; return q.day === dcToday() ? q.ids : []; } catch (e) { return []; } };
function dcMoreNotes() {
  if (!$('note').hidden && $('note').querySelector('.dcCall')) return;
  const now = Date.now(), join = (dc().joins || []).filter((j) => j.at > dcJoinSeen && now - j.at < 60000).pop();
  if (join) {
    dcJoinSeen = join.at;
    if (dcAny('watchVoice') && !dcQuiet().includes(join.channel) && (dc().channel || {}).id !== join.channel) return dcShowJoin(join);
  }
  const hit = (dc().hits || []).filter((x) => x.at > dcHitSeen && now - x.at < 30000).pop();
  if (!hit || now - hit.at < 1500) return; // Discord's own notification for it may be a moment behind: that one shows instead
  dcHitSeen = hit.at;
  if (!dcAny('words') || (dc().notes || []).some((n) => n.channel === hit.channel && Math.abs(n.at - hit.at) < 5000)) return;
  const pin = tilesOfType('discord').flatMap((t) => t.pins || []).find((p) => p.id === hit.channel);
  dcShowNote({ at: hit.at, channel: hit.channel, icon: hit.icon, title: hit.author + ' said "' + hit.word + '"' + (pin ? ' in ' + pin.name : ''), body: hit.text }, 0, true);
}
function dcShowJoin(j) {
  if (dcHeld('VOICE', j.people.map((p) => p.name).join(', ') + ' in ' + j.name, () => openSheet(j.name, async () => [{ title: 'Join voice', icon: 'call', tap: () => act('discord', 'join', { channel: j.channel }) }]), 'join:' + j.at)) return; // from the list later, joining takes a tap of its own
  alertSound('discord', 'join:' + j.channel + j.at);
  const box = $('note'), img = h('img', { alt: '' }), names = j.people.map((p) => p.name);
  const close = () => { box.hidden = true; box.dataset.count = 0; clearTimeout(dcNoteTimer); };
  setImage(img, (j.people[0] || {}).avatar);
  box.replaceChildren(h('div.noteCard.dcJoin', null, h('div.noteHead', null, icon('speaker'), h('span', null, 'Discord voice')),
    h('div.noteBody', null, img, h('div', null, h('b', null, names.slice(0, 3).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) + ' more' : '')), h('p', null, (names.length === 1 ? 'is' : 'are') + ' in ' + j.name))),
    h('div.noteButtons', null, h('button.pill.yes', { onclick: () => { act('discord', 'join', { channel: j.channel }); close(); } }, icon('call'), ' Join'),
      h('button.pill.quiet', { onclick: () => { try { localStorage.setItem(DC_QUIET_KEY, JSON.stringify({ day: dcToday(), ids: [...dcQuiet(), j.channel] })); } catch (e) { /* no storage */ } toast('Nothing more about ' + j.name + ' today.'); close(); } }, 'Not today'),
      h('button.pill.quiet', { onclick: close }, 'Dismiss'))));
  box.hidden = false;
  clearTimeout(dcNoteTimer);
  dcNoteTimer = setTimeout(close, 15000);
}

// "Later": a sticky note that rings, with only the person's name on it (never the message).
// Why a note cannot be kept now, or ''. With no notes tile on this page the notes were never asked for: they are here.
async function dcNotesTrouble() {
  if (!S.data.notes) try { const r = await api('state?want=notes'); if (r && r.notes) S.data.notes = r.notes; } catch (e) { /* said below */ }
  return nbTrouble();
}
async function dcLaterSheet(name, where) {
  if (typeof nbTopZ !== 'function') return;
  const no = await dcNotesTrouble();
  if (no) return toast(no);
  const at = (when) => async () => {
    const note = { id: newId(), text: 'Answer ' + name + ' on ' + where, color: 'yellow', size: 'medium', stack: 'TO DO', todo: false, items: [], x: 0.08, y: 0.08, z: nbTopZ(), pinned: false, alarm: when, created: Date.now() };
    if (await act('notes', 'save', { note }) !== undefined) toast('You will be reminded at ' + new Date(when).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '.');
  };
  const now = Date.now(), c = typeof calData === 'function' && calData(), on = c && c.source ? calPick(calUpcoming(c, now), now) : null, meeting = on && calNow(on, now) ? on : null;
  openSheet('Answer ' + name + ' later', async () => [{ title: 'In 30 minutes', icon: 'clock', tap: at(now + 30 * 60000) }, { title: 'In 2 hours', icon: 'clock', tap: at(now + 120 * 60000) },
    meeting ? { title: 'When this meeting ends', sub: calTime(meeting.end), icon: 'calendar', tap: at(meeting.end) } : null].filter(Boolean));
}

// While pop-ups are held (happens.js) it waits on that list, like every other one.
const dcHeld = (word, line, tap, key) => typeof alertHold === 'function' && alertHold('discord', { word, line, tap }, key);
function dcShowNote(n, more, extraNote) {
  if (dcHeld(n.title || 'Discord', n.body || '', () => { dcLook(n.at); dcReadHere(n); }, 'note:' + n.at)) return;
  alertSound('discord', 'note:' + n.at);
  const box = $('note');
  const shown = box.hidden ? 0 : Number(box.dataset.count || 0);
  box.dataset.count = shown + more + 1;
  const close = () => { box.hidden = true; box.dataset.count = 0; clearTimeout(dcNoteTimer); };
  const img = h('img', { alt: '' });
  setImage(img, n.icon);
  const extra = shown + more;
  box.replaceChildren(h('div.noteCard', { onclick: () => { act('discord', 'open', { channel: n.channel }); dcLook(n.at); close(); } },
    h('div.noteHead', null, icon('chat'), h('span', null, extraNote ? 'Discord: a word you watch for' : 'Discord'), extra ? h('span.sub', null, '+' + extra + ' more') : null),
    h('div.noteBody', null, img, h('div', null, h('b', null, n.title), h('p', null, n.body))),
    h('div.noteButtons', null, h('button.pill', null, 'Open in Discord'),
      n.channel && dcCan('chat') ? h('button.pill.quiet.dcRead', { onclick: (e) => { e.stopPropagation(); dcLook(n.at); close(); dcReadHere(n); } }, 'Read here') : null,
      dcAny('later') && typeof nbTopZ === 'function' ? h('button.pill.quiet', { onclick: (e) => { e.stopPropagation(); dcLook(n.at); close(); dcLaterSheet(extraNote ? n.title.split(' said "')[0] : n.title || 'them', 'Discord'); } }, 'Later') : null, h('button.pill.quiet', { onclick: (e) => { e.stopPropagation(); dcLook(n.at); close(); } }, 'Dismiss'))));
  box.hidden = false;
  clearTimeout(dcNoteTimer);
  dcNoteTimer = setTimeout(close, 12000);
}

/* ---------- Top bar part (bar.js): who is in your voice channel, with mute and deafen ---------- */
barPart('discord', { label: 'Voice channel: faces, mute and deafen', group: 'Discord', icon: 'headphones', cells: 5,
  fields: [['noButtons', 'Hide mute and deafen', 'check']],
  render(node, x) {
    const heads = h('span.bpHeads'), openDc = appButton('discord');
    const mic = press('mic', 'Mute microphone', () => act('discord', 'mute', { value: !dc().mute }));
    const deaf = press('headphones', 'Deafen', () => act('discord', 'deafen', { value: !dc().deaf }));
    node.append(heads, ...(x.noButtons ? [] : [mic, deaf]), openDc); // append() would write a null as the word "null"
    let key = '';
    return (d) => {
      const v = d.discord || {}, live = v.status === 'connected' && !!v.channel;
      openDc.show(v.status === 'connected' || v.status === 'setup' ? {} : d);
      heads.hidden = mic.hidden = deaf.hidden = !live;
      node.hidden = !live && openDc.hidden;
      if (!live) return;
      const users = (v.users || []).slice(0, 6);
      const next = users.map((u) => u.id + (u.speaking ? '*' : '')).join(',');
      if (next !== key) {
        key = next;
        heads.replaceChildren(...users.map((u) => h('img' + (u.speaking ? '.speaking' : ''), { src: u.avatar || '', alt: '' })));
      }
      setIcon(mic.firstChild, v.mute || v.deaf ? 'micOff' : 'mic');
      mic.classList.toggle('alert', !!(v.mute || v.deaf));
      deaf.classList.toggle('alert', !!v.deaf);
    };
  } });

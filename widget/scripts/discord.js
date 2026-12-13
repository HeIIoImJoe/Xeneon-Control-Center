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

function dcOpenChat(t, channel, name) {
  if (name) dcNames[channel] = name;
  if (!dcCan('chat')) return toast(DC_RECONNECT);
  if (t) { dcViews[t.id] = channel; update(); }
  act('discord', 'chat', { channel });
}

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
      : { title: 'Pin as a tab', sub: c.voice ? 'Tap the tab to join' : 'Shows new messages on the tab', icon: 'pin', tap: () => dcSave(t, () => { t.pins = [...(t.pins || []), pin]; }) },
    t[def] === c.id
      ? { title: c.voice ? 'Stop using as the default' : 'Stop opening on load', icon: 'remove', tap: () => dcSave(t, () => { delete t[def]; delete t[def + 'Name']; }) }
      : { title: c.voice ? 'Make the default voice channel' : 'Open this chat on load', sub: c.voice ? 'Shown while you are not in voice' : 'The tile starts on this chat', icon: 'star', tap: () => dcSave(t, () => { t[def] = c.id; t[def + 'Name'] = c.name; }) }
  ], true);
}

menus.discord = ['Discord', 'call', () => dcBrowse(null)];

/* ---------- Choosing what to share ---------- */

function dcSharePicker() {
  if (!dc().channel) return toast('Join a voice channel first.');
  openSheet('Share your screen', async () => [
    { heading: 'Open apps', note: 'Games go live straight away; for other apps Discord asks you to pick the window on your PC' },
    ...((await act('discord', 'windows')) || []).map((w) => ({ title: w.app, sub: w.title, icon: 'apps', tap: async () => {
      toast('Asking Discord to share ' + w.app + '...');
      // Discord only starts a recognised game this way; otherwise the companion opens Discord's picker instead.
      if ((await act('discord', 'share', { pid: w.pid })) === 'picker') toast('Discord only starts games directly. Pick ' + w.app + ' in Discord on your PC.');
    } })),
    { heading: 'Something else', note: 'A whole screen, or an app not listed here' },
    { title: 'Choose in Discord', sub: 'Opens Discord\'s own picker on your PC', icon: 'screen', tap: async () => { await act('discord', 'share'); toast('Pick what to share in Discord on your PC.'); } }
  ]);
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
  const mute = h('button.pill', { onclick: () => { const p = me(S.data); if (p) act('discord', 'userMute', { user: u.id, value: !p.muted }); } });
  const reset = h('button.pill.quiet', { onclick: () => act('discord', 'userReset', { user: u.id }) }, 'Reset to 100%');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, u.name)),
    h('div.dcPerson', null, img, f.node, h('div.dcButtons', null, mute, reset), h('p.sub', null, 'Only changes what you hear. Drag the bar for 0 to 200%.')));
  const tick = () => {
    if (!at.node.isConnected) return clearInterval(timer);
    f.update(S.data);
    const p = me(S.data);
    if (!p) return at.close();
    setText(mute, p.muted ? 'Unmute for me' : 'Mute for me');
  };
  const timer = setInterval(tick, 250);
  tick();
}

/* ---------- Pictures, videos and GIFs in messages ---------- */

// Small pictures under a message; tapping one opens it in a pop-up, with a button for the PC's browser.
function dcMedia(m) {
  const items = (m.media || []).filter((x) => x.thumb || x.kind === 'file');
  if (!items.length) return null;
  return h('div.dcMedia', null, items.map((x) => {
    const browse = ['Open in browser', () => act('discord', 'browse', { url: x.url }).then((r) => { if (r !== undefined) toast('Opened in your browser on the PC'); })];
    if (x.kind === 'file') return h('button.dcFile', { onclick: browse[1] }, icon('file'), h('span', null, x.name || 'File'));
    const ratio = x.w > 0 && x.h > 0 ? x.w / x.h : 16 / 9;
    // The resized copy first, then the original, then an icon.
    const pic = h('img', { src: x.thumb, alt: x.name || '', onerror: () => {
      if (x.kind === 'image' && pic.src !== x.url) { pic.src = x.url; return; }
      pic.replaceWith(icon(x.kind === 'video' ? 'video' : 'picture'));
    } });
    const open = () => {
      if (x.kind === 'link') return browse[1]();
      mediaPopup(m.author + (x.name ? ', ' + x.name : ''), x.url, x.kind === 'video' || x.kind === 'gif', [browse]);
      // GIFs loop silently, as in Discord.
      const v = $('sheet').querySelector('.player video:last-of-type');
      if (v && x.kind === 'gif') { v.loop = true; v.muted = true; v.controls = false; }
    };
    return h('button.dcPic.' + x.kind, { onclick: open, style: { aspectRatio: String(Math.max(0.5, Math.min(2.4, ratio))) } }, pic,
      x.kind === 'video' || x.kind === 'link' ? h('span.dcPlay', null, icon('play')) : x.kind === 'gif' ? h('span.dcBadge', null, 'GIF') : null);
  }));
}

/* ---------- Your own microphone and speakers in Discord ---------- */

function dcVoiceSettings() {
  const at = sheetLayer();
  const side = (key, label, ic, max) => fader({ label, icon: ic, max, across: true,
    get: (data) => { const v = data.discord && data.discord[key]; return v ? { value: v.volume, muted: false } : null; },
    set: (value) => act('discord', key + 'Volume', { value }) });
  const mic = side('input', 'Microphone volume', 'mic', 100), out = side('output', 'Speaker volume', 'speaker', 200);
  const lists = h('div.dcDevices');
  let key = '';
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
    h('div.dcVoiceScroll', null, h('div.dcVoice', null, mic.node, out.node, h('p.sub', null, 'These change Discord itself: your microphone level for everyone, and how loud Discord plays for you (up to 200%).')), lists));
  const tick = () => {
    if (!at.node.isConnected) return clearInterval(timer);
    mic.update(S.data);
    out.update(S.data);
    drawLists();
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
    if (entry && (entry.loading || Date.now() - entry.at < 300000)) return;
    dcLists.channels[id] = Object.assign(entry || { list: null }, { loading: true });
    dcAsk('channels', { server: id }).then((list) => { dcLists.channels[id] = { list: list || [], at: Date.now(), loading: false }; update(); });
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
    const lk = JSON.stringify([picked, channels && channels.length, x.channel && x.channel.id, view, x.unread, t.pins]);
    if (lk === listKey) return;
    listKey = lk;
    if (!channels) { list.replaceChildren(h('p.sub', null, 'Loading...')); return; }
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

TYPES.discord = {
  fields: [
    ['look', 'Style', 'select', () => [['standard', 'Standard: like Discord, with tabs and channels'], ['compact', 'Compact: bigger buttons and text, less detail']]],
    ['layout', 'Call and chat', 'select', () => [['tabs', 'One at a time (tabs switch)'], ['call', 'Side by side, call bigger'], ['chat', 'Side by side, chat bigger']]],
    ['style', 'People as', 'select', () => [['rows', 'Rows with volume bars'], ['tiles', 'Big tiles']]],
    ['noCards', 'No card behind each person (cards keep names readable over a background)', 'check'],
    ['confirmLeave', 'Tap Leave twice', 'check']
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
    const mic = press('mic', 'Mute microphone', () => act('discord', 'mute', { value: !dc().mute }));
    const deaf = press('headphones', 'Deafen', () => act('discord', 'deafen', { value: !dc().deaf }));
    const cam = press('video', 'Camera', () => (dcCan('video') ? act('discord', 'video') : toast(DC_RECONNECT)));
    const share = press('screen', 'Share your screen', () => (!dcCan('share') ? toast(DC_RECONNECT) : dc().share ? act('discord', 'share') : dcSharePicker()));
    const mode = h('button.dcMode', { onclick: () => act('discord', 'mode', { ptt: !dc().ptt }) });
    const sounds = press('music', 'Soundboard', () => dcSounds(t));
    const voice = press('settings', 'Your microphone and speakers', dcVoiceSettings);
    const browse = press('list', 'Servers and channels', () => dcBrowse(t));
    const join = press('call', 'Join your default channel', () => t.defVoice && act('discord', 'join', { channel: t.defVoice }));
    join.classList.add('on');
    const tabs = h('div.dcTabs.hStrip'), chips = h('div.dcChips.hStrip'), people = h('div.people'), chat = h('div.dcChat'), note = h('p.problem');
    const controls = h('div.dcControls', null, mic, deaf, cam, share, mode, sounds, voice);
    // Half a screen wide or more: servers and channels sit down the left, so no list needs opening (Standard style only).
    const wide = !compact && !!spot && spot.w >= 12 && spot.h >= 5;
    const side = wide ? dcSide(t) : null;
    const main = wide ? h('div.dcMain') : node;
    // Call and chat side by side when asked for and there is room for both (about 9 cells beside the channel list).
    const room = spot ? spot.w - (wide ? 5 : 0) : 0;
    const split = (t.layout === 'call' || t.layout === 'chat') && room >= 9 && spot.h >= 4;
    const body = h('div.dcBody' + (split ? '.split.' + t.layout + 'Big' : ''), null, people, chat);
    const openDc = appButton('discord'); // while the Discord app is closed (core.js)
    main.append(h('div.top', null, h('div.dcTitle', null, title, sub), browse, join, leave), controls, tabs, chips, body, note, openDc);
    if (wide) { node.classList.add('dcWide'); node.append(side.node, main); }

    const rows = {};
    let tabKey = '', chipKey = '', pinKey = '', pinSent = 0, peek = { at: 0, users: [], id: '' }, chatKey = '', chatSeen = '', chatAsked = Date.now();

    const drawTabs = (x) => {
      const view = dcViews[t.id];
      const pins = t.pins || [];
      const extra = view !== 'voice' && !pins.some((p) => p.id === view) ? [{ id: view, name: dcNames[view] || (x.chat && x.chat.id === view && x.chat.name) || 'Chat', voice: false, temp: true }] : [];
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
        return h('button' + (on ? '.on' : '') + (p.temp ? '.temp' : ''), {
          onclick: () => {
            if (p.home) { dcViews[t.id] = 'voice'; update(); return; }
            if (p.voice) { dcViews[t.id] = 'voice'; update(); if (!x.channel || x.channel.id !== p.id) act('discord', 'join', { channel: p.id }); return; }
            if (view === p.id && p.temp) { dcViews[t.id] = 'voice'; update(); return; }
            dcOpenChat(t, p.id, p.name);
          }
        }, icon(p.voice ? 'speaker' : 'chat'), h('span', null, p.name), count ? h('i.badge', null, count > 99 ? '99+' : count) : null);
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

    const drawChat = (x, view) => {
      const c = x.chat && x.chat.id === view ? x.chat : null;
      const list = (c && c.messages) || [];
      const key = view + ':' + list.map((m) => m.id + m.text.length + '.' + (m.media || []).length).join();
      if (key === chatKey) return;
      chatKey = key;
      const atBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60 || chatSeen !== view;
      chatSeen = view;
      const head = h('div.dcChatTop', null, icon('chat'), h('b', null, (c && c.name) || dcNames[view] || 'Chat'),
        h('button.pill.quiet', { onclick: () => act('discord', 'open', { channel: view, guild: c && c.guild }) }, 'Open in Discord'));
      const items = list.map((m, i) => {
        const same = i > 0 && list[i - 1].author === m.author;
        return h('div.dcMsg' + (same ? '.same' : ''), null,
          same ? h('span.dcGap') : h('img', { src: m.avatar, alt: '' }),
          h('div', null, same ? null : h('div.dcWho', null, h('b', { style: m.color ? { color: m.color } : {} }, m.author), h('span.sub', null, dcTime(m.at))),
            m.text ? h('p', null, m.text) : null, dcMedia(m)));
      });
      chat.replaceChildren(head, ...(items.length ? items : [h('p.problem', null, c ? 'No recent messages.' : 'Loading...')]));
      if (atBottom) chat.scrollTop = chat.scrollHeight;
    };

    return (d) => {
      const x = d.discord || {}, live = x.status === 'connected';
      const view = live ? dcViews[t.id] : 'voice';
      const inChat = view !== 'voice';
      setText(title, live ? (x.channel ? x.channel.name : 'Not in voice') : 'Discord');
      setText(sub, live && x.channel ? (x.users || []).length + ' in channel' + (x.ptt ? ', push to talk' : '') : '');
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
      setText(mode, x.ptt ? 'PTT' : 'VA');
      mode.classList.toggle('on', !!x.ptt);
      mode.setAttribute('aria-label', x.ptt ? 'Push to talk: tap for voice activity' : 'Voice activity: tap for push to talk');

      // The companion watches pinned chats for new messages; tell it which ones now and then, as it forgets on restart.
      const textPins = (t.pins || []).filter((p) => !p.voice).map((p) => p.id);
      if (live && (textPins.join() !== pinKey || Date.now() - pinSent > 60000)) { pinKey = textPins.join(); pinSent = Date.now(); dcAsk('pins', { channels: textPins }); }

      if (live) { drawTabs(x); drawChips(x); } else chips.replaceChildren();
      if (side) { side.node.hidden = !live; if (live) side.update(x); }
      // Side by side, the chat stays on the one picked last (or the default) while the call stays in view.
      if (view !== 'voice') dcLastChat[t.id] = view;
      const chatView = split ? (view !== 'voice' ? view : dcLastChat[t.id] || t.defChat || '') : inChat ? view : '';
      chat.hidden = !live || (!chatView && !split);
      people.hidden = !live || (!split && inChat);
      if (live && chatView && dcCan('chat')) {
        // The companion keeps one chat open; ask again if it has another (another tile, or a restart).
        if ((!x.chat || x.chat.id !== chatView) && Date.now() - chatAsked > 5000) { chatAsked = Date.now(); dcAsk('chat', { channel: chatView }); }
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
        if (Date.now() - peek.at > 5000 || peek.id !== t.defVoice) {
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
      openDc.show(live || x.status === 'setup' ? {} : d);
    };
  }
};

// A small Discord tile: who is talking, mute, deafen and leave, and the whole tile over the panel on tap.
function dcMini(t, node, spot) {
  node.classList.add('dcMini');
  const title = h('b'), sub = h('span.sub'), faces = h('div.dcFaces');
  const mic = press('mic', 'Mute microphone', () => act('discord', 'mute', { value: !dc().mute }));
  const deaf = press('headphones', 'Deafen', () => act('discord', 'deafen', { value: !dc().deaf }));
  const leave = press('hangUp', 'Leave voice', () => act('discord', 'leave'));
  const join = press('call', 'Join your default channel', () => t.defVoice && act('discord', 'join', { channel: t.defVoice }));
  join.classList.add('on');
  const more = press('full', 'Open the full Discord tile', () => openTileSheet(t, 'Discord'));
  const buttons = h('div.dcControls', null, mic, deaf, leave, join, more);
  const showFaces = spot.h >= 3 && spot.w >= 3;
  const openDc = appButton('discord'); // while the Discord app is closed (core.js)
  node.append(h('button.dcTitle', { onclick: () => openTileSheet(t, 'Discord') }, title, sub), ...(showFaces ? [faces] : []), buttons, openDc);
  let faceKey = '';
  return (d) => {
    const x = d.discord || {}, live = x.status === 'connected';
    openDc.show(live || x.status === 'setup' ? {} : d);
    setText(title, live ? (x.channel ? x.channel.name : 'Not in voice') : 'Discord');
    setText(sub, live ? (x.channel ? (x.users || []).length + ' in channel' : t.defVoiceName ? 'Tap the phone to join ' + t.defVoiceName : 'Tap to open') : x.status === 'setup' ? 'Set up in the editor' : 'Discord is closed');
    buttons.hidden = !live;
    mic.hidden = deaf.hidden = !x.channel;
    leave.hidden = !x.channel;
    join.hidden = !!x.channel || !t.defVoice;
    setIcon(mic.firstChild, x.mute || x.deaf ? 'micOff' : 'mic');
    mic.classList.toggle('alert', !!(x.mute || x.deaf));
    deaf.classList.toggle('alert', !!x.deaf);
    if (!showFaces) return;
    const users = (live && x.users) || [];
    const key = JSON.stringify(users.map((u) => [u.id, u.avatar, u.speaking, u.selfMute || u.serverMute]));
    if (key === faceKey) return;
    faceKey = key;
    faces.replaceChildren(...users.slice(0, 12).map((u) => {
      const img = h('img', { alt: u.name, title: u.name });
      setImage(img, u.avatar);
      return h('span.dcFace' + (u.speaking ? '.speaking' : '') + (u.selfMute || u.serverMute ? '.muted' : ''), null, img);
    }), ...(users.length > 12 ? [h('span.sub', null, '+' + (users.length - 12))] : []));
  };
}

/* ---------- Notifications, in the middle of whichever page is showing ---------- */

let dcNoteSeen = Date.now(), dcNoteTimer = 0;

function checkDiscordNotes() {
  if (!inWidget || !slotIsReal()) return;
  const fresh = (dc().notes || []).filter((n) => n.at > dcNoteSeen && Date.now() - n.at < 30000);
  if (!fresh.length) return;
  dcNoteSeen = Math.max(...fresh.map((n) => n.at));
  dcShowNote(fresh[fresh.length - 1], fresh.length - 1);
}

function dcShowNote(n, more) {
  alertSound('discord', 'note:' + n.at);
  const box = $('note');
  const shown = box.hidden ? 0 : Number(box.dataset.count || 0);
  box.dataset.count = shown + more + 1;
  const close = () => { box.hidden = true; box.dataset.count = 0; clearTimeout(dcNoteTimer); };
  const img = h('img', { alt: '' });
  setImage(img, n.icon);
  const extra = shown + more;
  box.replaceChildren(h('div.noteCard', { onclick: () => { act('discord', 'open', { channel: n.channel }); close(); } },
    h('div.noteHead', null, icon('chat'), h('span', null, 'Discord'), extra ? h('span.sub', null, '+' + extra + ' more') : null),
    h('div.noteBody', null, img, h('div', null, h('b', null, n.title), h('p', null, n.body))),
    h('div.noteButtons', null, h('button.pill', null, 'Open in Discord'), h('button.pill.quiet', { onclick: (e) => { e.stopPropagation(); close(); } }, 'Dismiss'))));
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

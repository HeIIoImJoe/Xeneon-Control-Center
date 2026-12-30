// Chat moderation for Twitch and Kick (with streams.js; the companion side is companion\StreamsMod.cs).
// For channels where the signed-in person is the broadcaster or a moderator, through the platforms' official APIs:
//   a tap (or long press) on a message opens the chatter's card: delete (with 5 seconds to undo), timeouts (with undo),
//   ban (asks first), unban, warn, copy the name, the account's age, follow age, any ban, and what they said this session;
//   the channel's tools: chat modes, clear chat, shoutout, raid, AutoMod's held messages, unban requests;
//   a moderator view for chat tiles: compact, with filters and the held messages on top;
//   blocked terms for each channel, highlighted. Nothing is done automatically unless the person turns on the
//   auto-timeout rule for that channel (off unless they do). Every action shows who it acts as, and a tool shows only
//   when the sign-in holds its scope. The actions taken are logged on this PC (not in the diagnostic report).
// Layout: S.config.streams.mod = { 'twitch:name': { terms: [...], autoTimeout, seconds } }.

const stHas = (p, scope) => ((stData()[p] || {}).scopes || []).includes(scope);
const stActingAs = (p) => { const x = stData()[p] || {}; return x.name || x.login || ''; };

// Whether the person may moderate a channel. Twitch says which channels they moderate (modOf, for the chats showing);
// Kick cannot say, so Kick's tools show with a Kick sign-in that has moderation, and Kick refuses if they are not a moderator.
function stCanMod(p, ch) {
  const s = stData();
  if (p === 'twitch') return !!(s.twitch && s.twitch.signedIn && (s.twitch.modOf || []).includes(ch));
  return !!(s.kick && s.kick.signedIn && (stHas('kick', 'moderation:ban') || stHas('kick', 'moderation:chat_message:manage')));
}
const ST_SCOPE = {
  twitch: { delete: 'moderator:manage:chat_messages', clear: 'moderator:manage:chat_messages', timeout: 'moderator:manage:banned_users', ban: 'moderator:manage:banned_users',
    unban: 'moderator:manage:banned_users', warn: 'moderator:manage:warnings', settings: 'moderator:manage:chat_settings', shoutout: 'moderator:manage:shoutouts',
    raid: 'channel:manage:raids', automod: 'moderator:manage:automod', unbanRequest: 'moderator:manage:unban_requests' },
  kick: { delete: 'moderation:chat_message:manage', timeout: 'moderation:ban', ban: 'moderation:ban', unban: 'moderation:ban' }
};
const stMayDo = (p, ch, what) => stCanMod(p, ch) && !!ST_SCOPE[p][what] && stHas(p, ST_SCOPE[p][what]);

const stModCfg = (key) => (((S.config && S.config.streams) || {}).mod || {})[key] || {};
function stSetModCfg(key, patch) {
  const c = stCfg();
  c.mod = { ...(c.mod || {}) };
  c.mod[key] = { ...(c.mod[key] || {}), ...patch };
  save();
}

// One moderation action, through the companion; true when it worked (a refusal shows as a toast).
async function stModAct(p, ch, what, args) {
  return !!(await act('streams', 'mod', { p, channel: ch, what, ...args }));
}

/* ---------- Blocked terms: highlighted; an auto-timeout only when its rule is on ---------- */

const stTermCache = new Map();
function stTermRegex(term) {
  let r = stTermCache.get(term);
  if (!r) {
    // A term matches as a whole word or phrase; * stands for any letters (spam*).
    const body = term.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[\\p{L}\\p{N}_]*');
    r = new RegExp('(?:^|[^\\p{L}\\p{N}_])' + body + '(?:$|[^\\p{L}\\p{N}_])', 'iu');
    if (stTermCache.size > 500) stTermCache.clear();
    stTermCache.set(term, r);
  }
  return r;
}

function stTermsCheck(msg) {
  const cfg = stModCfg(msg.key), terms = cfg.terms || [];
  if (!terms.length) return;
  const hit = terms.find((term) => { try { return stTermRegex(term).test(msg.text); } catch (e) { return false; } });
  if (!hit) return;
  msg.flag = hit;
  // The rule the person turned on: never for moderators, the broadcaster or themselves; one screen acts (the
  // companion checks the rule again and acts once per message, whichever screens ask).
  if (!cfg.autoTimeout || !msg.uid || !stMayDo(msg.p, msg.ch, 'timeout')) return;
  if (msg.badges.some((b) => /^(broadcaster|moderator|staff|admin|vip)\//.test(b))) return;
  if (msg.login && msg.login.toLowerCase() === String((stData()[msg.p] || {}).login || '').toLowerCase()) return;
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  api('do', { service: 'streams', action: 'mod', args: { p: msg.p, channel: msg.ch, what: 'timeout', seconds: cfg.seconds || 600, reason: 'Blocked term',
    user: msg.uid, userName: msg.user, message: msg.id, auto: true } }).catch((e) => console.warn('auto-timeout:', e && e.message));
}

/* ---------- Filters for the moderator view ---------- */

const ST_FILTERS = {
  first: { label: 'First-timers', test: (m) => m.kind === 'msg' && !!m.first },
  links: { label: 'Links', test: (m) => m.kind === 'msg' && /https?:\/\/|www\.|\b[\w-]+\.(?:com|tv|gg|net|org|io|ly|me|co|xyz|app|link)\b/i.test(m.text || '') },
  mentions: { label: 'Mentions', test: (m) => m.kind === 'msg' && !!m.hit },
  questions: { label: 'Questions', test: (m) => m.kind === 'msg' && /[?？]/.test((m.text || '').replace(/https?:\/\/\S+/g, '')) },
  flagged: { label: 'Flagged', test: (m) => m.kind === 'msg' && !!m.flag }
};

/* ---------- Undo: 5 seconds to change one's mind ---------- */

function stUndoBar(text, onUndo, onEnd) {
  let box = $('stUndoBox');
  if (!box) { box = h('div.noSwipe', { id: 'stUndoBox' }); $('stage').append(box); }
  let done = false;
  const bar = h('div.stUndo', null, h('span', null, text), h('button.pill', { onclick: () => { if (done) return; done = true; clearTimeout(timer); bar.remove(); onUndo(); } }, 'Undo'));
  const timer = setTimeout(() => { if (done) return; done = true; bar.remove(); if (onEnd) onEnd(); }, 5000);
  box.append(bar);
}

const stLinesOf = (msg) => document.querySelectorAll('.stLine[data-key="' + CSS.escape(msg.key) + '"][data-id="' + CSS.escape(msg.id) + '"]');

// Deleting waits 5 seconds (neither site can bring a deleted message back), so Undo simply does not send it.
function stDeleteSoon(msg) {
  stLinesOf(msg).forEach((n) => n.classList.add('pendingDelete'));
  stUndoBar('Deleting ' + msg.user + '\'s message', () => stLinesOf(msg).forEach((n) => n.classList.remove('pendingDelete')),
    async () => { if (!await stModAct(msg.p, msg.ch, 'delete', { message: msg.id, user: msg.uid, userName: msg.user })) stLinesOf(msg).forEach((n) => n.classList.remove('pendingDelete')); });
}

// Bans and timeouts seen in chat while the panel is open, by "site:channel|user id". Both sites end a timeout with an
// unban, so the companion's Undo refuses when the chatter already had one of these (it would lift that too).
const stSanctionsSeen = new Set();
stChat.listeners.add((e) => {
  if (e.type !== 'clear' || !e.user) return;
  stSanctionsSeen.add(e.key + '|' + e.user);
  if (stSanctionsSeen.size > 2000) stSanctionsSeen.delete(stSanctionsSeen.values().next().value);
});

// A timeout starts at once; Undo lifts only that timeout (the companion checks, see StreamsMod.cs undoTimeout).
async function stTimeout(msg, seconds, reason) {
  const before = stSanctionsSeen.has(msg.key + '|' + msg.uid);
  if (!await stModAct(msg.p, msg.ch, 'timeout', { user: msg.uid, userName: msg.user, seconds, reason, message: msg.id, before })) return;
  stUndoBar(msg.user + ' is timed out for ' + stDuration(seconds), async () => { if (await stModAct(msg.p, msg.ch, 'undoTimeout', { user: msg.uid, userName: msg.user })) toast('The timeout is lifted.'); });
}

function stDuration(s) {
  return s < 60 ? s + ' s' : s < 3600 ? Math.round(s / 60) + ' min' : s < 86400 ? Math.round(s / 3600) + ' h' : Math.round(s / 86400) + (s >= 172800 ? ' days' : ' day');
}

function stAge(ms) {
  const d = Math.max(0, (Date.now() - ms) / 86400000);
  if (d < 1) return 'today';
  if (d < 31) return Math.floor(d) + (d >= 2 ? ' days' : ' day');
  if (d < 365) return Math.floor(d / 30.4) + (d >= 60.8 ? ' months' : ' month');
  const y = Math.floor(d / 365.25), m = Math.floor((d - y * 365.25) / 30.4);
  return y + (y > 1 ? ' years' : ' year') + (m ? ' ' + m + (m > 1 ? ' months' : ' month') : '');
}

/* ---------- Sheets ---------- */

// A sheet of our own (or a layer over the sheet showing, so Back returns to it).
function stSheet(title, layered) {
  const at = layered ? sheetLayer() : (() => { const sheet = $('sheet'); sheet.replaceChildren(); sheet.classList.remove('full', 'wide'); sheet.hidden = false; return { node: sheet, close: closeSheet }; })();
  const body = h('div.stModSheet');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, title)), body);
  return { close: at.close, body };
}

// A button that asks for a second tap before it acts.
function stConfirmButton(label, again, cls, run) {
  let armed = false, timer = 0;
  const b = h('button.pill' + (cls || ''), { onclick: () => {
    if (!armed) { armed = true; setText(b, again); b.classList.add('armed'); timer = setTimeout(() => { armed = false; setText(b, label); b.classList.remove('armed'); }, 4000); return; }
    clearTimeout(timer); armed = false; setText(b, label); b.classList.remove('armed'); run();
  } }, label);
  return b;
}

/* ---------- The chatter's card (a tap on a message) ---------- */

const ST_TIMEOUTS = [[60, '60 s'], [600, '10 min'], [3600, '1 h'], [86400, '24 h']];

function stModCard(msg, layered, keep) {
  const { p, ch, key } = msg;
  const { close, body } = stSheet(msg.user + ' in ' + ch, !!layered);
  const pic = h('img.stCardPic', { alt: '' });
  pic.style.visibility = 'hidden';
  const facts = h('div.stFacts', null, h('span.sub', null, 'Looking up the account...'));
  body.append(h('div.stCardHead', null, h('span.stAvatarBox', { 'data-site': p, 'data-letter': (msg.user || '?')[0].toUpperCase() }, pic),
    h('div.stCardWho', null, h('b', null, msg.user, ' ', h('span.stSite', { 'data-site': p }, ST_SITES[p])), facts)));
  body.append(h('div.stSaid', null, h('span.stTime', null, new Date(msg.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })), ' ',
    ...stParts(msg.parts || [msg.text]), msg.first ? h('span.stFirst', null, 'First message') : null, msg.flag ? h('span.stFlagTag', null, 'Blocked term: ' + msg.flag) : null));

  if (keep && msg.kind === 'msg') body.append(h('div.stCardRow', null, stIsKept(msg) ? h('button.pill.quiet.stKeep', { onclick: () => { stAnswered(msg); close(); } }, icon('check'), h('span', null, 'Answered'))
    : h('button.pill.stKeep', { onclick: () => { stKept.push(msg); stEmit({ type: 'kept' }); close(); } }, icon('pin'), h('span', null, 'Keep to answer'))));

  // Moderation, for a channel the person moderates, each action only when the sign-in allows it.
  if (stCanMod(p, ch)) {
    const may = (what) => stMayDo(p, ch, what);
    const reason = h('input.stReason', { type: 'text', maxLength: p === 'kick' ? 100 : 500, 'aria-label': 'Reason',
      placeholder: 'Reason (optional' + (p === 'twitch' ? '; the chatter sees it' : '') + ')' });
    const tools = h('div.stCardTools');
    tools.append(h('p.stActing', null, 'Acting as ', h('b', null, stActingAs(p) || 'you'), ' on ' + ST_SITES[p] + (p === 'kick' ? ' (Kick refuses if you are not a moderator here)' : '')));
    if (may('timeout') || may('ban') || may('warn')) tools.append(reason);
    const row = h('div.stCardRow');
    if (may('delete') && msg.kind === 'msg') row.append(h('button.pill', { onclick: () => { close(); stDeleteSoon(msg); } }, icon('trash'), h('span', null, 'Delete')));
    if (may('unban')) row.append(h('button.pill.quiet', { onclick: async () => { if (await stModAct(p, ch, 'unban', { user: msg.uid, userName: msg.user })) toast(msg.user + ' is unbanned.'); } }, 'Unban'));
    if (may('warn')) row.append(h('button.pill.quiet', { onclick: async () => {
      if (!reason.value.trim()) { reason.focus(); return toast('A warning needs a reason: the chatter sees it and must acknowledge it.'); }
      if (await stModAct(p, ch, 'warn', { user: msg.uid, userName: msg.user, reason: reason.value })) { toast(msg.user + ' is warned.'); close(); }
    } }, 'Warn'));
    if (may('ban')) row.append(stConfirmButton('Ban', 'Tap again to ban ' + msg.user, '.danger', async () => {
      if (await stModAct(p, ch, 'ban', { user: msg.uid, userName: msg.user, reason: reason.value })) { toast(msg.user + ' is banned.'); close(); }
    }));
    if (row.childElementCount) tools.append(row);
    if (may('timeout')) {
      const most = p === 'kick' ? 7 * 86400 : 14 * 86400;
      const amount = h('input.stAmount', { type: 'number', min: 1, max: 999, value: 5, 'aria-label': 'Timeout length' });
      const unit = h('select', { 'aria-label': 'Unit' }, h('option', { value: 60 }, 'minutes'), h('option', { value: 3600 }, 'hours'), h('option', { value: 86400 }, 'days'));
      const go = (seconds) => { close(); stTimeout(msg, Math.max(1, Math.min(most, Math.round(seconds))), reason.value); };
      tools.append(h('div.stCardRow', null, h('span.sub', null, 'Time out'),
        ...ST_TIMEOUTS.map(([s, label]) => h('button.pill', { onclick: () => go(s) }, label)),
        h('span.stCustom', null, amount, unit, h('button.pill.quiet', { onclick: () => go(Number(amount.value) * Number(unit.value)) }, 'Time out'))));
    }
    body.append(tools);
  }

  const copy = h('button.pill.quiet', { onclick: async () => {
    try { await navigator.clipboard.writeText(msg.user); toast('Copied ' + msg.user + '.'); } catch (e) { toast('Copying is not allowed here.'); }
  } }, icon('copy'), h('span', null, 'Copy name'));
  const profile = msg.login ? h('button.pill.quiet', { onclick: () => stPopOut(p, msg.login) }, icon('open'), h('span', null, 'Their channel')) : null;
  body.append(h('div.stCardRow', null, copy, profile, h('button.pill.quiet', { onclick: () => stPopOut(p, ch) }, icon('open'), h('span', null, 'Open ' + ch))));

  // What they said while this panel was open.
  const before = (stChat.lines.get(key) || []).filter((m) => m.uid === msg.uid && m.kind === 'msg' && m.id !== msg.id).slice(-15);
  body.append(h('div.rowHead', null, h('b', null, 'Earlier this session'), h('span.sub', null, before.length ? before.length + ' message' + (before.length > 1 ? 's' : '') : 'Nothing else yet')),
    h('div.stHistory', null, ...before.map((m) => h('div.stLine' + (m.flag ? '.flag' : ''), null, h('span.stTime', null, new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })), ' ', ...stParts(m.parts)))));

  // The account: how old it is, how long they have followed, and any ban or timeout (as far as the sign-in may see).
  (async () => {
    let card = null;
    try { card = (await api('do', { service: 'streams', action: 'userCard', args: { p, channel: ch, user: msg.uid } })).result; } catch (e) { card = { problem: e.message }; }
    if (!facts.isConnected) return;
    card = card || {};
    if (card.avatar) { setImage(pic, stPic(card.avatar)); pic.style.visibility = ''; }
    const lines = [];
    if (card.created) lines.push('Account made ' + stAge(card.created) + ' ago (' + new Date(card.created).toLocaleDateString() + ')');
    if (card.followed) lines.push('Following for ' + stAge(card.followed));
    else if (card.follows === false) lines.push('Not following');
    if (card.ban) lines.push(card.ban.until ? 'Timed out until ' + new Date(card.ban.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Banned' + (card.ban.reason ? ': ' + card.ban.reason : ''));
    if (!lines.length) lines.push(card.problem || (p === 'kick' ? 'Kick\'s API gives no account age or follow date.' : 'No more details for this account.'));
    facts.replaceChildren(...lines.map((l) => h('span.sub', null, l)));
  })();
}

/* ---------- AutoMod's held messages and unban requests (Twitch) ---------- */

async function stHeldDo(x, allow) {
  const ok = await stModAct('twitch', x.ch, 'automod', { message: x.id, allow, user: x.uid, userName: x.user });
  if (ok) toast(allow ? 'Approved: it shows in chat.' : 'Denied: nobody sees it.');
  return ok;
}

function stHeldCard(x) {
  const card = h('div.stHeld', null,
    h('div.stHeldText', null, h('b', null, x.user), ': ', x.text, h('span.sub', null, ' · ' + x.ch + (x.why ? ' · ' + x.why + (x.level ? ' ' + x.level : '') : ''))),
    h('button.pill.ok', { onclick: () => answer(true) }, 'Approve'),
    h('button.pill.quiet', { onclick: () => answer(false) }, 'Deny'));
  const answer = async (allow) => { card.hidden = true; if (await stHeldDo(x, allow)) card.remove(); else card.hidden = false; };
  return card;
}

function stHeldAlert(box, x, close) {
  box.append(h('div.calAlertRow', null,
    h('button.saCard', { onclick: () => { close(); stTools('twitch', x.ch); } }, h('span.saFx', null, '🛡️'),
      h('div.saText', null, h('b.saWord', null, 'HELD BY AUTOMOD'), h('span.saLine', null, x.user + ': ' + x.text),
        h('span.sub', null, 'Twitch · ' + x.ch + (x.why ? ' · ' + x.why : '')))),
    h('button.pill.calJoin.big', { onclick: () => { close(); stHeldDo(x, true); } }, h('span', null, 'Approve')),
    h('button.pill.quiet.big', { onclick: () => { close(); stHeldDo(x, false); } }, h('span', null, 'Deny'))));
}

// A pop-up (and sound) for each newly held message, for chat tiles on this screen that show that channel.
setInterval(() => {
  try {
    if (!S.config || !S.data || (inWidget && typeof slotIsReal === 'function' && !slotIsReal())) return;
    const tw = stData().twitch || {};
    for (const x of tw.held || []) {
      const k = 'held:' + x.id;
      if (stSeen[k]) continue;
      stMark(k);
      if (Date.now() - x.at > 5 * 60000) continue;
      const holders = stChatHolders().filter((t) => stParse(t.channels).some((c) => c.p === 'twitch' && c.name === x.ch));
      if (holders.some((t) => !t.noAutomod)) stQueueAlert({ part: 'automod', held: x });
    }
  } catch (e) { console.error(e); }
}, 3000);

/* ---------- The bar over a chat: who you act as, filters, held messages, the tools ---------- */

function stDrawModBar(ctx) {
  const s = stData(), tw = s.twitch || {};
  const mods = ctx.shown.filter((c) => stCanMod(c.p, c.name));
  const names = new Set(mods.filter((c) => c.p === 'twitch').map((c) => c.name));
  const held = stHas('twitch', 'moderator:manage:automod') ? (tw.held || []).filter((x) => names.has(x.ch)) : [];
  const sig = JSON.stringify([ctx.modView, mods.map((c) => c.p + c.name), ctx.filter, held.map((x) => x.id), stActingAs('twitch'), stActingAs('kick')]);
  if (ctx.bar.dataset.sig === sig) return;
  ctx.bar.dataset.sig = sig;
  // With no channels chosen yet, only the setup hint shows: filters and "You do not moderate" mean nothing there.
  ctx.bar.hidden = !ctx.shown.length || (!ctx.modView && !mods.length);
  const parts = [];
  if (ctx.modView) {
    parts.push(h('div.stFilters.hStrip', null, h('button.chip' + (!ctx.filter ? '.on' : ''), { onclick: () => ctx.setFilter('') }, 'All'),
      ...Object.entries(ST_FILTERS).filter(([k]) => k !== 'questions').map(([k, f]) => h('button.chip' + (ctx.filter === k ? '.on' : ''), { onclick: () => ctx.setFilter(ctx.filter === k ? '' : k) }, f.label))));
  }
  if (mods.length) {
    const sites = [...new Set(mods.map((c) => c.p))];
    parts.push(h('span.stActing', null, 'Acting as ' + sites.map((p) => stActingAs(p) + (sites.length > 1 ? ' (' + ST_SITES[p] + ')' : '')).join(', ')));
    parts.push(...mods.slice(0, 3).map((c) => h('button.pill.quiet.stToolsBtn', { onclick: () => stTools(c.p, c.name, ctx.layered()) }, icon('settings'), h('span', null, mods.length > 1 ? c.name : 'Mod tools'))));
  } else if (ctx.modView) parts.push(h('span.sub', null, s.twitch && s.twitch.signedIn || s.kick && s.kick.signedIn ? 'You do not moderate the channels shown.' : 'Sign in with chat tools to moderate.'), ...(!(s.twitch && s.twitch.signedIn || s.kick && s.kick.signedIn) && typeof connSetupButton === 'function' ? [connSetupButton('twitch', 'Sign in')] : []));
  ctx.bar.replaceChildren(...parts);
  ctx.held.hidden = !held.length;
  ctx.held.replaceChildren(...held.slice(0, 3).map(stHeldCard), ...(held.length > 3 ? [h('button.pill.quiet', { onclick: () => stTools('twitch', held[0].ch, ctx.layered()) }, held.length - 3 + ' more held')] : []));
}

/* ---------- In a wide chat tile's header: chat modes, Clip and Marker, for one Twitch channel ---------- */

const ST_MODES = [['slow_mode', 'Slow', 'Slow mode', { slow_mode_wait_time: 30 }], ['follower_mode', 'Followers', 'Followers-only chat', { follower_mode_duration: 0 }], ['emote_mode', 'Emotes', 'Emote-only chat', {}]];
const stModesNow = new Map(); // channel -> { at, cur }: asked for when the tile appears and every 2 minutes while it shows
function stHeadTools(ch) {
  const node = h('div.stHeadTools');
  let key = '', asking = false;
  const read = async () => {
    asking = true;
    const had = stModesNow.get(ch) || {};
    stModesNow.set(ch, { at: Date.now(), cur: had.cur });
    try { stModesNow.set(ch, { at: Date.now(), cur: (await api('do', { service: 'streams', action: 'chatSettings', args: { channel: ch } })).result || had.cur }); } catch (e) { /* the switches wait for the next answer */ }
    asking = false;
    update();
  };
  const flip = async (field, words, extra) => {
    const cur = (stModesNow.get(ch) || {}).cur, on = !cur[field];
    if (!await stModAct('twitch', ch, 'settings', { settings: { [field]: on, ...(on ? extra : {}) } })) return;
    cur[field] = on;
    toast(words + (on ? ' is on' + (field === 'slow_mode' ? ', 30 seconds' : '') + '.' : ' is off.'));
    update();
  };
  // A clip is public on Twitch, so it takes a second tap.
  const clip = stConfirmButton('Clip', 'Tap to clip', '.quiet', async () => {
    const r = await act('streams', 'clip', { channel: ch });
    if (!r) return;
    toast('Clip made on Twitch.');
    if (r.url) openSheet('Clip made', async () => [{ heading: 'It is on Twitch', note: 'Twitch publishes it as it is unless you trim it' }, { title: 'Trim it in your browser', icon: 'open', tap: () => act('streams', 'open', { url: r.url }) }]);
  });
  const marker = h('button.pill.quiet', { onclick: async () => { if (await act('streams', 'marker', {}) !== undefined) toast('Marker added to your stream.'); } }, 'Marker');
  return {
    node,
    update(live) {
      if (live === undefined) live = this.live; else this.live = live;
      const s = stData(), may = stMayDo('twitch', ch, 'settings'), now = stModesNow.get(ch);
      if (may && !asking && !document.hidden && (!now || Date.now() - now.at > 120000)) read();
      const cur = may && now && now.cur;
      const canClip = live && stHas('twitch', 'clips:edit'), canMark = live && stHas('twitch', 'channel:manage:broadcast') && ch === String((s.twitch || {}).login || '').toLowerCase();
      const next = JSON.stringify([cur && ST_MODES.map(([f]) => !!cur[f]), canClip, canMark]);
      if (next === key) return;
      key = next;
      node.replaceChildren(...(cur ? ST_MODES.map(([f, word, words, extra]) => h('button.chip' + (cur[f] ? '.on' : ''), { 'aria-label': words, 'aria-pressed': String(!!cur[f]), onclick: () => flip(f, words, extra) }, word)) : []), ...(canClip ? [clip] : []), ...(canMark ? [marker] : []));
    }
  };
}

/* ---------- A channel's tools ---------- */

const ST_SLOW = [3, 5, 10, 30, 60, 120];
const ST_FOLLOW = [[0, 'Any follower'], [10, '10 min'], [60, '1 h'], [1440, '1 day'], [10080, '1 week'], [43200, '1 month'], [129600, '3 months']];

function stTools(p, ch, layered) {
  const { body } = stSheet('Mod tools · ' + ch, !!layered);
  const key = p + ':' + ch, s = stData();
  const may = (what) => stMayDo(p, ch, what);
  body.append(h('p.stActing', null, 'Acting as ', h('b', null, stActingAs(p) || 'you'), ' on ' + ST_SITES[p] + '. Every action here is yours alone; nothing runs by itself unless you turn on the rule below.'));
  const section = (title, note, ...nodes) => body.append(h('div.rowHead', null, h('b', null, title), note ? h('span.sub', null, note) : null), ...nodes);

  if (p === 'twitch') {
    if (may('settings')) {
      const box = h('div.stSettings', null, h('span.sub', null, 'Loading chat settings...'));
      section('Chat modes', '', box);
      (async () => {
        let cur;
        try { cur = (await api('do', { service: 'streams', action: 'chatSettings', args: { channel: ch } })).result || {}; } catch (e) { return box.replaceChildren(h('span.sub', null, e.message)); }
        const set = async (patch, input, back) => {
          if (!await stModAct(p, ch, 'settings', { settings: patch })) return back();
          Object.assign(cur, patch); // the header's chips follow at once (stHeadTools)
          stModesNow.set(ch, { at: Date.now(), cur: { ...cur } });
        };
        const toggle = (field, label, extra) => {
          const input = h('input', { type: 'checkbox', checked: !!cur[field] });
          input.onchange = () => set({ [field]: input.checked, ...(extra && input.checked ? { [extra.field]: Number(extra.select.value) } : {}) }, input, () => { input.checked = !input.checked; });
          return h('label.stSetting', null, input, h('span', null, label), extra ? extra.select : null);
        };
        const slow = h('select', { 'aria-label': 'Slow mode wait', onchange: () => slowRow.querySelector('input').checked && set({ slow_mode_wait_time: Number(slow.value) }, null, () => { }) },
          ...ST_SLOW.map((n) => h('option', { value: n, selected: (cur.slow_mode_wait_time || 30) === n }, n + ' s')));
        const follow = h('select', { 'aria-label': 'Follow time', onchange: () => followRow.querySelector('input').checked && set({ follower_mode_duration: Number(follow.value) }, null, () => { }) },
          ...ST_FOLLOW.map(([n, l]) => h('option', { value: n, selected: (cur.follower_mode_duration || 0) === n }, l)));
        const slowRow = toggle('slow_mode', 'Slow mode', { field: 'slow_mode_wait_time', select: slow });
        const followRow = toggle('follower_mode', 'Followers-only', { field: 'follower_mode_duration', select: follow });
        box.replaceChildren(slowRow, followRow, toggle('subscriber_mode', 'Subscribers-only'), toggle('emote_mode', 'Emote-only'), toggle('unique_chat_mode', 'Unique chat (no repeated messages)'));
      })();
    }
    const actions = h('div.stCardRow');
    if (may('clear')) actions.append(stConfirmButton('Clear chat', 'Tap again to clear everyone\'s chat', '.danger', async () => { if (await stModAct(p, ch, 'clear', {})) toast('Chat cleared.'); }));
    if (actions.childElementCount) section('Chat', '', actions);
    if (may('shoutout')) {
      const to = h('input', { type: 'text', placeholder: 'Channel to shout out', 'aria-label': 'Channel to shout out', autocomplete: 'off' });
      section('Shoutout', 'Shows their channel to your chat (the stream must be live)', h('div.stCardRow', null, to,
        h('button.pill', { onclick: async () => { const n = stName(to.value); if (!n) return toast('Type a channel name.'); if (await stModAct(p, ch, 'shoutout', { to: n })) toast('Shoutout sent for ' + n + '.'); } }, 'Shout out')));
    }
    if (ch === stMe() && stHas('twitch', 'channel:manage:broadcast')) section('Your stream', 'What everyone sees on Twitch', h('div.stCardRow', null, h('button.pill.stTitleBtn', { onclick: () => stTitleSheet() }, icon('edit'), h('span', null, 'Title and category'))));
    if (ch === stMe() && stSwitched('polls')) section('Poll', 'For Twitch affiliates and partners', h('div.stCardRow', null, h('button.pill.stPollBtn', { onclick: () => stPollSheet() }, icon('list'), h('span', null, 'Open polls'))));
    if (may('raid') && ch === String(s.twitch.login || '').toLowerCase()) {
      // Pinned and followed people who are live now, most viewers first: a tap, then a second tap.
      const near = [...(s.live || []), ...(s.follows || [])].filter((e, i, all) => e.p === 'twitch' && e.name !== ch && all.findIndex((x) => x.p === e.p && x.name === e.name) === i).sort((a, b) => b.viewers - a.viewers);
      const raid = async (n) => { if (await stModAct(p, ch, 'raid', { to: n })) toast('Raid to ' + n + ' is starting: Twitch counts down before it goes.'); };
      const to = h('input', { type: 'text', placeholder: 'Channel to raid', 'aria-label': 'Channel to raid', autocomplete: 'off' });
      section('Raid', 'From your own channel', near.length ? h('div.stCardRow.stRaids', null, ...near.slice(0, 6).map((e) => stConfirmButton([e.display || e.name, e.game, stViewers(e.viewers)].filter(Boolean).join(' · '), 'Tap again to raid ' + (e.display || e.name), '.quiet', () => raid(e.name))),
        near.length > 6 ? h('span.sub', null, '+' + (near.length - 6) + ' more live: type the name') : null) : '', h('div.stCardRow', null, to,
        stConfirmButton('Start raid', 'Tap again to raid', '', async () => { const n = stName(to.value); if (!n) return toast('Type a channel name.'); if (await stModAct(p, ch, 'raid', { to: n })) toast('Raid to ' + n + ' is starting: Twitch counts down.'); }),
        h('button.pill.quiet', { onclick: async () => { if (await stModAct(p, ch, 'cancelRaid', {})) toast('Raid cancelled.'); } }, 'Cancel raid')));
    }
    if (may('automod')) {
      const held = (s.twitch.held || []).filter((x) => x.ch === ch);
      section('Held by AutoMod', s.twitch.eventsOn ? (held.length ? '' : 'Nothing held') : (s.twitch.modProblem || 'Connecting to Twitch...'), ...held.map(stHeldCard));
    }
    if (may('unbanRequest')) {
      const asks = (s.twitch.unban || []).filter((x) => x.ch === ch);
      section('Unban requests', asks.length ? '' : 'None waiting', ...asks.map((x) => {
        const note = h('input', { type: 'text', maxLength: 500, placeholder: 'Note to them (optional)', 'aria-label': 'Note' });
        const card = h('div.stHeld', null, h('div.stHeldText', null, h('b', null, x.user), ': ', x.text || '(no message)', h('span.sub', null, ' · ' + stAgo(x.at))), note,
          h('button.pill.ok', { onclick: async () => { if (await stModAct(p, ch, 'unbanRequest', { request: x.id, approve: true, reason: note.value, user: x.uid, userName: x.user })) { card.remove(); toast(x.user + ' is unbanned.'); } } }, 'Unban'),
          h('button.pill.quiet', { onclick: async () => { if (await stModAct(p, ch, 'unbanRequest', { request: x.id, approve: false, reason: note.value, user: x.uid, userName: x.user })) { card.remove(); toast('Request denied.'); } } }, 'Deny'));
        return card;
      }));
    }
    if (!s.twitch.scopes || !s.twitch.scopes.includes('moderator:manage:chat_settings')) body.append(h('p.sub', null, 'Your Twitch sign-in is from before the moderation tools: sign in again, with chat tools ticked, for chat modes, AutoMod, warnings, shoutouts and unban requests.'));
  } else {
    body.append(h('p.sub', null, 'Kick\'s API covers deleting messages, timeouts, bans and unbans: tap a message. Chat modes, AutoMod and unban requests stay on kick.com.'));
    if (!stHas('kick', 'moderation:ban')) body.append(h('p.sub', null, 'Your Kick sign-in has no moderation: tick the moderation scopes on your Kick app and sign in again.'), typeof connSetupButton === 'function' ? connSetupButton('kick', 'Open Kick setup') : null);
  }
  body.append(h('p.sub', null, 'Pinned messages: neither Twitch nor Kick lets apps pin messages yet.'));

  // Blocked terms: highlighted for you; acted on only if you turn the rule on.
  const cfg = stModCfg(key);
  const terms = h('textarea.stTerms', { rows: 3, 'aria-label': 'Blocked terms', placeholder: 'One word or phrase per line (spam* matches spammer too)' });
  terms.value = (cfg.terms || []).join('\n');
  const auto = h('input', { type: 'checkbox', checked: !!cfg.autoTimeout });
  const secs = h('select', { 'aria-label': 'Auto-timeout length' }, ...ST_TIMEOUTS.map(([n, l]) => h('option', { value: n, selected: (cfg.seconds || 600) === n }, l)));
  const saveTerms = () => {
    const list = [...new Set(terms.value.split(/[\n,]/).map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 2))].slice(0, 200);
    stSetModCfg(key, { terms: list, autoTimeout: auto.checked || undefined, seconds: Number(secs.value) });
    toast(list.length ? list.length + ' blocked term' + (list.length > 1 ? 's' : '') + ' saved' + (auto.checked ? '; the auto-timeout rule is on.' : '.') : 'No blocked terms.');
  };
  section('Blocked terms', 'Messages using them are highlighted and show under the Flagged filter', terms,
    h('label.stSetting', null, auto, h('span', null, 'Time out whoever uses one, automatically, for'), secs),
    h('p.sub', null, 'Off unless you tick it. Never moderators or the broadcaster. Only while this panel is showing the chat.'),
    h('div.stCardRow', null, h('button.pill', { onclick: saveTerms }, 'Save terms')));
  section('Mod log', 'The actions taken from this panel, kept on this PC only', h('div.stCardRow', null, h('button.pill.quiet', { onclick: () => stModLog(ch) }, icon('list'), h('span', null, 'Show the log'))));
}

async function stModLog(ch) {
  const { body } = stSheet('Mod log', true);
  let list = [];
  try { list = (await api('do', { service: 'streams', action: 'modLog' })).result || []; } catch (e) { return body.append(h('p', null, e.message)); }
  const mine = list.filter((x) => !ch || x.ch === ch);
  const words = { delete: 'Deleted a message from', clear: 'Cleared chat', timeout: 'Timed out', ban: 'Banned', unban: 'Unbanned', undoTimeout: 'Undid the timeout of', warn: 'Warned', settings: 'Changed chat modes',
    shoutout: 'Shouted out', raid: 'Raided', cancelRaid: 'Cancelled a raid', automod: 'Answered AutoMod for', unbanRequest: 'Answered an unban request from' };
  body.append(...(mine.length ? mine.map((x) => h('div.stLogRow' + (x.error ? '.failed' : ''), null,
    h('span.stTime', null, new Date(x.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })),
    h('span', null, (words[x.what] || x.what) + ' ' + (x.user || x.to || '') + (x.what === 'timeout' && x.seconds ? ' for ' + stDuration(x.seconds) : '') + (x.reason ? ' (' + x.reason + ')' : '')),
    h('span.sub', null, ST_SITES[x.p] + ' · ' + x.ch + ' · as ' + (x.as || '?') + (x.auto ? ' · auto rule' : '') + (x.error ? ' · failed: ' + x.error : ''))))
    : [h('p.sub', null, 'Nothing yet.')]));
}

/* ---------- Questions to answer, ready messages and the next ad: a line of chips over (and under) a chat ---------- */

// Messages kept from their card, until answered or half a day old. In memory only: chat is never written to disk.
let stKept = [];
const stIsKept = (msg) => stKept.some((m) => m.key === msg.key && m.id === msg.id);
function stAnswered(msg) {
  stKept = stKept.filter((m) => !(m.key === msg.key && m.id === msg.id));
  stEmit({ type: 'kept' });
  stUndoBar('Answered: ' + msg.user, () => { stKept.push(msg); stKept.sort((a, b) => a.at - b.at); stEmit({ type: 'kept' }); });
}

function stKeptSheet(keys, layered) {
  const { close, body } = stSheet('To answer', !!layered);
  const draw = () => {
    const mine = stKept.filter((m) => keys.includes(m.key));
    if (!mine.length) return close();
    body.replaceChildren(...mine.map((m) => h('div.stHeld', null, h('div.stHeldText', null, h('b', null, m.user), ': ', m.text, h('span.sub', null, ' · ' + (keys.length > 1 ? m.ch + ' · ' : '') + stAgo(m.at))),
      h('button.pill.ok', { onclick: () => { stAnswered(m); draw(); } }, icon('check'), h('span', null, 'Answered')))));
  };
  draw();
}

// ctx: { strip, t, shown, filter, setFilter, layered }
function stDrawStrip(ctx) {
  const { strip, t } = ctx;
  if (stKept.length) stKept = stKept.filter((m) => Date.now() - m.at < 12 * 3600000);
  const kept = t.keep ? stKept.filter((m) => ctx.shown.includes(m.key)) : [], ads = !!t.ads && stShowsMe(t);
  const ad = ads ? stAdWords() : '', allow = ads && !stHas('twitch', 'channel:read:ads'), snooze = ad && stAds.at > Date.now() && stAds.snoozes > 0 && stHas('twitch', 'channel:manage:ads');
  strip.hidden = !(t.keep && ctx.shown.length) && !ad && !allow;
  const sig = JSON.stringify([!!t.keep, kept.map((m) => m.id), ctx.filter, ad && 1, !!snooze, allow, strip.hidden]);
  if (strip.dataset.sig !== sig) {
    strip.dataset.sig = sig;
    strip.replaceChildren(...[
      ad ? h('span.chip.stAd', null, ad) : null,
      snooze ? h('button.chip.stSnooze', { onclick: async (e) => { e.target.disabled = true; const r = await act('streams', 'adSnooze', {}); if (r) { stAdTook(r); toast('The next ad is put off by 5 minutes.'); } stEmit({ type: 'kept' }); } }, 'Snooze 5 min') : null,
      allow ? h('button.chip', { onclick: () => stAllowSheet('ads', ctx.layered()) }, 'Set up ads') : null,
      t.keep ? h('button.chip' + (ctx.filter === 'questions' ? '.on' : ''), { 'aria-pressed': String(ctx.filter === 'questions'), 'aria-label': 'Only messages with a question mark', onclick: () => ctx.setFilter(ctx.filter === 'questions' ? '' : 'questions') }, 'Questions') : null,
      kept.length ? h('button.chip.stToAnswer', { onclick: () => stKeptSheet(ctx.shown, ctx.layered()) }, h('b', null, kept[0].user + ': '), h('span.stOne', null, kept[0].text), kept.length > 1 ? h('span', null, '+' + (kept.length - 1) + ' more') : null) : null
    ].filter(Boolean));
  } else if (ad) setText(strip.querySelector('.stAd'), ad);
}

// The person's own lines, each sent by a second tap and never by itself. to: null where they cannot send.
const stReadyLines = (t) => String(t.lines || '').split('|').map((x) => x.trim().slice(0, 500)).filter(Boolean).slice(0, 8);
function stDrawReady(box, t, to) {
  const lines = to ? stReadyLines(t) : [], sig = lines.length ? to.p + ':' + to.name + '|' + lines.join('|') : '';
  if ((box.dataset.sig || '') === sig) return;
  box.dataset.sig = sig;
  box.hidden = !lines.length;
  box.replaceChildren(...lines.map((text) => stConfirmButton(text, 'Tap again to send to ' + to.name, '.quiet.stReady', async () => { if (await act('streams', 'send', { p: to.p, channel: to.name, text })) toast('Sent to ' + to.name + '.'); })));
}

/* ---------- New followers of the person's own channel (the companion hears them from Twitch: StreamsMod.cs) ---------- */

// Five lines a minute at most; the rest are counted into one, so a crowd of bots does not push the chat away.
const stFollowed = { seen: new Set(), from: Date.now(), times: [], more: 0 };
function stFollowLine(id, words) {
  const ch = stMe();
  stArrive({ type: 'line', p: 'twitch', ch, key: 'twitch:' + ch, id: 'follow-' + id, at: Date.now(), kind: 'follow', login: '', user: '', uid: '', color: '', badges: [], system: words, viewers: 0, parts: [], text: '' });
}
setInterval(() => {
  try {
    if (!S.config || !S.data) return;
    const f = stFollowed, now = Date.now(), list = (stData().twitch || {}).followers || [];
    f.times = f.times.filter((x) => now - x < 60000);
    for (const x of list) {
      if (f.seen.has(x.id)) continue;
      f.seen.add(x.id);
      if (x.at < f.from || x.ch !== stMe()) continue;
      if (f.times.length >= 5) { f.more++; continue; }
      f.times.push(now);
      stFollowLine(x.id, x.user + ' followed');
    }
    if (f.more && !f.times.length) { stFollowLine(now, f.more + (f.more === 1 ? ' more person followed' : ' more people followed')); f.more = 0; }
    if (f.seen.size > 500) f.seen = new Set(list.map((x) => x.id));
  } catch (e) { console.error(e); }
}, 3000);

/* ---------- Polls and ads: one more permission each, asked for only from here ---------- */

const ST_MORE = { polls: { scope: 'channel:manage:polls', what: 'Polls', words: 'start, watch and end polls on your channel' }, ads: { scope: 'channel:read:ads', what: 'Ads', words: 'see when your next ad runs, and put it off' } };
// The sign-in that adds one permission. Everything the present sign-in can do keeps working, whatever is chosen here.
function stAllowBox(kind, done) {
  const m = ST_MORE[kind], code = h('p.sub'), box = h('div.stAllow', null, h('b', null, m.what + ' need one more permission from Twitch'), h('span.sub', null, 'It lets this app ' + m.words + '. Twitch offers it only to affiliates and partners. Your present sign-in keeps working if you leave it.'),
    h('div.stCardRow', null, h('button.pill', { onclick: async () => { if (await act('streams', 'twitchSignIn', { tools: true, more: [kind] }) !== undefined) toast('Twitch opened in your browser. Enter the code shown here.'); } }, icon('open'), h('span', null, 'Allow on Twitch'))), code);
  const timer = setInterval(() => {
    if (!box.isConnected || $('sheet').hidden) return clearInterval(timer);
    if (stHas('twitch', m.scope)) { clearInterval(timer); return done(); }
    const tw = stData().twitch || {};
    setText(code, tw.code ? 'Your code: ' + tw.code : tw.codeProblem || '');
  }, 1000);
  return box;
}
function stAllowSheet(kind, layered) {
  const { close, body } = stSheet(ST_MORE[kind].what, !!layered);
  body.append(stAllowBox(kind, () => { close(); toast(ST_MORE[kind].what + ' are ready.'); }));
}

// The next ad: asked for every 5 minutes while something shows it (Twitch answers "none" when the channel is not live).
const stAds = { at: 0, secs: 0, snoozes: 0, asked: 0 };
const stAdTook = (r) => Object.assign(stAds, { at: r.at || 0, secs: r.secs || 0, snoozes: r.snoozes || 0, asked: Date.now() });
function stAdWords() {
  if (!stHas('twitch', 'channel:read:ads')) return '';
  const now = Date.now(), over = stAds.at && now > stAds.at + stAds.secs * 1000;
  if (!document.hidden && now - stAds.asked > (over ? 60000 : 300000)) {
    stAds.asked = now;
    api('do', { service: 'streams', action: 'ads', args: {} }).then((r) => { if (r && r.result) stAdTook(r.result); }).catch((e) => { stAds.at = 0; console.warn('ads:', e && e.message); });
  }
  if (!stAds.at || over) return '';
  const left = Math.ceil((stAds.at - now) / 1000);
  return left <= 0 ? 'Ad now' : left >= 3600 ? 'Ad in ' + Math.floor(left / 3600) + ' h ' + Math.floor(left / 60) % 60 + ' min' : 'Ad in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
}

function stPollSheet(layered) {
  const { close, body } = stSheet('Poll', !!layered);
  if (!stHas('twitch', 'channel:manage:polls')) return body.append(stAllowBox('polls', () => { close(); stPollSheet(layered); }));
  let timer = 0;
  const show = (poll) => {
    const all = poll.choices.reduce((n, c) => n + c.votes, 0), most = Math.max(...poll.choices.map((c) => c.votes)), left = Math.max(0, Math.ceil((poll.until - Date.now()) / 1000));
    const box = h('div.stPoll', null, h('b', null, poll.title), h('span.sub', null, all + (all === 1 ? ' vote' : ' votes') + (poll.on ? left ? ' · ' + stDuration(left) + ' left' : ' · ending' : ' · ended')),
      ...poll.choices.map((c) => { const pc = all ? Math.round(c.votes / all * 100) : 0; return h('div.stBarRow' + (all && c.votes === most ? '.lead' : ''), null, h('i', { style: { width: pc + '%' } }), h('span', null, c.title), h('b', null, pc + '%')); }),
      h('div.stCardRow', null, poll.on ? stConfirmButton('End poll', 'Tap again to end it for everyone', '.quiet', async () => { const r = await act('streams', 'pollEnd', { id: poll.id }); if (r) { clearInterval(timer); timer = 0; show(r); } })
        : h('button.pill', { onclick: form }, 'New poll')));
    body.replaceChildren(box);
    if (poll.on && !timer) timer = setInterval(async () => { // only while the poll runs and this shows
      if (!body.isConnected || $('sheet').hidden) { clearInterval(timer); timer = 0; return; }
      if (document.hidden) return;
      try { const r = (await api('do', { service: 'streams', action: 'pollNow' })).result; if (r && r.id === poll.id && timer) { if (!r.on) { clearInterval(timer); timer = 0; } if (!body.querySelector('.armed')) show(r); } } catch (e) { /* the next one answers */ }
    }, 5000);
  };
  function form() {
    const title = h('input', { type: 'text', maxLength: 60, placeholder: 'Your question', 'aria-label': 'Question', autocomplete: 'off' });
    const answers = [0, 1, 2, 3, 4].map((i) => h('input', { type: 'text', maxLength: 25, placeholder: 'Answer ' + (i + 1) + (i > 1 ? ' (optional)' : ''), 'aria-label': 'Answer ' + (i + 1), autocomplete: 'off' }));
    const secs = h('select', { 'aria-label': 'How long' }, ...[[60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes']].map(([n, l]) => h('option', { value: n, selected: n === 120 }, l)));
    const fill = (x) => { title.value = x.title; answers.forEach((a, i) => { a.value = x.choices[i] || ''; }); secs.value = String(x.seconds || 120); };
    const start = stConfirmButton('Start poll', 'Tap again to start it', '.stPollGo', async () => {
      const x = { title: title.value.trim(), choices: answers.map((a) => a.value.trim()).filter(Boolean), seconds: Number(secs.value) };
      if (!x.title || x.choices.length < 2) return toast('A poll needs a question and at least 2 answers.');
      const r = await act('streams', 'poll', x);
      if (!r) return;
      stCfg().polls = [x, ...(stCfg().polls || []).filter((y) => y.title !== x.title)].slice(0, 6);
      save();
      show(r);
    });
    const had = stCfg().polls || [];
    body.replaceChildren(...[had.length ? h('div.rowHead', null, h('b', null, 'Used before'), h('span.sub', null, 'A tap fills it in')) : null,
      had.length ? h('div.stCardRow', null, ...had.map((x) => h('button.pill.quiet', { onclick: () => fill(x) }, x.title))) : null,
      h('div.stForm', null, title, ...answers, h('div.stCardRow', null, secs, start))].filter(Boolean));
  }
  form();
  // One already running (started here or elsewhere) shows instead.
  api('do', { service: 'streams', action: 'pollNow' }).then((r) => { if (r && r.result && r.result.on && body.isConnected) show(r.result); }).catch((e) => { if (body.isConnected) body.prepend(h('p.sub.stPollNo', null, e.message)); });
}

/* ---------- The person's own title and category ---------- */

// For OBS's "Ready to go live?" card: null until Twitch has answered, and for anyone not signed in to Twitch.
const stMine = { at: 0, cur: null, no: '' };
async function stMyRead() {
  stMine.at = Date.now();
  try { stMine.cur = (await api('do', { service: 'streams', action: 'myStream' })).result || null; stMine.no = ''; } catch (e) { stMine.cur = null; stMine.no = /sign in/i.test(e.message) ? '' : e.message; }
}
function stMyInfo() {
  if (Date.now() - stMine.at > 60000) stMyRead();
  const edit = () => stTitleSheet(true);
  return stMine.cur ? { ...stMine.cur, edit } : stMine.no ? { title: 'Your Twitch title could not be read', game: 'Going live still works', edit } : null;
}

async function stTitleSheet(layered) {
  const { body } = stSheet('Title and category', layered !== undefined ? layered : true);
  body.append(h('p.sub', null, 'Asking Twitch...'));
  await stMyRead();
  if (!body.isConnected) return;
  if (!stMine.cur) return body.replaceChildren(h('p', null, stMine.no || 'Sign in to Twitch with chat tools ticked, under Connections, to change these here.'));
  let game = { id: stMine.cur.gameId, name: stMine.cur.game };
  const title = h('input', { type: 'text', maxLength: 140, value: stMine.cur.title || '', placeholder: 'Title', 'aria-label': 'Title', autocomplete: 'off' });
  const find = h('input', { type: 'text', placeholder: 'Find a game or category', 'aria-label': 'Find a category', autocomplete: 'off' }), found = h('div.stCardRow'), now = h('span.stGame'), pairs = h('div.stPairs');
  const pick = (g) => { game = g; setText(now, g.name || 'No category'); found.replaceChildren(); find.value = ''; };
  const look = async (text) => {
    if (!text.trim()) return toast('Type a game or category.');
    const list = await act('streams', 'findCategory', { text });
    if (list) found.replaceChildren(...(list.length ? list.map((g) => h('button.pill.quiet', { onclick: () => pick(g) }, g.name)) : [h('span.sub', null, 'Twitch has no category like that.')]));
  };
  find.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); look(find.value); } };
  const front = h('span');
  const drawPairs = () => {
    const had = stCfg().titles || [];
    pairs.replaceChildren(...(had.length ? [h('div.rowHead', null, h('b', null, 'Saved'), h('span.sub', null, 'A tap fills it in'))] : []), ...had.map((x) => h('div.stPair', null,
      h('button.stPairGo', { onclick: () => { title.value = x.title; pick({ id: x.gameId, name: x.game }); } }, h('b', null, x.title), h('span.sub', null, x.game || 'No category')),
      h('button.round', { 'aria-label': 'Forget ' + x.title, onclick: () => { stCfg().titles = had.filter((y) => y !== x); save(); drawPairs(); } }, icon('trash')))));
  };
  const put = () => ({ title: title.value.trim(), game: game.name || '', gameId: game.id || '' });
  body.replaceChildren(h('div.stForm', null, title, h('div.stCardRow', null, h('span.sub', null, 'Category'), now), h('div.stCardRow', null, find, h('button.pill.quiet', { onclick: () => look(find.value) }, h('span', null, 'Find')), front), found,
    h('div.stCardRow', null, stConfirmButton('Change it on Twitch', 'Tap again: everyone sees it', '.stTitleGo', async () => {
      const x = put();
      if (!x.title) return toast('Type a title first.');
      if (await act('streams', 'setStream', { title: x.title, gameId: x.gameId })) { Object.assign(stMine, { cur: x, at: Date.now() }); toast('Your title and category are changed.'); }
    }), h('button.pill.quiet', { onclick: () => { const x = put(); if (!x.title) return toast('Type a title first.'); stCfg().titles = [x, ...(stCfg().titles || []).filter((y) => y.title !== x.title || y.gameId !== x.gameId)].slice(0, 8); save(); drawPairs(); } }, 'Save this pair'))), pairs);
  pick(game);
  drawPairs();
  // The game in front, if there is one: its name goes to Twitch as a search only when tapped.
  try {
    const f = (await api('state?want=foreground')).foreground || {};
    if (f.game && f.name) front.replaceChildren(h('button.pill.quiet.stFront', { onclick: () => look(f.name) }, 'Playing ' + f.name));
  } catch (e) { /* only a shortcut */ }
}

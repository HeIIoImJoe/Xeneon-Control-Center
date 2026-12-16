// WhatsApp: unread chats and calls from the desktop app's notifications, with quick replies, chat links, mute and pin
// (companion/WhatsApp.cs). Nothing is sent unless the person turns on "Send for me", and then only on a tap that is
// confirmed with a second tap.

const waNow = (d) => (d || S.data).whatsapp || null;
const waClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
let waSeen = null; // every notification id already looked at, so one that comes back (a call ended) does not pop again
// The settings as the companion last gave them (the service's data, or the answer to a settings change).
let waSettingsNow = null;
const waSettings = () => (waNow() && waNow().settings) || waSettingsNow || { replies: [], links: [], muted: [], pinned: [] };

// Sounds: messages and calls can each have their own (calls ring unless something else is picked).
SOUND_KINDS.push(['whatsapp', 'WhatsApp messages and calls']);
SOUND_PARTS.whatsapp = [['msg', 'Messages'], ['call', 'Calls']];
Object.assign(SOUND_SUGGEST, { whatsapp_msg: 'blip', whatsapp_call: 'ring' });

// Runs an action and shows what the companion says about it.
async function waDo(action, args) {
  const r = await act('whatsapp', action, args);
  if (typeof r === 'string' && r) toast(r);
  else if (r && typeof r === 'object' && r.replies) waSettingsNow = r;
  return r;
}

// WhatsApp Web (companion/WhatsAppWeb.cs): the official site in its own Edge window over the panel, which the person
// uses with their own fingers. The app only opens, places and closes it, on a tap; it never reads or presses anything in it.
const waWeb = (d) => (waNow(d) || {}).web || null;
const waWebOpen = () => waDo('webOpen', {});
const waWebClose = () => waDo('webClose', {});

// A Close button on the panel while it is open, on the side it leaves showing (under it when it covers the whole screen).
function waWebCloser() {
  const w = waWeb();
  let b = $('waWebClose');
  if (!w || !w.open) { if (b) b.remove(); return; }
  if (!b) { b = h('button.pill.waWebClose.noSwipe', { id: 'waWebClose', onclick: waWebClose }, icon('close'), 'Close WhatsApp Web'); document.body.append(b); }
  b.classList.toggle('onLeft', w.place === 'right');
}

// "Missed voice call", "2 missed calls", the preview, or nothing when previews are hidden.
function waLine(c, hide) {
  if (c.kind === 'call') return c.text || 'Incoming call';
  if (c.missed && c.kind === 'missed') return c.text || 'Missed call';
  if (hide) return c.count > 1 ? c.count + ' new messages' : 'New message';
  return c.text || '';
}

// Pop-ups (and their sounds) for new messages and calls while a WhatsApp tile is on this panel, unless that tile turns
// them off. Muted chats stay quiet.
function checkWhatsApp() {
  const w = waNow();
  if (!w || !w.chats) return;
  const first = waSeen === null;
  if (first) waSeen = new Set();
  if (!first) {
    const tiles = tilesOfType('whatsapp');
    const popMsg = tiles.some((t) => !t.noPopups), popCall = tiles.some((t) => !t.noCallPopups), hide = tiles.length && tiles.every((t) => t.hidePreview);
    for (const c of w.chats) {
      if (waSeen.has(c.id) || c.muted || Date.now() - c.at > 120000) continue;
      const call = c.kind === 'call' || c.kind === 'missed';
      if (call ? !popCall : !popMsg) continue;
      devAlert({ kind: 'whatsapp', mark: call ? '📞' : '💬', word: c.kind === 'call' ? 'WHATSAPP CALL' : c.kind === 'missed' ? 'MISSED CALL' : 'WHATSAPP', line: c.chat,
        sub: waLine(c, hide).slice(0, 120), color: '#25d366', tap: () => waChatSheet(c, hide), more: waWebButton() });
      alertSound('whatsapp', (call ? 'call:' : 'msg:') + c.id);
    }
  }
  if (waSeen.size > 1000) waSeen = new Set([...waSeen].slice(-500));
  w.chats.forEach((c) => waSeen.add(c.id));
}

// The pop-ups' second button, while Edge is there to open it.
const waWebButton = () => { const w = waWeb(); return w && w.edge ? ['WhatsApp Web', waWebOpen] : null; };

// "3 unread · 1 missed call", for the small tile and the top bar.
function waSummary(w) {
  if (!w) return '';
  const parts = [];
  if (w.missed) parts.push(w.missed + (w.missed > 1 ? ' missed calls' : ' missed call'));
  if (w.unread) parts.push(w.unread + ' unread');
  return parts.join(' · ') || 'No new messages';
}

// What a tap on a chat offers: open it, quick replies, a typed reply, pin, mute, link and clear.
function waChatSheet(c, hide) {
  const chat = c.chat;
  return openSheet(chat, async () => {
    const s = waSettings();
    const link = (s.links || []).find((l) => l.chat === chat);
    const canReply = !!link || s.findByName;
    const pinned = (s.pinned || []).includes(chat), muted = (s.muted || []).includes(chat);
    const how = s.sendForMe ? 'Sends it' : 'Writes it in WhatsApp; you press Send';
    return [
      { heading: c.kind === 'call' ? 'Calling now' : c.kind === 'missed' ? 'Missed call' : c.count > 1 ? c.count + ' new messages' : 'New message',
        note: hide || c.kind !== 'msg' ? waClock(c.at) : waClock(c.at) + ' · ' + (c.text || '') },
      { title: 'Open the chat', icon: 'open',
        sub: link ? 'Goes straight to it' : s.findByName ? 'Finds it by name; WhatsApp comes to the front' : 'Opens WhatsApp (link this chat to go straight to it)',
        tap: () => waDo('open', { chat }) },
      waWebButton() ? { title: 'Open WhatsApp Web', sub: 'On this screen, to read and reply with your fingers', icon: 'globe', tap: waWebOpen } : null,
      { heading: 'Reply', note: !canReply ? 'Link this chat to its number below to reply from here.' : s.sendForMe ? 'Send for me is on: tap a reply twice to send it.' : '' },
      ...(canReply ? (s.replies || []).map((r) => ({ title: r, sub: how, icon: 'chat', confirm: !!s.sendForMe, tap: () => waDo('reply', { chat, text: r }) })) : []),
      canReply ? { title: 'Write a reply', sub: 'Type it here', icon: 'edit', stay: true, tap: () => waWriteSheet(chat) } : null,
      { heading: 'This chat' },
      { title: link ? 'Linked to the number ending ' + link.ends : 'Link to a phone number', sub: link ? 'Change or remove it' : 'Opens it straight away, and lets you reply', icon: 'link', stay: true, tap: () => waLinkSheet(chat) },
      { title: pinned ? 'Unpin' : 'Pin to the top', icon: 'pin', tap: () => waDo('pin', { chat, on: !pinned }) },
      { title: muted ? 'Unmute' : 'Mute', sub: muted ? 'Pop-ups and sounds are off for this chat' : 'No pop-ups or sounds from this chat', icon: muted ? 'speaker' : 'speakerOff', tap: () => waDo('mute', { chat, on: !muted }) },
      { title: 'Clear from this list', sub: 'Removes its Windows notifications, not the messages', icon: 'close', tap: () => act('whatsapp', 'clear', { chat }) }
    ].filter(Boolean);
  });
}

// A layer over the chat's sheet with a box to type a reply in.
function waWriteSheet(chat) {
  const at = sheetLayer();
  const s = waSettings();
  const box = h('textarea.waReplyBox', { rows: 3, maxlength: 1000, placeholder: 'Your reply', 'aria-label': 'Reply to ' + chat });
  let armed = false;
  const go = h('button.pill.waGo', {
    onclick: async () => {
      const text = box.value.trim();
      if (!text) { toast('Write a reply first.'); return; }
      if (s.sendForMe && !armed) { armed = true; setText(go, 'Tap again to send'); return; }
      go.disabled = true;
      const r = await waDo('reply', { chat, text });
      go.disabled = false;
      if (r !== undefined) at.close();
    }
  }, s.sendForMe ? 'Send' : 'Write it in WhatsApp');
  box.addEventListener('input', () => { if (armed) { armed = false; setText(go, 'Send'); } });
  at.node.append(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Reply to ' + chat)),
    h('div.waForm', null, box, h('span.sub', null, s.sendForMe ? 'Sent once the chat and the text are checked in WhatsApp.' : 'Opens the chat with this written; you press Send in WhatsApp.'), go));
  setTimeout(() => box.focus(), 50);
}

// A layer to link a chat to its number (or change or remove the link).
function waLinkSheet(chat) {
  const at = sheetLayer();
  at.node.append(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Link ' + chat)), waLinkForm(chat, at.close));
}

// Chat name and number boxes. The number goes to the companion, which keeps it encrypted, and is never shown again.
function waLinkForm(chat, done) {
  const s = waSettings();
  const link = chat && (s.links || []).find((l) => l.chat === chat);
  const name = h('input', { type: 'text', value: chat || '', placeholder: 'Chat name, as WhatsApp shows it', 'aria-label': 'Chat name', autocomplete: 'off', spellcheck: false });
  const phone = h('input', { type: 'tel', placeholder: link ? 'Saved, ending ' + link.ends + '. Type a new one to change it' : '+44 7700 900123', 'aria-label': 'Phone number with country code', autocomplete: 'off' });
  const save = async () => {
    if (!name.value.trim() || !phone.value.trim()) { toast('Give the chat name and its number.'); return; }
    const r = await waDo('link', { chat: name.value.trim(), phone: phone.value });
    if (r !== undefined) { phone.value = ''; toast('Linked.'); if (done) done(); }
  };
  return h('div.waForm', null,
    chat ? null : h('label.field.wide', null, h('span', null, 'Chat name, exactly as it shows on the tile'), name),
    h('label.field.wide', null, h('span', null, 'Phone number, with the country code'), phone),
    h('span.sub', null, 'Kept encrypted on this PC, with the other sign-ins. Only its last 3 digits are shown.'),
    h('div.chips', null, h('button', { onclick: (e) => { e.preventDefault(); save(); } }, link ? 'Save number' : 'Link'),
      link ? h('button', { onclick: async (e) => { e.preventDefault(); if (await waDo('unlink', { chat }) !== undefined) { toast('Link removed.'); if (done) done(); } } }, 'Remove link') : null));
}

// The WhatsApp settings, in each WhatsApp tile's settings: linked chats, quick replies and the two opt-ins.
function waSettingsForm(t, body) {
  const box = h('div.waSettings');
  body.append(box);
  const draw = (s) => {
    const replies = h('textarea.waReplyBox', { rows: 5, 'aria-label': 'Quick replies, one per line' });
    replies.value = (s.replies || []).join('\n');
    const check = (key, label) => h('label.field.check', null, h('span', null, label),
      h('input', { type: 'checkbox', checked: !!s[key], onchange: async (e) => { const r = await waDo('settings', { [key]: e.target.checked }); if (r) draw(r); } }));
    box.replaceChildren(
      h('label.field.wide', null, h('span', null, 'Linked chats: they open straight away, and you can reply to them from the panel'),
        (s.links || []).length ? h('div.waLinks', null, ...s.links.map((l) => h('div.waLinkRow', null, h('span', null, l.chat), h('span.sub', null, '…' + l.ends),
          h('button', { onclick: async (e) => { e.preventDefault(); const r = await waDo('unlink', { chat: l.chat }); if (r) draw(r); } }, 'Remove')))) : h('span.sub', null, 'None yet.')),
      waLinkForm('', () => act('whatsapp', 'settings', {}).then((r) => { if (r) { waSettingsNow = r; draw(r); } })),
      h('label.field.wide', null, h('span', null, 'Quick replies, one per line (up to 12)'), replies,
        h('div.chips', null, h('button', { onclick: async (e) => { e.preventDefault(); const r = await waDo('settings', { replies: replies.value.split('\n').map((x) => x.trim()).filter(Boolean) }); if (r) { toast('Quick replies saved.'); draw(r); } } }, 'Save replies'))),
      check('sendForMe', 'Send replies for me: WhatsApp\'s Send is pressed only when the open chat\'s name and the text match exactly. Each send needs a second tap'),
      check('findByName', 'Find chats that are not linked by searching their name. WhatsApp comes to the front and the search is typed in'),
      waWebSettings(s, draw));
  };
  act('whatsapp', 'settings', {}).then((s) => { if (s) { waSettingsNow = s; draw(s); } });
}

// WhatsApp Web's part of the settings: where it opens, open or close, and log out (deletes its Edge profile).
function waWebSettings(s, draw) {
  const w = waWeb() || {};
  const where = h('select', { 'aria-label': 'Where WhatsApp Web opens', onchange: async (e) => { const r = await waDo('settings', { webPlace: e.target.value }); if (r) draw(r); } },
    ...[['whole', 'The whole screen'], ['left', 'The left half'], ['right', 'The right half']].map(([v, l]) => h('option', { value: v, selected: (s.webPlace || 'whole') === v }, l)));
  let armed = false;
  const forget = h('button', { onclick: async (e) => {
    e.preventDefault();
    if (!armed) { armed = true; setText(forget, 'Tap again to log out'); return; }
    forget.disabled = true;
    const said = await waDo('webForget', {});
    if (typeof said === 'string' && said.startsWith('WhatsApp Web is logged out') && waWeb()) waWeb().used = false; // until the next read
    const r = await act('whatsapp', 'settings', {});
    if (r) { waSettingsNow = r; draw(r); }
  } }, 'Log out and forget');
  return h('label.field.wide', null, h('span', null, 'WhatsApp Web: the official site in its own window on this screen, used with your fingers. This app never reads or presses anything in it'),
    h('div.chips', null, where, h('button', { onclick: (e) => { e.preventDefault(); waWebOpen(); } }, 'Open'), h('button', { onclick: (e) => { e.preventDefault(); waWebClose(); } }, 'Close'), w.used ? forget : null),
    h('span.sub', null, w.edge === false ? 'Needs Microsoft Edge.' : w.used ? 'Log out and forget deletes its sign-in from this PC. Your phone lists it under Linked devices, where you can log it out too.'
      : 'The first time, scan its QR code with your phone (WhatsApp, Linked devices). The sign-in stays in its own Edge profile on this PC.'));
}

TYPES.whatsapp = {
  fields: [['label', 'Title', 'text'], ['hidePreview', 'Hide message previews', 'check'], ['noPopups', 'Pop-up for new messages', 'checkOff'],
    ['noCallPopups', 'Pop-up for calls', 'checkOff']],
  form: waSettingsForm,
  compact: { label: 'WhatsApp', icon: 'chat', when: (s) => s.w <= 3 && s.h <= 2, summary: (d) => waSummary(waNow(d)) },
  build(t, node, spot) {
    const count = h('span.waCount'), calls = h('span.waCount.waCalls'), list = h('div.waList');
    let webOpen = false;
    const webBtn = press('globe', 'Open WhatsApp Web', () => (webOpen ? waWebClose() : waWebOpen()));
    node.classList.add('waTile');
    node.append(h('div.top', null, icon('chat'), h('b', null, t.label || 'WhatsApp'), calls, count, press('open', 'Open WhatsApp', () => waDo('open', {})), webBtn), list);
    let key = '';
    return (d) => {
      const w = waNow(d) || {};
      webOpen = !!(w.web && w.web.open);
      webBtn.hidden = !(w.web && w.web.edge);
      webBtn.classList.toggle('on', webOpen);
      webBtn.setAttribute('aria-label', webOpen ? 'Close WhatsApp Web' : 'Open WhatsApp Web');
      const next = JSON.stringify([w, Math.floor(Date.now() / 60000)]);
      if (next === key) return;
      key = next;
      setText(count, w.unread ? String(w.unread) : '');
      count.hidden = !w.unread;
      setText(calls, w.missed ? '📞 ' + w.missed : '');
      calls.hidden = !w.missed;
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
      list.replaceChildren(...chats.slice(0, Math.max(1, spot.h * 2 - 1)).map((c) => {
        const call = c.kind === 'call' || c.kind === 'missed';
        return h('div.waChat' + (c.muted ? '.muted' : '') + (c.kind === 'call' ? '.ringing' : ''), null,
          h('button.waOpen', { onclick: () => waChatSheet(c, t.hidePreview) },
            h('span.waTop', null, c.pinned ? h('span.waFlag', { 'aria-label': 'Pinned' }, '📌') : null, h('b', null, c.chat),
              c.muted ? h('span.waFlag', { 'aria-label': 'Muted' }, '🔕') : null,
              c.missed ? h('span.waBadge.waCallBadge', null, '📞 ' + c.missed) : null,
              c.count > 1 || (c.count === 1 && call) ? h('span.waBadge', null, String(c.count)) : null, h('span.sub', null, waClock(c.at))),
            t.hidePreview && !call ? null : h('span.waText', null, waLine(c, t.hidePreview))),
          h('button.round.waClear', { 'aria-label': 'Clear', onclick: () => act('whatsapp', 'clear', { chat: c.chat }) }, icon('close')));
      }));
    };
  }
};

// Its Add section ('WhatsApp') is listed in tiles.js (CATALOG_GROUPS).
CATALOG.push(['WhatsApp', 'WhatsApp messages', 'chat', { type: 'whatsapp', w: 6, h: 4 }]);
// A switch for the WhatsApp Web window: on opens it over the panel, off closes it.
// Without Microsoft Edge it cannot open: the switch says so in place of a plain "Not available".
TOGGLES.waWeb = ['WhatsApp Web', 'globe', 'globe', (d) => { const w = waWeb(d); return w && w.edge ? !!w.open : undefined; }, (on) => (on ? waWebOpen() : waWebClose()), null,
  (d) => { const w = waWeb(d); return w && w.edge === false ? ['Needs Microsoft Edge', () => toast('WhatsApp Web opens in Microsoft Edge, which is not on this PC.')] : null; }];
CATALOG.push(['WhatsApp', 'WhatsApp Web window', 'globe', { type: 'toggle', what: 'waWeb', w: 2, h: 2 }]);

// Pop-ups run whatever page is showing, from the data the panel already polls.
setInterval(() => { try { if (S.config) { checkWhatsApp(); waWebCloser(); } } catch (e) { console.error(e); } }, 2000);

// Top bar part (bar.js): unread messages and missed calls.
barSummaryPart('whatsapp', 'whatsapp', { label: 'WhatsApp unread and missed calls', group: 'WhatsApp', quiet: ['No new messages'] });

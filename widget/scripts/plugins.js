// Plugins and layout packs on the panel and in the editor.
//
// Plugins (companion\Plugins.cs, docs\PLUGIN-SDK.md): each runs in an <iframe sandbox="allow-scripts">, without
// allow-same-origin, so it has an opaque origin of its own and cannot read this page, its storage or the key. Its files
// come with a Content-Security-Policy that forbids every request. It talks to this page only by postMessage. Every
// request is checked here against the permissions its manifest asks for AND that the user allowed (S.config.pluginGrants),
// and this page makes the call itself. The key never goes into a frame.
//
// Layout packs (companion\Packs.cs): export and import screens, opened from the Backups page.

const PLUGIN_BASE = 'http://localhost:47820/plugins/';
const PLUGIN_PERMS = {
  'metrics:read': ['gauge', 'Read this PC\'s readings (CPU, memory, network and the rest)'],
  'media:read': ['music', 'See what is playing'],
  'media:control': ['play', 'Play, pause and skip'],
  'audio:read': ['speaker', 'See volume levels, audio devices and app volumes'],
  'audio:control': ['speaker', 'Change volume and mute'],
  'actions:run': ['bolt', 'Press the custom buttons you made'],
  storage: ['file', 'Save its own settings in your layout'],
  'network:fetch': ['globe', 'Reach these websites, through the app:'],
  'media:stream': ['play', 'Play YouTube and Twitch live streams in the panel\'s player when you tap one']
};
const pluginList = () => (S.data.plugins && S.data.plugins.list) || [];
const pluginInfo = (id) => pluginList().find((p) => p.id === id);
const pluginGrant = (id) => ((S.config && S.config.pluginGrants) || {})[id];
const grantHas = (g, key, value) => !!g && Array.isArray(g[key]) && g[key].includes(value);
// Allowed = the manifest asks for it and the user said yes to it.
const pluginMay = (id, perm) => { const p = pluginInfo(id); return !!p && p.permissions.includes(perm) && grantHas(pluginGrant(id), 'permissions', perm); };
// A plugin needs a (new) yes when it asks for anything, or any host, the user has not allowed yet.
const pluginNeedsOk = (p) => p.permissions.some((x) => !grantHas(pluginGrant(p.id), 'permissions', x)) || p.hosts.some((x) => !grantHas(pluginGrant(p.id), 'hosts', x));

// The hosts in plain words: fixed addresses, and any home-network device the user names in a setting (companion\Plugins.cs).
function pluginHostWords(p) {
  const fixed = p.hosts.filter((x) => !x.startsWith('setting:'));
  const home = (p.homeHosts || []).map((x) => 'a device on your home network that you choose in settings (' + x.label + ')');
  return [...fixed, ...home].join(', ');
}
const pluginHomeKeys = (p) => ((p && p.homeHosts) || []).map((x) => x.setting);

// The permission prompt. Resolves to true once allowed.
function pluginAllow(id) {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (yes) => {
      if (answered) return;
      answered = true;
      const p = pluginInfo(id);
      if (yes && p) {
        S.config.pluginGrants = S.config.pluginGrants || {};
        S.config.pluginGrants[id] = { permissions: p.permissions.slice(), hosts: p.hosts.slice(), version: p.version };
        if (typeof commit === 'function' && S.editing) commit(); else { save(); layout(); }
      }
      closeDrawer();
      resolve(!!(yes && p));
    };
    openDrawer('Allow this plugin?', (body) => {
      body.classList.add('pluginAsk');
      const p = pluginInfo(id);
      if (!p) return body.append(h('p', null, 'That plugin is not installed any more.'));
      body.append(
        h('div.card', null, h('b', null, p.name + ' ' + p.version), p.author ? h('span.sub', null, 'By ' + p.author) : null, p.description ? h('p', null, p.description) : null,
          h('p', null, 'Plugins run in a sealed box on the panel and never get this PC\'s key or files. But any plugin could send what you let it see to the internet, so only allow plugins you trust.')),
        h('div.field.wide', null, h('span', null, p.permissions.length ? 'It asks to:' : 'It asks for nothing: it can only draw in its tile.'),
          h('div.pluginPerms', null, p.permissions.map((x) => h('div', null, icon(PLUGIN_PERMS[x][0]), ' ', PLUGIN_PERMS[x][1], x === 'network:fetch' ? ' ' + pluginHostWords(p) : '')))),
        h('div.field.wide', null, h('div.chips', null,
          h('button', { onclick: () => answer(true) }, icon('check'), 'Allow'),
          h('button', { onclick: () => answer(false) }, icon('close'), 'Cancel'))));
    });
    // Closing the drawer, or opening another screen in it, counts as Cancel.
    const watchClose = setInterval(() => {
      if (answered) clearInterval(watchClose);
      else if ($('drawer').hidden || !$('drawer').querySelector('.pluginAsk')) { clearInterval(watchClose); answered = true; resolve(false); }
    }, 300);
  });
}

// Plugins in the Add screen, one entry each, refreshed whenever Add opens.
function pluginCatalog() {
  if (!CATALOG_GROUPS.some((g) => g[0] === 'Plugins')) CATALOG_GROUPS.push(['Plugins', 'Tiles from data\\plugins on this PC. Each asks before it can use anything']);
  for (let i = CATALOG.length - 1; i >= 0; i--) if (CATALOG[i][3].type === 'plugin') CATALOG.splice(i, 1);
  for (const p of pluginList()) {
    const settings = {};
    for (const s of p.settings) if (s.default !== null && s.default !== undefined) settings[s.key] = s.default;
    CATALOG.push(['Plugins', p.name, ICONS[p.icon] ? p.icon : 'bolt', { type: 'plugin', plugin: p.id, w: p.size.w, h: p.size.h, settings }]);
  }
}

// Below the Add screen's tiles: the plugins folder, the starter plugin, and any plugin that was refused, with why.
function pluginAddExtras(body) {
  const info = S.data.plugins || {};
  body.append(h('div.field.wide', null, h('span.catalogHead', null, h('b', null, 'Your plugins'), h('small', null, 'Put a plugin\'s folder in data\\plugins. See docs\\PLUGIN-SDK.md to write one')),
    h('div.chips', null,
      h('button', { onclick: () => act('plugins', 'open') }, icon('folder'), 'Open plugins folder on PC'),
      info.template && !pluginInfo('xcc.starter') && h('button', { onclick: async () => { if (await act('plugins', 'template') !== undefined) toast('The starter plugin is in data\\plugins. It shows in Plugins above in a moment.'); } }, icon('add'), 'Add the starter plugin'),
      // Written by the person's own Claude inside the sandbox's rules, installed only with a tap on the PC (skinmaker.js, companion\PluginMaker.cs).
      typeof smOpen === 'function' && h('button', { onclick: () => smOpen('plugin') }, icon('star'), 'Create plugin with AI')),
    ...(info.problems || []).map((x) => h('p.sub', null, x.folder + ': not loaded. ' + x.error))));
}

// The plugin's settings in the tile's form, drawn from its manifest. Values live in tile.settings.
function pluginForm(t, body, done) {
  const p = pluginInfo(t.plugin);
  if (!p) return body.append(h('p', null, 'The plugin ' + t.plugin + ' is not installed on this PC.'));
  t.settings = t.settings || {};
  const kinds = { text: 'text', secret: 'text', number: 'number', check: 'check', select: 'select' };
  for (const s of p.settings) {
    if (s.type === 'secret') { body.append(pluginSecretField(t, p, s, done)); continue; }
    if (t.settings[s.key] === undefined && s.default !== null && s.default !== undefined) t.settings[s.key] = s.default;
    const f = field(t.settings, [s.key, s.label, kinds[s.type], () => s.options], done);
    if (f) body.append(f);
  }
  if ((p.homeHosts || []).length || p.hosts.some((x) => /^https:\/\/((10|172|192)\.|[^/]*\.local(:|$))/.test(x))) body.append(pluginPinsField(p));
  body.append(h('div.field.wide', null, h('span', null, p.name + ' ' + p.version + (p.author ? ' by ' + p.author : '')),
    h('div.chips', null, h('button', { onclick: () => pluginAllow(p.id).then(() => openTile(t)) }, icon('shield'), 'Permissions'))));
}

// Certificates the user approved for this plugin's home devices, with Remove (they are kept by the companion, not the layout).
function pluginPinsField(p) {
  const list = h('div.pluginPins', null, h('p.sub', null, 'Loading...'));
  const draw = (pins) => list.replaceChildren(...(pins.length ? pins.map((x) => h('div.pluginPin', null,
    h('div', null, h('b', null, x.host), h('small', null, pluginFingerprint(x.sha256).slice(0, 4).join(' ') + ' ...')),
    h('button', { onclick: async () => { try { draw((await api('do', { service: 'plugins', action: 'cert.forget', args: { plugin: p.id, host: x.host } })).result || []); toast('Removed. The plugin asks again next time.'); } catch (e) { toast(e.message); } } }, icon('close'), 'Remove')))
    : [h('p.sub', null, 'None yet. When the plugin reaches a device with its own certificate, the tile asks you to approve it.')]));
  api('do', { service: 'plugins', action: 'cert.pins', args: { plugin: p.id } }).then((r) => draw(r.result || []), (e) => list.replaceChildren(h('p.sub', null, e.message)));
  return h('div.field.wide', null, h('span', null, 'Approved device certificates'), list);
}
const pluginFingerprint = (sha) => (String(sha || '').match(/.{1,4}/g) || []);

// On the tile, over the plugin's frame: a button only the panel draws, which opens the approval sheet.
function pluginCertOffer(rec, p, cert) {
  if (!cert || !rec.node.isConnected) return;
  const old = rec.node.querySelector('.pluginCertAsk');
  if (old) old.remove();
  rec.node.append(h('button.pluginCertAsk', { onclick: (e) => { e.stopPropagation(); pluginCertSheet(p, cert.host, cert.port).then((ok) => { if (!ok) toast('Try the plugin again, then approve.'); }); } },
    icon('shield'), 'Approve this device\'s certificate'));
}

// The approval sheet. It shows what this PC saw (asked from the companion, never taken from the plugin) and pins it
// only on the user's tap. Resolves to false when nothing is waiting for that host.
async function pluginCertSheet(p, host, port) {
  let r;
  try { r = (await api('do', { service: 'plugins', action: 'cert.pending', args: { plugin: p.id, host, port } })).result; } catch (e) { r = null; }
  if (!r || !r.cert) return false;
  const c = r.cert, day = (iso) => new Date(iso).toLocaleDateString();
  const pop = popup('Approve this device\'s certificate');
  const groups = pluginFingerprint(c.sha256);
  pop.body.append(h('div.pluginCert', null,
    r.replaces ? h('p.problem', null, 'This device\'s certificate has changed since you approved it. It may be a different device. Only trust it if you replaced or reset the device yourself.') : null,
    h('p', null, p.name + ' wants to reach ' + c.host + ':' + c.port + ' on your home network. Its certificate is not one Windows trusts, which is normal for a home device. Check the fingerprint matches the one the device shows, then trust it.'),
    h('div.certFacts', null,
      h('span', null, 'Device'), h('b', null, c.host + ':' + c.port),
      h('span', null, 'Fingerprint (SHA-256)'), h('code.certPrint', null, groups.slice(0, 8).join(' ') + '\n' + groups.slice(8).join(' ')),
      h('span', null, 'Issued to'), h('b', null, c.subject || '(no name)'),
      h('span', null, 'Valid'), h('b', null, day(c.from) + ' to ' + day(c.until))),
    h('div.chips', null,
      h('button.pill.certTrust', { disabled: true, onclick: async () => {
        try {
          await api('do', { service: 'plugins', action: 'cert.trust', args: { plugin: p.id, host: c.host, port: c.port, sha256: c.sha256 } });
          toast('Trusted. The plugin can reach this device now.');
          for (const f of pluginFrames) if (f.tile.plugin === p.id) { const b = f.node.querySelector('.pluginCertAsk'); if (b) b.remove(); }
          pop.close();
        } catch (e) { toast(e.message); }
      } }, icon('check'), 'Trust this certificate'),
      h('button.pill.quiet', { onclick: () => pop.close() }, icon('close'), 'Cancel'))));
  // Trust works only a moment after the sheet appears, so a tap meant for the tile underneath (a plugin can open this
  // sheet itself) never lands on it.
  setTimeout(() => { const b = pop.node.querySelector('.certTrust'); if (b) b.disabled = false; }, 1200);
  return true;
}

// A secret setting: typed here, kept in the PC's protected store, never shown again or put in the layout.
function pluginSecretField(t, p, s, done) {
  const input = h('input', { type: 'password', autocomplete: 'off', value: '', placeholder: '',
      onchange: async (e) => {
        try {
          const kept = (await api('do', { service: 'plugins', action: 'secret.set', args: { plugin: p.id, tile: t.id, key: s.key, value: e.target.value } })).result || [];
          if (kept.length) t.secrets = kept; else delete t.secrets;
          e.target.value = '';
          e.target.placeholder = kept.includes(s.key) ? 'Saved. Type to replace' : '';
          toast(kept.includes(s.key) ? 'Saved on this PC.' : 'Removed.');
          done();
        } catch (err) { toast(err.message); }
      } });
  api('do', { service: 'plugins', action: 'secrets.get', args: { plugin: p.id, tile: t.id } })
    .then((r) => { if (r.result && r.result[s.key] !== undefined) input.placeholder = 'Saved. Type to replace'; }, () => {});
  return h('label.field.text', null, h('span', null, s.label + ' (kept protected on this PC)'), input);
}

/* ---------- The bridge ---------- */

const pluginFrames = new Set();
function frameFor(source) {
  for (const rec of pluginFrames) {
    if (!rec.frame.isConnected) { pluginFrames.delete(rec); continue; }
    if (source && rec.frame.contentWindow === source) return rec;
  }
  return null;
}

// After 'ready' every message goes through a private channel handed to the plugin's own page. A page the frame navigates
// to afterwards (another site, or another plugin's files) does not have it, so it cannot use this plugin's permissions.
function pluginSend(rec, message) {
  if (rec.dead) return;
  try { if (rec.port) rec.port.postMessage(Object.assign({ xcc: 1 }, message)); } catch (e) { /* the frame went */ }
}

// A plugin frame that loads a second page has left its plugin: it is removed and loses the bridge.
function pluginStop(rec, why) {
  if (rec.dead) return;
  rec.dead = true;
  pluginFrames.delete(rec);
  try { if (rec.port) rec.port.close(); } catch (e) { /* closed */ }
  rec.frame.remove();
  rec.node.style.padding = '';
  rec.node.append(h('span.label', null, rec.frame.title || 'Plugin'), h('span.sub', null, why));
  console.warn('plugin ' + rec.tile.plugin + ': ' + why);
}

window.addEventListener('message', (e) => {
  const rec = frameFor(e.source);
  if (!rec || e.origin !== 'null' || rec.dead) return; // only our sandboxed frames, which always have an opaque origin
  const m = e.data;
  if (!m || typeof m !== 'object' || m.xcc !== 1 || m.call !== 'ready' || !Number.isSafeInteger(m.id)) return;
  // The one message that comes this way: 'ready', once. A second one means a new page is in the frame.
  if (rec.port) return pluginStop(rec, 'This plugin tried to leave its tile and was stopped.');
  // Only the page this frame was given knows its nonce (it is in that page's address). A page the frame navigated to,
  // even before the first one finished loading, does not, so it never gets the channel.
  if (!m.args || m.args.nonce !== rec.nonce) return pluginStop(rec, 'This plugin tried to leave its tile and was stopped.');
  const channel = new MessageChannel();
  rec.port = channel.port1;
  rec.port.onmessage = (x) => pluginMessage(rec, x.data);
  try { rec.frame.contentWindow.postMessage({ xcc: 1, port: true }, '*', [channel.port2]); } catch (err) { return; }
  pluginMessage(rec, m);
});

function pluginMessage(rec, m) {
  if (rec.dead) return;
  if (!m || typeof m !== 'object' || m.xcc !== 1 || typeof m.call !== 'string' || !Number.isSafeInteger(m.id)) return;
  // At most 40 requests a second from one tile.
  const now = Date.now();
  rec.calls = rec.calls.filter((at) => now - at < 1000);
  if (rec.calls.length >= 40) return pluginSend(rec, { re: m.id, ok: false, error: 'Too many requests.' });
  rec.calls.push(now);
  let size = 0;
  try { size = JSON.stringify(m.args === undefined ? null : m.args).length; } catch (err) { size = Infinity; }
  if (size > 300000) return pluginSend(rec, { re: m.id, ok: false, error: 'That request is too big.' });
  pluginCall(rec, m.call, m.args).then(
    (result) => pluginSend(rec, { re: m.id, ok: true, result: result === undefined ? null : result }),
    (err) => pluginSend(rec, { re: m.id, ok: false, error: String((err && err.message) || err) }));
}

const pluginSafe = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v));
const PLUGIN_EVENTS = { metrics: 'metrics:read', media: 'media:read', audio: 'audio:read', theme: null, settings: null };

function pluginMetrics() {
  return Object.values(metrics()).map((m) => ({ id: m.id, name: m.name, value: m.value, unit: m.unit || '', max: m.max || null }));
}
function pluginMedia(d) {
  const m = (d || S.data).media;
  if (!m || m.error || !m.title) return null;
  return { title: m.title, artist: m.artist || '', playing: !!m.playing, position: m.position || 0, length: m.length || 0, shuffle: !!m.shuffle, repeat: m.repeat || 'none' };
}
function pluginAudio(d) {
  const a = (d || S.data).audio;
  if (!a || a.error) return null;
  const end = (x) => (x ? { name: x.name, volume: x.volume, muted: !!x.muted } : null); // no device ids
  return { out: end(a.out), in: end(a.in), apps: (a.apps || []).map((x) => ({ id: x.id, name: x.name, volume: x.volume, muted: !!x.muted, playing: !!x.playing })) };
}
function pluginTheme(rec) {
  const style = getComputedStyle(rec.node), vars = {};
  for (const k of ['bg', 'tile', 'text', 'accent', 'ink', 'radius', 'gap', 'font', 'opacity', 'scale']) vars[k] = style.getPropertyValue('--' + k).trim();
  // The theme pack's variables (themes.js), with the Classic look's values when no pack is on (docs\PLUGIN-SDK.md).
  const classic = { edge: 'rgb(255 255 255 / 6%)', 'edge-width': '0px', shadow: '0 2px 6px rgb(0 0 0 / 18%)', numbers: 'Bahnschrift, "Segoe UI Variable Display", sans-serif', control: 'transparent', meter: '5px', glow: 'none' };
  for (const k of Object.keys(classic)) vars[k] = style.getPropertyValue('--t-' + k).trim() || classic[k];
  for (const k of ['muted', 'line']) vars[k] = style.getPropertyValue('--' + k).trim();
  // The tile's own Customise look (looks.js): density, text size and background style, for the plugin to follow.
  const tl = rec.tile.custom || {};
  vars.density = tl.density || 'normal';
  vars['text-scale'] = String(TEXT_SIZES[rec.tile.textSize] || 1);
  vars['gap-inner'] = { compact: '6px', roomy: '16px' }[tl.density] || '10px';
  vars.pad = tl.density === 'roomy' ? '22px 26px' : '16px 18px';
  vars['bg-style'] = tl.bg || (rec.tile.bg ? 'solid' : 'theme');
  vars.icons = tl.icons || 'theme';
  return { mode: document.documentElement.dataset.mode || 'dark', style: document.documentElement.dataset.style || 'classic', vars };
}
// The manifest's "secret" settings live in the PC's protected store (companion\Plugins.cs), never in the layout.
const pluginSecretKeys = (p) => ((p && p.settings) || []).filter((s) => s.type === 'secret').map((s) => s.key);
function pluginSecrets(rec) {
  if (!rec.secrets) rec.secrets = rec.tile.bar || !pluginSecretKeys(pluginInfo(rec.tile.plugin)).length ? Promise.resolve({})
    : api('do', { service: 'plugins', action: 'secrets.get', args: { plugin: rec.tile.plugin, tile: rec.tile.id } }).then((r) => r.result || {}, () => { rec.secrets = null; return {}; });
  return rec.secrets;
}
function pluginSettings(t, secrets) {
  if (t.bar) return pluginSafe(t.settings); // a bar part: its own settings, defaults already in
  const p = pluginInfo(t.plugin), out = {}, own = pluginSafe(t.settings || {});
  for (const s of (p && p.settings) || []) if (s.default !== null && s.default !== undefined) out[s.key] = s.default;
  for (const k of pluginSecretKeys(p)) delete own[k];
  return Object.assign(out, own, secrets || {});
}
// Secret values from older layouts (kept in plain text in tile.settings) move to the protected store.
async function pluginMoveSecrets(t, p) {
  let moved = false;
  for (const k of pluginSecretKeys(p)) {
    if (!t.settings || t.settings[k] === undefined) continue;
    const value = String(t.settings[k] === null ? '' : t.settings[k]);
    try { await api('do', { service: 'plugins', action: 'secret.set', args: { plugin: p.id, tile: t.id, key: k, value } }); } catch (e) { return; }
    delete t.settings[k];
    if (value) t.secrets = [...new Set([...(t.secrets || []), k])];
    moved = true;
  }
  if (!moved) return;
  // Saved twice: the companion keeps the previous layout as config.json.bak, which would still hold the plain value.
  save();
  setTimeout(() => saving.then(() => save()), 1200);
}
const buttonTiles = () => Object.values(S.config.panels || {}).flatMap((p) => p.tiles || []).filter((t) => t.type === 'button' && (t.steps || []).length);

// playStream's arguments, checked: a YouTube video id (11 characters) or channel id (UC + 22), or a Twitch channel name.
// Never a web address. A channel id plays the channel's current live stream; the title is only text for the player's bar.
function pluginStream(a) {
  const service = a.service === 'youtube' || a.service === 'twitch' ? a.service : '';
  if (!service) throw new Error('playStream takes service "youtube" or "twitch".');
  const id = typeof a.id === 'string' ? a.id.trim() : '';
  const title = typeof a.title === 'string' ? a.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) : '';
  if (service === 'twitch') {
    if (!/^[A-Za-z0-9_]{3,25}$/.test(id)) throw new Error('A Twitch stream is its channel name: 3 to 25 letters, digits or _.');
    const name = id.toLowerCase();
    return { p: 'twitch', name, display: title || name };
  }
  if (/^UC[A-Za-z0-9_-]{22}$/.test(id)) return { p: 'youtube', name: id, display: title || 'YouTube live', title: title || undefined, live: true };
  if (/^[A-Za-z0-9_-]{11}$/.test(id)) return { p: 'youtube', name: id, video: id, display: title || 'YouTube', title: title || undefined };
  throw new Error('A YouTube stream is an 11-character video id or a channel id (UC and 22 more characters).');
}
// Only for an engine that cannot tell whether the user tapped: the panel asks, naming the plugin and the stream.
function pluginStreamAsk(p, s) {
  return new Promise((done) => {
    const at = sheetLayer();
    const end = (yes) => { at.close(); done(yes); };
    at.node.replaceChildren(h('div.sheetTop', null, h('b', null, p.name + ' wants to play a stream')),
      h('div.field.wide', null, h('span', null, (s.display || s.name) + ' on ' + (s.p === 'twitch' ? 'Twitch' : 'YouTube'))),
      h('div.step', null, h('button.pill', { onclick: () => end(true) }, icon('play'), h('span', null, 'Play')), h('button.pill.quiet', { onclick: () => end(false) }, h('span', null, 'Cancel'))));
  });
}

// Every request a plugin can make. Anything else is refused.
async function pluginCall(rec, call, args) {
  const t = rec.tile, id = t.plugin, p = pluginInfo(id);
  if (!p || pluginNeedsOk(p) && call !== 'ready') throw new Error('This plugin has not been allowed yet.');
  const need = (perm) => { if (!pluginMay(id, perm)) throw new Error('This plugin may not use ' + perm + '.'); };
  const a = args && typeof args === 'object' ? args : {};
  switch (call) {
    case 'ready':
      rec.ready = true;
      return { plugin: { id: p.id, name: p.name, version: p.version }, permissions: p.permissions.filter((x) => pluginMay(id, x)), allowed: !pluginNeedsOk(p),
        settings: pluginSettings(t, await pluginSecrets(rec)), theme: pluginTheme(rec), size: { w: rec.spot.w, h: rec.spot.h }, place: t.bar ? 'bar' : 'tile', part: t.bar ? t.bar.id : null, editing: !!S.editing };
    case 'subscribe': {
      if (!(a.event in PLUGIN_EVENTS)) throw new Error('Unknown event: ' + a.event);
      if (PLUGIN_EVENTS[a.event]) need(PLUGIN_EVENTS[a.event]);
      rec.subs.add(a.event);
      rec.last[a.event] = '';
      pluginPush(rec, S.data, true);
      return true;
    }
    case 'metrics': need('metrics:read'); return pluginMetrics();
    case 'media': need('media:read'); return pluginMedia();
    case 'audio': need('audio:read'); return pluginAudio();
    case 'act': {
      const x = a.args && typeof a.args === 'object' ? a.args : {};
      let sent;
      if (a.service === 'media' && ['toggle', 'next', 'previous', 'seek'].includes(a.action)) {
        need('media:control');
        sent = a.action === 'seek' ? { value: Number(x.value) || 0 } : {};
      } else if (a.service === 'audio' && ['volume', 'mute', 'appVolume', 'appMute'].includes(a.action)) {
        need('audio:control');
        sent = { flow: x.flow === 'in' ? 'in' : 'out' };
        if (a.action.endsWith('Volume') || a.action === 'volume') sent.value = clamp(Number(x.value) || 0, 0, 100);
        else sent.value = !!x.value;
        if (a.action.startsWith('app')) sent.app = String(x.app || '').slice(0, 200);
      } else throw new Error('Not something plugins may do: ' + String(a.service).slice(0, 30) + '.' + String(a.action).slice(0, 30));
      const r = await api('do', { service: a.service, action: a.action, args: sent });
      pollSoon();
      return pluginSafe(r.result);
    }
    case 'buttons': need('actions:run'); return buttonTiles().map((b) => ({ id: b.id, label: b.label || 'Button' }));
    case 'press': {
      need('actions:run');
      const b = buttonTiles().find((x) => x.id === a.id);
      if (!b) throw new Error('No custom button with that id.');
      await api('do', { service: 'actions', action: 'run', args: { steps: b.steps } });
      pollSoon();
      return true;
    }
    case 'keyboard': { // values for one of the plugin's keyboard add-ins (CenterpieceAddins.cs); no permission: it only shows them
      const k = (p.keyboardAddins || []).find((x) => x.id === a.id);
      if (!k) throw new Error('No keyboard add-in with that id in the manifest.');
      const values = {};
      for (const [key, v] of Object.entries(a.values && typeof a.values === 'object' ? a.values : {}).slice(0, 20))
        if (/^[A-Za-z0-9_]{1,32}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof v)) values[key] = String(v).slice(0, 60);
      // At most one request every 500 ms per add-in; a quicker one waits, and only the latest values are sent
      return pluginKeyboardSend('plugin:' + p.id + ':' + k.id, values);
    }
    case 'settings.get': return pluginSettings(t, await pluginSecrets(rec));
    case 'settings.set': {
      need('storage');
      if (t.bar) throw new Error('A bar part cannot change its settings; they are set in the editor\'s Top bar page.');
      const next = Object.assign({}, t.settings || {}), secret = pluginSecretKeys(p), secrets = {};
      for (const [k, v] of Object.entries(a)) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k)) throw new Error('Setting names are letters, digits and _.');
        if (pluginHomeKeys(p).includes(k)) throw new Error('The device address (' + k + ') is chosen by the user in the tile\'s settings, not by the plugin.');
        if (secret.includes(k)) { // to the protected store, not the layout
          if (v !== null && typeof v !== 'string') throw new Error('A secret setting must be text.');
          if (v !== null && v.length > 4096) throw new Error('A secret setting must stay under 4 KB.');
          secrets[k] = v === null ? '' : v;
        }
        else if (v === null) delete next[k]; else next[k] = pluginSafe(v);
      }
      if (JSON.stringify(next).length > 16384) throw new Error('A plugin\'s settings must stay under 16 KB.');
      for (const [k, v] of Object.entries(secrets)) {
        const kept = (await api('do', { service: 'plugins', action: 'secret.set', args: { plugin: id, tile: t.id, key: k, value: v } })).result || [];
        if (kept.length) t.secrets = kept; else delete t.secrets; // only which secrets are set, never their values
      }
      t.settings = next;
      save();
      for (const r of pluginFrames) if (r.tile.id === t.id) r.secrets = null;
      for (const r of pluginFrames) if (r.tile.id === t.id && r !== rec && r.subs.has('settings')) pluginSend(r, { event: 'settings', data: pluginSettings(t, await pluginSecrets(r)) });
      return pluginSettings(t, await pluginSecrets(rec));
    }
    case 'fetch': {
      need('network:fetch');
      const headers = a.headers && typeof a.headers === 'object' ? a.headers : {};
      const r = await api('do', { service: 'plugins', action: 'fetch', args: { id, tile: t.id, url: String(a.url || ''), method: String(a.method || 'GET'), headers, body: a.body === undefined || a.body === null ? null : String(a.body) } });
      // A home device's certificate this PC does not trust yet: the tile offers the approval sheet (only the user approves).
      if (r.result && /^cert_/.test(r.result.error || '') && !t.bar) pluginCertOffer(rec, p, r.result.cert);
      return r.result;
    }
    case 'playStream': { // a YouTube or Twitch stream in the panel's own player (streams.js stWatch), only right after a tap
      need('media:stream');
      if (t.bar) throw new Error('A bar part cannot open the player. Play streams from the plugin\'s tile.');
      const s = pluginStream(a);
      if (Date.now() - (rec.streamAt || 0) < 2000) throw new Error('A stream was opened a moment ago.');
      // A tap in the plugin's frame also counts for this page (Chromium passes a frame's user activation to the pages
      // around it) and leaves that frame focused, so both together mean the user tapped in this tile just now: a plugin
      // cannot start playback by itself or ride on a tap elsewhere on the panel. An engine without that check asks first.
      const tapped = navigator.userActivation ? navigator.userActivation.isActive && document.activeElement === rec.frame : await pluginStreamAsk(p, s);
      if (!tapped) throw new Error('A stream plays only when the user taps to play it.');
      if (typeof stWatch !== 'function') throw new Error('The panel\'s player is not available here.');
      rec.streamAt = Date.now();
      stWatch(s);
      return true;
    }
    case 'cert.ask': { // shows the approval sheet for a certificate this PC was refused; the plugin cannot approve it
      need('network:fetch');
      if (t.bar) throw new Error('A bar part cannot open a sheet. Approve the certificate from the plugin\'s tile.');
      if (Date.now() - (rec.certAskAt || 0) < 30000) throw new Error('The approval sheet was shown a moment ago. Use the button on the tile.');
      rec.certAskAt = Date.now();
      if (!await pluginCertSheet(p, String(a.host || ''), Number(a.port) || 443)) throw new Error('No certificate is waiting for approval for that host. Make the request first.');
      return true;
    }
  }
  throw new Error('Unknown request: ' + call.slice(0, 40));
}

// Live updates to the plugins that asked for them: metrics once a second, the rest as they change.
function pluginPush(rec, d, now) {
  if (!rec.ready || !rec.frame.isConnected) return;
  const send = (event, data, every) => {
    if (!rec.subs.has(event)) return;
    if (every && !now && Date.now() - (rec.at[event] || 0) < every) return;
    const text = JSON.stringify(data);
    if (text === rec.last[event] && !now) return;
    rec.last[event] = text;
    rec.at[event] = Date.now();
    pluginSend(rec, { event, data });
  };
  // Each payload is only built when it is wanted and due.
  const due = (event, every) => rec.subs.has(event) && (now || Date.now() - (rec.at[event] || 0) >= every);
  if (due('metrics', 1000) && pluginMay(rec.tile.plugin, 'metrics:read')) send('metrics', pluginMetrics(), 1000);
  if (due('media', 250) && pluginMay(rec.tile.plugin, 'media:read')) send('media', pluginMedia(d), 250);
  if (due('audio', 250) && pluginMay(rec.tile.plugin, 'audio:read')) send('audio', pluginAudio(d), 250);
  if (due('theme', 1000)) send('theme', pluginTheme(rec), 1000);
}

TYPES.plugin = {
  fields: [],
  share: ['plugin'],
  form: pluginForm,
  build(t, node, spot) {
    const p = pluginInfo(t.plugin);
    node.classList.add('pluginTile');
    const say = (title, text, button) => node.append(h('span.label', null, title), h('span.sub', null, text), button || null);
    if (!p) {
      say(t.label || 'Plugin', S.data.plugins ? 'The plugin ' + t.plugin + ' is not installed on this PC.' : 'Loading...');
      let asked = false;
      return () => { if (!asked && pluginInfo(t.plugin)) { asked = true; setTimeout(layout, 0); } };
    }
    if (pluginNeedsOk(p)) {
      say(p.name, pluginGrant(p.id) ? 'This plugin was updated and asks for more. Review it to use it again.' : 'This plugin needs your OK before it runs.',
        h('button.pill', { onclick: () => pluginAllow(p.id).then((ok) => ok && layout()) }, 'Review'));
      return;
    }
    const rec = pluginFrame(p, p.entry, node, t, spot);
    if (pluginSecretKeys(p).some((k) => t.settings && t.settings[k] !== undefined)) pluginMoveSecrets(t, p);
    return (d) => pluginPush(rec, d);
  }
};

// A plugin's sealed frame in node, showing page (its tile's entry, or a bar part's page), wired to the bridge.
function pluginFrame(p, page, node, t, spot) {
  // The sandbox is set before the address, so the frame never loads without it.
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', '');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('loading', 'eager');
  frame.title = p.name;
  frame.tabIndex = -1;
  Object.assign(frame.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0', background: 'transparent', borderRadius: 'inherit', pointerEvents: S.editing ? 'none' : '' });
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  frame.src = PLUGIN_BASE + encodeURIComponent(p.id) + '/' + page.split('/').map(encodeURIComponent).join('/') + '?v=' + encodeURIComponent(p.version) + '#xcc=' + nonce;
  Object.assign(node.style, { padding: '0', overflow: 'hidden', position: 'relative' });
  const rec = { frame, node, tile: t, spot, nonce, subs: new Set(), last: {}, at: {}, calls: [], ready: false, loads: 0, port: null, dead: false, secrets: null };
  // The plugin's own page loads once. Any later load is a navigation (to a website, or to another plugin's files).
  frame.addEventListener('load', () => { if (++rec.loads > 1) pluginStop(rec, 'This plugin tried to leave its tile and was stopped.'); });
  node.append(frame);
  // Drop frames of tiles drawn before and since taken off the page. Only frames that have loaded count: tiles of this
  // same layout pass are built before they join the page, so they are not connected yet.
  for (const r of pluginFrames) if (r.loads && !r.frame.isConnected) pluginFrames.delete(r);
  pluginFrames.add(rec);
  return rec;
}

/* ---------- Plugin add-ins on the Centerpiece keyboard (CenterpieceAddins.cs) ---------- */

// Each allowed plugin's manifest keyboardAddins entry becomes the overlay add-in 'plugin:<id>:<add-in>'. Only the panel
// registers them: when the list changes, and every 10 minutes in case the companion restarted (overlayAddinKeep
// drops plugin ones no longer listed; panel:<app> ones are left alone). Values come from the
// plugin's own pages (xcc.keyboard), so they show "-" when none of its pages has sent any for 2 minutes.
let pluginKeyboardSent = '', pluginKeyboardAt = 0;
const pluginKeyboardQueue = new Map(); // add-in id -> { at, values, timer }
// The same values again are only sent once a minute (so they don't go stale): a plugin that reports every second, with
// nothing new, no longer costs a request each time.
function pluginKeyboardSend(id, values) {
  const q = pluginKeyboardQueue.get(id) || { at: 0, values: null, timer: 0, sent: '', sentAt: 0 };
  pluginKeyboardQueue.set(id, q);
  const text = JSON.stringify(values);
  if (!q.timer && text === q.sent && Date.now() - q.sentAt < 60000) return true;
  q.values = values;
  const go = () => { q.timer = 0; q.at = Date.now(); const v = q.values; q.values = null;
    const t = JSON.stringify(v); if (t === q.sent && Date.now() - q.sentAt < 60000) return;
    q.sent = t; q.sentAt = Date.now();
    api('do', { service: 'centerpiece', action: 'overlayValues', args: { id, values: v } }).catch(() => { q.sent = ''; }); };
  if (q.timer) return true;
  const wait = 500 - (Date.now() - q.at);
  if (wait <= 0) go(); else q.timer = setTimeout(go, wait);
  return true;
}
// Also on a timer: the plugin list can arrive after the first layout, and the companion may restart.
setInterval(() => { try { pluginKeyboardSync(); } catch (e) { /* the next one tries again */ } }, 15000);
function pluginKeyboardSync() {
  if (!inWidget || !S.data.plugins) return;
  const want = pluginList().filter((p) => !pluginNeedsOk(p)).flatMap((p) => (p.keyboardAddins || []).map((k) => ({
    id: 'plugin:' + p.id + ':' + k.id, name: p.name + ': ' + k.label, w: k.w, h: k.h, template: k.template })));
  const sig = JSON.stringify(want);
  if (sig === pluginKeyboardSent && Date.now() - pluginKeyboardAt < 600000) return;
  pluginKeyboardSent = sig; pluginKeyboardAt = Date.now();
  // The whole list each time: the companion drops any plugin add-in not in it (also ones from before a reload)
  api('do', { service: 'centerpiece', action: 'overlayAddinKeep', args: { ids: want.map((k) => k.id) } }).catch(() => {});
  for (const k of want) api('do', { service: 'centerpiece', action: 'overlayAddin', args: k }).catch(() => {});
}

/* ---------- Plugin parts in the top bar (bar.js) ---------- */

// Each manifest barParts entry becomes the bar part 'plugin:<id>:<part>'. Its settings live on the part (bar.js), and
// reach the plugin read-only: a bar part cannot change its own settings, keep secrets, or open a sheet.
const pluginBarKinds = new Set();
function pluginBarSync(onRun) {
  pluginKeyboardSync();
  if (typeof barPart !== 'function') return;
  // Parts of plugins taken out of data\plugins go, so the editor shows them as not available on this PC.
  const live = new Set(pluginList().flatMap((p) => (p.barParts || []).map((bp) => 'plugin:' + p.id + ':' + bp.id)));
  if (S.data.plugins) for (const kind of pluginBarKinds) if (!live.has(kind)) { delete BAR_PARTS[kind]; pluginBarKinds.delete(kind); }
  for (const p of pluginList()) for (const bp of p.barParts || []) {
    const kind = 'plugin:' + p.id + ':' + bp.id;
    pluginBarKinds.add(kind);
    barPart(kind, {
      label: p.name + ': ' + bp.label, group: 'Plugins', icon: ICONS[p.icon] ? p.icon : 'bolt', cells: bp.cells,
      fields: bp.settings.map((s) => [s.key, s.label, s.type, () => s.options]),
      render(node, part) {
        if (!pluginInfo(p.id)) { node.hidden = true; return null; } // uninstalled since
        if (pluginNeedsOk(pluginInfo(p.id))) {
          node.append(h('span.bpText', null, p.name + ': needs your OK (add its tile to review it)'));
          node.hidden = !S.editing;
          return null;
        }
        const values = {};
        for (const s of bp.settings) values[s.key] = part[s.key] !== undefined ? part[s.key] : s.default;
        const t = { id: 'bar-' + part.id, plugin: p.id, settings: values, bar: bp };
        const rec = pluginFrame(pluginInfo(p.id), bp.page, node, t, { w: bp.cells, h: 1 });
        // A frame has no width of its own: the part takes its share of the bar's cells, and the pill's height.
        let width = '';
        const fit = () => {
          const holder = node.closest('.barHolder');
          if (!holder) return;
          const w = Math.floor(holder.clientWidth * bp.cells / Math.max(1, barShape() === 'strip' ? Math.round(panel().w / CELL) : barCells())) + 'px';
          if (w !== width) { width = w; Object.assign(node.style, { width: w, alignSelf: 'stretch', flex: 'none' }); } // only when it changed
        };
        requestAnimationFrame(fit);
        return (d) => { fit(); pluginPush(rec, d); };
      }
    });
  }
  // Parts on this panel from plugins that are not listed yet: draw again once the plugin list arrives.
  const missing = (((panel() && panel().bar) || {}).parts || []).some((x) => String(x.kind).startsWith('plugin:') && !BAR_PARTS[x.kind]);
  if (missing && !S.data.plugins && onRun) {
    let asked = false;
    onRun(() => { if (!asked && S.data.plugins) { asked = true; setTimeout(layout, 0); } });
  }
}

/* ---------- Layout packs ---------- */

// What each tile type may put in a pack: its own share list, or the one tiles.js keeps for it.
function packShare() {
  const share = {}, plugins = {};
  for (const k of Object.keys(TYPES)) share[k] = (TYPES[k].share || (typeof TILE_SHARE !== 'undefined' && TILE_SHARE[k]) || []).slice();
  for (const p of pluginList()) plugins[p.id] = p.settings.filter((s) => s.type !== 'secret').map((s) => s.key);
  return { share, plugins };
}

// Tile types that need something set up on the PC that imports them: [what to say, which editor page opens it].
const PACK_NEEDS = {
  discord: ['Connect Discord', 'connections'], bambu: ['Add your printer', 'connections'], bambuCam: ['Add your printer', 'connections'],
  lights: ['Add your Nanoleaf lights', 'connections'], clip: ['Set up the web clip', 'connections'], cameras: ['Choose your cameras', 'cameras'],
  weather: ['Set your town or city', 'tile'], note: ['Write the note', 'tile'], checklist: ['Add the items', 'tile'], sports: ['Add your teams', 'tile'],
  buds: ['Connect Galaxy Buds over Bluetooth', null], centerpiece: ['Needs the Centerpiece keyboard', null]
};

function packNeeds(panelName, fromCompanion) {
  const list = (fromCompanion || []).slice();
  const p = S.config.panels[panelName];
  for (const t of (p && p.tiles) || []) {
    if (list.some((x) => x.id === t.id)) continue;
    const need = PACK_NEEDS[t.type] || (t.type === 'media' && t.from === 'ytm' ? ['Connect YouTube Music', 'connections'] : t.type === 'menu' && t.what === 'clip' ? ['Set up the web clip', 'connections'] : null);
    if (need) list.push({ panel: panelName, id: t.id, type: t.type, label: t.label || '', why: need[0], page: need[1] });
  }
  return list;
}

function packNeedsList(body, panelName, needs) {
  if (!needs.length) return body.append(h('p', null, 'Every tile is ready to use.'));
  body.append(h('div.field.wide', null, h('span', null, 'Needs connecting'), h('div.backups', null, needs.map((n) => {
    const tile = () => (S.config.panels[panelName] && S.config.panels[panelName].tiles || []).find((x) => x.id === n.id);
    const page = n.page || (n.type === 'plugin' ? 'plugins' : 'tile');
    const go = page === 'connections' ? () => openConnections() : page === 'cameras' ? () => openCameras()
      : page === 'plugins' ? () => openAdd() : page === 'tile' ? () => { if (S.panel !== panelName) setPanel(panelName); const t = tile(); if (t) { S.selected = t.id; layout(); openTile(t); } } : null;
    return h('div.backup', null, h('div', null, h('b', null, n.label || n.type), h('span.sub', null, n.why)), go ? h('button', { onclick: go }, 'Open') : null);
  }))));
}

// Edits still waiting to be saved go first, so a pack holds what is on screen and an import never drops them.
async function packFlush() {
  if (saveTimer) { save(); await new Promise((r) => setTimeout(r, 450)); }
  await saving;
}

async function packDownload(name) {
  try {
    const r = await fetch(API + '/pack?name=' + encodeURIComponent(name), { headers: { 'X-Key': window.CC_KEY || '' } });
    if (!r.ok) throw new Error('Could not download the pack.');
    const a = h('a', { href: URL.createObjectURL(await r.blob()), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { toast(e.message); }
}

function packExportSheet() {
  const opts = { panels: [S.panel], name: '', includeTheme: true, includeCommands: false };
  let done = null, busy = false;
  openDrawer('Export a layout pack', (body) => {
    if (done) {
      body.append(h('p', null, 'Saved ' + done.name + ' (' + done.kb + ' KB) in the packs folder on your PC.'),
        ...(done.notes || []).map((n) => h('p.sub', null, n)),
        h('div.field.wide', null, h('div.chips', null,
          !inWidget && h('button', { onclick: () => packDownload(done.name) }, icon('download'), 'Download it'),
          h('button', { onclick: () => act('packs', 'open') }, icon('folder'), 'Open packs folder on PC'))));
      if (done.needs.length) body.append(h('p', null, 'Whoever imports it will need to set up again:'), ...done.needs.map((n) => h('p.sub', null, (n.label || n.type) + ': ' + n.why)));
      return;
    }
    const name = h('input', { type: 'text', placeholder: 'Pack name', 'aria-label': 'Pack name', maxLength: 40, value: opts.name, oninput: (e) => { opts.name = e.target.value; } });
    body.append(
      h('p', null, 'A pack holds your panels, pages, tiles and look, ready to share. It never holds this PC\'s key, sign-ins, passwords, device ids, camera or printer details, or panel names. Notes, checklists and your town are left out too.'),
      h('div.field.wide', null, h('span', null, 'Panels'), h('div.chips', null, Object.keys(S.config.panels).map((p) =>
        h('button' + (opts.panels.includes(p) ? '.on' : ''), { onclick: () => { opts.panels = opts.panels.includes(p) ? opts.panels.filter((x) => x !== p) : [...opts.panels, p]; drawer(); } }, p)))),
      h('label.field.wide', null, h('span', null, 'Name'), name),
      field(opts, ['includeTheme', 'Include the look (colours, font and background picture)', 'check'], () => {}),
      field(opts, ['includeCommands', 'Include custom commands (button steps, scripts and rules)', 'check'], () => {}),
      opts.includeCommands ? h('p.warn', null, 'Commands can run anything on a PC. Only include them if you are sure they hold nothing private (paths, names, addresses) and are safe for others to run.') : null,
      h('div.field.wide', null, h('div.chips', null, h('button', { disabled: busy || !opts.panels.length, onclick: async () => {
        busy = true;
        drawer();
        await packFlush();
        const r = await act('packs', 'export', Object.assign({ panels: opts.panels, name: opts.name, includeTheme: !!opts.includeTheme, includeCommands: !!opts.includeCommands }, packShare()));
        busy = false;
        if (r) { done = r; if (!inWidget) packDownload(r.name); }
        if (drawer) drawer();
      } }, icon('download'), busy ? 'Exporting...' : 'Export pack'))));
  });
}

function packImportSheet() {
  let list = null, chosen = null, info = null, result = null, busy = false;
  const opts = { panel: '', mode: 'new', target: S.panel, newName: '', useTheme: false, keepCommands: false };
  const refresh = async () => { const r = await act('packs', 'list'); list = (r && r.list) || []; if (drawer) drawer(); };
  const pick = async (name) => {
    chosen = name; info = null;
    if (drawer) drawer();
    info = await act('packs', 'inspect', { name });
    if (!info) chosen = null;
    else { opts.panel = info.panels[0].name; opts.newName = name.replace(/\.xccpack$/, '').replace(/ \d{4}-\d\d-\d\d.*$/, '').slice(0, 30); }
    if (drawer) drawer();
  };
  const file = h('input', { type: 'file', accept: '.xccpack,application/zip', hidden: true, onchange: async () => {
    const f = file.files[0];
    if (!f) return;
    try {
      const r = await fetch(API + '/pack?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'X-Key': window.CC_KEY || '', 'Content-Type': 'application/octet-stream' }, body: f });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'That pack was refused.');
      await refresh();
      pick(data.name);
    } catch (e) { toast(e instanceof TypeError ? 'The companion app is not running.' : e.message); }
  } });
  refresh();
  openDrawer('Import a layout pack', (body) => {
    if (result) {
      body.append(h('p', null, 'Imported as the panel "' + result.panel + '". Your previous layout was saved as a backup first.'), ...(result.notes || []).map((n) => h('p.sub', null, n)));
      return packNeedsList(body, result.panel, result.needs);
    }
    if (!chosen) {
      body.append(h('p', null, 'Packs are kept in the packs folder on your PC. Choose one to see what it holds before anything changes.'),
        h('div.field.wide', null, h('div.chips', null,
          !inWidget && h('button', { onclick: () => file.click() }, icon('upload'), 'Choose a pack file'), file,
          h('button', { onclick: () => act('packs', 'open') }, icon('folder'), 'Open packs folder on PC'))));
      if (!list) return body.append(h('p', null, 'Loading packs...'));
      if (!list.length) return body.append(h('p', null, 'No packs yet.'));
      return body.append(h('div.field.wide', null, h('span', null, 'Packs on this PC'), h('div.backups', null, list.map((p) =>
        h('div.backup', null, h('div', null, h('b', null, p.name.replace(/\.xccpack$/, '')), h('span.sub', null, p.at + ' - ' + p.kb + ' KB')), h('button', { onclick: () => pick(p.name) }, 'Open'))))));
    }
    if (!info) return body.append(h('p', null, 'Checking ' + chosen + '...'));
    const mine = Object.keys(S.config.panels);
    body.append(
      h('p', null, chosen.replace(/\.xccpack$/, '') + ': ' + info.panels.map((p) => p.name + ' (' + p.tiles + ' tiles)').join(', ') + (info.app ? ', made with version ' + info.app : '') + '.'),
      info.panels.length > 1 ? field(opts, ['panel', 'Which panel', 'select', () => info.panels.map((p) => [p.name, p.name])], () => drawer()) : null,
      field(opts, ['mode', 'Import as', 'select', () => [['new', 'A new panel'], ['replace', 'Replace one of your panels']]], () => drawer()),
      opts.mode === 'new' ? h('label.field', null, h('span', null, 'New panel\'s name'), h('input', { type: 'text', value: opts.newName, maxLength: 30, oninput: (e) => { opts.newName = e.target.value; } }))
        : field(opts, ['target', 'Replace', 'select', () => mine.map((p) => [p, p])], () => drawer()),
      info.theme ? field(opts, ['useTheme', 'Use the pack\'s look' + (info.pictures ? ' and background picture' : ''), 'check'], () => drawer()) : null,
      info.plugins.length ? h('p.sub', null, 'Uses plugins: ' + info.plugins.join(', ') + '. Install them in data\\plugins for those tiles to work.') : null);
    if (info.commands.length) {
      body.append(h('div.field.wide', null, h('span', null, 'This pack has ' + info.commands.length + ' custom command' + (info.commands.length === 1 ? '' : 's') + '. They are left out unless you keep them.'),
        h('div.packCommands', { style: { maxHeight: '40vh', overflowY: 'auto', display: 'grid', gap: '6px' } }, info.commands.map((c) => h('div', null, h('b', null, c.where + ' - ' + c.kind), h('code', { style: { display: 'block', whiteSpace: 'pre-wrap', wordBreak: 'break-all', opacity: '0.8' } }, c.text))))),
        field(opts, ['keepCommands', 'Keep these commands (they can run anything on this PC: only if you trust whoever made the pack)', 'check'], () => drawer()));
    }
    body.append(h('div.field.wide', null, h('div.chips', null,
      h('button', { disabled: busy, onclick: async () => {
        busy = true;
        drawer();
        await packFlush();
        const r = await act('packs', 'import', Object.assign({ name: chosen }, opts, packShare()));
        busy = false;
        if (r) {
          saveTimer = 0;
          if (typeof undo !== 'undefined') undo = [];
          S.saved = null;
          await loadConfig();
          if (!inWidget) setPanel(r.panel);
          result = Object.assign(r, { needs: packNeeds(r.panel, r.needs) });
        }
        if (drawer) drawer();
      } }, icon('upload'), busy ? 'Importing...' : 'Import'),
      h('button', { onclick: () => { chosen = null; info = null; drawer(); } }, 'Back'))));
  });
}

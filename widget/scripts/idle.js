// The quiet screens: the idle screen that protects OLED panels from burn-in, and the pill for the top bar
// (time, date, weather and what is playing). Both show the clock and the music the same way.

/* ---------- What is playing ---------- */

// The music to show: from one player, or (from '') whatever plays in Windows, which includes YouTube Music and Spotify.
const PLAYER_SERVICE = { ytm: 'ytm', spotify: 'spotify', windows: 'media', '': 'media' };
function playingNow(d, from) {
  const m = d[PLAYER_SERVICE[from || ''] || 'media'];
  return m && !m.error && m.title ? m : null;
}

// Windows' players send a key for the cover; the picture is asked for once per key and shared by every tile and the
// idle screen that shows it.
const coverCache = {};
function coverArt(service, key) {
  if (!key) return Promise.resolve('');
  const c = coverCache[service];
  if (c && c.key === key) return c.got;
  // A cover that did not come is not kept, so the next tile or screen to show this song asks again.
  const got = act(service, 'art').then((x) => x || '', () => '').then((x) => { if (!x && coverCache[service] && coverCache[service].got === got) delete coverCache[service]; return x; });
  coverCache[service] = { key, got };
  return got;
}

// Cover art: YouTube Music sends an address; Windows' players send a key, and the picture is asked for when it changes.
function artFollower(img, service) {
  let key = '';
  return async (m) => {
    if (service === 'ytm') return setImage(img, (m && m.art) || '');
    const next = (m && m.art) || '';
    if (next === key) return;
    key = next;
    const got = await coverArt(service, next);
    if (key === next) setImage(img, got);
  };
}

const timeText = (hour12) => new Date().toLocaleTimeString([], { hour: hour12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: !!hour12 });
const dateText = () => new Date().toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });

/* ---------- The top bar pill ---------- */

TYPES.topPill = {
  fields: [
    ['city', 'Town or city for the weather (empty: no weather)', 'text'], ['fahrenheit', 'Fahrenheit', 'check', null, (t) => !!t.city],
    ['hour12', '12-hour clock', 'check'], ['noDate', 'Hide the date', 'check'],
    ['from', 'Music from', 'select', () => [['', 'Anything playing in Windows'], ['ytm', 'YouTube Music'], ['spotify', 'Spotify']]],
    ['noMusic', 'Hide what is playing', 'check']
  ],
  build(t, node) {
    const service = PLAYER_SERVICE[t.from || ''];
    const time = h('b.tpTime'), date = h('span.tpDate'), sky = h('span.tpSky'), temp = h('b.tpTemp');
    const art = h('img.tpArt', { alt: '' }), song = h('span.tpSong'), who = h('span.tpWho');
    const play = press('play', 'Play or pause', () => act(service, 'toggle'));
    const music = h('div.tpMusic', null, art, h('span.tpWords', null, song, who),
      h('span.tpControls', null, press('previous', 'Previous', () => act(service, 'previous')), play, press('next', 'Next', () => act(service, 'next'))));
    const weatherBit = h('div.tpWeather', null, sky, temp);
    node.classList.add('topPill');
    node.append(h('div.tpPill', null, h('div.tpClock', null, time, t.noDate ? null : date), t.city ? weatherBit : null, t.noMusic ? null : music));
    const showArt = artFollower(art, service);
    return (d) => {
      setText(time, timeText(t.hour12));
      if (!t.noDate) setText(date, dateText());
      if (t.city) { const w = weather(t.city, t.fahrenheit); setText(sky, w.icon || ''); setText(temp, w.now); }
      if (t.noMusic) return;
      const m = playingNow(d, t.from);
      music.hidden = !m;
      if (!m) return;
      setText(song, m.title);
      setText(who, m.artist || '');
      setIcon(play.firstChild, m.playing ? 'pause' : 'play');
      showArt(m);
    };
  }
};
// Settings a layout pack may carry (tiles.js, TILE_SHARE): not the town.
TYPES.topPill.share = ['hour12', 'noDate', 'from', 'noMusic', 'fahrenheit'];
// No longer in Add: the top bar is a panel setting with parts (bar.js). The type stays so older layouts and packs load.

/* ---------- The idle screen ---------- */

// After a while without a touch (or while the PC is locked or idle, as chosen on the Look page) the panel shows a
// screensaver (screensavers.js): by default black with a dim clock and what is playing. Every screensaver is dimmed to the
// chosen level and moves a few pixels every minute. The first touch only wakes it.
const idle = { on: false, why: '', touchedAt: Date.now(), lockedAt: 0, locked: false, node: null, scene: null, sceneAt: 0, sceneKey: '', dimmed: false };
const idleSettingsNow = () => (S.config && S.config.idle) || {};

function idleBuild() {
  const node = h('div', { id: 'idle', 'aria-label': 'Idle screen. Touch to wake.' });
  let pressed = false;
  // The touch that wakes it is swallowed: it never reaches the tile underneath, nor turns a page.
  node.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); pressed = true; }, true);
  for (const end of ['pointerup', 'pointercancel']) node.addEventListener(end, (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!pressed) return;
    pressed = false;
    quietClicks(600); // the click that follows lands on the panel once this is gone
    idleWake(false, 'touch');
  }, true);
  node.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); }, true);
  idle.node = node;
}

// Starts the screensaver that should show now (the chosen one, or the next in the rotation), replacing the one before.
// A settings change while it shows (the editor on the PC) starts it again with the new settings.
function idleScene() {
  const s = idleSettingsNow(), kind = saverPick(s, idle.scene && idle.scene.kind, idle.sceneAt), key = kind + '|' + JSON.stringify(s, (k, v) => (['ddc', 'ddcLevel', 'after', 'lock', 'pcIdle', 'popups'].includes(k) ? undefined : v));
  if (idle.scene && key === idle.sceneKey) return;
  if (idle.scene) idle.scene.stop();
  if (!idle.scene || idle.scene.kind !== kind) idle.sceneAt = Date.now();
  idle.sceneKey = key;
  idle.scene = saverScene(kind, s);
  idle.node.replaceChildren(idle.scene.node);
  idle.scene.start();
}

function idleEnter(why) {
  if (idle.on) return;
  if (!idle.node) idleBuild();
  idle.on = true;
  idle.why = why;
  idle.scene = null;
  if (why !== 'manual') idle.trying = '';
  document.body.append(idle.node);
  document.documentElement.toggleAttribute('data-idle', true);
  if (typeof applyBackdropHold === 'function') applyBackdropHold(); // nothing under the screensaver keeps moving (core.js applyQuiet)
  if (!$('sheet').hidden) closeSheet();
  idleDraw();
  const s = idleSettingsNow();
  // A panel on its own screen can turn that monitor's brightness down too (companion: foreground.dim, DDC/CI).
  // Counted as dimmed from the moment it is asked, so waking always asks for the brightness back, even if this answer
  // is lost or comes late (asking when nothing was lowered does nothing).
  if (s.ddc && standalone) {
    idle.dimmed = true;
    api('do', { service: 'foreground', action: 'dim', args: { value: true, level: Number(s.ddcLevel) || 0 } })
      .then((r) => { if (idle.on) idle.dimmed = !!(r && r.result); else if (r && r.result) { idle.dimmed = true; idleUndim(); } }).catch(() => {});
  }
  panelLog('idle screen on (' + why + ')');
}

function idleUndim() {
  if (!idle.dimmed) return;
  idle.dimmed = false;
  api('do', { service: 'foreground', action: 'dim', args: { value: false } }).catch(() => {});
}

// A pop-up wakes it without counting as a touch, so it comes back as before once the pop-ups have gone.
// why: what ended it, for the companion's log (each reason once per page load).
function idleWake(forPopup, why) {
  if (!idle.on) return;
  panelLog('idle screen off (' + (why || (forPopup ? 'pop-up' : 'other')) + ')');
  idle.on = false;
  if (!forPopup) { idle.touchedAt = Date.now(); idle.trying = ''; }
  if (idle.scene) { idle.scene.stop(); idle.scene = null; }
  if (idle.node) { idle.node.replaceChildren(); idle.node.remove(); }
  document.documentElement.toggleAttribute('data-idle', false);
  if (typeof applyBackdropHold === 'function') applyBackdropHold();
  idleUndim();
}

// For the editor's Try it now buttons: the chosen screensaver, or one to try (kind).
function idleNow(kind) {
  if (kind) { idleWake(true, 'trying another'); idle.trying = kind; }
  idleEnter('manual');
}

function idleDraw() {
  const s = idleSettingsNow();
  if (idle.trying) {
    // Trying one from the Look page shows that one until the next touch.
    if (!idle.scene || idle.scene.kind !== idle.trying) { if (idle.scene) idle.scene.stop(); idle.sceneKey = ''; idle.sceneAt = Date.now(); idle.scene = saverScene(idle.trying, s); idle.node.replaceChildren(idle.scene.node); idle.scene.start(); }
  } else idleScene();
  // Reading the music while drawing tells the companion this screen still wants it.
  const m = s.noMusic && idle.scene.kind !== 'nowPlaying' ? null : watch(() => playingNow(S.data, ''));
  idle.scene.tick(m);
  // Once per screensaver shown, after it has run a while: the frame rate it actually drew at, against its cap.
  const st = idle.scene.stats();
  if (st && !idle.scene.logged && Date.now() - idle.sceneAt >= 20000 && st.fps) { idle.scene.logged = true; panelLog('screensaver ' + idle.scene.kind + ': ' + st.fps + ' fps (cap ' + st.cap + ')'); }
}

function idleTick() {
  if (!S.config) return;
  // A page loaded fresh (the kiosk restarted or reloaded while dimmed) is awake: the screen gets its brightness back.
  if (standalone && S.online && !idle.undimAsked) { idle.undimAsked = true; if (!idle.on) api('do', { service: 'foreground', action: 'dim', args: { value: false } }).catch(() => {}); }
  const s = idleSettingsNow(), fg = (S.data && S.data.foreground) || {};
  if (fg.locked && !idle.locked) idle.lockedAt = Date.now();
  idle.locked = !!fg.locked;
  const pc = Number(s.pcIdle) || 0, after = Number(s.after) || 0, now = Date.now();
  if (idle.on) {
    // What brought it on has ended, or something needs to be seen (the doorbell, a reminder).
    if ((idle.why === 'lock' && !fg.locked) || (idle.why === 'pc' && !(fg.idleMin >= pc)) || !$('door').hidden || !$('note').hidden) return idleWake(false, !$('door').hidden ? 'doorbell' : !$('note').hidden ? 'reminder' : idle.why + ' ended');
    return idleDraw();
  }
  if (!inWidget || S.editing || !S.online || !slotIsReal() || !$('door').hidden || !$('note').hidden) return;
  // Pop-ups that woke it get seen first: it waits until they have gone, and ten seconds more.
  if (popupsWake(s) && (popupShowing() || now - idle.popupAt < 10000)) return;
  if (after && now - idle.touchedAt >= after * 60000) idleEnter('touch');
  else if (s.lock && fg.locked && idle.lockedAt > idle.touchedAt) idleEnter('lock');
  else if (pc && fg.idleMin >= pc && now - idle.touchedAt >= pc * 60000) idleEnter('pc');
}

// Pop-ups (sports, IT monitors, devices, food and parcels all show as .spAlert on the stage) wake it, unless turned off
// on the Look page.
const popupsWake = (s) => s.popups !== false;
const popupShowing = () => !!document.querySelector('#stage > .spAlert');
idle.popupAt = 0;
new MutationObserver((changes) => {
  if (!changes.some((c) => [...c.addedNodes].some((n) => n.classList && n.classList.contains('spAlert')))) return;
  idle.popupAt = Date.now();
  const shown = changes.flatMap((c) => [...c.addedNodes]).find((n) => n.classList && n.classList.contains('spAlert'));
  if (idle.on && popupsWake(idleSettingsNow())) idleWake(true, 'pop-up ' + String(shown.className).replace('spAlert', '').trim().slice(0, 40));
}).observe($('stage'), { childList: true });

// Any touch on the panel counts as use.
document.addEventListener('pointerdown', () => { if (!idle.on) idle.touchedAt = Date.now(); }, true);
setInterval(idleTick, 1000);

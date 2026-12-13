// ---------- Screensavers: what the idle screen (idle.js) shows ----------
// Each screensaver draws into a layer of a scene; the scene adds the clock and what is playing, the dim level and the
// pixel shift, so every screensaver gets them the same way. The idle screen runs one scene full screen; the Look page runs
// small ones as previews.
//
// Light on the GPU: nothing animates with CSS. A screensaver that moves draws from one timer at a capped frame rate
// (the "Smoothness" setting, measured in saverStats), never at the screen's refresh rate, and stops drawing while the
// page is hidden. The aurora and the blurred backgrounds are drawn tiny and stretched, so no blur filter runs per frame.
// Nothing here plays a sound.

const SAVER_KINDS = [['clock', 'Clock'], ['nowPlaying', 'Now playing'], ['photos', 'Photo slideshow'], ['aurora', 'Aurora'], ['stars', 'Starfield'], ['world', 'World clocks']];
const SAVER_DEFAULT_CITIES = ['America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo'];
const SAVER_CITIES = [
  ['Pacific/Honolulu', 'Honolulu'], ['America/Anchorage', 'Anchorage'], ['America/Los_Angeles', 'Los Angeles'], ['America/Denver', 'Denver'],
  ['America/Chicago', 'Chicago'], ['America/Mexico_City', 'Mexico City'], ['America/New_York', 'New York'], ['America/Toronto', 'Toronto'],
  ['America/Sao_Paulo', 'São Paulo'], ['America/Argentina/Buenos_Aires', 'Buenos Aires'], ['Atlantic/Reykjavik', 'Reykjavík'], ['Europe/London', 'London'],
  ['Europe/Dublin', 'Dublin'], ['Europe/Lisbon', 'Lisbon'], ['Europe/Paris', 'Paris'], ['Europe/Madrid', 'Madrid'], ['Europe/Berlin', 'Berlin'],
  ['Europe/Amsterdam', 'Amsterdam'], ['Europe/Rome', 'Rome'], ['Europe/Stockholm', 'Stockholm'], ['Europe/Athens', 'Athens'], ['Europe/Istanbul', 'Istanbul'],
  ['Africa/Cairo', 'Cairo'], ['Africa/Johannesburg', 'Johannesburg'], ['Africa/Lagos', 'Lagos'], ['Europe/Moscow', 'Moscow'], ['Asia/Dubai', 'Dubai'],
  ['Asia/Karachi', 'Karachi'], ['Asia/Kolkata', 'Mumbai'], ['Asia/Bangkok', 'Bangkok'], ['Asia/Singapore', 'Singapore'], ['Asia/Hong_Kong', 'Hong Kong'],
  ['Asia/Shanghai', 'Shanghai'], ['Asia/Seoul', 'Seoul'], ['Asia/Tokyo', 'Tokyo'], ['Australia/Perth', 'Perth'], ['Australia/Sydney', 'Sydney'], ['Pacific/Auckland', 'Auckland']
];
const SAVER_MAX_CITIES = 8;
const saverFps = (s) => clamp(Number(s.fps) || 24, 6, 30);
// What each running scene's loop measured: frames actually drawn per second over the last few seconds, against its cap.
const saverStats = {};

// Draws at most fps times a second, from a timer rather than every screen refresh, and nothing while the page is hidden
// or the node has left the page. draw returns true to keep going; wake() starts it again after it rested.
function saverLoop(node, fps, draw, name) {
  let timer = 0, raf = 0, stopped = false, frames = 0, since = performance.now(), last = 0;
  const stats = saverStats[name] = { cap: fps, fps: 0, drawing: false };
  const stop = () => { stopped = true; clearTimeout(timer); cancelAnimationFrame(raf); timer = raf = 0; stats.drawing = false; document.removeEventListener('visibilitychange', wake); };
  const frame = (t) => {
    raf = 0;
    if (stopped) return;
    if (!node.isConnected) return stop();
    if (document.hidden) { stats.drawing = false; return; }
    last = performance.now();
    const more = draw(t);
    frames++;
    if (last - since >= 4000) { stats.fps = Math.round((frames * 10000) / (last - since)) / 10; frames = 0; since = last; }
    stats.drawing = !!more;
    if (more) next(); else { stats.fps = 0; frames = 0; }
  };
  function next() {
    if (stopped || timer || raf || document.hidden) return;
    timer = setTimeout(() => { timer = 0; raf = requestAnimationFrame(frame); }, Math.max(0, 1000 / fps - (performance.now() - last)));
  }
  function wake() { if (!document.hidden && !stats.drawing) { frames = 0; since = performance.now(); } stats.drawing = true; next(); }
  document.addEventListener('visibilitychange', wake);
  return { wake, stop, stats };
}

// A picture drawn into a tiny canvas with a blur, which the page stretches over the whole layer: a soft background
// that costs one small drawing per picture instead of a blur filter on every frame.
function saverBlurInto(canvas, img) {
  try {
    const c = canvas.getContext('2d'), w = canvas.width, ht = canvas.height, iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) return;
    const s = Math.max(w / iw, ht / ih);
    c.filter = 'blur(' + Math.max(2, Math.round(w / 24)) + 'px)';
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, ht);
    c.drawImage(img, (w - iw * s) / 2 - 4, (ht - ih * s) / 2 - 4, iw * s + 8, ih * s + 8);
  } catch (e) { /* a picture that cannot be drawn leaves the background black */ }
}

const SAVERS = {};

// The plain clock: the scene's own clock and music in the middle, on black.
SAVERS.clock = () => ({ clock: 'center' });

// Now playing: the cover large, the song and a progress line, over a blurred copy of the cover. While nothing plays it
// is the plain clock.
SAVERS.nowPlaying = (layer) => {
  const back = h('canvas.npBack', { width: 48, height: 14 }), cover = h('img.npArt', { alt: '' });
  const title = h('b.npTitle'), artist = h('span.npArtist'), fill = h('i'), times = h('span.npTimes');
  const card = h('div.npCard', { hidden: true }, cover, h('div.npWords', null, title, artist, h('div.npTrack', null, fill), times));
  layer.append(back, h('div.npShade'), card);
  cover.addEventListener('load', () => saverBlurInto(back, cover));
  const follow = artFollower(cover, 'media');
  let playing = false;
  return {
    get clock() { return playing ? 'none' : 'center'; },
    tick(m) {
      playing = !!(m && m.playing);
      card.hidden = !playing;
      layer.classList.toggle('npOn', playing);
      if (!playing) return;
      setText(title, m.title);
      setText(artist, m.artist || '');
      card.classList.toggle('noArt', !m.art);
      follow(m);
      const len = Number(m.length) || 0, pos = clamp(Number(m.position) || 0, 0, len || 0);
      fill.style.width = len ? ((pos / len) * 100).toFixed(2) + '%' : '0';
      setText(times, len ? clock(pos) + ' / ' + clock(len) : '');
    }
  };
};

// Aurora: soft curtains of light (or a slow gradient) drawn into a canvas a few dozen pixels high and stretched.
const AURORA_STYLES = {
  aurora: [[150, 90, 55], [175, 85, 50], [275, 70, 60]],
  ocean: [[195, 90, 50], [215, 80, 55], [170, 70, 45]],
  sunset: [[20, 95, 55], [335, 80, 55], [270, 60, 50]],
  ember: [[10, 90, 45], [30, 95, 50], [355, 70, 40]]
};
SAVERS.aurora = (layer, s, o) => {
  const W = o.preview ? 64 : 160, canvas = h('canvas.auroraCanvas');
  layer.append(canvas);
  const c = canvas.getContext('2d');
  const size = () => { const r = layer.getBoundingClientRect(); canvas.width = W; canvas.height = Math.max(10, Math.round((W * (r.height || 720)) / (r.width || 2560))); };
  const style = s.auroraStyle || 'aurora', gradient = style === 'gradient';
  const accentHue = () => { const n = parseInt(((S.config && S.config.theme && S.config.theme.accent) || '#3b82f6').slice(1), 16); const r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return 210; const hu = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (hu * 60 + 360) % 360; };
  const bands = style === 'accent' ? (() => { const a = accentHue(); return [[a, 80, 55], [(a + 25) % 360, 70, 50], [(a + 340) % 360, 70, 45]]; })() : AURORA_STYLES[style] || AURORA_STYLES.aurora;
  // One soft column per band, drawn once and stretched into each curtain.
  const strips = bands.map(([hu, sa, li]) => {
    const st = document.createElement('canvas'); st.width = 1; st.height = 32;
    const g = st.getContext('2d'), grad = g.createLinearGradient(0, 0, 0, 32);
    grad.addColorStop(0, 'hsla(' + hu + ',' + sa + '%,' + li + '%,0)'); grad.addColorStop(0.3, 'hsla(' + hu + ',' + sa + '%,' + li + '%,0.9)');
    grad.addColorStop(0.55, 'hsla(' + hu + ',' + sa + '%,' + (li - 10) + '%,0.5)'); grad.addColorStop(1, 'hsla(' + hu + ',' + sa + '%,' + li + '%,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 1, 32);
    return st;
  });
  const seed = Math.random() * 1000, start = performance.now();
  const draw = (t) => {
    const w = canvas.width, ht = canvas.height, k = (t - start) / 1000 + seed;
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    if (gradient) {
      // The slow gradient: three colours drifting round the colour wheel, about a turn every ten minutes.
      const base = (k * 0.6) % 360, g = c.createLinearGradient(0, 0, w, ht * 0.6);
      g.addColorStop(0, 'hsl(' + base + ',70%,32%)'); g.addColorStop(0.5, 'hsl(' + ((base + 60) % 360) + ',65%,26%)'); g.addColorStop(1, 'hsl(' + ((base + 140) % 360) + ',70%,30%)');
      c.fillStyle = g; c.fillRect(0, 0, w, ht);
      return true;
    }
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, ht);
    c.globalCompositeOperation = 'lighter';
    strips.forEach((strip, i) => {
      const p = i * 2.1;
      for (let x = 0; x < w; x++) {
        const u = x / w;
        const top = ht * (0.12 + 0.18 * Math.sin(u * 5.3 + k * 0.05 + p) + 0.06 * Math.sin(u * 13 - k * 0.09 + p));
        const tall = ht * (0.45 + 0.18 * Math.sin(u * 3.1 - k * 0.04 + p * 1.7));
        c.globalAlpha = clamp(0.25 + 0.45 * Math.sin(u * 7.7 + k * 0.07 + p * 2.3) + 0.25 * Math.sin(u * 2.3 - k * 0.03 + p), 0, 0.85);
        c.drawImage(strip, x, top, 1.2, tall);
      }
    });
    return true;
  };
  const loop = saverLoop(layer, o.preview ? Math.min(10, saverFps(s)) : Math.min(15, saverFps(s)), draw, o.name);
  return { clock: 'corner', start() { size(); loop.wake(); }, stop: loop.stop };
};

// Starfield: stars drifting slowly towards you from the middle of the screen.
SAVERS.stars = (layer, s, o) => {
  const canvas = h('canvas.starCanvas');
  layer.append(canvas);
  const c = canvas.getContext('2d', { alpha: false });
  const speed = { slow: 0.06, medium: 0.12, fast: 0.22 }[s.starSpeed || 'slow'] || 0.06;
  let w = 0, ht = 0, stars = [];
  const size = () => {
    const r = layer.getBoundingClientRect();
    w = canvas.width = Math.max(64, Math.round(r.width || 2560));
    ht = canvas.height = Math.max(32, Math.round(r.height || 720));
    const count = Math.round(clamp((w * ht) / 6000, 40, 320));
    stars = Array.from({ length: count }, () => ({ x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: Math.random() }));
  };
  let last = performance.now();
  const draw = (t) => {
    const r = layer.getBoundingClientRect();
    if (Math.abs(r.width - w) > 2 || Math.abs(r.height - ht) > 2) size();
    const dt = Math.min(0.2, (t - last) / 1000);
    last = t;
    c.fillStyle = '#000';
    c.fillRect(0, 0, w, ht);
    const cx = w / 2, cy = ht / 2, f = Math.max(w, ht) * 0.5;
    for (const st of stars) {
      st.z -= speed * dt;
      if (st.z <= 0.02) { st.x = Math.random() * 2 - 1; st.y = Math.random() * 2 - 1; st.z = 1; }
      const px = cx + (st.x * f) / (st.z * 4), py = cy + (st.y * f) / (st.z * 4);
      if (px < 0 || px >= w || py < 0 || py >= ht) { st.z = 1; st.x = Math.random() * 2 - 1; st.y = Math.random() * 2 - 1; continue; }
      const near = 1 - st.z, sz = 0.6 + near * 2.2;
      c.fillStyle = 'rgba(235,240,255,' + (0.15 + near * 0.85).toFixed(2) + ')';
      c.fillRect(px, py, sz, sz);
    }
    return true;
  };
  const loop = saverLoop(layer, o.preview ? Math.min(12, saverFps(s)) : saverFps(s), draw, o.name);
  return { clock: 'corner', start() { size(); last = performance.now(); loop.wake(); }, stop: loop.stop };
};

// World clocks: a board of the chosen cities, redrawn once a second (it never animates).
SAVERS.world = (layer, s) => {
  const zones = (Array.isArray(s.cities) && s.cities.length ? s.cities : SAVER_DEFAULT_CITIES).slice(0, SAVER_MAX_CITIES);
  const named = Object.fromEntries(SAVER_CITIES);
  const board = h('div.worldBoard');
  layer.append(board);
  const cells = zones.map((zone) => {
    const time = h('b.wcTime'), day = h('span.wcDay'), dot = h('i.wcDot');
    let fmt, dayFmt, hourFmt;
    try {
      fmt = new Intl.DateTimeFormat([], { timeZone: zone, hour: s.hour12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: !!s.hour12 });
      dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
      hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hour12: false });
    } catch (e) { return null; } // a zone this screen does not know
    board.append(h('div.wcCity', null, h('span.wcName', null, dot, named[zone] || zone.split('/').pop().replace(/_/g, ' ')), time, day));
    return { time, day, dot, fmt, dayFmt, hourFmt };
  }).filter(Boolean);
  const localDay = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
  return {
    clock: 'none',
    tick() {
      const now = new Date(), here = localDay.format(now);
      for (const x of cells) {
        setText(x.time, x.fmt.format(now));
        const there = x.dayFmt.format(now);
        setText(x.day, there === here ? 'Today' : there > here ? 'Tomorrow' : 'Yesterday');
        const hour = Number(x.hourFmt.format(now)) % 24;
        x.dot.classList.toggle('night', hour < 6 || hour >= 20);
      }
    }
  };
};

// Photo slideshow: pictures from the folder chosen on the Look page (companion\Photos.cs), shuffled, crossfading, with an
// optional slow zoom and pan (Ken Burns). The folder's path never reaches the screen: pictures come by id.
SAVERS.photos = (layer, s, o) => {
  const secs = clamp(Number(s.photoSecs) || 20, 5, 600), fadeMs = 1800, kenBurns = !s.noKenBurns;
  const note = h('div.ssNote', { hidden: true });
  const slides = [0, 1].map(() => { const back = h('canvas.ssBack', { width: 48, height: 14 }), img = h('img.ssPhoto', { alt: '' }); const node = h('div.ssSlide', null, back, img); layer.append(node); return { node, back, img, url: '', kb: null, at: 0 }; });
  layer.append(note);
  let ids = [], order = [], at = 0, front = -1, fadeAt = 0, timer = 0, stopped = false, empty = false, fails = 0, listedAt = 0;
  const base = API.replace(/\/api$/, '') + '/media/photo';
  const shuffle = () => { order = ids.slice(); for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } at = 0; };
  const list = async () => {
    listedAt = Date.now();
    try {
      const r = await api('do', { service: 'photos', action: 'list', args: {} });
      ids = (r && r.result && r.result.ids) || [];
    } catch (e) { ids = []; }
    empty = !ids.length;
    note.hidden = !empty || !o.preview;
    setText(note, 'Choose a photo folder below');
    if (!empty) shuffle();
  };
  const place = (slide) => {
    const img = slide.img, iw = img.naturalWidth || 1, ih = img.naturalHeight || 1, r = layer.getBoundingClientRect(), shape = (r.width || 2560) / (r.height || 720);
    const fit = s.photoFit || 'auto', whole = fit === 'whole' || (fit === 'auto' && iw / ih < shape * 0.55);
    slide.node.classList.toggle('whole', whole);
    if (whole) saverBlurInto(slide.back, img);
    const z0 = 1 + Math.random() * 0.04, z1 = 1.08 + Math.random() * 0.06, a = Math.random() * Math.PI * 2, d = 2 + Math.random() * 2;
    slide.kb = kenBurns ? { z0, z1, x0: Math.cos(a) * d, y0: Math.sin(a) * d, x1: -Math.cos(a) * d, y1: -Math.sin(a) * d } : null;
    img.style.transform = '';
  };
  const show = async () => {
    timer = 0;
    if (stopped || !layer.isConnected) return;
    // Nothing is fetched while the panel is hidden; the next picture waits until it shows again.
    if (document.hidden) { timer = setTimeout(show, 3000); return; }
    if (!ids.length || Date.now() - listedAt > 30 * 60000) await list();
    if (stopped) return;
    if (!ids.length) { timer = setTimeout(show, 60000); return; }
    if (at >= order.length) shuffle();
    const id = order[at++], slide = slides[front === 0 ? 1 : 0];
    let url = '';
    // A request that never answers (the companion restarting) is given up on, so the slideshow keeps going.
    const abort = new AbortController(), giveUp = setTimeout(() => abort.abort(), 20000);
    try {
      const r = layer.getBoundingClientRect(), want = Math.round(Math.max(r.width || 2560, r.height || 720) * Math.min(2, devicePixelRatio || 1) * (kenBurns ? 1.15 : 1));
      const got = await fetch(base + '?id=' + encodeURIComponent(id) + '&w=' + want, { headers: { 'X-Key': window.CC_KEY || '' }, signal: abort.signal });
      if (!got.ok) throw new Error(String(got.status));
      url = URL.createObjectURL(await got.blob());
      // Decoded apart first, so a picture that fails never replaces the one on the slide.
      const probe = new Image();
      probe.src = url;
      await probe.decode();
      if (stopped) { URL.revokeObjectURL(url); return; }
      slide.img.src = url;
      await slide.img.decode().catch(() => {});
      if (slide.url) URL.revokeObjectURL(slide.url);
      slide.url = url;
      fails = 0;
    } catch (e) {
      if (url) URL.revokeObjectURL(url);
      clearTimeout(giveUp);
      if (stopped) return;
      // A file that went or that is not a picture is skipped; after many in a row the list is read again.
      if (++fails >= 5) { fails = 0; ids = []; }
      timer = setTimeout(show, fails ? 400 : 5000);
      return;
    }
    clearTimeout(giveUp);
    place(slide);
    front = slides.indexOf(slide);
    slide.node.style.zIndex = 2;
    slides[1 - front].node.style.zIndex = 1;
    slide.node.style.opacity = front >= 0 && slides[1 - front].url ? 0 : 1;
    fadeAt = slide.at = performance.now();
    loop.wake();
    timer = setTimeout(show, secs * 1000);
  };
  const draw = (t) => {
    if (front < 0) return false;
    const now = slides[front], fade = clamp((t - fadeAt) / fadeMs, 0, 1);
    now.node.style.opacity = fade < 1 ? (fade * fade * (3 - 2 * fade)).toFixed(3) : '1';
    for (const sl of slides) {
      if (!sl.kb) continue;
      const p = clamp((t - sl.at) / (secs * 1000 + fadeMs), 0, 1), k = sl.kb;
      sl.img.style.transform = 'scale(' + (k.z0 + (k.z1 - k.z0) * p).toFixed(4) + ') translate(' + (k.x0 + (k.x1 - k.x0) * p).toFixed(3) + '%,' + (k.y0 + (k.y1 - k.y0) * p).toFixed(3) + '%)';
    }
    // Without the slow zoom only the crossfade moves; the loop rests between pictures.
    return kenBurns || fade < 1;
  };
  const loop = saverLoop(layer, o.preview ? Math.min(12, saverFps(s)) : saverFps(s), draw, o.name);
  return {
    start: show,
    get clock() { return empty && !o.preview ? 'center' : 'corner'; },
    stop() {
      stopped = true;
      clearTimeout(timer);
      loop.stop();
      for (const sl of slides) if (sl.url) URL.revokeObjectURL(sl.url);
    }
  };
};

// A scene: one screensaver's layer plus the clock and what is playing, dimmed and moved a few pixels every minute.
// opts.preview makes a small one for the Look page (lower frame rates, smaller pictures, its own one-second timer).
function saverScene(kind, s, opts) {
  opts = opts || {};
  if (!SAVERS[kind]) kind = 'clock';
  const layer = h('div.saverLayer'), time = h('b.idleTime'), date = h('span.idleDate'), song = h('span.idleSong'), art = h('img.idleArt', { alt: '' });
  const box = h('div.idleBox', null, art, h('div.idleWords', null, time, date, song));
  const stage = h('div.idleStage', null, layer, box);
  const node = h('div.saverScene.saver-' + kind + (opts.preview ? '.saverPreview' : ''), null, stage);
  const name = (opts.preview ? 'preview:' : '') + kind;
  const saver = SAVERS[kind](layer, s, { preview: !!opts.preview, name }) || {};
  const showArt = artFollower(art, 'media');
  let shiftAt = 0, stopped = false, timer = 0;
  const scene = {
    kind, node,
    tick(m) {
      if (stopped) return;
      const now = new Date();
      node.style.setProperty('--idle-level', clamp(Number(s.level) || 60, 10, 100) / 100);
      if (saver.tick) saver.tick(m, now);
      const where = saver.clock || 'center', corner = where === 'corner' && !s.noSaverClock;
      box.hidden = where === 'none' || (where === 'corner' && !!s.noSaverClock);
      box.classList.toggle('corner', corner);
      // The corner clock moves to the next corner every hour, so it never sits on one spot for long.
      box.dataset.corner = corner ? String(now.getHours() % 4) : '';
      if (!box.hidden) {
        setText(time, timeText(s.hour12));
        setText(date, corner ? dateText() : now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }));
        const playing = !s.noMusic && m && m.playing ? m : null;
        setText(song, playing ? playing.title + (playing.artist ? ' · ' + playing.artist : '') : '');
        const cover = !corner && !s.noArt && playing && playing.art ? playing : null;
        box.classList.toggle('withArt', !!cover && art.style.visibility !== 'hidden');
        showArt(cover);
      }
      // Every minute everything moves a few pixels inside a margin (the layer is larger than the screen by that margin,
      // so its edges never show), so no pixel stays lit in one place.
      if (!opts.preview && Date.now() - shiftAt >= 60000) {
        shiftAt = Date.now();
        const r = node.getBoundingClientRect(), mx = Math.max(3, Math.min(40, (r.width || 2560) * 0.03)), my = Math.max(2, Math.min(24, (r.height || 720) * 0.05));
        stage.style.transform = 'translate(' + Math.round((Math.random() * 2 - 1) * mx) + 'px,' + Math.round((Math.random() * 2 - 1) * my) + 'px)';
      }
    },
    // Called once the scene is on the page, so the screensaver can measure itself.
    start() { if (saver.start) saver.start(); },
    stop() { const mine = saverStats[name]; stopped = true; clearInterval(timer); if (saver.stop) saver.stop(); if (saverStats[name] === mine && mine && !mine.drawing) delete saverStats[name]; },
    stats: () => saverStats[name] || null
  };
  // A preview ticks itself, and stops when the Look page redraws or closes.
  if (opts.preview) timer = setInterval(() => { if (!node.isConnected) return scene.stop(); scene.tick(watch(() => playingNow(S.data || {}, ''))); }, 1000);
  return scene;
}

// Which screensaver shows now: the chosen one, or with rotation on, the next of those picked, every N minutes.
function saverPick(s, prev, startedAt) {
  const every = Number(s.rotate) || 0;
  const pool = (Array.isArray(s.rotateWith) && s.rotateWith.length ? s.rotateWith : SAVER_KINDS.map((k) => k[0])).filter((k) => SAVERS[k]);
  if (!every || pool.length < 2) return SAVERS[s.saver] ? s.saver : 'clock';
  if (!prev) return pool.includes(s.saver) ? s.saver : pool[0];
  if (Date.now() - startedAt < every * 60000) return prev;
  return pool[(pool.indexOf(prev) + 1) % pool.length];
}

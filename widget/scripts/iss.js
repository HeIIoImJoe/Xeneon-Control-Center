// ISS Tracker (section "Space and Earth"): the space station live on a world map, its orbit behind and ahead, the night
// side of Earth and the ground that can see it; the place it is over, speed and height, who is on board, and a
// countdown to the next pass you can see from home. The companion reads the sources (service "iss": companion\Iss.cs)
// and works out the passes; this file moves the station smoothly between readings with the same orbit maths.
// Home is the panel's own setting (S.config.home: { name, lat, lon }), shared with Live Earthquakes and World Watch.

/* ---------- Orbit maths (the same as companion\Iss.cs IssMath) ---------- */

const ISS_RE = 6378.137, ISS_DEG = Math.PI / 180, ISS_TAU = 2 * Math.PI;

function issParseTle(l1, l2) {
  const yy = parseInt(l1.slice(18, 20), 10), day = parseFloat(l1.slice(20, 32));
  const el = {
    epoch: Date.UTC(yy < 57 ? 2000 + yy : 1900 + yy, 0, 1) + (day - 1) * 86400000,
    i: parseFloat(l2.slice(8, 16)) * ISS_DEG, raan: parseFloat(l2.slice(17, 25)) * ISS_DEG, e: parseFloat('0.' + l2.slice(26, 33).trim()),
    argp: parseFloat(l2.slice(34, 42)) * ISS_DEG, m: parseFloat(l2.slice(43, 51)) * ISS_DEG,
    n: parseFloat(l2.slice(52, 63)) * ISS_TAU / 1440, ndot: parseFloat(l1.slice(33, 43)) * 2 * ISS_TAU / (1440 * 1440)
  };
  if (!(el.n > 0)) return null;
  const nSec = el.n / 60;
  el.a = Math.cbrt(398600.4418 / (nSec * nSec));
  const p = el.a * (1 - el.e * el.e), k = 1.5 * 0.00108262998905 * (ISS_RE / p) ** 2, c = Math.cos(el.i);
  el.raanDot = -k * el.n * c;
  el.argpDot = 0.5 * k * el.n * (5 * c * c - 1);
  el.mDot = el.n * (1 + 0.5 * k * Math.sqrt(1 - el.e * el.e) * (3 * c * c - 1));
  return el;
}
function issGmst(ms) {
  const g = 280.46061837 + 360.98564736629 * (ms / 86400000 + 2440587.5 - 2451545.0);
  return (((g % 360) + 360) % 360) * ISS_DEG;
}
// Latitude, longitude (degrees) and the inertial position (km) at a time in ms.
function issPosition(el, ms) {
  const t = (ms - el.epoch) / 60000, n = el.n + el.ndot * t, a = el.a * Math.pow(el.n / n, 2 / 3);
  let m = el.m + el.mDot * t + 0.5 * el.ndot * t * t;
  m = ((m % ISS_TAU) + ISS_TAU) % ISS_TAU;
  let E = m;
  for (let k = 0; k < 8; k++) E -= (E - el.e * Math.sin(E) - m) / (1 - el.e * Math.cos(E));
  const nu = 2 * Math.atan2(Math.sqrt(1 + el.e) * Math.sin(E / 2), Math.sqrt(1 - el.e) * Math.cos(E / 2)), r = a * (1 - el.e * Math.cos(E));
  const raan = el.raan + el.raanDot * t, u = el.argp + el.argpDot * t + nu;
  const cO = Math.cos(raan), sO = Math.sin(raan), ci = Math.cos(el.i), si = Math.sin(el.i), cu = Math.cos(u), su = Math.sin(u);
  const eci = [r * (cO * cu - sO * su * ci), r * (sO * cu + cO * su * ci), r * su * si];
  const g = issGmst(ms), x = Math.cos(g) * eci[0] + Math.sin(g) * eci[1], y = -Math.sin(g) * eci[0] + Math.cos(g) * eci[1];
  // Geodetic latitude (WGS84), close enough with two steps at this height.
  const e2 = 0.00669437999014, rxy = Math.hypot(x, y);
  let lat = Math.atan2(eci[2], rxy);
  for (let k = 0; k < 3; k++) { const s = Math.sin(lat), N = ISS_RE / Math.sqrt(1 - e2 * s * s); lat = Math.atan2(eci[2] + e2 * N * s, rxy); }
  return { eci, lat: lat / ISS_DEG, lon: Math.atan2(y, x) / ISS_DEG };
}
// The point under the Sun (Astronomical Almanac low-precision formula).
function issSun(ms) {
  const d = ms / 86400000 + 2440587.5 - 2451545.0, L = (280.460 + 0.9856474 * d) * ISS_DEG, g = (357.528 + 0.9856003 * d) * ISS_DEG;
  const lam = L + (1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * ISS_DEG, eps = (23.439 - 0.0000004 * d) * ISS_DEG;
  const v = [Math.cos(lam), Math.cos(eps) * Math.sin(lam), Math.sin(eps) * Math.sin(lam)];
  const lon = (Math.atan2(v[1], v[0]) - issGmst(ms)) / ISS_DEG;
  return { lat: Math.asin(v[2]) / ISS_DEG, lon: ((lon + 540) % 360) - 180 };
}
function issSunElevation(sun, lat, lon) {
  const la = lat * ISS_DEG, dec = sun.lat * ISS_DEG, h = (lon - sun.lon) * ISS_DEG;
  return Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(h)) / ISS_DEG;
}
const issCompass = (az) => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(az / 22.5) % 16];

/* ---------- Shared with Live Earthquakes and World Watch: the map, home, tile lookups ---------- */

const WORLD_SVG = 'http://www.w3.org/2000/svg';
function worldEl(name, attrs, parent) {
  const node = document.createElementNS(WORLD_SVG, name);
  for (const k in attrs) node.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(node);
  return node;
}
// A world map in an SVG: faint grid and every country (worldmap.js), in a 360 x 180 box (x = lon + 180, y = 90 - lat).
function worldDraw(svg, cls) {
  let grid = '';
  for (let lon = 30; lon < 360; lon += 30) grid += 'M' + lon + ' 0V180';
  for (let lat = 30; lat < 180; lat += 30) grid += 'M0 ' + lat + 'H360';
  worldEl('path', { d: grid, class: 'wmGrid' }, svg);
  worldEl('path', { d: WORLD_MAP.map((c) => c.slice(1).join('')).join(''), class: 'wmLand' + (cls ? ' ' + cls : '') }, svg);
}
// A line through [lon, lat] points, broken where it crosses the map's edge.
function worldLine(points) {
  let d = '', prev = null;
  for (const [lon, lat] of points) {
    const x = lon + 180;
    d += (prev === null || Math.abs(x - prev) > 180 ? 'M' : 'L') + x.toFixed(2) + ' ' + (90 - lat).toFixed(2);
    prev = x;
  }
  return d;
}
const worldHome = () => { const x = S.config && S.config.home; return x && typeof x.lat === 'number' && typeof x.lon === 'number' ? x : null; };
// Every tile of these types on this screen's panel (folders too).
function worldHolders(types) {
  const found = [];
  const walk = (t) => { if (types.includes(t.type)) found.push(t); (t.tiles || []).forEach(walk); };
  ((panel() && panel().tiles) || []).forEach(walk);
  return found;
}
// Pop-ups seen on this screen (kept two days), so a reload does not show one again.
function worldSeen(key) {
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(key) || '{}'); } catch (e) { seen = {}; }
  return {
    has: (k) => !!seen[k],
    add(k) {
      const now = Date.now();
      seen[k] = now;
      for (const [x, at] of Object.entries(seen)) if (now - at > 2 * 86400000) delete seen[x];
      try { localStorage.setItem(key, JSON.stringify(seen)); } catch (e) { /* storage off: a pop-up may repeat after a reload */ }
    }
  };
}
// One pop-up card at a time, queued (the same card as the other apps' pop-ups: core.js alertControls).
function worldAlert(kind, a) {
  if (alertMuted(kind)) return;
  const box = h('div.spAlert.small.noSwipe.wmAlert', { style: { '--team': a.colour } });
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => box.remove(), 350); };
  box.append(h('div.trAlertRow', null, h('button.saCard', { onclick: () => { close(); if (a.tap) a.tap(); } }, h('span.saFx', null, a.mark),
    h('div.saText', null, h('b.saWord', null, a.word), h('span.saLine', null, a.line), a.sub ? h('span.sub', null, a.sub) : null))));
  alertControls(box, close, kind);
  document.querySelectorAll('.wmAlert').forEach((x) => x.remove()); // the newest replaces an older one still showing
  $('stage').append(box);
  alertSound(kind, a.sound, null, a.line);
  alertLater(box, close, a.ms || 30000);
}

// Settings, Your location: a town looked up by the companion (Open-Meteo's place search), kept as S.config.home.
// Used by ISS passes, earthquake alerts and World Watch. Only the place's name and position are kept.
function worldHomeField() {
  const now = h('span.sub'), input = h('input', { type: 'text', placeholder: 'Town or city' }), list = h('div.wmPlaces');
  const show = () => { const x = worldHome(); setText(now, x ? 'Now: ' + x.name : 'Not set yet'); };
  const search = async () => {
    const q = input.value.trim();
    if (q.length < 2) return;
    list.replaceChildren(h('span.sub', null, 'Looking...'));
    const found = await act('iss', 'findPlace', { q });
    list.replaceChildren();
    if (!found || !found.length) { list.append(h('span.sub', null, found ? 'No place by that name.' : 'The place search is unavailable.')); return; }
    list.append(...found.map((p) => h('button.pill', { onclick: () => {
      S.config.home = { name: p.name, lat: p.lat, lon: p.lon };
      save(); show(); list.replaceChildren(); input.value = '';
    } }, h('span', null, p.name + (p.where ? ', ' + p.where : '')))));
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
  show();
  return h('div.field.wide.wmHome', null, h('span', null, 'Your location (for ISS passes and earthquake alerts, shared by these tiles)'), now,
    h('div.wmHomeRow', null, input, h('button.pill', { onclick: search }, h('span', null, 'Find')),
      h('button.pill.quiet', { onclick: () => { delete S.config.home; save(); show(); } }, h('span', null, 'Clear'))), list);
}

// Tiles that move every second (the station, the quake rings' ages): one timer for all, paused while the screen is hidden.
const WORLD_TICKS = new Set();
setInterval(() => {
  if (document.hidden) return;
  for (const f of WORLD_TICKS) { try { if (f() === false) WORLD_TICKS.delete(f); } catch (e) { WORLD_TICKS.delete(f); console.error(e); } }
}, 1000);

/* ---------- The ISS tile ---------- */

const issData = (d) => (d || S.data || {}).iss || null;
const issKm = (t, km) => t.units === 'mi' ? Math.round(km * 0.621371).toLocaleString() + ' mi' : Math.round(km).toLocaleString() + ' km';
const issSpeed = (t, kmh) => t.units === 'mi' ? Math.round(kmh * 0.621371).toLocaleString() + ' mph' : Math.round(kmh).toLocaleString() + ' km/h';
const issClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: !!(S.config && S.config.idle && S.config.idle.hour12) });
function issDay(ms) {
  const d = new Date(ms), today = new Date(), day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const n = Math.round((day(d) - day(today)) / 86400000);
  return (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short' })) + ' ' + issClock(ms);
}
function issCountdown(ms) {
  const s = Math.max(0, Math.round(ms / 1000)), hrs = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (hrs >= 24) return Math.floor(hrs / 24) + ' d ' + (hrs % 24) + ' h';
  if (hrs > 0) return hrs + ' h ' + String(m).padStart(2, '0') + ' min';
  return m + ':' + String(s % 60).padStart(2, '0');
}
const issNextVisible = (x) => ((x && x.passes) || []).find((p) => p.visible && p.visEnd > Date.now()) || null;

// The orbit elements, parsed once per copy.
let issElements = null, issElementsFor = '';
function issEl(x) {
  const key = x && x.tle ? x.tle.join('|') : '';
  if (key !== issElementsFor) { issElementsFor = key; issElements = key ? issParseTle(x.tle[0], x.tle[1]) : null; }
  return issElements;
}
// The model's clock is nudged so it sits on the last live position (it drifts a few seconds along the orbit).
let issShift = 0, issShiftFor = 0;
function issNudge(x, el) {
  const now = x && x.now;
  if (!el || !now || now.t === issShiftFor) return;
  issShiftFor = now.t;
  const dist = (dt) => { const p = issPosition(el, now.t + dt), dlon = ((p.lon - now.lon + 540) % 360) - 180; return (p.lat - now.lat) ** 2 + (dlon * Math.cos(now.lat * ISS_DEG)) ** 2; };
  let best = 0, bestD = dist(0);
  for (let dt = -180000; dt <= 180000; dt += 2000) { const v = dist(dt); if (v < bestD) { bestD = v; best = dt; } }
  for (let dt = best - 2000; dt <= best + 2000; dt += 200) { const v = dist(dt); if (v < bestD) { bestD = v; best = dt; } }
  issShift = bestD < 4 ? best : 0; // more than about 200 km off: the elements are stale, so the live reading is drawn as it is
}

// The night side as a small picture, soft through twilight. Made once a minute, shared by every ISS tile.
let issNightAt = 0, issNightUrl = '', issNightMode = '';
function issNight() {
  const mode = document.documentElement.dataset.mode || 'dark';
  if (Date.now() - issNightAt < 60000 && mode === issNightMode) return issNightUrl;
  issNightAt = Date.now(); issNightMode = mode;
  const c = document.createElement('canvas');
  c.width = 180; c.height = 90;
  const ctx = c.getContext('2d'), img = ctx.createImageData(180, 90), sun = issSun(Date.now());
  const light = mode === 'light', shade = light ? [24, 36, 70] : [2, 4, 14], most = light ? 0.24 : 0.62;
  for (let j = 0; j < 90; j++) for (let i = 0; i < 180; i++) {
    const e = issSunElevation(sun, 90 - (j + 0.5) * 2, (i + 0.5) * 2 - 180), k = Math.min(1, Math.max(0, (0.8 - e) / 12.8)), o = (j * 180 + i) * 4;
    img.data[o] = shade[0]; img.data[o + 1] = shade[1]; img.data[o + 2] = shade[2];
    img.data[o + 3] = Math.round(k * k * (3 - 2 * k) * most * 255);
  }
  ctx.putImageData(img, 0, 0);
  issNightUrl = c.toDataURL();
  return issNightUrl;
}

// The ground that can see the station: a circle of points around the point below it.
function issFootprint(lat, lon, alt) {
  const rho = Math.acos(ISS_RE / (ISS_RE + alt)), la = lat * ISS_DEG, lo = lon * ISS_DEG, pts = [];
  for (let b = 0; b <= 360; b += 6) {
    const br = b * ISS_DEG, plat = Math.asin(Math.sin(la) * Math.cos(rho) + Math.cos(la) * Math.sin(rho) * Math.cos(br));
    const plon = lo + Math.atan2(Math.sin(br) * Math.sin(rho) * Math.cos(la), Math.cos(rho) - Math.sin(la) * Math.sin(plat));
    pts.push([((plon / ISS_DEG + 540) % 360) - 180, plat / ISS_DEG]);
  }
  return worldLine(pts);
}

function issCrewSheet() {
  const x = issData(), c = x && x.crew;
  openSheet(c && c.expedition ? 'Expedition ' + c.expedition + ' on the ISS' : 'On board the ISS', async () => {
    if (!c) return [{ title: x && x.error ? 'The crew list is unavailable right now' : 'Reading the crew list...', icon: 'people' }];
    return [...c.people.map((p) => ({ title: p.name, icon: 'person',
      sub: [p.role, p.agency + (p.country ? ' (' + p.country + ')' : ''), p.launched ? Math.max(0, Math.floor((Date.now() - p.launched) / 86400000)) + ' days up' : '', p.craft ? 'flew up on ' + p.craft : ''].filter(Boolean).join(' · ') })),
    { heading: 'Sources', note: 'Position: wheretheiss.at · Orbit: CelesTrak · Crew: people-in-space by corquaid (MIT) · Map: Natural Earth. Pass times are worked out on this PC and good to about a minute.' }];
  });
}

function issPassSheet(t) {
  const x = issData(), home = worldHome();
  openSheet(home ? 'Passes over ' + home.name : 'ISS passes', async () => {
    if (!home) return [{ title: 'Set your location', sub: 'In this tile\'s settings (shared with the other Space and Earth tiles)', icon: 'home' }];
    const list = ((x && x.passes) || []).filter((p) => p.end > Date.now());
    if (!list.length) return [{ title: 'No passes in the next 5 days', icon: 'globe' }];
    return list.map((p) => ({ title: issDay(p.visible ? p.visStart : p.start) + (p.visible ? ' · visible' : ''), icon: p.visible ? 'star' : 'globe',
      sub: 'Up to ' + Math.round(p.maxEl) + '° · ' + issCompass(p.visible ? p.visFromAz : p.fromAz) + ' → ' + issCompass(p.visible ? p.visToAz : p.toAz) + ' · ' +
        Math.max(1, Math.round(((p.visible ? p.visEnd - p.visStart : p.end - p.start)) / 60000)) + ' min' + (p.visible ? '' : ' · in daylight or Earth\'s shadow') }));
  });
}

TYPES.issTracker = {
  fields: [['label', 'Title', 'text'], ['units', 'Units', 'select', [['', 'Kilometres'], ['mi', 'Miles']]],
    ['noNight', 'Shade the night side of Earth', 'checkOff'], ['noFootprint', 'Show the ground that can see the station', 'checkOff'],
    ['noPopups', 'Pop-up when a visible pass is about to start', 'checkOff']],
  form: (t, body) => body.append(worldHomeField()),
  share: ['label', 'units', 'noNight', 'noFootprint', 'noPopups'],
  compact: { label: 'ISS', icon: 'globe', when: (s) => s.w <= 4 && s.h <= 2,
    summary: (d) => { const x = issData(d); return x && x.now ? 'ISS over ' + x.now.place : ''; } },
  build(t, node, spot) {
    node.classList.add('issTile');
    node.classList.toggle('narrow', spot.w <= 7);
    const sub = h('span.sub'), crew = h('span');
    const svg = worldEl('svg', { class: 'wmMap issMap', viewBox: '0 18 360 144', preserveAspectRatio: 'xMidYMid meet' });
    worldEl('rect', { x: 0, y: 0, width: 360, height: 180, class: 'wmSea' }, svg);
    worldDraw(svg);
    const night = worldEl('image', { x: 0, y: 0, width: 360, height: 180, preserveAspectRatio: 'none', class: 'issNight' }, svg);
    const foot = worldEl('path', { class: 'issFoot' }, svg), behind = worldEl('path', { class: 'issOrbit behind' }, svg), ahead = worldEl('path', { class: 'issOrbit ahead' }, svg);
    const homeMark = worldEl('g', { class: 'issHome' }, svg);
    const station = worldEl('g', { class: 'issStation' }, svg);
    worldEl('circle', { r: 5, class: 'aura' }, station);
    worldEl('circle', { r: 2.1, class: 'dot' }, station);
    worldEl('path', { d: 'M-5.4 0H5.4', class: 'wings' }, station);
    const over = h('b.issOver'), speed = h('b'), height = h('b'), coords = h('span.issLabel'), light = h('b');
    const passLabel = h('span.issLabel'), passCount = h('b.issCount'), passSub = h('span.sub');
    const pass = h('button.issPass', { onclick: () => issPassSheet(t) }, passLabel, passCount, passSub);
    node.append(h('div.top', null, icon('globe'), h('b', null, t.label || 'ISS Tracker'), sub,
      h('button.pill.issCrew', { onclick: issCrewSheet, 'aria-label': 'Who is on board' }, icon('people'), crew)),
    h('div.issBody', null, h('div.issMapBox', null, svg),
      h('div.issSide', null, h('div', null, h('span.issLabel', null, 'Over'), over),
        h('div.issStats', null, h('div', null, h('span.issLabel', null, 'Speed'), speed), h('div', null, h('span.issLabel', null, 'Height'), height),
          h('div.wide', null, coords, light)), pass)));

    let orbitAt = 0, homeKey = '';
    const frame = () => {
      if (!node.isConnected) return false;
      const x = issData(), el = issEl(x), now = Date.now(), home = worldHome();
      issNudge(x, el);
      let pos = null, kmh = 0;
      if (el) {
        const at = now + issShift, p = issPosition(el, at), p2 = issPosition(el, at + 1000);
        kmh = Math.hypot(p2.eci[0] - p.eci[0], p2.eci[1] - p.eci[1], p2.eci[2] - p.eci[2]) * 3600;
        pos = { lat: p.lat, lon: p.lon };
        if (now - orbitAt > 30000) {
          orbitAt = now;
          const back = [], fwd = [];
          for (let s = -45 * 60000; s <= 0; s += 30000) { const q = issPosition(el, at + s); back.push([q.lon, q.lat]); }
          for (let s = 0; s <= 93 * 60000; s += 30000) { const q = issPosition(el, at + s); fwd.push([q.lon, q.lat]); }
          behind.setAttribute('d', worldLine(back)); ahead.setAttribute('d', worldLine(fwd));
        }
      } else if (x && x.now) { pos = { lat: x.now.lat, lon: x.now.lon }; kmh = x.now.speed; }
      station.style.display = pos ? '' : 'none';
      const alt = x && x.now ? x.now.alt : 420;
      if (pos) {
        station.setAttribute('transform', 'translate(' + (pos.lon + 180).toFixed(2) + ' ' + (90 - pos.lat).toFixed(2) + ')');
        foot.setAttribute('d', t.noFootprint ? '' : issFootprint(pos.lat, pos.lon, alt));
        setText(speed, issSpeed(t, kmh));
        setText(coords, Math.abs(pos.lat).toFixed(1) + '°' + (pos.lat >= 0 ? 'N' : 'S') + ' ' + Math.abs(pos.lon).toFixed(1) + '°' + (pos.lon >= 0 ? 'E' : 'W'));
      }
      setText(over, x && x.now ? x.now.place : '-');
      setText(height, x && x.now ? issKm(t, alt) : '-');
      setText(light, x && x.now ? (x.now.sunlit ? 'In sunlight' : 'In Earth’s shadow') : '');
      night.setAttribute('href', t.noNight ? '' : issNight());
      const hk = home ? home.lat + ',' + home.lon : '';
      if (hk !== homeKey) {
        homeKey = hk;
        homeMark.replaceChildren();
        if (home) { worldEl('circle', { cx: home.lon + 180, cy: 90 - home.lat, r: 1.3, class: 'dot' }, homeMark); worldEl('circle', { cx: home.lon + 180, cy: 90 - home.lat, r: 3, class: 'ring' }, homeMark); }
      }
      // The pass card: a countdown to the next visible pass, "look up now" during one.
      pass.classList.remove('live', 'quiet');
      const next = issNextVisible(x);
      if (!home) { setText(passLabel, 'Next visible pass'); setText(passCount, 'Where are you?'); setText(passSub, 'Set your location in this tile’s settings to see when you can spot it.'); pass.classList.add('quiet'); }
      else if (!x || !x.tle) { setText(passLabel, 'Next visible pass'); setText(passCount, '…'); setText(passSub, x && x.error ? x.error : 'Reading the orbit…'); }
      else if (next && next.visStart <= now) {
        pass.classList.add('live');
        setText(passLabel, 'Look up now'); setText(passCount, issCompass(next.visFromAz) + ' → ' + issCompass(next.visToAz));
        setText(passSub, 'Up to ' + Math.round(next.maxEl) + '° high, until ' + issClock(next.visEnd));
      } else if (next) {
        setText(passLabel, 'Next visible pass · ' + home.name); setText(passCount, 'in ' + issCountdown(next.visStart - now));
        setText(passSub, issDay(next.visStart) + ' · up to ' + Math.round(next.maxEl) + '° · ' + issCompass(next.visFromAz) + ' → ' + issCompass(next.visToAz) + ' · ' + Math.max(1, Math.round((next.visEnd - next.visStart) / 60000)) + '\u00a0min');
      } else {
        const any = ((x && x.passes) || []).find((p) => p.start > now);
        setText(passLabel, 'Next visible pass · ' + home.name); setText(passCount, 'None in 5 days');
        setText(passSub, any ? 'It flies over ' + issDay(any.start) + ', but in daylight or Earth’s shadow.' : 'It does not come over your sky in the next 5 days.');
        pass.classList.add('quiet');
      }
    };
    WORLD_TICKS.add(frame);
    return (d) => {
      const x = issData(d);
      setText(sub, x && x.now ? 'Live' : x && x.error ? x.error : 'Finding the station…');
      setText(crew, x && x.crew ? x.crew.people.length + ' aboard' : 'Crew');
      frame();
    };
  }
};

/* ---------- Pop-up: a visible pass about to start ---------- */

SOUND_KINDS.push(['iss', 'Space station passes', 'Space and Earth']);
ALERT_NAMES.iss = 'ISS';
const issSeen = worldSeen('cc-iss-seen');
function checkIss() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const tiles = worldHolders(['issTracker']).filter((t) => !t.noPopups), home = worldHome(), x = issData();
  if (!tiles.length || !home || !x) return;
  const now = Date.now(), p = issNextVisible(x);
  if (!p || p.visStart - now > 5 * 60000 || now > p.visStart + 60000) return;
  // Passes are worked out again every 10 minutes and can move by a step (20 s): a pass seen within 2 minutes is the same one.
  const min = Math.round(p.visStart / 60000), key = 'pass:' + min;
  if ([-2, -1, 0, 1, 2].some((k) => issSeen.has('pass:' + (min + k)))) return;
  issSeen.add(key);
  const mins = Math.max(0, Math.round((p.visStart - now) / 60000));
  worldAlert('iss', { colour: '#4cc3ff', mark: '🛰️', word: mins ? 'ISS OVERHEAD IN ' + mins + ' MIN' : 'ISS OVERHEAD NOW',
    line: 'Look ' + issCompass(p.visFromAz) + ', up to ' + Math.round(p.maxEl) + '° high', sub: 'Visible from ' + issClock(p.visStart) + ' to ' + issClock(p.visEnd) + ' over ' + home.name,
    sound: key, tap: () => issPassSheet(tiles[0]), ms: 60000 });
}
setInterval(() => { try { if (S.config && S.data) checkIss(); } catch (e) { console.error(e); } }, 5000);

/* ---------- Add, top bar ---------- */

CATALOG_GROUPS.push(['Space and Earth', 'The space station live and earthquakes around the world, from free public data: no setup needed']);
CATALOG.push(['Space and Earth', 'ISS Tracker', 'globe', { type: 'issTracker', w: 10, h: 4 }]);

barPart('issNow', { label: 'Where the ISS is', group: 'Space and Earth', icon: 'globe', cells: 4,
  render(node) {
    const text = h('span.bpText');
    node.append(icon('globe'), text);
    return (d) => {
      const x = issData(d), next = issNextVisible(x);
      node.hidden = !(x && x.now);
      if (node.hidden) return;
      const soon = next && next.visStart - Date.now() < 3600000;
      setText(text, soon ? (next.visStart <= Date.now() ? 'ISS visible now' : 'ISS visible ' + issClock(next.visStart)) : 'ISS over ' + x.now.place);
    };
  },
  tap: () => issPassSheet({}) });

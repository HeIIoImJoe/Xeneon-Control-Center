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
// Each country's bounding box in map units, read once from its outline (for which names fit when zoomed in).
let worldBoxCache = null;
function worldBoxes() {
  if (worldBoxCache) return worldBoxCache;
  worldBoxCache = new Map();
  const num = /[MmLlZz]|-?(?:\d+(?:\.\d*)?|\.\d+)/g;
  for (const row of WORLD_MAP) {
    let cmd = 'M', x = 0, y = 0, sx = 0, sy = 0, pend = null, minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (const tok of row.slice(1).join('').match(num) || []) {
      if (/[A-Za-z]/.test(tok)) { cmd = tok; if (cmd === 'z' || cmd === 'Z') { x = sx; y = sy; } continue; }
      const n = parseFloat(tok);
      if (pend === null) { pend = n; continue; }
      if (cmd === 'M' || cmd === 'L') { x = pend; y = n; } else { x += pend; y += n; }
      if (cmd === 'M' || cmd === 'm') { sx = x; sy = y; cmd = cmd === 'M' ? 'L' : 'l'; }
      pend = null;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    worldBoxCache.set(row[0], [minX, minY, maxX - minX, maxY - minY]);
  }
  return worldBoxCache;
}
// Country names over a zoomed-in map: only those that fit, biggest first, none on top of another.
function worldLabels(svg, k) {
  let g = svg.querySelector(':scope > .wmLabels');
  if (!g) {
    g = worldEl('g', { class: 'wmLabels' });
    const land = svg.querySelector(':scope > .wmLand');
    if (land) land.after(g); else svg.append(g);
  }
  g.replaceChildren();
  if (k < 2.2 || typeof WW_COUNTRIES === 'undefined') return;
  const m = svg.getScreenCTM(), vb = svg.viewBox.baseVal;
  if (!m || !m.a) return;
  const px = m.a, fs = 11.5 / px, boxes = worldBoxes(), placed = [];
  const rows = WW_COUNTRIES.map((c) => ({ c, b: boxes.get(c[6]) })).filter((r) => r.b && r.b[2] * px >= 34)
    .sort((a, b) => b.b[2] * b.b[3] - a.b[2] * a.b[3]);
  for (const { c } of rows) {
    const x = c[2] + 180, y = 90 - c[3];
    if (x < vb.x || x > vb.x + vb.width || y < vb.y || y > vb.y + vb.height) continue;
    const w = c[1].length * fs * 0.56, r = [x - w / 2 - fs * 0.3, y - fs * 0.8, w + fs * 0.6, fs * 1.2];
    if (placed.some((p) => r[0] < p[0] + p[2] && p[0] < r[0] + r[2] && r[1] < p[1] + p[3] && p[1] < r[1] + r[3])) continue;
    placed.push(r);
    worldEl('text', { x, y, 'font-size': fs.toFixed(3), class: 'wmLabel' }, g).textContent = c[1];
    if (placed.length >= 70) break;
  }
}

// Zoom and pan for a world map. Pinch or the mouse wheel zooms; once zoomed in, a drag pans and the page no longer
// turns under the map (at the whole-world view a sideways swipe still turns it). +, - and "whole world" sit in the
// corner. A tap after a drag is not a tap. The view is kept per tile while the panel runs.
// opts: { key, base: [x, y, w, h], max, onZoom(k) } with k how many times the base view is magnified.
const WORLD_ZOOMS = new Map();
function worldZoom(svg, box, opts) {
  const base = opts.base, most = opts.max || 16, aspect = base[3] / base[2];
  const kept = opts.key ? WORLD_ZOOMS.get(opts.key) : null;
  let v = kept && kept.base === base.join() && Date.now() - kept.at < 600000 ? kept.v.slice() : base.slice();
  const btn = (name, label, f) => h('button.round.wmZoomBtn', { 'aria-label': label, title: label, onclick: (e) => { e.stopPropagation(); f(); } }, icon(name));
  const zin = btn('add', 'Zoom in', () => zoomAt(2)), zout = btn('remove', 'Zoom out', () => zoomAt(0.5)), whole = btn('globe', 'Whole world', () => set(base));
  box.classList.add('wmZoomBox');
  box.append(h('div.wmZoom.noSwipe', null, zin, zout, whole));
  const k = () => base[2] / v[2];
  // The drawn area of the map on screen (it does not move as the view changes).
  const area = () => { const m = svg.getScreenCTM(); return m ? { l: m.a * v[0] + m.e, t: m.d * v[1] + m.f, w: m.a * v[2], h: m.d * v[3] } : null; };
  let raf = 0;
  function set(n) {
    let w = Math.min(base[2], Math.max(base[2] / most, n[2]));
    if (w >= base[2] - 1e-6) v = base.slice();
    else {
      const hh = w * aspect, cx = n[0] + n[2] / 2, cy = n[1] + n[3] / 2;
      v = [Math.min(360 - w, Math.max(0, cx - w / 2)), Math.min(180 - hh, Math.max(0, cy - hh / 2)), w, hh];
    }
    svg.setAttribute('viewBox', v.map((a) => +a.toFixed(3)).join(' '));
    const kk = k(), zoomed = kk > 1.001;
    svg.style.setProperty('--wmK', kk.toFixed(3));
    box.classList.toggle('zoomed', zoomed);
    box.classList.toggle('noSwipe', zoomed);
    zout.hidden = whole.hidden = !zoomed;
    zin.disabled = kk >= most - 0.01;
    if (opts.key) WORLD_ZOOMS.set(opts.key, { base: base.join(), v: v.slice(), at: Date.now() });
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!svg.isConnected) return; worldLabels(svg, k()); if (opts.onZoom) opts.onZoom(k()); });
  }
  // f times closer, keeping the point under (cx, cy) on screen where it is (the middle without a point).
  function zoomAt(f, cx, cy) {
    const a = area();
    if (!a) return;
    const fx = cx == null ? 0.5 : (cx - a.l) / a.w, fy = cy == null ? 0.5 : (cy - a.t) / a.h;
    const ax = v[0] + fx * v[2], ay = v[1] + fy * v[3], w = v[2] / f;
    set([ax - fx * w, ay - fy * w * aspect, w, w * aspect]);
  }
  svg.addEventListener('wheel', (e) => {
    if (S.editing) return;
    e.preventDefault();
    zoomAt(Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.004), e.clientX, e.clientY);
  }, { passive: false });
  const pts = new Map();
  let pinch = null, drag = null, moved = 0;
  const startDrag = (p) => { const a = area(); drag = k() > 1.001 && a ? { x: p.x, y: p.y, v: v.slice(), a } : null; };
  svg.addEventListener('pointerdown', (e) => {
    if (S.editing || e.button > 0) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { moved = 0; startDrag(pts.get(e.pointerId)); return; }
    if (pts.size !== 2) return;
    const [p, q] = [...pts.values()], a = area();
    if (!a) return;
    const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, fx = (mx - a.l) / a.w, fy = (my - a.t) / a.h;
    pinch = { d: Math.max(1, Math.hypot(p.x - q.x, p.y - q.y)), v: v.slice(), ax: v[0] + fx * v[2], ay: v[1] + fy * v[3], a, first: [...pts.keys()][0] };
    S.faderDrag = pinch.first; // a pinch does not turn the page (watchSwipes lets go of a pointer a control holds)
    drag = null; moved = 99;
  });
  svg.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX; p.y = e.clientY;
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()], f = Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, w = pinch.v[2] / f;
      const fx = ((a.x + b.x) / 2 - pinch.a.l) / pinch.a.w, fy = ((a.y + b.y) / 2 - pinch.a.t) / pinch.a.h;
      set([pinch.ax - fx * w, pinch.ay - fy * w * aspect, w, w * aspect]);
    } else if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      moved = Math.max(moved, Math.hypot(dx, dy));
      if (moved > 6) {
        if (!svg.hasPointerCapture(e.pointerId)) try { svg.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
        set([drag.v[0] - (dx / drag.a.w) * drag.v[2], drag.v[1] - (dy / drag.a.h) * drag.v[3], drag.v[2], drag.v[3]]);
        if (opts.onPan) opts.onPan();
      }
    }
  });
  const up = (e) => {
    if (!pts.delete(e.pointerId)) return;
    if (pinch && pts.size < 2) { if (S.faderDrag === pinch.first) S.faderDrag = null; pinch = null; if (pts.size === 1) startDrag([...pts.values()][0]); }
    if (!pts.size) drag = null;
  };
  svg.addEventListener('pointerup', up);
  svg.addEventListener('pointercancel', up);
  // A drag or pinch ends with no tap on what is under the finger.
  svg.addEventListener('click', (e) => { if (moved > 6) { e.stopPropagation(); e.preventDefault(); } moved = 0; }, true);
  set(v);
  return { k, view: () => v.slice(), zoomed: () => k() > 1.001, set, reset: () => set(base),
    // Centre on a point without changing the zoom (the ISS tile follows the station).
    centre(x, y) { if (k() > 1.001) set([x - v[2] / 2, y - v[3] / 2, v[2], v[3]]); } };
}

// The place's short name for a header: "Near 53.5°N 2.2°W, United Kingdom" shows as "United Kingdom".
const worldHomeShort = (x) => (x ? String(x.name).replace(/^Near /, '').replace(/^[\d.]+°[NS] [\d.]+°[EW], /, '').split(',')[0] : '');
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

// Your location, in the settings of the tiles that use it: a town looked up by the companion (Open-Meteo's place search), kept as S.config.home.
// Used by ISS passes, earthquake alerts and World Watch. Only the place's name and position are kept.
function worldHomeField(changed) {
  const now = h('span.sub'), input = h('input', { type: 'text', placeholder: 'Town or city' }), list = h('div.wmPlaces');
  const show = () => { const x = worldHome(); setText(now, x ? 'Now: ' + x.name : 'Not set yet'); if (changed) changed(); };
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
  return h('div.field.wide.wmHome', null, h('span', null, 'Your location (shared by ISS Tracker, Live Earthquakes and World Watch; stays on this PC)'), now,
    h('div.wmHomeRow', null, input, h('button.pill', { onclick: search }, h('span', null, 'Find')),
      h('button.pill.quiet', { onclick: () => { delete S.config.home; save(); show(); } }, h('span', null, 'Clear'))), list);
}
// Your location from a tile: the place search, or a tap on a map (zoom in for a closer spot). Kept as S.config.home,
// shared by the ISS, Earthquakes and World Watch tiles and the Settings page.
function worldHomeSheet() {
  const p = popup('Your location');
  const svg = worldEl('svg', { class: 'wmMap wmPickMap', viewBox: '0 6 360 150', preserveAspectRatio: 'xMidYMid meet' });
  worldEl('rect', { x: 0, y: 0, width: 360, height: 180, class: 'wmSea' }, svg);
  worldDraw(svg);
  const mark = worldEl('g', { class: 'issHome' }, svg), box = h('div.wmPickBox', null, svg);
  const said = h('span.sub'), use = h('button.pill', { hidden: true }, icon('pin'), h('span', null, 'Use this spot'));
  let picked = null;
  const drawMark = (pt) => {
    mark.replaceChildren();
    if (!pt) return;
    const k = zoom ? zoom.k() : 1;
    worldEl('circle', { cx: pt.lon + 180, cy: 90 - pt.lat, r: 1.4 / k, class: 'dot' }, mark);
    worldEl('circle', { cx: pt.lon + 180, cy: 90 - pt.lat, r: 3.2 / k, class: 'ring' }, mark);
  };
  const show = () => { if (!picked) drawMark(worldHome()); };
  const zoom = worldZoom(svg, box, { base: [0, 6, 360, 150], max: 30, onZoom: () => drawMark(picked || worldHome()) });
  svg.addEventListener('click', (ev) => {
    const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM().inverse()), lat = +(90 - q.y).toFixed(2), lon = +(q.x - 180).toFixed(2);
    if (Math.abs(lat) > 85) return;
    const iso = typeof wwCountryAt === 'function' ? wwCountryAt(lat, lon) : '', country = iso && typeof wwCountryName === 'function' ? wwCountryName(iso) : '';
    picked = { name: country ? 'Near ' + (zoom.k() >= 6 ? Math.abs(lat).toFixed(1) + '°' + (lat >= 0 ? 'N' : 'S') + ' ' + Math.abs(lon).toFixed(1) + '°' + (lon >= 0 ? 'E' : 'W') + ', ' + country : country)
      : Math.abs(lat).toFixed(1) + '°' + (lat >= 0 ? 'N' : 'S') + ' ' + Math.abs(lon).toFixed(1) + '°' + (lon >= 0 ? 'E' : 'W'), lat, lon };
    drawMark(picked);
    setText(said, picked.name + (zoom.k() < 4 ? ' · zoom in (pinch or +) for a closer spot' : ''));
    use.hidden = false;
  });
  use.onclick = () => { if (!picked) return; S.config.home = picked; save(); picked = null; use.hidden = true; setText(said, ''); field.replaceWith(field = worldHomeField(show)); show(); toast('Location saved: ' + S.config.home.name); };
  let field = worldHomeField(show);
  p.body.append(field, h('div.wmPickHead', null, h('b', null, 'Or tap where you are on the map'), said, use), box,
    h('p.sub', null, 'Used for ISS passes, earthquakes near you and World Watch. It stays on this PC; only the place\u2019s name and position are kept.'));
  show();
}

// Tiles that move every second (the station, the quake rings' ages): one timer for all, paused while the screen is hidden.
const WORLD_TICKS = new Set();
setInterval(() => {
  if (document.hidden || (typeof panelQuiet !== 'undefined' && panelQuiet === 'unseen')) return; // nobody can see it (core.js applyQuiet)
  for (const f of WORLD_TICKS) { try { if (f() === false) WORLD_TICKS.delete(f); } catch (e) { WORLD_TICKS.delete(f); console.error(e); } }
}, 1000);

// A ticker that shows one item at a time instead of sliding (tickerStep): each stands still for 8 seconds, and the whole
// strip is its button. The next comes with the shared timer, so nothing moves in between.
const WORLD_STEP_MS = 8000;
function worldStep(node, track) {
  let shown = 0, at = Date.now();
  const show = () => [...track.children].forEach((n, i) => n.classList.toggle('on', i === shown));
  WORLD_TICKS.add(() => {
    if (!node.isConnected) return false;
    if (Date.now() - at < WORLD_STEP_MS || track.children.length < 2) return;
    at = Date.now(); shown = (shown + 1) % track.children.length; show();
  });
  return () => { shown = 0; at = Date.now(); show(); }; // a new list starts with its newest
}
// The part of the world a map shows (mapArea): the whole world, around home, or a region. [x, y, w, h] in map units.
const worldAreas = () => [['', 'The whole world'], ['home', 'Around your location'], ...Object.entries(typeof WW_REGIONS === 'undefined' ? {} : WW_REGIONS).map(([k, v]) => [k, v[0]])];
function worldAreaBox(area, whole) {
  const o = worldHome();
  if (area === 'home' && o) { const w = 60, hh = 24; return [Math.min(360 - w, Math.max(0, o.lon + 180 - w / 2)), Math.min(180 - hh, Math.max(0, 90 - o.lat - hh / 2)), w, hh].map((v) => +v.toFixed(1)); }
  if (typeof WW_REGIONS === 'undefined' || !WW_REGIONS[area]) return whole;
  // As wide for its height as the world map, so the tile keeps its shape.
  const [x, y, w, hh] = wwRegionBox(area), ratio = whole[2] / whole[3], nw = Math.min(360, Math.max(w, hh * ratio)), nh = Math.min(180, Math.max(hh, w / ratio));
  return [Math.min(360 - nw, Math.max(0, x + w / 2 - nw / 2)), Math.min(180 - nh, Math.max(0, y + hh / 2 - nh / 2)), nw, nh].map((v) => +v.toFixed(1));
}

// How much cloud there will be over home, by the hour (clouds, off unless turned on). Open-Meteo, which the weather tiles
// use too; home goes to one decimal, about 10 km. Every 3 hours while an ISS tile that wants it shows, and before a pass.
const issSky = { key: '', at: 0, tried: 0, hours: null };
function issCloudsRead(within) {
  const o = worldHome(), now = Date.now();
  if (!o) return;
  const key = o.lat.toFixed(1) + ',' + o.lon.toFixed(1);
  if (key !== issSky.key) Object.assign(issSky, { key, at: 0, tried: 0, hours: null });
  if (now - issSky.at < within || now - issSky.tried < 10 * 60000) return;
  issSky.tried = now;
  fetch('https://api.open-meteo.com/v1/forecast?latitude=' + o.lat.toFixed(1) + '&longitude=' + o.lon.toFixed(1) + '&hourly=cloud_cover&forecast_days=6&timeformat=unixtime')
    .then((r) => { if (!r.ok) throw new Error('no answer'); return r.json(); })
    .then((w) => { if (key === issSky.key && w.hourly && w.hourly.time) { issSky.hours = new Map(w.hourly.time.map((t, i) => [t * 1000, w.hourly.cloud_cover[i]])); issSky.at = Date.now(); } }).catch(() => { /* no cloud words; tried again in 10 minutes */ });
}
const issCloud = (ms) => { const c = issSky.hours && issSky.hours.get(Math.round(ms / 3600000) * 3600000); return typeof c === 'number' ? c : null; };
const issCloudText = (ms) => { const c = issCloud(ms); return c === null ? '' : c <= 25 ? 'clear sky likely' : c <= 70 ? 'some cloud, ' + Math.round(c) + '%' : 'cloudy, ' + Math.round(c) + '%'; };

/* ---------- The ISS tile ---------- */

const issData = (d) => (d || S.data || {}).iss || null;
// The last reading of where it is (asked once a minute while shown) is recent enough to call live.
const issFresh = (x) => !!(x && x.now && Date.now() - x.now.t < 4 * 60000);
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
// t: a tile that wants only the passes climbing above a height (minUp).
const issNextVisible = (x, t) => ((x && x.passes) || []).find((p) => p.visible && p.visEnd > Date.now() && p.maxEl >= (Number(t && t.minUp) || 0)) || null;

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
    if (!home) return [{ title: 'Set your location', sub: 'A town, or a tap on the map (shared with the other Space and Earth tiles)', icon: 'home', tap: () => worldHomeSheet() }];
    const list = ((x && x.passes) || []).filter((p) => p.end > Date.now());
    if (!list.length) return [{ title: 'No passes in the next 5 days', icon: 'globe' }];
    return list.map((p) => ({ title: issDay(p.visible ? p.visStart : p.start) + (p.visible ? ' · visible' : ''), icon: p.visible ? 'star' : 'globe',
      sub: 'Up to ' + Math.round(p.maxEl) + '° · ' + issCompass(p.visible ? p.visFromAz : p.fromAz) + ' → ' + issCompass(p.visible ? p.visToAz : p.toAz) + ' · ' +
        Math.max(1, Math.round(((p.visible ? p.visEnd - p.visStart : p.end - p.start)) / 60000)) + ' min' + (p.visible ? (t.clouds && issCloudText(p.visStart) ? ' · ' + issCloudText(p.visStart) : '') : ' · in daylight or Earth\'s shadow'),
      tap: () => setTimeout(() => issSkyChart(p), 0) }));
  });
}

// Where to look for one pass: the sky as a circle, straight up in the middle, the horizon round the edge. East is on the
// left, as it is when the chart is held overhead with north at the top.
function issSkyChart(p) {
  const el = issEl(issData()), home = worldHome();
  if (!el || !home) return toast('The orbit is not here yet. Try again in a minute.');
  const from = p.visible ? p.visStart : p.start, to = p.visible ? p.visEnd : p.end, at = popup('Where to look, ' + issDay(from));
  const svg = worldEl('svg', { class: 'issSkyMap', viewBox: '-120 -116 240 232' }), spot = (l) => { const r = (90 - Math.max(0, l.height)) / 90 * 100, a = l.az * ISS_DEG; return [-r * Math.sin(a), -r * Math.cos(a)]; };
  for (const [r, cls] of [[100, 'rim'], [66.7, ''], [33.3, '']]) worldEl('circle', { r, class: 'ring ' + cls }, svg);
  for (const [t, x, y] of [['N', 0, -105], ['S', 0, 113], ['E', -110, 4], ['W', 110, 4]]) worldEl('text', { x, y, class: 'way' }, svg).textContent = t;
  const line = (a, b, cls) => { const pts = []; for (let ms = a; ms <= b; ms += 10000) { const l = issLook(el, home, ms + issShift); if (l.height >= 0) pts.push(spot(l).map((v) => v.toFixed(1)).join(' ')); } if (pts.length > 1) worldEl('path', { d: 'M' + pts.join('L'), class: cls }, svg); };
  line(p.start, p.end, 'path'); if (p.visible) line(from, to, 'path seen');
  const top = Math.min(to, Math.max(from, p.maxAt || (from + to) / 2));
  const mark = (ms, name) => { const [x, y] = spot(issLook(el, home, ms + issShift)); worldEl('circle', { cx: x, cy: y, r: 3.4, class: 'spot' }, svg); return h('div', null, h('b', null, issClock(ms)), h('span.sub', null, name + ' ' + issCompass(issLook(el, home, ms + issShift).az) + ', ' + Math.max(0, Math.round(issLook(el, home, ms + issShift).height)) + '° up')); };
  const says = 'The space station flies over ' + issDay(from) + ' for ' + Math.max(1, Math.round((to - from) / 60000)) + ' min: look ' + issCompass(p.visible ? p.visFromAz : p.fromAz) + ', up to ' + Math.round(p.maxEl) + '° high.';
  at.body.append(h('div.issSkyBox', null, svg, h('div.issSkySay', null, mark(from, p.visible ? 'Appears' : 'Rises,'), mark(top, 'Highest,'), mark(to, p.visible ? 'Fades' : 'Sets,'),
    issCloudText(from) ? h('p.sub', null, 'Sky then: ' + issCloudText(from) + ' (Open-Meteo)') : null, p.visible ? null : h('p.sub', null, 'In daylight or Earth\'s shadow, so it cannot be seen.'),
    h('p.sub', null, 'The middle is straight up, the edge is the horizon. Hold it over your head, with N to the north.'),
    p.visible ? h('button.pill', { onclick: () => copyText(says) }, icon('copy'), h('span', null, 'Copy to tell a friend')) : null)));
}

// Where the station is in the sky from home at a time: compass bearing and height above the horizon, in degrees (the
// same as companion\Iss.cs IssMath.Look).
function issLook(el, home, ms) {
  const { eci } = issPosition(el, ms), g = issGmst(ms), la = home.lat * ISS_DEG, lo = home.lon * ISS_DEG, e2 = 0.00669437999014;
  const sla = Math.sin(la), cla = Math.cos(la), slo = Math.sin(lo), clo = Math.cos(lo), N = ISS_RE / Math.sqrt(1 - e2 * sla * sla);
  const dx = Math.cos(g) * eci[0] + Math.sin(g) * eci[1] - N * cla * clo, dy = -Math.sin(g) * eci[0] + Math.cos(g) * eci[1] - N * cla * slo, dz = eci[2] - N * (1 - e2) * sla;
  const east = -slo * dx + clo * dy, north = -sla * clo * dx - sla * slo * dy + cla * dz, up = cla * clo * dx + cla * slo * dy + sla * dz;
  return { height: Math.atan2(up, Math.hypot(east, north)) / ISS_DEG, az: (Math.atan2(east, north) / ISS_DEG + 360) % 360 };
}

// NASA's camera on the station, in the app's own player. When that stream is off, NASA's channel is offered instead.
async function issCamera() {
  toast('Finding the station\'s camera…');
  const r = await act('worldwatch', 'issLive');
  if (r === undefined) return;
  if (r && r.video) return stWatch({ p: 'youtube', name: 'UCLA_DiR1FfKNvjuUpBHmylQ', display: 'NASA', video: r.video, title: 'Live from the space station', since: Date.now() });
  openSheet('The station\'s camera is off', async () => [{ title: 'NASA\'s live channel instead', sub: 'Whatever NASA is showing now', icon: 'video', tap: () => wwPlay(['youtube', 'UCLA_DiR1FfKNvjuUpBHmylQ', 'NASA']) }]);
}

TYPES.issTracker = {
  fields: [['label', 'Title', 'text'], ['units', 'Units', 'select', () => [['', 'Kilometres'], ['mi', 'Miles']]],
    ['noNight', 'Shade the night side of Earth', 'checkOff'], ['noFootprint', 'Show the ground that can see the station', 'checkOff'],
    ['noPopups', 'Pop-up when a visible pass is about to start', 'checkOff'],
    ['early', 'How long before', 'select', () => [['', '5 minutes'], ['10', '10 minutes'], ['15', '15 minutes'], ['30', '30 minutes']], (t) => !t.noPopups],
    ['minUp', 'Count only passes that climb above', 'select', () => [['', 'Any height'], ['20', '20 degrees'], ['30', '30 degrees'], ['45', '45 degrees (over most houses)']]],
    ['clouds', 'Say how cloudy it will be (from Open-Meteo, every 3 hours while this shows)', 'check'], ['clearOnly', 'No pop-up when it will be cloudy', 'check', null, (t) => t.clouds && !t.noPopups]],
  form: (t, body) => body.append(worldHomeField()),
  share: ['label', 'units', 'noNight', 'noFootprint', 'noPopups', 'early', 'minUp', 'clouds', 'clearOnly'],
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
    // During a pass: an arrow on a small compass (north up), pointing where to look.
    const dial = h('span.issDial', { hidden: true }, h('i'), h('small', null, 'N'));
    const pass = h('button.issPass', { onclick: () => (worldHome() ? issPassSheet(t) : worldHomeSheet()) }, passLabel, passCount, passSub, dial);
    const homeText = h('span');
    const mapBox = h('div.issMapBox', null, svg);
    node.append(h('div.top', null, icon('globe'), h('b', null, t.label || 'ISS Tracker'), sub,
      spot.w >= 6 ? h('button.round.issCam', { onclick: issCamera, title: 'Live camera on the station', 'aria-label': 'Live camera on the station' }, icon('video')) : null,
      h('button.pill.quiet.wmHomeBtn', { onclick: () => worldHomeSheet(), 'aria-label': 'Your location' }, icon('home'), homeText),
      h('button.pill.issCrew', { onclick: issCrewSheet, 'aria-label': 'Who is on board' }, icon('people'), crew)),
    h('div.issBody', null, mapBox,
      h('div.issSide', null, h('div', null, h('span.issLabel', null, 'Over'), over),
        h('div.issStats', null, h('div', null, h('span.issLabel', null, 'Speed'), speed), h('div', null, h('span.issLabel', null, 'Height'), height),
          h('div.wide', null, coords, light)), pass)));

    let orbitAt = 0, homeKey = '', follow = true, zk = 1;
    const zoom = worldZoom(svg, mapBox, { key: 'iss:' + t.id, base: [0, 18, 360, 144], max: 8,
      onZoom: (k) => { if (k <= 1.001) follow = true; zk = k; homeKey = ''; frame(); }, onPan: () => { follow = false; } });
    zk = zoom.k();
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
        station.setAttribute('transform', 'translate(' + (pos.lon + 180).toFixed(2) + ' ' + (90 - pos.lat).toFixed(2) + ')' + (zk > 1.001 ? ' scale(' + (1 / Math.sqrt(zk)).toFixed(3) + ')' : ''));
        if (follow && zk > 1.001) zoom.centre(pos.lon + 180, 90 - pos.lat);
        foot.setAttribute('d', t.noFootprint ? '' : issFootprint(pos.lat, pos.lon, alt));
        setText(speed, issSpeed(t, kmh));
        setText(coords, Math.abs(pos.lat).toFixed(1) + '°' + (pos.lat >= 0 ? 'N' : 'S') + ' ' + Math.abs(pos.lon).toFixed(1) + '°' + (pos.lon >= 0 ? 'E' : 'W'));
      }
      setText(over, issFresh(x) ? x.now.place : '-');
      setText(height, x && x.now ? issKm(t, alt) : '-');
      setText(light, issFresh(x) ? (x.now.sunlit ? 'In sunlight' : 'In Earth’s shadow') : '');
      const nUrl = t.noNight ? '' : issNight();
      if (night.getAttribute('href') !== nUrl) night.setAttribute('href', nUrl);
      setText(homeText, home ? worldHomeShort(home) : 'Set location');
      const hk = home ? home.lat + ',' + home.lon : '';
      if (hk !== homeKey) {
        homeKey = hk;
        homeMark.replaceChildren();
        if (home) { worldEl('circle', { cx: home.lon + 180, cy: 90 - home.lat, r: 1.3 / Math.sqrt(zk), class: 'dot' }, homeMark); worldEl('circle', { cx: home.lon + 180, cy: 90 - home.lat, r: 3 / Math.sqrt(zk), class: 'ring' }, homeMark); }
      }
      // The pass card: a countdown to the next visible pass, "look up now" during one.
      let passLook = '';
      const next = issNextVisible(x, t);
      if (t.clouds) issCloudsRead(3 * 3600000);
      const sky = t.clouds && next ? issCloudText(next.visStart) : '';
      if (!home) { setText(passLabel, 'Next visible pass'); setText(passCount, 'Where are you?'); setText(passSub, 'Tap to set your location and see when you can spot it.'); passLook = 'quiet'; }
      else if (!x || !x.tle) { setText(passLabel, 'Next visible pass'); setText(passCount, '…'); setText(passSub, x && x.error ? x.error : 'Reading the orbit…'); }
      else if (next && next.visStart <= now) {
        passLook = 'live';
        const look = el ? issLook(el, home, now) : null;
        setText(passLabel, 'Look up now');
        if (look && look.height > 0) {
          setText(passCount, issCompass(look.az) + ', ' + Math.round(look.height) + '° up');
          setText(passSub, 'Heading ' + issCompass(next.visToAz) + ', up to ' + Math.round(next.maxEl) + '° high, until ' + issClock(next.visEnd));
          dial.style.setProperty('--az', look.az.toFixed(0) + 'deg');
        } else {
          setText(passCount, issCompass(next.visFromAz) + ' → ' + issCompass(next.visToAz));
          setText(passSub, 'Up to ' + Math.round(next.maxEl) + '° high, until ' + issClock(next.visEnd));
        }
        dial.hidden = !(look && look.height > 0);
      } else if (next) {
        setText(passLabel, 'Next visible pass · ' + worldHomeShort(home)); setText(passCount, 'in ' + issCountdown(next.visStart - now));
        setText(passSub, issDay(next.visStart) + ' · up to ' + Math.round(next.maxEl) + '° · ' + issCompass(next.visFromAz) + ' → ' + issCompass(next.visToAz) + ' · ' + Math.max(1, Math.round((next.visEnd - next.visStart) / 60000)) + '\u00a0min');
        if (sky) setText(passLabel, 'Next visible pass · ' + sky);
      } else {
        const any = ((x && x.passes) || []).find((p) => p.start > now);
        setText(passLabel, 'Next visible pass · ' + worldHomeShort(home)); setText(passCount, 'None in 5 days');
        const low = t.minUp && issNextVisible(x);
        setText(passSub, low ? 'One ' + issDay(low.visStart) + ' climbs only to ' + Math.round(low.maxEl) + '°.' : any ? 'It flies over ' + issDay(any.start) + ', but in daylight or Earth’s shadow.' : 'It does not come over your sky in the next 5 days.');
        passLook = 'quiet';
      }
      if (passLook !== 'live') dial.hidden = true;
      if (pass.dataset.look !== passLook) { pass.dataset.look = passLook; pass.classList.toggle('live', passLook === 'live'); pass.classList.toggle('quiet', passLook === 'quiet'); }
    };
    WORLD_TICKS.add(frame);
    return (d) => {
      const x = issData(d);
      setText(sub, issFresh(x) ? 'Live' : x && x.now ? 'Last reading ' + issClock(x.now.t) + (x.error ? ' · ' + x.error : '') : x && x.error ? x.error : 'Finding the station…');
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
  const now = Date.now();
  let p = null, tile = null;
  for (const t of tiles) {
    const q = issNextVisible(x, t), early = (Number(t.early) || 5) * 60000;
    if (!q || q.visStart - now > early + 10 * 60000 || now > q.visStart + 60000) continue;
    if (t.clouds) issCloudsRead(3600000); // fresh for this pass
    if (q.visStart - now > early || (t.clouds && t.clearOnly && issCloud(q.visStart) > 70)) continue;
    p = q; tile = t; break;
  }
  if (!p) return;
  // Passes are worked out again every 10 minutes and can move by a step (20 s): a pass seen within 2 minutes is the same one.
  const min = Math.round(p.visStart / 60000), key = 'pass:' + min;
  if ([-2, -1, 0, 1, 2].some((k) => issSeen.has('pass:' + (min + k)))) return;
  issSeen.add(key);
  const mins = Math.max(0, Math.round((p.visStart - now) / 60000));
  worldAlert('iss', { colour: '#4cc3ff', mark: '🛰️', word: mins ? 'ISS OVERHEAD IN ' + mins + ' MIN' : 'ISS OVERHEAD NOW',
    line: 'Look ' + issCompass(p.visFromAz) + ', up to ' + Math.round(p.maxEl) + '° high', sub: 'Visible from ' + issClock(p.visStart) + ' to ' + issClock(p.visEnd) + ' over ' + home.name + (tile.clouds && issCloudText(p.visStart) ? ' · ' + issCloudText(p.visStart) : ''),
    sound: key, tap: () => issSkyChart(p), ms: 60000 });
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
      const soon = next && next.visStart - Date.now() < 3600000;
      node.hidden = !(issFresh(x) || soon);
      if (node.hidden) return;
      setText(text, soon ? (next.visStart <= Date.now() ? 'ISS visible now' : 'ISS visible ' + issClock(next.visStart)) : 'ISS over ' + x.now.place);
    };
  },
  tap: () => issPassSheet({}) });

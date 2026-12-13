// Round 480x480 screens: the LCDs on Corsair coolers (Elite LCD, Nautilus, Titan with LCD) that iCUE can run this
// widget on. They show pictures only (no touch), so this is a small display-only view: gauges, the cooler's own
// readings, a clock, what is playing, the weather, or a carousel of those. Which one shows is set in the desktop
// editor (Panels > Round cooler screens), keyed by the widget's Panel Name in iCUE, with the same key as every screen.
//
// index.html loads only this file (and key.js) on a square screen, so none of the panel's scripts run here.
// Light on purpose: one redraw and at most one request a second, no video, no animation but a short fade.
// Everything is drawn on a 480x480 stage that is scaled to the screen, and kept inside the circle.
// Wrapped in a function so nothing here clashes with the panel's own names when the editor loads it for its preview.
(function () {
  'use strict';
  const API = 'http://localhost:47820/api';
  const SIZE = 480, MID = 240;
  const LAYOUTS = [['pc', 'CPU and GPU'], ['cpu', 'CPU'], ['gpu', 'GPU'], ['cooler', 'Liquid, pump and fans'], ['clock', 'Clock and date'], ['music', 'Now playing'], ['weather', 'Weather']];
  const DEFAULTS = { layout: 'carousel', show: ['pc', 'cooler', 'clock', 'music', 'weather'], every: 10, from: 'windows' };
  const SLATE = { bg: '#0c0f13', tile: '#1b2129', text: '#edf1f5', accent: '#ff7a45', font: 'Segoe UI Variable Text' };
  const HOT = '#ff4d4f';

  /* ---------- Small helpers (this file runs without core.js) ---------- */

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const svgEl = (tag, attrs) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
  const setText = (n, t) => { t = String(t); if (n.textContent !== t) n.textContent = t; };
  const setAttr = (n, k, v) => { v = String(v); if (n.getAttribute(k) !== v) n.setAttribute(k, v); };
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const round = (v) => (v === null ? '--' : String(Math.round(v)));
  // The text colour, softer: the load arcs, so they sit behind the temperature ones.
  const faint = (hex) => {
    let m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 'rgba(128,128,128,.6)';
    if (m[1].length === 3) m = [m[0], m[1].replace(/./g, '$&$&')];
    const n = parseInt(m[1], 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',.6)'; };
  const grouped = (v) => (v === null ? '--' : Math.round(v).toLocaleString());

  // A point on a circle around the middle: angle in degrees, 0 at the top, clockwise.
  const at = (a, r) => [MID + r * Math.sin(a * Math.PI / 180), MID - r * Math.cos(a * Math.PI / 180)];
  function arcPath(a0, a1, r) {
    const [x0, y0] = at(a0, r), [x1, y1] = at(a1, r);
    return 'M' + x0.toFixed(2) + ' ' + y0.toFixed(2) + ' A' + r + ' ' + r + ' 0 ' + (Math.abs(a1 - a0) > 180 ? 1 : 0) + ' ' + (a1 > a0 ? 1 : 0) + ' ' + x1.toFixed(2) + ' ' + y1.toFixed(2);
  }
  // A track and a value drawn over it; set(fraction, colour) fills it from a0 towards a1.
  function gauge(svg, a0, a1, r, width) {
    const d = arcPath(a0, a1, r);
    svg.append(svgEl('path', { d, class: 'rTrack', 'stroke-width': width }));
    const value = svgEl('path', { d, class: 'rValue', 'stroke-width': width, pathLength: 100, 'stroke-dasharray': '0 100' });
    svg.append(value);
    return (fraction, colour) => {
      const f = fraction === null ? 0 : clamp01(fraction);
      setAttr(value, 'stroke-dasharray', (f * 100).toFixed(1) + ' 100');
      setAttr(value, 'visibility', f > 0.004 ? 'visible' : 'hidden'); // a round cap would still draw a dot at 0
      value.style.stroke = colour || '';
    };
  }

  /* ---------- Readings ---------- */

  // Readings from the companion (system, NVIDIA, the optional sensor helper) and from iCUE's own sensors plugin,
  // which on a cooler's screen also has the cooler's liquid temperature, pump and fans.
  function readings(R) {
    const list = [];
    const add = (m) => { if (m && num(m.value) !== null) list.push(m); };
    ((R.data.system && R.data.system.metrics) || []).forEach(add);
    ((R.data.hardware && R.data.hardware.list) || []).forEach(add);
    const icue = Object.values(R.sensors);
    (icue.length ? icue : R.data.sensors || []).forEach(add);
    const byId = (id) => list.find((m) => m.id === id);
    const unit = (m) => String(m.unit || '').toLowerCase();
    const isGpu = (m) => /gpu|graphics|geforce|rtx|gtx|radeon|nvidia/i.test(m.name || '');
    const isTemp = (m) => /°|^c$/.test(unit(m));
    const isRpm = (m) => unit(m) === 'rpm';
    const find = (test) => list.find(test) || null;
    const cpuTemp = find((m) => /^CPU Package$/i.test(m.name) && isTemp(m)) || find((m) => /^CPU Core Max$/i.test(m.name) && isTemp(m))
      || find((m) => !isGpu(m) && isTemp(m) && /cpu|package|tctl|tdie|processor/i.test(m.name));
    const gpuTemp = byId('nv:0:temp') || find((m) => isGpu(m) && isTemp(m) && !/hot ?spot|memory|junction/i.test(m.name)) || find((m) => isGpu(m) && isTemp(m));
    const gpuLoad = byId('nv:0:load') || find((m) => isGpu(m) && unit(m) === '%' && /load|usage|util|core/i.test(m.name));
    const liquid = find((m) => isTemp(m) && /liquid|coolant|water/i.test(m.name));
    const pump = find((m) => isRpm(m) && /pump/i.test(m.name) && num(m.value) > 0);
    const fans = list.filter((m) => isRpm(m) && /fan/i.test(m.name) && !/pump/i.test(m.name) && !isGpu(m) && num(m.value) > 0);
    const value = (m) => (m ? num(m.value) : null);
    return {
      cpuTemp: value(cpuTemp), cpuLoad: value(byId('cpu')),
      gpuTemp: value(gpuTemp), gpuLoad: value(gpuLoad),
      liquid: value(liquid), pump: value(pump),
      fans: fans.length ? fans.reduce((s, m) => s + m.value, 0) / fans.length : null, fanCount: fans.length
    };
  }

  /* ---------- Weather (Open-Meteo, as the panel's weather tile) ---------- */

  const SKY = [[0, 'Clear', '☀️'], [2, 'Partly cloudy', '⛅'], [3, 'Cloudy', '☁️'], [48, 'Fog', '🌫️'], [57, 'Drizzle', '🌦️'], [67, 'Rain', '🌧️'], [77, 'Snow', '❄️'], [82, 'Showers', '🌦️'], [86, 'Snow showers', '🌨️'], [99, 'Thunderstorm', '⛈️']];
  const sky = (code) => SKY.find(([c]) => code <= c) || SKY[SKY.length - 1];
  const forecasts = {};
  function weather(city, fahrenheit) {
    if (!city) return null;
    const key = city + (fahrenheit ? 'F' : 'C');
    const f = forecasts[key] || (forecasts[key] = { next: 0 });
    if (Date.now() > f.next) {
      f.next = Date.now() + 15 * 60000;
      loadWeather(city, fahrenheit).then((w) => { Object.assign(f, w); delete f.error; }, (e) => { f.error = e.message; f.next = Date.now() + 60000; });
    }
    return f;
  }
  async function loadWeather(city, fahrenheit) {
    const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error('Weather is unavailable'); return r.json(); };
    const found = await get('https://geocoding-api.open-meteo.com/v1/search?count=1&name=' + encodeURIComponent(city));
    if (!found.results) throw new Error('Town not found');
    const { latitude, longitude, name } = found.results[0];
    const w = await get('https://api.open-meteo.com/v1/forecast?latitude=' + latitude + '&longitude=' + longitude +
      '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto' + (fahrenheit ? '&temperature_unit=fahrenheit' : ''));
    const [, text, icon] = sky(w.current.weather_code);
    return { place: name, now: Math.round(w.current.temperature_2m), text, icon, hi: Math.round(w.daily.temperature_2m_max[0]), lo: Math.round(w.daily.temperature_2m_min[0]) };
  }

  // The town for the weather: the screen's own, else the first one set on a weather tile or top bar part.
  function townFrom(config, own) {
    if (own && own.city) return { city: own.city, fahrenheit: !!own.fahrenheit };
    let found = null;
    const walk = (t) => { if (!found && t && t.type === 'weather' && t.city) found = { city: t.city, fahrenheit: !!t.fahrenheit }; ((t && t.tiles) || []).forEach(walk); };
    for (const p of Object.values((config && config.panels) || {})) {
      (p.tiles || []).forEach(walk);
      for (const part of (p.bar && p.bar.parts) || []) if (!found && part.kind === 'weather' && part.city) found = { city: part.city, fahrenheit: !!part.fahrenheit };
    }
    return found;
  }

  /* ---------- The faces ---------- */

  // Each face: build(root, svg) returns draw(R, readings, settings) => true when it has something to show.
  const tempColour = (t, hot) => (t !== null && t >= hot ? HOT : '');
  const FACES = {
    pc: {
      build(node, svg) {
        // Left half: CPU; right half: GPU. Outer arcs are temperature, inner ones load, both filling upwards.
        const cpuT = gauge(svg, 205, 335, 214, 22), gpuT = gauge(svg, 155, 25, 214, 22);
        const cpuL = gauge(svg, 210, 330, 182, 9), gpuL = gauge(svg, 150, 30, 182, 9);
        const side = (cls, label) => {
          const box = el('div', 'rHalf ' + cls), t = el('b', 'rBig rMid'), l = el('span', 'rSmall');
          box.append(el('span', 'rLabel', label), t, l);
          node.append(box);
          return [t, l];
        };
        const [ct, cl] = side('rLeft', 'CPU'), [gt, gl] = side('rRight', 'GPU');
        node.append(el('i', 'rDivider'));
        return (R, m) => {
          cpuT(m.cpuTemp === null ? null : m.cpuTemp / 100, tempColour(m.cpuTemp, 90)); gpuT(m.gpuTemp === null ? null : m.gpuTemp / 100, tempColour(m.gpuTemp, 85));
          cpuL(m.cpuLoad === null ? null : m.cpuLoad / 100, 'var(--r-load)'); gpuL(m.gpuLoad === null ? null : m.gpuLoad / 100, 'var(--r-load)');
          setText(ct, round(m.cpuTemp) + '°'); setText(gt, round(m.gpuTemp) + '°');
          setText(cl, round(m.cpuLoad) + '% load'); setText(gl, round(m.gpuLoad) + '% load');
          return m.cpuTemp !== null || m.gpuTemp !== null || m.cpuLoad !== null || m.gpuLoad !== null;
        };
      }
    },
    cpu: { build: (node, svg) => single(node, svg, 'CPU', 'cpuTemp', 'cpuLoad', 90) },
    gpu: { build: (node, svg) => single(node, svg, 'GPU', 'gpuTemp', 'gpuLoad', 85) },
    cooler: {
      build(node, svg) {
        // Liquid temperature from 20 to 50 °C round the ring; pump and fan speeds under it.
        const ring = gauge(svg, 225, 495, 214, 22);
        const box = el('div', 'rCentre'), t = el('b', 'rHuge'), pump = el('span', 'rLine'), fans = el('span', 'rLine');
        box.append(el('span', 'rLabel', 'LIQUID'), t, pump, fans);
        node.append(box);
        return (R, m) => {
          ring(m.liquid === null ? null : (m.liquid - 20) / 30, tempColour(m.liquid, 45));
          setText(t, m.liquid === null ? '--°' : m.liquid.toFixed(1) + '°');
          setText(pump, 'Pump ' + grouped(m.pump) + ' rpm');
          setText(fans, (m.fanCount > 1 ? 'Fans ' : 'Fan ') + grouped(m.fans) + ' rpm');
          pump.hidden = m.pump === null; fans.hidden = m.fans === null;
          return m.liquid !== null || m.pump !== null;
        };
      }
    },
    clock: {
      build(node, svg) {
        // Sixty marks round the edge, lit up to the current second; every fifth is longer.
        const ticks = [];
        for (let i = 0; i < 60; i++) {
          const long = i % 5 === 0, [x0, y0] = at(i * 6, long ? 200 : 208), [x1, y1] = at(i * 6, 222);
          const tick = svgEl('line', { x1: x0.toFixed(1), y1: y0.toFixed(1), x2: x1.toFixed(1), y2: y1.toFixed(1), class: 'rTick' + (long ? ' rLong' : '') });
          svg.append(tick);
          ticks.push(tick);
        }
        const box = el('div', 'rCentre'), time = el('b', 'rTime'), ampm = el('span', 'rSmall'), day = el('span', 'rLine'), date = el('span', 'rLine rDim');
        box.append(day, time, ampm, date);
        node.append(box);
        let lit = -1;
        return (R, m, s) => {
          const now = new Date(), sec = now.getSeconds();
          if (sec !== lit) { ticks.forEach((t, i) => t.classList.toggle('rOn', i <= sec)); lit = sec; }
          const h12 = !!s.hour12;
          let hours = now.getHours();
          if (h12) hours = hours % 12 || 12;
          setText(time, (h12 ? hours : String(hours).padStart(2, '0')) + ':' + String(now.getMinutes()).padStart(2, '0'));
          setText(ampm, now.getHours() < 12 ? 'AM' : 'PM'); ampm.hidden = !h12;
          setText(day, now.toLocaleDateString([], { weekday: 'long' }));
          setText(date, now.toLocaleDateString([], { day: 'numeric', month: 'long' }));
          return true;
        };
      }
    },
    music: {
      build(node, svg) {
        // Round cover with the song's progress round it; title and artist below, where the circle is still wide.
        const cx = MID, cy = 196, r = 158;
        const ring = (cls, w) => svgEl('circle', { cx, cy, r, class: cls, 'stroke-width': w, fill: 'none' });
        const track = ring('rTrack', 6), value = ring('rValue', 6);
        value.setAttribute('pathLength', 100);
        value.setAttribute('transform', 'rotate(-90 ' + cx + ' ' + cy + ')');
        svg.append(track, value);
        const art = el('div', 'rArt'), img = el('img'), note = el('span', 'rNote', '♪');
        img.alt = '';
        img.referrerPolicy = 'no-referrer'; // Google's image servers refuse localhost (see h() in core.js)
        img.onerror = () => { img.style.visibility = 'hidden'; };
        img.onload = () => { img.style.visibility = ''; };
        art.append(note, img);
        const title = el('b', 'rTitle'), artist = el('span', 'rArtist');
        node.append(art, title, artist);
        let artFor = '';
        return (R, m, s) => {
          const service = s.from === 'ytm' ? 'ytm' : s.from === 'spotify' ? 'spotify' : 'media';
          const p = R.data[service] && !R.data[service].error ? R.data[service] : {};
          const playing = !!p.title;
          setText(title, p.title || 'Nothing playing'); setText(artist, p.artist || '');
          const length = num(p.length) || num(p.duration) || 0;
          let position = num(p.position) || 0;
          if (p.playing && R.dataAt) position += (Date.now() - R.dataAt) / 1000; // between updates
          const f = length > 0 ? clamp01(position / length) : 0;
          setAttr(value, 'stroke-dasharray', (f * 100).toFixed(1) + ' 100');
          setAttr(value, 'visibility', f > 0.004 ? 'visible' : 'hidden');
          // YouTube Music sends an address; Windows' players and Spotify send a key, and the picture is asked for once.
          const key = service + '|' + (p.art || '');
          if (key !== artFor) {
            artFor = key;
            if (!p.art) img.removeAttribute('src');
            else if (service === 'ytm' || /^(https?:|data:)/.test(p.art)) img.src = p.art;
            else R.art(service).then((src) => {
              if (artFor !== key) return;
              if (src) { img.src = src; return; }
              img.removeAttribute('src');
              setTimeout(() => { if (artFor === key) artFor = ''; }, 10000); // no cover yet: ask again in a while
            });
          }
          return playing;
        };
      }
    },
    weather: {
      build(node) {
        const box = el('div', 'rCentre'), icon = el('span', 'rSky'), temp = el('b', 'rHuge'), text = el('span', 'rLine'), range = el('span', 'rLine rDim');
        box.append(icon, temp, text, range);
        node.append(box);
        return (R, m, s) => {
          const town = townFrom(R.config, s), w = town && weather(town.city, town.fahrenheit);
          if (!w || w.now === undefined) {
            setText(icon, ''); setText(temp, '--°');
            setText(text, !town ? 'Set a town in the editor' : w && w.error ? w.error : 'Loading'); setText(range, '');
            return false;
          }
          setText(icon, w.icon); setText(temp, w.now + '°');
          setText(text, w.text + ', ' + w.place);
          setText(range, 'High ' + w.hi + '°  Low ' + w.lo + '°');
          return true;
        };
      }
    }
  };

  function single(node, svg, label, tempKey, loadKey, hot) {
    const temp = gauge(svg, 225, 495, 214, 22), load = gauge(svg, 230, 490, 182, 9);
    const box = el('div', 'rCentre'), t = el('b', 'rHuge'), l = el('span', 'rLine');
    box.append(el('span', 'rLabel', label), t, l);
    node.append(box);
    return (R, m) => {
      temp(m[tempKey] === null ? null : m[tempKey] / 100, tempColour(m[tempKey], hot));
      load(m[loadKey] === null ? null : m[loadKey] / 100, 'var(--r-load)');
      setText(t, round(m[tempKey]) + '°'); setText(l, round(m[loadKey]) + '% load');
      return m[tempKey] !== null || m[loadKey] !== null;
    };
  }

  /* ---------- The view ---------- */

  const STYLE = `
    html[data-round], html[data-round] body { margin: 0; height: 100%; background: #000; overflow: hidden; }
    #round { position: fixed; inset: 0; }
    .rCalm .rFace { transition: none; }
    .rStage { position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px; transform-origin: 0 0; overflow: hidden;
      font-family: var(--r-font), "Segoe UI", sans-serif; color: var(--r-text); font-variant-numeric: tabular-nums; }
    .rDisc { position: absolute; inset: 0; border-radius: 50%; background: var(--r-bg); }
    .rFace { position: absolute; inset: 0; opacity: 1; transition: opacity .4s; }
    .rFace.rHidden { opacity: 0; }
    .rFace svg { position: absolute; inset: 0; width: 100%; height: 100%; }
    .rTrack { fill: none; stroke: var(--r-tile); stroke-linecap: round; }
    .rValue { fill: none; stroke: var(--r-accent); stroke-linecap: round; }
    .rTick { stroke: var(--r-tile); stroke-width: 4; stroke-linecap: round; }
    .rTick.rLong { stroke-width: 6; }
    .rTick.rOn { stroke: var(--r-accent); }
    .rCentre { position: absolute; left: 70px; right: 70px; top: 0; bottom: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
    .rCentre > *, .rHalf > * { max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .rLabel { font-size: 26px; font-weight: 700; letter-spacing: .14em; opacity: .7; }
    .rHuge { font-size: 132px; font-weight: 600; line-height: 1.02; letter-spacing: -.02em; }
    .rBig { font-size: 84px; font-weight: 600; line-height: 1.05; letter-spacing: -.02em; }
    .rTime { font-size: 128px; font-weight: 600; line-height: 1.02; letter-spacing: -.02em; }
    .rLine { font-size: 28px; font-weight: 600; line-height: 1.35; }
    .rSmall { font-size: 30px; font-weight: 600; opacity: .8; }
    .rDim { opacity: .65; font-weight: 500; }
    .rHalf { position: absolute; top: 120px; height: 240px; width: 150px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
    .rLeft { left: 82px; } .rRight { right: 82px; }
    .rDivider { position: absolute; left: 239px; top: 150px; width: 2px; height: 180px; background: var(--r-tile); }
    .rArt { position: absolute; left: ${MID - 146}px; top: ${196 - 146}px; width: 292px; height: 292px; border-radius: 50%; overflow: hidden; background: var(--r-tile);
      display: flex; align-items: center; justify-content: center; }
    .rArt img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .rArt img:not([src]) { display: none; }
    .rNote { font-size: 120px; opacity: .5; }
    .rTitle, .rArtist { position: absolute; left: 80px; right: 80px; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .rTitle { top: 366px; font-size: 30px; font-weight: 700; left: 62px; right: 62px; }
    .rArtist { top: 406px; font-size: 24px; font-weight: 500; opacity: .7; left: 110px; right: 110px; }
    .rSky { font-size: 76px; line-height: 1; height: 80px; }
    .rDots { position: absolute; left: 0; right: 0; top: 446px; display: flex; justify-content: center; gap: 10px; }
    .rDots i { width: 9px; height: 9px; border-radius: 50%; background: var(--r-tile); }
    .rDots i.rOn { background: var(--r-accent); }
    .rNotice { position: absolute; left: 80px; right: 80px; top: 0; bottom: 0; display: flex; align-items: center; justify-content: center; text-align: center; font-size: 28px; font-weight: 600; line-height: 1.35; }
    .rNotice[hidden] { display: none; }
  `;

  // Draws a screen's layout into host. data() gives { data, sensors, config, dataAt, art(service) } on each tick.
  // Returns { tick(), stop() }. Used by the round screen itself and by the editor's preview.
  function mount(host, source) {
    if (!document.getElementById('rStyle')) { const s = el('style'); s.id = 'rStyle'; s.textContent = STYLE; document.head.append(s); }
    const stage = el('div', 'rStage'), disc = el('div', 'rDisc'), dots = el('div', 'rDots'), notice = el('div', 'rNotice');
    stage.append(disc);
    host.append(stage);
    const faces = {};
    let order = [], current = '', shownAt = 0, key = '', last = null;
    const settings = () => Object.assign({}, DEFAULTS, source().own || {});

    const face = (name) => {
      if (faces[name]) return faces[name];
      const node = el('div', 'rFace rHidden'), svg = svgEl('svg', { viewBox: '0 0 ' + SIZE + ' ' + SIZE });
      node.append(svg);
      stage.insertBefore(node, dots);
      return (faces[name] = { node, draw: FACES[name].build(node, svg) });
    };
    stage.append(dots, notice);

    function colours(R) {
      const t = Object.assign({}, SLATE, (R.config && R.config.theme) || {});
      const vars = { bg: t.bg, tile: t.tile, text: t.text, accent: t.accent, load: faint(t.text), font: '"' + t.font + '"' };
      for (const k in vars) if (stage.style.getPropertyValue('--r-' + k) !== vars[k]) stage.style.setProperty('--r-' + k, vars[k]);
      stage.classList.toggle('rCalm', !!t.calm);
    }

    function fit() {
      const w = host.clientWidth || window.innerWidth, h = host.clientHeight || window.innerHeight;
      const k = Math.min(w, h) / SIZE;
      stage.style.transform = 'translate(' + ((w - SIZE * k) / 2) + 'px,' + ((h - SIZE * k) / 2) + 'px) scale(' + k + ')';
    }

    function tick() {
      const R = source(), s = settings();
      colours(R);
      fit();
      setText(notice, R.problem || '');
      notice.hidden = !R.problem;
      const wanted = s.layout === 'carousel' ? (s.show && s.show.length ? s.show : DEFAULTS.show).filter((n) => FACES[n]) : [FACES[s.layout] ? s.layout : 'pc'];
      if (wanted.join() !== key) { key = wanted.join(); order = wanted; current = ''; }
      const m = readings(R);
      // Every face in the rotation is drawn (cheaply, text and two arcs), so the carousel knows which have something.
      const ready = order.filter((n) => face(n).draw(R, m, s));
      const pool = ready.length ? ready : order.slice(0, 1);
      const every = Math.max(3, Number(s.every) || DEFAULTS.every) * 1000;
      if (!pool.includes(current)) { current = pool[0]; shownAt = Date.now(); }
      else if (order.length > 1 && Date.now() - shownAt >= every) { current = pool[(pool.indexOf(current) + 1) % pool.length]; shownAt = Date.now(); }
      if (R.problem) current = '';
      for (const n in faces) faces[n].node.classList.toggle('rHidden', n !== current);
      // Dots for a carousel: one per face that has something to show.
      const dotsKey = order.length > 1 && !R.problem ? pool.join() + '|' + current : '';
      if (dotsKey !== last) {
        last = dotsKey;
        dots.replaceChildren(...(dotsKey ? pool.map((n) => el('i', n === current ? 'rOn' : '')) : []));
      }
    }
    return { tick, fit, stop() { stage.remove(); } };
  }

  /* ---------- The round screen itself: connection, iCUE settings and sensors ---------- */

  function screen(demo) {
    const R = { data: {}, sensors: {}, config: null, rev: -1, problem: '', dataAt: 0, name: 'main', own: null };
    const key = () => window.CC_KEY || localStorage.getItem('cc-key') || '';
    async function api(path, body) {
      const r = await fetch(API + '/' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'X-Key': key(), 'Content-Type': 'application/json' } : { 'X-Key': key() }, body: body ? JSON.stringify(body) : undefined });
      const data = await r.json();
      if (!r.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: r.status });
      return data;
    }
    const covers = {};
    R.art = (service) => {
      const k = service + '|' + ((R.data[service] && R.data[service].art) || '');
      if (!covers[k]) {
        for (const old in covers) if (old.startsWith(service + '|')) delete covers[old];
        covers[k] = api('do', { service, action: 'art', args: {} }).then((x) => (x && x.result) || '', () => '')
          .then((src) => { if (!src) delete covers[k]; return src; }); // no cover: not kept, so it is asked for again
      }
      return covers[k];
    };
    const own = () => (R.config && R.config.rounds && R.config.rounds[R.name]) || null;
    // Only the companion's services the chosen faces read, so the rest of the PC can rest.
    function wants() {
      const s = Object.assign({}, DEFAULTS, own() || {});
      const faces = s.layout === 'carousel' ? s.show || DEFAULTS.show : [s.layout];
      const list = [];
      if (faces.some((f) => f === 'pc' || f === 'cpu' || f === 'gpu' || f === 'cooler')) list.push('system', 'hardware');
      if (faces.includes('music')) list.push(s.from === 'ytm' ? 'ytm' : s.from === 'spotify' ? 'spotify' : 'media');
      return list.length ? list.join(',') : 'system';
    }

    let busy = false, failures = 0;
    async function poll() {
      if (busy) return;
      busy = true;
      try {
        const data = await api('state?want=' + encodeURIComponent(wants()));
        R.data = data; R.dataAt = Date.now();
        if (data.rev !== R.rev) { const c = await api('config'); R.config = c.config; R.rev = c.rev; }
        R.problem = ''; failures = 0;
      } catch (e) {
        // A moment without the companion (a restart, an update) keeps the last face; only a lasting one shows why.
        if (e.status !== 401 && ++failures < 5 && R.config) { busy = false; return; }
        R.problem = e.status === 401 ? 'This screen is not paired. Add the widget file from the Control Center folder on your PC in iCUE.'
          : e instanceof TypeError ? 'Start Xeneon Control Center on your PC. This screen reconnects by itself.' : e.message;
      }
      busy = false;
    }

    // iCUE's sensors plugin, when iCUE runs this widget: the cooler's own liquid, pump and fan readings come from it.
    function connectSensors() {
      const plugin = window.plugins && window.plugins.Sensorsdataprovider;
      if (!plugin || R.sensorPlugin) return;
      R.sensorPlugin = plugin;
      const waiting = {};
      let next = 1;
      plugin.asyncResponse.connect((id, value) => { if (waiting[id]) { waiting[id](value); delete waiting[id]; } });
      const ask = (method, ...args) => new Promise((resolve) => {
        const id = next++;
        waiting[id] = resolve;
        setTimeout(() => { if (waiting[id]) { delete waiting[id]; resolve(''); } }, 5000);
        plugin[method](id, ...args);
      });
      const add = async (id) => {
        const [name, device, unit, value] = await Promise.all(['getSensorName', 'getSensorDeviceName', 'getSensorUnits', 'getSensorValue'].map((m) => ask(m, id)));
        R.sensors[id] = { id: 'icue:' + id, name: (device ? device + ' ' : '') + name, unit, value: parseFloat(value) };
      };
      ask('getAllSensorIds').then((ids) => Array.from(ids || []).forEach(add));
      plugin.sensorAdded.connect(add);
      plugin.sensorRemoved.connect((id) => { delete R.sensors[id]; });
      plugin.sensorValueChanged.connect((id, value) => { if (R.sensors[id]) R.sensors[id].value = parseFloat(value); });
      plugin.sensorUnitsChanged.connect((id, unit) => { if (R.sensors[id]) R.sensors[id].unit = unit; });
      // The companion gets iCUE's readings as from the panel in iCUE (core.js), so the keyboard's cooler add-in and the
      // editor have the liquid and pump readings even when the Edge runs without iCUE.
      setInterval(() => {
        const list = Object.values(R.sensors);
        if (list.length && !R.problem) api('do', { service: 'sensors', action: 'push', args: { list } }).catch(() => {});
      }, 3000);
    }
    const readName = () => {
      const q = new URLSearchParams(location.search).get('panel');
      R.name = q || (typeof panelName !== 'undefined' && panelName ? String(panelName) : 'main'); // eslint-disable-line no-undef
      connectSensors();
    };
    window.icueEvents = { onICUEInitialized: readName, onDataUpdated: readName };
    window.pluginSensorsdataproviderEvents = { onInitialized: connectSensors };
    if (typeof pluginSensorsdataprovider_initialized !== 'undefined' && pluginSensorsdataprovider_initialized) connectSensors(); // eslint-disable-line no-undef

    document.documentElement.dataset.round = '';
    document.body.replaceChildren();
    const host = el('div');
    host.id = 'round';
    document.body.append(host);
    const view = mount(host, () => (demo ? demoData(demo) : Object.assign(R, { own: own() })));
    window.addEventListener('resize', view.fit);
    readName();
    if (demo) { view.tick(); setInterval(view.tick, 1000); return; }
    const beat = () => { poll().then(view.tick, view.tick); };
    beat();
    setInterval(beat, 1000);
  }

  /* ---------- Made-up readings for trying the faces offline (?round=demo) ---------- */

  function demoData(q) {
    const p = new URLSearchParams(location.search), t = Date.now() / 1000;
    const wave = (base, span, speed) => base + span * Math.sin(t * speed);
    const theme = {};
    for (const k of ['bg', 'tile', 'text', 'accent']) if (p.get(k)) theme[k] = '#' + p.get(k);
    const show = p.get('show');
    const art = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff7a45"/><stop offset=".5" stop-color="#b03a8c"/><stop offset="1" stop-color="#1d2b64"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="150" cy="150" r="70" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="10"/><circle cx="150" cy="150" r="16" fill="#fff" fill-opacity=".8"/></svg>');
    const data = {
      system: { metrics: [{ id: 'cpu', name: 'CPU load', value: Number(p.get('cpuload') || wave(38, 6, 0.3)), unit: '%' }] },
      hardware: { list: [{ id: 'hw:cpu', name: 'CPU Package', value: Number(p.get('cputemp') || wave(62, 2, 0.2)), unit: '°C' },
        { id: 'nv:0:temp', name: 'GPU temperature', value: Number(p.get('gputemp') || 57), unit: '°C' }, { id: 'nv:0:load', name: 'GPU load', value: Number(p.get('gpuload') || 91), unit: '%' }] },
      sensors: [{ id: 'icue:1', name: 'Cooler Liquid Temperature', value: 31.4, unit: '°C' }, { id: 'icue:2', name: 'Cooler Pump', value: 2480, unit: 'RPM' },
        { id: 'icue:3', name: 'Cooler Fan 1', value: 1110, unit: 'RPM' }, { id: 'icue:4', name: 'Cooler Fan 2', value: 1130, unit: 'RPM' }],
      media: p.has('nomusic') ? {} : { title: 'Northern Lights Over the Harbour', artist: 'The Quiet Static', playing: true, position: 96, length: 241, art: p.has('noart') ? '' : art }
    };
    forecasts['Demo townC'] = { next: Infinity, place: 'Riverside', now: 7, text: 'Partly cloudy', icon: '⛅', hi: 9, lo: 3 };
    return {
      data, sensors: {}, dataAt: Date.now(), problem: p.get('problem') || '',
      config: { theme, panels: {}, rounds: {} },
      own: { layout: q === 'demo' ? (p.get('layout') || 'carousel') : 'carousel', show: show ? show.split(',') : DEFAULTS.show, every: Number(p.get('every') || 10), city: 'Demo town', hour12: p.has('h12'), from: 'windows' },
      art: () => Promise.resolve('')
    };
  }

  /* ---------- The desktop editor: Panels > Round cooler screens ---------- */

  // Drawer rows for the editor (editor.js calls this inside openPanels). Uses the editor's own helpers.
  function editorSection() {
    /* global S, h, field, section, commit, drawer */
    const rounds = S.config.rounds = S.config.rounds || {};
    const names = Object.keys(rounds);
    if (!S.roundName || !rounds[S.roundName]) S.roundName = names[0] || '';
    const out = [section('Round cooler screens', 'For the round LCD on a Corsair cooler (Elite LCD, Nautilus, Titan with LCD). These screens show pictures only, so choose what they show here. In iCUE, add the Control Center widget to the cooler\'s screen and set its Panel Name to the name below.')];
    out.push(h('div.field.wide', null, h('span', null, 'Screens'), h('div.chips', null,
      names.map((n) => h('button' + (n === S.roundName ? '.on' : ''), { onclick: () => { S.roundName = n; drawer(); } }, n)),
      h('button', { onclick: () => {
        const name = (prompt('The Panel Name you gave the widget on the cooler in iCUE (main unless you changed it)', names.length ? '' : 'main') || '').trim();
        if (!name || rounds[name]) return;
        rounds[name] = { layout: DEFAULTS.layout, show: DEFAULTS.show.slice(), every: DEFAULTS.every };
        S.roundName = name;
        commit(); drawer();
      } }, 'Add a cooler screen'))));
    const r = rounds[S.roundName];
    if (!r) return out;
    const done = () => { commit(); };
    out.push(
      field(r, ['layout', 'Shows', 'select', () => [['carousel', 'A carousel of the faces below']].concat(LAYOUTS)], done),
      field(r, ['show', 'In the carousel', 'checks', () => LAYOUTS, (x) => x.layout === 'carousel'], done),
      field(r, ['every', 'Next face every', 'select', () => [5, 8, 10, 15, 20, 30, 60].map((n) => [n, n + ' seconds']), (x) => x.layout === 'carousel'], () => { r.every = Number(r.every); done(); }),
      field(r, ['from', 'Music from', 'select', () => [['windows', 'Anything playing in Windows'], ['ytm', 'YouTube Music'], ['spotify', 'Spotify']]], done),
      field(r, ['city', 'Town for the weather (empty: the one on your weather tile)', 'text'], done),
      field(r, ['fahrenheit', 'Fahrenheit', 'check'], done),
      field(r, ['hour12', '12-hour clock', 'check'], done));
    // A live preview, drawn the same way as on the cooler, from the editor's own readings.
    const box = h('div.roundPreview', { style: { position: 'relative', width: '240px', height: '240px', borderRadius: '50%', overflow: 'hidden', background: '#000', margin: '6px 0' } });
    // Covers from Windows' players and Spotify through the panel's own cache (idle.js), when it is loaded.
    const art = (service) => (typeof coverArt === 'function' ? coverArt(service, ((S.data || {})[service] || {}).art) : Promise.resolve('')); // eslint-disable-line no-undef
    const view = mount(box, () => ({ data: S.data || {}, sensors: {}, config: S.config, dataAt: Date.now(), own: r, problem: '', art }));
    const timer = setInterval(() => { if (!box.isConnected) return clearInterval(timer); view.tick(); }, 1000);
    requestAnimationFrame(() => view.tick());
    out.push(h('div.field.wide', null, h('span', null, 'Preview'), box),
      h('div.field.wide', null, h('div.chips', null, h('button', { onclick: () => { delete rounds[S.roundName]; S.roundName = ''; commit(); drawer(); } }, 'Remove this cooler screen'))));
    return out.filter(Boolean);
  }

  window.RoundScreen = { mount, readings, editorSection, LAYOUTS };

  /* ---------- Which view this page is ---------- */

  // index.html loads this file right after key.js. A cooler's LCD is square (480x480, or smaller in iCUE's previews);
  // no slot on the Xeneon Edge is. The companion's own pages (editor, panel without iCUE) are round only with ?round.
  const query = new URLSearchParams(location.search);
  const squareNow = () => location.port !== '47820' && innerWidth > 0 && innerWidth <= 640 && Math.abs(innerWidth / innerHeight - 1) < 0.03;
  let marked = false;
  try {
    marked = sessionStorage.getItem('cc-round') === '1';
    // Marked earlier, but now clearly another shape (moved to a slot on the Edge): the panel again.
    if (marked && innerWidth > 0 && !squareNow()) { sessionStorage.removeItem('cc-round'); marked = false; }
  } catch (e) { /* no storage */ }
  window.ROUND_SCREEN = query.has('round') || squareNow() || (marked && location.port !== '47820');
  if (window.ROUND_SCREEN) {
    // Everything after this in index.html (the panel's scripts and their start) goes into an inert template, so none
    // of it loads or runs here: the screen keeps to this one small script.
    document.write('<template id="panelInert">');
    // The panel's stylesheet (linked in the head, before this) is not needed here either.
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) link.disabled = true;
    document.addEventListener('DOMContentLoaded', () => screen(query.get('round') === 'demo' ? 'demo' : ''));
  } else {
    // In case the page was parsed before iCUE gave it its size: once it turns out square, load again as a round screen.
    const recheck = () => {
      if (!squareNow()) return;
      window.removeEventListener('resize', recheck);
      try { sessionStorage.setItem('cc-round', '1'); } catch (e) { return; }
      location.reload();
    };
    window.addEventListener('load', recheck);
    window.addEventListener('resize', recheck);
  }
})();

// Live Earthquakes (section "Space and Earth"): a dark world map where each earthquake of the last 24 hours pulses as a
// ring, sized by magnitude and coloured by how recent it is; a ticker of the latest, the biggest one, and today's count
// against a normal day. An optional pop-up for a strong one near home (off unless turned on; its sound is off until
// chosen on the Sounds page). The companion reads USGS (service "quakes": companion\Quakes.cs). Needs iss.js first
// (the shared map, home and pop-up helpers).

const quData = (d) => (d || S.data || {}).quakes || null;
const quMin = (t) => (t.minMag === '4.5' ? 4.5 : 2.5);
const quList = (d, t) => { const x = quData(d), from = Date.now() - 86400000; return ((x && x.list) || []).filter((q) => q.t >= from && q.mag >= quMin(t)); };
const quMag = (q) => 'M' + q.mag.toFixed(1);
const quShort = (q) => q.place.replace(/^\d+(\.\d+)? ?km [NSEW]{1,3} of /, '');
const quAge = (ms) => { const hrs = (Date.now() - ms) / 3600000; return hrs < 1 ? 0 : hrs < 6 ? 1 : hrs < 12 ? 2 : 3; };
function quAgo(ms) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 1 ? 'now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago';
}
function quKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180, a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}
const quBiggest = (list) => list.slice().sort((a, b) => b.mag - a.mag || b.t - a.t)[0] || null;

function quSheet(t, chosen) {
  const list = quList(null, t).sort((a, b) => b.t - a.t);
  openSheet('Earthquakes, last 24 hours', async () => {
    if (!list.length) return [{ title: quData() && quData().ready ? 'None of magnitude ' + quMin(t) + ' or more' : 'Reading USGS...', icon: 'globe' }];
    const row = (q) => ({ title: quMag(q) + ' · ' + q.place, icon: q.mag >= 6 ? 'warning' : 'globe', active: chosen && q.id === chosen.id,
      sub: [quAgo(q.t), Math.round(q.depth) + ' km deep', q.tsunami ? 'tsunami message issued' : '', q.felt ? q.felt + ' felt it' : '',
        worldHome() ? Math.round(quKm(worldHome().lat, worldHome().lon, q.lat, q.lon)).toLocaleString() + ' km from ' + worldHome().name : ''].filter(Boolean).join(' · ') });
    return [...(chosen ? [row(chosen), { heading: 'All of them, newest first' }] : []), ...list.slice(0, 60).map(row),
      { heading: 'Source', note: 'USGS Earthquake Hazards Program (public domain). Not an official warning: check your local authorities.' }];
  });
}

TYPES.liveQuakes = {
  fields: [['label', 'Title', 'text'], ['minMag', 'Smallest earthquake shown', 'select', [['', 'Magnitude 2.5'], ['4.5', 'Magnitude 4.5']]],
    ['noTicker', 'Ticker of the latest earthquakes', 'checkOff'],
    ['alert', 'Pop-up for a strong earthquake near you', 'check'],
    ['alertMag', 'From magnitude', 'select', [['', '6.0'], ['4.5', '4.5'], ['5', '5.0'], ['5.5', '5.5'], ['6.5', '6.5'], ['7', '7.0']], (t) => t.alert],
    ['alertKm', 'Within this many km of your location (1000 if empty)', 'number', null, (t) => t.alert]],
  form: (t, body) => body.append(worldHomeField()),
  share: ['label', 'minMag', 'noTicker', 'alert', 'alertMag', 'alertKm'],
  compact: { label: 'Earthquakes', icon: 'globe', when: (s) => s.w <= 4 && s.h <= 2,
    summary: (d, t) => { const b = quBiggest(quList(d, t)); return b ? quMag(b) + ' ' + quShort(b) : ''; } },
  build(t, node, spot) {
    node.classList.add('quTile');
    node.classList.toggle('narrow', spot.w <= 7);
    node.classList.toggle('noTicker', !!t.noTicker || spot.h <= 3);
    const sub = h('span.sub');
    const svg = worldEl('svg', { class: 'wmMap quMap', viewBox: '0 6 360 144', preserveAspectRatio: 'xMidYMid meet' });
    worldDraw(svg);
    const marks = worldEl('g', null, svg);
    const empty = h('p.quEmpty', { hidden: true });
    const legend = h('div.quLegend', null, ...[['1 h', 0], ['6 h', 1], ['12 h', 2], ['24 h', 3]].map(([l, a]) => h('span', null, h('i.quAge' + a), l)));
    const bigLabel = h('span.quLabel'), bigMag = h('b.quBig'), bigPlace = h('span.quPlace'), bigSub = h('span.sub');
    const count = h('b.quCount'), normal = h('span.sub'), fill = h('i'), compare = h('span.sub');
    const track = h('div.quTrack');
    let chosen = null, chosenAt = 0;
    const big = h('button.quCard', { onclick: () => quSheet(t, chosen || quBiggest(quList(null, t))) }, bigLabel, bigMag, bigPlace, bigSub);
    const homeText = h('span');
    const mapBox = h('div.quMapBox', null, svg, legend, empty);
    node.append(h('div.top', null, icon('globe'), h('b', null, t.label || 'Live Earthquakes'), sub,
      h('button.pill.quiet.wmHomeBtn', { onclick: () => worldHomeSheet(), 'aria-label': 'Your location' }, icon('home'), homeText)),
      h('div.quBody', null, mapBox,
        h('div.quSide', null, big, h('button.quCard', { onclick: () => quSheet(t) }, h('span.quLabel', null, 'Past 24 h'),
          h('div.quCountRow', null, count, normal), h('div.quMeter', null, fill, h('s')), compare))),
      h('div.quTicker', null, track));
    // A tap on the map: the nearest quake within a finger's width.
    svg.addEventListener('click', (ev) => {
      const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
      const m = svg.getScreenCTM(), p = pt.matrixTransform(m.inverse());
      let hit = null, best = (24 / m.a) ** 2;
      for (const q of quList(null, t)) { const dd = (q.lon + 180 - p.x) ** 2 + (90 - q.lat - p.y) ** 2; if (dd < best) { best = dd; hit = q; } }
      if (hit) { chosen = chosen && chosen.id === hit.id ? null : hit; chosenAt = Date.now(); draw(S.data); }
    });
    track.addEventListener('click', (ev) => {
      const item = ev.target.closest('.quItem'), q = item && quList(null, t).find((x) => x.id === item.dataset.id);
      if (q) { chosen = q; chosenAt = Date.now(); draw(S.data); }
    });

    let marksKey = '', tickerKey = '', zk = 1;
    const zoom = worldZoom(svg, mapBox, { key: 'qu:' + t.id, base: [0, 6, 360, 144], max: 12, onZoom: (k) => { zk = k; draw(S.data); } });
    zk = zoom.k();
    const draw = (d) => {
      const x = quData(d), list = quList(d, t);
      if (chosen && (Date.now() - chosenAt > 60000 || !list.some((q) => q.id === chosen.id))) chosen = null;
      setText(sub, x && x.ready ? 'Updated ' + new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' · USGS' + (x.error ? ' · ' + x.error : '') : x && x.error ? x.error : 'Reading USGS…');
      // The rings, drawn again only when the quakes, their age colours or the chosen one change, so they keep pulsing.
      const home = worldHome();
      setText(homeText, home ? worldHomeShort(home) : 'Set location');
      const key = list.map((q) => q.id + quAge(q.t)).join('|') + '#' + (chosen ? chosen.id : '') + '#' + zk.toFixed(2) + '#' + (home ? home.lat + ',' + home.lon : '');
      if (key !== marksKey) {
        marksKey = key;
        marks.replaceChildren();
        list.slice().sort((a, b) => quAge(b.t) - quAge(a.t) || b.mag - a.mag).forEach((q, i) => {
          const r = (0.9 + Math.max(0, q.mag - 2.5) * 0.8) / Math.pow(zk, 0.75), cx = q.lon + 180, cy = 90 - q.lat, age = quAge(q.t);
          const ring = worldEl('circle', { cx, cy, r, class: 'quRing quAge' + age }, marks);
          ring.style.animationDelay = (-((i * 0.37) % 3)).toFixed(2) + 's'; // spread out, so they do not all beat together
          worldEl('circle', { cx, cy, r: Math.max(0.6 / zk, r * 0.38), class: 'quDot quAge' + age + (chosen && chosen.id === q.id ? ' chosen' : '') }, marks);
        });
        if (home) {
          worldEl('circle', { cx: home.lon + 180, cy: 90 - home.lat, r: 1.1 / Math.sqrt(zk), class: 'quHome' }, marks);
          // The pop-up's reach, when the pop-up is on.
          if (t.alert) worldEl('circle', { cx: home.lon + 180, cy: 90 - home.lat, r: (Number(t.alertKm) || 1000) / 111, class: 'quReach' }, marks);
        }
      }
      empty.hidden = list.length > 0;
      setText(empty, x && x.ready ? 'No earthquakes of magnitude ' + quMin(t) + ' or more in the last 24 hours.' : x && x.error ? x.error : 'Reading the latest earthquakes…');
      const b = chosen || quBiggest(list);
      setText(bigLabel, chosen ? 'Chosen · tap the map to clear' : 'Biggest in 24 h');
      big.classList.toggle('chosen', !!chosen);
      setText(bigMag, b ? quMag(b) : '-');
      bigMag.className = 'quBig' + (b ? ' quAge' + quAge(b.t) : '');
      setText(bigPlace, b ? b.place : '');
      setText(bigSub, b ? [quAgo(b.t), Math.round(b.depth) + ' km deep', b.tsunami ? 'tsunami message issued' : ''].filter(Boolean).join(' · ') : '');
      // Today against a normal day (the 6 days before the last 24 hours), on a meter that runs to twice normal.
      const usual = x && x.normal ? x.normal[quMin(t) === 4.5 ? 'm45' : 'm25'] : null;
      setText(count, x && x.ready ? String(list.length) : '-');
      setText(normal, usual != null ? 'normal day ' + Math.round(usual) : '');
      fill.style.width = usual ? Math.min(100, (list.length / Math.max(1, usual * 2)) * 100).toFixed(1) + '%' : '0';
      const diff = usual ? Math.round((list.length / usual - 1) * 100) : 0;
      setText(compare, usual == null ? '' : Math.abs(diff) < 10 ? 'About a normal day' : diff > 0 ? diff + '% busier than normal' : -diff + '% quieter than normal');
      count.classList.toggle('busy', diff >= 50);
      // The ticker: the 14 newest, written twice so the loop has no seam; about 40 pixels a second.
      const latest = list.slice().sort((a, b2) => b2.t - a.t).slice(0, 14);
      const tk = latest.map((q) => q.id + quAge(q.t)).join('|');
      track.querySelectorAll('.quItem').forEach((n) => { const q = latest.find((y) => y.id === n.dataset.id); if (q) setText(n.lastChild, quAgo(q.t)); });
      if (tk !== tickerKey && !node.classList.contains('noTicker')) {
        tickerKey = tk;
        track.replaceChildren(...[0, 1].flatMap(() => latest.map((q) => h('button.quItem.quAge' + quAge(q.t), { 'data-id': q.id },
          h('i'), h('b', null, quMag(q)), h('span', null, q.place), h('span.sub', null, quAgo(q.t))))));
        requestAnimationFrame(() => {
          const half = track.scrollWidth / 2;
          track.classList.toggle('still', half <= track.parentNode.clientWidth);
          track.style.setProperty('--dur', Math.max(20, half / 40) + 's');
        });
      }
    };
    // The ages and "x min ago" move on by themselves once a minute.
    let lastTick = 0;
    WORLD_TICKS.add(() => { if (!node.isConnected) return false; if (Date.now() - lastTick > 60000) { lastTick = Date.now(); draw(S.data); } });
    return draw;
  }
};

/* ---------- Pop-up: a strong earthquake near home (off unless turned on) ---------- */

SOUND_KINDS.push(['quakes', 'Earthquakes near you', 'Space and Earth']);
ALERT_NAMES.quakes = 'Earthquake';
const quSeen = worldSeen('cc-quakes-seen');
let quPrimed = false;
function checkQuakes() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const x = quData(), home = worldHome();
  if (!x || !x.ready) return;
  // Nothing pops up for what was already there when this screen started.
  // A quake is marked only once it has popped up (or was already there), so one USGS later rates higher is checked again.
  if (!quPrimed) { quPrimed = true; for (const q of x.list) quSeen.add('q:' + q.id); return; }
  const tiles = worldHolders(['liveQuakes']).filter((t) => t.alert);
  if (!tiles.length || !home) { for (const q of x.list) if (!quSeen.has('q:' + q.id)) quSeen.add('q:' + q.id); return; }
  const hits = [];
  for (const q of x.list) {
    if (quSeen.has('q:' + q.id) || Date.now() - q.t > 2 * 3600000) continue;
    const km = quKm(home.lat, home.lon, q.lat, q.lon);
    const t = tiles.find((x2) => q.mag >= (Number(x2.alertMag) || 6) && km <= (Number(x2.alertKm) || 1000));
    if (t) hits.push({ q, km, t });
  }
  if (!hits.length) return;
  hits.forEach((x2) => quSeen.add('q:' + x2.q.id));
  // One card (a newer one replaces an older one): the strongest, saying how many more there were.
  const { q, km, t } = hits.sort((a, b) => b.q.mag - a.q.mag || b.q.t - a.q.t)[0], more = hits.length - 1;
  {
    worldAlert('quakes', { colour: '#ff3b4f', mark: '🌍', word: 'EARTHQUAKE ' + quMag(q), line: Math.round(km).toLocaleString() + ' km from ' + home.name + ' · ' + quAgo(q.t),
      sub: q.place + ' · ' + Math.round(q.depth) + ' km deep' + (q.tsunami ? ' · tsunami message issued: check your local authorities' : '') + (more ? ' · and ' + more + ' more near you' : '') + ' · USGS',
      sound: 'q:' + q.id, tap: () => quSheet(t, q), ms: 120000 });
  }
}
setInterval(() => { try { if (S.config && S.data) checkQuakes(); } catch (e) { console.error(e); } }, 5000);

/* ---------- Add, top bar ---------- */

CATALOG.push(['Space and Earth', 'Live Earthquakes', 'globe', { type: 'liveQuakes', w: 10, h: 4 }]);

barPart('quakesToday', { label: 'Biggest earthquake today', group: 'Space and Earth', icon: 'globe', cells: 4,
  fields: [['minMag', 'Count earthquakes from', 'select', [['', 'Magnitude 2.5'], ['4.5', 'Magnitude 4.5']]]],
  render(node, part) {
    const text = h('span.bpText'), more = h('span.sub');
    node.append(icon('globe'), text, more);
    return (d) => {
      const list = quList(d, part), b = quBiggest(list);
      node.hidden = !(quData(d) && quData(d).ready);
      if (node.hidden) return;
      setText(text, b ? quMag(b) + ' ' + quShort(b).split(', ').pop() : 'No quakes ' + quMin(part) + '+');
      setText(more, '· ' + list.length + ' in 24 h');
    };
  },
  tap: (part) => quSheet(part) });

// World Watch (section "World"): what is happening around the world on one map, from free public sources. Views:
// Overview (earthquakes, disasters, fires, conflict, protests, severe weather), Conflict, Protests, News, Markets,
// Resources (the largest power plants), Military sites, Sky (aircraft and bright satellites), Sea lanes and Live news
// channels. Marks gather into numbered clusters where they crowd, a timeline runs back over the last 24 hours or 7 days,
// every mark opens its own page, and every country has a page bringing its events, warnings, headlines and markets
// together. Pop-ups for red alerts, watched countries and watch areas (their sounds are off until chosen on the Sounds
// page). The companion reads the sources (service "worldwatch": companion\WorldWatch.cs); earthquakes and the space
// station come from their own services (quakes.js, iss.js, which this file needs first, with worldmap.js and
// worldwatch-data.js). Military sites and power plants are in worldwatch-places.js, loaded only when those views open.

/* ---------- Views, layers and the look of each mark ---------- */

const WW_VIEWS = {
  overview: { name: 'Overview', icon: 'globe' },
  conflict: { name: 'Conflict', icon: 'warning', layers: ['conflict'] },
  protests: { name: 'Protests', icon: 'people', layers: ['protests'] },
  news: { name: 'News', icon: 'file', layers: ['news'] },
  markets: { name: 'Markets', icon: 'gauge', noMap: true },
  resources: { name: 'Resources', icon: 'bolt', layers: ['resources'] },
  military: { name: 'Military sites', icon: 'shield', layers: ['military'] },
  sky: { name: 'Sky', icon: 'star', layers: ['aircraft', 'sats'] },
  sea: { name: 'Sea lanes', icon: 'pin', layers: ['sea'] },
  live: { name: 'Live news channels', icon: 'video', noMap: true }
};
// name, colour, shape (circle, ring, triangle, diamond, square, cross, bar)
const WW_LAYERS = {
  quakes: ['Earthquakes', '#ff5a4f', 'ring'], natural: ['Disasters', '#ff9f1c', 'triangle'], fires: ['Fires', '#ff6b2c', 'diamond'],
  conflict: ['Conflict', '#e5383b', 'cross'], protests: ['Protests', '#ffd23f', 'ring'], weather: ['Severe weather', '#4cc3ff', 'bar'],
  news: ['Headlines', '#b388ff', 'circle'], resources: ['Power plants', '#7bd88f', 'square'], military: ['Military sites', '#9aa7b8', 'triangle'],
  aircraft: ['Aircraft', '#4cc3ff', 'square'], sats: ['Satellites', '#d8e1ff', 'circle'], sea: ['Sea lanes', '#38d6c4', 'diamond']
};
const WW_OVERVIEW = ['quakes', 'natural', 'fires', 'conflict', 'protests', 'weather'];
const WW_REGIONS = {
  europe: ['Europe', 35, -12, 62, 32], mideast: ['Middle East', 12, 30, 42, 63], eastasia: ['East Asia', 18, 100, 46, 146],
  southasia: ['South Asia', 5, 65, 36, 97], namerica: ['North America', 24, -125, 50, -66], africa: ['Africa', -35, -18, 37, 52],
  samerica: ['South America', -40, -82, 12, -34], oceania: ['Australia and NZ', -47, 110, -10, 180]
};
const WW_FEEDS = [['bbc', 'BBC News'], ['aljazeera', 'Al Jazeera'], ['dw', 'DW'], ['france24', 'France 24'], ['un', 'UN News'], ['npr', 'NPR'],
  ['sky', 'Sky News'], ['guardian', 'The Guardian'], ['cbc', 'CBC'], ['abc', 'ABC News (Australia)']];
const WW_LIVE = [
  ['youtube', 'UCNye-wNBqNL5ZzHSJj3l8Bg', 'Al Jazeera English'], ['youtube', 'UCknLrEdhRCp1aegoMqRaCZg', 'DW News'],
  ['youtube', 'UCQfwfsi5VrQ8yKZ-UWmAEFg', 'FRANCE 24 English'], ['youtube', 'UCoMdktPbSTixAyNGwb-UYkQ', 'Sky News'],
  ['youtube', 'UCSrZ3UV4jOidv8ppoVuvW9Q', 'Euronews'], ['youtube', 'UC7fWeaHhqgM4Ry-RMpM2YYw', 'TRT World'],
  ['youtube', 'UCSPEjw8F2nQDtmUKPFNF7_A', 'NHK WORLD-JAPAN'], ['youtube', 'UC83jt4dlz1Gjl58fzQrrKZg', 'CNA'],
  ['youtube', 'UC_gUM8rL-Lrg6O3adPW9K1g', 'WION'], ['youtube', 'UCBi2mrWuNuyYy4gbM6fU18Q', 'ABC News Live'],
  ['youtube', 'UCeY0bbntWzzVIaj2z3QigXg', 'NBC News NOW'], ['youtube', 'UCJg9wBPyKMNA5sRDnvzmkdg', 'LiveNOW from FOX'],
  ['youtube', 'UCIALMKvObZNtJ6AmdCLP7Lg', 'Bloomberg Television'], ['youtube', 'UCLA_DiR1FfKNvjuUpBHmylQ', 'NASA']];
const WW_CHOKEPOINTS = [
  ['suez', 'Suez Canal', 32.35, 30.6, 'Links the Mediterranean and the Red Sea'],
  ['bab', 'Bab-el-Mandeb', 43.4, 12.6, 'The Red Sea\u2019s southern entrance, between Yemen and Djibouti'],
  ['hormuz', 'Strait of Hormuz', 56.4, 26.6, 'The Gulf\u2019s only sea route to the open ocean'],
  ['malacca', 'Strait of Malacca', 100.5, 3.2, 'Between Malaysia and Sumatra, the shortest route from the Indian Ocean to the Pacific'],
  ['panama', 'Panama Canal', -79.7, 9.1, 'Links the Atlantic and the Pacific'],
  ['bosporus', 'Bosporus', 29.05, 41.1, 'The Black Sea\u2019s route to the Mediterranean'],
  ['gibraltar', 'Strait of Gibraltar', -5.6, 35.95, 'The Mediterranean\u2019s western entrance'],
  ['dover', 'Strait of Dover', 1.45, 51.0, 'One of the busiest shipping lanes in the world'],
  ['taiwan', 'Taiwan Strait', 119.5, 24.3, 'Between Taiwan and mainland China'],
  ['goodhope', 'Cape of Good Hope', 18.5, -34.35, 'The long route round Africa when the Red Sea is avoided']];
// The main shipping routes, as [lon, lat] points through open water: a sketch of where most container ships and
// tankers sail (not live ship positions, which need a paid feed). Each: [id, name, colour, points].
const WW_LANES = [
  ['suez', 'Asia to Europe by Suez', '#38d6c4', [[122.5, 30.8], [122, 27], [119.8, 24.4], [116, 21], [111.5, 15], [109.8, 10.5], [106.5, 6.8], [104.6, 1.15], [103.6, 1.05], [102.6, 1.6], [101, 2.6], [98.5, 5.2],
    [95.5, 6], [86, 5.6], [80.5, 5.4], [74, 8], [65, 11.2], [55, 12.8], [47, 12], [43.4, 12.6], [41, 15.5], [38.4, 20], [35.6, 25.6], [33.7, 27.8], [32.6, 29.9],
    [32.35, 31.3], [28, 32.8], [22, 34.3], [17, 35.5], [14.2, 36.3], [11.3, 37.4], [8, 37.8], [3, 37.3], [-1, 36.3], [-5.6, 35.95], [-9.6, 36.6], [-10, 39.5],
    [-9.8, 43.4], [-6, 47.8], [-2, 49.9], [1.45, 51], [3.6, 51.9]]],
  ['pacific', 'Across the Pacific', '#4cc3ff', [[122.5, 30.8], [127, 31.3], [131.5, 31], [136, 33.2], [141, 34.6], [150, 38], [165, 44], [180, 47], [-165, 48],
    [-150, 46.5], [-135, 41.5], [-124.5, 36], [-118.3, 33.6]]],
  ['atlantic', 'Across the Atlantic', '#7aa2ff', [[3.6, 51.9], [1.45, 51], [-5, 49.6], [-20, 48], [-40, 45], [-60, 41.5], [-73.8, 40.4]]],
  ['panama', 'Panama Canal route', '#ffd23f', [[-73.8, 40.4], [-74, 35], [-75.5, 27], [-74, 20.3], [-76, 15.5], [-79.8, 9.5], [-79.5, 8.7], [-79.6, 7.2], [-82, 6.3], [-90, 10.5],
    [-104, 17.5], [-112, 23.3], [-117.4, 31.5], [-118.3, 33.6]]],
  ['cape', 'Round Africa by the Cape', '#ff9f1c', [[80.5, 5.4], [73, -2], [60, -15], [50, -28], [40, -33.5], [30, -35.8], [18.5, -35.4], [12, -30], [5, -15],
    [-5, -1], [-12, 3.8], [-18.5, 11], [-19.5, 22], [-15, 30], [-10.5, 35.5], [-9.6, 36.6]]],
  ['gulf', 'Gulf oil', '#ff6b6b', [[50.3, 26.8], [52.5, 26.3], [54.6, 25.9], [55.9, 26.35], [56.6, 26.55], [57.3, 25.4], [59.3, 23.5], [62, 20], [65, 11.2]]],
  ['gulfeast', 'Gulf to East Asia', '#ff6b6b', [[62, 20], [70, 13], [77, 6.2], [80.5, 5.4]]],
  ['blacksea', 'Black Sea', '#b388ff', [[37.8, 44.6], [33, 43.4], [29.1, 41.3], [26.4, 40.1], [25, 38.6], [24.2, 36.4], [22, 34.3]]],
  ['brazil', 'South America to Europe', '#7bd88f', [[-46.3, -24.1], [-44, -24.6], [-40.5, -22.8], [-38.3, -18], [-37.4, -13], [-33.8, -7], [-30, 1], [-25, 11], [-19.5, 22]]],
  ['australia', 'Asia to Australia', '#9fd8ff', [[104.6, 1.15], [107.5, -2.5], [112, -5.4], [115.85, -7.6], [115.85, -9.3], [117.5, -12], [112.5, -20], [111.8, -26], [114.8, -31.8]]]];
const WW_CREDITS = [
  ['USGS Earthquake Hazards Program', 'earthquakes (public domain)'], ['GDACS', 'disaster alerts (European Commission JRC and UN OCHA)'],
  ['NASA EONET', 'natural events'], ['NASA FIRMS', 'fire hot spots (your own key)'], ['WMO Severe Weather Information Centre', 'warnings from national weather services'],
  ['The GDELT Project', 'conflict and protest reports coded from world news'], ['The outlets\u2019 own RSS feeds', 'headlines (titles and links only)'],
  ['European Central Bank', 'euro reference rates'], ['Kraken', 'bitcoin and ether'], ['FRED, St. Louis Fed', 'indexes, oil and yields (your own key)'],
  ['Finnhub', 'fund quotes (your own key)'], ['The OpenSky Network', 'aircraft counts'], ['CelesTrak', 'satellite orbits'],
  ['WRI Global Power Plant Database', 'power plants (CC BY 4.0)'], ['Wikidata', 'military sites (CC0)'], ['Natural Earth', 'the map (public domain)']];
// The currency each country uses, for its page (the ECB's reference rates; the euro area shows the euro against the dollar).
const WW_CURRENCY = { us: 'USD', gb: 'GBP', jp: 'JPY', ch: 'CHF', cn: 'CNY', au: 'AUD', ca: 'CAD', se: 'SEK', no: 'NOK', dk: 'DKK', pl: 'PLN', cz: 'CZK',
  hu: 'HUF', ro: 'RON', tr: 'TRY', in: 'INR', br: 'BRL', mx: 'MXN', za: 'ZAR', kr: 'KRW', id: 'IDR', sg: 'SGD', hk: 'HKD', nz: 'NZD', il: 'ILS', th: 'THB',
  my: 'MYR', ph: 'PHP', is: 'ISK', bg: 'BGN' };
const WW_EURO = new Set(['at', 'be', 'hr', 'cy', 'ee', 'fi', 'fr', 'de', 'gr', 'ie', 'it', 'lv', 'lt', 'lu', 'mt', 'nl', 'pt', 'sk', 'si', 'es', 'xk', 'me']);

const wwD = (d) => (d || S.data || {}).worldwatch || null;
const wwView = (t) => (WW_VIEWS[t.view] ? t.view : 'overview');
const wwRange = (t) => (t.range === '7d' ? 7 * 86400000 : 86400000);
const wwRegion = (t) => (WW_REGIONS[t.region] ? t.region : 'europe');
// The layers a tile shows: Overview's switches (protests off unless turned on), or the view's own.
function wwLayers(t) {
  const v = wwView(t);
  if (WW_VIEWS[v].layers) return WW_VIEWS[v].layers;
  return WW_OVERVIEW.filter((l) => (l === 'protests' ? !!t.protests : !t['no' + l[0].toUpperCase() + l.slice(1)]));
}
function wwAgo(ms) {
  if (!ms) return '';
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 48 * 60 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
}
// One formatter each (making one is slow, and there can be thousands of marks).
const wwFormats = {};
function wwClock(ms) {
  const h12 = !!(S.config && S.config.idle && S.config.idle.hour12);
  const f = wwFormats[h12] || (wwFormats[h12] = new Intl.DateTimeFormat([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: h12 }));
  return f.format(ms);
}
const wwNumber = new Intl.NumberFormat();
const wwN = (n) => wwNumber.format(n);
function wwKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180, a = Math.sin((lat2 - lat1) * r / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}
// The companion is told which views a screen shows (once a minute while they show), so it reads only those sources.
const wwSaid = {};
function wwSee(what, country) {
  const key = what.join(',') + '|' + (country || '');
  if (Date.now() - (wwSaid[key] || 0) < 60000) return;
  wwSaid[key] = Date.now();
  api('do', { service: 'worldwatch', action: 'see', args: { what, country: country || '' } }).catch(() => {});
}
function wwSeeTile(t) {
  const v = wwView(t), what = [v, ...wwLayers(t)];
  if (t.range === '7d') what.push('week');
  if (v === 'overview' || v === 'feed') what.push('news'); // the side list and the country pages tag headlines
  wwSee(what);
}

/* ---------- Countries: names, codes and which country a point is in ---------- */

const WW_BY_ISO = {}, WW_BY_FIPS = {};
for (const c of WW_COUNTRIES) { WW_BY_ISO[c[0]] = c; WW_BY_FIPS[c[4]] = c; }
// Names and words in headlines that point to a country, longest first so "South Sudan" wins over "Sudan".
const WW_ALIASES = { 'U.S.': 'us', 'US': 'us', 'USA': 'us', 'America': 'us', 'American': 'us', 'Washington': 'us', 'UK': 'gb', 'Britain': 'gb', 'British': 'gb', 'England': 'gb',
  'Scotland': 'gb', 'Wales': 'gb', 'London': 'gb', 'Ukrainian': 'ua', 'Kyiv': 'ua', 'Russian': 'ru', 'Moscow': 'ru', 'Kremlin': 'ru', 'Israeli': 'il', 'Gaza': 'ps', 'West Bank': 'ps',
  'Palestinian': 'ps', 'Chinese': 'cn', 'Beijing': 'cn', 'Iranian': 'ir', 'Tehran': 'ir', 'Syrian': 'sy', 'Indian': 'in', 'Delhi': 'in', 'Pakistani': 'pk', 'Japanese': 'jp',
  'Tokyo': 'jp', 'North Korean': 'kp', 'Pyongyang': 'kp', 'South Korean': 'kr', 'Seoul': 'kr', 'Taiwanese': 'tw', 'Turkish': 'tr', 'French': 'fr', 'Paris': 'fr',
  'German': 'de', 'Berlin': 'de', 'Brazilian': 'br', 'Mexican': 'mx', 'Venezuelan': 've', 'Sudanese': 'sd', 'Lebanese': 'lb', 'Hezbollah': 'lb', 'Yemeni': 'ye',
  'Houthi': 'ye', 'Houthis': 'ye', 'Afghan': 'af', 'Taliban': 'af', 'Iraqi': 'iq', 'Baghdad': 'iq', 'Saudi': 'sa', 'Egyptian': 'eg', 'Cairo': 'eg', 'Nigerian': 'ng',
  'Ethiopian': 'et', 'Somali': 'so', 'Kenyan': 'ke', 'Congolese': 'cd', 'DRC': 'cd', 'Haitian': 'ht', 'Canadian': 'ca', 'Ottawa': 'ca', 'Australian': 'au', 'Italian': 'it',
  'Rome': 'it', 'Spanish': 'es', 'Madrid': 'es', 'Polish': 'pl', 'Greek': 'gr', 'Hungarian': 'hu', 'Serbian': 'rs', 'Myanmar': 'mm', 'Burmese': 'mm', 'Filipino': 'ph',
  'Philippine': 'ph', 'Vietnamese': 'vn', 'Thai': 'th', 'Indonesian': 'id', 'Argentine': 'ar', 'Colombian': 'co', 'Chilean': 'cl', 'Peruvian': 'pe', 'Cuban': 'cu',
  'Libyan': 'ly', 'Tunisian': 'tn', 'Algerian': 'dz', 'Moroccan': 'ma', 'Malian': 'ml', 'Nigerien': 'ne', 'Belarusian': 'by', 'Armenian': 'am', 'Azerbaijani': 'az',
  'Kazakh': 'kz', 'Dutch': 'nl', 'Belgian': 'be', 'Swiss': 'ch', 'Swedish': 'se', 'Norwegian': 'no', 'Danish': 'dk', 'Finnish': 'fi', 'Irish': 'ie', 'Portuguese': 'pt',
  'Austrian': 'at', 'Czech': 'cz', 'Romanian': 'ro', 'Bulgarian': 'bg', 'Croatian': 'hr', 'Bangladeshi': 'bd', 'Dhaka': 'bd', 'Sri Lankan': 'lk', 'Nepali': 'np',
  'Mongolian': 'mn', 'Qatari': 'qa', 'Emirati': 'ae', 'Dubai': 'ae', 'Jordanian': 'jo', 'Kuwaiti': 'kw', 'Omani': 'om', 'Zimbabwean': 'zw', 'Ugandan': 'ug',
  'Rwandan': 'rw', 'Ghanaian': 'gh', 'Senegalese': 'sn', 'South African': 'za', 'New Zealand': 'nz', 'Greenland': 'gl' };
const wwNameRe = (() => {
  const names = {};
  for (const c of WW_COUNTRIES) { names[c[1]] = c[0]; if (c[6] !== c[1]) names[c[6]] = c[0]; }
  for (const [k, v] of Object.entries(WW_ALIASES)) if (WW_BY_ISO[v]) names[k] = v;
  delete names['Georgia']; // also a US state; the country is found by its capital or the map instead
  names['Tbilisi'] = 'ge';
  const keys = Object.keys(names).sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return { re: new RegExp('(?:^|[^A-Za-z])(' + keys.join('|') + ')(?![A-Za-z])', 'g'), names };
})();
// Every country a headline names (at most three).
function wwCountriesIn(text) {
  const found = [];
  wwNameRe.re.lastIndex = 0;
  let m;
  while ((m = wwNameRe.re.exec(text)) && found.length < 3) { const iso = wwNameRe.names[m[1]]; if (iso && !found.includes(iso)) found.push(iso); }
  return found;
}
// Which country a point is in: a picture of the map with each country in its own colour, made once. A point just off a
// coast (most earthquakes) counts for the country within about 1.5 degrees.
let wwPick = null;
function wwCountryAt(lat, lon) {
  if (!wwPick) {
    const c = document.createElement('canvas'), W = 720, H = 360;
    c.width = W; c.height = H;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.scale(2, 2);
    const byName = {};
    WORLD_MAP.forEach((m) => { byName[m[0]] = m; });
    const paths = [];
    WW_COUNTRIES.forEach((country, i) => {
      const parts = [country[6], ...(country[7] || [])].map((n) => byName[n]).filter(Boolean);
      const p = new Path2D(parts.map((m) => m.slice(1).join('')).join(''));
      paths[i] = p;
      ctx.fillStyle = 'rgb(' + (i + 1) + ',0,0)';
      ctx.fill(p);
    });
    wwPick = { data: ctx.getImageData(0, 0, W, H).data, W, H, ctx, paths };
  }
  const { data, W, H, ctx, paths } = wwPick;
  const px = Math.floor((lon + 180) * 2), py = Math.floor((90 - lat) * 2);
  const at = (x, y) => { if (y < 0 || y >= H) return 0; x = ((x % W) + W) % W; const o = (y * W + x) * 4; return data[o + 3] === 255 ? data[o] : 0; };
  let i = at(px, py);
  if (!i) {
    // An edge (blended) or the sea: the nearest whole country pixel within 3 pixels, or the exact outline test on an edge.
    for (let r = 1; r <= 3 && !i; r++) {
      for (let dy = -r; dy <= r && !i; dy++) for (let dx = -r; dx <= r && !i; dx++) {
        const j = at(px + dx, py + dy);
        if (j && (r > 1 || ctx.isPointInPath(paths[j - 1], (lon + 180) * 2, (90 - lat) * 2))) i = j;
        else if (j && r === 1) i = j;
      }
    }
  }
  return i ? WW_COUNTRIES[i - 1][0] : '';
}
const wwTagged = new Map(); // event id -> country code
function wwIso(e) {
  if (e.iso !== undefined) return e.iso;
  if (wwTagged.has(e.id)) return (e.iso = wwTagged.get(e.id));
  const iso = e.lat == null ? '' : wwCountryAt(e.lat, e.lon);
  if (wwTagged.size > 6000) wwTagged.clear();
  wwTagged.set(e.id, iso);
  return (e.iso = iso);
}
const wwCountryName = (iso) => (WW_BY_ISO[iso] ? WW_BY_ISO[iso][1] : '');

/* ---------- Military sites and power plants: loaded only when shown ---------- */

let wwPlacesState = '';
function wwPlaces() {
  if (typeof WW_MILITARY !== 'undefined') return true;
  if (!wwPlacesState) {
    wwPlacesState = 'loading';
    const s = document.createElement('script');
    s.src = 'scripts/worldwatch-places.js';
    s.onload = () => { wwPlacesState = 'ready'; wwBaseKey = ''; };
    s.onerror = () => { wwPlacesState = 'failed'; };
    document.head.append(s);
  }
  return false;
}
const WW_BRANCH = { b: 'Military base', a: 'Air base', n: 'Naval base' };

/* ---------- Every event, from every source ---------- */
// An event: { id, layer, kind, lat, lon, t, since, title, sub, level (0 low, 1 high, 2 severe), src, link, iso, facts: [[label, text]] }

let wwBase = [], wwBaseKey = '';
function wwBaseEvents(d) {
  const x = wwD(d) || {}, q = (d || S.data || {}).quakes || {}, st = x.status || {};
  const key = [q.at, (q.week || []).length, ...Object.keys(st).map((k) => k + st[k].at), wwPlacesState, (x.sats || []).length].join('|');
  if (key === wwBaseKey) return wwBase;
  wwBaseKey = key;
  const out = [];
  const qSeen = new Set();
  for (const e of [...(q.list || []), ...(q.week || [])]) {
    if (qSeen.has(e.id)) continue;
    qSeen.add(e.id);
    out.push({ id: 'q:' + e.id, layer: 'quakes', kind: 'quake', lat: e.lat, lon: e.lon, t: e.t, title: 'M' + e.mag.toFixed(1) + ' earthquake', place: e.place,
      sub: e.place, level: e.mag >= 6 ? 2 : e.mag >= 5 ? 1 : 0, mag: e.mag, src: 'USGS', link: e.url || 'https://earthquake.usgs.gov/earthquakes/eventpage/' + encodeURIComponent(e.id),
      facts: () => [['Magnitude', e.mag.toFixed(1)], ['Depth', Math.round(e.depth) + ' km'], ['When', wwClock(e.t) + ' (' + wwAgo(e.t) + ')'],
        e.tsunami ? ['Tsunami', 'A tsunami message was issued: check your local authorities'] : null, e.felt ? ['Felt reports', wwN(e.felt)] : null, e.alert ? ['USGS PAGER alert', e.alert[0].toUpperCase() + e.alert.slice(1)] : null].filter(Boolean) });
  }
  const KIND_NAMES = { storm: 'Tropical cyclone', flood: 'Flood', volcano: 'Volcano', drought: 'Drought', fire: 'Wildfire', landslide: 'Landslide', dust: 'Dust and haze', snow: 'Snow', heat: 'Extreme temperature' };
  const trackOf = (g) => { const m = (x.eonet || []).find((e) => e.track && e.kind === g.kind && Math.abs(e.lat - g.lat) < 2 && Math.abs(e.lon - g.lon) < 2); return m ? m.track : undefined; };
  for (const e of x.gdacs || []) {
    out.push({ id: e.id + ':' + e.alert, track: e.kind === 'storm' ? trackOf(e) : undefined, base: e.id, layer: e.kind === 'fire' ? 'fires' : 'natural', kind: e.kind, lat: e.lat, lon: e.lon, t: e.t, since: e.since,
      title: (e.alert || 'Green') + ' alert: ' + (e.name || KIND_NAMES[e.kind]), sub: [KIND_NAMES[e.kind], e.country].filter(Boolean).join(' \u00b7 '),
      level: e.alert === 'Red' ? 2 : e.alert === 'Orange' ? 1 : 0, src: 'GDACS', link: e.link, alert: e.alert,
      facts: () => [['Alert level', e.alert], ['What', KIND_NAMES[e.kind]], e.severity ? ['Severity', e.severity] : null, e.country ? ['Where', e.country] : null,
        ['Since', wwClock(e.since)], ['Last update', wwAgo(e.t)]].filter(Boolean) });
  }
  // EONET events that GDACS already has (the same kind within 2 degrees) are left out.
  for (const e of x.eonet || []) {
    if ((x.gdacs || []).some((g) => g.kind === e.kind && Math.abs(g.lat - e.lat) < 2 && Math.abs(g.lon - e.lon) < 2)) continue;
    out.push({ id: e.id, layer: e.kind === 'fire' ? 'fires' : 'natural', kind: e.kind, lat: e.lat, lon: e.lon, t: e.t, since: e.since, title: e.name, track: e.track,
      sub: e.cat + (e.size ? ' \u00b7 ' + e.size : ''), level: 0, src: 'NASA EONET', link: e.link,
      facts: () => [['What', e.cat], e.size ? ['Size', e.size] : null, ['Since', wwClock(e.since)], ['Last update', wwAgo(e.t)]].filter(Boolean) });
  }
  for (const f of x.firms || []) {
    const [k, lat, lon, n, t, frp] = f;
    out.push({ id: 'f:' + k, layer: 'fires', kind: 'hotspot', lat, lon, t, title: n + ' fire hot spots', sub: 'Seen from space in the last day',
      level: frp > 3000 ? 2 : frp > 800 ? 1 : 0, src: 'NASA FIRMS', link: 'https://firms.modaps.eosdis.nasa.gov/map/#d:24hrs;@' + lon + ',' + lat + ',8z',
      facts: () => [['Hot spots', String(n)], ['Fire power', wwN(Math.round(frp)) + ' MW (all together)'], ['Latest', wwAgo(t)]] });
  }
  for (const g of x.weather || []) {
    const c = WW_BY_ISO[g.iso];
    if (!c) continue;
    out.push({ id: 'w:' + g.iso + ':' + g.s, layer: 'weather', kind: 'warning', lat: c[3], lon: c[2], t: g.t, iso: g.iso,
      title: (g.s >= 4 ? 'Extreme' : 'Severe') + ' weather warnings in ' + c[1], sub: g.n + ' in force' + (g.x ? ', ' + g.x + ' extreme' : ''),
      level: g.s >= 4 ? 2 : 1, src: 'WMO', link: 'https://severeweather.wmo.int/', items: g.items,
      facts: () => [['Warnings in force', String(g.n)], g.x ? ['Extreme', String(g.x)] : null, ['Latest', wwAgo(g.t)]].filter(Boolean) });
  }
  const news = x.news || [];
  const byCountry = {};
  for (const n of news) { n.isos = n.isos || wwCountriesIn(n.title); for (const iso of n.isos) (byCountry[iso] = byCountry[iso] || []).push(n); }
  for (const [iso, list] of Object.entries(byCountry)) {
    const c = WW_BY_ISO[iso];
    if (!c) continue;
    out.push({ id: 'n:' + iso, layer: 'news', kind: 'news', lat: c[3], lon: c[2], t: Math.max(...list.map((n) => n.t)), iso, title: list.length + ' headline' + (list.length === 1 ? '' : 's') + ' about ' + c[1],
      sub: list[0].title, level: list.length >= 8 ? 2 : list.length >= 3 ? 1 : 0, src: 'News feeds', news: list });
  }
  for (const c of WW_CHOKEPOINTS) out.push({ id: 'k:' + c[0], layer: 'sea', kind: 'chokepoint', lat: c[3], lon: c[2], t: 0, timeless: true, title: c[1], sub: c[4], level: 1, src: 'World Watch' });
  if (typeof WW_MILITARY !== 'undefined') {
    for (const m of WW_MILITARY) out.push({ id: 'm:' + m[5], layer: 'military', kind: m[3], lat: m[1], lon: m[0], t: 0, timeless: true, iso: m[4] || undefined, title: m[2],
      sub: WW_BRANCH[m[3]] || 'Military site', level: 0, src: 'Wikidata', link: 'https://www.wikidata.org/wiki/' + m[5] });
    for (const p of WW_RESOURCES) out.push({ id: 'r:' + p[0] + ',' + p[1], layer: 'resources', kind: p[3].toLowerCase(), lat: p[1], lon: p[0], t: 0, timeless: true, title: p[2],
      sub: p[3] + ' power plant \u00b7 ' + wwN(p[4]) + ' MW', level: p[4] >= 4000 ? 2 : p[4] >= 2000 ? 1 : 0, src: 'WRI', mw: p[4],
      facts: () => [['Fuel', p[3]], ['Capacity', wwN(p[4]) + ' MW']] });
  }
  wwBase = out;
  return out;
}
// GDELT hotspots for a stretch of time: a conflict mark and a protest mark for each place with 3 or more reports in it.
function wwUnrest(d, from, to) {
  const g = wwD(d) && wwD(d).gdelt, out = [];
  if (!g) return out;
  const size = g.bucket;
  for (const c of g.cells) {
    let protest = 0, fight = 0, last = 0;
    for (const [b, p, f] of c.b) { const s = b * size; if (s + size <= from || s > to) continue; protest += p; fight += f; last = Math.max(last, Math.min(s + size, to)); }
    const place = c.name || 'Unnamed place', country = WW_BY_FIPS[c.fips];
    const facts = (n, what) => [['Reports', n + ' ' + what + ' in news coded by GDELT'], ['Latest', c.last ? wwAgo(c.last) : '']].concat(c.domain ? [['Latest source', c.domain]] : []);
    const base = { lat: c.lat, lon: c.lon, t: Math.min(c.last || last, last), iso: country ? country[0] : undefined, src: 'GDELT', link: c.url, place };
    if (fight >= 3) out.push({ ...base, id: 'c:' + c.k, layer: 'conflict', kind: 'conflict', title: 'Fighting or attacks reported near ' + place, sub: fight + ' reports',
      level: fight >= 30 ? 2 : fight >= 10 ? 1 : 0, count: fight, facts: () => facts(fight, 'reports of fighting, assaults or attacks') });
    if (protest >= 3) out.push({ ...base, id: 'p:' + c.k, layer: 'protests', kind: 'protest', title: 'Protests reported near ' + place, sub: protest + ' reports',
      level: protest >= 30 ? 2 : protest >= 10 ? 1 : 0, count: protest, facts: () => facts(protest, 'reports of protests') });
  }
  return out;
}
// The events of these layers in a stretch of time. Ongoing disasters count while they last; places with no time always.
function wwEvents(d, layers, from, to) {
  const want = new Set(layers);
  const list = wwBaseEvents(d).filter((e) => want.has(e.layer) && (e.timeless || ((e.since || e.t) <= to && e.t >= from)));
  if (want.has('conflict') || want.has('protests')) for (const e of wwUnrest(d, from, to)) if (want.has(e.layer)) list.push(e);
  return list;
}
// Everything a drawing of the events depends on, in one short text: the same text means there is nothing to draw again.
// The minute is in it for the "x min ago" words and for events that grow too old.
function wwState(d, ...more) {
  const x = wwD(d) || {}, q = (d || S.data || {}).quakes || {}, home = worldHome(), g = x.gdelt;
  return JSON.stringify([x.status, !!wwD(d), ...['gdacs', 'eonet', 'firms', 'weather', 'news', 'sats'].map((k) => (x[k] || []).length), g ? [g.cells.length, g.bucket] : 0, x.aircraft ? Object.values(x.aircraft).map((a) => a && a.t) : 0,
    q.at, (q.list || []).length, (q.week || []).length, wwPlacesState, home, Math.floor(Date.now() / 60000), !!(S.config && S.config.idle && S.config.idle.hour12), ...more]);
}
const wwRank = (a, b) => b.level - a.level || b.t - a.t;

/* ---------- Satellites (bright ones, from CelesTrak; the orbit maths is iss.js's) ---------- */

let wwSatsKey = '', wwSatsParsed = [];
function wwSatellites(d) {
  const list = (wwD(d) && wwD(d).sats) || [];
  const key = list.length + (list[0] ? list[0][1] : '');
  if (key !== wwSatsKey) { wwSatsKey = key; wwSatsParsed = list.map(([name, l1, l2]) => ({ name, el: issParseTle(l1, l2) })).filter((s) => s.el); }
  const now = Date.now();
  return wwSatsParsed.map((s) => {
    const p = issPosition(s.el, now);
    return { id: 's:' + s.name, layer: 'sats', kind: 'sat', lat: p.lat, lon: p.lon, t: now, timeless: true, title: s.name, sub: 'Bright satellite',
      alt: Math.hypot(...p.eci) - ISS_RE, level: /ISS|TIANGONG|CSS/.test(s.name) ? 2 : 0, src: 'CelesTrak' };
  });
}

/* ---------- The map: marks, clusters and taps ---------- */

// Draws the events into a <g>, gathering any that land within ~22 pixels of each other into a numbered cluster.
function wwDrawMarks(g, svg, list, onTap) {
  const box = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal;
  const scale = box.width && vb.width ? Math[/slice/.test(svg.getAttribute('preserveAspectRatio')) ? 'max' : 'min'](box.width / vb.width, box.height / vb.height) : 3;
  const cell = 22 / scale, size = 1 / scale;
  const groups = new Map();
  for (const e of list) {
    const x = e.lon + 180, y = 90 - e.lat, k = Math.floor(x / cell) + ',' + Math.floor(y / cell);
    const grp = groups.get(k);
    if (grp) grp.push(e); else groups.set(k, [e]);
  }
  g.replaceChildren();
  // Rings stand still: only a notable earthquake or protest that comes in while the map shows pulses, a few times.
  const had = g.wwKnown;
  if (list.length) g.wwKnown = new Map(list.map((e) => [e.id, had ? (had.has(e.id) ? had.get(e.id) : Date.now()) : 0]));
  const taps = [];
  for (const grp of groups.values()) {
    grp.sort(wwRank);
    const top = grp[0], [, colour, shape] = WW_LAYERS[top.layer];
    const x = grp.reduce((s, e) => s + e.lon + 180, 0) / grp.length, y = grp.reduce((s, e) => s + 90 - e.lat, 0) / grp.length;
    const lvl = ' lv' + top.level;
    if (grp.length > 1) {
      const r = (8 + Math.min(8, Math.log2(grp.length) * 2)) * size;
      const node = worldEl('g', { class: 'wwCluster' + lvl, style: '--c:' + colour }, g);
      worldEl('circle', { cx: x, cy: y, r, class: 'wwClusterDisc' }, node);
      const label = worldEl('text', { x, y: y + 3.6 * size, 'font-size': 10.5 * size, class: 'wwClusterNum' }, node);
      label.textContent = grp.length > 999 ? '1k+' : String(grp.length);
      taps.push({ x, y, r: Math.max(r, 22 * size), items: grp });
    } else {
      const r = (top.level === 2 ? 6.5 : top.level === 1 ? 5 : 3.8) * size;
      const pulse = !!had && (top.layer === 'quakes' || top.layer === 'protests') && top.level >= 1 && Date.now() - top.t < 6 * 3600000 && Date.now() - g.wwKnown.get(top.id) < 10000;
      wwShape(g, shape, x, y, r, colour, 'wwMark' + lvl + (pulse ? ' pulse' : ''));
      taps.push({ x, y, r: 22 * size, items: grp });
    }
  }
  g.wwTaps = taps;
  if (!svg.wwTapping) {
    svg.wwTapping = true;
    svg.addEventListener('click', (ev) => {
      const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
      const p = pt.matrixTransform(svg.getScreenCTM().inverse());
      let hit = null, best = Infinity;
      for (const tp of g.wwTaps || []) { const dd = Math.hypot(tp.x - p.x, tp.y - p.y); if (dd <= tp.r && dd < best) { best = dd; hit = tp; } }
      if (hit) { ev.stopPropagation(); onTap(hit.items); }
    });
  }
}
function wwShape(parent, shape, x, y, r, colour, cls) {
  const a = { class: cls + ' ' + shape, style: '--c:' + colour };
  switch (shape) {
    case 'ring': { const n = worldEl('g', a, parent); worldEl('circle', { cx: x, cy: y, r: r * 1.35, class: 'aura' }, n); worldEl('circle', { cx: x, cy: y, r: r * 0.55, class: 'core' }, n); return n; }
    case 'triangle': return worldEl('path', { ...a, d: 'M' + x + ' ' + (y - r) + 'L' + (x + r * 0.95) + ' ' + (y + r * 0.7) + 'L' + (x - r * 0.95) + ' ' + (y + r * 0.7) + 'Z' }, parent);
    case 'diamond': return worldEl('path', { ...a, d: 'M' + x + ' ' + (y - r) + 'L' + (x + r * 0.8) + ' ' + y + 'L' + x + ' ' + (y + r) + 'L' + (x - r * 0.8) + ' ' + y + 'Z' }, parent);
    case 'square': return worldEl('rect', { ...a, x: x - r * 0.7, y: y - r * 0.7, width: r * 1.4, height: r * 1.4 }, parent);
    case 'cross': return worldEl('path', { ...a, d: 'M' + (x - r) + ' ' + (y - r * 0.35) + 'h' + r * 0.65 + 'v' + -r * 0.65 + 'h' + r * 0.7 + 'v' + r * 0.65 + 'h' + r * 0.65 + 'v' + r * 0.7 + 'h' + -r * 0.65 + 'v' + r * 0.65 + 'h' + -r * 0.7 + 'v' + -r * 0.65 + 'h' + -r * 0.65 + 'Z' }, parent);
    case 'bar': return worldEl('rect', { ...a, x: x - r * 0.45, y: y - r, width: r * 0.9, height: r * 2, rx: r * 0.3 }, parent);
    default: return worldEl('circle', { ...a, cx: x, cy: y, r: r * 0.8 }, parent);
  }
}
// Lines under the marks: shipping routes (sea lanes), storm tracks (disasters) and satellite trails (sky).
// Their width stays the same on screen at any zoom (non-scaling strokes).
function wwDrawLines(g, view, layers, list, hot) {
  g.replaceChildren();
  if (layers.includes('sea')) {
    for (const [id, , colour, pts] of WW_LANES) {
      const d = worldLine(pts), cls = hot ? (hot === id ? ' hot' : ' dim') : '';
      worldEl('path', { d, class: 'wwLaneGlow' + cls, style: '--c:' + colour }, g);
      worldEl('path', { d, class: 'wwLane' + cls, style: '--c:' + colour }, g);
    }
  }
  for (const e of list) if (e.track && e.track.length > 1) worldEl('path', { d: worldLine(e.track), class: 'wwTrack lv' + e.level, style: '--c:' + WW_LAYERS[e.layer][1] }, g);
  if (view === 'sky') {
    const now = Date.now();
    for (const s of wwSatsParsed) {
      const pts = [], long = /ISS|TIANGONG|CSS/.test(s.name);
      for (let m = long ? -45 : -8; m <= 0; m += long ? 3 : 2) { const p = issPosition(s.el, now + m * 60000); pts.push([p.lon, p.lat]); }
      worldEl('path', { d: worldLine(pts), class: 'wwSatTrail' + (long ? ' big' : '') }, g);
    }
  }
}
// Aircraft counts as soft squares, one per 2-degree square.
function wwDrawAircraft(g, d, region) {
  g.replaceChildren();
  const a = wwD(d) && wwD(d).aircraft && wwD(d).aircraft[region];
  if (!a) return 0;
  const most = Math.max(1, ...a.cells.map((c) => c[2]));
  for (const [lat, lon, n] of a.cells) worldEl('rect', { x: lon + 180 - 1, y: 90 - lat - 1, width: 2, height: 2, class: 'wwAir', style: 'opacity:' + (0.15 + 0.8 * Math.sqrt(n / most)).toFixed(2) }, g);
  return a.total;
}
// A world map in an SVG, with the night side, for a tile or a page. viewBox: [x, y, w, h] in map units.
function wwMap(cls, vb) {
  const svg = worldEl('svg', { class: 'wmMap wwMap ' + (cls || ''), viewBox: (vb || [0, 6, 360, 144]).join(' '), preserveAspectRatio: 'xMidYMid meet' });
  worldDraw(svg);
  const night = worldEl('image', { x: 0, y: 0, width: 360, height: 180, preserveAspectRatio: 'none', class: 'issNight' }, svg);
  svg.wwNight = night;
  return svg;
}
function wwRegionBox(region) {
  const [, s, w, n, e] = WW_REGIONS[region];
  return [w + 180 - 2, 90 - n - 2, e - w + 4, n - s + 4];
}

/* ---------- Pages: an event, a cluster, a country ---------- */

// A web page as a code for the phone's camera. Made on this PC: nothing is asked of any site.
async function wwPhone(url, title) {
  const x = await act('worldwatch', 'qr', { url });
  if (x && x.rows) trQrShow(String(title || 'This page').slice(0, 60) + ', on your phone', x.rows);
}
// Headlines and pages kept for later, on this screen: [{ title, url, site, t }], newest first.
const WW_LATER = 'cc-world-later', WW_LATER_MOST = 50;
const wwLater = () => { try { const l = JSON.parse(localStorage.getItem(WW_LATER) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
function wwLaterKeep(list) { try { localStorage.setItem(WW_LATER, JSON.stringify(list.slice(0, WW_LATER_MOST))); } catch (e) { return toast('This screen cannot keep a list.'); } update(); }
const wwLaterRow = (title, url, site) => (wwLater().some((x) => x.url === url)
  ? { title: 'Take off the read later list', icon: 'close', tap: () => { wwLaterKeep(wwLater().filter((x) => x.url !== url)); toast('Taken off the list.'); } }
  : { title: 'Read later', sub: 'Kept on this screen', icon: 'clock', tap: () => { wwLaterKeep([{ title, url, site: site || '', t: Date.now() }, ...wwLater()]); toast('Kept. Find it under ' + (worldHolders(['worldfeed']).length ? 'the World feed tile\u2019s clock.' : 'World Watch\u2019s views, Read later.')); } });
const wwPageRows = (title, url, site) => [{ title: 'Open on your PC', sub: url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60), icon: 'open', tap: () => wwOpen(url) },
  { title: 'On your phone', sub: 'A QR code', icon: 'qr', tap: () => setTimeout(() => wwPhone(url, title), 0) }, wwLaterRow(title, url, site)];
function wwLaterSheet() {
  openSheet('Read later', async () => { const l = wwLater(); return l.length ? [...l.map((x) => ({ title: x.title, sub: [x.site, 'kept ' + wwAgo(x.t)].filter(Boolean).join(' \u00b7 '), icon: 'file', tap: () => setTimeout(() => wwHeadSheet({ title: x.title, link: x.url, site: x.site, t: 0 }), 0) })),
    { heading: 'The list' }, { title: 'Clear it', icon: 'trash', confirm: true, tap: () => wwLaterKeep([]) }] : [{ title: 'Nothing kept', sub: 'Tap a headline, then Read later', icon: 'clock', stay: true }]; });
}
// One headline: where to read it, and the countries it names.
function wwHeadSheet(n, layered) {
  openSheet(n.title, async () => [...wwPageRows(n.title, n.link, n.site), n.t ? { title: n.site, sub: wwAgo(n.t), icon: 'file', stay: true } : null,
    ...wwCountriesIn(n.title).map((iso) => ({ title: wwCountryName(iso) + ' page', sub: 'Everything happening there', icon: 'globe', tap: () => wwCountryPage(iso) }))].filter(Boolean), layered);
}
// A tapped headline opens on the PC, or asks first when a World Watch or World feed tile is set to (askFirst).
const wwAsks = () => worldHolders(['worldwatch', 'worldfeed']).some((t) => t.askFirst);
function wwHeadline(n, layered) { if (wwAsks() && n.link) wwHeadSheet(n, layered); else wwOpen(n.link); }
function wwOpen(url) { if (/^https?:\/\//.test(url || '')) act('worldwatch', 'open', { url }); }
function wwEventSheet(e, layered) {
  if (e.layer === 'news' && e.iso) return wwCountryPage(e.iso);
  openSheet(e.title, async () => {
    const iso = wwIso(e), rows = [];
    rows.push({ title: e.sub || WW_LAYERS[e.layer][0], sub: [WW_LAYERS[e.layer][0], e.timeless ? '' : wwAgo(e.t), e.src].filter(Boolean).join(' \u00b7 '), icon: e.level === 2 ? 'warning' : 'file' });
    for (const [label, text] of (typeof e.facts === 'function' ? e.facts() : e.facts) || []) if (text) rows.push({ title: text, sub: label, icon: 'file', stay: true });
    if (e.items) { rows.push({ heading: 'Warnings' }); for (const w of e.items) rows.push({ title: w.head, sub: [w.area, w.ends ? 'until ' + wwClock(w.ends) : ''].filter(Boolean).join(' \u00b7 '), icon: w.s >= 4 ? 'warning' : 'file', stay: true }); }
    if (e.layer === 'sats' && e.alt) rows.push({ title: Math.round(e.alt).toLocaleString() + ' km up', sub: 'Over ' + (wwCountryName(wwCountryAt(e.lat, e.lon)) || 'the sea') + ' now', icon: 'file', stay: true });
    rows.push({ heading: 'More' });
    if (e.link) rows.push({ title: 'Open the source on your PC', sub: e.link.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60), icon: 'open', tap: () => wwOpen(e.link) }, { title: 'On your phone', sub: 'A QR code', icon: 'qr', tap: () => setTimeout(() => wwPhone(e.link, e.title), 0) }, wwLaterRow(e.title, e.link, e.src));
    const holder = wwWatchTiles()[0];
    if (holder && e.lat != null && e.layer !== 'news') {
      const name = String(e.place || e.title).replace(/^.*\bnear /, '').replace(/[,\n].*$/, '').slice(0, 40) || 'Area';
      const has = wwAreas(holder).some((a) => Math.abs(a.lat - e.lat) < 0.5 && Math.abs(a.lon - e.lon) < 0.5);
      rows.push({ title: has ? 'This area is watched' : 'Watch this area', sub: has ? 'News within 300 km of it pops up' : 'A pop-up when something new happens within 300 km', icon: 'pin', stay: has, tap: has ? null : () => {
        holder.areas = (holder.areas ? holder.areas.trim() + '\n' : '') + name + ', ' + e.lat.toFixed(2) + ', ' + e.lon.toFixed(2) + ', 300';
        save(); toast(name + ' is a watch area now. Change or remove it in the World Watch tile\u2019s settings.');
      } });
    }
    if (iso) rows.push({ title: wwCountryName(iso) + ' page', sub: 'Everything happening there, its warnings, headlines and markets', icon: 'globe', tap: () => wwCountryPage(iso) });
    if (e.lat != null && !e.timeless) {
      const near = wwEvents(null, WW_OVERVIEW.concat('news'), Date.now() - 7 * 86400000, Date.now()).filter((x) => x.id !== e.id && x.layer !== 'news' && wwKm(e.lat, e.lon, x.lat, x.lon) < 400).sort(wwRank).slice(0, 8);
      if (near.length) { rows.push({ heading: 'Nearby, in the last 7 days', note: 'Within 400 km' }); for (const x of near) rows.push(wwRow(x)); }
    }
    rows.push({ heading: 'Source', note: wwSourceNote(e) });
    return rows;
  }, layered);
}
function wwSourceNote(e) {
  const notes = { USGS: 'USGS Earthquake Hazards Program (public domain).', GDACS: 'GDACS, the Global Disaster Alert and Coordination System (European Commission JRC and UN OCHA).',
    'NASA EONET': 'NASA\u2019s Earth Observatory Natural Event Tracker.', 'NASA FIRMS': 'NASA FIRMS, MODIS near real-time fire detections, with your own key.',
    WMO: 'WMO Severe Weather Information Centre, from each country\u2019s weather service.', GDELT: 'The GDELT Project: events coded automatically from news reports, so a place can be wrong and counts follow the news, not the ground.',
    Wikidata: 'Wikidata (CC0): places listed there as military, air or naval bases.', WRI: 'WRI Global Power Plant Database v1.3 (CC BY 4.0).', CelesTrak: 'CelesTrak orbits; positions worked out on this PC.',
    'World Watch': 'World Watch\u2019s own list.', 'News feeds': 'The outlets\u2019 own RSS feeds: headlines and links only.' };
  return (notes[e.src] || e.src) + ' Not an official warning: check your local authorities.';
}
function wwRow(e) {
  return { title: e.title, sub: [e.sub, e.timeless ? '' : wwAgo(e.t)].filter(Boolean).join(' \u00b7 '), icon: e.level === 2 ? 'warning' : WW_VIEWS[e.layer] ? WW_VIEWS[e.layer].icon : 'globe',
    tap: () => setTimeout(() => wwEventSheet(e), 0) };
}
function wwClusterSheet(items) {
  if (items.length === 1) return wwEventSheet(items[0]);
  const isos = [...new Set(items.map(wwIso).filter(Boolean))];
  openSheet(items.length + ' here', async () => [
    ...isos.slice(0, 4).map((iso) => ({ title: wwCountryName(iso) + ' page', sub: 'Everything happening there', icon: 'globe', tap: () => wwCountryPage(iso) })),
    { heading: 'Most serious first' }, ...items.slice().sort(wwRank).slice(0, 80).map(wwRow)]);
}
// The tiles that keep a watch list (the first one's list is changed by a country page's Watch button).
const wwWatchTiles = () => worldHolders(['worldwatch']);
const wwWatchList = (t) => String((t && t.watch) || '').toLowerCase().split(/[^a-z]+/).filter((c) => c.length === 2);
function wwCountryPage(iso) {
  const c = WW_BY_ISO[iso];
  if (!c) return;
  wwSee(['markets', 'news', 'weather', 'natural', 'conflict', 'protests', 'week'], iso);
  const at = sheetLayer(true);
  const holder = wwWatchTiles()[0];
  const watching = () => holder && wwWatchList(holder).includes(iso);
  const watch = h('button.pill.quiet', { hidden: !holder, onclick: () => {
    const list = wwWatchList(holder);
    holder.watch = (watching() ? list.filter((x) => x !== iso) : list.concat(iso)).join(', ');
    save(); draw();
    toast(watching() ? c[1] + ' is on your watch list: news of it pops up.' : c[1] + ' is off your watch list.');
  } }, icon('star'), h('span'));
  const svg = wwMap('wwCountryMap');
  const outline = worldEl('path', { class: 'wwCountryLand', d: [c[6], ...(c[7] || [])].map((n) => (WORLD_MAP.find((m) => m[0] === n) || []).slice(1).join('')).join('') }, svg);
  const marks = worldEl('g', null, svg);
  const cols = h('div.wwCountryCols'), mapBox = h('div.wwCountryMapBox', null, svg);
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, c[1]), h('span.sub', null, c[5]), watch),
    h('div.wwCountry', null, mapBox, cols));
  requestAnimationFrame(() => {
    // Fit the map to the country (its largest part sets the box, so islands far off do not shrink it to nothing).
    let b; try { b = outline.getBBox(); } catch (e) { b = null; }
    let base = [0, 6, 360, 144];
    if (b && b.width > 0) {
      const pad = Math.max(3, Math.max(b.width, b.height) * 0.25), w = Math.min(360, b.width + pad * 2), hh = Math.min(180, b.height + pad * 2);
      base = [b.x + b.width / 2 - w / 2, b.y + b.height / 2 - hh / 2, w, hh].map((v) => +v.toFixed(1));
    }
    worldZoom(svg, mapBox, { base, max: 8, onZoom: () => draw() });
    draw();
  });
  function draw() {
    if (!at.node.isConnected) return;
    setText(watch.lastChild, watching() ? 'Watching' : 'Watch');
    watch.classList.toggle('on', watching());
    if (svg.wwNight.getAttribute('href') !== issNight()) svg.wwNight.setAttribute('href', issNight());
    const x = wwD() || {}, now = Date.now();
    const events = wwEvents(null, WW_OVERVIEW.concat('military', 'resources'), now - 7 * 86400000, now).filter((e) => wwIso(e) === iso);
    wwDrawMarks(marks, svg, events.filter((e) => !e.timeless || e.layer !== 'military'), (items) => wwClusterSheet(items));
    const list = (title, rows, empty) => h('div.wwCol', null, h('b.wwColHead', null, title),
      rows.length ? h('div.wwColList', null, ...rows) : h('p.sub', null, empty));
    const item = (title, sub, tap, lvl) => h('button.wwItem' + (lvl === 2 ? '.lv2' : lvl === 1 ? '.lv1' : ''), { onclick: tap }, h('span', null, title), h('span.sub', null, sub));
    const happening = events.filter((e) => !e.timeless).sort(wwRank).slice(0, 30);
    const warn = (x.weather || []).find((g) => g.iso === iso);
    const news = (x.news || []).filter((n) => (n.isos || (n.isos = wwCountriesIn(n.title))).includes(iso)).slice(0, 25);
    const m = x.markets || {}, rates = m.rates || {}, cur = WW_EURO.has(iso) ? 'EUR' : WW_CURRENCY[iso], fund = (m.funds || {})[iso];
    const market = [];
    if (cur === 'USD' && rates.USD) market.push(item('Dollar: \u20ac' + (1 / rates.USD[0]).toFixed(4), wwChange(1 / rates.USD[1], 1 / rates.USD[0]) + ' against the euro \u00b7 ECB, ' + (m.ratesDay || '')));
    else if (cur === 'EUR' && rates.USD) market.push(item('Euro: $' + rates.USD[0].toFixed(4), wwChange(rates.USD[0], rates.USD[1]) + ' \u00b7 ECB, ' + (m.ratesDay || '')));
    else if (cur && rates[cur] && rates.USD) {
      const perUsd = rates[cur][0] / rates.USD[0], before = rates[cur][1] && rates.USD[1] ? rates[cur][1] / rates.USD[1] : 0;
      market.push(item(cur + ' ' + perUsd.toFixed(perUsd >= 100 ? 1 : 3) + ' to the dollar', wwChange(before, perUsd) + ' for the ' + cur + ' \u00b7 ECB, ' + (m.ratesDay || '')));
    }
    if (fund) market.push(item(fund.label + ': $' + fund.value.toFixed(2), (fund.change >= 0 ? '+' : '') + fund.change.toFixed(2) + '% \u00b7 ' + fund.note));
    else if (x.keys && !x.keys.finnhub && cur) market.push(item('Add a Finnhub key in Connections', 'for the country\u2019s stock fund', () => openConnections && openConnections('wwfinnhub')));
    cols.replaceChildren(
      list('Happening (7 days)', happening.map((e) => item(e.title, [e.sub, wwAgo(e.t)].filter(Boolean).join(' \u00b7 '), () => wwEventSheet(e, true), e.level)), 'Nothing reported in the last 7 days.'),
      list('Warnings', warn ? warn.items.map((w) => item(w.head, [w.area, w.ends ? 'until ' + wwClock(w.ends) : ''].filter(Boolean).join(' \u00b7 '), null, w.s >= 4 ? 2 : 1)) : [],
        x.weather ? 'No severe or extreme weather warnings.' : 'Weather warnings are being read\u2026'),
      list('Headlines', news.map((n) => item(n.title, n.site + ' \u00b7 ' + wwAgo(n.t), () => wwHeadline(n, true))), x.news ? 'Nothing in the news feeds you follow.' : 'Reading the news feeds\u2026'),
      list('Markets', market, cur ? 'Reading the markets\u2026' : 'No market reading for this country.'));
  }
  const timer = setInterval(() => { if (!at.node.isConnected) clearInterval(timer); else draw(); }, 5000);
}
function wwChange(before, now) {
  if (!before || !now) return 'no change yet';
  const p = (now / before - 1) * 100;
  return Math.abs(p) < 0.005 ? 'unchanged' : (p > 0 ? '+' : '') + p.toFixed(2) + '%';
}
function wwCountryPicker() {
  openSheet('Countries', async () => {
    const now = Date.now(), counts = {};
    for (const e of wwEvents(null, WW_OVERVIEW, now - 86400000, now)) { const iso = wwIso(e); if (iso) counts[iso] = (counts[iso] || 0) + 1 + e.level * 2; }
    const busy = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8);
    return [{ heading: 'Busiest today' }, ...busy.map(([iso]) => ({ title: wwCountryName(iso), icon: 'globe', tap: () => wwCountryPage(iso) })),
      { heading: 'Every country' }, ...WW_COUNTRIES.map((c) => ({ title: c[1], sub: c[5], icon: 'globe', tap: () => wwCountryPage(c[0]) }))];
  });
}

/* ---------- The feed: every event, newest first ---------- */

function wwFeedRows(layers, filter, ms) {
  const now = Date.now();
  return wwEvents(null, layers, now - (ms || 86400000), now).filter((e) => !e.timeless && (!filter || e.layer === filter)).sort((a, b) => b.t - a.t || b.level - a.level);
}
// The feed tile's rows: headlines as they are written. Under "All" each country's newest one, so the news does not push
// everything else out; under the news filter every one.
// hide: a tile's words to leave out (hideWords), as wwWords makes them.
function wwWords(text) {
  const list = String(text || '').split(/[,\n]/).map((w) => w.trim()).filter((w) => w.length > 1).slice(0, 30);
  return list.length ? new RegExp('(?:^|[^\\p{L}\\p{N}])(' + list.map((w) => w.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')).join('|') + ')(?![\\p{L}\\p{N}])', 'iu') : null;
}
function wwHeadlineRows(rows, filter, ms, hide) {
  if (filter === 'news') {
    const now = Date.now();
    return ((wwD() || {}).news || []).filter((n) => n.t >= now - (ms || 86400000) && n.t <= now + 600000 && !(hide && hide.test(n.title))).sort((a, b) => b.t - a.t)
      .map((n) => ({ id: 'h:' + (n.link || n.title), layer: 'news', level: 0, t: n.t, title: n.title, sub: n.site, src: 'News feeds', link: n.link }));
  }
  const had = new Set();
  return rows.map((e) => {
    if (e.layer !== 'news' || !(e.news || [])[0]) return e;
    const news = hide ? e.news.filter((n) => !hide.test(n.title)) : e.news;
    if (!news.length) return null;
    const n = news.slice().sort((a, b) => b.t - a.t)[0], more = news.length - 1;
    if (had.has(n.title)) return null; // one headline about two countries
    had.add(n.title);
    return { ...e, head: n, title: n.title, sub: n.site + (more ? ', ' + more + ' more about ' + wwCountryName(e.iso) : ''), t: n.t };
  }).filter(Boolean);
}

// What is near home: events within 500 km in the last day (7 days on a 7-day tile), nearest first.
const WW_NEAR_KM = 500;
function wwNear(list) {
  const o = worldHome();
  return !o ? [] : list.filter((e) => !e.timeless && e.lat != null && e.layer !== 'news').map((e) => ({ e, km: wwKm(o.lat, o.lon, e.lat, e.lon) })).filter((x) => x.km <= WW_NEAR_KM).sort((a, b) => a.km - b.km);
}
function wwNearSheet(near) {
  openSheet('Near ' + (worldHome() || {}).name, async () => [{ heading: 'Within ' + WW_NEAR_KM + ' km, nearest first' },
    ...(near.length ? near.slice(0, 60).map((x) => ({ ...wwRow(x.e), sub: [Math.round(x.km) + ' km away', x.e.sub, wwAgo(x.e.t)].filter(Boolean).join(' \u00b7 ') })) : [{ title: 'Nothing reported', icon: 'check', stay: true }]),
    ...(near.length > 60 ? [{ title: '+' + (near.length - 60) + ' more', icon: 'list', stay: true }] : []),
    { heading: 'Good to know' }, { title: 'Not an official warning', sub: 'Check your local authorities', icon: 'file', stay: true }]);
}

function wwFeedSheet(layers, filter) {
  wwSee(['feed', ...layers]);
  openSheet(filter ? WW_LAYERS[filter][0] + ', last 24 hours' : 'Everything, last 24 hours', async () => {
    const list = wwFeedRows(layers, filter);
    const head = filter ? [{ title: 'Show every kind', icon: 'list', tap: () => setTimeout(() => wwFeedSheet(layers), 0) }]
      : layers.map((l) => ({ title: WW_LAYERS[l][0], sub: list.filter((e) => e.layer === l).length + ' in 24 h', icon: 'layers', tap: () => setTimeout(() => wwFeedSheet(layers, l), 0) }));
    return [...head, { heading: 'Newest first' }, ...list.slice(0, 120).map(wwRow), { heading: 'Sources', note: WW_CREDITS.map((c) => c[0]).join(' \u00b7 ') }];
  });
}

/* ---------- Live news channels, played by the app's own player (streams.js) ---------- */

function wwChannels(t) {
  const own = String((t && t.channels) || '').split('\n').map(wwParseChannel).filter(Boolean);
  const shown = t && Array.isArray(t.shownChannels) && t.shownChannels.length ? new Set(t.shownChannels) : null;
  return [...WW_LIVE.filter((c) => !shown || shown.has(c[1])), ...own];
}
// A line someone types: "Name | channel" where the channel is a YouTube channel id or address, or a Twitch name or address.
function wwParseChannel(line) {
  const [a, b] = String(line).split('|').map((s) => s.trim());
  const what = b || a, name = b ? a : '';
  if (!what) return null;
  let m = what.match(/(?:youtube\.com\/channel\/)?(UC[A-Za-z0-9_-]{22})\b/);
  if (m) return ['youtube', m[1], name || 'YouTube channel'];
  m = what.match(/^(?:https?:\/\/)?(?:www\.)?twitch\.tv\/([A-Za-z0-9_]{3,25})\b/i) || what.match(/^twitch[: ]+([A-Za-z0-9_]{3,25})$/i);
  if (m) return ['twitch', m[1].toLowerCase(), name || m[1]];
  return null;
}
// The channels last watched on this screen, newest first: a Live news tile shows them first.
const WW_LAST = 'cc-worldlive-last';
const wwLastPlayed = () => { try { const l = JSON.parse(localStorage.getItem(WW_LAST) || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; } };
// Which channels are live and what is on. Each channel is a page to read from YouTube, so nothing is asked until someone taps
// "Check what's live", or, with that setting on, for the 4 watched last. An answer counts for half an hour.
const wwOnAir = {}; // channel id -> { at, live (undefined: it did not answer), title }
const WW_AIR_MS = 30 * 60000;
const wwAir = (id) => { const s = wwOnAir[id]; return s && Date.now() - s.at < WW_AIR_MS ? s : null; };
const wwAirQueue = []; // ids still to ask, one at a time, whichever tile asked
const wwAirTiles = new Set(); // the Live news tiles on screen: each draws itself again and says whether it is still there
let wwAsking = false;
const wwAirDraw = () => { for (const f of wwAirTiles) if (!f()) wwAirTiles.delete(f); return wwAirTiles.size > 0; };
// Asks for these channels, those with an answer from the last 5 minutes left out; says how many it will ask.
function wwAskLive(channels) {
  const todo = channels.filter((c) => c[0] === 'youtube' && !wwAirQueue.includes(c[1]) && !(wwOnAir[c[1]] && Date.now() - wwOnAir[c[1]].at < 5 * 60000));
  wwAirQueue.push(...todo.map((c) => c[1]));
  if (todo.length) wwAirDraw();
  if (!wwAsking) wwAskNext();
  return todo.length;
}
async function wwAskNext() {
  wwAsking = true;
  while (wwAirQueue.length) {
    if (!wwAirDraw()) { wwAirQueue.length = 0; break; } // no Live news tile is on screen any more: stop asking
    const id = wwAirQueue[0];
    let r = null;
    try { r = (await api('do', { service: 'worldwatch', action: 'live', args: { id, check: true } })).result; } catch (e) { /* it did not answer */ }
    wwOnAir[id] = { at: Date.now(), live: r && r.video ? true : r && r.known ? false : undefined, title: (r && r.title) || '' };
    wwAirQueue.shift();
  }
  wwAsking = false;
  wwAirDraw();
}
async function wwPlay(ch) {
  const [p, id, name] = ch;
  try { localStorage.setItem(WW_LAST, JSON.stringify([id, ...wwLastPlayed().filter((x) => x !== id)].slice(0, 20))); } catch (e) { /* storage off: the usual order stays */ }
  if (p === 'twitch') return stWatch({ p: 'twitch', name: id, display: name, title: name + ' (live)' });
  toast('Finding ' + name + '\u2019s live stream\u2026');
  const r = await act('worldwatch', 'live', { id });
  if (r && r.video) stWatch({ p: 'youtube', name: id, display: name, video: r.video, title: name + ' (live)', since: Date.now() });
  else stWatch({ p: 'youtube', name: id, display: name, title: name + ' (live)', live: true });
}

/* ---------- Markets ---------- */

function wwQuoteText(q) {
  const v = q.unit === '$' ? '$' + q.value.toLocaleString(undefined, { minimumFractionDigits: q.places, maximumFractionDigits: q.places }) : q.unit === '%' ? q.value.toFixed(2) + '%' : q.value.toLocaleString(undefined, { minimumFractionDigits: q.places, maximumFractionDigits: q.places });
  const c = q.unit === '%' ? (q.change >= 0 ? '+' : '') + q.change.toFixed(2) + ' pts' : (q.change >= 0 ? '+' : '') + q.change.toFixed(2) + '%';
  return [v, c];
}
// A price's past as a line, in a 100 x 30 box stretched to fit: [the line, the area under it].
function wwPastPath(past) {
  const lo = Math.min(...past), hi = Math.max(...past), at = (v, i) => (i / (past.length - 1) * 100).toFixed(2) + ' ' + (28 - (hi > lo ? (v - lo) / (hi - lo) : 0.5) * 26).toFixed(2);
  const line = 'M' + past.map(at).join('L');
  return [line, line + 'L100 30L0 30Z'];
}
function wwPastChart(q, cls) {
  const [line, area] = wwPastPath(q.past), svg = worldEl('svg', { class: cls, viewBox: '0 0 100 30', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  worldEl('path', { d: area, class: 'area' }, svg);
  worldEl('path', { d: line, class: 'line' }, svg);
  return svg;
}
// A price pop-up set from the price's own page: a line on the Markets tile, as typed in its settings.
const wwAlertKey = (q) => String(q.label).toLowerCase();
function wwAlertRow(q, t, redo) {
  const mine = wwPriceAlerts(t).filter((a) => a.name === wwAlertKey(q) || a.name === String(q.symbol || '').toLowerCase()), text = (v) => wwQuoteText({ ...q, value: v })[0];
  const places = q.unit === '$' && q.value > 1000 ? 0 : q.places, round = (v) => Number(v.toFixed(places));
  const keep = (lines) => { t.prices = lines.join('\n'); if (!t.prices) delete t.prices; save(); redo(); };
  const lines = () => String(t.prices || '').split('\n').map((s) => s.trim()).filter(Boolean);
  return h('div.wwAlertSet', null, h('b', null, 'Pop-up at a price'),
    h('div.wwAlertPills', null, [-10, -5, -2, 2, 5, 10].map((p) => { const v = round(q.value * (1 + p / 100)); return h('button.pill.quiet', { onclick: () => { keep([...lines(), q.label + (p > 0 ? ' above ' : ' below ') + v]); toast('A pop-up when it is ' + (p > 0 ? 'above ' : 'below ') + text(v) + ', while a Markets tile shows.'); } }, (p > 0 ? 'Above ' : 'Below ') + text(v)); })),
    ...mine.map((a) => h('div.wwAlertHas', null, h('span', null, 'Set: ' + (a.up ? 'above ' : 'below ') + text(a.limit)), h('button.pill.quiet', { onclick: () => keep(lines().filter((l) => { const x = wwPriceAlerts({ prices: l })[0]; return !(x && x.name === a.name && x.up === a.up && x.limit === a.limit); })) }, 'Remove'))));
}

// Money at the ECB's rate of the day, for the rates already read. Worked out here; the last pair is kept on this screen.
const WW_MONEY = 'cc-world-money', WW_MONEY_FIRST = ['GBP', 'USD', 'EUR', 'JPY', 'CAD', 'AUD', 'CHF', 'PLN'];
function wwMoney(amount, from, to, rates) {
  const r = (c) => (c === 'EUR' ? 1 : rates[c] ? rates[c][0] : 0);
  return r(from) && r(to) ? amount / r(from) * r(to) : null;
}
function wwMoneySheet() {
  wwSee(['markets']);
  const m = (wwD() || {}).markets, at = popup('Convert money');
  if (!m || !m.rates || !m.rates.USD) { at.body.append(h('p.sub', null, 'The ECB\u2019s rates are not here yet. Try again in a minute.')); return; }
  const all = ['EUR', ...Object.keys(m.rates)].sort((a, b) => { const x = WW_MONEY_FIRST.indexOf(a), y = WW_MONEY_FIRST.indexOf(b); return (x < 0 ? 99 : x) - (y < 0 ? 99 : y) || (a < b ? -1 : 1); });
  let from = 'GBP', typed = '';
  try { const k = localStorage.getItem(WW_MONEY); if (all.includes(k)) from = k; } catch (e) { /* storage off */ }
  if (!all.includes(from)) from = 'EUR';
  const show = (v, c) => { try { return v.toLocaleString(undefined, { style: 'currency', currency: c, currencyDisplay: 'code' }); } catch (e) { return c + ' ' + v.toFixed(2); } };
  const sum = h('b.wwMoneySum'), list = h('div.wwMoneyList'), pick = h('select', { 'aria-label': 'From', onchange: (e) => { from = e.target.value; try { localStorage.setItem(WW_MONEY, from); } catch (x) { /* storage off */ } draw(); } }, all.map((c) => h('option', { value: c, selected: c === from }, c)));
  const draw = () => {
    const n = Number(typed || 1);
    setText(sum, (typed || '1') + ' ' + from);
    list.replaceChildren(...all.filter((c) => c !== from).map((c) => [c, wwMoney(n, from, c, m.rates)]).filter((x) => x[1] !== null).map(([c, v]) => h('button.wwMoneyRow', { 'aria-label': 'Copy ' + show(v, c), onclick: () => copyText(show(v, c)) }, h('span', null, c), h('b', null, show(v, c).replace(/^[A-Z]{3}\s?/, '')))));
  };
  const key = (k) => h('button.wwKey', { 'aria-label': k === '<' ? 'Delete' : k, onclick: () => { typed = k === '<' ? typed.slice(0, -1) : k === '.' ? (typed.includes('.') ? typed : (typed || '0') + '.') : typed.replace('.', '').length >= 9 ? typed : (typed === '0' ? '' : typed) + k; draw(); } }, k === '<' ? icon('back') : k);
  at.body.append(h('div.wwMoney', null, h('div.wwMoneyIn', null, h('div.wwMoneyTop', null, sum, pick), h('div.wwKeys', null, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '<'].map(key))), list),
    h('p.sub', null, 'European Central Bank reference rates, ' + (m.ratesDay ? new Date(m.ratesDay + 'T12:00').toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : 'the latest') + '. Your bank or card will use its own. Tap one to copy it.'));
  draw();
}

function wwQuoteSheet(q, t) {
  const [v, c] = wwQuoteText(q), show = (x) => wwQuoteText({ ...q, value: x })[0], day = (s) => new Date(s + 'T12:00:00').toLocaleDateString([], { day: 'numeric', month: 'short' });
  const at = popup(q.label), box = h('div.wwPast' + (q.change > 0 ? '.up' : q.change < 0 ? '.down' : ''), null, h('div.wwPastNow', null, h('b', null, v), h('span.wwQChange', null, c)));
  if (q.past) box.append(wwPastChart(q, 'wwPastLine'), h('div.wwPastDays', null, h('span', null, day(q.pastFrom)), h('span', null, 'Low ' + show(Math.min(...q.past)) + ' \u00b7 High ' + show(Math.max(...q.past))), h('span', null, day(q.pastTo))));
  box.append(h('p.sub', null, (q.past ? 'About 90 days, one price a day. ' : 'No chart: its source gives only today\u2019s price. ') + q.note + '. Prices can be delayed. Not investment advice.'));
  at.body.append(box);
  if (!t || t.type !== 'worldmarkets' || q.unit === '%') return;
  let set = wwAlertRow(q, t, redo);
  function redo() { const next = wwAlertRow(q, t, redo); set.replaceWith(next); set = next; }
  at.body.append(set);
}
// "Bitcoin above 100000", one a line: a price pop-up.
function wwPriceAlerts(t) {
  return String((t && t.prices) || '').split('\n').map((line) => { const m = line.trim().match(/^(.+?)\s+(above|over|below|under)\s+[$\u00a3\u20ac]?([\d,]*\.?\d+)\s*%?$/i); return m ? { name: m[1].toLowerCase(), up: /above|over/i.test(m[2]), limit: Number(m[3].replace(/,/g, '')) } : null; }).filter(Boolean);
}
const wwOwnSymbols = (t) => String((t && t.symbols) || '').toUpperCase().split(/[\s,;]+/).filter(Boolean);
// The quotes a tile has: everyone's, and its own symbols; and those it shows, when only some are ticked (shown).
const wwQuotesAll = (d, t) => (((wwD(d) || {}).markets || {}).quotes || []).filter((q) => !q.own || wwOwnSymbols(t).includes(q.symbol));
const wwQuotes = (d, t) => { const all = wwQuotesAll(d, t), some = Array.isArray(t && t.shown) && t.shown.length ? all.filter((q) => t.shown.includes(q.label)) : []; return some.length ? some : all; };
function wwMarketsBody(node, t, spot) {
  node.classList.toggle('low', spot.h <= 2); // tighter, so a low tile shows whole prices
  node.classList.toggle('mid', spot.h === 3);
  const grid = h('div.wwQuotes'), note = h('p.wwNote.sub'), setup = h('div.wwSetup', { hidden: true });
  node.append(grid, note);
  let key = '';
  return (d) => {
    const x = wwD(d) || {}, m = x.markets, err = x.status && x.status.markets && x.status.markets.error;
    const k = JSON.stringify([m && m.quotes, x.keys, err]);
    if (k === key) return;
    key = k;
    grid.replaceChildren(...wwQuotes(d, t).map((q) => {
      const [v, c] = wwQuoteText(q);
      return h('button.wwQuote' + (q.change > 0 ? '.up' : q.change < 0 ? '.down' : ''), { onclick: () => wwQuoteSheet(q, t) },
        h('span.wwQLabel', null, q.label), h('b.wwQValue', null, v), h('span.wwQChange', null, c), q.past ? wwPastChart(q, 'wwSpark') : null);
    }));
    const need = m && x.keys && typeof connSetupButton === 'function' ? [!x.keys.fred && 'wwfred', !x.keys.finnhub && 'wwfinnhub'].filter(Boolean) : [];
    setup.replaceChildren(...need.map((id) => connSetupButton(id)));
    setup.hidden = !need.length;
    trWhole(grid);
    grid.append(setup); // after the prices, so it never takes their place
    const missing = x.keys ? [!x.keys.fred && 'FRED', !x.keys.finnhub && 'Finnhub'].filter(Boolean) : [];
    setText(note, !m ? (err ? 'Markets: ' + err : 'Reading the markets\u2026') : missing.length ? 'Add free ' + missing.join(' and ') + ' keys in Connections for indexes, oil, yields and funds.' : 'Rates and prices can be delayed. Not investment advice.');
  };
}

/* ---------- The World Watch tile ---------- */

const WW_CHECK_LIVE = ['checkLive', 'Check by itself which of the 4 channels you watched last are live (a page each from YouTube, every half hour while the tile shows)', 'check'];
const WW_ASK_FIRST = ['askFirst', 'Ask before opening a headline: on the PC, on your phone, or later', 'check'];
const WW_TILE_STATE = new Map(); // tile id -> { at (null: live), playing } for the timeline, kept while the panel runs

TYPES.worldwatch = {
  fields: [['label', 'Title', 'text'],
    ['view', 'View', 'select', () => Object.entries(WW_VIEWS).map(([k, v]) => [k === 'overview' ? '' : k, v.name])],
    ['range', 'Time range', 'select', () => [['', 'Last 24 hours'], ['7d', 'Last 7 days']], (t) => !(WW_VIEWS[wwView(t)].noMap)],
    ['noQuakes', 'Earthquakes', 'checkOff', null, (t) => wwView(t) === 'overview'], ['noNatural', 'Disasters (GDACS, NASA)', 'checkOff', null, (t) => wwView(t) === 'overview'],
    ['noFires', 'Fires', 'checkOff', null, (t) => wwView(t) === 'overview'], ['noConflict', 'Conflict', 'checkOff', null, (t) => wwView(t) === 'overview'],
    ['protests', 'Protests', 'check', null, (t) => wwView(t) === 'overview'], ['noWeather', 'Severe weather', 'checkOff', null, (t) => wwView(t) === 'overview'],
    ['region', 'Aircraft region', 'select', () => Object.entries(WW_REGIONS).map(([k, v]) => [k === 'europe' ? '' : k, v[0]]), (t) => wwView(t) === 'sky'],
    ['feeds', 'News feeds', 'checks', () => WW_FEEDS],
    ['channels', 'More live channels, one a line: Name | YouTube channel id or address, or twitch.tv/name', 'textarea', null, (t) => wwView(t) === 'live'],
    [...WW_CHECK_LIVE, null, (t) => wwView(t) === 'live'],
    ['noTicker', 'Ticker of the latest', 'checkOff'], ['tickerStep', 'Show one at a time instead of sliding (easier on the PC)', 'check', null, (t) => !t.noTicker],
    ['mapArea', 'The map shows', 'select', () => worldAreas(), (t) => !WW_VIEWS[wwView(t)].noMap && wwView(t) !== 'sky'], ['mapFill', 'Fill the whole space with the map (its edges can be cut)', 'check', null, (t) => !WW_VIEWS[wwView(t)].noMap],
    WW_ASK_FIRST,
    ['noPopRed', 'Pop-up for red alerts and earthquakes of 6.5 or more', 'checkOff'],
    ['watch', 'Watch list: country codes, separated by commas (gb, ua, jp). News of these pops up', 'text'],
    ['noPopWatch', 'Pop-up for watched countries', 'checkOff', null, (t) => wwWatchList(t).length > 0],
    ['areas', 'Watch areas, one a line: Name, latitude, longitude, km (Kyiv, 50.45, 30.52, 300)', 'textarea'],
    ['noPopAreas', 'Pop-up for something new in a watch area', 'checkOff', null, (t) => wwAreas(t).length > 0]],
  share: ['view', 'range', 'noQuakes', 'noNatural', 'noFires', 'noConflict', 'protests', 'noWeather', 'region', 'feeds', 'noTicker', 'tickerStep', 'mapArea', 'mapFill', 'askFirst', 'noPopRed', 'noPopWatch', 'noPopAreas'],
  compact: { label: 'World Watch', icon: 'globe', when: (s) => s.w <= 4 && s.h <= 2, summary: (d) => { wwSee(['natural', 'fires', 'quakes']); return wwSummary(d); } },
  build(t, node, spot) {
    const view = wwView(t);
    if (view === 'markets') return wwSimpleTile(t, node, 'Markets', 'gauge', wwMarketsBody, spot);
    if (view === 'live') return wwLiveTile(t, node, spot);
    node.classList.add('wwTile');
    node.classList.toggle('narrow', spot.w <= 7);
    node.classList.toggle('noTicker', !!t.noTicker || spot.h <= 3);
    node.classList.toggle('noSide', spot.w <= 5);
    const state = WW_TILE_STATE.get(t.id) || { at: null, playing: false };
    WW_TILE_STATE.set(t.id, state);
    const sub = h('span.sub');
    const viewBtn = h('button.pill.quiet.wwViewBtn', { onclick: () => wwViewSheet(t) }, icon(WW_VIEWS[view].icon), h('span', null, WW_VIEWS[view].name));
    const countryBtn = h('button.round.wwRound', { 'aria-label': 'Countries', onclick: () => wwCountryPicker() }, icon('flag'));
    if (spot.w >= 12) viewBtn.replaceChildren(icon('more')); // the views are chips beside it: this one keeps the rest
    // A wide tile has room in its title row for the watched countries and every view, one tap each.
    const strip = spot.w >= 12 ? h('div.wwStrip.noSwipe', null,
      ...wwWatchList(t).filter((iso) => WW_BY_ISO[iso]).slice(0, 4).map((iso) => h('button.pill.quiet', { onclick: () => wwCountryPage(iso) }, icon('flag'), wwCountryName(iso))),
      ...Object.entries(WW_VIEWS).map(([k, v]) => h('button.pill.quiet' + (k === view ? '.on' : ''), { onclick: () => wwSetView(t, k) }, icon(v.icon), v.name))) : null;
    const base = view === 'sky' ? wwRegionBox(wwRegion(t)) : worldAreaBox(t.mapArea, [0, 6, 360, 144]);
    const svg = wwMap('', base);
    if (t.mapFill) svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
    const air = worldEl('g', { class: 'wwAirLayer' }, svg);
    const lines = worldEl('g', { class: 'wwLines' }, svg);
    const marks = worldEl('g', null, svg);
    const homeMark = worldEl('g', null, svg);
    const empty = h('p.wwEmpty', { hidden: true });
    const legend = h('div.wwLegend');
    // The timeline: a bar per hour (24 h) or per 6 hours (7 days), a handle to go back in time, and Play.
    const bars = h('div.wwBars'), handle = h('i.wwHandle'), when = h('span.wwWhen');
    const play = h('button.round.wwPlay', { 'aria-label': 'Play the timeline', onclick: () => togglePlay() }, icon('play'));
    const scrub = h('div.wwScrub.noSwipe', null, bars, handle);
    const timeline = h('div.wwTimeline', null, play, scrub, when);
    const side = h('div.wwSide');
    const track = h('div.wwTrack');
    const mapBox = h('div.wwMapBox', null, svg, legend, empty);
    node.append(h('div.top', null, icon('globe'), h('b', null, t.label || 'World Watch'), sub, strip, viewBtn, countryBtn),
      h('div.wwBody', null, h('div.wwMapCol', null, mapBox, timeline), side),
      h('div.wwTicker' + (t.tickerStep ? '.step' : ''), null, track));
    const stepOn = t.tickerStep ? worldStep(node, track) : null;
    const timed = view !== 'resources' && view !== 'military' && view !== 'sea' && view !== 'sky';
    timeline.hidden = !timed;

    const range = () => wwRange(t);
    const windowNow = () => { const to = state.at || Date.now(); return [Date.now() - range(), to]; };
    const setAt = (clientX) => {
      const r = scrub.getBoundingClientRect(), f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      state.at = f > 0.985 ? null : Date.now() - range() + f * range();
      draw(S.data);
    };
    scrub.addEventListener('pointerdown', (ev) => {
      state.playing = false; scrub.setPointerCapture(ev.pointerId); setAt(ev.clientX);
      const move = (e2) => setAt(e2.clientX);
      const up = () => { scrub.removeEventListener('pointermove', move); scrub.removeEventListener('pointerup', up); scrub.removeEventListener('pointercancel', up); };
      scrub.addEventListener('pointermove', move); scrub.addEventListener('pointerup', up); scrub.addEventListener('pointercancel', up);
    });
    function togglePlay() {
      state.playing = !state.playing;
      if (state.playing) { state.at = Date.now() - range(); step(); } else draw(S.data);
    }
    // Play runs the whole range in about 12 seconds, at 8 frames a second.
    function step() {
      if (!state.playing || !node.isConnected) return;
      state.at = (state.at || Date.now()) + range() / 96;
      if (state.at >= Date.now()) { state.at = null; state.playing = false; }
      draw(S.data);
      if (state.playing) setTimeout(step, 125);
    }
    track.addEventListener('click', (ev) => {
      const item = ev.target.closest('.wwTick'), e = item && lastList.find((x) => x.id === item.dataset.id);
      if (e) wwEventSheet(e);
    });

    let lastList = [], marksKey = '', sideKey = '', tickerKey = '', barsKey = '', hotLane = '', stateKey = '';
    const zoom = worldZoom(svg, mapBox, { key: 'ww:' + t.id + ':' + view, base, max: view === 'sky' ? 6 : 12, onZoom: () => { marksKey = stateKey = ''; draw(S.data); } });
    const draw = (d) => {
      const x = wwD(d), layers = wwLayers(t);
      wwSeeTile(t);
      if (view === 'military' || view === 'resources') wwPlaces();
      const box = svg.getBoundingClientRect();
      const now = wwState(d, state.at, state.playing, hotLane, svg.getAttribute('viewBox'), Math.round(box.width), Math.round(box.height), view === 'sky' ? Math.floor(Date.now() / 10000) : 0);
      if (now === stateKey) return;
      stateKey = now;
      const [from, to] = windowNow();
      let list = view === 'sky' ? (layers.includes('sats') ? wwSatellites(d) : []) : wwEvents(d, layers, from, to);
      if (view === 'military' || view === 'resources') list = list.slice().sort(wwRank).slice(0, view === 'resources' ? 600 : 3100);
      lastList = list;
      // Status line: when last read and any source with a problem.
      const st = (x && x.status) || {};
      const errs = Object.entries(st).filter(([k, v]) => v.error && wwSourceOf(layers).includes(k)).map(([k, v]) => wwSourceName(k) + ': ' + v.error);
      const latest = Math.max(0, ...wwSourceOf(layers).map((k) => (st[k] && st[k].at) || 0));
      const fixed = { military: 'Wikidata', resources: 'WRI power plant database', sea: 'The busiest shipping chokepoints' }[view];
      setText(sub, fixed ? fixed : !x ? 'Starting\u2026' : (latest ? 'Updated ' + wwAgo(latest) : 'Reading\u2026') + (errs.length ? ' \u00b7 ' + errs[0] : '') + (state.at ? ' \u00b7 showing up to ' + wwClock(state.at) : ''));
      const nightUrl = view === 'sky' || view === 'overview' ? issNight() : '';
      if (svg.wwNight.getAttribute('href') !== nightUrl) svg.wwNight.setAttribute('href', nightUrl);
      // Marks: drawn again only when what shows changes.
      const home = worldHome();
      const key = list.length + '|' + list.map((e) => e.id + e.level).join(',').length + '|' + (list[0] ? list[0].id : '') + '|' + Math.round(box.width) + '|' + svg.getAttribute('viewBox') + '|' + hotLane + '|' + (home ? home.lat + ',' + home.lon : '') + '|' + (view === 'sky' ? Math.floor(Date.now() / 10000) : state.at ? Math.round(state.at / 60000) : '') + '|' + wwPlacesState;
      if (key !== marksKey) {
        marksKey = key;
        if (view === 'sky') setText(legend, ''), wwDrawAircraft(air, d, wwRegion(t));
        wwDrawLines(lines, view, layers, list, hotLane);
        wwDrawMarks(marks, svg, list, (items) => wwClusterSheet(items));
        homeMark.replaceChildren();
        if (home) { const m = svg.getScreenCTM(); worldEl('circle', { cx: home.lon + 180, cy: 90 - home.lat, r: 4.5 / ((m && m.a) || 4), class: 'wwHome' }, homeMark); }
        for (const a of wwAreas(t)) worldEl('circle', { cx: a.lon + 180, cy: 90 - a.lat, r: a.km / 111, class: 'wwArea' }, homeMark);
        legend.replaceChildren(...layers.map((l) => h('span', { style: { '--c': WW_LAYERS[l][1] } }, h('i.' + WW_LAYERS[l][2]), WW_LAYERS[l][0])));
      }
      empty.hidden = list.length > 0;
      setText(empty, view === 'military' || view === 'resources' ? (wwPlacesState === 'failed' ? 'The places list could not be loaded.' : 'Loading the places\u2026')
        : view === 'sky' ? (x && st.sats && st.sats.error ? 'Satellites: ' + st.sats.error : 'Reading orbits and aircraft\u2026')
          : !x ? 'Starting World Watch\u2026' : errs.length && !latest ? 'The sources are not answering right now (' + errs.map((s) => s.split(':')[0]).join(', ') + '). World Watch keeps trying.' : layers.includes('conflict') || layers.includes('protests') ? 'Nothing reported yet. Conflict and protest reports fill in over the first hour.' : 'Nothing to show in this stretch of time.');
      node.classList.toggle('wwTrouble', !fixed && errs.length > 0); // a narrow tile has room for this line only when it matters
      drawBars(d, layers, list);
      drawSide(d, list, layers);
      drawTicker(list);
    };
    function drawBars(d, layers, list) {
      if (!timed) return;
      const n = range() > 86400000 ? 28 : 24, size = range() / n, start = Date.now() - range();
      const counts = new Array(n).fill(0), severe = new Array(n).fill(0);
      const all = state.at ? wwEvents(d, layers, start, Date.now()) : list;
      for (const e of all) {
        if (e.timeless) continue;
        const i = Math.min(n - 1, Math.max(0, Math.floor((e.t - start) / size)));
        counts[i] += e.count ? Math.min(10, Math.ceil(e.count / 5)) : 1;
        if (e.level === 2) severe[i]++;
      }
      const most = Math.max(1, ...counts), k = counts.join(',') + severe.join(',');
      if (k !== barsKey) {
        barsKey = k;
        bars.replaceChildren(...counts.map((c, i) => h('i' + (severe[i] ? '.sev' : ''), { style: { height: Math.max(4, (c / most) * 100).toFixed(0) + '%' } })));
      }
      const f = state.at ? (state.at - start) / range() : 1;
      const cut = (f * 100).toFixed(2) + '%';
      if (handle.style.left !== cut) { handle.style.left = cut; bars.style.setProperty('--cut', cut); }
      if (scrub.classList.contains('back') !== !!state.at) scrub.classList.toggle('back', !!state.at);
      setText(when, state.at ? wwClock(state.at) : range() > 86400000 ? '7 days' : '24 h');
      setIcon(play.firstChild, state.playing ? 'pause' : 'play');
    }
    function drawSide(d, list, layers) {
      if (node.classList.contains('noSide')) return;
      const air = wwD(d) && wwD(d).aircraft && wwD(d).aircraft[wwRegion(t)];
      const counts = layers.map((l) => [l, l === 'aircraft' ? (air ? air.total : 0) : list.filter((e) => e.layer === l).length]);
      const top = list.filter((e) => !e.timeless).sort(wwRank).slice(0, 3);
      const timeless = list.length && list[0].timeless;
      const near = timeless || view === 'sky' || !worldHome() ? null : wwNear(list);
      const k = JSON.stringify([counts, near && near.length, top.map((e) => e.id + e.t), view === 'news' ? (wwD(d) || {}).news && wwD(d).news.length : 0, air && air.t, hotLane]);
      if (k === sideKey) return;
      sideKey = k;
      const kids = [h('div.wwCounts', null, ...counts.map(([l, n]) => h('button.wwCount', { style: { '--c': WW_LAYERS[l][1] }, onclick: () => (timeless ? wwClusterSheet(list.filter((e) => e.layer === l)) : wwFeedSheet(layers, l)) },
        h('b', null, n.toLocaleString()), h('span', null, WW_LAYERS[l][0]))),
      near ? h('button.wwCount.near', { style: { '--c': 'var(--accent)' }, 'aria-label': 'Within ' + WW_NEAR_KM + ' km of ' + worldHome().name, onclick: () => wwNearSheet(wwNear(lastList)) }, h('b', null, String(near.length)), h('span', null, 'Near you')) : null)];
      if (view === 'news') {
        const news = ((wwD(d) || {}).news || []).slice(0, 12);
        kids.push(h('div.wwHeadlines', null, ...news.map((n) => h('button.wwItem', { onclick: () => wwHeadline(n) }, h('span', null, n.title), h('span.sub', null, n.site + ' \u00b7 ' + wwAgo(n.t))))));
      } else if (view === 'sea') {
        kids.push(h('div.wwLanes', null, ...WW_LANES.map(([id, name, colour, pts]) => h('button.wwLaneBtn' + (hotLane === id ? '.on' : ''), { style: { '--c': colour }, onclick: () => {
          hotLane = hotLane === id ? '' : id; sideKey = ''; marksKey = '';
          if (hotLane) { const xs = pts.map((p) => p[0] + 180), ys = pts.map((p) => 90 - p[1]), w = Math.max(...xs) - Math.min(...xs), hh = Math.max(...ys) - Math.min(...ys);
            const W = Math.max(w + 16, (hh + 16) * 2.5), cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
            if (w < 300) zoom.set([cx - W / 2, cy - W / 5, W, W / 2.5]); else zoom.reset(); } else zoom.reset();
          draw(S.data);
        } }, h('i'), h('span', null, name)))),
          h('p.wwNote.sub', null, 'Main routes and their chokepoints, a sketch rather than live ships (those need a paid feed). Tap a chokepoint on the map for what is happening near it.'));
      } else if (view === 'sky') {
        const a = wwD(d) && wwD(d).aircraft && wwD(d).aircraft[wwRegion(t)];
        kids.push(h('div.wwCard', null, h('span.wwLabel', null, 'Aircraft over ' + WW_REGIONS[wwRegion(t)][0]), h('b.wwBig', null, a ? a.total.toLocaleString() : '\u2013'),
          h('span.sub', null, a ? 'OpenSky Network, ' + wwAgo(a.t) : 'Reading the OpenSky Network\u2026')));
      } else if (!timeless) {
        kids.push(...top.map((e) => h('button.wwCard.lv' + e.level, { style: { '--c': WW_LAYERS[e.layer][1] }, onclick: () => wwEventSheet(e) },
          h('span.wwLabel', null, WW_LAYERS[e.layer][0] + ' \u00b7 ' + wwAgo(e.t)), h('b.wwTitle', null, e.title), h('span.sub', null, e.sub || ''))));
        if (!top.length) kids.push(h('p.wwNote.sub', null, 'All quiet in this stretch of time.'));
      } else {
        kids.push(h('p.wwNote.sub', null, view === 'military' ? 'Military, air and naval bases listed on Wikidata. Tap a cluster to see them.' : 'The largest power plants of each kind (WRI). Tap one for its size and fuel.'));
      }
      side.replaceChildren(...kids);
      requestAnimationFrame(() => { const end = side.getBoundingClientRect().bottom + 1; for (const n of side.children) n.style.visibility = n.classList.contains('wwLanes') || n.getBoundingClientRect().bottom <= end ? '' : 'hidden'; });
    }
    function drawTicker(list) {
      if (node.classList.contains('noTicker')) return;
      const latest = list.filter((e) => !e.timeless).sort((a, b) => b.t - a.t).slice(0, 16);
      const k = latest.map((e) => e.id + e.level).join('|');
      track.querySelectorAll('.wwTick').forEach((n) => { const e = latest.find((y) => y.id === n.dataset.id); if (e) setText(n.lastChild, wwAgo(e.t)); });
      if (k === tickerKey) return;
      tickerKey = k;
      track.replaceChildren(...(stepOn ? [0] : [0, 1]).flatMap(() => latest.map((e) => h('button.wwTick.lv' + e.level, { 'data-id': e.id, style: { '--c': WW_LAYERS[e.layer][1] } },
        h('i'), h('span', null, e.title), h('span.sub', null, wwAgo(e.t))))));
      if (stepOn) stepOn(); else requestAnimationFrame(() => {
        const half = track.scrollWidth / 2;
        track.classList.toggle('still', half <= track.parentNode.clientWidth);
        track.style.setProperty('--dur', Math.max(24, half / 40) + 's');
      });
    }
    // Ages move on, satellites move and the companion is reminded what shows, even when no new reading comes in.
    let lastTick = 0;
    WORLD_TICKS.add(() => {
      if (!node.isConnected) return false;
      if (Date.now() - lastTick > (view === 'sky' ? 10000 : 60000) && !state.playing) { lastTick = Date.now(); draw(S.data); }
    });
    return draw;
  }
};
function wwSourceOf(layers) {
  const m = { quakes: ['quakes'], natural: ['gdacs', 'eonet'], fires: ['gdacs', 'firms', 'eonet'], conflict: ['gdelt'], protests: ['gdelt'], weather: ['weather'], news: ['news'], aircraft: ['aircraft'], sats: ['sats'] };
  return [...new Set(layers.flatMap((l) => m[l] || []))];
}
const wwSourceName = (k) => ({ gdacs: 'GDACS', eonet: 'NASA EONET', firms: 'FIRMS', weather: 'WMO', news: 'News', markets: 'Markets', aircraft: 'OpenSky', sats: 'CelesTrak', gdelt: 'GDELT' }[k] || k);
function wwSetView(t, k) { if (k === 'overview') delete t.view; else t.view = k; save(); layout(); }
function wwViewSheet(t) {
  openSheet('World Watch views', async () => [
    ...Object.entries(WW_VIEWS).map(([k, v]) => ({ title: v.name, icon: v.icon, active: wwView(t) === k, choice: true,
      tap: () => wwSetView(t, k) })),
    { heading: 'More' },
    { title: 'Everything, newest first', icon: 'list', tap: () => wwFeedSheet(WW_OVERVIEW.concat('news')) },
    { title: 'Country pages', icon: 'flag', tap: () => wwCountryPicker() },
    { title: 'Live news channels', icon: 'video', tap: () => wwLiveSheet(t) },
    ...(wwLater().length ? [{ title: 'Read later', sub: wwLater().length + ' kept', icon: 'clock', tap: () => setTimeout(wwLaterSheet, 0) }] : []),
    { title: 'Convert money', sub: 'At the ECB\u2019s rate of the day', icon: 'trSwap', tap: () => setTimeout(wwMoneySheet, 0) },
    { title: 'Sources and credits', icon: 'file', tap: () => wwCreditsSheet() }]);
}
function wwCreditsSheet() {
  openSheet('World Watch sources', async () => [...WW_CREDITS.map(([n, what]) => ({ title: n, sub: what, icon: 'file', stay: true })),
    { heading: 'About', note: 'World Watch reads free public sources from this PC, only while something shows them. It is for awareness, not an official warning: check your local authorities.' }]);
}
function wwLiveSheet(t) {
  openSheet('Live news channels', async () => [...wwChannels(t).map((c) => ({ title: c[2], sub: c[0] === 'twitch' ? 'Twitch' : 'YouTube', icon: 'video', tap: () => wwPlay(c) })),
    { heading: 'Your own', note: 'Add channels in the World Watch tile\u2019s settings (Live news channels view).' }]);
}
// A tile with a title and one body (markets).
function wwSimpleTile(t, node, name, ic, body, spot) {
  node.classList.add('wwTile', 'wwPlain');
  const sub = h('span.sub'), inner = h('div.wwPlainBody');
  node.append(h('div.top', null, icon(ic), h('b', null, t.label || name), sub, h('button.round.wwRound', { 'aria-label': 'Views', onclick: () => wwViewSheet(t) }, icon('more'))), inner);
  const update = body(inner, t, spot);
  return (d) => {
    wwSee(['markets']);
    const st = wwD(d) && wwD(d).status && wwD(d).status.markets;
    setText(sub, st && st.at ? 'Updated ' + wwAgo(st.at) : '');
    update(d);
  };
}
function wwLiveTile(t, node, spot) {
  node.classList.add('wwTile', 'wwPlain');
  const grid = h('div.wwLive'), hint = spot.w > 6 ? 'Tap a channel to watch' : spot.w > 4 ? 'Tap to watch' : '', sub = h('span.sub', null, hint);
  node.append(h('div.top', null, icon('video'), h('b', null, t.label || 'Live news'), sub,
    h('button.round.wwRound', { 'aria-label': 'Views', onclick: () => wwViewSheet(t) }, icon('more'))), grid);
  const last = wwLastPlayed(), place = (c) => { const i = last.indexOf(c[1]); return i < 0 ? 99 : i; };
  const channels = wwChannels(t).map((c, i) => [c, i]).sort((a, b) => place(a[0]) - place(b[0]) || a[1] - b[1]).map((x) => x[0]);
  const tube = channels.filter((c) => c[0] === 'youtube'); // Twitch is not asked
  const boxes = channels.map((c) => { const what = h('span.sub', { hidden: true }), b = h('button.wwChannel', { onclick: () => wwPlay(c) }, icon('video'), h('span', null, c[2]), what); return [c, b, what]; });
  grid.replaceChildren(...boxes.map((x) => x[1]));
  if (tube.length) node.querySelector('.wwRound').before(h('button.pill.quiet.wwCheck', { onclick: () => { if (!wwAskLive(tube) && !wwAirQueue.length) toast('Checked a moment ago.'); } }, spot.w > 5 ? 'Check what\u2019s live' : 'Check'));
  const born = Date.now();
  let drawn = '';
  const mark = () => {
    if (!node.isConnected && Date.now() - born > 3000) return false;
    const key = channels.map((c) => { const s = wwAir(c[1]); return (wwAirQueue.includes(c[1]) ? 'q' : '') + (s ? s.at : ''); }).join();
    if (key === drawn) return true;
    drawn = key;
    let live = 0, off = 0, mute = 0, wait = 0;
    for (const [c, b, what] of boxes) {
      const s = wwAir(c[1]), asking = wwAirQueue.includes(c[1]);
      b.classList.toggle('live', !!(s && s.live));
      b.classList.toggle('off', !!(s && s.live === false));
      if (asking) wait++; else if (s) { if (s.live) live++; else if (s.live === false) off++; else mute++; }
      setText(what, asking ? 'Checking\u2026' : !s ? '' : s.live ? s.title || 'Live now' : s.live === false ? 'Not live now' : 'Did not answer');
      what.hidden = !what.textContent;
    }
    setText(sub, wait ? 'Checking ' + wait + (wait === 1 ? ' channel\u2026' : ' channels\u2026') : live ? live + ' live now' : off ? (off === tube.length ? 'None live now' : 'None of ' + off + ' checked is live') : mute ? 'YouTube did not answer' : hint);
    if (!wait) trWhole(grid);
    return true;
  };
  wwAirTiles.add(mark);
  mark();
  trWhole(grid);
  // With the setting on, the 4 watched last are asked, and again each half hour while the tile shows.
  const auto = () => { if (t.checkLive) { const old = tube.slice(0, 4).filter((c) => !wwAir(c[1])); if (old.length) wwAskLive(old); } };
  requestAnimationFrame(() => { if (node.isConnected) auto(); });
  let lastTick = Date.now();
  WORLD_TICKS.add(() => { if (!node.isConnected) return false; if (Date.now() - lastTick > 60000) { lastTick = Date.now(); mark(); auto(); } });
  return () => {};
}
function wwSummary(d) {
  const now = Date.now(), list = wwEvents(d, ['quakes', 'natural', 'fires'], now - 86400000, now);
  const red = list.filter((e) => e.level === 2).length, b = list.filter((e) => e.layer === 'quakes').sort((a, c) => c.mag - a.mag)[0];
  return [red ? red + ' severe' : 'No severe alerts', b ? 'M' + b.mag.toFixed(1) + ' ' + String(b.place).replace(/^.* of /, '') : ''].filter(Boolean).join(' \u00b7 ');
}

/* ---------- More tiles: the feed, markets and live channels on their own ---------- */

const wwFeedLayers = (t) => (t && t.layers && t.layers.length ? t.layers : WW_OVERVIEW.concat('news'));
// Since when things count as new (newMark): the last touch before an hour or more without one. The marks stay after you
// touch the screen again, until the next such break. 0: no break yet. Kept on this screen.
const WW_TOUCH = 'cc-world-touch', WW_BREAK = 3600000;
let wwTouch = (() => { try { const x = JSON.parse(localStorage.getItem(WW_TOUCH) || 'null'); return x && x.last ? x : { last: Date.now(), since: 0 }; } catch (e) { return { last: Date.now(), since: 0 }; } })(), wwTouchKept = 0;
document.addEventListener('pointerdown', () => {
  const now = Date.now(), away = now - wwTouch.last > WW_BREAK;
  if (away) wwTouch.since = wwTouch.last;
  wwTouch.last = now;
  if (away || now - wwTouchKept > 60000) { wwTouchKept = now; try { localStorage.setItem(WW_TOUCH, JSON.stringify(wwTouch)); } catch (e) { /* storage off: until a reload */ } }
}, true);
const wwAwaySince = () => (Date.now() - wwTouch.last > WW_BREAK ? wwTouch.last : wwTouch.since);
TYPES.worldfeed = {
  fields: [['label', 'Title', 'text'], ['layers', 'Show', 'checks', () => WW_OVERVIEW.concat('news').map((l) => [l, WW_LAYERS[l][0]])], ['feeds', 'News feeds', 'checks', () => WW_FEEDS],
    ['range', 'Time range', 'select', () => [['', 'Last 24 hours'], ['7d', 'Last 7 days']]],
    ['newMark', 'Mark what came in since you last touched the screen', 'check'], WW_ASK_FIRST, ['hideWords', 'Leave out headlines with these words, separated by commas', 'text'],
    ['popRed', 'Pop-up for red alerts and earthquakes of 6.5 or more', 'check'], ['watch', 'Pop-up for these countries: codes, separated by commas (gb, ua, jp)', 'text'],
    ['words', 'Pop-up for headlines with these words, separated by commas. Your news feeds are then read every 15 minutes whatever page shows', 'text']],
  share: ['layers', 'feeds', 'range', 'popRed', 'newMark', 'askFirst'],
  compact: { label: 'World feed', icon: 'list', when: (s) => s.w <= 3 && s.h <= 2, summary: (d, t) => { const l = wwFeedLayers(t); wwSee(['feed', ...l]); const e = wwHeadlineRows(wwFeedRows(l))[0]; return e ? e.title : ''; } },
  build(t, node, spot) {
    node.classList.add('wwTile', 'wwPlain');
    const layers = () => wwFeedLayers(t);
    node.classList.toggle('narrow', spot.w <= 3); // its name, not a cut-off name and a count
    let filter = null;
    const sub = h('span.sub'), chips = h('div.wwChips'), list = h('div.wwFeed'), hide = wwWords(t.hideWords);
    // Only there while something is kept for later.
    const later = h('button.pill.quiet.wwLaterBtn', { hidden: true, title: 'Read later', onclick: () => wwLaterSheet() }, icon('clock'), h('span'));
    node.append(h('div.top', null, icon('list'), h('b', null, t.label || 'World feed'), sub, later), chips, list);
    let key = '', stateKey = '';
    const draw = (d) => {
      wwSee(['feed', ...layers()]);
      const kept = wwLater().length, since = t.newMark ? wwAwaySince() : 0;
      later.hidden = !kept; setText(later.lastChild, String(kept));
      const now = wwState(d, filter, since);
      if (now === stateKey) return;
      stateKey = now;
      const rows = wwHeadlineRows(wwFeedRows(layers(), filter, wwRange(t)), filter, wwRange(t), hide);
      const k = rows.slice(0, 60).map((e) => e.id + e.level).join('|') + filter + since, isNew = (e) => since && e.t > since, fresh = since ? rows.filter(isNew).length : 0;
      setText(sub, since ? (fresh ? fresh + ' new since ' : 'Nothing new since ') + (Date.now() - since < 86400000 ? trClock(since) : wwClock(since)) : rows.length + (t.range === '7d' ? ' in 7 days' : ' in 24 h'));
      if (k === key) { list.querySelectorAll('.wwItem').forEach((n) => { const e = rows.find((x) => x.id === n.dataset.id); if (e) setText(n.querySelector('.wwAge'), wwAgo(e.t)); }); return; }
      key = k;
      trWhole(list, rows.length);
      chips.replaceChildren(h('button.pill.quiet' + (!filter ? '.on' : ''), { onclick: () => { filter = null; draw(S.data); } }, 'All'),
        ...layers().map((l) => h('button.pill.quiet' + (filter === l ? '.on' : ''), { style: { '--c': WW_LAYERS[l][1] }, onclick: () => { filter = filter === l ? null : l; draw(S.data); } }, h('i.wwDot'), WW_LAYERS[l][0])));
      list.replaceChildren(...(rows.length ? rows.slice(0, 60).map((e) => h('button.wwItem.lv' + e.level + (isNew(e) ? '.isNew' : ''), { 'data-id': e.id, style: { '--c': WW_LAYERS[e.layer][1] }, onclick: () => (t.askFirst && e.head ? wwHeadSheet(e.head) : wwEventSheet(e)) },
        h('i.wwDot'), h('span', null, e.title), h('span.sub', null, h('span', null, (e.sub ? e.sub + ' \u00b7 ' : '')), h('span.wwAge', null, wwAgo(e.t))))).concat(rows.length > 60 ? [h('p.sub', null, '+' + (rows.length - 60) + ' more')] : []) : [h('p.sub', null, wwD(d) ? (Object.values(wwD(d).status || {}).some((s) => s.error) && !Object.values(wwD(d).status || {}).some((s) => s.at) ? 'The sources are not answering right now. World Watch keeps trying.' : 'Nothing in the last ' + (t.range === '7d' ? '7 days' : '24 hours') + ' yet.') : 'Starting World Watch\u2026')]));
    };
    WORLD_TICKS.add(() => { if (!node.isConnected) return false; if (Date.now() % 60000 < 1000) draw(S.data); });
    return draw;
  }
};
TYPES.worldmarkets = {
  fields: [['label', 'Title', 'text'], ['symbols', 'Your own symbols, separated by commas (AAPL, MSFT). Needs the free Finnhub key', 'text'],
    ['shown', 'Prices shown', 'checks', () => { const l = wwQuotesAll(null, {}).map((q) => q.label); return l.concat(wwQuotesAll(null, { symbols: l.length ? (((wwD() || {}).markets || {}).quotes || []).filter((q) => q.own).map((q) => q.symbol).join(',') : '' }).filter((q) => q.own).map((q) => q.label)).map((x) => [x, x]); }],
    ['moveAlert', 'Pop-up when a shown price moves in a day by', 'select', () => [['', 'Off'], ['3', '3%'], ['5', '5%'], ['10', '10%']]],
    ['prices', 'Pop-up at a price, one a line: Bitcoin above 100000, or AAPL below 180. Checked while a Markets tile shows, once a day each', 'textarea']], share: ['moveAlert'],
  compact: { label: 'Markets', icon: 'gauge', when: (s) => s.w <= 3 && s.h <= 2, summary: (d, t) => { wwSee(['markets']); const q = wwQuotes(d, t); return q.slice(0, 2).map((x) => x.label + ' ' + wwQuoteText(x)[1]).join(' \u00b7 '); } },
  build(t, node, spot) { return wwSimpleTile(t, node, 'Markets', 'gauge', wwMarketsBody, spot); }
};
TYPES.worldlive = {
  fields: [['label', 'Title', 'text'], ['channels', 'More live channels, one a line: Name | YouTube channel id or address, or twitch.tv/name', 'textarea'],
    ['shownChannels', 'Channels shown', 'checks', () => WW_LIVE.map((c) => [c[1], c[2]])], WW_CHECK_LIVE],
  share: ['channels', 'shownChannels', 'checkLive'],
  build(t, node, spot) { return wwLiveTile(t, node, spot); }
};

/* ---------- Pop-ups: red alerts, watched countries, watch areas ---------- */

SOUND_KINDS.push(['worldwatch', 'World Watch alerts', 'World']);
SOUND_PARTS.worldwatch = [['red', 'Red alerts and strong earthquakes'], ['watch', 'Watched countries'], ['area', 'Watch areas'], ['price', 'A price you set, or a big move'], ['word', 'A headline with your words']];
ALERT_NAMES.worldwatch = 'World Watch';
function wwAreas(t) {
  return String((t && t.areas) || '').split('\n').map((line) => {
    const p = line.split(',').map((s) => s.trim());
    const lat = Number(p[1]), lon = Number(p[2]), km = Number(p[3]) || 300;
    return p[0] && isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { name: p[0].slice(0, 40), lat, lon, km: Math.min(3000, Math.max(10, km)) } : null;
  }).filter(Boolean);
}
const wwSeen = worldSeen('cc-worldwatch-seen');
// Prices set on a Markets tile: each pops up at most once a day.
function checkPrices() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  if (alertMuted('worldwatch')) return;
  for (const t of worldHolders(['worldmarkets'])) {
    for (const a of wwPriceAlerts(t)) {
      const q = wwQuotesAll(null, t).find((x) => x.label.toLowerCase() === a.name || String(x.symbol || '').toLowerCase() === a.name);
      if (!q || (a.up ? q.value <= a.limit : q.value >= a.limit)) continue;
      const key = 'price:' + a.name + (a.up ? '>' : '<') + a.limit + ':' + new Date().toDateString();
      if (wwSeen.has(key)) continue;
      wwSeen.add(key);
      const [v, c] = wwQuoteText(q);
      worldAlert('worldwatch', { colour: '#4cc3ff', mark: '\u{1F4C8}', word: q.label.toUpperCase() + (a.up ? ' IS ABOVE ' : ' IS BELOW ') + a.limit.toLocaleString(), line: v + ', ' + c, sub: q.note, sound: 'price:' + a.name, tap: () => wwQuoteSheet(q, t), ms: 60000 });
      return; // one at a time: the next check brings the next
    }
    // A big move: once a day for a price, and once for one close, so a weekend's standing price does not repeat.
    for (const q of t.moveAlert ? wwQuotes(null, t).filter((q) => q.unit !== '%' && Math.abs(q.change) >= Number(t.moveAlert)) : []) {
      const name = 'move:' + q.label + (q.change > 0 ? ':up:' : ':down:'), day = name + new Date().toDateString(), close = name + q.before, had = wwSeen.has(close);
      if (wwSeen.has(day)) continue;
      wwSeen.add(day); wwSeen.add(close);
      if (had) continue;
      worldAlert('worldwatch', { colour: q.change > 0 ? '#30a46c' : '#e5484d', mark: q.change > 0 ? '\u{1F4C8}' : '\u{1F4C9}', word: q.label.toUpperCase() + (q.change > 0 ? ' UP ' : ' DOWN ') + Math.abs(q.change).toFixed(1) + '%', line: wwQuoteText(q)[0] + ' now', sub: q.note, sound: 'price:' + name, tap: () => wwQuoteSheet(q, t), ms: 60000 });
      return;
    }
  }
}
// Headlines with a World feed tile's words. Only those written after the words were first watched on this screen.
const WW_WORDS_FROM = 'cc-world-words-from';
let wwWordsFrom = 0;
function checkWords() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  const tiles = worldHolders(['worldfeed']).filter((t) => t.words);
  if (!tiles.length) return;
  if (!wwWordsFrom) { try { wwWordsFrom = Number(localStorage.getItem(WW_WORDS_FROM)) || 0; if (!wwWordsFrom) localStorage.setItem(WW_WORDS_FROM, String(Date.now())); } catch (e) { /* storage off */ } wwWordsFrom = wwWordsFrom || Date.now(); }
  const now = Date.now(), news = (wwD() || {}).news;
  if (!news || alertMuted('worldwatch')) return;
  const hits = [];
  for (const t of tiles) {
    const want = wwWords(t.words), hide = wwWords(t.hideWords);
    for (const n of want ? news : []) if (n.t > wwWordsFrom && n.t > now - 3 * 3600000 && want.test(n.title) && !(hide && hide.test(n.title)) && !wwSeen.has('word:' + n.title) && !hits.includes(n)) hits.push(n);
  }
  if (!hits.length) return;
  hits.forEach((n) => wwSeen.add('word:' + n.title));
  const n = hits.sort((a, b) => b.t - a.t)[0], t = tiles.find((x) => wwWords(x.words).test(n.title)), word = (wwWords(t.words).exec(n.title) || [])[1] || '';
  worldAlert('worldwatch', { colour: WW_LAYERS.news[1], mark: '\u{1F4F0}', word: word.toUpperCase(), line: n.title, sub: [n.site, wwAgo(n.t), hits.length > 1 ? 'and ' + (hits.length - 1) + ' more' : ''].filter(Boolean).join(' \u00b7 '), sound: 'word:' + n.title, tap: () => wwHeadSheet(n), ms: 60000 });
}
let wwPrimed = false;
function checkWorldWatch() {
  if (inWidget && typeof slotIsReal === 'function' && !slotIsReal()) return;
  // A World feed tile's own pop-ups are off unless turned on.
  const tiles = worldHolders(['worldwatch']).concat(worldHolders(['worldfeed']).filter((t) => t.popRed || t.watch).map((t) => ({ noPopRed: !t.popRed, watch: t.watch })));
  if (!tiles.length || !wwD()) return;
  const now = Date.now();
  const list = wwEvents(null, ['quakes', 'natural', 'fires', 'conflict', 'weather', 'news'], now - 3 * 3600000, now).filter((e) => !e.timeless);
  // GDELT marks are new when they first reach a level, so a busy place pops up once as it grows, not every report.
  const keyOf = (e) => (e.layer === 'conflict' ? e.id + ':' + e.level : e.layer === 'news' ? 'n:' + (e.news[0] && e.news[0].title) : e.id);
  if (!wwPrimed) { wwPrimed = true; for (const e of list) wwSeen.add(keyOf(e)); return; }
  const fresh = list.filter((e) => !wwSeen.has(keyOf(e)));
  if (!fresh.length) return;
  fresh.forEach((e) => wwSeen.add(keyOf(e)));
  const hits = [];
  for (const e of fresh) {
    for (const t of tiles) {
      if (!t.noPopRed && ((e.layer === 'natural' && e.alert === 'Red') || (e.layer === 'quakes' && e.mag >= 6.5))) { hits.push({ e, part: 'red', why: 'Red alert' }); break; }
      const iso = wwIso(e);
      if (!t.noPopWatch && iso && e.level >= 1 && wwWatchList(t).includes(iso)) { hits.push({ e, part: 'watch', why: 'Watching ' + wwCountryName(iso) }); break; }
      const area = !t.noPopAreas && e.layer !== 'news' && e.lat != null && wwAreas(t).find((a) => wwKm(a.lat, a.lon, e.lat, e.lon) <= a.km);
      if (area && (e.level >= 1 || e.layer === 'quakes' || e.layer === 'conflict')) { hits.push({ e, part: 'area', why: 'In ' + area.name }); break; }
    }
  }
  if (!hits.length || alertMuted('worldwatch')) return;
  const { e, part, why } = hits.sort((a, b) => wwRank(a.e, b.e))[0], more = hits.length - 1;
  worldAlert('worldwatch', { colour: WW_LAYERS[e.layer][1], mark: e.layer === 'quakes' ? '\u{1F30D}' : e.layer === 'weather' ? '\u26C8' : e.layer === 'conflict' ? '\u26A0' : e.layer === 'news' ? '\u{1F4F0}' : '\u{1F6A8}',
    word: why.toUpperCase(), line: e.title.replace(/^(Red|Orange|Green) alert: /, ''), sub: [e.sub, wwAgo(e.t), e.src, more ? 'and ' + more + ' more' : ''].filter(Boolean).join(' \u00b7 '),
    sound: part + ':' + e.id, tap: () => wwEventSheet(e), ms: part === 'red' ? 120000 : 60000 });
}
setInterval(() => { try { if (S.config && S.data) { checkWorldWatch(); checkPrices(); checkWords(); } } catch (e) { console.error(e); } }, 5000);

/* ---------- Add, top bar, Connections ---------- */

CATALOG_GROUPS.push(['World', 'World Watch: disasters, conflict, protests, weather warnings, headlines, markets and live news channels from free public sources. No setup needed; three optional free keys add more']);
CATALOG.push(['World', 'World Watch', 'globe', { type: 'worldwatch', w: 12, h: 4 }]);
CATALOG.push(['World', 'World Watch: conflict', 'warning', { type: 'worldwatch', view: 'conflict', w: 10, h: 4 }]);
CATALOG.push(['World', 'World Watch: sky', 'star', { type: 'worldwatch', view: 'sky', w: 10, h: 4 }]);
CATALOG.push(['World', 'World feed', 'list', { type: 'worldfeed', w: 5, h: 4 }]);
CATALOG.push(['World', 'World markets', 'gauge', { type: 'worldmarkets', w: 6, h: 3 }]);
CATALOG.push(['World', 'Live news channels', 'video', { type: 'worldlive', checkLive: true, w: 6, h: 3 }]);

barPart('worldwatch', { label: 'World Watch alerts', group: 'World', icon: 'globe', cells: 4,
  render(node) {
    const dot = h('i.bpDot'), text = h('span.bpText');
    node.append(icon('globe'), dot, text);
    return (d) => {
      const x = wwD(d);
      node.hidden = !x;
      if (!x) return;
      const now = Date.now(), list = wwEvents(d, ['quakes', 'natural'], now - 86400000, now);
      const red = list.filter((e) => e.level === 2).length, orange = list.filter((e) => e.level === 1).length;
      dot.className = 'bpDot' + (red ? ' bad' : orange ? ' warn' : ' on');
      setText(text, red ? red + ' severe' + (orange ? ', ' + orange + ' high' : '') : orange ? orange + ' high alerts' : 'No major alerts');
    };
  },
  tap: () => wwFeedSheet(WW_OVERVIEW.concat('news')) });

function wwKeyCard(name, label, url, steps, used) {
  const has = !!(S.data.worldwatch && S.data.worldwatch.keys && S.data.worldwatch.keys[name]);
  const box = h('input', { type: 'password', autocomplete: 'off', 'aria-label': label, placeholder: has ? 'Key saved. Paste a new one to replace it' : label });
  const keep = async (value) => { if (await act('worldwatch', 'key', { name, value }) !== undefined) { box.value = ''; toast(value ? 'Key saved.' : 'Key removed.'); connRedraw(); } };
  return h('div.card', null,
    h('ol', null, h('li', null, 'Open ', h('a', { href: url, target: '_blank', rel: 'noreferrer' }, label.replace(/ key$/, '') + '\u2019s sign-up page'), ' (free).'),
      ...steps.map((s) => h('li', null, s)), h('li', null, 'Paste the key below and press Save.')),
    h('div.step', null, box, h('button', { onclick: () => { if (box.value.trim()) keep(box.value.trim()); else box.focus(); } }, 'Save'), has ? h('button.quiet', { onclick: () => keep('') }, 'Remove') : null),
    h('p', null, 'The key stays on this PC, encrypted for your Windows account, and is sent only to ' + label.replace(/ key$/, '') + '. ' + used));
}
if (typeof CONNECTIONS !== 'undefined') {
  const keyState = (name, src) => () => {
    const x = S.data.worldwatch;
    if (!x || !x.keys || !x.keys[name]) return CONN_SETUP;
    const err = x.status && x.status[src] && x.status[src].error;
    return err ? connProblem(err) : CONN_LIVE;
  };
  CONNECTIONS.push(
    { id: 'wwfirms', section: 'World', name: 'NASA FIRMS', mark: 'globe', used: 'Fire hot spots seen from space on World Watch. Optional: without it, fires come from GDACS and NASA EONET.',
      state: keyState('firms', 'firms'), card: () => wwKeyCard('firms', 'NASA FIRMS key', 'https://firms.modaps.eosdis.nasa.gov/api/map_key/', ['Type your email address and press Submit; the MAP_KEY comes by email.'], 'Only World Watch\u2019s fire layer uses it.') },
    { id: 'wwfred', section: 'World', name: 'FRED', mark: 'gauge', used: 'The S&P 500, oil prices, the US 10-year yield and the dollar on World Watch markets. Optional.',
      state: keyState('fred', 'markets'), card: () => wwKeyCard('fred', 'FRED key', 'https://fred.stlouisfed.org/docs/api/api_key.html', ['Create a free account, then Request API Key.'], 'Only World Watch\u2019s markets use it.') },
    { id: 'wwfinnhub', section: 'World', name: 'Finnhub', mark: 'gauge', used: 'Index funds, gold and each country\u2019s stock fund on World Watch. Optional.',
      state: keyState('finnhub', 'markets'), card: () => wwKeyCard('finnhub', 'Finnhub key', 'https://finnhub.io/register', ['Create a free account; the key is on the dashboard.'], 'Only World Watch\u2019s markets and country pages use it.') });
}

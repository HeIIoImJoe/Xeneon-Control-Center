// Sports scores: live, recent and upcoming games for the sports picked on the tile, with alerts when someone scores.
// Scores come straight from ESPN's public scoreboards, boxing and darts from TheSportsDB, F1 track maps from MultiViewer and
// F1 team colours from OpenF1. Nothing to set up; the companion fetches them for the panel.

// ESPN answers on two hosts; some browsers turn one of them away, so whichever works is kept.
const ESPN_HOSTS = ['https://site.web.api.espn.com/apis/site/v2/sports/', 'https://site.api.espn.com/apis/site/v2/sports/'];
let espnHost = 0;
async function espn(rest, ms) {
  for (let i = 0; i < ESPN_HOSTS.length; i++) {
    const at = (espnHost + i) % ESPN_HOSTS.length;
    try { const r = await spGet(ESPN_HOSTS[at] + rest, ms); espnHost = at; return r; } catch (e) { if (i === ESPN_HOSTS.length - 1 || /HTTP 4/.test(e.message)) throw e; }
  }
}

const FOOTBALL_LEAGUES = [['eng.1', 'Premier League'], ['eng.2', 'Championship'], ['eng.fa', 'FA Cup'], ['eng.league_cup', 'Carabao Cup'],
  ['uefa.champions', 'Champions League'], ['uefa.europa', 'Europa League'], ['uefa.europa.conf', 'Conference League'], ['sco.1', 'Scottish Premiership'],
  ['esp.1', 'LaLiga'], ['ger.1', 'Bundesliga'], ['ita.1', 'Serie A'], ['fra.1', 'Ligue 1'], ['usa.1', 'MLS'], ['fifa.world', 'World Cup']];
const FOOTBALL_START = ['eng.1', 'uefa.champions', 'eng.fa', 'eng.league_cup'];
const GOLF_TOURS = [['pga', 'PGA Tour'], ['eur', 'DP World Tour'], ['lpga', 'LPGA'], ['liv', 'LIV Golf']];

// kind: how its games are drawn. start and end: what the start and the finish are called in alerts.
const SPORTS = {
  football: { name: 'Football', mark: '⚽', kind: 'team', paths: (t) => (t.leagues || FOOTBALL_START).map((l) => 'soccer/' + l), start: 'KICK-OFF', end: 'FULL TIME', homeFirst: true },
  nfl: { name: 'NFL', mark: '🏈', kind: 'team', paths: () => ['football/nfl'], start: 'KICKOFF', end: 'FINAL' },
  nba: { name: 'NBA', mark: '🏀', kind: 'team', paths: () => ['basketball/nba'], start: 'TIP-OFF', end: 'FINAL' },
  mlb: { name: 'MLB', mark: '⚾', kind: 'team', paths: () => ['baseball/mlb'], start: 'FIRST PITCH', end: 'FINAL' },
  nhl: { name: 'NHL', mark: '🏒', kind: 'team', paths: () => ['hockey/nhl'], start: 'PUCK DROP', end: 'FINAL' },
  f1: { name: 'F1', mark: '🏁', kind: 'race', paths: () => ['racing/f1'] },
  golf: { name: 'Golf', mark: '⛳', kind: 'golf', paths: (t) => (t.tours || ['pga']).map((x) => 'golf/' + x) },
  mma: { name: 'MMA', mark: '🥋', kind: 'fights', paths: () => ['mma/ufc'] },
  boxing: { name: 'Boxing', mark: '🥊', kind: 'boxing', paths: () => ['boxing'] },
  darts: { name: 'Darts', mark: '🎯', kind: 'darts', paths: () => ['darts'] }
};
const SPORT_KEYS = Object.keys(SPORTS);
const sportOf = (path) => path === 'boxing' || path === 'darts' ? path : path.startsWith('soccer/') ? 'football' : path.startsWith('golf/') ? 'golf'
  : { 'football/nfl': 'nfl', 'basketball/nba': 'nba', 'baseball/mlb': 'mlb', 'hockey/nhl': 'nhl', 'racing/f1': 'f1', 'mma/ufc': 'mma' }[path];

const spEsc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const spNum = (v) => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const spColor = (hex, fallback) => (/^[0-9a-f]{6}$/i.test(hex || '') ? '#' + hex : fallback || '#6b7280');

// Through the companion: iCUE turns away the widget's own requests to other sites.
async function spGet(url, ms) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms || 12000);
  try {
    const via = typeof API === 'string' ? API.replace(/\/api$/, '') + '/media/web?u=' + encodeURIComponent(url) : url;
    const r = await fetch(via, { signal: stop.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}

// "15:00", "Tomorrow 19:45", "Sat 15:00" or "12 Dec", in this PC's time.
function spWhen(d) {
  if (!(d instanceof Date) || isNaN(d)) return '';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date())) / 86400000);
  if (diff === 0) return time;
  if (diff === 1) return 'Tomorrow ' + time;
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff < 7) return d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time;
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

// Pictures (logos, flags, posters) also come through the companion, which keeps a copy: iCUE drops some of them otherwise.
const spPic = (url) => url && typeof API === 'string' ? API.replace(/\/api$/, '') + '/media/art?u=' + encodeURIComponent(url) : url;

/* ---------- Feeds: one per league, refreshed often while a game is on ---------- */

const FEEDS = {};
let sportsRev = 0;
const feedOf = (path) => FEEDS[path] || (FEEDS[path] = { path, events: new Map(), next: 0, extraNext: 0, label: '', error: '' });

// The sports tiles on this panel, whatever page they are on, so alerts arrive from any page.
const sportsTiles = () => ((panel() && panel().tiles) || []).filter((t) => t.type === 'sports');
const tileSports = (t) => (t.sports && t.sports.length ? t.sports : SPORT_KEYS).filter((k) => SPORTS[k]);

function sportsTick() {
  if (!S.config || (inWidget && !slotIsReal())) return;
  const wanted = new Set();
  for (const t of sportsTiles()) for (const k of tileSports(t)) for (const p of SPORTS[k].paths(t)) wanted.add(p);
  for (const p of wanted) {
    const f = feedOf(p);
    if (!f.loading && Date.now() >= f.next) loadFeed(f);
  }
}
setInterval(() => { try { sportsTick(); } catch (e) { console.error(e); } }, 4000);

async function loadFeed(f) {
  f.loading = true;
  const sport = sportOf(f.path);
  try {
    if (f.path === 'boxing') await loadBoxing(f);
    else if (f.path === 'darts') await loadDarts(f);
    else {
      const now = await espn(f.path + '/scoreboard');
      const lg = (now.leagues || [])[0] || {};
      f.label = lg.abbreviation || lg.name || '';
      f.name = lg.name || f.label;
      f.cal = lg.calendar || [];
      take(f, now.events, sport);
      const shown = (now.events || []).map((e) => e.id);
      // The days either side (results and what is next) change slowly, so they are asked for less often...
      let days = [];
      if (Date.now() > f.extraNext) { f.extraNext = Date.now() + 30 * 60000; days = aroundDays(f, now, sport); }
      // ...except a day with a game on (or about to start) that ESPN has not moved onto its main scoreboard yet.
      for (const ev of f.events.values()) {
        if (!ev.day || shown.includes(ev.id)) continue;
        const due = ev.state === 'in' || (ev.state === 'pre' && Date.now() > ev.when - 5 * 60000 && Date.now() - ev.when < 5 * 3600000);
        if (due && !days.includes(ev.day)) days.push(ev.day);
      }
      for (const day of days) {
        try { take(f, (await espn(f.path + '/scoreboard?dates=' + day)).events, sport, shown, day); } catch (e) { /* that day only */ }
      }
      if (days.length || sport === 'f1') stubNext(f, sport);
    }
    f.error = '';
  } catch (e) {
    f.error = 'Scores are unavailable right now';
    panelLog('sports ' + f.path + ': ' + (e && e.message));
    f.why = String(e && e.message);
  }
  f.loading = false;
  // Old results go; the next few days stay.
  for (const [id, ev] of f.events) if (ev.state === 'post' && Date.now() - ev.when > 6 * 86400000 && ev.kind === 'team') f.events.delete(id);
  const all = [...f.events.values()];
  const live = all.some((e) => e.state === 'in');
  const soon = all.some((e) => e.state === 'pre' && e.when - Date.now() < 15 * 60000 && Date.now() - e.when < 4 * 3600000);
  // TheSportsDB (boxing, darts) is a free service updated by hand: asked far less often.
  const slow = f.path === 'boxing' || f.path === 'darts';
  f.next = Date.now() + (f.error ? 90000 : slow ? (live ? 3 * 60000 : 30 * 60000) : live ? 15000 : soon ? 30000 : 180000);
  // Wikipedia's darts: once a minute while a session is on, and again as the next one starts.
  if (!f.error && f.wiki) {
    const start = Math.min(...all.filter((e) => e.wiki && e.state === 'pre').map((e) => +e.when));
    f.next = all.some((e) => e.wiki && e.state === 'in') ? Date.now() + 60000 : Math.max(Date.now() + 60000, Math.min(f.next, start + 5000));
  }
  sportsRev++;
  try { sportsCheck(f); } catch (e) { console.error(e); }
}

// Which other days to ask for: the last and next days with games, or the events either side of this one.
function aroundDays(f, now, sport) {
  const cal = f.cal || [], ymd = (s) => String(s).slice(0, 10).replace(/-/g, '');
  if (typeof cal[0] === 'string') {
    const today = ymd((now.day && now.day.date) || new Date().toISOString());
    const days = cal.map(ymd);
    const before = days.filter((d) => d < today).pop(), after = days.find((d) => d > today);
    return [before, after].filter(Boolean);
  }
  // Events one after another (F1, golf, UFC): also the one before, so its results show.
  if (cal[0] && cal[0].startDate && !cal[0].entries && sport !== 'nfl') {
    const shownStart = (now.events && now.events[0] && now.events[0].date) || new Date().toISOString();
    // F1 keeps the last three race weekends, so the board can show recent winners.
    const prev = cal.filter((c) => c.startDate < shownStart && new Date(c.endDate || c.startDate) < new Date()).slice(sport === 'f1' ? -3 : -1);
    return prev.map((c) => ymd(c.startDate));
  }
  return [];
}

// After the last result, the next event on the calendar shows as coming up even before ESPN lists it.
function stubNext(f, sport) {
  const cal = f.cal || [];
  if (sport === 'f1') return f1Stubs(f);
  if (SPORTS[sport].kind === 'team' || !cal[0] || !cal[0].startDate || cal[0].entries) return;
  const real = [...f.events.values()];
  if (real.some((e) => e.state !== 'post')) return;
  const next = cal.find((c) => new Date(c.startDate) > new Date());
  if (!next || real.some((e) => e.name === next.label)) return;
  f.events.set('cal:' + next.startDate, { uid: f.path + ':cal:' + next.startDate, id: '', stub: true, sport, kind: SPORTS[sport].kind, path: f.path, league: f.label,
    name: next.label, when: new Date(next.startDate), state: 'pre', status: spWhen(new Date(next.startDate)) });
}

// F1's next three race weekends, from ESPN's calendar and OpenF1's (which already has next season's).
let f1Meetings = null, f1MeetingsAt = 0;
function f1Upcoming() {
  if (Date.now() - f1MeetingsAt > 12 * 3600000) {
    f1MeetingsAt = Date.now();
    const y = new Date().getFullYear();
    Promise.all([y, y + 1].map((yr) => spGet('https://api.openf1.org/v1/meetings?year=' + yr, 15000).catch(() => []))).then((lists) => {
      f1Meetings = lists.flat().filter((m) => /grand prix/i.test(m.meeting_name || '') && m.date_start)
        .map((m) => ({ name: m.meeting_name, when: new Date(m.date_start), meeting: m.meeting_key, circuit: m.circuit_short_name || '', city: [...new Set([m.location, m.country_name].filter(Boolean))].filter((x) => x !== m.circuit_short_name).join(', ') }));
      if (FEEDS['racing/f1']) f1Stubs(FEEDS['racing/f1']);
      sportsRev++;
    });
  }
  const fromEspn = (feedOf('racing/f1').cal || []).filter((c) => c.startDate).map((c) => ({ name: c.label, when: new Date(c.startDate) }));
  const all = [...fromEspn, ...(f1Meetings || [])].filter((m) => m.when > Date.now() - 3 * 86400000);
  const seen = new Set();
  return all.sort((a, b) => a.when - b.when).filter((m) => { const k = raceName(m).toLowerCase() + m.when.getFullYear(); if (seen.has(k)) return false; seen.add(k); return true; });
}
function f1Stubs(f) {
  const old = {};
  for (const [id, x] of f.events) if (x.stub) { old[id] = x; f.events.delete(id); }
  const real = [...f.events.values()];
  const key = (e) => raceName(e).toLowerCase() + e.when.getFullYear();
  const have = new Set(real.map(key));
  for (const m of f1Upcoming().filter((x) => x.when > Date.now() && !have.has(key(x))).slice(0, Math.max(0, 3 - real.filter((e) => e.state !== 'post').length))) {
    const ev = old['cal:' + m.when.toISOString()] || f1StubOf(m);
    f.events.set(ev.id, ev);
  }
}
// A race weekend that ESPN does not list yet, from the calendar.
function f1StubOf(m) {
  const f = feedOf('racing/f1'), id = 'cal:' + m.when.toISOString();
  return f.events.get(id) || { uid: f.path + ':' + id, id, stub: true, sport: 'f1', kind: 'race', path: f.path, league: f.label || 'F1',
    name: m.name, when: m.when, state: 'pre', status: spWhen(m.when), circuit: m.circuit || '', city: m.city || '', meeting: m.meeting || null, sessions: [] };
}
// The weekend's sessions and their start times, from OpenF1, for a race ESPN does not list yet.
const F1_SESSION = { 'Practice 1': 'FP1', 'Practice 2': 'FP2', 'Practice 3': 'FP3', Qualifying: 'Qual', 'Sprint Qualifying': 'Sprint Qual', 'Sprint Shootout': 'Sprint Qual', Sprint: 'Sprint', Race: 'Race' };
function f1Plan(ev) {
  if (!ev.meeting || ev.plan) return Promise.resolve(ev.plan || []);
  return spGet('https://api.openf1.org/v1/sessions?meeting_key=' + ev.meeting, 15000).then((list) => {
    ev.plan = (list || []).map((s) => ({ name: F1_SESSION[s.session_name] || s.session_name, when: new Date(s.date_start) })).sort((a, b) => a.when - b.when);
    return ev.plan;
  }).catch(() => []);
}

// day: the date it was asked for, when it is not on the main scoreboard, so a game there can be followed live.
function take(f, events, sport, skip, day) {
  for (const e of events || []) {
    if (skip && skip.includes(e.id)) continue;
    let ev;
    try { ev = normal(e, f, sport); } catch (x) { continue; }
    if (!ev) continue;
    const was = f.events.get(ev.id);
    if (was && was.flashUntil) ev.flashUntil = was.flashUntil;
    ev.day = day || '';
    f.events.set(ev.id, ev);
    for (const [id, x] of f.events) if (x.stub && x.name === ev.name) f.events.delete(id);
  }
}

function normal(e, f, sport) {
  const kind = SPORTS[sport].kind, st = (e.status && e.status.type) || {};
  const base = { uid: f.path + ':' + e.id, id: e.id, sport, kind, path: f.path, league: f.label, name: e.name, short: e.shortName,
    when: new Date(e.date), end: e.endDate ? new Date(e.endDate) : null, state: st.state || 'pre', status: st.shortDetail || st.description || '', detail: st.detail || '' };
  if (kind === 'team') return teamGame(e, base);
  if (kind === 'race') return raceWeekend(e, base);
  if (kind === 'golf') return golfEvent(e, base);
  if (kind === 'fights') return fightCard(e, base);
  return null;
}

function teamGame(e, base) {
  const c = e.competitions[0], st = (c.status && c.status.type) || {};
  const side = (x) => !x ? null : {
    id: x.team.id, name: x.team.shortDisplayName || x.team.displayName, full: x.team.displayName, abbr: x.team.abbreviation,
    logo: x.team.logo || '', color: spColor(x.team.color), alt: spColor(x.team.alternateColor, '#ffffff'),
    score: x.score === undefined ? null : spNum(x.score), winner: !!x.winner, record: (x.records && x.records[0] && x.records[0].summary) || '',
    lines: (x.linescores || []).map((l) => (l.displayValue !== undefined ? l.displayValue : l.value))
  };
  const home = side(c.competitors.find((x) => x.homeAway === 'home')), away = side(c.competitors.find((x) => x.homeAway === 'away'));
  // Football: who scored and who was sent off, from the scoreboard itself.
  const goals = (c.details || []).filter((d) => d.scoringPlay || d.redCard).map((d) => ({
    min: (d.clock && d.clock.displayValue) || '', team: d.team && d.team.id, red: !!d.redCard && !d.scoringPlay, own: !!d.ownGoal, pen: !!d.penaltyKick,
    who: ((d.athletesInvolved || [])[0] || {}).shortName || ((d.athletesInvolved || [])[0] || {}).displayName || ''
  }));
  const s = c.situation || null;
  const situation = !s ? null : {
    balls: s.balls, strikes: s.strikes, outs: s.outs, on: [!!s.onFirst, !!s.onSecond, !!s.onThird],
    down: s.shortDownDistanceText || s.downDistanceText || '', possession: s.possession || '', spot: s.possessionText || '', yardLine: s.yardLine, redZone: !!s.isRedZone,
    batter: s.batter && s.batter.athlete && s.batter.athlete.shortName, pitcher: s.pitcher && s.pitcher.athlete && s.pitcher.athlete.shortName,
    last: (s.lastPlay && s.lastPlay.text) || ''
  };
  return Object.assign(base, {
    state: st.state || base.state, status: st.shortDetail || base.status, clock: (c.status && c.status.displayClock) || '', period: (c.status && c.status.period) || 0,
    home, away, goals, situation, venue: (c.venue && c.venue.fullName) || '', tv: (c.broadcasts || []).flatMap((b) => b.names || []).join(', '),
    note: (c.headlines && c.headlines[0] && (c.headlines[0].shortLinkText || c.headlines[0].description)) || '',
    round: (c.notes && c.notes[0] && c.notes[0].headline) || ''
  });
}

function raceWeekend(e, base) {
  const sessions = (e.competitions || []).map((c) => ({
    id: c.id, name: (c.type && c.type.abbreviation) || 'Session', when: new Date(c.date), state: (c.status && c.status.type && c.status.type.state) || 'pre',
    status: (c.status && c.status.type && c.status.type.shortDetail) || '',
    drivers: (c.competitors || []).slice().sort((a, b) => (a.order || 99) - (b.order || 99)).map((d) => ({
      pos: d.order, name: d.athlete.displayName, short: d.athlete.shortName, flag: d.athlete.flag && d.athlete.flag.href, winner: !!d.winner }))
  }));
  const live = sessions.find((s) => s.state === 'in');
  const race = sessions.find((s) => /^race$/i.test(s.name)) || sessions[sessions.length - 1];
  const state = live ? 'in' : sessions.length && sessions.every((s) => s.state === 'post') ? 'post' : sessions.some((s) => s.state === 'post') ? 'in-weekend' : 'pre';
  return Object.assign(base, {
    state: state === 'in-weekend' ? 'pre' : state, weekend: state === 'in-weekend', sessions, race,
    circuit: (e.circuit && e.circuit.fullName) || '', city: (e.circuit && e.circuit.address && [e.circuit.address.city, e.circuit.address.country].filter(Boolean).join(', ')) || ''
  });
}

function golfEvent(e, base) {
  const c = e.competitions[0];
  const players = (c.competitors || []).map((p) => {
    const rounds = (p.linescores || []).filter((r) => r.linescores || r.value);
    const now = rounds[rounds.length - 1] || {};
    const holes = (now.linescores || []).length;
    return { id: p.id, pos: p.order, name: p.athlete.displayName, flag: p.athlete.flag && p.athlete.flag.href, score: p.score || 'E',
      today: now.displayValue || '', thru: holes >= 18 ? 'F' : holes ? String(holes) : '',
      rounds: rounds.map((r) => ({ total: r.value, toPar: r.displayValue, holes: (r.linescores || []).map((x) => ({ n: x.period, shots: x.value, par: x.scoreType && x.scoreType.displayValue })) })) };
  }).sort((a, b) => (a.pos || 999) - (b.pos || 999));
  // Positions with "T" for a tie, as golf shows them.
  players.forEach((p, i) => {
    const tied = players.filter((q) => q.score === p.score).length > 1;
    const first = players.findIndex((q) => q.score === p.score);
    p.place = (tied ? 'T' : '') + (first + 1);
  });
  return Object.assign(base, { players });
}

function fightCard(e, base) {
  const fighter = (x) => ({ id: x.id, name: x.athlete.displayName, short: x.athlete.shortName || x.athlete.displayName, flag: x.athlete.flag && x.athlete.flag.href,
    country: x.athlete.flag && x.athlete.flag.alt, record: (x.records && x.records[0] && x.records[0].summary) || '', winner: !!x.winner,
    photo: x.id ? 'https://a.espncdn.com/i/headshots/mma/players/full/' + x.id + '.png' : '',
    // The judges' scores, when it went to a decision.
    cards: ((x.linescores && x.linescores[0] && x.linescores[0].linescores) || []).map((l) => l.value) });
  const bouts = (e.competitions || []).map((b) => {
    const cs = (b.competitors || []).slice().sort((x, y) => (x.order || 0) - (y.order || 0));
    const st = (b.status && b.status.type) || {};
    const how = ((b.details || []).map((d) => (d.type && d.type.text) || '').find((t) => /winner/i.test(t)) || '').replace(/^.*winner\s*/i, '');
    return { id: b.id, cls: (b.type && b.type.abbreviation) || '', state: st.state || 'pre', status: st.shortDetail || '', round: (b.status && b.status.period) || 0,
      clock: (b.status && b.status.displayClock) || '', rounds: (b.format && b.format.regulation && b.format.regulation.periods) || 3,
      method: /sub/i.test(how) ? 'Submission' : /dec/i.test(how) ? 'Decision' : /dq|disq/i.test(how) ? 'Disqualification' : /ko/i.test(how) ? 'KO/TKO' : how,
      a: cs[0] ? fighter(cs[0]) : null, b: cs[1] ? fighter(cs[1]) : null, when: new Date(b.date || e.date) };
  }).filter((b) => b.a && b.b).reverse(); // main event first
  const live = bouts.some((b) => b.state === 'in');
  return Object.assign(base, { bouts, state: live ? 'in' : base.state });
}

// Boxing from TheSportsDB (ESPN has none): the next fights and recent results.
async function loadBoxing(f) {
  const site = 'https://www.thesportsdb.com/api/v1/json/123/';
  const [next, past] = await Promise.all([spGet(site + 'eventsnextleague.php?id=4445').catch(() => ({})), spGet(site + 'eventspastleague.php?id=4445').catch(() => ({}))]);
  const list = [...((next && next.events) || []).map((e) => [e, false]), ...((past && past.events) || []).map((e) => [e, true])];
  if (!list.length) throw new Error('none');
  f.label = 'Boxing';
  for (const [e, done] of list) {
    const when = new Date(e.strTimestamp ? e.strTimestamp + (/[zZ]|[+-]\d\d:?\d\d$/.test(e.strTimestamp) ? '' : 'Z') : e.dateEvent + 'T' + (e.strTime || '20:00:00') + 'Z');
    const result = (e.strResult || '').trim();
    const on = !done && !result && Date.now() > when && Date.now() - when < 6 * 3600000;
    f.events.set(e.idEvent, { uid: 'boxing:' + e.idEvent, id: e.idEvent, sport: 'boxing', kind: 'boxing', path: 'boxing', league: e.strLeague || 'Boxing',
      name: e.strEvent, when, state: done || result ? 'post' : on ? 'in' : 'pre', status: done || result ? 'Result' : on ? 'Fight night' : spWhen(when),
      venue: [e.strVenue, e.strCity, e.strCountry].filter(Boolean).join(', '), result, poster: e.strThumb || e.strPoster || e.strBanner || '',
      about: e.strDescriptionEN || '' });
  }
}

// Darts from TheSportsDB (PDC): one event per session, its matches written out as text, for example
// "Quarter-Finals" then "Martin Schindler 10-7 Niels Zonneveld", or "1 Joe Cullen v Tommy Morris" before they play.
function dartsMatches(text) {
  const rounds = [];
  let round = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(?:\d+[.)]?\s+)?(.+?)\s+(?:(\d+)\s*[-–]\s*(\d+)|v|vs\.?)\s+(.+?)$/i);
    if (!m) { round = { name: line, matches: [] }; rounds.push(round); continue; }
    if (!round) { round = { name: '', matches: [] }; rounds.push(round); }
    const played = m[2] !== undefined;
    const as = played ? Number(m[2]) : null, bs = played ? Number(m[3]) : null;
    round.matches.push({ a: m[1].trim(), b: m[4].trim(), as, bs, played, winner: played ? (as > bs ? 'a' : bs > as ? 'b' : '') : '' });
  }
  return rounds.filter((r) => r.matches.length);
}

// The PDC World Championship from its Wikipedia page (text CC BY-SA 4.0), where volunteers add each set as it is won.
// One event per session. Everything read here is only ever shown as text.
const WIKI_API = 'https://en.wikipedia.org/w/api.php?action=query&prop=revisions&rvslots=main&redirects=1&format=json&formatversion=2';
const DARTS_ROUNDS = { 1: 'First round', 2: 'Second round', 3: 'Third round', 4: 'Fourth round', QF: 'Quarter-finals', SF: 'Semi-finals', F: 'Final' };

// The page is named after the year of the final: played from December to early January, looked at from December to mid January.
function wikiDartsYear(now) {
  const m = now.getMonth();
  return m === 11 ? now.getFullYear() + 1 : m === 0 && now.getDate() <= 15 ? now.getFullYear() : 0;
}

function wikiPlayer(cell) {
  let s = cell.replace(/'{2,}/g, '');
  const avg = s.match(/\|\s*avg\s*=\s*(\d{2,3}(?:\.\d+)?)/) || s.match(/\s(\d{2,3}\.\d+)\s*$/);
  const t = s.match(/\{\{\s*(?:PDCFlag|flagathlete|nowrap|flagicon)\s*\|\s*([^|{}]*)/i);
  s = (t ? t[1] : s.replace(/\{\{[^{}]*\}\}/g, '')).replace(/\s\d{2,3}\.\d+\s*$/, '').replace(/\s+/g, ' ').trim();
  return { name: s.slice(0, 40), avg: avg ? avg[1] : '' };
}

// The schedule tables as sessions: { when, name, matches }.
function wikiDarts(text, year) {
  const src = String(text || '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/gi, '').replace(/<br\s*\/?>|&nbsp;/gi, ' ')
    .replace(/\[\[(?:[^\[\]|]*\|)?([^\[\]|]*)\]\]/g, '$1')
    // A stray "||" inside a template would split the row in the wrong place.
    .replace(/\{\{[^{}]*\}\}/g, (t) => t.replace(/\|{2,}/g, '|'));
  const at = src.search(/^==\s*Schedule\s*==/m);
  if (at < 0) return [];
  const rest = src.slice(at + 5), end = rest.search(/^==[^=]/m), part = end < 0 ? rest : rest.slice(0, end);
  const score = (c) => { const m = String(c || '').match(/\{\{\s*dart score\s*\|\s*(\d{1,2})\s*\|\s*(\d{1,2})/i); return m ? [Number(m[1]), Number(m[2])] : null; };
  const sessions = [];
  for (const day of part.split(/\{\{\s*hidden begin/i).slice(1)) {
    const d = day.match(/title\s*=\s*(?:[A-Za-z]+,\s*)?(\d{1,2})\s+(December|January)/);
    if (!d) continue;
    const jan = d[2] === 'January';
    for (const table of day.split(/^\{\|/m).slice(1)) {
      const head = table.match(/^\|\+(.*)$/m), clock = head && head[1].match(/(\d{1,2}):(\d{2})/);
      if (!clock) continue;
      // Times are UK winter time, the same as UTC.
      const when = new Date(Date.UTC(jan ? year : year - 1, jan ? 0 : 11, Number(d[1]), Number(clock[1]), Number(clock[2])));
      const need = Math.ceil((table.match(/\|\s*Set \d+\s*$/gm) || []).length / 2) || 3;
      let round = '';
      const matches = [];
      for (const row of table.split(/^\|-.*$/m).slice(1)) {
        const cells = row.replace(/^\|\}[\s\S]*$/m, '').trim().replace(/\n\s*\|/g, '||').replace(/^\|/, '').split('||')
          .map((c) => c.replace(/^\s*(?:[a-z]+\s*=\s*(?:"[^"]*"|[^\s|"]+)\s*)+\|(?!\|)/i, '').trim());
        if (!/^'*\d{1,3}'*$/.test(cells[0] || '')) continue;
        cells.shift();
        const r = String(cells[0] || '').replace(/'/g, '').toUpperCase();
        if (DARTS_ROUNDS[r]) { round = DARTS_ROUNDS[r]; cells.shift(); }
        const a = wikiPlayer(cells[0] || ''), b = wikiPlayer(cells[2] || ''), total = score(cells[1]);
        const sets = cells.slice(3).map(score).filter(Boolean);
        // The score is only filled in at the end, so count the sets won. The last set can need a two-leg lead.
        let as = 0, bs = 0;
        for (const [x, y] of sets) {
          const top = Math.max(x, y), decider = as === need - 1 && bs === need - 1;
          if (x === y || top < 3 || (decider && Math.abs(x - y) < 2 && top < 6)) continue;
          if (x > y) as++; else bs++;
        }
        if (total && (Math.max(...total) >= need || total[0] + total[1] > as + bs)) [as, bs] = total;
        // A walkover has no score, only its winner in bold.
        const won = (c) => /'''|\|\s*b\s*=\s*1/.test(c || ''), walk = /\bw\/o\b|walkover/i.test(cells[1] || '') && won(cells[0]) !== won(cells[2]);
        if (walk) { as = won(cells[0]) ? 'w/o' : ''; bs = as ? '' : 'w/o'; }
        const played = walk || Math.max(as, bs) >= need;
        matches.push({ a: a.name, b: b.name, as, bs, played, live: !played && (sets.length > 0 || as + bs > 0), winner: !played ? '' : walk ? (as ? 'a' : 'b') : as > bs ? 'a' : 'b', walk,
          sets: sets.map((x) => x.join('-')), avgA: a.avg, avgB: b.avg, round });
      }
      if (matches.length) sessions.push({ when, name: (head[1].match(/(Morning|Afternoon|Evening)/i) || ['Session'])[0], matches });
    }
  }
  return sessions.sort((x, y) => x.when - y.when);
}

// Sessions as the tile's events: the last few, the one being played and the next few.
function wikiDartsEvents(sessions, updated, now) {
  const out = [];
  for (const s of sessions) {
    const done = s.matches.every((m) => m.played), age = now - s.when;
    const state = done || age > 7 * 3600000 ? 'post' : age >= 0 || s.matches.some((m) => m.live) ? 'in' : 'pre';
    const rounds = [];
    for (const m of s.matches) {
      if (!m.a || !m.b) continue;
      let r = rounds.find((x) => x.name === m.round);
      if (!r) rounds.push(r = { name: m.round, matches: [] });
      r.matches.push(m);
    }
    const id = 'wdc-' + s.when.toISOString().slice(0, 13), names = [...new Set(s.matches.map((m) => m.round))].filter(Boolean).join(' and ');
    out.push({ uid: 'darts:' + id, id, sport: 'darts', kind: 'darts', path: 'darts', league: 'PDC Darts', wiki: true,
      name: 'World Darts Championship' + (names ? ', ' + names.toLowerCase() : ''), title: 'World Championship' + (names ? ', ' + names.toLowerCase() : ''),
      when: s.when, timed: true, state, status: state === 'pre' ? spWhen(s.when) : state === 'in' ? 'Set by set' : dayLabel(s.when) + ' ' + s.name.toLowerCase(),
      source: 'from Wikipedia, updated ' + (updated.toDateString() === now.toDateString() ? updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : dayLabel(updated)),
      venue: 'Alexandra Palace, London', rounds, poster: '', about: '' });
  }
  return [...out.filter((e) => e.state === 'post').slice(-4), ...out.filter((e) => e.state === 'in'), ...out.filter((e) => e.state === 'pre').slice(0, 3)];
}

// Asks first whether the page has changed, and only then for the page itself.
async function loadWikiDarts(f, now) {
  const year = wikiDartsYear(now);
  if (!year) { f.wiki = null; return; }
  if (now < (f.wikiNext || 0)) return;
  const url = WIKI_API + '&titles=' + year + '_PDC_World_Darts_Championship&rvprop=ids%7Ctimestamp';
  const rev = (r) => { const p = ((r.query || {}).pages || [])[0] || {}; return (p.revisions || [])[0]; };
  try {
    const last = rev(await spGet(url));
    if (!last) throw new Error('no page');
    if (!f.wiki || f.wiki.id !== last.revid || f.wiki.year !== year) {
      const got = rev(await spGet(url + '%7Ccontent', 20000)), sessions = wikiDarts(got && got.slots && got.slots.main && got.slots.main.content, year);
      // A half-saved or rearranged page: keep what was there before.
      if (!sessions.length) throw new Error('no schedule');
      f.wiki = { id: got.revid, year, sessions, updated: new Date(got.timestamp) };
    }
    f.wikiNext = 0;
  } catch (e) {
    f.wikiNext = +now + 5 * 60000;
    panelLog('darts, Wikipedia: ' + (e && e.message));
  }
}

async function loadDarts(f) {
  const now = new Date();
  await loadWikiDarts(f, now);
  // TheSportsDB is updated by hand and rarely, so it is asked far less often than Wikipedia.
  if (now >= (f.handNext || 0)) {
    try { await loadHandDarts(f); f.handNext = +now + ([...f.events.values()].some((e) => !e.wiki && e.state === 'in') ? 3 : 30) * 60000; }
    catch (e) { if (!f.wiki) throw e; f.handNext = +now + 10 * 60000; }
  }
  for (const [id, e] of f.events) if (e.wiki) f.events.delete(id);
  if (!f.wiki) return;
  f.label = 'PDC';
  // Wikipedia's sessions stand in for TheSportsDB's days of the same tournament.
  const s = f.wiki.sessions, from = s[0].when - 86400000, to = +s[s.length - 1].when + 86400000;
  for (const [id, e] of f.events) if (/world (darts )?championship/i.test(e.name) && !/women|youth|junior|senior|wdf/i.test(e.name) && e.when > from && e.when < to) f.events.delete(id);
  for (const e of wikiDartsEvents(s, f.wiki.updated, now)) f.events.set(e.id, e);
}

async function loadHandDarts(f) {
  const site = 'https://www.thesportsdb.com/api/v1/json/123/';
  const [next, past] = await Promise.all([spGet(site + 'eventsnextleague.php?id=4554').catch(() => ({})), spGet(site + 'eventspastleague.php?id=4554').catch(() => ({}))]);
  const list = [...((next && next.events) || []), ...((past && past.events) || [])];
  if (!list.length) throw new Error('none');
  f.label = 'PDC';
  for (const e of list) {
    // Many sessions have no start time ("00:00:00"): those show the day only.
    const timed = e.strTime && e.strTime !== '00:00:00';
    const when = new Date(timed ? (e.strTimestamp || e.dateEvent + 'T' + e.strTime) + (/[zZ]|[+-]\d\d:?\d\d$/.test(e.strTimestamp || '') ? '' : 'Z') : e.dateEvent + 'T12:00:00Z');
    const rounds = dartsMatches(e.strResult);
    const all = rounds.flatMap((r) => r.matches);
    const today = new Date().toDateString() === new Date(e.dateEvent + 'T12:00:00').toDateString();
    // A day often has two sessions, added one at a time: all matches played does not mean the day is over.
    const played = all.length > 0 && all.every((m) => m.played);
    const done = /^(FT|AOT|Finished|Match Finished)$/i.test(e.strStatus || '') || (played && !today);
    const on = !done && (all.some((m) => m.played) || (timed ? Date.now() > when && Date.now() - when < 8 * 3600000 : today && new Date().getHours() >= 12));
    const name = String(e.strEvent || '').replace(/\s+/g, ' ').trim();
    f.events.set(e.idEvent, { uid: 'darts:' + e.idEvent, id: e.idEvent, sport: 'darts', kind: 'darts', path: 'darts', league: e.strLeague || 'PDC Darts',
      name, title: name.replace(/^(Paddy Power|Ladbrokes|Betfair|Cazoo|BetMGM|Mr Vegas|Bet365|Unibet|TOTO|Grand Slam of Darts by)\s+/i, ''),
      when, timed, state: done ? 'post' : on ? 'in' : 'pre', status: done ? 'Results' : on ? (all.some((m) => m.played) ? 'Results so far' : 'Today') : timed ? spWhen(when) : dayLabel(when),
      venue: [e.strVenue, e.strCity, e.strCountry].filter(Boolean).join(', '), rounds, poster: e.strThumb || e.strPoster || e.strBanner || '', about: e.strDescriptionEN || '' });
  }
}
// "Today", "Tomorrow", "Fri" or "12 Dec", for a day with no start time.
function dayLabel(d) {
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date())) / 86400000);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : diff > 1 && diff < 7 ? d.toLocaleDateString([], { weekday: 'long' }) : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

// Every event a tab shows, from all of its leagues.
function sportEvents(t, key) {
  const out = [];
  for (const p of SPORTS[key].paths(t)) for (const ev of feedOf(p).events.values()) out.push(ev);
  return out;
}
const feedsFor = (t, key) => SPORTS[key].paths(t).map(feedOf);

// "Your teams": names typed on the tile, matched against teams, drivers, players and fighters.
function mineList(t) { return String(t.mine || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length > 1); }
function isMine(ev, mine) {
  if (!mine.length) return false;
  const names = [];
  if (ev.kind === 'team') for (const s of [ev.home, ev.away]) if (s) names.push(s.name, s.full, s.abbr);
  if (ev.kind === 'race') for (const s of ev.sessions || []) for (const d of s.drivers.slice(0, 20)) names.push(d.name);
  if (ev.kind === 'golf') for (const p of (ev.players || []).slice(0, 80)) names.push(p.name);
  if (ev.kind === 'fights') for (const b of ev.bouts || []) names.push(b.a.name, b.b.name);
  if (ev.kind === 'boxing') names.push(ev.name);
  if (ev.kind === 'darts') for (const r of ev.rounds || []) for (const m of r.matches) names.push(m.a, m.b);
  const low = names.filter(Boolean).map((n) => n.toLowerCase());
  return mine.some((m) => low.some((n) => n === m || n.includes(m)));
}

// Whether one side (a team) is one you follow
function sideMine(side, mine) {
  const names = side ? [side.name, side.full, side.abbr].filter(Boolean).map((n) => n.toLowerCase()) : [];
  return mine.some((m) => names.some((n) => n === m || n.includes(m)));
}
const nameMine = (name, mine) => !!name && mine.some((m) => name.toLowerCase().includes(m));

// Live first, then results (newest first), then what is coming (soonest first); your teams first in each.
function sortGames(list, mine) {
  const rank = (e) => (e.state === 'in' ? 0 : e.state === 'post' ? 1 : 2);
  return list.slice().sort((a, b) => rank(a) - rank(b) || (isMine(b, mine) - isMine(a, mine)) || (rank(a) === 1 ? b.when - a.when : a.when - b.when));
}

/* ---------- The tile ---------- */

// The tile's own choices, ticked on the panel: which sports have tabs, which competitions and tours, and alerts.
function sportsOptions(t) {
  const at = sheetLayer();
  const rows = h('div.rows');
  const change = (f) => { f(); save(); layout(); draw(); };
  // An empty list means "all", as in the editor; ticking turns it into an explicit list.
  const tick = (key, all, id) => change(() => {
    const now = t[key] && t[key].length ? t[key] : all.slice();
    const next = now.includes(id) ? now.filter((x) => x !== id) : all.filter((x) => x === id || now.includes(x));
    if (!next.length) return toast('Keep at least one ticked.');
    t[key] = next;
  });
  const box = (on, title, sub, tap) => h('button.row' + (on ? '.active' : ''), { onclick: tap }, icon(on ? 'check' : 'add'), h('div', null, h('span', null, title), h('span.sub', null, sub || '')));
  const head = (title, note) => h('div.rowHead', null, h('b', null, title), h('span.sub', null, note));
  const draw = () => {
    const keys = tileSports(t);
    rows.replaceChildren(
      head('Sports', 'Each ticked sport gets a tab'),
      ...SPORT_KEYS.map((k) => box(keys.includes(k), SPORTS[k].mark + '  ' + SPORTS[k].name, '', () => tick('sports', SPORT_KEYS, k))),
      ...(keys.includes('football') ? [head('Football competitions', 'What the football tab shows'),
        ...FOOTBALL_LEAGUES.map(([id, name]) => box((t.leagues || []).includes(id), name, '', () => tick('leagues', FOOTBALL_LEAGUES.map((l) => l[0]), id)))] : []),
      ...(keys.includes('golf') ? [head('Golf tours', 'What the golf tab shows'),
        ...GOLF_TOURS.map(([id, name]) => box((t.tours || []).includes(id), name, '', () => tick('tours', GOLF_TOURS.map((g) => g[0]), id)))] : []),
      head('Alerts', 'Pop-ups for goals and scores in live games'),
      ...[['', 'Every goal and score'], ['mine', 'Only your teams and players'], ['off', 'No alerts']].map(([v, name]) =>
        box((t.alerts || '') === v, name, v === 'mine' ? 'Your teams are set in the editor' : '', () => change(() => { if (v) t.alerts = v; else delete t.alerts; }))),
      box(!!t.sound, 'Play a sound with alerts', '', () => change(() => { if (t.sound) delete t.sound; else t.sound = true; })));
  };
  draw();
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Sports options')), rows);
}

// The background, in the weather tile's style: a glow of the sport's colour (CSS) with a few faint things
// drifting slowly behind the scores: the sport's gear, and the badges of teams playing (live and yours first).
const SPORT_GEAR = { football: ['⚽', '🥅', '👟'], nfl: ['🏈', '🏟️', '🏆'], nba: ['🏀', '👟', '🏆'], mlb: ['⚾', '🧢', '🏟️'], nhl: ['🏒', '🥅', '🏆'],
  f1: ['🏎️', '🏁', '🏆'], golf: ['⛳', '🏌️', '🏆'], mma: ['🥋', '🏆', '🔔'], boxing: ['🥊', '🔔', '🏆'], darts: ['🎯', '🏆', '🍺'] };
// Where each floating thing sits, in percent of the tile, and its size in cqmin.
const SPORT_SLOTS = [[78, 18, 26], [8, 66, 20], [58, 70, 17], [32, 22, 14], [90, 62, 15], [46, 44, 12]];

function sportsFloat(fx, tab, events, mine) {
  const sides = events.slice().sort((a, b) => (b.state === 'in') - (a.state === 'in'))
    .flatMap((e) => [e.home, e.away]).filter((s) => s && s.logo);
  const ours = sides.filter((s) => mine.some((m) => (s.full || s.name || '').toLowerCase().includes(m)));
  const logos = [...new Set([...ours, ...sides].map((s) => s.logo))].slice(0, 3);
  const gear = SPORT_GEAR[tab] || [SPORTS[tab].mark];
  const things = SPORT_SLOTS.map((_, i) => (i % 2 && logos[i >> 1] ? { logo: logos[i >> 1] } : { mark: gear[i % gear.length] }));
  const key = tab + things.map((x) => x.logo || x.mark).join();
  if (fx.dataset.key === key) return;
  fx.dataset.key = key;
  fx.replaceChildren(...things.map((x, i) => {
    const [left, top, size] = SPORT_SLOTS[i];
    const style = { left: left + '%', top: top + '%', fontSize: size + 'cqmin', width: x.logo ? size + 'cqmin' : '', animationDuration: 26 + i * 7 + 's', animationDelay: -i * 5 + 's' };
    return x.logo ? h('img.spFloat.logo', { src: spPic(x.logo), alt: '', style, onerror: (e) => e.target.remove() }) : h('span.spFloat', { style }, x.mark);
  }));
}

// Tabs fit the tile however many there are, always on one row so the scores never move down: tighter first, then
// names for all but the last two or so sports, which move into a "+N" tab that lists them in a sheet (a wide tile
// keeps its names); then just the sport marks (the picked sport keeps its name) with "+N" for what is still left.
// A tab hidden under the strip's scroll arrows was easy to miss, so arrows are the last resort.
function fitSportTabs(tabs, spot) {
  if (!tabs.isConnected || !tabs.clientWidth) return false;
  const over = () => tabs.scrollWidth > tabs.clientWidth + 2;
  tabs.classList.remove('tight', 'wrap', 'marks');
  const old = tabs.querySelector('.spMore');
  if (old) old.remove();
  const all = [...tabs.querySelectorAll('.spTab')];
  all.forEach((b) => { b.hidden = false; });
  tabs.classList.add('tight');
  if (!over()) return true;
  const more = h('button.spTab.spMore', { 'aria-label': 'More sports', onclick: () => openSheet('Sports', async () =>
    all.filter((b) => b.hidden).map((b) => ({ title: b.querySelector('.spMark').textContent + ' ' + b.getAttribute('aria-label'), icon: 'flag', tap: () => b.click() }))) }, '+1');
  tabs.append(more);
  // Hides sports from the end (never the picked one) until the row fits or `most` are hidden.
  const squeeze = (most) => {
    for (let i = all.length - 1; i >= 0 && over() && all.filter((b) => b.hidden).length < most; i--) {
      if (all[i].classList.contains('on')) continue;
      all[i].hidden = true;
      more.textContent = '+' + all.filter((b) => b.hidden).length;
    }
  };
  squeeze(Math.min(3, Math.floor(all.length / 3)));
  if (!over()) return true;
  all.forEach((b) => { b.hidden = false; });
  more.textContent = '+1';
  tabs.classList.add('marks');
  if (!over()) { more.remove(); return true; }
  squeeze(all.length);
  return true;
}

TYPES.sports = {
  fields: [
    ['sports', 'Tabs', 'checks', () => SPORT_KEYS.map((k) => [k, SPORTS[k].mark + ' ' + SPORTS[k].name])],
    ['leagues', 'Football competitions', 'checks', () => FOOTBALL_LEAGUES, (t) => tileSports(t).includes('football')],
    ['tours', 'Golf tours', 'checks', () => GOLF_TOURS, (t) => tileSports(t).includes('golf')],
    ['mine', 'Your teams, drivers, players and fighters, separated by commas. They come first, with a star', 'text'],
    ['alerts', 'Alerts', 'select', () => [['', 'Every goal and score in a live game'], ['mine', 'Only for your teams and players'], ['off', 'No alerts']]],
    ['sound', 'Play a sound with alerts', 'check']
  ],
  build(t, node, spot) {
    if (!t.leagues) t.leagues = FOOTBALL_START.slice();
    if (!t.tours) t.tours = ['pga'];
    const keys = tileSports(t);
    node.classList.add('sports');
    if (spot.h <= 2 || spot.w < 5) return sportsTicker(t, node, spot, keys);
    node.classList.add('spBoard');
    let tab = localStorage.getItem('sportsTab:' + t.id);
    if (!keys.includes(tab)) tab = keys[0];
    const tabs = h('div.spTabs.hStrip'), body = h('div.spBody');
    tabs.hidden = keys.length < 2;
    const fx = h('div.spFx', { 'aria-hidden': 'true' });
    node.append(fx, h('div.spBar', null, tabs, press('settings', 'Choose sports and alerts', () => sportsOptions(t))), body);
    let drawn = '';
    const pick = (k) => { tab = k; localStorage.setItem('sportsTab:' + t.id, k); drawn = ''; draw(); body.scrollTop = 0; };
    const draw = () => {
      node.dataset.sport = tab;
      const mine = mineList(t);
      // Tabs: a dot on any sport with a game on now.
      const liveIn = keys.map((k) => sportEvents(t, k).filter((e) => e.state === 'in').length);
      const tabKey = tab + liveIn.join();
      if (tabs.dataset.key !== tabKey) {
        tabs.dataset.key = tabKey;
        tabs.replaceChildren(...keys.map((k, i) => h('button.spTab' + (k === tab ? '.on' : '') + (liveIn[i] ? '.live' : ''), { onclick: () => pick(k), 'data-sport': k, 'aria-label': SPORTS[k].name },
          h('span.spMark', null, SPORTS[k].mark), h('span.spName', null, SPORTS[k].name), liveIn[i] ? h('i.spDot') : null)));
        tabs.dataset.fit = '';
      }
      // Measured once the tile is on screen.
      if (!tabs.dataset.fit && fitSportTabs(tabs, spot)) tabs.dataset.fit = '1';
      const events = sportEvents(t, tab), feeds = feedsFor(t, tab);
      sportsFloat(fx, tab, events, mine);
      const key = tab + ':' + sportsRev + ':' + spot.w + 'x' + spot.h + ':' + Math.floor(Date.now() / 60000);
      if (key === drawn) return;
      drawn = key;
      const scroll = body.scrollTop;
      // The floating props are for a board of scores: behind a waiting or problem message they only get in the way.
      node.classList.toggle('spQuiet', !events.length);
      if (!events.length) {
        const waiting = feeds.some((f) => !f.next || f.loading);
        const problem = feeds.map((f) => f.error).find(Boolean);
        body.replaceChildren(h('div.spEmpty', null, h('span.spMark', null, SPORTS[tab].mark),
          h('b', null, !feeds.length ? 'No ' + (tab === 'golf' ? 'tours' : 'competitions') + ' chosen yet' : waiting ? 'Getting scores...' : problem || 'Nothing on right now'),
          h('span.sub', null, waiting || problem ? '' : 'Live games, results and fixtures show here.'),
          !feeds.length && typeof tileSetupButton === 'function' ? tileSetupButton(t) : null)); // connections.js
        return;
      }
      const view = { team: teamBoard, race: raceBoard, golf: golfBoard, fights: fightBoard, boxing: boxingBoard, darts: dartsBoard }[SPORTS[tab].kind];
      body.replaceChildren(view(events, t, spot, mine));
      body.scrollTop = scroll;
    };
    return draw;
  }
};

// A small tile: one game at a time, live ones first, turning every few seconds.
function sportsTicker(t, node, spot, keys) {
  node.classList.add('spTicker');
  const box = h('div.spTickBox');
  node.append(box);
  let at = 0, turned = Date.now(), drawn = '';
  return () => {
    const mine = mineList(t);
    let list = sortGames(keys.flatMap((k) => sportEvents(t, k)).filter((e) => !e.stub), mine);
    const live = list.filter((e) => e.state === 'in');
    list = live.length ? live : list.filter((e) => e.state === 'post' ? Date.now() - e.when < 2 * 86400000 : true).slice(0, 8);
    if (Date.now() - turned > 7000 && list.length > 1) { at++; turned = Date.now(); }
    const ev = list.length ? list[at % list.length] : null;
    const key = (ev ? ev.uid : '') + ':' + sportsRev + ':' + (at % Math.max(1, list.length));
    if (key === drawn) return;
    drawn = key;
    node.dataset.sport = ev ? ev.sport : keys[0];
    if (!ev) {
      // The same words as the bigger board: waiting, the feed's problem, or nothing on.
      const feeds = keys.flatMap((k) => feedsFor(t, k));
      const waiting = feeds.some((f) => !f.next || f.loading), problem = feeds.map((f) => f.error).find(Boolean);
      box.replaceChildren(h('div.spEmpty.small', null, h('span.spMark', null, SPORTS[keys[0]].mark),
        h('span.sub', null, waiting ? 'Getting scores...' : problem || 'Nothing on right now')));
      return;
    }
    const card = gameLine(ev, mine);
    card.classList.add('spSwap');
    box.replaceChildren(card);
  };
}

// One line for any kind of event, for the small tile.
function gameLine(ev, mine) {
  const open = () => openGame(ev);
  const mark = h('span.spMark', null, SPORTS[ev.sport].mark);
  if (ev.kind === 'team') return gameCard(ev, mine, true);
  let title = ev.name, sub = ev.status;
  if (ev.kind === 'race') {
    const s = currentSession(ev);
    title = raceName(ev);
    sub = s && s.state !== 'pre' && s.drivers[0] ? s.name + ': ' + s.drivers.slice(0, 3).map((d) => lastName(d.name)).join(', ') : sessionLine(ev);
  } else if (ev.kind === 'golf') {
    const p = (ev.players || [])[0];
    sub = p ? p.place + ' ' + p.name + ' ' + p.score + (ev.state === 'in' && p.thru ? ' (' + p.thru + ')' : '') : ev.status;
  } else if (ev.kind === 'fights') {
    const b = ev.bouts.find((x) => x.state === 'in') || ev.bouts[0];
    sub = b ? b.a.short + ' vs ' + b.b.short + (b.state === 'in' ? ', round ' + b.round : '') : ev.status;
  } else if (ev.kind === 'boxing') sub = ev.state === 'post' ? ev.result || 'Result' : spWhen(ev.when);
  else if (ev.kind === 'darts') {
    title = ev.title;
    const all = (ev.rounds || []).flatMap((r) => r.matches), last = all.find((m) => m.live) || all.filter((m) => m.played).pop();
    sub = last ? dartsLine(last) : all[0] ? all[0].a + ' v ' + all[0].b + ', ' + ev.status : ev.status;
  }
  return h('button.spLine' + (ev.state === 'in' ? '.live' : ''), { onclick: open }, mark,
    h('span.spLineText', null, h('b', null, title), h('span.sub', null, sub)), ev.state === 'in' ? h('i.spDot') : null);
}

/* ---------- Team sports: a card per game ---------- */

function teamBoard(events, t, spot, mine) {
  const list = sortGames(events, mine);
  const groups = [['Live', list.filter((e) => e.state === 'in')], ['Results', list.filter((e) => e.state === 'post')], ['Coming up', list.filter((e) => e.state === 'pre')]];
  const several = new Set(events.map((e) => e.league)).size > 1;
  return h('div.spGrid', null, groups.filter(([, l]) => l.length).flatMap(([title, l]) => [
    h('div.spHead' + (title === 'Live' ? '.live' : ''), null, title === 'Live' ? h('i.spDot') : null, h('b', null, title), h('span.sub', null, String(l.length))),
    ...l.map((e) => gameCard(e, mine, false, several))]));
}

function gameCard(ev, mine, slim, showLeague) {
  const sport = SPORTS[ev.sport];
  const first = sport.homeFirst ? [ev.home, ev.away] : [ev.away, ev.home];
  const played = ev.state !== 'pre';
  const row = (s) => h('div.spTeam' + (played && ev.state === 'post' && s.winner ? '.won' : '') + (played && ev.state === 'post' && !s.winner && ev.home.winner !== ev.away.winner ? '.lost' : ''), null,
    s.logo ? h('img.spLogo', { src: spPic(s.logo), alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }) : h('i.spBlob', { style: { background: s.color } }),
    h('span.spName', null, s.name), ev.situation && ev.situation.possession && ev.situation.possession === s.id ? h('span.spBall', null, '🏈') : null,
    h('b.spScore', null, played && s.score !== null ? String(s.score) : ''));
  const status = ev.state === 'pre' ? spWhen(ev.when) : ev.status;
  const extra = [];
  if (!slim && ev.goals && ev.goals.length) {
    const line = (side) => ev.goals.filter((g) => g.team === side.id).map((g) => (g.red ? '🟥 ' : '') + lastName(g.who) + ' ' + g.min + (g.pen ? ' (pen)' : g.own ? ' (og)' : '')).join(', ');
    const a = line(first[0]), b = line(first[1]);
    if (a || b) extra.push(h('div.spGoals', null, h('span', null, a ? '⚽ ' + a : ''), h('span', null, b ? '⚽ ' + b : '')));
  }
  if (!slim && ev.state === 'in' && ev.situation) {
    const s = ev.situation;
    if (ev.sport === 'mlb') extra.push(h('div.spSit', null, diamond(s.on), h('span', null, (s.balls || 0) + '-' + (s.strikes || 0) + ', ' + (s.outs || 0) + ' out' + (s.outs === 1 ? '' : 's'))));
    if (ev.sport === 'nfl' && s.down) extra.push(h('div.spSit' + (s.redZone ? '.red' : ''), null, h('span', null, s.down + (s.spot ? ' at ' + s.spot : ''))));
  }
  if (!slim && ev.state === 'pre' && ev.tv) extra.push(h('div.spMeta.sub', null, ev.tv));
  const card = h('button.spGame' + (ev.state === 'in' ? '.live' : '') + (isMine(ev, mine) ? '.mine' : '') + (ev.flashUntil > Date.now() ? '.flash' : '') + (slim ? '.slim' : ''), {
    onclick: () => openGame(ev), 'data-state': ev.state
  },
  h('div.spStripe', { style: { background: 'linear-gradient(' + first[0].color + ',' + first[1].color + ')' } }),
  h('div.spTeams', null, row(first[0]), row(first[1])),
  h('div.spStatus', null, ev.state === 'in' ? h('i.spDot') : null, h('span', null, status),
    showLeague || slim ? h('span.spLeague', null, slim ? SPORTS[ev.sport].mark + ' ' + ev.league : ev.league) : null,
    isMine(ev, mine) ? h('span.spStar', null, '★') : null),
  ...extra);
  // Football's minute as a bar along the bottom.
  if (ev.state === 'in' && ev.sport === 'football') {
    const m = parseInt(ev.status, 10);
    if (!isNaN(m)) card.style.setProperty('--progress', clamp(m / 90, 0, 1));
  }
  return card;
}

const lastName = (n) => { const p = String(n || '').replace(/^[A-Z]\.\s*/, '').split(' '); return p.length > 1 ? p.slice(1).join(' ') : p[0]; };

// Bases for baseball: first, second, third.
function diamond(on) {
  const b = (x, y, lit) => '<rect x="' + x + '" y="' + y + '" width="9" height="9" transform="rotate(45 ' + (x + 4.5) + ' ' + (y + 4.5) + ')" class="' + (lit ? 'on' : '') + '"/>';
  const node = h('span.spDiamond');
  node.innerHTML = '<svg viewBox="0 0 34 26">' + b(22, 10, on[0]) + b(12.5, 1, on[1]) + b(3, 10, on[2]) + '</svg>';
  return node;
}

/* ---------- F1: the weekend, the track and the order ---------- */

// "Etihad Airways Abu Dhabi Grand Prix" -> "Abu Dhabi Grand Prix": the sponsor goes, the place stays.
function raceName(ev) {
  const name = String(ev.name || ''), m = name.match(/(\S+)\s+(\S+)\s+Grand Prix$/i);
  if (!m) return name;
  return (/^(Abu|Saudi|United|Mexico|São|Sao|Las|Emilia|Great)$/i.test(m[1]) ? m[1] + ' ' : '') + m[2] + ' Grand Prix';
}
function currentSession(ev) {
  const s = ev.sessions || [];
  return s.find((x) => x.state === 'in') || s.filter((x) => x.state === 'post').pop() || s.find((x) => x.state === 'pre') || null;
}
function sessionLine(ev) {
  if (ev.stub) return 'Next race weekend, ' + spWhen(ev.when);
  const next = (ev.sessions || []).find((x) => x.state === 'pre');
  return next ? next.name + ' ' + spWhen(next.when) : ev.status;
}

// The race a board is showing, when one was picked from its season list.
const raceFocus = {};

function raceBoard(events, t, spot, mine) {
  const list = sortGames(events, mine);
  const picked = raceFocus[t.id] && list.find((e) => e.uid === raceFocus[t.id]);
  const ev = picked || list.find((e) => e.state === 'in') || list.find((e) => e.weekend) || list.find((e) => e.state === 'post' && Date.now() - e.when < 4 * 86400000) || list.find((e) => e.state === 'pre') || list[0];
  const others = list.filter((e) => e !== ev);
  // A big tile gets a season column: recent podiums and the races to come.
  if (spot.w >= 20 && !spot.inner) {
    const board = raceBoard([ev], t, { w: spot.w - 9, h: spot.h, inner: true }, mine);
    return h('div.spRaceWithSeason', null, board, seasonRail(list, ev, t));
  }
  const wide = spot.w >= 9;
  const s = ev.stub ? null : currentSession(ev);
  const order = s && s.state !== 'pre' ? s.drivers : [];
  const fits = Math.max(3, Math.floor((spot.h * CELL - 120) / 34)) * (spot.w >= 14 ? 2 : 1);
  const map = h('div.spTrack');
  if (wide) trackMap(ev, map);
  if (ev.stub && !ev.plan && !ev.planAsked) { ev.planAsked = true; f1Plan(ev).then(() => { sportsRev++; }); }
  return h('div.spRace' + (wide ? '.wide' : ''), null,
    wide ? h('button.spTrackBox', { onclick: () => openGame(ev) }, map) : null,
    h('div.spRaceInfo', null,
      h('button.spRaceTop', { onclick: () => openGame(ev) },
        h('b', null, raceName(ev)), h('span.sub', null, [ev.circuit, ev.city].filter(Boolean).join(', ') || (ev.stub ? 'Next on the calendar' : ''))),
      ev.sessions && ev.sessions.length ? h('div.spSessions', null, ev.sessions.map((x) => h('span.spChip.' + x.state + (x === s ? '.on' : ''), null, x.name,
        h('small', null, x.state === 'in' ? 'LIVE' : x.state === 'post' ? '✓' : spWhen(x.when))))) : ev.stub ? h('div.spPlanBox', null, raceCountdown(ev), planBlock(ev)) : h('span.sub', null, sessionLine(ev)),
      order.length ? h('div.spOrder' + (spot.w >= 14 ? '.two' : ''), null, h('span.spOrderHead.sub', null, (s.state === 'in' ? 'Live order, ' : '') + s.name),
        order.slice(0, fits).map((d) => driverRow(d, mine))) : null,
      others.length ? raceChips(others, 3) : null));
}

// The season column: recent races with their podium, then the next ones with a countdown. Tap one to show it on the board.
function seasonRail(list, current, t) {
  const past = list.filter((e) => e.state === 'post').sort((a, b) => b.when - a.when).slice(0, 4);
  const next = list.filter((e) => e.state !== 'post').sort((a, b) => a.when - b.when).slice(0, 4);
  const pick = (e) => { if (raceFocus[t.id] === e.uid) delete raceFocus[t.id]; else raceFocus[t.id] = e.uid; sportsRev++; };
  const card = (e) => {
    const podium = e.state === 'post' && e.race ? e.race.drivers.slice(0, 3) : [];
    const days = Math.ceil((e.when - Date.now()) / 86400000);
    return h('button.spRaceCard.' + e.state + (e === current ? '.on' : ''), { onclick: () => pick(e) },
      h('div.spRaceCardTop', null, h('b', null, raceName(e).replace(/ Grand Prix$/i, ' GP')),
        h('span.sub', null, e.state === 'in' ? '● LIVE' : e.state === 'post' ? dayLabel(e.when) : days > 1 ? 'in ' + days + ' days' : dayLabel(e.when))),
      podium.length ? h('div.spPodium', null, podium.map((d, i) => { const team = f1Team(d.name); return h('span.spPodiumRow', null, h('b', null, ['🥇', '🥈', '🥉'][i]),
        h('i.spTeamBar', { style: { background: team ? '#' + team.colour : 'var(--muted)' } }), h('span', null, lastName(d.name))); }))
        : h('span.sub', null, e.when.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: e.when.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined }) + (e.city ? ' · ' + e.city.split(',')[0] : '')));
  };
  return h('div.spSeasonRail', null,
    past.length ? h('div.spHead', null, h('b', null, 'Recent races')) : null, ...past.map(card),
    next.length ? h('div.spHead', null, h('b', null, 'Coming up')) : null, ...next.map(card));
}
// Recent races with their winner, then the next ones with their date: tap one to see it in full.
function raceChips(list, each) {
  const past = list.filter((e) => e.state === 'post').sort((a, b) => b.when - a.when).slice(0, each).reverse();
  const next = list.filter((e) => e.state !== 'post').sort((a, b) => a.when - b.when).slice(0, each);
  const short = (e) => raceName(e).replace(/ Grand Prix$/i, ' GP');
  const chip = (e) => {
    const win = e.state === 'post' && e.race && e.race.drivers[0];
    const team = win ? f1Team(win.name) : null;
    return h('button.spChip.spRaceChip.' + e.state, { onclick: () => openGame(e), style: team ? { '--team': '#' + team.colour } : {} },
      h('span', null, short(e)), h('small', null, win ? '🏆 ' + lastName(win.name) : e.state === 'in' ? 'LIVE' : dayLabel(e.when)));
  };
  return h('div.spSeason', null, h('span.sub', null, past.length && next.length ? 'Recent and next races' : past.length ? 'Recent races' : 'Next races'),
    h('div.spSeasonList.hStrip', null, [...past, ...next].map(chip)));
}

function driverRow(d, mine) {
  const team = f1Team(d.name);
  const row = h('div.spDriver' + (mine.some((m) => d.name.toLowerCase().includes(m)) ? '.mine' : ''), null,
    h('b.spPos', null, String(d.pos || '')), h('i.spTeamBar', { style: { background: team ? '#' + team.colour : 'var(--muted)' } }),
    h('span.spDriverName', null, team && team.acronym ? h('b', null, team.acronym) : null, ' ', d.name), team ? h('span.sub', null, team.team) : null);
  return row;
}

// Team colours and three-letter names for drivers, from OpenF1 (refreshed twice a day).
let f1Teams = null, f1TeamsAt = 0;
function f1Team(name) {
  if (Date.now() - f1TeamsAt > 12 * 3600000) {
    f1TeamsAt = Date.now();
    spGet('https://api.openf1.org/v1/drivers?session_key=latest', 15000).then((list) => {
      f1Teams = {};
      for (const d of list || []) f1Teams[plain(d.last_name)] ={ team: d.team_name, colour: d.team_colour || '888888', acronym: d.name_acronym, number: d.driver_number, photo: d.headshot_url };
      sportsRev++;
    }).catch(() => { f1TeamsAt = Date.now() - 11 * 3600000; });
  }
  if (!f1Teams) return null;
  const parts = String(name || '').split(' ');
  return f1Teams[plain(parts.slice(1).join(' '))] || f1Teams[plain(parts.pop())] || null;
}
// "Hülkenberg" and "Hulkenberg" are the same driver.
const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// The circuit's outline from MultiViewer, found through OpenF1's list of race weekends. Kept for good once found.
const trackCache = {};
async function trackFor(ev) {
  const key = (ev.circuit || raceName(ev)).toLowerCase();
  if (trackCache[key]) return trackCache[key];
  const stored = localStorage.getItem('f1track:' + key);
  if (stored) return (trackCache[key] = JSON.parse(stored));
  const want = raceName(ev).replace(/ Grand Prix$/i, '').toLowerCase();
  const year = (ev.when || new Date()).getFullYear();
  let meeting = null;
  for (const y of [year, year - 1, year - 2]) {
    let list = [];
    try { list = await spGet('https://api.openf1.org/v1/meetings?year=' + y, 15000); } catch (e) { continue; }
    meeting = (list || []).find((m) => (m.circuit_short_name && key.includes(m.circuit_short_name.toLowerCase())) ||
      (m.meeting_name && want && m.meeting_name.toLowerCase().includes(want)) || (m.meeting_name && String(ev.name).toLowerCase().includes(m.meeting_name.replace(/ Grand Prix$/i, '').toLowerCase())));
    if (meeting) { meeting.year = y; break; }
  }
  if (!meeting) throw new Error('No map for this circuit');
  let map = null;
  for (const y of [meeting.year, meeting.year - 1]) {
    try { map = await spGet('https://api.multiviewer.app/api/v1/circuits/' + meeting.circuit_key + '/' + y, 15000); break; } catch (e) { /* try the year before */ }
  }
  if (!map || !map.x) throw new Error('No map for this circuit');
  // Every third point is plenty for a drawing, and keeps what is stored small.
  const keep = { x: map.x.filter((_, i) => i % 3 === 0), y: map.y.filter((_, i) => i % 3 === 0), rotation: map.rotation || 0,
    corners: (map.corners || []).map((c) => ({ n: c.number, x: c.trackPosition.x, y: c.trackPosition.y })), name: map.circuitName || ev.circuit };
  try { localStorage.setItem('f1track:' + key, JSON.stringify(keep)); } catch (e) { /* storage full: fine */ }
  return (trackCache[key] = keep);
}

function trackSvg(m, corners) {
  const a = (m.rotation * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const cx = (Math.min(...m.x) + Math.max(...m.x)) / 2, cy = (Math.min(...m.y) + Math.max(...m.y)) / 2;
  // Turned the way F1's own graphics show it, with y going up the screen.
  const turn = (x, y) => [(x - cx) * cos - (y - cy) * sin, -((x - cx) * sin + (y - cy) * cos)];
  const pts = m.x.map((x, i) => turn(x, m.y[i]));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = Math.max(maxX - minX, maxY - minY) * 0.08;
  const vb = [minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2].map((n) => Math.round(n)).join(' ');
  const w = Math.max(maxX - minX, maxY - minY) / 60;
  const d = 'M' + pts.map((p) => Math.round(p[0]) + ' ' + Math.round(p[1])).join('L') + 'Z';
  const start = pts[0];
  let marks = '';
  if (corners) for (const c of m.corners) {
    const [x, y] = turn(c.x, c.y);
    marks += '<circle class="corner" cx="' + Math.round(x) + '" cy="' + Math.round(y) + '" r="' + Math.round(w * 2.2) + '"/><text x="' + Math.round(x) + '" y="' + Math.round(y) + '" font-size="' + Math.round(w * 2.6) + '">' + c.n + '</text>';
  }
  return '<svg viewBox="' + vb + '" preserveAspectRatio="xMidYMid meet"><path class="glow" d="' + d + '" stroke-width="' + Math.round(w * 3.2) + '"/><path class="road" d="' + d + '" stroke-width="' + Math.round(w * 1.4) + '"/>' +
    '<path class="lap" d="' + d + '" stroke-width="' + Math.round(w * 0.9) + '" pathLength="100"/>' +
    '<circle class="startLine" cx="' + Math.round(start[0]) + '" cy="' + Math.round(start[1]) + '" r="' + Math.round(w * 1.3) + '"/>' + marks + '</svg>';
}

function trackMap(ev, box, corners) {
  box.replaceChildren(h('span.sub', null, 'Drawing the circuit...'));
  trackFor(ev).then((m) => { if (box.isConnected || !box.parentNode) box.innerHTML = trackSvg(m, corners); },
    () => box.replaceChildren(h('span.spMark.big', null, '🏁')));
}

/* ---------- Golf: the leaderboard ---------- */

function golfBoard(events, t, spot, mine) {
  const list = sortGames(events, mine).filter((e) => !e.stub || events.length === 1);
  const ev = list[0];
  const rows = Math.max(3, Math.floor((spot.h * CELL - 130) / 36));
  const cols = spot.w >= 14 ? 2 : 1;
  const others = list.slice(1).filter((e) => !e.stub);
  const players = (ev.players || []).slice(0, rows * cols);
  return h('div.spGolf', null,
    h('button.spRaceTop', { onclick: () => openGame(ev) }, h('b', null, ev.name), h('span.sub', null, (ev.state === 'in' ? '● ' : '') + (ev.detail || ev.status) + (ev.league ? ', ' + ev.league : ''))),
    players.length ? h('div.spBoardRows' + (cols === 2 ? '.two' : ''), null, players.map((p) => golfRow(p, ev, mine))) : h('span.sub', null, ev.stub ? 'Starts ' + spWhen(ev.when) : 'The field is not out yet'),
    others.length ? eventChips(others, (e) => (e.players || [])[0] ? (e.state === 'post' ? '🏆 ' : '') + lastName(e.players[0].name) + ' ' + e.players[0].score : spWhen(e.when)) : null);
}

function golfRow(p, ev, mine) {
  const under = /^-/.test(p.score);
  return h('button.spPlayer' + (mine.some((m) => p.name.toLowerCase().includes(m)) ? '.mine' : '') + (p.flash > Date.now() ? '.flash' : ''), { onclick: () => scorecard(ev, p) },
    h('b.spPos', null, p.place), p.flag ? h('img.spFlag', { src: spPic(p.flag), alt: '', loading: 'lazy' }) : h('i'), h('span.spDriverName', null, p.name),
    h('b.spToPar' + (under ? '.under' : ''), null, p.score), h('span.sub', null, ev.state === 'in' ? (p.today ? p.today + ' ' : '') + (p.thru ? (p.thru === 'F' ? 'F' : 'thru ' + p.thru) : '') : p.today));
}

// Other events of the same sport (the last one, the next one, other tours), each a chip to open it.
function eventChips(list, sub) {
  return h('div.spSeasonList.spEventChips.hStrip', null, list.slice(0, 6).map((e) => h('button.spChip.' + e.state, { onclick: () => openGame(e) },
    h('span', null, e.state === 'post' ? 'Last: ' : e.state === 'in' ? 'Live: ' : 'Next: '), h('b', null, e.name), h('small', null, sub(e)))));
}

/* ---------- MMA: the card ---------- */

function fightBoard(events, t, spot, mine) {
  const list = sortGames(events, mine);
  const ev = list.find((e) => e.state === 'in') || list.find((e) => e.state === 'pre' && !e.stub) || list[0];
  const rest = list.filter((e) => e !== ev && !e.stub);
  return h('div.spFights', null,
    h('button.spRaceTop', { onclick: () => openGame(ev) }, h('b', null, ev.name), h('span.sub', null, (ev.state === 'in' ? '● Live now' : ev.state === 'post' ? 'Results' : spWhen(ev.when)) + (ev.league ? ', ' + ev.league : ''))),
    h('div.spBouts', null, (ev.bouts || []).map((b, i) => boutCard(b, i === 0, mine, ev))),
    rest.length ? eventChips(rest, (e) => e.state === 'post' ? 'Results' : spWhen(e.when)) : null);
}

// How a finished fight ended: "KO/TKO, round 2, 3:41".
const boutEnd = (b) => [b.method, b.round ? 'round ' + b.round : '', b.clock && b.clock !== '-' ? b.clock : ''].filter(Boolean).join(', ');

function boutCard(b, main, mine, ev) {
  const who = (f) => h('div.spFighter' + (b.state === 'post' && f.winner ? '.won' : b.state === 'post' && (b.a.winner || b.b.winner) ? '.lost' : '') + (mine.some((m) => f.name.toLowerCase().includes(m)) ? '.mine' : ''), null,
    f.flag ? h('img.spFlag', { src: spPic(f.flag), alt: '', loading: 'lazy' }) : null, h('span.spName', null, f.name), h('span.sub', null, f.record), b.state === 'post' && f.winner ? h('b.spWin', null, 'WIN') : null);
  return h('button.spBout' + (main ? '.main' : '') + (b.state === 'in' ? '.live' : ''), { onclick: (e) => { e.stopPropagation(); boutDetail(ev, b); } },
    h('div.spBoutTop', null, h('span.sub', null, main ? 'Main event, ' + b.cls : b.cls),
      h('span.spBoutState', null, b.state === 'in' ? '● Round ' + b.round + ' ' + b.clock : b.state === 'post' ? (b.method ? boutEnd(b) : b.status || 'Final') : spWhen(b.when))),
    who(b.a), h('span.spVs', null, 'VS'), who(b.b));
}

// A fighter's profile (height, reach, age, stance, team), kept for the session.
const mmaPeople = {};
function mmaPerson(id) {
  if (!id) return Promise.resolve(null);
  return mmaPeople[id] || (mmaPeople[id] = spGet('https://sports.core.api.espn.com/v2/sports/mma/athletes/' + id, 15000).catch(() => { delete mmaPeople[id]; return null; }));
}

// One fight in full: both fighters side by side, the tale of the tape, and how it ended.
function boutDetail(ev0, b0) {
  const pop = popup(b0.a.name + ' vs ' + b0.b.name);
  pop.node.closest('#sheet').classList.add('wide');
  const box = h('div.spBoutDetail.sports', { 'data-sport': ev0 ? ev0.sport : 'mma' });
  pop.body.append(box);
  let people = [null, null];
  const draw = () => {
    const ev = ev0 ? fresh(ev0) : null;
    const b = (ev && (ev.bouts || []).find((x) => x.id === b0.id)) || b0;
    const main = ev && ev.bouts && ev.bouts[0] && ev.bouts[0].id === b.id;
    const done = b.state === 'post', decided = b.a.winner || b.b.winner;
    const corner = (f, p, side) => h('div.spCorner.' + side + (done && f.winner ? '.won' : done && decided ? '.lost' : ''), null,
      f.photo ? h('img.spHeadshot', { src: spPic(f.photo), alt: '', onerror: (e) => { e.target.replaceWith(h('span.spMark.big', null, '🥋')); } }) : h('span.spMark.big', null, '🥋'),
      h('div.spCornerName', null, f.flag ? h('img.spFlag', { src: spPic(f.flag), alt: '' }) : null, h('b', null, f.name)),
      p && p.nickname ? h('span.sub', null, '"' + p.nickname + '"') : null,
      h('span.spRecord', null, f.record || ''), done && f.winner ? h('b.spWin', null, 'WINNER') : null);
    const stat = (label, fn) => {
      const x = people[0] ? fn(people[0]) : '', y = people[1] ? fn(people[1]) : '';
      return x || y ? [h('span.l', null, x || '-'), h('span.sub', null, label), h('span.r', null, y || '-')] : [];
    };
    const tape = [
      ...[h('span.l', null, b.a.record || '-'), h('span.sub', null, 'Record'), h('span.r', null, b.b.record || '-')],
      ...stat('Age', (p) => p.age ? String(p.age) : ''), ...stat('Height', (p) => p.displayHeight || ''), ...stat('Reach', (p) => p.displayReach || ''),
      ...stat('Weight', (p) => p.displayWeight || ''), ...stat('Stance', (p) => (p.stance && p.stance.text) || ''), ...stat('Country', (p) => (p.citizenshipCountry && p.citizenshipCountry.abbreviation) || p.citizenship || ''),
      ...stat('Team', (p) => (p.association && p.association.name) || '')];
    const judges = b.a.cards.length && b.a.cards.length === b.b.cards.length ? h('div.spJudges', null, h('span.sub', null, "Judges' scores"),
      ...b.a.cards.map((x, i) => h('span.spJudge', null, x + '–' + b.b.cards[i]))) : null;
    const winner = b.a.winner ? b.a : b.b.winner ? b.b : null;
    box.replaceChildren(corner(b.a, people[0], 'a'),
      h('div.spTape', null,
        h('div.spTapeTop', null, h('b', null, (main ? 'Main event · ' : '') + b.cls), h('span.sub', null, b.rounds + ' rounds' + (ev ? ' · ' + ev.name : ''))),
        h('div.spTapeResult' + (b.state === 'in' ? '.live' : ''), null,
          b.state === 'in' ? [h('i.spDot'), h('b', null, 'Round ' + b.round + ' · ' + b.clock)]
            : done ? [h('b', null, winner ? winner.name + ' wins' : 'No contest or draw'), h('span', null, boutEnd(b))]
              : [h('b', null, spWhen(b.when)), h('span.sub', null, 'Not started')]),
        judges,
        h('div.spTapeRows', null, tape)),
      corner(b.b, people[1], 'b'));
  };
  draw();
  Promise.all([mmaPerson(b0.a.id), mmaPerson(b0.b.id)]).then((p) => { people = p; if (box.isConnected) draw(); });
  let rev = sportsRev;
  const timer = setInterval(() => { if (!box.isConnected) return clearInterval(timer); if (rev !== sportsRev) { rev = sportsRev; draw(); } }, 2000);
}

/* ---------- Boxing ---------- */

function boxingBoard(events, t, spot, mine) {
  const list = sortGames(events, mine);
  const next = list.filter((e) => e.state !== 'post'), done = list.filter((e) => e.state === 'post');
  const card = (e) => h('button.spFight' + (e.state === 'in' ? '.live' : ''), { onclick: () => openGame(e) },
    e.poster ? h('img.spPoster', { src: spPic(e.poster + (e.poster.includes('/preview') ? '' : '/preview')), alt: '', loading: 'lazy', onerror: (x) => { x.target.remove(); } }) : h('span.spMark.big', null, '🥊'),
    h('div', null, h('b', null, e.name), h('span.sub', null, e.state === 'post' ? spWhen(e.when) : (e.state === 'in' ? '● Tonight' : spWhen(e.when)) + (e.venue ? ', ' + e.venue : '')),
      e.result ? h('span.spResult', null, e.result) : null));
  return h('div.spGrid', null,
    next.length ? [h('div.spHead', null, h('b', null, 'Coming up')), ...next.map(card)] : null,
    done.length ? [h('div.spHead', null, h('b', null, 'Results')), ...done.map(card)] : null);
}

/* ---------- Darts ---------- */

const dartsLine = (m) => m.walk ? (m.winner === 'a' ? m.a + ' w/o ' + m.b : m.b + ' w/o ' + m.a) : m.played || m.live ? m.a + ' ' + m.as + '-' + m.bs + ' ' + m.b : m.a + ' v ' + m.b;

// Where the scores come from and how fresh they are.
const dartsStatus = (e) => e.status + (e.wiki ? (e.state === 'pre' ? '' : ' ' + e.source) : e.state === 'in' ? ' (added by hand, not live)' : '') + (e.venue ? ', ' + e.venue : '');

// One match: both players, the sets or legs, the winner lit. "full" adds the legs in each set and the averages.
function dartsMatch(m, mine, full) {
  const me = (n) => mine.some((x) => n.toLowerCase().includes(x));
  const side = (who, name, score) => h('span.spDartsP' + (m.winner === who ? '.won' : m.winner ? '.lost' : '') + (me(name) ? '.mine' : ''), null,
    h('span.spName', null, name), (m.played || m.live) && score !== '' ? h('b.spDartsS', null, String(score)) : null);
  const sets = m.sets && m.sets.length && (m.live || full);
  return h('div.spDartsM' + (m.live ? '.on' : m.played ? '' : '.next'), null, side('a', m.a, m.as), h('i.spVs', null, m.live ? h('i.spDot') : m.played ? '' : 'v'), side('b', m.b, m.bs),
    sets ? h('div.spDartsSets', null, full && m.avgA ? h('small', null, 'avg ' + m.avgA) : null, m.sets.map((s) => h('span', null, s)), full && m.avgB ? h('small', null, 'avg ' + m.avgB) : null) : null);
}

function dartsBoard(events, t, spot, mine) {
  const list = sortGames(events, mine);
  const room = spot.w >= 10 ? 8 : 5;
  const card = (e) => {
    const all = e.rounds.flatMap((r) => r.matches.map((m) => Object.assign({ round: r.name }, m)));
    // The match being played, then results newest first (the end of the list), then what is next.
    const shown = [...all.filter((m) => m.live), ...all.filter((m) => m.played).reverse(), ...all.filter((m) => !m.live && !m.played)];
    return h('button.spDarts' + (e.state === 'in' ? '.live' : ''), { onclick: () => openGame(e) },
      h('div.spDartsTop', null, h('span.spMark', null, '🎯'), h('div', null, h('b', null, e.title), h('span.sub', null, dartsStatus(e)))),
      shown.length ? h('div.spDartsList', null, shown.slice(0, room).map((m) => dartsMatch(m, mine)), shown.length > room ? h('span.sub', null, '+' + (shown.length - room) + ' more') : null)
        : h('span.sub', null, 'The draw shows here once it is out'));
  };
  const groups = [['On now', list.filter((e) => e.state === 'in' && e.wiki)], ['Today', list.filter((e) => e.state === 'in' && !e.wiki)], ['Coming up', list.filter((e) => e.state === 'pre')], ['Results', list.filter((e) => e.state === 'post')]];
  return h('div.spGrid.spDartsGrid', null, groups.filter(([, l]) => l.length).flatMap(([title, l]) => [
    h('div.spHead' + (title === 'On now' ? '.live' : ''), null, title === 'On now' ? h('i.spDot') : null, h('b', null, title)), ...l.map(card)]));
}

// A dartboard: 20 numbered segments, the treble and double rings and the bull, with three darts landing in the treble 20.
function dartboardSvg() {
  const order = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const pt = (r, a) => [(r * Math.sin(a)).toFixed(2), (-r * Math.cos(a)).toFixed(2)];
  const wedge = (r1, r2, a1, a2, fill) => {
    const [x1, y1] = pt(r2, a1), [x2, y2] = pt(r2, a2), [x3, y3] = pt(r1, a2), [x4, y4] = pt(r1, a1);
    return '<path fill="' + fill + '" d="M' + x1 + ' ' + y1 + 'A' + r2 + ' ' + r2 + ' 0 0 1 ' + x2 + ' ' + y2 + 'L' + x3 + ' ' + y3 + 'A' + r1 + ' ' + r1 + ' 0 0 0 ' + x4 + ' ' + y4 + 'Z"/>';
  };
  let s = '<svg viewBox="-120 -120 240 240" class="spDartboard"><circle r="118" fill="#151515"/>';
  order.forEach((n, i) => {
    const a1 = (i - 0.5) * Math.PI / 10, a2 = (i + 0.5) * Math.PI / 10, dark = i % 2 === 0;
    s += wedge(6.4, 58, a1, a2, dark ? '#1c1c1c' : '#efe3c4') + wedge(58, 64.5, a1, a2, dark ? '#d42b2b' : '#1f9a4a') +
      wedge(64.5, 93, a1, a2, dark ? '#1c1c1c' : '#efe3c4') + wedge(93, 100, a1, a2, dark ? '#d42b2b' : '#1f9a4a');
    const [x, y] = pt(109, i * Math.PI / 10);
    s += '<text x="' + x + '" y="' + y + '" class="n">' + n + '</text>';
  });
  s += '<circle r="16" fill="#1f9a4a"/><circle r="6.4" fill="#d42b2b"/><g class="wires"><circle r="100"/><circle r="93"/><circle r="64.5"/><circle r="58"/><circle r="16"/><circle r="6.4"/></g>';
  // Three darts in the treble 20, one after another.
  [[-5, -61, -8], [1, -60, 4], [6, -62, 12]].forEach(([x, y, tilt], i) =>
    s += '<g class="dart d' + i + '" transform="translate(' + x + ' ' + y + ') rotate(' + tilt + ')"><g class="fly"><path d="M0 0 L-1.4 -14 L1.4 -14 Z" fill="#ccc"/><rect x="-2.2" y="-34" width="4.4" height="20" rx="1.6" fill="#333"/><path d="M0 -32 L-9 -50 L0 -45 L9 -50 Z" fill="var(--spA)"/></g></g>');
  return s + '</svg>';
}

function dartsDetail(ev0, body) {
  body.classList.add('spDartsDetail');
  const board = h('div.spDartsBoardBox'), list = h('div.spDartsRounds');
  board.innerHTML = dartboardSvg();
  body.append(board, list);
  const draw = () => {
    const ev = fresh(ev0);
    const mine = mineList(sportsTiles()[0] || {});
    list.replaceChildren(h('div.spRaceTop', null, h('b', null, ev.name), h('span.sub', null, dartsStatus(ev))),
      ...(ev.rounds.length ? ev.rounds.map((r) => h('div.spDartsRound', null, r.name ? h('div.spHead', null, h('b', null, r.name)) : null,
        h('div.spDartsList', null, r.matches.map((m) => dartsMatch(m, mine, true)))))
        : [h('p.sub', null, 'The matches show here once the draw is out.')]),
      ev.about ? h('p.spDartsAbout.sub', null, ev.about.slice(0, 700) + (ev.about.length > 700 ? '...' : '')) : '');
  };
  draw();
  let rev = sportsRev;
  const timer = setInterval(() => { if (!body.isConnected) return clearInterval(timer); if (rev !== sportsRev) { rev = sportsRev; draw(); } }, 2000);
}

/* ---------- A game in full: tap any card ---------- */

function openGame(ev) {
  const at = sheetLayer(true);
  const body = h('div.spDetail', { 'data-sport': ev.sport });
  const title = ev.kind === 'team' ? (SPORTS[ev.sport].homeFirst ? ev.home.name + ' v ' + ev.away.name : ev.away.name + ' at ' + ev.home.name) : ev.kind === 'race' ? raceName(ev) : ev.name;
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('span.spMark', null, SPORTS[ev.sport].mark), h('b', null, title),
    h('span.spSheetLeague.sub', null, ev.league || '')), body);
  body.classList.add('sports');
  body.dataset.sport = ev.sport;
  const show = { team: teamDetail, race: raceDetail, golf: golfDetail, fights: fightDetail, boxing: boxingDetail, darts: dartsDetail }[ev.kind];
  show(ev, body);
}

// The newest copy of an event, after the feed has refreshed.
const fresh = (ev) => feedOf(ev.path).events.get(ev.id) || ev;

// Football, NFL, NBA, MLB and NHL: the score, what happened, the numbers, and a picture of the pitch, field or diamond.
function teamDetail(ev0, body) {
  const score = h('div.spBig'), visual = h('div.spVisual'), feed = h('div.spFeed'), numbers = h('div.spNumbers');
  body.classList.add('spTeamDetail');
  body.append(score, visual, feed, numbers);
  let sum = null, busy = false, lastSum = 0;
  const draw = () => {
    const ev = fresh(ev0);
    bigScore(ev, sum, score);
    if (sum) {
      drawVisual(ev, sum, visual);
      drawFeed(ev, sum, feed);
      drawNumbers(ev, sum, numbers);
    }
  };
  const load = async () => {
    if (busy) return;
    busy = true;
    try { sum = await espn(ev0.path + '/summary?event=' + ev0.id, 15000); lastSum = Date.now(); } catch (e) { if (!sum) feed.replaceChildren(h('p.sub', null, 'The details did not load. They will try again shortly.')); }
    busy = false;
    if (body.isConnected) draw();
  };
  draw();
  feed.replaceChildren(h('p.sub', null, 'Getting the details...'));
  load();
  let rev = sportsRev;
  const timer = setInterval(() => {
    if (!body.isConnected) return clearInterval(timer);
    const ev = fresh(ev0);
    if (ev.state === 'in' && Date.now() - lastSum > 20000) load();
    else if (rev !== sportsRev) { rev = sportsRev; draw(); }
  }, 2000);
}

function bigScore(ev, sum, box) {
  const first = SPORTS[ev.sport].homeFirst ? [ev.home, ev.away] : [ev.away, ev.home];
  const team = (s) => h('div.spBigTeam', { style: { '--team': s.color } },
    s.logo ? h('img', { src: spPic(s.logo), alt: '' }) : h('i.spBlob', { style: { background: s.color } }), h('b', null, s.full || s.name), h('span.sub', null, s.record));
  const played = ev.state !== 'pre';
  const lines = first[0].lines.length && ev.sport !== 'football' ? lineTable(ev, first) : null;
  const winChance = sum && sum.winprobability && sum.winprobability.length ? sum.winprobability[sum.winprobability.length - 1].homeWinPercentage : null;
  const info = sum && sum.gameInfo ? [sum.gameInfo.venue && sum.gameInfo.venue.fullName, sum.gameInfo.attendance ? Number(sum.gameInfo.attendance).toLocaleString() + ' fans' : ''].filter(Boolean).join(', ') : ev.venue;
  box.replaceChildren(...[
    h('div.spBigRow', null, team(first[0]),
      h('div.spBigScore' + (ev.state === 'in' ? '.live' : ''), null,
        h('b', null, played ? first[0].score + ' – ' + first[1].score : 'v'),
        h('span', null, ev.state === 'in' ? h('i.spDot') : null, ev.state === 'pre' ? spWhen(ev.when) : ev.status)),
      team(first[1])),
    lines,
    winChance !== null && ev.state === 'in' ? h('div.spChance', null, h('span.sub', null, 'Win chance'),
      h('div.spChanceBar', { style: { '--a': first[0].color, '--b': first[1].color, '--p': (first[0] === ev.home ? winChance : 1 - winChance) } }),
      h('span.sub', null, Math.round((first[0] === ev.home ? winChance : 1 - winChance) * 100) + '% ' + first[0].abbr)) : null,
    h('div.spMeta.sub', null, [ev.round, info, ev.tv].filter(Boolean).join('  ·  ')),
    ev.note ? h('p.spNote', null, ev.note) : null].filter(Boolean));
}

function lineTable(ev, first) {
  const n = Math.max(first[0].lines.length, first[1].lines.length);
  const head = ev.sport === 'mlb' ? (i) => String(i + 1) : ev.sport === 'nhl' ? (i) => (i < 3 ? String(i + 1) : i === 3 ? 'OT' : 'SO') : (i) => (i < 4 ? 'Q' + (i + 1) : 'OT');
  const cell = (v) => h('span', null, v === undefined ? '' : String(v));
  return h('div.spLines', { style: { '--n': n } },
    h('span'), ...Array.from({ length: n }, (_, i) => h('span.sub', null, head(i))), h('b.sub', null, 'T'),
    ...first.flatMap((s) => [h('b', null, s.abbr), ...Array.from({ length: n }, (_, i) => cell(s.lines[i])), h('b', null, s.score === null ? '' : String(s.score))]));
}

// The middle picture: the pitch with line-ups and goals, the gridiron with the ball, the diamond with runners, or the top players.
function drawVisual(ev, sum, box) {
  if (ev.sport === 'football') return pitch(ev, sum, box);
  if (ev.sport === 'nfl') return gridiron(ev, sum, box);
  if (ev.sport === 'mlb') return ballpark(ev, sum, box);
  return leaders(ev, sum, box);
}

function pitch(ev, sum, box) {
  const rosters = sum.rosters || [];
  const home = rosters.find((r) => r.homeAway === 'home'), away = rosters.find((r) => r.homeAway === 'away');
  // Room beyond each goal line for the minutes of the goals scored there.
  let svg = '<svg viewBox="-11 -2 127 72" class="spPitch"><rect x="-11" y="-2" width="127" height="72" class="grass"/>';
  for (let i = 0; i < 10; i++) svg += '<rect x="' + i * 10.5 + '" y="0" width="5.25" height="68" class="stripe"/>';
  svg += '<g class="lines"><rect x="0" y="0" width="105" height="68"/><line x1="52.5" y1="0" x2="52.5" y2="68"/><circle cx="52.5" cy="34" r="9.15"/>' +
    '<rect x="0" y="13.84" width="16.5" height="40.32"/><rect x="88.5" y="13.84" width="16.5" height="40.32"/><rect x="0" y="24.84" width="5.5" height="18.32"/><rect x="99.5" y="24.84" width="5.5" height="18.32"/>' +
    '<rect x="-1.5" y="30.34" width="1.5" height="7.32"/><rect x="105" y="30.34" width="1.5" height="7.32"/></g>';
  const team = (r, left) => {
    if (!r) return '';
    const side = r.homeAway === 'home' ? ev.home : ev.away;
    const starters = (r.roster || []).filter((p) => p.starter);
    if (!starters.length) return '';
    const rows = String(r.formation || '').split('-').map(Number).filter((n) => n > 0);
    const rank = (p) => { const a = (p.position && p.position.abbreviation) || ''; return a === 'G' ? 0 : /WB/.test(a) ? 1.5 : /^(RB|LB|CD|CB|D|SW)/.test(a) ? 1 : /^DM/.test(a) ? 1.8 : /^AM|^CAM/.test(a) ? 3 : /^(RW|LW|W)$/.test(a) ? 3.5 : /^(F|CF|ST|S)/.test(a) ? 4 : 2; };
    // Wide right, right of centre, centre, left of centre, wide left.
    const lateral = (p) => { const a = (p.position && p.position.abbreviation) || ''; return /^R/.test(a) ? 0 : /-R$/.test(a) ? 1 : /^L/.test(a) ? 4 : /-L$/.test(a) ? 3 : 2; };
    const sorted = starters.slice().sort((a, b) => rank(a) - rank(b) || Number(a.formationPlace) - Number(b.formationPlace));
    const lines = [[sorted[0]]];
    let i = 1;
    for (const n of rows.length && rows.reduce((a, b) => a + b, 0) === sorted.length - 1 ? rows : [4, 4, 2]) { lines.push(sorted.slice(i, i + n)); i += n; }
    if (i < sorted.length) lines[lines.length - 1].push(...sorted.slice(i));
    let out = '';
    lines.forEach((line, li) => {
      // Facing the way they attack, a team's right side is at the bottom for the home side (attacking right) and the top for the away side.
      const order = line.slice().sort((a, b) => lateral(a) - lateral(b));
      const depth = li === 0 ? 4 : 11 + (li - 1) * (33 / Math.max(1, lines.length - 2));
      order.forEach((p, k) => {
        const across = ((k + 0.5) / order.length) * 68;
        const x = left ? depth : 105 - depth, y = left ? 68 - across : across;
        const name = lastName(p.athlete.shortName || p.athlete.displayName);
        out += '<g class="player' + (p.subbedOut ? ' off' : '') + '" transform="translate(' + x.toFixed(1) + ' ' + y.toFixed(1) + ')"><circle r="2.7" fill="' + side.color + '" stroke="' + side.alt + '"/>' +
          '<text class="num" fill="' + inkOn(side.color) + '">' + spEsc(p.jersey) + '</text><text class="nm" y="5.3">' + spEsc(name) + '</text></g>';
      });
    });
    return out;
  };
  // Where each goal went in from: a small ball under the players, so no name is covered.
  const ends = { left: [], right: [] };
  for (const k of sum.keyEvents || []) {
    if (!k.scoringPlay) continue;
    const isHome = k.team && k.team.id === ev.home.id;
    const own = /own goal/i.test((k.type && k.type.text) || '');
    // The home side attacks the right-hand goal (an own goal goes in at the other end).
    (isHome !== own ? ends.right : ends.left).push({ minute: (k.clock && k.clock.displayValue) || '', team: k.team && k.team.id === ev.away.id ? ev.away : ev.home });
    if (k.fieldPositionX === undefined) continue;
    const fx = k.fieldPositionX / 100 * 105, fy = k.fieldPositionY / 100 * 68;
    const x = isHome ? fx : 105 - fx, y = isHome ? fy : 68 - fy;
    svg += '<circle class="shot" cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="1.2"/>';
  }
  svg += team(home, true) + team(away, false);
  // The minutes, stacked beside the goal they went in.
  for (const [end, list] of Object.entries(ends)) {
    const x = end === 'left' ? -5.5 : 110.5;
    list.forEach((g, i) => {
      const y = 34 + (i - (list.length - 1) / 2) * 5;
      svg += '<g class="goal" transform="translate(' + x + ' ' + y.toFixed(1) + ')"><circle r="1.3" cy="-2.1" fill="' + g.team.color + '"/><text y="1.4">' + spEsc(g.minute) + '</text></g>';
    });
  }
  svg += '</svg>';
  const forms = [home, away].filter(Boolean).map((r) => (r.homeAway === 'home' ? ev.home.abbr : ev.away.abbr) + ' ' + (r.formation || ''));
  box.innerHTML = svg;
  box.prepend(h('div.spVisualTop.sub', null, forms.length && forms.join('').trim() ? 'Line-ups: ' + forms.join(', ') : 'Line-ups show about an hour before kick-off'));
}

function gridiron(ev, sum, box) {
  const s = ev.situation;
  let svg = '<svg viewBox="0 0 120 54" class="spField"><rect width="120" height="54" class="turf"/>' +
    '<rect width="10" height="54" fill="' + ev.away.color + '" opacity="0.85"/><rect x="110" width="10" height="54" fill="' + ev.home.color + '" opacity="0.85"/>' +
    '<text class="ez" x="5" y="27" transform="rotate(-90 5 27)">' + spEsc(ev.away.abbr) + '</text><text class="ez" x="115" y="27" transform="rotate(90 115 27)">' + spEsc(ev.home.abbr) + '</text>';
  for (let y = 10; y <= 110; y += 5) svg += '<line x1="' + y + '" y1="0" x2="' + y + '" y2="54" class="yd' + (y % 10 === 0 ? ' ten' : '') + '"/>';
  for (let y = 20; y <= 100; y += 10) svg += '<text x="' + y + '" y="9" class="num">' + (y <= 60 ? y - 10 : 110 - y) + '</text>';
  // Where the ball is: ESPN counts yardLine from the away end zone.
  if (s && s.yardLine !== undefined && ev.state === 'in') {
    const x = 10 + clamp(Number(s.yardLine), 0, 100);
    svg += '<line x1="' + x + '" y1="0" x2="' + x + '" y2="54" class="scrimmage"/><text x="' + x + '" y="30" class="ball">🏈</text>';
  }
  svg += '</svg>';
  box.innerHTML = svg;
  box.prepend(h('div.spVisualTop.sub', null, s && ev.state === 'in' ? [s.down, s.spot && 'ball on ' + s.spot].filter(Boolean).join(', ') || 'Live' : ev.state === 'pre' ? 'Kickoff ' + spWhen(ev.when) : 'Game over'));
  if (s && s.last && ev.state === 'in') box.append(h('p.spLast', null, s.last));
  box.append(leaders(ev, sum, h('div')));
}

function ballpark(ev, sum, box) {
  const s = ev.situation || {};
  const on = s.on || [false, false, false];
  const base = (x, y, lit) => '<rect x="' + (x - 4) + '" y="' + (y - 4) + '" width="8" height="8" transform="rotate(45 ' + x + ' ' + y + ')" class="base' + (lit ? ' on' : '') + '"/>';
  const dots = (n, max, cls) => Array.from({ length: max }, (_, i) => '<circle cx="' + (8 + i * 7) + '" cy="0" r="2.6" class="' + cls + (i < n ? ' on' : '') + '"/>').join('');
  let svg = '<svg viewBox="0 0 120 90" class="spDiamondBig"><path d="M60 86 L8 34 A74 74 0 0 1 112 34 Z" class="grass"/><path d="M60 80 L32 52 L60 24 L88 52 Z" class="dirt"/>' +
    base(88, 52, on[0]) + base(60, 24, on[1]) + base(32, 52, on[2]) + '<path d="M56 78 h8 v4 l-4 3 l-4 -3 z" class="plate"/>';
  if (ev.state === 'in') svg += '<g transform="translate(2 8)"><text x="0" y="1" class="lbl">B</text>' + dots(s.balls || 0, 4, 'ball') + '</g><g transform="translate(2 16)"><text x="0" y="1" class="lbl">S</text>' + dots(s.strikes || 0, 3, 'strike') + '</g><g transform="translate(2 24)"><text x="0" y="1" class="lbl">O</text>' + dots(s.outs || 0, 3, 'out') + '</g>';
  svg += '</svg>';
  box.innerHTML = svg;
  box.prepend(h('div.spVisualTop.sub', null, ev.state === 'in' ? [s.batter && 'At bat: ' + s.batter, s.pitcher && 'Pitching: ' + s.pitcher].filter(Boolean).join(', ') || ev.status : ev.state === 'pre' ? 'First pitch ' + spWhen(ev.when) : 'Game over'));
  if (s.last && ev.state === 'in') box.append(h('p.spLast', null, s.last));
}

// Top players for each side with their pictures.
function leaders(ev, sum, box) {
  const teams = (sum.leaders || []).filter((t) => t.leaders && t.leaders.length);
  if (!teams.length) { box.replaceChildren(h('p.sub', null, ev.state === 'pre' ? 'Top players show once the game starts.' : 'No player numbers for this game.')); return box; }
  box.replaceChildren(h('div.spLeaders', null, teams.map((t) => {
    const side = t.team && t.team.id === ev.home.id ? ev.home : ev.away;
    return h('div.spLeaderTeam', { style: { '--team': side.color } }, h('b', null, side.name),
      ...t.leaders.slice(0, 3).map((cat) => {
        const top = (cat.leaders || [])[0];
        if (!top) return null;
        return h('div.spLeader', null, top.athlete && top.athlete.headshot ? h('img', { src: spPic(typeof top.athlete.headshot === 'string' ? top.athlete.headshot : top.athlete.headshot.href), alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }) : h('i'),
          h('div', null, h('span.sub', null, cat.displayName), h('b', null, (top.athlete && (top.athlete.shortName || top.athlete.displayName)) || ''), h('span', null, top.displayValue)));
      }));
  })));
  return box;
}

// What happened, newest first: goals, cards and changes in football; scoring plays elsewhere.
function drawFeed(ev, sum, box) {
  let items = [];
  if (ev.sport === 'football') {
    items = (sum.keyEvents || []).filter((k) => /goal|card|substitution|penalty/i.test((k.type && k.type.type) || '')).map((k) => {
      const t = (k.type && k.type.type) || '', who = ((k.participants || [])[0] || {}).athlete;
      const mark = /goal/.test(t) ? '⚽' : /red/.test(t) ? '🟥' : /yellow/.test(t) ? '🟨' : /substitution/.test(t) ? '🔁' : '•';
      const side = k.team && k.team.id === ev.home.id ? ev.home : k.team && k.team.id === ev.away.id ? ev.away : null;
      const sub = /substitution/.test(t) && k.participants && k.participants[1] ? lastName(k.participants[0].athlete.displayName) + ' on, ' + lastName(k.participants[1].athlete.displayName) + ' off' : (who && who.displayName) || k.shortText || '';
      return { when: (k.clock && k.clock.displayValue) || '', mark, title: /goal/.test(t) ? 'Goal' + (/header/.test(t) ? ' (header)' : /penalty/.test(t) ? ' (penalty)' : /own/.test(t) ? ' (own goal)' : '') : k.type.text, sub, side, big: /goal/.test(t) };
    }).reverse();
  } else {
    const plays = sum.scoringPlays || (sum.plays || []).filter((p) => p.scoringPlay);
    items = plays.map((p) => {
      const side = p.team && (p.team.id === ev.home.id || p.team.abbreviation === ev.home.abbr) ? ev.home : ev.away;
      const per = p.period && p.period.number ? (ev.sport === 'mlb' ? ((p.period.type === 'Top' ? 'Top ' : p.period.type === 'Bottom' ? 'Bot ' : '') + p.period.number) : ev.sport === 'nhl' ? 'P' + p.period.number : 'Q' + p.period.number) : '';
      return { when: [per, p.clock && p.clock.displayValue].filter(Boolean).join(' '), mark: SPORTS[ev.sport].mark, title: (p.type && p.type.text) || 'Score',
        sub: p.text || '', side, score: p.awayScore !== undefined ? (SPORTS[ev.sport].homeFirst ? p.homeScore + '-' + p.awayScore : p.awayScore + '-' + p.homeScore) : '', big: /touchdown|home run|goal/i.test((p.type && p.type.text) || '') };
    }).reverse();
  }
  box.replaceChildren(h('div.spFeedTop.sub', null, ev.sport === 'football' ? 'Match events' : 'Scoring'),
    items.length ? h('div.spFeedList', null, items.map((x) => h('div.spEvent' + (x.big ? '.big' : ''), { style: x.side ? { '--team': x.side.color } : {} },
      h('span.spWhenTag', null, x.when), h('span.spEvMark', null, x.mark), h('div', null, h('b', null, x.title, x.score ? '  ' + x.score : ''), h('span.sub', null, x.sub)))))
      : h('p.sub', null, ev.state === 'pre' ? 'Nothing yet: it has not started.' : 'Nothing to show yet.'));
}

// Team numbers side by side, and the league table around both teams.
function drawNumbers(ev, sum, box) {
  const teams = (sum.boxscore && sum.boxscore.teams) || [];
  const first = SPORTS[ev.sport].homeFirst ? [ev.home, ev.away] : [ev.away, ev.home];
  const statsOf = (side) => { const t = teams.find((x) => x.team && x.team.id === side.id); return (t && t.statistics) || []; };
  const a = statsOf(first[0]), b = statsOf(first[1]);
  const WANT = {
    football: ['possessionPct', 'totalShots', 'shotsOnTarget', 'wonCorners', 'foulsCommitted', 'saves', 'offsides', 'yellowCards', 'accuratePasses'],
    nfl: ['totalYards', 'netPassingYards', 'rushingYards', 'firstDowns', 'thirdDownEff', 'turnovers', 'totalPenaltiesYards', 'possessionTime'],
    nba: ['fieldGoalPct', 'threePointFieldGoalPct', 'freeThrowPct', 'totalRebounds', 'assists', 'steals', 'blocks', 'turnovers', 'largestLead'],
    nhl: ['shotsTotal', 'powerPlayGoals', 'faceoffsWon', 'hits', 'blockedShots', 'takeaways', 'giveaways', 'penaltyMinutes'],
    mlb: ['hits', 'runs', 'errors', 'homeRuns', 'strikeouts', 'walks', 'avg']
  }[ev.sport] || [];
  const rows = [];
  for (const name of WANT) {
    const x = a.find((s) => s.name === name), y = b.find((s) => s.name === name);
    if (!x || !y) continue;
    const vx = spNum(x.displayValue), vy = spNum(y.displayValue), total = vx + vy || 1;
    rows.push(h('div.spStat', { style: { '--a': first[0].color, '--b': first[1].color, '--p': vx / total } },
      h('b', null, x.displayValue + (name === 'possessionPct' ? '%' : '')), h('span.sub', null, x.label || x.displayName || name), h('b', null, y.displayValue + (name === 'possessionPct' ? '%' : '')), h('i.spStatBar')));
  }
  // Fall back to whatever numbers there are.
  if (!rows.length && ev.state !== 'pre') for (const x of a.slice(0, 8)) {
    const y = b.find((s) => s.name === x.name);
    // Only real numbers: before a game ESPN sends labels with no values.
    if (!y || x.displayValue === undefined || y.displayValue === undefined || isNaN(parseFloat(x.displayValue))) continue;
    const vx = spNum(x.displayValue), vy = spNum(y.displayValue), total = vx + vy || 1;
    rows.push(h('div.spStat', { style: { '--a': first[0].color, '--b': first[1].color, '--p': vx / total } }, h('b', null, x.displayValue), h('span.sub', null, x.label || x.name), h('b', null, y.displayValue), h('i.spStatBar')));
  }
  const parts = [];
  if (rows.length) parts.push(h('div.spFeedTop.sub', null, h('span', null, first[0].abbr), h('span', null, 'Team numbers'), h('span', null, first[1].abbr)), ...rows);
  const table = leagueTable(ev, sum);
  if (table) parts.push(table);
  box.replaceChildren(...(parts.length ? parts : [h('p.sub', null, 'Numbers show once it starts.')]));
}

function leagueTable(ev, sum) {
  const group = sum.standings && sum.standings.groups && sum.standings.groups.find((g) => g.standings && (g.standings.entries || []).some((e) => e.id === ev.home.id || e.id === ev.away.id));
  if (!group) return null;
  const entries = group.standings.entries;
  const stat = (e, n) => { const s = (e.stats || []).find((x) => x.name === n || x.type === n); return s ? s.displayValue : ''; };
  const idx = entries.map((e, i) => (e.id === ev.home.id || e.id === ev.away.id ? i : -1)).filter((i) => i >= 0);
  const show = new Set();
  for (const i of idx) for (let k = i - 1; k <= i + 1; k++) if (k >= 0 && k < entries.length) show.add(k);
  const soccer = ev.sport === 'football';
  return h('div.spTable', null, h('div.spFeedTop.sub', null, group.header || (soccer ? 'Table' : 'Standings')),
    h('div.spTRow.head.sub', null, h('span', null, '#'), h('span', null, 'Team'), h('span', null, soccer ? 'P' : 'W'), h('span', null, soccer ? 'GD' : 'L'), h('span', null, soccer ? 'Pts' : 'PCT')),
    [...show].sort((x, y) => x - y).map((i) => {
      const e = entries[i], ours = e.id === ev.home.id || e.id === ev.away.id;
      return h('div.spTRow' + (ours ? '.ours' : ''), null, h('span', null, stat(e, 'rank') || String(i + 1)), h('span', null, e.team),
        h('span', null, soccer ? stat(e, 'gamesPlayed') : stat(e, 'wins')), h('span', null, soccer ? stat(e, 'pointDifferential') : stat(e, 'losses')), h('b', null, soccer ? stat(e, 'points') : stat(e, 'winPercent')));
    }));
}

/* ---------- F1 in full ---------- */

function raceDetail(ev0, body) {
  body.classList.add('spRaceDetail');
  const map = h('div.spTrack.big'), side = h('div.spRaceSide');
  body.append(map, side);
  trackMap(ev0, map, true);
  let pick = null;
  const draw = () => {
    const ev = fresh(ev0);
    const s = pick ? (ev.sessions || []).find((x) => x.id === pick) || currentSession(ev) : currentSession(ev);
    const mine = mineList(sportsTiles()[0] || {});
    side.replaceChildren(...[
      h('div.spRaceTop', null, h('b', null, raceName(ev)), h('span.sub', null, [ev.circuit, ev.city].filter(Boolean).join(', '))),
      ev.sessions && ev.sessions.length ? h('div.spSessions', null, ev.sessions.map((x) => h('button.spChip.' + x.state + (s && x.id === s.id ? '.on' : ''), { onclick: () => { pick = x.id; draw(); } }, x.name,
        h('small', null, x.state === 'in' ? 'LIVE' : x.state === 'post' ? '✓' : spWhen(x.when))))) : planBlock(ev) || h('p.sub', null, sessionLine(ev)),
      ev.stub ? raceCountdown(ev) : null,
      s && s.drivers.length && s.state !== 'pre' ? h('div.spOrder.two.full', null, s.drivers.map((d) => driverRow(d, mine))) : h('p.sub', null, s ? s.name + ' starts ' + spWhen(s.when) : ''),
      seasonStrip(ev)].filter(Boolean));
  };
  draw();
  if (ev0.stub) f1Plan(ev0).then(() => { if (body.isConnected) draw(); });
  let rev = sportsRev;
  const timer = setInterval(() => { if (!body.isConnected) return clearInterval(timer); if (rev !== sportsRev) { rev = sportsRev; draw(); } }, 2000);
}

// A race weekend's schedule (for one ESPN does not list yet) and the countdown to lights out.
function planBlock(ev) {
  if (!ev.plan || !ev.plan.length) return null;
  return h('div.spPlan', null, h('span.sub', null, 'Weekend schedule, your time'),
    h('div.spPlanList', null, ev.plan.map((x) => h('div.spPlanRow' + (/^race$/i.test(x.name) ? '.race' : ''), null, h('b', null, x.name), h('span', null, x.when.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })),
      h('b.spPlanTime', null, x.when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))))));
}
function raceCountdown(ev) {
  const race = (ev.plan || []).find((x) => /^race$/i.test(x.name));
  return h('div.spCountdown', null, h('span.sub', null, 'Lights out in'), h('b', null, countdown(race ? race.when : ev.when)));
}

// "112 days", "3 days 4 h" or "5 h 20 min" until then.
function countdown(when) {
  const ms = when - Date.now();
  if (ms <= 0) return 'now';
  const d = Math.floor(ms / 86400000), hrs = Math.floor(ms / 3600000) % 24, min = Math.floor(ms / 60000) % 60;
  return d > 9 ? d + ' days' : d ? d + (d === 1 ? ' day ' : ' days ') + hrs + ' h' : hrs + ' h ' + min + ' min';
}

// Other race weekends to jump to, then the rest of the calendar.
function seasonStrip(ev) {
  const others = [...feedOf(ev.path).events.values()].filter((e) => e.uid !== ev.uid);
  const known = new Set(others.map((e) => raceName(e).toLowerCase() + e.when.getFullYear()));
  const later = f1Upcoming().filter((m) => m.when > Date.now() && !known.has(raceName(m).toLowerCase() + m.when.getFullYear()) && raceName(m) !== raceName(ev)).slice(0, 12);
  const strip = others.length ? raceChips(others, 4) : null;
  return h('div.spSeasonBox', null, strip, later.length ? h('div.spSeason', null, h('span.sub', null, 'Later on the calendar'), h('div.spSeasonList.hStrip', null, later.map((m) =>
    h('button.spChip', { onclick: () => openGame(f1StubOf(m)) }, raceName(m).replace(/ Grand Prix$/i, ' GP'), h('small', null, m.when.toLocaleDateString([], { day: 'numeric', month: 'short', year: m.when.getFullYear() !== new Date().getFullYear() ? '2-digit' : undefined })))))) : null);
}

/* ---------- Golf in full ---------- */

function golfDetail(ev0, body) {
  body.classList.add('spGolfDetail');
  const draw = () => {
    const ev = fresh(ev0);
    const mine = mineList(sportsTiles()[0] || {});
    body.replaceChildren(h('div.spRaceTop', null, h('b', null, ev.name), h('span.sub', null, (ev.detail || ev.status) + ', tap a player for their card')),
      h('div.spBoardRows.many', null, (ev.players || []).slice(0, 90).map((p) => golfRow(p, ev, mine))));
  };
  draw();
  let rev = sportsRev;
  const timer = setInterval(() => { if (!body.isConnected) return clearInterval(timer); if (rev !== sportsRev) { rev = sportsRev; const top = body.querySelector('.spBoardRows'); const y = top ? top.scrollTop : 0; draw(); const again = body.querySelector('.spBoardRows'); if (again) again.scrollTop = y; } }, 2000);
}

// One player's card: every hole of every round, birdies circled and bogeys boxed.
function scorecard(ev, p) {
  const pop = popup(p.name + '  ' + p.score);
  pop.node.closest('#sheet').classList.add('wide');
  const holes = Array.from({ length: 18 }, (_, i) => i + 1);
  const kind = (par) => { const n = par === 'E' ? 0 : parseInt(par, 10); return isNaN(n) ? '' : n <= -2 ? 'eagle' : n === -1 ? 'birdie' : n === 1 ? 'bogey' : n >= 2 ? 'double' : 'par'; };
  pop.body.append(h('div.spCard', { style: { '--n': 18 } },
    h('span.sub', null, 'Round'), ...holes.map((n) => h('span.sub', null, String(n))), h('span.sub', null, 'Total'),
    ...p.rounds.flatMap((r, i) => [h('b', null, 'R' + (i + 1)), ...holes.map((n) => { const x = r.holes.find((y) => y.n === n); return h('span.spHole.' + (x ? kind(x.par) : 'none'), null, x ? String(x.shots) : ''); }),
      h('b', null, r.total ? String(r.total) + ' (' + r.toPar + ')' : r.toPar || '')])),
  h('p.sub', null, 'Circles: birdie or better. Squares: bogey or worse.'));
}

/* ---------- MMA and boxing in full ---------- */

function fightDetail(ev0, body) {
  body.classList.add('spFightDetail');
  const draw = () => {
    const ev = fresh(ev0);
    const mine = mineList(sportsTiles()[0] || {});
    body.replaceChildren(h('div.spRaceTop', null, h('b', null, ev.name), h('span.sub', null, ev.state === 'in' ? 'Live now' : ev.state === 'post' ? 'Results' : spWhen(ev.when))),
      h('div.spBouts.many', null, (ev.bouts || []).map((b, i) => boutCard(b, i === 0, mine, ev))));
  };
  draw();
  let rev = sportsRev;
  const timer = setInterval(() => { if (!body.isConnected) return clearInterval(timer); if (rev !== sportsRev) { rev = sportsRev; draw(); } }, 2000);
}

function boxingDetail(ev, body) {
  body.classList.add('spBoxDetail');
  body.append(ev.poster ? h('img.spPosterBig', { src: spPic(ev.poster), alt: '', onerror: (x) => { x.target.remove(); } }) : h('span.spMark.big', null, '🥊'),
    h('div.spBoxText', null, h('b', null, ev.name), h('span.sub', null, spWhen(ev.when) + (ev.venue ? ', ' + ev.venue : '')),
      ev.result ? h('p.spResult.big', null, ev.result) : null, ev.about ? h('p', null, ev.about.slice(0, 900) + (ev.about.length > 900 ? '...' : '')) : null));
}

/* ---------- Alerts: a goal, a touchdown, a new leader, a result ---------- */

const sportsMemory = new Map();
const alertQueue = [];

// What each sport's alerts follow, from every sports tile on this panel.
function alertPrefs() {
  const out = {};
  for (const t of sportsTiles()) {
    const mode = t.alerts || 'all';
    if (mode === 'off') continue;
    for (const k of tileSports(t)) {
      const was = out[k];
      out[k] = { mode: was && was.mode === 'all' ? 'all' : mode, mine: [...((was && was.mine) || []), ...mineList(t)], sound: (was && was.sound) || !!t.sound };
    }
  }
  return out;
}

function snapshot(ev) {
  const s = { state: ev.state };
  if (ev.kind === 'team') { s.h = ev.home.score; s.a = ev.away.score; s.goals = (ev.goals || []).length; }
  if (ev.kind === 'race') { const live = (ev.sessions || []).find((x) => x.state === 'in'); s.session = live ? live.id : ''; s.lead = live && live.drivers[0] ? live.drivers[0].name : ''; s.done = (ev.sessions || []).filter((x) => x.state === 'post').map((x) => x.id).join(); }
  if (ev.kind === 'golf') { s.lead = ev.players && ev.players[0] ? ev.players[0].name : ''; s.scores = {}; for (const p of (ev.players || []).slice(0, 80)) s.scores[p.name] = p.score; }
  if (ev.kind === 'fights') { s.won = {}; for (const b of ev.bouts || []) s.won[b.id] = b.a.winner ? b.a.name : b.b.winner ? b.b.name : ''; s.live = (ev.bouts.find((b) => b.state === 'in') || {}).id || ''; }
  if (ev.kind === 'boxing') s.result = ev.result;
  if (ev.kind === 'darts') s.played = (ev.rounds || []).flatMap((r) => r.matches).filter((m) => m.played).map((m) => m.a + '|' + m.b);
  return s;
}

const toPar = (s) => (s === 'E' || !s ? 0 : parseInt(s, 10) || 0);

function sportsCheck(f) {
  const prefs = alertPrefs();
  for (const ev of f.events.values()) {
    if (ev.stub) continue;
    const was = sportsMemory.get(ev.uid), now = snapshot(ev);
    sportsMemory.set(ev.uid, now);
    const pref = prefs[ev.sport];
    if (!was || !pref || S.editing) continue;
    const mine = isMine(ev, pref.mine);
    const all = pref.mode === 'all' || mine;
    const say = (o) => queueAlert(Object.assign({ ev, sport: ev.sport, sound: pref.sound }, o));
    if (ev.kind === 'team') {
      const first = SPORTS[ev.sport].homeFirst ? [ev.home, ev.away] : [ev.away, ev.home];
      const line = first[0].name + ' ' + (first[0].score || 0) + ' – ' + (first[1].score || 0) + ' ' + first[1].name;
      if (was.state === 'pre' && ev.state === 'in' && mine) say({ word: SPORTS[ev.sport].start, line, small: true, moment: 'start' });
      for (const [side, before] of [[ev.home, was.h], [ev.away, was.a]]) {
        const gained = (side.score || 0) - (before || 0);
        if (gained <= 0 || ev.state !== 'in' || !all || ev.sport === 'nba') continue;
        let word = 'SCORE!', sub = '';
        if (ev.sport === 'football' || ev.sport === 'nhl') {
          const g = (ev.goals || []).filter((x) => x.team === side.id && !x.red).pop();
          word = g && g.own ? 'OWN GOAL!' : g && g.pen ? 'PENALTY!' : 'GOAL!';
          sub = g ? g.who + ' ' + g.min : side.name;
        } else if (ev.sport === 'nfl') {
          word = gained >= 6 ? 'TOUCHDOWN!' : gained === 3 ? 'FIELD GOAL' : gained === 2 ? 'SAFETY' : 'EXTRA POINT';
          sub = side.name;
        } else if (ev.sport === 'mlb') {
          const hr = ev.situation && /homer|home run/i.test(ev.situation.last || '');
          word = hr ? 'HOME RUN!' : gained > 1 ? gained + ' RUNS!' : 'RUN SCORES';
          sub = (ev.situation && ev.situation.last) || side.name;
        }
        ev.flashUntil = Date.now() + 9000;
        say({ word, line, sub, team: side, moment: sideMine(side, pref.mine) || !mine ? 'goal' : 'against', big: gained >= 3 || ev.sport === 'football' || ev.sport === 'nhl' || /HOME RUN/.test(word) });
      }
      // Basketball scores too often for an alert each time: a lead change late on is the moment.
      if (ev.sport === 'nba' && ev.state === 'in' && all && ev.period >= 4) {
        const lead = (x, y) => (x > y ? 'h' : y > x ? 'a' : '');
        const before = lead(was.h, was.a), after = lead(ev.home.score, ev.away.score);
        if (before && after && before !== after) { const side = after === 'h' ? ev.home : ev.away; ev.flashUntil = Date.now() + 9000; say({ word: 'LEAD CHANGE!', line, sub: side.name + ' go in front', team: side, big: true, moment: 'lead' }); }
      }
      if (was.state === 'in' && ev.state === 'post' && mine) {
        const win = ev.home.winner ? ev.home : ev.away.winner ? ev.away : null;
        say({ word: SPORTS[ev.sport].end, line, sub: win ? win.name + ' win' : 'A draw', team: win || first[0], small: !win, moment: !win ? 'end' : sideMine(win, pref.mine) ? 'win' : 'loss' });
      }
    }
    if (ev.kind === 'race') {
      const live = (ev.sessions || []).find((x) => x.state === 'in');
      if (live && was.session !== live.id) say({ word: /race|sprint/i.test(live.name) ? 'LIGHTS OUT!' : live.name + ' IS ON', line: raceName(ev), sub: live.name, big: /race|sprint/i.test(live.name), lights: /race|sprint/i.test(live.name), moment: 'start' });
      else if (live && all && was.lead && live.drivers[0] && was.lead !== live.drivers[0].name) say({ word: 'NEW LEADER', line: raceName(ev), sub: live.drivers[0].name + ' leads', moment: 'lead' });
      const ended = (ev.sessions || []).filter((x) => x.state === 'post' && !String(was.done).split(',').includes(x.id));
      for (const x of ended) if (was.state !== 'pre' || was.session) say({ word: 'CHEQUERED FLAG', line: raceName(ev) + ', ' + x.name, sub: x.drivers[0] ? x.drivers[0].name + (/race|sprint/i.test(x.name) ? ' wins' : ' fastest') : '', flag: true, big: /race/i.test(x.name), moment: x.drivers[0] && /race|sprint/i.test(x.name) && nameMine(x.drivers[0].name, pref.mine) ? 'win' : 'end' });
    }
    if (ev.kind === 'golf' && ev.state === 'in') {
      if (all && was.lead && now.lead && was.lead !== now.lead) say({ word: 'NEW LEADER', line: ev.name, sub: now.lead + ' ' + (ev.players[0] || {}).score, moment: 'lead' });
      for (const p of (ev.players || []).slice(0, 80)) {
        if (!pref.mine.some((m) => p.name.toLowerCase().includes(m))) continue;
        const gained = toPar(was.scores && was.scores[p.name]) - toPar(p.score);
        if (was.scores && was.scores[p.name] !== undefined && gained > 0) {
          p.flash = Date.now() + 9000;
          say({ word: gained >= 3 ? 'ALBATROSS!' : gained === 2 ? 'EAGLE!' : 'BIRDIE!', line: ev.name, sub: p.name + ' goes to ' + p.score + (p.thru ? ' thru ' + p.thru : ''), big: gained >= 2, putt: true, moment: 'goal' });
        }
      }
    }
    if (ev.kind === 'fights') {
      for (const b of ev.bouts || []) {
        const winner = b.a.winner ? b.a.name : b.b.winner ? b.b.name : '';
        if (winner && was.won && was.won[b.id] === '' && (all || pref.mine.some((m) => winner.toLowerCase().includes(m)))) say({ word: 'WINNER!', line: b.a.short + ' vs ' + b.b.short, sub: winner + (b.status ? ', ' + b.status : ''), big: b === ev.bouts[0], punch: true, moment: nameMine(winner, pref.mine) ? 'win' : 'end' });
      }
      if (now.live && now.live !== was.live && ev.bouts[0] && ev.bouts[0].id === now.live && all) say({ word: 'MAIN EVENT', line: ev.name, sub: ev.bouts[0].a.short + ' vs ' + ev.bouts[0].b.short, big: true, punch: true, moment: 'start' });
    }
    if (ev.kind === 'boxing' && ev.result && !was.result && all) say({ word: 'RESULT', line: ev.name, sub: ev.result.slice(0, 120), punch: true, moment: 'end' });
    if (ev.kind === 'darts' && was.played) {
      for (const r of ev.rounds || []) for (const m of r.matches) {
        if (!m.played || was.played.includes(m.a + '|' + m.b)) continue;
        const winner = m.winner === 'a' ? m.a : m.winner === 'b' ? m.b : '';
        if (!all && !pref.mine.some((x) => (m.a + ' ' + m.b).toLowerCase().includes(x))) continue;
        const final = /^final$/i.test(r.name);
        say({ word: final ? 'CHAMPION!' : 'GAME SHOT!', line: dartsLine(m), sub: (winner ? winner + ' wins' : 'Drawn') + (r.name ? ', ' + r.name : ''), big: final || /semi/i.test(r.name), dart: true, moment: nameMine(winner, pref.mine) ? 'win' : 'end' });
      }
    }
  }
}

function queueAlert(a) {
  if (inWidget && !slotIsReal()) return;
  alertQueue.push(a);
  if (alertQueue.length > 6) alertQueue.splice(0, alertQueue.length - 6);
  if (!$('spAlert')) nextAlert();
}

function nextAlert() {
  const a = alertQueue.shift();
  if (!a) return;
  const muteKind = a.sport === 'parcels' || a.sport === 'food' ? a.sport : 'sports';
  if (alertMuted(muteKind)) return nextAlert(); // muted from a pop-up's Mute
  const color = (a.team && a.team.color) || 'var(--accent)';
  const fx = a.lights ? h('div.saLights', null, h('i'), h('i'), h('i'), h('i'), h('i'))
    : h('span.saFx', null, a.mark ? a.mark : a.flag ? '🏁' : a.putt ? '⛳' : a.punch ? '🥊' : a.dart ? '🎯' : SPORTS[a.sport].mark);
  const box = h('div.spAlert.noSwipe' + (a.big ? '.big' : '') + (a.small ? '.small' : ''), { id: 'spAlert', 'data-sport': a.sport, style: { '--team': color } },
    a.big ? h('div.saFlash') : null,
    h('button.saCard', { onclick: () => { close(); if (a.tap) a.tap(); else if (a.ev) openGame(fresh(a.ev)); } },
      fx, a.team && a.team.logo ? h('img.saLogo', { src: spPic(a.team.logo), alt: '' }) : null,
      h('div.saText', null, h('b.saWord', null, a.word), h('span.saLine', null, a.line), a.sub ? h('span.sub', null, a.sub) : null)));
  let gone = false;
  const close = () => { if (gone) return; gone = true; box.classList.add('out'); setTimeout(() => { box.remove(); nextAlert(); }, 350); };
  alertControls(box, close, muteKind);
  $('stage').append(box);
  const kind =a.sport === 'parcels' || a.sport === 'food' ? a.sport : 'sports';
  // A sports moment (goal, win, kick-off...) can have its own sound under Sounds; otherwise the Sports alerts one
  const own = kind === 'sports' && a.moment && soundSettings()['sport_' + a.moment];
  const key = a.word + '|' + a.line + '|' + (a.sub || '');
  // A moment can flash on the keyboard (its own Sounds row); the companion drops the repeat alertSound may send
  if (kind === 'sports' && a.moment) alertFlash(soundSettings(), 'sports', a.moment, key, a.line);
  if (own) playSound(own, 'sports:' + key);
  else alertSound(kind, key, kind === 'sports' && a.sound ? (a.big ? 'fanfare' : 'chime') : '');
  alertLater(box, close, a.small ? 5000 : 9000);
}

CATALOG_GROUPS.splice(3, 0, ['Sports', 'Live scores, results and fixtures: no setup needed']);
CATALOG.push(
  ['Sports', 'Sports scores', 'flag', { type: 'sports', w: 12, h: 8 }],
  ['Sports', 'Football scores', 'flag', { type: 'sports', sports: ['football'], w: 8, h: 4 }],
  ['Sports', 'F1', 'flag', { type: 'sports', sports: ['f1'], w: 10, h: 4 }],
  ['Sports', 'Golf leaderboard', 'flag', { type: 'sports', sports: ['golf'], w: 6, h: 4 }],
  ['Sports', 'Darts', 'flag', { type: 'sports', sports: ['darts'], w: 6, h: 4 }],
  ['Sports', 'Scores ticker', 'flag', { type: 'sports', w: 6, h: 2 }]);

/* ---------- Top bar part (bar.js): a live score from the sports tiles on this panel ---------- */
barPart('sports', { label: 'Live score', group: 'Sports', icon: 'flag', cells: 4,
  render(node) {
    const text = h('span.bpText');
    node.append(text);
    return () => {
      sportsRev; // redrawn as scores change
      const live = Object.values(FEEDS).flatMap((f) => [...f.events.values()]).find((e) => e.state === 'in' && e.kind === 'team' && e.home && e.away);
      node.hidden = !live;
      if (!live) return;
      const first = SPORTS[live.sport] && SPORTS[live.sport].homeFirst ? [live.home, live.away] : [live.away, live.home];
      const name = (s) => s.abbr || s.name || '';
      setText(text, name(first[0]) + ' ' + (first[0].score == null ? '' : first[0].score) + ' - ' + (first[1].score == null ? '' : first[1].score) + ' ' + name(first[1]));
    };
  } });

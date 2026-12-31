// The full-screen player for TileDock's own YouTube Music (companion\YtmWeb.cs): browse, queue, lyrics and related songs.
// Pages are read only when they are opened, and kept for ten minutes. Everything playing comes from S.data.ytm, like the tiles.

const ownMusic = () => (S.data.ytm && S.data.ytm.own) || null;
const mzKept = new Map(); // what was asked -> { at, page }
async function mzPage(kind, args) {
  const key = kind + JSON.stringify(args), had = mzKept.get(key);
  if (had && Date.now() - had.at < 10 * 60000) return had.page;
  const page = await act('ytm', 'page', { kind, ...args });
  if (page) { mzKept.set(key, { at: Date.now(), page }); if (mzKept.size > 30) mzKept.delete(mzKept.keys().next().value); }
  return page;
}
// Google serves its covers at any size: small ones for lists, so a long page stays light.
const mzArt = (url, size) => (url || '').replace(/=w\d+-h\d+/, '=w' + size + '-h' + size).replace(/=s\d+$/, '=s' + size);
const mzPlay = (p) => act('ytm', 'play', { id: p.id || '', list: p.list || '', params: p.params || '' });
const MZ_LIBRARY = [['Playlists', 'FEmusic_liked_playlists'], ['Liked songs', 'VLLM'], ['Songs', 'FEmusic_liked_videos'], ['Albums', 'FEmusic_liked_albums'], ['Artists', 'FEmusic_library_corpus_track_artists'], ['History', 'FEmusic_history']];
// Choosing it from the music tile or its menu; the same switches are in Connections.
const ownPlayerSheet = () => openSheet('Set up YouTube Music', async () => [
  { heading: 'TileDock has its own player', note: 'Browse, search, queue and lyrics on this panel, using less memory. It only runs while a YouTube Music tile is in use' },
  { title: 'Use this player', sub: 'Go back at any time in Connections, YouTube Music', icon: 'music', active: !!ownMusic(), stay: true, tap: async () => { if (await act('ytm', 'ownOn', {}) !== undefined) toast('The YouTube Music tiles now use TileDock\'s own player.'); } },
  { title: 'Sign in with Google', sub: 'On Google\'s own page, in a window on your main screen. TileDock never reads your password', icon: 'person', stay: true, tap: async () => { if (await act('ytm', 'ownSignIn', {}) !== undefined) toast('Sign in on your main screen, then close that window.'); } },
  ...((S.data.ytm || {}).status === 'setup' ? [{ heading: 'Or the YouTube Music Desktop App' }, { title: 'Connect the Desktop App', sub: 'First turn on companion authorization in its settings, under Integrations', icon: 'open', stay: true, tap: async () => { if (await act('ytm', 'pair', {}) !== undefined) toast('YouTube Music is connected.'); } }] : [])
]);
const mzRadio = (id) => mzPlay({ id, list: 'RDAMVM' + id });

function mzSave(i) {
  return openSheet('Save to a playlist', async () => ((await act('ytm', 'page', { kind: 'lists', id: i.play.id })) || []).map((p) => ({
    title: p.title, sub: p.has ? 'Already in it' : '', icon: 'playlist', active: p.has, tap: async () => { if (await act('ytm', 'save', { id: i.play.id, list: p.id }) !== undefined) toast('Saved to ' + p.title + '.'); } })), true);
}
// Everything that can be done with one song, album, playlist or artist.
function mzMore(i, go) {
  const p = i.play || {}, add = (end) => async () => { if (await act('ytm', 'add', { id: p.id || '', list: p.id ? '' : p.list, end }) !== undefined) toast(end ? 'Added to the end of the queue.' : 'Plays next.'); };
  return openSheet(i.title, async () => [
    { heading: i.sub || 'Song' },
    ...(p.id || p.list ? [{ title: 'Play now', icon: 'play', tap: () => mzPlay(p) }, { title: 'Play next', icon: 'next', tap: add(false) }, { title: 'Add to the queue', icon: 'list', tap: add(true) }] : []),
    ...(p.id ? [{ title: 'Start a radio', sub: 'Songs like this one', icon: 'headphones', tap: () => mzRadio(p.id) }, { title: 'Save to a playlist', icon: 'playlist', stay: true, tap: () => mzSave(i) }] : []),
    ...(i.artist ? [{ title: 'Go to the artist', icon: 'person', tap: () => go({ id: i.artist }) }] : []),
    ...(i.album ? [{ title: 'Go to the album', icon: 'music', tap: () => go({ id: i.album }) }] : [])
  ], true);
}
const mzSpeakers = () => { const on = () => (ownMusic() || {}).speaker || ''; return speakerSheet('Only the music moves', 'Everything else stays where it is', async () => ((await act('ytm', 'page', { kind: 'speakers' })) || []).map((n) => ({ id: n, name: n })),
  () => ({ id: on(), name: on() }), (x) => act('ytm', 'speaker', { name: x.id })); };
function mzOptions() {
  const own = ownMusic() || {}, set = (what) => () => act('ytm', 'set', { what, value: !own[what] }), on = (what, title, sub, mark) => ({ title, sub, icon: mark, active: !!own[what], tap: set(what) });
  return openSheet('Player options', async () => [
    { heading: 'Speed' }, ...[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => ({ title: v === 1 ? 'Normal' : v + 'x', icon: 'gauge', choice: true, active: (own.speed || 1) === v, tap: () => act('ytm', 'speed', { value: v }) })),
    { heading: 'Extras', note: 'Off until you turn them on' },
    { title: 'Sleep timer', sub: 'Pause later, or when this song ends', icon: 'moon', stay: true, tap: () => mediaMore({ sleep: true }, 'ytm') },
    on('skip', 'Skip songs you dislike', 'Goes to the next one by itself', 'next'),
    on('timed', 'Lyrics in time with the song', 'Sends the song and artist name to lrclib.net', 'music'),
    on('status', 'Show the song on Discord', 'Title, artist and cover on your profile. Takes turns with a 3D print', 'chat'),
    { title: 'Pop-up when the song changes', sub: 'On this panel', icon: 'bell', active: !!S.config.musicPop, tap: () => { S.config.musicPop = !S.config.musicPop; save(); } }
  ], true);
}

function musicSheet(tab) {
  const at = sheetLayer(true), node = at.node;
  node.classList.add('mz');
  const back = h('img.mzBack', { alt: '' }), art = h('img', { alt: '' }), title = h('b'), artist = h('button.mzArtist'), note = h('span.sub');
  const seek = wheelStep(h('input', { type: 'range', min: 0, value: 0, 'aria-label': 'Seek' }), 5), now = h('span'), total = h('span');
  const through = h('button.pill.quiet.mzThrough', { 'aria-label': 'Play through', onclick: mzSpeakers }, icon('speaker'), h('span'));
  const main = h('div.mzMain'), tabs = h('div.mzTabs'), m = () => S.data.ytm || {};
  const btn = (mark, label, tap) => press(mark, label, tap);
  const play = btn('play', 'Play or pause', () => act('ytm', 'toggle')), like = btn('like', 'Like', () => act('ytm', 'like')), hate = btn('like', 'Dislike', () => act('ytm', 'like', { down: true }));
  const shuffle = btn('shuffle', 'Shuffle', () => act('ytm', 'shuffle')), repeat = btn('repeat', 'Repeat', () => act('ytm', 'repeat', { value: ((Number(m().repeat) || 0) + 1) % 3 }));
  const swap = h('button.pill.quiet', { onclick: () => act('ytm', 'version', { id: m().other }) });
  const songNow = () => ({ title: m().title, sub: m().artist, play: { id: m().id } });
  const vol = fader({ ...source('ytm'), label: 'Volume', icon: 'speaker', across: true });
  play.classList.add('main'); hate.classList.add('mzHate');
  let held = false, view = 0, words = null, wordsKey = '', shown = '', queueKey = '';
  const paint = () => seek.style.setProperty('--level', seek.max > 0 ? seek.value / seek.max : 0);
  seek.addEventListener('input', () => { held = true; setText(now, clock(seek.value)); paint(); });
  seek.addEventListener('change', () => { act('ytm', 'seek', { value: Number(seek.value) }); setTimeout(() => { held = false; }, 1500); });
  for (const end of ['pointerup', 'pointercancel']) seek.addEventListener(end, () => setTimeout(() => { held = false; }, 1500));

  /* The right side: one page at a time. A page that arrives after another was opened is dropped. */
  const trail = [];
  const loading = () => { words = null; queueKey = ''; main.replaceChildren(h('p.sub', null, 'Loading...')); main.scrollTop = 0; return ++view; };
  const empty = (text) => main.replaceChildren(h('p.sub', null, text));
  const mark = (name) => { shown = name; [...tabs.children].forEach((b) => b.classList.toggle('on', b.dataset.tab === name)); };
  const go = (open, keep) => { if (!keep) { trail.push(open); mark(''); } return page('browse', { id: open.id, params: open.params || '' }, open); };

  function item(i, big) {
    const p = i.play || {}, can = p.id || p.list, img = i.art && h('img', { alt: '', loading: 'lazy' });
    if (img) setImage(img, mzArt(i.art, big ? 226 : 120));
    if (i.kind === 'MOOD') return h('button.mzMood', { onclick: () => go(i.open), style: { '--mood': i.color ? '#' + (i.color & 0xffffff).toString(16).padStart(6, '0') : 'var(--accent)' } }, i.title);
    const open = h('button.mzOpen', { onclick: () => (i.open ? go(i.open) : can ? mzPlay(p) : null) }, img || h('span.mzNoArt', null, icon('music')), h('span.words', null, h('span', null, i.title), h('span.sub', null, i.sub)), i.time ? h('span.sub.mzTime', null, i.time) : null);
    return h('div.' + (big ? 'mzCard' : 'mzRow') + (i.kind === 'ARTIST' ? '.mzPerson' : ''), null, open,
      big && can ? press('play', 'Play ' + i.title, () => mzPlay(p)) : null, can || i.artist || i.album ? h('button.mzDots', { 'aria-label': 'More for ' + i.title, onclick: () => mzMore(i, go) }, h('b', null, '\u22EF')) : null);
  }
  function section(s) {
    const mood = s.items[0].kind === 'MOOD', big = !mood && s.items.every((i) => i.open), box = h('div.' + (mood ? 'mzMoods' : big ? 'mzCards' : 'mzRows'), null, ...s.items.map((i) => item(i, big)));
    return [s.title || s.more ? h('div.mzHead', null, h('b', null, s.title), s.more ? h('button.pill.quiet', { onclick: () => go(s.more) }, 'See all') : null) : null, box];
  }
  // The next part of a long page comes when its end is scrolled into view.
  function rest(token, mine) {
    const end = h('p.sub', null, 'Loading more...');
    const eye = new IntersectionObserver(async (seen) => {
      if (!seen.some((x) => x.isIntersecting)) return;
      eye.disconnect();
      const r = await act('ytm', 'page', { kind: 'next', token });
      if (mine !== view) return;
      const next = r && (r.next || (r.sections.find((s) => s.next) || {}).next);
      end.replaceWith(...(r ? r.sections.flatMap(section).filter(Boolean) : []), ...(next ? [rest(next, mine)] : []));
    }, { root: main, rootMargin: '300px' });
    eye.observe(end);
    return end;
  }
  async function page(kind, args, open) {
    const mine = loading(), r = await mzPage(kind, args);
    if (mine !== view || !node.isConnected) return;
    if (!r) return empty('This page could not be read just now.');
    const list = r.head && r.head.play, img = r.head && r.head.art && h('img', { alt: '' }), next = r.next || (r.sections.length === 1 && r.sections[0].next);
    if (img) setImage(img, mzArt(r.head.art, 400));
    const whole = open && /^VL/.test(open.id) ? { list: open.id.slice(2) } : ((r.sections.find((s) => s.items.some((i) => i.play && i.play.list && !i.open)) || { items: [] }).items[0] || {}).play;
    main.replaceChildren(...[
      trail.length ? h('button.pill.quiet.mzUp', { onclick: () => { trail.pop(); const to = trail[trail.length - 1]; if (to) go(to, true); else pick0(); } }, icon('back'), 'Back') : null,
      r.head ? h('div.mzTop' + (open && /^UC/.test(open.id) ? '.mzPerson' : ''), null, img || null, h('div', null, h('b', null, r.head.title), h('span.sub', null, r.head.sub), r.head.about ? h('p.sub', null, r.head.about) : null,
        list || whole ? h('div.mzDo', null, h('button.pill', { onclick: () => mzPlay(list || whole) }, icon('play'), 'Play'), whole && whole.list ? h('button.pill.quiet', { onclick: async () => { await mzPlay({ list: whole.list }); if (!m().shuffle) act('ytm', 'shuffle'); } }, icon('shuffle'), 'Shuffle') : null) : null)) : null,
      r.chips.length && kind !== 'search' ? h('div.mzChips', null, ...r.chips.filter((c) => c.open).map((c) => h('button.tileChip' + (c.on ? '.on' : ''), { onclick: () => go(c.open, true) }, h('span', null, c.title)))) : null,
      ...r.sections.flatMap(section), next ? rest(next, mine) : null, !r.sections.length ? h('p.sub', null, r.message || 'Nothing here yet.') : null
    ].filter(Boolean));
  }
  let first = 'Home';
  const pick0 = () => TABS[first]();

  function search() {
    const input = h('input.wpSearch', { type: 'search', placeholder: 'Songs, albums, artists, playlists', 'aria-label': 'Search YouTube Music' }), hints = h('div.mzChips'), kinds = h('div.mzChips'), found = h('div.mzFound');
    let timer = 0, n = 0;
    const mine = ++view;
    words = null; queueKey = '';
    const run = async (params) => {
      const q = input.value.trim(), k = ++n;
      if (!q) return;
      hints.replaceChildren(); found.replaceChildren(h('p.sub', null, 'Searching...'));
      const r = await mzPage('search', { q, params: params || '' });
      if (k !== n || mine !== view) return;
      if (!params) kinds.replaceChildren(...((r && r.chips) || []).filter((c) => c.search).map((c) => h('button.tileChip', { onclick: (e) => { [...kinds.children].forEach((b) => b.classList.toggle('on', b === e.currentTarget)); run(c.search); } }, h('span', null, c.title))));
      found.replaceChildren(...(r && r.sections.length ? r.sections.flatMap(section).filter(Boolean) : [h('p.sub', null, r ? 'Nothing found for "' + q + '".' : 'The search did not work just now.')]));
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim(), k = ++n;
        const said = q ? await mzPage('suggest', { q }) : [];
        if (k === n && mine === view) hints.replaceChildren(...(said || []).slice(0, 6).map((s) => h('button.tileChip', { onclick: () => { input.value = s; run(); } }, h('span', null, s))));
      }, 300);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); run(); } });
    main.replaceChildren(h('div.mzSearch', null, input, h('button.pill', { onclick: () => { clearTimeout(timer); run(); } }, 'Search')), hints, kinds, found);
    input.focus();
  }
  async function queue() {
    const mine = main.querySelector('.mzQueue') ? ++view : loading(), key = queueNow();
    queueKey = key;
    const q = await act('ytm', 'page', { kind: 'queue' });
    if (mine !== view || !node.isConnected) return;
    if (!q || !q.items.length) return empty('Nothing is queued. Pick something under Home or Search.');
    const from = Math.max(0, q.selectedItemIndex), do_ = (action, args) => async () => { await act('ytm', action, args); };
    const list = h('div.mzRows.mzQueue', null, ...q.items.slice(from).map((s, k) => {
      const n = from + k, img = h('img', { alt: '', loading: 'lazy' }), t = s.thumbnails[s.thumbnails.length - 1];
      setImage(img, mzArt(t && t.url, 120));
      return h('div.mzRow' + (k ? '' : '.on'), null, h('button.mzOpen', { onclick: do_('queue', { value: n }) }, img, h('span.words', null, h('span', null, s.title), h('span.sub', null, s.author)), h('span.sub.mzTime', null, s.duration)),
        k > 1 ? h('button.mzDots', { 'aria-label': 'Move up', onclick: do_('move', { value: n, to: n - 1 }) }, h('b', null, '\u2191')) : null,
        k && n < q.items.length - 1 ? h('button.mzDots', { 'aria-label': 'Move down', onclick: do_('move', { value: n, to: n + 1 }) }, h('b', null, '\u2193')) : null,
        k ? h('button.mzDots', { 'aria-label': 'Remove', onclick: do_('remove', { value: n }) }, icon('close')) : null);
    }));
    const top = main.scrollTop;
    main.replaceChildren(h('div.mzHead', null, h('b', null, 'Playing now and next')), list);
    main.scrollTop = top;
  }
  const queueNow = () => (m().id || '') + '|' + (m().queue || []).map((q) => q.title).join('|');
  async function lyrics() {
    const id = m().id, mine = loading();
    wordsKey = id;
    if (!id) return empty('Play a song to see its lyrics.');
    const r = await mzPage('lyrics', { id, title: m().title, artist: m().artist, length: Math.round(m().length || 0) });
    if (mine !== view || !node.isConnected) return;
    if (!r || (!r.text && !(r.lines || []).length)) return empty('There are no lyrics for this song.');
    const lines = (r.lines || []).map((l) => h('button.mzLine', { onclick: () => act('ytm', 'seek', { value: Math.max(0, l.at) }) }, l.text || '\u266A'));
    main.replaceChildren(h('div.mzLyrics', null, ...(lines.length ? lines : r.text.split(/\r?\n/).map((l) => h('p', null, l || '\u00A0'))), h('p.sub', null, r.from)));
    words = lines.length ? { at: r.lines.map((l) => l.at), lines, on: -1 } : null;
  }
  const related = () => { wordsKey = m().id; return m().id ? page('related', { id: m().id }) : (++view, empty('Play a song to see more like it.')); };
  function library(k) {
    const [, id] = MZ_LIBRARY[k || 0];
    page('browse', { id }, { id }).then(() => { if (shown === 'Library' && !trail.length) main.prepend(h('div.mzChips', null, ...MZ_LIBRARY.map(([name], n) => h('button.tileChip' + (n === (k || 0) ? '.on' : ''), { onclick: () => library(n) }, h('span', null, name))))); });
  }
  const TABS = { Home: () => page('browse', { id: 'FEmusic_home' }), Explore: () => page('browse', { id: 'FEmusic_explore' }), Library: () => library(0), Search: search, Queue: queue, Lyrics: lyrics, Related: related };
  const choose = (name) => { trail.length = 0; first = name; mark(name); TABS[name](); };
  tabs.append(...Object.keys(TABS).map((name) => h('button', { 'data-tab': name, onclick: () => choose(name) }, name)));
  artist.onclick = async () => { const r = await act('ytm', 'page', { kind: 'queue' }), s = r && r.items[r.selectedItemIndex]; if (s && s.artist) go({ id: s.artist }); };

  node.replaceChildren(back, h('div.mzLeft', null, h('div.mzNav', null, press('back', 'Back', at.close), note, through), h('div.mzArt', null, art, icon('music')), h('div.mzNames', null, title, artist),
    h('div.seek', null, seek, h('div.times', null, now, total)),
    h('div.controls', null, shuffle, btn('previous', 'Previous', () => act('ytm', 'previous')), play, btn('next', 'Next', () => act('ytm', 'next')), repeat),
    h('div.controls.mzSmall', null, hate, like, btn('playlist', 'Save to a playlist', () => (m().id ? mzSave(songNow()) : null)), btn('headphones', 'Start a radio', () => (m().id ? mzRadio(m().id) : null)), btn('mixer', 'Player options', mzOptions), swap), vol.node),
  h('div.mzRight', null, tabs, main));

  const draw = () => {
    if (!node.isConnected || $('sheet').hidden || !node.contains(main)) { clearInterval(timer); return; }
    const x = m(), own = x.own || {};
    setText(title, x.title || 'Nothing playing'); setText(artist, x.artist || 'Pick something to start');
    setText(note, own.waking ? 'Starting YouTube Music...' : x.title && own.resting ? 'Resting. Press play to carry on.' : '');
    setImage(art, x.art); setImage(back, mzArt(x.art, 120));
    setIcon(play.firstChild, x.playing ? 'pause' : 'play');
    like.classList.toggle('lit', !!x.liked); hate.classList.toggle('lit', !!x.disliked); shuffle.classList.toggle('lit', !!x.shuffle);
    repeat.classList.toggle('lit', Number(x.repeat) > 0); setIcon(repeat.firstChild, Number(x.repeat) === 2 ? 'repeatOne' : 'repeat');
    swap.hidden = !x.other; setText(swap, x.isVideo ? 'Play the song' : 'Play the video');
    if (!held) { seek.max = Math.round(x.length || 0); seek.value = Math.round(x.position || 0); setText(now, clock(x.position)); paint(); }
    setText(total, clock(x.length));
    setText(through.lastChild, own.speaker ? speakerName(own.speaker) : 'Speaker');
    vol.update(S.data);
    if (shown === 'Queue' && queueKey && queueKey !== queueNow()) queue();
    if ((shown === 'Lyrics' || shown === 'Related') && !trail.length && x.id && wordsKey !== x.id) TABS[shown]();
    if (words) {
      const t = (x.position || 0) + 0.3; let k = words.at.findIndex((a) => a > t); k = (k < 0 ? words.at.length : k) - 1;
      if (k !== words.on) { if (words.lines[words.on]) words.lines[words.on].classList.remove('on'); words.on = k; if (words.lines[k]) { words.lines[k].classList.add('on'); words.lines[k].scrollIntoView({ block: 'center', behavior: 'smooth' }); } }
    }
  };
  const timer = setInterval(draw, 400);
  draw();
  choose(tab || 'Home');
}
const openMusic = (tab) => sheetFor('ytm', () => musicSheet(tab), false);

/* ---------- A pop-up when the song changes (off unless turned on in the player's options) ---------- */

ALERT_NAMES.music = 'YouTube Music';
SOUND_KINDS.push(['music', 'The song changes', 'YouTube Music']);
SOUND_APPS.music = 'YouTube Music';
keepService('ytm', () => !!(S.config && S.config.musicPop && ownMusic()));
let mzLast = '';
setInterval(() => {
  const m = S.data.ytm || {}, id = m.own && m.playing ? m.id : '';
  if (!id || id === mzLast) return;
  const old = mzLast;
  mzLast = id;
  if (old && S.config && S.config.musicPop && ($('sheet').hidden || !document.querySelector('.mzMain'))) devAlert({ kind: 'music', mark: '\u266B', word: 'NOW PLAYING', line: m.title, sub: m.artist, tap: () => openMusic() });
}, 1000);

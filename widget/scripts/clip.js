// Web clip: a live, cropped picture of a web page, taken by a hidden browser on the PC that keeps its own sign-in.

const clipName = () => (S.config && S.config.clip && S.config.clip.name) || 'Web clip';

// How old the picture on show is: the companion says when each screen's was taken, to the ten seconds.
const clipSecs = (x, page) => { const at = ((x || {}).at || [])[page]; return at ? Math.max(0, Math.round((Date.now() - at) / 1000) - 5) : -1; };
const clipAge = (s) => (!(s >= 0) ? '' : s < 15 ? 'Up to date' : s < 60 ? s + ' s ago' : s < 3600 ? Math.floor(s / 60) + ' min ago' : Math.floor(s / 3600) + ' h ago');
const clipReload = async () => { if (await act('clip', 'reload') !== undefined) toast('Opening the page again. A new picture takes a few seconds.'); };
// The page itself, in the browser on the PC (that browser has its own sign-in).
const clipOpenPage = () => connOpenUrl((S.data.clip || {}).url);

// One screen of the clip at a time; arrows or a swipe move between them. rows: the tile's height, for the buttons in
// the clear strips either side of the picture; none in the menu, which has them at the top.
function clipView(rows, back) {
  const canvas = h('canvas'), note = h('span'), born = Date.now();
  // A page that would not open is tried again; signing in there would not help.
  const signIn = h('button.pill', { onclick: () => ((S.data.clip || {}).status === 'error' ? clipReload() : act('clip', (S.data.clip || {}).signingIn ? 'doneSignIn' : 'signIn')) }, 'Sign in on PC');
  const status = h('div.clipStatus', null, note, signIn);
  const count = h('span.clipCount');
  const pages = () => ((S.data.clip || {}).pages || []).length;
  let page = Number(localStorage.getItem('clipPage')) || 0;
  const go = (step) => {
    const n = pages();
    if (n < 2) return;
    page = (page + step + n) % n;
    localStorage.setItem('clipPage', page);
    tick();
    for (const ms of [800, 1600]) setTimeout(tick, ms); // the PC pictures only the screen being looked at: the new one takes a moment
  };
  const prev = h('button.clipArrow.left', { onclick: () => go(-1), 'aria-label': 'Previous chart' }, icon('previous'));
  const next = h('button.clipArrow.right', { onclick: () => go(1), 'aria-label': 'Next chart' }, icon('next'));
  const age = h('span.clipAge');
  const tools = rows >= 3 ? [h('div.clipTools.left', null, press('restart', 'Reload the page', clipReload), rows >= 4 ? press('open', 'Open the page on your PC', clipOpenPage) : null, age),
    h('div.clipTools.right', null, press('full', 'See it larger', () => menus.clip[2]()), back ? press('clock', 'Look back', () => clipBack(page)) : null)] : [];
  const node = h('div.clip', null, canvas, prev, next, count, ...tools, status);
  let startX = null;
  node.addEventListener('pointerdown', (e) => { startX = e.clientX; });
  node.addEventListener('pointerup', (e) => { if (startX !== null && Math.abs(e.clientX - startX) > 80) go(e.clientX < startX ? 1 : -1); startX = null; });
  let pen = null, pictures = 0, busy = false, shown = '', askedAt = 0;
  const tick = async () => {
    if (!node.isConnected) { if (Date.now() - born > 3000) clearInterval(timer); return; }
    if (busy || !node.checkVisibility({ visibilityProperty: true }) || !S.online) return;
    const x = S.data.clip || {}, n = pages();
    if (page >= n) page = 0;
    prev.hidden = next.hidden = count.hidden = n < 2;
    setText(count, (page + 1) + ' of ' + n);
    // The same picture as before, or a tile with a full sheet over it: asked for only often enough to keep the page open.
    const mark = (x.shots || [])[page], covered = rows !== undefined && !$('sheet').hidden && $('sheet').classList.contains('full');
    if (Date.now() - askedAt < 8500 && (covered || (mark && shown === page + ':' + mark))) return say(x);
    busy = true;
    askedAt = Date.now();
    try {
      const response = await fetch(API + '/clip?page=' + page, { headers: { 'X-Key': window.CC_KEY || '' } });
      if (response.status === 200) {
        const picture = await createImageBitmap(await response.blob());
        await new Promise(requestAnimationFrame);
        if (canvas.width !== picture.width || canvas.height !== picture.height) { canvas.width = picture.width; canvas.height = picture.height; }
        pen = pen || canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        pen.drawImage(picture, 0, 0);
        picture.close();
        pictures++;
        shown = page + ':' + mark;
      }
    } catch (e) { /* the companion is restarting */ }
    busy = false;
    say(x);
  };
  const say = (x) => {
    const live = x.status === 'live' && pictures > 0;
    const text = !x.url ? 'Add the page in the editor on your PC, under Connections.'
      : x.detail || (x.status !== 'live' ? 'Opening the page...' : !shown.startsWith(page + ':') ? 'Getting this picture...' : '');
    setText(note, text);
    signIn.hidden = !x.url || !['signin', 'missing', 'error'].includes(x.status);
    setText(age, clipWatch && clipWatch.page === page ? 'Watching' : clipAge(clipSecs(x, page)));
    for (const n of tools) n.hidden = !x.url;
    setText(signIn, x.signingIn ? 'Done signing in' : x.status === 'error' ? 'Try again' : 'Sign in on PC');
    status.hidden = live && !text;
    node.classList.toggle('stale', pictures > 0 && !live);
  };
  const timer = setInterval(tick, 3000);
  setTimeout(tick, 50);
  node.page = () => page;
  node.news = () => { const x = S.data.clip || {}, m = (x.shots || [])[page]; if (m && shown !== page + ':' + m) tick(); };
  return node;
}

menus.clip = ['Web clip', 'globe', () => {
  // No page chosen yet: a normal-sized sheet that says so, with the button to set it up, and nothing to reload.
  if (!(S.data.clip || {}).url) {
    const at = sheetLayer();
    at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, clipName())),
      h('div.clipEmpty', null, h('span.connMark.big', null, icon('globe')), h('b', null, 'No page chosen yet'),
        h('span.sub', null, 'Choose the web page, and the charts on it to show, on your PC.'),
        typeof connSetupButton === 'function' ? connSetupButton('clip', 'Set up Web clip') : null));
    return;
  }
  const at = sheetLayer(true), view = clipView();
  const watch = h('button.pill.quiet', { onclick: () => { if (clipWatch) { clipWatchSet(null); toast('No longer watching.'); label(); } else clipMark(view.page()); } });
  const label = () => setText(watch, clipWatch ? 'Stop watching' : 'Tell me when it changes');
  label();
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, clipName()), watch,
    tilesOfType('clip').some((t) => t.back) ? h('button.pill.quiet', { onclick: () => clipBack(view.page()) }, 'Look back') : null,
    h('button.pill.quiet', { onclick: clipOpenPage }, 'Open the page'), h('button.pill', { onclick: clipReload }, 'Reload')), view);
}];
// The button carries the name chosen in the editor.
Object.defineProperty(menus.clip, 0, { get: clipName });

/* ---------- Look back: a picture every five minutes, kept by the PC while a tile asks for it ---------- */

async function clipBack(page) {
  const at = sheetLayer(true), when = h('b'), picture = h('img.clipPast', { alt: '' }), body = h('div.clipBack', null, h('p.problem', null, 'Getting the pictures...'));
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Look back'), when), body);
  let list;
  try { list = (await api('do', { service: 'clip', action: 'back', args: { page } })).result || []; } catch (e) { body.replaceChildren(h('p.problem', null, e.message)); return; }
  if (!list.length) { body.replaceChildren(h('p.problem', null, 'Nothing to look back at yet. A picture is kept every five minutes while the tile shows, for an hour.')); return; }
  const slide = h('input.msiRange.clipSlide', { type: 'range', min: 0, max: Math.max(1, list.length - 1), step: 1, value: list.length - 1, disabled: list.length < 2, 'aria-label': 'Time', oninput: () => draw() });
  const step = (n) => () => { slide.value = Number(slide.value) + n; draw(); };
  const draw = () => {
    const x = list[Math.min(list.length - 1, Number(slide.value))], mins = Math.round((Date.now() - x.at) / 60000);
    picture.src = x.src; slide.style.setProperty('--f', (list.length < 2 ? 100 : slide.value / (list.length - 1) * 100) + '%');
    setText(when, new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ', ' + (mins < 1 ? 'just now' : mins + ' min ago'));
  };
  body.replaceChildren(picture, h('div.clipSlideRow', null, press('previous', 'Earlier', step(-1)), slide, press('next', 'Later', step(1))));
  draw();
}

/* ---------- Tell me when it changes: one marked part of a screen, compared every five seconds ---------- */

// Kept over a reload, so a restart of the panel does not quietly stop it. The panel compares; nothing about the page leaves the PC.
let clipWatch = null; // { page, name, url, box: [x, y, w, h] as shares of the picture, base, always, until }
try { clipWatch = JSON.parse(localStorage.getItem('cc-clipwatch') || 'null'); } catch (e) { /* starts without */ }
let clipTimer = 0, clipHits = 0, clipLast = null, clipLostAt = 0, clipBusy = false;
function clipWatchSet(w) {
  clipWatch = w; clipHits = 0; clipLast = null; clipLostAt = 0;
  if (w) localStorage.setItem('cc-clipwatch', JSON.stringify(w)); else localStorage.removeItem('cc-clipwatch');
  if (w && !clipTimer) clipTimer = setInterval(clipCheck, 5000);
  if (!w && clipTimer) { clearInterval(clipTimer); clipTimer = 0; }
}
if (inWidget && !popout && clipWatch) clipWatchSet(clipWatch);
keepService('clip', () => !!(clipWatch && clipWatch.always)); // its state is read on other pages too, or a sign-out there would go unseen

// The marked part as 48 by 32 greys: small enough to ignore a picture's own grain.
const clipPen = h('canvas', { width: 48, height: 32 }).getContext('2d', { willReadFrequently: true });
function clipSign(from, box) {
  clipPen.imageSmoothingQuality = 'high';
  clipPen.drawImage(from, box[0] * from.width, box[1] * from.height, Math.max(1, box[2] * from.width), Math.max(1, box[3] * from.height), 0, 0, 48, 32);
  const d = clipPen.getImageData(0, 0, 48, 32).data, out = [];
  for (let i = 0; i < d.length; i += 4) out.push(Math.round(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11));
  return out;
}
const clipDiffers = (a, b) => a.reduce((n, v, i) => n + (Math.abs(v - b[i]) > 22 ? 1 : 0), 0) >= 6;

function clipSay(word, line, sub, more) {
  alertSound('clip', 'clip:' + Date.now(), '', line);
  devAlert({ kind: 'clip', mark: '\u{1F440}', word, line, sub, tap: () => menus.clip[2](), more });
}
async function clipCheck() {
  const w = clipWatch, x = S.data.clip;
  if (!w || clipBusy || S.editing || !S.online) return;
  if (!w.always && ![...document.querySelectorAll('.clip')].some((n) => n.checkVisibility({ visibilityProperty: true }))) { clipHits = 0; return; } // off screen: it waits
  if (w.until && Date.now() > w.until) { clipWatchSet(null); clipSay('NO CHANGE', w.name, 'The hour is up, so it is no longer watched'); return; }
  if (x && (x.url !== w.url || (x.pages || [])[w.page] !== w.name)) { clipWatchSet(null); clipSay('NO LONGER WATCHED', w.name, 'The web clip was set up differently since'); return; }
  clipBusy = true;
  try {
    const response = await fetch(API + '/clip?page=' + w.page, { headers: { 'X-Key': window.CC_KEY || '' } });
    // Signed out, or the page does not open: said once it has lasted, as it could change unseen.
    if (response.status !== 200 || !x || x.status !== 'live') {
      clipHits = 0; clipLostAt = clipLostAt || Date.now();
      if (Date.now() - clipLostAt > 300000) { clipWatchSet(null); clipSay('CANNOT SEE THE PAGE', w.name, 'It is no longer watched' + (x && x.status === 'signin' ? '. Sign in again first' : '')); }
      return;
    }
    clipLostAt = 0;
    const picture = await createImageBitmap(await response.blob()), now = clipSign(picture, w.box);
    picture.close();
    if (w !== clipWatch) return;
    // Three looks in a row that differ from the start and agree with each other; one that never settles counts after eight.
    if (!clipDiffers(now, w.base)) clipHits = 0;
    else { clipHits++; const settled = clipLast && !clipDiffers(now, clipLast); if ((clipHits >= 3 && settled) || clipHits >= 8) { clipWatchSet(null); clipSay('IT CHANGED', w.name, clipName(), ['Keep watching', () => clipWatchSet({ ...w, base: now, until: w.always ? Date.now() + 3600000 : 0 })]); return; } }
    clipLast = now;
  } catch (e) { /* the companion is restarting */ } finally { clipBusy = false; }
}

// Marking the part: a finger drawn across the picture.
async function clipMark(page) {
  const x = S.data.clip || {}, at = sheetLayer(true), canvas = h('canvas'), mark = h('div.clipBox1', { hidden: true }), hold = h('div.clipMark.noSwipe', null, canvas, mark), say = h('span', null, 'Getting the picture...');
  let picture = null, box = null, from = null;
  const start = (always) => () => {
    if (!box) return;
    clipWatchSet({ page, name: (x.pages || [])[page], url: x.url, box, base: clipSign(picture, box), always, until: always ? Date.now() + 3600000 : 0 });
    toast(always ? 'Watching it for an hour. A pop-up says when it changes.' : 'Watching it while the web clip shows. A pop-up says when it changes.');
    closeSheet();
  };
  const shown = h('button.pill', { disabled: true, onclick: start(false) }, 'While it shows'), hour = h('button.pill', { disabled: true, onclick: start(true) }, 'For an hour, on any page');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Tell me when it changes')), hold, h('div.clipMarkFoot', null, say, shown, hour));
  try {
    const response = await fetch(API + '/clip?page=' + page, { headers: { 'X-Key': window.CC_KEY || '' } });
    if (response.status !== 200 || x.status !== 'live') throw new Error('no picture');
    picture = await createImageBitmap(await response.blob());
  } catch (e) { setText(say, 'There is no up-to-date picture of the page yet. Go back, and try again once it shows.'); return; }
  canvas.width = picture.width; canvas.height = picture.height; canvas.getContext('2d').drawImage(picture, 0, 0); // the picture itself is kept: read from the canvas, the start would scale a little differently
  setText(say, 'Draw a box around the part to watch.');
  const spot = (e) => { const r = canvas.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))]; };
  const draw = (a, b) => {
    const r = canvas.getBoundingClientRect(), o = hold.getBoundingClientRect(), k = r.width / canvas.offsetWidth || 1; // the panel may be drawn at another scale
    const next = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
    Object.assign(mark.style, { left: (r.left - o.left + next[0] * r.width) / k + 'px', top: (r.top - o.top + next[1] * r.height) / k + 'px', width: next[2] * r.width / k + 'px', height: next[3] * r.height / k + 'px' });
    mark.hidden = false;
    box = next[2] * r.width > 12 && next[3] * r.height > 12 ? next : null;
    shown.disabled = hour.disabled = !box;
    setText(say, box ? 'Leave out clocks and adverts, as they always change.' : 'Draw a bigger box.');
  };
  hold.addEventListener('pointerdown', (e) => { from = spot(e); try { hold.setPointerCapture(e.pointerId); } catch (err) { } });
  hold.addEventListener('pointermove', (e) => { if (from) draw(from, spot(e)); });
  for (const end of ['pointerup', 'pointercancel']) hold.addEventListener(end, () => { from = null; });
}
ALERT_NAMES.clip = 'Web clip';
SOUND_KINDS.push(['clip', 'A watched web clip changes', 'Web clip']);
SOUND_SUGGEST.clip = 'blip';

TYPES.clip = {
  fields: [['back', 'Keep the last hour to look back through', 'check']],
  build(t, node, spot) {
    node.classList.add('clipTile');
    const view = clipView(spot.h, t.back);
    node.append(view);
    let seen = ''; // a new picture is fetched when it is there
    return (d) => { const now = JSON.stringify((d.clip || {}).shots); if (now !== seen) { seen = now; view.news(); } };
  }
};

CATALOG.push(['Web clip', 'Web clip button', 'globe', { type: 'menu', what: 'clip', w: 2, h: 2 }], ['Web clip', 'Web clip', 'globe', { type: 'clip', w: 12, h: 4 }]);

/* ---------- Setup, on the Connections page ---------- */

function clipCard() {
  const c = (S.config.clip = S.config.clip || {}), x = S.data.clip || {};
  const set = (key) => (e) => { if (e.target.value.trim()) c[key] = e.target.value.trim(); else delete c[key]; commit(); };
  const state = h('p');
  const show = () => {
    const y = S.data.clip || {}, last = clipSecs({ at: [Math.max(0, ...(y.at || []))] }, 0);
    setText(state, !c.url ? '' : y.status === 'live' ? 'Showing the page' + (last > 15 ? ' (last picture ' + last + ' s ago)' : '') + '.'
      : y.detail || (y.status === 'off' ? 'Starts when a Web clip is on screen.' : 'Opening the page...'));
  };
  const timer = setInterval(() => { if (state.isConnected) show(); else clearInterval(timer); }, 1000);
  show();
  return h('div.card', null, h('b', null, 'Web clip'),
    h('p', null, 'Shows part of a web page, such as a few dashboard charts. A hidden Microsoft Edge on this PC opens the page with its own saved sign-in and crops it to the titles you list.'),
    h('label.field.wide', null, h('span', null, 'Button name'), h('input', { type: 'text', value: c.name || '', placeholder: 'Web clip', onchange: set('name') })),
    h('label.field.wide', null, h('span', null, 'Page address'), h('input', { type: 'url', value: c.url || '', placeholder: 'https://', onchange: set('url') })),
    h('label.field.wide', null, h('span', null, 'Chart titles: one screen per line. Join titles with + to show them together'), h('textarea', { rows: 4, value: c.titles || '', onchange: set('titles') })),
    h('div.chips', null, h('button', { onclick: () => act('clip', 'signIn') }, 'Sign in'), h('button', { onclick: () => act('clip', 'doneSignIn') }, 'Done signing in'),
      h('button', { onclick: () => act('clip', 'reload') }, 'Reload')),
    h('p', null, 'Sign in opens Edge on this PC with the clip\'s own profile. Sign in there as usual, then press Done signing in (or close that window).'),
    state);
}

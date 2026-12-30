// Sticky notes: a board of paper notes in stacks, with To Do lists and reminders.
// The notes live in the companion (service "notes"), so the panel and the editor share them and reminders ring on the PC.

const NB_COLORS = [['yellow', '#ffe86e', 'Yellow'], ['pink', '#ffb6c9', 'Pink'], ['blue', '#a9d6ff', 'Blue'], ['green', '#bdeea9', 'Green'], ['orange', '#ffc384', 'Orange']];
const NB_SIZES = [['small', 'S', 17], ['medium', 'M', 21], ['large', 'L', 27]];
const NB_ACCENTS = [['#ffb020', 'Amber'], ['#ff6b5e', 'Coral'], ['#4cc2ff', 'Sky'], ['#4ade80', 'Mint'], ['#b18cff', 'Violet'], ['#f5f5f5', 'White']];
const NB_W = 250, NB_H = 220; // a note on the board, in panel pixels
ICONS.find = 0xE721; // Windows' own magnifying glass
const NB_STATE = { find: {}, doc: null, minRev: 0, pending: 0, lastRev: 0, view: {}, stack: {}, selected: new Set(), focus: null, arrived: new Set(), cards: new Map(), drafts: true };

// Notes that have not changed keep the card already on screen, so nothing is redrawn when another note changes.
// make(card) runs once, when a card is new: it adds the card's own handlers.
function nbKeep(n, mode, t, make) {
  const key = mode + ':' + (t ? t.id : '') + ':' + n.id;
  const { x, y, z, ...look } = n;
  const sig = JSON.stringify(look) + new Date().toDateString(); // "Tomorrow" becomes "Today" at midnight
  const had = NB_STATE.cards.get(key);
  if (had && had.sig === sig) return had.card;
  const card = nbCard(n, mode, t);
  if (make) make(card);
  NB_STATE.cards.set(key, { sig, card });
  return card;
}

const nbPaper = (c) => (NB_COLORS.find((x) => x[0] === c) || NB_COLORS[0])[1];
const nbFont = (s) => (NB_SIZES.find((x) => x[0] === s) || NB_SIZES[1])[2];
const nbBlank = () => ({ notes: [], stacks: ['WORK', 'HOME', 'TO DO', 'SHOPPING', 'URGENT'], custom: [], settings: { accent: '#ffb020', sound: true }, ringing: [], rev: 0 });

// The notes as this screen should show them: the companion's copy, unless a change sent from here is still on its way.
function nbDoc() {
  const d = S.data.notes;
  if (d && !d.error && d.rev >= NB_STATE.minRev && (!NB_STATE.doc || d.rev !== NB_STATE.doc.rev)) NB_STATE.doc = JSON.parse(JSON.stringify(d));
  return NB_STATE.doc || nbBlank();
}
// Why there are no notes to show, when that is not simply because none were written: '' when all is well.
function nbTrouble(d) {
  const n = (d || S.data).notes;
  if (n && n.problem) return n.problem;
  if (NB_STATE.doc) return '';
  return !n ? 'Waiting for your notes from the PC.' : n.error ? 'Your notes could not be read just now. They are still saved on your PC.' : '';
}
const nbNote = (id) => nbDoc().notes.find((n) => n.id === id);
const nbAccent = () => nbDoc().settings.accent || '#ffb020';

async function nbSend(action, args) {
  NB_STATE.pending++;
  NB_STATE.minRev = Infinity;
  const r = await act('notes', action, args);
  NB_STATE.pending--;
  if (r && r.rev) NB_STATE.lastRev = Math.max(NB_STATE.lastRev, r.rev);
  else NB_STATE.doc = null; // it failed: show the companion's copy again
  if (!NB_STATE.pending) NB_STATE.minRev = NB_STATE.lastRev;
  return r;
}

// ---------- Words not saved yet: kept in this screen's own storage from the first letter until the PC has them, so a page
// that reloads (it does after an update) or an app that is restarting loses nothing.
const NB_TAB = (() => { try { return sessionStorage.nbTab || (sessionStorage.nbTab = newId()); } catch (e) { return newId(); } })();
const nbDrafts = () => { try { return JSON.parse(localStorage.getItem('noteDrafts')) || {}; } catch (e) { return {}; } };
function nbDraft(id, draft) {
  const all = nbDrafts();
  if (draft) all[id] = { ...draft, by: NB_TAB, at: Date.now() }; else if (all[id]) delete all[id]; else return;
  try { if (Object.keys(all).length) localStorage.setItem('noteDrafts', JSON.stringify(all)); else localStorage.removeItem('noteDrafts'); }
  catch (e) { console.error(e); } // the storage is full: DONE still saves it on the PC
  NB_STATE.drafts = true;
}
const nbBody = (n) => (n.todo ? (n.items || []).filter((i) => (i.t || '').trim()).map((i) => [i.t, !!i.done]) : (n.text || '').trim());
const nbWords = (n) => JSON.stringify([nbBody(n), n.color, n.size, n.stack, !!n.pinned, n.alarm || 0, n.repeat || '', n.app || '']);
const nbHasWords = (n) => (n.todo ? (n.items || []).some((i) => (i.t || '').trim()) : !!(n.text || '').trim());
// What was changed in a note (from "was" to "n"), put onto that note as it is now. null when its words were changed in both.
const NB_PARTS = [['color'], ['size'], ['stack'], ['pinned'], ['alarm'], ['repeat', 'repeatFrom'], ['app', 'appName']];
function nbMerge(n, was, now) {
  const out = { ...now }, same = (a, b, keys) => (keys ? keys.every((k) => (a[k] || '') === (b[k] || '')) : JSON.stringify(nbBody(a)) === JSON.stringify(nbBody(b)));
  const take = (keys) => { for (const k of keys) if (n[k] === undefined) delete out[k]; else out[k] = n[k]; };
  if (!same(n, was)) { if (!same(now, was) && !same(now, n)) return null; take(['text', 'items', 'todo']); }
  for (const keys of NB_PARTS) if (!same(n, was, keys)) take(keys);
  return out;
}
// Saves what was written: onto the note as it is now, or beside it, as a note of its own, when that has other words by now.
function nbSettle(n, was) {
  const now = nbNote(n.id);
  let put = now ? nbMerge(n, was, now) : n, from = was;
  if (!put) {
    put = { ...n, id: newId(), alarm: (n.alarm || 0) === (was.alarm || 0) ? 0 : n.alarm, x: clamp((now.x || 0) + 0.04, 0, 0.9), z: nbTopZ(), created: Date.now(), fresh: true }; from = {};
    toast('This note was changed on another screen too, so both are kept.');
  }
  nbDraft(put.id, { n: put, was: from });
  if (put.id !== n.id) nbDraft(n.id);
  nbKeepSaving(put);
  return put;
}
// The tile whose own words are written here (extras.js), as the layout has it now.
function nbOwnTile(id) {
  const find = (list) => { for (const t of list || []) { const at = 'list-' + t.id === id || t.id === id ? t : find(t.tiles); if (at) return at; } return null; };
  return Object.values((S.config || {}).panels || {}).reduce((at, p) => at || find(p.tiles), null);
}
const nbOwnWords = (n) => (n.todo ? n.items.map((i) => i.t.trim()).filter(Boolean).join('\n') : (n.text || '').trim());
// Changed on another screen while it was open here: the tile keeps those words, and what was written here becomes a sticky note.
function nbOwnBoth(n, was) {
  const t = nbOwnTile(n.id);
  if (!t) return;
  const now = lines(t[n.todo ? 'items' : 'text']).join('\n'), plain = (x) => lines(nbOwnWords(x)).join('\n');
  if (now === plain(was) || now === plain(n)) return;
  if (plain(n) !== plain(was)) {
    const put = { id: newId(), text: n.text || '', color: 'yellow', size: 'medium', stack: 'HOME', todo: !!n.todo, items: (n.items || []).filter((i) => i.t.trim()), x: 0.05, y: 0.05, z: nbTopZ(), pinned: false, alarm: 0, created: Date.now(), fresh: true };
    nbDraft(put.id, { n: put, was: {} });
    nbKeepSaving(put);
    toast('This tile was changed on another screen too. What you wrote is now a sticky note.');
  }
  if (n.todo) n.items = lines(t.items).map((i) => ({ t: i, done: n.items.some((x) => x.done && x.t.trim() === i) })); else n.text = t.text || '';
}
// Sends what a reload left behind. Changed on another screen meanwhile: both are kept, as two notes.
function nbRestore() {
  const d = S.data.notes;
  if (!NB_STATE.drafts || !d || !d.notes || d.error || Date.now() < (NB_STATE.nextDraft || 0)) return;
  const all = Object.entries(nbDrafts());
  NB_STATE.drafts = all.length > 0;
  NB_STATE.nextDraft = Date.now() + 5000;
  for (const [id, x] of all) {
    if (id === NB_STATE.writing || (NB_STATE.sending || {})[id]) continue; // still being written, or on its way
    if (x.by !== NB_TAB && Date.now() - x.at < 120000) continue; // another screen is writing it
    if (x.own) {
      const t = nbOwnTile(id), key = x.n.todo ? 'items' : 'text', text = nbOwnWords;
      if (t && lines(t[key]).join('\n') === lines(text(x.was)).join('\n')) { if (text(x.n) !== text(x.was)) tileSave(t, { [key]: text(x.n) }); nbDraft(id); }
      else if (Date.now() - x.at > 30 * 86400000) nbDraft(id); // else it waits in the tile's own editor
      continue;
    }
    const now = d.notes.find((n) => n.id === id);
    if (!nbHasWords(x.n) || (now && nbWords(now) === nbWords(x.n))) { nbDraft(id); continue; }
    nbSettle(x.n, x.was || {});
  }
}
// Saves a note and lets go of its draft only once the PC says it has it.
async function nbKeepSaving(n) {
  const sending = NB_STATE.sending = NB_STATE.sending || {};
  sending[n.id] = true;
  const r = await nbSave(n);
  delete sending[n.id];
  const kept = nbDrafts()[n.id];
  if (r && r.rev && kept && nbWords(kept.n) === nbWords(n)) nbDraft(n.id);
}

function nbSave(n) {
  const doc = nbDoc(), at = doc.notes.findIndex((x) => x.id === n.id);
  const keepAlarm = at >= 0 && (doc.notes[at].alarm || 0) === (n.alarm || 0); // not touched here: the PC may have moved it on since
  if (at >= 0) doc.notes[at] = n; else doc.notes.push(n);
  const sent = nbSend('save', { note: n, ...(keepAlarm ? { keepAlarm } : {}) });
  update();
  return sent;
}

function nbRemove(id) {
  const doc = nbDoc(), was = doc.notes.find((n) => n.id === id);
  doc.notes = doc.notes.filter((n) => n.id !== id);
  NB_STATE.selected.delete(id);
  nbSend('remove', { id });
  update();
  return was;
}

const nbTopZ = () => Math.max(0, ...nbDoc().notes.map((n) => n.z || 0)) + 1;
const nbArmed = (n) => n.alarm > 0;
const nbLines = (text) => (text || '').split('\n');

function nbWhen(at) {
  const d = new Date(at), now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow ' + time;
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + time;
}

// How often a reminder comes back. The PC works out each next time (companion\Notes.cs), so it rings with no panel open too.
const NB_REPEATS = [['', 'Once', ''], ['day', 'Every day', 'daily'], ['weekdays', 'Weekdays', 'weekdays'], ['week', 'Every week', 'weekly'], ['month', 'Every month', 'monthly']];
const nbRepeat = (n) => (NB_REPEATS.find(([v]) => v && v === n.repeat) || ['', '', ''])[2];
const nbWhenAll = (n) => nbWhen(n.alarm) + (nbRepeat(n) ? ', ' + nbRepeat(n) : '');

// The note linked to the program in front ("Comes up with"), or undefined.
const nbFront = (d) => { const now = appName(((d || S.data).foreground || {}).app); return now ? nbDoc().notes.filter((n) => n.app === now).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.created || 0) - (a.created || 0))[0] : undefined; };
// The programs lately in front, to pick one from: names only, kept until the panel is reloaded.
const nbApps = new Map();
let nbFrontWas = '';
function nbSeeApp() {
  const f = S.data.foreground || {}, app = appName(f.app);
  if (app && !nbApps.has(app)) { nbApps.set(app, f.name || f.app); if (nbApps.size > 8) nbApps.delete(nbApps.keys().next().value); }
  const n = nbFront(), id = n ? n.id : '';
  if (id === nbFrontWas) return;
  nbFrontWas = id;
  if (tilesOfType('stickies').some(onScreen)) layout(); // a small tile turns into that note, and back
}

/* ---------- Focus: one task, written large, with its time running down ---------- */

// { note, item, words, from, end, anc, messages, held }. Kept on this screen, so a reload does not lose it.
let nbFocusKept; // undefined: not read yet
const nbFocus = () => { if (nbFocusKept === undefined) nbFocusKept = stored('cc-focus', null); return nbFocusKept; };
function nbFocusSet(f) { nbFocusKept = f; try { if (f) localStorage.setItem('cc-focus', JSON.stringify(f)); else localStorage.removeItem('cc-focus'); } catch (e) { /* no storage: lost at a reload */ } }
// While it runs, other apps' pop-ups and their sounds wait (happens.js keeps the list, and always lets calls, the doorbell and
// alarms through). It asks here for each: messages come through unless the person chose to hold those too.
const NB_THROUGH = ['door', 'timer', 'notes', 'vpn', 'worldwatch'];
function holdPopup(kind) {
  const f = nbFocus();
  if (!f || f.end <= Date.now() || NB_THROUGH.includes(kind) || (!f.messages && ['discord', 'whatsapp'].includes(kind))) return false;
  if (!f.held.includes(kind)) { f.held.push(kind); nbFocusSet(f); }
  return true;
}
ALERT_NAMES.notes = 'Focus';
function nbFocusStart(n, item, minutes, anc, messages) { // item: the task's words, or null for the note as a whole
  const words = item === null ? (n.todo ? n.items.map((i) => i.t) : nbLines(n.text)).find((l) => l.trim()) || 'Your note' : item, b = typeof budsNow === 'function' ? budsNow() : null;
  // Goes back to what the Buds were on, unless they are changed meanwhile. One started over another goes back to before both.
  const old = nbFocus(), before = old && old.was !== null && b && b.noise === 1 ? old.was : null;
  const was = before !== null ? before : anc && b && b.noise !== 1 && b.noise !== null && b.noise !== undefined ? b.noise : null;
  if (was !== null && before === null) act('buds', 'noise', { value: 1 });
  nbFocusSet({ note: n.id, item, words, from: Date.now(), end: Date.now() + minutes * 60000, was, messages: !!messages, held: [] });
  layout();
}
function nbFocusEnd(tick) {
  const f = nbFocus();
  if (!f) return;
  nbFocusSet(null);
  const b = f.was !== null && typeof budsNow === 'function' ? budsNow() : null;
  if (b && b.noise === 1) act('buds', 'noise', { value: f.was });
  if (tick) nbFocusTick(f);
  layout();
}
function nbFocusTick(f) {
  const n = nbNote(f.note), copy = n && JSON.parse(JSON.stringify(n)), item = copy && f.item !== null && (copy.items || []).find((i) => i.t === f.item && !i.done);
  if (item) { item.done = true; nbSave(copy); }
  else if (f.item !== null) toast('That task is no longer on its list.');
}
function nbFocusCheck() {
  const f = nbFocus();
  if (!f || f.end > Date.now()) return;
  const late = Date.now() - f.end > 6 * 3600000; // the panel was off
  nbFocusEnd(false);
  if (late) return;
  devAlert({ kind: 'notes', mark: '\u23f1', word: 'TIME IS UP', line: f.words, sub: '', color: nbAccent(), tap: () => {}, more: f.item !== null ? ['Tick it off', () => nbFocusTick(f)] : undefined });
  alertSound('timer', 'focus:' + f.end);
}
// The task, the time left and two buttons; the same on a small tile and above the board.
function nbFocusBox() {
  const f = nbFocus(), left = h('b.nbLeft'), fill = h('s'), wait = h('span.sub');
  const box = h('div.nbFocusOn', null, h('div.nbFocusWords', null, h('b', null, f.words), wait), left, h('i.nbFocusBar', null, fill),
    h('div.nbFocusDo', null, f.item !== null ? h('button.pill', { onclick: () => nbFocusEnd(true) }, icon('check'), h('span', null, 'Done')) : null, h('button.pill.quiet', { onclick: () => nbFocusEnd(false) }, 'Stop')));
  return [box, () => {
    const ms = Math.max(0, f.end - Date.now()), s = Math.ceil(ms / 1000);
    setText(left, Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'));
    setText(wait, f.held.length ? f.held.length + ' waiting' : '');
    fill.style.width = (ms / (f.end - f.from) * 100).toFixed(1) + '%';
  }];
}

/* ---------- A note on the board or in a list ---------- */

// mode: 'board' (dragged around), 'grid' (in a list), 'one' (alone on a small tile) or 'ring' (ringing, with its own buttons)
function nbCard(n, mode, t) {
  const done = (n.items || []).filter((i) => i.done).length, total = (n.items || []).length;
  const body = h('div.nbNoteBody');
  if (n.todo) {
    body.append(...(n.items || []).map((item, i) => h('div.nbTask' + (item.done ? '.done' : ''), null,
      h('button.nbTick' + (item.done ? '.on' : ''), {
        'aria-label': item.done ? 'Mark as not done' : 'Mark as done',
        onclick: (e) => { e.stopPropagation(); const copy = JSON.parse(JSON.stringify(nbNote(n.id) || n)); copy.items[i].done = !copy.items[i].done; nbSave(copy); }
      }), h('span', null, item.t || ''))));
    if (!total) body.append(h('p.nbEmpty', null, 'No tasks yet'));
  } else body.append(...(n.text ? nbLines(n.text).map((l) => h('p', null, l || ' ')) : [h('p.nbEmpty', null, 'Empty note')]));

  const up = h('button.nbLine', { 'aria-label': 'Up a line', onclick: (e) => { e.stopPropagation(); body.scrollTop -= nbFont(n.size) * 1.3; arrows(); } }, '▲');
  const down = h('button.nbLine', { 'aria-label': 'Down a line', onclick: (e) => { e.stopPropagation(); body.scrollTop += nbFont(n.size) * 1.3; arrows(); } }, '▼');
  const arrows = () => {
    const more = body.scrollHeight > body.clientHeight + 2;
    up.hidden = !more || body.scrollTop <= 0;
    down.hidden = !more || body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
  };
  const pin = h('button.nbRound.nbPin' + (n.pinned ? '.on' : ''), { 'aria-label': n.pinned ? 'Unpin' : 'Pin', onclick: (e) => { e.stopPropagation(); nbSave({ ...nbNote(n.id), pinned: !n.pinned }); } }, icon('pin'));
  const bell = h('button.nbRound.nbBell' + (nbArmed(n) ? '.armed' : ''), { 'aria-label': nbArmed(n) ? 'Alert set for ' + nbWhenAll(n) : 'Set an alert', onclick: (e) => { e.stopPropagation(); nbEdit(t, n.id, false, true); } }, icon('bell'));
  // A new note drops in once; after that it just sits there.
  const arrive = n.fresh && mode === 'board' && !NB_STATE.arrived.has(n.id);
  if (n.fresh) NB_STATE.arrived.add(n.id);
  const card = h('div.nbNote.noSwipe' + (arrive ? '.fresh' : ''), { style: { background: nbPaper(n.color), fontSize: nbFont(n.size) + 'px' } },
    h('div.nbNoteTop', null, pin, h('span.nbTag', null, n.stack || 'HOME'), nbArmed(n) ? h('span.nbWhen', null, nbWhenAll(n)) : null, bell),
    body,
    h('div.nbNoteFoot', null,
      n.todo && total ? h('span.nbProgress', null, h('i', null, h('s', { style: { width: (done / total * 100) + '%' } })), h('b', null, done + '/' + total)) : h('span'),
      h('span.nbLines', null, up, down)));
  if (mode === 'ring') { pin.hidden = true; bell.hidden = true; }
  requestAnimationFrame(arrows);
  new ResizeObserver(arrows).observe(body); // also when the page it is on comes into view later
  card.dataset.id = n.id;
  if (arrive) card.addEventListener('animationend', () => card.classList.remove('fresh'), { once: true });
  return card;
}

/* ---------- The board ---------- */

// A small tile that shows one note instead of how many there are: the newest pinned one, or the newest. Its own choice, off unless set.
// It is also the note linked to the program in front, for as long as that is there.
const nbSmall = (s) => s.w < 10 || s.h < 4;
const nbOneNote = (t, s) => t && s.w >= 3 && s.h >= 3 && nbSmall(s) && (t.show === 'note' || !!nbFront());
const nbFocusFits = (s) => s.w >= 3 && s.h >= 2 && nbSmall(s) && !!nbFocus();
function nbOne(t, node) {
  const box = h('div.nbOneBox');
  node.classList.add('nb', 'nbOne');
  node.append(h('div.top', null, icon('edit'), h('b', null, t.label || 'Notes'), press('layers', 'All notes', () => openTileSheet(t))), box);
  let key = '';
  return () => {
    const doc = nbDoc(), trouble = nbTrouble(), by = [...doc.notes].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.created || 0) - (a.created || 0)), n = nbFront() || by[0];
    const k = JSON.stringify([n, trouble, new Date().toDateString()]);
    if (k === key) return;
    key = k;
    box.replaceChildren(n ? nbKeep(n, 'one', t, (card) => card.addEventListener('click', (e) => { if (!e.target.closest('button') && !S.editing) nbEdit(t, n.id, false); }))
      : h('span.sub', null, trouble || 'No notes yet. Tap the button above to write one.'));
  };
}

TYPES.stickies = {
  fields: [['label', 'Title', 'text'], ['show', 'A small tile (under 10 x 4) shows', 'select', () => [['', 'How many notes there are'], ['note', 'One note: the newest pinned, or the newest']]]],
  compact: {
    label: 'Sticky notes', icon: 'edit', when: (s, t) => nbSmall(s) && !nbOneNote(t, s) && !nbFocusFits(s),
    summary: (d) => { const doc = d.notes || {}; if (!d.notes || doc.error || doc.problem) return d.notes ? 'Notes could not be read' : 'Waiting for your notes'; const n = (doc.notes || []).length, a = (doc.notes || []).filter((x) => x.alarm > 0).length; return n + (n === 1 ? ' note' : ' notes') + (a ? ', ' + a + (a === 1 ? ' alert' : ' alerts') + ' set' : ''); }
  },
  build(t, node, spot) {
    if (nbFocusFits(spot)) { const [box, run] = nbFocusBox(); node.classList.add('nbFocusTile'); node.append(box); return run; }
    if (nbOneNote(t, spot)) return nbOne(t, node);
    node.classList.add('nb');
    const view = () => NB_STATE.view[t.id] || 'all';
    const tab = (id, label, ic) => h('button.nbTab', { onclick: () => { NB_STATE.view[t.id] = id; NB_STATE.selected.clear(); draw(true); } }, icon(ic), h('span', null, label));
    const tabs = { all: tab('all', 'All notes', 'layers'), pinned: tab('pinned', 'Pinned', 'pin'), stacks: tab('stacks', 'Stacks', 'list') };
    const count = h('span.nbCount');
    const add = h('button.nbNew', { onclick: () => nbCreate(t) }, icon('add'), h('span', null, 'New note'));
    const gear = h('button.nbRound.nbGear', { 'aria-label': 'Notes settings', onclick: () => nbSettings() }, icon('settings'));
    const body = h('div.nbBody');
    // Find: a box in place of the tabs while it is open; the notes that have the words show as a list.
    const words = h('input.nbFind', { type: 'text', placeholder: 'Find a note', hidden: true, oninput: () => { NB_STATE.find[t.id] = words.value; draw(true); } });
    const find = h('button.nbRound', { 'aria-label': 'Find a note', onclick: () => { NB_STATE.find[t.id] = NB_STATE.find[t.id] === undefined ? '' : undefined; words.value = ''; draw(true); if (!words.hidden) words.focus(); } }, icon('find'));
    words.value = NB_STATE.find[t.id] || '';
    const tabRow = h('div.nbTabs', null, Object.values(tabs));
    node.append(h('div.nbTop', null, h('b.nbTitle', null, t.label || 'Notes'), tabRow, words, find, count, h('span.nbSpacer'), add, gear), body);
    const focus = nbFocus() ? nbFocusBox() : null;
    if (focus) node.insertBefore(focus[0], body);

    let key = '';
    const draw = (force) => {
      const doc = nbDoc();
      node.style.setProperty('--nbAccent', nbAccent());
      node.style.setProperty('--nbInk', inkOn(nbAccent()));
      const v = view(), asked = NB_STATE.find[t.id], trouble = nbTrouble();
      words.hidden = asked === undefined; tabRow.hidden = !words.hidden;
      setIcon(find.firstChild, words.hidden ? 'find' : 'close');
      find.setAttribute('aria-label', words.hidden ? 'Find a note' : 'Stop finding');
      add.disabled = !!trouble && !doc.notes.length;
      for (const [id, b] of Object.entries(tabs)) b.classList.toggle('on', id === v);
      const k = JSON.stringify([new Date().toDateString(), doc.rev, doc.notes, doc.stacks, v, asked, trouble, NB_STATE.stack[t.id], [...NB_STATE.selected]]);
      if (!force && (k === key || body.dataset.dragging)) return;
      key = k;
      setText(count, trouble && !doc.notes.length ? '' : doc.notes.length + (doc.notes.length === 1 ? ' note' : ' notes'));
      const ids = new Set(doc.notes.map((n) => n.id));
      for (const k of NB_STATE.cards.keys()) if (!ids.has(k.split(':').pop())) NB_STATE.cards.delete(k);
      body.classList.remove('nbWithStacks');
      if (trouble && !doc.notes.length) body.replaceChildren(h('div.nbBoard', null, h('div.nbHint', null, h('b', null, 'Your notes are not showing'), h('span', null, trouble))));
      else if (asked) {
        const want = asked.trim().toLowerCase();
        nbGrid(t, body, doc.notes.filter((n) => [n.todo ? (n.items || []).map((i) => i.t).join(' ') : n.text, n.stack].join(' ').toLowerCase().includes(want)), 'No note has "' + asked.trim() + '" in it.');
      } else if (v === 'all') nbBoard(t, body, doc);
      else if (v === 'pinned') nbGrid(t, body, doc.notes.filter((n) => n.pinned), 'Pin a note with its round pin button and it shows here.');
      else nbStacks(t, body, doc);
    };
    return () => { if (focus) focus[1](); draw(false); };
  }
};

// All notes, where they were left; drag to move (Shift-click to pick several and move them together).
function nbBoard(t, body, doc) {
  // The same board stays on screen; only notes that were added, changed or removed are touched.
  let board = body.firstChild;
  if (!board || !board.classList.contains('nbBoard') || body.childNodes.length > 1) { board = h('div.nbBoard'); body.replaceChildren(board); body.classList.remove('nbWithStacks'); }
  const notes = doc.notes;
  const wanted = new Set();
  for (const n of notes) {
    const card = nbKeep(n, 'board', t, (c) => nbDrag(t, body, board, c, n));
    wanted.add(card);
    card.classList.toggle('picked', NB_STATE.selected.has(n.id));
    card.classList.remove('lifted');
    card.style.left = ((n.x || 0) * 100) + '%';
    card.style.top = ((n.y || 0) * 100) + '%';
    card.classList.toggle('nbNow', n.id === nbFrontWas); // its program is in front: on top, with a ring round it
    card.style.zIndex = n.id === nbFrontWas ? 9000 : n.z || 0; // the order on screen comes from z, so cards never need moving in the page
    if (card.parentNode !== board) board.append(card);
  }
  for (const c of [...board.children]) if (!wanted.has(c)) c.remove();
  // The hint is for touch: Shift-click to pick several still works with a mouse, but the panel has no Shift key.
  if (!notes.length) board.append(h('div.nbHint', null, h('b', null, 'No notes yet'), h('span', null, 'Tap New note to write one, then drag notes to arrange them.')));
}

function nbDrag(t, _body, _board, card, n) {
  card.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || e.target.closest('button') || S.editing) return;
    const board = card.parentNode, body = board && board.parentNode; // the card may outlive the board it was made on
    if (!body) return;
    if (e.shiftKey) {
      if (NB_STATE.selected.has(n.id)) NB_STATE.selected.delete(n.id); else NB_STATE.selected.add(n.id);
      card.classList.toggle('picked', NB_STATE.selected.has(n.id));
      return;
    }
    card.setPointerCapture(e.pointerId);
    const box = board.getBoundingClientRect();
    const maxX = Math.max(0, 1 - NB_W / board.clientWidth), maxY = Math.max(0, 1 - NB_H / board.clientHeight);
    const group = NB_STATE.selected.has(n.id) ? [...NB_STATE.selected] : [n.id];
    const starts = group.map((id) => { const m = nbNote(id); return m && { id, x: m.x || 0, y: m.y || 0, node: board.querySelector('[data-id="' + id + '"]') }; }).filter(Boolean);
    let moved = false;
    const move = (m) => {
      const dx = (m.clientX - e.clientX) / box.width, dy = (m.clientY - e.clientY) / box.height;
      if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 8) return;
      if (!moved) { moved = true; body.dataset.dragging = 1; starts.forEach((s) => s.node && s.node.classList.add('lifted')); }
      for (const s of starts) {
        s.nx = clamp(s.x + dx, 0, maxX); s.ny = clamp(s.y + dy, 0, maxY);
        if (s.node) { s.node.style.left = s.nx * 100 + '%'; s.node.style.top = s.ny * 100 + '%'; s.node.style.zIndex = 9999; }
      }
    };
    const up = () => {
      card.removeEventListener('pointermove', move);
      card.removeEventListener('pointerup', up);
      card.removeEventListener('pointercancel', up);
      delete body.dataset.dragging;
      if (!moved) { nbEdit(t, n.id, false); return; }
      let z = nbTopZ();
      const moves = starts.map((s) => ({ id: s.id, x: s.nx, y: s.ny, z: z++ }));
      for (const m of moves) Object.assign(nbNote(m.id) || {}, { x: m.x, y: m.y, z: m.z, fresh: false });
      nbSend('place', { moves });
      update();
    };
    card.addEventListener('pointermove', move);
    card.addEventListener('pointerup', up);
    card.addEventListener('pointercancel', up);
  });
}

// Picked notes move with the arrow keys (Shift for bigger steps); Escape lets them go.
document.addEventListener('keydown', (e) => {
  if (!NB_STATE.selected.size || NB_STATE.focus || /INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || '')) return;
  if (e.key === 'Escape') { NB_STATE.selected.clear(); update(); return; }
  const step = e.shiftKey ? 0.05 : 0.01;
  const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (!d) return;
  e.preventDefault();
  const moves = [...NB_STATE.selected].map((id) => nbNote(id)).filter(Boolean).map((n) => {
    n.x = clamp((n.x || 0) + d[0], 0, 0.92); n.y = clamp((n.y || 0) + d[1], 0, 0.75); n.fresh = false;
    return { id: n.id, x: n.x, y: n.y, z: n.z || 0 };
  });
  nbSend('place', { moves });
  update();
});

// Notes in a list that scrolls, with big arrows when there are more than fit.
function nbGrid(t, body, notes, empty, extra) {
  const grid = h('div.nbGrid');
  grid.append(...[...notes].sort((a, b) => (b.fresh ? 1 : 0) - (a.fresh ? 1 : 0) || (b.created || 0) - (a.created || 0)).map((n) => {
    return nbKeep(n, 'grid', t, (card) => card.addEventListener('click', (e) => { if (!e.target.closest('button')) nbEdit(t, n.id, false); }));
  }));
  if (!notes.length) grid.append(h('div.nbHint', null, h('span', null, empty)));
  const wrap = h('div.nbScroll', null, grid, nbArrows(grid));
  if (extra) body.replaceChildren(extra, wrap); else body.replaceChildren(wrap);
}

// Big up and down triangles beside a list that scrolls, shown only when it does.
function nbArrows(list) {
  const up = h('button.nbArrow', { 'aria-label': 'Scroll up', onclick: () => list.scrollBy({ top: -list.clientHeight * 0.8, behavior: 'smooth' }) }, '▲');
  const down = h('button.nbArrow', { 'aria-label': 'Scroll down', onclick: () => list.scrollBy({ top: list.clientHeight * 0.8, behavior: 'smooth' }) }, '▼');
  const box = h('div.nbArrows', null, up, down);
  const check = () => {
    const more = list.scrollHeight > list.clientHeight + 2;
    box.hidden = !more;
    up.disabled = list.scrollTop <= 0;
    down.disabled = list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
  };
  list.addEventListener('scroll', check);
  requestAnimationFrame(check);
  setTimeout(check, 300);
  return box;
}

/* ---------- Stacks ---------- */

function nbStacks(t, body, doc) {
  const current = doc.stacks.includes(NB_STATE.stack[t.id]) ? NB_STATE.stack[t.id] : doc.stacks[0];
  NB_STATE.stack[t.id] = current;
  const list = h('div.nbStackList');
  for (const s of doc.stacks) {
    const n = doc.notes.filter((x) => (x.stack || 'HOME') === s).length;
    const custom = doc.custom.includes(s);
    const row = h('button.nbStack' + (s === current ? '.on' : ''), { onclick: () => { if (row.classList.contains('open')) { row.classList.remove('open'); return; } NB_STATE.stack[t.id] = s; update(); } },
      h('span', null, s), h('b.nbBadge', null, n));
    if (!custom) { list.append(row); continue; }
    // A stack you made: swipe it left to show Delete, which asks once more.
    const del = h('button.nbDelete', { onclick: () => nbConfirm('Delete the ' + s + ' stack?', n ? 'Its ' + n + (n === 1 ? ' note moves' : ' notes move') + ' to HOME.' : 'It has no notes.', 'Delete', () => {
      const d = nbDoc();
      d.custom = d.custom.filter((x) => x !== s); d.stacks = d.stacks.filter((x) => x !== s);
      d.notes.forEach((x) => { if (x.stack === s) x.stack = 'HOME'; });
      nbSend('removeStack', { name: s });
      update();
    }) }, icon('trash'), h('span', null, 'Delete'));
    const holder = h('div.nbSwipe.noSwipe', null, del, row);
    let from = null;
    row.addEventListener('pointerdown', (e) => { from = { x: e.clientX, y: e.clientY, open: row.classList.contains('open') }; });
    row.addEventListener('pointermove', (e) => {
      if (!from) return;
      const dx = e.clientX - from.x;
      if (Math.abs(dx) > 30 && Math.abs(dx) > Math.abs(e.clientY - from.y)) { row.classList.toggle('open', dx < 0); from.swiped = true; }
    });
    row.addEventListener('pointerup', () => { if (from && from.swiped) setTimeout(() => { from = null; }, 0); });
    row.addEventListener('click', (e) => { if (from && from.swiped) { e.stopImmediatePropagation(); from = null; } }, true);
    list.append(holder);
  }
  const name = h('input.nbStackName', { type: 'text', maxLength: 24, placeholder: 'New stack name', onkeydown: (e) => { if (e.key === 'Enter') addStack(); } });
  const addStack = async () => {
    const v = name.value.trim().toUpperCase();
    if (!v) { name.focus(); return; }
    const r = await nbSend('addStack', { name: v });
    if (r) { NB_STATE.stack[t.id] = v; name.value = ''; toast(v + ' stack made.'); }
  };
  const manager = h('div.nbManager.noSwipe', null,
    h('div.nbManagerHead', null, h('b', null, 'Stacks'), h('span.sub', null, doc.stacks.length + ' stacks')),
    h('div.nbScroll.nbStackScroll', null, list, nbArrows(list)),
    h('div.nbStackAdd', null, name, h('button.nbRound', { 'aria-label': 'Add the stack', onclick: addStack }, icon('add'))));
  const notes = doc.notes.filter((x) => (x.stack || 'HOME') === current);
  nbGrid(t, body, notes, 'No notes in ' + current + ' yet. New note adds one here.', manager);
  body.classList.add('nbWithStacks');
  body.lastChild.classList.add('nbStackNotes');
}

function nbConfirm(title, text, yes, then) {
  const layer = h('div.nbFocus.noSwipe');
  const close = () => layer.remove();
  layer.append(h('div.nbShade', { onclick: close }), h('div.nbConfirm', null, h('b', null, title), h('p', null, text),
    h('div.nbButtons', null, h('button.nbBig.danger', { onclick: () => { close(); then(); } }, yes), h('button.nbBig.quiet', { onclick: close }, 'Cancel'))));
  $('stage').append(layer);
}

/* ---------- Writing a note: it comes forward, large, and the rest fades back ---------- */

function nbCreate(t) {
  const doc = nbDoc(), v = NB_STATE.view[t.id] || 'all';
  const n = { id: newId(), text: '', color: 'yellow', size: 'medium', stack: v === 'stacks' ? NB_STATE.stack[t.id] || 'HOME' : 'HOME', todo: false, items: [],
    x: 0.03 + (doc.notes.length % 9) * 0.035, y: 0.04 + (doc.notes.length % 4) * 0.07, z: nbTopZ(), pinned: v === 'pinned', alarm: 0, created: Date.now(), fresh: true };
  nbEdit(t, n, true);
}

// id: a note's id, or a new note itself. alarms: open straight on the alert choices.
// own: another tile's words written here instead (extras.js): { title, note, save(n), copy(n), list }. It has no colour,
// stack, pin or bin; a list keeps its tasks and its alert.
function nbEdit(t, id, isNew, alarms, own) {
  const n = JSON.parse(JSON.stringify(own ? own.note : isNew ? id : nbNote(id) || {}));
  if (!n.id) return;
  // A checklist's reminder is a note of its own: how often it comes back is kept there.
  if (own && own.list) { const kept = nbNote(n.id); if (kept && kept.repeat) Object.assign(n, { repeat: kept.repeat, repeatFrom: kept.repeatFrom }); }
  if (NB_STATE.focus) NB_STATE.focus.remove();
  let was = JSON.parse(JSON.stringify(n));
  const left = nbDrafts()[n.id];
  if (left && nbWords(left.n) !== nbWords(n)) {
    // What they were written over goes with them, so a change made elsewhere since is seen when this is closed.
    if (own) { Object.assign(n, { text: left.n.text, items: left.n.items }); was = { ...was, text: left.was.text, items: left.was.items }; }
    else {
      const on = nbMerge(left.n, left.was || {}, n) || (was = left.was || {}, left.n);
      for (const k of Object.keys(n)) delete n[k];
      Object.assign(n, JSON.parse(JSON.stringify(on)));
    }
    toast('The words you had not saved are back.');
  }
  NB_STATE.writing = n.id;
  const layer = h('div.nbFocus.noSwipe');
  layer.style.setProperty('--nbAccent', nbAccent());
  layer.style.setProperty('--nbInk', inkOn(nbAccent()));
  NB_STATE.focus = layer;
  let deleting = false;

  const paper = h('div.nbEditor');
  let over = false;
  const keep = () => { if (!over && NB_STATE.focus === layer && nbWords(n) !== nbWords(was)) nbDraft(n.id, { n, was, own: !!own }); };
  for (const on of ['input', 'keyup']) paper.addEventListener(on, keep);
  paper.addEventListener('click', () => setTimeout(keep));
  const text = h('textarea.nbText', { placeholder: 'Write your note here...', oninput: () => { n.text = text.value; } });
  text.value = n.text || '';
  const tasks = h('div.nbTasks');
  const taskWrap = h('div.nbScroll.nbTaskScroll', null, tasks, nbArrows(tasks));
  const alarmPanel = h('div.nbAlarm');

  const grow = (area) => { area.style.height = 'auto'; area.style.height = area.scrollHeight + 'px'; };
  const drawTasks = (focusAt, end) => {
    if (!n.items.length) n.items.push({ t: '', done: false });
    tasks.replaceChildren(...n.items.map((item, i) => {
      const area = h('textarea.nbTaskText', { rows: 1, placeholder: i === 0 ? 'First task' : 'Next task', value: item.t,
        oninput: () => { item.t = area.value.replace(/\n/g, ' '); grow(area); progress(); },
        onkeydown: (e) => {
          if (e.key === 'Enter') { e.preventDefault(); n.items.splice(i + 1, 0, { t: '', done: false }); drawTasks(i + 1); }
          else if (e.key === 'Backspace' && !area.value && n.items.length > 1) { e.preventDefault(); n.items.splice(i, 1); drawTasks(Math.max(0, i - 1), true); }
          else if (e.key === 'ArrowUp' && i > 0 && area.selectionStart === 0) { e.preventDefault(); drawTasks(i - 1, true); }
          else if (e.key === 'ArrowDown' && i < n.items.length - 1 && area.selectionEnd === area.value.length) { e.preventDefault(); drawTasks(i + 1); }
        } });
      const tick = h('button.nbTick' + (item.done ? '.on' : ''), { 'aria-label': 'Done', onclick: () => { item.done = !item.done; drawTasks(); } });
      requestAnimationFrame(() => grow(area));
      const move = (by) => () => { n.items.splice(i, 1); n.items.splice(i + by, 0, item); drawTasks(); };
      return h('div.nbTask' + (item.done ? '.done' : ''), null, tick, area,
        h('button.nbTaskTool', { 'aria-label': 'Move up', disabled: !i, onclick: move(-1) }, '\u25b2'), h('button.nbTaskTool', { 'aria-label': 'Move down', disabled: i === n.items.length - 1, onclick: move(1) }, '\u25bc'),
        h('button.nbTaskTool', { 'aria-label': 'Remove this line', onclick: () => { n.items.splice(i, 1); drawTasks(); } }, icon('close')));
    }), h('button.nbAddTask', { onclick: () => { n.items.push({ t: '', done: false }); drawTasks(n.items.length - 1); } }, icon('add'), h('span', null, 'Add a task')));
    progress();
    if (focusAt !== undefined) requestAnimationFrame(() => {
      const area = tasks.querySelectorAll('.nbTaskText')[focusAt];
      if (!area) return;
      area.focus();
      const at = end ? area.value.length : 0;
      area.setSelectionRange(at, at);
      area.scrollIntoView({ block: 'nearest' });
    });
  };
  const prog = h('span.nbProgress');
  const progress = () => {
    if (!n.items) { prog.hidden = true; return; }
    const total = n.items.filter((i) => i.t.trim()).length, done = n.items.filter((i) => i.done && i.t.trim()).length;
    prog.replaceChildren(h('i', null, h('s', { style: { width: (total ? done / total * 100 : 0) + '%' } })), h('b', null, done + '/' + total));
    prog.hidden = !n.todo;
  };

  const swatches = NB_COLORS.map(([c, hex, name]) => h('button.nbSwatch', { 'aria-label': name, style: { background: hex }, onclick: () => { n.color = c; look(); } }));
  const sizes = NB_SIZES.map(([s, label]) => h('button.nbSeg', { 'aria-label': 'Text size ' + s, onclick: () => { n.size = s; look(); } }, label));
  const todo = h('button.nbToggle', { onclick: () => {
    if (n.todo) { n.text = n.items.map((i) => i.t).filter(Boolean).join('\n'); text.value = n.text; n.todo = false; }
    else { n.items = nbLines(n.text).map((l) => l.trim()).filter(Boolean).map((l) => ({ t: l, done: false })); n.todo = true; }
    look();
    if (n.todo) drawTasks(n.items.length - 1, true); else text.focus();
  } }, icon('check'), h('span', null, 'To Do'));
  const pin = h('button.nbRound.nbPin', { 'aria-label': 'Pin', onclick: () => { n.pinned = !n.pinned; look(); } }, icon('pin'));
  const bell = h('button.nbRound.nbBell', { 'aria-label': 'Alert', onclick: () => { alarmPanel.hidden = !alarmPanel.hidden; if (!alarmPanel.hidden) drawAlarm(); } }, icon('bell'));
  const trash = h('button.nbRound.nbTrash', { 'aria-label': 'Delete the note', onclick: () => {
    if (isNew) { close(); return; }
    if (!deleting) { deleting = true; trash.classList.add('armed'); toast('Tap the bin again to delete this note.'); setTimeout(() => { deleting = false; trash.classList.remove('armed'); }, 3000); return; }
    const was = nbRemove(n.id); close();
    if (was) undoToast('Note deleted.', () => nbSave(was));
  } }, icon('trash'));
  const stackRow = h('div.nbStackPick.hStrip');
  const drawStacks = () => stackRow.replaceChildren(h('span.sub', null, 'Stack'), ...nbDoc().stacks.map((s) => h('button.nbChip' + ((n.stack || 'HOME') === s ? '.on' : ''), { onclick: () => { n.stack = s; drawStacks(); } }, s)));
  const doneBtn = h('button.nbDone', { onclick: () => finish() }, 'DONE');

  const look = () => {
    paper.style.background = nbPaper(n.color);
    paper.style.setProperty('--nbText', nbFont(n.size) * 1.25 + 'px');
    swatches.forEach((b, i) => b.classList.toggle('on', NB_COLORS[i][0] === (n.color || 'yellow')));
    sizes.forEach((b, i) => b.classList.toggle('on', NB_SIZES[i][0] === (n.size || 'medium')));
    todo.classList.toggle('on', !!n.todo);
    pin.classList.toggle('on', !!n.pinned);
    bell.classList.toggle('armed', nbArmed(n));
    text.hidden = !!n.todo;
    taskWrap.hidden = !n.todo;
    progress();
  };

  // Alerts: in a few minutes, later today, or tomorrow.
  let day = 0; // another day picked, as days from now
  const drawAlarm = () => {
    // "Weekdays" chosen with a time on a Saturday: it starts on the Monday.
    const start = (at) => { const d = new Date(at); if (n.repeat === 'weekdays') while (d.getDay() % 6 === 0) d.setDate(d.getDate() + 1); return d.getTime(); };
    const set = (at) => { n.alarm = start(at); if (n.repeat) n.repeatFrom = n.alarm; else delete n.repeatFrom; look(); alarmPanel.hidden = true; toast('Alert set for ' + nbWhenAll(n) + '.'); };
    const often = (v) => { if (v) n.repeat = v; else delete n.repeat; if (nbArmed(n) && v) n.repeatFrom = n.alarm = start(n.alarm); else delete n.repeatFrom; look(); drawAlarm(); };
    const now = new Date(), hours = [];
    for (let hr = now.getHours() + 1; hr <= 23 && hours.length < 8; hr++) hours.push(hr);
    const at = (dayOffset, hr) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(hr, 0, 0, 0); return d.getTime(); };
    const pad = (hr) => String(hr).padStart(2, '0') + ':00';
    alarmPanel.replaceChildren(
      h('div.nbAlarmHead', null, icon('bell'), h('b', null, nbArmed(n) ? 'Alert set for ' + nbWhenAll(n) : 'Remind me'),
        nbArmed(n) ? h('button.nbPill.danger', { onclick: () => { n.alarm = 0; delete n.repeat; delete n.repeatFrom; look(); drawAlarm(); toast('Alert cancelled.'); } }, 'Cancel alert') : null,
        h('button.nbRound', { 'aria-label': 'Close', onclick: () => { alarmPanel.hidden = true; } }, icon('close'))),
      h('span.nbGroup', null, 'How often'), h('div.nbPills', null, NB_REPEATS.map(([v, name]) => h('button.nbPill' + ((n.repeat || '') === v ? '.on' : ''), { onclick: () => often(v) }, name))),
      h('span.nbGroup', null, 'In'), h('div.nbPills', null, [5, 10, 15, 30, 45, 60, 90].map((m) => h('button.nbPill', { onclick: () => set(Date.now() + m * 60000) }, m < 60 ? m + ' min' : m === 60 ? '1 hour' : '1½ hours'))),
      ...(hours.length ? [h('span.nbGroup', null, 'Today'), h('div.nbPills', null, hours.map((hr) => h('button.nbPill', { onclick: () => set(at(0, hr)) }, pad(hr))))] : []),
      h('span.nbGroup', null, 'Tomorrow'), h('div.nbPills', null, [7, 8, 9, 10, 12, 15, 18, 20].map((hr) => h('button.nbPill', { onclick: () => set(at(1, hr)) }, pad(hr)))),
      h('span.nbGroup', null, 'Another day'), h('div.nbPills.nbDays', null, Array.from({ length: 30 }, (_, i) => i + 2).map((d) => h('button.nbPill' + (day === d ? '.on' : ''), { onclick: () => { day = day === d ? 0 : d; const from = alarmPanel.scrollTop, side = alarmPanel.querySelector('.nbDays').scrollLeft; drawAlarm(); alarmPanel.querySelector('.nbDays').scrollLeft = side; alarmPanel.scrollTop = day ? alarmPanel.scrollHeight : from; } },
        new Date(at(d, 12)).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })))),
      day ? h('div.nbPills', null, [7, 8, 9, 10, 12, 15, 17, 18, 19, 20].map((hr) => h('button.nbPill', { onclick: () => set(at(day, hr)) }, pad(hr)))) : '');
  };
  alarmPanel.hidden = !alarms;
  if (alarms) drawAlarm();

  // One panel for the row of tools: which program the note comes up with, or what to focus on.
  const side = h('div.nbAlarm', { hidden: true });
  const sideShow = (what, fill) => { const open = side.hidden || side.dataset.what !== what; side.dataset.what = what; side.hidden = !open; if (open) { alarmPanel.hidden = true; fill(); } };
  const sideHead = (mark, title, sub) => h('div.nbAlarmHead', null, icon(mark), h('b', null, title), sub ? h('span.sub', null, sub) : null, h('button.nbRound', { 'aria-label': 'Close', onclick: () => { side.hidden = true; } }, icon('close')));
  const addWords = (words) => {
    if (n.todo) { n.items = n.items.filter((i) => i.t.trim()); n.items.push(...words.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 200).map((l) => ({ t: l, done: false }))); drawTasks(n.items.length - 1, true); }
    else { const had = text.value.replace(/\s+$/, ''); text.value = n.text = had ? had + (/\n/.test(words) ? '\n' : ' ') + words : words; text.scrollTop = text.scrollHeight; }
    keep(); tools();
  };
  const paste = async () => { const r = await act('notes', 'paste'); if (r && r.text && layer.isConnected) addWords(r.text.replace(/\r\n/g, '\n').trim()); };
  // Hold to speak: the PC's microphone is open only while the finger is down (companion\Notes.cs closes it by itself if this page goes quiet).
  const speakText = h('span', null, 'Hold to speak');
  const speak = h('button.nbChip.nbSpeak', null, icon('mic'), speakText);
  speak.addEventListener('contextmenu', (e) => e.preventDefault());
  speak.addEventListener('pointerdown', (e) => {
    e.stopPropagation(); e.preventDefault(); // held on purpose: not the hold that starts arranging the tiles
    if (speak.classList.contains('on') || e.button > 0) return;
    try { speak.setPointerCapture(e.pointerId); } catch (x) { /* a made-up pointer */ }
    speak.classList.add('on'); setText(speakText, 'One moment...');
    const from = Date.now(), begun = act('notes', 'listen', { step: 'start' });
    let beat = 0, over2 = false;
    begun.then((r) => {
      if (!r) return stop();
      if (over2) return;
      const tick = () => { api('do', { service: 'notes', action: 'listen', args: { step: 'still' } }).catch(() => {}); setText(speakText, 'Listening, ' + Math.round((Date.now() - from) / 1000) + ' s'); if (!layer.isConnected || Date.now() - from > 58000) stop(); };
      beat = setInterval(tick, 1000); tick();
    });
    const stop = async () => {
      if (over2) return;
      over2 = true;
      clearInterval(beat);
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) speak.removeEventListener(ev, stop);
      window.removeEventListener('blur', stop); document.removeEventListener('visibilitychange', hidden);
      if (await begun) {
        setText(speakText, 'Writing it down...');
        const r = await act('notes', 'listen', { step: 'stop' });
        if (r && r.text && layer.isConnected) addWords(r.text);
      }
      speak.classList.remove('on'); setText(speakText, 'Hold to speak');
    };
    const hidden = () => { if (document.hidden) stop(); };
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) speak.addEventListener(ev, stop);
    // The finger's lift never reaches a page that has gone away.
    window.addEventListener('blur', stop); document.addEventListener('visibilitychange', hidden);
  });
  const link = () => ((n.todo ? n.items.map((i) => i.t).join(' ') : n.text || '').match(/https?:\/\/[^\s<>"']+/) || [''])[0].replace(/[).,;:!?]+$/, '');
  const pickApp = () => {
    const found = new Map(nbApps);
    for (const x of nbDoc().notes) if (x.app && !found.has(x.app)) found.set(x.app, x.appName || x.app);
    const pickOne = (app, name) => () => { if (app) { n.app = app; n.appName = name; } else { delete n.app; delete n.appName; } side.hidden = true; tools(); keep(); };
    side.replaceChildren(sideHead('apps', 'Comes up with', ''), h('p.sub', null, 'While that program is in front, a small Sticky notes tile shows this note. A board puts it on top.'),
      h('div.nbPills', null, h('button.nbPill' + (n.app ? '' : '.on'), { onclick: pickOne('') }, 'Nothing'), [...found].reverse().map(([app, name]) => h('button.nbPill' + (n.app === app ? '.on' : ''), { onclick: pickOne(app, name) }, name))),
      found.size ? '' : h('p.sub', null, 'Bring the program to the front on the PC once, and it shows here.'));
  };
  const pickFocus = () => {
    const open = n.todo ? n.items.map((i, k) => [i, k]).filter(([i]) => i.t.trim() && !i.done) : [];
    let item = open.length ? open[0][1] : null, minutes = 25, anc = false, messages = false;
    const buds = typeof budsNow === 'function' && budsNow();
    const chip = (on, words, tap) => h('button.nbPill' + (on ? '.on' : ''), { onclick: () => { tap(); draw(); } }, words);
    const draw = () => side.replaceChildren(sideHead('timer', 'Focus', ''),
      ...(open.length > 1 ? [h('span.nbGroup', null, 'On'), h('div.nbPills', null, open.slice(0, 12).map(([i, k]) => chip(item === k, i.t, () => { item = k; })))] : []),
      h('span.nbGroup', null, 'For'), h('div.nbPills', null, [15, 25, 50].map((m) => chip(minutes === m, m + ' min', () => { minutes = m; }))),
      h('span.nbGroup', null, 'And'),
      h('div.nbPills', null, buds ? chip(anc, 'Buds on noise cancelling', () => { anc = !anc; }) : null, chip(messages, 'Hold messages too', () => { messages = !messages; })),
      h('p.sub', null, 'The task shows large on your Sticky notes tile until the time is up. Other pop-ups wait until then. Calls, the doorbell, reminders, timers and alarms still come through.'),
      h('button.nbDone', { onclick: () => { const task = item === null ? null : n.items[item].t; const kept = finish(); if (!kept) return; nbFocusStart(kept, task, minutes, anc, messages); } }, 'START'));
    draw();
  };
  const toolRow = h('div.nbStackPick.nbToolRow.hStrip');
  const chip = (mark, words, tap, on) => h('button.nbChip' + (on ? '.on' : ''), { onclick: tap }, icon(mark), h('span', null, words));
  const tools = () => {
    const url = link();
    toolRow.replaceChildren(speak, chip('copy', 'Paste from the PC', paste),
      ...(own ? [] : [chip('apps', n.app ? 'Comes up with ' + (n.appName || n.app) : 'Comes up with...', () => sideShow('app', pickApp), !!n.app), chip('timer', 'Focus on this', () => { if (!nbHasWords(n)) return toast('Write something first.'); sideShow('focus', pickFocus); })]),
      ...(url ? [chip('open', 'Open the link on the PC', () => connOpenUrl(url))] : []));
  };
  text.addEventListener('blur', tools);

  const close = (saving) => { over = true; layer.remove(); if (NB_STATE.focus === layer) { NB_STATE.focus = null; NB_STATE.writing = ''; } if (!saving) nbDraft(n.id); };
  const finish = () => {
    if (own) {
      if (nbWords(n) === nbWords(was)) return close(); // nothing changed here: a change made elsewhere stays
      nbDraft(n.id, { n, was, own: true });
      nbOwnBoth(n, was);
      close(true); own.save(n);
      if (own.list && nbArmed(n)) { const kept = nbNote(n.id); if (kept && ((kept.repeat || '') !== (n.repeat || '') || (kept.repeatFrom || 0) !== (n.repeatFrom || 0))) { const next = { ...kept, repeat: n.repeat, repeatFrom: n.repeatFrom }; if (!n.repeat) { delete next.repeat; delete next.repeatFrom; } nbSave(next); } }
      // The layout is written a moment later: the words are let go only after that.
      const wait = () => { if (saveTimer) return setTimeout(wait, 300); if (NB_STATE.writing !== n.id) nbDraft(n.id); };
      setTimeout(wait);
      return;
    }
    if (n.todo) n.items = n.items.filter((i, k) => i.t.trim() || k < n.items.length - 1 || n.items.length === 1).filter((i) => i.t.trim());
    const empty = n.todo ? !n.items.length : !(n.text || '').trim();
    if (isNew && empty) { close(); return false; }
    if (!isNew && nbWords(n) === nbWords(was)) { close(); return n; } // nothing changed here: a change made elsewhere stays
    if (n.alarm && n.alarm < Date.now() - 1000 && !nbArmed(nbNote(n.id) || {})) n.alarm = 0; // a time already gone does not ring
    nbDraft(n.id, { n, was });
    close(true);
    return nbSettle(n, isNew ? {} : was);
  };

  const copy = h('button.nbRound', { 'aria-label': 'Copy to the clipboard on your PC', onclick: () => { const words = own ? own.copy(n) : n.todo ? n.items.map((i) => (i.done ? '[x] ' : '[ ] ') + i.t).join('\r\n') : n.text; if ((words || '').trim()) copyText(words); else toast('There is nothing to copy yet.'); } }, icon('copy'));
  if (own) paper.append(h('div.nbBar', null, h('b.nbOwnTitle', null, own.title), prog, h('span.nbSpacer'), copy, own.list ? bell : null, doneBtn), toolRow, own.list ? taskWrap : text, alarmPanel);
  else paper.append(
    h('div.nbBar', null, h('div.nbSwatches', null, swatches), h('div.nbSegs', null, sizes), todo, prog, h('span.nbSpacer'), copy, pin, bell, trash, doneBtn),
    stackRow, toolRow, text, taskWrap, alarmPanel, side);
  layer.append(h('div.nbShade', { onclick: finish }), paper);
  $('stage').append(layer);
  drawStacks();
  look(); tools();
  if (n.todo) drawTasks(alarms ? undefined : n.items.length - 1, true);
  else if (!alarms) requestAnimationFrame(() => { text.focus(); text.setSelectionRange(text.value.length, text.value.length); });
}

/* ---------- Settings ---------- */

function nbSettings() {
  const s = nbDoc().settings;
  const change = (k, v) => () => { nbDoc().settings[k] = v; nbSend('settings', { [k]: v }); update(); };
  openSheet('Notes settings', async () => [
    { heading: 'Accent colour', note: 'Used for buttons and highlights on the notes board' },
    ...NB_ACCENTS.map(([hex, name]) => ({ title: name, color: hex, active: (s.accent || '#ffb020') === hex, stay: true, choice: 'accent', tap: change('accent', hex) })),
    { heading: 'Reminders', note: 'A soft three-note chime plays on your PC until you dismiss or snooze' },
    { title: 'Chime on', icon: 'bell', active: s.sound !== false, stay: true, choice: 'sound', tap: change('sound', true) },
    { title: 'Silent: show the note only', icon: 'speakerOff', active: s.sound === false, stay: true, choice: 'sound', tap: change('sound', false) }
  ]);
}

/* ---------- Reminders ringing: the notes come to the front, side by side, until dismissed or snoozed ---------- */

let nbRingKey = '';
function checkNoteAlarms() {
  if (inWidget && !slotIsReal()) return;
  nbRestore(); nbSeeApp(); nbFocusCheck();
  if (typeof checkVpn === 'function') checkVpn(); // vpn.js: its pop-ups, on any page
  const d = S.data.notes || {};
  const ids = (d.ringing || []).filter((id) => (d.notes || []).some((n) => n.id === id));
  const key = JSON.stringify(ids.map((id) => (d.notes || []).find((n) => n.id === id)));
  if (key === nbRingKey) return;
  nbRingKey = key;
  let layer = $('nbRinging');
  if (!ids.length) { if (layer) layer.remove(); return; }
  if (!layer) { layer = h('div.nbRinging.noSwipe', { id: 'nbRinging' }); $('stage').append(layer); }
  layer.style.setProperty('--nbAccent', (d.settings && d.settings.accent) || '#ffb020');
  const answer = (id, action, args) => () => {
    const n = (S.data.notes.notes || []).find((x) => x.id === id);
    if (n) n.alarm = action === 'snooze' ? Date.now() + 300000 : 0;
    S.data.notes.ringing = S.data.notes.ringing.filter((x) => x !== id);
    if (action === 'dismiss' && id.startsWith('list-') && !(n && n.repeat)) nbRemove(id); // a checklist's reminder (extras.js) has done its job
    else nbSend(action, { id, ...args });
    checkNoteAlarms();
    update();
  };
  layer.replaceChildren(h('div.nbShade'), h('div.nbRingRow', null, ids.map((id, i) => {
    const n = d.notes.find((x) => x.id === id);
    const card = nbCard(n, 'ring');
    card.style.animationDelay = (i * 0.15) + 's';
    return h('div.nbRingOne', null, h('div.nbRingHead', null, icon('bell'), h('b', null, 'Reminder'), h('span', null, nbWhenAll(n))), card,
      h('div.nbButtons', null, h('button.nbBig', { onclick: answer(id, 'dismiss') }, icon('check'), ' Dismiss'), h('button.nbBig.quiet', { onclick: answer(id, 'snooze', { minutes: 5 }) }, icon('clock'), ' Snooze 5 min')));
  })));
}

CATALOG.push(['Everyday', 'Sticky notes board', 'edit', { type: 'stickies', w: 30, h: 8 }]);

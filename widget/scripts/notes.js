// Sticky notes: a board of paper notes in stacks, with To Do lists and reminders.
// The notes live in the companion (service "notes"), so the panel and the editor share them and reminders ring on the PC.

const NB_COLORS = [['yellow', '#ffe86e', 'Yellow'], ['pink', '#ffb6c9', 'Pink'], ['blue', '#a9d6ff', 'Blue'], ['green', '#bdeea9', 'Green'], ['orange', '#ffc384', 'Orange']];
const NB_SIZES = [['small', 'S', 17], ['medium', 'M', 21], ['large', 'L', 27]];
const NB_ACCENTS = [['#ffb020', 'Amber'], ['#ff6b5e', 'Coral'], ['#4cc2ff', 'Sky'], ['#4ade80', 'Mint'], ['#b18cff', 'Violet'], ['#f5f5f5', 'White']];
const NB_W = 250, NB_H = 220; // a note on the board, in panel pixels
const NB_STATE = { doc: null, minRev: 0, pending: 0, lastRev: 0, view: {}, stack: {}, selected: new Set(), focus: null, arrived: new Set(), cards: new Map() };

// Notes that have not changed keep the card already on screen, so nothing is redrawn when another note changes.
// make(card) runs once, when a card is new: it adds the card's own handlers.
function nbKeep(n, mode, t, make) {
  const key = mode + ':' + (t ? t.id : '') + ':' + n.id;
  const { x, y, z, ...look } = n;
  const sig = JSON.stringify(look);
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

function nbSave(n) {
  const doc = nbDoc(), at = doc.notes.findIndex((x) => x.id === n.id);
  if (at >= 0) doc.notes[at] = n; else doc.notes.push(n);
  nbSend('save', { note: n });
  update();
}

function nbRemove(id) {
  const doc = nbDoc();
  doc.notes = doc.notes.filter((n) => n.id !== id);
  NB_STATE.selected.delete(id);
  nbSend('remove', { id });
  update();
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

/* ---------- A note on the board or in a list ---------- */

// mode: 'board' (dragged around), 'grid' (in a list) or 'ring' (ringing, with its own buttons)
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
  const bell = h('button.nbRound.nbBell' + (nbArmed(n) ? '.armed' : ''), { 'aria-label': nbArmed(n) ? 'Alert set for ' + nbWhen(n.alarm) : 'Set an alert', onclick: (e) => { e.stopPropagation(); nbEdit(t, n.id, false, true); } }, icon('bell'));
  // A new note drops in once; after that it just sits there.
  const arrive = n.fresh && mode === 'board' && !NB_STATE.arrived.has(n.id);
  if (n.fresh) NB_STATE.arrived.add(n.id);
  const card = h('div.nbNote.noSwipe' + (arrive ? '.fresh' : ''), { style: { background: nbPaper(n.color), fontSize: nbFont(n.size) + 'px' } },
    h('div.nbNoteTop', null, pin, h('span.nbTag', null, n.stack || 'HOME'), nbArmed(n) ? h('span.nbWhen', null, nbWhen(n.alarm)) : null, bell),
    body,
    h('div.nbNoteFoot', null,
      n.todo && total ? h('span.nbProgress', null, h('i', null, h('s', { style: { width: (done / total * 100) + '%' } })), h('b', null, done + '/' + total)) : h('span'),
      h('span.nbLines', null, up, down)));
  if (mode === 'ring') { pin.hidden = true; bell.hidden = true; }
  requestAnimationFrame(arrows);
  setTimeout(arrows, 300);
  card.dataset.id = n.id;
  if (arrive) card.addEventListener('animationend', () => card.classList.remove('fresh'), { once: true });
  return card;
}

/* ---------- The board ---------- */

TYPES.stickies = {
  fields: [['label', 'Title', 'text']],
  compact: {
    label: 'Sticky notes', icon: 'edit', when: (s) => s.w < 10 || s.h < 4,
    summary: (d) => { const doc = d.notes || {}; const n = (doc.notes || []).length, a = (doc.notes || []).filter((x) => x.alarm > 0).length; return n + (n === 1 ? ' note' : ' notes') + (a ? ', ' + a + (a === 1 ? ' alert' : ' alerts') + ' set' : ''); }
  },
  build(t, node, spot) {
    node.classList.add('nb');
    const view = () => NB_STATE.view[t.id] || 'all';
    const tab = (id, label, ic) => h('button.nbTab', { onclick: () => { NB_STATE.view[t.id] = id; NB_STATE.selected.clear(); draw(true); } }, icon(ic), h('span', null, label));
    const tabs = { all: tab('all', 'All notes', 'layers'), pinned: tab('pinned', 'Pinned', 'pin'), stacks: tab('stacks', 'Stacks', 'list') };
    const count = h('span.nbCount');
    const add = h('button.nbNew', { onclick: () => nbCreate(t) }, icon('add'), h('span', null, 'New note'));
    const gear = h('button.nbRound.nbGear', { 'aria-label': 'Notes settings', onclick: () => nbSettings() }, icon('settings'));
    const body = h('div.nbBody');
    node.append(h('div.nbTop', null, h('b.nbTitle', null, t.label || 'Notes'), h('div.nbTabs', null, Object.values(tabs)), count, h('span.nbSpacer'), add, gear), body);

    let key = '';
    const draw = (force) => {
      const doc = nbDoc();
      node.style.setProperty('--nbAccent', nbAccent());
      node.style.setProperty('--nbInk', inkOn(nbAccent()));
      const v = view();
      for (const [id, b] of Object.entries(tabs)) b.classList.toggle('on', id === v);
      const k = JSON.stringify([doc.rev, doc.notes, doc.stacks, v, NB_STATE.stack[t.id], [...NB_STATE.selected]]);
      if (!force && (k === key || body.dataset.dragging)) return;
      key = k;
      setText(count, doc.notes.length + (doc.notes.length === 1 ? ' note' : ' notes'));
      const ids = new Set(doc.notes.map((n) => n.id));
      for (const k of NB_STATE.cards.keys()) if (!ids.has(k.split(':').pop())) NB_STATE.cards.delete(k);
      if (v === 'all') nbBoard(t, body, doc);
      else if (v === 'pinned') nbGrid(t, body, doc.notes.filter((n) => n.pinned), 'Pin a note with its round pin button and it shows here.');
      else nbStacks(t, body, doc);
    };
    return () => draw(false);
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
    card.style.zIndex = n.z || 0; // the order on screen comes from z, so cards never need moving in the page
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
function nbEdit(t, id, isNew, alarms) {
  const n = JSON.parse(JSON.stringify(isNew ? id : nbNote(id) || {}));
  if (!n.id) return;
  if (NB_STATE.focus) NB_STATE.focus.remove();
  const layer = h('div.nbFocus.noSwipe');
  layer.style.setProperty('--nbAccent', nbAccent());
  layer.style.setProperty('--nbInk', inkOn(nbAccent()));
  NB_STATE.focus = layer;
  let deleting = false;

  const paper = h('div.nbEditor');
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
      return h('div.nbTask' + (item.done ? '.done' : ''), null, tick, area);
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
    nbRemove(n.id); close();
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
  const drawAlarm = () => {
    const set = (at) => { n.alarm = at; look(); alarmPanel.hidden = true; toast('Alert set for ' + nbWhen(at) + '.'); };
    const now = new Date(), hours = [];
    for (let hr = now.getHours() + 1; hr <= 23 && hours.length < 8; hr++) hours.push(hr);
    const at = (dayOffset, hr) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(hr, 0, 0, 0); return d.getTime(); };
    const pad = (hr) => String(hr).padStart(2, '0') + ':00';
    alarmPanel.replaceChildren(
      h('div.nbAlarmHead', null, icon('bell'), h('b', null, nbArmed(n) ? 'Alert set for ' + nbWhen(n.alarm) : 'Remind me'),
        nbArmed(n) ? h('button.nbPill.danger', { onclick: () => { n.alarm = 0; look(); drawAlarm(); toast('Alert cancelled.'); } }, 'Cancel alert') : null,
        h('button.nbRound', { 'aria-label': 'Close', onclick: () => { alarmPanel.hidden = true; } }, icon('close'))),
      h('span.nbGroup', null, 'In'), h('div.nbPills', null, [5, 10, 15, 30, 45, 60, 90].map((m) => h('button.nbPill', { onclick: () => set(Date.now() + m * 60000) }, m < 60 ? m + ' min' : m === 60 ? '1 hour' : '1½ hours'))),
      ...(hours.length ? [h('span.nbGroup', null, 'Today'), h('div.nbPills', null, hours.map((hr) => h('button.nbPill', { onclick: () => set(at(0, hr)) }, pad(hr))))] : []),
      h('span.nbGroup', null, 'Tomorrow'), h('div.nbPills', null, [7, 8, 9, 10, 12, 15, 18, 20].map((hr) => h('button.nbPill', { onclick: () => set(at(1, hr)) }, pad(hr)))));
  };
  alarmPanel.hidden = !alarms;
  if (alarms) drawAlarm();

  const close = () => { layer.remove(); if (NB_STATE.focus === layer) NB_STATE.focus = null; };
  const finish = () => {
    if (n.todo) n.items = n.items.filter((i, k) => i.t.trim() || k < n.items.length - 1 || n.items.length === 1).filter((i) => i.t.trim());
    const empty = n.todo ? !n.items.length : !(n.text || '').trim();
    if (isNew && empty) { close(); return; }
    if (n.alarm && n.alarm < Date.now() - 1000 && !nbArmed(nbNote(n.id) || {})) n.alarm = 0; // a time already gone does not ring
    nbSave(n);
    close();
  };

  paper.append(
    h('div.nbBar', null, h('div.nbSwatches', null, swatches), h('div.nbSegs', null, sizes), todo, prog, h('span.nbSpacer'), pin, bell, trash, doneBtn),
    stackRow, text, taskWrap, alarmPanel);
  layer.append(h('div.nbShade', { onclick: finish }), paper);
  $('stage').append(layer);
  drawStacks();
  look();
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
    nbSend(action, { id, ...args });
    checkNoteAlarms();
    update();
  };
  layer.replaceChildren(h('div.nbShade'), h('div.nbRingRow', null, ids.map((id, i) => {
    const n = d.notes.find((x) => x.id === id);
    const card = nbCard(n, 'ring');
    card.style.animationDelay = (i * 0.15) + 's';
    return h('div.nbRingOne', null, h('div.nbRingHead', null, icon('bell'), h('b', null, 'Reminder'), h('span', null, nbWhen(n.alarm))), card,
      h('div.nbButtons', null, h('button.nbBig', { onclick: answer(id, 'dismiss') }, icon('check'), ' Dismiss'), h('button.nbBig.quiet', { onclick: answer(id, 'snooze', { minutes: 5 }) }, icon('clock'), ' Snooze 5 min')));
  })));
}

CATALOG.push(['Everyday', 'Sticky notes board', 'edit', { type: 'stickies', w: 30, h: 8 }]);

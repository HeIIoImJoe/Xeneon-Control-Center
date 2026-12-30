// Everyday extras: stopwatch, note, checklist, countdown and world clocks. All work without the internet or any account.

const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; } };
const lines = (text) => (text || '').split('\n').map((l) => l.trim()).filter(Boolean);

// Puts text on the PC's clipboard (companion\Notes.cs). Only ever called from a tap.
const copyText = (text) => act('notes', 'copy', { text }).then((r) => { if (r !== undefined) toast('Copied to the clipboard on your PC.'); });

// The usual message at the bottom, with a button that takes the last step back.
function undoToast(text, undo) {
  toast(text);
  $('toast').append(h('button.pill.toastUndo', { onclick: () => { $('toast').hidden = true; undo(); } }, 'Undo'));
}

// Changes a tile's own settings from the panel (a note's words, a countdown's date). An empty value takes the field away.
function tileSave(t, change) {
  const find = (list) => { for (const x of list || []) { const at = x.id === t.id ? x : find(x.tiles); if (at) return at; } return null; };
  const live = [panel(), ...Object.values(S.config.panels)].reduce((at, p) => at || find(p && p.tiles), null);
  if (!live) { toast('This tile is no longer on the panel.'); return; }
  for (const tile of new Set([live, t])) for (const [k, v] of Object.entries(change)) { if (v === undefined || v === '' || v === false) delete tile[k]; else tile[k] = v; }
  save();
  layout();
}

// A waiting tile's cover (tileWait) whose button does its job here instead of opening the editor.
function waitHere(node, label, fn) {
  const box = node.querySelector(':scope > .tileWait'), button = box && box.querySelector('.connSetup');
  if (!button || box.here) return;
  box.here = true;
  button.replaceChildren(icon('edit'), label);
  box.addEventListener('click', (e) => { if (S.editing) return; e.stopPropagation(); e.preventDefault(); fn(); }, true);
}

/* ---------- Stopwatch with laps ---------- */

// Every stopwatch on show, by tile id: a start, lap or pause made on one copy, or in another window, redraws the others.
const stopwatches = new Set();
const stopwatchNews = (key) => { for (const x of stopwatches) if (x.gone()) stopwatches.delete(x); else if (key === null || x.key === key) x.draw(); };
addEventListener('storage', (e) => { if (e.key === null || e.key.startsWith('stopwatch:')) stopwatchNews(e.key); });

TYPES.stopwatch = {
  fields: [['label', 'Title', 'text']],
  build(t, node, spot) {
    const key = 'stopwatch:' + t.id;
    let kept, timer = 0;
    const read = () => (kept = stored(key, { since: 0, before: 0, laps: [] })); // since: when it was started, 0 when paused
    const write = (v) => { localStorage.setItem(key, JSON.stringify(v)); draw(); stopwatchNews(key); };
    const elapsed = (v) => v.before + (v.since ? Date.now() - v.since : 0);
    const show = (ms) => clock(ms / 1000) + '.' + String(Math.floor(ms / 100) % 10);
    const time = h('b'), laps = h('div.laps');
    const go = press('play', 'Start or pause', () => { const v = read(); write(v.since ? { ...v, since: 0, before: elapsed(v) } : { ...v, since: Date.now() }); });
    const lap = press('flag', 'Lap', () => { const v = read(); if (v.since) write({ ...v, laps: [elapsed(v), ...v.laps].slice(0, 50) }); });
    const reset = press('close', 'Reset', () => {
      const was = read();
      write({ since: 0, before: 0, laps: [] });
      // Back as it was: one that was running has kept running meanwhile.
      if (elapsed(was) > 0) undoToast('Stopwatch cleared.', () => write(was));
    });
    const copy = press('copy', 'Copy the laps', () => {
      const v = read();
      copyText([...(t.label ? [t.label] : []), ...v.laps.map((ms, i) => 'Lap ' + (v.laps.length - i) + '\t' + show(ms - (v.laps[i + 1] || 0)) + '\t' + show(ms)).reverse()].join('\r\n'));
    });
    const narrow = spot.w < 3;
    const draw = () => {
      const v = read();
      if (v.since && !timer) timer = setInterval(tick, 100);
      setText(time, show(elapsed(v)));
      setIcon(go.firstChild, v.since ? 'pause' : 'play');
      node.classList.toggle('on', !!v.since);
      // A narrow stopwatch has room for two buttons: Lap while it runs (it only counts then), Reset once it is paused.
      if (narrow) { lap.hidden = !v.since; reset.hidden = !!v.since; }
      copy.hidden = spot.w < 4 || !v.laps.length;
      const shown = spot.h * 2 - 3 > 0 ? v.laps : [];
      if (laps.dataset.key !== v.laps.join()) {
        laps.dataset.key = v.laps.join();
        // The quickest and slowest are named once there are two laps that differ.
        const splits = v.laps.map((ms, i) => ms - (v.laps[i + 1] || 0)), best = Math.min(...splits), worst = Math.max(...splits);
        laps.replaceChildren(...shown.map((ms, i) => {
          const mark = best === worst ? '' : splits[i] === best ? 'best' : splits[i] === worst ? 'worst' : '';
          return h('div' + (mark ? '.' + mark : ''), null, h('span.sub', null, 'Lap ' + (v.laps.length - i)),
            h('span', null, show(splits[i]), mark ? h('i', null, mark === 'best' ? 'Fastest' : 'Slowest') : null), h('span.sub', null, show(ms)));
        }));
        laps.scrollTop = 0; // the newest is at the top
      }
    };
    node.classList.add('timer', 'stopwatch');
    node.append(...(t.label ? [h('span.label', null, t.label)] : []), time, h('div.controls', null, lap, go, reset, copy), laps);
    vScroll(laps);
    // Ticks on its own, ten times a second, only while running. Paused, it does nothing at all.
    const born = Date.now(), gone = () => !node.isConnected && Date.now() - born > 3000;
    const tick = () => {
      if (!kept.since || gone()) { clearInterval(timer); timer = 0; }
      else if (node.isConnected) setText(time, show(elapsed(kept)));
    };
    stopwatchNews(''); // forgets the ones whose page has gone
    stopwatches.add({ key, draw, gone });
    draw();
    return () => {};
  }
};

/* ---------- A note, written in the editor ---------- */

// A tile still missing its own setting shows the shared waiting cover with a Set up button (connections.js).
const waitForSetting = (t, node, text, glyph) => { if (typeof tileWait === 'function') tileWait(t, node, text, glyph); };

TYPES.note = {
  fields: [['label', 'Title', 'text'], ['text', 'Note', 'textarea'], ['size', 'Text size', 'select', () => [['', 'Fit the tile'], ['small', 'Small'], ['large', 'Large']]]],
  build(t, node, spot) {
    const text = h('div.noteText.noSwipe'), edit = () => noteEdit(t);
    // Copy and Edit sit under the words only where the words leave them room; a tap on the words edits them anyway.
    const foot = h('div.noteFoot', { hidden: true }, press('copy', 'Copy the note', () => copyText(t.text || '')), press('edit', 'Edit the note', edit));
    node.classList.add('note', t.size || 'fit');
    node.append(...(t.label ? [h('span.label', null, t.label)] : []), text, foot);
    vScroll(text);
    text.addEventListener('click', () => { if (!S.editing) edit(); });
    let shown = null;
    const draw = () => {
      if (shown === (t.text || '')) return;
      shown = t.text || '';
      const all = lines(shown);
      text.replaceChildren(...all.map((l) => h('p', null, l)));
      waitForSetting(t, node, all.length ? '' : 'Nothing written yet', 'edit');
      if (!all.length) waitHere(node, 'Write', edit);
      requestAnimationFrame(() => { foot.hidden = !all.length || spot.w < 3 || spot.h < 3 || text.lastChild.offsetTop + text.lastChild.offsetHeight - text.firstChild.offsetTop > text.clientHeight - 52; });
    };
    draw();
    return draw;
  }
};

// The sticky notes' editor (notes.js), on this tile's own words.
function noteEdit(t) {
  nbEdit(t, null, false, false, { title: t.label || 'Note', note: { id: t.id, text: t.text || '' }, copy: (n) => n.text, save: (n) => { if (n.text.trim() !== (t.text || '').trim()) tileSave(t, { text: n.text.trim() }); } });
}

/* ---------- Checklist: tap to tick, ticks stay until cleared ---------- */

TYPES.checklist = {
  fields: [['label', 'Title', 'text'], ['items', 'Items, one per line', 'textarea'], ['daily', 'Clear the ticks every morning', 'check']],
  build(t, node, spot) {
    const key = 'checklist:' + t.id;
    const today = () => new Date().toDateString();
    const read = () => { const v = stored(key, { done: [], day: today() }); return t.daily && v.day !== today() ? { done: [], day: today() } : v; };
    const write = (done) => localStorage.setItem(key, JSON.stringify({ done, day: today() }));
    const count = h('span.sub'), list = h('div.checks');
    let shown = '';
    const draw = () => {
      const v = read(), items = lines(t.items);
      shown = JSON.stringify([t.items, v]);
      list.replaceChildren(...items.map((item) => h('button.check' + (v.done.includes(item) ? '.done' : ''), {
        onclick: () => {
          const now = read();
          write(now.done.includes(item) ? now.done.filter((x) => x !== item) : [...now.done, item]);
          draw();
        }
      }, icon(v.done.includes(item) ? 'check' : 'remove'), h('span', null, item))));
      const left = items.filter((i) => !v.done.includes(i)).length;
      setText(count, !items.length ? '' : left ? left + ' to go' : 'All done');
      clear.hidden = !items.length; // nothing to clear
      edit.hidden = !items.length || spot.w < 3;
      waitForSetting(t, node, items.length ? '' : 'No items yet', 'list');
      if (!items.length) waitHere(node, 'Add items', change);
    };
    const change = () => checklistEdit(t, read().done, (done) => { write(done); draw(); });
    node.classList.add('checklist');
    const clear = press('undo', 'Clear the ticks', () => {
      const was = read().done;
      localStorage.removeItem(key); draw();
      if (was.length) undoToast('Ticks cleared.', () => { write(was); draw(); });
    });
    const edit = press('edit', 'Change the list', change);
    node.append(h('div.top', null, h('b', null, t.label || 'Checklist'), count, edit, clear), list);
    vScroll(list);
    draw();
    return () => { if (JSON.stringify([t.items, read()]) !== shown) draw(); };
  }
};

// The list in the sticky notes' editor: one task a line, ticks and all. A reminder is a sticky note of its own that
// rings from the PC, so it works whatever page is showing.
function checklistEdit(t, done, ticked) {
  const id = 'list-' + t.id, old = ((S.data.notes || {}).notes || []).find((n) => n.id === id);
  const alarm = old && old.alarm > 0 ? old.alarm : 0;
  nbEdit(t, null, false, false, {
    title: t.label || 'Checklist', list: true, copy: (n) => n.items.filter((i) => i.t.trim()).map((i) => (i.done ? '[x] ' : '[ ] ') + i.t).join('\r\n'),
    note: { id, todo: true, alarm, items: [...lines(t.items).map((i) => ({ t: i, done: done.includes(i) })), { t: '', done: false }] }, // ends on an empty line, ready to type
    save: (n) => {
      const items = n.items.map((i) => ({ t: i.t.trim(), done: i.done })).filter((i) => i.t);
      ticked([...new Set(items.filter((i) => i.done).map((i) => i.t))]);
      const text = items.map((i) => i.t).join('\n');
      if (text !== lines(t.items).join('\n')) tileSave(t, { items: text });
      if ((n.alarm || 0) === alarm) return;
      if (!n.alarm) return nbRemove(id);
      nbSave({ id, text: 'Checklist: ' + (t.label || items.slice(0, 3).map((i) => i.t).join(', ')), color: 'blue', size: 'medium', stack: 'TO DO', todo: false, items: [],
        x: 0.05, y: 0.05, z: nbTopZ(), pinned: false, alarm: n.alarm, created: Date.now(), fresh: false });
    }
  });
}

/* ---------- Countdown to a date ---------- */

const COUNT_REPEATS = [['', 'Once'], ['day', 'Every day'], ['weekdays', 'Weekdays'], ['week', 'Every week'], ['year', 'Every year']];
const countBase = (t) => (t.when ? new Date(t.when.trim().replace(' ', 'T')) : null);
// The date it counts to now. A weekly or yearly one moves on to the next time once its day is over, a daily one at once.
function countTarget(t, now) {
  const base = countBase(t);
  if (base && !isNaN(base) && ['day', 'weekdays'].includes(t.repeat)) {
    now = now || new Date();
    const d = new Date(base);
    if (d < now) d.setFullYear(now.getFullYear(), now.getMonth(), now.getDate());
    while (d <= now || (t.repeat === 'weekdays' && d.getDay() % 6 === 0)) d.setDate(d.getDate() + 1);
    return d;
  }
  if (!base || isNaN(base) || !['week', 'year'].includes(t.repeat)) return base;
  now = now || new Date();
  const nth = (n) => { const d = new Date(base); if (t.repeat === 'year') d.setFullYear(base.getFullYear() + n); else d.setDate(base.getDate() + 7 * n); return d; };
  let n = Math.max(0, t.repeat === 'year' ? now.getFullYear() - base.getFullYear() - 1 : Math.floor((now - base) / 604800000) - 1);
  while (nth(n) < now && nth(n).toDateString() !== now.toDateString()) n++;
  return nth(n);
}

// Tells you once when a countdown with "Tell me when it arrives" gets there, on the timer's own card (checkTimers in
// tiles.js shows any 'timer:<tile id>' that has run out). It rings only for a time it was still waiting for, so
// switching it on for a date that has gone does nothing.
function checkCountdowns() {
  if (!inWidget || !slotIsReal() || !S.config) return;
  for (const t of tilesOfType('countdown')) {
    const key = 'countdown:' + t.id, armed = Number(localStorage.getItem(key)) || 0, now = Date.now();
    const target = t.alert ? countTarget(t) : null, at = target && !isNaN(target) ? target.getTime() : 0;
    if (at && armed && armed <= now) {
      if (armed === at || t.repeat) localStorage.setItem('timer:' + t.id, JSON.stringify({ end: armed }));
      localStorage.removeItem(key);
    }
    if (at > now) { if (armed !== at) localStorage.setItem(key, at); }
    else if (armed) localStorage.removeItem(key);
  }
}
setInterval(() => { try { checkCountdowns(); } catch (e) { console.error(e); } }, 2000);

// Name, date, time, repeat and alert, all by tapping.
function countdownSheet(t) {
  const pop = popup(t.label || 'Countdown'), old = countTarget(t);
  const at = old && !isNaN(old) ? new Date(old) : new Date(new Date().setHours(new Date().getHours() + 1, 0, 0, 0));
  const v = { repeat: t.repeat || '', alert: !!t.alert };
  let month = new Date(at.getFullYear(), at.getMonth(), 1);
  const two = (n) => String(n).padStart(2, '0');
  const name = h('input.cdName', { type: 'text', maxLength: 60, placeholder: 'What it counts down to', value: t.label || '' });
  const days = h('div.cdMonth'), side = h('div.cdSide');
  const chip = (label, on, tap) => h('button.chip' + (on ? '.on' : ''), { onclick: () => { tap(); draw(); } }, label);
  const draw = () => {
    const first = (month.getDay() + 6) % 7, count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const turn = (n) => () => { month = new Date(month.getFullYear(), month.getMonth() + n, 1); draw(); };
    days.replaceChildren(h('div.cdHead', null, press('previous', 'Month before', turn(-1)), h('b', null, month.toLocaleDateString([], { month: 'long', year: 'numeric' })), press('next', 'Next month', turn(1))),
      h('div.cdGrid', null, ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => h('span.sub', null, d)), Array.from({ length: first }, () => h('span')),
        Array.from({ length: count }, (_, i) => {
          const d = new Date(month.getFullYear(), month.getMonth(), i + 1), is = (x) => x.toDateString() === d.toDateString();
          return h('button' + (is(at) ? '.on' : is(new Date()) ? '.today' : ''), { onclick: () => { at.setFullYear(d.getFullYear(), d.getMonth(), d.getDate()); draw(); } }, i + 1);
        })));
    side.replaceChildren(name, h('b.cdWhen', null, at.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ', ' + two(at.getHours()) + ':' + two(at.getMinutes())),
      h('span.sub', null, 'Hour'), h('div.cdHours', null, Array.from({ length: 24 }, (_, n) => chip(two(n), at.getHours() === n, () => at.setHours(n)))),
      h('span.sub', null, 'Minutes'), h('div.cdRow', null, [0, 15, 30, 45].map((n) => chip(':' + two(n), at.getMinutes() === n, () => at.setMinutes(n)))),
      h('span.sub', null, 'Repeat'), h('div.cdRow', null, COUNT_REPEATS.map(([k, label]) => chip(label, v.repeat === k, () => { v.repeat = k; }))),
      h('div.cdRow', null, h('button.chip' + (v.alert ? '.on' : ''), { 'aria-pressed': v.alert, onclick: () => { v.alert = !v.alert; draw(); } }, icon(v.alert ? 'check' : 'bell'), 'Tell me when it arrives'),
        h('span.spacer'), h('button.pill', { onclick: () => {
          pop.close();
          tileSave(t, { label: name.value.trim(), when: at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate()) + ' ' + two(at.getHours()) + ':' + two(at.getMinutes()), repeat: v.repeat, alert: v.alert });
        } }, 'Save')));
  };
  draw();
  if (pop.node === $('sheet')) pop.node.classList.add('wide');
  pop.body.append(h('div.cdSheet', null, days, side));
}

TYPES.countdown = {
  fields: [['label', 'What it counts down to', 'text'], ['when', 'Date and time, e.g. 2026-12-25 09:00', 'text'],
    ['repeat', 'Repeat', 'select', () => COUNT_REPEATS], ['alert', 'Tell me when it arrives', 'check']],
  build(t, node, spot) {
    const big = h('b'), small = h('span.sub'), rest = h('span.sub.cdRest'), name = h('span.label');
    node.classList.add('clock', 'countdown');
    node.append(name, big, rest, small);
    const open = () => countdownSheet(t);
    node.addEventListener('click', () => { if (!S.editing) open(); });
    let written = '', date = ''; // the date in words, made again only when it changes
    return () => {
      const target = countTarget(t);
      setText(name, t.label || 'Countdown');
      const problem = !target ? 'No date set yet' : isNaN(target) ? 'The date could not be read' : '';
      waitForSetting(t, node, problem, 'calendar');
      if (problem) { waitHere(node, 'Pick a date', open); setText(big, '--'); setText(small, ''); setText(rest, ''); return; }
      const left = target - Date.now(), s = Math.abs(left) / 1000;
      const days = Math.floor(s / 86400), hours = Math.floor(s / 3600) % 24, mins = Math.floor(s / 60) % 60;
      const here = left < 0 && t.repeat; // a repeating one says so for the rest of its day
      setText(big, here ? 'Today' : days >= 2 ? days + ' days' : days === 1 ? '1 day ' + hours + 'h' : hours + 'h ' + String(mins).padStart(2, '0') + 'm');
      // The part the big number leaves out, where there is a line for it.
      setText(rest, spot.h >= 4 && days >= 2 && !here ? 'and ' + hours + ' h ' + String(mins).padStart(2, '0') + ' min' : '');
      if (written !== String(+target)) { written = String(+target); date = target.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'long' }) + ', ' + target.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
      setText(small, (left < 0 ? 'Since ' : 'Until ') + date + (t.repeat && spot.w >= 5 ? ', ' + (COUNT_REPEATS.find(([k]) => k === t.repeat) || ['', ''])[1].toLowerCase() : ''));
      node.classList.toggle('past', left < 0 && !here);
    };
  }
};

/* ---------- World clocks ---------- */

const zoneList = (t) => (lines(t.zones).length ? lines(t.zones) : ['New York = America/New_York', 'Tokyo = Asia/Tokyo', 'Sydney = Australia/Sydney'])
  .map((l) => { const [name, zone] = l.includes('=') ? l.split('=').map((x) => x.trim()) : [l.split('/').pop().replace(/_/g, ' '), l]; return { name, zone }; });

// A place at a moment: its time, the day against here (-1, 0, 1), minutes ahead of here, and whether it is night or
// working hours (9 to 5, Monday to Friday). Null for a time zone that does not exist.
function zoneAt(zone, when, hour12) {
  try {
    const there = new Date(when.toLocaleString('en-US', { timeZone: zone })), here = new Date(when.toLocaleString('en-US'));
    const hour = there.getHours(), week = there.getDay() % 6 !== 0;
    return { time: when.toLocaleTimeString([], { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: !!hour12 }),
      day: Math.sign(new Date(there.toDateString()) - new Date(here.toDateString())), ahead: Math.round((there - here) / 60000),
      part: hour >= 22 || hour < 7 ? 'night' : week && hour >= 9 && hour < 17 ? 'work' : 'day' };
  } catch (e) { return null; }
}
// "5 h behind", or "-5 h" where there is little room.
function zoneAhead(min, short) {
  const n = Math.abs(min), words = [Math.floor(n / 60) ? Math.floor(n / 60) + ' h' : '', n % 60 ? n % 60 + ' min' : ''].filter(Boolean).join(' ');
  return !min ? 'Same time' : short ? (min > 0 ? '+' : '-') + words : words + (min > 0 ? ' ahead' : ' behind');
}

// Find a time: drag through the next 24 hours and every city moves with it.
function zoneSheet(t) {
  const start = Math.floor(Date.now() / 900000) * 900000;
  const pop = popup('Find a time', [h('button.pill.quiet', { onclick: () => { pop.close(); zoneCities(t); } }, 'Cities'), h('button.pill', { onclick: () => copyText(zoneWords(t, new Date(start + slide.value * 900000))) }, 'Copy for a chat')]);
  const zones = [{ name: 'Here', zone: undefined }, ...zoneList(t)].map((z) => ({ ...z, time: h('b'), sub: h('span.sub'), row: null }));
  const title = h('b.zsWhen'), all = h('span.sub.zsAll'), list = h('div.zsRows');
  const slide = h('input.msiRange.zsSlide', { type: 'range', min: 0, max: 96, step: 1, value: 0, 'aria-label': 'Time', oninput: () => draw() });
  const step = (n) => () => { slide.value = Number(slide.value) + n; draw(); };
  for (const z of zones) list.append(z.row = h('div.zsRow', null, h('span.zsName', null, z.name), z.sub, z.time));
  const draw = () => {
    const at = new Date(start + slide.value * 900000);
    slide.style.setProperty('--f', slide.value / 96 * 100 + '%');
    setText(title, Number(slide.value) ? at.toLocaleString([], { weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: !!t.hour12 }) + ' here' : 'Now');
    let work = 0, awake = 0, known = 0;
    for (const z of zones) {
      const v = zoneAt(z.zone, at, t.hour12);
      setText(z.time, v ? v.time : '--');
      setText(z.sub, !v ? 'Unknown time zone' : { night: 'Night', work: 'Working hours', day: 'Awake, outside working hours' }[v.part] + (v.day > 0 ? ', tomorrow' : v.day < 0 ? ', the day before' : ''));
      z.row.dataset.part = v ? v.part : '';
      if (v) { known++; if (v.part === 'work') work++; if (v.part !== 'night') awake++; }
    }
    setText(all, work === known ? 'Working hours everywhere' : awake === known ? 'Nobody is asleep' : 'Night for ' + (known - awake) + ' of ' + known);
  };
  draw();
  pop.body.append(h('div.zsTop', null, press('remove', '15 minutes earlier', step(-1)), h('div', null, title, all), press('add', '15 minutes later', step(1))), slide, list);
}

TYPES.worldclock = {
  fields: [['zones', 'One per line: name = time zone, e.g. New York = America/New_York', 'textarea'], ['hour12', '12-hour clock', 'check']],
  build(t, node, spot) {
    const rows = zoneList(t).map((z) => ({ ...z, sky: icon(''), time: h('span'), mark: h('sup'), day: h('span.sub') }));
    node.classList.add('sensor', 'worldclock');
    node.style.setProperty('--n', rows.length); // the times grow to share the tile's width (pass-a.css)
    const list = h('div.readings', null, rows.map((r) => (r.node = h('div.reading', null, h('span.sub', null, r.sky, r.name), h('b', null, r.time, r.mark), r.day))));
    node.append(list);
    vScroll(list);
    node.addEventListener('click', () => { if (!S.editing) zoneSheet(t); });
    let minute = 0;
    return () => {
      const now = new Date();
      if (minute === (minute = Math.floor(now / 60000))) return; // nothing here changes within a minute
      for (const r of rows) {
        const z = zoneAt(r.zone, now, t.hour12);
        setText(r.time, z ? z.time : '--');
        setText(r.mark, z && z.day ? (z.day > 0 ? '+1' : '-1') : '');
        // Two rows high has room for a few words, taller tiles for the whole line.
        setText(r.day, !z ? 'Unknown time zone' : spot.h < 3 ? zoneAhead(z.ahead, true) : zoneAhead(z.ahead) + (z.day > 0 ? ', tomorrow' : z.day < 0 ? ', yesterday' : ''));
        setIcon(r.sky, z ? (z.part === 'night' ? 'moon' : 'brightness') : '');
        r.node.dataset.part = z ? z.part : '';
      }
    };
  }
};

/* ---------- World clocks: a time to paste in a chat, and cities added by tapping ---------- */

const zoneCity = (zone) => zone.split('/').pop().replace(/_/g, ' ');
// "Tue 15:00 London, 10:00 New York, 00:00 Tokyo (Wed)": the day is named again only where it is another one.
function zoneWords(t, at) {
  const say = (zone, o) => at.toLocaleString('en-GB', { timeZone: zone, ...o }), here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = { hour: t.hour12 ? 'numeric' : '2-digit', minute: '2-digit', hour12: !!t.hour12 }, today = say(undefined, { weekday: 'short' }), seen = new Set([here]);
  const there = zoneList(t).map((z) => {
    if (seen.has(z.zone)) return '';
    seen.add(z.zone);
    try { const day = say(z.zone, { weekday: 'short' }); return say(z.zone, time) + ' ' + z.name + (day === today ? '' : ' (' + day + ')'); } catch (e) { return ''; }
  });
  return [today + ' ' + say(undefined, time) + ' ' + ((zoneList(t).find((z) => z.zone === here) || {}).name || zoneCity(here)), ...there].filter(Boolean).join(', ');
}
// Names people look for that are not in the time zones' own list.
const ZONE_ALSO = { Mumbai: 'Asia/Kolkata', Delhi: 'Asia/Kolkata', Bangalore: 'Asia/Kolkata', Beijing: 'Asia/Shanghai', Osaka: 'Asia/Tokyo', 'Abu Dhabi': 'Asia/Dubai', 'San Francisco': 'America/Los_Angeles', Seattle: 'America/Los_Angeles', 'Las Vegas': 'America/Los_Angeles',
  Washington: 'America/New_York', Boston: 'America/New_York', Miami: 'America/New_York', Atlanta: 'America/New_York', Dallas: 'America/Chicago', Houston: 'America/Chicago', Montreal: 'America/Toronto', 'Rio de Janeiro': 'America/Sao_Paulo', Munich: 'Europe/Berlin',
  Frankfurt: 'Europe/Berlin', Hamburg: 'Europe/Berlin', Barcelona: 'Europe/Madrid', Milan: 'Europe/Rome', Geneva: 'Europe/Zurich', Manchester: 'Europe/London', Edinburgh: 'Europe/London', Cardiff: 'Europe/London', 'Cape Town': 'Africa/Johannesburg', Hawaii: 'Pacific/Honolulu' };
const ZONE_FIRST = ['London', 'New York', 'Los Angeles', 'Chicago', 'Toronto', 'Paris', 'Berlin', 'Madrid', 'Dubai', 'Mumbai', 'Singapore', 'Hong Kong', 'Tokyo', 'Seoul', 'Sydney', 'Auckland', 'Sao Paulo', 'Cape Town'];
let zoneAll = null; // [name, zone], made when first asked for
function zoneFind(text) {
  if (!zoneAll) zoneAll = [...Object.entries(ZONE_ALSO), ...zoneNames().filter((z) => z.includes('/') && !z.startsWith('Etc/')).map((z) => [zoneCity(z), z])];
  const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z ]/g, ''), want = plain(text.trim());
  if (!want) return ZONE_FIRST.map((n) => zoneAll.find((z) => z[0] === n)).filter(Boolean);
  return zoneAll.filter((z) => plain(z[0]).includes(want)).sort((a, b) => plain(b[0]).startsWith(want) - plain(a[0]).startsWith(want) || a[0].localeCompare(b[0])).slice(0, 18);
}
function zoneCities(t) {
  const pop = popup('Cities'), mine = h('div.zcMine'), found = h('div.capShareList');
  const keep = (list) => tileSave(t, { zones: list.map((z) => z.name + ' = ' + z.zone).join('\n') });
  const box = h('input.cdName', { type: 'text', maxLength: 40, placeholder: 'Find a city', 'aria-label': 'Find a city', oninput: () => draw() });
  const draw = () => {
    const list = zoneList(t), now = new Date();
    mine.replaceChildren(...list.map((z, i) => h('button.chip', { 'aria-label': 'Remove ' + z.name, disabled: list.length < 2, onclick: () => { keep(list.filter((x, n) => n !== i)); draw(); undoToast(z.name + ' removed.', () => { keep(list); if (mine.isConnected) draw(); }); } }, z.name, list.length < 2 ? '' : icon('close'))));
    const rows = zoneFind(box.value);
    found.replaceChildren(...(rows.length ? rows.map(([name, zone]) => {
      const v = zoneAt(zone, now, t.hour12), has = list.some((z) => z.name === name && z.zone === zone);
      return h('button.row', { disabled: has, onclick: () => { if (list.length >= 24) { toast('That is as many as fit. Remove one first.'); return; } keep([...list, { name, zone }]); box.value = ''; draw(); } },
        icon(has ? 'check' : 'add'), h('span.rowText', null, h('b', null, name), h('span.sub', null, (v ? v.time + ', ' + zoneAhead(v.ahead).replace('Same', 'same') : '') + (has ? ', on the tile' : ''))));
    }) : [h('p.problem', null, 'No city of that name. Try the biggest city near it.')]));
  };
  draw();
  pop.body.append(h('span.sub', null, 'On the tile. Tap one to remove it.'), mine, box, found);
}

/* ---------- Countdown: steps when it arrives ---------- */

// Lights, sound, voice and scenes only, as for any rule that runs by itself (happens.js autoSteps). Not made up for when the
// panel was closed. Ten seconds before, it says so, with Cancel.
const countArmed = new Map(), countTold = new Map(); // tile id -> the time it waits for; the time it has said something about
const COUNT_ONCE = 90; // seconds: longer than from the first Cancel to the last moment a slow screen still runs them
function countdownSteps() {
  if (!mayAct()) return;
  for (const t of tilesWith(['countdown'], 'done')) {
    if (!t.done.length) continue;
    const target = countTarget(t), at = target && !isNaN(target) ? +target : 0, was = countArmed.get(t.id), now = Date.now();
    if (at > now) countArmed.set(t.id, at); else countArmed.delete(t.id);
    if (at - now > 0 && at - now < 11500 && (countTold.get(t.id) || {}).at !== at) {
      const told = { at };
      countTold.set(t.id, told);
      toast((t.label || 'Countdown') + ': its steps run in 10 seconds');
      $('toast').append(h('button.pill.toastUndo', { onclick: async () => {
        told.off = true;
        // Every screen with this countdown would run them: marked as run on the PC (Windows.cs ActionService), so none does.
        if (await act('actions', 'auto', { rule: 'auto:countdown:' + t.id, cooldown: COUNT_ONCE, steps: [] }) !== undefined) toast('Not this time.');
      } }, 'Cancel'));
      clearTimeout(toast.timer); toast.timer = setTimeout(() => { $('toast').hidden = true; }, at - now); // as long as Cancel works
    }
    const told = countTold.get(t.id) || {};
    if (was && was <= now && now - was < 60000 && !(told.off && told.at === was)) autoSteps('countdown:' + t.id, t.done, COUNT_ONCE);
  }
}
setInterval(() => safely(countdownSteps), 2000);
addTo('countdown', [['done', 'When it arrives, while the panel is open', 'autosteps']], null, []);

/* ---------- Stopwatch: time per job ---------- */

// { day, on: the job running or '', since, sums: { job: ms }, last: { day, sums } }. A new day starts from nothing; the day before stays to copy.
const jobsDay = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
function jobsNow(v, now) {
  v = v && v.sums ? { ...v, sums: { ...v.sums } } : { day: jobsDay(now), on: '', since: 0, sums: {} };
  if (v.day === jobsDay(now)) return v;
  const today = new Date(now).setHours(0, 0, 0, 0), after = new Date(v.day + 'T00:00'); after.setDate(after.getDate() + 1);
  // One left running over midnight is counted to each day it was in.
  if (v.on) v.sums[v.on] = (v.sums[v.on] || 0) + Math.max(0, after - v.since);
  return { day: jobsDay(now), on: v.on, since: v.on ? today : 0, sums: {}, last: Object.keys(v.sums).length ? { day: v.day, sums: v.sums } : v.last };
}
const jobsTotal = (v, job, now) => (v.sums[job] || 0) + (v.on === job ? now - v.since : 0);
const jobsList = (t, v) => [...new Set([...String(t.jobs || '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 12), ...Object.keys(v.sums), ...(v.on ? [v.on] : [])])];
const jobsClock = (ms) => { const m = Math.floor(ms / 60000); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
// With tabs, and the hours in hundredths too, as timesheets ask for them.
const jobsTable = (day, sums) => { const rows = Object.entries(sums).filter(([, ms]) => ms >= 30000), line = (n, ms) => n + '\t' + jobsClock(ms) + '\t' + (ms / 3600000).toFixed(2); return [day + '\tTime\tHours', ...rows.map(([n, ms]) => line(n, ms)), line('Total', rows.reduce((a, [, ms]) => a + ms, 0))].join('\r\n'); };
const jobsShown = new Set(); // every face on show, so a tap on one, or in another window, redraws the others
const jobsNews = (key) => { for (const x of jobsShown) if (x.gone()) jobsShown.delete(x); else if (!key || x.key === key) x.draw(); };
addEventListener('storage', (e) => { if (!e.key || e.key.startsWith('jobs:')) jobsNews(e.key); });

function jobsFace(t, narrow) {
  const key = 'jobs:' + t.id, born = Date.now(), total = h(narrow ? 'b' : 'span.sub'), list = h('div.jobsList'), node = h('div.jobs');
  const read = () => jobsNow(stored(key, null), Date.now()), write = (v) => { localStorage.setItem(key, JSON.stringify(v)); jobsNews(key); };
  const tap = (job) => () => {
    const v = read(), now = Date.now();
    if (v.on) v.sums[v.on] = jobsTotal(v, v.on, now);
    write({ ...v, on: v.on === job ? '' : job, since: v.on === job ? 0 : now });
  };
  const copy = press('copy', 'Copy the day as a table', () => {
    const v = read(), sums = Object.fromEntries(jobsList(t, v).map((j) => [j, jobsTotal(v, j, Date.now())]));
    if (!Object.values(sums).some((ms) => ms >= 30000) && v.last) return copyText(jobsTable(v.last.day, v.last.sums)); // nothing yet today: the day before
    copyText(jobsTable(v.day, sums));
  });
  const clear = press('undo', 'Start the day again', () => { const was = read(); write({ day: was.day, on: '', since: 0, sums: {}, last: was.last }); undoToast('Times cleared.', () => write(was)); });
  let buttons = new Map(), timer = 0, shown = '';
  const draw = () => {
    const v = read(), now = Date.now(), jobs = jobsList(t, v), sums = jobs.map((j) => jobsTotal(v, j, now)), sum = sums.reduce((a, b) => a + b, 0);
    if (shown !== jobs.join('\n')) {
      shown = jobs.join('\n'); buttons = new Map();
      list.replaceChildren(...jobs.map((j) => { const time = h('span'), b = h('button.jobsOne', { onclick: tap(j) }, h('b', null, j), time); buttons.set(j, [b, time]); return b; }));
    }
    jobs.forEach((j, i) => { const [b, time] = buttons.get(j); b.classList.toggle('on', v.on === j); b.setAttribute('aria-pressed', String(v.on === j)); setText(time, jobsClock(sums[i])); });
    setText(total, sum >= 60000 ? jobsClock(sum) + ' today' : v.on ? 'Started' : v.last && !narrow ? 'The last day can still be copied' : narrow ? 'Tap a job' : 'Tap a job to start');
    copy.hidden = sum < 30000 && !v.last; clear.hidden = !sum;
    if (v.on && !timer) timer = setInterval(() => { if (gone()) { clearInterval(timer); timer = 0; } else if (node.isConnected && node.offsetParent !== null) draw(); }, 5000); // it shows minutes
    if (!v.on && timer) { clearInterval(timer); timer = 0; }
  };
  const gone = () => !node.isConnected && Date.now() - born > 3000;
  node.append(h('div.top', null, narrow ? null : h('b', null, t.label || 'Time per job'), total, copy, clear), list);
  vScroll(list);
  jobsNews(''); jobsShown.add({ key, draw, gone });
  draw();
  return node;
}
addTo('stopwatch', [['jobs', 'Time per job instead of laps, such as: Support, Project, Break', 'text']], (t, node, spot) => {
  if (!String(t.jobs || '').trim()) return;
  node.classList.remove('timer', 'stopwatch', 'on');
  node.classList.add('jobsTile');
  if (spot.w >= 3 && spot.h >= 3) { node.replaceChildren(jobsFace(t, spot.w < 5)); return () => {}; }
  // Too small for the list: what is running, and a tap for the rest.
  const what = h('b'), time = h('span'), key = 'jobs:' + t.id, born = Date.now();
  node.replaceChildren(h('button.jobsSmall', { onclick: () => { if (S.editing) return; const pop = popup(t.label || 'Time per job'); pop.body.append(jobsFace(t)); } }, what, time));
  const draw = () => { const now = Date.now(), v = jobsNow(stored(key, null), now); node.classList.toggle('on', !!v.on); setText(what, v.on || t.label || 'Time per job'); setText(time, v.on ? jobsClock(jobsTotal(v, v.on, now)) : 'Tap to start'); };
  jobsShown.add({ key, draw, gone: () => !node.isConnected && Date.now() - born > 3000 });
  return draw;
}, []);

/* ---------- Checklist: items that come back when due ---------- */

// How often is written at the end of the item itself ("Water the plants every 3 days"), so typing it works as well as picking it.
const ROUTINE_ENDS = /\s+every\s+(?:(\d{1,3})\s+)?(day|week|month|year)s?$/i;
function routineOf(line) {
  const m = ROUTINE_ENDS.exec(line);
  return m ? { name: line.slice(0, m.index), n: Math.max(1, Number(m[1]) || 1), unit: m[2].toLowerCase() } : { name: line, n: 0, unit: '' };
}
const routineWords = (r) => (r.n ? 'every ' + (r.n > 1 ? r.n + ' ' : '') + r.unit + (r.n > 1 ? 's' : '') : '');
// The day it is next due after being done, at midnight. A month from the 31st is the last day of a shorter one.
function routineDue(r, done) {
  const d = new Date(done); d.setHours(0, 0, 0, 0);
  if (r.unit === 'day' || r.unit === 'week') { d.setDate(d.getDate() + r.n * (r.unit === 'week' ? 7 : 1)); return d; }
  const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + r.n * (r.unit === 'year' ? 12 : 1));
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d;
}
const daysBetween = (a, b) => Math.round((new Date(b).setHours(0, 0, 0, 0) - new Date(a).setHours(0, 0, 0, 0)) / 86400000);
const routineAgo = (ms, now) => { const days = daysBetween(ms, now); return days < 1 ? 'today' : days === 1 ? 'yesterday' : new Date(ms).toLocaleDateString([], days < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'short', ...(days > 300 ? { year: 'numeric' } : {}) }); };
function routineState(line, done, now) {
  const r = routineOf(line), last = done[r.name];
  if (!r.n) return { ...r, line, ticked: !!last, late: 0, sub: '' };
  const often = routineWords(r).replace('e', 'E'); // sentence case
  if (!last) return { ...r, line, ticked: false, late: 0, sub: often + ', not done yet' };
  const due = routineDue(r, last), late = daysBetween(due, now), was = ', last done ' + routineAgo(last, now);
  return { ...r, line, ticked: late < 0, late: Math.max(0, late), due: +due, sub: (late > 0 ? late + (late === 1 ? ' day late' : ' days late') : late === 0 ? 'Due today' : often) + was };
}
function routineSheet(t, line, read, write) {
  const r = routineOf(line), put = (tail) => () => tileSave(t, { items: lines(t.items).map((l) => (l === line ? r.name + (tail ? ' ' + tail : '') : l)).join('\n') });
  const ago = (days) => () => { const v = read(); v[r.name] = Date.now() - days * 86400000; write(v); };
  return openSheet(r.name, () => [{ heading: 'How often' },
    ...[['every day', 'Every day'], ['every 2 days', 'Every 2 days'], ['every 3 days', 'Every 3 days'], ['every week', 'Every week'], ['every 2 weeks', 'Every 2 weeks'], ['every month', 'Every month'], ['every 3 months', 'Every 3 months'], ['every 6 months', 'Every 6 months'], ['every year', 'Every year'], ['', 'Just once']]
      .map(([tail, title]) => ({ title, icon: tail ? 'repeat' : 'check', active: routineWords(r) === tail, tap: put(tail) })),
    ...(r.n ? [{ heading: 'Last done' }, ...[[0, 'Today'], [1, 'Yesterday'], [2, '2 days ago'], [7, 'A week ago'], [14, '2 weeks ago'], [30, 'A month ago']].map(([d, title]) => ({ title, icon: 'calendar', tap: ago(d) }))] : [])]);
}
addTo('checklist', [['routine', 'Items come back when due, and say when they were last done', 'check']], (t, node, spot) => {
  if (!t.routine) return;
  const key = 'routine:' + t.id, read = () => ({ ...(stored(key, {}) || {}) });
  const count = h('span.sub'), list = h('div.checks'), before = new Map(); // before: the last time, to go back to when a tick is taken off again
  const write = (v) => { localStorage.setItem(key, JSON.stringify(v)); draw(); };
  const flip = (x) => () => {
    const v = read(), had = v[x.name];
    if (x.ticked) { if (before.get(x.name)) v[x.name] = before.get(x.name); else delete v[x.name]; before.delete(x.name); } else { before.set(x.name, had); v[x.name] = Date.now(); }
    write(v);
  };
  const change = () => {
    const v = read(), on = lines(t.items).filter((l) => routineState(l, v, Date.now()).ticked);
    checklistEdit(t, on, (ticked) => { const now = read(); for (const l of ticked) if (!on.includes(l)) now[routineOf(l).name] = Date.now(); for (const l of on) if (!ticked.includes(l)) delete now[routineOf(l).name]; write(now); });
  };
  const edit = press('edit', 'Change the list', change);
  let shown = '';
  const draw = () => {
    const now = Date.now(), v = read(), all = lines(t.items).map((l) => routineState(l, v, now));
    shown = JSON.stringify([t.items, v, new Date(now).toDateString()]);
    const order = (x) => (x.ticked ? 1e6 + (x.due || 1e13) / 1e9 : -x.late); // the latest first, then due, then done: the soonest to come back first
    list.replaceChildren(...all.sort((a, b) => order(a) - order(b)).map((x) => h('div.routine', null,
      h('button.check' + (x.ticked ? '.done' : '') + (x.late ? '.late' : ''), { 'aria-pressed': String(x.ticked), onclick: flip(x) }, icon(x.ticked ? 'check' : 'remove'), h('span.routineText', null, h('span.routineName', null, x.name), x.sub ? h('span.sub', null, x.sub) : null)),
      spot.w >= 4 ? press('repeat', 'How often: ' + x.name, () => routineSheet(t, x.line, read, write)) : null)));
    const due = all.filter((x) => !x.ticked).length;
    setText(count, !all.length ? '' : due ? due + ' to go' : 'All done');
    edit.hidden = !all.length || spot.w < 3;
    waitForSetting(t, node, all.length ? '' : 'No items yet', 'list');
    if (!all.length) waitHere(node, 'Add items', change);
  };
  node.replaceChildren(h('div.top', null, h('b', null, t.label || 'Routines'), count, edit), list);
  vScroll(list);
  draw();
  return () => { if (JSON.stringify([t.items, read(), new Date().toDateString()]) !== shown) draw(); }; // and when the day turns
}, []);

for (const k of ['stopwatch', 'countdown', 'worldclock', 'checklist']) TYPES[k].grow = true;

CATALOG.push(
  ['Everyday', 'Stopwatch', 'timer', { type: 'stopwatch', w: 4, h: 4 }],
  ['Everyday', 'Countdown', 'calendar', { type: 'countdown', w: 4, h: 2 }],
  ['Everyday', 'World clocks', 'globe', { type: 'worldclock', w: 6, h: 2 }],
  ['Everyday', 'Note', 'edit', { type: 'note', w: 4, h: 4 }],
  ['Everyday', 'Checklist', 'check', { type: 'checklist', w: 4, h: 4 }]);

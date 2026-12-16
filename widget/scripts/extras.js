// Everyday extras: stopwatch, note, checklist, countdown and world clocks. All work without the internet or any account.

const stored = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; } };
const lines = (text) => (text || '').split('\n').map((l) => l.trim()).filter(Boolean);

/* ---------- Stopwatch with laps ---------- */

TYPES.stopwatch = {
  fields: [['label', 'Title', 'text']],
  build(t, node, spot) {
    const key = 'stopwatch:' + t.id;
    const read = () => stored(key, { since: 0, before: 0, laps: [] }); // since: when it was started, 0 when paused
    const write = (v) => { localStorage.setItem(key, JSON.stringify(v)); draw(); };
    const elapsed = (v) => v.before + (v.since ? Date.now() - v.since : 0);
    const show = (ms) => clock(ms / 1000) + '.' + String(Math.floor(ms / 100) % 10);
    const time = h('b'), laps = h('div.laps');
    const go = press('play', 'Start or pause', () => { const v = read(); write(v.since ? { ...v, since: 0, before: elapsed(v) } : { ...v, since: Date.now() }); });
    const lap = press('flag', 'Lap', () => { const v = read(); if (v.since) write({ ...v, laps: [elapsed(v), ...v.laps].slice(0, 50) }); });
    const reset = press('close', 'Reset', () => write({ since: 0, before: 0, laps: [] }));
    const narrow = spot.w < 3;
    const draw = () => {
      const v = read();
      setText(time, show(elapsed(v)));
      setIcon(go.firstChild, v.since ? 'pause' : 'play');
      node.classList.toggle('on', !!v.since);
      // A narrow stopwatch has room for two buttons: Lap while it runs (it only counts then), Reset once it is paused.
      if (narrow) { lap.hidden = !v.since; reset.hidden = !!v.since; }
      const shown = v.laps.slice(0, Math.max(0, spot.h * 2 - 3));
      if (laps.dataset.key !== v.laps.join()) {
        laps.dataset.key = v.laps.join();
        laps.replaceChildren(...shown.map((ms, i) => {
          const split = ms - (v.laps[i + 1] || 0);
          return h('div', null, h('span.sub', null, 'Lap ' + (v.laps.length - i)), h('span', null, show(split)), h('span.sub', null, show(ms)));
        }));
      }
    };
    node.classList.add('timer', 'stopwatch');
    node.append(...(t.label ? [h('span.label', null, t.label)] : []), time, h('div.controls', null, lap, go, reset), laps);
    // Ticks on its own, ten times a second, only while running.
    const born = Date.now();
    const timer = setInterval(() => { if (!node.isConnected) { if (Date.now() - born > 3000) clearInterval(timer); return; } if (read().since) draw(); }, 100);
    draw();
    return draw;
  }
};

/* ---------- A note, written in the editor ---------- */

// A tile still missing its own setting shows the shared waiting cover with a Set up button (connections.js).
const waitForSetting = (t, node, text, glyph) => { if (typeof tileWait === 'function') tileWait(t, node, text, glyph); };

TYPES.note = {
  fields: [['label', 'Title', 'text'], ['text', 'Note', 'textarea'], ['size', 'Text size', 'select', () => [['', 'Fit the tile'], ['small', 'Small'], ['large', 'Large']]]],
  build(t, node) {
    node.classList.add('note', t.size || 'fit');
    node.append(...(t.label ? [h('span.label', null, t.label)] : []),
      h('div.noteText', null, ...lines(t.text).map((l) => h('p', null, l))));
    if (!lines(t.text).length) waitForSetting(t, node, 'Nothing written yet', 'edit');
  }
};

/* ---------- Checklist: tap to tick, ticks stay until cleared ---------- */

TYPES.checklist = {
  fields: [['label', 'Title', 'text'], ['items', 'Items, one per line', 'textarea'], ['daily', 'Clear the ticks every morning', 'check']],
  build(t, node) {
    const key = 'checklist:' + t.id;
    const today = () => new Date().toDateString();
    const read = () => { const v = stored(key, { done: [], day: today() }); return t.daily && v.day !== today() ? { done: [], day: today() } : v; };
    const items = lines(t.items);
    const count = h('span.sub'), list = h('div.checks');
    const draw = () => {
      const v = read();
      list.replaceChildren(...items.map((item) => h('button.check' + (v.done.includes(item) ? '.done' : ''), {
        onclick: () => {
          const now = read();
          const done = now.done.includes(item) ? now.done.filter((x) => x !== item) : [...now.done, item];
          localStorage.setItem(key, JSON.stringify({ done, day: today() }));
          draw();
        }
      }, icon(v.done.includes(item) ? 'check' : 'remove'), h('span', null, item))));
      const left = items.filter((i) => !v.done.includes(i)).length;
      setText(count, !items.length ? '' : left ? left + ' to go' : 'All done');
    };
    node.classList.add('checklist');
    const clear = press('undo', 'Clear the ticks', () => { localStorage.removeItem(key); draw(); });
    clear.hidden = !items.length; // nothing to clear
    node.append(h('div.top', null, h('b', null, t.label || 'Checklist'), count, clear), list);
    if (!items.length) waitForSetting(t, node, 'No items yet', 'list');
    draw();
    return () => { if (t.daily && stored(key, {}).day !== today()) draw(); };
  }
};

/* ---------- Countdown to a date ---------- */

TYPES.countdown = {
  fields: [['label', 'What it counts down to', 'text'], ['when', 'Date and time, e.g. 2026-12-25 09:00', 'text']],
  build(t, node) {
    const big = h('b'), small = h('span.sub'), name = h('span.label', null, t.label || 'Countdown');
    node.classList.add('clock', 'countdown');
    node.append(name, big, small);
    const target = t.when ? new Date(t.when.trim().replace(' ', 'T')) : null;
    if (!target || isNaN(target)) waitForSetting(t, node, !target ? 'No date set yet' : 'The date could not be read', 'calendar');
    return () => {
      if (!target || isNaN(target)) { setText(big, '--'); setText(small, ''); return; }
      const left = target - Date.now(), s = Math.abs(left) / 1000;
      const days = Math.floor(s / 86400), hours = Math.floor(s / 3600) % 24, mins = Math.floor(s / 60) % 60;
      setText(big, days >= 2 ? days + ' days' : days === 1 ? '1 day ' + hours + 'h' : hours + 'h ' + String(mins).padStart(2, '0') + 'm');
      setText(small, (left < 0 ? 'Since ' : 'Until ') + target.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'long' }) + ', ' + target.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      node.classList.toggle('past', left < 0);
    };
  }
};

/* ---------- World clocks ---------- */

TYPES.worldclock = {
  fields: [['zones', 'One per line: name = time zone, e.g. New York = America/New_York', 'textarea'], ['hour12', '12-hour clock', 'check']],
  build(t, node) {
    const zones = (lines(t.zones).length ? lines(t.zones) : ['New York = America/New_York', 'Tokyo = Asia/Tokyo', 'Sydney = Australia/Sydney'])
      .map((l) => { const [name, zone] = l.includes('=') ? l.split('=').map((x) => x.trim()) : [l.split('/').pop().replace(/_/g, ' '), l]; return { name, zone }; });
    const rows = zones.map((z) => ({ ...z, time: h('b'), day: h('span.sub') }));
    node.classList.add('sensor', 'worldclock');
    node.style.setProperty('--n', rows.length); // the times grow to share the tile's width (pass-a.css)
    node.append(h('div.readings', null, rows.map((r) => h('div.reading', null, h('span.sub', null, r.name), r.time, r.day))));
    return () => {
      const now = new Date(), here = now.toDateString();
      for (const r of rows) {
        try {
          setText(r.time, now.toLocaleTimeString([], { timeZone: r.zone, hour: '2-digit', minute: '2-digit', hour12: !!t.hour12 }));
          const there = new Date(now.toLocaleString('en-US', { timeZone: r.zone })).toDateString();
          const ahead = new Date(there) - new Date(here);
          setText(r.day, ahead > 0 ? 'Tomorrow' : ahead < 0 ? 'Yesterday' : 'Today');
        } catch (e) { setText(r.time, '--'); setText(r.day, 'Unknown time zone'); }
      }
    };
  }
};

for (const k of ['stopwatch', 'countdown', 'worldclock', 'checklist']) TYPES[k].grow = true;

CATALOG.push(
  ['Everyday', 'Stopwatch', 'timer', { type: 'stopwatch', w: 4, h: 4 }],
  ['Everyday', 'Countdown', 'calendar', { type: 'countdown', w: 4, h: 2 }],
  ['Everyday', 'World clocks', 'globe', { type: 'worldclock', w: 6, h: 2 }],
  ['Everyday', 'Note', 'edit', { type: 'note', w: 4, h: 4 }],
  ['Everyday', 'Checklist', 'check', { type: 'checklist', w: 4, h: 4 }]);

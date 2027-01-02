// "New for your tiles": what the tiles on this panel can do that is not switched on yet. Opened only by the person, from
// the editing toolbar or the Updates page; nothing here runs, reads or shows anything by itself.
// The list is NEW_LIST at the end of this file, one line for each ability:
//   type   the tile's type, or several; key  its setting; on  the value that switches it on (true when left out)
//   choices  [[value, words], ...] when there is more than on and off; onlyIf  { setting: value or [values] } the tile must have
//   minW, maxW, minH, maxH  the sizes where it does something; see  a now and after picture can be drawn, as that fetches nothing
//   costs, needs  said before the switch; where  (no key) where to find something that is not a switch; order  smallest first

// Where the Add list's first name for a type is too long or too narrow as a heading.
const NEW_NAMES = { msi: 'MSI monitor', stickies: 'Sticky notes', clips: 'Recent clips', capbutton: 'Capture buttons', clip: 'Web clip', worldclock: 'World clocks' };
const newIs = (v, want) => (Array.isArray(want) ? want.includes(v) : v === want) || (want === '' && v === undefined);
const newOn = (e) => (e.on === undefined ? true : e.on);
const newId4 = (e) => [].concat(e.type)[0] + ':' + (e.key || e.name);
const newFits = (e, t) => [].concat(e.type).includes(t.type) && (t.w || 0) >= (e.minW || 0) && (t.w || 0) <= (e.maxW || 99) && (t.h || 0) >= (e.minH || 0) && (t.h || 0) <= (e.maxH || 99)
  && Object.entries(e.onlyIf || {}).every(([k, want]) => newIs(t[k], want));
const newSet = (e, t) => (e.choices ? t[e.key] !== undefined && t[e.key] !== '' && t[e.key] !== false : t[e.key] === newOn(e));

// Kept on this screen: the last visit's changes, so they can be undone after a restart, and what was put aside.
const newStore = () => 'cc-new:' + S.panel;
const newKept = () => ({ undo: [], hidden: [], ...stored(newStore(), {}) });
function newKeep(change) { const k = { ...newKept(), ...change }; try { localStorage.setItem(newStore(), JSON.stringify(k)); } catch (e) { /* no storage: only until this page is closed */ } newMemo = k; return k; }
let newMemo = null;

const newTiles = () => ((panel() && panel().tiles) || []).filter((t) => !t.bar);
const newPlace = (t) => {
  const f = t.parent && newTiles().find((x) => x.id === t.parent);
  return f ? 'In the folder ' + (f.label || 'Folder') : 'Page ' + ((t.page || 0) + 1);
};

// What to list: for each kind of tile here, its abilities that fit one of them. Those already on are left out, except the
// ones switched on during this visit (keep), which stay so the same switch turns them off again.
function newFound(keep, list) {
  const groups = new Map(), hidden = new Set(newKept().hidden);
  const tiles = newTiles().sort((a, b) => ((a.page || 0) - (b.page || 0)) || ((a.y || 0) - (b.y || 0)) || ((a.x || 0) - (b.x || 0)));
  for (const e of [...(list || NEW_LIST)].sort((a, b) => (a.order || 9) - (b.order || 9))) {
    const at = tiles.filter((t) => newFits(e, t));
    if (!at.length || (e.key && at.every((t) => newSet(e, t)) && !keep.has(newId4(e)))) continue;
    const type = at[0].type;
    if (!groups.has(type)) groups.set(type, { type, first: tiles.indexOf(at[0]), name: NEW_NAMES[type] || (typeof tileName === 'function' && tileName({ type })) || type, tiles: tiles.filter((t) => t.type === type), rows: [] });
    groups.get(type).rows.push({ e, tiles: at, id: newId4(e), hidden: hidden.has(newId4(e)) });
  }
  return [...groups.values()].sort((a, b) => a.first - b.first);
}
const newCount = () => newFound(new Set()).reduce((n, g) => n + g.rows.filter((r) => !r.hidden).length, 0);

// One setting on some tiles, written once. Remembers what was there for Undo; the first change of a visit starts that list anew.
function newChange(visit, tiles, key, value) {
  const list = visit.started ? (newMemo || newKept()).undo.slice() : [];
  visit.started = true;
  for (const t of tiles) {
    const had = list.find((u) => u.id === t.id && u.key === key), before = t[key] === undefined ? null : t[key];
    if (value === undefined || value === null) delete t[key]; else t[key] = value;
    const after = t[key] === undefined ? null : t[key];
    if (had) had.after = after; else list.push({ id: t.id, type: t.type, key, before, after });
  }
  newKeep({ undo: list.filter((u) => JSON.stringify(u.before) !== JSON.stringify(u.after)) });
  newWrite();
}
// While arranging, a change here is one step of the editor's own Undo as well.
function newWrite() { if (S.editing && typeof commit === 'function') commit(); else { save(); layout(); } }

function newUndo() {
  let back = 0, gone = 0, other = 0;
  for (const u of (newMemo || newKept()).undo) {
    const t = newTiles().find((x) => x.id === u.id);
    if (!t) { gone++; continue; }
    if (JSON.stringify(t[u.key] === undefined ? null : t[u.key]) !== JSON.stringify(u.after)) { other++; continue; }
    if (u.before === null) delete t[u.key]; else t[u.key] = u.before;
    back++;
  }
  newKeep({ undo: [] });
  if (back) newWrite();
  const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);
  toast([back ? many(back, 'change', 'changes') + ' undone.' : 'Nothing was changed back.', other ? many(other, 'setting was', 'settings were') + ' changed somewhere else since, so left as is.' : '',
    gone ? many(gone, 'tile is', 'tiles are') + ' no longer on the panel.' : ''].filter(Boolean).join(' '));
}

function newSwitch(on, label, tap, some) {
  return h('button.newSwitch' + (on ? '.on' : some ? '.some' : ''), { role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label, onclick: (ev) => { ev.stopPropagation(); tap(); } }, h('i'));
}

// list: the tests give their own.
function newSheet(list) {
  const visit = { started: false }, keep = new Set(), more = new Set();
  let open = '', only = '', showHidden = false;
  const side = new Map();
  newMemo = null;
  const at = sheetLayer(true), body = h('div.newBody'), undoBtn = h('button.pill.quiet.newUndo', { onclick: () => { newUndo(); visit.started = false; draw(); } }, icon('undo'), h('span'));
  const line = h('span.sub.newLine'), kinds = h('div.newKinds.hStrip');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'New for your tiles'), line, undoBtn), kinds, body);
  if (typeof vScroll === 'function') vScroll(body);

  const change = (row, tiles, value) => {
    keep.add(row.id);
    newChange(visit, tiles.map((t) => newTiles().find((x) => x.id === t.id)).filter(Boolean), row.e.key, value);
    draw();
  };
  const card = (row) => {
    const { e, tiles, id } = row, on = e.key ? tiles.filter((t) => newSet(e, t)) : [], all = on.length === tiles.length;
    const shown = open === id;
    const flip = () => change(row, tiles, all ? undefined : newOn(e));
    const node = h('div.newCard' + (shown ? '.open' : '') + (on.length ? '.lit' : ''), null, h('div.newRow', { onclick: () => { open = shown ? '' : id; draw(); } },
      h('button.newWords', { 'aria-expanded': shown ? 'true' : 'false', 'aria-label': e.name + '. ' + e.say }, h('b', null, e.name), h('span.sub', null, e.say)),
      e.key ? newSwitch(all, e.name, flip, !!on.length) : h('span.pill.quiet.newHow', null, 'How')));
    if (!shown) return node;
    const more = h('div.newMore', null, h('p.newSay', null, e.say + (e.costs ? ' ' + e.costs : '')));
    if (e.needs) more.append(h('p.newSay', null, h('b', null, 'Needs: '), e.needs));
    if (!e.key && e.where) more.append(h('p.newSay', null, h('b', null, 'Where: '), e.where));
    if (e.choices) more.append(h('div.chips.newChoices', null, e.choices.filter(([v]) => v !== '' && v !== false).map(([v, words]) =>
      h('button' + (tiles.every((t) => t[e.key] === v) ? '.on' : ''), { onclick: () => change(row, tiles, v) }, words))));
    // Several tiles of the kind: a switch for each.
    if (e.key && tiles.length > 1) more.append(...tiles.map((t) => h('div.newEach', null, h('span', null, (t.label || (typeof tileName === 'function' && tileName(t)) || row.e.name) + ', ' + newPlace(t).replace(/^./, (c) => c.toLowerCase()) + ', ' + t.w + ' by ' + t.h),
      newSwitch(newSet(e, t), e.name + ', ' + newPlace(t), () => change(row, [t], newSet(e, t) ? undefined : newOn(e))))));
    if (e.see && e.key && typeof lookPreview === 'function') {
      const t = newTiles().find((x) => x.id === tiles[0].id) || tiles[0], without = { ...t };
      delete without[e.key];
      const value = newSet(e, t) ? t[e.key] : newOn(e);
      more.append(h('div.newSee', null, [['Now', without], ['With it on', { ...t, [e.key]: value }]].map(([words, x]) => h('div', null, h('span.sub', null, newSet(e, t) && words === 'Now' ? 'Without it' : words), lookPreview(x)))));
    }
    more.append(h('div.newFoot', null, h('button.pill.quiet', { onclick: () => {
      const h2 = new Set(newKept().hidden);
      if (row.hidden) h2.delete(id); else h2.add(id);
      newKeep({ hidden: [...h2] }); open = ''; draw();
    } }, icon(row.hidden ? 'undo' : 'close'), h('span', null, row.hidden ? 'Show it again' : 'Not for me'))));
    node.append(more);
    return node;
  };
  const draw = () => {
    const from = body.scrollTop, found = newFound(keep, list), seen = found.map((g) => ({ ...g, rows: g.rows.filter((r) => !r.hidden) })).filter((g) => g.rows.length);
    const away = found.flatMap((g) => g.rows.filter((r) => r.hidden).map((r) => ({ ...r, from: g.name })));
    const left = seen.reduce((n, g) => n + g.rows.filter((r) => !r.e.key || !r.tiles.every((t) => newSet(r.e, t))).length, 0);
    if (only && !seen.some((g) => g.type === only)) only = '';
    setText(line, left ? left + (left === 1 ? ' thing' : ' things') + ' your tiles can do. Nothing changes until you switch something on.' : '');
    const undone = new Set((newMemo || newKept()).undo.map((u) => u.type + u.key)).size;
    undoBtn.hidden = !undone;
    setText(undoBtn.lastChild, (visit.started ? 'Undo my changes (' : 'Undo last time\'s changes (') + undone + ')');
    // With many kinds of tile: a row of names to go straight to one.
    kinds.hidden = seen.length < 4;
    kinds.replaceChildren(...[['', 'All'], ...seen.map((g) => [g.type, g.name])].map(([v, words]) => h('button.pill.quiet' + (only === v ? '.on' : ''), { onclick: () => { only = v; body.scrollTop = 0; draw(); } }, words)));
    // Two columns on a wide screen. A kind stays in the column it was first put in, so nothing jumps when a line opens.
    const cols = body.clientWidth >= 1300 && !only ? [h('div'), h('div')] : [h('div')], tall = [0, 0];
    body.replaceChildren(h('div.newCols' + (cols.length > 1 ? '.two' : ''), null, cols));
    for (const g of seen.filter((g) => !only || g.type === only)) {
      const whole = only || more.has(g.type) || g.rows.length <= 4, rows = whole ? g.rows : g.rows.filter((r, i) => i < 3 || keep.has(r.id) || r.id === open);
      const places = [...new Set(g.tiles.map(newPlace))];
      if (!side.has(g.type)) side.set(g.type, tall[1] < tall[0] ? 1 : 0);
      const col = cols.length > 1 ? side.get(g.type) : 0;
      tall[col] += Math.min(4, g.rows.length) + 1;
      cols[col].append(h('section.newGroup', null, h('div.newHead', null, h('b', null, g.name), h('span.sub', null, (places.length > 2 ? places.length + ' places' : places.join(', ')) + (g.tiles.length > 1 ? ', ' + g.tiles.length + ' tiles' : ''))),
        rows.map(card), rows.length < g.rows.length ? h('button.pill.quiet.newAll', { onclick: () => { more.add(g.type); draw(); } }, (g.rows.length - rows.length) + ' more for this tile') : null));
    }
    if (!seen.length) body.append(h('p.newNone', null, newTiles().length ? 'Your tiles have everything switched on that you wanted. New things appear here after an update.' : 'There are no tiles on this panel yet. Add some, and what they can do shows here.'));
    if (away.length && !only) body.append(h('section.newGroup.newAway', null, h('button.pill.quiet', { 'aria-expanded': showHidden ? 'true' : 'false', onclick: () => { showHidden = !showHidden; draw(); } }, (showHidden ? 'Close hidden' : 'Hidden') + ' (' + away.length + ')'), showHidden ? away.map(card) : null));
    body.scrollTop = from;
  };
  draw();
  return at;
}

/* ---------- The list. Made from the new-*.json files the groups wrote; add a line here for a new ability ---------- */
const NEW_LIST = [
/* list */
  {"type":"calendarNext","key":"joinSteps","name":"Things to do when you join","say":"Tapping Join also runs the steps you pick, and pauses music only if it is playing.","minW":3,"minH":2,"order":1},
  {"type":"calendarNext","key":"overSteps","name":"Meeting over button","say":"Once you have joined, one tap runs your second list of steps and plays on what it paused.","minW":3,"minH":2,"order":2},
  {"type":["calendar","calendarNext","calendarWeek"],"key":"leftPop","name":"Five minutes left","say":"A pop-up five minutes before a meeting ends, when another follows it.","order":3},
  {"type":["calendar","calendarNext","calendarWeek"],"key":"travel","name":"When to leave","say":"Pick one of your pinned trips for a meeting and be told when to leave.","costs":"Looks that trip up once a minute at most, in the 90 minutes before the meeting.","needs":"A pinned trip in a Trip time tile."},
  {"type":["calendar","calendarNext","calendarWeek"],"key":"takeNotes","name":"Notes for a meeting","say":"Tap a meeting to open a sticky note with its title and time."},
  {"type":["calendar","calendarNext","calendarWeek"],"key":"holdPops","name":"Hold pop-ups until it ends","say":"Tap a meeting to hold every pop-up until it is over."},
  {"type":["calendar","calendarWeek"],"key":"freeTimes","name":"Copy my free times","say":"Pick the gaps in your week and copy them as text for a message.","minW":5,"see":true,"order":1},
  {"type":["calendar","calendarNext","calendarWeek"],"name":"More than one calendar","say":"Add up to three more calendars by their private link; each is marked and nothing is written to them.","costs":"Reads each link now and then while a calendar shows.","needs":"The calendar's private iCal link.","where":"The tile's settings, More calendars."},
  {"type":"discord","name":"Someone is in voice","say":"Be told when somebody joins a voice channel you watch.","where":"Tap a voice channel in the channel list, then Tell me when someone joins.","order":1},
  {"type":"discord","key":"later","name":"Answer later","say":"Notifications get a Later button that sets a reminder with only the name in it.","order":2},
  {"type":"discord","key":"focusOne","name":"Hear mostly one person","say":"Tap a person to turn everyone else down, and back with one more tap.","order":3},
  {"type":"discord","key":"callLog","name":"Time in the call","say":"Shows how long you have been in the call, and who joined and left.","see":true},
  {"type":"discord","key":"words","name":"Words to watch for","say":"A pop-up when a pinned chat says one of your words. Type them in the tile's settings."},
  {"type":"whatsapp","key":"later","name":"Answer later","say":"A chat and its pop-up can set a reminder with only the name in it.","order":1},
  {"type":"whatsapp","name":"Replies with the time in them","say":"Write {free} or {drive home} in a quick reply and the real time is filled in and shown to you before it is sent.","needs":"A calendar for {free}, a pinned trip for {drive home}.","where":"The tile's settings, Quick replies.","order":2},
  {"type":["obs","obsbutton"],"key":"goCard","name":"Checklist before going live","say":"Go live first shows the microphone, scene, replay buffer, disk space and Twitch title, each fixable with a tap.","order":1},
  {"type":"obs","key":"marks","name":"Mark this moment","say":"One tap saves the time in your recording, with a word if you like, to copy for editing or chapters.","minW":6,"minH":4,"order":2},
  {"type":"obs","key":"summary","name":"How it went","say":"When a stream or recording ends, a pop-up gives its length, lost frames and speed.","order":3},
  {"type":["obs","obsbutton"],"name":"Break button","say":"One tap shows your break scene, mutes the microphones and counts down; one more brings it all back.","where":"The tile's settings, Break button; or Add, OBS, Break."},
  {"type":"obsbutton","name":"Hold to talk","say":"The microphone is open only while you hold the button, and mutes itself if the panel stops.","where":"Add, OBS, Hold to talk."},
  {"type":"streamschat","key":"keep","name":"Questions to answer","say":"Keep a message from its card until you answer it, and show only messages with a question mark.","see":true,"order":1},
  {"type":"streamschat","key":"newFollows","name":"New followers","say":"A line in your own channel's chat when someone follows.","needs":"A Twitch sign-in with chat tools.","order":2},
  {"type":"streamschat","key":"ads","name":"When the next ad runs","say":"Counts down to your next ad, with a button to put it off by 5 minutes.","costs":"Asks Twitch every 5 minutes while the tile shows.","needs":"Twitch affiliate or partner, and one more permission, asked for from the tile.","order":3},
  {"type":"streamschat","key":"polls","name":"Polls","say":"Start a poll from Mod tools and watch the votes come in.","costs":"Asks Twitch every 5 seconds while a poll runs and shows.","needs":"Twitch affiliate or partner, and one more permission, asked for from the page."},
  {"type":"streamschat","name":"Your ready messages","say":"Up to eight lines of your own as buttons under the chat, each sent by a second tap.","needs":"A sign-in with chat tools.","where":"The tile's settings, Your ready messages."},
  {"type":"streamschat","name":"Title and category","say":"Change your stream's title and category, or tap a pair you saved.","needs":"A Twitch sign-in with chat tools.","where":"Mod tools on your own channel's chat."},
  {"type":"streamschat","name":"Who to raid","say":"Raid lists the people you follow who are live, instead of asking you to type a name.","needs":"A Twitch sign-in with chat tools.","where":"Mod tools on your own channel's chat."},
  {"type":"streamslive","key":"catchUp","name":"Watch the last stream","say":"Offline Twitch channels get a button that plays their last stream and remembers where you stopped. Shows with offline streamers.","costs":"One request to Twitch when tapped.","needs":"A Twitch sign-in.","order":1},
  {"type":"streamsplayer","key":"catchUp","name":"Watch the last stream","say":"While the chosen Twitch channel is offline, a button plays its last stream from where you stopped.","costs":"One request to Twitch when tapped.","needs":"A Twitch sign-in and a chosen channel.","order":1},
  {"type":"stickies","key":"show","on":"note","name":"Show a note, not a count","say":"A small tile shows your newest pinned note, with ticks that work.","minW":3,"maxW":9,"minH":3,"see":true,"order":1},
  {"type":"buds","key":"quick","name":"Noise button on the tile","say":"One tap swaps between noise cancelling and ambient sound.","maxH":2,"see":true,"order":1},
  {"type":"buds","key":"lowPopup","name":"Tell me when an earbud is low","say":"A pop-up at 20%, or the level you set, while a Buds tile is showing.","order":2},
  {"type":"countdown","key":"alert","name":"Tell me when it arrives","say":"A pop-up and a sound when the countdown reaches its time.","order":1},
  {"type":"stickies","name":"Reminders that repeat","say":"A reminder can come back every day, weekday, week or month.","where":"In a note, tap the bell and pick how often.","order":2},
  {"type":"stickies","name":"Focus on one note","say":"Holds other pop-ups for as long as you set, so you can finish one thing.","where":"Open a note, then Focus on this.","order":3},
  {"type":"stickies","name":"Say a note","say":"Hold a button and talk. The microphone is open only while you hold it.","where":"Open a note, then Hold to speak."},
  {"type":"stickies","name":"A note from what you copied","say":"One tap makes a note of the text you copied last.","where":"Open a note, then Paste from the PC."},
  {"type":"stickies","name":"Notes that come up with an app","say":"A note opens by itself when the program you pick is in front.","where":"Open a note, then Comes up with."},
  {"type":"vpn","key":"dropAlert","name":"Tell me if the VPN turns off","say":"A pop-up and a sound when it stops by itself, even in a game.","order":1},
  {"type":"vpn","name":"Pause the VPN","say":"Off for 5, 15 or 60 minutes, then a pop-up asks you to connect again.","where":"The Pause button on the VPN tile, or its list of countries.","order":2},
  {"type":"vpn","name":"Ask when a program opens without it","say":"Names of programs that should not run with the VPN off.","where":"Edit the tile: Ask when these programs open with it off.","order":3},
  {"type":"buds","key":"lasts","name":"About how long they will last","say":"Says \"About 2 h left\" once the level has fallen a little.","see":true,"order":3},
  {"type":"msi","name":"Refresh the panel when I lock","say":"Runs the monitor's own pixel refresh once, two minutes after you next lock the PC.","where":"Tap the monitor tile, then Refresh when I lock.","order":1},
  {"type":"clips","key":"sort","name":"Sort new clips","say":"One at a time: Keep, Star or Bin, with Undo.","minW":5,"order":1},
  {"type":"clips","name":"Join your best clips","say":"Puts your starred clips into one video.","where":"Open all clips, then Your clips.","order":2},
  {"type":"clips","name":"Post a clip to Discord","say":"Sends a clip to a channel you set up once.","needs":"A webhook address from your Discord server","where":"Tap a clip, then Share.","order":3},
  {"type":"clips","name":"Tall clip for a phone","say":"Cuts the middle of the picture to a phone's shape.","where":"Tap a clip, then Share."},
  {"type":"clips","name":"Clear out old clips","say":"Moves old clips you have not starred to the Recycle Bin, as many as it has room for.","where":"Open all clips, then Your clips."},
  {"type":"clip","key":"back","name":"Look back over the last hour","say":"Slide through a picture every 5 minutes, kept only in memory.","costs":"A few megabytes of memory while the tile shows","order":1},
  {"type":"clip","name":"Watch part of a page","say":"Tells you when the part you mark changes, while the tile shows.","where":"Tap the web clip, then Tell me when it changes.","order":2},
  {"type":"countdown","name":"Every day or weekday","say":"The countdown starts again by itself.","where":"Tap the countdown, then Repeat.","order":2},
  {"type":"countdown","name":"Do something when it arrives","say":"Lights, sound, voice or a scene, with ten seconds to cancel, while the panel is open.","where":"Edit the tile: When it arrives.","order":3},
  {"type":"worldclock","name":"Copy a time for a chat","say":"Copies one line with the time in every city.","where":"Tap the clocks, pick a time, then Copy for a chat.","order":1},
  {"type":"worldclock","name":"Add a city by tapping","say":"Search for a city and tap it. No typing time zones.","where":"Tap the clocks, then Cities.","order":2},
  {"type":"stopwatch","name":"Time per job","say":"Tap a job to switch to it. The day copies as a table.","where":"Edit the tile: Time per job.","order":1},
  {"type":"checklist","key":"routine","name":"Routines that come back","say":"Items return when they are due, and say when they were last done.","see":true,"order":1},
  {"type":"calendar","key":"parcels","name":"Show parcels that are due","say":"A parcel due on a clear day is listed with that day's meetings.","needs":"Shop, Amazon or a tracking number in the Parcels tile"},
  {"type":"sports","key":"follow","name":"Match night","say":"When a team you star is playing, this tile becomes their match, then goes back.","costs":"Reads the match every 20 seconds while it is on and the tile is on screen.","needs":"A starred team","see":true,"order":1},
  {"type":"sports","name":"Hide the scores until you have watched","say":"One match or a whole competition stays hidden on the panel, in pop-ups and on the keyboard.","where":"Tap a match, then Hide the score. For a competition, use the tile's options.","order":2},
  {"type":"sports","name":"Rugby, tennis and cricket","say":"Three more sports with live scores, results and what is coming up.","costs":"Live matches are read while the tile is on screen or its alerts are on.","where":"Tick them under Sports in the tile's options, or add them from the Sports group.","order":3},
  {"type":"sports","name":"Tell me before it starts","say":"A pop-up ten minutes before a match you choose.","where":"Tap a match that is coming up, then Remind me.","order":4},
  {"type":"sports","name":"My teams in one list","say":"The next and latest games of every team you star, across all sports.","where":"The tile's options, then My teams.","order":5},
  {"type":"sports","name":"My fantasy team","say":"Your Fantasy Premier League points while the matches are on, and who is still to play.","costs":"Asks the Premier League's site once a minute during matches, only while on screen.","where":"Add tile, Sports, My fantasy team. Type your team number once.","order":6},
  {"type":"itmon","name":"What is wrong here?","say":"One tap checks the name, ping, port and your own internet, then says it in plain words you can copy into a ticket.","where":"Tap a monitor, then What is wrong here?","order":1},
  {"type":["itmon","itstatus"],"name":"Pause alerts while you work on it","say":"Quiet for 30 minutes, 2 hours or until it is back, and it still shows its state.","where":"Tap a monitor or a service, then pick how long.","order":2},
  {"type":"itmon","name":"Watch a domain or a product's support date","say":"Warns you before a domain runs out or security updates stop.","costs":"One question a day for each line.","where":"Add a line to the tile's list, such as domain example.com or support windows-server 2016.","order":3},
  {"type":["itmon","ittools"],"name":"Wake a device","say":"Turns on a PC on your own network, then waits to see it answer.","needs":"Wake on LAN switched on in that PC","where":"IT tools, Find devices, then Save to wake beside it. After that, use Wake a device or tap its monitor.","order":4},
  {"type":"itthreats","key":"patch","name":"Patch Tuesday","say":"One line with how many of this month's Microsoft flaws are already being used, and a tap lists them.","minH":3,"costs":"One question every 6 hours while on screen.","order":1},
  {"type":"parcels","name":"Paste a tracking number","say":"Copy it or the whole email on the PC, then tap Paste. It finds the number and the carrier.","where":"Tap the plus, or the cog on a narrow tile, then Paste.","order":1},
  {"type":"parcels","name":"Send it back by","say":"Keeps a delivered parcel on the tile with its return date, and tells you three days before.","where":"Tap a delivered parcel and pick 14 or 30 days.","order":2},
  {"type":["food","parcels"],"name":"See the door","say":"The pop-up for a delivery gets a button that opens your door camera.","needs":"A camera or doorbell set up here","where":"The tile's settings: pick the camera.","order":3},
  {"type":"food","key":"usual","name":"The usual","say":"With no order on its way, the tile shows the last places you ordered from, one tap to open.","minH":3,"see":true,"order":1},
  {"type":"games","key":"now","name":"Your note while you play","say":"The running game shows where you were up to, and the achievements you pinned.","minH":5,"see":true,"order":1},
  {"type":"games","name":"Pick for me","say":"Three installed games to choose from: one friends are in, one you left, one you never opened.","where":"The search button, then Pick for me.","order":2},
  {"type":"games","name":"What is left to earn","say":"All the achievements you do not have yet, easiest first. Pin up to three.","needs":"The Steam key","where":"Tap a Steam game, then What is left.","order":3},
  {"type":"games","name":"Leaving Game Pass soon","say":"Games about to go get a mark and a row of their own, yours first.","costs":"One small question a day.","where":"The tile's cog, then Leaving Game Pass soon.","order":4},
  {"type":"games","name":"Make room","say":"Your installed games by size, with when you last played them. Removing stays in the game's own app.","where":"The tile's cog, then Make room.","order":5},
  {"type":"loadouts","name":"COD loadouts","say":"The builds most used in Warzone and MW4 now, with every attachment. Star one, or type your own.","costs":"One page from ggranked.com at most every 6 hours while it is on screen.","where":"Add it from Games and controllers.","order":1},
  {"type":"loadouts","key":"onGame","on":"tile","name":"Your loadouts when the game starts","say":"The tile turns to My loadouts while Warzone or MW4 runs.","order":2},
  {"type":"loadouts","key":"alert","name":"Buffed or nerfed","say":"A message when a gun in My loadouts is changed or leaves the top builds.","costs":"One look a day.","order":3},
  {"type":"hass","key":"leftOpen","on":"5","choices":[["5","After 5 minutes"],["10","After 10 minutes"],["30","After 30 minutes"]],"name":"Tell me when it is left open","say":"A pop-up when this door, window or lock has stayed open or unlocked, with one repeat and Not today.","needs":"A door, window or lock in Home Assistant.","order":1},
  {"type":"hass","key":"done","name":"Tell me when it finishes","say":"Says when a washing machine or other appliance is done, and how long it ran.","needs":"A plug that measures power, in Home Assistant.","order":2},
  {"type":"hass","name":"Show a camera with the alert","say":"A motion or door sensor opens the camera you pick on the panel for 20 seconds.","costs":"One camera picture for 20 seconds each time, at most once a minute.","needs":"A sensor in Home Assistant and a camera.","where":"In the sensor tile's settings, Show this camera with it.","order":3},
  {"type":"hass","key":"camKeep","name":"Keep a picture each time","say":"Keeps one picture from each alert on this PC for 7 days, with Delete all.","needs":"A camera chosen for this sensor.","order":4},
  {"type":"hass","key":"camGame","name":"Words only while a game is on","say":"The camera stays closed during a game and the alert shows words only.","needs":"A camera chosen for this sensor.","order":5},
  {"type":"hassroom","key":"house","name":"House check button","say":"One tap shows what is on, open or unlocked in the whole house.","see":true,"order":1},
  {"type":"hassroom","key":"leftOpen","on":"10","choices":[["5","After 5 minutes"],["10","After 10 minutes"],["30","After 30 minutes"]],"name":"Tell me when a door here is left open","say":"Watches every door and window in this room and says which one stayed open.","order":2},
  {"type":"hassroom","name":"Clean this room","say":"Start, pause or send home a robot vacuum from the room it is in.","needs":"A robot vacuum in Home Assistant.","where":"In the room tile's settings, Robot vacuum.","order":3},
  {"type":"cameras","name":"Cameras from Home Assistant","say":"Adds any camera Home Assistant already has, as still pictures without sound.","costs":"One picture every 10 seconds while it shows.","needs":"A camera in Home Assistant.","where":"In the tile's settings, Cameras in Home Assistant.","order":1},
  {"type":["bambu","bambuCam"],"key":"popCool","name":"Tell me when the plate has cooled","say":"A second message after a print, once the bed is down to 30° or the temperature you set.","order":1},
  {"type":["bambu","bambuCam"],"key":"popLow","name":"Tell me when a spool is nearly empty","say":"Names the slot and about how much is left.","needs":"Spools the printer recognises.","order":2},
  {"type":["bambu","bambuCam"],"key":"keepPrints","name":"Keep a list of past prints","say":"Name, time taken, result and a picture of each print, on this PC only.","costs":"Opens the printer's camera once when a print ends.","order":3},
  {"type":["bambu","bambuCam"],"key":"popPhoto","name":"Show the camera when a print ends","say":"The message that a print has ended comes with a live picture of the plate.","costs":"Opens the printer's camera for a few seconds when a print ends.","needs":"The pop-up for a finished or failed print.","order":4},
  {"type":"lights","name":"Turn the lights off later","say":"In 15, 30 or 60 minutes, dimming over the last minute; the tile counts down and one tap cancels.","where":"Tap Scenes on the tile. This PC has to stay on.","order":1},
  {"type":"lights","name":"Save how the lights are now","say":"Keeps every light's brightness, colour or scene under a name and brings it back with one tap.","where":"Tap Scenes on the tile, then Save how it is now.","order":2},
  {"type":"lights","name":"A light during a call","say":"One light turns red for others, or soft white for your face, while a call app uses the microphone.","costs":"A look at which apps use the microphone every few seconds.","where":"In the tile's settings, Light during a call.","order":3},
  {"type":"puffco","key":"swab","on":"1","choices":[["1","1 minute after a session"],["2","2 minutes after"],["3","3 minutes after"],["5","5 minutes after"]],"name":"Remind me to swab it","say":"A pop-up after each session, while the chamber is still warm.","order":1},
  {"type":"puffco","name":"A light that follows the heat","say":"Shows the profile's colour while it heats and green when it is ready, then goes back to how it was.","costs":"About three messages to the light each session.","where":"In the tile's settings, Light that follows the heat.","order":2},
  {"type":"puffcoDabs","name":"Which heat do I like?","say":"Notes the profile and temperature of each session this PC sees, with a thumbs up, on this PC only.","where":"Tap the three dots, then Note each heat.","order":1},
  {"type":"fmmouse","name":"A set-up for each game","say":"Saves keyboard skin, key profile, mouse and lights for a game and offers them when it comes to the front.","where":"Add the Game set-ups button, or tap Game set-ups on the keyboard page.","order":1},
  {"type":"centerpiece","name":"Screen brightness","say":"A slider for the keyboard's own screen, with a choice to dim it while the PC is not used.","where":"On tiles 8 wide and 6 high or more, and at the top of the Skins page. Also a slider tile, a custom button and part of game set-ups.","order":2},
  {"type":"centerpiece","name":"Live key depth","say":"Each key fills up on the board as you press it, several at once, with a line where it counts. The keys are chosen for you too.","where":"Key actuation, then Live depth.","order":3},
  {"type":"centerpiece","name":"Key presets and undo","say":"Typing, Gaming and Fastest starting points, and a button that puts the last key change back.","where":"Key actuation, on the right.","order":4},
  {"type":"centerpiece","name":"SOCD","say":"The same switch and two keys as on XPANEL. Some games do not allow it, and the page says so.","where":"Key actuation, then SOCD.","order":5},
  {"type":"fmmouse","name":"More from the tile","say":"Tap lift-off, Bhop or motion sync to change it. Signal, charging and asleep are shown.","where":"On the mouse tile.","order":6},
  {"type":"fmmouse","name":"Mouse profiles","say":"Rename, add and remove the profiles on the mouse.","where":"Mouse settings, then Profiles.","order":7},
  {"type":"fmmouse","key":"popCharged","on":true,"name":"Fully charged pop-up","say":"Tells you once when the mouse on its cable is full.","order":8},
  {"type":"media","name":"A player of its own","say":"YouTube Music without the Desktop App: browse, search, queue, lyrics and your library, full screen.","onlyIf":{"from":["ytm",""]},"needs":"A Google sign-in, on Google's own page.","where":"Tap the cover, then Use TileDock's own player.","order":0},
  {"type":"discord","name":"Pinned channels on small tiles","say":"One tap joins a voice channel or opens a chat, on every size from 2x2.","maxW":4,"minH":2,"where":"Tap the pin on the tile, or open it, pick a channel, then Pin as a tab.","order":0},
  {"type":"tripTime","name":"Calculate","say":"A fresh driving time when you want one. With Google each trip is otherwise checked once a day.","where":"On each trip. The daily time is in Connections, under Travel.","order":0},
  {"type":"cameras","name":"CCTV recordings","say":"Cameras from an Annke or Hikvision recorder, and any day played back on a timeline.","needs":"A recorder on your home network, and VLC.","where":"In Connections, under Cameras.","order":0},
  {"type":"clips","name":"Your crop is remembered","say":"A trimmed clip opens again as you left it, and clips can play through a speaker of their own.","where":"Tap a clip.","order":0},
  {"type":"lights","name":"A full page for your lights","say":"Every light and room, scenes with their colours, and screen sync for the PC or the TV.","where":"Double-tap the tile.","order":0},
  {"type":"bambu","name":"A full page for your printer","say":"Temperatures, fans, speed, filament and movement on one screen.","needs":"Newer printers only take most controls in LAN only mode with Developer mode on.","where":"Tap the tile.","order":0},
  {"type":"lights","name":"Scenes from other lights","say":"Play a scene saved on one Nanoleaf light on your others. Nothing is saved on them.","needs":"Lights paired over Wi-Fi.","where":"Open the lights page, choose a light or room, then Scenes from other lights.","order":0},
  {"type":"lights","name":"Thread lights without Nanoleaf Desktop","say":"This PC switches Thread bulbs and strips itself, with names, rooms and scenes from the Nanoleaf phone app.","needs":"A Nanoleaf account and a Thread hub on your network. Some lights still need Nanoleaf Desktop.","where":"In Connections, under Nanoleaf.","order":0},
  {"type":"sonar","name":"Prism lighting","say":"Colours, moving colours and ready-made looks on your SteelSeries devices, or have them follow a Nanoleaf light or your screen.","needs":"SteelSeries GG with a Prism device. Following needs a Nanoleaf light connected over Wi-Fi.","where":"Tap the button under a Sonar channel, then Prism lighting.","order":0},
  {"type":"lights","name":"Your own groups of lights","say":"Put any lights together, such as only the ceiling ones, with one switch, brightness, colours and scenes.","where":"Open the lights page, then New group.","order":0},
  {"type":"lights","name":"Fold rooms away","say":"The arrow beside a room hides its lights, and it stays that way.","where":"Open the lights page.","order":0},
  {"type":"lights","name":"Check for Thread lights","say":"Searches again and says which Thread lights answer this PC, and why the others don't.","needs":"A Nanoleaf account signed in under Connections.","where":"Open the lights page, or Connections, under Nanoleaf.","order":0},
  {"type":["sonar","mixer","moments","nvidia","bambu","media","discord","lights"],"name":"Quick menu on every page","say":"One menu with sliders, switches and buttons from the tiles you choose.","where":"Right-click or tap with two fingers anywhere. The pencil changes it.","order":0},
  {"type":["menu","clock","weather"],"name":"Save looks, and switch by day and night","say":"Keep as many looks as you like, switch in a tap, or let sunrise and sunset do it.","where":"In the editor: Look, My looks. Also in rules, buttons and the quick menu.","order":1},
  {"type":["toggle","fader","msi"],"name":"HDR for each monitor","say":"Turn HDR on or off on one screen, without touching the others.","where":"Double-tap a brightness slider, or choose the screen in an HDR switch's settings.","order":2},
  {"type":["bambu","bambuCam","cameras"],"name":"Smoother cameras in full screen","say":"A camera that fills the panel now shows up to 30 pictures a second.","where":"Tap any camera, the printer's too.","order":3},
  {"type":["sonar","fader"],"name":"Mute your mic from the top bar","say":"Sonar, screens, clips, the printer and more have top bar parts now, or add any slider, switch or button.","where":"Edit, Top bar, Add a part.","order":4},
  {"type":"puffco","name":"The lantern can copy a Nanoleaf light","say":"It takes the light's colours, brightness and on or off. It waits during a heat, and your own light comes back after.","needs":"A Nanoleaf light connected over Wi-Fi","where":"The Puffco page, Lights.","order":5},
  {"type":"lights","name":"Prism and the Puffco on the lights page","say":"Switch copying a Nanoleaf light on or off there, or tap one for its own page.","where":"The lights page, on the left.","order":1},
  {"type":"lights","name":"Move a light to another room","say":"It stays where you put it. New rooms and lights still come from Nanoleaf by themselves.","where":"Choose a light, then Move to another room.","order":2},
  {"type":"toggle","name":"A switch for each room or group of lights","say":"Tap for on or off. Hold it to open the lights page on that room.","needs":"Nanoleaf lights","where":"Add a tile, Nanoleaf.","order":3},
  {"type":"webcam","name":"A tile for your Insta360 Link webcam","say":"Move it, zoom, go back to saved positions, and switch tracking or its other AI modes.","needs":"An Insta360 Link webcam","where":"Add a tile, Webcam.","order":1},
  {"type":"webcam","key":"leftAt","on":"60","choices":[["30","After 30 minutes"],["60","After an hour"],["120","After two hours"]],"name":"Tell me when the webcam is left on","say":"A pop-up once it has been on for as many minutes as you choose.","order":2},
  {"type":"weather","key":"soon","name":"Rain in the next two hours","say":"Says when rain starts and stops, to the quarter hour. A tap shows it as bars.","minW":4,"order":1},
  {"type":"weather","key":"rainPop","name":"Tell me shortly before it rains","say":"A pop-up up to 45 minutes ahead, once for each spell.","costs":"Asks for the forecast every 15 minutes on every page, not only while the tile shows.","order":2},
  {"type":"weather","key":"advice","name":"What to take, in one line","say":"Umbrella, strong gusts, cold later or dry for 12 hours.","minW":4,"order":3},
  {"type":"weather","key":"air","name":"Air quality and pollen","say":"Good to extremely poor, with grass or birch pollen when it is up.","minW":4,"minH":3,"costs":"One more request an hour while the tile shows.","order":4},
  {"type":"weather","key":"evening","name":"Show tomorrow from 18:00","say":"In the evening the tile turns to tomorrow, and says so.","order":5},
  {"type":"media","key":"sleep","name":"Sleep timer","say":"Pauses after a time or this song. It gets quieter over the last minute, then your volume goes back.","minW":4,"minH":4,"see":true,"order":1},
  {"type":"media","key":"skip","name":"Back 10 and on 30 seconds","say":"Two buttons beside play, for podcasts and videos.","minW":6,"minH":4,"see":true,"order":2},
  {"type":"media","key":"heard","name":"Keep a list of what played","say":"The last 40 songs, on this screen only. Tap one to copy its name.","minW":4,"minH":4,"order":3},
  {"type":"sonar","key":"balance","name":"Balance the game and voices","say":"One slider under the others: game to one side, voices to the other.","minW":4,"minH":5,"costs":"Asks Sonar every 5 seconds while the tile shows.","needs":"ChatMix switched on in Sonar","order":1},
  {"type":["mixer","winmixer"],"key":"duck","name":"Music down while you are in a call","say":"Players drop to 30% in a Discord, Teams or browser call, then go back. A game with voice chat does not count.","costs":"Looks at which apps use the microphone every 5 seconds.","order":1},
  {"type":["mixer","winmixer"],"name":"Mixes that bring back your speakers","say":"A saved mix can also switch to the speakers it was saved with.","where":"Tap Save this mix, then Bring back these speakers too.","order":2},
  {"type":"toggle","key":"spell","name":"Hold it to switch it for a while","say":"Hotspot on for an hour, say. It then goes back by itself.","order":1},
  {"type":"toggle","key":"push","name":"Hold to talk, or to cough","say":"The microphone changes only while you hold the tile.","onlyIf":{"what":["mic","discordMic"]},"order":2},
  {"type":"toggle","key":"who","name":"Which app is using the microphone","say":"The microphone switch says who is listening.","minW":3,"onlyIf":{"what":["mic","discordMic"]},"costs":"Looks every 5 seconds while the tile shows.","order":3},
  {"type":"button","key":"answer","name":"Show what a script answers","say":"The first line a script or web request gives back, on the button.","order":1},
  {"type":"button","name":"A button that goes to a page","say":"A step can open a page or a folder of this panel.","where":"In its steps, pick Built-in control, then Go to page.","order":2},
  {"type":"button","key":"offAfter","on":30,"choices":[[10,"After 10 minutes"],[30,"After 30 minutes"],[60,"After an hour"]],"name":"A button that switches back","say":"It runs its switched-off steps by itself after the minutes you set. Lights, sound, voice and scenes only.","onlyIf":{"toggles":true},"order":3},
  {"type":"menu","name":"Shut down, restart or sleep later","say":"From 15 minutes to 3 hours. Every screen warns you two minutes before, with a sound, and you can cancel there.","onlyIf":{"what":"power"},"where":"On a Power button, scroll to Later.","order":1},
  {"type":"sensor","key":"more","name":"Tap for the last hour","say":"A graph of the last hour, with the busiest apps under it.","order":1},
  {"type":"sensor","name":"Tell me when a reading stays high","say":"A pop-up once a reading has been past your level for a minute.","where":"In the tile's settings, pick Above or Below and type a level.","order":2},
  {"type":"top","key":"by","on":"auto","name":"Show whatever is under strain","say":"Turns to memory when it is nearly full, otherwise the processor.","order":1},
  {"type":"speed","name":"How much of what you pay for","say":"Adds a line such as 82% of 500.","where":"In the tile's settings, type the download speed you pay for.","order":1},
  {"type":"speed","name":"A test once a day","say":"Runs at your time, but never in a game or a Discord call.","costs":"A fast line can use 1 GB a test.","where":"In the tile's settings, type a time such as 13:30.","order":2},
  {"type":"clock","key":"next","name":"What is next, under the date","say":"Your next meeting, alarm or timer.","minW":3,"see":true,"order":1},
  {"type":"clock","key":"breaks","on":"45","choices":[["30","After 30 minutes"],["45","After 45 minutes"],["60","After an hour"],["90","After an hour and a half"]],"name":"Remind me to take a break","say":"After 30 to 90 minutes without one. Never in a game or a Discord call.","order":2},
  {"type":"timer","key":"rounds","on":"25-5-4","choices":[["25-5-4","25 and 5 minutes"],["50-10-3","50 and 10 minutes"],["90-15-2","90 and 15 minutes"],["15-3-4","15 and 3 minutes"]],"name":"Work and rest by turns","say":"25 minutes and 5, four times over, going on by itself.","see":true,"order":1},
  {"type":"timer","name":"Your own timer buttons","say":"Pasta 10, Tea 4, Eggs 6:30: one tap starts each.","where":"In the tile's settings, type your own times.","order":2},
  {"type":"timer","name":"Lights when a timer ends","say":"Flash the lights, play something or turn the sound down.","where":"In the tile's settings, add steps under When it ends.","order":3},
  {"type":["railBoard","tflArrivals","busStop"],"name":"Follow one departure","say":"Tap a departure, then Follow: a pop-up when it is time to set off, and for a train when its platform or time changes.","costs":"Reads that one board about once a minute until it leaves.","where":"Tap a departure, then Follow this one. It can also show in the top bar: The one you follow.","order":1},
  {"type":"railBoard","key":"arrive","name":"Show when each train gets there","say":"The arrival time on every train, and which one is there first.","needs":"A station in \"Only trains calling at\".","see":true,"order":2},
  {"type":"railBoard","name":"Train or car, which is quicker now","say":"One line at the top compares the next train you can catch with driving.","costs":"The drive is checked while the tile shows; with Google each check is one of the month's.","needs":"A station in \"Only trains calling at\", and a pinned trip to the same place.","where":"Tile settings: Compare with driving.","order":3},
  {"type":"railBoard","key":"platAlert","name":"Platform pop-up for your trains","say":"Tells you the platform when it is given or changes.","needs":"Train times under your trains in the tile's settings.","order":4},
  {"type":"tflArrivals","key":"lineState","name":"Say when a line here is disrupted","say":"A line over the board, like Northern: Severe delays.","costs":"One more read of TfL a minute while it shows.","order":2},
  {"type":"tflStatus","key":"planAlert","name":"Works tomorrow, told this evening","say":"One pop-up after 18:00 when your lines have works the next day.","costs":"One read of TfL a day.","order":1},
  {"type":"tflStatus","name":"Pop-ups only when you travel","say":"Give the hours and days, and one comes as they start if a line is already bad.","where":"Tile settings: Only at these times.","order":2},
  {"type":"tripTime","name":"Somewhere else from here","say":"The driving time to a place you copied or one in today's calendar, with a code for your phone.","costs":"One check of your route service a tap, and the place is sent to it then.","needs":"A route key in Connections, under Travel.","where":"Tap a trip, then Somewhere else from here.","order":1},
  {"type":"tripTime","name":"If I leave later","say":"What the drive should take in 30 minutes, 1, 2 and 3 hours.","costs":"Four checks of your route service a tap.","needs":"A Google or TomTom key.","where":"Tap a trip, then If I leave later.","order":2},
  {"type":"tripTime","key":"arrive","name":"Show when you would get there","say":"The time you would arrive if you left now, beside the drive.","see":true,"order":3},
  {"type":"tripTime","name":"Tell me when it clears","say":"A pop-up when the drive is back to about its usual time, for up to 3 hours.","costs":"The usual checks while it waits, whatever page shows.","where":"Tap a slow trip, then Tell me when it clears.","order":4},
  {"type":"issTracker","key":"clouds","name":"Say if clouds will hide it","say":"How cloudy it should be at the next pass, on the tile and in the pop-up.","costs":"Asks Open-Meteo every 3 hours while it shows, with your place to about 10 km.","needs":"Your location.","order":1},
  {"type":"issTracker","key":"minUp","on":"30","choices":[["","Any height"],["20","20 degrees"],["30","30 degrees"],["45","45 degrees"]],"name":"Only passes high in the sky","say":"Skips the ones too low to see over houses.","needs":"Your location.","order":2},
  {"type":"issTracker","key":"early","on":"15","choices":[["","5 minutes"],["10","10 minutes"],["15","15 minutes"],["30","30 minutes"]],"name":"Hear about a pass earlier","say":"The pop-up comes 10, 15 or 30 minutes before instead of 5.","order":3},
  {"type":"issTracker","name":"Where to look for a pass","say":"A chart of the sky with its path, and when it appears and fades.","where":"Tap the next pass, then one of the passes.","order":4},
  {"type":["worldwatch","liveQuakes"],"key":"tickerStep","name":"One at a time in the ticker","say":"Each stands still for 8 seconds instead of sliding, which is easier to tap and lighter on the PC.","minW":8,"minH":4,"see":true,"order":1},
  {"type":["worldwatch","liveQuakes"],"key":"mapArea","on":"home","choices":[["","The whole world"],["home","Around your location"],["europe","Europe"],["mideast","Middle East"],["eastasia","East Asia"],["southasia","South Asia"],["namerica","North America"],["africa","Africa"],["samerica","South America"],["oceania","Australia and NZ"]],"name":"Show one part of the world","say":"The map starts on your area or a region you pick.","see":true,"order":2},
  {"type":"worldwatch","key":"mapFill","name":"Map fills its space","say":"No empty bands beside the map; its edges can be cut.","see":true,"order":3},
  {"type":["worldwatch","worldfeed"],"key":"askFirst","name":"Choose where to read a headline","say":"Tapping one asks: on the PC, on your phone with a code, or later.","see":true,"order":4},
  {"type":"worldfeed","key":"newMark","name":"Mark what is new since you were here","say":"New items stand out, with how many came in while you were away.","see":true,"order":1},
  {"type":"worldfeed","name":"Pop-ups for your words","say":"A pop-up when a headline has one of the words you give.","costs":"Your news feeds are read every 15 minutes whatever page shows.","where":"Tile settings: Pop-up for headlines with these words.","order":2},
  {"type":"worldfeed","name":"Hide headlines by word","say":"Headlines with those words never show.","where":"Tile settings: Leave out headlines with these words.","order":3},
  {"type":"worldmarkets","key":"moveAlert","on":"5","choices":[["","Off"],["3","3%"],["5","5%"],["10","10%"]],"name":"Pop-up for big moves","say":"Once a day for each price, while a Markets tile shows.","order":1},
  {"type":"worldmarkets","name":"Set a price pop-up with a tap","say":"2, 5 or 10% above or below today's price, with nothing to type.","where":"Tap a price.","order":2},
  {"type":"worldmarkets","name":"Convert money","say":"Type an amount and see it in the other currencies at the European Central Bank's rate.","where":"The tile's three dots, then Convert money.","order":3},
  {"type":"worldmarkets","name":"Choose the prices shown","say":"Tick only the ones you follow.","where":"Tile settings: Prices shown.","order":4},
  {"type":"liveQuakes","name":"What else shook nearby","say":"An earthquake's page lists the others within 200 km, and near you USGS's form to say you felt it.","where":"Tap an earthquake.","order":3}
/* end of list */
];

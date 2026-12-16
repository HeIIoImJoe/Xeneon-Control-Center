// OBS Studio (companion\Obs.cs, over obs-websocket v5): scenes, stream, record and replay buffer with timers, audio
// sources with mute and volume, and OBS's stats. Pop-ups for going live, recording, drops, replays and performance.

APP_NAMES.obs = 'OBS Studio'; // the Open OBS Studio button (core.js appButton, companion\Apps.cs)

const obsNow = (d) => (d || S.data).obs || {};
const obsUp = (d) => obsNow(d).status === 'connected';
const obsTypes = ['obs', 'obsscenes', 'obsaudio', 'obsbutton', 'obsstats'];

// How long an output has run, in ms: OBS's own count when last asked, plus the time since while it runs.
function obsElapsed(o) {
  if (!o || !o.active) return 0;
  const running = (o.state === 'live' || o.state === 'recording' || o.state === 'reconnecting') && !o.paused;
  return (o.ms || 0) + (running && o.at ? Math.max(0, Date.now() - o.at) : 0);
}
const obsTime = (o) => clock(obsElapsed(o) / 1000);

// One line on how OBS is: for tiles and the top bar.
function obsStatus(d) {
  const o = obsNow(d);
  switch (o.status) {
    case 'connected': return '';
    case 'setup': case undefined: return 'Connect OBS under Connections in the editor';
    case 'connecting': return 'Connecting to OBS...';
    default: return o.problem || 'OBS is not connected';
  }
}

// A stop asks for a second tap within 3 seconds (unless the tile says otherwise), so a stray touch never ends a stream.
function obsArmed(button, t, go) {
  let armed = 0;
  return () => {
    const o = obsNow();
    const stopping = button.dataset.on === '1';
    if (stopping && !t.noConfirm && Date.now() - armed > 3000) {
      armed = Date.now();
      button.classList.add('armed');
      toast('Tap again to stop.');
      setTimeout(() => button.classList.remove('armed'), 3000);
      return;
    }
    armed = 0;
    button.classList.remove('armed');
    if (!o || o.status !== 'connected') return toast(obsStatus() || 'OBS is not connected.');
    go();
  };
}

// The stream, record, pause and replay buttons, each showing its state and timer.
function obsControls(t, compact) {
  const make = (cls, ic, label) => {
    const b = h('button.obsBtn.' + cls, { 'aria-label': label }, icon(ic), h('span.obsBtnText', null, label), h('span.obsBtnTime'));
    return b;
  };
  const stream = make('stream', 'globe', 'Go live'), rec = make('rec', 'video', 'Record'), pause = make('pause', 'pause', 'Pause');
  const replay = make('replay', 'restart', 'Replay'), save = make('save', 'download', 'Save replay');
  stream.onclick = obsArmed(stream, t, () => act('obs', 'stream', { to: stream.dataset.on === '1' ? 'stop' : 'start' }));
  rec.onclick = obsArmed(rec, t, () => act('obs', 'record', { to: rec.dataset.on === '1' ? 'stop' : 'start' }));
  pause.onclick = () => act('obs', 'record', { to: pause.dataset.on === '1' ? 'resume' : 'pause' });
  replay.onclick = obsArmed(replay, t, () => act('obs', 'replay', { to: replay.dataset.on === '1' ? 'stop' : 'start' }));
  save.onclick = async () => { if (await act('obs', 'replay', { to: 'save' }) !== undefined) toast('Saving the replay...'); };
  const node = h('div.obsControls' + (compact ? '.compact' : ''), null, stream, rec, pause, replay, save);
  const put = (b, on, text, time) => {
    b.dataset.on = on ? '1' : '';
    b.classList.toggle('on', !!on);
    setText(b.querySelector('.obsBtnText'), text);
    setText(b.querySelector('.obsBtnTime'), time || '');
  };
  return {
    node,
    update(d) {
      const o = obsNow(d), up = obsUp(d), s = o.stream || {}, r = o.record || {}, rb = o.replay || {};
      node.classList.toggle('off', !up);
      put(stream, s.active, s.state === 'reconnecting' ? 'Reconnecting' : s.state === 'starting' ? 'Starting...' : s.state === 'stopping' ? 'Stopping...' : s.active ? 'Live' : 'Go live', s.active ? obsTime(s) : '');
      stream.classList.toggle('warn', s.state === 'reconnecting');
      put(rec, r.active, r.state === 'stopping' ? 'Saving...' : r.paused ? 'Paused' : r.active ? 'Recording' : 'Record', r.active ? obsTime(r) : '');
      put(pause, r.paused, r.paused ? 'Resume' : 'Pause');
      pause.hidden = !r.active;
      put(replay, rb.active, rb.active ? 'Replay on' : 'Replay');
      replay.hidden = !rb.available;
      save.hidden = !rb.active;
    }
  };
}

// The scenes as a grid of buttons; the one on air is lit.
function obsSceneGrid(max) {
  const grid = h('div.obsScenes');
  let key = '';
  return {
    node: grid,
    update(d) {
      const o = obsNow(d), list = (o.scenes || []).slice(0, max || 99);
      const next = JSON.stringify([list, o.status]);
      if (next !== key) {
        key = next;
        grid.replaceChildren(...list.map((name) => {
          const b = h('button.obsScene', { onclick: () => act('obs', 'scene', { name }) }, h('span', null, name));
          b.dataset.name = name;
          return b;
        }));
      }
      grid.querySelectorAll('.obsScene').forEach((b) => b.classList.toggle('on', b.dataset.name === o.scene));
    }
  };
}

// Audio sources: a fader each (drag or wheel for volume, tap to mute), with OBS's level meter while it shows.
function obsMixer(t, across, max) {
  const box = h('div.obsMixer' + (across ? '.across' : ''));
  const faders = {};
  let key = '';
  const kindIcon = (k) => (/input_capture|mic|audio_input/.test(k || '') ? ['mic', 'micOff'] : ['speaker', 'speakerOff']);
  return {
    node: box,
    update(d) {
      const o = obsNow(d), list = (o.inputs || []).filter((i) => !(t.hide || []).includes(i.name)).slice(0, max || 99);
      const next = list.map((i) => i.name + '|' + i.kind).join(',');
      if (next !== key) {
        key = next;
        for (const k of Object.keys(faders)) delete faders[k];
        box.replaceChildren(...list.map((i) => {
          const [on, off] = kindIcon(i.kind);
          const f = fader({
            label: i.name, icon: on, iconOff: off, across, unit: '%',
            get: (dd) => { const x = (obsNow(dd).inputs || []).find((y) => y.name === i.name); return x ? { value: x.vol, muted: x.muted } : null; },
            set: (v) => act('obs', 'volume', { input: i.name, value: v }),
            tap: (muted) => act('obs', 'mute', { input: i.name, muted })
          });
          const meter = h('i.obsMeter');
          f.node.append(meter);
          f.meter = meter;
          faders[i.name] = f;
          return f.node;
        }));
        box.classList.toggle('none', !list.length);
      }
      // Levels come from their own service, only asked for while a mixer is on screen (companion\Obs.cs).
      const levels = t.noMeters ? null : (d.obsmeters || null);
      for (const [name, f] of Object.entries(faders)) {
        f.update(d);
        f.meter.style.setProperty('--meter', levels && levels[name] ? levels[name] : 0);
      }
    }
  };
}

// The numbers OBS reports: CPU, FPS, dropped and late frames, bitrate.
function obsStatsLine(d) {
  const o = obsNow(d), s = o.stats || {};
  if (!obsUp(d)) return [];
  const drop = Math.max(s.dropPct || 0, s.encodePct || 0, s.lagPct || 0);
  return [['CPU', (s.cpu || 0) + '%', s.cpu >= 85], ['FPS', String(s.fps || 0), false], ['Dropped', drop + '%', drop >= 2],
    ...(o.stream && o.stream.active ? [['Bitrate', s.kbps ? (s.kbps >= 1000 ? (s.kbps / 1000).toFixed(1) + ' Mb/s' : s.kbps + ' kb/s') : '-', false]] : []),
    ['Render', (s.renderMs || 0) + ' ms', false]];
}

// Tiles redraw when data arrives; the timers also tick on their own.
function obsTicker(node, run) {
  const timer = setInterval(() => { if (!node.isConnected) return clearInterval(timer); run(S.data); }, 1000);
}

const OBS_POPUPS = [
  ['noLive', 'Pop-up when the stream starts or stops', 'checkOff'],
  ['noRec', 'Pop-up when recording starts or stops', 'checkOff'],
  ['noDrop', 'Pop-up when the stream drops or reconnects', 'checkOff'],
  ['noReplay', 'Pop-up when a replay is saved', 'checkOff'],
  ['noPerf', 'Pop-up for dropped frames or high CPU', 'checkOff'],
  ['dropAt', 'Dropped frames warning at (% of frames, 2 if empty)', 'number', null, (t) => !t.noPerf],
  ['cpuAt', 'High CPU warning at (% used by OBS, 90 if empty)', 'number', null, (t) => !t.noPerf]
];

TYPES.obs = {
  fields: [['label', 'Title', 'text'], ['noAudio', 'Leave out the audio sources', 'check'], ['noStats', 'Leave out the stats', 'check'],
    ['noMeters', 'Leave out the level meters', 'check'], ['noConfirm', 'Stop with one tap (no second tap to confirm)', 'check'], ...OBS_POPUPS],
  compact: { label: 'OBS Studio', icon: 'video', when: (s) => s.w <= 3 && s.h <= 2,
    summary: (d) => { const o = obsNow(d); if (!obsUp(d)) return obsStatus(d); const p = [];
      if (o.stream && o.stream.active) p.push('Live ' + obsTime(o.stream)); if (o.record && o.record.active) p.push((o.record.paused ? 'Paused ' : 'Rec ') + obsTime(o.record));
      return p.length ? p.join(' · ') : o.scene || 'Ready'; } },
  build(t, node, spot) {
    const wide = spot.w >= 10, tall = spot.h >= 5;
    const dot = h('span.obsDot'), title = h('b', null, t.label || 'OBS Studio'), sceneName = h('span.sub.obsNowScene');
    const open = appButton('obs');
    const problem = h('p.problem.obsProblem');
    // Icons only on a short narrow tile; a wide one has the full-width row under the scenes and mixer (pass-b.css).
    const controls = obsControls(t, spot.h <= 3 && !wide);
    const scenes = obsSceneGrid(wide && tall ? 24 : wide ? 12 : 8);
    const mixer = !t.noAudio && spot.h >= 4 && obsMixer(t, !wide, wide ? 6 : 3);
    // A narrow three-row tile has no room for the stats as well: they wrapped and cut the second row of scenes.
    // They still show on a wide or taller tile, and on the OBS stats tile.
    const stats = !t.noStats && (spot.h >= 4 || (spot.h >= 3 && wide)) && h('div.obsStats');
    node.classList.add('obsTile', wide ? 'wide' : 'narrow', tall ? 'tall' : 'short');
    node.append(h('div.top', null, dot, title, sceneName, open), problem,
      h('div.obsBody', null, h('div.obsMain', null, scenes.node, controls.node), mixer ? mixer.node : null));
    if (stats) node.append(stats);
    const run = (d) => {
      const o = obsNow(d), up = obsUp(d), why = obsStatus(d);
      node.classList.toggle('missing', !up);
      open.show(d);
      problem.hidden = up;
      setText(problem, why);
      dot.className = 'obsDot' + (o.stream && o.stream.active ? ' live' : o.record && o.record.active ? ' rec' : up ? ' on' : '');
      setText(sceneName, up ? o.scene || '' : '');
      controls.update(d);
      scenes.update(d);
      if (mixer) mixer.update(d);
      if (stats) stats.replaceChildren(...obsStatsLine(d).map(([k, v, bad]) => h('span.obsStat' + (bad ? '.bad' : ''), null, h('small', null, k), h('b', null, v))));
    };
    obsTicker(node, (d) => controls.update(d));
    return run;
  }
};

TYPES.obsscenes = {
  fields: [['label', 'Title', 'text'], ...OBS_POPUPS],
  compact: { label: 'OBS scenes', icon: 'layers', when: (s) => s.w <= 2 && s.h <= 2, summary: (d) => (obsUp(d) ? obsNow(d).scene : obsStatus(d)) },
  build(t, node, spot) {
    const problem = h('p.problem.obsProblem'), scenes = obsSceneGrid(99);
    node.classList.add('obsTile', 'obsScenesTile');
    // Whole rows only: the rows share the height (pass-b.css), so a part of the next row never peeks in at the bottom.
    // The rest scroll, and the menu button lists every scene.
    const room = spot.h * 90 - 72, roomFit = Math.max(1, Math.round((room + 6) / 62));
    const rowsFit = (room - (roomFit - 1) * 6) / roomFit < 44 ? Math.max(1, roomFit - 1) : roomFit;
    const colsFit = Math.max(1, Math.floor((spot.w * 88 - 18) / 124));
    // A few scenes on a roomy tile spread over at least two rows (or as many as keep buttons under ~96 px tall),
    // so they use the height instead of one strip along the top; many scenes keep every column and scroll.
    const shape = (n) => {
      const rows = Math.min(rowsFit, Math.max(Math.ceil(n / colsFit), Math.min(2, n), Math.floor(room / 96)));
      scenes.node.style.setProperty('--rows', rows);
      scenes.node.style.setProperty('--cols', Math.max(1, Math.min(colsFit, Math.ceil(n / rows))));
    };
    node.append(h('div.top', null, icon('layers'), h('b', null, t.label || 'Scenes'), press('more', 'All scenes', () => menus.obs[2]())), problem, scenes.node);
    return (d) => {
      const up = obsUp(d);
      node.classList.toggle('missing', !up);
      problem.hidden = up;
      setText(problem, obsStatus(d));
      scenes.update(d);
      shape((obsNow(d).scenes || []).length);
    };
  }
};

TYPES.obsaudio = {
  fields: [['label', 'Title', 'text'], ['hideText', 'Sources to leave out (comma separated)', 'text'], ['noMeters', 'Leave out the level meters', 'check'], ...OBS_POPUPS],
  build(t, node, spot) {
    const hide = (t.hideText || '').split(',').map((x) => x.trim()).filter(Boolean);
    const across = spot.w > spot.h * 1.6 && spot.h <= 3;
    const mixer = obsMixer({ ...t, hide }, across, across ? Math.max(1, spot.h) : Math.max(1, Math.floor(spot.w / 1.5)));
    const problem = h('p.problem.obsProblem');
    node.classList.add('obsTile', 'obsAudioTile');
    // Upright faders on a tile four rows or taller have room for a title, so it reads as OBS's mixer and not Windows'.
    if (!across && spot.h >= 4) node.append(h('div.top', null, icon('mixer'), h('b', null, t.label || 'OBS audio')));
    node.append(problem, mixer.node);
    return (d) => {
      const up = obsUp(d);
      node.classList.toggle('missing', !up);
      problem.hidden = up;
      setText(problem, obsStatus(d));
      mixer.update(d);
    };
  }
};

TYPES.obsstats = {
  fields: [['label', 'Title', 'text'], ...OBS_POPUPS],
  compact: { label: 'OBS stats', icon: 'gauge', when: (s) => s.w <= 2 && s.h <= 2,
    summary: (d) => obsStatsLine(d).slice(0, 2).map(([k, v]) => k + ' ' + v).join(' · ') || obsStatus(d) },
  build(t, node) {
    const list = h('div.obsStats.big'), problem = h('p.problem.obsProblem');
    node.classList.add('obsTile', 'obsStatsTile');
    node.append(h('div.top', null, icon('gauge'), h('b', null, t.label || 'OBS stats')), problem, list);
    return (d) => {
      const up = obsUp(d);
      node.classList.toggle('missing', !up);
      problem.hidden = up;
      setText(problem, obsStatus(d));
      list.replaceChildren(...obsStatsLine(d).map(([k, v, bad]) => h('span.obsStat' + (bad ? '.bad' : ''), null, h('small', null, k), h('b', null, v))));
    };
  }
};

// One button: stream, record, pause, replay (start or save) or a scene.
const OBS_BUTTONS = [['stream', 'Go live / end stream'], ['record', 'Record / stop'], ['pause', 'Pause / resume recording'], ['replay', 'Replay buffer on / off'], ['save', 'Save replay'], ['scene', 'Switch to a scene']];
TYPES.obsbutton = {
  fields: [['what', 'Button', 'select', () => OBS_BUTTONS], ['scene', 'Scene', 'select', () => [['', 'Choose a scene'], ...(obsNow().scenes || []).map((n) => [n, n])], (t) => t.what === 'scene'],
    ['label', 'Title', 'text'], ['noConfirm', 'Stop with one tap (no second tap to confirm)', 'check', null, (t) => t.what !== 'scene' && t.what !== 'save'], ...OBS_POPUPS],
  build(t, node) {
    const what = t.what || 'record';
    const ic = { stream: 'globe', record: 'video', pause: 'pause', replay: 'restart', save: 'download', scene: 'layers' }[what] || 'video';
    const label = h('span.label'), time = h('span.sub');
    const button = h('button.press.obsOne', null, icon(ic), h('span.words', null, label, time));
    button.onclick = what === 'scene' ? () => (t.scene ? act('obs', 'scene', { name: t.scene }) : toast('Choose a scene in this tile\'s settings.'))
      : what === 'save' ? () => act('obs', 'replay', { to: 'save' }).then((r) => { if (r !== undefined) toast('Saving the replay...'); })
      : what === 'pause' ? () => act('obs', 'record', { to: 'togglePause' })
      : obsArmed(button, t, () => act('obs', what, { to: button.dataset.on === '1' ? 'stop' : 'start' }));
    node.classList.add('obsTile', 'obsButtonTile', 'obs-' + what);
    node.append(button);
    const run = (d) => {
      const o = obsNow(d), up = obsUp(d), s = o.stream || {}, r = o.record || {}, rb = o.replay || {};
      node.classList.toggle('missing', !up);
      let on = false, text = t.label || '', sub = up ? '' : obsStatus(d);
      if (what === 'stream') { on = s.active; text = text || (on ? 'Live' : 'Go live'); if (on) sub = s.state === 'reconnecting' ? 'Reconnecting ' + obsTime(s) : obsTime(s); }
      else if (what === 'record') { on = r.active; text = text || (r.paused ? 'Paused' : on ? 'Recording' : 'Record'); if (on) sub = obsTime(r); }
      else if (what === 'pause') { on = r.paused; text = text || (r.paused ? 'Resume' : 'Pause'); if (up) sub = r.active ? obsTime(r) : 'Not recording'; }
      else if (what === 'replay') { on = rb.active; text = text || (on ? 'Replay on' : 'Replay buffer'); if (up && !rb.available) sub = 'Turn it on in OBS\'s Output settings'; }
      else if (what === 'save') { text = text || 'Save replay'; if (up && !rb.active) sub = 'Replay buffer is off'; }
      else { on = up && o.scene === t.scene; text = text || t.scene || 'Scene'; if (up && on) sub = 'On air'; }
      button.dataset.on = on ? '1' : '';
      node.classList.toggle('on', !!on);
      node.classList.toggle('live', what === 'stream' && !!on);
      setText(label, text);
      setText(time, sub);
    };
    obsTicker(node, run);
    return run;
  }
};

menus.obs = ['OBS scenes', 'layers', () => openSheet('OBS scenes', async () => {
  const o = obsNow();
  if (!obsUp()) return [{ title: 'OBS is not connected', sub: obsStatus(), icon: 'video' }];
  return (o.scenes || []).map((name) => ({ title: name, sub: name === o.scene ? 'On air' : '', icon: 'layers', active: name === o.scene, tap: () => act('obs', 'scene', { name }) }));
})];

/* ---------- Pop-ups and alert sounds ---------- */

// Each kind of OBS event can have its own sound under Sounds (silent until chosen).
SOUND_KINDS.push(['obs', 'OBS alerts', 'OBS Studio']);
SOUND_PARTS.obs = [['live', 'Stream started or back'], ['ended', 'Stream stopped'], ['drop', 'Stream dropped or reconnecting'], ['rec', 'Recording started'],
  ['recstop', 'Recording stopped'], ['replay', 'Replay saved'], ['perf', 'Dropped frames or high CPU']];
// The sound a row starts on when it is switched on (SoundSynth.cs names).
Object.assign(SOUND_SUGGEST, { obs_live: 'onair', obs_rec: 'onair', obs_ended: 'allclear', obs_recstop: 'charged', obs_drop: 'pulse', obs_replay: 'blip', obs_perf: 'headsup' });
// Which switch turns each event's pop-up off.
const OBS_SWITCH = { live: 'noLive', ended: 'noLive', drop: 'noDrop', rec: 'noRec', recstop: 'noRec', replay: 'noReplay', perf: 'noPerf' };
const OBS_LOOK = { live: ['🔴', '#e5484d'], ended: ['⏹️', '#8b8d98'], drop: ['📡', '#f5a524'], rec: ['⏺️', '#e5484d'], recstop: ['💾', '#30a46c'], replay: ['⏪', '#7c66dc'], perf: ['⚠️', '#f5a524'] };

// OBS tiles (and the bar parts) on this panel decide: an event pops up while any of them has its switch on.
function obsPopsFor(part) {
  const tiles = obsTypes.flatMap((x) => tilesOfType(x));
  const bar = ((panel() && panel().bar && panel().bar.on && panel().bar.parts) || []).some((p) => /^obs/.test(p.kind));
  if (!tiles.length) return bar;
  return tiles.some((t) => !t[OBS_SWITCH[part]]);
}

function obsPop(part, word, line, key) {
  const [mark, color] = OBS_LOOK[part] || ['🎥', 'var(--accent)'];
  if (typeof devAlert === 'function') devAlert({ kind: 'obs', mark, word, line, color, tap: () => menus.obs[2]() });
  alertSound('obs', part + ':' + key);
}

let obsSeen = null;
const obsPerf = { frames: 0, cpu: 0 };
function checkObs() {
  const o = obsNow();
  if (!o.status) return;
  const list = o.events || [];
  const top = list.reduce((m, e) => Math.max(m, e.seq), 0);
  if (obsSeen === null || top < obsSeen) { obsSeen = top; return; } // the first look (or the companion restarted): nothing is new
  for (const e of list) {
    if (e.seq <= obsSeen) continue;
    if (Date.now() - e.at < 120000 && obsPopsFor(e.part)) obsPop(e.part, e.word, e.line || '', e.seq);
  }
  obsSeen = top;
  // Performance: once when it crosses the tiles' limit, again only after it has been fine for a while.
  if (!obsUp()) return;
  const s = o.stats || {}, tiles = obsTypes.flatMap((x) => tilesOfType(x)).filter((t) => !t.noPerf);
  if (!tiles.length) return;
  const dropAt = Math.min(...tiles.map((t) => Number(t.dropAt) > 0 ? Number(t.dropAt) : 2));
  const cpuAt = Math.min(...tiles.map((t) => Number(t.cpuAt) > 0 ? Number(t.cpuAt) : 90));
  const busy = (o.stream && o.stream.active) || (o.record && o.record.active);
  const drop = Math.max(s.dropPct || 0, s.encodePct || 0, s.lagPct || 0);
  if (busy && drop >= dropAt && !obsPerf.frames) {
    obsPerf.frames = Date.now();
    const why = drop === s.dropPct ? 'by the network' : drop === s.encodePct ? 'by the encoder' : 'while rendering';
    obsPop('perf', 'DROPPED FRAMES', drop + '% of frames dropped ' + why + ' in the last 10 seconds', 'frames:' + obsPerf.frames);
  } else if (obsPerf.frames && drop < dropAt / 2 && Date.now() - obsPerf.frames > 60000) obsPerf.frames = 0;
  if (s.cpu >= cpuAt && !obsPerf.cpu) {
    obsPerf.cpu = Date.now();
    obsPop('perf', 'HIGH CPU', 'OBS is using ' + Math.round(s.cpu) + '% of the processor', 'cpu:' + obsPerf.cpu);
  } else if (obsPerf.cpu && s.cpu < cpuAt - 15 && Date.now() - obsPerf.cpu > 60000) obsPerf.cpu = 0;
}
setInterval(() => { try { if (S.config && S.online) checkObs(); } catch (e) { console.error(e); } }, 1000);

// OBS's numbers in the readings list, for rules and gauges.
function obsMetrics() {
  const o = S.data.obs;
  if (!o || o.status !== 'connected' || !o.stats) return [];
  const s = o.stats;
  return [{ id: 'obs:cpu', name: 'OBS CPU', unit: '%', value: s.cpu, max: 100 }, { id: 'obs:fps', name: 'OBS FPS', unit: 'fps', value: s.fps, max: 0 },
    { id: 'obs:dropped', name: 'OBS dropped frames', unit: '%', value: Math.max(s.dropPct || 0, s.encodePct || 0, s.lagPct || 0), max: 100 },
    ...(o.stream && o.stream.active ? [{ id: 'obs:kbps', name: 'OBS bitrate', unit: 'kb/s', value: s.kbps || 0, max: 0 }] : [])];
}

/* ---------- Connections (editor) ---------- */

function obsCard() {
  const o = obsNow();
  const host = h('input', { type: 'text', value: o.host || 'localhost:4455', placeholder: 'localhost:4455', 'aria-label': 'OBS address', autocomplete: 'off' });
  const password = h('input', { type: 'password', placeholder: o.hasPassword ? 'Password saved (type to change)' : 'Server password', 'aria-label': 'OBS WebSocket password', autocomplete: 'off' });
  const connect = h('button', null, o.saved ? 'Connect again' : 'Connect OBS');
  const note = h('p');
  connect.onclick = async () => {
    connect.disabled = true;
    setText(connect, 'Connecting...');
    const r = await act('obs', 'connect', { host: host.value, password: password.value });
    connect.disabled = false;
    setText(connect, 'Connect again');
    password.value = '';
    if (r) { setText(note, r.status === 'connected' ? 'Connected to OBS.' : r.problem || 'Not connected yet.'); if (r.status === 'connected') toast('OBS is connected.'); }
  };
  const forget = o.saved && h('button.quiet', { onclick: async () => { await act('obs', 'forget'); setTimeout(() => { if (drawer) drawer(); }, 500); } }, 'Forget');
  const state = obsUp() ? 'connected' + (o.version ? ' (OBS ' + o.version + ')' : '') : o.status && o.status !== 'setup' ? (o.problem || o.status) : '';
  return h('div.card', null, h('b', null, 'OBS Studio' + (obsUp() ? ': connected' : '')),
    h('ol', null,
      h('li', null, 'In OBS Studio 28 or later, open Tools, then WebSocket Server Settings.'),
      h('li', null, 'Tick Enable WebSocket server. Press Show Connect Info to see the port and password.'),
      h('li', null, 'Type the password below and press Connect. Leave the address as it is when OBS runs on this PC.')),
    h('div.step', null, host, password, connect, forget || null),
    state && !obsUp() ? h('p', null, state) : null, note, (() => { const b = appButton('obs'); b.show(S.data); return b; })(),
    h('p', null, 'The password stays on this PC, encrypted for your Windows account.'));
}

/* ---------- Add ---------- */

CATALOG_GROUPS.push(['OBS Studio', 'Needs OBS Studio 28 or later with its WebSocket server on, connected under Connections. Scenes, going live, recording, replays and audio']);
CATALOG.push(
  ['OBS Studio', 'OBS control', 'video', { type: 'obs', w: 10, h: 5 }],
  ['OBS Studio', 'OBS scenes', 'layers', { type: 'obsscenes', w: 6, h: 3 }],
  ['OBS Studio', 'OBS audio mixer', 'mixer', { type: 'obsaudio', w: 6, h: 4 }],
  ['OBS Studio', 'OBS stats', 'gauge', { type: 'obsstats', w: 4, h: 2 }],
  ['OBS Studio', 'Go live button', 'globe', { type: 'obsbutton', what: 'stream', w: 2, h: 2 }],
  ['OBS Studio', 'Record button', 'video', { type: 'obsbutton', what: 'record', w: 2, h: 2 }],
  ['OBS Studio', 'Save replay button', 'download', { type: 'obsbutton', what: 'save', w: 2, h: 2 }],
  ['OBS Studio', 'Scene button', 'layers', { type: 'obsbutton', what: 'scene', w: 2, h: 2 }],
  ['OBS Studio', 'Scene menu', 'layers', { type: 'menu', what: 'obs', w: 2, h: 2 }]);
// What a layout pack may carry (tiles.js): never scene or source names, which are the person's own.
Object.assign(TILE_SHARE, { obs: ['noAudio', 'noStats', 'noMeters', 'noConfirm', 'noLive', 'noRec', 'noDrop', 'noReplay', 'noPerf', 'dropAt', 'cpuAt'],
  obsscenes: ['noLive', 'noRec', 'noDrop', 'noReplay', 'noPerf'], obsaudio: ['noMeters'], obsstats: [], obsbutton: ['what', 'noConfirm'] });

/* ---------- Top bar parts (bar.js) ---------- */

// A red dot with the stream's time, and the recording's: hidden while nothing runs (unless "Show when off air").
barPart('obs', { label: 'OBS live and recording', group: 'OBS Studio', icon: 'video', cells: 3,
  fields: [['always', 'Show when off air', 'check']],
  render(node, part) {
    const dot = h('span.bpDot'), text = h('span.bpText');
    node.append(dot, text);
    const run = (d) => {
      const o = obsNow(d), s = o.stream || {}, r = o.record || {}, bits = [];
      if (s.active) bits.push((s.state === 'reconnecting' ? 'RECONNECTING ' : 'LIVE ') + obsTime(s));
      if (r.active) bits.push((r.paused ? 'PAUSED ' : 'REC ') + obsTime(r));
      node.hidden = !bits.length && !(part.always && o.status && o.status !== 'setup');
      dot.className = 'bpDot' + (s.state === 'reconnecting' || r.paused ? ' warn' : bits.length ? ' bad obsPulse' : obsUp(d) ? ' on' : '');
      setText(text, bits.length ? bits.join(' · ') : obsUp(d) ? 'Off air' : 'OBS off');
    };
    obsTicker(node, run);
    return run;
  },
  tap: () => menus.obs[2]() });

barPart('obsscene', { label: 'OBS scene', group: 'OBS Studio', icon: 'layers', cells: 3,
  render(node) {
    const text = h('span.bpText');
    node.append(icon('layers'), text);
    return (d) => {
      const o = obsNow(d);
      node.hidden = !obsUp(d) || !o.scene;
      setText(text, o.scene || '');
    };
  },
  tap: () => menus.obs[2]() });

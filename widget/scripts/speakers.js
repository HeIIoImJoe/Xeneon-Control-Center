'use strict';

// "Play through": which speaker each part of the panel that plays sound uses. One choice per app, kept with the layout as
// S.config.speakers { clips, discord, streams: the speaker's name in Windows, cameras: { id, name } }; none is "Same as the
// PC". A chosen speaker that is unplugged gives way to the PC's own until it is back.
// The browser must let the page see the speakers (the panel's own window and pop-outs do: Standalone.cs, PopOut.cs). Where it
// does not (iCUE, or a browser that was not given them), the buttons for sound this page plays stay hidden. Nothing asks for the microphone.

const speakerName = (n) => n.replace(/ \([^()]*\)$/, '').replace(/^SteelSeries Sonar - /, 'Sonar ');
const speakerOf = (app) => ((S.config && S.config.speakers) || {})[app] || '';

// The list to choose from. list(): [{ id, name }]; on: the one chosen ({ id, name }, id '' for the PC's own).
function speakerSheet(heading, note, list, on, pick) {
  return openSheet('Play through', async () => {
    const all = (await list()) || [], now = on(), row = (x, title, sub) => ({ title, sub, icon: 'speaker', choice: true, active: now.id === x.id, tap: () => pick(x) });
    return [{ heading, note }, row({ id: '', name: '' }, 'Same as the PC', 'Follows Windows'), ...all.map((x) => row(x, speakerName(x.name), '')),
      ...(now.id && !all.some((x) => x.id === now.id) ? [{ ...row(now, speakerName(now.name), 'Not connected just now'), tap: null }] : [])];
  }, true);
}
function speakerKeep(app, value) {
  const all = { ...S.config.speakers };
  if (value) all[app] = value; else delete all[app];
  if (Object.keys(all).length) S.config.speakers = all; else delete S.config.speakers;
  save();
  for (const b of document.querySelectorAll('.spk[data-app="' + app + '"]')) b.draw();
}

/* ---------- Sound this page plays ---------- */

const SPEAKER_APPS = { clips: ['Only clips move', 'Everything else stays where it is'], discord: ['Only videos and sound files opened here move', 'Calls have their own choice, under Your microphone and speakers'],
  streams: ['Only streams move', 'Twitch, YouTube and Kick on this panel'] };
let speakersSeen = null; // a promise of the browser's outputs, read again when one is plugged in or taken away
const speakersHere = () => speakersSeen || (speakersSeen = (async () => {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.label); } catch (e) { return []; }
})());
const speakerReal = (d) => !['default', 'communications'].includes(d.deviceId);

// Videos and sounds playing here -> their app. The streams' players are other sites' pages: they are never touched, the
// browser itself is told which speaker this page and its frames use (setPreferredSinkId, switched on for the app's windows).
const speakerPlayers = new Map();
let speakerPage = '', speakerTurn = Promise.resolve();
async function speakerSet() {
  const list = await speakersHere();
  const find = (name) => { const d = name && list.find((x) => speakerReal(x) && x.label === name); return d ? d.deviceId : ''; };
  const streaming = !!document.querySelector('iframe.stFrame'), page = streaming ? find(speakerOf('streams')) : '';
  if (page !== speakerPage) try { await navigator.mediaDevices.setPreferredSinkId(page); speakerPage = page; } catch (e) { panelLog('speaker for streams: ' + e.message); }
  // While the page as a whole follows the streams' speaker, the rest is sent to the PC's own by name.
  // shortcut: a plugin's sound follows the streams' speaker while a stream is on the page; plugins have no choice of their own.
  const usual = list.find((d) => d.deviceId === 'default'), own = speakerPage && usual ? find(usual.label.replace(/^[^-]+ - /, '')) : '';
  for (const [v, app] of speakerPlayers) {
    if (!v.isConnected) { speakerPlayers.delete(v); continue; } // comes back by itself if it plays again
    const to = find(speakerOf(app)) || own;
    if (v.sinkId !== to) try { await v.setSinkId(to); } catch (e) { panelLog('speaker for ' + app + ': ' + e.message); }
  }
}
const speakerApply = () => (speakerTurn = speakerTurn.then(speakerSet, speakerSet));
// Gives a video or sound its app's speaker, now and whenever it plays.
function speakerFor(app, v) {
  const go = () => { speakerPlayers.set(v, app); speakerApply(); };
  if (v.setSinkId) { v.addEventListener('play', go); go(); }
  return v;
}
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => { speakersSeen = null; speakerApply(); });

// The button that opens the choice; round: only its symbol, for small places. Hidden where this screen cannot choose.
function speakerButton(app, round) {
  const b = h(round ? 'button.round.spk' : 'button.pill.quiet.spk', { hidden: true, 'data-app': app, 'aria-label': 'Play through', onclick: (e) => {
    e.stopPropagation();
    speakerSheet(...SPEAKER_APPS[app], async () => { speakersSeen = null; return (await speakersHere()).filter(speakerReal).map((d) => ({ id: d.label, name: d.label })); },
      () => ({ id: speakerOf(app), name: speakerOf(app) }), (x) => { speakerKeep(app, x.id); speakerApply(); });
  } }, icon(round ? 'headphones' : 'speaker'), round ? null : h('span'));
  b.draw = () => { if (round) b.classList.toggle('on', !!speakerOf(app)); else setText(b.lastChild, speakerOf(app) ? speakerName(speakerOf(app)) : 'Speaker'); };
  b.draw();
  speakersHere().then((list) => { b.hidden = !list.some(speakerReal) || (app === 'streams' && !navigator.mediaDevices.setPreferredSinkId); });
  return b;
}

/* ---------- Cameras and the doorbell: the PC plays them (Home.cs), so every screen can choose ---------- */

function speakerCameras() {
  const b = h('button.pill.quiet.spk', { 'data-app': 'cameras', 'aria-label': 'Play through', onclick: () => speakerSheet('Only cameras and the doorbell move', 'Everything else stays where it is',
    () => act('audio', 'devices', { flow: 'out' }), () => speakerOf('cameras') || { id: '', name: '' }, (x) => speakerKeep('cameras', x.id ? { id: x.id, name: x.name } : null)) }, icon('speaker'), h('span'));
  b.draw = () => setText(b.lastChild, speakerOf('cameras') ? speakerName(speakerOf('cameras').name) : 'Speaker');
  b.draw();
  return b;
}

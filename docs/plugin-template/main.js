// The starter plugin: now playing with controls, and one reading from this PC.
// Every call goes through xcc (xcc.js), which asks the panel; see docs/PLUGIN-SDK.md.
const $ = (id) => document.getElementById(id);
let settings = {};

function drawSettings() {
  $('label').textContent = settings.label || 'Now playing';
  $('bar').hidden = settings.showBar === false;
}

function drawMedia(m) {
  $('title').textContent = m ? m.title : 'Nothing playing';
  $('artist').textContent = m ? m.artist : '';
  $('toggle').innerHTML = m && m.playing ? '&#9208;' : '&#9654;';
}

function drawMetrics(list) {
  const m = list.find((x) => x.id === (settings.reading || 'cpu'));
  $('readingName').textContent = m ? m.name : 'Not available';
  $('readingValue').textContent = m ? Math.round(m.value) + (m.unit || '') : '-';
  $('level').style.width = m ? Math.max(0, Math.min(100, (m.value / (m.max || 100)) * 100)) + '%' : '0';
}

async function start() {
  const info = await xcc.ready();
  settings = info.settings;
  drawSettings();
  // Buttons ask the panel to act; it checks media:control first.
  $('toggle').onclick = () => xcc.act('media', 'toggle').catch(show);
  $('next').onclick = () => xcc.act('media', 'next').catch(show);
  $('previous').onclick = () => xcc.act('media', 'previous').catch(show);
  // Live updates: media as it changes, metrics about once a second, settings when the user changes them.
  xcc.on('media', drawMedia);
  xcc.on('metrics', drawMetrics);
  xcc.on('settings', (s) => { settings = s; drawSettings(); });
  drawMedia(await xcc.media());
  drawMetrics(await xcc.metrics());
}

function show(error) { $('artist').textContent = error.message; }

start().catch(show);

// The starter plugin's top bar part: one reading, on one line. Its settings are read-only here (set in the editor).
(async function () {
  const info = await xcc.ready();
  const want = info.settings.reading || 'cpu';
  const draw = function (list) {
    const m = (list || []).find(function (x) { return x.id === want; });
    document.getElementById('name').textContent = m ? m.name : 'Not available';
    document.getElementById('value').textContent = m ? Math.round(m.value) + (m.unit || '') : '-';
  };
  xcc.on('metrics', draw);
  draw(await xcc.metrics());
})();
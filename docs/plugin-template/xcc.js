// xcc.js: the Xeneon Control Center plugin SDK. Copy it into your plugin's folder and load it before your own script.
// Your plugin runs in a sealed frame: everything it asks for goes to the panel by postMessage, and the panel answers
// only what your manifest's permissions (and the user) allow. See docs/PLUGIN-SDK.md for every call.
(function () {
  'use strict';
  const panel = window.parent;
  const waiting = new Map();
  const handlers = {};
  let next = 1;

  // 'ready' goes to the panel window; its answer brings a private channel (a MessagePort) that every later call and
  // event uses. Calls made before then wait for it.
  let port = null, portWaiters = [];
  // The panel puts a one-time nonce in this page's address (#xcc=...); 'ready' sends it back, read here before the
  // plugin's own code can change the address.
  const nonce = (/[#&]xcc=([0-9a-f]+)/.exec(location.hash) || [])[1] || '';
  function send(message) {
    if (port) port.postMessage(message);
    else if (message.call === 'ready') panel.postMessage(message, '*');
    else portWaiters.push(message);
  }

  function call(name, args) {
    return new Promise(function (resolve, reject) {
      const id = next++;
      const timer = setTimeout(function () { if (waiting.delete(id)) reject(new Error('The panel did not answer.')); }, 20000);
      waiting.set(id, { resolve: resolve, reject: reject, timer: timer });
      send({ xcc: 1, id: id, call: name, args: args === undefined ? null : args });
    });
  }

  function emit(event, data) {
    (handlers[event] || []).forEach(function (fn) { try { fn(data); } catch (e) { console.error(e); } });
  }

  // The panel's colours and font as CSS variables: --xcc-bg, --xcc-tile, --xcc-text, --xcc-accent, --xcc-ink,
  // --xcc-radius, --xcc-gap, --xcc-font, plus data-mode="dark|light" on <html>.
  function applyTheme(theme) {
    if (!theme || !theme.vars) return;
    xcc.theme = theme;
    const root = document.documentElement;
    Object.keys(theme.vars).forEach(function (k) { if (theme.vars[k]) root.style.setProperty('--xcc-' + k, theme.vars[k]); });
    root.dataset.mode = theme.mode || 'dark';
  }

  window.addEventListener('message', function (e) {
    if (e.source !== panel || port) return; // only the panel speaks to a plugin, once, to hand over the channel
    const m = e.data;
    if (!m || m.xcc !== 1 || !m.port || !e.ports || !e.ports[0]) return;
    port = e.ports[0];
    port.onmessage = function (x) { receive(x.data); };
    portWaiters.forEach(function (w) { port.postMessage(w); });
    portWaiters = [];
  });

  function receive(m) {
    if (!m || m.xcc !== 1) return;
    if (m.re) {
      const w = waiting.get(m.re);
      if (!w) return;
      waiting.delete(m.re);
      clearTimeout(w.timer);
      if (m.ok) w.resolve(m.result); else w.reject(new Error(m.error));
    } else if (m.event) {
      if (m.event === 'theme') applyTheme(m.data);
      if (m.event === 'settings') xcc.settings.current = m.data;
      emit(m.event, m.data);
    }
  }

  const xcc = window.xcc = {
    theme: null,
    info: null,

    // Call once at start. Resolves to { plugin, permissions, allowed, settings, theme, size: { w, h }, editing }.
    ready: function () {
      return call('ready', { nonce: nonce }).then(function (r) {
        xcc.info = r;
        xcc.settings.current = r.settings;
        applyTheme(r.theme);
        call('subscribe', { event: 'theme' }).catch(function () {});
        return r;
      });
    },

    // [{ id, name, value, unit, max }] - needs metrics:read
    metrics: function () { return call('metrics'); },
    // { title, artist, playing, position, length, shuffle, repeat } or null - needs media:read
    media: function () { return call('media'); },
    // { out: { name, volume, muted }, in: {...}, apps: [{ id, name, volume, muted, playing }] } - needs audio:read
    audio: function () { return call('audio'); },

    // xcc.act('media', 'toggle' | 'next' | 'previous' | 'seek', { value: seconds }) - needs media:control
    // xcc.act('audio', 'volume' | 'mute', { flow: 'out' | 'in', value }) and
    // xcc.act('audio', 'appVolume' | 'appMute', { app, value }) - need audio:control
    act: function (service, action, args) { return call('act', { service: service, action: action, args: args || {} }); },

    // The custom buttons the user made: [{ id, label }], and pressing one - need actions:run
    buttons: function () { return call('buttons'); },
    press: function (id) { return call('press', { id: id }); },

    // This tile's settings: the manifest's defaults plus what the user chose. set() needs storage.
    settings: {
      current: null,
      get: function () { return call('settings.get'); },
      set: function (values) { return call('settings.set', values); }
    },

    // A web request, made by the app, only to the hosts in your manifest - needs network:fetch.
    // Resolves to { status, ok, type, headers: { location }, body, base64, text(), json() }. Redirects are not followed.
    fetch: function (url, options) {
      const o = options || {};
      return call('fetch', { url: String(url), method: o.method || 'GET', headers: o.headers || {}, body: o.body === undefined ? null : o.body }).then(function (r) {
        return {
          status: r.status, ok: r.status >= 200 && r.status < 300, type: r.type, headers: { location: r.location }, body: r.body, base64: r.base64,
          text: function () { return Promise.resolve(r.body); },
          json: function () { return Promise.resolve(JSON.parse(r.body)); }
        };
      });
    },

    // Live updates: 'metrics' (about once a second), 'media', 'audio', 'theme', 'settings'.
    on: function (event, fn) {
      (handlers[event] = handlers[event] || []).push(fn);
      return call('subscribe', { event: event }).catch(function (e) { console.warn('xcc.on(' + event + '): ' + e.message); });
    }
  };
})();

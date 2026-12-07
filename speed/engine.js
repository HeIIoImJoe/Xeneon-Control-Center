// Speed test engine, run inside a hidden Edge tab on speed.cloudflare.com so the browser itself does the timing.
// Follows github.com/cloudflare/speedtest: same steps and sizes, Resource Timing for durations, the server's own
// time (Server-Timing header) taken off, 90th percentile for bandwidth, median for latency.
(() => {
  if (window.__st && window.__st.state === 'running') return 'busy';

  const PLAN = [
    ['l', 0, 2], ['d', 1e5, 1, true], ['l', 0, 20], ['d', 1e5, 9], ['l', 0, 2],
    ['d', 1e6, 8], ['l', 0, 2], ['u', 1e5, 8], ['l', 0, 2], ['u', 1e6, 6], ['l', 0, 2],
    ['d', 1e7, 6], ['l', 0, 2], ['u', 1e7, 4], ['l', 0, 2], ['d', 2.5e7, 4], ['l', 0, 2],
    ['u', 2.5e7, 4], ['l', 0, 2], ['d', 1e8, 3], ['l', 0, 2], ['u', 5e7, 3], ['l', 0, 2],
    ['d', 2.5e8, 2]];
  const FINISH = 1000, MIN_DURATION = 10, HEADER_SHARE = 0.005;

  const st = window.__st = { state: 'running', phase: 'latency', progress: 0, live: 0, down: null, up: null, latency: null, jitter: null, busyDown: null, busyUp: null, usedMb: 0, error: null, cancel: false };
  const pings = [], busy = { down: [], up: [] }, samples = { down: [], up: [] };
  const measId = String(Math.floor(Math.random() * 1e16));
  let n = 0, loadSince = 0, used = 0;

  performance.setResourceTimingBufferSize(100000);

  const pct = (values, p) => {
    const s = values.slice().sort((a, b) => a - b);
    if (!s.length) return null;
    const pos = (s.length - 1) * p, lo = Math.floor(pos), hi = Math.min(lo + 1, s.length - 1);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  };
  const round = (v) => (v == null ? null : Math.round(v * 10) / 10);
  const bandwidth = (list) => round(pct(list.filter((x) => x.duration >= MIN_DURATION && x.bps > 0 && isFinite(x.bps)).map((x) => x.bps / 1e6), 0.9));
  const sum = () => {
    st.down = bandwidth(samples.down);
    st.up = bandwidth(samples.up);
    st.latency = round(pct(pings, 0.5));
    st.jitter = pings.length > 1 ? round(pings.slice(1).reduce((a, v, i) => a + Math.abs(v - pings[i]), 0) / (pings.length - 1)) : null;
    st.busyDown = round(pct(busy.down, 0.5));
    st.busyUp = round(pct(busy.up, 0.5));
    st.usedMb = Math.round(used / 1e6);
  };
  const show = (bps) => { const m = bps / 1e6; st.live = round(st.live > 0 ? st.live * 0.6 + m * 0.4 : m); };

  const serverTime = (header) => {
    if (!header) return 0;
    const m = header.match(/(?:^|,\s*)cfReq(?:uest)?Dur(?:ation)?;\s*dur=([0-9.]+)/i);
    if (m && +m[1] > 0.01) return +m[1];
    let total = 0;
    for (const x of header.matchAll(/cfSpeed[a-zA-Z]*;\s*dur=([0-9.]+)/gi)) total += +x[1];
    return total > 0.01 ? total : 0;
  };
  const url = (path, bytes, extra) => location.origin + path + '?bytes=' + bytes + (extra || '') + '&measId=' + measId + '&r=' + (++n);
  // The browser's own timing for one request.
  const timing = async (address) => {
    for (let i = 0; i < 20; i++) {
      const e = performance.getEntriesByName(address);
      if (e.length && e[e.length - 1].responseEnd > 0) return e[e.length - 1];
      await new Promise((r) => setTimeout(r, 10));
    }
    return null;
  };
  class Refused extends Error {}
  const check = (r) => {
    if (r.status === 403 || r.status === 429) throw new Refused(String(r.status));
    if (r.status < 200 || r.status > 299) throw new Error('Cloudflare answered ' + r.status);
  };
  const cancelled = () => { if (st.cancel) throw new Error('cancelled'); };

  async function ping(extra) {
    const address = url('/__down', 0, extra);
    const r = await fetch(address, { cache: 'no-store' });
    check(r);
    await r.arrayBuffer();
    const t = await timing(address);
    if (!t) throw new Error('No timing from the browser.');
    const start = t.finalResponseHeadersStart || t.responseStart;
    return Math.max(0, start - t.requestStart - serverTime(r.headers.get('server-timing')));
  }

  async function download(bytes) {
    const address = url('/__down', bytes);
    loadSince = performance.now();
    try {
      const r = await fetch(address, { cache: 'no-store' });
      check(r);
      const reader = r.body.getReader();
      let got = 0, mark = performance.now(), markBytes = 0, showed = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (st.cancel) { reader.cancel(); cancelled(); }
        got += value.length;
        const now = performance.now();
        if (now - mark >= 120) { show((got - markBytes) * 8 / ((now - mark) / 1000)); mark = now; markBytes = got; showed = true; }
      }
      used += got;
      const t = await timing(address);
      if (!t) throw new Error('No timing from the browser.');
      const duration = t.responseEnd - t.requestStart - serverTime(r.headers.get('server-timing'));
      const bps = 8 * (t.transferSize || bytes * (1 + HEADER_SHARE)) / (duration / 1000);
      if (!showed) show(bps);
      return { duration, bps };
    } finally { loadSince = 0; }
  }

  // XMLHttpRequest rather than fetch, only so the dial can move while the upload is going.
  function upload(bytes) {
    const address = url('/__up', bytes);
    const body = '0'.repeat(bytes);
    loadSince = performance.now();
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      let mark = performance.now(), markBytes = 0, showed = false;
      const stopper = setInterval(() => { if (st.cancel) { x.abort(); clearInterval(stopper); reject(new Error('cancelled')); } }, 100);
      x.upload.onprogress = (e) => {
        const now = performance.now();
        if (now - mark >= 120) { show((e.loaded - markBytes) * 8 / ((now - mark) / 1000)); mark = now; markBytes = e.loaded; showed = true; }
      };
      x.onload = async () => {
        clearInterval(stopper);
        loadSince = 0;
        try {
          check(x);
          used += bytes;
          const t = await timing(address);
          if (!t) throw new Error('No timing from the browser.');
          // Like Cloudflare: an upload ends when the server answers.
          const duration = (t.finalResponseHeadersStart || t.responseStart) - t.requestStart;
          const bps = 8 * bytes * (1 + HEADER_SHARE) / (duration / 1000);
          if (!showed) show(bps);
          resolve({ duration, bps });
        } catch (e) { reject(e); }
      };
      x.onerror = () => { clearInterval(stopper); loadSince = 0; reject(new Error('The upload failed.')); };
      x.open('POST', address);
      x.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
      x.send(body);
    });
  }

  // Latency while the line is busy: a ping every 400 ms once a transfer has run for 250 ms.
  let testing = true;
  (async () => {
    while (testing) {
      await new Promise((r) => setTimeout(r, 400));
      const phase = st.phase;
      if (!loadSince || performance.now() - loadSince < 250 || (phase !== 'down' && phase !== 'up')) continue;
      try {
        const p = await ping('&during=' + (phase === 'down' ? 'download' : 'upload'));
        const list = busy[phase];
        list.push(p);
        if (list.length > 20) list.shift();
      } catch (e) { }
    }
  })();

  (async () => {
    try {
      const finished = new Set();
      for (let i = 0; i < PLAN.length; i++) {
        const [kind, bytes, count, bypass] = PLAN[i];
        st.progress = Math.round(i / PLAN.length * 1000) / 1000;
        if (kind === 'l') {
          for (let k = 0; k < count; k++) { cancelled(); pings.push(await ping()); sum(); }
          continue;
        }
        const dir = kind === 'd' ? 'down' : 'up';
        if (finished.has(dir)) continue;
        st.phase = dir;
        let shortest = Infinity;
        for (let k = 0; k < count; k++) {
          cancelled();
          let s;
          try { s = kind === 'd' ? await download(bytes) : await upload(bytes); }
          catch (e) { if (e instanceof Refused) { finished.add(dir); break; } throw e; }
          shortest = Math.min(shortest, s.duration);
          samples[dir].push(s);
          sum();
        }
        if (!bypass && shortest > FINISH && shortest !== Infinity) finished.add(dir);
        if (i % 4 === 3) performance.clearResourceTimings();
      }
      sum();
      st.progress = 1;
      st.state = 'done';
    } catch (e) {
      sum();
      st.state = e.message === 'cancelled' ? 'stopped' : 'error';
      st.error = e.message === 'cancelled' ? null : e.message;
    } finally {
      testing = false;
      st.phase = '';
      st.live = 0;
    }
  })();
  return 'started';
})()

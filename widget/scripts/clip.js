// Web clip: a live, cropped picture of a web page, taken by a hidden browser on the PC that keeps its own sign-in.

const clipName = () => (S.config && S.config.clip && S.config.clip.name) || 'Web clip';

// One screen of the clip at a time; arrows or a swipe move between them.
function clipView() {
  const canvas = h('canvas'), note = h('span'), born = Date.now();
  const signIn = h('button.pill', { onclick: () => act('clip', (S.data.clip || {}).signingIn ? 'doneSignIn' : 'signIn') }, 'Sign in on PC');
  const status = h('div.clipStatus', null, note, signIn);
  const count = h('span.clipCount');
  const pages = () => ((S.data.clip || {}).pages || []).length;
  let page = Number(localStorage.getItem('clipPage')) || 0;
  const go = (step) => {
    const n = pages();
    if (n < 2) return;
    page = (page + step + n) % n;
    localStorage.setItem('clipPage', page);
    tick();
  };
  const prev = h('button.clipArrow.left', { onclick: () => go(-1), 'aria-label': 'Previous chart' }, icon('previous'));
  const next = h('button.clipArrow.right', { onclick: () => go(1), 'aria-label': 'Next chart' }, icon('next'));
  const node = h('div.clip', null, canvas, prev, next, count, status);
  let startX = null;
  node.addEventListener('pointerdown', (e) => { startX = e.clientX; });
  node.addEventListener('pointerup', (e) => { if (startX !== null && Math.abs(e.clientX - startX) > 80) go(e.clientX < startX ? 1 : -1); startX = null; });
  let pen = null, pictures = 0, busy = false;
  const tick = async () => {
    if (!node.isConnected) { if (Date.now() - born > 3000) clearInterval(timer); return; }
    if (busy || !node.checkVisibility({ visibilityProperty: true }) || !S.online) return;
    const x = S.data.clip || {}, n = pages();
    if (page >= n) page = 0;
    prev.hidden = next.hidden = count.hidden = n < 2;
    setText(count, (page + 1) + ' of ' + n);
    busy = true;
    try {
      const response = await fetch(API + '/clip?page=' + page, { headers: { 'X-Key': window.CC_KEY || '' } });
      if (response.status === 200) {
        const picture = await createImageBitmap(await response.blob());
        await new Promise(requestAnimationFrame);
        if (canvas.width !== picture.width || canvas.height !== picture.height) { canvas.width = picture.width; canvas.height = picture.height; }
        pen = pen || canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        pen.drawImage(picture, 0, 0);
        picture.close();
        pictures++;
      }
    } catch (e) { /* the companion is restarting */ }
    busy = false;
    const live = x.status === 'live' && pictures > 0;
    const text = !x.url ? 'Add the page in the editor on your PC, under Connections.'
      : x.detail || (x.status === 'live' ? '' : 'Opening the page...');
    setText(note, text);
    signIn.hidden = !x.url || !['signin', 'missing', 'error'].includes(x.status);
    setText(signIn, x.signingIn ? 'Done signing in' : 'Sign in on PC');
    status.hidden = live && !text;
    node.classList.toggle('stale', pictures > 0 && !live);
  };
  const timer = setInterval(tick, 3000);
  setTimeout(tick, 50);
  return node;
}

menus.clip = ['Web clip', 'globe', () => {
  // No page chosen yet: a normal-sized sheet that says so, with the button to set it up, and nothing to reload.
  if (!(S.data.clip || {}).url) {
    const at = sheetLayer();
    at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, clipName())),
      h('div.clipEmpty', null, h('span.connMark.big', null, icon('globe')), h('b', null, 'No page chosen yet'),
        h('span.sub', null, 'Choose the web page, and the charts on it to show, on your PC.'),
        typeof connSetupButton === 'function' ? connSetupButton('clip', 'Set up Web clip') : null));
    return;
  }
  const at = sheetLayer(true);
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, clipName()),
    h('button.pill', { onclick: () => act('clip', 'reload') }, 'Reload')), clipView());
}];
// The button carries the name chosen in the editor.
Object.defineProperty(menus.clip, 0, { get: clipName });

TYPES.clip = {
  fields: [],
  build(t, node) {
    node.classList.add('clipTile');
    node.append(clipView());
    return () => {};
  }
};

CATALOG.push(['Web clip', 'Web clip button', 'globe', { type: 'menu', what: 'clip', w: 2, h: 2 }], ['Web clip', 'Web clip', 'globe', { type: 'clip', w: 12, h: 4 }]);

/* ---------- Setup, on the Connections page ---------- */

function clipCard() {
  const c = (S.config.clip = S.config.clip || {}), x = S.data.clip || {};
  const set = (key) => (e) => { if (e.target.value.trim()) c[key] = e.target.value.trim(); else delete c[key]; commit(); };
  const state = h('p');
  const show = () => {
    const y = S.data.clip || {};
    setText(state, !c.url ? '' : y.status === 'live' ? 'Showing the page' + (y.age > 10 ? ' (last picture ' + y.age + ' s ago)' : '') + '.'
      : y.detail || (y.status === 'off' ? 'Starts when a Web clip is on screen.' : 'Opening the page...'));
  };
  const timer = setInterval(() => { if (state.isConnected) show(); else clearInterval(timer); }, 1000);
  show();
  return h('div.card', null, h('b', null, 'Web clip'),
    h('p', null, 'Shows part of a web page, such as a few dashboard charts. A hidden Microsoft Edge on this PC opens the page with its own saved sign-in and crops it to the titles you list.'),
    h('label.field.wide', null, h('span', null, 'Button name'), h('input', { type: 'text', value: c.name || '', placeholder: 'Web clip', onchange: set('name') })),
    h('label.field.wide', null, h('span', null, 'Page address'), h('input', { type: 'url', value: c.url || '', placeholder: 'https://', onchange: set('url') })),
    h('label.field.wide', null, h('span', null, 'Chart titles: one screen per line. Join titles with + to show them together'), h('textarea', { rows: 4, value: c.titles || '', onchange: set('titles') })),
    h('div.chips', null, h('button', { onclick: () => act('clip', 'signIn') }, 'Sign in'), h('button', { onclick: () => act('clip', 'doneSignIn') }, 'Done signing in'),
      h('button', { onclick: () => act('clip', 'reload') }, 'Reload')),
    h('p', null, 'Sign in opens Edge on this PC with the clip\'s own profile. Sign in there as usual, then press Done signing in (or close that window).'),
    state);
}

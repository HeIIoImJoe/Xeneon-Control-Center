// Your own looks: everything on the Look page (theme, colours, corners, background) kept under a name, to switch between by
// hand, from a menu, a button or a rule, and by day and night.
//
// S.config.looks = [{ id, name, theme }], theme being a copy of S.config.theme.
// S.config.dayNight = { on, by: 'sun' | 'time', day, night: look ids, dayAt, nightAt, now: the half of the day last switched to }

const myLooks = () => (S.config && S.config.looks) || [];
const lookCopy = (x) => JSON.parse(JSON.stringify(x));
// Two looks are the same when what shows is: not when a background was filled in, nor settings left empty.
const lookSaid = (t) => {
  const all = { ...DEFAULT_THEME, ...t };
  return JSON.stringify(Object.keys(all).sort().filter((k) => !['videoAt', 'picAt'].includes(k) && all[k]).map((k) => [k, k === 'wall' ? all.wall.id : all[k]]));
};
const lookOn = (x) => lookSaid(x.theme) === lookSaid(theme());

function saveLook(name) {
  const list = S.config.looks = myLooks();
  let n = list.length + 1;
  while (list.some((x) => x.name === 'Look ' + n)) n++;
  const look = { id: newId(), name: (name || '').trim().slice(0, 40) || 'Look ' + n, theme: lookCopy(theme()) };
  list.push(look);
  save();
  return look;
}
async function useLook(id) {
  const look = myLooks().find((x) => x.id === id);
  if (!look) { toast('That look is no longer saved.'); return false; }
  const t = lookCopy(look.theme), slot = t.wall ? '' : t.video ? t.videoSlot || 'v1' : t.picSlot;
  if (slot) { // the library may hold something newer there by now, or nothing
    const items = await backgroundList().catch(() => null), item = items && items.find((x) => x.slot === slot);
    if (item) t[t.video ? 'videoAt' : 'picAt'] = item.at;
    else if (items) { delete t.video; delete t.picSlot; toast(look.name + ' is on without its background, which is no longer in the library.'); }
  }
  S.config.theme = t;
  commit();
  return true;
}
function dropLook(id) {
  S.config.looks = myLooks().filter((x) => x.id !== id);
  const dn = S.config.dayNight;
  if (dn) for (const k of ['day', 'night']) if (dn[k] === id) delete dn[k];
  commit();
}
PANEL_STEPS.look = (a) => useLook(a.id); // for buttons, rules and the quick menu (happens.js)
const lookControls = () => myLooks().map((x) => ['Use the look ' + x.name, 'panel.look', { id: x.id }]);

/* ---------- Day and night ---------- */

const nightBySun = (dn) => dn.by !== 'time' && !!worldHome();
function nightNow(dn, ms) {
  const home = worldHome();
  if (nightBySun(dn)) return issSunElevation(issSun(ms), home.lat, home.lon) < -0.833; // the sun's upper edge is below the horizon
  const d = new Date(ms), now = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'), day = dn.dayAt || '07:00', night = dn.nightAt || '19:00';
  return day < night ? now < day || now >= night : now >= night && now < day;
}
function dayNightGo(dn) {
  dn.now = nightNow(dn, Date.now()) ? 'night' : 'day';
  save();
  return myLooks().some((x) => x.id === dn[dn.now]) ? useLook(dn[dn.now]) : false;
}
// It switches when day turns to night and back, also when the panel was off at the time. A look picked by hand in between stays until then.
let dayNightDue = 0;
function dayNightTick() {
  const dn = S.config && S.config.dayNight;
  const turn = inWidget && !popout && dn && dn.on && !S.editing && S.online && slotIsReal() && dn.now !== (nightNow(dn, Date.now()) ? 'night' : 'day');
  if (!turn) { dayNightDue = 0; return; }
  // Several screens share one layout: each waits a moment of its own, so the first one's change reaches the others.
  if (!dayNightDue) dayNightDue = Date.now() + Math.random() * 8000;
  else if (Date.now() >= dayNightDue) { dayNightDue = 0; dayNightGo(dn); }
}
if (inWidget && !popout) setInterval(() => safely(dayNightTick), 2000);

/* ---------- The Look page ---------- */

function looksSection(body) {
  styleCardsSheet();
  const name = h('input', { type: 'text', maxlength: 40, placeholder: 'Name, such as Night', 'aria-label': 'Name for this look' });
  body.append(section('My looks', 'Keeps everything on this page, the background too. Tap one to switch to it. Buttons, rules and the quick menu can switch looks as well.'),
    h('div.field.wide', null, h('div.chips.lkSave', null, name, h('button', { onclick: () => { toast(saveLook(name.value).name + ' saved.'); drawer(); } }, icon('add'), 'Save the look as it is now'))));
  if (!myLooks().length) return;
  body.append(h('div.field.wide', null, h('div.styleCards', null, myLooks().map((x) => {
    const pack = stylePack(x.theme.style) || STYLE_CLASSIC, t = { ...DEFAULT_THEME, ...x.theme };
    const card = t.tile === pack.look.tile && t.bg === pack.look.bg ? pack.card : { ...pack.card, tints: null, surface: null, stage: null };
    return h('div.lkMine', null,
      h('button.styleCard', { 'aria-pressed': String(lookOn(x)), 'aria-label': 'Use the look ' + x.name, onclick: async () => { await useLook(x.id); drawer(); } }, styleThumb({ look: t, card })),
      h('input', { type: 'text', maxlength: 40, value: x.name, 'aria-label': 'Name of this look', onchange: (e) => { x.name = e.target.value.trim() || x.name; save(); drawer(); } }),
      h('div.chips', null, twoTap('', 'check', 'Update', () => { x.theme = lookCopy(theme()); commit(); toast(x.name + ' now keeps the look as it is.'); drawer(); }),
        twoTap('', 'trash', 'Delete', () => { dropLook(x.id); drawer(); })));
  }))));
  dayNightSection(body);
}
function dayNightSection(body) {
  const dn = S.config.dayNight = S.config.dayNight || {}, pick = () => [['', 'Leave it as it is'], ...myLooks().map((x) => [x.id, x.name])];
  const done = () => { if (dn.on) dayNightGo(dn); else save(); drawer(); };
  const at = (key, label, usual) => h('label.field', null, h('span', null, label), h('input', { type: 'time', value: dn[key] || usual, onchange: (e) => { if (e.target.value) { dn[key] = e.target.value; done(); } } }));
  body.append(section('Day and night', 'Switches looks by itself. A look you pick in between stays until the next change.'),
    field(dn, ['on', 'Switch looks by day and night', 'check'], done));
  if (!dn.on) return;
  body.append(field(dn, ['day', 'By day', 'select', pick], done), field(dn, ['night', 'By night', 'select', pick], done),
    field(dn, ['by', 'Changes', 'select', () => [['', 'At sunrise and sunset'], ['time', 'At set times']]], done));
  if (dn.by !== 'time') body.append(worldHomeField());
  if (!nightBySun(dn)) body.append(at('dayAt', dn.by === 'time' ? 'Day starts' : 'Until a place is set, day starts', '07:00'), at('nightAt', 'Night starts', '19:00'));
}

/* ---------- The menu ---------- */

menus.looks = ['My looks', 'palette', () => openSheet('My looks', () => {
  const dn = S.config.dayNight;
  return [
    ...(myLooks().length ? myLooks().map((x) => ({ title: x.name, icon: 'palette', color: x.theme.accent, active: lookOn(x), choice: 'look', stay: true, tap: () => useLook(x.id) }))
      : [{ heading: 'Nothing saved yet', note: 'Save the look you have now, change it, and save another' }]),
    { heading: '' }, { title: 'Save the look as it is now', icon: 'add', tap: () => toast(saveLook().name + ' saved. Rename it in the editor, under Look.') },
    ...(dn && (dn.day || dn.night) ? [{ title: 'Switch by day and night', sub: dn.on ? 'On' : 'Off', icon: 'moon', active: !!dn.on, tap: () => { dn.on = !dn.on; if (dn.on) dayNightGo(dn); else save(); } }] : [])
  ];
})];
CATALOG.push(['Panel', 'My looks', 'palette', { type: 'menu', what: 'looks', w: 2, h: 2 }]);

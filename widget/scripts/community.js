/* ---------- Community skins (companion\CenterpieceCommunity.cs) ----------

   Browse: skins and games made by people who use the app, posted by the app's maker to the signed community list on
   GitHub. Same cards, pictures, previews, download (size and SHA-256 checked) and install-to-slot as the included ones.
   Each shows the name its creator chose, and nothing else about them.
   Submit: a skin from "Your skins" is checked for anything from this PC, then saved with its details as one .zip for the
   person to send to the app's maker in a Discord DM. Nothing is uploaded from the app. */

const CM_RULES = 'Community skins use only art you have the right to share: your own, made with AI tools, or CC0 or CC-BY art, with credit. '
  + 'No one else\'s art, characters, logos, music, screenshots or game assets, and nothing from a Wallpaper Engine wallpaper unless you made it.';
const CM_LICENCES = [['original', 'All my own work'], ['ai', 'Made with AI tools'], ['cc0', 'Uses CC0 art (named in Credits)'], ['cc-by', 'Uses CC-BY art (credited in Credits)']];
let cmState = null, cmTimer = 0, cmAsked = 0, cmRedraw = null, cmFilter = 'all';

function cmLoad(refresh) {
  cmAsked = Date.now();
  return api('do', { service: 'centerpiece', action: 'community', args: { refresh: !!refresh } })
    .then((r) => { cmState = (r && r.result) || { items: [], error: 'The community list could not be read.' }; })
    .catch(() => { cmState = cmState || { items: [], error: 'The app could not be reached.' }; })
    .then(() => {
      if (cmRedraw) cmRedraw();
      // Looked at again while the list loads or a download runs; pictures arrive just after the list.
      clearTimeout(cmTimer);
      const busy = cmState.loading || (cmState.items || []).some((x) => x.downloading);
      const waiting = (cmState.items || []).some((x) => !x.picture) && Date.now() - cmAsked < 60000;
      if ((busy || waiting) && cmRedraw) cmTimer = setTimeout(() => cmLoad(), busy ? 1000 : 4000);
    });
}

// The part of the Keyboard skins sheet under "Included with the app" (centerpiece.js cpSkins).
function cpCommunityPart(redraw) {
  const first = cmRedraw === null || Date.now() - cmAsked > 60000; // a sheet opened again later reads the list again
  cmRedraw = () => { if (document.querySelector('.cmPart')) redraw(); else { cmRedraw = null; clearTimeout(cmTimer); } };
  if (first) setTimeout(() => cmLoad(), 0);
  const st = cmState;
  const head = h('div.rowHead.cmPart', null, h('b', null, 'Community'),
    h('span.sub', null, 'Made by people who use the app and checked by its maker before posting. Each shows the name its creator chose.'),
    h('button.pill.quiet', { onclick: () => cmShareStart() }, icon('add'), ' Share yours'));
  if (!st) return [head, h('p.cpNote', null, 'Reading the community list...')];
  const items = st.items || [];
  const shown = items.filter((x) => cmFilter === 'all' || x.kind === cmFilter);
  const filters = items.length ? h('div.kfRow', null, ...[['all', 'All'], ['skin', 'Skins'], ['game', 'Games']].map(([id, name]) =>
    h('button.pill' + (cmFilter === id ? '' : '.quiet'), { onclick: () => { cmFilter = id; redraw(); } }, name)),
    h('button.pill.quiet', { onclick: () => cmLoad(true) }, 'Refresh')) : null;
  const note = st.loading && !items.length ? h('p.cpNote', null, 'Reading the community list...')
    : st.error ? h('div.cpMsg.bad', null, icon('warning'), h('span', null, st.error), h('button.pill.quiet', { onclick: () => cmLoad(true) }, 'Try again'))
    : !items.length ? h('p.cpNote', null, 'No community skins yet. Made one you like? Tap Share yours.') : null;
  return [head, filters, note, items.length ? h('div.cpGrid', null, shown.length ? shown.map((x) => h('div.cpCard', { role: 'button', onclick: () => cmOpen(x) },
    cpFace('', { ext: 'pak' }, x.picture ? 'community=' + x.id : ''), h('span.cpName', null, x.name),
    h('span.sub.cmBy', null, 'by ' + x.creator),
    h('span.sub', null, cpIncludedKind(x) + ' · ' + cpSize(x.size) + (x.downloaded ? ' · Downloaded' : '') + (x.inLibrary ? ' · In your skins' : '')),
    x.kind === 'game' && (x.controls || []).length ? h('span.sub.cpControlsLine', null, cpControlsLine(x)) : null,
    x.downloaded ? null : cmDownload(x)))
    : [h('p.cpNote', null, cmFilter === 'game' ? 'No community games yet.' : 'None of these yet.')]) : null].filter(Boolean);
}

function cmDownload(x, after) {
  if (x.downloading) return h('span.sub.cpIncState', null, 'Downloading... ' + x.progress + '%');
  const btn = h('button.pill', { onclick: async (e) => {
    e.stopPropagation(); btn.disabled = true;
    await act('centerpiece', 'communityDownload', { id: x.id });
    cmLoad(); if (after) after();
  } }, 'Download · ' + cpSize(x.size));
  return h('span.cpIncDl', null, btn, x.error ? h('span.sub.cpIncError', null, x.error) : null);
}

const cmLicenceText = (l) => ({ original: 'Own work', ai: 'Made with AI tools', cc0: 'CC0 art', 'cc-by': 'CC-BY art' }[l] || l);

// One community skin: its preview, what it does, its controls, who made it, and where it goes.
function cmOpen(x) {
  const at = sheetLayer(true);
  const body = h('div.cpSheet.cpIncSheet');
  const actions = h('span', { style: { display: 'contents' } });
  const now = () => ((cmState && cmState.items) || []).find((y) => y.id === x.id) || x;
  const renderActions = () => {
    const n = now();
    if (!n.downloaded) { actions.replaceChildren(cmDownload(n, renderActions)); return; }
    const add = h('button.pill.quiet', { disabled: n.inLibrary, onclick: async () => {
      add.disabled = true;
      const id = await act('centerpiece', 'communityAdd', { id: x.id });
      if (id) { n.inLibrary = true; setText(add, 'In your skins'); toast('Added to your skins.'); } else add.disabled = false;
    } }, n.inLibrary ? 'In your skins' : 'Add to my skins');
    const remove = h('button.pill.quiet', { onclick: async () => { remove.disabled = true; await act('centerpiece', 'communityRemove', { id: x.id }); cmLoad(); } }, 'Remove download');
    actions.replaceChildren(add,
      h('button.pill', { onclick: () => (cpNow() && cpNow().plugged ? cpInstall({ id: 'com-' + x.id, name: x.name }) : toast('Plug in the Centerpiece keyboard first.')) }, 'Install to slot...'), remove);
  };
  renderActions();
  const refresh = setInterval(() => {
    if (!actions.isConnected) { clearInterval(refresh); return; }
    const n = now(); const key = JSON.stringify([n.downloaded, n.downloading, n.progress, n.error, n.inLibrary]);
    if (key !== refresh.key) { refresh.key = key; renderActions(); }
  }, 700);
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, x.name), actions), body);
  const view = h('div.cpIncView');
  cpPic(x.picture ? 'community=' + x.id : '', view);
  if (x.video) {
    fetch(CP_BASE() + '?community=' + encodeURIComponent(x.id) + '&what=video', { headers: { 'X-Key': window.CC_KEY || '' } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!b || !view.isConnected) return;
        const url = URL.createObjectURL(b);
        const v = h('video', { src: url, autoplay: true, muted: true, loop: true, playsInline: true, 'aria-label': x.name + ' preview' });
        v.muted = true;
        view.replaceChildren(v);
        const gone = setInterval(() => { if (!view.isConnected) { clearInterval(gone); URL.revokeObjectURL(url); } }, 2000);
      }).catch(() => {});
  }
  wpFill(body, view,
    h('p.cmByLine', null, 'By ', h('b', null, x.creator), x.added ? ' · posted ' + x.added : ''),
    x.description ? h('p', null, x.description) : null,
    x.interact ? [h('div.rowHead', null, h('b', null, x.kind === 'game' ? 'How to play' : 'How it reacts')), h('p.sub', null, x.interact)] : null,
    (x.controls || []).length ? h('div.cpControls', null, x.controls.map(([k, v]) => h('div', null, h('kbd', null, k), h('span', null, v)))) : null,
    h('p.sub', null, [cpIncludedKind(x) + ' · version ' + x.version + ' · ' + cpSize(x.size), x.fps ? 'about ' + x.fps + ' fps on the keyboard' : '',
      x.license ? 'Art: ' + cmLicenceText(x.license) : '', x.credits].filter(Boolean).join(' · ')),
    h('p.sub', null, 'Community skins are made by other people and checked by the app\'s maker before they are posted; the download is checked against the signed list. '
      + 'It goes into a slot you choose; the skin on show is never replaced.'));
}

// ---------- Sharing a skin ----------

// "Share yours": choose one of your interactive skins.
function cmShareStart() {
  const c = cpNow();
  const paks = ((c && c.library) || []).filter((it) => it.ext === 'pak');
  if (!paks.length) { toast('Build an interactive skin first (skin builder or skin maker): it shows in Your skins, then share it from here.'); return; }
  const at = sheetLayer();
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Share a skin with the community')),
    h('div.cpSheet', null, h('p.sub', null, 'Choose one of your interactive skins. ' + CM_RULES),
      h('div.cpGrid', null, paks.map((it) => h('button.cpCard', { onclick: () => { at.close(); cpCommunitySubmit(it); } },
        cpFace('', it, ((c.native && c.native.designs) || []).includes(it.id) ? 'item=' + it.id : ''), h('span.cpName', null, it.name), h('span.sub', null, cpSize(it.size)))))));
}

// The load estimate for a design built in the skin builder, as its editor shows it (keyfx.js kfBudget).
function cmEstimate(d) {
  if (!d || typeof kfBudget !== 'function') return 0;
  try {
    const rules = [...(d.keepOwn ? (d.rules || []).filter((r) => r.target === 'all' && KF_EFFECT_AREA[r.effect]).map((r) => ({ ...r, keys: (r.keys && r.keys.length) ? r.keys : (r.key && r.key !== 'any' ? [r.key] : []) })) : []), ...(d.fxRules || [])];
    return kfBudget([{ type: 'solid' }, ...(d.layers || []), ...(d.fxLayers || [])], rules, d.limit || 2, d.cap || 0, !!d.calm).fps;
  } catch (e) { return 0; }
}

async function cpCommunitySubmit(item) {
  const at = sheetLayer(true);
  const body = h('div.cpSheet.cmSubmit', null, h('p.cpNote', null, 'Reading the skin...'));
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, 'Submit "' + item.name + '" to community skins')), body);
  const info = await act('centerpiece', 'communitySubmitInfo', { id: item.id });
  if (!body.isConnected) return;
  if (!info) { wpFill(body, h('p.cpNote', null, 'This skin could not be read.')); return; }
  const estimate = cmEstimate(info.design);
  const field = (label, input, note) => h('label.cmField', null, h('span', null, label), input, note ? h('span.sub', null, note) : null);
  const name = h('input', { type: 'text', maxLength: 60, value: info.name, 'aria-label': 'Skin name' });
  const creator = h('input', { type: 'text', maxLength: 32, placeholder: 'e.g. NightOwl', 'aria-label': 'Creator name', autocomplete: 'off', spellcheck: false });
  const kind = h('select', { 'aria-label': 'Skin or game' }, h('option', { value: 'skin' }, 'Interactive skin'), h('option', { value: 'game' }, 'Game'));
  const description = h('textarea', { rows: 2, maxLength: 400, placeholder: 'What it looks like, in a sentence or two', 'aria-label': 'Description' });
  const interact = h('textarea', { rows: 2, maxLength: 400, placeholder: 'What happens when you press keys (or how to play)', 'aria-label': 'How it reacts' });
  const controls = h('div.cmControls');
  const addControl = (k, v) => {
    const row = h('div.cmControl', null, h('input', { type: 'text', maxLength: 40, value: k || '', placeholder: 'Key, e.g. Space', 'aria-label': 'Key' }),
      h('input', { type: 'text', maxLength: 120, value: v || '', placeholder: 'What it does', 'aria-label': 'What the key does' }),
      h('button.pill.quiet', { 'aria-label': 'Remove this control', onclick: () => row.remove() }, icon('close')));
    controls.append(row);
  };
  addControl();
  const fps = h('input', { type: 'number', min: 1, max: 30, placeholder: 'optional', 'aria-label': 'Frames a second you saw on your keyboard' });
  let licence = '';
  const licences = h('div.cmLicences', null, CM_LICENCES.map(([id, text]) => h('label.wpCheck', null,
    h('input', { type: 'radio', name: 'cmLicence', value: id, onchange: () => { licence = id; } }), ' ' + text)));
  const credits = h('textarea', { rows: 2, maxLength: 300, placeholder: 'e.g. "Fox sprite by Jane Doe (CC-BY 4.0), opengameart.org/..." or "Background made with an AI image tool"', 'aria-label': 'Credits' });
  const confirm = h('input', { type: 'checkbox', 'aria-label': 'Confirm the art is yours to share' });
  const result = h('div.cmResult');
  const go = h('button.pill', { onclick: async () => {
    const args = { id: item.id, name: name.value, creator: creator.value, kind: kind.value, description: description.value, interact: interact.value,
      controls: [...controls.querySelectorAll('.cmControl')].map((r) => [...r.querySelectorAll('input')].map((i) => i.value.trim())).filter(([k, v]) => k && v),
      license: licence, credits: credits.value, fps: +fps.value || 0, estimate: Math.round(estimate) || 0, confirm: confirm.checked, open: true };
    if (!args.confirm) { toast('Tick the statement about the art first.'); return; }
    go.disabled = true; setText(go, 'Checking for anything from this PC...');
    const r = await act('centerpiece', 'communitySubmit', args);
    go.disabled = false; setText(go, 'Submit Community Skins via Discord');
    if (!r || !result.isConnected) return;
    const contact = r.contact;
    wpFill(result,
      h('div.cpMsg', null, icon('check'), h('span', null, 'Checked: nothing from this PC inside. Saved "' + r.file + '" (' + cpSize(r.size) + ') in ' + r.folder + '.')),
      h('div.kfSteps', null,
        h('b', null, 'Now send it to the app\'s maker in a Discord DM'),
        h('p.sub', null, contact ? 'The folder with the package is open on your PC, and Discord is opening ' + (contact.url ? 'at ' + contact.name + '\'s profile: tap Message, then drag the .zip into the DM. ' : ': send it to ' + contact.name + ' in a direct message and attach the .zip. ')
          : 'The folder with the package is open on your PC. The app\'s maker has not set up a Discord contact yet; check back after the next update. ',
          'They look at every skin, check the art and how it runs, and post it to Community with your creator name. Nothing has been uploaded from this app.'),
        r.overDiscord ? h('div.cpMsg.bad', null, icon('warning'), h('span', null, 'It is over 10 MB, more than Discord takes from most accounts. Put it on OneDrive or Google Drive and send the share link in the DM instead.')) : null,
        h('div.kfRow', null,
          contact ? h('button.pill', { onclick: () => { act('centerpiece', 'communityContact'); toast('Opening Discord on your PC.'); } }, icon('chat'), ' Open Discord again') : null,
          contact && contact.name ? h('button.pill' + (contact.url ? '.quiet' : ''), { onclick: () => { try { navigator.clipboard.writeText(contact.name); toast('Copied ' + contact.name + '.'); } catch (e) { toast(contact.name); } } }, icon('copy'), ' Copy ' + contact.name) : null,
          h('button.pill.quiet', { onclick: () => { act('centerpiece', 'communityFolder'); if (inWidget) toast('Opened on your PC.'); } }, icon('folder'), ' Open folder'))));
  } }, 'Submit Community Skins via Discord');
  wpFill(body,
    h('div.cmRules', null, icon('warning'), h('span', null, CM_RULES)),
    info.wallpaper ? h('div.cpMsg.bad', null, icon('warning'), h('span', null, 'This skin was made from a Wallpaper Engine wallpaper. Its art belongs to the wallpaper\'s creator, so it can only be shared if you made that wallpaper yourself.')) : null,
    info.tooLarge ? h('div.cpMsg.bad', null, icon('warning'), h('span', null, 'This skin is over 64 MB, the most a community skin can be.')) : null,
    h('p.sub', null, 'The app checks the skin for anything from this PC (your user name, PC name and folders), then saves it with these details as one .zip in Documents. '
      + 'Then the folder opens with the package selected and Discord opens, so you can send it to the app\'s maker in a DM; nothing is uploaded from here.'),
    h('div.cmFields', null,
      field('Name', name),
      field('Creator name', creator, 'Shown with the skin in the list. Use any name you like; nothing else about you is shared.'),
      field('Kind', kind),
      field('Frames a second on your keyboard', fps, estimate ? 'The skin builder estimates about ' + Math.round(estimate) + ' fps for its design.' : 'Optional: what an fps test build showed on your keyboard.')),
    h('div.cmFields.wide', null,
      field('Description', description),
      field('How it reacts', interact),
      field('Controls (keys and what they do)', h('div', null, controls, h('button.pill.quiet', { onclick: () => addControl() }, icon('add'), ' Add a control')))),
    h('div.cmField', null, h('span', null, 'Where its art comes from'), licences),
    field('Credits', credits, 'Name any CC0 or CC-BY art and its creator, and the AI tool if you used one.'),
    h('label.wpCheck.cmConfirm', null, confirm, ' I made this skin. Its art is my own, made with AI tools, or CC0 or CC-BY with the credits above. It uses no one else\'s art, characters, logos, music or game assets, and I agree to it being shared for free in Xeneon Control Center.'),
    h('div.kfRow', null, go), result);
}

document.head.append(h('style', null, `
.cmPart .pill { margin-left: auto; }
.cmBy { color: var(--accent); }
.cmByLine { margin: 0; }
.cmSubmit .cmFields { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px 18px; align-items: start; }
.cmSubmit .cmFields.wide { grid-template-columns: repeat(auto-fit, minmax(420px, 1fr)); }
.cmField { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.cmField > span:first-child { font-size: 0.86rem; color: var(--muted); }
.cmField input[type=text], .cmField input[type=number], .cmField textarea, .cmField select { width: 100%; box-sizing: border-box; padding: 9px 12px; border-radius: 10px; border: 0; color: var(--text); background: var(--tile); font: inherit; }
.cmField textarea { resize: vertical; }
.cmControls { display: flex; flex-direction: column; gap: 6px; margin-bottom: 6px; }
.cmControl { display: grid; grid-template-columns: 9em 1fr auto; gap: 6px; align-items: center; }
.cmControl input { padding: 7px 10px; border-radius: 8px; border: 0; color: var(--text); background: var(--tile); font: inherit; min-width: 0; }
.cmLicences { display: flex; flex-wrap: wrap; gap: 6px 18px; }
.cmRules { display: flex; gap: 10px; align-items: flex-start; padding: 10px 14px; border-radius: 12px; border: 1px solid var(--accent); }
.cmConfirm { align-items: flex-start; }
.cmSubmit .kfSteps { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-radius: 16px; background: var(--tile); }
.cmResult:empty { display: none; }
`));

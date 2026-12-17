/* ---------- Skins and plugins made with your own Claude (companion\SkinMaker.cs, companion\PluginMaker.cs) ----------

   "Add to Claude" puts the Xeneon maker (design guides and a small local connector) into the Claude app on this PC, and
   "Create skin with AI" / "Create plugin with AI" open Claude with the person's idea written in. Their own Claude plan
   does the work: no API key. With no Claude on this PC, a prompt opens Anthropic's download page in the browser (nothing
   is downloaded or run for them) and the page checks again by itself. Everything made stays on this PC, in the app's
   data folder; nothing is shared unless the person uses Export (skins) or shares a plugin folder themselves. */

const SM_TEXT = {
  skin: {
    title: 'Centerpiece Skin Skill', create: 'Create skin with AI', what: 'skin',
    placeholder: 'Describe your skin, e.g. "a misty bamboo forest at dawn; keys drop glowing dew, Space sends a wind gust, and after a minute a crane flies past"',
    after: 'Claude will open a new chat with your idea typed in; nothing is sent until you press Enter there. It designs the skin, shows you previews, and builds it with Unreal Engine 4.27 on this PC.',
    privacy: 'Your own Claude plan does the designing: no API key. Everything it makes stays on this PC: designs, pictures, previews and built skins are kept in this app\'s data folder. '
      + 'The skin maker only talks to this app on this PC and never uploads skins or pictures; Claude sees only what is in your conversation with it. Nothing is shared unless you use Export yourself.'
  },
  plugin: {
    title: 'Xeneon Control Center Plugin Skill', create: 'Create plugin with AI', what: 'plugin',
    placeholder: 'Describe your tile, e.g. "a 4x2 tile with my next three calendar-free hours as a bar, using only the clock" or "a big CPU and GPU temperature dial"',
    after: 'Claude will open a new chat with your idea typed in; nothing is sent until you press Enter there. It writes the plugin inside the app\'s sandbox, asks only for the permissions it needs, and the app checks it. '
      + 'It is installed only when you tap Install on this PC, and its tile asks you to Allow its permissions as usual.',
    privacy: 'Your own Claude plan does the writing: no API key. Drafts and installed plugins stay on this PC, in this app\'s data folder, and are not signed or shared. '
      + 'Plugins run sealed off from the app: they never get its key or your sign-ins, have no network of their own, and only use the permissions you allow.'
  }
};

async function smOpen(mode) {
  const T = SM_TEXT[mode === 'plugin' ? 'plugin' : 'skin'];
  const plugin = mode === 'plugin';
  const at = sheetLayer(true);
  const body = h('div.cpSheet.kfSheet.smSheet', null, h('p.cpNote', null, 'Looking for Claude on this PC...'));
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', () => { stopped = true; clearTimeout(timer); at.close(); }), h('b', null, T.title + (plugin ? '' : KF_BETA))), body);
  let st = null, stopped = false, timer = 0, picking = false, told = '', gettingClaude = false;
  const idea = h('textarea.smIdea', { rows: 3, maxLength: 2000, placeholder: T.placeholder, 'aria-label': 'Describe your ' + T.what });

  const load = async () => {
    st = await act('centerpiece', 'skinmakerState', { kind: mode === 'plugin' ? 'plugin' : 'skin' });
    if (stopped || !body.isConnected) return;
    // Claude turned up after "Get Claude": carry on with adding the maker.
    if (gettingClaude && st && (st.desktop || st.code)) { gettingClaude = false; told = 'Claude is installed. Now tap Add to Claude.'; }
    draw();
    clearTimeout(timer);
    if (st && (st.codeState === 'running' || gettingClaude || (!st.desktop && !st.code))) timer = setTimeout(load, st.codeState === 'running' ? 2000 : 5000);
  };
  const setup = async (target) => {
    picking = false;
    const r = await act('centerpiece', 'skinmakerSetup', { target, kind: plugin ? 'plugin' : 'skin' });
    if (!r) return;
    st = r;
    // Two files in the folder shown on the PC: the connector (.mcpb, Extensions) and the guide as a skill (.zip, Plugins).
    const zip = String(r.file || '').replace(/\.mcpb$/, '.zip');
    const skillStep = ' Then add the guide: in Claude Desktop open Plugins, tap Upload a plugin and pick ' + zip + ' from the same folder (that page takes the .zip, not the .mcpb).';
    told = target !== 'desktop' ? 'Adding ' + r.name + ' to Claude Code...'
      : r.desktopHow === 'manual'
        ? 'The folder with ' + r.file + ' and ' + zip + ' is now open on the PC. First the connector: in Claude Desktop open Settings, then Extensions (on newer versions: Desktop app, then Manage next to Extensions), '
          + 'then Advanced settings, tap Install Extension…, pick ' + r.file + ' and tap Install.' + skillStep + ' Then come back and describe your ' + T.what + '.'
        : 'Claude Desktop opened its install window for "' + r.name + '" (' + r.file + '). Check it and tap Install there.' + skillStep + ' Then come back and describe your ' + T.what + '.';
    draw();
    if (r.codeState === 'running') timer = setTimeout(load, 2000);
  };
  const ask = async (target) => {
    const text = idea.value.trim();
    if (!text) { toast('Describe the ' + T.what + ' first.'); idea.focus(); return; }
    const r = await act('centerpiece', 'skinmakerAsk', { text, target, kind: plugin ? 'plugin' : 'skin' });
    if (r) toast('Claude opened a new chat with your idea typed in (it is copied too). Check it and press Enter to send.');
  };

  const draw = () => {
    if (!st) return wpFill(body, h('p.cpNote', null, 'The app could not be reached.'));
    const both = st.desktop && st.code, none = !st.desktop && !st.code;
    const target = () => (st.setup && st.setup.desktop ? 'desktop' : 'code');
    const addBtn = h('button.pill', { disabled: none, onclick: () => { if (both) { picking = true; draw(); } else setup(st.desktop ? 'desktop' : 'code'); } }, st.ready ? 'Add to Claude again' : 'Add to Claude');
    const createBtn = h('button.pill', { disabled: !st.ready, onclick: () => ask(target()) }, icon('star'), ' ' + T.create);
    // No Claude on this PC: a friendly prompt to get it. Only the download page opens; the person installs it themselves.
    const getClaude = none ? h('div.kfGroup.smGet', null,
      h('b', null, 'First, get Claude'),
      h('p.sub', null, 'Claude isn\'t on this PC yet. Get the free Claude desktop app from Anthropic, sign in, and come back: this page notices it by itself. '
        + 'You\'ll need a Claude account; the desktop app works on every plan, including Free, and a paid plan gives you much more room for designing. Claude Code needs a paid plan (Pro or higher).'),
      h('div.kfRow', null, h('button.pill', { onclick: () => { gettingClaude = true; act('centerpiece', 'skinmakerGetClaude'); toast('Opening claude.com/download in your browser on the PC.'); clearTimeout(timer); timer = setTimeout(load, 5000); } }, icon('download'), ' Get Claude'),
        h('button.pill.quiet', { onclick: () => load() }, 'Check again'),
        gettingClaude ? h('span.sub', null, 'Waiting for Claude to be installed...') : null)) : null;
    const where = none ? '' : 'Found on this PC: ' + [st.desktop && 'Claude Desktop', st.code && 'Claude Code'].filter(Boolean).join(' and ') + '. ';
    const codeMsg = st.codeNote ? h('div.cpMsg' + (st.codeState === 'failed' ? '.bad' : ''), null, icon(st.codeState === 'failed' ? 'warning' : st.codeState === 'running' ? 'download' : 'check'), h('span', null, st.codeNote)) : null;
    wpFill(body,
      h('p.sub.smPrivacy', null, T.privacy),
      h('div.kfSteps', null,
        h('b', null, '1. Add ' + st.name + ' to Claude'),
        getClaude,
        h('p.sub', null, where + (plugin ? 'This adds the plugin guide, with the app\'s security rules, and a small connector that lets your Claude write plugin tiles in this app. ' : 'This adds the skin design guide and a small connector that lets your Claude design keyboard skins in this app. ')
          + 'Claude Desktop asks you to confirm it in its own install window. Putting a skin on the keyboard or installing a plugin always waits for your tap on this PC.'),
        picking ? h('div.kfRow', null, h('span.sub', null, 'Add it to:'), h('button.pill', { onclick: () => setup('desktop') }, 'Claude Desktop'), h('button.pill', { onclick: () => setup('code') }, 'Claude Code'),
          h('button.pill.quiet', { onclick: () => { picking = false; draw(); } }, 'Cancel'))
          : h('div.kfRow', null, addBtn, st.ready ? h('span.sub', null, icon('check'), ' Added' + (st.setup ? ' to ' + Object.keys(st.setup).map((k) => (k === 'desktop' ? 'Claude Desktop' : 'Claude Code')).join(' and ') : '')) : null),
        told ? h('div.cpMsg', null, icon('check'), h('span', null, told)) : null, codeMsg),
      h('div.kfSteps', null,
        h('b', null, '2. ' + T.create),
        idea,
        h('div.kfRow', null, createBtn, st.ready ? (st.setup && st.setup.desktop && st.setup.code
          ? h('button.pill.quiet', { onclick: () => ask(target() === 'desktop' ? 'code' : 'desktop') }, 'Use ' + (target() === 'desktop' ? 'Claude Code' : 'Claude Desktop') + ' instead') : null)
          : h('span.sub', null, none ? 'Get Claude, then add ' + st.name + ' to it (step 1).' : 'Add ' + st.name + ' to Claude first (step 1).')),
        h('p.sub', null, T.after)),
      plugin ? null : h('div.rowHead', null, h('b', null, 'Your AI designs'), h('span.sub', null, 'Kept on this PC. Open one to change it, try it live and build it')),
      plugin ? null : (st.designs || []).length ? h('div.kfList', null, st.designs.map((d) => h('div.kfItem', null, h('div.kfItemHead', null,
        h('b.kfKeysText', null, d.name), h('span.sub', null, new Date(d.at).toLocaleString()),
        h('button.pill', { onclick: () => { stopped = true; at.close(); kfOpen({ kind: 'skinmaker', id: d.id }, d.name); } }, 'Open in editor'),
        h('button.pill.quiet', { onclick: async () => { const r = await act('centerpiece', 'skinmakerForget', { id: d.id }); if (r) { st.designs = r; draw(); } } }, 'Forget')))))
        : h('p.sub', null, 'None yet. Ask Claude for one above.'),
      plugin || typeof cmShareStart !== 'function' ? null : h('div.kfRow', null, h('button.pill.quiet', { onclick: () => { stopped = true; at.close(); cmShareStart(); } }, icon('people'), ' Submit Community Skins via Discord...'),
        h('span.sub', null, 'Built one you like? Share it: the app checks it and saves a package to send to the app\'s maker on Discord.')),
      h('div.kfRow', null, inWidget || plugin ? null : h('button.pill.quiet', { onclick: () => act('centerpiece', 'skinmakerFolder') }, 'Open the folder they are kept in'),
        st.ready ? h('button.pill.quiet', { onclick: async () => { const r = await act('centerpiece', 'skinmakerRemove', { kind: plugin ? 'plugin' : 'skin' }); if (r) { st = r; told = 'Removed: the connector\'s key is deleted, so Claude can no longer reach this app (for skins and plugins alike). You can also remove ' + st.name + ' in Claude\'s Extensions settings, and its uploaded guide on Claude\'s Plugins page.'; draw(); } } }, 'Remove from Claude') : null));
  };
  load();
}

document.head.append(h('style', null, `
.smSheet .kfSteps { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-radius: 16px; background: var(--tile); }
.smSheet .smGet { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--accent); }
.smIdea { width: 100%; box-sizing: border-box; min-height: 74px; padding: 10px 14px; border-radius: 12px; border: 0; color: var(--text); background: var(--bg, rgba(0,0,0,.25)); font: inherit; resize: vertical; }
.smPrivacy { white-space: normal; }
`));

#!/usr/bin/env node
/* Centerpiece Skin Skill and Xeneon Control Center Plugin Skill: one small local MCP server (stdio), started with --skins or
   --plugins, that lets the person's own Claude design interactive skins for the
   Finalmouse Centerpiece keyboard through Xeneon Control Center on this PC.

   - No dependencies and no network except http://localhost:47820 (Xeneon Control Center on this PC).
   - Its key is made by the app when the person taps "Add to Claude", kept in
     %LOCALAPPDATA%\Xeneon Control Center\skin-maker.json, read here at each call and never printed or logged.
   - Designs, previews and built skins stay on this PC. Only what a tool returns reaches the person's Claude conversation.
   - Putting a skin on the keyboard always waits for the person to tap Install in a window on their PC. */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const VERSION = '1.0.0';
const HOST = '127.0.0.1';
const KEY_FILE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Xeneon Control Center', 'skin-maker.json');
const skillDir = (name) => [path.join(__dirname, '..', 'skills', name), path.join(__dirname, 'skills', name)].find((d) => fs.existsSync(d));
// One server for two add-ons: started with --skins (Centerpiece Skin Skill) or --plugins (Xeneon Control Center Plugin Skill).
const MODE = process.argv.includes('--plugins') ? 'plugins' : process.argv.includes('--skins') ? 'skins' : 'all';
const NAME = MODE === 'plugins' ? 'Xeneon Control Center Plugin Skill' : MODE === 'skins' ? 'Centerpiece Skin Skill' : 'Centerpiece Skin Skill and Xeneon Control Center Plugin Skill';
const NOT_ADDED = NAME + ' is not connected to Xeneon Control Center yet. In the app, open '
  + (MODE === 'plugins' ? 'the editor\'s Add screen, tap "Create plugin with AI"' : 'Keyboard skins, Interactive, "Add to Claude · Create skin with AI"') + ', then tap "Add to Claude". Then try again.';
const NOT_RUNNING = 'Xeneon Control Center is not running on this PC. ' + NAME + ' needs it: start it, then try again.';
const TOO_OLD = 'This copy of Xeneon Control Center doesn\'t have Claude skills yet. Update Xeneon Control Center to the latest version '
  + '(the app offers updates from its tray icon, or download it from github.com/HeIIoImJoe/Xeneon-Control-Center/releases), then tap "Add to Claude" in it and try again.';

// With no key, ask the app (without one) whether it has Claude skills at all: apps that do answer with an X-Claude-Skills header.
function whyNotConnected(port) {
  return new Promise((resolve) => {
    const req = http.request({ host: HOST, port: port || 47820, path: '/api/skinmaker/hello', method: 'GET', headers: { Host: 'localhost:' + (port || 47820) } }, (res) => {
      res.resume();
      resolve(res.headers['x-claude-skills'] ? NOT_ADDED : TOO_OLD);
    });
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? NOT_RUNNING : NOT_ADDED));
    req.end();
  });
}

function readKey() {
  try {
    const j = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
    if (typeof j.key === 'string' && j.key.length >= 32) return { key: j.key, port: Number(j.port) || 47820 };
  } catch (e) { /* not added yet */ }
  return null;
}

function call(name, body, timeoutMs) {
  const k = readKey();
  if (!k) return whyNotConnected().then((why) => { throw new Error(why); });
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port: k.port, path: '/api/skinmaker/' + name, method: data ? 'POST' : 'GET',
      // Connect to the loopback address, but name the host as "localhost": the app only answers that name.
      headers: Object.assign({ Host: 'localhost:' + k.port, 'X-Skin-Key': k.key }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* not JSON */ }
        if (res.statusCode === 200 && j) resolve(j.result);
        else if (!res.headers['x-claude-skills']) reject(new Error(TOO_OLD)); // an app without Claude skills (or an older copy) is running
        else reject(new Error((j && j.error) || ('Xeneon Control Center answered ' + res.statusCode + '.')));
      });
    });
    req.setTimeout(timeoutMs || 120000, () => req.destroy(new Error('Xeneon Control Center took too long to answer.')));
    req.on('error', (e) => reject(new Error(e.code === 'ECONNREFUSED' ? NOT_RUNNING : e.message)));
    if (data) req.write(data);
    req.end();
  });
}

// Pictures the design names by file (Claude Code can make them on disk) are read here and sent to the app as data.
function inlineFiles(design) {
  for (const l of (design && Array.isArray(design.layers) ? design.layers : [])) {
    if (!l || typeof l.imageFile !== 'string') continue;
    const f = l.imageFile;
    if (!/\.(png|jpe?g)$/i.test(f)) throw new Error('imageFile must be a .png or .jpg file on this PC.');
    const st = fs.statSync(f);
    if (st.size > 8 * 1024 * 1024) throw new Error(path.basename(f) + ' is over 8 MB.');
    l.image = 'data:image/' + (/\.png$/i.test(f) ? 'png' : 'jpeg') + ';base64,' + fs.readFileSync(f).toString('base64');
    delete l.imageFile;
  }
  return design;
}

function guideText(name) {
  const dir = skillDir(name || 'centerpiece-skin-skill');
  if (!dir) return 'This guide is missing from the connector. Reinstall it from Xeneon Control Center.';
  const parts = [];
  for (const f of ['SKILL.md', 'REFERENCE.md']) {
    try { parts.push(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^---[\s\S]*?---\s*/, '')); } catch (e) { /* optional */ }
  }
  return parts.join('\n\n---\n\n');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });

// Waits up to ~50 s for a build to move on, telling the client as it goes, so a call never runs past a client's time limit.
async function followBuild(progress) {
  let job = await call('job');
  const until = Date.now() + 50000;
  while (job && !job.done && Date.now() < until) {
    progress(job);
    await sleep(3000);
    job = await call('job');
  }
  if (job) progress(job);
  return job;
}

const TOOLS = [
  { name: 'get_design_guide', description: 'START HERE. The full guide to designing Centerpiece keyboard skins: the 1920x550 screen, the design format, key reactions, the 27-30 fps budget, polish and art rules. Read it before saving any design (unless the xeneon-skin-maker skill is already loaded).',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async () => text(guideText('centerpiece-skin-skill')) },
  { name: 'list_skin_options', description: 'Everything a design can use on this PC: layer types, background (ambient) effects, key effects, key names, sprites, Skin Studio scenes and templates to start from, library pictures, limits, and whether Unreal Engine 4.27 is ready to build.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async () => text(await call('catalog')) },
  { name: 'list_designs', description: 'The skin designs saved on this PC (made with Claude), newest first.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async () => text(await call('designs')) },
  { name: 'get_design', description: 'One saved design: its layers (pictures summarised) and effects, to change it.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: true }, run: async (a) => text(await call('design', { id: a.id })) },
  { name: 'save_design', description: 'Create or update a skin design on this PC (give its id to update). The design is checked exactly as a build checks it; errors say what to fix. Format: see get_design_guide. '
      + 'Image layers take svg (an SVG drawing, rasterised on this PC), image (a PNG/JPEG data URL) or imageFile (a path to a .png/.jpg on this PC). Nothing leaves this PC.',
    inputSchema: { type: 'object', properties: { design: { type: 'object', description: '{ id?, name, description, background, base: {kind: none|studio|template|picture, id}, layers: [...], effects: { rules: [...], layers: [...], limit, cap, calm }, credits: [...] }' } }, required: ['design'] },
    run: async (a) => text(await call('save', inlineFiles(a.design), 120000)) },
  { name: 'preview_skin', description: 'Draws a saved design on this PC and returns the picture: four moments (idle, taps on F and J, fast typing, Space and Enter) as quarters, or each full size with full=true, plus a frame-rate budget estimate. Look at it critically before building.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, full: { type: 'boolean', description: 'Four full-size frames stacked (larger picture)' } }, required: ['id'] }, annotations: { readOnlyHint: true },
    run: async (a) => {
      const r = await call('preview', { id: a.id, full: !!a.full }, 180000);
      return { content: [{ type: 'image', data: r.jpeg, mimeType: 'image/jpeg' }, { type: 'text', text: JSON.stringify({ moments: r.moments, budget: r.budget, notes: r.notes, keptAt: 'this PC only' }, null, 2) }] };
    } },
  { name: 'build_skin', description: 'Builds the .pak skin from a saved design with Unreal Engine 4.27 on this PC (2-10 minutes; the first build also prepares the builder). Returns after up to ~50 s with progress; then call build_status until done. The finished skin goes into the app\'s skin library on this PC; nothing is sent to the keyboard.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: async (a, progress) => { await call('build', { id: a.id }); return text(await followBuild(progress)); } },
  { name: 'build_status', description: 'How the current build is going (stage, progress 0-1, error, and result: the library skin id when done). Waits up to ~50 s for it to move on.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async (a, progress) => text(await followBuild(progress)) },
  { name: 'cancel_build', description: 'Stops the build under way.', inputSchema: { type: 'object', properties: {} }, run: async () => { await call('cancel', {}); return text('Stopped.'); } },
  { name: 'list_keyboard_slots', description: 'The keyboard\'s five skin slots as last read (which one is showing), and the skins built here with Claude that can be put on.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async () => text(await call('slots')) },
  { name: 'install_to_slot', description: 'Asks to put a skin built here with Claude onto a keyboard slot (1-5). ONLY call this after the person has said in this conversation which skin and which slot they want. '
      + 'It never writes by itself: a window opens on their PC and nothing happens unless they tap Install there. Waits up to 2 minutes for their answer. The slot showing now cannot be replaced.',
    inputSchema: { type: 'object', properties: { skin: { type: 'string', description: 'The library skin id from build_status / list_keyboard_slots' }, slot: { type: 'integer', minimum: 1, maximum: 5 } }, required: ['skin', 'slot'] },
    annotations: { destructiveHint: true },
    run: async (a, progress) => {
      let r = await call('install', { skin: a.skin, slot: a.slot });
      const until = Date.now() + 115000;
      while (r && (r.state === 'waiting' || r.state === 'installing') && Date.now() < until) {
        progress({ stage: r.note, progress: r.state === 'installing' ? 0.6 : 0.1 });
        await sleep(2000);
        r = await call('installStatus');
      }
      return text(r);
    } },
  // ---------- Plugins for the app (companion\PluginMaker.cs) ----------
  { name: 'get_plugin_guide', description: 'START HERE for app plugins. The guide to writing Xeneon Control Center plugin tiles: the SDK, every permission, the sandbox and its security rules, and the full SDK reference. Read it before writing any plugin (unless the xeneon-plugin-maker skill is loaded).',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async () => text(guideText('xeneon-plugin-skill')) },
  { name: 'get_plugin_sdk', description: 'The starter plugin\'s files from the app on this PC (manifest.json, index.html, main.js, style.css, bar.html/js, and xcc.js, the SDK helper to copy unchanged) and the permission names the app accepts.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async () => text(await call('pluginSdk')) },
  { name: 'list_plugin_drafts', description: 'Plugin drafts on this PC, and which were installed.',
    inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true }, run: async () => text(await call('pluginDrafts')) },
  { name: 'get_plugin_draft', description: 'A draft\'s files, to change them.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: true }, run: async (a) => text(await call('pluginGet', { id: a.id })) },
  { name: 'save_plugin_draft', description: 'Writes a plugin draft on this PC (not installed) and checks it at once: the app\'s own manifest check plus a code check (no network of its own, no WebRTC, no browser storage, no eval, no obfuscation, no keys in files, only the permissions it uses). '
      + 'files maps paths to text; pictures and fonts as "base64:...". replace=true starts the folder afresh. id is the plugin id (for example com.yourname.weather) and must equal manifest.json\'s id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, files: { type: 'object', additionalProperties: { type: 'string' } }, replace: { type: 'boolean' } }, required: ['id', 'files'] },
    run: async (a) => text(await call('pluginSave', { id: a.id, files: a.files, replace: !!a.replace })) },
  { name: 'check_plugin', description: 'Checks a draft again (manifest and permission lint). Errors must be fixed; installing needs a clean check.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: true }, run: async (a) => text(await call('pluginCheck', { id: a.id })) },
  { name: 'install_plugin', description: 'Asks to install a checked draft as a local plugin (unsigned, on this PC only). ONLY call this after the person asked for it in this conversation. A window on their PC shows its permissions and hosts, and nothing is installed unless they tap Install. '
      + 'Adding its tile in the editor then asks them to Allow its permissions. Waits up to 2 minutes for their answer.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { destructiveHint: true },
    run: async (a) => {
      let r = await call('pluginInstall', { id: a.id });
      const until = Date.now() + 115000;
      while (r && r.state === 'waiting' && Date.now() < until) { await sleep(2000); r = await call('pluginInstallStatus'); }
      return text(r);
    } },
];

// Every tool gets a title and says whether it only reads or makes a change (the directory asks for both).
const TITLES = {
  get_design_guide: 'Skin design guide', list_skin_options: 'Skin options', list_designs: 'List skin designs', get_design: 'Get a skin design',
  save_design: 'Save a skin design', preview_skin: 'Preview a skin', build_skin: 'Build a skin', build_status: 'Skin build status',
  cancel_build: 'Cancel the skin build', list_keyboard_slots: 'List keyboard slots', install_to_slot: 'Put a skin on the keyboard (asks first)',
  get_plugin_guide: 'Plugin guide', get_plugin_sdk: 'Plugin starter files', list_plugin_drafts: 'List plugin drafts', get_plugin_draft: 'Get a plugin draft',
  save_plugin_draft: 'Save a plugin draft', check_plugin: 'Check a plugin draft', install_plugin: 'Install a plugin (asks first)'
};
for (const t of TOOLS) {
  const a = Object.assign({}, t.annotations || {});
  a.title = TITLES[t.name] || t.name;
  // Saving with an id that exists replaces that design or draft, so those count as changes that can't be taken back.
  if (t.name === 'save_design' || t.name === 'save_plugin_draft') a.destructiveHint = true;
  if (a.readOnlyHint !== true) { a.readOnlyHint = false; if (a.destructiveHint === undefined) a.destructiveHint = false; }
  a.openWorldHint = false; // it only talks to Xeneon Control Center on this PC
  t.title = a.title; t.annotations = a;
}
// Keep only this add-on's tools.
for (let i = TOOLS.length - 1; i >= 0; i--) {
  const forPlugins = /plugin/.test(TOOLS[i].name);
  if ((MODE === 'skins' && forPlugins) || (MODE === 'plugins' && !forPlugins)) TOOLS.splice(i, 1);
}

const PROMPTS = MODE === 'plugins' ? [] : [{ name: 'design-skin', description: 'Design an interactive Centerpiece keyboard skin from an idea',
  arguments: [{ name: 'idea', description: 'What the skin should look like and how it should react', required: true }] }];

// ---------- MCP over stdio (newline-delimited JSON-RPC 2.0) ----------

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // notifications (initialized, cancelled) need no answer
  try {
    if (method === 'initialize') {
      return reply(id, {
        protocolVersion: (params && params.protocolVersion) || '2025-06-18',
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: MODE === 'plugins' ? 'xeneon-plugin-skill' : 'centerpiece-skin-skill', title: NAME, version: VERSION },
        instructions: NAME + ' works with the Xeneon Control Center app on this PC. '
          + (MODE !== 'plugins' ? 'It designs interactive skins for the Finalmouse Centerpiece keyboard (1920x550 screen). '
            + 'Call get_design_guide first, then list_skin_options; save_design, preview_skin (look at the picture and improve), build_skin, build_status. '
            + 'Only call install_to_slot when the person asked for that skin in that slot; they confirm on their PC. ' : '')
          + (MODE !== 'skins' ? 'It writes plugin tiles for the app: get_plugin_guide first, then get_plugin_sdk, save_plugin_draft, check_plugin, and install_plugin only when asked (they confirm on their PC). '
            + 'Follow the plugin security rules exactly and refuse to work around the sandbox. ' : '')
          + 'Everything stays on their PC; never suggest uploading skins or plugins anywhere.'
      });
    }
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') return reply(id, { tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) });
    if (method === 'prompts/list') return reply(id, { prompts: PROMPTS });
    if (method === 'prompts/get') {
      const idea = (params && params.arguments && params.arguments.idea) || '';
      return reply(id, { messages: [{ role: 'user', content: { type: 'text', text: 'Design an interactive skin for my Centerpiece keyboard with the Centerpiece Skin Skill. Read get_design_guide first. Save it, show me the preview, and build it when I am happy. Ask before putting it on the keyboard. My idea: ' + idea } }] });
    }
    if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === (params && params.name));
      if (!tool) return fail(id, -32602, 'Unknown tool.');
      const token = params && params._meta && params._meta.progressToken;
      let n = 0;
      const progress = (job) => {
        if (token === undefined || !job) return;
        send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: Math.round((Number(job.progress) || 0) * 100) + (++n) * 0.001, total: 100, message: job.stage || '' } });
      };
      try { return reply(id, await tool.run((params && params.arguments) || {}, progress)); }
      catch (e) { return reply(id, { content: [{ type: 'text', text: e.message }], isError: true }); }
    }
    return fail(id, -32601, 'Method not found.');
  } catch (e) { return fail(id, -32603, e.message); }
}

let buffer = '', pending = 0, ended = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { fail(null, -32700, 'Parse error.'); continue; }
    pending++; handle(msg).finally(() => { pending--; if (ended && !pending) process.exit(0); });
  }
});
process.stdin.on('end', () => { ended = true; if (!pending) process.exit(0); });

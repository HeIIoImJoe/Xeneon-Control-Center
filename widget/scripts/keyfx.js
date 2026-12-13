/* ---------- Interactive keyboard skins (companion\CenterpieceNative.cs) ----------

   A skin the Centerpiece runs by itself, with effects that answer key presses on the keyboard: the same kind of .pak
   Centerpiece Companion's Skin Studio makes, built here with Unreal Engine 4.27 the same way. It starts from a Wallpaper
   Engine scene (its layers, and its own effects where the keyboard has one), a picture skin, a Skin Studio skin, or an
   interactive skin made before; effects can be added on top, from presets or set by hand. Nothing goes to the keyboard
   until the slot picker puts the finished skin on. */

// Studio's key codes, in the order of CP_KEYS (centerpiece.js).
const KF_CODES = ['Escape', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal', 'Backspace',
  'MediaTrackPrevious', 'MediaTrackNext', 'Tab', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight', 'Backslash',
  'MediaPlayPause', 'AudioVolumeMute', 'CapsLock', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote', 'Enter', 'ShiftLeft',
  'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash', 'ShiftRight', 'ArrowUp', 'ControlLeft', 'MetaLeft', 'AltLeft', 'Space', 'AltRight',
  'ContextMenu', 'ControlRight', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
// Key groups: names -> codes. An empty list is every key.
const KF_GROUPS = [['Every key', []], ['Letters', KF_CODES.filter((c) => /^Key[A-Z]$/.test(c))], ['Numbers', KF_CODES.filter((c) => /^Digit/.test(c))],
  ['WASD', ['KeyW', 'KeyA', 'KeyS', 'KeyD']], ['Arrows', ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight']], ['Space', ['Space']], ['Enter', ['Enter']],
  ['Space and Enter', ['Space', 'Enter']], ['Backspace', ['Backspace']]];

const KF_EFFECTS = {
  ripple: ['Ripple', 'A ring of light spreads from the key'],
  shockwave: ['Shockwave', 'A strong ring that bends the picture as it passes'],
  sparkle: ['Sparks', 'Glitter bursts out of the key'],
  burst: ['Burst', 'A soft flash of light around the key'],
  heat: ['Glow trail', 'The key glows and fades, leaving a trail as you type'],
  lightning: ['Lightning', 'A bolt strikes at the key'],
  flash: ['Flash', 'The whole screen lights up for a moment'],
  pulse: ['Pulse', 'The whole skin swells with each press'],
  // This app's own reactions (studio\sdk\Device\Tools\device_xcc_effects.py): drawn by the keyboard the same way.
  keyglow: ['Key glow', 'The key itself lights up, then fades: like a backlight'],
  echo: ['Echo rings', 'Three rings ripple out one after another'],
  crosshair: ['Crosshair', 'Thin beams shoot along the key\'s row and column'],
  sweep: ['Row sweep', 'A wave of light runs both ways along the row'],
  pillar: ['Light pillar', 'A beam rises from the key to the top'],
  bloom: ['Bloom', 'Six petals open out of the key and turn'],
  vortex: ['Vortex', 'Spiral arms whirl out of the key'],
  hexwave: ['Hex wave', 'A hexagon of light grows from the key'],
  ember: ['Rising ember', 'A spark drifts up from the key with a trail'],
  nova: ['Supernova', 'A white-hot core, a ring and rays: a big hit'],
  glitch: ['Glitch', 'Bars of light jump sideways, like a broken signal'],
  soundwave: ['Sound wave', 'A wave ripples out along the row']
};
// Reactions Skin Studio's preview renderer does not know: the editor draws them itself (kfDrawXcc).
const KF_XCC = new Set(['keyglow', 'echo', 'crosshair', 'sweep', 'pillar', 'bloom', 'vortex', 'hexwave', 'ember', 'nova', 'glitch', 'soundwave']);
const KF_AMBIENT = {
  snow: 'Snow', rain: 'Rain', fireflies: 'Fireflies', stars: 'Stars', particles: 'Rising sparks', aurora: 'Aurora', nebula: 'Nebula', meteors: 'Meteors',
  wave: 'Waves', rings: 'Rings', plasma: 'Plasma', grid: 'Neon grid', lightning: 'Storm flashes', tornado: 'Vortex'
};

// Baked-in presets: one effect each, and whole looks.
const KF_KEY_PRESETS = [
  { label: 'Ripples', rule: { effect: 'ripple', color: '#83efff', strength: 1, duration: 1.4 } },
  { label: 'Shockwave on Space', rule: { effect: 'shockwave', color: '#ffffff', strength: 1.6, duration: 1.2, keys: ['Space'] } },
  { label: 'Sparks', rule: { effect: 'sparkle', color: '#ffd166', strength: 1.2, duration: 1 } },
  { label: 'Glow trail', rule: { effect: 'heat', color: '#ff7a3d', strength: 1, duration: 1.6 } },
  { label: 'Lightning on Enter', rule: { effect: 'lightning', color: '#c6d8ff', strength: 1.4, duration: 0.8, keys: ['Enter'] } },
  { label: 'Soft burst', rule: { effect: 'burst', color: '#ff6fd8', strength: 0.8, duration: 0.9 } },
  { label: 'Flash on Backspace', rule: { effect: 'flash', color: '#ff3b5c', strength: 0.6, duration: 0.4, keys: ['Backspace'] } },
  { label: 'Pulse on WASD', rule: { effect: 'pulse', color: '#83efff', strength: 0.6, duration: 0.5, keys: ['KeyW', 'KeyA', 'KeyS', 'KeyD'] } },
  { label: 'Key glow', rule: { effect: 'keyglow', color: '#7cc8ff', strength: 1, duration: 0.9 } },
  { label: 'Echo rings', rule: { effect: 'echo', color: '#9d7bff', strength: 1, duration: 1.5 } },
  { label: 'Crosshair', rule: { effect: 'crosshair', color: '#5cffb0', strength: 0.9, duration: 0.8 } },
  { label: 'Row sweep', rule: { effect: 'sweep', color: '#00d4ff', strength: 1, duration: 1.1 } },
  { label: 'Light pillar on Space', rule: { effect: 'pillar', color: '#ffe8a3', strength: 1.2, duration: 1.2, keys: ['Space'] } },
  { label: 'Bloom', rule: { effect: 'bloom', color: '#ff7ac8', strength: 1, duration: 1.3 } },
  { label: 'Vortex on Enter', rule: { effect: 'vortex', color: '#8a7dff', strength: 1.2, duration: 1.4, keys: ['Enter'] } },
  { label: 'Hex wave', rule: { effect: 'hexwave', color: '#3dffd8', strength: 1, duration: 1.2 } },
  { label: 'Rising embers', rule: { effect: 'ember', color: '#ff9a3d', strength: 1.1, duration: 1.6 } },
  { label: 'Supernova on Space', rule: { effect: 'nova', color: '#ffffff', strength: 1.3, duration: 1.3, keys: ['Space'] } },
  { label: 'Glitch on Backspace', rule: { effect: 'glitch', color: '#ff3b6b', strength: 1, duration: 0.7, keys: ['Backspace'] } },
  { label: 'Sound wave', rule: { effect: 'soundwave', color: '#00e5ff', strength: 1, duration: 1.2 } }
];
const KF_AMBIENT_PRESETS = [
  { label: 'Snow', layer: { type: 'snow', color: '#ffffff', density: 50, size: 5, speed: 0.8, opacity: 0.85 } },
  { label: 'Rain', layer: { type: 'rain', color: '#9fc6ff', density: 90, size: 28, speed: 1.6, opacity: 0.6 } },
  { label: 'Fireflies', layer: { type: 'fireflies', color: '#ffe58a', density: 24, size: 6, speed: 0.6, opacity: 0.9 } },
  { label: 'Stars', layer: { type: 'stars', color: '#ffffff', density: 60, size: 3, speed: 0.4, opacity: 0.8 } },
  { label: 'Rising sparks', layer: { type: 'particles', color: '#ff9a3d', color2: '#ffd166', density: 40, size: 4, speed: 1, opacity: 0.9 } },
  { label: 'Aurora', layer: { type: 'aurora', color: '#3dffb5', color2: '#a787ff', density: 40, size: 40, speed: 0.5, opacity: 0.55 } },
  { label: 'Meteors', layer: { type: 'meteors', color: '#ffffff', density: 8, size: 6, speed: 1.2, opacity: 0.9 } }
];
const KF_LOOKS = [
  { label: 'Neon typing', rules: [{ effect: 'ripple', color: '#00e5ff', strength: 1.1, duration: 1.3 }, { effect: 'sparkle', color: '#ff3df2', strength: 1, duration: 0.9, keys: KF_GROUPS[1][1] },
    { effect: 'shockwave', color: '#ffffff', strength: 1.5, duration: 1.1, keys: ['Space', 'Enter'] }], layers: [] },
  { label: 'Thunderstorm', rules: [{ effect: 'lightning', color: '#d4e1ff', strength: 1.5, duration: 0.8, keys: ['Space', 'Enter'] }, { effect: 'flash', color: '#cfe0ff', strength: 0.5, duration: 0.35, keys: ['Space'] },
    { effect: 'ripple', color: '#7fb2ff', strength: 0.7, duration: 1.2 }], layers: [{ type: 'rain', color: '#9fc6ff', density: 100, size: 30, speed: 1.8, opacity: 0.55 }] },
  { label: 'Ember forge', rules: [{ effect: 'heat', color: '#ff6a1a', strength: 1.1, duration: 1.8 }, { effect: 'sparkle', color: '#ffc04d', strength: 1.3, duration: 1 }],
    layers: [{ type: 'particles', color: '#ff7a1a', color2: '#ffd166', density: 45, size: 4, speed: 1.1, opacity: 0.9 }] },
  { label: 'Frost', rules: [{ effect: 'ripple', color: '#bfefff', strength: 0.9, duration: 1.6 }, { effect: 'burst', color: '#ffffff', strength: 0.6, duration: 0.8, keys: ['Space'] }],
    layers: [{ type: 'snow', color: '#ffffff', density: 60, size: 5, speed: 0.7, opacity: 0.85 }] },
  { label: 'Firefly night', rules: [{ effect: 'burst', color: '#ffe58a', strength: 0.7, duration: 1.2 }], layers: [{ type: 'fireflies', color: '#ffe58a', density: 28, size: 6, speed: 0.6, opacity: 0.9 }] },
  { label: 'Fireworks', rules: [{ effect: 'sparkle', color: '#ff4d6d', strength: 1.6, duration: 1.2, keys: KF_GROUPS[1][1] }, { effect: 'burst', color: '#ffd166', strength: 1.2, duration: 1, keys: KF_GROUPS[2][1] },
    { effect: 'shockwave', color: '#7cf7ff', strength: 1.8, duration: 1.3, keys: ['Space'] }], layers: [{ type: 'stars', color: '#ffffff', density: 50, size: 3, speed: 0.3, opacity: 0.7 }] },
  { label: 'Backlit', rules: [{ effect: 'keyglow', color: '#ffffff', strength: 0.9, duration: 0.8 }, { effect: 'sweep', color: '#7cc8ff', strength: 0.6, duration: 1, keys: ['Enter'] }], layers: [] },
  { label: 'Synthwave', rules: [{ effect: 'soundwave', color: '#ff3df2', strength: 1, duration: 1.2 }, { effect: 'keyglow', color: '#00e5ff', strength: 0.8, duration: 0.7, keys: KF_GROUPS[1][1] },
    { effect: 'pillar', color: '#ffd166', strength: 1.2, duration: 1.2, keys: ['Space'] }], layers: [{ type: 'grid', color: '#ff3df2', color2: '#3d2bff', density: 40, size: 40, speed: 0.6, opacity: 0.45 }] },
  { label: 'Cyber', rules: [{ effect: 'hexwave', color: '#3dffd8', strength: 0.9, duration: 1.1 }, { effect: 'crosshair', color: '#5cffb0', strength: 0.7, duration: 0.7, keys: KF_GROUPS[2][1] },
    { effect: 'glitch', color: '#ff3b6b', strength: 1, duration: 0.7, keys: ['Backspace', 'Escape'] }, { effect: 'nova', color: '#ffffff', strength: 1.1, duration: 1.1, keys: ['Enter'] }], layers: [] },
  { label: 'Zen garden', rules: [{ effect: 'bloom', color: '#ffb3d9', strength: 0.8, duration: 1.6 }, { effect: 'echo', color: '#bfefff', strength: 0.6, duration: 2, keys: ['Space'] }],
    layers: [{ type: 'fireflies', color: '#ffe0f0', density: 18, size: 5, speed: 0.4, opacity: 0.7 }] },
  { label: 'Campfire', rules: [{ effect: 'ember', color: '#ff9a3d', strength: 1.1, duration: 1.8 }, { effect: 'keyglow', color: '#ff6a1a', strength: 0.7, duration: 1 }],
    layers: [{ type: 'particles', color: '#ff7a1a', color2: '#ffd166', density: 30, size: 3, speed: 0.8, opacity: 0.8 }] },
  { label: 'Deep space', rules: [{ effect: 'vortex', color: '#8a7dff', strength: 1, duration: 1.4, keys: ['Space', 'Enter'] }, { effect: 'nova', color: '#ffffff', strength: 0.9, duration: 1.1, keys: ['Space'] },
    { effect: 'echo', color: '#6f8bff', strength: 0.6, duration: 1.5 }], layers: [{ type: 'nebula', color: '#3d2bff', color2: '#ff3df2', density: 40, size: 40, speed: 0.3, opacity: 0.45 }] }
];

// The editor's own drawing of this app's reactions (the keyboard runs them as shaders, device_xcc_effects.py; this
// follows the same shapes, close enough to judge them). ctx is in skin points (1920 x 550), x and y the key's centre.
function kfDrawXcc(ctx, effect, x, y, p, colour, strength) {
  const fade = Math.pow(1 - p, 1.6), k = clamp(strength, 0.1, 4);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = ctx.fillStyle = colour;
  ctx.shadowColor = colour;
  const alpha = (v) => { ctx.globalAlpha = clamp(v * k, 0, 1); };
  const ring = (r, w) => { if (r <= 0) return; ctx.lineWidth = w; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke(); };
  const glow = (r, a) => { const g = ctx.createRadialGradient(x, y, 0, x, y, r); g.addColorStop(0, colour); g.addColorStop(1, 'transparent'); ctx.fillStyle = g; alpha(a); ctx.fillRect(x - r, y - r, r * 2, r * 2); ctx.fillStyle = colour; };
  const seeded = (n) => { const v = Math.sin(n) * 43758.5453; return v - Math.floor(v); };
  ctx.shadowBlur = 14;
  switch (effect) {
    case 'keyglow': { const w = 88 + p * 32, ht = 80 + p * 28; alpha(0.6 * fade); ctx.shadowBlur = 24; ctx.beginPath(); ctx.roundRect(x - w / 2, y - ht / 2, w, ht, 12); ctx.fill(); break; }
    case 'echo': for (let i = 0; i < 3; i++) { const q = clamp(p * 1.3 - i * 0.15, 0, 1); if (q > 0) { alpha(fade * (1 - i * 0.3)); ring(q * 420, 3); } } break;
    case 'crosshair': { const reach = p * 1500 + 30; alpha(fade); ctx.lineWidth = 2;
      for (const [dx, dy, fall] of [[1, 0, 700], [-1, 0, 700], [0, 1, 260], [0, -1, 260]]) {
        const g = ctx.createLinearGradient(x, y, x + dx * reach, y + dy * reach); g.addColorStop(0, colour); g.addColorStop(Math.min(1, fall / reach), 'transparent'); g.addColorStop(1, 'transparent');
        ctx.strokeStyle = g; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx * reach, y + dy * reach); ctx.stroke();
      }
      ctx.strokeStyle = colour; glow(28, fade); break; }
    case 'sweep': { const front = p * 1700; alpha(0.16 * fade); ctx.fillRect(x - front, y - 30, front * 2, 60); ctx.shadowBlur = 30;
      for (const side of [-1, 1]) { const g = ctx.createRadialGradient(x + side * front, y, 0, x + side * front, y, 60); g.addColorStop(0, colour); g.addColorStop(1, 'transparent'); ctx.fillStyle = g; alpha(fade); ctx.fillRect(x + side * front - 60, y - 60, 120, 120); } break; }
    case 'pillar': { const top = y - p * 720, w = 16 + p * 30; const g = ctx.createLinearGradient(0, y, 0, top); g.addColorStop(0, colour); g.addColorStop(1, 'transparent'); ctx.fillStyle = g; alpha(1.2 * fade); ctx.shadowBlur = 30; ctx.fillRect(x - w / 2, top, w, y - top); break; }
    case 'bloom': { const R = 40 + p * 160, turn = p * 1.3; ctx.beginPath(); for (let a = 0; a <= Math.PI * 2 + 0.01; a += 0.04) { const r = Math.abs(Math.cos((a + turn) * 3)) * R; ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
      alpha(0.22 * fade); ctx.fill(); alpha(fade); ctx.lineWidth = 3; ctx.stroke(); break; }
    case 'vortex': { const reach = 40 + p * 190; ctx.lineWidth = 3;
      for (let n = 0; n < 4; n++) { ctx.beginPath(); for (let r = 2; r < 260; r += 4) { const a = (r * 0.045 - p * 9 + n * Math.PI) / 2; ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
        const g = ctx.createRadialGradient(x, y, 0, x, y, reach * 2.5); g.addColorStop(0, colour); g.addColorStop(1, 'transparent'); ctx.strokeStyle = g; alpha(fade * 1.4); ctx.stroke(); }
      ctx.strokeStyle = colour;
      glow(reach, 0.3 * fade); break; }
    // Flat top and bottom, as the shader's hexagon.
    case 'hexwave': { const R = p * 440; if (R > 0) { ctx.beginPath(); for (let i = 0; i <= 6; i++) { const a = i * Math.PI / 3, r = R / 0.866; ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } alpha(fade); ctx.lineWidth = 3; ctx.stroke(); alpha(0.05 * fade); ctx.fill(); } break; }
    case 'ember': { const hx = x + Math.sin(p * 9) * 14, hy = y - p * 480, life = clamp(1.2 - p, 0, 1); const g = ctx.createLinearGradient(0, y, 0, hy); g.addColorStop(0, 'transparent'); g.addColorStop(1, colour);
      ctx.strokeStyle = g; ctx.lineWidth = 2; alpha(0.6 * life); ctx.beginPath(); ctx.moveTo(x, Math.min(y, hy + 140)); ctx.lineTo(hx, hy); ctx.stroke(); ctx.shadowBlur = 20; alpha(life); ctx.beginPath(); ctx.arc(hx, hy, 6, 0, Math.PI * 2); ctx.fill(); break; }
    case 'nova': { glow(30 + p * 60, 1.4 * Math.pow(1 - p, 2.5)); alpha(0.8 * fade); ring(p * 540, 4 + p * 10); ctx.lineWidth = 2; alpha(fade); const len = 80 + p * 240;
      for (let i = 0; i < 16; i++) { const a = i * Math.PI / 8; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); ctx.stroke(); } break; }
    case 'glitch': { const tick = Math.floor(p * 14); ctx.shadowBlur = 0;
      for (let row = 0; row < 18; row++) { const hh = seeded(row * 12.9898 + tick * 78.233); if (hh < 0.62) continue; const off = (hh - 0.5) * 260 * (1 - p), w = 40 + hh * 140, ry = y - 80 + row * 9;
        alpha(fade * (0.5 + 0.5 * ((hh * 7) % 1)) * (1 - Math.abs(ry - y) / 80)); ctx.fillRect(x + off - w, ry, w * 2, 6); } break; }
    case 'soundwave': { ctx.lineWidth = 3; alpha(fade); ctx.beginPath();
      for (let dx = -900; dx <= 900; dx += 6) { const env = Math.exp(-Math.abs(dx) / (120 + p * 700)); ctx.lineTo(x + dx, y + Math.sin(dx * 0.045 - p * 26) * 60 * env); } ctx.stroke(); break; }
  }
  ctx.restore();
}
const KF_MAX_RULES = 24, KF_MAX_LAYERS = 6;
// Designs saved before Key glow was renamed keep working: its first id (4 letters, h-a-l-o) reads as keyglow.
const kfEffectId = (id) => (id === ['h', 'a', 'l', 'o'].join('') ? 'keyglow' : id);
// Interactive skins are a beta. Making one from a Wallpaper Engine scene is kept off for now (the code stays; set true to offer it).
const KF_BETA = ' (beta)', KF_FROM_WALLPAPER = false;

const kfKeysText = (keys) => {
  if (!keys || !keys.length) return 'Every key';
  const g = KF_GROUPS.find(([, list]) => list.length === keys.length && list.every((c) => keys.includes(c)));
  if (g) return g[0];
  const names = keys.map((c) => CP_NAMES[KF_CODES.indexOf(c)] || c);
  return names.length > 6 ? names.slice(0, 6).join(' ') + ' +' + (names.length - 6) : names.join(' ');
};
// Where each key is on the skin (1920 x 550), from CP_KEYS: for the preview's key presses.
const kfKeyAt = (code) => {
  const k = CP_KEYS[KF_CODES.indexOf(code)];
  return k ? [((k[0] + k[2] / 2) / 1800) * 1920, ((k[1] + 50) / 500) * 550] : [960, 275];
};

// The tools a build needs, and where they stand: the same steps Centerpiece Companion's Skin Studio takes.
function kfToolsBox(onReady) {
  const box = h('div.kfTools');
  let t = null, timer = 0, confirming = false;
  const check = async (fresh) => {
    t = await act('centerpiece', 'nativeTools');
    if (!box.isConnected && fresh !== true) return;
    draw();
    clearTimeout(timer);
    if (t && (t.setup === 'downloading' || t.setup === 'installing')) timer = setTimeout(check, 3000);
  };
  const draw = () => {
    if (!t) return wpFill(box, h('p.cpNote', null, 'Looking for Unreal Engine...'));
    if (t.state === 'ready') {
      onReady(true);
      return wpFill(box, h('div.cpMsg', null, icon('check'), h('span', null, t.prepared ? 'Unreal Engine 4.27 is ready to build interactive skins' + KF_BETA + '.'
        : 'Unreal Engine 4.27 and Microsoft\'s build tools are ready. The first skin also prepares the builder (a few minutes, once).')));
    }
    onReady(false);
    if (t.state === 'nosdk') return wpFill(box, h('div.cpMsg.bad', null, icon('warning'), h('span', null, 'The skin builder\'s files (studio\\sdk) are missing from this app\'s folder. Reinstall the app to get them back.')));
    if (t.state === 'engine') {
      return wpFill(box, h('div.kfSteps', null, h('b', null, 'Interactive skins' + KF_BETA + ' need Unreal Engine 4.27'),
        h('p.sub', null, 'The keyboard runs skins made with Unreal Engine 4.27, as Centerpiece Companion\'s Skin Studio builds them. It is free from Epic Games and about 40 GB. It is only used to build; nothing runs while the skin is on the keyboard.'),
        h('ol', null,
          h('li', null, 'Tap Open Epic Games Launcher (' + (t.launcher ? 'it opens on your PC' : 'Epic\'s download page opens on your PC: install the launcher and sign in') + ').'),
          h('li', null, 'In the launcher: Unreal Engine, then Library, then the + beside Engine Versions.'),
          h('li', null, 'Choose 4.27 (4.27.2) and tap Install. The default options are fine; the Android target is not needed.'),
          h('li', null, 'When it has finished, come back here and tap Check again.')),
        h('div.kfRow', null, h('button.pill', { onclick: () => { act('centerpiece', 'nativeEpic'); toast('Opening it on your PC.'); } }, 'Open Epic Games Launcher'),
          h('button.pill.quiet', { onclick: () => check() }, 'Check again'))));
    }
    // Unreal is there, but the editor tools have to be compiled once: Microsoft's C++ build tools.
    const busy = t.setup === 'downloading' || t.setup === 'installing';
    const missing = [!t.vs && 'the C++ compiler', !t.windowsSdk && 'the Windows SDK', !t.netfx && 'the .NET Framework 4.8 SDK'].filter(Boolean);
    return wpFill(box, h('div.kfSteps', null, h('b', null, 'One more step: Microsoft\'s C++ build tools'),
      h('p.sub', null, 'Unreal Engine 4.27 is installed. To build skins it needs its Skin Studio tools prepared once, which takes Microsoft\'s Visual Studio 2019 C++ build tools'
        + (missing.length ? ' (missing: ' + missing.join(', ') + ')' : '') + '. About 7 GB. The installer comes straight from Microsoft and is checked before it runs; Windows asks you to approve it.'),
      t.setupNote ? h('div.cpMsg' + (t.setup === 'failed' ? '.bad' : ''), null, icon(t.setup === 'failed' ? 'warning' : busy ? 'download' : 'check'), h('span', null, t.setupNote)) : null,
      // Nothing is downloaded until the person has seen what it installs and said yes.
      confirming && !busy ? h('div.kfGroup', null, h('b', null, 'Install Microsoft\'s C++ build tools?'),
        h('p.sub', null, 'About 7 GB on drive C, downloaded from Microsoft. Windows asks you to approve it, and it takes 10 to 30 minutes. It adds these parts of Visual Studio 2019 Build Tools:'),
        h('ul', null, h('li', null, 'MSVC C++ x64/x86 compiler'), h('li', null, 'Windows 10 SDK (10.0.19041)'), h('li', null, '.NET Framework 4.8 SDK and targeting pack')),
        h('p.sub', null, 'They are only used to build skins. You can remove them later from Windows\' Installed apps (Visual Studio Build Tools 2019).'),
        h('div.kfRow', null, h('button.pill', { onclick: async () => { confirming = false; await act('centerpiece', 'nativeSetup'); check(); } }, 'Yes, install'),
          h('button.pill.quiet', { onclick: () => { confirming = false; draw(); } }, 'Not now'))) : null,
      h('div.kfRow', null, busy || confirming ? null : h('button.pill', { onclick: () => { confirming = true; draw(); } }, t.setup === 'failed' ? 'Try again' : 'Install build tools'),
        h('button.pill.quiet', { onclick: () => check() }, 'Check again'))));
  };
  draw();
  check(true);
  return box;
}

// Opens the editor. source: { kind: 'wallpaper', id, rect } | { kind: 'picture', id } | { kind: 'studio', id } | { kind: 'interactive', id }
async function kfOpen(source, title) {
  const at = sheetLayer(true);
  const body = h('div.cpSheet.kfSheet', null, h('p.cpNote', null, 'Reading the ' + (source.kind === 'wallpaper' ? 'wallpaper\'s layers and effects' : 'skin') + '...'));
  const buildBtn = h('button.pill', { disabled: true }, 'Build skin');
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', () => { stopPreview(); at.close(); }), h('b', null, 'Interactive skin' + KF_BETA + (title ? ': ' + title : '')), buildBtn), body);
  let stopPreview = () => {};
  const base = await act('centerpiece', 'nativeBase', { source });
  if (!body.isConnected) return;
  if (!base) { wpFill(body, h('p.cpNote', null, 'This skin could not be opened.')); return; }

  const was = base.effects || {};
  const own = (base.project.rules || []).length;
  const fx = {
    keepOwn: was.keepOwn !== false,
    rules: (was.rules || []).map((r) => ({ ...r, effect: kfEffectId(r.effect), keys: r.keys || [] })),
    layers: (was.layers || []).map((l) => ({ ...l })),
    edits: { ...(was.edits || {}) } // the skin's own layers, changed: id -> { visible, opacity, color, color2, speed, density, size }
  };
  let toolsReady = false, building = false;
  // The keyboard takes 32 reactions and 48 layers in all: the skin's own count too (and the key effects' layer).
  const maxRules = () => Math.max(0, Math.min(KF_MAX_RULES, 32 - (fx.keepOwn ? own : 0)));
  const maxLayers = () => Math.max(0, Math.min(KF_MAX_LAYERS, 47 - (base.project.layers || []).length));
  const nameBox = h('input.kfName', { type: 'text', value: base.name || 'Interactive skin', maxLength: 60, 'aria-label': 'Skin name' });

  // What came across from Wallpaper Engine.
  const rep = base.report;
  const reportBox = rep && (rep.kept.length || rep.changed.length || rep.dropped.length) ? h('details.kfReport', { open: source.kind === 'wallpaper' },
    h('summary', null, h('b', null, 'From the wallpaper'), h('span.sub', null, ' ' + rep.kept.length + ' kept · ' + rep.changed.length + ' changed for the keyboard · ' + rep.dropped.length + ' not carried over')),
    rep.kept.length ? h('div', null, h('b', null, 'Kept'), h('ul', null, rep.kept.map((x) => h('li', null, x)))) : null,
    rep.changed.length ? h('div', null, h('b', null, 'Changed for the keyboard'), h('ul', null, rep.changed.map((x) => h('li', null, x)))) : null,
    rep.dropped.length ? h('div', null, h('b', null, 'Not carried over'), h('ul', null, rep.dropped.map((x) => h('li', null, x)))) : null) : null;
  const ownBox = own ? h('label.wpCheck', null, h('input', { type: 'checkbox', checked: fx.keepOwn, onchange: (e) => { fx.keepOwn = e.target.checked; if (fx.rules.length > maxRules()) toast('With its own reactions kept, ' + maxRules() + ' key effects fit: remove ' + (fx.rules.length - maxRules()) + ' before building.'); changed(); } }),
    ' Keep the ' + (source.kind === 'wallpaper' ? 'wallpaper\'s' : 'skin\'s') + ' own reactions (' + own + (own === 1 ? ' reaction' : ' reactions') + (source.kind === 'wallpaper' ? ', such as ripples where the mouse was' : '') + ')') : null;

  // The live preview: Skin Studio's own renderer, on a PC browser only (the panel's own screen keeps its power for the tiles).
  const stage = h('div.kfStage');
  const stageNote = h('p.sub', null);
  const combined = () => {
    const p = JSON.parse(JSON.stringify(base.project));
    if (!fx.keepOwn) p.rules = [];
    for (const l of p.layers) Object.assign(l, fx.edits[l.id] || {});
    let n = 0;
    for (const l of fx.layers) p.layers.push({ id: 'fxa' + (++n), name: KF_AMBIENT[l.type] || l.type, type: l.type, x: 0, y: 0, width: 1920, height: 550, rotation: 0, opacity: l.opacity == null ? 1 : l.opacity,
      visible: true, locked: false, blend: 'lighter', color: l.color || '#ffffff', color2: l.color2 || '#a787ff', speed: l.speed == null ? 1 : l.speed, density: l.density || 40, size: l.size || 12,
      reactivity: 1, text: '', fontSize: 72, font: 'sans', textAlign: 'center', textVertical: 'center', fontWeight: '600', image: '', seed: 1729, keyframes: [] });
    let carrier = false;
    for (const r of p.rules) if (r.target === 'all' && !['pulse', 'toggle', 'flee', 'investigate', 'launch'].includes(r.effect)) { r.target = 'fx-keys'; carrier = true; }
    for (const r of fx.rules) {
      if (KF_XCC.has(r.effect)) continue; // drawn by kfDrawXcc
      const rule = { id: 'fxr' + (++n), trigger: 'keyDown', key: 'any', target: r.effect === 'pulse' ? 'all' : 'fx-keys', effect: r.effect, color: r.color, strength: r.strength, duration: r.duration };
      if (r.keys && r.keys.length) rule.keys = [...r.keys];
      if (r.effect !== 'pulse') carrier = true;
      p.rules.push(rule);
    }
    if (carrier) p.layers.push({ id: 'fx-keys', name: 'Key effects', type: 'solid', x: 0, y: 0, width: 1920, height: 550, rotation: 0, opacity: 1, visible: true, locked: false, blend: 'lighter',
      color: '#000000', color2: '#000000', speed: 1, density: 40, size: 24, reactivity: 1, text: '', fontSize: 72, font: 'sans', textAlign: 'center', textVertical: 'center', fontWeight: '600', image: '', seed: 1729, keyframes: [] });
    return p;
  };
  let live = null; // { project, events, press }
  const startPreview = () => {
    if (inWidget) {
      const pic = (base.project.layers || []).find((l) => l.type === 'image' && l.image);
      wpFill(stage, pic ? h('img.kfStill', { src: pic.image, alt: '' }) : null);
      setText(stageNote, 'The moving preview shows when the panel is opened in a browser on your PC. The finished skin\'s picture shows here once it is built.');
      return;
    }
    let stopped = false, frame = 0;
    const canvas = h('canvas.kfCanvas', { width: 1920, height: 550, tabIndex: 0, 'aria-label': 'Preview: tap or type to try the key effects' });
    wpFill(stage, canvas);
    setText(stageNote, 'Preview: tap it, or click it and type, to try the effects. The keyboard draws them the same way, at the key you press.');
    stopPreview = () => { stopped = true; cancelAnimationFrame(frame); window.removeEventListener('keydown', onKey); };
    const events = [];
    let clock = 0, last = 0, painted = 0, seq = 0, cost = 0;
    const press = (x, y, key) => {
      if (!live) return;
      const R = window.StudioRender, d = live.project.duration > 0 ? live.project.duration : 12;
      let origins;
      try { origins = R.captureMotionOrigins(live.project, clock % d, [], {}); } catch (e) { origins = undefined; }
      events.push({ id: ++seq, type: 'keyDown', key, x, y, clock, timelineTime: clock % d, origins, strength: 1 });
      while (events.length > 4) events.shift();
    };
    const onKey = (e) => {
      if (!canvas.isConnected || document.activeElement !== canvas || e.repeat) return;
      const code = KF_CODES.includes(e.code) ? e.code : null;
      if (!code) return;
      e.preventDefault();
      const [x, y] = kfKeyAt(code);
      press(x, y, code);
    };
    window.addEventListener('keydown', onKey);
    canvas.addEventListener('pointerdown', (e) => {
      const b = canvas.getBoundingClientRect(), x = ((e.clientX - b.left) / b.width) * 1920, y = ((e.clientY - b.top) / b.height) * 550;
      // The nearest key, so a key-limited effect shows when its key is tapped.
      let best = 'KeyA', dist = 1e9;
      for (const c of KF_CODES) { const [kx, ky] = kfKeyAt(c), dd = (kx - x) ** 2 + (ky - y) ** 2; if (dd < dist) { dist = dd; best = c; } }
      press(x, y, best);
    });
    cpStudioReady().then(() => {
      const tick = (now) => {
        if (stopped) return;
        if (!canvas.isConnected) { stopPreview(); return; }
        frame = requestAnimationFrame(tick);
        if (!live || document.hidden) { last = 0; return; }
        if (last) clock += Math.min(0.1, (now - last) / 1000);
        last = now;
        if (now - painted < Math.max(40, cost * 2)) return;
        painted = now;
        const p = live.project, d = p.duration > 0 ? p.duration : 12;
        const longest = Math.max(3, ...p.rules.map((r) => (Number(r.duration) || 0) + (Number(r.delay) || 0)), ...fx.rules.map((r) => Number(r.duration) || 0));
        while (events.length && clock - events[0].clock > longest) events.shift();
        const t = clock % d;
        const evs = events.map((e) => ({ ...e, time: t - (clock - e.clock) }));
        const ctx = canvas.getContext('2d');
        const want = Math.max(320, Math.min(1920, Math.round(canvas.clientWidth * (window.devicePixelRatio || 1))));
        if (Math.abs(canvas.width - want) > 8) { canvas.width = want; canvas.height = Math.round(want * 550 / 1920); }
        const began = performance.now();
        try {
          ctx.setTransform(canvas.width / 1920, 0, 0, canvas.height / 550, 0, 0);
          window.StudioRender.draw(ctx, p, t, evs, { rules: p.rules, motionTime: clock, duration: d, loop: true, toggleBase: {}, gameTime: clock, gameEvents: events.map((e) => ({ ...e, time: e.clock })) });
          for (const e of events) for (const r of fx.rules) {
            if (!KF_XCC.has(r.effect) || (r.keys.length && !r.keys.includes(e.key))) continue;
            const age = (clock - e.clock) / (r.duration || 1);
            if (age >= 0 && age < 1) kfDrawXcc(ctx, r.effect, e.x, e.y, age, r.color, r.strength);
          }
        } catch (e) { setText(stageNote, 'The preview cannot draw this skin, but it can still be built.'); stopPreview(); return; }
        cost = cost * 0.7 + (performance.now() - began) * 0.3;
      };
      frame = requestAnimationFrame(tick);
      refreshPreview();
    }).catch(() => { stopPreview(); setText(stageNote, 'The preview needs Skin Studio\'s renderer, which was not found. The skin can still be built.'); });
  };
  let previewTimer = 0;
  const refreshPreview = () => {
    if (inWidget || !window.StudioModel) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      try {
        const project = window.StudioModel.validate(combined());
        await window.StudioRender.prepareImages(project);
        live = { project };
      } catch (e) { setText(stageNote, 'Preview: ' + e.message); }
    }, 250);
  };

  // The added effects.
  const rulesBox = h('div.kfList'), layersBox = h('div.kfList'), ownBoxList = h('div.kfList');
  // The skin's own layers (from the wallpaper, the picture or the Skin Studio design): shown or hidden, and their settings.
  const KF_DRAWN = ['snow', 'rain', 'fireflies', 'stars', 'particles', 'aurora', 'nebula', 'meteors', 'wave', 'rings', 'plasma', 'grid', 'lightning', 'tornado', 'fish', 'ripple', 'orbit', 'heatmap', 'rocket'];
  const drawOwn = () => wpFill(ownBoxList, (base.project.layers || []).slice().reverse().map((l) => {
    const e = fx.edits[l.id] || {}, now = { ...l, ...e };
    const set = (k, v) => { fx.edits[l.id] = { ...(fx.edits[l.id] || {}), [k]: v }; changed(false); };
    const tint = l.type !== 'image' && l.type !== 'collection';
    return h('div.kfItem' + (now.visible === false ? '.kfOff' : ''), null,
      h('div.kfItemHead', null, tint ? colour(now.color || '#ffffff', (v) => set('color', v)) : null,
        h('b.kfKeysText', null, l.name || l.type), h('span.sub', null, l.type === 'image' ? 'Picture' : l.type === 'collection' ? 'Scene' : KF_AMBIENT[l.type] || l.type),
        h('label.wpCheck.kfShow', null, h('input', { type: 'checkbox', checked: now.visible !== false, onchange: (ev) => { set('visible', ev.target.checked); drawOwn(); } }), ' Shown')),
      now.visible === false ? null : h('div.kfSliders', null,
        slider('Strength', now.opacity == null ? 1 : now.opacity, 0, 1, 0.05, (v) => set('opacity', v), (v) => Math.round(v * 100) + '%'),
        KF_DRAWN.includes(l.type) ? slider('Speed', now.speed == null ? 1 : now.speed, 0, 8, 0.1, (v) => set('speed', v), (v) => v.toFixed(1)) : null,
        KF_DRAWN.includes(l.type) ? slider('Amount', now.density || 40, 1, 160, 1, (v) => set('density', v), (v) => String(v)) : null,
        KF_DRAWN.includes(l.type) ? slider('Size', now.size || 12, 1, 120, 1, (v) => set('size', v), (v) => String(v)) : null));
  }), h('button.pill.quiet', { onclick: () => { fx.edits = {}; drawOwn(); changed(); } }, 'Undo changes to its layers'));
  const slider = (label, value, min, max, step, set, fmt) => {
    const out = h('span.kfVal', null, fmt(value));
    return h('label.kfSlider', null, h('span', null, label), h('input', { type: 'range', min, max, step, value, oninput: (e) => { set(+e.target.value); setText(out, fmt(+e.target.value)); changed(false); } }), out);
  };
  const colour = (value, set) => h('input.kfColour', { type: 'color', value, 'aria-label': 'Colour', oninput: (e) => { set(e.target.value); changed(false); } });
  const keyPicker = (r, holder) => {
    const board = h('div.kfBoard');
    CP_KEYS.forEach(([x, y, w], i) => {
      const code = KF_CODES[i];
      const b = h('button.cpKey' + (r.keys.includes(code) ? '.on' : ''), { style: { left: x / 18 + '%', top: y / 5 + '%', width: 'calc(' + w / 18 + '% - 6px)', height: 'calc(20% - 6px)' },
        onclick: () => { r.keys = r.keys.includes(code) ? r.keys.filter((c) => c !== code) : [...r.keys, code]; b.classList.toggle('on'); setText(holder, kfKeysText(r.keys)); changed(false); } },
      h('span.cpKeyName', null, CP_NAMES[i]));
      board.append(b);
    });
    return board;
  };
  const drawRules = () => wpFill(rulesBox, fx.rules.map((r, i) => {
    const keysText = h('span', null, kfKeysText(r.keys));
    const pickerSpot = h('div');
    const groups = h('div.kfChips', null, KF_GROUPS.map(([label, list]) => h('button.chip', { onclick: () => { r.keys = [...list]; drawRules(); changed(); } }, label)),
      h('button.chip', { onclick: (e) => { const open = !pickerSpot.childNodes.length; pickerSpot.replaceChildren(...(open ? [keyPicker(r, keysText)] : [])); e.target.closest('.kfItem').classList.toggle('wide', open); } }, 'Choose keys...'));
    return h('div.kfItem', null,
      h('div.kfItemHead', null, colour(r.color, (v) => { r.color = v; }),
        h('select', { 'aria-label': 'Effect', onchange: (e) => { r.effect = e.target.value; drawRules(); changed(); } },
          Object.entries(KF_EFFECTS).map(([k, [label]]) => h('option', { value: k, selected: k === r.effect }, label))),
        h('button.kfRemove', { 'aria-label': 'Remove this effect', onclick: () => { fx.rules.splice(i, 1); drawRules(); changed(); } }, icon('trash'))),
      h('p.sub', null, (KF_EFFECTS[r.effect] || ['', ''])[1]),
      h('p.kfKeysText', null, h('span.sub', null, 'Keys: '), keysText),
      h('div.kfSliders', null, slider('Strength', r.strength, 0.1, 4, 0.1, (v) => { r.strength = v; }, (v) => v.toFixed(1)),
        slider('Lasts', r.duration, 0.1, 6, 0.1, (v) => { r.duration = v; }, (v) => v.toFixed(1) + ' s')),
      groups, pickerSpot);
  }), fx.rules.length ? null : h('p.cpNote', null, 'No key effects added yet. Pick a preset below, or a whole look.'));
  const drawLayers = () => wpFill(layersBox, fx.layers.map((l, i) => h('div.kfItem', null,
    h('div.kfItemHead', null, colour(l.color || '#ffffff', (v) => { l.color = v; }),
      h('select', { 'aria-label': 'Background effect', onchange: (e) => { l.type = e.target.value; changed(); } },
        Object.entries(KF_AMBIENT).map(([k, label]) => h('option', { value: k, selected: k === l.type }, label))),
      h('button.kfRemove', { 'aria-label': 'Remove this effect', onclick: () => { fx.layers.splice(i, 1); drawLayers(); changed(); } }, icon('trash'))),
    h('div.kfSliders', null, slider('Amount', l.density || 40, 1, 160, 1, (v) => { l.density = v; }, (v) => String(v)),
      slider('Size', l.size || 12, 1, 120, 1, (v) => { l.size = v; }, (v) => String(v)),
      slider('Speed', l.speed == null ? 1 : l.speed, 0, 8, 0.1, (v) => { l.speed = v; }, (v) => v.toFixed(1)),
      slider('Strength', l.opacity == null ? 1 : l.opacity, 0.05, 1, 0.05, (v) => { l.opacity = v; }, (v) => Math.round(v * 100) + '%')))),
  fx.layers.length ? null : h('p.cpNote', null, 'None added. These play all the time, over the picture.'));
  const addRule = (rule) => {
    if (fx.rules.length >= maxRules()) { toast('This skin has room for ' + maxRules() + ' added key effects.'); return false; }
    fx.rules.push({ trigger: 'keyDown', ...rule, keys: [...(rule.keys || [])] });
    return true;
  };
  const addLayer = (layer) => {
    if (fx.layers.length >= maxLayers()) { toast('This skin has room for ' + maxLayers() + ' added background effects.'); return false; }
    fx.layers.push({ ...layer });
    return true;
  };
  const presets = h('div.kfGroup', null, h('b', null, 'Add a key effect'),
    h('div.kfChips', null, KF_KEY_PRESETS.map((p) => h('button.chip', { onclick: () => { if (addRule(p.rule)) { drawRules(); changed(); } } }, p.label))),
    h('b', null, 'Add a background effect'),
    h('div.kfChips', null, KF_AMBIENT_PRESETS.map((p) => h('button.chip', { onclick: () => { if (addLayer(p.layer)) { drawLayers(); changed(); } } }, p.label))),
    h('b', null, 'Or a whole look'), h('span.sub', null, 'Adds its effects to what is here'),
    h('div.kfChips', null, KF_LOOKS.map((look) => h('button.chip', { onclick: () => {
      if (fx.rules.length + look.rules.length > maxRules() || fx.layers.length + look.layers.length > maxLayers()) { toast('Remove some effects first: that look would go over the limit.'); return; }
      look.rules.forEach(addRule); look.layers.forEach(addLayer); drawRules(); drawLayers(); changed();
    } }, look.label))),
    h('button.pill.quiet', { onclick: () => { fx.rules = []; fx.layers = []; drawRules(); drawLayers(); changed(); } }, 'Clear added effects'));

  // Build, then the finished skin and the slot picker.
  const buildBox = h('div.kfBuild');
  const tools = kfToolsBox((ok) => { toolsReady = ok; buildBtn.disabled = !ok || building; });
  const changed = (redraw) => { refreshPreview(); };
  const build = async () => {
    if (!toolsReady || building) return;
    building = true; buildBtn.disabled = true;
    const effects = { keepOwn: fx.keepOwn, edits: fx.edits, rules: fx.rules.map((r) => ({ effect: r.effect, trigger: 'keyDown', keys: r.keys, color: r.color, strength: r.strength, duration: r.duration })),
      layers: fx.layers.map((l) => ({ type: l.type, color: l.color, color2: l.color2, density: l.density, size: l.size, speed: l.speed, opacity: l.opacity })) };
    let j = await act('centerpiece', 'nativeBuild', { base: base.base, effects, name: nameBox.value });
    if (!j) { building = false; buildBtn.disabled = !toolsReady; wpFill(buildBox, h('div.cpMsg.bad', null, icon('warning'), h('span', null, 'The build did not start. If the design was put away (the editor was open a long time), close it and open the skin again.'))); return; }
    while (j && !j.done && buildBox.isConnected) {
      wpFill(buildBox, h('div.cpBusy', { style: { '--level': j.progress || 0 } }, h('span', null, j.stage + '... ' + Math.round((j.progress || 0) * 100) + '%')),
        h('div.kfRow', null, h('button.pill.quiet', { onclick: () => act('centerpiece', 'nativeCancel') }, 'Stop'),
          h('span.sub', null, 'Unreal is building it on your PC, at low priority. Usually under a minute; the first one can take a few.')));
      await new Promise((ok) => setTimeout(ok, 1000));
      j = await act('centerpiece', 'nativeJob');
    }
    building = false; buildBtn.disabled = !toolsReady;
    if (!buildBox.isConnected) return;
    if (!j) { wpFill(buildBox, h('div.cpMsg.bad', null, icon('warning'), h('span', null, 'The build\'s progress could not be read. If it finished, the skin is in your keyboard skins; otherwise tap Build skin again.'))); return; }
    if (j.error) { wpFill(buildBox, h('div.cpMsg.bad', null, icon('warning'), h('span', null, j.error))); return; }
    const face = h('span.cpFace.kfDone');
    cpPic('item=' + j.result + '&big=1', face);
    const item = () => ((cpNow() || {}).library || []).find((x) => x.id === j.result) || { id: j.result, name: j.name, ext: 'pak' };
    wpFill(buildBox, h('div.cpMsg', null, icon('check'), h('span', null, '"' + j.name + '" is in your keyboard skins. ' + j.stage + '.')), face,
      h('div.kfRow', null, h('button.pill', { onclick: () => cpInstall(item()) }, 'Put it on the keyboard'),
        h('span.sub', null, 'The keyboard draws it and answers your key presses by itself. This is Unreal\'s picture of its first frame.')));
  };
  buildBtn.onclick = build;

  wpFill(body, tools,
    h('div.kfRow', null, h('label.kfNameLabel', null, h('span.sub', null, 'Name'), nameBox)),
    stage, stageNote, reportBox, ownBox,
    h('div.rowHead', null, h('b', null, 'This skin\'s layers'), h('span.sub', null, 'Top first. Hide any, or change how they look')), ownBoxList,
    h('div.rowHead', null, h('b', null, 'Key effects'), h('span.sub', null, 'Shown at the key you press, up to ' + KF_MAX_RULES)), rulesBox,
    h('div.rowHead', null, h('b', null, 'Background effects'), h('span.sub', null, 'Up to ' + KF_MAX_LAYERS)), layersBox,
    presets, buildBox);
  drawRules(); drawLayers(); drawOwn();
  startPreview();
}

// "Make an interactive skin": from a Skin Studio skin on this PC (Centerpiece Companion's own projects).
async function kfFromStudio() {
  const list = await act('centerpiece', 'nativeStudios');
  openSheet('Interactive skin' + KF_BETA + ' from a Skin Studio skin', async () => [
    { heading: 'Skin Studio skins on this PC', note: list && list.length ? 'Built with your own key effects added' : 'None found. They come with Centerpiece Companion.' },
    ...(list || []).map((s) => ({ title: s.name, icon: 'keyboard', tap: () => kfOpen({ kind: 'studio', id: s.id }, s.name) }))
  ], true);
}

// What is inside a .pak skin, and how it can be changed (CenterpieceNative.cs ReadPak).
async function kfPak(item) {
  const at = sheetLayer(true);
  const body = h('div.cpSheet.kfSheet', null, h('p.cpNote', null, 'Looking inside "' + item.name + '"...'));
  at.node.replaceChildren(h('div.sheetTop', null, press('back', 'Back', at.close), h('b', null, item.name)), body);
  const r = await act('centerpiece', 'nativeRead', { id: item.id });
  if (!body.isConnected) return;
  if (!r) { wpFill(body, h('p.cpNote', null, 'This skin could not be read.')); return; }
  if (r.kind === 'made') { at.close(); kfOpen({ kind: 'interactive', id: item.id }, item.name); return; }
  const row = (label, n) => (n ? h('li', null, n + ' ' + label) : null);
  const what = r.kind === 'studio' ? [h('b', null, 'Made with Skin Studio'),
    h('ul', null, row(r.layers === 1 ? 'layer' : 'layers', r.layers), row(r.pictures === 1 ? 'picture' : 'pictures', r.pictures), row('particle layers', r.particles), row('materials', r.materials), row('files in all', r.files))]
    : r.kind === 'unreal' ? [h('b', null, 'Made directly in Unreal Engine'),
      h('ul', null, row('files', r.files), row(r.maps === 1 ? 'map' : 'maps', r.maps), row('Blueprints', r.blueprints), row('particle systems', r.niagara), row('materials', r.materials), row('textures', r.textures), row('sounds', r.sounds)),
      r.roots && r.roots.length ? h('p.sub', null, 'Folders: ' + r.roots.map((x) => x.name + ' (' + x.files + ')').join(', ')) : null]
    : [h('p.cpNote', null, r.note || 'Its contents could not be read.')];
  const canEdit = r.studio
    ? h('div.kfRow', null, h('button.pill', { onclick: () => { at.close(); kfOpen({ kind: 'studio', id: r.studio }, item.name); } }, icon('edit'), ' Change its layers and key effects'),
      h('span.sub', null, 'Opens its Skin Studio design (found on this PC under the same name), and builds a new copy.'))
    : h('p.sub', null, r.kind === 'unreal'
      ? 'Its layers are compiled into the package, so they cannot be changed here. It can still go on the keyboard as it is.'
      : 'Its design is not on this PC: its layers are compiled Blueprints and its pictures are cooked for the keyboard, so they are listed, not changed. Skins made here, and Skin Studio skins whose project is on this PC, can be changed.');
  wpFill(body, h('div.kfGroup', null, ...what), canEdit,
    h('div.kfRow', null, h('button.pill.quiet', { onclick: () => { at.close(); cpInstall(item); } }, 'Put it on the keyboard')));
}

document.head.append(h('style', null, `
.wpInteractive { display: contents; }
.cpBin.cpFx { right: 64px; }
.kfSheet { gap: 12px; }
.kfSheet > * { flex-shrink: 0; }
.kfTools .kfSteps { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border-radius: 16px; background: var(--tile); }
.kfTools ol { margin: 4px 0; padding-left: 22px; display: flex; flex-direction: column; gap: 4px; }
.kfRow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.kfRow .pill { margin: 0; }
.kfNameLabel { display: flex; align-items: center; gap: 10px; flex: 1; }
.kfName { flex: 1; max-width: 520px; padding: 10px 14px; border-radius: 12px; border: 0; color: var(--text); background: var(--tile); font: inherit; }
.kfStage { position: relative; width: 100%; max-width: 1500px; align-self: center; aspect-ratio: 1920 / 550; border-radius: 14px; overflow: hidden; background: #000; }
.kfCanvas, .kfStill { width: 100%; height: 100%; display: block; object-fit: cover; cursor: pointer; outline: none; }
.kfCanvas:focus-visible { box-shadow: inset 0 0 0 3px var(--accent); }
.kfReport { padding: 10px 14px; border-radius: 14px; background: var(--tile); }
.kfReport summary { cursor: pointer; }
.kfReport ul { margin: 4px 0 8px; padding-left: 22px; font-size: 0.9em; }
.kfList { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 10px; }
.kfItem { display: flex; flex-direction: column; gap: 6px; padding: 10px 12px; border-radius: 16px; background: var(--tile); }
.kfItem p { margin: 0; }
.kfItem.kfOff { opacity: 0.55; }
.kfShow { margin-left: auto; }
.kfItem.wide { grid-column: 1 / -1; }
.kfItemHead { display: flex; align-items: center; gap: 10px; }
.kfItemHead select { padding: 8px 10px; border-radius: 10px; border: 0; color: var(--text); background: var(--line); font: inherit; font-weight: 600; }
.kfKeysText { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kfRemove { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; flex: none; margin-left: auto; }
.kfColour { width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; overflow: hidden; background: none; cursor: pointer; flex: none; }
.kfSliders { display: flex; flex-direction: column; gap: 2px; }
.kfSlider { display: grid; grid-template-columns: 80px 1fr 64px; align-items: center; gap: 8px; font-size: 0.9em; }
.kfSlider input { width: 100%; accent-color: var(--accent); }
.kfVal { text-align: right; font-variant-numeric: tabular-nums; }
.kfChips { display: flex; flex-wrap: wrap; gap: 6px; }
.kfChips .chip { padding: 8px 14px; border-radius: 20px; font-weight: 600; background: var(--line); }
.kfGroup { display: flex; flex-direction: column; gap: 8px; padding: 12px 14px; border-radius: 16px; background: color-mix(in srgb, var(--tile) 80%, transparent); }
.kfBoard { position: relative; width: 100%; aspect-ratio: 1800 / 500; container-type: inline-size; }
.kfBuild { display: flex; flex-direction: column; gap: 10px; }
.kfBuild .cpFace.kfDone { width: 100%; max-width: 1500px; aspect-ratio: 1920 / 550; border-radius: 14px; }
`));

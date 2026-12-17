# Skin design format (reference)

Call `save_design` with `{ "design": { ... } }`. To change a design, `get_design`, edit, and save with the same `id`.

```json
{
  "id": "optional; letters, digits, dashes (omit to make a new one)",
  "name": "Bamboo Dawn",
  "description": "Mist in a bamboo grove; dew drops at your keys.",
  "background": "#0b1410",
  "base": { "kind": "none" },
  "layers": [ ...scene layers, bottom first... ],
  "effects": {
    "layers": [ ...ambient layers or sprites, drawn on top (up to 6)... ],
    "rules":  [ ...key reactions (up to 24)... ],
    "limit": 2, "cap": 10, "calm": true
  },
  "credits": [ { "what": "Crane silhouette", "author": "...", "licence": "CC0", "link": "..." } ]
}
```

## base: where the scene starts

- `{ "kind": "none" }`: an empty canvas with `background`, plus your `layers`.
- `{ "kind": "studio", "id": "<id>" }`: a Skin Studio scene that ships with the app (ids in `list_skin_options`
  `bases.studio`); your layers and effects go on top.
- `{ "kind": "template", "id": "aquarium" }` (optionally `"preset": "ai-koi"`): lifelike koi that come to keys.
- `{ "kind": "picture", "id": "<library id>" }`: one of the person's own pictures in the app's library.

## Scene layers (`layers`, up to 16)

Common fields: `type`, `name`, `x`, `y`, `width`, `height` (screen pixels, the screen is 0..1920 x 0..550; default is
the whole screen), `opacity` 0-1, `blend` `source-over` | `lighter` | `screen`, `rotation` degrees.

| type | What it draws | Fields |
|---|---|---|
| `solid` | flat colour | `color` |
| `gradient` | soft two-colour gradient (slowly drifting) | `color`, `color2` |
| `image` | a picture | one of `svg` (an `<svg>` document; drawn at the layer's size on this PC), `image` (`data:image/png;base64,...` or jpeg), `imageFile` (path to a .png/.jpg on this PC). Max 8 MB, 4096 px. |
| `snow` `rain` `fireflies` `stars` `particles` | moving particles | `color`, `color2`, `density` 1-160, `size` 1-120, `speed` 0-8, `seed` |
| `aurora` `nebula` `wave` `rings` `plasma` `grid` `tornado` | procedural patterns (costly full-screen) | `color`, `color2`, `density`, `size`, `speed`, `seed` |
| `meteors` `lightning` | rare events: good idle moments at low `density` | `color`, `density`, `size`, `speed` |

SVG rules: one `<svg>` with `width`/`height` or `viewBox`; shapes, gradients, filters (blur, turbulence) are fine; no
scripts, no event attributes, no links except `#ids` and embedded `data:image` pictures. Draw at the layer's aspect ratio.
A full-screen backdrop SVG is usually `viewBox="0 0 1920 550"`.

## Ambient effect layers (`effects.layers`, up to 6)

Drawn over the scene, full screen, blended as light by default.
`{ "type": "fireflies", "color": "#ffe58a", "color2": "#ffd166", "density": 24, "size": 6, "speed": 0.6, "opacity": 0.9, "seed": 7 }`
Types: snow, rain, fireflies, stars, particles (rising sparks), aurora, nebula, meteors, wave, rings, plasma, grid,
lightning (storm flashes), tornado (vortex). `blend` may be `source-over` to paint instead of add light.

Sprites (the app's own animated pictures, ids in `list_skin_options.sprites`):
`{ "type": "sprite", "model": "butterfly", "count": 5, "motion": "wander", "reaction": "come", "size": 120, "speed": 1 }`
- `count` 1-12, `size` 20-500 px, `speed` 0-4, `spin` -360..360 deg/s, `pulse` 0-1, `tint` colour + `tintAmount` 0-1, `opacity`.
- `motion`: none, float, drift, orbit, wander, swim. `reaction` to keys: none, flee, come (gather at a held key), burst (swell), appear.

## Key reactions (`effects.rules`, up to 24)

`{ "effect": "ripple", "color": "#83efff", "strength": 1, "duration": 1.4, "keys": [], "trigger": "keyDown", "size": 1, "colorMode": "rainbow" }`
- `keys`: key codes (below); empty or missing = every key.
- `trigger`: `keyDown` (default) or `keyUp` (on release: use for payoffs).
- `strength` 0.1-4, `duration` 0.1-6 s, `size` 0.4-2.5, `colorMode` (optional) `rainbow` (by position), `random`, `cycle`.
- Cost: every rule is checked by every pixel on every frame, pressed or not, times `limit`. Aim for 3-6 rules and `limit` 2;
  put several keys in one rule rather than one rule per key.

| effect | Look | Weight |
|---|---|---|
| keyglow | the key itself lights up and fades, like a backlight | light, best for every key |
| ripple | a ring spreads from the key | light |
| burst | a soft flash around the key | light |
| sparkle | glitter bursts out | light |
| heat | the key glows and fades, a trail as you type | medium |
| ember | a spark drifts up with a trail | light |
| ink | a splash with a wobbly edge | light |
| heart, star | a heart floats up / a star grows and turns | light |
| bloom | six petals open and turn | medium |
| frost | ice crystals grow in six branches | medium |
| comet | a comet shoots up and away | medium |
| pillar | a beam rises from the key | medium |
| crosshair | beams along the key's row and column | medium |
| rune | magic circle | medium |
| glitch | bars jump sideways | medium |
| echo | three rings one after another | strong |
| sweep | a wave runs along the row | strong |
| soundwave | a wave ripples along the row | strong |
| hexwave | a hexagon grows | strong |
| vortex | spiral arms | strong |
| shockwave | a strong ring that bends the picture | strong |
| shatter | cracks like breaking glass | strong |
| firework | sparks fly, fall and twinkle | strong |
| nova | white-hot core, ring and rays: a big hit | strong |
| flash | the whole screen lights up | strong, few keys |
| lightning | a bolt strikes at the key | strong, few keys |
| pulse | the whole skin swells | medium |

`limit` 1-4: presses of one effect shown at once (newest first). `cap` 0-64: all effects at once (0 = no limit).
`calm` true: quick presses play smaller/shorter, nearby ones merge, flashes wait for a pause (keep it on).

## Keys (68)

Row 1: Escape Digit1-Digit9 Digit0 Minus Equal Backspace MediaTrackPrevious MediaTrackNext
Row 2: Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash MediaPlayPause AudioVolumeMute
Row 3: CapsLock KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter
Row 4: ShiftLeft KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight ArrowUp
Row 5: ControlLeft MetaLeft AltLeft Space AltRight ContextMenu ControlRight ArrowLeft ArrowDown ArrowRight

Rows are 110 px tall on the screen (row 1 at y 0-110 ... row 5 at y 440-550). Space covers x ~400-1070 at the bottom;
Enter is at x ~1360-1600 in row 3. Useful groups: letters (KeyA-KeyZ), numbers (Digit0-9), WASD, arrows.

## Limits

48 layers and 32 reactions in all (a Studio base's own count too). Pictures up to 8 MB and 4096 px. For fps: one full-screen picture (merge still parts into it), at most one costly full-screen layer, 3-6 key rules.

## Example (a complete, light design)

```json
{ "name": "Ember Lantern", "background": "#120806", "base": { "kind": "none" },
  "layers": [
    { "type": "gradient", "color": "#1a0a06", "color2": "#2a1208" },
    { "type": "image", "name": "Hills", "y": 300, "height": 250, "svg": "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1920 250'><defs><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#3a1a10'/><stop offset='1' stop-color='#120806'/></linearGradient><filter id='n'><feTurbulence baseFrequency='.9' numOctaves='2'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 .8  0 0 0 0 .6  0 0 0 .05 0'/></filter></defs><path d='M0 120 C300 40 520 150 900 80 S1500 30 1920 110 V250 H0Z' fill='url(#g)'/><rect width='1920' height='250' filter='url(#n)'/></svg>" }
  ],
  "effects": {
    "layers": [ { "type": "particles", "color": "#ff7a1a", "color2": "#ffd166", "density": 30, "size": 3, "speed": 0.8, "opacity": 0.8 },
                { "type": "meteors", "color": "#ffd9a0", "density": 3, "size": 5, "speed": 1, "opacity": 0.6 } ],
    "rules": [ { "effect": "keyglow", "color": "#ff8a3d", "strength": 0.8, "duration": 0.9 },
               { "effect": "ember", "color": "#ffb347", "strength": 1, "duration": 1.6, "keys": ["KeyA","KeyS","KeyD","KeyF","KeyJ","KeyK","KeyL"] },
               { "effect": "pillar", "color": "#ffd9a0", "strength": 1.1, "duration": 2.2, "keys": ["Space"] },
               { "effect": "firework", "color": "#ff6a1a", "strength": 1.2, "duration": 1.4, "keys": ["Space", "Enter"], "trigger": "keyUp" } ],
    "limit": 2, "cap": 10, "calm": true },
  "credits": [ { "what": "All art", "author": "drawn by Claude for this skin", "licence": "original" } ] }
```

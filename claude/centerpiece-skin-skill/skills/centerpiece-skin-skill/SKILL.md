---
name: centerpiece-skin-skill
description: Designs interactive skins for the Finalmouse Centerpiece keyboard's 1920x550 screen with the Centerpiece Skin Skill tools (Xeneon Control Center on this PC). Use when the person asks for a keyboard skin, a Centerpiece skin, an interactive or animated keyboard background, or key effects. Covers the design format, key reactions, the 27-30 fps budget, polish and art rules, and the save, preview, build and install steps. Everything stays on the person's PC.
---

# Centerpiece Skin Skill: designing Centerpiece keyboard skins

You design a skin; Xeneon Control Center (the app on this PC) checks it, draws previews, and builds it into a `.pak`
with Unreal Engine 4.27 on this PC. The keyboard then runs it by itself and reacts to key presses with nothing running
on the PC. Exact field lists are in [REFERENCE.md](REFERENCE.md); call `list_skin_options` for what this PC has.

## Privacy: everything stays on this PC

- Designs, pictures, previews and built skins are kept in Xeneon Control Center's data folder on this PC.
- The tools only talk to the app on this PC. Nothing is uploaded or shared. Only what the tools return (design text and
  preview pictures) is in this conversation.
- Never suggest uploading a skin or its pictures anywhere. Sharing is only through the app's own Export button, if the
  person chooses it.

## The screen

- 1920 x 550, under clear keycaps: the keys sit on the picture, so the screen is seen through and between 68 caps. Fine
  detail and anything smaller than a key's gaps gets lost. Large shapes, light and motion read best.
- The keyboard draws the scene at about **0.4 scale (768 x 220)** and smooths it up. One "buffer pixel" is about 2.5
  screen pixels. Lines thinner than ~3 px shimmer or vanish; tiny stars turn into blocks.
- Effects play at the key that was pressed. Key positions are in REFERENCE.md (Space is wide at the bottom, Enter on the right).
- No text, no sound, no music input. Pictures are fine (see Art).

## Workflow

1. `get_design_guide` (if this skill is not loaded) and `list_skin_options`.
2. Write a short concept for the person (3-5 lines): the look, the palette (2-3 colours plus one accent), what a tap,
   typing, Space/Enter and letting go do, and what happens when nobody types.
3. `save_design`. If it errors, the message says what to fix.
4. `preview_skin`, then look at the picture critically against the checklist below. Fix and preview again (up to three
   rounds) before showing the person. Show them the preview and the budget.
5. When they are happy, `build_skin`, then `build_status` until done (2-10 minutes; the first build prepares the builder).
   If Unreal Engine 4.27 is missing, say so: they install it once from Epic Games Launcher (the app guides them).
6. Ask which slot (1-5) they want it in, then `install_to_slot`. A window on their PC asks them to tap Install;
   nothing is written to the keyboard otherwise. Never call it without their clear request in this conversation.
7. Tell them the design also opens in the app (Keyboard skins, Interactive, Make skins with your own Claude, Open in
   editor) where they can try it live, tweak sliders and rebuild.

## Key reactions: plan all of these

The design format reacts to keys going down (`trigger: keyDown`) and coming up (`trigger: keyUp`), per key or group.
Map the five kinds of moment onto that:

- **Tap**: a small, quick reaction at the key (keyglow, ripple, burst, sparkle, ink). Short (0.6-1.4 s), modest strength.
  Every key should do *something*, but the every-key effect must be the cheapest and calmest one.
- **Hold**: there is no hold trigger. Suggest it with a slow, long keyDown effect on the big keys (pillar, rune, bloom at
  1.6-3 s) so holding Space looks like it builds up.
- **Release (payoff)**: a `keyUp` rule on Space, Enter or Backspace gives a satisfying "let go" (nova, firework, shockwave,
  echo). Every design should have at least one release payoff.
- **Slap (3+ keys at once)**: keep `calm: true`. Quick, close presses then merge, play smaller and shorter, and
  screen-wide flashes wait for a pause, so a slap reads as one big hit instead of a mess. Give the big keys one strong effect.
- **Typing rhythm**: `limit` (1-4 presses of one effect at once) and `cap` (total effects, 10 is good) keep fast typing
  smooth. Pick effects that look good overlapping (keyglow, embers, ripples) for every key; keep strong ones
  (shockwave, flash, nova, hexwave, vortex, echo, sweep, soundwave, shatter, firework, lightning) to a few keys.
- **Idle (nobody typing for ~60 s)**: there is no idle trigger, so the scene itself must stay alive: a slow ambient layer
  (aurora, nebula, waves) plus one *rare* event layer (meteors or storm flashes at low density, a sprite that wanders past)
  so that a moment happens now and then. No layer should be completely static.

## The 27-30 fps budget

The keyboard's GPU is the limit; it caps at 30 fps. Measured: full-screen procedural draws can drop to 10-13 fps.
- `preview_skin` returns a budget: **light** keeps ~30 fps, **medium** is fine, **heavy** risks dropping under 27. Aim for
  light or medium; never ship heavy.
- Cheap: solid, gradient, pictures, stars, snow, fireflies, rain, particles (moderate density). Costly: plasma, nebula,
  aurora, waves, rings, grid, tornado over the whole screen, and many big key effects at once.
- At most 2 full-screen costly layers. Prefer a picture or gradient for the scene, then 1-3 light ambient layers on top.
- Limit strong effects to specific keys; keep `calm: true`, `limit` 2, `cap` about 10.

Measured on a real keyboard (fps read off the on-screen meter; idle / typing fast):
| Design | fps |
|---|---|
| One plain background | 29-30 / 28 |
| A wave background, 5 fish sprites, 2 key effects | 24 / 22 |
| Aurora plus wave, 12 sprite copies, 4 key effects | 18-19 / 15 |
| Nebula, plasma, aurora and wave, 38 sprite copies, 48 layers | 12 / 7 |
| Hand-built skins with a cached background and per-frame maths moved out of the pixel pass | 27-30 / 27-30 |
| Rain-on-glass with 3 full-screen bead layers and about 9 texture reads per pixel | 14 / 14 |
| The same, with texture reads only where needed, no sine-based random numbers, drop paths once per frame | 19-20 / 19-20 |
| The same, with where the beads sit baked into a full-size picture (only their timing is maths) | 22-25 / 22-25 |
| The same, with the sliding drops worked out once per frame (accepted: a calm scene) | 26 / 22-24 |
| 24 glowing lanterns, each recomputed per pixel | 29-30 / 18 |
| The same, lanterns placed once per frame, capped at 16, tighter glow and reflection areas | 30 / 30 |
| Metaball liquid metal with the field evaluated 4 times per pixel | 16 / 13 |
| The same, balls placed once per frame, one field pass with a worked-out normal, drawn at 0.5 scale | 30 / 19 (22 in the split) |
| The same, with each ripple and dent limited to the pixels near it | 27-28 / 25 |
| The same, skipping the effect loops when nothing is live, and a cheaper reflection lookup (accepted) | 30 / 26 at worst |
| Shooter test: 2 full-size parallax pictures, 8 figures from lit colour and normal atlases (0.4 draw, full-size present) | 23-24 steady (accepted as the floor) |
| The same shooter with its whole game loop (waves, cover, boss, continue codes), no text layer, no constant tables | 30 steady |
| HD photo scenes (wet window, cracking ice, ink tank) with 14-16 effect slots and a full-size present that grades a picture | 27-29 idle |
| A night-beach scene reading all 32 effect slots per pixel while idle plankton blooms kept them live | 24-26 idle |
| The same, its loop visiting only the live ripples (newest first, count kept by the state) and no sine-based star hash | 28 idle |
| A raked-gravel scene with 11 drifting petals, each working out its own random constants per pixel | 20 idle |
| The same, the petals' constants worked out once when the skin is made (one sine per petal per pixel) | 30 idle |
| A rainy street lit live by 16 neon signs, each sign's light worked out per pixel | 26 idle |
| The same, how far each sign's light reaches baked into a picture (only the signs' brightness is live) | 30 idle |
| Aurora over rendered mountains at a 0.4 draw scale with a full-size present | 22-24 idle |
| The same at a 0.3 draw scale (the aurora is soft, so the lower scale doesn't show) | 30 idle |
| A full-size photo relit live from a baked glow mask (a few texture reads per pixel, no loops), sparks at 0.4 draw | 29-30 idle |
| A full-size photo with a gravel mask, key rings drawn at 0.4 and relit in the present | 29-30 idle |

What these taught:
- Cost follows the work done per pixel, not the number of pixels. Lowering the draw scale alone rarely fixes a slow skin.
- What fixes it: draw anything that changes slowly once (a picture, or a cached background), work out moving things
  once per frame rather than per pixel, skip far-away pixels early, and cap how many glowing or moving things are alive.
- Every sprite copy is a layer and costs frame time: a handful is cheap, a few dozen is not. Prefer fewer, larger sprites.
- Fast typing costs more than idle: plan for the busy moment, not the calm one.
- Slow-moving scenes hide a lower frame rate. 22-26 fps was fine for a calm rain-on-glass scene; anything with fast
  motion (games, quick particles, liquids) needs 27+.
- A full-resolution pass that runs on every pixel is the most expensive place for work. If a skin is equally slow idle
  and busy, the cost is in that always-on base: bake what you can into a picture, even its layout (where raindrops
  can sit), and keep only the timing as maths.
- Every key effect that is alive is checked by every pixel unless it has a bounding test. Give ripples and dents a
  radius and skip pixels outside it, and let them die once they are too faint to see.
- Even empty effect slots cost something if every pixel checks them. Keep a count of live effects once per frame and
  skip the whole loop when it is zero.
- Text and many overlapping glows are among the costliest things.
- A full-size pass that reads two pictures for every pixel and lights sprites from atlases lands near 23-24. For a
  game that will grow, keep headroom from the start: box each sprite by its real width (not its atlas cell), skip a
  picture where the one on top is opaque, and keep steady pacing ahead of peak fps.
- Not about speed, but learned the same way: a live state value tops out at 65,000. Any score or counter that can
  pass that must be stored scaled (a score in thousands: write score/1000, read it back times 1000) or split over two
  cells. A game score that sticks at 65,000 is this.
- Also not about speed: keep constant tables (`static const` arrays) small. The shared libraries already put about 400
  table entries into every material (the key layout and the stroke font), and a design's own `library` adds to every
  material too. Builds with 445 entries in all load (Lumen Siege, Clockwork Atelier). A build with 572 (three tables of
  32, 32 and 108 entries, read at run-time indexes) made the keyboard reboot on load and drop the skin, though the
  cook and the device shader check both passed; the same build without those tables loads at 30 fps. Where the limit
  sits between 445 and 572 isn't known, nor whether size, count or type matters. Work small lookups out with
  arithmetic or a chain of comparisons instead, or read them from a small texture.
- The person can check the real number with "Check fps on keyboard" in the editor. Suggest it for any medium or heavy design.

### Lessons from community skins (taken apart read-only, December 2026)

Two smooth pixel-art games and one beautiful scene that ran badly, all made with this skill plus extra prompting.

Why the scene (a night warehouse) ran badly, and what to do instead:
- **Every key rule is checked by every pixel, all the time**, with up to `limit` presses each. It had 11 or more rules
  at `limit` 4 on one layer: about 300 sin/cos and 500 exp/pow per pixel even with nobody typing. Keep to **3-6
  rules**: one calm every-key effect, plus a few strong ones on named keys. Put several keys in one rule instead of a
  rule per key, and keep `limit` at 2.
- **Six layers over the whole screen at full size**, two of them full-size pictures, the rest see-through. Every
  pixel was shaded six times. Merge everything that doesn't move into **one** picture (one `image` layer with the
  whole backdrop drawn in it), and keep at most one costly full-screen layer.
- **Many particles with glow** cost per particle and again where they overlap. Prefer fewer, smaller ones.

Why the two games ran smoothly (use this when someone asks for a game or anything with lots going on):
- **Pixel art at a fifth of the size**: the game is drawn at 384 x 110 (one game pixel = 5 x 5 screen pixels; a key
  row is 22 game pixels) and shown as crisp blocks. It is a style that reads well through the caps, and costs a
  quarter of the 0.4-scale drawing.
- **One picture holds all the art**: sprites, digits and words are drawn into a single sheet, so text costs one
  picture lookup instead of font maths. Their game tables (wave scripts, which key hits which enemy) were stored in
  that sheet too, never as long constant lists.
- **Work out what moves once per frame**, then draw: each enemy's box is known before drawing, so most of the screen
  never looks at the enemies at all. Draw the nearest thing first and stop at the first solid pixel.
- **No sin/cos/exp in the drawing at all**: animation is flipbook frames picked by time, moods are colour mixes (red
  edges when hit, sepia between rounds), and a scrolling backdrop is one long picture read with an offset.
- **Show the press at once**: a puff or flash at the pressed key, drawn straight from the key event, while the game
  logic catches up.
- **Keep the game's memory small and self-healing** (REEL RUSH kept its whole game in 64 numbers):
  - a marker value plus range checks; anything out of range resets to the title instead of drawing garbage;
  - clamp the frame time (at most 0.1 s) so a stall never jumps the game ahead;
  - read key presses from a short event list with a "handled up to" counter, so a press is used once; a key is held
    while its last press is newer than its last release;
  - timers count up and stop at a cap; the game clock wraps (whole seconds and fraction kept apart);
  - store small whole numbers packed together, with an offset so nothing goes negative;
  - cheap repeatable randomness: `(seed*7 + counter*131) mod 1021`;
  - flipbook effects: `frame = min(floor(age * fps), last)`, with the age taken from the newest key press.

## Polish rules (what makes it look premium, not cheap)

- **Smooth edges across one buffer pixel**: anything drawn should have soft, anti-aliased edges at least ~3 screen px
  wide. In SVG art use filled shapes and strokes of 4 px or more, gradients and blur for glows; avoid 1 px hairlines and
  hard pixel stairs. Big shapes beat fine detail.
- **Dither dark gradients**: dark smooth gradients band visibly on the keyboard. Add fine grain: in SVG a faint
  `feTurbulence` noise overlay (opacity 0.03-0.06), or a sparse stars/particles layer at low opacity over the gradient.
- **A payoff on release** (see above) and **an idle moment** (see above) in every design.
- **Variety, not clones**: vary size, seed, colour and speed between layers so nothing repeats in an obvious pattern;
  avoid uniform dot grids and identical copies.
- **Reactions should belong to the world**: glows, light and matter (ink, embers, frost, water) beat thin graphic UI
  rings. If a ripple looks like a UI overlay, soften it (lower strength, warmer colour, longer duration).
- **Contrast for the caps**: keep the busiest detail away from the key rows' edges and the very top and bottom 20 px; the
  mid-brightness range reads best through the caps. Avoid pure white fields (glare) and pure black voids (looks off).
- **Palette**: 2-3 related colours plus one accent for reactions. Reactions should be brighter than the scene.

## Art rules

- Allowed: your own SVG drawings (AI-made art), CC0 art, CC-BY art with credit, the app's own sprites (see
  `list_skin_options`), and the person's own pictures from the app's library.
- Put every outside source in `credits` (title, author, licence, link). Keep CC-BY credits exactly.
- Never use other people's IP: no brands, logos, game or film characters, mascots, trademarks, real people, or anything
  "in the style of" a named artist or franchise. Make original themes instead.

## Preview checklist (check every preview)

1. Does idle look alive and good with nothing pressed?
2. Do the tap frames show a clear but calm reaction at F and J?
3. Does fast typing stay readable, not a white-out or mess?
4. Do Space and Enter feel like the "big" keys, with a release payoff?
5. Edges soft, no banding in dark areas, nothing tiny or hairline?
6. Budget light or medium?
7. Original art, credits filled in, nothing branded?

## When the tools can't reach the app

The tool's error says which case it is. Pass it on plainly, and don't hunt for buttons or work around it:
- **Not running:** ask the person to start Xeneon Control Center, then try again.
- **No Claude skills yet** (an older copy of the app): ask them to update Xeneon Control Center to the latest version
  (it offers updates from its tray icon, or from the GitHub releases page), then tap **Add to Claude** in it.
- **Not connected:** ask them to tap **Add to Claude** in the app, on the page the error names.
Until then you can still read the guide and write the design or plugin files in the chat, and save them once it is connected.

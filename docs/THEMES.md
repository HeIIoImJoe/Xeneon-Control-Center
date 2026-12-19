# Theme packs

A theme pack restyles every tile on the panel: tile shape and edges, glass, shadows, gradients, fonts for numbers and
labels, meters, rings, graphs, sliders and round buttons. No tile works any differently under a theme.

Choose one in the editor under **Look → Theme**. Each card shows a small rendered sample. Tapping a card applies it
straight away, on the panel as well, and **Revert to the look you had before** goes back to the look you had when you
opened the Look page.

| Theme | What it looks like |
|---|---|
| **Classic** | The original look, with every Look option |
| **Linen** | Clean and flat, light: warm paper white, hairline edges, no shadows, thin meters |
| **Inkwell** | True black for OLED screens: black tiles drawn by a dark hairline, thin numbers, outlined buttons, no glows |
| **Frostline** | Frosted glass over a cool sky or your own background picture, with a bright top edge |
| **Neon Dusk** | A night sky with a magenta horizon: glowing edges, meters from magenta to cyan, upper-case labels |
| **Sorbet** | Soft pastel tiles, light: five tints in turn, thick round meters, white pebble buttons |
| **Phosphor** | A green-screen terminal: monospace, square corners, segmented meters and rings, faint scan lines |
| **Editorial** | Calm and light: white cards with soft shadows on a cool grey, serif titles (Windows' own Sitka), one accent in soft steps, thin meters, regular-weight numbers |
| **Blueprint** | A drafting sheet: deep blue paper under a fine grid, tiles drawn as line work, small upper-case monospace labels, one yellow highlight |
| **Swiss** | Light and bold: white tiles each headed by a heavy black rule, nearly square corners, tight bold titles and figures, one red |
| **Ember** | Warm charcoal lit by a low amber glow: faint warm edges, meters from deep red to amber, light figures, small-capital labels |

## What wins

A theme is a starting point. Applying one sets these Look settings to its own values: colours, corners, spacing,
depth, font and tile opacity. It turns off Glowing tiles and Tinted tiles. It keeps your background picture, video or
wallpaper, text size, Less movement and the screen's transparency.

After that, from strongest to weakest:

1. **A tile's own colours** (Highlight colour and Tile colour in the tile's settings).
2. **Less movement:** it turns off any animation, a theme's included.
3. **Glass, Glowing tiles and Tinted tiles** (Look): they take over the tile's surface and edge from the theme. The
   theme's fonts, meters, graphs and buttons stay. While a theme is on, **Depth** offers the theme's own edges or Glass.
   Frostline is built on glass, so for it Depth offers Glass or Solid tiles.
4. **Everything else you change under Look** (colours, corners, spacing, font, opacity, text size). The theme follows
   your values: change the highlight colour and Neon Dusk's glow and meters change with it.
5. **The theme's style sheet.**
6. **The app's own styles.**

**Your background** is never changed or removed by a theme; it shows behind the theme's tiles. Frostline and Neon Dusk
draw a soft sky behind the tiles, faded by Background opacity, so a see-through panel in iCUE stays see-through. Over
a background picture it only shows where Picture brightness lets it through.

**The idle screen** stays black against burn-in under every theme. A theme only changes its clock's font and tint.

**The top bar** follows the theme: the pill takes the theme's edge, and tiles notched under a wrapping pill draw the
theme's edge along the notch.

**The Centerpiece keyboard overlay** takes the theme's text, highlight and tile colours while a theme is on (companion\Themes.cs); with Classic it keeps its own colours.

**Colour presets** (under the themes on the Look page) change colours only and keep the theme.

## Readability and touch

- **Contrast:** every theme's text, dimmer text, meters and button labels meet WCAG AA on every tile colour it uses.
  Body text is at least 4.5:1, and meters and rings against the tile at least 3:1. `tools/contrast.js` in the staging
  folder checks this.
- **Frostline over a background picture:** its glass is darkened, more as Tile opacity goes down, so text stays AA
  even over a white picture.
- **Touch targets:** themes change no sizes. Buttons stay at least 44 px, and Phosphor's square keys are the same size
  as the round ones.

## Performance

Only the chosen theme's style sheet is loaded. With Classic nothing is loaded and nothing extra runs.

- **No animations:** no theme adds one. Glows, gradients and scan lines are still, so they are drawn once.
- **Frostline:** its blur is 14 px, lighter than the Glass option's 18 px.
- **Inkwell:** draws no shadows or glows at all, so black pixels stay off on OLED.
- **Meters:** draw a meter's fill as one gradient with colour stops at `calc(var(--level) * 100%)`, as main.css does.
  Never size or move a gradient with `background-size` or `background-position`: main.css's `transition: background`
  would then animate every reading at full frame rate. On the Edge that cost 13% of a core, against 2%.

On the Edge, every theme measured 2–4% of a core for the panel's browser, about the same as Classic (4%).

## In layout packs

A layout pack (`.xccpack`) carries the theme along with the look (`theme.json`, key `style`). Opening a pack with
**Use the pack's look** applies its theme. An unknown theme, from a newer version of the app, shows as Classic.

## Making a theme

A theme is `widget\styles\themes\<id>.css` plus an entry in `STYLE_PACKS` in `widget\scripts\themes.js`. The entry
holds the name, a short note, its Look preset (`look`) and the sample card's hints (`card`). The id is lower-case
letters only, which is what layout packs accept.

Every rule in the sheet starts with `:root[data-style="<id>"]`. Rules for the panel go under `#stage`, and the idle
clock under `#idle`. Set the theme variables on `:root[data-style="<id>"]`; plugins receive them:

| Variable | What |
|---|---|
| `--t-edge`, `--t-edge-width` | the tile's edge colour and width (also drawn along the top bar notch) |
| `--t-shadow` | the tile's shadow, or `none` |
| `--t-numbers`, `--t-label` | fonts for numbers and for labels |
| `--t-control` | the background of round buttons that are not lit |
| `--t-meter` | meter thickness |
| `--t-glow` | the glow on lit buttons, or `none` |

Keep tiles' state colours working:

- set `--surface` on `.tile`, not `background` (switches that are on, timers that are done and the like tint
  `--surface`);
- leave `.tile.notched` without box-shadow (its edge is drawn along the notch);
- skip your edge and shadow under `[data-depth="glass"]` and `[data-glow]`, and your background images under
  `[data-gradient]`.

# Plugin SDK

Plugins add your own tiles to Xeneon Control Center without touching the app. A plugin is a folder of HTML, CSS and
JavaScript with a `manifest.json`. It shows in the editor's **Add** screen like any built-in tile.

The quickest start: open **Add** in the editor and choose **Add the starter plugin** (under *Your plugins*). That copies
`docs\plugin-template` to `data\plugins\xcc.starter`, a working "Now playing + CPU" tile. Copy that folder to make your own.

- [How plugins are kept safe](#how-plugins-are-kept-safe)
- [The folder](#the-folder)
- [manifest.json](#manifestjson)
- [Permissions](#permissions)
- [The xcc API](#the-xcc-api)
- [Messages (without xcc.js)](#messages-without-xccjs)
- [Theming](#theming)
- [Sizes on the Xeneon Edge](#sizes-on-the-xeneon-edge)
- [Keyboard add-ins](#keyboard-add-ins)
- [Testing and fixing](#testing-and-fixing)
- [Sharing a plugin](#sharing-a-plugin)
- [Layout packs](#layout-packs)

## How plugins are kept safe

The app's companion can change volume, run your custom buttons and read sign-ins, so every request to it needs a key
that only the panel and the editor hold. Plugins never get that key. Instead:

- **A sealed frame.** Each plugin tile is an `<iframe sandbox="allow-scripts">` without `allow-same-origin`. The plugin
  gets an origin of its own that matches nothing: it cannot read the panel page, its storage, cookies or the key, and it
  cannot open pop-ups, submit forms or navigate the panel.
- **No network of its own.** The companion serves plugin files from `http://localhost:47820/plugins/<id>/` with a
  Content-Security-Policy that allows only that plugin's own files, inline code and `data:` pictures. `fetch`, XHR,
  WebSockets, workers, other frames and pictures from the web are all blocked, and the panel page lets frames show
  nothing but plugins, so a plugin cannot navigate its own frame to another site either. Paths that leave the plugin's
  folder (`..`, encoded slashes, links) are refused.
- **One page per frame.** If a plugin's frame loads a second page (a reload, or a jump to another plugin's files), the
  panel removes the tile's frame and shows "This plugin tried to leave its tile and was stopped".
- **The panel asks on its behalf.** A plugin's first message (`ready`) goes to the panel page by `postMessage`; the answer
  hands it a private channel that every later request uses, so no other page in the frame can borrow its permissions. The
  panel checks each request against the permissions in the manifest **and** the ones you allowed, then makes the call
  itself and passes back only the answer.
- **Your yes, per plugin.** The first time you add a plugin, the editor shows what it asks for and you choose **Allow** or
  **Cancel**. If an update asks for more permissions or new hosts, its tiles stop and ask again.
- **Web requests through the app.** With `network:fetch`, the companion makes the request, only to hosts listed in the
  manifest that you allowed, never to this PC, and to your home network only when the manifest names that address or
  you type the device's address into the tile's settings yourself.
- **Home devices' certificates are yours to approve.** A device on your home network with its own (self-signed)
  certificate works only after you tap **Trust this certificate** on the panel for that plugin and that device. A plugin
  cannot approve one, and websites keep Windows' full certificate check.

What a plugin can still do: use whatever you allowed. **Treat anything a plugin may read as something it could send to the
internet**, even without `network:fetch`: WebRTC (`RTCPeerConnection` reaching a STUN or TURN server) is not covered by
Content-Security-Policy in Chromium, and the panel cannot switch it off for one frame. Only add plugins you trust, as you
would any app, and prefer plugins that ask for little.

## The folder

```
data\plugins\
  com.example.weather\        the folder name is the plugin's id
    manifest.json
    index.html                the entry page (any name, set in the manifest)
    xcc.js                    the SDK helper, copied from docs\plugin-template
    main.js, style.css, icons\...
```

Files are served with these types only: `.html .js .css .json .svg .png .jpg .jpeg .gif .webp .woff .woff2 .ttf .txt`,
each up to 20 MB. File and folder names may use letters, digits, `_`, `-` and dots (no spaces).

## manifest.json

```json
{
  "id": "com.example.hello",
  "name": "Hello",
  "version": "1.0.0",
  "entry": "index.html",
  "description": "Says hello, with the CPU load.",
  "author": "Your name",
  "icon": "star",
  "size": { "w": 3, "h": 2, "min": [2, 2] },
  "permissions": ["metrics:read", "media:read", "media:control", "storage"],
  "hosts": [],
  "settings": [
    { "key": "label", "type": "text", "label": "Label", "default": "Hi" }
  ]
}
```

| Field | Required | What it is |
|---|---|---|
| `id` | yes | Lower-case letters, digits, `.`, `-`, `_`, up to 64. Must equal the folder name. A reverse domain (`com.you.name`) avoids clashes. |
| `name` | yes | Shown in **Add** and the permission prompt. Up to 40 characters. |
| `version` | yes | `1.0.0` style. Raise it when you change files: screens reload the plugin when it changes. |
| `entry` | no | The page to show, inside the folder. Default `index.html`. |
| `description`, `author` | no | Shown in the permission prompt (200 and 60 characters). |
| `icon` | no | One of the app's icon names (for example `star`, `music`, `gauge`, `globe`, `bolt`, `weather`, `game`). |
| `size` | no | Starting size in cells, `w` 2-30 and `h` 2-8, and `min` as `[w, h]`. |
| `permissions` | no | See below. An unknown permission refuses the whole plugin. |
| `hosts` | with `network:fetch` | Hosts it may reach, see `network:fetch`. An entry can also be a device the user names in a setting, see [Devices on your home network](#devices-on-your-home-network). |
| `settings` | no | Up to 30 settings shown in the tile's form in the editor. |
| `barParts` | no | Up to 4 small parts for the panel's top bar. See [Top bar parts](#top-bar-parts). |
| `keyboardAddins` | no | Up to 4 small boxes for a Centerpiece keyboard's screen. See [Keyboard add-ins](#keyboard-add-ins). |
| `needsConnection` | no | Settings the tile cannot work without, such as an API key. See [Needs a connection](#needs-a-connection). |

Any other field refuses the plugin, so a typo never goes unnoticed. If a plugin is refused, the reason shows under
*Your plugins* at the bottom of **Add**.

**Settings** have a `key` (a word of letters, digits and `_`), a `label`, a `default`, and a `type`:

| type | Form control | Notes |
|---|---|---|
| `text` | text box | |
| `number` | number box | |
| `check` | tick box | `true` / `false` |
| `select` | list | `options`: `[["value", "Label"], ...]` or `["a", "b"]` |
| `secret` | hidden text box | For API keys and tokens. Stored in the PC's protected store (Windows DPAPI, `signins.bin`), never in the layout, its backups or layout packs, and never shown again in the editor. Your plugin gets it in `ready` and `settings.get`; `settings.set` on a secret key stores it the same way. |

Each tile has its own settings: the same plugin can be on the panel twice with different settings.

### Needs a connection

If your tile shows nothing useful until the user signs in or pastes a key, say so in the manifest, and the panel asks
for it the same way it does for its own services:

```json
"settings": [
  { "key": "token", "type": "secret", "label": "Acme API token" },
  { "key": "site", "type": "text", "label": "Site name" }
],
"needsConnection": { "label": "Acme", "settings": ["token", "site"] }
```

- `label`: the service's name, up to 40 characters (the plugin's name if left out). The prompt reads "Acme needs connecting".
- `settings`: 1 to 5 keys from your own `settings`. The tile counts as connected once every one of them has a value
  (a `secret` one once it is saved on the PC; a setting with a `default` counts as filled).

When someone adds the tile and a listed setting is empty, the panel asks right away, with **Set up now** and **Later**.
Until they are filled, the tile shows "Acme needs connecting" and a **Set up** button over your page. Both open the
tile's settings, where your fields are, on the PC and on the Edge alike. Your page still loads underneath, so
`ready` and `settings.get` work as usual; show your own empty state too if you like.

## Permissions

| Permission | Lets the plugin | Calls |
|---|---|---|
| `metrics:read` | Read every reading the panel has: CPU, memory, GPU, network, disks, batteries, FPS, iCUE sensors | `xcc.metrics()`, `xcc.on('metrics')` |
| `media:read` | See what Windows is playing (title, artist, position) | `xcc.media()`, `xcc.on('media')` |
| `media:control` | Play/pause, next, previous, seek | `xcc.act('media', ...)` |
| `audio:read` | Speaker and microphone volume and mute, and app volumes | `xcc.audio()`, `xcc.on('audio')` |
| `audio:control` | Change those | `xcc.act('audio', ...)` |
| `actions:run` | List and press the custom buttons the user made in the editor. It cannot make or change commands | `xcc.buttons()`, `xcc.press(id)` |
| `storage` | Save values in its tile's settings | `xcc.settings.set()` |
| `network:fetch` | Web requests to the hosts in `hosts`, made by the app | `xcc.fetch()` |
| `media:stream` | Open a YouTube or Twitch stream in the panel's own player, only when the user taps | `xcc.playStream()` |

Reading its own settings (`xcc.settings.get()`) and the theme needs no permission.

**`network:fetch` hosts**

- `"api.example.com"`: HTTPS on port 443 only.
- `"http://192.168.1.20:8080"` or `"https://nas.local:5001"`: that scheme, host and port exactly. Addresses on your home
  network (192.168.x.x, 10.x.x.x and so on) work only when the manifest lists the address itself. A `.local` name is
  checked like a device address from a setting: it must lead to a private address, and the request goes to that address.
  Over https, either kind may use a certificate the user approves once (see [Devices on your home network](#devices-on-your-home-network)).
- Never this PC (`localhost`, `127.0.0.1`, or a name that leads there), link-local or multicast addresses. A public name
  that resolves to a local address is refused when the request is made.
- `{ "setting": "console", "schemes": ["https"], "ports": [443] }`: a device on the home network at the address the user
  types into that setting. See [Devices on your home network](#devices-on-your-home-network).
- At most 60 requests a minute; request bodies up to 256 KB, answers up to 2 MB, 10 seconds each.
- Redirects are not followed: you get the status and `headers.location`, and your next request is checked again.
- Request headers allowed: `Accept`, `Content-Type`, `Authorization`, `Accept-Language` and `X-...`. No cookies are kept.
- Requests go straight out, not through a system proxy.

## The xcc API

Copy `xcc.js` from `docs\plugin-template` into your folder and load it before your code:

```html
<script src="xcc.js"></script>
<script src="main.js"></script>
```

Every call returns a promise. A refused call rejects with an `Error` whose message says why
(for example `This plugin may not use audio:read.`).

### xcc.ready()

Call once at start.

```js
const info = await xcc.ready();
// info = {
//   plugin: { id, name, version },
//   permissions: ['metrics:read', ...],   // the ones allowed
//   allowed: true,
//   settings: { label: 'Hi' },            // defaults plus the user's choices
//   theme: { mode: 'dark', style: 'classic', vars: { bg, tile, text, accent, ink, radius, gap, font, opacity, scale,
//            muted, line, edge, 'edge-width', shadow, numbers, control, meter, glow } },
//   size: { w: 3, h: 2 },                 // the tile's size in cells
//   editing: false                        // true while the layout is being edited
// }
```

### Readings, media and audio

```js
const list = await xcc.metrics();
// [{ id: 'cpu', name: 'CPU', value: 12, unit: '%', max: 100 }, { id: 'down', name: 'Download', value: 3.2, unit: 'Mb/s', max: null }, ...]

const m = await xcc.media();
// { title, artist, playing: true, position: 61.5, length: 215, shuffle: false, repeat: 'none' } or null

const a = await xcc.audio();
// { out: { name: 'Speakers', volume: 40, muted: false }, in: {...}, apps: [{ id: 'spotify', name: 'Spotify', volume: 100, muted: false, playing: true }] }
```

Reading ids differ between PCs (sensors, disks, batteries); look them up by `id` or `name` and handle a missing one.

### Live updates

```js
xcc.on('metrics', (list) => draw(list));   // about once a second
xcc.on('media', (m) => drawSong(m));       // when it changes
xcc.on('audio', (a) => drawVolume(a));     // when it changes
xcc.on('theme', (t) => {});                // when the look changes (CSS variables update by themselves)
xcc.on('settings', (s) => {});             // when another copy of this tile saves settings
```

Updates arrive while the tile is on screen. Subscribing to an event your plugin may not use rejects.

### Controls

```js
await xcc.act('media', 'toggle');                     // also 'next', 'previous'
await xcc.act('media', 'seek', { value: 90 });        // seconds
await xcc.act('audio', 'volume', { flow: 'out', value: 35 });   // 0-100, flow 'out' (speakers) or 'in' (microphone)
await xcc.act('audio', 'mute', { flow: 'in', value: true });
await xcc.act('audio', 'appVolume', { app: 'spotify', value: 50 });   // app ids from xcc.audio()
await xcc.act('audio', 'appMute', { app: 'spotify', value: true });
```

Nothing else can be called. In particular a plugin cannot run commands, open programs or change Windows settings.

### Custom buttons

```js
const buttons = await xcc.buttons();   // [{ id: 'k3j9x0aa', label: 'Stream mode' }]
await xcc.press(buttons[0].id);        // runs the steps the user gave that button
```

### Live streams

```js
// Call it from a tap handler: the panel plays a stream only right after the user taps in your tile.
button.onclick = () => xcc.playStream({ service: 'youtube', id: 'UCxxxxxxxxxxxxxxxxxxxxxx', title: 'News channel' });
await xcc.playStream({ service: 'youtube', id: 'dQw4w9WgXcQ' });   // a video or live stream by its video id
await xcc.playStream({ service: 'twitch', id: 'nasa' });          // a Twitch channel by its name
```

Needs `media:stream`. The stream opens in the panel's own full-screen player, the same one the Streaming tiles use, with
its mute, volume and Pop out buttons. Your page cannot embed players itself: the sandbox blocks frames.

- `service`: `'youtube'` or `'twitch'`. Nothing else, and never a web address.
- `id`: a YouTube video id (11 characters), a YouTube channel id (`UC` and 22 more characters; plays the channel's
  current live stream, or YouTube's "not live" card), or a Twitch channel name (3 to 25 letters, digits or `_`).
- `title`: optional text for the player's top bar, up to 80 characters.
- It works only from a tile, not a top-bar part, and only within a few seconds of a tap or click in your tile. A call
  without one is refused ("A stream plays only when the user taps to play it."), so never call it on a timer or at start.
  Where the panel's browser cannot tell, it asks the user first, naming your plugin and the stream.
- It plays with sound unless the user turned on Start muted for the Streaming tiles. Ask for a tap that clearly says Play.
- Twitch's player accepts only web pages, so inside iCUE (where the panel is a local file) the player offers Pop out to
  the PC's browser instead. YouTube plays everywhere.
- At most one stream every 2 seconds.

### Settings

```js
const s = await xcc.settings.get();              // or xcc.settings.current
await xcc.settings.set({ lastCity: 'Leeds' });   // needs storage; null removes a value
```

Values are saved in the layout with the tile, up to 16 KB per tile. Keys are words of letters, digits and `_`.
Saving changes the layout, so save when something changes, not every second.

### Web requests

```js
const r = await xcc.fetch('https://api.example.com/v1/status', { headers: { Accept: 'application/json' } });
if (r.ok) { const data = await r.json(); }
// r = { status, ok, type, headers: { location }, body, base64, text(), json() }
// Pictures and other non-text answers come as base64 (base64: true):
const img = await xcc.fetch('https://api.example.com/cover.png');
document.querySelector('img').src = 'data:' + img.type + ';base64,' + img.body;

await xcc.fetch('https://api.example.com/v1/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ a: 1 }) });
```

### Devices on your home network

Routers, consoles and NAS boxes sit at a different address in every home, and most serve HTTPS with a certificate they
made themselves, which Windows does not trust. Two things make them work:

**1. The address comes from a setting.** In `hosts`, name one of your settings instead of an address:

```json
"permissions": ["network:fetch", "storage"],
"hosts": [ { "setting": "console", "schemes": ["https"], "ports": [443] } ],
"settings": [
  { "key": "console", "type": "text", "label": "Console address (for example 192.168.1.1)" },
  { "key": "apiKey", "type": "secret", "label": "API key" }
],
"needsConnection": { "label": "UniFi console", "settings": ["console", "apiKey"] }
```

- `setting`: one of your own `text` settings, with no `default`: the user types the address, and your plugin cannot set
  it (`settings.set` refuses that key).
- `schemes`: `https`, `http` or both (default `https`). `ports`: up to 5 (default 443 for https, 80 for http).
- What the user may type: a private address (`192.168.x.x`, `10.x.x.x`, `172.16.x.x` to `172.31.x.x`, or an IPv6
  address starting `fd`), or a name ending in `.local` that leads to one. `https://` in front and a `/` at the end are
  forgiven; a path or a port is not (the port comes from your manifest).
- Never this PC, link-local (`169.254.x.x`), multicast, `100.64.x.x` or public addresses. The check is made on every
  request, and the request goes to the very address that was checked, so a name cannot be pointed elsewhere in between.
- The permission prompt reads "a device on your home network that you choose in settings (Console address ...)".
- Only the tile asking uses its own setting: two tiles of your plugin can reach two different devices.

**2. The user approves the device's certificate once.** The first request to a device whose certificate Windows does not
trust fails with `err.code === 'cert_unapproved'`. The tile then shows **Approve this device's certificate**, which opens a
sheet with the address, the SHA-256 fingerprint and the dates, and **Trust this certificate** or **Cancel**. Once
trusted, requests from your plugin to that address and port work, even though a self-signed certificate rarely names the
address. If the device later shows a different certificate, the request fails with `cert_changed` and the sheet asks
again, warning that it may be a different device. The user can remove approved certificates in the tile's settings.

- Your plugin cannot approve a certificate. `xcc.approveCertificate(err.cert)` only opens the same sheet, which shows
  what this PC saw. It does not matter what your plugin passes.
- Approvals are kept per plugin and per address, on this PC only: never in the layout, layout packs or backups.
- This applies only to home-network devices: a fixed private address or `.local` name in `hosts`, or an address from a setting. Every
  other host keeps Windows' full certificate check. Plain `http` to a home device works as before when you list it.
- A bar part gets the error too, but cannot open the sheet: approve from the plugin's tile.

A worked example, for a UniFi-style console (the API key goes in a header, never in the address):

```js
const { settings } = await xcc.ready();
async function clients() {
  if (!settings.console || !settings.apiKey) return show('Set the console address and API key in this tile\'s settings.');
  const host = settings.console.replace(/^https?:\/\//, '').replace(/\/$/, '');
  try {
    const r = await xcc.fetch('https://' + host + '/proxy/network/integration/v1/sites', { headers: { 'X-API-KEY': settings.apiKey, Accept: 'application/json' } });
    if (r.status === 401) return show('The console refused the API key.');
    const data = await r.json();
    show(data.data.length + ' sites');
  } catch (err) {
    if (err.code === 'cert_unapproved' || err.code === 'cert_changed') {
      show('Approve the console\'s certificate to continue.');
      xcc.approveCertificate(err.cert).catch(() => {}); // or let the user tap the button on the tile
    } else show(err.message);
  }
}
xcc.on('settings', (s) => { Object.assign(settings, s); clients(); });
clients();
```

Without xcc.js, the `fetch` answer carries `{ status: 0, error: 'cert_unapproved' | 'cert_changed', message, cert: { host,
port, sha256, subject, issuer, from, until } }`, and `{ "call": "cert.ask", "args": { "host", "port" } }` opens the sheet.

## Messages (without xcc.js)

`xcc.js` is a thin wrapper; you can post the messages yourself.

First, `ready`, plugin to panel window (`window.parent.postMessage(message, '*')`), once. `nonce` is the value after
`#xcc=` in your page's address, which the panel puts there for this frame only; read it before changing `location.hash`:

```json
{ "xcc": 1, "id": 1, "call": "ready", "args": { "nonce": "<from location.hash>" } }
```

A `ready` without the right nonce stops the plugin, so a page the frame navigates to never gets the channel.

The panel then posts `{ "xcc": 1, "port": true }` to your window with a `MessagePort` in `event.ports[0]`. Everything after
that, including the answer to `ready`, goes through that port (`port.postMessage(message)` and `port.onmessage`). Requests
other than `ready` sent to the window are ignored, and a second `ready` stops the plugin.

Request, plugin to panel (on the port):

```json
{ "xcc": 1, "id": 7, "call": "metrics", "args": null }
```

Answer, panel to plugin:

```json
{ "xcc": 1, "re": 7, "ok": true, "result": [ ... ] }
{ "xcc": 1, "re": 7, "ok": false, "error": "This plugin may not use metrics:read." }
```

Event, panel to plugin (after `subscribe`):

```json
{ "xcc": 1, "event": "metrics", "data": [ ... ] }
```

| call | args | permission |
|---|---|---|
| `ready` | - | - |
| `subscribe` | `{ event }`: `metrics`, `media`, `audio`, `theme`, `settings` | as the event's data |
| `metrics` / `media` / `audio` | - | `metrics:read` / `media:read` / `audio:read` |
| `act` | `{ service, action, args }` | `media:control` or `audio:control` |
| `buttons` / `press` | - / `{ id }` | `actions:run` |
| `settings.get` / `settings.set` | - / `{ key: value }` | - / `storage` |
| `fetch` | `{ url, method, headers, body }` | `network:fetch` |
| `playStream` | `{ service, id, title }` | `media:stream`, right after a tap |

Only take the port from a message whose `event.source` is `window.parent`. The panel accepts at most 40 requests a second
per tile, each under 300 KB. Do not reload or navigate your page: the tile stops if its frame loads a second page.

## Theming

The panel passes its look in `xcc.ready()` and the `theme` event, and `xcc.js` sets these on your `<html>`:

| Variable | What |
|---|---|
| `--xcc-bg` | the panel's background colour |
| `--xcc-tile` | the tile colour (the tile's own colour if the user set one) |
| `--xcc-text` | text colour |
| `--xcc-accent` | highlight colour (the tile's own if set) |
| `--xcc-ink` | text that reads on the accent colour |
| `--xcc-radius`, `--xcc-gap` | corner radius and gap, e.g. `18px` |
| `--xcc-font` | the panel's font family, quoted |
| `data-mode` on `<html>` | `dark` or `light` |
| `data-style` on `<html>` | the theme pack: `classic`, `linen`, `inkwell`, `frostline`, `neondusk`, `sorbet`, `phosphor`, `editorial`, `blueprint`, `swiss` or `ember` |
| `--xcc-muted`, `--xcc-line` | dimmer text, and the colour of dividers and empty meter tracks |
| `--xcc-edge`, `--xcc-edge-width` | the theme's tile edge: draw it on cards inside your tile to match |
| `--xcc-shadow` | the theme's tile shadow, or `none` |
| `--xcc-numbers` | the theme's font for numbers (readings, clocks) |
| `--xcc-control` | the background of the theme's round buttons that are not lit |
| `--xcc-meter` | the theme's meter thickness, e.g. `4px` |
| `--xcc-glow` | the glow on the theme's lit buttons, or `none` |
| `--xcc-density` | the tile's density from Customise: `compact`, `normal` or `roomy` |
| `--xcc-pad` | padding that matches that density and keeps clear of the tile's edges: `16px 18px`, or `22px 26px` when roomy |
| `--xcc-gap-inner` | space between things inside the tile: `6px` compact, `10px` normal, `16px` roomy |
| `--xcc-text-scale` | the tile's text size from Customise as a number (`0.85`, `1`, `1.2` or `1.45`): multiply your font sizes by it |
| `--xcc-bg-style` | the tile's background from Customise: `theme`, `solid`, `gradient`, `glass`, `image` or `none` |
| `--xcc-icons` | the tile's icon style from Customise: `theme`, `accent`, `soft`, `bold`, `boxed` or `hidden` |

The theme variables come with every theme pack (docs\THEMES.md); with Classic they hold the Classic look's values,
so a plugin can use them without checking which theme is on. Plugins with an older copy of `xcc.js` get the variables
too, since it sets every variable it is sent (only `data-style` needs the new copy).

Each tile can be customised (its accent, background, corners, density, text size and icons): the panel applies the
accent, background and corners around your frame by itself, and sends the rest as the variables above, so a plugin that
uses them looks like the built-in tiles next to it. A tile nobody customised gets the theme's values (`normal`, `1`, `theme`).

The panel draws the tile's background and rounded corners; keep your page's background transparent and use these
variables so the plugin follows every theme:

```css
html, body { margin: 0; height: 100%; background: transparent; color: var(--xcc-text); font-family: var(--xcc-font), sans-serif; }
button { background: var(--xcc-accent); color: var(--xcc-ink); border-radius: var(--xcc-radius); }
body { box-sizing: border-box; padding: var(--xcc-pad, 16px 18px); font-size: calc(16px * var(--xcc-text-scale, 1)); }
.list { display: flex; flex-direction: column; gap: var(--xcc-gap-inner, 10px); }
```

## Sizes on the Xeneon Edge

The Edge is 2560 x 720 pixels. The panel is a grid of cells about 85 pixels square (30 x 8 on the full Edge), with a gap
between tiles. A tile of `w` x `h` cells is roughly `w x 85` by `h x 85` pixels before the gap.

| Size | Pixels (about) | Good for |
|---|---|---|
| 2 x 2 | 170 x 170 | one button or one number |
| 3 x 2 / 4 x 2 | 255-340 x 170 | a reading with a label, a short line of text |
| 5 x 2 / 6 x 2 | 425-510 x 170 | now playing, a few controls |
| 4 x 4 / 6 x 4 | 340-510 x 340 | a list, a small chart |
| 8 x 4 and up | 680+ x 340 | dashboards, maps |

It is a touch screen: make buttons at least 44 pixels, avoid hover-only controls, and use `@media (max-width: ...)` to
drop detail when a tile is small. Users can resize your tile down to `size.min`. Other screens and the floating window
use the same cell size, so design for cells rather than for exact pixels.

## Top bar parts

Besides its tile, a plugin can offer small parts for the panel's **top bar** (the pill or strip that stays put while the
pages swipe). The user adds them from the editor's **Top bar** page, under *Plugins*.

```json
"barParts": [
  { "id": "now", "label": "Now playing", "cells": 3, "page": "bar.html",
    "settings": [ { "key": "short", "type": "check", "label": "Title only" } ] }
]
```

| Field | Notes |
|---|---|
| `id` | A word of letters, digits and `_`, unique in the plugin. |
| `label` | Its name in the editor (the plugin's name goes in front). |
| `cells` | Width in panel cells, 1-8 (default 3). The bar is as wide as its parts. |
| `page` | Its own `.html` page in the plugin's folder (it can share scripts with the tile). |
| `settings` | Like the tile's settings, except `secret` (keep secrets in the plugin's own settings). |

A bar part runs in its own sealed frame with the **same permissions** as the plugin's tile, and the same rules (one page,
no network of its own). `xcc.ready()` tells it where it is: `place` is `"bar"` and `part` is its id. Its settings come in
`ready` and `settings.get`, but it cannot change them: `settings.set` is refused, as they are set in the editor.

Keep it small:

- **Height**: the pill is about 80% of one panel cell, roughly **65 pixels** on the Edge, and a strip is one or two cells
  tall. Use one line, or an icon and a short value. `size` in `ready` is `{ w: cells, h: 1 }`.
- **Width**: `cells x 85` pixels at most, less the pill's padding. Never let text wrap; cut it with an ellipsis.
- **Quiet**: the bar is always on screen. No animation that never stops, no sounds, and nothing personal (names,
  tracking codes) in large text.
- **No device writes without a tap.** A part may show state, but changes (volume, media, buttons) happen only when the
  user taps the part.
- A part shows only once the plugin is allowed: until then the editor shows "needs your OK", and the panel skips it.

## Keyboard add-ins

If the user has a CORSAIR Centerpiece keyboard with the keyboard overlay on, a plugin can offer small **keyboard
add-ins**: boxes the overlay draws on the keyboard's screen, placed and sized by the user in the editor's Centerpiece
page (under *Plugins*). A keyboard add-in is a template, not a page. The app draws it in the overlay's own style and
colours, and your plugin only sends the values to fill in.

```json
"keyboardAddins": [
  { "id": "cpu", "label": "CPU load", "w": 240, "h": 104,
    "template": { "label": "CPU", "value": "{{load}}%", "sub": "{{name}}", "bar": "{{share}}", "tone": "accent" } }
]
```

| Field | Notes |
|---|---|
| `id` | A word of letters, digits and `_`, unique in the plugin. |
| `label` | Its name in the editor (the plugin's name goes in front). |
| `w`, `h` | Starting size in screen pixels (a key is about 107 x 110). `w` 96-960 (default 240), `h` 48-550 (default 104). |
| `template` | `value` (required): the big text. `label`: small text above it. `sub`: a line under it. `bar`: a number from 0 to 1 for a bar along the bottom (leave it out for none). `tone`: `text`, `accent`, `hot`, `good` or `info`, the colour of the value and the bar. |

Each `{{key}}` is filled from the values your plugin last sent:

```js
xcc.keyboard('cpu', { load: 42, name: 'Ryzen 9', share: 0.42 });
```

- Up to 4 add-ins, 20 values each. A value is text, a number or true/false, cut at 60 characters. Keys are words of
  letters, digits and `_`.
- Send at most **once a second**, and only when a value changes. The keyboard's screen is redrawn only when the
  picture changes.
- Values come from your plugin's pages (its tile or a bar part), so they arrive only while one of them is on the panel.
  When nothing has been sent for 2 minutes, every `{{key}}` shows `-`.
- An add-in shows only once the plugin is allowed. If the plugin is turned off or removed, its add-in disappears from
  the keyboard but keeps its place, and comes back with the plugin.
- No permission is needed: an add-in can only show what you send. Keep personal details out of it, as the keyboard's
  screen is in plain sight.
- The keyboard's screen sleeps with the user's screen-sleep setting. Nothing is drawn while it sleeps, and values sent
  meanwhile show when it wakes.

## Testing and fixing

- Edit the files in `data\plugins\<id>`; the panel reloads a plugin when its tile is drawn again (switch page, or raise
  `version` to reload it everywhere).
- Open the editor in Edge or Chrome (the tray icon's *Open editor*), add your tile, and use the browser's developer tools
  (F12): your frame appears in the frame list, with its console and any blocked request ("Refused to connect...") shown.
- If the plugin does not show in **Add**, look under *Your plugins* at the bottom of **Add** for the reason.
- Remember your page cannot use `fetch`, `localStorage`, `indexedDB`, cookies or pictures from the web directly:
  use `xcc.fetch`, `xcc.settings`, and `data:` pictures or files in your folder.

## Sharing a plugin

A plugin is just its folder. To share one, zip the folder (with `manifest.json` at its top level) and publish it, for
example on GitHub. To install, unzip it into `data\plugins` so the folder name is the plugin's id, then add the tile and
review its permissions.

Before you share:

- keep no keys or personal details in the files; use a `secret` setting for anything a user must enter;
- ask only for the permissions you use, and list only the hosts you call;
- raise `version` with each release, so screens reload it.

Layout packs do not carry plugins' files. A pack that uses a plugin lists it, and its tiles say which plugin to install.

## Layout packs

A layout pack (`.xccpack`) shares a whole layout: panels, pages, tiles and folders, the look, and optionally rules. Make
and open them on the editor's **Backups** page (*Export pack*, *Import pack*). Packs are kept in `data\packs`.

Inside, a pack is a ZIP of `pack.json` (format and app version), `layout.json`, `theme.json`, `rules.json` and
`backgrounds\*` pictures.

**Export** copies only what is on an allow-list: each tile's place, size, name, icon and colours, plus the settings its
type declares safe to share (`TILE_SHARE` in `widget\scripts\tiles.js`, or `share: [...]` on a tile type). Never in a pack:

- this PC's key and pairing, and everything in the saved sign-ins (Discord, Xbox, camera addresses, printer codes, web clips);
- device ids: Bluetooth addresses, printer serials, Nanoleaf ids, monitor ids, iCUE sensor ids;
- the `data\*-browser` profiles, panel names (they become *Panel 1*, *Panel 2*), notes, checklists, your town, your teams;
- your custom buttons' commands and rules, unless you tick **Include custom commands**;
- background videos (pictures are included).

After building the pack, the app checks it against every private value on the PC (the key, all saved sign-ins, and the
private fields of the layout and other data files) and refuses to save it if any appears.

**Import** checks the ZIP first: at most 60 MB, known file names only, no paths outside the pack, every file read with a
size limit, pictures checked to really be PNG, JPEG or WebP. It then copies the tiles through the same allow-list, keeps a
backup of your layout, and adds the pack as a new panel or replaces one of yours. Commands in a pack are shown to you and
left out unless you choose to keep them; rules arrive switched off. Afterwards, tiles that need setting up on this PC
(Discord, printers, cameras, lights, plugins, your town) are listed under **Needs connecting** with a button to each.

---
name: xeneon-plugin-skill
description: Writes plugin tiles for Xeneon Control Center (the Xeneon Edge panel app) with its plugin SDK, inside the app's sandbox and security rules, using the Xeneon Control Center Plugin Skill tools on this PC. Use when the person asks for a Xeneon Control Center plugin, a custom tile, a top-bar part or a Centerpiece keyboard add-in for the app. Covers the folder and manifest, every permission, what the sandbox blocks, the rules a plugin must follow, and the draft, check and install steps. Plugins stay on the person's PC.
---

# Xeneon Control Center Plugin Skill: writing plugins

A plugin is a folder of HTML, CSS and JavaScript with a `manifest.json`, shown as a tile on the person's panel. You write
a **draft** on this PC with the tools; the app checks it; it is installed only when the person taps **Install** in a window
on their PC; and adding its tile then asks them to **Allow** its permissions. The full SDK is in [REFERENCE.md](REFERENCE.md).

## Privacy: everything stays on this PC

Drafts and installed plugins live in Xeneon Control Center's data folder on this PC. Nothing is uploaded, published or
shared. Never suggest publishing a plugin unless the person asks; sharing is theirs to do (zip the folder).

## Workflow

1. `get_plugin_guide` (if this skill is not loaded), then `get_plugin_sdk` for the starter files. Don't write or ask for `xcc.js`: the app adds its own copy to every draft when you save.
2. Tell the person in a few lines what the tile shows, its size, **exactly which permissions and hosts it needs and why**,
   and any setting they must fill in (an API key as a `secret` setting, a device address as a `text` setting).
3. `save_plugin_draft` with every file except `xcc.js` (the app puts its own copy in; a changed copy is refused). It is checked at once: fix every error and save again.
4. When it passes, ask the person if they want it installed. Only then `install_plugin`; they confirm on their PC.
5. Tell them: in the editor, **Add**, find the plugin under Plugins, add its tile and choose **Allow**. Changes later:
   save the draft again with a raised `version`, check, install again.

## Security rules (enforced by the app; never try to get around them)

The app's companion can change volume, run commands and read sign-ins, so plugins are sealed off. This is what the app
actually enforces (companion\Plugins.cs and the panel):

- **Sealed frame.** Each tile is a sandboxed iframe (`allow-scripts` only, no same-origin). It cannot read the panel page,
  its storage, cookies or the app's key, and cannot open pop-ups, submit forms or navigate. A frame that loads a second
  page is removed ("This plugin tried to leave its tile and was stopped").
- **No network of its own.** Plugin files are served with a Content-Security-Policy that allows only the plugin's own
  files, inline code and `data:`/`blob:` pictures. `fetch`, XHR, WebSockets, workers, frames and web pictures are blocked.
- **Web requests only through `xcc.fetch`**, with `network:fetch`, made by the app, only to the hosts in the manifest that
  the person allowed. Never this PC (localhost/127.0.0.1), link-local or multicast; home-network addresses only if the
  manifest lists the address or the person types it into a setting. 60 requests a minute, 256 KB bodies, 2 MB answers,
  10 s each, no redirects followed, no cookies kept, only `Accept`, `Content-Type`, `Authorization`, `Accept-Language`
  and `X-...` headers.
- **Every call is checked** against the manifest's permissions **and** the ones the person allowed. More permissions or
  new hosts in an update stop its tiles until they allow again.
- **Files:** only `.html .js .css .json .svg .png .jpg .jpeg .gif .webp .woff .woff2 .ttf .txt`, up to 20 MB each, names
  of letters, digits, `_ - .`; no paths out of the folder, no links. Any unknown manifest field or permission refuses the plugin.
- **Plugins never get the app's key, other services' sign-ins or other plugins' data.** The only secrets a plugin sees are
  the `secret` settings the person types in for that plugin (kept in Windows' protected store, never in layouts or packs).
- **A plugin cannot** run commands, open programs, change Windows settings, read files, or reach the keyboard or other
  devices. The only device-facing things are: media and volume controls (with their permissions), the person's own
  custom buttons (`actions:run`, which can press them but never create or change them), keyboard add-ins, which only
  show text the plugin sends, and `media:stream`, which hands a YouTube or Twitch id (never a web address) to the panel's
  own player, only right after the person taps.

## Rules for every plugin you write

1. **Least permissions.** Ask only for what the code uses, and list only the hosts it calls. The check refuses a
   permission that is asked for but unused, or used but not asked for.
2. **Plain, readable code.** No minified or obfuscated code, no `eval`, `new Function` or string timers, no encoded blobs.
3. **No keys or personal details in files.** API keys and tokens are `secret` settings the person types in. Device
   addresses come from a `text` setting with no default (`hosts: [{ "setting": "..." }]`).
4. **Never try to escape the sandbox.** No WebRTC (`RTCPeerConnection`: the one channel the sandbox cannot block, so the
   app's check refuses it), no `fetch`/XHR/WebSocket, no `localStorage`/cookies/IndexedDB, no frames, pop-ups,
   navigation or web resources.
5. **Refuse requests that break these rules.** If the person asks for something the SDK does not allow (reading files,
   running programs, reaching this PC's services, scraping with their sign-ins, hiding what the plugin does, sending data
   somewhere they did not choose), say plainly that plugins can't do that and offer what is possible. Do not look for a
   way around the sandbox, and do not suggest turning any of it off.
6. **Treat what it reads as shareable.** Anything a plugin can read could reach the internet with `network:fetch`. Don't
   combine `metrics:read`/`media:read`/`audio:read` with `network:fetch` unless the plugin truly needs both, and say why.
7. **Honest manifest.** `description` says what it does and what it sends where.

## Making it look right

- Load `<script src="xcc.js"></script>` before your code (the app adds the file). Call `xcc.ready()` once; use `info.settings` and `info.theme`.
- Use the theme's CSS variables (see REFERENCE.md, Theming) so it matches the panel in every style; no fixed colours for
  backgrounds and text.
- The Edge is a 2560x720 touch screen, cells about 85 px: buttons 44 px or larger, no hover-only controls, use
  `@media (max-width: ...)` to drop detail when small. Pick `size` and `size.min` to fit.
- Top-bar parts and keyboard add-ins follow REFERENCE.md: quiet, one line, nothing personal in large text, no device
  writes without a tap, keyboard values at most once a second.
- Handle missing readings and failed requests with a calm empty state.

## When the tools can't reach the app

The tool's error says which case it is. Pass it on plainly, and don't hunt for buttons or work around it:
- **Not running:** ask the person to start Xeneon Control Center, then try again.
- **No Claude skills yet** (an older copy of the app): ask them to update Xeneon Control Center to the latest version
  (it offers updates from its tray icon, or from the GitHub releases page), then tap **Add to Claude** in it.
- **Not connected:** ask them to tap **Add to Claude** in the app, on the page the error names.
Until then you can still read the guide and write the design or plugin files in the chat, and save them once it is connected.

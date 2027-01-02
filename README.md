# TileDock

A touch control panel for Windows. Control audio, media, Discord, smart lights, cameras and games, and keep an eye on sports, food orders and parcels. It works on any screen and is great on small touchscreens, including the Corsair Xeneon Edge, the HYTE Y70 Touch and USB-C touch bars.

> **TileDock used to be called Xeneon Control Center.** It is the same app, and copies you already have update to it by themselves. A few file names, such as `Xeneon Control Center.exe`, keep the old name for now so those updates keep working.
>
> TileDock is an independent project. It is not made by, affiliated with or endorsed by Corsair. Corsair, Xeneon and iCUE are trademarks of their owner, named here only to say what the app works with.

It can control Windows audio, media, Spotify, YouTube Music, SteelSeries Sonar, Discord, Galaxy Buds, the Insta360 Link webcam, Bambu Lab 3D printers, SteelSeries Moments and NVIDIA game capture, Nanoleaf lights, the Finalmouse Centerpiece keyboard and Finalmouse mice, OBS Studio, Home Assistant, Twitch and Kick, WhatsApp, your Outlook calendar, Wallpaper Engine, Puffco Peak and Proxy, controllers, cameras, your game library, live sports scores, a live world map with news and markets, the space station, earthquakes, IT and security status, a VPN, food deliveries, parcels and more. Pop any tile out onto your desktop, add your own tiles with plugins, play games on the Centerpiece keyboard's screen, and have your own Claude design skins and plugins for you. Use it as a widget in iCUE, on the Xeneon Edge without iCUE, full screen on a Y70 Touch, a touch bar or any other monitor, or as a floating window. You lay the panel out yourself, in an editor in your browser.

Free to use, change and share under the MIT licence (see `LICENSE`). Download the ready-to-run zip from the **[Releases page](https://github.com/HeIIoImJoe/Xeneon-Control-Center/releases/latest)**, or build it yourself from this source (see *Building from source*).

📖 **[Feature guide (PDF)](docs/TileDock-Feature-Guide.pdf)**: every tile and menu, with screenshots.

![Everything TileDock can do](docs/features.jpg)

## Use it your way: with or without iCUE, on any screen

The first time it runs, the app asks how you want to use it. You can change your mind any time from its tray icon.

| | |
|---|---|
| ![The setup window](docs/screenshots/setup-window.jpg) The setup window on first run | ![Full screen on a vertical monitor](docs/screenshots/any-screen-vertical.jpg) Full screen on another monitor: the panel takes its shape |

![A floating window](docs/screenshots/floating-window.jpg)
*A floating window you can move and resize, for a screen without touch.*

- **With iCUE, on the Xeneon Edge.** The panel is a widget in iCUE, as it always was.
- **On the Xeneon Edge, without iCUE.** The app shows the panel on the Edge itself, so iCUE can be closed to save resources. Taps never take the focus from the game or app you are using.
- **Full screen on any other screen.** A HYTE Y70 Touch, a USB-C touch bar, a spare monitor or a vertical one: the panel takes the shape of the screen and re-flows its tiles.
- **A floating window.** Move and resize it; the panel fits itself to it. It can stay on top.

In the tray menu (right-click the icon): **Run the panel without iCUE** turns this on or off, **Show it on** picks the screen or the floating window, **Desktop mode** hides the panel for a while so the screen works as a normal one, **Panel to show** picks which of your layouts it shows, and **Choose how to use it...** opens the setup window again.

### Touch on the right screen

With a second touchscreen, Windows can send your taps to the main monitor instead. To fix it, open Start, type **Calibrate the screen for pen or touch input** and open it (the window is called **Tablet PC Settings**). Choose **Setup**, then **Touch input**. Press **Enter** until the message is on your touch screen, then tap it where it asks.

One layout has one shape. If you use the Edge in iCUE and another screen as well, give the other screen its own panel (**New panel** in the editor) and pick it under **Panel to show**.

**PC readings without iCUE.** CPU load, memory, disks and network work everywhere. NVIDIA graphics cards report their temperature, load, fans, power, clock and memory by themselves. For CPU temperature, fans, other graphics cards and FPS, open **Sensors** in the editor (or hold a tile on the panel) and choose **Set up extra sensors**: it downloads LibreHardwareMonitor, PresentMon and the PawnIO driver from their official releases, checks them, and asks Windows once for permission. It runs quietly in the background, using about 1% of one CPU core. Readings you picked from iCUE before are matched to the new ones by themselves.

## New in 2.61

![Deep Time, a living planet for the Centerpiece](docs/screenshots/deep-time.jpg)

- **Deep Time**, a new skin for the Finalmouse Centerpiece: a small living planet under your keys, with weather, forests, towns, ships and night lights. Tap for rain, hold a key and let go for a volcano, slap for a meteor. No two worlds turn out the same. Download it under **Keyboard skins**, **Included with the app**.

## New in 2.60

![Key actuation with live key depth](docs/screenshots/key-actuation.jpg)
*Live key depth on the Finalmouse Centerpiece, with made-up presses.*

- **Live key depth:** press keys on the Centerpiece and watch them fill up on the panel, with a line where each one counts. Nothing you type is kept.
- **Key presets and undo:** Typing, Gaming and Fastest starting points, and a button that puts your last key change back.
- **Keyboard screen:** a brightness slider, and dimming when the PC is not used (off until you switch it on).
- **Finalmouse mice:** change more from the tile, see the signal, and add, rename or remove profiles.
- **SOCD**, as on Finalmouse's XPANEL site. Some games ban it, so turn it off before you play them.

## New in 2.59

![COD loadouts: a gun's page](docs/screenshots/cod-loadouts.jpg)
*COD loadouts, with made-up guns and numbers.*

- **COD loadouts:** the most used Warzone and Multiplayer builds with every attachment. Star the ones you like, or type in your own.
- **When this happens, do that:** rules such as pausing the music when you lock the PC. They can change lights, sound, voice and scenes, but never press keys or run scripts.
- **New for your tiles:** choose **New** in the editor to see what the tiles you already have can now do. Nothing changes until you switch it on.
- **Match night, House check, routines, time per job, saved light looks** and well over a hundred smaller additions across the tiles.

| | |
|---|---|
| ![Match night](docs/screenshots/match-night.jpg) Match night: your team's game takes over the sport tile | ![House check](docs/screenshots/house-check.jpg) House check: what is unlocked, open or still on |

## World Watch, the space station and earthquakes

![World Watch: the overview map and the sea lanes](docs/screenshots/world-watch.jpg)
*World Watch, with made-up events. Left: the overview, with a time slider and ticker. Right: the main sea lanes.*

**World Watch** is a live map of what is happening in the world. Zoom and pan it, tap a mark or a country for details, and play the last day back on the slider. Pick a view, and it reads only the sources that view needs:

- **Overview:** earthquakes, disasters, storms with their tracks, wildfires, severe weather warnings and reported conflict on one map
- **Conflict** and **Protests:** where the world's news reports them, from the GDELT Project
- **News** headlines from the outlets' own feeds, and **Live** news channels playing on the tile
- **Markets:** currencies and crypto, plus indexes, oil and funds with your own free keys
- **Resources** (power plants), **Military** sites, **Sky** (aircraft and satellites) and **Sea** (the main shipping routes and their chokepoints; a sketch, not live ships)

![ISS Tracker and Live Earthquakes](docs/screenshots/iss-quakes.jpg)

**ISS Tracker** shows where the space station is, who is aboard and when you can next see it pass over. **Live Earthquakes** shows the last day's earthquakes and how it compares with a normal day. Set your location on the tile itself. None of this needs a sign-in.

## Pop tiles out, and make each one yours

![Popping the weather tile out](docs/screenshots/pop-out.jpg)

**Pop out** any tile onto your desktop: **in a window** you can move, resize and minimise, or **pinned on top** with no title bar. Pinned tiles hide while a full-screen game is in front, and **Put back** on the panel returns them.

![Customising one tile](docs/screenshots/customise.jpg)

**Customise** changes one tile on top of your theme: its colour, background (solid, gradient, glass or your own picture), corners, spacing, text size and layout, what a tap or a long press does, and how often it refreshes. You can copy a tile's style to others.

**My looks.** Under **Look** in the editor, save the whole look (theme, colours, background) under a name and keep as many as you like. Switch between them there, from a My looks tile, a button, a rule or the quick menu. **Day and night** switches between two of them by itself, at sunrise and sunset or at times you set.

**Quick menu.** Right-click, or tap with two fingers, anywhere on any page for one small menu: your chosen tiles down the side, and the chosen one's sliders, switches and buttons beside them. Sonar volumes, clip buttons, printer settings and more work without that tile being on the page. The pencil in the menu, or **Quick menu** in the editor, chooses the tiles and their options, or adds actions of your own.

**While you play.** The panel keeps working in games, so you can change the volume or check Discord. Its animations pause while a game or the screensaver is on, and it draws on the graphics chip its screen is plugged into.

## Keyboard skins and games for the Centerpiece

The app comes with 37 interactive skins and games for the Finalmouse Centerpiece keyboard's screen. They react to the keys you press, and the games are played on the keys themselves. Open **Keyboard skins**, look under **Included with the app**, and install one to a slot in one tap. New ones arrive with app updates.

![The keyboard skins sheet with the included skins and games](docs/screenshots/keyboard-skins.jpg)

| Name | Type | Features |
|---|---|---|
| Keyfire | Game | An on-rails arcade shooter with two campaigns: agents in Glass Tower and undead in Lantern Hollow. Four stages each, with forks, secrets, weapon crates and bosses with weak points. Press the key under a target to shoot, hold Space for cover and reload, and slap the keys for a grenade. Cartoon blood. |
| Clearcap Links | Game | Nine holes of mini golf on a lantern-lit terrace, with sand, water, bumpers, slopes, a windmill, a one-way gate and a teleport. Hold a key to aim and charge, tap Up or Down to fine-tune the aim (hold to keep turning), let go to putt, and use the scorecard to track par. |
| Lumen Siege | Game | A rhythm defence game. Lights drift onto your keys: tap each one as its ring closes, and the closer the timing, the bigger the score and combo. Leave the red bombs alone, slap the keys to fire a flare that clears the board, and hold the line through 20 faster waves and the Warden. |
| Cipher Six | Game | A 60s spy on-rails shooter across four stages: a Riviera casino, a dam in the rain, a snowbound polar base and a night express train. Bosses have weak points, civilians must be spared, and there are things to shoot, like a sluice valve that floods the lower catwalk. Press the key under a target to shoot, hold Space for cover and reload, and slap the keys for each stage's gadget. Continue codes let you pick up from a later stage. |
| Timber Tilt | Game | A wooden tilt maze with four mazes. Tilt the maple board with the arrow keys to roll an agate marble to the brass cup, and steer clear of the holes in the dead ends. Tap any other key to knock the board at that spot, hold Space to restart, and slap to jolt the whole board. Your falls and time are kept on the plaque. There's a hidden secret. |
| Deep Time | Interactive skin | A small living planet under your keys: rivers cut valleys, forests spread, and people build towns and send out ships. Tap for rain, hold a key and let go for a volcano, slap for a meteor, and hold Space and let go to pass about 1,000 years. Hold both Shifts for two seconds to wake the Walking Mountain. No two worlds turn out the same. |
| Koi Pond | Interactive skin | Photoreal koi, cut from real footage, glide through dark water at three depths. Tap for a ripple that scares off the koi nearby, hold a key to feed them one at a time, let go of Space for a big ring, and slap to make them bolt. |
| Night In | Interactive skin | A cosy gaming room at night where nearly everything reacts. Switch the light panels, screens, tree and fridge on and off with the keys over them, use Play/Pause as the light switch, pat the dog, and bubble the bong. For adults. |
| Four Twenty | Interactive skin | A purple dusk framed by glowing leaves, with fireflies and drifting haze. Keys leave wisps of smoke, hold Space and let go to exhale a cloud, Enter blows smoke rings, and typing 4, 2, 0 sets off a firework. For adults. |
| Rain on Glass | Interactive skin | City lights through a wet window. Tap for a drop that runs down, hold to swell it, and type fast for heavier rain. Let go of Space for a sheet of water, press Backspace for a squeegee, and slap for lightning. |
| Frozen Lake | Interactive skin | Deep, clear ice that cracks under your keys in a flash of blue. Hold for creeping hairlines, let go of Space for one long crack across the lake, press Backspace for a gust that clears it, and slap to shatter it. |
| Bioluminescent Bay | Interactive skin | Waves on a night beach full of glowing plankton. Tap to light the water, hold to stir up a swirl, let go of Space to light the whole wave, and press Enter to send a shoal of fish darting off. |
| Ink in Water | Interactive skin | Drops of ink sink and bloom in clear water, with a colour for each row that mixes where they meet. Hold to pour, let go of Space to stir, and press Backspace to flush the tank. |
| Forge | Interactive skin | A bed of glowing coals. Taps throw sparks, typing works the bellows until it is nearly white-hot, and a slap splashes water on for steam. |
| Zen Garden | Interactive skin | A raked gravel garden. Taps draw rings that slowly smooth away, letting go of Space sends one long sweep across it, and a slap scatters petals. |
| Aurora Peaks | Interactive skin | Northern lights over snowy mountains, fed by your typing. Tap for a ray, hold to bend the curtain down to you, and slap for a red and violet storm with a meteor. |
| Neon Alley | Interactive skin | A rainy back street of neon signs. Tap to make a sign flicker, hold to cycle its colour, let go of Space for a power surge, and slap for a blackout. |
| Molten Prism | Interactive skin | Iridescent colour flowing slowly from hot orange to deep blue, like oil on water. Keys glow softly, and holding then letting go of Space or Enter rolls a wave of colour across the board. |
| Fireside | Interactive skin | A log fire burning across the whole keyboard. Typing feeds the flames where you type and taps send sparks up the chimney. Hold a key to work the bellows, let go of Space or Enter to drop a log on, and slap for a gust down the chimney. Left alone, it burns down to glowing coals. There's a hidden secret. |
| Rock Pool | Interactive skin | A sunny rock pool from above, with fish, anemones, a crab and shimmering light on the sand. Taps send out ripples that scatter the fish and close the anemones, holding a key brings the crab to your finger, letting go of Space sends in a wave, and a slap makes a big splash that sends everything hiding. There's a hidden secret. |
| Orbital Table | Interactive skin | A holographic star chart on a starship deck, with a turning planet above the keys. Tap to launch satellites into orbit, hold to charge a targeting beam that fires when you let go, let go of Space to flare the planet's shield, and slap to make the hologram glitch and re-form. There's a hidden secret. |
| Parkour Pirates | Game | An endless deck-runner across a line of ships at sunset. Left and Right switch lanes, Up jumps crates, barrels and cannons, Down slides under booms and rigging nets, and you weave round the tall cargo stacks. Between ships, run the gangplank or leap the gap, or grab a rope and swing across. Grab gold doubloons, a lodestone that pulls them in, and a bubble that saves you once. It gets faster the further you go. Miss a jump and it's overboard! |
| Ricochet Garden | Game | A glowing seed bounces in long arcs across a night garden that fills the whole keyboard. Hold the key under it as it falls and a leaf opens to knock it back up; where it hits the leaf decides where it flies. Knock it into the floating flowers to clear the bed, with three seeds, a score and a best score, and a faster seed on each new bed. |
| Burrowbud | Game | A pet in a lamp-lit burrow: Bud, a small round moss creature with leaf ears and a glowing tail. Tap to hatch its egg, then look after it with your keys: F feeds it, B throws a ball, W gives it a bath, L turns out the lights so it sleeps, Enter does tricks and Space hops. Stroke it by tapping the keys on it. It has five needs and a face that shows its mood, and with good care it grows from a baby into a grown Bud with a flower on its head. |
| Terrarium | Interactive skin | A pet corn snake in a mossy terrarium. It wanders, gets hungry, has moods and sleeps. Tap and it looks at you, stroke it, play with it, or hold a key to drop food and watch it strike and swallow. Slap and it hides under the bark. There's a hidden secret. |
| Paper Lanterns | Interactive skin | Sky lanterns rise over a lake at dusk, with shooting stars. Tap to launch a lantern, hold to make it glow, and slap for a gust. Tap a shooting star to make a wish. There's a hidden secret. |
| Monsoon Pane | Interactive skin | Rain on a window over a city at dusk, where every drop is a tiny lens. Tap for big drops, hold to fog the glass, let go to wipe it clear, and slap for lightning. Left alone, the city lights come on one by one. There's a hidden secret. |
| Circuit Bloom | Interactive skin | A dark circuit board where every key sends green current racing along the copper traces. When two presses meet, the loop between them lights up; hold a key to charge its pad, and let go of a held key or Space to flood the whole board with light. |
| Ink Tide | Interactive skin | Each key drops coloured ink into a shallow basin, with a colour for each part of the keyboard. The ink swirls and mixes like real pigment into a marbled picture that builds as you type; hold to pour a pool, let go of Space or Enter to stir a whirlpool, and after two minutes alone a tide washes it clean. |
| Liquid Chrome | Interactive skin | A pool of liquid metal in a photo studio. Tap for ripples, double-tap for spikes, hold to pull a tall spike, and slap to split it into droplets that pull back together. There's a hidden secret. |
| Abyssal Ballet HD | Interactive skin | Moon jellies drift through the deep sea at three depths. Tap for a ripple of light, hold a light and they swim to it, and slap to scatter them. |
| Aurora Fjord | Interactive skin | Northern lights over a still, mirrored fjord, with snow and shooting stars. Tap for rays, hold to bend the aurora down to you, and slap for a substorm and a meteor. |
| Clockwork Atelier | Interactive skin | Twenty-two meshing brass, steel and copper gears. Tap to tick them forward with sparks, hold to wind a spring and release it, and slap to let every spring go. |
| AI Koi | Interactive skin | Lifelike koi swim on black water. Hold a key and a koi comes to feed at your finger, tap for ripples, and slap for a splash that scatters them. |
| Sumi Drift | Interactive skin | Ink on rice paper with misty mountains and a passing crane. Typing paints wet ink that spreads and dries. Press two keys for a red seal, and slap to splash. |
| Neon Undercity | Interactive skin | A rain-soaked neon city at night with a monorail and traffic. Tap to light windows, hold for a searchlight, and slap for a citywide power surge and reboot. |
| Moonlit Glade | Interactive skin | A moonlit meadow where every key grows its own glowing flower. Hold to bloom, press two keys to grow a vine between them, and slap for a gust. Fireflies follow your typing. |

"Slap" means pressing a handful of keys at once with your palm. Credits for the licensed art are in `THIRD-PARTY-NOTICES.md`.

![All the included skins and games](docs/screenshots/keyboard-skins-gallery.jpg)

### Community skins

Skins made by people who use the app have their own **Community** list, each with its maker's name. The first two are **Molten Prism Ultra** by ff - jojoyare and **Reel Rush Western** by JensFoghable. To send in yours, choose **Submit Community Skins via Discord**: it opens the folder with your skin and a Discord message to the app's author, who checks each one before adding it.

### Make your own

- **Interactive skins (beta):** turn a picture, a Wallpaper Engine wallpaper or a design of your own into a skin that reacts to your keys. The editor has key effects such as ripples, sparks and trails, ready-made looks and presets, moving photo sprites, and **Check fps on keyboard**, which puts a test build in a slot and shows its real frame rate in green, orange or red. Building skins needs Unreal Engine 4.27 and Microsoft's build tools, which the app guides you to install only when you choose to.
- **With Claude:** describe a skin and your own Claude designs it with the app's tools. See *Claude add-ons* below.

## Claude add-ons

Two free add-ons let your own Claude make things for the app. Each one is a small connector to the app on your PC plus a guide (a skill) that teaches Claude the rules. You don't need an API key, because your own Claude plan does the work. Everything stays on your PC, and nothing is installed on your keyboard or panel until you tap **Install** in a window on your PC.

- **Centerpiece Skin Skill** designs interactive keyboard skins: scene layers, effects and key reactions. It previews them, keeps to the keyboard's frame-rate budget and builds them.
- **TileDock Plugin Skill** writes plugin tiles inside the app's sandbox and security rules. The app checks every draft, and adding a tile asks you to allow its permissions.

To set one up, open the app and tap **Add to Claude**: for skins it's under **Keyboard skins**, **Interactive**, and for plugins under **Add**, **Create plugin with AI**. Then:

- **Claude Desktop:** in Claude's **Settings**, go to **Extensions**, **Advanced settings**, **Install Extension...** and pick the `.mcpb` file. Then open **Plugins**, **Upload a plugin** and pick the matching `.zip`. Both files are in the app's `claude` folder and attached to each release. If `.mcpb` files open in Claude on your PC, double-clicking one works too.
- **Claude Code:** `claude plugin marketplace add HeIIoImJoe/Xeneon-Control-Center`, then `claude plugin install centerpiece-skin-skill@xeneon-control-center` or `xeneon-plugin-skill@xeneon-control-center`.

Tap **Remove from Claude** in the app to take the key away again. Each add-on's own README in the `claude` folder has the details and its privacy policy.

## Screenshots

Most screenshots use made-up sample data, and the camera views are drawn.

![The ten theme packs](docs/screenshots/themes.jpg)
*Theme packs restyle every tile: Linen, Inkwell, Frostline, Neon Dusk, Sorbet, Phosphor, Editorial, Blueprint, Swiss and Ember.*

![Who's live and the mod chat](docs/screenshots/whos-live-mod-chat.jpg)
*Who's live on Twitch, Kick and YouTube, beside a chat with moderation filters.*

![UK travel tiles](docs/screenshots/uk-transport.jpg)
*UK travel: TfL line status, National Rail departures with your train starred, and trip times with live traffic.*

![The keyboard overlay with legend styles](docs/screenshots/keyboard-overlay-legends.jpg)
*The Centerpiece keyboard overlay: add-ins, the legends switch, legend styles and the L1 keys.*

| | |
|---|---|
| ![Rich Discord messages](docs/screenshots/discord-messages.jpg) Discord messages with pictures, replies and buttons | ![OBS and Home Assistant](docs/screenshots/obs-home-assistant.jpg) OBS Studio and Home Assistant |
| ![IT and security](docs/screenshots/it-security.jpg) Service status, monitors and threat feeds | ![Calendar](docs/screenshots/calendar.jpg) Agenda, next meeting and the week |
| ![Wallpaper Engine crop tool](docs/screenshots/wallpaper-engine.jpg) Cropping a Wallpaper Engine wallpaper for the panel and the keyboard | ![Screensavers](docs/screenshots/screensavers.jpg) Screensavers: aurora with the clock, and now playing |
| ![Connections](docs/screenshots/connections.jpg) Connections: every service and whether it is working | ![A guided set-up page](docs/screenshots/connections-guided.jpg) A guided set-up page |

![Round cooler screen layouts](docs/screenshots/round-pump.jpg)
*Layouts for the round screens on Corsair coolers: PC, cooler, clock, music and weather.*

![Puffco](docs/screenshots/puffco.jpg)
*Puffco: the temperature gauge with its target, heat profiles, the lantern, battery, and the dab tracker with its cleaning reminder, plus top bar parts.*

![MSI monitor](docs/screenshots/msi-monitor.jpg)
*MSI OLED monitor at three tile sizes: picture profiles, brightness and contrast, OLED care with pixel shift, dimming and panel refresh, and colour and HDR settings on the widest, over the monitor's own USB cable.*

| | |
|---|---|
| ![Keyboard overlay on the Centerpiece](docs/screenshots/keyboard-overlay.jpg) Live plugins on the Centerpiece keyboard's screen | ![Keyboard overlay editor](docs/screenshots/keyboard-overlay-editor.jpg) Keyboard overlay editor |
| ![Finalmouse tiles](docs/screenshots/finalmouse-tiles.jpg) Keyboard skins and mouse tiles | ![Key actuation](docs/screenshots/key-actuation.jpg) Key actuation, live key depth and keyboard profiles |
| ![Mouse settings](docs/screenshots/mouse-settings.jpg) Finalmouse mouse settings | ![Parcels, food orders and VPN](docs/screenshots/parcels-food-vpn.jpg) Parcels, food orders and VPN |
| ![Your skins and the five keyboard slots](docs/screenshots/centerpiece-skins.jpg) Your skins and the five keyboard slots, with their pictures | ![Mouse click actuation](docs/screenshots/mouse-clicks.jpg) Finalmouse click actuation: Ultraclick, intent trigger, release point |
| ![Make an interactive skin](docs/screenshots/interactive-skins.jpg) Make an interactive skin: with your own Claude, or from a template | ![Aquarium skin maker](docs/screenshots/aquarium-skin.jpg) The koi aquarium skin maker |

![The interactive skin editor](docs/screenshots/skin-editor.jpg)
*The interactive skin editor: a live preview you can tap, the keyboard load estimate, the skin's own layers and key effects (shown with Aurora valley, an MIT example skin from Centerpiece Companion).*

| | |
|---|---|
| ![Live sports scores](docs/screenshots/sports.jpg) Live sports scores | ![Game library](docs/screenshots/games.jpg) Game library |
| ![Cameras, doorbell and game clips](docs/screenshots/cameras-clips.jpg) Cameras, doorbell and game clips | ![Bambu Lab printer](docs/screenshots/printer.jpg) Bambu Lab printer |
| ![Synthwave theme](docs/screenshots/theme-synthwave.jpg) Themes | ![Updates](docs/screenshots/updates.jpg) One-tap updates |

It comes in two parts:

- **Xeneon Control Center.exe** is a small app that runs in the Windows tray. It does the actual work on your PC.
- **Control Center.icuewidget** is the widget you add to the Xeneon Edge in iCUE, if you use iCUE. It talks only to the tray app on the same PC. Without iCUE, the tray app shows the panel itself, in a Microsoft Edge window.

## What you need

- Windows 10 or 11 (64-bit)
- A screen to put it on: the Xeneon Edge, a HYTE Y70 Touch, a USB-C touch bar, any other touchscreen or monitor, or a window on your desktop
- Corsair iCUE with widget support, only if you want to use it as an iCUE widget
- .NET Framework 4.8, which comes with Windows 10 (1903 and later) and Windows 11, and Microsoft Edge, which comes with Windows

## Install

1. Unzip the download into a folder you will keep, for example `Documents\TileDock`. The app stores your layout and settings in a `data` folder next to itself.
2. Run **Xeneon Control Center.exe**. It lives in the tray. Right-click its icon and tick **Start with Windows** if you want it to start by itself.
3. The first time, a window asks how you want to use it: **with iCUE** on the Xeneon Edge, **on the Edge without iCUE**, **full screen** on one of your other screens, or as a **floating window**. Without iCUE, the panel appears straight away and you are done with this step.
4. With iCUE: the setup window opens the folder with **Control Center.icuewidget**. Add it to your Xeneon Edge in iCUE. If the widget asks to connect, a small window on your PC shows an 8-digit code: type it on the Xeneon Edge with the number pad. The code works once and ends after 2 minutes. If that window appears when you did not ask, choose **Cancel**. Usually the widget connects by itself, as the app keys your copy of the widget file for this PC.
5. Double-click the tray icon to open the editor in your browser. There you can add, move and resize tiles, change the look, and set up connections. On the panel itself, hold a finger on any tile to edit there.

Windows SmartScreen may warn about the app because it is not code-signed. Choose **More info**, then **Run anyway**.

## What works straight away

- Speakers, microphone and per-app volume, including a Windows mixer with live level meters
- Whatever is playing in Windows (play, pause, skip, seek, artwork)
- CPU, memory, disks, network, ping, batteries, busiest apps and uptime, plus iCUE's own sensors and FPS, or without iCUE, NVIDIA graphics card readings (and more with the one-tap extra sensors)
- Monitor brightness and input switching (on monitors that support DDC/CI), Night light, Wi-Fi, Bluetooth and mobile hotspot
- Lock, sleep, restart, shut down and keep awake
- Custom buttons and sliders that press keys, open apps or websites, or run PowerShell, plus rules that run them when a reading crosses a value
- Clock, weather, timer, stopwatch, countdown, world clocks, notes, a checklist and a sticky-notes board
- World Watch, the ISS Tracker and Live Earthquakes (some World Watch markets and fire data need a free key)
- Any tile popped out onto your desktop, and each tile's own look and behaviour
- A speed test, using Cloudflare's servers
- Live sports scores, fixtures and pop-ups: football, F1 (with live track maps), golf, darts, MMA, boxing and more, as a full tile or a scrolling ticker
- Theme packs that restyle every tile (Linen, Inkwell, Frostline, Neon Dusk, Sorbet, Phosphor, Editorial, Blueprint, Swiss, Ember), backgrounds and colour presets, tiles as see-through as you like, down to no background and no outline, menus with the same choice of backgrounds, several pages you swipe between (looping if you like), folders, and separate layouts for more than one screen
- A top bar above the pages, built from parts of any app (time, weather, now playing, Discord, unread messages, parcels, who's live and more), with buttons for muting the microphone or any Sonar channel, saving a clip, or any slider, switch or button from the quick menu; tiles under it wrap around it
- Screensavers for when the panel is idle: a clock, now playing, a photo slideshow from a folder on your PC, aurora, a starfield or world clocks, one at a time or in rotation, dimmed and moved a little every minute; and pages that follow the app you're using
- Layouts for round 480x480 cooler screens (Corsair Elite LCD, Nautilus and Titan with LCD) in iCUE: CPU and GPU, the cooler's liquid, pump and fans, a clock, now playing, weather, or a carousel of them. Set them in the editor under **Panels**, **Round cooler screens**
- Alert sounds for each app, from a library of original sounds, with pop-ups you can switch on or off one by one
- Plugins: build your own tiles with HTML and JavaScript (see `docs/PLUGIN-SDK.md`), including tiles for devices on your home network (an address you choose, and certificates you approve once), and share layouts as `.xccpack` packs

## Optional connections

| Integration | What it needs |
|---|---|
| Spotify | The Spotify desktop app. No sign-in. Play something once after Spotify starts, then the tile can control it. |
| YouTube Music | **TileDock's own player**, with nothing to install: tap **Set up** on the music tile (or **Use this player** under **Connections**), then sign in on Google's own page. Browse, search, queue, lyrics, library, speed, sleep timer and a speaker of its own, full screen on the panel. **Show the song on Discord**, in its options, puts the song on your Discord profile. It uses the WebView2 browser part of Windows, runs only while a YouTube Music tile is in use, and leaves adverts alone. Or the free *YouTube Music Desktop App* (ytmdesktop): in its settings, turn on **Companion server** and **companion authorization**, then press **Connect** on the tile. Tap **Video** on the tile to swap to the music video inside YouTube Music itself, at the same moment (lined up across intros), with the video shown on the panel; **Song** swaps back, and your upcoming queue is kept. |
| SteelSeries Sonar | SteelSeries GG with Sonar turned on. |
| SteelSeries Prism lighting | SteelSeries GG with a Prism device. Opened from a Sonar channel's menu. Changes go into looks of their own called TileDock and TileDock screen, so your looks in GG stay as they are. It uses the address GG's own window uses on this PC, which SteelSeries does not document, so a GG update can break it. Following Nanoleaf needs a light connected over Wi-Fi. Joining PC screen sync needs Nanoleaf Desktop. |
| Discord voice | The Discord desktop app, plus your own application from the Discord Developer Portal. Enter its application ID and client secret in the editor under **Connections**. They are stored encrypted on your PC. |
| Webcam | Insta360 Link connected by USB. Move and zoom it, save positions and go back to them, switch its AI modes (tracking, whiteboard, overhead, DeskView) and change its picture settings. Works while another app, such as Discord or OBS, is using its picture; the picture itself is never opened here. Tested on the first Insta360 Link; other models are not supported yet. |
| Galaxy Buds | Galaxy Buds connected to this PC over Bluetooth. Shows each earbud's battery and the case's, and controls noise control, the equaliser and Find my earbuds. Tested on Buds4 Pro; Buds+ and newer models are expected to work. |
| Bambu Lab printers | Any Bambu Lab printer on your network (X1, P1, A1, H2, X2 series). In the editor under **Connections**, type the printer's **Access Code** (on the printer's screen under Settings, Network or WLAN). Shows progress, time left, layers, temperatures, fans and AMS filament. Pause, stop, print speed and the light work too; newer printer software only accepts those with **LAN only mode** and **Developer mode** on. On X1, H2 and X2 printers the camera shows on the printer tile (or its own Printer camera tile) once **LAN Only Liveview** is on (this turns off the camera in Bambu's cloud and app). The printer shows its camera to one viewer at a time, so close it on your phone first. Talks to the printer directly: no Bambu account or cloud. **Show prints on Discord**, on the printer's page, puts the print on your Discord profile while it runs (off until you turn it on; its name can be left out). |
| SteelSeries Moments | SteelSeries GG with Moments. Buttons for Clip it, Desktop capture, mic in clips and Moments on/off press the shortcuts set in GG (Settings, Shortcuts), so each one needs a key assigned there. Recent clips show with pictures from your Moments folder; tap one to play it on your PC. |
| NVIDIA capture | NVIDIA App (or GeForce Experience) with the **in-game overlay** turned on. Buttons for Save replay, Instant Replay on/off, Record and Screenshot press your NVIDIA hotkeys. Recent captures show from your NVIDIA videos folder. |
| Nanoleaf | Nanoleaf lights on your network, paired in the editor under **Connections**. Thread bulbs and strips need either a Nanoleaf account signed in there, which lets this PC switch them directly through a Thread hub on your network and brings names, rooms and scenes from the Nanoleaf phone app, or the Nanoleaf Desktop app. Not every light answers directly yet: ones on newer firmware, or that the hub does not announce, still need Nanoleaf Desktop. The full-screen lights page has every light and room, scenes with their colours, and screen sync: **PC screen** opens Nanoleaf Desktop and mirrors onto the lights chosen there, **TV** uses a Nanoleaf 4D camera. Scenes saved on one Wi-Fi light can be played on the others, and a light that was reset asks to be reconnected. Each room or group can have a switch tile of its own; hold it to open the lights page there. Rooms follow Nanoleaf, and a light moved to another room here stays there. The lights page also lists SteelSeries Prism and the Puffco lantern, each with a switch for copying a Nanoleaf light. Lights can be put together in groups of your own, each used like a room, and rooms can be folded to one line. **Check for Thread lights** says which Thread lights answer this PC and why the others don't. The PC screen mirror lightstrip is changed through Nanoleaf Desktop while that is running and over USB when it is closed. |
| Cameras | VLC media player (64-bit) installed. Add each camera's RTSP address in the editor under **Cameras**. |
| CCTV recorder | An Annke or Hikvision recorder on your home network, and VLC. Sign in under **Connections**, **Cameras**: its cameras join the camera wall, and **Recordings** plays any day back on a timeline with movements marked, at up to 8x, with pictures and clips to save. It only reads from the recorder and changes nothing on it. |
| Tapo doorbell | Set it up in the editor under **Cameras**. It uses the bundled go2rtc to show the video and to talk back. |
| Web clip | Microsoft Edge (built into Windows). It shows a live, cropped part of any web page, with its own saved sign-in. |
| Finalmouse | Centerpiece keyboard: switch, preview and install skins (.pak, MP4, MOV, AVI, PNG, JPEG) from a library or skin folders, change key actuation, rapid trigger, SOCD and the keyboard's profiles, watch live key depth, set or dim its screen brightness, and put live plugins on the keyboard's own screen (now playing, Discord voice with speaking rings and notifications, clock, timer, PC readings and graphs, a Caps Lock light, UK and layer-aware legends). Add-ins put other apps there too: OBS, a Home Assistant entity, the next meeting, who's live on Twitch and Kick, Puffco, WhatsApp unread, IT monitors and status, the cooler's liquid and pump, the next train and a trip time. The overlay page sets the **legends** (the keyboard's own, UK, or hidden), their **style** (font, size, weight, colour, an outline or shadow edge, a colour for layer 1 keys, and **Show layer 1** to preview them) and the **L1 keys**: which key does what while L1 is held, saved on the keyboard. **Ctrl+Up** picks now playing, Discord or the timer, then Left, Right and Space control it and Esc lets go; **Ctrl+Alt+P** and **Ctrl+Alt+F11** show or hide the plugins and legends. **Interactive skins (beta)** turn a picture or a Skin Studio design into a skin that reacts to your key presses on the keyboard itself; building them needs Unreal Engine 4.27 and Microsoft's build tools, which the app guides you to install only when you choose to. A **Keyboard legends** switch tile and top bar part turn the legends on and off from the panel. **Included** skins and games come with the app and install in one tap (see *Keyboard skins and games for the Centerpiece* above), and **Check fps on keyboard** shows how fast a design runs on the keyboard itself. Close Centerpiece Companion while the overlay is on. Mice (Starlight X, ULX): DPI, lift-off, TMR-DS clicks, Bhop mode, signal, profiles (add, rename, remove), dongle LED, and polling rate and motion sync on a ULX. The keyboard and mice are only changed when you tap, or by something you switched on, such as a game set-up or dimming. |
| Game library | Finds games installed through Steam, Xbox / Game Pass, Epic and Battle.net and launches them. Optionally sign in to Xbox (in the editor under **Connections**) to include your Game Pass and owned Xbox games. |
| VPN | Proton VPN (the Windows app) or NordVPN (the Windows app). Connect to the fastest server or pick a country, and disconnect. Proton VPN is tested; NordVPN uses its official command line but has not been tested. |
| Food delivery | Follows Uber Eats and Deliveroo orders: sign in once from the tile (a separate Edge window opens; the app never sees your password), and/or let Phone Link pass on your phone's order notifications. Shows each stage, the arrival time and a pop-up as it changes. |
| OBS Studio | OBS 28 or newer with its WebSocket server on (Tools, WebSocket Server Settings). Scenes, stream, record, replay buffer, audio sources and stats, with alerts when a stream drops. |
| Home Assistant | Your Home Assistant address and a long-lived access token. Lights, switches, scenes, scripts, sensors with history, climate, covers and rooms, with alerts for doors, motion, smoke and leaks. Locks and alarms are never controlled from the panel, and garage doors can only be closed. |
| Outlook calendar | Classic Outlook running on this PC (read locally, no sign-in), or a published calendar (ICS) link. Agenda, next meeting with Join for Teams, Zoom and Meet, a week strip and reminders. **Hide titles** keeps meeting names off the screen. |
| Twitch and Kick | Pin streamers to see who's live and get go-live alerts; watch on the panel or pop out to your browser. Chat reads without signing in; sign in on Twitch's or Kick's own page to send messages and moderate (delete, timeouts, bans, chat modes, AutoMod). 18+ streams and signed-in chat open in a separate **signed-in window** over the panel that keeps your login; you sign in there yourself, and the app never reads it. |
| WhatsApp | WhatsApp Desktop with its Windows notifications on. Unread messages per chat, call alerts, and quick replies: link a chat to its number to open it straight away, or let the app find it by name. Sending stays with you unless you turn on **Send for me**. **Open WhatsApp Web** shows the official WhatsApp Web in its own touch window on the panel: link it once with your phone and use it with your own fingers; the app never reads or types in it. |
| Discord messages | The same Discord connection as voice. Channels and DMs show pictures, GIFs, video, emoji, stickers, link previews, replies and reactions, as in Discord. |
| Wallpaper Engine | Wallpaper Engine installed through Steam. Crop any of your wallpapers separately for the panel and the Centerpiece keyboard. Browse the Steam Workshop with your own free Steam Web API key; **Get in Steam** opens the item so Steam downloads it. Scene wallpapers with moving parts can be turned into a real moving loop with **Record from Wallpaper Engine**, which plays them in a window of their own for a few seconds; your desktop wallpaper and Wallpaper Engine's settings are never changed. |
| Puffco | A Puffco Peak or Proxy paired with Windows over Bluetooth. Battery, heat cycles on a live temperature gauge with a target marker and countdown (blue heating up, green on target, red when boosted), profiles (pin your own), lantern colours and moods, and the lantern can copy a Nanoleaf light. A **dab tracker** counts dabs today, this week and per day from the device's own counter, with a cleaning reminder every so many dabs or days (a pop-up, a sound, a top bar part and a keyboard add-in); marking it cleaned changes nothing on the device. Heat and lights change only when you tap. **Stay connected** keeps the link up for instant use. |
| MSI monitor | An MSI OLED monitor with its USB upstream cable plugged into this PC (no MSI software needed). Picture profiles, brightness, pixel shift, panel refresh and the OLED care settings (still image, logo, taskbar and black bar dimming), plus colour temperature, detail enhancement and input. Changes are on for the MPG271QX QD-OLED; other MSI models show their settings read-only. |
| Controllers | Xbox controllers on Bluetooth, USB or the Xbox adapter, including Elite and SCUF: battery levels and a low-battery alert. |
| COD loadouts | The builds most used in Warzone (all, Battle Royale, Resurgence) and MW4 Multiplayer, with every attachment, share of kills and K/D, from ggranked.com's public pages (each read at most once every 6 hours). Star a build or type your own: **My loadouts** stays on your PC. It never touches the game. Not affiliated with Activision. |
| IT and security | Service status pages you pin (GitHub, Cloudflare, Microsoft 365, N-able and many more, plus any Statuspage, status.io or StatusDashboard page you add, narrowed to your regions), your own monitors (ping, ports, websites, DNS, certificate expiry), CISA and NVD vulnerability feeds (including a High scores tab that pulls every new CVE scored 8.5 or more and pops up when one becomes exploited), Cloudflare Radar (free API token, template **Read Cloudflare Radar data**), SonicWall Capture Labs threat metrics, and network tools. |
| Parcels | Follows parcels from Shop (which finds orders in your e-mail), Amazon (UK), and tracking numbers you add (Royal Mail, Parcelforce, DPD, Evri, UPS, Yodel, DHL, InPost, FedEx). Sign in to Shop and Amazon once from the tile. Shows a list or a scrolling ticker, with pop-ups for each tracking update. Only the status is kept, never your address. |
| UK travel | Set up under **Connections**, **Travel**. **TfL** line status and arrivals work without a key (a free TfL key is optional). **National Rail** departures need a free key from the Rail Data Marketplace (Live Departure Board); pin your trains to get a pop-up when one is late or cancelled. **Buses** outside London use the Bus Open Data Service: timetables need no key, live positions need a free BODS key, and stops are found in NaPTAN. **Trip time** needs one of: Google's Routes API (your own key, with billing on; the app stops at 4,500 calls a month by default, under Google's free allowance), TomTom (free key) for live traffic, or OpenRouteService (free key) for a time without traffic. With Google each trip is checked once a day, at the first look or a time you choose, and whenever you tap **Calculate**. Your trip addresses are encrypted with the sign-ins and never leave your PC except to the route service you pick. **Open in Waze** and **Open in Google Maps** open the route on the PC, or on your phone through a QR code. Top bar parts: Next train, Line status and Trip time. |
| World Watch | Nothing for most of it. Free keys of your own add more: FRED (indexes, oil and yields), Finnhub (fund quotes) and NASA FIRMS (fire hot spots). |
| Screensavers | The photo slideshow shows pictures from a file or folder you choose on this PC; nothing is uploaded. The other screensavers need nothing. |

Tiles for apps you don't use simply say what they need. Nothing else is affected.

## Privacy and security

- Everything runs on your PC. The tray app only answers requests from this PC, and every request needs a private key that is created on first run.
- A new screen connects by typing the 8-digit code the PC shows. The download itself contains no key, and web pages can never ask to connect.
- Sign-ins and keys (Discord, Twitch, Kick, OBS, Home Assistant, Steam, Cloudflare, FRED, Finnhub, NASA FIRMS, camera addresses, your CCTV recorder's sign-in, printer access codes, web clip, the TfL, National Rail, BODS, Google, TomTom and OpenRouteService keys, and your trip addresses) are encrypted with your Windows account and never leave your PC, except to sign in to the service they belong to.
- A Nanoleaf account is optional. Your password goes straight to Nanoleaf (my.nanoleaf.me) and is not kept; the sign-in it gives back is stored encrypted. The account is only read, never changed, and only while a screen shows your lights.
- The only internet requests are the ones you would expect: weather and air quality (open-meteo.com), the speed test (Cloudflare), album art and avatars (YouTube, Discord), sports scores (ESPN, OpenF1, TheSportsDB, MultiViewer, and Wikipedia for the World Darts Championship, and the Premier League's own site (fantasy.premierleague.com) for a fantasy team), game details (Steam, Microsoft, Epic), Call of Duty builds for the COD loadouts tile (ggranked.com), the streaming, status and threat services you add (Twitch, Kick, Discord's media servers, status pages, CISA, NVD, Cloudflare Radar, SonicWall, FIRST's exploit scores (api.first.org), Microsoft's update guide (api.msrc.microsoft.com) for Patch Tuesday, endoflife.date for support dates and IANA's domain register (data.iana.org, then the register it names) for domain dates, ipinfo.io and ipify for your public IP, and ipinfo.io for your provider's name after a speed test), the UK travel services you set up (TfL's api.tfl.gov.uk, National Rail through the Rail Data Marketplace, the Bus Open Data Service and NaPTAN, and Google Routes, TomTom or OpenRouteService for trip times), the world and space tiles while you use them (USGS, GDACS, NASA EONET and FIRMS, the WMO, the GDELT Project, the news outlets' own feeds, YouTube for live channels, the European Central Bank, Kraken, FRED, Finnhub, OpenSky, CelesTrak, wheretheiss.at and a crew list on GitHub), updates, included skins and the optional extra sensors (GitHub), and the sites you choose to sign in to (Discord, Xbox, Uber Eats, Deliveroo, Shop, Amazon, carriers' tracking pages, your web clips, YouTube Music). Timed lyrics, off until you turn them on, send the song and artist name to lrclib.net.
- Delivery and parcel sites are read in a separate, hidden Edge profile that lives in the `data` folder. Its sign-ins are yours alone, and deleting the folder signs it out. The panel without iCUE uses its own Edge profile there too, with no sign-in or sync.
- YouTube Music's built-in player keeps its sign-in in its own folder (`data\ytmusic-web`). TileDock never reads its password, cookies or storage; **Sign out and forget** deletes the folder.
- WhatsApp Web opens only when you tap it, as the official site in a plain Edge window with its own profile (`data\whatsapp-web`). You use it yourself: the app never reads, clicks or types anything in it, injects no scripts and never reads its cookies or storage. Its sign-in stays in that folder, which diagnostics, layout packs and updates never include; **Log out and forget** in the WhatsApp tile's settings deletes it, and your phone lists it under Linked devices.
- The extra sensors helper only runs if you set it up. It reads hardware sensors with Windows' permission and sends the readings to the tray app on the same PC, nowhere else. **Remove extra sensors** on the Sensors page takes the helper away again; the PawnIO driver is removed like any app, in Windows Settings, Apps.
- Your layout, key and settings are in the `data` folder. Back it up to keep your setup; delete it to start over. Deleting it also means pairing the screen again.

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)

Signing applies to `Xeneon Control Center.exe` from releases whose notes say it is signed. It is built from this repository by GitHub Actions ([release.yml](.github/workflows/release.yml)), and each signing request is approved by hand. Third-party programs in the zip (go2rtc) are included as their authors publish them.

- **Committers and reviewers:** [HeIIoImJoe](https://github.com/HeIIoImJoe). Changes from anyone else are reviewed before they are merged.
- **Approvers:** [HeIIoImJoe](https://github.com/HeIIoImJoe).
- **Privacy:** the app has no telemetry and no account of its own. What it connects to, and what it keeps on your PC, is listed under [Privacy and security](#privacy-and-security).

**Removing it:** right-click the tray icon, untick **Start with Windows**, choose **Exit**, then delete the folder. If you set up the extra sensors, first choose **Remove extra sensors** in the app; the PawnIO driver stays (other tools use it) and can be uninstalled from Windows' installed apps.

## Updates

The app looks for a new version on GitHub every few hours. When one is out, a bar at the top of the panel offers **Install** (also in the tray menu as **Check for updates**, the editor's **Updates** button, and **Updates** on the panel when you hold a tile, where **Check now** shows the Install button straight away when there is one). It downloads the zip, checks it against GitHub's fingerprint (and the release's `SHA256SUMS.txt`, when it has one), checks every file in it against a list signed with the project's own key, installs it and restarts by itself. Your `data` folder (layout, settings and sign-ins) is kept.

If the new version also changes the widget, the panel says **New panel widget**. Tap **How**: it opens the app folder with **Control Center.icuewidget** selected. In iCUE, remove the old widget and add the new one. Your layout is kept on the PC.

To update by hand instead: download and unzip the new version anywhere, then run it. It finds the copy you already have and offers **Update that copy and carry on**, which puts the new files in your old folder and starts it there, with your layout, settings and sign-ins as they were. If it does not find your copy, choose **I have used it before: choose its folder** in the first window. Afterwards you can delete the new folder.

## Building from source

Run `build.ps1` in PowerShell. It needs nothing beyond Windows itself: it uses the C# compiler that ships with the .NET Framework.

- `.\build.ps1` builds the app and a widget for your own PC, with its key built in.
- `.\build.ps1 -Release` builds a zip in `dist\` that is safe to share. It contains no key, layout, sign-ins or logs, and the build stops if your key turns up anywhere in it.

## Credits

Includes [go2rtc](https://github.com/AlexxIT/go2rtc) (MIT licence) for the doorbell's video. See `THIRD-PARTY-NOTICES.md`.

The optional extra sensors use [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) (MPL 2.0), [PresentMon](https://github.com/GameTechDev/PresentMon) (MIT licence) and the [PawnIO](https://github.com/namazso/PawnIO.Setup) driver. They are not included in the download: the app fetches them from their official releases only when you choose to set them up, and checks each file against a known fingerprint.

Not affiliated with Anthropic, Corsair, HYTE, Finalmouse, SteelSeries, Samsung, Spotify, Google, Discord, Nanoleaf, Bambu Lab, NVIDIA, Microsoft, Valve, Epic Games, Proton, Nord Security, Uber, Deliveroo, Shopify, Amazon or any carrier. All product names are trademarks of their owners.

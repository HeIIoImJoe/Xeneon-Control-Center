# Xeneon Control Center

A touch dashboard for the Corsair Xeneon Edge. Control Windows audio, media, Spotify, YouTube Music, SteelSeries Sonar, Discord, Galaxy Buds, Bambu Lab 3D printers, SteelSeries Moments and NVIDIA game capture, Nanoleaf lights, the Finalmouse Centerpiece keyboard and Finalmouse mice, cameras, your game library, live sports scores, a VPN, food deliveries, parcels and more from a widget in iCUE. You lay the panel out yourself, in an editor in your browser.

Free to use, change and share under the MIT licence (see `LICENSE`). Download the ready-to-run zip from the **[Releases page](https://github.com/HeIIoImJoe/Xeneon-Control-Center/releases/latest)**, or build it yourself from this source (see *Building from source*).

📖 **[Feature guide (PDF)](docs/Xeneon-Control-Center-Feature-Guide.pdf)**: every tile and menu, with screenshots.

![The main page](docs/screenshots/main-page.jpg)

## Features

![Everything Xeneon Control Center can do](docs/features.jpg)

## Screenshots

| | |
|---|---|
| ![Keyboard overlay on the Centerpiece](docs/screenshots/keyboard-overlay.jpg) Live plugins on the Centerpiece keyboard's screen | ![Keyboard overlay editor](docs/screenshots/keyboard-overlay-editor.jpg) Keyboard overlay editor |
| ![Finalmouse tiles](docs/screenshots/finalmouse-tiles.jpg) Keyboard skins and mouse tiles | ![Key actuation](docs/screenshots/key-actuation.jpg) Key actuation and keyboard profiles |
| ![Mouse settings](docs/screenshots/mouse-settings.jpg) Finalmouse mouse settings | ![Parcels, food orders and VPN](docs/screenshots/parcels-food-vpn.jpg) Parcels, food orders and VPN |
| ![Live sports scores](docs/screenshots/sports.jpg) Live sports scores | ![Game library](docs/screenshots/games.jpg) Game library |
| ![Cameras, doorbell and game clips](docs/screenshots/cameras-clips.jpg) Cameras, doorbell and game clips | ![Bambu Lab printer](docs/screenshots/printer.jpg) Bambu Lab printer |
| ![Synthwave theme](docs/screenshots/theme-synthwave.jpg) Themes | ![Updates](docs/screenshots/updates.jpg) One-tap updates |

It comes in two parts:

- **Xeneon Control Center.exe** is a small app that runs in the Windows tray. It does the actual work on your PC.
- **Control Center.icuewidget** is the widget you add to the Xeneon Edge in iCUE. It talks only to the tray app on the same PC.

## What you need

- Windows 10 or 11 (64-bit)
- Corsair iCUE with widget support, and a Xeneon Edge
- .NET Framework 4.8, which comes with Windows 10 (1903 and later) and Windows 11

## Install

1. Unzip the download into a folder you will keep, for example `Documents\Xeneon Control Center`. The app stores your layout and settings in a `data` folder next to itself.
2. Run **Xeneon Control Center.exe**. It has no window: look for its icon in the tray. Right-click it and tick **Start with Windows** if you want it to start by itself.
3. In iCUE, add **Control Center.icuewidget** to your Xeneon Edge.
4. The widget shows a 6-digit code. On your PC, click the notification that appears (or double-click the tray icon to open the editor). Check that the code matches, then choose **Allow**. You only need to do this once per screen.
5. Click the tray icon to open the editor in your browser. There you can add, move and resize tiles, change the look, and set up connections. On the Xeneon itself, hold a finger on any tile to edit there.

Windows SmartScreen may warn about the app because it is not code-signed. Choose **More info**, then **Run anyway**.

## What works straight away

- Speakers, microphone and per-app volume, including a Windows mixer with live level meters
- Whatever is playing in Windows (play, pause, skip, seek, artwork)
- CPU, memory, disks, network, ping, batteries, busiest apps and uptime, plus iCUE's own sensors and FPS
- Monitor brightness and input switching (on monitors that support DDC/CI), Night light, Wi-Fi, Bluetooth and mobile hotspot
- Lock, sleep, restart, shut down and keep awake
- Custom buttons and sliders that press keys, open apps or websites, or run PowerShell, plus rules that run them when a reading crosses a value
- Clock, weather, timer, stopwatch, countdown, world clocks, notes, a checklist and a sticky-notes board
- A speed test, using Cloudflare's servers
- Live sports scores, fixtures and pop-ups: football, F1 (with live track maps), golf, darts, MMA, boxing and more, as a full tile or a scrolling ticker
- Backgrounds and themes, several pages you swipe between, folders, and separate layouts for more than one screen

## Optional connections

| Integration | What it needs |
|---|---|
| Spotify | The Spotify desktop app. No sign-in. Play something once after Spotify starts, then the tile can control it. |
| YouTube Music | The free *YouTube Music Desktop App* (ytmdesktop). In its settings, turn on **Companion server** and **companion authorization**, then press **Connect** on the tile. |
| SteelSeries Sonar | SteelSeries GG with Sonar turned on. |
| Discord voice | The Discord desktop app, plus your own application from the Discord Developer Portal. Enter its application ID and client secret in the editor under **Connections**. They are stored encrypted on your PC. |
| Galaxy Buds | Galaxy Buds connected to this PC over Bluetooth. Shows each earbud's battery and the case's, and controls noise control, the equaliser and Find my earbuds. Tested on Buds4 Pro; Buds+ and newer models are expected to work. |
| Bambu Lab printers | Any Bambu Lab printer on your network (X1, P1, A1, H2, X2 series). In the editor under **Connections**, type the printer's **Access Code** (on the printer's screen under Settings, Network or WLAN). Shows progress, time left, layers, temperatures, fans and AMS filament. Pause, stop, print speed and the light work too; newer printer software only accepts those with **LAN only mode** and **Developer mode** on. On X1, H2 and X2 printers the camera shows on the printer tile (or its own Printer camera tile) once **LAN Only Liveview** is on (this turns off the camera in Bambu's cloud and app). The printer shows its camera to one viewer at a time, so close it on your phone first. Talks to the printer directly: no Bambu account or cloud. |
| SteelSeries Moments | SteelSeries GG with Moments. Buttons for Clip it, Desktop capture, mic in clips and Moments on/off press the shortcuts set in GG (Settings, Shortcuts), so each one needs a key assigned there. Recent clips show with pictures from your Moments folder; tap one to play it on your PC. |
| NVIDIA capture | NVIDIA App (or GeForce Experience) with the **in-game overlay** turned on. Buttons for Save replay, Instant Replay on/off, Record and Screenshot press your NVIDIA hotkeys. Recent captures show from your NVIDIA videos folder. |
| Nanoleaf | Nanoleaf lights on your network, or the Nanoleaf Desktop app for Thread lights. Pair them in the editor under **Connections**. |
| Cameras | VLC media player (64-bit) installed. Add each camera's RTSP address in the editor under **Cameras**. |
| Tapo doorbell | Set it up in the editor under **Cameras**. It uses the bundled go2rtc to show the video and to talk back. |
| Web clip | Microsoft Edge (built into Windows). It shows a live, cropped part of any web page, with its own saved sign-in. |
| Finalmouse | Centerpiece keyboard: switch, preview and install skins (.pak, MP4, MOV, AVI, PNG, JPEG) from a library or skin folders, change key actuation, rapid trigger and the keyboard's profiles, and put live plugins on the keyboard's own screen (now playing, Discord voice with speaking rings and notifications, clock, timer, PC readings and graphs, a Caps Lock light, UK and layer-aware legends). **Ctrl+Up** picks now playing, Discord or the timer, then Left, Right and Space control it and Esc lets go; **Ctrl+Alt+P** and **Ctrl+Alt+F11** show or hide the plugins and legends. Close Centerpiece Companion while the overlay is on. Mice (Starlight X, ULX): DPI, lift-off, TMR-DS clicks, Bhop mode, profiles, dongle LED, and polling rate and motion sync on a ULX. The keyboard and mice are only changed when you tap. |
| Game library | Finds games installed through Steam, Xbox / Game Pass, Epic and Battle.net and launches them. Optionally sign in to Xbox (in the editor under **Connections**) to include your Game Pass and owned Xbox games. |
| VPN | Proton VPN (the Windows app) or NordVPN (the Windows app). Connect to the fastest server or pick a country, and disconnect. Proton VPN is tested; NordVPN uses its official command line but has not been tested. |
| Food delivery | Follows Uber Eats and Deliveroo orders: sign in once from the tile (a separate Edge window opens; the app never sees your password), and/or let Phone Link pass on your phone's order notifications. Shows each stage, the arrival time and a pop-up as it changes. |
| Parcels | Follows parcels from Shop (which finds orders in your e-mail), Amazon (UK), and tracking numbers you add (Royal Mail, Parcelforce, DPD, Evri, UPS, Yodel, DHL, InPost, FedEx). Sign in to Shop and Amazon once from the tile. Shows a list or a scrolling ticker, with pop-ups for each tracking update. Only the status is kept, never your address. |

Tiles for apps you don't use simply say what they need. Nothing else is affected.

## Privacy and security

- Everything runs on your PC. The tray app only answers requests from this PC, and every request needs a private key that is created on first run.
- The widget gets that key only after you choose **Allow** on the PC. The download itself contains no key.
- Sign-ins (Discord, camera addresses, printer access codes, web clip) are encrypted with your Windows account and never leave your PC.
- The only internet requests are the ones you would expect: weather (open-meteo.com), the speed test (Cloudflare), album art and avatars (YouTube, Discord), sports scores (ESPN, OpenF1, TheSportsDB, MultiViewer), game details (Steam, Microsoft, Epic), and the sites you choose to sign in to (Discord, Xbox, Uber Eats, Deliveroo, Shop, Amazon, carriers' tracking pages, your web clips).
- Delivery and parcel sites are read in a separate, hidden Edge profile that lives in the `data` folder. Its sign-ins are yours alone, and deleting the folder signs it out.
- Your layout, key and settings are in the `data` folder. Back it up to keep your setup; delete it to start over. Deleting it also means pairing the screen again.

## Updates

The app looks for a new version on GitHub every few hours. When one is out, a bar at the top of the panel offers **Install** (also in the tray menu as **Check for updates**, and the editor's **Updates** button). It downloads the zip, checks it against GitHub's fingerprint, installs it and restarts by itself. Your `data` folder (layout, settings and sign-ins) is kept.

If the new version also changes the widget, the panel says **New panel widget**. Tap **How**: it opens the app folder with **Control Center.icuewidget** selected. In iCUE, remove the old widget and add the new one. Your layout is kept on the PC.

To update by hand instead: close the tray app (right-click, then **Exit**), replace every file except the `data` folder, then start it again and import the new widget in iCUE.

## Building from source

Run `build.ps1` in PowerShell. It needs nothing beyond Windows itself: it uses the C# compiler that ships with the .NET Framework.

- `.\build.ps1` builds the app and a widget for your own PC, with its key built in.
- `.\build.ps1 -Release` builds a zip in `dist\` that is safe to share. It contains no key, layout, sign-ins or logs, and the build stops if your key turns up anywhere in it.

## Credits

Includes [go2rtc](https://github.com/AlexxIT/go2rtc) (MIT licence) for the doorbell's video. See `THIRD-PARTY-NOTICES.md`.

Not affiliated with Corsair, Finalmouse, SteelSeries, Samsung, Spotify, Google, Discord, Nanoleaf, Bambu Lab, NVIDIA, Microsoft, Valve, Epic Games, Proton, Nord Security, Uber, Deliveroo, Shopify, Amazon or any carrier. All product names are trademarks of their owners.

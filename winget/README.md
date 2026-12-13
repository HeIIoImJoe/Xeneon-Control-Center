# WinGet

Package: `HeIIoImJoe.XeneonControlCenter`, a zip holding a portable program.

## First submission (once, by hand)

`wingetcreate update` can only update a package WinGet already has, so the first version is submitted by hand:

1. Publish a release with `publish.ps1`. The workflow run keeps an artifact called `winget-manifests` with these
   files filled in. Download and unzip it.
2. Check and try them: `winget validate --manifest <folder>`, then `winget install --manifest <folder>` (this needs
   local manifests allowed, from an administrator terminal: `winget settings --enable LocalManifestFiles`).
3. Submit: `wingetcreate submit <folder>`. It opens a pull request on microsoft/winget-pkgs, which Microsoft reviews.

After it is accepted, each release sends its own update when the repository has a `WINGET_TOKEN` secret (a GitHub
token allowed to open pull requests on public repositories: a classic token with `public_repo`).

## How a WinGet copy differs

- It lives in `%LOCALAPPDATA%\Microsoft\WinGet\Packages\`, keeps its data in `%LOCALAPPDATA%\Xeneon Control Center`,
  and updates with `winget upgrade` (the app's Install button runs it).
- WinGet makes no Start menu entry for portable programs. Start it once from a new terminal or Win+R with
  `"Xeneon Control Center"`, then tick **Start with Windows** in its tray menu.
- Uninstalling leaves the data folder. Delete it to remove your layout and sign-ins too.

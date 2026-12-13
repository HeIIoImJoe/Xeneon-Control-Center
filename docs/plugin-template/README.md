# Starter plugin: Now playing + CPU

A working Xeneon Control Center plugin to copy and change. It shows what is playing with play, pause and skip, and one
reading from this PC (processor or memory), with a title you can set.

1. In the editor, open **Add**, then **Add the starter plugin** under *Your plugins*. That copies this folder to
   `data\plugins\xcc.starter`. (Or copy it there yourself.)
2. Add **Now playing + CPU** from the **Plugins** group, and choose **Allow** when it shows what it asks for.
3. To make your own: copy the folder, give it a new id (the folder name and `"id"` in `manifest.json` must match),
   change `name`, and edit `index.html`, `style.css` and `main.js`. Keep `xcc.js` as it is.

Changes show the next time the panel draws the tile (raise `"version"` to make every screen reload it).
The full guide is `docs/PLUGIN-SDK.md`.

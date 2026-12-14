# Xeneon Control Center Plugin Skill

Write plugin tiles for [Xeneon Control Center](https://github.com/HeIIoImJoe/Xeneon-Control-Center) by describing them
to your own Claude, inside the app's plugin sandbox and security rules.

**This needs the Xeneon Control Center app running on the same Windows PC.** The add-on is a small connector to that
app plus the plugin guide (skill). It does nothing on its own.

## What it does

Claude reads the plugin guide and the app's starter files, writes a plugin, and the app checks every draft against the
SDK's rules: the sandbox, declared permissions only (and only the ones it uses), no network requests of its own, no keys
or tokens in files, no code hidden from review. A plugin is installed only when you tap **Install** in a window on your
PC, and adding its tile then asks you to allow its permissions. Plugins made this way are not signed. No API key: your
own Claude plan does the writing.

## Set up

1. Install Xeneon Control Center and open it.
2. In the app's editor, tap **Add**, then **Create plugin with AI**, and tap **Add to Claude**. This makes a private key
   on your PC that only these add-ons can read.
   - **Claude Desktop:** if your PC opens `.mcpb` files with Claude, Claude shows its install window. Otherwise open
     Claude's **Settings**, then **Extensions** (on newer versions: **Desktop app**, then **Manage** next to
     Extensions), then **Advanced settings**, tap **Install Extension…** and pick `xeneon-plugin-skill.mcpb`. Then add the guide:
     open **Plugins**, tap **Upload a plugin** and pick `xeneon-plugin-skill.zip` (that page takes the .zip, not the .mcpb). Both files
     are in the `claude` folder of the app (and attached to each release).
   - **Claude Code** (needs Node.js): `claude plugin marketplace add HeIIoImJoe/Xeneon-Control-Center`, then
     `claude plugin install xeneon-plugin-skill@xeneon-control-center`.
3. Describe a tile in the app and tap **Create plugin with AI**, or just ask Claude.

To remove it, tap **Remove from Claude** in the app (this deletes the key), then remove **Xeneon Control Center Plugin
Skill** in Claude's Extensions settings and the uploaded `xeneon-plugin-skill` on Claude's Plugins page, or run
`claude plugin uninstall xeneon-plugin-skill@xeneon-control-center`.

## Privacy Policy

- **Everything stays on your PC.** The connector talks only to Xeneon Control Center at `localhost` on the same PC.
  It makes no other network requests, and it never uploads your plugins anywhere.
- **What is stored, and where:** plugin drafts and installed plugins are kept in Xeneon Control Center's own data folder
  on your PC. The connector's key is kept in your own Windows profile
  (`%LOCALAPPDATA%\Xeneon Control Center\skin-maker.json`), is only accepted from this PC, and is deleted when you tap
  **Remove from Claude**.
- **What Claude sees:** what you type to Claude, and what the tools return to it (the guide, the starter files, your
  drafts and check results), is part of your Claude conversation and is handled under Anthropic's privacy policy for
  your Claude account. Plugins never get the app's key, your sign-ins or other plugins' data.
- **No collection:** the add-on collects no analytics or personal data and sends nothing to its authors.
- **Questions:** open an issue at https://github.com/HeIIoImJoe/Xeneon-Control-Center/issues.

## Licence

Code: MIT (see `LICENSE` in the repository).

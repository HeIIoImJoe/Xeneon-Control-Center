# Centerpiece Skin Skill

Design interactive skins for the Finalmouse Centerpiece keyboard's screen by describing them to your own Claude, with
[Xeneon Control Center](https://github.com/HeIIoImJoe/Xeneon-Control-Center).

**This needs the Xeneon Control Center app running on the same Windows PC.** The add-on is a small connector to that
app plus a design guide (skill). It does nothing on its own.

## What it does

Claude reads the design guide, writes a design (scene layers, ambient effects, key reactions), saves it in the app,
draws a preview of four moments (idle, taps, fast typing, Space and Enter), and builds the skin with the app's builder.
Putting a skin on the keyboard always waits for you to tap **Install** in a window on your PC. No API key: your own
Claude plan does the designing.

## Set up

1. Install Xeneon Control Center and open it.
2. In the app, open **Keyboard skins**, then **Interactive**, then **Add to Claude · Create skin with AI**, and tap
   **Add to Claude**. This makes a private key on your PC that only these add-ons can read.
   - **Claude Desktop:** if your PC opens `.mcpb` files with Claude, Claude shows its install window. Otherwise open
     Claude's **Settings**, then **Extensions** (on newer versions: **Desktop app**, then **Manage** next to
     Extensions), then **Advanced settings**, tap **Install Extension…** and pick `centerpiece-skin-skill.mcpb`. Then add the guide:
     open **Plugins**, tap **Upload a plugin** and pick `centerpiece-skin-skill.zip` (that page takes the .zip, not the .mcpb). Both files
     are in the `claude` folder of the app (and attached to each release).
   - **Claude Code** (needs Node.js): `claude plugin marketplace add HeIIoImJoe/Xeneon-Control-Center`, then
     `claude plugin install centerpiece-skin-skill@xeneon-control-center`.
3. Describe a skin in the app and tap **Create skin with AI**, or just ask Claude.

To remove it, tap **Remove from Claude** in the app (this deletes the key), then remove **Centerpiece Skin Skill** in
Claude's Extensions settings and the uploaded `centerpiece-skin-skill` on Claude's Plugins page, or run
`claude plugin uninstall centerpiece-skin-skill@xeneon-control-center`.

## Privacy Policy

- **Everything stays on your PC.** The connector talks only to Xeneon Control Center at `localhost` on the same PC.
  It makes no other network requests, and it never uploads your designs or pictures anywhere.
- **What is stored, and where:** designs, previews and built skins are kept in Xeneon Control Center's own data folder
  on your PC. The connector's key is kept in your own Windows profile
  (`%LOCALAPPDATA%\Xeneon Control Center\skin-maker.json`), is only accepted from this PC, and is deleted when you tap
  **Remove from Claude**.
- **What Claude sees:** what you type to Claude, and what the tools return to it (the guide, your designs and preview
  pictures), is part of your Claude conversation and is handled under Anthropic's privacy policy for your Claude
  account. Don't put anything private in a design.
- **No collection:** the add-on collects no analytics or personal data and sends nothing to its authors.
- **Questions:** open an issue at https://github.com/HeIIoImJoe/Xeneon-Control-Center/issues.

## Art and licences

Skins use only art drawn for them, art you made, or AI-made, CC0 or CC-BY art, with credits kept in each design. Never
anyone else's characters, logos or brands. Code: MIT (see `LICENSE` in the repository).

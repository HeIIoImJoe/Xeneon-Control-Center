using System;
using System.Collections.Generic;
using System.Drawing;

// Theme packs (widget\scripts\themes.js, docs\THEMES.md) on the Centerpiece keyboard's overlay: while a pack is on, the
// add-ins draw with its colours (OverlayTheme in CenterpieceAddins.cs). The pack's colours are in the layout's Look settings
// (config.theme), which applying a pack fills in; anything the owner changed afterwards is used as it is.
// With Classic (no pack) the overlay keeps its own colours, as before theme packs.
// A new OverlayTheme object is assigned only when a colour changes: the overlay redraws when the object changes, never
// when a field of the current one does.
static class OverlayThemes
{
    static string last = null;

    public static void Apply(object config)
    {
        try
        {
            var t = J.Get(config, "theme") as Dictionary<string, object>;
            string style = t == null ? "" : J.S(t, "style");
            if (!IsPack(style)) style = "";
            var text = Hex(t, "text"); var accent = Hex(t, "accent"); var tile = Hex(t, "tile");
            string key = style == "" ? "" : style + "|" + J.S(t, "text") + "|" + J.S(t, "accent") + "|" + J.S(t, "tile");
            if (key == last) return;
            last = key;
            var o = new OverlayTheme(); // its defaults: Classic, and anything a pack leaves alone
            if (style != "")
            {
                if (text.HasValue) { o.Text = text.Value; o.Dim = Color.FromArgb(160, text.Value); }
                if (accent.HasValue) o.Accent = accent.Value;
                if (tile.HasValue) o.Panel = tile.Value;
                if (style == "neondusk") o.Info = Color.FromArgb(255, 0x2d, 0xe2, 0xff);
                if (style == "phosphor") { o.Good = o.Accent; o.Info = Color.FromArgb(255, 0x9e, 0xff, 0xb8); }
            }
            OverlayTheme.Current = o;
        }
        catch (Exception e) { Log.Write("overlay theme: " + e.Message); }
    }

    // The packs themes.js knows; an id from a newer version is Classic, as on the panel.
    static bool IsPack(string id)
    {
        return id == "linen" || id == "inkwell" || id == "frostline" || id == "neondusk" || id == "sorbet" || id == "phosphor" || id == "editorial"
            || id == "blueprint" || id == "swiss" || id == "ember";
    }

    // "#rgb" or "#rrggbb" from the Look settings, or null.
    static Color? Hex(Dictionary<string, object> t, string key)
    {
        if (t == null) return null;
        var s = J.S(t, key);
        if (s.Length == 4 && s[0] == '#') s = "#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
        if (s.Length != 7 || s[0] != '#') return null;
        int v;
        if (!int.TryParse(s.Substring(1), System.Globalization.NumberStyles.HexNumber, null, out v)) return null;
        return Color.FromArgb(255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
    }
}

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;

// How the overlay's own key legends look: one font, size, weight and colour for every legend (so nothing mixes fonts),
// an optional outline or shadow for reading over bright skins, and an optional tint for keys that change on layer 1.
// Saved with the layout (overlay.json "legendStyle"); the editor's keyboard picture is the live preview.
class LegendStyle
{
    // Fonts that read well at 14-30 px on the keyboard's screen and come with Windows 10 and 11
    public static readonly string[] Fonts = { "Segoe UI", "Bahnschrift", "Arial", "Verdana", "Tahoma", "Calibri", "Consolas" };
    public static readonly int[] Sizes = { 80, 90, 100, 115, 130 };
    public static readonly string[] Weights = { "regular", "medium", "bold" }, Effects = { "none", "outline", "shadow" };

    public string Font = "Segoe UI", Weight = "bold", Effect = "none";
    public int Size = 100;
    public string Colour = "", Layer1 = ""; // "" = the theme's text colour / no tint; else #rrggbb

    public static LegendStyle Parse(object o)
    {
        var s = new LegendStyle();
        if (o == null) return s;
        var f = J.S(o, "font"); if (Fonts.Contains(f)) s.Font = f;
        var w = J.S(o, "weight"); if (Weights.Contains(w)) s.Weight = w;
        var e = J.S(o, "effect"); if (Effects.Contains(e)) s.Effect = e;
        int size = (int)J.N(o, "size"); if (Sizes.Contains(size)) s.Size = size;
        s.Colour = Hex(J.S(o, "colour")); s.Layer1 = Hex(J.S(o, "layer1"));
        return s;
    }

    static string Hex(string v) { return v != null && System.Text.RegularExpressions.Regex.IsMatch(v, "^#[0-9a-fA-F]{6}$") ? v.ToLowerInvariant() : ""; }

    public object View() { return J.O("font", Font, "size", Size, "weight", Weight, "colour", Colour, "effect", Effect, "layer1", Layer1); }
    public string Key() { return Font + "," + Size + "," + Weight + "," + Colour + "," + Effect + "," + Layer1; }

    // ---------- Drawing ----------

    static readonly Dictionary<string, Tuple<FontFamily, FontStyle>> families = new Dictionary<string, Tuple<FontFamily, FontStyle>>();

    static FontFamily Installed(string name)
    {
        try { var f = new FontFamily(name); return f.Name.Equals(name, StringComparison.OrdinalIgnoreCase) ? f : null; } catch (ArgumentException) { return null; }
    }

    // The family and style for the chosen font and weight. Medium is the font's Semibold/Medium face where Windows has one,
    // else bold; a font that is missing falls back to Segoe UI.
    public Tuple<FontFamily, FontStyle> Face()
    {
        string key = Font + "|" + Weight;
        lock (families)
        {
            Tuple<FontFamily, FontStyle> t;
            if (families.TryGetValue(key, out t)) return t;
            var main = Installed(Font) ?? Installed("Segoe UI") ?? FontFamily.GenericSansSerif;
            if (Weight == "regular") t = Tuple.Create(main, FontStyle.Regular);
            else if (Weight == "bold") t = Tuple.Create(main, FontStyle.Bold);
            else
            {
                var mid = Installed(main.Name + " Semibold") ?? Installed(main.Name + " SemiBold") ?? Installed(main.Name + " Medium");
                t = mid != null ? Tuple.Create(mid, FontStyle.Regular) : Tuple.Create(main, FontStyle.Bold);
            }
            families[key] = t;
            return t;
        }
    }

    public Color TextColour() { return Colour != "" ? ColorTranslator.FromHtml(Colour) : OverlayTheme.Current.Text; }
    public Color? Layer1Colour() { return Layer1 != "" ? (Color?)ColorTranslator.FromHtml(Layer1) : null; }

    // One legend line, centred in r. Drawn as a path, so the outline and shadow follow the letters in any font.
    // Symbols the chosen font may lack (arrows, media) use Segoe UI Symbol at the same size and colour.
    public void Draw(Graphics g, string text, float px, Color colour, RectangleF r, bool symbol)
    {
        if (string.IsNullOrEmpty(text)) return;
        var face = Face();
        using (var path = new GraphicsPath())
        using (var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center, FormatFlags = StringFormatFlags.NoWrap })
        {
            if (symbol) using (var sym = new FontFamily("Segoe UI Symbol")) path.AddString(text, sym, (int)FontStyle.Regular, px, r, fmt);
            else path.AddString(text, face.Item1, (int)face.Item2, px, r, fmt);
            if (Effect == "shadow")
                using (var shadow = (GraphicsPath)path.Clone())
                using (var m = new Matrix())
                using (var b = new SolidBrush(Color.FromArgb(Math.Min(200, (int)colour.A), 0, 0, 0)))
                {
                    m.Translate(2, 2); shadow.Transform(m); g.FillPath(b, shadow);
                }
            if (Effect == "outline")
                using (var pen = new Pen(Color.FromArgb(Math.Min(220, (int)colour.A), 0, 0, 0), Math.Max(2.5f, px / 7)) { LineJoin = LineJoin.Round })
                    g.DrawPath(pen, path);
            using (var b = new SolidBrush(colour)) g.FillPath(b, path);
        }
    }
}

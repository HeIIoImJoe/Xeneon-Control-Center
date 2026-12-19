using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Linq;
using System.Net;
using System.Threading;

// ---------- Centerpiece keyboard overlay: the add-in registry ----------
// Everything the overlay can show is an add-in: the built-in ones (clock, media, graphs...) and any app's. An app adds
// one with OverlayAddins.Register at start-up (see CenterpieceAddinsApps.cs for examples):
//
//   OverlayAddins.Register(new OverlayAddin {
//       Id = "obs", Name = "OBS: live or recording", Group = "Apps", W = 300, H = 104,
//       Wants = new[] { "obs" },                         // services kept awake while it is on the keyboard
//       Options = new[] { new[] { "timer", "Timer", "on", "Show", "off", "Hide" } },   // first choice is the default
//       Model = c => ...,                                // short text; the frame is redrawn only when it changes
//       Draw = (c, g, r) => ... });                      // draw in r with c's helpers and c.Theme colours
//
// Rules for an add-in:
// - Model must be cheap (it runs every second while the overlay is on) and change only when the picture would. Use
//   seconds or minutes for countdowns, never milliseconds. Nothing is read or drawn while the screen sleeps.
// - Draw only inside r, with c.Theme's colours (the panel theme's, once themes reach the keyboard), and no network:
//   c.Picture fetches an image in the background and gives null until it is there (put c.PicturesReady in Model).
// - Nothing personal in large text unless the person chose it (titles are hidden where the panel hides them).
// - Ids never change once shipped: saved layouts name them. An item whose add-in is missing (a plugin turned off) is
//   kept in the layout and skipped, so it comes back when the add-in does.
//
// Plugins (docs\PLUGIN-SDK.md, "Keyboard add-ins") and panel-only apps use a template add-in instead: a label, a big
// value, a line under it and an optional bar, filled from values their page sends (centerpiece "overlayValues").

class OverlayAddin
{
    public string Id, Name, Group = "Apps";
    public int W = 300, H = 104;
    // Where a newly added one goes (screen pixels; -1: the middle). Use KeySpot so its edges sit in the gaps between keys.
    public int X = -1, Y = -1;
    public string[][] Options = new string[0][];
    public Func<string[][]> OptionsNow; // choices that change (Home Assistant entities); used instead of Options when set
    public string[][] CurrentOptions() { var f = OptionsNow; try { return f != null ? f() ?? new string[0][] : Options; } catch (Exception) { return Options; } }
    public string[] Wants = new string[0];
    public Func<CenterpieceService.AddinContext, string> Model;
    public Action<CenterpieceService.AddinContext, Graphics, RectangleF> Draw;
    public bool BuiltIn; // drawn by CenterpieceOverlay.cs's own code (the original plugins)
}

static class OverlayAddins
{
    static readonly object gate = new object();
    static readonly List<OverlayAddin> list = new List<OverlayAddin>();

    // Adds or replaces (same id) an add-in. Safe from any thread, at any time.
    public static void Register(OverlayAddin a)
    {
        if (a == null || string.IsNullOrEmpty(a.Id) || a.Id.Length > 80) throw new ArgumentException("An overlay add-in needs an id.");
        if (!a.BuiltIn && (a.Model == null || a.Draw == null)) throw new ArgumentException("An overlay add-in needs Model and Draw.");
        a.W = Math.Max(48, Math.Min(1920, a.W)); a.H = Math.Max(48, Math.Min(550, a.H));
        lock (gate) { list.RemoveAll(x => x.Id == a.Id); list.Add(a); }
    }
    public static void Remove(string id) { lock (gate) list.RemoveAll(x => x.Id == id); }
    public static OverlayAddin Get(string id) { lock (gate) return list.FirstOrDefault(x => x.Id == id); }
    public static OverlayAddin[] All() { lock (gate) return list.ToArray(); }
}

// The keyboard's colours. Themes (when they reach the keyboard) set Current; add-ins read it through c.Theme.
class OverlayTheme
{
    public Color Text = Color.White, Dim = Color.FromArgb(160, 255, 255, 255), Accent = Color.FromArgb(255, 255, 196, 0),
        Hot = Color.FromArgb(255, 255, 90, 80), Good = Color.FromArgb(255, 120, 220, 120), Info = Color.FromArgb(255, 90, 200, 255),
        Panel = Color.FromArgb(255, 12, 12, 16);
    public static volatile OverlayTheme Current = new OverlayTheme();
}

partial class CenterpieceService
{
    // What an add-in gets: the item's options, the theme, services' data and the drawing helpers.
    public class AddinContext
    {
        readonly CenterpieceService owner; readonly object item; // an OvItem (private to the service)
        internal AddinContext(CenterpieceService owner, object item) { this.owner = owner; this.item = item; }
        public OverlayTheme Theme { get { return OverlayTheme.Current; } }
        public string Opt(string key) { return owner.OptOf(item as OvItem, key); }
        public object Snap(string service) { var s = Svc(service); return s == null ? null : s.Snapshot; }
        public long NowMs { get { return CenterpieceService.NowMs(); } }

        public void Text(Graphics g, string s, float size, FontStyle style, Color color, RectangleF r, StringAlignment align = StringAlignment.Center, bool wrap = false, StringAlignment line = StringAlignment.Near)
        { CenterpieceService.Text(g, s, size, style, color, r, align, wrap, line); }
        public void Bar(Graphics g, float x, float y, float w, double fraction, Color color) { CenterpieceService.Bar(g, x, y, w, fraction, color); }
        public GraphicsPath Rounded(RectangleF r, float radius) { return CenterpieceService.Rounded(r, radius); }
        public void Stat(Graphics g, RectangleF r, string label, string value, string sub, double fraction, Color tone) { CenterpieceService.Stat(g, r, label, value, sub, fraction, tone); }
        public Image Picture(string url) { return Pictures.Get(url); }
        public int PicturesReady { get { return Pictures.Ready; } }
        public void Round(Graphics g, Image img, RectangleF box) { CenterpieceService.RoundPicture(g, img, box); }
        public string Clock(double seconds) { return CenterpieceService.Clock(seconds); }
    }


    // The common look for one figure: a small label, a big value, a line under it and an optional bar (fraction < 0: none).
    static void Stat(Graphics g, RectangleF r, string label, string value, string sub, double fraction, Color tone)
    {
        var t = OverlayTheme.Current;
        float pad = Math.Max(6, Math.Min(10, r.Height * 0.08f));
        var inner = new RectangleF(r.X + pad, r.Y + pad, r.Width - pad * 2, r.Height - pad * 2);
        float small = Clamp((int)Math.Min(inner.Height * 0.16f, 14), 9, 14);
        float big = Clamp((int)Math.Min(inner.Height * 0.38f, inner.Width / Math.Max(3, (value ?? "").Length) * 1.7f), 12, 44);
        float y = inner.Y;
        if (!string.IsNullOrEmpty(label)) { Text(g, label, small, FontStyle.Bold, t.Dim, new RectangleF(inner.X, y, inner.Width, small + 4), StringAlignment.Near); y += small + 2; }
        Text(g, value ?? "", big, FontStyle.Bold, tone, new RectangleF(inner.X - 2, y, inner.Width + 4, big * 1.4f), StringAlignment.Near);
        y += big * 1.35f;
        if (!string.IsNullOrEmpty(sub) && y + small < inner.Bottom - (fraction >= 0 ? 8 : 0))
            Text(g, sub, small, FontStyle.Regular, t.Dim, new RectangleF(inner.X, y, inner.Width, small * 1.5f), StringAlignment.Near);
        if (fraction >= 0) Bar(g, inner.X, inner.Bottom - 5, inner.Width, Math.Max(0, Math.Min(1, fraction)), tone);
    }

    static void RoundPicture(Graphics g, Image img, RectangleF box)
    {
        var st = g.Save();
        using (var p = new GraphicsPath()) { p.AddEllipse(box); g.SetClip(p, CombineMode.Intersect); }
        if (img != null) g.DrawImage(img, box);
        else using (var b = new SolidBrush(Color.FromArgb(50, 255, 255, 255))) g.FillEllipse(b, box);
        g.Restore(st);
    }

    // Images for add-ins (avatars): https only, fetched once in the background, kept small, at most 64 kept.
    static class Pictures
    {
        static readonly object gate = new object();
        static readonly Dictionary<string, Image> got = new Dictionary<string, Image>();
        static readonly HashSet<string> asked = new HashSet<string>();
        public static int Ready; // goes up as pictures arrive, so a Model can include it and redraw then
        public static Image Get(string url)
        {
            if (string.IsNullOrEmpty(url) || !url.StartsWith("https://")) return null;
            lock (gate)
            {
                Image img;
                if (got.TryGetValue(url, out img)) return img;
                if (asked.Contains(url)) return null;
                if (asked.Count > 200) asked.IntersectWith(got.Keys); // failed ones may be tried again
                asked.Add(url);
            }
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    using (var wc = new WebClient())
                    {
                        var bytes = wc.DownloadData(url);
                        if (bytes.Length > 2000000) return;
                        using (var ms = new System.IO.MemoryStream(bytes)) using (var src = Image.FromStream(ms))
                        {
                            var small = new Bitmap(96, 96);
                            using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(src, 0, 0, 96, 96); }
                            lock (gate)
                            {
                                if (got.Count >= 64) { got.Clear(); asked.Clear(); } // not disposed: a frame may be drawing one; the GC frees them
                                got[url] = small;
                                Ready++;
                            }
                        }
                    }
                }
                catch (Exception) { } // no picture: a grey circle stays
            });
            return null;
        }
    }

    // ---------- The original plugins as registry entries (ids and sizes unchanged, so saved layouts keep working) ----------

    static void RegisterBuiltIns()
    {
        foreach (var p in BuiltInPlugins)
            OverlayAddins.Register(new OverlayAddin { Id = (string)p[0], Name = (string)p[1], W = (int)p[2], H = (int)p[3], Group = (string)p[4], BuiltIn = true });
    }

    // id, name, default width, default height (screen pixels; a key is about 107 x 110), group
    static readonly object[][] BuiltInPlugins =
    {
        new object[] { "caps", "Caps Lock light", 186, 110, "Keyboard" }, new object[] { "media", "Now playing", 420, 104, "Everyday" },
        new object[] { "clock", "Clock", 200, 104, "Everyday" }, new object[] { "timer", "Timer", 200, 104, "Everyday" },
        new object[] { "monitors", "PC monitors", 96, 397, "PC" }, new object[] { "network", "Network", 300, 104, "PC" }, new object[] { "game", "Game (FPS, temps)", 400, 104, "PC" },
        new object[] { "batteries", "Batteries", 300, 104, "PC" }, new object[] { "parcels", "Parcels", 300, 104, "Apps" }, new object[] { "discord", "Discord", 420, 104, "Apps" },
        new object[] { "cpu", "CPU graph", 200, 104, "PC" }, new object[] { "gpu", "GPU graph", 200, 104, "PC" }, new object[] { "ram", "RAM graph", 200, 104, "PC" },
        new object[] { "gputemp", "GPU temp graph", 200, 104, "PC" }, new object[] { "cputemp", "CPU temp graph", 200, 104, "PC" }, new object[] { "fps", "FPS graph", 200, 104, "PC" },
        new object[] { "down", "Download graph", 200, 104, "PC" }, new object[] { "up", "Upload graph", 200, 104, "PC" }, new object[] { "ping", "Ping graph", 200, 104, "PC" }
    };

    // Called once from OverlayInit. App add-ins register themselves too (CenterpieceAddinsApps.cs, and any service).
    static int registered;
    static void RegisterAddins()
    {
        if (Interlocked.Exchange(ref registered, 1) == 1) return;
        RegisterBuiltIns();
        RegisterAppAddins();
    }

    // ---------- Template add-ins: plugins and panel-only apps ----------
    // A template is { label, value, sub, bar, tone } with {{key}} filled from the values its page last sent. tone is one
    // of text, accent, hot, good, info. Values older than 2 minutes show as "-" (the page is gone).

    class TemplateValues { public Dictionary<string, string> Values = new Dictionary<string, string>(); public long At; }
    static readonly Dictionary<string, TemplateValues> templateValues = new Dictionary<string, TemplateValues>();

    public static void RegisterTemplate(string id, string name, string group, int w, int h, Dictionary<string, object> template)
    {
        string label = J.S(template, "label"), value = J.S(template, "value"), sub = J.S(template, "sub"), bar = J.S(template, "bar"), tone = J.S(template, "tone");
        Func<string, string> fill = s =>
        {
            TemplateValues v;
            lock (templateValues) templateValues.TryGetValue(id, out v);
            bool fresh = v != null && NowMs() - v.At < 120000;
            return System.Text.RegularExpressions.Regex.Replace(s ?? "", @"\{\{([A-Za-z0-9_]{1,32})\}\}", m =>
            {
                string x;
                return fresh && v.Values.TryGetValue(m.Groups[1].Value, out x) ? x : "-";
            });
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = id, Name = name, Group = group, W = w, H = h,
            // The bar counts in steps of 1/400 (about a pixel on the widest bar): a page sending 0.43127 then 0.43129 does not
            // send the keyboard a new frame that looks the same.
            Model = c =>
            {
                double f; var b = fill(bar);
                if (double.TryParse(b, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out f)) b = f < 0 || double.IsNaN(f) ? "none" : Math.Round(Math.Min(1, f) * 400).ToString();
                return fill(label) + "|" + fill(value) + "|" + fill(sub) + "|" + b + "|" + fill(tone);
            },
            Draw = (c, g, r) =>
            {
                double f;
                var fraction = double.TryParse(fill(bar), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out f) ? f : -1;
                var t = fill(tone);
                var col = t == "accent" ? c.Theme.Accent : t == "hot" ? c.Theme.Hot : t == "good" ? c.Theme.Good : t == "info" ? c.Theme.Info : c.Theme.Text;
                c.Stat(g, r, fill(label), fill(value), fill(sub), bar == "" ? -1 : fraction, col);
            }
        });
    }

    // centerpiece "overlayValues" { id, values: { key: text } }: at most 20 values of 60 characters. The latest always wins (the
    // frame itself is redrawn at most once a second), so a quick change is never lost.
    static object AddinValues(object args)
    {
        var id = J.S(args, "id");
        var a = OverlayAddins.Get(id);
        if (a == null || a.BuiltIn || !(id.StartsWith("plugin:") || id.StartsWith("panel:"))) throw new ArgumentException("No such keyboard add-in.");
        var values = J.Get(args, "values") as Dictionary<string, object>;
        if (values == null) throw new ArgumentException("values must be an object.");
        lock (templateValues)
        {
            TemplateValues v;
            v = new TemplateValues { At = NowMs() };
            foreach (var kv in values.Take(20))
                if (System.Text.RegularExpressions.Regex.IsMatch(kv.Key, "^[A-Za-z0-9_]{1,32}$"))
                {
                    var s = Convert.ToString(kv.Value, System.Globalization.CultureInfo.InvariantCulture) ?? "";
                    v.Values[kv.Key] = s.Length > 60 ? s.Substring(0, 60) : s;
                }
            templateValues[id] = v;
        }
        return true;
    }

    // ---------- Alert flashes: a brief card on the keyboard when an app's alert fires (opt-in per alert kind) ----------
    // centerpiece "overlayFlash" { word, line, color, key }: shown for 4 s across the top of the overlay. Ignored while the
    // overlay is off or the screen sleeps (a flash never wakes it). The same key within a minute is ignored, as the panel
    // and the editor can both report one alert; a new alert replaces the one showing.

    int quietRead; // see Read (Centerpiece.cs)
    string[] ovFlash; // word, line, color (#rrggbb), end (ms): one array, swapped whole, so a new flash and its end time arrive together
    readonly Dictionary<string, long> flashKeys = new Dictionary<string, long>();

    object OverlayFlash(object args)
    {
        if (!ovOn || !ovShow || ovAsleep != null) return false; // also not while the add-ins are hidden (Ctrl+Alt+P)
        var now = NowMs();
        string word = Clip(J.S(args, "word"), 24).ToUpperInvariant(), line = Clip(J.S(args, "line"), 60), color = J.S(args, "color"), key = Clip(J.S(args, "key"), 120);
        if (!System.Text.RegularExpressions.Regex.IsMatch(color, "^#[0-9a-fA-F]{6}$")) color = "";
        if (word == "" && line == "") throw new ArgumentException("A flash needs a word or a line.");
        lock (flashKeys)
        {
            long at;
            if (key != "" && flashKeys.TryGetValue(key, out at) && now - at < 60000) return false;
            if (flashKeys.Count > 200) flashKeys.Clear();
            if (key != "") flashKeys[key] = now;
        }
        Interlocked.Exchange(ref ovFlash, new[] { word, line, color, (now + 4000).ToString(System.Globalization.CultureInfo.InvariantCulture) });
        ovForce = true; ovWake.Set();
        return true;
    }
    static string Clip(string s, int n) { s = (s ?? "").Trim(); return s.Length > n ? s.Substring(0, n - 1) + "…" : s; }

    // ---------- Plugins' keyboard add-ins ----------
    // centerpiece "overlayAddin" { id, name, w, h, template }: the panel registers one for each allowed plugin's manifest
    // entry (id "plugin:<plugin id>:<add-in id>"); "overlayAddinRemove" { id } when the plugin is turned off or removed.
    static object OverlayAddinRegister(object args)
    {
        var id = J.S(args, "id");
        if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^(plugin|panel):[a-z0-9._-]{1,64}:[A-Za-z0-9_]{1,32}$")) throw new ArgumentException("An add-in id is plugin:<plugin>:<add-in>.");
        var old = OverlayAddins.Get(id);
        if (old == null && OverlayAddins.All().Count(a => !a.BuiltIn && (a.Id.StartsWith("plugin:") || a.Id.StartsWith("panel:"))) >= 40) throw new ArgumentException("Too many keyboard add-ins.");
        var template = J.Get(args, "template") as Dictionary<string, object>;
        if (template == null) throw new ArgumentException("A keyboard add-in needs a template.");
        var t = new Dictionary<string, object>();
        foreach (var k in new[] { "label", "value", "sub", "bar", "tone" }) t[k] = Clip(J.S(template, k), 80);
        string name = Clip(J.S(args, "name"), 60);
        int w = J.Get(args, "w") == null ? 240 : (int)J.N(args, "w"), h = J.Get(args, "h") == null ? 104 : (int)J.N(args, "h");
        // The panel sends its list again every 10 minutes (in case the companion restarted): the same add-in again changes
        // nothing, so the frame is not redrawn and the screens are not told.
        var sig = name + "|" + w + "|" + h + "|" + J.Text(t);
        lock (templateSigs) { string was; if (old != null && templateSigs.TryGetValue(id, out was) && was == sig) return false; templateSigs[id] = sig; }
        RegisterTemplate(id, name == "" ? id : name, "Plugins", w, h, t);
        return true;
    }
    static readonly Dictionary<string, string> templateSigs = new Dictionary<string, string>();
    // "overlayAddinKeep" { ids }: drops every plugin add-in not listed (the panel sends its whole list each time; panel: ones are left).
    static object OverlayAddinKeep(object args)
    {
        var keep = new HashSet<string>((J.Get(args, "ids") as object[] ?? new object[0]).Select(x => x as string ?? ""));
        int n = 0;
        foreach (var a in OverlayAddins.All().Where(a => !a.BuiltIn && a.Id.StartsWith("plugin:") && !keep.Contains(a.Id)))
            if ((bool)OverlayAddinRemove(J.O("id", a.Id))) n++;
        return n;
    }
    static object OverlayAddinRemove(object args)
    {
        var id = J.S(args, "id");
        var a = OverlayAddins.Get(id);
        if (a == null || a.BuiltIn || !(id.StartsWith("plugin:") || id.StartsWith("panel:"))) return false;
        OverlayAddins.Remove(id);
        lock (templateValues) templateValues.Remove(id);
        lock (templateSigs) templateSigs.Remove(id);
        return true;
    }

    // An add-in that throws while drawing: logged once per message, and the rest of the frame is drawn.
    readonly HashSet<string> addinErrors = new HashSet<string>();
    void AddinFailed(string id, Exception e)
    {
        lock (addinErrors) if (addinErrors.Count < 50 && addinErrors.Add(id + e.Message)) Log.Write("centerpiece overlay: add-in " + id + ": " + e.Message);
    }

    // The model, for any item: built-ins keep their own; an add-in's comes from its Model; a missing one is skipped.
    string ItemModel(OvItem item)
    {
        var a = OverlayAddins.Get(item.P);
        if (a == null) return "missing";
        if (a.BuiltIn) return PluginModel(item.P, item);
        try { return a.Model(new AddinContext(this, item)) ?? ""; }
        catch (Exception e) { AddinFailed(item.P, e); return "error"; } // a fixed model: a changing message must not redraw every tick
    }

    static long FlashEnd(string[] f) { long t; return long.TryParse(f[3], out t) ? t : 0; }

    // Part of the frame's model: the flash while it shows.
    string FlashModel()
    {
        var f = Volatile.Read(ref ovFlash);
        if (f == null) return "";
        if (NowMs() > FlashEnd(f)) { Interlocked.CompareExchange(ref ovFlash, null, f); return ""; } // only this one: a newer flash stays
        return f[0] + "|" + f[1] + "|" + f[2] + "|" + f[3];
    }

    // Drawn last, over everything, across the top of the screen.
    void DrawFlash(Graphics g)
    {
        var f = Volatile.Read(ref ovFlash);
        if (f == null || NowMs() > FlashEnd(f)) return;
        var t = OverlayTheme.Current;
        var tone = f[2] != "" ? ColorTranslator.FromHtml(f[2]) : t.Accent;
        var r = new RectangleF((ScreenW - 860) / 2f, 6, 860, 100);
        using (var p = Rounded(r, 16))
        {
            using (var b = new SolidBrush(Color.FromArgb(245, t.Panel))) g.FillPath(b, p);
            using (var pen = new Pen(tone, 4)) g.DrawPath(pen, p);
        }
        Text(g, f[0], 18, FontStyle.Bold, tone, new RectangleF(r.X + 24, r.Y + 14, r.Width - 48, 28), StringAlignment.Near);
        Text(g, f[1], 26, FontStyle.Bold, t.Text, new RectangleF(r.X + 24, r.Y + 42, r.Width - 48, 44), StringAlignment.Near);
    }
}

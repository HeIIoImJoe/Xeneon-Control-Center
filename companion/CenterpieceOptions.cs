using System;
using System.Collections.Generic;
using System.Linq;

// Small per-plugin choices, kept in the item's "s" as "key=value;key=value". The first choice of each is the default.
partial class CenterpieceService
{
    // key, label, then value / label pairs
    static readonly string[] OptBackground = { "box", "Background", "on", "Panel", "off", "None" };
    static readonly string[] OptGraph = { "graph", "Graph", "on", "Show", "off", "Hide" };
    static readonly Dictionary<string, string[][]> Options = new Dictionary<string, string[][]>
    {
        { "discord", new[] {
            new[] { "heads", "Heads", "centre", "Centre", "left", "Left", "right", "Right", "split", "Avoid middle" },
            new[] { "names", "Names", "on", "Show", "off", "Hide" },
            new[] { "notes", "Notifications", "on", "Show", "off", "Hide" } } },
        { "media", new[] {
            new[] { "art", "Album art", "on", "Show", "off", "Hide" },
            new[] { "bar", "Progress", "on", "Show", "off", "Hide" } } },
        { "clock", new[] {
            new[] { "hours", "Hours", "24", "24 hour", "12", "12 hour" },
            new[] { "date", "Date", "on", "Show", "off", "Hide" } } },
    };

    static string[][] OptionsFor(string plugin)
    {
        if (plugin == "caps") return new string[0][];
        var addin = OverlayAddins.Get(plugin);
        if (addin != null && !addin.BuiltIn) return addin.CurrentOptions();
        string[][] own;
        var list = new List<string[]>(Options.TryGetValue(plugin, out own) ? own : new string[0][]);
        if (Readings.ContainsKey(plugin) || Groups.ContainsKey(plugin)) list.Add(OptGraph);
        return list.ToArray();
    }

    static object OptionsView(string plugin)
    {
        var list = OptionsFor(plugin).Select(o => (object)J.O("key", o[0], "label", o[1],
            "choices", Enumerable.Range(0, (o.Length - 2) / 2).Select(n => (object)new object[] { o[2 + n * 2], o[3 + n * 2] }).ToArray())).ToList();
        if (plugin != "caps") list.Add(J.O("key", "op", "label", "Background", "slider", new object[] { 0, 100, 5 }));
        return list.ToArray();
    }

    // The item being drawn; Render draws one item at a time under its own lock.
    OvItem ovDrawing;

    // How solid the plugin's background panel is, 0 to 100 per cent (kept as op=NN; the older box=off means 0).
    static int Opacity(OvItem item)
    {
        if (item == null || item.P == "caps" || string.IsNullOrEmpty(item.S)) return 100;
        foreach (var part in item.S.Split(';'))
        {
            int v;
            if (part.StartsWith("op=") && int.TryParse(part.Substring(3), out v)) return Math.Max(0, Math.Min(100, v));
        }
        return item.S.Split(';').Contains("box=off") ? 0 : 100;
    }

    string Opt(string key) { return OptOf(ovDrawing, key); }

    // An add-in's choice for one item (add-ins get their own item, so a model can read it outside drawing).
    string OptOf(OvItem item, string key)
    {
        var def = OptionsFor(item == null ? "" : item.P).FirstOrDefault(o => o[0] == key);
        string fallback = def == null ? "" : def[2];
        if (item == null || item.P == "caps" || string.IsNullOrEmpty(item.S)) return fallback;
        foreach (var part in item.S.Split(';'))
        {
            int eq = part.IndexOf('=');
            if (eq > 0 && part.Substring(0, eq) == key)
            {
                var v = part.Substring(eq + 1);
                if (def == null) return v;
                for (int n = 2; n < def.Length; n += 2) if (def[n] == v) return v;
            }
        }
        return fallback;
    }
}

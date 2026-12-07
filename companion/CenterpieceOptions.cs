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
        string[][] own;
        var list = new List<string[]>(Options.TryGetValue(plugin, out own) ? own : new string[0][]);
        if (Readings.ContainsKey(plugin) || Groups.ContainsKey(plugin)) list.Add(OptGraph);
        list.Add(OptBackground);
        return list.ToArray();
    }

    static object OptionsView(string plugin)
    {
        return OptionsFor(plugin).Select(o => (object)J.O("key", o[0], "label", o[1],
            "choices", Enumerable.Range(0, (o.Length - 2) / 2).Select(n => (object)new object[] { o[2 + n * 2], o[3 + n * 2] }).ToArray())).ToArray();
    }

    // The item being drawn; Render draws one item at a time under its own lock.
    OvItem ovDrawing;

    string Opt(string key)
    {
        var item = ovDrawing;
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

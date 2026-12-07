using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Media;
using System.Threading;

// ---------- Sticky notes: kept on the PC so every screen shares them, with reminders that ring here ----------

class NotesService : Service
{
    public override bool AlwaysOn { get { return true; } } // reminders ring on any page
    public static readonly string[] BuiltIn = { "WORK", "HOME", "TO DO", "SHOPPING", "URGENT" };
    static readonly string file = Path.Combine(Store.Dir, "notes.json");
    readonly object gate = new object();
    List<Dictionary<string, object>> notes = new List<Dictionary<string, object>>();
    List<string> stacks = new List<string>(); // custom stacks, after the built-in ones
    Dictionary<string, object> settings = J.O("accent", "#ffb020", "sound", true);
    long rev = 1;

    public NotesService() : base("notes", 1000)
    {
        try
        {
            if (File.Exists(file))
            {
                var d = J.Parse(File.ReadAllText(file));
                notes = J.A(d, "notes").OfType<Dictionary<string, object>>().ToList();
                stacks = J.A(d, "stacks").Select(s => Convert.ToString(s)).ToList();
                var s2 = J.Get(d, "settings") as Dictionary<string, object>;
                if (s2 != null) foreach (var kv in s2) settings[kv.Key] = kv.Value;
            }
        }
        catch (Exception e) { Log.Write("notes: could not read notes.json: " + e.Message); }
        new Thread(Chime) { IsBackground = true, Name = "notes-chime" }.Start();
    }

    static double Now() { return (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
    static bool Ringing(Dictionary<string, object> n) { var at = J.N(n, "alarm"); return at > 0 && at <= Now(); }

    void Save()
    {
        rev++;
        var text = J.Text(J.O("notes", notes.ToArray(), "stacks", stacks.ToArray(), "settings", settings));
        try
        {
            File.WriteAllText(file + ".new", text);
            if (File.Exists(file)) File.Replace(file + ".new", file, file + ".bak"); else File.Move(file + ".new", file);
        }
        catch (Exception e) { Log.Write("notes: could not save: " + e.Message); }
    }

    protected override object Read()
    {
        lock (gate)
            return J.O("rev", rev, "notes", notes.ToArray(), "stacks", BuiltIn.Concat(stacks).ToArray(), "custom", stacks.ToArray(), "settings", settings,
                "ringing", notes.Where(Ringing).Select(n => J.S(n, "id")).ToArray());
    }

    Dictionary<string, object> Find(string id) { return notes.FirstOrDefault(n => J.S(n, "id") == id); }

    public override object Do(string action, object a)
    {
        lock (gate)
        {
            switch (action)
            {
                // A whole note from the panel, new or changed. Only the fields a note has are kept.
                case "save":
                    {
                        var n = J.Get(a, "note") as Dictionary<string, object>;
                        var id = J.S(n, "id");
                        if (id == "") throw new ArgumentException("A note needs an id.");
                        var keep = new Dictionary<string, object>();
                        foreach (var k in new[] { "id", "text", "color", "size", "stack", "todo", "items", "x", "y", "z", "pinned", "alarm", "created", "fresh" })
                            if (n.ContainsKey(k)) keep[k] = n[k];
                        var at = notes.FindIndex(x => J.S(x, "id") == id);
                        if (at >= 0) notes[at] = keep; else notes.Add(keep);
                        break;
                    }
                case "remove": notes.RemoveAll(x => J.S(x, "id") == J.S(a, "id")); break;
                // Positions on the board after a drag: [{ id, x, y, z }].
                case "place":
                    foreach (var m in J.A(a, "moves"))
                    {
                        var n = Find(J.S(m, "id"));
                        if (n == null) continue;
                        n["x"] = J.N(m, "x"); n["y"] = J.N(m, "y"); n["z"] = J.N(m, "z"); n["fresh"] = false;
                    }
                    break;
                case "addStack":
                    {
                        var name = J.S(a, "name").Trim().ToUpperInvariant();
                        if (name == "") throw new ArgumentException("Give the stack a name.");
                        if (name.Length > 24) name = name.Substring(0, 24);
                        if (BuiltIn.Contains(name) || stacks.Contains(name)) throw new ArgumentException("There is already a stack called " + name + ".");
                        stacks.Add(name);
                        break;
                    }
                // A custom stack goes; its notes move to HOME.
                case "removeStack":
                    {
                        var name = J.S(a, "name");
                        if (!stacks.Remove(name)) throw new ArgumentException("Only stacks you made can be deleted.");
                        foreach (var n in notes.Where(x => J.S(x, "stack") == name)) n["stack"] = "HOME";
                        break;
                    }
                // Reminders: a time in milliseconds since 1970, or 0 to cancel.
                case "alarm": { var n = Find(J.S(a, "id")); if (n != null) n["alarm"] = J.N(a, "at"); break; }
                case "dismiss": { var n = Find(J.S(a, "id")); if (n != null) n["alarm"] = 0.0; break; }
                case "snooze": { var n = Find(J.S(a, "id")); if (n != null) n["alarm"] = Now() + Math.Max(1, J.N(a, "minutes")) * 60000; break; }
                case "settings":
                    foreach (var k in new[] { "accent", "sound" }) if (J.Get(a, k) != null) settings[k] = J.Get(a, k);
                    break;
                default: return base.Do(action, a);
            }
            Save();
            return J.O("rev", rev);
        }
    }

    // ---------- The chime: three warm notes, again every few seconds while a reminder rings ----------

    static byte[] ChimeSound()
    {
        const int rate = 44100;
        var tones = new[] { 523.25, 659.25, 783.99 }; // C, E, G
        double step = 0.26, ring = 1.3;
        int total = (int)((step * (tones.Length - 1) + ring) * rate);
        var mix = new double[total];
        for (int t = 0; t < tones.Length; t++)
        {
            int start = (int)(t * step * rate);
            for (int i = 0; i < ring * rate && start + i < total; i++)
            {
                double s = (double)i / rate;
                double env = Math.Min(1, s / 0.012) * Math.Exp(-s * 3.2); // soft start, long fade, like a struck bell
                double f = tones[t];
                mix[start + i] += env * (Math.Sin(2 * Math.PI * f * s) + 0.28 * Math.Sin(4 * Math.PI * f * s) + 0.08 * Math.Sin(6 * Math.PI * f * s));
            }
        }
        using (var ms = new MemoryStream())
        using (var w = new BinaryWriter(ms))
        {
            w.Write("RIFF".ToCharArray()); w.Write(36 + total * 2); w.Write("WAVE".ToCharArray());
            w.Write("fmt ".ToCharArray()); w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16);
            w.Write("data".ToCharArray()); w.Write(total * 2);
            foreach (var v in mix) w.Write((short)Math.Max(-32767, Math.Min(32767, v * 0.22 * 32767)));
            w.Flush();
            return ms.ToArray();
        }
    }

    void Chime()
    {
        var sound = ChimeSound();
        while (true)
        {
            Thread.Sleep(500);
            bool ring;
            lock (gate) ring = notes.Any(Ringing) && !(settings.ContainsKey("sound") && settings["sound"] is bool && !(bool)settings["sound"]);
            if (!ring) continue;
            try { using (var ms = new MemoryStream(sound)) using (var p = new SoundPlayer(ms)) p.PlaySync(); }
            catch (Exception e) { Log.Write("notes: chime: " + e.Message); Thread.Sleep(10000); }
            Thread.Sleep(2200);
        }
    }
}

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Media;
using System.Runtime.InteropServices;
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
    // Rises with every change, across restarts too: an open panel takes no notes with a lower number than it has seen.
    long rev = (long)Now();

    // Read when a note changes (Do) or a reminder falls due (Chime), not by the clock.
    readonly AutoResetEvent changed = new AutoResetEvent(false);
    bool unsaved; // the last save did not reach the disk: tried again until it does
    internal Action<byte[]> Play = SoundService.Out;

    public NotesService() : base("notes", 60000)
    {
        if (File.Exists(file) && !Load(file))
        {
            // Kept aside before anything is saved over it; the copy from the save before it is tried instead.
            try { File.Copy(file, file + ".broken", true); } catch (Exception e) { Log.Write("notes: could not keep the unreadable file: " + e.Message); }
            if (!File.Exists(file + ".bak") || !Load(file + ".bak")) problem = "The notes file on your PC could not be read. It was kept as notes.json.broken in the app's data folder.";
        }
        new Thread(Chime) { IsBackground = true, Name = "notes-chime" }.Start();
    }

    string problem; // why the saved notes could not be read, or null

    bool Load(string from)
    {
        try
        {
            var d = J.Parse(File.ReadAllText(from)) as Dictionary<string, object>;
            if (d == null) throw new InvalidDataException("it does not hold notes");
            notes = J.A(d, "notes").OfType<Dictionary<string, object>>().ToList();
            stacks = J.A(d, "stacks").Select(s => Convert.ToString(s)).ToList();
            var s2 = J.Get(d, "settings") as Dictionary<string, object>;
            if (s2 != null) foreach (var kv in s2) settings[kv.Key] = kv.Value;
            return true;
        }
        catch (Exception e) { Log.Write("notes: could not read " + Path.GetFileName(from) + ": " + e.Message); return false; }
    }

    static double Now() { return (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
    // When a repeating reminder rings next: the same local time of day as the first one, on the next day that fits and is
    // still to come. So a PC that was off for a week rings once, and a clock change does not move the time.
    internal static double Next(double first, string repeat, double now, TimeZoneInfo zone = null)
    {
        zone = zone ?? TimeZoneInfo.Local;
        var epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var from = TimeZoneInfo.ConvertTimeFromUtc(epoch.AddMilliseconds(first), zone);
        var day = TimeZoneInfo.ConvertTimeFromUtc(epoch.AddMilliseconds(now), zone).Date;
        if (day < from.Date) day = from.Date;
        for (int i = 0; i < 70; i++, day = day.AddDays(1))
        {
            bool fits = repeat == "day" || (repeat == "weekdays" && day.DayOfWeek != DayOfWeek.Saturday && day.DayOfWeek != DayOfWeek.Sunday)
                || (repeat == "week" && day.DayOfWeek == from.DayOfWeek)
                || (repeat == "month" && day.Day == Math.Min(from.Day, DateTime.DaysInMonth(day.Year, day.Month))); // the 31st is the last day of a shorter month
            if (!fits) continue;
            var at = DateTime.SpecifyKind(day + from.TimeOfDay, DateTimeKind.Unspecified);
            if (zone.IsInvalidTime(at)) at = at.AddHours(1); // the hour the clocks skip in spring
            var ms = (TimeZoneInfo.ConvertTimeToUtc(at, zone) - epoch).TotalMilliseconds;
            if (ms > now) return ms;
        }
        return 0;
    }

    static bool Ringing(Dictionary<string, object> n) { var at = J.N(n, "alarm"); return at > 0 && at <= Now(); }

    void Save()
    {
        rev++;
        Write();
        changed.Set();
    }

    void Write()
    {
        var text = J.Text(J.O("notes", notes.ToArray(), "stacks", stacks.ToArray(), "settings", settings));
        try
        {
            File.WriteAllText(file + ".new", text);
            if (File.Exists(file)) File.Replace(file + ".new", file, file + ".bak"); else File.Move(file + ".new", file);
            unsaved = false;
        }
        catch (Exception e) { if (!unsaved) Log.Write("notes: could not save, trying again: " + e.Message); unsaved = true; }
    }

    protected override object Read()
    {
        lock (gate)
            return J.O("rev", rev, "notes", notes.ToArray(), "stacks", BuiltIn.Concat(stacks).ToArray(), "custom", stacks.ToArray(), "settings", settings, "problem", problem,
                "ringing", notes.Where(Ringing).Select(n => J.S(n, "id")).ToArray());
    }

    Dictionary<string, object> Find(string id) { return notes.FirstOrDefault(n => J.S(n, "id") == id); }

    // Puts a tile's text on the PC's clipboard, when its Copy button is tapped.
    static void Copy(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) throw new ArgumentException("There is nothing to copy.");
        if (text.Length > 200000) throw new ArgumentException("That is too long to copy.");
        Exception failed = null;
        var t = new Thread(() => { try { System.Windows.Forms.Clipboard.SetText(text); } catch (Exception e) { failed = e; } }) { IsBackground = true };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        if (!t.Join(5000)) throw new InvalidOperationException("Could not copy to the clipboard: another program is holding it. Try again.");
        if (failed != null) throw new InvalidOperationException("Could not copy to the clipboard: " + failed.Message);
    }

    // The text on the PC's clipboard, read only when the person taps for it. Password managers mark what must not be kept: that is refused.
    static string Paste()
    {
        string text = null; bool secret = false; Exception failed = null;
        var t = new Thread(() =>
        {
            try
            {
                var d = System.Windows.Forms.Clipboard.GetDataObject();
                if (d == null) return;
                secret = Private(d);
                if (!secret) text = d.GetData(System.Windows.Forms.DataFormats.UnicodeText, true) as string;
            }
            catch (Exception e) { failed = e; }
        }) { IsBackground = true };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        if (!t.Join(5000) || failed != null) throw new InvalidOperationException("The clipboard could not be read: another program is holding it. Try again.");
        if (secret) throw new InvalidOperationException("The program you copied that from marked it as private (a password, perhaps), so it was not read.");
        if (string.IsNullOrWhiteSpace(text)) throw new InvalidOperationException("There is no text on the PC's clipboard. Copy some there first.");
        if (text.Length > 20000) throw new InvalidOperationException("That is too long for a note (" + text.Length.ToString("N0") + " characters).");
        return text;
    }

    internal static bool Private(System.Windows.Forms.IDataObject d)
    {
        if (d.GetDataPresent("ExcludeClipboardContentFromMonitorProcessing") || d.GetDataPresent("Clipboard Viewer Ignore")) return true;
        var may = d.GetDataPresent("CanIncludeInClipboardHistory") ? d.GetData("CanIncludeInClipboardHistory") as MemoryStream : null;
        return may != null && may.Length > 0 && may.ToArray().Take(4).All(b => b == 0);
    }

    public override object Do(string action, object a)
    {
        if (action == "paste") return J.O("text", Paste());
        if (action == "listen") return Dictation.Do(J.S(a, "step"));
        if (action == "copy") { Copy(J.S(a, "text")); return null; }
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
                        foreach (var k in new[] { "id", "text", "color", "size", "stack", "todo", "items", "x", "y", "z", "pinned", "alarm", "created", "fresh", "repeat", "repeatFrom", "app", "appName" })
                            if (n.ContainsKey(k)) keep[k] = n[k];
                        var at = notes.FindIndex(x => J.S(x, "id") == id);
                        // The panel did not touch the reminder: the one kept here is newer when it was just dismissed or snoozed.
                        if (at >= 0 && J.B(a, "keepAlarm")) keep["alarm"] = J.N(notes[at], "alarm");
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
                case "dismiss":
                    {
                        var n = Find(J.S(a, "id"));
                        if (n == null) break;
                        var first = J.N(n, "repeatFrom");
                        n["alarm"] = J.S(n, "repeat") == "" ? 0.0 : Next(first > 0 ? first : J.N(n, "alarm"), J.S(n, "repeat"), Now());
                        break;
                    }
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
        var due = "";
        while (true)
        {
            string now; double next;
            lock (gate)
            {
                if (unsaved) Write();
                now = string.Join(",", notes.Where(Ringing).Select(n => J.S(n, "id")));
                next = notes.Select(n => J.N(n, "alarm")).Where(at => at > Now()).DefaultIfEmpty(0).Min();
            }
            if (now != due) { due = now; Refresh(); } // the panel shows it at once
            if (now == "")
            {
                // Asleep until the next reminder or a change; looked at every 20 seconds, as the PC may have slept or its clock been set.
                changed.WaitOne(unsaved ? 5000 : next == 0 ? Timeout.Infinite : (int)Math.Max(10, Math.Min(20000, next - Now() + 10)));
                continue;
            }
            Thread.Sleep(500);
            bool ring;
            lock (gate) ring = notes.Any(Ringing) && !SoundService.Muted && !(settings.ContainsKey("sound") && settings["sound"] is bool && !(bool)settings["sound"]);
            if (!ring) continue;
            try { Play(sound); }
            catch (Exception e) { Log.Write("notes: chime: " + e.Message); Thread.Sleep(10000); }
            Thread.Sleep(2200);
        }
    }
}

// ---------- Speaking a note ----------
// The microphone is open only between "start" and "stop" (the button is held), for a minute at most; if the panel goes quiet
// for three seconds it is closed. What was said is turned into words on this PC by Windows' own offline recogniser, after the
// microphone is closed, and the sound is then dropped: nothing is written to disk or sent anywhere.
static class Dictation
{
    const int Rate = 16000, Most = 60;
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct Format { public short Tag, Channels; public int Rate, Bytes; public short Block, Bits, Extra; }
    [StructLayout(LayoutKind.Sequential)] struct Header { public IntPtr Data; public int Length, Recorded; public IntPtr User; public int Flags, Loops; public IntPtr Next, Reserved; }
    [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, int device, ref Format f, IntPtr callback, IntPtr instance, int flags);
    [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);

    static readonly object gate = new object();
    static IntPtr mic, header, data;
    static DateTime started, asked;

    public static object Do(string step)
    {
        if (step == "start") { Words(null); lock (gate) { Close(); Open(); } return J.O("on", true); }
        if (step == "still") { lock (gate) { asked = DateTime.UtcNow; return J.O("on", mic != IntPtr.Zero); } }
        if (step != "stop") throw new ArgumentException("Unknown step.");
        byte[] sound;
        lock (gate) sound = Close();
        if (sound == null) throw new InvalidOperationException("The microphone was closed already, so nothing was kept. Hold the button while you speak.");
        if (sound.Length < Rate) throw new InvalidOperationException("That was too short. Hold the button while you speak.");
        if (Loudest(sound) < 300) throw new InvalidOperationException("Nothing was heard. Check that the microphone Windows uses is not muted.");
        var said = Words(sound);
        if (said == "") throw new InvalidOperationException("No words could be made out. Try again a little closer to the microphone.");
        return J.O("text", said);
    }

    static void Open()
    {
        var f = new Format { Tag = 1, Channels = 1, Rate = Rate, Bytes = Rate * 2, Block = 2, Bits = 16 };
        if (waveInOpen(out mic, -1, ref f, IntPtr.Zero, IntPtr.Zero, 0) != 0) { mic = IntPtr.Zero; throw new InvalidOperationException("No microphone could be opened. Check that one is connected, and that Windows lets desktop apps use it (Settings, Privacy, Microphone)."); }
        int bytes = Rate * 2 * Most, size = Marshal.SizeOf(typeof(Header));
        data = Marshal.AllocHGlobal(bytes); header = Marshal.AllocHGlobal(size);
        Marshal.StructureToPtr(new Header { Data = data, Length = bytes }, header, false);
        waveInPrepareHeader(mic, header, size); waveInAddBuffer(mic, header, size);
        if (waveInStart(mic) != 0) { Close(); throw new InvalidOperationException("The microphone would not start."); }
        started = asked = DateTime.UtcNow;
        new Thread(() =>
        {
            while (true)
            {
                Thread.Sleep(500);
                lock (gate)
                {
                    if (mic == IntPtr.Zero) return;
                    if ((DateTime.UtcNow - asked).TotalSeconds < 3 && (DateTime.UtcNow - started).TotalSeconds < Most + 5) continue;
                    Close(); return;
                }
            }
        }) { IsBackground = true, Name = "notes-microphone" }.Start();
    }

    // Closes the microphone and gives back what it heard; null when it was not open.
    static byte[] Close()
    {
        if (mic == IntPtr.Zero) return null;
        int size = Marshal.SizeOf(typeof(Header));
        waveInReset(mic);
        var h = (Header)Marshal.PtrToStructure(header, typeof(Header));
        var sound = new byte[Math.Max(0, Math.Min(h.Recorded, h.Length))];
        Marshal.Copy(data, sound, 0, sound.Length);
        waveInUnprepareHeader(mic, header, size); waveInClose(mic);
        Marshal.FreeHGlobal(data); Marshal.FreeHGlobal(header);
        mic = header = data = IntPtr.Zero;
        return sound;
    }

    static int Loudest(byte[] sound) { int most = 0; for (int i = 0; i + 1 < sound.Length; i += 2) most = Math.Max(most, Math.Abs((int)BitConverter.ToInt16(sound, i))); return most; }

    // 16 kHz, 16 bit, one channel, into words. null only checks that this PC can do it. System.Speech is part of Windows' .NET;
    // it is found by name, so nothing is loaded until a note is spoken.
    internal static string Words(byte[] sound)
    {
        System.Reflection.Assembly speech;
        object info;
        try
        {
            speech = System.Reflection.Assembly.Load("System.Speech, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35");
            var all = ((System.Collections.IEnumerable)speech.GetType("System.Speech.Recognition.SpeechRecognitionEngine").GetMethod("InstalledRecognizers").Invoke(null, null)).Cast<object>().ToList();
            Func<object, string> culture = r => Convert.ToString(r.GetType().GetProperty("Culture").GetValue(r, null));
            var mine = System.Globalization.CultureInfo.CurrentUICulture.Name;
            info = all.FirstOrDefault(r => culture(r) == mine) ?? all.FirstOrDefault(r => culture(r).StartsWith("en")) ?? all.FirstOrDefault();
        }
        catch (Exception e) { Log.Write("notes: speech: " + e.Message); info = null; speech = null; }
        if (info == null) throw new InvalidOperationException("This PC has no offline speech recogniser. Windows adds one with a language's Speech pack (Settings, Time and language).");
        if (sound == null) return "";
        var type = speech.GetType("System.Speech.Recognition.SpeechRecognitionEngine");
        using (var engine = (IDisposable)Activator.CreateInstance(type, info))
        using (var wave = new MemoryStream(sound))
        {
            try
            {
                type.GetMethod("LoadGrammar").Invoke(engine, new[] { Activator.CreateInstance(speech.GetType("System.Speech.Recognition.DictationGrammar")) });
                var bits = Enum.ToObject(speech.GetType("System.Speech.AudioFormat.AudioBitsPerSample"), 16);
                var channel = Enum.ToObject(speech.GetType("System.Speech.AudioFormat.AudioChannel"), 1);
                type.GetMethod("SetInputToAudioStream").Invoke(engine, new[] { wave, Activator.CreateInstance(speech.GetType("System.Speech.AudioFormat.SpeechAudioFormatInfo"), Rate, bits, channel) });
                var said = new List<string>();
                var next = type.GetMethod("Recognize", Type.EmptyTypes);
                for (int i = 0, empty = 0; i < 60 && empty < 2; i++)
                {
                    object r;
                    try { r = next.Invoke(engine, null); }
                    catch (System.Reflection.TargetInvocationException x) { if (x.InnerException is InvalidOperationException) break; throw; } // the sound has been used up
                    if (r == null) { empty++; continue; }
                    said.Add(Convert.ToString(r.GetType().GetProperty("Text").GetValue(r, null)).Trim());
                }
                return string.Join(" ", said.Where(s => s != ""));
            }
            catch (System.Reflection.TargetInvocationException e) { throw new InvalidOperationException("The words could not be made out: " + (e.InnerException ?? e).Message); }
        }
    }
}

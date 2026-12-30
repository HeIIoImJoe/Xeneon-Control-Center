using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

// ---------- Finalmouse Centerpiece keyboard: skins on its screen, and key actuation ----------
// The keyboard is only ever spoken to when the panel asks: reading what it holds (opening the tile, Refresh),
// or a change someone tapped. Its state otherwise comes from memory, and nothing is polled.
// The protocol is the one the open-source Centerpiece Companion uses (USB HID, vendor 0x361D):
//   screen  (pid 0202, 1024-byte reports): [1, len lo, len hi, command, payload]  replies [3, len lo, len hi, command, payload]
//     48 active skin slot (with [slot]: switch to it)   8 [slot] what a slot holds (JSON)   7 [slot] its thumbnail in pieces
//     upload: type 1 (the JSON describing the file) then type 0 (the file), each as start [type], pieces 16, a beat 17
//     every MB, end 32; the keyboard answers 32 [status, type, ...].
//   keys    (pid 0200, 64-byte reports): [3, len+2, 240, command, payload]  replies [4, len, 241, command, payload]
//     22 profile   24 [profile] its name   9/16/17 [start, count] actuation / rapid trigger / sensitivity tables
//     10/13/14 [index, value] set one key   18 save to the keyboard
partial class CenterpieceService : Service
{
    public static CenterpieceService Instance;
    const string ScreenId = "vid_361d&pid_0202", KeysId = "vid_361d&pid_0200";
    const long MaxFile = 128L << 20;
    static readonly string dir = Path.Combine(Store.Dir, "keyboard"), libraryDir = Path.Combine(dir, "library"), thumbDir = Path.Combine(dir, "thumbs");
    static readonly string[] imageTypes = { "png", "jpg", "jpeg" }, videoTypes = { "mp4", "mov", "avi" };
    // Physical key i (left to right, top to bottom) is entry Codes[i]-1 in the keyboard's tables.
    static readonly int[] Codes = { 68, 67, 1, 24, 23, 22, 49, 50, 51, 52, 56, 55, 54, 53, 34, 35, 16, 15, 14, 2, 3, 8, 7, 6, 5, 17, 18, 19, 20, 21, 33, 36, 27, 28, 32, 31, 30, 29, 10, 11, 12, 13, 65, 66, 4, 61, 41, 42, 43, 44, 26, 25, 48, 47, 46, 45, 9, 37, 62, 63, 64, 57, 58, 59, 60, 40, 39, 38 };

    readonly object device = new object(), gate = new object(), jobGate = new object();
    volatile string doing = "";    // what the keyboard is busy with, shown on the tile
    volatile int switchingTo;      // the skin slot a switch is on its way to, 0 = none
    long sent, size;               // upload progress
    string error = "", note = "";
    int active;                    // 0 = not read yet
    object[] slots;                // what each of the five slots holds, as last read
    DateTime readAt;
    Tables tuning;                 // the key settings, as last read
    volatile bool picking;

    class Tables { public string Serial; public int Profile; public string Name; public int[][] T; public string[] Profiles; public KeysCopy Before; }

    public CenterpieceService() : base("centerpiece", 3000) { Instance = this; OverlayInit(); LedInit(); DimInit(); }

    protected override object Read()
    {
        // After a keyboard add-in's values or a flash (which can come twice a second), the server's refresh is skipped:
        // nothing here changed, and looking for the keyboard again each time costs a device scan.
        if (Interlocked.Exchange(ref quietRead, 0) == 1 && Snapshot != null) return Snapshot;
        // Only asks Windows what is plugged in (one listing for every check below); the keyboard itself is not spoken to here.
        var devices = Hid.Devices();
        Func<string, bool> has = p => Hid.Present(p, devices);
        bool plugged = has(ScreenId);
        if (plugged) RetryThumbnails();
        object[] known;
        lock (gate) known = slots;
        var studio = StudioView(known);
        StudioStillsWanted(known, studio); // a Studio skin new to the keyboard gets its full-size picture made, in the background
        lock (gate)
            return J.O("plugged", plugged, "keys", has(KeysId), "doing", doing, "switching", switchingTo, "sent", sent, "size", size, "error", error, "note", note,
                "active", active, "bright", bright < 0 ? null : (object)bright, "usb", usb < 0 ? null : (object)usb, "dim", J.O("minutes", dimMin, "to", dimTo), "slots", slots, "readAt", slots == null ? 0 : (readAt - new DateTime(1970, 1, 1)).TotalMilliseconds,
                "library", Library(), "folders", SkinFolders().Length, "otherApp", OtherApp(), "tuning", tuning == null ? null : TuningView(tuning),
                "mouse", slx.Concat(ulx).Concat(ulxCable).Any(has), "mice", new[] { slx.Any(has) ? "slx" : null, ulx.Concat(ulxCable).Any(has) ? "ulx" : null }.Where(x => x != null).ToArray(), "mouseNow", mouseNow, "mouseAt", mouseSeen == null ? 0 : Math.Round((mouseAt - new DateTime(1970, 1, 1)).TotalMilliseconds), "overlay", OverlayView(), "studio", studio, "native", NativeView());
    }


    // The keyboard can make a skin's small picture some time after it is installed (interactive .pak skins especially),
    // so missing ones are asked for again now and then while the panel is open. Reading only.
    DateTime thumbsTriedAt;
    void RetryThumbnails()
    {
        object[] list;
        lock (gate) list = slots;
        if (list == null || doing != "" || ovAsleep != null || (DateTime.UtcNow - thumbsTriedAt).TotalSeconds < 60) return;
        var missing = list.OfType<Dictionary<string, object>>().Where(s => !J.B(s, "empty") && SafeId(J.S(s, "id")) && !File.Exists(Path.Combine(thumbDir, J.S(s, "id") + ".img"))).ToList();
        if (missing.Count == 0) return;
        thumbsTriedAt = DateTime.UtcNow;
        ThreadPool.QueueUserWorkItem(_ =>
        {
            if (OtherApp() || !Hid.Present(ScreenId) || !Monitor.TryEnter(device, 500)) return;
            bool got = false;
            try
            {
                using (var link = Link.Open(ScreenId, 1, 3))
                    if (link != null)
                        foreach (var s in missing)
                        {
                            var bytes = Thumbnail(link, (int)J.N(s, "slot"));
                            if (bytes == null) continue;
                            Directory.CreateDirectory(thumbDir);
                            File.WriteAllBytes(Path.Combine(thumbDir, J.S(s, "id") + ".img"), bytes);
                            lock (gate) s["pic"] = true;
                            got = true;
                        }
            }
            catch (Exception e) { Log.Write("centerpiece: thumbnails again: " + e.Message); }
            finally { Monitor.Exit(device); }
            if (got) Changes.Bump();
        });
    }
    // The Centerpiece Companion app uses the same screen connection; changes wait until it is closed.
    // Only the real app counts. Its exe is also run as plain Node (ELECTRON_RUN_AS_NODE, e.g. "--check file.js" syntax
    // checks or scripts), which never touches the keyboard: the real app always has Electron helper processes
    // ("--type=gpu-process", "--type=utility"...) or a window, and Node runs have neither. Looked at once per 5 s.
    static bool otherAppNow;
    static DateTime otherAppAt = DateTime.MinValue;
    static readonly object otherAppGate = new object();
    static bool OtherApp()
    {
        lock (otherAppGate)
        {
            if ((DateTime.UtcNow - otherAppAt).TotalSeconds < 5) return otherAppNow;
            otherAppAt = DateTime.UtcNow;
            otherAppNow = CompanionRunning();
            return otherAppNow;
        }
    }
    static bool CompanionRunning()
    {
        Process[] all;
        try { all = Process.GetProcessesByName("Centerpiece Companion"); } catch (Exception) { return false; }
        if (all.Length == 0) return false;
        try
        {
            foreach (var p in all) try { if (p.MainWindowHandle != IntPtr.Zero) return true; } catch (Exception) { }
            using (var s = new System.Management.ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE Name = 'Centerpiece Companion.exe'"))
            using (var found = s.Get())
            {
                foreach (System.Management.ManagementObject m in found)
                    using (m)
                    {
                        var line = m["CommandLine"] as string;
                        if (line == null) return true; // another user's or an elevated process: cannot tell, so assume the real app
                        if (line.Contains("--type=")) return true;
                    }
                return false; // only Node runs of its exe
            }
        }
        catch (Exception) { return true; } // cannot tell: the safe answer keeps the keyboard to one app
        finally { foreach (var p in all) p.Dispose(); }
    }

    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "refresh": Scan(true); Run("Reading the keyboard", false, link => ReadSkins(link, true)); return null; // Refresh also looks through the skin folders again
            case "select":
                {
                    int slot = (int)J.N(args, "slot");
                    if (slot < 1 || slot > 5) throw new ArgumentException("Choose a skin slot from 1 to 5.");
                    lock (jobGate)
                    {
                        // A second tap on the same skin while it is switching changes nothing: the switch is sent only once.
                        if (doing != "" && switchingTo == slot) return null;
                        Run("Switching skin", false, link => ReadSkins(link, false, ShowSkin(link, slot)), slot);
                    }
                    return null;
                }
            case "install": Install(J.S(args, "id"), (int)J.N(args, "slot"), J.B(args, "show"), J.S(args, "replacing")); return null;
            // For a test install (keyfx.js "Check fps on keyboard"): whether the skin in a slot can be put back from this PC, and putting it back.
            case "slotSource": return J.O("canRestore", SlotSource(J.Get(args, "old")) != null);
            case "restoreSlot":
                {
                    var old = J.Get(args, "old") as Dictionary<string, object>;
                    var path = SlotSource(old);
                    if (path == null) throw new ArgumentException("That skin's file is no longer on this PC, so it can't be put back.");
                    Install(null, (int)J.N(args, "slot"), J.B(args, "show"), J.S(args, "replacing"), path, J.S(old, "name"));
                    return null;
                }

            case "add": Pick(); return null;
            case "fromBackground": return FromBackground(J.S(args, "slot"));
            case "rename": Rename(J.S(args, "id"), J.S(args, "name")); return null;
            case "forget": Forget(J.S(args, "id")); return null;
            case "readKeys": RunKeys(link => { var t = ReadTables(link); t.Profiles = ReadProfiles(link); var pair = ReadSocd(link); lock (gate) { tuning = t; socd = pair; } }); return TuningView(tuning);
            case "keysProfile": return SwitchProfile((int)J.N(args, "value") - 1);
            case "applyKeys": return ApplyKeys(args);
            case "undoKeys": return UndoKeys();
            case "setSocd": return SetSocd(J.Get(args, "on"), J.Get(args, "keys") == null ? null : J.A(args, "keys").Select(k => Convert.ToInt32(k)).ToArray());
            case "renameKeys": return RenameKeys((int)J.N(args, "profile"), J.S(args, "name"));
            case "watchKeys": Interlocked.Exchange(ref quietRead, 1); return WatchKeys();
            case "brightness": return Brightness(J.Get(args, "value"));
            case "dimIdle": return SetDim((int)J.N(args, "minutes"), (int)J.N(args, "to"));
            case "dismiss": lock (gate) { error = ""; note = ""; } return null;
            case "folders": return FolderList();
            case "scanFolders": Scan(true); return null;
            case "pickFolder": PickFolder(); return null;
            case "addFolder": AddFolder(J.S(args, "path")); return FolderList();
            case "removeFolder": SaveFolders(SkinFolders().Where(f => !f.Equals(J.S(args, "path"), StringComparison.OrdinalIgnoreCase))); return FolderList();
            case "preview": return Preview(J.B(args, "mp4"), J.B(args, "av1"));
            case "readMouse": return MouseRead(J.S(args, "which"));
            case "setMouse": return MouseSet(J.S(args, "which"), J.S(args, "what"), J.N(args, "value"), J.S(args, "side"));
            case "renameMouse": return RenameMouse(J.S(args, "which"), (int)J.N(args, "profile"), J.S(args, "name"));
            case "mouseLevels": return MouseLevels(J.B(args, "on"), J.A(args, "colors"));
        }
        if (action.StartsWith("community")) return CommunityDo(action, args); // community skins: browse and submit (CenterpieceCommunity.cs)
        if (action.StartsWith("included")) return IncludedDo(action, args); // the skins and games that come with the app (CenterpieceIncluded.cs)
        if (action.StartsWith("sprite")) return SpriteDo(action, args); // sprites for the key effects editor (CenterpieceSprites.cs)
        if (action.StartsWith("native")) return NativeDo(action, args); // interactive .pak skins (CenterpieceNative.cs)
        if (action.StartsWith("export")) return ExportDo(action, args); // sharing the skins made here (CenterpieceExport.cs)
        if (action.StartsWith("skinmaker")) return SkinMakerDo(action, args); // skins designed by the person's own Claude (SkinMaker.cs)
        if (action.StartsWith("overlay")) return OverlayDo(action, args);
        return base.Do(action, args);
    }

    // ---------- One job at a time on the keyboard's screen connection, run in the background ----------

    void Run(string what, bool change, Action<Link> job, int switching = 0)
    {
        if (change && OtherApp()) throw new ArgumentException("Close Centerpiece Companion first (right-click its tray icon, Quit companion): it uses the same keyboard connection.");
        if (!Hid.Present(ScreenId)) throw new ArgumentException("The Centerpiece keyboard is not plugged in.");
        // Checked and claimed in one step, so two taps at once can never start two jobs
        lock (jobGate)
        {
            if (doing != "") throw new ArgumentException("The keyboard is busy: " + doing.ToLowerInvariant() + ".");
            doing = what;
            switchingTo = switching;
        }
        lock (gate) { error = ""; note = ""; }
        new Thread(() =>
        {
            try
            {
                lock (device)
                    using (var link = Link.Open(ScreenId, 1, 3))
                    {
                        if (link == null) throw new IOException("The keyboard's screen connection could not be opened.");
                        job(link);
                    }
            }
            catch (Exception e)
            {
                Log.Write("centerpiece: " + what + ": " + e.Message);
                lock (gate) error = e.Message;
            }
            finally { lock (jobGate) { switchingTo = 0; doing = ""; } Interlocked.Exchange(ref sent, 0); Interlocked.Exchange(ref size, 0); Refresh(); Changes.Bump(); }
        }) { IsBackground = true, Name = "centerpiece" }.Start();
    }

    // ---------- Skins ----------

    static byte[] Ask(Link link, byte command, byte[] payload, Func<byte[], bool> match, int ms)
    {
        link.Drain();
        link.Screen(command, payload);
        var reply = link.Wait(r => r[3] == command && match(Payload(r)), ms);
        if (reply == null) throw new TimeoutException("The keyboard did not answer. Unplug it and plug it back in if this keeps happening.");
        return Payload(reply);
    }

    static byte[] Payload(byte[] r) { int n = r[1] | r[2] << 8; return r.Skip(4).Take(Math.Min(n, r.Length - 4)).ToArray(); }

    // The skin slot on show; 0 if the keyboard gives no answer in time (it can be too busy while a skin loads),
    // -1 if it answers with something that is not a skin slot.
    static int PeekSlot(Link link, int ms)
    {
        link.Drain();
        link.Screen(48, new byte[0]);
        var r = link.Wait(x => x[3] == 48 && Payload(x).Length == 1, ms);
        if (r == null) return 0;
        int s = Payload(r)[0];
        return s >= 1 && s <= 5 ? s : -1;
    }

    // One reading, asked again a couple of times if the keyboard is slow to answer.
    static int ActiveSlot(Link link)
    {
        for (int i = 0; i < 3; i++)
        {
            int s = PeekSlot(link, i == 0 ? 5000 : 3000);
            if (s > 0) return s;
            if (s < 0) throw new IOException("The keyboard reported an unknown active skin.");
        }
        throw new TimeoutException("The keyboard did not say which skin is on show. Unplug it and plug it back in if this keeps happening.");
    }

    // Waits until the keyboard gives the same slot (want, or any when want is 0) for `hold` ms with nothing else in between.
    // Its first answers after a switch can still be the old skin, an answer can come late, and it may not answer
    // at all while a skin loads, so one reading is never taken as the truth. 0 if that does not happen in time.
    static int Steady(Link link, int want, int seconds, int hold)
    {
        var until = DateTime.UtcNow.AddSeconds(seconds);
        int seen = 0;
        var since = DateTime.UtcNow;
        while (DateTime.UtcNow < until)
        {
            int s = PeekSlot(link, 3000);
            if (s <= 0 || want > 0 && s != want) seen = 0;
            else if (s != seen) { seen = s; since = DateTime.UtcNow; }
            else if ((DateTime.UtcNow - since).TotalMilliseconds >= hold) return s;
            Thread.Sleep(s == 0 ? 100 : 300);
        }
        return 0;
    }

    static Dictionary<string, object> SlotInfo(Link link, int slot)
    {
        var p = Ask(link, 8, new[] { (byte)slot }, x => x.Length > 0 && x[0] == slot, 5000);
        if (p.Length < 2) return J.O("slot", slot, "empty", true);
        var text = Encoding.UTF8.GetString(p, 1, p.Length - 1).TrimEnd('\0');
        var info = J.Parse(text) as Dictionary<string, object>;
        if (info == null || J.Get(info, "empty") is bool && (bool)J.Get(info, "empty") || J.S(info, "fileID") == "") return J.O("slot", slot, "empty", true);
        return J.O("slot", slot, "empty", false, "name", J.S(info, "fileName"), "ext", J.S(info, "fileExtension").ToLowerInvariant(), "size", (long)J.N(info, "fileSize"), "id", J.S(info, "fileID"));
    }

    // known: the slot a switch has just confirmed, so it is not read again from a keyboard that may still be settling.
    void ReadSkins(Link link, bool pictures, int known = 0)
    {
        // Otherwise a steady reading, so a skin still loading (or a late answer) is not taken for the one on show
        int now = known > 0 ? known : Steady(link, 0, 8, 1000);
        if (now == 0) now = ActiveSlot(link);
        var list = new object[5];
        for (int s = 1; s <= 5; s++) list[s - 1] = SlotInfo(link, s);
        lock (gate) { active = now; slots = list; readAt = DateTime.UtcNow; }
        Changes.Bump();
        if (!pictures) return;
        // The small pictures the keyboard keeps of each skin, fetched once per skin and kept on the PC.
        Directory.CreateDirectory(thumbDir);
        foreach (Dictionary<string, object> s in list)
        {
            var id = J.S(s, "id");
            if (id == "" || !SafeId(id) || File.Exists(Path.Combine(thumbDir, id + ".img"))) continue;
            try
            {
                var bytes = Thumbnail(link, (int)s["slot"]);
                if (bytes != null) File.WriteAllBytes(Path.Combine(thumbDir, id + ".img"), bytes);
            }
            catch (Exception e) { Log.Write("centerpiece: thumbnail of slot " + s["slot"] + ": " + e.Message); }
        }
        foreach (Dictionary<string, object> s in list) { s["big"] = File.Exists(Path.Combine(thumbDir, J.S(s, "id") + ".big")); s["pic"] = File.Exists(Path.Combine(thumbDir, J.S(s, "id") + ".img")); }
        ThreadPool.QueueUserWorkItem(_ =>
        {
            MakeBigPictures(list);
            lock (gate) foreach (Dictionary<string, object> s in list) s["big"] = File.Exists(Path.Combine(thumbDir, J.S(s, "id") + ".big"));
            Changes.Bump();
        });
    }


    // ---------- Full-size pictures and the live preview ----------
    // The keyboard keeps only a 384 x 110 picture of each skin, so the PC finds the skin's own file where it can:
    // remembered when it was installed from here, or a library or folder file of the same type and size.
    static readonly string sourcesFile = Path.Combine(dir, "sources.json");
    readonly object sourcesGate = new object();
    Dictionary<string, object> sources;

    void RememberSource(string skinId, string path)
    {
        lock (sourcesGate)
        {
            if (sources == null) sources = LoadSources();
            sources[skinId] = path;
            if (sources.Count > 200) sources.Remove(sources.Keys.First());
            try { File.WriteAllText(sourcesFile, J.Text(sources)); } catch (Exception e) { Log.Write("centerpiece: sources: " + e.Message); }
        }
    }

    static Dictionary<string, object> LoadSources()
    {
        try { if (File.Exists(sourcesFile)) return J.Parse(File.ReadAllText(sourcesFile)) as Dictionary<string, object> ?? new Dictionary<string, object>(); }
        catch (Exception) { }
        return new Dictionary<string, object>();
    }

    string Source(Dictionary<string, object> slot)
    {
        var id = J.S(slot, "id");
        lock (sourcesGate)
        {
            if (sources == null) sources = LoadSources();
            object known;
            if (sources.TryGetValue(id, out known) && known is string && File.Exists((string)known)) return (string)known;
        }
        var ext = J.S(slot, "ext");
        long size = (long)J.N(slot, "size");
        foreach (var item in Library().OfType<Dictionary<string, object>>())
            if (J.S(item, "ext") == ext && (long)J.N(item, "size") == size) { var f = Path.Combine(libraryDir, J.S(item, "id") + "." + ext); if (File.Exists(f)) return f; }
        Scan(false);
        lock (scanGate)
            foreach (var item in folderItems.OfType<Dictionary<string, object>>())
                if (J.S(item, "ext") == ext && (long)J.N(item, "size") == size) { string f; if (folderPaths.TryGetValue(J.S(item, "id"), out f) && File.Exists(f)) return f; }
        return null;
    }

    // A full-size picture for each installed skin where its file is known: the picture itself, or a frame of the video.
    void MakeBigPictures(object[] list)
    {
        foreach (Dictionary<string, object> s in list)
        {
            var id = J.S(s, "id");
            if (id == "" || !SafeId(id) || J.B(s, "empty")) continue;
            var big = Path.Combine(thumbDir, id + ".big");
            if (File.Exists(big) || File.Exists(big + ".none")) continue;
            var ext = J.S(s, "ext");
            if (!imageTypes.Contains(ext) && !videoTypes.Contains(ext)) continue;
            try
            {
                var src = Source(s);
                bool made = false;
                if (src != null && imageTypes.Contains(ext)) { File.Copy(src, big, true); made = true; }
                else if (src != null) made = ClipConvert.Still(src, big);
                if (!made) File.WriteAllText(big + ".none", ""); // no file to make it from: the keyboard's own picture is used
            }
            catch (Exception e) { Log.Write("centerpiece: full picture of slot " + s["slot"] + ": " + e.Message); }
        }
    }
    static bool SafeId(string id) { return id.Length <= 100 && id.All(ch => char.IsLetterOrDigit(ch) || ch == '-'); }

    static byte[] Thumbnail(Link link, int slot)
    {
        link.Drain();
        link.Screen(7, new[] { (byte)slot });
        var pieces = new Dictionary<int, byte[]>();
        int total = -1;
        var until = DateTime.UtcNow.AddSeconds(4);
        while (DateTime.UtcNow < until)
        {
            var r = link.Wait(x => x[3] == 7, (int)Math.Max(1, (until - DateTime.UtcNow).TotalMilliseconds));
            if (r == null) break;
            var p = Payload(r);
            if (p.Length < 5 || p[0] != slot) continue;
            int index = p[1] | p[2] << 8, count = p[3] | p[4] << 8;
            if (index == 0 && count == 0) return null; // no picture for this one
            if (count > 2048 || index >= count) throw new IOException("The keyboard sent a damaged picture.");
            total = count;
            pieces[index] = p.Skip(5).ToArray();
            if (pieces.Count == total) return Enumerable.Range(0, total).SelectMany(i => pieces[i]).ToArray();
            until = DateTime.UtcNow.AddSeconds(2);
        }
        return null;
    }

    // Switches to a skin and returns the slot the keyboard then confirms. Whatever happens, the tile is left showing the
    // slot the keyboard really has on, so a switch that went through is never shown as the old skin.
    int ShowSkin(Link link, int slot)
    {
        try
        {
            int now = Select(link, slot);
            lock (gate) active = now;
            Changes.Bump();
            return now;
        }
        catch (Exception)
        {
            // Not known for sure: shown as unknown (0) rather than as a slot that may be wrong, so every slot can still be tapped
            try { int real = Steady(link, 0, 8, 1000); lock (gate) active = real; Changes.Bump(); }
            catch (Exception e) { Log.Write("centerpiece: reading the skin on show after a failed switch: " + e.Message); }
            throw;
        }
    }

    // The switch (48 [slot]) is sent once, and nothing is sent when the keyboard already shows that slot. It is sent a
    // second time only when the keyboard never answered and steadily still shows the old slot. Readings are repeated.
    static int Select(Link link, int slot)
    {
        // Two readings that agree before anything is sent, so a late answer cannot make it look switched (or not) when it isn't
        int now = Steady(link, 0, 10, 300);
        if (now == 0) throw new TimeoutException("The keyboard did not say which skin is on show. Unplug it and plug it back in if this keeps happening.");
        if (now == slot) return slot;
        link.Drain();
        link.Screen(48, new[] { (byte)slot });
        // Its answer echoes the slot; anything after the slot says why it said no. A busy keyboard can answer late or
        // not at all while it loads the skin, so no answer is not a failure: the readings below decide.
        var r = link.Wait(x => x[3] == 48 && Payload(x).Length > 0 && Payload(x)[0] == slot, 10000);
        var p = r == null ? null : Payload(r);
        if (p != null && p.Length > 1)
        {
            string why = p[1] == 2 ? "that slot is empty" : "the skin may still be loading";
            if (p[1] == 1 && p.Length >= 4) { int n = p[2] | p[3] << 8; if (n > 0 && p.Length >= 4 + n) why = Encoding.UTF8.GetString(p, 4, n); }
            throw new IOException("The keyboard could not show skin " + slot + ": " + why + ".");
        }
        // It loads the skin for a moment and can still report the old one; wait until it gives the new one for 1.5 s.
        if (Steady(link, slot, 20, 1500) == slot) return slot;
        // A heavy live-state game shown moments ago can swallow the first switch away from it: no answer, and the old
        // skin still steadily on show. Only then is the switch sent once more (tested: one resend lands at once).
        if (r == null && Steady(link, 0, 8, 1000) == now)
        {
            Log.Write("centerpiece: no answer to the switch to skin " + slot + " and skin " + now + " still on show; sending it once more");
            link.Drain();
            link.Screen(48, new[] { (byte)slot });
            if (Steady(link, slot, 20, 1500) == slot) return slot;
        }
        if (r == null) throw new TimeoutException("The keyboard did not answer. Unplug it and plug it back in if this keeps happening.");
        throw new IOException("The keyboard did not finish loading skin " + slot + ".");
    }

    // Sends one file (type 0) or its description (type 1).
    void Transfer(Link link, byte type, byte[] bytes, bool counted)
    {
        link.Drain();
        link.Screen(type, new byte[0]);
        long beat = 0;
        for (int at = 0; at < bytes.Length; at += 1020)
        {
            int n = Math.Min(1020, bytes.Length - at);
            var part = new byte[n];
            Buffer.BlockCopy(bytes, at, part, 0, n);
            link.Screen(16, part);
            beat += n;
            if (beat >= 1 << 20) { link.Screen(17, new byte[0]); beat = 0; }
            if (counted) Interlocked.Exchange(ref sent, at + n);
        }
        // Anything the keyboard says before the end is not this file's answer.
        link.Drain();
        link.Screen(32, new byte[0]);
        var reply = link.Wait(r => r[3] == 32 && Payload(r).Length >= 2 && Payload(r)[1] == type, type == 1 ? 10000 : 180000);
        if (reply == null) throw new TimeoutException("The keyboard did not confirm the " + (type == 1 ? "file details" : "file") + ". Unplug it and plug it back in before trying again.");
        var p = Payload(reply);
        if (p[0] != 0)
        {
            string why = "it was turned down";
            if (p.Length >= 5 && p[2] == 1) { int n = p[3] | p[4] << 8; if (n > 0 && p.Length >= 5 + n) why = Encoding.UTF8.GetString(p, 5, n).Trim(); }
            throw new IOException("The keyboard did not take the " + (type == 1 ? "file details" : "file") + ": " + why + ".");
        }
    }

    // The PC file of a skin that was in a slot (a slot entry the panel kept: id, ext and size), or null.
    string SlotSource(object old)
    {
        var o = old as Dictionary<string, object>;
        if (o == null || J.S(o, "id") == "" || J.B(o, "empty")) return null;
        return Source(J.O("id", J.S(o, "id"), "ext", J.S(o, "ext"), "size", (long)J.N(o, "size")));
    }

    void Install(string id, int slot, bool show, string replacing, string fromPath = null, string fromName = null)
    {
        if (slot < 1 || slot > 5) throw new ArgumentException("Choose a skin slot from 1 to 5.");
        Dictionary<string, object> item; Func<byte[]> load;
        string source = null, included = null;
        if (fromPath != null)
        {
            // A skin put back from its PC file (restoreSlot): a library copy as it is, any other file checked as from a folder
            var ext = Path.GetExtension(fromPath).Trim('.').ToLowerInvariant();
            if (ext == "jpeg") ext = "jpg";
            item = J.O("name", string.IsNullOrEmpty(fromName) ? Path.GetFileNameWithoutExtension(fromPath) : fromName, "ext", ext);
            bool inLibrary = Path.GetFullPath(fromPath).StartsWith(Path.GetFullPath(libraryDir) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
            load = () => inLibrary ? File.ReadAllBytes(fromPath) : Prepare(File.ReadAllBytes(fromPath), ext);
            source = fromPath;
        }
        else if ((id ?? "").StartsWith("inc-"))
        {
            // One that comes with the app (CenterpieceIncluded.cs): read and checked against its list when it is sent
            var inc = IncludedItem(id.Substring(4));
            if (inc == null) throw new ArgumentException("That included skin is not in this version of the app.");
            if (!IncludedDownloaded(inc)) throw new ArgumentException("\"" + J.S(inc, "name") + "\" is not downloaded yet. Tap Download first.");
            item = J.O("name", J.S(inc, "name"), "ext", "pak");
            load = () => IncludedBytes(inc);
            source = DownloadedPath(inc);
            included = J.S(inc, "id");
        }
        else if ((id ?? "").StartsWith("com-"))
        {
            // A community skin (CenterpieceCommunity.cs): read and checked against the signed list when it is sent
            var com = CommunityItem(id.Substring(4));
            if (com == null) throw new ArgumentException("That community skin is not in the list any more.");
            if (!ComDownloaded(com)) throw new ArgumentException("\"" + J.S(com, "name") + "\" is not downloaded yet. Tap Download first.");
            item = J.O("name", J.S(com, "name"), "ext", "pak");
            load = () => CommunityBytes(com);
            source = ComPakPath(com);
        }
        else if ((id ?? "").StartsWith("dir-"))
        {
            // Straight from a skin folder: checked (and pictures fitted) the same way as the library, without keeping a copy
            var path = FolderPath(id);
            if (path == null) throw new ArgumentException("That skin is no longer in your skin folder.");
            var ext = Path.GetExtension(path).Trim('.').ToLowerInvariant();
            if (ext == "jpeg") ext = "jpg";
            item = J.O("name", Path.GetFileNameWithoutExtension(path), "ext", ext);
            load = () => Prepare(File.ReadAllBytes(path), ext);
            source = path;
        }
        else
        {
            item = Find(id);
            if (item == null) throw new ArgumentException("That skin is no longer in your library.");
            var file = Path.Combine(libraryDir, id + "." + J.S(item, "ext"));
            if (!File.Exists(file)) throw new ArgumentException("That skin's file is missing from the library.");
            load = () => File.ReadAllBytes(file);
            source = file;
        }
        Run("Installing " + J.S(item, "name"), true, link =>
        {
            // Look again: the panel's view may be old, and the slot on show is never written over.
            int now = ActiveSlot(link);
            var before = SlotInfo(link, slot);
            if (now == slot) throw new ArgumentException("Skin " + slot + " is the one on the keyboard now. Switch to another skin first, or choose another slot.");
            if (!J.B(before, "empty") && J.S(before, "id") != replacing)
                throw new ArgumentException("Skin slot " + slot + " changed since it was shown. Look again before replacing it.");
            var bytes = load();
            Interlocked.Exchange(ref size, bytes.Length);
            var name = J.S(item, "name");
            if (name.Length > 100) name = name.Substring(0, 100);
            var fileId = Guid.NewGuid().ToString();
            var manifest = J.O("slot", slot, "fileName", name, "fileExtension", J.S(item, "ext"), "fileSize", bytes.Length, "fileID", fileId);
            Log.Write("centerpiece: installing " + J.S(item, "ext") + " (" + bytes.Length / 1024 + " KB) into slot " + slot);
            Transfer(link, 1, Encoding.UTF8.GetBytes(J.Text(manifest)), false);
            Transfer(link, 0, bytes, true);
            var after = SlotInfo(link, slot);
            if (J.S(after, "id") != fileId) throw new IOException("The keyboard did not keep the new skin in slot " + slot + ".");
            if (source != null) RememberSource(fileId, source);
            if (included != null) MarkIncludedSeen(included);
            // A copy of the keyboard's own small picture comes from the library file for pictures.
            if (imageTypes.Contains(J.S(item, "ext"))) try { Directory.CreateDirectory(thumbDir); File.WriteAllBytes(Path.Combine(thumbDir, fileId + ".img"), bytes); } catch (Exception) { }
            int shown = 0;
            string back = "";
            if (show) { lock (jobGate) { doing = "Switching skin"; switchingTo = slot; } Interlocked.Exchange(ref size, 0); shown = ShowSkin(link, slot); }
            else
            {
                // The keyboard shows a skin it has just been given by itself, even when it was not meant to be shown. So the
                // one on show before goes back: once the readings are steady, one switch (48, sent only if it changed).
                // It can take a moment to load the new one, so that is waited for first; only then is the old one taken as staying.
                lock (jobGate) { doing = "Checking which skin is on show"; switchingTo = 0; }
                Interlocked.Exchange(ref size, 0);
                // A switch sent while it is still loading is ignored, so the new one must have stayed on show for 1.5 s first.
                int settled = Steady(link, slot, 6, 500) == slot ? Math.Max(Steady(link, slot, 20, 1500), slot) : Steady(link, 0, 8, 1500);
                if (settled == now) shown = now;
                else
                {
                    lock (jobGate) { doing = "Switching back"; switchingTo = now; }
                    try { shown = ShowSkin(link, now); back = " Skin " + now + " is on show again."; }
                    catch (Exception e) { Log.Write("centerpiece: switching back after an install: " + e.Message); back = " The keyboard will show it now: switching back to skin " + now + " did not work."; }
                }
            }
            ReadSkins(link, true, shown);
            lock (gate) note = "\"" + name + "\" is in skin slot " + slot + (show ? " and on the keyboard now." : "." + back);
        });
    }

    // ---------- The library of skins kept on the PC ----------

    static readonly string indexFile = Path.Combine(libraryDir, "index.json");

    object[] Library()
    {
        try { return File.Exists(indexFile) ? (J.Parse(File.ReadAllText(indexFile)) as object[] ?? new object[0]) : new object[0]; }
        catch (Exception) { return new object[0]; }
    }

    Dictionary<string, object> Find(string id) { return Library().OfType<Dictionary<string, object>>().FirstOrDefault(x => J.S(x, "id") == id); }

    void SaveLibrary(IEnumerable<object> items)
    {
        Directory.CreateDirectory(libraryDir);
        var temp = indexFile + ".tmp";
        File.WriteAllText(temp, J.Text(items.ToArray()));
        if (File.Exists(indexFile)) File.Replace(temp, indexFile, null); else File.Move(temp, indexFile);
        Changes.Bump();
    }

    void Pick()
    {
        if (picking) { PickerAgain(); return; }
        picking = true;
        var t = new Thread(() =>
        {
            try
            {
                using (var owner = NewPickOwner())
                using (var d = new System.Windows.Forms.OpenFileDialog { Title = "Choose a keyboard skin", CheckFileExists = true, Multiselect = true,
                    Filter = "Keyboard skins (*.pak, *.mp4, *.mov, *.avi, *.png, *.jpg)|*.pak;*.mp4;*.mov;*.avi;*.png;*.jpg;*.jpeg|All files|*.*" })
                {
                    owner.Show(); owner.Activate();
                    if (d.ShowDialog(owner) != System.Windows.Forms.DialogResult.OK) return;
                    foreach (var f in d.FileNames)
                    {
                        try { var added = Import(File.ReadAllBytes(f), Path.GetFileNameWithoutExtension(f), Path.GetExtension(f)); if (Path.GetExtension(f).ToLowerInvariant() == ".pak") ImportDesign(f, added); }
                        catch (Exception e) { lock (gate) error = Path.GetFileName(f) + ": " + e.Message; }
                    }
                }
            }
            catch (Exception e) { Log.Write("centerpiece: choosing a file: " + e.Message); }
            finally { picking = false; Refresh(); Changes.Bump(); }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
    }

    // Checks and keeps a copy. Pictures are fitted to the keyboard's 1920 x 550 screen, filling it.
    readonly object libraryGate = new object(); // the index is read, changed and written whole (Import, MarkFrom)
    string Import(byte[] bytes, string name, string ext)
    {
        ext = ext.Trim('.').ToLowerInvariant();
        if (ext == "jpeg") ext = "jpg";
        bytes = Prepare(bytes, ext);
        lock (libraryGate) return Keep(bytes, name, ext);
    }

    string Keep(byte[] bytes, string name, string ext)
    {
        string id;
        using (var sha = SHA256.Create()) id = string.Concat(sha.ComputeHash(bytes).Take(8).Select(b => b.ToString("x2")));
        var items = Library().ToList();
        if (items.OfType<Dictionary<string, object>>().Any(x => J.S(x, "id") == id)) return id;
        if (items.Count >= 60) throw new ArgumentException("The library holds 60 skins. Remove some first.");
        Directory.CreateDirectory(libraryDir);
        File.WriteAllBytes(Path.Combine(libraryDir, id + "." + ext), bytes);
        name = new string((name ?? "").Where(ch => !char.IsControl(ch)).ToArray()).Trim();
        if (name == "") name = "Skin";
        if (name.Length > 60) name = name.Substring(0, 60);
        items.Add(J.O("id", id, "name", name, "ext", ext, "size", bytes.Length, "at", (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds));
        SaveLibrary(items);
        Log.Write("centerpiece: added a " + ext + " skin to the library (" + bytes.Length / 1024 + " KB)");
        return id;
    }

    static byte[] FitPicture(byte[] bytes, string ext)
    {
        using (var source = new Bitmap(new MemoryStream(bytes)))
        using (var canvas = new Bitmap(1920, 550, PixelFormat.Format24bppRgb))
        {
            if (source.Width == 1920 && source.Height == 550) return bytes;
            double scale = Math.Max(1920.0 / source.Width, 550.0 / source.Height);
            int w = (int)Math.Ceiling(source.Width * scale), ht = (int)Math.Ceiling(source.Height * scale);
            using (var g = Graphics.FromImage(canvas))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(source, (1920 - w) / 2, (550 - ht) / 2, w, ht);
            }
            using (var output = new MemoryStream())
            {
                if (ext == "png") canvas.Save(output, ImageFormat.Png);
                else
                {
                    var codec = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
                    var settings = new EncoderParameters(1);
                    settings.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 92L);
                    canvas.Save(output, codec, settings);
                }
                return output.ToArray();
            }
        }
    }

    // A picture or video from the panel's own backgrounds, copied into the library.
    object FromBackground(string slot)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(slot ?? "", "^[vp][1-5]$")) throw new ArgumentException("No such background.");
        var media = Path.Combine(Store.Dir, "media");
        var file = Directory.Exists(media) ? Directory.GetFiles(media, "bg-" + slot + ".*").FirstOrDefault(f => !f.EndsWith(".name") && !f.EndsWith(".tmp")) : null;
        if (file == null) throw new ArgumentException("That background is empty.");
        var ext = Path.GetExtension(file).Trim('.').ToLowerInvariant();
        if (ext == "webm") throw new ArgumentException("That background video was converted to WebM for the panel, which the keyboard cannot play. Add the original MP4 instead.");
        if (ext == "webp") throw new ArgumentException("The keyboard cannot show WebP pictures. Add a PNG or JPEG instead.");
        var nameFile = Path.Combine(media, "bg-" + slot + ".name");
        var name = File.Exists(nameFile) ? File.ReadAllText(nameFile).Trim() : "";
        return Import(File.ReadAllBytes(file), name == "" ? (slot[0] == 'v' ? "Background video" : "Background picture") : name, ext);
    }

    void Rename(string id, string name)
    {
        name = new string((name ?? "").Where(ch => !char.IsControl(ch)).ToArray()).Trim();
        if (name == "") throw new ArgumentException("Give the skin a name.");
        if (name.Length > 60) name = name.Substring(0, 60);
        SaveLibrary(Library().OfType<Dictionary<string, object>>().Select(x => { if (J.S(x, "id") == id) x["name"] = name; return (object)x; }));
    }

    void Forget(string id)
    {
        var item = Find(id);
        if (item == null) return;
        SaveLibrary(Library().OfType<Dictionary<string, object>>().Where(x => J.S(x, "id") != id).Cast<object>());
        try { File.Delete(Path.Combine(libraryDir, id + "." + J.S(item, "ext"))); } catch (Exception) { }
        try { if (System.Text.RegularExpressions.Regex.IsMatch(id, "^[0-9a-f]{16}$")) { File.Delete(Path.Combine(nativeProjects, id + ".json")); File.Delete(Path.Combine(nativeProjects, id + ".jpg")); } } catch (Exception) { } // an interactive skin's design and picture
    }

    // GET /media/keyboard?thumb=<skin id> (the keyboard's picture of an installed skin) or ?item=<library id> (a library picture).
    public static void Serve(HttpListenerContext c)
    {
        var h = c.Response.Headers;
        h["Access-Control-Allow-Origin"] = "*";
        h["Access-Control-Allow-Headers"] = "X-Key";
        h["Access-Control-Allow-Private-Network"] = "true";
        if (c.Request.HttpMethod == "OPTIONS") { c.Response.StatusCode = 204; return; }
        if ((c.Request.Headers["X-Key"] ?? c.Request.QueryString["key"]) != Store.Token) { c.Response.StatusCode = 401; return; }
        if (!string.IsNullOrEmpty(c.Request.QueryString["included"])) { ServeIncluded(c, c.Request.QueryString["included"]); return; }
        if (!string.IsNullOrEmpty(c.Request.QueryString["community"])) { ServeCommunity(c, c.Request.QueryString["community"]); return; }
        string file = null, thumb = c.Request.QueryString["thumb"] ?? "", item = c.Request.QueryString["item"] ?? "", folder = c.Request.QueryString["folder"] ?? "";
        if (thumb != "" && SafeId(thumb))
        {
            // A skin this app put on (a video from Wallpapers, say) can have no small picture on the keyboard: its
            // full-size picture stands in.
            string small = Path.Combine(thumbDir, thumb + ".img"), big = Path.Combine(thumbDir, thumb + ".big");
            file = File.Exists(big) && (c.Request.QueryString["big"] == "1" || !File.Exists(small)) ? big : small;
        }
        else if (item != "" && SafeId(item))
        {
            var found = Instance.Find(item);
            if (found != null && imageTypes.Concat(videoTypes).Contains(J.S(found, "ext"))) file = Path.Combine(libraryDir, item + "." + J.S(found, "ext"));
            // An interactive skin built here: the picture Unreal drew of it (CenterpieceNative.cs), small or (big=1) full size.
            else if (found != null && J.S(found, "ext") == "pak" && File.Exists(Path.Combine(nativeProjects, item + ".jpg")))
            {
                file = Path.Combine(nativeProjects, item + ".jpg");
                if (c.Request.QueryString["big"] == "1") item = "";
            }
        }
        else if (folder != "" && folder.StartsWith("dir-")) file = Instance.FolderPath(folder);
        if (file != null && (item != "" || folder != ""))
        {
            // Library and folder skins are shown small: pictures shrunk, videos by their Windows thumbnail
            var small = File.Exists(file) ? Face(file) : null;
            if (small == null) { c.Response.StatusCode = 404; return; }
            c.Response.ContentType = "image/jpeg";
            h["Cache-Control"] = "private, max-age=3600";
            c.Response.ContentLength64 = small.Length;
            c.Response.OutputStream.Write(small, 0, small.Length);
            return;
        }
        if (file == null || !File.Exists(file)) { c.Response.StatusCode = 404; return; }
        var bytes = File.ReadAllBytes(file);
        c.Response.ContentType = bytes.Length > 3 && bytes[0] == 0x89 && bytes[1] == 0x50 ? "image/png" : bytes.Length > 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 ? "image/jpeg" : "application/octet-stream";
        h["Cache-Control"] = "private, max-age=31536000";
        c.Response.ContentLength64 = bytes.Length;
        c.Response.OutputStream.Write(bytes, 0, bytes.Length);
    }

    // ---------- Skin folders on the PC, looked through with their sub-folders (files stay where they are) ----------

    static readonly string foldersFile = Path.Combine(dir, "folders.json");
    static readonly string[] skinTypes = { "pak", "mp4", "mov", "avi", "png", "jpg", "jpeg" };
    readonly object scanGate = new object();
    object[] folderItems = new object[0];
    Dictionary<string, string> folderPaths = new Dictionary<string, string>();
    DateTime scannedAt = DateTime.MinValue;
    volatile bool scanning;

    static string[] SkinFolders()
    {
        try { return File.Exists(foldersFile) ? ((J.Parse(File.ReadAllText(foldersFile)) as object[]) ?? new object[0]).Select(x => x as string).Where(x => !string.IsNullOrEmpty(x)).ToArray() : new string[0]; }
        catch (Exception) { return new string[0]; }
    }

    void SaveFolders(IEnumerable<string> list)
    {
        Directory.CreateDirectory(dir);
        File.WriteAllText(foldersFile, J.Text(list.Distinct(StringComparer.OrdinalIgnoreCase).Take(10).Cast<object>().ToArray()));
        Scan(true);
        Changes.Bump();
    }

    void AddFolder(string path)
    {
        path = (path ?? "").Trim().Trim('"');
        if (path == "" || !Path.IsPathRooted(path) || !Directory.Exists(path)) throw new ArgumentException("That folder was not found on this PC.");
        path = Path.GetFullPath(path).TrimEnd('\\');
        SaveFolders(SkinFolders().Concat(new[] { path }));
        Log.Write("centerpiece: added a skin folder");
    }

    System.Windows.Forms.Form pickOwner;

    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr pid);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);

    // The window a file or folder picker belongs to: on the main monitor (not the Xeneon Edge, which iCUE holds),
    // on top, and brought to the front even though the companion is in the background.
    System.Windows.Forms.Form NewPickOwner()
    {
        var screen = Screens.Main();
        var owner = new System.Windows.Forms.Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = System.Windows.Forms.FormBorderStyle.None,
            Opacity = 0, Width = 1, Height = 1, StartPosition = System.Windows.Forms.FormStartPosition.Manual,
            Location = new Point(screen.X + screen.Width / 2, screen.Y + screen.Height / 2) };
        owner.Shown += (s, e) => BringForward(owner);
        pickOwner = owner;
        return owner;
    }

    static void BringForward(System.Windows.Forms.Form f)
    {
        try
        {
            uint them = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero), me = GetCurrentThreadId();
            if (them != me) AttachThreadInput(me, them, true);
            SetForegroundWindow(f.Handle); f.Activate();
            if (them != me) AttachThreadInput(me, them, false);
        }
        catch (Exception) { }
    }

    // Tapping again while a picker is open brings it back to the front instead of refusing.
    void PickerAgain()
    {
        var f = pickOwner;
        if (f != null && !f.IsDisposed) try { f.BeginInvoke((Action)(() => BringForward(f))); } catch (Exception) { }
        lock (gate) note = "The window to choose is already open on your PC.";
        Changes.Bump();
    }

    void PickFolder()
    {
        if (picking) { PickerAgain(); return; }
        picking = true;
        var t = new Thread(() =>
        {
            try
            {
                using (var owner = NewPickOwner())
                using (var d = new System.Windows.Forms.FolderBrowserDialog { Description = "Choose a folder of keyboard skins (its sub-folders are included)", ShowNewFolderButton = false })
                {
                    owner.Show(); owner.Activate();
                    if (d.ShowDialog(owner) == System.Windows.Forms.DialogResult.OK) AddFolder(d.SelectedPath);
                }
            }
            catch (Exception e) { lock (gate) error = e.Message; }
            finally { picking = false; Refresh(); Changes.Bump(); }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
    }

    // Looks through the folders again at most every five minutes, or straight away when asked; never more than 2000 files.
    void Scan(bool now)
    {
        if (scanning || !now && (DateTime.UtcNow - scannedAt).TotalMinutes < 5) return;
        scanning = true;
        new Thread(() =>
        {
            try
            {
                var items = new List<object>();
                var paths = new Dictionary<string, string>();
                foreach (var root in SkinFolders())
                {
                    if (!Directory.Exists(root)) continue;
                    var pending = new Stack<string>(); pending.Push(root);
                    while (pending.Count > 0 && items.Count < 2000)
                    {
                        var folder = pending.Pop();
                        try { foreach (var sub in Directory.GetDirectories(folder).OrderByDescending(x => x)) pending.Push(sub); } catch (Exception) { }
                        string[] files;
                        try { files = Directory.GetFiles(folder); } catch (Exception) { continue; }
                        foreach (var f in files.OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
                        {
                            var ext = Path.GetExtension(f).Trim('.').ToLowerInvariant();
                            if (!skinTypes.Contains(ext)) continue;
                            var info = new FileInfo(f);
                            if (info.Length == 0 || info.Length > MaxFile) continue;
                            if (ext == "jpeg") ext = "jpg";
                            string id;
                            using (var sha = SHA256.Create()) id = "dir-" + string.Concat(sha.ComputeHash(Encoding.UTF8.GetBytes(f.ToLowerInvariant())).Take(8).Select(b => b.ToString("x2")));
                            if (paths.ContainsKey(id)) continue;
                            paths[id] = f;
                            var where = folder.Length > root.Length ? folder.Substring(root.Length).Trim('\\') : "";
                            items.Add(J.O("id", id, "name", Path.GetFileNameWithoutExtension(f), "ext", ext, "size", info.Length,
                                "folder", Path.GetFileName(root) + (where == "" ? "" : "\\" + where)));
                            if (items.Count >= 2000) break;
                        }
                    }
                }
                lock (scanGate) { folderItems = items.ToArray(); folderPaths = paths; scannedAt = DateTime.UtcNow; }
            }
            catch (Exception e) { Log.Write("centerpiece: looking through skin folders: " + e.Message); }
            finally { scanning = false; Changes.Bump(); }
        }) { IsBackground = true, Name = "centerpiece folders" }.Start();
    }

    string FolderPath(string id) { lock (scanGate) { string p; return folderPaths.TryGetValue(id ?? "", out p) && File.Exists(p) ? p : null; } }

    object FolderList()
    {
        Scan(false);
        lock (scanGate) return J.O("folders", SkinFolders(), "items", folderItems, "scanning", scanning);
    }

    // Small pictures for folder and library skins: pictures are shrunk, videos use Windows' own thumbnail; .pak skins have none.
    static readonly Dictionary<string, byte[]> faces = new Dictionary<string, byte[]>();

    static byte[] Face(string path)
    {
        var key = path + "|" + File.GetLastWriteTimeUtc(path).Ticks;
        lock (faces) { byte[] had; if (faces.TryGetValue(key, out had)) return had; }
        byte[] made = null;
        var ext = Path.GetExtension(path).Trim('.').ToLowerInvariant();
        try
        {
            if (imageTypes.Contains(ext))
                using (var source = new Bitmap(path))
                using (var small = new Bitmap(source, new Size(480, Math.Max(1, source.Height * 480 / Math.Max(1, source.Width)))))
                using (var m = new MemoryStream()) { small.Save(m, ImageFormat.Jpeg); made = m.ToArray(); }
            else if (videoTypes.Contains(ext))
            {
                var url = Captures.Thumbnail(path);
                if (url != null && url.StartsWith("data:image/jpeg;base64,")) made = Convert.FromBase64String(url.Substring(23));
            }
        }
        catch (Exception) { }
        lock (faces) { if (faces.Count > 400) faces.Clear(); if (made != null) faces[key] = made; }
        return made;
    }

    // The active skin's own video, when it came from the library or a skin folder (matched by type and size),
    // ready to loop in the panel's preview: as it is where the screen plays H.264, else a WebM copy made once.
    object Preview(bool mp4, bool av1)
    {
        Dictionary<string, object> now;
        lock (gate) now = (slots ?? new object[0]).OfType<Dictionary<string, object>>().FirstOrDefault(s => J.N(s, "slot") == active && !J.B(s, "empty"));
        if (now == null) return null;
        var ext = J.S(now, "ext");
        if (!videoTypes.Contains(ext)) return null;
        var path = Source(now);
        if (path == null) return J.O("missing", true); // installed from a file this PC does not have
        if (mp4 && ext == "mp4") return J.O("src", Captures.Watch(path));
        return ClipConvert.Get(path, av1);
    }

    // Checks a skin before it goes on the keyboard. Pictures are fitted to its 1920 x 550 screen, filling it.
    static byte[] Prepare(byte[] bytes, string ext)
    {
        if (bytes.Length == 0 || bytes.Length > MaxFile) throw new ArgumentException("Skins can be up to 128 MB.");
        if (ext == "pak")
        {
            // An Unreal package ends with its footer, which holds this marker.
            var tail = bytes.Skip(Math.Max(0, bytes.Length - 300)).ToArray();
            bool marked = false;
            for (int i = 0; i + 3 < tail.Length; i++) if (tail[i] == 0xE1 && tail[i + 1] == 0x12 && tail[i + 2] == 0x6F && tail[i + 3] == 0x5A) marked = true;
            if (!marked) throw new ArgumentException("That is not an Unreal .pak skin.");
            return bytes;
        }
        if (imageTypes.Contains(ext)) return FitPicture(bytes, ext);
        if (!videoTypes.Contains(ext)) throw new ArgumentException("Choose a .pak skin, an MP4, MOV or AVI video, or a PNG or JPEG picture.");
        return bytes;
    }

    // ---------- Key actuation ----------

    void RunKeys(Action<Link> job)
    {
        if (doing != "") throw new ArgumentException("The keyboard is busy: " + doing.ToLowerInvariant() + ".");
        if (!Hid.Present(KeysId)) throw new ArgumentException("The Centerpiece keyboard is not plugged in.");
        lock (device)
            using (var link = Link.Open(KeysId, 3, 4))
            {
                if (link == null) throw new ArgumentException("The keyboard's settings connection could not be opened.");
                job(link);
            }
    }

    static byte[] KeyAsk(Link link, byte command, params byte[] payload)
    {
        // The keyboard answers a key setter (10, 13, 14) with its matching read (9, 16, 17), echoing the key and new value
        byte answer = command == 10 ? (byte)9 : command == 13 ? (byte)16 : command == 14 ? (byte)17 : command == 31 ? (byte)30 : command == 33 ? (byte)32 : command;
        link.Drain();
        link.Keys(command, payload);
        var r = link.Wait(x => x[2] == 241 && (x[3] == answer || x[3] == command), 1800);
        if (r == null) throw new TimeoutException("The keyboard did not answer. Close XPANEL if it is open, and try again.");
        int n = r[1];
        return r.Skip(4).Take(Math.Max(0, Math.Min(n - 2, r.Length - 4))).ToArray();
    }

    static Tables ReadTables(Link link)
    {
        int profile = KeyAsk(link, 22)[0];
        var name = KeyAsk(link, 24, (byte)profile);
        var t = new Tables { Serial = link.Product, Profile = profile, Name = Encoding.UTF8.GetString(name.Skip(1).ToArray()).Split('\0')[0], T = new int[3][] };
        byte[] commands = { 9, 16, 17 };
        for (int k = 0; k < 3; k++)
        {
            t.T[k] = new int[68];
            foreach (var part in new[] { new[] { 0, 40 }, new[] { 40, 28 } })
            {
                var p = KeyAsk(link, commands[k], (byte)part[0], (byte)part[1]);
                if (p.Length < part[1] + 1 || p[0] != part[0]) throw new IOException("The keyboard sent unexpected key settings.");
                for (int i = 0; i < part[1]; i++) t.T[k][part[0] + i] = p[i + 1];
            }
        }
        if (KeyAsk(link, 22)[0] != profile) throw new IOException("The keyboard profile changed while it was being read. Try again.");
        t.Before = KeysBefore(t, dir);
        return t;
    }


    // The keyboard's own profiles (each keeps its own key settings): 21 = how many, 24 = a name, 22 = which is on, 23 = switch.
    // XPANEL switches with 23 [profile] and saves nothing else; the keyboard keeps the choice.
    static string[] ReadProfiles(Link link)
    {
        int count = Math.Max(1, Math.Min(8, (int)KeyAsk(link, 21)[0]));
        var names = new string[count];
        for (int p = 0; p < count; p++)
        {
            var n = KeyAsk(link, 24, (byte)p);
            names[p] = n.Length > 1 ? Encoding.UTF8.GetString(n.Skip(1).ToArray()).Split('\0')[0].Trim() : "";
        }
        return names;
    }

    object SwitchProfile(int profile)
    {
        if (profile < 0 || profile > 7) throw new ArgumentException("Choose a profile.");
        RunKeys(link =>
        {
            var names = ReadProfiles(link);
            if (profile >= names.Length) throw new ArgumentException("The keyboard has no such profile.");
            if (KeyAsk(link, 22)[0] != profile)
            {
                link.Drain();
                link.Keys(23, new[] { (byte)profile });
                link.Wait(x => x[2] == 241 && (x[3] == 23 || x[3] == 22), 1800);
                Thread.Sleep(150);
                if (KeyAsk(link, 22)[0] != profile) throw new IOException("The keyboard did not change profile.");
            }
            var t = ReadTables(link);
            t.Profiles = names;
            var pair = ReadSocd(link);
            lock (gate) { tuning = t; socd = pair; }
        });
        Changes.Bump();
        lock (gate) return TuningView(tuning);
    }
    object TuningView(Tables t)
    {
        return J.O("socd", socd == null ? null : J.O("on", socd[0] == 1, "keys", socd.Skip(1).Where(k => k >= 0).ToArray()), "profile", t.Profile + 1, "name", t.Name, "undo", t.Before == null ? null : J.O("at", Math.Round((t.Before.At - new DateTime(1970, 1, 1)).TotalMilliseconds), "keys", t.Before.Edits.Select(e => e[1]).Distinct().Count()), "profiles", t.Profiles == null ? new object[0] : t.Profiles.Select((n, i) => (object)J.O("n", i + 1, "name", n)).ToArray(), "keys", Codes.Select(code => (object)J.O(
            "a", t.T[0][code - 1] / 10.0, "rt", t.T[1][code - 1] == 1, "s", t.T[2][code - 1] / 10.0)).ToArray());
    }

    static bool Same(Tables a, Tables b) { return a.Profile == b.Profile && Enumerable.Range(0, 3).All(k => a.T[k].SequenceEqual(b.T[k])); }

    // args: { keys: [physical key numbers], actuation?: mm, rapid?: bool, sensitivity?: mm }. Only keys whose value differs are sent,
    // after checking nothing changed since they were read; the old settings are kept in a file first, and put back if anything fails.
    object ApplyKeys(object args)
    {
        var keys = J.A(args, "keys").Select(k => Convert.ToInt32(k)).Distinct().ToArray();
        if (keys.Length == 0 || keys.Any(k => k < 0 || k > 67)) throw new ArgumentException("Choose one or more keys.");
        int? actuation = null, sensitivity = null, rapid = null;
        if (J.Get(args, "actuation") != null) { double a = J.N(args, "actuation"); if (a < 0.2 || a > 3.9) throw new ArgumentException("Actuation goes from 0.2 to 3.9 mm."); actuation = (int)Math.Round(a * 10); }
        if (J.Get(args, "sensitivity") != null) { double s = J.N(args, "sensitivity"); if (s < 0.2 || s > 1.0) throw new ArgumentException("Rapid trigger sensitivity goes from 0.2 to 1.0 mm."); sensitivity = (int)Math.Round(s * 10); }
        if (J.Get(args, "rapid") != null) rapid = J.B(args, "rapid") ? 1 : 0;
        if (actuation == null && sensitivity == null && rapid == null) throw new ArgumentException("Choose a setting to change.");
        ChangeKeys((link, now) =>
        {
            var edits = new List<int[]>(); // { table, index, value, old }
            var want = new[] { actuation, rapid, sensitivity };
            foreach (var k in keys)
                for (int table = 0; table < 3; table++)
                    if (want[table] != null && now.T[table][Codes[k] - 1] != want[table].Value)
                        edits.Add(new[] { table, Codes[k] - 1, want[table].Value, now.T[table][Codes[k] - 1] });
            return edits;
        });
        lock (gate) return TuningView(tuning);
    }

    // Reads the keyboard, asks what should differ, and writes that. Nothing is written if it changed since it was last shown.
    void ChangeKeys(Func<Link, Tables, List<int[]>> choose)
    {
        if (OtherApp()) throw new ArgumentException("Close Centerpiece Companion first (right-click its tray icon, Quit companion), so only one app changes the keyboard.");
        Tables before;
        lock (gate) before = tuning;
        if (before == null) throw new ArgumentException("Read the keyboard's settings first.");
        RunKeys(link =>
        {
            var now = ReadTables(link);
            now.Profiles = before.Profiles;
            if (now.Serial != before.Serial || !Same(now, before)) { lock (gate) tuning = now; throw new ArgumentException("The keyboard's settings changed since they were shown (another app, or a profile switch). They have been read again: check them and try once more."); }
            var edits = choose(link, now);
            if (edits.Count == 0) { lock (gate) tuning = now; return; }
            Directory.CreateDirectory(dir);
            File.WriteAllText(Path.Combine(dir, "keys-before-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".json"), J.Text(J.O("profile", now.Profile, "name", now.Name, "tables", now.T)));
            byte[] setters = { 10, 13, 14 };
            var done = new List<int[]>();
            try
            {
                foreach (var e in edits)
                {
                    if (KeyAsk(link, 22)[0] != before.Profile) throw new IOException("The keyboard profile changed while saving.");
                    done.Add(e);
                    var echo = KeyAsk(link, setters[e[0]], (byte)e[1], (byte)e[2]);
                    if (echo.Length < 2 || echo[0] != e[1] || echo[1] != e[2]) throw new IOException("The keyboard did not take the new setting.");
                }
                var check = ReadTables(link);
                foreach (var e in edits) if (check.T[e[0]][e[1]] != e[2]) throw new IOException("The keyboard did not keep the new settings.");
                KeyAsk(link, 18); // save them on the keyboard
                var saved = ReadTables(link);
                foreach (var e in edits) if (saved.T[e[0]][e[1]] != e[2]) throw new IOException("The keyboard did not save the new settings.");
                saved.Profiles = before.Profiles;
                lock (gate) tuning = saved;
                Log.Write("centerpiece: changed " + edits.Count + " key settings on profile " + (before.Profile + 1));
            }
            catch (Exception)
            {
                bool restored = false;
                try
                {
                    done.Reverse();
                    foreach (var e in done) KeyAsk(link, setters[e[0]], (byte)e[1], (byte)e[3]);
                    KeyAsk(link, 18);
                    var back = ReadTables(link);
                    back.Profiles = before.Profiles;
                    restored = Same(back, now);
                    lock (gate) tuning = back;
                }
                catch (Exception) { lock (gate) tuning = null; }
                Log.Write("centerpiece: key settings failed, " + (restored ? "previous ones restored" : "restoring did not finish"));
                if (!restored) throw;
                throw new IOException("The change did not go through, so the previous settings were put back.");
            }
        });
        Changes.Bump();
    }

    // ---------- Finalmouse mice: the same requests Finalmouse's XPANEL site sends ----------
    // Packets: [report id, 2 + length, 0x80 | command, length, payload]; the reply carries the command and its value.
    // Starlight X (SLX, through its dongle): out report 1, in 2. ULX dongle: out 4, in 5; ULX mouse by cable: out 2, in 3.
    // SLX reads DPI with 16; ULX reads it with 3 and polling rate with 4 (both set them with 16 and 17).
    static readonly string[] slx = { "vid_361d&pid_0300", "vid_361d&pid_0310", "vid_361d&pid_0301", "vid_361d&pid_0311" };
    static readonly string[] ulx = { "vid_361d&pid_0100", "vid_361d&pid_0101", "vid_361d&pid_0111" }; // the ULX dongle. A ULX on its cable (0102) only takes firmware updates, as in XPANEL
    static readonly string[] ulxCable = { "vid_361d&pid_0102" };
    static readonly double[] lodCodes = { 0, 0.7, 1.0, 2.0 }; // older firmware sends 1-3 for these; newer sends tenths of a millimetre

    class Mouse { public Link Link; public bool Slx; }

    T WithMouse<T>(string which, Func<Mouse, T> job)
    {
        lock (device)
        {
            foreach (var family in new[] { true, false })
            {
                if (which == "slx" && !family || which == "ulx" && family) continue;
                var ids = family ? slx : ulx;
                if (!ids.Any(Hid.Present)) continue;
                // A ULX on its dongle and on its cable answer on different reports; try the dongle first.
                foreach (var pair in family ? new[] { new byte[] { 1, 2 } } : new[] { new byte[] { 4, 5 }, new byte[] { 2, 3 } })
                {
                    using (var link = Link.Open(ids, pair[0], pair[1]))
                    {
                        if (link == null) continue;
                        var m = new Mouse { Link = link, Slx = family };
                        if (MouseAsk(m, 12) == null) continue; // the firmware version: no answer means the wrong report or a sleeping mouse
                        return job(m);
                    }
                }
                throw new ArgumentException("The mouse did not answer. Wake it with a click or a move, and try again.");
            }
        }
        throw new ArgumentException(which == "ulx" && ulxCable.Any(Hid.Present) ? "The ULX is on its cable, which only takes firmware updates. Plug in its wireless dongle to change its settings." : "No Finalmouse mouse or dongle is plugged in.");
    }

    static byte[] MouseAsk(Mouse m, byte command, params byte[] payload) { return MouseAskFor(m, 1500, command, payload); }

    static byte[] MouseAskFor(Mouse m, int ms, byte command, params byte[] payload)
    {
        var b = new byte[4 + payload.Length];
        b[0] = 0; b[1] = (byte)(2 + payload.Length); b[2] = (byte)(0x80 | command); b[3] = (byte)payload.Length;
        Buffer.BlockCopy(payload, 0, b, 4, payload.Length);
        m.Link.Drain();
        m.Link.Raw(b);
        var r = m.Link.Wait(x => (x[2] & 127) == command, ms);
        if (r == null) return null;
        return r.Skip(4).Take(Math.Min(r[3], r.Length - 4)).ToArray();
    }

    static object MouseView(Mouse m)
    {
        Func<byte, int?> u16 = c => { var p = MouseAsk(m, c); return p != null && p.Length >= 2 ? (int?)(p[0] | p[1] << 8) : null; };
        Func<byte, int?> u8 = c => { var p = MouseAsk(m, c); return p != null && p.Length >= 1 ? (int?)p[0] : null; };
        var fw = MouseAsk(m, 12);
        int? lod = u8(m.Slx ? (byte)25 : (byte)21);
        var battery = MouseAsk(m, 38);
        Func<byte, int?> extra = c => { var p = MouseAskFor(m, 400, c); return p != null && p.Length >= 1 ? (int?)p[0] : null; }; // not every mouse answers these: no long wait
        int? link = extra(36);
        int spare = -1;
        var profiles = m.Slx ? Profiles(m, out spare) : null;
        return J.O("asleep", link == 0, "charging", extra(37) == 1, "signal", link == 0 ? null : Signal(extra(13)), "spare", spare < 0 ? null : (object)spare, "family", m.Slx ? "Starlight X" : "ULX", "firmware", fw == null ? "" : Encoding.ASCII.GetString(fw).Split('\0')[0],
            "dpi", u16(m.Slx ? (byte)16 : (byte)3),
            "lod", lod == null ? null : (object)(lod <= 3 ? lodCodes[lod.Value] : lod.Value / 10.0),
            "bhop", u8(23), "bhopMs", u8(24) * 100,
            "polling", m.Slx ? null : u16(4), "motionSync", m.Slx ? null : u8(18),
            "battery", battery != null && battery.Length >= 1 && battery[0] > 0 && battery[0] <= 100 ? (object)battery[0] : null,
            "clicks", m.Slx ? Clicks(m) : null, "profiles", profiles, "led", m.Slx ? Led(m) : null);
    }

    // The dongle's light for the active profile: 61 [profile] -> [profile, mode, brightness, red, green, blue];
    // mode 0 off, 1 battery level, 2 custom colour (the same battery bar in one colour), 4 TMR-DS. Set with the same six bytes.
    static byte[] LedRaw(Mouse m)
    {
        var p = MouseAsk(m, 57);
        if (p == null || p.Length < 1) return null;
        var d = MouseAsk(m, 61, p[0]);
        return d != null && d.Length >= 6 && d[0] == p[0] ? d.Take(6).ToArray() : null;
    }

    static object Led(Mouse m)
    {
        var d = LedRaw(m);
        return d == null ? null : J.O("mode", d[1], "brightness", d[2], "color", (d[3] << 16) | (d[4] << 8) | d[5], "levels", LedLevelsView(d[0]));
    }

    // TMR-DS (Starlight X): each click's mode, depth, release point, intent trigger and rapid-trigger sensitivity.
    //   53 → [depth R, depth L, sensitivity R, sensitivity L] as 16-bit numbers; depth in hundredths of a mm, sensitivity in µm.
    //   31 → [mode R, mode L, release R, release L, intent R, intent L]: mode 0 mechanical, 1 analog; release 0 normal,
    //        1 early, 2 late; intent bit 1 = off, bit 2 = Ultraclick. 28 → calibration; a side without it cannot go analog.
    static object Clicks(Mouse m)
    {
        var a = MouseAsk(m, 53);
        var c = MouseAsk(m, 31);
        var cal = MouseAsk(m, 28);
        if (a == null || a.Length < 8 || c == null || c.Length < 6) return null;
        Func<int, int, int> u16 = (i, _) => a[i] | a[i + 1] << 8;
        Func<int, object> side = s => // s: 0 right, 1 left
        {
            int mode = c[s], intent = c[4 + s], depth = u16(s * 2, 0), sens = u16(4 + s * 2, 0);
            // XPANEL counts a side as calibrated when it has a TMR threshold above zero
            bool calibrated = depth > 0 || (cal != null && cal.Length >= 18 && cal[s == 0 ? 4 : 9] != 0);
            return J.O("mode", mode == 0 ? "mechanical" : (intent & 2) != 0 ? "ultraclick" : "analog",
                "depth", depth >= 10 && depth <= 40 ? (object)(depth / 100.0) : null, "release", c[2 + s], "intent", (intent & 1) == 0,
                "sens", sens >= 150 && sens <= 250 ? (object)sens : null, "calibrated", calibrated);
        };
        return J.O("r", side(0), "l", side(1));
    }

    // Every profile in use; spare: the first one that is not, -1 when all are.
    static object[] Profiles(Mouse m, out int spare)
    {
        spare = -1;
        var p = MouseAsk(m, 57);
        var en = MouseAsk(m, 63);
        if (p == null || p.Length < 2) return null;
        int mask = en != null && en.Length >= 3 ? en[2] : (1 << p[1]) - 1;
        var list = new List<object>();
        for (int i = 0; i < Math.Min((int)p[1], 8); i++)
        {
            if ((mask & 1 << i) == 0) { if (spare < 0) spare = i; continue; }
            var n = MouseAsk(m, 62, (byte)i);
            var name = n != null && n.Length > 1 ? Encoding.UTF8.GetString(n, 1, n.Length - 1).Split('\0')[0] : "";
            list.Add(J.O("index", i, "name", name == "" ? "Profile " + (i + 1) : name, "active", i == p[0]));
        }
        return list.ToArray();
    }

    object mouseSeen; DateTime mouseAt;
    object mouseNow { get { return mouseSeen; } set { mouseSeen = value; mouseAt = DateTime.UtcNow; } } // the mouse settings as last read, shown on the tile

    object MouseRead(string which) { return mouseNow = WithMouse(which, m => MouseView(m)); }

    // One setting, then read back to show what the mouse kept. Values are checked against what XPANEL offers.
    object MouseSet(string which, string what, double value, string sideName)
    {
        return WithMouse(which, m =>
        {
            byte command; byte[] payload;
            int v = (int)Math.Round(value);
            int s = sideName == "l" ? 1 : 0; // 0 right, 1 left, as the mouse orders them
            if (what.StartsWith("click") && !m.Slx) throw new ArgumentException("Only the Starlight X has TMR-DS clicks.");
            if (what.StartsWith("click") && sideName != "l" && sideName != "r") throw new ArgumentException("Choose the left or right click.");
            switch (what)
            {
                case "clickDepth":
                    {
                        int depth = (int)Math.Round(value * 100);
                        if (depth < 10 || depth > 40) throw new ArgumentException("Click depth goes from 0.10 to 0.40 mm.");
                        payload = new byte[4]; // the other click's 0 leaves it as it is
                        payload[s * 2] = (byte)depth;
                        command = 53; break;
                    }
                case "clickSens":
                    if (v < 150 || v > 250) throw new ArgumentException("Rapid trigger sensitivity goes from 150 to 250 µm.");
                    payload = new byte[8];
                    payload[4 + s * 2] = (byte)v; payload[5 + s * 2] = (byte)(v >> 8);
                    command = 53; break;
                case "clickMode": case "clickRelease": case "clickIntent":
                    {
                        var c = MouseAsk(m, 31);
                        if (c == null || c.Length < 6) throw new IOException("The mouse did not report its click settings.");
                        var p = c.Take(6).ToArray();
                        if (what == "clickMode")
                        {
                            if (v < 0 || v > 2) throw new ArgumentException("Choose Mechanical, TMR Analog or Ultraclick.");
                            if (v > 0)
                            {
                                var cal = MouseAsk(m, 28);
                                var thr = MouseAsk(m, 53);
                                bool hasThr = thr != null && thr.Length >= 4 && (thr[s * 2] | thr[s * 2 + 1] << 8) > 0;
                                if (!hasThr && (cal == null || cal.Length < 18 || cal[s == 0 ? 4 : 9] == 0)) throw new ArgumentException("This click has no TMR calibration, so analog modes are unavailable. Calibrate it in XPANEL first.");
                            }
                            p[s] = (byte)(v == 0 ? 0 : 1);
                            p[4 + s] = (byte)(v == 2 ? p[4 + s] | 2 : p[4 + s] & ~2);
                        }
                        else if (what == "clickRelease") { if (v < 0 || v > 2) throw new ArgumentException("Choose Normal, Early or Late."); p[2 + s] = (byte)v; }
                        else p[4 + s] = (byte)(v != 0 ? p[4 + s] & ~1 : p[4 + s] | 1); // 1 = on, sent as bit 1 clear
                        command = 31; payload = p; break;
                    }
                case "ledMode": case "ledBrightness": case "ledColor":
                    {
                        if (!m.Slx) throw new ArgumentException("Only the Starlight X dongle has this light.");
                        var d = LedRaw(m);
                        if (d == null) throw new IOException("The dongle did not report its light.");
                        if (what == "ledMode") { if (!new[] { 0, 1, 2, 4 }.Contains(v)) throw new ArgumentException("Choose a light mode."); d[1] = (byte)v; }
                        else if (what == "ledBrightness") { if (v < 0 || v > 100) throw new ArgumentException("Brightness goes from 0 to 100."); d[2] = (byte)v; }
                        else { if (v < 0 || v > 0xFFFFFF) throw new ArgumentException("Choose a colour."); d[3] = (byte)(v >> 16); d[4] = (byte)(v >> 8); d[5] = (byte)v; }
                        command = 61; payload = d; break;
                    }
                case "profile":
                    {
                        var p = MouseAsk(m, 57);
                        var en = MouseAsk(m, 63);
                        if (p == null || p.Length < 2 || v < 0 || v >= p[1] || en != null && en.Length >= 3 && (en[2] & 1 << v) == 0) throw new ArgumentException("Choose one of the mouse's profiles.");
                        command = 57; payload = new[] { (byte)v }; break;
                    }
                // XPANEL's add and remove: the dongle keeps a removed profile's settings and gives them back when it is added again.
                case "profileAdd": case "profileRemove":
                    {
                        if (!m.Slx) throw new ArgumentException("Only the Starlight X has profiles.");
                        var en = MouseAsk(m, 63);
                        if (en == null || en.Length < 3) throw new IOException("The dongle did not report its profiles.");
                        if (v < 0 || v >= Math.Min((int)en[1], 8)) throw new ArgumentException("Choose one of the mouse's profiles.");
                        if (what == "profileRemove" && v == en[0]) throw new ArgumentException("Switch to another profile first: this one is in use.");
                        command = 63; payload = new[] { (byte)v, (byte)(what == "profileAdd" ? 1 : 0) }; break;
                    }
                case "dpi":
                    if (v < 100 || v > 12800 || v % 50 != 0) throw new ArgumentException("DPI goes from 100 to 12800.");
                    command = 16; payload = new[] { (byte)v, (byte)(v >> 8) }; break;
                case "lod":
                    // 1 and 2 mm as XPANEL's buttons send them; 0.7 to 0.9 and 1.1 to 1.7 mm in tenths (newer firmware).
                    if (Math.Abs(value - 1) < 0.01) payload = new byte[] { 2 };
                    else if (Math.Abs(value - 2) < 0.01) payload = new byte[] { 3 };
                    else if (m.Slx && (value >= 1.05 && value <= 1.75 || value >= 0.65 && value <= 0.95)) payload = new[] { (byte)Math.Round(value * 10) };
                    else if (!m.Slx && Math.Abs(value - 0.7) < 0.01) payload = new byte[] { 1 };
                    else throw new ArgumentException("Choose a lift-off distance the mouse offers.");
                    command = m.Slx ? (byte)25 : (byte)21; break;
                case "bhop":
                    if (v < 0 || v > 3) throw new ArgumentException("Choose a Bhop mode.");
                    command = 23; payload = new[] { (byte)v }; break;
                case "bhopMs":
                    if (!new[] { 100, 500, 1000, 1500 }.Contains(v)) throw new ArgumentException("Choose a Bhop timeout.");
                    command = 24; payload = new[] { (byte)(v / 100) }; break;
                case "polling":
                    if (m.Slx) throw new ArgumentException("The Starlight X sets its own polling rate.");
                    if (!new[] { 500, 1000, 2000, 4000, 8000 }.Contains(v)) throw new ArgumentException("Choose a polling rate.");
                    command = 17; payload = new[] { (byte)v, (byte)(v >> 8) }; break;
                case "motionSync":
                    if (m.Slx) throw new ArgumentException("The Starlight X has no motion sync setting.");
                    command = 18; payload = new[] { (byte)(v != 0 ? 1 : 0) }; break;
                default: throw new ArgumentException("Unknown mouse setting.");
            }
            Log.Write("centerpiece: mouse " + what + (sideName == "" ? "" : " " + sideName) + " set to " + J.Num(value));
            // A sleeping mouse never gets the change: the dongle just answers with the old value. So read it back,
            // send again for a few seconds, and say so if it still has not taken.
            Func<bool> took = () =>
            {
                byte readCmd = command == 16 && !m.Slx ? (byte)3 : command == 17 ? (byte)4 : command;
                var r = MouseAsk(m, readCmd, command == 61 ? new[] { payload[0] } : new byte[0]);
                if (r == null) return false;
                if (command == 63) return r.Length >= 3 && (r[2] >> payload[0] & 1) == payload[1];
                if (command == 57) return r.Length >= 1 && r[0] == payload[0];
                for (int i = 0; i < payload.Length; i++)
                    if ((command != 53 || payload[i] != 0) && (i >= r.Length || r[i] != payload[i])) return false; // on 53, 0 means leave it
                return true;
            };
            bool ok = false;
            for (int attempt = 0; attempt < 6 && !ok; attempt++)
            {
                MouseAsk(m, command, payload);
                for (int w = 0; w < 3 && !ok; w++) { Thread.Sleep(200); ok = took(); }
            }
            if (ok && (what == "ledMode" || what == "ledColor")) LedLevelsOff(payload[0]);
            mouseNow = MouseView(m);
            if (ok && command == 57)
            {
                // The mouse loads the new profile's values a moment after switching: read until two readings agree (up to 3 s)
                var last = J.Text(mouseNow);
                for (int i = 0; i < 6; i++)
                {
                    Thread.Sleep(500);
                    mouseNow = MouseView(m);
                    var now = J.Text(mouseNow);
                    if (now == last && i > 0) break;
                    last = now;
                }
            }
            if (!ok) { Log.Write("centerpiece: mouse " + what + " did not take (asleep?)"); throw new ArgumentException("The mouse didn't take that change. It may be asleep: move or click it, then try again."); }
            return mouseNow;
        });
    }

    // ---------- A USB connection with a reader, so replies are never missed ----------

    sealed class Link : IDisposable
    {
        FileStream stream;
        int input, output;
        byte outId, inId;
        public string Product;
        readonly BlockingCollection<byte[]> replies = new BlockingCollection<byte[]>(4096);

        public static Link Open(string product, byte outId, byte inId) { return Open(new[] { product }, outId, inId); }

        public static Link Open(string[] products, byte outId, byte inId)
        {
            int i, o;
            var s = Hid.Open(products, out i, out o);
            if (s == null) return null;
            var link = new Link { stream = s, input = i, output = o, outId = outId, inId = inId, Product = products[0] };
            new Thread(link.Listen) { IsBackground = true, Name = "centerpiece reader" }.Start();
            return link;
        }

        void Listen()
        {
            try
            {
                while (true)
                {
                    var b = new byte[input];
                    int n = stream.Read(b, 0, b.Length);
                    if (n <= 0) break;
                    if (b[0] == inId && !replies.TryAdd(b)) { byte[] old; replies.TryTake(out old); replies.TryAdd(b); }
                }
            }
            catch (Exception) { }
            finally { try { replies.CompleteAdding(); } catch (Exception) { } }
        }

        void Write(byte[] report)
        {
            var b = new byte[output];
            Buffer.BlockCopy(report, 0, b, 0, Math.Min(report.Length, b.Length));
            stream.Write(b, 0, b.Length);
        }

        public void Screen(byte command, byte[] payload)
        {
            if (payload.Length > 1020) throw new ArgumentException("Packet too big.");
            var b = new byte[4 + payload.Length];
            b[0] = outId; b[1] = (byte)payload.Length; b[2] = (byte)(payload.Length >> 8); b[3] = command;
            Buffer.BlockCopy(payload, 0, b, 4, payload.Length);
            Write(b);
        }

        public void Keys(byte command, byte[] payload)
        {
            var b = new byte[4 + payload.Length];
            b[0] = outId; b[1] = (byte)(payload.Length + 2); b[2] = 240; b[3] = command;
            Buffer.BlockCopy(payload, 0, b, 4, payload.Length);
            Write(b);
        }

        // A packet already laid out; its first byte becomes the report id.
        public void Raw(byte[] packet) { packet[0] = outId; Write(packet); }

        public void Drain() { byte[] x; while (replies.TryTake(out x)) { } }

        public byte[] Wait(Func<byte[], bool> match, int ms)
        {
            var until = DateTime.UtcNow.AddMilliseconds(ms);
            while (true)
            {
                var left = (int)(until - DateTime.UtcNow).TotalMilliseconds;
                if (left <= 0) return null;
                byte[] r;
                try { if (!replies.TryTake(out r, left)) return null; }
                catch (InvalidOperationException) { throw new IOException("The keyboard was unplugged."); }
                if (r.Length >= 4 && match(r)) return r;
            }
        }

        public void Dispose() { try { stream.Dispose(); } catch (Exception) { } }
    }
}

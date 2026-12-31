using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32;

// ---------- Game capture: SteelSeries Moments and NVIDIA Instant Replay ----------
// Both apps take their controls from their own hotkeys, so the panel presses those (as a macro key would).
// Recent clips come straight from the folder each app saves to.

// Presses a key combination for the whole PC.
static class Keys
{
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct Input
    {
        [FieldOffset(0)] public int Type;
        [FieldOffset(8)] public ushort Vk;
        [FieldOffset(10)] public ushort Scan;
        [FieldOffset(12)] public uint Flags;
        [FieldOffset(16)] public uint Time;
        [FieldOffset(24)] public IntPtr Extra;
    }

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);

    static readonly object gate = new object();

    static void Send(ushort vk, bool up)
    {
        // Arrows, Home, End and the right-hand modifiers are "extended" keys.
        bool extended = (vk >= 0x21 && vk <= 0x2E) || vk == 0xA3 || vk == 0xA5 || vk == 0x5B || vk == 0x5C;
        var input = new Input { Type = 1, Vk = vk, Scan = (ushort)MapVirtualKey(vk, 0), Flags = (up ? 2u : 0u) | (extended ? 1u : 0u) };
        SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Input)));
    }

    // Holds each key down in order, then lets go in reverse: slowly enough for apps that watch the keyboard to notice.
    public static void Press(IList<ushort> keys)
    {
        if (keys == null || keys.Count == 0) throw new InvalidOperationException("No shortcut is set for that.");
        lock (gate)
        {
            foreach (var k in keys) { Send(k, false); Thread.Sleep(25); }
            Thread.Sleep(40);
            foreach (var k in keys.Reverse()) { Send(k, true); Thread.Sleep(15); }
        }
    }

    static readonly Dictionary<int, string> names = new Dictionary<int, string>
    {
        { 0x10, "Shift" }, { 0x11, "Ctrl" }, { 0x12, "Alt" }, { 0xA0, "Shift" }, { 0xA1, "Right Shift" }, { 0xA2, "Ctrl" }, { 0xA3, "Right Ctrl" },
        { 0xA4, "Alt" }, { 0xA5, "Right Alt" }, { 0x5B, "Win" }, { 0x5C, "Win" }, { 0x20, "Space" }, { 0x0D, "Enter" }, { 0x09, "Tab" },
        { 0x2C, "Print Screen" }, { 0x2D, "Insert" }, { 0x2E, "Delete" }, { 0x24, "Home" }, { 0x23, "End" }, { 0x21, "Page Up" }, { 0x22, "Page Down" },
        { 0x25, "Left" }, { 0x26, "Up" }, { 0x27, "Right" }, { 0x28, "Down" }, { 0xC0, "`" }, { 0xBD, "-" }, { 0xBB, "=" }, { 0xDB, "[" }, { 0xDD, "]" },
        { 0xBA, ";" }, { 0xDE, "'" }, { 0xBC, "," }, { 0xBE, "." }, { 0xBF, "/" }, { 0xDC, "\\" }
    };

    // "Alt+F10"
    public static string Describe(IList<ushort> keys)
    {
        if (keys == null || keys.Count == 0) return "";
        return string.Join("+", keys.Select(k =>
        {
            string n;
            if (names.TryGetValue(k, out n)) return n;
            if (k >= 0x70 && k <= 0x87) return "F" + (k - 0x6F);
            if (k >= 0x60 && k <= 0x69) return "Num " + (k - 0x60);
            if ((k >= 0x30 && k <= 0x39) || (k >= 0x41 && k <= 0x5A)) return ((char)k).ToString();
            return "Key " + k;
        }));
    }

    // GG stores shortcuts as USB keyboard codes: the key, plus a bit for each modifier.
    public static List<ushort> FromHid(int code, int modifiers)
    {
        var keys = new List<ushort>();
        ushort[] mods = { 0xA2, 0xA0, 0xA4, 0x5B, 0xA3, 0xA1, 0xA5, 0x5C };
        for (int bit = 0; bit < 8; bit++) if ((modifiers & (1 << bit)) != 0) keys.Add(mods[bit]);
        ushort vk = 0;
        if (code >= 4 && code <= 29) vk = (ushort)(0x41 + code - 4);
        else if (code >= 30 && code <= 38) vk = (ushort)(0x31 + code - 30);
        else if (code == 39) vk = 0x30;
        else if (code >= 58 && code <= 69) vk = (ushort)(0x70 + code - 58);
        else if (code >= 104 && code <= 115) vk = (ushort)(0x7C + code - 104);
        else if (code >= 89 && code <= 97) vk = (ushort)(0x61 + code - 89);
        else
        {
            var other = new Dictionary<int, ushort> { { 40, 0x0D }, { 41, 0x1B }, { 43, 0x09 }, { 44, 0x20 }, { 45, 0xBD }, { 46, 0xBB }, { 47, 0xDB }, { 48, 0xDD },
                { 49, 0xDC }, { 51, 0xBA }, { 52, 0xDE }, { 53, 0xC0 }, { 54, 0xBC }, { 55, 0xBE }, { 56, 0xBF }, { 70, 0x2C }, { 73, 0x2D }, { 74, 0x24 },
                { 75, 0x21 }, { 76, 0x2E }, { 77, 0x23 }, { 78, 0x22 }, { 79, 0x27 }, { 80, 0x25 }, { 81, 0x28 }, { 82, 0x26 }, { 98, 0x60 } };
            other.TryGetValue(code, out vk);
        }
        if (vk == 0) return new List<ushort>();
        keys.Add(vk);
        return keys;
    }
}

// The newest videos and pictures in a capture folder, and small pictures of them.
static class Captures
{
    static readonly string[] kinds = { ".mp4", ".mkv", ".mov", ".webm", ".png", ".jpg", ".jpeg" };

    // The files in those folders. Strips of clips ask together, so the answer is shared for a moment; fresh looks again.
    static readonly Dictionary<string, Tuple<DateTime, List<FileInfo>>> walked = new Dictionary<string, Tuple<DateTime, List<FileInfo>>>();
    internal static int Walks;
    static List<FileInfo> Files(string[] folders, bool fresh)
    {
        lock (walked)
        {
            var key = string.Join("|", folders); Tuple<DateTime, List<FileInfo>> had;
            if (!fresh && walked.TryGetValue(key, out had) && (DateTime.UtcNow - had.Item1).TotalSeconds < 5) return had.Item2;
            var files = Walk(folders);
            walked[key] = Tuple.Create(DateTime.UtcNow, files);
            return files;
        }
    }
    public static void Forget() { lock (walked) walked.Clear(); }

    // This app's own copy, left half written when it was closed (ClipEdit.Run): removed the first time a folder is looked through.
    static readonly HashSet<string> swept = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    internal static readonly DateTime started = DateTime.UtcNow;
    static bool Half(string name) { return name.EndsWith(".mp4.part.mp4", StringComparison.OrdinalIgnoreCase) && named.Keys.Any(k => Own(k, name.Substring(0, name.Length - 9), true)); }

    static List<FileInfo> Walk(string[] folders)
    {
        Walks++;
        var files = new List<FileInfo>();
        if (swept.Count == 0) ClipConvert.Tidy();
        foreach (var folder in folders.Where(f => !string.IsNullOrEmpty(f) && Directory.Exists(f)).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            try
            {
                // Moments keeps its own preview pictures in a "thumbs" folder: those are not captures.
                files.AddRange(new DirectoryInfo(folder).EnumerateFiles("*", SearchOption.AllDirectories)
                    .Where(f => kinds.Contains(f.Extension.ToLowerInvariant()) && (f.Attributes & FileAttributes.Hidden) == 0
                        && !f.DirectoryName.Split('\\').Any(p => p.Equals("thumbs", StringComparison.OrdinalIgnoreCase)) && !f.Name.Contains("-thumb")));
                if (swept.Add(folder)) foreach (var f in files.Where(f => Half(f.Name) && f.LastWriteTimeUtc < started && f.FullName.StartsWith(folder, StringComparison.OrdinalIgnoreCase))) try { f.Delete(); } catch (Exception) { }
                files.RemoveAll(f => f.Name.EndsWith(".part.mp4", StringComparison.OrdinalIgnoreCase)); // a copy still being written
            }
            catch (Exception e) { Log.Write("captures " + folder + ": " + e.Message); }
        }
        return files;
    }

    // favOnly: just the ones marked with a star, however old. One clip is only asked for while waiting for a new file: always looked up.
    public static object[] Recent(IEnumerable<string> from, int count, bool favOnly = false)
    {
        var folders = from.Where(f => !string.IsNullOrEmpty(f)).ToArray();
        if (!folders.Any(Directory.Exists)) throw new InvalidOperationException("The capture folder was not found on this PC.");
        var stars = Stars();
        var files = Files(folders, count == 1);
        var roots = new HashSet<string>(folders.Where(f => !string.IsNullOrEmpty(f)).Select(f => f.TrimEnd('\\')), StringComparer.OrdinalIgnoreCase);
        return files.GroupBy(f => f.FullName, StringComparer.OrdinalIgnoreCase).Select(g => g.First())
            .Where(f => !favOnly || stars.Contains(f.FullName)).OrderByDescending(f => f.LastWriteTimeUtc).Take(count).Select(f => (object)J.O(
                "path", f.FullName,
                "name", Path.GetFileNameWithoutExtension(f.Name).Replace("__", " ").Replace('_', ' '),
                "game", Game(f, roots),
                "at", f.LastWriteTime.ToString("yyyy-MM-ddTHH:mm:ss"),
                "mb", Math.Round(f.Length / 1048576.0, 1),
                "fav", stars.Contains(f.FullName),
                "picture", f.Extension.Equals(".png", StringComparison.OrdinalIgnoreCase) || f.Extension.StartsWith(".jp", StringComparison.OrdinalIgnoreCase))).ToArray();
    }

    // NVIDIA files each game in its own folder; Moments names the file "Game-Name__date__time".
    static string Game(FileInfo f, HashSet<string> roots)
    {
        var cut = f.Name.IndexOf("__");
        if (cut > 0) return f.Name.Substring(0, cut).Replace('-', ' ').Replace("®", "").Trim();
        return roots.Contains(f.DirectoryName.TrimEnd('\\')) ? "" : f.Directory.Name;
    }

    // Only files inside the given folders are ever opened or pictured.
    public static string Inside(string path, IEnumerable<string> folders)
    {
        var full = Path.GetFullPath(path ?? "");
        foreach (var f in folders.Where(x => !string.IsNullOrEmpty(x)))
        {
            var root = Path.GetFullPath(f).TrimEnd('\\') + "\\";
            if (full.StartsWith(root, StringComparison.OrdinalIgnoreCase) && File.Exists(full)) return full;
        }
        throw new ArgumentException("That clip is not in the capture folder.");
    }

    // ---------- Favourites: the starred clips' paths, in data\clip-favourites.json ----------

    static readonly string starFile = Path.Combine(Store.Dir, "clip-favourites.json");
    static readonly object starGate = new object();
    static HashSet<string> stars; static bool starsLost; // lost: the list is there but cannot be read. It is tried again each time, and until then nothing is written over it or cleared out by it
    static HashSet<string> Stars()
    {
        lock (starGate)
        {
            if (stars == null)
            {
                var found = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                try
                {
                    var from = File.Exists(starFile) ? starFile : starFile + ".bak";
                    if (File.Exists(from))
                    {
                        var list = J.Get(J.Parse(File.ReadAllText(from)), "paths") as object[];
                        if (list == null) throw new InvalidDataException("there is no list in it");
                        foreach (var p in list) found.Add(Convert.ToString(p));
                    }
                    stars = found; starsLost = false;
                }
                catch (Exception e) { if (!starsLost) Log.Write("clips: could not read the favourites: " + e.Message); starsLost = true; return found; }
            }
            return new HashSet<string>(stars, StringComparer.OrdinalIgnoreCase);
        }
    }

    public static void Favourite(string path, bool on)
    {
        lock (starGate)
        {
            var next = Stars();
            if (starsLost) throw new InvalidOperationException("Your list of starred clips could not be read, so nothing was changed. Try again in a moment.");
            if (on) next.Add(path); else next.Remove(path);
            File.WriteAllText(starFile + ".new", J.Text(J.O("paths", next.ToArray())));
            if (File.Exists(starFile)) File.Replace(starFile + ".new", starFile, starFile + ".bak"); else File.Move(starFile + ".new", starFile);
            stars = next;
        }
    }

    // ---------- Deleting: only ever to the Recycle Bin ----------

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct FileOp { public IntPtr Window; public uint What; public string From, To; public ushort Flags; public bool Stopped; public IntPtr Names; public string Title; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperationW(ref FileOp op);
    [StructLayout(LayoutKind.Sequential)] struct BinInfo { public int Size; public long Bytes, Items; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHQueryRecycleBinW(string root, ref BinInfo info);

    // The bin of the drive a file is on. Room: what it can still take before Windows drops the oldest things from it for good, in
    // bytes, or -1 when that cannot be read. Destroys: it is set to delete things at once instead of keeping them.
    internal class Bin { public long Room = -1; public bool Destroys; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool GetVolumePathNameW(string path, System.Text.StringBuilder root, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool GetVolumeNameForVolumeMountPointW(string root, System.Text.StringBuilder name, int size);
    internal static Func<string, Bin> BinFor = ReadBin; // by the drive's root
    internal static Action<string> ToBin = Recycle;
    static string Drive(string path)
    {
        var root = new System.Text.StringBuilder(1024);
        return GetVolumePathNameW(path, root, root.Capacity) ? root.ToString() : Path.GetPathRoot(path);
    }
    static Bin ReadBin(string root)
    {
        var b = new Bin();
        try
        {
            foreach (var top in new[] { Registry.LocalMachine, Registry.CurrentUser })
                using (var k = top.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Policies\Explorer"))
                    if (k != null)
                    {
                        if (Convert.ToInt32(k.GetValue("NoRecycleFiles", 0)) == 1) b.Destroys = true;
                        if (k.GetValue("RecycleBinSize") != null) return b; // a limit set by policy: not worked out here
                    }
            var name = new System.Text.StringBuilder(64);
            if (!GetVolumeNameForVolumeMountPointW(root, name, name.Capacity)) return b;
            var id = name.ToString();
            using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\" + id.Substring(id.IndexOf('{')).TrimEnd('\\')))
            {
                if (k == null) return b;
                if (Convert.ToInt32(k.GetValue("NukeOnDelete", 0)) == 1) b.Destroys = true;
                var most = k.GetValue("MaxCapacity"); // in MB
                var held = new BinInfo { Size = Marshal.SizeOf(typeof(BinInfo)) };
                if (most != null && SHQueryRecycleBinW(root, ref held) == 0) b.Room = Math.Max(0, Convert.ToInt64(most) * 1048576 - held.Bytes);
            }
        }
        catch (Exception e) { Log.Write("clips: the Recycle Bin's limit could not be read: " + e.Message); }
        return b;
    }

    public static void Recycle(string path)
    {
        if (BinFor(Drive(path)).Destroys) throw new InvalidOperationException("Your Recycle Bin is set to delete things at once, so the clip was not deleted. Delete it on your PC instead.");
        // A drive without a Recycle Bin (a network share, a stick) would lose the file for good: left alone.
        var root = Path.GetPathRoot(path);
        var bin = new BinInfo { Size = Marshal.SizeOf(typeof(BinInfo)) };
        if (root.StartsWith(@"\\") || new DriveInfo(root).DriveType != DriveType.Fixed || SHQueryRecycleBinW(root, ref bin) != 0)
            throw new InvalidOperationException("That drive has no Recycle Bin, so the clip was not deleted. Delete it on your PC instead.");
        int failed = -1; bool stopped = false;
        var t = new Thread(() =>
        {
            // Delete, to the bin, no progress window or error box; Windows still asks on the PC if the clip is too big for the bin.
            var op = new FileOp { What = 3, From = path + "\0\0", Flags = 0x40 | 0x10 | 0x4 | 0x400 | 0x4000 };
            failed = SHFileOperationW(ref op); stopped = op.Stopped;
        }) { IsBackground = true };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        if (!t.Join(15000)) throw new InvalidOperationException("Windows is asking about that clip on your PC's main screen.");
        if (stopped) throw new InvalidOperationException("The clip was not deleted.");
        if (failed != 0 || File.Exists(path)) throw new InvalidOperationException("The clip could not be deleted. Another program may be using it.");
        Forget();
        if (Stars().Contains(path)) Favourite(path, false);
        Log.Write("clips: moved one to the Recycle Bin");
    }

    // ---------- Old clips nobody starred ----------
    // Only files named as that recorder names its own, and this app's copies of them, in a folder that is the recorder's: anything
    // else may be a family video.
    const string trimmed = @"( \(trim \d+\.\d\d(\.\d)?-(\d+\.\d\d(\.\d)?|end)\))*( \(tall\))?", joinedName = @"^Best of \d{1,2} \p{L}{3,4} 20\d\d( \d+)?$";
    static readonly Dictionary<string, System.Text.RegularExpressions.Regex> named = new Dictionary<string, System.Text.RegularExpressions.Regex>
    {
        // Game-Name__2026-01-02__15-04-05
        { "moments", new System.Text.RegularExpressions.Regex(@"^[^_].*__20\d\d-[01]\d-[0-3]\d__[0-2]\d-[0-5]\d-[0-5]\d" + trimmed + "$|" + joinedName) },
        // Game 2026.01.02 - 15.04.05.06.DVR
        { "nvidia", new System.Text.RegularExpressions.Regex(@"^\S.* 20\d\d\.[01]\d\.[0-3]\d - [0-2]\d\.[0-5]\d\.[0-5]\d\.\d{2,3}(\.DVR)?" + trimmed + "$|" + joinedName) }
    };
    // copy: only a copy this app made.
    internal static bool Own(string recorder, string file, bool copy = false)
    {
        var ext = Path.GetExtension(file).ToLowerInvariant(); var stem = Path.GetFileNameWithoutExtension(file);
        if (!named.ContainsKey(recorder) || ext != ".mp4" && ext != ".png" && ext != ".jpg" || !named[recorder].IsMatch(stem)) return false;
        bool made = stem.EndsWith(")") || stem.StartsWith("Best of ");
        return made ? ext == ".mp4" : !copy;
    }

    // A folder people keep other things in: Videos and the like, here or in OneDrive, a whole drive, or one that holds any of those.
    internal static bool Shared(string folder)
    {
        Func<string, string> plain = f => { try { return string.IsNullOrWhiteSpace(f) ? "" : Path.GetFullPath(f).TrimEnd('\\') + "\\"; } catch (Exception) { return ""; } };
        var at = plain(folder);
        if (at == "" || at.Equals(plain(Path.GetPathRoot(at)), StringComparison.OrdinalIgnoreCase)) return true;
        var homes = new List<string>();
        foreach (Environment.SpecialFolder known in new[] { Environment.SpecialFolder.MyVideos, Environment.SpecialFolder.MyPictures, Environment.SpecialFolder.MyMusic, Environment.SpecialFolder.MyDocuments, Environment.SpecialFolder.DesktopDirectory,
            Environment.SpecialFolder.CommonVideos, Environment.SpecialFolder.CommonPictures, Environment.SpecialFolder.CommonMusic, Environment.SpecialFolder.CommonDocuments, Environment.SpecialFolder.CommonDesktopDirectory }) homes.Add(Environment.GetFolderPath(known));
        using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"))
            if (k != null) homes.Add(Convert.ToString(k.GetValue("{374DE290-123F-4565-9164-39C4925E467B}"))); // Downloads, when moved
        // Where Windows puts them unless they are moved, and OneDrive's copies.
        foreach (var top in new[] { Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), Environment.GetEnvironmentVariable("OneDrive"), Environment.GetEnvironmentVariable("OneDriveConsumer"), Environment.GetEnvironmentVariable("OneDriveCommercial") }.Where(x => !string.IsNullOrEmpty(x)))
        {
            homes.Add(top);
            foreach (var sub in new[] { "Videos", "Pictures", "Desktop", "Documents", "Downloads", "Music" }) homes.Add(Path.Combine(top, sub));
        }
        return homes.Select(plain).Any(x => x != "" && x.StartsWith(at, StringComparison.OrdinalIgnoreCase));
    }

    static FileInfo[] Mine(string recorder, string[] folders)
    {
        var shared = folders.FirstOrDefault(f => !string.IsNullOrEmpty(f) && Shared(f));
        if (shared != null) throw new InvalidOperationException("Your clips are saved in " + shared + ", where other things of yours can be too, so nothing is cleared out there. Give the recorder a folder of its own first.");
        return Files(folders, true).GroupBy(f => f.FullName, StringComparer.OrdinalIgnoreCase).Select(g => g.First()).Where(f => Own(recorder, f.Name)).ToArray();
    }

    static FileInfo[] Old(IEnumerable<FileInfo> mine, double days)
    {
        var stars = Stars();
        if (starsLost) throw new InvalidOperationException("Your list of starred clips could not be read, so nothing can be cleared out safely.");
        var before = DateTime.UtcNow.AddDays(-days);
        return mine.Where(f => f.LastWriteTimeUtc < before && !stars.Contains(f.FullName)).OrderBy(f => f.LastWriteTimeUtc).ToArray();
    }

    // Those the Recycle Bin can take, the oldest first, without dropping anything already in it. known: whether its limit could be
    // read; without it they all count, and the panel says what that can mean.
    static FileInfo[] Fits(FileInfo[] old, out bool known)
    {
        known = true;
        var room = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase); var fits = new List<FileInfo>();
        foreach (var f in old)
        {
            var drive = Drive(f.FullName);
            if (!room.ContainsKey(drive))
            {
                var bin = BinFor(drive);
                if (bin.Destroys) throw new InvalidOperationException("Your Recycle Bin is set to delete things at once, so nothing is cleared out.");
                room[drive] = bin.Room;
            }
            if (room[drive] < 0) { known = false; fits.Add(f); }
            else if (f.Length <= room[drive]) { room[drive] -= f.Length; fits.Add(f); }
        }
        return fits.ToArray();
    }

    // How much there is, and for each number of days: how much is unstarred and older, and how much of that the bin can take.
    static object Sizes(string recorder, string[] folders, double[] days)
    {
        var mine = Mine(recorder, folders); Func<IEnumerable<FileInfo>, double> mb = l => Math.Round(l.Sum(f => f.Length) / 1048576.0);
        return J.O("count", mine.Length, "mb", mb(mine), "folders", folders.Where(f => !string.IsNullOrEmpty(f)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray(),
            "old", days.Select(d => { bool known; var o = Old(mine, d); var fits = Fits(o, out known); return J.O("days", d, "count", o.Length, "mb", mb(o), "fits", fits.Length, "fitsMb", mb(fits), "binKnown", known); }).ToArray());
    }

    // To the Recycle Bin, one at a time. count: how many the person was shown; if there are more by now, nothing goes.
    static object ClearOld(string recorder, string[] folders, double days, double count)
    {
        if (days < 7) throw new ArgumentException("Only clips older than a week can be cleared out together.");
        var old = Old(Mine(recorder, folders), days);
        if (old.Length > count) throw new InvalidOperationException("The list has changed since you looked. Open it again.");
        bool known; int gone = 0;
        foreach (var f in Fits(old, out known))
        {
            try { ToBin(f.FullName); gone++; }
            catch (Exception e) { Log.Write("clips: clearing out stopped: " + e.Message); return J.O("gone", gone, "left", old.Length - gone, "why", e.Message); }
        }
        return J.O("gone", gone, "left", old.Length - gone, "why", old.Length > gone ? "The Recycle Bin has no room for the rest. Empty it, then try again." : null);
    }

    // What both recorders' clips can do besides playing and trimming. False when it is none of these.
    public static bool More(string recorder, string action, object a, string[] folders, out object result)
    {
        result = null;
        switch (action)
        {
            case "sizes": result = Sizes(recorder, folders, J.A(a, "days").Select(Convert.ToDouble).ToArray()); return true;
            case "clearOld": result = ClearOld(recorder, folders, J.N(a, "days"), J.N(a, "count")); return true;
            case "join": result = ClipEdit.Join(J.A(a, "paths").Select(p => Inside(Convert.ToString(p), folders)).ToArray(), J.S(a, "name")); return true;
            case "places": result = ClipPost.Places(); return true;
            case "placeAdd": result = ClipPost.Add(); return true;
            case "placeRemove": ClipPost.Remove(J.S(a, "id")); return true;
            case "post": result = ClipPost.Post(J.S(a, "id"), J.S(a, "go"), Inside(J.S(a, "path"), folders), J.N(a, "from"), J.N(a, "to"), J.B(a, "fit"), J.B(a, "tall")); return true;
            case "unpost": ClipPost.Unpost(J.S(a, "id"), J.S(a, "message")); return true;
        }
        return false;
    }

    public static void Open(string path) { Process.Start(new ProcessStartInfo(path) { UseShellExecute = true }); }

    // ---------- Playing a clip on the panel or in a browser ----------
    // A video tag cannot send the key, so each clip gets a random ticket that only names that one file.

    static readonly Dictionary<string, string> tickets = new Dictionary<string, string>();

    public static string Watch(string path)
    {
        lock (tickets)
        {
            foreach (var t in tickets) if (t.Value.Equals(path, StringComparison.OrdinalIgnoreCase)) return "/media/clip?t=" + t.Key;
            if (tickets.Count > 200) tickets.Clear();
            var bytes = new byte[18];
            using (var rng = System.Security.Cryptography.RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            var id = Convert.ToBase64String(bytes).Replace('+', '-').Replace('/', '_');
            tickets[id] = path;
            return "/media/clip?t=" + id;
        }
    }

    public static void Browse(string path) { Process.Start(new ProcessStartInfo(Server.Url.TrimEnd('/') + Watch(path)) { UseShellExecute = true }); }

    // For a screen that cannot play the clip as saved: the address of a WebM copy once it is ready,
    // or how far the copy has got. av1: the screen plays AV1 (much quicker to make on an NVIDIA card).
    public static object ForPanel(string path, bool av1)
    {
        var ext = Path.GetExtension(path).ToLowerInvariant();
        if (ext == ".webm" || ext == ".png" || ext == ".jpg" || ext == ".jpeg") return J.O("src", Watch(path));
        return ClipConvert.Get(path, av1);
    }

    static readonly Dictionary<string, string> mime = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { ".mp4", "video/mp4" }, { ".mov", "video/mp4" }, { ".webm", "video/webm" }, { ".mkv", "video/x-matroska" },
        { ".png", "image/png" }, { ".jpg", "image/jpeg" }, { ".jpeg", "image/jpeg" } };

    // Sends the file in parts as the player asks, so it can start straight away and jump around.
    public static void Serve(System.Net.HttpListenerContext c)
    {
        string path;
        lock (tickets) tickets.TryGetValue(c.Request.QueryString["t"] ?? "", out path);
        if (path == null || !File.Exists(path)) { c.Response.StatusCode = 404; return; }
        using (var f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            long size = f.Length, from = 0, to = size - 1;
            var range = c.Request.Headers["Range"];
            var m = range == null ? null : System.Text.RegularExpressions.Regex.Match(range, @"bytes=(\d*)-(\d*)");
            if (m != null && m.Success)
            {
                if (m.Groups[1].Value != "") { from = long.Parse(m.Groups[1].Value); if (m.Groups[2].Value != "") to = Math.Min(to, long.Parse(m.Groups[2].Value)); }
                else if (m.Groups[2].Value != "") from = Math.Max(0, size - long.Parse(m.Groups[2].Value));
                if (from > to || from >= size) { c.Response.StatusCode = 416; c.Response.Headers["Content-Range"] = "bytes */" + size; return; }
                c.Response.StatusCode = 206;
                c.Response.Headers["Content-Range"] = "bytes " + from + "-" + to + "/" + size;
            }
            string type;
            c.Response.ContentType = mime.TryGetValue(Path.GetExtension(path), out type) ? type : "application/octet-stream";
            c.Response.Headers["Accept-Ranges"] = "bytes";
            c.Response.Headers["Cache-Control"] = "no-store";
            c.Response.ContentLength64 = to - from + 1;
            if (c.Request.HttpMethod == "HEAD") return;
            f.Position = from;
            var buffer = new byte[256 * 1024];
            long left = to - from + 1;
            while (left > 0)
            {
                int n = f.Read(buffer, 0, (int)Math.Min(buffer.Length, left));
                if (n <= 0) break;
                c.Response.OutputStream.Write(buffer, 0, n);
                left -= n;
            }
        }
    }

    public static void ShowFolder(string folder)
    {
        if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) throw new InvalidOperationException("The capture folder was not found.");
        Process.Start("explorer.exe", "\"" + folder + "\"");
    }

    // ---------- Thumbnails: the same pictures Explorer shows ----------

    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemImageFactory { [PreserveSig] int GetImage(Size size, int flags, out IntPtr bitmap); }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, [MarshalAs(UnmanagedType.LPStruct)] Guid kind, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory item);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);

    static readonly Dictionary<string, string> cache = new Dictionary<string, string>();

    // A small JPEG as a data: address; null when Windows has no picture for it.
    public static string Thumbnail(string path)
    {
        var key = path + "|" + File.GetLastWriteTimeUtc(path).Ticks;
        lock (cache) { string had; if (cache.TryGetValue(key, out had)) return had; }
        string made = null;
        // Thumbnail makers expect a single-threaded apartment.
        var worker = new Thread(() =>
        {
            try
            {
                IShellItemImageFactory item;
                SHCreateItemFromParsingName(path, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out item);
                IntPtr handle;
                if (item.GetImage(new Size(320, 180), 0x1 | 0x8, out handle) != 0 || handle == IntPtr.Zero) return; // bigger is fine, thumbnail only
                try
                {
                    using (var full = Image.FromHbitmap(handle))
                    using (var picture = new Bitmap(full, new Size(320, Math.Max(1, full.Height * 320 / full.Width))))
                    using (var m = new MemoryStream())
                    {
                        var codec = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
                        using (var quality = new EncoderParameters(1))
                        {
                            quality.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 78L);
                            picture.Save(m, codec, quality);
                        }
                        made = "data:image/jpeg;base64," + Convert.ToBase64String(m.ToArray());
                    }
                }
                finally { DeleteObject(handle); }
                Marshal.ReleaseComObject(item);
            }
            catch (Exception) { }
        });
        worker.SetApartmentState(ApartmentState.STA);
        worker.IsBackground = true;
        worker.Start();
        worker.Join(8000);
        lock (cache)
        {
            if (cache.Count > 300) cache.Clear();
            if (made != null) cache[key] = made;
        }
        return made;
    }
}

// ---------- WebM copies of clips, for iCUE ----------
// iCUE's widget engine has no H.264, which is what Moments and NVIDIA save. A full ffmpeg (data\tools\ffmpeg.exe,
// or one on PATH) makes a WebM copy: AV1 on an NVIDIA card's encoder when it has one, otherwise a quick VP9.
// Copies are kept in data\clip-cache, oldest removed past 4 GB.

static class ClipConvert
{
    class Job { public double Progress; public string Error; public bool Done; }

    static readonly string cache = Path.Combine(Store.Dir, "clip-cache");
    static readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();
    static readonly object gate = new object();
    static string tool;
    static HashSet<string> abilities;
    static DateTime lookedAt;

    // Look again at once (after "Install FFmpeg extension").
    public static void Forget() { lock (gate) { tool = null; abilities = null; lookedAt = DateTime.MinValue; } }

    // A full ffmpeg and what it can make; looked for again a minute after not finding one.
    public static string Tool()
    {
        lock (gate)
        {
            if (tool != null || (DateTime.Now - lookedAt).TotalSeconds < 60) return tool;
            lookedAt = DateTime.Now;
            var found = new List<string> { Path.Combine(Store.Dir, "tools", "ffmpeg.exe") };
            foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
                try { if (dir.Trim() != "") found.Add(Path.Combine(dir.Trim(), "ffmpeg.exe")); } catch (Exception) { }
            foreach (var f in found.Where(File.Exists))
            {
                var list = Run(f, "-hide_banner -encoders") + Run(f, "-hide_banner -muxers");
                var can = new HashSet<string>(new[] { "av1_nvenc", "libsvtav1", "libvpx-vp9", "libopus", "webm", "h264_nvenc", "libx264", "aac" }.Where(k => list.Contains(" " + k + " ")));
                if (can.Contains("webm") && can.Contains("libopus") && (can.Contains("libvpx-vp9") || can.Contains("av1_nvenc")))
                {
                    tool = f; abilities = can;
                    Log.Write("clips: converting for the panel with " + f + " (" + string.Join(", ", can) + ")");
                    return tool;
                }
            }
            return null;
        }
    }

    static string Run(string exe, string args)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true }))
            {
                var text = p.StandardOutput.ReadToEnd();
                p.WaitForExit(10000);
                return text;
            }
        }
        catch (Exception) { return ""; }
    }

    public static object Get(string path, bool av1)
    {
        var exe = Tool();
        if (exe == null) throw new InvalidOperationException("This screen cannot play these clips as they are saved, and the converter (ffmpeg) is not set up. Use Open in browser.");
        bool useAv1 = av1 && abilities.Contains("av1_nvenc");
        var info = new FileInfo(path);
        string key;
        using (var sha = System.Security.Cryptography.SHA1.Create())
            key = BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(path.ToLowerInvariant() + "|" + info.Length + "|" + info.LastWriteTimeUtc.Ticks))).Replace("-", "").Substring(0, 20);
        var output = Path.Combine(cache, key + (useAv1 ? "-av1" : "-vp9") + "-mix.webm");
        if (File.Exists(output)) { try { File.SetLastWriteTimeUtc(output, DateTime.UtcNow); } catch (Exception) { } return J.O("src", Captures.Watch(output)); }
        Job job;
        lock (gate)
        {
            if (!jobs.TryGetValue(output, out job) || (job.Error != null && job.Done))
            {
                job = new Job();
                jobs[output] = job;
                var j = job;
                new Thread(() => Make(exe, path, output, useAv1, j)) { IsBackground = true, Name = "clip convert" }.Start();
            }
        }
        if (job.Error != null) throw new InvalidOperationException(job.Error);
        return J.O("progress", Math.Round(job.Progress, 3), "how", useAv1 ? "AV1" : "VP9");
    }

    // One sharp frame from a video, as a JPEG. False when there is no converter or it fails.
    public static bool Still(string input, string output)
    {
        var exe = Tool();
        if (exe == null) return false;
        try
        {
            var part = output + ".part.jpg";
            using (var p = Process.Start(new ProcessStartInfo(exe, "-hide_banner -loglevel error -y -ss 1 -i \"" + input + "\" -frames:v 1 -q:v 3 \"" + part + "\"") { UseShellExecute = false, CreateNoWindow = true }))
                if (!p.WaitForExit(20000)) { try { p.Kill(); } catch (Exception) { } return false; }
            if (!File.Exists(part) || new FileInfo(part).Length == 0) return false;
            if (File.Exists(output)) File.Delete(output);
            File.Move(part, output);
            return true;
        }
        catch (Exception) { return false; }
    }

    // A WebM copy of a background video, which the iCUE screen can always play. False when there is no converter.
    public static bool Background(string input, string output)
    {
        var exe = Tool();
        if (exe == null || !abilities.Contains("libvpx-vp9")) return false;
        var part = output + ".part";
        // Silent, 720 high at most (the Edge is 720 high), and three minutes at most since it loops.
        var args = "-hide_banner -nostdin -y -i \"" + input + "\" -t 180 -map 0:v:0 -an -vf \"scale=-2:'min(720,ih)'\" -r 30 -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 4M -f webm \"" + part + "\"";
        string tail = "";
        using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
        {
            string line;
            while ((line = p.StandardError.ReadLine()) != null) tail = line;
            p.WaitForExit();
            if (p.ExitCode != 0) { try { File.Delete(part); } catch (Exception) { } throw new InvalidOperationException("Could not convert that video: " + tail); }
        }
        if (File.Exists(output)) File.Delete(output);
        File.Move(part, output);
        return true;
    }

    public static readonly System.Text.RegularExpressions.Regex duration =new System.Text.RegularExpressions.Regex(@"Duration: (\d+):(\d+):([\d.]+)"),
        reached = new System.Text.RegularExpressions.Regex(@"time=(\d+):(\d+):([\d.]+)");

    // What ffmpeg says about a clip (its length and tracks), without converting anything.
    public static string About(string exe, string input)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(exe, "-hide_banner -i \"" + input + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
            { var text = p.StandardError.ReadToEnd(); p.WaitForExit(10000); return text; }
        }
        catch (Exception) { return ""; }
    }

    // The sound to keep, as audio track numbers. Moments saves Game, Chat and Mic apart: only the game and the chat
    // are heard (the owner's rule). Clips with unnamed tracks (NVIDIA saves one, already mixed in its own settings)
    // keep every track except one named as a microphone.
    public static List<int> SoundTracks(string about)
    {
        var names = new List<string>();
        foreach (var block in System.Text.RegularExpressions.Regex.Split(about, @"(?=\n\s*Stream #)"))
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(block, @"^\s*Stream #0:\d+[^\n]*Audio:")) continue;
            var m = System.Text.RegularExpressions.Regex.Match(block, @"(?:handler_name|title)\s*:\s*([^\r\n]*)");
            names.Add(m.Success ? m.Groups[1].Value.Trim() : "");
        }
        var wanted = Enumerable.Range(0, names.Count).Where(i => names[i].Equals("Game", StringComparison.OrdinalIgnoreCase) || names[i].Equals("Chat", StringComparison.OrdinalIgnoreCase)).ToList();
        if (wanted.Count > 0) return wanted;
        return Enumerable.Range(0, names.Count).Where(i => names[i].IndexOf("mic", StringComparison.OrdinalIgnoreCase) < 0).ToList();
    }

    // ffmpeg options for that sound: one track as it is, several mixed into one (players only play the first track).
    public static string SoundArgs(List<int> tracks, string codec)
    {
        if (tracks.Count == 0) return "-an";
        if (tracks.Count == 1) return "-map 0:a:" + tracks[0] + " " + codec;
        return "-filter_complex \"" + string.Concat(tracks.Select(n => "[0:a:" + n + "]")) + "amix=inputs=" + tracks.Count + ":normalize=0:duration=longest,alimiter=limit=0.95[mix]\" -map \"[mix]\" " + codec;
    }

    public static bool Can(string ability) { lock (gate) return abilities != null && abilities.Contains(ability); }
    public static string Cache { get { return cache; } }

    public static double Seconds(System.Text.RegularExpressions.Match m)
    {
        return int.Parse(m.Groups[1].Value) * 3600 + int.Parse(m.Groups[2].Value) * 60 + double.Parse(m.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture);
    }

    static void Make(string exe, string input, string output, bool av1, Job job)
    {
        Directory.CreateDirectory(cache);
        var part = output + ".part";
        // The first picture and the game and chat sound mixed (see SoundTracks), 1080p at most.
        var video = av1
            ? "-vf \"scale=-2:'min(1080,ih)'\" -c:v av1_nvenc -preset p5 -cq 28 -b:v 0"
            : "-vf \"scale=-2:'min(720,ih)'\" -r 30 -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 3M";
        var sound = SoundArgs(SoundTracks(About(exe, input)), "-c:a libopus -b:a 128k -ac 2");
        var args = "-hide_banner -nostdin -y -i \"" + input + "\" -map 0:v:0 " + sound + " " + video + " -f webm \"" + part + "\"";
        string tail = "";
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
            {
                // A game may be running: the copy can wait its turn.
                try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { }
                double total = 0;
                string line;
                while ((line = p.StandardError.ReadLine()) != null)
                {
                    tail = line;
                    var d = duration.Match(line);
                    if (d.Success && total == 0) total = Seconds(d);
                    var t = reached.Match(line);
                    if (t.Success && total > 0) job.Progress = Math.Min(0.99, Seconds(t) / total);
                }
                p.WaitForExit();
                if (p.ExitCode != 0) throw new InvalidOperationException("ffmpeg stopped (" + p.ExitCode + "): " + tail);
            }
            File.Move(part, output);
            job.Progress = 1;
            Tidy();
        }
        catch (Exception e)
        {
            Log.Write("clips: converting " + Path.GetFileName(input) + (av1 ? " to AV1" : " to VP9") + " failed: " + e.Message);
            try { File.Delete(part); } catch (Exception) { }
            // The card may not make AV1 after all: say so once, then use VP9 from now on.
            if (av1) lock (gate) abilities.Remove("av1_nvenc");
            job.Error = av1 ? "Making a copy for this screen failed. Tap the clip again to try another way." : "Making a copy for this screen failed. Use Open in browser.";
        }
        finally { job.Done = true; }
    }

    // Keeps the copies (for this screen, and made to share or post) under 4 GB, the newest kept. A shared one may still wait on the
    // clipboard, so it stays for an hour at least; files in use are left alone, and so are parts, unless from before this app was started.
    internal static long Most = 4L << 30;
    internal static void Tidy()
    {
        try
        {
            if (!Directory.Exists(cache)) return;
            foreach (var f in new DirectoryInfo(cache).GetFiles().Where(f => f.Name.Contains(".part") && f.LastWriteTimeUtc < Captures.started)) try { f.Delete(); } catch (Exception) { }
            long kept = 0;
            foreach (var f in new DirectoryInfo(cache).GetFiles().Where(f => !f.Name.Contains(".part") && (f.Extension == ".webm" || f.Extension == ".mp4" && f.Name.StartsWith("share-"))).OrderByDescending(f => f.LastWriteTimeUtc))
            {
                kept += f.Length;
                if (kept <= Most || f.Extension == ".mp4" && (DateTime.UtcNow - f.LastWriteTimeUtc).TotalHours < 1) continue;
                try { using (new FileStream(f.FullName, FileMode.Open, FileAccess.Read, FileShare.None)) { } f.Delete(); } catch (Exception) { } // in use: next time
            }
        }
        catch (Exception e) { Log.Write("clips: tidying the copies: " + e.Message); }
    }
}

// ---------- SteelSeries Moments ----------

class MomentsService : Service
{
    string address; // Moments' own local server

    public MomentsService() : base("moments", 2500) { }

    string Call(string path)
    {
        if (address == null)
        {
            var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"SteelSeries\SteelSeries Engine 3\coreProps.json");
            if (!File.Exists(file)) throw new InvalidOperationException("SteelSeries GG is not installed.");
            var gg = J.S(J.Parse(File.ReadAllText(file)), "ggEncryptedAddress");
            var moments = J.Get(J.Parse(Web.Send("GET", "https://" + gg + "/subApps")), "subApps.moments");
            address = J.S(moments, "metadata.encryptedWebServerAddress");
            if (address == "" || !J.B(moments, "isRunning")) { address = null; throw new InvalidOperationException("Moments is not running. Turn it on in SteelSeries GG."); }
        }
        try { return Web.Send("GET", "https://" + address + path); }
        catch (System.Net.WebException) { address = null; throw; }
    }

    // GG's own keyboard shortcuts. Shortcut 0 saves a clip; 3 turns Moments on and off (checked against its status).
    object[] Shortcuts()
    {
        var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"SteelSeries\SteelSeries Engine 3\coreProps.json");
        var gg = J.S(J.Parse(File.ReadAllText(file)), "ggEncryptedAddress");
        return J.A(J.Parse(Web.Send("GET", "https://" + gg + "/keyboardShortcuts")), "keyboardShortcuts").ToArray();
    }

    internal static List<ushort> Shortcut(object[] all, int id)
    {
        foreach (var s in all)
        {
            if ((int)J.N(s, "id") != id) continue;
            var t = J.Parse(J.S(s, "trigger_data"));
            if (J.Get(t, "hidCode") == null) return new List<ushort>();
            return Keys.FromHid((int)J.N(t, "hidCode"), (int)J.N(t, "modifiers"));
        }
        return new List<ushort>();
    }

    object settings;
    DateTime settingsAt;

    object Settings()
    {
        if (settings == null || (DateTime.UtcNow - settingsAt).TotalSeconds > 30) { settings = J.Get(J.Parse(Call("/moments/settings")), "momentsSettings"); settingsAt = DateTime.UtcNow; }
        return settings;
    }

    string[] Folders()
    {
        var s = Settings();
        return new[] { J.S(s, "capture_directory"), J.S(s, "trimmed_clip_directory") };
    }

    // GG's Moments shortcuts, in its own order: save clip, mic mute, desktop capture, Moments on/off.
    static readonly string[] Actions = { "clip", "mic", "desktop", "toggle" };
    readonly Dictionary<string, List<ushort>> keys = new Dictionary<string, List<ushort>>();
    DateTime keysAt;

    List<ushort> KeysFor(string action)
    {
        if (keys.Count == 0 || (DateTime.UtcNow - keysAt).TotalSeconds > 60)
        {
            object[] all = null; // one answer holds all four
            try { all = Shortcuts(); } catch (Exception) { }
            for (int i = 0; i < Actions.Length; i++)
                try { if (all == null) throw new InvalidOperationException(); keys[Actions[i]] = Shortcut(all, i); } catch (Exception) { if (!keys.ContainsKey(Actions[i])) keys[Actions[i]] = new List<ushort>(); }
            keysAt = DateTime.UtcNow;
        }
        return keys[action];
    }

    // Presses the shortcut, then reads again so the tile shows the change.
    void Press(string action)
    {
        var k = KeysFor(action);
        if (k.Count == 0) throw new Exception("No shortcut is set for this in GG (Settings, Shortcuts, Moments)");
        Keys.Press(k);
        if (action == "clip") return;
        Thread.Sleep(1200);
        settings = null;
        Refresh();
    }

    protected override object Read()
    {
        var status = J.Get(J.Parse(Call("/moments/status")), "MomentsStatus");
        var s = Settings();
        KeysFor("clip");
        // "running" while recording a game, "enabled" while waiting for one, "disabled" when switched off.
        var state = J.S(status, "status");
        var game = J.S(status, "game.name");
        return J.O("status", state == "" ? "enabled" : state, "game", game, "recording", state == "running",
            "desktop", J.B(status, "desktop_mode_running"), "clipLength", J.N(s, "clip_length"), "micMuted", J.B(s, "is_mic_muted"),
            "folder", J.S(s, "capture_directory"), "keys", J.O("clip", Keys.Describe(keys["clip"]), "mic", Keys.Describe(keys["mic"]),
                "desktop", Keys.Describe(keys["desktop"]), "toggle", Keys.Describe(keys["toggle"])));
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "clip": case "mic": case "desktop": case "toggle": Press(action); return null;
            case "clips": return Captures.Recent(Folders(), Math.Max(1, Math.Min(60, (int)J.N(a, "count") == 0 ? 24 : (int)J.N(a, "count"))), J.B(a, "fav"));
            case "thumb": return Captures.Thumbnail(Captures.Inside(J.S(a, "path"), Folders()));
            case "open": Captures.Open(Captures.Inside(J.S(a, "path"), Folders())); return null;
            case "watch": return Captures.Watch(Captures.Inside(J.S(a, "path"), Folders()));
            case "panel": return Captures.ForPanel(Captures.Inside(J.S(a, "path"), Folders()), J.B(a, "av1"));
            case "browser": Captures.Browse(Captures.Inside(J.S(a, "path"), Folders())); return null;
            case "trim": return ClipEdit.Make("trim", Captures.Inside(J.S(a, "path"), Folders()), J.N(a, "from"), J.N(a, "to"), false, J.B(a, "tall"));
            case "share": return ClipEdit.Make("share", Captures.Inside(J.S(a, "path"), Folders()), J.N(a, "from"), J.N(a, "to"), J.B(a, "fit"), J.B(a, "tall"));
            case "fav": Captures.Favourite(Captures.Inside(J.S(a, "path"), Folders()), J.B(a, "on")); return null;
            case "delete": Captures.Recycle(Captures.Inside(J.S(a, "path"), Folders())); return null;
            case "folder": Captures.ShowFolder(Folders()[0]); return null;
            default: object more; return Captures.More("moments", action, a, Folders(), out more) ? more : base.Do(action, a);
        }
    }
}

// ---------- NVIDIA Instant Replay (NVIDIA App or GeForce Experience) ----------

class NvidiaService : Service
{
    const string Key = @"Software\NVIDIA Corporation\Global\ShadowPlay\NVSPCAPS";

    public NvidiaService() : base("nvidia", 3000) { }

    // A hotkey is stored as a count and then one value per key, the first byte of each being the key code.
    static List<ushort> Hotkey(RegistryKey k, string name)
    {
        var keys = new List<ushort>();
        var count = k.GetValue(name + "Count") as byte[];
        if (count == null || count.Length == 0) return keys;
        for (int i = 0; i < count[0]; i++)
        {
            var v = k.GetValue(name + i) as byte[];
            if (v != null && v.Length > 0) keys.Add(v[0] == 0x12 ? (ushort)0xA4 : v[0] == 0x10 ? (ushort)0xA0 : v[0] == 0x11 ? (ushort)0xA2 : v[0]);
        }
        return keys;
    }

    static bool Running(string name)
    {
        var all = Process.GetProcessesByName(name);
        foreach (var p in all) p.Dispose();
        return all.Length > 0;
    }

    static string Folder(RegistryKey k)
    {
        var v = k.GetValue("DefaultPathW") as byte[];
        var path = v == null ? "" : System.Text.Encoding.Unicode.GetString(v).TrimEnd('\0');
        return path != "" ? path : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyVideos), "NVIDIA");
    }

    static readonly Dictionary<string, string> hotkeys = new Dictionary<string, string>
    {
        { "save", "DVRHKey" }, { "replay", "IRToggleHKey" }, { "record", "ManualHKey" }, { "screenshot", "ScreenshotHKey" }, { "mic", "MicToggleHKey" }, { "overlay", "GFEOverlayHKeyV2" }
    };

    protected override object Read()
    {
        using (var k = Registry.CurrentUser.OpenSubKey(Key))
        {
            if (k == null) return J.O("status", "missing");
            var running = Running("NVIDIA Overlay") || Running("nvsphelper64");
            var keys = hotkeys.ToDictionary(x => x.Key, x => (object)Keys.Describe(Hotkey(k, x.Value)));
            return J.O("status", running ? "ready" : "off", "folder", Folder(k), "keys", keys);
        }
    }

    public override object Do(string action, object a)
    {
        string folder;
        using (var k = Registry.CurrentUser.OpenSubKey(Key))
        {
            if (k == null) throw new InvalidOperationException("NVIDIA App is not installed.");
            folder = Folder(k);
            string value;
            if (hotkeys.TryGetValue(action, out value))
            {
                if (!Running("NVIDIA Overlay")) throw new InvalidOperationException("Turn on the NVIDIA overlay in NVIDIA App first.");
                Keys.Press(Hotkey(k, value));
                return null;
            }
        }
        switch (action)
        {
            case "clips": return Captures.Recent(new[] { folder }, Math.Max(1, Math.Min(60, (int)J.N(a, "count") == 0 ? 24 : (int)J.N(a, "count"))), J.B(a, "fav"));
            case "thumb": return Captures.Thumbnail(Captures.Inside(J.S(a, "path"), new[] { folder }));
            case "open": Captures.Open(Captures.Inside(J.S(a, "path"), new[] { folder })); return null;
            case "watch": return Captures.Watch(Captures.Inside(J.S(a, "path"), new[] { folder }));
            case "panel": return Captures.ForPanel(Captures.Inside(J.S(a, "path"), new[] { folder }), J.B(a, "av1"));
            case "browser": Captures.Browse(Captures.Inside(J.S(a, "path"), new[] { folder })); return null;
            case "trim": return ClipEdit.Make("trim", Captures.Inside(J.S(a, "path"), new[] { folder }), J.N(a, "from"), J.N(a, "to"), false, J.B(a, "tall"));
            case "share": return ClipEdit.Make("share", Captures.Inside(J.S(a, "path"), new[] { folder }), J.N(a, "from"), J.N(a, "to"), J.B(a, "fit"), J.B(a, "tall"));
            case "fav": Captures.Favourite(Captures.Inside(J.S(a, "path"), new[] { folder }), J.B(a, "on")); return null;
            case "delete": Captures.Recycle(Captures.Inside(J.S(a, "path"), new[] { folder })); return null;
            case "folder": Captures.ShowFolder(folder); return null;
            default: object more; return Captures.More("nvidia", action, a, new[] { folder }, out more) ? more : base.Do(action, a);
        }
    }
}


// ---------- Trimming a clip, and getting one ready to share on Discord ----------
// Both make an H.264 MP4 (what Discord and every player show) with the full ffmpeg. A trimmed copy is saved next to the
// clip, so it shows in the clip list too; a share copy goes to data\clip-cache and is put on the clipboard as a file,
// ready to paste into a Discord message (Discord's own app offers no way to post a file for you). Over Discord's 10 MB
// limit for accounts without Nitro, the share copy can be made to fit by lowering its bit rate.
static class ClipEdit
{
    class Job { public double Progress; public string Error, Output; public bool Done; }
    static readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();
    static readonly object gate = new object();
    const double DiscordMb = 10;

    // Tenths too when there are any, so two trims within the same second do not share a name.
    internal static string Time(double s)
    {
        int tenths = (int)Math.Round(s * 10), whole = tenths / 10;
        return (whole / 60) + "." + (whole % 60).ToString("00") + (tenths % 10 > 0 ? "." + tenths % 10 : "");
    }

    // to 0: up to the clip's end. kind "trim": a copy of from..to beside the clip. kind "share": from..to (or all), within 10 MB when fit, on the clipboard.
    // kind "post": as share, without the clipboard. tall: the middle of the picture, 9:16, for a phone.
    // Called again with the same values, it says how far it has got: { progress } then { done, path, mb }.
    public static object Make(string kind, string input, double from, double to, bool fit, bool tall = false)
    {
        if (from < 0) from = 0;
        bool whole = from <= 0 && to <= 0;
        if (to > 0 && to - from < 1) throw new ArgumentException("Pick at least a second of the clip.");
        var info = new FileInfo(input);
        bool shareAsIs = kind != "trim" && whole && !tall && (!fit || info.Length <= DiscordMb * 1024 * 1024 * 0.97);
        var exe = shareAsIs ? null : ClipConvert.Tool(); // the clip as it was saved needs no converter
        if (!shareAsIs && (exe == null || !(ClipConvert.Can("h264_nvenc") || ClipConvert.Can("libx264")) || !ClipConvert.Can("aac")))
            throw new InvalidOperationException("Trimming and sharing clips needs the converter (ffmpeg), which is not set up.");
        string output;
        if (shareAsIs) output = input;
        else if (kind == "trim")
        {
            var stem = Path.Combine(info.DirectoryName, Path.GetFileNameWithoutExtension(input) + (whole ? "" : " (trim " + Time(from) + "-" + (to > 0 ? Time(to) : "end") + ")") + (tall ? " (tall)" : ""));
            if (whole && !tall) throw new ArgumentException("Mark the part to keep first.");
            output = stem + ".mp4";
        }
        else
        {
            string key;
            using (var sha = System.Security.Cryptography.SHA1.Create())
                key = BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(input.ToLowerInvariant() + "|" + info.Length + "|" + info.LastWriteTimeUtc.Ticks + "|" + from + "|" + to + "|" + fit + (tall ? "|tall" : "")))).Replace("-", "").Substring(0, 20);
            output = Path.Combine(ClipConvert.Cache, "share-" + key + ".mp4");
        }
        Job job;
        lock (gate)
        {
            // One that failed says so once and is forgotten: the next tap tries again.
            if (jobs.TryGetValue(output, out job) && job.Error != null && job.Done) { jobs.Remove(output); throw new InvalidOperationException(job.Error); }
            if (job == null || (job.Done && !File.Exists(output)))
            {
                job = new Job { Output = output };
                jobs[output] = job;
                if (shareAsIs || File.Exists(output))
                {
                    job.Done = true;
                    if (!shareAsIs && kind != "trim") try { File.SetLastWriteTimeUtc(output, DateTime.UtcNow); } catch (Exception) { } // wanted again: not one of the old copies
                }
                else
                {
                    var j = job;
                    new Thread(() => Encode(exe, input, output, from, to, kind != "trim" && fit, tall, j)) { IsBackground = true, Name = "clip " + kind }.Start();
                }
            }
        }
        if (!job.Done || job.Error != null) return J.O("progress", Math.Round(job.Progress, 3));
        if (kind == "share")
        {
            Exception failed = null;
            var th = new Thread(() =>
            {
                try { var files = new System.Collections.Specialized.StringCollection(); files.Add(output); System.Windows.Forms.Clipboard.SetFileDropList(files); }
                catch (Exception e) { failed = e; }
            });
            th.SetApartmentState(ApartmentState.STA); th.Start(); th.Join(5000);
            if (failed != null) throw new InvalidOperationException("Could not put the clip on the clipboard: " + failed.Message);
        }
        var mb = Math.Round(new FileInfo(output).Length / 1048576.0, 1);
        return J.O("done", true, "name", Path.GetFileName(output), "mb", mb, "path", kind == "post" ? output : null);
    }

    // The picture's filter: the middle 9:16 when tall, no higher than "high" (0: as it is).
    internal static string Shape(bool tall, int high)
    {
        var steps = new List<string>();
        if (tall) steps.Add("crop='min(trunc(iw/2)*2,trunc(ih*9/32)*2)':'trunc(ih/2)*2'");
        if (high > 0) steps.Add("scale=-2:'min(" + high + ",ih)'");
        return steps.Count == 0 ? "" : "-vf \"" + string.Join(",", steps) + "\" ";
    }

    // ---------- Several clips joined into one, in the order given: "Best of tonight" ----------
    // Clips can differ in size and speed, so each is fitted to 1080p at 60 pictures a second with bars where needed. Beside the first clip.
    const int JoinMost = 20;
    internal static string JoinArgs(string[] inputs, List<int>[] tracks, double[] seconds, bool nv, string part)
    {
        var ic = System.Globalization.CultureInfo.InvariantCulture;
        var graph = new System.Text.StringBuilder(); var into = "";
        for (int i = 0; i < inputs.Length; i++)
        {
            graph.Append("[" + i + ":v:0]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=60,format=yuv420p[v" + i + "];");
            var even = "aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a" + i + "];";
            if (tracks[i].Count == 0) graph.Append("anullsrc=r=48000:cl=stereo,atrim=duration=" + seconds[i].ToString(ic) + "," + even);
            else if (tracks[i].Count == 1) graph.Append("[" + i + ":a:" + tracks[i][0] + "]" + even);
            else graph.Append(string.Concat(tracks[i].Select(n => "[" + i + ":a:" + n + "]")) + "amix=inputs=" + tracks[i].Count + ":normalize=0:duration=longest,alimiter=limit=0.95," + even);
            into += "[v" + i + "][a" + i + "]";
        }
        graph.Append(into + "concat=n=" + inputs.Length + ":v=1:a=1[v][a]");
        return "-hide_banner -nostdin -y " + string.Concat(inputs.Select(p => "-i \"" + p + "\" ")) + "-filter_complex \"" + graph + "\" -map \"[v]\" -map \"[a]\" "
            + (nv ? "-c:v h264_nvenc -preset p5 -rc vbr -cq 21 -b:v 0" : "-c:v libx264 -preset veryfast -crf 20") + " -c:a aac -b:a 192k -movflags +faststart \"" + part + "\"";
    }

    public static object Join(string[] inputs, string name)
    {
        if (inputs.Length < 2) throw new ArgumentException("Pick at least two clips to join.");
        if (inputs.Length > JoinMost) throw new ArgumentException("Up to " + JoinMost + " clips can be joined at once.");
        var exe = ClipConvert.Tool();
        if (exe == null || !(ClipConvert.Can("h264_nvenc") || ClipConvert.Can("libx264")) || !ClipConvert.Can("aac"))
            throw new InvalidOperationException("Joining clips needs the converter (ffmpeg), which is not set up.");
        var stem = string.Concat((name ?? "").Where(c => char.IsLetterOrDigit(c) || c == ' ' || c == '-')).Trim();
        if (stem.Length > 60) stem = stem.Substring(0, 60);
        if (stem == "") stem = "Best of";
        var dir = Path.GetDirectoryName(inputs[0]);
        var key = "join|" + string.Join("|", inputs).ToLowerInvariant();
        Job job;
        lock (gate)
        {
            if (jobs.TryGetValue(key, out job) && job.Error != null && job.Done) { jobs.Remove(key); throw new InvalidOperationException(job.Error); }
            if (job == null || (job.Done && !File.Exists(job.Output)))
            {
                var output = Path.Combine(dir, stem + ".mp4");
                for (int n = 2; File.Exists(output) || jobs.Values.Any(x => x.Output == output && !x.Done); n++) output = Path.Combine(dir, stem + " " + n + ".mp4");
                var j = jobs[key] = job = new Job { Output = output };
                new Thread(() =>
                {
                    try
                    {
                        var about = inputs.Select(p => ClipConvert.About(exe, p)).ToArray();
                        var secs = about.Select(x => { var m = ClipConvert.duration.Match(x); return m.Success ? ClipConvert.Seconds(m) : 0; }).ToArray();
                        if (secs.Any(s => s <= 0)) throw new InvalidOperationException("one of the clips could not be read.");
                        Run(exe, JoinArgs(inputs, about.Select(ClipConvert.SoundTracks).ToArray(), secs, ClipConvert.Can("h264_nvenc"), output + ".part.mp4"), output, secs.Sum(), j);
                    }
                    catch (Exception e) { j.Error = "Could not join those clips: " + e.Message; }
                    j.Done = true;
                }) { IsBackground = true, Name = "clip join" }.Start();
            }
        }
        return job.Done && job.Error == null ? J.O("done", true, "name", Path.GetFileName(job.Output), "mb", Math.Round(new FileInfo(job.Output).Length / 1048576.0, 1)) : J.O("progress", Math.Round(job.Progress, 3));
    }

    // Kilobits a second for the picture, and the sound, that keep so many seconds within 10 MB, less a little for the container.
    internal static int FitRate(double seconds, out int sound)
    {
        double all = DiscordMb * 0.9 * 8192 / seconds;
        sound = all < 350 ? 48 : 96;
        if (all - sound < 120) throw new InvalidOperationException("It is too long to fit under " + DiscordMb + " MB. Trim it first, to 7 minutes at most.");
        return (int)(all - sound);
    }

    static void Encode(string exe, string input, string output, double from, double to, bool fit, bool tall, Job job)
    {
        var part = output + ".part.mp4";
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(output));
            double total = to > 0 ? to - from : 0;
            // A look at the clip first: how long it is, and which sound tracks to keep (see ClipConvert.SoundTracks).
            var about = ClipConvert.About(exe, input);
            if (total <= 0) { var m = ClipConvert.duration.Match(about); if (m.Success) total = ClipConvert.Seconds(m) - from; }
            if (fit && total <= 0) throw new InvalidOperationException("Could not read how long the clip is.");
            var tracks = ClipConvert.SoundTracks(about);
            bool nv = ClipConvert.Can("h264_nvenc");
            string video; int sound = 96;
            if (fit)
            {
                int kbps = FitRate(total, out sound), high = kbps < 500 ? 360 : kbps < 1500 ? 480 : kbps < 3500 ? 720 : 1080;
                video = Shape(tall, tall ? high * 16 / 9 / 2 * 2 : high) + (kbps < 500 ? "-r 30 " : "") + (nv ? "-c:v h264_nvenc -preset p5 -rc cbr" : "-c:v libx264 -preset veryfast") + " -b:v " + kbps + "k -maxrate " + kbps + "k -bufsize " + kbps + "k";
            }
            else video = Shape(tall, 0) + (nv ? "-c:v h264_nvenc -preset p5 -rc vbr -cq 20 -b:v 0" : "-c:v libx264 -preset veryfast -crf 19");
            // One sound track, game and chat mixed, so every player (and Discord) hears it.
            var audio = ClipConvert.SoundArgs(tracks, fit ? "-c:a aac -b:a " + sound + "k -ac 2" : "-c:a aac -b:a 192k -ac 2");
            var args = "-hide_banner -nostdin -y -ss " + from.ToString(System.Globalization.CultureInfo.InvariantCulture) + " -i \"" + input + "\""
                + (to > 0 ? " -t " + (to - from).ToString(System.Globalization.CultureInfo.InvariantCulture) : "")
                + " -map 0:v:0 " + audio + " " + video + " -movflags +faststart \"" + part + "\"";
            Run(exe, args, output, total, job);
            if (fit && new FileInfo(output).Length > DiscordMb * 1048576) { File.Delete(output); throw new InvalidOperationException("It came out over " + DiscordMb + " MB. Trim it first."); }
            if (output.StartsWith(ClipConvert.Cache + "\\", StringComparison.OrdinalIgnoreCase)) ClipConvert.Tidy();
        }
        catch (Exception e) { job.Error = "Could not make that copy: " + e.Message; }
        job.Done = true;
    }

    // Runs ffmpeg into output's ".part.mp4", then puts it in place. total: how many seconds the result will be.
    static void Run(string exe, string args, string output, double total, Job job)
    {
        var part = output + ".part.mp4"; string tail = "";
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
            {
                try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { } // a game may be running
                string line;
                while ((line = p.StandardError.ReadLine()) != null)
                {
                    tail = line;
                    var r = ClipConvert.reached.Match(line);
                    if (r.Success && total > 0) job.Progress = Math.Min(0.99, ClipConvert.Seconds(r) / total);
                }
                p.WaitForExit();
                if (p.ExitCode != 0) throw new InvalidOperationException("ffmpeg stopped (" + p.ExitCode + "): " + tail);
            }
            if (File.Exists(output)) File.Delete(output);
            File.Move(part, output);
            Captures.Forget(); // it belongs in the list now
            job.Progress = 1;
            Log.Write("clips: made " + Path.GetFileName(output) + " (" + Math.Round(new FileInfo(output).Length / 1048576.0, 1) + " MB)");
        }
        catch (Exception) { try { File.Delete(part); } catch (Exception) { } throw; }
    }
}

// ---------- Posting a clip straight to a Discord channel ----------
// Through a webhook the person makes in their own server and copies: its address is a key (anyone who has it can post), so it
// is kept with the sign-ins (Store.SetSecret) and never sent to the panel, logged or put in a layout. Every post is a tap, and
// can be taken back with the same webhook.
static class ClipPost
{
    class Job { public string Error, Message; public long Sent, Size; public bool Done; public DateTime At = DateTime.UtcNow; }
    static readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();
    static readonly object gate = new object();
    const string Kept = "clipPlaces";
    internal static System.Text.RegularExpressions.Regex Good = new System.Text.RegularExpressions.Regex(@"^https://(?:(?:ptb|canary)\.)?discord(?:app)?\.com/api/(?:v\d+/)?webhooks/\d{5,25}/[\w-]{20,120}$");
    internal static Func<string> Clipboard = () =>
    {
        string text = null;
        var th = new Thread(() => { try { text = System.Windows.Forms.Clipboard.GetText(); } catch (Exception) { } });
        th.SetApartmentState(ApartmentState.STA); th.Start(); th.Join(5000);
        return text;
    };

    static object[] All() { try { return J.A(J.Parse(Store.Secret(Kept)), "places"); } catch (Exception) { return new object[0]; } }
    static void Save(IEnumerable<object> places) { Store.SetSecret(Kept, J.Text(J.O("places", places.ToArray()))); }

    // Names only: the addresses stay here.
    public static object Places() { return All().Select(p => (object)J.O("id", J.S(p, "id"), "name", J.S(p, "name"))).ToArray(); }

    // Takes the address from the clipboard, on a tap, and asks Discord for the webhook's name, which also shows that it works.
    public static object Add()
    {
        lock (gate)
        {
            var url = (Clipboard() ?? "").Trim();
            if (!Good.IsMatch(url)) throw new InvalidOperationException("There is no Discord webhook address on the clipboard. Copy it in Discord first, then tap this again.");
            var had = All().FirstOrDefault(p => J.S(p, "url") == url);
            if (had != null) return J.O("id", J.S(had, "id"), "name", J.S(had, "name"));
            string name;
            try { name = J.S(J.Parse(Send("GET", url, null, null, null)), "name").Trim(); }
            catch (WebException e) { throw new InvalidOperationException(Why(e)); }
            if (name == "") name = "Discord";
            if (name.Length > 60) name = name.Substring(0, 60);
            var id = Guid.NewGuid().ToString("N").Substring(0, 12);
            Save(All().Concat(new object[] { J.O("id", id, "name", name, "url", url) }));
            return J.O("id", id, "name", name);
        }
    }

    public static void Remove(string id) { lock (gate) Save(All().Where(p => J.S(p, "id") != id)); }

    static string Address(string id)
    {
        var p = All().FirstOrDefault(x => J.S(x, "id") == id);
        if (p == null) throw new InvalidOperationException("That place is no longer set up.");
        return J.S(p, "url");
    }

    // go: the panel's own mark for this one post, so asking how far it is never posts twice.
    // { progress, what: "making" | "sending" }, then { done, message, mb }.
    public static object Post(string id, string go, string path, double from, double to, bool fit, bool tall)
    {
        var url = Address(id);
        if (string.IsNullOrEmpty(go)) throw new ArgumentException("Nothing to post.");
        Job job;
        lock (gate) jobs.TryGetValue(go, out job);
        if (job == null)
        {
            var made = ClipEdit.Make("post", path, from, to, fit, tall);
            if (!J.B(made, "done")) return J.O("progress", J.N(made, "progress"), "what", "making");
            var file = J.S(made, "path");
            lock (gate)
            {
                if (!jobs.TryGetValue(go, out job))
                {
                    foreach (var old in jobs.Where(x => x.Value.Done && (DateTime.UtcNow - x.Value.At).TotalHours > 1).Select(x => x.Key).ToArray()) jobs.Remove(old);
                    var j = jobs[go] = job = new Job { Size = new FileInfo(file).Length };
                    new Thread(() =>
                    {
                        try { j.Message = J.S(J.Parse(Send("POST", url + "?wait=true", file, n => j.Sent = n, "clip" + Path.GetExtension(file).ToLowerInvariant())), "id"); Log.Write("clips: posted one to Discord"); }
                        catch (WebException e) { j.Error = Why(e); }
                        catch (Exception e) { j.Error = "The clip could not be sent: " + e.Message; }
                        j.Done = true;
                    }) { IsBackground = true, Name = "clip post" }.Start();
                }
            }
        }
        if (job.Error != null) throw new InvalidOperationException(job.Error);
        if (job.Done) return J.O("done", true, "message", job.Message, "mb", Math.Round(job.Size / 1048576.0, 1));
        return J.O("progress", job.Size == 0 ? 0 : Math.Round(Math.Min(0.99, job.Sent / (double)job.Size), 3), "what", "sending");
    }

    public static void Unpost(string id, string message)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(message ?? "", @"^\d{5,25}$")) throw new ArgumentException("That post is not known.");
        try { Send("DELETE", Address(id) + "/messages/" + message, null, null, null); }
        catch (WebException e) { throw new InvalidOperationException(Why(e)); }
    }

    // In plain words, and never with the address in it.
    static string Why(WebException e)
    {
        var res = e.Response as HttpWebResponse;
        var code = res == null ? 0 : (int)res.StatusCode;
        if (res != null) res.Close();
        return code == 401 || code == 403 || code == 404 ? "Discord does not know that webhook any more. Remove it here, and add a new one."
            : code == 413 ? "Discord does not take a file this big in that server."
            : code == 429 ? "Discord asks to wait a moment before posting again."
            : code == 400 ? "Discord did not take that clip."
            : code >= 500 ? "Discord is having trouble. Try again in a while."
            : "Discord could not be reached. Check the internet connection.";
    }

    static string Send(string method, string url, string file, Action<long> sent, string name)
    {
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Method = method; r.UserAgent = "TileDock/1.0"; r.AllowAutoRedirect = false; // the key goes to Discord and nowhere else
        r.Timeout = file == null ? 10000 : 60000; r.ReadWriteTimeout = 60000;
        r.Proxy = r.RequestUri.IsLoopback ? null : r.Proxy;
        if (file != null)
        {
            var edge = "----clip" + Guid.NewGuid().ToString("N");
            // No one can be mentioned by it, whatever the file is called.
            var head = System.Text.Encoding.UTF8.GetBytes("--" + edge + "\r\nContent-Disposition: form-data; name=\"payload_json\"\r\nContent-Type: application/json\r\n\r\n{\"allowed_mentions\":{\"parse\":[]}}\r\n--"
                + edge + "\r\nContent-Disposition: form-data; name=\"files[0]\"; filename=\"" + name + "\"\r\nContent-Type: application/octet-stream\r\n\r\n");
            var foot = System.Text.Encoding.ASCII.GetBytes("\r\n--" + edge + "--\r\n");
            using (var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                r.ContentType = "multipart/form-data; boundary=" + edge;
                r.ContentLength = head.Length + f.Length + foot.Length; r.AllowWriteStreamBuffering = false; // straight from the disk, however big
                using (var s = r.GetRequestStream())
                {
                    s.Write(head, 0, head.Length);
                    var buffer = new byte[128 * 1024]; int n; long all = 0;
                    while ((n = f.Read(buffer, 0, buffer.Length)) > 0) { s.Write(buffer, 0, n); all += n; sent(all); }
                    s.Write(foot, 0, foot.Length);
                }
            }
        }
        using (var res = (HttpWebResponse)r.GetResponse())
        using (var reader = new StreamReader(res.GetResponseStream(), System.Text.Encoding.UTF8)) return reader.ReadToEnd();
    }
}

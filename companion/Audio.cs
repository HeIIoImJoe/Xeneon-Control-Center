using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Windows.Media;
using Windows.Media.Control;
using Windows.Storage.Streams;

// ---------- Windows Core Audio interfaces (method order matters) ----------

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
[ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")] class PolicyConfigClient { }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator
{
    void EnumAudioEndpoints(int flow, int mask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
    void GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection { void GetCount(out int count); void Item(int index, out IMMDevice device); }

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice
{
    void Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object o);
    void OpenPropertyStore(int access, out IPropertyStore store);
    void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}

[StructLayout(LayoutKind.Sequential)] struct PropertyKey { public Guid Id; public int Pid; }
[StructLayout(LayoutKind.Explicit, Size = 24)] struct PropVariant { [FieldOffset(0)] public ushort Type; [FieldOffset(8)] public IntPtr Pointer; }

[ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore { void GetCount(out int count); void GetAt(int i, out PropertyKey key); void GetValue(ref PropertyKey key, out PropVariant value); }

[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume
{
    void A(); void B(); void C(); void D();
    void SetMasterVolumeLevelScalar(float level, ref Guid context);
    void E();
    void GetMasterVolumeLevelScalar(out float level);
    void F(); void G(); void H(); void I();
    void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 { void A(); void B(); void GetSessionEnumerator(out IAudioSessionEnumerator sessions); }

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator { void GetCount(out int count); void GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object session); }

[ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2
{
    void GetState(out int state);
    void B(); void C(); void D(); void E(); void F(); void G(); void H(); void I();
    [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    void K();
    [PreserveSig] int GetProcessId(out int pid);
    [PreserveSig] int IsSystemSoundsSession();
}

[ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISimpleAudioVolume
{
    void SetMasterVolume(float level, ref Guid context);
    void GetMasterVolume(out float level);
    void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

// How loud a device or an app is right now, 0 to 1.
[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioMeterInformation { void GetPeakValue(out float peak); }

[ComImport, Guid("f8679f50-850a-41cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPolicyConfig
{
    void A(); void B(); void C(); void D(); void E(); void F(); void G(); void H(); void I(); void J();
    void SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string id, int role);
}

// ---------- Speakers, microphone and the per-app mixer ----------

class AudioService : Service
{
    const int Render = 0, Capture = 1, Active = 1;
    static Guid none = Guid.Empty;
    readonly Dictionary<string, string> paths = new Dictionary<string, string>(); // app -> exe, for icons

    public AudioService() : base("audio", 1000)
    {
        Levels = PlayerLevels;
        lock (duckGate) { DuckRead(); if (ducksOver && ducks.Count > 0) DuckWatch(); } // still something to put back from before this app started again
    }
    public override bool OnlyAsks(string action) { return action == "meters" || action == "devices" || action == "icon"; }

    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVariant v);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);

    static IMMDeviceEnumerator devices;
    static IMMDeviceEnumerator Devices() { return devices ?? (devices = (IMMDeviceEnumerator)new MMDeviceEnumerator()); }
    static T Open<T>(IMMDevice d) { var iid = typeof(T).GUID; object o; d.Activate(ref iid, 23, IntPtr.Zero, out o); return (T)o; }

    static string NameOf(IMMDevice d)
    {
        IPropertyStore store; d.OpenPropertyStore(0, out store);
        var key = new PropertyKey { Id = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), Pid = 14 };
        PropVariant v; store.GetValue(ref key, out v);
        try { return v.Type == 31 ? Marshal.PtrToStringUni(v.Pointer) : "Unknown"; }
        finally { PropVariantClear(ref v); }
    }

    static List<IMMDevice> All(int flow)
    {
        IMMDeviceCollection c; Devices().EnumAudioEndpoints(flow, Active, out c);
        int n; c.GetCount(out n);
        var list = new List<IMMDevice>();
        for (int i = 0; i < n; i++) { IMMDevice d; c.Item(i, out d); list.Add(d); }
        return list;
    }

    static IMMDevice Default(int flow) { IMMDevice d; return Devices().GetDefaultAudioEndpoint(flow, 1, out d) == 0 ? d : null; }

    // Silences some processes' sound on every output while they are recorded (Wallpapers' "Record from Wallpaper
    // Engine"): each session's mute as it was goes into 'was' (the first sighting wins), and restore=true puts exactly
    // that back. Only the sessions of those processes are touched, and only for the recording.
    public static void Hush(ICollection<int> pids, Dictionary<string, bool> was, bool restore)
    {
        var none = Guid.Empty;
        var devices = All(Render);
        for (int d = 0; d < devices.Count; d++)
        {
            IAudioSessionEnumerator sessions; Open<IAudioSessionManager2>(devices[d]).GetSessionEnumerator(out sessions);
            string device; devices[d].GetId(out device); // not its place in the list, which changes when something is plugged in
            int n; sessions.GetCount(out n);
            for (int i = 0; i < n; i++)
            {
                object o; sessions.GetSession(i, out o);
                int pid;
                if (((IAudioSessionControl2)o).GetProcessId(out pid) < 0 || !pids.Contains(pid)) continue;
                var v = (ISimpleAudioVolume)o;
                var key = device + "|" + pid;
                bool before;
                if (restore) { if (was.TryGetValue(key, out before)) v.SetMute(before, ref none); continue; }
                if (!was.ContainsKey(key)) { v.GetMute(out before); was[key] = before; }
                v.SetMute(true, ref none);
            }
        }
    }

    static object Endpoint(int flow)
    {
        var d = Default(flow);
        if (d == null) return null;
        string id; d.GetId(out id);
        var v = Open<IAudioEndpointVolume>(d);
        float level; v.GetMasterVolumeLevelScalar(out level);
        bool muted; v.GetMute(out muted);
        return J.O("id", id, "name", NameOf(d), "volume", Math.Round(level * 100), "muted", muted);
    }

    static double Peak(int flow)
    {
        var d = Default(flow);
        if (d == null) return 0;
        float p; Open<IAudioMeterInformation>(d).GetPeakValue(out p);
        return Math.Round(p, 3);
    }

    string AppOf(int pid)
    {
        var h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return null;
        try
        {
            var b = new StringBuilder(1024); int size = b.Capacity;
            if (!QueryFullProcessImageName(h, 0, b, ref size)) return null;
            var path = b.ToString();
            var app = Path.GetFileNameWithoutExtension(path);
            lock (paths) paths[app] = path;
            return app;
        }
        finally { CloseHandle(h); }
    }

    // The apps with a live session on any microphone, Sonar's virtual one included. Their names come from Windows' name for
    // the session ("...|\Device\...\Discord.exe%b{...}"), so no process is opened: a game may be one of them.
    internal static List<string> Listening()
    {
        var found = new List<string>();
        foreach (var d in All(Capture))
        {
            IAudioSessionEnumerator sessions; Open<IAudioSessionManager2>(d).GetSessionEnumerator(out sessions);
            int n; sessions.GetCount(out n);
            for (int i = 0; i < n; i++)
            {
                object o; sessions.GetSession(i, out o);
                var c = (IAudioSessionControl2)o;
                int state; string id;
                c.GetState(out state);
                if (state != 1 || c.GetSessionIdentifier(out id) < 0) continue; // 1: sound is running now
                var app = AppIn(id);
                if (app != "") found.Add(app);
            }
        }
        return found;
    }
    internal static string AppIn(string session)
    {
        var path = (session ?? "").Split('|').Last();
        int end = path.IndexOf("%b", StringComparison.Ordinal);
        if (end >= 0) path = path.Substring(0, end);
        path = path.Substring(path.LastIndexOf('\\') + 1);
        return path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? path.Substring(0, path.Length - 4) : "";
    }

    // Sonar splits apps over several virtual devices, so look at every output.
    // sounds: Windows' own beeps and chimes, one session on each device.
    void EachSession(Action<string, ISimpleAudioVolume, int> visit, Action<ISimpleAudioVolume> sounds = null)
    {
        foreach (var d in All(Render))
        {
            IAudioSessionEnumerator sessions; Open<IAudioSessionManager2>(d).GetSessionEnumerator(out sessions);
            int n; sessions.GetCount(out n);
            for (int i = 0; i < n; i++)
            {
                object o; sessions.GetSession(i, out o);
                var c = (IAudioSessionControl2)o;
                int pid, state;
                if (sounds != null && c.IsSystemSoundsSession() == 0) sounds((ISimpleAudioVolume)o);
                if (c.IsSystemSoundsSession() == 0 || c.GetProcessId(out pid) < 0 || pid == 0) continue;
                c.GetState(out state);
                if (state == 2) continue;
                var app = AppOf(pid);
                // Windows' and Sonar's own audio plumbing is not an app to mix.
                if (app != null && app != "audiodg" && !app.StartsWith("SteelSeries")) visit(app, (ISimpleAudioVolume)o, state);
            }
        }
    }

    // Levels for a mixer on screen, asked for about eight times a second. Finding every device's sessions each time
    // cost about 16 ms of processor time an ask, so the meters found are kept for two seconds and only read in between.
    readonly object meterGate = new object();
    List<KeyValuePair<string, IAudioMeterInformation>> sessionMeters;
    IAudioMeterInformation outMeter, inMeter;
    DateTime metersAt;
    object Meters()
    {
        lock (meterGate)
        {
            for (int attempt = 0; ; attempt++)
            {
                if (sessionMeters == null || (DateTime.UtcNow - metersAt).TotalSeconds > 2)
                {
                    var found = new List<KeyValuePair<string, IAudioMeterInformation>>();
                    EachSession((app, v, s) => found.Add(new KeyValuePair<string, IAudioMeterInformation>(app, (IAudioMeterInformation)v)));
                    var o = Default(Render); var i = Default(Capture);
                    outMeter = o == null ? null : Open<IAudioMeterInformation>(o);
                    inMeter = i == null ? null : Open<IAudioMeterInformation>(i);
                    sessionMeters = found;
                    metersAt = DateTime.UtcNow;
                }
                try
                {
                    var peaks = new Dictionary<string, object>();
                    foreach (var m in sessionMeters)
                    {
                        float p; m.Value.GetPeakValue(out p);
                        object seen;
                        if (!peaks.TryGetValue(m.Key, out seen) || (double)seen < p) peaks[m.Key] = Math.Round(p, 3);
                    }
                    return J.O("out", PeakOf(outMeter), "in", PeakOf(inMeter), "apps", peaks);
                }
                catch (COMException) { sessionMeters = null; if (attempt > 0) throw; } // a device went away: find them again
            }
        }
    }
    static double PeakOf(IAudioMeterInformation m) { if (m == null) return 0; float p; m.GetPeakValue(out p); return Math.Round(p, 3); }

    // An exe's description, read from the file once rather than every second for every app playing sound.
    readonly Dictionary<string, string> friendly = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase); // exe -> name
    string Friendly(string app)
    {
        string path, name;
        lock (paths) if (!paths.TryGetValue(app, out path)) return app;
        lock (friendly) if (friendly.TryGetValue(path, out name)) return name;
        try { var t = FileVersionInfo.GetVersionInfo(path).FileDescription; name = string.IsNullOrWhiteSpace(t) ? app : t; }
        catch (IOException) { return app; }
        lock (friendly) { if (friendly.Count > 500) friendly.Clear(); friendly[path] = name; }
        return name;
    }

    // Saved mixes: the speakers' level and every app's, brought back with one tap. Kept in data\\mixes.json.
    static readonly string mixFile = Path.Combine(Store.Dir, "mixes.json");
    readonly object mixGate = new object();
    List<object> mixes;
    List<object> Mixes()
    {
        if (mixes == null)
            try { mixes = File.Exists(mixFile) ? ((object[])J.Parse(File.ReadAllText(mixFile))).ToList() : new List<object>(); }
            catch (Exception e)
            {
                Log.Write("mixes.json could not be read: " + e.Message);
                try { File.Copy(mixFile, mixFile + ".broken", true); } catch (Exception x) { Log.Write("mixes.json could not be kept aside: " + x.Message); }
                mixes = new List<object>();
            }
        return mixes;
    }
    void KeepMixes() { Store.WriteWhole(mixFile, Encoding.UTF8.GetBytes(J.Text(mixes.ToArray()))); }
    object[] MixNames() { lock (mixGate) return Mixes().Select(m => (object)J.S(m, "name")).ToArray(); }

    // Turned down for a call, and back after it: only the music and video players that are running, and never one that is
    // itself in the call. What was turned down is kept here (ducked.json), once for every panel and through a restart. Windows
    // remembers an app's level while it is closed, so one that was closed during the call is put back when it next plays.
    static readonly string[] players = { "spotify", "msedge", "chrome", "firefox", "brave", "opera", "youtube", "ytmdesktop", "applemusic", "itunes", "tidal", "deezer", "vlc", "microsoft.media.player", "foobar", "plex", "musicbee", "amazon music", "wmplayer" };
    internal static bool IsPlayer(string app) { return players.Any(p => app.StartsWith(p, StringComparison.OrdinalIgnoreCase)); }
    static readonly string duckFile = Path.Combine(Store.Dir, "ducked.json"); // { over: the call has ended, apps: [{ id, was, to }] }, levels 0 to 100
    readonly object duckGate = new object();
    readonly Dictionary<string, object> ducks = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
    bool ducksOver;
    System.Threading.Timer duckTimer; // only while an app that was closed still has to be put back
    internal int DuckEvery = 15000;
    // Every player's sound now, as app and level; what it gives back, if anything, is the new level. Tests give their own.
    internal Action<Func<string, double, double?>> Levels;
    internal Func<string, bool> AppRuns = app => { var all = System.Diagnostics.Process.GetProcessesByName(app); foreach (var p in all) p.Dispose(); return all.Length > 0; };

    void PlayerLevels(Func<string, double, double?> visit)
    {
        EachSession((app, v, s) =>
        {
            if (!IsPlayer(app)) return;
            float now; v.GetMasterVolume(out now);
            var to = visit(app, now * 100);
            if (to != null) v.SetMasterVolume((float)Math.Max(0, Math.Min(1, to.Value / 100)), ref none);
        });
    }

    void DuckRead()
    {
        try
        {
            var kept = J.Parse(File.Exists(duckFile) ? File.ReadAllText(duckFile) : "{}");
            ducksOver = J.B(kept, "over");
            foreach (var x in J.A(kept, "apps")) if (J.S(x, "id") != "") ducks[J.S(x, "id")] = x;
        }
        catch (Exception e) { Log.Write("ducked.json: unreadable: " + e.Message); }
    }
    void DuckKeep()
    {
        try
        {
            if (ducks.Count == 0) File.Delete(duckFile);
            else Store.WriteWhole(duckFile, Encoding.UTF8.GetBytes(J.Text(J.O("over", ducksOver, "apps", ducks.Values.ToArray()))));
        }
        catch (Exception e) { Log.Write("ducked.json: " + e.Message); }
    }

    object[] Duck(double share, ICollection<string> busy)
    {
        lock (duckGate)
        {
            if (duckTimer != null) { duckTimer.Dispose(); duckTimer = null; }
            var to = new Dictionary<string, double?>(StringComparer.OrdinalIgnoreCase); // each app once: its sessions all get the same level
            var found = new List<KeyValuePair<string, double>>();
            Levels((app, now) => { found.Add(new KeyValuePair<string, double>(app, now)); return null; });
            foreach (var f in found)
            {
                if (to.ContainsKey(f.Key) || busy.Contains(f.Key, StringComparer.OrdinalIgnoreCase)) continue;
                object had;
                // Turned down already, by another panel or before it was closed, or moved by hand in this call: left as it is
                if (ducks.TryGetValue(f.Key, out had) && (!ducksOver || Math.Abs(f.Value - J.N(had, "to")) <= 2)) { to[f.Key] = null; continue; }
                to[f.Key] = Math.Round(f.Value * share);
                ducks[f.Key] = J.O("id", f.Key, "was", Math.Round(f.Value), "to", to[f.Key].Value);
            }
            ducksOver = false;
            DuckKeep(); // before anything is turned down, so this app stopping half-way loses nothing
            Levels((app, now) => { double? level; return to.TryGetValue(app, out level) ? level : null; });
            return ducks.Values.ToArray();
        }
    }

    // The call is over: back up, those that are running. One that is not is looked for until it plays again.
    void Unduck()
    {
        lock (duckGate)
        {
            if (duckTimer != null) { duckTimer.Dispose(); duckTimer = null; }
            if (ducks.Count == 0) return;
            ducksOver = true;
            DuckKeep();
            DuckBack();
        }
    }
    void DuckBack()
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Levels((app, now) =>
        {
            object x;
            if (!ducks.TryGetValue(app, out x)) return null;
            seen.Add(app);
            return Math.Abs(now - J.N(x, "to")) <= 2 ? J.N(x, "was") : (double?)null; // moved by hand meanwhile: left there
        });
        foreach (var app in seen) ducks.Remove(app);
        if (seen.Count > 0) DuckKeep();
        if (ducks.Count > 0) DuckWatch();
    }
    void DuckWatch()
    {
        if (duckTimer != null) duckTimer.Dispose();
        System.Threading.Timer mine = null;
        mine = duckTimer = new System.Threading.Timer(_ =>
        {
            lock (duckGate)
            {
                if (duckTimer != mine || !ducksOver) return;
                try { if (ducks.Keys.Any(AppRuns)) DuckBack(); else DuckWatch(); }
                catch (Exception e) { Log.Write("putting the sound back: " + e.Message); DuckWatch(); }
            }
        }, null, DuckEvery, System.Threading.Timeout.Infinite);
    }

    void SaveMix(string name, bool speakers = false)
    {
        name = name.Trim();
        if (name == "" || name.Length > 30) throw new ArgumentException("Give the mix a name of up to 30 letters.");
        var now = Read();
        var mix = J.O("name", name, "out", J.Get(now, "out.volume"), "apps",
            J.A(now, "apps").Select(x => J.O("id", J.S(x, "id"), "volume", J.N(x, "volume"), "muted", J.B(x, "muted"))).ToArray());
        if (speakers && J.S(now, "out.id") != "") mix["device"] = J.S(now, "out.id");
        lock (mixGate)
        {
            int at = Mixes().FindIndex(m => J.S(m, "name") == name);
            if (at >= 0) mixes[at] = mix;
            else if (mixes.Count >= 8) throw new InvalidOperationException("Eight mixes are saved already. Remove one first.");
            else mixes.Add(mix);
            KeepMixes();
        }
    }

    // Apps that are not running, or were not when it was saved, are left as they are.
    void UseMix(string name)
    {
        object mix;
        lock (mixGate) mix = Mixes().FirstOrDefault(m => J.S(m, "name") == name);
        if (mix == null) throw new ArgumentException("That mix is no longer saved.");
        // A mix saved with its speakers brings them back first, if they are plugged in; calls keep their own.
        var device = J.S(mix, "device");
        if (device != "" && All(Render).Any(d => { string id; d.GetId(out id); return id == device; })) Do("setDefault", J.O("id", device, "use", "sound"));
        var levels = J.A(mix, "apps").ToDictionary(x => J.S(x, "id"));
        EachSession((app, v, s) =>
        {
            object x;
            if (!levels.TryGetValue(app, out x)) return;
            v.SetMasterVolume((float)(J.N(x, "volume") / 100), ref none);
            v.SetMute(J.B(x, "muted"), ref none);
        });
        var speakers = Default(Render);
        if (speakers != null && J.Get(mix, "out") != null) Open<IAudioEndpointVolume>(speakers).SetMasterVolumeLevelScalar((float)(J.N(mix, "out") / 100), ref none);
    }

    // The apps that were muted before "Hear one app", so undoing it leaves those alone. Null: it is not in use.
    readonly object onlyGate = new object();
    HashSet<string> mutedBefore;
    internal static bool OnlyMutes(string app, string only, ICollection<string> before)
    {
        return only != "" ? app != only : before != null && before.Contains(app);
    }

    // The saved mix the sound is at now: the speakers and every app of it that is running. "" for none.
    internal static string MixOn(IEnumerable<object> mixes, object volume, IDictionary<string, object> apps)
    {
        Func<object, object, bool> same = (x, y) => Math.Abs(Convert.ToDouble(x) - Convert.ToDouble(y)) <= 1;
        foreach (var m in mixes)
        {
            var was = J.Get(m, "out");
            if (was != null && (volume == null || !same(was, volume))) continue;
            var here = J.A(m, "apps").Where(x => apps.ContainsKey(J.S(x, "id"))).ToList();
            if (here.Count == 0 && was == null) continue;
            if (here.All(x => { var now = apps[J.S(x, "id")]; return same(J.N(x, "volume"), J.N(now, "volume")) && J.B(x, "muted") == J.B(now, "muted"); })) return J.S(m, "name");
        }
        return "";
    }

    protected override object Read()
    {
        var apps = new SortedDictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        object chimes = null;
        EachSession((app, v, state) =>
        {
            float level; v.GetMasterVolume(out level);
            bool muted; v.GetMute(out muted);
            object seen;
            if (apps.TryGetValue(app, out seen) && J.B(seen, "playing")) return;
            apps[app] = J.O("id", app, "name", Friendly(app), "volume", Math.Round(level * 100), "muted", muted, "playing", state == 1);
        }, v =>
        {
            float level; v.GetMasterVolume(out level);
            bool muted; v.GetMute(out muted);
            if (chimes == null) chimes = J.O("volume", Math.Round(level * 100), "muted", muted);
        });
        var speakers = Endpoint(Render);
        string mixOn; lock (mixGate) mixOn = MixOn(Mixes(), J.Get(speakers, "volume"), apps);
        return J.O("out", speakers, "in", Endpoint(Capture), "apps", apps.Values.ToArray(), "sounds", chimes, "mixes", MixNames(), "mixOn", mixOn, "only", mutedBefore != null);
    }

    public override object Do(string action, object a)
    {
        int flow = J.S(a, "flow") == "in" ? Capture : Render;
        float level = (float)Math.Max(0, Math.Min(1, J.N(a, "value") / 100));
        switch (action)
        {
            case "volume": Open<IAudioEndpointVolume>(Default(flow)).SetMasterVolumeLevelScalar(level, ref none); return null;
            case "mute": Open<IAudioEndpointVolume>(Default(flow)).SetMute(J.B(a, "value"), ref none); return null;
            case "appVolume": EachSession((app, v, s) => { if (app == J.S(a, "app")) v.SetMasterVolume(level, ref none); }); return null;
            case "sounds": EachSession((app, v, s) => { }, v => v.SetMasterVolume(level, ref none)); return null;
            case "soundsMute": EachSession((app, v, s) => { }, v => v.SetMute(J.B(a, "value"), ref none)); return null;
            case "only": // every other app is muted; none given: back to how it was, or every app heard when none was picked
                var only = J.S(a, "app");
                lock (onlyGate)
                {
                    if (only != "" && mutedBefore == null)
                    {
                        var were = new HashSet<string>();
                        EachSession((app, v, s) => { bool m; v.GetMute(out m); if (m) were.Add(app); });
                        mutedBefore = were;
                    }
                    EachSession((app, v, s) => v.SetMute(OnlyMutes(app, only, mutedBefore), ref none));
                    if (only == "") mutedBefore = null;
                }
                return null;
            case "saveMix": SaveMix(J.S(a, "name"), J.B(a, "speakers")); return null;
            case "duck": return Duck(0.3, J.A(a, "busy").Select(x => Convert.ToString(x)).ToArray());
            case "unduck": Unduck(); return null;
            case "useMix": UseMix(J.S(a, "name")); lock (onlyGate) mutedBefore = null; return null;
            case "removeMix": lock (mixGate) { Mixes().RemoveAll(m => J.S(m, "name") == J.S(a, "name")); KeepMixes(); } return null;
            case "appMute":
                EachSession((app, v, s) => { if (app == J.S(a, "app")) v.SetMute(J.B(a, "value"), ref none); });
                lock (onlyGate) if (mutedBefore != null) { if (J.B(a, "value")) mutedBefore.Add(J.S(a, "app")); else mutedBefore.Remove(J.S(a, "app")); }
                return null;
            case "meters": // asked for several times a second by a mixer that shows levels
                return Meters();
            case "devices":
                IMMDevice forCalls; string callId = "";
                if (Devices().GetDefaultAudioEndpoint(flow, 2, out forCalls) == 0) forCalls.GetId(out callId);
                return All(flow).Select(d => { string id; d.GetId(out id); return J.O("id", id, "name", NameOf(d), "calls", id == callId); }).ToArray();
            case "setDefault":
                var policy = (IPolicyConfig)new PolicyConfigClient();
                // Windows keeps one device for sound (roles 0 and 1) and one for calls (2). Both, unless one is asked for.
                var use = J.S(a, "use");
                for (int role = 0; role < 3; role++) if (use == "" || (use == "calls") == (role == 2)) policy.SetDefaultEndpoint(J.S(a, "id"), role);
                return null;
            case "icon":
                string path;
                lock (paths) if (!paths.TryGetValue(J.S(a, "app"), out path)) return null;
                using (var icon = Icon.ExtractAssociatedIcon(path))
                using (var bitmap = icon.ToBitmap())
                using (var m = new MemoryStream()) { bitmap.Save(m, ImageFormat.Png); return "data:image/png;base64," + Convert.ToBase64String(m.ToArray()); }
        }
        return base.Do(action, a);
    }
}

// ---------- Whatever is playing in Windows ----------

// ---------- Which apps are listening to a microphone (the call light, and rules) ----------

// Windows' own list of the sound sessions on each microphone, read as the mixer reads the speakers'. No sound is opened
// or heard, and it is read only while a light, a rule or a tile asks for it.
// Some programs hold a microphone open all day only to pass it on (Sonar, NVIDIA Broadcast) or to be ready (OBS): they are
// named in "passing" and never count as somebody using it. An app that talks through Sonar has a session of its own.
class MicService : Service
{
    public MicService() : base("mic", 5000) { }
    static readonly string[] passers = { "SteelSeries", "NVIDIA", "nvbroadcast", "nvcontainer", "RTXVoice", "Voicemod", "VoiceMeeter", "voicemeeter", "obs64", "obs32", "audiodg", "svchost", "ArmouryCrate", "iCUE", "Corsair", "LogiVoice", "lghub", "TileDock", "Xeneon Control Center" };
    internal static bool PassesOn(string app) { return passers.Any(p => app.StartsWith(p, StringComparison.OrdinalIgnoreCase)); }
    readonly Dictionary<string, DateTime> since = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);

    protected override object Read() { return Describe(AudioService.Listening(), DateTime.UtcNow); }

    internal object Describe(IEnumerable<string> open, DateTime now)
    {
        var all = open.Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToArray();
        foreach (var gone in since.Keys.Where(k => !all.Contains(k, StringComparer.OrdinalIgnoreCase)).ToArray()) since.Remove(gone);
        foreach (var app in all) if (!since.ContainsKey(app)) since[app] = now;
        var using_ = all.Where(x => !PassesOn(x)).ToArray();
        return J.O("on", using_.Length > 0, "apps", using_.Select(x => (object)J.O("app", x, "since", (long)(since[x] - new DateTime(1970, 1, 1)).TotalMilliseconds)).ToArray(),
            "passing", all.Where(PassesOn).ToArray());
    }
}

class MediaService : Service
{
    GlobalSystemMediaTransportControlsSessionManager manager;
    string artKey = "", art = "";
    DateTime artSince;

    public MediaService() : this("media") { }
    protected MediaService(string name) : base(name, 1000) { }

    protected GlobalSystemMediaTransportControlsSessionManager Manager
    {
        get { return manager ?? (manager = Rt.Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync())); }
    }

    // The player picked on the panel, while it is open; otherwise the one Windows calls current.
    volatile string chosen = "";
    protected virtual GlobalSystemMediaTransportControlsSession Current()
    {
        if (chosen != "")
        {
            var mine = Manager.GetSessions().FirstOrDefault(s => s.SourceAppUserModelId == chosen);
            if (mine != null) return mine;
            chosen = "";
        }
        return Manager.GetCurrentSession();
    }

    static readonly Dictionary<string, string> players = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { "msedge", "Edge" }, { "308046B0AF4A39CB", "Firefox" }, { "chrome", "Chrome" }, { "spotify", "Spotify" }, { "vlc", "VLC" }, { "brave", "Brave" }, { "opera", "Opera" },
        { "ZuneMusic", "Media Player" }, { "youtube-music", "YouTube Music" }, { "ytmdesktop", "YouTube Music" }, { "AppleMusic", "Apple Music" }, { "TIDAL", "TIDAL" }, { "Deezer", "Deezer" } };
    // "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" and "chrome.exe" as people know them.
    internal static string PlayerName(string id)
    {
        foreach (var p in players) if (id.IndexOf(p.Key, StringComparison.OrdinalIgnoreCase) >= 0) return p.Value;
        var name = id.Split('!').Last().Split('\\').Last();
        name = System.Text.RegularExpressions.Regex.Replace(name, @"\.exe$", "", System.Text.RegularExpressions.RegexOptions.IgnoreCase).Split('_')[0].Split('.').Last();
        return name == "" || name == "App" ? "Player" : char.ToUpperInvariant(name[0]) + name.Substring(1);
    }

    protected override object Read()
    {
        var s = Current();
        if (s == null) return null;
        var o = Describe(s);
        var open = Manager.GetSessions().GroupBy(x => x.SourceAppUserModelId).Select(g => g.First()).ToList();
        o["player"] = s.SourceAppUserModelId;
        o["players"] = open.Select(x => J.O("id", x.SourceAppUserModelId, "name", PlayerName(x.SourceAppUserModelId),
            "playing", x.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)).ToArray();
        return o;
    }

    protected Dictionary<string, object> Describe(GlobalSystemMediaTransportControlsSession s)
    {
        var p = Rt.Wait(s.TryGetMediaPropertiesAsync());
        var info = s.GetPlaybackInfo();
        var time = s.GetTimelineProperties();
        bool playing = info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;

        // Artwork often arrives a moment after the title, so keep checking briefly.
        var key = p.Title + "|" + p.Artist;
        if (key != artKey) { artKey = key; artSince = DateTime.Now; art = ""; }
        if ((DateTime.Now - artSince).TotalSeconds < 4 && p.Thumbnail != null) art = ReadArt(p.Thumbnail);

        var position = time.Position.TotalSeconds;
        if (playing && time.LastUpdatedTime.Year > 2000) position += (DateTimeOffset.Now - time.LastUpdatedTime).TotalSeconds;
        var length = time.EndTime.TotalSeconds;
        return J.O("title", p.Title, "artist", p.Artist, "playing", playing, "position", Math.Min(position, length), "length", length,
            "art", art == "" ? "" : artKey.GetHashCode() + ":" + art.Length,
            "canShuffle", info.Controls.IsShuffleEnabled, "canRepeat", info.Controls.IsRepeatEnabled, "shuffle", info.IsShuffleActive == true, "repeat", info.AutoRepeatMode == null ? "none" : info.AutoRepeatMode.Value.ToString().ToLowerInvariant());
    }

    static string ReadArt(IRandomAccessStreamReference source)
    {
        using (var stream = Rt.Wait(source.OpenReadAsync()))
        using (var reader = new DataReader(stream.GetInputStreamAt(0)))
        {
            var size = (uint)stream.Size;
            Rt.Wait(reader.LoadAsync(size));
            var bytes = new byte[size];
            reader.ReadBytes(bytes);
            return "data:" + (string.IsNullOrEmpty(stream.ContentType) ? "image/png" : stream.ContentType.Split(',')[0]) + ";base64," + Convert.ToBase64String(bytes);
        }
    }

    public override object Do(string action, object a)
    {
        if (action == "art") return art;
        if (action == "choose") { chosen = J.S(a, "id"); return null; }
        var s = Current();
        if (s == null) throw new InvalidOperationException("Nothing is playing.");
        switch (action)
        {
            case "toggle": return Rt.Wait(s.TryTogglePlayPauseAsync());
            case "pause": return Rt.Wait(s.TryPauseAsync());
            case "play": return Rt.Wait(s.TryPlayAsync());
            case "next": return Rt.Wait(s.TrySkipNextAsync());
            case "previous": return Rt.Wait(s.TrySkipPreviousAsync());
            case "seek": return Rt.Wait(s.TryChangePlaybackPositionAsync(TimeSpan.FromSeconds(J.N(a, "value")).Ticks));
            case "shuffle": return Rt.Wait(s.TryChangeShuffleActiveAsync(!(s.GetPlaybackInfo().IsShuffleActive == true)));
            case "repeat": // off, then the whole list, then one song
                var mode = s.GetPlaybackInfo().AutoRepeatMode;
                var next = mode == MediaPlaybackAutoRepeatMode.None || mode == null ? MediaPlaybackAutoRepeatMode.List
                    : mode == MediaPlaybackAutoRepeatMode.List ? MediaPlaybackAutoRepeatMode.Track : MediaPlaybackAutoRepeatMode.None;
                return Rt.Wait(s.TryChangeAutoRepeatModeAsync(next));
        }
        return base.Do(action, a);
    }
}

// ---------- Spotify: the desktop app, through the same Windows media controls, so no sign-in is needed ----------

class SpotifyService : MediaService
{
    public SpotifyService() : base("spotify") { }

    protected override GlobalSystemMediaTransportControlsSession Current()
    {
        return Manager.GetSessions().FirstOrDefault(s => s.SourceAppUserModelId.IndexOf("Spotify", StringComparison.OrdinalIgnoreCase) >= 0);
    }

    static bool Running() { return Process.GetProcessesByName("Spotify").Length > 0; }

    protected override object Read()
    {
        var s = Current();
        if (s == null) return J.O("status", Running() ? "idle" : "closed");
        var o = Describe(s);
        o["status"] = "ready";
        return o;
    }

    public override object Do(string action, object a)
    {
        if (action == "open")
        {
            Process.Start(new ProcessStartInfo("spotify:") { UseShellExecute = true });
            return null;
        }
        if (action != "art" && Current() == null)
            throw new InvalidOperationException(Running() ? "Play something in Spotify once, then it can be controlled from here." : "Spotify is closed.");
        return base.Do(action, a);
    }
}

// ---------- SteelSeries Sonar ----------

// GG keeps a list of its own parts and where each answers on this PC.
static class SteelSeries
{
    internal static readonly string PropsFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"SteelSeries\SteelSeries Engine 3\coreProps.json");
    internal static object App(string server, string name)
    {
        var file = PropsFile;
        if (!File.Exists(file)) throw new InvalidOperationException("SteelSeries GG is not installed.");
        return J.Get(J.Parse(Web.Send("GET", "https://" + J.S(J.Parse(File.ReadAllText(file)), server) + "/subApps")), "subApps." + name);
    }
}

class SonarService : Service
{
    static readonly string[] channels = { "master", "game", "chatRender", "media", "aux", "chatCapture" };
    string address;

    public SonarService() : base("sonar", 1000) { }
    public override bool OnlyAsks(string action) { return action == "balance" || action == "presets" || action == "presetsNow" || action == "outputs"; }

    string Call(string method, string path)
    {
        if (address == null)
        {
            address = J.S(SteelSeries.App("ggEncryptedAddress", "sonar"), "metadata.webServerAddress");
            if (address == "") { address = null; throw new InvalidOperationException("Sonar is not running."); }
        }
        try { return Web.Send(method, address + path); }
        catch (System.Net.WebException) { address = null; throw new InvalidOperationException("Sonar is not running."); } // it moves port on restart
    }

    bool Streamer() { return Call("GET", "/mode/").Contains("stream"); }

    protected override object Read()
    {
        bool streamer = Streamer();
        var v = J.Parse(Call("GET", "/volumeSettings/" + (streamer ? "streamer" : "classic")));
        var list = channels.Select(id =>
        {
            var node = J.Get(v, id == "master" ? "masters" : "devices." + id);
            var level = J.Get(node, streamer ? "stream.monitoring" : "classic");
            var stream = streamer ? J.Get(node, "stream.streaming") : null;
            return J.O("id", id, "volume", Math.Round(J.N(level, "volume") * 100), "muted", J.B(level, "muted"),
                "streamVolume", Math.Round(J.N(stream, "volume") * 100), "streamMuted", J.B(stream, "muted"));
        }).ToArray();
        return J.O("streamer", streamer, "channels", list);
    }

    public override object Do(string action, object a)
    {
        var id = J.S(a, "channel");
        if (id != "" && !channels.Contains(id)) throw new ArgumentException("Unknown Sonar channel.");
        var mix = J.S(a, "mix") == "streaming" ? "streaming" : "monitoring";
        switch (action)
        {
            case "volume":
                var level = J.Num(Math.Max(0, Math.Min(1, J.N(a, "value") / 100)));
                Call("PUT", Streamer() ? "/volumeSettings/streamer/" + mix + "/" + id + "/volume/" + level : "/volumeSettings/classic/" + id + "/Volume/" + level);
                return null;
            case "mute":
                var mute = J.B(a, "value") ? "true" : "false";
                Call("PUT", Streamer() ? "/volumeSettings/streamer/" + mix + "/" + id + "/isMuted/" + mute : "/volumeSettings/classic/" + id + "/Mute/" + mute);
                return null;
            case "mode": Call("PUT", "/mode/" + (J.B(a, "value") ? "stream" : "classic")); return null;
            // Game on one side, voices on the other: -100 to 100. SteelSeries keeps it under /v1, unlike the rest.
            case "balance":
                var mixNow = J.Parse(Call("GET", "/v1/chatMix"));
                return J.O("value", Math.Round(J.N(mixNow, "balance") * 100), "on", J.S(mixNow, "state") == "enabled");
            case "setBalance":
                Call("PUT", "/v1/chatMix?balance=" + J.Num(Math.Max(-1, Math.Min(1, J.N(a, "value") / 100)))); return null;
            case "presets":
                var chosen = new HashSet<string>(((object[])J.Parse(Call("GET", "/configs/selected"))).Select(x => J.S(x, "id")));
                return ((object[])J.Parse(Call("GET", "/configs"))).Where(x => J.S(x, "virtualAudioDevice") == id)
                    .OrderByDescending(x => chosen.Contains(J.S(x, "id"))).ThenByDescending(x => J.B(x, "isFavorite")).ThenBy(x => J.S(x, "name"))
                    .Select(x => J.O("id", J.S(x, "id"), "name", J.S(x, "name"), "active", chosen.Contains(J.S(x, "id")), "favorite", J.B(x, "isFavorite"))).ToArray();
            case "presetsNow": // the preset in use and the starred ones, for every channel at once
                var used = new HashSet<string>(((object[])J.Parse(Call("GET", "/configs/selected"))).Select(x => J.S(x, "id")));
                return ((object[])J.Parse(Call("GET", "/configs"))).Where(x => channels.Contains(J.S(x, "virtualAudioDevice")) && (used.Contains(J.S(x, "id")) || J.B(x, "isFavorite")))
                    .OrderBy(x => J.S(x, "name")).Select(x => J.O("channel", J.S(x, "virtualAudioDevice"), "id", J.S(x, "id"), "name", J.S(x, "name"), "active", used.Contains(J.S(x, "id")), "favorite", J.B(x, "isFavorite"))).ToArray();
            case "preset": Call("PUT", "/configs/" + Uri.EscapeDataString(J.S(a, "id")) + "/select"); return null;
            case "outputs":
                // In streamer mode everything you hear goes to one device, and the microphone has its own.
                bool live = Streamer();
                var routes = (object[])J.Parse(Call("GET", live ? "/streamRedirections" : "/classicRedirections"));
                var route = routes.FirstOrDefault(r => live ? J.S(r, "streamRedirectionId") == StreamRoute(id) : J.S(r, "id") == Route(id));
                return ((object[])J.Parse(Call("GET", "/audioDevices")))
                    .Where(d => J.S(d, "role") == "none" && J.S(d, "dataFlow") == (id == "chatCapture" ? "capture" : "render"))
                    .Select(d => J.O("id", J.S(d, "id"), "name", J.S(d, "friendlyName"), "active", J.S(d, "id") == J.S(route, "deviceId"))).ToArray();
            case "output":
                if (Streamer()) { Call("PUT", "/streamRedirections/" + StreamRoute(id) + "/deviceId/" + Uri.EscapeDataString(J.S(a, "id"))); return null; }
                foreach (var r in id == "master" ? new[] { "game", "chat", "media", "aux" } : new[] { Route(id) })
                    Call("PUT", "/ClassicRedirections/" + r + "/deviceId/" + Uri.EscapeDataString(J.S(a, "id")));
                return null;
        }
        return base.Do(action, a);
    }

    static string StreamRoute(string id) { return id == "chatCapture" ? "mic" : "monitoring"; }
    static string Route(string id) { return id == "chatRender" ? "chat" : id == "chatCapture" ? "mic" : id == "master" ? "game" : id; }
}

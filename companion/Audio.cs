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
    void B(); void C(); void D(); void E(); void F(); void G(); void H(); void I(); void J(); void K();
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

    public AudioService() : base("audio", 1000) { }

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
            int n; sessions.GetCount(out n);
            for (int i = 0; i < n; i++)
            {
                object o; sessions.GetSession(i, out o);
                int pid;
                if (((IAudioSessionControl2)o).GetProcessId(out pid) < 0 || !pids.Contains(pid)) continue;
                var v = (ISimpleAudioVolume)o;
                var key = d + "|" + pid;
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

    // Sonar splits apps over several virtual devices, so look at every output.
    void EachSession(Action<string, ISimpleAudioVolume, int> visit)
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

    protected override object Read()
    {
        var apps = new SortedDictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        EachSession((app, v, state) =>
        {
            float level; v.GetMasterVolume(out level);
            bool muted; v.GetMute(out muted);
            object seen;
            if (apps.TryGetValue(app, out seen) && J.B(seen, "playing")) return;
            apps[app] = J.O("id", app, "name", Friendly(app), "volume", Math.Round(level * 100), "muted", muted, "playing", state == 1);
        });
        return J.O("out", Endpoint(Render), "in", Endpoint(Capture), "apps", apps.Values.ToArray());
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
            case "appMute": EachSession((app, v, s) => { if (app == J.S(a, "app")) v.SetMute(J.B(a, "value"), ref none); }); return null;
            case "meters": // asked for several times a second by a mixer that shows levels
                return Meters();
            case "devices":
                return All(flow).Select(d => { string id; d.GetId(out id); return J.O("id", id, "name", NameOf(d)); }).ToArray();
            case "setDefault":
                var policy = (IPolicyConfig)new PolicyConfigClient();
                for (int role = 0; role < 3; role++) policy.SetDefaultEndpoint(J.S(a, "id"), role);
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

    protected virtual GlobalSystemMediaTransportControlsSession Current() { return Manager.GetCurrentSession(); }

    protected override object Read()
    {
        var s = Current();
        if (s == null) return null;
        return Describe(s);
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
            "shuffle", info.IsShuffleActive == true, "repeat", info.AutoRepeatMode == null ? "none" : info.AutoRepeatMode.Value.ToString().ToLowerInvariant());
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
        var s = Current();
        if (s == null) throw new InvalidOperationException("Nothing is playing.");
        switch (action)
        {
            case "toggle": return Rt.Wait(s.TryTogglePlayPauseAsync());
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

class SonarService : Service
{
    static readonly string[] channels = { "master", "game", "chatRender", "media", "aux", "chatCapture" };
    string address;

    public SonarService() : base("sonar", 1000) { }

    string Call(string method, string path)
    {
        if (address == null)
        {
            var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"SteelSeries\SteelSeries Engine 3\coreProps.json");
            if (!File.Exists(file)) throw new InvalidOperationException("SteelSeries GG is not installed.");
            var gg = J.S(J.Parse(File.ReadAllText(file)), "ggEncryptedAddress");
            address = J.S(J.Parse(Web.Send("GET", "https://" + gg + "/subApps")), "subApps.sonar.metadata.webServerAddress");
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
            case "presets":
                var chosen = new HashSet<string>(((object[])J.Parse(Call("GET", "/configs/selected"))).Select(x => J.S(x, "id")));
                return ((object[])J.Parse(Call("GET", "/configs"))).Where(x => J.S(x, "virtualAudioDevice") == id)
                    .OrderByDescending(x => chosen.Contains(J.S(x, "id"))).ThenByDescending(x => J.B(x, "isFavorite")).ThenBy(x => J.S(x, "name"))
                    .Select(x => J.O("id", J.S(x, "id"), "name", J.S(x, "name"), "active", chosen.Contains(J.S(x, "id")), "favorite", J.B(x, "isFavorite"))).ToArray();
            case "preset": Call("PUT", "/configs/" + Uri.EscapeDataString(J.S(a, "id")) + "/select"); return null;
            case "outputs":
                var routes = (object[])J.Parse(Call("GET", "/classicRedirections"));
                var route = routes.FirstOrDefault(r => J.S(r, "id") == Route(id));
                return ((object[])J.Parse(Call("GET", "/audioDevices")))
                    .Where(d => J.S(d, "role") == "none" && J.S(d, "dataFlow") == (id == "chatCapture" ? "capture" : "render"))
                    .Select(d => J.O("id", J.S(d, "id"), "name", J.S(d, "friendlyName"), "active", J.S(d, "id") == J.S(route, "deviceId"))).ToArray();
            case "output":
                foreach (var r in id == "master" ? new[] { "game", "chat", "media", "aux" } : new[] { Route(id) })
                    Call("PUT", "/ClassicRedirections/" + r + "/deviceId/" + Uri.EscapeDataString(J.S(a, "id")));
                return null;
        }
        return base.Do(action, a);
    }

    static string Route(string id) { return id == "chatRender" ? "chat" : id == "chatCapture" ? "mic" : id == "master" ? "game" : id; }
}

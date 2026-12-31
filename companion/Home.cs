using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// ---------- Cameras: VLC decodes the stream, the dashboard gets plain pictures ----------

class Camera
{
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate uint SetupProc(ref IntPtr opaque, IntPtr chroma, ref uint width, ref uint height, ref uint pitch, ref uint lines);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void CleanupProc(IntPtr opaque);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr LockProc(IntPtr opaque, IntPtr planes);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void UnlockProc(IntPtr opaque, IntPtr picture, IntPtr planes);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void DisplayProc(IntPtr opaque, IntPtr picture);

    const string Vlc = "libvlc";
    const CallingConvention C = CallingConvention.Cdecl;
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool SetDllDirectory(string path);
    [DllImport(Vlc, CallingConvention = C)] static extern IntPtr libvlc_new(int count, string[] args);
    [DllImport(Vlc, CallingConvention = C)] static extern IntPtr libvlc_media_new_location(IntPtr vlc, byte[] address);
    [DllImport(Vlc, CallingConvention = C)] static extern void libvlc_media_add_option(IntPtr media, byte[] option);
    [DllImport(Vlc, CallingConvention = C)] static extern void libvlc_media_release(IntPtr media);
    [DllImport(Vlc, CallingConvention = C)] static extern IntPtr libvlc_media_player_new_from_media(IntPtr media);
    [DllImport(Vlc, CallingConvention = C)] static extern void libvlc_media_player_release(IntPtr player);
    [DllImport(Vlc, CallingConvention = C)] static extern int libvlc_media_player_play(IntPtr player);
    [DllImport(Vlc, CallingConvention = C)] static extern void libvlc_media_player_stop(IntPtr player);
    [DllImport(Vlc, CallingConvention = C)] static extern void libvlc_video_set_callbacks(IntPtr player, LockProc take, UnlockProc give, DisplayProc show, IntPtr opaque);
    [DllImport(Vlc, CallingConvention = C)] static extern void libvlc_video_set_format_callbacks(IntPtr player, SetupProc setup, CleanupProc cleanup);

    [DllImport(Vlc, CallingConvention = C)] static extern void libvlc_audio_output_device_set(IntPtr player, string module, byte[] device);
    [DllImport(Vlc, CallingConvention = C)] static extern int libvlc_media_player_get_state(IntPtr player);
    [DllImport(Vlc, CallingConvention = C)] static extern int libvlc_video_get_size(IntPtr player, uint index, out uint width, out uint height);

    static IntPtr vlc;
    static readonly ImageCodecInfo jpegCodec = ImageCodecInfo.GetImageEncoders().First(e => e.MimeType == "image/jpeg");

    public readonly string Id, Address;
    public DateTime WantedAt = DateTime.MinValue;
    public bool Sound; // the doorbell's: always on
    public DateTime LoudAt = DateTime.MinValue; // when an enlarged camera last asked for its sound (it is asked for with each picture)
    bool wasLoud;
    string speaker = ""; // the Windows id of the speaker it was told to use; none is the PC's own
    bool Loud { get { return (DateTime.UtcNow - LoudAt).TotalSeconds < 6; } }
    public int Gap = 115; // milliseconds between pictures handed out at most; less for one shown alone at full size
    public double Ratio = 16.0 / 9; // true shape; VLC pads the picture it hands over
    readonly object gate = new object(); // held while a picture is being written or read
    readonly SetupProc setup; readonly CleanupProc cleanup; readonly LockProc take; readonly UnlockProc give; readonly DisplayProc show; // kept so they are not collected
    IntPtr player, pixels;
    int width, height;
    long frame, jpegFrame;
    byte[] jpeg;
    DateTime startedAt, frameAt, jpegAt;

    public Camera(string id, string address)
    {
        Id = id; Address = address;
        setup = Setup; cleanup = Cleanup; take = Take; give = Give; show = (o, p) => { };
    }

    // Why there has been no picture since it was opened 15 seconds ago, for the screen and the log; '' when all is well.
    public string Missing = "";
    public Func<string> Why = () => "No picture from this camera. Trying again.";
    public bool Quick; // two decoding threads: each one more holds back a picture, half a second in all on a 15 a second camera

    static readonly object loading = new object();

    static void Load() { lock (loading) if (vlc == IntPtr.Zero) Start(); }

    static void Start()
    {
        var folder = new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }
            .Select(f => Path.Combine(Environment.GetFolderPath(f), @"VideoLAN\VLC")).FirstOrDefault(f => File.Exists(Path.Combine(f, "libvlc.dll")));
        if (folder == null) throw new InvalidOperationException("Cameras need VLC media player installed.");
        SetDllDirectory(folder);
        var args = new[] { "--intf=dummy", "--quiet", "--no-spu", "--no-osd", "--no-stats", "--rtsp-tcp", "--network-caching=400", "--avcodec-hw=none" };
        vlc = libvlc_new(args.Length, args);
        if (vlc == IntPtr.Zero) throw new InvalidOperationException("VLC could not start.");
    }

    uint Setup(ref IntPtr opaque, IntPtr chroma, ref uint w, ref uint h, ref uint pitch, ref uint lines)
    {
        lock (gate)
        {
            if (w > 1280) { h = h * 1280 / w; w = 1280; }
            w &= ~1u; h &= ~1u;
            Marshal.Copy(Encoding.ASCII.GetBytes("RV32"), 0, chroma, 4);
            pitch = w * 4; lines = h;
            width = (int)w; height = (int)h;
            if (pixels != IntPtr.Zero) Marshal.FreeHGlobal(pixels);
            pixels = Marshal.AllocHGlobal((int)(pitch * lines) + 64);
            return 1;
        }
    }

    void Cleanup(IntPtr opaque)
    {
        lock (gate) { if (pixels != IntPtr.Zero) Marshal.FreeHGlobal(pixels); pixels = IntPtr.Zero; }
    }

    // VLC fills the picture between these two calls, on one thread.
    IntPtr Take(IntPtr opaque, IntPtr planes) { Monitor.Enter(gate); Marshal.WriteIntPtr(planes, pixels); return IntPtr.Zero; }
    void Give(IntPtr opaque, IntPtr picture, IntPtr planes) { frame++; frameAt = DateTime.UtcNow; Monitor.Exit(gate); }

    public string Status
    {
        get { return player == IntPtr.Zero ? "off" : (DateTime.UtcNow - frameAt).TotalSeconds < 8 ? "live" : "connecting"; }
    }

    // Called once a second from one thread: plays while someone is watching, retries when a stream dies.
    public void Keep(bool removed)
    {
        var now = DateTime.UtcNow;
        bool wanted = !removed && (now - WantedAt).TotalSeconds < 10;
        bool stuck = player != IntPtr.Zero && (now - startedAt).TotalSeconds > 15 && (now - frameAt).TotalSeconds > 12;
        if (Status == "live" || !wanted) Missing = "";
        else if (stuck && !Sound && Missing == "" && frameAt < startedAt) { Missing = Why(); Log.Write("camera " + Id + ": " + Missing); }
        // The doorbell can miss the first try while waking up, so ask again soon. Other cameras get longer, to avoid lock-outs.
        if (Sound && player != IntPtr.Zero && (now - startedAt).TotalSeconds > 3 && libvlc_media_player_get_state(player) >= 6) stuck = true;
        bool loud = Loud;
        if (!Sound && player != IntPtr.Zero && loud != wasLoud) stuck = true; // sound turned on or off: open the stream again with or without it
        if (player != IntPtr.Zero && (!wanted || stuck))
        {
            libvlc_media_player_stop(player);
            libvlc_media_player_release(player);
            player = IntPtr.Zero;
        }
        uint w, h;
        if (player != IntPtr.Zero && Status == "live" && libvlc_video_get_size(player, 0, out w, out h) == 0 && w > 0 && h > 0) Ratio = (double)w / h;
        if (player != IntPtr.Zero) Speak();
        if (!wanted || player != IntPtr.Zero) return;
        Load();
        var media = libvlc_media_new_location(vlc, Encoding.UTF8.GetBytes(Address + "\0"));
        wasLoud = loud;
        if (!Sound && !loud) libvlc_media_add_option(media, Encoding.ASCII.GetBytes(":no-audio\0"));
        // VLC starts with room for 250 KB and drops a larger picture. A detailed camera's first is larger and the next whole one
        // can be 20 seconds away, so it stayed blank.
        libvlc_media_add_option(media, Encoding.ASCII.GetBytes(":rtsp-frame-buffer-size=2000000\0"));
        if (Quick) libvlc_media_add_option(media, Encoding.ASCII.GetBytes(":avcodec-threads=2\0"));
        player = libvlc_media_player_new_from_media(media);
        libvlc_media_release(media);
        speaker = ""; Speak();
        libvlc_video_set_callbacks(player, take, give, show, IntPtr.Zero);
        libvlc_video_set_format_callbacks(player, setup, cleanup);
        startedAt = now;
        libvlc_media_player_play(player);
    }

    // The speaker chosen for the cameras (speakers.js), changed without opening the stream again. VLC plays nothing at all on
    // one that is unplugged, so then it is the PC's own until the chosen one is back.
    void Speak()
    {
        if (!Sound && !wasLoud) return;
        var chosen = J.S(Store.Config, "speakers.cameras.id");
        if (chosen != "" && !SoundService.Connected(chosen)) chosen = "";
        if (chosen == speaker) return;
        libvlc_audio_output_device_set(player, null, Encoding.UTF8.GetBytes(chosen + "\0"));
        speaker = chosen;
    }

    readonly object encoding = new object(); // one picture made at a time per camera
    byte[] copy; // the newest frame, copied out so VLC never waits while a picture is made
    int copyWidth, copyHeight, jpegWidth;

    // The newest picture no wider than wanted (0: full size), or null when the caller already has it.
    // Pictures are made at the size they are shown: sending full-size ones made the dashboard decode megabytes a second.
    public byte[] Picture(long seen, int wanted, out long number)
    {
        WantedAt = DateTime.UtcNow;
        lock (encoding)
        {
            long copied = -1;
            lock (gate)
            {
                if (pixels != IntPtr.Zero && frame != jpegFrame && (DateTime.UtcNow - jpegAt).TotalMilliseconds > Gap)
                {
                    var bytes = width * height * 4;
                    if (copy == null || copy.Length != bytes) copy = new byte[bytes];
                    Marshal.Copy(pixels, copy, 0, bytes);
                    copyWidth = width; copyHeight = height; copied = frame;
                }
            }
            // Sizes go in steps, so views of slightly different sizes share one picture.
            int target = wanted <= 0 ? copyWidth : Math.Min(copyWidth, (wanted + 159) / 160 * 160);
            if (copied < 0 && jpeg != null && target != jpegWidth && copy != null) copied = jpegFrame; // same frame, another size
            if (copied >= 0 && copy != null)
            {
                jpeg = Encode(copy, copyWidth, copyHeight, target);
                jpegFrame = copied; jpegAt = DateTime.UtcNow; jpegWidth = target;
            }
            number = jpegFrame;
            return jpeg != null && jpegFrame != seen && Status == "live" ? jpeg : null;
        }
    }

    // The picture showing now at full size, or null when there is none.
    public byte[] Still(int most = 0)
    {
        byte[] data; int w, h;
        lock (gate)
        {
            if (pixels == IntPtr.Zero || frame == 0 || Status != "live") return null;
            w = width; h = height;
            data = new byte[w * h * 4];
            Marshal.Copy(pixels, data, 0, data.Length);
        }
        return Encode(data, w, h, most > 0 ? Math.Min(w, most) : w);
    }

    // Windows Imaging Component, through WPF: it shrinks and encodes several cameras at once, where GDI+ did one at a time.
    static byte[] Encode(byte[] data, int w, int h, int target)
    {
        System.Windows.Media.Imaging.BitmapSource picture = System.Windows.Media.Imaging.BitmapSource.Create(
            w, h, 96, 96, System.Windows.Media.PixelFormats.Bgr32, null, data, w * 4);
        if (target < w)
        {
            double s = (double)target / w;
            picture = new System.Windows.Media.Imaging.TransformedBitmap(picture, new System.Windows.Media.ScaleTransform(s, s));
        }
        var encoder = new System.Windows.Media.Imaging.JpegBitmapEncoder { QualityLevel = 78 };
        encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(picture));
        using (var m = new MemoryStream())
        {
            encoder.Save(m);
            return m.ToArray();
        }
    }
}

// ---------- Pictures kept on this PC only: what a sensor's camera saw and finished prints, each deleted after 7 days ----------
// data\stills holds the pictures and an index. They are never part of the layout, packs, logs or the panel's state: a sheet
// asks for each one when it is opened.

static class Stills
{
    static readonly string dir = Path.Combine(Store.Dir, "stills"), indexFile = Path.Combine(dir, "index.json");
    const int Days = 7, Most = 400, MostPrints = 30;
    static readonly object gate = new object();
    static double Now { get { return Math.Round((DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds); } }

    // { key, kind: 'cam' or 'print', id: the camera, name, note, at, picture }
    static List<object> Read() { return KeptList.Read(indexFile).ToList(); } // throws when it cannot be read, so nothing is deleted for it
    static void Write(List<object> list)
    {
        Directory.CreateDirectory(dir);
        KeptList.Write(indexFile, list.ToArray());
    }
    static string FileOf(string key) { return Path.Combine(dir, key + ".jpg"); }

    public static object Keep(string kind, string id, string name, string note, byte[] picture)
    {
        if (kind != "cam" && kind != "print") throw new ArgumentException("Unknown kind of picture.");
        lock (gate)
        {
            var list = Read();
            var key = DateTime.UtcNow.ToString("yyyyMMddHHmmss") + Guid.NewGuid().ToString("N").Substring(0, 6);
            Directory.CreateDirectory(dir);
            if (picture != null) File.WriteAllBytes(FileOf(key), picture);
            list.Add(J.O("key", key, "kind", kind, "id", id, "name", name, "note", note, "at", Now, "picture", picture != null));
            Write(list);
            TidyNow();
            return J.O("key", key);
        }
    }

    public static void Tidy() { lock (gate) if (Directory.Exists(dir)) TidyNow(); }
    // Pictures go after 7 days (a print keeps its line), the oldest first past the most kept. A file the index does
    // not know (it was damaged once) goes when it is 7 days old too.
    static void TidyNow()
    {
        var list = Read();
        var old = Now - Days * 86400000.0;
        var before = J.Text(list.ToArray());
        var had = Pictures(list);
        list = list.Where(x => J.S(x, "kind") == "print" || J.N(x, "at") > old).OrderBy(x => J.N(x, "at")).ToList();
        foreach (var x in list) if (J.N(x, "at") <= old && J.B(x, "picture")) ((Dictionary<string, object>)x)["picture"] = false;
        foreach (var rule in new[] { new KeyValuePair<string, int>("cam", Most), new KeyValuePair<string, int>("print", MostPrints) })
        {
            var mine = list.Where(x => J.S(x, "kind") == rule.Key).ToList();
            foreach (var x in mine.Take(mine.Count - rule.Value)) list.Remove(x);
        }
        if (J.Text(list.ToArray()) != before) Write(list);
        var known = Pictures(list);
        foreach (var f in Directory.GetFiles(dir, "*.jpg"))
        {
            var key = Path.GetFileNameWithoutExtension(f);
            if (!known.Contains(key) && (had.Contains(key) || File.GetLastWriteTimeUtc(f) < DateTime.UtcNow.AddDays(-Days))) File.Delete(f);
        }
    }
    static HashSet<string> Pictures(List<object> list) { return new HashSet<string>(list.Where(x => J.B(x, "picture")).Select(x => J.S(x, "key"))); }

    static bool Mine(object x, string kind, string id) { return J.S(x, "kind") == kind && (id == "" || J.S(x, "id") == id); }

    public static object List(string kind, string id)
    {
        lock (gate) { if (Directory.Exists(dir)) TidyNow(); return J.O("list", Read().Where(x => Mine(x, kind, id)).Reverse().ToArray()); }
    }

    public static object Picture(string key)
    {
        lock (gate)
        {
            var file = Read().Any(x => J.S(x, "key") == key && J.B(x, "picture")) ? FileOf(key) : "";
            if (file == "" || !File.Exists(file)) throw new ArgumentException("That picture is not kept any more.");
            return "data:image/jpeg;base64," + Convert.ToBase64String(File.ReadAllBytes(file));
        }
    }

    // One picture (key), or all of a kind, or all of one camera's.
    public static void Delete(string kind, string id, string key)
    {
        lock (gate)
        {
            if (!Directory.Exists(dir)) return;
            var gone = Read().Where(x => key != "" ? J.S(x, "key") == key : Mine(x, kind, id)).ToList();
            Write(Read().Where(x => !gone.Any(g => J.S(g, "key") == J.S(x, "key"))).ToList());
            foreach (var x in gone) File.Delete(FileOf(J.S(x, "key")));
            TidyNow();
        }
    }
}

class CameraService : Service
{
    readonly object gate = new object();
    List<object> saved; // { id, name, url }, stored encrypted; the addresses hold passwords so they never leave here
    readonly Dictionary<string, Camera> cameras = new Dictionary<string, Camera>();
    string problem = "";

    readonly Timer tidy;
    public CameraService() : base("cameras", 2000)
    {
        tidy = new Timer(_ => { try { Stills.Tidy(); } catch (Exception e) { Log.Write("kept pictures: " + e.Message); } }, null, 60000, 3600000);
    }

    List<object> Saved
    {
        get
        {
            if (saved == null) saved = ((J.Parse(Store.Secret("cameras")) as object[]) ?? new object[0]).ToList();
            return saved;
        }
    }

    // One thread per camera, so an unreachable one cannot hold up the others.
    void Tend(Camera c)
    {
        while (true)
        {
            try
            {
                bool removed;
                string why;
                lock (gate) removed = c.Id == "doorbell" ? Go2Rtc.Problem != "" || c.Address != Go2Rtc.Address
                    : c.Id.StartsWith("cctv:hd:") ? CctvRelay.Login() == null
                    : c.Id.StartsWith("bambu:") ? BambuService.Instance.CameraFor(c.Id.Substring(6), out why) == null
                    : !Saved.Any(s => J.S(s, "id") == c.Id);
                c.Keep(removed);
                if (removed) { lock (gate) cameras.Remove(c.Id); return; }
                problem = "";
            }
            catch (Exception e) { if (problem != e.Message) Log.Write("camera: " + e.Message); problem = e.Message; }
            Thread.Sleep(1000);
        }
    }
    protected override object Read()
    {
        lock (gate)
            return J.O("problem", problem, "list", Saved.Select(s =>
            {
                Camera c;
                return J.O("id", J.S(s, "id"), "name", J.S(s, "name"), "ch", (int)J.N(s, "ch"), "status", cameras.TryGetValue(J.S(s, "id"), out c) ? c.Status : "off");
            }).ToArray());
    }

    // The CCTV recorder's cameras (Cctv.cs), after signing in to it: ch is the camera's number on it. Their address is only
    // "cctv:3", as the sign-in is kept once, by that service. One already here by its own address keeps it and gains its recordings.
    public void Recorder(string host, List<object> found)
    {
        lock (gate)
        {
            var keep = new List<object>();
            foreach (var s in Saved)
            {
                var url = J.S(s, "url");
                bool ours = url.StartsWith("cctv:");
                var here = host == "" || ours ? null : System.Text.RegularExpressions.Regex.Match(url, @"@?" + System.Text.RegularExpressions.Regex.Escape(host) + @"(?::\d+)?/(?:ISAPI/)?Streaming/(?:Unicast/)?Channels/(\d+)0\d\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                int ch = ours ? (int)J.N(s, "ch") : here != null && here.Success ? int.Parse(here.Groups[1].Value) : 0;
                if (!found.Any(f => (int)J.N(f, "ch") == ch)) { if (ours) continue; ch = 0; }
                keep.Add(J.O("id", J.S(s, "id"), "name", J.S(s, "name"), "url", url, "ch", ch));
            }
            foreach (var f in found.Where(f => !keep.Any(k => (int)J.N(k, "ch") == (int)J.N(f, "ch"))))
                keep.Add(J.O("id", Guid.NewGuid().ToString("N").Substring(0, 8), "name", J.S(f, "name") == "" ? "Camera " + J.S(f, "ch") : J.S(f, "name"), "url", "cctv:" + J.S(f, "ch"), "ch", (int)J.N(f, "ch")));
            saved = keep;
            Store.SetSecret("cameras", J.Text(saved));
        }
        Refresh();
    }
    public string NameOfChannel(int ch) { lock (gate) return Saved.Where(s => (int)J.N(s, "ch") == ch).Select(s => J.S(s, "name")).FirstOrDefault() ?? ""; }

    // Saves the picture a camera shows now to Pictures\TileDock, only when somebody taps Snapshot.
    object SavePicture(string id)
    {
        Camera c;
        string name;
        lock (gate)
        {
            cameras.TryGetValue(id, out c);
            name = id == "doorbell" ? "Doorbell" : id.StartsWith("hass:") ? HassService.Instance.NameOf(id.Substring(5)) : id.StartsWith("bambu:") ? "Printer" : id.StartsWith("cctv:hd:") ? CctvService.Instance.NameOf(int.Parse(id.Substring(8))) : Saved.Where(s => J.S(s, "id") == id).Select(s => J.S(s, "name")).FirstOrDefault() ?? "Camera";
        }
        var picture = id.StartsWith("hass:") ? HassService.Instance.LastPicture(id.Substring(5)) : c == null ? null : c.Still();
        if (picture == null) throw new InvalidOperationException("There is no live picture to save yet.");
        name = new string(name.Where(ch => !Path.GetInvalidFileNameChars().Contains(ch)).ToArray()).Trim(' ', '.');
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyPictures), "TileDock");
        Directory.CreateDirectory(folder);
        var file = (name == "" ? "Camera" : name) + " " + DateTime.Now.ToString("yyyy-MM-dd HH.mm.ss") + ".jpg";
        File.WriteAllBytes(Path.Combine(folder, file), picture);
        return J.O("file", file);
    }

    public override object Do(string action, object a)
    {
        if (action == "snapshot") return SavePicture(J.S(a, "id"));
        // Pictures the person asked to keep (a tile's own switch): what a sensor's camera saw, and finished prints.
        if (action == "keep")
        {
            Camera c;
            lock (gate) cameras.TryGetValue(J.S(a, "id"), out c);
            var picture = J.S(a, "id").StartsWith("hass:") ? HassService.Instance.LastPicture(J.S(a, "id").Substring(5)) : c == null ? null : c.Still(960);
            if (picture == null && !J.B(a, "anyway")) throw new InvalidOperationException("There is no live picture to keep yet.");
            return Stills.Keep(J.S(a, "kind"), J.S(a, "id"), J.S(a, "name"), J.S(a, "note"), picture);
        }
        if (action == "stills") return Stills.List(J.S(a, "kind"), J.S(a, "id"));
        if (action == "still") return Stills.Picture(J.S(a, "key"));
        if (action == "stillsDelete") { Stills.Delete(J.S(a, "kind"), J.S(a, "id"), J.S(a, "key")); return null; }
        if (action == "quiet")
        {
            Camera loud;
            lock (gate) if (cameras.TryGetValue(J.S(a, "id"), out loud)) loud.LoudAt = DateTime.MinValue;
            return null;
        }
        lock (gate)
        {
            var id = J.S(a, "id");
            switch (action)
            {
                case "add":
                    var url = J.S(a, "url").Trim();
                    if (!url.StartsWith("rtsp://", StringComparison.OrdinalIgnoreCase) && !url.StartsWith("rtsps://", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("A camera address starts with rtsp://");
                    if (Saved.Any(s => J.S(s, "url") == url)) return null;
                    var name = J.S(a, "name").Trim();
                    Saved.Add(J.O("id", Guid.NewGuid().ToString("N").Substring(0, 8), "name", name == "" ? "Camera " + (Saved.Count + 1) : name, "url", url));
                    break;
                case "rename":
                    saved = Saved.Select(s => J.S(s, "id") == id ? J.O("id", id, "name", J.S(a, "name"), "url", J.S(s, "url"), "ch", (int)J.N(s, "ch")) : s).ToList();
                    break;
                case "remove": Saved.RemoveAll(s => J.S(s, "id") == id); break;
                default: return base.Do(action, a);
            }
            Store.SetSecret("cameras", J.Text(Saved));
            return null;
        }
    }

    // Reply: length of the index, the index as JSON, then the pictures one after another.
    public byte[] Frames(object request)
    {
        var wants = J.A(request, "want");
        var index = new object[wants.Length];
        var pictures = new byte[wants.Length][];
        // Every camera's picture is made at the same time, not one after another.
        System.Threading.Tasks.Parallel.For(0, wants.Length, i => FrameFor(wants[i], out index[i], out pictures[i]));
        var head = Encoding.UTF8.GetBytes(J.Text(index));
        using (var m = new MemoryStream())
        {
            m.Write(BitConverter.GetBytes(head.Length), 0, 4);
            m.Write(head, 0, head.Length);
            foreach (var p in pictures) if (p != null) m.Write(p, 0, p.Length);
            return m.ToArray();
        }
    }

    void FrameFor(object want, out object entryOut, out byte[] pictureOut)
    {
        pictureOut = null;
        var id = J.S(want, "id");
        Camera c;
        bool door = id == "doorbell";
        if (id.StartsWith("cctv:play:")) { pictureOut = CctvService.Instance.Frame(want, out entryOut); return; }
        int recorder = 0; bool large = id.StartsWith("cctv:hd:"); // one of the CCTV recorder's
        lock (gate)
        {
            if (door && Go2Rtc.Problem != "") { entryOut = J.O("id", id, "size", 0, "status", Go2Rtc.Problem, "frame", 0); return; }
            if (door && !Go2Rtc.Ready) { entryOut = J.O("id", id, "size", 0, "status", "connecting", "frame", 0); return; }
            object entry;
            if (id.StartsWith("hass:")) { entry = J.O("url", ""); }
            else if (id.StartsWith("bambu:"))
            {
                // A printer's camera belongs to the printer, not to this list.
                string why;
                var printerUrl = BambuService.Instance.CameraFor(id.Substring(6), out why);
                if (printerUrl == null) { entryOut = J.O("id", id, "size", 0, "status", why, "frame", 0); return; }
                entry = J.O("url", printerUrl);
            }
            else if (large) entry = CctvRelay.Login() == null ? null : J.O("url", id.Replace(":hd:", ":"));
            else entry = door ? J.O("url", Go2Rtc.Address) : Saved.FirstOrDefault(s => J.S(s, "id") == id);
            if (entry == null) { entryOut = J.O("id", id, "size", 0, "status", "removed", "frame", 0); return; }
            if (J.S(entry, "url").StartsWith("cctv:")) int.TryParse(J.S(entry, "url").Substring(5), out recorder);
            if (id.StartsWith("hass:")) c = null;
            else if (!cameras.TryGetValue(id, out c))
            {
                var url = J.S(entry, "url");
                // VLC cannot open secure (rtsps) streams such as a Bambu Lab printer's, so go2rtc relays those on this PC.
                if (url.StartsWith("rtsps://", StringComparison.OrdinalIgnoreCase)) url = SecureRelay.Use(id, url);
                if (recorder > 0) url = CctvService.Instance.Live(recorder, large);
                var made = cameras[id] = c = new Camera(id, url) { WantedAt = DateTime.UtcNow, Sound = door, Gap = large ? 70 : 115, Quick = recorder > 0 };
                if (recorder > 0) made.Why = () => CctvService.Instance.NoPicture(recorder, large);
                new Thread(() => Tend(made)) { IsBackground = true, Name = "camera" }.Start();
            }
        }
        if (c == null) // one of Home Assistant's: still pictures, asked for by its own service
        {
            string why; long shot;
            pictureOut = HassService.Instance.Picture(id.Substring(5), (long)J.N(want, "frame"), (int)J.N(want, "w"), Math.Max(1, Math.Min(3600, (int)J.N(want, "every"))), out shot, out why);
            entryOut = J.O("id", id, "frame", shot, "size", pictureOut == null ? 0 : pictureOut.Length, "status", why);
            return;
        }
        if (J.B(want, "sound") && !door) c.LoudAt = DateTime.UtcNow;
        long number;
        var picture = c.Picture((long)J.N(want, "frame"), (int)J.N(want, "w"), out number);
        pictureOut = picture;
        if (picture != null && door) Go2Rtc.SeenAt = DateTime.UtcNow;
        entryOut = J.O("id", id, "frame", number, "ratio", c.Ratio, "size", picture == null ? 0 : picture.Length, "status", problem != "" ? problem : recorder > 0 && c.Status != "live" && CctvService.Instance.LiveProblem(recorder, large) != "" ? CctvService.Instance.LiveProblem(recorder, large) : c.Missing != "" ? c.Missing : c.Status);
    }
}

// ---------- Tapo doorbell: it announces a press to the whole home network ----------

class DoorbellService : Service
{
    public override bool AlwaysOn { get { return true; } } // a ring shows on any page
    const int Port = 20005;
    double at;
    string from = "", problem = "";
    readonly string foundFile = Path.Combine(Store.Dir, "doorbell.json");
    object found; // { ip, model, ports } of the doorbell, learned while it was awake
    int looking;

    public DoorbellService() : base("doorbell", 1000)
    {
        try { if (File.Exists(foundFile)) found = J.Parse(File.ReadAllText(foundFile)); } catch (Exception) { }
        new Thread(Listen) { IsBackground = true, Name = "doorbell" }.Start();
    }

    void Listen()
    {
        while (true)
        {
            try
            {
                using (var u = new UdpClient())
                {
                    u.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
                    u.Client.Bind(new IPEndPoint(IPAddress.Any, Port));
                    problem = "";
                    while (true)
                    {
                        var sender = new IPEndPoint(IPAddress.Any, 0);
                        var data = u.Receive(ref sender);
                        var own = Dns.GetHostAddresses(Dns.GetHostName());
                        if (IPAddress.IsLoopback(sender.Address) || own.Contains(sender.Address)) continue;
                        Log.Write("doorbell: " + data.Length + " bytes from " + sender.Address);
                        Ring(sender.Address.ToString());
                    }
                }
            }
            catch (Exception e) { problem = e.Message; Log.Write("doorbell: " + e.Message); Thread.Sleep(30000); }
        }
    }

    static double Now { get { return (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; } }

    // One press sends several packets.
    void Ring(string source)
    {
        if (Now - at < 8000) return;
        at = Now; from = source;
        Refresh();
        if (source != "test" && found == null && Interlocked.Exchange(ref looking, 1) == 0)
            ThreadPool.QueueUserWorkItem(_ => { try { Look(); } catch (Exception e) { Log.Write("doorbell search: " + e.Message); } finally { looking = 0; } });
    }

    // A battery doorbell sleeps until someone presses it, so a ring is the moment to find it.
    // Port 8800 is the video and talk connection the Tapo app uses.
    void Look()
    {
        for (int attempt = 0; attempt < 6; attempt++)
        {
            var open = Lan.Open(Lan.Hosts(), 8800);
            foreach (var ip in open.Select(o => o.Key).Distinct())
            {
                var ports = Lan.Open(new[] { ip }, 8800, 443, 554, 2020).Select(o => o.Value).OrderBy(p => p).ToArray();
                var model = Model(ip);
                Log.Write("doorbell search: " + ip + " " + model + " ports " + string.Join(",", ports));
                if (model != "" && !model.StartsWith("D")) continue; // another Tapo camera
                found = J.O("ip", ip, "model", model, "ports", string.Join(", ", ports));
                File.WriteAllText(foundFile, J.Text(found));
                Refresh();
                return;
            }
            Thread.Sleep(3000);
        }
        Log.Write("doorbell search: no video connection open");
    }

    // Tapo's own "who are you" request; it needs no sign-in.
    static string Model(string ip)
    {
        try
        {
            using (var u = new UdpClient())
            {
                u.Client.ReceiveTimeout = 2000;
                var hello = new byte[] { 2, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0x46, 0x3c, 0xb5, 0xd3 };
                u.Send(hello, hello.Length, ip, 20002);
                var sender = new IPEndPoint(IPAddress.Any, 0);
                var reply = u.Receive(ref sender);
                return J.S(J.Parse(Encoding.UTF8.GetString(reply, 16, reply.Length - 16)), "result.device_model");
            }
        }
        catch (Exception) { return ""; }
    }

    protected override object Read() { return J.O("at", at, "from", from, "problem", problem, "found", found, "video", found != null && Store.Secret("tapoHash") != ""); }

    static string Refusal(string reply)
    {
        return reply.Contains(" 401") ? "The doorbell did not accept that password." : "The doorbell answered: " + reply;
    }

    // Newer devices want SHA-256, older ones MD5.
    static string Scramble(string password, string type)
    {
        using (var h = type == "3" ? (System.Security.Cryptography.HashAlgorithm)System.Security.Cryptography.SHA256.Create() : System.Security.Cryptography.MD5.Create())
            return BitConverter.ToString(h.ComputeHash(Encoding.UTF8.GetBytes(password))).Replace("-", "");
    }

    // Knocking wakes a sleeping doorbell in a couple of seconds.
    string Wake()
    {
        var ip = J.S(found, "ip");
        if (ip == "") throw new InvalidOperationException("The doorbell has not been found yet. Ring it once, or open it in the Tapo app.");
        for (int i = 0; Lan.Open(new[] { ip }, 8800).Count == 0; i++)
            if (i == 4)
            {
                found = null;
                ThreadPool.QueueUserWorkItem(_ => { try { Look(); } catch (Exception) { } });
                throw new InvalidOperationException("The doorbell did not answer. Looking for it again; try in half a minute.");
            }
        return ip;
    }
    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "ring": at = 0; Ring("test"); return null;
            case "signIn":
                var password = J.S(a, "password");
                if (password == "") throw new ArgumentException("Type your Tapo account password first.");
                var target = Wake();
                var hash = "";
                var reply = Go2Rtc.SignIn(target, type => hash = Scramble(password, type));
                // Some firmware asks for the newer scrambling but only accepts the older one. Never more than these two tries.
                if (reply.Contains(" 401")) reply = Go2Rtc.SignIn(target, type => hash = Scramble(password, "1"));
                if (!reply.Contains(" 200")) throw new InvalidOperationException(Refusal(reply));
                // The doorbell checks this scrambled form, so the password itself is never stored.
                Store.SetSecret("tapoHash", hash);
                Go2Rtc.Problem = "";
                return null;
            case "open":
                if (Store.Secret("tapoHash") == "") throw new InvalidOperationException("Set up the doorbell's video in the editor first, under Cameras.");
                if (Go2Rtc.Problem != "") throw new InvalidOperationException(Go2Rtc.Problem);
                if ((DateTime.UtcNow - Go2Rtc.SeenAt).TotalSeconds < 5) return null; // already live in another view
                Go2Rtc.Ready = false;
                var ip = Wake();
                // Stop at the first refusal: Tapo locks the doorbell after repeated wrong passwords.
                var check = Go2Rtc.SignIn(ip, type => Store.Secret("tapoHash"));
                if (check.Contains(" 401")) Go2Rtc.Problem = Refusal(check);
                if (!check.Contains(" 200")) throw new InvalidOperationException(Refusal(check));
                Go2Rtc.Ensure(ip, Store.Secret("tapoHash"));
                Go2Rtc.Ready = true;
                return null;            case "talk":
                if (J.B(a, "value")) Go2Rtc.Play(Talk.Begin()); else Talk.End();
                return null;
        }
        return base.Do(action, a);
    }
}

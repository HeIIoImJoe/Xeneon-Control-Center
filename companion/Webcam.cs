using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;

// ---------- Insta360 Link webcam: pan, tilt, zoom, picture settings and its AI modes ----------
// Through Windows' own camera driver, beside whichever app has the picture. The picture itself is never opened here.
// Checked on the first Insta360 Link. Mode values are protocol facts published by vrwallace's and schlarpc's projects; no code is theirs.
// shortcut: first-generation Link only, add other models once one has been tested (the Link 2 handles modes differently).

[ComImport, Guid("29840822-5B84-11D0-BD3B-00A0C911CE86"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWebcamDevices { [PreserveSig] int CreateClassEnumerator(ref Guid type, out IEnumMoniker list, int flags); }
[ComImport, Guid("55272A00-42CB-11CE-8135-00AA004BB851"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWebcamBag { [PreserveSig] int Read([MarshalAs(UnmanagedType.LPWStr)] string name, ref object value, IntPtr log); }
[ComImport, Guid("C6E13370-30AC-11d0-A18C-00A0C9118956"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWebcamMotor
{
    [PreserveSig] int GetRange(int what, out int min, out int max, out int step, out int normal, out int can);
    [PreserveSig] int Set(int what, int value, int flags);
    [PreserveSig] int Get(int what, out int value, out int flags);
}
[ComImport, Guid("C6E13360-30AC-11d0-A18C-00A0C9118956"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWebcamPicture
{
    [PreserveSig] int GetRange(int what, out int min, out int max, out int step, out int normal, out int can);
    [PreserveSig] int Set(int what, int value, int flags);
    [PreserveSig] int Get(int what, out int value, out int flags);
}
[StructLayout(LayoutKind.Sequential)] struct WebcamProperty { public Guid Set; public int Id, Flags, Node, Reserved; }
// LPArray must be said: without it a COM call passes a description of the array, which the driver would take for the bytes and write over.
[ComImport, Guid("28F54685-06FD-11D2-B27A-00A0C9223196"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWebcamVendor { [PreserveSig] int KsProperty(ref WebcamProperty property, int size, [In, Out, MarshalAs(UnmanagedType.LPArray)] byte[] data, int length, out int returned); }

// What the service needs from a camera, so tests can use a made-up one.
interface IWebcam : IDisposable
{
    bool Range(string what, out int min, out int max);
    bool Get(string what, out int value, out bool auto);
    bool Set(string what, int value, bool auto);
    bool Mode(byte mode, byte flag);
    int Mode(); // the one it is in, 255 while it changes, -1 when it does not say
}

class LinkCamera : IWebcam
{
    const string Hardware = "USB\\VID_2E1A&PID_4C01&MI_00";
    static readonly Guid Unit = new Guid("faf1672d-b71b-4793-8c91-7b1c9b7f95f8");
    const int ModeControl = 2, ModeSize = 52;
    // name: its number, and whether it is a motor or a picture setting
    static readonly Dictionary<string, int> Motor = new Dictionary<string, int> { { "pan", 0 }, { "tilt", 1 }, { "zoom", 3 }, { "focus", 6 } };
    static readonly Dictionary<string, int> Picture = new Dictionary<string, int> { { "brightness", 0 }, { "contrast", 1 }, { "saturation", 3 }, { "sharpness", 4 }, { "warmth", 7 } };
    object filter;

    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_ID_List_SizeW(out int size, string filter, int flags);
    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_ID_ListW(string filter, char[] list, int size, int flags);
    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Locate_DevNodeW(out int node, string id, int flags);
    [StructLayout(LayoutKind.Sequential)] struct DevKey { public Guid Id; public int Pid; }
    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_DevNode_PropertyW(int node, ref DevKey key, out int type, byte[] data, ref int size, int flags);

    // null: not plugged in; otherwise whether Windows has it powered. Asked of Windows, so it never wakes the camera.
    public static bool? Powered()
    {
        int size, node, type, length = 64;
        if (CM_Get_Device_ID_List_SizeW(out size, Hardware, 0x101) != 0 || size < 2) return null; // 0x101: this device id, plugged in now
        var ids = new char[size];
        if (CM_Get_Device_ID_ListW(Hardware, ids, size, 0x101) != 0) return null;
        var id = new string(ids).Split('\0')[0];
        if (id == "" || CM_Locate_DevNodeW(out node, id, 0) != 0) return null;
        var data = new byte[64];
        var power = new DevKey { Id = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), Pid = 32 };
        return CM_Get_DevNode_PropertyW(node, ref power, out type, data, ref length, 0) == 0 && BitConverter.ToInt32(data, 4) == 1;
    }

    public LinkCamera()
    {
        var all = (IWebcamDevices)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("62BE5D10-60EB-11d0-BD3B-00A0C911CE86")));
        var video = new Guid("860BB310-5D01-11d0-BD3B-00A0C911CE86");
        IEnumMoniker list;
        var one = new IMoniker[1];
        Guid bagId = typeof(IWebcamBag).GUID, filterId = new Guid("56a86895-0ad4-11ce-b03a-0020af0ba770");
        if (all.CreateClassEnumerator(ref video, out list, 0) == 0)
            while (list.Next(1, one, IntPtr.Zero) == 0)
            {
                object bag, path = null;
                one[0].BindToStorage(null, null, ref bagId, out bag);
                if (((IWebcamBag)bag).Read("DevicePath", ref path, IntPtr.Zero) != 0 || Convert.ToString(path).IndexOf("vid_2e1a&pid_4c01", StringComparison.OrdinalIgnoreCase) < 0) continue;
                one[0].BindToObject(null, null, ref filterId, out filter);
                return;
            }
        throw new InvalidOperationException("The webcam could not be opened. Check that Windows lets desktop apps use the camera.");
    }

    public bool Range(string what, out int min, out int max)
    {
        int step, normal, can;
        return Motor.ContainsKey(what) ? ((IWebcamMotor)filter).GetRange(Motor[what], out min, out max, out step, out normal, out can) == 0
            : ((IWebcamPicture)filter).GetRange(Picture[what], out min, out max, out step, out normal, out can) == 0;
    }
    public bool Get(string what, out int value, out bool auto)
    {
        int flags;
        bool ok = Motor.ContainsKey(what) ? ((IWebcamMotor)filter).Get(Motor[what], out value, out flags) == 0 : ((IWebcamPicture)filter).Get(Picture[what], out value, out flags) == 0;
        auto = flags == 1;
        return ok;
    }
    public bool Set(string what, int value, bool auto)
    {
        return (Motor.ContainsKey(what) ? ((IWebcamMotor)filter).Set(Motor[what], value, auto ? 1 : 2) : ((IWebcamPicture)filter).Set(Picture[what], value, auto ? 1 : 2)) == 0;
    }

    int Vendor(int node, int id, int flags, byte[] data, out int got)
    {
        var p = new WebcamProperty { Set = Unit, Id = id, Flags = flags | 0x10000000, Node = node };
        return ((IWebcamVendor)filter).KsProperty(ref p, Marshal.SizeOf(typeof(WebcamProperty)), data, data == null ? 0 : data.Length, out got);
    }
    // The only maker's control ever written. Others on this camera change how it connects, so the number is fixed here, and it must be the size expected.
    byte[] ModeData(out int node)
    {
        int got;
        for (node = 0; node < 12 && Vendor(node, 0, 0x100, null, out got) != 0; ) node++;
        if (node == 12) return null;
        Vendor(node, ModeControl, 1, null, out got);
        var data = new byte[ModeSize];
        return got == ModeSize && Vendor(node, ModeControl, 1, data, out got) == 0 ? data : null;
    }
    public int Mode() { int node; var data = ModeData(out node); return data == null ? -1 : data[0]; }
    public bool Mode(byte mode, byte flag)
    {
        int got, node; var data = ModeData(out node);
        if (data == null) return false;
        data[0] = mode; data[1] = flag;
        return Vendor(node, ModeControl, 2, data, out got) == 0;
    }

    public void Dispose() { if (filter != null) Marshal.FinalReleaseComObject(filter); filter = null; }
}

class WebcamService : Service
{
    public static Func<bool?> Powered = LinkCamera.Powered;
    public static Func<IWebcam> Connect = () => new LinkCamera();
    public static int Settle = 1200; // ms the head takes to arrive

    static readonly Dictionary<string, byte[]> Modes = new Dictionary<string, byte[]> {
        { "normal", new byte[] { 0, 0 } }, { "tracking", new byte[] { 1, 0 } }, { "whiteboard", new byte[] { 4, 1 } }, { "overhead", new byte[] { 5, 3 } }, { "deskview", new byte[] { 6, 0x10 } } };
    static readonly string[] Motors = { "zoom", "tilt", "pan" }; // in the order that works after an AI mode: it refuses to pan while the tilt is out of range
    static readonly string[] Picture = { "brightness", "contrast", "saturation", "sharpness", "warmth", "focus" };
    const string Asleep = "The webcam is asleep. It wakes when an app uses its picture, such as Discord or OBS.";

    readonly object gate = new object();
    IWebcam camera;
    readonly Timer idle;
    DateTime closedAt = DateTime.MinValue;
    bool awake, present;
    DateTime readAt = DateTime.MaxValue; // when to read its place again: on waking, and once the head has arrived
    string mode = "normal";
    bool looking; // tracking was asked for, and the camera has found nobody to follow
    readonly Dictionary<string, object> now = new Dictionary<string, object>();

    public WebcamService() : base("webcam", 2000) { idle = new Timer(delegate { lock (gate) Close(); }); }

    void Close()
    {
        if (camera == null) return;
        try { camera.Dispose(); } catch (Exception) { }
        camera = null; closedAt = DateTime.UtcNow;
    }
    // Kept for a moment after each use, so a held arrow does not open it again for every step.
    IWebcam Open()
    {
        if (camera == null) camera = Connect();
        idle.Change(3000, Timeout.Infinite);
        return camera;
    }

    protected override object Read()
    {
        lock (gate)
        {
            Look();
            if (awake && DateTime.UtcNow >= readAt) { readAt = DateTime.MaxValue; ReadAll(); }
            return Current();
        }
    }

    void Look()
    {
        var power = Powered();
        present = power != null;
        if (power != true) { Close(); awake = looking = false; mode = "normal"; now.Clear(); return; }
        // Opening the controls powers it for a few seconds too, so that alone does not count as being in use.
        if (!awake && camera == null && DateTime.UtcNow - closedAt > TimeSpan.FromSeconds(12)) { awake = true; readAt = DateTime.UtcNow; }
    }

    object Current()
    {
        if (!present) return J.O("present", false);
        var o = new Dictionary<string, object> { { "present", true }, { "awake", awake }, { "mode", mode }, { "looking", looking } };
        foreach (var x in now) o[x.Key] = x.Value;
        return o;
    }

    // Its place, and each picture setting with its limits. A reading outside the limits (an AI mode gives those) is left out.
    void ReadAll()
    {
        var c = Open();
        int said = c.Mode();
        if (said == 255) readAt = DateTime.UtcNow.AddMilliseconds(Settle); // still changing
        else if (said >= 0)
        {
            looking = said == 0 && mode == "tracking"; // it goes back to normal by itself when nobody is in view
            if (!looking) mode = Modes.Where(m => m.Value[0] == said).Select(m => m.Key).FirstOrDefault() ?? "normal";
        }
        foreach (var what in Motors) { int? v = Value(c, what); now[what] = v.HasValue ? (object)v.Value : null; }
        foreach (var what in Picture)
        {
            int min, max, v; bool auto;
            now[what] = c.Range(what, out min, out max) && c.Get(what, out v, out auto) ? J.O("value", v, "auto", auto, "min", min, "max", max) : null;
        }
    }
    static int? Value(IWebcam c, string what)
    {
        int min, max, v; bool auto;
        return c.Range(what, out min, out max) && c.Get(what, out v, out auto) && v >= min && v <= max ? (int?)v : null;
    }

    public override object Do(string action, object args)
    {
        lock (gate)
        {
            Look();
            if (!present) throw new InvalidOperationException("The webcam is not plugged in.");
            if (!awake) throw new InvalidOperationException(Asleep);
            var c = Open();
            switch (action)
            {
                case "state": break;
                case "step":
                {
                    var to = new Dictionary<string, int>();
                    foreach (var what in new[] { "pan", "tilt" }) { int by = (int)J.N(args, what); if (by != 0) to[what] = (Value(c, what) ?? 0) + Math.Max(-45, Math.Min(45, by)); }
                    Move(c, to);
                    break;
                }
                case "go":
                {
                    var to = new Dictionary<string, int>();
                    foreach (var what in Motors) if (J.Get(args, what) != null) to[what] = (int)J.N(args, what);
                    Move(c, to);
                    break;
                }
                case "centre": Move(c, new Dictionary<string, int> { { "pan", 0 }, { "tilt", 0 }, { "zoom", 100 } }); break;
                case "mode": SetMode(c, J.S(args, "value")); break;
                case "picture":
                {
                    var what = J.S(args, "what"); int min, max;
                    if (!Picture.Contains(what)) throw new ArgumentException("Unknown setting: " + what);
                    if (!c.Range(what, out min, out max) || !c.Set(what, Math.Max(min, Math.Min(max, (int)J.N(args, "value"))), J.B(args, "auto") && (what == "warmth" || what == "focus")))
                        throw new InvalidOperationException("The webcam did not take that setting.");
                    break;
                }
                default: throw new ArgumentException("Unknown action: " + action);
            }
            readAt = DateTime.MaxValue;
            ReadAll();
            if (readAt == DateTime.MaxValue) readAt = action == "state" ? DateTime.MaxValue : DateTime.UtcNow.AddMilliseconds(Settle);
            return Current();
        }
    }

    void SetMode(IWebcam c, string name)
    {
        byte[] m;
        if (!Modes.TryGetValue(name, out m)) throw new ArgumentException("Unknown mode: " + name);
        if (!c.Mode(m[0], m[1])) throw new InvalidOperationException("The webcam did not take that mode.");
        mode = name; looking = false;
    }

    // Moving by hand ends an AI mode first: it would only move the head back.
    void Move(IWebcam c, Dictionary<string, int> to)
    {
        if (mode != "normal") { SetMode(c, "normal"); Thread.Sleep(Settle); }
        // After an AI mode the readings can be far outside the limits, and then a move is refused until each is back inside.
        bool lost = Motors.Any(what => Value(c, what) == null);
        if (lost) foreach (var what in Motors) if (!to.ContainsKey(what) && Value(c, what) == null) to[what] = what == "zoom" ? 100 : 0;
        foreach (var what in Motors)
        {
            int min, max;
            if (!to.ContainsKey(what)) continue;
            if (!c.Range(what, out min, out max)) throw new InvalidOperationException("The webcam did not answer.");
            int value = Math.Max(min, Math.Min(max, to[what]));
            if (c.Set(what, value, false)) { if (lost) Thread.Sleep(Settle); continue; }
            Thread.Sleep(Settle);
            if (!c.Set(what, value, false)) throw new InvalidOperationException("The webcam did not move. Close and reopen its picture, then try again.");
        }
    }
}

partial class CenterpieceService
{
    static void RegisterWebcam()
    {
        Func<AddinContext, string> words = c =>
        {
            var s = c.Snap("webcam");
            return s == null || !J.B(s, "present") ? "Not connected" : !J.B(s, "awake") ? "Off" : J.S(s, "mode") == "normal" || J.S(s, "mode") == "" ? "On" : J.S(s, "mode") == "deskview" ? "DeskView" : char.ToUpper(J.S(s, "mode")[0]) + J.S(s, "mode").Substring(1);
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "webcam", Name = "Webcam: on or off", W = 240, H = 84, Wants = new[] { "webcam" }, Model = words,
            Draw = (c, g, r) =>
            {
                var said = words(c); float big = Math.Max(14, Math.Min(28, r.Height * 0.34f));
                c.Text(g, "Webcam", big * 0.55f, FontStyle.Regular, c.Theme.Dim, new RectangleF(r.X + 10, r.Y + 6, r.Width - 20, big), StringAlignment.Near);
                c.Text(g, said, big, FontStyle.Bold, said == "Off" || said == "Not connected" ? c.Theme.Dim : c.Theme.Accent, new RectangleF(r.X + 10, r.Y + 6 + big * 0.8f, r.Width - 20, big * 1.5f), StringAlignment.Near);
            }
        });
    }
}

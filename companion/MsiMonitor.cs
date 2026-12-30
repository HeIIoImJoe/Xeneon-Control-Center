using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

// ---------- MSI OLED monitor: picture profiles and OLED care over the monitor's own USB link ----------
// MSI monitors have a USB control channel (USB 1462:3FA4, interface usage page 0x0001) that MSI Gaming Intelligence
// uses. Frames are ASCII in a 64-byte output report with report id 1: a read is "58" + 5-character register + CR and
// is answered "5b" + register + 3 value characters + CR; a write is "5b" + register + value + CR, answered "56...".
// Register codes and value lists are from the open protocol notes of display-control-lite (MIT, RainbowGravity) and
// msi-mpg-271qr-control (storkme); no MSI code is used. The firmware does not guard against unsupported requests, so
// this only ever sends the reads and writes listed below, and writes only to the model they were checked on.
class MsiMonitorService : Service
{
    const string Product = "vid_1462&pid_3fa4";
    const int CheckedModel = 110; // MPG271QX / MPG271QRX QD-OLED (protocol V23), read live on 2026-12-15

    // name -> register, highest value, whether the value is a 3-digit number (else one '0'+v character)
    static readonly Dictionary<string, Tuple<string, int, bool>> settings = new Dictionary<string, Tuple<string, int, bool>> {
        { "brightness", T("00400", 100, true) }, { "contrast", T("00410", 100, true) },
        { "sharpness", T("00420", 5, false) }, { "colourTemp", T("00430", 3, false) }, { "input", T("00500", 3, false) },
        { "eyeCare", T("00310", 1, false) }, { "contrastEnhance", T("00340", 4, false) }, { "darkBoost", T("002B0", 3, false) },
        { "hdrProfile", T("004:0", 2, false) },
        { "pixelShift", T("00;00", 2, false) },
        { "stillDim", T("00;20", 1, false) }, { "stillStart", T("00;21", 1, false) }, { "stillFade", T("00;22", 1, false) }, { "stillLevel", T("00;23", 6, false) },
        { "logoDim", T("00;50", 1, false) }, { "logoLevel", T("00;51", 1, false) },
        { "taskbarDim", T("00;60", 1, false) }, { "taskbarLevel", T("00;61", 2, false) },
        { "barDim", T("00;70", 1, false) }, { "barLevel", T("00;71", 2, false) },
        { "reminder", T("00;90", 1, false) }, { "powerLed", T("008B0", 1, false) } };
    // Read only: the picture mode in use (0-5 game modes, 11-17 professional modes) and whether HDR is on.
    static readonly Dictionary<string, string> readOnly = new Dictionary<string, string> { { "mode", "00120" }, { "hdr", "00190" } };
    static Tuple<string, int, bool> T(string code, int max, bool number) { return Tuple.Create(code, max, number); }

    readonly object gate = new object();
    object identity; int model = -1;
    DateTime refreshedAt = DateTime.MinValue;
    string RefreshFile { get { return Path.Combine(Store.Dir, "msi-panel-refresh.txt"); } }

    public MsiMonitorService() : base("msi", 15000)
    {
        try { if (File.Exists(RefreshFile)) refreshedAt = DateTime.Parse(File.ReadAllText(RefreshFile).Trim(), null, System.Globalization.DateTimeStyles.RoundtripKind); } catch (Exception) { }
    }

    // All 24 values are read from the monitor once a minute, and at once after a change here or when its tile comes back on
    // screen; the turns between only look whether the cable is there.
    object last; DateTime readAt, turnAt; int most; // most: how many values it has answered at once
    internal static bool Due(DateTime readAt, DateTime turnAt, DateTime now) { return (now - readAt).TotalSeconds > 55 || (now - turnAt).TotalSeconds > 20; }

    protected override object Read()
    {
        if (!Hid.Present(Product)) { last = null; return J.O("present", false); }
        lock (gate)
        {
            var now = DateTime.UtcNow; var due = Due(readAt, turnAt, now); turnAt = now;
            if (last != null && !due) return last;
            last = null;
            using (var link = Link.Open())
            {
                if (link == null) return J.O("present", true, "busy", true);
                if (identity == null) identity = Identify(link);
                var values = new Dictionary<string, object>();
                foreach (var s in settings) { var v = link.Get(s.Value.Item1); if (v >= 0) values[s.Key] = v; }
                foreach (var s in readOnly) { var v = link.Get(s.Value); if (v >= 0) values[s.Key] = v; }
                readAt = now;
                var read = J.O("present", true, "id", identity, "canChange", model == CheckedModel, "values", values,
                    "later", later != null,
                    "refreshedAt", refreshedAt == DateTime.MinValue ? null : (object)refreshedAt.ToUniversalTime().ToString("o"));
                if (values.Count >= most) { last = read; most = values.Count; } // some did not answer: read again at the next turn
                return read;
            }
        }
    }

    object Identify(Link link)
    {
        var fw = link.Text("001<0"); var panel = link.Text("001?0"); var proto = link.Text("00150");
        var m = link.Raw("00140");
        model = m != null && m.Length >= 10 ? m[9] - '0' : -1;
        var name = model == 110 ? "MPG271QX QD-OLED" : model == 111 ? "MPG321URX QD-OLED" : model == 109 ? "MPG274URF QD" : "MSI monitor";
        if (panel != null && panel.Length > 1) panel = new string(panel.Substring(1).TakeWhile(ch => ch >= ' ' && ch < 0x7F).ToArray()).Trim(); // first character is its length
        return J.O("name", name, "model", model, "firmware", fw, "panel", panel, "protocol", proto);
    }

    // ---------- The panel refresh when the PC is locked: asked for once, run once ----------
    // Two minutes after locking, so a lock by mistake changes nothing; unlocked before then, it waits for the next lock.
    // Given up after a day, and not kept over a restart of this app.
    internal class Later { public DateTime Asked, Locked = DateTime.MinValue; }
    volatile Later later;
    internal static string Step(Later l, bool locked, DateTime now) // "wait", "run" or "over"
    {
        if ((now - l.Asked).TotalHours >= 24) return "over";
        if (!locked) { l.Locked = DateTime.MinValue; return "wait"; }
        if (l.Locked == DateTime.MinValue) l.Locked = now;
        return (now - l.Locked).TotalMinutes >= 2 ? "run" : "wait";
    }

    void WhenLocked()
    {
        var mine = later = new Later { Asked = DateTime.UtcNow };
        new Thread(() =>
        {
            while (later == mine)
            {
                Thread.Sleep(5000);
                Service f;
                var step = Step(mine, Program.Services.TryGetValue("foreground", out f) && J.B(f.Snapshot, "locked"), DateTime.UtcNow);
                if (later != mine || step == "wait") continue;
                later = null; last = null;
                if (step == "run") try { Do("panelRefresh", null); } catch (Exception e) { Log.Write("MSI monitor: the refresh after locking did not start: " + e.Message); }
                return;
            }
        }) { IsBackground = true, Name = "msi refresh later" }.Start();
    }

    public override object Do(string action, object a)
    {
        if (action == "refreshLater")
        {
            if (!J.B(a, "on")) later = null;
            else
            {
                if (!Hid.Present(Product)) throw new InvalidOperationException("The MSI monitor's USB cable is not connected to this PC.");
                if (model != CheckedModel) throw new InvalidOperationException("Changing settings is only enabled for the MPG271QX QD-OLED so far.");
                WhenLocked();
            }
            last = null; Refresh();
            return null;
        }
        if (!Hid.Present(Product)) throw new InvalidOperationException("The MSI monitor's USB cable is not connected to this PC.");
        lock (gate)
        {
            last = null;
            using (var link = Link.Open())
            {
                if (link == null) throw new InvalidOperationException("The monitor is busy (MSI Gaming Intelligence may be using it). Close it and try again.");
                if (identity == null) identity = Identify(link);
                if (model != CheckedModel) throw new InvalidOperationException("Changing settings is only enabled for the MPG271QX QD-OLED so far.");
                switch (action)
                {
                    case "set":
                        {
                            Tuple<string, int, bool> s;
                            if (!settings.TryGetValue(J.S(a, "what"), out s)) throw new ArgumentException("Unknown monitor setting.");
                            var v = (int)Math.Round(J.N(a, "value"));
                            if (v < 0 || v > s.Item2) throw new ArgumentException("That value is out of range.");
                            link.Set(s.Item1, v, s.Item3);
                            break;
                        }
                    case "mode": // 0-5 game modes (register 00200), 11-17 professional modes (register 00300, value - 10)
                        {
                            var v = (int)Math.Round(J.N(a, "value"));
                            if (v >= 0 && v <= 5) link.Set("00200", v, false);
                            else if (v >= 11 && v <= 17) link.Set("00300", v - 10, false);
                            else throw new ArgumentException("Unknown picture mode.");
                            break;
                        }
                    case "panelRefresh": // the monitor's own OLED panel refresh: the screen goes dark for about 6 minutes
                        link.Send("5b00;10001");
                        refreshedAt = DateTime.UtcNow;
                        try { File.WriteAllText(RefreshFile, refreshedAt.ToString("o")); } catch (Exception) { }
                        Log.Write("MSI monitor: panel refresh started");
                        break;
                    default: throw new ArgumentException("Unknown action: " + action);
                }
            }
        }
        Refresh();
        return null;
    }

    // One open connection to the monitor's control channel, held while MSI's own app is not mid-request.
    sealed class Link : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        struct Caps { public ushort Usage, UsagePage, InputLength, OutputLength, FeatureLength; [MarshalAs(UnmanagedType.ByValArray, SizeConst = 27)] public ushort[] Rest; }
        [DllImport("hid.dll")] static extern void HidD_GetHidGuid(out Guid id);
        [DllImport("hid.dll")] static extern bool HidD_GetPreparsedData(SafeFileHandle h, out IntPtr data);
        [DllImport("hid.dll")] static extern bool HidD_FreePreparsedData(IntPtr data);
        [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr data, out Caps caps);
        [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_Interface_List_SizeW(out int length, ref Guid id, string device, int flags);
        [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_Interface_ListW(ref Guid id, string device, char[] buffer, int length, int flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern SafeFileHandle CreateFileW(string path, uint access, int share, IntPtr sec, int mode, int flags, IntPtr t);

        FileStream stream; Mutex shared; int output; Task<int> pending; byte[] reply;

        public static Link Open()
        {
            // MSI Gaming Intelligence takes this mutex around each request; taking it too keeps the replies apart.
            Mutex m = null; bool mine = false;
            for (int i = 0; i < 100 && !mine; i++)
            {
                try { m = new Mutex(true, @"Global\MSIMonitorMacroKeyDetectorRunningFlag", out mine); } catch (Exception) { return null; }
                if (!mine) { m.Dispose(); m = null; Thread.Sleep(10); }
            }
            if (!mine) return null;
            Guid id; HidD_GetHidGuid(out id); int length;
            if (CM_Get_Device_Interface_List_SizeW(out length, ref id, null, 0) == 0)
            {
                var buffer = new char[length];
                if (CM_Get_Device_Interface_ListW(ref id, null, buffer, length, 0) == 0)
                    foreach (var path in new string(buffer).Split(new[] { '\0' }, StringSplitOptions.RemoveEmptyEntries).Where(p => p.IndexOf(Product, StringComparison.OrdinalIgnoreCase) >= 0))
                    {
                        var h = CreateFileW(path, 0xC0000000, 3, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
                        if (h.IsInvalid) continue;
                        IntPtr d; Caps c;
                        if (!HidD_GetPreparsedData(h, out d)) { h.Dispose(); continue; }
                        HidP_GetCaps(d, out c); HidD_FreePreparsedData(d);
                        if (c.UsagePage != 0x0001 || c.OutputLength != 64 || c.InputLength != 64) { h.Dispose(); continue; } // the other interface is the RGB lamp array
                        return new Link { stream = new FileStream(h, FileAccess.ReadWrite, c.InputLength, true), shared = m, output = c.OutputLength, reply = new byte[c.InputLength] };
                    }
            }
            m.ReleaseMutex(); m.Dispose();
            return null;
        }

        // Sends one frame and returns the reply that starts with expect, or null (the monitor also sends frames of its own).
        byte[] Ask(string frame, string expect)
        {
            var req = new byte[output]; req[0] = 1;
            var text = Encoding.ASCII.GetBytes(frame); Array.Copy(text, 0, req, 1, text.Length); req[1 + text.Length] = 0x0D;
            stream.Write(req, 0, req.Length); stream.Flush();
            var until = DateTime.UtcNow.AddMilliseconds(600);
            while (DateTime.UtcNow < until)
            {
                if (pending == null) pending = stream.ReadAsync(reply, 0, reply.Length);
                if (!pending.Wait(Math.Max(1, (int)(until - DateTime.UtcNow).TotalMilliseconds))) return null; // left open: the next request picks up a late reply
                pending = null;
                var got = reply.Skip(1).TakeWhile(b => b != 0x0D).ToArray();
                if (Encoding.ASCII.GetString(got.Take(expect.Length).ToArray()) == expect) return got;
            }
            return null;
        }

        public byte[] Raw(string code) { return Ask("58" + code, "5b" + code); }
        public string Text(string code) { var r = Raw(code); return r == null ? null : Encoding.ASCII.GetString(r.Skip(7).ToArray()); }
        public int Get(string code)
        {
            var r = Raw(code);
            if (r == null || r.Length < 10) return -1;
            int v = 0;
            for (int i = 7; i <= 9; i++) { var c = r[i] - '0'; if (c < 0 || c > 9 && i < 9) return -1; v = v * 10 + c; }
            return v;
        }
        public void Set(string code, int value, bool number)
        {
            Send("5b" + code + (number ? value.ToString("000") : "00" + (char)('0' + value)));
            Thread.Sleep(60);
            for (int i = 0; i < 6; i++) { if (Get(code) == value) return; Thread.Sleep(40); }
            throw new InvalidOperationException("The monitor did not take the change.");
        }
        public void Send(string frame) { if (Ask(frame, "56") == null) Thread.Sleep(150); }

        public void Dispose()
        {
            try { stream.Dispose(); } catch (Exception) { }
            try { shared.ReleaseMutex(); } catch (Exception) { }
            shared.Dispose();
        }
    }
}

using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

// ---------- USB devices with a vendor control channel ----------

static class Hid
{
    [StructLayout(LayoutKind.Sequential)]
    struct Caps
    {
        public ushort Usage, UsagePage, InputLength, OutputLength, FeatureLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 27)] public ushort[] Rest;
    }

    [DllImport("hid.dll")] static extern void HidD_GetHidGuid(out Guid id);
    [DllImport("hid.dll")] static extern bool HidD_GetPreparsedData(SafeFileHandle h, out IntPtr data);
    [DllImport("hid.dll")] static extern bool HidD_FreePreparsedData(IntPtr data);
    [DllImport("hid.dll")] static extern int HidP_GetCaps(IntPtr data, out Caps caps);
    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_Interface_List_SizeW(out int length, ref Guid id, string device, int flags);
    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_Interface_ListW(ref Guid id, string device, char[] buffer, int length, int flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, int share, IntPtr security, int mode, int flags, IntPtr template);

    // Whether any device whose path contains this text (e.g. "vid_361d&pid_0202") is plugged in. Only lists devices; opens none.
    public static bool Present(string product) { return Present(product, Devices()); }
    // With a list from Devices(), for several checks at once (one listing instead of one each).
    public static bool Present(string product, string devices) { return devices.IndexOf(product, StringComparison.OrdinalIgnoreCase) >= 0; }
    // Every HID device path, as one string ("" if Windows cannot say).
    public static string Devices()
    {
        Guid id; HidD_GetHidGuid(out id);
        int length;
        if (CM_Get_Device_Interface_List_SizeW(out length, ref id, null, 0) != 0) return "";
        var buffer = new char[length];
        if (CM_Get_Device_Interface_ListW(ref id, null, buffer, length, 0) != 0) return "";
        return new string(buffer);
    }

    // Opens the control channel of the first matching device, or returns null when it is not plugged in.
    public static FileStream Open(string[] products, out int input, out int output)
    {
        input = output = 0;
        Guid id; HidD_GetHidGuid(out id);
        int length;
        if (CM_Get_Device_Interface_List_SizeW(out length, ref id, null, 0) != 0) return null;
        var buffer = new char[length];
        if (CM_Get_Device_Interface_ListW(ref id, null, buffer, length, 0) != 0) return null;
        foreach (var path in new string(buffer).Split(new[] { '\0' }, StringSplitOptions.RemoveEmptyEntries)
            .Where(p => products.Any(x => p.IndexOf(x, StringComparison.OrdinalIgnoreCase) >= 0)))
        {
            var handle = CreateFileW(path, 0xC0000000, 3, IntPtr.Zero, 3, 0x40000000, IntPtr.Zero);
            if (handle.IsInvalid) continue; // Windows keeps pointers and keyboards to itself
            Caps caps;
            IntPtr data;
            if (!HidD_GetPreparsedData(handle, out data)) { handle.Dispose(); continue; }
            HidP_GetCaps(data, out caps);
            HidD_FreePreparsedData(data);
            if (caps.UsagePage != 0xFF00 || caps.OutputLength < 4 || caps.InputLength < 8) { handle.Dispose(); continue; }
            input = caps.InputLength; output = caps.OutputLength;
            return new FileStream(handle, FileAccess.ReadWrite, caps.InputLength, true);
        }
        return null;
    }
}
// Finalmouse Starlight X battery, asked for the same way Finalmouse's xpanel site does.
// Only the three read-only requests below are ever sent, and only to these products
// (the Centerpiece keyboard shares the maker's id and must be left alone).
static class Finalmouse
{
    const byte Charging = 37, Status = 38, Voltage = 5;
    static readonly string[] products = { "vid_361d&pid_0300", "vid_361d&pid_0310", "vid_361d&pid_0301", "vid_361d&pid_0311" };

    public class Level { public double Percent; public bool Charging; }

    // Connected is false when no SLX is plugged in. Returns null when the mouse is asleep or off.
    public static Level Read(out bool connected)
    {
        int input, output;
        using (var stream = Hid.Open(products, out input, out output))
        {
            connected = stream != null;
            if (stream == null) return null;
            Task<int> pending = null;
            var reply = new byte[input];
            var status = Ask(stream, output, Status, reply, ref pending);
            double percent;
            if (status != null && status.Length >= 3 && status[0] <= 100) percent = status[0];
            else
            {
                var volts = Ask(stream, output, Voltage, reply, ref pending); // older mouse firmware
                if (volts == null || volts.Length < 2) return null;
                int mv = volts[0] | volts[1] << 8;
                if (mv == 0 || mv == 65535) return null;
                percent = FromVoltage(mv / 1000.0);
            }
            var charging = Ask(stream, output, Charging, reply, ref pending);
            return new Level { Percent = percent, Charging = charging != null && charging.Length > 0 && charging[0] == 1 };
        }
    }
    // A read that got no answer stays open, so the next request picks it up instead of losing its reply.
    static byte[] Ask(FileStream stream, int length, byte command, byte[] reply, ref Task<int> pending)
    {
        var request = new byte[length];
        request[0] = 1; request[1] = 2; request[2] = (byte)(0x80 | command);
        stream.Write(request, 0, request.Length);
        stream.Flush();

        var until = DateTime.UtcNow.AddMilliseconds(700);
        while (DateTime.UtcNow < until)
        {
            if (pending == null)
            {
                pending = stream.ReadAsync(reply, 0, reply.Length);
                pending.ContinueWith(t => { var seen = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
            }
            if (!pending.Wait(Math.Max(1, (int)(until - DateTime.UtcNow).TotalMilliseconds))) return null;
            pending = null;
            if (reply[0] == 2 && (reply[2] & 127) == command && 4 + reply[3] <= reply.Length)
                return reply.Skip(4).Take(reply[3]).ToArray();
        }
        return null;
    }

    static double FromVoltage(double v)
    {
        double[] volts = { 3, 3.62, 3.66, 3.74, 3.88, 4.17, 4.38 }, levels = { 0, 5, 10, 25, 50, 75, 100 };
        if (v <= volts[0]) return 0;
        for (int i = 1; i < volts.Length; i++)
            if (v <= volts[i]) return Math.Round(levels[i - 1] + (levels[i] - levels[i - 1]) * (v - volts[i - 1]) / (volts[i] - volts[i - 1]));
        return 100;
    }
}

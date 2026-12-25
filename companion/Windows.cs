using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using Windows.Devices.Bluetooth;
using Windows.Devices.Enumeration;
using Windows.Devices.Radios;
using Windows.Networking.Connectivity;
using Windows.Networking.NetworkOperators;

// ---------- Readings: CPU, memory, disks, network, ping, batteries, busiest apps ----------

class SystemService : Service
{
    const string BatteryKey = "{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2";
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly Dictionary<int, long> cpuTimes = new Dictionary<int, long>();
    long idle, busy, received, sent;
    double netAt, slowAt = -1e9, pingAt = -1e9, procAt = -1e9;
    object[] batteries = new object[0], top = new object[0];
    double ping = -1;

    public SystemService() : base("system", 1000) { }

    [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref MemoryStatus m);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr h, out long created, out long exited, out long kernel, out long user);
    [StructLayout(LayoutKind.Sequential)]
    struct MemoryStatus { public int Length, Load; public ulong Total, Free, A, B, C, D, E; }

    static object Metric(string id, string name, double value, string unit, double max = 0)
    {
        return J.O("id", id, "name", name, "value", Math.Round(value, 1), "unit", unit, "max", Math.Round(max, 1));
    }

    protected override object Read()
    {
        var m = new List<object>();
        double now = clock.Elapsed.TotalSeconds;

        long i, k, u; GetSystemTimes(out i, out k, out u);
        long total = k + u - busy, idled = i - idle;
        if (busy != 0 && total > 0) m.Add(Metric("cpu", "CPU load", 100.0 * (total - idled) / total, "%", 100));
        idle = i; busy = k + u;

        var mem = new MemoryStatus { Length = 64 }; GlobalMemoryStatusEx(ref mem);
        m.Add(Metric("ram", "Memory", mem.Load, "%", 100));
        m.Add(Metric("ramGb", "Memory used", (mem.Total - mem.Free) / 1073741824.0, "GB", mem.Total / 1073741824.0));

        long r = 0, s = 0;
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (n.OperationalStatus != OperationalStatus.Up || n.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            if (n.GetIPProperties().GatewayAddresses.Count == 0) continue;
            var stats = n.GetIPStatistics(); r += stats.BytesReceived; s += stats.BytesSent;
        }
        if (netAt > 0 && r >= received && s >= sent)
        {
            m.Add(Metric("down", "Download", (r - received) * 8 / 1e6 / (now - netAt), "Mbps"));
            m.Add(Metric("up", "Upload", (s - sent) * 8 / 1e6 / (now - netAt), "Mbps"));
        }
        received = r; sent = s; netAt = now;

        if (now - pingAt > 3)
        {
            pingAt = now;
            try { using (var p = new Ping()) { var reply = p.Send("1.1.1.1", 1000); ping = reply.Status == IPStatus.Success ? reply.RoundtripTime : -1; } }
            catch (PingException) { ping = -1; }
        }
        if (ping >= 0) m.Add(Metric("ping", "Ping", ping, "ms"));
        if (now - procAt > 3) { top = TopApps(now - procAt); procAt = now; }
        if (now - slowAt > 60) { slowAt = now; batteries = Batteries(); }

        foreach (var d in DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed && d.IsReady))
            m.Add(Metric("disk:" + d.Name[0], d.Name[0] + ": used", (d.TotalSize - d.TotalFreeSpace) / 1e9, "GB", d.TotalSize / 1e9));
        var buds = BudsService.Instance;
        m.AddRange(buds == null ? batteries : batteries.Where(b => !buds.Owns(J.S(b, "name"))));
        if (buds != null) m.AddRange(buds.Metrics());
        m.Add(Metric("uptime", "Uptime", TimeSpan.FromMilliseconds(GetTickCount64()).TotalHours, "h"));
        return J.O("metrics", m.ToArray(), "top", top);
    }

    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();

    object[] TopApps(double seconds)
    {
        var used = new Dictionary<string, double>();
        var alive = new HashSet<int>();
        foreach (var p in Process.GetProcesses())
            using (p)
            {
                if (p.Id == 0) continue;
                var h = OpenProcess(0x1000, false, p.Id);
                if (h == IntPtr.Zero) continue;
                long a, b, k, u, before;
                if (GetProcessTimes(h, out a, out b, out k, out u))
                {
                    alive.Add(p.Id);
                    double sum; used.TryGetValue(p.ProcessName, out sum);
                    if (cpuTimes.TryGetValue(p.Id, out before)) used[p.ProcessName] = sum + Math.Max(0, k + u - before) / 1e7;
                    cpuTimes[p.Id] = k + u;
                }
                CloseHandle(h);
            }
        foreach (var gone in cpuTimes.Keys.Where(id => !alive.Contains(id)).ToList()) cpuTimes.Remove(gone);
        return used.OrderByDescending(x => x.Value).Take(8)
            .Select(x => J.O("name", x.Key, "value", Math.Round(100 * x.Value / seconds / Environment.ProcessorCount, 1))).ToArray();
    }

    static Finalmouse.Level mouse;

    static void AddMouse(List<object> list)
    {
        try
        {
            bool connected;
            mouse = Finalmouse.Read(out connected) ?? (connected ? mouse : null); // asleep: keep the last level
        }
        catch (Exception e) { Log.Write("mouse battery: " + e.Message); }
        if (mouse != null) list.Add(Metric("bat:finalmouse", mouse.Charging ? "Finalmouse SLX (charging)" : "Finalmouse SLX", mouse.Percent, "%", 100));
    }

    static object[] Batteries()
    {
        var found = new Dictionary<string, double>();
        var devices = Rt.Wait(DeviceInformation.FindAllAsync("System.Devices.ClassGuid:=\"{e0cbf06c-cd8b-4647-bb8a-263b43f0f974}\" AND System.Devices.Present:=System.StructuredQueryType.Boolean#True",
            new List<string> { BatteryKey }, DeviceInformationKind.Device), 20000);
        foreach (var d in devices)
        {
            object v;
            if (!d.Properties.TryGetValue(BatteryKey, out v) || v == null) continue;
            double level = Convert.ToDouble(v), seen;
            // Earbuds can report twice; show the lower one.
            found[d.Name] = found.TryGetValue(d.Name, out seen) ? Math.Min(seen, level) : level;
        }
        var list = found.Select(f => Metric("bat:" + f.Key, f.Key, f.Value, "%", 100)).ToList();
        AddMouse(list);
        var pc = SystemInformation.PowerStatus;
        if ((pc.BatteryChargeStatus & (BatteryChargeStatus.NoSystemBattery | BatteryChargeStatus.Unknown)) == 0)
            list.Add(Metric("bat:pc", pc.PowerLineStatus == PowerLineStatus.Online ? "PC (charging)" : "PC", pc.BatteryLifePercent * 100, "%", 100));
        return list.ToArray();
    }

}

// ---------- Wi-Fi, Bluetooth and mobile hotspot ----------

class NetworkService : Service
{
    public NetworkService() : base("network", 3000) { }

    static Radio Find(RadioKind kind)
    {
        return Rt.Wait(Radio.GetRadiosAsync()).FirstOrDefault(r => r.Kind == kind);
    }

    static NetworkOperatorTetheringManager Hotspot()
    {
        var profile = NetworkInformation.GetInternetConnectionProfile();
        return profile == null ? null : NetworkOperatorTetheringManager.CreateFromConnectionProfile(profile);
    }

    static object Status(Radio r) { return r == null ? null : (object)(r.State == RadioState.On); }

    protected override object Read()
    {
        var profile = NetworkInformation.GetInternetConnectionProfile();
        object hotspot = null; string hotspotName = "", clients = "";
        try
        {
            var h = Hotspot();
            if (h != null)
            {
                hotspot = h.TetheringOperationalState == TetheringOperationalState.On;
                hotspotName = h.GetCurrentAccessPointConfiguration().Ssid;
                clients = h.ClientCount.ToString();
            }
        }
        catch (Exception) { } // no hotspot support on this connection
        return J.O("wifi", Status(Find(RadioKind.WiFi)), "bluetooth", Status(Find(RadioKind.Bluetooth)), "hotspot", hotspot,
            "hotspotName", hotspotName, "hotspotClients", clients, "connection", profile == null ? "Offline" : profile.ProfileName,
            "viaWifi", profile != null && profile.IsWlanConnectionProfile);
    }

    static string Netsh(string args)
    {
        using (var p = Process.Start(new ProcessStartInfo("netsh", args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8 }))
        {
            var text = p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            return text;
        }
    }

    public override object Do(string action, object a)
    {
        bool on = J.B(a, "value");
        switch (action)
        {
            case "wifi":
            case "bluetooth":
                Rt.Wait(Radio.RequestAccessAsync());
                var radio = Find(action == "wifi" ? RadioKind.WiFi : RadioKind.Bluetooth);
                if (radio == null) throw new InvalidOperationException("This PC has no " + action + ".");
                return Rt.Wait(radio.SetStateAsync(on ? RadioState.On : RadioState.Off)).ToString();
            case "hotspot":
                var h = Hotspot();
                if (h == null) throw new InvalidOperationException("No internet connection to share.");
                var result = Rt.Wait(on ? h.StartTetheringAsync() : h.StopTetheringAsync(), 20000);
                if (result.Status != TetheringOperationStatus.Success) throw new InvalidOperationException("Hotspot: " + result.Status);
                return null;
            case "networks":
                var known = new HashSet<string>(Regex.Matches(Netsh("wlan show profiles"), @"(?m)^\s+[^:\r\n]+ : (.+?)\r?$").Cast<Match>().Select(m => m.Groups[1].Value.Trim()));
                return Regex.Matches(Netsh("wlan show networks"), @"(?m)^SSID \d+ : (.+?)\r?$").Cast<Match>().Select(m => m.Groups[1].Value.Trim())
                    .Where(n => n != "").Distinct().OrderByDescending(n => known.Contains(n)).Select(n => J.O("name", n, "known", known.Contains(n))).ToArray();
            case "join":
                var name = J.S(a, "name");
                if (name.IndexOfAny(new[] { '"', '\r', '\n' }) >= 0) throw new ArgumentException("Unsupported network name.");
                Netsh("wlan connect name=\"" + name + "\"");
                return null;
            case "devices":
                var props = new List<string> { "System.Devices.Aep.IsConnected" };
                return new[] { BluetoothDevice.GetDeviceSelectorFromPairingState(true), BluetoothLEDevice.GetDeviceSelectorFromPairingState(true) }
                    .SelectMany(q => Rt.Wait(DeviceInformation.FindAllAsync(q, props), 15000)).GroupBy(d => d.Name)
                    .Select(g => J.O("name", g.Key, "connected", g.Any(d => { object v; return d.Properties.TryGetValue(props[0], out v) && v is bool && (bool)v; })))
                    .OrderByDescending(d => J.B(d, "connected")).ToArray();
        }
        return base.Do(action, a);
    }
}

// ---------- Monitor brightness, inputs and Night light ----------

class DisplayService : Service
{
    const string NightKey = @"Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate";
    static readonly Dictionary<int, string> inputNames = new Dictionary<int, string> {
        { 1, "VGA" }, { 3, "DVI 1" }, { 4, "DVI 2" }, { 15, "DisplayPort 1" }, { 16, "DisplayPort 2" }, { 17, "HDMI 1" }, { 18, "HDMI 2" }, { 27, "USB-C" } };
    readonly Dictionary<string, string> names = new Dictionary<string, string>();
    readonly Dictionary<string, int[]> inputs = new Dictionary<string, int[]>();
    readonly object gate = new object(); // monitors answer one request at a time
    object[] monitors = new object[0];
    DateTime monitorsAt;

    public DisplayService() : base("display", 2000) { }

    delegate bool MonitorProc(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Physical { public IntPtr Handle; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Text; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct MonitorInfo { public int Size; public int L, T, R, B, WL, WT, WR, WB; public int Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DisplayDevice
    {
        public int Size;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Text;
        public int Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Id;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Key;
    }
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorProc proc, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MonitorInfo info);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplayDevices(string device, int i, ref DisplayDevice d, int flags);
    [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr m, out int count);
    [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr m, int count, [Out] Physical[] list);
    [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(int count, Physical[] list);
    [DllImport("dxva2.dll")] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr h, byte code, IntPtr type, out int value, out int max);
    [DllImport("dxva2.dll")] static extern bool SetVCPFeature(IntPtr h, byte code, int value);
    [DllImport("dxva2.dll")] static extern bool GetCapabilitiesStringLength(IntPtr h, out int length);
    [DllImport("dxva2.dll", CharSet = CharSet.Ansi)] static extern bool CapabilitiesRequestAndCapabilitiesReply(IntPtr h, StringBuilder text, int length);

    string NameOf(string device)
    {
        string name;
        if (names.TryGetValue(device, out name)) return name;
        name = device.TrimStart('\\', '.');
        var d = new DisplayDevice { Size = Marshal.SizeOf(typeof(DisplayDevice)) };
        if (EnumDisplayDevices(device, 0, ref d, 1))
        {
            var id = d.Id.Replace(@"\\?\", "").Split('{')[0].TrimEnd('#').Replace('#', '\\');
            using (var search = new ManagementObjectSearcher(@"root\wmi", "SELECT InstanceName, UserFriendlyName FROM WmiMonitorID"))
                foreach (ManagementObject o in search.Get())
                {
                    var chars = o["UserFriendlyName"] as ushort[];
                    if (chars != null && ((string)o["InstanceName"]).StartsWith(id, StringComparison.OrdinalIgnoreCase))
                        name = new string(chars.TakeWhile(c => c != 0).Select(c => (char)c).ToArray());
                }
        }
        return names[device] = name;
    }

    void Each(Action<string, IntPtr> visit)
    {
        lock (gate)
        {
            var handles = new List<IntPtr>();
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (m, dc, r, x) => { handles.Add(m); return true; }, IntPtr.Zero);
            foreach (var m in handles)
            {
                var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
                int count;
                if (!GetMonitorInfo(m, ref info) || !GetNumberOfPhysicalMonitorsFromHMONITOR(m, out count) || count == 0) continue;
                var list = new Physical[count];
                if (!GetPhysicalMonitorsFromHMONITOR(m, count, list)) continue;
                try { visit(info.Device, list[0].Handle); }
                finally { DestroyPhysicalMonitors(count, list); }
            }
        }
    }

    static byte[] Night() { using (var k = Registry.CurrentUser.OpenSubKey(NightKey)) return k == null ? null : k.GetValue("Data") as byte[]; }

    // Told when the owner sets a screen's brightness themself ("" = every screen), so the idle screen keeps their choice.
    public static event Action<string> BrightnessSet;

    // One monitor's DDC brightness now in percent, or null when it does not answer (no DDC/CI, or just waking up).
    public double? BrightnessOf(string device)
    {
        double? found = null;
        Each((id, h) =>
        {
            int value, max;
            if (id == device && GetVCPFeatureAndVCPFeatureReply(h, 0x10, IntPtr.Zero, out value, out max) && max > 0) found = Math.Round(100.0 * value / max);
        });
        return found;
    }

    // Sets one monitor's brightness; false when it did not take it.
    public bool SetBrightness(string device, double percent)
    {
        bool ok = false;
        percent = Math.Max(0, Math.Min(100, percent));
        Each((id, h) =>
        {
            int value, max;
            if (id != device || !GetVCPFeatureAndVCPFeatureReply(h, 0x10, IntPtr.Zero, out value, out max) || max <= 0) return;
            ok = SetVCPFeature(h, 0x10, (int)Math.Round(percent * max / 100));
            if (ok) monitors = monitors.Select(m => J.S(m, "id") == id ? J.O("id", id, "name", NameOf(id), "brightness", percent) : m).ToArray();
        });
        return ok;
    }

    protected override object Read()
    {
        // Rarely: asking monitors for their settings can cause a stutter in games.
        if ((DateTime.Now - monitorsAt).TotalMinutes > 15)
        {
            var list = new List<object>();
            Each((id, h) =>
            {
                int value, max;
                bool ok = GetVCPFeatureAndVCPFeatureReply(h, 0x10, IntPtr.Zero, out value, out max) && max > 0;
                list.Add(J.O("id", id, "name", NameOf(id), "brightness", ok ? (object)Math.Round(100.0 * value / max) : null));
            });
            monitors = list.ToArray();
            monitorsAt = DateTime.Now;
        }
        var night = Night();
        return J.O("monitors", monitors, "nightLight", night != null && night.Length > 18 ? (object)(night[18] == 0x15) : null);
    }

    public override object Do(string action, object a)
    {
        var target = J.S(a, "id"); // empty means every monitor
        switch (action)
        {
            case "brightness":
                var percent = Math.Max(0, Math.Min(100, J.N(a, "value")));
                Each((id, h) =>
                {
                    int value, max;
                    if (target != "" && id != target) return;
                    if (!GetVCPFeatureAndVCPFeatureReply(h, 0x10, IntPtr.Zero, out value, out max)) return;
                    SetVCPFeature(h, 0x10, (int)Math.Round(percent * max / 100));
                    monitors = monitors.Select(m => J.S(m, "id") == id ? J.O("id", id, "name", NameOf(id), "brightness", percent) : m).ToArray();
                });
                var told = BrightnessSet;
                if (told != null) told(target);
                return null;
            case "inputs":
                var found = new List<object>();
                Each((id, h) =>
                {
                    int[] codes;
                    if (!inputs.TryGetValue(id, out codes))
                    {
                        int length; codes = new int[0];
                        if (GetCapabilitiesStringLength(h, out length) && length > 0)
                        {
                            var text = new StringBuilder(length);
                            if (CapabilitiesRequestAndCapabilitiesReply(h, text, length))
                            {
                                var m = Regex.Match(text.ToString(), @"\b60\s*\(([0-9A-Fa-f ]+)\)");
                                if (m.Success) codes = m.Groups[1].Value.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries).Select(c => Convert.ToInt32(c, 16)).ToArray();
                                inputs[id] = codes;
                            }
                        }
                    }
                    int now, max;
                    GetVCPFeatureAndVCPFeatureReply(h, 0x60, IntPtr.Zero, out now, out max);
                    foreach (var code in codes)
                        found.Add(J.O("id", id, "monitor", NameOf(id), "code", code, "name", inputNames.ContainsKey(code) ? inputNames[code] : "Input " + code, "active", (now & 255) == code));
                });
                return found.ToArray();
            case "input":
                Each((id, h) => { if (id == target) SetVCPFeature(h, 0x60, (int)J.N(a, "code")); });
                return null;
            case "nightLight": SetNight(J.B(a, "value")); return null;
            case "screens":
                // Asked for when the screen menu opens: each monitor's brightness and contrast now.
                var each = new List<object>();
                Each((id, h) =>
                {
                    int b, bMax, c, cMax;
                    bool hasB = GetVCPFeatureAndVCPFeatureReply(h, 0x10, IntPtr.Zero, out b, out bMax) && bMax > 0;
                    bool hasC = GetVCPFeatureAndVCPFeatureReply(h, 0x12, IntPtr.Zero, out c, out cMax) && cMax > 0;
                    each.Add(J.O("id", id, "name", NameOf(id), "brightness", hasB ? (object)Math.Round(100.0 * b / bMax) : null,
                        "contrast", hasC ? (object)Math.Round(100.0 * c / cMax) : null));
                });
                monitors = each.Select(m => J.O("id", J.S(m, "id"), "name", J.S(m, "name"), "brightness", J.Get(m, "brightness"))).ToArray();
                monitorsAt = DateTime.Now;
                return each.ToArray();
            case "contrast":
                var level = Math.Max(0, Math.Min(100, J.N(a, "value")));
                Each((id, h) =>
                {
                    int value, max;
                    if (target != "" && id != target) return;
                    if (GetVCPFeatureAndVCPFeatureReply(h, 0x12, IntPtr.Zero, out value, out max) && max > 0) SetVCPFeature(h, 0x12, (int)Math.Round(level * max / 100));
                });
                return null;
            case "hdr": Keys.Press(new ushort[] { 0x5B, 0x12, 0x42 }); return null; // Windows' own Win+Alt+B
            case "sleep": PostMessage((IntPtr)0xFFFF, 0x0112, (IntPtr)0xF170, (IntPtr)2); return null; // every screen off until the mouse moves
        }
        return base.Do(action, a);
    }

    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);

    // Windows has no public Night light switch; this edits the setting the Settings app writes.
    static void SetNight(bool on)
    {
        var data = Night();
        if (data == null || data.Length < 41) throw new InvalidOperationException("Turn Night light on once in Windows Settings first.");
        if ((data[18] == 0x15) == on) return;
        byte[] next;
        if (on)
        {
            next = new byte[data.Length + 2];
            Array.Copy(data, 0, next, 0, 23);
            next[23] = 0x10; next[24] = 0x00;
            Array.Copy(data, 23, next, 25, data.Length - 23);
            next[18] = 0x15;
        }
        else
        {
            next = new byte[data.Length - 2];
            Array.Copy(data, 0, next, 0, 23);
            Array.Copy(data, 25, next, 23, data.Length - 25);
            next[18] = 0x13;
        }
        for (int i = 10; i < 15; i++) if (next[i] != 0xff) { next[i]++; break; }
        using (var k = Registry.CurrentUser.OpenSubKey(NightKey, true)) k.SetValue("Data", next, RegistryValueKind.Binary);
    }
}

// ---------- iCUE's own sensors, passed along by the widget so the editor can list them ----------

class SensorService : Service
{
    object list;
    DateTime at;
    public SensorService() : base("sensors", 1000) { }
    protected override object Read() { return (DateTime.Now - at).TotalSeconds < 15 ? list : null; }
    public override object Do(string action, object a)
    {
        if (action != "push") return base.Do(action, a);
        list = J.Get(a, "list"); at = DateTime.Now;
        Remember(list as object[]);
        return null;
    }

    // iCUE's sensor names, kept in data\icue-sensors.json, so tiles made with iCUE readings can be matched to the
    // companion's own readings once the panel runs without iCUE (aliases in metrics(), core.js).
    static readonly string namesFile = System.IO.Path.Combine(Store.Dir, "icue-sensors.json");
    static Dictionary<string, object> names;
    public static Dictionary<string, object> Copy() { lock (namesFile) return new Dictionary<string, object>(Names); }
    public static Dictionary<string, object> Names
    {
        get
        {
            if (names == null)
                try { names = System.IO.File.Exists(namesFile) ? J.Parse(System.IO.File.ReadAllText(namesFile)) as Dictionary<string, object> : null; } catch (Exception) { }
            return names ?? (names = new Dictionary<string, object>());
        }
    }

    static void Remember(object[] pushed)
    {
        if (pushed == null) return;
        lock (namesFile) {
        bool changed = false;
        foreach (var m in pushed)
        {
            var id = J.S(m, "id"); var label = J.S(m, "name") + " " + J.S(m, "unit");
            if (id == "" || (Names.ContainsKey(id) && (string)Names[id] == label)) continue;
            Names[id] = label; changed = true;
        }
        if (changed) try { System.IO.File.WriteAllText(namesFile, J.Text(Names)); } catch (Exception) { }
        }
    }
}

// ---------- Power and keep awake ----------

class PowerService : Service
{
    volatile bool awake;
    public override bool AlwaysOn { get { return true; } } // keep-awake is renewed here; it costs nothing

    public PowerService() : base("power", 5000) { }

    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    [DllImport("user32.dll")] static extern bool LockWorkStation();
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);

    // The request belongs to the thread that makes it, so it is set on this service's own thread.
    protected override object Read()
    {
        SetThreadExecutionState(awake ? 0x80000003 : 0x80000000);
        return J.O("awake", awake);
    }

    static void Shutdown(string args) { Process.Start(new ProcessStartInfo("shutdown", args) { UseShellExecute = false, CreateNoWindow = true }); }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "awake": awake = J.B(a, "value"); return null;
            case "lock": LockWorkStation(); return null;
            case "screenOff": PostMessage(new IntPtr(0xffff), 0x112, new IntPtr(0xF170), new IntPtr(2)); return null;
            case "sleep": Application.SetSuspendState(PowerState.Suspend, false, false); return null;
            case "signOut": Shutdown("/l"); return null;
            case "restart": Shutdown("/r /t 0"); return null;
            case "shutDown": Shutdown("/s /t 0"); return null;
        }
        return base.Do(action, a);
    }
}

// ---------- Custom buttons, sliders, sequences and rules ----------

class ActionService : Service
{
    static readonly Dictionary<string, byte> keys = new Dictionary<string, byte> {
        { "ctrl", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 }, { "win", 0x5B }, { "enter", 0x0D }, { "esc", 0x1B }, { "tab", 0x09 }, { "space", 0x20 },
        { "backspace", 0x08 }, { "delete", 0x2E }, { "insert", 0x2D }, { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 },
        { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 }, { "printscreen", 0x2C }, { "pause", 0x13 },
        { "playpause", 0xB3 }, { "nexttrack", 0xB0 }, { "prevtrack", 0xB1 }, { "volumeup", 0xAF }, { "volumedown", 0xAE }, { "mute", 0xAD },
        { "`", 0xC0 }, { "-", 0xBD }, { "=", 0xBB }, { "[", 0xDB }, { "]", 0xDD }, { "\\", 0xDC }, { ";", 0xBA }, { "'", 0xDE }, { ",", 0xBC }, { ".", 0xBE }, { "/", 0xBF } };
    readonly Dictionary<string, DateTime> lastRun = new Dictionary<string, DateTime>();

    public ActionService() : base("actions", 60000) { }
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, int flags, IntPtr extra);
    protected override object Read() { return null; }

    public override object Do(string action, object a)
    {
        if (action != "run") return base.Do(action, a);

        // The same rule may be watched by several open panels; only the first one in each period counts.
        var rule = J.S(a, "rule");
        if (rule != "")
            lock (lastRun)
            {
                DateTime last;
                if (lastRun.TryGetValue(rule, out last) && (DateTime.Now - last).TotalSeconds < Math.Max(5, J.N(a, "cooldown"))) return false;
                lastRun[rule] = DateTime.Now;
            }
        foreach (var step in J.A(a, "steps")) Run(step, J.S(a, "value"));
        return true;
    }

    void Run(object step, string value)
    {
        var text = J.S(step, "text");
        switch (J.S(step, "kind"))
        {
            case "open": Process.Start(new ProcessStartInfo(Environment.ExpandEnvironmentVariables(text.Trim().Trim('"')), J.S(step, "args")) { UseShellExecute = true }); break;
            case "keys": Press(text); break;
            case "wait": Thread.Sleep((int)(Math.Max(0, Math.Min(60, J.N(step, "seconds"))) * 1000)); break;
            case "powershell":
                var script = Convert.ToBase64String(Encoding.Unicode.GetBytes("$value = $env:CC_VALUE\n" + text));
                var info = new ProcessStartInfo("powershell", "-NoProfile -ExecutionPolicy Bypass -EncodedCommand " + script) { UseShellExecute = false, CreateNoWindow = true };
                info.EnvironmentVariables["CC_VALUE"] = value;
                using (var p = Process.Start(info))
                    if (p.WaitForExit(30000) && p.ExitCode != 0) throw new InvalidOperationException("The script ended with code " + p.ExitCode + ".");
                break;
            case "http":
                var method = J.S(step, "method");
                var body = J.S(step, "body").Replace("{value}", value);
                Web.Send(method == "" ? "POST" : method, text.Replace("{value}", Uri.EscapeDataString(value)), method == "GET" || body == "" ? null : body, timeout: 15000);
                break;
            case "control": // any built-in control, e.g. "audio.mute"
                var name = text.Split('.');
                Service s;
                if (name.Length != 2 || !Program.Services.TryGetValue(name[0], out s)) throw new ArgumentException("Unknown control: " + text);
                var args = J.S(step, "body");
                s.Do(name[1], J.Parse(args == "" ? "{}" : args.Replace("{value}", value)));
                s.Refresh();
                break;
            default: throw new ArgumentException("Unknown step.");
        }
    }

    // Media and volume keys (0xAD-0xB7) are for Windows, not the window in front, so they work in games too. Any other key
    // goes to the window in front, so it is held while that is a full-screen game (GameGuard: anti-cheats can object).
    static void Press(string combo)
    {
        var codes = combo.ToLowerInvariant().Split('+').Select(k => k.Trim()).Where(k => k != "").Select(k =>
        {
            byte code; int f;
            if (keys.TryGetValue(k, out code)) return code;
            if (k.Length == 1 && char.IsLetterOrDigit(k[0])) return (byte)char.ToUpperInvariant(k[0]);
            if (k[0] == 'f' && int.TryParse(k.Substring(1), out f) && f >= 1 && f <= 24) return (byte)(0x6F + f);
            throw new ArgumentException("Unknown key: " + k);
        }).ToArray();
        if (codes.Any(c => c < 0xAD || c > 0xB7)) GameGuard.Check();
        foreach (var c in codes) keybd_event(c, 0, Extended(c), IntPtr.Zero);
        foreach (var c in codes.Reverse()) keybd_event(c, 0, Extended(c) | 2, IntPtr.Zero);
    }

    static int Extended(byte c) { return (c >= 0x21 && c <= 0x2E) || c == 0x5B || c >= 0xAD && c <= 0xB7 ? 1 : 0; }
}

// ---------- The app in front, and whether the PC is locked or idle (page rules and the idle screen) ----------

// One event hook tells this the moment another window comes to the front: no polling. Only the program's name is kept,
// never a window title (a title is read only to recognise this app's own panel and editor, then dropped).
class ForegroundService : Service
{
    delegate void WinEventProc(IntPtr hook, uint ev, IntPtr window, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint pid, uint thread, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder text, int max);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll")] static extern int GetMessage(out Msg m, IntPtr w, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref Msg m);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Msg m);
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);
    [StructLayout(LayoutKind.Sequential)] struct LastInput { public int Size; public uint Time; }
    [StructLayout(LayoutKind.Sequential)] struct Msg { public IntPtr Window; public uint Message; public IntPtr W, L; public uint Time; public int X, Y; public uint Private; }

    // Windows that pass through on the way to another (taskbar, Start, Alt+Tab) and iCUE, which hosts the panel.
    static readonly HashSet<string> passing = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "StartMenuExperienceHost", "SearchHost", "SearchApp", "ShellExperienceHost", "ShellHost", "TextInputHost", "iCUE" };
    static readonly HashSet<string> passingClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "ForegroundStaging", "XamlExplorerHostIslandWindow", "MultitaskingViewFrame", "TaskSwitcherWnd" };

    readonly int self = Process.GetCurrentProcess().Id;
    readonly object gate = new object();
    readonly Dictionary<string, string> friendly = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    WinEventProc callback; // held here so the hook's callback is never collected
    string app = "", name = "";
    volatile bool locked;
    readonly object dimming = new object(); // apart from gate: DDC calls are slow and must not hold up the hook
    string dimmed; double dimmedFrom; // the panel screen's DDC brightness before the idle screen lowered it

    public ForegroundService() : base("foreground", 1000)
    {
        var t = new Thread(Hook) { IsBackground = true, Name = "foreground-hook" };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        new Thread(() => { Thread.Sleep(5000); try { DimStart(); } catch (Exception e) { Log.Write("idle dim: " + e.Message); } }) { IsBackground = true, Name = "idle-dim-start" }.Start();
    }

    public override bool AlwaysOn { get { return true; } } // an event and one cheap call a second

    void Hook()
    {
        try
        {
            callback = (h, ev, w, obj, child, thread, time) => { if (obj == 0) Seen(w); };
            // EVENT_SYSTEM_FOREGROUND, out of context (0) and skipping this app's own windows (2)
            if (SetWinEventHook(3, 3, IntPtr.Zero, callback, 0, 0, 2) == IntPtr.Zero) Log.Write("foreground: the event hook could not be set");
            try { SystemEvents.SessionSwitch += (s, e) => SetLocked(e.Reason == SessionSwitchReason.SessionLock ? true : e.Reason == SessionSwitchReason.SessionUnlock ? false : locked); }
            catch (Exception e) { Log.Write("foreground: lock events unavailable: " + e.Message); }
            Seen(GetForegroundWindow());
            Msg m;
            while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { TranslateMessage(ref m); DispatchMessage(ref m); }
        }
        catch (Exception e) { Log.Write("foreground: " + e); }
    }

    void SetLocked(bool on)
    {
        if (locked == on) return;
        locked = on;
        Refresh();
    }

    static string ImagePath(int pid)
    {
        var h = OpenProcess(0x1000, false, pid); // query limited information: works for most elevated programs too
        if (h == IntPtr.Zero) return "";
        try
        {
            var text = new StringBuilder(1024);
            int size = text.Capacity;
            return QueryFullProcessImageName(h, 0, text, ref size) ? text.ToString() : "";
        }
        finally { CloseHandle(h); }
    }

    void Seen(IntPtr w)
    {
        try
        {
            if (w == IntPtr.Zero) return;
            int pid;
            GetWindowThreadProcessId(w, out pid);
            if (pid == 0 || pid == self) return;
            var exe = ImagePath(pid);
            string proc;
            if (exe != "") proc = Path.GetFileNameWithoutExtension(exe);
            else try { using (var p = Process.GetProcessById(pid)) proc = p.ProcessName; } catch (Exception) { return; }
            // The lock screen comes to the front when the PC locks (a second sign besides the session event).
            if (proc.Equals("LockApp", StringComparison.OrdinalIgnoreCase)) { SetLocked(true); return; }
            if (passing.Contains(proc)) return;
            var cls = new StringBuilder(256);
            GetClassName(w, cls, cls.Capacity);
            if (passingClasses.Contains(cls.ToString())) return;
            if (OwnPage(w)) return;
            // Any other window in front means the PC is unlocked (the app from before the lock may simply come back).
            if (locked && !proc.Equals("LogonUI", StringComparison.OrdinalIgnoreCase)) SetLocked(false);
            string label;
            lock (gate)
            {
                if (!friendly.TryGetValue(proc, out label))
                {
                    try { label = exe == "" ? "" : FileVersionInfo.GetVersionInfo(exe).FileDescription; } catch (Exception) { label = ""; }
                    friendly[proc] = label = string.IsNullOrWhiteSpace(label) ? proc : label.Trim();
                }
                if (app == proc) return;
                app = proc; name = label;
            }
            Refresh();
        }
        catch (Exception e) { Log.Write("foreground: " + e.Message); }
    }

    // This app's panel window and the editor in a browser: touching or editing them must not count as another app.
    static bool OwnPage(IntPtr w)
    {
        var text = new StringBuilder(256);
        GetWindowText(w, text, text.Capacity);
        var title = text.ToString();
        return title.StartsWith("TileDock panel", StringComparison.Ordinal) || title.StartsWith("TileDock editor", StringComparison.Ordinal) || title.StartsWith("Control Center panel", StringComparison.Ordinal) || title.StartsWith("Control Center editor", StringComparison.Ordinal);
    }

    protected override object Read()
    {
        var input = new LastInput { Size = Marshal.SizeOf(typeof(LastInput)) };
        double idle = GetLastInputInfo(ref input) ? Math.Floor(unchecked((uint)Environment.TickCount - input.Time) / 60000.0) : 0;
        string a, n;
        lock (gate) { a = app; n = name; }
        // Whole minutes only, so the panel hears about it once a minute rather than every second.
        // game: a full-screen game is in front (GameGuard); the panel holds its background video and endless animations still
        // meanwhile, so the GPU time goes to the game. Only its yes/no is sent, never the program.
        return J.O("app", a, "name", n, "locked", locked, "idleMin", idle, "game", GameGuard.InFront());
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "apps":
                // Programs with a window now, to pick from in the rules editor: names only, no titles.
                var seen = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
                foreach (var p in Process.GetProcesses())
                    using (p)
                    {
                        try
                        {
                            if (p.Id == self || p.MainWindowHandle == IntPtr.Zero || string.IsNullOrEmpty(p.MainWindowTitle) || passing.Contains(p.ProcessName) || seen.ContainsKey(p.ProcessName)) continue;
                            string label;
                            lock (gate)
                                if (!friendly.TryGetValue(p.ProcessName, out label))
                                {
                                    var exe = ImagePath(p.Id);
                                    try { label = exe == "" ? "" : FileVersionInfo.GetVersionInfo(exe).FileDescription; } catch (Exception) { label = ""; }
                                    friendly[p.ProcessName] = label = string.IsNullOrWhiteSpace(label) ? p.ProcessName : label.Trim();
                                }
                            seen[p.ProcessName] = J.O("app", p.ProcessName, "name", label);
                        }
                        catch (Exception) { } // gone, or not ours to look at
                    }
                return seen.Values.OrderBy(x => J.S(x, "name"), StringComparer.OrdinalIgnoreCase).ToArray();
            case "dim":
                return Dim(J.B(a, "value"), J.N(a, "level"));
        }
        return base.Do(action, a);
    }

    // The idle screen on a panel without iCUE can also turn its monitor's own brightness down (DDC/CI), and back up on wake.
    // Only the screen the panel fills, never a floating window's; nothing in Windows' settings changes.
    // The brightness from before is kept in idle-dim.json until it is back, so a restart, a crash or Windows sleeping
    // in between still brings it back, and the next dim never mistakes the dimmed level for the owner's own.
    static readonly string dimFile = Path.Combine(Store.Dir, "idle-dim.json");
    double dimmedTo; // what the idle screen set it to
    bool restoreWanted; // woken, but the monitor has not taken the old brightness back yet
    int dimRun; // bumped to stop a restore that is still trying
    bool dimStarted;

    static DisplayService Display()
    {
        Service s;
        return Program.Services.TryGetValue("display", out s) ? s as DisplayService : null;
    }

    // Once, a few seconds after start: hears of owner changes and Windows waking, and finishes a restore left over from last time.
    void DimStart()
    {
        lock (dimming)
        {
            if (dimStarted) return;
            dimStarted = true;
        }
        DisplayService.BrightnessSet += (id) =>
        {
            lock (dimming)
                if (dimmed != null && (id == "" || id == dimmed))
                {
                    Log.Write("idle dim: brightness set by hand while dimmed, keeping it");
                    DimForget();
                }
        };
        try { SystemEvents.PowerModeChanged += (s, e) => { if (e.Mode == PowerModes.Resume) lock (dimming) if (restoreWanted) DimRestore(); }; }
        catch (Exception e) { Log.Write("idle dim: power events unavailable: " + e.Message); }
        try
        {
            if (!File.Exists(dimFile)) return;
            var d = J.Parse(File.ReadAllText(dimFile));
            lock (dimming)
            {
                if (dimmed != null || J.S(d, "id") == "") return;
                dimmed = J.S(d, "id"); dimmedFrom = J.N(d, "from"); dimmedTo = J.N(d, "to");
                Log.Write("idle dim: putting back the brightness left lowered last time");
                restoreWanted = true;
                DimRestore();
            }
        }
        catch (Exception e) { Log.Write("idle dim: idle-dim.json unreadable: " + e.Message); }
    }

    // Under dimming.
    void DimForget()
    {
        dimmed = null; restoreWanted = false; dimRun++;
        try { File.Delete(dimFile); } catch (Exception) { }
    }

    // Under dimming. Tries until the monitor shows the old brightness again: one that is just waking (after its own
    // sleep or Windows') does not answer DDC for a few seconds. A level the owner set on the monitor meanwhile is kept.
    void DimRestore()
    {
        var run = ++dimRun;
        string id = dimmed; double from = dimmedFrom, to = dimmedTo;
        new Thread(() =>
        {
            try
            {
                int writes = 0;
                double? odd = null; // a level that is neither: the owner's own only if the monitor says it twice
                for (var i = 0; i < 45; i++)
                {
                    if (i > 0) Thread.Sleep(2000);
                    var d = Display();
                    if (d == null) continue;
                    lock (dimming)
                    {
                        if (run != dimRun) return; // dimmed again, or forgotten
                        var now = d.BrightnessOf(id);
                        if (now == null) continue;
                        if (Math.Abs(now.Value - from) <= 1) { DimForget(); if (writes > 1) Log.Write("idle dim: brightness back after " + writes + " tries"); return; }
                        if (writes == 0 && Math.Abs(now.Value - to) > 1 && now.Value > 0)
                        {
                            if (odd == now.Value) { Log.Write("idle dim: brightness changed on the monitor while dimmed, keeping it"); DimForget(); return; }
                            odd = now.Value; // a monitor just waking can report something passing: look again
                            continue;
                        }
                        if (d.SetBrightness(id, from)) writes++;
                    }
                }
                Log.Write("idle dim: the screen did not take its brightness back; trying again when Windows wakes or the app starts");
            }
            catch (Exception e) { Log.Write("idle dim: restore failed: " + e.Message); }
        }) { IsBackground = true, Name = "idle-undim" }.Start();
    }

    object Dim(bool down, double level)
    {
        var s = Display();
        if (s == null) return false;
        DimStart();
        lock (dimming)
        {
            if (!down)
            {
                if (dimmed == null) return false;
                restoreWanted = true;
                DimRestore();
                return true;
            }
            if (dimmed != null)
            {
                // Still lowered (or its restore not finished): keep the brightness from before, and lower it again.
                restoreWanted = false; dimRun++;
                s.SetBrightness(dimmed, dimmedTo);
                return true;
            }
            var screen = Standalone.On ? Standalone.ChosenScreen() : null;
            if (screen == null) return false;
            var now = s.BrightnessOf(screen.DeviceName);
            if (now == null) return false; // this monitor does not take DDC/CI
            var target = Math.Max(0, Math.Min(now.Value, level));
            if (target > now.Value - 2) return false; // already that low, or too close to tell apart
            dimmed = screen.DeviceName; dimmedFrom = now.Value; dimmedTo = target;
            try { File.WriteAllText(dimFile, J.Text(J.O("id", dimmed, "from", dimmedFrom, "to", dimmedTo))); }
            catch (Exception e) { Log.Write("idle dim: could not save the brightness: " + e.Message); }
            if (s.SetBrightness(dimmed, target)) return true;
            DimForget();
            return false;
        }
    }
}

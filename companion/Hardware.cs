using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

// ---------- Hardware readings without iCUE ----------
// Inside iCUE, temperatures, fans and FPS come from iCUE's plugins (connectSensors/connectFps in core.js). Without it:
//  - NVIDIA graphics cards: read straight from nvml.dll, which comes with every NVIDIA driver. No setup, no admin.
//  - CPU temperature, motherboard fans and temperatures, drive temperatures, and FPS: optional "extra sensors".
//    These need admin rights (and, for the CPU, the signed PawnIO driver), so one tap in the editor downloads three
//    pinned, checked files from GitHub into data\sensors, asks Windows once for permission, installs PawnIO with its
//    own installer, and adds a task that starts this app's small sensor helper (--sensors) with admin rights at sign-in.
//    The helper reads LibreHardwareMonitor (loaded from the checked zip, never from loose files) and PresentMon, and
//    sends the readings to the companion on localhost. "Remove" takes the task away again.

class HardwareService : Service
{
    public HardwareService() : base("hardware", 2000) { }

    public const string TaskName = "Xeneon Control Center sensors";
    public static readonly string Dir = Path.Combine(Store.Dir, "sensors");
    // The program the sign-in task runs: the helper's own small program (companion\sensors\Sensors.cs), shipped in
    // <app>\sensors and copied by the elevated setup into a folder under Program Files (SafeDir), with the two tools it
    // runs. Only admins can change that folder, so nothing running as the person can swap what the admin task runs (in
    // data\sensors, before 2.57, any program could, and get admin rights without a prompt). Updates leave it alone, so an
    // update does not swap the program an admin task runs either (Defender took 2.54.8 for malware over that).
    public const string HelperName = "XCC Sensors.exe";
    public static readonly string ShippedHelper = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "sensors", HelperName);
    public static readonly string SafeDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Xeneon Control Center Sensors");
    public static readonly string SafeHelper = Path.Combine(SafeDir, HelperName);
    // The task runs the main program (before 2.54.9), a helper outside SafeDir (2.54.9-2.56) or an older helper than this
    // version ships: one tap (and one Windows prompt) moves it over.
    volatile bool oldTask;
    bool placed;

    // Pinned downloads: name in data\sensors, address, SHA-256 (from the GitHub release).
    public static readonly string[][] Files = {
        new[] { "LibreHardwareMonitor.zip", "https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/v0.9.6/LibreHardwareMonitor.zip", "086d9f1b5a99e643edc2cfaaac16051685b551e4c5ac0b32a57c58c0e529c001" },
        new[] { "PresentMon.exe", "https://github.com/GameTechDev/PresentMon/releases/download/v2.6.1/PresentMon-2.6.1-x64.exe", "809c339627136cb618b1c702a330045614d90bed42a9a4c74f0d817d8142845a" },
        new[] { "PawnIO_setup.exe", "https://github.com/namazso/PawnIO.Setup/releases/download/2.2.0/PawnIO_setup.exe", "1f519a22e47187f70a1379a48ca604981c4fcf694f4e65b734aaa74a9fba3032" } };

    object[] pushed = new object[0];
    DateTime pushedAt = DateTime.MinValue;
    volatile string state = "", problem = "";
    volatile int installed = -1; // -1 not checked yet
    DateTime triedStart = DateTime.MinValue;

    bool Running { get { return (DateTime.Now - pushedAt).TotalSeconds < 10; } }

    protected override object Read()
    {
        if (installed < 0) installed = TaskExists() ? 1 : 0;
        if (!placed) { placed = true; oldTask = installed == 1 && NeedsMove(); }
        // Installed but the helper is not sending (it was stopped, or it ended while the app did not answer): start the
        // task, again at most every 30 seconds.
        if (installed == 1 && !Running && (DateTime.Now - triedStart).TotalSeconds > 30 && Reads > 5) { triedStart = DateTime.Now; Run("schtasks", "/run /tn \"" + TaskName + "\""); }
        var list = new List<object>(Nvml.Read());
        if (Running) list.AddRange(pushed);
        return J.O("available", list.Count > 0, "list", list.ToArray(), "nvidia", Nvml.Available,
            "extras", J.O("installed", installed == 1, "oldTask", oldTask, "running", Running, "state", state, "problem", problem), "icueNames", SensorService.Copy());
    }

    public override object Do(string action, object a)
    {
        if (action == "push") { pushed = J.A(a, "list"); pushedAt = DateTime.Now; return J.O("wanted", Wanted); }
        if (action == "setup" || action == "remove")
        {
            if (state == "downloading" || state == "installing") return null;
            var setup = action == "setup";
            new Thread(() => { if (setup) Setup(); else Remove(); Refresh(); }) { IsBackground = true }.Start();
            return null;
        }
        return base.Do(action, a);
    }

    void Setup()
    {
        try
        {
            state = "downloading"; problem = ""; Refresh();
            Directory.CreateDirectory(Dir);
            foreach (var f in Files)
            {
                var path = Path.Combine(Dir, f[0]);
                if (File.Exists(path) && Sha(path) == f[2]) continue;
                var temp = path + ".tmp";
                using (var w = new WebClient()) { w.Headers["User-Agent"] = "XeneonControlCenter/1.0"; w.DownloadFile(f[1], temp); }
                if (Sha(temp) != f[2]) { File.Delete(temp); throw new Exception(f[0] + " did not match its checksum, so it was not used."); }
                if (File.Exists(path)) File.Delete(path);
                File.Move(temp, path);
            }
            state = "installing"; Refresh();
            var code = Elevated("--sensor-setup \"" + System.Security.Principal.WindowsIdentity.GetCurrent().Name + "\"");
            if (code == 2) throw new Exception("PawnIO was not installed, so the CPU cannot be read.");
            if (code == 3) throw new Exception("A downloaded file changed before it was set up, so nothing was installed. Try again.");
            if (code == 5) throw new Exception("The sensor helper is missing from the app's folder. Reinstall the app, then try again.");
            if (code != 0) throw new Exception("Setting up the sensor helper failed (" + code + ").");
            installed = TaskExists() ? 1 : 0;
            oldTask = installed == 1 && NeedsMove();
            triedStart = DateTime.MinValue;
            state = "";
        }
        catch (Exception e) { state = "failed"; problem = e.Message; Log.Write("hardware setup: " + e.Message); }
    }

    void Remove()
    {
        try
        {
            state = "installing"; problem = ""; Refresh();
            Elevated("--sensor-remove");
            installed = TaskExists() ? 1 : 0;
            pushedAt = DateTime.MinValue;
            state = "";
        }
        catch (Exception e) { state = "failed"; problem = e.Message; }
    }

    // Runs this app again with admin rights; Windows asks the person first.
    static int Elevated(string args)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(Process.GetCurrentProcess().MainModule.FileName, args) { Verb = "runas", UseShellExecute = true }))
            {
                p.WaitForExit();
                return p.ExitCode;
            }
        }
        catch (System.ComponentModel.Win32Exception e)
        {
            if (e.NativeErrorCode == 1223) throw new Exception("Windows asked for permission and it was not given.");
            throw;
        }
    }

    static bool TaskExists() { return Run("schtasks", "/query /tn \"" + TaskName + "\"") == 0; }

    // The task's XML (it names the program it runs), or "" when there is no task.
    static string TaskXml()
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo("schtasks", "/query /tn \"" + TaskName + "\" /xml") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true }))
            {
                var xml = p.StandardOutput.ReadToEnd(); p.StandardError.ReadToEnd(); p.WaitForExit(30000);
                return p.ExitCode == 0 ? xml : "";
            }
        }
        catch (Exception) { return ""; }
    }

    // The task runs the main program, as set up before 2.54.9 (updates replace that program, so they stop the task first).
    public static bool OldTask()
    {
        var xml = TaskXml();
        return xml.Contains("<Command>") && !xml.Contains(HelperName);
    }

    // The task does not run the helper in SafeDir, or that helper is older than the one this version ships.
    static bool NeedsMove()
    {
        var xml = TaskXml();
        if (!xml.Contains("<Command>")) return false;
        if (xml.IndexOf(SafeHelper, StringComparison.OrdinalIgnoreCase) < 0) return true;
        return File.Exists(ShippedHelper) && HelperVersion(SafeHelper) < HelperVersion(ShippedHelper);
    }

    static Version HelperVersion(string file)
    {
        try { return new Version(FileVersionInfo.GetVersionInfo(file).FileVersion); } catch (Exception) { return new Version(0, 0); }
    }

    public static int Run(string exe, string args)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true }))
            {
                p.StandardOutput.ReadToEnd(); p.StandardError.ReadToEnd();
                p.WaitForExit(30000);
                return p.ExitCode;
            }
        }
        catch (Exception) { return -1; }
    }

    public static string Sha(string path)
    {
        using (var s = SHA256.Create())
        using (var f = File.OpenRead(path)) return BitConverter.ToString(s.ComputeHash(f)).Replace("-", "").ToLowerInvariant();
    }

    public static string File_(string name) { return Path.Combine(Dir, name); }
    public static string Hash(string name) { return Files.First(f => f[0] == name)[2]; }
}

// ---------- NVIDIA: nvml.dll from the graphics driver ----------

static class Nvml
{
    [StructLayout(LayoutKind.Sequential)] struct Util { public uint Gpu, Memory; }
    [StructLayout(LayoutKind.Sequential)] struct Mem { public ulong Total, Free, Used; }
    [DllImport("nvml.dll")] static extern int nvmlInit_v2();
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetCount_v2(out uint count);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetHandleByIndex_v2(uint index, out IntPtr device);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetName(IntPtr device, StringBuilder name, uint length);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetTemperature(IntPtr device, int sensor, out uint value);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetUtilizationRates(IntPtr device, out Util value);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetFanSpeed(IntPtr device, out uint value);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetPowerUsage(IntPtr device, out uint milliwatts);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetClockInfo(IntPtr device, int type, out uint mhz);
    [DllImport("nvml.dll")] static extern int nvmlDeviceGetMemoryInfo(IntPtr device, out Mem value);

    static int ready; // 0 not tried, 1 working, -1 no NVIDIA driver
    static IntPtr[] devices = new IntPtr[0];
    static string[] names = new string[0];
    public static bool Available { get { return ready == 1; } }

    static object M(string id, string name, double value, string unit, double max)
    {
        return J.O("id", id, "name", name, "value", Math.Round(value, 1), "unit", unit, "max", max);
    }

    public static object[] Read()
    {
        if (ready == 0)
        {
            try
            {
                uint count;
                if (nvmlInit_v2() != 0 || nvmlDeviceGetCount_v2(out count) != 0 || count == 0) { ready = -1; return new object[0]; }
                var d = new List<IntPtr>(); var n = new List<string>();
                for (uint i = 0; i < count; i++)
                {
                    IntPtr h;
                    if (nvmlDeviceGetHandleByIndex_v2(i, out h) != 0) continue;
                    var sb = new StringBuilder(96);
                    nvmlDeviceGetName(h, sb, 96);
                    d.Add(h); n.Add(sb.ToString().Replace("NVIDIA ", "").Replace("GeForce ", ""));
                }
                devices = d.ToArray(); names = n.ToArray(); ready = devices.Length > 0 ? 1 : -1;
            }
            catch (Exception) { ready = -1; } // no nvml.dll: not an NVIDIA PC
        }
        var list = new List<object>();
        for (int i = 0; i < devices.Length; i++)
        {
            var h = devices[i];
            var pre = devices.Length > 1 ? "GPU " + (i + 1) + " " : "GPU ";
            var id = "nv:" + i + ":";
            uint v; Util u; Mem m;
            if (nvmlDeviceGetTemperature(h, 0, out v) == 0) list.Add(M(id + "temp", pre + "temperature", v, "\u00B0C", 100));
            if (nvmlDeviceGetUtilizationRates(h, out u) == 0) list.Add(M(id + "load", pre + "load", u.Gpu, "%", 100));
            if (nvmlDeviceGetFanSpeed(h, out v) == 0) list.Add(M(id + "fan", pre + "fan", v, "%", 100));
            if (nvmlDeviceGetPowerUsage(h, out v) == 0) list.Add(M(id + "power", pre + "power", v / 1000.0, "W", 0));
            if (nvmlDeviceGetClockInfo(h, 0, out v) == 0) list.Add(M(id + "clock", pre + "clock", v, "MHz", 0));
            if (nvmlDeviceGetMemoryInfo(h, out m) == 0 && m.Total > 0) list.Add(M(id + "vram", pre + "memory", m.Used / 1073741824.0, "GB", Math.Round(m.Total / 1073741824.0, 1)));
        }
        return list.ToArray();
    }
}

// ---------- The sensor helper: this app run with admin rights by the task (--sensors), and its setup ----------

static class SensorHelper
{
    static readonly string exe = Process.GetCurrentProcess().MainModule.FileName;

    // --sensor-setup "<user>": runs elevated. Copies the helper and its tools into a folder under Program Files (only admins
    // can change it, so nothing running as the person can swap what the admin task runs), checks them there, installs
    // PawnIO if missing, adds the sign-in task and starts it.
    public static int Setup(string user)
    {
        try
        {
            if (!File.Exists(HardwareService.ShippedHelper)) return 5;
            StopHelpers(); // the helper's own program is about to be replaced
            Directory.CreateDirectory(HardwareService.SafeDir);
            foreach (var f in HardwareService.Files)
            {
                var copy = Path.Combine(HardwareService.SafeDir, f[0]);
                File.Copy(HardwareService.File_(f[0]), copy, true);
                if (HardwareService.Sha(copy) != f[2]) { File.Delete(copy); return 3; }
            }
            for (int i = 0; ; i++)
                try { File.Copy(HardwareService.ShippedHelper, HardwareService.SafeHelper, true); break; }
                catch (IOException) { if (i >= 20) throw; Thread.Sleep(250); } // the helper is still closing
            if (!PawnIoInstalled())
            {
                using (var p = Process.Start(new ProcessStartInfo(Path.Combine(HardwareService.SafeDir, "PawnIO_setup.exe"), "-install") { UseShellExecute = false })) p.WaitForExit();
                if (!PawnIoInstalled()) return 2;
            }
            var x = System.Security.SecurityElement.Escape(user);
            var xml = "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">" +
                "<RegistrationInfo><Description>Reads CPU temperature, fans and FPS for Xeneon Control Center. Remove it from the Control Center editor (Sensors).</Description></RegistrationInfo>" +
                "<Triggers><LogonTrigger><Enabled>true</Enabled><UserId>" + x + "</UserId><Delay>PT10S</Delay></LogonTrigger></Triggers>" +
                "<Principals><Principal id=\"Author\"><UserId>" + x + "</UserId><LogonType>InteractiveToken</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>" +
                "<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>" +
                "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Priority>7</Priority><IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings></Settings>" +
                "<Actions Context=\"Author\"><Exec><Command>" + System.Security.SecurityElement.Escape(HardwareService.SafeHelper) + "</Command>" +
                "<Arguments>" + System.Security.SecurityElement.Escape("--data \"" + Store.Dir + "\"") + "</Arguments></Exec></Actions></Task>";
            // Written inside the protected folder under a new name, so nothing can change it before schtasks reads it.
            var file = Path.Combine(HardwareService.SafeDir, "task-" + Guid.NewGuid().ToString("N") + ".xml");
            File.WriteAllText(file, xml, Encoding.Unicode);
            var code = HardwareService.Run("schtasks", "/create /tn \"" + HardwareService.TaskName + "\" /xml \"" + file + "\" /f");
            File.Delete(file);
            if (code != 0) return 4;
            // The copy in data\sensors from 2.54.9-2.56 is no longer run by anything.
            try { File.Delete(Path.Combine(HardwareService.Dir, HardwareService.HelperName)); } catch (Exception) { }
            HardwareService.Run("schtasks", "/run /tn \"" + HardwareService.TaskName + "\"");
            return 0;
        }
        catch (Exception e) { Log.Write("sensor setup: " + e.Message); return 1; }
    }

    // --sensor-remove: runs elevated. Takes the task and the protected folder away. PawnIO stays (other tools use it too);
    // Windows' installed apps list removes it.
    public static int Remove()
    {
        HardwareService.Run("schtasks", "/end /tn \"" + HardwareService.TaskName + "\"");
        HardwareService.Run("schtasks", "/delete /tn \"" + HardwareService.TaskName + "\" /f");
        StopHelpers();
        for (int i = 0; i < 20 && Directory.Exists(HardwareService.SafeDir); i++)
            try { Directory.Delete(HardwareService.SafeDir, true); } catch (Exception) { Thread.Sleep(250); }
        return 0;
    }

    static bool PawnIoInstalled()
    {
        using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\PawnIO")) return k != null;
    }

    static void StopHelpers()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process"))
                foreach (System.Management.ManagementObject p in s.Get())
                {
                    var line = Convert.ToString(p["CommandLine"]);
                    if ((line.Contains("--sensors") && line.Contains("Xeneon Control Center")) || line.Contains(HardwareService.HelperName) || line.Contains(FpsSession))
                        try { Process.GetProcessById(Convert.ToInt32(p["ProcessId"])).Kill(); } catch (Exception) { }
                }
        }
        catch (Exception) { }
    }

    // ---------- --sensors: the helper itself ----------

    const string FpsSession = "XeneonControlCenterFps";
    static Assembly lhm;
    static ZipArchive zip;
    static Type iHardware, iSensor;
    static object computer;

    public static void Run()
    {
        bool first;
        using (new Mutex(true, "XeneonControlCenterSensors", out first))
        {
            if (!first) return;
            string token = "";
            try { token = File.ReadAllText(Path.Combine(Store.Dir, "token.txt")).Trim(); } catch (Exception) { }

            try { OpenLhm(); } catch (Exception e) { Log.Write("sensor helper: " + e.Message); }
            // Only read the hardware while something shows the readings (the GPU among it: polling it kept the graphics card
            // awake, and the NVIDIA app's tuning scan called that an interruption); otherwise just say it is still here.
            // When the app has gone (no answer twice running, about 10 s) it ends too: the app starts it again when it opens.
            bool lastWanted = true; int unanswered = 0;
            while (true)
            {
                var list = new List<object>();
                try { if (computer != null && lastWanted) list.AddRange(ReadLhm()); } catch (Exception e) { Log.Write("sensor helper read: " + e.Message); }
                var fps = lastWanted ? Fps() : -1; // PresentMon only while the readings are shown
                if (fps >= 0) list.Add(J.O("id", "fps", "name", "FPS", "unit", "fps", "value", fps, "max", 0));
                bool wanted = true;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(Server.Url + "api/do");
                    req.Method = "POST"; req.Proxy = null; req.Timeout = 3000; req.ContentType = "application/json";
                    req.Headers["X-Key"] = token;
                    var body = Encoding.UTF8.GetBytes(J.Text(J.O("service", "hardware", "action", "push", "args", J.O("list", list.ToArray()))));
                    using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                    using (var res = req.GetResponse())
                    using (var rd = new StreamReader(res.GetResponseStream())) wanted = J.B(J.Parse(rd.ReadToEnd()), "result.wanted");
                    unanswered = 0;
                }
                catch (Exception) { wanted = false; unanswered++; } // the companion is not running
                if (unanswered >= 2) { StopFps(); Log.Write("sensor helper: the app has closed, so this ends too"); return; }
                lastWanted = wanted;
                if (!wanted) StopFps();
                Thread.Sleep(wanted ? 2000 : 5000);
            }
        }
    }

    // LibreHardwareMonitor, loaded from the zip after checking it, so no loose file can be swapped in.
    static void OpenLhm()
    {
        var bytes = File.ReadAllBytes(HardwareService.File_("LibreHardwareMonitor.zip"));
        using (var s = SHA256.Create())
            if (BitConverter.ToString(s.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant() != HardwareService.Hash("LibreHardwareMonitor.zip")) throw new Exception("LibreHardwareMonitor.zip changed; not loading it.");
        zip = new ZipArchive(new MemoryStream(bytes)); // libraries come out of it only when asked for
        AppDomain.CurrentDomain.AssemblyResolve += (o, args) => Library(new AssemblyName(args.Name).Name);
        lhm = Library("LibreHardwareMonitorLib");
        var type = lhm.GetType("LibreHardwareMonitor.Hardware.Computer");
        iHardware = lhm.GetType("LibreHardwareMonitor.Hardware.IHardware");
        iSensor = lhm.GetType("LibreHardwareMonitor.Hardware.ISensor");
        computer = Activator.CreateInstance(type);
        var nvidia = File.Exists(Path.Combine(Environment.SystemDirectory, "nvml.dll"));
        // Graphics cards cost about 60 MB here; NVIDIA ones are read by the companion through nvml instead.
        foreach (var p in nvidia ? new[] { "IsCpuEnabled", "IsMotherboardEnabled", "IsStorageEnabled" } : new[] { "IsCpuEnabled", "IsMotherboardEnabled", "IsGpuEnabled", "IsStorageEnabled" })
            type.GetProperty(p).SetValue(computer, true);
        type.GetMethod("Open", Type.EmptyTypes).Invoke(computer, null);
        GC.Collect();
        using (var p = Process.GetCurrentProcess()) Log.Write("sensor helper ready: " + p.PrivateMemorySize64 / 1048576 + " MB");
    }

    static Assembly Library(string name)
    {
        var e = zip.Entries.FirstOrDefault(x => x.Name.Equals(name + ".dll", StringComparison.OrdinalIgnoreCase));
        if (e == null) return null;
        using (var m = new MemoryStream()) { using (var s = e.Open()) s.CopyTo(m); return Assembly.Load(m.ToArray()); }
    }

    static object P(object o, Type t, string name) { return t.GetProperty(name).GetValue(o); }

    static int tick;
    static IEnumerable<object> ReadLhm()
    {
        tick++;
        var list = new List<object>();
        foreach (var hw in ((System.Collections.IEnumerable)computer.GetType().GetProperty("Hardware").GetValue(computer)).Cast<object>())
        {
            var kind = Convert.ToString(P(hw, iHardware, "HardwareType"));
            if (kind == "GpuNvidia") continue; // nvml has these without admin
            // Drive temperatures change slowly and cost the most to read: every 30 seconds.
            if (kind != "Storage" || tick % 15 == 0) iHardware.GetMethod("Update").Invoke(hw, null);
            var all = new List<object> { hw };
            foreach (var sub in (System.Collections.IEnumerable)P(hw, iHardware, "SubHardware")) { iHardware.GetMethod("Update").Invoke(sub, null); all.Add(sub); }
            var hwName = Convert.ToString(P(hw, iHardware, "Name"));
            foreach (var part in all)
                foreach (var s in (System.Collections.IEnumerable)P(part, iHardware, "Sensors"))
                {
                    var type = Convert.ToString(P(s, iSensor, "SensorType"));
                    var value = P(s, iSensor, "Value");
                    var name = Convert.ToString(P(s, iSensor, "Name"));
                    // Limits and thresholds, not readings.
                    if (value == null || name.Contains("Distance to TjMax") || name.Contains("Warning") || name.Contains("Critical") || name.Contains("Limit")) continue;
                    double v = Convert.ToDouble(value);
                    string unit; double max = 0;
                    if (type == "Temperature") { unit = "\u00B0C"; max = 100; }
                    else if (type == "Fan") unit = "RPM";
                    else if (type == "Power" && kind == "Cpu" && name.Contains("Package")) unit = "W";
                    else continue;
                    var label = kind == "Cpu" ? (name.StartsWith("CPU") ? name : "CPU " + name)
                        : kind == "Motherboard" || kind == "SuperIO" ? name
                        : kind == "Storage" ? hwName + (name == "Temperature" ? " temperature" : " " + name)
                        : hwName + " " + name;
                    list.Add(J.O("id", "hw:" + P(s, iSensor, "Identifier"), "name", label, "value", Math.Round(v, 1), "unit", unit, "max", max));
                }
        }
        return list;
    }

    // ---------- FPS: PresentMon on the game in front (a full-screen window that is not the desktop or a browser) ----------

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
    static readonly string[] notGames = { "explorer", "msedge", "chrome", "firefox", "Xeneon Control Center", "iCUE", "ApplicationFrameHost" };
    static Process presentMon;
    static int fpsPid, frames;
    static DateTime countedAt;
    static bool presentMonChecked;

    static double Fps()
    {
        var pm = HardwareService.File_("PresentMon.exe");
        if (!File.Exists(pm)) return -1;
        int pid = 0;
        var w = GetForegroundWindow();
        Rect r;
        if (w != IntPtr.Zero && GetWindowRect(w, out r))
        {
            GetWindowThreadProcessId(w, out pid);
            var screen = System.Windows.Forms.Screen.FromHandle(w).Bounds;
            bool full = r.L <= screen.Left && r.T <= screen.Top && r.R >= screen.Right && r.B >= screen.Bottom;
            string name = "";
            try { name = Process.GetProcessById(pid).ProcessName; } catch (Exception) { }
            if (!full || notGames.Any(n => n.Equals(name, StringComparison.OrdinalIgnoreCase))) pid = 0;
        }
        if (pid == 0) { StopFps(); return 0; }
        if (pid != fpsPid || presentMon == null || presentMon.HasExited)
        {
            StopFps();
            if (!presentMonChecked) { if (HardwareService.Sha(pm) != HardwareService.Hash("PresentMon.exe")) return -1; presentMonChecked = true; }
            var p = new Process { StartInfo = new ProcessStartInfo(pm, "--process_id " + pid + " --output_stdout --no_console_stats --stop_existing_session --session_name " + FpsSession + " --terminate_on_proc_exit")
                { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true } };
            p.OutputDataReceived += (o, e) => { if (e.Data != null) Interlocked.Increment(ref frames); };
            p.ErrorDataReceived += (o, e) => { };
            p.Start(); p.BeginOutputReadLine(); p.BeginErrorReadLine();
            presentMon = p; fpsPid = pid; frames = -1; countedAt = DateTime.Now; // -1: the first line is the column names
            return 0;
        }
        var seconds = (DateTime.Now - countedAt).TotalSeconds;
        var count = Interlocked.Exchange(ref frames, 0);
        countedAt = DateTime.Now;
        return seconds > 0 ? Math.Round(Math.Max(0, count) / seconds) : 0;
    }

    static void StopFps()
    {
        if (presentMon != null) { try { if (!presentMon.HasExited) presentMon.Kill(); } catch (Exception) { } presentMon = null; }
        fpsPid = 0;
    }
}

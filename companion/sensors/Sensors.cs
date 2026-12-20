using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

[assembly: AssemblyTitle("Xeneon Control Center sensors")]
[assembly: AssemblyProduct("Xeneon Control Center")]
[assembly: AssemblyDescription("Reads CPU temperature, fans and FPS for Xeneon Control Center")]
[assembly: AssemblyVersion("1.0.0.0")]
// Raise this when anything in this file changes: the panel offers to replace the copy in Program Files only when it goes up.
// 1.1.0.0 (2.57): runs from Program Files with --data "<app>\data"; keeps its log beside itself; checks PresentMon each start.
// 1.2.0.0 (2.58): ends when the app has gone; reads the hardware only while the readings are shown.
[assembly: AssemblyFileVersion("1.2.0.0")]

// ---------- The sensor helper, as its own small program ----------
// The extra sensors need admin rights, so a sign-in task runs this with them. It used to run the main app with --sensors,
// but the main app changes at every update, and an admin task whose program keeps being swapped for a new unsigned one
// looks like malware to antivirus (Defender quarantined 2.54.8 that way). This program is built on its own, with the same
// bytes every time (csc /deterministic), and only from this file: it changes only when the sensor code does, so updates
// leave the program the task runs alone. The elevated setup copies it, with the two tools, into a folder under Program
// Files that only admins can change (HardwareService.SafeDir), and the task passes it the app's data folder.
// It reads LibreHardwareMonitor (loaded from the checked zip, never from loose files) and PresentMon, and sends the
// readings to the companion on localhost. It needs nothing else from the app.
static class SensorsMain
{
    // Pinned SHA-256s of the two downloads it uses; the same as HardwareService.Files in the companion.
    const string LhmHash = "086d9f1b5a99e643edc2cfaaac16051685b551e4c5ac0b32a57c58c0e529c001";
    const string PresentMonHash = "809c339627136cb618b1c702a330045614d90bed42a9a4c74f0d817d8142845a";
    const string Url = "http://localhost:47820/api/do";
    const string FpsSession = "XeneonControlCenterFps";

    // This program sits in Program Files\Xeneon Control Center Sensors (from 2.57; in <app>\data\sensors before), with the
    // two tools. Data: the app's data folder (the key), from --data; the folder above this one for the old place.
    static readonly string Here = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
    static string Data = Path.GetDirectoryName(Here);

    static ZipArchive zip;
    static Type iHardware, iSensor;
    static object computer;

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length >= 2 && args[0] == "--data" && Directory.Exists(args[1])) Data = args[1];
        bool first;
        using (new Mutex(true, "XeneonControlCenterSensors", out first))
        {
            if (!first) return;
            try { OpenLhm(); } catch (Exception e) { Log("sensor helper: " + e.Message); }
            // Only read the hardware while something shows the readings (the GPU among it: polling it kept the graphics card
            // awake, and the NVIDIA app's tuning scan called that an interruption); otherwise just say it is still here.
            // When the app has gone (no answer twice running, about 10 s) it ends too: the app starts it again when it opens.
            bool lastWanted = true; int unanswered = 0;
            while (true)
            {
                var items = new List<string>();
                try { if (computer != null && lastWanted) items.AddRange(ReadLhm()); } catch (Exception e) { Log("sensor helper read: " + e.Message); }
                var fps = lastWanted ? Fps() : -1; // PresentMon only while the readings are shown
                if (fps >= 0) items.Add(Item("fps", "FPS", fps, "fps", 0));
                bool wanted;
                try
                {
                    // Read each time: the companion makes a new key when it is paired again.
                    var token = File.ReadAllText(Path.Combine(Data, "token.txt")).Trim();
                    var req = (HttpWebRequest)WebRequest.Create(Url);
                    req.Method = "POST"; req.Proxy = null; req.Timeout = 3000; req.ContentType = "application/json";
                    req.Headers["X-Key"] = token;
                    var body = Encoding.UTF8.GetBytes("{\"service\":\"hardware\",\"action\":\"push\",\"args\":{\"list\":[" + string.Join(",", items) + "]}}");
                    using (var s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                    using (var res = req.GetResponse())
                    using (var rd = new StreamReader(res.GetResponseStream())) wanted = rd.ReadToEnd().Replace(" ", "").Contains("\"wanted\":true");
                    unanswered = 0;
                }
                catch (Exception) { wanted = false; unanswered++; } // the companion is not running
                if (unanswered >= 2) { StopFps(); Log("sensor helper: the app has closed, so this ends too"); return; }
                lastWanted = wanted;
                if (!wanted) StopFps();
                Thread.Sleep(wanted ? 2000 : 5000);
            }
        }
    }

    static readonly object logGate = new object();
    // Its own log beside itself: as admin it never writes into the person's data folder, where a link could send the
    // write to another file. Kept under 256 KB.
    static void Log(string text)
    {
        lock (logGate)
            try
            {
                var file = Path.Combine(Here, "helper.log");
                if (File.Exists(file) && new FileInfo(file).Length > 262144) File.Delete(file);
                File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + text + Environment.NewLine);
            }
            catch (Exception) { }
    }

    static string Esc(string s)
    {
        var b = new StringBuilder();
        foreach (var c in s ?? "")
            if (c == '"' || c == '\\') b.Append('\\').Append(c);
            else if (c < 32 || c > 126) b.Append("\\u").Append(((int)c).ToString("x4"));
            else b.Append(c);
        return b.ToString();
    }

    static string Item(string id, string name, double value, string unit, double max)
    {
        return "{\"id\":\"" + Esc(id) + "\",\"name\":\"" + Esc(name) + "\",\"value\":" + value.ToString("R", CultureInfo.InvariantCulture) +
            ",\"unit\":\"" + Esc(unit) + "\",\"max\":" + max.ToString(CultureInfo.InvariantCulture) + "}";
    }

    static string Sha(byte[] bytes)
    {
        using (var s = SHA256.Create()) return BitConverter.ToString(s.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }

    // ---------- LibreHardwareMonitor, loaded from the zip after checking it, so no loose file can be swapped in ----------

    static void OpenLhm()
    {
        var bytes = File.ReadAllBytes(Path.Combine(Here, "LibreHardwareMonitor.zip"));
        if (Sha(bytes) != LhmHash) throw new Exception("LibreHardwareMonitor.zip changed, so it was not used.");
        zip = new ZipArchive(new MemoryStream(bytes)); // libraries come out of it only when asked for
        AppDomain.CurrentDomain.AssemblyResolve += (o, args) => Library(new AssemblyName(args.Name).Name);
        var lhm = Library("LibreHardwareMonitorLib");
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
        using (var p = Process.GetCurrentProcess()) Log("sensor helper ready: " + p.PrivateMemorySize64 / 1048576 + " MB");
    }

    static Assembly Library(string name)
    {
        var e = zip.Entries.FirstOrDefault(x => x.Name.Equals(name + ".dll", StringComparison.OrdinalIgnoreCase));
        if (e == null) return null;
        using (var m = new MemoryStream()) { using (var s = e.Open()) s.CopyTo(m); return Assembly.Load(m.ToArray()); }
    }

    static object P(object o, Type t, string name) { return t.GetProperty(name).GetValue(o); }

    static int tick;
    static List<string> ReadLhm()
    {
        tick++;
        var list = new List<string>();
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
                    if (double.IsNaN(v) || double.IsInfinity(v)) continue; // JSON has no NaN
                    string unit; double max = 0;
                    if (type == "Temperature") { unit = "°C"; max = 100; }
                    else if (type == "Fan") unit = "RPM";
                    else if (type == "Power" && kind == "Cpu" && name.Contains("Package")) unit = "W";
                    else continue;
                    var label = kind == "Cpu" ? (name.StartsWith("CPU") ? name : "CPU " + name)
                        : kind == "Motherboard" || kind == "SuperIO" ? name
                        : kind == "Storage" ? hwName + (name == "Temperature" ? " temperature" : " " + name)
                        : hwName + " " + name;
                    list.Add(Item("hw:" + P(s, iSensor, "Identifier"), label, Math.Round(v, 1), unit, max));
                }
        }
        return list;
    }

    // ---------- FPS: PresentMon on the game in front (a full-screen window that is not the desktop or a browser) ----------

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr w, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MonitorInfo info);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
    static readonly string[] notGames = { "explorer", "msedge", "chrome", "firefox", "Xeneon Control Center", "iCUE", "ApplicationFrameHost" };
    static Process presentMon;
    static int fpsPid, frames;
    static DateTime countedAt;

    static double Fps()
    {
        var pm = Path.Combine(Here, "PresentMon.exe");
        if (!File.Exists(pm)) return -1;
        int pid = 0;
        var w = GetForegroundWindow();
        Rect r;
        if (w != IntPtr.Zero && GetWindowRect(w, out r))
        {
            GetWindowThreadProcessId(w, out pid);
            var mi = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            bool full = GetMonitorInfo(MonitorFromWindow(w, 2), ref mi) &&
                r.L <= mi.Monitor.L && r.T <= mi.Monitor.T && r.R >= mi.Monitor.R && r.B >= mi.Monitor.B;
            string name = "";
            try { name = Process.GetProcessById(pid).ProcessName; } catch (Exception) { }
            if (!full || notGames.Any(n => n.Equals(name, StringComparison.OrdinalIgnoreCase))) pid = 0;
        }
        if (pid == 0) { StopFps(); return 0; }
        if (pid != fpsPid || presentMon == null || presentMon.HasExited)
        {
            StopFps();
            if (Sha(File.ReadAllBytes(pm)) != PresentMonHash) return -1; // checked before every start, not only the first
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

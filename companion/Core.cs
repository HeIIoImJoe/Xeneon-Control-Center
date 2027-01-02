using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Windows.Foundation;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]
[assembly: System.Reflection.AssemblyTitle("TileDock")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyProduct("TileDock")]

// ---------- JSON helpers (objects are Dictionary<string, object>, arrays are object[]) ----------

static class J
{
    static JavaScriptSerializer New() { return new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 200 }; }
    public static string Text(object o) { return New().Serialize(o); }
    public static object Parse(string s) { return string.IsNullOrEmpty(s) ? null : New().DeserializeObject(s); }

    public static Dictionary<string, object> O(params object[] pairs)
    {
        var d = new Dictionary<string, object>();
        for (int i = 0; i < pairs.Length; i += 2) d[(string)pairs[i]] = pairs[i + 1];
        return d;
    }

    // Walks "a.b.0.c"; returns null when any step is missing.
    public static object Get(object o, string path)
    {
        foreach (var key in path.Split('.'))
        {
            var d = o as IDictionary<string, object>;
            if (d != null) { if (!d.TryGetValue(key, out o)) return null; continue; }
            var a = o as object[];
            int i;
            if (a == null || !int.TryParse(key, out i) || i >= a.Length) return null;
            o = a[i];
        }
        return o;
    }

    public static string S(object o, string path) { var v = Get(o, path); return v == null ? "" : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture); }
    public static double N(object o, string path) { var v = Get(o, path); return v == null ? 0 : Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture); }
    public static bool B(object o, string path) { var v = Get(o, path); return v is bool && (bool)v; }
    public static object[] A(object o, string path) { return Get(o, path) as object[] ?? new object[0]; }
    public static string Num(double n) { return n.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture); }
}

static class Log
{
    static readonly object gate = new object();
    public static void Write(string text)
    {
        lock (gate)
        {
            try
            {
                var file = Path.Combine(Store.Dir, "companion.log");
                if (File.Exists(file) && new FileInfo(file).Length > 500000)
                {
                    // One older log is kept, so what led up to a problem is not lost.
                    File.Delete(file + ".old");
                    File.Move(file, file + ".old");
                }
                File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + text + Environment.NewLine);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}

// ---------- Files: layout, key and encrypted sign-ins, all in the project's data folder ----------

static class Store
{
    public static readonly string Dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "data");
    public static string Token;
    public static int Revision = 1;
    public static bool FirstRun; // no key existed yet: this PC has never run the app
    static readonly object gate = new object();
    static object config;
    static Dictionary<string, object> secrets;

    public static void Load()
    {
        Directory.CreateDirectory(Dir);
        var tokenFile = Path.Combine(Dir, "token.txt");
        if (!File.Exists(tokenFile))
        {
            FirstRun = true;
            var bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            File.WriteAllText(tokenFile, BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant());
        }
        Token = File.ReadAllText(tokenFile).Trim();

        var configFile = Path.Combine(Dir, "config.json");
        if (File.Exists(configFile))
        {
            try { config = J.Parse(File.ReadAllText(configFile)); }
            catch (Exception e)
            {
                File.Copy(configFile, configFile + ".broken", true);
                Log.Write("config.json unreadable, kept as config.json.broken: " + e.Message);
                // The layout as it was one save earlier, rather than an empty panel.
                try
                {
                    config = J.Parse(File.ReadAllText(configFile + ".bak"));
                    if (J.Get(config, "panels") == null) config = null;
                    else { File.Copy(configFile + ".bak", configFile, true); Log.Write("The layout was put back from config.json.bak"); }
                }
                catch (Exception x) { config = null; Log.Write("config.json.bak could not be used either: " + x.Message); }
            }
        }

        secrets = new Dictionary<string, object>();
        var secretFile = Path.Combine(Dir, "signins.bin");
        if (File.Exists(secretFile))
        {
            try
            {
                var plain = ProtectedData.Unprotect(File.ReadAllBytes(secretFile), null, DataProtectionScope.CurrentUser);
                secrets = (Dictionary<string, object>)J.Parse(Encoding.UTF8.GetString(plain));
            }
            catch (Exception e)
            {
                // Kept, so the next sign-in saved does not write over the only copy.
                try { File.Copy(secretFile, secretFile + ".broken", true); } catch (Exception) { }
                Log.Write("Saved sign-ins unreadable, kept as signins.bin.broken: " + e.Message);
            }
        }
    }

    public static object Config { get { lock (gate) return config; } }

    // ---------- Backups of the layout, in data\backups ----------
    public static readonly string BackupDir = Path.Combine(Dir, "backups");

    // Saves the current layout as a backup file and returns its name. Automatic ones are pruned to the newest 30.
    public static string Backup(string label, bool automatic = false)
    {
        lock (gate)
        {
            if (config == null) return null;
            Directory.CreateDirectory(BackupDir);
            var clean = Regex.Replace(label ?? "", @"[^\w\- ]", "").Trim();
            var name = (automatic ? "auto " : "") + DateTime.Now.ToString("yyyy-MM-dd HH-mm-ss") + (clean.Length > 0 ? " " + clean : "") + ".json";
            File.WriteAllText(Path.Combine(BackupDir, name), J.Text(config));
            if (automatic)
                foreach (var old in new DirectoryInfo(BackupDir).GetFiles("auto *.json").OrderByDescending(f => f.Name).Skip(30)) old.Delete();
            return name;
        }
    }

    public static object[] Backups()
    {
        if (!Directory.Exists(BackupDir)) return new object[0];
        return new DirectoryInfo(BackupDir).GetFiles("*.json").OrderByDescending(f => f.LastWriteTimeUtc)
            .Select(f => J.O("name", f.Name, "at", f.LastWriteTime.ToString("d MMM yyyy, HH:mm"), "kb", Math.Max(1, f.Length / 1024), "auto", f.Name.StartsWith("auto "))).ToArray();
    }

    // Reads a layout (from a backup or an uploaded file); keeps the current one as a backup first.
    public static void Restore(object value)
    {
        var d = value as Dictionary<string, object>;
        if (d == null || !(d.ContainsKey("panels") && d["panels"] is Dictionary<string, object>)) throw new ArgumentException("That is not a TileDock layout.");
        Backup("before restore");
        SaveConfig(value);
    }

    public static void RestoreBackup(string name)
    {
        var file = Path.Combine(BackupDir, Path.GetFileName(name ?? ""));
        if (!file.EndsWith(".json") || !File.Exists(file)) throw new ArgumentException("That backup is gone.");
        Restore(J.Parse(File.ReadAllText(file)));
    }

    static DateTime lastAuto = DateTime.MinValue;

    // seen: the version the change was made to. False when the layout has moved on since, and nothing is saved.
    public static bool SaveConfig(object value, int? seen = null)
    {
        lock (gate)
        {
            if (seen != null && seen != Revision) return false;
            if (config != null && J.Text(value) == J.Text(config)) return true; // nothing changed
            // A copy of the layout as it was, at most once a day, so a bad change can always be undone.
            if (config != null && DateTime.Now - lastAuto > TimeSpan.FromHours(24))
            {
                var newest = Directory.Exists(BackupDir) ? new DirectoryInfo(BackupDir).GetFiles("auto *.json").Select(f => f.LastWriteTime).DefaultIfEmpty(DateTime.MinValue).Max() : DateTime.MinValue;
                lastAuto = newest;
                if (DateTime.Now - newest > TimeSpan.FromHours(24)) { Backup("", true); lastAuto = DateTime.Now; }
            }
            config = value;
            Revision++;
            var file = Path.Combine(Dir, "config.json");
            File.WriteAllText(file + ".new", J.Text(value));
            if (File.Exists(file)) File.Replace(file + ".new", file, file + ".bak");
            else File.Move(file + ".new", file);
        }
        OverlayThemes.Apply(value); // a theme pack's colours on the keyboard overlay (Themes.cs)
        return true;
    }

    public static string Secret(string key) { lock (gate) return J.S(secrets, key); }
    public static string[] SecretNames() { lock (gate) return secrets.Keys.ToArray(); }

    public static void SetSecret(string key, string value)
    {
        lock (gate)
        {
            secrets[key] = value;
            var data = ProtectedData.Protect(Encoding.UTF8.GetBytes(J.Text(secrets)), null, DataProtectionScope.CurrentUser);
            WriteWhole(Path.Combine(Dir, "signins.bin"), data);
        }
    }

    // Written beside the file, onto the disk, then swapped in: a crash or power cut leaves the old file or the new one, never half.
    internal static void WriteWhole(string file, byte[] data)
    {
        using (var f = new FileStream(file + ".new", FileMode.Create, FileAccess.Write, FileShare.None)) { f.Write(data, 0, data.Length); f.Flush(true); }
        if (File.Exists(file)) File.Replace(file + ".new", file, null);
        else File.Move(file + ".new", file);
    }
}

// ---------- Outgoing HTTP and Windows Runtime helpers ----------

class HttpFail : Exception
{
    public int Status; public string Body;
    public HttpFail(int status, string body) : base("HTTP " + status + " " + (body != null && body.Length > 300 ? body.Substring(0, 300) + "..." : body)) { Status = status; Body = body; }
}

static class Web
{
    public static string Send(string method, string url, string body = null, string type = "application/json", string auth = null, int timeout = 5000)
    {
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Method = method;
        r.Timeout = r.ReadWriteTimeout = timeout;
        r.Proxy = r.RequestUri.IsLoopback ? null : r.Proxy;
        r.UserAgent = "XeneonControlCenter/1.0";
        if (auth != null) r.Headers["Authorization"] = auth;
        // SteelSeries GG uses its own certificate on this PC.
        if (r.RequestUri.IsLoopback) r.ServerCertificateValidationCallback = delegate { return true; };
        if (body != null)
        {
            var data = Encoding.UTF8.GetBytes(body);
            r.ContentType = type;
            r.ContentLength = data.Length;
            using (var s = r.GetRequestStream()) s.Write(data, 0, data.Length);
        }
        else if (method != "GET") r.ContentLength = 0;
        try
        {
            using (var res = r.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res == null) throw;
            using (res)
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) throw new HttpFail((int)res.StatusCode, reader.ReadToEnd());
        }
    }
}

static class Rt
{
    public static T Wait<T>(IAsyncOperation<T> op, int timeout = 8000)
    {
        for (int waited = 0; op.Status == AsyncStatus.Started; waited += 5)
        {
            if (waited > timeout) { op.Cancel(); throw new TimeoutException("Windows did not answer in time."); }
            Thread.Sleep(5);
        }
        return op.GetResults();
    }
}

// ---------- Services: each keeps a snapshot fresh while a dashboard is open ----------

// Counts changes to any service's state, so the dashboard can wait for the next one instead of asking every second.
static class Changes
{
    static readonly object gate = new object();
    static long version;

    public static long Version { get { lock (gate) return version; } }

    public static void Bump() { lock (gate) { version++; Monitor.PulseAll(gate); } }

    // The same, for a service whose reading changed: a reply can then say which ones are new since the last ask.
    public static void Bump(Service read) { lock (gate) { version++; read.TextVersion = version; Monitor.PulseAll(gate); } }

    // Returns once something has changed since "after", or when the time is up.
    public static long Wait(long after, int milliseconds)
    {
        var until = DateTime.UtcNow.AddMilliseconds(milliseconds);
        lock (gate)
        {
            while (version <= after)
            {
                var left = (int)(until - DateTime.UtcNow).TotalMilliseconds;
                if (left <= 0 || !Monitor.Wait(gate, left)) break;
            }
            return version;
        }
    }
}

abstract class Service
{
    public readonly string Name;
    readonly int interval;
    readonly AutoResetEvent wake = new AutoResetEvent(false);
    volatile object snapshot;
    volatile string lastText;
    long textVersion;
    // The version (Changes) at which this service's reading last changed.
    public long TextVersion { get { return Interlocked.Read(ref textVersion); } set { Interlocked.Exchange(ref textVersion, value); } }

    protected Service(string name, int interval) { Name = name; this.interval = interval; }

    public object Snapshot { get { return snapshot; } }
    // The snapshot as JSON, already written when it was read: the screens' state replies reuse it instead of writing
    // every service again several times a second (Server.cs).
    public string SnapshotText { get { return lastText ?? "null"; } }
    protected abstract object Read();
    public virtual object Do(string action, object args) { throw new ArgumentException("Unknown action: " + action); }
    public void Refresh() { wake.Set(); }
    // Actions that only ask something and change nothing, so the service is not read again after them. (A mixer's level
    // meters ask eight times a second: reading every app's sound after each cost far more than the asking.)
    public virtual bool OnlyAsks(string action) { return false; }

    // Services keep reading only while a screen shows something that uses them, unless they must listen all the time
    // (a doorbell ring, a call, a reminder shows whatever page is up).
    public virtual bool AlwaysOn { get { return false; } }
    long wantedAt = -60000;
    static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    public bool Wanted { get { return AlwaysOn || clock.ElapsedMilliseconds - Interlocked.Read(ref wantedAt) < 10000; } }
    // A screen (or the keyboard) shows something that uses this service, AlwaysOn aside: for services that read less
    // while only listening for pop-ups (transport, traffic).
    public bool Shown { get { return clock.ElapsedMilliseconds - Interlocked.Read(ref wantedAt) < 10000; } }
    public virtual void Want() { WantRead(); }
    // What a screen's own list asks for (Server.cs): the same, unless a service has a part to ask for by itself (SystemService).
    public void WantRead()
    {
        bool was = Wanted;
        Interlocked.Exchange(ref wantedAt, clock.ElapsedMilliseconds);
        if (!was) wake.Set(); // just came on screen: read now rather than at the next turn
    }

    // What reading costs: processor time used by this service's own thread, and how many reads.
    public double CpuMs; public long Reads;
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern IntPtr GetCurrentThread();
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern bool GetThreadTimes(IntPtr thread, out long created, out long exited, out long kernel, out long user);
    static double ThreadCpuMs() { long a, b, k, u; return GetThreadTimes(GetCurrentThread(), out a, out b, out k, out u) ? (k + u) / 10000.0 : 0; }

    public void Start()
    {
        new Thread(Loop) { IsBackground = true, Name = Name }.Start();
    }

    // Some services hand over lists that a tap can change while they are being written out: then it is written again.
    internal static string TextOf(object value)
    {
        for (int tries = 1; ; tries++)
            try { return J.Text(value); }
            catch (Exception) { if (tries == 5) throw; Thread.Sleep(5 * tries); }
    }

    void Loop()
    {
        string lastError = null;
        while (true)
        {
            if (Server.Active && (Wanted || snapshot == null))
            {
                Reads++;
                string text;
                try { var next = Read(); text = TextOf(next); snapshot = next; lastError = null; }
                catch (Exception e)
                {
                    snapshot = J.O("error", e.Message);
                    text = J.Text(snapshot);
                    if (e.Message != lastError) Log.Write(Name + ": " + e);
                    lastError = e.Message;
                }
                if (text != lastText) { lastText = text; Changes.Bump(this); }
                CpuMs = ThreadCpuMs();
            }
            wake.WaitOne(Server.Active && Wanted ? interval : 1000);
        }
    }
}

// ---------- Tray app ----------

static class Program
{
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string RunName = "XeneonControlCenter";
    public static readonly Dictionary<string, Service> Services = new Dictionary<string, Service>();

    [STAThread]
    static void Main(string[] args)
    {
        // A Windows compatibility marker inherited from whatever started this app makes Edge restart itself on every
        // launch (its "compat layer relaunch"), which lost track of the hidden browsers and the panel. Children do not need it.
        Environment.SetEnvironmentVariable("__COMPAT_LAYER", null);
        // The sensor helper and its setup (Hardware.cs) run as separate processes with admin rights.
        if (args.Length >= 1 && args[0] == "--sensors") { SensorHelper.Run(); return; }
        if (args.Length >= 2 && args[0] == "--sensor-setup") { Environment.Exit(SensorHelper.Setup(args[1])); }
        if (args.Length >= 1 && args[0] == "--sensor-remove") { Environment.Exit(SensorHelper.Remove()); }
        // After an update the new version waits for the old one to close before it starts.
        int after;
        if (args.Length == 2 && args[0] == "--after" && int.TryParse(args[1], out after))
            try { System.Diagnostics.Process.GetProcessById(after).WaitForExit(30000); } catch (ArgumentException) { }
        // A new download next to a copy that is already set up: offer to carry on there (OldCopy.cs).
        if (args.Length == 2 && args[0] == "--carry-on") { OldCopy.CarryOn(args[1]); return; }
        if (args.Length == 0 && OldCopy.Offer()) return;
        UpdateService.Tidy();
        bool first;
        using (var mutex = new Mutex(true, "XeneonControlCenter", out first))
        {
            if (!first) { System.Diagnostics.Process.Start(Server.Url); return; }

            // An error on the window thread must not show Windows' "Continue / Quit" box: Quit closed the app with nothing
            // in the log. It is logged and the app carries on. This has to be set before any window exists.
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (s, e) => WindowError(e.Exception);

            Store.Load();
            OverlayThemes.Apply(Store.Config); // a theme pack's colours on the keyboard overlay (Themes.cs)
            UpdateService.KeyWidget();
            // So a start at sign-in (or the lack of one) shows in the log.
            Log.Write("started" + (Environment.CurrentDirectory.Equals(Environment.SystemDirectory, StringComparison.OrdinalIgnoreCase) ? " with Windows" : ""));
            AppDomain.CurrentDomain.UnhandledException += (s, e) => { Log.Write("Crash: " + e.ExceptionObject); if (e.IsTerminating) RestartAfterCrash(); };
            try { SystemEvents.SessionEnding += (s, e) => exitReason = "Windows is signing out or shutting down"; } catch (Exception) { }
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            ServicePointManager.DefaultConnectionLimit = 20;
            ServicePointManager.Expect100Continue = false;

            new System.Threading.Thread(MoveStartToTask) { IsBackground = true }.Start();
            Go2Rtc.Stop(); // one left over from an earlier run
            ClipService.KillLeftovers();
            SpeedService.KillBrowsers();
            foreach (var s in new Service[] { new AudioService(), new MicService(), new MediaService(), new SonarService(), new PrismService(), new SystemService(),
                new NetworkService(), new DisplayService(), new MsiMonitorService(), new PowerService(), new DiscordService(), new YtmService(), new ActionService(), new SensorService(), new CameraService(), new CctvService(), new DoorbellService(), new LightService(), new ClipService(), new SpeedService(), new BudsService(), new WebcamService(), new SpotifyService(), new BambuService(), new MomentsService(), new NvidiaService(), new NotesService(), new GamesService(), new VpnService(), new FoodService(), new ParcelService(), new LoadoutService(), new CenterpieceService(), new SoundService(), new HardwareService(), new UpdateService(), new PluginService(), new PackService(), new ItService(), new ForegroundService(), new AppsService(), new ScrapersService(), new ControllersService(), new WhatsAppService(), new PuffcoService(), new CalendarService(), new ObsService(), new ObsMetersService(), new HassService(), new StreamsService(), new WallpaperService(), new PhotoService(), new TransportService(), new TrafficService(), new QuakeService(), new IssService(), new WorldWatchService(), new DiagnosticsService(), new PopOutService() })
            {
                Services[s.Name] = s;
                s.Start();
            }

            try { Server.Start(); }
            catch (Exception e)
            {
                Log.Write("Server: " + e);
                MessageBox.Show("TileDock could not start its local server on port " + Server.Port + ".\n\n" + e.Message, "TileDock");
                return;
            }

            Standalone.Start();
            new Thread(YtmWeb.Preload) { IsBackground = true }.Start();
            PopOuts.Start(); // tiles popped out last time open again (PopOut.cs)
            Application.EnableVisualStyles();
            var menu = new ContextMenuStrip();
            menu.Items.Add("Open editor", null, (s, e) => System.Diagnostics.Process.Start(Server.Url));
            var auto = new ToolStripMenuItem("Start with Windows") { CheckOnClick = true, Checked = StartsWithWindows };
            auto.Click += (s, e) => StartsWithWindows = auto.Checked;
            menu.Items.Add(auto);
            updateItem = new ToolStripMenuItem("Check for updates");
            updateItem.Click += (s, e) => new System.Threading.Thread(() =>
            {
                var u = (UpdateService)Services["update"];
                var snap = u.Do(UpdateService.Newer(latestOffered, UpdateService.Current) ? "install" : "check", null);
                if (snap != null && !(J.Get(snap, "available") is bool && (bool)J.Get(snap, "available")))
                    Notify(J.S(snap, "problem") != "" ? "Could not check for updates" : "Up to date", J.S(snap, "problem") != "" ? J.S(snap, "problem") : "Version " + UpdateService.Current + " is the latest.");
                else if (snap == null) Notify("Updating", "Downloading version " + latestOffered + ". The app restarts by itself when it is done.");
            }) { IsBackground = true }.Start();
            menu.Items.Add(updateItem);
            // A redacted report for a support request (Diagnostics.cs); it refuses to copy if anything private survives.
            menu.Items.Add("Copy diagnostic report", null, (s, e) => new System.Threading.Thread(() =>
            {
                try { var n = Diagnostics.Copy(); Notify("Diagnostic report copied", n + " lines, with private details removed. Paste it into your support request."); }
                catch (Exception x) { Notify("Diagnostic report not copied", x.Message); }
            }) { IsBackground = true }.Start());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Choose how to use it...", null, (s, e) => Welcome.Show());
            menu.Items.Add("Let screens connect again", null, (s, e) => Pairing.Reset()); // after too many wrong codes (companion\Pairing.cs)
            Standalone.AddMenu(menu);
            PopOuts.AddMenu(menu);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Exit", null, (s, e) => { exitReason = "Exit in the tray menu"; Application.Exit(); });
            using (var icon = new NotifyIcon { Text = "TileDock", Icon = MakeIcon(), ContextMenuStrip = menu, Visible = true })
            {
                tray = icon;
                ui = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();
                if (latestOffered != null) updateItem.Text = "Install update " + latestOffered;
                icon.DoubleClick += (s, e) => System.Diagnostics.Process.Start(Server.Url);
                icon.BalloonTipClicked += (s, e) => System.Diagnostics.Process.Start(Server.Url);
                // First run: ask how it is to be used (iCUE, the Edge without iCUE, another screen, floating); the tray changes it later.
                if (Store.FirstRun || args.Contains("--welcome")) Welcome.Show();
                Application.Run();
                Log.Write("closing: " + exitReason);
                icon.Visible = false;
                PopOuts.Close();
                Standalone.Close();
                Go2Rtc.Stop();
                ClipService.KillLeftovers();
            }
        }
    }

    // Why the app is closing, for the log. Anything that closes it says so first.
    static volatile string exitReason = "reason not recorded";

    // An error on the window thread: logged, and the app keeps running. The same error is logged once a minute at most.
    static string lastWindowError; static DateTime lastWindowErrorAt;
    static void WindowError(Exception e)
    {
        var text = e == null ? "unknown" : e.GetType().Name + ": " + e.Message;
        if (text == lastWindowError && DateTime.Now - lastWindowErrorAt < TimeSpan.FromMinutes(1)) return;
        lastWindowError = text; lastWindowErrorAt = DateTime.Now;
        Log.Write("window error (the app carried on): " + e);
    }

    // After a crash that ends the app, start it again, unless it has already crashed three times in the last ten minutes.
    static void RestartAfterCrash()
    {
        try
        {
            exitReason = "a crash";
            var file = Path.Combine(Store.Dir, "crash-restarts.txt");
            var recent = new List<DateTime>();
            if (File.Exists(file))
                foreach (var line in File.ReadAllLines(file))
                {
                    DateTime t;
                    if (DateTime.TryParse(line, null, System.Globalization.DateTimeStyles.RoundtripKind, out t) && DateTime.UtcNow - t < TimeSpan.FromMinutes(10)) recent.Add(t);
                }
            if (recent.Count >= 3) { Log.Write("crashed 3 times in 10 minutes, so it was not started again"); return; }
            recent.Add(DateTime.UtcNow);
            File.WriteAllLines(file, recent.Select(t => t.ToString("o")).ToArray());
            var exe = System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(exe, "--after " + System.Diagnostics.Process.GetCurrentProcess().Id) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe) });
            Log.Write("starting again after the crash");
        }
        catch (Exception x) { try { Log.Write("could not start again after the crash: " + x.Message); } catch (Exception) { } }
    }

    static NotifyIcon tray;
    static ToolStripMenuItem updateItem;
    static string latestOffered;
    static SynchronizationContext ui;

    // The tray menu offers an update once one is found.
    public static void UpdateMenu(string version)
    {
        latestOffered = version;
        var c = ui;
        if (c != null) c.Post(_ => { if (updateItem != null) updateItem.Text = "Install update " + version; }, null);
    }

    // Closes the app from any thread (used after an update has been put in place).
    public static void Quit()
    {
        exitReason = "an update was installed";
        var c = ui;
        if (c != null) c.Post(_ => Application.Exit(), null); else Environment.Exit(0);
    }

    // Runs a piece of window code on the tray's UI thread, from any thread (companion\Pairing.cs's code window).
    // False while the tray is still starting, when there is no UI thread to run it on yet.
    public static bool OnUi(Action a)
    {
        var c = ui;
        if (c == null) return false;
        c.Post(_ => { try { a(); } catch (Exception e) { Log.Write("window: " + e.Message); } }, null);
        return true;
    }

    // A Windows notification from the tray icon; clicking it opens the editor.
    public static void Notify(string title, string text)
    {
        var t = tray;
        if (t == null) return;
        try { t.ShowBalloonTip(10000, title, text, ToolTipIcon.Info); }
        catch (Exception e) { Log.Write("notify: " + e.Message); }
    }

    static bool StartsWithWindows
    {
        get { return RunValue() != null || StartupTask.Exists(); }
        set
        {
            // A sign-in task starts sooner than the Run key (StartupTask.cs); the Run key stays the fallback.
            bool task = value && StartupTask.Register(Application.ExecutablePath);
            if (!value) StartupTask.Remove();
            using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (value && !task) k.SetValue(RunName, "\"" + Application.ExecutablePath + "\"");
                else k.DeleteValue(RunName, false);
            }
        }
    }

    static string RunValue() { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k == null ? null : k.GetValue(RunName) as string; }

    // Moves an existing Run-key start over to the sign-in task, once, but only when it starts this very exe: a test
    // copy run from another folder leaves the real install's start alone.
    static void MoveStartToTask()
    {
        try
        {
            var run = RunValue();
            if (run == null || !string.Equals(run.Trim().Trim('"'), Application.ExecutablePath, StringComparison.OrdinalIgnoreCase)) return;
            if (!StartupTask.Register(Application.ExecutablePath)) return;
            using (var k = Registry.CurrentUser.CreateSubKey(RunKey)) k.DeleteValue(RunName, false);
            Log.Write("startup: now starts from a sign-in task, without Windows' startup delay");
        }
        catch (Exception e) { Log.Write("startup: " + e.Message); }
    }

    static Icon MakeIcon()
    {
        using (var b = new Bitmap(32, 32))
        using (var g = Graphics.FromImage(b))
        {
            g.Clear(Color.Transparent);
            using (var light = new SolidBrush(Color.FromArgb(255, 122, 69)))
            {
                g.FillRectangle(Brushes.White, 3, 8, 12, 16);
                g.FillRectangle(light, 17, 8, 12, 7);
                g.FillRectangle(Brushes.White, 17, 17, 12, 7);
            }
            return Icon.FromHandle(b.GetHicon());
        }
    }
}

// ---------- Where windows for you go ----------
// Pickers and sign-in windows open on the main monitor, never on the Xeneon Edge (iCUE holds that screen,
// so a window there cannot be used) and never off the edge of a screen.
static class Screens
{
    static bool Strip(System.Drawing.Rectangle r) { return r.Height > 0 && r.Width >= r.Height * 3; } // the Edge is 2560 x 720

    public static System.Drawing.Rectangle Main()
    {
        var all = System.Windows.Forms.Screen.AllScreens;
        var primary = System.Windows.Forms.Screen.PrimaryScreen;
        if (primary != null && !Strip(primary.Bounds)) return primary.WorkingArea;
        var best = all.Where(s => !Strip(s.Bounds)).OrderByDescending(s => s.Bounds.Width * s.Bounds.Height).FirstOrDefault();
        return (best ?? primary ?? all[0]).WorkingArea;
    }

    // A window of about this size, centred on the main monitor and inside it.
    public static System.Drawing.Rectangle Centred(int width, int height)
    {
        var m = Main();
        int w = Math.Min(width, m.Width - 40), h = Math.Min(height, m.Height - 40);
        return new System.Drawing.Rectangle(m.X + (m.Width - w) / 2, m.Y + (m.Height - h) / 2, w, h);
    }
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

// ---------- VPN: Proton VPN and NordVPN ----------
// NordVPN has a documented command line (nordvpn -c / -d). Proton VPN has none on Windows, so the companion presses the
// buttons in Proton's own window through Windows UI Automation, as a screen reader would. Whether each is connected comes
// from its network adapter, and Proton's server name from its log, so neither app has to be open to show the state.

class VpnService : Service
{
    static readonly string protonDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Proton", "VPN");
    static readonly string protonLauncher = Path.Combine(protonDir, "ProtonVPN.Launcher.exe");
    static readonly string protonLog = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Proton", "Proton VPN", "Logs", "client-logs.txt");
    static readonly string nordExe = new[] { "nordvpn.exe", "NordVPN.exe" }
        .Select(n => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "NordVPN", n)).FirstOrDefault(File.Exists);

    readonly object gate = new object();
    string busy, busyWhat, problem; // what is being done right now, and the last thing that went wrong
    DateTime since = DateTime.MinValue; // when the tunnel came up

    // Windows says when a tunnel comes or goes. Otherwise it is looked at every 9 seconds, and every 3 only while something is
    // being connected or a tile shows what goes through the tunnel (that tile says so: "rates").
    object last; DateTime readAt, turnAt, ratesAt; volatile bool stale = true;
    public VpnService() : base("vpn", 3000)
    {
        NetworkChange.NetworkAddressChanged += (s, e) => { stale = true; Refresh(); };
        Run = (id, action, country) => { if (id == "nord") Nord(action, country); else if (action == "connect") ProtonConnect(country); else ProtonDisconnect(); };
        LoadPause();
    }

    // Read with no VPN tile on screen only for a tile that asks for it ("Tell me if it turns off", "Ask when these open"), or while paused.
    public override bool AlwaysOn { get { return pause != null || Watching(); } }
    int seenRevision = -1; bool watching;
    bool Watching()
    {
        if (seenRevision != Store.Revision)
        {
            seenRevision = Store.Revision;
            watching = TransportService.LayoutItems().Any(t => J.S(t, "type") == "vpn" && (J.B(t, "dropAlert") || J.S(t, "askFor").Trim() != ""));
        }
        return watching;
    }

    // ---------- Off without being asked: said once it has been off for 10 seconds, as changing server drops it for a moment ----------
    // It cannot tell a dropped connection from one turned off in the VPN's own app, so the panel only says that it is off.
    bool wasUp, askedOff; DateTime offAt = DateTime.MinValue; object dropped;
    // moving: something was being connected or disconnected when "up" was looked at. A tunnel still up then says nothing about
    // whether it was asked to go off.
    internal void Watch(bool up, DateTime now, bool moving = false)
    {
        lock (gate)
        {
            if (up) { wasUp = true; if (busy == null && !moving) askedOff = false; offAt = DateTime.MinValue; dropped = null; return; }
            if (busy != null || pause != null) return;
            if (wasUp) { wasUp = false; if (!askedOff) offAt = now; }
            if (offAt != DateTime.MinValue && (now - offAt).TotalSeconds >= 10) { offAt = DateTime.MinValue; dropped = (long)(now - new DateTime(1970, 1, 1)).TotalMilliseconds; }
        }
    }

    // ---------- Pause: off for a while, then asked about ----------
    // When the time is up nothing connects by itself: that would open the VPN's own window, or press its buttons. The panel says
    // that it is still off, with a Connect button. The pause is kept on disk, so a restart of this app does not leave the VPN off
    // unsaid. "Protected" is only ever said when the tunnel is seen to be up.
    class Paused { public string Vpn, Country, State; public DateTime Until; } // State: on, waiting (over, but not the moment to say so), over
    static readonly string pauseFile = Path.Combine(Store.Dir, "vpn-pause.json");
    volatile Paused pause;
    string chosen = ""; // the country last asked for here
    readonly AutoResetEvent pauseChanged = new AutoResetEvent(false);
    internal Func<bool> Tunnel = AnyUp;
    internal Action<string, string, string> Run; // which app, connect or disconnect, country
    internal Func<bool> Hold = Holding;
    internal int LookMs = 5000;

    static bool AnyUp()
    {
        return NetworkInterface.GetAllNetworkInterfaces().Any(a => a.OperationalStatus == OperationalStatus.Up &&
            Regex.IsMatch(a.Name + " " + a.Description, "ProtonVPN|NordLynx|NordVPN", RegexOptions.IgnoreCase));
    }

    // Not said in the middle of a game, nor behind the lock screen. Someone who has gone to another window for a moment is still
    // in their game: it counts until that program has closed.
    static bool Holding()
    {
        Service f;
        return Program.Services.TryGetValue("foreground", out f) && Holds(f.Snapshot, Running);
    }
    static volatile string played = ""; // the game last seen in front
    internal static bool Holds(object front, Func<string, bool> running)
    {
        var app = J.S(front, "app");
        if (J.B(front, "game")) { if (app != "" && !app.Equals("explorer", StringComparison.OrdinalIgnoreCase)) played = app; return true; }
        if (played != "" && !running(played)) played = "";
        return played != "" || J.B(front, "locked");
    }

    static readonly DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
    static double Stamp(DateTime at) { return (at - epoch).TotalMilliseconds; }

    readonly object writing = new object();
    void SavePause()
    {
        lock (writing) try
        {
            var p = pause;
            if (p == null) File.Delete(pauseFile);
            else Store.WriteWhole(pauseFile, Encoding.UTF8.GetBytes(J.Text(J.O("vpn", p.Vpn, "country", p.Country, "until", Stamp(p.Until), "state", p.State))));
        }
        catch (Exception e) { Log.Write("vpn: the pause could not be written down: " + e.Message); }
    }

    void LoadPause()
    {
        try
        {
            if (!File.Exists(pauseFile)) return;
            var d = J.Parse(File.ReadAllText(pauseFile));
            var p = new Paused { Vpn = J.S(d, "vpn"), Country = J.S(d, "country"), Until = epoch.AddMilliseconds(J.N(d, "until")), State = "on" };
            if (p.Vpn != "proton" && p.Vpn != "nord") return;
            pause = p;
            Keep(LookMs); // the other services are still starting
        }
        catch (Exception e) { Log.Write("vpn: the pause could not be read: " + e.Message); }
    }

    internal void Pause(string id, TimeSpan time)
    {
        lock (gate)
        {
            if (busy != null) throw new InvalidOperationException("Still busy with the last request.");
            busy = "disconnecting"; busyWhat = id; problem = null; stale = true; askedOff = true;
            Hold(); // notes the game in front now
            pause = new Paused { Vpn = id, Country = chosen, Until = DateTime.UtcNow + time, State = "on" };
        }
        SavePause();
        new Thread(() =>
        {
            try
            {
                Run(id, "disconnect", "");
                if (Tunnel()) throw new InvalidOperationException("The VPN did not turn off, so it is not paused.");
                pause.Until = DateTime.UtcNow + time;
            }
            catch (Exception e) { lock (gate) { pause = null; problem = e.Message; } Log.Write("vpn pause: " + e.Message); }
            lock (gate) { busy = null; busyWhat = null; stale = true; }
            SavePause();
            Refresh();
            if (pause != null) Keep();
        }) { IsBackground = true, Name = "vpn pause" }.Start();
    }

    void EndPause() { lock (gate) { pause = null; stale = true; } SavePause(); pauseChanged.Set(); Refresh(); }
    void Mark(Paused p, string state) { if (p.State == state) return; p.State = state; stale = true; SavePause(); Refresh(); }

    void Keep(int first = 0)
    {
        new Thread(() =>
        {
            Paused mine = pause;
            Thread.Sleep(first);
            while (true)
            {
                bool free;
                lock (gate) free = busy == null;
                var p = pause;
                if (p == null || p != mine) return;
                if (free && Tunnel()) { EndPause(); return; } // connected again, by the person
                var held = Hold(); // asked all along, so that a game left for a moment is known by the end
                var left = (p.Until - DateTime.UtcNow).TotalMilliseconds;
                if (left <= 0 && p.State != "over") Mark(p, held ? "waiting" : "over");
                pauseChanged.WaitOne((int)Math.Max(20, Math.Min(LookMs, left > 0 ? left : LookMs)));
            }
        }) { IsBackground = true, Name = "vpn paused" }.Start();
    }
    internal static bool Due(bool moving, DateTime readAt, DateTime turnAt, DateTime ratesAt, DateTime now)
    {
        return moving || (now - ratesAt).TotalSeconds < 20 || (now - readAt).TotalSeconds > 8 || (now - turnAt).TotalSeconds > 8;
    }

    protected override object Read()
    {
        var now = DateTime.UtcNow; bool moving, rates = (now - ratesAt).TotalSeconds < 20;
        lock (gate) moving = busy != null || stale;
        lock (gate) moving |= offAt != DateTime.MinValue;
        moving |= J.A(last, "vpns").Any(v => J.S(v, "status") == "connecting");
        var due = last == null || Due(moving, readAt, turnAt, ratesAt, now);
        turnAt = now;
        if (!due) return last;
        stale = false; readAt = now;
        bool changing; lock (gate) changing = busy != null; // before the look: a request may end while it is taken
        var adapters = NetworkInterface.GetAllNetworkInterfaces();
        var list = new List<object>();
        double down = 0, sent = 0;
        bool anyUp = false;
        if (File.Exists(protonLauncher))
        {
            var tunnel = adapters.FirstOrDefault(a => a.OperationalStatus == OperationalStatus.Up && (a.Name.IndexOf("ProtonVPN", StringComparison.OrdinalIgnoreCase) >= 0 || a.Description.IndexOf("ProtonVPN", StringComparison.OrdinalIgnoreCase) >= 0));
            var up = tunnel != null;
            var rated = rates && Rate(tunnel, "proton", out down, out sent);
            var log = ProtonLog();
            var status = up ? "connected" : log.Item1 == "Connecting" ? "connecting" : "disconnected";
            list.Add(J.O("id", "proton", "name", "Proton VPN", "status", status, "server", up ? log.Item2 : null,
                "country", up ? CountryOf(log.Item2) : null, "running", Running("ProtonVPN.Client"), "countries", true,
                "down", rated ? (object)Math.Round(down) : null, "up", rated ? (object)Math.Round(sent) : null));
            anyUp |= up;
        }
        if (nordExe != null)
        {
            var nord = adapters.FirstOrDefault(a => a.OperationalStatus == OperationalStatus.Up && (a.Description.IndexOf("NordLynx", StringComparison.OrdinalIgnoreCase) >= 0 || a.Name.IndexOf("NordLynx", StringComparison.OrdinalIgnoreCase) >= 0 || a.Description.IndexOf("NordVPN", StringComparison.OrdinalIgnoreCase) >= 0));
            var rated = rates && Rate(nord, "nord", out down, out sent);
            list.Add(J.O("id", "nord", "name", "NordVPN", "status", nord != null ? "connected" : "disconnected", "running", Running("NordVPN"), "countries", true,
                "down", rated ? (object)Math.Round(down) : null, "up", rated ? (object)Math.Round(sent) : null));
            anyUp |= nord != null;
        }
        Track(anyUp); Watch(anyUp, now, changing);
        var p = pause;
        lock (gate)
            return last = J.O("vpns", list.ToArray(), "busy", busy, "busyWhat", busyWhat, "problem", problem, "dropped", dropped,
                "pause", p == null ? null : J.O("vpn", p.Vpn, "country", p.Country, "until", Stamp(p.Until), "state", p.State),
                "since", since == DateTime.MinValue ? null : (object)(long)(since.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds);
    }

    // What went through the tunnel since the last reading, in bytes a second. False until there are two readings to compare.
    readonly Dictionary<string, Tuple<string, long, long, DateTime>> counted = new Dictionary<string, Tuple<string, long, long, DateTime>>();
    bool Rate(NetworkInterface tunnel, string id, out double down, out double up)
    {
        down = up = 0;
        Tuple<string, long, long, DateTime> last;
        counted.TryGetValue(id, out last);
        counted.Remove(id);
        if (tunnel == null) return false;
        long r, s;
        try { var stats = tunnel.GetIPStatistics(); r = stats.BytesReceived; s = stats.BytesSent; } catch (NetworkInformationException) { return false; }
        var now = DateTime.UtcNow;
        counted[id] = Tuple.Create(tunnel.Id, r, s, now);
        double seconds = last == null ? 0 : (now - last.Item4).TotalSeconds;
        if (last == null || last.Item1 != tunnel.Id || seconds < 0.5 || seconds > 15 || r < last.Item2 || s < last.Item3) return false;
        down = (r - last.Item2) / seconds; up = (s - last.Item3) / seconds;
        return true;
    }

    static bool Running(string name)
    {
        var all = Process.GetProcessesByName(name);
        foreach (var p in all) p.Dispose();
        return all.Length > 0;
    }

    void Track(bool up)
    {
        lock (gate)
        {
            if (up && since == DateTime.MinValue) since = DateTime.Now;
            if (!up && busy == null) since = DateTime.MinValue;
        }
    }

    // Proton's log ends with lines like "Status updated to Connected. Connected to server UK#885".
    static long logSize; static Tuple<string, string> logLast = Tuple.Create<string, string>(null, null);
    static Tuple<string, string> ProtonLog()
    {
        try
        {
            var info = new FileInfo(protonLog);
            if (!info.Exists) return logLast;
            if (info.Length == logSize) return logLast;
            logSize = info.Length;
            string tail;
            using (var f = new FileStream(protonLog, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                f.Seek(Math.Max(0, f.Length - 65536), SeekOrigin.Begin);
                tail = new StreamReader(f, Encoding.UTF8).ReadToEnd();
            }
            var m = Regex.Matches(tail, @"Status updated to (\w+)\.(?: Connected to server ([^\s|]+))?");
            if (m.Count > 0)
            {
                var last = m[m.Count - 1];
                string server = last.Groups[2].Success ? last.Groups[2].Value : null;
                if (server == null && last.Groups[1].Value == "Connected")
                    for (int i = m.Count - 1; i >= 0 && server == null; i--) if (m[i].Groups[2].Success) server = m[i].Groups[2].Value;
                logLast = Tuple.Create(last.Groups[1].Value, server);
            }
        }
        catch (IOException) { }
        return logLast;
    }

    // "UK#885" -> "UK"; "CH-US#3" (Secure Core) -> "US".
    static string CountryOf(string server)
    {
        if (string.IsNullOrEmpty(server)) return null;
        var code = server.Split('#')[0];
        return code.Contains("-") ? code.Substring(code.LastIndexOf('-') + 1) : code;
    }

    public override object Do(string action, object a)
    {
        var id = J.S(a, "vpn");
        if (action == "open")
        {
            if (id == "nord" && nordExe != null) Process.Start(nordExe);
            else ProtonWindow(true);
            return null;
        }
        if (action == "rates") { ratesAt = DateTime.UtcNow; return null; }
        // The address websites see, asked for only when tapped (the same service the IT tools use).
        if (action == "address")
        {
            string ip;
            try { ip = J.S(J.Parse(Web.Send("GET", "https://api.ipify.org?format=json")), "ip"); }
            catch (Exception) { throw new InvalidOperationException("Your public address could not be checked just now."); }
            if (ip == "") throw new InvalidOperationException("Your public address could not be checked just now.");
            return J.O("ip", ip);
        }
        if (action == "stayOff") { EndPause(); return null; }
        if (action != "connect" && action != "disconnect" && action != "pause") return base.Do(action, a);
        if (id != "proton" && id != "nord") throw new ArgumentException("Choose Proton VPN or NordVPN.");
        if (action == "pause")
        {
            var minutes = J.N(a, "minutes");
            if (minutes != 5 && minutes != 15 && minutes != 60) throw new ArgumentException("Pause for 5, 15 or 60 minutes.");
            if (!Tunnel()) throw new InvalidOperationException("The VPN is not connected, so there is nothing to pause.");
            Pause(id, TimeSpan.FromMinutes(minutes));
            return null;
        }
        var country = J.S(a, "country"); // a name as the app lists it, e.g. "United Kingdom"; empty for the fastest server
        lock (gate)
        {
            if (busy != null) throw new InvalidOperationException("Still busy with the last request.");
            busy = action == "connect" ? "connecting" : "disconnecting";
            busyWhat = id;
            problem = null;
            stale = true;
            if (action == "connect") chosen = country; else askedOff = true;
        }
        new Thread(() =>
        {
            try
            {
                Run(id, action, country);
            }
            catch (Exception e)
            {
                lock (gate) problem = e.Message;
                Log.Write("vpn " + id + " " + action + ": " + e.Message);
            }
            finally
            {
                lock (gate) { busy = null; busyWhat = null; stale = true; }
                Refresh();
            }
        }) { IsBackground = true, Name = "vpn " + action }.Start();
        return null;
    }

    // ---------- NordVPN ----------

    void Nord(string action, string country)
    {
        if (nordExe == null) throw new InvalidOperationException("NordVPN is not installed.");
        var args = action == "disconnect" ? "-d" : string.IsNullOrEmpty(country) ? "-c" : "-c -g \"" + country.Replace("\"", "") + "\"";
        using (var p = Process.Start(new ProcessStartInfo(nordExe, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(nordExe) }))
            p.WaitForExit(5000);
        WaitFor(action == "connect", 30);
    }

    // ---------- Proton VPN ----------

    static AutomationElement ById(AutomationElement root, string id)
    {
        return root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, id));
    }

    static void Press(AutomationElement button)
    {
        ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
    }

    // Proton's main window, opening it (from the tray, or starting the app) when asked to.
    static AutomationElement ProtonWindow(bool open, out bool opened)
    {
        opened = false;
        var found = FindProton();
        if (found != null || !open) return found;
        Process.Start(new ProcessStartInfo(protonLauncher) { WorkingDirectory = protonDir });
        opened = true;
        for (int i = 0; i < 60; i++)
        {
            Thread.Sleep(500);
            found = FindProton();
            // Ready once the connection card has drawn.
            if (found != null && (ById(found, "ConnectionCardConnectButton") != null || ById(found, "ConnectionCardDisconnectButton") != null)) return found;
        }
        throw new TimeoutException("Proton VPN did not open. Sign in to it once on this PC.");
    }

    static AutomationElement ProtonWindow(bool open) { bool opened; return ProtonWindow(open, out opened); }

    static AutomationElement FindProton()
    {
        foreach (var p in Process.GetProcessesByName("ProtonVPN.Client"))
            using (p)
            {
                var w = AutomationElement.RootElement.FindFirst(TreeScope.Children, new PropertyCondition(AutomationElement.ProcessIdProperty, p.Id));
                if (w != null) return w;
            }
        return null;
    }

    // Put the window back down if this opened it, so the main screen is not left with Proton on top.
    static void Tuck(AutomationElement win, bool opened)
    {
        if (!opened || win == null) return;
        try
        {
            object pattern;
            if (win.TryGetCurrentPattern(WindowPattern.Pattern, out pattern)) ((WindowPattern)pattern).SetWindowVisualState(WindowVisualState.Minimized);
        }
        catch (Exception) { }
    }

    void ProtonConnect(string country)
    {
        bool opened;
        var win = ProtonWindow(true, out opened);
        try
        {
            // Already on: switching country means dropping the current server first, as the app itself does.
            var off = ById(win, "ConnectionCardDisconnectButton");
            if (off != null)
            {
                if (string.IsNullOrEmpty(country)) return;
                Press(off);
                WaitFor(false, 15);
            }
            if (string.IsNullOrEmpty(country))
            {
                var go = ById(win, "ConnectionCardConnectButton");
                if (go == null) throw new InvalidOperationException("Proton VPN's Connect button was not found.");
                Press(go);
            }
            else
            {
                // The country list only draws the rows on screen, so search for the country first, as you would by hand.
                var search = ById(win, "SearchTextBox");
                if (search == null) throw new InvalidOperationException("Proton VPN's search box was not found.");
                var value = (ValuePattern)search.GetCurrentPattern(ValuePattern.Pattern);
                value.SetValue(country);
                AutomationElement button = null;
                for (int i = 0; i < 20 && button == null; i++)
                {
                    Thread.Sleep(250);
                    button = CountryButton(win, country);
                }
                if (button == null) { value.SetValue(""); throw new InvalidOperationException("Proton VPN has no servers in " + country + " on your plan."); }
                Press(button);
                Thread.Sleep(300);
                try { value.SetValue(""); } catch (Exception) { }
            }
            WaitFor(true, 30);
        }
        finally { Tuck(win, opened); }
    }

    // One Connect button left, and none of the countries' names above it differ: the search has narrowed the list to this one.
    static bool ProtonSearched(AutomationElement win, string country)
    {
        var box = ById(win, "SearchTextBox");
        return box != null && ((ValuePattern)box.GetCurrentPattern(ValuePattern.Pattern)).Current.Value == country;
    }

    // The country's own Connect button: in a row whose group carries the country's name.
    static AutomationElement CountryButton(AutomationElement win, string country)
    {
        var buttons = win.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        var walker = TreeWalker.ControlViewWalker;
        AutomationElement only = null;
        int seen = 0;
        foreach (AutomationElement b in buttons)
        {
            var id = b.Current.AutomationId ?? "";
            if (!id.StartsWith("Connect_to_")) continue;
            only = b; seen++;
            if (id.Equals("Connect_to_" + country, StringComparison.OrdinalIgnoreCase)) return b;
            var parent = walker.GetParent(b);
            for (int up = 0; up < 3 && parent != null; up++, parent = walker.GetParent(parent))
                if (string.Equals(parent.Current.Name, country, StringComparison.OrdinalIgnoreCase)) return b;
        }
        // Never simply the first of several: before the search has narrowed the list, that is some other country.
        return seen == 1 && ProtonSearched(win, country) ? only : null;
    }

    void ProtonDisconnect()
    {
        bool opened;
        var win = ProtonWindow(true, out opened);
        try
        {
            var off = ById(win, "ConnectionCardDisconnectButton");
            if (off == null) return;
            Press(off);
            WaitFor(false, 15);
        }
        finally { Tuck(win, opened); }
    }

    // Waits until the tunnel is up (or down), so the tile shows the real result.
    void WaitFor(bool up, int seconds)
    {
        for (int i = 0; i < seconds * 2; i++)
        {
            Thread.Sleep(500);
            if (AnyUp() == up) return;
            if (i % 4 == 3) Refresh();
        }
        if (up) throw new TimeoutException("The VPN did not connect in " + seconds + " seconds.");
    }
}

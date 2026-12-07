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

    public VpnService() : base("vpn", 3000) { }

    protected override object Read()
    {
        var adapters = NetworkInterface.GetAllNetworkInterfaces();
        var list = new List<object>();
        bool anyUp = false;
        if (File.Exists(protonLauncher))
        {
            var up = adapters.Any(a => a.OperationalStatus == OperationalStatus.Up && (a.Name.IndexOf("ProtonVPN", StringComparison.OrdinalIgnoreCase) >= 0 || a.Description.IndexOf("ProtonVPN", StringComparison.OrdinalIgnoreCase) >= 0));
            var log = ProtonLog();
            var status = up ? "connected" : log.Item1 == "Connecting" ? "connecting" : "disconnected";
            list.Add(J.O("id", "proton", "name", "Proton VPN", "status", status, "server", up ? log.Item2 : null,
                "country", up ? CountryOf(log.Item2) : null, "running", Running("ProtonVPN.Client"), "countries", true));
            anyUp |= up;
        }
        if (nordExe != null)
        {
            var nord = adapters.FirstOrDefault(a => a.OperationalStatus == OperationalStatus.Up && (a.Description.IndexOf("NordLynx", StringComparison.OrdinalIgnoreCase) >= 0 || a.Name.IndexOf("NordLynx", StringComparison.OrdinalIgnoreCase) >= 0 || a.Description.IndexOf("NordVPN", StringComparison.OrdinalIgnoreCase) >= 0));
            list.Add(J.O("id", "nord", "name", "NordVPN", "status", nord != null ? "connected" : "disconnected", "running", Running("NordVPN"), "countries", true));
            anyUp |= nord != null;
        }
        Track(anyUp);
        lock (gate)
            return J.O("vpns", list.ToArray(), "busy", busy, "busyWhat", busyWhat, "problem", problem,
                "since", since == DateTime.MinValue ? null : (object)(long)(since.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds);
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
        if (action != "connect" && action != "disconnect") return base.Do(action, a);
        if (id != "proton" && id != "nord") throw new ArgumentException("Choose Proton VPN or NordVPN.");
        var country = J.S(a, "country"); // a name as the app lists it, e.g. "United Kingdom"; empty for the fastest server
        lock (gate)
        {
            if (busy != null) throw new InvalidOperationException("Still busy with the last request.");
            busy = action == "connect" ? "connecting" : "disconnecting";
            busyWhat = id;
            problem = null;
        }
        new Thread(() =>
        {
            try
            {
                if (id == "nord") Nord(action, country);
                else if (action == "connect") ProtonConnect(country);
                else ProtonDisconnect();
            }
            catch (Exception e)
            {
                lock (gate) problem = e.Message;
                Log.Write("vpn " + id + " " + action + ": " + e.Message);
            }
            finally
            {
                lock (gate) { busy = null; busyWhat = null; }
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

    // The country's own Connect button: in a row whose group carries the country's name.
    static AutomationElement CountryButton(AutomationElement win, string country)
    {
        var buttons = win.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        var walker = TreeWalker.ControlViewWalker;
        AutomationElement first = null;
        foreach (AutomationElement b in buttons)
        {
            var id = b.Current.AutomationId ?? "";
            if (!id.StartsWith("Connect_to_")) continue;
            if (first == null) first = b;
            var parent = walker.GetParent(b);
            if (parent != null && string.Equals(parent.Current.Name, country, StringComparison.OrdinalIgnoreCase)) return b;
        }
        return first;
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
            var on = NetworkInterface.GetAllNetworkInterfaces().Any(a => a.OperationalStatus == OperationalStatus.Up &&
                Regex.IsMatch(a.Name + " " + a.Description, "ProtonVPN|NordLynx|NordVPN", RegexOptions.IgnoreCase));
            if (on == up) return;
            if (i % 4 == 3) Refresh();
        }
        if (up) throw new TimeoutException("The VPN did not connect in " + seconds + " seconds.");
    }
}

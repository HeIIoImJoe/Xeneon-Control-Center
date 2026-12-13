using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Net;
using System.Windows.Forms;

// Connecting a new screen (the iCUE widget) to this PC. The PC shows a code in a small window on the main monitor and the
// screen that asks must type it. The code never leaves this PC except by someone reading it off the screen, so a web page
// that starts a request learns nothing it can show the owner, and the owner never "allows" anything by clicking.
// The editor and the companion's own panel windows get the key with their page, so they never pair.
static class Pairing
{
    class Ask { public string Id, Code, From, Caller; public DateTime At, Polled; public int Tries; }

    const int Digits = 8, LifeSeconds = 120, TriesPerCode = 5, WrongPerHour = 15;
    static Ask ask; // one request at a time
    static readonly object gate = new object();
    static readonly List<DateTime> starts = new List<DateTime>(), wrong = new List<DateTime>();
    static readonly System.Security.Cryptography.RandomNumberGenerator rng = System.Security.Cryptography.RandomNumberGenerator.Create();

    // Who is asking, from the request's Origin and Referer. Web pages are refused: a cross-site request from a page always
    // carries its Origin. Allowed: no Origin or "null" (the iCUE widget, a program or a local file on this PC) and this
    // app's own page. A sandboxed frame on a web page also sends "null"; the code on the PC is what stops it.
    public static string Who(HttpListenerRequest r, out string refused)
    {
        refused = null;
        var origin = (r.Headers["Origin"] ?? "").Trim();
        var referer = (r.Headers["Referer"] ?? "").Trim();
        var agent = r.UserAgent ?? "";
        foreach (var address in new[] { origin, referer })
        {
            if (address == "" || address == "null") continue;
            Uri u;
            if (!Uri.TryCreate(address, UriKind.Absolute, out u)) { refused = "Screens can only connect from the iCUE widget or this app's own window."; return null; }
            var scheme = u.Scheme.ToLowerInvariant();
            if (scheme == "http" || scheme == "https" || scheme == "ws" || scheme == "wss" || scheme.EndsWith("-extension"))
            {
                if (scheme == "http" && u.Host.ToLowerInvariant() == "localhost" && u.Port == 47820) continue;
                refused = "Web pages cannot connect to this PC. Only the iCUE widget and this app's own window can ask.";
                LogOnce("pairing: refused a request from " + WebAddress(address));
                return null;
            }
        }
        LogOnce("pairing: asked with Origin " + (origin == "" ? "(none)" : Clip(origin, 60)) + ", Referer " + (referer == "" ? "(none)" : WebAddress(referer)) + ", agent " + Clip(agent, 160));
        if (origin.StartsWith("http://localhost:47820", StringComparison.OrdinalIgnoreCase)) return "this app's own page";
        var widget = agent.IndexOf("QtWebEngine", StringComparison.OrdinalIgnoreCase) >= 0 ? "the iCUE widget, or another program on this PC" : "a program or file on this PC (no web address)";
        return origin == "" || origin == "null" ? widget : "a program on this PC (" + Clip(origin, 60) + ")";
    }

    // The same line at most once a minute, so a page that keeps asking cannot fill the log.
    static readonly Dictionary<string, DateTime> logged = new Dictionary<string, DateTime>();
    static void LogOnce(string line)
    {
        lock (logged)
        {
            DateTime at;
            if (logged.TryGetValue(line, out at) && (DateTime.Now - at).TotalSeconds < 60) return;
            if (logged.Count > 200) logged.Clear();
            logged[line] = DateTime.Now;
        }
        Log.Write(line);
    }

    static string WebAddress(string address)
    {
        Uri u;
        return Uri.TryCreate(address, UriKind.Absolute, out u) ? u.Scheme + "://" + u.Authority : Clip(address, 60);
    }

    static string Clip(string s, int n) { s = s ?? ""; return s.Length > n ? s.Substring(0, n) : s; }

    // Ends the request when it is too old, or its screen stopped checking (a screen checks every 1.5 s). Call inside gate.
    static void Expire()
    {
        if (ask != null && ((DateTime.Now - ask.At).TotalSeconds > LifeSeconds || (DateTime.Now - ask.Polled).TotalSeconds > 20)) End();
    }

    static void End()
    {
        var id = ask == null ? null : ask.Id;
        ask = null;
        if (id != null) { PairWindow.Close(id); Changes.Bump(); }
    }

    static string NewCode()
    {
        var b = new byte[4];
        uint n;
        do { rng.GetBytes(b); n = BitConverter.ToUInt32(b, 0); } while (n >= 4200000000u); // no bias: 4.2e9 is a multiple of 1e8
        return (n % 100000000u).ToString("00000000");
    }

    public static object Start(string from, string caller)
    {
        Ask a;
        lock (gate)
        {
            Expire();
            starts.RemoveAll(t => (DateTime.Now - t).TotalSeconds > 60);
            wrong.RemoveAll(t => (DateTime.Now - t).TotalHours > 1);
            if (wrong.Count >= WrongPerHour) throw new InvalidOperationException("Too many wrong codes. Try again in an hour, or on your PC right-click the Control Center tray icon and choose Let screens connect again.");
            if (starts.Count >= 5) throw new InvalidOperationException("Too many requests to connect. Try again in a minute.");
            // A second request from the same caller waits; one from another caller replaces it, so nothing that keeps a
            // request open (a page polling it) can stop a real screen from asking. The window always shows the newest.
            if (ask != null && ask.Caller == caller) throw new InvalidOperationException("Another screen is already connecting. Finish or cancel it on your PC first.");
            if (ask != null) { Log.Write("pairing: a request from another caller replaced the open one"); End(); }
            starts.Add(DateTime.Now);
            var bytes = new byte[16];
            rng.GetBytes(bytes);
            a = ask = new Ask { Id = BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant(), Code = NewCode(), At = DateTime.Now, Polled = DateTime.Now, From = from, Caller = caller };
        }
        Log.Write("pairing: a screen asked to connect, from " + from + "; its code is shown on this PC");
        if (!PairWindow.Show(a.Id, a.Code, a.From, a.At.AddSeconds(LifeSeconds)))
        {
            // No window can show yet (the app is still starting): end the request, and the screen asks again shortly.
            lock (gate) { if (ask == a) ask = null; }
            throw new InvalidOperationException("Your PC is still starting. Trying again in a moment.");
        }
        Changes.Bump();
        return J.O("id", a.Id, "digits", Digits, "seconds", LifeSeconds);
    }

    // A widget from before 2.43 cannot type a code, so it gets no request and no window: only words to show in its big
    // code slot (split after the third letter and letter-spaced there, so short), and the PC says what to do.
    public const string OldId = "old";
    static DateTime oldTold;
    public static object StartOld()
    {
        bool tell;
        lock (gate) { tell = (DateTime.Now - oldTold).TotalMinutes >= 10; if (tell) oldTold = DateTime.Now; }
        if (tell)
        {
            Log.Write("pairing: an older widget asked to connect; it has to be replaced");
            Program.Notify("Update the Control Center widget", "An older widget on a screen cannot connect to this version. In iCUE, import Control Center.icuewidget from the app's folder and choose Replace. It connects by itself.");
        }
        return J.O("id", OldId, "code", "Get new widget");
    }

    // Opens the app's folder with the widget file selected, for the screen of the open request only, at most every 5 s.
    static DateTime shownFile;
    public static bool ShowFile(string id)
    {
        lock (gate)
        {
            Expire();
            if (ask == null || ask.Id != id || (DateTime.Now - shownFile).TotalSeconds < 5) return false;
            shownFile = DateTime.Now;
        }
        Welcome.ShowWidgetFile();
        return true;
    }

    // From the tray menu: forget the wrong codes and any open request, so screens can connect again at once.
    public static void Reset()
    {
        lock (gate) { wrong.Clear(); starts.Clear(); End(); }
        Log.Write("pairing: reset from the tray menu");
    }

    public static object Check(string id)
    {
        lock (gate)
        {
            Expire();
            if (id == OldId) return J.O("status", "waiting"); // an older widget keeps showing its message
            if (ask == null || ask.Id != id) return J.O("status", "gone");
            ask.Polled = DateTime.Now;
            return J.O("status", "waiting", "seconds", Math.Max(0, (int)(LifeSeconds - (DateTime.Now - ask.At).TotalSeconds)), "left", TriesPerCode - ask.Tries);
        }
    }

    // The code the screen typed. Right: the key, once. Wrong: one try fewer; after the last, the request ends.
    public static object Answer(string id, string code)
    {
        code = new string((code ?? "").Where(char.IsDigit).ToArray());
        lock (gate)
        {
            Expire();
            if (ask == null || ask.Id != id) return J.O("status", "gone");
            ask.Polled = DateTime.Now;
            if (Same(code, ask.Code))
            {
                var from = ask.From;
                End();
                Log.Write("pairing: a screen connected, from " + from);
                Program.Notify("Screen connected", "A screen connected to this PC, from " + from + ".");
                return J.O("status", "allowed", "key", Store.Token);
            }
            ask.Tries++;
            wrong.Add(DateTime.Now);
            Log.Write("pairing: a wrong code was typed (" + ask.Tries + " of " + TriesPerCode + ")");
            if (ask.Tries >= TriesPerCode) { End(); return J.O("status", "gone", "error", "Too many wrong codes. Ask again for a new one."); }
            return J.O("status", "wrong", "left", TriesPerCode - ask.Tries);
        }
    }

    static bool Same(string a, string b)
    {
        if (a.Length != b.Length) return false;
        var d = 0;
        for (var i = 0; i < a.Length; i++) d |= a[i] ^ b[i];
        return d == 0;
    }

    // From the window's Cancel (or closing it).
    public static void Cancel(string id)
    {
        lock (gate) { if (ask != null && ask.Id == id) { Log.Write("pairing: cancelled on this PC"); End(); } }
    }

    // For the editor: a screen is connecting (no code: the code is only in the window on this PC).
    public static object[] Waiting()
    {
        lock (gate)
        {
            Expire();
            return ask == null ? new object[0] : new object[] { J.O("from", ask.From) };
        }
    }
}

// The window on this PC that shows the code, on the main monitor (never the Xeneon Edge), with Cancel.
static class PairWindow
{
    static Form open;
    static string openId;

    static DateTime lastShown = DateTime.MinValue;

    // False when there is no UI thread yet. Only the first window in a minute takes focus; later ones (a screen, or a
    // page, asking again and again) open quietly behind what the owner is doing.
    public static bool Show(string id, string code, string from, DateTime until)
    {
        return Program.OnUi(() =>
        {
            if (open != null && !open.IsDisposed) { openId = null; open.Close(); }
            var quiet = (DateTime.Now - lastShown).TotalSeconds < 60;
            lastShown = DateTime.Now;
            var f = Build(id, code, from, until);
            f.Quiet = quiet;
            f.TopMost = !quiet; // a quiet one waits behind full-screen apps too
            open = f;
            openId = id;
            f.Show();
            if (!quiet) f.Activate();
        });
    }

    class QuietForm : Form
    {
        public bool Quiet;
        protected override bool ShowWithoutActivation { get { return Quiet; } }
    }

    // Closes the window of that request, if it is the one showing.
    public static void Close(string id)
    {
        Program.OnUi(() => { if (open != null && !open.IsDisposed && openId == id) { openId = null; open.Close(); } });
    }

    // The main monitor, unless it looks like the Xeneon Edge (a very wide, short screen); then another one.
    static Screen Where()
    {
        Func<Screen, bool> edgeLike = s => s.Bounds.Height <= 800 && s.Bounds.Width >= 3 * s.Bounds.Height;
        if (!edgeLike(Screen.PrimaryScreen)) return Screen.PrimaryScreen;
        return Screen.AllScreens.FirstOrDefault(s => !edgeLike(s)) ?? Screen.PrimaryScreen;
    }

    static QuietForm Build(string id, string code, string from, DateTime until)
    {
        Color back = Color.FromArgb(24, 26, 31), dim = Color.FromArgb(160, 166, 178), accent = Color.FromArgb(255, 122, 69);
        var f = new QuietForm
        {
            Text = "Connect a screen - Xeneon Control Center",
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, TopMost = true,
            StartPosition = FormStartPosition.Manual, BackColor = back, ForeColor = Color.White,
            Font = new Font("Segoe UI", 10f), AutoScaleMode = AutoScaleMode.Dpi, ShowInTaskbar = true,
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Padding = new Padding(24, 20, 24, 16),
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink
        };
        var list = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoSize = true, Dock = DockStyle.Fill, BackColor = back };
        f.Controls.Add(list);
        list.Controls.Add(new Label { Text = "A screen wants to connect", Font = new Font("Segoe UI Semibold", 16f), AutoSize = true });
        list.Controls.Add(new Label { Text = "From " + from + ".", ForeColor = dim, AutoSize = true, MaximumSize = new Size(460, 0), Margin = new Padding(0, 2, 0, 12) });
        list.Controls.Add(new Label { Text = "Type this code on that screen:", AutoSize = true });
        list.Controls.Add(new Label { Text = code.Substring(0, 4) + " " + code.Substring(4), Font = new Font("Consolas", 34f, FontStyle.Bold), ForeColor = accent, AutoSize = true, Margin = new Padding(0, 4, 0, 8) });
        list.Controls.Add(new Label { Text = "Only type it if you are connecting a screen right now. If you did not ask, choose Cancel.",
            ForeColor = dim, AutoSize = true, MaximumSize = new Size(460, 0), Margin = new Padding(0, 0, 0, 10) });
        var time = new Label { AutoSize = true, ForeColor = dim, Margin = new Padding(0, 0, 0, 12) };
        list.Controls.Add(time);
        var cancel = new Button { Text = "Cancel", AutoSize = true, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(48, 52, 61), Padding = new Padding(12, 4, 12, 4) };
        cancel.FlatAppearance.BorderSize = 0;
        cancel.Click += (s, e) => f.Close();
        list.Controls.Add(cancel);
        f.CancelButton = cancel;

        var timer = new Timer { Interval = 1000 };
        Action tick = () =>
        {
            var left = (int)Math.Ceiling((until - DateTime.Now).TotalSeconds);
            if (left <= 0) { f.Close(); return; }
            time.Text = "This code ends in " + (left / 60) + ":" + (left % 60).ToString("00") + ".";
        };
        timer.Tick += (s, e) => tick();
        tick();
        timer.Start();
        // Closing the window (Cancel, the X, or the time running out) ends the request; after success it is already gone.
        f.FormClosed += (s, e) => { timer.Dispose(); if (openId == id) openId = null; Pairing.Cancel(id); };
        f.Load += (s, e) =>
        {
            var area = Where().WorkingArea;
            f.Location = new Point(area.Left + (area.Width - f.Width) / 2, area.Top + (area.Height - f.Height) / 2);
        };
        return f;
    }
}

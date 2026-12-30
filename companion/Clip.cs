using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Threading;

// ---------- Web clip: a hidden Edge window with its own saved sign-in, cropped to the parts of a page you name ----------

class ClipService : Service
{
    const int DebugPort = 47824;
    static readonly string edge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    static readonly string profile = Path.Combine(Store.Dir, "browser");

    readonly object gate = new object();
    volatile string status = "off", detail = "";
    volatile bool reloading;
    volatile byte[][] pictures = new byte[0][]; // one per line of titles
    volatile int[] changes = new int[0]; // goes up when that screen's picture is a different one, so a tile fetches only news
    volatile DateTime[] taken = new DateTime[0];
    readonly Dictionary<int, DateTime> asked = new Dictionary<int, DateTime>(); // when each screen was last looked at
    readonly AutoResetEvent newScreen = new AutoResetEvent(false);
    DateTime wantedAt = DateTime.MinValue;
    int drawn;
    Process browser, signIn;
    Thread worker;

    public ClipService() : base("clip", 2000) { }

    static string Url { get { return J.S(Store.Config, "clip.url"); } }
    // Each line is one screen; "A + B" puts two parts of the page on the same screen.
    static string[][] Pages
    {
        get
        {
            return J.S(Store.Config, "clip.titles").Split('\n').Select(line => line.Split('+').Select(t => t.Trim()).Where(t => t != "").ToArray())
                .Where(p => p.Length > 0).ToArray();
        }
    }
    static string[] Titles { get { return Pages.SelectMany(p => p).ToArray(); } }

    protected override object Read()
    {
        if (status == "signin" && signIn == null && worker == null && !SignInOpen()) { status = "off"; detail = ""; }
        var waiting = signIn != null || (status == "signin" && worker == null);
        return J.O("status", status, "detail", waiting ? "Sign in in the Edge window on your PC, then tap Done signing in." : detail, "url", Url,
            "at", taken.Select(Stamp).ToArray(), "shots", changes, "signingIn", waiting,
            "pages", Pages.Select(p => p[0]).ToArray());
    }

    // When a picture was taken, in ms since 1970, to the ten seconds: exact enough for "2 min ago", and not a change to send every time.
    static object Stamp(DateTime at) { return at == DateTime.MinValue ? 0.0 : Math.Floor((at - new DateTime(1970, 1, 1)).TotalSeconds / 10) * 10000; }

    // The screens to picture now: those looked at in the last 15 seconds (a tile asks at least every 9) that are not fresh.
    internal static int[] Due(IDictionary<int, DateTime> asked, DateTime[] taken, int screens, DateTime now)
    {
        return Enumerable.Range(0, screens).Where(p => asked.ContainsKey(p) && (now - asked[p]).TotalSeconds < 15 && (p >= taken.Length || (now - taken[p]).TotalSeconds > 3)).ToArray();
    }

    // The newest picture of one screen; asking for it keeps the hidden browser running.
    public byte[] Picture(int page)
    {
        var picture = Shot(page);
        wantedAt = DateTime.UtcNow;
        lock (asked)
        {
            asked[page] = wantedAt;
            var at = taken;
            if (page < 0 || page >= at.Length || (wantedAt - at[page]).TotalSeconds > 10) newScreen.Set(); // just turned to: pictured now, not at the next turn
        }
        lock (gate)
        {
            if (worker == null && signIn == null && Url != "")
            {
                // A sign-in window still open from before has the profile; wait for it to close.
                if (SignInOpen()) { status = "signin"; detail = "Sign in in the Edge window on your PC, then close it."; return picture; }
                worker = new Thread(Work) { IsBackground = true, Name = "clip" };
                worker.Start();
            }
        }
        return picture;
    }

    // ---------- Look back: a picture every five minutes for the last hour, only while a tile asks for it ("back") ----------
    // In memory only, for the screens being looked at; gone when the page or its titles change.
    internal class Past { public DateTime At; public byte[] Picture; }
    readonly Dictionary<int, List<Past>> past = new Dictionary<int, List<Past>>();
    string pastOf = ""; int seenRevision = -1; bool keeps;
    bool Keeps()
    {
        if (seenRevision != Store.Revision) { seenRevision = Store.Revision; keeps = TransportService.LayoutItems().Any(t => J.S(t, "type") == "clip" && J.B(t, "back")); }
        return keeps;
    }
    internal static void Remember(List<Past> list, byte[] picture, DateTime now)
    {
        list.RemoveAll(x => (now - x.At).TotalMinutes > 62);
        if (list.Count == 0 || (now - list[list.Count - 1].At).TotalMinutes >= 5) list.Add(new Past { At = now, Picture = picture });
    }
    void Remember(int page, byte[] picture)
    {
        lock (past)
        {
            var of = Url + "|" + J.S(Store.Config, "clip.titles");
            if (of != pastOf || !Keeps()) { past.Clear(); pastOf = of; }
            if (!Keeps()) return;
            if (!past.ContainsKey(page)) past[page] = new List<Past>();
            Remember(past[page], picture, DateTime.UtcNow);
        }
    }
    object[] Pasts(int page)
    {
        lock (past)
        {
            var now = DateTime.UtcNow;
            return !past.ContainsKey(page) || pastOf != Url + "|" + J.S(Store.Config, "clip.titles") ? new object[0]
                : past[page].Where(x => (now - x.At).TotalMinutes <= 62).Select(x => (object)J.O("at", Math.Floor((x.At - new DateTime(1970, 1, 1)).TotalMilliseconds), "src", "data:image/jpeg;base64," + Convert.ToBase64String(x.Picture))).ToArray();
        }
    }

    byte[] Shot(int page) { var all = pictures; return page >= 0 && page < all.Length ? all[page] : null; }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "signIn": OpenSignIn(); return null;
            case "doneSignIn": FinishSignIn(); return null;
            case "back": return Pasts((int)J.N(a, "page"));
            case "reload": lock (gate) { reloading = true; Close(); } return null;
        }
        return base.Do(action, a);
    }

    // A normal Edge window on the same profile, so a sign-in there is kept for the hidden one.
    void OpenSignIn()
    {
        if (edge == null) throw new InvalidOperationException("Microsoft Edge is not installed.");
        if (Url == "") throw new InvalidOperationException("Add the page's address in the editor first.");
        lock (gate)
        {
            Close();
            if (signIn != null && !signIn.HasExited) return;
            signIn = Process.Start(new ProcessStartInfo(edge, "--user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check --disable-sync --new-window \"" + Url + "\"") { UseShellExecute = false });
            status = "signin";
            detail = "Sign in in the Edge window on your PC, then close it.";
        }
        new Thread(() =>
        {
            try { signIn.WaitForExit(); } catch (Exception) { }
            lock (gate) { signIn = null; status = "off"; detail = ""; }
        }) { IsBackground = true, Name = "clip-signin" }.Start();
    }

    // Stops the hidden browser; the next request starts it again.
    void Close()
    {
        lock (gate)
        {
            if (browser != null) { try { if (!browser.HasExited) browser.Kill(); } catch (Exception) { } browser = null; }
            KillLeftovers();
        }
    }

    // The visible Edge on this profile, if any.
    static Process[] SignInWindows()
    {
        var found = new System.Collections.Generic.List<Process>();
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                {
                    var line = Convert.ToString(p["CommandLine"]);
                    if (line.Contains(profile) && !line.Contains("--headless") && !line.Contains("--type="))
                        try { found.Add(Process.GetProcessById(Convert.ToInt32(p["ProcessId"]))); } catch (Exception) { }
                }
        }
        catch (Exception) { }
        return found.ToArray();
    }

    // Edge can stay running in the background after its window closes; that counts as closed.
    static bool SignInOpen()
    {
        var open = false;
        foreach (var p in SignInWindows())
        {
            p.Refresh();
            if (p.MainWindowHandle != IntPtr.Zero) open = true;
            else try { p.Kill(); } catch (Exception) { }
        }
        return open;
    }

    // Closes the sign-in window the way its close button would, so the sign-in is saved.
    void FinishSignIn()
    {
        foreach (var p in SignInWindows())
        {
            try
            {
                p.CloseMainWindow();
                if (!p.WaitForExit(8000)) p.Kill();
            }
            catch (Exception) { }
        }
        lock (gate) { signIn = null; status = "off"; detail = ""; }
    }

    // Any hidden Edge on this profile, from this run or one that ended badly.
    public static void KillLeftovers()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                {
                    var line = Convert.ToString(p["CommandLine"]);
                    if (line.Contains(profile) && line.Contains("--headless"))
                        try { Process.GetProcessById(Convert.ToInt32(p["ProcessId"])).Kill(); } catch (Exception) { }
                }
        }
        catch (Exception e) { Log.Write("clip cleanup: " + e.Message); }
    }

    void Work()
    {
        try
        {
            if (edge == null) { status = "error"; detail = "Microsoft Edge is not installed."; return; }
            status = "starting"; detail = "";
            Close();
            reloading = false;
            Directory.CreateDirectory(profile);
            var url = Url;
            browser = Process.Start(new ProcessStartInfo(edge, "--headless=new --user-data-dir=\"" + profile + "\" --remote-debugging-address=127.0.0.1 --remote-debugging-port=" + DebugPort +
                " --window-size=1800,2400 --hide-scrollbars --mute-audio --no-first-run --no-default-browser-check --disable-extensions --disable-sync about:blank") { UseShellExecute = false, CreateNoWindow = true });
            using (var tab = Devtools.Attach(DebugPort))
            {
                tab.Call("Page.enable");
                tab.Call("Page.navigate", J.O("url", url));
                status = "loading";
                var loadedAt = DateTime.UtcNow;
                var reloadAt = DateTime.UtcNow.AddMinutes(5);
                // Runs until nobody has looked for a minute.
                while ((DateTime.UtcNow - wantedAt).TotalSeconds < 60 && url == Url && signIn == null)
                {
                    if (DateTime.UtcNow > reloadAt) { tab.Call("Page.reload"); loadedAt = DateTime.UtcNow; reloadAt = DateTime.UtcNow.AddMinutes(5); }
                    var pages = Pages;
                    var titles = pages.SelectMany(p => p).ToArray();
                    var look = J.Get(tab.Call("Runtime.evaluate", J.O("expression", Finder(titles, pages.SelectMany((p, n) => p.Select(x => n)).ToArray()), "returnByValue", true)), "result.value");
                    var where = (J.S(look, "host") + J.S(look, "path")).ToLowerInvariant();
                    var found = J.A(look, "boxes");
                    var signedOut = where.Contains("login") || where.Contains("/auth") || where.Contains("microsoftonline") || (J.S(look, "host") != "" && J.S(look, "host") != new Uri(url).Host);
                    if (titles.Length > 0 && found.Length == titles.Length && found.All(b => b is object[]))
                    {
                        // Charts draw in over a second or two after they appear.
                        if ((DateTime.UtcNow - loadedAt).TotalSeconds > 3 || status == "live")
                        {
                            var shots = new byte[pages.Length][]; var when = new DateTime[pages.Length]; var count = new int[pages.Length];
                            if (pictures.Length == pages.Length) { pictures.CopyTo(shots, 0); taken.CopyTo(when, 0); changes.CopyTo(count, 0); }
                            int[] due;
                            lock (asked) due = Due(asked, when, pages.Length, DateTime.UtcNow);
                            for (int p = 0, at = 0; p < pages.Length; at += pages[p].Length, p++)
                            {
                                if (!due.Contains(p)) continue;
                                // The area around every part named for this screen.
                                var parts = found.Skip(at).Take(pages[p].Length).Cast<object[]>().Select(b => b.Select(Convert.ToDouble).ToArray()).ToArray();
                                double left = Math.Max(0, parts.Min(b => b[0])), top = Math.Max(0, parts.Min(b => b[1]));
                                double width = parts.Max(b => b[2]) - left, height = parts.Max(b => b[3]) - top;
                                var shot = tab.Call("Page.captureScreenshot", J.O("format", "jpeg", "quality", 90, "captureBeyondViewport", true,
                                    // Sharper than the page, as the Edge shows it larger. Kept to a sane size: a huge picture can crash the browser.
                                    "clip", J.O("x", left, "y", top, "width", Math.Min(3000, width), "height", Math.Min(2000, height), "scale", 1.5)));
                                var stray = J.A(look, "heads").Cast<object[]>().Select(h => h.Select(Convert.ToDouble).ToArray())
                                    .Where(h => (int)h[0] != p && h[3] > left && h[1] < left + width && h[4] > top && h[2] < top + height).ToArray();
                                var made = Blank(Convert.FromBase64String(J.S(shot, "data")), stray, left, top, 1.5);
                                if (shots[p] == null || !made.SequenceEqual(shots[p])) count[p] = ++drawn;
                                shots[p] = made; when[p] = DateTime.UtcNow;
                                Remember(p, made);
                            }
                            pictures = shots; taken = when; changes = count;
                            status = "live"; detail = "";
                        }
                    }
                    // Some sites pass through their sign-in page while refreshing a session, so only a stay there counts.
                    else if (signedOut && (DateTime.UtcNow - loadedAt).TotalSeconds > 20)
                    {
                        status = "signin"; detail = "Signed out. Tap Sign in, then sign in in the Edge window on your PC.";
                    }
                    else if ((DateTime.UtcNow - loadedAt).TotalSeconds > 45)
                    {
                        status = "missing";
                        detail = titles.Length == 0 ? "Name the charts to show in the editor." : "Found " + J.N(look, "found") + " of " + titles.Length + " charts. Check their titles, or sign in again.";
                    }
                    newScreen.WaitOne(status == "live" ? 4000 : 1500);
                }
            }
            if (status != "signin") { status = "off"; detail = ""; }
        }
        catch (Exception e)
        {
            // Closing it for a sign-in or a reload ends this on purpose.
            if (signIn == null && !reloading)
            {
                var why = e.GetBaseException();
                Log.Write("clip: " + why);
                status = "error"; detail = "The page could not be opened: " + why.Message;
                Thread.Sleep(5000);
            }
        }
        finally
        {
            lock (gate) { if (signIn == null) Close(); worker = null; }
        }
    }

    // Paints over headings of other charts that fall inside a picture, in the colour just beside them.
    static byte[] Blank(byte[] jpeg, double[][] heads, double left, double top, double scale)
    {
        if (heads.Length == 0) return jpeg;
        using (var image = new System.Drawing.Bitmap(new MemoryStream(jpeg)))
        {
            using (var g = System.Drawing.Graphics.FromImage(image))
                foreach (var h in heads)
                {
                    int x = (int)((h[1] - left) * scale), y = (int)((h[2] - top) * scale);
                    int w = (int)((h[3] - h[1]) * scale) + 1, ht = (int)((h[4] - h[2]) * scale) + 1;
                    var near = image.GetPixel(Math.Max(0, Math.Min(image.Width - 1, x - 3)), Math.Max(0, Math.Min(image.Height - 1, y - 3)));
                    using (var brush = new System.Drawing.SolidBrush(near)) g.FillRectangle(brush, x, y, w, ht);
                }
            using (var output = new MemoryStream())
            {
                var codec = System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
                var settings = new System.Drawing.Imaging.EncoderParameters(1);
                settings.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 90L);
                image.Save(output, codec, settings);
                return output.ToArray();
            }
        }
    }

    // Finds each named chart's panel and returns the area around each one.
    static string Finder(string[] titles, int[] screens)
    {
        return @"(() => {
  const titles = " + J.Text(titles.Select(t => t.ToLowerInvariant()).ToArray()) + @", screens = " + J.Text(screens) + @", seen = new Set(), boxes = [];
  // Every chart title on the page, named or not, so no crop runs into another chart.
  const walk = document.body ? document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT) : null;
  const all = [];
  for (let n = walk && walk.nextNode(); n; n = walk.nextNode()) {
    const text = n.textContent.trim();
    if (text.length < 3 || text.length > 60 || !n.parentElement || /^[\d.,%:\s-]+$/.test(text)) continue;
    // Hidden text, such as a tooltip waiting to appear, is not a heading.
    if (!n.parentElement.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !n.parentElement.getBoundingClientRect().height) continue;
    const look = getComputedStyle(n.parentElement);
    if (parseFloat(look.fontSize) >= 15 || titles.includes(text.toLowerCase())) all.push(n);
  }
  for (const n of all) {
    const i = titles.indexOf(n.textContent.trim().toLowerCase());
    if (i < 0 || seen.has(i)) continue;
    // Out to the chart's own panel: stop before a box that also holds another title.
    const others = all.filter((m) => m !== n);
    let e = n.parentElement;
    while (e.parentElement && e.parentElement !== document.body) {
      const r = e.getBoundingClientRect();
      if (r.height >= 120 && r.width >= 250) break;
      if (others.some((m) => e.parentElement.contains(m))) break;
      e = e.parentElement;
    }
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    seen.add(i);
    // Labels can hang outside a chart's panel, so take in everything drawn inside it.
    // Only a little way out, as hidden parts such as tooltips can be very large.
    const b = [r.left, r.top, r.right, r.bottom], reach = 80;
    for (const k of e.querySelectorAll('*')) {
      const q = k.getBoundingClientRect();
      if (!q.width || !q.height || q.width > r.width + 2 * reach || q.height > r.height + 2 * reach) continue;
      if (getComputedStyle(k).visibility === 'hidden' || getComputedStyle(k).display === 'none') continue;
      b[0] = Math.min(b[0], Math.max(q.left, r.left - reach)); b[1] = Math.min(b[1], Math.max(q.top, r.top - reach));
      b[2] = Math.max(b[2], Math.min(q.right, r.right + reach)); b[3] = Math.max(b[3], Math.min(q.bottom, r.bottom + reach));
    }
    // Room below for labels and numbers that hang out of the panel, but not into a chart title directly underneath.
    let bottom = b[3] + 70;
    for (const m of all) {
      const j = titles.indexOf(m.textContent.trim().toLowerCase());
      if (e.contains(m) || (j >= 0 && screens[j] === screens[i])) continue; // parts of the same screen
      const q = m.parentElement.getBoundingClientRect();
      if (q.top > r.top + 20 && q.left < b[2] && q.right > b[0]) bottom = Math.min(bottom, q.top - 6);
    }
    boxes[i] = [b[0] + scrollX - 6, b[1] + scrollY - 6, b[2] + scrollX + 6, Math.max(b[3], bottom) + scrollY];
  }
  // Where every heading sits, and which screen it belongs to (-1: none), so a stray one can be blanked out of a picture.
  const heads = all.map((m) => {
    const q = m.parentElement.getBoundingClientRect(), j = titles.indexOf(m.textContent.trim().toLowerCase());
    return [j >= 0 ? screens[j] : -1, q.left + scrollX - 2, q.top + scrollY - 2, q.right + scrollX + 2, q.bottom + scrollY + 2];
  });
  return { found: seen.size, total: titles.length, boxes: titles.map((t, i) => boxes[i] || null), heads, host: location.host, path: location.pathname };
})()";
    }
}

// ---------- Chrome DevTools protocol over the browser's local WebSocket ----------

class Devtools : IDisposable
{
    readonly ClientWebSocket ws = new ClientWebSocket();
    int next;
    public string Id; // the browser's id for this tab

    public static Devtools Attach(int port)
    {
        // The browser takes a moment to open its port.
        for (int i = 0; i < 40; i++)
        {
            try
            {
                // A tab of its own: Edge may open pages of its own at start.
                var page = J.Parse(Web.Send("PUT", "http://127.0.0.1:" + port + "/json/new?about:blank", null, "application/json", null, 3000));
                if (J.S(page, "webSocketDebuggerUrl") != "")
                {
                    var d = new Devtools { Id = J.S(page, "id") };
                    if (!d.ws.ConnectAsync(new Uri(J.S(page, "webSocketDebuggerUrl")), CancellationToken.None).Wait(5000)) throw new TimeoutException("No answer from the browser.");
                    return d;
                }
            }
            catch (System.Net.WebException) { }
            Thread.Sleep(250);
        }
        throw new TimeoutException("The hidden browser did not start.");
    }

    // Sends one command and waits for its answer, skipping events.
    public object Call(string method, object args = null)
    {
        var id = ++next;
        var data = Encoding.UTF8.GetBytes(J.Text(J.O("id", id, "method", method, "params", args ?? J.O())));
        if (!ws.SendAsync(new ArraySegment<byte>(data), WebSocketMessageType.Text, true, CancellationToken.None).Wait(10000)) throw new TimeoutException(method);
        var buffer = new ArraySegment<byte>(new byte[1 << 16]);
        var until = DateTime.UtcNow.AddSeconds(30);
        while (DateTime.UtcNow < until)
        {
            using (var m = new MemoryStream())
            {
                WebSocketReceiveResult r;
                do
                {
                    var read = ws.ReceiveAsync(buffer, CancellationToken.None);
                    if (!read.Wait(30000)) throw new TimeoutException(method);
                    r = read.Result;
                    m.Write(buffer.Array, 0, r.Count);
                } while (!r.EndOfMessage);
                if (r.MessageType == WebSocketMessageType.Close) throw new InvalidOperationException("The browser closed.");
                var reply = new System.Web.Script.Serialization.JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(Encoding.UTF8.GetString(m.ToArray()));
                if (J.N(reply, "id") != id) continue;
                if (J.Get(reply, "error") != null) throw new InvalidOperationException(J.S(reply, "error.message"));
                return J.Get(reply, "result");
            }
        }
        throw new TimeoutException(method);
    }

    public void Dispose() { try { ws.Dispose(); } catch (Exception) { } }
}

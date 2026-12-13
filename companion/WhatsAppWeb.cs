using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

// ---------- WhatsApp Web on the panel's screen: a plain Edge app window the person uses with their own fingers ----------
// The app only opens, places, brings forward and closes the window, on a tap. It never reads, clicks or types in it:
// no injected scripts, no remote debugging port, no automation flags, and it never reads the profile's cookies or
// storage. The WhatsApp session lives only in data\whatsapp-web, its own Edge profile apart from the panel's. Diagnostics,
// layout packs and the release never include it (they only take files they name), and it is never copied between
// copies of the app. "Log out and forget" deletes the folder; the phone's Linked devices list shows the link too.

static class WaWeb
{
    const string Url = "https://web.whatsapp.com/";
    static readonly string edge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    public static readonly string Profile = Path.Combine(Store.Dir, "whatsapp-web");
    static readonly object gate = new object(), job = new object();
    static Process browser;
    static bool looked; // after a restart, an Edge left open on this profile is taken over once

    // Which part of the panel's screen it covers: "whole", "left" or "right" (halves, so the panel shows beside it).
    static volatile string place = "whole";
    public static string Place { get { return place; } set { place = value == "left" || value == "right" ? value : "whole"; } }

    public static bool HasEdge { get { return edge != null; } }
    // The profile exists once it has been opened: linked, or waiting at the QR code.
    public static bool Used { get { return Directory.Exists(Profile); } }

    // Open on the screen (a visible window of the profile's browser process).
    public static bool IsOpen { get { return Window() != IntPtr.Zero; } }

    // On top of the panel on its screen: the panel then stops putting itself back in front (Standalone.NoFocus).
    public static bool Covering { get { return Standalone.ChosenScreen() != null && IsOpen; } }

    static IntPtr Window()
    {
        lock (gate)
        {
            if (browser == null && !looked) { looked = true; browser = Find(); }
            if (browser != null)
            {
                bool gone = true;
                try { gone = browser.HasExited; } catch (Exception) { }
                if (gone) { browser.Dispose(); browser = null; }
            }
            if (browser == null) return IntPtr.Zero;
            int id = browser.Id;
            IntPtr found = IntPtr.Zero;
            long area = 0;
            EnumWindows((w, l) =>
            {
                int pid;
                GetWindowThreadProcessId(w, out pid);
                Rect r;
                if (pid == id && IsWindowVisible(w) && GetWindowTextLength(w) > 0 && GetWindowRect(w, out r))
                {
                    long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
                    if (a > area) { area = a; found = w; }
                }
                return true;
            }, IntPtr.Zero);
            return found;
        }
    }

    // The profile's browser process (not its tabs and helpers, which carry --type=).
    static Process Find()
    {
        foreach (var id in Pids(false)) try { return Process.GetProcessById(id); } catch (Exception) { }
        return null;
    }

    static int[] Pids(bool helpersToo)
    {
        var ids = new System.Collections.Generic.List<int>();
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject m in s.Get())
                {
                    var line = Convert.ToString(m["CommandLine"]);
                    if (line.IndexOf(Profile, StringComparison.OrdinalIgnoreCase) >= 0 && (helpersToo || !line.Contains("--type=")))
                        ids.Add(Convert.ToInt32(m["ProcessId"]));
                }
        }
        catch (Exception e) { Log.Write("whatsapp web: " + e.Message); }
        return ids.ToArray();
    }

    // Opens it, or brings the open one back to the front. Returns what the panel says, or null when it is up.
    public static string Open()
    {
        if (edge == null) return "Microsoft Edge is not installed.";
        if (!Monitor.TryEnter(job)) return "Still busy with WhatsApp Web.";
        try
        {
            var w = Window();
            if (w == IntPtr.Zero)
            {
                var screen = Standalone.ChosenScreen();
                var b = screen != null ? screen.Bounds : Centred();
                // A plain app window on its own profile: no sign-in to the Windows account, no sync, nothing else.
                var args = "--app=\"" + Url + "\" --user-data-dir=\"" + Profile + "\" --no-first-run --no-default-browser-check" +
                    " --hide-crash-restore-bubble --disable-sync --disable-features=msImplicitSignin,msEdgeAutoSignIn" +
                    " --window-position=" + b.X + "," + b.Y + " --window-size=" + b.Width + "," + b.Height;
                using (Process.Start(new ProcessStartInfo(edge, args) { UseShellExecute = false })) { }
                // Edge may hand the window to a profile process that is already running, or start itself again:
                // whichever it is, it is found by the profile folder on its command line.
                for (int i = 0; i < 50 && w == IntPtr.Zero; i++)
                {
                    Thread.Sleep(200);
                    lock (gate) if (browser == null) browser = Find();
                    w = Window();
                }
                if (w == IntPtr.Zero) { Log.Write("whatsapp web: the window did not open"); return "WhatsApp Web did not open. Try again."; }
                Log.Write("whatsapp web: opened");
            }
            PlaceIt(w);
            return null;
        }
        finally { Monitor.Exit(job); }
    }

    // Puts it over the panel (or the chosen half of its screen), in front, WITHOUT taking the focus: a game in front must
    // not lose it (the panel's own rule). The first tap in the window activates it for typing.
    public static void PlaceIt(IntPtr w)
    {
        if (w == IntPtr.Zero) w = Window();
        PlaceOver(w, place);
    }

    // Any app window over the panel's screen ("whole", "left" or "right" half), shown and on top, never activated.
    // Shared with the streams' signed-in window (StreamsWeb.cs).
    public static void PlaceOver(IntPtr w, string place)
    {
        if (w == IntPtr.Zero) return;
        var screen = Standalone.ChosenScreen();
        if (IsIconic(w)) ShowWindow(w, 4); // restore without activating
        if (screen == null) return; // a floating panel: an ordinary window where it was left
        IntPtr old = IntPtr.Zero;
        try { old = SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { } // real pixels, this thread only
        try
        {
            Rect m;
            if (!MonitorRect(screen.DeviceName, out m)) return;
            int width = m.Right - m.Left, height = m.Bottom - m.Top, x = m.Left;
            if (place != "whole") { width /= 2; if (place == "right") x += width; }
            if (IsZoomed(w)) ShowWindow(w, 4);
            SetWindowPos(w, new IntPtr(-1), x, m.Top, width, height, 0x0040 | 0x0010); // on top, shown, not activated
            // Edge's window has invisible resize borders (about 7 px at the sides and bottom): grow it by them so what
            // shows fills the screen (or half) exactly, with no strip of the panel along its edges.
            Rect outer, seen;
            if (GetWindowRect(w, out outer) && DwmGetWindowAttribute(w, 9, out seen, Marshal.SizeOf(typeof(Rect))) == 0)
            {
                int l = seen.Left - outer.Left, t = seen.Top - outer.Top, r = outer.Right - seen.Right, b = outer.Bottom - seen.Bottom;
                if (l > 0 || t > 0 || r > 0 || b > 0)
                    SetWindowPos(w, new IntPtr(-1), x - l, m.Top - t, width + l + r, height + t + b, 0x0040 | 0x0010);
            }
        }
        finally { if (old != IntPtr.Zero) try { SetThreadDpiAwarenessContext(old); } catch (Exception) { } }
    }

    static System.Drawing.Rectangle Centred()
    {
        var a = System.Windows.Forms.Screen.PrimaryScreen.WorkingArea;
        int width = Math.Min(1100, a.Width - 80), height = Math.Min(820, a.Height - 80);
        return new System.Drawing.Rectangle(a.X + (a.Width - width) / 2, a.Y + (a.Height - height) / 2, width, height);
    }

    // Closes the window as its own close button does (Edge saves the session), and ends Edge if it will not go.
    public static void Close()
    {
        lock (job)
        {
            var w = Window();
            if (w == IntPtr.Zero) return;
            PostMessage(w, 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE
            for (int i = 0; i < 25 && Window() != IntPtr.Zero; i++) Thread.Sleep(200);
            if (Window() != IntPtr.Zero)
                lock (gate) if (browser != null) try { browser.Kill(); } catch (Exception) { }
            Log.Write("whatsapp web: closed");
        }
    }

    // Logs out of this PC's copy: closes it, ends every Edge process on the profile and deletes the profile folder.
    public static string Forget()
    {
        lock (job)
        {
            Close();
            for (int round = 0; round < 3; round++)
            {
                var ids = Pids(true);
                if (ids.Length == 0) break;
                foreach (var id in ids) try { using (var p = Process.GetProcessById(id)) p.Kill(); } catch (Exception) { }
                Thread.Sleep(500);
            }
            lock (gate) { if (browser != null) browser.Dispose(); browser = null; }
            for (int i = 0; i < 10 && Directory.Exists(Profile); i++)
            {
                try { Directory.Delete(Profile, true); }
                catch (Exception) { Thread.Sleep(500); }
            }
            bool gone = !Directory.Exists(Profile);
            Log.Write("whatsapp web: " + (gone ? "forgotten" : "the profile folder could not be deleted yet"));
            return gone ? "WhatsApp Web is logged out on this PC. Check Linked devices on your phone too."
                        : "Some files are still in use. Try again in a moment.";
        }
    }

    // ---------- Windows ----------

    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct MonInfo { public int Size; public Rect Monitor, Work; public uint Flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Device; }
    delegate bool EnumProc(IntPtr w, IntPtr l);
    delegate bool MonProc(IntPtr m, IntPtr dc, IntPtr r, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr w);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int how);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w, uint msg, IntPtr a, IntPtr b);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr w, int what, out Rect r, int size); // 9: the visible frame
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonProc f, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MonInfo i);

    // The screen's rectangle in real pixels (the thread is per-monitor aware), by its device name.
    static bool MonitorRect(string device, out Rect rect)
    {
        var found = new Rect();
        bool ok = false;
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (m, dc, r, l) =>
        {
            var info = new MonInfo { Size = Marshal.SizeOf(typeof(MonInfo)) };
            if (GetMonitorInfo(m, ref info) && string.Equals(info.Device, device, StringComparison.OrdinalIgnoreCase)) { found = info.Monitor; ok = true; return false; }
            return true;
        }, IntPtr.Zero);
        rect = found;
        return ok;
    }
}

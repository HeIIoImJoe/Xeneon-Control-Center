using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

// ---------- The streams' signed-in window: Twitch, Kick and YouTube in a plain Edge app window on the panel's screen ----------
// The panel cannot sign in to a site: the players in it may open no pop-ups and are refused their stored sign-in (stFrame in
// streams.js), and an 18+ Twitch stream asks for one. This window keeps its own Edge profile, data\streams-web, apart
// from the panel's, so the person signs in once, with their own fingers, and stays signed in. Like WhatsApp Web
// (WhatsAppWeb.cs), the app only opens, places and closes the window, on a tap: no injected scripts, no remote debugging
// port, no automation flags, and it never reads the profile's cookies or storage. Diagnostics, layout packs and the
// release never include the folder (they only take files they name), and it is never copied between copies of the app.
// "Sign out and forget" deletes the folder.

static class StreamsWeb
{
    static readonly string edge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    public static readonly string Profile = Path.Combine(Store.Dir, "streams-web");
    static readonly object gate = new object(), job = new object();
    static Process browser;
    static bool looked; // after a restart, an Edge left open on this profile is taken over once

    public static bool HasEdge { get { return edge != null; } }
    // The profile exists once the window has been opened (signed in or not).
    public static bool Used { get { return Directory.Exists(Profile); } }
    public static bool IsOpen { get { return Windows().Length > 0; } }
    // Over the panel on its screen: the panel then stops putting itself back in front (Standalone.NoFocus).
    public static bool Covering { get { return Standalone.ChosenScreen() != null && IsOpen; } }

    // The profile's visible windows, largest first.
    static IntPtr[] Windows()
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
            if (browser == null) return new IntPtr[0];
            int id = browser.Id;
            var found = new List<KeyValuePair<IntPtr, long>>();
            EnumWindows((w, l) =>
            {
                int pid;
                GetWindowThreadProcessId(w, out pid);
                Rect r;
                if (pid == id && IsWindowVisible(w) && GetWindowTextLength(w) > 0 && GetWindowRect(w, out r))
                    found.Add(new KeyValuePair<IntPtr, long>(w, (long)(r.Right - r.Left) * (r.Bottom - r.Top)));
                return true;
            }, IntPtr.Zero);
            return found.OrderByDescending(f => f.Value).Select(f => f.Key).ToArray();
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
        var ids = new List<int>();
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
        catch (Exception e) { Log.Write("streams window: " + e.Message); }
        return ids.ToArray();
    }

    // Opens a Twitch, Kick or YouTube page (checked by the caller) in the window, over the panel, without taking the
    // focus. A page already showing there is closed once the new one is up. Returns what the panel says, or null.
    public static string Open(string url)
    {
        if (edge == null) return "Microsoft Edge is not installed.";
        if (!Monitor.TryEnter(job)) return "Still opening the last one.";
        try
        {
            var before = Windows();
            var screen = Standalone.ChosenScreen();
            var b = screen != null ? screen.Bounds : Centred();
            // A plain app window on its own profile: no sign-in to the Windows account, no sync, nothing else.
            var args = "--app=\"" + url + "\" --user-data-dir=\"" + Profile + "\" --no-first-run --no-default-browser-check" +
                " --hide-crash-restore-bubble --disable-sync --disable-features=msImplicitSignin,msEdgeAutoSignIn" +
                " --autoplay-policy=no-user-gesture-required --window-position=" + b.X + "," + b.Y + " --window-size=" + b.Width + "," + b.Height +
                PanelGpu.SwitchFor(System.Windows.Forms.Screen.FromRectangle(b).DeviceName); // the card wired to the screen it opens on (PanelGpu.cs)
            using (Process.Start(new ProcessStartInfo(edge, args) { UseShellExecute = false })) { }
            // Edge may hand the page to the profile's running process, or start itself again: either way it is found by
            // the profile folder on its command line, and the new window is the one that was not there before.
            IntPtr w = IntPtr.Zero;
            for (int i = 0; i < 50 && w == IntPtr.Zero; i++)
            {
                Thread.Sleep(200);
                lock (gate) if (browser == null) browser = Find();
                w = Windows().FirstOrDefault(x => !before.Contains(x));
            }
            if (w == IntPtr.Zero) { Log.Write("streams window: the window did not open"); return "The signed-in window did not open. Try again."; }
            WaWeb.PlaceOver(w, "whole");
            foreach (var old in before) PostMessage(old, 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE: one stream at a time
            Log.Write("streams window: opened");
            return null;
        }
        finally { Monitor.Exit(job); }
    }

    internal static System.Drawing.Rectangle Centred()
    {
        var a = System.Windows.Forms.Screen.PrimaryScreen.WorkingArea;
        int width = Math.Min(1400, a.Width - 80), height = Math.Min(860, a.Height - 80);
        return new System.Drawing.Rectangle(a.X + (a.Width - width) / 2, a.Y + (a.Height - height) / 2, width, height);
    }

    // Closes it as its own close button does (Edge saves the session), and ends Edge if it will not go.
    public static void Close()
    {
        lock (job)
        {
            var open = Windows();
            if (open.Length == 0) return;
            foreach (var w in open) PostMessage(w, 0x0010, IntPtr.Zero, IntPtr.Zero);
            for (int i = 0; i < 25 && Windows().Length > 0; i++) Thread.Sleep(200);
            if (Windows().Length > 0)
                lock (gate) if (browser != null) try { browser.Kill(); } catch (Exception) { }
            Log.Write("streams window: closed");
        }
    }

    // Signs out on this PC: closes it, ends every Edge process on the profile and deletes the profile folder.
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
            Log.Write("streams window: " + (gone ? "forgotten" : "the profile folder could not be deleted yet"));
            return gone ? "Signed out of Twitch, Kick and YouTube in the signed-in window, and its data deleted from this PC."
                        : "Some files are still in use. Try again in a moment.";
        }
    }

    // ---------- Windows ----------

    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    delegate bool EnumProc(IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr w);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr w, uint msg, IntPtr a, IntPtr b);
}

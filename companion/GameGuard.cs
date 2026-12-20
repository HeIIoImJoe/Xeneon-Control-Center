using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

// ---------- Anti-cheat care: no pretend typing into a full-screen game ----------
// Key presses a program makes (SendInput, keybd_event) carry Windows' "injected" mark, and strict anti-cheats can treat
// injected input that lands in a match as a macro or a bot. So anything that types or sends keys to whatever window is in
// front (custom "keys" steps, WhatsApp typing) is held while a full-screen game is that window, and the panel says why.
// The app's own controls (audio, Discord, cameras...) and the capture apps' global shortcuts (Moments, NVIDIA, Windows'
// HDR shortcut) keep working in games: the owner uses them mid-game, and those apps catch the shortcut themselves.
// The check only looks at the window in front (its size and its program's name): it never opens the game's process,
// reads its memory or hooks it.
static class GameGuard
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr w, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder text, int max);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int L, T, R, B; }

    // Programs that fill a screen without being games: the desktop, browsers (full-screen video), this app and its
    // panel hosts, WhatsApp, video players and slide shows.
    static readonly HashSet<string> notGames = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "explorer", "msedge", "chrome", "firefox", "brave", "opera", "vivaldi", "Xeneon Control Center", "XCC Sensors", "iCUE",
        "ApplicationFrameHost", "WhatsApp", "WhatsApp.Root", "LockApp", "LogonUI", "ShellExperienceHost", "StartMenuExperienceHost",
        "SearchHost", "vlc", "mpc-hc64", "mpc-be64", "PotPlayerMini64", "POWERPNT", "Video.UI", "Microsoft.Media.Player", "obs64" };
    static readonly HashSet<string> desktopClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "Progman", "WorkerW", "Shell_TrayWnd" };

    public const string Message = "Held: a full-screen game is in front, and these keys would go into it (anti-cheats can object). Leave the game first.";

    // The program name of the full-screen game in front, or null when there is none.
    public static string GameInFront()
    {
        try
        {
            var w = GetForegroundWindow();
            if (w == IntPtr.Zero) return null;
            var cls = new StringBuilder(256);
            GetClassName(w, cls, cls.Capacity);
            if (desktopClasses.Contains(cls.ToString())) return null;
            int pid;
            GetWindowThreadProcessId(w, out pid);
            if (pid == 0 || pid == Process.GetCurrentProcess().Id) return null;
            string name;
            try { using (var p = Process.GetProcessById(pid)) name = p.ProcessName; } catch (Exception) { return null; }
            if (notGames.Contains(name)) return null;
            int state;
            // QUNS_RUNNING_D3D_FULL_SCREEN: an exclusive full-screen Direct3D program.
            if (SHQueryUserNotificationState(out state) == 0 && state == 3) return name;
            Rect r;
            if (!GetWindowRect(w, out r)) return null;
            var screen = System.Windows.Forms.Screen.FromHandle(w).Bounds;
            bool full = r.L <= screen.Left && r.T <= screen.Top && r.R >= screen.Right && r.B >= screen.Bottom;
            return full ? name : null;
        }
        catch (Exception) { return null; }
    }

    static readonly object gate = new object();
    static DateTime lookedAt = DateTime.MinValue, gameAt = DateTime.MinValue;
    static bool inFront;
    // Whether a full-screen game is in front, looked at no more than once a second however many ask.
    public static bool InFront()
    {
        lock (gate)
        {
            var now = DateTime.UtcNow;
            if ((now - lookedAt).TotalSeconds >= 1) { lookedAt = now; inFront = GameInFront() != null && !Captioned(); if (inFront) gameAt = now; }
            return inFront;
        }
    }
    // For the panel's quiet mode and the food browser only (the key guard keeps its wider test): a window with a title bar
    // filling its screen is a maximised program, not a game; on a monitor without a taskbar a maximised window reaches past
    // every edge. Borderless games have no title bar; exclusive full-screen ones are not windows with one either.
    static bool Captioned()
    {
        int state;
        if (SHQueryUserNotificationState(out state) == 0 && state == 3) return false;
        return (GetWindowLong(GetForegroundWindow(), -16) & 0x00C00000) == 0x00C00000; // GWL_STYLE, WS_CAPTION
    }
    // A game in front now or within the last few minutes: a quick look at another window is not the game ending.
    public static bool Playing(double minutes)
    {
        InFront();
        lock (gate) return (DateTime.UtcNow - gameAt).TotalMinutes < minutes;
    }

    // Throws the message for the panel when a full-screen game is in front.
    public static void Check()
    {
        var game = GameInFront();
        if (game == null) return;
        Log.Write("keys held: a full-screen program is in front");
        throw new InvalidOperationException(Message);
    }
}

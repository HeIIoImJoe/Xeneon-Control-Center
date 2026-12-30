using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

// ---------- A new download on a PC that already has the app ----------
// Someone who downloads the app again, rather than updating it, has a new folder with no setup in it. Before anything is
// made in that folder, the app looks for the copy already on this PC (the one running, or the one that starts with Windows)
// and offers to carry on there: that folder gets these program files and is started, so the layout, settings and sign-ins
// in its data folder, and Start with Windows, stay exactly as they were. Nothing happens without a click.
static class OldCopy
{
    const string Exe = "Xeneon Control Center.exe", VersionFile = @"widget\manifest.json";
    static readonly string here = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    // The only things ever copied: what the download itself holds, in case it was unzipped among other files. Never data.
    static readonly string[] folders = { "widget", "speed", "go2rtc", "studio", "sensors", "claude", ".claude-plugin", "skins", @"docs\plugin-template" };
    static readonly string[] files = { "Control Center.icuewidget", "README.md", "LICENSE", "THIRD-PARTY-NOTICES.md", Exe }; // the program last

    // True when another copy was started instead of this one, so this one should end.
    public static bool Offer()
    {
        try
        {
            if (File.Exists(Path.Combine(here, @"data\token.txt")) || !Complete(here)) return false;
            var old = Find();
            if (old == null) return false;
            string pick = null;
            // On a thread of its own: the main one may not have had a window yet when it sets up its error handling.
            var t = new Thread(() => { using (var f = Ask(old, p => pick = p)) Application.Run(f); });
            t.SetApartmentState(ApartmentState.STA);
            t.Start(); t.Join();
            if (pick == "old") return CarryOn(old);
            if (pick == "new") { CloseCopy(old); return false; }
            return true; // the window was closed: nothing is set up, and it asks again next time
        }
        catch (Exception e) { Tell("Could not look for your old copy: " + e.Message); return false; }
    }

    // ---------- Finding it ----------

    static string Find()
    {
        foreach (var p in Process.GetProcessesByName("Xeneon Control Center"))
            try { var dir = Path.GetDirectoryName(p.MainModule.FileName); if (Usable(dir, here)) return dir; } catch (Exception) { }
        var starts = new List<string> { StartupTask.Command() };
        try { using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run")) if (k != null) starts.Add(k.GetValue("XeneonControlCenter") as string); } catch (Exception) { }
        foreach (var s in starts)
            try { if (!string.IsNullOrEmpty(s)) { var dir = Path.GetDirectoryName(s.Trim().Trim('"')); if (Usable(dir, here)) return dir; } } catch (Exception) { }
        return null;
    }

    // A copy that has been set up, and is not the folder this one is in.
    internal static bool Usable(string dir, string mine)
    {
        if (string.IsNullOrEmpty(dir) || !Path.IsPathRooted(dir)) return false;
        return !Path.GetFullPath(dir).TrimEnd('\\').Equals(Path.GetFullPath(mine).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)
            && File.Exists(Path.Combine(dir, Exe)) && File.Exists(Path.Combine(dir, @"data\token.txt")) && File.Exists(Path.Combine(dir, @"widget\manifest.json"));
    }

    // Started from inside the zip, Windows unpacks the program alone: there is nothing to update another copy with.
    internal static bool Complete(string dir)
    {
        return File.Exists(Path.Combine(dir, Exe)) && File.Exists(Path.Combine(dir, @"widget\manifest.json")) && File.Exists(Path.Combine(dir, "Control Center.icuewidget"))
            && Directory.Exists(Path.Combine(dir, "studio"));
    }

    // The folder someone picked: the app's own, its data folder, or the folder it was unzipped into.
    internal static string Settle(string dir, string mine)
    {
        if (Usable(dir, mine)) return dir.TrimEnd('\\');
        var up = Path.GetDirectoryName(dir.TrimEnd('\\'));
        if (Path.GetFileName(dir.TrimEnd('\\')).Equals("data", StringComparison.OrdinalIgnoreCase) && Usable(up, mine)) return up;
        try { var inside = Directory.GetDirectories(dir).Where(d => Usable(d, mine)).ToList(); if (inside.Count == 1) return inside[0]; } catch (Exception) { }
        return null;
    }

    // ---------- Asking ----------

    static Form Ask(string old, Action<string> pick)
    {
        string v = UpdateService.VersionIn(old);
        bool newer = UpdateService.Newer(UpdateService.Current, v);
        Form f;
        var list = Welcome.Window("Carry on with your setup?", "TileDock is already set up on this PC, in " + old + " (version " + v + ").", out f);
        list.Controls.Add(Welcome.Card(newer ? "Update that copy and carry on" : "Open that copy",
            newer ? "Puts version " + UpdateService.Current + " in that folder and starts it. Your layout, settings and sign-ins stay as they are. You can delete this new folder afterwards."
                : "It is already up to date, with your layout, settings and sign-ins. You can delete this new folder afterwards.", false, () => pick("old")));
        list.Controls.Add(Welcome.Card("Start fresh here", "A new, empty setup in this folder. The other copy is closed, and nothing in its folder is changed.", false, () => pick("new")));
        return f;
    }

    // From the first-run window, when the old copy was not found by itself.
    public static void Choose()
    {
        using (var d = new FolderBrowserDialog { Description = "Choose the folder your TileDock (or Xeneon Control Center) is in", ShowNewFolderButton = false })
        {
            if (d.ShowDialog() != DialogResult.OK) return;
            var old = Settle(d.SelectedPath, here);
            if (old == null) { Tell("There is no set-up copy of the app in that folder. Choose the folder that has Xeneon Control Center.exe and a data folder in it."); return; }
            if (!Complete(here)) { Tell("Unzip the whole download first, then run it from there."); return; }
            Process.Start(new ProcessStartInfo(Path.Combine(here, Exe), "--carry-on \"" + old + "\"") { UseShellExecute = false, WorkingDirectory = here });
            Program.Quit();
        }
    }

    // ---------- Carrying on there ----------

    public static bool CarryOn(string old)
    {
        try
        {
            if (!Usable(old, here) || !Complete(here)) throw new InvalidOperationException("that folder has no set-up copy of the app.");
            if (UpdateService.Newer(UpdateService.Current, UpdateService.VersionIn(old)))
            {
                CloseCopy(old);
                bool mine;
                // Held while the files are swapped, so no copy can start half way through.
                using (var m = new Mutex(false, "XeneonControlCenter"))
                {
                    try { mine = m.WaitOne(20000); } catch (AbandonedMutexException) { mine = true; }
                    if (!mine) throw new InvalidOperationException("it is still running. Right-click its icon by the clock, choose Exit, then run this again.");
                    try { PutIn(here, old); } finally { m.ReleaseMutex(); }
                }
            }
            else if (!Running(old))
                // Chosen from the first-run window: the copy that asked is still closing. (One already running there just opens its editor.)
                using (var m = new Mutex(false, "XeneonControlCenter"))
                    try { if (m.WaitOne(20000)) m.ReleaseMutex(); } catch (AbandonedMutexException) { m.ReleaseMutex(); }
            Process.Start(new ProcessStartInfo(Path.Combine(old, Exe), "--after " + Process.GetCurrentProcess().Id) { UseShellExecute = false, WorkingDirectory = old });
            return true;
        }
        catch (Exception e)
        {
            Tell("Could not carry on in " + old + ": " + e.Message + "\n\nYour layout, settings and sign-ins there have not been touched.");
            return true;
        }
    }

    // This download's own files into the other copy. Its data folder is never opened.
    internal static void PutIn(string from, string to)
    {
        var probe = Path.Combine(to, "write-test-" + Guid.NewGuid().ToString("N"));
        File.WriteAllText(probe, ""); File.Delete(probe); // no right to write there: found out before anything is changed
        foreach (var folder in folders)
        {
            var dir = Path.Combine(from, folder);
            if (!Directory.Exists(dir)) continue;
            foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
            {
                var rel = f.Substring(from.Length + 1);
                if (!rel.Equals(@"widget\scripts\key.js", StringComparison.OrdinalIgnoreCase) && !rel.Equals(VersionFile, StringComparison.OrdinalIgnoreCase)) UpdateService.PutFile(f, Path.Combine(to, rel));
            }
        }
        foreach (var name in files) if (File.Exists(Path.Combine(from, name))) UpdateService.PutFile(Path.Combine(from, name), Path.Combine(to, name));
        // Last of all: it says which version the folder has, so a copy that stopped half way is offered again.
        UpdateService.PutFile(Path.Combine(from, VersionFile), Path.Combine(to, VersionFile));
        UpdateService.DropOldWidgetFiles(from, to);
    }

    static bool Running(string dir)
    {
        foreach (var p in Process.GetProcessesByName("Xeneon Control Center"))
            try { if (p.MainModule.FileName.Equals(Path.Combine(dir, Exe), StringComparison.OrdinalIgnoreCase)) return true; } catch (Exception) { }
        return false;
    }

    // Only a program running from that very folder; its helpers are tidied up by the next start, as after any update.
    static void CloseCopy(string dir)
    {
        var exe = Path.Combine(dir, Exe);
        foreach (var p in Process.GetProcessesByName("Xeneon Control Center"))
            try { if (p.MainModule.FileName.Equals(exe, StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(10000); } } catch (Exception) { }
    }

    static void Tell(string text) { MessageBox.Show(text, "TileDock", MessageBoxButtons.OK, MessageBoxIcon.Information); }
}

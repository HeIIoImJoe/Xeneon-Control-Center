// Lights that Nanoleaf Desktop's control interface turns away (firmware older than 3.0.2, such as the Secretlab
// MAGRGB strip) are read and switched through the app's own window instead, the way a screen reader does it:
// no mouse and no keyboard; if the app raises itself when switched, focus goes straight back. Only on and off: the Rooms
// page shows brightness and the scene but has no controls for them.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Windows.Automation;

static class NanoleafWindow
{
    static readonly object gate = new object();
    static readonly Dictionary<string, Tuple<DateTime, object, string>> seen = new Dictionary<string, Tuple<DateTime, object, string>>();
    static string lastProblem = "";
    const string Minimised = "Nanoleaf Desktop's window is minimised, and it pauses itself then. Leave it open (behind other windows is fine) to switch this light from the panel";

    // Why the window can't be used right now, or "" when it can.
    public static string Problem { get { lock (gate) return lastProblem; } }

    static AutomationElement Window()
    {
        foreach (var p in Process.GetProcessesByName("Nanoleaf Desktop"))
            using (p)
                try { if (p.MainWindowHandle != IntPtr.Zero) return AutomationElement.FromHandle(p.MainWindowHandle); }
                catch (Exception) { }
        return null;
    }

    static AutomationElement Find(AutomationElement within, string name, ControlType type)
    {
        return within.FindFirst(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.NameProperty, name), new PropertyCondition(AutomationElement.ControlTypeProperty, type)));
    }

    // The light's on/off switch on the Rooms page, and the box around it.
    static AutomationElement Switch(AutomationElement win, string name, out AutomationElement box)
    {
        box = null;
        foreach (AutomationElement g in win.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.NameProperty, name), new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Group))))
        {
            var b = Find(g, name, ControlType.Button);
            object p;
            if (b != null && b.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { box = g; return b; }
        }
        return null;
    }

    // { power, brightness, scene } of a light as the window shows it, or null (Problem says why). At most every two seconds.
    public static object Read(string name)
    {
        lock (gate)
        {
            Tuple<DateTime, object, string> had;
            if (seen.TryGetValue(name, out had) && (DateTime.Now - had.Item1).TotalSeconds < 2) { lastProblem = had.Item3; return had.Item2; }
            object state = null;
            try
            {
                var win = Window();
                if (win == null) lastProblem = "Open Nanoleaf Desktop's window (behind other windows is fine) to switch this light from the panel";
                else if (IsIconic(new IntPtr(win.Current.NativeWindowHandle))) lastProblem = Minimised;
                else
                {
                    AutomationElement box;
                    var b = Switch(win, name, out box);
                    // The app builds its accessible page only once something asks for it.
                    if (b == null) { Thread.Sleep(1500); b = Switch(win, name, out box); }
                    if (b == null) lastProblem = "Open the Rooms page in Nanoleaf Desktop, with this light's room expanded, to switch it from the panel";
                    else
                    {
                        var on = ((TogglePattern)b.GetCurrentPattern(TogglePattern.Pattern)).Current.ToggleState == ToggleState.On;
                        var texts = box.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text))
                            .Cast<AutomationElement>().Select(t => (t.Current.Name ?? "").Trim()).Where(t => t != "" && t != name).ToList();
                        var level = texts.Select(t => System.Text.RegularExpressions.Regex.Match(t, @"^(\d{1,3})%$")).FirstOrDefault(m => m.Success);
                        var scene = texts.FirstOrDefault(t => !t.EndsWith("%") && t != "OFF" && t != "ON") ?? "";
                        state = J.O("power", on, "brightness", level == null ? (on ? 100 : 0) : int.Parse(level.Groups[1].Value), "scene", scene);
                        lastProblem = "";
                    }
                }
            }
            catch (Exception e) { lastProblem = "Nanoleaf Desktop's window did not answer"; Log.Write("nanoleaf window: " + e.Message); }
            seen[name] = Tuple.Create(DateTime.Now, state, lastProblem);
            return state;
        }
    }

    // Turns a light on or off with its switch in the app, only if it is not that way already.
    public static void Set(string name, bool on)
    {
        lock (gate)
        {
            var win = Window();
            if (win == null) throw new InvalidOperationException(name + ": open Nanoleaf Desktop's window (behind other windows is fine) to switch it from the panel.");
            var app = new IntPtr(win.Current.NativeWindowHandle);
            if (IsIconic(app)) throw new InvalidOperationException(name + ": " + Minimised.Substring(0, 1).ToLowerInvariant() + Minimised.Substring(1) + ".");
            AutomationElement box;
            var b = Switch(win, name, out box);
            if (b == null) throw new InvalidOperationException(name + ": open the Rooms page in Nanoleaf Desktop, with its room expanded, to switch it from the panel.");
            var toggle = (TogglePattern)b.GetCurrentPattern(TogglePattern.Pattern);
            if ((toggle.Current.ToggleState == ToggleState.On) != on)
            {
                // Pressing the switch can make Nanoleaf Desktop raise itself, so put the desktop back as it was.
                var front = GetForegroundWindow();
                var above = GetWindow(app, 3); // the window just above it
                toggle.Toggle();
                for (var i = 0; i < 15; i++)
                {
                    Thread.Sleep(40);
                    if (GetForegroundWindow() == app) { Restore(app, front, above); break; }
                }
            }
            seen.Remove(name); // read afresh next time
        }
    }

    static void Restore(IntPtr app, IntPtr front, IntPtr above)
    {
        try
        {
            if (front != IntPtr.Zero && front != app && GetForegroundWindow() != front)
            {
                uint pid;
                var theirs = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
                var ours = GetCurrentThreadId();
                AttachThreadInput(ours, theirs, true);
                SetForegroundWindow(front);
                AttachThreadInput(ours, theirs, false);
            }
            SetWindowPos(app, above == IntPtr.Zero ? new IntPtr(1) : above, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // NOSIZE NOMOVE NOACTIVATE
        }
        catch (Exception e) { Log.Write("nanoleaf window: " + e.Message); }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
}

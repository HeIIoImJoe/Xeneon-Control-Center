using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

// ---------- WhatsApp: its window through Windows UI Automation, as a screen reader sees it ----------
// WhatsApp Desktop draws its chats in an embedded Edge view (WebView2). That view's browser process is a child of
// WhatsApp.Root, and its Chrome_RenderWidgetHostHWND window carries the page's accessibility tree: the "Chat list" grid,
// the "Search or start a new chat" box, and, for the open chat, a message box named "Type a message to <chat>" with a
// "Send" button beside it once something is written. Seen with WhatsApp 2.2647 (December 2026); reading it does not
// bring WhatsApp to the front. Names and message text found here are compared and dropped: never logged or kept.
static class WaUi
{
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr l);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);

    [StructLayout(LayoutKind.Sequential)] struct KeyInput { public ushort Vk, Scan; public uint Flags, Time; public IntPtr Extra; public uint pad1, pad2; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint Type; public KeyInput Key; }
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, Input[] inputs, int size);
    const uint KeyUp = 2, Unicode = 4;

    static int[] RootPids()
    {
        var all = Process.GetProcessesByName("WhatsApp.Root");
        var ids = all.Select(p => p.Id).ToArray();
        foreach (var p in all) p.Dispose();
        return ids;
    }

    // WhatsApp's own WebView2 browser processes (children of WhatsApp.Root). Cached while they live.
    static int[] browsers = new int[0];
    static int[] Browsers(int[] roots)
    {
        if (browsers.Length > 0 && browsers.All(Alive)) return browsers;
        var found = new List<int>();
        try
        {
            using (var s = new ManagementObjectSearcher("SELECT ProcessId, ParentProcessId FROM Win32_Process WHERE Name = 'msedgewebview2.exe'"))
                foreach (ManagementObject o in s.Get())
                    using (o) if (roots.Contains((int)(uint)o["ParentProcessId"])) found.Add((int)(uint)o["ProcessId"]);
        }
        catch (Exception) { }
        browsers = found.ToArray();
        return browsers;
    }
    static bool Alive(int pid) { try { using (var p = Process.GetProcessById(pid)) return !p.HasExited; } catch (Exception) { return false; } }

    static string ClassOf(IntPtr h) { var sb = new StringBuilder(128); GetClassName(h, sb, 128); return sb.ToString(); }

    // The page (its RootWebArea document), or null when WhatsApp is not showing a window.
    public static AutomationElement Page()
    {
        var roots = RootPids();
        if (roots.Length == 0) return null;
        var owners = new HashSet<int>(Browsers(roots));
        if (owners.Count == 0) return null;
        var hosts = new List<IntPtr>();
        EnumWindows((h, l) =>
        {
            uint pid; GetWindowThreadProcessId(h, out pid);
            if (owners.Contains((int)pid))
                EnumChildWindows(h, (c, l2) => { if (ClassOf(c) == "Chrome_RenderWidgetHostHWND") hosts.Add(c); return true; }, IntPtr.Zero);
            return true;
        }, IntPtr.Zero);
        foreach (var h in hosts)
        {
            try
            {
                var top = AutomationElement.FromHandle(h);
                var doc = top.FindFirst(TreeScope.Subtree, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
                if (doc != null && (Search(doc) != null || Box(doc) != null)) return doc;
            }
            catch (Exception) { }
        }
        return null;
    }

    static AutomationElement[] Edits(AutomationElement doc)
    {
        return doc.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit)).Cast<AutomationElement>().ToArray();
    }

    // The open chat's message box, or null when no chat is open.
    public static AutomationElement Box(AutomationElement doc)
    {
        return Edits(doc).FirstOrDefault(e => WaText.ChatOfBox(Name(e)) != null);
    }
    // The search box: named "Search or start a new chat", but the name goes once its text has been set and emptied
    // (seen live), so otherwise the first box that is not the message box (the page has only those two).
    public static AutomationElement Search(AutomationElement doc)
    {
        var edits = Edits(doc);
        return edits.FirstOrDefault(e => Name(e).StartsWith("Search or start", StringComparison.OrdinalIgnoreCase))
            ?? (edits.Length <= 2 ? edits.FirstOrDefault(e => WaText.ChatOfBox(Name(e)) == null) : null);
    }
    static string Name(AutomationElement e) { try { return e.Current.Name ?? ""; } catch (Exception) { return ""; } }

    // The chat that is open now, by its message box's name, or null.
    public static string OpenChat(AutomationElement doc)
    {
        var box = doc == null ? null : Box(doc);
        return box == null ? null : WaText.ChatOfBox(Name(box));
    }

    public static string BoxText(AutomationElement box)
    {
        try
        {
            object p;
            if (box.TryGetCurrentPattern(ValuePattern.Pattern, out p)) { var v = ((ValuePattern)p).Current.Value; if (v != null) return v; }
            if (box.TryGetCurrentPattern(TextPattern.Pattern, out p)) return ((TextPattern)p).DocumentRange.GetText(-1);
        }
        catch (Exception) { }
        return null;
    }

    // The Send button beside the message box (it replaces the voice-message button once something is written).
    public static AutomationElement SendButton(AutomationElement box)
    {
        var group = TreeWalker.ControlViewWalker.GetParent(box);
        for (int up = 0; group != null && up < 3; up++, group = TreeWalker.ControlViewWalker.GetParent(group))
        {
            var send = group.FindFirst(TreeScope.Descendants, new AndCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button), new PropertyCondition(AutomationElement.NameProperty, "Send")));
            if (send != null) return send;
        }
        return null;
    }

    // WhatsApp's window, or its embedded browser's (which Windows reports as in front once a box inside has focus).
    public static bool InFront()
    {
        uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
        var roots = RootPids();
        return roots.Contains((int)pid) || (roots.Length > 0 && Browsers(roots).Contains((int)pid));
    }

    static bool Focused(AutomationElement e)
    {
        try { var f = AutomationElement.FocusedElement; return f != null && Automation.Compare(f, e); } catch (Exception) { return false; }
    }

    // Waits up to ms for test() to give something; null if it never did.
    public static T Wait<T>(int ms, Func<T> test) where T : class
    {
        var clock = Stopwatch.StartNew();
        while (true)
        {
            T got = null;
            try { got = test(); } catch (Exception) { }
            if (got != null || clock.ElapsedMilliseconds > ms) return got;
            Thread.Sleep(150);
        }
    }

    // Types into the focused box, checking before each few characters that it is still WhatsApp's box that has focus.
    // Line breaks become spaces (Enter would send).
    static bool Type(AutomationElement target, string text)
    {
        text = text.Replace("\r", "").Replace('\n', ' ');
        for (int i = 0; i < text.Length; i += 16)
        {
            if (!InFront() || !Focused(target)) return false;
            var chunk = text.Substring(i, Math.Min(16, text.Length - i));
            var inputs = new List<Input>();
            foreach (var ch in chunk)
            {
                inputs.Add(new Input { Type = 1, Key = new KeyInput { Scan = ch, Flags = Unicode } });
                inputs.Add(new Input { Type = 1, Key = new KeyInput { Scan = ch, Flags = Unicode | KeyUp } });
            }
            SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(Input)));
            Thread.Sleep(30);
        }
        return true;
    }

    // No modifier key is ever pressed: with Ctrl held, typed letters would be WhatsApp shortcuts (Ctrl+E archives a chat).
    // Seen live: Ctrl+A sent this way left the letters typed after it out of the box.

    // Fills the search box through UI Automation (no keys), checked by reading it back.
    static bool SetSearch(AutomationElement search, string text)
    {
        try
        {
            ((ValuePattern)search.GetCurrentPattern(ValuePattern.Pattern)).SetValue(text);
            return Wait(1500, () => { object p; return search.TryGetCurrentPattern(ValuePattern.Pattern, out p) && WaText.Clean(((ValuePattern)p).Current.Value) == WaText.Clean(text) ? "ok" : null; }) != null;
        }
        catch (Exception) { return false; }
    }

    static void Enter()
    {
        var keys = new[] { new Input { Type = 1, Key = new KeyInput { Vk = 0x0D } }, new Input { Type = 1, Key = new KeyInput { Vk = 0x0D, Flags = KeyUp } } };
        SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(Input)));
    }

    // WhatsApp's link starts it or shows it from the tray, but does not bring a window that is already open in front of
    // others (seen live), so its window is then focused through UI Automation, restored first if minimised.
    static bool BringToFront()
    {
        Process.Start(new ProcessStartInfo("whatsapp:") { UseShellExecute = true });
        if (Wait(1500, () => InFront() ? "ok" : null) != null) return true;
        foreach (var p in Process.GetProcessesByName("WhatsApp.Root"))
            using (p)
            {
                if (p.MainWindowHandle == IntPtr.Zero) continue;
                try
                {
                    var win = AutomationElement.FromHandle(p.MainWindowHandle);
                    object wp;
                    if (win.TryGetCurrentPattern(WindowPattern.Pattern, out wp) && ((WindowPattern)wp).Current.WindowVisualState == WindowVisualState.Minimized)
                        ((WindowPattern)wp).SetWindowVisualState(WindowVisualState.Normal);
                    win.SetFocus();
                }
                catch (Exception) { }
            }
        return Wait(3000, () => InFront() ? "ok" : null) != null;
    }

    // Opens a chat by searching its exact name. WhatsApp comes to the front. Returns null when that chat is open,
    // otherwise why it stopped (WhatsApp is then just left open).
    public static string FindChat(string chat)
    {
        // It takes the front from whatever is there and presses keys: held while a full-screen game is in front (GameGuard).
        if (GameGuard.GameInFront() != null) return GameGuard.Message;
        if (!BringToFront()) return "WhatsApp did not come to the front, so nothing was typed.";
        var doc = Wait(6000, () => InFront() ? Page() : null);
        if (doc == null) return "WhatsApp did not come to the front, so nothing was typed.";
        if (WaText.SameChat(OpenChat(doc), chat)) return null;
        var search = Search(doc);
        if (search == null) return "WhatsApp's search box was not found.";
        if (!SetSearch(search, WaText.Clean(chat))) return "WhatsApp's search box did not take the chat's name.";
        // Exactly one chat whose name fits (WaText.ListNameFits), among the results, once two looks in a row agree (the list
        // filters a moment after the typing, and for that moment the unfiltered list shows too).
        AutomationElement[] rows = null;
        int last = -1;
        Wait(4000, () =>
        {
            var cells = doc.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.DataItem)).Cast<AutomationElement>()
                .Where(e => WaText.ListNameFits(Name(e), chat)).ToArray();
            var found = new List<AutomationElement>();
            foreach (var c in cells) { var r = Selectable(c); if (r != null && !found.Any(x => Automation.Compare(x, r))) found.Add(r); }
            rows = found.ToArray();
            var settled = rows.Length > 0 && rows.Length == last;
            last = rows.Length;
            return settled ? rows : null;
        });
        if (rows == null || rows.Length == 0) { SetSearch(search, ""); return "No chat with exactly that name was found in WhatsApp."; }
        if (rows.Length > 1) { SetSearch(search, ""); return "More than one chat has that name, so none was opened. Link the chat to its number instead."; }
        var row = rows[0];
        object p;
        try { if (row.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) ((SelectionItemPattern)p).Select(); } catch (Exception) { }
        // Selecting does not open it (seen live); Enter on the row's clickable part does, once that part has focus.
        if (Wait(1500, () => WaText.SameChat(OpenChat(doc), chat) ? "ok" : null) == null)
        {
            var part = TreeWalker.ControlViewWalker.GetFirstChild(row);
            while (part != null && !part.Current.IsKeyboardFocusable) part = TreeWalker.ControlViewWalker.GetNextSibling(part);
            if (part == null) part = row;
            try { part.SetFocus(); } catch (Exception) { }
            if (Wait(1000, () => Focused(part) ? part : null) != null && InFront()) Enter();
        }
        var opened = Wait(3000, () => WaText.SameChat(OpenChat(doc), chat) ? "ok" : null) != null;
        SetSearch(search, ""); // so WhatsApp's list is not left filtered
        return opened ? null : "The chat that opened did not match, so nothing was typed.";
    }

    // The chat-list row a name cell sits in: the nearest element above it that can be selected.
    static AutomationElement Selectable(AutomationElement e)
    {
        object p;
        for (int up = 0; e != null && up < 4; up++)
        {
            e = TreeWalker.ControlViewWalker.GetParent(e);
            if (e != null && e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) return e;
        }
        return null;
    }

    // Writes text in the open chat, which must be chat and have an empty message box. null when written.
    public static string Write(string chat, string text)
    {
        var doc = Page();
        if (doc == null || !WaText.SameChat(OpenChat(doc), chat)) return "The chat that is open did not match, so nothing was typed.";
        var box = Box(doc);
        var now = BoxText(box);
        if (!string.IsNullOrEmpty(WaText.Clean(now))) return "That chat already has something written in it, so it was left alone.";
        try { box.SetFocus(); } catch (Exception) { }
        if (Wait(1500, () => Focused(box) ? box : null) == null) return "WhatsApp's message box did not take the typing.";
        if (!Type(box, text)) return "WhatsApp lost focus while typing, so it stopped.";
        if (Wait(2000, () => WaText.SameText(BoxText(box), text) ? "ok" : null) == null) return "What was typed did not come out as expected, so it was not sent.";
        return null;
    }

    // Presses Send when the open chat is chat and its box holds exactly text. Works with WhatsApp behind other windows.
    // null when sent.
    public static string Send(string chat, string text, int waitMs)
    {
        AutomationElement doc = null, box = null;
        // The chat and the text must both be right at the same moment (a link takes a moment to open the chat).
        var ready = Wait(waitMs, () =>
        {
            doc = Page();
            if (doc == null || !WaText.SameChat(OpenChat(doc), chat)) return null;
            box = Box(doc);
            return box != null && WaText.SameText(BoxText(box), text) ? "ok" : null;
        });
        if (ready == null) return "Not sent: the open chat or its text did not match. Check WhatsApp and press Send there.";
        var send = SendButton(box);
        object p;
        if (send == null || !send.TryGetCurrentPattern(InvokePattern.Pattern, out p)) return "Not sent: WhatsApp's Send button was not found. Press Send there.";
        // One last look right before pressing.
        if (!WaText.SameChat(OpenChat(doc), chat) || !WaText.SameText(BoxText(box), text)) return "Not sent: the chat changed. Check WhatsApp.";
        ((InvokePattern)p).Invoke();
        // Sent once the box (found afresh: WhatsApp may redraw it) reads empty; a box that cannot be read is not proof.
        if (Wait(3000, () => { var d = Page(); var b = d == null ? null : Box(d); var t = b == null ? null : BoxText(b); return t != null && WaText.Clean(t) == "" ? "ok" : null; }) == null)
            return "Send was pressed, but it could not be confirmed. Check WhatsApp.";
        return null;
    }
}

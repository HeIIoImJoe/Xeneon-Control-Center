using System;
using System.Drawing;
using System.Linq;
using System.Threading;

// Ctrl+Up picks a plugin on the keyboard (now playing, Discord, timer) and outlines it; while one is picked,
// Left / Right / Space control it and Esc lets go. The arrow keys and Space are only taken while a plugin is picked,
// and it lets go by itself after a few seconds without use, so typing is never held up for long.
partial class CenterpieceService
{
    const int FocusSeconds = 6;
    static readonly string[] Focusable = { "media", "discord", "timer" };
    OvItem ovFocus;
    DateTime ovFocusUntil;
    bool ovArrows;
    Timer ovFocusTimer;

    // Called on the hotkey thread, which owns the hotkeys.
    void FocusNext()
    {
        OvItem[] list;
        lock (ovGate)
            list = !ovShow ? new OvItem[0] : ovItems.Where(i => Focusable.Contains(i.P))
                .OrderBy(i => (int)((i.Y + i.H / 2) / 110)).ThenBy(i => i.X).ToArray();
        int at = ovFocus == null ? -1 : Array.IndexOf(list, ovFocus);
        SetFocus(at + 1 < list.Length ? list[at + 1] : null);
    }

    void SetFocus(OvItem item)
    {
        ovFocus = item;
        ovFocusUntil = DateTime.UtcNow.AddSeconds(FocusSeconds);
        bool want = item != null;
        if (want != ovArrows)
        {
            if (want)
            {
                // Left, Right, Space, Esc; with no modifier, so they are ours until the plugin is let go
                RegisterHotKey(IntPtr.Zero, 4, 0x4000, 0x25); RegisterHotKey(IntPtr.Zero, 5, 0x4000, 0x27);
                RegisterHotKey(IntPtr.Zero, 6, 0x4000, 0x20); RegisterHotKey(IntPtr.Zero, 7, 0x4000, 0x1B);
                if (ovFocusTimer == null) ovFocusTimer = new Timer(_ => { var id = ovKeysThreadId; if (ovFocus != null && DateTime.UtcNow > ovFocusUntil && id != 0) PostThreadMessage(id, 0x8001, IntPtr.Zero, IntPtr.Zero); }, null, 1000, 1000);
            }
            else for (int id = 4; id <= 7; id++) UnregisterHotKey(IntPtr.Zero, id);
            ovArrows = want;
        }
        ovForce = true; ovWake.Set();
    }

    void FocusKey(int id)
    {
        var item = ovFocus;
        if (item == null) return;
        if (id == 7) { SetFocus(null); return; }
        ovFocusUntil = DateTime.UtcNow.AddSeconds(FocusSeconds);
        string key = id == 4 ? "left" : id == 5 ? "right" : "space";
        switch (item.P)
        {
            case "media": Act("media", key == "left" ? "previous" : key == "right" ? "next" : "toggle", null); break;
            case "discord":
                {
                    var d = DiscordSnap();
                    if (key == "space") Act("discord", "mute", J.O("value", !J.B(d, "mute")));
                    else if (key == "right") Act("discord", "deafen", J.O("value", !J.B(d, "deaf")));
                    break;
                }
            case "timer":
                lock (ovGate)
                {
                    if (key == "space")
                    {
                        if (ovTimerEnd != 0) ovTimerEnd = 0;
                        else if (ovTimerLength > 0) ovTimerEnd = NowMs() + ovTimerLength;
                    }
                    else
                    {
                        long step = key == "right" ? 60000 : -60000;
                        if (ovTimerEnd != 0) ovTimerEnd = Math.Max(NowMs() + 1000, ovTimerEnd + step);
                        ovTimerLength = Math.Max(60000, Math.Min(24 * 3600000L, ovTimerLength + step));
                    }
                }
                OverlaySave();
                break;
        }
        ovForce = true; ovWake.Set();
    }

    // Services can be slow to answer, so the hotkey thread never waits on them.
    void Act(string service, string action, object args)
    {
        ThreadPool.QueueUserWorkItem(_ =>
        {
            try { var s = Svc(service); if (s != null) { s.Do(action, args); s.Refresh(); } }
            catch (Exception e) { Log.Write("centerpiece overlay: " + service + " " + action + ": " + e.Message); }
            Thread.Sleep(300); ovForce = true; ovWake.Set();
        });
    }

    void DrawFocus(Graphics g, OvItem[] items)
    {
        var f = ovFocus;
        if (f == null || !items.Contains(f)) return;
        var r = new RectangleF(f.X + 1.5f, f.Y + 1.5f, f.W - 3, f.H - 3);
        using (var p = Rounded(r, 12))
        using (var pen = new Pen(Accent, 3)) g.DrawPath(pen, p);
        string hint = f.P == "media" ? "← back · Space play · next →" : f.P == "discord" ? "Space mute · → deafen" : "Space start/stop · ← → minutes";
        float w = Math.Min(f.W - 16, f.P == "media" ? 180 : 170);
        var tag = new RectangleF(f.X + f.W - w - 8, f.Y + 6, w, 18);
        using (var p = Rounded(tag, 8))
        using (var b = new SolidBrush(Accent)) g.FillPath(b, p);
        Text(g, hint, 10, FontStyle.Bold, Color.Black, tag, StringAlignment.Center, false, StringAlignment.Center);
    }
}

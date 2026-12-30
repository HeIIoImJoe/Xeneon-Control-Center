using System;
using System.IO;
using System.Threading;

// ---------- Dimming the keyboard's screen while the PC is not used ----------
// Off until the person turns it on. After the chosen minutes with no input on the PC, or when it locks or its screens turn
// off (the same rule as the overlay's screen sleep), the brightness goes down once; the next input puts it back once.
// The earlier brightness is on disk before it goes down, so a restart in between still puts it back.
partial class CenterpieceService
{
    static readonly string dimFile = Path.Combine(dir, "dim.json");
    readonly object dimGate = new object();
    int dimMin, dimTo = 10, dimFrom = -1; // 0 minutes = off; dimFrom: the brightness to put back, -1 = none
    bool dimmed;
    DateTime dimRetry;
    Timer dimTimer;

    void DimInit()
    {
        try
        {
            if (File.Exists(dimFile))
            {
                var s = J.Parse(File.ReadAllText(dimFile));
                int minutes = (int)J.N(s, "minutes"), to = (int)J.N(s, "to"), from = (int)J.N(s, "from");
                if (ScreenSleepRule.Valid(minutes) && to >= 1 && to <= 50) { dimMin = minutes; dimTo = to; dimmed = from > to && from <= 100; dimFrom = dimmed ? from : -1; }
            }
        }
        catch (Exception e) { Log.Write("centerpiece: dimming: " + e.Message); }
        DimStart();
    }

    void DimStart()
    {
        bool on = dimMin > 0 || dimmed;
        if (on && dimMin > 0) ScreenWatch.Start();
        if (on && dimTimer == null) dimTimer = new Timer(_ => DimTick(), null, 2000, 2000);
        else if (!on && dimTimer != null) { dimTimer.Dispose(); dimTimer = null; }
    }

    void DimSave()
    {
        Directory.CreateDirectory(dir);
        File.WriteAllText(dimFile, J.Text(J.O("minutes", dimMin, "to", dimTo, "from", dimFrom)));
    }

    object SetDim(int minutes, int to)
    {
        if (!ScreenSleepRule.Valid(minutes)) throw new ArgumentException("Choose one of the times shown.");
        if (to < 1 || to > 50) throw new ArgumentException("It can dim to between 1 and 50%.");
        lock (dimGate)
        {
            if (dimmed) DimTo(false); // still down from before this tap: back up first
            dimMin = minutes; dimTo = to;
            DimSave();
            DimStart();
        }
        Changes.Bump();
        return J.O("minutes", dimMin, "to", dimTo);
    }

    void DimTick()
    {
        if (!Monitor.TryEnter(dimGate)) return;
        try
        {
            bool want = ScreenSleepRule.Why(dimMin, IdleNow(), ScreenWatch.DisplaysOff, ScreenWatch.Locked) != null;
            if (want == dimmed || DateTime.UtcNow < dimRetry) return;
            try { DimTo(want); DimStart(); }
            catch (Exception e)
            {
                // Unplugged, busy or asleep: tried again, sooner when the person is waiting for the light
                if (dimRetry == DateTime.MinValue) Log.Write("centerpiece: dimming: " + e.Message);
                dimRetry = DateTime.UtcNow.AddSeconds(want ? 60 : 10);
            }
        }
        finally { Monitor.Exit(dimGate); }
    }

    void DimTo(bool down)
    {
        RunKeys(link => { int now = DimStep(link, down, dimTo, ref dimFrom, DimSave); lock (gate) bright = now; });
        dimmed = down;
        dimRetry = DateTime.MinValue;
        Changes.Bump();
    }

    // Down: only when it is brighter than that. Up: only when it is still where dimming left it, so a brightness set
    // elsewhere in between stays. Answers the brightness now.
    static int DimStep(Link link, bool down, int to, ref int from, Action save)
    {
        int now = ScreenBrightness(link, -1), back = from;
        if (down && now > to) { from = now; save(); return ScreenBrightness(link, to); }
        if (!down && back >= 0 && now == to) now = ScreenBrightness(link, back);
        if (!down && back >= 0) { from = -1; save(); }
        return now;
    }
}

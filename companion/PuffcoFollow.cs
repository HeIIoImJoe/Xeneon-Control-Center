using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;

// The lantern copying a Nanoleaf light: its colours, brightness and on or off, read as Prism reads them (Prism.cs, LookOf).
// Written only when the light changes, never during a heat, and only while the Puffco is connected anyway.
// What the lantern had before is kept and put back when following stops.
partial class PuffcoService
{
    volatile bool following;
    string followId = "", followed = "", followNote = "";
    ulong followedOn;
    DateTime followAfter;
    readonly object followGate = new object();
    Dictionary<string, object> before = new Dictionary<string, object>(); // address -> { light, on }
    Timer follower;

    // Tests put stand-ins here. Free: the connected Puffco, 0 when there is none or it is heating.
    internal Func<ulong> Free; internal Action<object> Shine; internal Action PutBack;

    void FollowStart()
    {
        if (Free == null) { Free = Ready; Shine = Wear; PutBack = Restore; }
        if (follower == null && (following || before.Count > 0)) follower = new Timer(_ => FollowTick(), null, 3000, 3000);
    }

    internal void FollowTick()
    {
        if (!Monitor.TryEnter(followGate)) return;
        try
        {
            if (!following && before.Count == 0) { if (follower != null) { follower.Dispose(); follower = null; } return; }
            if (DateTime.UtcNow < followAfter) return;
            var device = Free();
            if (device == 0) return;
            if (!following) { if (before.ContainsKey(device.ToString("X12"))) PutBack(); return; }
            var nano = PrismService.Nano;
            if (nano == null) return;
            var known = device == followedOn ? followed : "";
            string key; object pick;
            try { pick = nano.LookOf(followId, known, out key); }
            catch (Exception) { followNote = "The light is not answering"; return; }
            if (key == known) { if (followNote.StartsWith("The light")) followNote = ""; return; }
            if (pick != null) Shine(pick);
            followNote = pick == null ? "This scene's colours can't be read" : "";
            followed = key; followedOn = device;
        }
        catch (Exception e)
        {
            followAfter = DateTime.UtcNow.AddSeconds(30); // a weak link is not asked again and again
            followNote = "The Puffco did not answer. Trying again soon";
            Log.Write("puffco: lantern following: " + e.Message);
        }
        finally { Monitor.Exit(followGate); }
    }

    object Follow(object args)
    {
        lock (followGate)
        {
            following = J.B(args, "value");
            if (J.S(args, "light") != "") followId = J.S(args, "light");
            followed = followNote = ""; followAfter = DateTime.MinValue;
            SaveSettings();
            FollowStart();
        }
        ThreadPool.QueueUserWorkItem(_ => { FollowTick(); Refresh(); });
        return true;
    }

    // A light chosen by hand, or the lantern switched off, ends it, and that choice stays.
    void FollowEnd()
    {
        lock (followGate)
        {
            if (!following && before.Count == 0) return;
            following = false; before = new Dictionary<string, object>(); followNote = "";
            SaveSettings();
        }
    }

    object FollowState()
    {
        var nano = PrismService.Nano;
        return J.O("on", following, "light", followId, "note", followNote, "lights", nano == null ? new object[0] : nano.Followable());
    }

    // Null until a Puffco has been used here.
    internal object Follower()
    {
        return following || chosen != 0 || System.IO.File.Exists(DabsFile) ? J.O("id", "puffco", "name", "Puffco lantern", "on", following, "light", followId, "note", followNote) : null;
    }

    ulong Ready()
    {
        lock (linkGate)
        {
            var st = live != null && live["state"] is int ? (int)live["state"] : -1;
            return link == null || st < 0 || st >= 7 && st <= 9 ? 0 : linkAddress;
        }
    }

    void Wear(object pick)
    {
        WithLink(l =>
        {
            RequireCbor(l);
            var at = linkAddress.ToString("X12");
            if (!before.ContainsKey(at))
            {
                var had = l.ReadAll(LightPath("lantern"));
                var next = new Dictionary<string, object>(before);
                next[at] = J.O("light", had == null ? "" : Convert.ToBase64String(had), "on", LanternOn());
                before = next;
                SaveSettings();
            }
            var colours = J.A(pick, "colours").Select(Convert.ToString).ToArray();
            if (colours.Length == 0) l.Write("/p/app/ltrn/cmd", new byte[] { 0 });
            else LightUp(l, colours.Length == 1 ? Steady(l.Proxy, colours[0]) : Mood(l.Proxy, "haze", colours, 0.35, false));
        });
        Refresh();
    }

    void Restore()
    {
        WithLink(l =>
        {
            var at = linkAddress.ToString("X12"); var had = before[at];
            if (J.S(had, "light") != "") l.WriteLong(LightPath("lantern"), Convert.FromBase64String(J.S(had, "light")));
            if (!J.B(had, "on")) l.Write("/p/app/ltrn/cmd", new byte[] { 0 });
            lightsAt = DateTime.MinValue;
            var next = new Dictionary<string, object>(before); next.Remove(at); before = next;
            SaveSettings();
        });
        Refresh();
    }

    bool LanternOn() { return live != null && live["lantern"] is double && (double)live["lantern"] > 0 && !double.IsInfinity((double)live["lantern"]); }

    // Puts a light on the lantern and switches it on for two hours, the longest puffco.app uses.
    void LightUp(Lorax l, byte[] light)
    {
        l.WriteLong(LightPath("lantern"), light);
        l.Write("/p/app/ltrn/cmd", new byte[] { 1 });
        l.Write("/p/app/ltrn/time", l.Encode(7200, 200));
        lightsAt = DateTime.MinValue;
    }
}

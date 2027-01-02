using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;

// Rooms are Nanoleaf's own, so new rooms and lights turn up by themselves. A light moved here stays where it was put.
partial class LightService
{
    static readonly string roomsFile = Path.Combine(Store.Dir, "light-rooms.json"), stripFile = Path.Combine(Store.Dir, "light-strip.json");
    readonly object roomsGate = new object();
    volatile Dictionary<string, string> moves; // serial number -> the room chosen here
    volatile object stripKept;                 // the PC lightstrip as Nanoleaf Desktop last gave it: the account does not list it

    // Tests put a stand-in here. Whether Nanoleaf Desktop's program is open.
    internal static Func<bool> AppOpen = () => { var all = Process.GetProcessesByName("Nanoleaf Desktop"); foreach (var p in all) p.Dispose(); return all.Length > 0; };

    Dictionary<string, string> Moves()
    {
        var m = moves;
        if (m != null) return m;
        try { lock (roomsGate) return moves = MovesIn(KeptList.Read(roomsFile)); }
        catch (Exception) { return new Dictionary<string, string>(); } // read again next time
    }
    static Dictionary<string, string> MovesIn(object[] list) { return list.GroupBy(x => J.S(x, "serial")).ToDictionary(g => g.Key, g => J.S(g.Last(), "room")); }

    object Placed(object d)
    {
        string room;
        return d != null && Moves().TryGetValue(J.S(d, "serial"), out room) ? With(d, "room", room) : d;
    }

    // No room name: back to following Nanoleaf.
    void MoveRoom(string id, string room)
    {
        room = room.Trim(); if (room.Length > 40) room = room.Substring(0, 40).Trim();
        if (room.Equals("Default Room", StringComparison.OrdinalIgnoreCase)) room = "";
        var wifi = Saved.FirstOrDefault(s => J.S(s, "id") == id);
        var serial = wifi != null ? J.S(wifi, "serial") : id == Usb ? J.S(StripDevice(), "serial") : id.StartsWith("nl:") ? id.Substring(3) : "";
        if (wifi == null && serial == "") throw new ArgumentException("That light can't be moved yet. Open Nanoleaf Desktop once, then try again.");
        if (serial != "")
            lock (roomsGate)
            {
                var list = KeptList.Read(roomsFile).Where(x => J.S(x, "serial") != serial).ToList(); // throws when it cannot be read, so no move is lost
                if (room != "") list.Add(J.O("serial", serial, "room", room));
                KeptList.Write(roomsFile, list.ToArray());
                moves = MovesIn(list.ToArray());
            }
        Save(Saved.Select(s => J.S(s, "id") == id || serial != "" && J.S(s, "serial") == serial ? With(s, "room", room) : s));
        lock (knownGate) known = null;
    }

    object StripDevice()
    {
        var now = Known().FirstOrDefault(IsStrip);
        if (now != null) return now;
        if (stripKept == null) try { stripKept = KeptList.Read(stripFile).FirstOrDefault() ?? J.O(); } catch (Exception) { return null; }
        return J.S(stripKept, "serial") == "" ? null : Placed(stripKept);
    }

    void RememberStrip()
    {
        var d = appDevices.FirstOrDefault(IsStrip);
        if (d == null) return;
        var next = J.O("serial", J.S(d, "serial"), "name", J.S(d, "name"), "room", J.S(d, "room"), "model", J.S(d, "model"));
        if (stripKept != null && J.Text(stripKept) == J.Text(next)) return;
        try { KeptList.Write(stripFile, new object[] { next }); } catch (Exception e) { Log.Write("lights: the lightstrip's room was not saved: " + e.Message); }
        stripKept = next;
    }

    // Other lights here that can copy a Nanoleaf light. Only what is already known: asking never wakes the Puffco or Prism.
    static object[] Followers()
    {
        Service s;
        var prism = Program.Services.TryGetValue("prism", out s) ? s as PrismService : null;
        var puffco = Program.Services.TryGetValue("puffco", out s) ? s as PuffcoService : null;
        return new[] { prism == null ? null : prism.Follower(), puffco == null ? null : puffco.Follower() }.Where(x => x != null).ToArray();
    }

    object FollowSwitch(string id, object a)
    {
        Service s;
        if (id != "prism" && id != "puffco" || !Program.Services.TryGetValue(id, out s)) throw new ArgumentException("There is no such light.");
        return s.Do(id == "prism" ? "sync" : "follow", J.O("value", J.B(a, "value"), "light", J.S(a, "light")));
    }
}

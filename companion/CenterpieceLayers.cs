using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;

// Legends that follow the keyboard's own key mapping: the keymap is read (never written) through the
// keyboard's ZMK Studio interface, and holding L1 switches the drawn legends to layer 1, as Companion did.
partial class CenterpieceService
{
    const int KpBehaviour = 50397, LayerBehaviour = 54567, TransparentBehaviour = 56811, EscGraveBehaviour = 29795;

    int[][][] ovKeymap;          // [layer][key] = { behaviour, param1 }
    DateTime ovKeymapAt;
    volatile int ovLayer;        // 1 while L1 is held
    Thread ovLayerThread;
    static int studioRequest;

    // What each key sends when it is not remapped (HID keyboard usage, or 0xC0000 | consumer usage; -1 = nothing to compare).
    static readonly int[] Natural = {
        41, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 45, 46, 42, 0xC00B6, 0xC00B5,
        43, 20, 26, 8, 21, 23, 28, 24, 12, 18, 19, 47, 48, 50, 0xC00CD, -1,
        57, 4, 22, 7, 9, 10, 11, 13, 14, 15, 51, 52, 40,
        225, 29, 27, 6, 25, 5, 17, 16, 54, 55, 56, 229, 82,
        224, 227, 226, 44, 230, -1, 228, 80, 81, 79 };

    void LayersStart()
    {
        lock (ovGate)
        {
            if (ovLayerThread != null && ovLayerThread.IsAlive) return;
            ovLayerThread = new Thread(LayerLoop) { IsBackground = true, Name = "centerpiece layers", Priority = ThreadPriority.BelowNormal };
            ovLayerThread.Start();
        }
    }

    bool LayersWanted() { bool on; lock (ovGate) on = ovOn && ovLegends; return on && ovBlocked == null && !ovStop && ovAsleep == null; } // asleep: no key-report requests either

    void SetLayer(int layer)
    {
        if (ovLayer == layer) return;
        ovLayer = layer;
        ovForce = true; ovWake.Set();
    }

    static bool IsKeyReport(byte[] r)
    {
        return r.Length >= 8 && r[0] == 4 && ((r[1] == 6 && (r[2] == 1 || r[2] == 2)) || (r[1] == 8 && r[2] == 3));
    }

    void LayerLoop()
    {
        string lastError = null;
        while (!ovStop)
        {
            if (!LayersWanted() || !Hid.Present(KeysId)) { SetLayer(0); Thread.Sleep(1000); continue; }
            try
            {
                using (var link = Link.Open(KeysId, 3, 4))
                {
                    if (link == null) throw new IOException("The keyboard's key connection could not be opened.");
                    if (ovKeymap == null || (DateTime.UtcNow - ovKeymapAt).TotalMinutes > 10)
                    {
                        int[][][] map = null;
                        if (Monitor.TryEnter(device, 2000))
                            try { map = ReadKeymap(link); }
                            finally { Monitor.Exit(device); }
                        if (map != null) { ovKeymap = map; ovKeymapAt = DateTime.UtcNow; ovForce = true; ovWake.Set(); }
                    }
                    var pinged = DateTime.MinValue;
                    var opened = DateTime.UtcNow;
                    while (LayersWanted() && (DateTime.UtcNow - opened).TotalMinutes < 10)
                    {
                        // Companion's keyboard monitor asks for key reports this way, every 2.5 seconds.
                        if ((DateTime.UtcNow - pinged).TotalMilliseconds >= 2500) { link.Keys(29, new byte[0]); pinged = DateTime.UtcNow; }
                        var r = link.Wait(IsKeyReport, 500);
                        if (r == null) continue;
                        int key = Array.IndexOf(Codes, (int)r[3]);
                        if (key == 63) SetLayer(r[4] != 0 ? 1 : 0);
                    }
                }
                lastError = null;
            }
            catch (Exception e)
            {
                SetLayer(0);
                if (e.Message != lastError) Log.Write("centerpiece layers: " + e.Message);
                lastError = e.Message;
                Thread.Sleep(5000);
            }
        }
        SetLayer(0);
    }

    // ---------- Reading the keymap (ZMK Studio, read only) ----------

    static int[][][] ReadKeymap(Link link)
    {
        int id = Interlocked.Increment(ref studioRequest) % 120 + 1;
        // Request { request_id = id, keymap { get_keymap = true } }
        var body = new byte[] { 0x08, (byte)id, 0x2A, 0x02, 0x08, 0x01 };
        var framed = new List<byte> { 0xAB };
        foreach (var b in body) { if (b >= 0xAB && b <= 0xAD) framed.Add(0xAC); framed.Add(b); }
        framed.Add(0xAD);
        link.Drain();
        for (int i = 0; i < framed.Count; i += 60)
        {
            var chunk = framed.Skip(i).Take(60).ToArray();
            var packet = new byte[64];
            packet[1] = (byte)(chunk.Length + 3); packet[2] = 16;
            Buffer.BlockCopy(chunk, 0, packet, 3, chunk.Length);
            link.Raw(packet);
        }
        var frame = new List<byte>();
        bool inFrame = false, escape = false;
        var until = DateTime.UtcNow.AddSeconds(4);
        while (true)
        {
            int left = (int)(until - DateTime.UtcNow).TotalMilliseconds;
            if (left <= 0) throw new TimeoutException("The keyboard did not send its key mapping.");
            var r = link.Wait(x => x[0] == 4 && x[2] == 16 && x[1] >= 2, left);
            if (r == null) continue;
            int end = Math.Min(r.Length, 3 + r[1] - 2);
            for (int n = 3; n < end; n++)
            {
                byte c = r[n];
                if (escape) { frame.Add(c); escape = false; }
                else if (c == 0xAB) { frame.Clear(); inFrame = true; }
                else if (c == 0xAC && inFrame) escape = true;
                else if (c == 0xAD && inFrame)
                {
                    inFrame = false;
                    var map = DecodeKeymap(frame.ToArray(), id);
                    if (map != null) return map;
                }
                else if (inFrame) frame.Add(c);
            }
        }
    }

    struct PbField { public int No, Start, End; public ulong Value; }

    static List<PbField> Fields(byte[] b, int start, int end)
    {
        var list = new List<PbField>();
        int p = start;
        while (p < end)
        {
            ulong tag = Varint(b, ref p, end);
            int no = (int)(tag >> 3), wire = (int)(tag & 7);
            var f = new PbField { No = no };
            if (wire == 0) f.Value = Varint(b, ref p, end);
            else if (wire == 2) { int len = (int)Varint(b, ref p, end); f.Start = p; f.End = p + len; if (f.End > end) throw new IOException("Bad key mapping."); p = f.End; }
            else if (wire == 5) p += 4;
            else if (wire == 1) p += 8;
            else throw new IOException("Bad key mapping.");
            list.Add(f);
        }
        return list;
    }

    static ulong Varint(byte[] b, ref int p, int end)
    {
        ulong v = 0; int shift = 0;
        while (true)
        {
            if (p >= end || shift > 63) throw new IOException("Bad key mapping.");
            byte c = b[p++];
            v |= (ulong)(c & 0x7f) << shift;
            if ((c & 0x80) == 0) return v;
            shift += 7;
        }
    }

    static PbField? Child(byte[] b, PbField parent, int no)
    {
        foreach (var f in Fields(b, parent.Start, parent.End)) if (f.No == no && f.End > 0) return f;
        return null;
    }

    // Response.request_response(1) { request_id(1), keymap(5) { get_keymap(1) { layers(1) { bindings(3) { behavior_id(1, sint32), param1(2) } } } } }
    static int[][][] DecodeKeymap(byte[] b, int id)
    {
        var top = new PbField { Start = 0, End = b.Length };
        var rr = Child(b, top, 1);
        if (rr == null) return null; // a notification
        var rf = Fields(b, rr.Value.Start, rr.Value.End);
        if (!rf.Any(f => f.No == 1 && (int)f.Value == id)) return null;
        var km = Child(b, rr.Value, 5);
        if (km == null) throw new IOException("The keyboard did not share its key mapping.");
        var keymap = Child(b, km.Value, 1);
        if (keymap == null) throw new IOException("The keyboard did not share its key mapping.");
        var layers = new List<int[][]>();
        foreach (var layer in Fields(b, keymap.Value.Start, keymap.Value.End).Where(f => f.No == 1 && f.End > 0))
        {
            var keys = new List<int[]>();
            foreach (var bind in Fields(b, layer.Start, layer.End).Where(f => f.No == 3 && f.End > 0))
            {
                int behaviour = 0; uint param = 0;
                foreach (var f in Fields(b, bind.Start, bind.End))
                {
                    if (f.No == 1) { uint z = (uint)f.Value; behaviour = (int)(z >> 1) ^ -(int)(z & 1); }
                    else if (f.No == 2) param = (uint)f.Value;
                }
                keys.Add(new[] { behaviour, (int)param });
            }
            if (keys.Count != 68) throw new IOException("This keyboard's key mapping has an unexpected layout.");
            layers.Add(keys.ToArray());
        }
        return layers.Count > 0 ? layers.ToArray() : null;
    }

    // ---------- Legends from the mapping ----------

    // { small line above or null, main legend }, or null when the key does what its keycap says.
    string[] MappedLegend(int key, int layer)
    {
        var map = ovKeymap;
        if (map == null || layer >= map.Length) return null;
        var b = map[layer][key];
        if (layer > 0)
        {
            if (b[0] == TransparentBehaviour || (b[0] == map[0][key][0] && b[1] == map[0][key][1])) return MappedLegend(key, 0);
        }
        switch (b[0])
        {
            case LayerBehaviour: return key == 63 ? null : new string[] { null, "L" + b[1] };
            case EscGraveBehaviour: return key == 0 ? null : new string[] { null, "Esc" };
            case KpBehaviour: break;
            default: return layer == 0 ? null : new string[] { null, "" }; // a keyboard function without a name we know
        }
        int mods = (int)((uint)b[1] >> 24), page = (b[1] >> 16) & 0xff, usage = b[1] & 0xffff;
        int code = page == 7 ? usage : page == 0x0C ? 0xC0000 | usage : -1;
        // (a lone Win flag is how the keyboard stores some plain keys, such as the UK # key)
        if (code == Natural[key] && (mods & 0xF7) == 0) return null;
        if ((mods & 0x55) == 0x05 && (mods & 0xAA) == 0)
        {
            if (code == 0x13) return new string[] { null, "Plugins" };
            if (code == 0x44) return new string[] { null, "Legends" };
        }
        var parts = new List<string>();
        if ((mods & 0x11) != 0) parts.Add("Ctrl");
        if ((mods & 0x22) != 0) parts.Add("Shift");
        if ((mods & 0x44) != 0) parts.Add("Alt");
        if ((mods & 0x88) != 0) parts.Add("Win");
        return new string[] { parts.Count == 0 ? null : string.Join("+", parts), UsageLabel(code) };
    }

    // Whether the keymap changes any legend on this layer (so our own legends are needed).
    bool LayerRemapped(int layer)
    {
        if (ovKeymap == null) return false;
        for (int k = 0; k < 68; k++) if (MappedLegend(k, layer) != null) return true;
        return false;
    }

    static string UsageLabel(int code)
    {
        if (code >= 4 && code <= 29) return ((char)('A' + code - 4)).ToString();
        if (code >= 30 && code <= 38) return (code - 29).ToString();
        if (code >= 58 && code <= 69) return "F" + (code - 57);
        if (code >= 104 && code <= 115) return "F" + (code - 91);
        if (code >= 89 && code <= 98) return "Num" + ((code - 88) % 10);
        switch (code)
        {
            case 39: return "0";
            case 40: return "Enter"; case 41: return "Esc"; case 42: return "⌫"; case 43: return "Tab"; case 44: return "Space";
            case 45: return "-"; case 46: return "="; case 47: return "["; case 48: return "]";
            case 49: return "\\"; case 50: return "#"; case 100: return "\\";
            case 51: return ";"; case 52: return "'"; case 53: return "`"; case 54: return ","; case 55: return "."; case 56: return "/";
            case 57: return "Caps"; case 70: return "PrtSc"; case 71: return "ScrLk"; case 72: return "Pause";
            case 73: return "Ins"; case 74: return "Home"; case 75: return "PgUp"; case 76: return "Del"; case 77: return "End"; case 78: return "PgDn";
            case 79: return "→"; case 80: return "←"; case 81: return "↓"; case 82: return "↑";
            case 83: return "NumLk"; case 84: return "Num/"; case 85: return "Num*"; case 86: return "Num-"; case 87: return "Num+"; case 88: return "Enter"; case 99: return "Num.";
            case 101: return "Menu";
            case 224: case 228: return "Ctrl"; case 225: case 229: return "Shift"; case 226: return "Alt"; case 230: return "AltGr"; case 227: case 231: return "Win";
            case 0xC00CD: return "⏯"; case 0xC00B5: return "⏭"; case 0xC00B6: return "⏮";
            case 0xC00E9: return "Vol+"; case 0xC00EA: return "Vol-"; case 0xC00E2: return "Mute";
        }
        return "";
    }
}

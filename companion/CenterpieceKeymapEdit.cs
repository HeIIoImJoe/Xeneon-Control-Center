// Changing what keys do on layer 1 (the L1 layer), the way Centerpiece Companion's key editor does it:
// ZMK Studio's keymap.set_layer_binding, then keymap.save_changes. Only ever layer 1, never the L1 key itself or a
// layer key, and only from the owner's tap on the panel.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;

partial class CenterpieceService
{
    // The layer-1 jobs the panel can put on a key: id, name, { behaviour, param }
    static readonly object[][] KeyJobs = {
        new object[] { "pluginsShow", "Plugins on/off (this app)", KpBehaviour, (0x05 << 24) | (7 << 16) | 0x13 },   // Ctrl+Alt+P
        new object[] { "pluginControl", "Plugin control (this app)", KpBehaviour, (0x01 << 24) | (7 << 16) | 0x52 }, // Ctrl+Up
        new object[] { "legends", "Legends on/off (this app)", KpBehaviour, (0x05 << 24) | (7 << 16) | 0x44 },       // Ctrl+Alt+F11
        new object[] { "kbPlugins", "Plugin mode (Finalmouse)", PluginToggle, 0 },
        new object[] { "kbLegends", "Legends (Finalmouse)", LegendToggle, 0 },
        new object[] { "kbMask", "Mask (Finalmouse)", MaskToggle, 0 },
        new object[] { "skin1", "Skin 1", SkinSelect, 1 }, new object[] { "skin2", "Skin 2", SkinSelect, 2 },
        new object[] { "skin3", "Skin 3", SkinSelect, 3 }, new object[] { "skin4", "Skin 4", SkinSelect, 4 },
        new object[] { "skin5", "Skin 5", SkinSelect, 5 },
        new object[] { "overlay1", "Overlay 1", OverlaySelect, 1 }, new object[] { "overlay2", "Overlay 2", OverlaySelect, 2 },
        new object[] { "overlay3", "Overlay 3", OverlaySelect, 3 }, new object[] { "overlay4", "Overlay 4", OverlaySelect, 4 },
        new object[] { "overlay5", "Overlay 5", OverlaySelect, 5 },
    };

    static int[] layerIds; // the keyboard's id for each layer, as last read

    static object[] Job(string id) { return KeyJobs.FirstOrDefault(j => (string)j[0] == id); }

    static bool JobOn(int[] b, object[] job)
    {
        if (b[0] != (int)job[2]) return false;
        if (b[0] == KpBehaviour) return (b[1] & 0x00FFFFFF) == ((int)job[3] & 0x00FFFFFF) && SameMods((uint)b[1] >> 24, (uint)(int)job[3] >> 24);
        return b[1] == (int)job[3];
    }

    // Left or right Ctrl/Alt count the same
    static bool SameMods(uint a, uint b) { return ((a | a >> 4) & 0x0F) == ((b | b >> 4) & 0x0F); }

    // For the panel: each job and the keys it is on now (layer 1), and the keys it can go on
    object KeyJobsView()
    {
        var map = ovKeymap;
        if (map == null || map.Length < 2) return null;
        return J.O(
            "jobs", KeyJobs.Select(j => J.O("id", j[0], "name", j[1], "keys", Enumerable.Range(0, 68).Where(k => JobOn(map[1][k], j)).ToArray())).ToArray(),
            "keys", Enumerable.Range(0, 68).Select(k => J.O("key", k, "name", KeyName(k), "free", Editable(map, k), "now", NowOn(k, 1))).ToArray());
    }

    // What a key does on the layer now when it is something of its own (F5, Ctrl+C...), so picking it says what it replaces
    string NowOn(int key, int layer)
    {
        var map = ovKeymap;
        if (map == null || layer >= map.Length || map[layer][key][0] == TransparentBehaviour) return null;
        if (KeyJobs.Any(j => JobOn(map[layer][key], j))) return null;
        var m = MappedLegend(key, layer);
        if (m == null) return null;
        var text = (m[0] == null ? "" : m[0] + " ") + m[1];
        return text.Trim() == "" ? "a keyboard function" : text.Trim();
    }

    static bool Editable(int[][][] map, int key) { return key != 63 && map[0][key][0] != LayerBehaviour && map[1][key][0] != LayerBehaviour; }

    static string KeyName(int key)
    {
        if (key == 63) return "L1";
        int code = Natural[key];
        if (code < 0) return "Key " + (key + 1);
        switch (code)
        {
            case 224: return "Left Ctrl"; case 225: return "Left Shift"; case 226: return "Left Alt"; case 227: return "Win";
            case 228: return "Right Ctrl"; case 229: return "Right Shift"; case 230: return "Right Alt";
        }
        var l = UsageLabel(code);
        return string.IsNullOrEmpty(l) ? "Key " + (key + 1) : l;
    }

    // Puts a job on a layer-1 key (job "" clears the key, so it does what it does on the base layer). With move, the job
    // leaves the other layer-1 keys it was on. Saved on the keyboard, as Companion's Save does.
    object KeyJobSet(object args)
    {
        int key = J.Get(args, "key") is int ? (int)J.Get(args, "key") : -1;
        string id = J.S(args, "job") ?? "";
        bool move = !(J.Get(args, "move") is bool) || (bool)J.Get(args, "move");
        var job = id == "" ? null : Job(id);
        if (id != "" && job == null) throw new ArgumentException("Unknown key job.");
        var map = ovKeymap;
        if (map == null || map.Length < 2 || layerIds == null || layerIds.Length < 2) throw new InvalidOperationException("The keyboard's keys have not been read yet: turn the overlay on first.");
        if (key < 0 || key >= 68 || !Editable(map, key)) throw new ArgumentException("That key can't be changed here.");
        var changes = new List<int[]> { new[] { key, job == null ? TransparentBehaviour : (int)job[2], job == null ? 0 : (int)job[3] } };
        if (job != null && move)
            for (int k = 0; k < 68; k++) if (k != key && Editable(map, k) && JobOn(map[1][k], job)) changes.Add(new[] { k, TransparentBehaviour, 0 });
        if (!Monitor.TryEnter(device, 5000)) throw new InvalidOperationException("The keyboard is busy. Try again in a moment.");
        try
        {
            using (var link = Link.Open(KeysId, 3, 4))
            {
                if (link == null) throw new IOException("The keyboard's key connection could not be opened.");
                try
                {
                foreach (var c in changes)
                {
                    var r = StudioKeymap(link, SetBindingBody(layerIds[1], c[0], c[1], (uint)c[2]));
                    var f = Fields(r.Item1, r.Item2.Start, r.Item2.End).FirstOrDefault(x => x.No == 2);
                    if (f.No != 2) throw new IOException("The keyboard did not answer the key change.");
                    if (f.Value != 0) throw new IOException(f.Value == 1 ? "The keyboard refused that function." : f.Value == 3 ? "The keyboard refused that key." : "The keyboard refused the key change (" + f.Value + ").");
                }
                var s = StudioKeymap(link, new byte[] { 0x20, 0x01 }); // save_changes = true
                var save = Fields(s.Item1, s.Item2.Start, s.Item2.End).FirstOrDefault(x => x.No == 4);
                if (save.No != 4 || save.End == 0 || Fields(s.Item1, save.Start, save.End).Any(x => x.No == 2))
                    throw new IOException("The keyboard did not save the key change.");
                }
                catch
                {
                    // Nothing half-done is left waiting on the keyboard for another app to save later
                    try { StudioKeymap(link, new byte[] { 0x28, 0x01 }); } catch { } // discard_changes = true
                    throw;
                }
                var fresh = ReadKeymap(link);
                if (fresh != null) { ovKeymap = fresh; ovKeymapAt = DateTime.UtcNow; }
            }
        }
        finally { Monitor.Exit(device); }
        Log.Write("centerpiece keys: layer 1 key " + key + " set to " + (id == "" ? "nothing" : id) + (changes.Count > 1 ? ", moved from " + (changes.Count - 1) + " other key(s)" : ""));
        ovForce = true; ovWake.Set();
        Refresh();
        return OverlayView();
    }

    // keymap.set_layer_binding { layer_id, key_position, binding { behavior_id (sint32), param1 } }
    static byte[] SetBindingBody(int layerId, int key, int behaviour, uint param)
    {
        var binding = new List<byte>();
        binding.Add(0x08); Pb((uint)((behaviour << 1) ^ (behaviour >> 31)), binding);
        if (param != 0) { binding.Add(0x10); Pb(param, binding); }
        var set = new List<byte>();
        if (layerId != 0) { set.Add(0x08); Pb((uint)layerId, set); }
        if (key != 0) { set.Add(0x10); Pb((uint)key, set); }
        set.Add(0x1A); Pb((uint)binding.Count, set); set.AddRange(binding);
        var body = new List<byte> { 0x12 };
        Pb((uint)set.Count, body); body.AddRange(set);
        return body.ToArray();
    }

    static void Pb(uint v, List<byte> to)
    {
        while (v >= 0x80) { to.Add((byte)(v | 0x80)); v >>= 7; }
        to.Add((byte)v);
    }

    // Sends Request { request_id, keymap { body } } and returns the answer's keymap message
    static Tuple<byte[], PbField> StudioKeymap(Link link, byte[] keymapBody)
    {
        int id = Interlocked.Increment(ref studioRequest) % 120 + 1;
        var body = new List<byte> { 0x08, (byte)id, 0x2A };
        Pb((uint)keymapBody.Length, body); body.AddRange(keymapBody);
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
            if (left <= 0) throw new TimeoutException("The keyboard did not answer.");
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
                    var b = frame.ToArray();
                    var rr = Child(b, new PbField { Start = 0, End = b.Length }, 1);
                    if (rr == null || !Fields(b, rr.Value.Start, rr.Value.End).Any(f => f.No == 1 && (int)f.Value == id)) continue;
                    var km = Child(b, rr.Value, 5);
                    if (km == null)
                    {
                        // meta errors (field 2) come back when the keyboard is locked or the request is not understood
                        throw new IOException("The keyboard refused the request: it may be locked. Unlock it with its Studio Unlock key, then try again.");
                    }
                    return Tuple.Create(b, km.Value);
                }
                else if (inFrame) frame.Add(c);
            }
        }
    }
}

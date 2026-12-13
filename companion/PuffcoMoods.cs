using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

// ---------- Puffco: animated moods made here ----------
// Current firmware's lamp "pikaled2" (from the field list in puffco.app's public web code, 2026-12-13) animates a
// palette by itself: color = the palette's RGB bytes, colorLen = its length, speed = cycles a minute (x16 on the Proxy),
// offset = where each LED starts in the palette (4096 a palette step, 0 for all = the whole device together),
// anim 1 = cycle through the palette, anim 7 = spin (plNum 1, plDenom = the number of colours). Puffco's own moods
// are compiled by their app and are not copied here: these are built from the parameters alone.
// Seen live on a Proxy (2026-12-13): fade and spin animate; five blend steps a colour looked steppy, ten eased do not.

partial class PuffcoService
{
    public static readonly string[] MoodModes = { "fade", "spin", "pulse", "rainbow", "chase", "strobe", "haze", "lava" };

    // A mood as this family's program. tempo 0.1-1; colors 1-6 "#rrggbb".
    // chase: the colours run around the light (reverse = the other way); strobe: each colour flashes on and off;
    // haze: the colours blended across the light at once (half the palette spread over the LEDs), drifting slowly.
    static byte[] Mood(bool proxy, string mode, string[] colors, double tempo, bool reverse)
    {
        if (mode == "rainbow") colors = new[] { "#ff0000", "#ffaa00", "#00ff00", "#00c8ff", "#3c00ff", "#ff00c8" };
        if (colors == null || colors.Length == 0) throw new ArgumentException("Pick a colour.");
        var user = colors.Take(6).Select(ParseColor).ToList();
        int chosen = user.Count;
        if (mode == "pulse") user = new List<byte[]> { user[0], new byte[3] };
        if (mode == "strobe") user = user.SelectMany(c => new[] { c, new byte[3] }).ToList();
        if (user.Count == 1) user.Add(user[0]);
        tempo = Math.Max(0.1, Math.Min(1, tempo));
        double cpm = tempo * tempo * 480;
        bool spin = mode == "spin";
        var palette = Palette(user, spin ? 0.3 : mode == "strobe" ? 0.85 : 0);
        if (mode == "haze") cpm /= 3; // a slow drift
        int speed = spin ? Math.Min(255, (int)Math.Round(cpm * 256 / 480)) : Math.Max(1, (int)Math.Round(cpm / 3));
        var offsets = new int[proxy ? 12 : 20];
        if (mode == "chase" || mode == "haze")
        {
            // Spread the palette once around the LEDs: the Proxy's twelve in ring order, the Peak's first sixteen
            // (its last four stay 0, as in puffco.app's own tables).
            int leds = proxy ? 12 : 16, len = palette.Length / 3;
            double spread = mode == "haze" ? 0.5 : 1;
            for (int i = 0; i < leds; i++) offsets[i] = (int)Math.Round((double)(reverse ? (leds - i) % leds : i) / leds * len * 4096 * spread);
        }
        return Program(proxy, spin ? 7 : 1, palette, speed, spin ? 1 : 0, spin ? chosen : 0, offsets, !spin);
    }

    // ---------- Lava: Puffco's own flowing engine, in your colours ----------
    // Puffco's smoothest moods are not palette cycles: the Peak's lamp "migrtn1" and the Proxy's lamp type 2 move blobs
    // of three colours around (seen decoding the owner's kept moods, 2026-12-13). Their many settings are left as Puffco's
    // app made them: a mood of that kind already on the device or kept on this PC is the starting point, and only its
    // three colours (a 9-byte string, the same length whatever the colours) are swapped, so the program stays valid.

    // The kept or on-device lava-style program for this family, or null when there is none to start from.
    byte[] LavaTemplate(bool proxy)
    {
        var found = new List<byte[]>();
        lock (libGate)
        {
            foreach (var b in lights.Values) if (b != null) found.Add(b);
            foreach (var p in presets)
            {
                var b64 = proxy ? p.Toad : p.Peach;
                if (string.IsNullOrEmpty(b64)) continue;
                try { found.Add(Convert.FromBase64String(b64)); } catch (FormatException) { }
            }
        }
        return found.FirstOrDefault(b => LavaColours(proxy, b) >= 0);
    }

    // Where the template's three colours start (just after the 0x49 "9 bytes" head), or -1 when it is not lava-style.
    static int LavaColours(bool proxy, byte[] b)
    {
        if (b == null || b.Length < 60) return -1;
        if (proxy)
        {
            // {0: {0: 2, 1: {... 3: h'rrggbb x3' ...}}}: lamp type 2, its colours under key 3.
            if (!((b[0] == 0xa1 || b[0] == 0xa2) && b[1] == 0 && (b[2] & 0xe0) == 0xa0 && b[3] == 0 && b[4] == 2)) return -1;
            int at = Find(b, new byte[] { 0x03, 0x49 }, 5);
            return at < 0 ? -1 : at + 2;
        }
        if (Find(b, Encoding.ASCII.GetBytes("migrtn1"), 0) < 0) return -1;
        int c = Find(b, new byte[] { 0x66, (byte)'c', (byte)'o', (byte)'l', (byte)'o', (byte)'r', (byte)'s', 0x49 }, 0);
        return c < 0 ? -1 : c + 8;
    }

    static int Find(byte[] b, byte[] what, int from)
    {
        for (int i = from; i + what.Length <= b.Length; i++)
        {
            int k = 0;
            while (k < what.Length && b[i + k] == what[k]) k++;
            if (k == what.Length) return i;
        }
        return -1;
    }

    byte[] Lava(bool proxy, string[] colors)
    {
        var user = (colors ?? new string[0]).Take(3).Select(ParseColor).ToList();
        if (user.Count == 0) throw new ArgumentException("Pick a colour.");
        while (user.Count < 3) user.Add(user[0]); // one colour: all three; two: the first again
        var fresh = user.SelectMany(c => c).ToArray();
        var t = LavaTemplate(proxy);
        if (t == null) throw new ArgumentException("Lava starts from one of Puffco's own flowing moods: on this " + (proxy ? "Proxy" : "Peak")
            + ", tap \"Keep every mood from the device\" while it has one (made in Puffco's app), then try again.");
        int at = LavaColours(proxy, t);
        var old = new byte[9];
        Array.Copy(t, at, old, 0, 9);
        var o = (byte[])t.Clone();
        // The same three colours also sit in the program's details (the Proxy keeps a copy): change every copy.
        for (int i = 1; i + 9 <= o.Length; i++)
        {
            if (o[i - 1] != 0x49) continue;
            int k = 0;
            while (k < 9 && o[i + k] == old[k]) k++;
            if (k == 9) { Array.Copy(fresh, 0, o, i, 9); i += 8; }
        }
        return o;
    }

    // Ten palette steps a colour, eased into the next (and the last back to the first); hold keeps a colour a while first.
    // Five steps with a straight blend looked steppy on the Proxy (seen live 2026-12-13), so more steps and an ease.
    const int Steps = 10;
    static byte[] Palette(List<byte[]> user, double hold)
    {
        var o = new List<byte>();
        for (int i = 0; i < user.Count; i++)
        {
            var a = user[i]; var b = user[(i + 1) % user.Count];
            for (int j = 0; j < Steps; j++)
            {
                double t = Math.Max(0, ((double)j / Steps - hold) / (1 - hold));
                t = t * t * (3 - 2 * t); // ease in and out
                for (int k = 0; k < 3; k++) o.Add((byte)Math.Round(a[k] + (b[k] - a[k]) * t));
            }
        }
        return o.ToArray();
    }

    // The lamp program, laid out as the device itself stores it (the Peak with named keys, the Proxy with numbers).
    // flow: also the three speed settings Puffco's own palette moods carry (diFrac 1, speedDi0 = a quarter of the speed,
    // speedDi1 = twice it; read from a mood made in Puffco's app, 2026-12-13). Steady colours leave them out, as stored.
    static byte[] Program(bool proxy, int anim, byte[] color, int speed, int plNum, int plDenom, int[] offsets, bool flow = false)
    {
        var c = new Cbor();
        int colorLen = color.Length / 3;
        int fields = flow ? 11 : 8;
        if (proxy)
        {
            c.Map(1); c.Uint(0); c.Map(2); c.Uint(0); c.Uint(0); c.Uint(1); c.Map(fields);
            c.Uint(0); c.Uint(255);
            c.Uint(1); c.Uint(speed * 16);
            c.Uint(2); c.Uint(anim);
            c.Uint(3); c.Uint(plNum);
            c.Uint(4); c.Uint(plDenom);
            c.Uint(5); c.Ints(offsets);
            c.Uint(6); c.Bytes(color);
            c.Uint(7); c.Uint(colorLen);
            if (flow) { c.Uint(8); c.Uint(speed * 16 / 4); c.Uint(9); c.Uint(speed * 16 * 2); c.Uint(10); c.Uint(256); }
        }
        else
        {
            c.Map(1); c.Text("lamp"); c.Map(2); c.Text("name"); c.Text("pikaled2"); c.Text("param"); c.Map(fields);
            c.Text("anim"); c.Uint(anim);
            c.Text("color"); c.Bytes(color);
            c.Text("plNum"); c.Uint(plNum);
            c.Text("speed"); c.Uint(speed);
            c.Text("bright"); c.Uint(255);
            if (flow) { c.Text("diFrac"); c.Uint(1); }
            c.Text("offset"); c.Ints(offsets);
            c.Text("plDenom"); c.Uint(plDenom);
            c.Text("colorLen"); c.Uint(colorLen);
            if (flow) { c.Text("speedDi0"); c.Float(speed / 4f); c.Text("speedDi1"); c.Uint(speed * 2); }
        }
        return c.ToArray();
    }

    // Just the CBOR this needs: whole numbers, text, bytes, arrays of numbers and maps.
    class Cbor
    {
        readonly List<byte> o = new List<byte>();
        void Head(int major, long v)
        {
            int m = major << 5;
            if (v < 24) o.Add((byte)(m | (int)v));
            else if (v < 256) { o.Add((byte)(m | 24)); o.Add((byte)v); }
            else if (v < 65536) { o.Add((byte)(m | 25)); o.Add((byte)(v >> 8)); o.Add((byte)v); }
            else { o.Add((byte)(m | 26)); o.Add((byte)(v >> 24)); o.Add((byte)(v >> 16)); o.Add((byte)(v >> 8)); o.Add((byte)v); }
        }
        public void Uint(long v) { Head(0, v); }
        public void Float(float v) { var b = BitConverter.GetBytes(v); if (BitConverter.IsLittleEndian) Array.Reverse(b); o.Add(0xfa); o.AddRange(b); }
        public void Text(string s) { var b = Encoding.UTF8.GetBytes(s); Head(3, b.Length); o.AddRange(b); }
        public void Bytes(byte[] b) { Head(2, b.Length); o.AddRange(b); }
        public void Ints(int[] a) { Head(4, a.Length); foreach (var v in a) Uint(v); }
        public void Map(int n) { Head(5, n); }
        public byte[] ToArray() { return o.ToArray(); }
    }

    // Self-check: the single-colour programs read from both devices, rebuilt by the encoder above.
    public static bool MoodEncoderMatches()
    {
        var rgb = new byte[] { 0x12, 0x34, 0x56 };
        var peakOffsets = new int[20]; peakOffsets[16] = peakOffsets[17] = peakOffsets[18] = 65536;
        var peak = Program(false, 1, rgb, 64, 0, 1, peakOffsets);
        var toad = Program(true, 1, rgb, 64, 0, 1, new int[12]);
        // The stored steady programs say colorLen 32 with one colour, so compare with that one field set back.
        return SameButLen(peak, Steady(false, "#123456")) && SameButLen(toad, Steady(true, "#123456"));
    }

    static bool SameButLen(byte[] made, byte[] stored)
    {
        // made ends with colorLen 1 (one byte 0x01); stored ends with 0x18 0x20 (32).
        if (made.Length + 1 != stored.Length) return false;
        for (int i = 0; i < made.Length - 1; i++) if (made[i] != stored[i]) return false;
        return made[made.Length - 1] == 0x01 && stored[stored.Length - 2] == 0x18 && stored[stored.Length - 1] == 0x20;
    }
}

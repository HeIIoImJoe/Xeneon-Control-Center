using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

// ---------- A small QR code maker (byte mode, error correction M, versions 1 to 15) ----------
// For "Open on your phone": the trip's Waze or Google Maps link as a code the phone's camera opens.
// Follows the QR Code standard (ISO/IEC 18004) the way Project Nayuki's reference library lays it out; no outside code.

static class Qr
{
    // Error correction M, per version (index 0 unused).
    static readonly int[] EccPerBlock = { -1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24 };
    static readonly int[] Blocks = { -1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10 };
    const int FormatEccBits = 0; // M

    // Rows of '1' (dark) and '0', without the quiet zone. Throws when the text is too long for version 15.
    public static string[] Make(string text)
    {
        var data = Encoding.UTF8.GetBytes(text ?? "");
        int ver = 1;
        for (; ver <= 15; ver++)
        {
            int bits = 4 + (ver <= 9 ? 8 : 16) + data.Length * 8;
            if (bits <= DataCodewords(ver) * 8) break;
        }
        if (ver > 15) throw new ArgumentException("That link is too long for a QR code.");

        // Mode, length, bytes, terminator and padding.
        var bb = new List<bool>();
        Action<int, int> put = (v, n) => { for (int i = n - 1; i >= 0; i--) bb.Add(((v >> i) & 1) != 0); };
        put(4, 4);
        put(data.Length, ver <= 9 ? 8 : 16);
        foreach (var b in data) put(b, 8);
        int capacity = DataCodewords(ver) * 8;
        put(0, Math.Min(4, capacity - bb.Count));
        put(0, (8 - bb.Count % 8) % 8);
        for (int pad = 0xEC; bb.Count < capacity; pad ^= 0xEC ^ 0x11) put(pad, 8);
        var codewords = new byte[bb.Count / 8];
        for (int i = 0; i < bb.Count; i++) if (bb[i]) codewords[i >> 3] |= (byte)(1 << (7 - (i & 7)));

        var all = Interleave(ver, codewords);
        int size = ver * 4 + 17;
        var dark = new bool[size, size];
        var fixedPart = new bool[size, size];
        Functions(ver, size, dark, fixedPart);
        Codewords(size, all, dark, fixedPart);

        // The mask with the lowest penalty.
        int best = 0; long bestScore = long.MaxValue;
        for (int m = 0; m < 8; m++)
        {
            Mask(size, m, dark, fixedPart);
            Format(size, m, dark, fixedPart);
            long score = Penalty(size, dark);
            if (score < bestScore) { best = m; bestScore = score; }
            Mask(size, m, dark, fixedPart); // undo (XOR)
        }
        Mask(size, best, dark, fixedPart);
        Format(size, best, dark, fixedPart);

        var rows = new string[size];
        for (int y = 0; y < size; y++)
        {
            var r = new StringBuilder(size);
            for (int x = 0; x < size; x++) r.Append(dark[y, x] ? '1' : '0');
            rows[y] = r.ToString();
        }
        return rows;
    }

    static int RawModules(int ver)
    {
        int result = (16 * ver + 128) * ver + 64;
        if (ver >= 2)
        {
            int align = ver / 7 + 2;
            result -= (25 * align - 10) * align - 55;
            if (ver >= 7) result -= 36;
        }
        return result;
    }

    static int DataCodewords(int ver) { return RawModules(ver) / 8 - EccPerBlock[ver] * Blocks[ver]; }

    static byte[] Interleave(int ver, byte[] data)
    {
        int numBlocks = Blocks[ver], eccLen = EccPerBlock[ver], raw = RawModules(ver) / 8;
        int shortBlocks = numBlocks - raw % numBlocks, shortLen = raw / numBlocks;
        var divisor = Divisor(eccLen);
        var blocks = new List<byte[]>();
        for (int i = 0, k = 0; i < numBlocks; i++)
        {
            int len = shortLen - eccLen + (i < shortBlocks ? 0 : 1);
            var dat = new byte[len];
            Array.Copy(data, k, dat, 0, len);
            k += len;
            var ecc = Remainder(dat, divisor);
            var block = new byte[shortLen + 1];
            Array.Copy(dat, 0, block, 0, len);
            // Short blocks get a placeholder byte before their error correction, skipped below.
            Array.Copy(ecc, 0, block, shortLen + 1 - eccLen, eccLen);
            blocks.Add(block);
        }
        var result = new List<byte>();
        for (int i = 0; i < shortLen + 1; i++)
            for (int j = 0; j < blocks.Count; j++)
                if (i != shortLen - eccLen || j >= shortBlocks) result.Add(blocks[j][i]);
        return result.ToArray();
    }

    static int Mul(int x, int y)
    {
        int z = 0;
        for (int i = 7; i >= 0; i--)
        {
            z = (z << 1) ^ ((z >> 7) * 0x11D);
            z ^= ((y >> i) & 1) * x;
        }
        return z & 0xFF;
    }

    static byte[] Divisor(int degree)
    {
        var result = new int[degree];
        result[degree - 1] = 1;
        int root = 1;
        for (int i = 0; i < degree; i++)
        {
            for (int j = 0; j < degree; j++)
            {
                result[j] = Mul(result[j], root);
                if (j + 1 < degree) result[j] ^= result[j + 1];
            }
            root = Mul(root, 2);
        }
        return result.Select(v => (byte)v).ToArray();
    }

    static byte[] Remainder(byte[] data, byte[] divisor)
    {
        var result = new int[divisor.Length];
        foreach (var b in data)
        {
            int factor = b ^ result[0];
            Array.Copy(result, 1, result, 0, result.Length - 1);
            result[result.Length - 1] = 0;
            for (int i = 0; i < result.Length; i++) result[i] ^= Mul(divisor[i], factor);
        }
        return result.Select(v => (byte)v).ToArray();
    }

    static void Set(bool[,] dark, bool[,] fixedPart, int x, int y, bool on) { dark[y, x] = on; fixedPart[y, x] = true; }

    static void Functions(int ver, int size, bool[,] dark, bool[,] fixedPart)
    {
        for (int i = 0; i < size; i++) { Set(dark, fixedPart, 6, i, i % 2 == 0); Set(dark, fixedPart, i, 6, i % 2 == 0); }
        foreach (var c in new[] { new[] { 3, 3 }, new[] { size - 4, 3 }, new[] { 3, size - 4 } })
            for (int dy = -4; dy <= 4; dy++)
                for (int dx = -4; dx <= 4; dx++)
                {
                    int dist = Math.Max(Math.Abs(dx), Math.Abs(dy)), xx = c[0] + dx, yy = c[1] + dy;
                    if (xx >= 0 && xx < size && yy >= 0 && yy < size) Set(dark, fixedPart, xx, yy, dist != 2 && dist != 4);
                }
        var align = AlignmentPositions(ver, size);
        for (int i = 0; i < align.Count; i++)
            for (int j = 0; j < align.Count; j++)
            {
                if ((i == 0 && j == 0) || (i == 0 && j == align.Count - 1) || (i == align.Count - 1 && j == 0)) continue;
                for (int dy = -2; dy <= 2; dy++)
                    for (int dx = -2; dx <= 2; dx++)
                        Set(dark, fixedPart, align[i] + dx, align[j] + dy, Math.Max(Math.Abs(dx), Math.Abs(dy)) != 1);
            }
        Format(size, 0, dark, fixedPart); // reserves the format areas; drawn for real after masking
        if (ver >= 7)
        {
            int rem = ver;
            for (int i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >> 11) * 0x1F25);
            int bits = ver << 12 | rem;
            for (int i = 0; i < 18; i++)
            {
                bool bit = ((bits >> i) & 1) != 0;
                int a = size - 11 + i % 3, b = i / 3;
                Set(dark, fixedPart, a, b, bit);
                Set(dark, fixedPart, b, a, bit);
            }
        }
    }

    static List<int> AlignmentPositions(int ver, int size)
    {
        var result = new List<int>();
        if (ver == 1) return result;
        int num = ver / 7 + 2;
        int step = (ver * 8 + num * 3 + 5) / (num * 4 - 4) * 2;
        result.Add(6);
        for (int pos = size - 7; result.Count < num; pos -= step) result.Insert(1, pos);
        return result;
    }

    static void Format(int size, int mask, bool[,] dark, bool[,] fixedPart)
    {
        int data = FormatEccBits << 3 | mask;
        int rem = data;
        for (int i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
        int bits = (data << 10 | rem) ^ 0x5412;
        Func<int, bool> bit = i => ((bits >> i) & 1) != 0;
        for (int i = 0; i <= 5; i++) Set(dark, fixedPart, 8, i, bit(i));
        Set(dark, fixedPart, 8, 7, bit(6));
        Set(dark, fixedPart, 8, 8, bit(7));
        Set(dark, fixedPart, 7, 8, bit(8));
        for (int i = 9; i < 15; i++) Set(dark, fixedPart, 14 - i, 8, bit(i));
        for (int i = 0; i < 8; i++) Set(dark, fixedPart, size - 1 - i, 8, bit(i));
        for (int i = 8; i < 15; i++) Set(dark, fixedPart, 8, size - 15 + i, bit(i));
        Set(dark, fixedPart, 8, size - 8, true);
    }

    static void Codewords(int size, byte[] data, bool[,] dark, bool[,] fixedPart)
    {
        int i = 0;
        for (int right = size - 1; right >= 1; right -= 2)
        {
            if (right == 6) right = 5;
            for (int vert = 0; vert < size; vert++)
                for (int j = 0; j < 2; j++)
                {
                    int x = right - j;
                    bool upward = ((right + 1) & 2) == 0;
                    int y = upward ? size - 1 - vert : vert;
                    if (!fixedPart[y, x] && i < data.Length * 8)
                    {
                        dark[y, x] = ((data[i >> 3] >> (7 - (i & 7))) & 1) != 0;
                        i++;
                    }
                }
        }
    }

    static void Mask(int size, int m, bool[,] dark, bool[,] fixedPart)
    {
        for (int y = 0; y < size; y++)
            for (int x = 0; x < size; x++)
            {
                if (fixedPart[y, x]) continue;
                bool invert;
                switch (m)
                {
                    case 0: invert = (x + y) % 2 == 0; break;
                    case 1: invert = y % 2 == 0; break;
                    case 2: invert = x % 3 == 0; break;
                    case 3: invert = (x + y) % 3 == 0; break;
                    case 4: invert = (x / 3 + y / 2) % 2 == 0; break;
                    case 5: invert = x * y % 2 + x * y % 3 == 0; break;
                    case 6: invert = (x * y % 2 + x * y % 3) % 2 == 0; break;
                    default: invert = ((x + y) % 2 + x * y % 3) % 2 == 0; break;
                }
                if (invert) dark[y, x] = !dark[y, x];
            }
    }

    // Runs of five or more, 2x2 blocks, finder-like patterns and the dark/light balance (the standard's four rules).
    static long Penalty(int size, bool[,] dark)
    {
        long result = 0;
        for (int pass = 0; pass < 2; pass++)
            for (int a = 0; a < size; a++)
            {
                int run = 0; bool last = false;
                var line = new bool[size];
                for (int b = 0; b < size; b++)
                {
                    bool v = pass == 0 ? dark[a, b] : dark[b, a];
                    line[b] = v;
                    if (b > 0 && v == last) { run++; if (run == 5) result += 3; else if (run > 5) result++; }
                    else { run = 1; last = v; }
                }
                // 1:1:3:1:1 with four light modules on one side.
                for (int b = 0; b + 10 < size + 4; b++)
                {
                    Func<int, bool> at = i => i >= 0 && i < size && line[i];
                    bool core = at(b) && !at(b + 1) && at(b + 2) && at(b + 3) && at(b + 4) && !at(b + 5) && at(b + 6);
                    if (!core) continue;
                    bool before = !at(b - 1) && !at(b - 2) && !at(b - 3) && !at(b - 4);
                    bool after = !at(b + 7) && !at(b + 8) && !at(b + 9) && !at(b + 10);
                    if (before || after) result += 40;
                }
            }
        for (int y = 0; y < size - 1; y++)
            for (int x = 0; x < size - 1; x++)
            {
                bool c = dark[y, x];
                if (c == dark[y, x + 1] && c == dark[y + 1, x] && c == dark[y + 1, x + 1]) result += 3;
            }
        int darkCount = 0;
        foreach (var v in dark) if (v) darkCount++;
        int total = size * size;
        int k = (Math.Abs(darkCount * 20 - total * 10) + total - 1) / total - 1;
        result += Math.Max(0, k) * 10;
        return result;
    }
}

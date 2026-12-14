using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

// Sprites for the key effects editor: small pictures that move about the keyboard, play their own animation frames and
// answer key presses. The app's own (studio\sprites, listed in sprites.json) and the ones people import (kept in
// data\keyboard\sprites, never shared). On the keyboard each copy of a sprite is a picture layer: the layer Blueprint
// moves it and runs its key rules, and device_xcc_effects.py sprite_image plays its frames, spin, pulse and tint.
partial class CenterpieceService
{
    static readonly string spriteDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "studio", "sprites");
    static readonly string importDir = Path.Combine(Store.Dir, "keyboard", "sprites");
    static readonly string importIndex = Path.Combine(importDir, "index.json");
    static readonly object spriteGate = new object();
    const long MaxDecodePixels = 64L << 20; // every frame is decoded at full size first: 64 frames of 1024 x 1024, or fewer larger ones
    const int MaxImportBytes = 8 << 20, MaxImportSide = 4096, MaxFrames = 64, MaxSheetSide = 2048, MaxFrameSide = 512, MaxImports = 40;
    static readonly string[] spriteMotions = { "none", "drift", "orbit", "float", "wander", "swim" };
    static readonly string[] spriteReactions = { "none", "come", "flee", "burst", "appear" };

    object SpriteDo(string action, object args)
    {
        switch (action)
        {
            case "sprites": return SpriteList();
            case "spriteImport": return SpriteImport(args);
            case "spriteForget": SpriteForget(J.S(args, "id")); return SpriteList();
        }
        throw new ArgumentException("Unknown action: " + action);
    }

    // ---------- The list ----------

    static List<Dictionary<string, object>> BundledSprites()
    {
        var list = new List<Dictionary<string, object>>();
        try
        {
            var manifest = J.Parse(File.ReadAllText(Path.Combine(spriteDir, "sprites.json")));
            foreach (var x in J.A(manifest, "items").OfType<Dictionary<string, object>>())
            {
                var id = J.S(x, "id");
                if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[a-z][a-z0-9-]{0,30}$") || !File.Exists(Path.Combine(spriteDir, id + ".png"))) continue;
                var s = new Dictionary<string, object>(x); s["own"] = false; s["file"] = Path.Combine(spriteDir, id + ".png"); s["thumbFile"] = Path.Combine(spriteDir, id + "-first.png");
                list.Add(s);
            }
        }
        catch (Exception e) { Log.Write("sprites: the app's sprite list could not be read: " + e.Message); }
        return list;
    }

    static List<Dictionary<string, object>> ImportedSprites()
    {
        lock (spriteGate)
        {
            try
            {
                if (!File.Exists(importIndex)) return new List<Dictionary<string, object>>();
                return J.A(J.Parse(File.ReadAllText(importIndex)), "items").OfType<Dictionary<string, object>>()
                    .Where(x => System.Text.RegularExpressions.Regex.IsMatch(J.S(x, "id"), "^imp-[0-9a-f]{10}$") && File.Exists(Path.Combine(importDir, J.S(x, "id") + ".png")))
                    .Select(x => { var s = new Dictionary<string, object>(x); s["own"] = true; s["file"] = Path.Combine(importDir, J.S(x, "id") + ".png"); s["thumbFile"] = Path.Combine(importDir, J.S(x, "id") + "-first.png"); return s; })
                    .ToList();
            }
            catch (Exception e) { Log.Write("sprites: the imported sprite list could not be read: " + e.Message); return new List<Dictionary<string, object>>(); }
        }
    }

    static Dictionary<string, object> FindSprite(string id)
    {
        return BundledSprites().Concat(ImportedSprites()).FirstOrDefault(s => J.S(s, "id") == id);
    }

    static object SpriteList()
    {
        // Paths stay here: the panel gets the facts and a small first frame to show.
        return BundledSprites().Concat(ImportedSprites()).Select(s =>
        {
            string thumb = "";
            try { var f = J.S(s, "thumbFile"); if (File.Exists(f) && new FileInfo(f).Length < 400000) thumb = "data:image/png;base64," + Convert.ToBase64String(File.ReadAllBytes(f)); } catch (Exception) { }
            return (object)J.O("id", J.S(s, "id"), "name", J.S(s, "name"), "own", J.B(s, "own"), "frames", (int)J.N(s, "frames"), "fps", J.N(s, "fps"),
                "frameWidth", (int)J.N(s, "frameWidth"), "frameHeight", (int)J.N(s, "frameHeight"), "turn", J.B(s, "turn"), "motion", J.S(s, "motion"),
                "size", J.N(s, "size"), "spin", J.N(s, "spin"), "credit", J.S(s, "credit"), "thumb", thumb);
        }).ToArray();
    }

    // ---------- Importing ----------

    object SpriteImport(object args)
    {
        var name = Clean(J.S(args, "name"), "My sprite");
        var data = J.S(args, "data");
        var comma = data.IndexOf(',');
        if (data.StartsWith("data:") && comma > 0) data = data.Substring(comma + 1);
        if (data.Length > (MaxImportBytes / 3 + 2) * 4) throw new ArgumentException("That file is over 8 MB. Choose a smaller one.");
        byte[] bytes;
        try { bytes = Convert.FromBase64String(data); } catch (FormatException) { throw new ArgumentException("That file could not be read."); }
        if (bytes.Length == 0) throw new ArgumentException("That file is empty.");
        if (bytes.Length > MaxImportBytes) throw new ArgumentException("That file is over 8 MB. Choose a smaller one.");
        if (ImportedSprites().Count >= MaxImports) throw new ArgumentException("You have " + MaxImports + " imported sprites. Remove one first.");

        // What it is, from its bytes: never from its name.
        List<Bitmap> frames; double fps;
        if (Is3D(bytes)) throw new ArgumentException("3D models can't be drawn on the keyboard yet. Export it as a sprite sheet or an animated GIF (a turntable works well) and import that.");
        if (Starts(bytes, 0x47, 0x49, 0x46, 0x38)) frames = GifFrames(bytes, out fps);
        else if (Starts(bytes, 0x89, 0x50, 0x4E, 0x47) && Apng(bytes)) frames = ApngFrames(bytes, out fps);
        else if (Starts(bytes, 0x89, 0x50, 0x4E, 0x47) || Starts(bytes, 0xFF, 0xD8, 0xFF))
        {
            int cols = (int)Range(args, "cols", 1, 16, 1), rows = (int)Range(args, "rows", 1, 16, 1);
            int count = (int)Range(args, "frames", 1, Math.Min(cols * rows, MaxFrames), Math.Min(cols * rows, MaxFrames));
            frames = SheetFrames(bytes, cols, rows, count);
            fps = Range(args, "fps", 0, 30, count > 1 ? 8 : 0);
        }
        else throw new ArgumentException("Choose a PNG, JPEG, GIF or animated PNG picture.");
        if (J.Get(args, "fps") != null && frames.Count > 1) fps = Range(args, "fps", 0, 30, fps);

        try
        {
            // Laid out as a sheet of up to 8 frames a row, each frame at most 512 pixels and the sheet at most 2048.
            int fw = frames[0].Width, fh = frames[0].Height, n = frames.Count;
            int perRow = Math.Min(n, 8), rowsOut = (n + perRow - 1) / perRow;
            double k = Math.Min(1.0, Math.Min((double)MaxFrameSide / Math.Max(fw, fh), Math.Min((double)MaxSheetSide / (fw * perRow), (double)MaxSheetSide / (fh * rowsOut))));
            int ow = Math.Max(1, (int)Math.Round(fw * k)), oh = Math.Max(1, (int)Math.Round(fh * k));
            byte[] sheetBytes, thumbBytes;
            using (var sheet = new Bitmap(ow * perRow, oh * rowsOut, PixelFormat.Format32bppArgb))
            {
                using (var g = Graphics.FromImage(sheet))
                {
                    g.Clear(Color.Transparent); g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.CompositingMode = CompositingMode.SourceCopy;
                    for (int i = 0; i < n; i++) g.DrawImage(frames[i], new Rectangle(i % perRow * ow, i / perRow * oh, ow, oh));
                }
                sheetBytes = Png(sheet);
                double t = Math.Min(1.0, 160.0 / Math.Max(ow, oh));
                using (var thumb = new Bitmap(Math.Max(1, (int)(ow * t)), Math.Max(1, (int)(oh * t)), PixelFormat.Format32bppArgb))
                {
                    using (var g = Graphics.FromImage(thumb)) { g.Clear(Color.Transparent); g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(sheet, new Rectangle(0, 0, thumb.Width, thumb.Height), new Rectangle(0, 0, ow, oh), GraphicsUnit.Pixel); }
                    thumbBytes = Png(thumb);
                }
            }
            string id; using (var sha = SHA256.Create()) id = "imp-" + Hex(sha.ComputeHash(sheetBytes)).Substring(0, 10);
            lock (spriteGate)
            {
                Directory.CreateDirectory(importDir);
                // Only the redrawn pixels are kept: nothing else from the file (its name, its metadata) is stored or built into a skin.
                File.WriteAllBytes(Path.Combine(importDir, id + ".png"), sheetBytes);
                File.WriteAllBytes(Path.Combine(importDir, id + "-first.png"), thumbBytes);
                var items = ImportedSprites().Where(x => J.S(x, "id") != id).Select(x => { var c = new Dictionary<string, object>(x); c.Remove("own"); c.Remove("file"); c.Remove("thumbFile"); return (object)c; }).ToList();
                items.Add(J.O("id", id, "name", name, "frameWidth", ow, "frameHeight", oh, "cols", perRow, "rows", rowsOut, "frames", n, "fps", Math.Round(n > 1 ? fps : 0, 2),
                    "turn", J.B(args, "turn"), "motion", "drift", "size", 120, "spin", 0, "credit", "Imported by you.", "added", DateTime.UtcNow.ToString("yyyy-MM-dd")));
                File.WriteAllText(importIndex, J.Text(J.O("format", 1, "items", items.ToArray())), new UTF8Encoding(false));
            }
            return J.O("id", id, "list", SpriteList());
        }
        finally { foreach (var f in frames) f.Dispose(); }
    }

    void SpriteForget(string id)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(id ?? "", "^imp-[0-9a-f]{10}$")) throw new ArgumentException("Only imported sprites can be removed.");
        lock (spriteGate)
        {
            if (!Directory.Exists(importDir)) return;
            var items = ImportedSprites().Where(x => J.S(x, "id") != id).Select(x => { var c = new Dictionary<string, object>(x); c.Remove("own"); c.Remove("file"); c.Remove("thumbFile"); return (object)c; }).ToArray();
            File.WriteAllText(importIndex, J.Text(J.O("format", 1, "items", items)), new UTF8Encoding(false));
            foreach (var f in new[] { id + ".png", id + "-first.png" }) try { File.Delete(Path.Combine(importDir, f)); } catch (Exception) { }
        }
    }

    static bool Starts(byte[] b, params int[] magic)
    {
        if (b.Length < magic.Length) return false;
        for (int i = 0; i < magic.Length; i++) if (b[i] != magic[i]) return false;
        return true;
    }

    static bool Is3D(byte[] b)
    {
        if (Starts(b, 0x67, 0x6C, 0x54, 0x46)) return true; // glb
        var head = Encoding.ASCII.GetString(b, 0, Math.Min(b.Length, 64));
        if (head.StartsWith("Kaydara FBX Binary") || head.StartsWith("; FBX")) return true;
        var text = head.TrimStart('﻿', ' ', '\r', '\n', '\t');
        return text.StartsWith("{") && Encoding.UTF8.GetString(b, 0, Math.Min(b.Length, 4096)).Contains("\"asset\"") && Encoding.UTF8.GetString(b, 0, Math.Min(b.Length, 4096)).Contains("\"version\"");
    }

    const string TooBig = "That animation is too big to import: use fewer frames or make it smaller (for example 512 pixels across).";

    static byte[] Png(Bitmap b) { using (var m = new MemoryStream()) { b.Save(m, ImageFormat.Png); return m.ToArray(); } }

    static void CheckSize(Image img)
    {
        if (img.Width > MaxImportSide || img.Height > MaxImportSide) throw new ArgumentException("That picture is larger than 4096 pixels.");
    }

    static List<Bitmap> SheetFrames(byte[] bytes, int cols, int rows, int count)
    {
        using (var src = LoadImage(bytes))
        {
            CheckSize(src);
            int fw = src.Width / cols, fh = src.Height / rows;
            if (fw < 4 || fh < 4) throw new ArgumentException("Those columns and rows make frames too small. Check how many frames the sheet has across and down.");
            var list = new List<Bitmap>();
            for (int i = 0; i < count; i++)
            {
                var f = new Bitmap(fw, fh, PixelFormat.Format32bppArgb);
                using (var g = Graphics.FromImage(f)) { g.Clear(Color.Transparent); g.CompositingMode = CompositingMode.SourceCopy; g.DrawImage(src, new Rectangle(0, 0, fw, fh), new Rectangle(i % cols * fw, i / cols * fh, fw, fh), GraphicsUnit.Pixel); }
                list.Add(f);
            }
            return list;
        }
    }

    static Image LoadImage(byte[] bytes)
    {
        try { return Image.FromStream(new MemoryStream(bytes), false, true); }
        catch (Exception) { throw new ArgumentException("That picture could not be read. It may be damaged."); }
    }

    static List<Bitmap> GifFrames(byte[] bytes, out double fps)
    {
        using (var gif = LoadImage(bytes))
        {
            CheckSize(gif);
            var dim = new FrameDimension(gif.FrameDimensionsList[0]);
            int count = gif.GetFrameCount(dim);
            if (count > MaxFrames) throw new ArgumentException("That GIF has " + count + " frames: the keyboard takes up to " + MaxFrames + ".");
            if ((long)count * gif.Width * gif.Height > MaxDecodePixels) throw new ArgumentException(TooBig);
            int[] delays = new int[count];
            try
            {
                var item = gif.GetPropertyItem(0x5100); // frame delays, in hundredths of a second
                for (int i = 0; i < count && i * 4 + 3 < item.Value.Length; i++) delays[i] = BitConverter.ToInt32(item.Value, i * 4);
            }
            catch (Exception) { }
            var list = new List<Bitmap>();
            for (int i = 0; i < count; i++)
            {
                gif.SelectActiveFrame(dim, i);
                var f = new Bitmap(gif.Width, gif.Height, PixelFormat.Format32bppArgb);
                using (var g = Graphics.FromImage(f)) { g.Clear(Color.Transparent); g.DrawImage(gif, 0, 0, gif.Width, gif.Height); }
                list.Add(f);
            }
            fps = FpsFrom(delays.Select(d => d <= 1 ? 10.0 : d * 10.0));
            return list;
        }
    }

    static double FpsFrom(IEnumerable<double> delaysMs)
    {
        var d = delaysMs.ToList();
        if (d.Count < 2) return 0;
        return Math.Round(Math.Max(1, Math.Min(30, 1000.0 / Math.Max(1, d.Average()))), 2);
    }

    // ---------- Animated PNG ----------
    // Windows decodes only an animated PNG's first picture, so its frames are put back together here: each frame's data
    // (fdAT) becomes a plain PNG of the frame's size, which Windows can decode, then drawn onto the canvas as its fcTL says.

    static bool Apng(byte[] b)
    {
        int at = 8;
        while (at + 8 <= b.Length)
        {
            int len = BigEndian(b, at); var type = Encoding.ASCII.GetString(b, at + 4, 4);
            if (type == "acTL") return true;
            if (type == "IDAT" || len < 0) return false;
            at += 12 + len;
        }
        return false;
    }

    static int BigEndian(byte[] b, int at) { return b[at] << 24 | b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]; }

    static List<Bitmap> ApngFrames(byte[] b, out double fps)
    {
        byte[] ihdr = null; var shared = new List<byte[]>(); // PLTE, tRNS and colour chunks every frame needs
        var frames = new List<KeyValuePair<byte[], List<byte[]>>>(); // fcTL data, image data parts
        KeyValuePair<byte[], List<byte[]>>? current = null;
        int at = 8;
        while (at + 12 <= b.Length)
        {
            int len = BigEndian(b, at);
            if (len < 0 || at + 12 + len > b.Length) throw new ArgumentException("That animated PNG is damaged.");
            var type = Encoding.ASCII.GetString(b, at + 4, 4);
            var data = new byte[len]; Buffer.BlockCopy(b, at + 8, data, 0, len);
            if (type == "IHDR") ihdr = data;
            else if (type == "PLTE" || type == "tRNS" || type == "gAMA" || type == "sRGB" || type == "cHRM") shared.Add(Chunk(type, data));
            else if (type == "fcTL") { if (current.HasValue) frames.Add(current.Value); current = new KeyValuePair<byte[], List<byte[]>>(data, new List<byte[]>()); }
            else if (type == "IDAT" && current.HasValue) current.Value.Value.Add(data);
            else if (type == "fdAT" && current.HasValue && len > 4) { var d = new byte[len - 4]; Buffer.BlockCopy(data, 4, d, 0, len - 4); current.Value.Value.Add(d); }
            else if (type == "IEND") break;
            at += 12 + len;
            if (frames.Count > MaxFrames) throw new ArgumentException("That animated PNG has more than " + MaxFrames + " frames: the keyboard takes up to " + MaxFrames + ".");
        }
        if (current.HasValue) frames.Add(current.Value);
        if (ihdr == null || ihdr.Length < 13 || frames.Count == 0) throw new ArgumentException("That animated PNG is damaged.");
        int width = BigEndian(ihdr, 0), height = BigEndian(ihdr, 4);
        if (width <= 0 || height <= 0 || width > MaxImportSide || height > MaxImportSide) throw new ArgumentException("That picture is larger than 4096 pixels.");
        if (frames.Count > MaxFrames) throw new ArgumentException("That animated PNG has more than " + MaxFrames + " frames: the keyboard takes up to " + MaxFrames + ".");
        if ((long)frames.Count * width * height > MaxDecodePixels) throw new ArgumentException(TooBig);

        var list = new List<Bitmap>(); var delays = new List<double>();
        using (var canvas = new Bitmap(width, height, PixelFormat.Format32bppArgb))
        {
            using (var g0 = Graphics.FromImage(canvas)) g0.Clear(Color.Transparent);
            foreach (var fr in frames)
            {
                var c = fr.Key; if (c.Length < 26) throw new ArgumentException("That animated PNG is damaged.");
                int fw = BigEndian(c, 4), fh = BigEndian(c, 8), x = BigEndian(c, 12), y = BigEndian(c, 16);
                int num = c[20] << 8 | c[21], den = c[22] << 8 | c[23]; byte dispose = c[24], blend = c[25];
                if (fw <= 0 || fh <= 0 || x < 0 || y < 0 || x + fw > width || y + fh > height) throw new ArgumentException("That animated PNG is damaged.");
                delays.Add(1000.0 * num / (den == 0 ? 100 : den));
                var header = (byte[])ihdr.Clone(); header[0] = (byte)(fw >> 24); header[1] = (byte)(fw >> 16); header[2] = (byte)(fw >> 8); header[3] = (byte)fw;
                header[4] = (byte)(fh >> 24); header[5] = (byte)(fh >> 16); header[6] = (byte)(fh >> 8); header[7] = (byte)fh;
                byte[] png;
                using (var m = new MemoryStream())
                {
                    m.Write(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }, 0, 8);
                    var h = Chunk("IHDR", header); m.Write(h, 0, h.Length);
                    foreach (var s in shared) m.Write(s, 0, s.Length);
                    var all = fr.Value.SelectMany(p => p).ToArray(); var d = Chunk("IDAT", all); m.Write(d, 0, d.Length);
                    var e = Chunk("IEND", new byte[0]); m.Write(e, 0, e.Length);
                    png = m.ToArray();
                }
                Bitmap before = dispose == 2 ? (Bitmap)canvas.Clone() : null;
                using (var part = LoadImage(png))
                using (var g = Graphics.FromImage(canvas))
                {
                    if (blend == 0) { g.SetClip(new Rectangle(x, y, fw, fh)); g.Clear(Color.Transparent); g.ResetClip(); }
                    g.DrawImage(part, new Rectangle(x, y, fw, fh));
                }
                list.Add((Bitmap)canvas.Clone());
                if (dispose == 1) using (var g = Graphics.FromImage(canvas)) { g.SetClip(new Rectangle(x, y, fw, fh)); g.Clear(Color.Transparent); }
                if (before != null) { using (var g = Graphics.FromImage(canvas)) { g.CompositingMode = CompositingMode.SourceCopy; g.DrawImage(before, 0, 0); } before.Dispose(); }
            }
        }
        fps = FpsFrom(delays);
        return list;
    }

    static byte[] Chunk(string type, byte[] data)
    {
        var t = Encoding.ASCII.GetBytes(type); var o = new byte[12 + data.Length];
        o[0] = (byte)(data.Length >> 24); o[1] = (byte)(data.Length >> 16); o[2] = (byte)(data.Length >> 8); o[3] = (byte)data.Length;
        Buffer.BlockCopy(t, 0, o, 4, 4); Buffer.BlockCopy(data, 0, o, 8, data.Length);
        uint crc = Crc32(o, 4, 4 + data.Length);
        o[8 + data.Length] = (byte)(crc >> 24); o[9 + data.Length] = (byte)(crc >> 16); o[10 + data.Length] = (byte)(crc >> 8); o[11 + data.Length] = (byte)crc;
        return o;
    }

    static uint[] crcTable;
    static uint Crc32(byte[] b, int start, int count)
    {
        if (crcTable == null)
        {
            var t = new uint[256];
            for (uint n = 0; n < 256; n++) { uint c = n; for (int k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1; t[n] = c; }
            crcTable = t;
        }
        uint crc = 0xFFFFFFFFu;
        for (int i = start; i < start + count; i++) crc = crcTable[(crc ^ b[i]) & 0xFF] ^ (crc >> 8);
        return crc ^ 0xFFFFFFFFu;
    }

    // ---------- Into a skin ----------

    // One added "sprite" effect becomes one picture layer per copy, and each copy's key rule. Returns the layers; the
    // rules go into the list given.
    static List<Dictionary<string, object>> SpriteLayers(object a, Func<string> id, List<object> rules)
    {
        var sprite = FindSprite(J.S(a, "model"));
        if (sprite == null) throw new ArgumentException("That sprite is no longer here. Choose another.");
        var bytes = File.ReadAllBytes(J.S(sprite, "file"));
        if (bytes.Length > 16 << 20) throw new ArgumentException("That sprite's picture is too large.");
        var image = "data:image/png;base64," + Convert.ToBase64String(bytes);
        int count = (int)Range(a, "count", 1, 12, 3);
        double fw = Math.Max(1, J.N(sprite, "frameWidth")), fh = Math.Max(1, J.N(sprite, "frameHeight"));
        double size = Range(a, "size", 20, 500, J.N(sprite, "size") > 0 ? J.N(sprite, "size") : 120);
        double k = size / Math.Max(fw, fh), w = fw * k, h = fh * k;
        double spin = Range(a, "spin", -360, 360, J.N(sprite, "spin")), pulse = Range(a, "pulse", 0, 1, 0);
        double margin = 1 + pulse * 0.45;
        var motion = J.S(a, "motion"); if (Array.IndexOf(spriteMotions, motion) < 0) motion = J.S(sprite, "motion"); if (Array.IndexOf(spriteMotions, motion) < 0) motion = "drift";
        var reaction = J.S(a, "reaction"); if (Array.IndexOf(spriteReactions, reaction) < 0) reaction = "none";
        double speed = Range(a, "speed", 0, 4, 1), distance = Range(a, "distance", 0, 1600, motion == "wander" ? 900 : motion == "orbit" ? 260 : motion == "float" ? 80 : 420);
        double fps = Range(a, "fps", 0, 30, J.N(sprite, "fps"));
        bool turn = J.Get(a, "turn") is bool ? J.B(a, "turn") : J.B(sprite, "turn");
        int seed = (int)Range(a, "seed", 0, 1000000, 1729);
        var random = new Random(seed);
        var layers = new List<Dictionary<string, object>>();
        for (int i = 0; i < count; i++)
        {
            double qw, qh, sx, sy;
            if (spin != 0) { qw = qh = Math.Sqrt(w * w + h * h) * margin; sx = qw / w; sy = qh / h; }
            else { qw = w * margin; qh = h * margin; sx = sy = margin; }
            double cx = 140 + random.NextDouble() * (1920 - 280), cy = 90 + random.NextDouble() * (550 - 180);
            // An imported sprite's name came from its file name: it stays on this PC and never goes into the skin.
            var l = WeScene.Layer(id(), (J.B(sprite, "own") ? "Sprite" : Clean(J.S(sprite, "name"), "Sprite")) + (count > 1 ? " " + (i + 1) : ""), "image", cx - qw / 2, cy - qh / 2, qw, qh);
            l["image"] = image; l["imageMotion"] = "sprite";
            l["spriteCols"] = (int)Math.Max(1, J.N(sprite, "cols")); l["spriteRows"] = (int)Math.Max(1, J.N(sprite, "rows")); l["spriteFrames"] = (int)Math.Max(1, J.N(sprite, "frames"));
            l["spriteFps"] = Math.Round(fps * (0.9 + random.NextDouble() * 0.2), 2);
            l["spriteSpin"] = Math.Round(spin * (random.NextDouble() < 0.5 && J.Get(a, "spin") == null ? -1 : 1), 1);
            l["spritePulse"] = pulse; l["spritePulseRate"] = Range(a, "pulseRate", 0.05, 6, 1);
            l["spriteScaleX"] = Math.Round(sx, 4); l["spriteScaleY"] = Math.Round(sy, 4);
            var tint = Colour(a, "tint", "#ffffff"); double tintAmount = Range(a, "tintAmount", 0, 1, 0);
            if (tintAmount > 0) { l["spriteTint"] = tint; l["spriteTintAmount"] = tintAmount; }
            l["opacity"] = Range(a, "opacity", 0.05, 1, 1);
            l["seed"] = random.Next(1, 999999);
            if (motion == "wander") l["roamHeight"] = Math.Round(Math.Min(220, Math.Max(40, 275 - qh / 2)), 0);
            if (motion != "none") l["motion"] = J.O("type", motion == "wander" ? "roam" : motion, "speed", Math.Round(speed * (0.85 + random.NextDouble() * 0.3), 2), "distance", distance, "turn", turn);
            else l["motion"] = J.O("type", "none");
            if (reaction == "appear") l["spriteShow"] = Range(a, "show", 0.3, 20, 2.5);
            layers.Add(l);

            var lid = J.S(l, "id");
            Dictionary<string, object> r = null;
            if (reaction == "flee") { r = WeScene.Rule(id(), "flee", "#ffffff", 1, 1.6); r["radius"] = 380; r["distance"] = 300; }
            else if (reaction == "come") { r = WeScene.Rule(id(), "investigate", "#ffffff", 1, 30); r["radius"] = 4000; r["distance"] = 0; r["circle"] = 0; r["delay"] = 0.15; r["stay"] = 6; }
            else if (reaction == "burst") r = WeScene.Rule(id(), "pulse", "#ffffff", 4, 0.6); // the Blueprint swells it 40% and back
            else if (reaction == "appear") { r = WeScene.Rule(id(), "pulse", "#ffffff", 0.01, 0.1); r["spriteCue"] = "appear"; }
            if (r != null) { r["target"] = lid; rules.Add(r); }
        }
        return layers;
    }
}

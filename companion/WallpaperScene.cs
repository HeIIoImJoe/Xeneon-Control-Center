using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

// Wallpaper Engine scenes, read here without Wallpaper Engine: the scene's own files (packed in scene.pkg, or loose in
// its folder, or shared from Wallpaper Engine's assets folder) give its pictures, where each one sits, and the effects
// and particles on it. From that comes:
// - a full-size still of the scene (the crop tool and still skins used its 256 px preview before), and
// - a Skin Studio project (Centerpiece Companion's .cpskin format) of the part chosen for the keyboard: the pictures as
//   layers, and Wallpaper Engine's effects as their nearest keyboard equivalents. CenterpieceNative.cs builds that into a
//   .pak the keyboard runs by itself, so the effects react to key presses where the wallpaper followed the mouse.
// Everything is read only. Nothing is written into Wallpaper Engine's folders.
static class WeScene
{
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    const long MaxPkg = 1L << 30, MaxEntry = 256L << 20;

    // ---------- The scene's files ----------

    public class Files : IDisposable
    {
        readonly string folder, assets, pkg;
        readonly Dictionary<string, long[]> entries = new Dictionary<string, long[]>(StringComparer.OrdinalIgnoreCase); // name -> offset, size
        FileStream stream;

        public Files(string folder, string assets)
        {
            this.folder = folder; this.assets = assets;
            pkg = Path.Combine(folder, "scene.pkg");
            if (!File.Exists(pkg)) { pkg = null; return; }
            stream = new FileStream(pkg, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            if (stream.Length > MaxPkg) throw new InvalidDataException("scene.pkg is too large.");
            var r = new BinaryReader(stream);
            Func<string> str = () => { int n = r.ReadInt32(); if (n < 0 || n > 4096) throw new InvalidDataException("scene.pkg is damaged."); return Encoding.UTF8.GetString(r.ReadBytes(n)); };
            var magic = str();
            if (!magic.StartsWith("PKGV")) throw new InvalidDataException("This is not a Wallpaper Engine package.");
            int count = r.ReadInt32();
            if (count < 0 || count > 100000) throw new InvalidDataException("scene.pkg is damaged.");
            var list = new List<Tuple<string, long, long>>();
            for (int i = 0; i < count; i++) { var name = str(); long off = r.ReadInt32(), size = r.ReadInt32(); list.Add(Tuple.Create(name, off, size)); }
            long data = stream.Position;
            foreach (var e in list)
            {
                if (e.Item2 < 0 || e.Item3 < 0 || data + e.Item2 + e.Item3 > stream.Length) continue;
                entries[Norm(e.Item1)] = new[] { data + e.Item2, e.Item3 };
            }
        }

        public bool Packed { get { return pkg != null; } }
        static string Norm(string n) { return (n ?? "").Replace('\\', '/').TrimStart('/'); }

        public byte[] Get(string name)
        {
            name = Norm(name);
            if (name == "" || name.Contains("..")) return null;
            long[] e;
            if (entries.TryGetValue(name, out e))
            {
                if (e[1] > MaxEntry) return null;
                lock (stream) { stream.Position = e[0]; var b = new byte[e[1]]; int got = 0; while (got < b.Length) { int n = stream.Read(b, got, b.Length - got); if (n <= 0) break; got += n; } return b; }
            }
            foreach (var root in new[] { folder, assets })
            {
                if (root == null) continue;
                var f = Path.GetFullPath(Path.Combine(root, name.Replace('/', Path.DirectorySeparatorChar)));
                if (!f.StartsWith(Path.GetFullPath(root).TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)) continue;
                if (File.Exists(f) && new FileInfo(f).Length <= MaxEntry) return File.ReadAllBytes(f);
            }
            return null;
        }

        public object Json(string name)
        {
            var b = Get(name);
            if (b == null) return null;
            var s = Encoding.UTF8.GetString(b).TrimStart('﻿');
            try { return J.Parse(s); } catch (Exception) { return null; }
        }

        public void Dispose() { if (stream != null) stream.Dispose(); stream = null; }
    }

    // Wallpaper Engine's own assets folder (shared materials and particle pictures), from the project's folder.
    public static string AssetsFor(string projectFolder)
    {
        // <library>\steamapps\workshop\content\431960\<id> or <library>\steamapps\common\wallpaper_engine\projects\<kind>\<id>
        try
        {
            var d = new DirectoryInfo(projectFolder);
            for (var p = d; p != null; p = p.Parent)
                if (p.Name.Equals("steamapps", StringComparison.OrdinalIgnoreCase))
                {
                    var a = Path.Combine(p.FullName, @"common\wallpaper_engine\assets");
                    if (Directory.Exists(a)) return a;
                }
            foreach (var lib in Steam.Libraries(Steam.Path() ?? ""))
            {
                var a = Path.Combine(lib, @"steamapps\common\wallpaper_engine\assets");
                if (Directory.Exists(a)) return a;
            }
        }
        catch (Exception) { }
        return null;
    }

    // ---------- Values ----------

    // A scene value can be plain, or { "value": ..., "user": ... } when the wallpaper lets people change it.
    static object V(object o, string key)
    {
        var d = o as Dictionary<string, object>;
        if (d == null) return null;
        object v;
        if (!d.TryGetValue(key, out v)) return null;
        var inner = v as Dictionary<string, object>;
        if (inner != null && inner.ContainsKey("value")) return inner["value"];
        return v;
    }
    static double Num(object o, string key, double fallback)
    {
        var v = V(o, key);
        if (v == null) return fallback;
        try { var s = v as string; return s != null ? double.Parse(s.Trim().Split(' ')[0], Inv) : Convert.ToDouble(v, Inv); } catch (Exception) { return fallback; }
    }
    static double[] Vec(object o, string key, params double[] fallback)
    {
        var v = V(o, key);
        var s = v as string;
        if (s == null)
        {
            if (v is int || v is decimal || v is double) { var n = Convert.ToDouble(v, Inv); return fallback.Select(x => n).ToArray(); }
            return fallback;
        }
        var parts = s.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        var r = (double[])fallback.Clone();
        for (int i = 0; i < r.Length && i < parts.Length; i++) { double x; if (double.TryParse(parts[i], NumberStyles.Float, Inv, out x) && !double.IsNaN(x) && !double.IsInfinity(x)) r[i] = x; }
        return r;
    }
    static bool Flag(object o, string key, bool fallback) { var v = V(o, key); return v is bool ? (bool)v : fallback; }
    static string Str(object o, string key) { var v = V(o, key); return v as string ?? ""; }

    // ---------- Textures (.tex) ----------

    // Wallpaper Engine's picture container: a header, then mipmaps that are raw RGBA/R8/RG88, DXT1/3/5 blocks, or a whole
    // PNG/JPEG file, each optionally LZ4-packed. Only the largest mipmap is read.
    public static Bitmap Texture(byte[] b)
    {
        if (b == null || b.Length < 64) return null;
        var r = new BinaryReader(new MemoryStream(b));
        Func<string> magic = () => { var m = Encoding.ASCII.GetString(r.ReadBytes(9)); return m.TrimEnd('\0'); };
        if (!magic().StartsWith("TEXV")) return null;
        if (!magic().StartsWith("TEXI")) return null;
        int format = r.ReadInt32(); r.ReadInt32(); // flags
        int texW = r.ReadInt32(), texH = r.ReadInt32(), imgW = r.ReadInt32(), imgH = r.ReadInt32(); r.ReadInt32();
        var cont = magic();
        if (!cont.StartsWith("TEXB")) return null;
        int version; int.TryParse(cont.Substring(4), out version);
        int images = r.ReadInt32();
        int freeImage = -1;
        if (version >= 3) freeImage = r.ReadInt32();
        if (version >= 4 && r.ReadInt32() != 0) return null; // a video texture
        if (images < 1) return null;
        int mips = r.ReadInt32();
        if (mips < 1) return null;
        int w = r.ReadInt32(), h = r.ReadInt32();
        bool lz4 = false; int full = 0;
        if (version >= 2) { lz4 = r.ReadInt32() != 0; full = r.ReadInt32(); }
        int size = r.ReadInt32();
        if (w <= 0 || h <= 0 || w > 16384 || h > 16384 || size < 0 || size > b.Length) return null;
        var data = r.ReadBytes(size);
        if (lz4) { if (full <= 0 || full > 512 << 20) return null; data = Lz4(data, full); if (data == null) return null; }
        if (imgW <= 0 || imgW > w) imgW = w;
        if (imgH <= 0 || imgH > h) imgH = h;
        if (freeImage != -1)
        {
            // A whole picture file (PNG, JPEG...) inside.
            try
            {
                using (var ms = new MemoryStream(data))
                using (var pic = Image.FromStream(ms))
                {
                    int cw = Math.Min(pic.Width, imgW > 0 ? Math.Max(imgW, 1) : pic.Width), ch = Math.Min(pic.Height, imgH > 0 ? Math.Max(imgH, 1) : pic.Height);
                    if (cw < pic.Width / 2 || ch < pic.Height / 2) { cw = pic.Width; ch = pic.Height; }
                    var bmp = new Bitmap(cw, ch, PixelFormat.Format32bppArgb);
                    using (var g = Graphics.FromImage(bmp)) { g.CompositingMode = CompositingMode.SourceCopy; g.DrawImage(pic, new Rectangle(0, 0, pic.Width, pic.Height)); }
                    return bmp;
                }
            }
            catch (Exception) { return null; }
        }
        byte[] bgra;
        switch (format)
        {
            case 0: bgra = Raw(data, w, h, 4); break;
            case 8: bgra = Raw(data, w, h, 2); break;
            case 9: bgra = Raw(data, w, h, 1); break;
            case 7: bgra = Dxt(data, w, h, 1); break;
            case 6: bgra = Dxt(data, w, h, 3); break;
            case 4: bgra = Dxt(data, w, h, 5); break;
            default: return null;
        }
        if (bgra == null) return null;
        var outBmp = new Bitmap(imgW, imgH, PixelFormat.Format32bppArgb);
        var lockd = outBmp.LockBits(new Rectangle(0, 0, imgW, imgH), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        try { for (int y = 0; y < imgH; y++) Marshal.Copy(bgra, y * w * 4, lockd.Scan0 + y * lockd.Stride, imgW * 4); }
        finally { outBmp.UnlockBits(lockd); }
        return outBmp;
    }

    static byte[] Raw(byte[] d, int w, int h, int channels)
    {
        long n = (long)w * h;
        if (d.Length < n * channels) return null;
        var o = new byte[n * 4];
        for (long i = 0; i < n; i++)
        {
            byte R, G, B, A;
            if (channels == 4) { R = d[i * 4]; G = d[i * 4 + 1]; B = d[i * 4 + 2]; A = d[i * 4 + 3]; }
            else if (channels == 2) { R = G = B = d[i * 2]; A = d[i * 2 + 1]; }
            else { R = G = B = d[i]; A = 255; }
            o[i * 4] = B; o[i * 4 + 1] = G; o[i * 4 + 2] = R; o[i * 4 + 3] = A;
        }
        return o;
    }

    static void Rgb565(int c, out int r, out int g, out int b) { r = (c >> 11 & 31) * 255 / 31; g = (c >> 5 & 63) * 255 / 63; b = (c & 31) * 255 / 31; }

    static byte[] Dxt(byte[] d, int w, int h, int kind)
    {
        int bw = (w + 3) / 4, bh = (h + 3) / 4, blockSize = kind == 1 ? 8 : 16;
        if (d.Length < (long)bw * bh * blockSize) return null;
        var o = new byte[(long)w * h * 4];
        var alpha = new byte[16];
        var pal = new int[4, 4];
        for (int by = 0; by < bh; by++)
            for (int bx = 0; bx < bw; bx++)
            {
                int p = (by * bw + bx) * blockSize;
                for (int i = 0; i < 16; i++) alpha[i] = 255;
                if (kind == 3)
                {
                    for (int i = 0; i < 8; i++) { alpha[i * 2] = (byte)((d[p + i] & 15) * 17); alpha[i * 2 + 1] = (byte)((d[p + i] >> 4) * 17); }
                    p += 8;
                }
                else if (kind == 5)
                {
                    int a0 = d[p], a1 = d[p + 1];
                    var av = new int[8]; av[0] = a0; av[1] = a1;
                    if (a0 > a1) for (int i = 1; i < 7; i++) av[i + 1] = ((7 - i) * a0 + i * a1) / 7;
                    else { for (int i = 1; i < 5; i++) av[i + 1] = ((5 - i) * a0 + i * a1) / 5; av[6] = 0; av[7] = 255; }
                    ulong bits = 0;
                    for (int i = 0; i < 6; i++) bits |= (ulong)d[p + 2 + i] << (8 * i);
                    for (int i = 0; i < 16; i++) alpha[i] = (byte)av[(int)(bits >> (3 * i) & 7)];
                    p += 8;
                }
                int c0 = d[p] | d[p + 1] << 8, c1 = d[p + 2] | d[p + 3] << 8;
                int r0, g0, b0, r1, g1, b1;
                Rgb565(c0, out r0, out g0, out b0); Rgb565(c1, out r1, out g1, out b1);
                pal[0, 0] = r0; pal[0, 1] = g0; pal[0, 2] = b0; pal[0, 3] = 255;
                pal[1, 0] = r1; pal[1, 1] = g1; pal[1, 2] = b1; pal[1, 3] = 255;
                if (c0 > c1 || kind != 1)
                {
                    pal[2, 0] = (2 * r0 + r1) / 3; pal[2, 1] = (2 * g0 + g1) / 3; pal[2, 2] = (2 * b0 + b1) / 3; pal[2, 3] = 255;
                    pal[3, 0] = (r0 + 2 * r1) / 3; pal[3, 1] = (g0 + 2 * g1) / 3; pal[3, 2] = (b0 + 2 * b1) / 3; pal[3, 3] = 255;
                }
                else
                {
                    pal[2, 0] = (r0 + r1) / 2; pal[2, 1] = (g0 + g1) / 2; pal[2, 2] = (b0 + b1) / 2; pal[2, 3] = 255;
                    pal[3, 0] = pal[3, 1] = pal[3, 2] = 0; pal[3, 3] = 0;
                }
                uint idx = (uint)(d[p + 4] | d[p + 5] << 8 | d[p + 6] << 16 | d[p + 7] << 24);
                for (int i = 0; i < 16; i++)
                {
                    int x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
                    if (x >= w || y >= h) continue;
                    int c = (int)(idx >> (2 * i) & 3);
                    long q = ((long)y * w + x) * 4;
                    o[q] = (byte)pal[c, 2]; o[q + 1] = (byte)pal[c, 1]; o[q + 2] = (byte)pal[c, 0];
                    o[q + 3] = kind == 1 ? (byte)pal[c, 3] : alpha[i];
                }
            }
        return o;
    }

    // LZ4 block format (no frame header).
    static byte[] Lz4(byte[] src, int size)
    {
        var dst = new byte[size];
        int s = 0, d = 0;
        try
        {
            while (s < src.Length)
            {
                int token = src[s++];
                int lit = token >> 4;
                if (lit == 15) { int x; do { x = src[s++]; lit += x; } while (x == 255); }
                if (d + lit > size || s + lit > src.Length) return null;
                Buffer.BlockCopy(src, s, dst, d, lit); s += lit; d += lit;
                if (s >= src.Length) break;
                int off = src[s] | src[s + 1] << 8; s += 2;
                if (off == 0 || off > d) return null;
                int len = token & 15;
                if (len == 15) { int x; do { x = src[s++]; len += x; } while (x == 255); }
                len += 4;
                if (d + len > size) return null;
                for (int i = 0; i < len; i++) { dst[d] = dst[d - off]; d++; }
            }
        }
        catch (IndexOutOfRangeException) { return null; }
        return d == size ? dst : null;
    }

    // ---------- The scene ----------

    public class Item
    {
        public string Name, Kind;            // Kind: image, solid, particle, effects (a full-screen effect layer), skip
        public Bitmap Picture;               // image: the texture
        public double X, Y, W, H, Rot;       // centre in scene points (y down), size, rotation (radians)
        public double Alpha = 1;
        public double[] Color = { 1, 1, 1 };
        public bool Additive;
        public double Depth;                 // parallax depth
        public List<string> Effects = new List<string>();
        public object Particle;              // particle: its system
        public string Why;                   // skip: why it is left out
    }

    public class Scene : IDisposable
    {
        public double W = 1920, H = 1080;
        public Color Clear = Color.Black;
        public bool Parallax, Shake, Bloom, Audio;
        public double ParallaxAmount = 0.5;
        public List<Item> Items = new List<Item>();
        public void Dispose() { foreach (var i in Items) if (i.Picture != null) i.Picture.Dispose(); Items.Clear(); }
    }

    static string EffectName(string file)
    {
        // effects/waterripple/effect.json, effects/workshop/<id>/shift_hue/effect.json
        var parts = (file ?? "").Replace('\\', '/').Split('/');
        return parts.Length >= 2 ? parts[parts.Length - 2].ToLowerInvariant() : "";
    }

    public static Scene Read(string folder, string sceneFile)
    {
        var scene = new Scene();
        using (var files = new Files(folder, AssetsFor(folder)))
        {
            var root = files.Json(string.IsNullOrEmpty(sceneFile) ? "scene.json" : sceneFile);
            if (root == null) throw new InvalidDataException("This scene's layout (scene.json) could not be read.");
            var general = J.Get(root, "general");
            var ortho = V(general, "orthogonalprojection") as Dictionary<string, object>;
            if (ortho != null && !Flag(ortho, "auto", false)) { scene.W = Math.Max(16, Num(ortho, "width", 1920)); scene.H = Math.Max(16, Num(ortho, "height", 1080)); }
            var cc = Vec(general, "clearcolor", 0, 0, 0);
            scene.Clear = Color.FromArgb(255, B(cc[0]), B(cc[1]), B(cc[2]));
            scene.Parallax = Flag(general, "cameraparallax", false);
            scene.ParallaxAmount = Num(general, "cameraparallaxamount", 0.5);
            scene.Shake = Flag(general, "camerashake", false);
            scene.Bloom = Flag(general, "bloom", false);

            var objects = J.A(root, "objects").OfType<Dictionary<string, object>>().ToList();
            var byId = new Dictionary<string, Dictionary<string, object>>();
            foreach (var o in objects) { var id = Convert.ToString(V(o, "id"), Inv) ?? ""; if (id != "" && !byId.ContainsKey(id)) byId[id] = o; }
            foreach (var o in objects)
            {
                var it = new Item { Name = Str(o, "name"), Kind = "skip" };
                scene.Items.Add(it);
                if (!Flag(o, "visible", true)) { it.Why = "hidden"; continue; }
                // Where it sits: its own origin plus its parents' (a parent's rotation is not followed).
                var origin = Vec(o, "origin", scene.W / 2, scene.H / 2, 0);
                var scale = Vec(o, "scale", 1, 1, 1);
                var parentId = Convert.ToString(V(o, "parent"), Inv) ?? "";
                for (int guard = 0; parentId != "" && guard < 16; guard++)
                {
                    Dictionary<string, object> parent;
                    if (!byId.TryGetValue(parentId, out parent)) break;
                    if (!Flag(parent, "visible", true)) { it.Why = "hidden"; break; }
                    var po = Vec(parent, "origin", 0, 0, 0); var ps = Vec(parent, "scale", 1, 1, 1);
                    origin[0] = po[0] + origin[0] * ps[0]; origin[1] = po[1] + origin[1] * ps[1];
                    scale[0] *= ps[0]; scale[1] *= ps[1];
                    parentId = Convert.ToString(V(parent, "parent"), Inv) ?? "";
                }
                if (it.Why == "hidden") continue;
                // Parts moved or shown by a SceneScript (clocks, launchers, media panels) are left out: without the script
                // they sit wrong or show blank.
                if (o.Values.Any(x => x is Dictionary<string, object> && ((Dictionary<string, object>)x).ContainsKey("script"))) { it.Why = "drawn by a script"; continue; }
                it.X = origin[0]; it.Y = scene.H - origin[1];
                it.Rot = Vec(o, "angles", 0, 0, 0)[2];
                it.Alpha = Clamp(Num(o, "alpha", 1), 0, 1);
                it.Color = Vec(o, "color", 1, 1, 1);
                it.Depth = Vec(o, "parallaxDepth", 1, 1)[0];
                foreach (var e in J.A(o, "effects").OfType<Dictionary<string, object>>())
                    if (Flag(e, "visible", true)) { var n = EffectName(Str(e, "file")); if (n != "") it.Effects.Add(n); }
                if (V(o, "sound") != null) { it.Why = "sound"; scene.Audio = true; continue; }
                if (V(o, "text") != null) { it.Why = "text"; continue; }
                var particle = Str(o, "particle");
                if (particle != "")
                {
                    var sys = files.Json(particle);
                    if (sys == null) { it.Why = "particles not found"; continue; }
                    it.Kind = "particle"; it.Particle = sys;
                    var instance = V(o, "instanceoverride") as Dictionary<string, object>;
                    if (instance != null) ((Dictionary<string, object>)sys)["xccOverride"] = instance;
                    continue;
                }
                var image = Str(o, "image");
                if (image == "") { it.Why = V(o, "model") != null ? "3D model" : "nothing to draw"; continue; }
                var model = files.Json(image);
                if (model == null) { it.Why = "model not found"; continue; }
                var size = Vec(o, "size", 0, 0);
                if (Flag(model, "fullscreen", false) || Flag(model, "passthrough", false) || image.Contains("util/composelayer") || image.Contains("util/fullscreenlayer") || image.Contains("util/projectlayer"))
                { it.Kind = "effects"; it.W = scene.W; it.H = scene.H; it.X = scene.W / 2; it.Y = scene.H / 2; continue; }
                if (Flag(model, "solidlayer", false) || image.Contains("util/solidlayer"))
                { it.Kind = "solid"; it.W = size[0] > 0 ? size[0] : scene.W; it.H = size[1] > 0 ? size[1] : scene.H; it.W *= Math.Abs(scale[0]); it.H *= Math.Abs(scale[1]);
                  // Small solid shapes are nearly always panels of a widget (a clock, a player): only big ones are kept.
                  if (Math.Abs(it.W * it.H) < scene.W * scene.H * 0.2) { it.Kind = "skip"; it.Why = "drawn by a script"; }
                  continue; }
                var material = files.Json(Str(model, "material"));
                var pass = J.A(material, "passes").FirstOrDefault();
                var textures = J.A(pass, "textures");
                var tex = textures.Length > 0 ? textures[0] as string : null;
                if (string.IsNullOrEmpty(tex)) { it.Why = "no picture"; continue; }
                // A picture a custom shader draws over (clocks, audio bars, generated frames) is only a placeholder here.
                var shader = Str(pass, "shader").ToLowerInvariant();
                if (shader != "" && !shader.StartsWith("genericimage")) { it.Why = "drawn by a shader"; continue; }
                if (it.Effects.Any(e => Regex.IsMatch(e, "audio|frame_builder|procedural|clock|bars|noise"))) { it.Why = "drawn by a shader"; continue; }
                var blending = Str(pass, "blending").ToLowerInvariant();
                it.Additive = blending == "additive";
                var pic = Texture(files.Get("materials/" + tex + ".tex"));
                if (pic == null) { it.Why = "picture format not supported"; continue; }
                if (pic.Width <= 8 && pic.Height <= 8 && it.Effects.Count > 0) { pic.Dispose(); it.Why = "drawn by a shader"; continue; }
                it.Picture = pic; it.Kind = "image";
                it.W = (size[0] > 0 ? size[0] : pic.Width) * scale[0];
                it.H = (size[1] > 0 ? size[1] : pic.Height) * scale[1];
                if (Math.Abs(it.W) < 0.5 || Math.Abs(it.H) < 0.5) { it.Kind = "skip"; it.Why = "zero size"; }
                foreach (var e in it.Effects) if (e.Contains("audio")) scene.Audio = true;
            }
        }
        return scene;
    }

    static int B(double v) { return (int)Math.Round(Clamp(v, 0, 1) * 255); }
    static double Clamp(double v, double lo, double hi) { return double.IsNaN(v) ? lo : v < lo ? lo : v > hi ? hi : v; }

    // ---------- Drawing ----------

    // view: scene points -> picture pixels, as x' = (x - vx) * k, y' = (y - vy) * k.
    struct View { public double X, Y, Kx, Ky; public int W, H; }

    static void DrawItem(Graphics g, Item it, View v)
    {
        var state = g.Save();
        g.TranslateTransform((float)((it.X - v.X) * v.Kx), (float)((it.Y - v.Y) * v.Ky));
        if (Math.Abs(it.Rot) > 1e-4) g.RotateTransform((float)(-it.Rot * 180 / Math.PI));
        float w = (float)(it.W * v.Kx), h = (float)(it.H * v.Ky);
        var rect = new RectangleF(-Math.Abs(w) / 2, -Math.Abs(h) / 2, Math.Abs(w), Math.Abs(h));
        if (w < 0 || h < 0) g.ScaleTransform(w < 0 ? -1 : 1, h < 0 ? -1 : 1);
        if (it.Kind == "solid")
        {
            using (var brush = new SolidBrush(Color.FromArgb(B(it.Alpha), B(it.Color[0]), B(it.Color[1]), B(it.Color[2])))) g.FillRectangle(brush, rect);
        }
        else
        {
            var cm = new ColorMatrix(new[] {
                new float[] { (float)Clamp(it.Color[0], 0, 4), 0, 0, 0, 0 }, new float[] { 0, (float)Clamp(it.Color[1], 0, 4), 0, 0, 0 },
                new float[] { 0, 0, (float)Clamp(it.Color[2], 0, 4), 0, 0 }, new float[] { 0, 0, 0, (float)it.Alpha, 0 }, new float[] { 0, 0, 0, 0, 1 } });
            using (var ia = new ImageAttributes())
            {
                ia.SetColorMatrix(cm);
                ia.SetWrapMode(WrapMode.TileFlipXY); // no dark seam at the edges
                var pts = new[] { new PointF(rect.Left, rect.Top), new PointF(rect.Right, rect.Top), new PointF(rect.Left, rect.Bottom) };
                g.DrawImage(it.Picture, pts, new RectangleF(0, 0, it.Picture.Width, it.Picture.Height), GraphicsUnit.Pixel, ia);
            }
        }
        g.Restore(state);
    }

    static Graphics Prepare(Bitmap b)
    {
        var g = Graphics.FromImage(b);
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.SmoothingMode = SmoothingMode.HighQuality;
        g.CompositingQuality = CompositingQuality.HighQuality;
        return g;
    }

    // Additive pictures (glows, light) are added onto what is below instead of covering it.
    static void AddOnto(Bitmap target, Item it, View v)
    {
        using (var tmp = new Bitmap(target.Width, target.Height, PixelFormat.Format32bppArgb))
        {
            using (var g = Prepare(tmp)) DrawItem(g, it, v);
            var r = new Rectangle(0, 0, target.Width, target.Height);
            var a = target.LockBits(r, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
            var b = tmp.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                int n = a.Stride * target.Height;
                var da = new byte[n]; var db = new byte[n];
                Marshal.Copy(a.Scan0, da, 0, n); Marshal.Copy(b.Scan0, db, 0, n);
                for (int i = 0; i < n; i += 4)
                {
                    int al = db[i + 3];
                    if (al == 0) continue;
                    for (int c = 0; c < 3; c++) da[i + c] = (byte)Math.Min(255, da[i + c] + db[i + c] * al / 255);
                    da[i + 3] = (byte)Math.Max(da[i + 3], al);
                }
                Marshal.Copy(da, 0, a.Scan0, n);
            }
            finally { target.UnlockBits(a); tmp.UnlockBits(b); }
        }
    }

    static void Draw(Bitmap target, IEnumerable<Item> items, View v)
    {
        using (var g = Prepare(target))
            foreach (var it in items)
            {
                if (it.Kind != "image" && it.Kind != "solid") continue;
                if (it.Additive) { g.Flush(); AddOnto(target, it, v); }
                else DrawItem(g, it, v);
            }
    }

    // The whole scene as one still picture, at most maxWidth wide (its moving parts left out).
    public static Bitmap Still(Scene s, int maxWidth)
    {
        double k = Math.Min(1, maxWidth / s.W);
        int w = Math.Max(16, (int)Math.Round(s.W * k)), h = Math.Max(16, (int)Math.Round(s.H * k));
        var b = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(b)) g.Clear(s.Clear);
        Draw(b, s.Items, new View { X = 0, Y = 0, Kx = k, Ky = k, W = w, H = h });
        return b;
    }

    // ---------- The keyboard skin (Skin Studio project) ----------

    public class Report
    {
        public List<string> Kept = new List<string>(), Changed = new List<string>(), Dropped = new List<string>();
        public object View() { return J.O("kept", Kept.Distinct().ToArray(), "changed", Changed.Distinct().ToArray(), "dropped", Dropped.Distinct().ToArray()); }
    }

    // Wallpaper Engine effects with a keyboard equivalent. Picture motion: water (ripples, waves, flow), heat (a shimmer),
    // swim (a sway). Everything else is said in the report as not carried over.
    static readonly Dictionary<string, string> Motion = new Dictionary<string, string> {
        { "waterripple", "water" }, { "waterwaves", "water" }, { "waterflow", "water" }, { "reflection", "water" },
        { "foliagesway", "swim" }, { "shake", "heat" }, { "shimmer", "heat" }, { "twirl", "swim" }, { "depthparallax", "heat" } };
    static readonly Dictionary<string, string> EffectWords = new Dictionary<string, string> {
        { "waterripple", "Water ripples" }, { "waterwaves", "Water waves" }, { "waterflow", "Flowing water" }, { "reflection", "Water reflection" },
        { "foliagesway", "Swaying leaves" }, { "shake", "Shaking" }, { "shimmer", "Shimmer" }, { "twirl", "Twirl" }, { "pulse", "Pulsing light" },
        { "spin", "Spinning" }, { "clouds", "Moving clouds" }, { "cloudmotion", "Moving clouds" }, { "scroll", "Scrolling" }, { "cursorripple", "Ripples that follow the mouse" },
        { "godrays", "God rays" }, { "shine", "Shine" }, { "blur", "Blur" }, { "blurprecise", "Blur" }, { "vhs", "VHS look" }, { "filmgrain", "Film grain" },
        { "tint", "Colour tint" }, { "opacity", "Opacity mask" }, { "localcontrast", "Local contrast" }, { "chromaticaberration", "Colour fringes" },
        { "motionblur", "Motion blur" }, { "transform", "Transform" }, { "blend", "Blend" }, { "iris", "Iris" }, { "depthparallax", "Depth parallax" } };
    static string Words(string e) { string w; return EffectWords.TryGetValue(e, out w) ? w : Cap(e.Replace('_', ' ').Trim()); }
    static string ParticleWords(string t) { return t == "snow" ? "Snow" : t == "rain" ? "Rain" : t == "fireflies" ? "Fireflies" : t == "stars" ? "Twinkling stars" : "Rising sparks"; }

    // crop: the keyboard's part of the scene, as fractions { x, y, w, h } of the whole picture.
    public static Dictionary<string, object> Project(Scene s, string title, double rx, double ry, double rw, double rh, Report report)
    {
        var v = new View { X = rx * s.W, Y = ry * s.H, Kx = 1920 / (rw * s.W), Ky = 550 / (rh * s.H), W = 1920, H = 550 };
        var layers = new List<object>();
        var rules = new List<object>();
        int seed = 1729;
        Func<string> id = () => "we-" + (layers.Count + rules.Count + 1).ToString(Inv) + "-" + Guid.NewGuid().ToString("N").Substring(0, 8);

        // Pictures are grouped: a run with no effect of its own becomes one layer; a picture with an effect, or one that
        // adds light, keeps a layer of its own so the effect moves only it.
        var groups = new List<List<Item>>();
        List<Item> run = null;
        string sceneMotion = null; // a full-screen water/heat effect moves every picture under it
        bool cursorRipple = false;
        foreach (var it in s.Items)
        {
            if (it.Kind == "skip" && it.Why != "text" && it.Why != "picture format not supported") { if (it.Why == "drawn by a shader" || it.Why == "drawn by a script") report.Dropped.Add("Widgets drawn by scripts or shaders (clocks, players, music bars)"); else if (it.Why == "sound") report.Dropped.Add("Sound"); continue; }
            foreach (var e in it.Effects)
            {
                if (e == "cursorripple") cursorRipple = true;
                else if (Motion.ContainsKey(e) || e == "pulse" || e == "spin" || e == "clouds" || e == "cloudmotion" || e == "scroll") report.Kept.Add(Words(e));
                else report.Dropped.Add(Words(e));
            }
            if (it.Kind == "effects") { var m = it.Effects.Select(e => { string x; return Motion.TryGetValue(e, out x) ? x : null; }).FirstOrDefault(x => x != null); if (m != null) sceneMotion = m; continue; }
            if (it.Kind == "skip") { report.Dropped.Add(it.Why == "text" ? "Text and clocks" : "A picture in a format not read here"); continue; }
            if (it.Kind != "image" && it.Kind != "solid") continue;
            bool own = it.Additive || it.Effects.Any(e => Motion.ContainsKey(e) || e == "pulse" || e == "spin" || e == "clouds" || e == "cloudmotion" || e == "scroll") || s.Parallax && Math.Abs(it.Depth) > 0.05;
            if (own) { groups.Add(new List<Item> { it }); run = null; }
            else { if (run == null) { run = new List<Item>(); groups.Add(run); } run.Add(it); }
        }
        if (s.Bloom) report.Dropped.Add("Bloom glow");
        if (s.Shake) report.Dropped.Add("Camera shake");
        if (s.Audio) report.Dropped.Add("Music-reactive parts");

        // Layers that leave the keyboard's view are dropped; images are trimmed to what shows.
        long budget = 11L << 20, used = 0; // Skin Studio's limit is 12 MB of pictures per skin
        bool first = true;
        var imageLayers = new List<Dictionary<string, object>>();
        for (int gi = 0; gi < groups.Count; gi++)
        {
            var g = groups[gi];
            using (var canvas = new Bitmap(1920, 550, PixelFormat.Format32bppArgb))
            {
                if (first) using (var gr = Graphics.FromImage(canvas)) gr.Clear(s.Clear);
                Draw(canvas, g, v);
                var box = first ? new Rectangle(0, 0, 1920, 550) : Bounds(canvas);
                if (box.Width < 2 || box.Height < 2) continue;
                var lead = g[0];
                string motion = null;
                foreach (var e in lead.Effects) { string m; if (Motion.TryGetValue(e, out m)) { motion = m; break; } }
                if (motion == null && sceneMotion != null) motion = sceneMotion;
                bool opaque = first || Opaque(canvas, box);
                byte[] bytes;
                using (var part = canvas.Clone(box, PixelFormat.Format32bppArgb)) bytes = Encode(part, opaque);
                if (used + bytes.Length > budget)
                {
                    // Over the picture budget: this part is left out rather than the skin failing to build.
                    report.Dropped.Add("Some small parts (the skin's picture budget was full)");
                    continue;
                }
                used += bytes.Length;
                var layer = Layer(id(), first ? "Scene" : (lead.Name != "" ? lead.Name : "Picture") + (g.Count > 1 ? " and " + (g.Count - 1) + " more" : ""), "image",
                    box.X, box.Y, box.Width, box.Height);
                layer["image"] = "data:image/" + (opaque ? "jpeg" : "png") + ";base64," + Convert.ToBase64String(bytes);
                if (g.Count == 1 && lead.Additive) layer["blend"] = "lighter";
                if (motion != null) { layer["imageMotion"] = motion; layer["imageMotionStart"] = 0; }
                if (lead.Effects.Contains("pulse")) layer["keyframes"] = Pulse();
                if (lead.Effects.Contains("spin")) layer["keyframes"] = Spin();
                if (lead.Effects.Contains("clouds") || lead.Effects.Contains("cloudmotion") || lead.Effects.Contains("scroll"))
                    layer["motion"] = J.O("type", "drift", "speed", 0.3, "distance", 40, "turn", false);
                layer["xccDepth"] = lead.Depth;
                layers.Add(layer);
                imageLayers.Add(layer);
                first = false;
            }
        }
        if (layers.Count == 0) throw new InvalidOperationException("Nothing of this scene shows in the part chosen for the keyboard.");

        // Particles: the nearest keyboard particle layer each, or key-press sparks where they followed the mouse.
        int ambient = 0;
        foreach (var it in s.Items.Where(x => x.Kind == "particle"))
        {
            var p = Particles(it, s, v, ref seed);
            if (p == null) continue;
            if (J.B(p, "pointer"))
            {
                rules.Add(Rule(id(), "sparkle", J.S(p, "color"), 1.2, 1.1));
                rules.Add(Rule(id(), "burst", J.S(p, "color"), 0.8, 0.8));
                report.Changed.Add("Particles that followed the mouse now spark where you press a key");
                continue;
            }
            if (ambient >= 4) { report.Dropped.Add("Extra particle systems (four kept)"); continue; }
            var layer = Layer(id(), it.Name != "" ? it.Name : "Particles", J.S(p, "type"), J.N(p, "x"), J.N(p, "y"), J.N(p, "w"), J.N(p, "h"));
            layer["color"] = J.S(p, "color"); layer["color2"] = J.S(p, "color2");
            layer["density"] = (int)J.N(p, "density"); layer["size"] = J.N(p, "size"); layer["speed"] = J.N(p, "speed");
            layer["seed"] = seed++;
            layer["blend"] = "lighter";
            layers.Add(layer);
            ambient++;
            report.Changed.Add(ParticleWords(J.S(p, "type")) + " (drawn by the keyboard, close to the original)");
        }

        // The mouse becomes the keys: ripples where the wallpaper rippled under the cursor, and the layers shift away from
        // a press the way they moved with the mouse (parallax), easing back.
        if (cursorRipple) { rules.Add(Rule(id(), "ripple", "#bfefff", 1.2, 1.6)); report.Changed.Add("Ripples that followed the mouse now ripple from each key you press"); }
        if (s.Parallax)
        {
            int moved = 0;
            foreach (var l in imageLayers)
            {
                var depth = Math.Abs(Convert.ToDouble(l["xccDepth"], Inv));
                if (depth < 0.05 || moved >= 8) continue;
                var r = Rule(id(), "flee", "#ffffff", 1, 1.4);
                r["target"] = l["id"]; r["radius"] = 1000.0; r["distance"] = Math.Round(Clamp(depth * s.ParallaxAmount * 40, 6, 90), 1);
                rules.Add(r); moved++;
            }
            if (moved > 0) report.Changed.Add("Mouse parallax now nudges the layers away from each key press");
        }
        foreach (var l in imageLayers) l.Remove("xccDepth");
        if (layers.Count > 40) layers.RemoveRange(40, layers.Count - 40);

        var bg = string.Format("#{0:x2}{1:x2}{2:x2}", s.Clear.R, s.Clear.G, s.Clear.B);
        return J.O("format", "centerpiece-skin-studio", "version", 1, "id", "we-" + Guid.NewGuid().ToString("N").Substring(0, 12),
            "name", title.Length > 110 ? title.Substring(0, 110) : title, "description", "Made from a Wallpaper Engine scene by Xeneon Control Center.",
            "canvas", J.O("width", 1920, "height", 550, "background", bg), "duration", 12, "fps", 30, "engineTarget", "4.27",
            "layers", layers.ToArray(), "rules", rules.ToArray());
    }

    static string Cap(string s) { return s == "" ? s : char.ToUpperInvariant(s[0]) + s.Substring(1); }

    static object[] Pulse()
    {
        return new object[] {
            J.O("id", "p0", "time", 0, "property", "opacity", "value", 1, "easing", "smooth"),
            J.O("id", "p1", "time", 3, "property", "opacity", "value", 0.55, "easing", "smooth"),
            J.O("id", "p2", "time", 6, "property", "opacity", "value", 1, "easing", "smooth"),
            J.O("id", "p3", "time", 9, "property", "opacity", "value", 0.55, "easing", "smooth"),
            J.O("id", "p4", "time", 12, "property", "opacity", "value", 1, "easing", "smooth") };
    }
    static object[] Spin()
    {
        return new object[] { J.O("id", "s0", "time", 0, "property", "rotation", "value", 0, "easing", "linear"), J.O("id", "s1", "time", 12, "property", "rotation", "value", 360, "easing", "linear") };
    }

    public static Dictionary<string, object> Layer(string id, string name, string type, double x, double y, double w, double h)
    {
        return J.O("id", id, "name", name.Length > 110 ? name.Substring(0, 110) : name, "type", type,
            "x", Math.Round(x, 2), "y", Math.Round(y, 2), "width", Math.Round(Math.Max(1, w), 2), "height", Math.Round(Math.Max(1, h), 2),
            "rotation", 0, "opacity", 1, "visible", true, "locked", false, "blend", "source-over", "color", "#45d4e8", "color2", "#a787ff",
            "speed", 1, "density", 40, "size", 24, "reactivity", 1, "text", "", "fontSize", 72, "font", "sans", "textAlign", "center",
            "textVertical", "center", "fontWeight", "600", "image", "", "seed", 1729, "keyframes", new object[0]);
    }

    public static Dictionary<string, object> Rule(string id, string effect, string color, double strength, double duration)
    {
        return J.O("id", id, "trigger", "keyDown", "key", "any", "target", "all", "effect", effect, "color", color, "strength", strength, "duration", duration);
    }

    static Rectangle Bounds(Bitmap b)
    {
        var r = new Rectangle(0, 0, b.Width, b.Height);
        var d = b.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        int minX = b.Width, minY = b.Height, maxX = -1, maxY = -1;
        try
        {
            var row = new byte[d.Stride];
            for (int y = 0; y < b.Height; y++)
            {
                Marshal.Copy(d.Scan0 + y * d.Stride, row, 0, d.Stride);
                for (int x = 0; x < b.Width; x++)
                    if (row[x * 4 + 3] > 4) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
            }
        }
        finally { b.UnlockBits(d); }
        if (maxX < 0) return Rectangle.Empty;
        // A little room around it so water and sway motion have pixels to move into.
        minX = Math.Max(0, minX - 4); minY = Math.Max(0, minY - 4); maxX = Math.Min(b.Width - 1, maxX + 4); maxY = Math.Min(b.Height - 1, maxY + 4);
        return Rectangle.FromLTRB(minX, minY, maxX + 1, maxY + 1);
    }

    static bool Opaque(Bitmap b, Rectangle box)
    {
        var d = b.LockBits(box, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            var row = new byte[box.Width * 4];
            for (int y = 0; y < box.Height; y += 2)
            {
                Marshal.Copy(d.Scan0 + y * d.Stride, row, 0, row.Length);
                for (int x = 0; x < box.Width; x += 2) if (row[x * 4 + 3] < 250) return false;
            }
        }
        finally { b.UnlockBits(d); }
        return true;
    }

    static byte[] Encode(Bitmap b, bool jpeg)
    {
        using (var ms = new MemoryStream())
        {
            if (jpeg)
            {
                var codec = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
                using (var p = new EncoderParameters(1))
                {
                    p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 90L);
                    using (var flat = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb))
                    {
                        using (var g = Graphics.FromImage(flat)) { g.Clear(Color.Black); g.DrawImage(b, 0, 0, b.Width, b.Height); }
                        flat.Save(ms, codec, p);
                    }
                }
            }
            else b.Save(ms, ImageFormat.Png);
            return ms.ToArray();
        }
    }

    // A particle system read for the keyboard: which kind it looks like, where it is, its colour, size, count and speed.
    static Dictionary<string, object> Particles(Item it, Scene s, View v, ref int seed)
    {
        var sys = it.Particle;
        bool pointer = J.A(sys, "controlpoint").Any(c => Flag(c, "locktopointer", false));
        var inits = J.A(sys, "initializer");
        var ops = J.A(sys, "operator");
        var emit = J.A(sys, "emitter").FirstOrDefault();
        Func<string, object> init = n => inits.FirstOrDefault(i => Str(i, "name") == n);
        // Colour: colorrandom (0-255 per channel), else white.
        double[] cmin = { 255, 255, 255 }, cmax = { 255, 255, 255 };
        var cr = init("colorrandom");
        if (cr != null) { cmin = Vec(cr, "min", 255, 255, 255); cmax = Vec(cr, "max", 255, 255, 255); }
        var c1 = Vec(V(sys, "xccOverride"), "colorn", -1, -1, -1);
        Func<double[], string> hex = c => string.Format("#{0:x2}{1:x2}{2:x2}", (int)Clamp(c[0], 0, 255), (int)Clamp(c[1], 0, 255), (int)Clamp(c[2], 0, 255));
        string color = c1[0] >= 0 ? hex(new[] { c1[0] * 255, c1[1] * 255, c1[2] * 255 }) : hex(new[] { (cmin[0] + cmax[0]) / 2, (cmin[1] + cmax[1]) / 2, (cmin[2] + cmax[2]) / 2 });
        string color2 = hex(cmax);
        if (pointer) return J.O("pointer", true, "color", color);
        var vr = init("velocityrandom");
        var vmin = vr != null ? Vec(vr, "min", 0, 0, 0) : new double[] { 0, 0, 0 };
        var vmax = vr != null ? Vec(vr, "max", 0, 0, 0) : new double[] { 0, 0, 0 };
        var gravity = new double[] { 0, 0, 0 };
        bool oscillate = false;
        foreach (var o in ops)
        {
            var n = Str(o, "name");
            if (n == "movement") gravity = Vec(o, "gravity", 0, 0, 0);
            if (n.StartsWith("oscillate")) oscillate = true;
        }
        double vy = (vmin[1] + vmax[1]) / 2 + gravity[1] * 0.5, vx = (vmin[0] + vmax[0]) / 2;
        double speed = Math.Sqrt(vx * vx + vy * vy);
        var sr = init("sizerandom");
        double size = sr != null ? (Num(sr, "min", 4) + Num(sr, "max", 12)) / 2 : 8;
        size *= v.Kx;
        double count = Num(sys, "maxcount", 60);
        var rate = Num(emit, "rate", 20);
        string type;
        if (vy < -350 || speed > 500 && vy < 0) type = "rain";
        else if (vy < -8) type = "snow";
        else if (vy > 8) type = "particles";
        else if (oscillate) type = "fireflies";
        else type = speed < 3 ? "stars" : "fireflies";
        // Where it is: the emitter's box (origin + distance) when it has one, else the whole keyboard.
        double x = 0, y = 0, w = 1920, h = 550;
        var eo = Vec(emit, "origin", 0, 0, 0);
        var dmax = Vec(emit, "distancemax", 0, 0, 0);
        if (Str(emit, "name") == "boxrandom" && dmax[0] > 0 && dmax[1] > 0 && type != "rain" && type != "snow")
        {
            double cx = it.X + eo[0], cy = it.Y - eo[1];
            x = (cx - dmax[0] - v.X) * v.Kx; y = (cy - dmax[1] - v.Y) * v.Ky; w = dmax[0] * 2 * v.Kx; h = dmax[1] * 2 * v.Ky;
            var clip = Rectangle.Intersect(new Rectangle((int)x, (int)y, (int)Math.Max(1, w), (int)Math.Max(1, h)), new Rectangle(0, 0, 1920, 550));
            if (clip.Width < 8 || clip.Height < 8) return null;
            x = clip.X; y = clip.Y; w = clip.Width; h = clip.Height;
        }
        double area = w * h / (1920.0 * 550);
        // Wallpaper Engine draws thousands; the keyboard looks right (and stays smooth) with far fewer.
        int density = (int)Math.Round(Clamp(Math.Min(count, rate * 4) * area * 0.2, 10, type == "rain" ? 120 : type == "snow" ? 90 : type == "particles" ? 60 : 40));
        double sp = type == "stars" ? 0.6 : type == "rain" ? Clamp(speed / 300, 0.6, 2.5) : Clamp(speed / 60, 0.3, 2.5);
        return J.O("type", type, "color", color, "color2", color2, "size", Math.Round(Clamp(size * 0.5, type == "rain" ? 10 : 1.5, type == "rain" ? 50 : type == "snow" ? 12 : 7), 1),
            "density", density, "speed", Math.Round(sp, 2), "x", Math.Round(x, 1), "y", Math.Round(y, 1), "w", Math.Round(w, 1), "h", Math.Round(h, 1));
    }
}

partial class WallpaperService
{
    readonly HashSet<string> sceneFailed = new HashSet<string>();
    readonly object sceneGate = new object();

    // The whole scene drawn from its own pictures, full size (kept in the cache; made once per version of the wallpaper).
    string SceneStill(Paper p)
    {
        if (!p.Layered) return null;
        var file = CopyFile(p, "scene", ".jpg");
        if (File.Exists(file)) return file;
        lock (sceneGate)
        {
            if (File.Exists(file)) return file;
            if (sceneFailed.Contains(file)) return null;
            try
            {
                Directory.CreateDirectory(cache);
                using (var s = WeScene.Read(p.Folder, p.SceneFile))
                using (var b = WeScene.Still(s, 3840))
                using (var flat = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb))
                {
                    if (!s.Items.Any(i => i.Kind == "image" || i.Kind == "solid")) throw new InvalidDataException("no pictures");
                    using (var g = Graphics.FromImage(flat)) g.DrawImage(b, 0, 0, b.Width, b.Height);
                    SaveJpeg(flat, file + ".part", 92);
                }
                File.Move(file + ".part", file);
                return file;
            }
            catch (Exception e)
            {
                sceneFailed.Add(file);
                try { File.Delete(file + ".part"); } catch (Exception) { }
                Log.Write("wallpapers: a scene could not be drawn: " + e.GetType().Name + " " + e.Message);
                return null;
            }
        }
    }

    // The keyboard's part of a scene as a Skin Studio project, for an interactive skin (CenterpieceNative.cs).
    public Dictionary<string, object> SceneProject(string id, object rect, WeScene.Report report, out string name)
    {
        var p = Find(id);
        if (p == null) throw new ArgumentException("That wallpaper is gone.");
        if (!p.Layered) throw new ArgumentException("Only Wallpaper Engine scenes can become interactive skins. Videos make moving skins, pictures still ones.");
        Func<string, double> f = k => Math.Max(0, Math.Min(1, J.N(rect, k)));
        double rx = f("x"), ry = f("y"), rw = f("w"), rh = f("h");
        if (rw < 0.02 || rh < 0.02 || rx + rw > 1.0001 || ry + rh > 1.0001) throw new ArgumentException("Choose the part of the wallpaper for the keyboard first.");
        name = p.Title;
        using (var s = WeScene.Read(p.Folder, p.SceneFile))
            return WeScene.Project(s, p.Title, rx, ry, rw, rh, report);
    }
}

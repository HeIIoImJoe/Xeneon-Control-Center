using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

// ---------- The photo slideshow screensaver's pictures (widget\scripts\screensavers.js) ----------
// One folder on this PC, chosen with Windows' own folder picker, is the only place pictures come from (with its
// sub-folders). Only picture files are listed and served, by an id that is a hash of the path, so a screen never names a
// file or a folder. The folder itself is kept in data\photos.json, beside the layout but never in it: it is not in
// config.json, so it never goes into a layout pack, and Diagnostics masks it like the other private words.
class PhotoService : Service
{
    public static PhotoService Instance;
    static readonly string file = Path.Combine(Store.Dir, "photos.json");
    static readonly HashSet<string> types = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp" };
    const long MaxFile = 60L * 1024 * 1024; // camera files can be large; anything bigger is skipped
    const int MaxPhotos = 5000;
    const int MaxSide = 2560; // pictures are shrunk to the panel's size before they are sent

    readonly object gate = new object();
    string root;                          // the chosen folder, or null
    Dictionary<string, string> paths = new Dictionary<string, string>(); // id -> full path, all inside root
    string[] ids = new string[0];
    DateTime scannedAt = DateTime.MinValue;
    volatile bool scanning, picking, again;
    string error, note;

    public PhotoService() : base("photos", 30000)
    {
        Instance = this;
        try { if (File.Exists(file)) root = Clean(J.S(J.Parse(File.ReadAllText(file)), "folder"), false); } catch (Exception) { }
    }

    // Only whether a folder is chosen, its last name (shown in the editor on this PC) and how many pictures it has.
    protected override object Read()
    {
        Scan(false);
        lock (gate)
        {
            var o = J.O("set", root != null, "name", root == null ? "" : Path.GetFileName(root), "count", ids.Length, "scanning", scanning, "picking", picking);
            // Only when there is one: Diagnostics counts any "error" key as an error.
            if (error != null) o["error"] = error;
            if (note != null) o["note"] = note;
            return o;
        }
    }

    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "pick": Pick(); return null;
            case "clear":
                lock (gate) { root = null; paths = new Dictionary<string, string>(); ids = new string[0]; error = null; }
                try { File.Delete(file); } catch (Exception) { }
                Log.Write("photos: folder cleared");
                Changes.Bump();
                return null;
            case "rescan": Scan(true); return null;
            // The ids, in folder order; the screen shuffles them.
            case "list": Scan(false); lock (gate) return J.O("ids", ids.Cast<object>().ToArray());
        }
        return base.Do(action, args);
    }

    // A folder path as kept: rooted, existing, full, without a trailing backslash. Anything else is no folder.
    static string Clean(string path, bool there = true)
    {
        path = (path ?? "").Trim().Trim('"');
        if (path == "" || !Path.IsPathRooted(path)) return null;
        try { path = Path.GetFullPath(path).TrimEnd('\\'); } catch (Exception) { return null; }
        return !there || Directory.Exists(path) ? path : null;
    }

    void Pick()
    {
        if (picking) { lock (gate) note = "The window to choose a folder is already open on your PC."; Changes.Bump(); return; }
        picking = true;
        lock (gate) { note = null; error = null; }
        Changes.Bump();
        var t = new Thread(() =>
        {
            try
            {
                var screen = Screens.Main();
                using (var owner = new System.Windows.Forms.Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = System.Windows.Forms.FormBorderStyle.None,
                    Opacity = 0, Width = 1, Height = 1, StartPosition = System.Windows.Forms.FormStartPosition.Manual,
                    Location = new Point(screen.X + screen.Width / 2, screen.Y + screen.Height / 2) })
                using (var d = new System.Windows.Forms.FolderBrowserDialog { Description = "Choose a folder of photos for the screensaver (its sub-folders are included)", ShowNewFolderButton = false })
                {
                    owner.Show(); owner.Activate();
                    if (d.ShowDialog(owner) == System.Windows.Forms.DialogResult.OK)
                    {
                        var path = Clean(d.SelectedPath);
                        if (path == null) throw new ArgumentException("That folder was not found on this PC.");
                        File.WriteAllText(file, J.Text(J.O("folder", path)));
                        lock (gate) { root = path; paths = new Dictionary<string, string>(); ids = new string[0]; }
                        Log.Write("photos: folder chosen");
                        Scan(true);
                    }
                }
            }
            catch (Exception e) { lock (gate) error = e.Message; }
            finally { picking = false; Changes.Bump(); }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
    }

    // Looks through the folder at most every ten minutes, or straight away when asked. Links and junctions inside it are
    // not followed, so nothing outside the folder is ever listed.
    void Scan(bool now)
    {
        string from;
        bool none;
        lock (gate) { from = root; none = ids.Length == 0; }
        if (from == null || !now && (DateTime.UtcNow - scannedAt).TotalMinutes < (none ? 0.5 : 10)) return;
        // A scan already running is asked to look again when it ends (it may be of a folder no longer chosen).
        lock (gate)
        {
            if (scanning) { if (now) again = true; return; }
            scanning = true;
            again = false;
        }
        new Thread(() =>
        {
            try
            {
                var found = new Dictionary<string, string>();
                var order = new List<string>();
                var pending = new Stack<string>(); pending.Push(from);
                while (pending.Count > 0 && order.Count < MaxPhotos)
                {
                    var folder = pending.Pop();
                    try
                    {
                        foreach (var sub in Directory.GetDirectories(folder).OrderByDescending(x => x, StringComparer.OrdinalIgnoreCase))
                            if ((File.GetAttributes(sub) & (FileAttributes.ReparsePoint | FileAttributes.Hidden | FileAttributes.System)) == 0) pending.Push(sub);
                    }
                    catch (Exception) { }
                    string[] files;
                    try { files = Directory.GetFiles(folder); } catch (Exception) { continue; }
                    foreach (var f in files.OrderBy(x => x, StringComparer.OrdinalIgnoreCase))
                    {
                        if (!types.Contains(Path.GetExtension(f)) || !Inside(f, from)) continue;
                        try
                        {
                            var info = new FileInfo(f);
                            if (info.Length == 0 || info.Length > MaxFile || (info.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Hidden | FileAttributes.System)) != 0) continue;
                        }
                        catch (Exception) { continue; }
                        var id = Id(f);
                        if (found.ContainsKey(id)) continue;
                        found[id] = f;
                        order.Add(id);
                        if (order.Count >= MaxPhotos) break;
                    }
                }
                lock (gate)
                {
                    if (root != from) { again = true; return; } // the folder changed while this looked: look at the new one
                    paths = found; ids = order.ToArray(); error = null;
                }
                scannedAt = DateTime.UtcNow;
            }
            catch (Exception e) { lock (gate) error = e.Message; scannedAt = DateTime.UtcNow; }
            finally { scanning = false; Changes.Bump(); if (again) Scan(true); }
        }) { IsBackground = true, Name = "photos scan" }.Start();
    }

    static string Id(string path)
    {
        using (var sha = SHA256.Create())
            return "p" + string.Concat(sha.ComputeHash(Encoding.UTF8.GetBytes(path.ToLowerInvariant())).Take(10).Select(b => b.ToString("x2")));
    }

    // True for a file whose full path is inside the folder (not the folder's neighbour "Photos2" for "Photos").
    static bool Inside(string path, string folder)
    {
        try { return Path.GetFullPath(path).StartsWith(folder + "\\", StringComparison.OrdinalIgnoreCase); }
        catch (Exception) { return false; }
    }

    // The file behind an id, checked again against the folder as it is now.
    string Find(string id)
    {
        lock (gate)
        {
            string path;
            if (root == null || string.IsNullOrEmpty(id) || !paths.TryGetValue(id, out path)) return null;
            return Inside(path, root) && types.Contains(Path.GetExtension(path)) && File.Exists(path) ? path : null;
        }
    }

    // A few shrunk pictures are kept, so the slideshow's next picture and the editor's preview cost nothing twice.
    static readonly LinkedList<KeyValuePair<string, byte[]>> recent = new LinkedList<KeyValuePair<string, byte[]>>();

    // GET /media/photo?id=<id>&w=<width> with the X-Key header: one picture, as a JPEG no wider or taller than asked.
    public static void Serve(HttpListenerContext c)
    {
        var h = c.Response.Headers;
        h["Access-Control-Allow-Origin"] = "*";
        h["Access-Control-Allow-Headers"] = "X-Key";
        h["Access-Control-Allow-Private-Network"] = "true";
        if (c.Request.HttpMethod == "OPTIONS") { c.Response.StatusCode = 204; return; }
        if (c.Request.Headers["X-Key"] != Store.Token) { c.Response.StatusCode = 401; return; }
        var me = Instance;
        var path = me == null ? null : me.Find(c.Request.QueryString["id"]);
        if (path == null) { c.Response.StatusCode = 404; return; }
        int side;
        if (!int.TryParse(c.Request.QueryString["w"], out side)) side = MaxSide;
        side = Math.Max(160, Math.Min(MaxSide, side));
        string key;
        try { key = path + "|" + File.GetLastWriteTimeUtc(path).Ticks + "|" + side; }
        catch (Exception) { c.Response.StatusCode = 404; return; } // removed just now
        byte[] bytes = null;
        string type = "image/jpeg";
        // WebP is one Windows' picture library cannot open: it goes as it is (the screen decodes it), when not too big.
        if (Path.GetExtension(path).Equals(".webp", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                if (new FileInfo(path).Length > 20L * 1024 * 1024) { c.Response.StatusCode = 415; return; }
                bytes = File.ReadAllBytes(path);
            }
            catch (IOException) { c.Response.StatusCode = 404; return; }
            if (bytes.Length < 12 || Encoding.ASCII.GetString(bytes, 8, 4) != "WEBP") { c.Response.StatusCode = 415; return; }
            type = "image/webp";
        }
        else lock (recent)
            foreach (var kv in recent) if (kv.Key == key) { bytes = kv.Value; break; }
        if (bytes == null)
        {
            try { bytes = Shrink(path, side); }
            catch (Exception) { c.Response.StatusCode = 415; return; } // not a picture after all, or one Windows cannot read
            lock (recent)
            {
                recent.AddFirst(new KeyValuePair<string, byte[]>(key, bytes));
                while (recent.Count > 6) recent.RemoveLast();
            }
        }
        c.Response.ContentType = type;
        h["Cache-Control"] = "private, no-store";
        c.Response.ContentLength64 = bytes.Length;
        c.Response.OutputStream.Write(bytes, 0, bytes.Length);
    }

    // Turned the way the camera held it (EXIF orientation), fitted inside side x side, as a JPEG.
    static byte[] Shrink(string path, int side)
    {
        using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        using (var source = Image.FromStream(stream, false, false))
        {
            if (source.PropertyIdList.Contains(0x0112))
            {
                var o = source.GetPropertyItem(0x0112).Value[0];
                var turn = o == 3 ? RotateFlipType.Rotate180FlipNone : o == 6 ? RotateFlipType.Rotate90FlipNone : o == 8 ? RotateFlipType.Rotate270FlipNone
                    : o == 2 ? RotateFlipType.RotateNoneFlipX : o == 4 ? RotateFlipType.RotateNoneFlipY : o == 5 ? RotateFlipType.Rotate90FlipX : o == 7 ? RotateFlipType.Rotate270FlipX : RotateFlipType.RotateNoneFlipNone;
                if (turn != RotateFlipType.RotateNoneFlipNone) source.RotateFlip(turn);
            }
            double scale = Math.Min(1.0, (double)side / Math.Max(source.Width, source.Height));
            int w = Math.Max(1, (int)Math.Round(source.Width * scale)), ht = Math.Max(1, (int)Math.Round(source.Height * scale));
            using (var small = new Bitmap(w, ht, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(small))
                {
                    g.Clear(Color.Black);
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.DrawImage(source, new Rectangle(0, 0, w, ht));
                }
                var jpeg = ImageCodecInfo.GetImageEncoders().First(e => e.FormatID == ImageFormat.Jpeg.Guid);
                using (var p = new EncoderParameters(1))
                using (var m = new MemoryStream())
                {
                    p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 86L);
                    small.Save(m, jpeg, p);
                    return m.ToArray();
                }
            }
        }
    }
}

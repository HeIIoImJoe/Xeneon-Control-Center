using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// Exporting the skins made here, to share them: a copy of the skin (.pak, video or picture), its design for the
// interactive skins editor (cleaned of anything from this PC), and a README. Importing them back goes through the
// library's own Add, which checks the skin; a design saved next to a .pak (same name, .design.json) comes with it.
partial class CenterpieceService
{
    const string DesignFormat = "xcc-interactive-design";
    static readonly string exportHome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Xeneon Control Center", "Exported skins");
    readonly object exportGate = new object();
    object exportResult; // the last export: shown by the panel once the folder picker closes
    string exportFolder;

    object ExportDo(string action, object args)
    {
        switch (action)
        {
            case "exportInfo": return ExportInfo(J.S(args, "id"));
            case "export": return Export(J.S(args, "id"), J.B(args, "design"), J.B(args, "ask"));
            case "exportResult": lock (exportGate) return exportResult;
            case "exportOpen": OpenExportFolder(); return null;
        }
        return null;
    }

    // What the panel needs to offer an export: whether a design is kept, and whether the art may be someone else's.
    object ExportInfo(string id)
    {
        var item = Find(id);
        if (item == null) throw new ArgumentException("That skin is not in your library.");
        var saved = J.S(item, "ext") == "pak" ? Saved(id) : null;
        // A video or picture added before skins kept where they came from (or chosen from a file): it may be anyone's art.
        bool unknown = J.S(item, "from") == "" && (J.S(item, "ext") != "pak" || saved == null);
        return J.O("id", id, "name", J.S(item, "name"), "ext", J.S(item, "ext"), "design", saved != null, "wallpaper", FromWallpaper(item, saved), "others", unknown);
    }

    static bool FromWallpaper(object item, object saved)
    {
        // Recorded from a wallpaper, or an interactive skin built from a wallpaper's scene (its report of what came across).
        return J.S(item, "from") == "wallpaper" || (saved != null && J.Get(saved, "report") != null);
    }

    object Export(string id, bool withDesign, bool ask)
    {
        var item = Find(id);
        if (item == null) throw new ArgumentException("That skin is not in your library.");
        var ext = J.S(item, "ext");
        var source = Path.Combine(libraryDir, id + "." + ext);
        if (!SafeId(id) || !File.Exists(source)) throw new ArgumentException("That skin's file is missing from this PC.");
        lock (exportGate) exportResult = null;
        if (!ask) return ExportTo(exportHome, item, withDesign);
        // On the PC: a folder picker (Downloads to start), on its own thread; the panel asks for the result after.
        if (picking) { PickerAgain(); return J.O("busy", true); }
        picking = true;
        var t = new Thread(() =>
        {
            object result = J.O("cancelled", true);
            try
            {
                using (var owner = NewPickOwner())
                using (var d = new System.Windows.Forms.FolderBrowserDialog { Description = "Choose where to save \"" + J.S(item, "name") + "\"", ShowNewFolderButton = true,
                    SelectedPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads") })
                {
                    owner.Show(); owner.Activate();
                    if (d.ShowDialog(owner) == System.Windows.Forms.DialogResult.OK) result = ExportTo(d.SelectedPath, item, withDesign);
                }
            }
            catch (Exception e) { result = J.O("error", e.Message); Log.Write("centerpiece: exporting a skin: " + e.Message); }
            finally { picking = false; lock (exportGate) exportResult = result; Changes.Bump(); }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
        return J.O("waiting", true);
    }

    object ExportTo(string folder, Dictionary<string, object> item, bool withDesign)
    {
        Directory.CreateDirectory(folder);
        string id = J.S(item, "id"), ext = J.S(item, "ext"), name = FileName(J.S(item, "name"));
        var saved = ext == "pak" ? Saved(id) : null;
        bool wallpaper = FromWallpaper(item, saved);
        // The skin, its design (same name, so adding the .pak brings the design along) and the README.
        var skin = Unused(folder, name, "." + ext);
        var stem = Path.GetFileNameWithoutExtension(skin);
        File.Copy(Path.Combine(libraryDir, id + "." + ext), skin);
        var files = new List<object> { Path.GetFileName(skin) };
        string design = null;
        if (withDesign && saved != null)
        {
            design = Path.Combine(folder, stem + ".design.json");
            File.WriteAllText(design, J.Text(SharedDesign(saved)), new UTF8Encoding(false));
            files.Add(Path.GetFileName(design));
        }
        var readme = Unused(folder, stem + " - README", ".txt");
        File.WriteAllText(readme, Readme(J.S(item, "name"), Path.GetFileName(skin), design == null ? null : Path.GetFileName(design), ext, wallpaper), new UTF8Encoding(true)); // with a BOM, for Notepad
        files.Add(Path.GetFileName(readme));
        lock (exportGate) exportFolder = folder;
        Log.Write("centerpiece: exported a " + ext + " skin" + (design != null ? " with its design" : ""));
        var home = folder.TrimEnd('\\').Equals(exportHome, StringComparison.OrdinalIgnoreCase);
        return J.O("folder", home ? "Documents\\Xeneon Control Center\\Exported skins" : folder, "files", files.ToArray(), "wallpaper", wallpaper);
    }

    void OpenExportFolder()
    {
        string folder;
        lock (exportGate) folder = exportFolder ?? exportHome;
        Directory.CreateDirectory(folder);
        Process.Start(new ProcessStartInfo("explorer.exe", "\"" + folder + "\"") { UseShellExecute = true });
    }

    // A clean file name from the skin's name: letters, numbers, spaces and a few marks; never empty.
    static string FileName(string name)
    {
        var bad = Path.GetInvalidFileNameChars();
        var s = new string((name ?? "").Select(ch => bad.Contains(ch) || char.IsControl(ch) ? ' ' : ch).ToArray());
        s = Regex.Replace(s, "\\s+", " ").Trim().Trim('.');
        if (s == "" || Regex.IsMatch(s, "^(con|prn|aux|nul|com[0-9]|lpt[0-9])$", RegexOptions.IgnoreCase)) s = "Keyboard skin";
        return s.Length > 60 ? s.Substring(0, 60).Trim() : s;
    }

    static string Unused(string folder, string name, string ext)
    {
        var path = Path.Combine(folder, name + ext);
        for (int n = 2; File.Exists(path) || File.Exists(Path.Combine(folder, Path.GetFileNameWithoutExtension(path) + ".design.json")) && ext != ".txt"; n++)
            path = Path.Combine(folder, name + " (" + n + ")" + ext);
        return path;
    }

    static string Readme(string name, string skin, string design, string ext, bool wallpaper)
    {
        var b = new StringBuilder();
        b.Append(name).Append("\r\n\r\n");
        b.Append(ext == "pak" ? "An interactive skin" : ext == "mp4" ? "A moving skin" : "A picture skin").Append(" for the screen of the Centerpiece keyboard, made with Xeneon Control Center.\r\n\r\n");
        b.Append("Files\r\n  ").Append(skin).Append(": the skin\r\n");
        if (design != null) b.Append("  ").Append(design).Append(": its design, to change its layers and key effects in Xeneon Control Center (Interactive skins, beta)\r\n");
        b.Append("\r\nTo put it on the keyboard\r\n");
        b.Append("  Xeneon Control Center: in the Centerpiece tile, open Skins and add the ").Append(Path.GetExtension(skin)).Append(" file").Append(design != null ? " (keep the .design.json next to it and its design comes too)" : "").Append(", then put it in a slot.\r\n");
        b.Append("  Centerpiece Companion: add the ").Append(Path.GetExtension(skin)).Append(" file to one of the keyboard's skin slots.\r\n");
        if (wallpaper) b.Append("\r\nThis skin uses art from a Wallpaper Engine wallpaper. The art belongs to the wallpaper's creator: check their permission before sharing it, and credit them.\r\n");
        else if (ext != "pak" || design == null) b.Append("\r\nIf this skin or its art is someone else's work, it belongs to them: check their permission before sharing it, and credit them.\r\n");
        return b.ToString();
    }

    // The design as it is shared: what the editor needs and nothing from this PC (no folders, user name or app data).
    static Dictionary<string, object> SharedDesign(object saved)
    {
        return J.O("format", DesignFormat, "version", 1, "name", Scrub(J.S(saved, "name")), "madeWith", "Xeneon Control Center",
            "base", Scrub(J.Get(saved, "base")), "effects", Scrub(J.Get(saved, "effects")), "report", Scrub(J.Get(saved, "report")));
    }

    static readonly Regex localPath = new Regex("^(?:[A-Za-z]:[\\\\/]|\\\\\\\\|file:)", RegexOptions.IgnoreCase);
    static object Scrub(object v)
    {
        var map = v as Dictionary<string, object>;
        if (map != null)
        {
            var copy = new Dictionary<string, object>();
            foreach (var kv in map) copy[kv.Key] = Scrub(kv.Value);
            return copy;
        }
        var list = v as object[];
        if (list == null && v is System.Collections.IList && !(v is string)) list = ((System.Collections.IList)v).Cast<object>().ToArray();
        if (list != null) return list.Select(Scrub).ToArray();
        var s = v as string;
        if (s == null) return v;
        if (s.StartsWith("data:")) return CleanPicture(s); // pictures keep their pixels only: no camera, place or author
        // A local file or folder keeps only its own name; the user's folders and name never leave.
        if (localPath.IsMatch(s)) s = Path.GetFileName(s.TrimEnd('\\', '/'));
        foreach (var private_ in new[] { Store.Dir, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), Environment.UserName, Environment.MachineName })
            if (!string.IsNullOrEmpty(private_) && private_.Length >= 3) s = Regex.Replace(s, Regex.Escape(private_), "", RegexOptions.IgnoreCase);
        return s;
    }

    // Adding a .pak: a design saved next to it (same name, .design.json) comes along, after a check.
    void ImportDesign(string pakFile, string id)
    {
        try
        {
            var file = Path.Combine(Path.GetDirectoryName(pakFile), Path.GetFileNameWithoutExtension(pakFile) + ".design.json");
            if (!File.Exists(file) || !Regex.IsMatch(id ?? "", "^[0-9a-f]{16}$")) return;
            if (new FileInfo(file).Length > 24 << 20) throw new ArgumentException("its design is over 24 MB");
            var d = J.Parse(File.ReadAllText(file)) as Dictionary<string, object>;
            var project = d == null ? null : J.Get(d, "base") as Dictionary<string, object>;
            if (d == null || J.S(d, "format") != DesignFormat || project == null || !(J.Get(project, "layers") is object[]) || J.A(project, "layers").Count() > 64)
                throw new ArgumentException("its design is not one this app made");
            var effects = J.Get(d, "effects");
            if (effects != null && !(effects is Dictionary<string, object>)) throw new ArgumentException("its design's effects could not be read");
            var target = Path.Combine(nativeProjects, id + ".json");
            if (File.Exists(target)) return; // this PC already keeps its design
            project = (Dictionary<string, object>)Offline(project);
            Directory.CreateDirectory(nativeProjects);
            CardPicture(project, Path.Combine(nativeProjects, id + ".jpg"));
            // The build checks every layer and effect again (CenterpieceNative.cs WithEffects, the generator's validate).
            File.WriteAllText(target, J.Text(J.O("name", J.S(d, "name"), "base", project, "effects", effects, "report", J.Get(d, "report"), "at", DateTime.UtcNow.ToString("o"), "imported", true)), new UTF8Encoding(false));
            Log.Write("centerpiece: an added skin brought its design");
        }
        catch (Exception e) { lock (gate) error = Path.GetFileName(pakFile) + " was added, but " + e.Message + "."; }
    }

    // A shared design draws only what it holds: any web or file address in it is emptied, so opening it never reaches out.
    static readonly Regex address = new Regex("^\\s*(?:(?:https?|ftp|file|data|blob|javascript|ms-[a-z-]+):|[a-z]:[\\\\/]|//|\\\\)", RegexOptions.IgnoreCase);
    static object Offline(object v)
    {
        var map = v as Dictionary<string, object>;
        if (map != null) { var copy = new Dictionary<string, object>(); foreach (var kv in map) copy[kv.Key] = Offline(kv.Value); return copy; }
        var list = v as object[];
        if (list != null) return list.Select(Offline).ToArray();
        var s = v as string;
        if (s == null || !address.IsMatch(s)) return v;
        return Regex.IsMatch(s, "^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$") ? CleanPicture(s) : "";
    }

    // A picture held in a design, drawn again onto a fresh bitmap and saved, so nothing but its pixels remains:
    // EXIF (camera, GPS place, date, author), XMP and PNG text all go. A picture that cannot be read is left out.
    static string CleanPicture(string data)
    {
        var m = Regex.Match(data, "^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$");
        if (!m.Success) return data.StartsWith("data:image/") ? "" : data;
        try
        {
            using (var source = OpenPicture(Convert.FromBase64String(m.Groups[2].Value)))
            using (var copy = new System.Drawing.Bitmap(source.Width, source.Height, m.Groups[1].Value == "png" ? System.Drawing.Imaging.PixelFormat.Format32bppArgb : System.Drawing.Imaging.PixelFormat.Format24bppRgb))
            using (var output = new MemoryStream())
            {
                using (var g = System.Drawing.Graphics.FromImage(copy)) { g.Clear(System.Drawing.Color.Transparent); g.DrawImage(source, 0, 0, source.Width, source.Height); }
                if (m.Groups[1].Value == "png") { copy.Save(output, System.Drawing.Imaging.ImageFormat.Png); return "data:image/png;base64," + Convert.ToBase64String(output.ToArray()); }
                var codec = System.Drawing.Imaging.ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
                var settings = new System.Drawing.Imaging.EncoderParameters(1);
                settings.Param[0] = new System.Drawing.Imaging.EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 92L);
                copy.Save(output, codec, settings);
                return "data:image/jpeg;base64," + Convert.ToBase64String(output.ToArray());
            }
        }
        catch (Exception) { return ""; } // webp (Windows cannot draw it here) or a broken picture: left out rather than shared as it is
    }

    // A picture from a design, opened only once its header says it is no larger than the builder takes (4096 pixels a
    // side): a small file that claims a huge picture would otherwise take gigabytes of memory to draw.
    static System.Drawing.Bitmap OpenPicture(byte[] bytes)
    {
        using (var header = System.Drawing.Image.FromStream(new MemoryStream(bytes), false, false))
            if (header.Width < 1 || header.Height < 1 || header.Width > 4096 || header.Height > 4096) throw new ArgumentException("A picture in this design is larger than 4096 pixels.");
        return new System.Drawing.Bitmap(new MemoryStream(bytes));
    }

    // The library card's picture for an added design (Unreal draws one only for skins built here): its first picture.
    static void CardPicture(Dictionary<string, object> project, string file)
    {
        try
        {
            foreach (var l in J.A(project, "layers"))
            {
                var m = Regex.Match(J.S(l, "image"), "^data:image/(png|jpeg);base64,([A-Za-z0-9+/=]+)$");
                if (!m.Success) continue;
                using (var picture = OpenPicture(Convert.FromBase64String(m.Groups[2].Value)))
                using (var card = new System.Drawing.Bitmap(960, 275))
                {
                    using (var g = System.Drawing.Graphics.FromImage(card)) { g.Clear(System.Drawing.Color.Black); g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(picture, 0, 0, 960, 275); }
                    card.Save(file, System.Drawing.Imaging.ImageFormat.Jpeg);
                }
                return;
            }
        }
        catch (Exception e) { Log.Write("centerpiece: an added design's picture: " + e.Message); }
    }

    // Where a library skin came from, for the export's rights note. Under the library's lock, like Import.
    void MarkFrom(string id, string from)
    {
        lock (libraryGate) SaveLibrary(Library().OfType<Dictionary<string, object>>().Select(x => { if (J.S(x, "id") == id) x["from"] = from; return (object)x; }));
    }
}

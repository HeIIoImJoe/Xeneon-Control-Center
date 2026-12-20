using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Threading;

// The Discord plugin on the keyboard: who is in your voice channel (lit up while they talk) and recent notifications.
partial class CenterpieceService
{
    static readonly Color DiscordGreen = Color.FromArgb(255, 35, 165, 90), DiscordRed = Color.FromArgb(255, 242, 63, 67);
    const double NoteMinutes = 10; // notifications stay on the keyboard this long
    readonly ConcurrentDictionary<string, Image> ovAvatars = new ConcurrentDictionary<string, Image>();
    readonly ConcurrentDictionary<string, bool> ovAvatarPending = new ConcurrentDictionary<string, bool>();
    int ovAvatarCount;

    static object DiscordSnap() { var s = Svc("discord"); return s == null ? null : s.Snapshot; }

    static object[] RecentNotes(object d)
    {
        double now = (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
        return J.A(d, "notes").Where(n => now - J.N(n, "at") < NoteMinutes * 60000).Reverse().ToArray();
    }

    string DiscordModel()
    {
        var d = DiscordSnap();
        var users = J.A(d, "users").Select(u => J.S(u, "id") + (J.B(u, "speaking") ? "s" : "") + (J.B(u, "selfMute") || J.B(u, "serverMute") ? "m" : "") + (J.B(u, "selfDeaf") || J.B(u, "serverDeaf") ? "d" : ""));
        return J.S(d, "status") + "|" + J.S(d, "channel.id") + "|" + string.Join(",", users) + "|" + string.Join(",", RecentNotes(d).Select(n => J.N(n, "n")))
            + "|" + ovAvatarCount;
    }

    // Discord's picture server sends some pictures as WebP (notification icons come as .webp), which GDI+ cannot read
    // ("Parameter is not valid", and the circle stayed blank): it gives the same picture as PNG when asked.
    static string AvatarUrl(string url)
    {
        if (!System.Text.RegularExpressions.Regex.IsMatch(url, @"^https://(cdn\.discordapp\.com|media\.discordapp\.net)/", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return url;
        url = System.Text.RegularExpressions.Regex.Replace(url, @"\.webp(?=$|[?#])", ".png", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return System.Text.RegularExpressions.Regex.Replace(url, @"([?&]format=)webp\b", "$1png", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    }

    // When a picture last failed: tried again after 10 minutes (it stayed "on its way" for good before).
    readonly ConcurrentDictionary<string, DateTime> ovAvatarFailed = new ConcurrentDictionary<string, DateTime>();

    // Avatars come from Discord's picture server once each, in the background, and are kept small.
    Image Avatar(string url)
    {
        if (url == "") return null;
        url = AvatarUrl(url);
        if (!url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return null; // pictures from the web only: never a file or share path
        Image img;
        if (ovAvatars.TryGetValue(url, out img)) return img;
        DateTime failed;
        if (ovAvatarFailed.TryGetValue(url, out failed) && (DateTime.UtcNow - failed).TotalMinutes < 10) return null;
        if (!ovAvatarPending.TryAdd(url, true)) return null;
        ThreadPool.QueueUserWorkItem(_ =>
        {
            try
            {
                var r = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
                r.Timeout = r.ReadWriteTimeout = 15000;
                r.UserAgent = "XeneonControlCenter/1.0";
                using (var res = r.GetResponse())
                using (var s = res.GetResponseStream())
                using (var ms = new MemoryStream())
                {
                    s.CopyTo(ms);
                    ms.Position = 0;
                    using (var src = Image.FromStream(ms))
                    {
                        var small = new Bitmap(96, 96);
                        using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(src, 0, 0, 96, 96); }
                        if (ovAvatars.Count > 200) ovAvatars.Clear();
                        ovAvatars[url] = small;
                    }
                }
                Interlocked.Increment(ref ovAvatarCount);
                ovWake.Set();
            }
            catch (Exception e)
            {
                // Logged once per picture; the host and the error only (no ids from the address)
                Uri at;
                if (!ovAvatarFailed.ContainsKey(url)) Log.Write("centerpiece overlay: avatar from " + (Uri.TryCreate(url, UriKind.Absolute, out at) ? at.Host : "?") + ": " + e.Message);
                if (ovAvatarFailed.Count > 200) ovAvatarFailed.Clear();
                ovAvatarFailed[url] = DateTime.UtcNow;
            }
            finally { bool x; ovAvatarPending.TryRemove(url, out x); } // also after a success: the kept pictures are cleared at 200, then fetched again
        });
        return null;
    }

    void DrawDiscord(Graphics g, RectangleF r)
    {
        var d = DiscordSnap();
        var inner = new RectangleF(r.X + 8, r.Y + 8, r.Width - 16, r.Height - 16);
        string status = J.S(d, "status");
        if (status != "connected")
        {
            Text(g, "Discord", 14, FontStyle.Bold, Color.White, new RectangleF(inner.X, inner.Y + inner.Height / 2 - 20, inner.Width, 20));
            Text(g, status == "setup" ? "Set up Discord in the widget" : "Discord is closed", 10, FontStyle.Regular, Dim, new RectangleF(inner.X, inner.Y + inner.Height / 2 + 2, inner.Width, 16));
            return;
        }
        var users = J.A(d, "users");
        var notes = Opt("notes") == "off" ? new object[0] : RecentNotes(d);
        string side = Opt("heads");
        bool voice = J.S(d, "channel.id") != "";
        if (!voice && notes.Length == 0)
        {
            Text(g, "Discord", 14, FontStyle.Bold, Color.White, new RectangleF(inner.X, inner.Y + inner.Height / 2 - 20, inner.Width, 20));
            Text(g, "Not in a voice channel", 10, FontStyle.Regular, Dim, new RectangleF(inner.X, inner.Y + inner.Height / 2 + 2, inner.Width, 16));
            return;
        }
        RectangleF heads = inner, list = RectangleF.Empty;
        if (voice && notes.Length > 0)
        {
            if (inner.Height >= 170) { heads = new RectangleF(inner.X, inner.Y, inner.Width, Math.Min(96, inner.Height * 0.45f)); list = new RectangleF(inner.X, heads.Bottom + 8, inner.Width, inner.Bottom - heads.Bottom - 8); }
            else
            {
                float w = Math.Min(inner.Width * 0.55f, Math.Max(1, users.Length) * (inner.Height + 4) + 4);
                if (side == "right") { heads = new RectangleF(inner.Right - w, inner.Y, w, inner.Height); list = new RectangleF(inner.X, inner.Y, inner.Width - w - 12, inner.Height); }
                else if (side == "split")
                {
                    // Heads at both ends, notifications in the middle
                    float each = (users.Length + 1) / 2 * (Math.Min(64, inner.Height - 18) + 8);
                    heads = inner; list = new RectangleF(inner.X + each + 8, inner.Y, inner.Width - each * 2 - 16, inner.Height);
                }
                else { heads = new RectangleF(inner.X, inner.Y, w, inner.Height); list = new RectangleF(heads.Right + 12, inner.Y, inner.Right - heads.Right - 12, inner.Height); }
            }
        }
        else if (!voice) { heads = RectangleF.Empty; list = inner; }
        if (voice) DrawHeads(g, heads, users, J.S(d, "channel.name"));
        if (list.Width > 40 && list.Height > 20) DrawNotes(g, list, notes);
    }

    void DrawHeads(Graphics g, RectangleF r, object[] users, string channel)
    {
        bool title = r.Height >= 120;
        if (title) { Text(g, channel, 11, FontStyle.Bold, Dim, new RectangleF(r.X, r.Y, r.Width, 16), StringAlignment.Near); r = new RectangleF(r.X, r.Y + 20, r.Width, r.Height - 20); }
        if (users.Length == 0) { Text(g, "Nobody else here", 10, FontStyle.Regular, Dim, r, StringAlignment.Center, false, StringAlignment.Center); return; }
        // Names under the heads when there is room for them
        float size = Math.Min(64, r.Height), gap = 8;
        bool names = Opt("names") != "off" && r.Height >= size + 18 && r.Height >= 70;
        if (names) size = Math.Min(64, r.Height - 18);
        int fits = Math.Max(1, (int)((r.Width + gap) / (size + gap)));
        while (fits < users.Length && size > 28) { size -= 4; fits = Math.Max(1, (int)((r.Width + gap) / (size + gap))); }
        // Talkers first, so they stay visible in a full channel
        var shown = users.OrderByDescending(u => J.B(u, "speaking")).ToArray();
        int count = Math.Min(shown.Length, fits);
        bool more = shown.Length > fits;
        if (more) count = Math.Max(0, fits - 1);
        float total = (count + (more ? 1 : 0)) * (size + gap) - gap;
        float y = r.Y + (r.Height - size - (names ? 18 : 0)) / 2, step = size + gap;
        int slots = count + (more ? 1 : 0), half = (slots + 1) / 2;
        string side = Opt("heads");
        // Where each head sits: centred, from the left or right edge, or half at each end with the middle kept clear
        Func<int, float> at = i => side == "left" ? r.X + i * step : side == "right" ? r.Right - total + i * step
            : side == "split" ? (i < half ? r.X + i * step : r.Right - (slots - i) * step + gap) : r.X + (r.Width - total) / 2 + i * step;
        using (var nameFont = new Font(FontFace, 10, FontStyle.Regular, GraphicsUnit.Pixel))
        using (var dim = new SolidBrush(Dim))
        using (var centre = new StringFormat { Alignment = StringAlignment.Center, Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
            for (int n = 0; n < count; n++)
            {
                var u = shown[n];
                var box = new RectangleF(at(n), y, size, size);
                DrawHead(g, box, u);
                if (names) g.DrawString(J.S(u, "name"), nameFont, dim, new RectangleF(box.X - gap / 2, box.Bottom + 3, size + gap, 14), centre);
            }
        if (more)
        {
            var box = new RectangleF(at(count), y, size, size);
            using (var b = new SolidBrush(Color.FromArgb(50, 255, 255, 255))) g.FillEllipse(b, box);
            Text(g, "+" + (shown.Length - count), size * 0.3f, FontStyle.Bold, Color.White, box, StringAlignment.Center, false, StringAlignment.Center);
        }
    }

    void DrawHead(Graphics g, RectangleF box, object u)
    {
        var pic = Avatar(J.S(u, "avatar"));
        if (pic != null)
        {
            var st = g.Save();
            using (var clip = new GraphicsPath()) { clip.AddEllipse(box); g.SetClip(clip, CombineMode.Intersect); }
            g.DrawImage(pic, box);
            g.Restore(st);
        }
        else
        {
            using (var b = new SolidBrush(Color.FromArgb(255, 88, 101, 242))) g.FillEllipse(b, box);
            var name = J.S(u, "name");
            Text(g, name == "" ? "?" : name.Substring(0, 1).ToUpperInvariant(), box.Height * 0.42f, FontStyle.Bold, Color.White, box, StringAlignment.Center, false, StringAlignment.Center);
        }
        if (J.B(u, "speaking"))
            using (var pen = new Pen(DiscordGreen, Math.Max(3, box.Width / 14))) g.DrawEllipse(pen, box.X + 1, box.Y + 1, box.Width - 2, box.Height - 2);
        bool deaf = J.B(u, "selfDeaf") || J.B(u, "serverDeaf"), mute = deaf || J.B(u, "selfMute") || J.B(u, "serverMute") || J.B(u, "muted");
        if (mute)
        {
            float s = Math.Max(14, box.Width * 0.36f);
            var dot = new RectangleF(box.Right - s + 2, box.Bottom - s + 2, s, s);
            using (var b = new SolidBrush(Color.FromArgb(255, 20, 20, 24))) g.FillEllipse(b, dot);
            using (var b = new SolidBrush(DiscordRed)) g.FillEllipse(b, dot.X + 2, dot.Y + 2, s - 4, s - 4);
            using (var pen = new Pen(Color.White, Math.Max(1.5f, s / 9))) g.DrawLine(pen, dot.X + s * 0.3f, dot.Y + s * 0.3f, dot.Right - s * 0.3f, dot.Bottom - s * 0.3f);
        }
    }

    void DrawNotes(Graphics g, RectangleF r, object[] notes)
    {
        float row = r.Height >= 80 ? 40 : Math.Max(28, r.Height);
        int fits = Math.Max(1, (int)(r.Height / row));
        float top = r.Y + (notes.Length == 1 || fits == 1 ? (r.Height - row) / 2 : 0);
        for (int n = 0; n < Math.Min(fits, notes.Length); n++)
        {
            var note = notes[n];
            float y = top + n * row;
            float icon = Math.Min(row - 8, 30);
            var box = new RectangleF(r.X, y + (row - icon) / 2, icon, icon);
            var pic = Avatar(J.S(note, "icon"));
            if (pic != null)
            {
                var st = g.Save();
                using (var clip = new GraphicsPath()) { clip.AddEllipse(box); g.SetClip(clip, CombineMode.Intersect); }
                g.DrawImage(pic, box);
                g.Restore(st);
            }
            else
            {
                // No picture (yet): the first letter of who it is from, as the voice heads do, rather than an empty circle
                using (var b = new SolidBrush(Color.FromArgb(255, 88, 101, 242))) g.FillEllipse(b, box);
                var from = J.S(note, "title").Trim();
                if (from != "") Text(g, from.Substring(0, 1).ToUpperInvariant(), box.Height * 0.42f, FontStyle.Bold, Color.White, box, StringAlignment.Center, false, StringAlignment.Center);
            }
            float tx = box.Right + 8, tw = r.Right - tx;
            Text(g, J.S(note, "title"), 12, FontStyle.Bold, Color.White, new RectangleF(tx, y + row / 2 - 16, tw, 16), StringAlignment.Near);
            Text(g, J.S(note, "body"), 10, FontStyle.Regular, Dim, new RectangleF(tx, y + row / 2, tw, 15), StringAlignment.Near);
        }
    }
}

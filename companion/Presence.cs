using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;

// ---------- What you are printing or playing, on your own Discord profile ----------
// Off until switched on: prints on the printer's page (discordPrints, with discordPrintNoName to leave the print's name
// out), songs in the YouTube Music player's options. Discord shows one thing from an app, so a print and a song take turns.
// It goes through the Discord connection the tiles use (Discord.cs), and Discord takes it off by itself when TileDock closes.
static class Presence
{
    const int PrintTurn = 15, SongTurn = 10; // seconds, while there is both a print and a song
    const int Gap = 15, Swap = 5; // the least seconds between two changes: to the same thing, and from one to the other (Discord drops more than 5 in 20 s)

    public static bool PrintsOn { get { return J.B(Store.Config, "discordPrints"); } }

    static Sender sender;
    static System.Threading.Timer timer;
    static string refused = "";

    // Looks every second at what TileDock already knows; with both off that is two switches read.
    public static void Start()
    {
        sender = new Sender(Now,
            () => PrintsOn && BambuService.Instance != null ? Print(BambuService.Instance.Printing(), J.B(Store.Config, "discordPrintNoName"), Now()) : null,
            YtmWeb.Status, Send);
        timer = new System.Threading.Timer(x =>
        {
            try { sender.Tick(); }
            catch (Exception e) { Log.Write("discord status: " + e.Message); }
        }, null, 5000, 1000);
    }

    // Discord was opened, or signed in to again: it knows nothing yet.
    public static void Again() { var s = sender; if (s != null) s.Again(); }

    static double Now() { return (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalSeconds; }

    // False when Discord is closed or slow, so it is tried again. Something Discord refuses is not.
    static bool Send(object activity)
    {
        try { return DiscordService.Activity(activity); }
        catch (TimeoutException) { return false; }
        catch (System.IO.IOException) { return false; }
        catch (InvalidOperationException e)
        {
            if (refused != e.Message) Log.Write("discord status: " + (refused = e.Message));
            return true;
        }
    }

    // ---------- What it says ----------
    // "name" is the title, which would otherwise be the name of the person's own Discord application.

    // The picture for a print: a drawing in this project's own docs, as Discord only takes pictures from the web.
    const string PrintPicture = "https://raw.githubusercontent.com/HeIIoImJoe/Xeneon-Control-Center/main/docs/discord/3d-print.png";

    // From BambuPrinter.Describe; null unless something is being printed right now.
    internal static object Print(object p, bool noName, double now)
    {
        var state = J.S(p, "state");
        if (J.S(p, "status") != "online" || !BambuPrinter.Going(state)) return null;
        var job = J.S(p, "job").Trim();
        var percent = Math.Round(J.N(p, "percent")) + "%";
        var how = state == "pause" ? "Paused at " + percent : state != "running" ? "Getting ready"
                : percent + (J.N(p, "layers") > 0 ? " \u00b7 layer " + J.N(p, "layer") + " of " + J.N(p, "layers") : "");
        var said = J.O("name", "3D printing", "type", 0, "details", noName || job == "" ? how : Fit(job), "assets", J.O("large_image", PrintPicture));
        if (!noName && job != "") said["state"] = how;
        if (state == "running" && J.N(p, "remaining") > 0) said["timestamps"] = J.O("end", Math.Floor(now + J.N(p, "remaining") * 60));
        return said;
    }

    // From the player's "video", at this many seconds into it. The artist is what the list of friends shows.
    internal static object Song(object v, double position, double now)
    {
        if (J.S(v, "title").Trim() == "") return null;
        var artist = J.S(v, "author").Trim();
        double start = Math.Floor(now - position), length = J.N(v, "durationSeconds");
        var said = J.O("name", "YouTube Music", "type", 2, "details", Fit(J.S(v, "title").Trim()), "status_display_type", artist == "" ? 0 : 1,
            "timestamps", length > 0 ? J.O("start", start, "end", Math.Floor(start + length)) : J.O("start", start));
        if (artist != "") said["state"] = Fit(artist);
        if (J.S(v, "id") != "") said["details_url"] = "https://music.youtube.com/watch?v=" + Uri.EscapeDataString(J.S(v, "id"));
        var cover = J.A(v, "thumbnails").Select(t => J.S(t, "url")).LastOrDefault() ?? "";
        if (cover.StartsWith("https://") && cover.Length <= 256) said["assets"] = J.O("large_image", cover);
        return said;
    }

    // Discord takes 2 to 128 characters.
    static string Fit(string s)
    {
        if (s.Length < 2) return s + "\u200b";
        if (s.Length <= 128) return s;
        int n = char.IsHighSurrogate(s[126]) ? 126 : 127;
        return s.Substring(0, n) + "\u2026";
    }

    internal static object Pick(object print, object song, double now) { return print == null || song != null && now % (PrintTurn + SongTurn) >= PrintTurn ? song : print; }

    // The same words, and times that moved by no more than their own unevenness: a print's comes in whole minutes.
    internal static bool Same(object a, object b)
    {
        if (a == null || b == null) return a == b;
        double slack = J.N(a, "type") == 0 ? 90 : 5;
        return Words(a) == Words(b) && new[] { "timestamps.start", "timestamps.end" }.All(t => (J.Get(a, t) == null) == (J.Get(b, t) == null) && Math.Abs(J.N(a, t) - J.N(b, t)) <= slack);
    }
    static string Words(object a) { return J.Text(((Dictionary<string, object>)a).Where(x => x.Key != "timestamps").ToDictionary(x => x.Key, x => x.Value)); }

    // ---------- When it is sent ----------

    internal sealed class Sender
    {
        readonly Func<double> clock;
        readonly Func<object> print, song;
        readonly Func<object, bool> send;
        readonly object busy = new object();
        object told;
        double at = double.MinValue;
        volatile bool again;

        public Sender(Func<double> clock, Func<object> print, Func<object> song, Func<object, bool> send) { this.clock = clock; this.print = print; this.song = song; this.send = send; }

        public void Again() { again = true; }

        public void Tick()
        {
            if (!Monitor.TryEnter(busy)) return; // the last one still waits for Discord
            try
            {
                if (again) { again = false; told = null; at = double.MinValue; }
                var now = Presence.Pick(print(), song(), clock());
                // Taking it off never waits: a switch turned off, or a song paused, should not linger.
                if (Same(told, now) || now != null && clock() - at < (told != null && J.N(told, "type") == J.N(now, "type") ? Gap : Swap)) return;
                if (!send(now)) return;
                told = now; at = clock();
            }
            finally { Monitor.Exit(busy); }
        }
    }
}

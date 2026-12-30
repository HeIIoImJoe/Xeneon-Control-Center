using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// ---------- COD loadouts (service "loadouts") ----------
// Call of Duty builds: the most used ones from ggranked.com's public pages, and the person's own, kept on this PC.
// It never touches the game: no keys, no game files, memory, screen or network. It reads a website and its own two files.
//
// Reading the site lightly is the rule here (its terms ask not to be overloaded; robots.txt allows reading):
// - only pages the site lists itself: the builds and weapon lists (scrapers.json loadouts.pages) and the pages those link to;
// - only when a tile on screen, a page the person opened or the keyboard asks, and at most once every 6 hours for each page.
//   Refresh reads again after 15 minutes. After an error the wait doubles each time, and a "no" from the site stops
//   every page for 6 hours. One page at a time, some seconds apart;
// - each answer is kept on disk, so the next start asks nothing;
// - the alert reads once a day, and only while it is switched on and a gun is saved.
// How the pages are understood is in scrapers.json too, so a change there can be mended without a release. A page that no
// longer makes sense is not used at all: the last good one stays, with its age. A build is all there or left out, and a
// message is only sent about what is certain: rather silent than wrong.
//
// Snapshot: { pages: { key: { good, updated, error, next, reading } }, mine: [build], news: [{ id, gun, game, what, at }], beat }.
// Page keys: "wz", "br", "res", "mw" (builds), "wzGuns", "mwGuns" (every gun), "gun:wz:axion" (one gun).

class LoadoutService : Service
{
    public static LoadoutService Instance;
    static readonly string mineFile = Path.Combine(Store.Dir, "loadouts.json"), pagesFile = Path.Combine(Store.Dir, "loadouts-pages.json");
    const long Minute = 60000, Every = 6 * 60 * Minute, Again = 15 * Minute, Day = 24 * 60 * Minute;
    const int MostMine = 60, MostGuns = 12, MostKept = 60;

    // The two things a test replaces: the clock, and the one place that asks the site.
    internal static Func<long> Now = () => (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
    internal static Func<string, KeyValuePair<int, string>> Ask = url =>
    {
        byte[] body;
        var status = SafeWeb.Get(url, new[] { "ggranked.com" }, 1536 * 1024, "text/html", out body);
        return new KeyValuePair<int, string>(status, Encoding.UTF8.GetString(body));
    };
    internal static int Gap = 4000; // between two pages
    readonly object asking = new object(); // one page at a time, whoever asks
    int askedTick;

    class Page { public long Good, Tried; public int Fails; public string Error; public object Data; }

    readonly object gate = new object();
    readonly Dictionary<string, Page> pages = new Dictionary<string, Page>();
    readonly List<string> queue = new List<string>();
    string reading;
    bool working;
    long stopUntil, checkedAt;
    List<object> mine = new List<object>(), news = new List<object>();
    // "wz:axion" -> { at, date, top, length }: at the last daily look, the latest change known (ms), whether it was among the
    // top builds, and how many builds the list had when it was.
    Dictionary<string, object> seen = new Dictionary<string, object>();

    bool mineRead, pagesRead; // false while a file is there but cannot be read: then it is not written, and the site not asked

    public LoadoutService() : base("loadouts", 10000) { Instance = this; Load(); }

    // The daily look goes on whatever page shows, but only while a tile asks for it and there is a gun to look at.
    public override bool AlwaysOn { get { return Watching(); } }
    bool Watching()
    {
        lock (gate) if (!Load() || !mine.Any(b => J.S(b, "slug") != "")) return false;
        return TransportService.LayoutItems().Any(t => J.S(t, "type") == "loadouts" && J.B(t, "alert"));
    }
    public override bool OnlyAsks(string action) { return action == "open"; }

    protected override object Read()
    {
        if (Watching()) DailyLook(); else Forget();
        lock (gate)
        {
            Load();
            var now = Now();
            var p = new Dictionary<string, object>();
            foreach (var kv in pages) p[kv.Key] = Brief(kv.Key, kv.Value);
            foreach (var k in queue) if (!p.ContainsKey(k)) p[k] = J.O("good", 0, "reading", true);
            // beat: changes every ten minutes, so a tile that stays on screen looks again whether its list has grown old.
            return J.O("pages", p, "mine", mine.ToArray(), "news", news.Where(x => now - J.N(x, "at") < 2 * Day).ToArray(), "beat", now / (10 * Minute));
        }
    }

    object Brief(string key, Page p)
    {
        return J.O("good", p.Good, "updated", J.Get(p.Data, "updated"), "error", p.Error, "next", NextAt(p, true), "reading", reading == key || queue.Contains(key), "paused", stopUntil > Now() ? stopUntil : 0);
    }

    // When this page may next be read: by itself, or by a Refresh tap (tapped).
    long NextAt(Page p, bool tapped)
    {
        long at = p.Fails > 0 ? p.Tried + Math.Min(Every, Again << Math.Min(p.Fails - 1, 5)) : tapped ? p.Tried + Again : p.Good + Every;
        return Math.Max(at, stopUntil);
    }

    public override object Do(string action, object a)
    {
        lock (gate) if (!Load() && (action == "save" || action == "delete")) throw new ArgumentException("My loadouts could not be read just now. Try again in a moment.");
        switch (action)
        {
            case "page": return PageNow(J.S(a, "page"), J.B(a, "refresh"));
            case "save": return SaveMine(a);
            case "delete":
                lock (gate)
                {
                    var i = mine.FindIndex(x => J.S(x, "id") == J.S(a, "id"));
                    if (i < 0) return null;
                    var was = mine[i];
                    mine.RemoveAt(i);
                    if (!WriteMine()) { mine.Insert(i, was); throw new ArgumentException("Could not be saved."); }
                    // Starred again later, it starts afresh.
                    if (!mine.Any(b => J.S(b, "slug") == J.S(was, "slug") && J.S(b, "game") == J.S(was, "game"))) seen.Remove(J.S(was, "game") + ":" + J.S(was, "slug"));
                    return J.O("was", was, "place", i);
                }
            case "told":
                lock (gate) { news.RemoveAll(x => J.S(x, "id") == J.S(a, "id")); WriteMine(); }
                return null;
            case "open":
                var url = Address(J.S(a, "page"));
                if (url == null) throw new ArgumentException("That page is not known.");
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true });
                return null;
        }
        return base.Do(action, a);
    }

    // ---------- Pages ----------

    // What is kept of a page, at once; and a read of it if that is due. Nothing here waits for the site.
    internal object PageNow(string key, bool refresh)
    {
        lock (gate)
        {
            if (Address(key) == null) throw new ArgumentException("That page is not known.");
            Page p;
            if (!pages.TryGetValue(key, out p)) p = new Page();
            var now = Now();
            // A clock put back must not stop reading for good.
            if (p.Tried > now + Minute) { p.Tried = 0; p.Good = Math.Min(p.Good, now); }
            if (stopUntil > now + Every) stopUntil = 0;
            var due = pagesRead && NextAt(p, refresh) <= now;
            if (due) Queue(key);
            return J.O("key", key, "data", p.Data, "state", Brief(key, p), "due", due);
        }
    }

    // Kept answers only, for the keyboard's add-in; asks for a read when one is due.
    internal object Kept(string key) { try { return J.Get(PageNow(key, false), "data"); } catch (ArgumentException) { return null; } }

    void Queue(string key)
    {
        if (reading == key || queue.Contains(key)) return;
        if (queue.Count >= 20) return;
        queue.Add(key);
        if (working) return;
        working = true;
        new Thread(Work) { IsBackground = true, Name = "loadouts pages" }.Start();
    }

    void Work()
    {
        while (true)
        {
            string key;
            lock (gate)
            {
                if (queue.Count == 0) { working = false; return; }
                key = queue[0];
                queue.RemoveAt(0);
                if (stopUntil > Now()) continue;
                reading = key;
            }
            try { ReadOne(key); }
            catch (Exception e) { Log.Write("loadouts: " + e.Message); }
            finally { lock (gate) reading = null; }
            Refresh();
        }
    }

    // One page from the site. true: read and understood.
    internal bool ReadOne(string key) { lock (asking) return ReadNow(key); } // held until the answer is noted, so the next one sees it
    bool ReadNow(string key)
    {
        string url;
        lock (gate) url = Address(key);
        if (url == null) return false;
        string error = null; object data = null; bool no = false;
        try
        {
            KeyValuePair<int, string> got;
            var wait = Gap - unchecked(Environment.TickCount - askedTick);
            if (askedTick != 0 && wait > 0 && wait <= Gap) Thread.Sleep(wait);
            // While this waited, another reader may have read this very page, or the site may have said no.
            lock (gate) { Page p; if (stopUntil > Now()) return false; if (pages.TryGetValue(key, out p) && NextAt(p, true) > Now()) return p.Error == null; }
            try { got = Ask(url); } finally { askedTick = Environment.TickCount | 1; }
            if (got.Key == 403 || got.Key == 429 || got.Key == 451) { error = "blocked"; no = true; }
            else if (got.Key == 404 || got.Key == 410) error = "gone";
            else if (got.Key != 200) error = "shut";
            else { data = LoadoutPages.Read(key, got.Value); if (data == null) error = "changed"; }
        }
        catch (Exception e) { error = e is WebException || e is IOException || e is SafeWeb.Refused && !e.Message.StartsWith("over ") ? "offline" : "changed"; }
        lock (gate)
        {
            Page p;
            if (!pages.TryGetValue(key, out p)) pages[key] = p = new Page();
            p.Tried = Now();
            if (error == null) { p.Good = p.Tried; p.Fails = 0; p.Error = null; p.Data = data; }
            else
            {
                p.Fails++;
                if (p.Error != error) Log.Write("loadouts: " + key + " could not be used (" + error + ")");
                p.Error = error;
                if (no) stopUntil = p.Tried + Every;
            }
            WritePages();
        }
        return error == null;
    }

    static string Game(string key) { return key == "mw" || key == "mwGuns" || key.StartsWith("gun:mw:") ? "mw" : "wz"; }

    // The address of a page key, or null. A gun's page only when a page read earlier links to it.
    string Address(string key)
    {
        var site = Scrapers.S("loadouts.site");
        var m = Regex.Match(key ?? "", "^gun:(wz|mw):([a-z0-9-]{1,40})$");
        if (!m.Success) { var path = Regex.IsMatch(key ?? "", "^[a-zA-Z]{1,10}$") ? Scrapers.S("loadouts.pages." + key) : ""; return path == "" ? null : site + path; }
        string game = m.Groups[1].Value, slug = m.Groups[2].Value;
        var known = pages.Any(kv => !kv.Key.StartsWith("gun:") && Game(kv.Key) == game && Rows(kv.Value.Data).Any(b => J.S(b, "slug") == slug))
            || mine.Any(b => J.S(b, "slug") == slug && J.S(b, "game") == game);
        return known ? site + Scrapers.S("loadouts.gun." + game) + slug : null;
    }
    static IEnumerable<object> Rows(object data) { return J.A(data, "builds").Concat(J.A(data, "guns")); }

    // ---------- My loadouts ----------

    static string Clip(string s, int n) { s = Regex.Replace(s ?? "", @"\s+", " ").Trim(); return s.Length > n ? s.Substring(0, n).Trim() : s; }

    // { id?, name, gun, slug, cls, game, page, note, parts: [[slot, what]], place? }: a new one, or a changed one by its id.
    object SaveMine(object a)
    {
        var gun = Clip(J.S(a, "gun"), 40);
        if (gun == "") throw new ArgumentException("Give it a gun.");
        var parts = J.A(a, "parts").Select(x => x as object[]).Where(x => x != null && x.Length >= 2)
            .Select(x => (object)new object[] { Clip(Convert.ToString(x[0]), 24), Clip(Convert.ToString(x[1]), 60) }).Where(x => (string)((object[])x)[1] != "").Take(20).ToArray();
        var slug = J.S(a, "slug");
        var game = J.S(a, "game") == "mw" ? "mw" : "wz";
        lock (gate)
        {
            var id = J.S(a, "id");
            var at = mine.FindIndex(x => J.S(x, "id") == id);
            var before = mine.ToList();
            if (!Regex.IsMatch(id, "^[a-f0-9]{8,32}$")) id = Guid.NewGuid().ToString("N").Substring(0, 12);
            // Only a gun the site has named gets followed; anything else is just what was typed.
            var known = Regex.IsMatch(slug, "^[a-z0-9-]{1,40}$") && Address("gun:" + game + ":" + slug) != null;
            var b = J.O("id", id, "name", Clip(J.S(a, "name"), 40), "gun", gun, "slug", known ? slug : "", "cls", Clip(J.S(a, "cls"), 12), "game", game,
                "note", Clip(J.S(a, "note"), 200), "parts", parts);
            if (at >= 0) mine[at] = b;
            else
            {
                if (mine.Count >= MostMine) throw new ArgumentException("My loadouts holds " + MostMine + ". Delete one first.");
                var place = J.Get(a, "place") == null ? 0 : (int)J.N(a, "place");
                mine.Insert(Math.Max(0, Math.Min(mine.Count, place)), b);
            }
            if (!WriteMine()) { mine = before; throw new ArgumentException("Could not be saved."); }
            return J.O("id", id);
        }
    }

    // ---------- Once a day: was a gun of mine buffed or nerfed, or did it leave the top builds? ----------

    // The guns to look at, the first ones saved up to a limit.
    static List<KeyValuePair<string, string>> Guns(IEnumerable<object> list)
    {
        return list.Where(b => J.S(b, "slug") != "").Select(b => new KeyValuePair<string, string>(J.S(b, "game"), J.S(b, "slug"))).Distinct().Take(MostGuns).ToList();
    }

    // Switched off, or no gun saved: what was seen is let go, so that switching it on again starts afresh.
    void Forget()
    {
        lock (gate)
        {
            if (!Load() || seen.Count == 0 && news.Count == 0 && checkedAt == 0) return;
            seen.Clear(); news.Clear(); checkedAt = 0;
            WriteMine();
        }
    }

    // Asks for the pages first, and compares once they are all in or have failed. One round a day, or in an hour when no page
    // could be read.
    bool looking;
    void DailyLook()
    {
        lock (gate)
        {
            var now = Now();
            if (looking || (checkedAt <= now && now - checkedAt < Day)) return;
            looking = true;
            checkedAt = now;
            WriteMine();
        }
        new Thread(() =>
        {
            try { if (!Look()) lock (gate) { checkedAt = Now() - Day + 60 * Minute; WriteMine(); } }
            catch (Exception e) { Log.Write("loadouts: the daily look stopped: " + e.Message); }
            finally { lock (gate) looking = false; }
            Refresh();
        }) { IsBackground = true, Name = "loadouts daily" }.Start();
    }

    // False when no page could be read.
    internal bool Look()
    {
        List<KeyValuePair<string, string>> guns;
        lock (gate) { if (!Load() || !pagesRead) return false; guns = Guns(mine); }
        var keys = guns.Select(g => g.Key).Distinct().Concat(guns.Select(g => "gun:" + g.Key + ":" + g.Value)).ToList();
        foreach (var key in keys)
        {
            bool due;
            lock (gate)
            {
                Page p;
                due = queue.Contains(key) || reading == key ? false : !pages.TryGetValue(key, out p) || NextAt(p, false) <= Now();
                if (stopUntil > Now()) due = false;
            }
            if (due) ReadOne(key);
        }
        lock (gate)
        {
            foreach (var g in guns) Compare(g.Key, g.Value);
            WriteMine();
            Page p;
            return keys.Any(k => pages.TryGetValue(k, out p) && p.Data != null && Now() - p.Good < Day);
        }
    }

    // "2 December 2026" as ms, or 0.
    static long DayOf(string s)
    {
        DateTime t;
        return DateTime.TryParseExact(s, "d MMMM yyyy", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out t) ? (long)(t - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds : 0;
    }

    // Against what was seen last time. The first look, or one after more than a week, only remembers. Only pages read today
    // count, and only what they say for certain: a date that reads, is later than the one known and at most a few days old; a
    // list understood to the last build and about as long as it was.
    void Compare(string game, string slug)
    {
        Page top, gun;
        pages.TryGetValue(game, out top);
        pages.TryGetValue("gun:" + game + ":" + slug, out gun);
        var key = game + ":" + slug;
        object old;
        seen.TryGetValue(key, out old);
        var name = mine.Where(b => J.S(b, "slug") == slug && J.S(b, "game") == game).Select(b => J.S(b, "gun")).FirstOrDefault() ?? slug;
        var now = Now();
        var fresh = J.N(old, "at") == 0 || Math.Abs(now - J.N(old, "at")) > 7 * Day;
        // Afresh, today counts as known: a change from before the star is not news.
        long date = fresh ? now - now % Day : (long)J.N(old, "date");
        var inTop = !fresh && J.B(old, "top");
        int length = fresh ? 0 : (int)J.N(old, "length");
        if (gun != null && now - gun.Good < Day)
        {
            var changed = DayOf(J.S(gun.Data, "changed"));
            var kind = J.S(gun.Data, "change");
            if (changed > date && changed <= now + Day)
            {
                if (now - changed < 5 * Day && (kind == "Buffed" || kind == "Nerfed")) Tell(name, game, kind.ToLowerInvariant(), slug, J.S(gun.Data, "changed"));
                date = changed;
            }
        }
        if (top != null && top.Data != null && now - top.Good < Day)
        {
            var list = J.A(top.Data, "builds");
            if (list.Any(b => J.S(b, "slug") == slug || J.S(b, "gun") == name)) { inTop = true; length = list.Length; }
            else if (inTop && J.Get(top.Data, "left") is object[] && J.A(top.Data, "left").Length == 0 && list.Length * 10 >= length * 9) { Tell(name, game, "out", slug, ""); inTop = false; }
        }
        seen[key] = J.O("at", now, "date", date, "top", inTop, "length", length);
    }

    void Tell(string gun, string game, string what, string slug, string day)
    {
        news.Add(J.O("id", Guid.NewGuid().ToString("N").Substring(0, 12), "gun", gun, "game", game, "slug", slug, "what", what, "day", day, "at", Now()));
        if (news.Count > 20) news.RemoveAt(0);
    }

    // ---------- The two files ----------

    // Tried again at every use until it works. True once My loadouts is known.
    bool Load()
    {
        if (!mineRead)
            try
            {
                var d = KeptFile.Read(mineFile, "mine");
                mine = J.A(d, "mine").ToList();
                news = J.A(d, "news").ToList();
                seen = J.Get(d, "seen") as Dictionary<string, object> ?? seen;
                checkedAt = (long)J.N(d, "checked");
                mineRead = true;
            }
            catch (Exception e) { Unread(mineFile, e); }
        if (!pagesRead)
            try
            {
                var d = KeptFile.Read(pagesFile, "pages");
                stopUntil = (long)J.N(d, "stopUntil");
                var all = J.Get(d, "pages") as Dictionary<string, object>;
                if (all != null) foreach (var kv in all)
                    pages[kv.Key] = new Page { Good = (long)J.N(kv.Value, "good"), Tried = (long)J.N(kv.Value, "tried"), Fails = (int)J.N(kv.Value, "fails"),
                        Error = J.S(kv.Value, "error") == "" ? null : J.S(kv.Value, "error"), Data = J.Get(kv.Value, "data") };
                pagesRead = true;
            }
            catch (Exception e) { Unread(pagesFile, e); }
        return mineRead;
    }
    bool said;
    void Unread(string file, Exception e)
    {
        if (!said) Log.Write("loadouts: " + Path.GetFileName(file) + " could not be read just now: " + e.GetType().Name);
        said = true;
    }

    bool WriteMine() { return mineRead && Write(mineFile, J.O("mine", mine.ToArray(), "news", news.ToArray(), "seen", seen, "checked", checkedAt)); }
    void WritePages()
    {
        if (!pagesRead) return;
        foreach (var old in pages.Where(kv => kv.Key.StartsWith("gun:")).OrderByDescending(kv => kv.Value.Tried).Skip(MostKept).Select(kv => kv.Key).ToList()) pages.Remove(old);
        var all = new Dictionary<string, object>();
        foreach (var kv in pages) all[kv.Key] = J.O("good", kv.Value.Good, "tried", kv.Value.Tried, "fails", kv.Value.Fails, "error", kv.Value.Error, "data", kv.Value.Data);
        Write(pagesFile, J.O("stopUntil", stopUntil, "pages", all));
    }
    // As Store.WriteWhole: beside it, onto the disk, then swapped in. The one before stays as .bak (KeptFile reads it).
    static bool Write(string file, object value)
    {
        try
        {
            var data = new UTF8Encoding(false).GetBytes(J.Text(value));
            using (var f = new FileStream(file + ".new", FileMode.Create, FileAccess.Write, FileShare.None)) { f.Write(data, 0, data.Length); f.Flush(true); }
            if (File.Exists(file)) File.Replace(file + ".new", file, file + ".bak"); else File.Move(file + ".new", file);
            return true;
        }
        catch (Exception e) { Log.Write("loadouts: " + Path.GetFileName(file) + " could not be saved: " + e.GetType().Name); return false; }
    }
}

// The site's pages as plain data. Its words are followed in reading order rather than its layout, which changes more often.
static class LoadoutPages
{
    struct Bit { public string Text, Gun; } // a piece of text, or the gun a link leads to

    // The patterns, with an end to how long one may look: a strange page must not keep the processor busy.
    static readonly Dictionary<string, Regex> patterns = new Dictionary<string, Regex>();
    static Regex Rx(string path)
    {
        var s = Scrapers.S(path);
        Regex r;
        lock (patterns) if (!patterns.TryGetValue(s, out r)) patterns[s] = r = new Regex(s, RegexOptions.None, TimeSpan.FromSeconds(3));
        return r;
    }

    // Null when the page is not understood. Throws RegexMatchTimeoutException when it takes too long.
    internal static object Read(string key, string html)
    {
        var watch = System.Diagnostics.Stopwatch.StartNew();
        html = Rx("loadouts.drop").Replace(html, "");
        var bits = new List<Bit>();
        var link = Rx("loadouts.link");
        foreach (Match m in Rx("loadouts.bit").Matches(html))
        {
            if (watch.ElapsedMilliseconds > 6000) return null;
            if (m.Value[0] == '<')
            {
                var a = link.Match(m.Value);
                if (a.Success) bits.Add(new Bit { Gun = a.Groups[1].Value });
                continue;
            }
            var text = Regex.Replace(WebUtility.HtmlDecode(m.Value), @"\s+", " ").Trim();
            if (text != "") bits.Add(new Bit { Text = text });
        }
        var words = string.Join(" ", bits.Where(b => b.Text != null).Select(b => b.Text));
        var data = key.StartsWith("gun:") ? Gun(bits, key.Substring(7)) : key.EndsWith("Guns") ? Guns(bits) : Builds(bits);
        if (data == null) return null;
        data["updated"] = When(words);
        data["from"] = Num(First("loadouts.players", words));
        data["over"] = First("loadouts.over", words);
        return data;
    }

    static string First(string rx, string text) { var m = Rx(rx).Match(text); return m.Success ? m.Groups[1].Value.Trim() : ""; }

    static object When(string words)
    {
        DateTime t;
        var s = First("loadouts.updated", words);
        return DateTime.TryParseExact(s, new[] { "d MMMM yyyy, HH:mm", "d MMMM yyyy" }, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out t)
            ? (object)(long)(t - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds : null;
    }

    // "13.7%", "−0.3", "1,817K", "35,596"; null for a dash or "<1K".
    internal static object Num(string s)
    {
        s = (s ?? "").Replace(",", "").Replace('\u2212', '-').Replace("%", "").Replace("+", "").Trim();
        double by = 1, n;
        if (s.EndsWith("K")) by = 1000; else if (s.EndsWith("M")) by = 1000000;
        if (by > 1) s = s.Substring(0, s.Length - 1);
        return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out n) ? (object)Math.Round(n * by, 2) : null;
    }

    static readonly HashSet<string> none = new HashSet<string> { "\u2014", "-", "\u2013" };

    // One build from bits[i] on: slot, part, slot, part... then the figures, in the site's own words. null if anything
    // there is not understood: an attachment this does not know would otherwise go missing without a word.
    static Dictionary<string, object> Build(List<Bit> bits, ref int i, ICollection<string> slots, Dictionary<string, object> stats, string last)
    {
        var parts = new List<object>();
        var b = new Dictionary<string, object>();
        var used = new HashSet<string>();
        while (i + 1 < bits.Count && bits[i].Text != null && !stats.ContainsKey(bits[i].Text))
        {
            var what = bits[i + 1].Text;
            if (!slots.Contains(bits[i].Text) || !used.Add(bits[i].Text) || what == null || slots.Contains(what) || stats.ContainsKey(what)) return null;
            if (!none.Contains(what)) parts.Add(new object[] { bits[i].Text, what });
            i += 2;
        }
        while (i + 1 < bits.Count && bits[i].Text != null)
        {
            object name;
            if (!stats.TryGetValue(bits[i].Text, out name) || bits[i + 1].Text == null) return null;
            var label = bits[i].Text;
            b[(string)name] = Num(bits[i + 1].Text);
            i += 2;
            var change = i < bits.Count && bits[i].Text != null && Rx("loadouts.change").IsMatch(bits[i].Text);
            if (change) { if ((string)name == "share") b["change"] = Num(bits[i].Text); i++; }
            if (label == last) break;
        }
        b["parts"] = parts.ToArray();
        return parts.Count > 0 && J.Get(b, "share") != null && J.Get(b, "kd") != null && J.Get(b, "players") != null ? b : null;
    }

    static Dictionary<string, object> Builds(List<Bit> bits)
    {
        HashSet<string> slots = Set("loadouts.slots"), classes = Set("loadouts.classes");
        var stats = Scrapers.Get("loadouts.stats") as Dictionary<string, object>;
        string last = Scrapers.S("loadouts.lastStat"), tag = Scrapers.S("loadouts.tag");
        List<object> found = new List<object>(), left = new List<object>(); // left: guns with a build that was not understood
        for (int i = 0; i < bits.Count; i++)
        {
            if (bits[i].Gun == null || i + 2 >= bits.Count || bits[i + 1].Text == null) continue;
            string slug = bits[i].Gun, name = bits[i + 1].Text;
            int j = i + 2;
            var special = bits[j].Text == tag;
            if (special) j++;
            var known = j < bits.Count && bits[j].Text != null && classes.Contains(bits[j].Text);
            // Slots or figures right after the link: a build. Otherwise it is a link in a menu.
            if (!known && !bits.Skip(i + 1).Take(8).TakeWhile(x => x.Text != null).Any(x => slots.Contains(x.Text) && x.Text != tag || stats.ContainsKey(x.Text))) continue;
            var cls = known ? bits[j++].Text : "";
            var b = known ? Build(bits, ref j, slots, stats, last) : null;
            if (b == null) { left.Add(slug); continue; }
            b["gun"] = name; b["slug"] = slug; b["cls"] = cls; b["apex"] = special;
            found.Add(b);
            i = j - 1;
        }
        return found.Count >= Scrapers.N("loadouts.fewest") && found.Count * 10 >= (found.Count + left.Count) * 8 ? J.O("builds", found.ToArray(), "left", left.ToArray()) as Dictionary<string, object> : null;
    }

    static Dictionary<string, object> Gun(List<Bit> bits, string slug)
    {
        HashSet<string> slots = Set("loadouts.slots"), classes = Set("loadouts.classes");
        var stats = Scrapers.Get("loadouts.stats") as Dictionary<string, object>;
        var last = Scrapers.S("loadouts.lastStat");
        Regex head = Rx("loadouts.gunBuilds"), number = Rx("loadouts.gunNumber");
        int at = bits.FindIndex(b => b.Text != null && head.IsMatch(b.Text));
        if (at < 0) return null;
        var top = string.Join(" ", bits.Take(at).Where(b => b.Text != null).Select(b => b.Text));
        var found = new List<object>();
        int seen = 0;
        var under = Rx("loadouts.gunParts");
        int end = bits.FindIndex(at, b => b.Text != null && under.IsMatch(b.Text));
        // A build starts at its number ("#1") and nowhere else, so one that is not understood is left out from its first slot on.
        for (int i = at; i + 1 < (end < 0 ? bits.Count : end); i++)
        {
            if (bits[i].Text == null || !number.IsMatch(bits[i].Text)) continue;
            seen++;
            int next = i + 1;
            var b = Build(bits, ref next, slots, stats, last);
            if (b != null) found.Add(b);
        }
        // Everything that fits it, the most used first: number, name, slot, share.
        var fits = new List<object>();
        for (int i = end; end >= 0 && i + 3 < bits.Count && fits.Count < 120; i++)
            if (bits[i].Text == (fits.Count + 1).ToString() && bits[i + 1].Text != null && bits[i + 2].Text != null && slots.Contains(bits[i + 2].Text) && (bits[i + 3].Text ?? "").EndsWith("%"))
            { fits.Add(new object[] { bits[i + 2].Text, bits[i + 1].Text }); i += 3; }
        var share = Num(First("loadouts.gunShare", top));
        if (found.Count == 0 || found.Count * 10 < seen * 8 || share == null) return null;
        var cls = bits.Take(at).Where(b => b.Text != null && classes.Contains(b.Text)).Select(b => b.Text).LastOrDefault() ?? "";
        return J.O("slug", slug, "gun", head.Match(bits[at].Text).Groups[1].Value.Trim(), "cls", cls, "builds", found.ToArray(), "fits", fits.ToArray(), "tier", First("loadouts.gunTier", top), "rank", Num(First("loadouts.gunRank", top)), "of", Num(First("loadouts.gunOf", top)),
            "share", share, "kd", Num(First("loadouts.gunKd", top)), "acc", Num(First("loadouts.gunAcc", top)), "players", Num(First("loadouts.gunPlayers", top)),
            "change", First("loadouts.gunChange", top), "changed", First("loadouts.gunChanged", top)) as Dictionary<string, object>;
    }

    // Every gun with its tier: a table whose cells each link to the gun.
    static Dictionary<string, object> Guns(List<Bit> bits)
    {
        var classes = Set("loadouts.classes");
        string tag = Scrapers.S("loadouts.tag");
        var tier = Rx("loadouts.tier");
        var found = new List<object>();
        string slug = null; var row = new List<string>();
        Action end = () =>
        {
            var c = row.FindIndex(x => classes.Contains(x));
            if (slug != null && c > 0)
            {
                var special = row[c - 1] == tag;
                var name = row[special ? c - 2 >= 0 ? c - 2 : 0 : c - 1];
                var after = row.Skip(c + 1).ToList(); // share, its change (not always there), K/D, accuracy...
                if (after.Count > 2 && !after[2].EndsWith("%")) after.RemoveAt(1);
                if (after.Count > 1 && Num(after[0]) != null && !found.Any(f => J.S(f, "slug") == slug && J.B(f, "apex") == special))
                    found.Add(J.O("slug", slug, "gun", name, "cls", row[c], "apex", special, "tier", row.Take(c - 1).LastOrDefault(x => tier.IsMatch(x)) ?? "", "share", Num(after[0]), "kd", Num(after[1])));
            }
            row.Clear();
        };
        foreach (var b in bits)
        {
            if (b.Text != null) { if (slug != null && row.Count < 40) row.Add(b.Text); continue; }
            if (b.Gun == slug) continue;
            end();
            slug = b.Gun;
        }
        end();
        return found.Count >= Scrapers.N("loadouts.fewest") ? J.O("guns", found.ToArray()) as Dictionary<string, object> : null;
    }

    static HashSet<string> Set(string path) { return new HashSet<string>(Scrapers.Strings(path)); }
}

// ---------- Keyboard add-in: the top build, or the first of My loadouts, with its attachments ----------
partial class CenterpieceService
{
    static void RegisterLoadouts()
    {
        Func<AddinContext, object> pick = c =>
        {
            var from = c.Opt("from");
            if (from == "" || from == "mine") return J.A(c.Snap("loadouts"), "mine").FirstOrDefault();
            return LoadoutService.Instance == null ? null : J.A(LoadoutService.Instance.Kept(from), "builds").FirstOrDefault();
        };
        Func<object, string[]> parts = b => J.A(b, "parts").Select(x => x as object[]).Where(x => x != null && x.Length > 1).Select(x => Convert.ToString(x[1])).ToArray();
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "loadouts", Name = "COD loadout", Group = "Games", W = 420, H = 156, Wants = new[] { "loadouts" },
            Options = new[] { new[] { "from", "Show", "mine", "First of My loadouts", "wz", "Top build: Warzone", "br", "Top build: Battle Royale", "res", "Top build: Resurgence", "mw", "Top build: Multiplayer" } },
            Model = c => { var b = pick(c); return b == null ? "none|" + c.Opt("from") : J.S(b, "name") + "|" + J.S(b, "gun") + "|" + J.S(b, "cls") + "|" + string.Join("|", parts(b)); },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var b = pick(c);
                if (b == null) { c.Text(g, c.Opt("from") == "" || c.Opt("from") == "mine" ? "Star a build on the COD loadouts tile" : "Reading the builds...", 12, FontStyle.Regular, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                var all = parts(b);
                float pad = 10, w = r.Width - pad * 2, big = Math.Max(14, Math.Min(26, r.Height * 0.17f));
                var name = J.S(b, "name");
                c.Text(g, name == "" ? J.S(b, "gun") : name, big, FontStyle.Bold, t.Accent, new RectangleF(r.X + pad, r.Y + pad * 0.6f, w, big * 1.4f), StringAlignment.Near);
                float y = r.Y + pad * 0.6f + big * 1.45f, left = r.Bottom - pad * 0.6f - y;
                int rows = Math.Max(1, (all.Length + 1) / 2);
                float line = Math.Min(24, left / rows), small = Math.Max(9, Math.Min(15, line * 0.62f));
                for (int n = 0; n < all.Length; n++)
                    c.Text(g, all[n], small, FontStyle.Regular, t.Text, new RectangleF(r.X + pad + (n % 2) * w / 2, y + (n / 2) * line, w / 2 - 6, line), StringAlignment.Near);
            }
        });
    }
}

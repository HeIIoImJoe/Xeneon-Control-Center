using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Xml;
using Microsoft.Win32;

// ---------- Games: Steam and Xbox games on this PC, plus PC Game Pass, to launch, install and close ----------
// Everything works from what Steam and Windows keep on disk. A Steam Web API key (optional) adds the profile,
// every owned game with play time, and friends playing.

class GamesService : Service
{
    static readonly string prefsFile = Path.Combine(Store.Dir, "games.json");
    static readonly string catalogFile = Path.Combine(Store.Dir, "games-catalog.json");
    const string SteamCdn = "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/";
    const string PassList = "fdd9e2a7-0fee-49f6-ad69-4354098401ff"; // "All PC games" in PC Game Pass
    const string LeavingList = "cc7fc951-d00f-410e-9e02-5e4628e04163"; // "Leaving soon", every platform; it gives no date

    readonly object gate = new object();
    Dictionary<string, object> prefs;
    Dictionary<string, object> catalog; // Microsoft Store details by product id: { title, poster, at }
    List<Dictionary<string, object>> library = new List<Dictionary<string, object>>();
    string libraryText = "";
    long rev = 1;
    DateTime builtAt = DateTime.MinValue, passAt = DateTime.MinValue, webAt = DateTime.MinValue;
    string[] passIds = new string[0], leavingIds = new string[0];
    volatile bool building, known; // known: the library was built once since the start, so what runs can be told
    Dictionary<string, object> profile; // from the Steam Web API, when there is a key
    object[] friendsOnline = new object[0]; // everyone on your Steam friends list who is online
    Dictionary<string, object[]> friendsIn = new Dictionary<string, object[]>(); // appid -> friends playing it
    Dictionary<string, Dictionary<string, object>> owned = new Dictionary<string, Dictionary<string, object>>(); // from the Web API
    string problem = "";

    public GamesService() : base("games", 3000)
    {
        prefs = Load(prefsFile) ?? new Dictionary<string, object>();
        catalog = Load(catalogFile) ?? new Dictionary<string, object>();
        var pass = J.Get(catalog, "_pass") as Dictionary<string, object>;
        if (pass != null) { passIds = J.A(pass, "ids").Select(x => Convert.ToString(x)).ToArray(); leavingIds = J.A(pass, "leaving").Select(x => Convert.ToString(x)).ToArray(); passAt = new DateTime(1970, 1, 1).AddMilliseconds(J.N(pass, "at")); }
        var xl = J.Get(catalog, "_xboxlib") as Dictionary<string, object>;
        if (xl != null && Store.Secret("xboxRefresh") != "")
        {
            xboxLib = J.A(xl, "games").OfType<Dictionary<string, object>>().ToList();
            xboxAt = new DateTime(1970, 1, 1).AddMilliseconds(J.N(xl, "at"));
        }
        var epic = J.Get(catalog, "_epic") as Dictionary<string, object>;
        if (epic != null && Store.Secret("epicRefresh") != "")
        {
            epicOwned = J.A(epic, "games").OfType<Dictionary<string, object>>().ToList();
            epicAt = new DateTime(1970, 1, 1).AddMilliseconds(J.N(epic, "at"));
        }
    }

    static Dictionary<string, object> Load(string file)
    {
        try { return File.Exists(file) ? J.Parse(File.ReadAllText(file)) as Dictionary<string, object> : null; }
        catch (Exception e) { Log.Write("games: could not read " + Path.GetFileName(file) + ": " + e.Message); return null; }
    }

    static void SaveFile(string file, object data)
    {
        try { File.WriteAllText(file + ".new", J.Text(data)); if (File.Exists(file)) File.Replace(file + ".new", file, null); else File.Move(file + ".new", file); }
        catch (Exception e) { Log.Write("games: could not save " + Path.GetFileName(file) + ": " + e.Message); }
    }

    static double Ms(DateTime t) { return (t.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds; }
    List<string> Pref(string name) { return J.A(prefs, name).Select(x => Convert.ToString(x)).ToList(); }
    bool Setting(string name, bool fallback) { var v = J.Get(prefs, "settings." + name); return v is bool ? (bool)v : fallback; }

    // ---------- The small part, sent with every update ----------

    protected override object Read()
    {
        if (!building && ((DateTime.Now - builtAt).TotalSeconds > 20 || library.Count == 0))
        {
            building = true;
            Task.Run(() => { try { Build(); } catch (Exception e) { Log.Write("games: " + e); } finally { building = false; } });
        }
        var steam = Steam.Path();
        string running = "";
        using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam"))
            if (k != null) { var id = Convert.ToString(k.GetValue("RunningAppID")); if (id != "" && id != "0") running = "steam:" + id; }
        var runningList = new List<string>();
        if (running != "") runningList.Add(running);
        runningList.AddRange(FolderRunning());
        lock (gate)
            return J.O("rev", rev, "running", known ? runningList.Distinct().ToArray() : null, "downloads", Steam.Downloads(steam).ToArray(),
                "steam", J.O("found", steam != null, "user", Steam.User(steam), "key", Store.Secret("steamKey") != "", "profile", profile),
                "fav", Pref("fav").ToArray(), "hidden", Pref("hidden").ToArray(), "cats", J.Get(prefs, "cats") ?? new Dictionary<string, object>(),
                "recent", Pref("recent").ToArray(), "settings", J.O("pass", Setting("pass", true), "uninstalled", Setting("uninstalled", true), "free", Setting("free", true), "bnet", Setting("bnet", true), "leaving", Setting("leaving", false)),
                "notes", J.Get(prefs, "notes") ?? new Dictionary<string, object>(), "pins", J.Get(prefs, "pins") ?? new Dictionary<string, object>(),
                "added", customAdded, "accounts", Accounts.Get(),"xboxLive", J.O("signedIn", Store.Secret("xboxRefresh") != "", "name", J.S(prefs, "xboxName"), "games", xboxLib.Count,
                    "owned", xboxLib.Count(g => J.B(g, "owned")), "pending", xboxPending, "problem", xboxProblem),
"epic", J.O("signedIn", Store.Secret("epicRefresh") != "", "name", J.S(prefs, "epicName"), "games", epicOwned.Count, "problem", epicProblem),
                "friendsOnline", friendsOnline, "problem", problem);
    }

    // ---------- The library: built in the background, fetched by the panel when rev changes ----------

    void Build()
    {
        var steam = Steam.Path();
        var list = new List<Dictionary<string, object>>();
        var seen = new HashSet<string>();
        Accounts.Refresh();
        if (steam != null)
        {
            var installed = Steam.Installed(steam);
            var played = Steam.Played(steam);
            var names = Steam.Names(steam);
            Dictionary<string, Dictionary<string, object>> web;
            lock (gate) web = new Dictionary<string, Dictionary<string, object>>(owned);
            var ids = new HashSet<string>(installed.Keys);
            ids.UnionWith(web.Keys);
            ids.UnionWith(played.Keys.Where(names.ContainsKey));
            ids.UnionWith(Steam.Cached(steam).Where(names.ContainsKey));
            foreach (var id in ids)
            {
                Dictionary<string, object> acf; installed.TryGetValue(id, out acf);
                Dictionary<string, object> w; web.TryGetValue(id, out w);
                double[] p; played.TryGetValue(id, out p);
                var name = acf != null ? J.S(acf, "name") : w != null ? J.S(w, "name") : names.ContainsKey(id) ? names[id] : "";
                if (name == "" || name.StartsWith("Steamworks Common", StringComparison.OrdinalIgnoreCase) || name.StartsWith("Proton ", StringComparison.Ordinal)) continue;
                double last = Math.Max(p != null ? p[0] * 1000 : 0, w != null ? J.N(w, "rtime_last_played") * 1000 : 0);
                double minutes = Math.Max(p != null ? p[1] : 0, w != null ? J.N(w, "playtime_forever") : 0);
                list.Add(J.O("key", "steam:" + id, "source", "steam", "id", id, "name", name, "art", SteamCdn + id + "/library_600x900.jpg",
                    "wide", SteamCdn + id + "/header.jpg", "installed", acf != null && (J.N(acf, "StateFlags") % 8 >= 4), "size", acf != null ? J.N(acf, "SizeOnDisk") : 0,
                    "last", last, "minutes", minutes));
                seen.Add("steam:" + id);
            }
        }
        // Xbox (Microsoft Store) games installed on this PC.
        var xbox = Xbox.Installed();
        foreach (var g in xbox)
        {
            var c = Details(J.S(g, "store"));
            g["art"] = c != null ? J.S(c, "poster") : "";
            g["wide"] = c != null ? J.S(c, "hero") : "";
            if (c != null && J.S(c, "title") != "") g["name"] = J.S(c, "title");
            g["pass"] = passIds.Contains(J.S(g, "store"));
            if (Setting("leaving", false) && leavingIds.Contains(J.S(g, "store"))) g["leaving"] = true;
            list.Add(g);
        }
        // Xbox games the account owns or has played that run on PC (signed in): installed ones get their last-played
        // time, the rest are listed to install from the Xbox app.
        List<Dictionary<string, object>> xlib;
        lock (gate) xlib = xboxLib.ToList();
        var mineXbox = new HashSet<string>();
        if (xlib.Count > 0)
        {
            Prefetch(xlib.Select(g => J.S(g, "id")).ToArray());
            foreach (var x in xlib)
            {
                var id = J.S(x, "id");
                var onPc = xbox.FirstOrDefault(g => J.S(g, "store") == id);
                if (onPc != null) { onPc["last"] = J.N(x, "last"); continue; }
                var c = Details(id);
                if (c == null || J.S(c, "title") == "") continue;
                var storePc = !(J.Get(c, "pc") is bool) || (bool)J.Get(c, "pc");
                if (J.B(x, "owned") ? !storePc && !J.B(x, "pc") : !J.B(x, "pc")) continue; // console-only: nothing to install here
                mineXbox.Add(id);
                list.Add(J.O("key", "xboxlib:" + id, "source", "xbox", "id", id, "store", id, "name", J.S(c, "title"), "art", J.S(c, "poster"), "wide", J.S(c, "hero"),
                    "installed", false, "owned", J.B(x, "owned"), "pass", passIds.Contains(id), "last", J.N(x, "last"), "minutes", 0));
            }
        }
        if (Setting("pass", true) || Setting("leaving", false)) if ((DateTime.UtcNow - passAt).TotalHours > 20) RefreshPass();
        // PC Game Pass: what is in it, minus what is already installed or listed as yours.
        if (Setting("pass", true))
        {
            var have = new HashSet<string>(xbox.Select(g => J.S(g, "store")));
            have.UnionWith(mineXbox);
            Prefetch(passIds.Where(id => !have.Contains(id)).ToArray());
            foreach (var id in passIds)
            {
                if (have.Contains(id)) continue;
                var c = Details(id);
                if (c == null || J.S(c, "title") == "") continue;
                list.Add(J.O("key", "pass:" + id, "source", "pass", "id", id, "store", id, "name", J.S(c, "title"), "art", J.S(c, "poster"), "wide", J.S(c, "hero"),
                    "installed", false, "pass", true, "last", 0, "minutes", 0));
                if (Setting("leaving", false) && leavingIds.Contains(id)) list[list.Count - 1]["leaving"] = true;
            }
        }
        // Epic Games Store and Battle.net games installed on this PC; then the Epic games you own (signed in) and
        // Battle.net's games, to install; then Epic's free games.
        var local = Epic.Installed().Concat(BattleNet.Installed()).ToList();
        var here = new HashSet<string>(local.Select(g => J.S(g, "key")));
        List<Dictionary<string, object>> mine;
        lock (gate) mine = epicOwned.Select(g => new Dictionary<string, object>(g)).ToList();
        if (Setting("bnet", true)) mine.AddRange(BattleNet.Catalogue());
        foreach (var g in local.Concat(mine.Where(g => !here.Contains(J.S(g, "key")))))
        {
            if (J.S(g, "art") == "" && !J.B(g, "catalogue")) { var a = SteamArt(J.S(g, "name")); if (a != null) { g["art"] = a[0]; g["wide"] = a[1]; } }
            list.Add(g);
        }
        if (Setting("free", true))
        {
            if ((DateTime.UtcNow - freeAt).TotalHours > 6) RefreshFree();
            lock (gate) list.AddRange(free.Select(f => new Dictionary<string, object>(f)));
        }
        // Games added by hand: any .exe, with a cover found by name (or a picture chosen for it).
        List<KeyValuePair<string, object>> customs;
        lock (gate) customs = (J.Get(prefs, "customGames") as Dictionary<string, object> ?? new Dictionary<string, object>()).ToList();
        foreach (var kv in customs)
        {
            var c = kv.Key;
            var g = kv.Value as Dictionary<string, object>;
            if (g == null) continue;
            var exe = J.S(g, "exe");
            string art = "", wide = "";
            if (J.S(g, "cover") != "") art = "localart:" + J.S(g, "cover");
            else { var a = SteamArt(J.S(g, "name")); if (a != null) { art = a[0]; wide = a[1]; } }
            list.Add(J.O("key", "custom:" + c, "source", "custom", "id", c, "name", J.S(g, "name"), "exe", exe, "guessed", J.B(g, "guessed"),
                "installed", File.Exists(exe), "folders", new object[] { Path.GetDirectoryName(exe).TrimEnd('\\') + "\\" },
                "art", art, "wide", wide, "last", J.N(g, "last"), "minutes", 0));
        }
        // Friends playing (Web API).
        lock (gate)
            foreach (var g in list)
            {
                object[] f;
                if (J.S(g, "source") == "steam" && friendsIn.TryGetValue(J.S(g, "id"), out f)) g["friends"] = f;
            }
        list = list.OrderBy(g => J.S(g, "name"), StringComparer.CurrentCultureIgnoreCase).ToList();
        var text = J.Text(list);
        lock (gate)
        {
            if (text != libraryText) { libraryText = text; library = list; rev++; }
            builtAt = DateTime.Now;
            known = true;
        }
        if (Store.Secret("steamKey") != "" && (DateTime.Now - webAt).TotalSeconds > 60) { webAt = DateTime.Now; WebApi(steam); }
        if (Store.Secret("epicRefresh") != "" && (DateTime.UtcNow - epicAt).TotalHours > 6) RefreshEpic();
        if (Store.Secret("xboxRefresh") != "" && (DateTime.UtcNow - xboxAt).TotalHours > 6) RefreshXbox();
    }

    // ---------- Xbox: the games the Microsoft account owns and has played, after signing in once ----------

    List<Dictionary<string, object>> xboxLib = new List<Dictionary<string, object>>(); // { id, last, owned, pc }
    DateTime xboxAt = DateTime.MinValue;
    string xboxProblem = "";
    Dictionary<string, object> xboxPending; // { code, url, until } while the person signs in
    XboxLive xbl;

    XboxLive Xbl()
    {
        if (xbl != null) return xbl;
        var k = Store.Secret("xboxKey");
        try { xbl = new XboxLive(k == "" ? null : Convert.FromBase64String(k)); }
        catch (Exception) { xbl = new XboxLive(null); k = ""; }
        if (k == "") Store.SetSecret("xboxKey", Convert.ToBase64String(xbl.PrivateKey()));
        return xbl;
    }

    void RefreshXbox()
    {
        xboxAt = DateTime.UtcNow;
        var refresh = Store.Secret("xboxRefresh");
        if (refresh == "") return;
        Dictionary<string, object> t;
        try { t = XboxLive.Refresh(refresh); }
        catch (HttpFail e)
        {
            if (e.Status == 400 || e.Status == 401) { SignOutXbox(); xboxProblem = "Microsoft signed you out. Sign in again in Games settings."; }
            else { xboxProblem = "Microsoft did not answer: " + e.Message; xboxAt = DateTime.UtcNow.AddHours(-5); }
            return;
        }
        catch (Exception e) { xboxProblem = "Microsoft did not answer: " + e.Message; xboxAt = DateTime.UtcNow.AddHours(-5); return; }
        if (J.S(t, "refresh_token") != "") Store.SetSecret("xboxRefresh", J.S(t, "refresh_token"));
        try
        {
            var x = Xbl();
            var device = x.DeviceToken();
            var user = x.UserToken(J.S(t, "access_token"));
            var live = x.Xsts(user, device, "http://xboxlive.com");
            var games = new Dictionary<string, Dictionary<string, object>>();
            var notes = new List<string>();
            try
            {
                foreach (var p in x.Played(live)) if (!games.ContainsKey(J.S(p, "id"))) games[J.S(p, "id")] = J.O("id", J.S(p, "id"), "last", J.N(p, "last"), "owned", false, "pc", J.B(p, "pc"));
            }
            catch (Exception e) { notes.Add("play history: " + e.Message); }
            int owned = 0;
            try
            {
                var licensing = x.Xsts(user, device, "http://licensing.xboxlive.com");
                foreach (var id in x.Owned(licensing))
                {
                    owned++;
                    Dictionary<string, object> g;
                    if (games.TryGetValue(id, out g)) g["owned"] = true; else games[id] = J.O("id", id, "last", 0, "owned", true, "pc", false);
                }
            }
            catch (Exception e) { notes.Add("owned games: " + e.Message); }
            Log.Write("games: Xbox library: " + games.Count + " games (" + owned + " owned)" + (notes.Count > 0 ? "; " + string.Join("; ", notes) : ""));
            var list = games.Values.ToList();
            lock (gate)
            {
                xboxLib = list;
                prefs["xboxName"] = J.S(live, "gamertag");
                catalog["_xboxlib"] = J.O("games", list.ToArray(), "at", Ms(xboxAt));
                SaveFile(catalogFile, catalog); SaveFile(prefsFile, prefs);
            }
            xboxProblem = list.Count == 0 && notes.Count > 0 ? "Xbox: " + string.Join("; ", notes) : "";
            if (notes.Count > 0) xboxAt = DateTime.UtcNow.AddHours(-5.75); // part of it failed: try again in 15 minutes
            builtAt = DateTime.MinValue;
        }
        catch (Exception e) { xboxProblem = "Xbox Live: " + e.Message; xboxAt = DateTime.UtcNow.AddHours(-5); Log.Write("games: Xbox Live: " + e.Message); }
    }

    void SignOutXbox()
    {
        Store.SetSecret("xboxRefresh", "");
        lock (gate)
        {
            xboxLib = new List<Dictionary<string, object>>();
            catalog.Remove("_xboxlib"); prefs.Remove("xboxName");
            SaveFile(catalogFile, catalog); SaveFile(prefsFile, prefs);
        }
        builtAt = DateTime.MinValue;
    }

    // ---------- A game's details for its card: from its own store, else the same game on Steam; kept for a month ----------

    static readonly string infoFile = Path.Combine(Store.Dir, "games-info.json");
    Dictionary<string, object> infos;

    object Info(Dictionary<string, object> game)
    {
        var key = J.S(game, "key");
        lock (gate)
        {
            if (infos == null) infos = Load(infoFile) ?? new Dictionary<string, object>();
            object had;
            if (infos.TryGetValue(key, out had) && (DateTime.UtcNow - new DateTime(1970, 1, 1).AddMilliseconds(J.N(had, "at"))).TotalDays < 30) return had;
        }
        Dictionary<string, object> info = null;
        bool failed = false;
        try
        {
            var source = J.S(game, "source");
            if (source == "steam") info = SteamInfo(J.S(game, "id"));
            else if ((source == "xbox" || source == "pass") && J.S(game, "store") != "") info = StoreInfo(J.S(game, "store"));
            else if (source == "free") info = FreeInfo(J.S(game, "id"));
            else if (source == "epic" && J.S(game, "item") != "")
                lock (gate)
                {
                    var it = J.Get(catalog, "epicitem:" + J.S(game, "item")) as Dictionary<string, object>;
                    if (it != null && J.S(it, "about") != "") info = J.O("about", J.S(it, "about"), "developer", J.S(it, "developer"), "from", "Epic Games Store");
                }
            if (info == null || J.S(info, "about") == "")
            {
                var steamId = SteamIdFor(J.S(game, "name"));
                if (steamId != "") { var s = SteamInfo(steamId); if (s != null) { s["from"] = "Steam"; info = s; } }
            }
        }
        catch (Exception e) { failed = true; Log.Write("games: details for " + J.S(game, "name") + ": " + e.Message); }
        if (failed && (info == null || J.S(info, "about") == "")) return info ?? J.O("about", ""); // asked again next time, not in a month
        if (info == null) info = J.O("about", "");
        info["at"] = Ms(DateTime.UtcNow);
        lock (gate) { infos[key] = info; SaveFile(infoFile, infos); }
        return info;
    }

    // Every achievement of a Steam game, for the list you open from its card: what is left, how, and how many players have it.
    // Two requests; the share of players is kept for a day, your own progress for four minutes. The pinned ones come first.
    readonly Dictionary<string, object> hunts = new Dictionary<string, object>(), shares = new Dictionary<string, object>();

    object Hunt(Dictionary<string, object> game)
    {
        string key = J.S(game, "key"), id = J.S(game, "id"), apiKey = Store.Secret("steamKey");
        if (J.S(game, "source") != "steam" || !System.Text.RegularExpressions.Regex.IsMatch(id, @"^\d{1,10}$")) return J.O("error", "Only Steam games have a list to show.");
        if (apiKey == "") return J.O("error", "This needs your Steam Web API key. Add it in Games settings.");
        object had, share;
        lock (gate) { if (hunts.TryGetValue(key, out had) && Ms(DateTime.UtcNow) - J.N(had, "at") < 4 * 60000) return had; shares.TryGetValue(key, out share); }
        var me = Steam.SteamId(Steam.Path());
        if (me == "") return J.O("error", "Steam has nobody signed in on this PC.");
        string mine;
        try { mine = Web.Send("GET", "https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v1/?key=" + apiKey + "&steamid=" + me + "&appid=" + id + "&l=english", null, "application/json", null, 10000); }
        catch (HttpFail) { return J.O("error", "Steam gave no achievements for this game. Your game details may be set to private on Steam."); }
        catch (Exception) { return J.O("error", "Steam did not answer. Try again in a moment."); }
        if (share == null || Ms(DateTime.UtcNow) - J.N(share, "at") > 24 * 3600000.0)
            try
            {
                share = J.O("at", Ms(DateTime.UtcNow), "text", Web.Send("GET", "https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/?gameid=" + id, null, "application/json", null, 10000));
                lock (gate) shares[key] = share;
            }
            catch (Exception) { }
        var r = J.O("at", Ms(DateTime.UtcNow), "all", HuntOf(mine, J.S(share, "text")));
        lock (gate) hunts[key] = r;
        return r;
    }

    // Not done yet first, the ones most players have at the top. share is -1 when it is not known.
    internal static object[] HuntOf(string mine, string share)
    {
        var part = new Dictionary<string, double>();
        if (share != "") foreach (var x in J.A(J.Parse(share), "achievementpercentages.achievements")) { double n; if (double.TryParse(Convert.ToString(J.Get(x, "percent"), CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out n)) part[J.S(x, "name")] = n; }
        return J.A(J.Parse(mine), "playerstats.achievements").Select(x => new { id = J.S(x, "apiname"), x, done = J.N(x, "achieved") > 0 })
            .Select(x => new { x.id, x.x, x.done, share = part.ContainsKey(x.id) ? Math.Round(part[x.id], 1) : -1 })
            .OrderBy(x => x.done ? 1 : 0).ThenByDescending(x => x.done ? J.N(x.x, "unlocktime") : x.share)
            .Select(x => (object)J.O("id", x.id, "name", J.S(x.x, "name") != "" ? J.S(x.x, "name") : x.id, "how", J.S(x.x, "description"), "share", x.share, "done", x.done, "at", J.N(x.x, "unlocktime") * 1000)).ToArray();
    }

    // Your own words, or up to three pinned achievements, for one game: { game key: value } in the settings file.
    void Keep(string list, string key, object value)
    {
        lock (gate)
        {
            var all = new Dictionary<string, object>(J.Get(prefs, list) as Dictionary<string, object> ?? new Dictionary<string, object>());
            if (value == null) all.Remove(key); else all[key] = value;
            prefs[list] = all;
            SaveFile(prefsFile, prefs);
        }
    }

    // A Steam game's news and, with a Web API key, your achievements: asked for when its card opens, kept 15 minutes.
    readonly Dictionary<string, object> mores = new Dictionary<string, object>();

    object More(Dictionary<string, object> game)
    {
        var key = J.S(game, "key");
        var id = J.S(game, "id");
        if (J.S(game, "source") != "steam" || !System.Text.RegularExpressions.Regex.IsMatch(id, @"^\d{1,10}$")) return null;
        object had;
        lock (gate) if (mores.TryGetValue(key, out had) && Ms(DateTime.UtcNow) - J.N(had, "at") < 15 * 60000) return had;
        object news = null, done = null;
        bool failed = false;
        try { news = NewsOf(Web.Send("GET", "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=" + id + "&count=3&maxlength=160", null, "application/json", null, 10000)); }
        catch (Exception) { failed = true; }
        var apiKey = Store.Secret("steamKey");
        var me = apiKey == "" ? "" : Steam.SteamId(Steam.Path());
        if (me != "")
            try { done = AchievementsOf(Web.Send("GET", "https://api.steampowered.com/ISteamUserStats/GetPlayerAchievements/v1/?key=" + apiKey + "&steamid=" + me + "&appid=" + id + "&l=english", null, "application/json", null, 10000)); }
            catch (HttpFail) { } // a game without achievements, or a private profile
            catch (Exception) { failed = true; }
        var more = J.O("news", news, "achievements", done, "at", Ms(DateTime.UtcNow));
        lock (gate) { if (failed) mores.Remove(key); if (!failed || news != null) mores[key] = more; }
        if (failed) more["at"] = 0; // asked again next time
        return more;
    }

    internal static object NewsOf(string text)
    {
        return J.A(J.Parse(text), "appnews.newsitems").Where(n => J.S(n, "url").StartsWith("https://") && J.S(n, "title") != "").Take(3)
            .Select(n => (object)J.O("title", J.S(n, "title"), "link", J.S(n, "url"), "at", J.N(n, "date") * 1000, "update", J.A(n, "tags").Any(x => Convert.ToString(x) == "patchnotes"))).ToArray();
    }

    // How many are unlocked, and the last three with their names. Null for a game that has none.
    internal static object AchievementsOf(string text)
    {
        var all = J.A(J.Parse(text), "playerstats.achievements");
        if (all.Length == 0) return null;
        var got = all.Where(x => J.N(x, "achieved") > 0).ToList();
        return J.O("done", got.Count, "total", all.Length, "last", got.Where(x => J.S(x, "name") != "").OrderByDescending(x => J.N(x, "unlocktime")).Take(3)
            .Select(x => (object)J.O("name", J.S(x, "name"), "at", J.N(x, "unlocktime") * 1000)).ToArray());
    }

    static string Plain(string html)
    {
        var s = System.Text.RegularExpressions.Regex.Replace(html ?? "", @"<br\s*/?>|</p>|</li>", "\n", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        s = System.Text.RegularExpressions.Regex.Replace(s, "<[^>]+>", "");
        s = System.Net.WebUtility.HtmlDecode(s);
        s = System.Text.RegularExpressions.Regex.Replace(s, @"[ \t]+", " ");
        s = System.Text.RegularExpressions.Regex.Replace(s, @"\s*\n\s*(\n\s*)+", "\n\n").Trim();
        return s.Length > 1200 ? s.Substring(0, 1200).TrimEnd() + "..." : s;
    }

    static Dictionary<string, object> SteamInfo(string id)
    {
        var d = J.Parse(Web.Send("GET", "https://store.steampowered.com/api/appdetails?appids=" + id + "&l=english&cc=" + RegionInfo.CurrentRegion.TwoLetterISORegionName, null, "application/json", null, 10000));
        var x = J.Get(d, id + ".data");
        if (x == null) return null;
        var about = J.S(x, "short_description");
        if (about == "") about = J.S(x, "about_the_game");
        return J.O("about", Plain(about), "developer", string.Join(", ", J.A(x, "developers").Select(Convert.ToString)), "publisher", string.Join(", ", J.A(x, "publishers").Select(Convert.ToString)),
            "released", J.S(x, "release_date.date"), "genres", string.Join(", ", J.A(x, "genres").Select(g => J.S(g, "description")).Take(4)),
            "score", J.N(x, "metacritic.score"), "from", "Steam");
    }

    static Dictionary<string, object> StoreInfo(string id)
    {
        var d = J.Parse(Web.Send("GET", "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + id + "&market=" + RegionInfo.CurrentRegion.TwoLetterISORegionName + "&languages=" + CultureInfo.CurrentUICulture.Name + ",en-us", null, "application/json", null, 10000));
        var p = J.A(d, "Products").FirstOrDefault();
        if (p == null) return null;
        var about = J.S(p, "LocalizedProperties.0.ShortDescription");
        if (about == "") about = J.S(p, "LocalizedProperties.0.ProductDescription");
        DateTime when;
        var released = DateTime.TryParse(J.S(p, "MarketProperties.0.OriginalReleaseDate"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out when) && when.Year > 1980 ? when.ToString("d MMM yyyy", CultureInfo.CurrentCulture) : "";
        var genres = J.A(p, "Properties.Categories").Select(Convert.ToString).ToList();
        if (genres.Count == 0 && J.S(p, "Properties.Category") != "") genres.Add(J.S(p, "Properties.Category"));
        return J.O("about", Plain(about), "developer", J.S(p, "LocalizedProperties.0.DeveloperName"), "publisher", J.S(p, "LocalizedProperties.0.PublisherName"),
            "released", released, "genres", string.Join(", ", genres.Take(4)), "from", "Microsoft Store");
    }

    Dictionary<string, object> FreeInfo(string id)
    {
        Dictionary<string, object> f;
        lock (gate) f = free.FirstOrDefault(x => J.S(x, "id") == id);
        return f == null || J.S(f, "about") == "" ? null : J.O("about", J.S(f, "about"), "publisher", J.S(f, "seller"), "from", "Epic Games Store");
    }

    // The Steam app with this name, from the picture search's cache (or a new search).
    // Stricter than the picture search: the Steam name must be this name, or this name followed by more (an edition).
    string SteamIdFor(string name)
    {
        if (name == "") return "";
        var key = "steaminfo:" + name.ToLowerInvariant();
        lock (gate)
        {
            var c = J.Get(catalog, key) as Dictionary<string, object>;
            if (c != null && (DateTime.UtcNow - new DateTime(1970, 1, 1).AddMilliseconds(J.N(c, "at"))).TotalDays < 30) return J.S(c, "id");
        }
        Func<string, string> plain = (s) => new string(s.ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray());
        var want = plain(name);
        var d = J.Parse(Web.Send("GET", "https://store.steampowered.com/api/storesearch/?term=" + Uri.EscapeDataString(name) + "&l=english&cc=US", null, "application/json", null, 10000));
        var items = J.A(d, "items");
        var hit = items.FirstOrDefault(i => plain(J.S(i, "name")) == want) ?? items.FirstOrDefault(i => plain(J.S(i, "name")).StartsWith(want));
        var id = hit == null ? "" : J.S(hit, "id");
        lock (gate) catalog[key] = J.O("id", id, "at", Ms(DateTime.UtcNow));
        return id;
    }

    // ---------- Games added by hand ----------

    Dictionary<string, object> customAdded; // { key, at } after the last game was added, so the panel can open its card
    volatile bool picking;

    // A Windows file picker on the PC's own screen, on its own thread so nothing waits for it.
    void Pick(string title, string filter, Action<string> chosen)
    {
        if (picking) throw new ArgumentException("A window to choose a file is already open on your PC.");
        picking = true;
        var t = new Thread(() =>
        {
            try
            {
                using (var owner = new System.Windows.Forms.Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = System.Windows.Forms.FormBorderStyle.None,
                    Opacity = 0, Width = 1, Height = 1, StartPosition = System.Windows.Forms.FormStartPosition.Manual, Location = Screens.Centred(1, 1).Location })
                using (var d = new System.Windows.Forms.OpenFileDialog { Title = title, Filter = filter, CheckFileExists = true, Multiselect = false })
                {
                    owner.Show(); owner.Activate();
                    if (d.ShowDialog(owner) == System.Windows.Forms.DialogResult.OK) chosen(d.FileName);
                }
            }
            catch (Exception e) { Log.Write("games: choosing a file: " + e.Message); }
            finally { picking = false; }
        });
        t.SetApartmentState(ApartmentState.STA);
        t.IsBackground = true;
        t.Start();
    }

    void AddCustom(string exe)
    {
        bool guessed;
        var name = GuessName(exe, out guessed);
        var id = Guid.NewGuid().ToString("N").Substring(0, 12);
        lock (gate)
        {
            var all = J.Get(prefs, "customGames") as Dictionary<string, object> ?? new Dictionary<string, object>();
            var same = all.FirstOrDefault(x => J.S(x.Value, "exe").Equals(exe, StringComparison.OrdinalIgnoreCase));
            if (same.Key != null) id = same.Key;
            else all[id] = J.O("name", name, "exe", exe, "guessed", guessed, "cover", "", "last", 0);
            prefs["customGames"] = all;
            SaveFile(prefsFile, prefs);
        }
        customAdded = J.O("key", "custom:" + id, "at", Ms(DateTime.UtcNow));
        builtAt = DateTime.MinValue;
        Refresh();
    }

    // The game's name from the .exe: its product name or description, else the folder it is in. guessed: from file names only.
    static string GuessName(string exe, out bool guessed)
    {
        guessed = false;
        Func<string, string> clean = (s) => System.Text.RegularExpressions.Regex.Replace((s ?? "").Replace("™", "").Replace("®", "").Replace("©", ""), @"\s+", " ").Trim();
        Func<string, bool> plain = (s) => s != "" && !System.Text.RegularExpressions.Regex.IsMatch(s, @"^(Unreal Engine.*|Unity.*|Epic Games.*|Microsoft.*Windows.*|.*Launch(er| ?Helper).*|.*Bootstrap.*|.*Crash ?Report.*|Game|Application|.*\.exe)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        try
        {
            var v = FileVersionInfo.GetVersionInfo(exe);
            foreach (var s in new[] { clean(v.ProductName), clean(v.FileDescription) }) if (plain(s)) return s;
        }
        catch (Exception) { }
        guessed = true;
        // Skip folders engines put the .exe in (bin, Binaries\Win64, x64...).
        var dir = new DirectoryInfo(Path.GetDirectoryName(exe));
        while (dir != null && System.Text.RegularExpressions.Regex.IsMatch(dir.Name, @"^(bin|binaries|win64|win32|x64|x86|game|retail|shipping|content)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) dir = dir.Parent;
        var name = dir != null && dir.Parent != null ? dir.Name : Path.GetFileNameWithoutExtension(exe);
        name = System.Text.RegularExpressions.Regex.Replace(name, @"[-_.]+(Win64|Shipping|x64)\b", "", System.Text.RegularExpressions.RegexOptions.IgnoreCase).Replace('_', ' ');
        return clean(System.Text.RegularExpressions.Regex.Replace(name, "([a-z])([A-Z])", "$1 $2"));
    }

    Dictionary<string, object> Custom(string key)
    {
        if (!key.StartsWith("custom:")) throw new ArgumentException("That is not a game you added.");
        var g = J.Get(J.Get(prefs, "customGames"), key.Substring(7)) as Dictionary<string, object>;
        if (g == null) throw new ArgumentException("That game is no longer in the library.");
        return g;
    }

    // Shows a code for microsoft.com/link and waits (in the background) for the person to sign in there.
    object StartXboxSignIn()
    {
        var d = XboxLive.StartSignIn();
        var deviceCode = J.S(d, "device_code");
        var wait = Math.Max(5, (int)J.N(d, "interval"));
        var until = DateTime.UtcNow.AddSeconds(Math.Min(900, Math.Max(60, J.N(d, "expires_in"))));
        var pending = J.O("code", J.S(d, "user_code"), "url", J.S(d, "verification_uri"), "until", Ms(until));
        xboxPending = pending;
        Task.Run(() =>
        {
            while (DateTime.UtcNow < until && xboxPending == pending)
            {
                Thread.Sleep(wait * 1000);
                try
                {
                    var t = XboxLive.FinishSignIn(deviceCode);
                    if (t == null) continue;
                    Store.SetSecret("xboxRefresh", J.S(t, "refresh_token"));
                    xboxProblem = ""; xboxAt = DateTime.MinValue; builtAt = DateTime.MinValue;
                    break;
                }
                catch (Exception e) { xboxProblem = "Microsoft sign-in did not finish: " + e.Message; break; }
            }
            if (xboxPending == pending) xboxPending = null;
            Refresh();
        });
        return pending;
    }

    // ---------- Epic: the games you own, after signing in once (the refresh token is kept encrypted) ----------

    List<Dictionary<string, object>> epicOwned = new List<Dictionary<string, object>>();
    DateTime epicAt = DateTime.MinValue;
    string epicProblem = "";

    void RefreshEpic()
    {
        epicAt = DateTime.UtcNow;
        var refresh = Store.Secret("epicRefresh");
        if (refresh == "") return;
        try
        {
            var t = Epic.Token("refresh_token", refresh);
            Store.SetSecret("epicRefresh", J.S(t, "refresh_token"));
            lock (gate) { prefs["epicName"] = J.S(t, "displayName"); SaveFile(prefsFile, prefs); }
            var auth = "bearer " + J.S(t, "access_token");
            var list = new List<Dictionary<string, object>>();
            foreach (var r in Epic.Library(auth))
            {
                var ns = J.S(r, "namespace"); var id = J.S(r, "catalogItemId"); var app = J.S(r, "appName");
                if (ns == "" || ns == "ue" || id == "" || app == "") continue;
                var it = EpicItem(ns, id, auth);
                if (it == null || !J.B(it, "game")) continue;
                list.Add(J.O("key", "epic:" + app, "source", "epic", "id", app, "name", J.S(it, "title"), "installed", false,
                    "launch", "com.epicgames.launcher://apps/" + ns + "%3A" + id + "%3A" + app + "?action=install", "slug", J.S(it, "slug"), "item", id,
                    "art", J.S(it, "art"), "wide", J.S(it, "wide"), "last", 0, "minutes", 0));
            }
            list = list.GroupBy(g => J.S(g, "key")).Select(g => g.First()).ToList();
            lock (gate)
            {
                epicOwned = list;
                catalog["_epic"] = J.O("games", list.ToArray(), "at", Ms(epicAt));
                SaveFile(catalogFile, catalog);
            }
            epicProblem = "";
            builtAt = DateTime.MinValue;
        }
        catch (HttpFail e)
        {
            if (e.Status == 400 || e.Status == 401) { SignOutEpic(); epicProblem = "Epic signed you out. Sign in again in Games settings."; }
            else { epicProblem = "Epic did not answer: " + e.Message; epicAt = DateTime.UtcNow.AddHours(-5); }
        }
        catch (Exception e) { epicProblem = "Epic: " + e.Message; epicAt = DateTime.UtcNow.AddHours(-5); }
    }

    // A catalog item's title and art, and whether it is a game (not an add-on), kept for a month.
    Dictionary<string, object> EpicItem(string ns, string id, string auth)
    {
        var key = "epicitem:" + id;
        lock (gate)
        {
            var c = J.Get(catalog, key) as Dictionary<string, object>;
            if (c != null && c.ContainsKey("about") && (DateTime.UtcNow - new DateTime(1970, 1, 1).AddMilliseconds(J.N(c, "at"))).TotalDays < 30) return c;
        }
        try
        {
            var d = J.Parse(Web.Send("GET", "https://catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace/" + Uri.EscapeDataString(ns) +
                "/bulk/items?id=" + Uri.EscapeDataString(id) + "&includeDLCDetails=true&includeMainGameDetails=true&country=" + RegionInfo.CurrentRegion.TwoLetterISORegionName + "&locale=en-US",
                null, "application/json", auth, 15000)) as Dictionary<string, object>;
            object raw; if (d == null || !d.TryGetValue(id, out raw)) return null;
            var it = raw as Dictionary<string, object>;
            Func<string, string> image = (type) => J.A(it, "keyImages").Where(k => J.S(k, "type") == type).Select(k => J.S(k, "url")).FirstOrDefault() ?? "";
            var tall = image("DieselGameBoxTall"); var wide = image("DieselGameBox");
            var game = J.Get(it, "mainGameItem") == null && J.A(it, "categories").Any(x => J.S(x, "path") == "games");
            var attrs = J.Get(it, "customAttributes") as Dictionary<string, object>; // its keys have dots in them
            object slugAttr = null;
            if (attrs != null) attrs.TryGetValue("com.epicgames.app.productSlug", out slugAttr);
            var slug = J.S(slugAttr, "value");
            var c = J.O("title", J.S(it, "title"), "game", game, "art", tall == "" ? "" : tall + "?h=600&resize=1", "wide", wide == "" ? "" : wide + "?w=1280&resize=1",
                "slug", slug.Replace("/home", ""), "about", Plain(J.S(it, "description")), "developer", J.S(it, "developer"), "at", Ms(DateTime.UtcNow));
            lock (gate) catalog[key] = c;
            return c;
        }
        catch (HttpFail e) { if (e.Status == 401) throw; return null; }
        catch (Exception) { return null; }
    }

    void SignOutEpic()
    {
        Store.SetSecret("epicRefresh", "");
        lock (gate)
        {
            epicOwned = new List<Dictionary<string, object>>();
            catalog.Remove("_epic"); prefs.Remove("epicName");
            SaveFile(catalogFile, catalog); SaveFile(prefsFile, prefs);
        }
        builtAt = DateTime.MinValue;
    }

    // ---------- Microsoft Store details (title and poster), kept for a week ----------

    Dictionary<string, object> Details(string id)
    {
        if (id == "") return null;
        lock (gate)
        {
            var c = J.Get(catalog, id) as Dictionary<string, object>;
            if (c != null && (DateTime.UtcNow - new DateTime(1970, 1, 1).AddMilliseconds(J.N(c, "at"))).TotalDays < 7) return c;
        }
        Prefetch(new[] { id });
        lock (gate) return J.Get(catalog, id) as Dictionary<string, object>;
    }

    void Prefetch(string[] ids)
    {
        string[] need;
        lock (gate)
            need = ids.Where(id =>
            {
                var c = J.Get(catalog, id) as Dictionary<string, object>;
                return c == null || (DateTime.UtcNow - new DateTime(1970, 1, 1).AddMilliseconds(J.N(c, "at"))).TotalDays >= 7;
            }).Distinct().ToArray();
        if (need.Length == 0) return;
        var region = RegionInfo.CurrentRegion.TwoLetterISORegionName;
        var lang = CultureInfo.CurrentUICulture.Name;
        for (int i = 0; i < need.Length; i += 20)
        {
            var batch = need.Skip(i).Take(20).ToArray();
            try
            {
                var d = J.Parse(Web.Send("GET", "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=" + string.Join(",", batch) + "&market=" + region + "&languages=" + lang + ",en-us", null, "application/json", null, 15000));
                lock (gate)
                    foreach (var p in J.A(d, "Products"))
                    {
                        var images = J.A(p, "LocalizedProperties.0.Images");
                        Func<string, string> pick = (purpose) =>
                        {
                            var im = images.FirstOrDefault(x => J.S(x, "ImagePurpose") == purpose);
                            return im == null ? "" : "https:" + J.S(im, "Uri");
                        };
                        var poster = pick("Poster"); if (poster == "") poster = pick("BoxArt");
                        var hero = pick("SuperHeroArt"); if (hero == "") hero = pick("TitledHeroArt");
                        // "pc": false only when the store lists packages and none is for Windows (a console-only game).
                        var platforms = J.A(p, "DisplaySkuAvailabilities").SelectMany(s => J.A(s, "Sku.Properties.Packages")).SelectMany(k => J.A(k, "PlatformDependencies"))
                            .Select(x => J.S(x, "PlatformName")).Where(x => x != "").Distinct().ToList();
                        catalog[J.S(p, "ProductId")] = J.O("title", J.S(p, "LocalizedProperties.0.ProductTitle"), "poster", poster == "" ? "" : poster + "?w=400",
                            "hero", hero == "" ? "" : hero + "?w=1280", "pc", platforms.Count == 0 || platforms.Contains("Windows.Desktop"), "at", Ms(DateTime.UtcNow));
                    }
                lock (gate) foreach (var id in batch) if (!catalog.ContainsKey(id)) catalog[id] = J.O("title", "", "at", Ms(DateTime.UtcNow));
            }
            catch (Exception e) { problem = "The Microsoft Store did not answer: " + e.Message; return; }
        }
        lock (gate) SaveFile(catalogFile, catalog);
    }

    static string[] Ids(object list) { return (list as object[] ?? new object[0]).Select(x => J.S(x, "id")).Where(x => x != "").Distinct().ToArray(); }

    void RefreshPass()
    {
        try
        {
            var region = RegionInfo.CurrentRegion.TwoLetterISORegionName;
            var d = J.Parse(Web.Send("GET", "https://catalog.gamepass.com/sigls/v2?id=" + PassList + "&language=" + CultureInfo.CurrentUICulture.Name + "&market=" + region, null, "application/json", null, 15000));
            var ids = Ids(d);
            if (ids.Length == 0) return;
            var leaving = new string[0]; // kept as it was when only this part fails
            if (Setting("leaving", false))
                try { leaving = Ids(J.Parse(Web.Send("GET", "https://catalog.gamepass.com/sigls/v2?id=" + LeavingList + "&language=" + CultureInfo.CurrentUICulture.Name + "&market=" + region, null, "application/json", null, 15000))); }
                catch (Exception e) { leaving = leavingIds; Log.Write("games: the list of games leaving Game Pass: " + e.Message); }
            lock (gate)
            {
                passIds = ids; leavingIds = leaving; passAt = DateTime.UtcNow;
                catalog["_pass"] = J.O("ids", ids, "leaving", leaving, "at", Ms(passAt));
                SaveFile(catalogFile, catalog);
            }
        }
        catch (Exception e) { problem = "Could not get the Game Pass list: " + e.Message; }
    }

    // ---------- Steam Web API (only with a key) ----------

    void WebApi(string steam)
    {
        var key = Store.Secret("steamKey");
        var me = Steam.SteamId(steam);
        if (me == "") return;
        try
        {
            var games = J.Parse(Web.Send("GET", "https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=" + key + "&steamid=" + me + "&include_appinfo=1&include_played_free_games=1", null, "application/json", null, 15000));
            var mine = new Dictionary<string, Dictionary<string, object>>();
            foreach (var g in J.A(games, "response.games")) mine[J.S(g, "appid")] = g as Dictionary<string, object>;
            var who = J.A(J.Parse(Web.Send("GET", "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=" + key + "&steamids=" + me, null, "application/json", null, 10000)), "response.players").FirstOrDefault();
            var playing = new Dictionary<string, List<object>>();
            var online = new List<object>();
            try
            {
                var ids = J.A(J.Parse(Web.Send("GET", "https://api.steampowered.com/ISteamUser/GetFriendList/v1/?key=" + key + "&steamid=" + me + "&relationship=friend", null, "application/json", null, 10000)), "friendslist.friends")
                    .Select(f => J.S(f, "steamid")).ToArray();
                for (int i = 0; i < ids.Length; i += 100)
                    foreach (var f in J.A(J.Parse(Web.Send("GET", "https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=" + key + "&steamids=" + string.Join(",", ids.Skip(i).Take(100)), null, "application/json", null, 10000)), "response.players"))
                    {
                        var game = J.S(f, "gameid");
                        if (J.N(f, "personastate") > 0) online.Add(J.O("name", J.S(f, "personaname"), "game", J.S(f, "gameextrainfo"), "away", J.N(f, "personastate") == 3 || J.N(f, "personastate") == 4));
                        if (game == "") continue;
                        if (!playing.ContainsKey(game)) playing[game] = new List<object>();
                        playing[game].Add(J.O("name", J.S(f, "personaname"), "avatar", J.S(f, "avatarmedium")));
                    }
            }
            catch (HttpFail) { } // a private friends list
            lock (gate)
            {
                owned = mine;
                friendsIn = playing.ToDictionary(x => x.Key, x => x.Value.ToArray());
                friendsOnline = online.OrderBy(f => J.S(f, "game") == "" ? 1 : 0).ThenBy(f => J.S(f, "name"), StringComparer.CurrentCultureIgnoreCase).Take(50).ToArray();
                profile = who == null ? null : J.O("name", J.S(who, "personaname"), "avatar", J.S(who, "avatarfull"), "state", J.N(who, "personastate"), "playing", J.S(who, "gameextrainfo"));
            }
            problem = "";
            builtAt = DateTime.MinValue; // fold the owned games in
        }
        catch (HttpFail e) { problem = e.Status == 403 || e.Status == 401 ? "Steam did not accept the Web API key." : "Steam Web API: " + e.Message; }
        catch (Exception e) { problem = "Steam Web API: " + e.Message; }
    }

    // ---------- Running Xbox games: any process started from the game's folders ----------

    // ---------- Epic's free games: what is free now and what is next ----------

    List<Dictionary<string, object>> free = new List<Dictionary<string, object>>();
    DateTime freeAt = DateTime.MinValue;

    void RefreshFree()
    {
        freeAt = DateTime.UtcNow;
        try
        {
            var region = RegionInfo.CurrentRegion.TwoLetterISORegionName;
            var d = J.Parse(Web.Send("GET", "https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=" + region + "&allowCountries=" + region, null, "application/json", null, 15000));
            var list = new List<Dictionary<string, object>>();
            foreach (var e in J.A(d, "data.Catalog.searchStore.elements"))
            {
                Func<string, object> offer = (kind) => J.A(e, "promotions." + kind).SelectMany(x => J.A(x, "promotionalOffers")).FirstOrDefault(o => J.N(o, "discountSetting.discountPercentage") == 0);
                var now = offer("promotionalOffers");
                var next = now == null ? offer("upcomingPromotionalOffers") : null;
                if (now == null && next == null) continue;
                Func<string, string> image = (type) => J.A(e, "keyImages").Where(k => J.S(k, "type") == type).Select(k => J.S(k, "url")).FirstOrDefault() ?? "";
                var tall = image("OfferImageTall"); if (tall == "") tall = image("DieselStoreFrontTall");
                var wide = image("OfferImageWide"); if (wide == "") wide = image("DieselStoreFrontWide");
                var slug = J.A(e, "catalogNs.mappings").Select(m => J.S(m, "pageSlug")).FirstOrDefault(s => s != "") ?? J.S(e, "productSlug");
                var deal = now ?? next;
                list.Add(J.O("key", "free:" + J.S(e, "id"), "source", "free", "id", J.S(e, "id"), "name", J.S(e, "title"), "art", tall == "" ? "" : tall + "?h=600&resize=1",
                    "wide", wide == "" ? "" : wide + "?w=1280&resize=1", "installed", false, "slug", slug ?? "", "freeNow", now != null,
                    "about", J.S(e, "description"), "seller", J.S(e, "seller.name"),
                    "from", Ms(DateTime.Parse(J.S(deal, "startDate"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal)),
                    "until", Ms(DateTime.Parse(J.S(deal, "endDate"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal)), "last", 0, "minutes", 0));
            }
            lock (gate) free = list;
        }
        catch (Exception e) { problem = "Could not get Epic's free games: " + e.Message; freeAt = DateTime.UtcNow.AddHours(-5); }
    }

    // ---------- Pictures for games no store gives us: the same game's Steam artwork, found by name ----------

    string[] SteamArt(string name)
    {
        if (name == "") return null;
        var key = "steamart:" + name.ToLowerInvariant();
        lock (gate)
        {
            var c = J.Get(catalog, key) as Dictionary<string, object>;
            if (c != null && (DateTime.UtcNow - new DateTime(1970, 1, 1).AddMilliseconds(J.N(c, "at"))).TotalDays < 30)
                return J.S(c, "id") == "" ? null : new[] { SteamCdn + J.S(c, "id") + "/library_600x900.jpg", SteamCdn + J.S(c, "id") + "/header.jpg" };
        }
        string id = "";
        try
        {
            var d = J.Parse(Web.Send("GET", "https://store.steampowered.com/api/storesearch/?term=" + Uri.EscapeDataString(name) + "&l=english&cc=US", null, "application/json", null, 10000));
            Func<string, string> plain = (s) => new string(s.ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray());
            var hit = J.A(d, "items").FirstOrDefault(i => plain(J.S(i, "name")).StartsWith(plain(name)) || plain(name).StartsWith(plain(J.S(i, "name"))));
            if (hit != null) id = J.S(hit, "id");
        }
        catch (Exception) { return null; }
        lock (gate) { catalog[key] = J.O("id", id, "at", Ms(DateTime.UtcNow)); SaveFile(catalogFile, catalog); }
        return id == "" ? null : new[] { SteamCdn + id + "/library_600x900.jpg", SteamCdn + id + "/header.jpg" };
    }

    // Games other than Steam's are running when a process runs from their folders.
    IEnumerable<string> FolderRunning()
    {
        List<Dictionary<string, object>> games;
        lock (gate) games = library.Where(g => J.A(g, "folders").Length > 0).ToList();
        if (games.Count == 0) games = Xbox.Cached();
        if (games.Count == 0) yield break;
        foreach (var p in Process.GetProcesses())
        {
            string path;
            try { path = Proc.Path(p.Id); } catch (Exception) { continue; } finally { p.Dispose(); }
            if (path == null) continue;
            foreach (var g in games)
                if (Xbox.Folders(g).Any(f => path.StartsWith(f, StringComparison.OrdinalIgnoreCase))) { yield return J.S(g, "key"); break; }
        }
    }

    // ---------- Actions from the panel ----------

    public override object Do(string action, object a)
    {
        var key = J.S(a, "key");
        Dictionary<string, object> game;
        lock (gate) game = library.FirstOrDefault(g => J.S(g, "key") == key);
        switch (action)
        {
            case "library":
                lock (gate) return J.O("rev", rev, "games", library.ToArray(), "building", building && library.Count == 0, "avatar", Steam.Avatar(Steam.Path()));
            case "play":
                if (game == null) throw new ArgumentException("That game is not in the library.");
                Recent(key);
                switch (J.S(game, "source"))
                {
                    case "steam": Open("steam://rungameid/" + J.S(game, "id")); break;
                    case "xbox":
                        if (J.B(game, "installed")) Open("shell:AppsFolder\\" + J.S(game, "family") + "!" + J.S(game, "app"));
                        else Open("msxbox://game/?productId=" + J.S(game, "store"));
                        break;
                    case "epic": Open(J.S(game, "launch")); break;
                    case "bnet": Open(J.S(game, "launch")); break;
                    case "free": Open(Epic.StorePage(J.S(game, "slug"))); break;
                    case "custom":
                        {
                            var exe = J.S(game, "exe");
                            if (!File.Exists(exe)) throw new ArgumentException("The game's .exe is not there any more: " + exe);
                            Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(exe) });
                            lock (gate) { try { Custom(key)["last"] = Ms(DateTime.UtcNow); SaveFile(prefsFile, prefs); } catch (ArgumentException) { } }
                            builtAt = DateTime.MinValue;
                            break;
                        }
                    default: Open("msxbox://game/?productId=" + J.S(game, "id")); break;
                }
                break;
            case "install":
                if (game == null) throw new ArgumentException("That game is not in the library.");
                if (J.S(game, "source") == "steam") Open("steam://install/" + J.S(game, "id"));
                else if (J.S(game, "source") == "free") Open(Epic.StorePage(J.S(game, "slug")));
                else if (J.S(game, "source") == "epic" || J.S(game, "source") == "bnet") Open(J.S(game, "launch"));
                else Open("msxbox://game/?productId=" + J.S(game, "store"));
                break;
            case "store": // the game's page in its own app
                if (game == null) throw new ArgumentException("That game is not in the library.");
                if (J.S(game, "source") == "steam") Open("steam://store/" + J.S(game, "id"));
                else if (J.S(game, "source") == "epic") Open(J.S(game, "slug") != "" ? Epic.StorePage(J.S(game, "slug")) : "com.epicgames.launcher://store/");
                else if (J.S(game, "source") == "free") Open(Epic.StorePage(J.S(game, "slug")));
                else if (J.S(game, "source") == "bnet") Open("battlenet://");
                else if (J.S(game, "source") == "custom") Process.Start("explorer.exe", "/select,\"" + J.S(game, "exe") + "\"");
                else Open("msxbox://game/?productId=" + J.S(game, "store"));
                break;
            case "close":
                if (game == null) throw new ArgumentException("That game is not in the library.");
                return J.O("closed", Close(game));
            case "fav": Toggle("fav", key, J.B(a, "on")); break;
            case "hide": Toggle("hidden", key, J.B(a, "on")); break;
            case "unhideAll": lock (gate) { prefs["hidden"] = new object[0]; SaveFile(prefsFile, prefs); } break;
            case "category":
                {
                    // { key, cats: [names] }: the categories this game is in.
                    var want = J.A(a, "cats").Select(x => Convert.ToString(x)).ToList();
                    lock (gate)
                    {
                        var cats = J.Get(prefs, "cats") as Dictionary<string, object> ?? new Dictionary<string, object>();
                        foreach (var name in cats.Keys.ToList())
                        {
                            var list = J.A(cats, name).Select(x => Convert.ToString(x)).Where(x => x != key).ToList();
                            if (want.Contains(name)) list.Add(key);
                            cats[name] = list.ToArray();
                        }
                        prefs["cats"] = cats;
                        SaveFile(prefsFile, prefs);
                    }
                    break;
                }
            case "addCategory":
                {
                    var name = J.S(a, "name").Trim();
                    if (name == "") throw new ArgumentException("Give the category a name.");
                    lock (gate)
                    {
                        var cats = J.Get(prefs, "cats") as Dictionary<string, object> ?? new Dictionary<string, object>();
                        if (cats.Keys.Any(k => k.Equals(name, StringComparison.OrdinalIgnoreCase))) throw new ArgumentException("There is already a category called " + name + ".");
                        cats[name] = J.A(a, "keys");
                        prefs["cats"] = cats;
                        SaveFile(prefsFile, prefs);
                    }
                    break;
                }
            case "removeCategory":
                lock (gate)
                {
                    var cats = J.Get(prefs, "cats") as Dictionary<string, object>;
                    if (cats != null) cats.Remove(J.S(a, "name"));
                    SaveFile(prefsFile, prefs);
                }
                break;
            case "settings":
                lock (gate)
                {
                    var s = J.Get(prefs, "settings") as Dictionary<string, object> ?? new Dictionary<string, object>();
                    if (J.B(a, "leaving") && !Setting("leaving", false)) passAt = DateTime.MinValue; // read now, not tomorrow
                    foreach (var k in new[] { "pass", "uninstalled", "free", "bnet", "leaving" }) if (J.Get(a, k) is bool) s[k] = J.Get(a, k);
                    prefs["settings"] = s;
                    SaveFile(prefsFile, prefs);
                    builtAt = DateTime.MinValue;
                }
                break;
            case "steamKey":
                {
                    var k = J.S(a, "key").Trim();
                    if (k != "" && !System.Text.RegularExpressions.Regex.IsMatch(k, "^[0-9A-Fa-f]{32}$")) throw new ArgumentException("A Steam Web API key is 32 letters and numbers (0-9, A-F).");
                    Store.SetSecret("steamKey", k);
                    lock (gate) { if (k == "") { profile = null; owned.Clear(); friendsIn.Clear(); friendsOnline = new object[0]; mores.Clear(); hunts.Clear(); } }
                    webAt = DateTime.MinValue; builtAt = DateTime.MinValue; problem = "";
                    break;
                }
            case "status": // online, away, invisible, offline
                {
                    var s = J.S(a, "status");
                    if (!new[] { "online", "away", "invisible", "offline" }.Contains(s)) throw new ArgumentException("Unknown status.");
                    Open("steam://friends/status/" + s);
                    webAt = DateTime.MinValue;
                    break;
                }
            case "bigPicture": Open(J.B(a, "on") ? "steam://open/bigpicture" : "steam://close/bigpicture"); break;
            case "steam": Open("steam://open/games"); break;
            case "xbox": Open("msxbox://"); break;
            case "epic": Open("com.epicgames.launcher://store/"); break;
            case "epicLogin": Open(Epic.LoginUrl); break; // in the default browser, where the person signs in themselves
            case "epicSignIn":
                {
                    // What Epic's page shows after signing in: {"redirectUrl":...,"authorizationCode":"..."}, or just the code.
                    var text = J.S(a, "code").Trim();
                    var m = System.Text.RegularExpressions.Regex.Match(text, "\"authorizationCode\"\\s*:\\s*\"([0-9a-fA-F]+)\"");
                    var code = m.Success ? m.Groups[1].Value : text.Trim('"');
                    if (!System.Text.RegularExpressions.Regex.IsMatch(code, "^[0-9a-fA-F]{20,64}$")) throw new ArgumentException("Paste the authorizationCode from Epic's page (32 letters and numbers).");
                    Dictionary<string, object> t;
                    try { t = Epic.Token("authorization_code", code); }
                    catch (HttpFail e) { throw new ArgumentException(e.Status == 400 ? "Epic did not accept that code. Codes last a few minutes and work once: get a new one." : "Epic did not answer: " + e.Message); }
                    Store.SetSecret("epicRefresh", J.S(t, "refresh_token"));
                    lock (gate) { prefs["epicName"] = J.S(t, "displayName"); SaveFile(prefsFile, prefs); }
                    epicAt = DateTime.MinValue; epicProblem = ""; builtAt = DateTime.MinValue;
                    return J.O("name", J.S(t, "displayName"));
                }
            case "epicSignOut": SignOutEpic(); epicProblem = ""; break;
            case "info":
                if (game == null) throw new ArgumentException("That game is not in the library.");
                return Info(game);
            case "more":
                if (game == null) throw new ArgumentException("That game is not in the library.");
                return More(game);
            case "hunt":
                if (game == null) throw new ArgumentException("That game is not in the library.");
                return Hunt(game);
            case "huntPin":
                {
                    var id = J.S(a, "id");
                    object was = null; var pins = J.Get(prefs, "pins") as Dictionary<string, object>;
                    lock (gate) if (pins != null) pins.TryGetValue(key, out was);
                    var pinned = (was as object[] ?? new object[0]).Select(Convert.ToString).Where(x => x != id).ToList();
                    if (J.B(a, "on")) { if (pinned.Count >= 3) throw new ArgumentException("Three are pinned already. Unpin one first."); pinned.Add(id); }
                    Keep("pins", key, pinned.Count == 0 ? null : pinned.ToArray());
                    break;
                }
            case "note":
                {
                    if (game == null) throw new ArgumentException("That game is not in the library.");
                    var text = J.S(a, "text").Trim();
                    Keep("notes", key, text == "" ? null : text.Substring(0, Math.Min(300, text.Length)));
                    break;
                }
            case "manage": // where its own app has Uninstall
                if (game == null) throw new ArgumentException("That game is not in the library.");
                if (J.S(game, "source") != "steam") goto case "store";
                Open("steam://nav/games/details/" + J.S(game, "id"));
                break;
            case "news": // opens a headline the card showed, by its place in the list
                {
                    object had; string link = null;
                    lock (gate) if (mores.TryGetValue(key, out had)) link = J.S(had, "news." + (int)J.N(a, "n") + ".link");
                    if (string.IsNullOrEmpty(link)) throw new ArgumentException("That story is not known any more. Open the game's card again.");
                    Open(link);
                    return true;
                }
            case "addCustom":
                Pick("Choose the game's .exe", "Games (*.exe)|*.exe", AddCustom);
                return J.O("picking", true);
            case "renameCustom":
                {
                    var name = J.S(a, "name").Trim();
                    if (name == "") throw new ArgumentException("Give the game a name.");
                    lock (gate) { var g = Custom(key); g["name"] = name; g["guessed"] = false; SaveFile(prefsFile, prefs); if (infos != null) infos.Remove(key); }
                    customAdded = J.O("key", key, "at", Ms(DateTime.UtcNow));
                    builtAt = DateTime.MinValue;
                    break;
                }
            case "coverCustom": // a picture from the PC for the cover; "reset" goes back to the one found by name
                if (J.B(a, "reset")) { lock (gate) { Custom(key)["cover"] = ""; SaveFile(prefsFile, prefs); } builtAt = DateTime.MinValue; break; }
                lock (gate) Custom(key);
                Pick("Choose a picture for the cover", "Pictures (*.jpg;*.jpeg;*.png;*.webp)|*.jpg;*.jpeg;*.png;*.webp", (file) =>
                {
                    var hash = ArtCache.AddLocal(file);
                    if (hash == null) return;
                    lock (gate) { try { Custom(key)["cover"] = hash; SaveFile(prefsFile, prefs); } catch (ArgumentException) { } }
                    customAdded = J.O("key", key, "at", Ms(DateTime.UtcNow));
                    builtAt = DateTime.MinValue;
                    Refresh();
                });
                return J.O("picking", true);
            case "removeCustom":
                lock (gate)
                {
                    Custom(key);
                    (J.Get(prefs, "customGames") as Dictionary<string, object>).Remove(key.Substring(7));
                    SaveFile(prefsFile, prefs);
                }
                builtAt = DateTime.MinValue;
                break;
            case "xboxSignIn": return StartXboxSignIn();
            case "xboxSignInCancel": xboxPending = null; break;
            case "xboxLink": Open(xboxPending != null ? J.S(xboxPending, "url") : "https://www.microsoft.com/link"); break; // in this PC's browser
            case "xboxSignOut": SignOutXbox(); xboxProblem = ""; break;
            case "libraryRefresh": xboxAt = DateTime.MinValue; epicAt = DateTime.MinValue; webAt = DateTime.MinValue; builtAt = DateTime.MinValue; break;
            case "bnet": Open("battlenet://"); break;
            default: return base.Do(action, a);
        }
        Refresh();
        return null;
    }

    static void Open(string what) { Process.Start(new ProcessStartInfo(what) { UseShellExecute = true }); }

    void Toggle(string list, string key, bool on)
    {
        lock (gate)
        {
            var l = Pref(list).Where(x => x != key).ToList();
            if (on) l.Insert(0, key);
            prefs[list] = l.ToArray();
            SaveFile(prefsFile, prefs);
        }
    }

    void Recent(string key)
    {
        lock (gate)
        {
            var l = Pref("recent").Where(x => x != key).ToList();
            l.Insert(0, key);
            prefs["recent"] = l.Take(12).ToArray();
            SaveFile(prefsFile, prefs);
        }
    }

    // Asks the game's windows to close, then ends what is left.
    int Close(Dictionary<string, object> game)
    {
        var folders = J.S(game, "source") == "steam" ? Steam.Folders(Steam.Path(), J.S(game, "id")) : Xbox.Folders(game); // every other source lists its folders
        if (folders.Length == 0) throw new ArgumentException("Could not tell where this game is installed.");
        var mine = new List<Process>();
        foreach (var p in Process.GetProcesses())
        {
            string path = null;
            try { path = Proc.Path(p.Id); } catch (Exception) { }
            if (path != null && folders.Any(f => path.StartsWith(f, StringComparison.OrdinalIgnoreCase))) mine.Add(p); else p.Dispose();
        }
        if (mine.Count == 0) throw new ArgumentException("The game does not seem to be running.");
        foreach (var p in mine) try { p.CloseMainWindow(); } catch (Exception) { }
        Task.Run(() =>
        {
            Thread.Sleep(6000);
            foreach (var p in mine) { try { if (!p.HasExited) p.Kill(); } catch (Exception) { } p.Dispose(); }
            Refresh();
        });
        return mine.Count;
    }
}

// ---------- Cover art: fetched once from the stores and kept on disk, so screens get it from this PC ----------

static class ArtCache
{
    static readonly string dir = Path.Combine(Store.Dir, "art");
    static readonly string[] hosts = { "steamstatic.com", "steampowered.com", "store-images.s-microsoft.com", "akamaihd.net", "epicgames.com", "xboxlive.com", "espncdn.com", "thesportsdb.com" };
    static readonly SemaphoreSlim fetching = new SemaphoreSlim(6);
    // Any page on this PC can ask for pictures, so the downloaded ones are capped: 10 MB each, and the oldest go once
    // the folder passes 500 MB or 5000 files (pictures chosen on the PC and Battle.net copies are never removed).
    const int MaxPicture = 10 * 1024 * 1024;
    const long MaxBytes = 500L * 1024 * 1024;
    const int MaxFiles = 5000;
    static readonly object sizeGate = new object();
    static long cachedBytes = -1;
    static int cachedFiles;

    public static void Serve(System.Net.HttpListenerContext c)
    {
        var res = c.Response;
        if (!SafeWeb.Cors(c)) return;
        var asked = c.Request.QueryString["u"] ?? "";
        var bnet = System.Text.RegularExpressions.Regex.Match(asked, "^bnetcache:([0-9a-f]{32})$");
        if (bnet.Success) { ServeBytes(res, Local(bnet.Groups[1].Value)); return; }
        var mine = System.Text.RegularExpressions.Regex.Match(asked, "^localart:([0-9a-f]{40})$");
        if (mine.Success)
        {
            var f = Path.Combine(dir, "custom-" + mine.Groups[1].Value + ".img");
            ServeBytes(res, File.Exists(f) ? File.ReadAllBytes(f) : null);
            return;
        }
        Uri u;
        if (!Uri.TryCreate(c.Request.QueryString["u"] ?? "", UriKind.Absolute, out u) || !SafeWeb.Listed(u, hosts))
        { res.StatusCode = 400; return; }
        byte[] data;
        try { data = Get(u.AbsoluteUri); }
        catch (Exception) { res.StatusCode = 404; return; }
        ServeBytes(res, data);
    }

    static void ServeBytes(System.Net.HttpListenerResponse res, byte[] data)
    {
        if (data == null) { res.StatusCode = 404; return; }
        res.ContentType = data.Length > 3 && data[0] == 0x89 && data[1] == 0x50 ? "image/png" : data.Length > 11 && data[8] == 0x57 && data[9] == 0x45 ? "image/webp" : "image/jpeg";
        res.Headers["Cache-Control"] = "max-age=604800";
        res.ContentLength64 = data.Length;
        res.OutputStream.Write(data, 0, data.Length);
    }

    // A cover picture chosen on the PC: copied here (at most 20 MB), named by its contents. Null if it is not a picture.
    public static string AddLocal(string file)
    {
        try
        {
            var data = File.ReadAllBytes(file);
            if (data.Length < 12 || data.Length > 20 * 1024 * 1024) return null;
            var png = data[0] == 0x89 && data[1] == 0x50; var jpg = data[0] == 0xFF && data[1] == 0xD8; var webp = data[8] == 0x57 && data[9] == 0x45;
            if (!png && !jpg && !webp) return null;
            string hash;
            using (var sha = System.Security.Cryptography.SHA1.Create()) hash = BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "").ToLowerInvariant();
            Directory.CreateDirectory(dir);
            File.WriteAllBytes(Path.Combine(dir, "custom-" + hash + ".img"), data);
            return hash;
        }
        catch (Exception) { return null; }
    }

    // A picture from Battle.net's cache, kept here too in case Battle.net clears its cache.
    static byte[] Local(string hash)
    {
        var mine = Path.Combine(dir, "bnet-" + hash + ".img");
        try
        {
            if (File.Exists(mine)) return File.ReadAllBytes(mine);
            var theirs = BattleNet.CacheFile(hash);
            if (!File.Exists(theirs)) return null;
            byte[] data;
            using (var s = new FileStream(theirs, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var ms = new MemoryStream()) { s.CopyTo(ms); data = ms.ToArray(); }
            Directory.CreateDirectory(dir);
            File.WriteAllBytes(mine, data);
            return data;
        }
        catch (Exception) { return null; }
    }

    static byte[] Get(string url)
    {
        string name;
        using (var sha = System.Security.Cryptography.SHA1.Create()) name = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(url))).Replace("-", "").ToLowerInvariant();
        var file = Path.Combine(dir, name + ".img");
        var missing = file + ".none"; // the store has no such picture: do not ask again for a day
        if (File.Exists(file)) try { return Used(file); } catch (IOException) { } // removed from the cache just now: fetch again
        if (File.Exists(missing) && (DateTime.UtcNow - File.GetLastWriteTimeUtc(missing)).TotalHours < 24) throw new FileNotFoundException();
        fetching.Wait();
        try
        {
            if (File.Exists(file)) try { return Used(file); } catch (IOException) { }
            Directory.CreateDirectory(dir);
            byte[] data;
            var status = SafeWeb.Get(url, hosts, MaxPicture, null, out data);
            if (status >= 400) // a 404, not a dropped connection
            {
                var existed = File.Exists(missing);
                File.WriteAllText(missing, url);
                if (!existed) Added(url.Length);
                throw new FileNotFoundException();
            }
            if (status < 200 || status >= 300) throw new FileNotFoundException();
            File.WriteAllBytes(file + ".new", data);
            if (File.Exists(file)) File.Delete(file);
            File.Move(file + ".new", file);
            Added(data.Length);
            return data;
        }
        finally { fetching.Release(); }
    }

    // A picture from the cache, marked as recently used (at most once a day, so reading stays cheap).
    static byte[] Used(string file)
    {
        try { if ((DateTime.UtcNow - File.GetLastWriteTimeUtc(file)).TotalDays > 1) File.SetLastWriteTimeUtc(file, DateTime.UtcNow); } catch (Exception) { }
        return File.ReadAllBytes(file);
    }

    static bool Removable(FileInfo f) { return !f.Name.StartsWith("custom-") && !f.Name.StartsWith("bnet-"); }

    // Counts a newly written file; past the limits, removes the least recently used until the folder is at 80%.
    static void Added(long bytes)
    {
        lock (sizeGate)
        {
            try
            {
                if (cachedBytes < 0)
                {
                    var all = new DirectoryInfo(dir).GetFiles().Where(Removable).ToList();
                    cachedBytes = all.Sum(f => f.Length);
                    cachedFiles = all.Count;
                }
                else { cachedBytes += bytes; cachedFiles++; }
                if (cachedBytes <= MaxBytes && cachedFiles <= MaxFiles) return;
                var files = new DirectoryInfo(dir).GetFiles().Where(Removable).OrderBy(f => f.LastWriteTimeUtc).ToList();
                long size = files.Sum(f => f.Length);
                int count = files.Count, removed = 0;
                foreach (var f in files)
                {
                    if (size <= MaxBytes * 8 / 10 && count <= MaxFiles * 8 / 10) break;
                    try { f.Delete(); size -= f.Length; count--; removed++; } catch (Exception) { }
                }
                cachedBytes = size;
                cachedFiles = count;
                Log.Write("art: cache over its limit, removed the " + removed + " least recently used pictures");
            }
            catch (Exception e) { Log.Write("art: could not check the cache size: " + e.Message); }
        }
    }
}

// ---------- Process paths ----------

static class Proc
{
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int id);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);

    public static string Path(int id)
    {
        var h = OpenProcess(0x1000, false, id); // query limited information: works for most processes
        if (h == IntPtr.Zero) return null;
        try
        {
            var b = new StringBuilder(1024); int size = b.Capacity;
            return QueryFullProcessImageName(h, 0, b, ref size) ? b.ToString() : null;
        }
        finally { CloseHandle(h); }
    }
}

// ---------- Steam's own files ----------

static class Steam
{
    public const string Cdn = "https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/";
    public static string Path()
    {
        using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Valve\Steam"))
        {
            var p = k == null ? null : Convert.ToString(k.GetValue("SteamPath"));
            return string.IsNullOrEmpty(p) || !Directory.Exists(p) ? null : System.IO.Path.GetFullPath(p);
        }
    }

    // ---- Text VDF (Steam's key-value files) ----
    public static Dictionary<string, object> Vdf(string text)
    {
        int i = 0;
        return Obj(text, ref i);
    }

    static Dictionary<string, object> Obj(string s, ref int i)
    {
        var d = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        while (true)
        {
            bool quoted;
            var k = Token(s, ref i, out quoted);
            if (k == null || (k == "}" && !quoted)) return d;
            var v = Token(s, ref i, out quoted);
            if (v == null) return d;
            d[k] = v == "{" && !quoted ? (object)Obj(s, ref i) : v;
        }
    }

    static string Token(string s, ref int i, out bool quoted)
    {
        quoted = false;
        while (i < s.Length)
        {
            if (char.IsWhiteSpace(s[i])) { i++; continue; }
            if (s[i] == '/' && i + 1 < s.Length && s[i + 1] == '/') { while (i < s.Length && s[i] != '\n') i++; continue; }
            break;
        }
        if (i >= s.Length) return null;
        if (s[i] == '{' || s[i] == '}') return s[i++].ToString();
        var b = new StringBuilder();
        if (s[i] == '"')
        {
            quoted = true; i++;
            while (i < s.Length && s[i] != '"')
            {
                if (s[i] == '\\' && i + 1 < s.Length) { i++; b.Append(s[i] == 'n' ? '\n' : s[i] == 't' ? '\t' : s[i]); }
                else b.Append(s[i]);
                i++;
            }
            i++;
            return b.ToString();
        }
        while (i < s.Length && !char.IsWhiteSpace(s[i]) && s[i] != '{' && s[i] != '}') b.Append(s[i++]);
        return b.ToString();
    }

    static Dictionary<string, object> ReadVdf(string file)
    {
        try { return File.Exists(file) ? Vdf(File.ReadAllText(file)) : null; } catch (Exception) { return null; }
    }

    public static string[] Libraries(string steam)
    {
        var list = new List<string> { steam };
        var lf = ReadVdf(System.IO.Path.Combine(steam, @"steamapps\libraryfolders.vdf"));
        var root = lf == null ? null : (J.Get(lf, "libraryfolders") ?? J.Get(lf, "LibraryFolders")) as Dictionary<string, object>;
        if (root != null)
            foreach (var v in root.Values)
            {
                var p = v is Dictionary<string, object> ? J.S(v, "path") : Convert.ToString(v);
                if (p != "" && Directory.Exists(p)) list.Add(p);
            }
        return list.Select(p => System.IO.Path.GetFullPath(p).TrimEnd('\\')).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    // appid -> the app manifest of an installed (or installing) game
    public static Dictionary<string, Dictionary<string, object>> Installed(string steam)
    {
        var d = new Dictionary<string, Dictionary<string, object>>();
        foreach (var lib in Libraries(steam))
        {
            var dir = System.IO.Path.Combine(lib, "steamapps");
            if (!Directory.Exists(dir)) continue;
            foreach (var f in Directory.GetFiles(dir, "appmanifest_*.acf"))
            {
                var m = J.Get(ReadVdf(f), "AppState") as Dictionary<string, object>;
                if (m == null) continue;
                m["_lib"] = lib;
                d[J.S(m, "appid")] = m;
            }
        }
        return d;
    }

    public static string[] Folders(string steam, string id)
    {
        if (steam == null) return new string[0];
        Dictionary<string, object> m;
        if (!Installed(steam).TryGetValue(id, out m) || J.S(m, "installdir") == "") return new string[0];
        return new[] { System.IO.Path.Combine(J.S(m, "_lib"), "steamapps", "common", J.S(m, "installdir")) + "\\" };
    }

    public static List<object> Downloads(string steam)
    {
        var list = new List<object>();
        if (steam == null) return list;
        foreach (var m in Installed(steam).Values)
        {
            double total = J.N(m, "BytesToDownload"), done = J.N(m, "BytesDownloaded"), flags = J.N(m, "StateFlags");
            if (!(total > 0 && done < total)) continue; // nothing left to fetch
            list.Add(J.O("key", "steam:" + J.S(m, "appid"), "name", J.S(m, "name"), "done", done, "total", total, "paused", ((long)flags & 1024) == 0));
        }
        return list;
    }

    static string userCache, userCacheFor;
    public static string AccountId(string steam)
    {
        var id = SteamId(steam);
        long n;
        return long.TryParse(id, out n) ? (n - 76561197960265728L).ToString() : "";
    }

    public static string SteamId(string steam)
    {
        if (steam == null) return "";
        var users = J.Get(ReadVdf(System.IO.Path.Combine(steam, @"config\loginusers.vdf")), "users") as Dictionary<string, object>;
        if (users == null) return "";
        var best = users.FirstOrDefault(u => J.S(u.Value, "MostRecent") == "1");
        return best.Key ?? users.Keys.FirstOrDefault() ?? "";
    }

    public static string User(string steam)
    {
        if (steam == null) return "";
        if (userCacheFor == steam && userCache != null) return userCache;
        var users = J.Get(ReadVdf(System.IO.Path.Combine(steam, @"config\loginusers.vdf")), "users") as Dictionary<string, object>;
        var id = SteamId(steam);
        userCacheFor = steam;
        return userCache = users != null && id != "" ? J.S(users[id], "PersonaName") : "";
    }

    static string avatar, avatarFor;
    public static string Avatar(string steam)
    {
        var id = SteamId(steam);
        if (id == "") return "";
        if (avatarFor == id) return avatar;
        avatarFor = id;
        var f = System.IO.Path.Combine(steam, @"config\avatarcache", id + ".png");
        try { avatar = File.Exists(f) ? "data:image/png;base64," + Convert.ToBase64String(File.ReadAllBytes(f)) : ""; } catch (Exception) { avatar = ""; }
        return avatar;
    }

    // appid -> [last played (seconds since 1970), minutes played], from this account's settings
    public static Dictionary<string, double[]> Played(string steam)
    {
        var d = new Dictionary<string, double[]>();
        var acc = AccountId(steam);
        if (acc == "") return d;
        var cfg = ReadVdf(System.IO.Path.Combine(steam, "userdata", acc, @"config\localconfig.vdf"));
        var apps = (J.Get(cfg, "UserLocalConfigStore.Software.Valve.Steam.apps") ?? J.Get(cfg, "UserLocalConfigStore.Software.Valve.Steam.Apps")) as Dictionary<string, object>;
        if (apps == null) return d;
        foreach (var a in apps)
        {
            double last = J.N(a.Value, "LastPlayed"), mins = J.N(a.Value, "Playtime");
            if (last > 0 || mins > 0) d[a.Key] = new[] { last, mins };
        }
        return d;
    }

    // Games Steam keeps artwork for: the library it shows this account.
    public static IEnumerable<string> Cached(string steam)
    {
        var dir = System.IO.Path.Combine(steam, @"appcache\librarycache");
        if (!Directory.Exists(dir)) return new string[0];
        return Directory.GetDirectories(dir).Select(System.IO.Path.GetFileName).Where(n => n.All(char.IsDigit))
            .Concat(Directory.GetFiles(dir, "*_library_600x900.jpg").Select(f => System.IO.Path.GetFileName(f).Split('_')[0]));
    }

    // ---- appinfo.vdf (binary): names and types of the apps Steam knows about ----
    static Dictionary<string, string> names = new Dictionary<string, string>();
    static DateTime namesAt;

    public static Dictionary<string, string> Names(string steam)
    {
        var f = System.IO.Path.Combine(steam, @"appcache\appinfo.vdf");
        if (!File.Exists(f)) return names;
        var at = File.GetLastWriteTimeUtc(f);
        if (at == namesAt) return names;
        var d = new Dictionary<string, string>();
        try
        {
            using (var r = new BinaryReader(new MemoryStream(File.ReadAllBytes(f))))
            {
                uint magic = r.ReadUInt32();
                r.ReadUInt32(); // universe
                string[] table = null;
                if (magic == 0x07564429)
                {
                    long tableAt = r.ReadInt64();
                    long back = r.BaseStream.Position;
                    r.BaseStream.Position = tableAt;
                    int count = r.ReadInt32();
                    table = new string[count];
                    for (int i = 0; i < count; i++) table[i] = CString(r);
                    r.BaseStream.Position = back;
                }
                else if (magic != 0x07564428 && magic != 0x07564427) throw new InvalidDataException("unknown appinfo version " + magic.ToString("X"));
                while (true)
                {
                    uint id = r.ReadUInt32();
                    if (id == 0) break;
                    int size = r.ReadInt32();
                    long end = r.BaseStream.Position + size;
                    r.ReadBytes(4 + 4 + 8 + 20 + 4); // info state, last updated, token, hash, change number
                    if (magic != 0x07564427) r.ReadBytes(20); // binary hash
                    var kv = BinObj(r, table);
                    var common = J.Get(kv, "appinfo.common");
                    var type = J.S(common, "type").ToLowerInvariant();
                    var name = J.S(common, "name");
                    if (type == "game" && name != "") d[id.ToString()] = name;
                    r.BaseStream.Position = end;
                }
            }
            names = d; namesAt = at;
        }
        catch (Exception e) { Log.Write("games: appinfo.vdf: " + e.Message); namesAt = at; }
        return names;
    }

    static string CString(BinaryReader r)
    {
        var b = new List<byte>();
        byte c;
        while ((c = r.ReadByte()) != 0) b.Add(c);
        return Encoding.UTF8.GetString(b.ToArray());
    }

    static Dictionary<string, object> BinObj(BinaryReader r, string[] table)
    {
        var d = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        while (true)
        {
            byte type = r.ReadByte();
            if (type == 8 || type == 11) return d;
            string key = table != null ? table[r.ReadInt32()] : CString(r);
            switch (type)
            {
                case 0: d[key] = BinObj(r, table); break;
                case 1: d[key] = CString(r); break;
                case 2: case 3: case 4: case 6: d[key] = r.ReadInt32(); break;
                case 5: // wide string
                    {
                        var b = new List<byte>();
                        while (true) { byte x = r.ReadByte(), y = r.ReadByte(); if (x == 0 && y == 0) break; b.Add(x); b.Add(y); }
                        d[key] = Encoding.Unicode.GetString(b.ToArray());
                        break;
                    }
                case 7: case 10: d[key] = r.ReadInt64(); break;
                default: throw new InvalidDataException("unknown value type " + type);
            }
        }
    }
}

// ---------- Xbox (Microsoft Store) games ----------

static class Xbox
{
    static List<Dictionary<string, object>> cache = new List<Dictionary<string, object>>();
    static DateTime cacheAt;
    public static List<Dictionary<string, object>> Cached() { return cache; }

    public static string[] Folders(Dictionary<string, object> g)
    {
        return J.A(g, "folders").Select(x => Convert.ToString(x)).ToArray();
    }

    // Packages that are games (they carry MicrosoftGame.config) and can be started (they have an app entry). Add-ons are left out.
    public static List<Dictionary<string, object>> Installed()
    {
        if ((DateTime.Now - cacheAt).TotalSeconds < 60) return cache.Select(g => new Dictionary<string, object>(g)).ToList();
        var content = ContentFolders();
        var list = new List<Dictionary<string, object>>();
        using (var root = Registry.CurrentUser.OpenSubKey(@"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages"))
        {
            if (root != null)
                foreach (var full in root.GetSubKeyNames())
                {
                    try
                    {
                        string folder;
                        using (var k = root.OpenSubKey(full)) folder = k == null ? null : Convert.ToString(k.GetValue("PackageRootFolder"));
                        if (string.IsNullOrEmpty(folder) || !File.Exists(Path.Combine(folder, "MicrosoftGame.config"))) continue;
                        var manifest = new XmlDocument();
                        manifest.Load(Path.Combine(folder, "AppxManifest.xml"));
                        var app = manifest.GetElementsByTagName("Application").Cast<XmlElement>().FirstOrDefault();
                        if (app == null) continue;
                        var config = new XmlDocument();
                        config.Load(Path.Combine(folder, "MicrosoftGame.config"));
                        var name = Text(config, "ShellVisuals", "DefaultDisplayName");
                        if (name == "" || name.StartsWith("ms-resource:")) name = Text(manifest, "DisplayName", null);
                        var store = config.GetElementsByTagName("StoreId").Cast<XmlElement>().Select(e => e.InnerText.Trim()).FirstOrDefault() ?? "";
                        var parts = full.Split('_');
                        var family = parts[0] + "_" + parts[parts.Length - 1];
                        var folders = new List<string> { folder.TrimEnd('\\') + "\\" };
                        string c;
                        if (content.TryGetValue(parts[0], out c)) folders.Add(c);
                        list.Add(J.O("key", "xbox:" + family, "source", "xbox", "id", family, "family", family, "app", app.GetAttribute("Id"), "store", store,
                            "name", name, "installed", true, "folders", folders.ToArray(), "last", 0, "minutes", 0));
                    }
                    catch (Exception) { } // a package we cannot read
                }
        }
        cache = list; cacheAt = DateTime.Now;
        return list.Select(g => new Dictionary<string, object>(g)).ToList();
    }

    static string Text(XmlDocument d, string tag, string attribute)
    {
        var e = d.GetElementsByTagName(tag).Cast<XmlElement>().FirstOrDefault();
        if (e == null) return "";
        return (attribute == null ? e.InnerText : e.GetAttribute(attribute)).Trim();
    }

    // The XboxGames\<game>\Content folders, by package name, where the game's files run from.
    static Dictionary<string, string> ContentFolders()
    {
        var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var drive in DriveInfo.GetDrives())
        {
            try
            {
                if (drive.DriveType != DriveType.Fixed) continue;
                var dir = Path.Combine(drive.RootDirectory.FullName, "XboxGames");
                if (!Directory.Exists(dir)) continue;
                foreach (var game in Directory.GetDirectories(dir))
                {
                    var cfg = Path.Combine(game, "Content", "MicrosoftGame.config");
                    if (!File.Exists(cfg)) continue;
                    var x = new XmlDocument();
                    x.Load(cfg);
                    var id = x.GetElementsByTagName("Identity").Cast<XmlElement>().Select(e => e.GetAttribute("Name")).FirstOrDefault();
                    if (!string.IsNullOrEmpty(id)) d[id] = Path.Combine(game, "Content") + "\\";
                }
            }
            catch (Exception) { }
        }
        return d;
    }
}

// ---------- Epic Games Store: installed games from the launcher's manifests ----------

static class Epic
{
    public static string StorePage(string slug)
    {
        return slug == "" ? "com.epicgames.launcher://store/free-games" : "com.epicgames.launcher://store/p/" + slug;
    }

    // Signing in as the Epic Games launcher does (the same public client Legendary and Heroic use): the person signs in on
    // Epic's own page, which then shows a one-time code to paste into the panel. Their password never comes here.
    const string Client = "34a02cf8f4414e29b15921876da36f9a", ClientSecret = "daafbccc737745039dffe53d94fc76cf";
    public const string LoginUrl = "https://www.epicgames.com/id/login?redirectUrl=https%3A%2F%2Fwww.epicgames.com%2Fid%2Fapi%2Fredirect%3FclientId%3D" + Client + "%26responseType%3Dcode";

    public static Dictionary<string, object> Token(string grant, string value)
    {
        var basic = "basic " + Convert.ToBase64String(Encoding.ASCII.GetBytes(Client + ":" + ClientSecret));
        var body = "grant_type=" + grant + "&" + (grant == "authorization_code" ? "code" : grant) + "=" + Uri.EscapeDataString(value) + "&token_type=eg1";
        var t = J.Parse(Web.Send("POST", "https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token", body, "application/x-www-form-urlencoded", basic, 15000)) as Dictionary<string, object>;
        if (t == null || J.S(t, "refresh_token") == "") throw new Exception("Epic sent no sign-in token.");
        return t;
    }

    // Every item on the account: games, add-ons and engine pieces, a page at a time.
    public static List<object> Library(string auth)
    {
        var records = new List<object>();
        var cursor = "";
        do
        {
            var d = J.Parse(Web.Send("GET", "https://library-service.live.use1a.on.epicgames.com/library/api/public/items?includeMetadata=true" +
                (cursor == "" ? "" : "&cursor=" + Uri.EscapeDataString(cursor)), null, "application/json", auth, 20000));
            records.AddRange(J.A(d, "records"));
            var next = J.S(d, "responseMetadata.nextCursor");
            cursor = next == cursor ? "" : next;
        } while (cursor != "" && records.Count < 5000);
        return records;
    }

    static string ManifestDir()
    {
        var data = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        return Path.Combine(data, @"Epic\EpicGamesLauncher\Data\Manifests");
    }

    // Tall box art the launcher already knows, by catalog item id.
    static Dictionary<string, string[]> Art()
    {
        var d = new Dictionary<string, string[]>();
        try
        {
            var f = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"Epic\EpicGamesLauncher\Data\Catalog\catcache.bin");
            if (!File.Exists(f)) return d;
            foreach (var item in (J.Parse(Encoding.UTF8.GetString(Convert.FromBase64String(File.ReadAllText(f)))) as object[]) ?? new object[0])
            {
                Func<string, string> image = (type) => J.A(item, "keyImages").Where(k => J.S(k, "type") == type).Select(k => J.S(k, "url")).FirstOrDefault() ?? "";
                var tall = image("DieselGameBoxTall");
                if (tall != "") d[J.S(item, "id")] = new[] { tall + "?h=600&resize=1", image("DieselGameBox") };
            }
        }
        catch (Exception) { }
        return d;
    }

    public static List<Dictionary<string, object>> Installed()
    {
        var list = new List<Dictionary<string, object>>();
        var dir = ManifestDir();
        if (!Directory.Exists(dir)) return list;
        var art = Art();
        foreach (var f in Directory.GetFiles(dir, "*.item"))
        {
            try
            {
                var m = J.Parse(File.ReadAllText(f));
                if (!J.A(m, "AppCategories").Select(x => Convert.ToString(x)).Contains("games")) continue; // engines, plug-ins
                if (J.Get(m, "bIsIncompleteInstall") is bool && (bool)J.Get(m, "bIsIncompleteInstall")) continue;
                var app = J.S(m, "AppName"); var ns = J.S(m, "CatalogNamespace"); var item = J.S(m, "CatalogItemId");
                if (J.S(m, "MainGameAppName") != "" && J.S(m, "MainGameAppName") != app) continue; // add-ons
                string[] a; art.TryGetValue(item, out a);
                list.Add(J.O("key", "epic:" + app, "source", "epic", "id", app, "item", item, "name", J.S(m, "DisplayName"), "installed", true,
                    "launch", "com.epicgames.launcher://apps/" + ns + "%3A" + item + "%3A" + app + "?action=launch&silent=true",
                    "art", a != null ? a[0] : "", "wide", a != null ? a[1] : "", "size", J.N(m, "InstallSize"),
                    "folders", new object[] { J.S(m, "InstallLocation").TrimEnd('\\') + "\\" }, "last", 0, "minutes", 0));
            }
            catch (Exception) { }
        }
        return list;
    }
}

// ---------- Battle.net: installed games from Windows' list of installed programs ----------

static class BattleNet
{
    // Battle.net's own short codes, which its battlenet:// links start games by.
    static readonly Dictionary<string, string> codes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { "prometheus", "Pro" }, { "fenris", "Fen" }, { "wow", "WoW" }, { "wow_classic", "WoWC" }, { "wow_classic_era", "WoWC" }, { "diablo3", "D3" },
        { "osi", "OSI" }, { "anbs", "ANBS" }, { "hero", "Hero" }, { "s2", "S2" }, { "s1", "S1" }, { "hs_beta", "WTCG" }, { "w3", "W3" },
        { "rtro", "RTRO" }, { "odin", "ODIN" }, { "viper", "VIPR" }, { "lazarus", "LAZR" }, { "zeus", "ZEUS" }, { "fore", "FORE" }, { "auks", "AUKS" },
        { "spot", "SPOT" }, { "aqua", "AQUA" }, { "gryphon", "GRY" } };

    public static List<Dictionary<string, object>> Installed()
    {
        var list = new List<Dictionary<string, object>>();
        foreach (var root in new[] { @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall" })
            using (var k = Registry.LocalMachine.OpenSubKey(root))
            {
                if (k == null) continue;
                foreach (var name in k.GetSubKeyNames())
                    using (var e = k.OpenSubKey(name))
                    {
                        var un = e == null ? "" : Convert.ToString(e.GetValue("UninstallString"));
                        if (!un.Contains("Blizzard Uninstaller")) continue;
                        var m = System.Text.RegularExpressions.Regex.Match(un, @"--uid=([^\s""]+)");
                        var uid = m.Success ? m.Groups[1].Value : "";
                        if (uid == "" || uid.Equals("battle.net", StringComparison.OrdinalIgnoreCase)) continue;
                        var folder = Convert.ToString(e.GetValue("InstallLocation"));
                        string code;
                        var art = Art(uid);
                        list.Add(J.O("key", "bnet:" + uid, "source", "bnet", "id", uid, "name", Convert.ToString(e.GetValue("DisplayName")), "installed", true,
                            "launch", codes.TryGetValue(uid, out code) ? "battlenet://" + code : "battlenet://", "art", art[0], "wide", art[1],
                            "folders", folder == "" ? new object[0] : new object[] { folder.TrimEnd('\\') + "\\" }, "last", 0, "minutes", 0));
                    }
            }
        return list.GroupBy(g => J.S(g, "key")).Select(g => g.First()).ToList();
    }

    // Battle.net's PC games. Which ones the account owns is not kept on this PC, so all are listed; Battle.net shows
    // Install for an owned game and Buy for the rest. Keys match Installed() so an installed game replaces its entry.
    // The third value is the same game's Steam app, for its pictures (most Blizzard games are not on Steam).
    static readonly string[][] games = {
        new[] { "prometheus", "Overwatch 2", "2357570" }, new[] { "fenris", "Diablo IV", "2344520" }, new[] { "wow", "World of Warcraft" },
        new[] { "wow_classic", "World of Warcraft Classic" }, new[] { "diablo3", "Diablo III" }, new[] { "osi", "Diablo II: Resurrected" },
        new[] { "anbs", "Diablo Immortal" }, new[] { "hero", "Heroes of the Storm" }, new[] { "s2", "StarCraft II" },
        new[] { "s1", "StarCraft: Remastered" }, new[] { "hs_beta", "Hearthstone" }, new[] { "w3", "Warcraft III: Reforged" },
        new[] { "rtro", "Blizzard Arcade Collection" }, new[] { "auks", "Call of Duty", "1938090" }, new[] { "odin", "Call of Duty: Modern Warfare (2019)" },
        new[] { "zeus", "Call of Duty: Black Ops Cold War", "1985810" }, new[] { "fore", "Call of Duty: Vanguard", "1985820" }, new[] { "viper", "Call of Duty: Black Ops 4" },
        new[] { "lazarus", "Call of Duty: Modern Warfare 2 Campaign Remastered" } };

    public static List<Dictionary<string, object>> Catalogue()
    {
        return games.Select(g =>
        {
            var art = Art(g[0]);
            return J.O("key", "bnet:" + g[0], "source", "bnet", "id", g[0], "name", g[1], "installed", false, "catalogue", true,
                "launch", "battlenet://" + codes[g[0]],
                "art", art[0] != "" ? art[0] : g.Length > 2 ? Steam.Cdn + g[2] + "/library_600x900.jpg" : "",
                "wide", g.Length > 2 ? Steam.Cdn + g[2] + "/header.jpg" : art[1], "last", 0, "minutes", 0);
        }).ToList();
    }

    // ---------- Pictures from Battle.net's own cache ----------
    // Battle.net keeps each game's card art (portrait, 600x800) in %LOCALAPPDATA%\Battle.net\Cache, named by hash; its
    // catalogue files ({"files": ...}) say which hash is which picture. Served as "bnetcache:<hash>" through ArtCache.
    static readonly Dictionary<string, string> artKeys = new Dictionary<string, string> {
        { "anbs", "anbs#ANUBIS_KEY_ART" }, { "auks", "auks#AUKS_KEY_ART_COD" }, { "diablo3", "diablo_iii#D3_KEY_ART" }, { "fenris", "fenris#FENRIS_KEY_ART" },
        { "fore", "fore#VANGUARD_KEY_ART" }, { "hs_beta", "hearthstone#HS_KEY_ART" }, { "hero", "heroes#HEROES_KEY_ART" }, { "lazarus", "lazarus#LAZARUS_KEY_ART" },
        { "w3", "warcraft_iii#W3_KEY_ART" }, { "odin", "odin#ODIN_KEY_ART" }, { "osi", "osi#OSI_X2_KEY_ART" }, { "rtro", "rtro#RTRO_KEY_ART" },
        { "s2", "starcraft_ii#S2_KEY_ART" }, { "s1", "starcraft_remastered#S1_KEY_ART" }, { "viper", "viper#VIPER_KEY_ART" }, { "zeus", "zeus#ZEUS_KEY_ART" },
        { "wow", "world_of_warcraft_display_hubpanel#WOW_HUB_PANEL_BACKGROUND_MAINLINE" },
        { "wow_classic", "world_of_warcraft_display_hubpanel#WOW_HUB_PANEL_BACKGROUND_CLASSIC_ERA" } };
    static Dictionary<string, string> index;
    static DateTime indexAt;

    public static string CacheDir() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Battle.net\Cache"); }
    public static string CacheFile(string hash) { return Path.Combine(CacheDir(), hash.Substring(0, 2), hash.Substring(2, 2), hash); }

    // { tall, wide } as "bnetcache:" addresses, "" where Battle.net has none on this PC.
    public static string[] Art(string uid)
    {
        if (index == null || (DateTime.UtcNow - indexAt).TotalMinutes > 60) { index = Index(); indexAt = DateTime.UtcNow; }
        string key, hash, tall = "", wide = "";
        if (artKeys.TryGetValue(uid, out key) && index.TryGetValue(key, out hash) && File.Exists(CacheFile(hash))) tall = "bnetcache:" + hash;
        if (key != null)
        {
            var frag = key.Split('#')[0] + "_legacyplaypanel#";
            var w = index.Where(x => x.Key.StartsWith(frag) && x.Key.EndsWith("_BACKGROUND_OLD_PANEL") && File.Exists(CacheFile(x.Value))).OrderBy(x => x.Key.Length).FirstOrDefault();
            if (w.Key != null) wide = "bnetcache:" + w.Value;
        }
        return new[] { tall, wide };
    }

    // Picture name -> hash, from every catalogue file in the cache (the "default" language first).
    static Dictionary<string, string> Index()
    {
        var d = new Dictionary<string, string>();
        var dir = CacheDir();
        if (!Directory.Exists(dir)) return d;
        var start = Encoding.ASCII.GetBytes("{\"files\":");
        foreach (var f in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories))
        {
            try
            {
                var head = new byte[start.Length];
                using (var s = File.OpenRead(f)) if (s.Read(head, 0, head.Length) != head.Length || !head.SequenceEqual(start)) continue;
                var files = J.Get(J.Parse(File.ReadAllText(f)), "files") as Dictionary<string, object>;
                if (files == null) continue;
                foreach (var loc in files.OrderBy(x => x.Key == "default" ? 0 : x.Key == "enUS" ? 1 : 2))
                {
                    var items = loc.Value as Dictionary<string, object>;
                    if (items == null) continue;
                    foreach (var it in items)
                    {
                        var hash = J.S(it.Value, "hash");
                        if (System.Text.RegularExpressions.Regex.IsMatch(hash, "^[0-9a-f]{32}$") && !d.ContainsKey(it.Key)) d[it.Key] = hash;
                    }
                }
            }
            catch (Exception) { }
        }
        return d;
    }
}

// ---------- Who is signed in to each launcher, from what the launchers keep on this PC ----------

static class Accounts
{
    static object cached;
    static DateTime at = DateTime.MinValue;

    public static object Get() { return cached; }

    // From the library build (in the background), at most every 10 minutes.
    public static void Refresh()
    {
        if ((DateTime.UtcNow - at).TotalMinutes < 10 && cached != null) return;
        at = DateTime.UtcNow;
        object xbox = null, bnet = null;
        try { xbox = Xbox(); } catch (Exception e) { Log.Write("games: Xbox account: " + e.Message); }
        try { bnet = BattleNet(); } catch (Exception e) { Log.Write("games: Battle.net account: " + e.Message); }
        cached = J.O("xbox", xbox, "bnet", bnet);
    }

    // The Xbox app's cache: the account it used last (its newest settings file) and that account's profile.
    static object Xbox()
    {
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Packages\Microsoft.GamingApp_8wekyb3d8bbwe");
        var config = Path.Combine(root, @"LocalCache\AppConfig");
        if (!Directory.Exists(config)) return null;
        var newest = new DirectoryInfo(config).GetFiles("cache_XboxPcApp_*.json").Where(f => !f.Name.Contains("anonymous")).OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault();
        if (newest == null) return null;
        var xuid = Path.GetFileNameWithoutExtension(newest.Name).Substring("cache_XboxPcApp_".Length);
        var rows = Lite.Query(Path.Combine(root, @"LocalState\AsyncCache.db"), "select value from AsyncCache where scope = 'user_profile' and key = '" + xuid.Replace("'", "") + "'");
        if (rows.Count == 0) return null;
        var p = J.Parse(rows[0][0]);
        var name = J.S(p, "gamertag.base"); if (name == "") name = J.S(p, "gamertag.legacyGamertag");
        var pic = J.S(p, "gamerpicUrl"); // the padded picture needs a size, or Xbox answers 400
        if (pic != "") pic = pic.Split('&')[0] + "&format=png&w=128&h=128";
        return name == "" ? null : J.O("name", name, "tag", J.S(p, "gamertag.uniqueGamertag"), "avatar", pic);
    }

    // Battle.net's login cache: only the BattleTag is read.
    static object BattleNet()
    {
        var db = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Battle.net\CachedData.db");
        if (!File.Exists(db)) return null;
        var rows = Lite.Query(db, "select battle_tag from login_cache");
        if (rows.Count == 0 || rows[0][0] == "") return null;
        var tag = rows[0][0];
        return J.O("name", tag.Split('#')[0], "tag", tag);
    }
}

// ---------- Reading another program's SQLite file, with the copy of SQLite that comes with Windows ----------
// The file is copied first, so the program that owns it is never locked out and its unsaved journal comes along.

static class Lite
{
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_open_v2(byte[] file, out IntPtr db, int flags, IntPtr vfs);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_prepare_v2(IntPtr db, byte[] sql, int n, out IntPtr st, IntPtr tail);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_step(IntPtr st);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_column_count(IntPtr st);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern IntPtr sqlite3_column_blob(IntPtr st, int i);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_column_bytes(IntPtr st, int i);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_finalize(IntPtr st);
    [DllImport("winsqlite3.dll", CallingConvention = CallingConvention.StdCall)] static extern int sqlite3_close(IntPtr db);

    public static List<string[]> Query(string file, string sql)
    {
        var rows = new List<string[]>();
        if (!File.Exists(file)) return rows;
        var copy = Path.Combine(Path.GetTempPath(), "xcc-" + Guid.NewGuid().ToString("N") + ".db");
        try
        {
            foreach (var ext in new[] { "", "-wal" })
                if (File.Exists(file + ext))
                    using (var from = new FileStream(file + ext, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    using (var to = File.Create(copy + ext)) from.CopyTo(to);
            IntPtr db;
            if (sqlite3_open_v2(Encoding.UTF8.GetBytes(copy + "\0"), out db, 2, IntPtr.Zero) != 0) { sqlite3_close(db); return rows; } // read and write: the copy's journal is folded in
            try
            {
                IntPtr st;
                if (sqlite3_prepare_v2(db, Encoding.UTF8.GetBytes(sql + "\0"), -1, out st, IntPtr.Zero) != 0) return rows;
                try
                {
                    while (sqlite3_step(st) == 100)
                    {
                        var n = sqlite3_column_count(st);
                        var row = new string[n];
                        for (int i = 0; i < n; i++)
                        {
                            var len = sqlite3_column_bytes(st, i);
                            var b = new byte[len];
                            if (len > 0) Marshal.Copy(sqlite3_column_blob(st, i), b, 0, len);
                            row[i] = Encoding.UTF8.GetString(b);
                        }
                        rows.Add(row);
                    }
                }
                finally { sqlite3_finalize(st); }
            }
            finally { sqlite3_close(db); }
        }
        finally { foreach (var ext in new[] { "", "-wal", "-shm" }) try { File.Delete(copy + ext); } catch (Exception) { } }
        return rows;
    }
}
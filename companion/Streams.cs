using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// Twitch and Kick (widget\scripts\streams.js): which pinned streamers are live, sign-ins for the optional streamer tools,
// and the pictures the panel shows (avatars, thumbnails, chat emotes and badges) from the platforms' own CDNs.
//
// Twitch: the official Helix API. Helix needs a client id and a token. A public app cannot ship a client secret, so this
//   uses Twitch's Device Code flow for a "Public" client: the person signs in on twitch.tv in their own browser and types
//   a short code; no secret and no password ever reach the app. The client id is not a secret (Twitch says so); it is
//   either built in (BuiltInTwitchId, once the project registers one) or the person's own app's id from Connections.
//   Chat is read by the panel itself, anonymously over Twitch's IRC WebSocket: no sign-in needed for that.
// Kick: the official public API (api.kick.com). Every Kick token needs the app's client secret, even with PKCE, so the
//   person registers their own Kick app and pastes its id and secret (kept with DPAPI, never in the layout). Kick has no
//   official way to read chat from a desktop app (only webhooks to a public server); its own chat page is shown instead.
//   Kick's terms forbid automated access outside its API, so its website's internal JSON and chat socket are not used.
// Live checks run every 90 s while a screen shows streams, or all the time while a pinned streamer has alerts on.
partial class StreamsService : Service
{
    // A Public Twitch client id registered for this project (dev.twitch.tv, Client Type "Public"), when there is one.
    // Client ids are public by Twitch's own docs. Empty: each person adds their own under Connections.
    const string BuiltInTwitchId = "";
    // Chat tools: sending, and moderating in channels where the person is the broadcaster or a moderator (StreamsMod.cs).
    // Each tool in the panel shows only when the sign-in holds its scope.
    const string TwitchToolScopes = "user:write:chat moderator:manage:banned_users moderator:manage:chat_messages moderator:manage:chat_settings"
        + " moderator:manage:automod moderator:read:followers moderator:manage:shoutouts moderator:manage:warnings moderator:manage:unban_requests"
        + " user:read:moderated_channels channel:manage:raids moderation:read clips:edit channel:manage:broadcast " + TwitchFollowScope;
    // Who you follow, for the Who's live tile's "everyone I follow" choice: asked for with or without chat tools.
    const string TwitchFollowScope = "user:read:follows";
    // Polls and ads work only for affiliates and partners: asked for only when the person switches that on, never with the rest.
    static readonly Dictionary<string, string> TwitchMore = new Dictionary<string, string> { { "polls", "channel:manage:polls" }, { "ads", "channel:read:ads channel:manage:ads" } };
    // Tests point this at a stand-in server on this PC.
    static string HelixUrl = "https://api.twitch.tv/helix/";
    const string KickToolScopes = "user:read chat:write moderation:ban moderation:chat_message:manage";
    public const string KickRedirect = "http://localhost:47820/auth/kick";
    static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    readonly object gate = new object();
    // Twitch sign-in in progress: the code shown to the person, until it expires.
    string deviceCode, userCode, verifyUri; DateTime deviceUntil; bool deviceTools; string deviceProblem = "";
    string twitchProblem = "", kickProblem = "";
    // Kick: app token (client credentials), and a PKCE sign-in waiting for the browser to come back.
    string kickAppToken; DateTime kickAppUntil;
    string kickState, kickVerifier; DateTime kickStateUntil; bool kickStateTools;
    // Profile pictures and display names change rarely: asked for at most every 6 hours.
    readonly Dictionary<string, object[]> people = new Dictionary<string, object[]>(); // "p:name" -> [display, avatar, id, at]
    object[] lastLive = new object[0];
    long checkedAt;
    // Twitch broadcaster ids by login, for chat tools.
    readonly Dictionary<string, string> twitchIds = new Dictionary<string, string>();

    public StreamsService() : base("streams", 90000) { }

    static long Ms(DateTime utc) { return (long)(utc - Epoch).TotalMilliseconds; }

    // Live alerts pop up on any page, so keep checking while a pinned streamer has alerts on.
    int usedRev = -1; bool used;
    public override bool AlwaysOn
    {
        get
        {
            if (Store.Revision != usedRev)
            {
                usedRev = Store.Revision;
                used = Pinned().Any(p => p.Alert);
            }
            return used;
        }
    }

    class Pin { public string P, Name; public bool Alert; }

    // The pinned streamers, from the layout: streams.pinned = [{ p: 'twitch' | 'kick' | 'youtube', name, alert }].
    // A YouTube name is a channel id (UC...) or an @handle, kept in its own case.
    static List<Pin> Pinned()
    {
        var list = new List<Pin>();
        foreach (var o in J.A(Store.Config, "streams.pinned"))
        {
            var p = J.S(o, "p"); var name = p == "youtube" ? CleanYouTube(J.S(o, "name")) : Clean(J.S(o, "name"));
            if ((p != "twitch" && p != "kick" && p != "youtube") || name == "" || list.Any(x => x.P == p && x.Name == name)) continue;
            list.Add(new Pin { P = p, Name = name, Alert = !(J.Get(o, "alert") is bool) || J.B(o, "alert") });
            if (list.Count >= 100) break;
        }
        return list;
    }

    // A channel name as both sites allow them: letters, digits, _ and - (Kick slugs), lower case.
    public static string Clean(string name)
    {
        name = (name ?? "").Trim().ToLowerInvariant();
        var m = Regex.Match(name, @"(?:twitch\.tv|kick\.com)/([a-z0-9_\-]+)");
        if (m.Success) name = m.Groups[1].Value;
        name = name.TrimStart('@', '#');
        return Regex.IsMatch(name, @"^[a-z0-9_][a-z0-9_\-]{0,24}$") ? name : "";
    }

    // A YouTube channel: "UC" and 22 more characters, or an @handle (from a link or typed).
    public static string CleanYouTube(string name)
    {
        name = (name ?? "").Trim();
        var m = Regex.Match(name, @"youtube\.com/(?:channel/(UC[\w\-]{22})|(@[\w.\-]{3,30}))");
        if (m.Success) name = m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value;
        if (Regex.IsMatch(name, @"^UC[\w\-]{22}$")) return name;
        if (!name.StartsWith("@")) name = "@" + name;
        return Regex.IsMatch(name, @"^@[\w.\-]{3,30}$") ? name.ToLowerInvariant() : "";
    }

    string TwitchId { get { var own = Store.Secret("twitchClientId"); return own != "" ? own : BuiltInTwitchId; } }

    // ---------- HTTP with the headers these APIs need ----------

    static string Call(string method, string url, string body, string type, params string[] headers)
    {
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Method = method;
        r.Timeout = r.ReadWriteTimeout = 15000;
        r.UserAgent = "XeneonControlCenter/1.0";
        r.Accept = "application/json";
        for (int i = 0; i + 1 < headers.Length; i += 2) if (headers[i + 1] != null) r.Headers[headers[i]] = headers[i + 1];
        if (body != null)
        {
            var data = Encoding.UTF8.GetBytes(body);
            r.ContentType = type;
            r.ContentLength = data.Length;
            using (var s = r.GetRequestStream()) s.Write(data, 0, data.Length);
        }
        else if (method != "GET") r.ContentLength = 0;
        try
        {
            using (var res = r.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res == null) throw;
            using (res)
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) throw new HttpFail((int)res.StatusCode, reader.ReadToEnd());
        }
    }

    static string Form(params string[] pairs)
    {
        var b = new StringBuilder();
        for (int i = 0; i + 1 < pairs.Length; i += 2)
        {
            if (b.Length > 0) b.Append('&');
            b.Append(Uri.EscapeDataString(pairs[i])).Append('=').Append(Uri.EscapeDataString(pairs[i + 1] ?? ""));
        }
        return b.ToString();
    }

    // What an API said when it refused, in a line for the panel.
    static string Said(HttpFail e)
    {
        object o = null;
        try { o = J.Parse(e.Body); } catch (Exception) { }
        var m = J.S(o, "message");
        if (m == "") m = J.S(o, "error_description");
        if (m == "") m = J.S(o, "error");
        return m != "" ? m : "HTTP " + e.Status;
    }

    // ---------- Twitch sign-in (Device Code flow, public client: no secret) ----------

    object TwitchToken() { var t = Store.Secret("twitchToken"); return t == "" ? null : J.Parse(t); }

    // A usable access token, refreshed when it is near its end. Null when not signed in (or the sign-in has lapsed).
    string TwitchAccess()
    {
        lock (gate)
        {
            var t = TwitchToken();
            if (t == null) return null;
            if (J.N(t, "until") - Ms(DateTime.UtcNow) > 120000) return J.S(t, "access");
            try
            {
                // Public clients refresh with the client id alone; each refresh token works once, so the new one is kept at once.
                var res = J.Parse(Call("POST", "https://id.twitch.tv/oauth2/token", Form("grant_type", "refresh_token", "refresh_token", J.S(t, "refresh"), "client_id", J.S(t, "client")), "application/x-www-form-urlencoded"));
                var d = (Dictionary<string, object>)t;
                d["access"] = J.S(res, "access_token");
                d["refresh"] = J.S(res, "refresh_token");
                d["until"] = Ms(DateTime.UtcNow) + (long)J.N(res, "expires_in") * 1000;
                Store.SetSecret("twitchToken", J.Text(d));
                twitchProblem = "";
                return J.S(d, "access");
            }
            catch (HttpFail e)
            {
                if (e.Status == 400 || e.Status == 401)
                {
                    Store.SetSecret("twitchToken", "");
                    twitchProblem = "Your Twitch sign-in ended. Sign in again under Connections.";
                    Log.Write("streams: Twitch sign-in ended (" + Said(e) + ")");
                    return null;
                }
                throw;
            }
        }
    }

    string Helix(string method, string path, object body = null)
    {
        var access = TwitchAccess();
        if (access == null) throw new ArgumentException("Sign in to Twitch first, under Connections.");
        var t = TwitchToken();
        try
        {
            return Call(method, HelixUrl + path, body == null ? null : J.Text(body), "application/json",
                "Client-Id", J.S(t, "client"), "Authorization", "Bearer " + access);
        }
        catch (HttpFail e)
        {
            if (e.Status == 401) lock (gate) { var d = TwitchToken() as Dictionary<string, object>; if (d != null) { d["until"] = 0; Store.SetSecret("twitchToken", J.Text(d)); } }
            throw new ArgumentException("Twitch: " + Said(e));
        }
    }

    // The permissions to ask for: the usual ones, what was just switched on, and any extra this sign-in already has.
    string TwitchAsk(bool tools, IEnumerable<string> more)
    {
        if (!tools) return TwitchFollowScope;
        var want = more.Where(TwitchMore.ContainsKey).Select(x => TwitchMore[x]).Concat(TwitchMore.Values.Where(v => v.Split(' ').All(TwitchHas)));
        return string.Join(" ", new[] { TwitchToolScopes }.Concat(want.Distinct()));
    }

    object StartTwitch(bool tools, IEnumerable<string> more)
    {
        var id = TwitchId;
        if (id == "") throw new ArgumentException("Add your Twitch app's Client ID first.");
        object res; var scopes = TwitchAsk(tools, more);
        try { res = J.Parse(Call("POST", "https://id.twitch.tv/oauth2/device", Form("client_id", id, "scopes", scopes), "application/x-www-form-urlencoded")); }
        catch (HttpFail e) { throw new ArgumentException("Twitch refused: " + Said(e) + ". Check that the app's Client Type is Public."); }
        lock (gate)
        {
            deviceCode = J.S(res, "device_code"); userCode = J.S(res, "user_code"); verifyUri = J.S(res, "verification_uri");
            deviceUntil = DateTime.UtcNow.AddSeconds(Math.Max(60, J.N(res, "expires_in")));
            deviceTools = tools; deviceProblem = "";
        }
        // Twitch's own page, in the PC's browser; the person signs in there (never in this app).
        if (verifyUri.StartsWith("https://www.twitch.tv/") || verifyUri.StartsWith("https://id.twitch.tv/")) Process.Start(new ProcessStartInfo(verifyUri) { UseShellExecute = true });
        var code = deviceCode;
        var wait = Math.Max(5, (int)J.N(res, "interval"));
        new Thread(() => WaitTwitch(id, code, wait, tools, scopes)) { IsBackground = true, Name = "streams-signin" }.Start();
        Log.Write("streams: Twitch sign-in started" + (tools ? " with chat tools" : ""));
        return null;
    }

    void WaitTwitch(string client, string code, int wait, bool tools, string scopes)
    {
        while (true)
        {
            Thread.Sleep(wait * 1000);
            lock (gate) if (deviceCode != code || DateTime.UtcNow > deviceUntil) { if (deviceCode == code) { deviceCode = null; deviceProblem = "The code ran out. Press Sign in again."; Changes.Bump(); } return; }
            try
            {
                var res = J.Parse(Call("POST", "https://id.twitch.tv/oauth2/token", Form("client_id", client, "scopes", scopes, "device_code", code,
                    "grant_type", "urn:ietf:params:oauth:grant-type:device_code"), "application/x-www-form-urlencoded"));
                var token = J.O("client", client, "access", J.S(res, "access_token"), "refresh", J.S(res, "refresh_token"),
                    "until", Ms(DateTime.UtcNow) + (long)J.N(res, "expires_in") * 1000, "tools", tools, "scopes", J.A(res, "scope"));
                // Who signed in (for chat tools): a failure here must not throw away the token Twitch just granted (MyTwitchId asks again).
                try
                {
                    var me = J.Parse(Call("GET", "https://api.twitch.tv/helix/users", null, null, "Client-Id", client, "Authorization", "Bearer " + J.S(res, "access_token")));
                    token["login"] = J.S(me, "data.0.login"); token["id"] = J.S(me, "data.0.id"); token["name"] = J.S(me, "data.0.display_name");
                }
                catch (Exception e) { Log.Write("streams: Twitch profile: " + e.Message); }
                lock (gate) { Store.SetSecret("twitchToken", J.Text(token)); deviceCode = null; twitchProblem = ""; }
                Log.Write("streams: signed in to Twitch" + (tools ? " with chat tools" : ""));
                Refresh();
                Changes.Bump();
                return;
            }
            catch (HttpFail e)
            {
                var said = Said(e);
                if (said.Contains("authorization_pending")) continue;
                if (said.Contains("slow_down")) { wait += 5; continue; }
                lock (gate) if (deviceCode == code) { deviceCode = null; deviceProblem = said.Contains("denied") ? "Sign-in was declined on Twitch." : "Twitch sign-in failed: " + said; }
                Log.Write("streams: Twitch sign-in failed: " + said);
                Changes.Bump();
                return;
            }
            catch (Exception e) { Log.Write("streams: Twitch sign-in: " + e.Message); }
        }
    }

    void SignOutTwitch()
    {
        var t = TwitchToken();
        Store.SetSecret("twitchToken", "");
        if (t != null)
            try { Call("POST", "https://id.twitch.tv/oauth2/revoke", Form("client_id", J.S(t, "client"), "token", J.S(t, "access")), "application/x-www-form-urlencoded"); }
            catch (Exception) { } // signed out here either way
        lock (gate) twitchIds.Clear();
        Log.Write("streams: signed out of Twitch");
    }

    // ---------- Kick (official API; the person's own app id and secret) ----------

    string KickApp()
    {
        lock (gate)
        {
            if (kickAppToken != null && DateTime.UtcNow < kickAppUntil) return kickAppToken;
            var id = Store.Secret("kickClientId"); var secret = Store.Secret("kickClientSecret");
            if (id == "" || secret == "") return null;
            try
            {
                var res = J.Parse(Call("POST", "https://id.kick.com/oauth/token", Form("grant_type", "client_credentials", "client_id", id, "client_secret", secret), "application/x-www-form-urlencoded"));
                kickAppToken = J.S(res, "access_token");
                var life = J.N(res, "expires_in");
                kickAppUntil = DateTime.UtcNow.AddSeconds(life > 120 ? life - 60 : 3600);
                kickProblem = "";
                return kickAppToken;
            }
            catch (HttpFail e)
            {
                kickProblem = "Kick did not accept your app's id and secret (" + Said(e) + ").";
                kickAppToken = null;
                return null;
            }
        }
    }

    object KickToken() { var t = Store.Secret("kickToken"); return t == "" ? null : J.Parse(t); }

    string KickUser()
    {
        lock (gate)
        {
            var t = KickToken();
            if (t == null) return null;
            if (J.N(t, "until") - Ms(DateTime.UtcNow) > 120000) return J.S(t, "access");
            try
            {
                var res = J.Parse(Call("POST", "https://id.kick.com/oauth/token", Form("grant_type", "refresh_token", "refresh_token", J.S(t, "refresh"),
                    "client_id", Store.Secret("kickClientId"), "client_secret", Store.Secret("kickClientSecret")), "application/x-www-form-urlencoded"));
                var d = (Dictionary<string, object>)t;
                d["access"] = J.S(res, "access_token");
                if (J.S(res, "refresh_token") != "") d["refresh"] = J.S(res, "refresh_token");
                d["until"] = Ms(DateTime.UtcNow) + (long)Math.Max(600, J.N(res, "expires_in")) * 1000;
                Store.SetSecret("kickToken", J.Text(d));
                return J.S(d, "access");
            }
            catch (HttpFail e)
            {
                if (e.Status == 400 || e.Status == 401) { Store.SetSecret("kickToken", ""); kickProblem = "Your Kick sign-in ended. Sign in again under Connections."; return null; }
                throw;
            }
        }
    }

    static string Base64Url(byte[] b) { return Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_'); }

    object StartKick(bool tools)
    {
        var id = Store.Secret("kickClientId");
        if (id == "" || Store.Secret("kickClientSecret") == "") throw new ArgumentException("Save your Kick app's Client ID and secret first.");
        // Only open Kick's page for an app Kick accepts.
        if (KickApp() == null) throw new ArgumentException(kickProblem != "" ? kickProblem : "Kick did not accept your app.");
        var bytes = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        var verifier = Base64Url(bytes);
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        var state = Base64Url(bytes);
        string challenge;
        using (var sha = SHA256.Create()) challenge = Base64Url(sha.ComputeHash(Encoding.ASCII.GetBytes(verifier)));
        lock (gate) { kickState = state; kickVerifier = verifier; kickStateUntil = DateTime.UtcNow.AddMinutes(10); kickStateTools = tools; }
        var url = "https://id.kick.com/oauth/authorize?" + Form("client_id", id, "response_type", "code", "redirect_uri", KickRedirect, "state", state,
            "scope", KickToolScopes, "code_challenge", challenge, "code_challenge_method", "S256");
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        Log.Write("streams: Kick sign-in started");
        return null;
    }

    // Kick sends the browser back here (Server.cs: /auth/kick, no key: the one-time state is what is checked).
    public static void KickCallback(HttpListenerContext c)
    {
        var me = Program.Services["streams"] as StreamsService;
        string text;
        try { text = me.FinishKick(c.Request.QueryString["state"], c.Request.QueryString["code"], c.Request.QueryString["error"]); }
        catch (Exception e) { text = "Kick sign-in failed: " + e.Message; Log.Write("streams: Kick sign-in failed: " + e.Message); }
        var page = "<!DOCTYPE html><meta charset=\"utf-8\"><title>TileDock</title><body style=\"font:16px Segoe UI,sans-serif;background:#111;color:#eee;padding:40px\"><h2>"
            + WebUtility.HtmlEncode(text) + "</h2><p>You can close this tab.</p>";
        var data = Encoding.UTF8.GetBytes(page);
        c.Response.StatusCode = 200;
        c.Response.ContentType = "text/html; charset=utf-8";
        c.Response.Headers["Cache-Control"] = "no-store";
        c.Response.Headers["X-Frame-Options"] = "DENY";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    string FinishKick(string state, string code, string error)
    {
        string verifier; bool tools;
        lock (gate)
        {
            if (kickState == null || state == null || DateTime.UtcNow > kickStateUntil
                || !CryptographicEquals(state, kickState)) throw new ArgumentException("this sign-in link is old or was not started here. Press Sign in again under Connections.");
            verifier = kickVerifier; tools = kickStateTools;
            kickState = null; kickVerifier = null; // once only
        }
        if (!string.IsNullOrEmpty(error)) return "Kick sign-in was cancelled.";
        if (string.IsNullOrEmpty(code)) throw new ArgumentException("Kick sent no code.");
        object res;
        try
        {
            res = J.Parse(Call("POST", "https://id.kick.com/oauth/token", Form("grant_type", "authorization_code", "code", code, "client_id", Store.Secret("kickClientId"),
                "client_secret", Store.Secret("kickClientSecret"), "redirect_uri", KickRedirect, "code_verifier", verifier), "application/x-www-form-urlencoded"));
        }
        catch (HttpFail e) { throw new ArgumentException(Said(e)); }
        var token = J.O("access", J.S(res, "access_token"), "refresh", J.S(res, "refresh_token"), "until", Ms(DateTime.UtcNow) + (long)Math.Max(600, J.N(res, "expires_in")) * 1000, "tools", tools,
            "scope", J.S(res, "scope") != "" ? J.S(res, "scope") : KickToolScopes);
        try
        {
            var who = J.Parse(Call("GET", "https://api.kick.com/public/v1/users", null, null, "Authorization", "Bearer " + J.S(res, "access_token")));
            token["login"] = J.S(who, "data.0.name"); token["id"] = J.S(who, "data.0.user_id");
        }
        catch (Exception) { }
        Store.SetSecret("kickToken", J.Text(token));
        Log.Write("streams: signed in to Kick");
        Changes.Bump();
        return "Kick is connected to TileDock.";
    }

    static bool CryptographicEquals(string a, string b)
    {
        if (a.Length != b.Length) return false;
        int diff = 0;
        for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
        return diff == 0;
    }

    string KickApi(string method, string path, object body, string token)
    {
        try { return Call(method, "https://api.kick.com/public/v1/" + path, body == null ? null : J.Text(body), "application/json", "Authorization", "Bearer " + token); }
        catch (HttpFail e) { throw new ArgumentException("Kick: " + Said(e)); }
    }

    // ---------- Live checks ----------

    object[] lastOff = new object[0], lastVideos = new object[0], lastFollows = new object[0];
    // When an offline Twitch channel streams next, from its own schedule: login -> [start in ms (0: none), title, asked at].
    readonly Dictionary<string, object[]> nextStreams = new Dictionary<string, object[]>();
    string lastTp = "", lastKp = "", lastYp = "", lastPinsKey = "";
    volatile bool forceCheck;

    protected override object Read()
    {
        var pinsKey = J.Text(J.A(Store.Config, "streams.pinned"));
        // Server.cs refreshes the service after every action (watch, badges, a user card...): the live checks themselves
        // run only on the 90 s timer, a changed pin list, or "check".
        if (forceCheck || pinsKey != lastPinsKey || Ms(DateTime.UtcNow) - checkedAt >= 85000) { forceCheck = false; CheckLive(); lastPinsKey = pinsKey; }
        var t = TwitchToken(); var k = KickToken();
        Dictionary<string, object> snap;
        lock (gate)
        {
            var signing = deviceCode != null && DateTime.UtcNow < deviceUntil;
            snap = J.O(
                "twitch", J.O("clientId", TwitchId != "", "builtIn", BuiltInTwitchId != "" && Store.Secret("twitchClientId") == "", "signedIn", t != null, "login", J.S(t, "login"), "name", J.S(t, "name"),
                    "tools", t != null && J.B(t, "tools"), "problem", lastTp != "" ? lastTp : twitchProblem,
                    "code", signing ? userCode : null, "uri", signing ? verifyUri : null, "codeProblem", deviceProblem),
                "kick", J.O("app", Store.Secret("kickClientId") != "" && Store.Secret("kickClientSecret") != "", "signedIn", k != null, "login", J.S(k, "login"), "tools", k != null && J.B(k, "tools"),
                    "problem", lastKp != "" ? lastKp : kickProblem, "redirect", KickRedirect),
                "youtube", J.O("key", Store.Secret("youtubeKey") != "", "problem", lastYp),
                "web", J.O("open", StreamsWeb.IsOpen, "used", StreamsWeb.Used, "edge", StreamsWeb.HasEdge),
                "live", lastLive, "off", lastOff, "follows", lastFollows, "videos", lastVideos, "at", checkedAt);
        }
        ModSnapshot((Dictionary<string, object>)snap["twitch"], (Dictionary<string, object>)snap["kick"]);
        return snap;
    }

    void CheckLive()
    {
        var pins = Pinned();
        var live = new List<object>();
        var off = new List<object>();
        var twitchPins = pins.Where(p => p.P == "twitch").ToList();
        var kickPins = pins.Where(p => p.P == "kick").ToList();
        string tp = "", kp = "";

        if (twitchPins.Count > 0)
        {
            // A network failure (or Twitch refusing) here is that check's problem, never the whole snapshot's.
            try
            {
                if (TwitchAccess() == null) tp = TwitchId == "" ? "Add a Twitch app under Connections to see who is live." : "Sign in to Twitch under Connections to see who is live.";
                else ReadTwitch(twitchPins, live, off);
            }
            catch (Exception e) { tp = e is ArgumentException ? e.Message : "Twitch could not be reached (" + e.Message + ")."; }
        }
        if (kickPins.Count > 0)
        {
            try
            {
                var token = KickApp();
                if (token == null) kp = kickProblem != "" ? kickProblem : "Add your Kick app under Connections to see who is live.";
                else ReadKick(kickPins, token, live, off);
            }
            catch (Exception e) { kp = e is ArgumentException ? e.Message : "Kick could not be reached (" + e.Message + ")."; }
        }
        var ytPins = pins.Where(p => p.P == "youtube").ToList();
        string yp = "";
        var videos = new List<object>();
        // YouTube channels whose live state this check could not learn (their own feed or the live call failed).
        var ytUnknown = new HashSet<string>(); bool ytAll = false;
        if (ytPins.Count > 0)
            try { yp = ReadYouTube(ytPins, live, off, videos, ytUnknown); }
            catch (Exception e) { yp = e.Message; ytAll = true; }
        // A failed check keeps the last answer for those streamers rather than calling them offline.
        foreach (var o in lastLive)
        {
            var p = J.S(o, "p"); var name = J.S(o, "name");
            if ((p == "twitch" && tp != "" || p == "kick" && kp != "" || p == "youtube" && (ytAll || ytUnknown.Contains(name))) && pins.Any(x => x.P == p && x.Name == name)
                && !live.Any(x => J.S(x, "p") == p && J.S(x, "name") == name))
            {
                live.Add(o);
                off.RemoveAll(x => J.S(x, "p") == p && J.S(x, "name") == name);
            }
        }
        // One more call, only while a Who's live tile asks for everyone you follow. A failed one keeps the last answer.
        var follows = lastFollows;
        if (!J.Text(Store.Config ?? "").Contains("\"follows\":true") || !TwitchHas("user:read:follows")) follows = new object[0];
        else if (Shown)
            try { follows = Followed(pins); }
            catch (Exception e) { if (tp == "") tp = e is ArgumentException ? e.Message : "Twitch could not be reached (" + e.Message + ")."; }
        lock (gate)
        {
            lastFollows = follows;
            lastLive = live.ToArray(); lastOff = off.ToArray(); lastVideos = videos.ToArray();
            lastTp = tp; lastKp = kp; lastYp = yp;
            checkedAt = Ms(DateTime.UtcNow);
        }
    }

    void ReadTwitch(List<Pin> pins, List<object> live, List<object> off)
    {
        var logins = string.Join("&", pins.Select(p => "user_login=" + Uri.EscapeDataString(p.Name)));
        var streams = J.A(J.Parse(Helix("GET", "streams?first=100&" + logins)), "data");
        People("twitch", pins.Select(p => p.Name).ToList());
        // Twitch's player asks for a sign-in on a stream with content labels (a mature-rated game such as Rust, among
        // others), and the streams' is_mature flag no longer says so: the labels are on the channel, read here in one call.
        var gated = new HashSet<string>();
        var ids = streams.Select(x => J.S(x, "user_id")).Where(x => x != "").Distinct().Take(100).ToList();
        if (ids.Count > 0)
            try
            {
                foreach (var ch in J.A(J.Parse(Helix("GET", "channels?" + string.Join("&", ids.Select(i => "broadcaster_id=" + Uri.EscapeDataString(i))))), "data"))
                    if (J.A(ch, "content_classification_labels").Length > 0) gated.Add(J.S(ch, "broadcaster_id"));
            }
            catch (Exception e) { Log.Write("twitch: content labels: " + e.Message); }
        int asked = 0;
        foreach (var p in pins)
        {
            var s = streams.FirstOrDefault(x => J.S(x, "user_login").ToLowerInvariant() == p.Name);
            var who = Person("twitch", p.Name);
            if (s == null)
            {
                if (Shown && asked < 5 && NextStreamDue(p.Name)) { asked++; AskNextStream(p.Name, who[2] as string); }
                object[] next;
                lock (gate) nextStreams.TryGetValue(p.Name, out next);
                var on = next != null && (long)next[0] > Ms(DateTime.UtcNow);
                off.Add(J.O("p", "twitch", "name", p.Name, "display", who[0], "avatar", who[1], "next", on ? next[0] : 0L, "nextTitle", on ? next[1] : ""));
                continue;
            }
            live.Add(TwitchLive(s, p.Name, who, gated.Contains(J.S(s, "user_id"))));
            lock (gate) twitchIds[p.Name] = J.S(s, "user_id");
        }
    }

    static object TwitchLive(object s, string name, object[] who, bool gated)
    {
        DateTime started;
        var since = DateTime.TryParse(J.S(s, "started_at"), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out started) ? Ms(started) : 0;
        return J.O("p", "twitch", "name", name, "display", J.S(s, "user_name") != "" ? J.S(s, "user_name") : who[0], "avatar", who[1],
            "title", J.S(s, "title"), "game", J.S(s, "game_name"), "viewers", (long)J.N(s, "viewer_count"), "since", since,
            "thumb", J.S(s, "thumbnail_url").Replace("{width}", "440").Replace("{height}", "248"), "mature", J.B(s, "is_mature") || gated);
    }

    // Everyone you follow on Twitch who is live and not already pinned, most viewers first.
    object[] Followed(List<Pin> pins)
    {
        var streams = J.A(J.Parse(Helix("GET", "streams/followed?first=50&user_id=" + MyTwitchId())), "data")
            .Where(s => !pins.Any(p => p.P == "twitch" && p.Name == J.S(s, "user_login").ToLowerInvariant())).ToList();
        People("twitch", streams.Select(s => J.S(s, "user_login").ToLowerInvariant()).ToList());
        return streams.Select(s => { var login = J.S(s, "user_login").ToLowerInvariant(); return TwitchLive(s, login, Person("twitch", login), false); }).ToArray();
    }

    // Schedules change rarely: each is asked for at most every 6 hours, and at most 5 a check.
    bool NextStreamDue(string login)
    {
        object[] had;
        lock (gate) return !nextStreams.TryGetValue(login, out had) || DateTime.UtcNow - (DateTime)had[2] > TimeSpan.FromHours(6) || (long)had[0] > 0 && (long)had[0] < Ms(DateTime.UtcNow);
    }

    void AskNextStream(string login, string id)
    {
        long at = 0; var title = "";
        try
        {
            if (!string.IsNullOrEmpty(id))
            {
                var d = J.Get(J.Parse(Helix("GET", "schedule?first=5&broadcaster_id=" + Uri.EscapeDataString(id))), "data");
                var next = NextSegment(d, DateTime.UtcNow);
                if (next != null) { at = (long)next[0]; title = (string)next[1]; }
            }
        }
        catch (Exception) { } // most channels keep no schedule: Twitch answers 404
        lock (gate) nextStreams[login] = new object[] { at, title, DateTime.UtcNow };
    }

    // The first stream still to come in a channel's schedule: not cancelled, and not during a break. [start in ms, title] or null.
    static object[] NextSegment(object data, DateTime now)
    {
        Func<string, DateTime?> time = (x) => { DateTime t; return DateTime.TryParse(x, null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out t) ? t : (DateTime?)null; };
        DateTime? away = time(J.S(data, "vacation.start_time")), back = time(J.S(data, "vacation.end_time"));
        foreach (var s in J.A(data, "segments"))
        {
            var start = time(J.S(s, "start_time"));
            if (start == null || start <= now || J.S(s, "canceled_until") != "" || away != null && back != null && start >= away && start <= back) continue;
            return new object[] { Ms(start.Value), J.S(s, "title") };
        }
        return null;
    }

    // Display names and pictures, kept for 6 hours.
    void People(string p, List<string> names)
    {
        var now = DateTime.UtcNow;
        List<string> want;
        lock (gate) want = names.Where(n => { object[] w; return !people.TryGetValue(p + ":" + n, out w) || now - (DateTime)w[3] > TimeSpan.FromHours(6); }).ToList();
        if (want.Count == 0) return;
        try
        {
            if (p == "twitch")
            {
                var users = J.A(J.Parse(Helix("GET", "users?" + string.Join("&", want.Select(n => "login=" + Uri.EscapeDataString(n))))), "data");
                lock (gate)
                    foreach (var n in want)
                    {
                        var u = users.FirstOrDefault(x => J.S(x, "login") == n);
                        people[p + ":" + n] = new object[] { u == null ? n : J.S(u, "display_name"), u == null ? "" : J.S(u, "profile_image_url"), u == null ? "" : J.S(u, "id"), now };
                        if (u != null) twitchIds[n] = J.S(u, "id");
                    }
            }
        }
        catch (Exception e) { Log.Write("streams: profiles: " + e.Message); }
    }

    object[] Person(string p, string name)
    {
        object[] w;
        lock (gate) return people.TryGetValue(p + ":" + name, out w) ? w : new object[] { name, "", "", DateTime.MinValue };
    }

    void ReadKick(List<Pin> pins, string token, List<object> live, List<object> off)
    {
        var channels = new List<object>();
        for (int i = 0; i < pins.Count; i += 50)
            channels.AddRange(J.A(J.Parse(KickApi("GET", "channels?" + string.Join("&", pins.Skip(i).Take(50).Select(p => "slug=" + Uri.EscapeDataString(p.Name))), null, token)), "data"));
        // Pictures: Kick's users endpoint, by the channels' user ids (once every 6 hours).
        var now = DateTime.UtcNow;
        var ids = new List<string>();
        lock (gate)
            foreach (var ch in channels)
            {
                object[] w;
                var slug = J.S(ch, "slug").ToLowerInvariant();
                if (!people.TryGetValue("kick:" + slug, out w) || now - (DateTime)w[3] > TimeSpan.FromHours(6)) ids.Add(J.S(ch, "broadcaster_user_id"));
            }
        if (ids.Count > 0)
            try
            {
                var users = J.A(J.Parse(KickApi("GET", "users?" + string.Join("&", ids.Select(x => "id=" + Uri.EscapeDataString(x))), null, token)), "data");
                lock (gate)
                    foreach (var ch in channels)
                    {
                        var u = users.FirstOrDefault(x => J.S(x, "user_id") == J.S(ch, "broadcaster_user_id"));
                        if (u != null || ids.Contains(J.S(ch, "broadcaster_user_id")))
                            people["kick:" + J.S(ch, "slug").ToLowerInvariant()] = new object[] { u == null ? J.S(ch, "slug") : J.S(u, "name"), u == null ? "" : J.S(u, "profile_picture"), J.S(ch, "broadcaster_user_id"), now };
                    }
            }
            catch (Exception e)
            {
                // Pictures are a nice-to-have: remember the miss for 6 hours rather than asking every check.
                lock (gate) foreach (var ch in channels) people["kick:" + J.S(ch, "slug").ToLowerInvariant()] = new object[] { J.S(ch, "slug"), "", J.S(ch, "broadcaster_user_id"), now };
                Log.Write("streams: Kick profiles: " + e.Message);
            }
        foreach (var p in pins)
        {
            var ch = channels.FirstOrDefault(x => J.S(x, "slug").ToLowerInvariant() == p.Name);
            var who = Person("kick", p.Name);
            if (ch == null || !J.B(ch, "stream.is_live")) { off.Add(J.O("p", "kick", "name", p.Name, "display", who[0], "avatar", who[1], "missing", ch == null)); continue; }
            DateTime started;
            var since = DateTime.TryParse(J.S(ch, "stream.start_time"), null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out started) ? Ms(started) : 0;
            live.Add(J.O("p", "kick", "name", p.Name, "display", who[0], "avatar", who[1],
                "title", J.S(ch, "stream_title"), "game", J.S(ch, "category.name"), "viewers", (long)J.N(ch, "stream.viewer_count"), "since", since,
                "thumb", J.S(ch, "stream.thumbnail"), "mature", J.B(ch, "stream.is_mature"), "uid", J.S(ch, "broadcaster_user_id")));
        }
    }

    // ---------- YouTube: new videos from each channel's public feed; live through the Data API with your own key ----------

    class YtFeed { public DateTime At; public string Title = ""; public List<object[]> Entries = new List<object[]>(); } // [videoId, title, published ms, short]
    readonly Dictionary<string, YtFeed> ytFeeds = new Dictionary<string, YtFeed>();
    readonly Dictionary<string, string> ytHandles = new Dictionary<string, string>(); // @handle -> channel id
    static readonly string[] ytHosts = { "www.youtube.com" };

    string YtApi(string path)
    {
        var key = Store.Secret("youtubeKey");
        try { return Call("GET", "https://www.googleapis.com/youtube/v3/" + path + "&key=" + Uri.EscapeDataString(key), null, null); }
        catch (HttpFail e)
        {
            object o = null;
            try { o = J.Parse(e.Body); } catch (Exception) { }
            var said = J.S(o, "error.message");
            throw new ArgumentException("YouTube: " + (said != "" ? Regex.Replace(said, "<[^>]+>", "") : "HTTP " + e.Status));
        }
    }

    // The channel's latest uploads (15, newest first), from https://www.youtube.com/feeds/videos.xml: public, no key.
    YtFeed Feed(string id)
    {
        byte[] data;
        var status = SafeWeb.Get("https://www.youtube.com/feeds/videos.xml?channel_id=" + id, ytHosts, 2 * 1024 * 1024, "application/atom+xml, text/xml", out data);
        if (status == 404) throw new ArgumentException("YouTube has no channel " + id + ".");
        if (status < 200 || status >= 300) throw new ArgumentException("YouTube's feed answered " + status + ".");
        var doc = new System.Xml.XmlDocument { XmlResolver = null };
        using (var r = System.Xml.XmlReader.Create(new MemoryStream(data), new System.Xml.XmlReaderSettings { DtdProcessing = System.Xml.DtdProcessing.Prohibit, XmlResolver = null }))
            doc.Load(r);
        var ns = new System.Xml.XmlNamespaceManager(doc.NameTable);
        ns.AddNamespace("a", "http://www.w3.org/2005/Atom");
        ns.AddNamespace("yt", "http://www.youtube.com/xml/schemas/2015");
        var feed = new YtFeed { At = DateTime.UtcNow };
        var title = doc.SelectSingleNode("/a:feed/a:title", ns);
        if (title != null) feed.Title = title.InnerText;
        foreach (System.Xml.XmlNode e in doc.SelectNodes("/a:feed/a:entry", ns))
        {
            var vid = e.SelectSingleNode("yt:videoId", ns); var t = e.SelectSingleNode("a:title", ns); var pub = e.SelectSingleNode("a:published", ns);
            var link = e.SelectSingleNode("a:link/@href", ns);
            if (vid == null || !Regex.IsMatch(vid.InnerText, @"^[\w\-]{11}$")) continue;
            DateTime at;
            var ms = pub != null && DateTime.TryParse(pub.InnerText, null, System.Globalization.DateTimeStyles.AdjustToUniversal, out at) ? Ms(at) : 0;
            feed.Entries.Add(new object[] { vid.InnerText, t == null ? "" : t.InnerText, ms, link != null && link.Value.Contains("/shorts/") });
        }
        return feed;
    }

    string ReadYouTube(List<Pin> pins, List<object> live, List<object> off, List<object> videos, HashSet<string> unknown)
    {
        var hasKey = Store.Secret("youtubeKey") != "";
        var problems = new List<string>();
        var now = DateTime.UtcNow;
        // Channel ids for @handles (needs the key: YouTube's API resolves them).
        var ids = new Dictionary<string, string>();
        foreach (var p in pins)
        {
            if (p.Name.StartsWith("UC")) { ids[p.Name] = p.Name; continue; }
            string id;
            lock (gate) ytHandles.TryGetValue(p.Name, out id);
            if (id == null && hasKey)
                try
                {
                    var res = J.Parse(YtApi("channels?part=id,snippet&forHandle=" + Uri.EscapeDataString(p.Name)));
                    id = J.S(res, "items.0.id");
                    lock (gate)
                    {
                        ytHandles[p.Name] = id;
                        if (id != "") people["youtube:" + p.Name] = new object[] { J.S(res, "items.0.snippet.title"), J.S(res, "items.0.snippet.thumbnails.default.url"), id, now };
                    }
                }
                catch (Exception e) { problems.Add(e.Message); }
            if (id == null) { unknown.Add(p.Name); problems.Add("Pin " + p.Name + " by its channel link (youtube.com/channel/UC...), or add a YouTube API key under Connections."); continue; }
            if (id == "") { off.Add(J.O("p", "youtube", "name", p.Name, "display", p.Name, "avatar", "", "missing", true)); continue; }
            ids[p.Name] = id;
        }
        // Feeds every 10 minutes, at most 8 per check so a long list spreads out.
        int fetched = 0;
        foreach (var kv in ids)
        {
            YtFeed f;
            lock (gate) ytFeeds.TryGetValue(kv.Value, out f);
            if (f != null && now - f.At < TimeSpan.FromMinutes(10) || fetched >= 8) continue;
            fetched++;
            try { var fresh = Feed(kv.Value); lock (gate) ytFeeds[kv.Value] = fresh; }
            catch (Exception e)
            {
                problems.Add(e.Message);
                if (f != null) lock (gate) f.At = now; // keep the old list; try again in 10 minutes
            }
        }
        // Names and pictures (the key again; without it the feed's title and no picture).
        if (hasKey)
        {
            var want = ids.Where(kv => { object[] w; lock (gate) return !people.TryGetValue("youtube:" + kv.Key, out w) || now - (DateTime)w[3] > TimeSpan.FromHours(6); }).ToList();
            for (int i = 0; i < want.Count; i += 50)
                try
                {
                    var items = J.A(J.Parse(YtApi("channels?part=snippet&maxResults=50&id=" + string.Join(",", want.Skip(i).Take(50).Select(kv => kv.Value)))), "items");
                    lock (gate)
                        foreach (var kv in want.Skip(i).Take(50))
                        {
                            var it = items.FirstOrDefault(x => J.S(x, "id") == kv.Value);
                            people["youtube:" + kv.Key] = new object[] { it == null ? kv.Key : J.S(it, "snippet.title"), it == null ? "" : J.S(it, "snippet.thumbnails.default.url"), kv.Value, now };
                        }
                }
                catch (Exception e) { problems.Add(e.Message); }
        }
        // Live: the newest five uploads of each channel, asked about in one call per 50 (1 quota unit each).
        var liveNow = new Dictionary<string, object>();
        bool liveFailed = false;
        if (hasKey)
        {
            var candidates = new List<string>();
            lock (gate) foreach (var kv in ids) { YtFeed f; if (ytFeeds.TryGetValue(kv.Value, out f)) candidates.AddRange(f.Entries.Take(5).Select(x => (string)x[0])); }
            for (int i = 0; i < candidates.Count; i += 50)
                try
                {
                    foreach (var v in J.A(J.Parse(YtApi("videos?part=snippet,liveStreamingDetails&maxResults=50&id=" + string.Join(",", candidates.Skip(i).Take(50)))), "items"))
                        if (J.S(v, "snippet.liveBroadcastContent") == "live" && !liveNow.ContainsKey(J.S(v, "snippet.channelId"))) liveNow[J.S(v, "snippet.channelId")] = v;
                }
                catch (Exception e) { problems.Add(e.Message); liveFailed = true; }
        }
        foreach (var p in pins)
        {
            string id;
            if (!ids.TryGetValue(p.Name, out id)) continue;
            YtFeed f;
            lock (gate) ytFeeds.TryGetValue(id, out f);
            if (hasKey && (liveFailed || f == null)) unknown.Add(p.Name);
            var who = Person("youtube", p.Name);
            var display = (string)who[0] != p.Name ? (string)who[0] : f != null && f.Title != "" ? f.Title : p.Name;
            object v;
            if (liveNow.TryGetValue(id, out v))
            {
                DateTime started;
                var since = DateTime.TryParse(J.S(v, "liveStreamingDetails.actualStartTime"), null, System.Globalization.DateTimeStyles.AdjustToUniversal, out started) ? Ms(started) : 0;
                var thumb = J.S(v, "snippet.thumbnails.high.url");
                live.Add(J.O("p", "youtube", "name", p.Name, "display", display, "avatar", who[1], "title", J.S(v, "snippet.title"), "game", "",
                    "viewers", (long)J.N(v, "liveStreamingDetails.concurrentViewers"), "since", since, "thumb", thumb, "video", J.S(v, "id")));
            }
            else off.Add(J.O("p", "youtube", "name", p.Name, "display", display, "avatar", who[1]));
            // The newest uploads of the last week (not the live one), for the new-video alerts and the tile.
            if (f != null)
                foreach (var e in f.Entries.Where(x => Ms(now) - (long)x[2] < 7 * 86400000L && (v == null || (string)x[0] != J.S(v, "id"))).Take(3))
                    videos.Add(J.O("p", "youtube", "name", p.Name, "display", display, "avatar", who[1], "video", e[0], "title", e[1], "at", e[2], "short", e[3],
                        "thumb", "https://i.ytimg.com/vi/" + e[0] + "/hqdefault.jpg"));
        }
        return string.Join(" ", problems.Distinct().Take(3));
    }

    // ---------- Actions from the panel ----------

    // Only https pages on Twitch, Kick and YouTube themselves open from the panel.
    static string SiteUrl(object a)
    {
        Uri u;
        if (!Uri.TryCreate(J.S(a, "url"), UriKind.Absolute, out u) || u.Scheme != "https" || u.UserInfo != "" || !u.IsDefaultPort) throw new ArgumentException("Only Twitch, Kick and YouTube links open from here.");
        var host = u.IdnHost.ToLowerInvariant();
        if (!(host == "twitch.tv" || host == "www.twitch.tv" || host == "clips.twitch.tv" || host == "kick.com" || host == "www.kick.com" || host == "youtube.com" || host == "www.youtube.com"))
            throw new ArgumentException("Only Twitch, Kick and YouTube links open from here.");
        return u.AbsoluteUri;
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "open":
                // A Twitch, Kick or YouTube page, handed to the PC's default browser.
                Process.Start(new ProcessStartInfo(SiteUrl(a)) { UseShellExecute = true });
                return null;
            // The signed-in window (StreamsWeb.cs): opened, placed and closed on a tap. Nothing in it is read or pressed.
            case "webOpen":
            {
                var why = StreamsWeb.Open(SiteUrl(a));
                if (why != null) throw new InvalidOperationException(why);
                return null;
            }
            case "webClose":
                StreamsWeb.Close();
                return null;
            case "webForget":
                return StreamsWeb.Forget();
            case "twitchClient":
            {
                var id = J.S(a, "id").Trim();
                if (id != "" && !Regex.IsMatch(id, "^[a-z0-9]{20,40}$")) throw new ArgumentException("That does not look like a Twitch Client ID (letters and digits, about 30 long).");
                Store.SetSecret("twitchClientId", id);
                return null;
            }
            case "twitchSignIn": return StartTwitch(J.B(a, "tools"), J.A(a, "more").Select(x => x as string).Where(x => x != null));
            case "twitchCancel": lock (gate) deviceCode = null; return null;
            case "twitchSignOut": SignOutTwitch(); return null;
            case "kickApp":
            {
                var id = J.S(a, "id").Trim(); var secret = J.S(a, "secret").Trim();
                if (id == "" && secret == "") { Store.SetSecret("kickClientId", ""); Store.SetSecret("kickClientSecret", ""); Store.SetSecret("kickToken", ""); lock (gate) { kickAppToken = null; kickProblem = ""; } return null; }
                if (id == "" || secret == "") throw new ArgumentException("Paste both the Client ID and the Client Secret.");
                var oldId = Store.Secret("kickClientId"); var oldSecret = Store.Secret("kickClientSecret");
                Store.SetSecret("kickClientId", id); Store.SetSecret("kickClientSecret", secret);
                lock (gate) { kickAppToken = null; kickProblem = ""; }
                if (KickApp() == null)
                {
                    // Kick refused them: keep the earlier pair (if any), never a pair that does not work.
                    var said = kickProblem;
                    Store.SetSecret("kickClientId", oldId); Store.SetSecret("kickClientSecret", oldSecret);
                    lock (gate) { kickAppToken = null; kickProblem = ""; }
                    throw new ArgumentException(said);
                }
                if (oldId != id) Store.SetSecret("kickToken", ""); // a sign-in belongs to the app it was made with
                return J.O("ok", true);
            }
            case "kickSignIn": return StartKick(true);
            case "youtubeKey":
            {
                // The person's own YouTube Data API key: checked with one cheap call before it is kept.
                var key = J.S(a, "key").Trim();
                if (key == "") { Store.SetSecret("youtubeKey", ""); return null; }
                if (!Regex.IsMatch(key, @"^[\w\-]{30,60}$")) throw new ArgumentException("That does not look like a Google API key.");
                var old = Store.Secret("youtubeKey");
                Store.SetSecret("youtubeKey", key);
                try { YtApi("channels?part=id&id=UCBR8-60-B28hp2BmDPdntcQ"); } // YouTube's own channel
                catch (Exception) { Store.SetSecret("youtubeKey", old); throw; }
                lock (gate) ytHandles.Clear();
                return J.O("ok", true);
            }
            case "kickSignOut":
            {
                var t = KickToken();
                Store.SetSecret("kickToken", "");
                if (t != null) try { Call("POST", "https://id.kick.com/oauth/revoke?" + Form("token", J.S(t, "access"), "token_hint_type", "access_token"), null, null); } catch (Exception) { }
                return null;
            }
            case "check": forceCheck = true; return null; // the pinned list changed: Server.cs refreshes the service after any action
            case "badges": return Badges(J.S(a, "room"));
            case "send": return Send(J.S(a, "p"), Clean(J.S(a, "channel")), J.S(a, "text"));
            default:
            {
                object r;
                if (ModDo(action, a, out r)) return r; // StreamsMod.cs: moderation, user cards, chat settings, the mod log
                return base.Do(action, a);
            }
        }
    }

    // Twitch chat badge pictures (global, and the channel's own when room is given), by "set/version".
    readonly Dictionary<string, object> badgeCache = new Dictionary<string, object>();
    object Badges(string room)
    {
        if (room != "" && !Regex.IsMatch(room, "^[0-9]{1,20}$")) throw new ArgumentException("Bad room.");
        if (TwitchAccess() == null) return null;
        var key = room == "" ? "global" : room;
        lock (gate) { object have; if (badgeCache.TryGetValue(key, out have)) return have; }
        var map = new Dictionary<string, object>();
        foreach (var set in J.A(J.Parse(Helix("GET", room == "" ? "chat/badges/global" : "chat/badges?broadcaster_id=" + room)), "data"))
            foreach (var v in J.A(set, "versions"))
                map[J.S(set, "set_id") + "/" + J.S(v, "id")] = J.O("img", J.S(v, "image_url_1x"), "title", J.S(v, "title"));
        lock (gate) { if (badgeCache.Count > 50) badgeCache.Clear(); badgeCache[key] = map; }
        return map;
    }

    string TwitchUserId(string login)
    {
        lock (gate) { string id; if (twitchIds.TryGetValue(login, out id) && id != "") return id; }
        var u = J.Parse(Helix("GET", "users?login=" + Uri.EscapeDataString(login)));
        var found = J.S(u, "data.0.id");
        if (found == "") throw new ArgumentException("No Twitch channel called " + login + ".");
        lock (gate) twitchIds[login] = found;
        return found;
    }

    // The signed-in account's own id, asked of Twitch (and kept) when the sign-in could not learn it.
    string MyTwitchId()
    {
        var t = TwitchToken() as Dictionary<string, object>;
        if (t == null) throw new ArgumentException("Sign in to Twitch first, under Connections.");
        if (J.S(t, "id") != "") return J.S(t, "id");
        var me = J.Parse(Helix("GET", "users"));
        if (J.S(me, "data.0.id") == "") throw new ArgumentException("Twitch did not say who is signed in.");
        lock (gate)
        {
            var d = TwitchToken() as Dictionary<string, object>;
            if (d != null) { d["login"] = J.S(me, "data.0.login"); d["id"] = J.S(me, "data.0.id"); d["name"] = J.S(me, "data.0.display_name"); Store.SetSecret("twitchToken", J.Text(d)); }
        }
        return J.S(me, "data.0.id");
    }

    object Send(string p, string channel, string text)
    {
        text = (text ?? "").Trim();
        if (channel == "" || text == "") throw new ArgumentException("Nothing to send.");
        if (text.Length > 500) throw new ArgumentException("Chat messages are at most 500 characters.");
        if (p == "twitch")
        {
            var t = TwitchToken();
            if (t == null || !TwitchHas("user:write:chat")) throw new ArgumentException("Sign in to Twitch with chat tools under Connections to send messages.");
            var res = J.Parse(Helix("POST", "chat/messages", J.O("broadcaster_id", TwitchUserId(channel), "sender_id", MyTwitchId(), "message", text)));
            if (!J.B(res, "data.0.is_sent")) throw new ArgumentException("Twitch did not send it: " + (J.S(res, "data.0.drop_reason.message") != "" ? J.S(res, "data.0.drop_reason.message") : "no reason given"));
            Log.Write("streams: sent a chat message on Twitch");
            return J.O("sent", true);
        }
        if (p == "kick")
        {
            var token = KickUser();
            if (token == null) throw new ArgumentException("Sign in to Kick under Connections to send messages.");
            var who = Person("kick", channel);
            var uid = who[2] as string;
            if (string.IsNullOrEmpty(uid))
            {
                uid = KickBroadcaster(channel, token);
            }
            if (string.IsNullOrEmpty(uid)) throw new ArgumentException("No Kick channel called " + channel + ".");
            long n;
            var res = J.Parse(KickApi("POST", "chat", J.O("type", "user", "broadcaster_user_id", long.TryParse(uid, out n) ? (object)n : uid, "content", text), token));
            if (!J.B(res, "data.is_sent")) throw new ArgumentException("Kick did not send it.");
            Log.Write("streams: sent a chat message on Kick");
            return J.O("sent", true);
        }
        throw new ArgumentException("Unknown site.");
    }

    // The signed-in names, for the diagnostic report's redaction.
    public static IEnumerable<string> PrivateWords()
    {
        foreach (var key in new[] { "twitchToken", "kickToken" })
        {
            var t = Store.Secret(key);
            if (t == "") continue;
            object o = null;
            try { o = J.Parse(t); } catch (Exception) { }
            if (J.S(o, "login") != "") yield return J.S(o, "login");
            if (J.S(o, "name") != "") yield return J.S(o, "name");
        }
    }

    // ---------- Pictures: /media/streams?u=... from the platforms' CDNs only ----------

    // Twitch: avatars, thumbnails, emotes and badges are all on static-cdn.jtvnw.net. Kick: files.kick.com and images.kick.com.
    // YouTube: video thumbnails on *.ytimg.com, channel pictures on yt3.ggpht.com and yt3.googleusercontent.com.
    static readonly string[] mediaHosts = { "static-cdn.jtvnw.net", "files.kick.com", "images.kick.com", "ytimg.com", "yt3.ggpht.com", "yt3.googleusercontent.com" };
    static readonly Dictionary<string, Tuple<byte[], DateTime>> media = new Dictionary<string, Tuple<byte[], DateTime>>();
    static readonly SemaphoreSlim mediaFetching = new SemaphoreSlim(6);
    static long mediaBytes;

    public static void Media(HttpListenerContext c)
    {
        if (!SafeWeb.Cors(c)) return;
        Uri u;
        if (!Uri.TryCreate(c.Request.QueryString["u"] ?? "", UriKind.Absolute, out u) || !SafeWeb.Listed(u, mediaHosts)) { c.Response.StatusCode = 400; return; }
        var url = u.AbsoluteUri;
        // Stream thumbnails change as the stream goes on: kept 4 minutes. Everything else a day.
        var thumb = url.Contains("previews-ttv") || url.Contains("thumbnail") || url.Contains("_live.");
        var life = thumb ? TimeSpan.FromMinutes(4) : TimeSpan.FromDays(1);
        byte[] data = null;
        lock (media) { Tuple<byte[], DateTime> have; if (media.TryGetValue(url, out have) && DateTime.UtcNow - have.Item2 < life) data = have.Item1; }
        if (data == null)
        {
            if (!mediaFetching.Wait(15000)) { c.Response.StatusCode = 503; return; }
            try
            {
                int status;
                try { status = SafeWeb.Get(url, mediaHosts, 4 * 1024 * 1024, "image/*", out data); }
                catch (Exception) { c.Response.StatusCode = 404; return; }
                if (status < 200 || status >= 300 || Type(data) == null) { c.Response.StatusCode = 404; return; }
                lock (media)
                {
                    Tuple<byte[], DateTime> old;
                    if (media.TryGetValue(url, out old)) mediaBytes -= old.Item1.Length;
                    media[url] = Tuple.Create(data, DateTime.UtcNow);
                    mediaBytes += data.Length;
                    // At most about 48 MB in memory: the oldest go first.
                    if (mediaBytes > 48L * 1024 * 1024 || media.Count > 3000)
                        foreach (var k in media.OrderBy(x => x.Value.Item2).Take(media.Count / 3).Select(x => x.Key).ToList()) { mediaBytes -= media[k].Item1.Length; media.Remove(k); }
                }
            }
            finally { mediaFetching.Release(); }
        }
        c.Response.ContentType = Type(data);
        c.Response.Headers["Cache-Control"] = thumb ? "max-age=240" : "max-age=86400";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    // Pictures only, told by their first bytes (never what the server says they are).
    static string Type(byte[] d)
    {
        if (d == null || d.Length < 12) return null;
        if (d[0] == 0x89 && d[1] == 0x50 && d[2] == 0x4E && d[3] == 0x47) return "image/png";
        if (d[0] == 0xFF && d[1] == 0xD8) return "image/jpeg";
        if (d[0] == 0x47 && d[1] == 0x49 && d[2] == 0x46) return "image/gif";
        if (d[0] == 0x52 && d[1] == 0x49 && d[2] == 0x46 && d[3] == 0x46 && d[8] == 0x57 && d[9] == 0x45 && d[10] == 0x42 && d[11] == 0x50) return "image/webp";
        return null;
    }
}

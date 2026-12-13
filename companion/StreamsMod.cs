using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// Chat moderation for Twitch and Kick (widget\scripts\streams.js), in channels where the signed-in person is the
// broadcaster or a moderator. Only the platforms' official APIs, with the person's own sign-in (Streams.cs):
//   Twitch Helix: delete, clear, time out, ban, unban, warn, chat settings, shoutout, raid, AutoMod, unban requests.
//   Kick public API: delete a message, time out, ban, unban (it has nothing for chat settings, AutoMod or unban requests).
// Every action is the person's own tap. The one automatic action is an auto-timeout rule the person turns on for one
// channel (off unless they do); the companion checks the layout itself before acting on one, and acts once per message.
// AutoMod held messages and unban requests only arrive through Twitch's EventSub, over its WebSocket (no public server).
// The actions taken are kept in streams-modlog.json: on this PC only, never in the diagnostic report.
partial class StreamsService
{
    // Tokens made before a sign-in recorded its scopes had these.
    static readonly string[] OldTwitchTools = { "user:write:chat", "moderator:manage:banned_users", "moderator:manage:chat_messages" };

    List<string> TwitchScopes()
    {
        var t = TwitchToken();
        if (t == null) return new List<string>();
        var list = J.A(t, "scopes").Select(x => x as string).Where(x => !string.IsNullOrEmpty(x)).ToList();
        if (list.Count == 0 && J.B(t, "tools")) list.AddRange(OldTwitchTools);
        return list;
    }

    bool TwitchHas(string scope) { return TwitchScopes().Contains(scope); }

    List<string> KickScopes()
    {
        var t = KickToken();
        if (t == null) return new List<string>();
        var s = J.S(t, "scope");
        return (s != "" ? s : "user:read chat:write").Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries).ToList();
    }

    void Need(bool have, string what)
    {
        if (!have) throw new ArgumentException("Your sign-in does not allow " + what + ". Sign in again under Connections with chat tools ticked.");
    }

    // ---------- Which channels the panel's chats show, and which of them the person moderates ----------

    readonly HashSet<string> watchTwitch = new HashSet<string>(), watchKick = new HashSet<string>();
    DateTime watchAt = DateTime.MinValue;
    HashSet<string> moderated = new HashSet<string>();
    DateTime moderatedAt = DateTime.MinValue, moderatedFailAt = DateTime.MinValue; string moderatedFor = "";

    object Watch(object a)
    {
        var tw = new HashSet<string>(J.A(a, "twitch").Select(x => Clean(x as string)).Where(x => x != "").Take(50));
        var kk = new HashSet<string>(J.A(a, "kick").Select(x => Clean(x as string)).Where(x => x != "").Take(50));
        bool changed;
        lock (gate)
        {
            changed = !tw.SetEquals(watchTwitch) || !kk.SetEquals(watchKick) || DateTime.UtcNow - watchAt > TimeSpan.FromMinutes(3);
            watchTwitch.Clear(); watchTwitch.UnionWith(tw);
            watchKick.Clear(); watchKick.UnionWith(kk);
            watchAt = DateTime.UtcNow;
        }
        if (changed) StartEvents();
        return null;
    }

    // Logins of the channels this person moderates (and their own), from Twitch, at most every 10 minutes.
    HashSet<string> Moderated()
    {
        var t = TwitchToken();
        if (t == null) return new HashSet<string>();
        var me = J.S(t, "login");
        lock (gate)
        {
            if (moderatedFor == me && DateTime.UtcNow - moderatedAt < TimeSpan.FromMinutes(10)) return new HashSet<string>(moderated);
            // Twitch failed a moment ago: keep the last list rather than asking again on every read.
            if (moderatedFor == me && DateTime.UtcNow - moderatedFailAt < TimeSpan.FromMinutes(1)) return new HashSet<string>(moderated);
        }
        var set = new HashSet<string>();
        if (me != "") set.Add(me);
        if (TwitchHas("user:read:moderated_channels"))
        {
            var after = "";
            try
            {
                for (int page = 0; page < 5; page++)
                {
                    var res = J.Parse(Helix("GET", "moderation/channels?first=100&user_id=" + MyTwitchId() + (after != "" ? "&after=" + Uri.EscapeDataString(after) : "")));
                    foreach (var c in J.A(res, "data")) set.Add(J.S(c, "broadcaster_login").ToLowerInvariant());
                    after = J.S(res, "pagination.cursor");
                    if (after == "") break;
                }
            }
            catch (Exception)
            {
                lock (gate)
                {
                    moderatedFailAt = DateTime.UtcNow;
                    if (moderatedFor != me) { moderated = new HashSet<string>(); moderatedFor = me; moderatedAt = DateTime.MinValue; }
                }
                throw;
            }
        }
        lock (gate) { moderated = set; moderatedAt = DateTime.UtcNow; moderatedFor = me; }
        return set;
    }

    // The watched Twitch channels this person can moderate (the panel was seen in the last 3 minutes).
    List<string> ModRooms()
    {
        List<string> watched;
        lock (gate) watched = DateTime.UtcNow - watchAt < TimeSpan.FromMinutes(3) ? watchTwitch.ToList() : new List<string>();
        if (watched.Count == 0 || TwitchToken() == null) return new List<string>();
        var mine = Moderated();
        return watched.Where(mine.Contains).OrderBy(x => x).Take(10).ToList();
    }

    // What the panel needs for the tools: the scopes, the channels moderated, held AutoMod messages and unban requests.
    void ModSnapshot(Dictionary<string, object> twitch, Dictionary<string, object> kick)
    {
        twitch["scopes"] = TwitchScopes().ToArray();
        kick["scopes"] = KickScopes().ToArray();
        string problem = "";
        try { twitch["modOf"] = ModRooms().ToArray(); }
        catch (Exception e) { twitch["modOf"] = new object[0]; problem = e.Message; }
        lock (gate)
        {
            twitch["held"] = held.Values.OrderByDescending(x => J.N(x, "at")).ToArray();
            twitch["unban"] = unbanAsks.Values.OrderByDescending(x => J.N(x, "at")).ToArray();
            twitch["modProblem"] = problem != "" ? problem : eventsProblem;
            twitch["eventsOn"] = eventsOn;
        }
    }

    // ---------- EventSub over WebSocket: AutoMod held messages and unban requests ----------

    readonly Dictionary<string, object> held = new Dictionary<string, object>();      // message id -> held message
    readonly Dictionary<string, object> unbanAsks = new Dictionary<string, object>(); // request id -> unban request
    Thread eventsThread;
    readonly AutoResetEvent eventsWake = new AutoResetEvent(false);
    string eventsProblem = ""; bool eventsOn;
    // Tests point these at a stand-in server.
    static string EventSubUrl = "wss://eventsub.wss.twitch.tv/ws";

    void StartEvents()
    {
        lock (gate)
            if (eventsThread == null)
            {
                eventsThread = new Thread(EventsLoop) { IsBackground = true, Name = "streams-eventsub" };
                eventsThread.Start();
            }
        eventsWake.Set();
    }

    // The channels the socket should serve, as one key (empty: no socket).
    string EventsKey(out List<string> rooms)
    {
        rooms = new List<string>();
        if (!TwitchHas("moderator:manage:automod") && !TwitchHas("moderator:manage:unban_requests")) return "";
        rooms = ModRooms();
        if (rooms.Count == 0) return "";
        var t = TwitchToken();
        return J.S(t, "login") + "|" + string.Join(",", rooms) + "|" + string.Join(" ", TwitchScopes());
    }

    string EventsKeySafe() { List<string> r; try { return EventsKey(out r); } catch (Exception) { return null; } }

    void EventsLoop()
    {
        while (true)
        {
            List<string> rooms; string key;
            try { key = EventsKey(out rooms); }
            catch (Exception e) { key = ""; rooms = null; lock (gate) eventsProblem = e.Message; }
            if (key == "")
            {
                bool had;
                lock (gate) { had = held.Count > 0 || unbanAsks.Count > 0 || eventsOn; held.Clear(); unbanAsks.Clear(); eventsOn = false; }
                if (had) { Refresh(); }
                eventsWake.WaitOne(60000);
                continue;
            }
            try { RunEvents(key, rooms); lock (gate) eventsProblem = ""; }
            catch (Exception e)
            {
                var inner = e is AggregateException && e.InnerException != null ? e.InnerException : e;
                lock (gate) { eventsProblem = "AutoMod and unban requests: " + inner.Message; }
                Log.Write("streams: EventSub: " + inner.GetType().Name + ": " + inner.Message);
            }
            lock (gate) eventsOn = false;
            Refresh();
            eventsWake.WaitOne(15000); // a pause before connecting again
        }
    }

    void RunEvents(string key, List<string> logins)
    {
        // Twitch closes a session with no subscription 10 s after its welcome: every id is looked up before connecting,
        // so the subscriptions start at once, and the slower lookups of waiting unban requests come after them.
        var me = MyTwitchId();
        var rooms = new List<string>(); var lookups = new List<string>();
        foreach (var login in logins)
            try { rooms.Add(TwitchUserId(login)); } catch (Exception e) { lookups.Add(e.Message); }
        if (rooms.Count == 0) throw new IOException(lookups.Count > 0 ? lookups[0] : "no channels");
        using (var ws = new ClientWebSocket())
        using (var stop = new CancellationTokenSource())
        {
            ws.ConnectAsync(new Uri(EventSubUrl), stop.Token).Wait(20000);
            if (ws.State != WebSocketState.Open) throw new IOException("Twitch's EventSub did not answer.");
            var buffer = new byte[64 * 1024];
            var message = new MemoryStream();
            var last = DateTime.UtcNow; int keepalive = 30;
            try
            {
                while (ws.State == WebSocketState.Open)
                {
                    var receive = ws.ReceiveAsync(new ArraySegment<byte>(buffer), stop.Token);
                    while (!receive.Wait(5000))
                    {
                        // What is wanted changed (a chat closed, signed out), or Twitch went quiet: start again.
                        if (EventsKeySafe() != key) { stop.Cancel(); return; }
                        if ((DateTime.UtcNow - last).TotalSeconds > keepalive + 10) { stop.Cancel(); throw new IOException("Twitch's EventSub went quiet."); }
                    }
                    var r = receive.Result;
                    if (r.MessageType == WebSocketMessageType.Close) return;
                    message.Write(buffer, 0, r.Count);
                    if (message.Length > 1024 * 1024) throw new IOException("EventSub message too large.");
                    if (!r.EndOfMessage) continue;
                    var text = Encoding.UTF8.GetString(message.ToArray());
                    message.SetLength(0);
                    last = DateTime.UtcNow;
                    var m = J.Parse(text);
                    var type = J.S(m, "metadata.message_type");
                    if (type == "session_welcome")
                    {
                        keepalive = Math.Max(10, (int)J.N(m, "payload.session.keepalive_timeout_seconds"));
                        Subscribe(J.S(m, "payload.session.id"), me, rooms, lookups);
                        last = DateTime.UtcNow; // many channels take a while to subscribe: the quiet-check counts from now
                        lock (gate) eventsOn = true;
                        Refresh();
                    }
                    else if (type == "notification") OnEvent(J.S(m, "metadata.subscription_type"), J.Get(m, "payload.event"));
                    else if (type == "session_reconnect" || type == "revocation") return; // start a fresh session
                }
            }
            finally { try { stop.Cancel(); } catch (Exception) { } }
        }
    }

    // rooms: broadcaster ids, already looked up. problems: those lookups' failures, shown with the rest.
    void Subscribe(string session, string me, List<string> rooms, List<string> lookups)
    {
        var problems = new List<string>(lookups);
        Action<string, string, string, string> sub = (type, version, fallback, room) =>
        {
            var body = J.O("type", type, "version", version, "condition", J.O("broadcaster_user_id", room, "moderator_user_id", me),
                "transport", J.O("method", "websocket", "session_id", session));
            try { Helix("POST", "eventsub/subscriptions", body); }
            catch (ArgumentException e)
            {
                if (fallback == null) { problems.Add(e.Message); return; }
                body["version"] = fallback;
                try { Helix("POST", "eventsub/subscriptions", body); } catch (ArgumentException e2) { problems.Add(e2.Message); }
            }
        };
        bool automod = TwitchHas("moderator:manage:automod"), unban = TwitchHas("moderator:manage:unban_requests");
        foreach (var room in rooms)
        {
            if (automod)
            {
                sub("automod.message.hold", "2", "1", room);
                sub("automod.message.update", "2", "1", room);
            }
            if (unban)
            {
                sub("channel.unban_request.create", "1", null, room);
                sub("channel.unban_request.resolve", "1", null, room);
            }
        }
        // The requests already waiting.
        if (unban)
            foreach (var room in rooms)
                try
                {
                    foreach (var u in J.A(J.Parse(Helix("GET", "moderation/unban_requests?status=pending&first=50&broadcaster_id=" + room + "&moderator_id=" + me)), "data"))
                        AddUnbanAsk(u);
                }
                catch (Exception e) { problems.Add(e.Message); }
        lock (gate) eventsProblem = problems.Count > 0 ? "AutoMod and unban requests: " + problems.Distinct().First() : "";
    }

    void AddUnbanAsk(object e)
    {
        DateTime at;
        var ms = DateTime.TryParse(J.S(e, "created_at"), null, System.Globalization.DateTimeStyles.AdjustToUniversal, out at) ? Ms(at) : Ms(DateTime.UtcNow);
        lock (gate)
        {
            unbanAsks[J.S(e, "id")] = J.O("id", J.S(e, "id"), "ch", J.S(e, "broadcaster_user_login").ToLowerInvariant(), "user", J.S(e, "user_name"), "login", J.S(e, "user_login"),
                "uid", J.S(e, "user_id"), "text", J.S(e, "text"), "at", ms);
            while (unbanAsks.Count > 50) unbanAsks.Remove(unbanAsks.OrderBy(x => J.N(x.Value, "at")).First().Key);
        }
    }

    void OnEvent(string type, object e)
    {
        if (e == null) return;
        if (type == "automod.message.hold")
        {
            // v2 says why (AutoMod or a blocked term); v1 has the category at the top.
            var why = J.S(e, "reason") == "blocked_term" ? "Blocked term" : J.S(e, "automod.category") != "" ? J.S(e, "automod.category") : J.S(e, "category");
            var level = J.S(e, "automod.level") != "" ? J.S(e, "automod.level") : J.S(e, "level");
            lock (gate)
            {
                held[J.S(e, "message_id")] = J.O("id", J.S(e, "message_id"), "ch", J.S(e, "broadcaster_user_login").ToLowerInvariant(), "user", J.S(e, "user_name"),
                    "login", J.S(e, "user_login"), "uid", J.S(e, "user_id"), "text", J.S(e, "message.text") != "" ? J.S(e, "message.text") : J.S(e, "message"),
                    "why", why, "level", level, "at", Ms(DateTime.UtcNow));
                while (held.Count > 50) held.Remove(held.OrderBy(x => J.N(x.Value, "at")).First().Key);
            }
        }
        else if (type == "automod.message.update") lock (gate) held.Remove(J.S(e, "message_id"));
        else if (type == "channel.unban_request.create") AddUnbanAsk(e);
        else if (type == "channel.unban_request.resolve") lock (gate) unbanAsks.Remove(J.S(e, "id"));
        else return;
        Refresh();
        Changes.Bump();
    }

    // ---------- Actions ----------

    bool ModDo(string action, object a, out object result)
    {
        result = null;
        switch (action)
        {
            case "watch": result = Watch(a); return true;
            case "mod": result = Moderate(a); return true;
            case "userCard": result = UserCard(a); return true;
            case "chatSettings": result = ChatSettings(Clean(J.S(a, "channel"))); return true;
            case "modLog": result = ReadModLog(); return true;
            case "kickRoom": result = KickRoom(Clean(J.S(a, "channel"))); return true;
            default: return false;
        }
    }

    // Auto-timeouts acted on, by message, so several screens running the same rule act once.
    readonly Dictionary<string, DateTime> autoDone = new Dictionary<string, DateTime>();
    readonly Dictionary<string, DateTime> autoFailed = new Dictionary<string, DateTime>(); // channel -> when its rule last failed

    object Moderate(object a)
    {
        var p = J.S(a, "p") == "kick" ? "kick" : "twitch";
        var channel = Clean(J.S(a, "channel"));
        var what = J.S(a, "what");
        if (channel == "") throw new ArgumentException("Which channel?");
        var auto = J.B(a, "auto");
        if (auto)
        {
            // Only a rule the person turned on for this channel, only timeouts, and once per message.
            var rule = J.Get(Store.Config, "streams.mod." + p + ":" + channel);
            if (what != "timeout" || !J.B(rule, "autoTimeout")) throw new ArgumentException("No auto-timeout rule is on for " + channel + ".");
            var key = p + ":" + J.S(a, "message");
            lock (gate)
            {
                foreach (var old in autoDone.Where(x => DateTime.UtcNow - x.Value > TimeSpan.FromMinutes(10)).Select(x => x.Key).ToList()) autoDone.Remove(old);
                if (J.S(a, "message") == "" || autoDone.ContainsKey(key)) return J.O("done", true, "already", true);
                DateTime failed;
                if (autoFailed.TryGetValue(p + ":" + channel, out failed) && DateTime.UtcNow - failed < TimeSpan.FromMinutes(10)) return J.O("done", false, "paused", true);
                autoDone[key] = DateTime.UtcNow;
            }
        }
        string detail;
        try { detail = p == "twitch" ? TwitchMod(channel, what, a) : KickMod(channel, what, a); }
        catch (Exception e)
        {
            AddModLog(p, channel, what, a, auto, e.Message);
            if (auto) lock (gate) autoFailed[p + ":" + channel] = DateTime.UtcNow; // not a moderator there, or the sign-in lost the scope
            throw;
        }
        AddModLog(p, channel, what, a, auto, null);
        Log.Write("streams: moderation on " + (p == "twitch" ? "Twitch" : "Kick") + ": " + what + (auto ? " (auto rule)" : "")); // no names: the log goes into diagnostics
        return J.O("done", true, "detail", detail);
    }

    static string Reason(object a, int max)
    {
        var r = (J.S(a, "reason") ?? "").Trim();
        return r.Length > max ? r.Substring(0, max) : r;
    }

    static string UserId(object a)
    {
        var user = J.S(a, "user");
        if (!Regex.IsMatch(user, "^[0-9]{1,20}$")) throw new ArgumentException("Bad user id.");
        return user;
    }

    string TwitchMod(string channel, string what, object a)
    {
        var me = MyTwitchId();
        var room = TwitchUserId(channel);
        var q = "broadcaster_id=" + room + "&moderator_id=" + me;
        switch (what)
        {
            case "delete":
            {
                Need(TwitchHas("moderator:manage:chat_messages"), "deleting messages");
                var id = J.S(a, "message");
                if (!Regex.IsMatch(id, "^[0-9a-f\\-]{36}$")) throw new ArgumentException("Bad message id.");
                Helix("DELETE", "moderation/chat?" + q + "&message_id=" + id);
                return "";
            }
            case "clear":
                Need(TwitchHas("moderator:manage:chat_messages"), "clearing chat");
                Helix("DELETE", "moderation/chat?" + q);
                return "";
            case "timeout":
            case "ban":
            {
                Need(TwitchHas("moderator:manage:banned_users"), "timeouts and bans");
                var uid = UserId(a);
                var data = J.O("user_id", uid);
                if (what == "timeout") data["duration"] = (int)Math.Max(1, Math.Min(1209600, J.N(a, "seconds") > 0 ? J.N(a, "seconds") : 600));
                var reason = Reason(a, 500);
                if (reason != "") data["reason"] = reason;
                // A timeout replaces one they already had: remember whether there was one, so Undo never lifts it.
                bool? before = null;
                if (what == "timeout")
                {
                    if (CanReadBans(channel)) try { before = CurrentBan(room, uid) != null; } catch (Exception) { }
                    if (before == null && J.B(a, "before")) before = true; // the panel saw a ban or timeout of theirs in chat
                }
                var res = J.Parse(Helix("POST", "moderation/bans?" + q, J.O("data", data)));
                if (what == "timeout") NoteTimeout("twitch", channel, uid, J.S(res, "data.0.end_time"), before);
                else ForgetTimeout("twitch", channel, uid);
                return "";
            }
            case "unban":
                Need(TwitchHas("moderator:manage:banned_users"), "unbanning");
                Helix("DELETE", "moderation/bans?" + q + "&user_id=" + UserId(a));
                ForgetTimeout("twitch", channel, UserId(a));
                return "";
            case "undoTimeout":
            {
                // Lifts only the timeout this panel just gave: never a ban or timeout they had before, or one given after it.
                Need(TwitchHas("moderator:manage:banned_users"), "unbanning");
                var uid = UserId(a);
                var mine = OurTimeout("twitch", channel, uid);
                if (CanReadBans(channel))
                {
                    var now = CurrentBan(room, uid);
                    if (now == null) { ForgetTimeout("twitch", channel, uid); return "over"; }
                    DateTime until;
                    if ((long)mine[1] == 0 || !DateTime.TryParse(J.S(now, "expires_at"), null, System.Globalization.DateTimeStyles.AdjustToUniversal, out until)
                        || Math.Abs(Ms(until) - (long)mine[1]) > 5000)
                        throw new ArgumentException("Their timeout changed after yours (another moderator?), so Undo leaves it. Use Unban on their card to lift it.");
                }
                Helix("DELETE", "moderation/bans?" + q + "&user_id=" + uid);
                ForgetTimeout("twitch", channel, uid);
                return "";
            }
            case "warn":
            {
                Need(TwitchHas("moderator:manage:warnings"), "warnings");
                var reason = Reason(a, 500);
                if (reason == "") throw new ArgumentException("A warning needs a reason, which the chatter sees.");
                Helix("POST", "moderation/warnings?" + q, J.O("data", J.O("user_id", UserId(a), "reason", reason)));
                return "";
            }
            case "settings":
            {
                Need(TwitchHas("moderator:manage:chat_settings"), "changing chat settings");
                var s = J.Get(a, "settings") as IDictionary<string, object>;
                if (s == null) throw new ArgumentException("Nothing to change.");
                var body = new Dictionary<string, object>();
                foreach (var k in new[] { "slow_mode", "follower_mode", "subscriber_mode", "emote_mode", "unique_chat_mode" })
                    if (s.ContainsKey(k)) body[k] = J.B(s, k);
                if (s.ContainsKey("slow_mode_wait_time")) body["slow_mode_wait_time"] = (int)Math.Max(3, Math.Min(120, J.N(s, "slow_mode_wait_time")));
                if (s.ContainsKey("follower_mode_duration")) body["follower_mode_duration"] = (int)Math.Max(0, Math.Min(129600, J.N(s, "follower_mode_duration")));
                if (body.Count == 0) throw new ArgumentException("Nothing to change.");
                Helix("PATCH", "chat/settings?" + q, body);
                return string.Join(", ", body.Select(x => x.Key + "=" + J.Text(x.Value)));
            }
            case "shoutout":
            {
                Need(TwitchHas("moderator:manage:shoutouts"), "shoutouts");
                var to = Clean(J.S(a, "to"));
                if (to == "") throw new ArgumentException("Shout out which channel?");
                Helix("POST", "chat/shoutouts?from_broadcaster_id=" + room + "&to_broadcaster_id=" + TwitchUserId(to) + "&moderator_id=" + me);
                return to;
            }
            case "raid":
            case "cancelRaid":
            {
                Need(TwitchHas("channel:manage:raids"), "raids");
                if (J.S(TwitchToken(), "login") != channel) throw new ArgumentException("Only the broadcaster can raid from a channel.");
                if (what == "cancelRaid") { Helix("DELETE", "raids?broadcaster_id=" + room); return ""; }
                var to = Clean(J.S(a, "to"));
                if (to == "") throw new ArgumentException("Raid which channel?");
                Helix("POST", "raids?from_broadcaster_id=" + room + "&to_broadcaster_id=" + TwitchUserId(to));
                return to;
            }
            case "automod":
            {
                Need(TwitchHas("moderator:manage:automod"), "AutoMod");
                var id = J.S(a, "message");
                if (!Regex.IsMatch(id, "^[\\w\\-]{1,80}$")) throw new ArgumentException("Bad message id.");
                Helix("POST", "moderation/automod/message", J.O("user_id", me, "msg_id", id, "action", J.B(a, "allow") ? "ALLOW" : "DENY"));
                lock (gate) held.Remove(id);
                return J.B(a, "allow") ? "allowed" : "denied";
            }
            case "unbanRequest":
            {
                Need(TwitchHas("moderator:manage:unban_requests"), "unban requests");
                var id = J.S(a, "request");
                if (!Regex.IsMatch(id, "^[\\w\\-]{1,80}$")) throw new ArgumentException("Bad request id.");
                var note = Reason(a, 500);
                Helix("PATCH", "moderation/unban_requests?" + q + "&unban_request_id=" + id + "&status=" + (J.B(a, "approve") ? "approved" : "denied")
                    + (note != "" ? "&resolution_text=" + Uri.EscapeDataString(note) : ""));
                lock (gate) unbanAsks.Remove(id);
                return J.B(a, "approve") ? "approved" : "denied";
            }
            default: throw new ArgumentException("Unknown moderation action.");
        }
    }

    // ---------- Undo for a timeout: both sites end a timeout with an unban, which would also lift an older ban ----------

    // Timeouts given from this panel: "p:channel:uid" -> [when, its end in ms (0: unknown), a ban or timeout before it (bool?)].
    readonly Dictionary<string, object[]> ourTimeouts = new Dictionary<string, object[]>();

    void NoteTimeout(string p, string channel, string uid, string end, bool? before)
    {
        DateTime until;
        var endMs = end != "" && DateTime.TryParse(end, null, System.Globalization.DateTimeStyles.AdjustToUniversal, out until) ? Ms(until) : 0;
        lock (gate)
        {
            foreach (var old in ourTimeouts.Where(x => DateTime.UtcNow - (DateTime)x.Value[0] > TimeSpan.FromMinutes(15)).Select(x => x.Key).ToList()) ourTimeouts.Remove(old);
            var key = p + ":" + channel + ":" + uid;
            object[] had;
            // A second timeout over our own first one: what counts is what they had before the first.
            if (ourTimeouts.TryGetValue(key, out had)) before = (bool?)had[2];
            ourTimeouts[key] = new object[] { DateTime.UtcNow, endMs, before };
        }
    }

    void ForgetTimeout(string p, string channel, string uid) { lock (gate) ourTimeouts.Remove(p + ":" + channel + ":" + uid); }

    // The timeout this panel gave, if Undo may lift it; throws when it may not.
    object[] OurTimeout(string p, string channel, string uid)
    {
        object[] mine;
        lock (gate) ourTimeouts.TryGetValue(p + ":" + channel + ":" + uid, out mine);
        if (mine == null || DateTime.UtcNow - (DateTime)mine[0] > TimeSpan.FromMinutes(15)) throw new ArgumentException("There is no timeout of yours to undo here.");
        if ((bool?)mine[2] == true) throw new ArgumentException("They were already timed out or banned before yours, so Undo would lift that too. Use Unban on their card to lift it.");
        return mine;
    }

    // Twitch shows a channel's bans only to the broadcaster's own sign-in.
    bool CanReadBans(string channel)
    {
        return J.S(TwitchToken(), "login") == channel && (TwitchHas("moderation:read") || TwitchHas("moderator:manage:banned_users"));
    }

    object CurrentBan(string room, string uid) { return J.Get(J.Parse(Helix("GET", "moderation/banned?broadcaster_id=" + room + "&user_id=" + uid)), "data.0"); }

    // Kick's broadcaster id for a channel (its user id), from the live checks' cache or the official API.
    string KickBroadcaster(string channel, string token)
    {
        var uid = Person("kick", channel)[2] as string;
        if (!string.IsNullOrEmpty(uid)) return uid;
        uid = J.S(J.Parse(KickApi("GET", "channels?slug=" + Uri.EscapeDataString(channel), null, KickApp() ?? token)), "data.0.broadcaster_user_id");
        if (uid == "") throw new ArgumentException("No Kick channel called " + channel + ".");
        return uid;
    }

    static object Num(string id) { long n; return long.TryParse(id, out n) ? (object)n : id; }

    string KickMod(string channel, string what, object a)
    {
        var token = KickUser();
        if (token == null) throw new ArgumentException("Sign in to Kick under Connections first.");
        var scopes = KickScopes();
        var room = KickBroadcaster(channel, token);
        switch (what)
        {
            case "delete":
            {
                Need(scopes.Contains("moderation:chat_message:manage"), "deleting Kick messages");
                var id = J.S(a, "message");
                if (!Regex.IsMatch(id, "^[0-9a-f\\-]{36}$")) throw new ArgumentException("Bad message id.");
                KickApi("DELETE", "chat/" + id, null, token);
                return "";
            }
            case "timeout":
            case "ban":
            {
                Need(scopes.Contains("moderation:ban"), "Kick timeouts and bans");
                var body = J.O("broadcaster_user_id", Num(room), "user_id", Num(UserId(a)));
                // Kick counts timeouts in minutes, from 1 to 10080 (a week).
                if (what == "timeout") body["duration"] = (int)Math.Max(1, Math.Min(10080, Math.Ceiling((J.N(a, "seconds") > 0 ? J.N(a, "seconds") : 600) / 60)));
                var reason = Reason(a, 100);
                if (reason != "") body["reason"] = reason;
                KickApi("POST", "moderation/bans", body, token);
                // Kick's API cannot show bans: only what the panel saw in chat says whether they had one before.
                if (what == "timeout") NoteTimeout("kick", channel, UserId(a), "", J.B(a, "before") ? (bool?)true : null);
                else ForgetTimeout("kick", channel, UserId(a));
                return "";
            }
            case "unban":
                Need(scopes.Contains("moderation:ban"), "Kick unbans");
                KickApi("DELETE", "moderation/bans", J.O("broadcaster_user_id", Num(room), "user_id", Num(UserId(a))), token);
                ForgetTimeout("kick", channel, UserId(a));
                return "";
            case "undoTimeout":
            {
                Need(scopes.Contains("moderation:ban"), "Kick unbans");
                var uid = UserId(a);
                OurTimeout("kick", channel, uid);
                KickApi("DELETE", "moderation/bans", J.O("broadcaster_user_id", Num(room), "user_id", Num(uid)), token);
                ForgetTimeout("kick", channel, uid);
                return "";
            }
            default: throw new ArgumentException("Kick's API has no way to do that.");
        }
    }

    // A chatter's card: account age, follow age and any ban or timeout, as far as the sign-in may see them.
    object UserCard(object a)
    {
        var p = J.S(a, "p") == "kick" ? "kick" : "twitch";
        var channel = Clean(J.S(a, "channel"));
        var uid = UserId(a);
        var card = J.O("p", p, "uid", uid);
        if (p == "kick")
        {
            var token = KickApp();
            if (token != null)
                try
                {
                    var u = J.Get(J.Parse(KickApi("GET", "users?id=" + uid, null, token)), "data.0");
                    card["name"] = J.S(u, "name"); card["avatar"] = J.S(u, "profile_picture");
                }
                catch (Exception e) { card["problem"] = e.Message; }
            return card;
        }
        if (TwitchAccess() == null) { card["problem"] = "Sign in to Twitch under Connections to see more."; return card; }
        DateTime at;
        try
        {
            var u = J.Get(J.Parse(Helix("GET", "users?id=" + uid)), "data.0");
            card["name"] = J.S(u, "display_name"); card["login"] = J.S(u, "login"); card["avatar"] = J.S(u, "profile_image_url");
            if (DateTime.TryParse(J.S(u, "created_at"), null, System.Globalization.DateTimeStyles.AdjustToUniversal, out at)) card["created"] = Ms(at);
        }
        catch (Exception e) { card["problem"] = e.Message; }
        if (channel == "") return card;
        string room;
        try { room = TwitchUserId(channel); } catch (Exception) { return card; }
        if (TwitchHas("moderator:read:followers"))
            try
            {
                var f = J.Parse(Helix("GET", "channels/followers?broadcaster_id=" + room + "&user_id=" + uid));
                card["follows"] = J.A(f, "data").Length > 0;
                if (DateTime.TryParse(J.S(f, "data.0.followed_at"), null, System.Globalization.DateTimeStyles.AdjustToUniversal, out at)) card["followed"] = Ms(at);
            }
            catch (Exception) { } // not a moderator there
        if (TwitchHas("moderation:read") || TwitchHas("moderator:manage:banned_users"))
            try
            {
                var b = J.Get(J.Parse(Helix("GET", "moderation/banned?broadcaster_id=" + room + "&user_id=" + uid)), "data.0");
                if (b != null)
                {
                    DateTime until;
                    card["ban"] = J.O("reason", J.S(b, "reason"), "by", J.S(b, "moderator_name"),
                        "until", DateTime.TryParse(J.S(b, "expires_at"), null, System.Globalization.DateTimeStyles.AdjustToUniversal, out until) ? (object)Ms(until) : null);
                }
            }
            catch (Exception) { } // Twitch shows bans to the broadcaster's own sign-in
        return card;
    }

    object ChatSettings(string channel)
    {
        if (channel == "") throw new ArgumentException("Which channel?");
        var room = TwitchUserId(channel);
        return J.Get(J.Parse(Helix("GET", "chat/settings?broadcaster_id=" + room + (TwitchHas("moderator:manage:chat_settings") ? "&moderator_id=" + MyTwitchId() : ""))), "data.0");
    }

    // ---------- Kick chat (read by the panel over Kick's own chat socket; the owner chose this, see streams.js) ----------

    readonly Dictionary<string, object[]> kickRooms = new Dictionary<string, object[]>(); // slug -> [chatroom id, user id, at, socket key, cluster]
    static string KickSiteApi = "https://kick.com/api/v2/channels/";
    static string KickRealtimeApi = "https://web.kick.com/api/v1/realtime/channels/";

    // A Kick channel's chatroom id and its chat socket's key, as kick.com's own page asks for them (both answer openly,
    // with no sign-in and no bot check), kept a day.
    object KickRoom(string slug)
    {
        if (slug == "") throw new ArgumentException("Which channel?");
        lock (gate)
        {
            object[] have;
            if (kickRooms.TryGetValue(slug, out have) && DateTime.UtcNow - (DateTime)have[2] < TimeSpan.FromDays(1)) return J.O("room", have[0], "uid", have[1], "key", have[3], "cluster", have[4]);
        }
        string text;
        try { text = Call("GET", KickSiteApi + Uri.EscapeDataString(slug), null, null); }
        catch (HttpFail e) { throw new ArgumentException(e.Status == 404 ? "No Kick channel called " + slug + "." : "Kick refused the chat lookup (HTTP " + e.Status + ")."); }
        object o;
        try { o = J.Parse(text); } catch (Exception) { throw new ArgumentException("Kick answered the chat lookup with a page, not data (it may be checking for bots)."); }
        var room = J.S(o, "chatroom.id"); var uid = J.S(o, "user_id");
        if (!Regex.IsMatch(room, "^[0-9]{1,15}$")) throw new ArgumentException("Kick gave no chat room for " + slug + ".");
        // The socket's key: Kick's page asks web.kick.com which realtime service to use (it has changed before).
        string key = "", cluster = "";
        try
        {
            var conn = J.Parse(Call("POST", KickRealtimeApi + room + "/chat/connection", J.Text(J.O("client", J.O("id", Guid.NewGuid().ToString(), "type", "web"),
                "capabilities", J.O("accepted_providers", new object[] { J.O("provider", "pusher") }))), "application/json"));
            var pusher = J.A(conn, "data.connections").FirstOrDefault(x => J.S(x, "provider") == "pusher");
            key = J.S(pusher, "credentials.app_key"); cluster = J.S(pusher, "credentials.cluster");
        }
        catch (Exception e) { throw new ArgumentException("Kick did not say how to connect to its chat (" + e.Message + ")."); }
        if (!Regex.IsMatch(key, "^[0-9a-f]{16,40}$") || !Regex.IsMatch(cluster, "^[a-z0-9]{2,10}$")) throw new ArgumentException("Kick's chat now uses a service this app cannot read yet.");
        lock (gate)
        {
            if (kickRooms.Count > 200) kickRooms.Clear();
            kickRooms[slug] = new object[] { room, uid, DateTime.UtcNow, key, cluster };
            if (Regex.IsMatch(uid, "^[0-9]{1,20}$") && !people.ContainsKey("kick:" + slug)) people["kick:" + slug] = new object[] { slug, "", uid, DateTime.UtcNow.AddHours(-5) };
        }
        return J.O("room", room, "uid", uid, "key", key, "cluster", cluster);
    }

    // ---------- The mod log: this PC only, never in diagnostics ----------

    static readonly object modLogGate = new object();
    static string ModLogFile { get { return Path.Combine(Store.Dir, "streams-modlog.json"); } }

    void AddModLog(string p, string channel, string what, object a, bool auto, string error)
    {
        var t = p == "twitch" ? TwitchToken() : KickToken();
        var entry = J.O("at", Ms(DateTime.UtcNow), "p", p, "ch", channel, "what", what, "user", J.S(a, "userName"), "uid", J.S(a, "user"),
            "seconds", what == "timeout" ? (object)J.N(a, "seconds") : null, "reason", Reason(a, 500), "to", J.S(a, "to"),
            "as", J.S(t, "name") != "" ? J.S(t, "name") : J.S(t, "login"), "auto", auto, "error", error);
        lock (modLogGate)
            try
            {
                var list = ReadModLogFile();
                list.Add(entry);
                if (list.Count > 500) list.RemoveRange(0, list.Count - 500);
                File.WriteAllText(ModLogFile, J.Text(list.ToArray()));
            }
            catch (Exception e) { Log.Write("streams: mod log not saved: " + e.GetType().Name); }
    }

    static List<object> ReadModLogFile()
    {
        try { return File.Exists(ModLogFile) ? ((J.Parse(File.ReadAllText(ModLogFile)) as object[]) ?? new object[0]).ToList() : new List<object>(); }
        catch (Exception) { return new List<object>(); }
    }

    object ReadModLog()
    {
        lock (modLogGate) { var list = ReadModLogFile(); list.Reverse(); return list.Take(200).ToArray(); }
    }
}

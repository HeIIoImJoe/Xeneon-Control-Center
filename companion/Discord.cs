using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

// ---------- Discord, through the local connection its desktop app offers ----------

class DiscordService : Service
{
    public override bool AlwaysOn { get { return true; } } // notifications and calls show on any page
    class Reply { public readonly ManualResetEventSlim Done = new ManualResetEventSlim(); public object Data; public string Error; }

    // The first four are all voice control needs; the rest add notifications, chat, camera and screen share.
    static readonly string[] basic = { "identify", "rpc", "rpc.voice.read", "rpc.voice.write" };
    static readonly string[] scopes = basic.Concat(new[] { "rpc.notifications.read", "messages.read", "rpc.video.read", "rpc.video.write", "rpc.screenshare.read", "rpc.screenshare.write" }).ToArray();
    readonly ConcurrentDictionary<string, Reply> waiting = new ConcurrentDictionary<string, Reply>();
    readonly ConcurrentDictionary<string, bool> speaking = new ConcurrentDictionary<string, bool>();
    readonly object gate = new object(), writing = new object(), live = new object();
    NamedPipeClientStream pipe;
    ManualResetEventSlim ready;
    volatile bool signedIn;
    DateTime retryAt, droppedAt;
    string problem = "", watched = "", me = "";
    string[] granted = new string[0];
    int premium;
    volatile bool video, share;
    string shareName = "";

    // Notifications as they arrive, newest last; each has a number so the panel shows it once.
    readonly List<object> notes = new List<object>();
    long noteCount;
    // The conversations open on the panel, the last opened first (one for each tile that shows one, four at most), those on
    // screen now, and how many new messages each pinned conversation has.
    class Talk { public string Id; public object Info; public List<Dictionary<string, object>> Messages; }
    readonly List<Talk> open = new List<Talk>();
    // Which chats are on screen, by who shows them (the panel, each pop-out, the editor), and until when that holds: each says
    // it again every minute while it does, so one that went away is not taken for someone reading.
    readonly Dictionary<string, Tuple<DateTime, string[]>> looking = new Dictionary<string, Tuple<DateTime, string[]>>();
    int lookLapse = 90000, openLapse = 10000; // openLapse: a chat just opened, until its screen says so itself
    void Looks(string who, IEnumerable<object> channels, int ms) { looking[who] = Tuple.Create(DateTime.UtcNow.AddMilliseconds(ms), channels.Select(x => Convert.ToString(x)).ToArray()); }
    bool Looked(string channel) { return looking.Values.Any(l => l.Item1 > DateTime.UtcNow && l.Item2.Contains(channel)); }
    readonly Dictionary<string, int> unread = new Dictionary<string, int>();
    HashSet<string> pinned = new HashSet<string>();
    readonly HashSet<string> subscribed = new HashSet<string>();
    readonly Dictionary<string, Tuple<DateTime, object[]>> channelCache = new Dictionary<string, Tuple<DateTime, object[]>>();

    // Direct messages and group chats. Discord gives other apps no list of them, so one is added when a
    // notification arrives from it (or it is opened), and remembered across restarts.
    static readonly string dmFile = Path.Combine(Store.Dir, "discord-dms.json");
    readonly Dictionary<string, Dictionary<string, object>> dms = new Dictionary<string, Dictionary<string, object>>();
    readonly ConcurrentDictionary<string, object> dmCheck = new ConcurrentDictionary<string, object>(); // channel id -> the notification that named it
    readonly HashSet<string> notDm = new HashSet<string>();
    // Calls ringing or going on in those DMs, found from who is in each one's voice.
    object[] calls = new object[0];
    volatile bool callDirty = true;
    DateTime callCheckedAt;
    // Voice channels someone asked to be told about (five at most), who was last seen in each (null: not looked yet, so
    // whoever is there already is not news), when each last told, and the joins to show. Nothing is looked up without one.
    const int MostWatched = 5;
    readonly Dictionary<string, HashSet<string>> watchVoice = new Dictionary<string, HashSet<string>>();
    readonly Dictionary<string, DateTime> joinTold = new Dictionary<string, DateTime>();
    readonly List<object> joins = new List<object>();
    volatile bool joinDirty;
    DateTime joinCheckedAt;
    // Words to look for in the pinned chats, the messages that had one, and when each chat last told.
    string[] words = new string[0];
    readonly Dictionary<string, DateTime> wordTold = new Dictionary<string, DateTime>();
    readonly List<object> hits = new List<object>();
    // Who joined and left the call you are in, while a tile keeps that list. In memory only.
    bool keepLog;
    string logOf = "";
    double logSince; // when you joined, or 0 when you were already in it
    Dictionary<string, string> logHere = new Dictionary<string, string>();
    readonly List<object> log = new List<object>();
    // Your voice settings and channel, as last read. Discord says when either changes, so they are read again then, after any
    // action here, and now and then in case a change was missed. Someone starting or stopping talking needs no new read.
    object voiceNow, selectedNow;
    volatile bool voiceStale = true;
    readonly Stopwatch voiceAge = Stopwatch.StartNew();

    // What the person's own profile shows (Presence.cs); null takes it off. False when Discord is not connected.
    static DiscordService one;
    public static bool Activity(object activity)
    {
        var d = one;
        if (d == null || !d.signedIn) return false;
        d.Ask("SET_ACTIVITY", J.O("pid", Process.GetCurrentProcess().Id, "activity", activity));
        return true;
    }

    public DiscordService() : base("discord", 1000)
    {
        one = this;
        Presence.Start();
        try
        {
            if (File.Exists(dmFile))
                foreach (var d in J.A(J.Parse(File.ReadAllText(dmFile)), "dms"))
                    dms[J.S(d, "id")] = J.O("id", J.S(d, "id"), "name", J.S(d, "name"), "icon", J.S(d, "icon"), "group", J.B(d, "group"), "at", J.N(d, "at"));
        }
        catch (Exception e) { Log.Write("discord: could not read the DM list: " + e.Message); }
    }

    void SaveDms()
    {
        try { lock (live) File.WriteAllText(dmFile, J.Text(J.O("dms", dms.Values.ToArray()))); }
        catch (Exception e) { Log.Write("discord: could not save the DM list: " + e.Message); }
    }

    static double Now() { return (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    // The DMs most recently heard from, newest first.
    object[] RecentDms(int count) { lock (live) return dms.Values.OrderByDescending(d => (double)d["at"]).Take(count).ToArray<object>(); }

    static string Id { get { return Store.Secret("discordId"); } }
    bool Has(string scope) { return granted.Contains(scope); }

    void Write(int op, object message)
    {
        var body = Encoding.UTF8.GetBytes(J.Text(message));
        var frame = new byte[body.Length + 8];
        BitConverter.GetBytes(op).CopyTo(frame, 0);
        BitConverter.GetBytes(body.Length).CopyTo(frame, 4);
        body.CopyTo(frame, 8);
        var p = pipe;
        if (p == null) throw new InvalidOperationException("Discord is closed.");
        lock (writing) { p.Write(frame, 0, frame.Length); p.Flush(); }
    }

    static bool Fill(Stream s, byte[] buffer)
    {
        for (int got = 0, n; got < buffer.Length; got += n)
            if ((n = s.Read(buffer, got, buffer.Length - got)) == 0) return false;
        return true;
    }

    void Open()
    {
        if (pipe != null) return;
        NamedPipeClientStream p = null;
        for (int i = 0; i < 10 && p == null; i++)
        {
            var name = "discord-ipc-" + i;
            if (!File.Exists(@"\\.\pipe\" + name)) continue;
            p = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
            try { p.Connect(500); } catch (Exception) { p.Dispose(); p = null; }
        }
        if (p == null) throw new InvalidOperationException("Discord is closed.");
        ready = new ManualResetEventSlim();
        pipe = p;
        new Thread(() => Listen(p)) { IsBackground = true, Name = "discord-reader" }.Start();
        Write(0, J.O("v", 1, "client_id", Id));
        if (!ready.Wait(5000)) { Close(p); throw new InvalidOperationException(problem == "" ? "Discord did not answer." : problem); }
    }

    void Close(NamedPipeClientStream p)
    {
        if (pipe == p) { pipe = null; signedIn = false; watched = ""; speaking.Clear(); lock (live) { subscribed.Clear(); foreach (var k in watchVoice.Keys.ToArray()) watchVoice[k] = null; } joinDirty = true; logOf = ""; }
        p.Dispose();
        foreach (var w in waiting.Values) { w.Error = "Discord closed the connection."; w.Done.Set(); }
    }

    void Listen(NamedPipeClientStream p)
    {
        try
        {
            var head = new byte[8];
            while (Fill(p, head))
            {
                var body = new byte[BitConverter.ToInt32(head, 4)];
                if (!Fill(p, body)) break;
                var m = J.Parse(Encoding.UTF8.GetString(body));
                int op = BitConverter.ToInt32(head, 0);
                if (op == 3) { Write(4, m); continue; }
                if (op == 2) { problem = J.S(m, "message"); break; }
                Reply reply;
                var e = J.S(m, "evt");
                var nonce = J.S(m, "nonce");
                if (nonce != "" && waiting.TryRemove(nonce, out reply))
                {
                    reply.Data = J.Get(m, "data");
                    if (e == "ERROR") reply.Error = J.S(m, "data.message");
                    reply.Done.Set();
                }
                else if (e == "READY") ready.Set();
                else Event(e, J.Get(m, "data"));
            }
        }
        catch (Exception e) { if (pipe == p) Log.Write("discord reader: " + e.Message); }
        Close(p);
    }

    void Event(string e, object data)
    {
        switch (e)
        {
            case "SPEAKING_START": speaking[J.S(data, "user_id")] = true; break;
            case "SPEAKING_STOP": bool x; speaking.TryRemove(J.S(data, "user_id"), out x); break;
            case "VIDEO_STATE_UPDATE": voiceStale = true; video = J.B(data, "active"); break;
            case "SCREENSHARE_STATE_UPDATE": voiceStale = true; share = J.B(data, "active"); shareName = ShareName(data); break;
            case "NOTIFICATION_CREATE":
                lock (live)
                {
                    notes.Add(J.O("n", ++noteCount, "at", (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds, "title", J.S(data, "title"), "body", J.S(data, "body"),
                        "icon", J.S(data, "icon_url"), "channel", J.S(data, "channel_id"), "author", Author(J.Get(data, "message"))));
                    if (notes.Count > 10) notes.RemoveAt(0);
                    // Maybe a DM: checked from Read, as asking Discord here (its reader thread) would wait on itself.
                    var from = J.S(data, "channel_id");
                    if (from != "")
                    {
                        Dictionary<string, object> known;
                        if (dms.TryGetValue(from, out known)) { known["at"] = Now(); if (J.S(data, "icon_url") != "" && !(bool)known["group"]) known["icon"] = J.S(data, "icon_url"); }
                        else if (!notDm.Contains(from)) dmCheck[from] = data;
                    }
                    if (J.Get(data, "message") == null) Log.Write("discord: a notification without a message (a call?)"); // never its title or body: they name people and quote messages
                }
                break;
            case "MESSAGE_CREATE":
            case "MESSAGE_UPDATE":
            case "MESSAGE_DELETE":
                var channel = J.S(data, "channel_id");
                var message = J.Get(data, "message");
                lock (live)
                {
                    if (e == "MESSAGE_CREATE" && pinned.Contains(channel) && !Looked(channel) && J.S(message, "author.id") != me)
                    {
                        int n;
                        unread.TryGetValue(channel, out n);
                        unread[channel] = n + 1;
                        Look(channel, message);
                    }
                    var talk = open.FirstOrDefault(t => t.Id == channel);
                    if (talk != null)
                    {
                        var chat = talk.Messages;
                        var id = J.S(message, "id");
                        var at = chat.FindIndex(c => (string)c["id"] == id);
                        if (e == "MESSAGE_DELETE") { if (at >= 0) chat.RemoveAt(at); }
                        else if (at >= 0) chat[at] = Message(message);
                        else if (e == "MESSAGE_CREATE") { chat.Add(Message(message)); if (chat.Count > 60) chat.RemoveAt(0); }
                    }
                }
                break;
            // Someone joining or leaving voice: maybe a call starting or ending in a DM, so look again.
            case "VOICE_STATE_CREATE":
            case "VOICE_STATE_DELETE":
                callDirty = true; voiceStale = true; joinDirty = true;
                break;
            // Anything else in voice (joins, leaves, mutes, volume, which channel you are in) needs a fresh read.
            default:
                voiceStale = true;
                if (e != "" && !(e == "VOICE_SETTINGS_UPDATE" || e == "VOICE_CHANNEL_SELECT" || e == "VOICE_CONNECTION_STATUS" || e.StartsWith("VOICE_STATE_")))
                    Log.Write("discord: unexpected " + e);
                break;
        }
        Refresh();
    }

    // What is being shared: Discord's name for it, or the name of the app with that process.
    static string ShareName(object data)
    {
        var name = J.S(data, "application.name");
        if (name != "" || J.N(data, "pid") <= 0) return name;
        try { var p = Process.GetProcessById((int)J.N(data, "pid")); try { var d = p.MainModule.FileVersionInfo.FileDescription; if (!string.IsNullOrWhiteSpace(d)) return d; } catch (Exception) { } return p.ProcessName; }
        catch (Exception) { return ""; }
    }

    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);

    // Un-minimises an app's window so Discord can see it.
    static void Restore(int pid)
    {
        try { var w = Process.GetProcessById(pid).MainWindowHandle; if (w != IntPtr.Zero && IsIconic(w)) ShowWindow(w, 9); }
        catch (Exception) { }
    }

    // Shows Discord's window, even from the tray, the way its own shortcut does.
    static void ShowDiscord()
    {
        try
        {
            // Discord's newer launcher (Discord.exe beside Update.exe) starts whichever client is chosen, Phoenix included;
            // the old Update.exe would start the previous client instead.
            var home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Discord");
            var update = Path.Combine(home, "Discord.exe");
            if (!File.Exists(update)) update = Path.Combine(home, "Update.exe");
            if (File.Exists(update)) Process.Start(new ProcessStartInfo(update, "--processStart Discord.exe") { UseShellExecute = false, CreateNoWindow = true });
        }
        catch (Exception e) { Log.Write("discord: could not show its window: " + e.Message); }
    }

    object Ask(string command, object args, string evt = null, int timeout = 5000)
    {
        var nonce = Guid.NewGuid().ToString();
        var reply = waiting[nonce] = new Reply();
        var message = J.O("cmd", command, "args", args, "nonce", nonce);
        if (evt != null) message["evt"] = evt;
        Write(1, message);
        if (!reply.Done.Wait(timeout)) { waiting.TryRemove(nonce, out reply); throw new TimeoutException("Discord did not answer."); }
        if (reply.Error != null) throw new InvalidOperationException(reply.Error);
        return reply.Data;
    }

    static void Exchange(string form)
    {
        form += "&client_id=" + Uri.EscapeDataString(Id) + "&client_secret=" + Uri.EscapeDataString(Store.Secret("discordSecret"));
        var t = J.Parse(Web.Send("POST", "https://discord.com/api/oauth2/token", form, "application/x-www-form-urlencoded", null, 15000));
        Store.SetSecret("discordToken", J.S(t, "access_token"));
        Store.SetSecret("discordRefresh", J.S(t, "refresh_token"));
    }

    void Authenticate()
    {
        var a = Ask("AUTHENTICATE", J.O("access_token", Store.Secret("discordToken")));
        me = J.S(a, "user.id");
        premium = (int)J.N(a, "user.premium_type");
        granted = J.A(a, "scopes").Select(s => Convert.ToString(s)).ToArray();
    }

    void SignIn()
    {
        lock (gate)
        {
            if (signedIn) return;
            Open();
            try { Authenticate(); }
            catch (InvalidOperationException)
            {
                if (pipe == null) throw;
                Exchange("grant_type=refresh_token&refresh_token=" + Uri.EscapeDataString(Store.Secret("discordRefresh")));
                Authenticate();
            }
            signedIn = true;
            Presence.Again();
            Follow();
        }
    }

    // Events that are not tied to one channel. Each is optional: Discord refuses those you have not allowed.
    void Follow()
    {
        voiceStale = true;
        var list = new List<string> { "VOICE_SETTINGS_UPDATE", "VOICE_CHANNEL_SELECT", "VOICE_CONNECTION_STATUS" };
        if (Has("rpc.notifications.read")) list.Add("NOTIFICATION_CREATE");
        if (Has("rpc.video.read")) list.Add("VIDEO_STATE_UPDATE");
        if (Has("rpc.screenshare.read")) list.Add("SCREENSHARE_STATE_UPDATE");
        foreach (var e in list)
            try { Ask("SUBSCRIBE", J.O(), e); } catch (Exception ex) { Log.Write("discord " + e + ": " + ex.Message); }
        Watch();
    }

    // Keeps message events on for the open conversations and the pinned ones, and off for the rest.
    void Watch()
    {
        HashSet<string> want;
        string[] voices;
        lock (live) voices = watchVoice.Keys.ToArray();
        if (!Has("messages.read")) { if (voices.Length == 0 && !subscribed.Any()) return; want = new HashSet<string>(); }
        else lock (live)
        {
            want = new HashSet<string>(pinned.Select(c => "MESSAGE_CREATE|" + c));
            foreach (var t in open) foreach (var e in new[] { "MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE" }) want.Add(e + "|" + t.Id);
        }
        // Joins and leaves in recent DMs, to notice a call ringing.
        if (Has("messages.read")) foreach (var d in RecentDms(10)) foreach (var e in new[] { "VOICE_STATE_CREATE", "VOICE_STATE_DELETE" }) want.Add(e + "|" + J.S(d, "id"));
        foreach (var v in voices) foreach (var e in new[] { "VOICE_STATE_CREATE", "VOICE_STATE_DELETE" }) want.Add(e + "|" + v);
        string[] drop, add;
        // The voice channel you are in has its own subscriptions (see Read), which are left alone here.
        lock (live) { drop = subscribed.Except(want).Where(k => k.Split('|')[1] != watched).ToArray(); add = want.Except(subscribed).ToArray(); }
        foreach (var key in drop)
        {
            var parts = key.Split('|');
            try { Ask("UNSUBSCRIBE", J.O("channel_id", parts[1]), parts[0]); } catch (Exception) { }
            lock (live) subscribed.Remove(key);
        }
        foreach (var key in add)
        {
            var parts = key.Split('|');
            try { Ask("SUBSCRIBE", J.O("channel_id", parts[1]), parts[0]); lock (live) subscribed.Add(key); }
            catch (Exception ex) { Log.Write("discord " + key + ": " + ex.Message); }
        }
    }

    static string Avatar(string user, string avatar)
    {
        if (user == "") return "";
        ulong id;
        if (avatar == "") return "https://cdn.discordapp.com/embed/avatars/" + (ulong.TryParse(user, out id) ? (id >> 22) % 6 : 0) + ".png";
        return "https://cdn.discordapp.com/avatars/" + user + "/" + avatar + ".png?size=128";
    }

    static string Author(object m)
    {
        foreach (var path in new[] { "nick", "author.global_name", "author.username" }) if (J.S(m, path) != "") return J.S(m, path);
        return "";
    }

    // People named in bot cards (embeds) by id only: looked up with GET_USER, from Read (never from the reader thread,
    // which would wait on itself), and remembered.
    readonly ConcurrentDictionary<string, string> userNames = new ConcurrentDictionary<string, string>();
    readonly ConcurrentDictionary<string, bool> wantedUsers = new ConcurrentDictionary<string, bool>();
    static readonly System.Text.RegularExpressions.Regex userMention = new System.Text.RegularExpressions.Regex(@"<@!?(\d{5,25})>");

    void NameEmbedPeople(object m, Dictionary<string, object> names)
    {
        foreach (var e in J.A(m, "embeds").Take(5))
        {
            var text = J.S(e, "title") + " " + J.S(e, "description") + " " + J.S(e, "footer.text") + " " + string.Join(" ", J.A(e, "fields").Select(x => J.S(x, "name") + " " + J.S(x, "value")));
            foreach (System.Text.RegularExpressions.Match x in userMention.Matches(text))
            {
                var id = x.Groups[1].Value;
                string name;
                if (names.ContainsKey(id)) continue;
                if (userNames.TryGetValue(id, out name)) { if (name != "") names[id] = name; }
                else if (wantedUsers.Count < 200) wantedUsers[id] = true;
            }
        }
    }

    // A few unknown people at a time, then the open chats' messages learn their names.
    void FindPeople()
    {
        // Three at most, each given a moment and no more, so a slow Discord never holds up voice and calls.
        var ids = wantedUsers.Keys.Take(3).ToArray();
        if (ids.Length == 0) return;
        if (userNames.Count > 5000) userNames.Clear();
        foreach (var id in ids)
        {
            bool x;
            wantedUsers.TryRemove(id, out x);
            try { var u = Ask("GET_USER", J.O("id", id), null, 1500); userNames[id] = J.S(u, "global_name") != "" ? J.S(u, "global_name") : J.S(u, "username"); }
            catch (TimeoutException) { wantedUsers[id] = true; break; } // Discord is busy: try again on a later read
            catch (Exception) { userNames[id] = ""; } // not found: not asked again
        }
        // A changed message is replaced, never edited in place: an earlier snapshot of it may still be being sent.
        lock (live)
            foreach (var chat in open.Select(t => t.Messages)) for (int i = 0; i < chat.Count; i++)
            {
                var old = chat[i]["names"] as Dictionary<string, object>;
                if (old == null) continue;
                var embeds = string.Join(" ", (chat[i]["embeds"] as object[] ?? new object[0]).Select(e => J.S(e, "title") + " " + J.S(e, "desc") + " " + J.S(e, "footer") + " " +
                    string.Join(" ", J.A(e, "fields").Select(x => J.S(x, "name") + " " + J.S(x, "value")))));
                var names = new Dictionary<string, object>(old);
                foreach (var id in ids)
                {
                    string n;
                    var named = embeds.IndexOf("<@" + id + ">", StringComparison.Ordinal) >= 0 || embeds.IndexOf("<@!" + id + ">", StringComparison.Ordinal) >= 0;
                    if (named && !names.ContainsKey(id) && userNames.TryGetValue(id, out n) && n != "") names[id] = n;
                }
                if (names.Count == old.Count) continue;
                var copy = new Dictionary<string, object>(chat[i]);
                copy["names"] = names;
                chat[i] = copy;
            }
    }

    int fieldsLogged; // the names (never the values) of the fields Discord sends with a message, logged once to learn its shape

    // One message as the panel draws it, close to how Discord shows it. The panel does the markdown itself (from text);
    // names, roles and channels that the raw text only gives as ids come in lookup tables beside it.
    Dictionary<string, object> Message(object m)
    {
        if (Interlocked.Exchange(ref fieldsLogged, 1) == 0)
        {
            var d = m as IDictionary<string, object>;
            if (d != null) Log.Write("discord: message fields seen: " + string.Join(" ", d.Keys.OrderBy(k => k)));
        }
        var text = J.S(m, "content");
        var media = Media(m, ref text);
        var embeds = Embeds(m);
        if (text == "" && media.Count == 0 && embeds.Count == 0)
            text = J.A(m, "attachments").Length > 0 ? "[attachment]" : J.A(m, "embeds").Length > 0 ? "[embed]" : "";
        var names = new Dictionary<string, object>();
        var roles = new Dictionary<string, object>();
        var channels = new Dictionary<string, object>();
        foreach (var u in J.A(m, "mentions"))
            if (J.S(u, "id") != "") names[J.S(u, "id")] = J.S(u, "global_name") != "" ? J.S(u, "global_name") : J.S(u, "username");
        // Discord's own parse of the text (content_parsed, where it sends one) names people as this server shows
        // them, and roles with their colour; only those names are kept from it.
        int seen = 0;
        Lookups(J.Get(m, "content_parsed"), names, roles, channels, 0, ref seen);
        NameEmbedPeople(m, names);
        var mine = J.B(m, "mention_everyone") || J.A(m, "mentions").Any(u => J.S(u, "id") == me);
        var hash = J.S(m, "author.avatar");
        return J.O("id", J.S(m, "id"), "author", Author(m), "avatar", Avatar(J.S(m, "author.id"), hash), "color", J.S(m, "author_color"),
            // An animated avatar (its hash starts a_): the panel plays it only while it is on screen.
            "avatarAnim", hash.StartsWith("a_") ? "https://cdn.discordapp.com/avatars/" + J.S(m, "author.id") + "/" + hash + ".gif?size=128" : "",
            "text", text, "at", J.S(m, "timestamp"), "edited", J.S(m, "edited_timestamp") != "", "self", J.S(m, "author.id") == me, "bot", J.B(m, "author.bot") || J.B(m, "bot"),
            "type", J.N(m, "type"), "mentionsMe", mine, "media", media.ToArray(), "embeds", embeds.ToArray(), "reactions", Reactions(m), "reply", ReplyTo(m),
            // Seen live: a forward is message_reference.type 1, and Discord's local connection sends no copy of what was forwarded.
            "forwarded", J.Get(m, "message_reference") != null && J.N(m, "message_reference.type") == 1,
            "poll", Poll(m),
            "buttons", Buttons(m), "names", names, "roles", roles, "channels", channels);
    }

    // Bot buttons and menus, shown as Discord shows them but read-only; a link button opens its address.
    static object[] Buttons(object m)
    {
        return J.A(m, "components").SelectMany(row => J.A(row, "components")).Where(c => J.N(c, "type") >= 2 && J.N(c, "type") <= 8).Take(10).Select(c => (object)J.O(
            "label", Clip(J.S(c, "label") != "" ? J.S(c, "label") : J.S(c, "placeholder"), 80), "emoji", J.S(c, "emoji.name"), "emojiId", J.S(c, "emoji.id"),
            "animated", J.B(c, "emoji.animated"), "url", J.S(c, "url"), "style", J.N(c, "style"), "menu", J.N(c, "type") != 2)).ToArray();
    }

    static string Clip(string s, int max) { return s.Length <= max ? s : s.Substring(0, max).TrimEnd() + "..."; }
    static string Hex(double colour) { return colour > 0 ? "#" + ((int)colour & 0xFFFFFF).ToString("x6") : ""; }

    // Every text piece under a parsed node, joined: "@name" for a mention.
    static string Flat(object node, int depth)
    {
        if (depth > 8 || node == null) return "";
        if (node is string) return (string)node;
        var list = node as object[];
        if (list != null) return string.Concat(list.Take(50).Select(n => Flat(n, depth + 1)));
        return Flat(J.Get(node, "content"), depth + 1);
    }

    // A poll, where Discord sends one (Phoenix sends the poll field; the classic client did not). Shape as in Discord's API.
    static object Poll(object m)
    {
        var p = J.Get(m, "poll");
        if (p == null || J.S(p, "question.text") == "") return null;
        var counts = J.A(p, "results.answer_counts");
        var answers = J.A(p, "answers").Take(10).Select(x =>
        {
            var id = J.S(x, "answer_id");
            var c = counts.FirstOrDefault(k => J.S(k, "id") == id);
            return J.O("text", J.S(x, "poll_media.text"), "emoji", J.S(x, "poll_media.emoji.name"), "emojiId", J.S(x, "poll_media.emoji.id"), "animated", J.B(x, "poll_media.emoji.animated"), "count", c == null ? 0 : J.N(c, "count"), "me", c != null && J.B(c, "me_voted"));
        }).ToArray<object>();
        return J.O("question", J.S(p, "question.text"), "answers", answers, "ends", J.S(p, "expiry"), "done", J.B(p, "results.is_finalized"), "multi", J.B(p, "allow_multiselect"));
    }

    static void Lookups(object node, Dictionary<string, object> names, Dictionary<string, object> roles, Dictionary<string, object> channels, int depth, ref int seen)
    {
        if (node == null || depth > 8 || ++seen > 600) return;
        var list = node as object[];
        if (list != null) { foreach (var n in list) Lookups(n, names, roles, channels, depth + 1, ref seen); return; }
        if (!(node is IDictionary<string, object>)) return;
        var type = J.S(node, "type");
        var label = Clip(Flat(J.Get(node, "content"), 0).TrimStart('@', '#'), 80);
        // Seen live (2026-12-13): role mentions carry roleId, roleName and roleColor; people userId or parsedUserId.
        var user = J.S(node, "userId") != "" ? J.S(node, "userId") : J.S(node, "parsedUserId");
        var roleName = J.S(node, "roleName") != "" ? Clip(J.S(node, "roleName").TrimStart('@'), 80) : label;
        if (type == "mention" && J.S(node, "roleId") != "" && roleName != "") roles[J.S(node, "roleId")] = J.O("name", roleName, "color", Hex(J.N(node, "roleColor")));
        else if (type == "mention" && user != "" && label != "") names[user] = label;
        else if (type.StartsWith("channel") && J.S(node, "channelId") != "" && label != "") channels[J.S(node, "channelId")] = label;
        Lookups(J.Get(node, "content"), names, roles, channels, depth + 1, ref seen);
    }

    // The message this one answers, as the short quoted line Discord shows above it.
    object ReplyTo(object m)
    {
        var r = J.Get(m, "referenced_message");
        if (r != null && J.S(r, "id") != "")
        {
            var text = J.S(r, "content");
            var hasMedia = J.A(r, "attachments").Length > 0 || J.A(r, "embeds").Length > 0 || J.A(r, "sticker_items").Length > 0;
            return J.O("id", J.S(r, "id"), "author", Author(r), "avatar", Avatar(J.S(r, "author.id"), J.S(r, "author.avatar")), "color", J.S(r, "author_color"),
                "text", Clip(text.Replace('\n', ' '), 160), "media", hasMedia, "self", J.S(r, "author.id") == me);
        }
        // Seen live (2026-12-13): Discord's local connection sends only message_reference, never the message itself,
        // so the panel finds the original among the messages it has (and says so when it is further back).
        var to = J.S(m, "message_reference.message_id");
        return to != "" && J.N(m, "type") == 19 ? J.O("id", to, "author", "", "text", "", "missing", true) : null;
    }

    // The reactions under a message: { emoji (the character, or a custom emoji's name), id (custom only), animated, count, me }.
    static object[] Reactions(object m)
    {
        return J.A(m, "reactions").Take(20).Select(r => (object)J.O("emoji", J.S(r, "emoji.name"), "id", J.S(r, "emoji.id"), "animated", J.B(r, "emoji.animated"),
            "count", J.N(r, "count") > 0 ? J.N(r, "count") : J.N(r, "count_details.normal") + J.N(r, "count_details.burst"), "me", J.B(r, "me") || J.B(r, "me_burst"))).ToArray();
    }

    // Link previews and bot cards: { color, provider, author, title, url, desc, fields, thumb, image, play, footer }.
    // GIFs and plain pictures are drawn as media instead (see Media).
    static List<object> Embeds(object m)
    {
        var list = new List<object>();
        foreach (var e in J.A(m, "embeds").Take(5))
        {
            var type = J.S(e, "type");
            if (type == "gifv" || type == "image") continue;
            Func<string, string> pic = (path) => J.S(e, path + ".proxy_url") != "" ? J.S(e, path + ".proxy_url") : J.S(e, path + ".url");
            var fields = J.A(e, "fields").Take(10).Select(f => (object)J.O("name", Clip(J.S(f, "name"), 256), "value", Clip(J.S(f, "value"), 600), "inline", J.B(f, "inline"))).ToArray();
            var item = J.O("color", Hex(J.N(e, "color")), "provider", Clip(J.S(e, "provider.name"), 80), "author", Clip(J.S(e, "author.name"), 120), "authorIcon", pic("author.icon"),
                "title", Clip(J.S(e, "title"), 256), "url", J.S(e, "url"), "desc", Clip(J.S(e, "description"), 1000), "fields", fields,
                "thumb", pic("thumbnail"), "tw", J.N(e, "thumbnail.width"), "th", J.N(e, "thumbnail.height"),
                "image", pic("image"), "iw", J.N(e, "image.width"), "ih", J.N(e, "image.height"),
                // A video from YouTube and the like plays only on its site: shown as a big picture with play.
                "play", type == "video" || J.Get(e, "video") != null, "footer", Clip(J.S(e, "footer.text"), 200));
            if (J.S(e, "title") == "" && J.S(e, "description") == "" && fields.Length == 0 && pic("thumbnail") == "" && pic("image") == "") continue;
            list.Add(item);
        }
        return list;
    }

    // Pictures, videos, GIFs, stickers and files in a message: { kind: image|video|gif|sticker|file, url, thumb, name, w, h, size, spoiler }.
    // A link that is only there to show its GIF or picture is left out of the text, as Discord does.
    static List<object> Media(object m, ref string text)
    {
        var list = new List<object>();
        Func<string, int, string> small = (url, width) => url == "" || !url.Contains("media.discordapp.net") ? url : url + (url.Contains("?") ? "&" : "?") + "width=" + width;
        foreach (var a in J.A(m, "attachments").Take(10))
        {
            var type = J.S(a, "content_type");
            var url = J.S(a, "url"); var proxy = J.S(a, "proxy_url") == "" ? url : J.S(a, "proxy_url");
            // Voice messages are audio with flag 8192.
            var kind = type.StartsWith("image/") ? "image" : type.StartsWith("video/") ? "video" : type.StartsWith("audio/") || ((long)J.N(a, "flags") & 8192) != 0 ? "audio" : "file";
            var spoiler = J.S(a, "filename").StartsWith("SPOILER_") || ((long)J.N(a, "flags") & 8) != 0;
            list.Add(J.O("kind", kind, "url", kind == "image" ? proxy : url, "thumb", kind == "image" ? small(proxy, 480) : kind == "video" ? small(proxy, 480) + (proxy.Contains("?") ? "&" : "?") + "format=webp" : "",
                "name", J.S(a, "filename"), "w", J.N(a, "width"), "h", J.N(a, "height"), "size", J.N(a, "size"), "spoiler", spoiler, "gif", type == "image/gif",
                "seconds", J.N(a, "duration_secs"), "voice", ((long)J.N(a, "flags") & 8192) != 0));
        }
        foreach (var e in J.A(m, "embeds").Take(5))
        {
            var type = J.S(e, "type");
            var thumb = J.S(e, "thumbnail.proxy_url") != "" ? J.S(e, "thumbnail.proxy_url") : J.S(e, "thumbnail.url");
            var image = J.S(e, "image.proxy_url") != "" ? J.S(e, "image.proxy_url") : J.S(e, "image.url");
            var video = J.S(e, "video.proxy_url") != "" ? J.S(e, "video.proxy_url") : J.S(e, "video.url");
            var link = J.S(e, "url");
            object item = null;
            if (type == "gifv" && video != "") item = J.O("kind", "gif", "url", video, "thumb", small(thumb, 480), "name", J.S(e, "provider.name"), "w", J.N(e, "video.width"), "h", J.N(e, "video.height"));
            else if (type == "image" && (thumb != "" || image != "")) item = J.O("kind", "image", "url", image != "" ? image : thumb, "thumb", small(image != "" ? image : thumb, 480), "name", "", "w", J.N(e, "thumbnail.width"), "h", J.N(e, "thumbnail.height"));
            if (item == null) continue;
            list.Add(item);
            if (link != "" && text.Trim() == link) text = "";
        }
        foreach (var s in J.A(m, "sticker_items"))
        {
            var format = (int)J.N(s, "format_type"); // 1 png, 2 animated png, 3 lottie (no picture), 4 gif
            if (format == 3) { if (text == "") text = "[sticker: " + J.S(s, "name") + "]"; continue; }
            var url = "https://media.discordapp.net/stickers/" + J.S(s, "id") + (format == 4 ? ".gif" : ".png") + "?size=160";
            list.Add(J.O("kind", "sticker", "url", url, "thumb", url, "name", J.S(s, "name"), "w", 160, "h", 160));
        }
        return list;
    }

    // ---------- Pictures from messages: /media/discord?u=... from Discord's own hosts only ----------

    // Attachments and stickers (media.discordapp.net), avatars and custom emoji (cdn.discordapp.com), and the copies
    // Discord makes of pictures from other sites for link previews and GIFs (images-ext-1/2.discordapp.net).
    static readonly string[] mediaHosts = { "cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net", "images-ext-2.discordapp.net" };
    static readonly Dictionary<string, Tuple<byte[], DateTime>> pictures = new Dictionary<string, Tuple<byte[], DateTime>>();
    static readonly SemaphoreSlim fetching = new SemaphoreSlim(4);
    static long pictureBytes;
    public static bool MediaHost(Uri u) { return SafeWeb.Listed(u, mediaHosts); }

    public static void Media(System.Net.HttpListenerContext c)
    {
        if (!SafeWeb.Cors(c)) return;
        Uri u;
        if (!Uri.TryCreate(c.Request.QueryString["u"] ?? "", UriKind.Absolute, out u) || !MediaHost(u)) { c.Response.StatusCode = 400; return; }
        // A full-size picture (the panel's lightbox) may be bigger than the small copies in the list.
        var full = c.Request.QueryString["full"] == "1";
        var url = u.AbsoluteUri;
        byte[] data = null;
        lock (pictures) { Tuple<byte[], DateTime> have; if (pictures.TryGetValue(url, out have) && DateTime.UtcNow - have.Item2 < TimeSpan.FromHours(6)) data = have.Item1; }
        if (data == null)
        {
            if (!fetching.Wait(15000)) { c.Response.StatusCode = 503; return; }
            try
            {
                int status;
                try { status = SafeWeb.Get(url, mediaHosts, (full ? 16 : 6) * 1024 * 1024, "image/*", out data); }
                catch (Exception) { c.Response.StatusCode = 404; return; } // never logged: the address names the channel and file
                if (status < 200 || status >= 300 || PictureType(data) == null) { c.Response.StatusCode = 404; return; }
                lock (pictures)
                {
                    Tuple<byte[], DateTime> old;
                    if (pictures.TryGetValue(url, out old)) pictureBytes -= old.Item1.Length;
                    pictures[url] = Tuple.Create(data, DateTime.UtcNow);
                    pictureBytes += data.Length;
                    // At most about 64 MB in memory (never on disk): the oldest go first.
                    if (pictureBytes > 64L * 1024 * 1024 || pictures.Count > 2000)
                        foreach (var k in pictures.OrderBy(x => x.Value.Item2).Take(pictures.Count / 3 + 1).Select(x => x.Key).ToList()) { pictureBytes -= pictures[k].Item1.Length; pictures.Remove(k); }
                }
            }
            finally { fetching.Release(); }
        }
        c.Response.ContentType = PictureType(data);
        c.Response.Headers["Cache-Control"] = "private, max-age=21600";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    // Pictures only, told by their first bytes (never what the server says they are).
    static string PictureType(byte[] d)
    {
        if (d == null || d.Length < 12) return null;
        if (d[0] == 0x89 && d[1] == 0x50 && d[2] == 0x4E && d[3] == 0x47) return "image/png";
        if (d[0] == 0xFF && d[1] == 0xD8) return "image/jpeg";
        if (d[0] == 0x47 && d[1] == 0x49 && d[2] == 0x46) return "image/gif";
        if (d[0] == 0x52 && d[1] == 0x49 && d[2] == 0x46 && d[3] == 0x46 && d[8] == 0x57 && d[9] == 0x45 && d[10] == 0x42 && d[11] == 0x50) return "image/webp";
        return null;
    }

    // Sites a link from a message opens on without asking first. Anything else, the panel asks before opening it.
    static readonly string[] knownSites = { "discord.com", "discord.gg", "discordapp.com", "discordapp.net", "youtube.com", "youtu.be", "twitch.tv", "kick.com",
        "tenor.com", "giphy.com", "github.com", "x.com", "twitter.com", "reddit.com", "wikipedia.org", "steampowered.com", "steamcommunity.com", "spotify.com", "imgur.com" };

    object Person(object v)
    {
        var user = J.S(v, "user.id");
        return J.O("id", user, "name", J.S(v, "nick") == "" ? (J.S(v, "user.global_name") == "" ? J.S(v, "user.username") : J.S(v, "user.global_name")) : J.S(v, "nick"),
            "avatar", Avatar(user, J.S(v, "user.avatar")), "volume", Math.Round(J.N(v, "volume")), "muted", J.B(v, "mute"), "speaking", speaking.ContainsKey(user), "self", user == me,
            "selfMute", J.B(v, "voice_state.self_mute"), "selfDeaf", J.B(v, "voice_state.self_deaf"), "serverMute", J.B(v, "voice_state.mute"), "serverDeaf", J.B(v, "voice_state.deaf"),
            "camera", J.B(v, "voice_state.self_video"), "live", J.B(v, "voice_state.self_stream"));
    }

    protected override object Read()
    {
        if (Store.Secret("discordToken") == "") return J.O("status", "setup", "hasApp", Id != "");
        if (!signedIn)
        {
            // Discord limits how often an app may reconnect.
            if (DateTime.Now < retryAt) return J.O("status", "closed", "problem", problem);
            retryAt = DateTime.Now.AddSeconds(DateTime.Now - droppedAt < TimeSpan.FromMinutes(2) ? 5 : 30); // soon after a drop, Discord is usually just restarting (an update, or a switch such as Phoenix)
            try { SignIn(); problem = ""; }
            catch (Exception e) { problem = e.Message; return J.O("status", "closed", "problem", problem); }
        }
        try { return Connected(); }
        catch (InvalidOperationException)
        {
            if (signedIn) throw;
            // Discord went away mid-read (it restarts for updates, or when switching to or from Phoenix): try again shortly.
            droppedAt = DateTime.Now;
            retryAt = DateTime.Now.AddSeconds(3);
            problem = "Discord restarted. Reconnecting…";
            Log.Write("discord: Discord closed the connection; reconnecting");
            return J.O("status", "closed", "problem", problem);
        }
    }

    object Connected()
    {
        if (voiceStale || voiceAge.ElapsedMilliseconds > (Shown ? 900 : 5000))
        {
            voiceStale = false; // first: a change that arrives while asking is asked about again
            try { voiceNow = Ask("GET_VOICE_SETTINGS", J.O()); selectedNow = Ask("GET_SELECTED_VOICE_CHANNEL", J.O()); }
            catch (Exception) { voiceStale = true; throw; }
            voiceAge.Restart();
        }
        object voice = voiceNow, c = selectedNow;
        var id = J.S(c, "id");
        if (id != watched)
        {
            speaking.Clear();
            foreach (var e in new[] { "SPEAKING_START", "SPEAKING_STOP" })
            {
                if (watched != "") try { Ask("UNSUBSCRIBE", J.O("channel_id", watched), e); } catch (InvalidOperationException) { }
                if (id != "") Ask("SUBSCRIBE", J.O("channel_id", id), e);
            }
            // Joins, leaves, mutes and volume changes in the channel; optional, as older Discord builds may refuse some.
            foreach (var e in new[] { "VOICE_STATE_CREATE", "VOICE_STATE_UPDATE", "VOICE_STATE_DELETE" })
            {
                if (watched != "") try { Ask("UNSUBSCRIBE", J.O("channel_id", watched), e); } catch (Exception) { }
                if (id != "") try { Ask("SUBSCRIBE", J.O("channel_id", id), e); } catch (Exception) { }
            }
            // Leaving a DM call dropped the subscriptions Watch keeps for that DM, so let it add them back.
            var left = watched;
            if (left != "") lock (live) subscribed.RemoveWhere(k => k.StartsWith("VOICE_STATE_") && k.EndsWith("|" + left));
            watched = id;
            if (id == "") { video = false; share = false; }
            if (left != "") Watch();
            callDirty = true;
        }
        FindDms();
        FindPeople();
        FindCalls(id);
        FindJoins(id);
        var users = J.A(c, "voice_states").Select(Person).ToArray();
        KeepLog(id, users);
        // Your own camera and screen share, from your voice state where Discord gives it.
        var mine = J.A(c, "voice_states").FirstOrDefault(v => J.S(v, "user.id") == me);
        if (mine != null && J.Get(mine, "voice_state.self_video") != null) video = J.B(mine, "voice_state.self_video");
        if (mine != null && J.Get(mine, "voice_state.self_stream") != null) share = J.B(mine, "voice_state.self_stream");

        object[] chats;
        lock (live) chats = open.Select(t => (object)J.O("id", t.Id, "name", J.S(t.Info, "name"), "guild", J.S(t.Info, "guild_id"), "messages", t.Messages.ToArray())).ToArray();
        Func<string, object> device = (side) => J.O("volume", Math.Round(J.N(voice, side + ".volume")), "device", J.S(voice, side + ".device_id"),
            "devices", J.A(voice, side + ".available_devices").Select(d => J.O("id", J.S(d, "id"), "name", J.S(d, "name"))).ToArray());
        return J.O("status", "connected", "me", me, "mute", J.B(voice, "mute"), "deaf", J.B(voice, "deaf"), "ptt", J.S(voice, "mode.type") == "PUSH_TO_TALK",
            "input", device("input"), "output", device("output"), "dms", RecentDms(20), "calls", calls,
            "video", video, "share", share, "sharing", share ? shareName : "", "premium", premium > 0,
            "can", J.O("notes", Has("rpc.notifications.read"), "chat", Has("messages.read"), "video", Has("rpc.video.write"), "share", Has("rpc.screenshare.write")),
            "channel", id == "" ? null : J.O("id", id, "name", J.S(c, "name"), "guild", J.S(c, "guild_id")), "users", users,
            "joins", Locked(() => joins.ToArray()), "hits", Locked(() => hits.ToArray()), "log", keepLog && id != "" ? J.O("since", logSince, "list", log.ToArray()) : null,
            "game", id == "" || share ? null : Game(),
            // How Discord cleans up your microphone; left out where this Discord does not say.
            "voice", J.O("noise", J.Get(voice, "noise_suppression"), "echo", J.Get(voice, "echo_cancellation"), "gain", J.Get(voice, "automatic_gain_control")),
            "notes", Locked(() => notes.ToArray()), "chat", chats.FirstOrDefault(), "chats", chats.Skip(1).ToArray(), "unread", Locked(() => new Dictionary<string, object>(unread.ToDictionary(k => k.Key, k => (object)k.Value))));
    }

    // The full-screen game last in front, for the "Share <game>" button, while its window is still open. Only the window in
    // front is looked at (its title and process number): the game itself is never opened or read.
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
    IntPtr gameWindow; int gamePid; string gameName = "";
    object Game()
    {
        if (GameGuard.InFront())
        {
            var program = GameGuard.GameInFront(); // looked at again now, as the answer above may be a second old
            var w = GetForegroundWindow();
            int pid;
            if (program != null && w != gameWindow && GetWindowThreadProcessId(w, out pid) != 0)
            {
                var title = new StringBuilder(200);
                GetWindowText(w, title, title.Capacity);
                gameWindow = w; gamePid = pid; gameName = title.ToString().Trim() == "" ? program : title.ToString().Trim();
            }
        }
        if (gameWindow == IntPtr.Zero || !IsWindow(gameWindow)) { gameWindow = IntPtr.Zero; return null; }
        return J.O("pid", gamePid, "name", gameName);
    }

    // Folders the game shops install into: windows from there are listed as games when choosing what to share.
    static readonly string[] gameFolders = { "\\steamapps\\common\\", "\\XboxGames\\", "\\Epic Games\\", "\\Riot Games\\", "\\EA Games\\", "\\GOG Galaxy\\Games\\", "\\Ubisoft Game Launcher\\games\\" };

    T Locked<T>(Func<T> f) { lock (live) return f(); }

    // Channels that sent a notification: those outside any server are DMs or group chats, added to the list.
    void FindDms()
    {
        var added = false;
        foreach (var from in dmCheck.Keys.ToArray())
        {
            object note;
            if (!dmCheck.TryRemove(from, out note)) continue;
            try
            {
                var info = Ask("GET_CHANNEL", J.O("channel_id", from));
                if (J.S(info, "guild_id") != "") { lock (live) notDm.Add(from); continue; }
                var group = J.N(info, "type") == 3;
                // A one-to-one DM has no name of its own: it is named after the person, as the notification is.
                var name = J.S(info, "name") != "" ? J.S(info, "name") : J.S(note, "title");
                lock (live) dms[from] = J.O("id", from, "name", name, "icon", group ? "" : J.S(note, "icon_url"), "group", group, "at", Now());
                added = true;
            }
            catch (Exception e) { Log.Write("discord: could not look up a DM: " + e.Message); }
        }
        if (added) { SaveDms(); Watch(); callDirty = true; }
    }

    // Who is in voice in each recent DM: someone there while you are not means a call you can join.
    // Checked when a join or leave is reported, and now and then in case one was missed.
    void FindCalls(string current)
    {
        if (!callDirty && DateTime.Now - callCheckedAt < TimeSpan.FromSeconds(60)) return;
        if (DateTime.Now - callCheckedAt < TimeSpan.FromSeconds(2)) return; // a burst of events: once is enough
        callDirty = false;
        callCheckedAt = DateTime.Now;
        var found = new List<object>();
        foreach (var d in RecentDms(10))
        {
            var id = J.S(d, "id");
            if (id == current) continue;
            try
            {
                var people = J.A(Ask("GET_CHANNEL", J.O("channel_id", id)), "voice_states").Where(v => J.S(v, "user.id") != me).Select(Person).ToArray();
                if (people.Length > 0) found.Add(J.O("channel", id, "name", J.S(d, "name"), "icon", J.S(d, "icon"), "group", J.B(d, "group"), "people", people));
            }
            catch (Exception e) { Log.Write("discord: could not check a DM for a call: " + e.Message); }
        }
        calls = found.ToArray();
    }

    // Someone joining an empty voice channel you asked about. Told at most once in half an hour for each channel, and never
    // while you are in it. The channel is looked up, as the event does not surely say which one it was.
    void FindJoins(string current)
    {
        if (!joinDirty) return;
        string[] ids;
        lock (live) ids = watchVoice.Keys.ToArray();
        if (ids.Length == 0) { joinDirty = false; return; }
        if (DateTime.Now - joinCheckedAt < TimeSpan.FromSeconds(2)) return; // a burst of events: once is enough
        joinDirty = false;
        joinCheckedAt = DateTime.Now;
        foreach (var id in ids)
        {
            try
            {
                var info = Ask("GET_CHANNEL", J.O("channel_id", id));
                var here = J.A(info, "voice_states").Where(v => J.S(v, "user.id") != me).Select(Person).ToArray();
                lock (live)
                {
                    HashSet<string> had;
                    if (!watchVoice.TryGetValue(id, out had)) continue;
                    watchVoice[id] = new HashSet<string>(here.Select(x => J.S(x, "id")));
                    if (had == null || had.Count > 0 || here.Length == 0 || id == current) continue;
                    DateTime told;
                    if (joinTold.TryGetValue(id, out told) && DateTime.Now - told < TimeSpan.FromMinutes(30)) continue;
                    joinTold[id] = DateTime.Now;
                    joins.Add(J.O("at", Now(), "channel", id, "name", J.S(info, "name"), "people", here));
                    if (joins.Count > 5) joins.RemoveAt(0);
                }
            }
            catch (Exception e) { Log.Write("discord: could not check a voice channel: " + e.Message); }
        }
    }

    // A new message in a pinned chat nobody is looking at: does it have one of the words? Whole words only, one pop-up a
    // minute for each chat. (Called from the reader thread, holding "live".)
    void Look(string channel, object message)
    {
        if (words.Length == 0) return;
        var text = J.S(message, "content");
        var word = Said(words, text);
        DateTime told;
        if (word == null || wordTold.TryGetValue(channel, out told) && DateTime.Now - told < TimeSpan.FromMinutes(1)) return;
        wordTold[channel] = DateTime.Now;
        hits.Add(J.O("at", Now(), "channel", channel, "word", word, "author", Author(message), "icon", Avatar(J.S(message, "author.id"), J.S(message, "author.avatar")), "text", Clip(text.Replace('\n', ' '), 200)));
        if (hits.Count > 5) hits.RemoveAt(0);
    }

    // The first of the words the text has as a whole word (or phrase), or null.
    internal static string Said(string[] words, string text)
    {
        return words.FirstOrDefault(w => System.Text.RegularExpressions.Regex.IsMatch(text, @"(?<!\w)" + System.Text.RegularExpressions.Regex.Escape(w) + @"(?!\w)", System.Text.RegularExpressions.RegexOptions.IgnoreCase));
    }

    void KeepLog(string channel, object[] users)
    {
        if (!keepLog) { logOf = ""; return; }
        if (channel == "") { logOf = "none"; return; }
        var here = new Dictionary<string, string>();
        foreach (var u in users) if (J.S(u, "id") != me) here[J.S(u, "id")] = J.S(u, "name");
        if (channel != logOf)
        {
            // Only a join seen here has a known start: at first look you may have been in the call for an hour.
            logSince = logOf == "" ? 0 : Now();
            logOf = channel;
            log.Clear();
        }
        else
        {
            foreach (var p in here.Where(p => !logHere.ContainsKey(p.Key))) log.Add(J.O("at", Now(), "name", p.Value, "joined", true));
            foreach (var p in logHere.Where(p => !here.ContainsKey(p.Key))) log.Add(J.O("at", Now(), "name", p.Value, "joined", false));
            while (log.Count > 40) log.RemoveAt(0);
        }
        logHere = here;
    }

    // A server's channels, voice then text, each in Discord's order. Discord does not share categories here.
    object[] Channels(string guild)
    {
        lock (channelCache)
        {
            Tuple<DateTime, object[]> hit;
            if (channelCache.TryGetValue(guild, out hit) && DateTime.Now - hit.Item1 < TimeSpan.FromMinutes(5)) return hit.Item2;
        }
        var list = J.A(Ask("GET_CHANNELS", J.O("guild_id", guild)), "channels")
            .Where(ch => new[] { 0.0, 2, 5, 13 }.Contains(J.N(ch, "type"))).ToArray();
        // Only a single channel's details carry its position, so ask for them side by side.
        var position = new ConcurrentDictionary<string, double>();
        Parallel.ForEach(list, new ParallelOptions { MaxDegreeOfParallelism = 8 }, ch =>
        {
            try { position[J.S(ch, "id")] = J.N(Ask("GET_CHANNEL", J.O("channel_id", J.S(ch, "id"))), "position"); } catch (Exception) { }
        });
        var result = list.Select(ch =>
        {
            double at;
            var type = J.N(ch, "type");
            return J.O("id", J.S(ch, "id"), "name", J.S(ch, "name"), "voice", type == 2 || type == 13, "position", position.TryGetValue(J.S(ch, "id"), out at) ? at : 9999);
        }).OrderBy(ch => (bool)ch["voice"] ? 0 : 1).ThenBy(ch => (double)ch["position"]).ToArray<object>();
        lock (channelCache) channelCache[guild] = Tuple.Create(DateTime.Now, result);
        return result;
    }

    void OpenChat(string channel)
    {
        object info = null;
        var messages = new List<Dictionary<string, object>>();
        if (channel != "")
        {
            info = Ask("GET_CHANNEL", J.O("channel_id", channel));
            messages = J.A(info, "messages").Select(Message).OrderBy(m => (string)m["at"]).ToList();
            if (messages.Count > 60) messages = messages.Skip(messages.Count - 60).ToList();
        }
        lock (live)
        {
            open.RemoveAll(t => t.Id == channel);
            if (channel == "") open.Clear(); else open.Insert(0, new Talk { Id = channel, Info = info, Messages = messages });
            // The oldest one nobody is looking at goes first.
            while (open.Count > 4) open.Remove(open.Skip(1).LastOrDefault(t => !Looked(t.Id)) ?? open[4]);
            Looks("opened", new object[] { channel }, openLapse);
            unread.Remove(channel);
        }
        Watch();
    }

    // Questions that change nothing here, so nothing is read again after them.
    public override bool OnlyAsks(string action) { return new[] { "servers", "channels", "peek", "windows", "sounds", "browse" }.Contains(action); }

    public override object Do(string action, object a)
    {
        try { return Act(action, a); }
        finally { if (!OnlyAsks(action)) voiceStale = true; }
    }

    object Act(string action, object a)
    {
        if (action == "connect")
        {
            if (J.S(a, "id") != "") Store.SetSecret("discordId", J.S(a, "id").Trim());
            if (J.S(a, "secret") != "") Store.SetSecret("discordSecret", J.S(a, "secret").Trim());
            if (Id == "" || Store.Secret("discordSecret") == "") throw new ArgumentException("Enter the application ID and client secret first.");
            lock (gate)
            {
                if (pipe != null) Close(pipe);
                problem = "";
                Open();
                string code;
                try { code = J.S(Ask("AUTHORIZE", J.O("client_id", Id, "scopes", scopes), null, 120000), "code"); }
                catch (InvalidOperationException e)
                {
                    // An app Discord has not allowed the extra permissions for still gets voice control.
                    if (pipe == null || !e.Message.ToLowerInvariant().Contains("scope")) throw;
                    Log.Write("discord: extra permissions refused (" + e.Message + "), asking for voice only");
                    code = J.S(Ask("AUTHORIZE", J.O("client_id", Id, "scopes", basic), null, 120000), "code");
                }
                Exchange("grant_type=authorization_code&code=" + Uri.EscapeDataString(code) + "&redirect_uri=" + Uri.EscapeDataString("http://localhost"));
                Authenticate();
                signedIn = true;
                Follow();
            }
            return null;
        }
        // A picture, video or link from a message, in the PC's browser (needs no Discord connection).
        // Sites not on the known list open only once the panel has asked ("ask": the panel shows the address first).
        if (action == "browse")
        {
            Uri web;
            if (!Uri.TryCreate(J.S(a, "url"), UriKind.Absolute, out web) || (web.Scheme != "https" && web.Scheme != "http") || web.UserInfo != "") throw new ArgumentException("Not a web address.");
            if (!J.B(a, "confirmed") && !(web.Scheme == "https" && SafeWeb.Listed(web, knownSites))) return "ask";
            Process.Start(new ProcessStartInfo(web.AbsoluteUri) { UseShellExecute = true });
            return null;
        }
        SignIn();
        switch (action)
        {
            case "mute": Ask("SET_VOICE_SETTINGS", J.O("mute", J.B(a, "value"))); return null;
            case "deafen": Ask("SET_VOICE_SETTINGS", J.O("deaf", J.B(a, "value"))); return null;
            case "mode": Ask("SET_VOICE_SETTINGS", J.O("mode", J.O("type", J.B(a, "ptt") ? "PUSH_TO_TALK" : "VOICE_ACTIVITY"))); return null;
            // Your own microphone (0 to 100) and speaker (0 to 200) levels, and which devices Discord uses.
            case "inputVolume": Ask("SET_VOICE_SETTINGS", J.O("input", J.O("volume", Math.Max(0, Math.Min(100, J.N(a, "value")))))); return null;
            case "outputVolume": Ask("SET_VOICE_SETTINGS", J.O("output", J.O("volume", Math.Max(0, Math.Min(200, J.N(a, "value")))))); return null;
            case "inputDevice": Ask("SET_VOICE_SETTINGS", J.O("input", J.O("device_id", J.S(a, "id")))); return null;
            case "outputDevice": Ask("SET_VOICE_SETTINGS", J.O("output", J.O("device_id", J.S(a, "id")))); return null;
            // Noise suppression, echo cancellation and automatic gain.
            case "noise": Ask("SET_VOICE_SETTINGS", J.O("noise_suppression", J.B(a, "value"))); return null;
            case "echo": Ask("SET_VOICE_SETTINGS", J.O("echo_cancellation", J.B(a, "value"))); return null;
            case "gain": Ask("SET_VOICE_SETTINGS", J.O("automatic_gain_control", J.B(a, "value"))); return null;
            case "forgetDm":
                lock (live) { dms.Remove(J.S(a, "channel")); notDm.Remove(J.S(a, "channel")); }
                SaveDms(); Watch(); return null;
            case "video":
                if (!Has("rpc.video.write")) throw new InvalidOperationException("Reconnect Discord in the editor (Connections) to allow camera control.");
                // Discord reports the new state (VIDEO_STATE_UPDATE) before it answers, so only guess without that report.
                var was = video;
                Ask("TOGGLE_VIDEO", J.O());
                if (!Has("rpc.video.read")) video = !was;
                return null;
            case "share":
                if (!Has("rpc.screenshare.write")) throw new InvalidOperationException("Reconnect Discord in the editor (Connections) to allow screen share control.");
                // Sharing: the same command stops it.
                if (share) { Ask("TOGGLE_SCREENSHARE", J.O()); share = false; return null; }
                // Given a process, Discord goes live with it only when it is a game it recognises; for anything
                // else it quietly does nothing. So wait to see the share start, and otherwise open Discord's own
                // picker and bring Discord forward, since the picker shows inside its window (often hidden in the tray).
                var pid = (int)J.N(a, "pid");
                if (pid > 0)
                {
                    Restore(pid); // Discord's picker leaves out minimised windows
                    Ask("TOGGLE_SCREENSHARE", J.O("pid", pid));
                    for (int i = 0; i < 16 && !share; i++) Thread.Sleep(250);
                    if (share) return null;
                }
                Ask("TOGGLE_SCREENSHARE", J.O());
                ShowDiscord();
                return pid > 0 ? "picker" : null;
            // Apps with a window open, to choose what to share from the panel.
            case "windows":
                var skip = new[] { "discord", "xeneon control center", "tiledock", "icue", "textinputhost", "applicationframehost", "systemsettings", "nvidia overlay", "steelseriesgg" };
                return Process.GetProcesses().Where(p => { try { return p.MainWindowHandle != IntPtr.Zero && p.MainWindowTitle != "" && !skip.Contains(p.ProcessName.ToLowerInvariant()); } catch (Exception) { return false; } })
                    .Select(p =>
                    {
                        string app = p.ProcessName;
                        bool game = p.Id == gamePid;
                        try { var info = p.MainModule.FileVersionInfo; if (gameFolders.Any(f => info.FileName.IndexOf(f, StringComparison.OrdinalIgnoreCase) >= 0)) game = true; if (!string.IsNullOrWhiteSpace(info.FileDescription)) app = info.FileDescription; } catch (Exception) { }
                        return J.O("pid", p.Id, "app", app, "title", p.MainWindowTitle, "game", game);
                    }).OrderBy(w => (string)w["app"]).ToArray<object>();
            case "userVolume": Ask("SET_USER_VOICE_SETTINGS", J.O("user_id", J.S(a, "user"), "volume", (int)Math.Max(0, Math.Min(200, J.N(a, "value"))))); return null;
            case "userMute": Ask("SET_USER_VOICE_SETTINGS", J.O("user_id", J.S(a, "user"), "mute", J.B(a, "value"))); return null;
            case "userReset": Ask("SET_USER_VOICE_SETTINGS", J.O("user_id", J.S(a, "user"), "volume", 100, "mute", false)); return null;
            case "servers":
                return J.A(Ask("GET_GUILDS", J.O()), "guilds").Select(g => J.O("id", J.S(g, "id"), "name", J.S(g, "name"), "icon", J.S(g, "icon_url"))).ToArray();
            case "channels": return Channels(J.S(a, "server"));
            // Who is in a voice channel you are not in.
            case "peek":
                return J.A(Ask("GET_CHANNEL", J.O("channel_id", J.S(a, "channel"))), "voice_states").Select(Person).ToArray();
            case "join": Ask("SELECT_VOICE_CHANNEL", J.O("channel_id", J.S(a, "channel"), "force", true), null, 15000); return null;
            case "leave": Ask("SELECT_VOICE_CHANNEL", J.O("channel_id", null, "force", true)); return null;
            case "chat":
                if (!Has("messages.read")) throw new InvalidOperationException("Reconnect Discord in the editor (Connections) to allow reading chat.");
                OpenChat(J.S(a, "channel")); return null;
            case "pins":
                lock (live)
                {
                    pinned = new HashSet<string>(J.A(a, "channels").Select(x => Convert.ToString(x)));
                    // The chats on screen: those are read as they come in, and any other but the last one opened is let go.
                    if (J.Get(a, "looking") is object[])
                    {
                        looking.Remove("opened");
                        Looks("panel", J.A(a, "looking"), lookLapse);
                        var last = open.FirstOrDefault();
                        open.RemoveAll(t => t != last && !Looked(t.Id));
                    }
                    // What a switch on a tile asks for besides; a screen that names none of them wants none.
                    var watch = J.A(a, "voice").Select(x => Convert.ToString(x)).Distinct().Take(MostWatched).ToArray();
                    foreach (var k in watchVoice.Keys.Except(watch).ToArray()) watchVoice.Remove(k);
                    foreach (var k in watch.Where(k => !watchVoice.ContainsKey(k))) { watchVoice[k] = null; joinDirty = true; }
                    words = J.A(a, "words").Select(x => Convert.ToString(x).Trim()).Where(x => x.Length > 1).Take(10).ToArray();
                    keepLog = J.B(a, "log");
                    foreach (var k in unread.Keys.Where(k => !pinned.Contains(k) || Looked(k)).ToArray()) unread.Remove(k);
                }
                Watch(); return null;
            // The same from a pop-out or the editor, which say nothing about pins.
            case "looking":
                lock (live)
                {
                    looking.Remove("opened");
                    Looks(J.S(a, "screen"), J.A(a, "looking"), lookLapse);
                    foreach (var k in looking.Where(l => l.Value.Item1 < DateTime.UtcNow).Select(l => l.Key).ToArray()) looking.Remove(k);
                    foreach (var k in unread.Keys.Where(Looked).ToArray()) unread.Remove(k);
                }
                return null;
            case "seen": lock (live) unread.Remove(J.S(a, "channel")); return null;
            // Shows a conversation in the Discord app itself.
            case "open":
                var channel = J.S(a, "channel");
                var guild = J.S(a, "guild");
                if (guild == "") guild = J.S(Ask("GET_CHANNEL", J.O("channel_id", channel)), "guild_id");
                Process.Start("discord://-/channels/" + (guild == "" ? "@me" : guild) + "/" + channel);
                return null;
            case "sounds":
                return (Ask("GET_SOUNDBOARD_SOUNDS", J.O()) as object[] ?? new object[0]).Where(s => J.B(s, "available")).Select(s => J.O("id", J.S(s, "sound_id"), "guild", J.S(s, "guild_id"), "name", J.S(s, "name"), "emoji", J.S(s, "emoji_name"))).ToArray();
            case "play":
                Ask("PLAY_SOUNDBOARD_SOUND", J.O("guild_id", J.S(a, "guild"), "sound_id", J.S(a, "sound"))); return null;
        }
        return base.Do(action, a);
    }
}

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
    DateTime retryAt;
    string problem = "", watched = "", me = "";
    string[] granted = new string[0];
    int premium;
    volatile bool video, share;
    string shareName = "";

    // Notifications as they arrive, newest last; each has a number so the panel shows it once.
    readonly List<object> notes = new List<object>();
    long noteCount;
    // The conversation open on the panel, and how many new messages each pinned conversation has.
    string chatId = "";
    object chatInfo;
    readonly List<Dictionary<string, object>> chat = new List<Dictionary<string, object>>();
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

    public DiscordService() : base("discord", 1000)
    {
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
        if (pipe == p) { pipe = null; signedIn = false; watched = ""; speaking.Clear(); lock (live) subscribed.Clear(); }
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
            case "VIDEO_STATE_UPDATE": video = J.B(data, "active"); break;
            case "SCREENSHARE_STATE_UPDATE": share = J.B(data, "active"); shareName = ShareName(data); break;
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
                    if (J.Get(data, "message") == null) Log.Write("discord: a notification without a message (a call?): " + J.S(data, "title") + " / " + J.S(data, "body"));
                }
                break;
            case "MESSAGE_CREATE":
            case "MESSAGE_UPDATE":
            case "MESSAGE_DELETE":
                var channel = J.S(data, "channel_id");
                var message = J.Get(data, "message");
                lock (live)
                {
                    if (e == "MESSAGE_CREATE" && pinned.Contains(channel) && channel != chatId && J.S(message, "author.id") != me)
                    {
                        int n;
                        unread.TryGetValue(channel, out n);
                        unread[channel] = n + 1;
                    }
                    if (channel == chatId)
                    {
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
                callDirty = true;
                break;
            // Anything else in voice (joins, leaves, mutes, volume, which channel you are in) needs a fresh read.
            default:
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
            var update = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Discord", "Update.exe");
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
            Follow();
        }
    }

    // Events that are not tied to one channel. Each is optional: Discord refuses those you have not allowed.
    void Follow()
    {
        var list = new List<string> { "VOICE_SETTINGS_UPDATE", "VOICE_CHANNEL_SELECT", "VOICE_CONNECTION_STATUS" };
        if (Has("rpc.notifications.read")) list.Add("NOTIFICATION_CREATE");
        if (Has("rpc.video.read")) list.Add("VIDEO_STATE_UPDATE");
        if (Has("rpc.screenshare.read")) list.Add("SCREENSHARE_STATE_UPDATE");
        foreach (var e in list)
            try { Ask("SUBSCRIBE", J.O(), e); } catch (Exception ex) { Log.Write("discord " + e + ": " + ex.Message); }
        Watch();
    }

    // Keeps message events on for the open conversation and the pinned ones, and off for the rest.
    void Watch()
    {
        if (!Has("messages.read")) return;
        HashSet<string> want;
        lock (live)
        {
            want = new HashSet<string>(pinned.Select(c => "MESSAGE_CREATE|" + c));
            if (chatId != "") foreach (var e in new[] { "MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE" }) want.Add(e + "|" + chatId);
        }
        // Joins and leaves in recent DMs, to notice a call ringing.
        foreach (var d in RecentDms(10)) foreach (var e in new[] { "VOICE_STATE_CREATE", "VOICE_STATE_DELETE" }) want.Add(e + "|" + J.S(d, "id"));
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

    Dictionary<string, object> Message(object m)
    {
        var text = J.S(m, "content");
        var media = Media(m, ref text);
        if (text == "" && media.Count == 0)
            text = J.A(m, "attachments").Length > 0 ? "[attachment]" : J.A(m, "embeds").Length > 0 ? "[embed]" : "";
        return J.O("id", J.S(m, "id"), "author", Author(m), "avatar", Avatar(J.S(m, "author.id"), J.S(m, "author.avatar")), "color", J.S(m, "author_color"),
            "text", text, "at", J.S(m, "timestamp"), "self", J.S(m, "author.id") == me, "media", media.ToArray());
    }

    // Pictures, videos, GIFs and stickers in a message: { kind: image|video|gif|link|file, url, thumb, name, w, h }.
    // A link that is only there to show its GIF or picture is left out of the text, as Discord does.
    static List<object> Media(object m, ref string text)
    {
        var list = new List<object>();
        Func<string, int, string> small = (url, width) => url == "" || !url.Contains("media.discordapp.net") ? url : url + (url.Contains("?") ? "&" : "?") + "width=" + width;
        foreach (var a in J.A(m, "attachments"))
        {
            var type = J.S(a, "content_type");
            var url = J.S(a, "url"); var proxy = J.S(a, "proxy_url") == "" ? url : J.S(a, "proxy_url");
            var kind = type.StartsWith("image/") ? "image" : type.StartsWith("video/") ? "video" : "file";
            list.Add(J.O("kind", kind, "url", kind == "image" ? proxy : url, "thumb", kind == "image" ? small(proxy, 480) : kind == "video" ? small(proxy, 480) + (proxy.Contains("?") ? "&" : "?") + "format=webp" : "",
                "name", J.S(a, "filename"), "w", J.N(a, "width"), "h", J.N(a, "height")));
        }
        foreach (var e in J.A(m, "embeds"))
        {
            var type = J.S(e, "type");
            var thumb = J.S(e, "thumbnail.proxy_url") != "" ? J.S(e, "thumbnail.proxy_url") : J.S(e, "thumbnail.url");
            var image = J.S(e, "image.proxy_url") != "" ? J.S(e, "image.proxy_url") : J.S(e, "image.url");
            var video = J.S(e, "video.proxy_url") != "" ? J.S(e, "video.proxy_url") : J.S(e, "video.url");
            var link = J.S(e, "url");
            object item = null;
            if (type == "gifv" && video != "") item = J.O("kind", "gif", "url", video, "thumb", small(thumb, 480), "name", J.S(e, "provider.name"), "w", J.N(e, "video.width"), "h", J.N(e, "video.height"));
            else if (type == "image" && (thumb != "" || image != "")) item = J.O("kind", "image", "url", image != "" ? image : thumb, "thumb", small(image != "" ? image : thumb, 480), "name", "", "w", J.N(e, "thumbnail.width"), "h", J.N(e, "thumbnail.height"));
            else if (type == "video" && thumb != "")
                // Most are YouTube and the like: Discord gives a picture, and the video only plays on their site.
                item = J.O("kind", "link", "url", link, "thumb", small(thumb, 480), "name", J.S(e, "title"), "w", J.N(e, "thumbnail.width"), "h", J.N(e, "thumbnail.height"));
            else if (image != "") item = J.O("kind", "image", "url", image, "thumb", small(image, 480), "name", J.S(e, "title"), "w", J.N(e, "image.width"), "h", J.N(e, "image.height"));
            if (item == null) continue;
            list.Add(item);
            if ((type == "gifv" || type == "image") && link != "" && text.Trim() == link) text = "";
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
            retryAt = DateTime.Now.AddSeconds(30);
            try { SignIn(); problem = ""; }
            catch (Exception e) { problem = e.Message; return J.O("status", "closed", "problem", problem); }
        }

        var voice = Ask("GET_VOICE_SETTINGS", J.O());
        var c = Ask("GET_SELECTED_VOICE_CHANNEL", J.O());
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
        FindCalls(id);
        var users = J.A(c, "voice_states").Select(Person).ToArray();
        // Your own camera and screen share, from your voice state where Discord gives it.
        var mine = J.A(c, "voice_states").FirstOrDefault(v => J.S(v, "user.id") == me);
        if (mine != null && J.Get(mine, "voice_state.self_video") != null) video = J.B(mine, "voice_state.self_video");
        if (mine != null && J.Get(mine, "voice_state.self_stream") != null) share = J.B(mine, "voice_state.self_stream");

        object chatNow;
        lock (live) chatNow = chatId == "" ? null : J.O("id", chatId, "name", J.S(chatInfo, "name"), "guild", J.S(chatInfo, "guild_id"), "messages", chat.ToArray());
        Func<string, object> device = (side) => J.O("volume", Math.Round(J.N(voice, side + ".volume")), "device", J.S(voice, side + ".device_id"),
            "devices", J.A(voice, side + ".available_devices").Select(d => J.O("id", J.S(d, "id"), "name", J.S(d, "name"))).ToArray());
        return J.O("status", "connected", "me", me, "mute", J.B(voice, "mute"), "deaf", J.B(voice, "deaf"), "ptt", J.S(voice, "mode.type") == "PUSH_TO_TALK",
            "input", device("input"), "output", device("output"), "dms", RecentDms(20), "calls", calls,
            "video", video, "share", share, "sharing", share ? shareName : "", "premium", premium > 0,
            "can", J.O("notes", Has("rpc.notifications.read"), "chat", Has("messages.read"), "video", Has("rpc.video.write"), "share", Has("rpc.screenshare.write")),
            "channel", id == "" ? null : J.O("id", id, "name", J.S(c, "name"), "guild", J.S(c, "guild_id")), "users", users,
            "notes", Locked(() => notes.ToArray()), "chat", chatNow, "unread", Locked(() => new Dictionary<string, object>(unread.ToDictionary(k => k.Key, k => (object)k.Value))));
    }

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
            chatId = channel;
            chatInfo = info;
            chat.Clear();
            chat.AddRange(messages);
            unread.Remove(channel);
        }
        Watch();
    }

    public override object Do(string action, object a)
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
                var skip = new[] { "discord", "xeneon control center", "icue", "textinputhost", "applicationframehost", "systemsettings", "nvidia overlay", "steelseriesgg" };
                return Process.GetProcesses().Where(p => { try { return p.MainWindowHandle != IntPtr.Zero && p.MainWindowTitle != "" && !skip.Contains(p.ProcessName.ToLowerInvariant()); } catch (Exception) { return false; } })
                    .Select(p =>
                    {
                        string app = p.ProcessName;
                        try { var info = p.MainModule.FileVersionInfo; if (!string.IsNullOrWhiteSpace(info.FileDescription)) app = info.FileDescription; } catch (Exception) { }
                        return J.O("pid", p.Id, "app", app, "title", p.MainWindowTitle);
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
                    foreach (var k in unread.Keys.Where(k => !pinned.Contains(k)).ToArray()) unread.Remove(k);
                }
                Watch(); return null;
            case "seen": lock (live) unread.Remove(J.S(a, "channel")); return null;
            // Shows a conversation in the Discord app itself.
            case "open":
                var channel = J.S(a, "channel");
                var guild = J.S(a, "guild");
                if (guild == "") guild = J.S(Ask("GET_CHANNEL", J.O("channel_id", channel)), "guild_id");
                Process.Start("discord://-/channels/" + (guild == "" ? "@me" : guild) + "/" + channel);
                return null;
            // A picture, video or link from a message, in the PC's browser.
            case "browse":
                Uri web;
                if (!Uri.TryCreate(J.S(a, "url"), UriKind.Absolute, out web) || (web.Scheme != "https" && web.Scheme != "http")) throw new ArgumentException("Not a web address.");
                Process.Start(new ProcessStartInfo(web.AbsoluteUri) { UseShellExecute = true });
                return null;
            case "sounds":
                return (Ask("GET_SOUNDBOARD_SOUNDS", J.O()) as object[] ?? new object[0]).Where(s => J.B(s, "available")).Select(s => J.O("id", J.S(s, "sound_id"), "guild", J.S(s, "guild_id"), "name", J.S(s, "name"), "emoji", J.S(s, "emoji_name"))).ToArray();
            case "play":
                Ask("PLAY_SOUNDBOARD_SOUND", J.O("guild_id", J.S(a, "guild"), "sound_id", J.S(a, "sound"))); return null;
        }
        return base.Do(action, a);
    }
}

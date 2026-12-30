using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

// ---------- WhatsApp: unread messages from the WhatsApp desktop app's Windows notifications ----------
// WhatsApp has no API for personal accounts, but its desktop app shows a Windows notification for each message:
// the first line is the chat (or sender), the rest is the preview. Windows keeps them in the notification list until
// they are read or dismissed, so what is in that list is what is unread. Checked with WhatsApp 2.2647 from the Store.
// Message text stays in memory for the panel only: it is never written to the log or to a file.
//
// Opening and replying, all on a tap on the panel:
// - A chat linked to its phone number (tile settings; the numbers are kept encrypted with the sign-ins, never logged)
//   opens straight away with whatsapp://send?phone=<number>, and a reply opens it with the reply written (&text=).
//   Sending stays with the person unless "Send for me" is on: then Send is pressed through UI Automation
//   (WhatsAppUi.cs), only once the open chat's name and its text both match exactly.
// - A chat that is not linked can be found by name (opt-in, WhatsApp comes to the front): searched, opened, checked by
//   name, then written in. Anything that does not match stops it, leaving WhatsApp open.
// whatsapp.json keeps the quick replies, the two opt-ins and which chats are muted or pinned (names only, no text).

class WhatsAppService : Service
{
    class Message { public uint Id; public string Chat, Text, Kind; public DateTime At; }

    readonly object gate = new object();
    List<Message> messages = new List<Message>();
    string access = "Unspecified";

    // Settings: whatsapp.json. Links: the "whatsapp-links" sign-in entry, a JSON object of chat name -> digits.
    static readonly string SettingsFile = Path.Combine(Store.Dir, "whatsapp.json");
    const string LinksKey = "whatsapp-links"; // no dot: the store reads a dot as a path
    static readonly string[] DefaultReplies = { "On my way", "Can't talk now, I'll call you back", "Thanks!", "OK 👍", "Running a bit late" };
    List<string> replies = DefaultReplies.ToList(), muted = new List<string>(), pinned = new List<string>();
    bool sendForMe, findByName;
    int busy; // one open or reply at a time

    public WhatsAppService() : base("whatsapp", 3000)
    {
        try
        {
            if (File.Exists(SettingsFile))
            {
                var s = J.Parse(File.ReadAllText(SettingsFile));
                if (J.Get(s, "replies") is object[]) replies = J.A(s, "replies").Select(x => Convert.ToString(x)).Where(x => !string.IsNullOrWhiteSpace(x)).Take(12).ToList();
                muted = J.A(s, "muted").Select(x => Convert.ToString(x)).ToList();
                pinned = J.A(s, "pinned").Select(x => Convert.ToString(x)).ToList();
                sendForMe = J.B(s, "sendForMe");
                findByName = J.B(s, "findByName");
                WaWeb.Place = J.S(s, "webPlace");
            }
        }
        catch (Exception e) { Log.Write("whatsapp settings unreadable: " + e.Message); }
    }

    readonly object fileGate = new object(); // two taps at once write one at a time
    void SaveSettings()
    {
        lock (fileGate)
        {
            object data;
            lock (gate) data = J.O("replies", replies.ToArray(), "muted", muted.ToArray(), "pinned", pinned.ToArray(), "sendForMe", sendForMe, "findByName", findByName, "webPlace", WaWeb.Place);
            File.WriteAllText(SettingsFile + ".new", J.Text(data));
            if (File.Exists(SettingsFile)) File.Replace(SettingsFile + ".new", SettingsFile, null); else File.Move(SettingsFile + ".new", SettingsFile);
        }
    }

    static Dictionary<string, object> Links()
    {
        try { var d = J.Parse(Store.Secret(LinksKey)) as Dictionary<string, object>; if (d != null) return d; } catch (Exception) { }
        return new Dictionary<string, object>();
    }
    static string NumberOf(string chat)
    {
        object n;
        return Links().TryGetValue(chat ?? "", out n) ? Convert.ToString(n) : null;
    }

    // New messages pop up whatever page is showing, while any page of any panel has a WhatsApp tile or bar part (the pop-ups
    // are that tile's), or WhatsApp Web is open (its close button needs to know).
    int usedRev = -1; bool used;
    public override bool AlwaysOn
    {
        get
        {
            if (Store.Revision != usedRev)
            {
                usedRev = Store.Revision;
                var text = J.Text(Store.Config ?? "");
                used = text.Contains("\"type\":\"whatsapp") || text.Contains("\"kind\":\"whatsapp");
            }
            return used || webOpen;
        }
    }
    volatile bool webOpen; // as last read
    bool running; // the same, and only looked at while something shows it: listing processes is not free

    // null: Windows did not say (it failed this time), so the notification is looked at again on the next read.
    static bool? IsWhatsApp(UserNotification n)
    {
        try { return n.AppInfo.AppUserModelId.IndexOf("WhatsApp", StringComparison.OrdinalIgnoreCase) >= 0; }
        catch (Exception) { return null; }
    }

    // Each notification is looked at once: asking Windows which app sent each of ~50 notifications on every read cost
    // as much again as fetching the list. id -> its message, or null when it is not WhatsApp's (or has no text).
    Dictionary<uint, Message> parsed = new Dictionary<uint, Message>();

    protected override object Read()
    {
        var listener = UserNotificationListener.Current;
        var status = listener.GetAccessStatus();
        if (status == UserNotificationListenerAccessStatus.Unspecified) try { status = Rt.Wait(listener.RequestAccessAsync()); } catch (Exception) { }
        var now = new List<Message>();
        var still = new Dictionary<uint, Message>();
        if (status == UserNotificationListenerAccessStatus.Allowed)
        {
            foreach (var n in Toasts.Current())
            {
                Message m;
                bool sure = true;
                if (!parsed.TryGetValue(n.Id, out m)) m = Parse(n, out sure);
                if (sure) still[n.Id] = m;
                if (m != null) now.Add(m);
            }
        }
        parsed = still; // only what Windows still lists
        string[] mutedNow, pinnedNow;
        lock (gate) { messages = now; access = status.ToString(); mutedNow = muted.ToArray(); pinnedNow = pinned.ToArray(); }
        var links = Links();

        // One row per chat, pinned first, then newest first, with its unread count and latest preview.
        var chats = now.GroupBy(m => m.Chat).Select(g =>
        {
            var last = g.OrderByDescending(m => m.At).First();
            return new { last, count = g.Count(m => m.Kind == "msg"), missed = g.Count(m => m.Kind == "missed"), ringing = g.Any(m => m.Kind == "call"),
                pin = pinnedNow.Contains(g.Key), mute = mutedNow.Contains(g.Key) };
        }).OrderByDescending(x => x.pin).ThenByDescending(x => x.last.At).Select(x => (object)J.O(
            "chat", x.last.Chat, "text", x.last.Text, "kind", x.last.Kind, "count", x.count, "missed", x.missed, "ringing", x.ringing,
            "at", (long)(x.last.At.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds,
            "id", x.last.Id, "linked", links.ContainsKey(x.last.Chat), "muted", x.mute, "pinned", x.pin)).ToArray();
        webOpen = WaWeb.IsOpen;
        if (Shown) running = Running();
        var loud = now.Where(m => !mutedNow.Contains(m.Chat)).ToList();
        return J.O("access", status.ToString(), "running", running,
            "unread", loud.Count(m => m.Kind == "msg"), "missed", loud.Count(m => m.Kind == "missed"), "chats", chats,
            "settings", SettingsView(),
            "web", J.O("open", webOpen, "used", WaWeb.Used, "edge", WaWeb.HasEdge, "place", WaWeb.Place));
    }

    // What the settings show. Linked chats by name, with only the number's last 3 digits: the panel never holds the numbers.
    object SettingsView()
    {
        var links = Links();
        lock (gate)
            return J.O("replies", replies.ToArray(), "sendForMe", sendForMe, "findByName", findByName,
                "links", links.OrderBy(l => l.Key).Select(l => (object)J.O("chat", l.Key, "ends", Ends(Convert.ToString(l.Value)))).ToArray(),
                "muted", muted.ToArray(), "pinned", pinned.ToArray(), "webPlace", WaWeb.Place);
    }

    static string Ends(string digits) { return digits.Length <= 3 ? digits : digits.Substring(digits.Length - 3); }

    // sure: false when the answer may change (a read that failed), so it is not kept.
    static Message Parse(UserNotification n, out bool sure)
    {
        sure = true;
        var is_ = IsWhatsApp(n);
        if (is_ == null) { sure = false; return null; }
        if (!is_.Value) return null;
        var lines = new List<string>();
        try
        {
            var binding = n.Notification.Visual.GetBinding(KnownNotificationBindings.ToastGeneric);
            if (binding != null) foreach (var t in binding.GetTextElements()) if (!string.IsNullOrWhiteSpace(t.Text)) lines.Add(t.Text.Trim());
        }
        catch (Exception) { sure = false; }
        if (lines.Count == 0) return null;
        var raw = string.Join(" ", lines.Skip(1));
        var kind = WaText.Kind(raw);
        return new Message { Id = n.Id, Chat = WaText.Clean(lines[0]), Kind = kind, Text = kind == "msg" ? WaText.Label(raw) : WaText.Clean(raw), At = n.CreationTime.LocalDateTime };
    }

    static bool Running()
    {
        var all = Process.GetProcessesByName("WhatsApp.Root").Concat(Process.GetProcessesByName("WhatsApp")).ToArray();
        foreach (var p in all) p.Dispose();
        return all.Length > 0;
    }

    static void Launch(string link) { Process.Start(new ProcessStartInfo(link) { UseShellExecute = true }); }

    // Opens a chat: by its number when linked, by name when that is turned on, otherwise just WhatsApp.
    // Returns what the panel says.
    string Open(string chat)
    {
        var number = NumberOf(chat);
        if (number != null) { Launch("whatsapp://send?phone=" + number); return "Opening the chat in WhatsApp."; }
        if (chat != "" && findByName)
        {
            var why = WaUi.FindChat(chat);
            if (why == null) return "Opened the chat in WhatsApp.";
            Log.Write("whatsapp: finding a chat stopped: " + why);
            return why;
        }
        Launch("whatsapp:");
        return chat == "" ? "Opening WhatsApp." : "Opening WhatsApp. Link this chat to its number in the tile's settings to go straight to it.";
    }

    // A reply: written in the chat, and sent only with "Send for me" on. Returns what the panel says.
    string Reply(string chat, string text)
    {
        text = (text ?? "").Replace("\r", "").Trim();
        if (text.Length == 0) throw new ArgumentException("Write a reply first.");
        if (text.Length > 1000) throw new ArgumentException("That reply is too long for here.");
        var number = NumberOf(chat);
        string why;
        if (number != null)
        {
            Launch("whatsapp://send?phone=" + number + "&text=" + Uri.EscapeDataString(text));
            if (!sendForMe) return "Your reply is written in WhatsApp. Press Send there.";
            why = WaUi.Send(chat, text, 10000);
        }
        else if (findByName)
        {
            why = WaUi.FindChat(chat) ?? WaUi.Write(chat, text);
            if (why == null && !sendForMe) return "Your reply is written in WhatsApp. Press Send there.";
            if (why == null) why = WaUi.Send(chat, text, 3000);
        }
        else
        {
            Launch("whatsapp:");
            return "Link this chat to its number in the tile's settings (or turn on finding chats by name) to reply from here.";
        }
        Log.Write("whatsapp: reply " + (why == null ? "sent" : "stopped: " + why)); // never the chat or the text
        return why ?? "Sent.";
    }

    // One open or reply at a time; a second tap meanwhile is told so.
    string Once(Func<string> job)
    {
        if (Interlocked.Exchange(ref busy, 1) == 1) return "Still working on the last one.";
        try { return job(); }
        finally { Interlocked.Exchange(ref busy, 0); }
    }

    public override object Do(string action, object args)
    {
        var chat = WaText.Clean(J.S(args, "chat"));
        switch (action)
        {
            case "open":
                return Once(() => Open(chat));
            // Windows' own page for letting apps read notifications: only opened, the person turns it on there.
            case "allow": Launch("ms-settings:privacy-notifications"); return null;
            case "reply":
                if (chat == "") throw new ArgumentException("Which chat?");
                return Once(() => Reply(chat, J.S(args, "text")));
            case "link":
            {
                // A chat name (as notifications show it) and its number. The number is never logged or sent back.
                if (chat == "") throw new ArgumentException("Give the chat's name as WhatsApp shows it.");
                string why;
                var digits = WaText.Digits(J.S(args, "phone"), out why);
                if (digits == null) throw new ArgumentException(why);
                var links = Links();
                if (!links.ContainsKey(chat) && links.Count >= 100) throw new ArgumentException("That's a lot of linked chats. Remove some first.");
                links[chat] = digits;
                Store.SetSecret(LinksKey, J.Text(links));
                Refresh();
                return SettingsView();
            }
            case "unlink":
            {
                var links = Links();
                if (links.Remove(chat)) Store.SetSecret(LinksKey, J.Text(links));
                Refresh();
                return SettingsView();
            }
            case "settings":
            {
                // With nothing given it only answers with the settings.
                if (args is System.Collections.Generic.IDictionary<string, object> && ((IDictionary<string, object>)args).Count == 0) return SettingsView();
                lock (gate)
                {
                    if (J.Get(args, "replies") is object[])
                        replies = J.A(args, "replies").Select(x => WaText.Clean(Convert.ToString(x))).Where(x => x.Length > 0 && x.Length <= 200).Distinct().Take(12).ToList();
                    if (J.Get(args, "sendForMe") is bool) sendForMe = J.B(args, "sendForMe");
                    if (J.Get(args, "findByName") is bool) findByName = J.B(args, "findByName");
                }
                if (J.Get(args, "webPlace") is string) { WaWeb.Place = J.S(args, "webPlace"); if (WaWeb.IsOpen) WaWeb.PlaceIt(IntPtr.Zero); }
                SaveSettings();
                Refresh();
                return SettingsView();
            }
            case "mute":
            case "pin":
            {
                if (chat == "") throw new ArgumentException("Which chat?");
                lock (gate)
                {
                    var list = action == "mute" ? muted : pinned;
                    list.Remove(chat);
                    if (J.B(args, "on")) list.Add(chat);
                    if (list.Count > 200) list.RemoveAt(0);
                }
                SaveSettings();
                Refresh();
                return SettingsView();
            }
            // WhatsApp Web (WhatsAppWeb.cs): only opened, placed and closed, each on a tap. Nothing in it is read or pressed.
            case "webOpen":
            {
                var why = WaWeb.Open();
                Refresh();
                return why ?? "";
            }
            case "webClose":
                WaWeb.Close();
                Refresh();
                return "";
            case "webForget":
            {
                var said = WaWeb.Forget();
                Refresh();
                return said;
            }
            case "clear":
            {
                // Removes a chat's notifications from Windows' list (not from WhatsApp), on a tap.
                List<uint> ids;
                lock (gate) ids = messages.Where(m => chat == "" || m.Chat == chat).Select(m => m.Id).ToList();
                var listener = UserNotificationListener.Current;
                foreach (var id in ids) try { listener.RemoveNotification(id); } catch (Exception) { }
                Toasts.Forget();
                Refresh();
                return ids.Count;
            }
        }
        return base.Do(action, args);
    }
}

// Windows' list of notifications, shared by the readers that look through it (WhatsApp here, food orders in Food.cs).
// Fetching it costs about 50 ms of processor time with ~50 notifications listed, so a list under 2.9 s old is reused:
// WhatsApp (every 3 s) and food (every 4 s) then fetch it about once between them instead of each on its own.
static class Toasts
{
    static readonly object gate = new object();
    static IReadOnlyList<UserNotification> list;
    static DateTime at;
    public static IReadOnlyList<UserNotification> Current()
    {
        lock (gate)
        {
            if (list == null || (DateTime.UtcNow - at).TotalMilliseconds > 2900)
            {
                list = Rt.Wait(UserNotificationListener.Current.GetNotificationsAsync(NotificationKinds.Toast)).ToArray(); // a plain copy: two threads read it
                at = DateTime.UtcNow;
            }
            return list;
        }
    }
    public static void Forget() { lock (gate) list = null; } // after removing some, read it afresh
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

// ---------- WhatsApp: unread messages from the WhatsApp desktop app's Windows notifications ----------
// WhatsApp has no API for personal accounts, but its desktop app shows a Windows notification for each message:
// the first line is the chat (or sender), the rest is the preview. Windows keeps them in the notification list until
// they are read or dismissed, so what is in that list is what is unread. Checked with WhatsApp 2.2647 from the Store.
// Message text stays in memory for the panel only: it is never written to the log or to a file.

class WhatsAppService : Service
{
    class Message { public uint Id; public string Chat, Text; public DateTime At; }

    readonly object gate = new object();
    List<Message> messages = new List<Message>();
    string access = "Unspecified";

    public WhatsAppService() : base("whatsapp", 3000) { }

    // New messages pop up whatever page is showing.
    public override bool AlwaysOn { get { return true; } }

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
        lock (gate) { messages = now; access = status.ToString(); }

        // One row per chat, newest first, with its unread count and latest preview.
        var chats = now.GroupBy(m => m.Chat).Select(g =>
        {
            var last = g.OrderByDescending(m => m.At).First();
            return new { last, count = g.Count() };
        }).OrderByDescending(x => x.last.At).Select(x => (object)J.O(
            "chat", x.last.Chat, "text", x.last.Text, "count", x.count, "at", (long)(x.last.At.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds,
            "id", x.last.Id)).ToArray();
        return J.O("access", status.ToString(), "running", Running(), "unread", now.Count, "chats", chats);
    }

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
        return new Message { Id = n.Id, Chat = lines[0], Text = string.Join(" ", lines.Skip(1)), At = n.CreationTime.LocalDateTime };
    }

    static bool Running()
    {
        var all = Process.GetProcessesByName("WhatsApp.Root").Concat(Process.GetProcessesByName("WhatsApp")).ToArray();
        foreach (var p in all) p.Dispose();
        return all.Length > 0;
    }

    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "open":
                // The Store app registers the whatsapp: link; it brings the app to the front, or starts it.
                Process.Start(new ProcessStartInfo("whatsapp:") { UseShellExecute = true });
                return true;
            case "clear":
            {
                // Removes a chat's notifications from Windows' list (not from WhatsApp), on a tap.
                var chat = J.S(args, "chat");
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

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

// ---------- Food orders: Uber Eats and Deliveroo, from their notifications ----------
// Neither service lets other apps read an order, but both send a notification at every step. Phone Link copies the
// phone's notifications to this PC, and order e-mails show as notifications too, so the companion reads Windows'
// notification list and turns those about an order into a tracker. Nothing leaves this PC.

class FoodService : Service
{
    class Entry { public uint Id; public string App, Title, Text, Stage; public DateTime At; public bool Problem; }

    static readonly string[] Stages = { "placed", "preparing", "onway", "arriving", "delivered" };

    // Words each service uses at each step (scrapers.json food.stages), latest step first so "arriving" wins over
    // "on its way" in the same message.
    static List<Tuple<string, Regex>> Words { get { return Scrapers.Pairs("food.stages"); } }
    internal static Regex trouble { get { return Scrapers.Rx("food.trouble"); } }

    // The step a piece of text describes, or null.
    internal static string StageIn(string text)
    {
        if (string.IsNullOrEmpty(text)) return null;
        foreach (var w in Words) if (w.Item2.IsMatch(text)) return w.Item1;
        return null;
    }

    // Which delivery app a notification is from, or null.
    internal static string AppOf(string text)
    {
        foreach (var a in Scrapers.Pairs("food.apps")) if (a.Item2.IsMatch(text)) return a.Item1;
        return null;
    }

    internal static readonly FoodWeb Web = new FoodWeb();

    readonly object gate = new object();
    readonly Dictionary<uint, Entry> seen = new Dictionary<uint, Entry>();
    readonly HashSet<string> hidden = new HashSet<string>();
    string access;

    public FoodService() : base("food", 4000) { Web.Changed = Refresh; Web.Start(); }

    // Notifications are read whatever page is up, so an order shows the moment a tile for it comes into view.
    public override bool AlwaysOn { get { return true; } }

    protected override object Read()
    {
        var listener = UserNotificationListener.Current;
        var status = listener.GetAccessStatus();
        access = status.ToString();
        if (status == UserNotificationListenerAccessStatus.Unspecified) try { status = Rt.Wait(listener.RequestAccessAsync()); } catch (Exception) { }
        if (status == UserNotificationListenerAccessStatus.Allowed)
        {
            foreach (var n in Toasts.Current()) // shared with WhatsApp (WhatsApp.cs)
            {
                lock (gate) if (seen.ContainsKey(n.Id)) continue;
                var e = Parse(n);
                lock (gate) seen[n.Id] = e; // null too, so each notification is looked at once
                if (e != null && (DateTime.Now - e.At).TotalMinutes < 10) Web.Nudge(); // the websites say more, so look there now
            }
        }
        lock (gate)
        {
            // Forget anything over a day old.
            foreach (var old in seen.Where(p => p.Value != null && (DateTime.Now - p.Value.At).TotalHours > 24).Select(p => p.Key).ToList()) seen.Remove(old);
            var web = Web.Orders();
            // An app the websites are following needs no guessing from its notifications.
            var fromWeb = new HashSet<string>(web.Select(o => J.S(o, "app")));
            var all = web.Concat(Orders().Where(o => !fromWeb.Contains(J.S(o, "app")))).Where(o => !hidden.Contains(J.S(o, "key")))
                .OrderByDescending(o => Convert.ToInt64(J.Get(o, "updated"))).ToArray();
            return J.O("access", status.ToString(), "phoneLink", Running("PhoneExperienceHost"), "orders", all, "web", Web.State(), "usual", FoodUsual.View());
        }
    }

    static bool Running(string name)
    {
        var all = Process.GetProcessesByName(name);
        foreach (var p in all) p.Dispose();
        return all.Length > 0;
    }

    static Entry Parse(UserNotification n)
    {
        string appName = "";
        try { appName = n.AppInfo.DisplayInfo.DisplayName; } catch (Exception) { }
        var texts = new List<string>();
        try
        {
            var binding = n.Notification.Visual.GetBinding(KnownNotificationBindings.ToastGeneric);
            if (binding != null) foreach (var t in binding.GetTextElements()) if (!string.IsNullOrWhiteSpace(t.Text)) texts.Add(t.Text.Trim());
        }
        catch (Exception) { }
        var all = appName + " " + string.Join(" ", texts);
        var app = AppOf(all);
        if (app == null) return null;
        // Phone Link and some apps put the app's own name first: skip it so the title is the message.
        var lines = texts.Where(t => !Scrapers.Rx("food.appLine").IsMatch(t)).ToList();
        var body = string.Join(" ", lines);
        // The headline says the step; the rest may mention later ones ("we will tell you when it is on the way").
        string stage = null;
        foreach (var part in new[] { lines.Count > 0 ? lines[0] : "", body })
        {
            foreach (var w in Words) if (w.Item2.IsMatch(part)) { stage = w.Item1; break; }
            if (stage != null) break;
        }
        var problem = trouble.IsMatch(body);
        if (stage == null && !problem) return null; // offers and adverts
        return new Entry
        {
            Id = n.Id, App = app, Stage = stage, Problem = problem,
            Title = lines.Count > 0 ? lines[0] : app, Text = lines.Count > 1 ? string.Join(" ", lines.Skip(1)) : "",
            At = n.CreationTime.LocalDateTime
        };
    }

    // Updates from one app become one order until it is delivered or goes quiet for three hours.
    object[] Orders()
    {
        var result = new List<object>();
        foreach (var app in seen.Values.Where(e => e != null).GroupBy(e => e.App))
        {
            var orders = new List<List<Entry>>();
            foreach (var e in app.OrderBy(e => e.At))
            {
                var cur = orders.LastOrDefault();
                var last = cur == null ? null : cur.Last();
                var ended = cur == null || (e.At - last.At).TotalHours > 3 ||
                    (cur.Any(x => x.Stage == "delivered") && (e.Stage == "placed" || e.Stage == "preparing"));
                if (ended) orders.Add(cur = new List<Entry>());
                cur.Add(e);
            }
            foreach (var o in orders)
            {
                var key = app.Key + ":" + o[0].Id;
                if (hidden.Contains(key)) continue;
                var last = o.Last();
                var stage = o.Select(e => e.Stage).LastOrDefault(s => s != null) ?? "placed";
                // Once delivered it stays up for 45 minutes; anything left hanging for 3 hours is over too.
                var age = (DateTime.Now - last.At).TotalMinutes;
                if ((stage == "delivered" && age > 45) || age > 180) continue;
                var words = string.Join(" ", o.Select(e => e.Title + ". " + e.Text));
                result.Add(J.O("key", key, "app", app.Key, "stage", stage, "step", Array.IndexOf(Stages, stage),
                    "problem", last.Problem, "title", last.Title, "text", last.Text,
                    "place", Place(o), "courier", Courier(words),
                    "eta", Eta(o), "started", Ms(o[0].At), "updated", Ms(last.At),
                    "updates", o.AsEnumerable().Reverse().Take(6).Select(e => J.O("at", Ms(e.At), "title", e.Title, "text", e.Text, "stage", e.Stage)).ToArray()));
            }
        }
        return result.OrderByDescending(o => (long)J.Get(o, "updated")).ToArray();
    }

    internal static long Ms(DateTime t) { return (long)(t.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    // The restaurant: "Your order from Nando's is on its way", "Pizza Hut is preparing your order".
    static string Place(List<Entry> o)
    {
        foreach (var e in o.AsEnumerable().Reverse())
        {
            var s = e.Title + ". " + e.Text;
            Match m = null;
            foreach (var p in Scrapers.Strings("food.place")) { m = Scrapers.Rx("food.place", p).Match(s); if (m.Success) break; }
            if (m != null && m.Success && !Scrapers.Rx("food.placeNot").IsMatch(m.Groups[1].Value)) return m.Groups[1].Value.Trim();
        }
        return null;
    }

    // The rider: "Sam is on the way", "Sam has picked up your order".
    internal static string Courier(string s)
    {
        var m = Scrapers.Rx("food.courier").Matches(s);
        for (int i = m.Count - 1; i >= 0; i--)
        {
            var name = m[i].Groups[1].Value;
            if (!Scrapers.Rx("food.courierNot").IsMatch(name)) return name;
        }
        return null;
    }

    // When it should arrive, from the newest update that says: "Arriving at 19:42", "in 10-20 min", "5 minutes away".
    static object Eta(List<Entry> o)
    {
        foreach (var e in o.AsEnumerable().Reverse())
        {
            var found = EtaIn(e.Title + " " + e.Text, e.At);
            if (found != null) return found;
        }
        return null;
    }

    internal static object EtaIn(string s, DateTime at)
    {
        {
            var clock = Scrapers.Rx("food.etaClock").Match(s);
            if (clock.Success)
            {
                int hh = int.Parse(clock.Groups[1].Value), mm = int.Parse(clock.Groups[2].Value);
                var ap = clock.Groups[3].Value.ToLowerInvariant();
                if (ap == "pm" && hh < 12) hh += 12;
                if (ap == "am" && hh == 12) hh = 0;
                if (hh < 24 && mm < 60)
                {
                    var t = at.Date.AddHours(hh).AddMinutes(mm);
                    if (t < at.AddHours(-2)) t = t.AddDays(1);
                    // Later times in a range ("19:30 - 19:45") are the latest; show the first as the estimate.
                    return J.O("at", Ms(t), "said", clock.Value);
                }
            }
            var range = Scrapers.Rx("food.etaRange").Match(s);
            if (range.Success) return J.O("at", Ms(at.AddMinutes(int.Parse(range.Groups[1].Value))), "late", Ms(at.AddMinutes(int.Parse(range.Groups[2].Value))), "said", range.Value);
            var mins = Scrapers.Rx("food.etaMinutes").Match(s);
            if (mins.Success) return J.O("at", Ms(at.AddMinutes(int.Parse(mins.Groups[1].Value))), "said", mins.Value);
        }
        return null;
    }

    public override object Do(string action, object a)
    {
        if (action == "dismiss") { lock (gate) hidden.Add(J.S(a, "key")); return null; }
        if (action == "open")
        {
            var page = Web.PageOf(J.S(a, "key"));
            if (page == null) throw new ArgumentException("That order's page is not known.");
            Process.Start(new ProcessStartInfo(page) { UseShellExecute = true });
            return true;
        }
        if (action == "usual") { var url = FoodUsual.PageOf(J.S(a, "key")); if (url == null) throw new ArgumentException("That order's page is not known."); Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); return true; }
        if (action == "usualForget") { FoodUsual.Forget(); return null; }
        if (action == "phoneLink") { Process.Start("explorer.exe", "ms-phone:"); return null; }
        if (action == "signin") { Web.SignIn(J.S(a, "site")); return null; }
        if (action == "signout") { Web.SignOut(J.S(a, "site")); return null; }
        return base.Do(action, a);
    }
}

// ---------- The last places ordered from: only while a food tile asks for them, on this PC only ----------
// Each keeps the page of its last order, where the service itself offers to order again. Nothing is ordered or paid here.
static class FoodUsual
{
    static readonly string file = Path.Combine(Store.Dir, "food-usual.json");
    static readonly object gate = new object();
    static List<object> places;

    static bool On { get { return TransportService.LayoutItems().Any(t => J.S(t, "type") == "food" && J.B(t, "usual")); } }

    static List<object> Places()
    {
        if (places != null) return places;
        places = new List<object>();
        try { if (File.Exists(file)) places = J.A(J.Parse(File.ReadAllText(file)), "places").ToList(); } catch (Exception e) { Log.Write("food: the last places could not be read: " + e.GetType().Name); }
        return places;
    }

    public static void Saw(string app, string place, string url)
    {
        if (string.IsNullOrEmpty(place) || url == null) return;
        lock (gate)
        {
            var first = Places().FirstOrDefault();
            if (first != null && J.S(first, "place") == place && J.S(first, "app") == app && J.S(first, "url") == url || !On) return;
            places.RemoveAll(x => J.S(x, "place") == place && J.S(x, "app") == app);
            places.Insert(0, J.O("app", app, "place", place, "url", url));
            if (places.Count > 5) places.RemoveAt(5);
            Save();
        }
    }

    static void Save()
    {
        try { File.WriteAllText(file, J.Text(J.O("places", places.ToArray()))); } catch (Exception e) { Log.Write("food: the last places could not be saved: " + e.GetType().Name); }
    }

    static string Key(object x) { return J.S(x, "app") + ":" + J.S(x, "place"); }
    public static object[] View() { lock (gate) return !On ? new object[0] : Places().Select(x => (object)J.O("key", Key(x), "app", J.S(x, "app"), "place", J.S(x, "place"))).ToArray(); }
    public static string PageOf(string key)
    {
        lock (gate) { var x = Places().FirstOrDefault(p => Key(p) == key); return x == null ? null : FoodWeb.SafePage(J.S(x, "url"), J.S(x, "app") == "Deliveroo" ? Scrapers.S("deliveroo.site") : Scrapers.S("uber.order").Replace("{id}", "x")); }
    }
    public static void Forget() { lock (gate) { Places().Clear(); Save(); } }
}

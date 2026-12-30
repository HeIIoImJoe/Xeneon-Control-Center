using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;

// ---------- Parcels: Shop (which follows the orders in your e-mail), Amazon, and tracking numbers added by hand ----------
// All three are read in the companion's hidden Edge (see FoodWeb), signed in once by you. Shop and Amazon pages are read
// just as their own websites read them; a number added by hand is looked up on its carrier's own tracking page.
// Only the parcel's status, events, carrier and item name are kept: never your address.

class ParcelService : Service
{
    class Parcel
    {
        public string Key, Source, Carrier, Color, Title, Seller, Stage = "ordered", Headline = "", Detail = "", Eta, Tracking, Link;
        public int Items;
        public DateTime Updated = DateTime.Now, Seen = DateTime.Now; // Seen: when its words were last read
        public List<object> Events = new List<object>();
    }

    class Site { public string Id, Name, State = "off", Note; public bool Enabled = true; }

    static readonly string listFile = Path.Combine(Store.Dir, "parcels.json");
    readonly object gate = new object();
    readonly Dictionary<string, Parcel> parcels = new Dictionary<string, Parcel>();
    readonly Dictionary<string, object[]> manual = new Dictionary<string, object[]>(); // per tile: [{number, carrier, label}]
    readonly HashSet<string> hidden = new HashSet<string>();
    readonly Site shop = new Site { Id = "shop", Name = "Shop" }, amazon = new Site { Id = "amazon", Name = "Amazon" };
    readonly Dictionary<string, DateTime> manualChecked = new Dictionary<string, DateTime>();

    public ParcelService() : base("parcels", 5000)
    {
        try
        {
            var saved = J.Parse(File.ReadAllText(listFile));
            var tiles = J.Get(saved, "tiles") as Dictionary<string, object>;
            if (tiles != null) foreach (var p in tiles) manual[p.Key] = (p.Value as object[]) ?? new object[0];
            if (J.Get(saved, "shop") is bool) shop.Enabled = (bool)J.Get(saved, "shop");
            if (J.Get(saved, "amazon") is bool) amazon.Enabled = (bool)J.Get(saved, "amazon");
        }
        catch (Exception) { }
        var web = FoodService.Web;
        web.Extras.Add(new FoodWeb.Extra { Name = "parcels: Shop", Wanted = () => shop.Enabled, Busy = () => Active, Run = () => { Poll(shop, PollShop); return Active ? 600 : 1800; } });
        // Gently: parcels change a few times a day, so signed-in sites are read every 10-15 minutes at most.
        web.Extras.Add(new FoodWeb.Extra { Name = "parcels: Amazon", Wanted = () => amazon.Enabled, Busy = () => Active, Run = () => { Poll(amazon, PollAmazon); return Active ? 900 : 2700; } });
        web.Extras.Add(new FoodWeb.Extra { Name = "parcels: carriers", Wanted = () => Numbers().Any(), Busy = () => Active, Run = () => { PollCarriers(); return 60; } });
    }

    public override bool AlwaysOn { get { return true; } }

    bool Active { get { lock (gate) return parcels.Values.Any(p => p.Stage == "out" || p.Stage == "transit" && p.Headline.IndexOf("today", StringComparison.OrdinalIgnoreCase) >= 0); } }

    void Save()
    {
        try { lock (gate) File.WriteAllText(listFile, J.Text(J.O("tiles", manual, "shop", shop.Enabled, "amazon", amazon.Enabled))); } catch (Exception) { }
    }

    protected override object Read()
    {
        lock (gate)
        {
            var steps = new[] { "ordered", "transit", "collect", "out", "delivered" };
            var followed = new HashSet<string>(Numbers().Select(x => "manual:" + Clean(J.S(x, "number"))));
            var list = parcels.Values.Where(p => !hidden.Contains(p.Key) && (!p.Key.StartsWith("manual:") || followed.Contains(p.Key)))
                .OrderBy(p => p.Stage == "delivered" ? 1 : 0).ThenBy(p => p.Stage == "problem" ? 0 : 1).ThenByDescending(p => Array.IndexOf(steps, p.Stage)).ThenByDescending(p => p.Updated)
                .Select(p => (object)J.O("key", p.Key, "source", p.Source, "carrier", p.Carrier, "color", p.Color, "title", p.Title, "seller", p.Seller, "items", p.Items,
                    "stage", p.Stage, "headline", p.Headline, "detail", p.Detail, "eta", p.Eta, "tracking", p.Tracking, "link", p.Link,
                    "updated", FoodService.Ms(p.Updated), "seen", FoodService.Ms(p.Seen), "events", p.Events.ToArray())).ToArray();
            return J.O("parcels", list, "sites", new[] { shop, amazon }.Select(s => J.O("id", s.Id, "name", s.Name, "state", s.Enabled ? s.State : "stopped", "note", s.Note)).ToArray(),
                "numbers", Numbers().Count(), "signingIn", J.Get(FoodService.Web.State(), "signingIn"));
        }
    }

    // Only the numbers of tiles that are still on a panel: a deleted tile's parcels are not followed any more.
    IEnumerable<object> Numbers()
    {
        var there = Store.Config == null ? null : new HashSet<string>(TransportService.LayoutItems().Where(t => J.S(t, "type") == "parcels").Select(t => J.S(t, "id")));
        lock (gate) return manual.Where(t => there == null || there.Contains(t.Key)).SelectMany(t => t.Value).GroupBy(x => Clean(J.S(x, "number"))).Where(g => g.Key != "").Select(g => g.First()).ToList();
    }

    static string Clean(string n) { return Regex.Replace(n ?? "", @"\s+", "").ToUpperInvariant(); }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "signin":
                var s = J.S(a, "site") == "amazon" ? amazon : shop;
                lock (gate) { s.Enabled = true; s.State = "signing"; }
                Save();
                FoodService.Web.SignInAt(Scrapers.S("parcels." + s.Id + ".signIn"));
                return null;
            case "stop":
                var st = J.S(a, "site") == "amazon" ? amazon : shop;
                lock (gate) { st.Enabled = false; foreach (var k in parcels.Keys.Where(k => k.StartsWith(st.Id + ":")).ToList()) parcels.Remove(k); }
                Save();
                return null;
            case "numbers":
                // A tile's list of tracking numbers, one per line: "number" or "number, label" (carrier found from the number, or "carrier: number").
                var tile = J.S(a, "tile");
                var lines = (J.S(a, "text") ?? "").Split('\n').Select(x => x.Trim()).Where(x => x != "");
                var items = new List<object>();
                foreach (var line in lines)
                {
                    var m = Regex.Match(line, @"^(?:(?<carrier>[A-Za-z ]+):\s*)?(?<number>[A-Za-z0-9 ]{6,40}?)\s*(?:,\s*(?<label>.+))?$");
                    if (!m.Success) continue;
                    var number = Clean(m.Groups["number"].Value);
                    var carrier = CarrierFor(m.Groups["carrier"].Value, number);
                    items.Add(J.O("number", number, "carrier", carrier, "label", m.Groups["label"].Value.Trim()));
                }
                lock (gate)
                {
                    if (items.Count == 0) manual.Remove(tile); else manual[tile] = items.ToArray();
                    var keep = new HashSet<string>(Numbers().Select(x => "manual:" + Clean(J.S(x, "number"))));
                    foreach (var k in parcels.Keys.Where(k => k.StartsWith("manual:") && !keep.Contains(k)).ToList()) parcels.Remove(k);
                }
                Save();
                FoodService.Web.Extras.ForEach(x => x.Next = DateTime.MinValue);
                return null;
            case "paste":
                return Pasted(Copied());
            case "dismiss":
                lock (gate) hidden.Add(J.S(a, "key"));
                return null;
            case "open":
                // The parcel's own tracking page, in your usual browser. Only web pages the companion read itself.
                string link;
                lock (gate) { Parcel p; link = parcels.TryGetValue(J.S(a, "key"), out p) ? p.Link : null; }
                if (link != null && Regex.IsMatch(link, @"^https://")) System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(link) { UseShellExecute = true });
                return null;
            case "refresh":
                lock (gate) manualChecked.Clear(); // "everything": numbers read in the last quarter of an hour too
                FoodService.Web.Extras.ForEach(x => x.Next = DateTime.MinValue);
                FoodService.Web.Soon();
                return null;
        }
        return base.Do(action, a);
    }

    // ---------- A number copied on the PC: read only on the tap, and nothing but the number is passed on, kept or logged ----------

    static string Copied()
    {
        string text = null;
        var t = new System.Threading.Thread(() =>
        {
            try
            {
                var d = System.Windows.Forms.Clipboard.GetDataObject();
                if (d != null && !NotesService.Private(d)) text = d.GetData(System.Windows.Forms.DataFormats.UnicodeText, true) as string; // a password manager's text is left alone
            }
            catch (Exception) { }
        }) { IsBackground = true };
        t.SetApartmentState(System.Threading.ApartmentState.STA);
        t.Start();
        return t.Join(5000) ? text : null;
    }

    static object Pasted(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return J.O("error", "There is no text to read. Copy the tracking number on the PC first.");
        var found = NumbersIn(text);
        return found.Count == 0 ? J.O("error", "There is no tracking number in what you copied. You can type it instead.") : J.O("found", found.Select(x => J.O("number", x[0], "carrier", x[1])).ToArray());
    }

    // Tracking numbers in a number, a link or a whole e-mail, each with its carrier. Digits alone could be a phone or a card
    // number, so those count only by themselves or just after a word like "tracking", and never when they add up as a card.
    internal static List<string[]> NumbersIn(string text)
    {
        if (text.Length > 200000) text = text.Substring(0, 200000);
        var alone = Regex.IsMatch(text.Trim(), @"^[A-Za-z0-9 ]{8,40}$");
        var found = new List<string[]>();
        if (alone) text = Clean(text);
        foreach (Match m in Regex.Matches(text, @"(?<![A-Za-z0-9])(?:[A-Z]{2}(?:[ ]?\d){9}[ ]?GB|1Z(?:[ ]?[0-9A-Z]){16}|[A-Za-z0-9]{9,30})(?![A-Za-z0-9])"))
        {
            var n = Clean(m.Value);
            if (n.Count(char.IsDigit) < 7 || found.Any(x => x[0] == n)) continue;
            string carrier = null;
            foreach (var g in Scrapers.Pairs("parcels.carriers.guess")) if (g.Item2.IsMatch(n)) { carrier = g.Item1; break; }
            if (carrier == null) continue;
            if (n.All(char.IsDigit))
            {
                var before = text.Substring(Math.Max(0, m.Index - 60), Math.Min(60, m.Index));
                if (!alone && !Regex.IsMatch(before, @"(?i)track|parcel|consignment|shipment")) continue;
                if (n.Length == 16 && "3456".IndexOf(n[0]) >= 0 && Card(n)) continue;
            }
            found.Add(new[] { n, carrier });
        }
        return found.Take(3).ToList();
    }

    static bool Card(string n) { return n.Reverse().Select((c, i) => { var d = (c - '0') * (i % 2 + 1); return d > 9 ? d - 9 : d; }).Sum() % 10 == 0; }

    void Poll(Site s, Action poll)
    {
        try { poll(); }
        catch (Exception e0)
        {
            var e = e0.GetBaseException(); // the real cause, not "One or more errors occurred"
            lock (gate) { s.State = "error"; s.Note = e.Message; }
            FoodService.Web.DropTab(s.Id);
            Log.Write("parcels " + s.Id + ": " + e.Message);
        }
        Refresh();
    }

    void Mark(Site s, string state, string note) { lock (gate) { s.State = state; s.Note = note; } }

    // ---------- What a line of tracking text means ----------

    // scrapers.json parcels.stages: the first that matches wins, so problems come before "delivered" and so on.
    internal static string StageOf(string status, string text)
    {
        var s = (status ?? "") + " " + (text ?? "");
        foreach (var w in Scrapers.Pairs("parcels.stages")) if (w.Item2.IsMatch(s)) return w.Item1;
        return Scrapers.S("parcels.otherwise");
    }

    // Its words were not read again, so Seen stays: "tomorrow" is counted from the day it was read.
    bool Known(string key) { Parcel had; lock (gate) return parcels.TryGetValue(key, out had) && had.Stage != "ordered"; }

    void Put(string key, string source, string stage, string headline, string detail, string title, string seller, string carrier, string color, string eta, string tracking, string link, IEnumerable<object> events, int items = 0)
    {
        lock (gate)
        {
            Parcel p;
            if (!parcels.TryGetValue(key, out p)) parcels[key] = p = new Parcel { Key = key, Source = source };
            if (p.Stage != stage || p.Headline != headline) p.Updated = DateTime.Now;
            p.Stage = stage; p.Headline = headline ?? ""; p.Detail = detail ?? ""; p.Seen = DateTime.Now;
            if (!string.IsNullOrEmpty(title)) p.Title = title;
            if (!string.IsNullOrEmpty(seller)) p.Seller = seller;
            if (!string.IsNullOrEmpty(carrier)) p.Carrier = carrier;
            if (!string.IsNullOrEmpty(color)) p.Color = color;
            p.Eta = eta; p.Tracking = tracking ?? p.Tracking; p.Link = link ?? p.Link;
            if (items > 0) p.Items = items;
            if (events != null) p.Events = events.Take(6).ToList();
        }
    }

    // Parcels from a source that no longer lists them have arrived or gone: delivered ones stay for the day.
    void Forget(string prefix, HashSet<string> live)
    {
        lock (gate)
            foreach (var k in parcels.Keys.Where(k => k.StartsWith(prefix) && !live.Contains(k)).ToList())
                if (parcels[k].Stage != "delivered" || (DateTime.Now - parcels[k].Updated).TotalHours > 18) parcels.Remove(k);
    }

    // ---------- Shop: its own orders data, the same the shop.com orders page loads ----------

    void PollShop()
    {
        var tab = FoodService.Web.TabFor("shop", Scrapers.S("parcels.shop.home"));
        var r = J.Parse(FoodWeb.Run(tab, Scrapers.Js("parcels.shop.script")));
        if (!(J.Get(r, "signedIn") is bool) || !(bool)J.Get(r, "signedIn")) { Mark(shop, "signedOut", "Sign in again to follow your Shop orders"); return; }
        Mark(shop, "on", null);
        var live = new HashSet<string>();
        foreach (var x in (J.Get(r, "parcels") as object[]) ?? new object[0])
        {
            var key = "shop:" + J.S(x, "id");
            live.Add(key);
            var events = ((J.Get(x, "events") as object[]) ?? new object[0]).ToList();
            var first = events.FirstOrDefault();
            var exception = ((J.Get(x, "exceptions") as object[]) ?? new object[0]).Select(Convert.ToString).FirstOrDefault();
            var status = J.S(x, "status");
            var stage = StageOf(status.Replace('_', ' ') + " " + status, exception ?? "");
            if (stage == "ordered" && first != null) stage = StageOf(J.S(first, "status").Replace('_', ' '), J.S(first, "text"));
            var headline = Nice(status, stage);
            var detail = exception ?? (first != null ? J.S(first, "text") + (J.S(first, "where") != "" && J.S(first, "where") != Scrapers.S("parcels.shop.homeCountry") ? ", " + J.S(first, "where") : "") : (J.S(x, "carrier") == "" ? "Waiting for tracking details" : ""));
            var title = J.S(x, "name") != "" ? J.S(x, "name") : J.S(x, "seller") != "" ? J.S(x, "seller") : "Shop order";
            Put(key, "shop", stage, headline, detail, title, J.S(x, "seller"), J.S(x, "carrier") != "" ? J.S(x, "carrier") + (J.S(x, "mailClass") != "" ? "" : "") : null,
                ColorOf(J.S(x, "color")), J.S(x, "eta") != "" ? J.S(x, "eta") : null, J.S(x, "tracking"), J.S(x, "link"),
                events.Select(e => J.O("at", J.S(e, "at"), "text", J.S(e, "text"), "stage", StageOf(J.S(e, "status").Replace('_', ' '), J.S(e, "text")))), (int)J.N(x, "items"));
            if (J.S(x, "mailClass") != "") lock (gate) parcels[key].Carrier = J.S(x, "mailClass");
        }
        Forget("shop:", live);
    }

    // "#CF0014FF" -> "#CF0014"
    static string ColorOf(string c) { return Scrapers.Rx("parcels.shop.color").IsMatch(c ?? "") ? c.Substring(0, 7) : null; }

    // The headline for a step (scrapers.json parcels.shop.headlines); a problem says which kind when the status does.
    static string Nice(string status, string stage)
    {
        if (stage == "problem")
        {
            foreach (var p in Scrapers.A("parcels.shop.headlines.problem").Select(x => x as object[]).Where(x => x != null && x.Length >= 2))
                if (Scrapers.Rx("parcels.shop.headlines.problem", Convert.ToString(p[0])).IsMatch(status ?? "")) return Convert.ToString(p[1]);
            return "Needs a look";
        }
        var h = Scrapers.S("parcels.shop.headlines." + stage);
        return h != "" ? h : Scrapers.S("parcels.shop.headlines.other");
    }

    // ---------- Amazon: Your Orders, as the page shows it (Amazon unlocks the list inside the page) ----------

    void PollAmazon()
    {
        var tab = FoodService.Web.TabFor("amazon", Scrapers.S("parcels.amazon.home"));
        try
        {
            FoodWeb.Load(tab, Scrapers.S("parcels.amazon.orders"));
            System.Threading.Thread.Sleep(Scrapers.N("parcels.amazon.listWait")); // the list unlocks itself just after the page loads
            var r = J.Parse(FoodWeb.Run(tab, Scrapers.Js("parcels.amazon.listScript")));
            if (!(J.Get(r, "signedIn") is bool) || !(bool)J.Get(r, "signedIn")) { Mark(amazon, "signedOut", "Sign in again to follow Amazon parcels"); return; }
            Mark(amazon, "on", null);
            var today = DateTime.Now.ToString(Scrapers.S("parcels.amazon.dateFormat"), System.Globalization.CultureInfo.GetCultureInfo(Scrapers.S("parcels.amazon.dateCulture")));
            var trackStages = Scrapers.Strings("parcels.amazon.trackStages");
            var live = new HashSet<string>();
            int looked = 0;
            foreach (var x in (J.Get(r, "parcels") as object[]) ?? new object[0])
            {
                var status = J.S(x, "status");
                var delivered = Scrapers.Rx("parcels.amazon.delivered").IsMatch(status);
                if (delivered && !Scrapers.Rx("parcels.amazon.deliveredToday", Scrapers.S("parcels.amazon.deliveredToday").Replace("{date}", Regex.Escape(today))).IsMatch(status)) continue; // older deliveries
                if (Scrapers.Rx("parcels.amazon.skip").IsMatch(status)) continue;
                var key = "amazon:" + J.S(x, "id");
                live.Add(key);
                var stage = delivered ? "delivered" : StageOf("", status + " " + J.S(x, "sub"));
                if (stage == "ordered" && Scrapers.Rx("parcels.amazon.arriving").IsMatch(status)) stage = "transit";
                string detail = J.S(x, "sub"), carrier = null, tracking = null;
                bool readTrack = false;
                // Today's parcels: the tracking page says whether it is out for delivery, and what happened last.
                if (!delivered && looked < Scrapers.N("parcels.amazon.maxTracked") && J.S(x, "href") != "" && Scrapers.Rx("parcels.amazon.track").IsMatch(status))
                {
                    looked++;
                    try
                    {
                        FoodWeb.Load(tab, J.S(x, "href"));
                        System.Threading.Thread.Sleep(Scrapers.N("parcels.amazon.trackWait"));
                        var t = J.Parse(FoodWeb.Run(tab, Scrapers.Js("parcels.amazon.trackScript")));
                        if (J.S(t, "latest") != "") { detail = J.S(t, "latest"); readTrack = true; }
                        if (J.S(t, "by") != "") carrier = J.S(t, "by");
                        if (J.S(t, "tid") != "") tracking = J.S(t, "tid");
                        var deeper = StageOf("", J.S(t, "head") + " " + J.S(t, "latest"));
                        if (trackStages.Contains(deeper)) stage = deeper;
                    }
                    catch (Exception e) { Log.Write("parcels amazon tracking page: " + e.Message); }
                }
                // A tracking page not read this time keeps the last thing it said, rather than going back to the list's words.
                lock (gate) { Parcel old; if (!readTrack && parcels.TryGetValue(key, out old) && old.Stage == stage && old.Headline == status && old.Detail != "") { detail = old.Detail; carrier = carrier ?? old.Carrier; } }
                var when = Scrapers.Rx("parcels.amazon.when").Match(status);
                Put(key, "amazon", stage, status, detail, J.S(x, "title"), Scrapers.S("parcels.amazon.seller"), carrier ?? Scrapers.S("parcels.amazon.carrier"), Scrapers.S("parcels.amazon.color"), when.Success ? when.Groups[1].Value : null, tracking, J.S(x, "href"),
                    detail != "" ? new[] { J.O("at", "", "text", detail, "stage", stage) } : null, (int)J.N(x, "items"));
            }
            Forget("amazon:", live);
        }
        finally
        {
            try { FoodWeb.Load(tab, Scrapers.S("parcels.amazon.home")); } catch (Exception) { } // a heavy page is not left open
        }
    }

    // ---------- Tracking numbers added by hand: each carrier's own tracking page ----------

    // Each carrier's tracking page and colour (scrapers.json parcels.carriers.list), in the order they are offered.
    static object[] Carriers { get { return Scrapers.A("parcels.carriers.list"); } }
    static IEnumerable<string> CarrierNames { get { return Carriers.Select(c => J.S(c, "name")); } }
    static object Carrier(string name) { return Carriers.FirstOrDefault(c => J.S(c, "name") == name); }

    // From what you typed ("dpd", "royal mail") or else from the number's shape.
    static string CarrierFor(string said, string n)
    {
        said = (said ?? "").Trim().ToLowerInvariant();
        var named = CarrierNames.FirstOrDefault(k => k.ToLowerInvariant() == said) ?? CarrierNames.FirstOrDefault(k => said != "" && k.ToLowerInvariant().StartsWith(said));
        if (named != null) return named;
        var alias = Scrapers.S("parcels.carriers.aliases." + said);
        if (said != "" && alias != "") return alias;
        // From the number's shape (parcels.carriers.guess), the first that fits.
        foreach (var g in Scrapers.Pairs("parcels.carriers.guess")) if (g.Item2.IsMatch(n)) return g.Item1;
        return Scrapers.S("parcels.carriers.fallback");
    }

    void PollCarriers()
    {
        var due = Numbers().Where(x => { DateTime at; lock (gate) return !manualChecked.TryGetValue(Clean(J.S(x, "number")), out at) || (DateTime.Now - at).TotalMinutes >= Scrapers.N("parcels.carriers.recheckMinutes"); }).Take(Scrapers.N("parcels.carriers.perRun")).ToList();
        if (due.Count == 0) return;
        var tab = FoodService.Web.TabFor("carriers", Scrapers.S("parcels.carriers.home"));
        // Reads the results part of a carrier's page: near where it shows your number if it does, never links, menus, help
        // questions or cookie banners (a help link saying "delivered" is not news about your parcel).
        var script = Scrapers.Js("parcels.carriers.script");
        int wait = Scrapers.N("parcels.carriers.wait"), missingAfter = Scrapers.N("parcels.carriers.missingAfter");
        foreach (var x in due)
        {
            var number = Clean(J.S(x, "number"));
            var carrier = Carrier(J.S(x, "carrier")) != null ? J.S(x, "carrier") : CarrierFor("", number);
            if (J.S(Carrier(carrier), "url") == "") carrier = Scrapers.S("parcels.carriers.fallback"); // a guess with no page of its own
            var color = J.S(Carrier(carrier), "color");
            var key = "manual:" + number;
            lock (gate) manualChecked[number] = DateTime.Now;
            var url = J.S(Carrier(carrier), "url").Replace("{0}", Uri.EscapeDataString(number));
            try
            {
                tab.Call("Page.navigate", J.O("url", url));
                object r = null;
                // Tracking pages fill in after they load: give them up to 20 seconds.
                for (int i = 0; i < wait; i++)
                {
                    System.Threading.Thread.Sleep(1000);
                    try { r = J.Parse(FoodWeb.Run(tab, script + "('" + number + "')")); } catch (Exception) { r = null; }
                    if (r != null && (J.B(r, "found") || J.B(r, "missing") && i >= missingAfter)) break;
                }
                var label = J.S(x, "label") != "" ? J.S(x, "label") : carrier + " parcel";
                if (r == null || !(J.Get(r, "found") is bool) || !(bool)J.Get(r, "found"))
                {
                    // A page that could not be read this once says nothing new: what is known stays.
                    if (Known(key)) continue;
                    Put(key, "manual", "ordered", r != null && J.B(r, "missing") ? "Not found yet" : "No news yet",
                        r != null && J.B(r, "missing") ? carrier + " does not know this number yet: check it, or the carrier" : "Could not read " + carrier + "'s tracking page", label, null, carrier, color, null, number, url, null);
                    continue;
                }
                var head = J.S(r, "head");
                var stage = StageOf("", head);
                if (stage == "ordered") stage = StageOf("", head + " " + J.S(r, "detail"));
                var events = ((J.Get(r, "events") as object[]) ?? new object[0]).Select(Convert.ToString).Select(e => (object)J.O("at", "", "text", e, "stage", StageOf("", e)));
                Put(key, "manual", stage, head.Length > 70 ? head.Substring(0, 70) + "..." : head, J.S(r, "detail"), label, null, carrier, color, J.S(r, "when") != "" ? J.S(r, "when") : null, number, url, events);
            }
            catch (Exception e) { Log.Write("parcels " + carrier + ": " + e.Message); FoodService.Web.DropTab("carriers"); break; }
        }
        try { tab.Call("Page.navigate", J.O("url", "about:blank")); } catch (Exception) { }
        Refresh();
    }
}

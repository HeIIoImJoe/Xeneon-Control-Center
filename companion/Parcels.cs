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
        public DateTime Updated = DateTime.Now, Seen = DateTime.Now;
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
        web.Extras.Add(new FoodWeb.Extra { Name = "parcels: Shop", Wanted = () => shop.Enabled, Run = () => { Poll(shop, PollShop); return Active ? 600 : 1800; } });
        // Gently: parcels change a few times a day, so signed-in sites are read every 10-15 minutes at most.
        web.Extras.Add(new FoodWeb.Extra { Name = "parcels: Amazon", Wanted = () => amazon.Enabled, Run = () => { Poll(amazon, PollAmazon); return Active ? 900 : 2700; } });
        web.Extras.Add(new FoodWeb.Extra { Name = "parcels: carriers", Wanted = () => Numbers().Any(), Run = () => { PollCarriers(); return 60; } });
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
            var list = parcels.Values.Where(p => !hidden.Contains(p.Key))
                .OrderBy(p => p.Stage == "delivered" ? 1 : 0).ThenBy(p => p.Stage == "problem" ? 0 : 1).ThenByDescending(p => Array.IndexOf(steps, p.Stage)).ThenByDescending(p => p.Updated)
                .Select(p => (object)J.O("key", p.Key, "source", p.Source, "carrier", p.Carrier, "color", p.Color, "title", p.Title, "seller", p.Seller, "items", p.Items,
                    "stage", p.Stage, "headline", p.Headline, "detail", p.Detail, "eta", p.Eta, "tracking", p.Tracking, "link", p.Link,
                    "updated", FoodService.Ms(p.Updated), "events", p.Events.ToArray())).ToArray();
            return J.O("parcels", list, "sites", new[] { shop, amazon }.Select(s => J.O("id", s.Id, "name", s.Name, "state", s.Enabled ? s.State : "stopped", "note", s.Note)).ToArray(),
                "numbers", Numbers().Count(), "signingIn", J.Get(FoodService.Web.State(), "signingIn"));
        }
    }

    IEnumerable<object> Numbers() { lock (gate) return manual.Values.SelectMany(x => x).GroupBy(x => Clean(J.S(x, "number"))).Where(g => g.Key != "").Select(g => g.First()).ToList(); }

    static string Clean(string n) { return Regex.Replace(n ?? "", @"\s+", "").ToUpperInvariant(); }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "signin":
                var s = J.S(a, "site") == "amazon" ? amazon : shop;
                lock (gate) { s.Enabled = true; s.State = "signing"; }
                Save();
                FoodService.Web.SignInAt(s == amazon ? "https://www.amazon.co.uk/gp/css/order-history" : "https://shop.com/orders");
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
                FoodService.Web.Extras.ForEach(x => x.Next = DateTime.MinValue);
                return null;
        }
        return base.Do(action, a);
    }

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

    internal static string StageOf(string status, string text)
    {
        var s = (status ?? "") + " " + (text ?? "");
        if (Regex.IsMatch(s, @"attempt|unable to deliver|failed|exception|on hold|held at|return(ed|ing)? to (the )?sender|returned|delay|customs|missed you|sorry we missed|undeliverable|cancel+ed|problem|lost|damaged", RegexOptions.IgnoreCase)) return "problem";
        if (Regex.IsMatch(s, @"\bDELIVERED\b|^delivered|\bdelivered (on|to|at|today|\d)|your (parcel|item|package) (was|has been) delivered|was delivered|been delivered|left (in|at|with|near|by)|handed to|signed for by|collected by you|picked up by you", RegexOptions.IgnoreCase)) return "delivered";
        if (Regex.IsMatch(s, @"ready (for|to) (collect|pick ?up)|available for (collection|pick ?up)|at (the |your )?(pickup|collection|parcel ?shop|locker|post office)|READY_FOR_PICKUP", RegexOptions.IgnoreCase)) return "collect";
        if (Regex.IsMatch(s, @"out for delivery|OUT_FOR_DELIVERY|with (the|your) (courier|driver)|driver is|stops? away|being delivered|loaded (on|onto) (the|a) (van|vehicle)",RegexOptions.IgnoreCase)) return "out";
        if (Regex.IsMatch(s, @"transit|IN_TRANSIT|dispatched|despatched|shipped|on its way|arrived at|depot|hub|sort(ing|ed)|received (by|at)|we've got it|we have your|left the|processed|collected from|handed over|arriving|in the network|accepted|CONFIRMED|ATTEMPTED", RegexOptions.IgnoreCase)) return "transit";
        return "ordered";
    }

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

    const string ShopJs = @"(async()=>{
 const dec=(arr)=>{ const memo={}; const get=(i)=>{ if(typeof i!=='number'||i<0) return null; if(i in memo) return memo[i]; const v=arr[i];
   if(Array.isArray(v)){ if(typeof v[0]==='string'&&/^[A-Z]$/.test(v[0])){ memo[i]=v[0]==='D'?new Date(v[1]).toISOString():null; return memo[i]; } const out=[]; memo[i]=out; for(const x of v) out.push(get(x)); return out; }
   if(v&&typeof v==='object'){ const o={}; memo[i]=o; for(const k of Object.keys(v)) o[arr[+k.slice(1)]]=get(v[k]); return o; }
   memo[i]=v; return v; }; return get(0); };
 const load=async(p)=>{ const r=await fetch(p,{credentials:'include'}); const t=await r.text(); if(!/^\[/.test(t)) return null; return dec(JSON.parse(t.split('\n')[0])); };
 const list=(x)=>{ try{ return x['routes/orders'].data.ordersLoaderData.firstPage.deliveriesOrdersList.nodes||[]; }catch(e){ return null; } };
 const a=await load('/orders/active.data?_routes=routes%2Forders'); const act=a&&list(a);
 if(!act) return JSON.stringify({signedIn:false});
 const p=await load('/orders/past.data?_routes=routes%2Forders'); const past=(p&&list(p))||[];
 const todo=[];
 for(const n of act){
  if(n.__typename==='Order'){ const ds=(n.deliveries&&n.deliveries.nodes)||[]; const color=n.shop&&n.shop.visualTheme&&n.shop.visualTheme.brandSettings&&n.shop.visualTheme.brandSettings.colors&&n.shop.visualTheme.brandSettings.colors.logoDominant;
   if(!ds.length) todo.push({dl:{id:'order-'+n.uuid,status:'PREPARING'},seller:n.shop&&n.shop.name,items:n.totalItemCount,color});
   for(const dl of ds) todo.push({dl,seller:(n.shop&&n.shop.name)||dl.sellerName,items:n.totalItemCount,color}); }
  else if(n.__typename==='Delivery') todo.push({dl:n});
 }
 for(const n of past){ const dl=n.__typename==='Delivery'?n:((n.deliveries&&n.deliveries.nodes)||[])[0]; if(dl&&dl.deliveredAt&&Date.now()-Date.parse(dl.deliveredAt)<18*36e5) todo.push({dl,seller:n.shop&&n.shop.name}); }
 const out=[];
 for(const x of todo.slice(0,12)){
  let d=x.dl;
  if(d.tracker!==null&&d.id&&!/^order-/.test(d.id)){ try{ const r=await load('/deliveries/'+encodeURIComponent(d.id)+'.data'); const got=r&&r['routes/deliveries.$id']&&r['routes/deliveries.$id'].data.delivery; if(got) d=got; }catch(e){} }
  const tr=d.tracker||{}, ci=tr.carrierInfo||{}, th=ci.brandTheme||{};
  out.push({id:String(d.id||x.dl.id), name:d.customName||d.name||null, seller:d.sellerName||x.seller||null, status:d.status||'', mailClass:d.mailClass||null,
   eta:d.etaInfo&&d.etaInfo.formattedEtaDateAndTime||null, deliveredAt:d.deliveredAt||null, carrier:ci.name||null, color:th.primaryBackgroundColor||x.color||null,
   tracking:tr.trackingCode||null, link:tr.trackingUrl||(/^order-/.test(String(d.id))?'https://shop.com/orders':'https://shop.com/deliveries/'+encodeURIComponent(d.id)), items:x.items||0,
   events:((d.events&&d.events.nodes)||d.summaryEvents||[]).slice(0,6).map(e=>({at:e.formattedHappenedAt,text:e.message,status:e.status,where:e.location&&e.location.description})),
   exceptions:(d.exceptions||[]).map(e=>e&&(e.message||e.title)||'').filter(Boolean).slice(0,2)});
 }
 return JSON.stringify({signedIn:true, parcels:out});
})()";

    void PollShop()
    {
        var tab = FoodService.Web.TabFor("shop", "https://shop.com/robots.txt");
        var r = J.Parse(FoodWeb.Run(tab, ShopJs));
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
            var detail = exception ?? (first != null ? J.S(first, "text") + (J.S(first, "where") != "" && J.S(first, "where") != "GB" ? ", " + J.S(first, "where") : "") : (J.S(x, "carrier") == "" ? "Waiting for tracking details" : ""));
            var title = J.S(x, "name") != "" ? J.S(x, "name") : J.S(x, "seller") != "" ? J.S(x, "seller") : "Shop order";
            Put(key, "shop", stage, headline, detail, title, J.S(x, "seller"), J.S(x, "carrier") != "" ? J.S(x, "carrier") + (J.S(x, "mailClass") != "" ? "" : "") : null,
                ColorOf(J.S(x, "color")), J.S(x, "eta") != "" ? J.S(x, "eta") : null, J.S(x, "tracking"), J.S(x, "link"),
                events.Select(e => J.O("at", J.S(e, "at"), "text", J.S(e, "text"), "stage", StageOf(J.S(e, "status").Replace('_', ' '), J.S(e, "text")))), (int)J.N(x, "items"));
            if (J.S(x, "mailClass") != "") lock (gate) parcels[key].Carrier = J.S(x, "mailClass");
        }
        Forget("shop:", live);
    }

    // "#CF0014FF" -> "#CF0014"
    static string ColorOf(string c) { return Regex.IsMatch(c ?? "", "^#[0-9A-Fa-f]{6}") ? c.Substring(0, 7) : null; }

    static string Nice(string status, string stage)
    {
        switch (stage)
        {
            case "delivered": return "Delivered";
            case "out": return "Out for delivery";
            case "collect": return "Ready to collect";
            case "transit": return "On its way";
            case "problem": return Regex.IsMatch(status ?? "", "RETURN", RegexOptions.IgnoreCase) ? "Returned to sender" : Regex.IsMatch(status ?? "", "ATTEMPT", RegexOptions.IgnoreCase) ? "Delivery attempted" : "Needs a look";
            default: return "Preparing";
        }
    }

    // ---------- Amazon: Your Orders, as the page shows it (Amazon unlocks the list inside the page) ----------

    const string AmazonListJs = @"(()=>{
 if(/\/ap\/signin/.test(location.href)) return JSON.stringify({signedIn:false});
 const cards=[...document.querySelectorAll('.order-card, .js-order-card')];
 if(!cards.length) return JSON.stringify({signedIn: !document.querySelector('#ap_email, input[name=email]'), parcels:[]});
 const txt=e=>e?e.innerText.replace(/\s+/g,' ').trim():'';
 const out=[];
 for(const c of cards){
  const boxes=[...c.querySelectorAll('.delivery-box')];
  const shipments=boxes.length?boxes.map(b=>b.closest('.a-box, .shipment, [class*=shipment]')||c):[c];
  shipments.forEach((s,i)=>{
   const status=txt(s.querySelector('.delivery-box__primary-text, .yohtmlc-shipment-status-primaryText'));
   if(!status) return;
   const titles=[...s.querySelectorAll('.yohtmlc-product-title')].map(txt).filter(Boolean);
   const a=s.querySelector('a[href*=""progress-tracker""], a[href*=""ship-track""]');
   const href=a?a.href:'';
   const id=(href.match(/shipmentId=([^&]+)/)||[])[1]||(href.match(/orderId=([^&]+)/)||[])[1]+'-'+i||titles[0];
   out.push({id, status, sub:txt(s.querySelector('.delivery-box__secondary-text, .yohtmlc-shipment-status-secondaryText')), title:titles[0]||'Amazon parcel', items:titles.length, href});
  });
 }
 return JSON.stringify({signedIn:true, parcels:out.slice(0,15)});
})()";

    // The tracking page, read only above the delivery address.
    const string AmazonTrackJs = @"(()=>{
 const lines=document.body.innerText.split('\n').map(s=>s.trim()).filter(s=>s&&s.length<160);
 const stop=lines.findIndex(s=>/^(Add delivery instructions|Delivery Address|Shipping Address|Delivery address)/i.test(s));
 const top=lines.slice(0, stop>0?stop:40);
 const steps=/^(Ordered|Dispatched|Shipped|Out for delivery|Delivered|See all updates)$/i;
 const i=top.findIndex(s=>/^(Arriving|Now arriving|Delivered|Out for delivery|Dispatched|Now expected|Running late|Delivery attempted|Undeliverable|Your package|Package)/i.test(s));
 const head=i>=0?top[i]:'';
 const latest=top.slice(i+1).find(s=>!steps.test(s)&&s.length>10&&!/^(Tracking ID|Delivery By|Delivered by|Carrier|Shipped with)/i.test(s))||'';
 const by=(top.find(s=>/^(Delivery By|Delivered by|Shipped with|Carrier)\b/i.test(s))||'').replace(/^(Delivery By|Delivered by|Shipped with|Carrier:?)\s*/i,'');
 const tid=(top.find(s=>/^Tracking ID/i.test(s))||'').replace(/^Tracking ID:?\s*/i,'');
 return JSON.stringify({head, latest, by, tid});
})()";

    void PollAmazon()
    {
        var tab = FoodService.Web.TabFor("amazon", "https://www.amazon.co.uk/robots.txt");
        try
        {
            FoodWeb.Load(tab, "https://www.amazon.co.uk/your-orders/orders");
            System.Threading.Thread.Sleep(2500); // the list unlocks itself just after the page loads
            var r = J.Parse(FoodWeb.Run(tab, AmazonListJs));
            if (!(J.Get(r, "signedIn") is bool) || !(bool)J.Get(r, "signedIn")) { Mark(amazon, "signedOut", "Sign in again to follow Amazon parcels"); return; }
            Mark(amazon, "on", null);
            var today = DateTime.Now.ToString("d MMMM", System.Globalization.CultureInfo.GetCultureInfo("en-GB"));
            var live = new HashSet<string>();
            int looked = 0;
            foreach (var x in (J.Get(r, "parcels") as object[]) ?? new object[0])
            {
                var status = J.S(x, "status");
                var delivered = Regex.IsMatch(status, @"^Delivered", RegexOptions.IgnoreCase);
                if (delivered && !Regex.IsMatch(status, "today|" + Regex.Escape(today), RegexOptions.IgnoreCase)) continue; // older deliveries
                if (Regex.IsMatch(status, @"^(Return|Refund|Cancelled)", RegexOptions.IgnoreCase)) continue;
                var key = "amazon:" + J.S(x, "id");
                live.Add(key);
                var stage = delivered ? "delivered" : StageOf("", status + " " + J.S(x, "sub"));
                if (stage == "ordered" && Regex.IsMatch(status, @"^Arriving", RegexOptions.IgnoreCase)) stage = "transit";
                string detail = J.S(x, "sub"), carrier = null, tracking = null;
                bool readTrack = false;
                // Today's parcels: the tracking page says whether it is out for delivery, and what happened last.
                if (!delivered && looked < 3 && J.S(x, "href") != "" && Regex.IsMatch(status, "today|tomorrow|out for delivery", RegexOptions.IgnoreCase))
                {
                    looked++;
                    try
                    {
                        FoodWeb.Load(tab, J.S(x, "href"));
                        System.Threading.Thread.Sleep(1500);
                        var t = J.Parse(FoodWeb.Run(tab, AmazonTrackJs));
                        if (J.S(t, "latest") != "") { detail = J.S(t, "latest"); readTrack = true; }
                        if (J.S(t, "by") != "") carrier = J.S(t, "by");
                        if (J.S(t, "tid") != "") tracking = J.S(t, "tid");
                        var deeper = StageOf("", J.S(t, "head") + " " + J.S(t, "latest"));
                        if (deeper == "out" || deeper == "problem" || deeper == "delivered") stage = deeper;
                    }
                    catch (Exception e) { Log.Write("parcels amazon tracking page: " + e.Message); }
                }
                // A tracking page not read this time keeps the last thing it said, rather than going back to the list's words.
                lock (gate) { Parcel old; if (!readTrack && parcels.TryGetValue(key, out old) && old.Stage == stage && old.Headline == status && old.Detail != "") { detail = old.Detail; carrier = carrier ?? old.Carrier; } }
                var when = Regex.Match(status, @"^(?:Now )?(?:Arriving|expected|Delivered)\s+(.+)$", RegexOptions.IgnoreCase);
                Put(key, "amazon", stage, status, detail, J.S(x, "title"), "Amazon", carrier ?? "Amazon", "#ff9900", when.Success ? when.Groups[1].Value : null, tracking, J.S(x, "href"),
                    detail != "" ? new[] { J.O("at", "", "text", detail, "stage", stage) } : null, (int)J.N(x, "items"));
            }
            Forget("amazon:", live);
        }
        finally
        {
            try { FoodWeb.Load(tab, "https://www.amazon.co.uk/robots.txt"); } catch (Exception) { } // a heavy page is not left open
        }
    }

    // ---------- Tracking numbers added by hand: each carrier's own tracking page ----------

    static readonly Dictionary<string, string> Pages = new Dictionary<string, string> {
        { "Royal Mail", "https://www.royalmail.com/track-your-item#/tracking-results/{0}" },
        { "Parcelforce", "https://www.parcelforce.com/track-trace?trackNumber={0}" },
        { "DPD", "https://track.dpd.co.uk/parcels/{0}" },
        { "DPD Local", "https://track.dpdlocal.co.uk/parcels/{0}" },
        { "Evri", "https://www.evri.com/track/parcel/{0}/details" },
        { "UPS", "https://www.ups.com/track?loc=en_GB&tracknum={0}" },
        { "Yodel", "https://www.yodel.co.uk/tracking/{0}" },
        { "DHL", "https://www.dhl.com/gb-en/home/tracking/tracking-parcel.html?submit=1&tracking-id={0}" },
        { "InPost", "https://inpost.co.uk/tracking/?number={0}" },
        { "FedEx", "https://www.fedex.com/fedextrack/?trknbr={0}" } };
    static readonly Dictionary<string, string> Colors = new Dictionary<string, string> {
        { "Royal Mail", "#da202a" }, { "Parcelforce", "#e20613" }, { "DPD", "#dc0032" }, { "DPD Local", "#dc0032" }, { "Evri", "#007bc4" }, { "UPS", "#ffb500" },
        { "Yodel", "#6dbb00" }, { "DHL", "#ffcc00" }, { "InPost", "#ffcd00" }, { "FedEx", "#4d148c" } };

    // From what you typed ("dpd", "royal mail") or else from the number's shape.
    static string CarrierFor(string said, string n)
    {
        said = (said ?? "").Trim().ToLowerInvariant();
        var named = Pages.Keys.FirstOrDefault(k => k.ToLowerInvariant() == said) ?? Pages.Keys.FirstOrDefault(k => said != "" && k.ToLowerInvariant().StartsWith(said));
        if (named != null) return named;
        if (said == "hermes") return "Evri";
        if (Regex.IsMatch(n, @"^1Z[0-9A-Z]{16}$")) return "UPS";
        if (Regex.IsMatch(n, @"^[A-Z]{2}\d{9}GB$")) return "Royal Mail";
        if (Regex.IsMatch(n, @"^(PB|PBT)[A-Z0-9]{8,}$|^[A-Z]{2}\d{7}$")) return "Parcelforce";
        if (Regex.IsMatch(n, @"^JD\d{16}$|^JJD\d+")) return "Yodel";
        if (Regex.IsMatch(n, @"^H[0-9A-Z]{15}$|^\d{16}$|^[A-Z0-9]{2}\d{14}$")) return "Evri";
        if (Regex.IsMatch(n, @"^\d{14}$|^\d{10}$|^15\d{12}$")) return n.Length == 10 ? "DHL" : "DPD";
        if (Regex.IsMatch(n, @"^\d{12}$|^\d{15}$")) return "FedEx";
        if (Regex.IsMatch(n, @"^\d{24}$|^\d{22}$")) return "InPost";
        return "Royal Mail";
    }

    // Reads the results part of a carrier's page: near where it shows your number if it does, never links, menus, help
    // questions or cookie banners (a help link saying "delivered" is not news about your parcel).
    const string CarrierJs = @"((num)=>{
 const bad='a,button,nav,header,footer,form,label,select,option,details,summary,[role=dialog],[class*=cookie i],[id*=cookie i],[class*=faq i],[class*=accordion i],[class*=help i],[class*=banner i],[aria-hidden=true],script,style,noscript';
 const main=document.querySelector('main,[role=main],#main-content')||document.body;
 let root=main;
 const w=document.createTreeWalker(main,NodeFilter.SHOW_TEXT); let hit=null;
 for(let n=w.nextNode();n;n=w.nextNode()) if(n.nodeValue.replace(/\s+/g,'').toUpperCase().includes(num)&&!n.parentElement.closest('input,textarea,'+bad)){ hit=n.parentElement; break; }
 if(hit){ root=hit; while(root.parentElement&&root!==main&&root.innerText.length<400) root=root.parentElement; }
 const lines=[]; const w2=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
 for(let n=w2.nextNode();n;n=w2.nextNode()){ const el=n.parentElement; if(!el||el.closest(bad)||!el.offsetParent&&getComputedStyle(el).position!=='fixed') continue; const s=n.nodeValue.replace(/\s+/g,' ').trim(); if(!s||s.length>=180||/\?$/.test(s)) continue; if(lines.length&&/\b(on|at|by|to|from|in|until|between|and)$|[,:]$/i.test(lines[lines.length-1])&&s.length<60) lines[lines.length-1]+=' '+s; else lines.push(s); }
 if(/error|problem completing|not (been )?found|couldn.t find|could not find|no (results|information)|check (the|your) (number|reference)|invalid/i.test(lines.slice(0,12).join(' '))&&!hit) return JSON.stringify({found:false, missing:true});
 const rx=/delivered|out for delivery|in transit|on its way|on the way|dispatched|despatched|we've got it|we have your|arrived at|at (the|our) (depot|hub)|ready (to|for) collect|attempted|we missed|sorry we missed|returned|on hold|delayed|expected|due|collected|handed|received|label (created|printed)|awaiting|processing|sorting|left at|left in|left with|safe ?place/i;
 const skip=/cookie|privacy|sign in|log in|track another|help|contact|accept|reject|terms|menu|search/i;
 const i=lines.findIndex(s=>rx.test(s)&&!skip.test(s)&&s.length>5);
 if(i<0) return JSON.stringify({found:false, title:document.title});
 const rest=lines.slice(i+1).filter(s=>!skip.test(s)).slice(0,10);
 const when=rest.find(s=>/\b(today|tomorrow|mon|tue|wed|thu|fri|sat|sun)\w*\b|\d{1,2}[\/\-\s](\d{1,2}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(s))||'';
 return JSON.stringify({found:true, head:lines[i], detail:rest.find(s=>rx.test(s)&&s!==lines[i])||rest[0]||'', when, events:lines.slice(i, i+24).filter(s=>rx.test(s)&&!skip.test(s)).slice(0,6)});
})";

    void PollCarriers()
    {
        var due = Numbers().Where(x => { DateTime at; lock (gate) return !manualChecked.TryGetValue(Clean(J.S(x, "number")), out at) || (DateTime.Now - at).TotalMinutes >= 15; }).Take(2).ToList();
        if (due.Count == 0) return;
        var tab = FoodService.Web.TabFor("carriers", "https://www.royalmail.com/robots.txt");
        foreach (var x in due)
        {
            var number = Clean(J.S(x, "number"));
            var carrier = Pages.ContainsKey(J.S(x, "carrier")) ? J.S(x, "carrier") : CarrierFor("", number);
            var key = "manual:" + number;
            lock (gate) manualChecked[number] = DateTime.Now;
            var url = string.Format(Pages[carrier], Uri.EscapeDataString(number));
            try
            {
                tab.Call("Page.navigate", J.O("url", url));
                object r = null;
                // Tracking pages fill in after they load: give them up to 20 seconds.
                for (int i = 0; i < 20; i++)
                {
                    System.Threading.Thread.Sleep(1000);
                    try { r = J.Parse(FoodWeb.Run(tab, CarrierJs + "('" + number + "')")); } catch (Exception) { r = null; }
                    if (r != null && (J.B(r, "found") || J.B(r, "missing") && i >= 8)) break;
                }
                var label = J.S(x, "label") != "" ? J.S(x, "label") : carrier + " parcel";
                if (r == null || !(J.Get(r, "found") is bool) || !(bool)J.Get(r, "found"))
                {
                    Put(key, "manual", "ordered", r != null && J.B(r, "missing") ? "Not found yet" : "No news yet",
                        r != null && J.B(r, "missing") ? carrier + " does not know this number yet: check it, or the carrier" : "Could not read " + carrier + "'s tracking page", label, null, carrier, Colors[carrier], null, number, url, null);
                    continue;
                }
                var head = J.S(r, "head");
                var stage = StageOf("", head);
                if (stage == "ordered") stage = StageOf("", head + " " + J.S(r, "detail"));
                var events = ((J.Get(r, "events") as object[]) ?? new object[0]).Select(Convert.ToString).Select(e => (object)J.O("at", "", "text", e, "stage", StageOf("", e)));
                Put(key, "manual", stage, head.Length > 70 ? head.Substring(0, 70) + "..." : head, J.S(r, "detail"), label, null, carrier, Colors[carrier], J.S(r, "when") != "" ? J.S(r, "when") : null, number, url, events);
            }
            catch (Exception e) { Log.Write("parcels " + carrier + ": " + e.Message); FoodService.Web.DropTab("carriers"); break; }
        }
        try { tab.Call("Page.navigate", J.O("url", "about:blank")); } catch (Exception) { }
        Refresh();
    }
}

// IT troubleshooting: admin links (with each customer's own), quick-fix guides, one-tap network tools, the SMTP test
// for scan-to-email and SNMP sign-ins. No Microsoft sign-in and nothing read from any portal: links open in the
// browser on the PC, and the tools run once, when tapped (companion\ItNet.cs).

/* ---------- Links ---------- */

const IT_LINK_GROUPS = [
  ['m365', 'Microsoft 365', [
    ['Admin center', 'https://admin.cloud.microsoft/'],
    ['Users', 'https://admin.cloud.microsoft/#/users'],
    ['Licenses', 'https://admin.cloud.microsoft/#/licenses'],
    ['Service health', 'https://admin.cloud.microsoft/#/servicehealth'],
    ['Message center', 'https://admin.cloud.microsoft/#/MessageCenter'],
    ['Entra (users and sign-ins)', 'https://entra.microsoft.com/'],
    ['Exchange', 'https://admin.exchange.microsoft.com/'],
    ['Message trace', 'https://admin.exchange.microsoft.com/#/messagetrace'],
    ['Teams', 'https://admin.teams.microsoft.com/'],
    ['SharePoint', 'https://admin.microsoft.com/sharepoint'],
    ['Intune', 'https://intune.microsoft.com/'],
    ['Defender', 'https://security.microsoft.com/'],
    ['Quarantine', 'https://security.microsoft.com/quarantine'],
    ['Purview', 'https://purview.microsoft.com/']
  ]],
  ['azure', 'Azure', [
    ['Portal', 'https://portal.azure.com/'],
    ['Service health (your subscriptions)', 'https://portal.azure.com/#view/Microsoft_Azure_Health/AzureHealthBrowseBlade/~/serviceIssues'],
    ['Public status', 'https://azure.status.microsoft/status'],
    ['Virtual machines', 'https://portal.azure.com/#browse/Microsoft.Compute%2FVirtualMachines'],
    ['Resource groups', 'https://portal.azure.com/#browse/resourcegroups'],
    ['Cost management', 'https://portal.azure.com/#view/Microsoft_Azure_CostManagement/Menu/~/overview'],
    ['Pricing calculator', 'https://azure.microsoft.com/pricing/calculator/']
  ]],
  ['partner', 'Partner', [
    ['Partner Center', 'https://partner.microsoft.com/dashboard/home'],
    ['Partner Center: Customers', 'https://partner.microsoft.com/en-us/dashboard/commerce2/customers/list'],
    ['Lighthouse', 'https://lighthouse.microsoft.com/']
  ]],
  ['fix', 'Troubleshooting', [
    ['Microsoft connectivity analyzer', 'https://testconnectivity.microsoft.com/'],
    ['Message header analyzer', 'https://mha.azurewebsites.net/'],
    ['My sign-ins', 'https://mysignins.microsoft.com/'],
    ['Password reset', 'https://passwordreset.microsoftonline.com/'],
    ['Delisting from Microsoft\'s block list', 'https://sender.office.com/'],
    ['MXToolbox', 'https://mxtoolbox.com/'],
    ['DNS propagation', 'https://www.whatsmydns.net/'],
    ['SSL Labs test', 'https://www.ssllabs.com/ssltest/'],
    ['VirusTotal', 'https://www.virustotal.com/'],
    ['Have I Been Pwned', 'https://haveibeenpwned.com/'],
    ['Downdetector', 'https://downdetector.co.uk/']
  ]]
];

// "Name, value" per line.
const itPairs = (text, test) => String(text || '').split('\n').map((line) => {
  const at = line.indexOf(','), name = at > 0 ? line.slice(0, at).trim() : '', value = (at > 0 ? line.slice(at + 1) : line).trim();
  return test.test(value) ? [name || value.replace(/^https?:\/\//, ''), value] : null;
}).filter(Boolean);
const IT_DOMAIN = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i;

// A customer's admin pages, addressed by their domain. They open for whoever the PC's browser is signed in as, so
// your delegated (partner) roles decide what you can do there.
function itCustomerSheet(name, domain) {
  const d = encodeURIComponent(domain);
  const link = (title, url) => ({ title, icon: 'open', tap: () => itOpen(url) });
  return openSheet(name, async () => [
    { heading: domain, note: 'Opens in the browser on your PC' },
    link('Microsoft 365 admin center', 'https://admin.cloud.microsoft/?delegatedOrg=' + d),
    link('Exchange admin', 'https://admin.exchange.microsoft.com/?delegatedOrg=' + d),
    link('Teams admin', 'https://admin.teams.microsoft.com/?delegatedOrg=' + d),
    link('Entra', 'https://entra.microsoft.com/' + d),
    link('Azure portal', 'https://portal.azure.com/' + d),
    link('Intune', 'https://intune.microsoft.com/' + d),
    { title: 'Defender', sub: 'Looks up the tenant ID first', icon: 'open', tap: async () => {
      const r = await act('it', 'net.tenant', { host: domain });
      const id = r && r.rows && r.rows[0] && r.rows[0].name === 'Tenant ID' ? r.rows[0].detail : '';
      if (id) itOpen('https://security.microsoft.com/?tid=' + id); else toast('No Microsoft 365 tenant found for ' + domain + '.');
    } },
    { heading: 'Check' },
    { title: 'Email records', sub: 'MX, SPF, DKIM, DMARC and tenant ID', icon: 'gauge', tap: () => itToolsPop(domain, 'net.mail') },
    { title: 'SMTP test to this domain', sub: 'Scan-to-email and relay settings', icon: 'gauge', tap: () => itSmtpPop('@' + domain) }
  ]);
}

const itLinksPicked = {}; // tile id -> group showing

// How often each link was opened from this screen, kept in this browser only: name and address -> count.
const IT_USED = 'cc-it-links';
const itUsed = () => { try { return JSON.parse(localStorage.getItem(IT_USED)) || {}; } catch (e) { return {}; } };
function itUse(key) {
  const used = itUsed();
  used[key] = (used[key] || 0) + 1;
  const keep = Object.entries(used).sort((a, b) => b[1] - a[1]).slice(0, 100);
  if (!keep.some(([k]) => k === key)) keep.push([key, used[key]]);
  try { localStorage.setItem(IT_USED, JSON.stringify(Object.fromEntries(keep))); } catch (e) { /* no storage: it just does not learn */ }
}
const IT_USED_FROM = 4; // different links opened before "Used most" shows

TYPES.itlinks = {
  fields: [['label', 'Title', 'text'],
    ['customers', 'Customers, one per line: "Contoso, contoso.com" (kept in this layout only, never in shared packs)', 'textarea'],
    ['links', 'Your own links, one per line: "Ticket system, https://helpdesk.example.com"', 'textarea']],
  compact: { label: 'Admin links', icon: 'open', when: (s) => s.w <= 3 && s.h <= 2, summary: () => 'Tap to open' },
  build(t, node, spot) {
    const customers = itPairs(t.customers, IT_DOMAIN), own = itPairs(t.links, /^https?:\/\/\S+$/i);
    const groups = [
      ...(customers.length ? [['customers', 'Customers', customers]] : []),
      ...(own.length ? [['own', 'Mine', own]] : []),
      ...IT_LINK_GROUPS
    ];
    // The links opened most, once there are a few to go by. Last, so a tile opens on the group it always did. Customers
    // are never counted: their names stay in the layout.
    const used = itUsed(), most = groups.filter((g) => g[0] !== 'customers').flatMap(([id, , rows]) => rows.map(([name, value]) => [name, value, id])).filter(([name, value]) => used[name + '\t' + value])
      .sort((a, b) => used[b[0] + '\t' + b[1]] - used[a[0] + '\t' + a[1]]).slice(0, 12);
    if (most.length >= IT_USED_FROM) groups.push(['used', 'Used most', most]);
    let group = groups.some((g) => g[0] === itLinksPicked[t.id]) ? itLinksPicked[t.id] : groups[0][0];
    // A two-row tile has no room for tabs and links both, and a More tab beside a "+N more" button said the same
    // thing twice: it shows the links of every group (the picked one first) and one "+N more" for the rest.
    const small = spot.h <= 2;
    const body = h('div.itBody.itLinks');
    const link = (id, name, value, from) => h('button.itLink', { 'data-group': from || '', onclick: () => { if (id === 'customers') return itCustomerSheet(name, value); itUse(name + '\t' + value); return itOpen(value); } },
      h('b', null, name), id === 'customers' ? h('span.sub', null, value) : null);
    const draw = () => {
      const shown = small ? [...groups.filter((g) => g[0] === group), ...groups.filter((g) => g[0] !== group)] : groups.filter((g) => g[0] === group);
      const once = new Set();
      body.replaceChildren(...shown.flatMap(([id, title, rows]) => rows.filter(([name, value]) => !once.has(name + '\t' + value) && once.add(name + '\t' + value)).map(([name, value, from]) => link(from || id, name, value, small ? title : ''))));
      body.scrollTop = 0;
      body.classList.toggle('few', !small && group === 'used');
      // Whole rows of links only (it.js): the rest go into a "+N more" button.
      itFitGrid(body, small ? 'Admin links' : groups.find((g) => g[0] === group)[1], (n) => n.querySelector('b').textContent);
    };
    const tabs = h('div.itTabs.noSwipe', null, groups.map(([id, name]) => h('button.itTab' + (id === group ? '.on' : ''), { onclick: (e) => {
      group = itLinksPicked[t.id] = id;
      tabs.querySelectorAll('.itTab').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
      draw();
      itFitTabs(tabs);
    } }, name)));
    node.classList.add('itTile');
    node.classList.toggle('small', small);
    node.append(itHead('open', t.label || 'Admin links'), ...(small ? [] : [tabs]), body);
    if (!small) itFitTabs(tabs);
    draw();
    return () => {};
  }
};

/* ---------- Quick fixes ---------- */

// Each step: [what to do, command to copy (optional), link (optional)].
const IT_GUIDES = [
  ['internet', 'No internet or network', [
    ['Run "My connection" under Troubleshoot: it shows which step fails.'],
    ['An address starting 169.254 means DHCP did not answer: check cable or Wi-Fi, then renew.', 'ipconfig /release; ipconfig /renew'],
    ['Gateway replies but names do not resolve: clear the cache and try another DNS server.', 'ipconfig /flushdns'],
    ['Still broken on one PC only: reset the network stack (as administrator, then restart).', 'netsh winsock reset; netsh int ip reset'],
    ['Check for a leftover proxy.', 'netsh winhttp show proxy']]],
  ['scan', 'Scan-to-email or app cannot send', [
    ['Run the SMTP test with the same From, To, server and port as the device.'],
    ['Direct send (no sign-in): server is the domain\'s MX, port 25, and it can only reach your own domain. SPF should include your public IP.'],
    ['Error 5.7.68: the tenant rejects direct send.', 'Get-OrganizationConfig | Select RejectDirectSend'],
    ['Relay to outside addresses: add a connector in Exchange for your public IP.', '', 'https://admin.exchange.microsoft.com/#/connectors'],
    ['SMTP AUTH (smtp.office365.com, port 587): it must be on for that mailbox. Microsoft is retiring password sign-in here, so prefer a connector for devices.', 'Get-CASMailbox user@domain.com | Select SmtpClientAuthenticationDisabled'],
    ['Old devices that cannot do TLS 1.2 will fail on 587: use direct send or a local relay.'],
    ['Port 25 does not connect: the internet provider blocks it.', 'Test-NetConnection smtp.office365.com -Port 587']]],
  ['mail', 'Mail not arriving', [
    ['Trace it: did it reach the tenant, and what happened?', '', 'https://admin.exchange.microsoft.com/#/messagetrace'],
    ['Look in quarantine.', '', 'https://security.microsoft.com/quarantine'],
    ['Check MX, SPF, DKIM and DMARC with "Mail records".'],
    ['Check the mailbox\'s rules and forwarding, and that it is not full.'],
    ['Read the bounce: paste its headers into the analyzer.', '', 'https://mha.azurewebsites.net/']]],
  ['outlook', 'Outlook will not open or keeps asking for a password', [
    ['Try safe mode: if it opens, disable add-ins.', 'outlook.exe /safe'],
    ['Close Office, then remove the saved Office credentials and sign in again.', 'control /name Microsoft.CredentialManager'],
    ['Make a new mail profile.', 'control mlcfg32.cpl'],
    ['Check the device is joined and has a sign-in token.', 'dsregcmd /status'],
    ['Compare with Outlook on the web: if that fails too, it is the account or the service.', '', 'https://outlook.office.com/']]],
  ['signin', 'Cannot sign in or MFA problems', [
    ['Read the sign-in log for the exact error code and which policy blocked it.', '', 'https://entra.microsoft.com/#view/Microsoft_AAD_IAM/SignInEventsV3Blade'],
    ['Check the PC clock: more than a few minutes out breaks sign-ins.', 'w32tm /resync'],
    ['Lost or new phone: require the user to register MFA again, from their authentication methods.', '', 'https://entra.microsoft.com/'],
    ['Stale tickets on a domain PC.', 'klist purge'],
    ['Try a private browser window to rule out cached sessions.']]],
  ['teams', 'Teams misbehaving', [
    ['Quit Teams fully from the tray and start it again.'],
    ['Reset it: Settings, Apps, Microsoft Teams, Advanced options, Reset.', 'start ms-settings:appsfeatures'],
    ['Audio or camera: check Windows privacy settings and the device chosen inside Teams.', 'start ms-settings:privacy-webcam'],
    ['Test the Teams website to separate the app from the account.', '', 'https://teams.microsoft.com/']]],
  ['onedrive', 'OneDrive not syncing', [
    ['Check the cloud icon for the named file or error; long paths and locked files are the usual cause.'],
    ['Reset sync (files are kept).', '& "$env:LOCALAPPDATA\\Microsoft\\OneDrive\\onedrive.exe" /reset'],
    ['Check free disk space and the user\'s OneDrive quota.']]],
  ['printer', 'Printer offline or jobs stuck', [
    ['Ping the printer, or find it with "Find devices".'],
    ['Check port 9100 with "Ports".'],
    ['Clear a stuck queue (as administrator).', 'Stop-Service spooler; Remove-Item "$env:SystemRoot\\System32\\spool\\PRINTERS\\*"; Start-Service spooler'],
    ['Give the printer a fixed address (DHCP reservation) if it keeps moving.'],
    ['Add an SNMP monitor to see toner and paper state.']]],
  ['slow', 'Slow PC', [
    ['"PC health" shows uptime, disk space and a waiting restart.'],
    ['Look for what is using CPU, memory or disk.', 'taskmgr'],
    ['Reliability history shows crashes and failed updates by day.', 'perfmon /rel'],
    ['Repair Windows files (as administrator).', 'DISM /Online /Cleanup-Image /RestoreHealth; sfc /scannow']]],
  ['rdp', 'Remote Desktop will not connect', [
    ['Check port 3389 with "Ports".', 'Test-NetConnection SERVER -Port 3389'],
    ['On the server: Remote Desktop on, and the user allowed.', 'start ms-settings:remotedesktop'],
    ['A network profile set to Public often blocks it in the firewall.', 'Get-NetConnectionProfile'],
    ['Saved wrong password: remove the TERMSRV entry.', 'control /name Microsoft.CredentialManager']]],
  ['azurevm', 'Azure VM unreachable', [
    ['Check Azure service health for your region.', '', 'https://portal.azure.com/#view/Microsoft_Azure_Health/AzureHealthBrowseBlade/~/serviceIssues'],
    ['Is the VM running (not just stopped or deallocated)?'],
    ['Network security group: is the port allowed from your public IP? Use "Effective security rules".'],
    ['Boot diagnostics shows the console if Windows or Linux is stuck.'],
    ['Reset RDP or SSH settings from the VM\'s Help section.']]],
  ['web', 'Website or certificate error', [
    ['Run "Web check" and "Certificate".'],
    ['Expired or wrong name: renew or rebind the certificate, including the intermediate.'],
    ['Works elsewhere but not here: clear DNS and check the hosts file.', 'ipconfig /flushdns; notepad $env:SystemRoot\\System32\\drivers\\etc\\hosts']]],
  ['policy', 'Group Policy or drive mappings missing', [
    ['Refresh and see what applied.', 'gpupdate /force; gpresult /r'],
    ['Check the PC can reach the domain controller and its DNS points at it.', 'nltest /dsgetdc:$env:USERDNSDOMAIN']]]
];
// Where a down monitor or a status entry should start.
const IT_GUIDE_FOR = { ping: 'internet', tcp: 'rdp', http: 'web', dns: 'internet', tls: 'web', snmp: 'printer', m365: 'mail', azure: 'azurevm' };

function itGuidePop(start) {
  const pop = popup('Quick fixes');
  const list = h('div.itGuideList'), steps = h('div.itGuideSteps');
  const show = (id) => {
    const [, title, rows] = IT_GUIDES.find((g) => g[0] === id) || IT_GUIDES[0];
    list.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
    steps.replaceChildren(h('b', null, title), ...rows.map(([text, command, url], i) => h('div.itStep', null, h('span.itNum', null, String(i + 1)),
      h('div', null, h('span', null, text),
        command ? h('button.itCmd', { onclick: () => itCopy(command) }, command) : null,
        url ? h('button.itTab', { onclick: () => itOpen(url) }, 'Open on PC') : null))));
    steps.scrollTop = 0;
  };
  list.append(...IT_GUIDES.map(([id, title]) => h('button.itRow', { 'data-id': id, onclick: () => show(id) }, h('b', null, title))));
  pop.body.append(h('div.itGuide', null, list, steps));
  show(IT_GUIDES.some((g) => g[0] === start) ? start : IT_GUIDES[0][0]);
}

/* ---------- One-tap tools ---------- */

// [action, button, needs a host or domain]
const IT_TOOLS = [
  ['net.connect', 'My connection', false], ['net.pc', 'PC health', false], ['net.wifi', 'Wi-Fi signal', false], ['net.find', 'Find devices', false],
  ['net.trace', 'Trace route', true], ['net.ports', 'Ports', true], ['net.web', 'Web check', true], ['net.cert', 'Certificate', true], ['net.mail', 'Mail records', true]
];
const IT_WINDOWS = [['events', 'Event Viewer'], ['services', 'Services'], ['devices', 'Device Manager'], ['network', 'Network adapters'], ['tasks', 'Task Manager'],
  ['reliability', 'Reliability history'], ['disks', 'Disk Management'], ['printers', 'Printers'], ['programs', 'Programs'], ['credentials', 'Credentials'], ['updates', 'Windows Update'], ['flushdns', 'Flush DNS']];
let itToolHost = '';

function itToolsPop(host, run) {
  const pop = popup('Troubleshoot');
  const box = h('input.itInput', { type: 'text', value: host || itToolHost, placeholder: 'Host, IP address, web address or domain', autocomplete: 'off', spellcheck: false, oninput: () => { itToolHost = box.value; } });
  const out = h('div.itResults');
  let asked = 0;
  const go = async (action, name, needs) => {
    const value = box.value.trim();
    if (needs && !value) { out.replaceChildren(h('span.itNote', null, 'Type a host or domain first.')); box.focus(); return; }
    const mine = ++asked;
    out.replaceChildren(h('span.sub', null, name + '...'));
    const r = await act('it', action, { host: value });
    if (mine !== asked) return; // another tool was tapped meanwhile
    if (!r || r.error) return out.replaceChildren(h('span.itNote', null, (r && r.error) || 'It did not work.'));
    const text = r.rows.map((x) => x.name + '\t' + x.detail).join('\n');
    const wakeable = (x) => action === 'net.find' && !/this PC/.test(x.detail) && !itWakes().some((w) => w.ip === x.name);
    out.replaceChildren(h('b', null, name + (needs ? ': ' + value : '')), ...(r.note ? [h('span.sub', null, r.note)] : []),
      ...r.rows.map((x) => h('div.itWakeRow', null, h('button.itRow', { onclick: () => itCopy(x.detail || x.name) }, itDot({ ok: 'ok', warn: 'warn', bad: 'down' }[x.level] || 'wait'),
        h('div', null, h('b', null, x.name), h('span.sub.itWrap', null, x.detail))),
        wakeable(x) ? h('button.itTab', { onclick: async (e) => { const b = e.currentTarget; if (await itWakeSave(x.name, x.detail.split(' · ').find((y) => y && !/^([0-9A-F]{2}:){5}/i.test(y)) || x.name)) b.remove(); } }, 'Save to wake') : null)),
      h('button.pill.quiet', { onclick: () => itCopy(text) }, 'Copy all'));
  };
  const buttons = (needs) => IT_TOOLS.filter((x) => x[2] === needs).map(([action, name]) => h('button.itTab' + (needs ? '.itNeedsHost' : ''), { onclick: () => go(action, name, needs) }, name));
  // The tools that need a host look switched off until one is typed (a tap still says what is missing).
  const ready = () => pop.body.querySelectorAll('.itNeedsHost').forEach((b) => b.classList.toggle('waiting', !box.value.trim()));
  box.addEventListener('input', ready);
  pop.body.append(
    h('div.itForm', null, buttons(false), h('button.itTab', { onclick: () => itSmtpPop() }, 'SMTP test'), h('button.itTab', { onclick: () => itWakePop() }, 'Wake a device')),
    h('div.itForm', null, box),
    h('div.itForm', null, buttons(true), h('button.itTab.itNeedsHost', { onclick: () => act('it', 'net.open', { tool: 'rdp', host: box.value.trim() }).then((r) => { if (r && r.error) toast(r.error); }) }, 'Remote Desktop')),
    out,
    h('span.sub', null, 'Open on this PC'),
    h('div.itForm', null, IT_WINDOWS.map(([tool, name]) => h('button.itTab', { onclick: () => act('it', 'net.open', { tool }).then((r) => { if (r) toast(r.error || (tool === 'flushdns' ? 'DNS cache flushed.' : 'Opened on your PC.')); }) }, name))));
  ready();
  const tool = run && IT_TOOLS.find((x) => x[0] === run);
  if (tool) go(...tool);
}

/* ---------- SMTP test ---------- */

// Kept while the panel runs, so a device can be tried again and again; never saved. The password is not kept at all.
const itSmtp = { from: '', to: '', server: '', port: '', user: '' };

function itSmtpPop(toEnding) {
  const pop = popup('SMTP test');
  const field = (key, placeholder, type) => h('input.itInput', { type: type || 'text', value: key ? itSmtp[key] : '', placeholder, autocomplete: 'off', spellcheck: false,
    oninput: (e) => { if (key) itSmtp[key] = e.target.value; } });
  // Another domain: its server and sign-in are not the last one's.
  if (toEnding && !itSmtp.to.endsWith(toEnding)) Object.assign(itSmtp, { to: toEnding, server: '', port: '', user: '' });
  const from = field('from', 'Sending mailbox (From)'), to = field('to', 'Receiving mailbox (To)');
  const server = field('server', 'Server (empty: the receiving domain\'s mail server)'), port = field('port', 'Port (25, or 587 with sign-in)');
  const user = field('user', 'User name (empty: no sign-in)'), password = field('', 'Password (used once, never saved)', 'password');
  const extra = h('div.itForm', { hidden: !(itSmtp.server || itSmtp.port || itSmtp.user) }, server, port, user, password);
  const out = h('div.itResults');
  let busy = false;
  const go = async (send) => {
    if (busy) return;
    busy = true;
    out.replaceChildren(h('span.sub', null, 'Talking to the mail server...'));
    const r = await act('it', 'net.smtp', { from: from.value, to: to.value, server: server.value, port: Number(port.value) || 0, user: user.value, password: password.value, send });
    busy = false;
    if (!r || r.error) return out.replaceChildren(h('span.itNote', null, (r && r.error) || 'It did not work.'));
    const text = r.lines.map((l) => (l.from === 'you' ? 'C: ' : l.from === 'server' ? 'S: ' : '-- ') + l.text).join('\n');
    out.replaceChildren(h('div.itRow', null, itDot(r.ok ? 'ok' : 'down'), h('div', null, h('b', null, r.ok ? 'Passed' : 'Failed'), h('span.sub.itWrap', null, r.verdict))),
      h('pre.itTalk', null, text),
      h('button.pill.quiet', { onclick: () => itCopy(text + '\n' + r.verdict) }, 'Copy the conversation'));
  };
  pop.body.append(h('div.itForm', null, from, to),
    h('div.itForm', null, h('button.pill', { onclick: () => go(true) }, 'Send test email'), h('button.pill.quiet', { onclick: () => go(false) }, 'Check without sending'),
      // The same size as the buttons beside it; it shows or hides the server, port and sign-in boxes.
      h('button.pill.quiet', { title: 'Server, port and sign-in', onclick: () => { extra.hidden = !extra.hidden; } }, 'Server settings…')),
    extra, out);
  setTimeout(() => (itSmtp.from ? to : from).focus(), 50);
}

/* ---------- SNMP sign-ins (in the Monitors tile's settings) ---------- */

function itSnmpForm(body) {
  const input = (placeholder, type) => h('input', { type: type || 'text', placeholder, autocomplete: 'off', spellcheck: false });
  const select = (options) => h('select', null, options.map(([v, label]) => h('option', { value: v }, label)));
  const name = input('Name (empty: the default for every SNMP monitor)');
  const version = select([['2c', 'Version 2c'], ['1', 'Version 1'], ['3', 'Version 3']]);
  const community = input('Community name', 'password'), user = input('User name');
  const auth = select([['sha1', 'Authenticate: SHA-1'], ['sha256', 'Authenticate: SHA-256'], ['md5', 'Authenticate: MD5'], ['', 'No authentication']]);
  const authPass = input('Authentication password', 'password');
  const priv = select([['aes', 'Encrypt: AES-128'], ['', 'No encryption']]);
  const privPass = input('Encryption password', 'password');
  const show = () => {
    const three = version.value === '3';
    community.hidden = three;
    for (const x of [user, auth, authPass, priv, privPass]) x.hidden = !three;
  };
  version.onchange = show;
  show();
  const save = async (e, remove) => {
    e.preventDefault();
    const r = await act('it', 'snmpProfile', { name: name.value, remove, version: version.value, community: community.value, user: user.value, auth: auth.value, authPass: authPass.value, priv: priv.value, privPass: privPass.value });
    if (r === undefined) return;
    toast(remove ? 'Sign-in removed.' : 'Sign-in saved, encrypted on this PC.');
    community.value = authPass.value = privPass.value = '';
  };
  const saved = itData().snmpProfiles || [];
  body.append(h('label.field.wide', null, h('span', null, 'SNMP sign-ins' + (saved.length ? ' (saved: ' + saved.join(', ') + ')' : ' (without one, version 2c "public" is used). Use a read-only community or user.')),
    name, version, community, user, auth, authPass, priv, privPass,
    h('div.chips', null, h('button', { onclick: (e) => save(e, false) }, 'Save sign-in'), h('button', { onclick: (e) => save(e, true) }, 'Remove'))));
}

CATALOG.push(['IT and security', 'Admin links', 'open', { type: 'itlinks', w: 8, h: 4 }]);

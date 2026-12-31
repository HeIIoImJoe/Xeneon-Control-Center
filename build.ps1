# Builds the companion app and the iCUE widget with tools that ship with Windows.
#   .\build.ps1                  your own copy: the widget has this PC's key built in, so it connects straight away
#   .\build.ps1 -CompanionOnly   just the app
#   .\build.ps1 -Release         a zip to share in dist\: no key, no data, no sign-ins; each PC pairs its screen once
#                                (the included keyboard skins' .pak files are not in it: the app downloads them from the
#                                skins-library release; -IncludePaks puts them in, for the one update that hands them on)
param([switch]$CompanionOnly, [switch]$Release, [switch]$IncludePaks)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$exe = Join-Path $root 'Xeneon Control Center.exe'

# ---------- Companion ----------
$running = Get-Process -Name 'Xeneon Control Center' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
if ($running) { $running | Stop-Process -Force; $running | Wait-Process -Timeout 10 }

$net = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$meta = "$env:WINDIR\System32\WinMetadata"
$runtime = Get-ChildItem "$env:WINDIR\Microsoft.NET\assembly\GAC_MSIL\System.Runtime" -Recurse -Filter System.Runtime.dll | Select-Object -First 1
$interop = Get-ChildItem "$env:WINDIR\Microsoft.NET\assembly\GAC_MSIL\System.Runtime.InteropServices.WindowsRuntime" -Recurse -Filter System.Runtime.InteropServices.WindowsRuntime.dll | Select-Object -First 1
if (-not $interop) { throw "System.Runtime.InteropServices.WindowsRuntime.dll was not found in the GAC." }
$refs = @("$net\System.Runtime.WindowsRuntime.dll", $runtime.FullName, $interop.FullName, 'System.Web.Extensions.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll', 'System.Management.dll', 'System.Security.dll', 'System.IO.Compression.dll', 'System.IO.Compression.FileSystem.dll',"$net\WPF\PresentationCore.dll", "$net\WPF\WindowsBase.dll", "$net\WPF\UIAutomationClient.dll", "$net\WPF\UIAutomationTypes.dll", 'System.Xaml.dll') +
  ('Foundation', 'Media', 'Devices', 'Networking', 'Storage', 'System', 'Security', 'UI', 'ApplicationModel', 'Gaming' | ForEach-Object { "$meta\Windows.$_.winmd" })
# scrapers.json (what the food and parcel readers look for) is built in as the fallback; see companion\Scrapers.cs.
$options = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', "/out:$exe", "/resource:$root\companion\scrapers.json,scrapers.json", "/resource:$root\companion\ytm-page.js,ytm-page.js") + ($refs | ForEach-Object { "/r:$_" }) + "$root\companion\*.cs"
# The version goes into the program's file properties, which code signing checks.
$appVersion = (Get-Content "$root\widget\manifest.json" -Raw | ConvertFrom-Json).version
$versionFile = Join-Path $env:TEMP "xcc-version-$appVersion.cs"
[IO.File]::WriteAllText($versionFile, "[assembly: System.Reflection.AssemblyFileVersion(`"$appVersion`")]`r`n[assembly: System.Reflection.AssemblyInformationalVersion(`"$appVersion`")]`r`n")
& "$net\csc.exe" ($options + $versionFile)
if ($LASTEXITCODE -ne 0) { throw 'The companion did not compile.' }
Write-Output "Built $exe"
# The sensor helper, a small program of its own (companion\sensors): the admin sign-in task runs it from data\sensors.
New-Item -ItemType Directory -Force "$root\sensors" | Out-Null
& "$net\csc.exe" /nologo /target:winexe /platform:x64 /optimize+ "/out:$root\sensors\XCC Sensors.exe" /r:System.IO.Compression.dll "$root\companion\sensors\*.cs"
if ($LASTEXITCODE -ne 0) { throw 'The sensor helper did not compile.' }
# The two Claude add-ons (claude\pack.ps1): Centerpiece Skin Skill and Xeneon Control Center Plugin Skill, as Claude Desktop extensions and skill zips.
if (Test-Path "$root\claude\pack.ps1") { & "$root\claude\pack.ps1" }
if ($CompanionOnly) { return }

# ---------- Widget ----------
$source = Join-Path $root 'widget'
$html = [IO.File]::ReadAllText("$source\index.html")
$head = $html.Substring(0, $html.IndexOf('</head>') + 7)
if ($head -match '[^\x00-\x7F]') { throw 'index.html has non-ASCII characters in the head; iCUE would reject it.' }
[void][xml]($head.Replace('<!DOCTYPE html>', '') + '</html>')
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

# The widget's fingerprint, worked out exactly as the app's UpdateService.WidgetFingerprint does, so the app can tell
# when the widget in iCUE is not the one it shipped with and ask for the new one to be imported.
function Get-WidgetFingerprint([string]$dir) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $files = @{}
  Get-ChildItem $dir -Recurse -File | ForEach-Object { $files[$_.FullName.Substring($dir.Length + 1).Replace('\', '/')] = $_.FullName }
  $sorted = [string[]]@($files.Keys | Where-Object { $_ -ne 'scripts/key.js' -and -not $_.EndsWith('.old') })
  [Array]::Sort($sorted, [StringComparer]::Ordinal)
  $lines = New-Object Text.StringBuilder
  foreach ($rel in $sorted) { [void]$lines.Append($rel).Append(':').Append(([BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($files[$rel]))) -replace '-', '').ToLowerInvariant()).Append("`n") }
  ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($lines.ToString()))) -replace '-', '').ToLowerInvariant()
}
$widgetPrint = Get-WidgetFingerprint $source

# Packs the widget folder; keyScript is what scripts/key.js holds (plus the widget's fingerprint).
function New-WidgetPackage([string]$package, [string]$keyScript) {
  $keyScript += "window.CC_WIDGET='$widgetPrint';"
  if (Test-Path $package) { Remove-Item $package }
  $zip = [IO.Compression.ZipFile]::Open($package, 'Create')
  try {
    Get-ChildItem $source -Recurse -File | Where-Object { $_.Name -ne 'key.js' } | ForEach-Object {
      $name = $_.FullName.Substring($source.Length + 1).Replace('\', '/')
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $name, 'NoCompression')
    }
    $writer = New-Object IO.StreamWriter($zip.CreateEntry('scripts/key.js', 'NoCompression').Open())
    $writer.Write($keyScript)
    $writer.Dispose()
  } finally { $zip.Dispose() }
}

if (-not $Release) {
  $key = Join-Path $root 'data\token.txt'
  if (-not (Test-Path $key)) { throw 'Start the companion once first: it creates the key the widget needs.' }
  $package = Join-Path $root 'Control Center.icuewidget'
  New-WidgetPackage $package ("window.CC_KEY='" + (Get-Content $key -Raw).Trim() + "';")
  Write-Output "Built $package (contains your private key: do not share it; use -Release for a copy to share)"
  return
}

# ---------- Release: everything a new user needs, and nothing of yours ----------
$version = (Get-Content "$source\manifest.json" -Raw | ConvertFrom-Json).version
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist "Xeneon Control Center $version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null

Copy-Item $exe $stage
Copy-Item $source "$stage\widget" -Recurse
Remove-Item "$stage\widget\scripts\key.js" -ErrorAction SilentlyContinue
New-Item -ItemType Directory "$stage\speed" | Out-Null
Copy-Item "$root\speed\engine.js" "$stage\speed"
New-Item -ItemType Directory "$stage\go2rtc" | Out-Null
Copy-Item "$root\go2rtc\go2rtc_windows_amd64.exe" "$stage\go2rtc"
Copy-Item "$root\studio" "$stage\studio" -Recurse
Copy-Item "$root\sensors" "$stage\sensors" -Recurse
# The skin maker for Claude: its source (the Claude Code plugin, with the marketplace entry beside it) and the packed extension and skill.
if (Test-Path "$root\claude") { Copy-Item "$root\claude" "$stage\claude" -Recurse; Copy-Item "$root\.claude-plugin" "$stage\.claude-plugin" -Recurse }
# The keyboard skins and games that come with the app (skins\included.json lists them), checked for anything from this PC.
# Only the list, pictures and previews go in the zip: the .pak files (over half of it) are downloaded on request, so every one is checked here.
if (Test-Path "$root\skins") {
  Copy-Item "$root\skins" "$stage\skins" -Recurse
  if (-not $IncludePaks) { Get-ChildItem "$stage\skins" -Filter *.pak | Remove-Item }
  if (Test-Path "$root\scan-paks.ps1") { & "$root\scan-paks.ps1" "$root\skins" }
}
if (Test-Path "$root\docs\plugin-template") { New-Item -ItemType Directory -Force "$stage\docs" | Out-Null; Copy-Item "$root\docs\plugin-template" "$stage\docs\plugin-template" -Recurse }
foreach ($doc in 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md') { if (Test-Path "$root\$doc") { Copy-Item "$root\$doc" $stage } }
New-WidgetPackage "$stage\Control Center.icuewidget" "window.CC_KEY='';"

# Refuse to ship anything personal, whatever else ends up in the folder.
$token = if (Test-Path "$root\data\token.txt") { (Get-Content "$root\data\token.txt" -Raw).Trim() } else { $null }
$bad = Get-ChildItem $stage -Recurse -Force | Where-Object { $_.Name -in 'data', 'token.txt', 'config.json', 'signins.bin', 'companion.log', 'helper.log', 'key.js', 'skin-maker.json', 'scrapers-signing.key', 'private-words.txt' -or $_.Name -like 'skin-maker.json.*' }
if ($bad) { throw "Personal files ended up in the release: $($bad.FullName -join ', ')" }
if ($token) {
  foreach ($f in Get-ChildItem $stage -Recurse -File | Where-Object { $_.Extension -in '.js', '.html', '.json', '.md', '.icuewidget' }) {
    $text = if ($f.Extension -eq '.icuewidget') {
      $z = [IO.Compression.ZipFile]::OpenRead($f.FullName)
      try { ($z.Entries | ForEach-Object { $r = New-Object IO.StreamReader($_.Open()); $r.ReadToEnd(); $r.Dispose() }) -join "`n" } finally { $z.Dispose() }
    } else { [IO.File]::ReadAllText($f.FullName) }
    if ($text.Contains($token)) { throw "Your private key is inside $($f.FullName)." }
  }
}

$zipFile = Join-Path $dist "Xeneon-Control-Center-$version.zip"
if (Test-Path $zipFile) { Remove-Item $zipFile }
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zipFile, 'Optimal', $true)
# The widget on its own too, beside the zip, for adding to iCUE or uploading separately.
Copy-Item "$stage\Control Center.icuewidget" "$dist\Control Center.icuewidget" -Force
Write-Output "Built $zipFile (no key, no data: safe to share)"
Write-Output "Built $dist\Control Center.icuewidget (no key: pairs on first use)"

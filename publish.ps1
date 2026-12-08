# Publishes a new version to GitHub: builds the release, checks nothing personal is in it, pushes the source and
# creates a GitHub release with the ready-to-run zip. Installed copies then offer the update by themselves.
#   1. Raise "version" in widget\manifest.json (for example 2.27.2 -> 2.28.0).
#   2. .\publish.ps1 -Notes "What changed, in a line or two"
# Needs Git and GitHub CLI (signed in with: gh auth login).
param([string]$Notes = '', [string]$OwnerData = (Join-Path (Split-Path $PSScriptRoot -Parent) 'Xeneon Control Center\data'))
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$repo = 'HeIIoImJoe/Xeneon-Control-Center'
$clone = Join-Path (Split-Path $root -Parent) 'Xeneon Control Center GitHub'
$env:Path = "$env:ProgramFiles\Git\cmd;$env:ProgramFiles\GitHub CLI;" + $env:Path
$version = (Get-Content "$root\widget\manifest.json" -Raw | ConvertFrom-Json).version
$tag = "v$version"

# ---------- Not already published ----------
# (Windows PowerShell treats anything git or gh print as an error, so their exit codes are checked instead.)
$ErrorActionPreference = 'Continue'
& gh release view $tag --repo $repo 2>&1 | Out-Null
$exists = $LASTEXITCODE -eq 0
$ErrorActionPreference = 'Stop'
if ($exists) { throw "$tag is already on GitHub. Raise the version in widget\manifest.json first." }

# ---------- Build and export ----------
& "$root\build.ps1" -Release
& "$root\export-github.ps1" -To $clone
$dist = Join-Path $root 'dist'
$zip = Join-Path $dist "Xeneon-Control-Center-$version.zip"
$stage = Join-Path $dist "Xeneon Control Center $version"

# ---------- Nothing personal, nothing about work apps ----------
Add-Type -AssemblyName System.Security, System.Web.Extensions, System.IO.Compression.FileSystem
$texts = @{}
foreach ($f in @(Get-ChildItem $clone -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\\.git\\' }) + @(Get-ChildItem $stage -Recurse -File)) {
  $b = [IO.File]::ReadAllBytes($f.FullName)
  if ($f.Extension -eq '.icuewidget') {
    $z = [IO.Compression.ZipFile]::OpenRead($f.FullName)
    try { foreach ($e in $z.Entries) { $r = New-Object IO.StreamReader($e.Open()); $texts["$($f.FullName)!$($e.FullName)"] = $r.ReadToEnd(); $r.Dispose() } } finally { $z.Dispose() }
  } elseif ($f.Extension -eq '.exe') { $texts[$f.FullName] = [Text.Encoding]::ASCII.GetString($b) + "`n" + [Text.Encoding]::Unicode.GetString($b) }
  else { $texts[$f.FullName] = [Text.Encoding]::UTF8.GetString($b) }
}
# Words that must never appear (names of work apps, people, places): one per line in private-words.txt, which stays on this PC.
$wordsFile = Join-Path $root 'private-words.txt'
if (Test-Path $wordsFile) {
  foreach ($w in Get-Content $wordsFile | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') }) {
    foreach ($k in $texts.Keys) { if ($k -notmatch 'go2rtc_windows' -and $texts[$k] -match ('(?i)\b' + [regex]::Escape($w) + '\b')) { throw "A word from private-words.txt is in $k. Nothing was published." } }
  }
}

# Every key, sign-in and account value from the owner's own copy (if it is on this PC): none may appear. Values are never printed.
if (Test-Path $OwnerData) {
  $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer; $ser.MaxJsonLength = [int]::MaxValue
  $secrets = New-Object System.Collections.Generic.List[object]
  function Add-Secret($from, $v) { if ($v -is [string]) { $v = $v.Trim(); if ($v.Length -ge 6 -and $v -notmatch '^(true|false|null|https?://[a-z0-9.-]+/?|[a-z]+)$' -and $v -notmatch '\$\{CC_|^\[/|^"?127\.0\.0\.1') { $secrets.Add([pscustomobject]@{ From = $from; Value = $v }) } } }
  function Walk($from, $o, $path, $all) {
    if ($o -is [System.Collections.IDictionary]) { foreach ($k in $o.Keys) { Walk $from $o[$k] "$path.$k" $all } }
    elseif ($o -is [System.Collections.IEnumerable] -and $o -isnot [string]) { foreach ($x in $o) { Walk $from $x $path $all } }
    elseif ($all -or $path -match '(?i)token|key|secret|pass|code|auth|cookie|serial|\bip\b|host|address|url|rtsp|user|account|id$|xuid|steam|email|name$') { Add-Secret "$from$path" $o }
  }
  if (Test-Path "$OwnerData\token.txt") { Add-Secret 'token.txt' (Get-Content "$OwnerData\token.txt" -Raw) }
  if (Test-Path "$OwnerData\signins.bin") { Walk 'signins.bin' ($ser.DeserializeObject([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes("$OwnerData\signins.bin"), $null, 'CurrentUser')))) '' $true }
  foreach ($f in 'config.json', 'discord-dms.json', 'doorbell.json', 'games.json', 'notes.json', 'parcels.json') { if (Test-Path "$OwnerData\$f") { try { Walk $f ($ser.DeserializeObject([IO.File]::ReadAllText("$OwnerData\$f"))) '' $false } catch { } } }
  foreach ($f in 'go2rtc.yaml', 'go2rtc-cameras.yaml') { if (Test-Path "$OwnerData\$f") { foreach ($m in [regex]::Matches([IO.File]::ReadAllText("$OwnerData\$f"), '(?:rtsp|https?)://\S+|(?<=:\s)\S{8,}')) { Add-Secret $f $m.Value } } }
  foreach ($s in $secrets) { foreach ($k in $texts.Keys) { if ($texts[$k].IndexOf($s.Value, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "A value from your $($s.From) is inside $k. Nothing was published." } } }
  Write-Output "Checked $($secrets.Count) private values from your own copy: none are in the release."
}

# ---------- Push the source ----------
$ErrorActionPreference = 'Continue'
Push-Location $clone
try {
  & git add -A
  & git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    & git commit -q -m "Version $version$(if ($Notes) { "`n`n$Notes" })"
    if ($LASTEXITCODE -ne 0) { throw 'git commit failed.' }
  }
  & git push -q origin main
  if ($LASTEXITCODE -ne 0) { throw 'git push failed.' }
} finally { Pop-Location }

# ---------- The release, with the ready-to-run zip ----------
$upload = Join-Path $env:TEMP "xcc-release-$version"
if (Test-Path $upload) { Remove-Item $upload -Recurse -Force }
New-Item -ItemType Directory $upload | Out-Null
Copy-Item $zip "$upload\Xeneon-Control-Center-$version.zip"
Copy-Item "$dist\Control Center.icuewidget" "$upload\Control-Center.icuewidget"
$body = "Download **Xeneon-Control-Center-$version.zip**, unzip it into a folder you will keep and run **Xeneon Control Center.exe**, then choose how to use it: with iCUE (add **Control Center.icuewidget** to your Xeneon Edge in iCUE), on the Edge without iCUE, on another screen, or as a floating window. Already installed? The app offers this update by itself (tray icon, editor or panel), and the panel says if the widget needs importing again.`n`n" + $(if ($Notes) { "## What's new`n`n$Notes`n`n" } else { '' }) + 'The zip contains no key, settings or personal data; each PC pairs its own screen.'
[IO.File]::WriteAllText("$upload\notes.md", $body, (New-Object Text.UTF8Encoding $false))
Push-Location $upload
try {
  & gh release create $tag "Xeneon-Control-Center-$version.zip" 'Control-Center.icuewidget' --repo $repo --title "Xeneon Control Center $version" --notes-file notes.md
  if ($LASTEXITCODE -ne 0) { throw 'Creating the GitHub release failed.' }
} finally { Pop-Location; Remove-Item $upload -Recurse -Force -ErrorAction SilentlyContinue }
Write-Output "Published ${tag}: https://github.com/$repo/releases/tag/$tag"

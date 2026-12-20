# Publishes a new version to GitHub with one command.
#   1. Raise "version" in widget\manifest.json (for example 2.27.2 -> 2.28.0).
#   2. .\publish.ps1 -Notes "What changed, in a line or two"
# It builds the release, checks nothing personal is in it, pushes the source, and creates the release from this PC with a
# signed list of its files (sign-release.ps1; installed copies refuse a release without it).
# Once SignPath is set up (the repository has the two SIGNPATH_ secrets), it also pushes the version tag, waits for
# .github\workflows\release.yml to build and code-sign the program (approve the request on SignPath), checks that what
# came back is what this source compiles to, and releases that. Run it again if it stops while waiting: it carries on.
#   -ShipPaks   puts the included skins' .pak files in the zip too (build.ps1 -IncludePaks). Needed once: an app that still
#               has them in its zip deletes any file the new zip lacks, so the update that first leaves them out would take
#               them away; this one hands them on (the new app copies them into its downloads folder).
#   -Unsigned   skips code signing (copies that already run a signed program will refuse such an update)
#   -DryRun     does everything into dist\dry-run and pushes, tags and publishes nothing
#   -Local      accepted and ignored: releasing from this PC is now the only way
# Needs Git and GitHub CLI (signed in with: gh auth login).
param([string]$Notes = '', [switch]$Local, [switch]$Unsigned, [switch]$DryRun, [switch]$ShipPaks,
  [string]$OwnerData = '', [switch]$NoOwnerCheck,
  # For trying the steps out with -DryRun only: a program standing in for SignPath's, and a throwaway signing key.
  [string]$SignedExe = '', [string]$KeyFile = '')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$repo = 'HeIIoImJoe/Xeneon-Control-Center'
$clone = Join-Path (Split-Path $root -Parent) 'Xeneon Control Center GitHub'
$env:Path = "$env:ProgramFiles\Git\cmd;$env:ProgramFiles\GitHub CLI;" + $env:Path
$version = (Get-Content "$root\widget\manifest.json" -Raw | ConvertFrom-Json).version
$tag = "v$version"
if (($SignedExe -or $KeyFile) -and -not $DryRun) { throw '-SignedExe and -KeyFile are only for -DryRun.' }
if (-not $KeyFile) { $KeyFile = Join-Path $root 'scrapers-signing.key' }
if (-not (Test-Path $KeyFile)) { throw 'scrapers-signing.key is missing, so the release cannot be signed.' }
$work = Join-Path $env:TEMP "xcc-release-$version"
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory $work | Out-Null
if ($DryRun) { $clone = Join-Path $work 'repo' }

# (Windows PowerShell treats anything git or gh print as an error, so their exit codes are checked instead.)
function Invoke-Tool([string]$exe, [string[]]$arguments, [string]$failed) {
  $before = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $out = & $exe @arguments } finally { $ErrorActionPreference = $before }
  if ($failed -and $LASTEXITCODE -ne 0) { throw $failed }
  $out
}

# ---------- Not already published, and whether to code-sign ----------
$tagged = $null
$signing = [bool]$SignedExe
if (-not $DryRun) {
  $ErrorActionPreference = 'Continue'
  & gh release view $tag --repo $repo 2>&1 | Out-Null
  $exists = $LASTEXITCODE -eq 0
  $ErrorActionPreference = 'Stop'
  if ($exists) { throw "$tag is already on GitHub. Raise the version in widget\manifest.json first." }
  $tagged = Invoke-Tool git @('ls-remote', '--tags', "https://github.com/$repo.git", "refs/tags/$tag") 'Could not ask GitHub for its tags.'
  $secrets = @(Invoke-Tool gh @('secret', 'list', '--repo', $repo, '--json', 'name', '--jq', '.[].name') "Could not list the repository's secrets (to see whether code signing is set up).")
  $signing = -not $Unsigned -and ($secrets -contains 'SIGNPATH_API_TOKEN') -and ($secrets -contains 'SIGNPATH_ORGANIZATION_ID')
  if ($Unsigned -and $secrets -contains 'SIGNPATH_API_TOKEN') { Write-Warning 'Releasing without a code signature. Copies already running a signed program will refuse this update.' }
  if ($tagged -and -not $signing) { throw "The tag $tag is already on GitHub without a release. Raise the version, or delete the tag." }
}

# ---------- Build and export ----------
& "$root\build.ps1" -Release -IncludePaks:$ShipPaks
& "$root\export-github.ps1" -To $clone
$dist = Join-Path $root 'dist'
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

# Unreal skins (.pak) store their contents compressed, so the checks above cannot see into them: scan-paks.ps1 unpacks them
# and looks for this PC's user and machine names, local paths and the private words. It must be here, and must pass.
if (-not (Test-Path "$root\scan-paks.ps1")) { throw 'scan-paks.ps1 is missing, so the skins in the release cannot be checked. Nothing was published.' }
try { & "$root\scan-paks.ps1" $stage $clone "$root\skins" } catch { throw "$($_.Exception.Message) Nothing was published." }

# Every key, sign-in and account value from the owner's own copy (if it is on this PC): none may appear. Values are never printed.
# The copy is the installed one that is running (not this folder's), else the one the sign-in task or Run key starts, else a
# sibling 'Xeneon Control Center App' folder. Not found stops the release (before, it only said so and went on unchecked):
# pass -OwnerData, or -NoOwnerCheck on a PC with no copy of your own.
if (-not $OwnerData) {
  $live = Get-Process -Name 'Xeneon Control Center' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and -not $_.Path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
  $installed = if ($live) { $live.Path } else { $null }
  if (-not $installed) { try { $x = [xml](schtasks /query /tn 'Xeneon Control Center at sign-in' /xml 2>$null | Out-String); $installed = "$($x.Task.Actions.Exec.Command)".Trim('"', ' ') } catch { } }
  if (-not $installed) { $run = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue; if ($run) { foreach ($p in $run.PSObject.Properties) { if ("$($p.Value)" -match '^"?([^"]*\\Xeneon Control Center\.exe)') { $installed = $Matches[1]; break } } } }
  if ($installed -and $installed.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { $installed = $null }
  $OwnerData = if ($installed) { Join-Path (Split-Path $installed -Parent) 'data' } else { Join-Path (Split-Path $root -Parent) 'Xeneon Control Center App\data' }
}
if (-not (Test-Path $OwnerData)) {
  if (-not $NoOwnerCheck) { throw "No copy of your own was found to check private values against (looked in $OwnerData): start your installed app, pass -OwnerData, or -NoOwnerCheck if this PC has none. Nothing was published." }
  Write-Output "No copy of your own to check private values against (-NoOwnerCheck)."
}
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
  $makerKeyFile = Join-Path $env:LOCALAPPDATA 'Xeneon Control Center\skin-maker.json'
  foreach ($f in @($makerKeyFile) + @(Get-ChildItem "$makerKeyFile.*" -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })) { if (Test-Path $f) { try { $k = $ser.DeserializeObject((Get-Content $f -Raw))['key']; if ($k) { Add-Secret 'Claude pairing key' $k } } catch { } } }
  if (Test-Path "$OwnerData\signins.bin") { Walk 'signins.bin' ($ser.DeserializeObject([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes("$OwnerData\signins.bin"), $null, 'CurrentUser')))) '' $true }
  foreach ($f in 'config.json', 'discord-dms.json', 'doorbell.json', 'games.json', 'notes.json', 'parcels.json') { if (Test-Path "$OwnerData\$f") { try { Walk $f ($ser.DeserializeObject([IO.File]::ReadAllText("$OwnerData\$f"))) '' $false } catch { } } }
  foreach ($f in 'go2rtc.yaml', 'go2rtc-cameras.yaml') { if (Test-Path "$OwnerData\$f") { foreach ($m in [regex]::Matches([IO.File]::ReadAllText("$OwnerData\$f"), '(?:rtsp|https?)://\S+|(?<=:\s)\S{8,}')) { Add-Secret $f $m.Value } } }
  # The private half of the scrapers.json signing key (sign-scrapers.ps1), kept beside this script.
  if (Test-Path "$root\scrapers-signing.key") { foreach ($m in [regex]::Matches([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes("$root\scrapers-signing.key"), $null, 'CurrentUser')), '<(P|Q|DP|DQ|InverseQ|D)>([^<]+)<')) { Add-Secret 'scrapers-signing.key' $m.Groups[2].Value } }
  foreach ($s in $secrets) { foreach ($k in $texts.Keys) { if ($texts[$k].IndexOf($s.Value, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "A value from your $($s.From) is inside $k. Nothing was published." } } }
  Write-Output "Checked $($secrets.Count) private values from your own copy: none are in the release."
}

# ---------- The downloadable skins: the skins-library release ----------
# The .pak files are not in the zip. Each is a file on a release tagged skins-library (never "latest": the app reads
# releases/latest), named <id>-<version>.pak, so every version of the app finds the file its own list names. Only files the
# release does not have yet are uploaded; a name that is there with different contents is an error (raise the skin's version).
$libTag = 'skins-library'
$skins = ((Get-Content "$root\skins\included.json" -Raw -Encoding UTF8) -replace '^\uFEFF', '') | ConvertFrom-Json
$wanted = @()
foreach ($s in $skins.items) {
  $file = Join-Path "$root\skins" $s.file
  if ($s.asset -ne "$($s.id)-$($s.version).pak") { throw "skins\included.json: $($s.id) needs asset $($s.id)-$($s.version).pak (add-included-skin.ps1 writes it)." }
  if (-not (Test-Path $file)) { throw "skins\$($s.file) is missing, so $($s.id) cannot be offered for download." }
  if ((Get-Item $file).Length -ne $s.size -or (Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $s.sha256) { throw "skins\$($s.file) is not the file skins\included.json describes (size or SHA-256). Run add-included-skin.ps1 again." }
  $wanted += [pscustomobject]@{ Name = $s.asset; Path = $file; Size = [long]$s.size; Sha = $s.sha256 }
}
if (-not $ShipPaks -and (Get-ChildItem "$stage\skins" -Filter *.pak -ErrorAction SilentlyContinue)) { throw 'The zip has .pak files in it without -ShipPaks.' }
$remote = @{}
$ErrorActionPreference = 'Continue'
# No --jq: Windows PowerShell 5.1 strips double quotes inside a native argument, which broke the jq string. The JSON is parsed below instead.
$viewed = @(& gh release view $libTag --repo $repo --json assets 2>&1)
$viewCode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
$libExists = $viewCode -eq 0
# Only "release not found" means it is missing: a network or sign-in problem must not look like that (and lead to a create).
if (-not $libExists -and ($viewed -join ' ') -notmatch 'release not found') { throw "Could not read the $libTag release: $($viewed -join ' ')" }
if ($libExists) {
  $libJson = (@($viewed | Where-Object { $_ -is [string] })) -join "`n"
  foreach ($a in @(($libJson | ConvertFrom-Json).assets)) { if ($a.name) { $remote[$a.name] = @{ Size = [long]$a.size; Digest = "$($a.digest)" } } }
}
$toUpload = @()
foreach ($w in $wanted) {
  if ($remote.ContainsKey($w.Name)) {
    $r = $remote[$w.Name]
    if ($r.Size -ne $w.Size -or ($r.Digest -and $r.Digest -ne "sha256:$($w.Sha)")) { throw "$($w.Name) is already on the $libTag release with different contents. Raise that skin's version. Nothing was published." }
  } else { $toUpload += $w }
}
$megabytes = '{0:N1}' -f ((($toUpload | Measure-Object Size -Sum).Sum) / 1MB)
if ($DryRun) {
  Write-Output "Dry run, skins: the $libTag release $(if ($libExists) { 'exists' } else { 'does not exist, so it would be created (a prerelease, not marked latest)' }); $($wanted.Count - $toUpload.Count) of $($wanted.Count) skins are already on it; it would upload $($toUpload.Count) ($megabytes MB): $(($toUpload | ForEach-Object { $_.Name }) -join ', ')."
} else {
  if (-not $libExists) {
    Invoke-Tool gh @('release', 'create', $libTag, '--repo', $repo, '--title', 'Skins library', '--prerelease', '--latest=false', '--notes', 'Downloads for the keyboard skins and games in Xeneon Control Center. This is not an app release: the app fetches a file from here when you tap Download.') 'Creating the skins-library release failed.'
  }
  if ($toUpload) {
    $uploads = Join-Path $work 'skins-upload'
    New-Item -ItemType Directory $uploads | Out-Null
    foreach ($w in $toUpload) { Copy-Item $w.Path (Join-Path $uploads $w.Name) }
    Write-Output "Uploading $($toUpload.Count) skins ($megabytes MB) to the $libTag release..."
    Invoke-Tool gh (@('release', 'upload', $libTag) + @($toUpload | ForEach-Object { Join-Path $uploads $_.Name }) + @('--repo', $repo)) 'Uploading the skins failed. Nothing was published; run this again.'
    Remove-Item $uploads -Recurse -Force
  }
}

# ---------- Commit (and tag, for code signing) ----------
$message = Join-Path $work 'tag-message.txt'
[IO.File]::WriteAllText($message, $(if ($Notes) { $Notes } else { "Version $version" }), (New-Object Text.UTF8Encoding $false))
if ($DryRun) {
  # A throwaway repository, so the tag and the checkout below work as they do for real.
  Invoke-Tool git @('init', '-q', '-b', 'main', $clone) 'git init failed.'
  foreach ($setting in @('user.name=Dry run', 'user.email=dry-run@example.invalid', 'core.safecrlf=false')) { $k, $v = $setting -split '=', 2; Invoke-Tool git @('-C', $clone, 'config', $k, $v) 'git config failed.' }
}
Push-Location $clone
try {
  Invoke-Tool git @('add', '-A') 'git add failed.'
  Invoke-Tool git @('diff', '--cached', '--quiet') ''
  if ($LASTEXITCODE -ne 0) { Invoke-Tool git @('commit', '-q', '-m', "Version $version$(if ($Notes) { "`n`n$Notes" })") 'git commit failed.' }
  if (-not $DryRun) { Invoke-Tool git @('push', '-q', 'origin', 'main') 'git push failed.' }
  $head = Invoke-Tool git @('rev-parse', 'HEAD') 'git rev-parse failed.'
  if ($signing) {
    if ($tagged) {
      # Carrying on after an earlier run: only if the source is still the source that was tagged.
      Invoke-Tool git @('fetch', '-q', '--force', 'origin', "+refs/tags/${tag}:refs/tags/$tag") 'Could not fetch the tag.'
      $at = Invoke-Tool git @('rev-list', '-n', '1', $tag) 'Could not read the tag.'
      if ($at -ne $head) { throw "$tag on GitHub is for different source than this. Raise the version, or delete the tag." }
    } else {
      Invoke-Tool git @('tag', '-f', '-a', $tag, '--cleanup=verbatim', '-F', $message) 'git tag failed.'
      if (-not $DryRun) { Invoke-Tool git @('push', '-q', 'origin', "refs/tags/$tag") 'Pushing the tag failed.' }
    }
  }
} finally { Pop-Location }

# ---------- Code signing: build the tagged source as GitHub does, and take its program back signed ----------
if ($signing) {
  # A fresh checkout with the line ends as committed, which is what the workflow compiles (they end up inside the program).
  $source = Join-Path $work 'source'
  Invoke-Tool git @('-c', 'core.autocrlf=false', '-c', 'advice.detachedHead=false', 'clone', '-q', '--depth', '1', '--branch', $tag, ([Uri]$clone).AbsoluteUri, $source) 'Could not check out the tag.'
  if ((Invoke-Tool git @('-C', $source, 'rev-parse', 'HEAD') 'git rev-parse failed.') -ne $head) { throw 'The checkout of the tag is not the source that was pushed.' }
  & "$source\build.ps1" -Release
  $stage = Join-Path $source "dist\Xeneon Control Center $version"
  $dist = Join-Path $source 'dist'

  if ($SignedExe) { $signed = $SignedExe }
  else {
    Write-Output "Waiting for GitHub to build and sign $tag. Approve the request on SignPath when its e-mail arrives: https://github.com/$repo/actions"
    $run = $null
    foreach ($try in 1..60) {
      $run = Invoke-Tool gh @('run', 'list', '--repo', $repo, '--workflow', 'release.yml', '--commit', $head, '--event', 'push', '--limit', '1', '--json', 'databaseId', '--jq', '.[0].databaseId') 'Could not list the workflow runs.'
      if ($run) { break }
      Start-Sleep -Seconds 5
    }
    if (-not $run) { throw "No workflow run started for $tag. Look at https://github.com/$repo/actions" }
    # Called directly, so its progress shows while waiting.
    $ErrorActionPreference = 'Continue'
    & gh run watch "$run" --repo $repo --exit-status --interval 20
    $watched = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($watched -ne 0) { throw "The signing run failed. Re-run it at https://github.com/$repo/actions/runs/$run, then run this again." }
    Invoke-Tool gh @('run', 'download', "$run", '--repo', $repo, '--name', 'signed', '--dir', "$work\signed") 'Could not download the signed program.'
    $signed = "$work\signed\Xeneon Control Center.exe"
  }
  & "$root\compare-exe.ps1" -Built "$stage\Xeneon Control Center.exe" -Signed $signed
  $signature = Get-AuthenticodeSignature $signed
  if (-not $signature.SignerCertificate) { throw 'The program that came back is not signed.' }
  if ($DryRun) { Write-Output "Dry run: signed by $($signature.SignerCertificate.Subject) ($($signature.Status)); not required to be trusted." }
  elseif ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=SignPath Foundation') { throw "The signature is $($signature.Status) from $($signature.SignerCertificate.Subject), not SignPath Foundation. Nothing was released." }
  Copy-Item $signed "$stage\Xeneon Control Center.exe" -Force
  # The checkout has no .pak files (they are not in git); -ShipPaks brings them from here.
  if ($ShipPaks) { Copy-Item "$root\skins\*.pak" "$stage\skins" -Force }
}

# ---------- Antivirus check ----------
# Defender on this PC scans the program that will ship (with its cloud lookup). 2.54.8 was quarantined on people's PCs
# as a machine-learning false positive; a flagged build stops here instead of going out. It cannot catch a verdict made
# only once the program runs, but it catches a build Defender already dislikes.
$mpcmd = Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe'
if (Test-Path $mpcmd) {
  foreach ($program in "$stage\Xeneon Control Center.exe", "$stage\sensors\XCC Sensors.exe") {
    $scan = & $mpcmd -Scan -ScanType 3 -File $program -DisableRemediation 2>&1 | Out-String
    if ($scan -notmatch 'found no threats') { throw "Defender flagged $(Split-Path $program -Leaf), so nothing was published: $($scan.Trim())" }
  }
  Write-Output 'Defender scanned both programs: no threats.'
} else { Write-Output 'Defender is not on this PC, so the program was not scanned.' }

# ---------- The release files ----------
# The zip people download (and installed copies update from), the widget, checksums, and the signed list of every file.
$upload = Join-Path $work 'upload'
New-Item -ItemType Directory $upload | Out-Null
$zipName = "Xeneon-Control-Center-$version.zip"
[IO.Compression.ZipFile]::CreateFromDirectory($stage, "$upload\$zipName", 'Optimal', $true)
Copy-Item "$dist\Control Center.icuewidget" "$upload\Control-Center.icuewidget"
# The two Claude add-ons on their own too: each .mcpb (Claude Desktop, Extensions) and .zip (its guide, for Plugins > Upload a plugin).
Get-ChildItem "$stage\claude\*.mcpb", "$stage\claude\*.zip" -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item $_.FullName (Join-Path $upload $_.Name) }
$sums = Get-ChildItem $upload -File | Sort-Object Name | ForEach-Object { (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $_.Name }
[IO.File]::WriteAllText("$upload\SHA256SUMS.txt", ($sums -join "`n") + "`n")
& "$root\sign-release.ps1" -Zip "$upload\$zipName" -Out $upload -KeyFile $KeyFile

$body = "Download **$zipName**, unzip it into a folder you will keep and run **Xeneon Control Center.exe**, then choose how to use it: with iCUE (add **Control Center.icuewidget** to your Xeneon Edge in iCUE), on the Edge without iCUE, on another screen, or as a floating window. Already installed? The app offers this update by itself (tray icon, editor or panel), and the panel says if the widget needs importing again.`n`n" + $(if ($Notes) { "## What's new`n`n$Notes`n`n" } else { '' }) + 'The zip contains no key, settings or personal data; each PC pairs its own screen.' + $(if ($signing) { "`n`n## Code signing policy`n`nFree code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). [Details](https://github.com/$repo#code-signing-policy)." } else { '' })
$notesFile = Join-Path $work 'notes.md'
[IO.File]::WriteAllText($notesFile, $body, (New-Object Text.UTF8Encoding $false))

if ($DryRun) {
  $out = Join-Path $root 'dist\dry-run'
  if (Test-Path $out) { Remove-Item $out -Recurse -Force }
  Copy-Item $upload $out -Recurse
  Copy-Item $notesFile $out
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  Write-Output "Dry run: nothing was pushed, tagged or published. The release files are in $out"
  return
}

# ---------- The release ----------
Push-Location $upload
try {
  $files = @(Get-ChildItem $upload -File | ForEach-Object { $_.Name })
  $create = @('release', 'create', $tag) + $files + @('--repo', $repo, '--title', "Xeneon Control Center $version", '--notes-file', $notesFile)
  if ($signing) { $create += '--verify-tag' }
  Invoke-Tool gh $create 'Creating the GitHub release failed.'
} finally { Pop-Location }
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
Write-Output "Published ${tag}: https://github.com/$repo/releases/tag/$tag"

# Copies just the source into a clean folder for GitHub: no app, no builds, no data, no key.
#   .\export-github.ps1                      to ..\Xeneon Control Center GitHub
#   .\export-github.ps1 -To 'D:\some\folder' somewhere else
# Run it again after each change; it replaces what was there (a .git folder is kept).
param([string]$To = (Join-Path (Split-Path $PSScriptRoot -Parent) 'Xeneon Control Center GitHub'))
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$keep = 'companion', 'widget', 'speed', 'go2rtc', 'studio', 'skins', 'docs', '.github', 'claude', '.claude-plugin', 'build.ps1', 'export-github.ps1', 'publish.ps1', 'compare-exe.ps1','README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', '.gitignore'

New-Item -ItemType Directory -Force $To | Out-Null
Get-ChildItem $To -Force | Where-Object { $_.Name -ne '.git' } | Remove-Item -Recurse -Force
foreach ($item in $keep) { Copy-Item (Join-Path $root $item) $To -Recurse }
Get-ChildItem $To -Recurse -Force -Include 'key.js', 'token.txt', 'config.json', 'signins.bin', '*.log', '*.icuewidget' | Remove-Item -Force
# The included skins' .pak files are not source: they go to the skins-library release (publish.ps1), never into git.
if (Test-Path "$To\skins") { Get-ChildItem "$To\skins" -Filter *.pak -Force | Remove-Item -Force }

# Stop if anything personal slipped in.
$token = if (Test-Path "$root\data\token.txt") { (Get-Content "$root\data\token.txt" -Raw).Trim() } else { $null }
foreach ($f in Get-ChildItem $To -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\\.git\\' -and $_.Extension -ne '.exe' }) {
  $text = [IO.File]::ReadAllText($f.FullName)
  if ($token -and $text.Contains($token)) { throw "A private key is inside $($f.FullName)." }
}
if (Get-ChildItem $To -Recurse -Force -Directory | Where-Object { $_.Name -eq 'data' }) { throw 'A data folder ended up in the export.' }
# The plugin SDK guide and its starter plugin (docs\plugin-template) go with the source.
foreach ($doc in 'docs\PLUGIN-SDK.md', 'docs\plugin-template\manifest.json', 'docs\plugin-template\xcc.js') { if (-not (Test-Path (Join-Path $To $doc))) { throw "$doc is missing from the export." } }
# scrapers.json goes out with its signature (installed copies fetch both); the signing key and its scripts never do.
if (Get-ChildItem $To -Recurse -Force -File | Where-Object { $_.Name -in 'scrapers-signing.key', 'sign-scrapers.ps1', 'publish-scrapers.ps1', 'sign-release.ps1' }) { throw 'The scrapers signing key or its scripts ended up in the export.' }
if (-not (Test-Path "$To\companion\scrapers.json.sig")) { throw 'companion\scrapers.json is not signed: run .\sign-scrapers.ps1 first.' }
if (Test-Path "$root\scrapers-signing.key") {
  Add-Type -AssemblyName System.Security
  $rsa = New-Object Security.Cryptography.RSACryptoServiceProvider
  $rsa.FromXmlString([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes("$root\scrapers-signing.key"), $null, 'CurrentUser')))
  $signed = [IO.File]::ReadAllText("$To\companion\scrapers.json", [Text.Encoding]::UTF8).TrimStart([char]0xFEFF).Replace("`r", '')
  if (-not $rsa.VerifyData([Text.Encoding]::UTF8.GetBytes($signed), 'SHA256', [Convert]::FromBase64String([IO.File]::ReadAllText("$To\companion\scrapers.json.sig").Trim()))) { throw 'companion\scrapers.json changed since it was signed: run .\sign-scrapers.ps1 again.' }
}
Write-Output "Exported the source to $To"

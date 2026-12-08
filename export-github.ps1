# Copies just the source into a clean folder for GitHub: no app, no builds, no data, no key.
#   .\export-github.ps1                      to ..\Xeneon Control Center GitHub
#   .\export-github.ps1 -To 'D:\some\folder' somewhere else
# Run it again after each change; it replaces what was there (a .git folder is kept).
param([string]$To = (Join-Path (Split-Path $PSScriptRoot -Parent) 'Xeneon Control Center GitHub'))
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$keep = 'companion', 'widget', 'speed', 'go2rtc', 'studio', 'docs', 'build.ps1', 'export-github.ps1', 'publish.ps1','README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', '.gitignore'

New-Item -ItemType Directory -Force $To | Out-Null
Get-ChildItem $To -Force | Where-Object { $_.Name -ne '.git' } | Remove-Item -Recurse -Force
foreach ($item in $keep) { Copy-Item (Join-Path $root $item) $To -Recurse }
Get-ChildItem $To -Recurse -Force -Include 'key.js', 'token.txt', 'config.json', 'signins.bin', '*.log', '*.icuewidget' | Remove-Item -Force

# Stop if anything personal slipped in.
$token = if (Test-Path "$root\data\token.txt") { (Get-Content "$root\data\token.txt" -Raw).Trim() } else { $null }
foreach ($f in Get-ChildItem $To -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\\.git\\' -and $_.Extension -ne '.exe' }) {
  $text = [IO.File]::ReadAllText($f.FullName)
  if ($token -and $text.Contains($token)) { throw "A private key is inside $($f.FullName)." }
}
if (Get-ChildItem $To -Recurse -Force -Directory | Where-Object { $_.Name -eq 'data' }) { throw 'A data folder ended up in the export.' }
Write-Output "Exported the source to $To"

# Copies the layout from your Herdr config into this repo (for maintainers).
$ErrorActionPreference = "Stop"
$src = Join-Path $HOME ".config\herdr-app"
$dst = $PSScriptRoot
$mods = "idea-stripe", "idea-topbar", "idea-placeholder", "idea-dockbar", "idea-git", "idea-maven", "idea-database", "idea-viewer", "idea-projects", "idea-worktree", "idea-branches", "idea-pane", "idea-commit", "idea-toast", "idea-search", "idea-usage"

foreach ($m in $mods) {
    $to = Join-Path $dst "mods\$m"
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    robocopy (Join-Path $src "mods\$m") $to /E /XD node_modules /XF *.d.ts jsconfig.json /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy a échoué pour $m" }
}

New-Item -ItemType Directory -Force (Join-Path $dst "layouts"), (Join-Path $dst "themes") | Out-Null
Copy-Item (Join-Path $src "layouts\idea-layout.svg") (Join-Path $dst "layouts") -Force
Copy-Item (Join-Path $src "themes\idea-layout.json") (Join-Path $dst "themes") -Force
node (Join-Path $dst "tools\sanitize-layout.mjs") (Join-Path $src "layouts\idea-layout.json") (Join-Path $dst "layouts\idea-layout.json") (Join-Path $src "mods\idea-stripe\tools.js")
if ($LASTEXITCODE) { throw "sanitize-layout a échoué" }

$keys = Get-Content (Join-Path $src "keys.json") -Raw | ConvertFrom-Json
[ordered]@{ "layout:idea-layout" = $keys."layout:idea-layout" } | ConvertTo-Json -Depth 5 |
    Set-Content (Join-Path $dst "keys.json") -Encoding utf8NoBOM
Write-Host "Synchronisé dans $dst"

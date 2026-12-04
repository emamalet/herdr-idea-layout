# Installs idea-layout into your Herdr config. Run from the repo: .\install.ps1
$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$dst = Join-Path $HOME ".config\herdr-app"

foreach ($tool in "git", "node", "npm", "mvn") {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Write-Warning "$tool introuvable dans le PATH : l'outil correspondant ne fonctionnera pas." }
}

foreach ($dir in "layouts", "themes", "mods") {
    New-Item -ItemType Directory -Force (Join-Path $dst $dir) | Out-Null
    Copy-Item (Join-Path $src "$dir\*") (Join-Path $dst $dir) -Recurse -Force
}

# Side-panel copies of the shipped files/changes/agents mods (their own background colour).
node (Join-Path $src "tools\tint-mods.mjs") $dst
if ($LASTEXITCODE) { throw "tint-mods a échoué : node est requis." }

if (Get-Command npm -ErrorAction SilentlyContinue) {
    Push-Location (Join-Path $dst "mods\idea-database")
    try { npm install --omit=dev --no-audit --no-fund | Out-Null } finally { Pop-Location }
}

# Merge the shortcuts key by key; your existing bindings win, except Herdr's terminal search on
# ctrl-shift-f, which gives way to Find in Files (terminal search moves to alt-shift-f).
$keysFile = Join-Path $dst "keys.json"
$ours = Get-Content (Join-Path $src "keys.json") -Raw | ConvertFrom-Json
$theirs = if (Test-Path $keysFile) { Copy-Item $keysFile "$keysFile.bak" -Force; Get-Content $keysFile -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
foreach ($section in $ours.PSObject.Properties) {
    if (-not $theirs.($section.Name)) { $theirs | Add-Member $section.Name ([pscustomobject]@{}) }
    $mine = $theirs.($section.Name)
    foreach ($p in $section.Value.PSObject.Properties) {
        $has = $mine.PSObject.Properties.Name -contains $p.Name
        if ($has -and $section.Name -eq "terminal" -and $p.Name -eq "ctrl-shift-f" -and $mine.($p.Name) -eq "terminal.search") { $mine.($p.Name) = $p.Value }
        elseif ($has) { Write-Host "Raccourci $($p.Name) ($($section.Name)) déjà défini, conservé." }
        else { $mine | Add-Member $p.Name $p.Value }
    }
}
$theirs | ConvertTo-Json -Depth 10 | Set-Content $keysFile -Encoding utf8NoBOM

Get-ChildItem (Join-Path $src "mods") -Directory | ForEach-Object { herdr-app check (Join-Path $dst "mods\$($_.Name)") }
herdr-app do layout.switch --name idea-layout
Write-Host "idea-layout installé."

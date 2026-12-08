# Start.bat / Stop.bat
param([switch]$Stop)
$root = Split-Path $PSScriptRoot
function Get-Mine { Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*$root\backend\server.mjs*" -or $_.CommandLine -like "*$root\agent\agent.mjs*" } }
if ($Stop) {
    Get-Mine | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -Confirm:$false -ErrorAction SilentlyContinue }
    # match servers, by the process ids the agent wrote down (only if they are the game's)
    $f = "$root\agent\data\pids.json"
    if (Test-Path $f) {
        foreach ($id in @(Get-Content $f -Raw | ConvertFrom-Json)) { if ($id) { Get-Process -Id $id -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like 'TimeWatch*' } | Stop-Process -Force -Confirm:$false } }
        Set-Content $f '[]'
    }
    Write-Host 'Stopped.'
    exit 0
}
if (-not (Test-Path "$root\agent\data\agent.json")) { Write-Host 'Run Install.bat first.' -ForegroundColor Yellow; exit 1 }
$running = @(Get-Mine)
. "$PSScriptRoot\node.ps1"
$node = Find-Node
if (-not $node) { Write-Host 'Node.js is missing. Run Install.bat again.' -ForegroundColor Yellow; exit 1 }
function Start-Part($file) {
    if ($running | Where-Object { $_.CommandLine -like "*$root\$file*" }) { return }
    Start-Process $node -ArgumentList "`"$root\$file`"" -WorkingDirectory $root -WindowStyle Hidden
}
if (-not (Test-Path "$root\MACHINE-ONLY.txt")) { Start-Part 'backend\server.mjs'; Start-Sleep 2 }
Start-Part 'agent\agent.mjs'
Start-Sleep 4
if (@(Get-Mine).Count -lt $(if (Test-Path "$root\MACHINE-ONLY.txt") { 1 } else { 2 })) {
    Write-Host 'Something did not start. The last lines of its logs:' -ForegroundColor Red
    foreach ($f in 'backend\data\backend.log', 'agent\data\agent.log') { if (Test-Path "$root\$f") { Get-Content "$root\$f" -Tail 3 } }
    exit 1
}
if (Test-Path "$root\MACHINE-ONLY.txt") { Write-Host 'Running.' -ForegroundColor Green; exit 0 }
$port = ([IO.File]::ReadAllText("$root\backend\data\config.json") | ConvertFrom-Json).port
if (-not $port) { $port = 8090 }
Write-Host "Running. Admin page: http://127.0.0.1:$port/admin" -ForegroundColor Green

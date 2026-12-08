# Sets up Quantum League Self-Host on this PC (run by Install.bat).
#   -Name "My League"   the community's name                 -Open   let other PCs in (asks for administrator rights once, for the firewall)
#   -Port <number>      the backend's port (default: 8090, or the one you set before)
#   -Machine            only a server machine, for a community on another PC: -Backend https://its.address -Code <one-time code from its admin page>
#                       (-Key <the old shared key> still works where the community has not switched it off; -AllowHttp: plain http:// over the internet)
#   -Address <ip>       what players connect to for matches on this PC (default: where they reach the backend / where this PC calls from)
#   -AtBoot             start at boot, before anyone signs in (a server PC): a scheduled task as SYSTEM. The folder is then made writable only by
#                       administrators, because SYSTEM runs the scripts in it.
#   -Game <exe>  -Capacity <matches at the same time>  -Quiet
param([string]$Name, [switch]$Open, [switch]$Machine, [string]$Backend, [string]$Key, [string]$Code, [switch]$AllowHttp, [string]$Game, [int]$Capacity, [int]$Port, [string]$Address, [switch]$AtBoot, [switch]$Quiet, [switch]$Firewall, [switch]$Boot, [switch]$Parts, [switch]$MachineOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$exe = 'TimeWatch\TimeWatch\Binaries\Win64\TimeWatch-Win64-Shipping.exe'

if ($Firewall -or $Boot -or $Parts) {   # the part that needs administrator rights
    if ($Parts) { . "$PSScriptRoot\runtime.ps1"; try { Install-Parts } catch { } }   # checked again afterwards
    if ($Firewall) {
        Get-NetFirewallRule -DisplayName 'Quantum League Self-Host*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
        if (-not $MachineOnly) { New-NetFirewallRule -DisplayName 'Quantum League Self-Host (backend)' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $(if ($Port) { $Port } else { 8090 }) | Out-Null }
        New-NetFirewallRule -DisplayName 'Quantum League Self-Host (matches)' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 17800-17863 | Out-Null
    }
    if ($Boot) {
        Unregister-ScheduledTask -TaskName 'QuantumLeague-SelfHost' -Confirm:$false -ErrorAction SilentlyContinue
        $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\setup\run.ps1`"" -WorkingDirectory $root
        $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
        Register-ScheduledTask -TaskName 'QuantumLeague-SelfHost' -Action $act -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest) -Settings $set | Out-Null
        # SYSTEM runs run.ps1 and Node.js from this folder: only administrators and SYSTEM may change it (everyone may read and run it)
        & icacls.exe $root /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /T /C /Q | Out-Null
        if ($LASTEXITCODE) { throw "the folder's permissions could not be set (icacls $LASTEXITCODE)" }
    }
    exit 0
}
function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }
function Stop-Here($t) { Say $t Red; exit 1 }
function Yes($q) { if ($Quiet) { return $false }; (Read-Host "$q (y/n)") -match '^\s*y' }

Say 'Quantum League Self-Host' Cyan
. "$PSScriptRoot\node.ps1"
$node = Find-Node
if (-not $node) {
    Say 'Getting Node.js (from nodejs.org, only for this folder)...'
    try { $node = Get-OwnNode } catch { Stop-Here "Node.js could not be downloaded ($($_.Exception.Message)). Install it from https://nodejs.org (the LTS version), then run this again." }
}
Say "Node.js $(& $node -v)"
foreach ($f in 'QLClient.dll', 'QLStart.exe') { if (-not ((Test-Path "$root\client\out\$f") -or (Test-Path "$root\client\$f"))) { Stop-Here "client\$f is missing. Run client\build.bat, or use a ready-made package." } }

# the game: the host's own copy (the one from last time, or Steam's)
if (-not $Game -and (Test-Path "$root\agent\data\agent.json")) {
    $g = ([IO.File]::ReadAllText("$root\agent\data\agent.json") | ConvertFrom-Json).game
    if ($g -and (Test-Path $g)) { $Game = $g }
}
if (-not $Game) {
    $steam = (Get-ItemProperty 'HKCU:\Software\Valve\Steam' -ErrorAction SilentlyContinue).SteamPath
    $libs = @()
    if ($steam) {
        $libs += $steam
        $vdf = Join-Path $steam 'steamapps\libraryfolders.vdf'
        if (Test-Path $vdf) { $libs += [regex]::Matches((Get-Content $vdf -Raw), '"path"\s+"([^"]+)"') | ForEach-Object { $_.Groups[1].Value -replace '\\\\', '\' } }
    }
    # (a Steam library can be on a drive that is gone: [IO.Path]::Combine, which does not look at drives, unlike Join-Path)
    $Game = @($libs | ForEach-Object { [IO.Path]::Combine($_, 'steamapps\common', $exe) }) + "$(Split-Path $root)\$exe" + "$env:SystemDrive\Games\$exe" | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $Game -and -not $Quiet) { $p = (Read-Host 'Quantum League was not found. Where is its TimeWatch folder?').Trim('" '); $Game = Join-Path (Split-Path $p) $exe }
}
if (-not $Game -or -not (Test-Path $Game)) { Stop-Here 'Quantum League was not found. Install it in Steam first, then run this again.' }
$Game = (Resolve-Path $Game).Path -replace '/', '\'
Say "Game: $Game"

if (-not $Machine) {
    $configFile = "$root\backend\data\config.json"
    $old = if (Test-Path $configFile) { [IO.File]::ReadAllText($configFile) | ConvertFrom-Json } else { $null }
    if (-not $Name) { $Name = if ($old) { $old.name } elseif ($Quiet) { 'Quantum League' } else { (Read-Host 'Name of your community (Enter for "Quantum League")').Trim() }; if (-not $Name) { $Name = 'Quantum League' } }
    if (-not $Open -and -not ($old -and $old.bind -eq '0.0.0.0')) { $Open = Yes 'Should other PCs be able to join? (No: only this PC)' } elseif ($old -and $old.bind -eq '0.0.0.0') { $Open = $true }
    if (-not $Port) { $Port = if ($old -and $old.port) { $old.port } else { 8090 } }
    & $node "$root\backend\setup.mjs" --name $Name --port $Port --bind $(if ($Open) { '0.0.0.0' } else { '127.0.0.1' }) | ForEach-Object { Say $_ Yellow }
    $code = $LASTEXITCODE
    if ($code) { Stop-Here 'The backend could not be set up.' }
    & $node "$root\backend\make-catalog.mjs" $Game | ForEach-Object { Say $_ }
    if ($LASTEXITCODE) { Stop-Here 'Use your own, complete copy of the game (build 6540531).' }
    $made = [IO.File]::ReadAllText($configFile) | ConvertFrom-Json; $Key = ''; $Code = ''; $Backend = "http://127.0.0.1:$Port"   # this PC's own machine is enrolled straight into the backend below
} else {
    if (-not $Backend) { $Backend = (Read-Host 'The community''s address (like https://play.example.com)').Trim().TrimEnd('/') }
    if (-not $Code -and -not $Key) { $Code = (Read-Host 'A one-time code from its admin page (Server machines > Add a machine)').Trim() }
    # its credential must not travel in the open: https, or plain http only on this PC or a home/VPN network, unless the host accepts the risk
    try { $u = [Uri]$Backend } catch { Stop-Here "$Backend is not an address." }
    $private = $u.Host -match '^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)'
    if ($u.Scheme -eq 'http' -and -not $private -and -not $AllowHttp) {
        if ($Quiet -or -not (Yes "$Backend is plain HTTP over the internet: this PC's credential could be read on the way. Use it anyway?")) { Stop-Here 'Use the community''s https:// address (or -AllowHttp).' }
        $AllowHttp = $true
    } elseif ($u.Scheme -notin 'http', 'https') { Stop-Here 'The address must start with https:// (or http:// on your own network).' }
    try { $null = Invoke-RestMethod "$Backend/ql.json" -TimeoutSec 8; Say "Community found at $Backend" Green } catch { Say "No community answers at $Backend yet - it is set anyway; check the address." Yellow }
    if (-not $Address -and -not $Quiet) {
        $lan = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1).IPv4Address.IPAddress
        $Address = (Read-Host "What address do players use to reach this PC? (Enter: this PC's address as the community sees it; on your own network that is $lan)").Trim()
    }
    $Open = $true
}

New-Item -ItemType Directory -Force "$root\agent\data" | Out-Null
$agentFile = "$root\agent\data\agent.json"
$a = @{}
if (Test-Path $agentFile) { ([IO.File]::ReadAllText($agentFile) | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $a[$_.Name] = $_.Value } }
$a.backend = $Backend; $a.game = $Game; $a.allowHttp = [bool]$AllowHttp
if ($Code -or $Key) { $a.token = ''; $a.code = $Code; $a.key = $Key } $a.bind = $(if ($Open) { '0.0.0.0' } else { '127.0.0.1' })
if ($Capacity) { $a.capacity = $Capacity }
if ($Address) { $a.address = $Address }
[IO.File]::WriteAllText($agentFile, ($a | ConvertTo-Json))
if (-not $Machine) { & $node "$root\backend\enroll.mjs" | ForEach-Object { Say $_ }; if ($LASTEXITCODE) { Stop-Here 'The server machine on this PC could not be enrolled.' } }

if ($Machine) { Set-Content "$root\MACHINE-ONLY.txt" 'This PC only runs matches, for a community on another PC.' } else { Remove-Item "$root\MACHINE-ONLY.txt" -ErrorAction SilentlyContinue }

# start with Windows: at boot for a server PC (a scheduled task, before anyone signs in), or when you sign in
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'Quantum League Self-Host.lnk'
if (-not $AtBoot -and -not $Quiet -and $Machine) { $AtBoot = Yes 'Start it at boot, even before anyone signs in? (best for a server PC)' }
$startLink = -not $AtBoot -and (Yes 'Start it when you sign in to Windows?')

. "$PSScriptRoot\runtime.ps1"
$lacking = Get-MissingParts
$elevate = @()
if ($lacking.Count) { $elevate += '-Parts'; Say "This PC is missing Windows parts the game needs ($($lacking -join ', ')). They come from Microsoft; this can take a few minutes." }
if ($Open) { $elevate += '-Firewall'; if ($Port) { $elevate += '-Port', "$Port" } }
if ($AtBoot) { $elevate += '-Boot' }
if ($Machine) { $elevate += '-MachineOnly' }
if ($elevate.Count -gt 1 -or ($elevate.Count -eq 1 -and $elevate[0] -ne '-MachineOnly')) {
    Say 'Windows asks for permission...'
    try {
        $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList (@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"") + $elevate)
        if ($p.ExitCode) { Say "Some of it failed (code $($p.ExitCode)): check the firewall rules and the scheduled task QuantumLeague-SelfHost, or run this again." Red; if ($AtBoot -and -not (Get-ScheduledTask -TaskName 'QuantumLeague-SelfHost' -ErrorAction SilentlyContinue)) { $AtBoot = $false } }
    }
    catch { Say 'Not allowed: the firewall, start at boot and Windows parts were not changed.' Yellow; $AtBoot = $false }
}
$lacking = Get-MissingParts
if ($lacking.Count) { Say "Still missing: $($lacking -join ', '). Matches cannot run on this PC until it is there: run this again, or start Quantum League once from Steam." Red }
if ($AtBoot) { Remove-Item $link -ErrorAction SilentlyContinue; Say 'It starts at every boot (scheduled task QuantumLeague-SelfHost).' Green }
elseif ($startLink) {
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    $s.TargetPath = "$root\Start.bat"; $s.WorkingDirectory = $root; $s.WindowStyle = 7; $s.Save()
}

Say ''
Say 'Done. Start.bat starts it, Stop.bat stops it.' Green
if ($Machine) { Say 'This PC shows up under Server machines on the community''s admin page once it has connected.' }
if (-not $Machine) {
    Say "Admin page: http://127.0.0.1:$Port/admin"
    if ($made.setupCode) {
        Say 'The first time you open it, pick your own admin username and password.' Cyan
        if ($Open) { $at = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1).IPv4Address.IPAddress; if (-not $at) { $at = 'THIS-PC' }; Say "From another PC, use this link instead: http://${at}:$Port/admin#setup=$($made.setupCode)"; Say 'It works until your account exists, so do it now.' }
    }
    if ($Open) {
        $lan = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1
        if ($lan) { $ip = $lan.IPv4Address[0].IPAddress; Say "Players on your own network connect to: ${ip}:$Port" }
        # Windows' own firewall is set above; another one (ESET, Norton...) is not ours to change
        try { $fw = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName FirewallProduct -ErrorAction Stop | ForEach-Object displayName | Select-Object -Unique) } catch { $fw = @() }
        if ($fw.Count) { Say "This PC also has $($fw -join ', '). Allow incoming TCP $Port and UDP 17800-17863 there too, or nobody else can connect." Yellow }
        Say "Players elsewhere need your router to pass TCP $Port and UDP 17800-17863 on to this PC."
        Say 'For players on the internet, put https in front of it (SECURITY-DEPLOYMENT.md): their sign-ins then cannot be read on the way.' Yellow
    }
}

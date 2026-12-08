# Node.js for the backend and the match servers: the PC's own (20 or newer), or one only for this folder (runtime\node).
$nodeRoot = Join-Path (Split-Path $PSScriptRoot) 'runtime\node'
function Find-Node {
    $own = Join-Path $nodeRoot 'node.exe'
    foreach ($n in @($own, (Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source)) {
        if (-not $n -or -not (Test-Path $n)) { continue }
        try { if ([int](("$(& $n -v)" -replace '^v', '') -split '\.')[0] -ge 20) { return $n } } catch { }
    }
}
# the newest Node.js 22 from nodejs.org, checked against the checksum nodejs.org publishes
function Get-OwnNode {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    $site = 'https://nodejs.org/dist/latest-v22.x'
    $sums = (Invoke-WebRequest "$site/SHASUMS256.txt" -UseBasicParsing).Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::ASCII.GetString($sums) }
    $m = [regex]::Match($sums, '([0-9a-f]{64})\s+(node-v[\d.]+-win-x64)\.zip')
    if (-not $m.Success) { throw 'nodejs.org lists no Windows version' }
    $runtime = Split-Path $nodeRoot
    New-Item -ItemType Directory -Force $runtime | Out-Null
    $zip = Join-Path $runtime 'node.zip'
    Invoke-WebRequest "$site/$($m.Groups[2].Value).zip" -OutFile $zip -UseBasicParsing
    if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $m.Groups[1].Value) { Remove-Item $zip; throw 'the download is damaged' }
    # only node.exe and its license: npm is not needed
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    New-Item -ItemType Directory -Force $nodeRoot | Out-Null
    $z = [IO.Compression.ZipFile]::OpenRead($zip)
    try { foreach ($f in 'node.exe', 'LICENSE') { [IO.Compression.ZipFileExtensions]::ExtractToFile($z.GetEntry("$($m.Groups[2].Value)/$f"), (Join-Path $nodeRoot $f), $true) } } finally { $z.Dispose() }
    Remove-Item $zip
    return (Join-Path $nodeRoot 'node.exe')
}

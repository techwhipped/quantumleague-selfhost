# Windows parts the game needs and a fresh PC does not have (Steam usually adds them): Visual C++ and DirectX, both from Microsoft.
function Test-Part([string[]]$Dlls) { foreach ($d in $Dlls) { if (-not (Test-Path "$env:SystemRoot\System32\$d")) { return $false } }; return $true }
function Get-MissingParts {
    $m = @()
    if (-not (Test-Part 'msvcp140.dll', 'vcruntime140.dll')) { $m += 'Visual C++' }
    if (-not (Test-Part 'XINPUT1_3.dll', 'X3DAudio1_7.dll', 'XAPOFX1_5.dll')) { $m += 'DirectX' }
    return , $m
}
# needs administrator rights
function Install-Parts {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    $dir = Join-Path $env:SystemRoot ('Temp\ql-parts-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force $dir | Out-Null
    function Get-Signed($url, $name) {
        $f = Join-Path $dir $name
        Invoke-WebRequest $url -OutFile $f -UseBasicParsing
        $s = Get-AuthenticodeSignature $f
        if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') { throw "$name is not signed by Microsoft" }
        return $f
    }
    try {
        $missing = Get-MissingParts
        if ($missing -contains 'Visual C++') {
            $f = Get-Signed 'https://aka.ms/vs/17/release/vc_redist.x64.exe' 'vc_redist.x64.exe'
            Start-Process $f -ArgumentList '/install', '/quiet', '/norestart' -Wait
        }
        if ($missing -contains 'DirectX') {
            $f = Get-Signed 'https://download.microsoft.com/download/8/4/A/84A35BF1-DAFE-4AE8-82AF-AD2AE20B6B14/directx_Jun2010_redist.exe' 'directx.exe'
            Start-Process $f -ArgumentList '/Q', "/T:$dir\dx" -Wait
            Start-Process "$dir\dx\DXSETUP.exe" -ArgumentList '/silent' -Wait
        }
    } finally { Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue }
}

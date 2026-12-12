$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "1/3 Building React + Vite frontend bundle..."
Push-Location (Join-Path $Root "frontend")
try {
    $env:NODE_OPTIONS = "--dns-result-order=ipv4first"
    npm run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host "2/3 Checking PyInstaller in .venv..."
$Py = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $Py)) {
    throw "Python .venv not found at $Py"
}

Write-Host "3/3 Building standalone PawarAmp.exe..."
Push-Location $Root
try {
    & $Py -m PyInstaller --noconfirm --clean aetheramp.spec
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    $BuiltExe = Join-Path $Root "dist\PawarAmp.exe"
    $TargetExe = Join-Path $Root "PawarAmp.exe"
    $LegacyExe = Join-Path $Root "AetherAmp.exe"
    if (-not (Test-Path $BuiltExe)) {
        throw "Expected PyInstaller output not found: $BuiltExe"
    }
    if (Test-Path $LegacyExe) { Remove-Item $LegacyExe -Force }
    Copy-Item $BuiltExe $TargetExe -Force
    $SizeMB = [math]::Round((Get-Item $TargetExe).Length / 1MB, 2)
    Write-Host "EXE Ready: $TargetExe ($SizeMB MB)"
} finally {
    Pop-Location
}

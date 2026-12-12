param(
    [ValidateSet("debug", "release")]
    [string]$Variant = "debug"
)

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

Write-Host "2/3 Syncing web assets into Android APK assets/www..."
$WwwDir = Join-Path $Root "android\app\src\main\assets\www"
if (Test-Path $WwwDir) { Remove-Item $WwwDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $WwwDir | Out-Null
Copy-Item (Join-Path $Root "frontend\dist\*") $WwwDir -Recurse -Force

Write-Host "3/3 Building Android APK ($Variant)..."
Push-Location (Join-Path $Root "android")
try {
    $GradleTask = if ($Variant -eq "release") { "assembleRelease" } else { "assembleDebug" }
    .\gradlew.bat $GradleTask --no-daemon
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

$OutApk = Join-Path $Root "android\app\build\outputs\apk\$Variant\app-$Variant.apk"
if (Test-Path $OutApk) {
    $LegacyApk = Join-Path $Root "AetherAmp.apk"
    if (Test-Path $LegacyApk) { Remove-Item $LegacyApk -Force }
    $DestApk = Join-Path $Root "PawarAmp.apk"
    Copy-Item $OutApk $DestApk -Force
    Write-Host "APK Ready: $DestApk (source: $OutApk)"
}

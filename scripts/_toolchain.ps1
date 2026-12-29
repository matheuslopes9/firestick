# Caminhos compartilhados pelos scripts. Uso: . "$PSScriptRoot\_toolchain.ps1"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$Toolchain   = Join-Path $ProjectRoot '.toolchain'
$AndroidSdk  = Join-Path $Toolchain 'android-sdk'
$GradleHome  = Join-Path $Toolchain 'gradle-8.7'
$TvApp       = Join-Path $ProjectRoot 'tv-app'
$ApkPath     = Join-Path $TvApp 'app\build\outputs\apk\debug\app-debug.apk'
$ReleaseApk  = Join-Path $TvApp 'app\build\outputs\apk\release\app-release.apk'
$InstallApk  = Join-Path $ProjectRoot 'apk\TV-Painel-Android.apk'
$Adb         = Join-Path $AndroidSdk 'platform-tools\adb.exe'
$PackageName = 'com.tvpainel.app'

function Get-JdkHome {
    $jdk = Get-ChildItem -Directory -Path $Toolchain -Filter 'jdk-17*' -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if (-not $jdk) { return $null }
    return $jdk.FullName
}

function Use-Toolchain {
    $jdkHome = Get-JdkHome
    if (-not $jdkHome -or -not (Test-Path $AndroidSdk) -or -not (Test-Path $GradleHome)) {
        throw "Toolchain ausente. Rode primeiro: scripts\setup-toolchain.ps1"
    }
    $env:JAVA_HOME = $jdkHome
    $env:ANDROID_HOME = $AndroidSdk
    $env:ANDROID_SDK_ROOT = $AndroidSdk
    $env:PATH = "$jdkHome\bin;$GradleHome\bin;$AndroidSdk\platform-tools;$env:PATH"
}

function Assert-LastExit([string]$What) {
    if ($LASTEXITCODE -ne 0) { throw "$What falhou (código $LASTEXITCODE)." }
}

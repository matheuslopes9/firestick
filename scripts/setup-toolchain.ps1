#Requires -Version 5.1
<#
.SYNOPSIS
  Baixa JDK 17, Android SDK (platform 34 + build-tools) e Gradle 8.7 para .toolchain\
  Nada é instalado no sistema; para remover, basta apagar a pasta .toolchain.
  Download total ~ 700 MB.
#>
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. "$PSScriptRoot\_toolchain.ps1"

$Urls = @{
    Jdk          = 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse'
    CmdlineTools = 'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip'
    Gradle       = 'https://services.gradle.org/distributions/gradle-8.7-bin.zip'
}

function Expand-Download([string]$Url, [string]$Destination) {
    $zip = Join-Path $Toolchain ("download-" + [guid]::NewGuid() + '.zip')
    Write-Host "-> Baixando $Url"
    curl.exe -fSL --retry 3 -o $zip $Url
    Assert-LastExit "Download de $Url"
    Expand-Archive -Force -Path $zip -DestinationPath $Destination
    Remove-Item $zip
}

New-Item -ItemType Directory -Force $Toolchain | Out-Null

if (-not (Get-JdkHome)) {
    Expand-Download $Urls.Jdk $Toolchain
}

if (-not (Test-Path $GradleHome)) {
    Expand-Download $Urls.Gradle $Toolchain
}

$sdkManager = Join-Path $AndroidSdk 'cmdline-tools\latest\bin\sdkmanager.bat'
if (-not (Test-Path $sdkManager)) {
    $staging = Join-Path $Toolchain 'cmdline-staging'
    Expand-Download $Urls.CmdlineTools $staging
    $latest = Join-Path $AndroidSdk 'cmdline-tools\latest'
    New-Item -ItemType Directory -Force (Split-Path $latest) | Out-Null
    Move-Item (Join-Path $staging 'cmdline-tools') $latest
    Remove-Item -Recurse -Force $staging
}

Use-Toolchain

Write-Host '-> Aceitando licenças do Android SDK'
# O pipe do PowerShell não chega ao prompt do sdkmanager; um arquivo de respostas via cmd chega.
$answers = Join-Path $Toolchain 'licenses-answers.txt'
[IO.File]::WriteAllText($answers, ("y`r`n" * 40))
cmd /c "`"$sdkManager`" --sdk_root=`"$AndroidSdk`" --licenses < `"$answers`"" | Out-Null
Remove-Item $answers

Write-Host '-> Instalando platform-tools, android-34 e build-tools 34.0.0'
cmd /c "`"$sdkManager`" --sdk_root=`"$AndroidSdk`" platform-tools platforms;android-34 build-tools;34.0.0"
Assert-LastExit 'sdkmanager'

# O sdkmanager sai com código 0 mesmo quando pula pacotes; confere de verdade.
$required = @('platform-tools\adb.exe', 'platforms\android-34\android.jar', 'build-tools\34.0.0')
foreach ($item in $required) {
    if (-not (Test-Path (Join-Path $AndroidSdk $item))) { throw "Pacote do SDK não instalado: $item" }
}

$sdkDir = $AndroidSdk -replace '\\', '/'
Set-Content -Encoding ascii -Path (Join-Path $TvApp 'local.properties') -Value "sdk.dir=$sdkDir"

Write-Host ''
Write-Host 'Toolchain pronta. Próximo passo: scripts\build-tv.ps1' -ForegroundColor Green

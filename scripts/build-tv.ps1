#Requires -Version 5.1
<#
.SYNOPSIS
  Roda os testes unitários e gera os APKs do app Android: o de instalar em qualquer aparelho
  (apk\TV-Painel-Android.apk) e o de debug, usado pelo deploy-tv.ps1.
.PARAMETER SkipTests
  Gera o APK sem rodar os testes.
#>
param([switch]$SkipTests)

# 'Continue': no PowerShell 5.1 qualquer texto no stderr de um executável (ex.: avisos do
# javac) vira erro fatal com 'Stop'. O sucesso é checado pelo código de saída (Assert-LastExit).
$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\_toolchain.ps1"
Use-Toolchain

$tasks = @('assembleDebug', 'assembleRelease')
if (-not $SkipTests) { $tasks = @('testDebugUnitTest') + $tasks }

& gradle.bat -p "$TvApp" @tasks --console=plain
Assert-LastExit 'Build do app da TV'
New-Item -ItemType Directory -Force (Split-Path $InstallApk) | Out-Null
Copy-Item -Force $ReleaseApk $InstallApk -ErrorAction Stop

Write-Host ''
Write-Host "APK para instalar em qualquer Android: $InstallApk" -ForegroundColor Green
Write-Host 'Ou instale pela rede (ADB): scripts\deploy-tv.ps1'

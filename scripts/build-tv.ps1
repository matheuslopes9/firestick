#Requires -Version 5.1
<#
.SYNOPSIS
  Roda os testes unitários e gera o APK do app da TV (debug).
.PARAMETER SkipTests
  Gera o APK sem rodar os testes.
#>
param([switch]$SkipTests)

# 'Continue': no PowerShell 5.1 qualquer texto no stderr de um executável (ex.: avisos do
# javac) vira erro fatal com 'Stop'. O sucesso é checado pelo código de saída (Assert-LastExit).
$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\_toolchain.ps1"
Use-Toolchain

$tasks = @('assembleDebug')
if (-not $SkipTests) { $tasks = @('testDebugUnitTest') + $tasks }

& gradle.bat -p "$TvApp" @tasks --console=plain
Assert-LastExit 'Build do app da TV'

Write-Host ''
Write-Host "APK gerado: $ApkPath" -ForegroundColor Green
Write-Host 'Próximo passo: scripts\deploy-tv.ps1'

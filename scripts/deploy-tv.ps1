#Requires -Version 5.1
<#
.SYNOPSIS
  Instala o TV Painel no Firestick via ADB pela rede, libera a abertura automática
  e mostra o código de pareamento para usar no app do PC.
.PARAMETER TvIp
  IP do Firestick (padrão 10.100.1.148).
.PARAMETER TimeZone
  Fuso horário da TV (padrão America/Sao_Paulo). Fire TV novo costuma vir em GMT,
  e aí os relógios e gráficos das páginas ficam 3 h adiantados.
#>
param(
    [string]$TvIp = '10.100.1.148',
    [int]$AdbPort = 5555,
    [ValidatePattern('^[A-Za-z]+(/[A-Za-z_+-]+)+$')]
    [string]$TimeZone = 'America/Sao_Paulo'
)

# Ver build-tv.ps1: o adb escreve progresso no stderr; o sucesso é checado por Assert-LastExit.
$ErrorActionPreference = 'Continue'
. "$PSScriptRoot\_toolchain.ps1"
Use-Toolchain

$TokenWaitAttempts = 10
$Target = "${TvIp}:$AdbPort"

if (-not (Test-Path $ApkPath)) { throw "APK não encontrado. Rode antes: scripts\build-tv.ps1" }

Write-Host "-> Conectando em $Target"
& $Adb connect $Target | Write-Host
$state = (& $Adb -s $Target get-state 2>&1) -join ' '
if ($state -notmatch '\bdevice\b') {
    Write-Warning 'A TV não autorizou a conexão. Na TV deve aparecer "Permitir depuração USB?":'
    Write-Warning 'marque "Sempre permitir deste computador", confirme com o controle e rode este script de novo.'
    exit 1
}

Write-Host '-> Instalando APK'
& $Adb -s $Target install -r "$ApkPath"
Assert-LastExit 'Instalação do APK'

Write-Host '-> Liberando abertura automática (boot e comandos do PC)'
& $Adb -s $Target shell appops set $PackageName SYSTEM_ALERT_WINDOW allow

Write-Host "-> Ajustando o fuso horário da TV para $TimeZone"
# IAlarmManager.setTimeZone (transação 3 no Android 11 / Fire OS 8).
& $Adb -s $Target shell service call alarm 3 s16 $TimeZone | Out-Null
$tvZone = (& $Adb -s $Target shell getprop persist.sys.timezone) -join ''
if ($tvZone.Trim() -ne $TimeZone) {
    Write-Warning "Fuso da TV ficou '$tvZone'. Ajuste na TV: Configurações > Preferências > Data e hora > Fuso horário."
}

Write-Host '-> Abrindo o app na TV'
& $Adb -s $Target shell am start -n "$PackageName/.MainActivity" | Out-Null
Assert-LastExit 'Abertura do app'

$token = $null
for ($i = 0; $i -lt $TokenWaitAttempts -and -not $token; $i++) {
    Start-Sleep -Seconds 1
    $prefs = (& $Adb -s $Target shell run-as $PackageName cat shared_prefs/tvpainel.xml 2>$null) -join "`n"
    if ($prefs -match 'name="token">([A-Z0-9]{8})<') { $token = $Matches[1] }
}

Write-Host ''
Write-Host 'TV Painel instalado!' -ForegroundColor Green
Write-Host "  IP da TV : $TvIp"
Write-Host '  Porta    : 8765'
if ($token) {
    Write-Host "  Código   : $token" -ForegroundColor Yellow
} else {
    Write-Host '  Código   : veja na TV (aparece no canto da tela; botão ☰ mostra de novo)'
}

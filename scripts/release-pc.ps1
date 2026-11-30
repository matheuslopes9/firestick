#Requires -Version 5.1
<#
.SYNOPSIS
  Publica uma versão nova do app do PC no GitHub Releases.
  O PC controlador vê a versão em Sistema -> Atualizações e instala com um clique.
.DESCRIPTION
  1. Confere se o git está limpo e o gh logado.
  2. Sobe a versão do pc-app (patch por padrão), roda os testes.
  3. Faz commit + tag vX.Y.Z e envia ao GitHub.
  4. Gera o instalador e publica a release (Setup.exe + latest.yml + blockmap).
.PARAMETER Bump
  patch (1.0.0 -> 1.0.1), minor (1.0.0 -> 1.1.0) ou major (1.0.0 -> 2.0.0).
.PARAMETER Notes
  Texto das novidades; aparece na tela de atualização.
.EXAMPLE
  scripts\release-pc.ps1 -Notes "Corrige o rodízio da TV da recepção"
#>
param(
    [ValidateSet('patch', 'minor', 'major')][string]$Bump = 'patch',
    [string]$Notes = ''
)

# 'Continue': no PowerShell 5.1 texto no stderr de um executável vira erro fatal com 'Stop'.
$ErrorActionPreference = 'Continue'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$PcApp = Join-Path $ProjectRoot 'pc-app'

function Assert-LastExit([string]$Step) {
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Falhou: $Step (código $LASTEXITCODE)." -ForegroundColor Red
        exit 1
    }
}

Set-Location $ProjectRoot

& gh auth status *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host 'O gh não está logado. Rode: gh auth login' -ForegroundColor Red
    exit 1
}
if (git status --porcelain) {
    Write-Host 'Há mudanças sem commit. Faça o commit (ou descarte) antes de publicar.' -ForegroundColor Red
    git status --short
    exit 1
}
& git remote get-url origin *> $null
Assert-LastExit 'O repositório não tem remote "origin" no GitHub'

# O shell do VS Code herda ELECTRON_RUN_AS_NODE; ele atrapalha o electron-builder.
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

Set-Location $PcApp
$version = (& npm version $Bump --no-git-tag-version).Trim().TrimStart('v')
Assert-LastExit 'npm version'
Write-Host "Versão nova: $version" -ForegroundColor Cyan

& npm test
if ($LASTEXITCODE -ne 0) {
    git -C $ProjectRoot checkout -- pc-app/package.json pc-app/package-lock.json
    Write-Host 'Testes falharam: a versão voltou ao que era.' -ForegroundColor Red
    exit 1
}

Set-Location $ProjectRoot
git add pc-app/package.json pc-app/package-lock.json
git commit -m "chore: release pc-app v$version"
Assert-LastExit 'git commit'
git tag -a "v$version" -m "pc-app v$version"
git push origin HEAD --follow-tags
Assert-LastExit 'git push'

Set-Location $PcApp
$env:GH_TOKEN = (& gh auth token).Trim()
$builderArgs = @('--win', 'nsis', '--publish', 'always')
# As novidades vão por arquivo: aspas, & e % no texto quebrariam a linha de comando do npx.
$notesFile = $null
if ($Notes) {
    $notesFile = Join-Path $env:TEMP "tv-painel-release-notes-$version.md"
    [IO.File]::WriteAllText($notesFile, $Notes, (New-Object Text.UTF8Encoding $false))
    $builderArgs += "--config.releaseInfo.releaseNotesFile=$notesFile"
}
& npx electron-builder @builderArgs
$builderExit = $LASTEXITCODE
Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
if ($notesFile) { Remove-Item $notesFile -ErrorAction SilentlyContinue }
if ($builderExit -ne 0) {
    Write-Host 'Falhou ao gerar/publicar o instalador. A tag já foi enviada; rode "npm run release" em pc-app depois de corrigir.' -ForegroundColor Red
    exit 1
}

Write-Host ''
Write-Host "Publicado v$version. No PC controlador: Sistema -> Atualizações -> Procurar atualização." -ForegroundColor Green

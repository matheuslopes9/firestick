#Requires -Version 5.1
<#
.SYNOPSIS
  Lança uma versão nova: sobe a versão, testa, cria a tag vX.Y.Z e envia ao GitHub.
  O GitHub Actions (.github/workflows/release.yml) gera o instalador, o portátil e o APK
  e publica tudo no repositório público de releases. O PC controlador vê a versão nova
  sozinho (e em Sistema -> Atualizações).
.DESCRIPTION
  1. Confere se o git está limpo e se há o remote "origin".
  2. Sobe a versão do pc-app (patch por padrão) e roda os testes.
  3. Faz commit + tag anotada vX.Y.Z (a mensagem da tag vira as novidades da release).
  4. Envia o commit e a tag. Acompanhe em GitHub -> Actions -> Release.
  Não precisa do gh nem de token neste PC: quem publica é o Actions (secret RELEASES_TOKEN).
.PARAMETER Bump
  patch (1.0.0 -> 1.0.1), minor (1.0.0 -> 1.1.0) ou major (1.0.0 -> 2.0.0).
.PARAMETER Notes
  Texto das novidades; aparece na release e na tela de atualização do app.
.EXAMPLE
  scripts\release-pc.ps1 -Bump minor -Notes "Tela de descanso com imagem"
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

if (git status --porcelain) {
    Write-Host 'Há mudanças sem commit. Faça o commit (ou descarte) antes de lançar.' -ForegroundColor Red
    git status --short
    exit 1
}
$remote = (& git remote get-url origin 2>$null)
Assert-LastExit 'O repositório não tem remote "origin" no GitHub'
$branch = (& git rev-parse --abbrev-ref HEAD).Trim()

Set-Location $PcApp
$version = (& npm version $Bump --no-git-tag-version).Trim().TrimStart('v')
Assert-LastExit 'npm version'
Write-Host "Versão nova: $version (branch $branch)" -ForegroundColor Cyan

& npm test
if ($LASTEXITCODE -ne 0) {
    git -C $ProjectRoot checkout -- pc-app/package.json pc-app/package-lock.json
    Write-Host 'Testes falharam: a versão voltou ao que era.' -ForegroundColor Red
    exit 1
}

Set-Location $ProjectRoot
if (-not $Notes) { $Notes = "Versão $version" }
git add pc-app/package.json pc-app/package-lock.json
git commit -m "chore: release v$version"
Assert-LastExit 'git commit'
# Mensagem por arquivo: aspas e quebras de linha nas novidades não quebram a linha de comando.
$notesFile = Join-Path $env:TEMP "tv-painel-release-notes-$version.txt"
[IO.File]::WriteAllText($notesFile, $Notes, (New-Object Text.UTF8Encoding $false))
git tag -a "v$version" -F $notesFile
$tagExit = $LASTEXITCODE
Remove-Item $notesFile -ErrorAction SilentlyContinue
if ($tagExit -ne 0) {
    Write-Host 'Falhou ao criar a tag.' -ForegroundColor Red
    exit 1
}
git push origin $branch
Assert-LastExit 'git push do commit'
git push origin "v$version"
Assert-LastExit 'git push da tag'

$repoPage = $remote -replace '\.git$', '' -replace '^git@github\.com:', 'https://github.com/'
Write-Host ''
Write-Host "Tag v$version enviada. O GitHub Actions gera e publica a release (uns 10 minutos):" -ForegroundColor Green
Write-Host "  $repoPage/actions"

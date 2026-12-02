# ============================================================================
# Relais Windows -> WSL pour ouvrir l'app dans le navigateur.
#
# En WSL "mirrored", Brave/Chrome n'arrivent pas à joindre l'app dans WSL sur
# localhost:8080 (les autres programmes, si). Ce script crée un relais
# Windows (netsh portproxy, service "Assistance IP") :
#
#     navigateur -> http://localhost:8081  (Windows)  -> 127.0.0.1:8080 (WSL)
#
# Le relais n'écoute que sur ce PC (127.0.0.1 et ::1), rien n'est ouvert au réseau.
# Dans .env, mettre MAIN_APP_PUBLIC_ORIGIN=http://localhost:8081 (appels audio/vidéo).
#
# À lancer (demande les droits admin) :   .\scripts\relais-wsl-navigateur.ps1
# Pour le retirer :                       .\scripts\relais-wsl-navigateur.ps1 -Retirer
# ============================================================================

param([switch]$Retirer)

$ErrorActionPreference = "Stop"

$isAdministrator = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdministrator) {
    $arguments = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-File", "`"$PSCommandPath`"")
    if ($Retirer) { $arguments += "-Retirer" }
    Start-Process powershell.exe -Verb RunAs -ArgumentList $arguments
    return
}

$browserPort = 8081   # port ouvert dans le navigateur
$applicationPort = 8080   # port du gateway dans WSL

# On repart de zéro (pas de doublon si on relance).
netsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=$browserPort 2>$null | Out-Null
netsh interface portproxy delete v6tov4 listenaddress=::1 listenport=$browserPort 2>$null | Out-Null

if ($Retirer) {
    Write-Host "Relais retiré." -ForegroundColor Yellow
    return
}

# Le relais dépend du service "Assistance IP" (iphlpsvc).
Set-Service iphlpsvc -StartupType Automatic
Start-Service iphlpsvc

netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=$browserPort connectaddress=127.0.0.1 connectport=$applicationPort | Out-Null
netsh interface portproxy add v6tov4 listenaddress=::1 listenport=$browserPort connectaddress=127.0.0.1 connectport=$applicationPort | Out-Null

netsh interface portproxy show all
Write-Host "Relais actif : ouvrez http://localhost:$browserPort" -ForegroundColor Green

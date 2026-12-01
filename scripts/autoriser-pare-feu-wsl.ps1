# ============================================================================
# Ouvre le pare-feu pour l'app atm-chatbot qui tourne dans WSL (mode mirrored).
#
# Avec networkingMode=mirrored et firewall=true (.wslconfig), le pare-feu
# Hyper-V de WSL bloque par défaut TOUT le trafic entrant vers la distro :
# http://localhost:8080 ne répond pas depuis Windows. Ce script ajoute :
#   1. une règle Hyper-V (WSL) qui autorise l'entrée sur les ports de l'app ;
#   2. une règle Windows Defender (profil Privé, sous-réseau local) pour
#      qu'un autre appareil du même réseau (téléphone...) puisse y accéder.
#
# Ports :
#   8080 = application (gateway : carte, messagerie, appels, chatbot)
#   8000 = API du chatbot
#   5173 = frontend du chatbot (mode développement)
# La base de données (5433) n'est volontairement PAS ouverte.
#
# À lancer en administrateur :   .\scripts\autoriser-pare-feu-wsl.ps1
# Pour tout retirer :            .\scripts\autoriser-pare-feu-wsl.ps1 -Retirer
# ============================================================================

param([switch]$Retirer)

$ErrorActionPreference = "Stop"

# Relance en administrateur si besoin (une fenêtre UAC s'ouvre).
$isAdministrator = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdministrator) {
    $arguments = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-File", "`"$PSCommandPath`"")
    if ($Retirer) { $arguments += "-Retirer" }
    Start-Process powershell.exe -Verb RunAs -ArgumentList $arguments
    return
}

$wslVmCreatorId = "{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}"  # identifiant fixe de WSL
$applicationPorts = @("8080", "8000", "5173")
$hyperVRuleName = "atm-chatbot-WSL-entrant"
$defenderRuleName = "atm-chatbot-reseau-local"

# On repart toujours de zéro : relancer le script ne crée pas de doublons.
Get-NetFirewallHyperVRule -Name $hyperVRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallHyperVRule
Get-NetFirewallRule -Name $defenderRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule

if ($Retirer) {
    Write-Host "Règles atm-chatbot retirées." -ForegroundColor Yellow
    return
}

New-NetFirewallHyperVRule -Name $hyperVRuleName `
    -DisplayName "atm-chatbot : entrée vers WSL (ports $($applicationPorts -join ', '))" `
    -Direction Inbound -Action Allow -Protocol TCP `
    -LocalPorts $applicationPorts -VMCreatorId $wslVmCreatorId | Out-Null

New-NetFirewallRule -Name $defenderRuleName `
    -DisplayName "atm-chatbot : accès depuis le réseau local (ports $($applicationPorts -join ', '))" `
    -Direction Inbound -Action Allow -Protocol TCP -LocalPort $applicationPorts `
    -Profile Private -RemoteAddress LocalSubnet | Out-Null

Write-Host "Règles créées pour les ports $($applicationPorts -join ', ')." -ForegroundColor Green
Write-Host "Redémarrez WSL pour les appliquer :  wsl --shutdown  puis relancez l'app."

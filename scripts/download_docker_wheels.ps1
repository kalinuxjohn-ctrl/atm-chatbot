# Télécharge (depuis Windows) les paquets Linux / Python 3.11 de requirements/chatbot-api.txt dans docker/wheels/,
# pour construire l'image python-base sans accès Internet depuis WSL (téléchargements vers PyPI coupés depuis Docker).
# Inutile en production sous Linux : docker/python-base/Dockerfile télécharge alors lui-même depuis PyPI.
#
# Deux pièges de pip sous Windows, contournés ici :
# - `uvloop` (dépendance Linux de uvicorn[standard]) est ignoré sous Windows : il est demandé à part ;
# - `mcp` (dépendance de claude-agent-sdk) exige pywin32 « si Windows » et pip juge ce critère sur la machine qui
#   télécharge : claude-agent-sdk et mcp sont donc pris sans dépendances, et celles de Linux sont listées à la main
#   (à revoir si la version de claude-agent-sdk change dans requirements/chatbot-api.txt).
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot
# Lanceur « py » s'il existe (installation python.org), sinon « python ».
$pythonCommand = if (Get-Command py -ErrorAction SilentlyContinue) { "py" } else { "python" }
$linuxTarget = @(
    "-d", "docker/wheels", "--only-binary=:all:", "--retries", "10", "--timeout", "180",
    "--implementation", "cp", "--python-version", "3.11", "--abi", "cp311", "--abi", "abi3", "--abi", "none",
    "--platform", "manylinux2014_x86_64", "--platform", "manylinux_2_17_x86_64", "--platform", "manylinux_2_28_x86_64",
    "--platform", "manylinux_2_34_x86_64", "--platform", "linux_x86_64", "--platform", "any"
)
$packagesWithoutDependencies = @("claude-agent-sdk==0.2.200", "mcp==2.4.0")
$linuxDependenciesOfThosePackages = @(
    "anyio>=4.9", "sniffio>=1.0.0", "jsonschema>=4.20.0", "httpx2>=2.10.0", "mcp-types==2.4.0",
    "opentelemetry-api>=1.28.0", "pydantic>=2.12.0", "pyjwt[crypto]>=2.10.1", "python-multipart>=0.0.9",
    "sse-starlette>=3.0.0", "starlette>=0.27", "typing-inspection>=0.4.1"
)
$otherRequirements = Get-Content requirements/chatbot-api.txt |
    Where-Object { $_ -and $_ -notmatch '^\s*#' -and $_ -notmatch '^claude-agent-sdk' }

for ($attempt = 1; $attempt -le 5; $attempt++) {
    & $pythonCommand -m pip download @otherRequirements "uvloop>=0.15.1" @linuxDependenciesOfThosePackages @linuxTarget
    if ($LASTEXITCODE -eq 0) {
        & $pythonCommand -m pip download @packagesWithoutDependencies --no-deps @linuxTarget
        if ($LASTEXITCODE -eq 0) { Write-Host "Paquets prêts dans docker/wheels/." ; exit 0 }
    }
    Write-Host "Téléchargement interrompu (essai $attempt/5), nouvel essai..."
}
Write-Error "Échec du téléchargement après 5 essais : vérifier la connexion Internet."
exit 1

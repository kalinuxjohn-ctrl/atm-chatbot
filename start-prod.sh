#!/usr/bin/env bash
# Lancement en production : utilise la configuration de .env telle quelle (jamais modifiee),
# avec docker-compose.prod.yml au lieu de l'overlay de developpement docker-compose.local.yml.
# Usage : bash start-prod.sh [start|stop|status|logs] [--rebuild-base]
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
exec python3 scripts/start.py --production "$@"

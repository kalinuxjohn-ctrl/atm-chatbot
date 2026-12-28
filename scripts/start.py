"""Local Docker/WSL startup, without replacing existing configuration or data."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from urllib.error import URLError
from urllib.request import urlopen


ROOT = Path(__file__).resolve().parents[1]


DEVELOPMENT_CLAUDE_TOKEN_SYNC_OVERLAY = "docker/compose/compose.claude-token-sync.yaml"
# Reconnaît aussi l'ancien nom du fichier, encore présent dans un .env d'avant la structure MVC.
CLAUDE_TOKEN_SYNC_MARKER = "claude-token-sync.yaml"


def compose_command(production=False):
    # Production : docker/compose/compose.prod.yaml remplace l'overlay local, qui force le mode développement.
    overlay = "docker/compose/compose.prod.yaml" if production else "docker/compose/compose.local.yaml"
    command = [
        "docker", "compose", "--project-name", "atm-chatbot",
        "--env-file", str(ROOT / ".env"),
        # Les chemins des fichiers compose partent de la racine du dépôt, pas de docker/compose/.
        "--project-directory", str(ROOT),
        "-f", str(ROOT / "docker/compose/compose.services.yaml"),
        "-f", str(ROOT / overlay),
    ]
    # DÉVELOPPEMENT (amovible) : recopie du jeton Claude Code, si activée par la ligne COMPOSE_FILE du .env
    # (dev_tools/claude_token_sync/README.md). Les « -f » ci-dessus feraient sinon ignorer cette ligne.
    if not production and _is_claude_token_sync_enabled():
        command += ["-f", str(ROOT / DEVELOPMENT_CLAUDE_TOKEN_SYNC_OVERLAY)]
    return command


def _is_claude_token_sync_enabled():
    try:
        environment_text = (ROOT / ".env").read_text(encoding="utf-8")
    except OSError:
        return False
    return any(
        line.startswith("COMPOSE_FILE=") and CLAUDE_TOKEN_SYNC_MARKER in line
        for line in environment_text.splitlines()
    )


COMPOSE = compose_command()


def run(command, **kwargs):
    return subprocess.run(command, cwd=ROOT, check=True, text=True, **kwargs)


def read_environment():
    result = run(
        ["docker", "compose", "--env-file", str(ROOT / ".env"),
         "-f", "-", "config", "--environment"],
        input="services:\n  configuration:\n    image: busybox\n",
        capture_output=True,
    )
    return dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)


def missing_configuration(environment):
    defaults = {
        "MAIN_APP_DATABASE_PASSWORD": secrets.token_hex(24),
        "ADMIN_API_KEY": secrets.token_hex(32),
        "ATM_CHATBOT_GATEWAY_SHARED_SECRET": secrets.token_hex(32),
        "MAIN_APP_MAP_TILE_URL_TEMPLATE": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        "MAIN_APP_MAP_TILE_USER_AGENT": "atm-main-app-local-development/1.0",
    }
    return {key: value for key, value in defaults.items() if not environment.get(key)}


def prepare_configuration():
    env_path = ROOT / ".env"
    if not env_path.exists():
        env_path.write_text((ROOT / ".env.example").read_text(encoding="utf-8"), encoding="utf-8")
        env_path.chmod(0o600)
        raise RuntimeError(
            ".env cree depuis le modele. Renseigner DATABASE_URL et les cles IA, puis relancer."
        )
    environment = read_environment()
    required = ["DATABASE_URL", "VOYAGE_API_KEY"]
    provider = environment.get("LLM_PROVIDER") or "claude"
    if provider != "claude":
        raise RuntimeError("LLM_PROVIDER doit valoir claude.")
    required.append("CLAUDE_API_KEY")
    missing = [key for key in required if not environment.get(key)]
    if missing:
        raise RuntimeError(f"Renseigner dans .env : {', '.join(missing)}.")
    additions = missing_configuration(environment)
    if additions:
        with env_path.open("a", encoding="utf-8") as env_file:
            env_file.write("\n# Initialisation locale automatique (ne pas partager ces secrets).\n")
            for key, value in additions.items():
                env_file.write(f"{key}='{value}'\n")
        print("Parametres locaux manquants ajoutes a .env (valeurs non affichees).", flush=True)


PRODUCTION_REQUIRED = [
    "DATABASE_URL", "CLAUDE_API_KEY", "VOYAGE_API_KEY", "ADMIN_API_KEY",
    "ATM_CHATBOT_GATEWAY_SHARED_SECRET", "MAIN_APP_DATABASE_PASSWORD",
    "MAIN_APP_MAP_TILE_URL_TEMPLATE", "MAIN_APP_MAP_TILE_USER_AGENT", "MAIN_APP_PUBLIC_ORIGIN",
]


def check_production_configuration():
    """Production : lit .env sans jamais le modifier et refuse une configuration de développement."""
    if not (ROOT / ".env").exists():
        raise RuntimeError(".env absent : le creer depuis .env.example avec les valeurs de production.")
    environment = read_environment()
    problems = [f"{key} est vide" for key in PRODUCTION_REQUIRED if not environment.get(key)]
    if (environment.get("LLM_PROVIDER") or "claude") != "claude":
        problems.append("LLM_PROVIDER doit valoir claude")
    if (environment.get("MAIN_APP_ENVIRONMENT") or "production") != "production":
        problems.append("MAIN_APP_ENVIRONMENT doit valoir production")
    if (environment.get("MAIN_APP_COOKIE_SECURE") or "true").lower() != "true":
        problems.append("MAIN_APP_COOKIE_SECURE doit valoir true")
    if environment.get("MAIN_APP_DEVELOPMENT_AUTO_LOGIN_USERNAME"):
        problems.append("MAIN_APP_DEVELOPMENT_AUTO_LOGIN_USERNAME doit etre vide")
    origin = environment.get("MAIN_APP_PUBLIC_ORIGIN", "")
    if origin and not origin.startswith("https://"):
        problems.append("MAIN_APP_PUBLIC_ORIGIN doit etre l'adresse HTTPS publique (https://...)")
    for key, minimum in (("MAIN_APP_DATABASE_PASSWORD", 16), ("ATM_CHATBOT_GATEWAY_SHARED_SECRET", 32)):
        if environment.get(key) and len(environment[key]) < minimum:
            problems.append(f"{key} doit faire au moins {minimum} caracteres")
    if problems:
        raise RuntimeError(
            "Configuration de production invalide dans .env (non modifie) :\n  - "
            + "\n  - ".join(problems)
        )
    return environment


def published_address(service, container_port):
    address = run(
        COMPOSE + ["port", service, str(container_port)], capture_output=True,
    ).stdout.strip()
    if not address:
        raise RuntimeError(f"Aucun port publie pour {service}.")
    host, port = address.rsplit(":", 1)
    host = host.strip("[]")
    if host in ("0.0.0.0", "::", ""):
        host = "127.0.0.1"
    return host, int(port)


def published_port(service, container_port):
    return published_address(service, container_port)[1]


def check_http(url, expected_status=200):
    with urlopen(url, timeout=10) as response:
        if response.status != expected_status:
            raise RuntimeError(f"Verification HTTP echouee : {url}.")


def bootstrap_administrator():
    result = run(
        COMPOSE + ["exec", "-T", "main-app-auth", "node",
                   "app/jobs/main_app/createAdmin.js", "--check"],
        capture_output=True,
    )
    if json.loads(result.stdout)["hasActiveAdministrator"]:
        print("Administrateur actif deja present : aucun compte ni mot de passe modifie.", flush=True)
        return
    credentials_path = ROOT / ".local" / "initial-admin.json"
    if not credentials_path.exists():
        credentials = {
            "username": "admin",
            "fullName": "Administrateur",
            "password": secrets.token_urlsafe(32),
        }
        with credentials_path.open("x", encoding="utf-8") as credentials_file:
            os.chmod(credentials_path, 0o600)
            json.dump(credentials, credentials_file, indent=2)
    run(
        COMPOSE + ["exec", "-T", "main-app-auth", "node",
                   "app/jobs/main_app/createAdmin.js", "--bootstrap"],
        input=credentials_path.read_text(encoding="utf-8"),
    )
    print("Identifiants initiaux : .local/initial-admin.json (local, ignore par Git).", flush=True)
    print("Changer le mot de passe dans Mon compte, puis supprimer ce fichier.", flush=True)


def start(*, rebuild_base=False, production=False):
    if production:
        public_origin = check_production_configuration()["MAIN_APP_PUBLIC_ORIGIN"]
    else:
        prepare_configuration()
    run(COMPOSE + ["config", "--quiet"])
    print("Construction des images et demarrage (premier lancement plus long)...", flush=True)
    if rebuild_base:
        run(COMPOSE + ["build", "--no-cache", "python-base"])
    # All four Node services and the database job use the same image.
    run(COMPOSE + ["build", "chatbot-backend", "init-db", "chatbot-frontend", "main-app-auth", "main-app-gateway"])
    runtime_services = [
        "db",
        "chatbot-backend",
        "chatbot-frontend",
        "main-app-auth",
        "main-app-map",
        "main-app-messaging",
        "main-app-calls",
        "main-app-gateway",
    ]
    run(COMPOSE + ["up", "-d", "--no-build", "--wait", "--wait-timeout", "180", *runtime_services])
    if production:
        # L'API et la base ne sont pas publiees : on verifie l'application par le gateway.
        host, port = published_address("main-app-gateway", 8080)
        local_origin = f"http://{f'[{host}]' if ':' in host else host}:{port}"
        check_http(f"{local_origin}/health")
        check_http(f"{local_origin}/auth/login.html")
        bootstrap_administrator()
        print(
            f"\nApplication prete (production, configuration de .env)\n"
            f"  Adresse publique : {public_origin}\n"
            f"  Gateway (HTTP)   : {local_origin} -> a placer derriere le reverse proxy HTTPS\n"
            "  API du chatbot et PostgreSQL : non publies sur l'hote\n"
            "  Donnees de demonstration : desactivees\n"
            "\nLes donnees et les pieces jointes existantes sont conservees.\n",
            flush=True,
        )
        return
    gateway_port = published_port("main-app-gateway", 8080)
    api_port = published_port("chatbot-backend", 8000)
    database_port = published_port("db", 5432)
    origin = f"http://localhost:{gateway_port}"
    check_http(f"{origin}/health")
    check_http(f"{origin}/auth/login.html")
    check_http(f"http://localhost:{api_port}/health")
    bootstrap_administrator()
    # Adresse a ouvrir dans le navigateur : celle de .env si elle existe (ex. relais WSL
    # http://localhost:8081), sinon le gateway. La connexion n'accepte que cette adresse.
    browser_origin = (read_environment().get("MAIN_APP_PUBLIC_ORIGIN") or origin).strip().rstrip("/")
    print(
        f"\nApplication prete (developpement local, HTTP)\n"
        f"  Application    : {browser_origin}\n"
        f"  Connexion      : {browser_origin}/auth/login.html\n"
        f"  Administration : {browser_origin}/admin/\n"
        f"  ATM-Chatbot    : {browser_origin}/atm-chatbot/\n"
        f"  API / docs     : http://localhost:{api_port}/docs\n"
        f"  PostgreSQL     : localhost:{database_port}\n"
        "  Services internes : auth / carte / messages / appels : 3000 (non publie)\n"
        "  Frontend chatbot  : 5173 (interne, accessible via l'application)\n"
        "\nLes donnees et les pieces jointes existantes sont conservees.\n",
        flush=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", choices=["start", "stop", "status", "logs"], default="start")
    parser.add_argument("--rebuild-base", action="store_true", help="Reconstruire les dependances Python.")
    parser.add_argument("--production", action="store_true",
                        help="Configuration de production de .env (docker/compose/compose.prod.yaml), .env jamais modifie.")
    arguments = parser.parse_args()
    global COMPOSE
    COMPOSE = compose_command(arguments.production)
    action = arguments.action
    run(["docker", "info"], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if action != "start":
        services = run(COMPOSE + ["config", "--services"], capture_output=True).stdout.split()
        if action == "stop":
            run(COMPOSE + ["stop"] + services)
        elif action == "status":
            run(COMPOSE + ["ps", "-a"] + services)
        else:
            run(COMPOSE + ["logs", "--tail", "100", "-f"] + services)
        return
    local_directory = ROOT / ".local"
    local_directory.mkdir(mode=0o700, exist_ok=True)
    with (local_directory / "startup.lock").open("w") as lock_file:
        try:
            fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("Un autre lancement est deja en cours.") from error
        start(rebuild_base=arguments.rebuild_base, production=arguments.production)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, URLError, subprocess.CalledProcessError) as error:
        # Captured subprocess output may contain configuration values or credentials.
        print(f"Echec du lancement : {error}", file=sys.stderr)
        print("Verifier Docker/WSL, .env et les ports. Journaux : .\\start.ps1 logs", file=sys.stderr)
        sys.exit(1)

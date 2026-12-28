# Recopie automatique du jeton Claude Code (développement seulement)

## À quoi ça sert

En mode « Abonnement Claude (Claude Code) » (Administration > Accès à Claude), le backend du chatbot utilise un jeton
de l'abonnement Claude. En production, c'est un jeton d'un an créé par `claude setup-token` (`CLAUDE_CODE_OAUTH_TOKEN`).

En développement, on peut à la place utiliser le jeton de **ta** session Claude Code sous Windows. Il expire au bout de
quelques heures ; ce mécanisme le recopie tout seul :

1. Le script Windows `sync_claude_token_to_backend.py` copie le jeton et sa date d'expiration dans `.claude_token_sync/`
   (dossier du projet, ignoré par git), monté dans le conteneur `chatbot-backend`.
2. Avant chaque appel à Claude, le backend relit ce dossier. **Quand la date d'expiration est atteinte** (ou si Claude
   refuse le jeton), il dépose le signal `refresh_request` et attend quelques secondes.
3. Le script voit le signal, recopie le jeton à jour et efface le signal. Si le jeton de Windows a lui-même expiré, il
   lance une petite commande `claude -p` pour que Claude Code renouvelle sa session.

Bouton **« Synchroniser la clé »** (Administration > Accès à Claude) : dépose le même signal tout de suite, sans attendre
l'expiration, puis affiche le résultat. Si le script Windows ne tourne pas, la page le dit au bout de 45 secondes.

Le jeton n'est jamais affiché ni écrit dans un journal.

## Mise en route

1. Dans le `.env` : `COMPOSE_FILE=compose.yaml:docker/compose/compose.claude-token-sync.yaml`
   Si le projet est lancé depuis une copie dans WSL (`/root/atm-chatbot`), ajouter aussi le dossier où écrit le script :
   `CLAUDE_TOKEN_SYNC_HOST_DIRECTORY=/mnt/c/Users/<compte>/folder/atm-chatbot/.claude_token_sync`
2. `powershell -ExecutionPolicy Bypass -File dev_tools\claude_token_sync\start_claude_token_sync.ps1`
   (à relancer après chaque redémarrage du PC ; arrêt : même commande avec `-Stop`).
3. `wsl docker compose up -d chatbot-backend`, puis choisir « Abonnement Claude » dans Administration > Accès à Claude.

Journal du script : `.claude_token_sync\synchronisation.log`.

## Le retirer (production, ou fin du développement)

1. Arrêter le script (`-Stop`), supprimer la ligne `COMPOSE_FILE` du `.env`, puis `wsl docker compose up -d chatbot-backend`.
2. Supprimer ce dossier, `docker/compose/compose.claude-token-sync.yaml`, `.claude_token_sync/` et sa ligne dans `.gitignore`.
3. Côté code (facultatif) : la classe `DevelopmentTokenFileSource` et le réglage `claude_code_dev_token_sync_directory`
   (`app/services/chatbot/claude_code_token_source.py`, `app/core/chatbot/config.py`). Sans le réglage, ce code n'est jamais utilisé.

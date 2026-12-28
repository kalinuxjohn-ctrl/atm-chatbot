# Docker

Construction et lancement des conteneurs. Un sous-dossier par image ; toutes se construisent depuis la racine du dépôt.

Contenu :

- `compose/` : liste des services
- `chatbot-api/`, `chatbot-web/` : chatbot
- `main-app/` : serveurs Node
- `gateway/` : nginx, seule entrée publique
- `database-init/` : migrations et données
- `python-base/`, `wheels/` : base Python commune
- `Dockerfile.dockerignore` : fichiers autorisés dans chaque image

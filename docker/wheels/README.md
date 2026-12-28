# Paquets Python pour construire l'image hors ligne

Sous Windows + WSL, le réseau de Docker coupe souvent les téléchargements depuis PyPI pendant la construction de
`atm-python-base`. Ce dossier permet de télécharger les paquets **depuis Windows**, puis de construire sans réseau :

```powershell
powershell -ExecutionPolicy Bypass -File scripts\download_docker_wheels.ps1
wsl docker compose build python-base chatbot-backend
```

Si le dossier ne contient aucun `.whl`, `docker/python-base/Dockerfile` télécharge depuis PyPI comme avant (cas de la production
sous Linux). Les `.whl` ne sont jamais commités (`.gitignore`). À refaire après chaque changement de `requirements/chatbot-api.txt`.

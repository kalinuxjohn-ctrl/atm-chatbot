FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Client psql requis par init-db pour appliquer les migrations SQL
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq5 \
    postgresql-client \
    && rm -rf /var/lib/apt/lists/*

COPY requirements/chatbot-api.txt ./requirements.txt
COPY docker/wheels ./docker_wheels

# Si docker/wheels/ contient les paquets (téléchargés depuis Windows par scripts/download_docker_wheels.ps1),
# installation SANS Internet : sous WSL, le réseau de Docker coupe les téléchargements vers PyPI.
# Sinon (production sous Linux), téléchargement depuis PyPI comme avant. Le dossier est retiré de l'image.
RUN --mount=type=cache,target=/root/.cache/pip \
    if ls docker_wheels/*.whl > /dev/null 2>&1; then \
        pip install --no-index --find-links docker_wheels -r requirements.txt; \
    else \
        pip install --default-timeout=1000 --retries 10 -r requirements.txt; \
    fi \
    && rm -rf docker_wheels
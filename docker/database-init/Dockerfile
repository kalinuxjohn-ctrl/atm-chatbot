# Job ponctuel : migrations SQL puis chargement des données de référence.
FROM atm-python-base

WORKDIR /app

COPY app ./app
COPY database ./database

CMD ["python", "-m", "database.seed.seed_demo_data"]

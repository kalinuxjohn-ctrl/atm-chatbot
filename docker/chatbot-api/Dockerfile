# API Python du chatbot. Contexte : racine du dépôt (voir Dockerfile.dockerignore).
FROM atm-python-base

WORKDIR /app

COPY app ./app
COPY database ./database

EXPOSE 8000

CMD ["uvicorn", "app.entrypoints.chatbot_api:app", "--host", "0.0.0.0", "--port", "8000"]

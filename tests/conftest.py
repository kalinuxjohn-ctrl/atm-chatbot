"""
Réglages communs à tous les tests Python du chatbot.

Le chatbot lit le fichier .env (app/core/config.py). Si ce fichier contient
ATM_CHATBOT_GATEWAY_SHARED_SECRET (déploiement avec l'Espace techniciens), l'API
refuserait toute requête de test qui ne vient pas du gateway (401). Les tests
partent donc toujours SANS secret ; ceux qui vérifient ce mécanisme le
définissent eux-mêmes (tests/test_gateway_identity.py).
"""

import pytest
import requests

from app.core.config import settings
from app.services import claude_service


@pytest.fixture(autouse=True)
def api_without_gateway_secret(monkeypatch):
    monkeypatch.setattr(settings, "atm_chatbot_gateway_shared_secret", "")


@pytest.fixture(autouse=True)
def claude_calls_go_through_requests_post(monkeypatch):
    """
    Le service Claude envoie ses requêtes par une session HTTP partagée
    (claude_service._session). Les tests simulent `requests.post` : on fait
    passer la session par cette fonction, sinon la simulation est ignorée et
    le test interroge la vraie API Claude.
    """
    monkeypatch.setattr(claude_service._session, "post", lambda *args, **kwargs: requests.post(*args, **kwargs))

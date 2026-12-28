"""
Mode d'accès à Claude : API Anthropic (clé payante) ou abonnement Claude via Claude Code.

- Choisi par un administrateur (Administration > Accès à Claude), enregistré dans `reglage_acces_claude`
  (migration 0029). Sans choix enregistré : CLAUDE_ACCESS_MODE du .env (« api » par défaut).
- Relu au plus toutes les CACHE_SECONDS secondes : chaque appel à Claude ne coûte pas une requête SQL, et un
  changement fait par un administrateur s'applique en quelques secondes à tout le backend (tous ses processus).
- Base injoignable : le dernier mode connu reste utilisé (sinon celui du .env) et l'erreur est journalisée. Le
  chat a de toute façon besoin de la base ; ce n'est pas un repli vers un autre fournisseur.

On ne peut pas choisir un mode qui n'est pas configuré côté serveur (clé ou jeton absent) : refus explicite.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from threading import Lock
from time import monotonic
from typing import Literal

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.chatbot.config import settings
from app.core.chatbot.database import SessionLocal
from app.core.chatbot.errors import StateConflictError
from app.core.chatbot.tracing import trace
from app.models.chatbot.claude_access_setting import ClaudeAccessSetting
from app.services.chatbot.claude_code_token_source import (
    TokenSyncResult,
    build_manual_token_sync_source,
    is_claude_code_configured,
)

ClaudeAccessMode = Literal["api", "claude_code"]
ACCESS_MODES: tuple[ClaudeAccessMode, ...] = ("api", "claude_code")
CACHE_SECONDS = 5.0

_cache_lock = Lock()
_cached_mode: ClaudeAccessMode | None = None
_cached_at = 0.0


@dataclass(frozen=True)
class ClaudeAccessStatus:
    access_mode: ClaudeAccessMode
    is_chosen_by_administrator: bool
    updated_at: datetime | None
    updated_by: str | None
    is_api_configured: bool
    is_claude_code_configured: bool
    api_model: str
    claude_code_model: str
    # Copie de la clé depuis le poste Windows (développement) : activée ou non, et fin de validité de la clé copiée.
    is_token_sync_enabled: bool
    token_expires_at: datetime | None


CONNECTION_TEST_QUESTION = "Réponds seulement par le mot : OK"
# Un test doit rester lisible dans la page : la réponse affichée est coupée au-delà.
MAXIMUM_DISPLAYED_ANSWER_LENGTH = 2000


@dataclass(frozen=True)
class ClaudeConnectionTestResult:
    access_mode: str
    is_answering: bool
    elapsed_ms: int
    question: str
    answer: str
    cause: str
    tested_at: datetime


def run_connection_test(message: str | None = None) -> ClaudeConnectionTestResult:
    """
    Envoie à Claude, avec le mode actif, le message de l'administrateur (ou une petite question par défaut).
    Ne lève jamais : un échec est renvoyé avec sa cause, lisible par un administrateur.
    """
    from app.services.chatbot import claude_service  # import local : claude_service importe ce module

    question = message or CONNECTION_TEST_QUESTION
    access_mode = read_current_access_mode()
    started = monotonic()
    answer, cause = "", ""
    try:
        answer = claude_service.generate_reply(question).strip()
    except claude_service.LLMUnavailableError as error:
        cause = str(error) or "Claude n'a pas répondu."
    elapsed_ms = round((monotonic() - started) * 1000)
    trace("LLM", "Test de connexion à Claude", access_mode=access_mode, is_answering=not cause, elapsed_ms=elapsed_ms)
    return ClaudeConnectionTestResult(
        access_mode=access_mode, is_answering=not cause, elapsed_ms=elapsed_ms,
        question=question, answer=answer[:MAXIMUM_DISPLAYED_ANSWER_LENGTH], cause=cause,
        tested_at=datetime.now(timezone.utc),
    )


def synchronize_claude_code_token(administrator_name: str | None) -> TokenSyncResult:
    """Recopie tout de suite la clé depuis le poste Windows. StateConflictError (409) si la copie n'est pas activée."""
    token_source = build_manual_token_sync_source()
    if token_source is None:
        raise StateConflictError(
            "La copie automatique de la clé n'est pas activée sur ce serveur : il utilise la clé fixe de son fichier .env."
        )
    result = token_source.synchronize_now()
    trace("LLM", "Synchronisation de la clé Claude Code demandée", is_synchronized=result.is_synchronized,
          administrator=administrator_name, cause=result.cause)
    return result


def is_api_configured() -> bool:
    return bool(settings.claude_api_key.strip())


def claude_code_model() -> str:
    return settings.claude_code_model.strip() or settings.claude_model


def read_current_access_mode() -> ClaudeAccessMode:
    """Mode à utiliser pour le prochain appel à Claude (cache de quelques secondes)."""
    global _cached_mode, _cached_at
    with _cache_lock:
        if _cached_mode is not None and monotonic() - _cached_at < CACHE_SECONDS:
            return _cached_mode
    try:
        with SessionLocal() as db:
            setting = db.get(ClaudeAccessSetting, 1)
            mode = setting.access_mode if setting is not None else settings.claude_access_mode
    except SQLAlchemyError as database_error:
        mode = _cached_mode or settings.claude_access_mode
        trace("ERROR", "Mode d'accès à Claude illisible en base : dernier mode connu utilisé",
              mode=mode, cause=type(database_error).__name__)
    with _cache_lock:
        _cached_mode, _cached_at = mode, monotonic()
    return mode


def describe_access(db: Session) -> ClaudeAccessStatus:
    """État affiché dans l'administration : mode actif, qui l'a choisi, ce qui est configuré côté serveur."""
    setting = db.get(ClaudeAccessSetting, 1)
    token_sync_source = build_manual_token_sync_source()
    return ClaudeAccessStatus(
        access_mode=setting.access_mode if setting is not None else settings.claude_access_mode,
        is_chosen_by_administrator=setting is not None,
        updated_at=setting.updated_at if setting is not None else None,
        updated_by=setting.updated_by if setting is not None else None,
        is_api_configured=is_api_configured(),
        is_claude_code_configured=is_claude_code_configured(),
        api_model=settings.claude_model,
        claude_code_model=claude_code_model(),
        is_token_sync_enabled=token_sync_source is not None,
        token_expires_at=token_sync_source.read_expiration() if token_sync_source is not None else None,
    )


def change_access_mode(db: Session, access_mode: ClaudeAccessMode, administrator_name: str | None) -> ClaudeAccessStatus:
    """Enregistre le mode choisi. Refuse un mode non configuré côté serveur (StateConflictError, 409)."""
    if access_mode == "api" and not is_api_configured():
        raise StateConflictError("Aucune clé API Claude n'est configurée sur le serveur (CLAUDE_API_KEY).")
    if access_mode == "claude_code" and not is_claude_code_configured():
        raise StateConflictError(
            "Aucun jeton d'abonnement Claude n'est configuré sur le serveur (CLAUDE_CODE_OAUTH_TOKEN)."
        )
    setting = db.get(ClaudeAccessSetting, 1)
    previous_mode = setting.access_mode if setting is not None else None
    if setting is None:
        setting = ClaudeAccessSetting(id=1, access_mode=access_mode)
        db.add(setting)
    setting.access_mode = access_mode
    setting.updated_at = datetime.now().astimezone()
    setting.updated_by = administrator_name
    db.commit()
    forget_cached_access_mode()
    trace("LLM", "Mode d'accès à Claude changé", previous_mode=previous_mode, new_mode=access_mode,
          administrator=administrator_name)
    return describe_access(db)


def forget_cached_access_mode() -> None:
    """Le prochain appel relira la base (utile juste après un changement, et dans les tests)."""
    global _cached_mode, _cached_at
    with _cache_lock:
        _cached_mode, _cached_at = None, 0.0

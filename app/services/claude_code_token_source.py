"""
Jeton de l'abonnement Claude utilisé par Claude Code (claude_code_provider.py).

Deux sources :
- production : jeton fixe d'un an, créé par « claude setup-token » (CLAUDE_CODE_OAUTH_TOKEN) ;
- DÉVELOPPEMENT SEULEMENT (amovible) : jeton de la session Claude Code du développeur sous Windows, recopié dans un
  dossier partagé par le script dev_tools/claude_token_sync/sync_claude_token_to_backend.py.
  Ce jeton expire au bout de quelques heures : avant chaque appel, le backend relit le dossier ; si la date
  d'expiration est atteinte (ou si Claude a refusé le jeton), il dépose le signal « refresh_request » et attend
  quelques secondes que le script réécrive un jeton neuf.

Le jeton n'est jamais écrit dans les journaux.
"""

from __future__ import annotations

import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Protocol

from app.core.config import settings
from app.core.tracing import trace

TOKEN_FILE_NAME = "token"
EXPIRATION_FILE_NAME = "expires_at"
REFRESH_REQUEST_FILE_NAME = "refresh_request"
# Considéré expiré un peu avant l'heure : une réponse peut durer plus d'une minute.
EXPIRATION_SAFETY_MARGIN_SECONDS = 120
REFRESH_WAIT_SECONDS = 20.0
REFRESH_POLL_INTERVAL_SECONDS = 0.5


class ClaudeCodeTokenSource(Protocol):
    def read_token(self) -> str: ...

    def report_authentication_failure(self) -> None: ...


class FixedClaudeCodeToken:
    """Jeton longue durée lu dans l'environnement : rien à renouveler."""

    def __init__(self, token: str) -> None:
        self._token = token

    def read_token(self) -> str:
        return self._token

    def report_authentication_failure(self) -> None:
        return None


class DevelopmentTokenFileSource:
    """Jeton relu dans le dossier partagé avec le script Windows ; signal de renouvellement à l'expiration."""

    def __init__(
        self,
        sync_directory: Path,
        refresh_wait_seconds: float = REFRESH_WAIT_SECONDS,
        poll_interval_seconds: float = REFRESH_POLL_INTERVAL_SECONDS,
    ) -> None:
        self._sync_directory = sync_directory
        self._refresh_wait_seconds = refresh_wait_seconds
        self._poll_interval_seconds = poll_interval_seconds

    def read_token(self) -> str:
        """Meilleur jeton disponible (éventuellement vide ou expiré : Claude le refusera). Ne lève jamais."""
        token, expires_at = self._read_token_files()
        if token and not self._is_expired(expires_at):
            return token
        self.request_refresh("jeton absent" if not token else "jeton expiré")
        deadline = time.monotonic() + self._refresh_wait_seconds
        while time.monotonic() < deadline:
            time.sleep(self._poll_interval_seconds)
            token, expires_at = self._read_token_files()
            if token and not self._is_expired(expires_at):
                trace("LLM", "Jeton Claude Code renouvelé par le script de développement")
                return token
        trace("ERROR", "Aucun jeton Claude Code valide reçu : le script dev_tools/claude_token_sync tourne-t-il ?")
        return token

    def report_authentication_failure(self) -> None:
        self.request_refresh("jeton refusé par Claude")

    def request_refresh(self, reason: str) -> None:
        """Dépose le signal lu par le script Windows (heure et motif seulement, jamais le jeton)."""
        try:
            (self._sync_directory / REFRESH_REQUEST_FILE_NAME).write_text(
                f"{datetime.now(timezone.utc).isoformat()} {reason}\n", encoding="utf-8"
            )
            trace("LLM", "Demande de nouveau jeton Claude Code envoyée au script Windows", reason=reason)
        except OSError as write_error:
            trace("ERROR", "Signal de renouvellement du jeton impossible à écrire", cause=str(write_error))

    def _read_token_files(self) -> tuple[str, int | None]:
        try:
            token = (self._sync_directory / TOKEN_FILE_NAME).read_text(encoding="utf-8").strip()
        except OSError:
            return "", None
        try:
            expires_at = int((self._sync_directory / EXPIRATION_FILE_NAME).read_text(encoding="utf-8").strip())
        except (OSError, ValueError):
            expires_at = None
        return token, expires_at

    @staticmethod
    def _is_expired(expires_at_milliseconds: int | None) -> bool:
        if expires_at_milliseconds is None:
            return False  # Date inconnue : on tente ; un refus de Claude déclenchera le renouvellement.
        return time.time() >= expires_at_milliseconds / 1000 - EXPIRATION_SAFETY_MARGIN_SECONDS


def is_claude_code_configured() -> bool:
    """Vrai si un jeton (fixe) ou le dossier de synchronisation (développement) est configuré."""
    return bool(settings.claude_code_dev_token_sync_directory.strip() or settings.claude_code_oauth_token.strip())


def build_claude_code_token_source() -> ClaudeCodeTokenSource:
    """Dossier de synchronisation s'il est réglé (développement), sinon le jeton fixe (production)."""
    sync_directory = settings.claude_code_dev_token_sync_directory.strip()
    if sync_directory:
        return DevelopmentTokenFileSource(Path(sync_directory))
    return FixedClaudeCodeToken(settings.claude_code_oauth_token.strip())

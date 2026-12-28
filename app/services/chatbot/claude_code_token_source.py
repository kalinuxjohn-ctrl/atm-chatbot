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
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Protocol

from app.core.chatbot.config import settings
from app.core.chatbot.tracing import trace

TOKEN_FILE_NAME = "token"
EXPIRATION_FILE_NAME = "expires_at"
REFRESH_REQUEST_FILE_NAME = "refresh_request"
# Considéré expiré un peu avant l'heure : une réponse peut durer plus d'une minute.
EXPIRATION_SAFETY_MARGIN_SECONDS = 120
REFRESH_WAIT_SECONDS = 20.0
REFRESH_POLL_INTERVAL_SECONDS = 0.5
# Synchronisation demandée par un administrateur : plus patiente (le script peut devoir relancer Claude Code pour
# renouveler la session Windows), mais plus courte que le délai du gateway.
MANUAL_SYNC_WAIT_SECONDS = 45.0


@dataclass(frozen=True)
class TokenSyncResult:
    """Résultat d'une synchronisation demandée à la main. `cause` est vide si elle a réussi."""

    is_synchronized: bool
    expires_at: datetime | None
    cause: str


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

    def synchronize_now(self) -> TokenSyncResult:
        """
        Demande au script Windows de recopier la clé, même si elle est encore valide, et attend sa confirmation.
        Le script confirme en effaçant le signal, une fois la clé écrite. Ne lève jamais.
        """
        if not self.request_refresh("demande d'un administrateur"):
            return TokenSyncResult(False, self.read_expiration(), "Le dossier partagé avec le script n'est pas accessible.")
        request_path = self._sync_directory / REFRESH_REQUEST_FILE_NAME
        deadline = time.monotonic() + self._refresh_wait_seconds
        while request_path.exists():
            if time.monotonic() >= deadline:
                return TokenSyncResult(
                    False, self.read_expiration(),
                    "Le script de synchronisation ne répond pas. Lancez-le sur le poste Windows : "
                    "dev_tools\\claude_token_sync\\start_claude_token_sync.ps1",
                )
            time.sleep(self._poll_interval_seconds)
        token, expires_at = self._read_token_files()
        if not token or self._is_expired(expires_at):
            return TokenSyncResult(
                False, self.read_expiration(),
                "La clé recopiée est expirée : ouvrez Claude Code sur le poste Windows, puis recommencez.",
            )
        return TokenSyncResult(True, self.read_expiration(), "")

    def read_expiration(self) -> datetime | None:
        """Date d'expiration de la clé actuellement recopiée, ou None si elle est inconnue."""
        _, expires_at = self._read_token_files()
        return datetime.fromtimestamp(expires_at / 1000, timezone.utc) if expires_at is not None else None

    def request_refresh(self, reason: str) -> bool:
        """Dépose le signal lu par le script Windows (heure et motif, jamais le jeton). Faux si l'écriture échoue."""
        try:
            (self._sync_directory / REFRESH_REQUEST_FILE_NAME).write_text(
                f"{datetime.now(timezone.utc).isoformat()} {reason}\n", encoding="utf-8"
            )
            trace("LLM", "Demande de nouveau jeton Claude Code envoyée au script Windows", reason=reason)
            return True
        except OSError as write_error:
            trace("ERROR", "Signal de renouvellement du jeton impossible à écrire", cause=str(write_error))
            return False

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


def build_manual_token_sync_source() -> DevelopmentTokenFileSource | None:
    """Source à synchroniser à la main, ou None si la copie n'est pas activée (production : jeton fixe d'un an)."""
    sync_directory = settings.claude_code_dev_token_sync_directory.strip()
    if not sync_directory:
        return None
    return DevelopmentTokenFileSource(Path(sync_directory), refresh_wait_seconds=MANUAL_SYNC_WAIT_SECONDS)


def build_claude_code_token_source() -> ClaudeCodeTokenSource:
    """Dossier de synchronisation s'il est réglé (développement), sinon le jeton fixe (production)."""
    sync_directory = settings.claude_code_dev_token_sync_directory.strip()
    if sync_directory:
        return DevelopmentTokenFileSource(Path(sync_directory))
    return FixedClaudeCodeToken(settings.claude_code_oauth_token.strip())

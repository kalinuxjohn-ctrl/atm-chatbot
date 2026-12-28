"""
Administration de l'accès à Claude, protégée par la clé ADMIN_API_KEY (en-tête X-Admin-Key, ajouté par le
gateway après avoir vérifié que la session est celle d'un administrateur) :
- GET  /api/admin/claude-access        : mode actif (api / claude_code), ce qui est configuré côté serveur ;
- PUT  /api/admin/claude-access        : change de mode (refus 409 si le mode n'est pas configuré) ;
- POST /api/admin/claude-access/test   : message de l'administrateur envoyé à Claude avec le mode actif ;
- POST /api/admin/claude-access/token-sync : recopie tout de suite la clé Claude Code (développement).

Aucune logique métier ici : tout passe par claude_access_mode_service.py.
"""

from datetime import datetime
from typing import Annotated, Literal, Optional

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy.orm import Session

from app.controllers.chatbot.solution_proposal_admin_controller import require_admin
from app.core.chatbot.database import get_db
from app.services.chatbot import claude_access_mode_service

router = APIRouter(prefix="/api/admin/claude-access", tags=["admin"], dependencies=[Depends(require_admin)])


class ClaudeAccessOut(BaseModel):
    access_mode: Literal["api", "claude_code"]
    is_chosen_by_administrator: bool
    updated_at: Optional[datetime]
    updated_by: Optional[str]
    is_api_configured: bool
    is_claude_code_configured: bool
    api_model: str
    claude_code_model: str
    is_token_sync_enabled: bool
    token_expires_at: Optional[datetime]


class ClaudeAccessChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    access_mode: Literal["api", "claude_code"]


class ClaudeAccessTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


class TokenSyncOut(BaseModel):
    is_synchronized: bool
    expires_at: Optional[datetime]
    # Vide si la clé a été recopiée ; sinon la cause, en clair, avec quoi faire.
    cause: str


class ClaudeAccessTestResult(BaseModel):
    access_mode: Literal["api", "claude_code"]
    is_answering: bool
    elapsed_ms: int
    question: str
    answer: str
    # Vide si Claude a répondu ; sinon la cause, en clair, avec quoi faire.
    cause: str
    tested_at: datetime


@router.get("", response_model=ClaudeAccessOut)
def read_claude_access(db: Session = Depends(get_db)) -> ClaudeAccessOut:
    return ClaudeAccessOut(**claude_access_mode_service.describe_access(db).__dict__)


@router.put("", response_model=ClaudeAccessOut)
def change_claude_access(
    change: ClaudeAccessChange,
    db: Session = Depends(get_db),
    x_authenticated_admin_username: Optional[str] = Header(None),
) -> ClaudeAccessOut:
    status = claude_access_mode_service.change_access_mode(db, change.access_mode, x_authenticated_admin_username)
    return ClaudeAccessOut(**status.__dict__)


@router.post("/test", response_model=ClaudeAccessTestResult)
def test_claude_access(test_request: Optional[ClaudeAccessTestRequest] = None) -> ClaudeAccessTestResult:
    """Envoie le message de l'administrateur à Claude avec le mode actif (sans corps : petite question par défaut)."""
    message = test_request.message if test_request is not None else None
    return ClaudeAccessTestResult(**claude_access_mode_service.run_connection_test(message).__dict__)


@router.post("/token-sync", response_model=TokenSyncOut)
def synchronize_claude_code_token(x_authenticated_admin_username: Optional[str] = Header(None)) -> TokenSyncOut:
    """Recopie la clé sans attendre son expiration ; 409 si la copie n'est pas activée sur ce serveur."""
    result = claude_access_mode_service.synchronize_claude_code_token(x_authenticated_admin_username)
    return TokenSyncOut(**result.__dict__)

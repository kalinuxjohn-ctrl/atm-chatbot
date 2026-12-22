"""
Administration de l'accès à Claude, protégée par la clé ADMIN_API_KEY (en-tête X-Admin-Key, ajouté par le
gateway après avoir vérifié que la session est celle d'un administrateur) :
- GET  /api/admin/claude-access        : mode actif (api / claude_code), ce qui est configuré côté serveur ;
- PUT  /api/admin/claude-access        : change de mode (refus 409 si le mode n'est pas configuré) ;
- POST /api/admin/claude-access/test   : petite question à Claude avec le mode actif, pour vérifier qu'il répond.

Aucune logique métier ici : tout passe par claude_access_mode_service.py.
"""

from datetime import datetime
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from app.api.routes.admin import require_admin
from app.core.database import get_db
from app.services import claude_access_mode_service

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


class ClaudeAccessChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    access_mode: Literal["api", "claude_code"]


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
def test_claude_access() -> ClaudeAccessTestResult:
    """Une vraie petite question à Claude avec le mode actif (consomme très peu)."""
    return ClaudeAccessTestResult(**claude_access_mode_service.run_connection_test().__dict__)

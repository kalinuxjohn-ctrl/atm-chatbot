"""
Schémas Pydantic pour POST /api/chat.

Fichier séparé de chat_schema.py (qui garde SymptomSearchRequest/Response
pour la recherche de symptômes déjà en place) pour ne pas toucher un
fichier existant utilisé par une fonctionnalité différente.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field, model_validator

from app.schemas.chatbot.device_type import DeviceType
from app.schemas.chatbot.photo_schema import PhotoAttachment
from app.schemas.chatbot.image_schema import ReplyImage


class ChatRequest(BaseModel):
    conversation_id: Optional[int] = None  # absent -> nouvelle conversation
    technician_id: int  # TODO: remplacer par la dépendance d'auth existante si disponible
    # Peut être vide seulement si une photo est jointe (voir _message_or_photo).
    message: str = ""
    device_type: Optional[DeviceType] = None  # "gab" ou "tpe" uniquement ; requis par retrieval_service pour chercher ;
    # facultatif ici car mémorisé dans le contexte dès qu'il est fourni une première fois.
    # Photo de l'appareil, lue par Claude (photo_ocr_service.py), puis gardée
    # avec le message pour que le technicien la revoie dans l'historique.
    photo: Optional[PhotoAttachment] = None
    # Choisi par la page : « Arrêter » (POST /chat/stream/cancel) désigne ainsi cette réponse.
    request_id: Optional[str] = Field(None, min_length=8, max_length=64)

    @model_validator(mode="after")
    def _message_or_photo(self):
        self.message = self.message.strip()
        if not self.message and self.photo is None:
            raise ValueError("Message vide : écris un message ou joins une photo.")
        return self


class CancelReplyRequest(BaseModel):
    """Corps de POST /chat/stream/cancel : la réponse à arrêter."""

    technician_id: int
    request_id: str = Field(..., min_length=8, max_length=64)


class ChatResponse(BaseModel):
    conversation_id: int
    reply: str
    detected_error_code: Optional[str] = None
    error_code_id: Optional[int] = None
    # True quand CE message a produit des solutions (nouvelle recherche avec
    # au moins un résultat) : le frontend affiche alors « Aucune de ces
    # solutions ne fonctionne ». Champ ajouté : les clients existants l'ignorent.
    solution_proposal_available: bool = False
    intervention_add_available: bool = False
    intervention_add_problem: Optional[str] = None
    # « Aucune solution ne marche » raconté dans le chat : proposition prête (action et
    # résultat connus), complétée par CE message. Le frontend la montre ; le technicien
    # l'envoie lui-même (POST .../solution-proposals). None sinon.
    solution_proposal_draft: Optional["SolutionProposalDraftOut"] = None
    # Images des symptômes et solutions du catalogue liés au diagnostic (vide sinon).
    images: list[ReplyImage] = Field(default_factory=list)
    # Photo envoyée par le technicien avec CE message, gardée pour l'historique (vide sinon).
    user_images: list[ReplyImage] = Field(default_factory=list)


class SolutionProposalDraftOut(BaseModel):
    proposed_action: str
    result_description: str
    outcome_status: Literal["resolved", "partial"]


ChatResponse.model_rebuild()


class SavedErrorCodeRequest(BaseModel):
    conversation_id: Optional[int] = None
    technician_id: int = Field(gt=0)
    device_type: DeviceType
    error_code_id: int = Field(gt=0)


class ConversationSummary(BaseModel):
    conversation_id: int
    title: str
    created_at: datetime
    updated_at: datetime


class ConversationList(BaseModel):
    items: list[ConversationSummary]
    has_more: bool


class ConversationMessageOut(BaseModel):
    message_id: int
    role: Literal["user", "assistant"]
    content: str
    detected_error_code: Optional[str] = None
    error_code_id: Optional[int] = None
    images: list[ReplyImage] = Field(default_factory=list)
    created_at: datetime


class ConversationHistory(BaseModel):
    conversation_id: int
    device_type: DeviceType
    messages: list[ConversationMessageOut]

class ReportDraftOut(BaseModel):
    """Brouillon du rapport d'intervention tenu par le LLM (report_draft_service.py)."""

    conversation_id: int
    device_type: Optional[str] = None
    started_at: Optional[datetime] = None  # premier message du technicien
    fields: dict[str, str | bool]

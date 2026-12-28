"""
Persistance des conversations et de leur historique de messages -- du CRUD
pur, aucune logique d'interprétation. Cette logique-là vit dans
context_service.py et chat_orchestrator_service.py, pour que ce fichier
reste stable même si elle change.
"""

from __future__ import annotations

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.chatbot.errors import ReferenceNotFoundError
from app.models.chatbot.conversation import Conversation, ConversationMessage
from app.models.chatbot.technician import Technician
from app.services.chatbot import report_draft_service


def get_or_create_conversation(db: Session, conversation_id: int | None, technician_id: int) -> Conversation:
    """
    Récupère la conversation existante, ou en crée une si conversation_id
    est absent/invalide. Lève ReferenceNotFoundError (-> 404) si le
    technicien n'existe pas, plutôt qu'une erreur de clé étrangère (500).
    """
    if conversation_id is not None:
        conversation = db.get(Conversation, conversation_id)
        # Une conversation n'est reprise que par SON technicien : un autre
        # technicien qui enverrait ce conversation_id n'y a pas accès.
        if conversation is not None and conversation.technician_id == technician_id:
            return conversation
        # ID fourni mais introuvable (ou appartenant à un autre technicien) :
        # on ne bloque pas le technicien, on repart simplement sur une
        # nouvelle conversation.

    if db.get(Technician, technician_id) is None:
        raise ReferenceNotFoundError(f"Technicien {technician_id} introuvable.")

    conversation = Conversation(technician_id=technician_id)
    db.add(conversation)
    db.flush()  # attribue conversation_id sans attendre le commit de la requête
    return conversation


def mark_conversation_active(conversation: Conversation) -> None:
    """
    Date la dernière activité de la conversation (updated_at). La colonne
    n'a pas de mise à jour automatique en base : sans cet appel, elle
    resterait figée à la date de création.
    """
    conversation.updated_at = func.now()


def save_message(db: Session, conversation_id: int, role: str, content: str) -> ConversationMessage:
    message = ConversationMessage(conversation_id=conversation_id, role=role, content=content)
    db.add(message)
    db.flush()
    return message


def get_recent_messages(db: Session, conversation_id: int, limit: int = 10) -> list[ConversationMessage]:
    """
    Les `limit` derniers messages, en ordre chronologique. Sert notamment
    à retrouver la photo d'une proposition de solution.
    """
    return (
        db.query(ConversationMessage)
        .filter(ConversationMessage.conversation_id == conversation_id)
        # message_id en second critère : les messages d'une même requête
        # partagent le même created_at (now() = début de transaction).
        .order_by(ConversationMessage.created_at.desc(), ConversationMessage.message_id.desc())
        .limit(limit)
        .all()[::-1]
    )


def get_messages_after(db: Session, conversation_id: int, message_id: int = 0) -> list[ConversationMessage]:
    """Messages non encore résumés, sans supprimer les anciens échanges de la mémoire."""
    return (
        db.query(ConversationMessage)
        .filter(
            ConversationMessage.conversation_id == conversation_id,
            ConversationMessage.message_id > message_id,
        )
        .order_by(ConversationMessage.message_id.asc())
        .all()
    )


def list_conversations(db: Session, technician_id: int, offset: int, limit: int) -> dict:
    first_message = (
        db.query(ConversationMessage.content)
        .filter(
            ConversationMessage.conversation_id == Conversation.conversation_id,
            ConversationMessage.role == "user",
        )
        .order_by(ConversationMessage.message_id.asc())
        .limit(1)
        .correlate(Conversation)
        .scalar_subquery()
    )
    rows = (
        db.query(Conversation, first_message.label("title"))
        .filter(Conversation.technician_id == technician_id)
        .order_by(Conversation.updated_at.desc(), Conversation.conversation_id.desc())
        .offset(offset)
        .limit(limit + 1)
        .all()
    )
    return {
        "items": [
            {
                "conversation_id": conversation.conversation_id,
                "title": (title or "Conversation sans message")[:160],
                "created_at": conversation.created_at,
                "updated_at": conversation.updated_at,
            }
            for conversation, title in rows[:limit]
        ],
        "has_more": len(rows) > limit,
    }


def get_conversation_history(db: Session, conversation_id: int, technician_id: int) -> dict:
    conversation = (
        db.query(Conversation)
        .filter(
            Conversation.conversation_id == conversation_id,
            Conversation.technician_id == technician_id,
        )
        .first()
    )
    if conversation is None:
        raise ReferenceNotFoundError("Conversation introuvable.")
    context = conversation.context.context if conversation.context else {}
    return {
        "conversation_id": conversation.conversation_id,
        "device_type": context.get("device_type") or "gab",
        "messages": [
            {
                "message_id": message.message_id,
                "role": message.role,
                "content": message.content,
                "detected_error_code": message.detected_error_code,
                "error_code_id": message.error_code_id,
                "images": getattr(message, "images", None) or [],
                "created_at": message.created_at,
            }
            for message in get_messages_after(db, conversation_id)
        ],
    }

def get_report_draft(db: Session, conversation_id: int, technician_id: int) -> dict:
    """Brouillon du rapport d'une conversation du technicien ({} si rien n'a encore été rempli)."""
    conversation = (
        db.query(Conversation)
        .filter(
            Conversation.conversation_id == conversation_id,
            Conversation.technician_id == technician_id,
        )
        .first()
    )
    if conversation is None:
        raise ReferenceNotFoundError("Conversation introuvable.")
    context = conversation.context.context if conversation.context else {}
    draft = context.get("report_draft") if isinstance(context, dict) else None
    # Heure du premier message du technicien : début de l'intervention sur la fiche (la page la
    # convertit en heure locale ; l'heure de fin est celle où le rapport est demandé).
    started_at = (
        db.query(func.min(ConversationMessage.created_at))
        .filter(ConversationMessage.conversation_id == conversation_id, ConversationMessage.role == "user")
        .scalar()
    )
    return {
        "conversation_id": conversation.conversation_id,
        "started_at": started_at,
        "device_type": context.get("device_type") if isinstance(context, dict) else None,
        "fields": (
            report_draft_service.with_derived_fields(draft, context.get("device_type"))
            if isinstance(draft, dict) else {}
        ),
    }

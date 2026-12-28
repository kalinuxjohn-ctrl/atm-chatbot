"""
Photo jointe à un message du chat (POST /api/chat, champ "photo").

Claude y lit le texte affiché sur l'appareil (photo_ocr_service.py). La photo
est aussi gardée avec le message (image « en attente », visible seulement par
son auteur et les administrateurs) pour que le technicien la revoie dans
l'historique.
"""

from __future__ import annotations

import base64
import binascii
from typing import Literal

from pydantic import BaseModel, field_validator

from app.core.chatbot.config import settings

# Formats d'image acceptés par l'API Claude.
PhotoMediaType = Literal["image/jpeg", "image/png", "image/webp", "image/gif"]


class PhotoAttachment(BaseModel):
    media_type: PhotoMediaType
    # Contenu de l'image en base64, SANS le préfixe « data:image/...;base64, ».
    data_base64: str

    @field_validator("data_base64")
    @classmethod
    def _check_image_content(cls, value: str) -> str:
        """Refuse (422) un contenu vide, qui n'est pas du base64 ou trop lourd."""
        value = value.strip()
        try:
            image_bytes = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError) as error:
            raise ValueError("Photo illisible : contenu base64 invalide.") from error
        if not image_bytes:
            raise ValueError("Photo vide.")
        if len(image_bytes) > settings.photo_max_bytes:
            raise ValueError(
                f"Photo trop lourde ({len(image_bytes) // 1000} Ko, maximum {settings.photo_max_bytes // 1000} Ko)."
            )
        return value

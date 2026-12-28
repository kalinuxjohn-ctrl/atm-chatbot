"""
Images du catalogue : envoi (base64 dans du JSON, comme la photo du chat),
réponses de l'API, et référence d'image dans les fichiers JSON du catalogue.
"""

from __future__ import annotations

import base64
import binascii
import re
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator

from app.core.chatbot.config import settings

ImageContentType = Literal["image/jpeg", "image/png", "image/webp"]
# Nombre d'images par symptôme, par solution ou par proposition.
MAX_IMAGES_PER_ITEM = 6
FILE_NAME_PATTERN = re.compile(r"^[0-9a-f]{64}\.(jpg|png|webp)$")


class ImageUpload(BaseModel):
    content_type: ImageContentType
    # Contenu en base64, SANS le préfixe « data:image/...;base64, ».
    data_base64: str
    caption: Optional[str] = Field(None, max_length=300)
    # Remplacé par le technicien connecté derrière l'Espace techniciens.
    technician_id: Optional[int] = Field(None, gt=0)

    @field_validator("data_base64")
    @classmethod
    def _decode(cls, value: str) -> str:
        value = value.strip()
        try:
            image_bytes = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError) as error:
            raise ValueError("Image illisible : contenu base64 invalide.") from error
        if not image_bytes:
            raise ValueError("Image vide.")
        if len(image_bytes) > settings.catalog_image_max_bytes:
            raise ValueError(
                f"Image trop lourde ({len(image_bytes) // 1000} Ko, maximum {settings.catalog_image_max_bytes // 1000} Ko)."
            )
        return value

    @field_validator("caption")
    @classmethod
    def _clean_caption(cls, value: Optional[str]) -> Optional[str]:
        value = " ".join((value or "").split())
        return value or None


class ImageOut(BaseModel):
    image_id: int
    caption: Optional[str] = None
    status: Literal["pending", "published"]


class ReplyImage(BaseModel):
    """Image montrée avec une réponse du chatbot."""

    image_id: int
    caption: Optional[str] = None
    # Ce que l'image illustre : un symptôme, une solution du catalogue,
    # l'emplacement d'une pièce dans l'appareil, ou (message du technicien)
    # la photo qu'il a envoyée.
    kind: Literal["symptom", "solution", "part", "photo"]
    label: str


class CatalogImageRef(BaseModel):
    """Image citée dans database/data/actions/N.json ou database/data/images/symptomes.json."""

    file: str
    caption: Optional[str] = Field(None, max_length=300)
    # Images de symptômes : écran ou photo du matériel, et texte affiché à l'écran.
    kind: Optional[Literal["screen", "photo"]] = None
    screen_text: Optional[str] = Field(None, max_length=2000)

    @field_validator("file")
    @classmethod
    def _check_file_name(cls, value: str) -> str:
        if not FILE_NAME_PATTERN.match(value):
            raise ValueError(f"Nom d'image invalide : {value} (empreinte SHA-256 + .jpg, .png ou .webp).")
        return value


class SymptomImagesDocument(BaseModel):
    canonical_text: str = Field(..., min_length=1, max_length=500)
    images: list[CatalogImageRef] = Field(default_factory=list)


class CatalogItemImagesUpdate(BaseModel):
    """L'admin fixe la liste des images d'une solution du catalogue (ordre = ordre d'affichage)."""

    image_ids: list[int] = Field(default_factory=list, max_length=MAX_IMAGES_PER_ITEM)

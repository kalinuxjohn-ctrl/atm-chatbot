"""
Images du catalogue (symptômes et solutions), voir app/services/chatbot/image_service.py.

Technicien (derrière l'Espace techniciens, identité posée par le gateway) :
    POST /api/images                      envoi d'une photo (en attente)
    GET  /api/images/{id}/file            fichier : image publiée, ou envoyée par ce technicien

Administration (clé X-Admin-Key ajoutée par le gateway) :
    POST /api/admin/images                envoi d'une image (en attente jusqu'à l'enregistrement)
    GET  /api/admin/images/{id}/file      fichier, quel que soit son état
    PUT  /api/admin/images/{id}/caption   légende
    GET  /api/admin/action_catalog/{action_id}/images   images d'une solution du catalogue
    PUT  /api/admin/action_catalog/{action_id}/images   liste exacte des images (ordre d'affichage)
    GET  /api/admin/images                        toutes les images, avec ce qu'elles illustrent
    GET  /api/admin/images/targets                solutions et symptômes qu'une image peut illustrer
    PUT  /api/admin/images/{id}/links             légende + solutions + symptômes illustrés
    DELETE /api/admin/images/{id}                 suppression (fichier, base, JSON)
"""

import re
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.controllers.chatbot.solution_proposal_admin_controller import require_admin
from app.core.chatbot.database import get_db
from app.core.chatbot.errors import InvalidReferenceError, ReferenceNotFoundError
from app.core.chatbot.gateway_identity import effective_technician_id
from app.core.chatbot.tracing import trace
from app.schemas.chatbot.image_schema import CatalogItemImagesUpdate, ImageOut, ImageUpload
from app.models.chatbot.image import Image
from app.services.chatbot import image_service, screen_image_service

# Le nom du fichier est son empreinte : son contenu ne change jamais.
_IMMUTABLE_CACHE = "private, max-age=31536000, immutable"

router = APIRouter(prefix="/api/images", tags=["images"])
admin_router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_admin)])


def _file_response(image) -> FileResponse:
    return FileResponse(
        image_service.image_path(image),
        media_type=image.content_type,
        headers={"Cache-Control": _IMMUTABLE_CACHE, "X-Content-Type-Options": "nosniff"},
    )


@router.post("", response_model=ImageOut, status_code=201)
def envoyer_image(payload: ImageUpload, request: Request, db: Session = Depends(get_db)) -> ImageOut:
    technician_id = effective_technician_id(request, payload.technician_id)
    if not technician_id:
        raise InvalidReferenceError("Technicien inconnu : reconnectez-vous.")
    trace("REQUEST", "Image envoyée par un technicien", endpoint="/api/images")
    return image_service.to_out(image_service.store_upload(db, payload, technician_id=technician_id))


@router.get("/{image_id}/file")
def lire_image(
    image_id: int,
    request: Request,
    technician_id: Optional[int] = Query(None, description="Remplacé par le technicien connecté derrière l'Espace techniciens"),
    db: Session = Depends(get_db),
) -> FileResponse:
    viewer = effective_technician_id(request, technician_id)
    return _file_response(image_service.get_viewable_image(db, image_id, technician_id=viewer))


@admin_router.post("/images", response_model=ImageOut, status_code=201)
def envoyer_image_admin(
    payload: ImageUpload,
    db: Session = Depends(get_db),
    x_authenticated_admin_username: Optional[str] = Header(None),
) -> ImageOut:
    username = x_authenticated_admin_username if re.fullmatch(r"[a-zA-Z0-9_.-]{3,30}", x_authenticated_admin_username or "") else "admin"
    return image_service.to_out(image_service.store_upload(db, payload, admin_username=username))


@admin_router.get("/images/{image_id}/file")
def lire_image_admin(image_id: int, db: Session = Depends(get_db)) -> FileResponse:
    return _file_response(image_service.get_viewable_image(db, image_id, technician_id=None, is_admin=True))


class CaptionUpdate(BaseModel):
    caption: Optional[str] = Field(None, max_length=300)


@admin_router.put("/images/{image_id}/caption", response_model=ImageOut)
def modifier_legende(image_id: int, payload: CaptionUpdate, db: Session = Depends(get_db)) -> ImageOut:
    image = image_service.set_caption(db, image_id, payload.caption)
    db.commit()
    # La légende est aussi dans les JSON : on les réécrit pour les solutions et symptômes qui l'utilisent.
    action_ids = [link.action_id for link in db.query(image_service.ActionImage).filter_by(image_id=image_id).all()]
    has_symptoms = db.query(image_service.SymptomImage).filter_by(image_id=image_id).first() is not None
    image_service.sync_documents(db, action_ids=action_ids, symptoms=has_symptoms)
    return image_service.to_out(image)


@admin_router.get("/action_catalog/{action_id}/images", response_model=list[ImageOut])
def lister_images_solution(action_id: int, db: Session = Depends(get_db)) -> list[ImageOut]:
    return [image_service.to_out(image) for image in image_service.images_of_actions(db, [action_id])[action_id]]


@admin_router.put("/action_catalog/{action_id}/images", response_model=list[ImageOut])
def remplacer_images_solution(
    action_id: int, payload: CatalogItemImagesUpdate, db: Session = Depends(get_db),
) -> list[ImageOut]:
    try:
        image_service.replace_action_images(db, action_id, payload.image_ids)
        db.commit()
    except Exception:
        db.rollback()
        raise
    image_service.sync_documents(db, action_ids=[action_id])
    trace("ADMIN", "Images d'une solution du catalogue modifiées", action_id=action_id, image_count=len(payload.image_ids))
    return [image_service.to_out(image) for image in image_service.images_of_actions(db, [action_id])[action_id]]


# ---- Rubrique « Images du diagnostic » ------------------------------------

class ImageLinksUpdate(BaseModel):
    caption: Optional[str] = Field(None, max_length=300)
    # Clés renvoyées par GET /api/admin/images/targets ("action:12", "symptom:4" ou "text:<texte>").
    solutions: list[str] = Field(default_factory=list, max_length=image_service.MAX_TARGETS)
    symptoms: list[str] = Field(default_factory=list, max_length=image_service.MAX_TARGETS)
    # Écran ou photo du matériel, et texte de l'écran (corrigé par l'admin).
    # Absent : la lecture faite par Claude est gardée.
    image_kind: Optional[Literal["screen", "photo"]] = None
    screen_text: Optional[str] = Field(None, max_length=screen_image_service.MAX_SCREEN_TEXT)
    reading_edited: bool = False


@admin_router.get("/images")
def lister_images(db: Session = Depends(get_db)) -> list[dict]:
    return image_service.list_admin_images(db)


@admin_router.get("/images/targets")
def cibles_images(db: Session = Depends(get_db)) -> dict:
    return image_service.link_targets(db)


@admin_router.put("/images/{image_id}/links")
def rattacher_image(image_id: int, payload: ImageLinksUpdate, db: Session = Depends(get_db)) -> dict:
    for key in payload.solutions + payload.symptoms:
        if len(key) > 2000:
            raise InvalidReferenceError("Texte de solution ou de symptôme trop long.")
    if payload.reading_edited:
        image = db.get(Image, image_id)
        if image is None:
            raise ReferenceNotFoundError("Image introuvable.")
        screen_image_service.set_screen_reading(db, image, payload.image_kind, payload.screen_text)
    return image_service.set_image_links(
        db, image_id, caption=payload.caption, solution_keys=payload.solutions, symptom_keys=payload.symptoms,
    )


@admin_router.post("/images/{image_id}/read-screen")
def relire_ecran(image_id: int, db: Session = Depends(get_db)) -> dict:
    """Relit l'image avec Claude (écran ou matériel, texte affiché) et renvoie l'image à jour."""
    image = db.get(Image, image_id)
    if image is None:
        raise ReferenceNotFoundError("Image introuvable.")
    screen_image_service.read_image(db, image)
    db.commit()
    image_service.sync_documents(db, symptoms=True)
    return next(item for item in image_service.list_admin_images(db) if item["image_id"] == image_id)


@admin_router.delete("/images/{image_id}", status_code=204)
def supprimer_image(image_id: int, db: Session = Depends(get_db)) -> None:
    image_service.delete_admin_image(db, image_id)

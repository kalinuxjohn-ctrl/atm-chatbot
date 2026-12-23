"""
Images du catalogue (symptômes et solutions), voir app/services/image_service.py.

Technicien (derrière l'Espace techniciens, identité posée par le gateway) :
    POST /api/images                      envoi d'une photo (en attente)
    GET  /api/images/{id}/file            fichier : image publiée, ou envoyée par ce technicien

Administration (clé X-Admin-Key ajoutée par le gateway) :
    POST /api/admin/images                envoi d'une image (en attente jusqu'à l'enregistrement)
    GET  /api/admin/images/{id}/file      fichier, quel que soit son état
    PUT  /api/admin/images/{id}/caption   légende
    GET  /api/admin/action_catalog/{action_id}/images   images d'une solution du catalogue
    PUT  /api/admin/action_catalog/{action_id}/images   liste exacte des images (ordre d'affichage)
"""

import re
from typing import Optional

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.routes.admin import require_admin
from app.core.database import get_db
from app.core.errors import InvalidReferenceError
from app.core.gateway_identity import effective_technician_id
from app.core.tracing import trace
from app.schemas.image_schema import CatalogItemImagesUpdate, ImageOut, ImageUpload
from app.services import image_service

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

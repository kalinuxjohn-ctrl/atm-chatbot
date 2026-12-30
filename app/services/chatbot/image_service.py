"""
Images des symptômes et des solutions du catalogue (migration 0031).

- Fichiers : dossier database/data/images/ (settings.catalog_images_dir), nommés par
  leur empreinte SHA-256 : la même image envoyée deux fois n'est stockée
  qu'une fois. Le format est reconnu par le contenu du fichier, jamais par
  ce que le client annonce.
- Base : `image` (une ligne par fichier), image_symptome et image_action.
- Sources durables, comme les solutions : chaque database/data/actions/N.json liste
  les images de la solution, database/data/images/symptomes.json celles des symptômes.
  init-db les recharge (database/loaders/load_catalog_images.py).

Une image envoyée est « pending » : elle n'apparaît dans le diagnostic
qu'une fois rattachée au catalogue (« published »), c'est-à-dire quand
l'admin enregistre ou approuve la solution qui la contient.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

from sqlalchemy import bindparam, text
from sqlalchemy.orm import Session

from app.core.chatbot.config import settings
from app.core.chatbot.errors import InvalidReferenceError, ReferenceNotFoundError
from app.core.chatbot.tracing import trace
from app.models.chatbot.catalog import Action, Symptom
from app.models.chatbot.image import ActionImage, Image, SymptomImage
from app.schemas.chatbot.catalog_schema import ActionCatalogDocument
from app.schemas.chatbot.image_schema import (
    MAX_IMAGES_PER_ITEM,
    CatalogImageRef,
    ImageOut,
    ImageUpload,
    SymptomImagesDocument,
)
from app.services.chatbot import action_catalog_document_service as action_documents

# Images jointes à une réponse du chatbot, au plus.
MAX_REPLY_IMAGES = 12
SYMPTOM_DOCUMENT_NAME = "symptomes.json"
_EFFECTIVE_OUTCOMES = ("resolved", "partial")
_EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
_CONTENT_TYPES = {extension: content_type for content_type, extension in _EXTENSIONS.items()}


# ====================================================================
# Fichiers
# ====================================================================

def directory() -> Path:
    return Path(settings.catalog_images_dir)


def detect_content_type(data: bytes) -> str:
    """Type réel d'après les premiers octets ; refuse tout ce qui n'est pas JPEG, PNG ou WebP."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    raise InvalidReferenceError("Format d'image non reconnu : envoyez une photo JPEG, PNG ou WebP.")


def image_path(image: Image) -> Path:
    return directory() / image.file_name


def _write_atomically(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o644)
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


# ====================================================================
# Envoi et lecture
# ====================================================================

def store_upload(
    db: Session, upload: ImageUpload, *, technician_id: int | None = None, admin_username: str | None = None,
    commit: bool = True,
) -> Image:
    """
    Enregistre le fichier (s'il est nouveau) et sa ligne « pending ».
    commit=False : la ligne est seulement préparée (flush), validée avec le
    reste de la requête (photo d'un message du chat).
    """
    data = base64.b64decode(upload.data_base64)
    content_type = detect_content_type(data)
    file_name = f"{hashlib.sha256(data).hexdigest()}.{_EXTENSIONS[content_type]}"

    existing = db.query(Image).filter(Image.file_name == file_name).first()
    if (
        existing is not None and technician_id is not None
        and existing.status != "published" and existing.uploaded_by_technician_id != technician_id
    ):
        # Même fichier, encore en attente chez un autre : chacun garde sa propre
        # image, sinon l'envoi de ce technicien serait refusé (check_images).
        own_hash = hashlib.sha256(data + f"|technicien:{technician_id}".encode()).hexdigest()
        file_name = f"{own_hash}.{_EXTENSIONS[content_type]}"
        existing = db.query(Image).filter(Image.file_name == file_name).first()
    if existing is not None:
        # Même fichier déjà connu : on le réutilise (sa légende est gardée si la nouvelle est vide).
        if upload.caption and existing.status == "pending":
            existing.caption = upload.caption
            db.commit() if commit else db.flush()
        return existing

    path = directory() / file_name
    if not path.exists():
        _write_atomically(path, data)
    image = Image(
        file_name=file_name,
        content_type=content_type,
        byte_size=len(data),
        caption=upload.caption,
        status="pending",
        uploaded_by_technician_id=technician_id,
        uploaded_by_admin=admin_username,
    )
    db.add(image)
    if commit:
        db.commit()
        db.refresh(image)
    else:
        db.flush()
    trace("IMAGES", "Image reçue", image_id=image.image_id, byte_size=image.byte_size, by_admin=admin_username is not None)
    return image


def to_out(image: Image) -> ImageOut:
    return ImageOut(image_id=image.image_id, caption=image.caption, status=image.status)


def get_viewable_image(db: Session, image_id: int, *, technician_id: int | None, is_admin: bool = False) -> Image:
    """
    Une image publiée se montre à tout utilisateur connecté ; une image en
    attente seulement à celui qui l'a envoyée et aux administrateurs.
    Sinon 404, sans dire si l'image existe.
    """
    image = db.get(Image, image_id)
    visible = image is not None and (
        is_admin
        or image.status == "published"
        or (technician_id is not None and image.uploaded_by_technician_id == technician_id)
    )
    if not visible or not image_path(image).is_file():
        trace("IMAGES", "Image refusée ou absente", image_id=image_id, by_admin=is_admin)
        raise ReferenceNotFoundError("Image introuvable.")
    return image


def set_caption(db: Session, image_id: int, caption: str | None) -> Image:
    image = db.get(Image, image_id)
    if image is None:
        raise ReferenceNotFoundError("Image introuvable.")
    image.caption = " ".join((caption or "").split())[:300] or None
    db.flush()
    trace("IMAGES", "Légende d'image modifiée", image_id=image_id, has_caption=image.caption is not None)
    return image


# ====================================================================
# Contrôle des images citées dans une demande
# ====================================================================

def check_images(db: Session, image_ids: list[int] | None, *, technician_id: int | None = None) -> list[int]:
    """
    Vérifie les images citées (sans doublon, au plus MAX_IMAGES_PER_ITEM).
    Avec technician_id : chaque image doit avoir été envoyée par ce technicien
    ou être déjà publiée — impossible de s'approprier la photo d'un collègue.
    """
    unique_ids = list(dict.fromkeys(image_ids or []))
    if len(unique_ids) > MAX_IMAGES_PER_ITEM:
        raise InvalidReferenceError(f"Au plus {MAX_IMAGES_PER_ITEM} images par élément.")
    for image_id in unique_ids:
        image = db.get(Image, image_id)
        if image is None:
            raise InvalidReferenceError(f"Image {image_id} introuvable.")
        if technician_id is not None and image.status != "published" and image.uploaded_by_technician_id != technician_id:
            raise InvalidReferenceError(f"Image {image_id} introuvable.")
    return unique_ids


# ====================================================================
# Rattachement au catalogue
# ====================================================================

def publish_images(db: Session, image_ids: list[int]) -> None:
    """Rend des images visibles dans le diagnostic (photos d'emplacement des pièces). flush non fait."""
    _publish(db, image_ids)
    if image_ids:
        trace("IMAGES", "Photos publiées", image_count=len(image_ids))


def existing_ids(db: Session, image_ids: list[int] | None) -> list[int]:
    """Les images encore en base, dans le même ordre (une photo a pu être supprimée entre-temps)."""
    return [image_id for image_id in dict.fromkeys(image_ids or []) if db.get(Image, image_id) is not None]


def cited_elsewhere(
    db: Session, image_ids: list[int] | None, *, add_id: int | None = None, proposal_id: int | None = None,
) -> set[int]:
    """
    Images encore citées par une AUTRE demande (en attente ou approuvée), par
    un message du chat ou par un modèle d'équipement : les supprimer casserait cette demande ou l'historique.
    """
    if not image_ids:
        return set()
    rows = db.execute(text(
        "WITH citations AS ("
        "SELECT image_id::int FROM ajout_intervention, "
        "jsonb_array_elements_text(jsonb_path_query_array(content, '$.symptoms[*].image_ids[*]') "
        "|| jsonb_path_query_array(content, '$.actions[*].image_ids[*]') "
        "|| jsonb_path_query_array(content, '$.parts[*].image_ids[*]')) image_id "
        "WHERE status <> 'rejected' AND intervention_add_id <> :add_id "
        "UNION SELECT unnest(image_ids) FROM proposition_solution "
        "WHERE status <> 'rejected' AND proposal_id <> :proposal_id "
        "UNION SELECT image_id::int FROM proposition_solution, "
        "jsonb_array_elements_text(jsonb_path_query_array(COALESCE(parts, '[]'::jsonb), '$[*].image_ids[*]')) image_id "
        "WHERE status <> 'rejected' AND proposal_id <> :proposal_id "
        "UNION SELECT image_id::int FROM message_conversation, "
        "jsonb_array_elements_text(jsonb_path_query_array(COALESCE(images, '[]'::jsonb), '$[*].image_id')) image_id "
        "UNION SELECT image_id FROM modele_appareil WHERE image_id IS NOT NULL"
        ") SELECT image_id FROM citations WHERE image_id = ANY(:ids)"
    ), {"ids": list(image_ids), "add_id": add_id or 0, "proposal_id": proposal_id or 0}).all()
    return {row.image_id for row in rows}


def _hide_unlinked(db: Session, image_ids: list[int]) -> None:
    """Images qui n'illustrent plus rien : de nouveau « en attente », donc plus annoncées comme montrées."""
    if not image_ids:
        return
    part_images = _part_image_ids(db)
    for image_id in image_ids:
        if image_id in part_images or any(
            db.query(link).filter_by(image_id=image_id).first() is not None for link in (ActionImage, SymptomImage)
        ):
            continue
        image = db.get(Image, image_id)
        if image is not None:
            image.status = "pending"
    db.flush()


def _publish(db: Session, image_ids: list[int]) -> None:
    for image_id in image_ids:
        image = db.get(Image, image_id)
        if image is not None and image.status != "published":
            image.status = "published"


def add_symptom_images(db: Session, symptom_id: int, image_ids: list[int]) -> bool:
    """Ajoute des images à un symptôme du catalogue (les siennes restent). flush seulement."""
    return _add_links(db, SymptomImage, "symptom_id", symptom_id, image_ids)


def add_action_images(db: Session, action_id: int, image_ids: list[int]) -> bool:
    """Ajoute des images à une solution du catalogue (les siennes restent). flush seulement."""
    return _add_links(db, ActionImage, "action_id", action_id, image_ids)


def _add_links(db: Session, link_model, key: str, item_id: int, image_ids: list[int]) -> bool:
    image_ids = existing_ids(db, image_ids)
    if not image_ids:
        return False
    existing = {
        link.image_id: link
        for link in db.query(link_model).filter(getattr(link_model, key) == item_id).all()
    }
    next_order = max((link.display_order for link in existing.values()), default=-1) + 1
    changed = False
    for image_id in dict.fromkeys(image_ids):
        if image_id in existing:
            continue
        db.add(link_model(image_id=image_id, display_order=next_order, **{key: item_id}))
        next_order += 1
        changed = True
    _publish(db, list(image_ids))
    db.flush()
    if link_model is SymptomImage:
        # Image de symptôme : Claude dira si c'est un écran et lira son texte,
        # en arrière-plan, une fois l'enregistrement validé.
        from app.services.chatbot import screen_image_service  # import tardif : il importe ce module
        screen_image_service.queue_reading(db, list(image_ids))
    return changed


def replace_action_images(db: Session, action_id: int, image_ids: list[int]) -> None:
    """Fixe la liste exacte des images d'une solution (gestion du catalogue par l'admin). flush seulement."""
    if db.get(Action, action_id) is None:
        raise ReferenceNotFoundError(f"Action {action_id} introuvable dans le catalogue.")
    image_ids = check_images(db, image_ids)
    removed = [
        link.image_id for link in db.query(ActionImage).filter(ActionImage.action_id == action_id).all()
        if link.image_id not in image_ids
    ]
    db.query(ActionImage).filter(ActionImage.action_id == action_id).delete(synchronize_session=False)
    for order, image_id in enumerate(image_ids):
        db.add(ActionImage(action_id=action_id, image_id=image_id, display_order=order))
    _publish(db, image_ids)
    db.flush()
    _hide_unlinked(db, removed)
    trace("IMAGES", "Images d'une solution remplacées", action_id=action_id, image_count=len(image_ids))


def discard_pending(
    db: Session, image_ids: list[int] | None, *, add_id: int | None = None, proposal_id: int | None = None,
) -> list[Path]:
    """
    Images d'une demande rejetée ou retirées par l'admin : lignes supprimées
    si elles sont encore en attente (une image publiée sert déjà ailleurs) et
    si aucune autre demande ni aucun message du chat ne les cite.
    add_id / proposal_id : la demande concernée, qui ne compte pas.
    flush seulement ; renvoie les fichiers à effacer APRÈS le commit (remove_files).
    """
    paths = []
    still_cited = cited_elsewhere(db, image_ids, add_id=add_id, proposal_id=proposal_id)
    for image_id in dict.fromkeys(image_ids or []):
        image = db.get(Image, image_id)
        if image is None or image.status != "pending" or image_id in still_cited:
            continue
        paths.append(image_path(image))
        db.delete(image)
    db.flush()
    if paths:
        trace("IMAGES", "Images en attente supprimées", image_count=len(paths))
    return paths


def delete_images(db: Session, image_ids: list[int] | None) -> tuple[list[Path], list[int], bool]:
    """
    Photos retirées par l'admin d'une intervention déjà approuvée : supprimées,
    quel que soit leur état (leurs liens au catalogue partent avec, ON DELETE CASCADE).
    flush seulement ; renvoie (fichiers à effacer après le commit, solutions dont
    le JSON est à réécrire, True si un symptôme perd une image).
    """
    paths, action_ids, symptoms_changed = [], set(), False
    for image_id in dict.fromkeys(image_ids or []):
        image = db.get(Image, image_id)
        if image is None:
            continue
        action_ids.update(link.action_id for link in db.query(ActionImage).filter_by(image_id=image_id).all())
        symptoms_changed |= db.query(SymptomImage).filter_by(image_id=image_id).first() is not None
        paths.append(image_path(image))
        db.delete(image)
    db.flush()
    return paths, sorted(action_ids), symptoms_changed


def unlink_from_intervention(
    db: Session, intervention_id: int, add_id: int,
    action_links: set[tuple[int, int]], symptom_links: set[tuple[int, int]], removed_ids: list[int],
) -> tuple[list[Path], list[int], bool]:
    """
    Photos retirées ou déplacées dans une intervention approuvée.
    action_links / symptom_links : couples (élément du catalogue, image) que
    cette intervention ne justifie plus ; gardés si une autre intervention
    approuvée les justifie. removed_ids : photos que l'intervention ne cite
    plus du tout, supprimées seulement si plus rien d'autre ne s'en sert.
    flush seulement ; même retour que delete_images.
    """
    action_ids, symptoms_changed = set(), False
    for link_model, key, links, table in (
        (ActionImage, "action_id", action_links, "action_intervention"),
        (SymptomImage, "symptom_id", symptom_links, "symptome_intervention"),
    ):
        for item_id, image_id in sorted(links):
            justified = db.execute(text(
                "SELECT 1 FROM ajout_intervention other "
                f"JOIN {table} line ON line.intervention_id = other.created_intervention_id AND line.{key} = :item_id "
                "WHERE other.intervention_add_id <> :add_id AND other.created_intervention_id <> :intervention_id "
                "AND jsonb_path_exists(other.content, :path ::jsonpath, jsonb_build_object('image', :image_id ::int)) LIMIT 1"
            ), {
                "item_id": item_id, "image_id": image_id, "add_id": add_id, "intervention_id": intervention_id,
                "path": f"$.{'actions' if link_model is ActionImage else 'symptoms'}[*].image_ids[*] ? (@ == $image)",
            }).first()
            if justified is not None:
                continue
            deleted = db.query(link_model).filter_by(**{key: item_id, "image_id": image_id}).delete(synchronize_session=False)
            if deleted and link_model is ActionImage:
                action_ids.add(item_id)
            elif deleted:
                symptoms_changed = True
    db.flush()

    cited = cited_elsewhere(db, removed_ids, add_id=add_id)
    unused = [
        image_id for image_id in removed_ids
        if image_id not in cited and not any(
            db.query(link).filter_by(image_id=image_id).first() is not None for link in (ActionImage, SymptomImage)
        )
    ]
    paths, _, _ = delete_images(db, unused)
    return paths, sorted(action_ids), symptoms_changed


def remove_files(paths: list[Path]) -> None:
    for path in paths:
        path.unlink(missing_ok=True)


# ====================================================================
# Lecture pour l'administration et le diagnostic
# ====================================================================

def images_of_actions(db: Session, action_ids: list[int]) -> dict[int, list[Image]]:
    return _images_by_item(db, "image_action", "action_id", action_ids)


def images_of_symptoms(db: Session, symptom_ids: list[int]) -> dict[int, list[Image]]:
    return _images_by_item(db, "image_symptome", "symptom_id", symptom_ids)


def _images_by_item(
    db: Session, link_table: str, key: str, item_ids: list[int], published_only: bool = False,
) -> dict[int, list[Image]]:
    """{élément: [images dans l'ordre d'affichage]} ; link_table et key sont des constantes du module."""
    result: dict[int, list[Image]] = {item_id: [] for item_id in item_ids}
    if not item_ids:
        return result
    status_filter = "AND image.status = 'published'" if published_only else ""
    rows = db.execute(
        text(
            f"SELECT link.{key} AS item_id, link.image_id FROM {link_table} link "
            f"JOIN image ON image.image_id = link.image_id "
            f"WHERE link.{key} IN :ids {status_filter} "
            f"ORDER BY link.display_order, link.image_id"
        ).bindparams(bindparam("ids", expanding=True)),
        {"ids": list(item_ids)},
    ).all()
    images = {image.image_id: image for image in db.query(Image).filter(Image.image_id.in_({row.image_id for row in rows})).all()} if rows else {}
    for row in rows:
        if row.image_id in images:
            result.setdefault(row.item_id, []).append(images[row.image_id])
    return result


def images_for_search(db: Session, last_search: dict | None) -> list[dict]:
    """
    Images à joindre à la réponse d'un diagnostic : celles des symptômes du
    catalogue recoupés par la recherche, puis celles des solutions qui ont
    marché dans les cas retenus. Plusieurs symptômes combinés = toutes leurs
    images, sans doublon.
    """
    results = (last_search or {}).get("results") or []
    symptom_ids: list[int] = []
    action_ids: list[int] = []

    intervention_ids = [r["intervention_id"] for r in results if r.get("intervention_id")]
    matched_rows: list[int] = []
    for result in results:
        for match in result.get("matched_symptoms") or []:
            if match.get("intervention_symptom_id"):
                matched_rows.append(match["intervention_symptom_id"])
        if result.get("matched_intervention_symptom_id"):
            matched_rows.append(result["matched_intervention_symptom_id"])
        if result.get("symptom_id"):
            symptom_ids.append(result["symptom_id"])
        if result.get("action_id"):
            action_ids.append(result["action_id"])

    if matched_rows:
        rows = db.execute(
            text(
                "SELECT symptom_id FROM symptome_intervention "
                "WHERE intervention_symptom_id IN :ids AND symptom_id IS NOT NULL"
            ).bindparams(bindparam("ids", expanding=True)),
            {"ids": list(dict.fromkeys(matched_rows))},
        ).all()
        by_row = [row.symptom_id for row in rows]
        symptom_ids = by_row + symptom_ids
    if intervention_ids:
        order = {intervention_id: index for index, intervention_id in enumerate(intervention_ids)}
        rows = db.execute(
            text(
                "SELECT intervention_id, action_id, sequence_order FROM action_intervention "
                "WHERE intervention_id IN :ids AND action_id IS NOT NULL "
                "AND outcome_status::text IN ('resolved', 'partial')"
            ).bindparams(bindparam("ids", expanding=True)),
            {"ids": intervention_ids},
        ).all()
        rows = sorted(rows, key=lambda row: (order.get(row.intervention_id, 0), row.sequence_order))
        action_ids = [row.action_id for row in rows] + action_ids

    symptom_ids = list(dict.fromkeys(symptom_ids))
    action_ids = list(dict.fromkeys(action_ids))
    from app.services.chatbot import part_service  # import tardif : part_service lit les modèles des ajouts
    parts_by_case = part_service.parts_of_interventions(db, intervention_ids) if intervention_ids else {}
    part_entries = [
        {**image, "kind": "part", "label": part.get("name") or "Composant en cause"}
        for intervention_id in intervention_ids
        for part in parts_by_case.get(intervention_id, [])
        for image in part["images"]
    ]
    if not symptom_ids and not action_ids and not part_entries:
        return []

    symptom_labels = {s.symptom_id: s.canonical_text for s in db.query(Symptom).filter(Symptom.symptom_id.in_(symptom_ids)).all()} if symptom_ids else {}
    action_labels = {a.action_id: a.canonical_text for a in db.query(Action).filter(Action.action_id.in_(action_ids)).all()} if action_ids else {}

    reply_images: list[dict] = []
    seen: set[int] = set()
    for kind, ids, labels, images_by_item in (
        ("symptom", symptom_ids, symptom_labels, _images_by_item(db, "image_symptome", "symptom_id", symptom_ids, published_only=True)),
        ("solution", action_ids, action_labels, _images_by_item(db, "image_action", "action_id", action_ids, published_only=True)),
    ):
        for item_id in ids:
            for image in images_by_item.get(item_id, []):
                if image.image_id in seen or len(reply_images) >= MAX_REPLY_IMAGES:
                    continue
                seen.add(image.image_id)
                reply_images.append({
                    "image_id": image.image_id,
                    "caption": image.caption,
                    "kind": kind,
                    "label": labels.get(item_id, ""),
                })
    for entry in part_entries:
        if entry["image_id"] not in seen and len(reply_images) < MAX_REPLY_IMAGES:
            seen.add(entry["image_id"])
            reply_images.append(entry)
    # Tracé même à zéro : « pas d'image » se diagnostique (symptômes et solutions non rattachés au catalogue).
    trace(
        "IMAGES", "Images jointes à la réponse" if reply_images else "Aucune image pour cette recherche",
        image_count=len(reply_images), catalog_symptom_count=len(symptom_ids), catalog_solution_count=len(action_ids),
        part_image_count=len(part_entries),
    )
    return reply_images


# ====================================================================
# Images DANS le texte de la réponse (comme un assistant qui illustre)
# ====================================================================
# Claude reçoit, à côté de chaque symptôme et de chaque action d'un cas, les
# images qui les illustrent sous forme de marqueurs « [image:N] ». Il recopie
# chaque marqueur à l'endroit de sa réponse où l'image doit apparaître (le
# problème, puis chaque étape). Le chat remplace le marqueur par l'image.
IMAGE_MARKER = re.compile(r"\[image:(\d+)\]")


def _image_entries(images: list[Image]) -> list[dict]:
    return [{"image_id": image.image_id, "caption": image.caption} for image in images]


def attach_images_to_cases(db: Session, cases: list[dict]) -> None:
    """
    Ajoute à chaque cas candidat les images publiées de ses symptômes recoupés
    (clé "images" de chaque correspondance) et de ses actions (clé "images" de
    chaque action). Rien n'est ajouté pour un élément non rattaché au catalogue.
    """
    row_ids = [
        match["intervention_symptom_id"]
        for case in cases for match in case.get("matched_symptoms") or [] if match.get("intervention_symptom_id")
    ]
    symptom_by_row: dict[int, int] = {}
    if row_ids:
        rows = db.execute(
            text(
                "SELECT intervention_symptom_id, symptom_id FROM symptome_intervention "
                "WHERE intervention_symptom_id IN :ids AND symptom_id IS NOT NULL"
            ).bindparams(bindparam("ids", expanding=True)),
            {"ids": list(dict.fromkeys(row_ids))},
        ).all()
        symptom_by_row = {row.intervention_symptom_id: row.symptom_id for row in rows}
    action_ids = [action["action_id"] for case in cases for action in case.get("actions") or [] if action.get("action_id")]
    symptom_images = _images_by_item(
        db, "image_symptome", "symptom_id", list(dict.fromkeys(symptom_by_row.values())), published_only=True,
    )
    action_images = _images_by_item(db, "image_action", "action_id", list(dict.fromkeys(action_ids)), published_only=True)
    count = 0
    for case in cases:
        for match in case.get("matched_symptoms") or []:
            symptom_id = symptom_by_row.get(match.get("intervention_symptom_id"))
            match["images"] = _image_entries(symptom_images.get(symptom_id, []))
            count += len(match["images"])
        for action in case.get("actions") or []:
            action["images"] = _image_entries(action_images.get(action.get("action_id"), []))
            count += len(action["images"])
    trace("IMAGES", "Images proposées à Claude pour illustrer la réponse", case_count=len(cases), image_count=count)


def attach_images_to_solutions(db: Session, solutions: list[dict]) -> None:
    """Même chose pour les solutions agrégées (repli sans cas réel) : images du symptôme puis de l'action."""
    symptom_images = _images_by_item(
        db, "image_symptome", "symptom_id", [s["symptom_id"] for s in solutions if s.get("symptom_id")], published_only=True,
    )
    action_images = _images_by_item(
        db, "image_action", "action_id", [s["action_id"] for s in solutions if s.get("action_id")], published_only=True,
    )
    for solution in solutions:
        solution["images"] = _image_entries(
            symptom_images.get(solution.get("symptom_id"), []) + action_images.get(solution.get("action_id"), [])
        )


def markers_for(images: list[dict] | None) -> str:
    """« Images : [image:4] (montre : …) » pour une ligne de cas, ou "" sans image."""
    if not images:
        return ""
    listed = " ; ".join(
        f"[image:{image['image_id']}]" + (f" (montre : {image['caption']})" if image.get("caption") else "")
        for image in images
    )
    return f" Images : {listed}."


def place_reply_images(reply: str, allowed: list[dict], *, append_missing: bool = True) -> tuple[str, list[dict]]:
    """
    Vérifie les marqueurs [image:N] écrits par Claude : seuls ceux des images
    autorisées (celles des cas retenus, voir images_for_search) restent, une
    seule fois chacun. Une image autorisée que Claude n'a pas placée est
    ajoutée à la fin, pour ne rien perdre (sauf append_missing=False : réponse
    de suivi, seules les images citées comptent). Renvoie le texte final et
    les images dans l'ordre où elles apparaissent.
    """
    by_id = {image["image_id"]: image for image in allowed}
    placed: list[int] = []

    def keep(match: re.Match) -> str:
        image_id = int(match.group(1))
        if image_id not in by_id or image_id in placed:
            return ""
        placed.append(image_id)
        return match.group(0)

    written = IMAGE_MARKER.findall(reply)
    text_out = IMAGE_MARKER.sub(keep, reply)
    # Lignes vidées par un marqueur retiré : pas de trou dans la réponse.
    text_out = re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", text_out).strip()
    missing = [image_id for image_id in by_id if image_id not in placed] if append_missing else []
    if missing:
        text_out += "\n\n" + "\n".join(f"[image:{image_id}]" for image_id in missing)
    if written or allowed:
        trace(
            "IMAGES", "Images placées dans la réponse",
            placed_by_claude=len(placed), added_at_end=len(missing), refused=len(written) - len(placed),
        )
    return text_out, [by_id[image_id] for image_id in placed + missing]


# ====================================================================
# Fichiers JSON (sources durables)
# ====================================================================

def _refs(images: list[Image]) -> list[CatalogImageRef]:
    return [
        CatalogImageRef(file=image.file_name, caption=image.caption, kind=image.image_kind, screen_text=image.screen_text)
        for image in images
    ]


def sync_documents(db: Session, *, action_ids: list[int] | None = None, symptoms: bool = False) -> None:
    """
    Réécrit les JSON après un enregistrement validé en base : chaque
    database/data/actions/N.json touché (créé si la solution n'en avait pas) et
    database/data/images/symptomes.json. Un échec d'écriture est tracé sans annuler la
    base : relancer l'enregistrement réécrit les fichiers.
    """
    try:
        for action_id in dict.fromkeys(action_ids or []):
            _sync_action_document(db, action_id)
        if symptoms:
            _sync_symptom_document(db)
    except Exception as error:  # noqa: BLE001 - la base est déjà validée
        trace("ERROR", "Fichiers JSON des images non réécrits", error_type=type(error).__name__)


def _sync_action_document(db: Session, action_id: int) -> None:
    action = db.get(Action, action_id)
    if action is None:
        return
    images = images_of_actions(db, [action_id]).get(action_id, [])
    folder = action_documents.directory()
    folder.mkdir(parents=True, exist_ok=True)
    key = action.canonical_text.strip().casefold()
    document = next(
        (doc for doc in action_documents.read_documents(folder) if doc.canonical_text.casefold() == key),
        None,
    )
    if document is None:
        if not images:
            return
        document = ActionCatalogDocument(
            catalog_number=action_documents.next_catalog_number(folder),
            canonical_text=action.canonical_text.strip(),
            device_type=action.device_type,
        )
    document.images = _refs(images)
    action_documents.write_document(document)


def _sync_symptom_document(db: Session) -> None:
    rows = db.execute(text("SELECT DISTINCT symptom_id FROM image_symptome")).all()
    symptom_ids = sorted(row.symptom_id for row in rows)
    images_by_symptom = images_of_symptoms(db, symptom_ids)
    documents = []
    for symptom in db.query(Symptom).filter(Symptom.symptom_id.in_(symptom_ids)).all() if symptom_ids else []:
        images = images_by_symptom.get(symptom.symptom_id, [])
        if images:
            documents.append(SymptomImagesDocument(canonical_text=symptom.canonical_text, images=_refs(images)))
    documents.sort(key=lambda document: document.canonical_text.casefold())
    content = json.dumps([document.model_dump(mode="json") for document in documents], ensure_ascii=False, indent=2) + "\n"
    _write_atomically(directory() / SYMPTOM_DOCUMENT_NAME, content.encode("utf-8"))


def read_symptom_documents(folder: Path) -> list[SymptomImagesDocument]:
    path = folder / SYMPTOM_DOCUMENT_NAME
    if not path.is_file():
        return []
    return [SymptomImagesDocument.model_validate(item) for item in json.loads(path.read_text(encoding="utf-8"))]


def ensure_image_row(db: Session, ref: CatalogImageRef, folder: Path) -> Image | None:
    """Ligne `image` d'un fichier cité dans un JSON (chargement par init-db). None si le fichier manque."""
    image = db.query(Image).filter(Image.file_name == ref.file).first()
    if image is not None:
        if image.status != "published":
            image.status = "published"
        if ref.caption and not image.caption:
            image.caption = ref.caption
        if ref.kind and not image.image_kind:
            image.image_kind, image.screen_text = ref.kind, ref.screen_text
        return image
    path = folder / ref.file
    if not path.is_file():
        return None
    image = Image(
        file_name=ref.file,
        content_type=_CONTENT_TYPES[ref.file.rsplit(".", 1)[1]],
        byte_size=path.stat().st_size,
        caption=ref.caption,
        status="published",
        image_kind=ref.kind,
        screen_text=ref.screen_text,
    )
    db.add(image)
    db.flush()
    return image


# ====================================================================
# Rubrique « Images du diagnostic » (administration)
# ====================================================================
#
# Une image y est rattachée à des « cibles » : une solution et/ou des
# symptômes. Une cible est soit un élément du catalogue ("action:12",
# "symptom:4"), soit un texte d'intervention pas encore rattaché au
# catalogue ("text:<texte exact>") : dans ce cas l'élément du catalogue est
# créé (ou retrouvé à texte identique) et les interventions qui portent ce
# texte y sont rattachées. C'est ce qui permet d'illustrer aussi les
# interventions d'exemple, saisies en texte libre.

TEXT_KEY_PREFIX = "text:"
MAX_TARGETS = 20


def _normalized(text_value: str) -> str:
    return " ".join((text_value or "").split()).casefold()


def list_admin_images(db: Session) -> list[dict]:
    images = db.query(Image).order_by(Image.created_at.desc(), Image.image_id.desc()).all()
    # Photo d'un modèle d'équipement, sans autre usage : elle se gère dans sa rubrique.
    model_images = {row.image_id for row in db.execute(text(
        "SELECT image_id FROM modele_appareil WHERE image_id IS NOT NULL"
    )).all()}
    images = [image for image in images if image.status == "published" or image.image_id not in model_images]
    if not images:
        return []
    ids = [image.image_id for image in images]
    solutions: dict[int, list[dict]] = {image_id: [] for image_id in ids}
    symptoms: dict[int, list[dict]] = {image_id: [] for image_id in ids}
    for row in db.execute(text(
        "SELECT link.image_id, action.action_id, action.canonical_text FROM image_action link "
        "JOIN action ON action.action_id = link.action_id WHERE link.image_id IN :ids ORDER BY action.canonical_text"
    ).bindparams(bindparam("ids", expanding=True)), {"ids": ids}).all():
        solutions[row.image_id].append({"key": f"action:{row.action_id}", "label": row.canonical_text})
    for row in db.execute(text(
        "SELECT link.image_id, symptome.symptom_id, symptome.canonical_text FROM image_symptome link "
        "JOIN symptome ON symptome.symptom_id = link.symptom_id WHERE link.image_id IN :ids ORDER BY symptome.canonical_text"
    ).bindparams(bindparam("ids", expanding=True)), {"ids": ids}).all():
        symptoms[row.image_id].append({"key": f"symptom:{row.symptom_id}", "label": row.canonical_text})
    return [
        {
            "image_id": image.image_id,
            "caption": image.caption,
            "status": image.status,
            "image_kind": image.image_kind,
            "screen_text": image.screen_text,
            "created_at": image.created_at,
            "solutions": solutions[image.image_id],
            "symptoms": symptoms[image.image_id],
        }
        for image in images
    ]


def link_targets(db: Session) -> dict:
    """Solutions et symptômes qu'une image peut illustrer, avec le nombre d'interventions concernées."""
    solutions = [
        {"key": f"action:{row.action_id}", "label": row.canonical_text, "device_type": row.device_type,
         "in_catalog": True, "case_count": row.case_count}
        for row in db.execute(text(
            "SELECT action.action_id, action.canonical_text, action.device_type::text AS device_type, "
            "count(DISTINCT ai.intervention_id) AS case_count FROM action "
            "LEFT JOIN action_intervention ai ON ai.action_id = action.action_id "
            "GROUP BY action.action_id ORDER BY action.canonical_text"
        )).all()
    ]
    solutions += [
        {"key": f"{TEXT_KEY_PREFIX}{row.raw_text}", "label": row.raw_text, "device_type": row.device_type,
         "in_catalog": False, "case_count": row.case_count}
        for row in db.execute(text(
            "SELECT ai.raw_text, min(appareil.device_type::text) AS device_type, count(DISTINCT ai.intervention_id) AS case_count "
            "FROM action_intervention ai JOIN intervention ON intervention.intervention_id = ai.intervention_id "
            "JOIN appareil ON appareil.device_id = intervention.device_id "
            "WHERE ai.action_id IS NULL AND ai.outcome_status IN ('resolved', 'partial') "
            "GROUP BY ai.raw_text ORDER BY ai.raw_text"
        )).all()
    ]
    symptoms = [
        {"key": f"symptom:{row.symptom_id}", "label": row.canonical_text, "device_type": row.device_type,
         "in_catalog": True, "case_count": row.case_count}
        for row in db.execute(text(
            "SELECT symptome.symptom_id, symptome.canonical_text, min(appareil.device_type::text) AS device_type, "
            "count(DISTINCT si.intervention_id) AS case_count FROM symptome "
            "LEFT JOIN symptome_intervention si ON si.symptom_id = symptome.symptom_id "
            "LEFT JOIN intervention ON intervention.intervention_id = si.intervention_id "
            "LEFT JOIN appareil ON appareil.device_id = intervention.device_id "
            "GROUP BY symptome.symptom_id ORDER BY symptome.canonical_text"
        )).all()
    ]
    symptoms += [
        {"key": f"{TEXT_KEY_PREFIX}{row.raw_text}", "label": row.raw_text, "device_type": row.device_type,
         "in_catalog": False, "case_count": row.case_count}
        for row in db.execute(text(
            "SELECT si.raw_text, min(appareil.device_type::text) AS device_type, count(DISTINCT si.intervention_id) AS case_count "
            "FROM symptome_intervention si JOIN intervention ON intervention.intervention_id = si.intervention_id "
            "JOIN appareil ON appareil.device_id = intervention.device_id "
            "WHERE si.symptom_id IS NULL GROUP BY si.raw_text ORDER BY si.raw_text"
        )).all()
    ]
    return {"solutions": solutions, "symptoms": symptoms}


def _resolve_action(db: Session, key: str) -> int:
    if key.startswith("action:") and key[7:].isdigit():
        if db.get(Action, int(key[7:])) is None:
            raise InvalidReferenceError("Solution introuvable dans le catalogue.")
        return int(key[7:])
    if not key.startswith(TEXT_KEY_PREFIX):
        raise InvalidReferenceError("Solution invalide.")
    raw = key[len(TEXT_KEY_PREFIX):]
    rows = db.execute(text(
        "SELECT ai.intervention_action_id, appareil.device_type::text AS device_type FROM action_intervention ai "
        "JOIN intervention ON intervention.intervention_id = ai.intervention_id "
        "JOIN appareil ON appareil.device_id = intervention.device_id "
        "WHERE ai.action_id IS NULL AND ai.raw_text = :raw"
    ), {"raw": raw}).all()
    if not rows:
        raise InvalidReferenceError("Cette solution n'existe plus dans les interventions : rechargez la page.")
    wanted = _normalized(raw)
    action = next((candidate for candidate in db.query(Action).all() if _normalized(candidate.canonical_text) == wanted), None)
    if action is None:
        device_types = {row.device_type for row in rows}
        device_type = device_types.pop() if len(device_types) == 1 else None
        canonical_text = " ".join(raw.split())[:500]
        action = Action(canonical_text=canonical_text, device_type=device_type)
        db.add(action)
        db.flush()
    db.execute(text("UPDATE action_intervention SET action_id = :action_id WHERE action_id IS NULL AND raw_text = :raw"),
               {"action_id": action.action_id, "raw": raw})
    trace("IMAGES", "Solution d'intervention rattachée au catalogue", action_id=action.action_id, intervention_count=len(rows))
    return action.action_id


def _resolve_symptom(db: Session, key: str) -> int:
    if key.startswith("symptom:") and key[8:].isdigit():
        if db.get(Symptom, int(key[8:])) is None:
            raise InvalidReferenceError("Symptôme introuvable dans le catalogue.")
        return int(key[8:])
    if not key.startswith(TEXT_KEY_PREFIX):
        raise InvalidReferenceError("Symptôme invalide.")
    raw = key[len(TEXT_KEY_PREFIX):]
    count = db.execute(text("SELECT count(*) FROM symptome_intervention WHERE symptom_id IS NULL AND raw_text = :raw"),
                       {"raw": raw}).scalar()
    if not count:
        raise InvalidReferenceError("Ce symptôme n'existe plus dans les interventions : rechargez la page.")
    wanted = _normalized(raw)
    symptom = next((candidate for candidate in db.query(Symptom).all() if _normalized(candidate.canonical_text) == wanted), None)
    if symptom is None:
        symptom = Symptom(canonical_text=" ".join(raw.split())[:1000])
        db.add(symptom)
        db.flush()
    db.execute(text("UPDATE symptome_intervention SET symptom_id = :symptom_id WHERE symptom_id IS NULL AND raw_text = :raw"),
               {"symptom_id": symptom.symptom_id, "raw": raw})
    trace("IMAGES", "Symptôme d'intervention rattaché au catalogue", symptom_id=symptom.symptom_id, intervention_count=count)
    return symptom.symptom_id


def set_image_links(db: Session, image_id: int, *, caption: str | None, solution_keys: list[str], symptom_keys: list[str]) -> dict:
    """
    Légende et liste exacte des solutions et symptômes illustrés par l'image.
    Commit ici ; JSON réécrits et statistiques recalculées ensuite (rattacher
    des interventions au catalogue change leurs statistiques).
    """
    image = db.get(Image, image_id)
    if image is None:
        raise ReferenceNotFoundError("Image introuvable.")
    if len(solution_keys) + len(symptom_keys) > MAX_TARGETS:
        raise InvalidReferenceError(f"Au plus {MAX_TARGETS} solutions et symptômes par image.")
    old_actions = [link.action_id for link in db.query(ActionImage).filter_by(image_id=image_id).all()]
    try:
        action_ids = list(dict.fromkeys(_resolve_action(db, key) for key in solution_keys))
        symptom_ids = list(dict.fromkeys(_resolve_symptom(db, key) for key in symptom_keys))
        image.caption = " ".join((caption or "").split())[:300] or None
        # Seuls les liens retirés sont supprimés : ceux qui restent gardent leur
        # place dans l'ordre d'affichage (display_order) du diagnostic.
        db.query(ActionImage).filter(
            ActionImage.image_id == image_id, ActionImage.action_id.notin_(action_ids),
        ).delete(synchronize_session=False)
        db.query(SymptomImage).filter(
            SymptomImage.image_id == image_id, SymptomImage.symptom_id.notin_(symptom_ids),
        ).delete(synchronize_session=False)
        db.flush()
        for action_id in action_ids:
            _add_links(db, ActionImage, "action_id", action_id, [image_id])
        for symptom_id in symptom_ids:
            _add_links(db, SymptomImage, "symptom_id", symptom_id, [image_id])
        if not action_ids and not symptom_ids and image_id not in _part_image_ids(db):
            image.status = "pending"
        db.commit()
    except Exception:
        db.rollback()
        raise
    sync_documents(db, action_ids=sorted(set(old_actions) | set(action_ids)), symptoms=True)
    if any(key.startswith(TEXT_KEY_PREFIX) for key in solution_keys + symptom_keys):
        from app.services.chatbot import stats_service  # import tardif : stats_service importe beaucoup de modules
        stats_service.recompute_stats_safely(db)
    trace(
        "IMAGES", "Image rattachée au diagnostic",
        image_id=image_id, solution_count=len(action_ids), symptom_count=len(symptom_ids), status=image.status,
    )
    return next(item for item in list_admin_images(db) if item["image_id"] == image_id)


def _part_image_ids(db: Session) -> set[int]:
    """Photos d'emplacement des pièces (ajouts d'intervention et propositions approuvées)."""
    rows = db.execute(text(
        "SELECT (jsonb_array_elements_text(COALESCE(part -> 'image_ids', '[]'::jsonb)))::int AS image_id "
        "FROM ajout_intervention, jsonb_array_elements(COALESCE(content -> 'parts', '[]'::jsonb)) part "
        "WHERE created_intervention_id IS NOT NULL "
        "UNION "
        "SELECT (jsonb_array_elements_text(COALESCE(part -> 'image_ids', '[]'::jsonb)))::int "
        "FROM proposition_solution, jsonb_array_elements(COALESCE(parts, '[]'::jsonb)) part "
        "WHERE status = 'approved'"
    )).all()
    return {row.image_id for row in rows}


def delete_admin_image(db: Session, image_id: int) -> None:
    if db.get(Image, image_id) is None:
        raise ReferenceNotFoundError("Image introuvable.")
    try:
        files, action_ids, symptoms_changed = delete_images(db, [image_id])
        db.commit()
    except Exception:
        db.rollback()
        raise
    remove_files(files)
    sync_documents(db, action_ids=action_ids, symptoms=symptoms_changed)
    trace("IMAGES", "Image supprimée par un administrateur", image_id=image_id, solution_count=len(action_ids))

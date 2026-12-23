"""
Images des symptômes et des solutions du catalogue (migration 0031).

- Fichiers : dossier db/images/ (settings.catalog_images_dir), nommés par
  leur empreinte SHA-256 : la même image envoyée deux fois n'est stockée
  qu'une fois. Le format est reconnu par le contenu du fichier, jamais par
  ce que le client annonce.
- Base : `image` (une ligne par fichier), image_symptome et image_action.
- Sources durables, comme les solutions : chaque db/actions/N.json liste
  les images de la solution, db/images/symptomes.json celles des symptômes.
  init-db les recharge (scripts/load_catalog_images.py).

Une image envoyée est « pending » : elle n'apparaît dans le diagnostic
qu'une fois rattachée au catalogue (« published »), c'est-à-dire quand
l'admin enregistre ou approuve la solution qui la contient.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from sqlalchemy import bindparam, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.errors import InvalidReferenceError, ReferenceNotFoundError
from app.core.tracing import trace
from app.models.catalog import Action, Symptom
from app.models.image import ActionImage, Image, SymptomImage
from app.schemas.catalog_schema import ActionCatalogDocument
from app.schemas.image_schema import (
    MAX_IMAGES_PER_ITEM,
    CatalogImageRef,
    ImageOut,
    ImageUpload,
    SymptomImagesDocument,
)
from app.services import action_catalog_document_service as action_documents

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
) -> Image:
    """Enregistre le fichier (s'il est nouveau) et sa ligne « pending »."""
    data = base64.b64decode(upload.data_base64)
    content_type = detect_content_type(data)
    file_name = f"{hashlib.sha256(data).hexdigest()}.{_EXTENSIONS[content_type]}"

    existing = db.query(Image).filter(Image.file_name == file_name).first()
    if existing is not None:
        # Même fichier déjà connu : on le réutilise (sa légende est gardée si la nouvelle est vide).
        if upload.caption and existing.status == "pending":
            existing.caption = upload.caption
            db.commit()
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
    db.commit()
    db.refresh(image)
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
        raise ReferenceNotFoundError("Image introuvable.")
    return image


def set_caption(db: Session, image_id: int, caption: str | None) -> Image:
    image = db.get(Image, image_id)
    if image is None:
        raise ReferenceNotFoundError("Image introuvable.")
    image.caption = " ".join((caption or "").split())[:300] or None
    db.flush()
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
    return changed


def replace_action_images(db: Session, action_id: int, image_ids: list[int]) -> None:
    """Fixe la liste exacte des images d'une solution (gestion du catalogue par l'admin). flush seulement."""
    if db.get(Action, action_id) is None:
        raise ReferenceNotFoundError(f"Action {action_id} introuvable dans le catalogue.")
    image_ids = check_images(db, image_ids)
    db.query(ActionImage).filter(ActionImage.action_id == action_id).delete(synchronize_session=False)
    for order, image_id in enumerate(image_ids):
        db.add(ActionImage(action_id=action_id, image_id=image_id, display_order=order))
    _publish(db, image_ids)
    db.flush()


def discard_pending(db: Session, image_ids: list[int] | None) -> list[Path]:
    """
    Images d'une demande rejetée ou retirées par l'admin : lignes supprimées
    si elles sont encore en attente (une image publiée sert déjà ailleurs).
    flush seulement ; renvoie les fichiers à effacer APRÈS le commit (remove_files).
    """
    paths = []
    for image_id in dict.fromkeys(image_ids or []):
        image = db.get(Image, image_id)
        if image is None or image.status != "pending":
            continue
        paths.append(image_path(image))
        db.delete(image)
    db.flush()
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
    if not symptom_ids and not action_ids:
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
    if reply_images:
        trace(
            "IMAGES", "Images jointes à la réponse",
            image_count=len(reply_images), symptom_count=len(symptom_ids), solution_count=len(action_ids),
        )
    return reply_images


# ====================================================================
# Fichiers JSON (sources durables)
# ====================================================================

def _refs(images: list[Image]) -> list[CatalogImageRef]:
    return [CatalogImageRef(file=image.file_name, caption=image.caption) for image in images]


def sync_documents(db: Session, *, action_ids: list[int] | None = None, symptoms: bool = False) -> None:
    """
    Réécrit les JSON après un enregistrement validé en base : chaque
    db/actions/N.json touché (créé si la solution n'en avait pas) et
    db/images/symptomes.json. Un échec d'écriture est tracé sans annuler la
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
    )
    db.add(image)
    db.flush()
    return image

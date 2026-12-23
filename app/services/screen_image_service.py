"""
Images de symptômes : écran ou matériel, et texte affiché à l'écran.

La plupart des images de symptômes sont des photos de l'écran du GAB ou du
TPE (message d'erreur). Leur texte sert à reconnaître la panne :

    image rattachée à un symptôme (admin)
        -> Claude regarde l'image, une seule fois, en arrière-plan :
           "screen" + texte affiché, ou "photo" (matériel : rien à lire)
        -> stocké dans image.image_kind / image.screen_text (migration 0032),
           corrigeable par l'admin (rubrique « Images du diagnostic »)

    photo d'écran envoyée par un technicien dans le chat
        -> le 1er appel à Claude lit son texte (photo_ocr_service)
        -> find_screen_symptoms() compare ce texte à celui des écrans connus
        -> le symptôme de l'écran reconnu est ajouté à la recherche

Rien ne se passe si la lecture des photos est désactivée (PHOTO_OCR_ENABLED)
ou si le fournisseur n'est pas Claude.
"""

from __future__ import annotations

import base64
import json
import threading
import unicodedata
from difflib import SequenceMatcher

from sqlalchemy import event, text
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.core.tracing import trace
from app.models.image import Image, SymptomImage
from app.services import claude_service, image_service, photo_ocr_service

MAX_SCREEN_TEXT = 2000
# Ressemblance minimale (0 à 1) entre le texte lu par le technicien et celui
# d'un écran connu pour considérer que c'est le même écran.
MATCH_THRESHOLD = 0.72
MAX_MATCHES = 3

_SYSTEM = (
    "Tu analyses une image jointe à un symptôme de panne de GAB ou de TPE.\n"
    "- Si l'image montre un écran ou un afficheur (message, code d'erreur, menu de maintenance), "
    "réponds kind = \"screen\" et recopie dans screen_text tout le texte affiché, tel quel, "
    "sans le corriger ni le traduire, une ligne par ligne de l'écran.\n"
    "- Si l'image montre le matériel (pièce, mécanisme, câble, intérieur de l'appareil), "
    "réponds kind = \"photo\" et screen_text = null, même si une étiquette est visible.\n"
    "Réponds uniquement avec le JSON demandé."
)
_SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": ["screen", "photo"]},
        "screen_text": {"type": ["string", "null"]},
    },
    "required": ["kind", "screen_text"],
    "additionalProperties": False,
}
_QUEUE_KEY = "screen_images_to_read"


# ====================================================================
# Lecture des images, après l'enregistrement
# ====================================================================

def queue_reading(db: Session, image_ids: list[int]) -> None:
    """Images à analyser une fois l'enregistrement validé (voir _after_commit)."""
    if image_ids:
        db.info.setdefault(_QUEUE_KEY, set()).update(image_ids)


@event.listens_for(Session, "after_commit")
def _after_commit(session: Session) -> None:
    image_ids = session.info.pop(_QUEUE_KEY, None)
    if image_ids and photo_ocr_service.is_enabled():
        # En arrière-plan : l'admin n'attend pas Claude pour enregistrer.
        threading.Thread(target=_read_in_background, args=(sorted(image_ids),), daemon=True).start()


@event.listens_for(Session, "after_soft_rollback")
def _after_rollback(session: Session, previous_transaction) -> None:
    session.info.pop(_QUEUE_KEY, None)


def _read_in_background(image_ids: list[int]) -> None:
    db = SessionLocal()
    try:
        for image_id in image_ids:
            image = db.get(Image, image_id)
            # Déjà analysée (ou corrigée par l'admin) : on ne relit pas.
            if image is None or image.image_kind is not None:
                continue
            if db.query(SymptomImage).filter_by(image_id=image_id).first() is None:
                continue
            read_image(db, image)
            db.commit()
            image_service.sync_documents(db, symptoms=True)
    except Exception as error:  # noqa: BLE001 - tâche de fond : tracer, ne jamais planter le serveur
        db.rollback()
        trace("ERROR", "Lecture des écrans interrompue", error_type=type(error).__name__)
    finally:
        db.close()


def read_image(db: Session, image: Image) -> Image:
    """
    Demande à Claude si l'image est un écran et, si oui, le texte affiché.
    Modifie la ligne (flush seulement). Lève LLMUnavailableError si Claude
    ne répond pas : l'image reste « pas encore analysée ».
    """
    data = image_service.image_path(image).read_bytes()
    messages = [{
        "role": "user",
        "content": [
            {"type": "image", "source": {
                "type": "base64", "media_type": image.content_type, "data": base64.b64encode(data).decode("ascii"),
            }},
            {"type": "text", "text": "Analyse cette image."},
        ],
    }]
    trace("IMAGES", "Lecture de l'image du symptôme demandée à Claude", image_id=image.image_id)
    raw = claude_service.generate_chat_reply(_SYSTEM, messages, response_schema=_SCHEMA, vision=True)
    try:
        result = json.loads(raw)
        kind = result["kind"] if result.get("kind") in ("screen", "photo") else None
    except (ValueError, TypeError, KeyError):
        kind = None
    if kind is None:
        trace("ERROR", "Réponse de Claude illisible pour l'image du symptôme", image_id=image.image_id)
        return image
    screen_text = (result.get("screen_text") or "").strip()[:MAX_SCREEN_TEXT] if kind == "screen" else ""
    image.image_kind = kind
    image.screen_text = screen_text or None
    db.flush()
    trace(
        "IMAGES", "Image du symptôme analysée",
        image_id=image.image_id, kind=kind, screen_text_length=len(screen_text),
    )
    return image


def set_screen_reading(db: Session, image: Image, kind: str | None, screen_text: str | None) -> None:
    """Correction par l'admin (flush seulement). Un écran sans texte reste un écran."""
    image.image_kind = kind
    image.screen_text = ((screen_text or "").strip()[:MAX_SCREEN_TEXT] or None) if kind == "screen" else None
    db.flush()
    trace("IMAGES", "Lecture de l'écran corrigée par l'admin", image_id=image.image_id, kind=kind)


# ====================================================================
# Comparaison avec la photo d'un technicien
# ====================================================================

def _normalized(value: str) -> str:
    """Majuscules sans accents, lettres et chiffres seulement : « Tripper  blocked ! » -> « TRIPPER BLOCKED »."""
    value = unicodedata.normalize("NFKD", value or "").encode("ascii", "ignore").decode("ascii").upper()
    return " ".join("".join(char if char.isalnum() else " " for char in value).split())


def _similarity(read: str, known: str) -> float:
    if not read or not known:
        return 0.0
    shorter, longer = sorted((read, known), key=len)
    # Un écran connu entièrement contenu dans la photo (ou l'inverse) : même écran.
    if len(shorter) >= 6 and shorter in longer:
        return 0.95
    return SequenceMatcher(None, read, known).ratio()


def find_screen_symptoms(db: Session, photo_text: str | None) -> list[dict]:
    """
    Symptômes du catalogue dont une image d'écran ressemble au texte lu sur la
    photo du technicien : [{"symptom_id", "text", "score"}], du plus proche au
    moins proche. [] sans texte ou sans écran connu.
    """
    read = _normalized(photo_text or "")
    if not read:
        return []
    rows = db.execute(text(
        "SELECT link.symptom_id, symptome.canonical_text, image.screen_text FROM image "
        "JOIN image_symptome link ON link.image_id = image.image_id "
        "JOIN symptome ON symptome.symptom_id = link.symptom_id "
        "WHERE image.image_kind = 'screen' AND image.screen_text IS NOT NULL AND image.status = 'published'"
    )).all()
    best: dict[int, dict] = {}
    for row in rows:
        score = _similarity(read, _normalized(row.screen_text))
        if score >= MATCH_THRESHOLD and score > best.get(row.symptom_id, {}).get("score", 0):
            best[row.symptom_id] = {"symptom_id": row.symptom_id, "text": row.canonical_text, "score": round(score, 2)}
    matches = sorted(best.values(), key=lambda match: -match["score"])[:MAX_MATCHES]
    trace(
        "IMAGES", "Texte de la photo comparé aux écrans connus",
        known_screens=len(rows), matches=len(matches), best_score=matches[0]["score"] if matches else None,
    )
    return matches

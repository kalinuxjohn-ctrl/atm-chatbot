"""
Résout le texte brut compris par message_understanding_service vers de
vrais identifiants PostgreSQL. Aucune fonction ici ne fait confiance à un
ID venant du LLM -- tout est retrouvé par requête SQL, jamais deviné.

Type d'appareil et code d'erreur : correspondance EXACTE (casse et espaces
ignorés). Modèle et lieu : la recherche par ressemblance de PostgreSQL
(extension pg_trgm) retrouve aussi un nom mal tapé (« abrkala » -> « abrakala »),
voir find_known_device_details. Le LLM ne peut pas corriger ces noms : il ne
connaît pas ceux de la base.
"""

from __future__ import annotations

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.chatbot.tracing import trace
from app.schemas.chatbot.device_type import normalize_device_type

VALID_DEVICE_TYPES = ("gab", "tpe")

# Ressemblance minimale (pg_trgm, 0 à 1) entre un nom enregistré et un mot du message.
# Mesuré : une faute dans « abrakala » donne 0,55 ; un mot sans rapport reste sous 0,3.
_MIN_NAME_SIMILARITY = 0.5
# Nom court : une seule lettre commune suffirait à le « reconnaître ».
_MIN_NAME_LENGTH = 4


def find_known_device_details(db: Session, message: str, model_name_text: str | None, device_type: str | None) -> dict:
    """
    Modèle et lieu ENREGISTRÉS que le technicien cite, même mal écrits et même
    sans le mot « modèle » : {"model_name", "model_is_approximate",
    "site_name", "site_is_approximate"} (clé absente si rien ne ressemble).
    """
    # « modele » et « ncr22 » collés à une ponctuation (« ·modele ») : pg_trgm l'ignore déjà.
    searched_text = f"{message or ''} {model_name_text or ''}".strip()
    if not searched_text:
        return {}
    rows = db.execute(
        text(
            """
            WITH noms AS (
                SELECT 'model' AS kind, TRIM(dm.model_name) AS name
                FROM modele_appareil dm
                WHERE CAST(:device_type AS text) IS NULL OR dm.device_type IS NULL
                   OR CAST(dm.device_type AS text) = :device_type
                UNION
                SELECT 'site', TRIM(d.site_name) FROM appareil d
                WHERE d.source_key IS NULL
                  AND (CAST(:device_type AS text) IS NULL OR CAST(d.device_type AS text) = :device_type)
            )
            SELECT kind, name, strict_word_similarity(name, :searched_text) AS score,
                   POSITION(LOWER(name) IN LOWER(:searched_text)) > 0 AS is_exact
            FROM noms
            WHERE CHAR_LENGTH(name) >= :min_length
              AND strict_word_similarity(name, :searched_text) >= :min_score
            ORDER BY is_exact DESC, score DESC, CHAR_LENGTH(name) DESC, name
            """
        ),
        {
            "device_type": device_type, "searched_text": searched_text,
            "min_length": _MIN_NAME_LENGTH, "min_score": _MIN_NAME_SIMILARITY,
        },
    ).mappings().all()
    details: dict = {}
    for row in rows:
        if f"{row['kind']}_name" not in details:
            details[f"{row['kind']}_name"] = row["name"]
            details[f"{row['kind']}_is_approximate"] = not row["is_exact"]
    trace(
        "REFERENCES", "Modèle et lieu enregistrés recherchés dans le message",
        model_found="model_name" in details, model_is_approximate=details.get("model_is_approximate", False),
        site_found="site_name" in details, site_is_approximate=details.get("site_is_approximate", False),
    )
    return details


def resolve_technical_references(
    db: Session, device_type_text: str | None, model_name_text: str | None, error_code_text: str | None
) -> dict:
    """
    Résout ce qui peut l'être parmi les textes fournis. Un champ non
    résolu est simplement absent du dict retourné (pas de null qui traîne).
    """
    trace(
        "REFERENCES",
        "Résolution des références techniques démarrée",
        has_device_type=bool(device_type_text),
        has_model_name=bool(model_name_text),
        has_error_code=bool(error_code_text),
    )
    resolved: dict = {}

    if device_type_text:
        normalized = normalize_device_type(device_type_text)
        # Seules les valeurs de l'ENUM PostgreSQL sont gardées : un texte
        # libre du LLM ("distributeur", "ATM"...) utilisé tel quel comme
        # filtre SQL ferait échouer la requête.
        if normalized in VALID_DEVICE_TYPES:
            resolved["device_type"] = normalized

    if model_name_text:
        model_id = _resolve_model_id(db, model_name_text)
        if model_id is not None:
            resolved["model_id"] = model_id
            resolved["model_name"] = model_name_text  # gardé pour affichage ; l'ID reste la référence fiable

    if error_code_text:
        error_code_id = _resolve_error_code_id(db, error_code_text)
        if error_code_id is not None:
            resolved["error_code_id"] = error_code_id
            resolved["error_code"] = error_code_text

    trace(
        "REFERENCES",
        "Résolution des références techniques terminée",
        device_type_resolved="device_type" in resolved,
        model_resolved="model_id" in resolved,
        error_code_resolved="error_code_id" in resolved,
    )
    return resolved


def _resolve_model_id(db: Session, model_name_text: str) -> int | None:
    row = db.execute(
        text(
            "SELECT model_id FROM modele_appareil "
            "WHERE UPPER(TRIM(model_name)) = UPPER(TRIM(:model_name_text)) LIMIT 1"
        ),
        {"model_name_text": model_name_text},
    ).first()
    return row[0] if row else None


def _resolve_error_code_id(db: Session, error_code_text: str) -> int | None:
    """Réutilise le même index que error_code_service (idx_error_code_code_ci, migration 0007)."""
    row = db.execute(
        text("SELECT error_code_id FROM code_erreur WHERE UPPER(code) = UPPER(TRIM(:error_code_text)) LIMIT 1"),
        {"error_code_text": error_code_text},
    ).first()
    return row[0] if row else None
"""
Ajout d'intervention : le technicien décrit une intervention complète
(symptômes, actions tentées, cause), un administrateur la vérifie, puis elle
rejoint l'historique où la recherche des autres techniciens la trouvera.

    technicien ── POST demande ──────> submit_intervention_add()    intervention_add (pending)
    admin      ── GET aperçu ────────> preview_intervention_add()   ce qui sera écrit, table par table
               ── PUT correction ────> update_intervention_add()    intervention_add.content
               ── approuver ─────────> approve_intervention_add()   intervention, intervention_symptom,
                                                                    intervention_action, diagnosis (+ catalogue, stats)
               ── rejeter ───────────> reject_intervention_add()    rien n'est écrit, la demande reste en historique

L'aperçu et l'approbation passent par la MÊME fonction (build_insertion_plan) :
ce que l'admin a vu est exactement ce qui est écrit.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.chatbot.config import settings
from app.core.chatbot.errors import AccessDeniedError, InvalidReferenceError, ReferenceNotFoundError, StateConflictError
from app.core.chatbot.tracing import trace
from app.models.chatbot.catalog import Action, Component, Symptom
from app.models.chatbot.device import Device, DeviceModel
from app.models.chatbot.intervention import Diagnosis, Intervention, InterventionAction, InterventionSymptom
from app.models.chatbot.intervention_add import InterventionAdd
from app.models.chatbot.technician import Technician
from app.schemas.chatbot.intervention_add_schema import (
    InsertionPreview,
    AdminInterventionCreate,
    InterventionAddRequest,
    PlannedAction,
    PlannedDevice,
    PlannedDiagnosis,
    PlannedIntervention,
    PlannedSymptom,
    InterventionAddApproval,
    InterventionAddEdit,
    InterventionAddRejection,
    ReviewedInterventionContent,
    SubmittedDevice,
)
from app.services.chatbot import (
    catalog_service, image_service, intervention_service, stats_service, technical_reference_resolver_service,
)
from app.services.chatbot.retrieval_service import store_symptom_embedding
from app.services.chatbot.solution_proposal_service import load_conversation_for_technician


@dataclass
class InsertionPlan:
    """Les lignes à écrire (preview) + les vecteurs des symptômes, qui ne sont jamais affichés."""

    preview: InsertionPreview
    symptom_vectors: list[list[float]]


@dataclass
class WrittenRows:
    intervention_id: int
    device_id: int
    created_device: bool
    created_model: bool
    intervention_symptom_ids: list[int]
    intervention_action_ids: list[int]
    diagnosis_id: int | None


# ====================================================================
# Côté technicien
# ====================================================================

def submit_intervention_add(db: Session, submission: InterventionAddRequest) -> InterventionAdd:
    """Enregistre la demande en attente. Aucune table de l'historique n'est touchée."""
    if db.get(Technician, submission.technician_id) is None:
        raise ReferenceNotFoundError(f"Technicien {submission.technician_id} introuvable.")
    if submission.conversation_id is not None:
        load_conversation_for_technician(db, submission.conversation_id, submission.technician_id)

    content = ReviewedInterventionContent.model_validate(
        {
            **submission.model_dump(exclude={"technician_id", "conversation_id"}),
            "device": _resolve_submitted_device(db, submission.device),
            "opened_at": submission.opened_at or datetime.now(timezone.utc),
        }
    )
    _check_content_images(db, content, technician_id=submission.technician_id)
    stored = content.model_dump(mode="json")

    intervention_add = InterventionAdd(
        technician_id=submission.technician_id,
        conversation_id=submission.conversation_id,
        submitted_content=stored,
        content=stored,
        status="pending",
    )
    db.add(intervention_add)
    db.flush()  # attribue intervention_add_id
    db.commit()
    trace(
        "INTERVENTION_ADD",
        "Demande d'ajout d'intervention reçue, en attente de validation",
        intervention_add_id=intervention_add.intervention_add_id,
        symptom_count=len(content.symptoms),
        action_count=len(content.actions),
    )
    return intervention_add


def get_intervention_add_for_technician(db: Session, intervention_add_id: int, technician_id: int) -> InterventionAdd:
    intervention_add = get_intervention_add(db, intervention_add_id)
    if intervention_add.technician_id != technician_id:
        raise AccessDeniedError("Cette demande appartient à un autre technicien.")
    return intervention_add


# ====================================================================
# Côté administrateur
# ====================================================================

def list_intervention_adds(
    db: Session, status: str | None = None, technician_id: int | None = None, limit: int = 100
) -> list[InterventionAdd]:
    query = db.query(InterventionAdd)
    if status is not None:
        query = query.filter(InterventionAdd.status == status)
    if technician_id is not None:
        query = query.filter(InterventionAdd.technician_id == technician_id)
    return query.order_by(InterventionAdd.created_at.desc(), InterventionAdd.intervention_add_id.desc()).limit(limit).all()


def get_intervention_add(db: Session, intervention_add_id: int, lock: bool = False) -> InterventionAdd:
    # lock : verrouille la ligne jusqu'au commit -- deux admins ne peuvent pas
    # approuver la même demande en même temps (pas d'intervention en double).
    intervention_add = db.get(InterventionAdd, intervention_add_id, with_for_update=lock)
    if intervention_add is None:
        raise ReferenceNotFoundError(f"Demande d'ajout {intervention_add_id} introuvable.")
    return intervention_add


def describe_intervention_add(db: Session, intervention_add: InterventionAdd) -> dict:
    """La demande + des libellés lisibles (technicien, appareil) pour l'écran admin."""
    technician = db.get(Technician, intervention_add.technician_id) if intervention_add.technician_id is not None else None
    return {
        "intervention_add_id": intervention_add.intervention_add_id,
        "status": intervention_add.status,
        "technician_id": intervention_add.technician_id,
        "origin": "admin" if intervention_add.created_by_admin else "technician",
        "created_by_admin": intervention_add.created_by_admin,
        "technician_name": getattr(technician, "full_name", None),
        "conversation_id": intervention_add.conversation_id,
        "device_label": _device_label((intervention_add.content or {}).get("device") or {}),
        "created_at": intervention_add.created_at,
        "last_edited_at": intervention_add.last_edited_at,
        "last_edited_by": intervention_add.last_edited_by,
        "edited_by_admin": intervention_add.content != intervention_add.submitted_content,
        "reviewed_at": intervention_add.reviewed_at,
        "reviewed_by": intervention_add.reviewed_by,
        "admin_comment": intervention_add.admin_comment,
        "created_intervention_id": intervention_add.created_intervention_id,
        "content": intervention_add.content,
        "submitted_content": intervention_add.submitted_content,
    }


def create_admin_intervention(
    db: Session, content: AdminInterventionCreate, admin_username: str,
) -> tuple[InterventionAdd, InsertionPreview, WrittenRows]:
    _check_content_images(db, content)
    stored = content.model_dump(mode="json")
    intervention_add = InterventionAdd(
        technician_id=None,
        created_by_admin=admin_username,
        conversation_id=None,
        submitted_content=stored,
        content=stored,
        created_at=datetime.now(timezone.utc),
        intervention_add_id=0,
    )
    # Embeddings et rattachements avant toute ecriture ; aucune demande en attente.
    plan = build_insertion_plan(db, intervention_add)
    try:
        written = _write_plan(db, plan)
        touched_actions, symptoms_changed = _link_plan_images(db, content, plan)
        intervention_add.intervention_add_id = None
        intervention_add.created_intervention_id = written.intervention_id
        intervention_add.content = _with_written_device(stored, plan.preview.device)
        _mark_reviewed(intervention_add, "approved", admin_username, None)
        db.add(intervention_add)
        db.flush()
        plan.preview.intervention_add_id = intervention_add.intervention_add_id
        stats_service.recompute_stats(db, commit=False)
        db.commit()
    except Exception:
        db.rollback()
        raise
    image_service.sync_documents(db, action_ids=touched_actions, symptoms=symptoms_changed)
    trace(
        "INTERVENTION_ADD", "Intervention ajoutee directement par un administrateur",
        intervention_add_id=intervention_add.intervention_add_id,
        intervention_id=written.intervention_id,
        origin="admin",
    )
    return intervention_add, plan.preview, written


def update_intervention_add(db: Session, intervention_add_id: int, edit: InterventionAddEdit) -> InterventionAdd:
    """L'admin remplace le contenu (corrections, choix du catalogue). L'envoi d'origine est conservé."""
    intervention_add = get_intervention_add(db, intervention_add_id, lock=True)
    _ensure_pending(intervention_add)
    _check_references(db, edit.content)
    _drop_deleted_images(db, edit.content, _content_image_ids(intervention_add.content))
    _check_content_images(db, edit.content)
    # Photos du technicien retirées par l'admin : supprimées (jamais publiées).
    kept = set(_content_image_ids(edit.content.model_dump(mode="json")))
    removed_files = image_service.discard_pending(
        db, [image_id for image_id in _content_image_ids(intervention_add.content) if image_id not in kept],
        add_id=intervention_add_id,
    )

    intervention_add.content = edit.content.model_dump(mode="json")
    intervention_add.last_edited_by = edit.edited_by
    intervention_add.last_edited_at = datetime.now(timezone.utc)
    db.commit()
    image_service.remove_files(removed_files)
    trace("INTERVENTION_ADD", "Demande d'ajout corrigée par un administrateur", intervention_add_id=intervention_add_id)
    return intervention_add


def preview_intervention_add(db: Session, intervention_add_id: int) -> InsertionPreview:
    """Ce que l'approbation écrirait maintenant. N'écrit rien (appelle seulement le service d'embedding)."""
    intervention_add = get_intervention_add(db, intervention_add_id)
    _ensure_pending(intervention_add)
    return build_insertion_plan(db, intervention_add).preview


def approve_intervention_add(db: Session, intervention_add_id: int, review: InterventionAddApproval) -> tuple[InterventionAdd, InsertionPreview, WrittenRows]:
    """
    Écrit la demande dans l'historique, en une seule transaction : soit toutes
    les lignes sont créées, soit aucune. Les embeddings sont calculés AVANT
    toute écriture : si Voyage ne répond pas, rien n'est écrit (503).
    """
    intervention_add = get_intervention_add(db, intervention_add_id, lock=True)
    _ensure_pending(intervention_add)
    plan = build_insertion_plan(db, intervention_add)
    content = ReviewedInterventionContent.model_validate(intervention_add.content)
    # Une photo supprimée depuis l'envoi ne doit pas bloquer l'approbation.
    if _drop_deleted_images(db, content, _content_image_ids(intervention_add.content)):
        intervention_add.content = content.model_dump(mode="json")

    try:
        written = _write_plan(db, plan)
        touched_actions, symptoms_changed = _link_plan_images(db, content, plan)
        intervention_add.content = _with_written_device(intervention_add.content, plan.preview.device)
        _mark_reviewed(intervention_add, "approved", review.reviewed_by, review.admin_comment)
        intervention_add.created_intervention_id = written.intervention_id
        db.commit()
    except Exception:
        db.rollback()
        raise
    image_service.sync_documents(db, action_ids=touched_actions, symptoms=symptoms_changed)

    # L'écriture est déjà validée ; un échec du recalcul sera signalé en 409.
    stats_service.recompute_stats_safely(db)

    trace(
        "INTERVENTION_ADD",
        "Demande d'ajout approuvée, intervention créée",
        intervention_add_id=intervention_add_id,
        intervention_id=written.intervention_id,
        new_catalog_symptoms=len(plan.preview.new_catalog_symptoms),
        new_catalog_actions=len(plan.preview.new_catalog_actions),
    )
    return intervention_add, plan.preview, written


def reject_intervention_add(db: Session, intervention_add_id: int, review: InterventionAddRejection) -> InterventionAdd:
    intervention_add = get_intervention_add(db, intervention_add_id, lock=True)
    _ensure_pending(intervention_add)
    _mark_reviewed(intervention_add, "rejected", review.reviewed_by, review.admin_comment)
    # Photos jamais publiées : supprimées avec la décision.
    removed_files = image_service.discard_pending(db, _content_image_ids(intervention_add.content), add_id=intervention_add_id)
    db.commit()
    image_service.remove_files(removed_files)
    trace("INTERVENTION_ADD", "Demande d'ajout rejetée", intervention_add_id=intervention_add_id)
    return intervention_add


def update_approved_intervention(db: Session, intervention_add_id: int, edit: InterventionAddEdit) -> InterventionAdd:
    """
    Modifie une intervention déjà écrite dans l'historique (demande approuvée).

    - Symptômes : chacun retrouve d'abord la ligne qui porte le même texte
      (même si un autre symptôme a été retiré avant lui), puis les textes
      modifiés prennent les lignes restantes, dans l'ordre. Texte inchangé ->
      ligne et embedding gardés tels quels (aucun appel Voyage). Texte modifié ou
      symptôme ajouté -> nouvel embedding et nouveau rattachement au catalogue
      de symptômes. Symptôme retiré -> ligne supprimée.
    - Actions de la visite : réécrites (aucun embedding, voir _plan_actions).
      Les solutions ajoutées ensuite par une proposition approuvée sont gardées.
    - Diagnostic, appareil, résumé, issue : remplacés.
    Les embeddings sont calculés AVANT toute écriture : si Voyage ne répond
    pas, rien n'est modifié (503). Statistiques recalculées ensuite.
    """
    intervention_add = get_intervention_add(db, intervention_add_id, lock=True)
    intervention = _approved_intervention(db, intervention_add)
    content = edit.content
    if content.device.device_id is None and _same_device(content.device, (intervention_add.content or {}).get("device")):
        # Appareil non modifié : le même, jamais un nouveau à chaque enregistrement.
        content.device.device_id = intervention.device_id
    device = _check_references(db, content)
    _drop_deleted_images(db, content, _content_image_ids(intervention_add.content))
    _check_content_images(db, content)

    old_symptoms = _match_symptom_rows(intervention.symptoms, content.symptoms)
    old_action_links, old_symptom_links = _image_links(intervention_add.content, intervention)
    kept_positions, to_embed = set(), []
    for index, symptom in enumerate(content.symptoms):
        old = old_symptoms[index]
        if old is not None and old.raw_text == symptom.text and symptom.catalog_symptom_id is None:
            kept_positions.add(index)
        else:
            to_embed.append(index)
    embedded = (
        intervention_service.embed_symptoms_and_match_catalog(
            db, [content.symptoms[index].text for index in to_embed], device.device_type
        )
        if to_embed
        else []
    )
    planned_actions = _plan_actions(db, content)

    try:
        intervention.device_id = _write_device(db, device)
        intervention.final_outcome_status = content.final_outcome_status
        intervention.summary_text = content.summary_text
        intervention.ticket_reference = content.ticket_reference

        # Actions de la visite retirées d'abord : elles visent des symptômes qui peuvent disparaître.
        for row in list(intervention.actions):
            if row.source_proposal_id is None:
                intervention.actions.remove(row)
                db.delete(row)
        db.flush()

        symptom_rows = []
        new_symptom_ids: dict[str, int] = {}
        for index, symptom in enumerate(content.symptoms):
            row = old_symptoms[index]
            if index in kept_positions:
                row.severity = symptom.severity
                symptom_rows.append(row)
                continue
            vector, match = embedded[to_embed.index(index)]
            if symptom.catalog_symptom_id is not None:
                catalog_id = symptom.catalog_symptom_id
            elif match is not None:
                catalog_id = match["symptom_id"]
            else:
                catalog_text = (symptom.catalog_text or symptom.text).strip()
                key = catalog_text.casefold()
                if key not in new_symptom_ids:
                    entry = Symptom(canonical_text=catalog_text)
                    db.add(entry)
                    db.flush()
                    new_symptom_ids[key] = entry.symptom_id
                catalog_id = new_symptom_ids[key]
            if row is None:
                row = InterventionSymptom(intervention_id=intervention.intervention_id)
                db.add(row)
            row.raw_text, row.severity, row.symptom_id = symptom.text, symptom.severity, catalog_id
            db.flush()
            store_symptom_embedding(db, row.intervention_symptom_id, vector)
            symptom_rows.append(row)

        removed = [row for row in list(intervention.symptoms) if row not in symptom_rows]
        if removed:
            _detach_symptoms(db, [row.intervention_symptom_id for row in removed])
            for row in removed:
                intervention.symptoms.remove(row)
                db.delete(row)
            db.flush()

        new_action_ids: dict[str, int] = {}
        for planned in planned_actions:
            if planned.catalog_link == "new_catalog_entry":
                key = _normalize_action_text(planned.catalog_text)
                if key not in new_action_ids:
                    new_action_ids[key] = catalog_service.create_action_in_catalog(db, planned.catalog_text).action_id
                planned.action_id = new_action_ids[key]
            target = planned.targets_symptom_number
            db.add(InterventionAction(
                intervention_id=intervention.intervention_id,
                action_id=planned.action_id,
                raw_text=planned.raw_text,
                sequence_order=planned.sequence_order,
                result_description=planned.result_description,
                outcome_status=planned.outcome_status,
                is_confirmed_solution=planned.is_confirmed_solution,
                targets_symptom_id=symptom_rows[target - 1].intervention_symptom_id if target else None,
                performed_at=planned.performed_at,
            ))

        for row in db.query(Diagnosis).filter(Diagnosis.intervention_id == intervention.intervention_id).all():
            db.delete(row)
        if content.diagnosis is not None:
            db.add(Diagnosis(
                intervention_id=intervention.intervention_id,
                **content.diagnosis.model_dump(include={"description", "confirmed", "root_cause_component_text", "root_cause_component_id"}),
            ))

        touched_actions, symptoms_changed = _link_content_images(
            db, content, [row.symptom_id for row in symptom_rows], [planned.action_id for planned in planned_actions],
        )
        # Photos retirées ou déplacées : seuls les liens dus à CETTE intervention
        # disparaissent ; une photo que rien d'autre n'utilise est supprimée.
        kept_images = set(_content_image_ids(content.model_dump(mode="json")))
        new_action_links = {
            (planned.action_id, image_id)
            for action, planned in zip(content.actions, planned_actions) for image_id in action.image_ids
        }
        new_symptom_links = {
            (row.symptom_id, image_id)
            for symptom, row in zip(content.symptoms, symptom_rows) for image_id in symptom.image_ids
        }
        removed_files, unlinked_actions, unlinked_symptoms = image_service.unlink_from_intervention(
            db, intervention.intervention_id, intervention_add_id,
            old_action_links - new_action_links, old_symptom_links - new_symptom_links,
            [image_id for image_id in dict.fromkeys(_content_image_ids(intervention_add.content)) if image_id not in kept_images],
        )
        touched_actions = sorted(set(touched_actions) | set(unlinked_actions))
        symptoms_changed = symptoms_changed or unlinked_symptoms
        intervention_add.content = _with_written_device(content.model_dump(mode="json"), device)
        intervention_add.last_edited_by = edit.edited_by
        intervention_add.last_edited_at = datetime.now(timezone.utc)
        db.commit()
    except Exception:
        db.rollback()
        raise

    image_service.remove_files(removed_files)
    image_service.sync_documents(db, action_ids=touched_actions, symptoms=symptoms_changed)
    stats_service.recompute_stats_safely(db)
    trace(
        "INTERVENTION_ADD", "Intervention approuvée modifiée par un administrateur",
        intervention_add_id=intervention_add_id, intervention_id=intervention.intervention_id,
        recomputed_symptom_embeddings=len(to_embed), kept_symptom_embeddings=len(kept_positions),
    )
    return intervention_add


def delete_reviewed_intervention_add(db: Session, intervention_add_id: int) -> None:
    """
    Supprime une demande déjà examinée. Approuvée : l'intervention écrite dans
    l'historique est supprimée avec ses symptômes, actions et diagnostic ; les
    propositions de solution qui la citaient sont gardées, sans ce lien.
    Statistiques recalculées ensuite. Une demande en attente se rejette.
    """
    intervention_add = get_intervention_add(db, intervention_add_id, lock=True)
    if intervention_add.status == "pending":
        raise StateConflictError("Une demande en attente se rejette ; elle ne se supprime pas.")
    intervention_id = intervention_add.created_intervention_id
    try:
        db.delete(intervention_add)
        db.flush()
        if intervention_id is not None:
            intervention = db.get(Intervention, intervention_id)
            if intervention is not None:
                _detach_symptoms(db, [row.intervention_symptom_id for row in intervention.symptoms])
                db.execute(
                    text("UPDATE proposition_solution SET intervention_id = NULL WHERE intervention_id = :i"),
                    {"i": intervention_id},
                )
                for row in db.query(Diagnosis).filter(Diagnosis.intervention_id == intervention_id).all():
                    db.delete(row)
                db.delete(intervention)  # cascade : symptômes et actions
        db.commit()
    except Exception:
        db.rollback()
        raise
    if intervention_id is not None:
        stats_service.recompute_stats_safely(db)
    trace(
        "INTERVENTION_ADD", "Demande d'ajout supprimée par un administrateur",
        intervention_add_id=intervention_add_id, deleted_intervention_id=intervention_id,
    )


def _match_symptom_rows(rows, symptoms) -> list[InterventionSymptom | None]:
    """La ligne existante de chaque symptôme : même texte d'abord, sinon les lignes restantes dans l'ordre."""
    remaining = sorted(rows, key=lambda row: row.intervention_symptom_id)
    matched: list[InterventionSymptom | None] = [None] * len(symptoms)
    for index, symptom in enumerate(symptoms):
        same = next((row for row in remaining if row.raw_text == symptom.text), None)
        if same is not None:
            matched[index] = same
            remaining.remove(same)
    # Un texte modifié ne reprend une ligne que si aucun symptôme n'a été retiré :
    # sinon rien ne dit laquelle, et une solution changerait de problème.
    missing = [index for index, row in enumerate(matched) if row is None]
    if len(remaining) <= len(missing):
        for index, row in zip(missing, remaining):
            matched[index] = row
    return matched


def _image_links(content: dict | None, intervention: Intervention) -> tuple[set[tuple[int, int]], set[tuple[int, int]]]:
    """Couples (élément du catalogue, image) que l'intervention justifie avant sa modification."""
    content = content or {}
    symptom_ids = {row.raw_text: row.symptom_id for row in intervention.symptoms}
    symptom_links = {
        (symptom_ids[symptom.get("text")], image_id)
        for symptom in content.get("symptoms") or [] if symptom_ids.get(symptom.get("text")) is not None
        for image_id in symptom.get("image_ids") or []
    }
    visit_actions = sorted(
        (row for row in intervention.actions if row.source_proposal_id is None), key=lambda row: row.sequence_order,
    )
    action_links = {
        (row.action_id, image_id)
        for action, row in zip(content.get("actions") or [], visit_actions) if row.action_id is not None
        for image_id in action.get("image_ids") or []
    }
    return action_links, symptom_links


def _same_device(device: SubmittedDevice, stored: dict | None) -> bool:
    fields = ("device_type", "model_name", "site_name", "serial_number")
    return stored is not None and all((getattr(device, name) or None) == (stored.get(name) or None) for name in fields)


def _with_written_device(content: dict, device: PlannedDevice) -> dict:
    """Le contenu avec le numéro de l'appareil écrit en base : une modification retrouvera le même appareil."""
    return {**content, "device": {**content["device"], "device_id": device.device_id, "model_id": device.model_id}}


def _approved_intervention(db: Session, intervention_add: InterventionAdd) -> Intervention:
    if intervention_add.status != "approved" or intervention_add.created_intervention_id is None:
        raise StateConflictError("Seule une intervention approuvée, déjà écrite dans l'historique, peut être modifiée ici.")
    intervention = db.get(Intervention, intervention_add.created_intervention_id)
    if intervention is None:
        raise ReferenceNotFoundError(f"Intervention {intervention_add.created_intervention_id} introuvable.")
    return intervention


def _detach_symptoms(db: Session, intervention_symptom_ids: list[int]) -> None:
    """Retire les liens vers des symptômes qui vont disparaître (actions ajoutées ensuite, propositions)."""
    if not intervention_symptom_ids:
        return
    db.query(InterventionAction).filter(InterventionAction.targets_symptom_id.in_(intervention_symptom_ids)).update(
        {InterventionAction.targets_symptom_id: None}, synchronize_session=False,
    )
    db.execute(
        text("UPDATE proposition_solution SET intervention_symptom_id = NULL WHERE intervention_symptom_id = ANY(:ids)"),
        {"ids": intervention_symptom_ids},
    )


def _ensure_pending(intervention_add: InterventionAdd) -> None:
    # Une décision est définitive : la revoir écraserait l'historique.
    if intervention_add.status != "pending":
        raise StateConflictError(f"La demande d'ajout {intervention_add.intervention_add_id} a déjà été examinée (statut : {intervention_add.status}).")


def _mark_reviewed(intervention_add: InterventionAdd, status: str, reviewed_by: str, admin_comment: str | None) -> None:
    intervention_add.status = status
    intervention_add.reviewed_by = reviewed_by
    intervention_add.reviewed_at = datetime.now(timezone.utc)
    intervention_add.admin_comment = (admin_comment or "").strip() or None


# ====================================================================
# Plan d'écriture : quelle ligne va dans quelle table
# ====================================================================

def build_insertion_plan(db: Session, intervention_add: InterventionAdd) -> InsertionPlan:
    content = ReviewedInterventionContent.model_validate(intervention_add.content)
    device = _check_references(db, content)
    if intervention_add.technician_id is not None and db.get(Technician, intervention_add.technician_id) is None:
        raise ReferenceNotFoundError(f"Technicien {intervention_add.technician_id} introuvable.")
    if intervention_add.technician_id is None and not intervention_add.created_by_admin:
        raise InvalidReferenceError("L'intervention doit avoir un auteur.")

    symptoms, symptom_vectors = _plan_symptoms(db, content, device.device_type)
    actions = _plan_actions(db, content)
    diagnosis = (
        PlannedDiagnosis(**content.diagnosis.model_dump(include={"description", "confirmed", "root_cause_component_text", "root_cause_component_id"}))
        if content.diagnosis
        else None
    )

    preview = InsertionPreview(
        intervention_add_id=intervention_add.intervention_add_id,
        device=device,
        intervention=PlannedIntervention(
            device_id=device.device_id,
            technician_id=intervention_add.technician_id,
            created_by_admin=intervention_add.created_by_admin,
            ticket_reference=content.ticket_reference,
            opened_at=content.opened_at or intervention_add.created_at or datetime.now(timezone.utc),
            closed_at=content.closed_at,
            final_outcome_status=content.final_outcome_status,
            summary_text=content.summary_text,
        ),
        intervention_symptom=symptoms,
        intervention_action=actions,
        diagnosis=diagnosis,
        new_catalog_symptoms=_unique_texts(s.catalog_text for s in symptoms if s.catalog_link == "new_catalog_entry"),
        new_catalog_actions=_unique_texts(a.catalog_text for a in actions if a.catalog_link == "new_catalog_entry"),
    )
    return InsertionPlan(preview=preview, symptom_vectors=symptom_vectors)


def _plan_symptoms(db: Session, content: ReviewedInterventionContent, device_type: str) -> tuple[list[PlannedSymptom], list]:
    """Chaque symptôme : son vecteur, et son entrée du catalogue (choisie, retrouvée ou nouvelle)."""
    embedded = intervention_service.embed_symptoms_and_match_catalog(
        db, [symptom.text for symptom in content.symptoms], device_type
    )
    planned, vectors = [], []
    for number, (symptom, (vector, match)) in enumerate(zip(content.symptoms, embedded), start=1):
        if symptom.catalog_symptom_id is not None:
            link, entry, distance = "chosen_by_admin", db.get(Symptom, symptom.catalog_symptom_id), None
        elif match is not None:
            link, entry, distance = "matched_existing", db.get(Symptom, match["symptom_id"]), match["distance"]
        else:
            link, entry, distance = "new_catalog_entry", None, None

        planned.append(
            PlannedSymptom(
                number=number,
                raw_text=symptom.text,
                severity=symptom.severity,
                symptom_id=getattr(entry, "symptom_id", None),
                catalog_link=link,
                catalog_text=getattr(entry, "canonical_text", None) or symptom.catalog_text or symptom.text,
                match_distance=distance,
            )
        )
        vectors.append(vector)
    return planned, vectors


def _plan_actions(db: Session, content: ReviewedInterventionContent) -> list[PlannedAction]:
    """
    Chaque action : l'entrée du catalogue choisie par l'administrateur ; sinon
    l'entrée au texte identique (casse et espaces ignorés) ; sinon une nouvelle
    entrée. Aucun embedding : les actions sont du texte clair, seule la
    recherche des symptômes passe par les vecteurs.
    """
    catalog_by_text = {
        _normalize_action_text(entry.canonical_text): entry
        for entry in sorted(db.query(Action).all(), key=lambda action: action.action_id, reverse=True)
        if entry.canonical_text
    }

    planned = []
    for order, action in enumerate(content.actions, start=1):
        entry, distance = None, None
        if action.catalog_action_id is not None:
            link, entry = "chosen_by_admin", db.get(Action, action.catalog_action_id)
            device_type = content.device.device_type
            if (
                entry is not None
                and device_type is not None
                and getattr(entry, "device_type", None) is not None
                and entry.device_type != device_type
            ):
                raise InvalidReferenceError(
                    f"L'action {entry.action_id} n'est pas disponible pour l'équipement {device_type.upper()}."
                )
        else:
            entry = catalog_by_text.get(_normalize_action_text(action.catalog_text or action.text))
            link = "matched_existing" if entry is not None else "new_catalog_entry"

        planned.append(
            PlannedAction(
                sequence_order=order,
                raw_text=action.text,
                result_description=action.result_description,
                outcome_status=action.outcome_status,
                is_confirmed_solution=action.is_confirmed_solution,
                targets_symptom_number=action.targets_symptom_number,
                performed_at=action.performed_at,
                action_id=getattr(entry, "action_id", None),
                catalog_link=link,
                catalog_text=getattr(entry, "canonical_text", None) or action.catalog_text or action.text,
                match_distance=distance,
            )
        )
    return planned


def _write_device(db: Session, device: PlannedDevice) -> int:
    """Crée le modèle puis l'appareil s'ils ne sont pas encore en base. Renvoie l'ID de l'appareil."""
    if device.is_new_model:
        model_row = DeviceModel(model_name=device.model_name.strip())
        db.add(model_row)
        db.flush()
        device.model_id = model_row.model_id
    if device.is_new:
        device_row = Device(
            device_type=device.device_type,
            serial_number=device.serial_number,
            model_id=device.model_id,
            site_name=device.site_name,
            address=device.address,
            status="active",
        )
        db.add(device_row)
        db.flush()
        device.device_id = device_row.device_id
    return device.device_id


def _normalize_action_text(text: str) -> str:
    return " ".join(text.split()).casefold()


def _write_plan(db: Session, plan: InsertionPlan) -> WrittenRows:
    """Exécute le plan. flush seulement : c'est approve_intervention_add qui valide (commit) ou annule tout."""
    preview = plan.preview

    # 1. Catalogue : les nouvelles entrées d'abord, pour avoir leurs ID.
    #    Même texte deux fois dans la demande = une seule entrée.
    new_symptom_ids: dict[str, int] = {}
    for planned in preview.intervention_symptom:
        if planned.catalog_link == "new_catalog_entry":
            key = planned.catalog_text.casefold()
            if key not in new_symptom_ids:
                entry = Symptom(canonical_text=planned.catalog_text)
                db.add(entry)
                db.flush()
                new_symptom_ids[key] = entry.symptom_id
            planned.symptom_id = new_symptom_ids[key]

    new_action_ids: dict[str, int] = {}
    for planned in preview.intervention_action:
        if planned.catalog_link == "new_catalog_entry":
            key = planned.catalog_text.casefold()
            if key not in new_action_ids:
                new_action_ids[key] = catalog_service.create_action_in_catalog(db, planned.catalog_text).action_id
            planned.action_id = new_action_ids[key]

    # 2. device_model puis device : seulement s'ils ne sont pas encore en base.
    preview.intervention.device_id = _write_device(db, preview.device)

    # 3. intervention : la visite.
    intervention = Intervention(**preview.intervention.model_dump())
    db.add(intervention)
    db.flush()

    # 4. intervention_symptom : les problèmes, puis leur vecteur (colonne non mappée, SQL direct).
    symptom_rows = []
    for planned in preview.intervention_symptom:
        row = InterventionSymptom(
            intervention_id=intervention.intervention_id,
            symptom_id=planned.symptom_id,
            raw_text=planned.raw_text,
            severity=planned.severity,
        )
        db.add(row)
        symptom_rows.append(row)
    db.flush()
    for row, vector in zip(symptom_rows, plan.symptom_vectors):
        store_symptom_embedding(db, row.intervention_symptom_id, vector)

    # 5. intervention_action : dans l'ordre de la demande ; le numéro de symptôme devient son ID.
    action_rows = []
    for planned in preview.intervention_action:
        target = planned.targets_symptom_number
        row = InterventionAction(
            intervention_id=intervention.intervention_id,
            action_id=planned.action_id,
            raw_text=planned.raw_text,
            sequence_order=planned.sequence_order,
            result_description=planned.result_description,
            outcome_status=planned.outcome_status,
            is_confirmed_solution=planned.is_confirmed_solution,
            targets_symptom_id=symptom_rows[target - 1].intervention_symptom_id if target else None,
            performed_at=planned.performed_at,
        )
        db.add(row)
        action_rows.append(row)

    # 6. diagnosis : la cause, si le technicien l'a trouvée.
    diagnosis_row = None
    if preview.diagnosis is not None:
        diagnosis_row = Diagnosis(intervention_id=intervention.intervention_id, **preview.diagnosis.model_dump())
        db.add(diagnosis_row)
    db.flush()

    return WrittenRows(
        intervention_id=intervention.intervention_id,
        device_id=preview.device.device_id,
        created_device=preview.device.is_new,
        created_model=preview.device.is_new_model,
        intervention_symptom_ids=[row.intervention_symptom_id for row in symptom_rows],
        intervention_action_ids=[row.intervention_action_id for row in action_rows],
        diagnosis_id=getattr(diagnosis_row, "diagnosis_id", None),
    )


# ====================================================================
# Vérifications et libellés
# ====================================================================

def _check_references(db: Session, content: ReviewedInterventionContent) -> PlannedDevice:
    """Tous les ID du contenu existent bien (404 sinon). Renvoie l'appareil prévu."""
    device = _plan_device(db, content)
    for number, symptom in enumerate(content.symptoms, start=1):
        if symptom.catalog_symptom_id is not None and db.get(Symptom, symptom.catalog_symptom_id) is None:
            raise ReferenceNotFoundError(f"Symptôme {number} : symptom {symptom.catalog_symptom_id} introuvable au catalogue.")
    for number, action in enumerate(content.actions, start=1):
        if action.catalog_action_id is not None and db.get(Action, action.catalog_action_id) is None:
            raise ReferenceNotFoundError(f"Action {number} : action {action.catalog_action_id} introuvable au catalogue.")
    component_id = content.diagnosis.root_cause_component_id if content.diagnosis else None
    if component_id is not None and db.get(Component, component_id) is None:
        raise ReferenceNotFoundError(f"Composant {component_id} introuvable.")
    return device


def _resolve_submitted_device(db: Session, submitted: SubmittedDevice) -> dict:
    """
    À l'envoi : l'appareil existant (ses vraies valeurs en base), sinon la
    description du nouvel appareil, qui sera créé à l'approbation.
    """
    model_id = _find_model_id(db, None, submitted.model_name)
    existing = _find_existing_device(db, submitted, model_id)
    if existing is not None:
        if submitted.device_type and submitted.device_type != existing.device_type:
            raise InvalidReferenceError(
                f"L'appareil {existing.device_id} est un {existing.device_type.upper()}, pas un {submitted.device_type.upper()}."
            )
        return _existing_device_values(db, existing)

    if submitted.device_type is None:
        raise InvalidReferenceError(
            "Appareil introuvable en base : précisez device_type (gab ou tpe) pour l'ajouter comme nouvel appareil."
        )
    return {**submitted.model_dump(), "device_id": None, "model_id": model_id}


def _plan_device(db: Session, content: ReviewedInterventionContent) -> PlannedDevice:
    """
    L'appareil à utiliser à l'approbation. La recherche est refaite ici : un
    appareil (ou un modèle) ajouté depuis l'envoi est réutilisé, pas dupliqué.
    """
    device = content.device
    model_id = _find_model_id(db, device.model_id, device.model_name)
    existing = _find_existing_device(db, device, model_id)
    if existing is not None:
        if device.device_type and device.device_type != existing.device_type:
            raise InvalidReferenceError(
                f"L'appareil {existing.device_id} est un {existing.device_type.upper()}, pas un {device.device_type.upper()}."
            )
        return PlannedDevice(**_existing_device_values(db, existing), is_new=False)

    model = db.get(DeviceModel, model_id) if model_id is not None else None
    return PlannedDevice(
        device_id=None,
        is_new=True,
        device_type=device.device_type,
        serial_number=device.serial_number,
        model_id=model_id,
        model_name=getattr(model, "model_name", None) or device.model_name,
        # Modèle cité mais absent de device_model : il sera créé lui aussi.
        is_new_model=model_id is None and bool((device.model_name or "").strip()),
        site_name=device.site_name,
        address=device.address,
    )


def _find_model_id(db: Session, model_id: int | None, model_name: str | None) -> int | None:
    """Le modèle choisi par l'admin (404 s'il n'existe pas), sinon celui qui porte ce nom, sinon None."""
    if model_id is not None:
        if db.get(DeviceModel, model_id) is None:
            raise ReferenceNotFoundError(f"Modèle {model_id} introuvable dans device_model.")
        return model_id
    if not (model_name or "").strip():
        return None
    # Même comparaison que dans le chat : insensible à la casse et aux espaces.
    return technical_reference_resolver_service.resolve_technical_references(
        db, device_type_text=None, model_name_text=model_name, error_code_text=None
    ).get("model_id")


def _find_existing_device(db: Session, device: SubmittedDevice, model_id: int | None) -> Device | None:
    """
    L'appareil déjà en base, cherché dans cet ordre :
    1. device_id (404 s'il n'existe pas) ;
    2. serial_number -- un numéro inconnu = un autre appareil, on ne cherche pas plus loin ;
    3. sans numéro de série : même type + même modèle + même site.
    None = aucun appareil de ce genre, il faudra le créer.
    """
    if device.device_id is not None:
        existing = db.get(Device, device.device_id)
        if existing is None:
            raise ReferenceNotFoundError(f"Appareil {device.device_id} introuvable.")
        return existing

    serial_number = (device.serial_number or "").strip()
    site_name = (device.site_name or "").strip()
    if serial_number:
        matches = db.query(Device).filter(Device.serial_number == serial_number).limit(2).all()
        description = f"le numéro de série « {serial_number} »"
    elif device.device_type and model_id is not None and site_name:
        same_model = db.query(Device).filter(Device.device_type == device.device_type, Device.model_id == model_id).all()
        # Site comparé sans tenir compte des majuscules ni des espaces : saisie libre du technicien.
        matches = [row for row in same_model if " ".join((row.site_name or "").split()).casefold() == " ".join(site_name.split()).casefold()]
        description = f"ce type, ce modèle et le site « {site_name} »"
    else:
        return None  # pas assez d'informations pour reconnaître un appareil existant

    # Aucune de ces valeurs n'est unique en base (saisie terrain) : elles doivent désigner UN seul appareil.
    if len(matches) > 1:
        raise InvalidReferenceError(f"Plusieurs appareils correspondent à {description} : indiquez device_id.")
    return matches[0] if matches else None


def _existing_device_values(db: Session, existing: Device) -> dict:
    """Les valeurs EN BASE de l'appareil : c'est elles qui font foi, pas celles saisies."""
    model = db.get(DeviceModel, existing.model_id) if existing.model_id else None
    return {
        "device_id": existing.device_id,
        "serial_number": existing.serial_number,
        "device_type": existing.device_type,
        "model_id": existing.model_id,
        "model_name": getattr(model, "model_name", None),
        "site_name": existing.site_name,
        "address": existing.address,
    }


def _device_label(device: dict) -> str | None:
    """Ex. « GAB - Modèle : Opteva 720 - Lieu : Maroua », ou « … (nouvel appareil) »."""
    if not device:
        return None
    parts = [
        (device.get("device_type") or "").upper(),
        f"Modèle : {device['model_name']}" if device.get("model_name") else "",
        f"Lieu : {device['site_name']}" if device.get("site_name") else "",
        f"N° de série : {device['serial_number']}" if device.get("serial_number") and not device.get("site_name") else "",
    ]
    label = " - ".join(part for part in parts if part)
    return label if device.get("device_id") is not None else f"{label} (nouvel appareil)"


def _unique_texts(texts) -> list[str]:
    seen, unique = set(), []
    for text in texts:
        if text.casefold() not in seen:
            seen.add(text.casefold())
            unique.append(text)
    return unique


# ====================================================================
# Photos des symptômes et des solutions
# ====================================================================

def _check_content_images(db: Session, content, technician_id: int | None = None) -> None:
    """Chaque photo citée existe ; envoyée par ce technicien (demande d'un technicien) ou déjà publiée."""
    for item in [*content.symptoms, *content.actions, *content.parts]:
        item.image_ids = image_service.check_images(db, item.image_ids, technician_id=technician_id)


def _drop_deleted_images(db: Session, content, stored_ids: list[int]) -> bool:
    """Retire les photos déjà enregistrées avec la demande mais supprimées depuis. True si le contenu change."""
    existing = set(image_service.existing_ids(db, stored_ids))
    deleted = {image_id for image_id in stored_ids if image_id not in existing}
    if not deleted:
        return False
    for item in [*content.symptoms, *content.actions, *content.parts]:
        item.image_ids = [image_id for image_id in item.image_ids if image_id not in deleted]
    # Un composant qui n'avait que cette photo ne dit plus rien.
    content.parts = [part for part in content.parts if part.name or part.location or part.image_ids]
    return True


def _content_image_ids(content: dict | None) -> list[int]:
    content = content or {}
    return [
        image_id
        for item in [*(content.get("symptoms") or []), *(content.get("actions") or []), *(content.get("parts") or [])]
        for image_id in item.get("image_ids") or []
    ]


def _link_content_images(
    db: Session, content: ReviewedInterventionContent, symptom_ids: list[int | None], action_ids: list[int | None],
) -> tuple[list[int], bool]:
    """
    Rattache les photos au catalogue : celles d'un symptôme à son symptôme du
    catalogue, celles d'une action à sa solution. flush seulement. Renvoie
    les solutions dont le JSON doit être réécrit, et si symptomes.json l'est aussi.
    """
    touched_actions: list[int] = []
    symptoms_changed = False
    for symptom, symptom_id in zip(content.symptoms, symptom_ids):
        if symptom_id is not None and symptom.image_ids:
            symptoms_changed |= image_service.add_symptom_images(db, symptom_id, symptom.image_ids)
    for action, action_id in zip(content.actions, action_ids):
        if action_id is not None and action.image_ids and image_service.add_action_images(db, action_id, action.image_ids):
            touched_actions.append(action_id)
    # Photos de l'emplacement des pièces : pas de catalogue, elles sont seulement publiées.
    image_service.publish_images(db, [image_id for part in content.parts for image_id in part.image_ids])
    return touched_actions, symptoms_changed


def _link_plan_images(db: Session, content: ReviewedInterventionContent, plan: InsertionPlan) -> tuple[list[int], bool]:
    """Après _write_plan : les ID du catalogue sont connus pour chaque symptôme et chaque action, dans l'ordre."""
    return _link_content_images(
        db,
        content,
        [planned.symptom_id for planned in plan.preview.intervention_symptom],
        [planned.action_id for planned in plan.preview.intervention_action],
    )

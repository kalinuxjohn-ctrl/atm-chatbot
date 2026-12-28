"""
Logique métier de l'enregistrement des symptômes, séparée des routes FastAPI
(app/controllers/chatbot/) pour rester testable indépendamment du framework web.
"""

from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.core.chatbot.config import settings
from app.core.chatbot.errors import InvalidReferenceError, ReferenceNotFoundError
from app.models.chatbot.catalog import Action
from app.models.chatbot.device import Device
from app.models.chatbot.intervention import Intervention, InterventionSymptom, InterventionAction
from app.models.chatbot.technician import Technician
from app.schemas.chatbot.intervention_schema import ActionInput, InterventionCreate
from app.services.chatbot.embeddings_service import generate_embeddings_batch
from app.services.chatbot.retrieval_service import find_best_catalog_match, store_symptom_embedding
from app.services.chatbot.stats_service import recompute_stats_safely


def create_intervention_with_symptoms(db: Session, payload: InterventionCreate) -> Intervention:
    """
    Crée une intervention et enregistre tous ses symptômes initiaux en une
    seule transaction : soit l'intervention ET tous ses symptômes (avec
    leurs embeddings) sont enregistrés, soit rien ne l'est (pas de symptôme
    orphelin ni de symptôme sans vecteur en cas d'erreur en cours de route).

    En plus de l'enregistrement brut, chaque symptôme est :
    - vectorisé (embedding "passage", sans préfixe -- voir
      embeddings_service.py) et stocké, pour que les futures recherches
      puissent le retrouver ;
    - comparé aux symptômes DÉJÀ rattachés au catalogue (même device_type) :
      s'il y a un match assez proche (voir
      settings.symptom_catalog_match_max_distance), on rattache directement
      ce nouveau symptôme au même symptom_id -- sinon symptom_id reste NULL,
      comme avant (un symptôme non catalogué n'aide pas encore le
      classement par accuracy tant que personne ne l'a explicitement
      rattaché).

    Lève ReferenceNotFoundError (-> HTTP 404) si l'appareil ou le
    technicien n'existe pas, au lieu d'une erreur d'intégrité SQL (500).
    """
    device = db.get(Device, payload.device_id)
    if device is None:
        raise ReferenceNotFoundError(f"Appareil {payload.device_id} introuvable.")
    if db.get(Technician, payload.technician_id) is None:
        raise ReferenceNotFoundError(f"Technicien {payload.technician_id} introuvable.")

    nouvelle_intervention = Intervention(
        device_id=payload.device_id,
        technician_id=payload.technician_id,
        ticket_reference=payload.ticket_reference,
        opened_at=payload.opened_at or datetime.now(timezone.utc),
    )

    a_ecrire: list[tuple[InterventionSymptom, list[float]]] = []
    nouveaux_symptomes = []
    vecteurs_et_matchs = embed_symptoms_and_match_catalog(
        db, [symptome.raw_text for symptome in payload.symptoms], device.device_type
    )

    for symptome, (vecteur_a_stocker, match) in zip(payload.symptoms, vecteurs_et_matchs):
        symptom_id_trouve = match["symptom_id"] if match is not None else None

        symptome_orm = InterventionSymptom(
            raw_text=symptome.raw_text,
            severity=symptome.severity,
            symptom_id=symptom_id_trouve,
        )
        nouveaux_symptomes.append(symptome_orm)
        a_ecrire.append((symptome_orm, vecteur_a_stocker))

    nouvelle_intervention.symptoms = nouveaux_symptomes

    try:
        db.add(nouvelle_intervention)
        db.flush()  # attribue les intervention_symptom_id sans encore valider la transaction

        for symptome_orm, vector in a_ecrire:
            store_symptom_embedding(db, symptome_orm.intervention_symptom_id, vector)
        db.commit()
    except Exception:
        db.rollback()
        raise

    db.refresh(nouvelle_intervention)
    return nouvelle_intervention


def embed_symptoms_and_match_catalog(
    db: Session, symptom_texts: list[str], device_type: str
) -> list[tuple[list[float], dict | None]]:
    """
    Pour chaque texte de symptôme : (vecteur à stocker, symptôme du catalogue
    assez proche ou None). Le match est un dict {"symptom_id", "distance"}.

    Deux appels groupés au fournisseur d'embedding, quel que soit le nombre
    de symptômes -- important avec un quota de quelques requêtes par minute.
    Deux versions du même texte, car Voyage vectorise différemment selon l'usage :
    - "document" (is_query=False) : le vecteur STOCKÉ, que les futures recherches retrouveront ;
    - "query" (is_query=True) : le vecteur qui sert à CHERCHER un symptôme déjà catalogué.
    """
    vecteurs_a_stocker = generate_embeddings_batch(symptom_texts, is_query=False)
    vecteurs_de_recherche = generate_embeddings_batch(symptom_texts, is_query=True)

    resultats = []
    for texte, vecteur_a_stocker, vecteur_de_recherche in zip(symptom_texts, vecteurs_a_stocker, vecteurs_de_recherche):
        match = find_best_catalog_match(db, texte, device_type, query_vector=vecteur_de_recherche)
        if match is not None and match["distance"] > settings.symptom_catalog_match_max_distance:
            match = None  # trop éloigné : mieux vaut pas de rattachement qu'un mauvais
        resultats.append((vecteur_a_stocker, match))
    return resultats


def get_intervention_by_id(db: Session, intervention_id: int) -> Intervention | None:
    """Récupère une intervention et ses symptômes/actions par son ID, ou None si absente."""
    return db.get(Intervention, intervention_id)


def add_action_to_intervention(
    db: Session, intervention_id: int, payload: ActionInput
) -> InterventionAction | None:
    """
    Enregistre une action tentée (et son résultat) sur une intervention déjà
    existante. Retourne None si l'intervention n'existe pas.

    Lève ReferenceNotFoundError (-> 404) si action_id n'existe pas dans le
    catalogue, et InvalidReferenceError (-> 422) si targets_symptom_id ne
    désigne pas un symptôme de CETTE intervention -- sans ce contrôle,
    l'action serait comptée pour un symptôme d'une autre intervention dans
    les statistiques.
    """
    # FOR UPDATE : verrouille la ligne de l'intervention jusqu'au commit.
    # Deux actions envoyées en même temps sur la même intervention liraient
    # sinon le même sequence_order max et recevraient le même numéro ; avec
    # le verrou, la seconde requête attend la fin de la première puis lit
    # le bon max.
    intervention = (
        db.query(Intervention)
        .filter(Intervention.intervention_id == intervention_id)
        .with_for_update()
        .one_or_none()
    )
    if intervention is None:
        return None

    if payload.action_id is not None and db.get(Action, payload.action_id) is None:
        raise ReferenceNotFoundError(f"Action {payload.action_id} introuvable dans le catalogue.")

    if payload.targets_symptom_id is not None:
        ids_symptomes = {s.intervention_symptom_id for s in intervention.symptoms}
        if payload.targets_symptom_id not in ids_symptomes:
            raise InvalidReferenceError(
                f"Le symptôme {payload.targets_symptom_id} n'appartient pas à l'intervention {intervention_id}."
            )

    # max()+1 plutôt que len()+1 : reste correct même si une action a été
    # supprimée entre-temps (pas de doublon de sequence_order).
    prochain_ordre = max((a.sequence_order for a in intervention.actions), default=0) + 1

    nouvelle_action = InterventionAction(
        intervention_id=intervention_id,
        action_id=payload.action_id,
        targets_symptom_id=payload.targets_symptom_id,
        raw_text=payload.raw_text,
        sequence_order=prochain_ordre,
        performed_at=payload.performed_at or datetime.now(timezone.utc),
        result_description=payload.result_description,
        outcome_status=payload.outcome_status,
        is_confirmed_solution=payload.is_confirmed_solution,
    )

    db.add(nouvelle_action)
    db.commit()
    db.refresh(nouvelle_action)

    if nouvelle_action.action_id is not None:
        recompute_stats_safely(db)
        db.refresh(nouvelle_action)

    return nouvelle_action

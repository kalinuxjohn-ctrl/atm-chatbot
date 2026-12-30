"""
Route HTTP pour la recherche de symptôme (le point d'entrée du flux du
technicien) :
- POST /chat/search-symptom : le technicien décrit ce qu'il observe sur un
  GAB ou un TPE, l'API renvoie les solutions déjà connues, classées par
  accuracy décroissante.
- POST /chat : message du technicien (et photo éventuelle), routé par chat_orchestrator_service.
- POST /chat/stream : même traitement, avec événements NDJSON progressifs.
- GET  /chat/photo-ocr : la fonctionnalité photo est-elle active ? (bouton photo du chat)
- GET  /chat/conversations : historique paginé du compte connecté.
- GET  /chat/conversations/{id} : messages et appareil pour reprendre un échange.
- GET  /chat/conversations/{id}/report-draft : brouillon du rapport d'intervention
  tenu à jour pendant l'échange (report_draft_service), pour la page Rapports.
- GET  /chat/conversations/{id}/solution-proposal-context : problème actif
  à afficher quand aucune solution proposée n'a marché.
- POST /chat/conversations/{id}/solution-proposals : proposition du
  technicien (voir solution_proposal_service).

Aucune logique métier ici : tout est délégué à retrieval_service.py.
"""

import asyncio
import json
from threading import Event, Thread

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from app.core.chatbot.tracing import trace
from app.schemas.chatbot.conversation_schema import (
    CancelReplyRequest, ChatRequest, ChatResponse, ConversationHistory, ConversationList, ReportDraftOut, SavedErrorCodeRequest,
)
from app.services.chatbot import chat_orchestrator_service, photo_ocr_service, reply_lock_service

from app.core.chatbot.database import SessionLocal, get_db
from app.core.chatbot.errors import (
    AccessDeniedError, ExternalServiceUnavailableError, InvalidReferenceError,
    ReferenceNotFoundError, SERVICE_INDISPONIBLE_MESSAGE, StateConflictError,
)
from app.core.chatbot.gateway_identity import effective_technician_id
from app.schemas.chatbot.chat_schema import SymptomSearchRequest, SymptomSearchResponse
from app.services.chatbot.retrieval_service import find_ranked_solutions
from app.services.chatbot.claude_service import summarize_solutions
from app.services.chatbot.text_validation_service import REFORMULATION_REPLY, validate_and_clean_message
from app.schemas.chatbot.solution_proposal_schema import (
    ProposalContextResponse,
    SolutionProposalCreate,
    SolutionProposalCreated,
)
from app.services.chatbot import solution_proposal_service, conversation_service

router = APIRouter(prefix="/api/chat", tags=["chat"])


@router.get("/conversations", response_model=ConversationList)
def lister_conversations(
    request: Request,
    technician_id: int = Query(..., gt=0),
    offset: int = Query(0, ge=0),
    limit: int = Query(30, ge=1, le=100),
    db: Session = Depends(get_db),
) -> dict:
    return conversation_service.list_conversations(
        db, effective_technician_id(request, technician_id), offset, limit,
    )


@router.get("/conversations/{conversation_id}", response_model=ConversationHistory)
def lire_conversation(
    conversation_id: int,
    request: Request,
    technician_id: int = Query(..., gt=0),
    db: Session = Depends(get_db),
) -> dict:
    return conversation_service.get_conversation_history(
        db, conversation_id, effective_technician_id(request, technician_id),
    )


@router.get("/conversations/{conversation_id}/report-draft", response_model=ReportDraftOut)
def lire_brouillon_rapport(
    conversation_id: int,
    request: Request,
    technician_id: int = Query(..., gt=0),
    db: Session = Depends(get_db),
) -> dict:
    return conversation_service.get_report_draft(
        db, conversation_id, effective_technician_id(request, technician_id),
    )


@router.post("/search-symptom", response_model=SymptomSearchResponse)
def rechercher_symptome(payload: SymptomSearchRequest, db: Session = Depends(get_db)) -> SymptomSearchResponse:
    """
    Retrouve les symptômes catalogués les plus proches de la description du
    technicien (recherche vectorielle, restreinte au même device_type), puis
    renvoie les actions déjà tentées pour ces symptômes, classées par
    accuracy décroissante -- aucun résultat n'est masqué.
    """

    trace(
        "REQUEST",
        "Requête de recherche de symptôme reçue",
        endpoint="/chat/search-symptom",
        device_type=payload.device_type,
        message_length=len(payload.raw_text),
    )
    try:
        validation = validate_and_clean_message(payload.raw_text)
        trace(
            "VALIDATION",
            "Texte de recherche évalué",
            valid=validation.valid,
            reason=validation.reason,
        )
        if not validation.valid:
            return SymptomSearchResponse(summary=REFORMULATION_REPLY)
        result = find_ranked_solutions(db, search_text=validation.cleaned_text, device_type=payload.device_type)
        resume = summarize_solutions(validation.cleaned_text, result["solutions"], device_type=payload.device_type)
        response = SymptomSearchResponse(**result, summary=resume)
    except Exception as error:
        trace(
            "ERROR",
            "Échec de la requête de recherche de symptôme",
            endpoint="/chat/search-symptom",
            error_type=type(error).__name__,
        )
        raise

    trace(
        "RESPONSE",
        "Réponse de recherche de symptôme envoyée",
        endpoint="/chat/search-symptom",
        result_count=len(result["solutions"]),
    )
    return response


@router.post("", response_model=ChatResponse)
# `request` en DERNIER (avec défaut) : FastAPI l'injecte quand même, et un appel direct
# chat(payload, db), comme dans tests/chatbot/test_tracing.py, reste valable.
def chat(payload: ChatRequest, db: Session = Depends(get_db), request: Request = None) -> ChatResponse:
    payload.technician_id = effective_technician_id(request, payload.technician_id)
    trace(
        "REQUEST",
        "Message utilisateur reçu",
        endpoint="/chat",
        conversation_id=payload.conversation_id,
        message_length=len(payload.message),
        has_photo=payload.photo is not None,
    )
    try:
        resultat = chat_orchestrator_service.handle_chat_message(
            db=db,
            conversation_id=payload.conversation_id,
            technician_id=payload.technician_id,
            message=payload.message,
            device_type=payload.device_type,
            photo=payload.photo,
        )
        response = ChatResponse(**resultat)
    except Exception as error:
        trace(
            "ERROR",
            "Échec du traitement du message utilisateur",
            endpoint="/chat",
            conversation_id=payload.conversation_id,
            error_type=type(error).__name__,
        )
        raise

    trace(
        "RESPONSE",
        "Réponse finale envoyée",
        endpoint="/chat",
        conversation_id=resultat["conversation_id"],
    )
    return response


@router.post("/error-code", response_model=ChatResponse)
def choisir_code_erreur(
    payload: SavedErrorCodeRequest, request: Request, db: Session = Depends(get_db),
) -> dict:
    return chat_orchestrator_service.handle_error_code_selection(
        db, payload.conversation_id, effective_technician_id(request, payload.technician_id),
        payload.device_type, payload.error_code_id,
    )


class _StreamDisconnected(Exception):
    pass


# Réponses en cours, par identifiant choisi par la page : « Arrêter » retrouve la sienne.
_running_replies: dict[tuple[int, str], Event] = {}


@router.post("/stream/cancel")
def cancel_stream(payload: CancelReplyRequest, request: Request) -> dict:
    """
    Arrête une réponse tout de suite : rien n'est enregistré et le technicien
    peut renvoyer aussitôt. La fermeture du flux seule ne suffit pas, les
    relais ne la voient qu'au morceau de texte suivant.
    """
    technician_id = effective_technician_id(request, payload.technician_id)
    stopped = _running_replies.get((technician_id, payload.request_id))
    if stopped is None:
        return {"cancelled": False}
    stopped.set()
    reply_lock_service.release(technician_id, stopped)
    trace("REQUEST", "Réponse arrêtée par le technicien")
    return {"cancelled": True}


@router.post("/stream")
def stream_chat(payload: ChatRequest, request: Request) -> StreamingResponse:
    payload.technician_id = effective_technician_id(request, payload.technician_id)

    async def events():
        pending = asyncio.Queue()
        loop = asyncio.get_running_loop()
        disconnected = Event()
        reply_key = (payload.technician_id, payload.request_id) if payload.request_id else None
        if reply_key is not None:
            _running_replies[reply_key] = disconnected

        def send(event):
            if not disconnected.is_set():
                loop.call_soon_threadsafe(pending.put_nowait, event)

        def emit(text):
            if disconnected.is_set():
                raise _StreamDisconnected()
            if text:
                send({"type": "delta", "text": text})

        def run():
            try:
                # La session appartient au producteur, pas au thread qui lit les événements.
                with SessionLocal() as db:
                    result = chat_orchestrator_service.handle_chat_message(
                        db=db, conversation_id=payload.conversation_id,
                        technician_id=payload.technician_id, message=payload.message,
                        device_type=payload.device_type, photo=payload.photo, on_reply_delta=emit,
                        reply_token=disconnected,
                    )
                    send({"type": "done", "response": ChatResponse(**result).model_dump()})
            except _StreamDisconnected:
                trace("REQUEST", "Flux du chat interrompu par le client", conversation_id=payload.conversation_id)
            except Exception as error:
                status, detail = 500, "Impossible de traiter votre demande pour le moment. Réessayez."
                if isinstance(error, ExternalServiceUnavailableError):
                    status, detail = 503, SERVICE_INDISPONIBLE_MESSAGE
                elif isinstance(error, SQLAlchemyError):
                    status, detail = 503, "Le service de données est momentanément indisponible. Réessayez plus tard."
                else:
                    for error_class, code in (
                        (ReferenceNotFoundError, 404), (AccessDeniedError, 403),
                        (InvalidReferenceError, 422), (StateConflictError, 409),
                    ):
                        if isinstance(error, error_class):
                            status, detail = code, str(error)
                            break
                trace(
                    "ERROR", "Échec du flux du chat",
                    conversation_id=payload.conversation_id, error_type=type(error).__name__,
                    status=status,
                )
                send({"type": "error", "status": status, "detail": detail})

        Thread(target=run, daemon=True).start()
        try:
            while True:
                try:
                    event = await asyncio.wait_for(pending.get(), timeout=5)
                except asyncio.TimeoutError:
                    event = {"type": "ping"}
                yield json.dumps(event, ensure_ascii=False) + "\n"
                if event["type"] in {"done", "error"}:
                    break
        finally:
            disconnected.set()
            if reply_key is not None:
                _running_replies.pop(reply_key, None)

    return StreamingResponse(
        events(), media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get("/photo-ocr")
def lire_disponibilite_photo() -> dict:
    """Le frontend n'affiche le bouton photo que si la fonctionnalité est active (voir photo_ocr_service)."""
    return {"enabled": photo_ocr_service.is_enabled()}


@router.get(
    "/conversations/{conversation_id}/solution-proposal-context",
    response_model=ProposalContextResponse,
)
def lire_contexte_proposition(
    conversation_id: int,
    request: Request,
    technician_id: int = Query(..., description="Remplacé par le technicien connecté derrière l'Espace techniciens"),
    db: Session = Depends(get_db),
) -> ProposalContextResponse:
    technician_id = effective_technician_id(request, technician_id)
    """Problème actif de la conversation, relu côté serveur (409 si aucun problème n'est identifié)."""
    trace("REQUEST", "Contexte de proposition demandé", endpoint="/chat/.../solution-proposal-context", conversation_id=conversation_id)
    return ProposalContextResponse(
        **solution_proposal_service.get_proposal_context(db, conversation_id, technician_id)
    )


@router.post(
    "/conversations/{conversation_id}/solution-proposals",
    response_model=SolutionProposalCreated,
    status_code=201,
)
def proposer_solution(
    conversation_id: int, payload: SolutionProposalCreate, request: Request, db: Session = Depends(get_db)
) -> SolutionProposalCreated:
    payload.technician_id = effective_technician_id(request, payload.technician_id)
    """Enregistre la proposition (pending) ; le problème associé est déterminé par le backend."""
    trace("REQUEST", "Proposition de solution reçue", endpoint="/chat/.../solution-proposals", conversation_id=conversation_id)
    proposal = solution_proposal_service.create_proposal(db, conversation_id, payload)
    return SolutionProposalCreated(
        proposal_id=proposal.proposal_id,
        status=proposal.status,
        reply=solution_proposal_service.PROPOSAL_RECORDED_REPLY,
    )

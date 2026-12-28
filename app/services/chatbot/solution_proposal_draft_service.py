"""
Proposition de solution racontée dans le chat (« aucune solution ne marche »).

Le technicien explique librement que les solutions proposées n'ont pas marché
et ce qu'il a fait à la place. À chaque message, l'appel de compréhension
renvoie ce que le DERNIER message apporte (solution_proposal) ; il est fusionné
ici dans le contexte de la conversation :

    context["solution_proposal_draft"] = {
        "proposed_action": "...", "result_description": "...", "outcome_status": "resolved"
    }

Rien n'est envoyé aux administrateurs sans le technicien : quand l'action et le
résultat sont connus, le chat lui montre la proposition, qu'il envoie (ou
corrige) lui-même. L'envoi passe par solution_proposal_service.create_proposal,
qui relit le problème actif comme pour le formulaire.
"""

from __future__ import annotations

import json

from app.core.chatbot.tracing import trace

CONTEXT_KEY = "solution_proposal_draft"
_TEXT_FIELDS = ("proposed_action", "result_description")
# Même minimum que le formulaire « Proposer une solution » (solutionProposalDialog.js).
MIN_TEXT_LENGTH = 5
MAX_TEXT_LENGTH = 2000


def has_active_problem(context: dict) -> bool:
    """Une proposition se rattache aux solutions de la dernière recherche : il en faut une."""
    return bool((context.get("last_search") or {}).get("results"))


def format_for_prompt(context: dict) -> str:
    """Proposition en cours, envoyée à Claude dans le dernier message (partie variable)."""
    draft = context.get(CONTEXT_KEY)
    if not has_active_problem(context):
        return "aucune (pas encore de solutions proposées dans cette conversation)"
    if not draft:
        return "vide"
    return json.dumps(draft, ensure_ascii=False, sort_keys=True)


def apply_update(context: dict, update) -> bool:
    """
    Fusionne la mise à jour du LLM. Renvoie True si la proposition a changé.
    Ignorée s'il n'y a pas de solutions proposées auxquelles la rattacher.
    """
    if update is None:
        return False
    if not has_active_problem(context):
        trace("PROPOSAL", "Proposition racontée ignorée : aucune recherche avec résultats")
        return False
    draft = dict(context.get(CONTEXT_KEY) or {})
    changed = False
    for name in _TEXT_FIELDS:
        value = " ".join(str(getattr(update, name, "") or "").split())[:MAX_TEXT_LENGTH]
        if value and draft.get(name) != value:
            draft[name] = value
            changed = True
    status = getattr(update, "outcome_status", "")
    if status in ("resolved", "partial") and draft.get("outcome_status") != status:
        draft["outcome_status"] = status
        changed = True
    if draft:
        context[CONTEXT_KEY] = draft
    trace(
        "PROPOSAL", "Proposition racontée mise à jour",
        changed=changed, filled_fields=sorted(draft), ready=ready_draft(context) is not None,
    )
    return changed


def ready_draft(context: dict) -> dict | None:
    """La proposition, si l'action et le résultat sont connus ; None sinon."""
    draft = context.get(CONTEXT_KEY) or {}
    if not has_active_problem(context):
        return None
    if any(len(draft.get(name) or "") < MIN_TEXT_LENGTH for name in _TEXT_FIELDS):
        return None
    return {
        "proposed_action": draft["proposed_action"],
        "result_description": draft["result_description"],
        "outcome_status": draft.get("outcome_status") or "resolved",
    }


def clear(context: dict) -> None:
    """Après l'envoi de la proposition (ou une nouvelle panne) : on repart de zéro."""
    context.pop(CONTEXT_KEY, None)

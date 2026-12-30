"""
Un seul message en cours de traitement par technicien.

Pendant que l'ATM-Chatbot prépare une réponse, l'interface empêche d'envoyer
un autre message ; ce verrou fait la même chose côté serveur, pour un envoi
direct à l'API (curl, script…) : le second envoi reçoit 409 tout de suite,
sans appel à Claude ni écriture en base.

Deux niveaux :
- dans le processus (ensemble protégé par un verrou) ;
- dans PostgreSQL (pg_try_advisory_lock), pour plusieurs processus du backend.
  Le verrou PostgreSQL tient sur une connexion dédiée : si le processus
  s'arrête, la connexion se ferme et le verrou est libéré.
"""
from __future__ import annotations

import threading
from contextlib import contextmanager

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.chatbot.errors import StateConflictError
from app.core.chatbot.tracing import trace

BUSY_MESSAGE = "Une réponse est déjà en préparation. Attendez qu'elle soit terminée pour envoyer un autre message."
# Espace de clés réservé à ce verrou (pg_advisory_lock(classid, objid)).
_LOCK_CLASS = 41_700

# technicien -> (jeton du message, connexion qui porte le verrou PostgreSQL)
_in_progress: dict[int, tuple[object, object]] = {}
_guard = threading.Lock()


@contextmanager
def one_reply_at_a_time(db: Session, technician_id: int | None, token: object | None = None):
    """Lève StateConflictError si ce technicien a déjà un message en cours."""
    if technician_id is None:
        yield
        return
    with _guard:
        if technician_id in _in_progress:
            trace("REQUEST", "Message refusé : une réponse est déjà en cours pour ce technicien")
            raise StateConflictError(BUSY_MESSAGE)
        token = token or object()
        _in_progress[technician_id] = (token, None)
    connection = None
    try:
        # Base de test ou faux objet sans PostgreSQL : seul le verrou du processus s'applique.
        bind = db.get_bind() if hasattr(db, "get_bind") else None
        if getattr(getattr(bind, "dialect", None), "name", None) == "postgresql":
            connection = bind.connect()
            locked = connection.execute(
                text("SELECT pg_try_advisory_lock(:class_id, :object_id)"),
                {"class_id": _LOCK_CLASS, "object_id": technician_id},
            ).scalar_one()
            if not locked:
                connection.close()
                connection = None
                trace("REQUEST", "Message refusé : une réponse est déjà en cours pour ce technicien (autre processus)")
                raise StateConflictError(BUSY_MESSAGE)
            with _guard:
                if _in_progress.get(technician_id, (None,))[0] is token:
                    _in_progress[technician_id] = (token, connection)
        yield
    finally:
        if not release(technician_id, token) and connection is not None and not connection.closed:
            _unlock(connection, technician_id)


def release(technician_id: int | None, token: object) -> bool:
    """
    Libère le verrou de CE message, sans attendre la fin de son traitement :
    appelé quand le technicien arrête la réponse, pour qu'il puisse renvoyer
    aussitôt. False si ce message ne tient plus le verrou.
    """
    with _guard:
        held = _in_progress.get(technician_id)
        if held is None or held[0] is not token:
            return False
        if held[1] is not None:
            _unlock(held[1], technician_id)
        del _in_progress[technician_id]
        return True


def _unlock(connection, technician_id: int) -> None:
    try:
        connection.execute(
            text("SELECT pg_advisory_unlock(:class_id, :object_id)"),
            {"class_id": _LOCK_CLASS, "object_id": technician_id},
        )
    finally:
        connection.close()

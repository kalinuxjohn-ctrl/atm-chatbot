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

_in_progress: set[int] = set()
_guard = threading.Lock()


@contextmanager
def one_reply_at_a_time(db: Session, technician_id: int | None):
    """Lève StateConflictError si ce technicien a déjà un message en cours."""
    if technician_id is None:
        yield
        return
    with _guard:
        if technician_id in _in_progress:
            trace("REQUEST", "Message refusé : une réponse est déjà en cours pour ce technicien")
            raise StateConflictError(BUSY_MESSAGE)
        _in_progress.add(technician_id)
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
        yield
    finally:
        if connection is not None:
            try:
                connection.execute(
                    text("SELECT pg_advisory_unlock(:class_id, :object_id)"),
                    {"class_id": _LOCK_CLASS, "object_id": technician_id},
                )
            finally:
                connection.close()
        with _guard:
            _in_progress.discard(technician_id)

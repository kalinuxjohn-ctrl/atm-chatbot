"""
Modèle ORM des pannes fréquentes (migration 0011) : raccourcis du menu
« Pannes fréquentes » de l’ATM-Chatbot, rédigés par les administrateurs, avec une
réponse enregistrée -- aucun lien avec le catalogue symptom ni avec la
recherche vectorielle.
"""

from sqlalchemy import JSON, TIMESTAMP, Column, Enum, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB

from app.core.chatbot.database import Base


class UsualProblem(Base):
    __tablename__ = "panne_frequente"

    usual_problem_id = Column(Integer, primary_key=True)
    device_type = Column(Enum("gab", "tpe", name="device_type", create_type=False), nullable=False)
    label = Column(String, nullable=False)
    reply = Column(String, nullable=False)
    display_order = Column(Integer, nullable=False, default=0)
    source_key = Column(String)
    documentation = Column(JSON().with_variant(JSONB, "postgresql"), nullable=False, default=dict)


class UsualProblemAdminChoice(Base):
    """Problème fourni par un JSON, modifié ou supprimé par un administrateur (migration 0035)."""

    __tablename__ = "panne_frequente_choix_admin"

    source_key = Column(String, primary_key=True)
    decided_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), nullable=False)

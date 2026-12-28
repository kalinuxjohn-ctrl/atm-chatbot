"""Modèle ORM du mode d'accès à Claude choisi par un administrateur (migration 0029, une seule ligne)."""

from sqlalchemy import CheckConstraint, Column, DateTime, SmallInteger, String, func

from app.core.chatbot.database import Base


class ClaudeAccessSetting(Base):
    __tablename__ = "reglage_acces_claude"
    __table_args__ = (
        CheckConstraint("id = 1", name="reglage_acces_claude_id_check"),
        CheckConstraint("mode_acces IN ('api', 'claude_code')", name="reglage_acces_claude_mode_acces_check"),
    )

    id = Column(SmallInteger, primary_key=True, default=1)
    # 'api' (clé CLAUDE_API_KEY) ou 'claude_code' (abonnement, jeton CLAUDE_CODE_OAUTH_TOKEN).
    access_mode = Column("mode_acces", String, nullable=False)
    updated_at = Column("modifie_le", DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_by = Column("modifie_par", String)

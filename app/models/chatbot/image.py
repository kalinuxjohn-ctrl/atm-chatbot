"""
Images du catalogue (migration 0031) : le fichier est dans database/data/images/, la
ligne `image` le décrit, image_symptome / image_action le rattachent à un
symptôme ou à une solution du catalogue.
"""

from sqlalchemy import Column, ForeignKey, Integer, Text, TIMESTAMP, func

from app.core.chatbot.database import Base


class Image(Base):
    __tablename__ = "image"

    image_id = Column(Integer, primary_key=True)
    file_name = Column(Text, nullable=False, unique=True)
    content_type = Column(Text, nullable=False)
    byte_size = Column(Integer, nullable=False)
    caption = Column(Text)
    # "pending" : envoyée, pas encore rattachée au catalogue (jamais montrée dans le diagnostic).
    status = Column(Text, nullable=False, default="pending")
    uploaded_by_technician_id = Column(Integer, ForeignKey("technicien.technician_id", ondelete="SET NULL"))
    uploaded_by_admin = Column(Text)
    # Images de symptômes (migration 0032) : "screen" (écran, texte lu dans
    # screen_text), "photo" (matériel, rien à lire), None = pas encore analysée.
    image_kind = Column(Text)
    screen_text = Column(Text)
    # Texte de l'écran normalisé pour la recherche par trigrammes (migration 0034).
    screen_text_search = Column(Text)
    created_at = Column(TIMESTAMP(timezone=True), server_default=func.now(), nullable=False)


class SymptomImage(Base):
    __tablename__ = "image_symptome"

    image_id = Column(Integer, ForeignKey("image.image_id", ondelete="CASCADE"), primary_key=True)
    symptom_id = Column(Integer, ForeignKey("symptome.symptom_id", ondelete="CASCADE"), primary_key=True)
    display_order = Column(Integer, nullable=False, default=0)


class ActionImage(Base):
    __tablename__ = "image_action"

    image_id = Column(Integer, ForeignKey("image.image_id", ondelete="CASCADE"), primary_key=True)
    action_id = Column(Integer, ForeignKey("action.action_id", ondelete="CASCADE"), primary_key=True)
    display_order = Column(Integer, nullable=False, default=0)

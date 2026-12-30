"""Modeles ORM des fabricants, modeles, versions et appareils."""

from sqlalchemy import Column, Integer, String, Date, ForeignKey, Enum
from sqlalchemy.orm import relationship

from app.core.chatbot.database import Base


class Manufacturer(Base):
    __tablename__ = "fabricant"

    manufacturer_id = Column(Integer, primary_key=True)
    name = Column(String, nullable=False, unique=True)


class DeviceModel(Base):
    __tablename__ = "modele_appareil"

    model_id = Column(Integer, primary_key=True)
    device_type = Column(Enum("gab", "tpe", name="device_type"))
    # Nullable en base (migration 0001) : fabricant pas toujours connu, ex. modèle ajouté par un technicien.
    manufacturer_id = Column(Integer, ForeignKey("fabricant.manufacturer_id"))
    model_name = Column(String, nullable=False)
    category = Column(String)
    release_year = Column(Integer)
    # Photo du modèle, montrée dans l'administration (migration 0037).
    image_id = Column(Integer, ForeignKey("image.image_id", ondelete="SET NULL"))


class DeviceModelVersion(Base):
    __tablename__ = "version_modele_appareil"

    version_id = Column(Integer, primary_key=True)
    model_id = Column(Integer, ForeignKey("modele_appareil.model_id"), nullable=False)
    version_label = Column(String, nullable=False)
    hardware_rev = Column(String)
    notes = Column(String)


class Device(Base):
    __tablename__ = "appareil"

    device_id = Column(Integer, primary_key=True)
    # gab ou tpe -- seule colonne "externe" restée NOT NULL en base (migration 0001).
    device_type = Column(
        Enum("gab", "tpe", name="device_type"),
        nullable=False,
    )
    # Pas UNIQUE/NOT NULL en base : saisie terrain, doublons/erreurs possibles
    # (voir commentaire migration 0001).
    serial_number = Column(String)
    # Nullable en base : le modèle n'est pas toujours identifié sur place.
    model_id = Column(Integer, ForeignKey("modele_appareil.model_id"))
    # Nullable en base, pas de NOT NULL dans la migration.
    site_name = Column(String)
    address = Column(String)
    install_date = Column(Date)
    status = Column(
        Enum("active", "decommissioned", "under_repair", name="device_status"),
        nullable=False,
        default="active",
    )
    # Renseigné seulement pour les appareils fictifs des données de référence.
    source_key = Column(String)
    source_key = Column(String)

    interventions = relationship("Intervention", back_populates="device")
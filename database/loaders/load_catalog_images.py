"""
Recharge les images du catalogue depuis les fichiers (init-db, après les solutions) :
- database/data/actions/N.json, champ "images" : images de chaque solution ;
- database/data/images/symptomes.json : images des symptômes du catalogue.
Les fichiers sont dans database/data/images/. Idempotent : n'ajoute que ce qui manque,
ne retire rien. Un fichier cité mais absent est signalé puis ignoré.
"""

import argparse
from pathlib import Path

from sqlalchemy.orm import Session

from app.core.chatbot.database import SessionLocal
from app.models.chatbot.catalog import Action, Symptom
from app.services.chatbot import image_service
from app.services.chatbot.action_catalog_document_service import directory as action_directory
from app.services.chatbot.action_catalog_document_service import read_documents


def load_catalog_images(db: Session, images_folder: Path, actions_folder: Path) -> tuple[int, list[str]]:
    linked, missing = 0, []

    def resolve(refs) -> list[int]:
        ids = []
        for ref in refs:
            image = image_service.ensure_image_row(db, ref, images_folder)
            if image is None:
                missing.append(ref.file)
            else:
                ids.append(image.image_id)
        return ids

    actions = {action.canonical_text.strip().casefold(): action for action in db.query(Action).all()}
    for document in read_documents(actions_folder):
        action = actions.get(document.canonical_text.casefold())
        if action is not None and document.images:
            ids = resolve(document.images)
            image_service.add_action_images(db, action.action_id, ids)
            linked += len(ids)

    symptoms = {symptom.canonical_text.strip().casefold(): symptom for symptom in db.query(Symptom).all()}
    for document in image_service.read_symptom_documents(images_folder):
        symptom = symptoms.get(document.canonical_text.strip().casefold())
        if symptom is not None and document.images:
            ids = resolve(document.images)
            image_service.add_symptom_images(db, symptom.symptom_id, ids)
            linked += len(ids)
    db.flush()
    return linked, missing


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", type=Path, default=image_service.directory())
    parser.add_argument("--actions", type=Path, default=action_directory())
    arguments = parser.parse_args()
    with SessionLocal.begin() as db:
        linked, missing = load_catalog_images(db, arguments.images, arguments.actions)
    print(f"{linked} images du catalogue rattachées depuis les JSON.")
    for file_name in missing:
        print(f"Image introuvable dans {arguments.images} : {file_name} (ignorée).")


if __name__ == "__main__":
    main()

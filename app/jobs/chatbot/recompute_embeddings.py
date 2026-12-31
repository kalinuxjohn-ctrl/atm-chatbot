"""Calcule les vecteurs manquants des symptômes (après un changement de dimension, par exemple).

Un seul appel à Voyage pour tous les symptômes, et aucun appel quand rien ne manque.
"""
from sqlalchemy import text

from app.core.chatbot.database import SessionLocal
from app.services.chatbot.embeddings_service import generate_embeddings_batch
from app.services.chatbot.retrieval_service import store_symptom_embedding


def recompute_missing_embeddings(db) -> int:
    rows = db.execute(
        text(
            "SELECT intervention_symptom_id, raw_text FROM symptome_intervention "
            "WHERE embedding IS NULL AND btrim(raw_text) <> '' ORDER BY intervention_symptom_id"
        )
    ).all()
    if not rows:
        return 0
    vectors = generate_embeddings_batch([row.raw_text for row in rows])
    for row, vector in zip(rows, vectors, strict=True):
        store_symptom_embedding(db, row.intervention_symptom_id, vector)
    db.commit()
    return len(rows)


def main() -> None:
    db = SessionLocal()
    try:
        print(f"Vecteurs de symptômes calculés : {recompute_missing_embeddings(db)}")
    finally:
        db.close()


if __name__ == "__main__":
    main()

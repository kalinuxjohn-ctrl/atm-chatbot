-- Annule 0038 : revient aux vecteurs de 1024 dimensions, sans appel à Voyage.
-- Remettre aussi EMBEDDING_DIMENSIONS=1024, puis lancer recompute_embeddings pour les symptômes
-- ajoutés ou modifiés depuis (ils n'ont pas d'ancien vecteur).
BEGIN;

ALTER TABLE symptome_intervention ALTER COLUMN embedding TYPE vector(1024) USING NULL;

UPDATE symptome_intervention s
SET embedding = a.embedding
FROM embedding_1024_0038 a
WHERE a.intervention_symptom_id = s.intervention_symptom_id AND a.raw_text = s.raw_text;

CREATE INDEX idx_intervention_symptom_embedding
    ON symptome_intervention USING hnsw (embedding vector_cosine_ops);

DROP TABLE embedding_1024_0038;
DELETE FROM schema_migrations WHERE filename = '0038_embedding_2048.sql';

COMMIT;

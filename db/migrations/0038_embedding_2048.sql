-- 0038_embedding_2048.sql
-- Vecteurs Voyage de 1024 à 2048 dimensions (maximum de voyage-3-large).
-- Deux tailles ne se comparent pas : les symptômes doivent être revectorisés, ce que fait le job
-- recompute_embeddings juste après (lancé par init-db). EMBEDDING_DIMENSIONS doit valoir 2048.
-- Les anciens vecteurs restent dans embedding_1024_0038 : le retour arrière ne coûte aucun appel.
-- Pas d'index : HNSW s'arrête à 2000 dimensions pour le type vector, et la recherche parcourt déjà
-- tous les symptômes du même type d'équipement.
BEGIN;

CREATE TABLE embedding_1024_0038 AS
SELECT intervention_symptom_id, raw_text, embedding
FROM symptome_intervention
WHERE embedding IS NOT NULL;

DROP INDEX IF EXISTS idx_intervention_symptom_embedding;
ALTER TABLE symptome_intervention ALTER COLUMN embedding TYPE vector(2048) USING NULL;

COMMIT;

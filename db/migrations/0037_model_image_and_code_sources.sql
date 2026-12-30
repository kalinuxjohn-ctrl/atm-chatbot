-- ============================================================================
-- 0037 — Photo des modèles d'équipement ; fin de « D'où vient l'information ».
--
--   modele_appareil.image_id : photo du modèle (rubrique « Modèles d'équipement »).
--   code_erreur.documentation : les clés « source » et « source_page » (manuel
--   PDF et page) ne servaient qu'à l'affichage admin ; elles sont retirées.
--   Leurs valeurs sont gardées dans code_erreur_source_0037, pour pouvoir
--   revenir en arrière (voir database/rollback/0037_…).
-- ============================================================================
BEGIN;

ALTER TABLE modele_appareil ADD COLUMN IF NOT EXISTS image_id INTEGER REFERENCES image(image_id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS code_erreur_source_0037 (
    catalog_number INTEGER PRIMARY KEY,
    source         JSONB,
    source_page    JSONB
);
INSERT INTO code_erreur_source_0037 (catalog_number, source, source_page)
SELECT catalog_number, documentation -> 'source', documentation -> 'source_page'
FROM code_erreur
WHERE documentation ?| ARRAY['source', 'source_page']
ON CONFLICT (catalog_number) DO NOTHING;

UPDATE code_erreur SET documentation = documentation - 'source' - 'source_page'
WHERE documentation ?| ARRAY['source', 'source_page'];

COMMIT;

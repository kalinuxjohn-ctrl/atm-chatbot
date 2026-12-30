-- Annule 0037 : remet le manuel et la page des codes d'erreur, retire la photo des modèles.
BEGIN;

UPDATE code_erreur ce
SET documentation = ce.documentation || jsonb_strip_nulls(jsonb_build_object('source', s.source, 'source_page', s.source_page))
FROM code_erreur_source_0037 s
WHERE s.catalog_number = ce.catalog_number;

DROP TABLE IF EXISTS code_erreur_source_0037;
ALTER TABLE modele_appareil DROP COLUMN IF EXISTS image_id;

COMMIT;

-- Annule 0034 : index et colonne de recherche des écrans (l'extension pg_trgm reste).
BEGIN;
DROP INDEX IF EXISTS image_screen_text_search_trgm;
ALTER TABLE image DROP COLUMN IF EXISTS screen_text_search;
COMMIT;

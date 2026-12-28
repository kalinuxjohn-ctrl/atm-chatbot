-- ============================================================================
-- 0034 — Recherche des écrans par trigrammes (pg_trgm).
--
--   screen_text_search : texte de l'écran normalisé (majuscules, sans accents,
--                        lettres et chiffres) ; rempli par le backend
--                        (screen_image_service) quand le texte est lu ou corrigé.
--   Index GIN trigrammes : retrouve en base les écrans dont le texte ressemble
--   à celui lu sur la photo d'un technicien, même avec des fautes de lecture,
--   sans tout charger en mémoire. Claude vérifie ensuite les quelques
--   candidats trouvés.
-- ============================================================================
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE image ADD COLUMN IF NOT EXISTS screen_text_search TEXT;

CREATE INDEX IF NOT EXISTS image_screen_text_search_trgm
    ON image USING gin (screen_text_search gin_trgm_ops)
    WHERE screen_text_search IS NOT NULL;

COMMIT;

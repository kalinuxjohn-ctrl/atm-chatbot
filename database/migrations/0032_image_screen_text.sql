-- ============================================================================
-- 0032 — Texte lu sur les images de symptômes (écrans du GAB / du TPE).
--
--   image_kind  : 'screen' = photo d'un écran (le texte affiché compte),
--                 'photo'  = photo du matériel (aucun texte à lire),
--                 NULL     = pas encore analysée.
--   screen_text : texte affiché sur l'écran, lu par Claude puis corrigeable
--                 par l'admin. Quand un technicien envoie une photo d'écran
--                 dans le chat, le texte lu est comparé à celui-ci pour
--                 retrouver le symptôme.
-- ============================================================================
BEGIN;

ALTER TABLE image ADD COLUMN IF NOT EXISTS image_kind TEXT
    CHECK (image_kind IS NULL OR image_kind IN ('screen', 'photo'));
ALTER TABLE image ADD COLUMN IF NOT EXISTS screen_text TEXT
    CHECK (screen_text IS NULL OR char_length(screen_text) <= 2000);

COMMIT;

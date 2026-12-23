-- Annule 0032 : retire le texte lu sur les images de symptômes.
BEGIN;
ALTER TABLE image DROP COLUMN IF EXISTS screen_text;
ALTER TABLE image DROP COLUMN IF EXISTS image_kind;
COMMIT;

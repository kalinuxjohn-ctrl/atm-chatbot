-- Annule 0031_catalog_images.sql (les fichiers de db/images/ ne sont pas touchés).
BEGIN;
ALTER TABLE message_conversation DROP COLUMN IF EXISTS images;
ALTER TABLE proposition_solution DROP COLUMN IF EXISTS image_ids;
DROP TABLE IF EXISTS image_action;
DROP TABLE IF EXISTS image_symptome;
DROP TABLE IF EXISTS image;
DELETE FROM schema_migrations WHERE filename = '0031_catalog_images.sql';
COMMIT;

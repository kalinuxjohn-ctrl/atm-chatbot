-- ============================================================================
-- 0033 — Pièces et où les trouver, dans les propositions des techniciens.
--
--   parts : liste JSON des pièces citées par le technicien, comme dans le
--           contenu d'un ajout d'intervention :
--           [{"name": "...", "location": "...", "image_ids": [12, 13]}]
--           location = où se trouve la pièce dans l'appareil (et en stock si
--           utile) ; image_ids = photos qui montrent son emplacement.
--           Le chatbot les cite (avec les photos) quand il donne la procédure.
-- ============================================================================
BEGIN;

ALTER TABLE proposition_solution ADD COLUMN IF NOT EXISTS parts JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMIT;

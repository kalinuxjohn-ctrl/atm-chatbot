-- Annule 0033 : retire les pièces des propositions de solution.
BEGIN;
ALTER TABLE proposition_solution DROP COLUMN IF EXISTS parts;
COMMIT;

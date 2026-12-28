-- CMD-V4 : les messages contrôleur « burn » et « compare » s'affichent « bu » et « co »
-- sur l'afficheur à sept segments (et non B0/C0). Renomme les lignes déjà chargées
-- pour que scripts.load_error_codes accepte les JSON corrigés (67.json, 68.json).
BEGIN;

UPDATE code_erreur SET code = 'BU' WHERE catalog_number = 67 AND upper(code) = 'B0';
UPDATE code_erreur SET code = 'CO' WHERE catalog_number = 68 AND upper(code) = 'C0';

COMMIT;

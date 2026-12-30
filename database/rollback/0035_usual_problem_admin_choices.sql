-- Annule 0035 : les choix de l'administrateur sur les problèmes usuels fournis sont oubliés.
BEGIN;
DROP TABLE IF EXISTS panne_frequente_choix_admin;
COMMIT;

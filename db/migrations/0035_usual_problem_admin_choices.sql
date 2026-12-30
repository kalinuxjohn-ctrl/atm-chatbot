-- ============================================================================
-- 0035 — Les choix des administrateurs sur les problèmes usuels sont gardés.
--
--   Une ligne = un problème fourni par un fichier JSON (source_key) que
--   l'administrateur a modifié ou supprimé. Les chargeurs, relancés à chaque
--   démarrage, n'y touchent plus : le texte modifié reste, et un problème
--   supprimé ne revient pas.
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS panne_frequente_choix_admin (
    source_key TEXT PRIMARY KEY,
    decided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;

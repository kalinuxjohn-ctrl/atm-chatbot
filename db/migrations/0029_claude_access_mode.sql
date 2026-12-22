-- Mode d'accès à Claude choisi par un administrateur (Administration > Accès à Claude) :
--   'api'         : API Anthropic payante, clé CLAUDE_API_KEY ;
--   'claude_code' : abonnement Claude via Claude Code (jeton CLAUDE_CODE_OAUTH_TOKEN), sans clé API.
-- Une seule ligne (id = 1). Sans ligne, le backend applique CLAUDE_ACCESS_MODE du .env.
-- Retour arrière : db/rollback/0029_claude_access_mode.sql.
CREATE TABLE IF NOT EXISTS reglage_acces_claude (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    mode_acces TEXT NOT NULL CHECK (mode_acces IN ('api', 'claude_code')),
    modifie_le TIMESTAMPTZ NOT NULL DEFAULT now(),
    modifie_par TEXT
);

-- ============================================================================
-- 0031 — Images des symptômes et des solutions du catalogue.
--
-- Fichiers : dossier db/images/ (monté dans le backend), nommés par leur
-- empreinte SHA-256. Ici : une ligne par fichier, puis ses rattachements.
--   - image             : le fichier, sa légende, qui l'a envoyé, son état ;
--   - image_symptome    : image d'un symptôme du catalogue ;
--   - image_action      : image d'une solution (action) du catalogue.
-- Une image « pending » vient d'être envoyée (demande d'un technicien,
-- formulaire admin pas encore enregistré) : elle n'est montrée dans le
-- diagnostic qu'une fois « published », c'est-à-dire rattachée au catalogue.
--
-- Les sources durables restent des fichiers, comme les solutions :
-- db/actions/N.json liste les images de chaque solution et
-- db/images/symptomes.json celles des symptômes (rechargés par init-db).
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS image (
    image_id                  SERIAL PRIMARY KEY,
    file_name                 TEXT NOT NULL UNIQUE,
    content_type              TEXT NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
    byte_size                 INTEGER NOT NULL CHECK (byte_size > 0),
    caption                   TEXT CHECK (caption IS NULL OR char_length(caption) <= 300),
    status                    TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published')),
    uploaded_by_technician_id INTEGER REFERENCES technicien(technician_id) ON DELETE SET NULL,
    uploaded_by_admin         TEXT,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS image_symptome (
    image_id      INTEGER NOT NULL REFERENCES image(image_id) ON DELETE CASCADE,
    symptom_id    INTEGER NOT NULL REFERENCES symptome(symptom_id) ON DELETE CASCADE,
    display_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (image_id, symptom_id)
);
CREATE INDEX IF NOT EXISTS idx_image_symptome_symptom ON image_symptome(symptom_id);

CREATE TABLE IF NOT EXISTS image_action (
    image_id      INTEGER NOT NULL REFERENCES image(image_id) ON DELETE CASCADE,
    action_id     INTEGER NOT NULL REFERENCES action(action_id) ON DELETE CASCADE,
    display_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (image_id, action_id)
);
CREATE INDEX IF NOT EXISTS idx_image_action_action ON image_action(action_id);

-- Photos jointes par le technicien à sa proposition de solution : rattachées
-- à la solution du catalogue quand l'admin approuve, supprimées s'il rejette.
ALTER TABLE proposition_solution ADD COLUMN IF NOT EXISTS image_ids INTEGER[] NOT NULL DEFAULT '{}';

-- Images montrées avec une réponse du chatbot : réaffichées en rouvrant la conversation.
ALTER TABLE message_conversation ADD COLUMN IF NOT EXISTS images JSONB;

COMMIT;

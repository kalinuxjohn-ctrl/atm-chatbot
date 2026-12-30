-- ============================================================================
-- 0036 - Messagerie : répondre, transférer, réagir, supprimer, coches et présence.
--
--   reply_to_message_id        message cité par une réponse (même conversation) ;
--   is_forwarded               message transféré depuis une autre conversation ;
--   deleted_at                 supprimé pour tous : le texte et le fichier sont
--                              vraiment effacés, il reste « Message supprimé » ;
--   messages_masques           supprimé « pour moi » : l'autre le voit toujours ;
--   reactions_message          une réaction par personne et par message ;
--   last_delivered_message_id  dernier message arrivé chez la personne (2 coches) ;
--   comptes.last_seen_at       dernière présence (« vu à 14:05 »).
-- ============================================================================
BEGIN;

ALTER TABLE main_app.messages
    ADD COLUMN IF NOT EXISTS reply_to_message_id BIGINT REFERENCES main_app.messages(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS is_forwarded BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE main_app.messages DROP CONSTRAINT IF EXISTS messages_text_is_not_empty;
ALTER TABLE main_app.messages ADD CONSTRAINT messages_text_is_not_empty
    CHECK (kind <> 'text' OR char_length(text_content) > 0 OR deleted_at IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_main_app_messages_reply_to
    ON main_app.messages(reply_to_message_id) WHERE reply_to_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS main_app.messages_masques (
    message_id     BIGINT NOT NULL REFERENCES main_app.messages(id) ON DELETE CASCADE,
    technician_id  INTEGER NOT NULL REFERENCES public.technicien(technician_id) ON DELETE CASCADE,
    hidden_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, technician_id)
);

CREATE TABLE IF NOT EXISTS main_app.reactions_message (
    message_id     BIGINT NOT NULL REFERENCES main_app.messages(id) ON DELETE CASCADE,
    technician_id  INTEGER NOT NULL REFERENCES public.technicien(technician_id) ON DELETE CASCADE,
    emoji          TEXT NOT NULL CHECK (char_length(emoji) BETWEEN 1 AND 8),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, technician_id)
);

ALTER TABLE main_app.participants_conversation
    ADD COLUMN IF NOT EXISTS last_delivered_message_id BIGINT NOT NULL DEFAULT 0;
-- Ce qui est déjà lu est forcément arrivé.
UPDATE main_app.participants_conversation
   SET last_delivered_message_id = last_read_message_id
 WHERE last_delivered_message_id < last_read_message_id;

ALTER TABLE main_app.comptes ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON main_app.messages_masques, main_app.reactions_message
    TO main_app_user;

COMMIT;

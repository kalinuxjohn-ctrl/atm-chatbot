-- Retour en arrière de 0036. Les messages supprimés pour tous n'ont plus de
-- contenu : ils sont retirés pour que l'ancienne contrainte soit respectée.
BEGIN;
DELETE FROM main_app.messages WHERE deleted_at IS NOT NULL;
DROP TABLE IF EXISTS main_app.reactions_message;
DROP TABLE IF EXISTS main_app.messages_masques;
ALTER TABLE main_app.messages DROP CONSTRAINT IF EXISTS messages_text_is_not_empty;
ALTER TABLE main_app.messages
    DROP COLUMN IF EXISTS reply_to_message_id, DROP COLUMN IF EXISTS is_forwarded, DROP COLUMN IF EXISTS deleted_at;
ALTER TABLE main_app.messages ADD CONSTRAINT messages_text_is_not_empty
    CHECK (kind <> 'text' OR char_length(text_content) > 0);
ALTER TABLE main_app.participants_conversation DROP COLUMN IF EXISTS last_delivered_message_id;
ALTER TABLE main_app.comptes DROP COLUMN IF EXISTS last_seen_at;
COMMIT;

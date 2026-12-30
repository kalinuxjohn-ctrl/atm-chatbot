/**
 * Accès SQL aux messages, à leurs pièces jointes et à leurs réactions.
 *
 * Dans toutes les lectures, $1 est le technicien qui lit : les messages qu'il
 * a supprimés « pour lui » n'y apparaissent jamais.
 */

import { queryDatabase } from "../../core/main_app/database.js";

const REPLY_PREVIEW_LENGTH = 160;

const MESSAGE_COLUMNS = `
  messages.id, messages.conversation_id, messages.sender_technician_id, messages.kind,
  messages.text_content, messages.created_at, messages.is_forwarded, messages.deleted_at,
  sender_accounts.username AS sender_username,
  attachments.id AS attachment_id, attachments.media_type AS attachment_media_type,
  attachments.byte_size AS attachment_byte_size,
  replied_messages.id AS replied_id, replied_messages.kind AS replied_kind,
  replied_messages.text_content AS replied_text, replied_messages.deleted_at AS replied_deleted_at,
  replied_messages.sender_technician_id AS replied_sender_id, replied_accounts.username AS replied_username,
  replied_attachments.id AS replied_attachment_id,
  (SELECT json_agg(json_build_object('emoji', reactions.emoji, 'technicianId', reactions.technician_id)
                   ORDER BY reactions.created_at)
     FROM main_app.reactions_message AS reactions WHERE reactions.message_id = messages.id) AS reactions`;

const MESSAGE_SOURCE = `
  main_app.messages AS messages
  LEFT JOIN main_app.comptes AS sender_accounts ON sender_accounts.technician_id = messages.sender_technician_id
  LEFT JOIN main_app.pieces_jointes_message AS attachments ON attachments.message_id = messages.id
  LEFT JOIN main_app.messages AS replied_messages ON replied_messages.id = messages.reply_to_message_id
  LEFT JOIN main_app.comptes AS replied_accounts ON replied_accounts.technician_id = replied_messages.sender_technician_id
  LEFT JOIN main_app.pieces_jointes_message AS replied_attachments ON replied_attachments.message_id = replied_messages.id`;

const VISIBLE_TO_READER = `NOT EXISTS (
  SELECT 1 FROM main_app.messages_masques AS hidden_messages
   WHERE hidden_messages.message_id = messages.id AND hidden_messages.technician_id = $1)`;

// Recherche sans tenir compte des majuscules ni des accents (la requête reçoit le texte déjà simplifié).
const SEARCHABLE_TEXT = "translate(lower(messages.text_content), 'àâäáãéèêëíìîïóòôöõúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn')";

const attachmentUrl = (attachmentId) => `/api/messaging/attachments/${attachmentId}`;

function groupReactions(reactions, readerTechnicianId) {
  const reactionsByEmoji = new Map();
  for (const { emoji, technicianId } of reactions ?? []) {
    const reaction = reactionsByEmoji.get(emoji) ?? { emoji, count: 0, isOwn: false };
    reaction.count += 1;
    reaction.isOwn ||= technicianId === readerTechnicianId;
    reactionsByEmoji.set(emoji, reaction);
  }
  return [...reactionsByEmoji.values()];
}

function toMessage(messageRow, readerTechnicianId) {
  return {
    id: messageRow.id,
    conversationId: messageRow.conversation_id,
    kind: messageRow.kind,
    text: messageRow.text_content,
    sender: { technicianId: messageRow.sender_technician_id, username: messageRow.sender_username },
    // Calculé par le serveur : la page n'a pas besoin de connaître l'identité de l'utilisateur.
    isOwnMessage: messageRow.sender_technician_id === readerTechnicianId,
    createdAt: messageRow.created_at,
    isForwarded: messageRow.is_forwarded,
    isDeleted: messageRow.deleted_at !== null,
    attachment: messageRow.attachment_id
      ? {
          id: messageRow.attachment_id,
          mediaType: messageRow.attachment_media_type,
          byteSize: messageRow.attachment_byte_size,
          url: attachmentUrl(messageRow.attachment_id),
        }
      : null,
    replyTo: messageRow.replied_id
      ? {
          id: messageRow.replied_id,
          kind: messageRow.replied_kind,
          textPreview: [...messageRow.replied_text].slice(0, REPLY_PREVIEW_LENGTH).join(""),
          username: messageRow.replied_username,
          isOwnMessage: messageRow.replied_sender_id === readerTechnicianId,
          isDeleted: messageRow.replied_deleted_at !== null,
          imageUrl: messageRow.replied_kind === "image" && messageRow.replied_attachment_id
            ? attachmentUrl(messageRow.replied_attachment_id)
            : null,
        }
      : null,
    reactions: groupReactions(messageRow.reactions, readerTechnicianId),
  };
}

/**
 * Une page de messages, du plus ancien au plus récent : les `limit` plus récents,
 * avant `beforeMessageId` s'il est donné et à partir de `fromMessageId` s'il est donné.
 */
export async function findLatestMessages(conversationId, readerTechnicianId, limit, { beforeMessageId = null, fromMessageId = null } = {}) {
  const messageRows = await queryDatabase(
    `SELECT * FROM (
        SELECT ${MESSAGE_COLUMNS} FROM ${MESSAGE_SOURCE}
         WHERE messages.conversation_id = $2 AND ${VISIBLE_TO_READER}
           AND ($4::bigint IS NULL OR messages.id < $4)
           AND ($5::bigint IS NULL OR messages.id >= $5)
         ORDER BY messages.id DESC
         LIMIT $3) AS latest_messages
      ORDER BY id`,
    [readerTechnicianId, conversationId, limit, beforeMessageId, fromMessageId],
  );
  return messageRows.map((messageRow) => toMessage(messageRow, readerTechnicianId));
}

/** Reste-t-il des messages plus anciens (bouton « Voir les messages précédents ») ? */
export async function hasMessagesBefore(conversationId, readerTechnicianId, messageId) {
  const rows = await queryDatabase(
    `SELECT 1 FROM main_app.messages AS messages
      WHERE messages.conversation_id = $2 AND messages.id < $3 AND ${VISIBLE_TO_READER} LIMIT 1`,
    [readerTechnicianId, conversationId, messageId],
  );
  return rows.length > 0;
}

/** Messages arrivés après `afterMessageId` (polling), du plus ancien au plus récent. */
export async function findMessagesAfter(conversationId, readerTechnicianId, afterMessageId, limit) {
  const messageRows = await queryDatabase(
    `SELECT ${MESSAGE_COLUMNS} FROM ${MESSAGE_SOURCE}
      WHERE messages.conversation_id = $2 AND messages.id > $3 AND ${VISIBLE_TO_READER}
      ORDER BY messages.id
      LIMIT $4`,
    [readerTechnicianId, conversationId, afterMessageId, limit],
  );
  return messageRows.map((messageRow) => toMessage(messageRow, readerTechnicianId));
}

/** Un message, seulement si le lecteur participe à sa conversation et ne l'a pas masqué. */
export async function findMessageForParticipant(messageId, readerTechnicianId) {
  const [messageRow] = await queryDatabase(
    `SELECT ${MESSAGE_COLUMNS} FROM ${MESSAGE_SOURCE}
      WHERE messages.id = $2 AND ${VISIBLE_TO_READER}
        AND EXISTS (SELECT 1 FROM main_app.participants_conversation AS participation
                     WHERE participation.conversation_id = messages.conversation_id AND participation.technician_id = $1)`,
    [readerTechnicianId, messageId],
  );
  return messageRow ? toMessage(messageRow, readerTechnicianId) : null;
}

export async function messageBelongsToConversation(messageId, conversationId) {
  const rows = await queryDatabase("SELECT 1 FROM main_app.messages WHERE id = $1 AND conversation_id = $2", [messageId, conversationId]);
  return rows.length > 0;
}

/** Messages contenant le texte cherché, les plus récents d'abord, dans une conversation ou dans toutes celles du lecteur. */
export async function searchMessages(readerTechnicianId, simplifiedSearchText, limit, conversationId = null) {
  const messageRows = await queryDatabase(
    `SELECT ${MESSAGE_COLUMNS}, other_accounts.username AS other_username
       FROM ${MESSAGE_SOURCE}
       JOIN main_app.participants_conversation AS own_participation
         ON own_participation.conversation_id = messages.conversation_id AND own_participation.technician_id = $1
       LEFT JOIN main_app.participants_conversation AS other_participation
         ON other_participation.conversation_id = messages.conversation_id AND other_participation.technician_id <> $1
       LEFT JOIN main_app.comptes AS other_accounts ON other_accounts.technician_id = other_participation.technician_id
      WHERE messages.deleted_at IS NULL AND ${VISIBLE_TO_READER}
        AND ($3::bigint IS NULL OR messages.conversation_id = $3)
        AND ${SEARCHABLE_TEXT} LIKE '%' || $2 || '%'
      ORDER BY messages.id DESC
      LIMIT $4`,
    // % et _ échappés : cherchés tels quels.
    [readerTechnicianId, simplifiedSearchText.replace(/[\\%_]/g, (character) => `\\${character}`), conversationId, limit],
  );
  return messageRows.map((messageRow) => ({
    ...toMessage(messageRow, readerTechnicianId),
    otherUsername: messageRow.other_username,
  }));
}

/** Photos ou messages vocaux d'une conversation, les plus récents d'abord. */
export async function findMediaMessages(conversationId, readerTechnicianId, kind, limit, beforeMessageId = null) {
  const messageRows = await queryDatabase(
    `SELECT ${MESSAGE_COLUMNS} FROM ${MESSAGE_SOURCE}
      WHERE messages.conversation_id = $2 AND messages.kind = $3 AND messages.deleted_at IS NULL AND ${VISIBLE_TO_READER}
        AND ($5::bigint IS NULL OR messages.id < $5)
      ORDER BY messages.id DESC
      LIMIT $4`,
    [readerTechnicianId, conversationId, kind, limit, beforeMessageId],
  );
  return messageRows.map((messageRow) => toMessage(messageRow, readerTechnicianId));
}

export async function insertMessage(
  { conversationId, senderTechnicianId, kind, textContent, replyToMessageId = null, isForwarded = false },
  databaseClient,
) {
  const [createdRow] = await queryDatabase(
    `INSERT INTO main_app.messages (conversation_id, sender_technician_id, kind, text_content, reply_to_message_id, is_forwarded)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [conversationId, senderTechnicianId, kind, textContent, replyToMessageId, isForwarded],
    databaseClient,
  );
  return createdRow.id;
}

export async function insertMessageAttachment({ messageId, storageFileName, mediaType, byteSize }, databaseClient) {
  await queryDatabase(
    `INSERT INTO main_app.pieces_jointes_message (message_id, storage_file_name, media_type, byte_size)
     VALUES ($1, $2, $3, $4)`,
    [messageId, storageFileName, mediaType, byteSize],
    databaseClient,
  );
}

/**
 * Supprime un message pour tous : son texte, ses réactions et sa pièce jointe
 * sont effacés. Renvoie { deleted, storageFileName } ; seul l'auteur peut le faire.
 */
export async function eraseMessage(messageId, senderTechnicianId, databaseClient) {
  const erasedRows = await queryDatabase(
    `UPDATE main_app.messages SET deleted_at = now(), text_content = ''
      WHERE id = $1 AND sender_technician_id = $2 AND deleted_at IS NULL RETURNING id`,
    [messageId, senderTechnicianId],
    databaseClient,
  );
  if (erasedRows.length === 0) {
    return { deleted: false, storageFileName: null };
  }
  await queryDatabase("DELETE FROM main_app.reactions_message WHERE message_id = $1", [messageId], databaseClient);
  const [attachmentRow] = await queryDatabase(
    "DELETE FROM main_app.pieces_jointes_message WHERE message_id = $1 RETURNING storage_file_name",
    [messageId],
    databaseClient,
  );
  return { deleted: true, storageFileName: attachmentRow?.storage_file_name ?? null };
}

export async function hideMessageForTechnician(messageId, technicianId) {
  await queryDatabase(
    "INSERT INTO main_app.messages_masques (message_id, technician_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [messageId, technicianId],
  );
}

/** Une seule réaction par personne : la nouvelle remplace l'ancienne ; null la retire. */
export async function saveReaction(messageId, technicianId, emoji) {
  if (emoji === null) {
    await queryDatabase("DELETE FROM main_app.reactions_message WHERE message_id = $1 AND technician_id = $2", [messageId, technicianId]);
    return;
  }
  await queryDatabase(
    `INSERT INTO main_app.reactions_message (message_id, technician_id, emoji) VALUES ($1, $2, $3)
     ON CONFLICT (message_id, technician_id) DO UPDATE SET emoji = EXCLUDED.emoji, created_at = now()`,
    [messageId, technicianId, emoji],
  );
}

/** La pièce jointe et sa conversation : la conversation sert à vérifier que le demandeur y participe. */
export async function findAttachmentWithConversation(attachmentId) {
  const [attachmentRow] = await queryDatabase(
    `SELECT attachments.storage_file_name, attachments.media_type, attachments.byte_size, messages.conversation_id
       FROM main_app.pieces_jointes_message AS attachments
       JOIN main_app.messages AS messages ON messages.id = attachments.message_id
      WHERE attachments.id = $1`,
    [attachmentId],
  );
  return attachmentRow
    ? {
        storageFileName: attachmentRow.storage_file_name,
        mediaType: attachmentRow.media_type,
        byteSize: attachmentRow.byte_size,
        conversationId: attachmentRow.conversation_id,
      }
    : null;
}

/** Noms de fichiers connus en base (job de nettoyage des fichiers orphelins). */
export async function findKnownStorageFileNames(storageFileNames) {
  const knownRows = await queryDatabase(
    "SELECT storage_file_name FROM main_app.pieces_jointes_message WHERE storage_file_name = ANY($1::text[])",
    [storageFileNames],
  );
  return new Set(knownRows.map((knownRow) => knownRow.storage_file_name));
}

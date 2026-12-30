/**
 * Accès SQL aux conversations et à leurs participants.
 * Le nom affiché d'un participant est son nom d'utilisateur (main_app.comptes).
 */

import { queryDatabase } from "../../core/main_app/database.js";

/** Clé unique d'une conversation directe : le même couple donne toujours la même clé. */
export function buildDirectParticipantsKey(firstTechnicianId, secondTechnicianId) {
  const [smallerId, largerId] = [firstTechnicianId, secondTechnicianId].sort((left, right) => left - right);
  return `${smallerId}:${largerId}`;
}

export async function isParticipantOfConversation(conversationId, technicianId) {
  const rows = await queryDatabase(
    "SELECT 1 FROM main_app.participants_conversation WHERE conversation_id = $1 AND technician_id = $2",
    [conversationId, technicianId],
  );
  return rows.length > 0;
}

/** Participants d'une conversation : destinataires des événements en direct. */
export async function findParticipantTechnicianIds(conversationId) {
  const rows = await queryDatabase(
    "SELECT technician_id FROM main_app.participants_conversation WHERE conversation_id = $1",
    [conversationId],
  );
  return rows.map((row) => Number(row.technician_id));
}

export async function findDirectConversationIdByKey(directParticipantsKey) {
  const [conversationRow] = await queryDatabase("SELECT id FROM main_app.conversations WHERE direct_participants_key = $1", [
    directParticipantsKey,
  ]);
  return conversationRow?.id ?? null;
}

/**
 * Crée la conversation directe et ses deux participants. ON CONFLICT : si
 * les deux personnes l'ouvrent au même moment, la seconde récupère la première.
 */
export async function insertDirectConversation(directParticipantsKey, participantTechnicianIds, databaseClient) {
  const [createdRow] = await queryDatabase(
    `INSERT INTO main_app.conversations (kind, direct_participants_key)
     VALUES ('direct', $1)
     ON CONFLICT (direct_participants_key) DO NOTHING
     RETURNING id`,
    [directParticipantsKey],
    databaseClient,
  );
  if (!createdRow) {
    return null;
  }
  await queryDatabase(
    `INSERT INTO main_app.participants_conversation (conversation_id, technician_id)
     SELECT $1, unnest($2::int[])`,
    [createdRow.id, participantTechnicianIds],
    databaseClient,
  );
  return createdRow.id;
}

/**
 * Conversations d'un technicien, la plus récente d'abord, avec l'autre
 * participant, un aperçu du dernier message et le nombre de messages non lus.
 */
export async function findConversationsByTechnicianId(technicianId) {
  const conversationRows = await queryDatabase(
    `SELECT conversations.id, conversations.kind, conversations.last_message_at, conversations.created_at,
            other_accounts.technician_id AS other_technician_id, other_accounts.username AS other_username,
            last_messages.kind AS last_message_kind, last_messages.text_content AS last_message_text,
            last_messages.sender_technician_id AS last_message_sender_id, last_messages.id AS last_message_id,
            last_messages.deleted_at AS last_message_deleted_at,
            other_participation.last_read_message_id AS other_last_read_id,
            other_participation.last_delivered_message_id AS other_last_delivered_id,
            (SELECT count(*)::int FROM main_app.messages AS unread_messages
              WHERE unread_messages.conversation_id = conversations.id
                AND unread_messages.id > own_participation.last_read_message_id
                AND unread_messages.sender_technician_id <> $1 AND unread_messages.deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM main_app.messages_masques AS hidden_messages
                                 WHERE hidden_messages.message_id = unread_messages.id AND hidden_messages.technician_id = $1)
            ) AS unread_message_count
       FROM main_app.participants_conversation AS own_participation
       JOIN main_app.conversations AS conversations ON conversations.id = own_participation.conversation_id
       LEFT JOIN main_app.participants_conversation AS other_participation
              ON other_participation.conversation_id = conversations.id AND other_participation.technician_id <> $1
       LEFT JOIN main_app.comptes AS other_accounts ON other_accounts.technician_id = other_participation.technician_id
       LEFT JOIN LATERAL (
            SELECT id, kind, text_content, sender_technician_id, deleted_at FROM main_app.messages
             WHERE messages.conversation_id = conversations.id
               AND NOT EXISTS (SELECT 1 FROM main_app.messages_masques AS hidden_messages
                                WHERE hidden_messages.message_id = messages.id AND hidden_messages.technician_id = $1)
             ORDER BY id DESC LIMIT 1) AS last_messages ON TRUE
      WHERE own_participation.technician_id = $1
      ORDER BY COALESCE(conversations.last_message_at, conversations.created_at) DESC
      LIMIT 200`,
    [technicianId],
  );
  return conversationRows.map((conversationRow) => ({
    id: conversationRow.id,
    kind: conversationRow.kind,
    otherParticipant: conversationRow.other_technician_id
      ? { technicianId: conversationRow.other_technician_id, username: conversationRow.other_username }
      : null,
    lastMessage: conversationRow.last_message_kind
      ? {
          kind: conversationRow.last_message_kind,
          // Aperçu en texte brut, tronqué : affiché avec textContent comme le reste.
          textPreview: [...conversationRow.last_message_text].slice(0, 80).join(""),
          isOwnMessage: conversationRow.last_message_sender_id === technicianId,
          isDeleted: conversationRow.last_message_deleted_at !== null,
          // Coches, comme dans le fil : envoyé, reçu, lu.
          deliveryStatus: conversationRow.last_message_id <= conversationRow.other_last_read_id
            ? "read"
            : conversationRow.last_message_id <= conversationRow.other_last_delivered_id ? "delivered" : "sent",
        }
      : null,
    lastMessageAt: conversationRow.last_message_at,
    unreadMessageCount: conversationRow.unread_message_count,
  }));
}

export async function touchConversationLastMessageAt(conversationId, databaseClient) {
  await queryDatabase("UPDATE main_app.conversations SET last_message_at = now() WHERE id = $1", [conversationId], databaseClient);
}

/** Le compteur ne recule jamais : un vieil accusé de lecture n'efface pas un plus récent. */
export async function updateLastReadMessageId(conversationId, technicianId, lastReadMessageId) {
  const rows = await queryDatabase(
    `UPDATE main_app.participants_conversation
        SET last_read_message_id = GREATEST(last_read_message_id, $3)
      WHERE conversation_id = $1 AND technician_id = $2
        AND EXISTS (SELECT 1 FROM main_app.messages WHERE id = $3 AND conversation_id = $1)
      RETURNING conversation_id`,
    [conversationId, technicianId, lastReadMessageId],
  );
  return rows.length > 0;
}

/** État léger, sans contenu de message ni limite de conversations, réservé au participant. */
export async function findNotificationState(technicianId) {
  const rows = await queryDatabase(
    `SELECT participation.conversation_id,
            count(messages.id) FILTER (
              WHERE messages.id > participation.last_read_message_id AND messages.deleted_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM main_app.messages_masques AS hidden_messages
                                 WHERE hidden_messages.message_id = messages.id AND hidden_messages.technician_id = $1)
            )::int AS unread_count,
            COALESCE(max(messages.id), 0) AS latest_incoming_message_id
       FROM main_app.participants_conversation AS participation
       LEFT JOIN main_app.messages AS messages
         ON messages.conversation_id = participation.conversation_id AND messages.sender_technician_id <> $1
      WHERE participation.technician_id = $1
      GROUP BY participation.conversation_id, participation.last_read_message_id`,
    [technicianId],
  );
  return rows.map((row) => ({
    conversationId: row.conversation_id,
    unreadCount: row.unread_count,
    latestIncomingMessageId: row.latest_incoming_message_id,
  }));
}

/**
 * Tout ce qui a été envoyé au technicien est arrivé chez lui (une de ses pages vient de
 * demander ses nouveautés). Renvoie les conversations où cela change quelque chose.
 */
export async function markIncomingMessagesDelivered(technicianId) {
  const rows = await queryDatabase(
    `UPDATE main_app.participants_conversation AS participation
        SET last_delivered_message_id = incoming.latest_id
       FROM (SELECT messages.conversation_id, max(messages.id) AS latest_id
               FROM main_app.messages AS messages
               JOIN main_app.participants_conversation AS own
                 ON own.conversation_id = messages.conversation_id AND own.technician_id = $1
              WHERE messages.sender_technician_id <> $1 AND messages.id > own.last_delivered_message_id
              GROUP BY messages.conversation_id) AS incoming
      WHERE participation.conversation_id = incoming.conversation_id AND participation.technician_id = $1
        AND participation.last_delivered_message_id < incoming.latest_id
      RETURNING participation.conversation_id`,
    [technicianId],
  );
  return rows.map((row) => row.conversation_id);
}

/** L'autre participant d'une conversation directe : nom, coches et dernière présence. */
export async function findPeer(conversationId, technicianId) {
  const [row] = await queryDatabase(
    `SELECT participation.technician_id, accounts.username, accounts.last_seen_at,
            participation.last_read_message_id, participation.last_delivered_message_id
       FROM main_app.participants_conversation AS participation
       LEFT JOIN main_app.comptes AS accounts ON accounts.technician_id = participation.technician_id
      WHERE participation.conversation_id = $1 AND participation.technician_id <> $2
      LIMIT 1`,
    [conversationId, technicianId],
  );
  return row
    ? {
        technicianId: row.technician_id,
        username: row.username,
        lastSeenAt: row.last_seen_at,
        lastReadMessageId: row.last_read_message_id,
        lastDeliveredMessageId: Math.max(row.last_delivered_message_id, row.last_read_message_id),
      }
    : null;
}

/** Collègues qui ont une conversation avec ce technicien : à prévenir quand il arrive ou s'en va. */
export async function findConversationPeers(technicianId) {
  const rows = await queryDatabase(
    `SELECT others.conversation_id, others.technician_id
       FROM main_app.participants_conversation AS own
       JOIN main_app.participants_conversation AS others
         ON others.conversation_id = own.conversation_id AND others.technician_id <> $1
      WHERE own.technician_id = $1`,
    [technicianId],
  );
  return rows.map((row) => ({ conversationId: row.conversation_id, technicianId: row.technician_id }));
}

export async function updateLastSeen(technicianId) {
  await queryDatabase("UPDATE main_app.comptes SET last_seen_at = now() WHERE technician_id = $1", [technicianId]);
}

/** Comptes actifs auxquels on peut écrire (recherche par nom), sauf soi-même. */
export async function findMessagingContacts(technicianId, searchText) {
  const contactRows = await queryDatabase(
    `SELECT technician_id, username FROM main_app.comptes
      WHERE is_active AND technician_id <> $1
        AND ($2 = '' OR username ILIKE '%' || $3 || '%')
      ORDER BY username
      LIMIT 50`,
    // $3 : le texte cherché avec % et _ échappés, pour qu'ils soient pris littéralement.
    [technicianId, searchText, searchText.replace(/[\\%_]/g, (character) => `\\${character}`)],
  );
  return contactRows.map((contactRow) => ({ technicianId: contactRow.technician_id, username: contactRow.username }));
}

export async function activeAccountExists(technicianId) {
  const rows = await queryDatabase("SELECT 1 FROM main_app.comptes WHERE technician_id = $1 AND is_active", [technicianId]);
  return rows.length > 0;
}

/**
 * Règles de la messagerie.
 *
 * Flux classique : la page envoie le message au backend (POST), qui le
 * valide, l'enregistre, et le destinataire le récupère en interrogeant le
 * backend (polling). Aucun service tiers, aucune clé côté navigateur.
 *
 * Règle de sécurité appliquée PARTOUT : l'utilisateur doit participer à la
 * conversation. Sinon on répond « introuvable » (404), sans confirmer
 * qu'une conversation existe avec cet identifiant.
 */

import { runInTransaction } from "../../core/main_app/database.js";
import { AccessDeniedError, InvalidReferenceError, ReferenceNotFoundError, StateConflictError } from "../../core/main_app/errors.js";
import { trace } from "../../core/main_app/tracing.js";
import {
  activeAccountExists,
  buildDirectParticipantsKey,
  findConversationsByTechnicianId,
  findDirectConversationIdByKey,
  findMessagingContacts,
  findNotificationState,
  findPeer,
  insertDirectConversation,
  isParticipantOfConversation,
  markIncomingMessagesDelivered,
  touchConversationLastMessageAt,
  updateLastReadMessageId,
} from "../../models/messaging/conversationModel.js";
import {
  eraseMessage,
  findAttachmentWithConversation,
  findLatestMessages,
  findMediaMessages,
  findMessageForParticipant,
  findMessagesAfter,
  hasMessagesBefore,
  hideMessageForTechnician,
  insertMessage,
  insertMessageAttachment,
  messageBelongsToConversation,
  saveReaction,
  searchMessages,
} from "../../models/messaging/messageModel.js";
import {
  MAXIMUM_MESSAGES_PER_JUMP,
  MEDIA_PER_PAGE,
  MESSAGES_PER_PAGE,
  SEARCH_RESULTS_LIMIT,
} from "../../schemas/messaging/messagingSchemas.js";
import { copyAttachmentFile, deleteAttachmentFile, resolveStoredFilePath, writeAttachmentFile } from "./attachmentStorageService.js";
import { prepareAttachmentForStorage } from "./attachmentValidationService.js";
import { isTechnicianOnline, publishConversationEvent } from "./messagingEventHub.js";

export async function ensureUserParticipatesInConversation(user, conversationId) {
  if (!(await isParticipantOfConversation(conversationId, user.technicianId))) {
    throw new ReferenceNotFoundError("Conversation introuvable.");
  }
}

export async function listContacts(user, searchText) {
  return findMessagingContacts(user.technicianId, searchText);
}

export async function listConversationsOfUser(user) {
  const conversations = await findConversationsByTechnicianId(user.technicianId);
  return conversations.map((conversation) => ({
    ...conversation,
    otherParticipant: conversation.otherParticipant && {
      ...conversation.otherParticipant,
      isOnline: isTechnicianOnline(conversation.otherParticipant.technicianId),
    },
  }));
}

export async function getNotificationState(user) {
  // La page de cette personne demande ses nouveautés : les messages sont donc arrivés chez elle.
  for (const conversationId of await markIncomingMessagesDelivered(user.technicianId)) {
    publishConversationEvent(conversationId, "delivered", {}, { except: user.technicianId });
  }
  return findNotificationState(user.technicianId);
}

/** Ouvre (ou retrouve) la conversation directe avec un autre technicien qui a un compte actif. */
export async function openDirectConversation(user, participantTechnicianId) {
  if (participantTechnicianId === user.technicianId) {
    throw new InvalidReferenceError("Impossible d'ouvrir une conversation avec soi-même.");
  }
  if (!(await activeAccountExists(participantTechnicianId))) {
    throw new ReferenceNotFoundError("Destinataire introuvable.");
  }
  const directParticipantsKey = buildDirectParticipantsKey(user.technicianId, participantTechnicianId);
  const existingConversationId = await findDirectConversationIdByKey(directParticipantsKey);
  if (existingConversationId) {
    return { conversationId: existingConversationId, created: false };
  }
  const createdConversationId = await runInTransaction((databaseClient) =>
    insertDirectConversation(directParticipantsKey, [user.technicianId, participantTechnicianId], databaseClient),
  );
  // null : l'autre personne l'a créée au même instant ; on reprend la sienne.
  const conversationId = createdConversationId ?? (await findDirectConversationIdByKey(directParticipantsKey));
  trace("MESSAGING", "Conversation directe ouverte", { conversationId, created: createdConversationId !== null });
  return { conversationId, created: createdConversationId !== null };
}

/**
 * Sans rien : les derniers messages. `after` : seulement les nouveaux (polling).
 * `before` : la page précédente, ou tout jusqu'au message `from`.
 * `peer` : l'autre personne (en ligne, vu à, dernier message reçu et lu).
 */
export async function readMessages(user, conversationId, { after, before, from } = {}) {
  await ensureUserParticipatesInConversation(user, conversationId);
  const messages = after === undefined
    ? await findLatestMessages(
        conversationId,
        user.technicianId,
        before && from ? MAXIMUM_MESSAGES_PER_JUMP : MESSAGES_PER_PAGE,
        { beforeMessageId: before ?? null, fromMessageId: from ?? null },
      )
    : await findMessagesAfter(conversationId, user.technicianId, after, MESSAGES_PER_PAGE * 2);
  const peer = await findPeer(conversationId, user.technicianId);
  return {
    messages,
    hasOlder: after === undefined && messages.length > 0
      && (await hasMessagesBefore(conversationId, user.technicianId, messages[0].id)),
    peer: peer && { ...peer, isOnline: isTechnicianOnline(peer.technicianId) },
  };
}

export async function readMessage(user, messageId) {
  const message = await findMessageForParticipant(messageId, user.technicianId);
  if (!message) {
    throw new ReferenceNotFoundError("Message introuvable.");
  }
  return message;
}

/** Recherche sans accents ni majuscules, dans une conversation ou dans toutes celles de l'utilisateur. */
export async function findMessagesMatching(user, searchText, conversationId) {
  if (conversationId !== undefined) {
    await ensureUserParticipatesInConversation(user, conversationId);
  }
  const simplifiedSearchText = searchText.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return searchMessages(user.technicianId, simplifiedSearchText, SEARCH_RESULTS_LIMIT, conversationId ?? null);
}

export async function listMedia(user, conversationId, kind, beforeMessageId) {
  await ensureUserParticipatesInConversation(user, conversationId);
  const messages = await findMediaMessages(conversationId, user.technicianId, kind, MEDIA_PER_PAGE + 1, beforeMessageId ?? null);
  return { messages: messages.slice(0, MEDIA_PER_PAGE), hasOlder: messages.length > MEDIA_PER_PAGE };
}

/** Le message cité doit être dans la même conversation : on ne cite pas un échange auquel l'autre n'a pas accès. */
async function ensureReplyIsPossible(conversationId, replyToMessageId) {
  if (replyToMessageId && !(await messageBelongsToConversation(replyToMessageId, conversationId))) {
    throw new InvalidReferenceError("Le message auquel vous répondez est introuvable.");
  }
}

/** « Untel écrit… » : prévient l'autre participant, sans rien enregistrer. */
export async function signalTyping(user, conversationId) {
  await ensureUserParticipatesInConversation(user, conversationId);
  await publishConversationEvent(conversationId, "typing", {}, { except: user.technicianId });
}

export async function reactToMessage(user, messageId, emoji) {
  const message = await readMessage(user, messageId);
  if (message.isDeleted) {
    throw new StateConflictError("Ce message a été supprimé.");
  }
  await saveReaction(messageId, user.technicianId, emoji);
  publishConversationEvent(message.conversationId, "updated", { messageId });
  return readMessage(user, messageId);
}

/** « Pour moi » : l'autre garde le message. « Pour tous » : réservé à l'auteur, contenu et fichier effacés. */
export async function deleteMessage(user, messageId, scope, uploadsDirectory) {
  const message = await readMessage(user, messageId);
  if (scope === "me") {
    await hideMessageForTechnician(messageId, user.technicianId);
    publishConversationEvent(message.conversationId, "updated", { messageId }, { only: user.technicianId });
    return;
  }
  if (!message.isOwnMessage) {
    throw new AccessDeniedError("Seul l'auteur d'un message peut le supprimer pour tous.");
  }
  const { deleted, storageFileName } = await runInTransaction((databaseClient) =>
    eraseMessage(messageId, user.technicianId, databaseClient),
  );
  if (!deleted) return; // déjà supprimé pour tous
  if (storageFileName) {
    // En cas d'échec, le job cleanupOrphanUploads retirera le fichier.
    await deleteAttachmentFile(uploadsDirectory, storageFileName).catch(() => {});
  }
  trace("MESSAGING", "Message supprimé pour tous", { conversationId: message.conversationId, messageId });
  publishConversationEvent(message.conversationId, "updated", { messageId });
}

/** Transfère un message à un ou plusieurs collègues ; une photo ou un vocal est copié. */
export async function forwardMessage(user, messageId, participantTechnicianIds, uploadsDirectory) {
  const message = await readMessage(user, messageId);
  if (message.isDeleted) {
    throw new StateConflictError("Ce message a été supprimé.");
  }
  const attachment = message.attachment ? await findAttachmentWithConversation(message.attachment.id) : null;
  // Tous les destinataires sont vérifiés avant le premier envoi.
  const conversationIds = [];
  for (const participantTechnicianId of participantTechnicianIds) {
    conversationIds.push((await openDirectConversation(user, participantTechnicianId)).conversationId);
  }
  for (const conversationId of conversationIds) {
    const storageFileName = attachment ? await copyAttachmentFile(uploadsDirectory, attachment.storageFileName) : null;
    try {
      await saveMessage(user, conversationId, {
        kind: message.kind,
        textContent: message.text,
        isForwarded: true,
        attachment: attachment && { storageFileName, mediaType: attachment.mediaType, byteSize: attachment.byteSize },
      });
    } catch (error) {
      if (storageFileName) await deleteAttachmentFile(uploadsDirectory, storageFileName).catch(() => {});
      throw error;
    }
  }
  return conversationIds;
}

/** Enregistre le message (et sa pièce jointe) en une transaction, puis prévient les participants. */
async function saveMessage(user, conversationId, { attachment = null, ...content }) {
  const messageId = await runInTransaction(async (databaseClient) => {
    const createdMessageId = await insertMessage(
      { conversationId, senderTechnicianId: user.technicianId, ...content },
      databaseClient,
    );
    if (attachment) {
      await insertMessageAttachment({ messageId: createdMessageId, ...attachment }, databaseClient);
    }
    await touchConversationLastMessageAt(conversationId, databaseClient);
    return createdMessageId;
  });
  // Ni le texte ni sa longueur exacte dans les traces : seulement des identifiants.
  trace("MESSAGING", "Message envoyé", { conversationId, messageId, kind: content.kind });
  publishConversationEvent(conversationId, "message", { messageId });
  return messageId;
}

export async function sendTextMessage(user, conversationId, text, replyToMessageId = null) {
  await ensureUserParticipatesInConversation(user, conversationId);
  await ensureReplyIsPossible(conversationId, replyToMessageId);
  const messageId = await saveMessage(user, conversationId, { kind: "text", textContent: text, replyToMessageId });
  return findMessageForParticipant(messageId, user.technicianId);
}

/**
 * Pièce jointe : contrôle du vrai type et ré-encodage AVANT d'écrire quoi que
 * ce soit ; le fichier est écrit, puis le message et sa pièce jointe sont
 * enregistrés en une transaction. Si la base échoue, le fichier est supprimé
 * (et sinon, le job cleanupOrphanUploads le supprimera).
 */
export async function sendAttachmentMessage(user, conversationId, { fileBytes, caption, replyToMessageId = null }, uploadsDirectory) {
  await ensureUserParticipatesInConversation(user, conversationId);
  await ensureReplyIsPossible(conversationId, replyToMessageId);
  const { messageKind, mediaType, bytesToStore } = await prepareAttachmentForStorage(fileBytes);
  const storageFileName = await writeAttachmentFile(uploadsDirectory, bytesToStore);
  let messageId;
  try {
    messageId = await saveMessage(user, conversationId, {
      kind: messageKind,
      textContent: caption,
      replyToMessageId,
      attachment: { storageFileName, mediaType, byteSize: bytesToStore.length },
    });
  } catch (error) {
    await deleteAttachmentFile(uploadsDirectory, storageFileName).catch(() => {});
    throw error;
  }
  return findMessageForParticipant(messageId, user.technicianId);
}

export async function markConversationAsRead(user, conversationId, lastReadMessageId) {
  await ensureUserParticipatesInConversation(user, conversationId);
  if (!(await updateLastReadMessageId(conversationId, user.technicianId, lastReadMessageId))) {
    throw new ReferenceNotFoundError("Message introuvable dans cette conversation.");
  }
  // Les autres onglets de la même personne retirent aussitôt leur badge « non lu ».
  publishConversationEvent(conversationId, "read", {});
}

/** Fichier d'une pièce jointe, seulement pour un participant de sa conversation. */
export async function findAttachmentFileForUser(user, attachmentId, uploadsDirectory) {
  const attachment = await findAttachmentWithConversation(attachmentId);
  if (!attachment || !(await isParticipantOfConversation(attachment.conversationId, user.technicianId))) {
    throw new ReferenceNotFoundError("Pièce jointe introuvable.");
  }
  return {
    filePath: resolveStoredFilePath(uploadsDirectory, attachment.storageFileName),
    mediaType: attachment.mediaType,
    byteSize: attachment.byteSize,
  };
}

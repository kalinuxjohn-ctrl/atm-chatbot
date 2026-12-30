/**
 * Messagerie : lecture de la requête, appel du service, réponse JSON.
 * Les pièces jointes sont lues par multer, en mémoire, avec des limites strictes.
 */

import multer from "multer";

import { InvalidReferenceError, PayloadTooLargeError } from "../../core/main_app/errors.js";
import { parseWithSchema } from "../../core/main_app/validation.js";
import {
  attachmentCaptionSchema,
  attachmentIdParametersSchema,
  contactSearchQuerySchema,
  conversationIdParametersSchema,
  deleteMessageQuerySchema,
  directConversationRequestSchema,
  forwardRequestSchema,
  mediaQuerySchema,
  messageIdParametersSchema,
  messagePageQuerySchema,
  messageSearchQuerySchema,
  reactionRequestSchema,
  readReceiptRequestSchema,
  replyToFormFieldSchema,
  textMessageRequestSchema,
} from "../../schemas/messaging/messagingSchemas.js";
import {
  deleteMessage,
  ensureUserParticipatesInConversation,
  findAttachmentFileForUser,
  findMessagesMatching,
  forwardMessage,
  getNotificationState,
  listContacts,
  listConversationsOfUser,
  listMedia,
  markConversationAsRead,
  openDirectConversation,
  reactToMessage,
  readMessage,
  readMessages,
  sendAttachmentMessage,
  sendTextMessage,
  signalTyping,
} from "../../services/messaging/messagingService.js";
import { openEventStream } from "../../services/messaging/messagingEventHub.js";

let attachmentUploadParser = null;

/**
 * Lecteur multipart créé une fois, avec la taille maximale de la configuration.
 * Un seul fichier (champ « file »), une légende (« caption ») et le message
 * auquel on répond (« replyToMessageId ») : tout le reste est refusé.
 */
function getAttachmentUploadParser(configuration) {
  attachmentUploadParser ??= multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: configuration.MAIN_APP_UPLOAD_MAX_BYTES,
      files: 1,
      fields: 2,
      parts: 3,
      fieldSize: 16 * 1024,
      headerPairs: 20,
    },
  }).single("file");
  return attachmentUploadParser;
}

function parseAttachmentUpload(request, response) {
  return new Promise((resolve, reject) => {
    getAttachmentUploadParser(request.app.locals.configuration)(request, response, (uploadError) => {
      if (!uploadError) {
        resolve();
        return;
      }
      if (uploadError instanceof multer.MulterError && uploadError.code === "LIMIT_FILE_SIZE") {
        reject(new PayloadTooLargeError("Fichier trop volumineux."));
        return;
      }
      reject(new InvalidReferenceError("Envoi de fichier invalide : un seul fichier (champ « file ») et une légende facultative."));
    });
  });
}

export async function searchContacts(request, response) {
  const { search } = parseWithSchema(contactSearchQuerySchema, request.query);
  response.json({ contacts: await listContacts(request.user, search) });
}

export async function listConversations(request, response) {
  response.json({ conversations: await listConversationsOfUser(request.user) });
}

export async function notificationState(request, response) {
  response.set("Cache-Control", "no-store");
  response.json({ conversations: await getNotificationState(request.user) });
}

export async function openConversation(request, response) {
  const { participantTechnicianId } = parseWithSchema(directConversationRequestSchema, request.body);
  const { conversationId, created } = await openDirectConversation(request.user, participantTechnicianId);
  response.status(created ? 201 : 200).json({ conversationId });
}

export async function listMessages(request, response) {
  const { conversationId } = parseWithSchema(conversationIdParametersSchema, request.params);
  const page = parseWithSchema(messagePageQuerySchema, request.query);
  response.json(await readMessages(request.user, conversationId, page));
}

export async function postTextMessage(request, response) {
  const { conversationId } = parseWithSchema(conversationIdParametersSchema, request.params);
  const { text, replyToMessageId } = parseWithSchema(textMessageRequestSchema, request.body);
  response.status(201).json({ message: await sendTextMessage(request.user, conversationId, text, replyToMessageId ?? null) });
}

export async function getMessage(request, response) {
  const { messageId } = parseWithSchema(messageIdParametersSchema, request.params);
  response.json({ message: await readMessage(request.user, messageId) });
}

export async function searchInMessages(request, response) {
  const { search, conversationId } = parseWithSchema(messageSearchQuerySchema, request.query);
  response.json({ messages: await findMessagesMatching(request.user, search, conversationId) });
}

export async function listConversationMedia(request, response) {
  const { conversationId } = parseWithSchema(conversationIdParametersSchema, request.params);
  const { kind, before } = parseWithSchema(mediaQuerySchema, request.query);
  response.json(await listMedia(request.user, conversationId, kind, before));
}

export async function postTyping(request, response) {
  const { conversationId } = parseWithSchema(conversationIdParametersSchema, request.params);
  await signalTyping(request.user, conversationId);
  response.status(204).end();
}

export async function putReaction(request, response) {
  const { messageId } = parseWithSchema(messageIdParametersSchema, request.params);
  const { emoji } = parseWithSchema(reactionRequestSchema, request.body);
  response.json({ message: await reactToMessage(request.user, messageId, emoji) });
}

export async function removeMessage(request, response) {
  const { messageId } = parseWithSchema(messageIdParametersSchema, request.params);
  const { scope } = parseWithSchema(deleteMessageQuerySchema, request.query);
  await deleteMessage(request.user, messageId, scope, request.app.locals.configuration.MAIN_APP_UPLOADS_DIRECTORY);
  response.status(204).end();
}

export async function postForward(request, response) {
  const { messageId } = parseWithSchema(messageIdParametersSchema, request.params);
  const { participantTechnicianIds } = parseWithSchema(forwardRequestSchema, request.body);
  const conversationIds = await forwardMessage(
    request.user,
    messageId,
    participantTechnicianIds,
    request.app.locals.configuration.MAIN_APP_UPLOADS_DIRECTORY,
  );
  response.status(201).json({ conversationIds });
}

export async function postAttachmentMessage(request, response) {
  const { conversationId } = parseWithSchema(conversationIdParametersSchema, request.params);
  // Participation vérifiée AVANT de lire le fichier : un non-participant ne fait rien travailler au serveur.
  await ensureUserParticipatesInConversation(request.user, conversationId);
  await parseAttachmentUpload(request, response);
  if (!request.file) {
    throw new InvalidReferenceError("Aucun fichier reçu (champ « file »).");
  }
  const caption = parseWithSchema(attachmentCaptionSchema, request.body?.caption);
  const replyToMessageId = parseWithSchema(replyToFormFieldSchema, request.body?.replyToMessageId) ?? null;
  const message = await sendAttachmentMessage(
    request.user,
    conversationId,
    { fileBytes: request.file.buffer, caption, replyToMessageId },
    request.app.locals.configuration.MAIN_APP_UPLOADS_DIRECTORY,
  );
  response.status(201).json({ message });
}

export async function markAsRead(request, response) {
  const { conversationId } = parseWithSchema(conversationIdParametersSchema, request.params);
  const { lastReadMessageId } = parseWithSchema(readReceiptRequestSchema, request.body);
  await markConversationAsRead(request.user, conversationId, lastReadMessageId);
  response.status(204).end();
}

/**
 * Sert le fichier d'une pièce jointe. En-têtes de défense en profondeur : même
 * si un fichier piégé passait les contrôles, le navigateur ne le
 * réinterpréterait pas (nosniff) et n'y exécuterait rien (CSP sandbox).
 */
export async function downloadAttachment(request, response) {
  const { attachmentId } = parseWithSchema(attachmentIdParametersSchema, request.params);
  const { filePath, mediaType } = await findAttachmentFileForUser(
    request.user,
    attachmentId,
    request.app.locals.configuration.MAIN_APP_UPLOADS_DIRECTORY,
  );
  response.set({
    "Content-Type": mediaType,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline",
    // Une pièce jointe ne change jamais (identifiant unique) : le navigateur la garde
    // et ne la retélécharge plus en rouvrant la conversation. « private » : jamais en cache partagé.
    "Cache-Control": "private, max-age=31536000, immutable",
  });
  response.sendFile(filePath, { dotfiles: "deny" });
}

/** Canal ouvert : prévient la page dès qu'un message arrive dans une de ses conversations. */
export function streamEvents(request, response) {
  openEventStream(request.user, request, response);
}

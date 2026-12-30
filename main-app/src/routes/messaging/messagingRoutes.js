/**
 * Routes /api/messaging/... : URL -> middlewares -> controller, rien d'autre.
 * Toutes exigent une session ; la participation à la conversation est
 * vérifiée par le service à chaque requête.
 */

import { Router } from "express";

import { asyncHandler } from "../../middlewares/asyncHandler.js";
import { requireAuthenticatedUser } from "../../middlewares/requireAuthenticatedUser.js";
import {
  downloadAttachment,
  getMessage,
  listConversationMedia,
  listConversations,
  listMessages,
  markAsRead,
  notificationState,
  openConversation,
  postAttachmentMessage,
  postForward,
  postTextMessage,
  postTyping,
  putReaction,
  removeMessage,
  searchContacts,
  searchInMessages,
  streamEvents,
} from "../../controllers/messaging/messagingController.js";

export function createMessagingRouter() {
  const messagingRouter = Router();
  messagingRouter.use(requireAuthenticatedUser);

  messagingRouter.get("/contacts", asyncHandler(searchContacts));
  messagingRouter.get("/notifications", asyncHandler(notificationState));
  // Canal ouvert (Server-Sent Events) : reste ouvert, n'envoie que des identifiants.
  messagingRouter.get("/events", streamEvents);
  messagingRouter.get("/conversations", asyncHandler(listConversations));
  messagingRouter.post("/conversations", asyncHandler(openConversation));
  messagingRouter.get("/conversations/:conversationId/messages", asyncHandler(listMessages));
  messagingRouter.post("/conversations/:conversationId/messages", asyncHandler(postTextMessage));
  messagingRouter.post("/conversations/:conversationId/attachments", asyncHandler(postAttachmentMessage));
  messagingRouter.post("/conversations/:conversationId/read", asyncHandler(markAsRead));
  messagingRouter.post("/conversations/:conversationId/typing", asyncHandler(postTyping));
  messagingRouter.get("/conversations/:conversationId/media", asyncHandler(listConversationMedia));
  messagingRouter.get("/search", asyncHandler(searchInMessages));
  messagingRouter.get("/messages/:messageId", asyncHandler(getMessage));
  messagingRouter.delete("/messages/:messageId", asyncHandler(removeMessage));
  messagingRouter.put("/messages/:messageId/reaction", asyncHandler(putReaction));
  messagingRouter.post("/messages/:messageId/forward", asyncHandler(postForward));
  messagingRouter.get("/attachments/:attachmentId", asyncHandler(downloadAttachment));

  return messagingRouter;
}

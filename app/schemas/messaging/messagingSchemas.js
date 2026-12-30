/**
 * Validation des entrées de la messagerie.
 *
 * Un message est du TEXTE BRUT : on le garde tel quel (emojis, accents,
 * « <b> » compris), sans échappement ni nettoyage HTML. La sécurité vient de
 * l'affichage : textContent uniquement, côté page. On refuse seulement les
 * caractères de contrôle invisibles (sauf le retour à la ligne) et les
 * caractères d'inversion du sens du texte, qui servent à maquiller un message.
 */

import { z } from "zod";

export const MAXIMUM_MESSAGE_LENGTH = 2000;
export const MESSAGES_PER_PAGE = 50;
/** Aller à un message trouvé par la recherche : tout ce qui le sépare de l'écran, par paquets. */
export const MAXIMUM_MESSAGES_PER_JUMP = 500;
export const SEARCH_RESULTS_LIMIT = 50;
export const MEDIA_PER_PAGE = 60;
export const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const MAXIMUM_FORWARD_RECIPIENTS = 5;

// eslint-disable-next-line no-control-regex -- c'est justement le but : détecter ces caractères.
const FORBIDDEN_INVISIBLE_CHARACTERS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/u;

/** Texte d'un message : retours à la ligne normalisés, longueur comptée en caractères affichés (un emoji = 1). */
function messageTextSchema({ allowEmpty }) {
  return z
    .string({ error: "texte attendu" })
    .transform((text) => text.replace(/\r\n?/g, "\n").replaceAll("\t", " "))
    .refine((text) => !FORBIDDEN_INVISIBLE_CHARACTERS.test(text), "caractères de contrôle interdits")
    .refine((text) => [...text].length <= MAXIMUM_MESSAGE_LENGTH, `${MAXIMUM_MESSAGE_LENGTH} caractères maximum`)
    .refine((text) => allowEmpty || text.trim().length > 0, "message vide");
}

const messageIdSchema = z.number({ error: "nombre attendu" }).int().positive();

export const textMessageRequestSchema = z.object({
  text: messageTextSchema({ allowEmpty: false }),
  replyToMessageId: messageIdSchema.nullish(),
});

/** Message cité, dans un formulaire multipart : arrive en texte. */
export const replyToFormFieldSchema = z.coerce.number().int().positive().optional();

export const messageIdParametersSchema = z.object({ messageId: z.coerce.number().int().positive() });

export const reactionRequestSchema = z.object({ emoji: z.enum(REACTION_EMOJIS).nullable() });

export const deleteMessageQuerySchema = z.object({ scope: z.enum(["me", "everyone"]) });

export const forwardRequestSchema = z.object({
  participantTechnicianIds: z.array(messageIdSchema).min(1).max(MAXIMUM_FORWARD_RECIPIENTS)
    .transform((technicianIds) => [...new Set(technicianIds)]),
});

export const messageSearchQuerySchema = z.object({
  search: z.string().trim().min(2, "2 caractères au minimum").max(100),
  conversationId: z.coerce.number().int().positive().optional(),
});

export const mediaQuerySchema = z.object({
  kind: z.enum(["image", "audio"]).default("image"),
  before: z.coerce.number().int().positive().optional(),
});

/** Légende facultative d'une pièce jointe (champ texte du formulaire multipart). */
export const attachmentCaptionSchema = messageTextSchema({ allowEmpty: true }).default("");

export const directConversationRequestSchema = z.object({
  participantTechnicianId: z.number({ error: "nombre attendu" }).int().positive(),
});

export const conversationIdParametersSchema = z.object({
  conversationId: z.coerce.number().int().positive(),
});

export const attachmentIdParametersSchema = z.object({ attachmentId: z.uuid("identifiant de pièce jointe invalide") });

/**
 * `after` = dernier id déjà affiché (polling). `before` = premier id affiché (messages
 * précédents), avec `from` pour remonter jusqu'à un message précis. Sans rien : les derniers messages.
 */
export const messagePageQuerySchema = z.object({
  after: z.coerce.number().int().min(0).optional(),
  before: z.coerce.number().int().positive().optional(),
  from: z.coerce.number().int().positive().optional(),
});

export const readReceiptRequestSchema = z.object({
  lastReadMessageId: z.number().int().min(0),
});

export const contactSearchQuerySchema = z.object({
  search: z.string().trim().max(30).default(""),
});

/**
 * Fil de conversation de l’ATM-Chatbot, PARTAGÉ par le chat écrit et le mode vocal.
 *
 *   chat écrit ──┐
 *                ├─> conversationService.ask() ──> chatApi / voiceApi
 *   mode vocal ──┘            │
 *                             └─> événements "message" ──> affichage dans le chat
 *
 * Les composants ne savent pas si la réponse vient d'un mock ou du backend.
 */

import { formatTime } from "../utils/dom.js";
import { selectErrorCode, sendMessage } from "./api/chatApi.js";
import { clearConversation, loadConversation, readConversation, saveConversation } from "./api/conversationApi.js";
import { processVoiceConversation } from "./api/voiceApi.js";

const DEVICE_TYPES = ["gab", "tpe"]; // alignés sur l'ENUM device_type du backend

export function createConversationService({ technicianId }) {
  let state = { conversationId: null, deviceType: "gab", messages: [] };
  const listeners = new Set();

  const emit = (event) => listeners.forEach((listener) => listener(event));
  const persist = () => saveConversation(state, technicianId);

  /** extra : ex. { canProposeSolution: true } quand la réponse contient des solutions. */
  function addMessage(role, text, channel, extra = {}) {
    const message = { role, text, channel, time: formatTime(), ...extra };
    const next = { ...state, messages: [...state.messages, message] };
    saveConversation(next, technicianId);
    state = next;
    emit({ type: "message", message });
    return message;
  }

  /** Offres « Proposer une solution » des réponses précédentes : retirées de l'écran et de l'historique mémorisé. */
  function dismissOffers() {
    const offers = state.messages.filter((message) => message.canAddIntervention || message.canProposeSolution || message.proposalDraft);
    if (!offers.length) return;
    offers.forEach((message) => {
      message.canAddIntervention = false;
      message.canProposeSolution = false;
      message.proposalDraft = null;
    });
    persist();
    emit({ type: "offers-dismissed" });
  }

  return {
    async restore() {
      state = await loadConversation(technicianId);
      return state;
    },

    async open(conversationId) {
      const restored = await readConversation(conversationId, technicianId);
      await saveConversation(restored, technicianId);
      state = restored;
      emit({ type: "restored", state });
    },

    get deviceType() {
      return state.deviceType;
    },

    /** Identifiant renvoyé par POST /api/chat (null avant le premier message). */
    get conversationId() {
      return state.conversationId;
    },

    get messageCount() {
      return state.messages.length;
    },

    setDeviceType(deviceType) {
      if (!DEVICE_TYPES.includes(deviceType)) return;
      state.deviceType = deviceType;
      persist();
    },

    /**
     * Envoie le texte du technicien et renvoie la réponse.
     * @param {"text"|"voice"} channel origine du message (affichée dans le chat)
     * @param {{ channel?: "text"|"voice", silent?: boolean, photo?: {media_type: string, data_base64: string}|null, onDelta?: ((text: string) => void)|null }} options
     *        silent = le message utilisateur est déjà affiché (nouvel essai) ;
     *        photo = photo jointe (chat écrit seulement), jamais conservée dans l'historique local ;
     *        onDelta = morceaux provisoires, sans sauvegarde avant la réponse finale
     */
    async ask(text, { channel = "text", silent = false, photo = null, onDelta = null, signal = null } = {}) {
      // La photo s'affiche tout de suite (copie locale) ; une fois gardée par le
      // serveur, son adresse remplace la copie locale (seule l'adresse est mémorisée).
      const localPhoto = photo ? [{
        imageId: null, kind: "photo", label: "Photo envoyée", caption: "",
        url: URL.createObjectURL(new Blob([Uint8Array.from(atob(photo.data_base64), (char) => char.charCodeAt(0))], { type: photo.media_type })),
      }] : [];
      const userMessage = silent ? null : addMessage("user", text, channel, localPhoto.length ? { images: localPhoto } : {});

      const request = { technicianId, conversationId: state.conversationId, deviceType: state.deviceType };
      const result =
        channel === "voice"
          ? await processVoiceConversation({ ...request, transcript: text })
          : await sendMessage({ ...request, message: text, photo, onDelta, signal }).then(({ conversationId, reply, ...availability }) => ({
              conversationId,
              text: reply,
              ...availability,
            }));

      state.conversationId = result.conversationId;
      // Nouvel essai : le message est déjà affiché, c'est le dernier dont la photo n'a pas encore d'adresse.
      const photoMessage = userMessage ?? state.messages.findLast((message) =>
        message.role === "user" && message.images?.some((image) => !image.imageId));
      if (photoMessage && localPhoto.length) {
        // Photo gardée par le serveur : son adresse remplace la copie locale dans l'historique mémorisé.
        state = { ...state, messages: state.messages.map((message) => (message === photoMessage ? { ...message, images: result.userImages ?? [] } : message)) };
        saveConversation(state, technicianId);
      }
      // Un code d'erreur remplace la panne en cours : le serveur refuserait l'ancienne offre.
      if (result.detectedErrorCode && !result.solutionProposalAvailable) dismissOffers();
      addMessage("assistant", result.text, channel, {
        canProposeSolution: result.solutionProposalAvailable === true,
        canAddIntervention: result.interventionAddAvailable === true,
        interventionProblem: result.interventionAddProblem ?? null,
        proposalDraft: result.solutionProposalDraft ?? null,
        images: result.images ?? [],
        detectedErrorCode: result.detectedErrorCode ?? null,
        errorCodeId: result.errorCodeId ?? null,
      });
      return result;
    },

    async selectErrorCode(errorCodeId) {
      const result = await selectErrorCode({
        errorCodeId, technicianId, conversationId: state.conversationId, deviceType: state.deviceType,
      });
      state.conversationId = result.conversationId;
      dismissOffers(); // le code remplace la panne en cours
      const reference = { detectedErrorCode: result.detectedErrorCode, errorCodeId: result.errorCodeId };
      addMessage("user", `Code erreur ${result.detectedErrorCode}`, "text", reference);
      addMessage("assistant", result.reply, "text", reference);
      return result.reply;
    },

    /**
     * Ajoute un échange local (ex. panne fréquente) : affiché et sauvegardé, mais
     * sans aucun appel au backend -- le backend ne voit donc pas cet échange.
     */
    addLocalExchange(userText, replyText) {
      addMessage("user", userText, "text");
      addMessage("assistant", replyText, "text");
    },

    /**
     * Réponse de l’ATM-Chatbot produite HORS de ask() (ex. confirmation d'une
     * proposition de solution ou d'intervention). Cette confirmation est
     * conservée dans l'historique local de l'onglet.
     */
    addAssistantMessage(text) {
      addMessage("assistant", text, "text");
    },

    get technicianId() {
      return technicianId;
    },

    dismissContributionOffers: dismissOffers,

    async reset() {
      state = { conversationId: null, deviceType: state.deviceType, messages: [] };
      await clearConversation(technicianId);
      emit({ type: "reset" });
    },

    /** @returns {() => void} désabonnement */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * Page ATM-Chatbot : assemble les briques de l'interface.
 *
 *   sessionService ──────> technicien connecté (sinon retour à l'accueil)
 *   conversationService ─> UNIQUE fil de conversation (POST /api/chat ou mock)
 *        ▲            ▲
 *   chat écrit    Chat vocal (voiceMode) : les deux passent par submitMessage()
 *
 *   devicePicker / suggestions / composerDictation
 *   ─> uniquement de l'affichage et des interactions, aucun appel réseau.
 */

import { FORCE_MOCKS } from "../config.js";
import { createChatView, playSendBurst } from "../components/chatView.js";
import { createComposerDictation } from "../components/composerDictation.js";
import { createComposerPhoto } from "../components/composerPhoto.js";
import { DEVICE_OPTIONS, createDevicePicker } from "../components/devicePicker.js";
import { hydrateIcons } from "../components/icons.js";
import { startButtonIcons } from "../components/buttonIcons.js";
import { createSettingsPanel } from "../components/settingsPanel.js";
import { createSuggestionMenus } from "../components/suggestions.js";
import { createInterventionAddDialog } from "../components/interventionAddDialog.js";
import { createSolutionProposalDialog } from "../components/solutionProposalDialog.js";
import { createSlashCommands, parseSlashCommand } from "../components/slashCommands.js";
import { submitProposal } from "../services/api/solutionProposalApi.js";
import { createVoiceMode } from "../components/voiceMode.js";
import { getFriendlyErrorMessage } from "../core/httpClient.js";
import { createConversationService } from "../services/conversationService.js";
import { listKnownErrorCodes } from "../services/api/errorCodeApi.js";
import { isPhotoOcrEnabled } from "../services/api/photoApi.js";
import { getUsualProblemReply, listUsualProblems } from "../services/api/usualProblemApi.js";
import { getPreferences, onPreferencesChange } from "../services/preferencesService.js";
import { requireSession } from "../services/sessionService.js";
import { createConversationHistory } from "../components/conversationHistory.js";
import {
  isSpeechSynthesisSupported,
  speak,
  stopSpeaking,
} from "../services/speech/speechSynthesisService.js";

const READY_STATUS = "Prêt à vous aider";

const session = requireSession();
if (session) void initAtmChatbot(session);

async function initAtmChatbot({ technicianId, displayName }) {
  /* ---------- Éléments de la page ---------- */
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  hydrateIcons(document);
  startButtonIcons(); // une icône sur chaque bouton (choisie d'après son texte s'il n'en a pas)

  const elements = {
    technicianAvatar: $("#technician-avatar"),
    technicianName: $("#technician-name"),
    technicianNumber: $("#technician-number"),
    newConversationButtons: $$("[data-new-conversation]"),
    status: $("#atm-chatbot-status"),
    demoBadge: $("#demo-badge"),
    stopReadingButton: $("#stop-reading-button"),
    voiceModeButtons: $$("[data-open-voice-mode]"),
    settingsButtons: $$("[data-open-settings]"),
    chatPanel: $(".chat-panel"),
    conversation: $("#conversation"),
    form: $("#message-form"),
    input: $("#message-input"),
    sendButton: $("#send-button"),
    stopGenerationButton: $("#stop-generation-button"),
    micButton: $("#mic-button"),
    photoButton: $("#photo-button"),
    photoInput: $("#photo-input"),
    photoPreview: $("#photo-preview"),
    dictationStatus: $("#dictation-status"),
    characterCount: $("#character-count"),
    composerSuggestions: $("#composer-suggestions"),
  };

  /* ---------- Services et composants ---------- */
  const conversation = createConversationService({ technicianId });
  let requestInProgress = false;
  let streamingReply = null;
  // Réponse écrite en cours : le bouton « Arrêter » (à la place d'Envoyer) l'interrompt.
  let replyController = null;
  // Entrées des menus de suggestions, lues par le backend pour l'équipement sélectionné.
  let suggestionLists = { usualProblems: [], errorCodes: [] };
  let latestSuggestionRequest = 0;
  const suggestionMenus = createSuggestionMenus({
    onOpen: () => void refreshSuggestions(),
    onPickUsualProblem: (usualProblem) =>
      void answerWithSavedReply(usualProblem.label, () => getUsualProblemReply(usualProblem.id)),
    onPickErrorCode: (errorCode) =>
      void answerWithSavedReply(`Code erreur ${errorCode.code}`, () => conversation.selectErrorCode(errorCode.id), { stored: true }),
  });
  elements.composerSuggestions.replaceChildren(suggestionMenus.element);

  const chatView = createChatView({
    conversationElement: elements.conversation,
    userName: displayName,
    getAvatarKind: () => getPreferences().avatar,
    onListen: (text) => void readAloud(text),
    onProposeSolution: () => openSolutionProposal(),
    onAddIntervention: (problemText) => openInterventionAdd(problemText),
    // « Aucune solution ne marche » raconté dans le chat : la proposition préparée par
    // l'ATM-Chatbot part seulement quand le technicien clique « Envoyer pour validation ».
    onSubmitProposalDraft: async (draft) => {
      if (requestInProgress || !Number.isInteger(conversation.conversationId)) return false;
      try {
        const { reply } = await submitProposal({
          conversationId: conversation.conversationId,
          technicianId: conversation.technicianId,
          ...draft,
        });
        conversation.dismissContributionOffers();
        conversation.addAssistantMessage(reply);
        return true;
      } catch (error) {
        console.error("Envoi de la proposition impossible :", error);
        return false;
      }
    },
    onEditProposalDraft: (draft) => openSolutionProposal(draft),
  });

  // « Proposer une solution » : le problème est relu par le backend, la page
  // ne transmet que la conversation et le technicien connectés.
  const solutionProposalDialog = createSolutionProposalDialog({
    dialog: $("#proposal-dialog"),
    onSubmitted: (reply) => {
      conversation.dismissContributionOffers();
      conversation.addAssistantMessage(reply);
    },
  });

  function openSolutionProposal(prefill = null) {
    if (requestInProgress) return;
    dictation.cancel();
    stopReading();
    void solutionProposalDialog.open({
      conversationId: conversation.conversationId,
      technicianId: conversation.technicianId,
      prefill,
    });
  }

  // Panne inconnue de la base : le technicien raconte son intervention, un administrateur la valide.
  const interventionAddDialog = createInterventionAddDialog({
    dialog: $("#intervention-add-dialog"),
    onSubmitted: ({ id, conversationId }) => {
      if (conversationId !== conversation.conversationId) return;
      conversation.dismissContributionOffers();
      conversation.addAssistantMessage(`Votre proposition d’intervention n° ${id} a été envoyée. Elle sera ajoutée à la base après validation par un administrateur.`);
    },
  });

  function openInterventionAdd(problemText = "") {
    if (requestInProgress) return;
    dictation.cancel();
    stopReading();
    interventionAddDialog.open({
      conversationId: conversation.conversationId,
      technicianId: conversation.technicianId,
      problemText: problemText || "",
      deviceType: conversation.deviceType,
    });
  }

  const devicePicker = createDevicePicker({
    container: $("#device-picker"),
    onChange: (deviceType) => {
      conversation.setDeviceType(deviceType);
      void loadSuggestions();
    },
  });

  const dictation = createComposerDictation({
    button: elements.micButton,
    statusElement: elements.dictationStatus,
    input: elements.input,
    onTextChange: () => {
      resizeInput();
      updateComposerState();
    },
    beforeStart: () => stopReading(),
  });

  // Photo jointe au prochain message : l’ATM-Chatbot en lit le texte affiché.
  const photoAttachment = createComposerPhoto({
    button: elements.photoButton,
    fileInput: elements.photoInput,
    preview: elements.photoPreview,
    onChange: () => updateComposerState(),
  });

  const voiceMode = createVoiceMode({
    dialog: $("#voice-dialog"),
    getPreferences,
    // Le mode vocal utilise le MÊME flux que le chat écrit : même conversation, même historique.
    askAtmChatbot: async (text) => {
      const { reply, error } = await submitMessage(text, { channel: "voice", readReply: false });
      if (error) throw new Error(getFriendlyErrorMessage(error));
      return reply;
    },
    getContextLabel: () => {
      const device = DEVICE_OPTIONS.find((option) => option.value === conversation.deviceType);
      return device ? `Équipement : ${device.name}` : "";
    },
  });

  const settingsPanel = createSettingsPanel({ dialog: $("#settings-dialog") });
  const history = createConversationHistory({
    dialog: $("#conversation-history-dialog"),
    technicianId,
    onResume: async (conversationId) => {
      if (requestInProgress) throw new Error("Une réponse est encore en cours.");
      dictation.cancel();
      stopReading();
      voiceMode.close();
      setBusy(true);
      try {
        await conversation.open(conversationId);
        elements.input.value = "";
        photoAttachment.clear();
        resizeInput();
        devicePicker.setValue(conversation.deviceType);
        void loadSuggestions();
      } finally {
        setBusy(false);
      }
    },
  });

  /* ---------- Identité du technicien ---------- */
  elements.technicianName.textContent = displayName;
  elements.technicianNumber.textContent = `Technicien n° ${technicianId}`;
  elements.technicianAvatar.textContent = getInitials(displayName);
  elements.demoBadge.hidden = !FORCE_MOCKS;

  /* ---------- Statut de l’ATM-Chatbot ---------- */
  /** Texte sous le nom de l’ATM-Chatbot + animation de son avatar. */
  function setStatus(text, avatarState = "idle") {
    elements.status.textContent = text;
    elements.conversation.dataset.avatarState = avatarState;
  }

  /* ---------- Préférences (avatar, voix, fonctions vocales) ---------- */
  function applyPreferences(preferences) {
    // Avatar de l’ATM-Chatbot dans les messages.
    chatView.refreshAvatars();

    elements.micButton.hidden = !preferences.voiceModeEnabled;
    elements.voiceModeButtons.forEach((button) => (button.hidden = !preferences.voiceModeEnabled));
    if (!preferences.voiceModeEnabled) dictation.cancel();
  }

  /* ---------- Lecture à voix haute ---------- */
  let readingToken = 0;

  function stopReading() {
    readingToken += 1;
    stopSpeaking();
    elements.stopReadingButton.hidden = true;
    if (!requestInProgress) setStatus(READY_STATUS);
  }

  async function readAloud(text) {
    if (!isSpeechSynthesisSupported()) return;
    const token = ++readingToken;
    elements.stopReadingButton.hidden = false;
    setStatus("Lecture de la réponse…", "speaking");
    try {
      await speak(text, getPreferences());
    } finally {
      if (token === readingToken) {
        elements.stopReadingButton.hidden = true;
        if (!requestInProgress) setStatus(READY_STATUS);
      }
    }
  }

  /* ---------- Zone de saisie ---------- */
  // Largeur de la barre de défilement des messages : la zone de saisie s'arrête au même
  // endroit que le texte des réponses (theme.css, --chat-scrollbar).
  function syncScrollbarWidth() {
    const conversation = elements.conversation;
    if (!conversation) return;
    const width = Math.max(0, conversation.offsetWidth - conversation.clientWidth);
    document.documentElement.style.setProperty("--chat-scrollbar", `${width}px`);
  }
  syncScrollbarWidth();
  window.addEventListener("resize", syncScrollbarWidth);

  function resizeInput() {
    elements.input.style.height = "auto";
    elements.input.style.height = `${Math.min(elements.input.scrollHeight, 200)}px`;
  }

  function updateComposerState() {
    // Une photo seule suffit : son texte décrit souvent la panne mieux qu'un message.
    // Pendant une réponse, seul l'envoi est bloqué : on peut écrire, joindre une
    // photo, ouvrir les menus et changer d'appareil pour préparer le message suivant.
    elements.sendButton.disabled = requestInProgress || photoAttachment.isPreparing
      || (!elements.input.value.trim() && !photoAttachment.photo);
    elements.characterCount.textContent = `${elements.input.value.length} / ${elements.input.maxLength}`;
  }

  /** Pendant une réponse écrite, « Arrêter » remplace Envoyer et Chat vocal (comme ChatGPT). */
  function showStopButton(controller) {
    replyController = controller;
    elements.form.classList.toggle("is-generating", Boolean(controller));
    elements.stopGenerationButton.hidden = !controller;
  }

  function setBusy(isBusy) {
    requestInProgress = isBusy;
    elements.chatPanel.setAttribute("aria-busy", String(isBusy));
    elements.newConversationButtons.forEach((button) => (button.disabled = isBusy));
    if (document.documentElement.hasAttribute("data-embedded")) {
      window.parent.postMessage({ type: "atm-chatbot:state", busy: isBusy }, window.location.origin);
    }
    setStatus(isBusy ? "L’ATM-Chatbot réfléchit…" : READY_STATUS, isBusy ? "processing" : "idle");
    updateComposerState();
  }

  /**
   * Envoie un message via conversationService (flux progressif pour le chat écrit).
   * Ne lève jamais : renvoie { reply } ou { error } pour que le mode vocal puisse réagir.
   * @param {{ channel?: "text"|"voice", silent?: boolean, readReply?: boolean, photo?: object|null }} options
   *        silent = message déjà affiché (bouton "Réessayer") ; photo = photo jointe (chat écrit)
   */
  async function submitMessage(text, { channel = "text", silent = false, readReply = true, photo = null } = {}) {
    if (requestInProgress) return { error: new Error("Une réponse est déjà en cours de préparation.") };
    setBusy(true);
    // Un nouveau message part : réessayer un ancien répondrait dans le désordre.
    if (!silent) chatView.dismissRetries();
    let removeTyping = () => {};
    let reply = null;
    let error = null;
    const controller = channel === "text" ? new AbortController() : null;
    showStopButton(controller);
    try {
      // ask() affiche tout de suite le message du technicien : les points
      // "l’ATM-Chatbot réfléchit" sont ajoutés APRÈS, donc en dessous de lui.
      const pendingAnswer = conversation.ask(text, {
        channel, silent, photo, signal: controller?.signal ?? null,
        onDelta: channel === "text" ? (delta) => {
          removeTyping();
          streamingReply ??= chatView.beginStreamingReply({ channel });
          streamingReply.appendDelta(delta);
          setStatus("L’ATM-Chatbot rédige sa réponse…", "processing");
        } : null,
      });
      removeTyping = chatView.showTyping();
      ({ text: reply } = await pendingAnswer);
    } catch (caught) {
      error = caught;
      const interrupted = streamingReply;
      streamingReply = null;
      if (caught?.kind === "aborted") {
        // Arrêt voulu : on garde le début de réponse, sans message d'erreur.
        interrupted?.interrupt("Réponse arrêtée.");
        return { reply: null, error };
      }
      interrupted?.interrupt();
      // « Réessayer » renvoie la même photo.
      chatView.showError(getFriendlyErrorMessage(caught), () => {
        if (requestInProgress) {
          warnReplyInProgress();
          return false;
        }
        interrupted?.remove();
        void submitMessage(text, { channel, silent: true, readReply, photo });
        return true;
      });
    } finally {
      removeTyping();
      showStopButton(null);
      setBusy(false);
    }
    if (reply && readReply && getPreferences().autoRead) void readAloud(reply);
    return { reply, error };
  }

  /* ---------- Menus de suggestions ---------- */
  /**
   * Relit les deux menus de l'équipement sélectionné auprès du backend
   * (GET /api/usual_problem et /api/error_code). Un menu dont la lecture
   * échoue est simplement masqué : le chat reste utilisable.
   */
  async function loadSuggestions() {
    // Vidés tout de suite : les entrées de l'autre équipement ne doivent plus être cliquables.
    suggestionMenus.setLists({ usualProblems: [], errorCodes: [] });
    suggestionLists = { usualProblems: [], errorCodes: [] };
    await refreshSuggestions();
  }

  /** Relit les deux listes (au démarrage, puis à chaque ouverture d'un menu : l'admin a pu en ajouter). */
  async function refreshSuggestions() {
    const deviceType = conversation.deviceType;
    const request = (latestSuggestionRequest += 1);
    // Serveur injoignable : la dernière liste connue reste affichée.
    const [usualProblems, errorCodes] = await Promise.all([
      listUsualProblems(deviceType).catch((error) => logSuggestionError("pannes fréquentes", error)),
      listKnownErrorCodes(deviceType).catch((error) => logSuggestionError("codes d'erreur", error)),
    ]);
    // Équipement changé ou liste redemandée entre-temps : la réponse en retard est ignorée.
    if (request !== latestSuggestionRequest || deviceType !== conversation.deviceType) return;
    suggestionLists = {
      usualProblems: usualProblems ?? suggestionLists.usualProblems,
      errorCodes: errorCodes ?? suggestionLists.errorCodes,
    };
    suggestionMenus.setLists(suggestionLists);
  }

  function logSuggestionError(menuName, error) {
    console.warn(`[suggestions] Menu « ${menuName} » indisponible :`, error);
    return null;
  }

  /** Choix d'un menu pendant une réponse : rien n'est envoyé, le technicien est prévenu. */
  function warnReplyInProgress() {
    setStatus("Attendez la fin de la réponse pour envoyer un autre message.", "processing");
  }

  /**
   * Réponse enregistrée, sans IA. Les codes passent par la conversation
   * persistante ; les pannes fréquentes restent des échanges locaux.
   */
  async function answerWithSavedReply(userText, fetchReply, { stored = false } = {}) {
    if (requestInProgress) {
      warnReplyInProgress();
      return;
    }
    dictation.cancel();
    stopReading();
    setBusy(true);
    const removeTyping = chatView.showTyping();
    let reply = null;
    try {
      reply = await fetchReply();
    } catch (caught) {
      chatView.showError(getFriendlyErrorMessage(caught), () => {
        const canStart = !requestInProgress;
        void answerWithSavedReply(userText, fetchReply, { stored });
        return canStart;
      });
      return;
    } finally {
      removeTyping();
      setBusy(false);
    }
    if (!stored) conversation.addLocalExchange(userText, reply);
    if (getPreferences().autoRead) void readAloud(reply);
  }

  /* ---------- Événements du chat écrit ---------- */
  elements.stopGenerationButton.addEventListener("click", () => {
    replyController?.abort();
    elements.input.focus();
  });

  /* ---------- Commandes « / » (exécutées dans la page, jamais envoyées au LLM) ---------- */
  const SLASH_COMMANDS = [
    { name: "rapport", aliases: ["raport"], icon: "intervention", description: "Rapport d’intervention de cette conversation" },
  ];

  function runSlashCommand(name) {
    const typed = `/${name}`;
    elements.input.value = "";
    resizeInput();
    updateComposerState();
    if (name !== "rapport") return;
    // Les rapports sont une page de l'Espace techniciens : sans lui (chatbot seul), pas de rapport.
    if (!document.documentElement.hasAttribute("data-embedded")) {
      chatView.appendLocalReply(typed, "La commande **/rapport** est disponible depuis l’Espace techniciens (menu ATM-Chatbot).");
      return;
    }
    if (!conversation.conversationId) {
      chatView.appendLocalReply(typed, "Décris-moi d’abord ton intervention (panne, ce que tu as fait, le résultat), puis tape **/rapport** : je préparerai le rapport à partir de notre échange.");
      return;
    }
    chatView.appendReport({ conversationId: conversation.conversationId, text: typed });
  }

  createSlashCommands({
    input: elements.input,
    container: elements.form,
    commands: SLASH_COMMANDS,
    onRun: runSlashCommand,
  });

  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = elements.input.value.trim();
    const photo = photoAttachment.photo;
    if (photoAttachment.isPreparing || (!text && !photo)) return;
    if (requestInProgress) {
      warnReplyInProgress();
      return;
    }
    const slashCommand = photo ? null : parseSlashCommand(text, SLASH_COMMANDS);
    if (slashCommand) {
      runSlashCommand(slashCommand);
      return;
    }
    dictation.cancel();
    playSendBurst(elements.form);
    // Le message s'envolera depuis la zone de saisie jusqu'à sa place dans le fil.
    chatView.launchNextUserMessage(elements.input.getBoundingClientRect());
    elements.input.value = "";
    photoAttachment.clear();
    resizeInput();
    updateComposerState();
    void submitMessage(text, { photo });
  });

  elements.input.addEventListener("input", () => {
    resizeInput();
    updateComposerState();
  });

  // Entrée = envoyer, Maj + Entrée = nouvelle ligne.
  elements.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!elements.sendButton.disabled) elements.form.requestSubmit();
    }
  });

  /* ---------- Boutons ---------- */
  elements.voiceModeButtons.forEach((button) =>
    button.addEventListener("click", () => {
      dictation.cancel();
      stopReading();
      voiceMode.open();
    }),
  );
  elements.settingsButtons.forEach((button) => button.addEventListener("click", () => settingsPanel.open()));
  elements.stopReadingButton.addEventListener("click", stopReading);

  function startNewConversation() {
      if (requestInProgress) return;
      dictation.cancel();
      stopReading();
      voiceMode.close();
      solutionProposalDialog.close(); // la proposition concernait l'ancienne conversation
      elements.input.value = "";
      photoAttachment.clear();
      resizeInput();
      updateComposerState();
      void conversation.reset();
  }
  elements.newConversationButtons.forEach((button) => button.addEventListener("click", startNewConversation));

  /* ---------- Synchronisation vue <-> conversation ---------- */
  // Tous les messages (écrits OU vocaux) arrivent par cet abonnement.
  conversation.subscribe((event) => {
    if (event.type === "message") {
      if (event.message.role === "assistant" && streamingReply) {
        streamingReply.complete(event.message);
        streamingReply = null;
      } else {
        chatView.appendMessage(event.message);
      }
    }
    if (event.type === "offers-dismissed") chatView.dismissProposalOffer();
    if (event.type === "reset") {
      chatView.reset();
      elements.input.focus();
    }
    if (event.type === "restored") {
      chatView.reset();
      event.state.messages.forEach((message) => chatView.appendMessage(message, { animate: false }));
    }
  });
  onPreferencesChange(applyPreferences);

  /* ---------- Démarrage : restauration de la conversation de l'onglet ---------- */
  applyPreferences(getPreferences());
  const restored = await conversation.restore();
  devicePicker.setValue(restored.deviceType);
  chatView.reset();
  restored.messages.forEach((message) => chatView.appendMessage(message, { animate: false }));
  updateComposerState();
  setStatus(READY_STATUS);
  if (document.documentElement.hasAttribute("data-embedded")) {
    window.addEventListener("message", (event) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      if (event.data?.type !== "atm-chatbot:command") return;
      if (event.data.action === "settings") settingsPanel.open();
      if (event.data.action === "new-conversation") startNewConversation();
      if (event.data.action === "conversations" && !requestInProgress) history.open();
    });
    window.parent.postMessage({ type: "atm-chatbot:ready" }, window.location.origin);
  }

  // Sans bloquer le démarrage : les menus apparaissent dès que le backend a
  // répondu (en cas d'échec, seuls ces menus manquent).
  void loadSuggestions();
  // Bouton photo affiché seulement si le backend accepte les photos (PHOTO_OCR_ENABLED).
  void isPhotoOcrEnabled().then((enabled) => photoAttachment.setAvailable(enabled));
}

/** "Raoul Dupont" -> "RD" (pastille du technicien). */
function getInitials(name) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join("") || "?"
  );
}

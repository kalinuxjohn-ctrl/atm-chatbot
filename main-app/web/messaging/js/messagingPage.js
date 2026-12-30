/**
 * Page Messagerie.
 *
 * - Envoi : POST au backend (texte, photos avec aperçu avant l'envoi,
 *   message vocal enregistré puis écouté avant l'envoi).
 * - Réception : canal ouvert (Server-Sent Events, ouvert par
 *   messageNotifications.js) qui prévient dès qu'un message arrive ; la page
 *   va alors le chercher (?after= dernier id affiché). Polling de secours :
 *   toutes les 3 s si le canal est coupé, toutes les 30 s sinon.
 * - Anti-XSS : chaque texte est inséré avec textContent. Un message
 *   « <script>…</script> » s'affiche tel quel, en caractères ; les emojis aussi.
 */

import { requestJson } from "/shared/js/apiClient.js";
import "/shared/js/connectedPageShell.js";
import { createAvatar, createElementWithText, formatDayLabel, formatTime } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { confirmDeletion } from "/shared/js/confirmationDialog.js";
import { isMessagingStreamConnected, setReadingConversation } from "/shared/js/messageNotifications.js";

const OPEN_CONVERSATION_POLL_MILLISECONDS = 3_000;
const MAXIMUM_VOICE_MESSAGE_MILLISECONDS = 2 * 60 * 1000;
const MAXIMUM_PENDING_IMAGES = 10;
// Comme WhatsApp : photos réduites à 1600 px, JPEG qualité 0,8 (souvent 150 à 400 Ko au lieu de 3 à 12 Mo).
const MAXIMUM_IMAGE_SIDE_PIXELS = 1600;
const IMAGE_JPEG_QUALITY = 0.8;
const COMPRESS_IMAGES_ABOVE_BYTES = 300 * 1024;
// Voix en Opus à 32 kbit/s : environ 240 Ko par minute, net pour la parole.
const VOICE_BITS_PER_SECOND = 32_000;
// Format d'enregistrement préféré, selon ce que le navigateur sait produire.
const VOICE_RECORDING_MEDIA_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];

const messagingLayout = document.querySelector("[data-messaging-layout]");
const conversationList = document.querySelector("[data-conversation-list]");
const conversationListEmpty = document.querySelector("[data-conversation-list-empty]");
const contactSearchForm = document.querySelector("[data-contact-search-form]");
const contactResults = document.querySelector("[data-contact-results]");
const threadHeader = document.querySelector("[data-thread-header]");
const threadAvatar = document.querySelector("[data-thread-avatar]");
const threadTitle = document.querySelector("[data-thread-title]");
const threadEmptyState = document.querySelector("[data-thread-empty-state]");
const messageList = document.querySelector("[data-message-list]");
const threadError = document.querySelector("[data-thread-error]");
const messageComposer = document.querySelector("[data-message-composer]");
const composerRow = document.querySelector("[data-composer-row]");
const imageInput = document.querySelector("[data-image-input]");
const imagePreviews = document.querySelector("[data-image-previews]");
const sendButton = document.querySelector("[data-send-button]");
const recordVoiceButton = document.querySelector("[data-record-voice]");
const voiceBar = document.querySelector("[data-voice-bar]");
const voiceRecordingState = document.querySelector("[data-voice-recording-state]");
const voiceTimer = document.querySelector("[data-voice-timer]");
const voicePreview = document.querySelector("[data-voice-preview]");
const voiceStopButton = document.querySelector("[data-voice-stop]");
const voiceDeleteButton = document.querySelector("[data-voice-delete]");
const voiceSendButton = document.querySelector("[data-voice-send]");

/** Conversation affichée. lastDisplayedDay : jour du dernier message, pour placer les séparateurs « Aujourd'hui », « Hier »… */
const openConversation = {
  conversationId: null,
  lastDisplayedMessageId: 0,
  lastDisplayedDay: null,
  isPolling: false,
  fetchRequested: false,
};
/** Photos choisies, pas encore envoyées : { id, file, previewUrl }. */
const pendingImages = [];
/** Enregistrement en cours, puis enregistrement terminé qui attend l'envoi. */
let voiceRecording = null;
let recordedVoice = null;
let lastLoadedConversations = [];
let pollingErrorIsShown = false;
const acknowledgedMessages = new Map();
let readReceiptPending = false;
/** conversationId -> texte écrit mais pas envoyé : chaque collègue garde son brouillon. */
const draftsByConversationId = new Map();
/** Le fil suit le dernier message tant que l'utilisateur n'a pas remonté lui-même. */
let followsLastMessage = true;
let lastScrollTop = 0;

function scrollToLastMessage() {
  followsLastMessage = true;
  messageList.scrollTop = messageList.scrollHeight;
  lastScrollTop = messageList.scrollTop;
}

function showThreadError(message) {
  threadError.textContent = message;
  threadError.hidden = !message;
}

/**
 * Échec d'un cycle de polling (service redémarré, réseau coupé) : affiché pour
 * que l'utilisateur sache pourquoi rien n'arrive, puis retiré au premier cycle
 * réussi. Une erreur d'envoi, elle, reste affichée.
 */
function showPollingError(error) {
  showThreadError(error.message);
  pollingErrorIsShown = true;
}

function clearPollingError() {
  if (pollingErrorIsShown) {
    showThreadError("");
    pollingErrorIsShown = false;
  }
}

// --- Liste des conversations -------------------------------------------------

async function reloadConversationList() {
  let conversations;
  try {
    ({ conversations } = await requestJson("/api/messaging/conversations"));
  } catch (error) {
    showPollingError(error);
    return;
  }
  clearPollingError();
  lastLoadedConversations = conversations;
  conversationListEmpty.hidden = conversations.length > 0;
  conversationList.replaceChildren(...conversations.map(createConversationListItem));
}

function describeLastMessage(lastMessage) {
  if (!lastMessage) {
    return "Aucun message";
  }
  const prefix = lastMessage.isOwnMessage ? "Vous : " : "";
  if (lastMessage.kind === "image") {
    return `${prefix}Photo`;
  }
  if (lastMessage.kind === "audio") {
    return `${prefix}Message vocal`;
  }
  return `${prefix}${lastMessage.textPreview}`;
}

/** Heure du dernier message si c'est aujourd'hui, sinon « Hier » ou la date courte. */
function formatConversationTime(isoDateText) {
  if (!isoDateText) {
    return "";
  }
  const dayLabel = formatDayLabel(isoDateText);
  if (dayLabel === "Aujourd'hui") {
    return formatTime(isoDateText);
  }
  return dayLabel === "Hier" ? dayLabel : new Date(isoDateText).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

function createConversationListItem(conversation) {
  const listItem = document.createElement("li");
  const hasUnreadMessages = conversation.unreadMessageCount > 0;
  const openButton = createElementWithText("button", hasUnreadMessages ? "conversation-list-item conversation-list-item-unread" : "conversation-list-item");
  openButton.type = "button";
  if (conversation.id === openConversation.conversationId) {
    openButton.setAttribute("aria-current", "true");
  }
  const otherUsername = conversation.otherParticipant?.username ?? "Ancien utilisateur";
  const topLine = createElementWithText("span", "conversation-list-item-top");
  topLine.append(
    createElementWithText("span", "conversation-list-item-name", otherUsername),
    createElementWithText("span", "conversation-list-item-time", formatConversationTime(conversation.lastMessageAt)),
  );
  const bottomLine = createElementWithText("span", "conversation-list-item-bottom");
  bottomLine.append(createElementWithText("span", "conversation-list-item-preview", describeLastMessage(conversation.lastMessage)));
  if (hasUnreadMessages) {
    const unreadBadge = createElementWithText("span", "counter-badge", String(conversation.unreadMessageCount));
    unreadBadge.setAttribute("aria-label", `${conversation.unreadMessageCount} non lu(s)`);
    bottomLine.append(unreadBadge);
  }
  const textBlock = createElementWithText("span", "conversation-list-item-text");
  textBlock.append(topLine, bottomLine);
  openButton.append(createAvatar(otherUsername), textBlock);
  openButton.addEventListener("click", () => openConversationThread(conversation.id, otherUsername));
  listItem.append(openButton);
  return listItem;
}

// --- Recherche d'un collègue -------------------------------------------------

let contactSearchTimer = null;
contactSearchForm.elements.search.addEventListener("input", () => {
  clearTimeout(contactSearchTimer);
  contactSearchTimer = setTimeout(searchContacts, 250);
});
contactSearchForm.addEventListener("submit", (submitEvent) => {
  submitEvent.preventDefault();
  searchContacts();
});

async function searchContacts() {
  const searchText = contactSearchForm.elements.search.value.trim();
  const isStale = () => contactSearchForm.elements.search.value.trim() !== searchText;
  if (!searchText) {
    contactResults.hidden = true;
    return;
  }
  try {
    const { contacts } = await requestJson(`/api/messaging/contacts?${new URLSearchParams({ search: searchText })}`);
    if (isStale()) return; // une frappe plus récente a sa propre réponse
    contactResults.replaceChildren(
      ...contacts.map((contact) => {
        const listItem = document.createElement("li");
        const startButton = createElementWithText("button", "contact-result-item");
        startButton.type = "button";
        startButton.append(createAvatar(contact.username, { sizeClassName: "avatar-small" }), createElementWithText("span", "", contact.username));
        startButton.addEventListener("click", () => startConversationWith(contact));
        listItem.append(startButton);
        return listItem;
      }),
    );
    if (contacts.length === 0) {
      contactResults.replaceChildren(createElementWithText("li", "muted contact-result-item", "Aucun résultat"));
    }
    contactResults.hidden = false;
  } catch (error) {
    showThreadError(error.message);
  }
}

async function startConversationWith(contact) {
  try {
    const { conversationId } = await requestJson("/api/messaging/conversations", {
      method: "POST",
      body: { participantTechnicianId: contact.technicianId },
    });
    contactSearchForm.reset();
    contactResults.hidden = true;
    await openConversationThread(conversationId, contact.username);
    await reloadConversationList();
  } catch (error) {
    showThreadError(error.message);
  }
}

// --- Fil de la conversation ouverte --------------------------------------------

async function openConversationThread(conversationId, otherUsername) {
  setReadingConversation(null);
  if (conversationId !== openConversation.conversationId) {
    // Photos et vocal préparés pour l'ancienne conversation : abandonnés, jamais envoyés à la mauvaise personne.
    clearPendingImages();
    discardVoice();
    const textArea = messageComposer.elements.text;
    if (openConversation.conversationId) draftsByConversationId.set(openConversation.conversationId, textArea.value);
    textArea.value = draftsByConversationId.get(conversationId) ?? "";
  }
  openConversation.conversationId = conversationId;
  openConversation.lastDisplayedMessageId = 0;
  openConversation.lastDisplayedDay = null;
  threadTitle.textContent = otherUsername;
  threadAvatar.replaceChildren(createAvatar(otherUsername));
  threadHeader.hidden = false;
  threadEmptyState.hidden = true;
  // Messages pas encore partis (ou en échec) : toujours là quand on revient dans la conversation.
  messageList.replaceChildren(...undeliveredJobs.filter((job) => job.conversationId === conversationId).map((job) => job.bubble));
  followsLastMessage = true;
  showThreadError("");
  messageComposer.hidden = false;
  fitComposerToText();
  updateComposerMode();
  messagingLayout.dataset.view = "thread";
  const pageUrl = new URL(window.location.href);
  pageUrl.searchParams.set("conversationId", String(conversationId));
  window.history.replaceState(null, "", pageUrl);
  await fetchNewMessages();
  messageComposer.elements.text.focus();
  acknowledgeVisibleMessages();
}

async function fetchNewMessages() {
  const { conversationId, lastDisplayedMessageId } = openConversation;
  if (!conversationId) {
    return;
  }
  if (openConversation.isPolling) {
    // Message signalé pendant une lecture en cours : on relira juste après.
    openConversation.fetchRequested = true;
    return;
  }
  openConversation.isPolling = true;
  try {
    const cursor = lastDisplayedMessageId > 0 ? `?after=${lastDisplayedMessageId}` : "";
    const { messages } = await requestJson(`/api/messaging/conversations/${conversationId}/messages${cursor}`);
    clearPollingError();
    // La conversation a pu changer pendant la requête : on ignore une réponse périmée.
    if (conversationId === openConversation.conversationId) {
      appendMessages(messages);
      acknowledgeVisibleMessages();
    }
  } catch (error) {
    showPollingError(error);
  } finally {
    openConversation.isPolling = false;
    if (openConversation.fetchRequested) {
      openConversation.fetchRequested = false;
      fetchNewMessages();
    }
  }
}

function appendMessages(messages) {
  const newMessages = messages.filter((message) => message.id > openConversation.lastDisplayedMessageId);
  if (newMessages.length === 0) {
    return;
  }
  // Bulles « Envoi… » dont le message confirmé arrive ici : remplacées par lui.
  for (const job of undeliveredJobs.filter((job) => job.confirmedMessageId && job.confirmedMessageId <= newMessages.at(-1).id
    && job.conversationId === openConversation.conversationId)) {
    forgetJob(job);
  }
  // Les messages confirmés passent AVANT ceux qui sont encore en cours d'envoi (toujours en bas).
  const firstOutgoingBubble = messageList.querySelector(".is-pending, .is-failed");
  for (const message of newMessages) {
    const messageDay = new Date(message.createdAt).toDateString();
    if (messageDay !== openConversation.lastDisplayedDay) {
      messageList.insertBefore(createElementWithText("li", "message-day-separator", formatDayLabel(message.createdAt)), firstOutgoingBubble);
      openConversation.lastDisplayedDay = messageDay;
    }
    messageList.insertBefore(createMessageBubble(message), firstOutgoingBubble);
  }
  openConversation.lastDisplayedMessageId = newMessages.at(-1).id;
  if (followsLastMessage || newMessages.some((message) => message.isOwnMessage)) {
    scrollToLastMessage();
  }
  showThreadError("");
  acknowledgeVisibleMessages();
}

/** Un message chargé n'est pas forcément lu : onglet actif, fil visible et bas du fil atteint. */
async function acknowledgeVisibleMessages() {
  const { conversationId, lastDisplayedMessageId } = openConversation;
  const reading = conversationId && !document.hidden && document.hasFocus()
    && !document.querySelector("dialog[open]") && messageList.getClientRects().length > 0
    && messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
  setReadingConversation(reading ? conversationId : null);
  if (!reading || !lastDisplayedMessageId || readReceiptPending
    || lastDisplayedMessageId <= (acknowledgedMessages.get(conversationId) ?? 0)) return;
  readReceiptPending = true;
  let isAcknowledged = false;
  try {
    await requestJson(`/api/messaging/conversations/${conversationId}/read`, {
      method: "POST",
      body: { lastReadMessageId: lastDisplayedMessageId },
    });
    acknowledgedMessages.set(conversationId, lastDisplayedMessageId);
    isAcknowledged = true;
    window.dispatchEvent(new Event("main-app:messages-read"));
    reloadConversationList();
  } catch {
    // Réessayer au prochain polling / retour sur le fil, sans effacer le badge localement.
  } finally {
    readReceiptPending = false;
  }
  // Un message arrivé pendant cet accusé est lu lui aussi.
  if (isAcknowledged) acknowledgeVisibleMessages();
}

messageList.addEventListener("scroll", () => {
  const distanceToBottom = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight;
  if (distanceToBottom < 60) followsLastMessage = true;
  else if (messageList.scrollTop < lastScrollTop - 1) followsLastMessage = false; // remontée volontaire
  lastScrollTop = messageList.scrollTop;
  acknowledgeVisibleMessages();
});
// Une photo ne prend sa hauteur qu'une fois chargée : le fil reste en bas s'il y était.
messageList.addEventListener("load", () => {
  if (followsLastMessage) scrollToLastMessage();
}, true);
document.addEventListener("visibilitychange", acknowledgeVisibleMessages);
document.addEventListener("focusin", acknowledgeVisibleMessages);
window.addEventListener("focus", acknowledgeVisibleMessages);
window.addEventListener("blur", () => setReadingConversation(null));
window.addEventListener("resize", acknowledgeVisibleMessages);

function createMessageBubble(message) {
  const bubble = createElementWithText("li", message.isOwnMessage ? "message-bubble message-bubble-own" : "message-bubble");
  if (message.attachment?.mediaType.startsWith("image/")) {
    const image = document.createElement("img");
    image.className = "message-image";
    image.src = message.attachment.url; // URL construite par le serveur, même origine
    image.alt = message.text || `Photo de ${message.sender.username}`;
    image.loading = "lazy";
    image.decoding = "async";
    // Pour la visionneuse : qui l'a envoyée, quand, et sa légende.
    image.dataset.viewerInfo = `${message.isOwnMessage ? "Vous" : message.sender.username} · ${formatDayLabel(message.createdAt)} à ${formatTime(message.createdAt)}`;
    image.dataset.viewerCaption = message.text ?? "";
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.addEventListener("click", () => openImageViewer(image));
    image.addEventListener("keydown", (keyboardEvent) => {
      if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
        keyboardEvent.preventDefault();
        openImageViewer(image);
      }
    });
    bubble.append(image);
  }
  if (message.attachment?.mediaType.startsWith("audio/")) {
    const audioPlayer = document.createElement("audio");
    audioPlayer.className = "message-audio";
    audioPlayer.controls = true;
    audioPlayer.preload = "metadata";
    audioPlayer.src = message.attachment.url;
    bubble.append(audioPlayer);
  }
  if (message.text) {
    bubble.append(createElementWithText("p", "message-text", message.text));
  }
  // Conversation à deux : le côté de la bulle dit déjà qui écrit, l'heure suffit.
  const messageTime = createElementWithText("time", "message-meta", formatTime(message.createdAt));
  messageTime.dateTime = message.createdAt;
  bubble.append(messageTime);
  return bubble;
}

// --- Envoi : file d'attente, affichage immédiat ----------------------------------
//
// Comme WhatsApp : le message apparaît TOUT DE SUITE dans le fil, avec
// « Envoi… » ; il part en arrière-plan (dans l'ordre), puis est remplacé par
// le message confirmé par le serveur. En cas d'échec, la bulle reste avec
// « Non envoyé · Réessayer ».

/** Envois pas encore confirmés : { conversationId, kind: "text"|"image"|"audio", text, file, previewUrl, bubble, status }. */
const outbox = [];
/** Tous les messages pas encore affichés par le serveur : en attente, en cours ou en échec. */
const undeliveredJobs = [];

function forgetJob(job) {
  const index = undeliveredJobs.indexOf(job);
  if (index >= 0) undeliveredJobs.splice(index, 1);
  job.bubble.remove();
  if (job.previewUrl) URL.revokeObjectURL(job.previewUrl);
}

// Quitter la page perdrait ces messages : le navigateur demande confirmation.
window.addEventListener("beforeunload", (event) => {
  if (undeliveredJobs.some((job) => !job.confirmedMessageId)) event.preventDefault();
});
let outboxIsRunning = false;

function createOutgoingBubble(job) {
  const bubble = createElementWithText("li", "message-bubble message-bubble-own is-pending");
  if (job.kind === "image") {
    const image = document.createElement("img");
    image.className = "message-image";
    image.src = job.previewUrl;
    image.alt = job.text || "Photo en cours d'envoi";
    bubble.append(image);
  }
  if (job.kind === "audio") {
    const audioPlayer = document.createElement("audio");
    audioPlayer.className = "message-audio";
    audioPlayer.controls = true;
    audioPlayer.src = job.previewUrl;
    bubble.append(audioPlayer);
  }
  if (job.text) {
    bubble.append(createElementWithText("p", "message-text", job.text));
  }
  job.status = createElementWithText("span", "message-meta message-status");
  job.status.append(createIcon("clock"), createElementWithText("span", "", "Envoi…"));
  bubble.append(job.status);
  return bubble;
}

function queueOutgoingMessage(job) {
  job.bubble = createOutgoingBubble(job);
  messageList.append(job.bubble);
  scrollToLastMessage();
  undeliveredJobs.push(job);
  outbox.push(job);
  runOutbox();
}

async function deliverOutgoingMessage(job) {
  let message;
  if (job.kind === "text") {
    ({ message } = await requestJson(`/api/messaging/conversations/${job.conversationId}/messages`, {
      method: "POST",
      body: { text: job.text },
    }));
  } else {
    const formData = new FormData();
    if (job.text?.trim()) {
      formData.append("caption", job.text);
    }
    const fileToSend = job.kind === "image" ? await prepareImageForUpload(job.file) : job.file;
    formData.append("file", fileToSend, job.kind === "image" ? "photo" : "message-vocal");
    ({ message } = await requestJson(`/api/messaging/conversations/${job.conversationId}/attachments`, {
      method: "POST",
      body: formData,
    }));
  }
  job.confirmedMessageId = message.id;
  if (job.conversationId === openConversation.conversationId) {
    // Relu depuis le serveur plutôt qu'affiché directement : un message du
    // collègue enregistré juste avant celui-ci serait sinon sauté.
    fetchNewMessages();
  } else {
    forgetJob(job);
  }
  scheduleConversationListReload(); // aperçu du dernier message à jour
}

async function runOutbox() {
  if (outboxIsRunning) {
    return;
  }
  outboxIsRunning = true;
  while (outbox.length > 0) {
    const job = outbox.shift();
    try {
      await deliverOutgoingMessage(job);
    } catch (error) {
      markOutgoingMessageFailed(job, error);
    }
  }
  outboxIsRunning = false;
}

function markOutgoingMessageFailed(job, error) {
  if (job.conversationId === openConversation.conversationId) showThreadError(error.message);
  job.bubble.classList.replace("is-pending", "is-failed");
  const retryButton = createElementWithText("button", "message-retry-button");
  retryButton.type = "button";
  retryButton.append(createIcon("refresh"), createElementWithText("span", "", "Non envoyé · Réessayer"));
  retryButton.addEventListener("click", () => {
    job.bubble.classList.replace("is-failed", "is-pending");
    job.status.replaceChildren(createIcon("clock"), createElementWithText("span", "", "Envoi…"));
    showThreadError("");
    outbox.push(job);
    runOutbox();
  });
  job.status.replaceChildren(retryButton);
}

/**
 * Bouton « Envoyer » (ou Entrée) : chaque photo en attente devient un message
 * (le texte sert de légende à la première) ; sans photo, un message texte.
 * La zone de saisie se vide aussitôt : on peut écrire la suite pendant l'envoi.
 */
function submitComposer() {
  const textArea = messageComposer.elements.text;
  const text = textArea.value;
  const conversationId = openConversation.conversationId;
  if (!conversationId || (!text.trim() && pendingImages.length === 0)) {
    return;
  }
  if (pendingImages.length > 0) {
    // Les vignettes passent dans la file : leur adresse d'aperçu sera libérée après l'envoi.
    const imagesToSend = pendingImages.splice(0);
    renderImagePreviews();
    imagesToSend.forEach((pendingImage, index) =>
      queueOutgoingMessage({ conversationId, kind: "image", file: pendingImage.file, previewUrl: pendingImage.previewUrl, text: index === 0 ? text : "" }),
    );
  } else {
    queueOutgoingMessage({ conversationId, kind: "text", text });
  }
  textArea.value = "";
  showThreadError("");
  fitComposerToText();
  updateComposerMode();
  textArea.focus();
}

/** La zone de saisie grandit avec le texte (jusqu'au max-height du CSS), puis défile. */
function fitComposerToText() {
  const textArea = messageComposer.elements.text;
  textArea.style.height = "auto";
  textArea.style.height = `${textArea.scrollHeight}px`;
}

/**
 * Les trois boutons (pièce jointe, micro, envoyer) restent toujours visibles ;
 * Envoyer est grisé tant qu'il n'y a rien à envoyer. Pendant un message
 * vocal, la barre d'enregistrement remplace la saisie.
 */
function updateComposerMode() {
  const hasContent = messageComposer.elements.text.value.trim().length > 0 || pendingImages.length > 0;
  const voiceIsActive = Boolean(voiceRecording || recordedVoice);
  composerRow.hidden = voiceIsActive;
  imagePreviews.hidden = voiceIsActive || pendingImages.length === 0;
  voiceBar.hidden = !voiceIsActive;
  sendButton.classList.toggle("is-empty", !hasContent);
}

messageComposer.elements.text.addEventListener("input", () => {
  fitComposerToText();
  updateComposerMode();
});

messageComposer.addEventListener("submit", (submitEvent) => {
  submitEvent.preventDefault();
  submitComposer();
});
// Entrée envoie ; Maj + Entrée va à la ligne.
messageComposer.elements.text.addEventListener("keydown", (keyboardEvent) => {
  if (keyboardEvent.key === "Enter" && !keyboardEvent.shiftKey && !keyboardEvent.isComposing) {
    keyboardEvent.preventDefault();
    submitComposer();
  }
});

// --- Photos : aperçu avant l'envoi ----------------------------------------------

let nextPendingImageId = 1;

imageInput.addEventListener("change", () => {
  const pickedFiles = [...imageInput.files];
  imageInput.value = ""; // la même photo pourra être rechoisie
  const freePlaces = MAXIMUM_PENDING_IMAGES - pendingImages.length;
  if (pickedFiles.length > freePlaces) {
    showThreadError(`${MAXIMUM_PENDING_IMAGES} photos au maximum par envoi.`);
  }
  for (const file of pickedFiles.slice(0, Math.max(0, freePlaces))) {
    pendingImages.push({ id: nextPendingImageId++, file, previewUrl: URL.createObjectURL(file) });
  }
  renderImagePreviews();
  updateComposerMode();
  messageComposer.elements.text.focus();
});

function renderImagePreviews() {
  imagePreviews.replaceChildren(
    ...pendingImages.map((pendingImage, index) => {
      const item = createElementWithText("li", "composer-preview");
      const image = document.createElement("img");
      image.src = pendingImage.previewUrl;
      image.alt = `Photo ${index + 1} à envoyer`;
      // Format que le navigateur ne sait pas afficher (ex. HEIC) : une vignette neutre, l'envoi reste possible.
      image.addEventListener("error", () => item.classList.add("composer-preview-unreadable"), { once: true });
      const removeButton = createElementWithText("button", "composer-preview-remove");
      removeButton.type = "button";
      removeButton.setAttribute("aria-label", `Retirer la photo ${index + 1}`);
      removeButton.title = "Retirer";
      removeButton.append(createIcon("close"));
      removeButton.addEventListener("click", async () => {
        if (!(await confirmDeletion({ title: "Retirer cette photo ?", message: "Elle ne sera pas envoyée." }))) return;
        removePendingImage(pendingImage.id);
        updateComposerMode();
      });
      item.append(image, removeButton);
      return item;
    }),
  );
}

function removePendingImage(pendingImageId) {
  const index = pendingImages.findIndex((pendingImage) => pendingImage.id === pendingImageId);
  if (index >= 0) {
    URL.revokeObjectURL(pendingImages[index].previewUrl);
    pendingImages.splice(index, 1);
    renderImagePreviews();
  }
}

function clearPendingImages() {
  for (const pendingImage of pendingImages) URL.revokeObjectURL(pendingImage.previewUrl);
  pendingImages.length = 0;
  renderImagePreviews();
}

/**
 * Photo de téléphone (souvent 4 à 12 Mo) : réduite à 1600 px et recompressée
 * en JPEG avant l'envoi, donc rapide et sous la taille maximale. Le serveur
 * la ré-encode de toute façon. Si le navigateur ne sait pas la lire (HEIC…),
 * le fichier part tel quel et le serveur décide.
 */
async function prepareImageForUpload(file) {
  if (file.type === "image/gif" || typeof createImageBitmap !== "function") {
    return file;
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const scale = Math.min(1, MAXIMUM_IMAGE_SIDE_PIXELS / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= COMPRESS_IMAGES_ABOVE_BYTES) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff"; // une image transparente ne devient pas noire en JPEG
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const compressedImage = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", IMAGE_JPEG_QUALITY));
  return compressedImage && compressedImage.size < file.size ? compressedImage : file;
}

// --- Message vocal : enregistrer, arrêter, écouter, puis envoyer -----------------

function formatDuration(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

let microphoneIsOpening = false; // second clic pendant l'autorisation du micro

async function startVoiceRecording() {
  if (voiceRecording || recordedVoice || microphoneIsOpening) {
    return;
  }
  if (!window.isSecureContext) {
    showThreadError("Le micro n'est disponible que si l'application est ouverte par une adresse sécurisée (https).");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    showThreadError("L'enregistrement vocal n'est pas disponible sur ce navigateur.");
    return;
  }
  let microphoneStream;
  microphoneIsOpening = true;
  try {
    microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    showThreadError("Micro inaccessible : autorisez le micro pour ce site.");
    return;
  } finally {
    microphoneIsOpening = false;
  }
  showThreadError("");
  const mimeType = VOICE_RECORDING_MEDIA_TYPES.find((candidate) => MediaRecorder.isTypeSupported(candidate));
  const mediaRecorder = new MediaRecorder(microphoneStream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: VOICE_BITS_PER_SECOND });
  const recording = { mediaRecorder, chunks: [], startedAt: Date.now(), discarded: false, timerInterval: null, stopTimer: null };
  mediaRecorder.addEventListener("dataavailable", (dataEvent) => {
    if (dataEvent.data.size > 0) recording.chunks.push(dataEvent.data);
  });
  mediaRecorder.addEventListener("stop", () => {
    microphoneStream.getTracks().forEach((track) => track.stop());
    clearInterval(recording.timerInterval);
    clearTimeout(recording.stopTimer);
    voiceRecording = null;
    const voiceBlob = new Blob(recording.chunks, { type: mediaRecorder.mimeType || mimeType || "audio/webm" });
    if (!recording.discarded && voiceBlob.size > 0) {
      recordedVoice = { blob: voiceBlob, previewUrl: URL.createObjectURL(voiceBlob) };
      voicePreview.src = recordedVoice.previewUrl;
    }
    renderVoiceBar();
  });
  mediaRecorder.start();
  recording.timerInterval = setInterval(() => {
    voiceTimer.textContent = formatDuration(Date.now() - recording.startedAt);
  }, 250);
  recording.stopTimer = setTimeout(stopVoiceRecording, MAXIMUM_VOICE_MESSAGE_MILLISECONDS);
  voiceRecording = recording;
  voiceTimer.textContent = "0:00";
  renderVoiceBar();
}

/** Arrête le micro ; l'enregistrement s'affiche ensuite pour être écouté avant l'envoi. */
function stopVoiceRecording() {
  if (voiceRecording?.mediaRecorder.state === "recording") {
    voiceRecording.mediaRecorder.stop();
  }
}

/** Poubelle : abandonne l'enregistrement en cours ou celui qui attend d'être envoyé. */
function discardVoice() {
  if (voiceRecording) {
    voiceRecording.discarded = true;
    stopVoiceRecording();
    return;
  }
  if (recordedVoice) {
    voicePreview.removeAttribute("src");
    voicePreview.load();
    URL.revokeObjectURL(recordedVoice.previewUrl);
    recordedVoice = null;
  }
  renderVoiceBar();
}

function sendRecordedVoice() {
  if (!recordedVoice || !openConversation.conversationId) {
    return;
  }
  // Le vocal passe dans la file d'envoi : il s'affiche aussitôt, son aperçu est libéré après l'envoi.
  queueOutgoingMessage({
    conversationId: openConversation.conversationId,
    kind: "audio",
    file: recordedVoice.blob,
    previewUrl: recordedVoice.previewUrl,
    text: "",
  });
  voicePreview.removeAttribute("src");
  voicePreview.load();
  recordedVoice = null;
  renderVoiceBar();
}

function renderVoiceBar() {
  const isRecording = Boolean(voiceRecording);
  voiceRecordingState.hidden = !isRecording;
  voiceStopButton.hidden = !isRecording;
  voicePreview.hidden = isRecording || !recordedVoice;
  voiceSendButton.hidden = isRecording || !recordedVoice;
  updateComposerMode();
}

recordVoiceButton.addEventListener("click", startVoiceRecording);
voiceStopButton.addEventListener("click", stopVoiceRecording);
voiceDeleteButton.addEventListener("click", async () => {
  // Suppression confirmée en glissant ; l'enregistrement en cours continue tant que rien n'est décidé.
  if (await confirmDeletion({ title: "Supprimer ce message vocal ?", message: "Il ne sera pas envoyé." })) discardVoice();
});
voiceSendButton.addEventListener("click", sendRecordedVoice);

// --- Visionneuse de photos (comme WhatsApp) ----------------------------------------

const imageViewer = document.querySelector("[data-image-viewer]");
const imageViewerImage = document.querySelector("[data-image-viewer-image]");
const imageViewerInfo = document.querySelector("[data-image-viewer-info]");
const imageViewerCaption = document.querySelector("[data-image-viewer-caption]");
const imageViewerDownload = document.querySelector("[data-image-viewer-download]");
const imageViewerPrevious = document.querySelector("[data-image-viewer-previous]");
const imageViewerNext = document.querySelector("[data-image-viewer-next]");
let viewerImages = [];
let viewerIndex = 0;

/** Ouvre la photo en plein écran ; les flèches passent aux autres photos de la conversation. */
function openImageViewer(clickedImage) {
  viewerImages = [...messageList.querySelectorAll(".message-bubble:not(.is-pending, .is-failed) .message-image")];
  viewerIndex = Math.max(0, viewerImages.indexOf(clickedImage));
  showViewerImage();
  if (!imageViewer.open) {
    imageViewer.showModal();
  }
}

function showViewerImage() {
  const sourceImage = viewerImages[viewerIndex];
  if (!sourceImage) {
    return;
  }
  imageViewerImage.src = sourceImage.src; // déjà en cache : affichage instantané
  imageViewerImage.alt = sourceImage.alt;
  imageViewerInfo.textContent = sourceImage.dataset.viewerInfo ?? "";
  imageViewerCaption.textContent = sourceImage.dataset.viewerCaption ?? "";
  imageViewerCaption.hidden = !sourceImage.dataset.viewerCaption;
  imageViewerDownload.href = sourceImage.src;
  imageViewerPrevious.hidden = viewerIndex === 0;
  imageViewerNext.hidden = viewerIndex >= viewerImages.length - 1;
}

function moveViewer(step) {
  const nextIndex = viewerIndex + step;
  if (nextIndex >= 0 && nextIndex < viewerImages.length) {
    viewerIndex = nextIndex;
    showViewerImage();
  }
}

imageViewerPrevious.addEventListener("click", () => moveViewer(-1));
imageViewerNext.addEventListener("click", () => moveViewer(1));
document.querySelector("[data-image-viewer-close]").addEventListener("click", () => imageViewer.close());
imageViewer.addEventListener("keydown", (keyboardEvent) => {
  if (keyboardEvent.key === "ArrowLeft") moveViewer(-1);
  if (keyboardEvent.key === "ArrowRight") moveViewer(1);
});
// Toucher le fond (hors photo et boutons) ferme, comme sur téléphone.
imageViewer.addEventListener("click", (clickEvent) => {
  if (clickEvent.target === imageViewer || clickEvent.target.matches("[data-image-viewer-stage]")) {
    imageViewer.close();
  }
});
// Glisser vers la gauche ou la droite sur téléphone : photo suivante ou précédente.
let viewerTouchStartX = null;
imageViewer.addEventListener("touchstart", (touchEvent) => {
  viewerTouchStartX = touchEvent.touches.length === 1 ? touchEvent.touches[0].clientX : null;
}, { passive: true });
imageViewer.addEventListener("touchend", (touchEvent) => {
  if (viewerTouchStartX === null) return;
  const horizontalDistance = touchEvent.changedTouches[0].clientX - viewerTouchStartX;
  viewerTouchStartX = null;
  if (Math.abs(horizontalDistance) > 50) moveViewer(horizontalDistance < 0 ? 1 : -1);
});
imageViewer.addEventListener("close", () => {
  imageViewerImage.removeAttribute("src");
  acknowledgeVisibleMessages();
});

// --- Réception : canal ouvert, et polling de secours ------------------------------

let conversationListReloadTimer = null;
/** Plusieurs événements rapprochés : une seule relecture de la liste. */
function scheduleConversationListReload() {
  clearTimeout(conversationListReloadTimer);
  conversationListReloadTimer = setTimeout(reloadConversationList, 300);
}

function startPolling() {
  // Le canal ouvert prévient aussitôt ; le polling ne sert que s'il est coupé
  // (toutes les 3 s), et sinon de filet de sécurité (toutes les 30 s).
  let pollTick = 0;
  setInterval(() => {
    if (document.hidden) {
      return;
    }
    pollTick += 1;
    const streamIsConnected = isMessagingStreamConnected();
    if (!streamIsConnected || pollTick % 10 === 0) {
      fetchNewMessages();
    }
    if (streamIsConnected ? pollTick % 20 === 0 : pollTick % 4 === 0) {
      reloadConversationList();
    }
  }, OPEN_CONVERSATION_POLL_MILLISECONDS);
  window.addEventListener("main-app:messaging-event", (messagingEvent) => {
    const { type, conversationId } = messagingEvent.detail ?? {};
    if (type === "ready" || (type === "message" && conversationId === openConversation.conversationId)) {
      fetchNewMessages();
    }
    scheduleConversationListReload();
  });
  // Retour sur l'onglet : rattrapage immédiat, sans attendre le prochain cycle.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      fetchNewMessages();
      reloadConversationList();
    }
  });
}

document.querySelector("[data-back-to-list]").addEventListener("click", () => {
  messagingLayout.dataset.view = "list";
  setReadingConversation(null);
});

// Lien direct vers une conversation (?conversationId=) : rouverte au chargement de la page.
await reloadConversationList();
const conversationIdFromUrl = Number(new URLSearchParams(window.location.search).get("conversationId"));
if (Number.isInteger(conversationIdFromUrl) && conversationIdFromUrl > 0) {
  const listedConversation = lastLoadedConversations.find((conversation) => conversation.id === conversationIdFromUrl);
  await openConversationThread(conversationIdFromUrl, listedConversation?.otherParticipant?.username ?? "Conversation");
  await reloadConversationList();
}
updateComposerMode();
startPolling();

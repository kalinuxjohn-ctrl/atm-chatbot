/**
 * Page Messagerie.
 *
 * - Envoi : POST au backend (texte, photos avec aperçu avant l'envoi,
 *   message vocal enregistré puis écouté avant l'envoi).
 * - Réception : canal ouvert (Server-Sent Events, ouvert par
 *   messageNotifications.js) qui prévient dès qu'un message arrive ; la page
 *   va alors le chercher (?after= dernier id affiché). Polling de secours :
 *   toutes les 3 s si le canal est coupé, toutes les 30 s sinon.
 * - Comme WhatsApp : répondre à un message, réagir, transférer, supprimer, coches
 *   envoyé / reçu / lu, « écrit… », en ligne, recherche, médias, appel.
 * - Anti-XSS : chaque texte est inséré avec textContent. Un message
 *   « <script>…</script> » s'affiche tel quel, en caractères ; les emojis aussi.
 */

import { requestJson } from "/shared/js/apiClient.js";
import { currentUserPromise } from "/shared/js/connectedPageShell.js";
import { createAvatar, createElementWithText, formatDateTime, formatDayLabel, formatTime } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { openCamera, usesTouchCamera } from "/shared/js/cameraCapture.js";
import { confirmDeletion } from "/shared/js/confirmationDialog.js";
import { isMessagingStreamConnected, setReadingConversation } from "/shared/js/messageNotifications.js";
import { openForwardDialog } from "./forwardDialog.js";
import { closeMediaGallery, openMediaGallery } from "./mediaGallery.js";
import { excerptAround, writeHighlighted } from "./searchHighlight.js";
import { closeMessageMenu, listenToMessageGestures, openMessageMenu } from "./messageMenu.js";

const OPEN_CONVERSATION_POLL_MILLISECONDS = 3_000;
const MAXIMUM_VOICE_MESSAGE_MILLISECONDS = 2 * 60 * 1000;
const MAXIMUM_PENDING_IMAGES = 10;
// Comme WhatsApp : photos réduites à 1600 px, JPEG qualité 0,8 (souvent 150 à 400 Ko au lieu de 3 à 12 Mo).
const MAXIMUM_IMAGE_SIDE_PIXELS = 1600;
const IMAGE_JPEG_QUALITY = 0.8;
const COMPRESS_IMAGES_ABOVE_BYTES = 300 * 1024;
// Voix en Opus à 32 kbit/s : environ 240 Ko par minute, net pour la parole.
const VOICE_BITS_PER_SECOND = 32_000;
const TYPING_SIGNAL_INTERVAL_MILLISECONDS = 3_000;
const TYPING_DISPLAY_MILLISECONDS = 5_000;
// Format d'enregistrement préféré, selon ce que le navigateur sait produire.
const VOICE_RECORDING_MEDIA_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4", "audio/webm"];

const messagingLayout = document.querySelector("[data-messaging-layout]");
const conversationList = document.querySelector("[data-conversation-list]");
const conversationListEmpty = document.querySelector("[data-conversation-list-empty]");
const contactSearchForm = document.querySelector("[data-contact-search-form]");
const searchResults = document.querySelector("[data-search-results]");
const contactResults = document.querySelector("[data-contact-results]");
const messageResultsTitle = document.querySelector("[data-message-results-title]");
const messageResults = document.querySelector("[data-message-results]");
const threadHeader = document.querySelector("[data-thread-header]");
const threadAvatar = document.querySelector("[data-thread-avatar]");
const threadTitle = document.querySelector("[data-thread-title]");
const threadPresence = document.querySelector("[data-thread-presence]");
const callPeerButton = document.querySelector("[data-call-peer]");
const threadSearch = document.querySelector("[data-thread-search]");
const threadSearchCount = document.querySelector("[data-thread-search-count]");
const jumpToBottomButton = document.querySelector("[data-jump-to-bottom]");
const jumpCount = document.querySelector("[data-jump-count]");
const composerReply = document.querySelector("[data-composer-reply]");
const composerReplyQuote = document.querySelector("[data-composer-reply-quote]");
const threadEmptyState = document.querySelector("[data-thread-empty-state]");
const messageList = document.querySelector("[data-message-list]");
const threadError = document.querySelector("[data-thread-error]");
const messageComposer = document.querySelector("[data-message-composer]");
const composerRow = document.querySelector("[data-composer-row]");
const imageInput = document.querySelector("[data-image-input]");
const cameraInput = document.querySelector("[data-camera-input]");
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
  hasOlder: false,
  isLoadingOlder: false,
  runningFetch: null,
  fetchRequested: false,
  peer: null, // l'autre personne : en ligne, vu à, dernier message reçu et lu
  replyTo: null, // message auquel on est en train de répondre
};
/** Messages affichés : id -> { message, bubble }. */
const displayedMessages = new Map();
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
let draftsStorageKey = null;
/** conversationId -> minuterie d'affichage de « écrit… ». */
const typingTimers = new Map();
let lastTypingSignalAt = 0;
let unseenMessageCount = 0; // arrivés pendant qu'on lit plus haut
/** Le fil suit le dernier message tant que l'utilisateur n'a pas remonté lui-même. */
let followsLastMessage = true;
let lastScrollTop = 0;

/** Brouillons gardés dans l'onglet : passer un appel ou changer de page ne les efface pas. */
function storeDraft(conversationId, text) {
  if (text) draftsByConversationId.set(conversationId, text);
  else draftsByConversationId.delete(conversationId);
  if (!draftsStorageKey) return;
  try {
    window.sessionStorage.setItem(draftsStorageKey, JSON.stringify([...draftsByConversationId]));
  } catch { /* Stockage indisponible : brouillons gardés en mémoire seulement. */ }
}

async function restoreDrafts() {
  const user = await currentUserPromise.catch(() => null);
  if (!user?.technicianId) return;
  draftsStorageKey = `messaging-drafts:${user.technicianId}`;
  try {
    for (const [conversationId, text] of JSON.parse(window.sessionStorage.getItem(draftsStorageKey)) ?? []) {
      draftsByConversationId.set(conversationId, text);
    }
  } catch { /* Brouillons illisibles : ignorés. */ }
}

function scrollToLastMessage() {
  followsLastMessage = true;
  unseenMessageCount = 0;
  messageList.scrollTop = messageList.scrollHeight;
  lastScrollTop = messageList.scrollTop;
  updateJumpButton();
}

/** Bouton « derniers messages » : visible dès qu'on a remonté le fil, avec le nombre de nouveaux. */
function updateJumpButton() {
  const distanceToBottom = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight;
  if (distanceToBottom < 60) unseenMessageCount = 0;
  jumpToBottomButton.hidden = !openConversation.conversationId || distanceToBottom < 200;
  jumpCount.textContent = String(unseenMessageCount);
  jumpCount.hidden = unseenMessageCount === 0;
}
jumpToBottomButton.addEventListener("click", scrollToLastMessage);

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
  if (lastMessage.isDeleted) {
    return lastMessage.isOwnMessage ? "Vous avez supprimé ce message" : "Ce message a été supprimé";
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
  const isTyping = typingTimers.has(conversation.id);
  if (!isTyping && conversation.lastMessage?.isOwnMessage && !conversation.lastMessage.isDeleted) {
    bottomLine.append(createDeliveryTicks(conversation.lastMessage.deliveryStatus));
  }
  bottomLine.append(createElementWithText(
    "span",
    isTyping ? "conversation-list-item-preview is-typing" : "conversation-list-item-preview",
    isTyping ? "écrit…" : describeLastMessage(conversation.lastMessage),
  ));
  if (hasUnreadMessages) {
    const unreadBadge = createElementWithText("span", "counter-badge", String(conversation.unreadMessageCount));
    unreadBadge.setAttribute("aria-label", `${conversation.unreadMessageCount} non lu(s)`);
    bottomLine.append(unreadBadge);
  }
  const textBlock = createElementWithText("span", "conversation-list-item-text");
  textBlock.append(topLine, bottomLine);
  openButton.append(createAvatar(otherUsername, { isOnline: conversation.otherParticipant?.isOnline ?? null }), textBlock);
  openButton.addEventListener("click", () => openConversationThread(conversation.id, otherUsername));
  listItem.append(openButton);
  return listItem;
}

// --- Recherche d'un collègue ou d'un message ----------------------------------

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
    searchResults.hidden = true;
    return;
  }
  try {
    const [{ contacts }, { messages }] = await Promise.all([
      // Un nom fait 30 caractères au plus : au-delà, on ne cherche que dans les messages.
      searchText.length <= 30 ? requestJson(`/api/messaging/contacts?${new URLSearchParams({ search: searchText })}`) : { contacts: [] },
      searchText.length >= 2 ? requestJson(`/api/messaging/search?${new URLSearchParams({ search: searchText })}`) : { messages: [] },
    ]);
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
    messageResults.replaceChildren(...messages.map(createMessageResult));
    messageResultsTitle.hidden = messages.length === 0;
    messageResults.hidden = messages.length === 0;
    searchResults.hidden = false;
  } catch (error) {
    showThreadError(error.message);
  }
}

/** Message trouvé : nom du collègue, date et texte ; un clic ouvre la conversation à cet endroit. */
function createMessageResult(message) {
  const listItem = document.createElement("li");
  const button = createElementWithText("button", "conversation-list-item");
  button.type = "button";
  const otherUsername = message.otherUsername ?? "Ancien utilisateur";
  const topLine = createElementWithText("span", "conversation-list-item-top");
  topLine.append(
    createElementWithText("span", "conversation-list-item-name", otherUsername),
    createElementWithText("span", "conversation-list-item-time", formatConversationTime(message.createdAt)),
  );
  const textBlock = createElementWithText("span", "conversation-list-item-text");
  const searchText = contactSearchForm.elements.search.value.trim();
  const preview = createElementWithText("span", "conversation-list-item-preview");
  writeHighlighted(preview, `${message.isOwnMessage ? "Vous : " : ""}${excerptAround(message.text, searchText)}`, searchText);
  textBlock.append(topLine, preview);
  button.append(textBlock);
  button.addEventListener("click", async () => {
    contactSearchForm.reset();
    searchResults.hidden = true;
    await openConversationThread(message.conversationId, otherUsername);
    reloadConversationList();
    // La recherche continue dans la conversation : mot en surbrillance, flèches vers les autres résultats.
    threadSearch.hidden = false;
    threadSearch.elements.search.value = searchText;
    await searchInThread(message.id);
  });
  listItem.append(button);
  return listItem;
}

async function startConversationWith(contact) {
  try {
    const { conversationId } = await requestJson("/api/messaging/conversations", {
      method: "POST",
      body: { participantTechnicianId: contact.technicianId },
    });
    contactSearchForm.reset();
    searchResults.hidden = true;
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
    if (openConversation.conversationId) storeDraft(openConversation.conversationId, textArea.value);
    setReplyTo(null);
    closeThreadSearch();
    textArea.value = draftsByConversationId.get(conversationId) ?? "";
  }
  openConversation.conversationId = conversationId;
  openConversation.lastDisplayedMessageId = 0;
  openConversation.lastDisplayedDay = null;
  openConversation.hasOlder = false;
  openConversation.peer = null;
  displayedMessages.clear();
  unseenMessageCount = 0;
  closeMessageMenu();
  renderPeer();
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

/** Une seule lecture à la fois ; demandée pendant une lecture en cours, elle est refaite juste après. */
function fetchNewMessages() {
  openConversation.fetchRequested = true;
  openConversation.runningFetch ??= (async () => {
    while (openConversation.fetchRequested) {
      openConversation.fetchRequested = false;
      await fetchNewMessagesOnce();
    }
    openConversation.runningFetch = null;
  })();
  return openConversation.runningFetch;
}

async function fetchNewMessagesOnce() {
  const { conversationId, lastDisplayedMessageId } = openConversation;
  if (!conversationId) {
    return;
  }
  try {
    const cursor = lastDisplayedMessageId > 0 ? `?after=${lastDisplayedMessageId}` : "";
    const { messages, hasOlder, peer } = await requestJson(`/api/messaging/conversations/${conversationId}/messages${cursor}`);
    clearPollingError();
    // La conversation a pu changer pendant la requête : on ignore une réponse périmée.
    if (conversationId === openConversation.conversationId && lastDisplayedMessageId === openConversation.lastDisplayedMessageId) {
      openConversation.peer = peer;
      if (lastDisplayedMessageId === 0) openConversation.hasOlder = hasOlder;
      appendMessages(messages);
      renderOlderButton();
      renderPeer();
      acknowledgeVisibleMessages();
    }
  } catch (error) {
    showPollingError(error);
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
      messageList.insertBefore(createDaySeparator(message.createdAt), firstOutgoingBubble);
      openConversation.lastDisplayedDay = messageDay;
    }
    messageList.insertBefore(createMessageBubble(message), firstOutgoingBubble);
  }
  openConversation.lastDisplayedMessageId = newMessages.at(-1).id;
  if (newMessages.some((message) => !message.isOwnMessage)) setTyping(openConversation.conversationId, false);
  if (!followsLastMessage) unseenMessageCount += newMessages.filter((message) => !message.isOwnMessage).length;
  if (followsLastMessage || newMessages.some((message) => message.isOwnMessage)) {
    scrollToLastMessage();
  }
  updateJumpButton();
  showThreadError("");
  acknowledgeVisibleMessages();
}

// --- Messages précédents ---------------------------------------------------------

const olderItem = createElementWithText("li", "older-messages");
const olderButton = createElementWithText("button", "button button-secondary button-small");
olderButton.type = "button";
olderButton.append(createIcon("history"), createElementWithText("span", "", "Voir les messages précédents"));
olderButton.addEventListener("click", () => loadOlderMessages());
olderItem.append(olderButton);

function renderOlderButton() {
  if (openConversation.hasOlder) messageList.prepend(olderItem);
  else olderItem.remove();
}

/** Ajoute en haut du fil la page précédente (ou tout jusqu'à `fromMessageId`), sans faire bouger ce qu'on lit. */
async function loadOlderMessages(fromMessageId = null) {
  const { conversationId } = openConversation;
  const firstDisplayedMessageId = Math.min(...displayedMessages.keys());
  if (!openConversation.hasOlder || openConversation.isLoadingOlder || !Number.isFinite(firstDisplayedMessageId)) return false;
  openConversation.isLoadingOlder = true;
  olderButton.disabled = true;
  try {
    const parameters = new URLSearchParams({ before: firstDisplayedMessageId });
    if (fromMessageId) parameters.set("from", fromMessageId);
    const { messages, hasOlder } = await requestJson(`/api/messaging/conversations/${conversationId}/messages?${parameters}`);
    if (conversationId !== openConversation.conversationId || !displayedMessages.has(firstDisplayedMessageId)) return false;
    const distanceToBottom = messageList.scrollHeight - messageList.scrollTop;
    olderItem.remove();
    const nodes = [];
    let previousDay = null;
    for (const message of messages) {
      const messageDay = new Date(message.createdAt).toDateString();
      if (messageDay !== previousDay) nodes.push(createDaySeparator(message.createdAt));
      previousDay = messageDay;
      nodes.push(createMessageBubble(message));
    }
    // Le jour du premier message affiché a déjà son séparateur, plus haut maintenant.
    const firstSeparator = messageList.querySelector(".message-day-separator");
    if (firstSeparator?.dataset.day === previousDay) firstSeparator.remove();
    messageList.prepend(...nodes);
    openConversation.hasOlder = hasOlder;
    renderOlderButton();
    messageList.scrollTop = messageList.scrollHeight - distanceToBottom;
    lastScrollTop = messageList.scrollTop;
    return messages.length > 0;
  } catch (error) {
    showThreadError(error.message);
    return false;
  } finally {
    openConversation.isLoadingOlder = false;
    olderButton.disabled = false;
  }
}

/** Amène un message au milieu de l'écran et le met en évidence ; charge le fil jusqu'à lui si besoin. */
async function showMessage(messageId) {
  const { conversationId } = openConversation;
  while (!displayedMessages.has(messageId) && messageId < Math.min(...displayedMessages.keys())) {
    if (!(await loadOlderMessages(messageId))) break;
  }
  if (conversationId !== openConversation.conversationId) return;
  const bubble = displayedMessages.get(messageId)?.bubble;
  if (!bubble) {
    showThreadError("Ce message n'est plus dans la conversation.");
    return;
  }
  followsLastMessage = false;
  bubble.scrollIntoView({ block: "center" });
  bubble.classList.remove("is-highlighted");
  void bubble.offsetWidth; // relance l'animation si le message est déjà en évidence
  bubble.classList.add("is-highlighted");
}

function createDaySeparator(createdAt) {
  const separator = createElementWithText("li", "message-day-separator", formatDayLabel(createdAt));
  separator.dataset.day = new Date(createdAt).toDateString();
  return separator;
}

// --- Présence, « écrit… » et coches ------------------------------------------------

function renderPeer() {
  const { peer, conversationId } = openConversation;
  const isTyping = typingTimers.has(conversationId);
  callPeerButton.hidden = !peer;
  threadPresence.classList.toggle("is-online", isTyping || Boolean(peer?.isOnline));
  if (isTyping) threadPresence.textContent = "écrit…";
  else if (peer?.isOnline) threadPresence.textContent = "En ligne";
  else threadPresence.textContent = peer?.lastSeenAt ? `Vu ${formatDateTime(peer.lastSeenAt)}` : "";
  for (const { message, bubble } of displayedMessages.values()) {
    const ticks = message.isOwnMessage && bubble.querySelector(".message-ticks");
    if (ticks && ticks.dataset.status !== deliveryStatusOf(message)) ticks.replaceWith(createDeliveryTicks(deliveryStatusOf(message)));
  }
}

function deliveryStatusOf(message) {
  const { peer } = openConversation;
  if (message.id <= (peer?.lastReadMessageId ?? 0)) return "read";
  return message.id <= (peer?.lastDeliveredMessageId ?? 0) ? "delivered" : "sent";
}

const DELIVERY_LABELS = { sent: "Envoyé", delivered: "Reçu", read: "Lu" };

/** Une coche : envoyé ; deux : reçu ; deux bleues : lu. */
function createDeliveryTicks(status) {
  const ticks = createElementWithText("span", `message-ticks message-ticks-${status}`);
  ticks.dataset.status = status;
  ticks.title = DELIVERY_LABELS[status];
  ticks.append(createIcon(status === "sent" ? "check" : "checkDouble"), createElementWithText("span", "visually-hidden", DELIVERY_LABELS[status]));
  return ticks;
}

function setTyping(conversationId, isTyping) {
  const wasTyping = typingTimers.has(conversationId);
  clearTimeout(typingTimers.get(conversationId));
  typingTimers.delete(conversationId);
  if (isTyping) {
    typingTimers.set(conversationId, setTimeout(() => setTyping(conversationId, false), TYPING_DISPLAY_MILLISECONDS));
  }
  if (wasTyping === isTyping) return;
  if (conversationId === openConversation.conversationId) renderPeer();
  conversationList.replaceChildren(...lastLoadedConversations.map(createConversationListItem));
}

function signalTyping() {
  const { conversationId } = openConversation;
  if (!conversationId || Date.now() - lastTypingSignalAt < TYPING_SIGNAL_INTERVAL_MILLISECONDS) return;
  lastTypingSignalAt = Date.now();
  requestJson(`/api/messaging/conversations/${conversationId}/typing`, { method: "POST" }).catch(() => {});
}

// --- Actions sur un message ----------------------------------------------------------

function replaceDisplayedMessage(message) {
  const displayed = displayedMessages.get(message.id);
  if (!displayed || JSON.stringify(displayed.message) === JSON.stringify(message)) return;
  displayed.bubble.replaceWith(createMessageBubble(message)); // met aussi displayedMessages à jour
  if (message.isDeleted) {
    if (openConversation.replyTo?.id === message.id) setReplyTo(null);
    // Les réponses qui citent ce message ne doivent plus montrer son contenu.
    for (const { message: reply } of [...displayedMessages.values()]) {
      if (reply.replyTo?.id === message.id && !reply.replyTo.isDeleted) {
        replaceDisplayedMessage({ ...reply, replyTo: { ...reply.replyTo, isDeleted: true, textPreview: "", imageUrl: null } });
      }
    }
  }
  if (followsLastMessage) scrollToLastMessage();
}

function removeDisplayedMessage(messageId) {
  const displayed = displayedMessages.get(messageId);
  if (!displayed) return;
  const previous = displayed.bubble.previousElementSibling;
  const next = displayed.bubble.nextElementSibling;
  displayed.bubble.remove();
  displayedMessages.delete(messageId);
  if (openConversation.replyTo?.id === messageId) setReplyTo(null);
  // Jour devenu vide : son séparateur part avec le dernier message.
  if (previous?.matches(".message-day-separator") && (!next || next.matches(".message-day-separator"))) {
    previous.remove();
    if (!next) openConversation.lastDisplayedDay = null;
  }
}

/** Message supprimé ou réaction, signalé par le serveur : on relit ce seul message. */
async function refreshMessage(messageId) {
  if (!displayedMessages.has(messageId)) return;
  try {
    replaceDisplayedMessage((await requestJson(`/api/messaging/messages/${messageId}`)).message);
  } catch (error) {
    if (error.httpStatus === 404) removeDisplayedMessage(messageId);
  }
}

/** Secours (canal coupé un moment) : les derniers messages affichés sont comparés à ceux du serveur. */
async function refreshDisplayedMessages() {
  const { conversationId } = openConversation;
  if (!conversationId || displayedMessages.size === 0) return;
  try {
    const { messages } = await requestJson(`/api/messaging/conversations/${conversationId}/messages`);
    if (conversationId !== openConversation.conversationId || messages.length === 0) return;
    const currentIds = new Set(messages.map((message) => message.id));
    messages.forEach(replaceDisplayedMessage);
    for (const messageId of [...displayedMessages.keys()]) {
      if (messageId >= messages[0].id && messageId <= messages.at(-1).id && !currentIds.has(messageId)) removeDisplayedMessage(messageId);
    }
  } catch { /* Le prochain cycle réessaiera. */ }
}

async function reactTo(message, emoji) {
  try {
    replaceDisplayedMessage((await requestJson(`/api/messaging/messages/${message.id}/reaction`, { method: "PUT", body: { emoji } })).message);
  } catch (error) {
    showThreadError(error.message);
  }
}

async function copyMessageText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Presse-papiers réservé aux adresses sécurisées (https) : ancienne méthode.
    const textArea = createElementWithText("textarea", "visually-hidden");
    textArea.value = text;
    document.body.append(textArea);
    textArea.select();
    const isCopied = document.execCommand("copy");
    textArea.remove();
    if (!isCopied) showThreadError("Copie impossible sur ce navigateur.");
  }
}

async function deleteMessage(message, scope) {
  const isConfirmed = await confirmDeletion(scope === "everyone"
    ? { title: "Supprimer pour tous ?", message: "Le message disparaît aussi chez votre collègue. C'est définitif." }
    : { title: "Supprimer pour vous ?", message: "Votre collègue verra toujours ce message." });
  if (!isConfirmed) return;
  try {
    await requestJson(`/api/messaging/messages/${message.id}?scope=${scope}`, { method: "DELETE" });
    if (scope === "me") removeDisplayedMessage(message.id);
    else await refreshMessage(message.id);
    scheduleConversationListReload();
  } catch (error) {
    showThreadError(error.message);
  }
}

function showMessageMenu(bubble, position, opener = null) {
  const message = displayedMessages.get(Number(bubble.dataset.messageId))?.message;
  if (!message) return;
  const actions = [];
  if (!message.isDeleted) {
    actions.push({ label: "Répondre", icon: "reply", run: () => setReplyTo(message) });
    if (message.text) actions.push({ label: "Copier le texte", icon: "copy", run: () => copyMessageText(message.text) });
    actions.push({ label: "Transférer", icon: "forward", run: () => openForwardDialog(message, () => scheduleConversationListReload()) });
  }
  actions.push({ label: "Supprimer pour moi", icon: "trash", danger: true, run: () => deleteMessage(message, "me") });
  if (message.isOwnMessage && !message.isDeleted) {
    actions.push({ label: "Supprimer pour tous", icon: "trash", danger: true, run: () => deleteMessage(message, "everyone") });
  }
  openMessageMenu({
    position,
    opener,
    actions,
    ownReaction: message.reactions.find((reaction) => reaction.isOwn)?.emoji ?? null,
    onReact: message.isDeleted ? null : (emoji) => reactTo(message, emoji),
  });
}

listenToMessageGestures(messageList, {
  onMenu: showMessageMenu,
  canReply: (bubble) => displayedMessages.get(Number(bubble.dataset.messageId))?.message.isDeleted === false,
  onReply: (bubble) => setReplyTo(displayedMessages.get(Number(bubble.dataset.messageId))?.message ?? null),
});

/** Message cité : auteur et début du texte (ou « Photo », « Message vocal »). */
function fillQuote(container, { username, isOwnMessage, isDeleted, kind, textPreview, imageUrl }) {
  const quoteText = createElementWithText("span", "message-quote-text");
  const description = isDeleted ? "Message supprimé"
    : textPreview || { image: "Photo", audio: "Message vocal" }[kind] || "";
  quoteText.append(
    createElementWithText("strong", "", isOwnMessage ? "Vous" : username ?? "Ancien utilisateur"),
    createElementWithText("span", "", description),
  );
  container.replaceChildren(quoteText);
  if (imageUrl) {
    const image = document.createElement("img");
    image.src = imageUrl;
    image.alt = "";
    container.append(image);
  }
}

function toQuote(message) {
  return {
    id: message.id,
    kind: message.kind,
    username: message.sender.username,
    isOwnMessage: message.isOwnMessage,
    isDeleted: message.isDeleted,
    textPreview: message.text.slice(0, 160),
    imageUrl: message.kind === "image" ? message.attachment?.url ?? null : null,
  };
}

function setReplyTo(message) {
  openConversation.replyTo = message;
  composerReply.hidden = !message;
  if (!message) return;
  fillQuote(composerReplyQuote, toQuote(message));
  messageComposer.elements.text.focus();
}
document.querySelector("[data-cancel-reply]").addEventListener("click", () => {
  setReplyTo(null);
  messageComposer.elements.text.focus();
});

// --- Recherche dans la conversation, médias, appel --------------------------------------

/** Résultats, du plus récent au plus ancien, et celui qui est affiché. */
let threadSearchState = { messages: [], index: -1 };
let threadSearchTimer = null;
let highlightedText = ""; // mot en surbrillance dans les messages affichés

function highlightInThread(searchText) {
  if (searchText === highlightedText) return;
  highlightedText = searchText;
  for (const { message, bubble } of displayedMessages.values()) {
    const text = !message.isDeleted && bubble.querySelector(":scope > .message-text");
    if (text) writeHighlighted(text, message.text, highlightedText);
  }
}

function closeThreadSearch() {
  clearTimeout(threadSearchTimer);
  threadSearch.hidden = true;
  threadSearch.reset();
  threadSearchState = { messages: [], index: -1 };
  threadSearchCount.textContent = "";
  highlightInThread("");
}

async function showSearchResult(index) {
  const message = threadSearchState.messages[index];
  if (!message) return;
  threadSearchState.index = index;
  threadSearchCount.textContent = `${index + 1} sur ${threadSearchState.messages.length}`;
  await showMessage(message.id);
}

/** Cherche le mot et montre le message le plus récent qui le contient, ou `messageId` s'il est donné. */
async function searchInThread(messageId = null) {
  clearTimeout(threadSearchTimer);
  const { conversationId } = openConversation;
  const searchText = threadSearch.elements.search.value.trim();
  threadSearchState = { messages: [], index: -1 };
  if (searchText.length < 2) {
    threadSearchCount.textContent = "";
    highlightInThread("");
    return;
  }
  highlightInThread(searchText);
  try {
    const { messages } = await requestJson(`/api/messaging/search?${new URLSearchParams({ search: searchText, conversationId })}`);
    if (conversationId !== openConversation.conversationId || threadSearch.elements.search.value.trim() !== searchText) return;
    threadSearchState = { messages, index: -1 };
    const wantedIndex = messageId ? messages.findIndex((message) => message.id === messageId) : 0;
    if (messages.length === 0) threadSearchCount.textContent = "Aucun résultat";
    else if (wantedIndex >= 0) await showSearchResult(wantedIndex);
    else await showMessage(messageId); // au-delà des résultats renvoyés
  } catch (error) {
    threadSearchCount.textContent = "";
    showThreadError(error.message);
  }
}

document.querySelector("[data-open-search]").addEventListener("click", () => {
  threadSearch.hidden = false;
  threadSearch.elements.search.focus();
});
threadSearch.elements.search.addEventListener("input", () => {
  clearTimeout(threadSearchTimer);
  threadSearchTimer = setTimeout(() => searchInThread(), 300);
});
threadSearch.addEventListener("submit", (submitEvent) => {
  submitEvent.preventDefault();
  // Entrée : résultat suivant (plus ancien), ou recherche immédiate.
  if (threadSearchState.index >= 0) showSearchResult(threadSearchState.index + 1);
  else searchInThread();
});
threadSearch.addEventListener("keydown", (keyboardEvent) => {
  if (keyboardEvent.key === "Escape") {
    keyboardEvent.preventDefault();
    closeThreadSearch();
  }
});
document.querySelector("[data-search-older]").addEventListener("click", () => showSearchResult(threadSearchState.index + 1));
document.querySelector("[data-search-newer]").addEventListener("click", () => showSearchResult(threadSearchState.index - 1));
document.querySelector("[data-search-close]").addEventListener("click", closeThreadSearch);

document.querySelector("[data-open-media]").addEventListener("click", () => {
  openMediaGallery({ conversationId: openConversation.conversationId, createImage: createMessageImage, onShowMessage: showMessage });
});

// La page Appels lance l'appel dès qu'elle est reliée au service d'appel.
callPeerButton.addEventListener("click", () => {
  if (openConversation.peer) window.location.assign(`/calls/?callTechnicianId=${openConversation.peer.technicianId}`);
});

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
  updateJumpButton();
  acknowledgeVisibleMessages();
});
// Une photo ne prend sa hauteur qu'une fois chargée : le fil reste en bas s'il y était.
messageList.addEventListener("load", () => {
  if (followsLastMessage) scrollToLastMessage();
}, true);
// Réponse citée, photos à envoyer, clavier du téléphone : le fil rétrécit, le dernier message reste visible.
new ResizeObserver(() => {
  if (followsLastMessage) scrollToLastMessage();
  else updateJumpButton();
}).observe(messageList);
document.addEventListener("visibilitychange", acknowledgeVisibleMessages);
document.addEventListener("focusin", acknowledgeVisibleMessages);
window.addEventListener("focus", acknowledgeVisibleMessages);
window.addEventListener("blur", () => setReadingConversation(null));
window.addEventListener("resize", acknowledgeVisibleMessages);

/** Photo cliquable (fil et fenêtre « Médias ») : s'ouvre dans la visionneuse. */
function createMessageImage(message) {
  const image = document.createElement("img");
  image.className = "message-image";
  image.src = message.attachment.url; // URL construite par le serveur, même origine
  image.alt = message.text || `Photo de ${message.sender.username}`;
  image.loading = "lazy";
  image.decoding = "async";
  // Pour la visionneuse : qui l'a envoyée, quand, et sa légende.
  image.dataset.viewerInfo = `${message.isOwnMessage ? "Vous" : message.sender.username} - ${formatDayLabel(message.createdAt)} à ${formatTime(message.createdAt)}`;
  image.dataset.viewerCaption = message.text ?? "";
  image.dataset.viewerMessageId = message.id;
  image.tabIndex = 0;
  image.setAttribute("role", "button");
  image.addEventListener("click", () => openImageViewer(image));
  image.addEventListener("keydown", (keyboardEvent) => {
    if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
      keyboardEvent.preventDefault();
      openImageViewer(image);
    }
  });
  return image;
}

function createReplyQuote(replyTo) {
  const quote = createElementWithText("button", "message-quote");
  quote.type = "button";
  quote.title = "Voir le message d'origine";
  fillQuote(quote, replyTo);
  quote.addEventListener("click", () => showMessage(replyTo.id));
  return quote;
}

function createReactionRow(message) {
  const row = createElementWithText("span", "message-reactions");
  for (const { emoji, count, isOwn } of message.reactions) {
    const button = createElementWithText("button", "message-reaction", count > 1 ? `${emoji} ${count}` : emoji);
    button.type = "button";
    button.setAttribute("aria-pressed", String(isOwn));
    button.setAttribute("aria-label", isOwn ? `Retirer votre réaction ${emoji}` : `Réagir aussi ${emoji}`);
    button.addEventListener("click", () => reactTo(message, isOwn ? null : emoji));
    row.append(button);
  }
  return row;
}

function createMessageBubble(message) {
  const bubble = createElementWithText("li", message.isOwnMessage ? "message-bubble message-bubble-own" : "message-bubble");
  bubble.dataset.messageId = message.id;
  displayedMessages.set(message.id, { message, bubble });
  const menuButton = createElementWithText("button", "message-menu-button");
  menuButton.type = "button";
  menuButton.title = "Actions sur le message";
  menuButton.setAttribute("aria-label", "Actions sur le message");
  menuButton.setAttribute("aria-haspopup", "menu");
  menuButton.append(createIcon("chevronDown"));
  menuButton.addEventListener("click", () => {
    const { left, bottom } = menuButton.getBoundingClientRect();
    showMessageMenu(bubble, { x: left, y: bottom + 4 }, menuButton);
  });
  bubble.append(menuButton);
  if (message.isDeleted) {
    bubble.classList.add("is-deleted");
    const deletedText = createElementWithText("p", "message-text");
    deletedText.append(createIcon("trash"), createElementWithText("span", "", message.isOwnMessage ? "Vous avez supprimé ce message" : "Ce message a été supprimé"));
    bubble.append(deletedText);
  }
  if (message.isForwarded && !message.isDeleted) {
    const forwardedLabel = createElementWithText("span", "message-forwarded");
    forwardedLabel.append(createIcon("forward"), createElementWithText("span", "", "Transféré"));
    bubble.append(forwardedLabel);
  }
  if (message.replyTo && !message.isDeleted) bubble.append(createReplyQuote(message.replyTo));
  if (message.attachment?.mediaType.startsWith("image/")) bubble.append(createMessageImage(message));
  if (message.attachment?.mediaType.startsWith("audio/")) {
    const audioPlayer = document.createElement("audio");
    audioPlayer.className = "message-audio";
    audioPlayer.controls = true;
    audioPlayer.preload = "metadata";
    audioPlayer.src = message.attachment.url;
    bubble.append(audioPlayer);
  }
  if (message.text) {
    const text = createElementWithText("p", "message-text");
    writeHighlighted(text, message.text, highlightedText);
    bubble.append(text);
  }
  // Conversation à deux : le côté de la bulle dit déjà qui écrit, l'heure suffit.
  const messageMeta = createElementWithText("span", "message-meta");
  const messageTime = createElementWithText("time", "", formatTime(message.createdAt));
  messageTime.dateTime = message.createdAt;
  messageMeta.append(messageTime);
  if (message.isOwnMessage && !message.isDeleted) messageMeta.append(createDeliveryTicks(deliveryStatusOf(message)));
  bubble.append(messageMeta);
  if (message.reactions.length > 0) bubble.append(createReactionRow(message));
  return bubble;
}

// --- Envoi : file d'attente, affichage immédiat ----------------------------------
//
// Comme WhatsApp : le message apparaît TOUT DE SUITE dans le fil, avec
// « Envoi… » ; il part en arrière-plan (dans l'ordre), puis est remplacé par
// le message confirmé par le serveur. En cas d'échec, la bulle reste avec
// « Non envoyé - Réessayer ».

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
  if (job.replyTo) {
    const quote = createElementWithText("div", "message-quote");
    fillQuote(quote, toQuote(job.replyTo));
    bubble.append(quote);
  }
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
      body: { text: job.text, replyToMessageId: job.replyTo?.id ?? null },
    }));
  } else {
    const formData = new FormData();
    if (job.text?.trim()) {
      formData.append("caption", job.text);
    }
    if (job.replyTo) formData.append("replyToMessageId", job.replyTo.id);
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
  retryButton.append(createIcon("refresh"), createElementWithText("span", "", "Non envoyé - Réessayer"));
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
  const { replyTo } = openConversation;
  if (pendingImages.length > 0) {
    // Les vignettes passent dans la file : leur adresse d'aperçu sera libérée après l'envoi.
    const imagesToSend = pendingImages.splice(0);
    renderImagePreviews();
    imagesToSend.forEach((pendingImage, index) =>
      queueOutgoingMessage({ conversationId, kind: "image", file: pendingImage.file, previewUrl: pendingImage.previewUrl, text: index === 0 ? text : "", replyTo: index === 0 ? replyTo : null }),
    );
  } else {
    queueOutgoingMessage({ conversationId, kind: "text", text, replyTo });
  }
  setReplyTo(null);
  textArea.value = "";
  storeDraft(conversationId, "");
  lastTypingSignalAt = 0;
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
 * Comme WhatsApp : le bouton rond est un micro tant qu'il n'y a rien à envoyer,
 * puis devient « Envoyer ». Pendant un message vocal, la barre d'enregistrement
 * remplace la saisie.
 */
function updateComposerMode() {
  const hasContent = messageComposer.elements.text.value.trim().length > 0 || pendingImages.length > 0;
  const voiceIsActive = Boolean(voiceRecording || recordedVoice);
  composerRow.hidden = voiceIsActive;
  imagePreviews.hidden = voiceIsActive || pendingImages.length === 0;
  voiceBar.hidden = !voiceIsActive;
  recordVoiceButton.hidden = hasContent;
  sendButton.hidden = !hasContent;
}

messageComposer.elements.text.addEventListener("input", () => {
  fitComposerToText();
  updateComposerMode();
  storeDraft(openConversation.conversationId, messageComposer.elements.text.value);
  if (messageComposer.elements.text.value.trim()) signalTyping();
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
  if (keyboardEvent.key === "Escape" && openConversation.replyTo) setReplyTo(null);
});

// --- Photos : aperçu avant l'envoi ----------------------------------------------

let nextPendingImageId = 1;

for (const input of [imageInput, cameraInput]) {
  input.addEventListener("change", () => {
    const pickedFiles = [...input.files];
    input.value = ""; // la même photo pourra être rechoisie
    addPendingImages(pickedFiles);
  });
}

document.querySelector("[data-take-photo]").addEventListener("click", async (clickEvent) => {
  if (usesTouchCamera()) return; // téléphone : l'appareil photo s'ouvre tout seul
  clickEvent.preventDefault();
  const { conversationId } = openConversation;
  try {
    const photo = await openCamera();
    if (photo && conversationId === openConversation.conversationId) addPendingImages([photo]);
  } catch (error) {
    console.warn("Caméra indisponible, choix de fichier :", error);
    showThreadError("Caméra indisponible : choisissez une photo.");
    imageInput.click();
  }
});

function addPendingImages(pickedFiles) {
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
}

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
    replyTo: openConversation.replyTo,
  });
  setReplyTo(null);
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
  // Photos de la même liste : le fil, ou la fenêtre « Médias ».
  viewerImages = [...clickedImage.closest("ol, ul").querySelectorAll(":is(.message-bubble:not(.is-pending, .is-failed), .media-photo) .message-image")];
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

document.querySelector("[data-image-viewer-show]").addEventListener("click", () => {
  const messageId = Number(viewerImages[viewerIndex]?.dataset.viewerMessageId);
  imageViewer.close();
  closeMediaGallery();
  if (messageId) showMessage(messageId);
});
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
    if (pollTick % 10 === 0) refreshDisplayedMessages();
    if (streamIsConnected ? pollTick % 20 === 0 : pollTick % 4 === 0) {
      reloadConversationList();
    }
  }, OPEN_CONVERSATION_POLL_MILLISECONDS);
  window.addEventListener("main-app:messaging-event", (messagingEvent) => {
    const { type, conversationId, messageId } = messagingEvent.detail ?? {};
    const concernsOpenConversation = conversationId === openConversation.conversationId;
    if (type === "typing") {
      setTyping(conversationId, true);
      return;
    }
    if (type === "message") setTyping(conversationId, false);
    if (type === "updated" && concernsOpenConversation) refreshMessage(messageId);
    // Nouveau message, coches ou présence : la réponse contient tout cela.
    if (type === "ready" || (["message", "read", "delivered", "presence"].includes(type) && concernsOpenConversation)) {
      fetchNewMessages();
    }
    if (type === "ready") refreshDisplayedMessages();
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
await restoreDrafts();
await reloadConversationList();
const conversationIdFromUrl = Number(new URLSearchParams(window.location.search).get("conversationId"));
if (Number.isInteger(conversationIdFromUrl) && conversationIdFromUrl > 0) {
  const listedConversation = lastLoadedConversations.find((conversation) => conversation.id === conversationIdFromUrl);
  await openConversationThread(conversationIdFromUrl, listedConversation?.otherParticipant?.username ?? "Conversation");
  await reloadConversationList();
}
updateComposerMode();
startPolling();

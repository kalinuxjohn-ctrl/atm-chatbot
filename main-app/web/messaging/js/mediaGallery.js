/** Fenêtre « Médias » d'une conversation : toutes ses photos et tous ses messages vocaux. */

import { requestJson } from "/shared/js/apiClient.js";
import { createButton, createElementWithText, formatDateTime } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";

const dialog = document.querySelector("[data-media-dialog]");
const content = dialog.querySelector("[data-media-content]");
const statusLine = dialog.querySelector("[data-media-status]");
const olderButton = dialog.querySelector("[data-media-older]");
const tabs = [...dialog.querySelectorAll("[data-media-kind]")];

let gallery = null; // { conversationId, kind, createImage, onShowMessage, oldestMessageId }

const EMPTY_TEXTS = { image: "Aucune photo dans cette conversation.", audio: "Aucun message vocal dans cette conversation." };

function createMediaItem(message) {
  const item = createElementWithText("li", message.kind === "image" ? "media-photo" : "media-voice");
  if (message.kind === "image") {
    item.append(gallery.createImage(message));
    return item;
  }
  const audioPlayer = document.createElement("audio");
  audioPlayer.controls = true;
  audioPlayer.preload = "none";
  audioPlayer.src = message.attachment.url;
  const { onShowMessage } = gallery;
  const showButton = createButton("Voir dans la conversation", {
    className: "button button-secondary button-small",
    onClick: () => {
      dialog.close();
      onShowMessage(message.id);
    },
  });
  showButton.prepend(createIcon("message"));
  item.append(
    createElementWithText("strong", "", message.isOwnMessage ? "Vous" : message.sender.username ?? "Ancien utilisateur"),
    createElementWithText("span", "muted", formatDateTime(message.createdAt)),
    audioPlayer,
    showButton,
  );
  return item;
}

async function loadMedia() {
  const current = gallery;
  const parameters = new URLSearchParams({ kind: current.kind });
  if (current.oldestMessageId) parameters.set("before", current.oldestMessageId);
  olderButton.hidden = true;
  statusLine.textContent = "Chargement…";
  try {
    const { messages, hasOlder } = await requestJson(`/api/messaging/conversations/${current.conversationId}/media?${parameters}`);
    if (current !== gallery) return; // autre onglet ou autre conversation entre-temps
    content.append(...messages.map(createMediaItem));
    current.oldestMessageId = messages.at(-1)?.id ?? current.oldestMessageId;
    olderButton.hidden = !hasOlder;
    statusLine.textContent = content.childElementCount === 0 ? EMPTY_TEXTS[current.kind] : "";
  } catch (error) {
    if (current !== gallery) return;
    statusLine.textContent = error.message;
    olderButton.hidden = false; // pour réessayer
  }
}

function showKind(kind) {
  gallery = { ...gallery, kind, oldestMessageId: null };
  for (const tab of tabs) tab.setAttribute("aria-pressed", String(tab.dataset.mediaKind === kind));
  content.replaceChildren();
  content.className = kind === "image" ? "media-grid" : "media-voices";
  loadMedia();
}

for (const tab of tabs) tab.addEventListener("click", () => showKind(tab.dataset.mediaKind));
olderButton.addEventListener("click", loadMedia);
dialog.querySelector("[data-media-close]").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", () => {
  content.replaceChildren(); // coupe aussi un vocal en cours de lecture
  gallery = null;
});

/** createImage : fabrique la vignette cliquable (même visionneuse que dans le fil). */
export function openMediaGallery({ conversationId, createImage, onShowMessage }) {
  gallery = { conversationId, createImage, onShowMessage };
  dialog.showModal();
  showKind("image");
}

export function closeMediaGallery() {
  if (dialog.open) dialog.close();
}

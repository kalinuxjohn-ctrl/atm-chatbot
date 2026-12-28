/**
 * Onglet ATM-Chatbot : affiche le chatbot dans une iframe, sous la navigation de
 * l'Espace techniciens.
 *
 * Le chatbot est servi par le gateway sous /atm-chatbot/app/ (même site, même
 * cookie de session) : le gateway vérifie la session et transmet le technicien
 * connecté à l'API du chatbot, qui ne croit que cette information.
 *
 * L'adresse chargée est /atm-chatbot/app/atm-chatbot.html?embedded=1&theme=…&technician_id=…&display_name=… :
 * en mode « embedded » (app/views/chatbot/js/embeddedMode.js), le chatbot masque
 * sa barre du haut et affiche le nom du technicien sans lui redemander qui il est.
 * Quand l'utilisateur change de thème ici, l'iframe est prévenue (postMessage).
 */

import { applyAppTheme, currentUserPromise, openAppSettings } from "/shared/js/connectedPageShell.js";

const ATM_CHATBOT_PAGE_PATH = "/atm-chatbot/app/atm-chatbot.html";
// Même valeur que THEME_MESSAGE_TYPE dans app/views/chatbot/js/embeddedMode.js (chatbot).
const THEME_MESSAGE_TYPE = "espace-techniciens:theme";

const atmChatbotFrame = document.querySelector("[data-atm-chatbot-frame]");
const loadingPanel = document.querySelector("[data-atm-chatbot-loading]");
let chatbotReady = false;
let chatbotBusy = false;
const overlaySurroundings = [...document.querySelectorAll("[data-page-shell], .atm-chatbot-footnote")];
const previousInert = new Map();

function setCodeDialogOpen(open) {
  document.body.classList.toggle("has-code-dialog", open);
  for (const element of overlaySurroundings) {
    if (open) {
      if (!previousInert.has(element)) previousInert.set(element, element.inert);
      element.inert = true;
    } else if (previousInert.has(element)) {
      element.inert = previousInert.get(element);
      previousInert.delete(element);
    }
  }
}

function sendChatbotAction(action) {
  if (action === "settings") {
    openAppSettings({ section: "chat" });
    return;
  }
  if (!chatbotReady || chatbotBusy) return;
  atmChatbotFrame.contentWindow.postMessage({ type: "atm-chatbot:command", action }, window.location.origin);
}

function applyPendingAction() {
  const action = window.location.hash.slice(1);
  if (!chatbotReady || !["settings", "new-conversation", "conversations"].includes(action)) return;
  sendChatbotAction(action);
  window.history.replaceState(null, "", window.location.pathname);
}

window.addEventListener("message", (event) => {
  if (event.origin !== window.location.origin || event.source !== atmChatbotFrame.contentWindow) return;
  if (event.data?.type === "atm-chatbot:code-dialog") {
    setCodeDialogOpen(event.data.open === true);
  }
  if (event.data?.type === "atm-chatbot:theme") {
    applyAppTheme(event.data.theme);
  }
  if (event.data?.type === "atm-chatbot:ready") {
    chatbotReady = true;
    applyPendingAction();
  }
  if (event.data?.type === "atm-chatbot:state") {
    chatbotBusy = event.data.busy === true;
    document.querySelector('[data-chatbot-action="new-conversation"]')?.setAttribute("aria-disabled", String(chatbotBusy));
    document.querySelector('[data-chatbot-action="conversations"]')?.setAttribute("aria-disabled", String(chatbotBusy));
  }
});
document.addEventListener("click", (event) => {
  const actionLink = event.target.closest("[data-chatbot-action]");
  if (!actionLink || actionLink.dataset.chatbotAction === "conversation") return;
  event.preventDefault();
  if (chatbotReady) sendChatbotAction(actionLink.dataset.chatbotAction);
  else window.location.hash = actionLink.dataset.chatbotAction;
});
window.addEventListener("hashchange", applyPendingAction);

const readCurrentTheme = () => document.documentElement.dataset.theme || "light";

const embeddedPageParameters = new URLSearchParams({ embedded: "1", theme: readCurrentTheme() });
const currentUser = await currentUserPromise;
if (currentUser) {
  embeddedPageParameters.set("technician_id", String(currentUser.technicianId));
  embeddedPageParameters.set("display_name", currentUser.fullName || currentUser.username);
}

// Barre de progression : la durée réelle est inconnue, elle avance donc vers 90 %
// en ralentissant, puis passe à 100 % quand le chatbot est chargé.
const progressElement = loadingPanel.querySelector("[data-atm-chatbot-progress]");
let progress = 0;
function showProgress(value) {
  progress = value;
  progressElement.style.setProperty("--progress", String(value / 100));
  progressElement.setAttribute("aria-valuenow", String(Math.round(value)));
}
const progressTimer = setInterval(() => showProgress(progress + (90 - progress) * 0.06), 120);

atmChatbotFrame.addEventListener("load", () => {
  setCodeDialogOpen(false);
  clearInterval(progressTimer);
  showProgress(100);
  atmChatbotFrame.hidden = false;
  loadingPanel.classList.add("is-done");
  setTimeout(() => { loadingPanel.hidden = true; }, 300);
});
atmChatbotFrame.src = `${ATM_CHATBOT_PAGE_PATH}?${embeddedPageParameters}`;

// Le bouton clair / sombre de la navigation change data-theme sur <html> : on relaie à l’ATM-Chatbot.
new MutationObserver(() => {
  atmChatbotFrame.contentWindow?.postMessage({ type: THEME_MESSAGE_TYPE, theme: readCurrentTheme() }, window.location.origin);
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

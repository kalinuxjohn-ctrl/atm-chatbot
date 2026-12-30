/**
 * Menu d'un message (comme WhatsApp) : réactions, Répondre, Copier, Transférer, Supprimer.
 *
 * Ordinateur : petite flèche au survol du message, ou clic droit.
 * Téléphone : appui long. Glisser le message vers la droite : répondre.
 */

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";

export const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

const LONG_PRESS_MILLISECONDS = 450;
const TOUCH_TOLERANCE_PIXELS = 10;
const SWIPE_TO_REPLY_PIXELS = 60;
const MAXIMUM_SWIPE_PIXELS = 84;

let openMenu = null;

export function closeMessageMenu({ restoreFocus = false } = {}) {
  if (!openMenu) return;
  const { element, opener } = openMenu;
  openMenu = null;
  element.remove();
  if (restoreFocus) opener?.focus();
}

/** @param {{ position: {x: number, y: number}, ownReaction: string|null, actions: Array<{label: string, icon: string, danger?: boolean, run: () => void}>, onReact: ((emoji: string|null) => void)|null }} options */
export function openMessageMenu({ position, opener = null, ownReaction = null, actions, onReact }) {
  closeMessageMenu();
  const element = createElementWithText("div", "message-menu");
  element.setAttribute("role", "menu");
  element.setAttribute("aria-label", "Actions sur le message");
  const choose = (run) => () => {
    closeMessageMenu({ restoreFocus: true });
    run();
  };
  if (onReact) {
    const reactionRow = createElementWithText("div", "message-menu-reactions");
    for (const emoji of REACTION_EMOJIS) {
      const isOwn = emoji === ownReaction;
      const button = createElementWithText("button", "message-menu-reaction", emoji);
      button.type = "button";
      button.setAttribute("role", "menuitemcheckbox");
      button.setAttribute("aria-checked", String(isOwn));
      button.setAttribute("aria-label", isOwn ? `Retirer la réaction ${emoji}` : `Réagir ${emoji}`);
      button.addEventListener("click", choose(() => onReact(isOwn ? null : emoji)));
      reactionRow.append(button);
    }
    element.append(reactionRow);
  }
  for (const action of actions) {
    const button = createElementWithText("button", action.danger ? "message-menu-item message-menu-item-danger" : "message-menu-item");
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.append(createIcon(action.icon), createElementWithText("span", "", action.label));
    button.addEventListener("click", choose(action.run));
    element.append(button);
  }
  document.body.append(element);
  // Toujours entièrement visible, même près d'un bord.
  const { width, height } = element.getBoundingClientRect();
  element.style.left = `${Math.max(8, Math.min(position.x, window.innerWidth - width - 8))}px`;
  element.style.top = `${Math.max(8, Math.min(position.y, window.innerHeight - height - 8))}px`;
  openMenu = { element, opener };
  element.querySelector("button")?.focus({ preventScroll: true });
}

document.addEventListener("pointerdown", (event) => {
  if (openMenu && !openMenu.element.contains(event.target)) closeMessageMenu();
}, true);
document.addEventListener("keydown", (event) => {
  if (!openMenu) return;
  if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    event.stopPropagation();
    closeMessageMenu({ restoreFocus: true });
    return;
  }
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const buttons = [...openMenu.element.querySelectorAll("button")];
  buttons.at((buttons.indexOf(document.activeElement) + step) % buttons.length).focus();
}, true);
window.addEventListener("resize", () => closeMessageMenu());

/**
 * Gestes sur les messages d'une liste : appui long et clic droit (`onMenu`),
 * glissement vers la droite (`onReply`). Un message sans data-message-id
 * (envoi en cours, séparateur) est ignoré.
 */
export function listenToMessageGestures(messageList, { onMenu, onReply, canReply }) {
  let gesture = null;
  let clickMustBeIgnored = false;

  const findBubble = (target) => target.closest?.(".message-bubble[data-message-id]") ?? null;

  function endGesture() {
    if (!gesture) return;
    clearTimeout(gesture.longPressTimer);
    gesture.bubble.classList.remove("is-swiping", "is-swipe-ready");
    gesture.bubble.style.removeProperty("--swipe-distance");
    gesture = null;
  }

  messageList.addEventListener("touchstart", (event) => {
    endGesture();
    clickMustBeIgnored = false;
    const bubble = findBubble(event.target);
    // Le lecteur audio garde ses propres gestes (avancer dans le vocal).
    if (!bubble || event.touches.length !== 1 || event.target.closest("audio")) return;
    const { clientX, clientY } = event.touches[0];
    gesture = { bubble, startX: clientX, startY: clientY, distance: 0, isSwipe: false };
    gesture.longPressTimer = setTimeout(() => {
      endGesture();
      clickMustBeIgnored = true; // lever le doigt ne doit pas ouvrir la photo
      navigator.vibrate?.(15);
      onMenu(bubble, { x: clientX, y: clientY });
    }, LONG_PRESS_MILLISECONDS);
  }, { passive: true });

  messageList.addEventListener("touchmove", (event) => {
    if (!gesture) return;
    if (event.touches.length !== 1) {
      endGesture();
      return;
    }
    const moveX = event.touches[0].clientX - gesture.startX;
    const moveY = event.touches[0].clientY - gesture.startY;
    if (!gesture.isSwipe) {
      if (Math.hypot(moveX, moveY) < TOUCH_TOLERANCE_PIXELS) return;
      clearTimeout(gesture.longPressTimer);
      if (moveX <= Math.abs(moveY) || !canReply(gesture.bubble)) {
        endGesture(); // défilement, ou glissement vers la gauche
        return;
      }
      gesture.isSwipe = true;
      gesture.bubble.classList.add("is-swiping");
    }
    gesture.distance = Math.max(0, Math.min(moveX, MAXIMUM_SWIPE_PIXELS));
    gesture.bubble.style.setProperty("--swipe-distance", `${gesture.distance}px`);
    gesture.bubble.classList.toggle("is-swipe-ready", gesture.distance >= SWIPE_TO_REPLY_PIXELS);
  }, { passive: true });

  messageList.addEventListener("touchend", (event) => {
    if (clickMustBeIgnored) {
      if (event.cancelable) event.preventDefault();
      clickMustBeIgnored = false;
      return;
    }
    if (!gesture) return;
    const { bubble, isSwipe, distance } = gesture;
    endGesture();
    if (isSwipe) {
      if (event.cancelable) event.preventDefault();
      if (distance >= SWIPE_TO_REPLY_PIXELS) onReply(bubble);
    }
  });
  messageList.addEventListener("touchcancel", endGesture);

  messageList.addEventListener("contextmenu", (event) => {
    const bubble = findBubble(event.target);
    // Texte sélectionné : le menu du navigateur reste utile (copier la sélection).
    if (!bubble || !window.getSelection().isCollapsed) return;
    event.preventDefault();
    if (openMenu || clickMustBeIgnored) return; // appui long déjà traité
    endGesture();
    onMenu(bubble, { x: event.clientX, y: event.clientY });
  });
}

/**
 * Message de confirmation affiché EN HAUT de l'écran, par-dessus la page, puis
 * effacé tout seul (« Code ajouté. », « Lieu enregistré. »).
 * Même brique pour toutes les pages : import { showToast } from "/shared/js/toast.js".
 * Les erreurs, elles, restent affichées à côté du champ ou de la liste concernés.
 */

import { createElementWithText } from "./domHelpers.js";
import { createIcon } from "./icons.js";

const VISIBLE_MILLISECONDS = 4500;
let toast = null;
let hideTimer = 0;

export function showToast(message) {
  if (!toast) {
    toast = createElementWithText("div", "app-toast");
    toast.setAttribute("role", "status");
    // Survol de la souris : le message reste le temps de le lire.
    toast.addEventListener("pointerenter", () => window.clearTimeout(hideTimer));
    toast.addEventListener("pointerleave", scheduleHide);
    if (typeof toast.showPopover === "function") toast.popover = "manual"; // passe au-dessus des fenêtres ouvertes
  }
  document.body.append(toast);
  toast.replaceChildren(createIcon("approved"), createElementWithText("span", "", message));
  if (toast.popover) {
    if (toast.matches(":popover-open")) toast.hidePopover();
    toast.showPopover();
  }
  scheduleHide();
}

function scheduleHide() {
  window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => toast.remove(), VISIBLE_MILLISECONDS);
}

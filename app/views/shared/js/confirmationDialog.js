import { createElementWithText } from "./domHelpers.js";
import { createIcon } from "./icons.js";

export function confirmAction({ title, message, confirmLabel = "Oui", cancelLabel = "Non", danger = false }) {
  const dialog = createElementWithText("dialog", "app-confirmation-dialog");
  const heading = createElementWithText("h2", "", title);
  const description = createElementWithText("p", "", message);
  const actions = createElementWithText("div", "app-confirmation-actions");
  const cancelButton = createElementWithText("button", "button button-secondary", cancelLabel);
  const confirmButton = createElementWithText(
    "button",
    danger ? "button button-danger" : "button",
    confirmLabel,
  );

  heading.id = "app-confirmation-title";
  description.id = "app-confirmation-description";
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.setAttribute("aria-describedby", description.id);
  cancelButton.type = "button";
  cancelButton.autofocus = true;
  confirmButton.type = "button";
  cancelButton.addEventListener("click", () => dialog.close("cancel"));
  confirmButton.addEventListener("click", () => dialog.close("confirm"));
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close("cancel");
  });
  actions.append(cancelButton, confirmButton);
  dialog.append(heading, description, actions);
  document.body.append(dialog);

  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "confirm");
      dialog.remove();
    }, { once: true });
    dialog.showModal();
  });
}

/**
 * Curseur « glisser pour confirmer » : il faut maintenir la poignée et l'amener
 * jusqu'au bout de la piste. Relâchée avant, elle revient au départ ; un simple
 * clic ne fait rien. Au clavier : flèche droite répétée jusqu'au bout.
 */
function createSlideToConfirm(label, onConfirm) {
  const track = createElementWithText("div", "slide-confirm");
  const hint = createElementWithText("span", "slide-confirm-label", label);
  const thumb = createElementWithText("div", "slide-confirm-thumb");
  thumb.append(createIcon("trash"));
  thumb.tabIndex = 0;
  thumb.setAttribute("role", "slider");
  thumb.setAttribute("aria-label", `${label} (flèche droite jusqu'au bout)`);
  thumb.setAttribute("aria-valuemin", "0");
  thumb.setAttribute("aria-valuemax", "100");
  track.append(hint, thumb);

  let progress = 0; // 0 = départ, 1 = bout de la piste
  let dragStart = null;
  let done = false;

  function travel() {
    return Math.max(1, track.clientWidth - thumb.offsetWidth - 2 * thumb.offsetLeft);
  }

  function setProgress(value) {
    progress = Math.min(1, Math.max(0, value));
    track.style.setProperty("--slide-offset", `${progress * travel()}px`);
    track.style.setProperty("--slide-progress", String(progress));
    thumb.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
    if (progress >= 0.98 && !done) {
      done = true;
      track.classList.add("is-done");
      onConfirm();
    }
  }

  thumb.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0 || done) return;
    dragStart = event.clientX - progress * travel();
    thumb.setPointerCapture(event.pointerId);
    track.classList.add("is-dragging");
  });
  thumb.addEventListener("pointermove", (event) => {
    if (dragStart !== null && !done) setProgress((event.clientX - dragStart) / travel());
  });
  const release = () => {
    if (dragStart === null) return;
    dragStart = null;
    track.classList.remove("is-dragging");
    if (!done) setProgress(0);
  };
  thumb.addEventListener("pointerup", release);
  thumb.addEventListener("pointercancel", release);
  thumb.addEventListener("keydown", (event) => {
    const step = { ArrowRight: 0.1, ArrowLeft: -0.1 }[event.key];
    if (!step || done) return;
    event.preventDefault();
    setProgress(progress + step);
  });
  setProgress(0);
  return track;
}

/**
 * Demande de confirmation d'une suppression, au centre de l'écran : la personne
 * glisse la poignée jusqu'au bout pour supprimer, ou annule.
 * @returns {Promise<boolean>} true si la suppression est confirmée
 */
export function confirmDeletion({
  title = "Supprimer ?",
  message = "Cette suppression est définitive.",
  slideLabel = "Glissez pour supprimer",
} = {}) {
  const dialog = createElementWithText("dialog", "deletion-dialog");
  const badge = createElementWithText("span", "deletion-dialog-badge");
  badge.append(createIcon("trash"));
  // Espaces insécables : ni guillemet ni « ? » seul en début de ligne.
  const heading = createElementWithText("h2", "", title.replace(/« /g, "«\u00a0").replace(/ ([»?])/g, "\u00a0$1"));
  heading.id = "deletion-dialog-title";
  const description = createElementWithText("p", "", message);
  description.id = "deletion-dialog-description";
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.setAttribute("aria-describedby", description.id);
  const cancelButton = createElementWithText("button", "button button-secondary", "Annuler");
  cancelButton.type = "button";
  cancelButton.autofocus = true;
  cancelButton.addEventListener("click", () => dialog.close("cancel"));
  let pressedOutside = false; // un glissement qui finit hors de la fenêtre ne doit pas la fermer
  dialog.addEventListener("pointerdown", (event) => { pressedOutside = event.target === dialog; });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && pressedOutside) dialog.close("cancel");
  });
  dialog.append(badge, heading, description, createSlideToConfirm(slideLabel, () => dialog.close("confirm")), cancelButton);
  document.body.append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      resolve(dialog.returnValue === "confirm");
      dialog.remove();
    }, { once: true });
    dialog.showModal();
  });
}

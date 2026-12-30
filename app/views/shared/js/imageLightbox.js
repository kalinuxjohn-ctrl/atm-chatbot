/**
 * Image en grand, par-dessus la page (jamais dans un nouvel onglet).
 * Flèches ou glissement du doigt : image suivante ; Échap, croix ou clic à côté : fermer.
 */

import { createElementWithText } from "./domHelpers.js";
import { createIcon } from "./icons.js";

let lightbox = null;

function createRoundButton(className, iconName, label) {
  const button = createElementWithText("button", `image-lightbox-button ${className}`);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(createIcon(iconName));
  return button;
}

function getLightbox() {
  if (lightbox) return lightbox;
  const dialog = createElementWithText("dialog", "image-lightbox");
  dialog.setAttribute("aria-label", "Image en grand");
  const closeButton = createRoundButton("image-lightbox-close", "close", "Fermer");
  const previousButton = createRoundButton("image-lightbox-previous", "chevronLeft", "Image précédente");
  const nextButton = createRoundButton("image-lightbox-next", "chevronRight", "Image suivante");
  const picture = createElementWithText("img", "image-lightbox-picture");
  const caption = createElementWithText("p", "image-lightbox-caption");
  dialog.append(picture, caption, previousButton, nextButton, closeButton);
  document.body.append(dialog);

  let images = [];
  let index = 0;
  function show(position) {
    if (position < 0 || position >= images.length) return;
    index = position;
    const { src, caption: text } = images[index];
    picture.src = src;
    picture.alt = text || "Image en grand";
    caption.textContent = [text, images.length > 1 ? `${index + 1} / ${images.length}` : ""].filter(Boolean).join(" - ");
    caption.hidden = !caption.textContent;
    previousButton.hidden = index === 0;
    nextButton.hidden = index >= images.length - 1;
  }
  previousButton.addEventListener("click", () => show(index - 1));
  nextButton.addEventListener("click", () => show(index + 1));
  closeButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") show(index - 1);
    if (event.key === "ArrowRight") show(index + 1);
  });
  let touchStartX = null;
  dialog.addEventListener("touchstart", (event) => {
    touchStartX = event.touches.length === 1 ? event.touches[0].clientX : null;
  }, { passive: true });
  dialog.addEventListener("touchend", (event) => {
    if (touchStartX === null) return;
    const distance = event.changedTouches[0].clientX - touchStartX;
    touchStartX = null;
    if (Math.abs(distance) > 50) show(index + (distance < 0 ? 1 : -1));
  });
  dialog.addEventListener("close", () => picture.removeAttribute("src"));

  lightbox = {
    open(list, position) {
      images = list;
      show(position);
      if (!dialog.open) dialog.showModal();
      closeButton.focus();
    },
  };
  return lightbox;
}

/** @param {Array<{ src: string, caption?: string }>} images */
export function openImageLightbox(images, position = 0) {
  if (images.length) getLightbox().open(images, Math.max(0, position));
}

/** Bouton contenant une vignette ; `getImages` donne la liste à faire défiler, lue au moment du clic. */
export function createZoomButton(className, picture, getImages = null) {
  const button = createElementWithText("button", `image-zoom-button ${className}`.trim());
  button.type = "button";
  button.title = "Voir en grand";
  button.setAttribute("aria-label", "Voir l'image en grand");
  button.append(picture);
  button.addEventListener("click", () => {
    const images = getImages?.() ?? [{ src: picture.src, caption: picture.alt }];
    openImageLightbox(images, images.findIndex((image) => image.src === picture.src));
  });
  return button;
}

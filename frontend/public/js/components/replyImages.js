/**
 * Images du catalogue DANS une réponse du diagnostic : chaque marqueur
 * [image:N] écrit par l'IA devient l'image, à l'endroit où elle en parle
 * (le problème, puis chaque étape), avec sa légende dessous. Visionneuse
 * plein écran au toucher (flèches, glissement du doigt, Échap pour fermer).
 */

import { createElement } from "../utils/dom.js";
import { createIcon } from "./icons.js";

const KIND_LABELS = { symptom: "Symptôme", solution: "Solution", part: "Emplacement du composant", photo: "Vous" };

let viewer = null;

function getViewer() {
  if (viewer) return viewer;
  const dialog = createElement("dialog", "reply-image-viewer");
  dialog.setAttribute("aria-label", "Image en grand");
  const closeButton = createElement("button", "reply-image-viewer-close");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Fermer");
  closeButton.append(createIcon("close"));
  const previousButton = createElement("button", "reply-image-viewer-nav is-previous", "‹");
  previousButton.type = "button";
  previousButton.setAttribute("aria-label", "Image précédente");
  const nextButton = createElement("button", "reply-image-viewer-nav is-next", "›");
  nextButton.type = "button";
  nextButton.setAttribute("aria-label", "Image suivante");
  const picture = createElement("img", "reply-image-viewer-picture");
  picture.alt = "";
  const caption = createElement("p", "reply-image-viewer-caption");
  const stage = createElement("div", "reply-image-viewer-stage");
  stage.append(previousButton, picture, nextButton);
  dialog.append(closeButton, stage, caption);
  document.body.append(dialog);

  let images = [];
  let index = 0;
  function show(position) {
    index = (position + images.length) % images.length;
    const image = images[index];
    picture.src = image.url;
    picture.alt = image.caption || image.label;
    caption.replaceChildren(
      ...(image.label ? [createElement("strong", "", `${KIND_LABELS[image.kind] ?? "Image"} : ${image.label}`)] : []),
      ...(image.caption ? [createElement("span", "", image.caption)] : []),
      ...(images.length > 1 ? [createElement("span", "reply-image-viewer-count", `${index + 1} / ${images.length}`)] : []),
    );
    previousButton.hidden = nextButton.hidden = images.length < 2;
  }
  previousButton.addEventListener("click", () => show(index - 1));
  nextButton.addEventListener("click", () => show(index + 1));
  closeButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog || event.target === stage) dialog.close();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") show(index - 1);
    if (event.key === "ArrowRight") show(index + 1);
  });
  let touchStartX = null;
  stage.addEventListener("touchstart", (event) => { touchStartX = event.touches[0].clientX; }, { passive: true });
  stage.addEventListener("touchend", (event) => {
    if (touchStartX === null) return;
    const distance = event.changedTouches[0].clientX - touchStartX;
    touchStartX = null;
    if (Math.abs(distance) > 50 && images.length > 1) show(index + (distance < 0 ? 1 : -1));
  });

  viewer = {
    open(list, position) {
      images = list;
      show(position);
      if (!dialog.open) dialog.showModal();
      closeButton.focus();
    },
  };
  return viewer;
}

/**
 * Une image à sa place dans la réponse : l'image, puis sa légende.
 * Toucher l'image l'ouvre en grand ; les flèches passent aux autres images
 * de la même réponse (`gallery`).
 * @param {{imageId:number,url:string,caption:string,kind:string,label:string}} image
 * @param {Array<typeof image>} gallery
 */
export function createInlineReplyImage(image, gallery = [image]) {
  const figure = createElement("figure", "reply-inline-image");
  const button = createElement("button", "reply-inline-image-button");
  button.type = "button";
  const description = image.caption || image.label || "Image";
  button.setAttribute("aria-label", `Agrandir l'image : ${description}`);
  const picture = createElement("img");
  picture.src = image.url;
  picture.alt = description;
  picture.decoding = "async";
  // Image supprimée depuis : elle disparaît au lieu d'afficher une image cassée.
  picture.addEventListener("error", () => figure.remove(), { once: true });
  button.append(picture);
  button.addEventListener("click", () => {
    const position = gallery.indexOf(image);
    getViewer().open(gallery, position < 0 ? 0 : position);
  });
  figure.append(button);
  // Sans légende enregistrée, le nom du symptôme ou de l'étape : aucune image sans texte dessous.
  const legend = image.caption || image.label;
  if (legend) figure.append(createElement("figcaption", "", legend));
  return figure;
}

/**
 * Images du catalogue sous une réponse du diagnostic : vignettes regroupées
 * (symptômes, puis solutions), et visionneuse plein écran au toucher
 * (flèches, glissement du doigt, Échap pour fermer).
 */

import { createElement } from "../utils/dom.js";
import { createIcon } from "./icons.js";

const KIND_LABELS = { symptom: "Symptôme", solution: "Solution" };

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
      createElement("strong", "", `${KIND_LABELS[image.kind]} : ${image.label}`),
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

/** @param {Array<{imageId:number,url:string,caption:string,kind:"symptom"|"solution",label:string}>} images */
export function createReplyImages(images) {
  const section = createElement("section", "reply-images");
  section.setAttribute("aria-label", "Images des symptômes et des solutions");
  const visible = [...images];
  for (const kind of ["symptom", "solution"]) {
    const group = images.filter((image) => image.kind === kind);
    if (!group.length) continue;
    const title = createElement("p", "reply-images-title", kind === "symptom" ? "Symptômes en images" : "Solutions en images");
    const strip = createElement("div", "reply-images-strip");
    for (const image of group) {
      const button = createElement("button", "reply-image");
      button.type = "button";
      button.title = image.caption ? `${image.label} — ${image.caption}` : image.label;
      button.setAttribute("aria-label", `Agrandir l'image : ${button.title}`);
      const picture = createElement("img");
      picture.src = image.url;
      picture.alt = image.caption || image.label;
      picture.loading = "lazy";
      picture.decoding = "async";
      // Image supprimée depuis : la vignette disparaît au lieu d'afficher une image cassée.
      picture.addEventListener("error", () => button.remove(), { once: true });
      button.append(picture, createElement("span", "reply-image-label", image.label));
      button.addEventListener("click", () => getViewer().open(visible, visible.indexOf(image)));
      strip.append(button);
    }
    section.append(title, strip);
  }
  return section;
}

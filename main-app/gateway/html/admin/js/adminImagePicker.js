/**
 * Photos d'un symptôme ou d'une solution dans l'administration : vignettes
 * (images déjà jointes + nouvelles), croix pour retirer, bouton pour ajouter.
 * Chaque nouvelle photo est réduite dans le navigateur (1600 px, JPEG) puis
 * envoyée tout de suite ; elle reste « en attente » côté serveur jusqu'à
 * l'enregistrement de l'intervention ou de la solution.
 */

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { imageApi } from "./atmChatbotAdminApi.js";

const MAX_SIDE_PX = 1600;
const JPEG_QUALITY = 0.82;
export const MAX_IMAGES_PER_ITEM = 6;

async function shrinkToJpeg(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE_PX / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  return { dataBase64: dataUrl.split(",")[1], previewUrl: dataUrl };
}

/**
 * @param {object} [options]
 * @param {string} [options.label] texte du bouton d'ajout
 * @param {() => void} [options.onChange] appelé quand la liste change
 */
export function createAdminImagePicker({ label = "Ajouter des photos", onChange = () => {} } = {}) {
  const root = createElementWithText("div", "admin-image-picker");
  const list = createElementWithText("div", "admin-image-picker-list");
  const message = createElementWithText("p", "admin-image-picker-message");
  message.hidden = true;
  const addButton = createElementWithText("label", "admin-image-picker-add");
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.multiple = true;
  addButton.append(input, createIcon("image"), createElementWithText("span", "", label));
  root.append(list, addButton, message);

  /** @type {Array<{imageId: number|null, element: HTMLElement}>} */
  let items = [];
  let pendingUploads = 0;

  function refresh() {
    addButton.hidden = items.length >= MAX_IMAGES_PER_ITEM;
  }

  function showMessage(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  function addItem(source, imageId = null) {
    const element = createElementWithText("figure", "admin-image-picker-item");
    if (imageId === null) element.classList.add("is-uploading");
    const picture = document.createElement("img");
    picture.src = source;
    picture.alt = "";
    picture.loading = "lazy";
    const link = document.createElement("a");
    link.target = "_blank";
    link.rel = "noopener";
    link.title = "Ouvrir en grand";
    link.append(picture);
    if (imageId !== null) link.href = imageApi.fileUrl(imageId);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "admin-image-picker-remove";
    remove.setAttribute("aria-label", "Retirer cette photo");
    remove.append(createIcon("close"));
    element.append(link, remove);
    const item = { imageId, element, link };
    remove.addEventListener("click", () => {
      items = items.filter((candidate) => candidate !== item);
      element.remove();
      refresh();
      onChange();
    });
    items.push(item);
    list.append(element);
    refresh();
    return item;
  }

  input.addEventListener("change", async () => {
    const files = [...input.files].filter((file) => file.type.startsWith("image/"));
    input.value = "";
    showMessage("");
    const room = MAX_IMAGES_PER_ITEM - items.length;
    if (files.length > room) showMessage(`Au plus ${MAX_IMAGES_PER_ITEM} photos : les suivantes sont ignorées.`);
    for (const file of files.slice(0, Math.max(0, room))) {
      pendingUploads += 1;
      let item = null;
      try {
        const { dataBase64, previewUrl } = await shrinkToJpeg(file);
        item = addItem(previewUrl);
        const uploaded = await imageApi.upload(dataBase64);
        item.imageId = uploaded.image_id;
        item.link.href = imageApi.fileUrl(uploaded.image_id);
        item.element.classList.remove("is-uploading");
        onChange();
      } catch (error) {
        console.error("Photo non envoyée.", error);
        if (item) {
          items = items.filter((candidate) => candidate !== item);
          item.element.remove();
          refresh();
        }
        showMessage(error?.message || "Une photo n'a pas pu être envoyée. Réessayez.");
      } finally {
        pendingUploads -= 1;
      }
    }
  });

  return {
    element: root,
    /** Remplace la liste par des images déjà enregistrées. */
    setImageIds(imageIds) {
      items = [];
      list.replaceChildren();
      showMessage("");
      for (const imageId of imageIds ?? []) addItem(imageApi.fileUrl(imageId), imageId);
      refresh();
    },
    getImageIds: () => items.filter((item) => item.imageId !== null).map((item) => item.imageId),
    isBusy: () => pendingUploads > 0,
  };
}

/** Vignettes en lecture seule (demandes, propositions) : un clic ouvre l'image en grand. */
export function createImageStrip(imageIds) {
  const strip = createElementWithText("div", "admin-image-strip");
  for (const imageId of imageIds ?? []) {
    const link = document.createElement("a");
    link.href = imageApi.fileUrl(imageId);
    link.target = "_blank";
    link.rel = "noopener";
    link.title = "Ouvrir en grand";
    const picture = document.createElement("img");
    picture.src = imageApi.fileUrl(imageId);
    picture.alt = `Photo n° ${imageId}`;
    picture.loading = "lazy";
    picture.addEventListener("error", () => link.remove(), { once: true });
    link.append(picture);
    strip.append(link);
  }
  return strip;
}

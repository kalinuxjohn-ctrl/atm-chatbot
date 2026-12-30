/**
 * Photos d'un symptôme ou d'une solution dans l'administration : vignettes
 * (images déjà jointes + nouvelles), légende sous chacune, croix pour
 * retirer, bouton pour ajouter.
 * Chaque nouvelle photo passe d'abord par la fenêtre de retouche (recadrer,
 * dessiner, écrire), puis elle est envoyée tout de suite ; elle reste
 * « en attente » côté serveur jusqu'à l'enregistrement de l'intervention ou
 * de la solution.
 */

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { confirmDeletion } from "/shared/js/confirmationDialog.js";
import { openCamera, usesTouchCamera } from "/shared/js/cameraCapture.js";
import { createZoomButton } from "/shared/js/imageLightbox.js";
import { openImageEditor } from "./adminImageEditor.js";
import { imageApi } from "./atmChatbotAdminApi.js";

export const MAX_IMAGES_PER_ITEM = 6;

// Légendes des images déjà enregistrées : lues une fois pour toute la page.
let captionsRequest = null;
function knownCaptions() {
  captionsRequest ??= imageApi.list()
    .then((images) => new Map(images.map((image) => [image.image_id, image.caption ?? ""])))
    .catch(() => new Map());
  return captionsRequest;
}
export function forgetKnownCaptions() {
  captionsRequest = null;
}

/** Champ de légende : enregistré quand on le quitte (si l'image est déjà envoyée). */
function createCaptionInput(item, showMessage) {
  const input = document.createElement("input");
  input.type = "text";
  input.maxLength = 300;
  input.className = "admin-image-picker-caption";
  input.placeholder = "Texte de l'image";
  input.setAttribute("aria-label", "Texte qui accompagne l'image");
  let saved = "";
  input.addEventListener("change", async () => {
    const caption = input.value.trim();
    if (item.imageId === null || caption === saved) return;
    try {
      await imageApi.setCaption(item.imageId, caption || null);
      saved = caption;
      forgetKnownCaptions();
    } catch (error) {
      showMessage(error.message);
    }
  });
  return {
    input,
    setSaved(value) {
      saved = value;
      input.value = value;
    },
  };
}

/**
 * @param {object} [options]
 * @param {string} [options.label] texte du bouton d'ajout
 * @param {number} [options.max] nombre de photos au plus
 * @param {() => void} [options.onChange] appelé quand la liste change
 */
export function createAdminImagePicker({ label = "Ajouter des photos", max = MAX_IMAGES_PER_ITEM, onChange = () => {} } = {}) {
  const root = createElementWithText("div", "admin-image-picker");
  const list = createElementWithText("div", "admin-image-picker-list");
  const message = createElementWithText("p", "admin-image-picker-message");
  message.hidden = true;
  // Bouton d'ajout : vert, comme tous les boutons qui ajoutent quelque chose.
  const addButton = createElementWithText("label", "button button-add admin-image-picker-add");
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.multiple = max > 1;
  addButton.append(input, createIcon("imagePlus"), createElementWithText("span", "", label));
  // Filmer sur place : appareil photo du téléphone, ou caméra de l'ordinateur dans une fenêtre.
  const shootButton = createElementWithText("label", "button button-add admin-image-picker-add");
  const shootInput = document.createElement("input");
  shootInput.type = "file";
  shootInput.accept = "image/*";
  shootInput.setAttribute("capture", "environment");
  shootButton.append(shootInput, createIcon("camera"), createElementWithText("span", "", "Prendre une photo"));
  const actions = createElementWithText("div", "admin-image-picker-actions");
  actions.append(addButton, shootButton);
  root.append(list, actions, message);

  /** @type {Array<{imageId: number|null, element: HTMLElement, picture: HTMLImageElement, caption: object}>} */
  let items = [];
  let pendingUploads = 0;

  function refresh() {
    actions.hidden = items.length >= max;
  }

  function showMessage(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  function addItem(source, imageId = null) {
    const element = createElementWithText("figure", "admin-image-picker-item");
    if (imageId === null) element.classList.add("is-uploading");
    const thumbnail = createElementWithText("div", "admin-image-picker-thumbnail");
    const picture = document.createElement("img");
    picture.src = source;
    picture.alt = "";
    picture.loading = "lazy";
    const zoomButton = createZoomButton("", picture, () => items.map((candidate) => (
      { src: candidate.picture.src, caption: candidate.caption.input.value.trim() })));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "admin-image-picker-remove";
    remove.setAttribute("aria-label", "Retirer cette photo");
    remove.append(createIcon("close"));
    thumbnail.append(zoomButton, remove);
    const item = { imageId, element, picture, caption: null };
    item.caption = createCaptionInput(item, showMessage);
    element.append(thumbnail, item.caption.input);
    remove.addEventListener("click", async () => {
      if (!(await confirmDeletion({ title: "Retirer cette photo ?", message: "Elle ne sera plus jointe." }))) return;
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

  shootButton.addEventListener("click", async (event) => {
    if (usesTouchCamera()) return; // téléphone : l'appareil photo s'ouvre tout seul
    event.preventDefault();
    try {
      const photo = await openCamera();
      if (photo) await addFiles([photo]);
    } catch (error) {
      console.warn("Caméra indisponible, choix de fichier :", error);
      showMessage("Caméra indisponible : choisissez une image.");
      input.click();
    }
  });
  shootInput.addEventListener("change", () => {
    const files = [...shootInput.files];
    shootInput.value = "";
    addFiles(files);
  });
  input.addEventListener("change", () => {
    const files = [...input.files];
    input.value = "";
    addFiles(files);
  });

  async function addFiles(chosen) {
    const files = chosen.filter((file) => file.type.startsWith("image/"));
    showMessage("");
    const room = max - items.length;
    if (files.length > room) showMessage(`Au plus ${max} photo${max > 1 ? "s" : ""} : les suivantes sont ignorées.`);
    const accepted = files.slice(0, Math.max(0, room));
    for (const [index, file] of accepted.entries()) {
      pendingUploads += 1;
      let item = null;
      try {
        const edited = await openImageEditor(file, accepted.length > 1 ? `image ${index + 1} sur ${accepted.length}` : "");
        if (!edited) continue;
        item = addItem(edited.previewUrl);
        item.caption.input.focus({ preventScroll: true }); // la page ne bouge pas
        const uploaded = await imageApi.upload(edited.dataBase64, item.caption.input.value.trim() || null);
        item.imageId = uploaded.image_id;
        item.caption.setSaved(uploaded.caption ?? "");
        item.element.classList.remove("is-uploading");
        // Texte tapé pendant l'envoi : enregistré maintenant que l'image existe.
        item.caption.input.dispatchEvent(new Event("change"));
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
  }

  return {
    element: root,
    /** Remplace la liste par des images déjà enregistrées (avec leur texte). */
    async setImageIds(imageIds) {
      items = [];
      list.replaceChildren();
      showMessage("");
      const added = (imageIds ?? []).map((imageId) => addItem(imageApi.fileUrl(imageId), imageId));
      refresh();
      if (added.length) {
        const captions = await knownCaptions();
        for (const item of added) item.caption.setSaved(captions.get(item.imageId) ?? "");
      }
    },
    getImageIds: () => items.filter((item) => item.imageId !== null).map((item) => item.imageId),
    isBusy: () => pendingUploads > 0,
  };
}

/** Vignettes en lecture seule (demandes, propositions) : un clic ouvre l'image en grand. */
export function createImageStrip(imageIds) {
  const strip = createElementWithText("div", "admin-image-strip");
  for (const imageId of imageIds ?? []) {
    const picture = document.createElement("img");
    picture.src = imageApi.fileUrl(imageId);
    picture.alt = `Photo n° ${imageId}`;
    picture.loading = "lazy";
    const zoomButton = createZoomButton("", picture, () => [...strip.querySelectorAll("img")].map(({ src, alt }) => ({ src, caption: alt })));
    picture.addEventListener("error", () => zoomButton.remove(), { once: true });
    strip.append(zoomButton);
  }
  return strip;
}

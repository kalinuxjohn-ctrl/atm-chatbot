/**
 * Choix de photos dans un formulaire (proposition de solution, pièces) :
 * chaque photo s'ouvre d'abord dans la fenêtre de retouche (recadrer,
 * entourer, flécher, écrire), puis est réduite (1600 px, JPEG), envoyée tout
 * de suite et montrée en vignette avec une croix pour la retirer.
 * getImageIds() donne les numéros à joindre à la demande.
 */

import { uploadImage } from "../services/api/imageApi.js";
import { createElement } from "../utils/dom.js";
import { createIcon } from "./icons.js";
import { confirmDeletion } from "./deletionDialog.js";
import { openImageEditor } from "./imageEditor.js";
import { openCamera, usesTouchCamera } from "./cameraCapture.js";

const MAX_SIDE_PX = 1600;
const JPEG_QUALITY = 0.82;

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
 * @param {object} options
 * @param {() => number} options.getTechnicianId
 * @param {string} [options.label]
 * @param {number} [options.max]
 */
export function createImagePicker({ getTechnicianId, label = "Ajouter des photos", max = 6 }) {
  const root = createElement("div", "image-picker");
  const list = createElement("div", "image-picker-list");
  const message = createElement("p", "image-picker-message");
  message.hidden = true;
  const addButton = createElement("label", "image-picker-add");
  const input = createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.multiple = true;
  addButton.append(input, createIcon("imagePlus"), createElement("span", "", label));
  // Prendre la photo sur place : appareil photo du téléphone, ou caméra de l'ordinateur (cameraCapture.js).
  const shootButton = createElement("label", "image-picker-add image-picker-shoot");
  const shootInput = createElement("input");
  shootInput.type = "file";
  shootInput.accept = "image/*";
  shootInput.setAttribute("capture", "environment");
  shootButton.append(shootInput, createIcon("camera"), createElement("span", "", "Prendre une photo"));
  const actions = createElement("div", "image-picker-actions");
  actions.append(addButton, shootButton);
  root.append(list, actions, message);

  /** @type {Array<{imageId: number|null, previewUrl: string, element: HTMLElement}>} */
  let items = [];
  let pendingUploads = 0;

  function refresh() {
    addButton.hidden = items.length >= max;
  }

  function showMessage(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  function addItem(previewUrl) {
    const element = createElement("figure", "image-picker-item is-uploading");
    const picture = createElement("img");
    picture.src = previewUrl;
    picture.alt = "";
    const remove = createElement("button", "image-picker-remove");
    remove.type = "button";
    remove.setAttribute("aria-label", "Retirer cette photo");
    remove.append(createIcon("close"));
    element.append(picture, remove);
    const item = { imageId: null, previewUrl, element };
    remove.addEventListener("click", async () => {
      if (!(await confirmDeletion({ title: "Retirer cette photo ?", message: "Elle ne sera plus jointe." }))) return;
      items = items.filter((candidate) => candidate !== item);
      element.remove();
      refresh();
    });
    items.push(item);
    list.append(element);
    refresh();
    return item;
  }

  // Ordinateur : la caméra s'ouvre dans une fenêtre ; si elle est absente ou refusée, choix de fichier.
  shootButton.addEventListener("click", async (event) => {
    if (usesTouchCamera() || shootInput.disabled) return; // téléphone : l'appareil photo s'ouvre tout seul
    event.preventDefault();
    try {
      const photo = await openCamera();
      if (photo) await addFiles([photo]);
    } catch (error) {
      console.warn("Caméra indisponible, choix de fichier :", error);
      showMessage("Caméra indisponible : choisissez une photo.");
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
    if (files.length > room) showMessage(`Au plus ${max} photos : les suivantes sont ignorées.`);
    const accepted = files.slice(0, Math.max(0, room));
    for (const [index, file] of accepted.entries()) {
      pendingUploads += 1;
      let item = null;
      try {
        // Retouche une seule fois, avant l'envoi. Fenêtre fermée : photo ignorée.
        // Si la retouche est impossible (navigateur trop ancien), la photo part telle quelle.
        let edited;
        try {
          edited = await openImageEditor(file, accepted.length > 1 ? `photo ${index + 1} sur ${accepted.length}` : "");
        } catch (editorError) {
          console.error("Retouche impossible :", editorError);
          edited = await shrinkToJpeg(file);
        }
        if (!edited) continue;
        const { dataBase64, previewUrl } = edited;
        item = addItem(previewUrl);
        const { imageId } = await uploadImage({ technicianId: getTechnicianId(), dataBase64 });
        item.imageId = imageId;
        item.element.classList.remove("is-uploading");
      } catch (error) {
        console.error("Photo non envoyée :", error);
        if (item) {
          items = items.filter((candidate) => candidate !== item);
          item.element.remove();
          refresh();
        }
        showMessage("Une photo n'a pas pu être envoyée. Réessayez.");
      } finally {
        pendingUploads -= 1;
      }
    }
  }

  return {
    element: root,
    getImageIds: () => items.filter((item) => item.imageId !== null).map((item) => item.imageId),
    isBusy: () => pendingUploads > 0,
    setDisabled(isDisabled) {
      input.disabled = isDisabled;
      shootInput.disabled = isDisabled;
      root.classList.toggle("is-disabled", isDisabled);
    },
    reset() {
      items = [];
      list.replaceChildren();
      showMessage("");
      refresh();
    },
  };
}

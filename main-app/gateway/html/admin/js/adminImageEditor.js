/**
 * Retouche d'une image avant son envoi (administration) : recadrer, faire
 * pivoter, dessiner à main levée, écrire du texte, annuler.
 *
 * openImageEditor(file) ouvre la fenêtre et rend une promesse :
 *   { dataBase64, previewUrl }  image retouchée (JPEG, 1600 px au plus)
 *   null                        fenêtre fermée sans valider
 *
 * L'image est retouchée en pleine définition dans un canevas de travail ;
 * l'écran n'en montre qu'une version réduite (les coordonnées du pointeur
 * sont ramenées à l'échelle de l'image).
 */

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";

const MAX_SIDE_PX = 1600;
const JPEG_QUALITY = 0.85;
const MAX_UNDO = 25;
const COLORS = [
  ["#e53935", "Rouge"], ["#fdd835", "Jaune"], ["#43a047", "Vert"],
  ["#1e88e5", "Bleu"], ["#ffffff", "Blanc"], ["#111111", "Noir"],
];
const SIZES = [["fin", "Fin", 0.004], ["moyen", "Moyen", 0.008], ["epais", "Épais", 0.016]];

let editor = null;

function copyCanvas(source) {
  const copy = document.createElement("canvas");
  copy.width = source.width;
  copy.height = source.height;
  copy.getContext("2d").drawImage(source, 0, 0);
  return copy;
}

function toolButton(label, iconName, title) {
  const button = createElementWithText("button", "image-editor-tool");
  button.type = "button";
  if (iconName) button.append(createIcon(iconName));
  button.append(createElementWithText("span", "", label));
  button.title = title ?? label;
  return button;
}

function buildEditor() {
  const dialog = createElementWithText("dialog", "image-editor");
  dialog.setAttribute("aria-label", "Retoucher l'image");
  const header = createElementWithText("header", "image-editor-header");
  const title = createElementWithText("h2", "", "Retoucher l'image");
  const hint = createElementWithText("p", "image-editor-hint", "");
  header.append(title, hint);

  const toolbar = createElementWithText("div", "image-editor-toolbar");
  toolbar.setAttribute("role", "toolbar");
  const modeButtons = {
    crop: toolButton("Recadrer", "image", "Tracez le cadre à garder"),
    draw: toolButton("Dessiner", "edit", "Dessinez à main levée"),
    text: toolButton("Texte", "clipboardList", "Touchez l'image à l'endroit du texte"),
  };
  const rotateButton = toolButton("Pivoter", "refresh", "Pivoter d'un quart de tour");
  const undoButton = toolButton("Annuler", "arrowLeft", "Annuler la dernière retouche");
  const resetButton = toolButton("Tout effacer", "trash", "Revenir à l'image d'origine");
  const colorGroup = createElementWithText("div", "image-editor-colors");
  colorGroup.setAttribute("role", "radiogroup");
  colorGroup.setAttribute("aria-label", "Couleur");
  const colorButtons = COLORS.map(([value, label]) => {
    const swatch = createElementWithText("button", "image-editor-swatch");
    swatch.type = "button";
    swatch.style.setProperty("--swatch", value);
    swatch.title = label;
    swatch.setAttribute("aria-label", label);
    swatch.dataset.color = value;
    colorGroup.append(swatch);
    return swatch;
  });
  const sizeSelect = document.createElement("select");
  sizeSelect.className = "image-editor-size";
  sizeSelect.setAttribute("aria-label", "Épaisseur et taille du texte");
  for (const [value, label] of SIZES) sizeSelect.add(new Option(label, value));
  sizeSelect.value = "moyen";
  const applyCropButton = createElementWithText("button", "button button-add button-small", "Appliquer le recadrage");
  applyCropButton.type = "button";
  applyCropButton.hidden = true;
  toolbar.append(...Object.values(modeButtons), rotateButton, colorGroup, sizeSelect, undoButton, resetButton, applyCropButton);

  const stage = createElementWithText("div", "image-editor-stage");
  const frame = createElementWithText("div", "image-editor-frame");
  const view = document.createElement("canvas");
  view.className = "image-editor-view";
  const overlay = document.createElement("canvas");
  overlay.className = "image-editor-overlay";
  const textInput = document.createElement("input");
  textInput.type = "text";
  textInput.className = "image-editor-text-input";
  textInput.maxLength = 120;
  textInput.placeholder = "Tapez le texte puis Entrée";
  textInput.hidden = true;
  frame.append(view, overlay, textInput);
  stage.append(frame);

  const footer = createElementWithText("footer", "image-editor-footer");
  const cancelButton = createElementWithText("button", "button button-secondary", "Annuler");
  cancelButton.type = "button";
  const validateButton = createElementWithText("button", "button button-add", "Valider l'image");
  validateButton.type = "button";
  footer.append(cancelButton, validateButton);

  dialog.append(header, toolbar, stage, footer);
  document.body.append(dialog);

  // ---- état ---------------------------------------------------------------
  let work = null; // canevas de l'image retouchée, en pleine définition
  let original = null;
  let history = [];
  let mode = "draw";
  let color = COLORS[0][0];
  let crop = null; // { x, y, w, h } en pixels de l'image
  let drag = null;
  let pendingText = null; // { x, y } en pixels de l'image
  let resolveCurrent = null;

  const HINTS = {
    crop: "Tracez le cadre à garder, puis « Appliquer le recadrage ».",
    draw: "Dessinez sur l'image pour entourer ou montrer une pièce.",
    text: "Touchez l'image là où le texte doit apparaître, tapez-le puis Entrée.",
  };

  function render() {
    view.width = work.width;
    view.height = work.height;
    overlay.width = work.width;
    overlay.height = work.height;
    view.getContext("2d").drawImage(work, 0, 0);
    drawOverlay();
    undoButton.disabled = history.length === 0;
  }

  function drawOverlay() {
    const context = overlay.getContext("2d");
    context.clearRect(0, 0, overlay.width, overlay.height);
    if (mode !== "crop" || !crop || crop.w < 2 || crop.h < 2) return;
    context.fillStyle = "rgb(0 0 0 / 55%)";
    context.fillRect(0, 0, overlay.width, overlay.height);
    context.clearRect(crop.x, crop.y, crop.w, crop.h);
    context.strokeStyle = "#ffffff";
    context.lineWidth = Math.max(2, work.width / 400);
    context.setLineDash([context.lineWidth * 4, context.lineWidth * 3]);
    context.strokeRect(crop.x, crop.y, crop.w, crop.h);
  }

  function setMode(nextMode) {
    mode = nextMode;
    crop = null;
    commitText(false);
    for (const [name, button] of Object.entries(modeButtons)) {
      button.setAttribute("aria-pressed", String(name === mode));
    }
    applyCropButton.hidden = true;
    overlay.style.cursor = mode === "text" ? "text" : "crosshair";
    hint.textContent = HINTS[mode];
    drawOverlay();
  }

  function setColor(nextColor) {
    color = nextColor;
    for (const swatch of colorButtons) {
      swatch.setAttribute("aria-checked", String(swatch.dataset.color === color));
      swatch.setAttribute("role", "radio");
    }
    if (!textInput.hidden) textInput.style.color = color;
  }

  function sizeRatio() {
    return SIZES.find(([value]) => value === sizeSelect.value)[2];
  }

  function remember() {
    history.push(copyCanvas(work));
    if (history.length > MAX_UNDO) history.shift();
  }

  /** Position du pointeur en pixels de l'image. */
  function imagePoint(event) {
    const box = overlay.getBoundingClientRect();
    return {
      x: Math.min(work.width, Math.max(0, ((event.clientX - box.left) / box.width) * work.width)),
      y: Math.min(work.height, Math.max(0, ((event.clientY - box.top) / box.height) * work.height)),
    };
  }

  function strokeWidth() {
    return Math.max(2, Math.max(work.width, work.height) * sizeRatio());
  }

  function fontSize() {
    return Math.max(14, Math.max(work.width, work.height) * sizeRatio() * 4.5);
  }

  function commitText(keep = true) {
    if (!pendingText) return;
    const value = textInput.value.trim();
    if (keep && value) {
      remember();
      const context = work.getContext("2d");
      const size = fontSize();
      context.font = `700 ${size}px system-ui, sans-serif`;
      context.textBaseline = "top";
      context.lineJoin = "round";
      context.lineWidth = size / 6;
      // Contour clair ou sombre : le texte reste lisible sur toute photo.
      context.strokeStyle = color === "#ffffff" || color === "#fdd835" ? "#111111" : "#ffffff";
      context.strokeText(value, pendingText.x, pendingText.y);
      context.fillStyle = color;
      context.fillText(value, pendingText.x, pendingText.y);
      render();
    }
    pendingText = null;
    textInput.value = "";
    textInput.hidden = true;
  }

  // ---- pointeur -------------------------------------------------------------
  overlay.addEventListener("pointerdown", (event) => {
    if (!work) return;
    event.preventDefault();
    const point = imagePoint(event);
    if (mode === "text") {
      commitText(true);
      pendingText = point;
      const box = overlay.getBoundingClientRect();
      textInput.style.left = `${event.clientX - box.left}px`;
      textInput.style.top = `${event.clientY - box.top}px`;
      textInput.style.color = color;
      textInput.hidden = false;
      textInput.focus();
      return;
    }
    overlay.setPointerCapture(event.pointerId);
    if (mode === "draw") {
      remember();
      const context = work.getContext("2d");
      context.strokeStyle = color;
      context.lineWidth = strokeWidth();
      context.lineCap = "round";
      context.lineJoin = "round";
      context.beginPath();
      context.moveTo(point.x, point.y);
      context.lineTo(point.x + 0.01, point.y + 0.01);
      context.stroke();
      drag = point;
      view.getContext("2d").drawImage(work, 0, 0);
    } else if (mode === "crop") {
      drag = point;
      crop = { x: point.x, y: point.y, w: 0, h: 0 };
      applyCropButton.hidden = true;
    }
  });

  overlay.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const point = imagePoint(event);
    if (mode === "draw") {
      const context = work.getContext("2d");
      context.lineTo(point.x, point.y);
      context.stroke();
      view.getContext("2d").drawImage(work, 0, 0);
    } else if (mode === "crop") {
      crop = {
        x: Math.min(drag.x, point.x), y: Math.min(drag.y, point.y),
        w: Math.abs(point.x - drag.x), h: Math.abs(point.y - drag.y),
      };
      drawOverlay();
    }
  });

  function endDrag() {
    if (!drag) return;
    drag = null;
    if (mode === "draw") render();
    if (mode === "crop") applyCropButton.hidden = !(crop && crop.w > 10 && crop.h > 10);
  }
  overlay.addEventListener("pointerup", endDrag);
  overlay.addEventListener("pointercancel", endDrag);

  // ---- boutons --------------------------------------------------------------
  for (const [name, button] of Object.entries(modeButtons)) {
    button.addEventListener("click", () => setMode(name));
  }
  for (const swatch of colorButtons) {
    swatch.addEventListener("click", () => setColor(swatch.dataset.color));
  }
  applyCropButton.addEventListener("click", () => {
    if (!crop) return;
    remember();
    const cropped = document.createElement("canvas");
    cropped.width = Math.round(crop.w);
    cropped.height = Math.round(crop.h);
    cropped.getContext("2d").drawImage(work, crop.x, crop.y, crop.w, crop.h, 0, 0, cropped.width, cropped.height);
    work = cropped;
    crop = null;
    applyCropButton.hidden = true;
    render();
  });
  rotateButton.addEventListener("click", () => {
    commitText(true);
    remember();
    const rotated = document.createElement("canvas");
    rotated.width = work.height;
    rotated.height = work.width;
    const context = rotated.getContext("2d");
    context.translate(rotated.width, 0);
    context.rotate(Math.PI / 2);
    context.drawImage(work, 0, 0);
    work = rotated;
    crop = null;
    render();
  });
  undoButton.addEventListener("click", () => {
    commitText(false);
    const previous = history.pop();
    if (!previous) return;
    work = previous;
    crop = null;
    applyCropButton.hidden = true;
    render();
  });
  resetButton.addEventListener("click", () => {
    commitText(false);
    remember();
    work = copyCanvas(original);
    crop = null;
    applyCropButton.hidden = true;
    render();
  });
  textInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitText(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      commitText(false);
    }
  });

  function finish(result) {
    const resolve = resolveCurrent;
    resolveCurrent = null;
    if (dialog.open) dialog.close();
    work = null;
    original = null;
    history = [];
    resolve?.(result);
  }
  cancelButton.addEventListener("click", () => finish(null));
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!textInput.hidden) return;
    finish(null);
  });
  validateButton.addEventListener("click", () => {
    commitText(true);
    const output = document.createElement("canvas");
    const scale = Math.min(1, MAX_SIDE_PX / Math.max(work.width, work.height));
    output.width = Math.round(work.width * scale);
    output.height = Math.round(work.height * scale);
    const context = output.getContext("2d");
    context.fillStyle = "#ffffff"; // JPEG sans transparence
    context.fillRect(0, 0, output.width, output.height);
    context.drawImage(work, 0, 0, output.width, output.height);
    const dataUrl = output.toDataURL("image/jpeg", JPEG_QUALITY);
    finish({ dataBase64: dataUrl.split(",")[1], previewUrl: dataUrl });
  });

  return {
    async open(file, label) {
      if (resolveCurrent) finish(null);
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const scale = Math.min(1, MAX_SIDE_PX / Math.max(bitmap.width, bitmap.height));
      original = document.createElement("canvas");
      original.width = Math.round(bitmap.width * scale);
      original.height = Math.round(bitmap.height * scale);
      original.getContext("2d").drawImage(bitmap, 0, 0, original.width, original.height);
      bitmap.close();
      work = copyCanvas(original);
      history = [];
      title.textContent = label ? `Retoucher l'image — ${label}` : "Retoucher l'image";
      setColor(color);
      setMode("draw");
      render();
      dialog.showModal();
      validateButton.focus();
      return new Promise((resolve) => { resolveCurrent = resolve; });
    },
  };
}

/**
 * @param {File} file image choisie
 * @param {string} [label] précision dans le titre, ex. « image 2 sur 3 »
 * @returns {Promise<{dataBase64: string, previewUrl: string} | null>}
 */
export function openImageEditor(file, label) {
  editor ??= buildEditor();
  return editor.open(file, label);
}

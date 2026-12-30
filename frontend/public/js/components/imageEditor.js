/**
 * Retouche d'une photo avant son envoi (technicien), avec la bibliothèque
 * Fabric.js (vendor/fabric, licence MIT). Même fenêtre que dans
 * l'administration (main-app/gateway/html/admin/js/adminImageEditor.js) :
 * garder les deux copies identiques, aux imports près.
 * - Déplacer : choisir un élément pour le déplacer, l'agrandir, le tourner ;
 * - Crayon (main levée), Rectangle, Cercle, Flèche ;
 * - Texte : toucher l'image, écrire ; la zone prend la taille de son texte
 *   et se déplace / s'agrandit comme un texte de statut WhatsApp ;
 * - avec n'importe quel outil, attraper une forme déjà dessinée la déplace ;
 *   toucher ailleurs dessine ;
 * - Recadrer, Pivoter, Supprimer l'élément, Annuler (Ctrl+Z), Refaire
 *   (Ctrl+Y ou Ctrl+Maj+Z), Tout effacer.
 *
 * openImageEditor(file, label) ouvre la fenêtre et rend une promesse :
 *   { dataBase64, previewUrl }  image retouchée (JPEG, 1600 px au plus)
 *   null                        fenêtre fermée sans valider
 *
 * L'écran montre l'image réduite ; l'export repasse en pleine définition
 * (multiplier = 1 / échelle). Les coordonnées du pointeur sont gérées par
 * Fabric : un trait arrive exactement sous le doigt.
 */

import {
  ActiveSelection, Canvas, Ellipse, FabricImage, IText, Path, PencilBrush, Rect, util,
} from "../../vendor/fabric/fabric.min.js";
import { createElement as createElementWithText } from "../utils/dom.js";
import { createIcon } from "./icons.js";
import { confirmDeletion } from "./deletionDialog.js";
import { createCropFrame } from "./imageCropFrame.js";

const MAX_SIDE_PX = 1600;
const JPEG_QUALITY = 0.85;
const MAX_UNDO = 30;
const COLORS = [
  ["#e53935", "Rouge"], ["#fdd835", "Jaune"], ["#43a047", "Vert"],
  ["#1e88e5", "Bleu"], ["#ffffff", "Blanc"], ["#111111", "Noir"],
];
// Épaisseur des traits (pixels à l'écran) et taille du texte (part de la hauteur de l'image).
const SIZES = { fin: [2, 0.04], moyen: [4, 0.06], epais: [7, 0.09] };
const SHAPE_TOOLS = ["rect", "ellipse", "arrow"];
const TOOLS = [
  ["select", "Déplacer", "pointer", "Touchez un élément pour le déplacer, l'agrandir ou le tourner."],
  ["draw", "Crayon", "edit", "Dessinez à main levée."],
  ["rect", "Rectangle", "rectangle", "Faites glisser pour tracer un rectangle. Attrapez une forme pour la déplacer."],
  ["ellipse", "Cercle", "circle", "Faites glisser pour entourer une zone. Attrapez une forme pour la déplacer."],
  ["arrow", "Flèche", "arrowUpRight", "Faites glisser du début de la flèche jusqu'à sa pointe. Attrapez une forme pour la déplacer."],
  ["text", "Texte", "text", "Touchez l'image à l'endroit du texte, puis écrivez. Touchez un texte existant pour le modifier."],
  ["crop", "Recadrer", "crop", "Tirez les crochets autour de l'image pour garder la partie voulue."],
];

function toolButton(label, iconName, title) {
  const button = createElementWithText("button", "image-editor-tool");
  button.type = "button";
  button.append(createIcon(iconName), createElementWithText("span", "", label));
  button.title = title;
  return button;
}

/** Section titrée du panneau d'outils (« Outils », « Couleur »…). */
function panelSection(title, ...content) {
  const section = createElementWithText("section", "image-editor-section");
  section.append(createElementWithText("h3", "image-editor-section-title", title), ...content);
  return section;
}

/** Image du fichier, réduite à MAX_SIDE_PX, dans un canevas (la « base » des retouches). */
async function loadBase(file) {
  const url = URL.createObjectURL(file);
  try {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    const ratio = Math.min(1, MAX_SIDE_PX / Math.max(picture.naturalWidth, picture.naturalHeight));
    const base = document.createElement("canvas");
    base.width = Math.max(1, Math.round(picture.naturalWidth * ratio));
    base.height = Math.max(1, Math.round(picture.naturalHeight * ratio));
    base.getContext("2d").drawImage(picture, 0, 0, base.width, base.height);
    return base;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Chemin d'une flèche de (x1, y1) à (x2, y2), pointe comprise. */
function arrowPath(x1, y1, x2, y2, width) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const head = Math.max(12, width * 4);
  const left = [x2 - head * Math.cos(angle - Math.PI / 7), y2 - head * Math.sin(angle - Math.PI / 7)];
  const right = [x2 - head * Math.cos(angle + Math.PI / 7), y2 - head * Math.sin(angle + Math.PI / 7)];
  return `M ${x1} ${y1} L ${x2} ${y2} M ${left[0]} ${left[1]} L ${x2} ${y2} L ${right[0]} ${right[1]}`;
}

export function openImageEditor(file, label = "") {
  return new Promise((resolve) => {
    const dialog = createElementWithText("dialog", "image-editor");
    dialog.setAttribute("aria-label", "Retoucher l'image");
    const header = createElementWithText("header", "image-editor-header");
    const hint = createElementWithText("p", "image-editor-hint", "Chargement de l'image…");
    header.append(createElementWithText("h2", "", label ? `Retoucher l'image (${label})` : "Retoucher l'image"), hint);

    const toolbar = createElementWithText("div", "image-editor-toolbar");
    toolbar.setAttribute("role", "toolbar");
    const toolButtons = new Map(TOOLS.map(([name, text, icon, title]) => [name, toolButton(text, icon, title)]));
    const toolGroup = createElementWithText("div", "image-editor-tools");
    toolGroup.append(...[...toolButtons].filter(([name]) => name !== "crop").map(([, button]) => button));

    const colorGroup = createElementWithText("div", "image-editor-colors");
    colorGroup.setAttribute("role", "radiogroup");
    colorGroup.setAttribute("aria-label", "Couleur");
    const colorButtons = COLORS.map(([value, name]) => {
      const swatch = createElementWithText("button", "image-editor-swatch");
      swatch.type = "button";
      swatch.style.setProperty("--swatch", value);
      swatch.title = name;
      swatch.setAttribute("aria-label", name);
      swatch.setAttribute("role", "radio");
      swatch.dataset.color = value;
      colorGroup.append(swatch);
      return swatch;
    });
    // Taille : trois boutons (Fin / Moyen / Épais) ; sizeSelect.value garde le choix.
    const sizeSelect = createElementWithText("div", "image-editor-sizes");
    sizeSelect.setAttribute("role", "radiogroup");
    sizeSelect.setAttribute("aria-label", "Épaisseur du trait et taille du texte");
    sizeSelect.value = "moyen";
    const sizeButtons = [["fin", "Fin"], ["moyen", "Moyen"], ["epais", "Épais"]].map(([value, text]) => {
      const button = createElementWithText("button", "image-editor-size", text);
      button.type = "button";
      button.dataset.size = value;
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(value === sizeSelect.value));
      sizeSelect.append(button);
      return button;
    });

    const rotateButton = toolButton("Pivoter", "rotate", "Pivoter d'un quart de tour");
    const deleteButton = toolButton("Supprimer", "trash", "Supprimer l'élément choisi (touche Suppr)");
    const undoButton = toolButton("Annuler", "undo", "Annuler la dernière retouche (Ctrl+Z)");
    const resetButton = toolButton("Tout effacer", "trash", "Revenir à l'image d'origine");
    deleteButton.classList.add("is-danger");
    resetButton.classList.add("is-danger");
    const applyCropButton = createElementWithText("button", "button button-add image-editor-apply", "Appliquer");
    applyCropButton.title = "Appliquer le recadrage";
    applyCropButton.type = "button";
    applyCropButton.hidden = true;
    const imageGroup = createElementWithText("div", "image-editor-tools");
    imageGroup.append(toolButtons.get("crop"), rotateButton, applyCropButton);
    const editGroup = createElementWithText("div", "image-editor-tools");
    editGroup.append(undoButton, deleteButton, resetButton);
    const colorSection = panelSection("Couleur", colorGroup);
    const sizeSection = panelSection("Taille", sizeSelect);
    colorSection.classList.add("image-editor-drawing-only");
    sizeSection.classList.add("image-editor-drawing-only");
    toolbar.append(
      panelSection("Dessiner", toolGroup),
      colorSection,
      sizeSection,
      panelSection("Image", imageGroup),
      panelSection("Corriger", editGroup),
    );

    const stage = createElementWithText("div", "image-editor-stage");
    const canvasElement = document.createElement("canvas");
    stage.append(canvasElement);
    // L'image tient toujours dans la zone : le champ caché où l'on tape un texte ne doit pas
    // la faire défiler quand le curseur s'approche d'un bord.
    stage.addEventListener("scroll", () => {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
    });
    const body = createElementWithText("div", "image-editor-body");
    body.append(toolbar, stage);

    const footer = createElementWithText("footer", "image-editor-footer");
    const cancelButton = createElementWithText("button", "button button-secondary", "Annuler");
    cancelButton.type = "button";
    const validateButton = createElementWithText("button", "button button-add", "Valider l'image");
    validateButton.type = "button";
    validateButton.disabled = true;
    footer.append(cancelButton, validateButton);
    dialog.append(header, body, footer);
    document.body.append(dialog);
    dialog.showModal();

    let canvas = null;
    let original = null; // base d'origine (pour « Tout effacer »)
    let base = null; // base actuelle (après recadrages et rotations)
    let scale = 1;
    let tool = "select";
    let color = COLORS[0][0];
    let history = [];
    let redoStack = []; // états annulés, pour « Refaire » (Ctrl+Y)
    let quiet = false; // vrai pendant les changements qui ne vont pas dans l'historique
    let cropFrame = null;
    let drawing = null; // forme en cours de tracé : { start, shape }
    let finished = false;

    const stageObserver = new ResizeObserver(() => fitToStage());
    stageObserver.observe(stage);

    function finish(result) {
      if (finished) return;
      finished = true;
      stageObserver.disconnect();
      canvas?.dispose();
      dialog.close();
      dialog.remove();
      resolve(result);
    }

    const strokeWidth = () => SIZES[sizeSelect.value][0];

    function silently(change) {
      quiet = true;
      try {
        change();
      } finally {
        quiet = false;
      }
    }

    /** Échelle d'affichage : l'image entière tient dans la zone à droite du panneau d'outils. */
    function displayScale(source) {
      // La fenêtre a une hauteur fixe (CSS) : la zone de l'image a donc une taille connue.
      const maxWidth = Math.max(160, stage.clientWidth - 28);
      const maxHeight = Math.max(160, stage.clientHeight - 28);
      return Math.min(1, maxWidth / source.width, maxHeight / source.height);
    }

    function setBase(nextBase) {
      base = nextBase;
      scale = displayScale(base);
      canvas.setDimensions({ width: Math.round(base.width * scale), height: Math.round(base.height * scale) });
      canvas.backgroundImage = new FabricImage(base, { scaleX: scale, scaleY: scale, originX: "left", originY: "top" });
      fitToStage();
      canvas.requestRenderAll();
    }

    /** La zone de l'image a changé de taille (consigne sur deux lignes, écran tourné…) : l'image y tient toujours en entier. */
    function fitToStage() {
      if (!base || finished) return;
      const ratio = displayScale(base) / scale;
      canvas.setDimensions({ width: `${canvas.getWidth() * ratio}px`, height: `${canvas.getHeight() * ratio}px` }, { cssOnly: true });
    }

    function snapshot() {
      // Plusieurs éléments choisis ensemble : leurs positions sont relatives à la
      // sélection. On la défait le temps de noter leur vraie place sur l'image.
      const active = canvas.getActiveObject();
      if (active instanceof ActiveSelection) {
        const selected = active.getObjects();
        silently(() => {
          canvas.discardActiveObject();
        });
        const saved = snapshot();
        silently(() => {
          canvas.setActiveObject(new ActiveSelection(selected, { canvas }));
          canvas.requestRenderAll();
        });
        return saved;
      }
      return { base, objects: canvas.getObjects().map((object) => object.toObject()) };
    }

    function remember() {
      if (quiet || !canvas) return;
      history.push(snapshot());
      redoStack = [];
      if (history.length > MAX_UNDO) history.shift();
      undoButton.disabled = history.length < 2;
    }

    async function restore(state) {
      quiet = true;
      try {
        canvas.discardActiveObject();
        canvas.remove(...canvas.getObjects());
        if (state.base !== base) setBase(state.base);
        canvas.add(...await util.enlivenObjects(state.objects));
        canvas.requestRenderAll();
      } finally {
        quiet = false;
      }
      undoButton.disabled = history.length < 2;
    }

    function removeCropFrame() {
      cropFrame?.remove();
      cropFrame = null;
    }

    /** Fusionne les retouches dans l'image en pleine définition (sur une zone si `region`). */
    function flatten(region = {}) {
      removeCropFrame();
      canvas.discardActiveObject();
      canvas.renderAll();
      return canvas.toCanvasElement(1 / scale, region);
    }

    function replaceBase(nextBase) {
      silently(() => canvas.remove(...canvas.getObjects()));
      setBase(nextBase);
      remember();
      setTool("select");
    }

    function setTool(name) {
      if (cropFrame) applyCrop(); // un autre outil est choisi : l'image prend le cadre affiché
      tool = name;
      for (const [toolName, button] of toolButtons) button.setAttribute("aria-pressed", String(toolName === name));
      canvas.isDrawingMode = name === "draw";
      if (canvas.isDrawingMode) {
        canvas.freeDrawingBrush = new PencilBrush(canvas);
        canvas.freeDrawingBrush.color = color;
        canvas.freeDrawingBrush.width = strokeWidth();
      }
      // Avec un outil de dessin, toucher une forme existante l'attrape (pour la
      // déplacer) ; toucher ailleurs dessine. Seul le crayon ignore les formes.
      canvas.skipTargetFind = name === "draw";
      canvas.selection = name === "select";
      if (name !== "select") canvas.discardActiveObject();
      applyCropButton.hidden = name !== "crop";
      dialog.classList.toggle("is-cropping", name === "crop");
      hint.textContent = TOOLS.find(([toolName]) => toolName === name)[3];
      if (name === "crop") {
        cropFrame = createCropFrame(canvasElement.parentElement);
      }
      canvas.requestRenderAll();
    }

    function setColor(value) {
      color = value;
      for (const swatch of colorButtons) swatch.setAttribute("aria-checked", String(swatch.dataset.color === value));
      if (canvas?.freeDrawingBrush) canvas.freeDrawingBrush.color = value;
      // Changer de couleur recolore aussi l'élément choisi.
      const active = canvas?.getActiveObject();
      if (active) {
        if (active instanceof IText) active.set({ fill: value, stroke: value === "#111111" ? "#ffffff" : "#111111" });
        else active.set({ stroke: value });
        canvas.requestRenderAll();
        remember();
      }
    }

    function arrowShape(start, end) {
      return new Path(arrowPath(start.x, start.y, end.x, end.y, strokeWidth()), {
        fill: "", stroke: color, strokeWidth: strokeWidth(), strokeLineCap: "round", strokeLineJoin: "round", objectCaching: false,
      });
    }

    function startShape(point) {
      const common = {
        left: point.x, top: point.y, fill: "transparent", stroke: color, strokeWidth: strokeWidth(),
        strokeUniform: true, objectCaching: false,
      };
      const shape = tool === "ellipse" ? new Ellipse({ ...common, rx: 1, ry: 1 })
        : tool === "arrow" ? arrowShape(point, { x: point.x + 1, y: point.y + 1 })
          : new Rect({ ...common, width: 1, height: 1 });
      drawing = { start: point, shape };
      silently(() => canvas.add(shape)); // dans l'historique seulement une fois tracée
    }

    function updateShape(point) {
      const { start, shape } = drawing;
      let width = point.x - start.x;
      let height = point.y - start.y;
      if (tool === "square") {
        const side = Math.max(Math.abs(width), Math.abs(height));
        width = Math.sign(width || 1) * side;
        height = Math.sign(height || 1) * side;
      }
      const left = Math.min(start.x, start.x + width);
      const top = Math.min(start.y, start.y + height);
      if (tool === "arrow") {
        drawing.shape = arrowShape(start, point);
        silently(() => {
          canvas.remove(shape);
          canvas.add(drawing.shape);
        });
      } else if (tool === "ellipse") {
        shape.set({ left, top, rx: Math.abs(width) / 2, ry: Math.abs(height) / 2 });
      } else {
        shape.set({ left, top, width: Math.abs(width), height: Math.abs(height) });
      }
      canvas.requestRenderAll();
    }

    function endShape(point) {
      const { start, shape } = drawing;
      drawing = null;
      if (Math.hypot(point.x - start.x, point.y - start.y) < 6) {
        silently(() => canvas.remove(shape)); // simple toucher : pas de forme minuscule
        return;
      }
      shape.setCoords();
      remember();
    }

    function addText(point) {
      const fontSize = Math.round(canvas.getHeight() * SIZES[sizeSelect.value][1]);
      const text = new IText("Texte", {
        left: point.x, top: point.y, originX: "left", originY: "center",
        fontFamily: "system-ui, sans-serif", fontWeight: "700", fontSize,
        fill: color, stroke: color === "#111111" ? "#ffffff" : "#111111", strokeWidth: Math.max(1, fontSize / 14),
        paintFirst: "stroke", editingBorderColor: "#c0532a",
        // La fenêtre est modale : le champ caché où l'on tape doit être DANS la fenêtre.
        hiddenTextareaContainer: stage,
      });
      silently(() => canvas.add(text)); // enregistré à la fin de l'écriture
      setTool("select");
      canvas.setActiveObject(text);
      text.enterEditing();
      text.selectAll();
      hint.textContent = "Écrivez votre texte. Ensuite, faites-le glisser pour le déplacer ; tirez un coin pour l'agrandir.";
    }

    function deleteSelection() {
      const selected = canvas.getActiveObjects();
      if (!selected.length) {
        hint.textContent = "Choisissez d'abord un élément avec « Déplacer ».";
        return;
      }
      canvas.discardActiveObject();
      canvas.remove(...selected);
      canvas.requestRenderAll();
    }

    toolButtons.forEach((button, name) => button.addEventListener("click", () => setTool(name)));
    colorButtons.forEach((swatch) => swatch.addEventListener("click", () => setColor(swatch.dataset.color)));
    sizeButtons.forEach((button) => button.addEventListener("click", () => {
      sizeSelect.value = button.dataset.size;
      sizeButtons.forEach((other) => other.setAttribute("aria-checked", String(other === button)));
      if (canvas?.freeDrawingBrush) canvas.freeDrawingBrush.width = strokeWidth();
    }));
    deleteButton.addEventListener("click", async () => {
      const hasSelection = canvas?.getActiveObjects().length > 0;
      if (hasSelection && !(await confirmDeletion({
        title: "Supprimer l'élément choisi ?",
        message: "Le dessin ou le texte sélectionné sera retiré de l'image.",
      }))) return;
      deleteSelection();
    });
    dialog.addEventListener("keydown", (event) => {
      const editingText = canvas?.getActiveObject()?.isEditing;
      const inField = ["select", "input", "textarea"].includes(event.target.localName);
      if (editingText || inField) return; // Ctrl+Z dans un texte : annule la frappe, pas la retouche
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteSelection();
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "z" && !event.shiftKey) {
          event.preventDefault();
          undo();
        } else if (key === "y" || (key === "z" && event.shiftKey)) {
          event.preventDefault();
          redo();
        }
      }
    });
    async function undo() {
      if (history.length < 2) return;
      removeCropFrame();
      redoStack.push(history.pop());
      await restore(history[history.length - 1]);
      setTool(tool === "crop" ? "select" : tool);
    }

    async function redo() {
      if (!redoStack.length) return;
      removeCropFrame();
      const state = redoStack.pop();
      history.push(state);
      await restore(state);
      setTool(tool === "crop" ? "select" : tool);
    }

    undoButton.addEventListener("click", undo);
    resetButton.addEventListener("click", async () => {
      const confirmed = await confirmDeletion({
        title: "Tout effacer ?",
        message: "Vos retouches seront perdues : l'image d'origine revient.",
        slideLabel: "Glissez pour effacer",
      });
      if (!confirmed) return;
      removeCropFrame();
      await restore({ base: original, objects: [] });
      remember();
      setTool("select");
    });
    rotateButton.addEventListener("click", () => {
      applyCrop();
      const flat = flatten();
      const turned = document.createElement("canvas");
      turned.width = flat.height;
      turned.height = flat.width;
      const context = turned.getContext("2d");
      context.translate(turned.width, 0);
      context.rotate(Math.PI / 2);
      context.drawImage(flat, 0, 0);
      replaceBase(turned);
    });
    function applyCrop() {
      if (!cropFrame) return;
      const box = cropFrame.isChanged() ? cropFrame.getBox() : null;
      removeCropFrame();
      if (!box) return; // cadre intact : rien à couper, les dessins restent modifiables
      const width = canvas.getWidth();
      const height = canvas.getHeight();
      replaceBase(flatten({ left: box.left * width, top: box.top * height, width: box.width * width, height: box.height * height }));
      hint.textContent = "Image recadrée. « Annuler » revient en arrière.";
    }
    applyCropButton.addEventListener("click", () => {
      if (cropFrame?.isChanged()) applyCrop();
      else setTool("select");
    });

    cancelButton.addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      // Échap pendant l'écriture d'un texte : quitte seulement l'écriture.
      const active = canvas?.getActiveObject();
      if (active?.isEditing) active.exitEditing();
      else finish(null);
    });
    validateButton.addEventListener("click", () => {
      const active = canvas.getActiveObject();
      if (active?.isEditing) active.exitEditing();
      // Cadre encore affiché : l'image part telle qu'on la voit cadrée.
      applyCrop();
      canvas.discardActiveObject();
      canvas.renderAll();
      const dataUrl = canvas.toDataURL({ format: "jpeg", quality: JPEG_QUALITY, multiplier: 1 / scale });
      finish({ dataBase64: dataUrl.slice(dataUrl.indexOf(",") + 1), previewUrl: dataUrl });
    });

    loadBase(file).then((loaded) => {
      if (finished) return;
      original = loaded;
      // targetFindTolerance : un trait fin s'attrape sans viser au pixel près.
      canvas = new Canvas(canvasElement, { backgroundColor: "#ffffff", preserveObjectStacking: true, targetFindTolerance: 8 });
      setBase(loaded);
      canvas.on("object:added", (event) => {
        // Texte recréé par « Annuler » : même règle que dans addText.
        if (event.target instanceof IText) event.target.hiddenTextareaContainer = stage;
        // Formes et traits : seul le trait s'attrape (on peut dessiner à l'intérieur d'un rectangle).
        else event.target.perPixelTargetFind = true;
        remember();
      });
      canvas.on("object:removed", remember);
      canvas.on("object:modified", () => remember());
      canvas.on("text:editing:exited", (event) => {
        // Texte vidé : il disparaît au lieu de laisser un cadre vide.
        if (!event.target.text.trim()) canvas.remove(event.target);
        else remember();
      });
      canvas.on("mouse:down", (event) => {
        // Une forme ou un texte a été attrapé : Fabric le déplace, on ne dessine pas.
        if (event.target) {
          if (tool !== "select") canvas.setActiveObject(event.target);
          return;
        }
        if (tool === "text") addText(canvas.getScenePoint(event.e));
        else if (SHAPE_TOOLS.includes(tool)) startShape(canvas.getScenePoint(event.e));
      });
      canvas.on("mouse:move", (event) => {
        if (drawing) updateShape(canvas.getScenePoint(event.e));
      });
      canvas.on("mouse:up", (event) => {
        if (drawing) endShape(canvas.getScenePoint(event.e));
      });
      history = [snapshot()];
      undoButton.disabled = true;
      setColor(COLORS[0][0]);
      setTool("select");
      hint.textContent = "Choisissez un outil à gauche : crayon, rectangle, cercle, flèche, texte ou recadrage.";
      validateButton.disabled = false;
    }).catch(() => {
      hint.textContent = "Cette image ne peut pas être ouverte. Essayez une autre photo (JPEG ou PNG).";
    });
  });
}

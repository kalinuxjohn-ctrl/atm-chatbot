/**
 * Cadre de recadrage posé sur l'image, comme sur un téléphone : des crochets aux
 * quatre coins et un trait au milieu de chaque côté. On les tire pour rogner, on
 * fait glisser l'intérieur pour déplacer le cadre ; ce qui sera coupé est assombri.
 * Deux copies identiques (administration et chat), aux imports près.
 */

import { createElement as createElementWithText } from "../utils/dom.js";

const MIN_SIZE_PX = 64; // garde de la place entre les crochets pour déplacer le cadre
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/**
 * Le cadre est noté en parts de l'image (0 à 1) : il reste juste si l'affichage change de taille.
 * @param {HTMLElement} container zone de l'image, à sa taille affichée (position: relative)
 * @returns {{ getBox: () => { left: number, top: number, width: number, height: number }, isChanged: () => boolean, remove: () => void }}
 */
export function createCropFrame(container) {
  let box = { left: 0, top: 0, right: 1, bottom: 1 }; // toute l'image au départ

  const overlay = createElementWithText("div", "image-crop");
  const shade = createElementWithText("div", "image-crop-shade");
  const keptArea = createElementWithText("div", "image-crop-kept");
  shade.append(keptArea);
  const frame = createElementWithText("div", "image-crop-frame");
  frame.dataset.cropHandle = "move";
  frame.append(...HANDLES.map((name) => {
    const handle = createElementWithText("span", `image-crop-handle is-${name}`);
    handle.dataset.cropHandle = name;
    return handle;
  }));
  overlay.append(shade, frame);

  function render() {
    for (const element of [keptArea, frame]) {
      element.style.left = `${box.left * 100}%`;
      element.style.top = `${box.top * 100}%`;
      element.style.width = `${(box.right - box.left) * 100}%`;
      element.style.height = `${(box.bottom - box.top) * 100}%`;
    }
  }

  let drag = null; // { handle, x, y, box } au début du geste
  overlay.addEventListener("pointerdown", (event) => {
    const handle = event.target.dataset.cropHandle;
    if (!handle || drag || event.button !== 0) return;
    event.preventDefault();
    drag = { pointerId: event.pointerId, handle, x: event.clientX, y: event.clientY, box: { ...box } };
    overlay.setPointerCapture(event.pointerId);
  });
  overlay.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.pointerId) return;
    const { clientWidth, clientHeight } = overlay;
    const moveX = (event.clientX - drag.x) / clientWidth;
    const moveY = (event.clientY - drag.y) / clientHeight;
    const minWidth = Math.min(1, MIN_SIZE_PX / clientWidth);
    const minHeight = Math.min(1, MIN_SIZE_PX / clientHeight);
    const start = drag.box;
    if (drag.handle === "move") {
      const shiftX = clamp(moveX, -start.left, 1 - start.right);
      const shiftY = clamp(moveY, -start.top, 1 - start.bottom);
      box = { left: start.left + shiftX, right: start.right + shiftX, top: start.top + shiftY, bottom: start.bottom + shiftY };
    } else {
      if (drag.handle.includes("w")) box.left = clamp(start.left + moveX, 0, start.right - minWidth);
      if (drag.handle.includes("e")) box.right = clamp(start.right + moveX, start.left + minWidth, 1);
      if (drag.handle.includes("n")) box.top = clamp(start.top + moveY, 0, start.bottom - minHeight);
      if (drag.handle.includes("s")) box.bottom = clamp(start.bottom + moveY, start.top + minHeight, 1);
    }
    render();
  });
  const endDrag = (event) => {
    if (event.pointerId === drag?.pointerId) drag = null;
  };
  overlay.addEventListener("pointerup", endDrag);
  overlay.addEventListener("pointercancel", endDrag);

  render();
  container.append(overlay);
  return {
    getBox: () => ({ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }),
    isChanged: () => box.left > 0 || box.top > 0 || box.right < 1 || box.bottom < 1,
    remove: () => overlay.remove(),
  };
}

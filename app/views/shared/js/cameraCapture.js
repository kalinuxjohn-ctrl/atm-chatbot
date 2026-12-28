/**
 * Prendre une photo avec la caméra, pour la joindre à un formulaire.
 * Copie de app/views/chatbot/js/components/cameraCapture.js (chat du technicien) :
 * garder les deux identiques, aux imports près.
 *
 * - Ordinateur (souris) : une fenêtre montre la vidéo de la caméra en direct ;
 *   « Prendre la photo » fige l'image. Caméra arrière si l'appareil en a une.
 * - Téléphone / tablette (doigt) : l'application photo du téléphone s'ouvre
 *   (champ fichier avec capture="environment"), meilleure qualité et plus simple.
 * - Caméra absente ou refusée : le choix de fichier habituel s'ouvre à la place.
 *
 * openCamera() rend une promesse : un File (image/jpeg) ou null (annulé).
 */

import { createElementWithText as createElement } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";

const JPEG_QUALITY = 0.9;

export const usesTouchCamera = () => window.matchMedia?.("(pointer: coarse)").matches ?? false;

/** Fenêtre de prise de vue (ordinateur). Rejette si la caméra ne peut pas s'ouvrir. */
export async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Caméra non disponible dans ce navigateur.");
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    audio: false,
  });

  return new Promise((resolve) => {
    const dialog = createElement("dialog", "camera-capture");
    dialog.setAttribute("aria-label", "Prendre une photo");
    const header = createElement("header", "camera-capture-header");
    header.append(createElement("h2", "", "Prendre une photo"),
      createElement("p", "", "Cadrez la pièce ou l'écran, puis prenez la photo. Vous pourrez la retoucher ensuite."));
    const video = createElement("video", "camera-capture-video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    const footer = createElement("footer", "camera-capture-footer");
    const cancel = createElement("button", "button button-secondary", "Annuler");
    cancel.type = "button";
    const shoot = createElement("button", "button button-add");
    shoot.type = "button";
    shoot.append(createIcon("camera"), createElement("span", "", "Prendre la photo"));
    footer.append(cancel, shoot);
    dialog.append(header, video, footer);
    document.body.append(dialog);

    let result = null;
    const finish = () => {
      stream.getTracks().forEach((track) => track.stop());
      dialog.remove();
      resolve(result);
    };
    cancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", finish, { once: true });
    shoot.addEventListener("click", () => {
      if (!video.videoWidth) return; // la vidéo n'a pas encore démarré
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0);
      canvas.toBlob((blob) => {
        if (blob) result = new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" });
        dialog.close();
      }, "image/jpeg", JPEG_QUALITY);
    });
    dialog.showModal();
    shoot.focus();
  });
}

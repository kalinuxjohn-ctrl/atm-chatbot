/**
 * Images du catalogue jointes à une réponse du diagnostic (symptômes recoupés,
 * solutions proposées). Le fichier est servi par l'API : api/images/{id}/file.
 */

import { API_BASE_URL } from "../../config.js";

export function catalogImageUrl(imageId) {
  return `${API_BASE_URL}/images/${encodeURIComponent(imageId)}/file`;
}

/** Liste propre et sûre à partir de la réponse du serveur (champ images), [] sinon. */
export function readReplyImages(images) {
  if (!Array.isArray(images)) return [];
  return images
    .filter((image) => Number.isInteger(image?.image_id) && ["symptom", "solution", "part", "photo"].includes(image.kind))
    .map((image) => ({
      imageId: image.image_id,
      url: catalogImageUrl(image.image_id),
      caption: typeof image.caption === "string" ? image.caption : "",
      kind: image.kind,
      label: typeof image.label === "string" ? image.label : "",
    }));
}

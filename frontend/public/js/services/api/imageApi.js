/**
 * Photos du catalogue envoyées par le technicien :
 *   POST /api/images  { content_type, data_base64, caption?, technician_id }  -> { image_id, caption, status }
 * L'image reste « en attente » jusqu'à ce qu'un administrateur valide la demande qui la contient.
 */

import { ApiRequestError, postJson } from "../../core/httpClient.js";

export async function uploadImage({ technicianId, dataBase64, caption = null }) {
  const payload = await postJson("/images", {
    content_type: "image/jpeg",
    data_base64: dataBase64,
    caption,
    technician_id: technicianId,
  });
  if (!Number.isInteger(payload?.image_id)) {
    throw new ApiRequestError("Réponse d'envoi d'image invalide.", { kind: "invalid-response" });
  }
  return { imageId: payload.image_id };
}

/**
 * Canal ouvert de la messagerie (Server-Sent Events).
 *
 * Chaque page connectée garde UNE connexion GET /api/messaging/events.
 * Quand un message est envoyé ou lu, le conteneur prévient aussitôt les
 * participants de la conversation : la page va alors chercher les nouveautés
 * par les routes habituelles, qui revérifient les droits. L'événement ne
 * contient donc AUCUN contenu : seulement le type et les identifiants.
 *
 * Les connexions sont gardées en mémoire, dans ce conteneur : cela suppose
 * un seul conteneur main-app-messaging (c'est le cas). Le polling des pages
 * reste en secours, plus lent, si le canal est coupé.
 */

import { trace } from "../../core/main_app/tracing.js";
import { findConversationPeers, findParticipantTechnicianIds, updateLastSeen } from "../../models/messaging/conversationModel.js";

// Une ligne de commentaire régulière : les proxys ne ferment pas une connexion muette.
const HEARTBEAT_MILLISECONDS = 25_000;
// Durée de vie bornée : le navigateur se reconnecte et la session est revérifiée.
const MAXIMUM_STREAM_MILLISECONDS = 10 * 60 * 1000;
const MAXIMUM_STREAMS_PER_USER = 8;
const RECONNECT_DELAY_MILLISECONDS = 3_000;
// Changer de page coupe puis rouvre la connexion : on attend avant de dire « hors ligne ».
const OFFLINE_DELAY_MILLISECONDS = 6_000;

/** technicianId -> ensemble des réponses HTTP ouvertes (un onglet = une réponse). */
const openStreamsByTechnicianId = new Map();

function writeEvent(response, eventName, data) {
  response.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

/** « En ligne » : au moins une page de l'application est ouverte. */
export function isTechnicianOnline(technicianId) {
  return openStreamsByTechnicianId.has(technicianId);
}

/** Prévient les collègues qui ont une conversation avec ce technicien qu'il arrive ou s'en va. */
async function publishPresence(technicianId, isOnline) {
  try {
    if (!isOnline) await updateLastSeen(technicianId);
    for (const peer of await findConversationPeers(technicianId)) {
      for (const response of openStreamsByTechnicianId.get(peer.technicianId) ?? []) {
        writeEvent(response, "presence", { conversationId: peer.conversationId, isOnline });
      }
    }
  } catch (error) {
    trace("ERROR", "Présence non diffusée", { errorMessage: error.message });
  }
}

/** Ouvre le flux pour l'utilisateur ; renvoie false si trop d'onglets sont déjà connectés. */
export function openEventStream(user, request, response) {
  const technicianId = user.technicianId;
  const streams = openStreamsByTechnicianId.get(technicianId) ?? new Set();
  if (streams.size >= MAXIMUM_STREAMS_PER_USER) {
    // La plus ancienne connexion laisse sa place : un onglet fermé brutalement peut rester compté un moment.
    const oldestStream = streams.values().next().value;
    streams.delete(oldestStream);
    oldestStream.end();
  }
  response.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    // nginx : ne pas mettre la réponse en mémoire tampon, chaque événement part tout de suite.
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();
  response.write(`retry: ${RECONNECT_DELAY_MILLISECONDS}\n\n`);
  writeEvent(response, "ready", {});
  const wasOnline = isTechnicianOnline(technicianId);
  streams.add(response);
  openStreamsByTechnicianId.set(technicianId, streams);
  if (!wasOnline) publishPresence(technicianId, true);

  const heartbeatTimer = setInterval(() => response.write(": ping\n\n"), HEARTBEAT_MILLISECONDS);
  const lifetimeTimer = setTimeout(() => response.end(), MAXIMUM_STREAM_MILLISECONDS);
  let isClosed = false;
  const closeStream = () => {
    if (isClosed) return;
    isClosed = true;
    clearInterval(heartbeatTimer);
    clearTimeout(lifetimeTimer);
    const userStreams = openStreamsByTechnicianId.get(technicianId);
    userStreams?.delete(response);
    if (userStreams?.size === 0) {
      openStreamsByTechnicianId.delete(technicianId);
      setTimeout(() => {
        if (!isTechnicianOnline(technicianId)) publishPresence(technicianId, false);
      }, OFFLINE_DELAY_MILLISECONDS).unref();
    }
  };
  request.on("close", closeStream);
  response.on("close", closeStream);
}

/**
 * Prévient chaque participant connecté (ou un seul avec `only`, ou tous sauf un avec `except`). Une erreur ici ne fait jamais échouer l'envoi du message.
 */
export async function publishConversationEvent(conversationId, eventName, data, { only = null, except = null } = {}) {
  try {
    const participantTechnicianIds = await findParticipantTechnicianIds(conversationId);
    for (const technicianId of participantTechnicianIds) {
      if (technicianId === except || (only !== null && technicianId !== only)) continue;
      for (const response of openStreamsByTechnicianId.get(technicianId) ?? []) {
        writeEvent(response, eventName, { conversationId, ...data });
      }
    }
  } catch (error) {
    trace("ERROR", "Événement de messagerie non diffusé", { conversationId, errorMessage: error.message });
  }
}

/** Pour les tests : nombre de connexions ouvertes. */
export function countOpenEventStreams() {
  let total = 0;
  for (const streams of openStreamsByTechnicianId.values()) total += streams.size;
  return total;
}

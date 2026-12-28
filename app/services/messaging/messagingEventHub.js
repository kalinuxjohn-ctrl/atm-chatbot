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
import { findParticipantTechnicianIds } from "../../models/messaging/conversationModel.js";

// Une ligne de commentaire régulière : les proxys ne ferment pas une connexion muette.
const HEARTBEAT_MILLISECONDS = 25_000;
// Durée de vie bornée : le navigateur se reconnecte et la session est revérifiée.
const MAXIMUM_STREAM_MILLISECONDS = 10 * 60 * 1000;
const MAXIMUM_STREAMS_PER_USER = 8;
const RECONNECT_DELAY_MILLISECONDS = 3_000;

/** technicianId -> ensemble des réponses HTTP ouvertes (un onglet = une réponse). */
const openStreamsByTechnicianId = new Map();

function writeEvent(response, eventName, data) {
  response.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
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
  streams.add(response);
  openStreamsByTechnicianId.set(technicianId, streams);

  const heartbeatTimer = setInterval(() => response.write(": ping\n\n"), HEARTBEAT_MILLISECONDS);
  const lifetimeTimer = setTimeout(() => response.end(), MAXIMUM_STREAM_MILLISECONDS);
  const closeStream = () => {
    clearInterval(heartbeatTimer);
    clearTimeout(lifetimeTimer);
    const userStreams = openStreamsByTechnicianId.get(technicianId);
    userStreams?.delete(response);
    if (userStreams?.size === 0) {
      openStreamsByTechnicianId.delete(technicianId);
    }
  };
  request.on("close", closeStream);
  response.on("close", closeStream);
}

/** Prévient chaque participant connecté. Une erreur ici ne fait jamais échouer l'envoi du message. */
export async function publishConversationEvent(conversationId, eventName, data) {
  try {
    const participantTechnicianIds = await findParticipantTechnicianIds(conversationId);
    for (const technicianId of participantTechnicianIds) {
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

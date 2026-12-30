/**
 * Affichage de la conversation de l’ATM-Chatbot (chat écrit + échanges vocaux).
 * Ne fait AUCUN appel réseau : il reçoit des messages et les dessine.
 */

import { createElement, formatTime, prefersReducedMotion } from "../utils/dom.js";
import { renderAvatar } from "./avatar.js";
import { createIcon } from "./icons.js";
import { hidePartialImageMarker, renderMessageMarkdown } from "../utils/messageMarkdown.js";
import { createInlineReplyImage } from "./replyImages.js";
import { catalogImageUrl } from "../services/api/replyImages.js";

/*
 * Rythme de l'envoi et de la réponse
 * ----------------------------------
 * 1. Le message du technicien monte doucement de la zone de saisie vers le fil
 *    (USER_FLIGHT_DURATION_MS). Pendant ce temps, la requête est DÉJÀ partie :
 *    le backend travaille pendant l'animation.
 * 2. Les points « réfléchit » et la réponse n'apparaissent qu'une fois la
 *    bulle posée, pour que la réponse ne la double jamais.
 * 3. Le texte reçu est révélé mot par mot (REVEAL_*) : Claude envoie des
 *    paquets de taille variable, on lisse pour un défilement régulier.
 */
const USER_FLIGHT_DURATION_MS = 1100;
// Vitesse minimale de révélation, en caractères par seconde.
const REVEAL_MIN_CHARS_PER_SECOND = 90;
// Le retard accumulé est rattrapé en environ 1 / REVEAL_CATCH_UP_RATE seconde.
const REVEAL_CATCH_UP_RATE = 3;

/** Position de la fin du mot qui contient `index` (pour ne jamais couper un mot). */
function endOfWord(text, index) {
  if (index >= text.length) return text.length;
  const nextSpace = text.slice(index).search(/\s/);
  return nextSpace === -1 ? text.length : index + nextSpace;
}

/** Message d'accueil : titre personnalisé, puis la consigne. */
function greeting(userName) {
  return [
    userName ? `Bonjour ${userName} ! Comment puis-je vous aider ?` : "Bonjour ! Comment puis-je vous aider ?",
    "Décrivez le problème observé sur le GAB ou le TPE, à l’écrit ou au micro, ou choisissez un cas fréquent dans les menus de la zone de saisie.",
  ];
}

function createWelcomeReactor() {
  const reactor = createElement("div", "welcome-reactor");
  reactor.setAttribute("aria-hidden", "true");
  const scene = createElement("div", "reactor-scene");
  const heart = createElement("span", "reactor-heart");
  const gear = createElement("span", "reactor-gear");
  const teeth = [];
  for (let index = 0; index < 48; index += 1) {
    const angle = index / 48 * Math.PI * 2;
    const radius = index % 4 === 0 || index % 4 === 3 ? 42 : 50;
    teeth.push(`${50 + Math.cos(angle) * radius}% ${50 + Math.sin(angle) * radius}%`);
  }
  gear.style.clipPath = `polygon(${teeth.join(",")})`;
  heart.append(gear, createIcon("wrench"));
  scene.append(heart);
  for (let index = 0; index < 6; index += 1) {
    const plane = createElement("span", `reactor-filament-plane reactor-filament-plane-${index}`);
    plane.append(createElement("span", "reactor-filament"));
    scene.append(plane);
  }
  reactor.append(scene);
  return reactor;
}

/**
 * @param {{
 *   conversationElement: HTMLElement,
 *   userName?: string,                                prénom affiché dans le message d'accueil
 *   getAvatarKind: () => string,
 *   onListen: (text: string) => void,                 bouton "Écouter" d'une réponse
 *   createWelcomeExtras?: () => Node | null,          ex. bulles de suggestions du message d'accueil
 *   onProposeSolution?: () => void,                   « Proposer une solution » (sous une réponse avec solutions)
 *   onAddIntervention?: (problemText: string|null) => void,
 * }} options
 */
export function createChatView({
  conversationElement,
  userName = "",
  getAvatarKind,
  onListen,
  createWelcomeExtras = () => null,
  onProposeSolution = () => {},
  onAddIntervention = null,
  // « Aucune solution ne marche » raconté dans le chat : envoi / correction de la proposition.
  onSubmitProposalDraft = null,
  onEditProposalDraft = null,
  compactWelcome = false,
}) {
  let welcomeExtrasSlot = null;
  // Une seule offre de proposition à la fois : sous la DERNIÈRE réponse qui
  // contenait des solutions (le backend relit de toute façon le problème actif).
  let activeProposalOffer = null;
  // Position de la zone de saisie au moment de l'envoi : le prochain message
  // du technicien s'envole depuis là (voir flyIntoPlace).
  let pendingLaunch = null;
  // Actions en attente de la fin de la montée du message du technicien
  // (null = aucune montée en cours, les actions s'exécutent tout de suite).
  let actionsAfterLanding = null;

  /** Exécute `action` quand la bulle du technicien est posée (immédiatement s'il n'y a pas de montée). */
  function whenUserMessageLanded(action) {
    if (actionsAfterLanding) actionsAfterLanding.push(action);
    else action();
  }

  function onUserMessageLanded() {
    const actions = actionsAfterLanding ?? [];
    actionsAfterLanding = null;
    actions.forEach((action) => action());
  }

  /**
   * Ajoute un élément au fil après l'atterrissage du message du technicien.
   * @returns {() => void} retire l'élément (ou annule son ajout s'il n'est pas encore affiché)
   */
  function appendAfterLanding(element) {
    let cancelled = false;
    whenUserMessageLanded(() => {
      if (cancelled) return;
      conversationElement.append(element);
      scrollToBottom();
    });
    return () => {
      cancelled = true;
      element.remove();
    };
  }

  const scrollToBottom = () => {
    conversationElement.scrollTo({
      top: conversationElement.scrollHeight,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  };

  function createAvatarSlot() {
    const slot = createElement("span", "message-avatar atm-chatbot-avatar-slot");
    slot.setAttribute("aria-hidden", "true");
    slot.append(renderAvatar(getAvatarKind()));
    return slot;
  }

  function createAuthor(label, time, icon) {
    const author = createElement("span", "message-author");
    if (icon) author.append(createIcon(icon, "icon message-author-icon"));
    author.append(createElement("span", "", label), createElement("time", "", time));
    return author;
  }

  function createAssistantShell(time) {
    const message = createElement("article", "message assistant-message message-enter-fade");
    const body = createElement("div", "message-body");
    body.append(createAuthor("ATM-Chatbot", time));
    message.append(createAvatarSlot(), body);
    return { message, body };
  }

  /** Un paragraphe par ligne non vide : le LLM renvoie souvent du texte multi-lignes. */
  /**
   * @param {Array} [images] images de la réponse : chaque marqueur [image:N]
   * du texte devient l'image à cet endroit ; une image citée nulle part
   * (ancienne réponse) est montrée à la fin.
   */
  function createTextBubble(text, markdown = false, images = []) {
    const bubble = createElement("div", "message-bubble");
    if (markdown) {
      bubble.classList.add("message-markdown");
      const shown = new Set();
      bubble.append(renderMessageMarkdown(text, {
        renderImage(imageId) {
          const image = images.find((candidate) => candidate.imageId === imageId);
          if (!image || shown.has(imageId)) return null;
          shown.add(imageId);
          return createInlineReplyImage(image, images);
        },
      }));
      const leftover = images.filter((image) => !shown.has(image.imageId));
      if (leftover.length) {
        const row = createElement("div", "reply-image-row");
        row.append(...leftover.map((image) => createInlineReplyImage(image, images)));
        bubble.append(row);
      }
      return bubble;
    }
    text
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line) => bubble.append(createElement("p", "", line)));
    return bubble;
  }

  /** animation : "up" (envoi classique) | "landing" (après la montée d'une bulle) | false */
  function appendUser({ text, channel, time, images = [] }, { animate = "up" } = {}) {
    const animationClass = animate ? ` message-enter-${animate}` : "";
    const message = createElement("article", `message user-message${animationClass}`);
    const body = createElement("div", "message-body");
    body.append(createAuthor(channel === "voice" ? "Vous · vocal" : "Vous", time, channel === "voice" ? "mic" : null));
    // Photo envoyée : vignette au-dessus du texte, en grand au toucher (comme ChatGPT).
    const photos = (Array.isArray(images) ? images : []).filter((image) => image?.url);
    if (photos.length) {
      const strip = createElement("div", "user-message-photos");
      strip.append(...photos.map((image) => createInlineReplyImage(image, photos)));
      body.append(strip);
    }
    if (text || !photos.length) body.append(createTextBubble(text));
    message.append(body);
    conversationElement.append(message);

    const launchOrigin = pendingLaunch;
    pendingLaunch = null;
    // Photo seule (sans texte) : pas de bulle à faire voler, simple apparition.
    if (animate && launchOrigin && message.querySelector(".message-bubble") && !prefersReducedMotion()) {
      message.classList.remove(`message-enter-${animate}`);
      // Défilement immédiat : la bulle doit être à sa place définitive avant l'envol.
      conversationElement.scrollTop = conversationElement.scrollHeight;
      actionsAfterLanding = [];
      flyIntoPlace(message.querySelector(".message-bubble"), launchOrigin, onUserMessageLanded);
      return;
    }
    scrollToBottom();
  }

  /**
   * Deux étapes, pour ne pas pousser à proposer trop tôt :
   * « Aucune de ces solutions ne fonctionne » -> « + Proposer une solution ».
   */
  function createProposalOffer() {
    const offer = createElement("div", "proposal-offer");
    const noneWorkedButton = createElement("button", "proposal-offer-button");
    noneWorkedButton.type = "button";
    noneWorkedButton.append(createIcon("alert"), createElement("span", "", "Aucune de ces solutions ne fonctionne"));
    noneWorkedButton.addEventListener(
      "click",
      () => {
        const hint = createElement(
          "p",
          "proposal-offer-hint",
          "Vous avez trouvé ce qui marche ? Racontez-le-moi simplement ici, ou remplissez le formulaire : après validation, il aidera les prochains techniciens.",
        );
        const proposeButton = createElement("button", "proposal-offer-button is-primary");
        proposeButton.type = "button";
        proposeButton.append(createIcon("plus"), createElement("span", "", "Proposer une solution"));
        proposeButton.addEventListener("click", () => onProposeSolution());
        offer.replaceChildren(hint, proposeButton);
        proposeButton.focus();
      },
      { once: true },
    );
    offer.append(noneWorkedButton);
    return offer;
  }

  function dismissProposalOffer() {
    activeProposalOffer?.remove();
    activeProposalOffer = null;
  }

  const OUTCOME_LABELS = { resolved: "Problème réglé", partial: "Réglé en partie" };

  /**
   * Proposition racontée dans le chat, prête à partir chez un administrateur :
   * le technicien la relit, puis l'envoie ou la corrige dans le formulaire.
   */
  function createProposalDraftCard(draft) {
    const card = createElement("section", "proposal-offer proposal-draft-card");
    card.setAttribute("aria-label", "Votre solution à proposer");
    card.append(createElement("strong", "", "Votre solution à proposer"));
    const details = createElement("dl", "proposal-draft-details");
    [
      ["Ce que vous avez fait", draft.proposedAction],
      ["Ce qui s’est passé", draft.resultDescription],
      ["Résultat", OUTCOME_LABELS[draft.outcomeStatus] ?? OUTCOME_LABELS.resolved],
    ].forEach(([label, value]) => details.append(createElement("dt", "", label), createElement("dd", "", value)));
    card.append(details, createElement("p", "proposal-offer-hint", "Un administrateur la vérifiera avant son ajout aux solutions de l’ATM-Chatbot."));

    const actions = createElement("div", "proposal-draft-actions");
    const sendButton = createElement("button", "proposal-offer-button is-primary");
    sendButton.type = "button";
    sendButton.append(createIcon("send"), createElement("span", "", "Envoyer pour validation"));
    const editButton = createElement("button", "proposal-offer-button");
    editButton.type = "button";
    editButton.append(createIcon("intervention"), createElement("span", "", "Modifier"));
    const status = createElement("p", "proposal-draft-status");
    status.setAttribute("role", "status");
    sendButton.addEventListener("click", async () => {
      sendButton.disabled = true;
      editButton.disabled = true;
      status.textContent = "Envoi en cours…";
      if (await onSubmitProposalDraft?.(draft)) {
        card.remove();
        if (activeProposalOffer === card) activeProposalOffer = null;
        return;
      }
      status.textContent = "L’envoi n’a pas abouti. Réessayez ou utilisez « Modifier ».";
      sendButton.disabled = false;
      editButton.disabled = false;
    });
    editButton.addEventListener("click", () => onEditProposalDraft?.(draft));
    actions.append(sendButton, editButton);
    card.append(actions, status);
    return card;
  }

  function appendAssistant({ text, channel, time, canProposeSolution = false, canAddIntervention = false, interventionProblem = null, proposalDraft = null, images = [] }, { animate = true, existingShell = null } = {}) {
    const followsBottom = conversationElement.scrollHeight - conversationElement.clientHeight - conversationElement.scrollTop <= 80;
    const { message, body } = existingShell || createAssistantShell(time);
    if (existingShell) {
      body.replaceChildren(createAuthor("ATM-Chatbot", time));
      message.classList.remove("streaming-message");
      message.removeAttribute("aria-busy");
    }
    if (!animate) message.classList.remove("message-enter-fade");
    body.append(createTextBubble(text, true, Array.isArray(images) ? images : []));

    const listenButton = createElement("button", "message-listen-button");
    listenButton.type = "button";
    listenButton.append(createIcon("speaker"), createElement("span", "", "Écouter"));
    listenButton.setAttribute("aria-label", "Écouter cette réponse");
    listenButton.addEventListener("click", () => onListen(text));
    body.append(listenButton);

    if (canAddIntervention && onAddIntervention) {
      dismissProposalOffer();
      activeProposalOffer = createElement("div", "proposal-offer intervention-offer");
      const title = createElement("strong", "", "Vous avez rencontré et traité cette panne ?");
      const hint = createElement("p", "proposal-offer-hint", "Partagez votre intervention. Un administrateur la vérifiera avant son ajout à la base.");
      const button = createElement("button", "proposal-offer-button is-primary");
      button.type = "button";
      button.append(createIcon("intervention"), createElement("span", "", "Proposer une intervention"));
      button.addEventListener("click", () => onAddIntervention(interventionProblem));
      activeProposalOffer.append(title, hint, button);
      body.append(activeProposalOffer);
    } else if (proposalDraft && onSubmitProposalDraft) {
      dismissProposalOffer();
      activeProposalOffer = createProposalDraftCard(proposalDraft);
      body.append(activeProposalOffer);
    } else if (canProposeSolution) {
      dismissProposalOffer();
      activeProposalOffer = createProposalOffer();
      body.append(activeProposalOffer);
    }

    if (channel === "voice") message.classList.add("voice-exchange");
    if (existingShell) {
      if (followsBottom) scrollToBottom();
      return;
    }
    whenUserMessageLanded(() => {
      conversationElement.append(message);
      scrollToBottom();
    });
  }

  function renderWelcomeExtras() {
    if (!welcomeExtrasSlot) return;
    const extras = createWelcomeExtras();
    welcomeExtrasSlot.replaceChildren(...(extras ? [extras] : []));
  }

  return {
    /**
     * Réponse reçue morceau par morceau. Le texte reçu (`receivedText`) est
     * révélé progressivement, mot par mot (`shownLength`), dès que la bulle
     * du technicien est posée.
     */
    beginStreamingReply({ channel = "text" } = {}) {
      const shell = createAssistantShell(formatTime());
      shell.message.classList.add("streaming-message");
      shell.message.setAttribute("aria-busy", "true");
      if (channel === "voice") shell.message.classList.add("voice-exchange");
      const bubble = createElement("div", "message-bubble message-markdown streaming-message-bubble");
      shell.body.append(bubble);

      let receivedText = "";
      let shownLength = 0;
      let isVisible = false;
      let frame = null;
      let lastFrameTime = 0;
      let afterFullReveal = null; // action à lancer quand tout le texte reçu est affiché
      // Images citées pendant l'écriture : créées une fois puis déplacées à chaque
      // nouvel affichage (sinon elles se rechargeraient à chaque mot).
      const streamingImages = new Map();
      function streamingImage(imageId) {
        if (!streamingImages.has(imageId)) {
          streamingImages.set(imageId, createInlineReplyImage({ imageId, url: catalogImageUrl(imageId), caption: "", kind: "", label: "" }));
        }
        return streamingImages.get(imageId);
      }

      const removeShell = appendAfterLanding(shell.message);
      whenUserMessageLanded(() => {
        isVisible = true;
        scheduleReveal();
      });

      function renderShownText() {
        const followsBottom = conversationElement.scrollHeight - conversationElement.clientHeight - conversationElement.scrollTop <= 80;
        bubble.replaceChildren(renderMessageMarkdown(hidePartialImageMarker(receivedText.slice(0, shownLength)), {
          renderImage: streamingImage,
        }));
        if (followsBottom) conversationElement.scrollTop = conversationElement.scrollHeight;
      }

      function scheduleReveal() {
        if (!isVisible || frame !== null) return;
        lastFrameTime = performance.now();
        frame = requestAnimationFrame(revealNextWords);
      }

      function revealNextWords(now) {
        frame = null;
        const backlog = receivedText.length - shownLength;
        if (backlog > 0) {
          if (prefersReducedMotion()) {
            shownLength = receivedText.length;
          } else {
            const elapsedSeconds = (now - lastFrameTime) / 1000;
            const charactersPerSecond = Math.max(REVEAL_MIN_CHARS_PER_SECOND, backlog * REVEAL_CATCH_UP_RATE);
            const step = Math.max(1, Math.round(charactersPerSecond * elapsedSeconds));
            shownLength = endOfWord(receivedText, shownLength + step);
          }
          renderShownText();
        }
        lastFrameTime = now;
        if (shownLength < receivedText.length) {
          frame = requestAnimationFrame(revealNextWords);
        } else if (afterFullReveal) {
          const action = afterFullReveal;
          afterFullReveal = null;
          action();
        }
      }

      function stopReveal() {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        afterFullReveal = null;
      }

      return {
        appendDelta(delta) {
          receivedText += delta;
          scheduleReveal();
        },
        /** Message final : affiché une fois le texte déjà reçu entièrement révélé. */
        complete(message) {
          afterFullReveal = () => appendAssistant(message, { animate: false, existingShell: shell });
          if (shownLength >= receivedText.length && isVisible) {
            const action = afterFullReveal;
            afterFullReveal = null;
            action();
          } else {
            scheduleReveal();
          }
        },
        /** @param {string} [notice] texte sous la réponse partielle */
        interrupt(notice = "Réponse interrompue - texte incomplet, à ne pas considérer comme une réponse finale.") {
          stopReveal();
          shownLength = receivedText.length;
          renderShownText();
          shell.message.classList.remove("streaming-message");
          shell.message.classList.add("interrupted-message");
          shell.message.removeAttribute("aria-busy");
          shell.body.append(createElement("p", "stream-interrupted-notice", notice));
        },
        remove() {
          stopReveal();
          removeShell();
        },
      };
    },

    /** Le prochain message du technicien partira de ce rectangle (la zone de saisie). */
    launchNextUserMessage(originRect) {
      pendingLaunch = originRect;
    },

    /** Affiche un message enregistré (conversationService). */
    appendMessage(message, options = {}) {
      if (message.role === "user") appendUser(message, { animate: options.animate === false ? false : options.userAnimation || "up" });
      else appendAssistant(message, options);
    },

    /**
     * Commande /rapport : la fiche de la page Rapports (même site), pré-remplie avec ce que
     * l'ATM-Chatbot a retenu de la conversation, modifiable, enregistrable et imprimable ici.
     * Le rapport n'est PAS rédigé par le LLM : la page lit le brouillon tenu par le backend.
     */
    appendReport({ conversationId, text }) {
      appendUser({ text, time: formatTime() }, { animate: "up" });
      const { message, body } = createAssistantShell(formatTime());
      message.classList.add("report-message");
      body.append(createTextBubble(
        "Voici le rapport d’intervention de cette conversation, pré-rempli avec ce que tu m’as dit. "
        + "Vérifie-le, complète-le puis enregistre-le ou imprime-le.",
      ));
      const address = `/atm-chatbot/rapports/?conversation=${encodeURIComponent(conversationId)}`;
      const frame = createElement("iframe", "report-frame");
      frame.src = `${address}&embedded=1`;
      frame.title = "Rapport d’intervention";
      frame.loading = "eager";
      const onHeight = (event) => {
        if (!frame.isConnected) {
          window.removeEventListener("message", onHeight);
          return;
        }
        if (event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
        if (event.data?.type !== "atm-chatbot:report-height") return;
        const height = Number(event.data.height);
        if (Number.isFinite(height) && height > 0) frame.style.height = `${Math.min(Math.max(height, 240), 4000)}px`;
      };
      window.addEventListener("message", onHeight);
      const openLink = createElement("a", "report-open-link");
      openLink.href = address;
      openLink.target = "_top";
      openLink.append(createIcon("expand"), createElement("span", "", "Ouvrir dans Rapports"));
      body.append(frame, openLink);
      whenUserMessageLanded(() => {
        conversationElement.append(message);
        scrollToBottom();
      });
    },

    /** Réponse locale de la page (ex. commande indisponible), sans appel au backend. */
    appendLocalReply(userText, replyText) {
      appendUser({ text: userText, time: formatTime() }, { animate: "up" });
      const { message, body } = createAssistantShell(formatTime());
      body.append(createTextBubble(replyText, true));
      whenUserMessageLanded(() => {
        conversationElement.append(message);
        scrollToBottom();
      });
    },

    /** Indicateur "l’ATM-Chatbot réfléchit" ; renvoie la fonction qui le retire. */
    showTyping() {
      const { message, body } = createAssistantShell(formatTime());
      message.classList.add("thinking-message");
      message.querySelector(".avatar").dataset.state = "thinking";
      const indicator = createElement("div", "typing-indicator");
      indicator.setAttribute("role", "status");
      indicator.setAttribute("aria-label", "L’ATM-Chatbot prépare sa réponse");
      for (let index = 0; index < 3; index += 1) indicator.append(createElement("span"));
      body.append(indicator);
      return appendAfterLanding(message);
    },

    /** onRetry renvoie false si rien n'a pu partir : la carte et son bouton restent alors en place. */
    showError(errorMessage, onRetry) {
      const { message, body } = createAssistantShell(formatTime());
      message.classList.add("error-message");
      message.querySelector(".avatar").dataset.state = "error";
      const card = createElement("div", "friendly-error");
      card.setAttribute("role", "alert");
      card.append(createElement("strong", "", "Un problème est survenu"), createElement("span", "", errorMessage));
      const retryButton = createElement("button", "retry-button");
      retryButton.type = "button";
      retryButton.append(createIcon("refresh"), createElement("span", "", "Réessayer"));
      retryButton.addEventListener("click", () => {
        if (onRetry() !== false) message.remove();
      });
      body.append(card, retryButton);
      appendAfterLanding(message);
    },

    /** Retire les boutons « Réessayer » des anciens messages ; l'explication reste affichée. */
    dismissRetries() {
      conversationElement.querySelectorAll(".retry-button").forEach((button) => button.remove());
    },

    /** Retire l'offre « Proposer une solution » (ex. après l'envoi d'une proposition). */
    dismissProposalOffer,

    /** Vide le fil et réaffiche le message d'accueil (avec ses suggestions). */
    reset() {
      activeProposalOffer = null;
      actionsAfterLanding = null; // le fil est vidé : plus rien n'attend la bulle en vol
      const { message, body } = createAssistantShell("À l’instant");
      message.classList.remove("message-enter-fade");
      if (!compactWelcome) {
        message.classList.add("welcome-message");
        message.prepend(createWelcomeReactor());
      }
      welcomeExtrasSlot = createElement("div", "welcome-extras");
      body.append(createTextBubble((compactWelcome ? greeting("").slice(1) : greeting(userName)).join("\n")), welcomeExtrasSlot);
      conversationElement.replaceChildren(message);
      renderWelcomeExtras();
    },

    /** Redessine les suggestions du message d'accueil (ex. changement GAB / TPE). */
    refreshWelcomeExtras: renderWelcomeExtras,

    /** Change l'avatar de tous les messages déjà affichés (après un changement de paramètres). */
    refreshAvatars() {
      conversationElement.querySelectorAll(".atm-chatbot-avatar-slot").forEach((slot) => {
        const avatar = renderAvatar(getAvatarKind());
        if (slot.closest(".thinking-message")) avatar.dataset.state = "thinking";
        else if (slot.closest(".error-message")) avatar.dataset.state = "error";
        slot.replaceChildren(avatar);
      });
    },
  };
}

/**
 * Envol d'un message : une copie de la bulle part de la zone de saisie et
 * rejoint la vraie bulle (cachée pendant le vol), en suivant sa position à
 * chaque image (le fil peut encore bouger, ex. arrivée des points « réfléchit »).
 * À l'arrivée, un reflet traverse la vitre.
 */
function flyIntoPlace(bubble, originRect, onLanded) {
  const start = bubble.getBoundingClientRect();
  const ghostMessage = createElement("div", "message user-message message-ghost");
  const ghost = bubble.cloneNode(true);
  ghostMessage.append(ghost);
  ghostMessage.style.width = `${start.width}px`;
  document.body.append(ghostMessage);
  bubble.style.visibility = "hidden";

  const fromX = originRect.left + 18;
  const fromY = originRect.top + 4;
  // Départ rapide, longue décélération et léger dépassement à l'arrivée.
  const easeOutBack = (t) => 1 + 1.6 * (t - 1) ** 3 + 0.6 * (t - 1) ** 2;
  const startTime = performance.now();

  function frame(now) {
    const progress = Math.min((now - startTime) / USER_FLIGHT_DURATION_MS, 1);
    const eased = easeOutBack(progress);
    const target = bubble.getBoundingClientRect();
    const x = fromX + (target.left - fromX) * eased;
    const y = fromY + (target.top - fromY) * eased;
    const scale = 0.82 + 0.18 * eased;
    ghostMessage.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    ghostMessage.style.opacity = String(Math.min(1, 0.25 + progress * 1.6));
    ghostMessage.style.filter = `blur(${(1 - progress) * 5}px)`;
    if (progress < 1) {
      requestAnimationFrame(frame);
      return;
    }
    ghostMessage.remove();
    bubble.style.visibility = "";
    bubble.classList.add("is-landing");
    bubble.addEventListener("animationend", () => bubble.classList.remove("is-landing"), { once: true });
    onLanded();
  }
  requestAnimationFrame(frame);
}

/**
 * Animation d'envoi : petites bulles qui s'échappent du champ de saisie.
 * Courte (≈ 600 ms) pour ne jamais ralentir le technicien.
 */
export function playSendBurst(container) {
  if (prefersReducedMotion()) return;
  const BUBBLE_COUNT = 10;
  for (let index = 0; index < BUBBLE_COUNT; index += 1) {
    const bubble = createElement("span", "send-bubble");
    const angle = (Math.PI * 2 * index) / BUBBLE_COUNT + Math.random() * 0.5;
    const distance = 28 + Math.random() * 30;
    bubble.style.setProperty("--dx", `${Math.cos(angle) * distance}px`);
    bubble.style.setProperty("--dy", `${Math.sin(angle) * distance - 18}px`);
    bubble.style.setProperty("--size", `${4 + Math.random() * 6}px`);
    bubble.style.left = `${55 + Math.random() * 35}%`;
    bubble.style.top = `${30 + Math.random() * 40}%`;
    bubble.addEventListener("animationend", () => bubble.remove(), { once: true });
    container.append(bubble);
  }
}

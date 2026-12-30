/**
 * Rubrique « Accès à Claude » : interrupteur entre l'API Anthropic (clé payante) et l'abonnement Claude
 * (Claude Code, sans clé API).
 *
 * Le serveur décide de tout : il refuse un mode qui n'y est pas configuré (clé ou jeton absent) et c'est lui
 * qui applique le choix à toutes les conversations. La page ne fait qu'afficher l'état et envoyer le choix.
 * « Synchroniser la clé » recopie tout de suite la clé Claude Code du poste Windows, sans attendre la copie automatique.
 * « Message personnalisé » fait le même test avec un texte tapé par l'administrateur.
 * « Tester la connexion » pose une vraie petite question à Claude avec le mode actif ; le résultat s'affiche dans
 * une carte bien visible (en cours / réussi / échec), avec la question, la réponse, la durée ou la cause.
 */

import { claudeAccessApi } from "./atmChatbotAdminApi.js";
import { showToast } from "/shared/js/toast.js";
import { showSectionStatus } from "./administrationWidgets.js";

/** Change le texte d'un bouton sans effacer son icône. */
function setButtonLabel(button, text) {
  const label = button.querySelector(".button-label");
  if (label) label.textContent = text;
  else button.textContent = text;
}

const ACCESS_MODE_LABELS = { api: "API Anthropic", claude_code: "Claude Code" };

function formatSeconds(milliseconds) {
  return `${(milliseconds / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s`;
}

function formatTime(isoText) {
  return new Date(isoText).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatDateTime(isoText) {
  if (!isoText) return "";
  return new Date(isoText).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}

export function connectClaudeAccessSection(section) {
  const switchButton = section.querySelector("[data-claude-access-switch]");
  const testButton = section.querySelector("[data-claude-access-test]");
  const customToggle = section.querySelector("[data-claude-access-custom-toggle]");
  const customForm = section.querySelector("[data-claude-access-custom-form]");
  const customSendButton = section.querySelector("[data-claude-access-custom-send]");
  const tokenSyncButton = section.querySelector("[data-claude-access-token-sync]");
  const tokenExpirationLine = section.querySelector("[data-claude-access-token-expiration]");
  const tokenErrorLine = section.querySelector("[data-claude-access-token-error]");
  const tokenStatusLine = section.querySelector("[data-claude-access-token-status]");
  const errorLine = section.querySelector("[data-claude-access-error]");
  const statusLine = section.querySelector("[data-claude-access-status]");
  const historyLine = section.querySelector("[data-claude-access-history]");
  const testResult = section.querySelector("[data-claude-access-test-result]");
  let currentAccess = null;
  let isBusy = false;

  function renderAccess(access) {
    currentAccess = access;
    const isClaudeCodeActive = access.access_mode === "claude_code";
    switchButton.setAttribute("aria-checked", String(isClaudeCodeActive));
    for (const option of section.querySelectorAll("[data-claude-access-option]")) {
      option.classList.toggle("is-active", option.dataset.claudeAccessOption === access.access_mode);
    }
    for (const detail of section.querySelectorAll("[data-claude-access-detail]")) {
      detail.classList.toggle("is-active", detail.dataset.claudeAccessDetail === access.access_mode);
    }
    section.querySelector('[data-claude-access-configuration="api"]').textContent = access.is_api_configured
      ? `Clé configurée sur le serveur - modèle ${access.api_model}`
      : "Aucune clé API configurée sur le serveur.";
    section.querySelector('[data-claude-access-configuration="claude_code"]').textContent = access.is_claude_code_configured
      ? `Jeton d’abonnement configuré sur le serveur - modèle ${access.claude_code_model}`
      : "Aucun jeton d’abonnement configuré sur le serveur.";
    historyLine.textContent = access.is_chosen_by_administrator
      ? `Mode actif : ${ACCESS_MODE_LABELS[access.access_mode]}, choisi le ${formatDateTime(access.updated_at)}${access.updated_by ? ` par ${access.updated_by}` : ""}.`
      : `Mode actif : ${ACCESS_MODE_LABELS[access.access_mode]} (réglage par défaut du serveur).`;
    renderTokenExpiration(access);
    switchButton.disabled = isBusy;
  }

  function renderTokenExpiration(access) {
    if (!access.is_token_sync_enabled) {
      tokenExpirationLine.textContent = "Ce serveur utilise une clé fixe : il n’y a rien à synchroniser.";
    } else if (!access.token_expires_at) {
      tokenExpirationLine.textContent = "Aucune clé copiée pour l’instant.";
    } else {
      const isExpired = new Date(access.token_expires_at) <= new Date();
      tokenExpirationLine.textContent = `${isExpired ? "Expirée depuis le" : "Valable jusqu’au"} ${formatDateTime(access.token_expires_at)}`;
    }
  }

  function setBusy(busy) {
    isBusy = busy;
    switchButton.disabled = busy || !currentAccess;
    testButton.disabled = busy;
    customSendButton.disabled = busy;
    tokenSyncButton.disabled = busy || !currentAccess?.is_token_sync_enabled;
  }

  async function load() {
    errorLine.hidden = true;
    showSectionStatus(statusLine, "Chargement…");
    setBusy(true);
    try {
      renderAccess(await claudeAccessApi.read());
      showSectionStatus(statusLine, "");
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    } finally {
      setBusy(false);
    }
  }

  switchButton.addEventListener("click", async () => {
    if (!currentAccess || isBusy) return;
    const requestedMode = currentAccess.access_mode === "claude_code" ? "api" : "claude_code";
    errorLine.hidden = true;
    setBusy(true);
    showSectionStatus(statusLine, `Passage à « ${ACCESS_MODE_LABELS[requestedMode]} »…`);
    try {
      renderAccess(await claudeAccessApi.change(requestedMode));
      testResult.hidden = true;  // l'ancien résultat concernait l'autre mode
      setButtonLabel(testButton, "Lancer le test");
      showSectionStatus(statusLine, "");
      showToast(`Claude est maintenant utilisé par « ${ACCESS_MODE_LABELS[requestedMode]} ».`);
    } catch (error) {
      // Mode refusé par le serveur (non configuré) : l'interrupteur reste sur le mode actif.
      errorLine.textContent = error.message;
      errorLine.hidden = false;
      showSectionStatus(statusLine, "");
      if (currentAccess) renderAccess(currentAccess);
    } finally {
      setBusy(false);
    }
  });

  /** Carte du résultat : state = running | success | failure ; facts = [[libellé, valeur], ...]. */
  function showTestResult(state, title, subtitle, facts = []) {
    testResult.hidden = false;
    testResult.dataset.state = state;
    section.querySelector("[data-claude-access-test-symbol]").textContent =
      { running: "", success: "✓", failure: "✕" }[state];
    section.querySelector("[data-claude-access-test-title]").textContent = title;
    section.querySelector("[data-claude-access-test-subtitle]").textContent = subtitle;
    const factList = section.querySelector("[data-claude-access-test-facts]");
    factList.replaceChildren();
    for (const [label, value] of facts) {
      const term = document.createElement("dt");
      term.textContent = label;
      const description = document.createElement("dd");
      description.textContent = value;
      factList.append(term, description);
    }
  }

  /** `customMessage` absent : petite question par défaut du serveur (bouton « Lancer le test »). */
  async function runConnectionTest(customMessage) {
    const modeLabel = currentAccess ? ACCESS_MODE_LABELS[currentAccess.access_mode] : "mode actif";
    errorLine.hidden = true;
    setBusy(true);
    setButtonLabel(testButton, "Test en cours…");
    showTestResult("running", "Test en cours…", `Question envoyée à Claude par « ${modeLabel} ». Cela prend quelques secondes.`);
    try {
      const result = await claudeAccessApi.test(customMessage);
      const testedMode = ACCESS_MODE_LABELS[result.access_mode];
      if (result.is_answering) {
        showTestResult("success", "Connexion réussie : Claude répond", `L’ATM-Chatbot peut utiliser « ${testedMode} ».`, [
          ["Question", `« ${result.question} »`],
          ["Réponse de Claude", `« ${result.answer} »`],
          ["Temps de réponse", formatSeconds(result.elapsed_ms)],
          ["Testé à", formatTime(result.tested_at)],
        ]);
      } else {
        showTestResult("failure", "Échec : Claude ne répond pas", `Les techniciens ne peuvent pas utiliser l’ATM-Chatbot avec « ${testedMode} » pour l’instant.`, [
          ["Cause", result.cause],
          ["Durée du test", formatSeconds(result.elapsed_ms)],
          ["Testé à", formatTime(result.tested_at)],
        ]);
      }
    } catch (error) {
      showTestResult("failure", "Échec : test impossible", "Le serveur de l’ATM-Chatbot n’a pas pu lancer le test.", [["Cause", error.message]]);
    } finally {
      setButtonLabel(testButton, "Relancer le test");
      setBusy(false);
    }
  }

  testButton.addEventListener("click", () => runConnectionTest());

  customToggle.addEventListener("click", () => {
    customForm.hidden = !customForm.hidden;
    customToggle.setAttribute("aria-expanded", String(!customForm.hidden));
    if (!customForm.hidden) customForm.elements.message.focus();
  });

  customForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const message = customForm.elements.message.value.trim();
    if (!isBusy && message) runConnectionTest(message);
  });

  tokenSyncButton.addEventListener("click", async () => {
    if (isBusy) return;
    tokenErrorLine.hidden = true;
    showSectionStatus(tokenStatusLine, "");
    setBusy(true);
    setButtonLabel(tokenSyncButton, "Synchronisation…");
    try {
      const result = await claudeAccessApi.synchronizeToken();
      renderAccess(await claudeAccessApi.read());
      if (result.is_synchronized) {
        showToast("Clé synchronisée.");
      } else {
        tokenErrorLine.textContent = `Clé non synchronisée. ${result.cause}`;
        tokenErrorLine.hidden = false;
      }
    } catch (error) {
      tokenErrorLine.textContent = error.message;
      tokenErrorLine.hidden = false;
    } finally {
      setButtonLabel(tokenSyncButton, "Synchroniser la clé");
      setBusy(false);
    }
  });

  return { load };
}

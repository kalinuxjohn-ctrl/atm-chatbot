/**
 * Page Administration : réunit l'administration de l'Espace techniciens
 * (comptes) et celle de l’ATM-Chatbot (propositions, ajouts d'intervention,
 * codes d'erreur, problèmes usuels).
 *
 * Ce fichier ne fait que l'aiguillage :
 *   - vérifie que l'utilisateur est administrateur (sinon retour à l'accueil) ;
 *   - affiche la rubrique demandée par l'adresse (#comptes, #propositions…) ;
 *   - remplit les compteurs du sous-menu de la navigation principale.
 * Chaque rubrique vit dans son propre module (*Section.js).
 *
 * Les droits sont vérifiés côté serveur : par le conteneur auth pour les
 * comptes, par le gateway (puis la clé du chatbot) pour l’ATM-Chatbot.
 */

import { currentUserPromise } from "/shared/js/connectedPageShell.js";
import { createAccountsSection } from "./accountsSection.js";
import { connectActionCatalogSection } from "./actionCatalogSection.js";
import { createInterventionAddsSection } from "./interventionAddsSection.js";
import { createErrorCodesSection, createUsualProblemsSection } from "./savedRepliesSection.js";
import { connectDeviceModelsSection } from "./deviceModelsSection.js";
import { connectClaudeAccessSection } from "./claudeAccessSection.js";
import { createSolutionProposalsSection } from "./solutionProposalsSection.js";
import { connectDiagnosticImagesSection } from "./diagnosticImagesSection.js";
import { markRequiredFields } from "./administrationWidgets.js";

const DEFAULT_SECTION_NAME = "propositions";

/** Compteur du sous-menu partagé ; caché à 0 pour les demandes en attente. */
function showSectionCounter(sectionName, count, { hideWhenZero = false } = {}) {
  const counterElement = document.querySelector(`[data-section-counter="${sectionName}"]`);
  counterElement.textContent = String(count);
  counterElement.hidden = hideWhenZero && count === 0;
}

const currentUser = await currentUserPromise;

if (currentUser && currentUser.role !== "admin") {
  window.location.replace("/");
} else if (currentUser?.role === "admin") {
  const workspace = document.querySelector("[data-administration-workspace]");
  workspace.hidden = false;
  // Étoile rouge devant le titre des champs obligatoires, y compris ceux ajoutés plus tard.
  markRequiredFields(workspace);
  new MutationObserver(() => markRequiredFields(workspace)).observe(workspace, { childList: true, subtree: true });
  const reviewerName = currentUser?.fullName || currentUser?.username || "Administrateur";

  const interventions = createInterventionAddsSection({
    reviewerName,
    showPendingCount: (count) => showSectionCounter("interventions", count, { hideWhenZero: true }),
  });
  const actions = connectActionCatalogSection(
    document.querySelector('[data-section="actions"]'),
    (catalogActions) => interventions.setCatalogActions(catalogActions),
  );
  const deviceModels = connectDeviceModelsSection(
    document.querySelector('[data-section="modeles-equipement"]'),
  );
  const sections = {
    comptes: createAccountsSection({ currentUser, showAccountCount: (count) => showSectionCounter("comptes", count) }),
    propositions: createSolutionProposalsSection({
      reviewerName,
      showPendingCount: (count) => showSectionCounter("propositions", count, { hideWhenZero: true }),
    }),
    interventions,
    actions,
    "modeles-equipement": deviceModels,
    "images-diagnostic": connectDiagnosticImagesSection(document.querySelector('[data-section="images-diagnostic"]')),
    "acces-claude": connectClaudeAccessSection(document.querySelector('[data-section="acces-claude"]')),
    "codes-erreur": createErrorCodesSection({ showRecordCount: (count) => showSectionCounter("codes-erreur", count) }),
    "pannes-frequentes": createUsualProblemsSection({ showRecordCount: (count) => showSectionCounter("pannes-frequentes", count) }),
  };

  /** Affiche la rubrique de l'adresse et la recharge (un autre admin a pu modifier la liste). */
  function openSectionFromAddress() {
    const requestedName = window.location.hash.slice(1);
    const sectionName = requestedName in sections ? requestedName : DEFAULT_SECTION_NAME;
    for (const sectionElement of document.querySelectorAll("[data-section]")) {
      sectionElement.hidden = sectionElement.dataset.section !== sectionName;
    }
    for (const menuLink of document.querySelectorAll("[data-section-link]")) {
      if (menuLink.dataset.sectionLink === sectionName) {
        menuLink.setAttribute("aria-current", "page");
      } else {
        menuLink.removeAttribute("aria-current");
      }
    }
    // Le navigateur saute jusqu'à l'élément #rubrique : on revient en haut de la page.
    window.scrollTo({ top: 0 });
    sections[sectionName].load();
  }

  window.addEventListener("hashchange", openSectionFromAddress);
  openSectionFromAddress();

  // Compteurs des demandes en attente, visibles quelle que soit la rubrique ouverte.
  sections.propositions.refreshPendingCount();
  sections.interventions.refreshPendingCount();
}

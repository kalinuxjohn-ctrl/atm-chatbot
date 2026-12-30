/**
 * Rubrique « Propositions de solution » : solutions proposées par les
 * techniciens depuis l’ATM-Chatbot, à approuver (elles rejoignent le catalogue
 * d'actions) ou à rejeter (elles restent dans l'historique).
 * API : /api/atm-chatbot-admin/solution-proposals (voir atmChatbotAdminApi.js).
 */

import { createElementWithText } from "/shared/js/domHelpers.js";
import { solutionProposalApi } from "./atmChatbotAdminApi.js";
import { createAdminImagePicker, createImageStrip } from "./adminImagePicker.js";
import {
  DEVICE_TYPE_LABELS,
  STATUS_LABELS,
  connectStatusFilter,
  mayLeaveUnsavedCards,
  watchUnsavedCards,
  createDecisionForm,
  createDecisionNotice,
  createEmptyListMessage,
  createFactList,
  createStatusPill,
  formatDateTime,
  showSectionStatus,
} from "./administrationWidgets.js";

const OUTCOME_LABELS = { resolved: "Problème réglé", partial: "Réglé en partie" };
// Ce que le chatbot a fait de la solution approuvée (champ knowledge_integration).
const KNOWLEDGE_INTEGRATION_MESSAGES = {
  action_created: "Approuvée : une nouvelle action a été ajoutée au catalogue.",
  existing_action_reused: "Approuvée : une action équivalente existait déjà, elle a été réutilisée (pas de doublon).",
  existing_action_linked: "Approuvée et rattachée à l'action choisie.",
};

/**
 * @param {object} context
 * @param {string} context.reviewerName              signe les décisions (nom de l'admin connecté)
 * @param {(count: number) => void} context.showPendingCount  met à jour le compteur du sommaire
 */
export function createSolutionProposalsSection({ reviewerName, showPendingCount }) {
  const sectionElement = document.querySelector('[data-section="propositions"]');
  const statusLine = sectionElement.querySelector('[data-section-status="propositions"]');
  const proposalList = sectionElement.querySelector('[data-review-list="propositions"]');
  let selectedStatus = "pending";

  function createProposalCard(proposal) {
    const card = createElementWithText("article", "card review-card proposal-card");

    // En-tête : qui, quand, sur quel équipement. Le reste (conversation, cas de
    // référence, contexte technique) ne sert pas à décider : il n'est plus affiché.
    const header = createElementWithText("header", "review-card-header");
    const titleBlock = createElementWithText("div", "review-card-title");
    const equipment = [
      DEVICE_TYPE_LABELS[proposal.device_type] ?? proposal.device_type,
      proposal.model_name,
      proposal.component_name,
      proposal.error_code ? `code ${proposal.error_code}` : null,
    ].filter(Boolean).join(" · ");
    titleBlock.append(
      createElementWithText("h3", "", `Proposition du technicien ${proposal.technician_name || `n° ${proposal.technician_id}`}`),
      createElementWithText("p", "muted", [formatDateTime(proposal.created_at), equipment].filter(Boolean).join(" · ")),
    );
    header.append(titleBlock, createStatusPill(proposal.status));

    const problemZone = createProposalZone(
      "proposal-zone-problem",
      "Problème",
      "ce que le technicien a rencontré",
      proposal.problem_text || proposal.problem_label,
    );
    const solutionZone = createProposalZone(
      "proposal-zone-solution",
      "Solution",
      "ce que le technicien a essayé",
      proposal.proposed_action,
    );
    const result = createElementWithText("p", "proposal-result");
    result.append(
      createElementWithText("strong", "", `Résultat : ${OUTCOME_LABELS[proposal.outcome_status] ?? "non précisé"}`),
      proposal.result_description ? ` - ${proposal.result_description}` : "",
    );
    solutionZone.append(result);
    if (proposal.status !== "pending" && proposal.image_ids?.length) solutionZone.append(createImageStrip(proposal.image_ids));

    card.append(header, problemZone, solutionZone);
    if (proposal.parts?.length) card.append(createPartsZone(proposal.parts));
    card.append(proposal.status === "pending" ? createProposalDecisionForm(proposal, card) : createDecisionSummary(proposal));
    return card;
  }

  /** Composants en cause cités par le technicien : où ils se trouvent dans l'appareil, avec les photos. */
  function createPartsZone(parts) {
    const zone = createElementWithText("section", "proposal-zone proposal-zone-parts");
    const heading = createElementWithText("h4", "", "Composant en cause");
    heading.append(createElementWithText("span", "proposal-zone-explanation", " (où il se trouve dans l'appareil)"));
    const list = createElementWithText("ol", "numbered-list");
    for (const part of parts) {
      const item = createElementWithText("li");
      item.append(createElementWithText("span", "numbered-list-title", part.name || "Composant sans nom"));
      if (part.location) item.append(createElementWithText("span", "", part.location));
      if (part.image_ids?.length) item.append(createImageStrip(part.image_ids));
      list.append(item);
    }
    zone.append(heading, list);
    return zone;
  }

  /** Encart coloré « Titre (explication) : texte » ; la couleur dit de quoi il s'agit. */
  function createProposalZone(className, title, explanation, text) {
    const zone = createElementWithText("section", `proposal-zone ${className}`);
    const heading = createElementWithText("h4", "", title);
    heading.append(createElementWithText("span", "proposal-zone-explanation", ` (${explanation})`));
    zone.append(heading, createElementWithText("p", "", text || "Non précisé."));
    return zone;
  }

  function createDecisionSummary(proposal) {
    return createFactList([
      ["Décision", `${STATUS_LABELS[proposal.status]} par ${proposal.reviewed_by ?? "?"} · ${formatDateTime(proposal.reviewed_at)}`],
      ["Commentaire", proposal.admin_comment],
    ]);
  }

  function createProposalDecisionForm(proposal, card) {
    // Libellé que prendra l'action au catalogue, pré-rempli avec le texte du technicien.
    const catalogLabelField = createElementWithText("label", "form-field", "Solution enregistrée au catalogue (si vous approuvez)");
    const catalogLabelInput = document.createElement("textarea");
    catalogLabelInput.rows = 2;
    catalogLabelInput.maxLength = 500;
    catalogLabelInput.placeholder = "Tapez ici la solution telle que les techniciens la liront (reformulez-la clairement si besoin)…";
    catalogLabelInput.value = (proposal.proposed_action ?? "").slice(0, 500);
    catalogLabelField.append(catalogLabelInput);

    // Photos de la solution : celles du technicien, à garder ou retirer ; l'admin peut en ajouter.
    const imagesField = createElementWithText("div", "form-field", "Photos jointes à la solution (si vous approuvez)");
    const imagePicker = createAdminImagePicker({ label: "Ajouter des photos" });
    imagePicker.setImageIds(proposal.image_ids ?? []);
    imagesField.append(imagePicker.element);

    return createDecisionForm({
      reviewerName,
      extraFields: [catalogLabelField, imagesField],
      onDecision: async (decision, comment) => {
        if (imagePicker.isBusy()) throw new Error("Patientez : une photo est encore en cours d'envoi.");
        const decisionBody = { reviewed_by: reviewerName, admin_comment: comment || null };
        if (decision === "approve") decisionBody.image_ids = imagePicker.getImageIds();
        if (decision === "approve" && catalogLabelInput.value.trim()) {
          decisionBody.canonical_text = catalogLabelInput.value.trim();
        }
        const reviewResult = await solutionProposalApi.review(proposal.proposal_id, decision, decisionBody);
        const updatedCard = createProposalCard(reviewResult.proposal);
        const attachmentText = reviewResult.attached_intervention_id
          ? ` Rattachée au problème de l'intervention n° ${reviewResult.attached_intervention_id} : l’ATM-Chatbot la proposera dès qu'il retrouvera ce problème.`
          : " Aucun cas de référence : elle reste au catalogue sans être proposée dans le chat.";
        updatedCard.prepend(
          decision === "approve"
            ? createDecisionNotice(`${KNOWLEDGE_INTEGRATION_MESSAGES[reviewResult.knowledge_integration] ?? "Approuvée."}${attachmentText}`)
            : createDecisionNotice("Rejetée : la proposition reste dans l'historique.", { isRejection: true }),
        );
        card.replaceWith(updatedCard);
        if (selectedStatus === "pending") {
          refreshPendingCount();
        }
      },
    });
  }

  async function refreshPendingCount() {
    try {
      showPendingCount((await solutionProposalApi.list("pending")).length);
    } catch {
      // Compteur seulement : l'erreur s'affiche à l'ouverture de la rubrique.
    }
  }

  async function loadProposals() {
    const requestedStatus = selectedStatus;
    showSectionStatus(statusLine, "Chargement…");
    proposalList.replaceChildren();
    try {
      const proposals = await solutionProposalApi.list(requestedStatus);
      if (requestedStatus !== selectedStatus) return; // un autre onglet a été ouvert entre-temps
      if (selectedStatus === "pending") {
        showPendingCount(proposals.length);
      }
      const statusLabel = STATUS_LABELS[selectedStatus].toLowerCase();
      showSectionStatus(statusLine, proposals.length ? `${proposals.length} proposition${proposals.length > 1 ? "s" : ""} · ${statusLabel}` : "");
      proposalList.replaceChildren(
        ...(proposals.length
          ? proposals.map(createProposalCard)
          : [createEmptyListMessage(selectedStatus === "pending" ? "inbox" : "history", `Aucune proposition ${statusLabel}.`, selectedStatus === "pending" ? "Tout est à jour." : "")]),
      );
    } catch (error) {
      if (requestedStatus === selectedStatus) showSectionStatus(statusLine, error.message, { isError: true });
    }
  }

  connectStatusFilter(sectionElement.querySelector('[data-status-filter="propositions"]'), (status) => {
    selectedStatus = status;
    loadProposals();
  }, () => mayLeaveUnsavedCards(proposalList));
  watchUnsavedCards(proposalList);

  return { load: loadProposals, refreshPendingCount };
}

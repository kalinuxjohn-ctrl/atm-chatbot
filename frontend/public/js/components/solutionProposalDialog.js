/**
 * Fenêtre « Proposer une solution » (quand aucune solution de l’ATM-Chatbot n'a marché).
 *
 *   ouverture ─> chargement du problème (backend) ─> formulaire ─> envoi ─> confirmation
 *                         └─ erreur claire si aucun problème n'est identifié
 *
 * Le problème affiché vient TOUJOURS du backend (solutionProposalApi) : le
 * technicien ne saisit que son action et son résultat, jamais d'identifiant.
 */

import { getFriendlyErrorMessage } from "../core/httpClient.js";
import { getProposalContext, submitProposal } from "../services/api/solutionProposalApi.js";
import { createImagePicker } from "./imagePicker.js";
import { createPartsEditor } from "./partsEditor.js";
import { createElement } from "../utils/dom.js";

const MIN_TEXT_LENGTH = 5;

/**
 * @param {{ dialog: HTMLDialogElement, onSubmitted: (reply: string) => void }} options
 *        onSubmitted : la proposition est enregistrée, `reply` est le message à afficher dans le fil
 */
export function createSolutionProposalDialog({ dialog, onSubmitted }) {
  const form = dialog.querySelector("[data-proposal-form]");
  const loading = dialog.querySelector("[data-proposal-loading]");
  const errorBox = dialog.querySelector("[data-proposal-error]");
  const problemSection = dialog.querySelector("[data-proposal-problem]");
  const problemDetails = dialog.querySelector("[data-proposal-details]");
  const previousSection = dialog.querySelector("[data-proposal-previous]");
  const previousList = dialog.querySelector("[data-proposal-previous-list]");
  const previousCount = dialog.querySelector("[data-proposal-previous-count]");
  const fields = dialog.querySelector("[data-proposal-fields]");
  const success = dialog.querySelector("[data-proposal-success]");
  const cancelButton = dialog.querySelector("[data-proposal-cancel]");
  const submitButton = dialog.querySelector("[data-proposal-submit]");
  const imagePicker = createImagePicker({ getTechnicianId: () => target?.technicianId, label: "Ajouter des photos" });
  dialog.querySelector("[data-proposal-images]").append(imagePicker.element);
  const partsEditor = createPartsEditor({ getTechnicianId: () => target?.technicianId });
  dialog.querySelector("[data-proposal-parts]").append(partsEditor.element);

  let target = null; // { conversationId, technicianId } de la proposition en cours
  let requestToken = 0; // ignore les réponses d'une ouverture précédente (fenêtre fermée entre-temps)
  let keptEntryKey = null; // proposition fermée sans être envoyée (Échap, Annuler) : retrouvée à la réouverture

  function setState(state) {
    dialog.dataset.state = state;
    loading.hidden = state !== "loading";
    problemSection.hidden = !["ready", "submitting"].includes(state);
    fields.hidden = !["ready", "submitting"].includes(state);
    success.hidden = state !== "success";
    submitButton.hidden = !["ready", "submitting"].includes(state);
    submitButton.disabled = state === "submitting";
    submitButton.textContent = state === "submitting" ? "Envoi…" : "Envoyer la proposition";
    cancelButton.textContent = state === "success" || state === "load-error" ? "Fermer" : "Annuler";
    form.querySelectorAll("textarea, input").forEach((control) => {
      control.disabled = state === "submitting";
    });
    partsEditor.setDisabled(state === "submitting");
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }

  /** Le backend explique lui-même les refus métier (pas de problème identifié, autre technicien…). */
  function describeError(error) {
    if (error?.detail && [403, 404, 409, 422].includes(error.status)) return error.detail;
    return getFriendlyErrorMessage(error);
  }

  function renderProblem(proposalContext) {
    const { problem, interventionId, referencePosition, previousResults } = proposalContext;
    const rows = [
      ["Problème actuel", problem.label],
      ["Composant", problem.componentName],
      ["Équipement", problem.deviceLabel],
      ["Code d’erreur", problem.errorCode],
      ["Cas de référence", interventionId ? `Intervention n° ${interventionId}` : null],
    ].filter(([, value]) => value);
    problemDetails.replaceChildren(
      ...rows.flatMap(([label, value]) => [createElement("dt", "", label), createElement("dd", "", value)]),
    );

    previousSection.hidden = previousResults.length === 0;
    previousCount.textContent = String(previousResults.length);
    previousList.replaceChildren(
      ...previousResults.map((result) => {
        const item = createElement("li", result.position === referencePosition ? "is-reference" : "");
        item.append(createElement("span", "proposal-previous-solution", result.solutionText || "Solution non précisée"));
        if (result.symptomText) item.append(createElement("span", "proposal-previous-symptom", result.symptomText));
        return item;
      }),
    );
  }

  /** prefill : proposition racontée dans le chat, à corriger avant l'envoi (ou null). */
  async function open({ conversationId, technicianId, prefill = null }) {
    target = { conversationId, technicianId };
    const token = ++requestToken;
    // Même problème et même récit : on retrouve ce qui était écrit, photos comprises.
    const entryKey = JSON.stringify([conversationId, prefill]);
    const isSameEntry = entryKey === keptEntryKey;
    keptEntryKey = entryKey;
    if (!isSameEntry) {
      form.reset();
      imagePicker.reset();
      partsEditor.reset();
    }
    if (prefill && !isSameEntry) {
      form.elements.proposedAction.value = prefill.proposedAction ?? "";
      form.elements.resultDescription.value = prefill.resultDescription ?? "";
      form.elements.outcomeStatus.value = prefill.outcomeStatus === "partial" ? "partial" : "resolved";
    }
    showError("");
    setState("loading");
    if (!dialog.open) dialog.showModal();

    if (!Number.isInteger(conversationId)) {
      showError("Aucune conversation en cours : décrivez d’abord la panne à l’ATM-Chatbot.");
      setState("load-error");
      return;
    }
    try {
      const proposalContext = await getProposalContext({ conversationId, technicianId });
      if (token !== requestToken) return;
      renderProblem(proposalContext);
      setState("ready");
      form.elements.proposedAction.focus();
    } catch (error) {
      if (token !== requestToken) return;
      showError(describeError(error));
      setState("load-error");
    }
  }

  function readForm() {
    const proposedAction = form.elements.proposedAction.value.trim();
    const resultDescription = form.elements.resultDescription.value.trim();
    const outcomeStatus = form.elements.outcomeStatus.value || "resolved";
    if (proposedAction.length < MIN_TEXT_LENGTH) return { error: "Décrivez l’action que vous avez réalisée.", field: "proposedAction" };
    if (resultDescription.length < MIN_TEXT_LENGTH) return { error: "Décrivez le résultat obtenu.", field: "resultDescription" };
    if (imagePicker.isBusy() || partsEditor.isBusy()) {
      return { error: "Patientez : une photo est encore en cours d’envoi.", field: "proposedAction" };
    }
    const partsProblem = partsEditor.validate();
    if (partsProblem) return { error: partsProblem.error, control: partsProblem.control };
    return {
      proposedAction, resultDescription, outcomeStatus, imageIds: imagePicker.getImageIds(), parts: partsEditor.getParts(),
    };
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (dialog.dataset.state !== "ready") return;
    const values = readForm();
    if (values.error) {
      showError(values.error);
      (values.control ?? form.elements[values.field]).focus();
      return;
    }

    showError("");
    setState("submitting");
    try {
      const { reply } = await submitProposal({ ...target, ...values });
      keptEntryKey = null; // envoyée : la prochaine proposition repart d'un formulaire vide
      // Même si la fenêtre a été fermée pendant l'envoi : la proposition est
      // enregistrée côté serveur, la confirmation doit apparaître dans le fil.
      onSubmitted(reply);
      setState("success");
      if (dialog.open) cancelButton.focus();
    } catch (error) {
      showError(describeError(error));
      setState("ready");
    }
  });

  cancelButton.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    requestToken += 1; // une réponse arrivant après la fermeture est ignorée
  });

  function close() {
    requestToken += 1;
    if (dialog.open) dialog.close();
  }

  return { open, close };
}

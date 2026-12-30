/**
 * Rubriques « Codes d'erreur » et « Problèmes usuels » : réponses que le
 * ATM-Chatbot donne SANS IA, depuis ses menus de suggestions. Les deux ont les
 * mêmes opérations (lister, ajouter, modifier, supprimer) : un seul éditeur
 * générique, configuré par createSavedRepliesSection(...) en bas du fichier.
 * API : /api/atm-chatbot-admin/error_code et /api/atm-chatbot-admin/usual_problem.
 */

import { createButton, createElementWithText } from "/shared/js/domHelpers.js";
import { showToast } from "/shared/js/toast.js";
import { createIcon } from "/shared/js/icons.js";
import { addDeviceTypeIcons } from "/shared/js/deviceTypeSelect.js";
import { searchRank } from "./searchRanking.js";
import { errorCodeResource, usualProblemResource } from "./atmChatbotAdminApi.js";
import {
  DEVICE_TYPE_LABELS,
  createEmptyListMessage,
  createIconTextButton,
  createDeleteButton,
  showSectionStatus,
} from "./administrationWidgets.js";

const DEVICE_TYPE_OPTIONS = [["tpe", "TPE"], ["gab", "GAB"]];
const REPLY_HINT = "Une ligne = un paragraphe dans le chat. Ex. « 1. Mettez l'appareil hors service. »";

/** Champ de formulaire décrit par { name, label, type, required, maxLength, options, hint, placeholder }. */
function createFormField(fieldDescription, currentValue) {
  const fieldLabel = createElementWithText("label", `form-field${fieldDescription.type === "textarea" ? " form-field-wide" : ""}`);
  const title = createElementWithText("span", "form-field-title", fieldDescription.label);
  if (fieldDescription.required) {
    const mark = createElementWithText("span", "required-mark", "*");
    mark.setAttribute("aria-hidden", "true");
    title.append(mark);
  }
  fieldLabel.append(title);
  let input;
  if (fieldDescription.type === "select") {
    input = document.createElement("select");
    for (const [optionValue, optionLabel] of fieldDescription.options) {
      input.add(new Option(optionLabel, optionValue, false, currentValue === optionValue));
    }
    // Fiche ancienne sans équipement : aucun choix fait à sa place.
    if (currentValue === null) input.selectedIndex = -1;
    if (fieldDescription.name === "device_type") addDeviceTypeIcons(input);
  } else if (fieldDescription.type === "textarea") {
    input = document.createElement("textarea");
    input.rows = 5;
    input.value = currentValue ?? "";
  } else {
    input = document.createElement("input");
    input.type = fieldDescription.type;
    input.value = currentValue ?? "";
  }
  input.name = fieldDescription.name;
  input.required = Boolean(fieldDescription.required);
  if (fieldDescription.placeholder) input.placeholder = fieldDescription.placeholder;
  if (fieldDescription.maxLength) {
    input.maxLength = fieldDescription.maxLength;
  }
  fieldLabel.append(input);
  if (fieldDescription.hint) {
    fieldLabel.append(createElementWithText("span", "muted form-field-hint", fieldDescription.hint));
  }
  return fieldLabel;
}

/** Parties du formulaire : { title, icon, fields }, chacune dans son cadre titré. */
function createFieldGroup(group, record) {
  const box = createElementWithText("fieldset", "record-form-group");
  const legend = createElementWithText("legend");
  legend.append(createIcon(group.icon), createElementWithText("span", "", group.title));
  const grid = createElementWithText("div", "form-grid");
  grid.append(...group.fields.map((fieldDescription) => createFormField(fieldDescription,
    fieldDescription.name.split(".").reduce((value, key) => value?.[key], record))));
  box.append(legend, grid);
  return box;
}

/** Valeurs du formulaire prêtes à envoyer : champ vide -> null, nombre -> Number. */
function readFormValues(formElement, fieldDescriptions, record) {
  const values = {};
  for (const fieldDescription of fieldDescriptions) {
    const rawValue = formElement.elements[fieldDescription.name].value.trim();
    const value = rawValue === "" ? null : fieldDescription.type === "number" ? Number(rawValue) : rawValue;
    const [parent, child] = fieldDescription.name.split(".");
    if (child) {
      values[parent] ??= { ...record?.[parent] };
      values[parent][child] = value;
    } else values[parent] = value;
  }
  return values;
}

/**
 * @param {object} configuration
 * @param {string} configuration.sectionName        valeur de data-section dans index.html
 * @param {object} configuration.resource           client { list, create, update, remove }
 * @param {{ one: string, many: string }} configuration.nouns
 * @param {object[]} configuration.fieldGroups      parties du formulaire
 * @param {(record) => { title, pills: string[], body }} configuration.describeRecord
 * @param {(first, second) => number} configuration.compareRecords  même ordre que le serveur
 * @param {(count: number) => void} configuration.showRecordCount
 */
function createSavedRepliesSection({ sectionName, resource, nouns, fieldGroups, describeRecord, compareRecords, showRecordCount }) {
  const fields = fieldGroups.flatMap((group) => group.fields);
  const sectionElement = document.querySelector(`[data-section="${sectionName}"]`);
  const statusLine = sectionElement.querySelector(`[data-section-status="${sectionName}"]`);
  const recordList = sectionElement.querySelector(`[data-record-list="${sectionName}"]`);
  const searchInput = sectionElement.querySelector(`[data-record-search="${sectionName}"]`);
  const addButton = sectionElement.querySelector(`[data-record-add="${sectionName}"]`);
  let records = [];
  /** id -> élément affiché : sa carte, ou son formulaire ouvert. Jamais recréé tant que la fiche ne change pas,
      pour ne pas effacer ce qui est écrit dans les autres. */
  const elementsByRecordId = new Map();
  let newRecordForm = null;
  const noRecordMessage = createEmptyListMessage("inbox", `Aucun ${nouns.one} pour l'instant.`);
  const noResultMessage = createEmptyListMessage("search", "Aucun résultat pour cette recherche.");

  /** Rang de la fiche pour la recherche en cours (0 = le plus proche), null si elle ne correspond pas. */
  function rankOf(record) {
    const { title, pills, body } = describeRecord(record);
    return searchRank(searchInput.value, { code: record.code, title: record.code ? record.label : title, body, details: pills.join(" ") });
  }

  /** Formulaire d'ajout (record = null) ou de modification, à la place de `placeholderElement`. */
  function createRecordForm(record, onClose) {
    const recordForm = createElementWithText("form", `card record-form${record ? "" : " is-new-record"}`);
    recordForm.noValidate = true;
    const formTitle = createElementWithText("h3", "", record ? `Modifier « ${describeRecord(record).title} »` : `Nouveau ${nouns.one}`);
    const errorMessage = createElementWithText("p", "form-error");
    errorMessage.setAttribute("role", "alert");
    errorMessage.hidden = true;
    const actions = createElementWithText("div", "form-actions");
    const saveButton = createButton(record ? "Enregistrer" : "Ajouter", { className: record ? "button" : "button button-add", type: "submit" });
    actions.append(createButton("Annuler", { className: "button button-secondary", onClick: onClose }), saveButton);
    recordForm.append(formTitle, ...fieldGroups.map((group) => createFieldGroup(group, record)), errorMessage, actions);

    recordForm.addEventListener("submit", async (submitEvent) => {
      submitEvent.preventDefault();
      const missingField = fields.find((fieldDescription) => fieldDescription.required && !recordForm.elements[fieldDescription.name].value.trim());
      if (missingField) {
        errorMessage.textContent = `« ${missingField.label} » est obligatoire.`;
        errorMessage.hidden = false;
        recordForm.elements[missingField.name].focus();
        return;
      }
      saveButton.disabled = true;
      errorMessage.hidden = true;
      try {
        const values = readFormValues(recordForm, fields, record);
        const savedRecord = record ? await resource.update(record.id, values) : await resource.create(values);
        if (record) {
          showElement(savedRecord, createRecordCard(savedRecord));
        } else {
          newRecordForm = null;
        }
        placeRecord(savedRecord, record);
        renderRecords();
        showToast(record ? `« ${describeRecord(savedRecord).title} » enregistré.` : `« ${describeRecord(savedRecord).title} » ajouté.`);
      } catch (error) {
        errorMessage.textContent = error.message;
        errorMessage.hidden = false;
        saveButton.disabled = false;
      }
    });
    return recordForm;
  }

  function createRecordCard(record) {
    const { title, pills, body } = describeRecord(record);
    const card = createElementWithText("article", "card record-card");
    const header = createElementWithText("header", "record-card-header");
    const titleBlock = createElementWithText("div", "record-card-title");
    titleBlock.append(createElementWithText("h3", "", title));
    const pillRow = createElementWithText("div", "record-card-pills");
    pillRow.append(...pills.map((pillText) => createElementWithText("span", "badge", pillText)));
    titleBlock.append(pillRow);

    const actions = createElementWithText("div", "row-actions");
    actions.append(
      createIconTextButton("edit", "Modifier", {
        className: "button button-secondary button-small",
        onClick: () => {
          const recordForm = createRecordForm(record, () => showElement(record, createRecordCard(record)));
          showElement(record, recordForm);
          recordForm.querySelector("input, select, textarea")?.focus();
        },
      }),
      createDeleteButton({ title: `Supprimer « ${title} » ?` }, async (deleteButton) => {
        deleteButton.disabled = true;
        try {
          await resource.remove(record.id);
          records = records.filter((item) => item.id !== record.id);
          elementsByRecordId.delete(record.id);
          renderRecords();
          showToast(`« ${title} » supprimé.`);
        } catch (error) {
          deleteButton.disabled = false;
          showSectionStatus(statusLine, error.message, { isError: true });
        }
      }),
    );
    header.append(titleBlock, actions);
    card.append(header, createElementWithText("p", "record-card-body", body));
    return card;
  }

  /** Remplace sur place l'élément d'une fiche (carte <-> formulaire). */
  function showElement(record, element) {
    elementsByRecordId.get(record.id)?.replaceWith(element);
    elementsByRecordId.set(record.id, element);
    applySearch();
  }

  /** Range la fiche enregistrée ; elle ne change de place que si son rang a vraiment changé. */
  function placeRecord(savedRecord, previousRecord) {
    if (previousRecord && compareRecords(savedRecord, previousRecord) === 0) {
      records = records.map((item) => (item.id === savedRecord.id ? savedRecord : item));
      return;
    }
    const others = records.filter((item) => item.id !== savedRecord.id);
    const nextIndex = others.findIndex((item) => compareRecords(savedRecord, item) < 0);
    others.splice(nextIndex < 0 ? others.length : nextIndex, 0, savedRecord);
    records = others;
  }

  /** La recherche masque les cartes et met les plus proches en tête ; un formulaire ouvert reste toujours visible. */
  function applySearch() {
    let visibleCount = 0;
    const ranks = new Map(records.map((record) => [record, rankOf(record)]));
    // Tri stable : sans recherche, ou à rang égal, l'ordre habituel est gardé.
    const sorted = [...records].sort((first, second) => (ranks.get(first) ?? 99) - (ranks.get(second) ?? 99));
    const elements = sorted.map((record) => elementsByRecordId.get(record.id)).filter(Boolean);
    // On ne déplace que si l'ordre change : un champ en cours de saisie garde le curseur.
    const shown = [...recordList.children].filter((element) => elements.includes(element));
    if (shown.some((element, index) => element !== elements[index])) noRecordMessage.before(...elements);
    for (const record of records) {
      const element = elementsByRecordId.get(record.id);
      if (!element) continue;
      element.hidden = element.tagName !== "FORM" && ranks.get(record) === null;
      if (!element.hidden) visibleCount += 1;
    }
    noRecordMessage.hidden = records.length > 0 || Boolean(newRecordForm);
    noResultMessage.hidden = !records.length || visibleCount > 0;
  }

  function renderRecords() {
    showRecordCount(records.length);
    addButton.hidden = Boolean(newRecordForm);
    for (const record of records) {
      if (!elementsByRecordId.has(record.id)) elementsByRecordId.set(record.id, createRecordCard(record));
    }
    recordList.replaceChildren(
      ...(newRecordForm ? [newRecordForm] : []),
      ...records.map((record) => elementsByRecordId.get(record.id)),
      noRecordMessage,
      noResultMessage,
    );
    applySearch();
  }

  async function loadRecords() {
    showSectionStatus(statusLine, "Chargement…");
    try {
      records = await resource.list();
      elementsByRecordId.clear();
      showSectionStatus(statusLine, "");
      renderRecords();
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    }
  }

  addButton.addEventListener("click", () => {
    newRecordForm = createRecordForm(null, () => {
      newRecordForm = null;
      renderRecords();
    });
    renderRecords();
    newRecordForm.querySelector("input, select, textarea")?.focus();
  });
  searchInput.addEventListener("input", applySearch);

  return { load: loadRecords };
}

export function createErrorCodesSection({ showRecordCount }) {
  return createSavedRepliesSection({
    sectionName: "codes-erreur",
    resource: errorCodeResource,
    compareRecords: (first, second) => first.code.localeCompare(second.code, "fr"),
    nouns: { one: "code d'erreur", many: "codes d'erreur" },
    showRecordCount,
    fieldGroups: [
      { title: "Le code", icon: "errorCode", fields: [
        { name: "device_type", label: "Type d'équipement", type: "select", required: true, options: DEVICE_TYPE_OPTIONS },
        { name: "code", label: "Code", type: "text", required: true, maxLength: 50, placeholder: "Ex. E42", hint: "Tel qu'affiché par l'équipement." },
        { name: "label", label: "Libellé", type: "text", maxLength: 500, placeholder: "Ex. Logiciel défectueux", hint: "Affiché dans le menu, à côté du code." },
        { name: "documentation.module", label: "Modèle concerné", type: "text", maxLength: 100, placeholder: "Ex. CMD-V4 (142, 153)" },
        { name: "documentation.component", label: "Composant concerné", type: "text", maxLength: 300, placeholder: "Ex. Lecteur de carte" },
      ] },
      { title: "La réponse", icon: "message", fields: [
        { name: "reply", label: "Réponse de l’ATM-Chatbot", type: "textarea", maxLength: 5000, hint: REPLY_HINT },
      ] },
    ],
    describeRecord: (record) => ({
      title: record.label ? `${record.code} - ${record.label}` : record.code,
      pills: [
        record.device_type ? `Type : ${DEVICE_TYPE_LABELS[record.device_type]}` : "Type : à choisir",
        ...(record.documentation?.module ? [`Modèle : ${record.documentation.module}`] : []),
        ...(record.documentation?.component ? [`Composant : ${record.documentation.component}`] : []),
        ...(record.fault ? [`Panne : ${record.fault.code || record.fault.name}`] : []),
      ],
      body: record.reply || "Aucune réponse enregistrée.",
    }),
  });
}

export function createUsualProblemsSection({ showRecordCount }) {
  return createSavedRepliesSection({
    sectionName: "pannes-frequentes",
    resource: usualProblemResource,
    compareRecords: (first, second) => first.device_type.localeCompare(second.device_type)
      || first.display_order - second.display_order || first.id - second.id,
    nouns: { one: "problème usuel", many: "problèmes usuels" },
    showRecordCount,
    fieldGroups: [
      { title: "Le problème", icon: "alert", fields: [
        { name: "device_type", label: "Type d'équipement", type: "select", required: true, options: DEVICE_TYPE_OPTIONS },
        { name: "label", label: "Libellé du menu", type: "text", required: true, maxLength: 300, placeholder: "Ex. Le GAB a avalé la carte du client" },
        { name: "display_order", label: "Ordre dans le menu", type: "number", hint: "Vide : en fin de menu." },
      ] },
      { title: "La réponse", icon: "message", fields: [
        { name: "reply", label: "Réponse de l’ATM-Chatbot", type: "textarea", required: true, maxLength: 5000, hint: REPLY_HINT },
      ] },
    ],
    describeRecord: (record) => ({
      title: record.label,
      pills: [`Type : ${DEVICE_TYPE_LABELS[record.device_type] ?? record.device_type}`, `Position : ${record.display_order}`],
      body: record.reply,
    }),
  });
}

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { interventionAddApi } from "./atmChatbotAdminApi.js";
import { createIconTextButton, createTwoStepDeleteButton } from "./administrationWidgets.js";

// Seules les actions qui ont marché sont enregistrées : le chatbot ne s'en sert que pour
// donner la procédure qui règle le problème (les essais sans effet n'apportent rien).
const ACTION_OUTCOMES = [["resolved", "A réglé le problème"], ["partial", "A réglé le problème en partie"]];
const OLD_OUTCOME_LABELS = {
  unresolved: "Non résolue", escalated: "Escaladée",
  no_effect: "Sans effet", made_worse: "A aggravé", unknown: "Effet inconnu",
};

/**
 * Formulaire d'intervention (appareil, symptômes, actions, diagnostic) branché sur `form`,
 * le formulaire d'ajout de la page ou une copie de celui-ci. Sert à l'ajout direct et à la
 * modification d'une intervention approuvée.
 *
 * @param {HTMLFormElement} form
 * @param {object} options
 * @param {(body: object) => Promise<void>} options.onSubmit  enregistre le contenu ; une erreur s'affiche dans le formulaire
 * @param {string} options.submitLabel
 */
function createInterventionEditor(form, { onSubmit, submitLabel }) {
  const errorLine = form.querySelector("[data-admin-intervention-error]");
  const symptomList = form.querySelector("[data-admin-symptoms]");
  const actionList = form.querySelector("[data-admin-actions]");
  const addSymptom = form.querySelector("[data-admin-add-symptom]");
  const addAction = form.querySelector("[data-admin-add-action]");
  const submit = form.querySelector("[data-admin-intervention-submit]");
  const deviceTypeSelect = form.elements.namedItem("device_type");
  let catalogActions = [];
  let baseContent = null; // contenu d'origine : garde les champs absents du formulaire (dates, ticket…)
  let nextSymptomId = 0;
  let busy = false;
  let readOnly = false;

  function showError(message) {
    errorLine.textContent = message;
    errorLine.hidden = !message;
  }

  function field(label, control) {
    const wrapper = createElementWithText("label", "form-field", label);
    wrapper.append(control);
    return wrapper;
  }

  function textarea(maxLength, placeholder) {
    const input = document.createElement("textarea");
    input.required = true;
    input.maxLength = maxLength;
    input.rows = 2;
    input.placeholder = placeholder;
    return input;
  }

  function select(options) {
    const input = document.createElement("select");
    for (const [value, label] of options) {
      input.add(new Option(label, value));
    }
    return input;
  }

  /** Sélectionne `value`, en l'ajoutant si c'est une ancienne valeur absente des choix. */
  function selectValue(selectElement, value) {
    if (value && ![...selectElement.options].some((option) => option.value === value)) {
      selectElement.add(new Option(OLD_OUTCOME_LABELS[value] ?? value, value));
    }
    selectElement.value = value ?? "";
  }

  function refreshRows() {
    const symptoms = [...symptomList.children];
    const actions = [...actionList.children];
    for (const [index, row] of symptoms.entries()) {
      row.querySelector("legend").textContent = `Symptôme ${index + 1}`;
      row.querySelector("button").disabled = readOnly || symptoms.length === 1;
    }
    for (const [index, row] of actions.entries()) {
      row.querySelector("legend").textContent = `Action ${index + 1}`;
      row.querySelector("button").disabled = readOnly || actions.length === 1;
      const target = row.querySelector("[data-action-target]");
      const previous = target.value;
      target.replaceChildren(...[
        ["", "Tous les symptômes"],
        ...symptoms.map((symptom, number) => [symptom.dataset.symptomId, `Symptôme ${number + 1}`]),
      ].map(([value, label]) => new Option(label, value)));
      if (previous && !symptoms.some((symptom) => symptom.dataset.symptomId === previous)) {
        target.setCustomValidity("Choisissez à nouveau le symptôme visé ou tous les symptômes.");
        showError(`Le symptôme visé par l'action ${index + 1} a été retiré. Vérifiez sa cible avant d'enregistrer.`);
      } else {
        target.value = previous;
      }
      // Rattachement au catalogue : choix de l'admin, sinon nouvelle action créée automatiquement.
      const catalogSelect = row.querySelector("[data-action-catalog]");
      const selectedCatalogAction = catalogSelect.value;
      const deviceType = deviceTypeSelect.value;
      catalogSelect.replaceChildren(new Option("Créer une nouvelle action (automatique)", ""));
      for (const action of catalogActions) {
        if (!action.device_type || !deviceType || action.device_type === deviceType) {
          catalogSelect.add(new Option(action.canonical_text, String(action.action_id)));
        }
      }
      catalogSelect.value = [...catalogSelect.options].some((option) => option.value === selectedCatalogAction)
        ? selectedCatalogAction
        : "";
    }
    addSymptom.disabled = readOnly || symptoms.length >= 20;
    addAction.disabled = readOnly || actions.length >= 30;
  }

  function removeButton(row, label) {
    const button = createElementWithText("button", "button button-danger", label);
    button.type = "button";
    button.prepend(createIcon("trash"));
    button.addEventListener("click", () => {
      const list = row.parentElement;
      row.remove();
      refreshRows();
      list.querySelector("textarea")?.focus();
    });
    return button;
  }

  function appendSymptom() {
    const row = createElementWithText("fieldset", "admin-intervention-row");
    row.dataset.symptomId = String(++nextSymptomId);
    row.append(document.createElement("legend"), field("Description du symptôme",
      textarea(1000, "Décrivez ce que vous avez constaté, ex. Le GAB avale la carte et affiche « Carte retenue ».")),
      removeButton(row, "Retirer ce symptôme"));
    symptomList.append(row);
    refreshRows();
    return row;
  }

  function appendAction() {
    const row = createElementWithText("fieldset", "admin-intervention-row");
    const text = textarea(1000, "Décrivez l'action réalisée, ex. Nettoyage du lecteur de carte puis redémarrage.");
    text.dataset.actionText = "";
    const result = textarea(2000, "Ce qui s'est passé après l'action, ex. Les cartes sont de nouveau lues normalement.");
    result.dataset.actionResult = "";
    const catalogAction = select([]);
    catalogAction.dataset.actionCatalog = "";
    const outcome = select(ACTION_OUTCOMES);
    outcome.value = "resolved";
    outcome.dataset.actionOutcome = "";
    const target = select([]);
    target.dataset.actionTarget = "";
    target.addEventListener("change", () => target.setCustomValidity(""));
    const confirmed = document.createElement("input");
    confirmed.type = "checkbox";
    confirmed.dataset.actionConfirmed = "";
    confirmed.checked = actionList.children.length === 0;
    const confirmedLabel = createElementWithText("label", "admin-intervention-checkbox");
    confirmedLabel.append(confirmed, "Cette action est une solution confirmée");
    row.append(document.createElement("legend"), field("Action effectuée", text),
      field("Rattacher à une action du catalogue", catalogAction),
      field("Résultat observé", result), field("Effet de l'action", outcome),
      field("Symptôme visé", target), confirmedLabel, removeButton(row, "Retirer cette action"));
    actionList.append(row);
    refreshRows();
    return row;
  }

  function reset() {
    form.reset();
    baseContent = null;
    deviceTypeSelect.required = true;
    symptomList.replaceChildren();
    actionList.replaceChildren();
    showError("");
    appendSymptom();
    appendAction();
  }

  /** Remplit le formulaire avec un contenu enregistré (forme ReviewedInterventionContent). */
  function fill(content) {
    form.reset();
    baseContent = content;
    showError("");
    const device = content.device ?? {};
    deviceTypeSelect.value = device.device_type ?? "";
    // Appareil déjà en base (demande d'un technicien) : son n° suffit, le type n'est pas obligatoire.
    deviceTypeSelect.required = !(device.device_id && !device.device_type);
    for (const name of ["model_name", "site_name", "serial_number"]) {
      form.elements.namedItem(name).value = device[name] ?? "";
    }
    selectValue(form.elements.namedItem("final_outcome_status"), content.final_outcome_status);
    form.elements.namedItem("summary_text").value = content.summary_text ?? "";
    form.elements.namedItem("diagnosis").value = content.diagnosis?.description ?? "";
    form.elements.namedItem("root_cause_component_text").value = content.diagnosis?.root_cause_component_text ?? "";
    form.elements.namedItem("diagnosis_confirmed").checked = Boolean(content.diagnosis?.confirmed);

    symptomList.replaceChildren();
    actionList.replaceChildren();
    const symptomRows = content.symptoms.map((symptom) => {
      const row = appendSymptom();
      row.querySelector("textarea").value = symptom.text;
      return row;
    });
    const actionRows = content.actions.map(() => appendAction());
    refreshRows();
    for (const [index, action] of content.actions.entries()) {
      const row = actionRows[index];
      row.querySelector("[data-action-text]").value = action.text;
      row.querySelector("[data-action-result]").value = action.result_description;
      selectValue(row.querySelector("[data-action-outcome]"), action.outcome_status);
      row.querySelector("[data-action-confirmed]").checked = Boolean(action.is_confirmed_solution);
      row.querySelector("[data-action-target]").value = action.targets_symptom_number
        ? symptomRows[action.targets_symptom_number - 1]?.dataset.symptomId ?? ""
        : "";
      const catalogSelect = row.querySelector("[data-action-catalog]");
      catalogSelect.value = action.catalog_action_id && [...catalogSelect.options].some((option) => option.value === String(action.catalog_action_id))
        ? String(action.catalog_action_id)
        : "";
    }
  }

  /** Lecture seule : mêmes champs blancs, mais rien n'est modifiable. */
  function setReadOnly(isReadOnly) {
    readOnly = isReadOnly;
    form.classList.toggle("is-readonly", isReadOnly);
    for (const control of form.querySelectorAll("input, textarea, select")) {
      if (control.matches("select, input[type='checkbox']")) {
        control.disabled = isReadOnly;
      } else {
        control.readOnly = isReadOnly;
      }
    }
    refreshRows();
  }

  function readDevice(value) {
    const original = baseContent?.device;
    const typed = {
      device_type: value("device_type") || null,
      model_name: value("model_name") || null,
      site_name: value("site_name") || null,
      serial_number: value("serial_number") || null,
    };
    // Appareil d'origine inchangé : on le renvoie tel quel (avec son n°).
    if (original?.device_id && Object.entries(typed).every(([key, typedValue]) => (original[key] ?? null) === typedValue)) {
      return original;
    }
    return typed;
  }

  form.querySelector("[data-admin-intervention-cancel]")?.addEventListener("click", () => form.dispatchEvent(new Event("editor-cancel")));
  addSymptom.addEventListener("click", () => appendSymptom().querySelector("textarea").focus());
  addAction.addEventListener("click", () => appendAction().querySelector("textarea").focus());
  deviceTypeSelect.addEventListener("change", refreshRows);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || readOnly || !form.reportValidity()) return;
    showError("");
    const value = (name) => form.elements.namedItem(name).value.trim();
    const symptomRows = [...symptomList.children];
    const actions = [...actionList.children].map((row, index) => {
      const target = row.querySelector("[data-action-target]").value;
      const { catalog_text: _catalogText, ...original } = baseContent?.actions[index] ?? {};
      return {
        ...original,
        text: row.querySelector("[data-action-text]").value.trim(),
        result_description: row.querySelector("[data-action-result]").value.trim(),
        outcome_status: row.querySelector("[data-action-outcome]").value,
        is_confirmed_solution: row.querySelector("[data-action-confirmed]").checked,
        catalog_action_id: row.querySelector("[data-action-catalog]").value
          ? Number(row.querySelector("[data-action-catalog]").value)
          : null,
        targets_symptom_number: target ? symptomRows.findIndex((symptom) => symptom.dataset.symptomId === target) + 1 : null,
      };
    });
    const hasSolution = actions.some((action) => action.is_confirmed_solution);
    if (actions.some((action) => action.is_confirmed_solution && action.outcome_status !== "resolved")
      || hasSolution !== (value("final_outcome_status") === "resolved")) {
      showError("Une intervention résolue doit avoir au moins une solution confirmée avec l'effet « A réglé le problème ». Pour un autre état final, décochez les solutions confirmées.");
      return;
    }
    const body = {
      ...(baseContent ?? {}),
      device: readDevice(value),
      summary_text: value("summary_text") || null,
      final_outcome_status: value("final_outcome_status"),
      // Le rattachement au catalogue des symptômes est recalculé par le chatbot si le texte change.
      symptoms: symptomRows.map((row, index) => ({
        ...(baseContent?.symptoms[index]?.severity ? { severity: baseContent.symptoms[index].severity } : {}),
        text: row.querySelector("textarea").value.trim(),
      })),
      actions,
      diagnosis: value("diagnosis") ? {
        ...(baseContent?.diagnosis?.root_cause_component_id ? { root_cause_component_id: baseContent.diagnosis.root_cause_component_id } : {}),
        description: value("diagnosis"),
        confirmed: form.elements.namedItem("diagnosis_confirmed").checked,
        root_cause_component_text: value("root_cause_component_text") || null,
      } : null,
    };
    if (body.symptoms.some((symptom) => !symptom.text)
      || actions.some((action) => !action.text || !action.result_description)) {
      showError("Renseignez le texte de chaque symptôme, action et résultat ; les espaces seuls ne suffisent pas.");
      return;
    }
    if (!body.diagnosis && (value("root_cause_component_text") || form.elements.namedItem("diagnosis_confirmed").checked)) {
      showError("Renseignez le diagnostic avant d'indiquer sa confirmation ou le composant en cause.");
      return;
    }
    busy = true;
    const controls = [...form.querySelectorAll("input, textarea, select, button")];
    const wasDisabled = new Map(controls.map((control) => [control, control.disabled]));
    controls.forEach((control) => { control.disabled = true; });
    submit.textContent = "Enregistrement…";
    form.setAttribute("aria-busy", "true");
    try {
      await onSubmit(body);
    } catch (error) {
      console.error("L'enregistrement de l'intervention a échoué.", error);
      showError(error.message);
    } finally {
      busy = false;
      controls.forEach((control) => { control.disabled = wasDisabled.get(control); });
      form.removeAttribute("aria-busy");
      submit.textContent = submitLabel;
      refreshRows();
    }
  });

  return {
    reset,
    fill,
    setReadOnly,
    isBusy: () => busy,
    setCatalogActions(actions) {
      catalogActions = actions;
      refreshRows();
    },
  };
}

/** Formulaire d'ajout direct, en haut de la rubrique « Ajouts d'intervention ». */
export function connectAdminInterventionForm(section, onCreated) {
  const form = section.querySelector("[data-admin-intervention-form]");
  const toggle = section.querySelector("[data-intervention-create-toggle]");
  const successLine = section.querySelector("[data-admin-intervention-success]");
  // Copie vierge, prise avant tout branchement : elle sert de modèle aux interventions approuvées.
  const template = form.cloneNode(true);

  function close() {
    form.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus();
  }

  const editor = createInterventionEditor(form, {
    submitLabel: "Enregistrer dans la base",
    async onSubmit(body) {
      toggle.disabled = true;
      let created;
      try {
        created = await interventionAddApi.create(body);
      } finally {
        toggle.disabled = false;
      }
      editor.reset();
      close();
      successLine.textContent = `Intervention n° ${created.created_intervention_id} ajoutée. Origine : admin. Les symptômes sont indexés et les statistiques mises à jour.`;
      successLine.hidden = false;
      try {
        await onCreated();
      } catch (error) {
        console.error("L'intervention est enregistrée, mais l'actualisation de la liste a échoué.", error);
        successLine.textContent += " La liste n'a pas pu être actualisée : rechargez la page sans ajouter à nouveau l'intervention.";
      }
    },
  });
  form.addEventListener("editor-cancel", close);

  toggle.addEventListener("click", () => {
    if (editor.isBusy()) return;
    if (!form.hidden) {
      close();
      return;
    }
    form.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    successLine.hidden = true;
    form.elements.namedItem("device_type").focus();
  });
  editor.reset();

  return {
    setCatalogActions: editor.setCatalogActions,
    /**
     * Intervention approuvée affichée dans les mêmes champs blancs, en lecture seule,
     * avec « Modifier » (enregistre, l'embedding n'est recalculé que si un symptôme change)
     * et « Supprimer » (retire l'intervention de la base).
     */
    createApprovedEditor(interventionAdd, { catalogActions, editedBy, onSaved, onDeleted }) {
      const editorForm = template.cloneNode(true);
      editorForm.removeAttribute("id");
      editorForm.hidden = false;
      editorForm.classList.remove("card");
      editorForm.classList.add("admin-intervention-editor");
      editorForm.querySelector(".card-header")?.remove();
      editorForm.querySelector(".form-hint")?.remove();

      const formActions = editorForm.querySelector(".form-actions");
      const viewActions = createElementWithText("div", "form-actions admin-intervention-view-actions");
      const modifyButton = createIconTextButton("edit", "Modifier", { className: "button button-secondary" });
      const deleteButton = createTwoStepDeleteButton(async (button) => {
        button.disabled = true;
        try {
          await interventionAddApi.remove(interventionAdd.intervention_add_id);
          onDeleted();
        } catch (error) {
          button.disabled = false;
          const errorLine = editorForm.querySelector("[data-admin-intervention-error]");
          errorLine.textContent = error.message;
          errorLine.hidden = false;
        }
      });
      deleteButton.classList.remove("button-small");
      viewActions.append(deleteButton, modifyButton);
      formActions.before(viewActions);
      editorForm.querySelector("[data-admin-intervention-submit]").textContent = "Enregistrer les modifications";

      const approvedEditor = createInterventionEditor(editorForm, {
        submitLabel: "Enregistrer les modifications",
        async onSubmit(body) {
          const updated = await interventionAddApi.updateIntervention(interventionAdd.intervention_add_id, { edited_by: editedBy, content: body });
          onSaved(updated);
        },
      });
      approvedEditor.setCatalogActions(catalogActions);
      approvedEditor.fill(interventionAdd.content);

      function showView() {
        approvedEditor.fill(interventionAdd.content);
        approvedEditor.setReadOnly(true);
        viewActions.hidden = false;
        formActions.hidden = true;
      }
      modifyButton.addEventListener("click", () => {
        approvedEditor.setReadOnly(false);
        viewActions.hidden = true;
        formActions.hidden = false;
        editorForm.querySelector("textarea")?.focus();
      });
      editorForm.addEventListener("editor-cancel", showView);
      showView();
      return editorForm;
    },
  };
}

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { confirmDeletion } from "/shared/js/confirmationDialog.js";
import { interventionAddApi } from "./atmChatbotAdminApi.js";
import { createAdminImagePicker } from "./adminImagePicker.js";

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
  const partList = form.querySelector("[data-admin-parts]");
  const addPart = form.querySelector("[data-admin-add-part]");
  const submit = form.querySelector("[data-admin-intervention-submit]");
  const deviceTypeSelect = form.elements.namedItem("device_type");
  let catalogActions = [];
  let baseContent = null; // contenu d'origine : garde les champs absents du formulaire (dates, ticket…)
  let nextSymptomId = 0;
  let nextActionId = 0;
  let busy = false;
  // Photos de chaque symptôme et de chaque action (ligne -> sélecteur).
  const imagePickers = new WeakMap();
  // Symptôme ou action d'origine de chaque ligne : retirer une ligne ne décale pas les autres.
  const originals = new WeakMap();

  function photosField(row, label) {
    const picker = createAdminImagePicker({ label });
    imagePickers.set(row, picker);
    const wrapper = createElementWithText("div", "form-field", "Photos (facultatif)");
    wrapper.append(picker.element);
    return wrapper;
  }

  const imageIdsOf = (row) => imagePickers.get(row)?.getImageIds() ?? [];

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

  /**
   * Liste déroulante précédée d'une zone de recherche : taper quelques mots
   * ne garde que les choix qui les contiennent (le choix en cours reste
   * toujours visible). Évite de faire défiler tout le catalogue.
   */
  function searchableSelect(selectElement, placeholder) {
    const wrapper = createElementWithText("div", "searchable-select");
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = placeholder;
    search.setAttribute("aria-label", placeholder);
    const count = createElementWithText("small", "muted searchable-select-count");
    search.addEventListener("input", () => {
      const words = search.value.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      let shown = 0;
      for (const option of selectElement.options) {
        const visible = !option.value || option.selected || words.every((word) => option.text.toLocaleLowerCase().includes(word));
        option.hidden = !visible;
        if (visible && option.value) shown += 1;
      }
      count.textContent = words.length ? `${shown} action${shown > 1 ? "s" : ""} trouvée${shown > 1 ? "s" : ""}` : "";
      const firstMatch = [...selectElement.options].find((option) => option.value && !option.hidden);
      if (words.length && firstMatch && !selectElement.value) selectElement.size = Math.min(6, shown + 1);
      if (!words.length) selectElement.size = 0;
    });
    selectElement.addEventListener("change", () => { selectElement.size = 0; });
    wrapper.append(search, selectElement, count);
    return wrapper;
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
      row.querySelector("[data-remove-row]").disabled = symptoms.length === 1;
    }
    for (const [index, row] of [...partList.children].entries()) {
      row.querySelector("legend").textContent = `Composant ${index + 1}`;
      // Action concernée : liste des actions du formulaire (une action retirée
      // ramène le composant sur « Toute l'intervention »).
      const actionSelect = row.querySelector("[data-part-action]");
      const chosen = actionSelect.value || actionSelect.dataset.pending || "";
      actionSelect.replaceChildren(...[
        ["", "Toute l'intervention (aucune action précise)"],
        ...actions.map((action, number) => {
          const excerpt = action.querySelector("[data-action-text]")?.value.trim() ?? "";
          const label = excerpt ? `Action ${number + 1} : ${excerpt.length > 60 ? `${excerpt.slice(0, 60)}…` : excerpt}` : `Action ${number + 1}`;
          return [action.dataset.actionId, label];
        }),
      ].map(([value, label]) => new Option(label, value)));
      actionSelect.value = actions.some((action) => action.dataset.actionId === chosen) ? chosen : "";
      delete actionSelect.dataset.pending;
    }
    for (const [index, row] of actions.entries()) {
      row.querySelector("legend").textContent = `Action ${index + 1}`;
      row.querySelector("[data-remove-row]").disabled = actions.length === 1;
      const target = row.querySelector("[data-action-target]");
      const previous = target.value;
      target.replaceChildren(...[
        ["", "Tous les symptômes"],
        ...symptoms.map((symptom, number) => [symptom.dataset.symptomId, `Symptôme ${number + 1}`]),
      ].map(([value, label]) => new Option(label, value)));
      if (previous && !symptoms.some((symptom) => symptom.dataset.symptomId === previous)) {
        target.value = "";
        showError(`Le symptôme visé par l'action ${index + 1} a été retiré : elle vise maintenant tous les symptômes.`);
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
    addSymptom.disabled = symptoms.length >= 20;
    addAction.disabled = actions.length >= 30;
    addPart.hidden = partList.children.length >= 10;
  }

  function removeButton(row, label) {
    const button = createElementWithText("button", "button button-danger", label);
    button.dataset.removeRow = "";
    button.type = "button";
    button.prepend(createIcon("trash"));
    button.addEventListener("click", async () => {
      if (!(await confirmDeletion({ title: `${label} ?`, message: "Ce que vous y avez saisi sera perdu." }))) return;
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
      photosField(row, "Photos du symptôme"), removeButton(row, "Retirer ce symptôme"));
    symptomList.append(row);
    refreshRows();
    return row;
  }

  function appendAction() {
    const row = createElementWithText("fieldset", "admin-intervention-row");
    row.dataset.actionId = String(++nextActionId);
    const text = textarea(1000, "Décrivez l'action réalisée, ex. Nettoyage du lecteur de carte puis redémarrage.");
    text.dataset.actionText = "";
    // Le libellé de l'action suit son texte dans la liste « Action concernée » des composants.
    text.addEventListener("change", () => refreshRows());
    const result = textarea(2000, "Ce que vous avez diagnostiqué et constaté après l'action, ex. Courroie usée ; après remplacement, les cartes sont de nouveau lues.");
    result.dataset.actionResult = "";
    const catalogAction = select([]);
    catalogAction.dataset.actionCatalog = "";
    const catalogSearch = searchableSelect(catalogAction, "Rechercher une action du catalogue…");
    const outcome = select(ACTION_OUTCOMES);
    outcome.value = "resolved";
    outcome.dataset.actionOutcome = "";
    const target = select([]);
    target.dataset.actionTarget = "";
    const confirmed = document.createElement("input");
    confirmed.type = "checkbox";
    confirmed.dataset.actionConfirmed = "";
    confirmed.checked = actionList.children.length === 0;
    const confirmedLabel = createElementWithText("label", "admin-intervention-checkbox");
    confirmedLabel.append(confirmed, "Cette action est une solution confirmée");
    row.append(document.createElement("legend"), field("Action effectuée", text),
      field("Rattacher à une action du catalogue", catalogSearch),
      field("Diagnostic et résultat observé", result), field("Effet de l'action", outcome),
      field("Symptôme visé", target), confirmedLabel, photosField(row, "Photos de la solution"),
      removeButton(row, "Retirer cette action"));
    actionList.append(row);
    refreshRows();
    return row;
  }

  /**
   * Un composant en cause, l'action qu'il concerne et où il se trouve dans
   * l'appareil, avec photos. Tout est facultatif (10 composants au plus) ;
   * un composant laissé vide n'est pas enregistré.
   */
  function appendPart(part = null, actionRows = []) {
    const row = createElementWithText("fieldset", "admin-intervention-row");
    const name = document.createElement("input");
    name.maxLength = 200;
    name.placeholder = "Le composant en faute, ex. Courroie du lecteur de carte";
    name.dataset.partName = "";
    const location = textarea(500, "Où il se trouve dans l'appareil, ex. module distributeur, derrière le capot gauche, sous les rouleaux.");
    location.rows = 2;
    location.required = false; // facultatif, comme tout le composant
    location.dataset.partLocation = "";
    const action = select([]);
    action.dataset.partAction = "";
    // Action choisie à l'enregistrement : appliquée par refreshRows() une fois la liste remplie.
    action.dataset.pending = part?.action_number ? actionRows[part.action_number - 1]?.dataset.actionId ?? "" : "";
    name.value = part?.name ?? "";
    location.value = part?.location ?? "";
    row.append(document.createElement("legend"), field("Composant (facultatif)", name),
      field("Action concernée (facultatif)", action),
      field("Où il se trouve dans l'appareil (facultatif)", location),
      photosField(row, "Photos de l'emplacement"), removeButton(row, "Retirer ce composant"));
    imagePickers.get(row)?.setImageIds(part?.image_ids ?? []);
    partList.append(row);
    refreshRows();
    return row;
  }

  function reset() {
    form.reset();
    baseContent = null;
    deviceTypeSelect.required = true;
    symptomList.replaceChildren();
    actionList.replaceChildren();
    partList.replaceChildren();
    addPart.hidden = false;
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

    symptomList.replaceChildren();
    actionList.replaceChildren();
    partList.replaceChildren();
    addPart.hidden = false;
    const symptomRows = content.symptoms.map((symptom) => {
      const row = appendSymptom();
      originals.set(row, symptom);
      row.querySelector("textarea").value = symptom.text;
      imagePickers.get(row)?.setImageIds(symptom.image_ids ?? []);
      return row;
    });
    const actionRows = content.actions.map(() => appendAction());
    refreshRows();
    for (const [index, action] of content.actions.entries()) {
      const row = actionRows[index];
      originals.set(row, action);
      row.querySelector("[data-action-text]").value = action.text;
      row.querySelector("[data-action-result]").value = action.result_description;
      imagePickers.get(row)?.setImageIds(action.image_ids ?? []);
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
    // Composants après les actions : leur liste « Action concernée » en a besoin.
    for (const part of content.parts ?? []) appendPart(part, actionRows);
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
  addPart.addEventListener("click", () => appendPart().querySelector("input").focus());
  deviceTypeSelect.addEventListener("change", refreshRows);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !form.reportValidity()) return;
    if ([...symptomList.children, ...actionList.children, ...partList.children].some((row) => imagePickers.get(row)?.isBusy())) {
      showError("Patientez : une photo est encore en cours d'envoi.");
      return;
    }
    showError("");
    const value = (name) => form.elements.namedItem(name).value.trim();
    const symptomRows = [...symptomList.children];
    const actions = [...actionList.children].map((row) => {
      const target = row.querySelector("[data-action-target]").value;
      // Texte du catalogue : affiché seulement, jamais renvoyé.
      const original = { ...(originals.get(row) ?? {}) };
      delete original.catalog_text;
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
        image_ids: imageIdsOf(row),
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
      symptoms: symptomRows.map((row) => ({
        ...(originals.get(row)?.severity ? { severity: originals.get(row).severity } : {}),
        text: row.querySelector("textarea").value.trim(),
        image_ids: imageIdsOf(row),
      })),
      actions,
      // Composants : tout est facultatif ; un composant entièrement vide est ignoré.
      parts: [...partList.children].map((row) => {
        const actionId = row.querySelector("[data-part-action]").value;
        const actionIndex = actionId ? [...actionList.children].findIndex((action) => action.dataset.actionId === actionId) : -1;
        return {
          name: row.querySelector("[data-part-name]").value.trim() || null,
          location: row.querySelector("[data-part-location]").value.trim() || null,
          action_number: actionIndex >= 0 ? actionIndex + 1 : null,
          image_ids: imageIdsOf(row),
        };
      }).filter((part) => part.name || part.location || part.image_ids.length),
      diagnosis: value("diagnosis") ? {
        ...(baseContent?.diagnosis?.root_cause_component_id ? { root_cause_component_id: baseContent.diagnosis.root_cause_component_id } : {}),
        description: value("diagnosis"),
        // Plus de case « Diagnostic confirmé » : la valeur déjà enregistrée est gardée telle quelle.
        confirmed: Boolean(baseContent?.diagnosis?.confirmed),
        // Composant en cause : le premier de la section « Composant en cause ».
        root_cause_component_text: partList.querySelector("[data-part-name]")?.value.trim()
          // Fiche ancienne sans composant détaillé : son texte est gardé. Sinon, tout retirer l'efface.
          || (baseContent?.parts?.length ? null : baseContent?.diagnosis?.root_cause_component_text) || null,
      } : null,
    };
    if (body.symptoms.some((symptom) => !symptom.text)
      || actions.some((action) => !action.text || !action.result_description)) {
      showError("Renseignez le texte de chaque symptôme, action et résultat ; les espaces seuls ne suffisent pas.");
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
     * Formulaire de modification d'une intervention approuvée, ouvert par « Modifier ».
     * L'embedding n'est recalculé que pour un symptôme dont le texte change.
     */
    createApprovedEditor(interventionAdd, { catalogActions, editedBy, onSaved, onCancel }) {
      const editorForm = template.cloneNode(true);
      editorForm.removeAttribute("id");
      editorForm.hidden = false;
      editorForm.classList.remove("card");
      editorForm.classList.add("admin-intervention-editor");
      editorForm.querySelector(".card-header h3").textContent = "Modifier l'intervention";
      editorForm.querySelector(".card-header .badge")?.remove();
      editorForm.querySelector(".form-hint").textContent =
        "Les symptômes dont le texte change sont réindexés ; les statistiques sont recalculées après l'enregistrement.";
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
      editorForm.addEventListener("editor-cancel", onCancel);
      return editorForm;
    },
  };
}

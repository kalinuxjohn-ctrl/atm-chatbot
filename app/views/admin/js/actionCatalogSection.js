import { createElementWithText } from "/shared/js/domHelpers.js";
import { showToast } from "/shared/js/toast.js";
import { actionCatalogApi, imageApi } from "./atmChatbotAdminApi.js";
import { createAdminImagePicker } from "./adminImagePicker.js";
import { showSectionStatus } from "./administrationWidgets.js";
import { addDeviceTypeIcons } from "/shared/js/deviceTypeSelect.js";

export function connectActionCatalogSection(section, onActionsChanged) {
  const form = section.querySelector("[data-action-catalog-form]");
  const actionInput = form.elements.canonical_text;
  const deviceTypeInput = form.elements.device_type;
  addDeviceTypeIcons(deviceTypeInput);
  const statusLine = section.querySelector("[data-action-catalog-status]");
  const searchInput = section.querySelector("[data-action-catalog-search]");
  const lists = {
    gab: section.querySelector('[data-action-catalog-list="gab"]'),
    tpe: section.querySelector('[data-action-catalog-list="tpe"]'),
  };
  const submitButton = form.querySelector('button[type="submit"]');
  let actions = [];
  /** Lignes affichées { action, deviceType, item, showCount }. Gardées d'un affichage à l'autre : un panneau
      de photos ouvert n'est pas perdu quand on cherche ou ajoute une action. */
  let rows = [];
  const emptyMessages = Object.fromEntries(Object.keys(lists).map((deviceType) =>
    [deviceType, createElementWithText("li", "muted action-catalog-empty")]));

  /** Une action commune GAB / TPE a une ligne dans chaque liste : les deux affichent le même nombre. */
  function refreshPhotoCounts(action) {
    for (const row of rows) {
      if (row.action === action) row.showCount(action.image_ids?.length ?? 0);
    }
  }

  /** Bouton « Voir les photos (n) » d'une solution : ouvre sous la ligne la gestion de ses images. */
  function createPhotosControls(action, item) {
    const count = action.image_ids?.length ?? 0;
    const toggle = createElementWithText("button");
    toggle.type = "button";
    // Vert quand il s'agit d'ajouter, bleu quand la solution a déjà des photos à voir.
    const showCount = (photoCount) => {
      toggle.className = `button ${photoCount ? "button-secondary" : "button-add"} button-small action-catalog-photos-toggle`;
      toggle.textContent = photoCount ? `Voir ${photoCount > 1 ? "les photos" : "la photo"} (${photoCount})` : "Ajouter des photos";
    };
    showCount(count);
    toggle.setAttribute("aria-expanded", "false");
    let panel = null;
    toggle.addEventListener("click", () => {
      if (panel) {
        panel.remove();
        panel = null;
        toggle.setAttribute("aria-expanded", "false");
        return;
      }
      panel = createElementWithText("div", "action-catalog-photos");
      const picker = createAdminImagePicker({ label: "Ajouter des photos", onChange: () => refreshSaveState() });
      let refreshSaveState = () => {};
      picker.setImageIds(action.image_ids ?? []);
      const hint = createElementWithText("p", "muted", "Ces photos accompagnent la solution quand l'ATM-Chatbot la propose. Elles sont aussi écrites dans le fichier JSON de la solution.");
      const save = createElementWithText("button", "button button-add button-small", "Sauvegarder les modifications");
      save.type = "button";
      const savedIds = () => (action.image_ids ?? []).join();
      refreshSaveState = () => {
        save.disabled = picker.getImageIds().join() === savedIds();
        save.title = save.disabled ? "Aucune modification à enregistrer" : "";
      };
      refreshSaveState();
      const message = createElementWithText("p", "admin-image-picker-message");
      message.hidden = true;
      save.addEventListener("click", async () => {
        if (picker.isBusy()) {
          message.textContent = "Patientez : une photo est encore en cours d'envoi.";
          message.hidden = false;
          return;
        }
        save.disabled = true;
        try {
          const saved = await imageApi.replaceForAction(action.action_id, picker.getImageIds());
          action.image_ids = saved.map((image) => image.image_id);
          // Le panneau reste ouvert : refermé, la liste remontait et on perdait l'action des yeux.
          refreshPhotoCounts(action);
          message.hidden = true;
          showToast(`Photos de « ${action.canonical_text} » enregistrées.`);
        } catch (error) {
          message.textContent = error.message;
          message.hidden = false;
        } finally {
          refreshSaveState();
        }
      });
      panel.append(hint, picker.element, save, message);
      item.append(panel);
      toggle.setAttribute("aria-expanded", "true");
    });
    return { toggle, showCount };
  }

  function createRow(action, deviceType) {
    const item = createElementWithText("li", "card action-catalog-item");
    const details = createElementWithText("div", "action-catalog-item-details");
    details.append(createElementWithText("span", "", action.canonical_text));
    if (!action.device_type) {
      details.append(createElementWithText("small", "action-catalog-shared-label", "Commun GAB / TPE"));
    }
    const { toggle, showCount } = createPhotosControls(action, item);
    item.append(details, toggle);
    return { action, deviceType, item, showCount };
  }

  /** Place une ligne par action et par liste, dans l'ordre du catalogue. */
  function renderActions() {
    for (const [deviceType, list] of Object.entries(lists)) {
      const shownActions = actions.filter((action) => !action.device_type || action.device_type === deviceType);
      const items = shownActions.map((action) => {
        let row = rows.find((candidate) => candidate.action === action && candidate.deviceType === deviceType);
        if (!row) {
          row = createRow(action, deviceType);
          rows.push(row);
        }
        return row.item;
      });
      list.replaceChildren(...items, emptyMessages[deviceType]);
    }
    applySearch();
  }

  function applySearch() {
    const search = searchInput.value.trim().toLocaleLowerCase();
    for (const deviceType of Object.keys(lists)) {
      const listRows = rows.filter((row) => row.deviceType === deviceType);
      for (const row of listRows) row.item.hidden = !row.action.canonical_text.toLocaleLowerCase().includes(search);
      emptyMessages[deviceType].textContent = listRows.length ? "Aucune action correspondante." : "Aucune action dans cette catégorie.";
      emptyMessages[deviceType].hidden = listRows.some((row) => !row.item.hidden);
    }
  }

  async function load() {
    showSectionStatus(statusLine, "Chargement du catalogue…");
    try {
      actions = await actionCatalogApi.list();
      rows = [];
      onActionsChanged(actions);
      renderActions();
      showSectionStatus(statusLine, `${actions.length} action${actions.length === 1 ? "" : "s"} au catalogue. Les actions communes apparaissent dans les deux listes.`);
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    }
  }

  searchInput.addEventListener("input", applySearch);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    submitButton.disabled = true;
    showSectionStatus(statusLine, "");
    try {
      const selectedType = deviceTypeInput.value;
      const action = await actionCatalogApi.create({
        canonical_text: actionInput.value.trim(),
        device_type: selectedType === "shared" ? null : selectedType,
      });
      actions = [...actions, action].sort((first, second) =>
        first.canonical_text.localeCompare(second.canonical_text, "fr", { sensitivity: "base" }),
      );
      onActionsChanged(actions);
      renderActions();
      form.reset();
      showToast(`« ${action.canonical_text} » ajoutée au catalogue.`);
      actionInput.focus();
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    } finally {
      submitButton.disabled = false;
    }
  });

  return { load };
}

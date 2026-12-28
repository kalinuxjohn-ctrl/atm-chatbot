import { createElementWithText } from "/shared/js/domHelpers.js";
import { actionCatalogApi, imageApi } from "./atmChatbotAdminApi.js";
import { createAdminImagePicker } from "./adminImagePicker.js";
import { showSectionStatus } from "./administrationWidgets.js";

export function connectActionCatalogSection(section, onActionsChanged) {
  const form = section.querySelector("[data-action-catalog-form]");
  const actionInput = form.elements.canonical_text;
  const deviceTypeInput = form.elements.device_type;
  const statusLine = section.querySelector("[data-action-catalog-status]");
  const searchInput = section.querySelector("[data-action-catalog-search]");
  const lists = {
    gab: section.querySelector('[data-action-catalog-list="gab"]'),
    tpe: section.querySelector('[data-action-catalog-list="tpe"]'),
  };
  const submitButton = form.querySelector('button[type="submit"]');
  let actions = [];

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
      const picker = createAdminImagePicker({ label: "Ajouter des photos" });
      picker.setImageIds(action.image_ids ?? []);
      const hint = createElementWithText("p", "muted", "Ces photos accompagnent la solution quand l'ATM-Chatbot la propose. Elles sont aussi écrites dans le fichier JSON de la solution.");
      const save = createElementWithText("button", "button button-add button-small", "Enregistrer les photos");
      save.type = "button";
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
          showCount(action.image_ids.length);
          panel.remove();
          panel = null;
          toggle.setAttribute("aria-expanded", "false");
          showSectionStatus(statusLine, `Photos de « ${action.canonical_text} » enregistrées.`);
        } catch (error) {
          message.textContent = error.message;
          message.hidden = false;
        } finally {
          save.disabled = false;
        }
      });
      panel.append(hint, picker.element, save, message);
      item.append(panel);
      toggle.setAttribute("aria-expanded", "true");
    });
    return toggle;
  }

  function renderActions() {
    const search = searchInput.value.trim().toLocaleLowerCase();
    for (const [deviceType, list] of Object.entries(lists)) {
      const filteredActions = actions.filter((action) =>
        (!action.device_type || action.device_type === deviceType)
        && action.canonical_text.toLocaleLowerCase().includes(search),
      );
      list.replaceChildren(...filteredActions.map((action) => {
        const item = createElementWithText("li", "card action-catalog-item");
        const details = createElementWithText("div", "action-catalog-item-details");
        details.append(createElementWithText("span", "", action.canonical_text));
        if (!action.device_type) {
          details.append(createElementWithText("small", "action-catalog-shared-label", "Commun GAB / TPE"));
        }
        item.append(
          details,
          createPhotosControls(action, item),
        );
        return item;
      }));
      if (filteredActions.length === 0) {
        const hasCategoryActions = actions.some((action) => !action.device_type || action.device_type === deviceType);
        list.append(createElementWithText(
          "li",
          "muted action-catalog-empty",
          hasCategoryActions ? "Aucune action correspondante." : "Aucune action dans cette catégorie.",
        ));
      }
    }
  }

  async function load() {
    showSectionStatus(statusLine, "Chargement du catalogue…");
    try {
      actions = await actionCatalogApi.list();
      onActionsChanged(actions);
      renderActions();
      showSectionStatus(statusLine, `${actions.length} action${actions.length === 1 ? "" : "s"} au catalogue. Les actions communes apparaissent dans les deux listes.`);
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    }
  }

  searchInput.addEventListener("input", renderActions);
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
      showSectionStatus(statusLine, `« ${action.canonical_text} » ajoutée au catalogue.`);
      actionInput.focus();
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    } finally {
      submitButton.disabled = false;
    }
  });

  return { load };
}

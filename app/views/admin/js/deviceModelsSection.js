import { createElementWithText } from "/shared/js/domHelpers.js";
import { deviceModelCatalogApi } from "./atmChatbotAdminApi.js";
import { showToast } from "/shared/js/toast.js";
import { addDeviceTypeIcons } from "/shared/js/deviceTypeSelect.js";
import { createAdminImagePicker } from "./adminImagePicker.js";
import { createFactList, showSectionStatus } from "./administrationWidgets.js";

const DEVICE_TYPE_LABELS = { gab: "GAB", tpe: "TPE" };

export function connectDeviceModelsSection(section) {
  const form = section.querySelector("[data-device-model-form]");
  const errorLine = section.querySelector("[data-device-model-error]");
  const statusLine = section.querySelector("[data-device-model-status]");
  const list = section.querySelector("[data-device-model-list]");
  const submitButton = form.querySelector('button[type="submit"]');

  addDeviceTypeIcons(form.elements.device_type);
  // Photo du nouveau modèle, à droite du formulaire.
  const newPhoto = createAdminImagePicker({ label: "Importer une photo", max: 1 });
  section.querySelector("[data-device-model-photo]").append(newPhoto.element);

  /** Zone photo d'un modèle enregistré : importer, prendre ou retirer sa photo, enregistré aussitôt. */
  function createModelPhoto(model) {
    const zone = createElementWithText("div", "device-model-photo");
    const picker = createAdminImagePicker({
      label: "Importer une photo",
      max: 1,
      onChange: async () => {
        const imageId = picker.getImageIds()[0] ?? null;
        if (imageId === (model.image_id ?? null)) return;
        try {
          await deviceModelCatalogApi.setImage(model.model_id, imageId);
          model.image_id = imageId;
          showToast(imageId ? `Photo de « ${model.model_name} » enregistrée.` : `Photo de « ${model.model_name} » retirée.`);
        } catch (error) {
          showSectionStatus(statusLine, error.message, { isError: true });
        }
      },
    });
    picker.setImageIds(model.image_id ? [model.image_id] : []);
    zone.append(picker.element);
    return zone;
  }

  function renderModels(models) {
    if (!models.length) {
      list.replaceChildren(createElementWithText("li", "muted device-model-empty", "Aucun modèle enregistré."));
      return;
    }

    list.replaceChildren(...models.map((model) => {
      const item = createElementWithText("li", "card device-model-item");
      const details = createElementWithText("div", "device-model-details");
      const versions = (model.versions || []).map((version) => [
        version.version_label,
        version.hardware_rev && `révision ${version.hardware_rev}`,
        version.notes && `(${version.notes})`,
      ].filter(Boolean).join(" "));
      details.append(
        createElementWithText("h3", "", model.model_name),
        createFactList([
          ["Type :", DEVICE_TYPE_LABELS[model.device_type] || "non précisé"],
          ["Modèle :", model.model_name],
          ["Fabricant :", model.manufacturer_name || "non précisé"],
          ["Année de sortie :", model.release_year || "non précisée"],
          ["Version :", versions.join(", ") || "non précisée"],
        ]),
      );
      item.append(details, createModelPhoto(model));
      return item;
    }));
  }

  async function load() {
    showSectionStatus(statusLine, "Chargement des modèles…");
    try {
      const models = await deviceModelCatalogApi.list();
      renderModels(models);
      showSectionStatus(statusLine, `${models.length} modèle${models.length === 1 ? "" : "s"} au catalogue.`);
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorLine.hidden = true;
    if (!form.reportValidity()) return;

    if (newPhoto.isBusy()) {
      errorLine.textContent = "Patientez : la photo est encore en cours d'envoi.";
      errorLine.hidden = false;
      return;
    }
    const formData = new FormData(form);
    const releaseYear = String(formData.get("release_year") || "").trim();
    const payload = {
      device_type: formData.get("device_type"),
      manufacturer_name: String(formData.get("manufacturer_name")).trim(),
      model_name: String(formData.get("model_name")).trim(),
      release_year: releaseYear ? Number(releaseYear) : null,
      version_label: String(formData.get("version_label") || "").trim() || null,
      hardware_rev: String(formData.get("hardware_rev") || "").trim() || null,
      notes: String(formData.get("notes") || "").trim() || null,
      image_id: newPhoto.getImageIds()[0] ?? null,
    };

    submitButton.disabled = true;
    showSectionStatus(statusLine, "");
    try {
      const created = await deviceModelCatalogApi.create(payload);
      form.reset();
      newPhoto.setImageIds([]);
      showToast(`Modèle « ${created.model_name} » (${DEVICE_TYPE_LABELS[created.device_type]}) ajouté au catalogue.`);
      await load();
    } catch (error) {
      errorLine.textContent = error.message;
      errorLine.hidden = false;
    } finally {
      submitButton.disabled = false;
    }
  });

  return { load: () => load() };
}

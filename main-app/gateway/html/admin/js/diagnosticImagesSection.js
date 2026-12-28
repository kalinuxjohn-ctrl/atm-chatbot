/**
 * Rubrique « Images du diagnostic » : l'admin importe des images, les
 * retouche (recadrer, dessiner, écrire), puis pour chacune donne son texte
 * et choisit ce qu'elle illustre : une ou plusieurs solutions, un ou
 * plusieurs symptômes. L'ATM-Chatbot montre l'image quand son diagnostic
 * retrouve l'un d'eux.
 *
 * Les choix possibles viennent de GET /images/targets : le catalogue, plus
 * les solutions et symptômes saisis en texte libre dans les interventions
 * (le serveur les ajoute au catalogue au moment de l'enregistrement).
 */

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { confirmDeletion } from "/shared/js/confirmationDialog.js";
import { openImageEditor } from "./adminImageEditor.js";
import { forgetKnownCaptions } from "./adminImagePicker.js";
import { imageApi } from "./atmChatbotAdminApi.js";
import { showSectionStatus } from "./administrationWidgets.js";

const DEVICE_LABELS = { gab: "GAB", tpe: "TPE" };

export function connectDiagnosticImagesSection(section) {
  const statusLine = section.querySelector("[data-diagnostic-images-status]");
  const fileInput = section.querySelector("[data-diagnostic-images-file]");
  const newList = section.querySelector("[data-diagnostic-images-new]");
  const savedList = section.querySelector("[data-diagnostic-images-list]");
  const searchInput = section.querySelector("[data-diagnostic-images-search]");
  let targets = { solutions: [], symptoms: [] };
  let images = [];
  let draftNumber = 0;

  /** Liste à cocher filtrable (solutions ou symptômes). */
  function createTargetPicker(kind, selectedKeys) {
    const box = createElementWithText("fieldset", "target-picker");
    const legend = createElementWithText("legend", "", kind === "solutions" ? "Solution(s) illustrée(s)" : "Symptôme(s) illustré(s)");
    const filter = document.createElement("input");
    filter.type = "search";
    filter.className = "target-picker-filter";
    filter.placeholder = kind === "solutions" ? "Rechercher une solution…" : "Rechercher un symptôme…";
    filter.setAttribute("aria-label", filter.placeholder);
    const chosen = createElementWithText("p", "target-picker-chosen");
    const list = createElementWithText("ul", "target-picker-list");
    const selected = new Set(selectedKeys);

    function refreshChosen() {
      const labels = targets[kind].filter((target) => selected.has(target.key)).map((target) => target.label);
      chosen.textContent = labels.length ? `Choisi : ${labels.join(" · ")}` : "Rien de choisi.";
    }

    for (const target of targets[kind]) {
      const item = createElementWithText("li");
      const label = createElementWithText("label", "target-picker-option");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = selected.has(target.key);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selected.add(target.key);
        else selected.delete(target.key);
        refreshChosen();
      });
      const text = createElementWithText("span", "target-picker-label", target.label);
      const details = [
        DEVICE_LABELS[target.device_type] ?? "GAB / TPE",
        `${target.case_count} intervention${target.case_count > 1 ? "s" : ""}`,
        target.in_catalog ? null : "sera ajouté au catalogue",
      ].filter(Boolean).join(" · ");
      label.append(checkbox, text, createElementWithText("small", "muted", details));
      item.append(label);
      item.dataset.search = target.label.toLocaleLowerCase();
      list.append(item);
    }
    if (!targets[kind].length) {
      list.append(createElementWithText("li", "muted", kind === "solutions" ? "Aucune solution enregistrée." : "Aucun symptôme enregistré."));
    }
    filter.addEventListener("input", () => {
      const query = filter.value.trim().toLocaleLowerCase();
      for (const item of list.children) {
        if (item.dataset.search !== undefined) item.hidden = Boolean(query) && !item.dataset.search.includes(query);
      }
    });
    refreshChosen();
    box.append(legend, filter, chosen, list);
    return { element: box, getKeys: () => [...selected] };
  }

  /**
   * Fiche d'une image : aperçu, texte, solutions, symptômes, enregistrer / supprimer.
   * @param {{image_id: number, caption: string|null, status: string, solutions: object[], symptoms: object[]}} image
   */
  function createImageCard(image, { title, previewUrl = null, isNew = false } = {}) {
    const card = createElementWithText("article", "card diagnostic-image-card");
    if (isNew) card.classList.add("is-new");
    const preview = createElementWithText("a", "diagnostic-image-preview");
    preview.href = imageApi.fileUrl(image.image_id);
    preview.target = "_blank";
    preview.rel = "noopener";
    preview.title = "Ouvrir en grand";
    const picture = document.createElement("img");
    picture.src = previewUrl ?? imageApi.fileUrl(image.image_id);
    picture.alt = image.caption || title;
    picture.loading = "lazy";
    preview.append(picture);

    const body = createElementWithText("div", "diagnostic-image-body");
    const heading = createElementWithText("h3", "", title);
    const state = createElementWithText(
      "span",
      `badge ${image.status === "published" ? "badge-success" : "badge-accent"}`,
      image.status === "published" ? "Montrée dans le diagnostic" : "Pas encore rattachée",
    );
    heading.append(" ", state);
    const captionField = createElementWithText("label", "form-field", "Texte de l'image");
    const caption = document.createElement("textarea");
    caption.rows = 2;
    caption.maxLength = 300;
    caption.placeholder = "Ex. Lecteur de carte vu de face : la courroie est entourée en rouge.";
    caption.value = image.caption ?? "";
    captionField.append(caption);
    const solutions = createTargetPicker("solutions", image.solutions.map((target) => target.key));
    const symptoms = createTargetPicker("symptoms", image.symptoms.map((target) => target.key));
    const pickers = createElementWithText("div", "diagnostic-image-targets");
    pickers.append(solutions.element, symptoms.element);
    const reading = createScreenReading(image);

    const actions = createElementWithText("div", "form-actions");
    const save = createElementWithText("button", "button button-add", "Enregistrer");
    save.type = "button";
    const remove = createElementWithText("button", "button button-danger", "Supprimer");
    remove.type = "button";
    remove.prepend(createIcon("trash"));
    const message = createElementWithText("p", "section-status");
    message.setAttribute("role", "status");
    actions.append(save, remove);

    save.addEventListener("click", async () => {
      save.disabled = true;
      message.textContent = "Enregistrement…";
      try {
        const updated = await imageApi.setLinks(image.image_id, {
          caption: caption.value.trim() || null,
          solutions: solutions.getKeys(),
          symptoms: symptoms.getKeys(),
          ...reading.getValue(),
        });
        forgetKnownCaptions();
        // Une solution ou un symptôme en texte libre vient d'entrer au catalogue : les choix changent.
        targets = await imageApi.targets();
        images = [updated, ...images.filter((candidate) => candidate.image_id !== updated.image_id)];
        // Nouvelle image : elle quitte la zone « à compléter » et rejoint la liste ; les autres fiches se mettent à jour.
        if (isNew) card.remove();
        renderSavedImages();
        showSectionStatus(statusLine, updated.status === "published"
          ? `Image n° ${updated.image_id} enregistrée : l'ATM-Chatbot la montrera dans ses diagnostics.`
          : `Image n° ${updated.image_id} enregistrée, mais elle n'illustre encore aucune solution ni aucun symptôme.`);
      } catch (error) {
        message.textContent = error.message;
        save.disabled = false;
      }
    });

    remove.addEventListener("click", async () => {
      const confirmed = await confirmDeletion({
        title: "Supprimer cette image ?",
        message: "L'ATM-Chatbot ne la montrera plus. Cette suppression est définitive.",
      });
      if (!confirmed) return;
      remove.disabled = true;
      try {
        await imageApi.remove(image.image_id);
        images = images.filter((candidate) => candidate.image_id !== image.image_id);
        card.remove();
        showSectionStatus(statusLine, `Image n° ${image.image_id} supprimée.`);
      } catch (error) {
        message.textContent = error.message;
        remove.disabled = false;
      }
    });

    body.append(heading, captionField, pickers, reading.element, actions, message);
    card.append(preview, body);
    return card;
  }

  /**
   * Lecture de l'écran (images de symptômes) : écran du GAB / TPE dont le texte
   * sert à reconnaître la panne sur la photo d'un technicien, ou photo du matériel.
   * Claude la remplit après l'enregistrement ; l'admin peut la corriger ou la relancer.
   */
  function createScreenReading(image) {
    const element = createElementWithText("fieldset", "diagnostic-image-reading");
    element.append(createElementWithText("legend", "", "Lecture de l'écran (images de symptômes)"));
    const kindField = createElementWithText("label", "form-field", "Ce que montre l'image");
    const kind = document.createElement("select");
    kind.append(
      new Option("Pas encore analysée", ""),
      new Option("Écran du GAB ou du TPE : son texte sert à reconnaître la panne", "screen"),
      new Option("Photo du matériel : aucun texte à lire", "photo"),
    );
    kindField.append(kind);
    const textField = createElementWithText("label", "form-field", "Texte affiché à l'écran");
    const screenText = document.createElement("textarea");
    screenText.rows = 3;
    screenText.maxLength = 2000;
    screenText.placeholder = "Ex. TRIPPER BLOCKED - REMOVE NOTES";
    textField.append(screenText);
    const reread = createElementWithText("button", "button", "Relire avec Claude");
    reread.type = "button";
    reread.prepend(createIcon("rotate"));
    const note = createElementWithText("p", "muted form-hint");
    let edited = false;

    function show(current) {
      kind.value = current.image_kind ?? "";
      screenText.value = current.screen_text ?? "";
      textField.hidden = kind.value !== "screen";
      note.textContent = current.image_kind
        ? "Lu par Claude : corrigez si besoin, puis enregistrez."
        : "Claude analysera l'image une fois rattachée à un symptôme et enregistrée (quelques secondes).";
    }
    show(image);
    for (const control of [kind, screenText]) {
      control.addEventListener("input", () => {
        edited = true;
        textField.hidden = kind.value !== "screen";
      });
    }
    reread.addEventListener("click", async () => {
      reread.disabled = true;
      note.textContent = "Claude regarde l'image…";
      try {
        const updated = await imageApi.readScreen(image.image_id);
        edited = false;
        show(updated);
      } catch (error) {
        note.textContent = error.message;
      } finally {
        reread.disabled = false;
      }
    });
    // Image déjà enregistrée seulement : une nouvelle image n'a pas encore de fichier côté catalogue.
    reread.hidden = image.status !== "published";
    // Seules les images de symptômes sont lues : sans symptôme, le bloc n'a pas lieu d'être.
    element.hidden = !image.symptoms?.length;
    element.append(kindField, textField, reread, note);
    return {
      element,
      getValue: () => (edited
        ? { reading_edited: true, image_kind: kind.value || null, screen_text: screenText.value.trim() || null }
        : {}),
    };
  }

  function renderSavedImages() {
    const query = searchInput.value.trim().toLocaleLowerCase();
    const shown = images.filter((image) => !query || [
      image.caption ?? "", ...image.solutions.map((target) => target.label), ...image.symptoms.map((target) => target.label),
    ].join(" ").toLocaleLowerCase().includes(query));
    savedList.replaceChildren(...shown.map((image) => createImageCard(image, { title: `Image n° ${image.image_id}` })));
    if (!shown.length) {
      savedList.append(createElementWithText("p", "muted", images.length ? "Aucune image ne correspond." : "Aucune image pour l'instant."));
    }
  }

  async function load() {
    showSectionStatus(statusLine, "Chargement des images…");
    try {
      [images, targets] = await Promise.all([imageApi.list(), imageApi.targets()]);
      renderSavedImages();
      const published = images.filter((image) => image.status === "published").length;
      showSectionStatus(statusLine, `${images.length} image${images.length > 1 ? "s" : ""}, dont ${published} montrée${published > 1 ? "s" : ""} dans le diagnostic.`);
    } catch (error) {
      showSectionStatus(statusLine, error.message, { isError: true });
    }
  }

  fileInput.addEventListener("change", async () => {
    const files = [...fileInput.files].filter((file) => file.type.startsWith("image/"));
    fileInput.value = "";
    for (const [index, file] of files.entries()) {
      const label = files.length > 1 ? `image ${index + 1} sur ${files.length}` : "";
      try {
        const edited = await openImageEditor(file, label);
        if (!edited) continue;
        showSectionStatus(statusLine, "Envoi de l'image…");
        const uploaded = await imageApi.upload(edited.dataBase64);
        draftNumber += 1;
        const card = createImageCard(
          { ...uploaded, solutions: [], symptoms: [] },
          { title: `Nouvelle image ${draftNumber} - donnez son texte, sa solution et ses symptômes`, previewUrl: edited.previewUrl, isNew: true },
        );
        newList.append(card);
        card.querySelector("textarea").focus();
        showSectionStatus(statusLine, "Image envoyée : complétez sa fiche puis « Enregistrer ».");
      } catch (error) {
        showSectionStatus(statusLine, error.message || "L'image n'a pas pu être envoyée.", { isError: true });
      }
    }
  });
  searchInput.addEventListener("input", renderSavedImages);

  return { load };
}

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
// Clé d'une solution ou d'un symptôme en texte libre, pas encore au catalogue (image_service.py).
const TEXT_KEY_PREFIX = "text:";
const normalizeSpaces = (text) => (text ?? "").trim().replace(/\s+/g, " ");

export function connectDiagnosticImagesSection(section) {
  const statusLine = section.querySelector("[data-diagnostic-images-status]");
  const fileInput = section.querySelector("[data-diagnostic-images-file]");
  const newList = section.querySelector("[data-diagnostic-images-new]");
  const savedList = section.querySelector("[data-diagnostic-images-list]");
  const searchInput = section.querySelector("[data-diagnostic-images-search]");
  const emptyMessage = createElementWithText("p", "muted");
  emptyMessage.hidden = true;
  savedList.append(emptyMessage);
  let targets = { solutions: [], symptoms: [] };
  // Fiches affichées, par numéro d'image. Une fiche reste en place tant que son image existe :
  // enregistrer ou rechercher ne touche ni l'ordre, ni les saisies en cours des autres fiches.
  const savedCards = new Map();
  const newCards = new Map();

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
    let selected = new Set(selectedKeys);

    function refreshChosen() {
      const labels = targets[kind].filter((target) => selected.has(target.key)).map((target) => target.label);
      chosen.textContent = labels.length ? `Choisi : ${labels.join(" · ")}` : "Rien de choisi.";
    }

    function createOption(target) {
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
      return item;
    }

    function applyFilter() {
      const query = filter.value.trim().toLocaleLowerCase();
      for (const item of list.children) {
        if (item.dataset.search !== undefined) item.hidden = Boolean(query) && !item.dataset.search.includes(query);
      }
    }

    /** Affiche les choix du moment. Un texte libre coché, entré depuis au catalogue, reste coché. */
    function refresh() {
      const knownKeys = new Set(targets[kind].map((target) => target.key));
      selected = new Set([...selected].map((key) => {
        if (knownKeys.has(key) || !key.startsWith(TEXT_KEY_PREFIX)) return key;
        const label = normalizeSpaces(key.slice(TEXT_KEY_PREFIX.length)).toLocaleLowerCase();
        return targets[kind].find((target) => normalizeSpaces(target.label).toLocaleLowerCase() === label)?.key ?? key;
      }));
      list.replaceChildren(...targets[kind].map(createOption));
      if (!targets[kind].length) {
        list.append(createElementWithText("li", "muted", kind === "solutions" ? "Aucune solution enregistrée." : "Aucun symptôme enregistré."));
      }
      applyFilter();
      refreshChosen();
    }

    filter.addEventListener("input", applyFilter);
    refresh();
    box.append(legend, filter, chosen, list);
    return {
      element: box,
      getKeys: () => [...selected],
      isChanged: () => selected.size !== selectedKeys.length || selectedKeys.some((key) => !selected.has(key)),
      refresh,
    };
  }

  /**
   * Fiche d'une image : aperçu, texte, solutions, symptômes, enregistrer / supprimer.
   * « Enregistrer » n'est actif que si la fiche a été modifiée.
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
    const reading = createScreenReading(image, () => refreshSaveState());

    const actions = createElementWithText("div", "form-actions");
    const save = createElementWithText("button", "button button-add", "Enregistrer");
    save.type = "button";
    const remove = createElementWithText("button", "button button-danger", "Supprimer");
    remove.type = "button";
    remove.prepend(createIcon("trash"));
    const message = createElementWithText("p", "section-status");
    message.setAttribute("role", "status");
    actions.append(save, remove);

    const isChanged = () => normalizeSpaces(caption.value) !== normalizeSpaces(image.caption)
      || solutions.isChanged() || symptoms.isChanged() || reading.isChanged();
    function refreshSaveState() {
      const changed = isChanged();
      save.disabled = !changed;
      save.title = changed ? "" : "Aucune modification à enregistrer";
      message.textContent = changed ? "Modifications non enregistrées." : "";
    }
    for (const eventName of ["input", "change"]) body.addEventListener(eventName, refreshSaveState);

    save.addEventListener("click", async () => {
      if (!isChanged()) return;
      card.inert = true;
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
        // L'image est déjà enregistrée : si cette relecture échoue, on garde les choix affichés.
        targets = await imageApi.targets().catch(() => targets);
        const updatedCard = createImageCard(updated, { title: imageTitle(updated) });
        if (isNew) {
          // Elle quitte la zone « à compléter » et rejoint la liste, à la place qu'elle gardera.
          newCards.delete(image.image_id);
          card.remove();
          insertSavedCard(updatedCard);
        } else {
          card.replaceWith(updatedCard.element);
          savedCards.set(updated.image_id, updatedCard);
        }
        for (const other of [...savedCards.values(), ...newCards.values()]) {
          if (other !== updatedCard) other.refreshTargets();
        }
        const result = updated.status === "published"
          ? `Image n° ${updated.image_id} enregistrée : l'ATM-Chatbot la montrera dans ses diagnostics.`
          : `Image n° ${updated.image_id} enregistrée, mais elle n'illustre encore aucune solution ni aucun symptôme.`;
        updatedCard.showMessage(result);
        showSectionStatus(statusLine, result);
        if (isNew) updatedCard.element.scrollIntoView({ block: "nearest" });
      } catch (error) {
        card.inert = false;
        message.textContent = error.message;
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
        (isNew ? newCards : savedCards).delete(image.image_id);
        card.remove();
        refreshEmptyMessage();
        showSectionStatus(statusLine, `Image n° ${image.image_id} supprimée.`);
      } catch (error) {
        message.textContent = error.message;
        remove.disabled = false;
      }
    });

    body.append(heading, captionField, pickers, reading.element, actions, message);
    card.append(preview, body);
    refreshSaveState();
    return {
      image,
      element: card,
      isChanged,
      refreshTargets: () => {
        solutions.refresh();
        symptoms.refresh();
      },
      showMessage: (text) => { message.textContent = text; },
    };
  }

  /**
   * Lecture de l'écran (images de symptômes) : écran du GAB / TPE dont le texte
   * sert à reconnaître la panne sur la photo d'un technicien, ou photo du matériel.
   * Claude la remplit après l'enregistrement ; l'admin peut la corriger ou la relancer.
   */
  function createScreenReading(image, onReread) {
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
    let shown = image;
    const readText = () => (kind.value === "screen" ? screenText.value.trim() : "");
    const isChanged = () => kind.value !== (shown.image_kind ?? "")
      || readText() !== (shown.image_kind === "screen" ? (shown.screen_text ?? "").trim() : "");

    function show(current) {
      shown = current;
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
        textField.hidden = kind.value !== "screen";
      });
    }
    reread.addEventListener("click", async () => {
      reread.disabled = true;
      note.textContent = "Claude regarde l'image…";
      try {
        const updated = await imageApi.readScreen(image.image_id);
        show(updated);
        onReread();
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
      isChanged,
      getValue: () => (isChanged()
        ? { reading_edited: true, image_kind: kind.value || null, screen_text: readText() || null }
        : {}),
    };
  }

  const imageTitle = (image) => `Image n° ${image.image_id}`;

  /** Place une fiche dans la liste, de la plus récente à la plus ancienne (même ordre que le serveur). */
  function insertSavedCard(card) {
    const next = [...savedCards.values()].find((other) => other.image.image_id < card.image.image_id);
    savedList.insertBefore(card.element, next?.element ?? emptyMessage);
    savedCards.set(card.image.image_id, card);
    const sorted = [...savedCards].sort(([first], [second]) => second - first);
    savedCards.clear();
    for (const [imageId, savedCard] of sorted) savedCards.set(imageId, savedCard);
    refreshEmptyMessage();
  }

  function refreshEmptyMessage() {
    emptyMessage.hidden = [...savedCards.values()].some((card) => !card.element.hidden);
    emptyMessage.textContent = savedCards.size ? "Aucune image ne correspond." : "Aucune image pour l'instant.";
  }

  /** La recherche masque des fiches, sans les recréer : les saisies en cours sont gardées. */
  function applySearch() {
    const query = searchInput.value.trim().toLocaleLowerCase();
    for (const { image, element } of savedCards.values()) {
      element.hidden = Boolean(query) && ![
        image.caption ?? "", ...image.solutions.map((target) => target.label), ...image.symptoms.map((target) => target.label),
      ].join(" ").toLocaleLowerCase().includes(query);
    }
    refreshEmptyMessage();
  }

  async function load() {
    showSectionStatus(statusLine, "Chargement des images…");
    try {
      const [images, currentTargets] = await Promise.all([imageApi.list(), imageApi.targets()]);
      targets = currentTargets;
      const previousCards = new Map(savedCards);
      savedCards.clear();
      for (const image of [...images].sort((first, second) => second.image_id - first.image_id)) {
        if (newCards.has(image.image_id)) continue; // encore dans la zone « à compléter »
        const previous = previousCards.get(image.image_id);
        savedCards.set(image.image_id, previous?.isChanged() ? previous : createImageCard(image, { title: imageTitle(image) }));
      }
      savedList.replaceChildren(...[...savedCards.values()].map((card) => card.element), emptyMessage);
      for (const card of [...savedCards.values(), ...newCards.values()]) card.refreshTargets();
      applySearch();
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
        // Même fichier déjà envoyé : le serveur renvoie l'image existante. On montre sa fiche,
        // sans en ouvrir une vide qui effacerait ses rattachements.
        const known = savedCards.get(uploaded.image_id) ?? newCards.get(uploaded.image_id);
        if (known) {
          known.element.hidden = false;
          refreshEmptyMessage();
          known.element.scrollIntoView({ block: "center" });
          showSectionStatus(statusLine, `Cette image existe déjà : c'est l'image n° ${uploaded.image_id}.`);
          continue;
        }
        const image = (await imageApi.list()).find((candidate) => candidate.image_id === uploaded.image_id)
          ?? { ...uploaded, solutions: [], symptoms: [] };
        const card = createImageCard(image, {
          title: `${imageTitle(image)} - nouvelle : donnez son texte, sa solution et ses symptômes`,
          previewUrl: edited.previewUrl,
          isNew: true,
        });
        newCards.set(image.image_id, card);
        newList.append(card.element);
        card.element.querySelector("textarea").focus();
        showSectionStatus(statusLine, "Image envoyée : complétez sa fiche puis « Enregistrer ».");
      } catch (error) {
        showSectionStatus(statusLine, error.message || "L'image n'a pas pu être envoyée.", { isError: true });
      }
    }
  });
  searchInput.addEventListener("input", applySearch);

  return { load };
}

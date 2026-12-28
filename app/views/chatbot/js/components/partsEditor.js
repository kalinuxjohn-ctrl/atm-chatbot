/**
 * « Composant en cause » (formulaire « Proposer une solution ») :
 * pour chaque composant en faute, son nom, son emplacement dans l'appareil et
 * des photos de cet emplacement (prises puis retouchées : entourer, flécher,
 * écrire). Le chatbot les montre quand il donne la procédure.
 *
 * getParts() rend [{ name, location, image_ids }]. Tout est facultatif :
 * un composant entièrement vide est ignoré.
 */

import { createElement } from "../utils/dom.js";
import { createIcon } from "./icons.js";
import { confirmDeletion } from "./deletionDialog.js";
import { createImagePicker } from "./imagePicker.js";

const MAX_PARTS = 10;

/**
 * @param {{ getTechnicianId: () => number }} options
 */
export function createPartsEditor({ getTechnicianId }) {
  const root = createElement("div", "parts-editor");
  const list = createElement("div", "parts-editor-list");
  const addButton = createElement("button", "button parts-editor-add");
  addButton.type = "button";
  addButton.append(createIcon("plus"), createElement("span", "", "Ajouter un composant"));
  root.append(list, addButton);

  /** @type {Array<{ row: HTMLElement, name: HTMLInputElement, location: HTMLTextAreaElement, picker: ReturnType<typeof createImagePicker> }>} */
  let rows = [];

  function refresh() {
    rows.forEach((entry, index) => {
      entry.row.querySelector("legend").textContent = `Composant ${index + 1}`;
    });
    addButton.hidden = rows.length >= MAX_PARTS;
  }

  function addRow() {
    if (rows.length >= MAX_PARTS) return;
    const row = createElement("fieldset", "parts-editor-row");
    row.append(createElement("legend"));
    const remove = createElement("button", "parts-editor-remove");
    remove.type = "button";
    remove.append(createIcon("trash"), createElement("span", "", "Retirer ce composant"));

    const nameLabel = createElement("label", "field");
    nameLabel.append(createElement("span", "", "Composant (facultatif)"));
    const name = createElement("input");
    name.maxLength = 200;
    name.placeholder = "Ex. support des feuillets";
    nameLabel.append(name);

    const locationLabel = createElement("label", "field");
    locationLabel.append(createElement("span", "", "Où il se trouve dans l’appareil (facultatif)"));
    const location = createElement("textarea");
    location.rows = 2;
    location.maxLength = 500;
    location.placeholder = "Ex. module distributeur, derrière le capot gauche, sous les rouleaux";
    locationLabel.append(location);

    const picker = createImagePicker({ getTechnicianId, label: "Photos de l’emplacement" });
    // Nom et emplacement côte à côte, puis les photos ; « Retirer » en bas à droite, comme un pied de carte.
    const fields = createElement("div", "parts-editor-fields");
    fields.append(nameLabel, locationLabel);
    const footer = createElement("div", "parts-editor-footer");
    footer.append(remove);
    row.append(fields, picker.element, footer);
    const entry = { row, name, location, picker };
    remove.addEventListener("click", async () => {
      if (!(await confirmDeletion({ title: "Retirer ce composant ?", message: "Ce que vous y avez saisi sera perdu." }))) return;
      rows = rows.filter((candidate) => candidate !== entry);
      row.remove();
      refresh();
    });
    rows.push(entry);
    list.append(row);
    refresh();
    name.focus();
  }

  addButton.addEventListener("click", addRow);
  refresh();

  return {
    element: root,
    isBusy: () => rows.some((entry) => entry.picker.isBusy()),
    /** Rien d'obligatoire dans un composant : aucune erreur possible (gardé pour l'appelant). */
    validate: () => null,
    getParts: () => rows
      .map((entry) => ({
        name: entry.name.value.trim() || null,
        location: entry.location.value.trim() || null,
        image_ids: entry.picker.getImageIds(),
      }))
      .filter((part) => part.name || part.location || part.image_ids.length),
    setDisabled(isDisabled) {
      addButton.disabled = isDisabled;
      rows.forEach((entry) => entry.picker.setDisabled(isDisabled));
    },
    reset() {
      rows = [];
      list.replaceChildren();
      refresh();
    },
  };
}

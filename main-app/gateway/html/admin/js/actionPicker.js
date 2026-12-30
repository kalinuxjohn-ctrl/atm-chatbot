/**
 * Choix d'une action du catalogue : une zone de recherche bien visible, et les
 * actions trouvées juste dessous. Premier choix : créer une nouvelle action.
 */

import { createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { searchRank } from "./searchRanking.js";

let pickerCount = 0;

export function createActionPicker() {
  const groupName = `action-picker-${pickerCount += 1}`;
  const root = createElementWithText("div", "action-picker");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "Rattacher à une action du catalogue");
  const title = createElementWithText("p", "action-picker-title", "Rattacher à une action du catalogue");
  const searchField = createElementWithText("label", "action-picker-search");
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = "Rechercher une action, ex. lecteur, courroie, redémarrer…";
  search.setAttribute("aria-label", "Rechercher une action du catalogue");
  searchField.append(createIcon("search"), search);
  const count = createElementWithText("small", "action-picker-count");
  count.setAttribute("role", "status");
  const list = createElementWithText("ul", "action-picker-list");
  root.append(title, searchField, count, list);

  let actions = [];
  let value = "";

  function createChoice(actionId, label, iconName) {
    const item = createElementWithText("li");
    const choice = createElementWithText("label", "action-picker-choice");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = groupName;
    radio.checked = value === actionId;
    radio.addEventListener("change", () => {
      value = actionId;
      render();
      list.querySelector("input:checked")?.focus();
    });
    choice.append(radio, createIcon(iconName), createElementWithText("span", "", label));
    item.append(choice);
    return item;
  }

  /** Le choix fait reste visible en tête, même s'il ne correspond pas à la recherche. */
  function render() {
    const found = actions
      .map((action) => ({ action, rank: searchRank(search.value, { title: action.canonical_text }) }))
      .filter(({ rank }) => rank !== null)
      .sort((first, second) => first.rank - second.rank)
      .map(({ action }) => action);
    const chosen = actions.find((action) => String(action.action_id) === value);
    const shown = chosen ? [chosen, ...found.filter((action) => action !== chosen)] : found;
    list.replaceChildren(
      createChoice("", "Créer une nouvelle action (automatique)", "plus"),
      ...shown.map((action) => createChoice(String(action.action_id), action.canonical_text, "wrench")),
    );
    count.textContent = search.value.trim()
      ? found.length ? `${found.length} action${found.length > 1 ? "s" : ""} trouvée${found.length > 1 ? "s" : ""}` : "Aucune action trouvée : une nouvelle sera créée."
      : `${actions.length} action${actions.length > 1 ? "s" : ""} au catalogue`;
  }

  search.addEventListener("input", (event) => {
    event.stopPropagation(); // chercher n'est pas modifier la fiche
    render();
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault(); // Entrée n'envoie pas le formulaire
  });

  return {
    element: root,
    getValue: () => value,
    setValue(actionId) {
      const wanted = actionId ? String(actionId) : "";
      value = actions.some((action) => String(action.action_id) === wanted) ? wanted : "";
      render();
    },
    setActions(availableActions) {
      actions = availableActions;
      if (!actions.some((action) => String(action.action_id) === value)) value = "";
      render();
    },
  };
}

/**
 * Menus déroulants de suggestions, affichés dans la zone de saisie.
 * Les deux menus ont le même comportement : leurs entrées ET leurs réponses
 * viennent du backend, qui les lit en base SANS IA (ni LLM, ni embedding).
 *
 *   [ Problèmes usuels       ▾ ]  GET /api/usual_problem?device_type=...
 *   [ Codes d'erreur        ▾ ]  GET /api/error_code?device_type=...
 *
 * Sur téléphone, les codes ouvrent un dialogue modal central. Les autres
 * menus ouvrent un panneau au-dessus de la saisie. Chaque menu a une barre
 * de recherche (un code tapé est cherché par son début : « 2 » -> 20 à 29).
 * Flèches pour se déplacer, Entrée pour choisir, Échap pour fermer.
 *
 * Pour en ajouter : remplir les tables usual_problem / error_code (colonnes
 * device_type et reply), voir la migration 0011.
 */

import { createElement } from "../utils/dom.js";
import { createIcon } from "./icons.js";

/** Texte comparable : minuscules, sans accents (« ecran » trouve « Écran »). */
function normalizeSearchText(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr").trim();
}

/**
 * Crée les deux menus : problèmes usuels, puis codes d'erreur.
 * À chaque ouverture, `onOpen` est appelé : la page redemande la liste au
 * serveur et la donne à `setLists`, sans attendre pour montrer l'ancienne.
 * @param {{
 *   onPickUsualProblem?: (usualProblem: object) => void,
 *   onPickErrorCode?: (errorCode: object) => void,
 *   onOpen?: () => void,
 * }} options
 * @returns {{ element: HTMLDivElement, setLists: (lists: {
 *   usualProblems: import("../services/api/usualProblemApi.js").UsualProblem[],
 *   errorCodes: import("../services/api/errorCodeApi.js").KnownErrorCode[] }) => void }}
 */
export function createSuggestionMenus({ onPickUsualProblem = () => {}, onPickErrorCode = () => {}, onOpen = () => {} }) {
  const element = createElement("div", "suggestion-menus");
  const usualProblemMenu = createMenu({
    title: "Problèmes usuels",
    shortTitle: "Pannes",
    ariaLabel: "Choisir un problème usuel",
    icon: "wrench",
    searchPlaceholder: "Rechercher une panne…",
    onChoose: onPickUsualProblem,
    onOpen,
    className: "usual-problem-menu",
  });
  const errorCodeMenu = createMenu({
    title: "Codes d’erreur",
    shortTitle: "Codes",
    ariaLabel: "Choisir un code d’erreur",
    icon: "alert",
    searchPlaceholder: "Rechercher un code (ex. 28) ou un mot…",
    onChoose: onPickErrorCode,
    onOpen,
    className: "error-code-menu",
  });
  element.append(usualProblemMenu.root, errorCodeMenu.root);
  return {
    element,
    setLists({ usualProblems, errorCodes }) {
      usualProblemMenu.setOptions(usualProblems.map((item) => ({ label: item.label, item })));
      errorCodeMenu.setOptions(errorCodes.map((item) => ({ badge: item.code, label: item.label || item.code, item })));
    },
  };
}

/**
 * Un menu : pastille déclencheur + panneau de choix.
 * @param {{ title: string, shortTitle: string, ariaLabel: string, icon: string,
 *   searchPlaceholder: string, onChoose: (item: object) => void,
 *   onOpen: () => void, className?: string }} config
 */
function createMenu({ title, shortTitle, ariaLabel, icon, searchPlaceholder, onChoose, onOpen, className = "" }) {
  const menuId = `suggestion-menu-${Math.random().toString(36).slice(2, 8)}`;
  const root = createElement("div", `suggestion-dropdown ${className}`.trim());
  const mobileDialog = className === "error-code-menu" ? createElement("dialog", "error-code-dialog") : null;
  if (mobileDialog) mobileDialog.id = `${menuId}-dialog`;

  /* ----- Pastille ----- */
  const trigger = createElement("button", "suggestion-trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", menuId);
  trigger.setAttribute("aria-label", ariaLabel);
  trigger.title = title;
  if (mobileDialog && window.matchMedia("(max-width: 760px)").matches) {
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", mobileDialog.id);
  }
  const triggerIcon = createElement("span", "suggestion-trigger-icon");
  triggerIcon.append(createIcon(icon));
  trigger.append(
    triggerIcon,
    // Libellé complet, ou court sur petit écran (CSS) : jamais tronqué au milieu d'un mot.
    createElement("span", "suggestion-trigger-label suggestion-trigger-label-full", title),
    createElement("span", "suggestion-trigger-label suggestion-trigger-label-short", shortTitle),
    createIcon("chevron-down", "icon suggestion-trigger-chevron"),
  );

  /* ----- Panneau ----- */
  const popover = createElement("div", "suggestion-popover");
  popover.hidden = true;

  const header = createElement("div", "suggestion-popover-header");
  const headerIcon = createElement("span", "suggestion-popover-icon");
  headerIcon.append(createIcon(icon));
  const headerText = createElement("span", "suggestion-popover-title");
  headerText.id = `${menuId}-title`;
  const headerCount = createElement("small");
  headerText.append(createElement("strong", "", title), headerCount);
  header.append(headerIcon, headerText);
  if (mobileDialog) {
    mobileDialog.setAttribute("aria-labelledby", headerText.id);
    const closeButton = createElement("button", "error-code-dialog-close");
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "Fermer les codes d’erreur");
    closeButton.append(createIcon("close"));
    closeButton.addEventListener("click", () => close({ focusTrigger: true }));
    header.append(closeButton);
    root.append(mobileDialog);
    mobileDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      close({ focusTrigger: true });
    });
    mobileDialog.addEventListener("click", (event) => {
      if (event.target === mobileDialog) close({ focusTrigger: true });
    });
  }
  popover.append(header);

  // Barre de recherche, toujours présente.
  const filterLabel = createElement("label", "suggestion-filter");
  const filterInput = createElement("input");
  filterInput.type = "search";
  filterInput.placeholder = searchPlaceholder;
  filterInput.setAttribute("aria-label", `Rechercher : ${title}`);
  filterInput.setAttribute("aria-controls", menuId);
  filterInput.autocomplete = "off";
  filterLabel.append(createIcon("search"), filterInput);
  popover.append(filterLabel);
  const listbox = createElement("ul", "suggestion-list");
  listbox.id = menuId;
  listbox.setAttribute("role", "listbox");
  listbox.setAttribute("aria-label", title);
  listbox.tabIndex = -1;

  let options = [];
  let optionElements = [];

  function createOption({ label, badge }, index) {
    const item = createElement("li", "suggestion-option");
    item.id = `${menuId}-${index}`;
    item.setAttribute("role", "option");
    item.style.setProperty("--index", String(Math.min(index, 10)));
    if (badge) item.append(createElement("span", "suggestion-option-badge", badge));
    item.append(createElement("span", "suggestion-option-label", label));
    item.addEventListener("click", () => choose(index));
    item.addEventListener("pointermove", () => setActive(item));
    return item;
  }

  /** Remplace la liste ; si le menu est ouvert, la recherche et l'entrée choisie sont gardées. */
  function setOptions(newOptions) {
    const signature = (list) => JSON.stringify(list.map(({ label, badge, item }) => [item.id, badge, label]));
    if (signature(newOptions) === signature(options)) {
      options = newOptions;
      return;
    }
    const activeId = options[optionElements.findIndex((item) => item.classList.contains("is-active"))]?.item.id;
    options = newOptions;
    optionElements = options.map(createOption);
    headerCount.textContent = `${options.length} ${options.length > 1 ? "réponses enregistrées" : "réponse enregistrée"}`;
    applyFilter(popover.hidden ? null : options.findIndex(({ item }) => item.id === activeId));
  }

  const emptyMessage = createElement("p", "suggestion-empty", "Aucun résultat");
  emptyMessage.hidden = true;
  popover.append(listbox, emptyMessage);
  root.append(trigger, popover);

  /* ----- Comportement ----- */
  const visibleOptions = () => [...listbox.children];

  function setActive(item) {
    optionElements.forEach((candidate) => candidate.classList.toggle("is-active", candidate === item));
    if (item) {
      listbox.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({ block: "nearest" });
    } else {
      listbox.removeAttribute("aria-activedescendant");
    }
  }

  function moveActive(step) {
    const items = visibleOptions();
    if (items.length === 0) return;
    const current = items.findIndex((item) => item.classList.contains("is-active"));
    setActive(items[(current + step + items.length) % items.length]);
  }

  /** Rang d'une entrée (0 = la plus proche de la recherche), ou null si elle ne correspond pas. */
  function rankOf({ label, badge }, query) {
    if (!query) return 0;
    const code = normalizeSearchText(badge ?? "");
    const text = normalizeSearchText(label);
    if (code === query) return 0;
    if (code.startsWith(query)) return 1;
    if (text.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query))) return 2;
    if (code.includes(query)) return 3;
    return text.includes(query) ? 4 : null;
  }

  /** Montre les entrées trouvées, les plus proches d'abord (à rang égal, l'ordre habituel). */
  function applyFilter(activeIndex = null) {
    const query = normalizeSearchText(filterInput.value);
    const found = options
      .map((option, index) => ({ element: optionElements[index], rank: rankOf(option, query) }))
      .filter(({ rank }) => rank !== null)
      .sort((first, second) => first.rank - second.rank)
      .map(({ element }) => element);
    listbox.replaceChildren(...found);
    emptyMessage.hidden = found.length > 0;
    const kept = optionElements[activeIndex];
    setActive(found.includes(kept) ? kept : found[0] || null);
  }

  function open() {
    if (trigger.disabled || !popover.hidden) return;
    popover.hidden = false;
    onOpen();
    root.classList.add("is-open");
    trigger.setAttribute("aria-expanded", "true");
    if (mobileDialog && window.matchMedia("(max-width: 760px)").matches) {
      mobileDialog.append(popover);
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", `${menuId}-dialog`);
      mobileDialog.showModal();
      if (window.parent !== window) {
        window.parent.postMessage({ type: "atm-chatbot:code-dialog", open: true }, window.location.origin);
      }
    } else {
      trigger.setAttribute("aria-haspopup", "listbox");
      trigger.setAttribute("aria-controls", menuId);
    }
    filterInput.value = "";
    applyFilter();
    filterInput.focus();
    if (!mobileDialog?.open) document.addEventListener("pointerdown", handleOutsidePointer);
  }

  function close({ focusTrigger = false } = {}) {
    if (popover.hidden) return;
    popover.hidden = true;
    if (mobileDialog?.open) {
      mobileDialog.close();
      root.append(popover);
      if (window.parent !== window) {
        window.parent.postMessage({ type: "atm-chatbot:code-dialog", open: false }, window.location.origin);
      }
    }
    root.classList.remove("is-open");
    trigger.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", handleOutsidePointer);
    if (focusTrigger) trigger.focus();
  }

  function choose(index) {
    if (trigger.disabled) return;
    close({ focusTrigger: true });
    onChoose(options[index].item);
  }

  function handleOutsidePointer(event) {
    if (!root.contains(event.target)) close();
  }

  function handleKeys(event) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" || (event.key === " " && event.currentTarget === listbox)) {
      event.preventDefault();
      const active = optionElements.find((item) => item.classList.contains("is-active") && item.isConnected);
      if (active) choose(optionElements.indexOf(active));
    } else if (event.key === "Escape") {
      event.preventDefault();
      close({ focusTrigger: true });
    } else if (event.key === "Tab" && !mobileDialog?.open) {
      close();
    }
  }

  trigger.addEventListener("click", () => (popover.hidden ? open() : close()));
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      open();
    }
  });
  listbox.addEventListener("keydown", handleKeys);
  filterInput.addEventListener("keydown", handleKeys);
  filterInput.addEventListener("input", () => applyFilter());

  return { root, setOptions };
}

/**
 * Commandes « / » de la zone de saisie (ex. /rapport).
 *
 * Dès que le texte commence par « / », un menu propose les commandes qui
 * correspondent. Flèches haut/bas pour choisir, Entrée ou Tab pour compléter,
 * Échap pour fermer. Une commande complète envoyée (Entrée) n'est PAS transmise
 * à l'ATM-Chatbot : `onRun` l'exécute dans la page (voir atm-chatbot.js).
 */

import { createElement } from "../utils/dom.js";
import { createIcon } from "./icons.js";

/** « /rapport », « /Rapport  », « /raport » -> "rapport" ; sinon null. */
export function parseSlashCommand(text, commands) {
  const match = /^\/([a-zA-Zéè]+)\s*$/.exec(text.trim());
  if (!match) return null;
  const typed = match[1].toLowerCase();
  const command = commands.find((item) => item.name === typed || (item.aliases ?? []).includes(typed));
  return command ? command.name : null;
}

export function createSlashCommands({ input, container, commands, onRun }) {
  const menu = createElement("div", "slash-command-menu");
  menu.id = "slash-command-menu";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "Commandes");
  menu.hidden = true;
  container.append(menu);
  input.setAttribute("aria-controls", menu.id);

  let matches = [];
  let activeIndex = 0;

  function close() {
    menu.hidden = true;
    matches = [];
    input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-expanded", "false");
  }

  function render() {
    menu.replaceChildren();
    matches.forEach((command, index) => {
      const option = createElement("button", "slash-command-option");
      option.type = "button";
      option.id = `slash-command-${command.name}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(index === activeIndex));
      option.tabIndex = -1;
      const text = createElement("span", "slash-command-text");
      text.append(createElement("strong", "", `/${command.name}`), createElement("span", "", command.description));
      option.append(createIcon(command.icon ?? "sparkle"), text);
      // mousedown : la zone de saisie garde le focus.
      option.addEventListener("mousedown", (event) => {
        event.preventDefault();
        choose(command);
      });
      menu.append(option);
    });
    input.setAttribute("aria-activedescendant", `slash-command-${matches[activeIndex].name}`);
  }

  function update() {
    const text = input.value;
    const typed = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase();
    if (typed === undefined) {
      close();
      return;
    }
    matches = commands.filter((command) =>
      [command.name, ...(command.aliases ?? [])].some((name) => name.startsWith(typed)));
    if (matches.length === 0) {
      close();
      return;
    }
    activeIndex = Math.min(activeIndex, matches.length - 1);
    menu.hidden = false;
    input.setAttribute("aria-expanded", "true");
    render();
  }

  /** Complète la commande ; si elle était déjà complète, l'exécute. */
  function choose(command) {
    const complete = parseSlashCommand(input.value, commands) === command.name;
    close();
    if (complete) {
      onRun(command.name);
      return;
    }
    input.value = `/${command.name}`;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    close();
    input.focus();
  }

  input.addEventListener("input", update);
  input.addEventListener("blur", () => setTimeout(close, 120));
  // Capture : passe avant le raccourci Entrée = envoyer de la page.
  input.addEventListener("keydown", (event) => {
    if (menu.hidden || matches.length === 0 || event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      activeIndex = (activeIndex + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
      render();
    } else if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      choose(matches[activeIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }, { capture: true });

  return { close };
}

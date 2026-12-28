/**
 * Bouton « œil » pour afficher ou masquer un mot de passe pendant la saisie.
 * Styles : .password-input et .password-toggle (shared/css/base.css).
 *
 *   const { wrapper, hidePassword } = addPasswordVisibilityToggle(input);
 *   entoure le champ et ajoute le bouton (balisage .password-input + [data-password-toggle]
 *   réutilisé s'il existe déjà). hidePassword() remasque, ex. avant l'envoi du formulaire.
 */

import { createIcon } from "/shared/js/icons.js";

function setPasswordVisible(passwordInput, toggleButton, visible) {
  passwordInput.type = visible ? "text" : "password";
  toggleButton.setAttribute("aria-pressed", String(visible));
  toggleButton.setAttribute("aria-label", visible ? "Masquer le mot de passe" : "Afficher le mot de passe");
  toggleButton.title = toggleButton.getAttribute("aria-label");
}

/** @returns {{ wrapper: HTMLElement, hidePassword: () => void }} wrapper : à insérer à la place d'un champ pas encore dans la page */
export function addPasswordVisibilityToggle(passwordInput) {
  let wrapper = passwordInput.parentElement;
  let toggleButton = wrapper?.classList.contains("password-input") ? wrapper.querySelector("[data-password-toggle]") : null;
  if (!toggleButton) {
    wrapper = document.createElement("div");
    wrapper.className = "password-input";
    passwordInput.replaceWith(wrapper);
    toggleButton = document.createElement("button");
    toggleButton.type = "button";
    toggleButton.className = "password-toggle";
    toggleButton.dataset.passwordToggle = "";
    toggleButton.append(createIcon("eye"));
    wrapper.append(passwordInput, toggleButton);
  }
  if (passwordInput.id) toggleButton.setAttribute("aria-controls", passwordInput.id);
  setPasswordVisible(passwordInput, toggleButton, false);
  toggleButton.addEventListener("click", () => {
    setPasswordVisible(passwordInput, toggleButton, passwordInput.type === "password");
    passwordInput.focus();
  });
  return { wrapper, hidePassword: () => setPasswordVisible(passwordInput, toggleButton, false) };
}

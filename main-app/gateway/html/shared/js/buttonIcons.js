/**
 * Une icône pour chaque bouton de l'application.
 *
 * Les boutons écrits avec une icône (data-icon, svg) sont laissés tels quels.
 * Pour les autres (.button), l'icône est choisie d'après le texte du bouton :
 * « Annuler » → croix, « Supprimer » → corbeille, « Enregistrer » → coche…
 * Un MutationObserver traite aussi les boutons ajoutés plus tard et ceux dont
 * le texte change (« Enregistrement… » puis retour au texte d'origine).
 *
 * L'icône est un <svg class="icon button-auto-icon"> placé avant le texte.
 */

import { createIcon } from "./icons.js";

// L'ordre compte : la première règle qui correspond au texte l'emporte.
const RULES = [
  [/^(annuler|fermer|quitter)/i, "close"],
  [/supprim|retirer|effacer/i, "trash"],
  [/désactiv|rejet/i, "rejected"],
  [/approuv|réactiv|activer/i, "approved"],
  [/mot de passe|clé/i, "key"],
  [/modifier|renommer|éditer/i, "edit"],
  [/réessayer|relire|recharger|actualiser|synchronis|relancer/i, "refresh"],
  [/transférer/i, "forward"],
  [/envoyer|transmettre/i, "send"],
  [/^retour/i, "arrowLeft"],
  [/import/i, "upload"],
  [/^ajouter.*(photo|image)/i, "imagePlus"],
  [/photo|image/i, "image"],
  [/imprimer/i, "printer"],
  [/télécharg|exporter/i, "download"],
  [/recherch|filtrer/i, "search"],
  [/voir|ouvrir|afficher|détails/i, "eye"],
  [/compte|utilisateur/i, "userPlus"],
  [/^(ajouter|créer|nouvel|nouveau)/i, "plus"],
  [/enregistr|sauvegard|valider|confirmer|appliquer|terminer|ok$/i, "check"],
];

const SELECTOR = ".button, .signature-clear";

function iconFor(text) {
  const label = text.replace(/\s+/g, " ").trim();
  if (!label) return null;
  return RULES.find(([pattern]) => pattern.test(label))?.[1] ?? null;
}

function decorate(button) {
  if (!(button instanceof HTMLElement) || !button.matches(SELECTOR)) return;
  const own = button.querySelector("svg:not(.button-auto-icon), [data-icon]");
  const auto = button.querySelector(":scope > .button-auto-icon");
  if (own) {
    auto?.remove();
    return;
  }
  const name = iconFor(button.textContent);
  if (auto?.dataset.iconName === name) return;
  auto?.remove();
  if (!name) return;
  const icon = createIcon(name, "icon button-auto-icon");
  icon.dataset.iconName = name;
  button.prepend(icon);
}

function decorateTree(root) {
  if (!(root instanceof Element)) return;
  if (root.matches(SELECTOR)) decorate(root);
  root.querySelectorAll(SELECTOR).forEach(decorate);
}

let started = false;

/** Ajoute les icônes maintenant, puis à chaque bouton ajouté ou modifié. */
export function startButtonIcons(root = document.body) {
  if (started || !root) return;
  started = true;
  decorateTree(root);
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
      const button = target?.closest(SELECTOR);
      if (button) decorate(button);
      mutation.addedNodes.forEach((node) => decorateTree(node));
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
}

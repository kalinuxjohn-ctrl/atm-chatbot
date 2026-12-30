/**
 * Icônes des choix GAB / TPE dans un menu déroulant <select>, menu ouvert et fermé.
 * Couleurs selon le thème : voir « Menus déroulants » dans base.css.
 * Un navigateur qui ne sait pas dessiner ces menus affiche le menu ordinaire.
 */

import { createIcon } from "./icons.js";

const ICON_NAMES = { gab: "atm", tpe: "cardTerminal", shared: "devices" };

export function addDeviceTypeIcons(selectElement) {
  for (const option of selectElement.options) {
    const iconName = ICON_NAMES[option.value];
    if (iconName && !option.querySelector("svg")) option.prepend(createIcon(iconName, `icon device-type-icon is-${option.value}`));
  }
  if (CSS.supports("appearance", "base-select") && !selectElement.querySelector("selectedcontent")) {
    const closedView = document.createElement("button");
    closedView.append(document.createElement("selectedcontent"));
    selectElement.prepend(closedView);
  }
  return selectElement;
}

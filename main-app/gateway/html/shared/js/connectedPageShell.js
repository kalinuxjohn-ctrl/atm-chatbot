/**
 * Socle de chaque page connectée : navigation adaptée à l'orientation,
 * utilisateur courant, thèmes, déconnexion, et
 * écoute des appels entrants.
 *
 * Utilisation dans une page :
 *   <script src="/shared/js/applySavedTheme.js"></script>       (thème, avant l'affichage)
 *   <header data-page-shell></header>
 *   <script type="module" src="/shared/js/connectedPageShell.js"></script>
 *
 * Une page qui gère elle-même le WebSocket des appels (la page Appels)
 * met data-owns-call-socket="true" sur <body> pour ne pas en ouvrir un second.
 *
 * Si le conteneur auth est arrêté, /api/auth/me répond 503 : la page reste
 * utilisable (chaque conteneur vérifie la session lui-même), seul le nom
 * de l'utilisateur et la déconnexion manquent.
 */

import { ApiRequestError, redirectToLoginPage, requestJson } from "./apiClient.js";
import { createAvatar, createElementWithText } from "./domHelpers.js";
import { createIcon, replaceIconPlaceholders } from "./icons.js";
import { startIncomingCallListener } from "./incomingCallListener.js";
import { createAppSettings } from "./appSettings.js";
import { confirmAction } from "./confirmationDialog.js";
import { startMessageNotifications } from "./messageNotifications.js";
import { startButtonIcons } from "./buttonIcons.js";

// iconImage : icône illustrée de shared/images/icons/<nom>.png (à la place de l'icône au trait).
const NAVIGATION_LINKS = [
  { label: "Accueil", path: "/", iconImage: "accueil" },
  { label: "ATM-Chatbot", path: "/atm-chatbot/", iconImage: "atm-chatbot", submenu: true },
  { label: "Rapports", path: "/atm-chatbot/rapports/", iconImage: "rapports" },
  { label: "Carte", path: "/map/", iconImage: "carte" },
  { label: "Messagerie", path: "/messaging/", iconImage: "messagerie" },
  { label: "Appels", path: "/calls/", iconImage: "appels" },
];
// Administrateur : dans « Administration ». Technicien : à la fin de « Fonctionnalités ».
const SETTINGS_LINK = { label: "Paramètres", path: "#app-settings", iconImage: "parametres" };
// Visible seulement pour le rôle admin : comptes + validation et réponses de l’ATM-Chatbot.
const ADMINISTRATION_SECTIONS = [
  { name: "comptes", label: "Comptes", iconImage: "comptes" },
  { name: "propositions", label: "Propositions", iconImage: "propositions", pending: true },
  { name: "interventions", label: "Ajouts d’intervention", iconImage: "interventions", pending: true },
  { name: "actions", label: "Catalogue d’actions", iconImage: "catalogue" },
  { name: "images-diagnostic", label: "Images du diagnostic", iconImage: "images-diagnostic.svg" },
  { name: "modeles-equipement", label: "Modèles d’équipement", iconImage: "modeles" },
  { name: "acces-claude", label: "Accès à Claude", iconImage: "claude.svg" },
  { name: "codes-erreur", label: "Codes d’erreur", iconImage: "codes-erreur" },
  { name: "pannes-frequentes", label: "Problèmes usuels", iconImage: "problemes-usuels" },
];
const THEME_STORAGE_KEY = "main-app-theme"; // même clé que applySavedTheme.js
// Téléphone (portrait ou paysage bas) : navigation dans un menu ouvert par un bouton (base.css, « Menu téléphone »).
const PHONE_LAYOUT_QUERY = "(max-width: 720px) and (orientation: portrait), (max-height: 600px) and (orientation: landscape)";
const SIDEBAR_STORAGE_KEY = "main-app-sidebar";

function readSidebarMode() {
  try {
    const savedMode = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (savedMode === "expanded" || savedMode === "collapsed") return savedMode;
  } catch (error) {
    console.warn("Préférence du menu indisponible.", error.name);
  }
  return window.matchMedia("(max-width: 1100px)").matches ? "collapsed" : "expanded";
}

document.body.dataset.sidebarMode = readSidebarMode();
function createNavigationSection(label) {
  const section = createElementWithText("div", "app-navigation-section");
  section.setAttribute("role", "group");
  section.setAttribute("aria-label", label);
  const title = createElementWithText("p", "app-sidebar-section-title", label);
  title.dataset.titleTone = label === "Administration" ? "administration" : "features"; // couleur du titre (base.css)
  section.append(title);
  return section;
}

function createAdministrationSection() {
  const group = createNavigationSection("Administration");
  for (const section of ADMINISTRATION_SECTIONS) {
    const link = createNavigationLink({
      label: section.label, path: `/admin/#${section.name}`, iconImage: section.iconImage,
    });
    link.dataset.sectionLink = section.name;
    const counter = createElementWithText("span", "app-administration-counter");
    counter.dataset.sectionCounter = section.name;
    counter.hidden = true;
    if (section.pending) counter.classList.add("is-pending");
    link.append(counter);
    group.append(link);
  }
  group.append(createNavigationLink(SETTINGS_LINK));
  return group;
}

async function loadCurrentUser() {
  try {
    const { user } = await requestJson("/api/auth/me");
    return user;
  } catch (error) {
    if (error instanceof ApiRequestError && error.httpStatus === 401) {
      redirectToLoginPage();
      return new Promise(() => {}); // la page est en train de changer
    }
    return null; // auth indisponible : on continue sans le nom
  }
}

function describeRole(role) {
  return { technician: "Technicien", admin: "Administrateur" }[role] ?? role;
}

function isCurrentPage(path) {
  if (path.includes("#")) {
    const [pathname, hash] = path.split("#");
    const currentHash = window.location.hash.slice(1)
      || (pathname === "/admin/" ? "propositions" : "");
    return window.location.pathname === pathname && currentHash === hash;
  }
  if (path === "/") {
    return window.location.pathname === "/";
  }
  return window.location.pathname.startsWith(path.replace(/[^/]+\.html$/, ""))
    && window.location.hash !== "#new-conversation";
}

// Thème « Ardoise » : icônes au trait (lucide, icons.js),
// à la place des icônes illustrées. Les deux sont dans la page ; base.css n'en montre qu'une selon le thème.
const LINE_ICON_BY_PICTURE = {
  accueil: "home",
  "atm-chatbot": "atmChatbot",
  "images-diagnostic": "image",
  rapports: "clipboardList",
  carte: "map",
  messagerie: "message",
  appels: "phone",
  parametres: "settings",
  comptes: "users",
  propositions: "lightbulb",
  interventions: "wrench",
  catalogue: "listOrdered",
  modeles: "package",
  "codes-erreur": "errorCode",
  "problemes-usuels": "alert",
  "nouvelle-conversation": "plus",
  conversations: "history",
  deconnexion: "logout",
  reduire: "collapseSidebar",
  claude: "claude",
};

/**
 * Icône illustrée de shared/images/icons/ (PNG par défaut, ou nom avec extension), suivie de son
 * équivalent au trait (thème Ardoise) : décoratives, le libellé du lien suffit aux lecteurs d'écran.
 * Retourne un fragment à passer à append().
 */
function createPictureIcon(name, extraClass = "") {
  const picture = document.createElement("img");
  const baseName = name.replace(/\.[a-z]+$/, "");
  picture.className = `icon icon-picture icon-picture-${baseName} ${extraClass}`.trim();
  picture.src = `/shared/images/icons/${name.includes(".") ? name : `${name}.png`}`;
  picture.alt = "";
  // « sync » : l'icône (déjà en cache) est redessinée sans clignoter quand la barre remplace sa copie (restoreSidebar.js).
  picture.decoding = "sync";
  picture.setAttribute("aria-hidden", "true");
  const icons = document.createDocumentFragment();
  icons.append(picture, createIcon(LINE_ICON_BY_PICTURE[baseName] ?? "dot", `icon icon-line ${extraClass}`.trim()));
  return icons;
}

function createNavigationLink({ label, path, iconName, iconImage, iconColor }) {
  const link = createElementWithText("a", "app-navigation-link");
  if (iconColor) link.dataset.iconColor = iconColor; // couleur de l'icône (base.css)
  link.href = path;
  link.title = label; // libellé visible au survol quand le rail n'affiche que les icônes
  link.setAttribute("aria-label", label);
  if (path === "/atm-chatbot/#new-conversation") link.dataset.chatbotAction = "new-conversation";
  if (path === "/atm-chatbot/#conversations") link.dataset.chatbotAction = "conversations";
  if (path === "#app-settings") {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      appSettings.open();
    });
    link.setAttribute("aria-haspopup", "dialog");
  } else if (isCurrentPage(path)) {
    link.setAttribute("aria-current", "page");
  }
  link.append(iconImage ? createPictureIcon(iconImage) : createIcon(iconName),
    createElementWithText("span", "app-navigation-link-label", label));
  return link;
}

function createChatbotMenu() {
  const menu = createElementWithText("details", "app-chatbot-menu");
  menu.open = document.body.dataset.sidebarMode === "expanded"
    && !window.matchMedia("(max-width: 720px), (max-height: 600px) and (orientation: landscape)").matches
    && window.location.pathname.startsWith("/atm-chatbot/")
    && !window.location.pathname.startsWith("/atm-chatbot/rapports/");
  const summary = createElementWithText("summary", "app-navigation-link");
  summary.title = "ATM-Chatbot";
  summary.setAttribute("aria-label", "ATM-Chatbot");
  summary.append(createPictureIcon("atm-chatbot"), createElementWithText("span", "app-navigation-link-label", "ATM-Chatbot"),
    createIcon("chevronRight", "icon app-chatbot-chevron"));
  const subnavigation = createElementWithText("div", "app-chatbot-subnavigation");
  for (const item of [
    { label: "Nouvelle conversation", path: "/atm-chatbot/#new-conversation", iconImage: "nouvelle-conversation.svg" },
    { label: "Voir les conversations", path: "/atm-chatbot/#conversations", iconImage: "conversations.svg" },
  ]) {
    const link = createNavigationLink(item);
    link.className = "app-chatbot-action";
    subnavigation.append(link);
  }
  summary.addEventListener("click", (event) => {
    // Rail rétracté (ordinateur) : sous-menu en bulle. Téléphone : il se déplie dans le menu.
    const compact = document.body.dataset.sidebarMode === "collapsed" && !window.matchMedia(PHONE_LAYOUT_QUERY).matches;
    if (!compact || typeof subnavigation.showPopover !== "function") return;
    event.preventDefault();
    if (subnavigation.matches(":popover-open")) {
      subnavigation.hidePopover();
      return;
    }
    menu.open = true;
    subnavigation.setAttribute("popover", "auto");
    const bounds = summary.getBoundingClientRect();
    const width = Math.min(230, window.innerWidth - 16);
    const left = Math.min(bounds.right + 12, window.innerWidth - width - 8);
    const top = Math.max(8, Math.min(bounds.top, window.innerHeight - 140));
    subnavigation.style.setProperty("--chatbot-menu-left", `${Math.max(8, left)}px`);
    subnavigation.style.setProperty("--chatbot-menu-top", `${top}px`);
    subnavigation.showPopover();
    const controller = new AbortController();
    const close = () => subnavigation.hidePopover();
    window.addEventListener("resize", close, { signal: controller.signal, once: true });
    subnavigation.addEventListener("toggle", (toggleEvent) => {
      if (toggleEvent.newState !== "closed") return;
      controller.abort();
      menu.open = false;
      subnavigation.removeAttribute("popover");
    }, { signal: controller.signal });
  });
  subnavigation.addEventListener("click", (event) => {
    if (event.target.closest("a") && subnavigation.matches(":popover-open")) subnavigation.hidePopover();
  });
  menu.append(summary, subnavigation);
  return menu;
}

// --- Thème clair / sombre ------------------------------------------------------

// Rôle mémorisé pour applySavedTheme.js (même clé) : sans choix enregistré, un administrateur a le thème
// « Ardoise » par défaut, un technicien le thème du système. Le rôle sert aussi au CSS
// (<html data-user-role>, barre latérale plus large pour l'administration).
const USER_ROLE_STORAGE_KEY = "main-app-user-role";

function readStoredTheme() {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function rememberUserRole(role) {
  document.documentElement.dataset.userRole = role;
  try {
    window.localStorage.setItem(USER_ROLE_STORAGE_KEY, role);
  } catch (error) {
    console.warn("Rôle non mémorisé pour le thème par défaut.", error.name);
  }
  if (["dark", "light", "gab", "ardoise", "sauge", "verre"].includes(readStoredTheme())) return; // choix explicite
  const systemPrefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = role === "admin" ? "ardoise" : systemPrefersDark ? "dark" : "light";
}

function forgetUserRole() {
  try {
    window.localStorage.removeItem(USER_ROLE_STORAGE_KEY);
    window.localStorage.removeItem(SHELL_USER_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_SNAPSHOT_STORAGE_KEY);
  } catch {
    // Stockage refusé : rien à effacer.
  }
}

/*
 * Nom et rôle du dernier utilisateur, pour dessiner la barre latérale telle qu'elle sera
 * dès le premier affichage : sans cela, elle apparaissait vide (« Bienvenue », sans la
 * rubrique Administration) puis sautait à l'arrivée de /api/auth/me. Affichage seulement :
 * les droits viennent toujours du serveur, et la barre est redessinée avec sa réponse.
 */
const SHELL_USER_STORAGE_KEY = "main-app-shell-user";
// Copie de la barre latérale, remise en place dès le premier affichage de la page suivante (restoreSidebar.js).
const SIDEBAR_SNAPSHOT_STORAGE_KEY = "main-app-sidebar-snapshot";

function readShellUser() {
  try {
    const user = JSON.parse(window.localStorage.getItem(SHELL_USER_STORAGE_KEY));
    return user && typeof user.role === "string" ? user : null;
  } catch {
    return null;
  }
}

function rememberShellUser(user) {
  try {
    window.localStorage.setItem(SHELL_USER_STORAGE_KEY, JSON.stringify({
      username: user.username, fullName: user.fullName, role: user.role,
    }));
  } catch {
    // Stockage refusé : la barre sera simplement redessinée à l'arrivée de l'utilisateur.
  }
}

export function applyAppTheme(theme) {
  if (!["dark", "light", "gab", "ardoise"].includes(theme)) return;
  document.documentElement.dataset.theme = theme;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch (error) {
    console.warn("Préférence du thème non enregistrée.", error.name);
  }
}

const appSettings = createAppSettings({ applyTheme: applyAppTheme });

export function openAppSettings(options) {
  appSettings.open(options);
}

function createSidebarToggleButton() {
  const toggleButton = createElementWithText("button", "icon-button app-sidebar-toggle app-sidebar-footer-button");
  toggleButton.type = "button";
  toggleButton.setAttribute("aria-controls", "main-app-navigation");
  const toggleIcon = createPictureIcon("reduire", "app-sidebar-toggle-icon");
  const toggleLabel = createElementWithText("span", "button-label");
  toggleButton.append(toggleIcon, toggleLabel);
  const refreshButton = () => {
    const expanded = document.body.dataset.sidebarMode === "expanded";
    toggleButton.setAttribute("aria-label", expanded ? "Rétracter la barre latérale" : "Déployer la barre latérale");
    toggleButton.setAttribute("aria-expanded", String(expanded));
    toggleButton.title = toggleButton.getAttribute("aria-label");
    toggleLabel.textContent = expanded ? "Réduire le menu" : "Déployer le menu";
  };
  toggleButton.addEventListener("click", () => {
    const mode = document.body.dataset.sidebarMode === "expanded" ? "collapsed" : "expanded";
    for (const menu of document.querySelectorAll(".app-chatbot-menu")) {
      const panel = menu.querySelector(".app-chatbot-subnavigation");
      if (panel?.matches(":popover-open")) panel.hidePopover();
      menu.open = false;
    }
    document.body.dataset.sidebarMode = mode;
    document.documentElement.classList.toggle("loading-sidebar-collapsed", mode === "collapsed"); // écran de chargement (appLoader.js)
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, mode);
    } catch (error) {
      console.warn("Préférence du menu non enregistrée.", error.name);
    }
    refreshButton();
  });
  refreshButton();
  return toggleButton;
}

// --- Menu téléphone ---------------------------------------------------------------
// Sur téléphone, la navigation est cachée derrière un bouton « menu » de la barre du haut.

function setMobileMenuOpen(open) {
  document.body.classList.toggle("is-mobile-menu-open", open);
  const menuButton = document.querySelector(".app-sidebar-menu-button");
  if (!menuButton) return;
  menuButton.setAttribute("aria-expanded", String(open));
  menuButton.setAttribute("aria-label", open ? "Fermer le menu" : "Ouvrir le menu");
  menuButton.title = menuButton.getAttribute("aria-label");
  menuButton.replaceChildren(createIcon(open ? "close" : "menu"));
}

function createMobileMenuButton() {
  const menuButton = createElementWithText("button", "icon-button app-sidebar-menu-button");
  menuButton.type = "button";
  menuButton.setAttribute("aria-controls", "main-app-navigation");
  menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    setMobileMenuOpen(!document.body.classList.contains("is-mobile-menu-open"));
  });
  // Rendu appelé deux fois : on garde l'état ouvert/fermé courant.
  queueMicrotask(() => setMobileMenuOpen(document.body.classList.contains("is-mobile-menu-open")));
  return menuButton;
}

// Fermeture : choix d'un lien, clic hors du menu, Échap, ou passage en grand écran.
document.addEventListener("click", (event) => {
  if (!document.body.classList.contains("is-mobile-menu-open")) return;
  const navigation = document.getElementById("main-app-navigation");
  const chosenLink = event.target.closest("#main-app-navigation a");
  if (chosenLink || !navigation?.contains(event.target)) setMobileMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !document.body.classList.contains("is-mobile-menu-open")) return;
  setMobileMenuOpen(false);
  document.querySelector(".app-sidebar-menu-button")?.focus();
});
window.matchMedia(PHONE_LAYOUT_QUERY).addEventListener("change", (event) => {
  if (!event.matches) setMobileMenuOpen(false);
});

// --- Rendu ------------------------------------------------------------------------

// Logo de l'application en haut de la barre latérale : affiché seulement par le thème « Ardoise » (base.css),
// qui place alors l'utilisateur connecté en bas, au-dessus de « Réduire le menu ».
function createAppBrand() {
  const appBrand = createElementWithText("a", "app-sidebar-app-brand");
  appBrand.href = "/";
  appBrand.title = "ATM-Chatbot — Maintenance GAB et TPE";
  appBrand.setAttribute("aria-label", "ATM-Chatbot, maintenance GAB et TPE : accueil");
  const logo = createElementWithText("span", "app-sidebar-app-brand-logo");
  logo.append(createIcon("atmChatbot"));
  const text = createElementWithText("span", "app-sidebar-app-brand-text");
  text.append(createElementWithText("strong", "", "ATM-Chatbot"), createElementWithText("span", "", "Maintenance GAB · TPE"));
  appBrand.append(logo, text);
  return appBrand;
}

/**
 * Dessine le rail. Appelé deux fois : tout de suite (isLoadingUser, sans
 * utilisateur) pour que la page ne saute pas, puis quand /api/auth/me répond.
 */
function renderPageShell(headerElement, currentUser, { isLoadingUser = false } = {}) {
  headerElement.className = "app-sidebar";
  document.body.classList.add("has-app-sidebar");

  const brandLink = createElementWithText("a", "app-sidebar-brand");
  const displayName = currentUser?.fullName || currentUser?.username;
  brandLink.href = "/";
  brandLink.setAttribute("aria-label", currentUser
    ? `Accueil de l’application — ${displayName}`
    : "Accueil de l’application");
  if (currentUser) brandLink.title = displayName;
  const brandLogo = currentUser
    ? createAvatar(displayName)
    : createElementWithText("span", "app-sidebar-brand-logo");
  if (!currentUser) brandLogo.append(createIcon("wrench"));
  const brandText = createElementWithText("span", "app-sidebar-brand-text");
  brandText.append(createElementWithText("strong", "", currentUser ? displayName : "Bienvenue"));
  if (currentUser) {
    brandText.append(createElementWithText("span", "app-sidebar-brand-role", describeRole(currentUser.role)));
  }
  brandLink.append(brandLogo, brandText);

  const navigation = createElementWithText("nav", "app-navigation");
  navigation.id = "main-app-navigation";
  navigation.setAttribute("aria-label", "Navigation principale");
  if (currentUser?.role === "admin") {
    navigation.append(createAdministrationSection());
  }
  const appSection = createNavigationSection("Fonctionnalités");
  for (const item of NAVIGATION_LINKS) {
    appSection.append(item.submenu ? createChatbotMenu() : createNavigationLink(item));
  }
  if (currentUser?.role !== "admin") appSection.append(createNavigationLink(SETTINGS_LINK));
  navigation.append(appSection);

  const footer = createElementWithText("div", "app-sidebar-footer");
  footer.append(createSidebarToggleButton());
  const actions = createElementWithText("div", "app-sidebar-actions");
  if (currentUser) {
    const logoutButton = createElementWithText("button", "icon-button app-sidebar-footer-button app-sidebar-logout");
    logoutButton.type = "button";
    logoutButton.setAttribute("aria-label", "Déconnexion");
    logoutButton.title = "Déconnexion";
    logoutButton.append(createPictureIcon("deconnexion"), createElementWithText("span", "button-label", "Déconnexion"));
    logoutButton.addEventListener("click", async () => {
      const confirmed = await confirmAction({
        title: "Confirmer la déconnexion",
        message: "Voulez-vous vraiment vous déconnecter ?",
        confirmLabel: "Oui, me déconnecter",
        cancelLabel: "Non",
        danger: true,
      });
      if (!confirmed) return;
      try {
        await requestJson("/api/auth/logout", { method: "POST" }).catch((error) => {
          if (error.httpStatus !== 401) throw error; // 401 : session déjà expirée, donc déjà déconnecté
        });
        forgetUserRole();
        window.location.assign("/auth/login.html");
      } catch (error) {
        console.error("La déconnexion a échoué.", error);
        const notice = createElementWithText("p", "app-sidebar-error", "Déconnexion impossible. Vérifiez votre connexion puis réessayez.");
        notice.setAttribute("role", "alert");
        actions.replaceChildren(notice, logoutButton);
      }
    });
    actions.append(logoutButton);
  }
  footer.append(actions);

  const sidebarHeader = createElementWithText("div", "app-sidebar-header");
  sidebarHeader.append(brandLink, createMobileMenuButton());
  // Barre déjà affichée (copie remise par restoreSidebar.js, ou premier dessin) : même défilement.
  const previousScrollTop = headerElement.querySelector(".app-navigation")?.scrollTop ?? 0;
  headerElement.replaceChildren(createAppBrand(), sidebarHeader, navigation, footer);
  navigation.scrollTop = previousScrollTop;
  // final : utilisateur connu (appLoader.js attend ce rendu pour retirer l'écran de chargement).
  window.dispatchEvent(new CustomEvent("main-app:shell-rendered", { detail: { final: !isLoadingUser } }));

  if (!currentUser && !isLoadingUser) {
    const notice = createElementWithText("div", "page-shell-notice", "Service de connexion momentanément indisponible : la page reste utilisable.");
    const pageContent = document.querySelector("main") ?? headerElement.nextElementSibling;
    pageContent?.prepend(notice);
  }
}

/** Promesse de l'utilisateur connecté (null si auth est indisponible), réutilisable par la page. */
export const currentUserPromise = loadCurrentUser();

replaceIconPlaceholders();
// Une icône sur chaque bouton (choisie d'après son texte s'il n'en a pas).
startButtonIcons();
// Page intégrée dans une autre (ex. rapport affiché dans le chat) : ni barre latérale, ni notifications,
// ni écoute des appels (la page qui l'affiche s'en charge déjà).
const isEmbeddedPage = document.documentElement.classList.contains("is-embedded-page");
const pageShellHeader = isEmbeddedPage ? null : document.querySelector("[data-page-shell]");
window.addEventListener("hashchange", () => {
  for (const link of pageShellHeader?.querySelectorAll(".app-navigation a:not([aria-haspopup])") ?? []) {
    if (isCurrentPage(link.getAttribute("href"))) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
});
const cachedShellUser = readShellUser();
if (pageShellHeader) {
  renderPageShell(pageShellHeader, cachedShellUser, { isLoadingUser: true });
}
// Animations de la barre coupées le temps du premier affichage (posées par applySavedTheme.js).
const enableSidebarMotion = () => requestAnimationFrame(() => requestAnimationFrame(() => {
  document.documentElement.classList.remove("sidebar-no-motion");
}));
currentUserPromise.then((currentUser) => {
  if (currentUser?.role) {
    rememberUserRole(currentUser.role);
    rememberShellUser(currentUser);
  }
  const unchanged = currentUser && cachedShellUser
    && ["username", "fullName", "role"].every((key) => (currentUser[key] ?? null) === (cachedShellUser[key] ?? null));
  if (pageShellHeader) {
    if (unchanged) {
      // Même barre que celle déjà affichée : pas de second dessin, seulement le signal à l'écran de chargement.
      window.dispatchEvent(new CustomEvent("main-app:shell-rendered", { detail: { final: true } }));
    } else {
      renderPageShell(pageShellHeader, currentUser);
    }
  } else {
    window.dispatchEvent(new CustomEvent("main-app:shell-rendered", { detail: { final: true } }));
  }
  enableSidebarMotion();
  if (!isEmbeddedPage) startMessageNotifications(currentUser);
  // Utilisateur connu : la barre est gardée en quittant la page, pour la suivante.
  if (pageShellHeader && currentUser) {
    window.addEventListener("pagehide", () => saveSidebarSnapshot(pageShellHeader));
  }
});

/** Copie de la barre telle qu'affichée (sans sous-menu flottant ouvert), pour restoreSidebar.js. */
function saveSidebarSnapshot(headerElement) {
  try {
    window.localStorage.setItem(SIDEBAR_SNAPSHOT_STORAGE_KEY, JSON.stringify({
      html: serializeChildren(headerElement),
      mode: document.body.dataset.sidebarMode,
      scrollTop: headerElement.querySelector(".app-navigation")?.scrollTop ?? 0,
    }));
  } catch {
    // Stockage plein ou refusé : la barre sera simplement dessinée par le module.
  }
}
if (!isEmbeddedPage && document.body.dataset.ownsCallSocket !== "true") {
  startIncomingCallListener();
}

/** HTML des enfants d'un élément (lecture seule, pour la copie de la barre), sans innerHTML. */
function serializeChildren(element) {
  const serializer = new XMLSerializer();
  return [...element.childNodes].map((node) => serializer.serializeToString(node)).join("");
}

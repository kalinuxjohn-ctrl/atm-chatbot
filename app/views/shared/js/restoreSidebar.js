/**
 * Barre latérale affichée DÈS le premier affichage de la page.
 *
 * Chaque onglet est une page à part : sans ce script, la barre restait vide le
 * temps de charger connectedPageShell.js (module, exécuté après la page), puis
 * apparaissait d'un coup à chaque navigation ou rafraîchissement.
 *
 * connectedPageShell.js garde une copie de la barre en quittant la page
 * (clé « main-app-sidebar-snapshot ») ; ce script la remet aussitôt en place,
 * avec le bon lien actif et la même position de défilement. Le module la
 * redessine ensuite à l'identique et y rebranche les boutons.
 *
 * Script CLASSIQUE, placé juste après <header data-page-shell> : il s'exécute
 * avant le premier affichage. Sans copie (première visite, après une
 * déconnexion), rien ne change.
 */
(() => {
  const SNAPSHOT_STORAGE_KEY = "main-app-sidebar-snapshot";
  const header = document.currentScript?.previousElementSibling;
  if (!header?.matches("[data-page-shell]") || document.documentElement.classList.contains("is-embedded-page")) {
    return;
  }
  let snapshot;
  try {
    snapshot = JSON.parse(window.localStorage.getItem(SNAPSHOT_STORAGE_KEY) || "null");
  } catch {
    return;
  }
  if (!snapshot || typeof snapshot.html !== "string" || !snapshot.html) return;

  header.className = "app-sidebar";
  // DOMParser plutôt qu'innerHTML : la copie est relue comme un document à part
  // (aucun script n'y est exécuté), puis ses éléments sont déplacés dans la barre.
  const parsedSidebar = new DOMParser().parseFromString(snapshot.html, "text/html");
  header.replaceChildren(...parsedSidebar.body.childNodes);
  document.body.classList.add("has-app-sidebar");
  if (snapshot.mode === "expanded" || snapshot.mode === "collapsed") {
    document.body.dataset.sidebarMode = snapshot.mode;
  }

  // Lien actif de CETTE page (même règle que isCurrentPage dans connectedPageShell.js).
  const { pathname, hash } = window.location;
  const isCurrent = (path) => {
    if (path.includes("#")) {
      const [linkPath, linkHash] = path.split("#");
      const currentHash = hash.slice(1) || (linkPath === "/admin/" ? "propositions" : "");
      return pathname === linkPath && currentHash === linkHash;
    }
    if (path === "/") return pathname === "/";
    return pathname.startsWith(path.replace(/[^/]+\.html$/, "")) && hash !== "#new-conversation";
  };
  for (const link of header.querySelectorAll(".app-navigation a[href]")) {
    if (!link.hasAttribute("aria-haspopup") && isCurrent(link.getAttribute("href"))) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }
  }

  // Sous-menu ATM-Chatbot : même règle d'ouverture que createChatbotMenu (connectedPageShell.js).
  const chatbotMenuOpen = document.body.dataset.sidebarMode === "expanded"
    && !window.matchMedia("(max-width: 720px), (max-height: 600px) and (orientation: landscape)").matches
    && pathname.startsWith("/atm-chatbot/")
    && !pathname.startsWith("/atm-chatbot/rapports/");
  for (const menu of header.querySelectorAll("details.app-chatbot-menu")) menu.open = chatbotMenuOpen;

  const navigation = header.querySelector(".app-navigation");
  if (navigation && Number.isFinite(snapshot.scrollTop)) navigation.scrollTop = snapshot.scrollTop;
})();

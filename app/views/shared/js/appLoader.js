/**
 * Écran de chargement global (« splash screen ») : masque la page tant qu'elle se
 * construit par morceaux (styles, images, barre latérale, utilisateur connecté),
 * puis s'efface d'un coup quand tout est prêt.
 *
 * À charger en script classique dans <head>, juste après applySavedTheme.js :
 *   <script src="/shared/js/appLoader.js"></script>
 *
 * L'écran est dessiné en CSS sur <html> (base.css, bloc « Écran de chargement
 * global ») : il s'affiche avant même que <body> existe. Ce script ne fait que
 * poser/retirer les classes et faire avancer la barre (--app-loader-progress).
 *
 * Prêt = événement « load » de la page ET barre latérale rendue avec l'utilisateur
 * (événement main-app:shell-rendered, detail.final). Une page sans barre latérale
 * (connexion, inscription) n'attend que « load ». Au pire, l'écran part après 10 s.
 *
 * Pages avec barre latérale (toutes sauf /auth/) : l'écran laisse la barre visible (classe
 * has-loading-sidebar, base.css) pour qu'on puisse changer d'onglet pendant le chargement,
 * comme sur la page ATM-Chatbot. loading-sidebar-collapsed : barre réduite (même choix que
 * connectedPageShell.js, clé « main-app-sidebar »).
 *
 * Pour retirer l'écran : supprimer ce fichier, sa balise <script> dans les pages
 * et le bloc CSS (ou annuler le commit qui les a ajoutés).
 */
(() => {
  const root = document.documentElement;
  const MAXIMUM_WAIT_MS = 10_000;
  let pageLoaded = false;
  let shellReady = false;
  let finished = false;
  let progress = 0.08;

  const showProgress = (value) => root.style.setProperty("--app-loader-progress", value.toFixed(3));

  root.classList.add("is-app-loading");
  if (!window.location.pathname.startsWith("/auth/")) {
    root.classList.add("has-loading-sidebar");
    let sidebarMode = null;
    try {
      sidebarMode = window.localStorage.getItem("main-app-sidebar");
    } catch {
      // Stockage refusé : même choix par défaut que connectedPageShell.js.
    }
    if (sidebarMode !== "expanded" && sidebarMode !== "collapsed") {
      sidebarMode = window.matchMedia("(max-width: 1100px)").matches ? "collapsed" : "expanded";
    }
    root.classList.toggle("loading-sidebar-collapsed", sidebarMode === "collapsed");
  }
  showProgress(progress);
  // Durée réelle inconnue : la barre avance vers 90 % en ralentissant, puis termine d'un coup.
  const progressTimer = setInterval(() => {
    progress += (0.9 - progress) * 0.08;
    showProgress(progress);
  }, 120);

  function finish() {
    if (finished) return;
    finished = true;
    clearInterval(progressTimer);
    showProgress(1);
    root.classList.add("is-app-loaded");
    setTimeout(() => root.classList.remove("is-app-loading", "is-app-loaded", "has-loading-sidebar", "loading-sidebar-collapsed"), 350);
  }

  function finishWhenReady() {
    if (pageLoaded && shellReady) finish();
  }

  window.addEventListener("load", () => {
    pageLoaded = true;
    finishWhenReady();
  }, { once: true });

  window.addEventListener("main-app:shell-rendered", (event) => {
    if (event.detail?.final === false) return; // premier rendu, utilisateur pas encore connu
    shellReady = true;
    finishWhenReady();
  });

  document.addEventListener("DOMContentLoaded", () => {
    if (!document.querySelector("[data-page-shell]")) {
      shellReady = true;
      finishWhenReady();
    }
  }, { once: true });

  setTimeout(finish, MAXIMUM_WAIT_MS);
})();

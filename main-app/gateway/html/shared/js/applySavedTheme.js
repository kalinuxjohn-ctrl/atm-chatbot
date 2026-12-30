/*
 * Thème clair, sombre ou GAB, appliqué AVANT le premier affichage.
 *
 * Script classique (pas un module) chargé dans <head> sans defer : il pose
 * <html data-theme> avant que la page ne s'affiche, sinon elle clignoterait
 * en clair avant de passer en sombre.
 *
 * Choix mémorisé par connectedPageShell.js (Paramètres > Apparence) ; sans
 * choix : « Ardoise » pour un administrateur, sinon le réglage du système. Le stockage peut être refusé
 * (navigation privée) : on retombe alors sur le réglage du système.
 */
(() => {
  const readStored = (key) => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const readSavedTheme = () => readStored("main-app-theme");
  // Rôle du dernier utilisateur connecté (connectedPageShell.js) : sans choix enregistré, un administrateur
  // a le thème « Ardoise » par défaut, un technicien le thème du système.
  const userRole = readStored("main-app-user-role");
  if (userRole) document.documentElement.dataset.userRole = userRole;
  // « sauge » et « verre » : anciens thèmes remplacés par « Ardoise », lus comme « ardoise » pour garder le choix.
  const storedTheme = readSavedTheme();
  const savedTheme = ["sauge", "verre"].includes(storedTheme) ? "ardoise" : storedTheme;
  const systemPrefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  // Connexion et inscription : même apparence (avec la photo) quel que soit le thème choisi.
  const { fixedTheme } = document.documentElement.dataset;
  const theme = fixedTheme ? fixedTheme : ["dark", "light", "gab", "ardoise"].includes(savedTheme) ? savedTheme : userRole === "admin" ? "ardoise" : systemPrefersDark ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  // Pas d'animation de la barre latérale pendant le premier affichage (retirée par connectedPageShell.js) :
  // sinon le contenu glissait de gauche à droite à chaque rafraîchissement.
  const rootClasses = document.documentElement.classList;
  rootClasses?.add("sidebar-no-motion");
  // Page affichée DANS une autre (ex. rapport ouvert par /rapport dans le chat) : sans barre latérale.
  const isEmbedded = /[?&]embedded=1(&|$)/.test(window.location?.search ?? "");
  if (rootClasses && isEmbedded && window.parent !== window) {
    rootClasses.add("is-embedded-page");
  }
})();

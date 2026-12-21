/*
 * Thème clair, sombre ou GAB, appliqué AVANT le premier affichage.
 *
 * Script classique (pas un module) chargé dans <head> sans defer : il pose
 * <html data-theme> avant que la page ne s'affiche, sinon elle clignoterait
 * en clair avant de passer en sombre.
 *
 * Choix mémorisé par connectedPageShell.js (Paramètres > Apparence) ; sans
 * choix : « Ardoise · Orange » pour un administrateur, sinon le réglage du système. Le stockage peut être refusé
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
  // a le thème « Ardoise · Orange » par défaut, un technicien le thème du système.
  const userRole = readStored("main-app-user-role");
  if (userRole) document.documentElement.dataset.userRole = userRole;
  // « sauge » et « verre » : anciens thèmes remplacés par « Ardoise · Orange », lus comme « ardoise » pour garder le choix.
  const storedTheme = readSavedTheme();
  const savedTheme = ["sauge", "verre"].includes(storedTheme) ? "ardoise" : storedTheme;
  const systemPrefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const theme = ["dark", "light", "gab", "ardoise"].includes(savedTheme) ? savedTheme : userRole === "admin" ? "ardoise" : systemPrefersDark ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
})();

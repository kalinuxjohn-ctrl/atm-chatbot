/**
 * Thème sombre appliqué AVANT l'affichage (clé STORAGE_KEYS.theme de config.js),
 * pour éviter un éclair blanc. Script classique chargé en tête de chaque page.
 * Fichier séparé (et non script en ligne) : derrière l'Espace techniciens, la
 * politique de sécurité (CSP) refuse les scripts écrits dans le HTML.
 */
try {
  const storedTheme = localStorage.getItem("atm-chatbot.theme");
  // « sauge » et « verre » : anciens thèmes remplacés par « Ardoise · Orange », lus comme « ardoise » pour garder le choix.
  const savedTheme = ["sauge", "verre"].includes(storedTheme) ? "ardoise" : storedTheme;
  if (savedTheme === "dark" || savedTheme === "gab" || savedTheme === "ardoise") {
    document.documentElement.dataset.theme = savedTheme;
  }
} catch (storageError) {
  // Stockage indisponible : thème clair.
}

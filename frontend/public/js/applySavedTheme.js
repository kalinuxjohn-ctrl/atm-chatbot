/**
 * Thème sombre appliqué AVANT l'affichage (clé STORAGE_KEYS.theme de config.js),
 * pour éviter un éclair blanc. Script classique chargé en tête de chaque page.
 * Fichier séparé (et non script en ligne) : derrière l'Espace techniciens, la
 * politique de sécurité (CSP) refuse les scripts écrits dans le HTML.
 */
try {
  const storedTheme = localStorage.getItem("atm-chatbot.theme");
  // « sauge » : ancien nom du thème « Verre · Marron », lu comme « verre » pour garder le choix.
  const savedTheme = storedTheme === "sauge" ? "verre" : storedTheme;
  if (savedTheme === "dark" || savedTheme === "gab" || savedTheme === "verre") {
    document.documentElement.dataset.theme = savedTheme;
  }
} catch (storageError) {
  // Stockage indisponible : thème clair.
}

/** Pages d'erreur du gateway : « Page précédente » n'apparaît que s'il y a où revenir. */
(() => {
  const backButton = document.querySelector("[data-go-back]");
  if (!backButton || window.history.length < 2) return;
  backButton.hidden = false;
  backButton.addEventListener("click", () => window.history.back());
})();

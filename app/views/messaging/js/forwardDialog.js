/** Fenêtre « Transférer à… » : choisir un ou plusieurs collègues (5 au plus). */

import { requestJson } from "/shared/js/apiClient.js";
import { createAvatar, createElementWithText } from "/shared/js/domHelpers.js";

const MAXIMUM_RECIPIENTS = 5;

const dialog = document.querySelector("[data-forward-dialog]");
const form = dialog.querySelector("form");
const contactList = dialog.querySelector("[data-forward-contacts]");
const errorLine = dialog.querySelector("[data-forward-error]");
const submitButton = dialog.querySelector("[data-forward-submit]");
/** technicianId choisis : gardés quand la recherche change. */
const chosenTechnicianIds = new Set();
let messageToForward = null;
let whenForwarded = null;
let searchTimer = null;

function showError(message) {
  errorLine.textContent = message;
  errorLine.hidden = !message;
}

function updateSubmitButton() {
  submitButton.disabled = chosenTechnicianIds.size === 0;
  for (const box of contactList.querySelectorAll("input")) {
    box.disabled = !box.checked && chosenTechnicianIds.size >= MAXIMUM_RECIPIENTS;
  }
}

async function loadContacts() {
  const searchText = form.elements.search.value.trim();
  try {
    const { contacts } = await requestJson(`/api/messaging/contacts?${new URLSearchParams({ search: searchText })}`);
    if (form.elements.search.value.trim() !== searchText) return; // une frappe plus récente a sa propre réponse
    contactList.replaceChildren(...contacts.map((contact) => {
      const label = createElementWithText("label", "forward-contact");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = chosenTechnicianIds.has(contact.technicianId);
      box.addEventListener("change", () => {
        if (box.checked) chosenTechnicianIds.add(contact.technicianId);
        else chosenTechnicianIds.delete(contact.technicianId);
        updateSubmitButton();
      });
      label.append(box, createAvatar(contact.username, { sizeClassName: "avatar-small" }), createElementWithText("span", "", contact.username));
      const item = document.createElement("li");
      item.append(label);
      return item;
    }));
    if (contacts.length === 0) contactList.append(createElementWithText("li", "muted", "Aucun résultat"));
    updateSubmitButton();
  } catch (error) {
    showError(error.message);
  }
}

form.elements.search.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadContacts, 250);
});
dialog.querySelector("[data-forward-cancel]").addEventListener("click", () => dialog.close());

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (chosenTechnicianIds.size === 0 || submitButton.getAttribute("aria-busy") === "true") return;
  submitButton.setAttribute("aria-busy", "true");
  submitButton.disabled = true;
  showError("");
  try {
    const { conversationIds } = await requestJson(`/api/messaging/messages/${messageToForward.id}/forward`, {
      method: "POST",
      body: { participantTechnicianIds: [...chosenTechnicianIds] },
    });
    dialog.close();
    whenForwarded(conversationIds);
  } catch (error) {
    showError(error.message);
  } finally {
    submitButton.removeAttribute("aria-busy");
    updateSubmitButton();
  }
});

export function openForwardDialog(message, onForwarded) {
  messageToForward = message;
  whenForwarded = onForwarded;
  chosenTechnicianIds.clear();
  form.reset();
  contactList.replaceChildren();
  showError("");
  updateSubmitButton();
  dialog.showModal();
  loadContacts();
}

/**
 * Rubrique « Comptes » : comptes de l'Espace techniciens (API du conteneur auth,
 * /api/auth/accounts). Le serveur vérifie le rôle admin à chaque requête :
 * cette rubrique ne fait qu'afficher et envoyer.
 */

import { requestJson } from "/shared/js/apiClient.js";
import { createAvatar, createButton, createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { addPasswordVisibilityToggle } from "/shared/js/passwordVisibility.js";
import { createDeleteButton } from "./administrationWidgets.js";

const ROLE_LABELS = { technician: "Technicien", admin: "Administrateur" };

function showMessage(messageElement, message) {
  messageElement.textContent = message;
  messageElement.hidden = !message;
}

/**
 * @param {object} context
 * @param {object|null} context.currentUser
 * @param {(count: number) => void} context.showAccountCount  met à jour le compteur du sommaire
 */
export function createAccountsSection({ currentUser, showAccountCount }) {
  const sectionElement = document.querySelector('[data-section="comptes"]');
  const accountsError = sectionElement.querySelector("[data-accounts-error]");
  const accountsSuccess = sectionElement.querySelector("[data-accounts-success]");
  const accountsTableBody = sectionElement.querySelector("[data-accounts-table-body]");
  const creationForm = sectionElement.querySelector("[data-account-creation-form]");
  const creationError = sectionElement.querySelector("[data-creation-error]");
  const creationToggleButton = sectionElement.querySelector("[data-account-creation-toggle]");
  const creationPassword = addPasswordVisibilityToggle(creationForm.elements.password);

  /** technicianId -> { account, row }. Une ligne n'est refaite que si son compte a changé :
      les formulaires ouverts sur les autres comptes gardent leur saisie. */
  const rowsByTechnicianId = new Map();

  const editRowOf = (tableRow) =>
    (tableRow.nextElementSibling?.classList.contains("account-edit-row") ? tableRow.nextElementSibling : null);

  /** Renvoie false en cas de refus : ce qui était affiché ou saisi reste alors en place. */
  async function runThenReload(action, successMessage = "") {
    showMessage(accountsError, "");
    showMessage(accountsSuccess, "");
    try {
      await action();
    } catch (error) {
      showMessage(accountsError, error.message);
      return false;
    }
    showMessage(accountsSuccess, successMessage);
    await loadAccounts();
    return true;
  }

  function createRoleSelector(account, isOwnAccount) {
    const roleSelector = document.createElement("select");
    roleSelector.className = "compact-select";
    roleSelector.setAttribute("aria-label", `Rôle de ${account.username}`);
    for (const [roleValue, roleLabel] of Object.entries(ROLE_LABELS)) {
      roleSelector.add(new Option(roleLabel, roleValue, false, roleValue === account.role));
    }
    roleSelector.disabled = isOwnAccount; // un admin ne peut pas se retirer lui-même ses droits
    roleSelector.addEventListener("change", async () => {
      const isSaved = await runThenReload(
        () => requestJson(`/api/auth/accounts/${account.technicianId}/role`, { method: "PUT", body: { role: roleSelector.value } }),
        `Rôle de « ${account.username} » : ${ROLE_LABELS[roleSelector.value]}.`,
      );
      if (!isSaved) roleSelector.value = account.role;
    });
    return roleSelector;
  }

  /** Petit formulaire en ligne pour un nouveau mot de passe (remplace les actions le temps de la saisie). */
  function showPasswordResetForm(actionsContainer, account) {
    const passwordForm = createElementWithText("form", "inline-password-form");
    const passwordInput = document.createElement("input");
    passwordInput.type = "password";
    passwordInput.minLength = 10;
    passwordInput.maxLength = 128;
    passwordInput.autocomplete = "new-password";
    passwordInput.placeholder = "Nouveau mot de passe (10 car. min.)";
    passwordInput.setAttribute("aria-label", `Nouveau mot de passe pour ${account.username}`);
    const cancelButton = createButton("Annuler", { className: "button button-secondary button-small", onClick: () => closePasswordForm() });
    const saveButton = createButton("Enregistrer", { className: "button button-small", type: "submit" });
    passwordForm.append(addPasswordVisibilityToggle(passwordInput).wrapper, cancelButton, saveButton);
    const replacedActions = [...actionsContainer.children];
    const closePasswordForm = () => passwordForm.replaceWith(...replacedActions);
    passwordForm.addEventListener("submit", async (submitEvent) => {
      submitEvent.preventDefault();
      saveButton.disabled = true;
      const isSaved = await runThenReload(
        () => requestJson(`/api/auth/accounts/${account.technicianId}/password`, { method: "PUT", body: { newPassword: passwordInput.value } }),
        `Mot de passe de « ${account.username} » changé : ses sessions ont été fermées.`,
      );
      saveButton.disabled = false;
      if (isSaved) closePasswordForm();
    });
    actionsContainer.replaceChildren(passwordForm);
    passwordInput.focus();
  }

  /**
   * Formulaire de modification sous la ligne du compte : nom d'utilisateur,
   * nom complet, téléphone (un téléphone vide efface le numéro).
   */
  function showProfileEditForm(tableRow, account) {
    if (tableRow.nextElementSibling?.classList.contains("account-edit-row")) {
      tableRow.nextElementSibling.remove(); // déjà ouvert : on le referme avant de le rouvrir à jour
    }
    const editRow = createElementWithText("tr", "account-edit-row");
    const editCell = createElementWithText("td");
    editCell.colSpan = 5;
    const editForm = createElementWithText("form", "account-edit-form");
    editForm.noValidate = true;
    const fieldDefinitions = [
      { name: "username", label: "Nom d'utilisateur", value: account.username, attributes: { maxLength: 30, autocapitalize: "none", spellcheck: false } },
      { name: "fullName", label: "Nom complet", value: account.fullName ?? "", attributes: { maxLength: 200 } },
      { name: "phone", label: "Téléphone (facultatif)", value: account.phone ?? "", attributes: { type: "tel", maxLength: 25, placeholder: "ex. +237 6 90 00 00 00" } },
    ];
    const fieldsGrid = createElementWithText("div", "form-grid");
    for (const { name, label, value, attributes } of fieldDefinitions) {
      const field = createElementWithText("label", "form-field", label);
      const input = document.createElement("input");
      input.name = name;
      input.value = value;
      input.autocomplete = "off";
      Object.assign(input, attributes);
      field.append(input);
      fieldsGrid.append(field);
    }
    const formError = createElementWithText("p", "form-error");
    formError.setAttribute("role", "alert");
    formError.hidden = true;
    const actions = createElementWithText("div", "form-actions");
    actions.append(
      createButton("Annuler", { className: "button button-secondary button-small", onClick: () => editRow.remove() }),
      createButton("Enregistrer", { className: "button button-add button-small", type: "submit" }),
    );
    editForm.append(createElementWithText("strong", "account-edit-title", `Modifier « ${account.username} »`), fieldsGrid, formError, actions);
    editForm.addEventListener("submit", async (submitEvent) => {
      submitEvent.preventDefault();
      showMessage(formError, "");
      const fields = editForm.elements;
      try {
        const { account: updatedAccount } = await requestJson(`/api/auth/accounts/${account.technicianId}`, {
          method: "PUT",
          body: { username: fields.username.value.trim(), fullName: fields.fullName.value.trim(), phone: fields.phone.value.trim() },
        });
        showMessage(accountsSuccess, `Compte « ${updatedAccount.username} » modifié.`);
        editRow.remove();
        await loadAccounts();
      } catch (error) {
        showMessage(formError, error.message);
      }
    });
    editCell.append(editForm);
    editRow.append(editCell);
    tableRow.after(editRow);
    editForm.elements.username.focus();
  }

  function createEditButton(tableRow, account) {
    const editButton = createElementWithText("button", "button button-secondary button-small");
    editButton.type = "button";
    editButton.append(createIcon("edit"), createElementWithText("span", "", "Modifier"));
    editButton.addEventListener("click", () => showProfileEditForm(tableRow, account));
    return editButton;
  }

  function createAccountActions(account, isOwnAccount, tableRow) {
    const actionsContainer = createElementWithText("div", "row-actions");
    if (isOwnAccount) {
      // Son propre compte : on peut corriger son nom ou son téléphone, rien d'autre.
      actionsContainer.append(createElementWithText("span", "badge badge-accent", "Votre compte"), createEditButton(tableRow, account));
      return actionsContainer;
    }
    // Désactiver coupe l'accès (rouge) ; réactiver le rend (vert).
    const activationButton = createElementWithText("button", `button button-small ${account.isActive ? "button-danger" : "button-add"}`);
    activationButton.type = "button";
    activationButton.append(createIcon(account.isActive ? "rejected" : "approved"), createElementWithText("span", "", account.isActive ? "Désactiver" : "Réactiver"));
    activationButton.addEventListener("click", () =>
      runThenReload(
        () => requestJson(`/api/auth/accounts/${account.technicianId}/active`, { method: "PUT", body: { isActive: !account.isActive } }),
        account.isActive ? `« ${account.username} » désactivé : ses sessions ont été coupées.` : `« ${account.username} » réactivé.`,
      ),
    );
    const passwordButton = createElementWithText("button", "button button-secondary button-small");
    passwordButton.type = "button";
    passwordButton.append(createIcon("key"), createElementWithText("span", "", "Mot de passe"));
    passwordButton.addEventListener("click", () => showPasswordResetForm(actionsContainer, account));
    // Suppression confirmée en glissant : l'accès disparaît, l'historique du technicien reste.
    const deleteButton = createDeleteButton({
      title: `Supprimer le compte « ${account.username} » ?`,
      message: "Cette personne ne pourra plus se connecter. Son historique est conservé.",
    }, () =>
      runThenReload(
        () => requestJson(`/api/auth/accounts/${account.technicianId}`, { method: "DELETE" }),
        `Compte « ${account.username} » supprimé. Son historique (interventions, messages) est conservé.`,
      ),
    );
    actionsContainer.append(createEditButton(tableRow, account), passwordButton, activationButton, deleteButton);
    return actionsContainer;
  }

  function createAccountRow(account) {
    const isOwnAccount = currentUser?.technicianId === account.technicianId;
    const tableRow = createElementWithText("tr", account.isActive ? "" : "is-inactive");

    const userCell = createElementWithText("td");
    const userIdentity = createElementWithText("div", "user-identity");
    const userNames = createElementWithText("div", "user-identity-names");
    userNames.append(
      createElementWithText("strong", "", account.username),
      createElementWithText("span", "muted", [account.fullName, account.phone].filter(Boolean).join(" · ")),
    );
    userIdentity.append(createAvatar(account.username, { sizeClassName: "avatar-small" }), userNames);
    userCell.append(userIdentity);

    const roleCell = createElementWithText("td");
    roleCell.append(createRoleSelector(account, isOwnAccount));
    const stateCell = createElementWithText("td");
    stateCell.append(createElementWithText("span", account.isActive ? "badge badge-success" : "badge badge-danger", account.isActive ? "Actif" : "Désactivé"));
    const actionsCell = createElementWithText("td", "data-table-actions");
    actionsCell.append(createAccountActions(account, isOwnAccount, tableRow));

    tableRow.append(userCell, createElementWithText("td", "muted", `n° ${account.technicianId}`), roleCell, stateCell, actionsCell);
    return tableRow;
  }

  async function loadAccounts() {
    try {
      const { accounts } = await requestJson("/api/auth/accounts");
      showAccountCount(accounts.length);
      const tableRows = accounts.flatMap((account) => {
        const shown = rowsByTechnicianId.get(account.technicianId);
        const editRow = shown && editRowOf(shown.row);
        const isUnchanged = shown && JSON.stringify(shown.account) === JSON.stringify(account);
        const row = isUnchanged ? shown.row : createAccountRow(account);
        // Compte modifié pendant qu'on saisit son mot de passe : le formulaire en cours passe sur la nouvelle ligne.
        const passwordForm = isUnchanged ? null : shown?.row.querySelector(".inline-password-form");
        if (passwordForm) row.querySelector(".data-table-actions").replaceChildren(passwordForm.parentElement);
        rowsByTechnicianId.set(account.technicianId, { account, row });
        return editRow ? [row, editRow] : [row];
      });
      accountsTableBody.replaceChildren(...tableRows);
    } catch (error) {
      showMessage(accountsError, error.message);
    }
  }

  function setCreationFormVisible(isVisible) {
    creationForm.hidden = !isVisible;
    creationToggleButton.hidden = isVisible;
    if (isVisible) {
      creationForm.elements.username.focus();
    } else {
      creationForm.reset();
      creationPassword.hidePassword();
      showMessage(creationError, "");
    }
  }

  creationToggleButton.addEventListener("click", () => setCreationFormVisible(true));
  sectionElement.querySelector("[data-account-creation-cancel]").addEventListener("click", () => setCreationFormVisible(false));

  creationForm.addEventListener("submit", async (submitEvent) => {
    submitEvent.preventDefault();
    showMessage(creationError, "");
    const fields = creationForm.elements;
    const existingTechnicianIdText = fields.existingTechnicianId.value.trim();
    const accountRequest = {
      username: fields.username.value.trim(),
      password: fields.password.value,
      role: fields.role.value,
      ...(existingTechnicianIdText ? { existingTechnicianId: Number(existingTechnicianIdText) } : {}),
      ...(fields.fullName.value.trim() ? { fullName: fields.fullName.value.trim() } : {}),
      ...(fields.phone.value.trim() ? { phone: fields.phone.value.trim() } : {}),
    };
    try {
      const { account } = await requestJson("/api/auth/accounts", { method: "POST", body: accountRequest });
      setCreationFormVisible(false);
      showMessage(accountsSuccess, `Compte « ${account.username} » créé.`);
      await loadAccounts();
    } catch (error) {
      showMessage(creationError, error.message);
    }
  });

  return { load: loadAccounts };
}

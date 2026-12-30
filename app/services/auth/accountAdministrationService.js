/**
 * Gestion des comptes : création (par un admin, par inscription libre, par
 * le job create-admin), rôles, activation, réinitialisation du mot de passe,
 * modification (nom d'utilisateur, nom complet, téléphone) et suppression.
 *
 * Il n'y a pas d'email : un mot de passe oublié est réinitialisé par un
 * administrateur, qui le transmet au technicien par un autre canal.
 */

import { runInTransaction } from "../../core/main_app/database.js";
import { ReferenceNotFoundError, StateConflictError } from "../../core/main_app/errors.js";
import { deleteSessionsOfTechnician } from "../../core/main_app/sessionStore.js";
import { trace } from "../../core/main_app/tracing.js";
import {
  countActiveAdministrators,
  deleteAccountRow,
  findAccountByTechnicianId,
  findAllAccounts,
  findTechnicianWithAccountState,
  insertAccount,
  insertMinimalTechnician,
  updateAccountActiveState,
  updateAccountPasswordHash,
  updateAccountRole,
  updateAccountUsername,
  updateTechnicianNameAndPhone,
  usernameIsTaken,
  usernameIsTakenByAnotherAccount,
} from "../../models/auth/accountModel.js";
import { hashPassword } from "./passwordHashingService.js";

const POSTGRES_UNIQUE_VIOLATION = "23505";

/**
 * Crée le compte, et si besoin la ligne minimale de public.technicien, en UNE
 * transaction : pas de technicien orphelin si le nom d'utilisateur est déjà pris.
 * Renvoie le technician_id du compte créé.
 */
export async function createAccount({ username, password, role, existingTechnicianId = undefined, fullName = undefined, phone = undefined }) {
  // Hachage AVANT la transaction : argon2 prend ~50 ms, inutile de garder une connexion ouverte pendant ce temps.
  const passwordHash = await hashPassword(password);
  try {
    const technicianId = await runInTransaction(async (databaseClient) => {
      if (await usernameIsTaken(username, databaseClient)) {
        throw new StateConflictError("Ce nom d'utilisateur est déjà pris.");
      }
      let accountTechnicianId = existingTechnicianId;
      if (accountTechnicianId !== undefined) {
        const technician = await findTechnicianWithAccountState(accountTechnicianId, databaseClient);
        if (!technician) {
          throw new ReferenceNotFoundError(`Technicien ${accountTechnicianId} introuvable.`);
        }
        if (technician.hasAccount) {
          throw new StateConflictError("Ce technicien a déjà un compte.");
        }
        // Nom ou téléphone saisis avec le n° : ils complètent la fiche ; laissés vides, elle garde les siens.
        if (fullName !== undefined || phone !== undefined) {
          await updateTechnicianNameAndPhone(accountTechnicianId, fullName ?? technician.fullName, phone ?? technician.phone, databaseClient);
        }
      } else {
        accountTechnicianId = await insertMinimalTechnician(fullName ?? username, databaseClient, phone);
      }
      await insertAccount({ technicianId: accountTechnicianId, username, passwordHash, role }, databaseClient);
      return accountTechnicianId;
    });
    trace("AUTH", "Compte créé", { technicianId, role, linkedToExistingTechnician: existingTechnicianId !== undefined });
    return technicianId;
  } catch (error) {
    // Deux créations simultanées du même nom : la contrainte UNIQUE tranche.
    if (error.code === POSTGRES_UNIQUE_VIOLATION) {
      throw new StateConflictError("Ce nom d'utilisateur ou ce technicien a déjà un compte.");
    }
    throw error;
  }
}

export async function listAccounts() {
  return findAllAccounts();
}

export async function findAccount(technicianId) {
  return findAccountOrFail(technicianId);
}

async function findAccountOrFail(technicianId) {
  const account = await findAccountByTechnicianId(technicianId);
  if (!account) {
    throw new ReferenceNotFoundError("Compte introuvable.");
  }
  return account;
}

/** Un administrateur ne modifie pas son propre compte : il ne peut pas se retirer ses droits par erreur. */
function refuseActionOnOwnAccount(actingUser, technicianId) {
  if (actingUser.technicianId === technicianId) {
    throw new StateConflictError("Vous ne pouvez pas modifier votre propre compte depuis l'administration.");
  }
}

/** Il doit toujours rester au moins un administrateur actif, sinon plus personne ne gère les comptes. */
async function refuseRemovingLastAdministrator(account) {
  if (account.role === "admin" && account.isActive && (await countActiveAdministrators()) <= 1) {
    throw new StateConflictError("Impossible : c'est le dernier administrateur actif.");
  }
}

export async function changeAccountRole(actingUser, technicianId, newRole) {
  refuseActionOnOwnAccount(actingUser, technicianId);
  const account = await findAccountOrFail(technicianId);
  if (newRole !== "admin") {
    await refuseRemovingLastAdministrator(account);
  }
  await updateAccountRole(technicianId, newRole);
  trace("AUTH", "Rôle modifié", { technicianId, newRole, changedBy: actingUser.technicianId });
  return findAccountOrFail(technicianId);
}

export async function changeAccountActiveState(actingUser, technicianId, isActive) {
  refuseActionOnOwnAccount(actingUser, technicianId);
  const account = await findAccountOrFail(technicianId);
  if (!isActive) {
    await refuseRemovingLastAdministrator(account);
  }
  await runInTransaction(async (databaseClient) => {
    await updateAccountActiveState(technicianId, isActive, databaseClient);
    // Désactivé = déconnecté tout de suite, sur tous ses appareils.
    if (!isActive) {
      await deleteSessionsOfTechnician(technicianId, {}, databaseClient);
    }
  });
  trace("AUTH", isActive ? "Compte réactivé" : "Compte désactivé", { technicianId, changedBy: actingUser.technicianId });
  return findAccountOrFail(technicianId);
}

/** Réinitialisation par un administrateur : toutes les sessions du compte sont fermées. */
export async function resetAccountPassword(actingUser, technicianId, newPassword) {
  await findAccountOrFail(technicianId);
  const passwordHash = await hashPassword(newPassword);
  await runInTransaction(async (databaseClient) => {
    await updateAccountPasswordHash(technicianId, passwordHash, databaseClient);
    await deleteSessionsOfTechnician(technicianId, {}, databaseClient);
  });
  trace("AUTH", "Mot de passe réinitialisé", { technicianId, resetBy: actingUser?.technicianId ?? "job" });
}

/**
 * Modification par un administrateur : nom d'utilisateur, nom complet et
 * téléphone (repris dans les rapports). Possible aussi sur son propre compte :
 * ces champs ne touchent à aucun droit.
 */
export async function updateAccountProfile(actingUser, technicianId, { username, fullName, phone }) {
  await findAccountOrFail(technicianId);
  try {
    await runInTransaction(async (databaseClient) => {
      if (await usernameIsTakenByAnotherAccount(username, technicianId, databaseClient)) {
        throw new StateConflictError("Ce nom d'utilisateur est déjà pris.");
      }
      await updateAccountUsername(technicianId, username, databaseClient);
      await updateTechnicianNameAndPhone(technicianId, fullName, phone, databaseClient);
    });
  } catch (error) {
    if (error.code === POSTGRES_UNIQUE_VIOLATION) {
      throw new StateConflictError("Ce nom d'utilisateur est déjà pris.");
    }
    throw error;
  }
  // Ni nom ni téléphone dans les traces : seulement des identifiants.
  trace("AUTH", "Compte modifié", { technicianId, changedBy: actingUser.technicianId });
  return findAccountOrFail(technicianId);
}

/**
 * Suppression du compte : la personne ne peut plus se connecter et ses
 * sessions sont fermées. Son identité de technicien et son historique restent.
 * Ni son propre compte, ni le dernier administrateur actif.
 */
export async function deleteAccount(actingUser, technicianId) {
  refuseActionOnOwnAccount(actingUser, technicianId);
  const account = await findAccountOrFail(technicianId);
  await refuseRemovingLastAdministrator(account);
  await runInTransaction(async (databaseClient) => {
    await deleteSessionsOfTechnician(technicianId, {}, databaseClient);
    await deleteAccountRow(technicianId, databaseClient);
  });
  trace("AUTH", "Compte supprimé", { technicianId, deletedBy: actingUser.technicianId });
}

/**
 * Accès SQL aux comptes (main_app.comptes) et à la table d'identité
 * partagée public.technicien.
 *
 * Sur public.technicien (table du chatbot) : SELECT, et INSERT d'une ligne
 * minimale à la création d'un compte, et UPDATE du nom complet et du
 * téléphone seulement (migration 0030). JAMAIS de DELETE : le
 * rôle SQL main_app_user n'en a d'ailleurs pas le droit (migration 0014).
 */

import { queryDatabase } from "../../core/main_app/database.js";

const ACCOUNT_COLUMNS = `
  accounts.technician_id, accounts.username, accounts.role, accounts.is_active,
  accounts.last_login_at, accounts.created_at, technicians.full_name, technicians.phone`;

function toAccount(accountRow) {
  return {
    technicianId: accountRow.technician_id,
    username: accountRow.username,
    role: accountRow.role,
    isActive: accountRow.is_active,
    fullName: accountRow.full_name,
    phone: accountRow.phone ?? null,
    lastLoginAt: accountRow.last_login_at,
    createdAt: accountRow.created_at,
  };
}

/** Le compte et son empreinte de mot de passe (connexion uniquement : l'empreinte ne sort jamais du service). */
export async function findAccountCredentialsByUsername(username) {
  const [accountRow] = await queryDatabase(
    `SELECT technician_id, username, role, is_active, password_hash
       FROM main_app.comptes WHERE username = $1`,
    [username],
  );
  return accountRow
    ? {
        technicianId: accountRow.technician_id,
        username: accountRow.username,
        role: accountRow.role,
        isActive: accountRow.is_active,
        passwordHash: accountRow.password_hash,
      }
    : null;
}

export async function findPasswordHashByTechnicianId(technicianId) {
  const [accountRow] = await queryDatabase("SELECT password_hash FROM main_app.comptes WHERE technician_id = $1", [technicianId]);
  return accountRow?.password_hash ?? null;
}

export async function findAccountByTechnicianId(technicianId) {
  const [accountRow] = await queryDatabase(
    `SELECT ${ACCOUNT_COLUMNS}
       FROM main_app.comptes AS accounts
       JOIN public.technicien AS technicians ON technicians.technician_id = accounts.technician_id
      WHERE accounts.technician_id = $1`,
    [technicianId],
  );
  return accountRow ? toAccount(accountRow) : null;
}

export async function findAllAccounts() {
  const accountRows = await queryDatabase(
    `SELECT ${ACCOUNT_COLUMNS}
       FROM main_app.comptes AS accounts
       JOIN public.technicien AS technicians ON technicians.technician_id = accounts.technician_id
      ORDER BY accounts.username`,
  );
  return accountRows.map(toAccount);
}

export async function countActiveAdministrators() {
  const [countRow] = await queryDatabase(
    "SELECT count(*)::int AS administrator_count FROM main_app.comptes WHERE role = 'admin' AND is_active",
  );
  return countRow.administrator_count;
}

/** Le technicien du chatbot, et s'il a déjà un compte (un technicien = un compte au plus). */
export async function findTechnicianWithAccountState(technicianId, databaseClient = null) {
  const [technicianRow] = await queryDatabase(
    `SELECT technicians.technician_id, technicians.full_name, technicians.phone, accounts.technician_id IS NOT NULL AS has_account
       FROM public.technicien AS technicians
       LEFT JOIN main_app.comptes AS accounts ON accounts.technician_id = technicians.technician_id
      WHERE technicians.technician_id = $1`,
    [technicianId],
    databaseClient,
  );
  return technicianRow
    ? { technicianId: technicianRow.technician_id, fullName: technicianRow.full_name, phone: technicianRow.phone, hasAccount: technicianRow.has_account }
    : null;
}

/**
 * Ligne MINIMALE dans la table d'identité du chatbot : full_name est la seule
 * colonne obligatoire (migration 0001) ; active prend sa valeur par défaut (TRUE).
 * phone est rempli s'il a été saisi ; les autres colonnes (employee_code, email, region) restent vides.
 */
export async function insertMinimalTechnician(fullName, databaseClient, phone = undefined) {
  const [technicianRow] = await queryDatabase(
    "INSERT INTO public.technicien (full_name, phone) VALUES ($1, $2) RETURNING technician_id",
    [fullName, phone ?? null],
    databaseClient,
  );
  return technicianRow.technician_id;
}

export async function usernameIsTaken(username, databaseClient = null) {
  const rows = await queryDatabase("SELECT 1 FROM main_app.comptes WHERE username = $1", [username], databaseClient);
  return rows.length > 0;
}

export async function insertAccount({ technicianId, username, passwordHash, role }, databaseClient) {
  await queryDatabase(
    `INSERT INTO main_app.comptes (technician_id, username, password_hash, role)
     VALUES ($1, $2, $3, $4)`,
    [technicianId, username, passwordHash, role],
    databaseClient,
  );
}

export async function recordSuccessfulLogin(technicianId) {
  await queryDatabase(
    `UPDATE main_app.comptes
        SET last_login_at = now(), failed_login_count = 0, updated_at = now()
      WHERE technician_id = $1`,
    [technicianId],
  );
}

export async function recordFailedLoginOnAccount(technicianId) {
  await queryDatabase(
    `UPDATE main_app.comptes
        SET failed_login_count = failed_login_count + 1, last_failed_login_at = now()
      WHERE technician_id = $1`,
    [technicianId],
  );
}

export async function updateAccountRole(technicianId, role) {
  await queryDatabase("UPDATE main_app.comptes SET role = $2, updated_at = now() WHERE technician_id = $1", [technicianId, role]);
}

export async function updateAccountActiveState(technicianId, isActive, databaseClient = null) {
  await queryDatabase(
    "UPDATE main_app.comptes SET is_active = $2, updated_at = now() WHERE technician_id = $1",
    [technicianId, isActive],
    databaseClient,
  );
}

export async function updateAccountPasswordHash(technicianId, passwordHash, databaseClient = null) {
  await queryDatabase(
    `UPDATE main_app.comptes
        SET password_hash = $2, password_changed_at = now(), failed_login_count = 0, updated_at = now()
      WHERE technician_id = $1`,
    [technicianId, passwordHash],
    databaseClient,
  );
}

/** Nom d'utilisateur déjà pris par UN AUTRE compte (on peut garder le sien). */
export async function usernameIsTakenByAnotherAccount(username, technicianId, databaseClient = null) {
  const rows = await queryDatabase(
    "SELECT 1 FROM main_app.comptes WHERE username = $1 AND technician_id <> $2",
    [username, technicianId],
    databaseClient,
  );
  return rows.length > 0;
}

export async function updateAccountUsername(technicianId, username, databaseClient = null) {
  await queryDatabase(
    "UPDATE main_app.comptes SET username = $2, updated_at = now() WHERE technician_id = $1",
    [technicianId, username],
    databaseClient,
  );
}

/** Nom complet et téléphone du technicien (seules colonnes modifiables, migration 0030). null efface le téléphone. */
export async function updateTechnicianNameAndPhone(technicianId, fullName, phone, databaseClient = null) {
  await queryDatabase(
    "UPDATE public.technicien SET full_name = $2, phone = $3 WHERE technician_id = $1",
    [technicianId, fullName, phone],
    databaseClient,
  );
}

/**
 * Supprime le COMPTE (l'accès à l'application) ; ses sessions partent avec
 * (ON DELETE CASCADE). Le technicien et son historique (interventions,
 * conversations, messages) restent : un nouveau compte pourra lui être rattaché.
 */
export async function deleteAccountRow(technicianId, databaseClient = null) {
  const rows = await queryDatabase(
    "DELETE FROM main_app.comptes WHERE technician_id = $1 RETURNING technician_id",
    [technicianId],
    databaseClient,
  );
  return rows.length > 0;
}

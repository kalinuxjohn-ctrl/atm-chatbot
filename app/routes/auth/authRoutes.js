/**
 * Routes /api/auth/... : URL -> middlewares -> controller, rien d'autre.
 */

import { Router } from "express";

import { asyncHandler } from "../../middlewares/asyncHandler.js";
import { requireAuthenticatedUser } from "../../middlewares/requireAuthenticatedUser.js";
import { requireRole } from "../../middlewares/requireRole.js";
import {
  listAllAccounts,
  createNewAccount,
  deleteAccountOfTechnician,
  resetPasswordOfAccount,
  updateActiveStateOfAccount,
  updateProfileOfAccount,
  updateRoleOfAccount,
} from "../../controllers/auth/accountAdministrationController.js";
import {
  changeCurrentUserPassword,
  confirmAdministratorSession,
  confirmSessionWithTechnicianIdentity,
  logIn,
  logOutCurrentSession,
  readCurrentUser,
  readRegistrationAvailability,
  register,
} from "../../controllers/auth/authenticationController.js";

export function createAuthRouter() {
  const authRouter = Router();

  authRouter.post("/login", asyncHandler(logIn));
  authRouter.get("/registration", asyncHandler(readRegistrationAvailability));
  authRouter.post("/register", asyncHandler(register));

  authRouter.post("/logout", requireAuthenticatedUser, asyncHandler(logOutCurrentSession));
  authRouter.get("/me", requireAuthenticatedUser, asyncHandler(readCurrentUser));
  authRouter.post("/me/password", requireAuthenticatedUser, asyncHandler(changeCurrentUserPassword));

  const administratorOnly = [requireAuthenticatedUser, requireRole("admin")];
  authRouter.get("/accounts", ...administratorOnly, asyncHandler(listAllAccounts));
  authRouter.post("/accounts", ...administratorOnly, asyncHandler(createNewAccount));
  authRouter.put("/accounts/:technicianId/role", ...administratorOnly, asyncHandler(updateRoleOfAccount));
  authRouter.put("/accounts/:technicianId/active", ...administratorOnly, asyncHandler(updateActiveStateOfAccount));
  authRouter.put("/accounts/:technicianId/password", ...administratorOnly, asyncHandler(resetPasswordOfAccount));
  authRouter.put("/accounts/:technicianId", ...administratorOnly, asyncHandler(updateProfileOfAccount));
  authRouter.delete("/accounts/:technicianId", ...administratorOnly, asyncHandler(deleteAccountOfTechnician));

  // Appelée UNIQUEMENT par le gateway (auth_request) avant de relayer une requête
  // vers l'administration de l’ATM-Chatbot : 204 = administrateur connecté, 401/403 sinon.
  // Jamais joignable depuis le navigateur : le gateway renvoie 404 pour toute URL /internal/.
  authRouter.get("/internal/administrator-check", ...administratorOnly, confirmAdministratorSession);
  // Idem avant chaque requête vers l’ATM-Chatbot (/atm-chatbot/app/) : tout utilisateur connecté,
  // son n° de technicien est renvoyé dans X-Authenticated-Technician-Id pour le chatbot.
  authRouter.get("/internal/session-check", requireAuthenticatedUser, confirmSessionWithTechnicianIdentity);

  return authRouter;
}

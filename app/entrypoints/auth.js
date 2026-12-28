/**
 * Conteneur main-app-auth : connexion, sessions, comptes et rôles.
 * Pages : app/views/auth/ (login.html, register.html). La gestion des comptes est une
 * rubrique de la page Administration (app/views/admin/), qui appelle cette API.
 */

import { loadConfiguration } from "../core/main_app/config.js";
import { createFeatureApp } from "../core/main_app/createFeatureApp.js";
import { startFeatureServer } from "../core/main_app/startFeatureServer.js";
import { trace } from "../core/main_app/tracing.js";
import { cleanupExpiredSessions } from "../jobs/main_app/cleanupExpiredSessions.js";
import { createAuthRouter } from "../routes/auth/authRoutes.js";

const ONE_HOUR_MILLISECONDS = 60 * 60 * 1000;

const configuration = loadConfiguration("auth");
const featureApp = createFeatureApp({ featureName: "auth", configuration, apiRouter: createAuthRouter() });

startFeatureServer({ featureApp, configuration });

const sessionCleanupTimer = setInterval(() => {
  cleanupExpiredSessions().catch((error) => trace("ERROR", "Nettoyage des sessions impossible", { errorMessage: error.message }));
}, ONE_HOUR_MILLISECONDS);
sessionCleanupTimer.unref();

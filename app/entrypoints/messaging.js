/**
 * Conteneur main-app-messaging : conversations, messages texte, images et
 * messages vocaux. Seul conteneur qui monte le volume main-app-uploads.
 * Pages : app/views/messaging/.
 */

import { loadConfiguration } from "../core/main_app/config.js";
import { createFeatureApp } from "../core/main_app/createFeatureApp.js";
import { startFeatureServer } from "../core/main_app/startFeatureServer.js";
import { trace } from "../core/main_app/tracing.js";
import { cleanupOrphanUploads } from "../jobs/main_app/cleanupOrphanUploads.js";
import { createMessagingRouter } from "../routes/messaging/messagingRoutes.js";

const SIX_HOURS_MILLISECONDS = 6 * 60 * 60 * 1000;

const configuration = loadConfiguration("messaging");
const featureApp = createFeatureApp({ featureName: "messaging", configuration, apiRouter: createMessagingRouter() });

startFeatureServer({ featureApp, configuration });

const orphanCleanupTimer = setInterval(() => {
  cleanupOrphanUploads(configuration.MAIN_APP_UPLOADS_DIRECTORY).catch((error) =>
    trace("ERROR", "Nettoyage des fichiers orphelins impossible", { errorMessage: error.message }),
  );
}, SIX_HOURS_MILLISECONDS);
orphanCleanupTimer.unref();

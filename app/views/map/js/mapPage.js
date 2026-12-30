/**
 * Page Carte : Leaflet pour l'interaction (marqueurs, bulles, clics),
 * MapLibre GL pour dessiner le fond de carte.
 *
 * Le fond de carte vient de /api/map/tiles/{z}/{x}/{y} : un relais de NOTRE
 * serveur (aucune clé d'API ni hôte externe dans le navigateur).
 * Les titres et descriptions sont saisis par des utilisateurs : ils sont
 * insérés avec textContent, jamais innerHTML (anti-XSS).
 */

import * as maplibreModule from "/map/vendor/maplibre-gl/maplibre-gl.mjs";
import { showToast } from "/shared/js/toast.js";
import { requestJson } from "/shared/js/apiClient.js";
import "/shared/js/connectedPageShell.js";
import { createButton, createElementWithText } from "/shared/js/domHelpers.js";
import { createIcon } from "/shared/js/icons.js";
import { confirmAction, confirmDeletion } from "/shared/js/confirmationDialog.js";
import { createRoutePlanner } from "./routePlanner.js";

// Le pont Leaflet <-> MapLibre (script UMD) attend MapLibre en variable globale.
globalThis.maplibregl = maplibreModule.default ?? maplibreModule;
await import("/map/vendor/maplibre-gl-leaflet/leaflet-maplibre-gl.js");

const CATEGORY_LABELS = {
  atm_site: "Site de GAB",
  tpe_client: "Client TPE",
  parts_depot: "Dépôt de pièces",
  difficult_access: "Accès difficile",
  other: "Autre",
};
// Image affichée dans l'épingle de chaque catégorie. Fichiers dans app/views/map/assets/pins/ :
// remplacez-les (même nom) pour changer le visuel, voir le README de ce dossier.
const PIN_IMAGES_DIRECTORY = "/map/assets/pins";
const PIN_IMAGE_FILES = {
  atm_site: "atm_site.svg",
  tpe_client: "tpe_client.svg",
  parts_depot: "parts_depot.svg",
  difficult_access: "difficult_access.svg",
  other: "other.svg",
  me: "technician.svg", // position de l'utilisateur (« Vous êtes ici »)
};
// Icône de secours si l'image d'une épingle ne charge pas (voir /shared/js/icons.js).
const CATEGORY_ICON_NAMES = {
  atm_site: "creditCard",
  tpe_client: "store",
  parts_depot: "package",
  difficult_access: "alert",
  other: "dot",
};
// Vue de départ sans aucun point : le Cameroun.
const INITIAL_MAP_CENTER = [7.4, 12.6];
const INITIAL_MAP_ZOOM = 6;
// Au premier affichage, la carte se cadre sur les points existants, sans zoomer plus près que ça.
const MAXIMUM_ZOOM_WHEN_FITTING_POINTS = 14;
const WHOLE_WORLD_BOUNDING_BOX = { south: -90, west: -180, north: 90, east: 180 };
const NEARBY_RADIUS_METERS = 5_000;
// Au survol d'un point : « Nom : description », description coupée au-delà de ce nombre de caractères.
const HOVER_DESCRIPTION_MAXIMUM_CHARACTERS = 80;

const mapStatus = document.querySelector("[data-map-status]");
const mapHint = document.querySelector("[data-map-hint]");
const categoryFiltersGroup = document.querySelector("[data-category-filters]");
const pointFormPanel = document.querySelector("[data-point-form-panel]");
const pointForm = document.querySelector("[data-point-form]");
const pointFormTitle = document.querySelector("[data-point-form-title]");
const pointFormCoordinates = document.querySelector("[data-point-form-coordinates]");
const pointFormError = document.querySelector("[data-point-form-error]");
const pointFormReadOnlyNotice = document.querySelector("[data-point-form-readonly]");
const pointFormSubmitButton = document.querySelector("[data-point-form-submit]");
const pointActions = document.querySelector("[data-point-actions]");
const pointDeleteButton = document.querySelector("[data-point-delete]");
const nearbyPanel = document.querySelector("[data-nearby-panel]");
const nearbyList = document.querySelector("[data-nearby-list]");
const nearbySummary = document.querySelector("[data-nearby-summary]");

/** État du formulaire : création à des coordonnées, ou modification d'un point existant. */
let pointBeingEdited = null;
let coordinatesOfNewPoint = null;
let currentPositionMarker = null;
let routePlanner = null;
let routingEnabled = false;
const markersByPointId = new Map();
/** Catégorie affichée ("" = toutes) et derniers points chargés (pour refiltrer sans requête). */
let selectedCategory = "";
let lastLoadedPoints = [];

function showStatus(message) {
  mapStatus.textContent = message;
  mapStatus.hidden = !message;
}

function fillCategoryOptions() {
  for (const [categoryValue, categoryLabel] of Object.entries(CATEGORY_LABELS)) {
    pointForm.elements.category.add(new Option(categoryLabel, categoryValue));
  }
}

/**
 * Filtres en pastilles : « Tous » puis une pastille colorée par catégorie,
 * avec le nombre de points de la zone visible. Elles servent aussi de légende.
 */
function renderCategoryFilters(leafletMap) {
  const pointCountByCategory = new Map();
  for (const point of lastLoadedPoints) {
    pointCountByCategory.set(point.category, (pointCountByCategory.get(point.category) ?? 0) + 1);
  }
  const filterChoices = [
    ["", "Tous", lastLoadedPoints.length],
    ...Object.entries(CATEGORY_LABELS).map(([categoryValue, categoryLabel]) => [categoryValue, categoryLabel, pointCountByCategory.get(categoryValue) ?? 0]),
  ];
  categoryFiltersGroup.replaceChildren(
    ...filterChoices.map(([categoryValue, categoryLabel, pointCount]) => {
      const filterButton = createElementWithText("button", "map-category-filter");
      filterButton.type = "button";
      filterButton.setAttribute("role", "radio");
      filterButton.setAttribute("aria-checked", String(categoryValue === selectedCategory));
      if (categoryValue) {
        // Même image que l'épingle de la catégorie sur la carte.
        const filterIcon = document.createElement("img");
        filterIcon.className = `map-category-icon map-category-${categoryValue}`;
        filterIcon.src = `${PIN_IMAGES_DIRECTORY}/${PIN_IMAGE_FILES[categoryValue]}`;
        filterIcon.alt = "";
        filterButton.append(filterIcon);
      } else {
        filterButton.append(createElementWithText("span", "map-category-dot"));
      }
      filterButton.append(createElementWithText("span", "", categoryLabel), createElementWithText("span", "map-category-count", String(pointCount)));
      filterButton.addEventListener("click", () => {
        selectedCategory = categoryValue;
        renderCategoryFilters(leafletMap);
        displayPoints(leafletMap);
        setFiltersPanelOpen(false);
      });
      return filterButton;
    }),
  );
}

/** Téléphone : panneau des filtres ouvert par le bouton « Filtres » (le libellé rappelle le filtre actif). */
function setFiltersPanelOpen(open) {
  const toolbar = document.querySelector(".map-toolbar");
  const toggle = document.querySelector("[data-toggle-filters]");
  toolbar.classList.toggle("is-filters-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  const activeLabel = selectedCategory ? CATEGORY_LABELS[selectedCategory] : "Tous";
  document.querySelector("[data-filters-label]").textContent = selectedCategory ? activeLabel : "Filtres";
  toggle.setAttribute("aria-label", `Filtres : ${activeLabel}`);
  toggle.title = toggle.getAttribute("aria-label");
  toggle.classList.toggle("has-active-filter", Boolean(selectedCategory));
}

async function createMap() {
  const { attribution, maximumZoom, routingEnabled: enabled } = await requestJson("/api/map/settings");
  routingEnabled = enabled;
  const mapCanvas = document.querySelector("[data-map-canvas]");
  const leafletMap = L.map(mapCanvas, { maxZoom: maximumZoom, worldCopyJump: true });
  leafletMap.setView(INITIAL_MAP_CENTER, INITIAL_MAP_ZOOM);
  // La zone de la carte change de taille après coup (rail de navigation posé, fenêtre
  // redimensionnée, rotation du téléphone) : sans ça, le fond MapLibre garde l'ancienne taille.
  new ResizeObserver(() => leafletMap.invalidateSize()).observe(mapCanvas);
  // Style MapLibre minimal : une seule couche, les tuiles raster relayées par le serveur.
  // Attribution OBLIGATOIRE du fournisseur de tuiles (licence OpenStreetMap). Ajoutée
  // directement au contrôle Leaflet : le pont MapLibre ne transmet pas l'option attribution.
  // addAttribution insère du HTML : le texte (configuration serveur) est échappé par précaution.
  leafletMap.attributionControl.addAttribution(escapeHtmlText(attribution));
  L.maplibreGL({
    style: {
      version: 8,
      sources: {
        backgroundTiles: {
          type: "raster",
          tiles: [`${window.location.origin}/api/map/tiles/{z}/{x}/{y}`],
          tileSize: 256,
          maxzoom: maximumZoom,
        },
      },
      layers: [{ id: "backgroundTiles", type: "raster", source: "backgroundTiles" }],
    },
  }).addTo(leafletMap);
  return leafletMap;
}

function escapeHtmlText(text) {
  const htmlEscapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return text.replace(/[&<>"']/g, (character) => htmlEscapes[character]);
}

// --- Chargement des points de la zone visible --------------------------------

/** Zone visible ramenée à des longitudes valides (la carte peut faire plusieurs tours du monde). */
function readVisibleBoundingBox(leafletMap) {
  const bounds = leafletMap.getBounds();
  const longitudeSpan = bounds.getEast() - bounds.getWest();
  const wrapLongitude = (longitude) => L.Util.wrapNum(longitude, [-180, 180], true);
  return {
    south: Math.max(-90, bounds.getSouth()),
    north: Math.min(90, bounds.getNorth()),
    west: longitudeSpan >= 360 ? -180 : wrapLongitude(bounds.getWest()),
    east: longitudeSpan >= 360 ? 180 : wrapLongitude(bounds.getEast()),
  };
}

function requestPointsInBoundingBox(boundingBox) {
  const searchParameters = new URLSearchParams(Object.entries(boundingBox).map(([key, value]) => [key, value.toFixed(6)]));
  return requestJson(`/api/map/points?${searchParameters}`);
}

let latestPointsRequest = 0;

async function reloadVisiblePoints(leafletMap) {
  const requestNumber = ++latestPointsRequest;
  try {
    const { points } = await requestPointsInBoundingBox(readVisibleBoundingBox(leafletMap));
    if (requestNumber !== latestPointsRequest) return; // la carte a bougé depuis : une réponse plus récente arrive
    showStatus("");
    lastLoadedPoints = points;
    renderCategoryFilters(leafletMap);
    displayPoints(leafletMap);
  } catch (error) {
    if (requestNumber === latestPointsRequest) showStatus(`Points non chargés : ${error.message}`);
  }
}

/** Premier affichage : cadre la carte sur tous les points (sinon, vue sur la France). */
async function fitMapToAllPoints(leafletMap) {
  try {
    const { points } = await requestPointsInBoundingBox(WHOLE_WORLD_BOUNDING_BOX);
    if (points.length > 0) {
      const pointsBounds = L.latLngBounds(points.map((point) => [point.latitude, point.longitude]));
      leafletMap.fitBounds(pointsBounds, { padding: [80, 80], maxZoom: MAXIMUM_ZOOM_WHEN_FITTING_POINTS });
    }
  } catch {
    // Pas grave : la vue par défaut reste, et reloadVisiblePoints signalera l'erreur.
  }
}

/**
 * Épingle : médaillon blanc cerclé de la couleur de la catégorie, avec l'image
 * de la catégorie (assets/pins/), et une pointe vers le lieu exact.
 * Si l'image ne charge pas, l'icône de secours de la catégorie la remplace.
 */
function createPinIcon(category) {
  const pinBody = createElementWithText("span", `map-pin-body map-category-${category}`);
  const pinImage = document.createElement("img");
  pinImage.className = "map-pin-image";
  pinImage.alt = "";
  pinImage.decoding = "async";
  pinImage.src = `${PIN_IMAGES_DIRECTORY}/${PIN_IMAGE_FILES[category] ?? PIN_IMAGE_FILES.other}`;
  pinImage.addEventListener("error", () => pinImage.replaceWith(createIcon(CATEGORY_ICON_NAMES[category] ?? "dot")), { once: true });
  pinBody.append(pinImage);
  return L.divIcon({ html: pinBody, className: "map-pin", iconSize: [46, 56], iconAnchor: [23, 56], popupAnchor: [0, -52] });
}

function displayPoints(leafletMap) {
  const visiblePoints = selectedCategory ? lastLoadedPoints.filter((point) => point.category === selectedCategory) : lastLoadedPoints;
  const visiblePointIds = new Set(visiblePoints.map((point) => point.id));
  for (const [pointId, marker] of markersByPointId) {
    if (!visiblePointIds.has(pointId)) {
      marker.remove();
      markersByPointId.delete(pointId);
    }
  }
  for (const point of visiblePoints) {
    // Point inchangé : son épingle reste, sinon sa bulle ouverte se refermerait toute seule.
    const pointSignature = JSON.stringify(point);
    if (markersByPointId.get(point.id)?.pointSignature === pointSignature) continue;
    markersByPointId.get(point.id)?.remove();
    const marker = L.marker([point.latitude, point.longitude], { icon: createPinIcon(point.category), alt: point.title, riseOnHover: true });
    // Élément DOM (pas de texte HTML) : Leaflet insérerait une chaîne avec innerHTML.
    marker.bindTooltip(createHoverLabel(point), { direction: "top", offset: [0, -52], className: "map-point-tooltip" });
    // Clic sur un point : petit menu (Itinéraire / Modifier / Supprimer) plutôt
    // que d'ouvrir directement le formulaire. Indispensable sur téléphone.
    marker.bindPopup(() => createPointMenu(point, leafletMap), { className: "map-point-menu-popup", minWidth: 190, closeButton: true, autoPanPadding: [24, 24] });
    marker.pointSignature = pointSignature;
    marker.addTo(leafletMap);
    markersByPointId.set(point.id, marker);
  }
}

/** Texte du survol : « Nom : description », description coupée avec « … » si elle est longue. */
function createHoverLabel(point) {
  const hoverLabel = createElementWithText("span");
  hoverLabel.append(createElementWithText("strong", "", point.title));
  const description = point.description?.trim().replace(/\s+/g, " ") ?? "";
  if (description) {
    const descriptionCharacters = Array.from(description); // compte les émojis/accents comme 1 caractère
    const shortDescription = descriptionCharacters.length > HOVER_DESCRIPTION_MAXIMUM_CHARACTERS
      ? `${descriptionCharacters.slice(0, HOVER_DESCRIPTION_MAXIMUM_CHARACTERS).join("").trimEnd()}…`
      : description;
    hoverLabel.append(document.createTextNode(` : ${shortDescription}`));
  }
  return hoverLabel;
}

async function deletePoint(leafletMap, pointToDelete) {
  if (!pointToDelete) {
    return;
  }
  const confirmed = await confirmDeletion({
    title: "Supprimer ce lieu ?",
    message: `Le point « ${pointToDelete.title} » sera supprimé de la carte.`,
  });
  if (!confirmed) {
    return;
  }
  try {
    await requestJson(`/api/map/points/${pointToDelete.id}`, { method: "DELETE" });
    showToast(`Lieu « ${pointToDelete.title} » supprimé.`);
    closePointForm();
    await reloadVisiblePoints(leafletMap);
  } catch (error) {
    showStatus(error.message);
  }
}

/** Petit menu affiché dans la bulle au clic d'un point : Itinéraire / Modifier / Supprimer. */
function createPointMenu(point, leafletMap) {
  const menu = createElementWithText("div", "map-point-menu");
  menu.append(createElementWithText("strong", "map-point-menu-title", point.title));
  const actions = createElementWithText("div", "map-point-menu-actions");

  const routeButton = createButton("Itinéraire", {
    className: "button button-route button-small",
    onClick: async () => { leafletMap.closePopup(); if (await mayLeavePointForm()) routePlanner?.open(point); },
  });
  routeButton.prepend(createIcon("navigation"));
  actions.append(routeButton);

  const editButton = createButton(point.canModify ? "Modifier" : "Voir le lieu", {
    className: "button button-secondary button-small",
    onClick: async () => { leafletMap.closePopup(); if (await mayLeavePointForm()) openPointForm({ pointToEdit: point }); },
  });
  editButton.prepend(createIcon(point.canModify ? "edit" : "eye"));
  actions.append(editButton);

  if (point.canModify) {
    const deleteButton = createButton("Supprimer", {
      className: "button button-danger button-small",
      onClick: () => { leafletMap.closePopup(); void deletePoint(leafletMap, point); },
    });
    deleteButton.prepend(createIcon("trash"));
    actions.append(deleteButton);
  }
  menu.append(actions);
  return menu;
}

// --- Formulaire de création / modification ----------------------------------

/** Contenu du formulaire à son ouverture, pour savoir si quelque chose a été saisi. */
let openedPointContent = "";

function readPointContent() {
  return JSON.stringify(["title", "category", "description"].map((name) => pointForm.elements[name].value));
}

/** Vrai si rien n'est en cours de saisie, ou si l'utilisateur accepte de l'abandonner. */
async function mayLeavePointForm() {
  if (pointFormPanel.hidden || readPointContent() === openedPointContent) return true;
  return confirmAction({
    title: "Abandonner la saisie ?",
    message: "Ce que vous avez écrit pour ce lieu n'est pas enregistré.",
    confirmLabel: "Abandonner",
    cancelLabel: "Continuer la saisie",
    danger: true,
  });
}

function openPointForm({ pointToEdit = null, coordinates = null }) {
  routePlanner?.close();
  pointBeingEdited = pointToEdit;
  coordinatesOfNewPoint = coordinates;
  pointForm.reset();
  pointFormError.hidden = true;
  nearbyPanel.hidden = true;
  mapHint.hidden = true;
  // Lieu existant : le même formulaire, déjà rempli et directement modifiable
  // (en lecture seule si l'utilisateur n'en a pas le droit).
  const readOnly = Boolean(pointToEdit && !pointToEdit.canModify);
  pointFormTitle.textContent = pointToEdit ? (readOnly ? "Lieu" : "Modifier le lieu") : "Nouveau lieu";
  if (pointToEdit) {
    pointForm.elements.title.value = pointToEdit.title;
    pointForm.elements.category.value = pointToEdit.category;
    pointForm.elements.description.value = pointToEdit.description ?? "";
  }
  for (const fieldName of ["title", "category", "description"]) {
    pointForm.elements[fieldName].disabled = readOnly;
  }
  pointFormSubmitButton.hidden = readOnly;
  pointFormReadOnlyNotice.hidden = !readOnly;
  pointActions.hidden = !pointToEdit;
  pointDeleteButton.hidden = !pointToEdit?.canModify;
  const { latitude, longitude } = pointToEdit ?? coordinates;
  const author = pointToEdit?.createdByUsername ? ` - ajouté par ${pointToEdit.createdByUsername}` : "";
  pointFormCoordinates.textContent = `Position : ${latitude.toFixed(5)}, ${longitude.toFixed(5)}${author}`;
  if (!pointToEdit && selectedCategory) {
    pointForm.elements.category.value = selectedCategory; // filtre actif = catégorie proposée
  }
  openedPointContent = readPointContent();
  pointFormPanel.hidden = false;
  if (!readOnly) {
    pointForm.elements.title.focus();
  }
}

/** Nouveau lieu à cet endroit. Déjà en train d'en saisir un : seule sa position change. */
async function openNewPointForm(coordinates) {
  if (!pointFormPanel.hidden && !pointBeingEdited) {
    coordinatesOfNewPoint = coordinates;
    pointFormCoordinates.textContent = `Position : ${coordinates.latitude.toFixed(5)}, ${coordinates.longitude.toFixed(5)}`;
    return;
  }
  if (await mayLeavePointForm()) openPointForm({ coordinates });
}

function closePointForm() {
  pointFormPanel.hidden = true;
  mapHint.hidden = false;
  pointBeingEdited = null;
  coordinatesOfNewPoint = null;
}

async function savePointForm(leafletMap) {
  if (pointFormSubmitButton.disabled) return; // déjà en cours : un double clic créerait deux lieux
  const [savedPoint, savedCoordinates] = [pointBeingEdited, coordinatesOfNewPoint];
  const pointContent = {
    title: pointForm.elements.title.value,
    category: pointForm.elements.category.value,
    description: pointForm.elements.description.value,
  };
  if (!pointContent.title.trim()) {
    pointFormError.textContent = "Donnez un titre au point.";
    pointFormError.hidden = false;
    return;
  }
  pointFormSubmitButton.disabled = true;
  try {
    if (pointBeingEdited) {
      await requestJson(`/api/map/points/${pointBeingEdited.id}`, { method: "PATCH", body: pointContent });
    } else {
      await requestJson("/api/map/points", { method: "POST", body: { ...pointContent, ...coordinatesOfNewPoint } });
    }
    showToast(`Lieu « ${pointContent.title.trim()} » ${pointBeingEdited ? "modifié" : "ajouté"}.`);
    // Un autre lieu a pu être ouvert entre-temps : on ne ferme que celui qui vient d'être enregistré.
    if (pointBeingEdited === savedPoint && coordinatesOfNewPoint === savedCoordinates) closePointForm();
    await reloadVisiblePoints(leafletMap);
  } catch (error) {
    pointFormError.textContent = error.message;
    pointFormError.hidden = false;
  } finally {
    pointFormSubmitButton.disabled = false;
  }
}

// --- Ma position et points proches -----------------------------------------

function locateCurrentUser(leafletMap) {
  if (!navigator.geolocation) {
    showStatus("La géolocalisation n'est pas disponible sur cet appareil.");
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        // La position n'est transmise que pour une recherche proche ou un itinéraire.
        const currentPosition = [coords.latitude, coords.longitude];
        currentPositionMarker?.remove();
        currentPositionMarker = L.marker(currentPosition, {
          icon: createPinIcon("me"), alt: "Vous êtes ici", keyboard: false, zIndexOffset: 1000,
        })
          .bindTooltip("Vous êtes ici")
          .addTo(leafletMap);
        leafletMap.setView(currentPosition, Math.max(leafletMap.getZoom(), 15));
        showStatus("");
        resolve({ latitude: coords.latitude, longitude: coords.longitude });
      },
      () => {
        showStatus("Position introuvable : autorisez la localisation pour ce site.");
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  });
}

async function showNearbyPoints(leafletMap) {
  if (!(await mayLeavePointForm())) return;
  routePlanner.close();
  const center = currentPositionMarker?.getLatLng() ?? leafletMap.getCenter();
  const searchParameters = new URLSearchParams({ lat: center.lat.toFixed(6), lng: center.lng.toFixed(6), radius: NEARBY_RADIUS_METERS });
  try {
    const { points } = await requestJson(`/api/map/points/nearby?${searchParameters}`);
    closePointForm();
    nearbySummary.textContent = `${points.length} point(s) à moins de ${NEARBY_RADIUS_METERS / 1000} km ${currentPositionMarker ? "de vous" : "du centre de la carte"}.`;
    nearbyList.replaceChildren(
      ...points.map((point) => {
        const listItem = document.createElement("li");
        const focusButton = createButton("", {
          className: "nearby-point-button",
          onClick: async () => {
            if (!(await mayLeavePointForm())) return;
            leafletMap.setView([point.latitude, point.longitude], Math.max(leafletMap.getZoom(), 16));
            openPointForm({ pointToEdit: point });
          },
        });
        const pointText = createElementWithText("span", "nearby-point-text");
        pointText.append(
          createElementWithText("span", "nearby-point-title", point.title),
          createElementWithText("span", "nearby-point-category", CATEGORY_LABELS[point.category] ?? point.category),
        );
        focusButton.append(
          createElementWithText("span", `map-category-dot map-category-${point.category}`),
          pointText,
          createElementWithText("span", "badge", formatDistance(point.distanceMeters)),
        );
        listItem.append(focusButton);
        return listItem;
      }),
    );
    nearbyPanel.hidden = false;
  } catch (error) {
    showStatus(error.message);
  }
}

function formatDistance(distanceMeters) {
  return distanceMeters < 1000 ? `${distanceMeters} m` : `${(distanceMeters / 1000).toFixed(1)} km`;
}

// --- Démarrage ---------------------------------------------------------------

fillCategoryOptions();
try {
  const leafletMap = await createMap();
  routePlanner = createRoutePlanner({
    map: leafletMap,
    locate: () => locateCurrentUser(leafletMap),
    enabled: routingEnabled,
    closeOtherPanels: () => {
      closePointForm();
      nearbyPanel.hidden = true;
    },
  });
  let reloadTimer = null;
  leafletMap.on("moveend", () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => reloadVisiblePoints(leafletMap), 250);
  });
  leafletMap.on("click", ({ latlng }) => {
    if (routePlanner.selectStart(latlng)) return;
    openNewPointForm({ latitude: latlng.lat, longitude: L.Util.wrapNum(latlng.lng, [-180, 180], true) });
  });
  pointForm.addEventListener("submit", (submitEvent) => {
    submitEvent.preventDefault();
    savePointForm(leafletMap);
  });
  document.querySelector("[data-point-route]").addEventListener("click", async () => {
    const destination = pointBeingEdited;
    if (!(await mayLeavePointForm())) return;
    closePointForm();
    routePlanner.open(destination);
  });
  pointDeleteButton.addEventListener("click", () => deletePoint(leafletMap, pointBeingEdited));
  for (const cancelButton of document.querySelectorAll("[data-cancel-point-form]")) {
    cancelButton.addEventListener("click", closePointForm);
  }
  document.querySelector("[data-close-nearby]").addEventListener("click", () => {
    nearbyPanel.hidden = true;
  });
  document.querySelector("[data-locate-me]").addEventListener("click", () => locateCurrentUser(leafletMap));
  document.querySelector("[data-show-nearby]").addEventListener("click", () => showNearbyPoints(leafletMap));
  document.querySelector("[data-save-my-position]").addEventListener("click", async () => {
    const position = await locateCurrentUser(leafletMap);
    if (position) await openNewPointForm(position);
  });
  document.querySelector("[data-toggle-filters]").addEventListener("click", (event) => {
    event.stopPropagation();
    setFiltersPanelOpen(!document.querySelector(".map-toolbar").classList.contains("is-filters-open"));
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("[data-category-filters]")) setFiltersPanelOpen(false);
  });
  renderCategoryFilters(leafletMap);
  await fitMapToAllPoints(leafletMap);
  await reloadVisiblePoints(leafletMap);
} catch (error) {
  showStatus(`Carte indisponible : ${error.message}`);
}

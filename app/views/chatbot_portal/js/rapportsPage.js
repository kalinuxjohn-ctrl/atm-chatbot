/**
 * Rapports d'intervention — MAQUETTE (branche « rapport »).
 *
 * Ce qui est réel : la feuille, les cases, les signatures au doigt, l'impression
 * (Imprimer → Enregistrer en PDF, fait par le navigateur : rien n'est calculé ni
 * stocké côté serveur).
 *
 * Pré-remplissage réel : pendant la conversation, l'ATM-Chatbot tient à jour un
 * brouillon du rapport côté backend (app/services/chatbot/report_draft_service.py). Ici on
 * liste les conversations du technicien et on lit ce brouillon
 * (GET /api/chat/conversations/{id}/report-draft), sans nouvel appel à Claude.
 *
 * Encore simulé : l'enregistrement (plus tard : table rapport_intervention ; ici,
 * le stockage local du navigateur) et la numérotation.
 */

import { currentUserPromise } from "/shared/js/connectedPageShell.js";
import { showToast } from "/shared/js/toast.js";
import { confirmAction, confirmDeletion } from "/shared/js/confirmationDialog.js";
import { createIcon, replaceIconPlaceholders } from "/shared/js/icons.js";

const STORAGE_KEY = "rapports-maquette-v1";

// Tableaux O/N de la fiche, dans l'ordre du papier.
const CHECKLISTS = [
  { title: "Entretien Physique GAB", items: [
    ["gab_front_panel", "Nettoyage du panneau frontal"],
    ["gab_card_reader_test", "Test Lecteur de carte"],
    ["gab_printer_test", "Test Imprimante ticket"],
    ["gab_function_keys_test", "Test de touche de fonction"],
    ["gab_epp_test", "Test de l’EPP"],
    ["gab_balance_withdrawal", "Demande de solde / Retrait"],
    ["gab_anti_skimming", "Vérification Anti-Skimming"],
  ] },
  { title: "Maintenance Préventive GAB", items: [
    ["prev_pc_dusting", "Depoussiérage de l’UC et de la partie haute"],
    ["prev_photosensors", "Depoussiérage de l’ensemble des photosensor du module de distribution et double extracteur"],
    ["prev_stacker", "Entretien du stacker et des doubles extracteurs"],
    ["prev_printer", "Entretien de l’imprimante ticket"],
    ["prev_card_reader", "Entretien du card reader"],
    ["prev_gab_physical", "Entretien physique du GAB"],
  ] },
  { title: "Entretien Physique TPE", items: [
    ["tpe_cleaning", "Nettoyage des équipements"],
    ["tpe_network", "Test connection réseau"],
    ["tpe_payment", "Test de paiement"],
    ["tpe_reconciliation", "Etat réconciliation télécollecte"],
    ["tpe_battery", "Etat de la batterie"],
    ["tpe_paper", "Reserve papier imprimante"],
    ["tpe_cashier_briefing", "Breifing caissière"],
  ] },
];

const home = document.querySelector("[data-report-home]");
const editor = document.querySelector("[data-report-editor]");
const sheet = document.querySelector("[data-report-sheet]");
const list = document.querySelector("[data-report-list]");
const conversationSelect = document.querySelector("[data-report-conversation]");
const conversationField = document.querySelector("[data-report-conversation-field]");
const statusLine = document.querySelector("[data-report-status]");
const sourceLine = document.querySelector("[data-report-source]");
const legend = document.querySelector("[data-report-legend]");
const completeButton = document.querySelector("[data-report-complete]");

// API du chatbot, relayée par le gateway (il impose l'identité du technicien connecté).
const CHATBOT_API = "/atm-chatbot/app/api/chat";

let technicianName = "";
let technicianId = null;
let technicianPhone = ""; // saisi à la création du compte : case « N°TEL »
// ?conversation=12 : ouvrir directement le rapport de cette conversation (commande /rapport du chat).
const requestedConversationId = /^\d+$/.test(new URLSearchParams(window.location.search).get("conversation") ?? "")
  ? new URLSearchParams(window.location.search).get("conversation")
  : null;
let conversations = []; // { id, label, date }
let currentReport = null;
let statusTimer = 0;

/* ---------- Conversations et brouillons (API du chatbot) ---------- */
async function fetchJson(path) {
  const response = await fetch(`${CHATBOT_API}${path}`, { credentials: "same-origin", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function conversationLabel(item) {
  const when = new Date(item.updated_at);
  const date = when.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
  const time = when.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return `${date} ${time} - « ${item.title} »`;
}

function localDate(isoDateTime) {
  const when = new Date(isoDateTime);
  const pad = (value) => String(value).padStart(2, "0");
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
}

async function loadConversations() {
  conversationSelect.replaceChildren(new Option("Chargement des conversations…", ""));
  conversationSelect.disabled = true;
  try {
    if (!technicianId) throw new Error("Aucun technicien associé à ce compte");
    const page = await fetchJson(`/conversations?technician_id=${technicianId}&limit=50`);
    conversations = page.items.map((item) => ({
      id: item.conversation_id,
      label: conversationLabel(item),
      date: localDate(item.updated_at),
    }));
  } catch {
    conversations = [];
    conversationSelect.replaceChildren(new Option("Conversations indisponibles", ""));
    return;
  }
  conversationSelect.replaceChildren(
    ...(conversations.length
      ? conversations.map((conversation) => new Option(conversation.label, conversation.id))
      : [new Option("Aucune conversation avec l’ATM-Chatbot", "")]),
  );
  conversationSelect.disabled = conversations.length === 0;
}

function localTime(date) {
  return date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", hour12: false });
}

/**
 * Brouillon tenu par l'ATM-Chatbot, complété de ce que la page sait sans lui :
 * date du jour, heure de début = premier message du technicien, heure de fin = maintenant
 * (moment où le rapport est demandé), date et heure de constat = premier message.
 * Ce que le technicien a dit dans la conversation prime.
 */
function fetchDraft(conversationId) {
  return fetchJson(`/conversations/${conversationId}/report-draft?technician_id=${technicianId}`);
}

async function loadDraft(conversationId) {
  const draft = await fetchDraft(conversationId);
  const now = new Date();
  const started = draft.started_at ? new Date(draft.started_at) : null;
  const known = {
    intervention_date: localDate(now.toISOString()),
    end_time: localTime(now),
    ...(started ? {
      start_time: localTime(started),
      constat_date: localDate(started.toISOString()),
      constat_time: localTime(started),
    } : {}),
  };
  return { fields: { ...known, ...(draft.fields ?? {}) }, chatFields: draft.fields ?? {} };
}

/* ---------- Stockage (maquette : navigateur) ---------- */
function loadReports() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? [];
  } catch {
    return [];
  }
}

/** Rapports de ce technicien ; ceux d'avant cette distinction, sans propriétaire connu, restent visibles. */
function isOwnReport(report) {
  return report.technicianId == null || report.technicianId === technicianId;
}

function storeReports(reports) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(reports));
    return true;
  } catch {
    return false;
  }
}

function nextNumber(reports) {
  const year = new Date().getFullYear();
  const highest = reports
    .map((report) => report.number)
    .filter((number) => number.startsWith(`RI-${year}-`))
    .reduce((max, number) => Math.max(max, Number(number.split("-")[2]) || 0), 41);
  return `RI-${year}-${String(highest + 1).padStart(4, "0")}`;
}

function showStatus(message) {
  statusLine.textContent = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { statusLine.textContent = ""; }, 4000);
}

/* ---------- Tableaux O/N ---------- */
function buildChecklists() {
  const container = sheet.querySelector("[data-report-tables]");
  for (const checklist of CHECKLISTS) {
    const table = document.createElement("table");
    table.className = "sheet-table";
    const head = table.createTHead().insertRow();
    const yesNoHeader = document.createElement("th");
    yesNoHeader.textContent = "O/N";
    head.append(yesNoHeader);
    const title = document.createElement("th");
    title.textContent = checklist.title;
    head.append(title);
    const body = table.createTBody();
    for (const [name, label] of checklist.items) {
      const row = body.insertRow();
      const boxCell = row.insertCell();
      const box = document.createElement("input");
      box.type = "checkbox";
      box.name = name;
      box.id = `check-${name}`;
      box.setAttribute("aria-label", label);
      boxCell.append(box);
      const labelElement = document.createElement("label");
      labelElement.htmlFor = box.id;
      labelElement.textContent = label;
      row.insertCell().append(labelElement);
    }
    container.append(table);
  }
}

/* ---------- Signatures au doigt ---------- */
const signaturePads = new Map();

function setUpSignaturePad(pad) {
  const canvas = pad.querySelector("canvas");
  const context = canvas.getContext("2d");
  let drawing = false;
  let image = null; // dataURL de la signature

  function resize() {
    const ratio = window.devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.lineWidth = 2.2;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = "#0b3d91";
    if (image) draw(image);
  }

  function draw(dataUrl) {
    const picture = new Image();
    picture.onload = () => {
      if (image !== dataUrl) return; // une autre fiche a été ouverte, ou la signature effacée, entre-temps
      const { width, height } = canvas.getBoundingClientRect();
      context.drawImage(picture, 0, 0, width, height);
    };
    picture.src = dataUrl;
  }

  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    return [event.clientX - bounds.left, event.clientY - bounds.top];
  }

  canvas.addEventListener("pointerdown", (event) => {
    drawing = true;
    canvas.setPointerCapture(event.pointerId);
    context.beginPath();
    context.moveTo(...point(event));
    pad.classList.add("is-signed");
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drawing) return;
    context.lineTo(...point(event));
    context.stroke();
  });
  const stop = () => {
    if (!drawing) return;
    drawing = false;
    image = canvas.toDataURL("image/png");
  };
  canvas.addEventListener("pointerup", stop);
  canvas.addEventListener("pointercancel", stop);

  const api = {
    clear() {
      image = null;
      context.clearRect(0, 0, canvas.width, canvas.height);
      pad.classList.remove("is-signed");
    },
    value: () => image,
    set(dataUrl) {
      api.clear();
      if (!dataUrl) return;
      image = dataUrl;
      pad.classList.add("is-signed");
      draw(dataUrl);
    },
    resize,
  };
  pad.querySelector("[data-signature-clear]").addEventListener("click", async () => {
    const confirmed = await confirmDeletion({
      title: "Effacer cette signature ?",
      message: "Il faudra signer de nouveau.",
      slideLabel: "Glissez pour effacer",
    });
    if (confirmed) api.clear();
  });
  signaturePads.set(pad.dataset.signature, api);
}

/* ---------- Lire / remplir la feuille ---------- */
function readSheet() {
  const fields = {};
  for (const element of sheet.elements) {
    if (!element.name || element.classList.contains("signature-clear")) continue;
    if (element.type === "checkbox") fields[element.name] = element.checked;
    else if (element.type === "radio") { if (element.checked) fields[element.name] = element.value; }
    else fields[element.name] = element.value;
  }
  return fields;
}

function fillSheet(fields, prefilledNames = []) {
  sheet.reset();
  for (const element of sheet.elements) element.classList.remove("is-prefilled");
  for (const [name, value] of Object.entries(fields)) {
    for (const element of sheet.querySelectorAll(`[name="${name}"]`)) {
      if (element.type === "checkbox") element.checked = Boolean(value);
      else if (element.type === "radio") element.checked = element.value === value;
      else element.value = value ?? "";
      const filled = element.type === "radio" ? element.checked : Boolean(value);
      if (filled && prefilledNames.includes(name)) element.classList.add("is-prefilled");
    }
  }
  legend.hidden = prefilledNames.length === 0;
  markEmptyDates();
}

// Date/heure vide : « jj/mm/aaaa » reste en écriture normale (les vraies valeurs sont en gras).
function markEmptyDates() {
  for (const input of sheet.querySelectorAll('input[type="date"], input[type="time"]')) {
    input.classList.toggle("is-empty", !input.value);
  }
}

// Une case corrigée par le technicien n'est plus « pré-remplie ».
sheet.addEventListener("input", (event) => {
  const name = event.target.name;
  if (!name) return;
  if (event.target.matches('input[type="date"], input[type="time"]')) markEmptyDates();
  for (const element of sheet.querySelectorAll(`[name="${name}"]`)) element.classList.remove("is-prefilled");
});

/* ---------- Écrans ---------- */
function openEditor(report) {
  currentReport = report;
  sheet.querySelector("[data-report-number]").textContent = report.number;
  sheet.querySelector("[data-technician-signatory]").textContent = report.fields.technician_name || toUpperCaseName(technicianName);
  fillSheet(report.fields, report.prefilled ?? []);
  sourceLine.textContent = report.conversationLabel
    ? `Pré-rempli depuis la conversation : ${report.conversationLabel}`
    : "Rapport vierge";
  completeButton.hidden = !(report.id && report.conversationId);
  home.hidden = true;
  editor.hidden = false;
  window.scrollTo({ top: 0 });
  for (const pad of signaturePads.values()) {
    pad.clear(); // la signature de la fiche précédente ne doit pas être redessinée
    pad.resize();
  }
  signaturePads.get("client").set(report.signatures?.client);
  signaturePads.get("technician").set(report.signatures?.technician);
  savedContent = readContent();
}

/** Contenu de la fiche au dernier enregistrement (ou à l'ouverture). */
let savedContent = "";

function readContent() {
  return JSON.stringify([readSheet(), signaturePads.get("client").value() ?? null, signaturePads.get("technician").value() ?? null]);
}

const hasUnsavedChanges = () => Boolean(currentReport) && readContent() !== savedContent;

window.addEventListener("beforeunload", (event) => {
  if (hasUnsavedChanges()) event.preventDefault();
});

async function leaveEditor() {
  if (hasUnsavedChanges() && !(await confirmAction({
    title: "Quitter sans enregistrer ?",
    message: "Les modifications de ce rapport seront perdues.",
    confirmLabel: "Quitter sans enregistrer",
    cancelLabel: "Continuer le rapport",
    danger: true,
  }))) return;
  showHome();
}

function showHome() {
  editor.hidden = true;
  home.hidden = false;
  currentReport = null;
  renderList();
}

async function createReport() {
  const reports = loadReports();
  const fromConversation = sheetStartChoice() === "conversation";
  const conversation = fromConversation
    ? conversations.find((item) => String(item.id) === conversationSelect.value)
    : null;
  if (fromConversation && !conversation) {
    showStatus("Choisissez une conversation, ou partez d’un rapport vierge.");
    return;
  }
  let draft = {};
  let chatFields = null;
  if (conversation) {
    const button = document.querySelector("[data-report-create]");
    button.disabled = true;
    try {
      ({ fields: draft, chatFields } = await loadDraft(conversation.id));
    } catch {
      showStatus("Impossible de lire ce que l’ATM-Chatbot a retenu de cette conversation. Réessayez.");
      return;
    } finally {
      button.disabled = false;
    }
  }
  const base = {
    // Nom du technicien en majuscules, comme sur une fiche papier.
    technician_name: toUpperCaseName(technicianName),
    // Rapport tiré d'une conversation : « RAS » (rien à signaler) tant que l'ATM-Chatbot n'a aucune
    // recommandation à écrire (sa propre valeur, dans draft, passe devant).
    ...(conversation ? { recommendations: "RAS" } : {}),
    city_site: "Yaoundé",
    ...(technicianPhone ? { phone: technicianPhone } : {}),
    intervention_date: conversation?.date ?? localDate(new Date().toISOString()),
  };
  openEditor({
    id: null,
    number: nextNumber(reports),
    conversationId: conversation?.id ?? null,
    conversationLabel: conversation?.label ?? null,
    fields: { ...base, ...draft },
    prefilled: Object.keys(draft),
    chatFields, // ce que la conversation disait à ce moment : pour ne compléter qu'avec la suite
    signatures: {},
  });
}

function saveReport() {
  const reports = loadReports();
  const fields = readSheet();
  const stillPrefilled = [...sheet.querySelectorAll(".is-prefilled")].map((element) => element.name);
  const saved = {
    ...currentReport,
    id: currentReport.id ?? Date.now(),
    technicianId: currentReport.technicianId ?? technicianId,
    // Numéro pris entre-temps par une autre fiche (deux onglets) : le suivant.
    number: reports.some((report) => report.id !== currentReport.id && report.number === currentReport.number)
      && currentReport.id === null ? nextNumber(reports) : currentReport.number,
    fields,
    prefilled: [...new Set(stillPrefilled)],
    signatures: {
      client: signaturePads.get("client").value(),
      technician: signaturePads.get("technician").value(),
    },
    updatedAt: new Date().toISOString(),
  };
  const index = reports.findIndex((report) => report.id === saved.id);
  if (index >= 0) reports[index] = saved;
  else reports.unshift(saved);
  if (!storeReports(reports)) {
    showStatus("Enregistrement impossible dans ce navigateur (maquette).");
    return;
  }
  currentReport = saved;
  completeButton.hidden = !saved.conversationId;
  savedContent = readContent();
  sheet.querySelector("[data-report-number]").textContent = saved.number;
  showToast(`Rapport ${saved.number} enregistré.`);
}

/**
 * Ajoute à un rapport enregistré ce que le technicien a dit DEPUIS dans la conversation.
 * Une case est remplie si elle est vide, ou si elle contient encore le texte mis par
 * l'ATM-Chatbot (jamais retouché). Ce que le technicien a écrit n'est jamais modifié ;
 * une case qu'il a vidée le reste, sauf si la conversation dit autre chose depuis.
 */
async function completeFromConversation() {
  const report = currentReport;
  completeButton.disabled = true;
  let chatFields;
  try {
    chatFields = (await fetchDraft(report.conversationId)).fields ?? {};
  } catch {
    showStatus("Impossible de lire la suite de la conversation. Réessayez.");
    return;
  } finally {
    completeButton.disabled = false;
  }
  if (currentReport !== report) return; // une autre fiche a été ouverte entre-temps
  let completedCount = 0;
  for (const [name, value] of Object.entries(chatFields)) {
    if (report.chatFields && report.chatFields[name] === value) continue; // déjà connu à la création
    const elements = [...sheet.querySelectorAll(`[name="${name}"]`)];
    if (elements.length === 0) continue;
    const isChoice = elements[0].type === "radio" || elements[0].type === "checkbox";
    const isEmpty = isChoice ? !elements.some((element) => element.checked) : !elements[0].value.trim();
    const isUntouched = elements.some((element) => element.classList.contains("is-prefilled"))
      || (name === "recommendations" && elements[0].value === "RAS"); // valeur mise d'office par la page
    if (!isEmpty && !isUntouched) continue;
    const changed = elements.filter((element) => (element.type === "checkbox" ? element.checked !== Boolean(value)
      : element.type === "radio" ? element.checked !== (element.value === value) : element.value !== String(value)));
    if (changed.length === 0) continue;
    for (const element of elements) {
      if (element.type === "checkbox") element.checked = Boolean(value);
      else if (element.type === "radio") element.checked = element.value === value;
      else element.value = value;
      element.classList.toggle("is-prefilled", element.type !== "radio" || element.checked);
    }
    completedCount += 1;
  }
  report.chatFields = chatFields;
  markEmptyDates();
  if (completedCount) legend.hidden = false;
  showStatus(completedCount
    ? `${completedCount} case${completedCount > 1 ? "s complétées" : " complétée"} : vérifiez, puis enregistrez.`
    : "Rien de nouveau à ajouter depuis la conversation.");
}

function sheetStartChoice() {
  return document.querySelector('input[name="report-start"]:checked').value;
}

function renderList() {
  list.replaceChildren();
  const reports = loadReports().filter(isOwnReport);
  if (reports.length === 0) {
    const empty = document.createElement("li");
    empty.className = "report-list-empty";
    empty.textContent = "Aucun rapport pour le moment. Créez-en un ci-dessus.";
    list.append(empty);
    return;
  }
  for (const report of reports) {
    const item = document.createElement("li");
    item.className = "report-list-item";
    const number = document.createElement("span");
    number.className = "report-list-number";
    number.textContent = report.number;

    const main = document.createElement("div");
    main.className = "report-list-main";
    const title = document.createElement("strong");
    const where = [report.fields.client, report.fields.point_of_sale, report.fields.city_site].filter(Boolean).join(" · ");
    title.textContent = where || report.fields.device_model || "Client non renseigné";
    const meta = document.createElement("span");
    meta.className = "report-list-meta";
    const date = report.fields.intervention_date
      ? new Date(`${report.fields.intervention_date}T00:00`).toLocaleDateString("fr-FR")
      : "Date ?";
    const pill = document.createElement("span");
    const resolution = report.fields.resolution;
    pill.className = `report-status-pill ${resolution === "ok" ? "is-ok" : resolution === "ko" ? "is-ko" : "is-draft"}`;
    pill.textContent = resolution === "ok" ? "Résolu" : resolution === "ko" ? "Non résolu" : "Statut à remplir";
    const origin = document.createElement("span");
    origin.textContent = report.conversationLabel ? "Depuis une conversation" : "Rapport vierge";
    meta.append(date, pill, origin);
    main.append(title, meta);

    const open = document.createElement("button");
    open.type = "button";
    open.className = "button button-secondary button-small";
    open.append(createIcon("eye"), " Ouvrir");
    open.addEventListener("click", () => openEditor(report));
    item.append(number, main, open);
    list.append(item);
  }
  replaceIconPlaceholders(list);
}

/* ---------- Démarrage ---------- */
buildChecklists();
for (const pad of document.querySelectorAll("[data-signature]")) setUpSignaturePad(pad);

for (const radio of document.querySelectorAll('input[name="report-start"]')) {
  radio.addEventListener("change", () => { conversationField.hidden = sheetStartChoice() !== "conversation"; });
}

document.querySelector("[data-report-create]").addEventListener("click", createReport);
document.querySelector("[data-report-back]").addEventListener("click", leaveEditor);
document.querySelector("[data-report-save]").addEventListener("click", saveReport);
document.querySelector("[data-report-print]").addEventListener("click", () => window.print());
completeButton.addEventListener("click", completeFromConversation);

/* ---------- Nom du fichier PDF ---------- */
function toUpperCaseName(name) {
  return (name || "").toLocaleUpperCase("fr-FR");
}

/** Morceau de nom de fichier : sans accents ni caractères spéciaux, espaces remplacés par « - ». */
function toFileNamePart(text) {
  return (text || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** intervention_<date>_<lieu>_<client> : le navigateur propose le titre de la page comme nom du PDF. */
function buildReportFileName(fields) {
  const place = fields.point_of_sale || fields.city_site;
  const parts = ["intervention", fields.intervention_date, place, fields.client].map(toFileNamePart).filter(Boolean);
  return parts.join("_");
}

const pageTitle = document.title;
window.addEventListener("beforeprint", () => {
  if (!editor.hidden) document.title = buildReportFileName(readSheet());
});
window.addEventListener("afterprint", () => { document.title = pageTitle; });

// Date/heure vides : le navigateur affiche « jj/mm/aaaa » ; on le cache sur le papier.
window.addEventListener("beforeprint", markEmptyDates);

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { for (const pad of signaturePads.values()) pad.resize(); }, 150);
});

currentUserPromise.then((user) => {
  technicianName = user?.fullName || user?.username || "";
  technicianId = user?.technicianId ?? null;
  technicianPhone = user?.phone || "";
}).catch(() => {}).finally(async () => {
  renderList(); // le technicien est connu : seulement ses rapports
  await loadConversations();
  if (requestedConversationId) await openConversationReport(requestedConversationId);
});

replaceIconPlaceholders();

/* ---------- Rapport d'une conversation précise (?conversation=…), ex. /rapport dans le chat ---------- */
/**
 * Ouvre le rapport déjà enregistré pour cette conversation (pour retrouver ses corrections),
 * sinon en crée un nouveau, pré-rempli à partir du brouillon de l'ATM-Chatbot.
 */
async function openConversationReport(conversationId) {
  const saved = loadReports().filter(isOwnReport).find((report) => String(report.conversationId) === String(conversationId));
  if (saved) {
    openEditor(saved);
    return;
  }
  if (!conversations.some((item) => String(item.id) === String(conversationId))) {
    conversations.push({ id: Number(conversationId), label: `Conversation n° ${conversationId}`, date: localDate(new Date().toISOString()) });
    conversationSelect.append(new Option(`Conversation n° ${conversationId}`, conversationId));
    conversationSelect.disabled = false;
  }
  document.querySelector('input[name="report-start"][value="conversation"]').checked = true;
  conversationSelect.value = String(conversationId);
  await createReport();
}

// Dans une iframe (chat) : la page indique sa hauteur pour être affichée sans barre de défilement.
if (document.documentElement.classList.contains("is-embedded-page")) {
  const reportHeight = () => window.parent.postMessage(
    { type: "atm-chatbot:report-height", height: Math.ceil(document.documentElement.scrollHeight) },
    window.location.origin,
  );
  new ResizeObserver(reportHeight).observe(document.body);
  window.addEventListener("load", reportHeight);
}

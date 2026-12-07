/**
 * Rapports d'intervention — MAQUETTE (branche « rapport »).
 *
 * Ce qui est réel : la feuille, les cases, les signatures au doigt, l'impression
 * (Imprimer → Enregistrer en PDF, fait par le navigateur : rien n'est calculé ni
 * stocké côté serveur).
 *
 * Ce qui est simulé : la liste des conversations et le pré-remplissage (plus tard :
 * un seul appel Claude qui renvoie les champs), l'enregistrement (plus tard : table
 * rapport_intervention ; ici, le stockage local du navigateur) et la numérotation.
 */

import { currentUserPromise } from "/shared/js/connectedPageShell.js";
import { replaceIconPlaceholders } from "/shared/js/icons.js";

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

// Conversations fictives et ce que l'ATM-Chatbot en tirerait (sans rien inventer :
// client, site, heures restent vides car jamais dits dans la conversation).
const DEMO_CONVERSATIONS = [
  {
    id: 101,
    label: "Aujourd’hui 09:12 — « le GAB avale les cartes »",
    date: "2026-12-07",
    fields: {
      device_model: "NCR SelfServ 22",
      incident: "oui",
      fault_card_reader: true,
      category_hardware: true,
      fault_code: "CR-019",
      op_curative: true,
      gab_card_reader_test: true,
      gab_balance_withdrawal: true,
      curative: "Carte avalée à chaque insertion. Nettoyage du lecteur de carte et des capteurs, remplacement de la courroie d’entraînement. Test de retrait concluant.",
      resolution: "ok",
      part_1_name: "Courroie d’entraînement lecteur de carte",
      recommendations: "Nettoyer le lecteur de carte à chaque passage préventif.",
    },
  },
  {
    id: 98,
    label: "Hier 15:40 — « TPE n’imprime plus le ticket »",
    date: "2026-12-06",
    fields: {
      device_model: "Ingenico Move 5000",
      incident: "oui",
      fault_printer: true,
      category_hardware: true,
      op_curative: true,
      tpe_paper: true,
      tpe_payment: true,
      curative: "Ticket blanc à l’impression. Rouleau changé (mauvais sens), tête d’impression nettoyée. Le défaut persiste : tête d’impression à remplacer.",
      resolution: "ko",
      recommendations: "Commander une tête d’impression et repasser.",
    },
  },
  {
    id: 95,
    label: "04/12 10:05 — « billets rejetés au distributeur »",
    date: "2026-12-04",
    fields: {
      incident: "oui",
      fault_cmd: true,
      category_hardware: true,
      op_curative: true,
      prev_photosensors: true,
      prev_stacker: true,
      curative: "Beaucoup de rejets de billets. Dépoussiérage des capteurs du module de distribution et du double extracteur. Rejets revenus à la normale après 20 retraits de test.",
      resolution: "ok",
    },
  },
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

let technicianName = "";
let currentReport = null;
let statusTimer = 0;

/* ---------- Stockage (maquette : navigateur) ---------- */
function loadReports() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? [];
  } catch {
    return [];
  }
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
    head.innerHTML = "<th>O/N</th>";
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
  pad.querySelector("[data-signature-clear]").addEventListener("click", api.clear);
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
}

// Une case corrigée par le technicien n'est plus « pré-remplie ».
sheet.addEventListener("input", (event) => {
  const name = event.target.name;
  if (!name) return;
  for (const element of sheet.querySelectorAll(`[name="${name}"]`)) element.classList.remove("is-prefilled");
});

/* ---------- Écrans ---------- */
function openEditor(report) {
  currentReport = report;
  sheet.querySelector("[data-report-number]").textContent = report.number;
  sheet.querySelector("[data-technician-signatory]").textContent = report.fields.technician_name || technicianName;
  fillSheet(report.fields, report.prefilled ?? []);
  sourceLine.textContent = report.conversationLabel
    ? `Pré-rempli depuis la conversation : ${report.conversationLabel}`
    : "Rapport vierge";
  home.hidden = true;
  editor.hidden = false;
  window.scrollTo({ top: 0 });
  for (const pad of signaturePads.values()) pad.resize();
  signaturePads.get("client").set(report.signatures?.client);
  signaturePads.get("technician").set(report.signatures?.technician);
}

function showHome() {
  editor.hidden = true;
  home.hidden = false;
  currentReport = null;
  renderList();
}

function createReport() {
  const reports = loadReports();
  const fromConversation = sheetStartChoice() === "conversation";
  const conversation = fromConversation
    ? DEMO_CONVERSATIONS.find((item) => String(item.id) === conversationSelect.value)
    : null;
  const base = {
    technician_name: technicianName,
    city_site: "Yaoundé",
    intervention_date: conversation?.date ?? new Date().toISOString().slice(0, 10),
  };
  openEditor({
    id: null,
    number: nextNumber(reports),
    conversationId: conversation?.id ?? null,
    conversationLabel: conversation?.label ?? null,
    fields: { ...base, ...(conversation?.fields ?? {}) },
    prefilled: conversation ? Object.keys(conversation.fields) : [],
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
  currentReport = saved;
  showStatus(storeReports(reports)
    ? `Rapport ${saved.number} enregistré.`
    : "Enregistrement impossible dans ce navigateur (maquette).");
}

function sheetStartChoice() {
  return document.querySelector('input[name="report-start"]:checked').value;
}

function renderList() {
  list.replaceChildren();
  const reports = loadReports();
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
    open.innerHTML = '<span data-icon="edit"></span> Ouvrir';
    open.addEventListener("click", () => openEditor(report));
    item.append(number, main, open);
    list.append(item);
  }
  replaceIconPlaceholders(list);
}

/* ---------- Démarrage ---------- */
buildChecklists();
for (const pad of document.querySelectorAll("[data-signature]")) setUpSignaturePad(pad);

for (const conversation of DEMO_CONVERSATIONS) {
  conversationSelect.append(new Option(conversation.label, conversation.id));
}
for (const radio of document.querySelectorAll('input[name="report-start"]')) {
  radio.addEventListener("change", () => { conversationField.hidden = sheetStartChoice() !== "conversation"; });
}

document.querySelector("[data-report-create]").addEventListener("click", createReport);
document.querySelector("[data-report-back]").addEventListener("click", showHome);
document.querySelector("[data-report-save]").addEventListener("click", saveReport);
document.querySelector("[data-report-print]").addEventListener("click", () => window.print());

// Date/heure vides : le navigateur affiche « jj/mm/aaaa » ; on le cache sur le papier.
window.addEventListener("beforeprint", () => {
  for (const input of sheet.querySelectorAll('input[type="date"], input[type="time"]')) {
    input.classList.toggle("is-empty", !input.value);
  }
});

let resizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { for (const pad of signaturePads.values()) pad.resize(); }, 150);
});

currentUserPromise.then((user) => {
  technicianName = user?.fullName || user?.username || "";
}).catch(() => {});

replaceIconPlaceholders();
renderList();

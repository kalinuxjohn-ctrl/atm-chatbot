"""
Brouillon du rapport d'intervention, tenu à jour pendant la conversation.

À chaque message, l'appel de compréhension (message_understanding_service)
reçoit le brouillon actuel dans le dernier message et renvoie, dans
"report_updates", UNIQUEMENT les cases à changer : [] si rien ne change.
Le backend vérifie chaque mise à jour et la fusionne dans le contexte de la
conversation (context["report_draft"]) ; la page Rapports n'a plus qu'à lire
ce brouillon (GET /api/chat/conversations/{id}/report-draft).

Valeur vide ("") : la case est vidée (correction du technicien). Une case
absente du brouillon n'est pas remplie.

REPORT_FIELDS est la seule liste des cases : elle donne l'énumération du
schéma JSON, la consigne (texte FIXE, mis en cache par Claude) et les règles
de vérification. Les noms sont ceux des champs de la fiche
(main-app/gateway/html/atm-chatbot/rapports.html et rapportsPage.js).
Le nom du technicien et la date d'intervention sont remplis par la page,
pas par Claude.
"""

from __future__ import annotations

import json
import re

from app.core.tracing import trace

# (nom, type, libellé sur la fiche). Types :
#   text      texte libre ;        long  texte de plusieurs phrases ;
#   check     case à cocher ("oui" coche, "" décoche) ;
#   yes_no    "oui" | "non" ;      ok_ko "ok" | "ko" ;
#   date      AAAA-MM-JJ ;         time  HH:MM.
REPORT_FIELDS: tuple[tuple[str, str, str], ...] = (
    ("constat_date", "date", "Date de constat de la panne"),
    ("constat_time", "time", "Heure de constat de la panne"),
    ("client", "text", "Client (banque ou enseigne)"),
    ("city_site", "text", "Ville / site"),
    ("point_of_sale", "text", "Point de vente / agence"),
    ("phone", "text", "N° de téléphone du site"),
    ("device_model", "text", "Matériel : classe et modèle (ex. NCR SelfServ 22)"),
    ("serial_number", "text", "N° de série de l'appareil"),
    ("incident", "yes_no", "Y a-t-il eu un incident (panne) ?"),
    ("fault_cmd", "check", "Défaut CMD (module de distribution des billets)"),
    ("fault_printer", "check", "Défaut imprimante ticket"),
    ("fault_card_reader", "check", "Défaut lecteur de carte"),
    ("fault_epp", "check", "Défaut EPP (clavier code)"),
    ("fault_pc", "check", "Défaut PC"),
    ("fault_system", "check", "Défaut système (logiciel)"),
    ("fault_power", "check", "Défaut alimentation"),
    ("fault_function_key", "check", "Défaut touche de fonction"),
    ("fault_other", "text", "Autre défaut (en quelques mots)"),
    ("category_hardware", "check", "Catégorie de panne : matériel"),
    ("category_software", "check", "Catégorie de panne : logiciel"),
    ("fault_code", "text", "Code panne affiché"),
    ("travel_duration", "text", "Durée du déplacement (ex. 45 min)"),
    ("arrival_time", "time", "Heure d'arrivée sur le site"),
    ("start_time", "time", "Heure de début de l'intervention"),
    ("end_time", "time", "Heure de fin de l'intervention"),
    ("departure_time", "time", "Heure de départ du site"),
    ("op_physical", "check", "Opération : entretien physique"),
    ("op_preventive", "check", "Opération : maintenance préventive"),
    ("op_curative", "check", "Opération : maintenance curative (réparation d'une panne)"),
    ("op_evolutive", "check", "Opération : maintenance évolutive (mise à jour, ajout)"),
    ("curative", "long", "Maintenance curative : panne constatée et actions faites, dans l'ordre"),
    ("resolution", "ok_ko", "Résultat : problème réglé (ok) ou non (ko)"),
    ("code_after_repair", "text", "Code affiché après la réparation"),
    ("evolutive", "long", "Maintenance évolutive : ce qui a été mis à jour ou ajouté"),
    ("other_comment", "long", "Autre commentaire"),
    ("part_1_name", "text", "Pièce remplacée n°1 : nom"),
    ("part_1_pn", "text", "Pièce remplacée n°1 : P/N (référence)"),
    ("part_2_name", "text", "Pièce remplacée n°2 : nom"),
    ("part_2_pn", "text", "Pièce remplacée n°2 : P/N"),
    ("part_3_name", "text", "Pièce remplacée n°3 : nom"),
    ("part_3_pn", "text", "Pièce remplacée n°3 : P/N"),
    ("power_ups", "ok_ko", "Alimentation par onduleur"),
    ("power_ups_generator", "ok_ko", "Alimentation onduleur + groupe électrogène"),
    ("power_direct", "ok_ko", "Alimentation directe"),
    ("recommendations", "long", "Recommandations pour la suite"),
    # Tableaux O/N : cocher seulement ce que le technicien dit avoir fait ou testé.
    ("gab_front_panel", "check", "GAB, entretien physique : nettoyage du panneau frontal"),
    ("gab_card_reader_test", "check", "GAB, entretien physique : test du lecteur de carte"),
    ("gab_printer_test", "check", "GAB, entretien physique : test de l'imprimante ticket"),
    ("gab_function_keys_test", "check", "GAB, entretien physique : test des touches de fonction"),
    ("gab_epp_test", "check", "GAB, entretien physique : test de l'EPP"),
    ("gab_balance_withdrawal", "check", "GAB, entretien physique : demande de solde / retrait de test"),
    ("gab_anti_skimming", "check", "GAB, entretien physique : vérification anti-skimming"),
    ("prev_pc_dusting", "check", "GAB, préventive : dépoussiérage de l'UC et de la partie haute"),
    ("prev_photosensors", "check", "GAB, préventive : dépoussiérage des photosensors du module de distribution et du double extracteur"),
    ("prev_stacker", "check", "GAB, préventive : entretien du stacker et des doubles extracteurs"),
    ("prev_printer", "check", "GAB, préventive : entretien de l'imprimante ticket"),
    ("prev_card_reader", "check", "GAB, préventive : entretien du lecteur de carte"),
    ("prev_gab_physical", "check", "GAB, préventive : entretien physique du GAB"),
    ("tpe_cleaning", "check", "TPE : nettoyage des équipements"),
    ("tpe_network", "check", "TPE : test de connexion réseau"),
    ("tpe_payment", "check", "TPE : test de paiement"),
    ("tpe_reconciliation", "check", "TPE : état de la réconciliation / télécollecte"),
    ("tpe_battery", "check", "TPE : état de la batterie"),
    ("tpe_paper", "check", "TPE : réserve de papier de l'imprimante"),
    ("tpe_cashier_briefing", "check", "TPE : briefing de la caissière"),
)

REPORT_FIELD_NAMES: tuple[str, ...] = tuple(name for name, _, _ in REPORT_FIELDS)
_FIELD_KINDS = {name: kind for name, kind, _ in REPORT_FIELDS}

_KIND_HINTS = {
    "text": "texte",
    "long": "texte, quelques phrases",
    "check": '"oui" pour cocher',
    "yes_no": '"oui" ou "non"',
    "ok_ko": '"ok" ou "ko"',
    "date": "AAAA-MM-JJ",
    "time": "HH:MM",
}

_MAX_TEXT_LENGTH = {"text": 200, "long": 2000}
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def prompt_field_list() -> str:
    """Liste des cases pour la consigne système (texte fixe : mis en cache)."""
    return "\n".join(f"- {name} : {label} ({_KIND_HINTS[kind]})" for name, kind, label in REPORT_FIELDS)


def format_draft_for_prompt(draft: dict | None) -> str:
    """Brouillon actuel, compact et trié (même brouillon -> même texte)."""
    if not draft:
        return "vide (aucune case remplie)"
    shown = {name: ("oui" if value is True else value) for name, value in draft.items()}
    return json.dumps(shown, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _normalize(kind: str, value: str) -> str | bool | None:
    """Valeur à stocker, "" pour vider la case, ou None si la valeur est invalide."""
    value = " ".join(value.split()) if kind != "long" else value.strip()
    if value == "":
        return ""
    lowered = value.casefold()
    if kind == "check":
        if lowered in {"oui", "true", "o", "x"}:
            return True
        return "" if lowered in {"non", "false", "n"} else None
    if kind == "yes_no":
        return lowered if lowered in {"oui", "non"} else None
    if kind == "ok_ko":
        return lowered if lowered in {"ok", "ko"} else None
    if kind == "date":
        return value if _DATE.match(value) else None
    if kind == "time":
        if re.match(r"^\d:[0-5]\d$", value):
            value = f"0{value}"
        return value if _TIME.match(value) else None
    return value[: _MAX_TEXT_LENGTH[kind]]


# Cases déduites par le backend, sans demander au LLM : un défaut d'un composant matériel
# coche « Matériel », un défaut système coche « Logiciel », et tout défaut vaut incident = oui.
_HARDWARE_FAULTS = (
    "fault_cmd", "fault_printer", "fault_card_reader", "fault_epp",
    "fault_pc", "fault_power", "fault_function_key",
)


_REPLACED_PART_NAME_FIELDS = ("part_1_name", "part_2_name", "part_3_name")


def _has_replaced_part_containing(draft: dict, word: str) -> bool:
    return any(word in str(draft.get(name) or "").casefold() for name in _REPLACED_PART_NAME_FIELDS)


def with_derived_fields(draft: dict, device_type: str | None = None) -> dict:
    """
    Brouillon complété des cases qui découlent d'autres cases (jamais décochées ici).
    Filet de sécurité quand Claude oublie une case évidente : sur un TPE, une batterie remplacée
    coche « État de la batterie » et « Défaut alimentation » (un TPE est alimenté par sa batterie).
    """
    derived = dict(draft)
    if device_type == "tpe" and _has_replaced_part_containing(derived, "batterie"):
        derived["tpe_battery"] = True
        derived["fault_power"] = True
    if any(derived.get(name) is True for name in _HARDWARE_FAULTS):
        derived["category_hardware"] = True
    if derived.get("fault_system") is True:
        derived["category_software"] = True
    if "incident" not in derived and (
        any(derived.get(name) is True for name in (*_HARDWARE_FAULTS, "fault_system")) or derived.get("fault_other")
    ):
        derived["incident"] = "oui"
    return derived


def apply_updates(context: dict, updates: list) -> int:
    """
    Fusionne les mises à jour du LLM dans context["report_draft"]. Renvoie le
    nombre de cases modifiées. Une mise à jour invalide (case inconnue,
    valeur hors format) est ignorée et tracée, sans bloquer le message.
    Les valeurs ne sont jamais journalisées : elles viennent du technicien.
    """
    if not updates:
        return 0
    draft = dict(context.get("report_draft") or {})
    changed, rejected = 0, []
    for update in updates:
        name = getattr(update, "field", None)
        raw_value = getattr(update, "value", None)
        kind = _FIELD_KINDS.get(name)
        if kind is None or not isinstance(raw_value, str):
            rejected.append(name)
            continue
        value = _normalize(kind, raw_value)
        if value is None:
            rejected.append(name)
            continue
        if value == "":
            if draft.pop(name, None) is not None:
                changed += 1
        elif draft.get(name) != value:
            draft[name] = value
            changed += 1
    draft = with_derived_fields(draft, context.get("device_type"))
    if draft:
        context["report_draft"] = draft
    else:
        context.pop("report_draft", None)
    trace(
        "REPORT", "Brouillon du rapport mis à jour",
        update_count=len(updates), changed_count=changed,
        rejected_fields=rejected, filled_count=len(draft),
    )
    return changed

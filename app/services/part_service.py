"""
Pièces et où les trouver dans l'appareil.

Une pièce est saisie avec son nom, son emplacement dans l'appareil et des
photos qui montrent cet emplacement :
- dans un ajout d'intervention (contenu JSON de ajout_intervention, clé "parts") ;
- dans une proposition de solution du technicien (colonne parts, migration 0033).

Le chatbot les reçoit avec chaque cas retrouvé : il cite l'emplacement à
l'étape qui en a besoin et place la photo ([image:N]) juste après. Pour une
question de suivi (« elle est où cette pièce ? »), les photos de la pièce
nommée dans la réponse sont ajoutées sous la ligne qui la cite.
"""

from __future__ import annotations

import re
import unicodedata

from sqlalchemy.orm import Session

from app.core.tracing import trace
from app.models.image import Image
from app.models.intervention_add import InterventionAdd
from app.models.solution_proposal import SolutionProposal

IMAGE_MARKER = re.compile(r"\[image:(\d+)\]")


def parts_of_interventions(db: Session, intervention_ids: list[int]) -> dict[int, list[dict]]:
    """
    {intervention: [{"name", "location", "images": [{"image_id", "caption"}]}]}.
    Pièces de l'ajout qui a créé l'intervention, puis celles des propositions
    approuvées rattachées à ce cas. Seules les photos publiées sont gardées.
    """
    ids = list(dict.fromkeys(i for i in intervention_ids if i))
    result: dict[int, list[dict]] = {intervention_id: [] for intervention_id in ids}
    if not ids:
        return result
    raw: list[tuple[int, dict]] = []
    for add in db.query(InterventionAdd).filter(InterventionAdd.created_intervention_id.in_(ids)).all():
        raw.extend((add.created_intervention_id, part) for part in (add.content or {}).get("parts") or [])
    for proposal in (
        db.query(SolutionProposal)
        .filter(SolutionProposal.intervention_id.in_(ids), SolutionProposal.status == "approved")
        .order_by(SolutionProposal.proposal_id)
        .all()
    ):
        raw.extend((proposal.intervention_id, part) for part in proposal.parts or [])

    raw = [(i, part) for i, part in raw if isinstance(part, dict) and part.get("name") and part.get("location")]
    image_ids = {image_id for _, part in raw for image_id in part.get("image_ids") or []}
    published = {
        image.image_id: image
        for image in db.query(Image).filter(Image.image_id.in_(image_ids), Image.status == "published").all()
    } if image_ids else {}
    for intervention_id, part in raw:
        result[intervention_id].append({
            "name": part["name"],
            "location": part["location"],
            "images": [
                {"image_id": image_id, "caption": published[image_id].caption}
                for image_id in part.get("image_ids") or [] if image_id in published
            ],
        })
    return result


def _normalized(value: str) -> str:
    value = unicodedata.normalize("NFKD", value or "").encode("ascii", "ignore").decode("ascii")
    return " ".join(re.sub(r"[^a-z0-9]+", " ", value.lower()).split())


def place_part_images(reply: str, parts: list[dict]) -> tuple[str, list[dict]]:
    """
    Réponse de suivi (sans nouvelle recherche) : pour chaque pièce avec photos
    nommée dans la réponse, ses photos sont placées sous la première ligne qui
    la cite (sauf si elles y sont déjà). Renvoie le texte et les images ajoutées.
    """
    already = {int(number) for number in IMAGE_MARKER.findall(reply)}
    lines = reply.split("\n")
    normalized_lines = [_normalized(line) for line in lines]
    insert_after: dict[int, list[dict]] = {}
    added: list[dict] = []
    for part in parts:
        images = [image for image in part.get("images") or [] if image["image_id"] not in already]
        name = _normalized(part.get("name", ""))
        if not images or not name:
            continue
        line_index = next((index for index, line in enumerate(normalized_lines) if name in line), None)
        if line_index is None:
            continue
        for image in images:
            already.add(image["image_id"])
            entry = {**image, "kind": "part", "label": part["name"]}
            insert_after.setdefault(line_index, []).append(entry)
            added.append(entry)
    if not added:
        return reply, []
    output: list[str] = []
    for index, line in enumerate(lines):
        output.append(line)
        if index in insert_after:
            output.append(" ".join(f"[image:{image['image_id']}]" for image in insert_after[index]))
    trace("IMAGES", "Photos d'emplacement de pièces ajoutées à la réponse", image_count=len(added))
    return "\n".join(output), added

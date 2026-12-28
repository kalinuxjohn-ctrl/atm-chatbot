"""
Importer tous les modèles ici garantit qu'ils sont tous enregistrés auprès
de SQLAlchemy avant qu'une relationship() ne cherche à résoudre un nom de
classe passé en chaîne (ex: relationship("Intervention", ...)) -- sans ça,
on peut obtenir une erreur "class not found" selon l'ordre d'import.
"""

from app.models.chatbot.technician import Technician
from app.models.chatbot.device import Manufacturer, DeviceModel, DeviceModelVersion, Device
from app.models.chatbot.catalog import Component, Symptom, Action, SymptomActionOutcomeStats
from app.models.chatbot.intervention import Intervention, InterventionSymptom, InterventionAction, Diagnosis
from app.models.chatbot.fault import Fault, ErrorCode
from app.models.chatbot.conversation import Conversation, ConversationMessage, ConversationContext
from app.models.chatbot.solution_proposal import SolutionProposal
from app.models.chatbot.intervention_add import InterventionAdd
from app.models.chatbot.usual_problem import UsualProblem
from app.models.chatbot.image import Image, SymptomImage, ActionImage
from app.models.chatbot.claude_access_setting import ClaudeAccessSetting

__all__ = [
    "Technician",
    "Manufacturer",
    "DeviceModel",
    "DeviceModelVersion",
    "Device",
    "Component",
    "Symptom",
    "Action",
    "SymptomActionOutcomeStats",
    "Intervention",
    "InterventionSymptom",
    "InterventionAction",
    "Fault",
    "ErrorCode",
    "Diagnosis",
    "Conversation",
    "ConversationMessage",
    "ConversationContext",
    "SolutionProposal",
    "InterventionAdd",
    "UsualProblem",
    "Image",
    "SymptomImage",
    "ActionImage",
    "ClaudeAccessSetting",
]
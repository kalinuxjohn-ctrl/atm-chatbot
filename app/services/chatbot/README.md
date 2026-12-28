# Services du chatbot

Compréhension du message, recherche de cas similaires et rédaction de la réponse.

Contenu :

- `chat_orchestrator_service.py` : déroulé complet d'un message, **à lire en premier**
- `message_understanding_service.py` : ce que veut dire le technicien
- `retrieval_service.py`, `case_*_service.py`, `embeddings_service.py` : recherche de cas
- `claude_*.py` : appels à Claude (API ou abonnement)
- `image_service.py`, `photo_ocr_service.py`, `screen_image_service.py` : photos et écrans
- `intervention*_service.py`, `solution_proposal*_service.py`, `report_draft_service.py` : interventions, propositions, rapports

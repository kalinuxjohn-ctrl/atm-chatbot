"""
Fournisseur « Claude Code » : Claude répond avec l'ABONNEMENT Claude (Pro / Max), sans clé API.

Même contrat que ClaudeProvider (claude_service.LLMProvider) : les appelants ne voient pas la différence.
L'administrateur choisit le mode dans Administration > Accès à Claude (claude_access_mode_service.py).

Fonctionnement : le SDK Claude Agent (paquet « claude-agent-sdk ») lance la commande `claude` qu'il embarque, une
session NEUVE par appel, connectée avec le jeton de l'abonnement (claude_code_token_source.py). Claude Code est ici
utilisé comme un simple modèle de langage :
- aucun outil (ni terminal, ni fichiers, ni web) : tools=[] et tout outil demandé est refusé ;
- aucun réglage lu sur le disque (setting_sources=[]), dossier de travail temporaire et vide ;
- une clé API éventuellement présente dans l'environnement est retirée (elle passerait avant l'abonnement).

Correspondance avec l'API :
- consigne système -> system_prompt ;
- conversation -> Claude Code ne garde rien entre deux appels : les messages précédents sont rejoués en texte dans
  le message envoyé, suivi du dernier message (texte et images, au même format que l'API) ;
- response_schema -> sortie JSON contrainte (output_format), renvoyée en texte JSON comme avec l'API ;
- diffusion au fil de l'eau -> événements partiels du SDK, transmis au même callback que l'API (jamais pour du JSON).
Le cache de l'API (cache_history) n'a pas d'équivalent ici : Claude Code gère le sien.

Chaque appel démarre la commande `claude` : compter 1 à 3 s de plus qu'avec l'API.
"""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from typing import Any, Callable

from app.core.config import settings
from app.core.tracing import trace
from app.services.claude_code_token_source import ClaudeCodeTokenSource

# Outils intégrés de Claude Code : tous refusés, en plus de tools=[] (défense en profondeur).
BUILT_IN_TOOLS_ALWAYS_REFUSED = (
    "Bash", "BashOutput", "KillShell", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "LS",
    "WebFetch", "WebSearch", "Task", "Agent", "TodoWrite", "ExitPlanMode", "Skill", "SlashCommand",
    "ListMcpResourcesTool", "ReadMcpResourceTool",
)
# La sortie JSON contrainte passe par un outil interne de Claude Code : un tour de plus que pour du texte.
TEXT_REPLY_MAXIMUM_TURNS = 1
STRUCTURED_REPLY_MAXIMUM_TURNS = 3

# Explication pour les journaux (jamais montrée au technicien : app/main.py renvoie un 503 neutre).
ASSISTANT_ERROR_EXPLANATIONS = {
    "authentication_failed": "Jeton Claude Code absent, expiré ou révoqué (CLAUDE_CODE_OAUTH_TOKEN, « claude setup-token »).",
    "billing_error": "Abonnement Claude : utilisation refusée (facturation).",
    "rate_limit": "Limite d'utilisation de l'abonnement Claude atteinte -- réessayez plus tard.",
    "server_error": "Erreur serveur côté Claude.",
    "invalid_request": "Requête refusée par Claude Code (modèle ou réglage invalide : CLAUDE_CODE_MODEL).",
}

_CLAUDE_CODE_HOME_DIRECTORY = os.path.join(tempfile.gettempdir(), "claude_code_home")


class ClaudeCodeProvider:
    """Implémente LLMProvider (claude_service) avec Claude Code et l'abonnement Claude."""

    def __init__(
        self,
        token_source: ClaudeCodeTokenSource,
        model: str,
        timeout_seconds: int = 120,
        fast_chat: bool = True,
        https_proxy: str = "",
        run_query: Callable[..., Any] | None = None,
    ) -> None:
        self.token_source = token_source
        self.model = model
        self.timeout_seconds = timeout_seconds
        self.fast_chat = fast_chat
        self.https_proxy = https_proxy
        # Remplaçable par un faux dans les tests (aucun vrai appel à Claude dans pytest).
        self._run_query = run_query

    def generate(self, prompt: str) -> str:
        return self.generate_chat(None, [{"role": "user", "content": prompt}])

    def generate_chat(
        self, system: str | None, messages: list[dict], cache_history: bool = False,
        response_schema: dict | None = None, vision: bool = False,
    ) -> str:
        from app.services.claude_service import LLMUnavailableError, current_reply_callback, current_time_limit

        # Appel avec repli (claude_service.quick_call) : délai plus court que d'habitude.
        time_limit = min(self.timeout_seconds, current_time_limit() or self.timeout_seconds)

        token = self.token_source.read_token()
        if not token:
            raise LLMUnavailableError(
                "Aucun jeton Claude Code configuré (CLAUDE_CODE_OAUTH_TOKEN) -- impossible d'utiliser l'abonnement."
            )
        # Le callback vit dans le contexte de l'appelant : on le lit ici, avant de passer dans un autre thread.
        stream_callback = current_reply_callback() if response_schema is None else None
        user_content = build_user_content(messages)
        started = monotonic()
        trace(
            "LLM", "Appel Claude Code démarré", model=self.model, structured_output=response_schema is not None,
            vision=vision, history_messages=len(messages) - 1,
        )
        try:
            outcome = _run_in_own_event_loop(
                self._collect_reply(token, system, user_content, response_schema, stream_callback, time_limit)
            )
        finally:
            trace("LLM", "Appel Claude Code terminé", model=self.model, elapsed_ms=round((monotonic() - started) * 1000))
        if outcome["error_code"] == "authentication_failed":
            self.token_source.report_authentication_failure()
        if outcome["error_message"]:
            raise LLMUnavailableError(outcome["error_message"])
        if response_schema is not None:
            structured_output = outcome["structured_output"]
            if structured_output is not None:
                return json.dumps(structured_output, ensure_ascii=False)
        reply = outcome["result_text"] or "".join(outcome["streamed_parts"])
        if not reply.strip():
            raise LLMUnavailableError("Claude Code n'a renvoyé aucun texte exploitable pour cette requête.")
        return reply

    async def _collect_reply(
        self, token: str, system: str | None, user_content: list[dict], response_schema: dict | None,
        stream_callback: Callable[[str], None] | None, time_limit: int | None = None,
    ) -> dict:
        time_limit = time_limit or self.timeout_seconds
        from claude_agent_sdk import (  # import local : seul ce mode a besoin du SDK
            AssistantMessage,
            ClaudeAgentOptions,
            CLINotFoundError,
            PermissionResultDeny,
            ResultMessage,
            StreamEvent,
            query,
        )

        outcome: dict[str, Any] = {
            "result_text": "", "structured_output": None, "streamed_parts": [], "error_code": None, "error_message": None,
        }

        async def refuse_every_tool(tool_name: str, _tool_input: dict, _context: Any):
            trace("ERROR", "Outil refusé à Claude Code", tool_name=tool_name[:80])
            return PermissionResultDeny(message="Aucun outil n'est autorisé.")

        async def single_user_message():
            # Mode flux (exigé par can_use_tool et par les images) ; le SDK ferme l'entrée après le résultat.
            yield {"type": "user", "message": {"role": "user", "content": user_content},
                   "parent_tool_use_id": None, "session_id": ""}

        os.makedirs(_CLAUDE_CODE_HOME_DIRECTORY, exist_ok=True)
        environment = {
            "CLAUDE_CODE_OAUTH_TOKEN": token,
            "ANTHROPIC_API_KEY": "",
            "HOME": _CLAUDE_CODE_HOME_DIRECTORY,
            "DISABLE_AUTOUPDATER": "1",
            "DISABLE_TELEMETRY": "1",
            "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        }
        if self.https_proxy:
            environment["HTTPS_PROXY"] = self.https_proxy
            environment["NO_PROXY"] = "localhost,127.0.0.1"
        if response_schema is not None:
            effort = "medium"
        else:
            effort = "low" if self.fast_chat else None
        with tempfile.TemporaryDirectory(prefix="claude_code_") as empty_working_directory:
            options = ClaudeAgentOptions(
                tools=[],
                allowed_tools=[],
                disallowed_tools=list(BUILT_IN_TOOLS_ALWAYS_REFUSED),
                can_use_tool=refuse_every_tool,
                system_prompt=system or "",
                model=self.model,
                effort=effort,
                max_turns=STRUCTURED_REPLY_MAXIMUM_TURNS if response_schema is not None else TEXT_REPLY_MAXIMUM_TURNS,
                output_format={"type": "json_schema", "schema": response_schema} if response_schema is not None else None,
                include_partial_messages=stream_callback is not None,
                setting_sources=[],
                cwd=empty_working_directory,
                env=environment,
            )
            run_query = self._run_query or query

            async def consume_stream() -> None:
                # Une erreur annoncée est notée puis traitée APRÈS la fin du flux : interrompre la lecture au milieu
                # laisse le générateur du SDK se fermer plus tard, hors contexte (erreur « aclose() »).
                async for message in run_query(prompt=single_user_message(), options=options):
                    if isinstance(message, StreamEvent):
                        text_delta = _extract_text_delta(message.event)
                        if text_delta:
                            outcome["streamed_parts"].append(text_delta)
                            if stream_callback is not None:
                                stream_callback(text_delta)
                    elif isinstance(message, AssistantMessage):
                        if message.error and outcome["error_code"] is None:
                            outcome["error_code"] = str(message.error)
                            outcome["error_message"] = describe_assistant_error(str(message.error), message)
                    elif isinstance(message, ResultMessage):
                        outcome["result_text"] = message.result or ""
                        outcome["structured_output"] = getattr(message, "structured_output", None)
                        trace(
                            "LLM", "Utilisation Claude Code", model=self.model, turns=message.num_turns,
                            subtype=message.subtype, **_read_token_usage(message.usage),
                        )
                        if message.is_error and outcome["error_message"] is None:
                            outcome["error_message"] = (
                                f"Claude Code a terminé en erreur ({message.subtype}) : {(message.result or '')[:200]}"
                            )

            try:
                await asyncio.wait_for(consume_stream(), timeout=time_limit)
            except asyncio.TimeoutError:
                outcome["error_message"] = f"Claude Code n'a pas répondu dans le délai imparti ({time_limit}s)."
            except CLINotFoundError:
                outcome["error_message"] = (
                    "Claude Code est introuvable dans le conteneur : reconstruire l'image (paquet claude-agent-sdk)."
                )
            except Exception as session_error:  # noqa: BLE001 -- le SDK signale un arrêt par une simple Exception
                if outcome["error_message"] is None:
                    outcome["error_message"] = (
                        f"Échange avec Claude Code impossible ({type(session_error).__name__} : {str(session_error)[:200]})."
                    )
        return outcome


def build_user_content(messages: list[dict]) -> list[dict]:
    """
    Le dernier message (texte et images) ; les messages précédents, s'il y en a, rejoués en texte avant lui.
    Claude Code ne garde rien d'un appel à l'autre : c'est ainsi qu'il connaît la conversation.
    """
    *earlier_messages, last_message = messages
    content_blocks: list[dict] = []
    if earlier_messages:
        transcript = "\n\n".join(
            f"[{'Technicien' if message.get('role') == 'user' else 'Assistant'}]\n{_text_of(message.get('content'))}"
            for message in earlier_messages
        )
        content_blocks.append({
            "type": "text",
            "text": "Échanges précédents de cette conversation (pour contexte) :\n"
                    f"<conversation_precedente>\n{transcript}\n</conversation_precedente>\n\nMessage actuel :",
        })
    last_content = last_message.get("content")
    if isinstance(last_content, str):
        content_blocks.append({"type": "text", "text": last_content})
    else:
        # Blocs déjà au format de l'API (texte, image en base64) : acceptés tels quels par Claude Code.
        content_blocks.extend(
            {key: value for key, value in block.items() if key != "cache_control"} for block in last_content or []
        )
    return content_blocks


def describe_assistant_error(error_code: str, message: Any = None) -> str:
    detail = " ".join(str(getattr(block, "text", "")) for block in (getattr(message, "content", None) or [])).strip()
    if "claude_code_version_too_old" in detail or "does not support this model" in detail:
        return "Claude Code trop ancien pour ce modèle : mettre à jour claude-agent-sdk (requirements.txt)."
    explanation = ASSISTANT_ERROR_EXPLANATIONS.get(error_code, f"Claude Code a signalé une erreur ({error_code}).")
    return f"{explanation} Détail : {detail[:200]}" if detail else explanation


def _text_of(content: Any) -> str:
    if isinstance(content, str):
        return content
    parts = []
    for block in content or []:
        if block.get("type") == "text":
            parts.append(str(block.get("text", "")))
        elif block.get("type") == "image":
            parts.append("[photo jointe]")
    return "\n".join(parts)


def _extract_text_delta(event: dict) -> str:
    if event.get("type") != "content_block_delta":
        return ""
    delta = event.get("delta") or {}
    return delta.get("text", "") if delta.get("type") == "text_delta" else ""


def _read_token_usage(usage: dict | None) -> dict:
    usage = usage or {}
    return {
        "cache_read_tokens": usage.get("cache_read_input_tokens", 0),
        "cache_write_tokens": usage.get("cache_creation_input_tokens", 0),
        "uncached_input_tokens": usage.get("input_tokens", 0),
        "output_tokens": usage.get("output_tokens", 0),
    }


def _run_in_own_event_loop(coroutine) -> dict:
    """
    Exécute la coroutine dans un thread dédié, avec sa propre boucle asyncio : l'appelant peut être un thread
    sans boucle (route FastAPI synchrone, flux du chat) ou un code qui en a déjà une en cours.
    """
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="claude_code") as executor:
        return executor.submit(asyncio.run, coroutine).result()

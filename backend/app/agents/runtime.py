"""Single-step orchestration. The worker owns state, dispatch and consent."""

from app.agents.offline import OfflineProvider, skills
from app.agents.providers import AgentError, ChatProvider, Provider


def normalize(text):
    return " ".join(text.split())


def verify(result: dict, history: list[dict]) -> bool:
    """Require every returned claim to match successful, visible observations."""
    if not result or not result.get("sources") or not history or history[-1].get("error"):
        return False
    pages = [h.get("observation") or {} for h in history if not h.get("error")]
    for source in result["sources"]:
        excerpt = normalize(source.get("excerpt", ""))
        if not excerpt or not any(
            page.get("url") == source.get("url")
            and page.get("title", "") == source.get("title")
            and excerpt in normalize(page.get("text", ""))
            for page in pages
        ):
            return False
    return result.get("summary") == "\n\n".join(s["excerpt"] for s in result["sources"])


class Agent:
    def __init__(
        self, instruction: str, context: dict, model: str, provider: Provider | None = None
    ):
        if model not in ("configured", "offline"):
            raise AgentError("Unknown provider")
        self.provider = provider or (OfflineProvider() if model == "offline" else ChatProvider())
        self.instruction = instruction
        self.context = context
        self.model = model
        self.completed: list[dict] = []
        self.pending = ""
        self.iteration = 0

    async def decide(
        self, observation: dict, history: list[dict], image: bytes | None = None
    ) -> dict:
        self.iteration += 1
        if self.iteration > 60:
            raise AgentError("Planning limit reached")
        if observation.get("login_required"):
            raise AgentError("Manual login required. Credential automation disabled")
        if self.pending and history:
            self.completed.append(
                {
                    "title": self.pending,
                    "status": "FAILED" if history[-1].get("error") else "COMPLETED",
                }
            )
        choice = await self.provider.choose(
            self.instruction, self.context, observation, history, image
        )
        action = choice.action.model_dump(exclude_none=True) if choice.action else None
        self.pending = (choice.remaining or [action["name"]])[0] if action else ""
        plan: dict = {
            "objective": self.instruction,
            "constraints": ["Browser policy and owner approval"],
            "required_information": ["Visible page evidence"],
            "steps": self.completed.copy(),
            "provider": self.model,
            "revision": self.iteration,
        }
        for title in (choice.remaining or [self.pending]) if action else []:
            plan["steps"].append(
                {
                    "title": title,
                    "status": "RUNNING" if len(plan["steps"]) == len(self.completed) else "PENDING",
                }
            )
        for i, step in enumerate(plan["steps"]):
            step.update(
                depends_on=[i - 1] if i else [],
                expected_output="Updated page observation",
                completion_condition="Tool verification passes",
            )
        result: dict | None = None
        if choice.evidence:
            pages = {
                h["observation"]["url"]: h["observation"]
                for h in history
                if not h.get("error") and h.get("observation")
            }
            sources = [
                {**e.model_dump(), "title": pages.get(e.url, {}).get("title", "")}
                for e in choice.evidence
            ]
            result = {
                "summary": "\n\n".join(e.excerpt for e in choice.evidence),
                "sources": sources,
                "provider": self.model,
            }
            if not verify(result, history):
                raise AgentError("No matching verified page evidence")
            if self.model == "offline" and any(" Intern • " in e.excerpt for e in choice.evidence):
                result["profile_matches"] = skills(self.context)
                result["document_sources"] = [
                    {k: d[k] for k in ("document_id", "filename", "chunk_index", "page") if k in d}
                    for d in self.context.get("documents", [])
                ]
            if isinstance(self.provider, OfflineProvider) and self.provider.document:
                result["document_sources"] = [
                    {
                        k: v
                        for k, v in self.provider.document.items()
                        if k in ("document_id", "filename", "chunk_index", "page")
                    }
                ]
            plan["steps"].append({"title": "Verify evidence", "status": "COMPLETED"})
        return {
            "plan": plan,
            "action": action,
            "result": result,
            "usage": dict(self.provider.usage),
        }

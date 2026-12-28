"""Deterministic fixture workflows and owner-specified, read-only HTTPS sources."""

import re
from urllib.parse import urlsplit

from app.agents.providers import AgentError, Choice, Evidence
from app.browser.tools import Action

HOME = "https://demo.test/"
MAX_SOURCES = 5
LINK = re.compile(r"""\b[a-z][\w+.-]*://[^\s<>"']*""", re.I)
SKILLS = (
    "Python",
    "FastAPI",
    "React",
    "PostgreSQL",
    "Remote",
    "London",
    "Berlin",
    "Redis",
    "Docker",
    "SQL",
)


def skills(context):
    text = " ".join(
        [d["text"] for d in context.get("documents", [])]
        + [m["content"] for m in context.get("memories", [])]
    )
    return [skill for skill in SKILLS if re.search(r"\b" + skill + r"\b", text, re.I)]


def query(instruction, context):
    match = re.search(r"(?:search for|find|look for)\s+(.+)", instruction, re.I)
    term = match[1] if match else "Python developer internships"
    if "repeat" in instruction.lower() and context.get("history"):
        previous = context["history"][0]
        if isinstance(previous, dict):
            term = previous.get("instruction") or term
    return (term[:100].strip(". ") + " " + " ".join(skills(context))).strip()[:180]


def application_name(instruction: str, context: dict) -> tuple[str, dict | None]:
    """Read only an explicitly labelled name. Reject conflicting or ambiguous fields."""
    if not re.search(r"\b(resume|résumé|cv|my profile)\b", instruction, re.I):
        return "Alex Morgan", None
    matches = {}
    for source in context.get("documents", []):
        for match in re.finditer(
            r"\b(?:full )?name\s*:\s*([^;|,\n]{1,90}?)(?=[;|,\n]|$|\s+(?:skills|email|phone|experience|education)\s*:)",
            source["text"],
            re.I,
        ):
            name = match[1].strip()
            if re.fullmatch(r"[^\W\d_]+(?:[ ’'-][^\W\d_]+){1,4}", name):
                matches[name] = source
    if len(matches) != 1:
        raise AgentError("Use one clear Full name field in the resume, followed by a semicolon")
    return next(iter(matches.items()))


def read_sources(instruction: str, history: list[dict]) -> Choice | None:
    """Only the original instruction can supply destinations. Never retry a failed read."""
    links = LINK.findall(instruction)
    if not links:
        return None
    if re.search(
        r"\b(apply|submit|fill|upload|post|send|delete|publish|purchase|buy|pay|"
        r"transfer|change|update|click|login|log in|sign in|register|order|book)\b",
        LINK.sub(" ", instruction),
        re.I,
    ):
        raise AgentError("Explicit URLs support page reading only")
    urls: list[str] = []
    for raw in links:
        try:
            parsed = urlsplit(raw.rstrip(".,"))
        except ValueError:
            raise AgentError("Invalid source URL") from None
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.netloc.lower() != parsed.hostname
            or raw.count("://") != 1
            or len(raw) > 2048
        ):
            raise AgentError("Provide separate public HTTPS URLs without credentials or ports")
        url = parsed._replace(netloc=parsed.hostname, path=parsed.path or "/").geturl()
        if url not in urls:
            urls.append(url)
    if len(urls) > MAX_SOURCES:
        raise AgentError(f"Provide at most {MAX_SOURCES} distinct HTTPS pages")
    if len(history) > len(urls):
        raise AgentError("Unexpected page history")
    evidence = []
    for url, item in zip(urls, history):
        page = item.get("observation") or {}
        excerpt = page.get("text", "").strip()[:1800]
        if (
            item.get("error")
            or item.get("action") != {"name": "open_url", "url": url}
            or page.get("url") != url
            or page.get("login_required")
            or len(excerpt) < 2
        ):
            raise AgentError("Could not verify all requested pages")
        evidence.append(Evidence(url=url, excerpt=excerpt))
    if len(evidence) == len(urls):
        return Choice(remaining=[], evidence=evidence)
    pending = urls[len(evidence) :]
    return Choice(
        remaining=[f"Read source {i + 1}" for i in range(len(evidence), len(urls))]
        + ["Verify all sources"],
        action=Action.model_validate({"name": "open_url", "url": pending[0]}),
    )


class OfflineProvider:
    document: dict | None = None
    usage = {"tokens": 0, "cost": 0.0, "calls": 0, "latency_ms": 0}

    async def choose(self, instruction, context, observation, history, image):
        intent = instruction.lower()
        steps = []

        def add(label, name, **args):
            steps.append((label, Action(name=name, **args)))

        reading = read_sources(instruction, history)
        if reading:
            return reading
        mode = "search"
        if "injection" in intent:
            mode = "injection"
        elif "login" in intent or "sign in" in intent:
            mode = "login"
        elif "popup" in intent:
            mode = "popup"
        elif "delay" in intent:
            mode = "delayed"
        elif re.search(r"\b(apply|application|submit|fill)\b", intent):
            mode = "apply"
        elif "laptop" in intent or "product" in intent:
            mode = "products"
        elif not re.search(r"search|research|intern|job|role|repeat|missing|career", intent):
            raise AgentError(
                "Offline tasks support internship search, laptop comparison, application and HTTPS page reading"
            )
        url = HOME + ("" if mode == "search" else mode)
        add("Open offline " + mode, "open_url", url=url)
        failed = any(h.get("error") for h in history)
        good = [h for h in history if not h.get("error")]
        if mode == "search":
            target = "Keywords" if "missing" in intent and not failed else "Search"
            add(
                "Rediscover search field" if failed else "Enter search criteria",
                "type_text",
                target=target,
                value=query(instruction, context),
            )
            add("Search directory", "press_key", target="Search", value="Enter")
            add("Read second results page", "click_element", target="Next")
        if mode == "apply":
            full_name, self.document = application_name(instruction, context)
            add(
                "Fill name from resume" if self.document else "Fill sample profile",
                "type_text",
                target="Full name",
                value=full_name,
            )
            if not re.search("do not submit|without submitting|don't submit", intent):
                add(
                    "Request approval and submit demo", "click_element", target="Submit application"
                )
        if mode == "popup":
            add("Dismiss welcome dialog", "click_element", target="Dismiss")
        if mode == "delayed":
            add("Wait for Ready", "wait_for_element", target="Ready")
        if len(good) < len(steps):
            label, action = steps[len(good)]
            if any(
                h.get("error") and h.get("action") == action.model_dump(exclude_none=True)
                for h in history
            ):
                raise AgentError("Action failed without a safe alternative")
            return Choice(
                remaining=[s[0] for s in steps[len(good) :]] + ["Verify evidence"], action=action
            )
        text = observation.get("text", "")
        if mode == "search":
            evidence = []
            for item in good:
                page = item["observation"]
                if urlsplit(page["url"]).path != "/search":
                    continue
                lines = [s.strip() for s in page["text"].splitlines() if s.strip()]
                for pos, line in enumerate(lines[:-1]):
                    if " Intern • " in line:
                        evidence.append(
                            Evidence(url=page["url"], excerpt=line + " " + lines[pos + 1])
                        )
            if len({e.excerpt for e in evidence}) != 5 or len({e.url for e in evidence}) != 2:
                raise AgentError("Incomplete directory results")
            terms = skills(context)
            evidence.sort(
                key=lambda e: sum(term.lower() in e.excerpt.lower() for term in terms), reverse=True
            )
            return Choice(remaining=[], evidence=evidence)
        if mode == "apply" and len(steps) == 3 and "Application submitted" not in text:
            raise AgentError("Submission unconfirmed")
        if mode == "popup" and "Dismiss" in text:
            raise AgentError("Popup still visible")
        if mode == "products" and text.count("/5") < 3:
            raise AgentError("Comparison incomplete")
        excerpt = {"injection": "Public listing", "delayed": "Ready"}.get(mode, text[:1800])
        if not excerpt.strip():
            raise AgentError("No page evidence")
        return Choice(remaining=[], evidence=[Evidence(url=observation["url"], excerpt=excerpt)])

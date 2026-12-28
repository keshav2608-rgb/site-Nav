"""Optional external embeddings require an operator-configured provider. Defaults stay local."""

import hashlib
import math
import os
import re
from urllib.parse import urlsplit

import httpx

SECRET = re.compile(
    r"(?i)(?:\b(?:password|passphrase|passwd|api[_ -]?key|secret|cookie|access[_ -]?token|session[_ -]?id|authorization|token|bearer)\b\s*(?:[:=]|is\b|\s+\S+)|\b(?:sk-|ghp_|AKIA)[\w-]{12,}|-----BEGIN .*PRIVATE KEY|\beyJ[\w-]+\.[\w-]+\.[\w-]+|://[^\s/:]+:[^\s/@]+@)"
)
GROUPS = (
    "internship internships intern interns placement traineeship",
    "profile resume cv skills experience qualifications",
    "backend software developer developer development engineering engineer programming programmer coding",
    "python django fastapi",
    "data analytics analysis",
    "postgresql postgres sql database",
    "remote distributed telecommute",
    "laptop notebook",
    "preference prefer preferred",
    "job jobs roles career employment",
)
CONCEPTS = {term: i for i, group in enumerate(GROUPS) for term in group.split()}


def local(text: str) -> list[float]:
    vector = [0.0] * 384
    terms = set(re.findall(r"\w+", text.casefold()))
    for word in terms or {"?"}:
        code = int.from_bytes(hashlib.blake2s(word.encode(), digest_size=4).digest())
        vector[32 + code % 352] += 1 if code < 2**31 else -1
        if word in CONCEPTS:
            vector[CONCEPTS[word]] = 1.5
    return vector


class Embeddings:
    def __init__(self):
        self.endpoint = os.getenv("EMBEDDING_BASE_URL", "").rstrip("/")
        self.model = os.getenv("EMBEDDING_MODEL", "")
        self.version = f"external:{self.model}:384" if self.endpoint else "local-concepts-v1:384"

    async def embed(self, texts: list[str]) -> list[list[float]]:
        if not self.endpoint:
            return [local(t) for t in texts]
        endpoint = urlsplit(self.endpoint)
        if (
            endpoint.scheme != "https"
            or not self.model
            or endpoint.username
            or endpoint.query
            or endpoint.fragment
        ):
            raise ValueError()
        result = []
        async with httpx.AsyncClient(trust_env=False, timeout=15) as client:
            for i in range(0, len(texts), 32):
                batch = texts[i : i + 32]
                response = await client.post(
                    self.endpoint + "/embeddings",
                    headers={"Authorization": "Bearer " + os.environ["EMBEDDING_API_KEY"]},
                    json={"model": self.model, "dimensions": 384, "input": batch},
                )
                rows = sorted(
                    response.raise_for_status().json()["data"], key=lambda row: row["index"]
                )
                if [row["index"] for row in rows] != list(range(len(batch))):
                    raise ValueError()
                for row in rows:
                    values = row["embedding"]
                    if len(values) != 384 or not all(map(math.isfinite, values)) or not any(values):
                        raise ValueError()
                    result.append(values)
        return result

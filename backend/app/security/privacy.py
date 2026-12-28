"""Conservative credential screening. Never assume all secrets have predictable shapes."""

import re
from urllib.parse import unquote

SECRET = re.compile(
    r"(?i)(?:\b(?:password|passphrase|passwd|api[_ -]?key|secret|cookie|access[_ -]?token|session[_ -]?id|authorization|token|bearer)\b(?:\s*[:=]|\s+\S+)|\b(?:sk-|ghp_|AKIA|AIza|AQ\.)[\w-]{12,}|-----BEGIN .*PRIVATE KEY|\beyJ[\w-]+\.[\w-]+\.[\w-]+|://[^\s/:]+:[^\s/@]+@)"
)


def check_sensitive(text: str) -> str:
    decoded = unquote(text)
    if SECRET.search(decoded) or re.search(r"(?i)https?://[^/\s@]+@", decoded):
        raise ValueError("Credentials are not accepted")
    return text

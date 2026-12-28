const SECRET_PATTERN =
  /(?:\b(?:password|passphrase|passwd|api[_ -]?key|secret|cookie|access[_ -]?token|session[_ -]?id|authorization|token|bearer|basic|cvv|cvc|ssn|otp|2fa|totp|pin)\b(?:\s*[:=]\s*\S+|\s+\S+)|\b(?:sk-|sk_live_|rk_live_|pk_live_|ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|xox[bp]-|AKIA|ASIA|AIza|AQ\.|hf_|npm_)[\w-]{10,}|-----BEGIN .*PRIVATE KEY|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\b\d{3}-\d{2}-\d{4}\b|:\/\/[^\s/:]+:[^\s/@]+@)/i;

const CARD_CANDIDATE = /\b(?:\d[ -]*?){13,19}\b/g;

const SENSITIVE_QUERY_KEYS =
  /^(?:code|token|access_token|id_token|refresh_token|state|nonce|session|session_id|sid|jwt|auth|key|api_key|apikey|sig|signature|x-amz-signature|x-amz-credential|password|passwd|otp|secret|reset)$/i;

const BLOCKED_HOSTS = new Set([
  "chromewebstore.google.com",
  "microsoftedge.microsoft.com",
  "addons.mozilla.org",
]);

function multiDecode(text: string): string {
  let current = text;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

export function luhnValid(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !/^\d+$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function containsCardNumber(text: string): boolean {
  const matches = text.match(CARD_CANDIDATE);
  if (!matches) return false;
  return matches.some((m) => luhnValid(m.replace(/\D/g, "")));
}

export function hasSensitive(text: string): boolean {
  if (!text) return false;
  const decoded = multiDecode(text);
  return (
    SECRET_PATTERN.test(decoded) ||
    /https?:\/\/[^/\s@]+@/i.test(decoded) ||
    containsCardNumber(decoded)
  );
}

export function checkSensitive(text: string): string {
  if (hasSensitive(text)) {
    throw new Error("Credentials, card numbers, or tokens are not accepted by SiteNav.");
  }
  return text;
}

export function redactSensitiveSpans(text: string): string {
  if (!text) return "";
  let out = text.replace(new RegExp(SECRET_PATTERN.source, "gi"), "[redacted]");
  out = out.replace(CARD_CANDIDATE, (match) =>
    luhnValid(match.replace(/\D/g, "")) ? "[redacted-card]" : match,
  );
  return out;
}

export function redactUrl(rawUrl: string, stripQuery = false): string {
  if (!rawUrl) return "";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return `${parsed.protocol}//[restricted]`;
    }
    parsed.username = "";
    parsed.password = "";
    if (stripQuery) {
      parsed.search = "";
      parsed.hash = "";
      return parsed.href;
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEYS.test(key) || hasSensitive(parsed.searchParams.get(key) || "")) {
        parsed.searchParams.set(key, "redacted");
      }
    }
    if (parsed.hash && hasSensitive(parsed.hash)) {
      parsed.hash = "";
    }
    return parsed.href;
  } catch {
    return "[invalid-url]";
  }
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    return true;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function checkUrlAllowed(
  rawUrl: string,
  options?: { allowLocalPages?: boolean },
): { allowed: boolean; reason?: string } {
  if (!rawUrl) {
    return { allowed: false, reason: "No active page URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: "This page URL cannot be inspected." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      allowed: false,
      reason: `Browser internal pages (${parsed.protocol}//) cannot be controlled.`,
    };
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  if ((host === "chrome.google.com" && path.startsWith("/webstore")) || BLOCKED_HOSTS.has(host)) {
    return {
      allowed: false,
      reason: "Extension store pages are restricted by the browser.",
    };
  }
  if (path.endsWith(".pdf")) {
    return {
      allowed: false,
      reason: "Built-in PDF viewer pages cannot be inspected directly.",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      reason: "URLs containing embedded credentials are blocked.",
    };
  }
  if (isPrivateOrLoopbackHost(host) && !options?.allowLocalPages) {
    const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    return {
      allowed: false,
      reason: isLoopback
        ? "Localhost pages are blocked by default. Enable Allow local pages in Settings to inspect local apps."
        : "Private or link-local network addresses are blocked.",
    };
  }
  return { allowed: true };
}

export function safeHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl;
  } catch {
    return rawUrl || "No active tab";
  }
}

import { redactSensitiveSpans } from "./privacy.ts";
import { type ChatMessage, DEFAULT_CONFIG, type ProviderConfig } from "./types.ts";

const CONFIG_KEY = "sitenav.config.v1";
const MESSAGES_KEY = "sitenav.messages.v1";
const MAX_STORED_MESSAGES = 60;

function safeString(value: unknown, fallback: string, limit: number): string {
  return typeof value === "string" ? value.slice(0, limit) : fallback;
}

export async function loadConfig(): Promise<ProviderConfig> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return { ...DEFAULT_CONFIG };
  }
  const stored = await chrome.storage.local.get(CONFIG_KEY);
  const raw = stored[CONFIG_KEY];
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_CONFIG };
  }
  const obj = raw as Partial<ProviderConfig>;
  const merged: ProviderConfig = {
    ...DEFAULT_CONFIG,
    ...obj,
    backendUrl: safeString(obj.backendUrl, DEFAULT_CONFIG.backendUrl, 512),
    backendToken: safeString(obj.backendToken, "", 512),
    activeSessionId:
      typeof obj.activeSessionId === "string" ? obj.activeSessionId.slice(0, 64) : null,
    pausedHosts: Array.isArray(obj.pausedHosts)
      ? obj.pausedHosts.filter((h): h is string => typeof h === "string").slice(0, 100)
      : [],
    allowLocalPages: Boolean(obj.allowLocalPages),
    apiKey: safeString(obj.apiKey, "", 512),
    model: safeString(obj.model, DEFAULT_CONFIG.model, 120),
    baseUrl: safeString(obj.baseUrl, "", 512),
    maxSteps: Math.max(1, Math.min(40, Number(obj.maxSteps) || DEFAULT_CONFIG.maxSteps)),
    maxSeconds: Math.max(15, Math.min(600, Number(obj.maxSeconds) || DEFAULT_CONFIG.maxSeconds)),
    sendScreenshots: Boolean(obj.sendScreenshots),
    profileText: safeString(obj.profileText, "", 8000),
    memories: Array.isArray(obj.memories) ? obj.memories.slice(0, 50) : [],
    theme: obj.theme === "dark" ? "dark" : "light",
  };
  merged.hasApiKey = Boolean(merged.apiKey);
  return merged;
}

export function maskConfigForPanel(config: ProviderConfig): ProviderConfig {
  return {
    ...config,
    apiKey: "",
    hasApiKey: Boolean(config.apiKey),
  };
}

export async function saveConfig(incoming: ProviderConfig): Promise<ProviderConfig> {
  const existing = await loadConfig();
  const rawKey = typeof incoming.apiKey === "string" ? incoming.apiKey.trim() : "";
  const apiKey = incoming.clearApiKey ? "" : rawKey || existing.apiKey;
  const sanitized: ProviderConfig = {
    ...DEFAULT_CONFIG,
    ...incoming,
    backendUrl: safeString(incoming.backendUrl, DEFAULT_CONFIG.backendUrl, 512).trim(),
    backendToken: safeString(incoming.backendToken, "", 512).trim(),
    activeSessionId:
      typeof incoming.activeSessionId === "string" ? incoming.activeSessionId.slice(0, 64) : null,
    pausedHosts: Array.isArray(incoming.pausedHosts)
      ? Array.from(
          new Set(
            incoming.pausedHosts
              .filter((h): h is string => typeof h === "string")
              .map((h) => h.trim().toLowerCase())
              .filter(Boolean),
          ),
        ).slice(0, 100)
      : [],
    allowLocalPages: Boolean(incoming.allowLocalPages),
    model: safeString(incoming.model, DEFAULT_CONFIG.model, 120).trim() || DEFAULT_CONFIG.model,
    baseUrl: safeString(incoming.baseUrl, "", 512).trim(),
    apiKey,
    hasApiKey: Boolean(apiKey),
    clearApiKey: undefined,
    maxSteps: Math.max(
      1,
      Math.min(40, Math.round(Number(incoming.maxSteps) || DEFAULT_CONFIG.maxSteps)),
    ),
    maxSeconds: Math.max(
      15,
      Math.min(600, Math.round(Number(incoming.maxSeconds) || DEFAULT_CONFIG.maxSeconds)),
    ),
    sendScreenshots: Boolean(incoming.sendScreenshots),
    profileText: redactSensitiveSpans(safeString(incoming.profileText, "", 8000)),
    memories: Array.isArray(incoming.memories)
      ? incoming.memories
          .filter((m) => m && typeof m.content === "string")
          .slice(0, 50)
          .map((m) => ({
            id: safeString(m.id, crypto.randomUUID(), 64),
            content: redactSensitiveSpans(m.content).slice(0, 500),
            createdAt: Number(m.createdAt) || Date.now(),
          }))
      : [],
    theme: incoming.theme === "dark" ? "dark" : "light",
  };
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [CONFIG_KEY]: sanitized });
  }
  return sanitized;
}

export async function loadMessages(): Promise<ChatMessage[]> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return [];
  }
  const stored = await chrome.storage.local.get(MESSAGES_KEY);
  const raw = stored[MESSAGES_KEY];
  return Array.isArray(raw) ? (raw as ChatMessage[]).slice(-MAX_STORED_MESSAGES) : [];
}

export async function saveMessages(messages: ChatMessage[]): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) {
    return;
  }
  const redacted = messages.slice(-MAX_STORED_MESSAGES).map((m) => ({
    ...m,
    text: redactSensitiveSpans(m.text),
    steps: m.steps?.map((s) => ({
      ...s,
      detail: s.detail ? redactSensitiveSpans(s.detail) : undefined,
    })),
  }));
  await chrome.storage.local.set({ [MESSAGES_KEY]: redacted });
}

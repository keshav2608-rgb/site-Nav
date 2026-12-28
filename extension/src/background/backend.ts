import type {
  AgentAction,
  AgentMode,
  Citation,
  PageSnapshot,
  StepRecord,
} from "../shared/types.ts";

export interface BackendUser {
  id: string;
  email: string;
}

export interface BackendSession {
  id: string;
  title: string;
  status: string;
  mode: AgentMode;
  url: string;
  tab_id: number | null;
  created_at: string;
  updated_at: string;
  usage: Record<string, unknown>;
}

export interface BackendSessionDetail extends BackendSession {
  messages: {
    sequence: number;
    role: "user" | "assistant";
    text: string;
    citations: Citation[];
    timestamp: string;
  }[];
  steps: {
    sequence: number;
    type: string;
    payload: Record<string, unknown>;
    timestamp: string;
  }[];
  approvals: {
    id: string;
    task_id: string;
    action: Record<string, unknown>;
    destination: string;
    status: string;
    expires_at: string;
  }[];
}

export interface BackendDocument {
  id: string;
  filename: string;
  status: string;
  created_at: string;
  error: string | null;
}

export interface BackendMemory {
  id: string;
  kind: "preference" | "episodic" | "workflow";
  content: string;
  created_at: string;
}

export interface BackendApprovalPayload {
  id: string;
  action: AgentAction;
  destination: string;
  target_label: string;
  reason: string;
  form_fields: Record<string, string>;
  origin_url: string;
  expires_at: string;
}

export interface BackendTurnEvents {
  onPlan?: (steps: string[]) => void;
  onAction?: (action: AgentAction, approvalId?: string) => void;
  onApproval?: (approval: BackendApprovalPayload) => void;
  onReplyChunk?: (chunk: string) => void;
  onReply?: (text: string, citations: Citation[]) => void;
  onUsage?: (tokens: number, cost: number) => void;
  onError?: (message: string) => void;
}

function normalizeBase(url: string): string {
  const trimmed = (url || "http://localhost:8000").trim().replace(/\/+$/, "");
  const parsed = new URL(trimmed);
  const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    throw new Error("Backend URL must use HTTPS (or HTTP on localhost).");
  }
  return trimmed;
}

function toBackendAction(action: AgentAction): Record<string, unknown> {
  const out: Record<string, unknown> = { name: action.name };
  if (action.elementId !== undefined) out.ref = String(action.elementId);
  if (action.label) out.target = action.label.slice(0, 200);
  if (action.name === "press_key" && action.key) {
    out.value = action.key;
  } else if (action.name === "scroll_page" && action.direction) {
    out.direction = action.direction;
  } else if (action.text !== undefined) {
    out.value = action.text.slice(0, 1000);
  } else if (action.value !== undefined) {
    out.value = action.value.slice(0, 1000);
  }
  if (action.url) out.url = action.url.slice(0, 2048);
  if (action.tabId !== undefined) out.tab_id = action.tabId;
  return out;
}

function fromBackendAction(raw: Record<string, unknown>): AgentAction {
  const name = String(raw.name) as AgentAction["name"];
  const action: AgentAction = { name };
  const ref = raw.ref ?? raw.element_id ?? raw.elementId;
  if (typeof ref === "number" && Number.isInteger(ref) && ref > 0) {
    action.elementId = ref;
  } else if (typeof ref === "string" && /^\d+$/.test(ref)) {
    action.elementId = Number(ref);
  }
  if (typeof raw.target === "string") action.label = raw.target;
  if (typeof raw.label === "string") action.label = raw.label;
  if (name === "press_key" && typeof raw.value === "string") {
    action.key = raw.value as AgentAction["key"];
  } else if (typeof raw.key === "string") {
    action.key = raw.key as AgentAction["key"];
  } else if (typeof raw.value === "string") {
    if (name === "type_text") action.text = raw.value;
    else action.value = raw.value;
  }
  if (typeof raw.text === "string") action.text = raw.text;
  if (typeof raw.url === "string") action.url = raw.url;
  if (raw.direction === "up" || raw.direction === "down") action.direction = raw.direction;
  if (typeof raw.tab_id === "number") action.tabId = raw.tab_id;
  if (typeof raw.tabId === "number") action.tabId = raw.tabId;
  return action;
}

function toBackendObservation(snapshot: PageSnapshot) {
  return {
    url: snapshot.url.slice(0, 2048),
    title: snapshot.title.slice(0, 256),
    restricted: snapshot.restricted,
    restriction_reason: (snapshot.restrictionReason || "").slice(0, 200),
    login_required: snapshot.loginRequired,
    headings: snapshot.headings.slice(0, 50).map((h) => h.slice(0, 200)),
    text: snapshot.text.slice(0, 12000),
    elements: snapshot.elements.slice(0, 120).map((e) => ({
      ref: String(e.id),
      role: e.role.slice(0, 40),
      name: e.name.slice(0, 200),
      label: (e.allLabels || e.name).slice(0, 160),
      aria_label: e.name.slice(0, 200),
      title: "",
      value: (e.value || "").slice(0, 200),
      text: e.name.slice(0, 200),
      id: String(e.id),
      tag: e.tag.slice(0, 32),
      input_type: (e.type || "").slice(0, 32),
      autocomplete: "",
      href: e.unsafeHref ? "javascript:blocked" : (e.href || "").slice(0, 2048),
      placeholder: "",
      form_id: (e.formId || "").slice(0, 100),
      form_action: (e.formAction || "").slice(0, 2048),
      form_method: (e.formMethod || "").slice(0, 16),
      disabled: Boolean(e.disabled),
      is_search: e.formRole === "search" || e.role === "searchbox" || e.type === "search",
    })),
    links: snapshot.links.slice(0, 40).map((l) => ({
      text: l.text.slice(0, 200),
      url: l.url.slice(0, 2048),
    })),
    forms: snapshot.forms.slice(0, 20).map((f) => `${f.label} (${f.method})`.slice(0, 200)),
    active_tab_id: snapshot.activeTabId,
    tabs: snapshot.tabs.slice(0, 20).map((t) => ({
      id: t.id,
      url: t.url.slice(0, 2048),
      title: t.title.slice(0, 256),
      active: t.active,
    })),
  };
}

function mapStepStatus(
  status: StepRecord["status"],
): "completed" | "failed" | "denied" | "expired" {
  if (status === "denied") return "denied";
  if (status === "failed" || status === "blocked") return "failed";
  return "completed";
}

export class BackendClient {
  private baseUrl: string;
  private token: string;

  constructor(baseUrl: string, token = "") {
    this.baseUrl = normalizeBase(baseUrl);
    this.token = token;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = { ...(extra || {}) };
    if (this.token) out.Authorization = `Bearer ${this.token}`;
    return out;
  }

  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api/v1${path}`, {
      ...init,
      headers: this.headers({
        ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(init?.headers as Record<string, string> | undefined),
      }),
    });
    if (!res.ok) {
      let detail = `Request failed (${res.status})`;
      try {
        const body = (await res.json()) as { detail?: string };
        if (typeof body.detail === "string") detail = body.detail;
      } catch {
        // Ignore parse error on non-JSON failure bodies.
      }
      throw new Error(detail);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async login(
    email: string,
    password: string,
  ): Promise<{ token: string; expires_at: string; user: BackendUser }> {
    return this.json("/auth/extension/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  }

  async register(email: string, password: string): Promise<BackendUser> {
    return this.json("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  }

  async logout(): Promise<void> {
    await this.json("/auth/extension/logout", { method: "POST" }).catch(() => undefined);
  }

  async me(): Promise<BackendUser> {
    return this.json("/auth/me");
  }

  async createSession(
    title: string,
    tabId: number | null,
    url: string,
    mode: AgentMode = "ask",
  ): Promise<BackendSession> {
    return this.json("/copilot/sessions", {
      method: "POST",
      body: JSON.stringify({ title: title.slice(0, 200), tab_id: tabId, url, mode }),
    });
  }

  async listSessions(limit = 30): Promise<BackendSession[]> {
    return this.json(`/copilot/sessions?limit=${limit}`);
  }

  async getSession(sessionId: string): Promise<BackendSessionDetail> {
    return this.json(`/copilot/sessions/${encodeURIComponent(sessionId)}`);
  }

  async stopSession(sessionId: string): Promise<void> {
    await this.json(`/copilot/sessions/${encodeURIComponent(sessionId)}/stop`, { method: "POST" });
  }

  async pauseSession(sessionId: string): Promise<void> {
    await this.json(`/copilot/sessions/${encodeURIComponent(sessionId)}/pause`, { method: "POST" });
  }

  async resumeSession(sessionId: string): Promise<void> {
    await this.json(`/copilot/sessions/${encodeURIComponent(sessionId)}/resume`, {
      method: "POST",
    });
  }

  async decideApproval(
    approvalId: string,
    approved: boolean,
    observationUrl?: string,
    formFields?: Record<string, string>,
  ): Promise<void> {
    await this.json(`/copilot/approvals/${encodeURIComponent(approvalId)}/decide`, {
      method: "POST",
      body: JSON.stringify({
        approved,
        observation_url: observationUrl,
        form_fields: formFields || {},
      }),
    });
  }

  async listDocuments(): Promise<BackendDocument[]> {
    return this.json("/documents?limit=50");
  }

  async uploadDocument(file: File): Promise<BackendDocument> {
    const form = new FormData();
    form.append("file", file);
    return this.json("/documents", { method: "POST", body: form });
  }

  async deleteDocument(id: string): Promise<void> {
    await this.json(`/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  async listMemories(): Promise<BackendMemory[]> {
    return this.json("/memories?limit=50");
  }

  async addMemory(kind: BackendMemory["kind"], content: string): Promise<BackendMemory> {
    return this.json("/memories", { method: "POST", body: JSON.stringify({ kind, content }) });
  }

  async deleteMemory(id: string): Promise<void> {
    await this.json(`/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  async streamTurn(
    sessionId: string,
    body: {
      instruction: string;
      mode: AgentMode;
      observation: PageSnapshot;
      history: StepRecord[];
      lastAction?: AgentAction;
      approvalId?: string;
      formFields?: Record<string, string>;
      screenshotDataUrl?: string;
      signal: AbortSignal;
    },
    handlers: BackendTurnEvents,
  ): Promise<void> {
    const safeHistory = body.history
      .filter((s) => s.status !== "running" && s.status !== "awaiting_approval")
      .slice(-15)
      .map((s) => ({
        ...(s.action ? { action: toBackendAction(s.action) } : {}),
        ok: s.status === "done",
        ...(s.status === "failed" || s.status === "blocked"
          ? { error: (s.detail || "Failed").slice(0, 300) }
          : {}),
        status: mapStepStatus(s.status),
        url: body.observation.url.slice(0, 2048),
        title: body.observation.title.slice(0, 256),
        summary: (s.detail || s.label).slice(0, 500),
      }));

    const res = await fetch(
      `${this.baseUrl}/api/v1/copilot/sessions/${encodeURIComponent(sessionId)}/turn`,
      {
        method: "POST",
        headers: this.headers({ "Content-Type": "application/json", Accept: "text/event-stream" }),
        signal: body.signal,
        body: JSON.stringify({
          instruction: body.instruction,
          mode: body.mode,
          observation: toBackendObservation(body.observation),
          history: safeHistory,
          ...(body.approvalId ? { approval_id: body.approvalId } : {}),
          form_fields: body.formFields || {},
          tab_id: body.observation.activeTabId,
          ...(body.screenshotDataUrl ? { screenshot_data_url: body.screenshotDataUrl } : {}),
        }),
      },
    );

    if (!res.ok || !res.body) {
      let detail = `Backend turn failed (${res.status})`;
      try {
        const parsed = (await res.json()) as { detail?: string };
        if (typeof parsed.detail === "string") detail = parsed.detail;
      } catch {
        // Ignore parse error.
      }
      throw new Error(detail);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let fullReply = "";
    let finalCitations: Citation[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || "";
      for (const block of blocks) {
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (eventName === "plan" && Array.isArray(payload.steps)) {
          handlers.onPlan?.(payload.steps.filter((s): s is string => typeof s === "string"));
        } else if (eventName === "action" && payload.action && typeof payload.action === "object") {
          handlers.onAction?.(
            fromBackendAction(payload.action as Record<string, unknown>),
            typeof payload.approval_id === "string" ? payload.approval_id : undefined,
          );
        } else if (
          eventName === "approval" &&
          payload.approval &&
          typeof payload.approval === "object"
        ) {
          const ap = payload.approval as Record<string, unknown>;
          const stored = (ap.action || {}) as Record<string, unknown>;
          const rawAction = (payload.action || stored.action || {}) as Record<string, unknown>;
          handlers.onApproval?.({
            id: String(ap.id || ""),
            action: fromBackendAction(rawAction),
            destination: String(ap.destination || ""),
            target_label: String(payload.target_label || stored.target_label || ""),
            reason: String(payload.reason || stored.reason || "Confirm this action."),
            form_fields: (stored.form_fields || {}) as Record<string, string>,
            origin_url: String(stored.origin_url || body.observation.url),
            expires_at: String(ap.expires_at || ""),
          });
        } else if (eventName === "reply") {
          if (typeof payload.delta === "string") {
            fullReply += payload.delta;
            handlers.onReplyChunk?.(payload.delta);
          }
          if (Array.isArray(payload.citations)) {
            finalCitations = payload.citations as Citation[];
          }
          if (payload.done === true) {
            handlers.onReply?.(fullReply, finalCitations);
          }
        } else if (eventName === "usage") {
          handlers.onUsage?.(Number(payload.tokens_used || 0), Number(payload.cost || 0));
        } else if (eventName === "error") {
          handlers.onError?.(String(payload.detail || "Backend error"));
        }
      }
    }
  }
}

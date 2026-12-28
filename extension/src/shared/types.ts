export type AgentMode = "ask" | "act";

export type ProviderKind = "gemini" | "openai-compat" | "mock";

export type ConnectionMode = "backend" | "gemini" | "openai-compat" | "mock";

export interface MemoryItem {
  id: string;
  content: string;
  createdAt: number;
}

export interface BackendUserInfo {
  id: string;
  email: string;
}

export interface ProviderConfig {
  connectionMode: ConnectionMode;
  backendUrl: string;
  backendToken: string;
  backendUser: BackendUserInfo | null;
  activeSessionId: string | null;
  pausedHosts: string[];
  allowLocalPages: boolean;
  provider: ProviderKind;
  apiKey: string;
  hasApiKey?: boolean;
  clearApiKey?: boolean;
  model: string;
  baseUrl: string;
  maxSteps: number;
  maxSeconds: number;
  sendScreenshots: boolean;
  profileText: string;
  memories: MemoryItem[];
  theme: "light" | "dark";
}

export const DEFAULT_CONFIG: ProviderConfig = {
  connectionMode: "backend",
  backendUrl: "http://localhost:8000",
  backendToken: "",
  backendUser: null,
  activeSessionId: null,
  pausedHosts: [],
  allowLocalPages: false,
  provider: "gemini",
  apiKey: "",
  hasApiKey: false,
  model: "gemini-2.5-flash",
  baseUrl: "",
  maxSteps: 15,
  maxSeconds: 120,
  sendScreenshots: false,
  profileText: "",
  memories: [],
  theme: "light",
};

export interface TabInfo {
  id: number;
  title: string;
  url: string;
  active: boolean;
}

export interface PageElement {
  id: number;
  role: string;
  tag: string;
  name: string;
  allLabels?: string;
  type?: string;
  value?: string;
  href?: string;
  unsafeHref?: boolean;
  checked?: boolean;
  disabled?: boolean;
  options?: string[];
  formId?: string;
  formMethod?: string;
  formAction?: string;
  formRole?: string;
  inViewport: boolean;
}

export interface FormSummary {
  id: string;
  label: string;
  method: string;
  action: string;
  fields: string[];
}

export interface PageSnapshot {
  url: string;
  title: string;
  restricted: boolean;
  restrictionReason?: string;
  loginRequired: boolean;
  headings: string[];
  text: string;
  elements: PageElement[];
  links: { text: string; url: string }[];
  forms: FormSummary[];
  activeTabId: number;
  tabs: TabInfo[];
  timestamp: number;
}

export type ToolName =
  | "read_page"
  | "click_element"
  | "type_text"
  | "select_option"
  | "scroll_page"
  | "press_key"
  | "wait_for_element"
  | "navigate"
  | "go_back"
  | "open_tab"
  | "switch_tab"
  | "close_tab"
  | "extract_links"
  | "capture_screenshot";

export type SupportedKey =
  "Enter" | "Escape" | "Tab" | "ArrowDown" | "ArrowUp" | "PageDown" | "PageUp";

export interface AgentAction {
  name: ToolName;
  elementId?: number;
  text?: string;
  value?: string;
  url?: string;
  direction?: "up" | "down";
  key?: SupportedKey;
  tabId?: number;
  label?: string;
}

export interface Citation {
  title: string;
  url?: string;
  source_type?: "page" | "document" | "memory";
  filename?: string;
  excerpt?: string;
}

export interface AgentChoice {
  remaining: string[];
  action?: AgentAction;
  reply?: string;
  citations: Citation[];
}

export interface ApprovalRequest {
  id: string;
  action: AgentAction;
  destination: string;
  targetLabel: string;
  reason: string;
  formFields: Record<string, string>;
  originUrl: string;
  fingerprint?: string;
  expiresAt: number;
}

export type StepStatus = "running" | "done" | "failed" | "awaiting_approval" | "denied" | "blocked";

export interface StepRecord {
  id: string;
  index: number;
  tool: string;
  label: string;
  status: StepStatus;
  action?: AgentAction;
  detail?: string;
  durationMs?: number;
  timestamp: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  mode?: AgentMode;
  provider?: ConnectionMode;
  steps?: StepRecord[];
  citations?: Citation[];
  status?: "running" | "done" | "error" | "stopped";
  timestamp: number;
}

export type RunStatus = "idle" | "running" | "paused" | "awaiting_approval" | "stopped" | "error";

export interface RunState {
  status: RunStatus;
  tabId: number | null;
  url: string;
  title: string;
  restricted: boolean;
  restrictionReason?: string;
  loginRequired: boolean;
  stepsUsed: number;
  maxSteps: number;
  tokensUsed: number;
  error?: string;
  pendingApproval: ApprovalRequest | null;
  messages: ChatMessage[];
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  detail?: string;
  value?: string;
  formFields?: Record<string, string>;
}

export interface ElementInspectResult {
  found: boolean;
  element?: PageElement;
  formFields: Record<string, string>;
  isSearchForm: boolean;
  isSensitive: boolean;
  fingerprint?: string;
}

export type ContentRequest =
  | { type: "PING" }
  | { type: "SNAPSHOT" }
  | { type: "INSPECT_ELEMENT"; elementId: number }
  | { type: "VERIFY_ELEMENT"; elementId: number }
  | { type: "RUN_ACTION"; action: AgentAction }
  | { type: "HIGHLIGHT"; elementId: number; label: string }
  | { type: "CLEAR_HIGHLIGHT" };

export type PanelRequest =
  | { type: "GET_STATE" }
  | { type: "REFRESH_TAB" }
  | { type: "START_RUN"; instruction: string; mode: AgentMode }
  | { type: "PAUSE_RUN" }
  | { type: "RESUME_RUN" }
  | { type: "STOP_RUN" }
  | { type: "RESOLVE_APPROVAL"; approvalId: string; approved: boolean }
  | { type: "SAVE_CONFIG"; config: ProviderConfig }
  | { type: "LOAD_SESSION"; sessionId: string }
  | { type: "CLEAR_CHAT" }
  | { type: "CLEAR_HIGHLIGHT" };

export interface PanelPush {
  type: "STATE_UPDATE";
  state: RunState;
}

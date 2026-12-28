import { checkUrlAllowed, hasSensitive } from "./privacy.ts";
import type {
  AgentAction,
  AgentMode,
  ApprovalRequest,
  ElementInspectResult,
  PageSnapshot,
  ToolName,
} from "./types.ts";

export const READ_ONLY_TOOLS: ReadonlySet<ToolName> = new Set([
  "read_page",
  "extract_links",
  "scroll_page",
  "capture_screenshot",
  "wait_for_element",
]);

const CONSEQUENTIAL_VERBS =
  /\b(submit(?:ting)?|send(?:ing)?|apply(?:ing)?|buy(?:ing)?|purchase|payment|pay\s+now|pay\b|check\s*out|place\s+order|complete\s+order|order\s+now|book(?:ing)?|reserve|delete|remove|erase|publish|post(?:ing)?|confirm|transfer|wire|withdraw|sign\s*up|create\s+account|register|unsubscribe|upload|save\s+changes|update\s+settings|deactivate|close\s+account|authorize|accept|agree|proceed|finalize|revoke|refund|terminate|deploy|invite|donate|reset|grant\s+access|share)\b/i;

const SEARCH_HINT = /\b(search|filter|find|lookup|query)\b/i;
const SUBMITTER_TYPES = new Set(["submit", "image"]);
const SHEET_CELL_RE = /^[A-Z]{1,2}[1-9]\d{0,3}$/;
const UNSAFE_SHEET_FORMULA =
  /^\s*=\s*(?:import(?:data|xml|html|feed|range)|image|webservice)\s*\(/i;

export function isGoogleSheetsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === "docs.google.com" &&
      parsed.pathname.startsWith("/spreadsheets/")
    );
  } catch {
    return false;
  }
}

export const APPROVAL_TTL_MS = 120_000;

export type PolicyDecision =
  | { kind: "allow" }
  | { kind: "block"; reason: string }
  | { kind: "approve"; reason: string; destination: string; targetLabel: string };

export function canonicalFields(fields: Record<string, string>): string {
  const entries = Object.entries(fields).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function isStrictSearchContext(snapshot: PageSnapshot, inspect?: ElementInspectResult): boolean {
  if (!inspect?.element || !inspect.isSearchForm) return false;
  const el = inspect.element;
  if (el.formMethod && el.formMethod !== "get") return false;
  if (el.formAction && !sameOrigin(snapshot.url, el.formAction)) return false;
  if (el.type === "textarea" || el.tag === "textarea") return false;
  const combined = `${el.name} ${el.allLabels || ""}`;
  if (CONSEQUENTIAL_VERBS.test(combined)) return false;
  return (
    el.role === "searchbox" ||
    el.type === "search" ||
    SEARCH_HINT.test(combined) ||
    el.type === "submit"
  );
}

export function evaluatePolicy(
  action: AgentAction,
  snapshot: PageSnapshot,
  mode: AgentMode,
  inspect?: ElementInspectResult,
  options?: { allowLocalPages?: boolean; allowedTabIds?: Set<number>; runTabId?: number | null },
): PolicyDecision {
  if (
    snapshot.restricted &&
    action.name !== "open_tab" &&
    action.name !== "navigate" &&
    action.name !== "switch_tab"
  ) {
    return {
      kind: "block",
      reason: snapshot.restrictionReason || "This page cannot be controlled.",
    };
  }

  if (mode === "ask" && !READ_ONLY_TOOLS.has(action.name)) {
    return {
      kind: "block",
      reason: "Switch to Act mode to let SiteNav interact with or navigate this page.",
    };
  }

  for (const field of [action.text, action.value, action.url]) {
    if (field && hasSensitive(field)) {
      return {
        kind: "block",
        reason: "Credentials, card numbers, tokens, and secret-shaped values are blocked.",
      };
    }
  }

  if (action.name === "navigate" || action.name === "open_tab") {
    if (!action.url) {
      return { kind: "block", reason: "Navigation requires a destination URL." };
    }
    const urlCheck = checkUrlAllowed(action.url, { allowLocalPages: options?.allowLocalPages });
    if (!urlCheck.allowed) {
      return { kind: "block", reason: urlCheck.reason || "Destination URL is blocked." };
    }
    if (snapshot.loginRequired) {
      return {
        kind: "approve",
        reason: "Navigate away from a login page.",
        destination: action.url,
        targetLabel: new URL(action.url).hostname,
      };
    }
    if (snapshot.url && !sameOrigin(snapshot.url, action.url)) {
      return {
        kind: "approve",
        reason:
          action.name === "open_tab"
            ? "Open a different website in a new tab."
            : "Navigate this tab to a different website.",
        destination: action.url,
        targetLabel: new URL(action.url).hostname,
      };
    }
    return { kind: "allow" };
  }

  if (action.name === "switch_tab" || action.name === "close_tab") {
    if (action.tabId === undefined) {
      return { kind: "block", reason: "Missing target tab ID." };
    }
    const knownTab = snapshot.tabs.find((t) => t.id === action.tabId);
    if (!knownTab) {
      return { kind: "block", reason: "Target tab is not in the current browser window." };
    }
    if (action.name === "close_tab" && !options?.allowedTabIds?.has(action.tabId)) {
      return {
        kind: "approve",
        reason: "Close a tab that SiteNav did not open.",
        destination: knownTab.url || knownTab.title,
        targetLabel: knownTab.title || `Tab ${action.tabId}`,
      };
    }
    if (
      action.name === "switch_tab" &&
      options?.runTabId !== undefined &&
      options?.runTabId !== null &&
      action.tabId !== options.runTabId &&
      !options?.allowedTabIds?.has(action.tabId)
    ) {
      return {
        kind: "approve",
        reason: "Switch control to another browser tab.",
        destination: knownTab.url || knownTab.title,
        targetLabel: knownTab.title || `Tab ${action.tabId}`,
      };
    }
    return { kind: "allow" };
  }

  if (READ_ONLY_TOOLS.has(action.name) || action.name === "go_back") {
    return { kind: "allow" };
  }

  if (action.name === "fill_sheet_rows") {
    if (snapshot.loginRequired) {
      return {
        kind: "block",
        reason: "Sign in directly in the browser tab. SiteNav does not automate login forms.",
      };
    }
    if (!isGoogleSheetsUrl(snapshot.url)) {
      return {
        kind: "block",
        reason: "fill_sheet_rows is only allowed on Google Sheets tabs.",
      };
    }
    if (!action.startCell || !SHEET_CELL_RE.test(action.startCell)) {
      return {
        kind: "block",
        reason: "fill_sheet_rows requires a valid starting cell such as A1.",
      };
    }
    if (!Array.isArray(action.rows) || action.rows.length === 0 || action.rows.length > 50) {
      return {
        kind: "block",
        reason: "fill_sheet_rows accepts between 1 and 50 rows per call.",
      };
    }
    let totalCells = 0;
    for (const row of action.rows) {
      if (!Array.isArray(row) || row.length > 20) {
        return {
          kind: "block",
          reason: "Each spreadsheet row must have at most 20 columns.",
        };
      }
      totalCells += row.length;
      if (totalCells > 400) {
        return {
          kind: "block",
          reason: "Spreadsheet update exceeds the 400-cell limit per call.",
        };
      }
      for (const cell of row) {
        if (typeof cell !== "string" || cell.length > 500) {
          return {
            kind: "block",
            reason: "Each spreadsheet cell must be text up to 500 characters.",
          };
        }
        if (hasSensitive(cell)) {
          return {
            kind: "block",
            reason: "Credentials, card numbers, tokens, and secret-shaped values are blocked.",
          };
        }
        if (UNSAFE_SHEET_FORMULA.test(cell)) {
          return {
            kind: "block",
            reason: "External data-fetching spreadsheet formulas are blocked.",
          };
        }
      }
    }
    return { kind: "allow" };
  }

  if (
    snapshot.loginRequired &&
    (action.name === "type_text" ||
      action.name === "select_option" ||
      action.name === "click_element" ||
      action.name === "press_key")
  ) {
    return {
      kind: "block",
      reason: "Sign in directly in the browser tab. SiteNav does not automate login forms.",
    };
  }

  if (action.elementId !== undefined && inspect && !inspect.found) {
    return {
      kind: "block",
      reason: "Target element no longer matches the active page snapshot.",
    };
  }

  if (inspect?.isSensitive) {
    return {
      kind: "block",
      reason: "Password, one-time code, and payment fields cannot be edited by SiteNav.",
    };
  }

  if (action.name === "press_key" && !action.key) {
    return {
      kind: "block",
      reason: "Keyboard action must specify an explicit supported key.",
    };
  }

  const target = inspect?.element;
  const targetLabel =
    target?.name ||
    action.label ||
    (action.elementId ? `Element #${action.elementId}` : action.name);
  const combinedLabels = `${target?.name || ""} ${target?.allLabels || ""}`.trim();
  const destination = target?.formAction || target?.href || snapshot.url;

  if (action.name === "type_text" || action.name === "select_option") {
    if (target?.type === "file") {
      return {
        kind: "approve",
        reason: "Attach or change a file upload input.",
        destination,
        targetLabel,
      };
    }
    if (target?.type === "password") {
      return { kind: "block", reason: "Password fields are blocked." };
    }
    return { kind: "allow" };
  }

  if (action.name === "click_element") {
    if (target?.unsafeHref) {
      return { kind: "block", reason: "Target link uses a restricted or executable URL scheme." };
    }
    if (target?.href) {
      const check = checkUrlAllowed(target.href, { allowLocalPages: options?.allowLocalPages });
      if (!check.allowed) {
        return { kind: "block", reason: check.reason || "Target link is blocked." };
      }
    }
    if (target?.formAction) {
      const formCheck = checkUrlAllowed(target.formAction, {
        allowLocalPages: options?.allowLocalPages,
      });
      if (!formCheck.allowed) {
        return { kind: "block", reason: formCheck.reason || "Form destination is blocked." };
      }
    }
    if (target?.type === "file") {
      return {
        kind: "approve",
        reason: "Open a file upload control.",
        destination,
        targetLabel,
      };
    }
    if (CONSEQUENTIAL_VERBS.test(combinedLabels)) {
      return {
        kind: "approve",
        reason: `Consequential action detected ("${targetLabel}"). Confirm before clicking.`,
        destination,
        targetLabel,
      };
    }
    if (
      target?.type &&
      SUBMITTER_TYPES.has(target.type) &&
      !isStrictSearchContext(snapshot, inspect)
    ) {
      return {
        kind: "approve",
        reason: "Submit a form on this page.",
        destination,
        targetLabel,
      };
    }
    if (
      target?.formAction &&
      !sameOrigin(snapshot.url, target.formAction) &&
      target?.type &&
      SUBMITTER_TYPES.has(target.type)
    ) {
      return {
        kind: "approve",
        reason: "Send form data to another origin.",
        destination: target.formAction,
        targetLabel,
      };
    }
    if (target?.href && !sameOrigin(snapshot.url, target.href)) {
      return {
        kind: "approve",
        reason: "Open a link on a different website.",
        destination: target.href,
        targetLabel,
      };
    }
    return { kind: "allow" };
  }

  if (
    action.name === "press_key" &&
    action.key === "Enter" &&
    !isStrictSearchContext(snapshot, inspect)
  ) {
    return {
      kind: "approve",
      reason: "Pressing Enter may submit the active form.",
      destination,
      targetLabel,
    };
  }

  return { kind: "allow" };
}

export function isApprovalValid(
  approval: ApprovalRequest,
  action: AgentAction,
  snapshot: PageSnapshot,
  formFields: Record<string, string>,
  freshInspect?: ElementInspectResult,
  now = Date.now(),
): boolean {
  if (approval.expiresAt <= now) return false;
  if (approval.originUrl !== snapshot.url) return false;
  if (JSON.stringify(approval.action) !== JSON.stringify(action)) return false;
  if (canonicalFields(approval.formFields) !== canonicalFields(formFields)) return false;
  if (action.elementId !== undefined) {
    if (!freshInspect?.found || freshInspect.isSensitive) return false;
    if (snapshot.restricted || snapshot.loginRequired) return false;
    if (approval.fingerprint && freshInspect.fingerprint !== approval.fingerprint) return false;
  }
  return true;
}

export function createApproval(
  id: string,
  action: AgentAction,
  decision: Extract<PolicyDecision, { kind: "approve" }>,
  originUrl: string,
  formFields: Record<string, string>,
  fingerprint?: string,
  now = Date.now(),
): ApprovalRequest {
  return {
    id,
    action,
    destination: decision.destination,
    targetLabel: decision.targetLabel,
    reason: decision.reason,
    formFields: { ...formFields },
    originUrl,
    fingerprint,
    expiresAt: now + APPROVAL_TTL_MS,
  };
}

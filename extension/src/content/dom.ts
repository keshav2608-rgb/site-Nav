import {
  checkUrlAllowed,
  hasSensitive,
  redactSensitiveSpans,
  redactUrl,
} from "../shared/privacy.ts";
import type {
  ElementInspectResult,
  FormSummary,
  PageElement,
  PageSnapshot,
} from "../shared/types.ts";

export const ID_ATTR = "data-sitenav-id";
const HIGHLIGHT_ID = "__sitenav_highlight_overlay";
export const MAX_ELEMENTS = 120;
const MAX_TEXT_CHARS = 9000;
const MAX_LINKS = 40;

const INTERACTIVE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button",
  "input",
  "textarea",
  "select",
  "summary",
  "[contenteditable='true']",
  "[role='button']",
  "[role='link']",
  "[role='textbox']",
  "[role='searchbox']",
  "[role='combobox']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='tab']",
  "[role='menuitem']",
].join(",");

const SENSITIVE_AUTOCOMPLETE = /\b(?:password|one-time-code|cc-[\w-]+)\b/i;
const SENSITIVE_META =
  /(?:^|[\s_-])(?:password|passwd|pwd|passcode|otp|2fa|mfa|totp|verification\s*code|recovery\s*code|security\s*code|pin|cvv|cvc|csc|ssn|card\s*number|cardnumber|expir(?:y|ation)|routing|iban|account\s*number|api\s*key|secret|access\s*token)(?:$|[\s_-])/i;

const PAYMENT_IFRAME_HINT =
  /stripe|paypal|adyen|braintree|checkout|square|recurly|accounts\.google|login\.microsoftonline/i;

function isTransparentColor(color: string): boolean {
  const m = color.match(/rgba?\(([^)]+)\)/i);
  if (!m) return false;
  const parts = m[1].split(",").map((p) => Number.parseFloat(p.trim()));
  return parts.length >= 4 && parts[3] < 0.05;
}

function isHiddenOrCloaked(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return true;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return true;
  const opacity = Number.parseFloat(style.opacity || "1");
  if (opacity < 0.1) return true;
  if (/opacity\(\s*0(?:\.0+)?\s*\)/i.test(style.filter || "")) return true;
  const fontSize = Number.parseFloat(style.fontSize || "12");
  if (fontSize < 2) return true;
  if (/inset\(\s*100%|inset\(\s*50%/i.test(style.clipPath || "")) return true;
  if (isTransparentColor(style.color || "")) return true;
  return false;
}

function isVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (isHiddenOrCloaked(el)) return false;
  let parent: HTMLElement | null = el.parentElement;
  while (parent) {
    if (isHiddenOrCloaked(parent)) return false;
    parent = parent.parentElement;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 1 || rect.height <= 1) return false;
  if (rect.right < -200 || rect.bottom < -200 || rect.left > 20000) return false;
  return true;
}

function isInViewport(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return (
    rect.bottom >= 0 &&
    rect.right >= 0 &&
    rect.top <= (window.innerHeight || document.documentElement.clientHeight) &&
    rect.left <= (window.innerWidth || document.documentElement.clientWidth)
  );
}

function getLabelText(el: Element): string {
  const parts: string[] = [];
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel) parts.push(ariaLabel);
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy) {
    for (const id of labelledBy.split(/\s+/)) {
      const target = document.getElementById(id);
      if (target && isVisible(target)) {
        parts.push(target.textContent || "");
      }
    }
  }
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    if (el.labels) {
      for (const lbl of Array.from(el.labels)) {
        if (isVisible(lbl)) parts.push(lbl.textContent || "");
      }
    }
    if ("placeholder" in el && el.placeholder) parts.push(el.placeholder);
  }
  const title = el.getAttribute("title");
  if (title) parts.push(title);
  return parts.join(" ").trim();
}

export function isSensitiveElement(el: Element): boolean {
  const style = el instanceof HTMLElement ? window.getComputedStyle(el) : null;
  if (style) {
    const textSecurity = style.getPropertyValue("-webkit-text-security");
    if (textSecurity && textSecurity !== "none") return true;
  }
  if (el instanceof HTMLInputElement && el.type.toLowerCase() === "password") {
    return true;
  }
  if (
    !(
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement ||
      (el instanceof HTMLElement && el.isContentEditable)
    )
  ) {
    return false;
  }
  const ac = el.getAttribute("autocomplete") || "";
  if (SENSITIVE_AUTOCOMPLETE.test(ac)) return true;
  const meta = `${el.getAttribute("name") || ""} ${el.id || ""} ${getLabelText(el)}`;
  return SENSITIVE_META.test(meta);
}

function getRole(el: Element): string {
  const explicit = el.getAttribute("role");
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === "a" || tag === "area") return "link";
  if (tag === "button" || tag === "summary") return "button";
  if (tag === "textarea") return "textbox";
  if (tag === "select") return "combobox";
  if (tag === "input") {
    const type = (el as HTMLInputElement).type.toLowerCase();
    if (type === "search") return "searchbox";
    if (type === "submit" || type === "button" || type === "reset" || type === "image") {
      return "button";
    }
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (type === "file") return "file";
    return "textbox";
  }
  return tag;
}

function cleanLabel(text: string): string {
  return redactSensitiveSpans(text).replace(/\s+/g, " ").trim().slice(0, 120);
}

function getAccessibleName(el: Element): string {
  const ariaLabel = el.getAttribute("aria-label");
  if (ariaLabel?.trim()) return cleanLabel(ariaLabel);

  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => {
        const node = document.getElementById(id);
        return node && isVisible(node) ? node.textContent || "" : "";
      })
      .join(" ")
      .trim();
    if (text) return cleanLabel(text);
  }

  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    if (el.labels && el.labels.length > 0) {
      const labelText = Array.from(el.labels)
        .filter(isVisible)
        .map((l) => l.textContent || "")
        .join(" ")
        .trim();
      if (labelText) return cleanLabel(labelText);
    }
    if (
      el instanceof HTMLInputElement &&
      ["submit", "button", "reset"].includes(el.type.toLowerCase()) &&
      el.value
    ) {
      return cleanLabel(el.value);
    }
    if (el instanceof HTMLInputElement && el.type.toLowerCase() === "image" && el.alt) {
      return cleanLabel(el.alt);
    }
    if ("placeholder" in el && el.placeholder) {
      return cleanLabel(el.placeholder);
    }
  }

  if (el instanceof HTMLElement && el.textContent?.trim()) {
    return cleanLabel(el.textContent);
  }
  const title = el.getAttribute("title");
  if (title?.trim()) return cleanLabel(title);
  return cleanLabel(el.getAttribute("name") || el.id || el.tagName.toLowerCase());
}

function getAllLabels(el: Element): string {
  const parts = [
    el.getAttribute("aria-label") || "",
    el instanceof HTMLElement ? el.textContent || "" : "",
    el.getAttribute("title") || "",
    el instanceof HTMLInputElement && ["submit", "button", "reset"].includes(el.type.toLowerCase())
      ? el.value
      : "",
    el instanceof HTMLInputElement && el.type.toLowerCase() === "image" ? el.alt : "",
    el.getAttribute("name") || "",
  ];
  return cleanLabel(parts.filter(Boolean).join(" | "));
}

function parseHref(el: Element): { href?: string; unsafeHref?: boolean } {
  const raw = el.getAttribute("href");
  if (!raw) return {};
  try {
    const parsed = new URL(raw, location.href);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return { href: redactUrl(parsed.href).slice(0, 1024), unsafeHref: false };
    }
    return { unsafeHref: true };
  } catch {
    return { unsafeHref: true };
  }
}

function resolveForm(el: Element): HTMLFormElement | null {
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLButtonElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return el.form;
  }
  return el.closest("form");
}

function getFormAction(el: Element, form: HTMLFormElement | null): string | undefined {
  const raw = el.getAttribute("formaction") || form?.getAttribute("action");
  if (!raw) return form ? redactUrl(location.href) : undefined;
  try {
    return redactUrl(new URL(raw, location.href).href).slice(0, 1024);
  } catch {
    return undefined;
  }
}

function getFormMethod(el: Element, form: HTMLFormElement | null): string | undefined {
  const raw = el.getAttribute("formmethod") || form?.getAttribute("method");
  return raw ? raw.toLowerCase() : form ? "get" : undefined;
}

function sameOriginUrl(a: string, b?: string): boolean {
  if (!b) return true;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export function isSearchForm(el: Element | null, form: HTMLFormElement | null): boolean {
  if (!form) return false;
  const method = getFormMethod(el || form, form) || "get";
  if (method !== "get") return false;
  const action = getFormAction(el || form, form);
  if (action && !sameOriginUrl(location.href, action)) return false;

  const controls = Array.from(form.elements).filter(
    (item): item is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
      item instanceof HTMLInputElement ||
      item instanceof HTMLTextAreaElement ||
      item instanceof HTMLSelectElement,
  );
  if (controls.length > 4) return false;
  if (controls.some((c) => isSensitiveElement(c))) return false;
  if ((form.getAttribute("role") || "").toLowerCase() === "search") return true;
  if (action && /\/search\b/i.test(new URL(action, location.href).pathname)) return true;
  return controls.some(
    (c) =>
      (c instanceof HTMLInputElement && c.type.toLowerCase() === "search") ||
      /\b(search|query|q)\b/i.test(`${c.name} ${c.id} ${c.getAttribute("aria-label") || ""}`),
  );
}

export function getFormFieldsSnapshot(form: HTMLFormElement | null): Record<string, string> {
  if (!form) return {};
  const counts = new Map<string, number>();
  const pairs: [string, string][] = [];
  for (const raw of Array.from(form.elements)) {
    if (
      !(
        raw instanceof HTMLInputElement ||
        raw instanceof HTMLTextAreaElement ||
        raw instanceof HTMLSelectElement
      )
    ) {
      continue;
    }
    if (
      raw instanceof HTMLInputElement &&
      ["submit", "button", "reset", "image"].includes(raw.type.toLowerCase())
    ) {
      continue;
    }
    const baseLabel =
      raw instanceof HTMLInputElement && raw.type.toLowerCase() === "hidden"
        ? `[hidden] ${raw.name || raw.id || "field"}`
        : getAccessibleName(raw);
    const seen = (counts.get(baseLabel) || 0) + 1;
    counts.set(baseLabel, seen);
    const key = seen > 1 ? `${baseLabel} #${seen}` : baseLabel;

    if (isSensitiveElement(raw)) {
      pairs.push([key, "[redacted sensitive field]"]);
      continue;
    }
    if (raw instanceof HTMLInputElement && raw.type.toLowerCase() === "checkbox") {
      pairs.push([key, raw.checked ? "checked" : "unchecked"]);
      continue;
    }
    if (raw instanceof HTMLInputElement && raw.type.toLowerCase() === "radio" && !raw.checked) {
      continue;
    }
    const value = raw.value.trim();
    if (!value) continue;
    pairs.push([key, hasSensitive(value) ? "[redacted]" : value.slice(0, 200)]);
  }
  pairs.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(pairs);
}

function toPageElement(el: Element, id: number): PageElement {
  const form = resolveForm(el);
  const base: PageElement = {
    id,
    role: getRole(el),
    tag: el.tagName.toLowerCase(),
    name: getAccessibleName(el),
    allLabels: getAllLabels(el),
    inViewport: isInViewport(el),
  };

  if (el instanceof HTMLInputElement) {
    base.type = el.type.toLowerCase();
    base.disabled = el.disabled;
    if (el.type === "checkbox" || el.type === "radio") {
      base.checked = el.checked;
    } else if (
      !isSensitiveElement(el) &&
      !["submit", "button", "reset", "image", "hidden"].includes(base.type) &&
      el.value
    ) {
      base.value = hasSensitive(el.value) ? "[redacted]" : el.value.slice(0, 160);
    }
  } else if (el instanceof HTMLButtonElement) {
    base.type = el.type.toLowerCase();
    base.disabled = el.disabled;
  } else if (el instanceof HTMLTextAreaElement) {
    base.disabled = el.disabled;
    if (!isSensitiveElement(el) && el.value) {
      base.value = hasSensitive(el.value) ? "[redacted]" : el.value.slice(0, 160);
    }
  } else if (el instanceof HTMLSelectElement) {
    base.disabled = el.disabled;
    if (!isSensitiveElement(el)) {
      base.value = hasSensitive(el.value) ? "[redacted]" : el.value.slice(0, 120);
      base.options = Array.from(el.options)
        .slice(0, 25)
        .map((opt) => cleanLabel(opt.value || opt.text));
    }
  }

  const hrefInfo = parseHref(el);
  if (hrefInfo.href) base.href = hrefInfo.href;
  if (hrefInfo.unsafeHref) base.unsafeHref = true;

  if (form) {
    base.formId = form.id || form.getAttribute("aria-label") || undefined;
    base.formMethod = getFormMethod(el, form);
    base.formRole = form.getAttribute("role") || undefined;
    base.formAction = getFormAction(el, form);
  } else if (el.hasAttribute("formaction")) {
    base.formAction = getFormAction(el, null);
    base.formMethod = getFormMethod(el, null);
  }
  return base;
}

function elementFingerprint(el: Element): string {
  const form = resolveForm(el);
  const hrefInfo = parseHref(el);
  return JSON.stringify([
    el.tagName.toLowerCase(),
    getRole(el),
    el instanceof HTMLInputElement || el instanceof HTMLButtonElement ? el.type.toLowerCase() : "",
    getAccessibleName(el),
    getAllLabels(el),
    hrefInfo.href || "",
    Boolean(hrefInfo.unsafeHref),
    getFormAction(el, form) || "",
    getFormMethod(el, form) || "",
  ]);
}

function extractVisibleText(): string {
  const root = document.body;
  if (!root) return "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template") {
        return NodeFilter.FILTER_REJECT;
      }
      if (!node.nodeValue?.trim()) return NodeFilter.FILTER_SKIP;
      if (!isVisible(parent)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const chunks: string[] = [];
  let total = 0;
  let current = walker.nextNode();
  while (current && total < MAX_TEXT_CHARS) {
    const piece = (current.nodeValue || "").replace(/\s+/g, " ").trim();
    if (piece) {
      chunks.push(piece);
      total += piece.length + 1;
    }
    current = walker.nextNode();
  }
  return redactSensitiveSpans(chunks.join("\n")).slice(0, MAX_TEXT_CHARS);
}

function detectSensitivePage(): boolean {
  const host = location.hostname.toLowerCase();
  if (host === "accounts.google.com" || host === "login.microsoftonline.com") {
    return true;
  }
  const sensitiveInputs = document.querySelectorAll(
    "input[type='password'], input[autocomplete*='one-time-code'], input[autocomplete*='cc-']",
  );
  for (const input of Array.from(sensitiveInputs)) {
    if (isVisible(input)) return true;
  }
  for (const frame of Array.from(document.querySelectorAll("iframe"))) {
    if (!isVisible(frame)) continue;
    const rect = frame.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 60) continue;
    const src = frame.getAttribute("src") || "";
    if (PAYMENT_IFRAME_HINT.test(src)) return true;
  }
  return false;
}

export function findByIndex(id: number): Element | null {
  return document.querySelector(`[${ID_ATTR}="${id}"]`);
}

export function inspectElement(id: number): ElementInspectResult {
  const el = findByIndex(id);
  if (!el) {
    return { found: false, formFields: {}, isSearchForm: false, isSensitive: false };
  }
  const form = resolveForm(el);
  return {
    found: true,
    element: toPageElement(el, id),
    formFields: getFormFieldsSnapshot(form),
    isSearchForm: isSearchForm(el, form),
    isSensitive: isSensitiveElement(el),
    fingerprint: elementFingerprint(el),
  };
}

export function captureSnapshot(
  allowLocalPages = false,
): Omit<PageSnapshot, "activeTabId" | "tabs"> {
  const url = redactUrl(location.href);
  if (document.contentType === "application/pdf") {
    return {
      url,
      title: document.title || "",
      restricted: true,
      restrictionReason: "Built-in PDF viewer pages cannot be inspected directly.",
      loginRequired: false,
      headings: [],
      text: "",
      elements: [],
      links: [],
      forms: [],
      timestamp: Date.now(),
    };
  }
  const check = checkUrlAllowed(location.href, { allowLocalPages });
  if (!check.allowed) {
    return {
      url,
      title: redactSensitiveSpans(document.title || ""),
      restricted: true,
      restrictionReason: check.reason,
      loginRequired: false,
      headings: [],
      text: "",
      elements: [],
      links: [],
      forms: [],
      timestamp: Date.now(),
    };
  }

  for (const prev of document.querySelectorAll(`[${ID_ATTR}]`)) {
    prev.removeAttribute(ID_ATTR);
  }

  const loginRequired = detectSensitivePage();

  const candidates = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR))
    .filter(isVisible)
    .filter((el) => !isSensitiveElement(el));

  candidates.sort((a, b) => Number(isInViewport(b)) - Number(isInViewport(a)));

  const elements: PageElement[] = [];
  let nextId = 1;
  for (const el of candidates) {
    if (elements.length >= MAX_ELEMENTS) break;
    const id = nextId++;
    el.setAttribute(ID_ATTR, String(id));
    elements.push(toPageElement(el, id));
  }

  const headings = Array.from(document.querySelectorAll("h1, h2, h3, [role='heading']"))
    .filter(isVisible)
    .map((h) => cleanLabel(h.textContent || ""))
    .filter(Boolean)
    .slice(0, 30);

  const links: { text: string; url: string }[] = [];
  const seenUrls = new Set<string>();
  for (const a of Array.from(document.querySelectorAll("a[href]")).filter(isVisible)) {
    if (links.length >= MAX_LINKS) break;
    const info = parseHref(a);
    if (!info.href || info.unsafeHref || seenUrls.has(info.href)) continue;
    seenUrls.add(info.href);
    links.push({ text: getAccessibleName(a), url: info.href });
  }

  const forms: FormSummary[] = Array.from(document.querySelectorAll("form"))
    .filter(isVisible)
    .slice(0, 12)
    .map((form, i) => ({
      id: form.id || `form-${i + 1}`,
      label: cleanLabel(
        form.getAttribute("aria-label") ||
          form.id ||
          (isSearchForm(form, form) ? "Search form" : "Form"),
      ),
      method: getFormMethod(form, form) || "get",
      action: getFormAction(form, form) || url,
      fields: Object.keys(getFormFieldsSnapshot(form)).slice(0, 12),
    }));

  const rawText = loginRequired
    ? "Sensitive login, verification, or payment form detected. Complete it directly in the browser tab."
    : extractVisibleText();

  return {
    url,
    title: redactSensitiveSpans(document.title || "").slice(0, 240),
    restricted: false,
    loginRequired,
    headings,
    text: rawText,
    elements,
    links,
    forms,
    timestamp: Date.now(),
  };
}

export function clearHighlight(): void {
  document.getElementById(HIGHLIGHT_ID)?.remove();
}

export function highlightElement(id: number, label: string, scroll = false): void {
  clearHighlight();
  const el = findByIndex(id);
  if (!(el instanceof HTMLElement)) return;
  if (scroll) {
    el.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  const rect = el.getBoundingClientRect();
  const overlay = document.createElement("div");
  overlay.id = HIGHLIGHT_ID;
  overlay.setAttribute("aria-hidden", "true");
  Object.assign(overlay.style, {
    position: "fixed",
    left: `${Math.max(0, rect.left - 3)}px`,
    top: `${Math.max(0, rect.top - 3)}px`,
    width: `${rect.width + 6}px`,
    height: `${rect.height + 6}px`,
    border: "2px solid #254edc",
    borderRadius: "8px",
    backgroundColor: "rgba(37, 78, 220, 0.08)",
    boxShadow: "0 0 0 3px rgba(37, 78, 220, 0.16)",
    pointerEvents: "none",
    zIndex: "2147483647",
    boxSizing: "border-box",
  });
  const chip = document.createElement("div");
  chip.textContent = label.slice(0, 48);
  Object.assign(chip.style, {
    position: "absolute",
    left: "-2px",
    top: rect.top > 28 ? "-24px" : `${rect.height + 6}px`,
    backgroundColor: "#254edc",
    color: "#ffffff",
    fontFamily: "system-ui, -apple-system, sans-serif",
    fontSize: "11px",
    fontWeight: "600",
    lineHeight: "18px",
    padding: "1px 7px",
    borderRadius: "5px",
    whiteSpace: "nowrap",
    maxWidth: "240px",
    overflow: "hidden",
    textOverflow: "ellipsis",
  });
  overlay.appendChild(chip);
  document.documentElement.appendChild(overlay);
}

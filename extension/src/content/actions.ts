import { hasSensitive } from "../shared/privacy.ts";
import type { ActionResult, AgentAction } from "../shared/types.ts";
import {
  clearHighlight,
  findByIndex,
  getFormFieldsSnapshot,
  highlightElement,
  isSensitiveElement,
} from "./dom.ts";

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function setNativeSelectValue(el: HTMLSelectElement, raw: string): boolean {
  const target = raw.trim().toLowerCase();
  const match = Array.from(el.options).find(
    (opt) => opt.value.toLowerCase() === target || opt.text.trim().toLowerCase() === target,
  );
  if (!match) return false;
  const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  if (descriptor?.set) {
    descriptor.set.call(el, match.value);
  } else {
    el.value = match.value;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}

export async function runDomAction(action: AgentAction): Promise<ActionResult> {
  if (action.name === "scroll_page") {
    const delta = Math.round(window.innerHeight * 0.78) * (action.direction === "up" ? -1 : 1);
    window.scrollBy({ top: delta, behavior: "instant" });
    return { ok: true, detail: `Scrolled ${action.direction === "up" ? "up" : "down"}` };
  }

  if (action.name === "read_page" || action.name === "extract_links") {
    return { ok: true, detail: "Page read" };
  }

  if (action.name === "wait_for_element") {
    const query = (action.text || action.label || "").trim().toLowerCase();
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (action.elementId && findByIndex(action.elementId)) {
        return { ok: true, detail: `Element #${action.elementId} ready` };
      }
      if (query && (document.body?.textContent || "").toLowerCase().includes(query)) {
        return { ok: true, detail: `Found "${action.text || action.label}"` };
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return { ok: false, error: "Element did not appear before timeout." };
  }

  if (action.name === "press_key" && !action.key) {
    return { ok: false, error: "Keyboard action missing explicit key." };
  }

  if (!action.elementId && action.name !== "press_key") {
    return { ok: false, error: "Missing target element ID." };
  }

  const el = action.elementId ? findByIndex(action.elementId) : document.activeElement;
  if (!(el instanceof HTMLElement)) {
    return { ok: false, error: "Target element is no longer on the page." };
  }

  if (isSensitiveElement(el)) {
    return { ok: false, error: "Sensitive input fields are blocked." };
  }

  if (action.name === "click_element") {
    const rawHref = el.getAttribute("href");
    if (rawHref) {
      try {
        const parsed = new URL(rawHref, location.href);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return { ok: false, error: "Blocked non-HTTP(S) link scheme." };
        }
      } catch {
        return { ok: false, error: "Blocked invalid link URL." };
      }
    }
  }

  if (action.elementId) {
    highlightElement(action.elementId, action.label || action.name.replace(/_/g, " "), true);
  }

  try {
    if (action.name === "click_element") {
      el.scrollIntoView({ block: "nearest", behavior: "instant" });
      el.focus({ preventScroll: true });
      el.click();
      return {
        ok: true,
        detail: `Clicked ${action.label || el.textContent?.trim().slice(0, 60) || el.tagName.toLowerCase()}`,
      };
    }

    if (action.name === "type_text") {
      const value = action.text ?? action.value ?? "";
      if (hasSensitive(value)) {
        return { ok: false, error: "Sensitive credential-shaped text blocked." };
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.disabled || el.readOnly) {
          return { ok: false, error: "Input field is disabled or read-only." };
        }
        el.focus({ preventScroll: true });
        setNativeValue(el, value);
        el.dispatchEvent(new Event("blur", { bubbles: true }));
        if (el.value !== value) {
          return { ok: false, error: "Page rejected the typed value." };
        }
        return {
          ok: true,
          detail: `Entered text into ${action.label || el.name || "field"}`,
          value: el.value,
          formFields: getFormFieldsSnapshot(el.form),
        };
      }
      if (el.isContentEditable) {
        el.focus({ preventScroll: true });
        el.textContent = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        return { ok: true, detail: "Updated editable text" };
      }
      return { ok: false, error: "Selected element is not a text input." };
    }

    if (action.name === "select_option") {
      const value = action.value ?? action.text ?? "";
      if (!(el instanceof HTMLSelectElement)) {
        return { ok: false, error: "Selected element is not a dropdown." };
      }
      if (!setNativeSelectValue(el, value)) {
        return { ok: false, error: `Option "${value}" not found.` };
      }
      return { ok: true, detail: `Selected "${value}"`, value: el.value };
    }

    if (action.name === "press_key" && action.key) {
      const key = action.key;
      el.focus({ preventScroll: true });
      const init: KeyboardEventInit = { key, code: key, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent("keydown", init));
      el.dispatchEvent(new KeyboardEvent("keypress", init));
      el.dispatchEvent(new KeyboardEvent("keyup", init));
      if (
        key === "Enter" &&
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
        el.form
      ) {
        el.form.requestSubmit();
      }
      if (key === "Escape") {
        const dialog = el.closest("dialog");
        if (dialog?.open) dialog.close();
      }
      return { ok: true, detail: `Pressed ${key}` };
    }

    return { ok: false, error: `Unsupported action: ${action.name}` };
  } finally {
    window.setTimeout(clearHighlight, 1100);
  }
}

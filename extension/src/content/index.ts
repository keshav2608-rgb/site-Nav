import type { ContentRequest } from "../shared/types.ts";
import { getElementRect, getSheetNameBoxRect, getSheetTargets, runDomAction } from "./actions.ts";
import { captureSnapshot, clearHighlight, highlightElement, inspectElement } from "./dom.ts";

declare global {
  interface Window {
    __sitenavContentLoaded?: boolean;
  }
}

if (!window.__sitenavContentLoaded) {
  window.__sitenavContentLoaded = true;
  chrome.runtime.onMessage.addListener(
    (message: ContentRequest & { allowLocalPages?: boolean }, sender, sendResponse) => {
      if (sender.id !== chrome.runtime.id || sender.tab) {
        return false;
      }
      if (!message || typeof message !== "object" || !("type" in message)) {
        return false;
      }
      if (message.type === "PING") {
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === "SNAPSHOT") {
        sendResponse(captureSnapshot(Boolean(message.allowLocalPages)));
        return false;
      }
      if (message.type === "INSPECT_ELEMENT" || message.type === "VERIFY_ELEMENT") {
        sendResponse(inspectElement(message.elementId));
        return false;
      }
      if (message.type === "HIGHLIGHT") {
        highlightElement(message.elementId, message.label, false);
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === "CLEAR_HIGHLIGHT") {
        clearHighlight();
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === "GET_ELEMENT_RECT") {
        sendResponse(getElementRect(message.elementId));
        return false;
      }
      if (message.type === "GET_SHEET_NAME_BOX_RECT") {
        sendResponse(getSheetNameBoxRect());
        return false;
      }
      if (message.type === "GET_SHEET_TARGETS") {
        sendResponse(getSheetTargets());
        return false;
      }
      if (message.type === "RUN_ACTION") {
        void runDomAction(message.action).then(sendResponse, (err: unknown) => {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : "Action failed on page.",
          });
        });
        return true;
      }
      return false;
    },
  );
}

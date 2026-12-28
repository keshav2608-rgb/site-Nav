import { isGoogleSheetsUrl } from "../shared/policy.ts";
import { checkUrlAllowed, redactUrl } from "../shared/privacy.ts";
import {
  loadConfig,
  loadMessages,
  maskConfigForPanel,
  saveConfig,
  saveMessages,
} from "../shared/storage.ts";
import type {
  ActionResult,
  AgentAction,
  ContentRequest,
  ElementInspectResult,
  ElementRectResult,
  PageSnapshot,
  PanelPush,
  PanelRequest,
  SheetTargetsResult,
} from "../shared/types.ts";
import { CopilotAgent, type TabBridge } from "./agent.ts";
import {
  clickPointTrusted,
  detachTab,
  fillSheetRowsTrusted,
  pressKeyTrusted,
  replaceActiveTextTrusted,
} from "./debugger.ts";

async function ensureContentScript(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  const config = await loadConfig();
  const check = checkUrlAllowed(tab.url || "", { allowLocalPages: config.allowLocalPages });
  if (!check.allowed) {
    throw new Error(check.reason || "This page cannot be inspected.");
  }
  try {
    const res = (await chrome.tabs.sendMessage(tabId, { type: "PING" } satisfies ContentRequest)) as
      | { ok?: boolean }
      | undefined;
    if (res?.ok) return;
  } catch {
    // Inject content script lazily on tabs opened before extension load.
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });
}

async function sendToContent<T>(
  tabId: number,
  request: ContentRequest & { allowLocalPages?: boolean },
): Promise<T> {
  await ensureContentScript(tabId);
  return (await chrome.tabs.sendMessage(tabId, request)) as T;
}

async function listTabs() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  return tabs
    .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === "number")
    .map((t) => ({
      id: t.id,
      title: (t.title || "").slice(0, 120),
      // Strip query/fragment from non-active tab URLs to prevent token leakage.
      url: redactUrl(t.url || "", !t.active),
      active: Boolean(t.active),
    }));
}

async function waitForTabLoad(tabId: number, timeoutMs = 6000): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === "complete") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);
    const listener = (updatedId: number, info: { status?: string }) => {
      if (updatedId === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

const bridge: TabBridge = {
  async getActiveTabId() {
    const ownOrigin = chrome.runtime.getURL("");
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active?.id !== undefined && !active.url?.startsWith(ownOrigin)) {
      return active.id;
    }
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const webTabs = tabs
      .filter(
        (t): t is chrome.tabs.Tab & { id: number } =>
          typeof t.id === "number" && !t.url?.startsWith(ownOrigin),
      )
      .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    return webTabs[0]?.id ?? null;
  },
  async getTabMetadata(tabId: number) {
    const tab = await chrome.tabs.get(tabId);
    return {
      url: tab.url || "",
      title: (tab.title || "").slice(0, 240),
    };
  },
  async snapshot(tabId: number, allowLocalPages: boolean): Promise<PageSnapshot> {
    const tab = await chrome.tabs.get(tabId);
    const tabs = await listTabs();
    const url = tab.url || "";
    const check = checkUrlAllowed(url, { allowLocalPages });
    if (!check.allowed) {
      return {
        url: redactUrl(url),
        title: tab.title || "",
        restricted: true,
        restrictionReason: check.reason,
        loginRequired: false,
        headings: [],
        text: "",
        elements: [],
        links: [],
        forms: [],
        activeTabId: tabId,
        tabs,
        timestamp: Date.now(),
      };
    }
    const body = await sendToContent<Omit<PageSnapshot, "activeTabId" | "tabs">>(tabId, {
      type: "SNAPSHOT",
      allowLocalPages,
    });
    return { ...body, activeTabId: tabId, tabs };
  },
  async inspectElement(tabId: number, elementId: number): Promise<ElementInspectResult> {
    return sendToContent<ElementInspectResult>(tabId, { type: "INSPECT_ELEMENT", elementId });
  },
  async verifyElement(tabId: number, elementId: number): Promise<ElementInspectResult> {
    return sendToContent<ElementInspectResult>(tabId, { type: "VERIFY_ELEMENT", elementId });
  },
  async runAction(tabId: number, action: AgentAction): Promise<ActionResult> {
    if (action.name === "fill_sheet_rows") {
      if (!action.startCell || !action.rows?.length) {
        return { ok: false, error: "Spreadsheet fill requires startCell and rows." };
      }
      const tab = await chrome.tabs.get(tabId);
      if (!isGoogleSheetsUrl(tab.url || "")) {
        return { ok: false, error: "fill_sheet_rows is only allowed on Google Sheets tabs." };
      }
      return fillSheetRowsTrusted(
        tabId,
        () => sendToContent<SheetTargetsResult>(tabId, { type: "GET_SHEET_TARGETS" }),
        action.startCell,
        action.rows,
      );
    }

    const tab = await chrome.tabs.get(tabId);
    if (
      isGoogleSheetsUrl(tab.url || "") &&
      (action.name === "click_element" ||
        action.name === "type_text" ||
        action.name === "press_key")
    ) {
      if (action.name === "press_key" && action.key) {
        await pressKeyTrusted(tabId, action.key);
        return { ok: true, detail: `Pressed ${action.key}` };
      }
      if (action.elementId) {
        const rect = await sendToContent<ElementRectResult>(tabId, {
          type: "GET_ELEMENT_RECT",
          elementId: action.elementId,
        });
        if (rect.found && rect.x !== undefined && rect.y !== undefined) {
          await clickPointTrusted(tabId, rect.x, rect.y);
          if (action.name === "click_element") {
            return {
              ok: true,
              detail: `Clicked ${action.label || `element #${action.elementId}`}`,
            };
          }
          await replaceActiveTextTrusted(tabId, action.text ?? action.value ?? "");
          return { ok: true, detail: `Entered text into ${action.label || "field"}` };
        }
      }
    }

    return sendToContent<ActionResult>(tabId, { type: "RUN_ACTION", action });
  },
  async releaseTab(tabId: number): Promise<void> {
    await detachTab(tabId);
  },
  async highlight(tabId: number, elementId: number, label: string): Promise<void> {
    await sendToContent(tabId, { type: "HIGHLIGHT", elementId, label });
  },
  async clearHighlight(tabId: number): Promise<void> {
    try {
      await chrome.tabs.sendMessage(tabId, { type: "CLEAR_HIGHLIGHT" } satisfies ContentRequest);
    } catch {
      // Ignore if script is not present on this tab.
    }
  },
  async navigate(tabId: number, url: string): Promise<void> {
    await chrome.tabs.update(tabId, { url });
    await waitForTabLoad(tabId);
  },
  async goBack(tabId: number): Promise<void> {
    await chrome.tabs.goBack(tabId);
    await waitForTabLoad(tabId);
  },
  async openTab(url: string): Promise<number> {
    const created = await chrome.tabs.create({ url, active: true });
    if (typeof created.id !== "number") {
      throw new Error("Could not create browser tab.");
    }
    await waitForTabLoad(created.id);
    return created.id;
  },
  async switchTab(tabId: number): Promise<void> {
    await chrome.tabs.update(tabId, { active: true });
  },
  async closeTab(tabId: number): Promise<void> {
    await chrome.tabs.remove(tabId);
  },
  async captureScreenshot(tabId: number): Promise<string | undefined> {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.windowId === undefined) return undefined;
      const win = await chrome.windows.get(tab.windowId);
      if (!win.focused) return undefined;
      const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      if (!active || active.id !== tabId) return undefined;
      const config = await loadConfig();
      if (!checkUrlAllowed(active.url || "", { allowLocalPages: config.allowLocalPages }).allowed) {
        return undefined;
      }
      return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 60 });
    } catch {
      return undefined;
    }
  },
  async waitForSettle(tabId: number, ms = 350): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
    await waitForTabLoad(tabId, 4000).catch(() => undefined);
  },
};

function pushState(state: ReturnType<CopilotAgent["getState"]>) {
  void chrome.runtime
    .sendMessage({ type: "STATE_UPDATE", state } satisfies PanelPush)
    .catch(() => undefined);
}

let agentPromise: Promise<CopilotAgent> | null = null;
function getAgent(): Promise<CopilotAgent> {
  if (!agentPromise) {
    agentPromise = Promise.all([loadMessages(), loadConfig()]).then(
      ([messages, config]) =>
        new CopilotAgent({
          bridge,
          onUpdate: pushState,
          persistMessages: saveMessages,
          getConfig: loadConfig,
          saveSessionId: async (sessionId) => {
            const current = await loadConfig();
            await saveConfig({ ...current, activeSessionId: sessionId });
          },
          initialMessages: messages,
          initialSessionId: config.activeSessionId,
        }),
    );
  }
  return agentPromise;
}

if (chrome.sidePanel?.setPanelBehavior) {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
}

// Idle listeners read ONLY tab metadata (never inject content.js or read DOM when idle).
chrome.tabs.onActivated.addListener(() => {
  void getAgent().then((agent) => {
    if (agent.getState().status === "idle") {
      void agent.refreshTabMetadata((url, allowLocal) =>
        checkUrlAllowed(url, { allowLocalPages: allowLocal }),
      );
    }
  });
});

chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (tab.active && (info.status === "complete" || info.url)) {
    void getAgent().then((agent) => {
      if (agent.getState().status === "idle") {
        void agent.refreshTabMetadata((url, allowLocal) =>
          checkUrlAllowed(url, { allowLocalPages: allowLocal }),
        );
      }
    });
  }
});

function isTrustedPanelSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) return false;
  const expected = chrome.runtime.getURL("sidepanel.html");
  const isPanelUrl =
    sender.url === expected ||
    Boolean(sender.url?.startsWith(`${expected}?`) || sender.url?.startsWith(`${expected}#`));
  if (!isPanelUrl) return false;
  // Reject messages relayed from web-page tabs; allow native sidePanel (!sender.tab) and popped-out sidepanel.html.
  if (sender.tab?.url && !sender.tab.url.startsWith(expected)) return false;
  return true;
}

chrome.runtime.onMessage.addListener((message: PanelRequest, sender, sendResponse) => {
  if (!isTrustedPanelSender(sender)) {
    return false;
  }
  if (!message || typeof message !== "object" || !("type" in message)) {
    return false;
  }
  void (async () => {
    const agent = await getAgent();
    switch (message.type) {
      case "GET_STATE":
        if (agent.getState().status === "idle") {
          await agent.refreshTabMetadata((url, allowLocal) =>
            checkUrlAllowed(url, { allowLocalPages: allowLocal }),
          );
        }
        return { state: agent.getState(), config: maskConfigForPanel(await loadConfig()) };
      case "REFRESH_TAB":
        await agent.refreshTabMetadata((url, allowLocal) =>
          checkUrlAllowed(url, { allowLocalPages: allowLocal }),
        );
        return { state: agent.getState() };
      case "START_RUN":
        void agent.start(message.instruction, message.mode);
        return { ok: true };
      case "PAUSE_RUN":
        agent.pause();
        return { ok: true };
      case "RESUME_RUN":
        agent.resume();
        return { ok: true };
      case "STOP_RUN":
        agent.stop();
        return { ok: true };
      case "RESOLVE_APPROVAL":
        agent.resolveApproval(message.approvalId, message.approved);
        return { ok: true };
      case "SAVE_CONFIG": {
        const saved = await saveConfig(message.config);
        await agent.refreshTabMetadata((url, allowLocal) =>
          checkUrlAllowed(url, { allowLocalPages: allowLocal }),
        );
        return { config: maskConfigForPanel(saved) };
      }
      case "LOAD_SESSION":
        await agent.loadSession(message.sessionId);
        return { state: agent.getState() };
      case "CLEAR_CHAT":
        await agent.clearChat();
        return { state: agent.getState() };
      case "CLEAR_HIGHLIGHT": {
        const tabId = await bridge.getActiveTabId();
        if (tabId !== null) await bridge.clearHighlight(tabId);
        return { ok: true };
      }
      default:
        return { ok: false };
    }
  })().then(sendResponse, (err: unknown) => {
    sendResponse({ error: err instanceof Error ? err.message : "Extension error" });
  });
  return true;
});

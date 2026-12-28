import { createApproval, evaluatePolicy, isApprovalValid } from "../shared/policy.ts";
import { hasSensitive, safeHostname } from "../shared/privacy.ts";
import type {
  ActionResult,
  AgentAction,
  AgentMode,
  ApprovalRequest,
  ChatMessage,
  Citation,
  ElementInspectResult,
  PageSnapshot,
  ProviderConfig,
  RunState,
  StepRecord,
} from "../shared/types.ts";
import { type BackendApprovalPayload, BackendClient } from "./backend.ts";
import { type CopilotProvider, createProvider } from "./provider.ts";

export interface TabBridge {
  getActiveTabId(): Promise<number | null>;
  getTabMetadata(tabId: number): Promise<{ url: string; title: string }>;
  snapshot(tabId: number, allowLocalPages: boolean): Promise<PageSnapshot>;
  inspectElement(tabId: number, elementId: number): Promise<ElementInspectResult>;
  verifyElement(tabId: number, elementId: number): Promise<ElementInspectResult>;
  runAction(tabId: number, action: AgentAction): Promise<ActionResult>;
  highlight(tabId: number, elementId: number, label: string): Promise<void>;
  clearHighlight(tabId: number): Promise<void>;
  navigate(tabId: number, url: string): Promise<void>;
  goBack(tabId: number): Promise<void>;
  openTab(url: string): Promise<number>;
  switchTab(tabId: number): Promise<void>;
  closeTab(tabId: number): Promise<void>;
  captureScreenshot(tabId: number): Promise<string | undefined>;
  waitForSettle(tabId: number, ms?: number): Promise<void>;
  releaseTab?(tabId: number): Promise<void>;
}

const MAX_CONSECUTIVE_FAILURES = 3;
const MAX_DENIALS = 2;

function stepLabel(action: AgentAction): string {
  if (action.label) return action.label;
  switch (action.name) {
    case "read_page":
      return "Reading page";
    case "extract_links":
      return "Extracting links";
    case "scroll_page":
      return `Scrolling ${action.direction || "down"}`;
    case "navigate":
      return `Opening ${action.url || "page"}`;
    case "go_back":
      return "Going back";
    case "open_tab":
      return `Opening tab ${action.url || ""}`.trim();
    case "switch_tab":
      return "Switching tab";
    case "close_tab":
      return "Closing tab";
    case "capture_screenshot":
      return "Capturing visible view";
    case "fill_sheet_rows":
      return `Filling ${action.rows?.length || 0} rows from ${action.startCell || "A1"}`;
    default:
      return action.name.replace(/_/g, " ");
  }
}

export class CopilotAgent {
  private bridge: TabBridge;
  private onUpdate: (state: RunState) => void;
  private persistMessages: (messages: ChatMessage[]) => Promise<void>;
  private getConfig: () => Promise<ProviderConfig>;
  private saveSessionId: (sessionId: string | null) => Promise<void>;
  private providerFactory: (config: ProviderConfig) => CopilotProvider;
  private state: RunState;
  private abortController: AbortController | null = null;
  private pauseRequested = false;
  private resumeResolver: (() => void) | null = null;
  private approvalResolver: ((approved: boolean) => void) | null = null;
  private activeRun: Promise<void> | null = null;
  private activeSessionId: string | null = null;
  private activeBackendClient: BackendClient | null = null;

  constructor(options: {
    bridge: TabBridge;
    onUpdate: (state: RunState) => void;
    persistMessages: (messages: ChatMessage[]) => Promise<void>;
    getConfig: () => Promise<ProviderConfig>;
    saveSessionId?: (sessionId: string | null) => Promise<void>;
    initialMessages?: ChatMessage[];
    initialSessionId?: string | null;
    providerFactory?: (config: ProviderConfig) => CopilotProvider;
  }) {
    this.bridge = options.bridge;
    this.onUpdate = options.onUpdate;
    this.persistMessages = options.persistMessages;
    this.getConfig = options.getConfig;
    this.saveSessionId = options.saveSessionId || (async () => undefined);
    this.providerFactory = options.providerFactory || createProvider;
    this.activeSessionId = options.initialSessionId || null;
    this.state = {
      status: "idle",
      tabId: null,
      url: "",
      title: "",
      restricted: false,
      loginRequired: false,
      stepsUsed: 0,
      maxSteps: 15,
      tokensUsed: 0,
      pendingApproval: null,
      messages: options.initialMessages || [],
    };
  }

  getState(): RunState {
    return {
      ...this.state,
      messages: this.state.messages.map((m) => ({
        ...m,
        steps: m.steps ? m.steps.map((s) => ({ ...s })) : undefined,
      })),
    };
  }

  private emit(): void {
    this.onUpdate(this.getState());
  }

  /** Lightweight metadata refresh without injecting scripts into idle tabs. */
  async refreshTabMetadata(
    checkAllowed: (url: string, allowLocal: boolean) => { allowed: boolean; reason?: string },
  ): Promise<void> {
    try {
      const tabId = await this.bridge.getActiveTabId();
      if (tabId === null) {
        this.state.tabId = null;
        this.state.url = "";
        this.state.title = "";
        this.state.restricted = true;
        this.state.restrictionReason = "No active browser tab found.";
        this.emit();
        return;
      }
      const config = await this.getConfig();
      const meta = await this.bridge.getTabMetadata(tabId);
      const check = checkAllowed(meta.url, config.allowLocalPages);
      this.state.tabId = tabId;
      this.state.url = meta.url;
      this.state.title = meta.title;
      this.state.restricted = !check.allowed;
      this.state.restrictionReason = check.reason;
      this.state.loginRequired = false;
      this.emit();
    } catch {
      this.state.restricted = true;
      this.state.restrictionReason = "Could not read active tab details.";
      this.emit();
    }
  }

  async loadSession(sessionId: string): Promise<void> {
    const config = await this.getConfig();
    if (!config.backendToken) return;
    this.stop();
    const client = new BackendClient(config.backendUrl, config.backendToken);
    const data = await client.getSession(sessionId);
    const restored: ChatMessage[] = data.messages.map((msg) => ({
      id: `${data.id}-${msg.sequence}`,
      role: msg.role,
      text: msg.text,
      citations: Array.isArray(msg.citations) ? msg.citations : [],
      status: "done" as const,
      timestamp: Date.parse(msg.timestamp) || Date.now(),
    }));
    this.activeSessionId = sessionId;
    await this.saveSessionId(sessionId);
    this.state.messages = restored;
    this.state.status = "idle";
    this.state.error = undefined;
    await this.persistMessages(restored);
    this.emit();
  }

  async clearChat(): Promise<void> {
    this.stop();
    this.activeSessionId = null;
    await this.saveSessionId(null);
    this.state.messages = [];
    this.state.tokensUsed = 0;
    this.state.stepsUsed = 0;
    this.state.error = undefined;
    this.state.status = "idle";
    await this.persistMessages([]);
    this.emit();
  }

  pause(): void {
    if (this.state.status === "running") {
      this.pauseRequested = true;
      this.state.status = "paused";
      if (this.activeBackendClient && this.activeSessionId) {
        void this.activeBackendClient.pauseSession(this.activeSessionId).catch(() => undefined);
      }
      if (this.state.tabId !== null) {
        void this.bridge.releaseTab?.(this.state.tabId).catch(() => undefined);
      }
      this.emit();
    }
  }

  resume(): void {
    if (this.state.status === "paused") {
      this.pauseRequested = false;
      this.state.status = "running";
      if (this.activeBackendClient && this.activeSessionId) {
        void this.activeBackendClient.resumeSession(this.activeSessionId).catch(() => undefined);
      }
      const resolve = this.resumeResolver;
      this.resumeResolver = null;
      this.emit();
      resolve?.();
    }
  }

  stop(): void {
    this.pauseRequested = false;
    this.abortController?.abort();
    if (this.activeBackendClient && this.activeSessionId) {
      void this.activeBackendClient.stopSession(this.activeSessionId).catch(() => undefined);
    }
    if (this.resumeResolver) {
      const r = this.resumeResolver;
      this.resumeResolver = null;
      r();
    }
    if (this.approvalResolver) {
      const r = this.approvalResolver;
      this.approvalResolver = null;
      r(false);
    }
    if (this.state.tabId !== null) {
      void this.bridge.clearHighlight(this.state.tabId).catch(() => undefined);
      void this.bridge.releaseTab?.(this.state.tabId).catch(() => undefined);
    }
    this.state.pendingApproval = null;
    if (
      this.state.status === "running" ||
      this.state.status === "paused" ||
      this.state.status === "awaiting_approval"
    ) {
      this.state.status = "stopped";
      this.emit();
    }
  }

  resolveApproval(approvalId: string, approved: boolean): void {
    const pending = this.state.pendingApproval;
    if (!pending || pending.id !== approvalId) {
      return;
    }
    const validDecision = approved && pending.expiresAt > Date.now();
    const resolver = this.approvalResolver;
    this.approvalResolver = null;
    this.state.pendingApproval = null;
    this.state.status = "running";
    this.emit();
    resolver?.(validDecision);
  }

  private async waitIfPaused(signal: AbortSignal): Promise<void> {
    while (this.pauseRequested && !signal.aborted) {
      await new Promise<void>((resolve) => {
        this.resumeResolver = resolve;
      });
    }
  }

  private waitForApproval(request: ApprovalRequest, signal: AbortSignal): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const timeoutMs = Math.max(100, request.expiresAt - Date.now());
      const done = (approved: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(approved);
      };
      const timer = setTimeout(() => {
        if (this.approvalResolver === done) {
          this.approvalResolver = null;
          this.state.pendingApproval = null;
          resolve(false);
        }
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        if (this.approvalResolver === done) {
          this.approvalResolver = null;
          this.state.pendingApproval = null;
          resolve(false);
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.approvalResolver = done;
      this.state.pendingApproval = request;
      this.state.status = "awaiting_approval";
      this.emit();
    });
  }

  async start(instruction: string, mode: AgentMode): Promise<void> {
    const trimmed = instruction.trim();
    if (!trimmed) return;
    if (this.activeRun) {
      this.stop();
      await this.activeRun.catch(() => undefined);
    }
    const runPromise = this.execute(trimmed, mode);
    this.activeRun = runPromise;
    try {
      await runPromise;
    } finally {
      if (this.activeRun === runPromise) {
        this.activeRun = null;
      }
    }
  }

  private async executeAction(
    tabId: number,
    action: AgentAction,
    allowedTabIds: Set<number>,
    config: ProviderConfig,
    snapshot: PageSnapshot,
  ): Promise<{ tabId: number; result: ActionResult }> {
    if (action.name === "navigate" && action.url) {
      await this.bridge.navigate(tabId, action.url);
      await this.bridge.waitForSettle(tabId, 500);
      return { tabId, result: { ok: true, detail: `Navigated to ${action.url}` } };
    }
    if (action.name === "go_back") {
      await this.bridge.goBack(tabId);
      await this.bridge.waitForSettle(tabId, 400);
      return { tabId, result: { ok: true, detail: "Went back" } };
    }
    if (action.name === "open_tab" && action.url) {
      const created = await this.bridge.openTab(action.url);
      allowedTabIds.add(created);
      this.state.tabId = created;
      await this.bridge.waitForSettle(created, 500);
      return { tabId: created, result: { ok: true, detail: `Opened tab for ${action.url}` } };
    }
    if (action.name === "switch_tab" && action.tabId !== undefined) {
      await this.bridge.switchTab(action.tabId);
      this.state.tabId = action.tabId;
      return {
        tabId: action.tabId,
        result: { ok: true, detail: `Switched to tab ${action.tabId}` },
      };
    }
    if (action.name === "close_tab" && action.tabId !== undefined) {
      await this.bridge.closeTab(action.tabId);
      allowedTabIds.delete(action.tabId);
      const fallback = await this.bridge.getActiveTabId();
      const nextTab = fallback ?? tabId;
      return { tabId: nextTab, result: { ok: true, detail: "Closed tab" } };
    }
    if (action.name === "capture_screenshot") {
      if (!config.sendScreenshots || snapshot.loginRequired || snapshot.restricted) {
        return {
          tabId,
          result: { ok: false, error: "Screenshot capture is disabled or blocked on this page." },
        };
      }
      const shot = await this.bridge.captureScreenshot(tabId);
      return {
        tabId,
        result: shot
          ? { ok: true, detail: "Captured visible viewport" }
          : { ok: false, error: "Screenshot unavailable." },
      };
    }
    const result = await this.bridge.runAction(tabId, action);
    if (result.ok && (action.name === "click_element" || action.name === "press_key")) {
      await this.bridge.waitForSettle(tabId, 350);
    }
    return { tabId, result };
  }

  private async execute(instruction: string, mode: AgentMode): Promise<void> {
    if (hasSensitive(instruction)) {
      this.state.status = "error";
      this.state.error = "Do not include passwords, card numbers, tokens, or API keys in chat.";
      this.emit();
      return;
    }

    const config = await this.getConfig();
    const useBackend = config.connectionMode === "backend";
    if (useBackend && !config.backendToken) {
      this.state.status = "error";
      this.state.error = "Sign in to the SiteNav backend or switch to Offline demo in Settings.";
      this.emit();
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;
    this.pauseRequested = false;
    this.state.error = undefined;
    this.state.pendingApproval = null;
    this.state.stepsUsed = 0;
    this.state.maxSteps = config.maxSteps;
    this.state.status = "running";

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      text: instruction,
      mode,
      timestamp: Date.now(),
    };
    const assistantMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      text: "",
      mode,
      provider: config.connectionMode,
      steps: [],
      citations: [],
      status: "running",
      timestamp: Date.now(),
    };
    this.state.messages = [...this.state.messages, userMsg, assistantMsg];
    this.emit();

    const deadline = Date.now() + config.maxSeconds * 1000;
    let tabId = await this.bridge.getActiveTabId();
    const runTabId = tabId;
    const allowedTabIds = new Set<number>();
    let consecutiveFailures = 0;
    let denialCount = 0;
    let pendingBackendApprovalId: string | undefined;
    let pendingBackendFormFields: Record<string, string> | undefined;

    try {
      if (tabId === null) throw new Error("No active browser tab found.");
      const meta = await this.bridge.getTabMetadata(tabId);
      const host = safeHostname(meta.url).toLowerCase();
      if (config.pausedHosts.some((entry) => entry.toLowerCase() === host)) {
        throw new Error(`SiteNav is paused on ${host}. Click the shield button to allow access.`);
      }

      this.state.tabId = tabId;
      let backendClient: BackendClient | null = null;
      let localProvider: CopilotProvider | null = null;

      if (useBackend) {
        backendClient = new BackendClient(config.backendUrl, config.backendToken);
        this.activeBackendClient = backendClient;
        if (!this.activeSessionId) {
          const created = await backendClient.createSession(instruction, tabId, meta.url, mode);
          this.activeSessionId = created.id;
          await this.saveSessionId(created.id);
        }
      } else {
        localProvider = this.providerFactory(config);
      }

      for (let i = 0; i <= config.maxSteps; i++) {
        await this.waitIfPaused(controller.signal);
        if (controller.signal.aborted) throw new DOMException("Stopped by user", "AbortError");
        if (Date.now() > deadline) {
          throw new Error(`Stopped after reaching the ${config.maxSeconds}s time limit.`);
        }

        const snapshot = await this.bridge.snapshot(tabId, config.allowLocalPages);
        this.state.url = snapshot.url;
        this.state.title = snapshot.title;
        this.state.restricted = snapshot.restricted;
        this.state.restrictionReason = snapshot.restrictionReason;
        this.state.loginRequired = snapshot.loginRequired;
        this.emit();

        let screenshotDataUrl: string | undefined;
        if (config.sendScreenshots && !snapshot.restricted && !snapshot.loginRequired) {
          screenshotDataUrl = await this.bridge.captureScreenshot(tabId);
        }

        let action: AgentAction | undefined;
        let replyText: string | undefined;
        let citations: Citation[] = [];
        let serverApproval: BackendApprovalPayload | undefined;

        if (backendClient && this.activeSessionId) {
          let streamedReply = "";
          await backendClient.streamTurn(
            this.activeSessionId,
            {
              instruction,
              mode,
              observation: snapshot,
              history: assistantMsg.steps || [],
              approvalId: pendingBackendApprovalId,
              formFields: pendingBackendFormFields,
              screenshotDataUrl,
              signal: controller.signal,
            },
            {
              onAction: (next) => {
                action = next;
              },
              onApproval: (payload) => {
                serverApproval = payload;
              },
              onReplyChunk: (chunk) => {
                streamedReply += chunk;
                assistantMsg.text = streamedReply;
                this.emit();
              },
              onReply: (text, cites) => {
                replyText = text;
                citations = cites;
              },
              onUsage: (tokens) => {
                this.state.tokensUsed += tokens;
              },
              onError: (msg) => {
                throw new Error(msg);
              },
            },
          );
          pendingBackendApprovalId = undefined;
          pendingBackendFormFields = undefined;
        } else if (localProvider) {
          const turn = await localProvider.nextStep({
            instruction,
            mode,
            snapshot,
            conversation: this.state.messages.slice(0, -1),
            history: assistantMsg.steps || [],
            config,
            screenshotDataUrl,
            signal: controller.signal,
          });
          this.state.tokensUsed += turn.tokensUsed;
          action = turn.choice.action;
          replyText = turn.choice.reply;
          citations = turn.choice.citations;
        }

        if (replyText !== undefined) {
          assistantMsg.text = replyText;
          assistantMsg.citations = citations;
          assistantMsg.status = "done";
          this.state.status = "idle";
          await this.persistMessages(this.state.messages);
          this.emit();
          return;
        }

        if (i >= config.maxSteps) {
          throw new Error(`Stopped after reaching the ${config.maxSteps}-step limit.`);
        }

        const chosenAction = serverApproval?.action || action;
        if (!chosenAction) {
          throw new Error("Assistant did not return an action or reply.");
        }

        const step: StepRecord = {
          id: crypto.randomUUID(),
          index: i + 1,
          tool: chosenAction.name,
          label: stepLabel(chosenAction),
          status: "running",
          action: chosenAction,
          timestamp: Date.now(),
        };
        assistantMsg.steps = [...(assistantMsg.steps || []), step];
        this.state.stepsUsed = i + 1;
        this.emit();

        // Always verify independently inside the extension, even after backend validation.
        const inspect =
          chosenAction.elementId && !snapshot.restricted
            ? await this.bridge.inspectElement(tabId, chosenAction.elementId)
            : undefined;
        const policyOptions = {
          allowLocalPages: config.allowLocalPages,
          allowedTabIds,
          runTabId,
        };
        const decision = evaluatePolicy(chosenAction, snapshot, mode, inspect, policyOptions);

        if (decision.kind === "block") {
          step.status = "blocked";
          step.detail = decision.reason;
          consecutiveFailures++;
          this.emit();
          if (
            snapshot.loginRequired ||
            snapshot.restricted ||
            mode === "ask" ||
            consecutiveFailures >= MAX_CONSECUTIVE_FAILURES
          ) {
            assistantMsg.text = decision.reason;
            assistantMsg.status = "done";
            this.state.status = "idle";
            await this.persistMessages(this.state.messages);
            this.emit();
            return;
          }
          continue;
        }

        let approval: ApprovalRequest | null = null;
        if (decision.kind === "approve" || serverApproval) {
          step.status = "awaiting_approval";
          step.detail =
            serverApproval?.reason ||
            (decision.kind === "approve" ? decision.reason : "Confirm action.");
          const formFields = inspect?.formFields || serverApproval?.form_fields || {};
          approval = createApproval(
            serverApproval?.id || crypto.randomUUID(),
            chosenAction,
            decision.kind === "approve"
              ? decision
              : {
                  kind: "approve",
                  reason: serverApproval?.reason || "Confirm action.",
                  destination: serverApproval?.destination || snapshot.url,
                  targetLabel: serverApproval?.target_label || step.label,
                },
            snapshot.url,
            formFields,
            inspect?.fingerprint,
          );
          if (chosenAction.elementId && !snapshot.restricted) {
            await this.bridge.highlight(tabId, chosenAction.elementId, "Approval needed");
          }
          const approved = await this.waitForApproval(approval, controller.signal);
          if (backendClient && serverApproval) {
            await backendClient
              .decideApproval(serverApproval.id, approved, snapshot.url, formFields)
              .catch(() => undefined);
          }
          if (!approved) {
            denialCount++;
            step.status = controller.signal.aborted ? "failed" : "denied";
            step.detail = controller.signal.aborted
              ? "Stopped by user."
              : "Action denied or expired.";
            await this.bridge.clearHighlight(tabId).catch(() => undefined);
            if (controller.signal.aborted) {
              throw new DOMException("Stopped by user", "AbortError");
            }
            this.emit();
            if (denialCount >= MAX_DENIALS) {
              assistantMsg.text = "Stopped after repeated denied actions.";
              assistantMsg.status = "done";
              this.state.status = "idle";
              await this.persistMessages(this.state.messages);
              this.emit();
              return;
            }
            continue;
          }
          // Pause check runs BEFORE fresh verification so resuming cannot bypass TOCTOU checks.
          await this.waitIfPaused(controller.signal);
          if (controller.signal.aborted) throw new DOMException("Stopped by user", "AbortError");

          const freshMeta = await this.bridge.getTabMetadata(tabId);
          const freshInspect =
            chosenAction.elementId && !snapshot.restricted
              ? await this.bridge.verifyElement(tabId, chosenAction.elementId)
              : undefined;
          const freshSnap: PageSnapshot = {
            ...snapshot,
            url: freshMeta.url,
            title: freshMeta.title,
          };
          if (
            !isApprovalValid(
              approval,
              chosenAction,
              freshSnap,
              freshInspect?.formFields || {},
              freshInspect,
            )
          ) {
            step.status = "blocked";
            step.detail = "Page or form fields changed before execution. Approval invalidated.";
            this.emit();
            continue;
          }
          if (serverApproval) {
            pendingBackendApprovalId = serverApproval.id;
            pendingBackendFormFields = freshInspect?.formFields || {};
          }
          step.status = "running";
          this.emit();
        }

        await this.waitIfPaused(controller.signal);
        if (controller.signal.aborted) throw new DOMException("Stopped by user", "AbortError");

        const startedAt = Date.now();
        let outcome: { tabId: number; result: ActionResult };
        try {
          outcome = await this.executeAction(tabId, chosenAction, allowedTabIds, config, snapshot);
        } catch (err) {
          outcome = {
            tabId,
            result: {
              ok: false,
              error: err instanceof Error ? err.message : "Browser action failed.",
            },
          };
        }
        tabId = outcome.tabId;
        step.durationMs = Date.now() - startedAt;

        if (outcome.result.ok) {
          step.status = "done";
          step.detail = outcome.result.detail;
          consecutiveFailures = 0;
        } else {
          step.status = "failed";
          step.detail = outcome.result.error;
          consecutiveFailures++;
          if (approval || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            throw new Error(outcome.result.error || "Stopped after repeated action failures.");
          }
        }
        this.emit();
      }
      throw new Error(`Stopped after reaching the ${config.maxSteps}-step limit.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        assistantMsg.text =
          assistantMsg.text || "Stopped before finishing. Completed actions were not undone.";
        assistantMsg.status = "stopped";
        this.state.status = "stopped";
      } else {
        const message = err instanceof Error ? err.message : "Copilot stopped safely.";
        assistantMsg.text = message;
        assistantMsg.status = "error";
        this.state.status = "error";
        this.state.error = message;
      }
      await this.persistMessages(this.state.messages);
      this.emit();
    } finally {
      this.state.pendingApproval = null;
      this.activeBackendClient = null;
      if (this.state.tabId !== null) {
        void this.bridge.clearHighlight(this.state.tabId).catch(() => undefined);
        void this.bridge.releaseTab?.(this.state.tabId).catch(() => undefined);
      }
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }
}

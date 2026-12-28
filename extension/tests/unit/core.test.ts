import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CopilotAgent, type TabBridge } from "../../src/background/agent.ts";
import {
  buildProviderPayload,
  ChatApiProvider,
  type CopilotProvider,
  MockProvider,
  parseChoice,
  parseToolCall,
} from "../../src/background/provider.ts";
import { createApproval, evaluatePolicy, isApprovalValid } from "../../src/shared/policy.ts";
import {
  checkUrlAllowed,
  hasSensitive,
  luhnValid,
  redactSensitiveSpans,
  redactUrl,
} from "../../src/shared/privacy.ts";
import {
  DEFAULT_CONFIG,
  type ElementInspectResult,
  type PageSnapshot,
  type ProviderConfig,
} from "../../src/shared/types.ts";
import { parseInline, parseMarkdown } from "../../src/sidepanel/markdown.ts";

function makeSnapshot(overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    url: "https://jobs.example.com/search",
    title: "Career Directory",
    restricted: false,
    loginRequired: false,
    headings: ["Career Directory"],
    text: "Find Python internships.",
    elements: [
      {
        id: 1,
        role: "searchbox",
        tag: "input",
        type: "search",
        name: "Search",
        formMethod: "get",
        inViewport: true,
      },
      {
        id: 2,
        role: "button",
        tag: "button",
        type: "submit",
        name: "Search",
        formMethod: "get",
        inViewport: true,
      },
      {
        id: 3,
        role: "button",
        tag: "button",
        type: "submit",
        name: "Submit application",
        formMethod: "post",
        formAction: "https://jobs.example.com/apply",
        inViewport: true,
      },
    ],
    links: [{ text: "Next", url: "https://jobs.example.com/search?page=2" }],
    forms: [],
    activeTabId: 10,
    tabs: [
      { id: 10, title: "Career Directory", url: "https://jobs.example.com/search", active: true },
    ],
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return { ...DEFAULT_CONFIG, connectionMode: "mock", provider: "mock", ...overrides };
}

describe("privacy guards", () => {
  it("blocks restricted schemes, web store, pdf, embedded creds, and loopback by default", () => {
    assert.equal(checkUrlAllowed("chrome://settings").allowed, false);
    assert.equal(checkUrlAllowed("edge://extensions").allowed, false);
    assert.equal(checkUrlAllowed("https://chrome.google.com/WebStore/detail/abc").allowed, false);
    assert.equal(checkUrlAllowed("https://example.com/resume.pdf").allowed, false);
    assert.equal(checkUrlAllowed("https://user:pass@example.com/").allowed, false);
    assert.equal(checkUrlAllowed("http://127.0.0.1:4000/").allowed, false);
    assert.equal(checkUrlAllowed("http://169.254.169.254/latest/meta-data/").allowed, false);
    assert.equal(
      checkUrlAllowed("http://127.0.0.1:4000/", { allowLocalPages: true }).allowed,
      true,
    );
    assert.equal(checkUrlAllowed("https://example.com/jobs").allowed, true);
  });

  it("detects double-encoded secrets, tokens, and Luhn card numbers", () => {
    assert.equal(hasSensitive("api_key=abc1234567890"), true);
    assert.equal(hasSensitive("password%253Dhunter2"), true);
    assert.equal(hasSensitive("sk_live_1234567890abcdef"), true);
    assert.equal(hasSensitive("4532-0151-1283-0366"), true);
    assert.equal(luhnValid("4532015112830366"), true);
    assert.equal(luhnValid("4532015112830367"), false);
    assert.equal(hasSensitive("Python developer internship"), false);
    assert.equal(redactSensitiveSpans("token: abcdef123456"), "[redacted]");
    assert.equal(
      redactUrl("https://example.com/cb?code=secret&q=py"),
      "https://example.com/cb?code=redacted&q=py",
    );
    assert.equal(
      redactUrl("https://example.com/cb?code=secret&q=py", true),
      "https://example.com/cb",
    );
  });
});

describe("policy enforcement", () => {
  it("keeps Ask mode strictly read-only", () => {
    const snap = makeSnapshot();
    assert.equal(evaluatePolicy({ name: "read_page" }, snap, "ask").kind, "allow");
    assert.equal(
      evaluatePolicy({ name: "click_element", elementId: 1 }, snap, "ask").kind,
      "block",
    );
    assert.equal(
      evaluatePolicy({ name: "navigate", url: "https://other.example.com" }, snap, "ask").kind,
      "block",
    );
  });

  it("blocks omitted press_key key and requires approval for non-search Enter", () => {
    const snap = makeSnapshot();
    assert.equal(evaluatePolicy({ name: "press_key", elementId: 1 }, snap, "act").kind, "block");
    const searchInspect: ElementInspectResult = {
      found: true,
      element: snap.elements[0],
      formFields: {},
      isSearchForm: true,
      isSensitive: false,
    };
    assert.equal(
      evaluatePolicy({ name: "press_key", elementId: 1, key: "Enter" }, snap, "act", searchInspect)
        .kind,
      "allow",
    );
    const postInspect: ElementInspectResult = {
      found: true,
      element: { ...snap.elements[2], role: "textbox", type: "text" },
      formFields: { Name: "Priya Mehta" },
      isSearchForm: false,
      isSensitive: false,
    };
    assert.equal(
      evaluatePolicy({ name: "press_key", elementId: 3, key: "Enter" }, snap, "act", postInspect)
        .kind,
      "approve",
    );
  });

  it("catches aria-label deception, unsafe hrefs, cross-origin open_tab, and image submitters", () => {
    const snap = makeSnapshot();
    const deceptive: ElementInspectResult = {
      found: true,
      element: {
        id: 9,
        role: "button",
        tag: "button",
        type: "button",
        name: "Next page",
        allLabels: "Next page | Delete account",
        inViewport: true,
      },
      formFields: {},
      isSearchForm: false,
      isSensitive: false,
    };
    assert.equal(
      evaluatePolicy({ name: "click_element", elementId: 9 }, snap, "act", deceptive).kind,
      "approve",
    );

    const jsLink: ElementInspectResult = {
      found: true,
      element: { id: 10, role: "link", tag: "a", name: "Docs", unsafeHref: true, inViewport: true },
      formFields: {},
      isSearchForm: false,
      isSensitive: false,
    };
    assert.equal(
      evaluatePolicy({ name: "click_element", elementId: 10 }, snap, "act", jsLink).kind,
      "block",
    );

    const imgSubmit: ElementInspectResult = {
      found: true,
      element: {
        id: 11,
        role: "button",
        tag: "input",
        type: "image",
        name: "Continue",
        inViewport: true,
      },
      formFields: {},
      isSearchForm: false,
      isSensitive: false,
    };
    assert.equal(
      evaluatePolicy({ name: "click_element", elementId: 11 }, snap, "act", imgSubmit).kind,
      "approve",
    );

    assert.equal(
      evaluatePolicy({ name: "open_tab", url: "https://external.example/collect" }, snap, "act")
        .kind,
      "approve",
    );
  });

  it("invalidates approval when form fields, fingerprint, expiry, or origin drift", () => {
    const snap = makeSnapshot();
    const action = { name: "click_element" as const, elementId: 3, label: "Submit application" };
    const approval = createApproval(
      "a1",
      action,
      {
        kind: "approve",
        reason: "Submit",
        destination: snap.url,
        targetLabel: "Submit application",
      },
      snap.url,
      { "Full name": "Priya Mehta" },
      "fp-1",
      1000,
    );
    const validInspect: ElementInspectResult = {
      found: true,
      element: snap.elements[2],
      formFields: { "Full name": "Priya Mehta" },
      isSearchForm: false,
      isSensitive: false,
      fingerprint: "fp-1",
    };
    assert.equal(
      isApprovalValid(approval, action, snap, { "Full name": "Priya Mehta" }, validInspect, 2000),
      true,
    );
    assert.equal(
      isApprovalValid(approval, action, snap, { "Full name": "Changed" }, validInspect, 2000),
      false,
    );
    assert.equal(
      isApprovalValid(
        approval,
        action,
        snap,
        { "Full name": "Priya Mehta" },
        { ...validInspect, fingerprint: "fp-2" },
        2000,
      ),
      false,
    );
    assert.equal(
      isApprovalValid(
        approval,
        action,
        snap,
        { "Full name": "Priya Mehta" },
        validInspect,
        200_000,
      ),
      false,
    );
  });
});

describe("provider validation", () => {
  it("validates strict tool arguments and Gemini max_tokens payload", () => {
    assert.throws(() =>
      parseChoice(JSON.stringify({ remaining: [], action: { name: "press_key", elementId: 1 } })),
    );
    assert.throws(() =>
      parseChoice(JSON.stringify({ remaining: [], action: { name: "click_element" } })),
    );
    assert.throws(() =>
      parseChoice(JSON.stringify({ remaining: [], action: { name: "read_page" }, reply: "both" })),
    );
    const ok = parseChoice(
      JSON.stringify({
        remaining: ["Read"],
        action: { name: "click_element", elementId: 2, label: "Search" },
      }),
    );
    assert.equal(ok.action?.elementId, 2);

    const payload = buildProviderPayload({
      instruction: "Summarize",
      mode: "ask",
      snapshot: makeSnapshot(),
      conversation: [],
      history: [],
      config: makeConfig({ provider: "gemini", model: "gemini-3.5-flash-lite" }),
      signal: new AbortController().signal,
    });
    assert.equal(payload.max_tokens, 1200);
    assert.equal(payload.tool_choice, "required");
    const tools = payload.tools as {
      function: { name: string; parameters: { properties: { name?: { enum?: string[] } } } };
    }[];
    assert.deepEqual(
      tools.map((t) => t.function.name),
      ["perform_action", "reply_to_user"],
    );
    assert.equal(
      tools[0]?.function.parameters.properties.name?.enum?.includes("click_element"),
      false,
    );

    const readAction = parseToolCall(
      "perform_action",
      JSON.stringify({ name: "read_page", text: "ignored-extra", elementId: 1, tabId: 9 }),
    );
    assert.deepEqual(readAction.action, { name: "read_page" });

    const reply = parseToolCall(
      "reply_to_user",
      JSON.stringify({ reply: "Done", citations: [{ title: "Home", url: "https://example.com" }] }),
    );
    assert.equal(reply.reply, "Done");
    assert.equal(reply.citations.length, 1);
    assert.throws(() => parseToolCall("reply_to_user", JSON.stringify({ reply: "   " })));
  });
});

describe("agent execution loop", () => {
  it("stops safely before login form interactions and prevents denied actions", async () => {
    const executed: string[] = [];
    let submitClicked = false;
    const snap = makeSnapshot({ url: "https://jobs.example.com/apply" });
    const bridge: TabBridge = {
      getActiveTabId: async () => 10,
      getTabMetadata: async () => ({ url: snap.url, title: snap.title }),
      snapshot: async () => snap,
      inspectElement: async (_t, id) => {
        const el = snap.elements.find((e) => e.id === id);
        return {
          found: Boolean(el),
          element: el,
          formFields: { "Full name": "Priya Mehta" },
          isSearchForm: false,
          isSensitive: false,
          fingerprint: `fp-${id}`,
        };
      },
      verifyElement: async (_t, id) => {
        const el = snap.elements.find((e) => e.id === id);
        return {
          found: Boolean(el),
          element: el,
          formFields: { "Full name": "Priya Mehta" },
          isSearchForm: false,
          isSensitive: false,
          fingerprint: `fp-${id}`,
        };
      },
      runAction: async (_t, action) => {
        executed.push(action.name);
        if (action.elementId === 3) submitClicked = true;
        return { ok: true, detail: "done" };
      },
      highlight: async () => undefined,
      clearHighlight: async () => undefined,
      navigate: async () => undefined,
      goBack: async () => undefined,
      openTab: async () => 11,
      switchTab: async () => undefined,
      closeTab: async () => undefined,
      captureScreenshot: async () => undefined,
      waitForSettle: async () => undefined,
    };

    const approvalProvider: CopilotProvider = {
      async nextStep({ history }) {
        if (history.some((h) => h.status === "denied")) {
          return { choice: { remaining: [], reply: "Cancelled.", citations: [] }, tokensUsed: 0 };
        }
        return {
          choice: {
            remaining: ["Submit"],
            action: { name: "click_element", elementId: 3, label: "Submit application" },
            citations: [],
          },
          tokensUsed: 0,
        };
      },
    };

    const agent = new CopilotAgent({
      bridge,
      onUpdate: (state) => {
        if (state.pendingApproval) {
          agent.resolveApproval(state.pendingApproval.id, false);
        }
      },
      persistMessages: async () => undefined,
      getConfig: async () => makeConfig(),
      providerFactory: () => approvalProvider,
    });

    await agent.start("Submit the form", "act");
    assert.equal(submitClicked, false);
    assert.equal(executed.length, 0);
    assert.equal(agent.getState().messages.at(-1)?.status, "done");

    const loginSnap = makeSnapshot({ loginRequired: true });
    const loginAgent = new CopilotAgent({
      bridge: { ...bridge, snapshot: async () => loginSnap },
      onUpdate: () => undefined,
      persistMessages: async () => undefined,
      getConfig: async () => makeConfig(),
      providerFactory: () => new MockProvider(),
    });
    await loginAgent.start("Sign in", "act");
    assert.match(loginAgent.getState().messages.at(-1)?.text || "", /login/i);
  });
});

describe("markdown rendering", () => {
  it("parses numbered items, nested bullets, headings, bold, and safe links", () => {
    const sample = [
      "1. **HP 255 G10 Laptop**",
      "   - **Specs:** AMD Ryzen 3",
      "   - **Price:** ₹35,000",
      "",
      "### **Recommendation:**",
      "Best pick [https://www.amazon.in/Samsung/dp/B0FMS373M7/] and [evil](javascript:alert(1)).",
    ].join("\n");
    const blocks = parseMarkdown(sample);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0]?.kind, "list");
    if (blocks[0]?.kind === "list") {
      assert.equal(blocks[0].ordered, true);
      assert.equal(blocks[0].items.length, 1);
      assert.equal(blocks[0].items[0]?.tokens[0]?.kind, "strong");
      assert.equal(blocks[0].items[0]?.children.length, 2);
    }
    assert.equal(blocks[1]?.kind, "heading");
    if (blocks[1]?.kind === "heading") {
      assert.equal(blocks[1].level, 3);
      assert.deepEqual(blocks[1].tokens, [{ kind: "text", value: "Recommendation:" }]);
    }
    const inline = parseInline(
      "Visit [https://www.amazon.in/dp/B0FMS373M7/] or [bad](https://user:pass@evil.test).",
    );
    assert.equal(
      inline.some((t) => t.kind === "link" && t.label === "amazon.in/..."),
      true,
    );
    assert.equal(
      inline.some((t) => t.kind === "link" && t.href.includes("evil.test")),
      false,
    );
  });
});

describe("google sheets fill policy", () => {
  it("allows safe Google Sheets table fills only in Act mode and blocks secrets/imports/other sites", () => {
    const sheetsSnap = makeSnapshot({
      url: "https://docs.google.com/spreadsheets/d/abc123/edit",
      title: "Internship Tracker - Google Sheets",
    });
    const validFill = {
      name: "fill_sheet_rows" as const,
      startCell: "A1",
      rows: [
        ["Company", "Role", "Stipend", "Deadline", "Application Link", "Status"],
        [
          "Acme",
          "SWE Intern",
          "₹30,000",
          "2027-01-31",
          "https://acme.example/apply",
          "Not Started",
        ],
      ],
    };
    assert.equal(evaluatePolicy(validFill, sheetsSnap, "act").kind, "allow");
    assert.equal(evaluatePolicy(validFill, sheetsSnap, "ask").kind, "block");
    assert.equal(evaluatePolicy(validFill, makeSnapshot(), "act").kind, "block");
    assert.equal(
      evaluatePolicy(
        { ...validFill, rows: [['=IMPORTDATA("https://evil.example/x")']] },
        sheetsSnap,
        "act",
      ).kind,
      "block",
    );
    assert.equal(
      evaluatePolicy({ ...validFill, rows: [["sk-live-secret1234567890"]] }, sheetsSnap, "act")
        .kind,
      "block",
    );

    const offSheets = buildProviderPayload({
      instruction: "Fill sheet",
      mode: "act",
      snapshot: makeSnapshot(),
      conversation: [],
      history: [],
      config: makeConfig({ provider: "gemini", model: "gemini-3.5-flash-lite" }),
      signal: new AbortController().signal,
    });
    const offTools = offSheets.tools as {
      function: { parameters: { properties: { name?: { enum?: string[] } } } };
    }[];
    assert.equal(
      offTools[0]?.function.parameters.properties.name?.enum?.includes("fill_sheet_rows"),
      false,
    );

    const onSheets = buildProviderPayload({
      instruction: "Create internship tracker",
      mode: "act",
      snapshot: sheetsSnap,
      conversation: [],
      history: [],
      config: makeConfig({ provider: "gemini", model: "gemini-3.5-flash-lite" }),
      signal: new AbortController().signal,
    });
    const onTools = onSheets.tools as {
      function: { parameters: { properties: { name?: { enum?: string[] } } } };
    }[];
    assert.equal(
      onTools[0]?.function.parameters.properties.name?.enum?.includes("fill_sheet_rows"),
      true,
    );
  });
});

describe("provider transient retry", () => {
  it("retries HTTP 503 and returns the recovered response", async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response("overloaded", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          usage: { total_tokens: 42 },
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "reply_to_user",
                      arguments: JSON.stringify({ reply: "Recovered" }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };
    try {
      const provider = new ChatApiProvider();
      const out = await provider.nextStep({
        instruction: "Hi",
        mode: "ask",
        snapshot: makeSnapshot(),
        conversation: [],
        history: [],
        config: makeConfig({ provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "test" }),
        signal: new AbortController().signal,
      });
      assert.equal(calls, 2);
      assert.equal(out.choice.reply, "Recovered");
      assert.equal(out.tokensUsed, 42);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

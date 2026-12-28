import {
  ArrowSquareOut,
  ArrowUp,
  Compass,
  CursorClick,
  Eye,
  Paperclip,
  Pause,
  Play,
  Stop,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { safeHostname } from "../../shared/privacy.ts";
import type { AgentMode, RunState } from "../../shared/types.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { StepList } from "./StepList.tsx";

interface ChatViewProps {
  state: RunState;
  mode: AgentMode;
  sitePaused: boolean;
  onMode: (mode: AgentMode) => void;
  onSend: (instruction: string, mode: AgentMode) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onApproval: (approvalId: string, approved: boolean) => void;
  onOpenAttach: () => void;
  onResumeSite: () => void;
  attachedDocName?: string;
}

const STARTERS = [
  {
    label: "Summarize this page",
    mode: "ask" as AgentMode,
    prompt: "Summarize this page and highlight the key details.",
  },
  {
    label: "List links & actions",
    mode: "ask" as AgentMode,
    prompt: "Read this page and list the most useful links and options.",
  },
  {
    label: "Compare items here",
    mode: "ask" as AgentMode,
    prompt: "Compare the items or plans visible on this page.",
  },
];

export function ChatView(props: ChatViewProps) {
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);
  const activeRun =
    props.state.status === "running" ||
    props.state.status === "paused" ||
    props.state.status === "awaiting_approval";
  const host = safeHostname(props.state.url);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when message list or run status advances
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: "auto" });
  }, [props.state.messages.length, props.state.status, props.state.pendingApproval?.id]);

  function submit() {
    const trimmed = draft.trim();
    if (!trimmed || props.sitePaused) return;
    props.onSend(trimmed, props.mode);
    setDraft("");
  }

  return (
    <main className="flex-1 min-h-0 flex flex-col">
      <div className="sn-scroll flex-1 px-3 py-3 flex flex-col gap-3">
        {props.state.restricted && (
          <div className="sn-note" role="status">
            {props.state.restrictionReason || "Open an HTTP or HTTPS website to use SiteNav here."}
          </div>
        )}

        {props.sitePaused && !props.state.restricted && (
          <div className="sn-note flex items-center justify-between gap-2" role="status">
            <span>SiteNav is paused on {host}.</span>
            <button
              type="button"
              className="sn-btn sn-btn-outline"
              style={{ padding: "3px 8px", fontSize: 11.5 }}
              onClick={props.onResumeSite}
            >
              Allow
            </button>
          </div>
        )}

        {props.state.loginRequired && !props.state.restricted && (
          <div className="sn-note" role="status">
            A login form is visible on this tab. Sign in directly in the browser, then continue.
          </div>
        )}

        {props.state.messages.length === 0 ? (
          <div className="flex-1 flex flex-col justify-center gap-4 py-4 px-1">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5" style={{ color: "var(--blue)" }}>
                <Compass size={16} weight="bold" aria-hidden="true" />
                <span className="text-xs font-semibold">Live page copilot</span>
              </div>
              <h1
                className="m-0 font-semibold"
                style={{ fontSize: 19, letterSpacing: "-0.028em", lineHeight: 1.22 }}
              >
                Ask about {props.state.restricted ? "any website" : host}, or tell me what to do
              </h1>
              <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
                Use <strong>Ask</strong> for read-only Q&amp;A. Switch to <strong>Act</strong> to
                click, type, scroll, and explore this tab live with approval before sensitive
                actions.
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              {STARTERS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  className="sn-btn sn-btn-outline justify-start py-2 px-2.5 text-left"
                  disabled={props.sitePaused || props.state.restricted}
                  onClick={() => {
                    props.onMode(item.mode);
                    props.onSend(item.prompt, item.mode);
                  }}
                >
                  <span className="truncate">{item.label}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          props.state.messages.map((msg) => (
            <article
              key={msg.id}
              className={`sn-msg-enter flex flex-col gap-1.5 ${
                msg.role === "user" ? "items-end" : "items-start"
              }`}
            >
              {msg.role === "user" ? (
                <div
                  className="max-w-[90%] px-3 py-2 text-[13px] whitespace-pre-wrap"
                  style={{
                    background: "var(--wash)",
                    color: "var(--ink)",
                    borderRadius: "var(--r-md)",
                  }}
                >
                  {msg.text}
                </div>
              ) : (
                <div className="w-full flex flex-col gap-2">
                  {msg.steps && msg.steps.length > 0 && (
                    <StepList steps={msg.steps} active={msg.status === "running"} />
                  )}

                  {msg.text &&
                    (msg.status === "error" ? (
                      <div
                        className="text-[13.5px] leading-relaxed whitespace-pre-wrap"
                        style={{ color: "var(--red)", maxWidth: "65ch" }}
                      >
                        {msg.text}
                      </div>
                    ) : (
                      <MarkdownText text={msg.text} />
                    ))}

                  {msg.status === "running" && !msg.text && !props.state.pendingApproval && (
                    <span className="text-xs" style={{ color: "var(--dim)" }} role="status">
                      Exploring the active tab...
                    </span>
                  )}

                  {msg.citations && msg.citations.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {msg.citations.map((cite) =>
                        cite.url && /^https?:\/\//i.test(cite.url) ? (
                          <a
                            key={cite.url}
                            href={cite.url}
                            target="_blank"
                            rel="noreferrer noopener"
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11.5px] no-underline border min-w-0 max-w-full"
                            style={{
                              borderRadius: "var(--r-xs)",
                              borderColor: "var(--line)",
                              background: "var(--base)",
                              color: "var(--blue)",
                            }}
                            title={cite.url}
                          >
                            <span className="truncate">{cite.title || safeHostname(cite.url)}</span>
                            <ArrowSquareOut size={11} className="shrink-0" aria-hidden="true" />
                          </a>
                        ) : (
                          <span
                            key={`${cite.filename || cite.title}:${cite.excerpt || ""}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11.5px] border min-w-0 max-w-full"
                            style={{
                              borderRadius: "var(--r-xs)",
                              borderColor: "var(--line)",
                              background: "var(--base)",
                              color: "var(--dim)",
                            }}
                            title={cite.excerpt || cite.filename || cite.title}
                          >
                            <span className="truncate">{cite.filename || cite.title}</span>
                          </span>
                        ),
                      )}
                    </div>
                  )}
                </div>
              )}
            </article>
          ))
        )}

        {props.state.error &&
          props.state.status === "error" &&
          props.state.messages.at(-1)?.status !== "error" && (
            <p className="m-0 sn-alert" role="alert">
              {props.state.error}
            </p>
          )}

        <div ref={endRef} />
      </div>

      {props.state.pendingApproval && (
        <div
          className="shrink-0 px-2.5 py-2 border-t sn-scroll"
          style={{ borderColor: "var(--line)", background: "var(--bg)", maxHeight: "48%" }}
        >
          <ApprovalCard approval={props.state.pendingApproval} onDecide={props.onApproval} />
        </div>
      )}

      {activeRun && (
        <div
          className="shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-t"
          style={{ borderColor: "var(--line)", background: "var(--base)" }}
        >
          <span
            className="text-xs font-medium tabular truncate"
            style={{ color: "var(--ink)" }}
            role="status"
            aria-atomic="true"
          >
            {props.state.status === "awaiting_approval"
              ? "Waiting for approval"
              : props.state.status === "paused"
                ? `Paused · ${props.state.stepsUsed}/${props.state.maxSteps}`
                : `Step ${props.state.stepsUsed}/${props.state.maxSteps}`}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {props.state.status === "running" && (
              <button
                type="button"
                className="sn-btn sn-btn-outline"
                style={{ padding: "3px 8px", fontSize: 11.5 }}
                onClick={props.onPause}
              >
                <Pause size={12} aria-hidden="true" />
                Pause
              </button>
            )}
            {props.state.status === "paused" && (
              <button
                type="button"
                className="sn-btn sn-btn-outline"
                style={{ padding: "3px 8px", fontSize: 11.5 }}
                onClick={props.onResume}
              >
                <Play size={12} aria-hidden="true" />
                Resume
              </button>
            )}
            <button
              type="button"
              className="sn-btn sn-btn-danger"
              style={{ padding: "3px 8px", fontSize: 11.5 }}
              onClick={props.onStop}
            >
              <Stop size={12} weight="fill" aria-hidden="true" />
              Stop
            </button>
          </div>
        </div>
      )}

      <div
        className="shrink-0 p-2.5 border-t"
        style={{ borderColor: "var(--line)", background: "var(--bg)" }}
      >
        <div
          className="border p-2 flex flex-col gap-2"
          style={{
            borderColor: "var(--line)",
            borderRadius: "var(--r-lg)",
            background: "var(--bg)",
            boxShadow: "0 2px 10px rgba(21, 33, 58, 0.06)",
          }}
        >
          <textarea
            className="w-full bg-transparent border-0 outline-none resize-none text-[13.5px] leading-snug"
            style={{ color: "var(--ink)", minHeight: 42, maxHeight: 140 }}
            rows={2}
            aria-label="Message SiteNav Copilot"
            placeholder={
              props.mode === "ask"
                ? `Ask about ${host}...`
                : `Tell SiteNav what to do on ${host}...`
            }
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            maxLength={4000}
          />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <fieldset
                className="inline-flex p-0.5 border m-0"
                aria-label="Execution mode"
                style={{
                  borderColor: "var(--line)",
                  borderRadius: "var(--r-sm)",
                  background: "var(--base)",
                }}
              >
                <button
                  type="button"
                  className={`sn-btn${props.mode === "ask" ? " sn-btn-active" : ""}`}
                  style={{ padding: "3px 8px", fontSize: 11.5 }}
                  aria-pressed={props.mode === "ask"}
                  onClick={() => props.onMode("ask")}
                  title="Read-only page Q&A"
                >
                  <Eye size={13} aria-hidden="true" />
                  Ask
                </button>
                <button
                  type="button"
                  className={`sn-btn${props.mode === "act" ? " sn-btn-active" : ""}`}
                  style={{ padding: "3px 8px", fontSize: 11.5 }}
                  aria-pressed={props.mode === "act"}
                  onClick={() => props.onMode("act")}
                  title="Click, type, scroll, and explore live"
                >
                  <CursorClick size={13} aria-hidden="true" />
                  Act
                </button>
              </fieldset>

              <button
                type="button"
                className="sn-btn sn-btn-icon"
                style={{ width: 28, height: 28 }}
                aria-label="Attach or manage documents"
                title={
                  props.attachedDocName ? `Knowledge: ${props.attachedDocName}` : "Attach documents"
                }
                onClick={props.onOpenAttach}
              >
                <Paperclip size={15} aria-hidden="true" />
              </button>
            </div>

            <button
              type="button"
              className="sn-btn sn-btn-primary sn-btn-icon"
              style={{ width: 30, height: 30 }}
              aria-label="Send message"
              disabled={!draft.trim() || props.sitePaused}
              onClick={submit}
            >
              <ArrowUp size={15} weight="bold" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}

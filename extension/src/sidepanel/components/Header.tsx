import {
  Books,
  Chats,
  Compass,
  GearSix,
  Globe,
  Lock,
  Moon,
  Plus,
  ShieldCheck,
  ShieldSlash,
  Sun,
} from "@phosphor-icons/react";
import { safeHostname } from "../../shared/privacy.ts";
import type { RunStatus } from "../../shared/types.ts";

export type PanelView = "chat" | "library" | "settings";

interface HeaderProps {
  view: PanelView;
  onView: (view: PanelView) => void;
  url: string;
  title: string;
  restricted: boolean;
  loginRequired: boolean;
  sitePaused: boolean;
  onToggleSitePause: () => void;
  onNewChat: () => void;
  dark: boolean;
  onToggleTheme: () => void;
  status: RunStatus;
  connectionLabel: string;
}

export function Header(props: HeaderProps) {
  const host = safeHostname(props.url);
  const dotColor = props.restricted
    ? "var(--dim)"
    : props.sitePaused || props.loginRequired || props.status === "awaiting_approval"
      ? "var(--amber)"
      : props.status === "error"
        ? "var(--red)"
        : "var(--green)";

  const stateText = props.restricted
    ? "Restricted"
    : props.sitePaused
      ? "Site paused"
      : props.loginRequired
        ? "Login needed"
        : props.status === "running"
          ? "Active"
          : props.status === "paused"
            ? "Paused"
            : props.status === "awaiting_approval"
              ? "Approval"
              : "Ready";

  return (
    <header
      className="shrink-0 border-b"
      style={{ borderColor: "var(--line)", background: "var(--bg)" }}
    >
      <div className="flex items-center justify-between gap-1 px-2.5 py-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="grid place-items-center shrink-0"
            style={{
              width: 24,
              height: 24,
              borderRadius: "var(--r-xs)",
              background: "var(--primary)",
              color: "#fff",
            }}
            aria-hidden="true"
          >
            <Compass size={15} weight="bold" />
          </span>
          <span
            className="font-semibold tracking-tight truncate"
            style={{ fontSize: 14, letterSpacing: "-0.025em" }}
          >
            SiteNav
          </span>
          <span
            className="sn-badge"
            style={{ background: "var(--base)", color: "var(--dim)" }}
            title={`Active connection: ${props.connectionLabel}`}
          >
            {props.connectionLabel}
          </span>
        </div>

        <nav className="flex items-center gap-0.5 shrink-0" aria-label="Sidebar views">
          <button
            type="button"
            className={`sn-btn sn-btn-icon${props.view === "chat" ? " sn-btn-active" : ""}`}
            aria-label="Chat"
            aria-current={props.view === "chat" ? "page" : undefined}
            title="Chat"
            onClick={() => props.onView("chat")}
          >
            <Chats size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`sn-btn sn-btn-icon${props.view === "library" ? " sn-btn-active" : ""}`}
            aria-label="Conversations, documents, and memory"
            aria-current={props.view === "library" ? "page" : undefined}
            title="Library & History"
            onClick={() => props.onView("library")}
          >
            <Books size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`sn-btn sn-btn-icon${props.view === "settings" ? " sn-btn-active" : ""}`}
            aria-label="Settings"
            aria-current={props.view === "settings" ? "page" : undefined}
            title="Settings"
            onClick={() => props.onView("settings")}
          >
            <GearSix size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sn-btn sn-btn-icon"
            aria-label="New chat"
            title="New chat"
            onClick={props.onNewChat}
          >
            <Plus size={17} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sn-btn sn-btn-icon"
            aria-label={props.dark ? "Switch to light theme" : "Switch to dark theme"}
            title={props.dark ? "Light theme" : "Dark theme"}
            onClick={props.onToggleTheme}
          >
            {props.dark ? (
              <Sun size={16} aria-hidden="true" />
            ) : (
              <Moon size={16} aria-hidden="true" />
            )}
          </button>
        </nav>
      </div>

      <div
        className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-t"
        style={{ borderColor: "var(--line)", background: "var(--base)" }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {props.restricted || props.loginRequired ? (
            <Lock
              size={13}
              style={{ color: "var(--dim)" }}
              className="shrink-0"
              aria-hidden="true"
            />
          ) : (
            <Globe
              size={13}
              style={{ color: "var(--dim)" }}
              className="shrink-0"
              aria-hidden="true"
            />
          )}
          <span
            className="truncate text-xs font-medium"
            style={{ color: "var(--ink)" }}
            title={props.title ? `${props.title} (${props.url})` : props.url}
          >
            {host}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className="sn-badge"
            role="status"
            aria-atomic="true"
            style={{
              background: "var(--bg)",
              color: "var(--dim)",
              border: "1px solid var(--line)",
            }}
          >
            <span className="sn-dot" style={{ background: dotColor }} aria-hidden="true" />
            {stateText}
          </span>
          {!props.restricted && (
            <button
              type="button"
              className="sn-btn"
              style={{
                padding: "3px 6px",
                fontSize: 11,
                borderColor: "var(--line)",
                background: props.sitePaused ? "var(--amber-wash)" : "var(--bg)",
                color: props.sitePaused ? "var(--amber)" : "var(--dim)",
              }}
              aria-pressed={props.sitePaused}
              aria-label={
                props.sitePaused ? `Allow SiteNav on ${host}` : `Pause SiteNav on ${host}`
              }
              title={props.sitePaused ? "Resume access on this site" : "Block access on this site"}
              onClick={props.onToggleSitePause}
            >
              {props.sitePaused ? (
                <ShieldSlash size={13} aria-hidden="true" />
              ) : (
                <ShieldCheck size={13} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

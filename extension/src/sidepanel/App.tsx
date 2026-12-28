import { useCallback, useEffect, useState } from "react";
import { BackendClient, type BackendUser } from "../background/backend.ts";
import { safeHostname } from "../shared/privacy.ts";
import {
  type AgentMode,
  DEFAULT_CONFIG,
  type PanelPush,
  type PanelRequest,
  type ProviderConfig,
  type RunState,
} from "../shared/types.ts";
import { AuthView } from "./components/AuthView.tsx";
import { ChatView } from "./components/ChatView.tsx";
import { Header, type PanelView } from "./components/Header.tsx";
import { LibraryView } from "./components/LibraryView.tsx";
import { SettingsView } from "./components/SettingsView.tsx";

const EMPTY_STATE: RunState = {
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
  messages: [],
};

async function sendPanel<T = unknown>(message: PanelRequest): Promise<T> {
  return (await chrome.runtime.sendMessage(message)) as T;
}

export function App() {
  const [view, setView] = useState<PanelView>("chat");
  const [showAuth, setShowAuth] = useState(false);
  const [mode, setMode] = useState<AgentMode>("ask");
  const [state, setState] = useState<RunState>(EMPTY_STATE);
  const [config, setConfig] = useState<ProviderConfig>(DEFAULT_CONFIG);
  const [loaded, setLoaded] = useState(false);
  const [attachedDocName, setAttachedDocName] = useState<string | undefined>();

  useEffect(() => {
    let active = true;
    void sendPanel<{ state?: RunState; config?: ProviderConfig }>({ type: "GET_STATE" })
      .then((res) => {
        if (!active) return;
        if (res?.state) setState(res.state);
        const resolvedConfig = res?.config || DEFAULT_CONFIG;
        setConfig(resolvedConfig);
        if (resolvedConfig.connectionMode === "backend" && !resolvedConfig.backendToken) {
          setShowAuth(true);
        }
      })
      .finally(() => {
        if (active) setLoaded(true);
      });

    const listener = (msg: PanelPush) => {
      if (msg?.type === "STATE_UPDATE" && msg.state) {
        setState(msg.state);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      active = false;
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, []);

  const persistConfig = useCallback(async (next: ProviderConfig) => {
    const res = await sendPanel<{ config?: ProviderConfig }>({ type: "SAVE_CONFIG", config: next });
    setConfig(res?.config || next);
  }, []);

  const host = safeHostname(state.url);
  const sitePaused =
    !state.restricted &&
    Boolean(state.url) &&
    config.pausedHosts.some((entry) => entry.toLowerCase() === host.toLowerCase());

  async function toggleSitePause() {
    if (!state.url || state.restricted) return;
    const exists = config.pausedHosts.some((entry) => entry.toLowerCase() === host.toLowerCase());
    const pausedHosts = exists
      ? config.pausedHosts.filter((entry) => entry.toLowerCase() !== host.toLowerCase())
      : [...config.pausedHosts, host];
    await persistConfig({ ...config, pausedHosts });
  }

  async function handleAuthenticated(payload: {
    backendUrl: string;
    token: string;
    user: BackendUser;
  }) {
    await persistConfig({
      ...config,
      connectionMode: "backend",
      backendUrl: payload.backendUrl,
      backendToken: payload.token,
      backendUser: payload.user,
    });
    setShowAuth(false);
    setView("chat");
  }

  async function handleSignOut() {
    if (config.backendToken) {
      await new BackendClient(config.backendUrl, config.backendToken).logout();
    }
    await persistConfig({
      ...config,
      backendToken: "",
      backendUser: null,
      activeSessionId: null,
    });
    setShowAuth(true);
  }

  async function handleNewChat() {
    await persistConfig({ ...config, activeSessionId: null });
    const res = await sendPanel<{ state?: RunState }>({ type: "CLEAR_CHAT" });
    if (res?.state) setState(res.state);
    setView("chat");
  }

  async function handleOpenSession(sessionId: string) {
    const res = await sendPanel<{ state?: RunState }>({
      type: "LOAD_SESSION",
      sessionId,
    });
    if (res?.state) setState(res.state);
    setConfig((prev) => ({ ...prev, activeSessionId: sessionId }));
    setView("chat");
  }

  const connectionLabel =
    config.connectionMode === "backend"
      ? config.backendUser
        ? "Connected"
        : "Sign in"
      : config.connectionMode === "mock"
        ? "Offline demo"
        : config.connectionMode === "gemini"
          ? "Gemini"
          : "Custom API";

  const dark = config.theme === "dark";

  if (!loaded) {
    return (
      <div className={`sn-shell${dark ? " dark" : ""} items-center justify-center`}>
        <span className="text-xs" style={{ color: "var(--dim)" }}>
          Loading SiteNav...
        </span>
      </div>
    );
  }

  return (
    <div className={`sn-shell${dark ? " dark" : ""}`}>
      <Header
        view={view}
        onView={(next) => {
          setShowAuth(false);
          setView(next);
        }}
        url={state.url}
        title={state.title}
        restricted={state.restricted}
        loginRequired={state.loginRequired}
        sitePaused={sitePaused}
        onToggleSitePause={() => void toggleSitePause()}
        onNewChat={() => void handleNewChat()}
        dark={dark}
        onToggleTheme={() => {
          const next = { ...config, theme: dark ? ("light" as const) : ("dark" as const) };
          setConfig(next);
          void persistConfig(next);
        }}
        status={state.status}
        connectionLabel={connectionLabel}
      />

      {showAuth ? (
        <AuthView
          defaultUrl={config.backendUrl}
          onAuthenticated={(payload) => void handleAuthenticated(payload)}
          onUseLocalMode={() => {
            void persistConfig({ ...config, connectionMode: "mock", provider: "mock" });
            setShowAuth(false);
            setView("chat");
          }}
        />
      ) : view === "chat" ? (
        <ChatView
          state={state}
          mode={mode}
          sitePaused={sitePaused}
          onMode={setMode}
          onSend={(instruction, chosenMode) => {
            void sendPanel({ type: "START_RUN", instruction, mode: chosenMode });
          }}
          onPause={() => void sendPanel({ type: "PAUSE_RUN" })}
          onResume={() => void sendPanel({ type: "RESUME_RUN" })}
          onStop={() => void sendPanel({ type: "STOP_RUN" })}
          onApproval={(approvalId, approved) =>
            void sendPanel({ type: "RESOLVE_APPROVAL", approvalId, approved })
          }
          onOpenAttach={() => setView("library")}
          onResumeSite={() => void toggleSitePause()}
          attachedDocName={attachedDocName}
        />
      ) : view === "library" ? (
        <LibraryView
          config={config}
          onSaveConfig={(next) => void persistConfig(next)}
          onOpenSession={(id) => void handleOpenSession(id)}
          onNotifyDoc={setAttachedDocName}
        />
      ) : (
        <SettingsView
          config={config}
          onSave={persistConfig}
          onSignOut={handleSignOut}
          onShowAuth={() => setShowAuth(true)}
        />
      )}
    </div>
  );
}

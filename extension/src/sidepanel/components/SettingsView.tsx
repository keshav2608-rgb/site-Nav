import { Eye, EyeSlash, SignOut, Trash } from "@phosphor-icons/react";
import { useState } from "react";
import { type ConnectionMode, GEMINI_MODELS, type ProviderConfig } from "../../shared/types.ts";

interface SettingsViewProps {
  config: ProviderConfig;
  onSave: (next: ProviderConfig) => Promise<void>;
  onSignOut: () => Promise<void>;
  onShowAuth: () => void;
}

export function SettingsView({ config, onSave, onSignOut, onShowAuth }: SettingsViewProps) {
  const [draft, setDraft] = useState<ProviderConfig>(config);
  const [customModel, setCustomModel] = useState(
    () =>
      config.connectionMode === "gemini" &&
      Boolean(config.model) &&
      !GEMINI_MODELS.some((m) => m.id === config.model),
  );
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSaved(false);
    try {
      await onSave(draft);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save settings.");
    }
  }

  return (
    <main className="sn-scroll flex-1 p-3">
      <form className="flex flex-col gap-3.5" onSubmit={handleSubmit}>
        <label className="flex flex-col gap-1 text-xs font-medium">
          Connection mode
          <select
            className="sn-select"
            value={draft.connectionMode}
            onChange={(e) => {
              const mode = e.target.value as ConnectionMode;
              setSaved(false);
              setDraft({
                ...draft,
                connectionMode: mode,
                provider: mode === "backend" ? draft.provider : mode,
              });
            }}
          >
            <option value="backend">SiteNav backend (recommended)</option>
            <option value="gemini">Direct Gemini API (local key)</option>
            <option value="openai-compat">OpenAI-compatible / Local Ollama</option>
            <option value="mock">Offline demo (no key required)</option>
          </select>
        </label>

        {draft.connectionMode === "backend" && (
          <div
            className="border rounded-lg p-2.5 flex flex-col gap-2"
            style={{ borderColor: "var(--line)", background: "var(--base)" }}
          >
            <label className="flex flex-col gap-1 text-xs font-medium">
              Backend URL
              <input
                className="sn-input"
                type="url"
                value={draft.backendUrl}
                onChange={(e) => setDraft({ ...draft, backendUrl: e.target.value })}
                placeholder="http://localhost:8000"
              />
            </label>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate" style={{ color: "var(--dim)" }}>
                {draft.backendUser ? draft.backendUser.email : "Not signed in"}
              </span>
              {draft.backendUser ? (
                <button
                  type="button"
                  className="sn-btn sn-btn-danger"
                  style={{ padding: "4px 8px", fontSize: 11.5 }}
                  onClick={() => void onSignOut()}
                >
                  <SignOut size={13} aria-hidden="true" />
                  Sign out
                </button>
              ) : (
                <button
                  type="button"
                  className="sn-btn sn-btn-outline"
                  style={{ padding: "4px 8px", fontSize: 11.5 }}
                  onClick={onShowAuth}
                >
                  Sign in
                </button>
              )}
            </div>
          </div>
        )}

        {(draft.connectionMode === "gemini" || draft.connectionMode === "openai-compat") && (
          <div className="flex flex-col gap-2.5">
            {draft.connectionMode === "openai-compat" && (
              <label className="flex flex-col gap-1 text-xs font-medium">
                API base URL
                <input
                  className="sn-input"
                  type="url"
                  value={draft.baseUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                  placeholder="https://api.openai.com/v1 or http://localhost:11434/v1"
                />
              </label>
            )}

            <div className="flex flex-col gap-1 text-xs font-medium">
              <label htmlFor="sn-model-input">Model name</label>
              {draft.connectionMode === "gemini" ? (
                <>
                  <select
                    id="sn-model-input"
                    className="sn-select"
                    value={
                      customModel || !GEMINI_MODELS.some((m) => m.id === draft.model)
                        ? "__custom__"
                        : draft.model
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      setSaved(false);
                      if (val === "__custom__") {
                        setCustomModel(true);
                      } else {
                        setCustomModel(false);
                        setDraft({ ...draft, model: val });
                      }
                    }}
                  >
                    {GEMINI_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                    <option value="__custom__">Custom model ID...</option>
                  </select>
                  {(customModel || !GEMINI_MODELS.some((m) => m.id === draft.model)) && (
                    <input
                      className="sn-input mt-1"
                      value={draft.model}
                      onChange={(e) => {
                        setSaved(false);
                        setDraft({ ...draft, model: e.target.value });
                      }}
                      placeholder="gemini-3.5-flash-lite"
                      aria-label="Custom Gemini model ID"
                    />
                  )}
                </>
              ) : (
                <input
                  id="sn-model-input"
                  className="sn-input"
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                  placeholder="gpt-4o-mini or local model name"
                />
              )}
            </div>

            <label className="flex flex-col gap-1 text-xs font-medium">
              API key (stored only in local Chrome storage)
              <div className="relative flex items-center">
                <input
                  className="sn-input pr-9"
                  type={showKey ? "text" : "password"}
                  autoComplete="off"
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                  placeholder={
                    draft.hasApiKey
                      ? "Saved locally (leave blank to keep)"
                      : "Optional for localhost Ollama"
                  }
                />
                <button
                  type="button"
                  className="sn-btn sn-btn-icon absolute right-0.5"
                  style={{ width: 28, height: 28 }}
                  aria-label={showKey ? "Hide API key" : "Show API key"}
                  onClick={() => setShowKey((v) => !v)}
                >
                  {showKey ? (
                    <EyeSlash size={14} aria-hidden="true" />
                  ) : (
                    <Eye size={14} aria-hidden="true" />
                  )}
                </button>
              </div>
              {draft.hasApiKey && (
                <button
                  type="button"
                  className="sn-btn sn-btn-danger self-start mt-1"
                  style={{ padding: "2px 7px", fontSize: 11 }}
                  onClick={() =>
                    setDraft({ ...draft, apiKey: "", hasApiKey: false, clearApiKey: true })
                  }
                >
                  Clear saved key
                </button>
              )}
            </label>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-xs font-medium">
            Max steps
            <input
              className="sn-input tabular"
              type="number"
              min={1}
              max={40}
              value={draft.maxSteps}
              onChange={(e) => setDraft({ ...draft, maxSteps: Number(e.target.value) })}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Time limit (s)
            <input
              className="sn-input tabular"
              type="number"
              min={15}
              max={600}
              value={draft.maxSeconds}
              onChange={(e) => setDraft({ ...draft, maxSeconds: Number(e.target.value) })}
            />
          </label>
        </div>

        <label className="flex items-start gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={draft.sendScreenshots}
            onChange={(e) => setDraft({ ...draft, sendScreenshots: e.target.checked })}
            style={{ marginTop: 2, accentColor: "var(--primary)" }}
          />
          <span>
            <strong className="block font-medium" style={{ color: "var(--ink)" }}>
              Share visible tab screenshots for vision
            </strong>
            <span style={{ color: "var(--dim)" }}>
              Disabled by default. Never captures pages with visible password inputs.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={draft.allowLocalPages}
            onChange={(e) => setDraft({ ...draft, allowLocalPages: e.target.checked })}
            style={{ marginTop: 2, accentColor: "var(--primary)" }}
          />
          <span>
            <strong className="block font-medium" style={{ color: "var(--ink)" }}>
              Allow localhost pages
            </strong>
            <span style={{ color: "var(--dim)" }}>
              Disabled by default. Enable only when testing local development websites.
            </span>
          </span>
        </label>

        <section
          className="flex flex-col gap-1.5 pt-2 border-t"
          style={{ borderColor: "var(--line)" }}
        >
          <h2 className="m-0 text-xs font-semibold" style={{ color: "var(--ink)" }}>
            Paused websites
          </h2>
          {draft.pausedHosts.length === 0 ? (
            <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
              No websites paused. Use the shield button in the header to block any site.
            </p>
          ) : (
            draft.pausedHosts.map((host) => (
              <div
                key={host}
                className="flex items-center justify-between gap-2 px-2 py-1 border rounded-lg text-xs"
                style={{ borderColor: "var(--line)", background: "var(--base)" }}
              >
                <span className="truncate">{host}</span>
                <button
                  type="button"
                  className="sn-btn sn-btn-icon"
                  style={{ width: 24, height: 24 }}
                  aria-label={`Remove ${host} from paused websites`}
                  onClick={() =>
                    setDraft({ ...draft, pausedHosts: draft.pausedHosts.filter((h) => h !== host) })
                  }
                >
                  <Trash size={12} aria-hidden="true" />
                </button>
              </div>
            ))
          )}
        </section>

        {error && (
          <p className="m-0 sn-alert" role="alert">
            {error}
          </p>
        )}
        {saved && (
          <p
            className="m-0 text-xs px-2.5 py-1.5 rounded-lg"
            role="status"
            style={{ background: "var(--green-wash)", color: "var(--green)" }}
          >
            Saved
          </p>
        )}

        <button type="submit" className="sn-btn sn-btn-primary py-2">
          Save settings
        </button>
      </form>
    </main>
  );
}

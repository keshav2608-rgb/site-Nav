import {
  Books,
  Brain,
  ClockCounterClockwise,
  Plus,
  Trash,
  UploadSimple,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import {
  BackendClient,
  type BackendDocument,
  type BackendMemory,
  type BackendSession,
} from "../../background/backend.ts";
import type { MemoryItem, ProviderConfig } from "../../shared/types.ts";

interface LibraryViewProps {
  config: ProviderConfig;
  onSaveConfig: (next: ProviderConfig) => void;
  onOpenSession: (sessionId: string) => void;
  onNotifyDoc?: (filename: string) => void;
}

type Tab = "history" | "docs" | "memory";

export function LibraryView({
  config,
  onSaveConfig,
  onOpenSession,
  onNotifyDoc,
}: LibraryViewProps) {
  const isBackend = config.connectionMode === "backend" && Boolean(config.backendToken);
  const [tab, setTab] = useState<Tab>(isBackend ? "history" : "memory");
  const [sessions, setSessions] = useState<BackendSession[]>([]);
  const [docs, setDocs] = useState<BackendDocument[]>([]);
  const [memories, setMemories] = useState<BackendMemory[]>([]);
  const [newMemory, setNewMemory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    if (!isBackend) return;
    setError("");
    try {
      const client = new BackendClient(config.backendUrl, config.backendToken);
      const [s, d, m] = await Promise.all([
        client.listSessions(30),
        client.listDocuments(),
        client.listMemories(),
      ]);
      setSessions(s);
      setDocs(d);
      setMemories(m);
      if (d[0]?.filename) onNotifyDoc?.(d[0].filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load library from backend.");
    }
  }, [isBackend, config.backendUrl, config.backendToken, onNotifyDoc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !isBackend) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const client = new BackendClient(config.backendUrl, config.backendToken);
      const created = await client.uploadDocument(file);
      setDocs((prev) => [created, ...prev]);
      setNotice(`Uploaded ${created.filename}`);
      onNotifyDoc?.(created.filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMemory(e: React.FormEvent) {
    e.preventDefault();
    const content = newMemory.trim();
    if (!content) return;
    setError("");
    setNotice("");
    if (isBackend) {
      setBusy(true);
      try {
        const client = new BackendClient(config.backendUrl, config.backendToken);
        const created = await client.addMemory("preference", content);
        setMemories((prev) => [created, ...prev]);
        setNewMemory("");
        setNotice("Saved memory");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save memory.");
      } finally {
        setBusy(false);
      }
    } else {
      const item: MemoryItem = { id: crypto.randomUUID(), content, createdAt: Date.now() };
      onSaveConfig({ ...config, memories: [item, ...config.memories].slice(0, 50) });
      setNewMemory("");
      setNotice("Saved local memory");
    }
  }

  async function handleDeleteDoc(id: string) {
    if (!isBackend) return;
    setError("");
    try {
      const client = new BackendClient(config.backendUrl, config.backendToken);
      await client.deleteDocument(id);
      setDocs((prev) => prev.filter((d) => d.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete document.");
    }
  }

  async function handleDeleteMemory(id: string) {
    setError("");
    if (isBackend) {
      try {
        const client = new BackendClient(config.backendUrl, config.backendToken);
        await client.deleteMemory(id);
        setMemories((prev) => prev.filter((m) => m.id !== id));
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not delete memory.");
      }
    } else {
      onSaveConfig({ ...config, memories: config.memories.filter((m) => m.id !== id) });
    }
  }

  return (
    <main className="sn-scroll flex-1 p-3 flex flex-col gap-3">
      <div className="flex items-center gap-1" role="tablist" aria-label="Library sections">
        {(
          [
            ["history", "History", ClockCounterClockwise],
            ["docs", "Docs", Books],
            ["memory", "Memory", Brain],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`sn-btn flex-1${tab === id ? " sn-btn-active" : " sn-btn-outline"}`}
            style={{ padding: "5px 8px", fontSize: 12 }}
            onClick={() => setTab(id)}
          >
            <Icon size={14} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p className="m-0 sn-alert" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p
          className="m-0 text-xs px-2.5 py-1.5 rounded-lg"
          role="status"
          style={{ background: "var(--green-wash)", color: "var(--green)" }}
        >
          {notice}
        </p>
      )}

      {tab === "history" && (
        <section className="flex flex-col gap-2">
          {!isBackend ? (
            <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
              Sign in to the SiteNav backend in Settings to sync conversation history across tabs
              and sessions.
            </p>
          ) : sessions.length === 0 ? (
            <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
              Previous sidebar conversations appear here.
            </p>
          ) : (
            sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                className="sn-btn sn-btn-outline w-full flex-col items-start gap-0.5 py-2 px-2.5 text-left"
                style={{ whiteSpace: "normal" }}
                onClick={() => onOpenSession(s.id)}
              >
                <span className="font-medium text-xs line-clamp-2" style={{ color: "var(--ink)" }}>
                  {s.title}
                </span>
                <span className="text-[11px]" style={{ color: "var(--dim)" }}>
                  {s.status} · {new Date(s.updated_at).toLocaleDateString()}
                </span>
              </button>
            ))
          )}
        </section>
      )}

      {tab === "docs" && (
        <section className="flex flex-col gap-2.5">
          {isBackend ? (
            <>
              <label
                className="sn-btn sn-btn-outline w-full py-2 cursor-pointer"
                style={{ fontSize: 12.5 }}
              >
                <UploadSimple size={15} aria-hidden="true" />
                {busy ? "Uploading..." : "Upload TXT, PDF, or DOCX"}
                <input
                  type="file"
                  accept=".txt,.pdf,.docx"
                  className="hidden"
                  disabled={busy}
                  onChange={handleUpload}
                />
              </label>
              {docs.length === 0 ? (
                <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
                  No documents uploaded yet. Upload a resume or reference file for SiteNav to use in
                  sidebar answers.
                </p>
              ) : (
                docs.map((d) => (
                  <div
                    key={d.id}
                    className="flex items-center justify-between gap-2 border rounded-lg px-2.5 py-2"
                    style={{ borderColor: "var(--line)", background: "var(--base)" }}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate" style={{ color: "var(--ink)" }}>
                        {d.filename}
                      </div>
                      <div className="text-[11px]" style={{ color: "var(--dim)" }}>
                        {d.status}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="sn-btn sn-btn-icon"
                      aria-label={`Delete ${d.filename}`}
                      onClick={() => void handleDeleteDoc(d.id)}
                    >
                      <Trash size={14} aria-hidden="true" />
                    </button>
                  </div>
                ))
              )}
            </>
          ) : (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
                Connect the SiteNav backend for PDF and DOCX indexing, or paste plain resume/profile
                text below for local mode.
              </p>
              <textarea
                className="sn-textarea"
                aria-label="Local profile or resume text"
                placeholder="Full name: Priya Mehta; Skills: Python, React, SQL"
                value={config.profileText}
                onChange={(e) => onSaveConfig({ ...config, profileText: e.target.value })}
              />
            </div>
          )}
        </section>
      )}

      {tab === "memory" && (
        <section className="flex flex-col gap-2.5">
          <form className="flex gap-1.5" onSubmit={handleAddMemory}>
            <input
              className="sn-input"
              placeholder="Add preference (e.g., Prefer remote roles)"
              aria-label="New memory item"
              value={newMemory}
              onChange={(e) => setNewMemory(e.target.value)}
              maxLength={400}
            />
            <button
              type="submit"
              className="sn-btn sn-btn-primary sn-btn-icon shrink-0"
              aria-label="Save memory"
              disabled={!newMemory.trim() || busy}
            >
              <Plus size={15} aria-hidden="true" />
            </button>
          </form>

          {(isBackend ? memories : config.memories).length === 0 ? (
            <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
              No saved memories yet. Avoid storing passwords, API keys, or secrets here.
            </p>
          ) : (
            (isBackend ? memories : config.memories).map((m) => (
              <div
                key={m.id}
                className="flex items-start justify-between gap-2 border rounded-lg px-2.5 py-2"
                style={{ borderColor: "var(--line)", background: "var(--base)" }}
              >
                <span className="text-xs break-words min-w-0" style={{ color: "var(--ink)" }}>
                  {m.content}
                </span>
                <button
                  type="button"
                  className="sn-btn sn-btn-icon shrink-0"
                  style={{ width: 26, height: 26 }}
                  aria-label="Delete memory"
                  onClick={() => void handleDeleteMemory(m.id)}
                >
                  <Trash size={13} aria-hidden="true" />
                </button>
              </div>
            ))
          )}
        </section>
      )}
    </main>
  );
}

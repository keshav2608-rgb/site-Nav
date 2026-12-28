import { useState } from "react";
import { date, type Settings, useData, useWrite } from "../lib/data";
import { Loading, Problem, Status } from "./Common";

type Doc = {
  id: string;
  filename: string;
  status: string;
  error: string | null;
  created_at: string;
};
type Hit = {
  document_id: string;
  filename: string;
  text: string;
  score: number;
  page?: number;
  chunk_index: number;
};
type Memory = { id: string; content: string; kind: string };
function Pages({ page, set, next }: { page: number; set: (n: number) => void; next: boolean }) {
  return page || next ? (
    <div className="row">
      <button type="button" disabled={!page} onClick={() => set(page - 1)}>
        Previous
      </button>
      <button type="button" disabled={!next} onClick={() => set(page + 1)}>
        Next
      </button>
    </div>
  ) : null;
}
export function Knowledge() {
  const [page, set] = useState(0);
  const docs = useData<Doc[]>(`/documents?offset=${page * 50}`, 3000);
  const search = useWrite<Hit[]>();
  const edit = useWrite(() => search.reset());
  return (
    <>
      <section className="stack">
        <h1>Knowledge base</h1>
        <form
          className="stack box"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            edit.mutate(
              { path: "/documents", data: new FormData(form) },
              {
                onSuccess: () => {
                  set(0);
                  form.reset();
                },
              },
            );
          }}
        >
          <label>
            Upload a résumé or reference file
            <input name="file" type="file" required accept=".pdf,.docx,.txt" />
          </label>
          <p className="muted">
            PDF, DOCX or TXT. Keep secrets out of documents. Retrieved passages can go to your
            configured model.
          </p>
          <button className="primary self-start" type="submit" disabled={edit.isPending}>
            Upload document
          </button>
        </form>
        <Problem error={docs.error || edit.error} />
        {docs.isLoading ? (
          <Loading />
        ) : docs.data?.length ? (
          docs.data.map((d) => (
            <div className="row flex-wrap" key={d.id}>
              <div>
                {d.filename}
                <small className="block">
                  {date(d.created_at)} {d.error}
                </small>
              </div>
              <Status status={d.status} />
              <div className="flex">
                <button
                  type="button"
                  disabled={edit.isPending || !["READY", "FAILED"].includes(d.status)}
                  onClick={() => edit.mutate({ path: `/documents/${d.id}/reprocess` })}
                >
                  Reprocess
                </button>
                <button
                  className="danger"
                  type="button"
                  disabled={edit.isPending}
                  onClick={() => {
                    if (confirm("Delete this document and its search index?"))
                      edit.mutate({ path: `/documents/${d.id}`, method: "DELETE" });
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          ))
        ) : (
          <p className="empty">Upload a document to make it searchable.</p>
        )}
        <Pages page={page} set={set} next={docs.data?.length === 50} />
      </section>
      <section className="stack">
        <h2>Test retrieval</h2>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            search.mutate({
              path: "/documents/search",
              data: Object.fromEntries(new FormData(e.currentTarget)),
            });
          }}
        >
          <input
            required
            name="query"
            aria-label="Search documents"
            placeholder="Search documents"
            maxLength={500}
          />
          <select aria-label="Search method" name="mode" className="max-w-28">
            <option value="hybrid">Hybrid</option>
            <option value="keyword">Keyword</option>
            <option value="vector">Vector</option>
          </select>
          <button type="submit" className="primary" disabled={search.isPending}>
            Search
          </button>
        </form>
        <Problem error={search.error} />
        {search.data?.map((h) => (
          <article key={h.document_id + h.chunk_index}>
            <strong>{h.filename}</strong> · {h.score.toFixed(3)} · Chunk {h.chunk_index + 1}{" "}
            {h.page ? ` · Page ${h.page}` : ""}
            <p>{h.text}</p>
          </article>
        ))}
        {search.data?.length === 0 && <p>No matches found.</p>}
      </section>
    </>
  );
}
export function Memories() {
  const [q, query] = useState(""),
    [selected, select] = useState<Memory>(),
    [page, set] = useState(0);
  const list = useData<Memory[]>(`/memories?q=${encodeURIComponent(q)}&offset=${page * 50}`);
  const edit = useWrite(() => select(undefined));
  return (
    <>
      <form
        key={selected?.id || "new"}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          edit.mutate(
            {
              path: selected ? `/memories/${selected.id}` : "/memories",
              method: selected ? "PATCH" : "POST",
              data: Object.fromEntries(new FormData(form)),
            },
            { onSuccess: () => form.reset() },
          );
        }}
      >
        <h1>{selected ? "Edit memory" : "Save a memory"}</h1>
        <label>
          Category
          <select name="kind" defaultValue={selected?.kind}>
            <option value="preference">Preference</option>
            <option value="workflow">Website workflow</option>
            <option value="episodic">Past experience</option>
          </select>
        </label>
        <label>
          Details
          <textarea
            name="content"
            defaultValue={selected?.content}
            required
            maxLength={2000}
            placeholder="I prefer remote roles with Python. Never include secrets."
          />
        </label>
        <div className="flex gap-2">
          <button type="submit" className="primary" disabled={edit.isPending}>
            Save memory
          </button>
          {selected && (
            <button type="button" onClick={() => select(undefined)}>
              Cancel
            </button>
          )}
        </div>
      </form>
      <Problem error={edit.error || list.error} />
      <section className="stack">
        <h2>Saved memories</h2>
        <input
          value={q}
          onChange={(e) => {
            query(e.target.value);
            set(0);
          }}
          type="search"
          placeholder="Search memories"
          aria-label="Search memories"
          maxLength={500}
        />
        {list.data?.map((m) => (
          <div className="row" key={m.id}>
            <div>
              <small>{m.kind}</small>
              <p>{m.content}</p>
            </div>
            <div className="flex">
              <button
                type="button"
                onClick={() => {
                  select(m);
                  document.querySelector("main")?.scrollTo(0, 0);
                }}
              >
                Edit
              </button>
              <button
                className="danger"
                type="button"
                onClick={() => {
                  if (confirm("Delete this memory?"))
                    edit.mutate({ path: `/memories/${m.id}`, method: "DELETE" });
                }}
              >
                Delete
              </button>
            </div>
          </div>
        ))}
        {list.data?.length === 0 && <p>No saved memories match.</p>}
        <Pages page={page} set={set} next={list.data?.length === 50} />
      </section>
    </>
  );
}
export function Preferences({ settings: s }: { settings: Settings }) {
  const edit = useWrite();
  const revoke = useWrite();
  const sessions =
    useData<{ id: string; current: boolean; expires_at: string; created_at: string }[]>(
      "/auth/sessions",
    );
  return (
    <>
      <form
        className="stack"
        onChange={() => {
          if (edit.isSuccess) edit.reset();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          edit.mutate({
            path: "/settings",
            method: "PATCH",
            data: {
              model: f.get("model"),
              max_steps: Number(f.get("steps")),
              max_seconds: Number(f.get("seconds")),
              allowed_domains: String(f.get("domains"))
                .split(/[,\s]+/)
                .filter(Boolean),
              use_memory: f.has("memory"),
              share_context: f.has("share_context"),
              share_frames: f.has("share_frames"),
              external_embeddings: f.has("external_embeddings"),
              stream: f.has("stream"),
            },
          });
        }}
      >
        <h1>Execution settings</h1>
        <label>
          Planner
          <select name="model" defaultValue={s.model}>
            <option value="offline">Offline planner</option>
            <option value="configured">Server-configured model</option>
          </select>
        </label>
        <p className="muted">
          Selecting the configured model sends task text, page observations and action history to
          the configured provider. Credentials stay on the server.
        </p>
        <div className="grid grid-cols-2 gap-4">
          <label>
            Maximum steps
            <input
              type="number"
              name="steps"
              required
              min={1}
              max={100}
              defaultValue={s.max_steps}
            />
          </label>
          <label>
            Time limit in seconds
            <input
              type="number"
              name="seconds"
              required
              min={5}
              max={1800}
              defaultValue={s.max_seconds}
            />
          </label>
        </div>
        <label>
          Allowed public domains
          <input
            name="domains"
            placeholder="example.org, www.example.org"
            defaultValue={s.allowed_domains.join(", ")}
          />
        </label>
        <p className="muted">
          Use exact hostnames separated by commas. Leave empty for demo.test only. External
          navigation requires approval.
        </p>
        <label>
          <input type="checkbox" defaultChecked={s.use_memory} name="memory" />
          Use saved memory in planning
        </label>
        <label>
          <input type="checkbox" defaultChecked={s.stream} name="stream" />
          Capture periodic screenshots. Turning this off clears stored frames.
        </label>
        <h2>Optional data sharing</h2>
        <p className="muted">
          These permissions also require server support. Leave them off to keep personal references,
          screenshots and indexing local. Stop active tasks before changing permissions.
        </p>
        <label>
          <input type="checkbox" defaultChecked={s.share_context} name="share_context" />
          Share retrieved documents, memory and prior tasks with the configured model
        </label>
        <label>
          <input type="checkbox" defaultChecked={s.share_frames} name="share_frames" />
          Share browser screenshots with the configured model
        </label>
        <label>
          <input
            type="checkbox"
            defaultChecked={s.external_embeddings}
            name="external_embeddings"
          />
          Send document text and search queries, including task text, to the embedding provider even
          in offline planner mode
        </label>
        <p className="muted">
          Reprocess documents after switching embedding providers to restore vector search. Changes
          cannot recall data already sent.
        </p>
        <Problem error={edit.error} />
        <div className="row">
          <button type="submit" className="primary" disabled={edit.isPending}>
            Save settings
          </button>
          {edit.isSuccess && <span role="status">Settings saved</span>}
        </div>
      </form>
      <section className="stack">
        <h2>Sessions</h2>
        <Problem error={sessions.error || revoke.error} />
        {sessions.data?.map((item) => (
          <div className="row" key={item.id}>
            <div>
              {date(item.created_at)}
              <small className="block">Expires {date(item.expires_at)}</small>
            </div>
            {item.current ? (
              "This session"
            ) : (
              <button
                type="button"
                className="danger"
                onClick={() =>
                  revoke.mutate({ path: `/auth/sessions/${item.id}`, method: "DELETE" })
                }
              >
                Revoke
              </button>
            )}
          </div>
        ))}
      </section>
    </>
  );
}

import {
  ArrowClockwise,
  ArrowsIn,
  ArrowsOut,
  CheckCircle,
  Globe,
  Monitor,
  Pause,
  Play,
  Stop,
} from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { origin, request } from "../lib/api";
import { date, ended, readable, type Task, useData, useWrite } from "../lib/data";
import { describeEvent, readEvents, type TaskEvent } from "../lib/events";
import { Loading, Problem, Status } from "./Common";

type Approval = {
  id: string;
  status: string;
  action: Record<string, unknown>;
  destination: string;
  expires_at: string;
};
type BrowserState = { tabs: { title: string; url: string }[]; title: string; url: string };
function useEvents(id: string) {
  const client = useQueryClient();
  const [events, append] = useState<TaskEvent[]>([]);
  const [connection, state] = useState("Connecting");
  useEffect(() => {
    let socket: WebSocket,
      closed = false,
      after = 0,
      retry = 500,
      timer: number,
      fallback: number | undefined,
      heartbeat: number;
    const base = `/tasks/${id}`;
    function refresh(suffix = "") {
      client.invalidateQueries(
        { queryKey: [base + suffix], exact: true },
        { cancelRefetch: false },
      );
    }
    function receive(items: unknown[]) {
      if (closed) return;
      const batch = readEvents(items, id, after);
      const latest = batch.at(-1);
      if (!latest) return;
      after = latest.sequence;
      append((old) => [...old, ...batch].slice(-1000));
      if (batch.some((e) => /^(task|plan|usage|approval)\./.test(e.type))) refresh();
      if (batch.some((e) => e.type === "browser.navigated" || e.type === "tool.completed"))
        refresh("/browser");
      if (batch.some((e) => e.type.startsWith("approval.") || e.type.startsWith("task.")))
        refresh("/approvals");
      if (batch.some((e) => e.type.startsWith("task.")))
        client.invalidateQueries({ queryKey: ["/tasks?limit=100"] }, { cancelRefetch: false });
    }
    const connected = () => socket.readyState === WebSocket.OPEN;
    async function replay() {
      if (connected()) {
        fallback = undefined;
        return;
      }
      try {
        const items = await request<unknown>(`${base}/events?after=${after}&limit=200`);
        if (Array.isArray(items)) receive(items);
      } catch {
        // The disconnected indicator remains visible through transient HTTP failures.
      } finally {
        fallback = undefined;
        if (!closed && !connected()) fallback = window.setTimeout(replay, 4000);
      }
    }
    const connect = () => {
      const url = new URL(`/ws/tasks/${id}?after=${after}`, origin || location.origin);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(url);
      function pulse() {
        clearTimeout(heartbeat);
        heartbeat = window.setTimeout(() => socket.close(), 35000);
      }
      socket.onopen = () => {
        if (closed) return;
        pulse();
        retry = 500;
        state("Connected");
        refresh();
      };
      socket.onmessage = (e) => {
        if (closed) return;
        pulse();
        try {
          receive([JSON.parse(e.data)]);
        } catch {
          socket.close();
        }
      };
      socket.onclose = () => {
        clearTimeout(heartbeat);
        if (closed) return;
        state("Disconnected");
        if (fallback === undefined) fallback = window.setTimeout(replay, 1000);
        timer = window.setTimeout(connect, retry);
        retry = Math.min(15000, retry * 2);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      clearTimeout(fallback);
      clearTimeout(heartbeat);
      socket?.close();
    };
  }, [id, client]);
  return { connection, events };
}
function Timeline({ events, connection }: { events: TaskEvent[]; connection: string }) {
  const [filter, select] = useState("");
  const visible = events.filter((e) => e.type.startsWith(filter)).reverse();
  return (
    <>
      <div className="row">
        <h2>Activity</h2>
        <select
          className="max-w-40"
          aria-label="Filter activity"
          value={filter}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">All events</option>
          <option value="task.">Task state</option>
          <option value="plan.">Plan</option>
          <option value="step.">Steps</option>
          <option value="tool.">Tools</option>
          <option value="browser.">Browser</option>
          <option value="approval.">Approvals</option>
          <option value="usage.">Usage</option>
        </select>
        <small aria-live="polite">{connection}</small>
      </div>
      {events.length === 1000 && <small>Showing the latest 1,000 events.</small>}
      <section aria-label="Execution timeline" className="log">
        {!visible.length && (
          <small>{events.length ? "No matching events." : "Waiting for activity…"}</small>
        )}
        {visible.map((e) => (
          <div key={e.id}>
            <time dateTime={e.timestamp} title={date(e.timestamp)}>
              {new Date(e.timestamp).toLocaleTimeString()}
            </time>
            <span>
              <b>
                #{e.sequence} {readable(e.type)}
              </b>{" "}
              <bdi>{describeEvent(e)}</bdi>
            </span>
          </div>
        ))}
      </section>
    </>
  );
}
function Frame({ path, seq }: { path: string; seq: number }) {
  const [image, show] = useState("");
  useEffect(() => {
    const cancel = new AbortController();
    let url = "";
    fetch(`${origin}/api/v1${path}/browser/screenshot?frame=${seq}`, {
      credentials: "include",
      cache: "no-store",
      signal: cancel.signal,
    })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const blob = await r.blob();
        if (!cancel.signal.aborted) {
          url = URL.createObjectURL(blob);
          show(url);
        }
      })
      .catch(() => {
        if (!cancel.signal.aborted) show("");
      });
    return () => {
      cancel.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, seq]);
  // biome-ignore lint/performance/noImgElement: private blob URLs must remain in this tab
  return image ? <img src={image} alt="Browser screenshot" /> : <span>Screenshot unavailable</span>;
}
export function Workspace({
  id,
  open,
  stream,
}: {
  id: string;
  open: (id: string) => void;
  stream: boolean;
}) {
  const path = `/tasks/${id}`;
  const { events, connection } = useEvents(id);
  const task = useData<Task>(path, 3000);
  const browser = useData<BrowserState>(`${path}/browser`, 5000);
  const approvals = useData<Approval[]>(`${path}/approvals`, 3000);
  const act = useWrite<Task>((t) => open(t.id));
  const decide = useWrite();
  const [large, expand] = useState(false);
  const [now, tick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const t = task.data,
    b = browser.data;
  if (!t) return task.error ? <Problem error={task.error} /> : <Loading />;
  const done = ended(t.status),
    frame = events.findLast((e) => e.type === "browser.screenshot");
  const label = !stream
    ? "Disabled"
    : done
      ? "Ended"
      : connection !== "Connected"
        ? connection
        : t.status === "RUNNING"
          ? !frame?.payload.available || now - Date.parse(frame.timestamp) > 6000
            ? "Delayed"
            : "Live snapshots"
          : t.status === "PAUSED"
            ? "Paused"
            : readable(t.status);
  const controls = done
    ? ["repeat"]
    : [
        ...(t.status === "PAUSED" ? ["resume"] : t.status === "RUNNING" ? ["pause"] : []),
        ...(t.status === "CANCEL_REQUESTED" ? [] : ["cancel"]),
      ];
  return (
    <div className={`workspace${large ? " large" : ""}`}>
      <section className="stack">
        <div className="row flex-wrap">
          <Status status={t.status} />
          <div className="flex gap-1">
            {controls.map((name) => (
              <button
                type="button"
                className={name === "cancel" ? "danger" : "outlineBtn"}
                disabled={act.isPending}
                key={name}
                onClick={() => act.mutate({ path: `${path}/${name}` })}
              >
                {name === "cancel" ? (
                  <>
                    <Stop />
                    Stop
                  </>
                ) : name === "resume" ? (
                  <>
                    <Play />
                    Resume
                  </>
                ) : name === "pause" ? (
                  <>
                    <Pause />
                    Pause
                  </>
                ) : (
                  <>
                    <ArrowClockwise />
                    Repeat task
                  </>
                )}
              </button>
            ))}
          </div>
        </div>
        <Problem error={act.error || task.error || approvals.error || decide.error} />
        <div className="prompt">{t.instruction}</div>
        {t.error && <p role="alert">{t.error}</p>}
        {approvals.data?.map((a) => (
          <div className="proposal" key={a.id}>
            <h2>{a.status === "PENDING" ? "Approval required" : readable(a.status)}</h2>
            <p>{a.destination}</p>
            <dl>
              {Object.entries(a.action).map(([key, value]) => (
                <div key={key}>
                  <dt>{readable(key)}</dt>
                  <dd>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</dd>
                </div>
              ))}
            </dl>
            {a.status === "PENDING" && (
              <>
                <p>Expires {new Date(a.expires_at).toLocaleString()}</p>
                <div className="row">
                  {["Deny", "Approve"].map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      className={choice === "Approve" ? "primary" : "danger"}
                      disabled={
                        decide.isPending || decide.isSuccess || Date.parse(a.expires_at) <= now
                      }
                      onClick={() =>
                        decide.mutate(
                          { path: `/approvals/${a.id}/${choice.toLowerCase()}` },
                          { onSuccess: () => decide.reset() },
                        )
                      }
                    >
                      {choice}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        ))}
        {t.plan && (
          <div>
            <h2>Task plan</h2>
            {t.plan.steps.map((step, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: stateless step labels can repeat
              <div className="row py-2" key={step.title + i}>
                <span>
                  {i + 1}. {step.title}
                </span>
                <small>{readable(step.status)}</small>
              </div>
            ))}
          </div>
        )}
        {t.result && (
          <div className="stack">
            <h2 className="flex gap-2 items-center">
              <CheckCircle />
              Verified results
            </h2>
            {!!t.result.profile_matches?.length && (
              <p>Profile matches · {t.result.profile_matches.join(", ")}</p>
            )}
            {t.result.document_sources?.map((d) => (
              <small key={d.filename + d.chunk_index}>
                {d.filename} · chunk {d.chunk_index + 1} {d.page ? ` · page ${d.page}` : ""}
              </small>
            ))}
            {t.result.sources.map((source) => (
              <div key={source.url + source.excerpt} className="source">
                <p>{source.excerpt}</p>
                <small>
                  {source.title} · {source.url}
                </small>
              </div>
            ))}
          </div>
        )}
        <small>
          {date(t.created_at)} · {t.usage.tokens ?? 0} tokens · ${(t.usage.cost ?? 0).toFixed(4)}{" "}
          estimated
        </small>
      </section>
      <section className="viewer stack">
        <div className="row">
          <h2 className="flex gap-2 items-center">
            <Monitor />
            Browser
          </h2>
          <span className="muted">{label}</span>
          {large && controls.includes("cancel") && (
            <button
              type="button"
              className="danger"
              disabled={act.isPending}
              onClick={() => act.mutate({ path: `${path}/cancel` })}
            >
              <Stop />
              Stop
            </button>
          )}
          <button
            type="button"
            aria-label="Toggle expanded view"
            aria-pressed={large}
            onClick={() => expand(!large)}
          >
            {large ? <ArrowsIn /> : <ArrowsOut />}
          </button>
        </div>
        <Problem error={browser.error || (large ? act.error : null)} />
        <div className="window">
          <div className="flex overflow-auto">
            {b?.tabs.map((tab, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: repeated URLs are addressed by tab index
              <small className="truncate p-2 shrink-0 max-w-60" key={tab.url + i}>
                {tab.title || tab.url}
              </small>
            ))}
          </div>
          <div className="address">
            <Globe />
            <span className="truncate" title={b?.url}>
              {b?.url || "No active page"}
            </span>
          </div>
          <div className="frame">
            {stream && frame?.payload.available ? (
              <Frame path={path} seq={frame.sequence} />
            ) : stream ? (
              "No screenshot available"
            ) : (
              "Screenshots disabled"
            )}
          </div>
        </div>
        <small>
          Periodic screenshots ·{" "}
          {frame ? new Date(frame.timestamp).toLocaleTimeString() : "No captures"}
        </small>
        <Timeline events={events} connection={connection} />
      </section>
    </div>
  );
}

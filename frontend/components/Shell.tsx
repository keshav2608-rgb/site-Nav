import {
  ArrowRight,
  ArrowUp,
  Books,
  Brain,
  Briefcase,
  Chats,
  ClockCounterClockwise,
  Compass,
  GearSix,
  House,
  Laptop,
  List,
  Moon,
  NotePencil,
  Plus,
  SignOut,
  Sun,
  X,
} from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import {
  date,
  ended,
  readable,
  type Settings,
  states,
  type Task,
  type User,
  useData,
  useWrite,
} from "../lib/data";
import { Loading, Logo, Problem, Status } from "./Common";
import { Knowledge, Memories, Preferences } from "./Library";
import { Workspace } from "./Workspace";

const nav = [
  ["Dashboard", House],
  ["Workspace", Chats],
  ["History", ClockCounterClockwise],
  ["Knowledge", Books],
  ["Memory", Brain],
  ["Settings", GearSix],
] as const;
type Screen = (typeof nav)[number][0];
type Open = (id: string) => void;
export function Shell({ user }: { user: User }) {
  const [screen, set] = useState<Screen>("Dashboard"),
    [id, select] = useState(""),
    [menu, toggle] = useState(false),
    [dark, theme] = useState(false);
  useEffect(() => theme(localStorage.theme === "dark"), []);
  const recent = useData<Task[]>("/tasks?limit=100", 6000);
  const settings = useData<Settings>("/settings");
  const logout = useWrite(() => {
    localStorage.setItem("session-change", String(Date.now()));
    location.replace("/");
  });
  function go(name: Screen) {
    set(name);
    toggle(false);
  }
  function open(task: string) {
    select(task);
    go("Workspace");
  }
  return (
    <div className={`shell${dark ? " dark" : ""}`}>
      {menu && (
        <button
          type="button"
          aria-label="Close menu"
          className="shade"
          onClick={() => toggle(false)}
        />
      )}
      <aside className={menu ? "show" : ""}>
        <div className="row">
          <Logo />
          <button className="mobile" aria-label="Close" type="button" onClick={() => toggle(false)}>
            <X />
          </button>
        </div>
        <button type="button" className="primary" onClick={() => open("")}>
          <Plus />
          New task
        </button>
        <nav>
          {nav.map(([name, Icon]) => (
            <button
              key={name}
              type="button"
              aria-current={screen === name ? "page" : undefined}
              onClick={() => go(name)}
            >
              <Icon />
              {name}
            </button>
          ))}
        </nav>
        <div className="recent">
          <h3>Recent tasks</h3>
          {recent.data?.slice(0, 10).map((t) => (
            <button key={t.id} type="button" onClick={() => open(t.id)} title={t.instruction}>
              <span className="truncate">{t.instruction}</span>
            </button>
          ))}
          {!recent.data?.length && <p>Tasks you start appear here.</p>}
        </div>
        <Problem error={logout.error} />
        <div className="row account">
          <b>{user.email[0].toUpperCase()}</b>
          <span className="truncate" title={user.email}>
            {user.email}
          </span>
          <button
            type="button"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => logout.mutate({ path: "/auth/logout" })}
          >
            <SignOut />
          </button>
        </div>
      </aside>
      <main>
        <header>
          <button type="button" className="mobile" aria-label="Menu" onClick={() => toggle(true)}>
            <List />
          </button>
          <strong>{screen}</strong>
          <span className="grow" />
          <button type="button" className="muted" onClick={() => go("Settings")}>
            <Compass />
            {settings.data?.model === "offline"
              ? "Offline planner"
              : settings.data
                ? "Configured model"
                : "Model settings"}
          </button>
          <button
            type="button"
            title="Switch theme"
            aria-label="Switch theme"
            onClick={() => {
              theme(!dark);
              localStorage.theme = dark ? "light" : "dark";
            }}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
        </header>
        <Problem error={settings.error || recent.error} />
        {screen === "Workspace" && id ? (
          <Workspace key={id} id={id} open={open} stream={settings.data?.stream === true} />
        ) : (
          <div className="content">
            {screen === "Dashboard" || screen === "Workspace" ? (
              <>
                <Composer open={open} offline={settings.data?.model === "offline"} />
                {screen === "Dashboard" && recent.data && (
                  <Dashboard tasks={recent.data} open={open} history={() => go("History")} />
                )}
              </>
            ) : screen === "History" ? (
              <History open={open} />
            ) : screen === "Knowledge" ? (
              <Knowledge />
            ) : screen === "Memory" ? (
              <Memories />
            ) : settings.data ? (
              <Preferences settings={settings.data} />
            ) : (
              <Loading />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
function Composer({ open, offline }: { open: Open; offline: boolean }) {
  const [instruction, set] = useState("");
  const create = useWrite<Task>((t) => open(t.id));
  return (
    <section className="composer">
      <h1>What should I do on the web?</h1>
      <p className="muted">
        {offline
          ? "Try a sample site or read an allowed HTTPS page."
          : "Describe your goal, preferred sources and constraints."}{" "}
        Keep passwords and secrets out of instructions.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate({ path: "/tasks", data: { instruction } });
        }}
      >
        <textarea
          aria-label="Task instruction"
          placeholder="Ask SiteNav to research, compare, or fill a form…"
          value={instruction}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter")
              e.currentTarget.form?.requestSubmit();
          }}
          maxLength={8000}
          required
        />
        <div className="row">
          <span className="muted">
            {offline ? "Demo data for sample tasks" : "Review actions before execution"}
          </span>
          <button
            type="submit"
            className="primary"
            disabled={!instruction.trim() || create.isPending}
          >
            Start task <ArrowUp />
          </button>
        </div>
      </form>
      <Problem error={create.error} />
      {offline && (
        <div className="flex flex-wrap gap-2">
          {(
            [
              [
                "Find internships",
                Briefcase,
                "Find five Python developer internships suitable for my profile.",
              ],
              ["Compare laptops", Laptop, "Compare three laptops by price and specifications."],
              [
                "Fill an application",
                NotePencil,
                "Fill a sample application and ask before submitting.",
              ],
            ] as const
          ).map(([label, Icon, text]) => (
            <button key={label} type="button" className="outlineBtn" onClick={() => set(text)}>
              <Icon />
              {label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
function Dashboard({ tasks, open, history }: { tasks: Task[]; open: Open; history: () => void }) {
  return (
    <>
      <section>
        <h2>Overview</h2>
        <div className="metrics">
          {Object.entries({
            Active: tasks.filter((t) => !ended(t.status)).length,
            Completed: tasks.filter((t) => t.status === "COMPLETED").length,
            Failed: tasks.filter((t) => ["FAILED", "TIMED_OUT"].includes(t.status)).length,
            "Model tokens": tasks.reduce((n, t) => n + (t.usage.tokens ?? 0), 0),
          }).map(([key, value]) => (
            <div key={key}>
              {key}
              <b>{value.toLocaleString()}</b>
            </div>
          ))}
        </div>
        <small>Based on the latest 100 tasks</small>
      </section>
      <section>
        <div className="row">
          <h2>Recent tasks</h2>
          <button type="button" className="link" onClick={history}>
            View history <ArrowRight />
          </button>
        </div>
        <Rows tasks={tasks.slice(0, 6)} open={open} />
      </section>
    </>
  );
}
function Rows({ tasks, open }: { tasks: Task[]; open: Open }) {
  return tasks.length ? (
    <div className="rows">
      {tasks.map((t) => (
        <button type="button" key={t.id} onClick={() => open(t.id)}>
          <span className="truncate text-left">
            {t.instruction}
            <small className="block">{date(t.created_at)}</small>
          </span>
          <Status status={t.status} />
        </button>
      ))}
    </div>
  ) : (
    <p className="empty">No tasks to show.</p>
  );
}
function History({ open }: { open: Open }) {
  const [q, set] = useState(""),
    [status, filter] = useState(""),
    [page, turn] = useState(0);
  const tasks = useData<Task[]>(
    "/tasks?limit=20&offset=" +
      page * 20 +
      "&q=" +
      encodeURIComponent(q) +
      (status ? `&status=${status}` : ""),
    5000,
  );
  return (
    <>
      <div className="row">
        <input
          placeholder="Search history"
          aria-label="Search history"
          type="search"
          value={q}
          maxLength={500}
          onChange={(e) => {
            set(e.target.value);
            turn(0);
          }}
        />
        <select
          className="max-w-48"
          aria-label="Filter status"
          value={status}
          onChange={(e) => {
            filter(e.target.value);
            turn(0);
          }}
        >
          <option value="">All statuses</option>
          {states.map((s) => (
            <option value={s} key={s}>
              {readable(s)}
            </option>
          ))}
        </select>
      </div>
      <Problem error={tasks.error} />
      {tasks.data ? <Rows tasks={tasks.data} open={open} /> : tasks.isLoading && <Loading />}
      <div className="row">
        <button type="button" disabled={!page} onClick={() => turn(page - 1)}>
          Previous
        </button>
        {page + 1}
        <button type="button" disabled={tasks.data?.length !== 20} onClick={() => turn(page + 1)}>
          Next
        </button>
      </div>
    </>
  );
}

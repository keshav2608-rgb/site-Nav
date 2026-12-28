import { ArrowRight } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useData, useWrite } from "../lib/data";
import { Logo, Problem } from "./Common";

function Globe() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const point = (a: number, b: number, r = 440) => {
      const x = r * Math.cos(a) * Math.sin(b),
        y = r * Math.sin(a);
      return [500 + 0.9 * x + 0.436 * y, 500 - 0.436 * x + 0.9 * y] as const;
    };
    ctx.clearRect(0, 0, 1000, 1000);
    ctx.strokeStyle = "#ffffff40";
    ctx.lineWidth = 1.3;
    for (let i = -12; i <= 12; i++) {
      for (const horizontal of [false, true]) {
        ctx.beginPath();
        for (let j = -90; j <= 90; j++) {
          const a = (i * Math.PI) / 24,
            b = (j * Math.PI) / 180;
          ctx.lineTo(...(horizontal ? point(a, b) : point(b, a)));
        }
        ctx.stroke();
      }
    }
    const cities = [
      [161, 541],
      [405, 236],
      [807, 417],
      [565, 746],
    ];
    ctx.beginPath();
    ctx.moveTo(161, 541);
    ctx.quadraticCurveTo(173, 207, 405, 236);
    ctx.quadraticCurveTo(720, 14, 807, 417);
    ctx.quadraticCurveTo(606, 398, 565, 746);
    ctx.strokeStyle = "white";
    ctx.lineWidth = 4;
    ctx.setLineDash([9, 10]);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const [x, y] of cities)
      for (const r of [37, 19, 10]) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = r === 37 ? "#ffffff38" : r === 19 ? "white" : "#254edf";
        ctx.fill();
      }
  }, []);
  return <canvas ref={ref} width={1000} height={1000} />;
}
export function Auth({ reset }: { reset: string }) {
  const [mode, set] = useState(reset ? "reset" : "login");
  const [note, say] = useState("");
  const options = useData<{ password_recovery: boolean }>("/auth/options");
  const auth = useWrite(() => {
    if (mode === "login" || mode === "register")
      localStorage.setItem("session-change", String(Date.now()));
    if (mode === "forgot" || mode === "reset") {
      say(
        mode === "forgot"
          ? "If the address is registered, check your email."
          : "Password updated. Sign in to continue.",
      );
      set("login");
    }
  });
  const title =
    mode === "login"
      ? "Welcome back"
      : mode === "register"
        ? "Create your account"
        : mode === "forgot"
          ? "Recover access"
          : "Choose a new password";
  function change(next: string) {
    auth.reset();
    say("");
    set(next);
  }
  return (
    <main className="auth">
      <section>
        <Logo />
        <Globe />
        <div>
          <h2>
            Navigate the web
            <br />
            on your terms.
          </h2>
          <p>Follow every step. Review actions before they happen.</p>
        </div>
      </section>
      <form
        key={mode}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const data = Object.fromEntries(new FormData(e.currentTarget));
          auth.mutate({
            path: `/auth/${mode}`,
            data: mode === "reset" ? { ...data, token: reset } : data,
          });
        }}
      >
        <div className="md:hidden">
          <Logo />
        </div>
        <div>
          <h1>{title}</h1>
          <p className="muted mt-2">
            {mode === "login"
              ? "Sign in to your browser workspace."
              : mode === "forgot"
                ? "Enter your email to request a reset link."
                : "Use a password with at least 10 characters."}
          </p>
        </div>
        {note && <p role="status">{note}</p>}
        {mode !== "reset" && (
          <label>
            Email address
            <input
              required
              name="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
            />
          </label>
        )}
        {mode !== "forgot" && (
          <label>
            Password
            <input
              required
              name="password"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={10}
              maxLength={128}
              placeholder="Enter your password"
            />
          </label>
        )}
        {mode === "login" && options.data?.password_recovery && (
          <button className="link self-end" type="button" onClick={() => change("forgot")}>
            Forgot password?
          </button>
        )}
        <Problem error={auth.error} />
        <button className="primary" disabled={auth.isPending} type="submit">
          {mode === "login"
            ? "Sign in"
            : mode === "register"
              ? "Create account"
              : mode === "forgot"
                ? "Send reset link"
                : "Update password"}{" "}
          <ArrowRight />
        </button>
        <div className="text-center muted">
          {mode === "login" ? "New to SiteNav? " : "Already registered? "}
          <button
            className="link"
            type="button"
            onClick={() => change(mode === "login" ? "register" : "login")}
          >
            {mode === "login" ? "Create account" : "Sign in"}
          </button>
        </div>
      </form>
    </main>
  );
}

import { Compass, Eye, EyeSlash, SignIn } from "@phosphor-icons/react";
import { useState } from "react";
import { BackendClient, type BackendUser } from "../../background/backend.ts";

interface AuthViewProps {
  defaultUrl: string;
  onAuthenticated: (payload: { backendUrl: string; token: string; user: BackendUser }) => void;
  onUseLocalMode: () => void;
}

export function AuthView({ defaultUrl, onAuthenticated, onUseLocalMode }: AuthViewProps) {
  const [url, setUrl] = useState(defaultUrl || "http://localhost:8000");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [registerMode, setRegisterMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const client = new BackendClient(url);
      if (registerMode) {
        await client.register(email.trim(), password);
      }
      const login = await client.login(email.trim(), password);
      onAuthenticated({
        backendUrl: url.trim().replace(/\/+$/, ""),
        token: login.token,
        user: login.user,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in to SiteNav.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="sn-scroll flex-1 px-4 py-6 flex flex-col justify-center gap-5">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <span
            className="grid place-items-center shrink-0"
            style={{
              width: 28,
              height: 28,
              borderRadius: "var(--r-sm)",
              background: "var(--primary)",
              color: "#fff",
            }}
            aria-hidden="true"
          >
            <Compass size={17} weight="bold" />
          </span>
          <h1
            className="m-0 font-semibold"
            style={{ fontSize: 19, letterSpacing: "-0.025em", color: "var(--ink)" }}
          >
            {registerMode ? "Create SiteNav account" : "Sign in to SiteNav"}
          </h1>
        </div>
        <p className="m-0 text-xs" style={{ color: "var(--dim)" }}>
          Connect this sidebar to your SiteNav backend for chat history, documents, memory, and
          policy-checked browser actions.
        </p>
      </div>

      <form className="flex flex-col gap-3" onSubmit={handleSubmit}>
        <label className="flex flex-col gap-1 text-xs font-medium" style={{ color: "var(--ink)" }}>
          Backend URL
          <input
            className="sn-input"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://localhost:8000"
            required
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium" style={{ color: "var(--ink)" }}>
          Email
          <input
            className="sn-input"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            required
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium" style={{ color: "var(--ink)" }}>
          Password
          <div className="relative flex items-center">
            <input
              className="sn-input pr-9"
              type={showPassword ? "text" : "password"}
              autoComplete={registerMode ? "new-password" : "current-password"}
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
              required
            />
            <button
              type="button"
              className="sn-btn sn-btn-icon absolute right-0.5"
              style={{ width: 28, height: 28 }}
              aria-label={showPassword ? "Hide password" : "Show password"}
              onClick={() => setShowPassword((v) => !v)}
            >
              {showPassword ? (
                <EyeSlash size={15} aria-hidden="true" />
              ) : (
                <Eye size={15} aria-hidden="true" />
              )}
            </button>
          </div>
        </label>

        {error && (
          <p className="m-0 sn-alert" role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="sn-btn sn-btn-primary py-2" disabled={busy}>
          <SignIn size={15} aria-hidden="true" />
          {busy ? "Connecting..." : registerMode ? "Create account" : "Sign in"}
        </button>
      </form>

      <div
        className="flex flex-col gap-2 pt-3 border-t text-xs"
        style={{ borderColor: "var(--line)" }}
      >
        <button
          type="button"
          className="sn-btn sn-btn-outline w-full"
          onClick={() => {
            setRegisterMode((v) => !v);
            setError("");
          }}
        >
          {registerMode ? "Already have an account? Sign in" : "Need an account? Create one"}
        </button>
        <button type="button" className="sn-btn w-full" onClick={onUseLocalMode}>
          Use offline demo or direct API key instead
        </button>
      </div>
    </main>
  );
}

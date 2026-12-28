"use client";
import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Auth } from "../components/Auth";
import { Loading, Problem } from "../components/Common";
import { Shell } from "../components/Shell";
import { ApiError } from "../lib/api";
import { type User, useData } from "../lib/data";

function Account({ user }: { user: User }) {
  const session = useQueryClient();
  const [client] = useState(() => {
    function onError(error: Error) {
      if (error instanceof ApiError && error.status === 401)
        session.invalidateQueries({ queryKey: ["/auth/me"] });
    }
    return new QueryClient({
      queryCache: new QueryCache({ onError }),
      mutationCache: new MutationCache({ onError }),
    });
  });
  return (
    <QueryClientProvider client={client}>
      <Shell user={user} />
    </QueryClientProvider>
  );
}
function Session() {
  const client = useQueryClient();
  const [token, setToken] = useState("");
  const me = useData<User>("/auth/me", 60000);
  const health = useData("/health", 30000);
  useEffect(() => {
    const sync = (e: StorageEvent) => {
      if (e.key === "session-change") location.reload();
    };
    window.addEventListener("storage", sync);
    const token = new URLSearchParams(location.hash.slice(1)).get("reset");
    if (token) {
      history.replaceState(null, "", location.pathname);
      setToken(token);
    }
    return () => window.removeEventListener("storage", sync);
  }, []);
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (signedOut)
      client.removeQueries({
        predicate: (q) => !["/health", "/auth/me", "/auth/options"].includes(String(q.queryKey[0])),
      });
  }, [client, signedOut]);
  if (me.isLoading) return <Loading />;
  return (
    <>
      <span className="sr-only">{health.data ? "API connected" : "Connecting"}</span>
      {signedOut ? (
        <Auth key={token} reset={token} />
      ) : me.isError ? (
        <main className="p-8">
          <Problem error={me.error} />
          <button type="button" onClick={() => me.refetch()}>
            Retry
          </button>
        </main>
      ) : (
        me.data && <Account key={me.data.id} user={me.data} />
      )}
    </>
  );
}
export default function Home() {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <Session />
    </QueryClientProvider>
  );
}

"use client";
import { useEffect, useState } from "react";
import { request } from "../lib/api";
export default function Home() {
  const [status, setStatus] = useState("Connecting");
  useEffect(() => {
    request("/health")
      .then(() => setStatus("API connected"))
      .catch(() => setStatus("API unavailable"));
  }, []);
  return (
    <main className="grid place-content-center min-h-dvh">
      <h1 className="text-3xl font-semibold tracking-tight">SiteNav</h1>
      <p role="status">{status}</p>
    </main>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, request } from "./api";
export type User = { id: string; email: string };
export type Task = {
  id: string;
  instruction: string;
  status: string;
  error?: string;
  created_at: string;
  updated_at: string;
  usage: { tokens?: number; cost?: number };
  plan?: { steps: { title: string; status: string }[] };
  result?: {
    summary: string;
    sources: { title: string; url: string; excerpt: string }[];
    profile_matches?: string[];
    document_sources?: { filename: string; page?: number; chunk_index: number }[];
  };
};
export type Settings = {
  model: string;
  max_steps: number;
  max_seconds: number;
  allowed_domains: string[];
  use_memory: boolean;
  share_context: boolean;
  share_frames: boolean;
  external_embeddings: boolean;
  stream: boolean;
};
export const states =
  "CREATED QUEUED PLANNING RUNNING WAITING_FOR_APPROVAL WAITING_FOR_USER PAUSE_REQUESTED PAUSED CANCEL_REQUESTED CANCELLED COMPLETED FAILED TIMED_OUT".split(
    " ",
  );
export const ended = (status: string) => states.slice(-4).includes(status);
export const readable = (value: string) => value.toLowerCase().replace(/[_.]/g, " ");
export const date = (value: string) =>
  new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export function useData<T>(path: string, refresh: number | false = false, enabled = true) {
  return useQuery({
    queryKey: [path],
    queryFn: () => request<T>(path),
    refetchInterval: refresh,
    enabled,
    retry: false,
  });
}
export function useWrite<T = unknown>(onSuccess?: (v: T) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      path,
      data,
      method = "POST",
    }: {
      path: string;
      data?: unknown;
      method?: string;
    }) => request<T>(path, method, data),
    onSuccess: (v) => {
      onSuccess?.(v);
      client.invalidateQueries();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 401)
        client.invalidateQueries({ queryKey: ["/auth/me"] });
    },
  });
}

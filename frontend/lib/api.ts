export const origin = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export async function request<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  const isForm = data instanceof FormData;
  const response = await fetch(`${origin}/api/v1${path}`, {
    credentials: "include",
    cache: "no-store",
    method,
    headers: data && !isForm ? { "Content-Type": "application/json" } : {},
    body: isForm ? data : JSON.stringify(data),
    signal: AbortSignal.timeout(30000),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      response.status,
      typeof result?.detail === "string" ? result.detail : `Request failed (${response.status})`,
    );
  if (!result) throw new Error("Invalid response from the API");
  return result as T;
}

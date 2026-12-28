import { z } from "zod";

const eventSchema = z.object({
  id: z.string(),
  sequence: z.number().int().positive(),
  type: z.string(),
  timestamp: z.iso.datetime({ offset: true }),
  task_id: z.string(),
  version: z.literal(1),
  payload: z.object({
    message: z.string().nullable().optional(),
    status: z.string().optional(),
    available: z.boolean().optional(),
    duration_ms: z.number().optional(),
    index: z.number().int().nonnegative().optional(),
    decision: z.string().optional(),
    tokens: z.number().optional(),
    retries: z.number().optional(),
  }),
});
export type TaskEvent = z.infer<typeof eventSchema>;

// Both transports deliver events in sequence order. A late HTTP response can
// overlap WebSocket replay, so apply the cursor again as each batch arrives.
export function readEvents(items: unknown[], taskId: string, after: number) {
  const result: TaskEvent[] = [];
  for (const item of items) {
    const parsed = eventSchema.safeParse(item);
    if (!parsed.success || parsed.data.task_id !== taskId || parsed.data.sequence <= after)
      continue;
    result.push(parsed.data);
    after = parsed.data.sequence;
  }
  return result;
}

const words = (value: string) => value.toLowerCase().replace(/[_.]/g, " ");
export function describeEvent({ type, payload: p }: TaskEvent) {
  const details = [];
  if (p.index !== undefined) details.push(`Step ${p.index + 1}`);
  if (p.message) details.push(type.startsWith("tool.") ? words(p.message) : p.message);
  if (p.decision) details.push(words(p.decision));
  if (p.status && !p.message && words(type) !== `task ${words(p.status)}`)
    details.push(words(p.status));
  if (p.duration_ms !== undefined) details.push(`${p.duration_ms} ms`);
  if (type === "usage.updated") {
    if (p.tokens !== undefined) details.push(`${p.tokens} tokens`);
    if (p.retries !== undefined) details.push(`${p.retries} retries`);
  }
  if (type === "browser.screenshot" && !p.available) details.push("unavailable");
  return details.join(" · ");
}

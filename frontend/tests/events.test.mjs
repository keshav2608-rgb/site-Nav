import assert from "node:assert/strict";
import test from "node:test";
import { describeEvent, readEvents } from "../lib/events.ts";

const event = {
  id: "event",
  task_id: "current",
  type: "step.started",
  timestamp: "2026-01-01T00:00:00Z",
  sequence: 3,
  version: 1,
  payload: { index: 0 },
};

test("overlapping HTTP and socket replay ignores duplicates, heartbeats, unsupported data and unrelated tasks", () => {
  const batch = readEvents(
    [
      { type: "ping" },
      { ...event, sequence: 2 },
      { ...event, task_id: "other" },
      { ...event, version: 2 },
      { ...event, timestamp: "invalid" },
      event,
      event,
      { ...event, sequence: 4 },
    ],
    "current",
    2,
  );
  assert.deepEqual(
    batch.map((e) => e.sequence),
    [3, 4],
  );
  assert.equal(describeEvent(batch[0]), "Step 1");
});

test("timeline displays safe outcome fields and never dumps approval parameters", () => {
  const [decision, tool] = readEvents(
    [
      { ...event, type: "approval.resolved", payload: { decision: "DENIED", fields: "private" } },
      {
        ...event,
        sequence: 4,
        type: "tool.completed",
        payload: { message: "open_url", duration_ms: 0 },
      },
    ],
    "current",
    0,
  );
  assert.equal(describeEvent(decision), "denied");
  assert.equal(describeEvent(tool), "open url · 0 ms");
});

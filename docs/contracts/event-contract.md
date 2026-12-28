# Version 1 events

Connect to /ws/tasks/{task_id}?after=0 with the login cookie and the configured web origin. The server validates ownership before acceptance and rechecks the session during polling. Reconnect using the last sequence received. Durable events are ordered by sequence within a task. The heartbeat is a separate {"type":"ping"} message every 15 seconds. No pong is necessary.

```json
{
  "id": "b7a472ec-8392-410c-a086-7567444f366f",
  "type": "tool.completed",
  "version": 1,
  "task_id": "72781fc1-d395-4f52-aa05-309d41453237",
  "sequence": 9,
  "timestamp": "2026-12-29T00:00:00Z",
  "payload": {"message":"open_url","duration_ms":140}
}
```

| Types | Payload use |
| --- | --- |
| task.created, task.started, task.updated, task.paused, task.resumed, task.completed, task.failed, task.cancelled | Refetch task status. Timeouts use task.failed with status TIMED_OUT. |
| plan.created, plan.updated | Revision message and updated task plan |
| step.started, step.completed, step.failed | Zero-based execution index |
| tool.started, tool.completed, tool.failed | Tool name or safe failure category and elapsed milliseconds when done |
| browser.navigated, browser.screenshot | Title or frame availability. Fetch latest JPEG via the authenticated screenshot endpoint. No historical images on the socket. |
| approval.requested, approval.resolved | Refetch owner proposals and decisions |
| usage.updated | Cumulative provider calls, tokens, estimated cost, latency, steps and retries |

GET /api/v1/tasks/{task_id}/events supports after and limit. The workspace keeps the most recent 1,000 entries and polls this route during socket outages. Clients should discard duplicate sequences and resynchronize detail after reconnect. Slow socket writes time out. The browser view is a sequence of snapshots and cannot accept input.

import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, request } from "../lib/api.ts";

test("requests keep cookies in the browser, bypass cache and use the versioned API", async (t) => {
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.match(url, /\/api\/v1\/tasks$/);
    assert.equal(init.credentials, "include");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers.Authorization, undefined);
    assert.equal(init.body, JSON.stringify({ instruction: "research" }));
    return Response.json({ id: "example" });
  });
  assert.deepEqual(await request("/tasks", "POST", { instruction: "research" }), { id: "example" });
});
test("non-JSON errors avoid reflecting HTML", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("example", { status: 401 }));
  await assert.rejects(
    request("/auth/me"),
    (e) => e instanceof ApiError && e.status === 401 && !e.message.includes("example"),
  );
});

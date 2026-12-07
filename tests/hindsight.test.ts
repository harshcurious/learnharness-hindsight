import test from "node:test";
import assert from "node:assert/strict";
import { HindsightClient, HindsightError, type FetchLike } from "../src/hindsight.ts";

interface Call { url: string; init: RequestInit; body: unknown }

function fakeFetch(respond: (call: Call) => Response | Promise<Response>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const call = { url, init, body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      return respond(call);
    },
  };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

test("recall posts query/budget/max_tokens to the bank and returns texts", async () => {
  const { fetch, calls } = fakeFetch(() => json({ results: [{ text: " likes examples " }, { text: "" }, { text: "struggles with retries" }] }));
  const client = new HindsightClient({ apiUrl: "https://h.example.com/", apiToken: "tok", bankId: "my bank", fetch });
  const out = await client.recall("what does the learner like?", { budget: "mid", maxTokens: 2048 });
  assert.deepEqual(out, ["likes examples", "struggles with retries"]);
  assert.equal(calls[0]!.url, "https://h.example.com/v1/default/banks/my%20bank/memories/recall");
  assert.deepEqual(calls[0]!.body, { query: "what does the learner like?", budget: "mid", max_tokens: 2048 });
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, "Bearer tok");
});

test("recall treats 404 (bank not created yet) as no memories; omits auth without token", async () => {
  const { fetch, calls } = fakeFetch(() => new Response("not found", { status: 404 }));
  const client = new HindsightClient({ apiUrl: "http://localhost:8888", apiToken: "", bankId: "b", fetch });
  assert.deepEqual(await client.recall("q", { budget: "low", maxTokens: 256 }), []);
  assert.equal((calls[0]!.init.headers as Record<string, string>).Authorization, undefined);
});

test("reflect returns text; retain sends one async item", async () => {
  const { fetch, calls } = fakeFetch(call => call.url.endsWith("/reflect") ? json({ text: " synthesized " }) : json({ operation_id: "op" }));
  const client = new HindsightClient({ apiUrl: "http://h", apiToken: "", bankId: "b", fetch });
  assert.equal(await client.reflect("why?", { budget: "low" }), "synthesized");
  assert.deepEqual(calls[0]!.body, { query: "why?", budget: "low" });
  await client.retain({ content: "c", document_id: "d" });
  assert.equal(calls[1]!.url, "http://h/v1/default/banks/b/memories");
  assert.deepEqual(calls[1]!.body, { items: [{ content: "c", document_id: "d" }], async: true });
});

test("errors carry status, a hint for 401, and unreachable servers are reported", async () => {
  const unauthorized = new HindsightClient({ apiUrl: "http://h", apiToken: "", bankId: "b", fetch: fakeFetch(() => new Response("nope", { status: 401 })).fetch });
  await assert.rejects(unauthorized.reflect("q", { budget: "low" }), (error: unknown) =>
    error instanceof HindsightError && error.status === 401 && /no API token is configured/.test(error.message));
  const down = new HindsightClient({ apiUrl: "http://h", apiToken: "", bankId: "b", fetch: async () => { throw new TypeError("fetch failed"); } });
  await assert.rejects(down.recall("q", { budget: "low", maxTokens: 256 }), /unreachable at http:\/\/h: fetch failed/);
});

test("caller cancellation is reported as cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  const client = new HindsightClient({ apiUrl: "http://h", apiToken: "", bankId: "b", fetch: async (_url, init) => {
    init.signal?.throwIfAborted();
    return json({});
  } });
  await assert.rejects(client.retain({ content: "c" }, { signal: controller.signal }), /cancelled/);
});

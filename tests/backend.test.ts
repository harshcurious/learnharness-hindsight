import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatRecord, PluginBackendContext, PluginInstructions, PluginTools } from "learnharness-plugin-api";
import { createBackend } from "../src/backend.ts";
import { INSTRUCTIONS } from "../src/contract.ts";
import type { FetchLike } from "../src/hindsight.ts";

interface Harness {
  ctx: PluginBackendContext;
  controller: AbortController;
  instructions: Set<PluginInstructions>;
  tools: Set<PluginTools>;
  handlers: Map<string, (input: unknown) => unknown>;
  emitted: { topic: string; data: unknown }[];
  fire: (event: unknown) => void;
  sessions: Map<string, ChatRecord>;
  dataDirectory: string;
}

function harness(): Harness {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "hindsight-memory-test-"));
  const controller = new AbortController();
  const instructions = new Set<PluginInstructions>();
  const tools = new Set<PluginTools>();
  const handlers = new Map<string, (input: unknown) => unknown>();
  const listeners = new Set<(event: unknown) => void>();
  const emitted: { topic: string; data: unknown }[] = [];
  const sessions = new Map<string, ChatRecord>();
  const ctx = {
    dataDirectory,
    signal: controller.signal,
    cleanup() {},
    learning: { getSession: (id: string) => sessions.get(id) ?? null },
    registerInstructions(item: PluginInstructions) { instructions.add(item); return () => instructions.delete(item); },
    registerTools(item: PluginTools) { tools.add(item); return () => tools.delete(item); },
    handle(name: string, handler: (input: unknown) => unknown) { handlers.set(name, handler); return () => handlers.delete(name); },
    events: {
      on(listener: (event: unknown) => void) { listeners.add(listener); return () => listeners.delete(listener); },
      emit(topic: string, data: unknown) { emitted.push({ topic, data }); },
    },
  } as unknown as PluginBackendContext;
  return { ctx, controller, instructions, tools, handlers, emitted, sessions, dataDirectory, fire: event => listeners.forEach(listener => listener(event)) };
}

function recorder(respond: (url: string, body: any) => Response = () => new Response(JSON.stringify({}), { status: 200 })) {
  const calls: { url: string; body: any }[] = [];
  const fetch: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body });
    return respond(url, body);
  };
  return { fetch, calls };
}

const session = (id: string, text: string): ChatRecord => ({
  id, title: "Retries", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
  messages: [{ id: "u1", role: "user", content: text, timestamp: 1 }],
} as unknown as ChatRecord);

test("inert until an API URL is set; settings persist with mode 0600 and register tools", async () => {
  const h = harness();
  const dispose = createBackend()(h.ctx);
  assert.equal(h.instructions.size, 0);
  assert.equal(h.tools.size, 0);
  const saved = await h.handlers.get("set-setting")!({ key: "apiUrl", value: "https://h.example.com/" }) as { apiUrl: string; revision: number };
  assert.equal(saved.apiUrl, "https://h.example.com");
  assert.equal(saved.revision, 1);
  assert.equal(h.instructions.size, 1);
  assert.deepEqual([...h.instructions][0], { agents: ["prober", "teacher", "practice"], text: INSTRUCTIONS });
  assert.equal(h.tools.size, 1);
  const created = [...h.tools][0]!.create({ chatId: "c", agent: "teacher" });
  assert.deepEqual(created.map(tool => tool.name), ["hindsight_recall", "hindsight_reflect", "hindsight_retain"]);
  const file = path.join(h.dataDirectory, "settings.json");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).apiUrl, "https://h.example.com");
  assert.equal(h.emitted.at(-1)!.topic, "settings-changed");
  await assert.rejects(async () => h.handlers.get("set-setting")!({ key: "bankId", value: "" }));
  dispose();
  assert.equal(h.tools.size, 0);
  assert.equal(h.instructions.size, 0);
});

test("reloads stored settings on activation", () => {
  const h = harness();
  createBackend()(h.ctx);
  h.handlers.get("set-setting")!({ key: "apiUrl", value: "http://h" });
  const again = harness();
  fs.cpSync(h.dataDirectory, again.dataDirectory, { recursive: true });
  createBackend()(again.ctx);
  assert.equal(again.tools.size, 1);
  assert.equal((again.handlers.get("get-settings")!(undefined) as { apiUrl: string }).apiUrl, "http://h");
});

test("tools call Hindsight and turn failures into isError results", async () => {
  const h = harness();
  const { fetch, calls } = recorder(url => url.endsWith("/memories/recall")
    ? new Response(JSON.stringify({ results: [{ text: "likes diagrams" }] }), { status: 200 })
    : new Response("boom", { status: 500 }));
  createBackend({ fetch })(h.ctx);
  h.handlers.get("set-setting")!({ key: "apiUrl", value: "http://h" });
  const [recall, reflect, retain] = [...h.tools][0]!.create({ chatId: "chat_9", agent: "prober" });
  const recalled = await recall!.execute("t1", { query: "preferences" } as never);
  assert.equal((recalled.content[0] as { text: string }).text, "1. likes diagrams");
  assert.equal(calls[0]!.body.budget, "mid");
  assert.equal(calls[0]!.body.max_tokens, 2048);
  const failed = await reflect!.execute("t2", { query: "why" } as never);
  assert.equal(failed.isError, true);
  assert.match((failed.content[0] as { text: string }).text, /HTTP 500/);
  await retain!.execute("t3", { content: "Goal: pass the exam" } as never);
  const item = calls[2]!.body.items[0];
  assert.equal(item.content, "Goal: pass the exam");
  assert.match(item.document_id, /^learnharness-note:/);
  assert.deepEqual(item.tags, ["source:learnharness", "kind:note"]);
  assert.deepEqual(item.metadata, { chatId: "chat_9", agent: "prober" });
});

test("auto-retains settled sessions once per change, as one document per chat", async () => {
  const h = harness();
  const { fetch, calls } = recorder();
  let idle!: () => Promise<void>;
  createBackend({ fetch, exposeIdle: fn => { idle = fn; } })(h.ctx);
  h.fire({ type: "turn-settled", chatId: "chat_1" });
  await idle();
  assert.equal(calls.length, 0, "unconfigured plugin must not send anything");

  h.handlers.get("set-setting")!({ key: "apiUrl", value: "http://h" });
  h.sessions.set("chat_1", session("chat_1", "Explain retries"));
  h.fire({ type: "turn-settled", chatId: "chat_1" });
  h.fire({ type: "turn-started", chatId: "chat_1" });
  await idle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "http://h/v1/default/banks/learnharness/memories");
  assert.equal(calls[0]!.body.async, true);
  const item = calls[0]!.body.items[0];
  assert.equal(item.document_id, "learnharness:chat_1");
  assert.equal(item.content, "Learner: Explain retries");
  assert.equal(item.context, "LearnHarness teaching session: Retries");
  assert.equal(item.timestamp, "2026-12-01T00:00:00.000Z");
  assert.deepEqual(item.tags, ["source:learnharness", "kind:teaching"]);

  h.fire({ type: "turn-settled", chatId: "chat_1" });
  await idle();
  assert.equal(calls.length, 1, "unchanged transcript is not re-sent");

  h.sessions.set("chat_1", session("chat_1", "Explain retries again"));
  h.fire({ type: "turn-settled", chatId: "chat_1" });
  await idle();
  assert.equal(calls.length, 2);
  assert.ok(fs.existsSync(path.join(h.dataDirectory, "retained.json")));

  h.handlers.get("set-setting")!({ key: "autoRetain", value: false });
  h.sessions.set("chat_1", session("chat_1", "third"));
  h.fire({ type: "turn-settled", chatId: "chat_1" });
  await idle();
  assert.equal(calls.length, 2, "auto-retain off");
});

test("concurrent settles for one chat coalesce into a single rerun", async () => {
  const h = harness();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const fetch: FetchLike = async (_url, init) => {
    calls.push(JSON.parse(String(init.body)).items[0].content);
    if (calls.length === 1) await gate;
    return new Response("{}", { status: 200 });
  };
  let idle!: () => Promise<void>;
  createBackend({ fetch, exposeIdle: fn => { idle = fn; } })(h.ctx);
  h.handlers.get("set-setting")!({ key: "apiUrl", value: "http://h" });
  h.sessions.set("c", session("c", "one"));
  h.fire({ type: "turn-settled", chatId: "c" });
  h.sessions.set("c", session("c", "two"));
  h.fire({ type: "turn-settled", chatId: "c" });
  h.sessions.set("c", session("c", "three"));
  h.fire({ type: "turn-settled", chatId: "c" });
  release();
  await idle();
  assert.deepEqual(calls, ["Learner: one", "Learner: three"]);
});

test("retain failures are reported, not thrown, and retried on the next settle", async () => {
  const h = harness();
  const errors: string[] = [];
  let fail = true;
  const fetch: FetchLike = async () => fail ? new Response("down", { status: 503 }) : new Response("{}", { status: 200 });
  let idle!: () => Promise<void>;
  createBackend({ fetch, onRetainError: (_chat, error) => errors.push(String(error)), exposeIdle: fn => { idle = fn; } })(h.ctx);
  h.handlers.get("set-setting")!({ key: "apiUrl", value: "http://h" });
  h.sessions.set("c", session("c", "hi"));
  h.fire({ type: "turn-settled", chatId: "c" });
  await idle();
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /HTTP 503/);
  fail = false;
  h.fire({ type: "turn-settled", chatId: "c" });
  await idle();
  assert.equal(errors.length, 1);
  assert.ok(fs.existsSync(path.join(h.dataDirectory, "retained.json")));
});

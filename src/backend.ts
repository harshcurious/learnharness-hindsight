/** Backend: settings persistence, memory tools/instructions and auto-retain of settled sessions. */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { PluginBackendContext, PluginToolContext } from "learnharness-plugin-api";
import { AGENTS, DEFAULT_SETTINGS, INSTRUCTIONS, isConfigured, parseChange, parseSettings, type Settings } from "./contract.ts";
import { HindsightClient, HindsightError, type FetchLike } from "./hindsight.ts";
import { renderTranscript, sessionKind } from "./transcript.ts";

type NativeTool = ReturnType<Parameters<PluginBackendContext["registerTools"]>[0]["create"]>[number];
type ToolResult = Awaited<ReturnType<NativeTool["execute"]>>;

const SETTINGS_FILE = "settings.json";
const RETAINED_FILE = "retained.json";
const RETAINED_VERSION = 1;

interface RetainedState { version: number; chats: Record<string, string> }

export interface BackendOptions {
  /** Test seam: replaces global fetch for Hindsight requests. */
  fetch?: FetchLike;
  /** Test seam: receives auto-retain failures (defaults to console.warn). */
  onRetainError?: (chatId: string, error: unknown) => void;
  /** Test seam: receives a function that resolves once in-flight auto-retains settle. */
  exposeIdle?: (idle: () => Promise<void>) => void;
}

function writeAtomic(directory: string, name: string, value: unknown): void {
  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.${name}-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, path.join(directory, name));
  } finally { fs.rmSync(temporary, { force: true }); }
}

function readJson(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function loadRetained(file: string): RetainedState {
  const value = readJson(file) as Partial<RetainedState> | undefined;
  if (value === undefined) return { version: RETAINED_VERSION, chats: {} };
  if (typeof value !== "object" || value === null || typeof value.version !== "number") throw new Error("Unreadable retained.json.");
  if (value.version > RETAINED_VERSION) throw new Error(`retained.json version ${value.version} is newer than this plugin understands.`);
  const chats: Record<string, string> = {};
  if (value.chats && typeof value.chats === "object") {
    for (const [id, hash] of Object.entries(value.chats)) if (typeof hash === "string") chats[id] = hash;
  }
  return { version: RETAINED_VERSION, chats };
}

function text(content: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: content }], details: undefined, ...(isError ? { isError: true } : {}) } as ToolResult;
}

function errorText(error: unknown): string {
  if (error instanceof HindsightError) return error.message;
  return `Hindsight request failed: ${error instanceof Error ? error.message : String(error)}`;
}

export function createBackend(options: BackendOptions = {}) {
  return function activate(ctx: PluginBackendContext): () => void {
    const settingsFile = path.join(ctx.dataDirectory, SETTINGS_FILE);
    const retainedFile = path.join(ctx.dataDirectory, RETAINED_FILE);
    const stored = readJson(settingsFile);
    let settings: Settings = stored === undefined ? { ...DEFAULT_SETTINGS } : parseSettings(stored);
    let retained = loadRetained(retainedFile);
    const reportRetainError = options.onRetainError
      ?? ((chatId: string, error: unknown) => console.warn(`[hindsight-memory] auto-retain failed for ${chatId}: ${errorText(error)}`));

    const client = () => new HindsightClient({ apiUrl: settings.apiUrl, apiToken: settings.apiToken, bankId: settings.bankId, fetch: options.fetch });
    const assertActive = () => { if (ctx.signal.aborted) throw new Error("Hindsight memory is disabled."); };

    // ─── Tools and instructions ──────────────────────────────────────────────

    const notConfigured = () => text("Hindsight memory is not configured: set the API URL in the plugin settings.", true);

    const tools = (context: PluginToolContext): NativeTool[] => [
      {
        name: "hindsight_recall",
        label: "Recall memory",
        description: "Search the learner's long-term memory (Hindsight) across all past sessions. Returns the most relevant stored memories for a focused query, e.g. earlier topics, misconceptions, goals or preferences. Fast; no synthesis.",
        parameters: {
          type: "object",
          properties: { query: { type: "string", minLength: 1, maxLength: 1000, description: "What to look up about the learner." } },
          required: ["query"], additionalProperties: false,
        },
        executionMode: "parallel",
        async execute(_id, params, signal) {
          if (!isConfigured(settings)) return notConfigured();
          const query = String((params as { query: string }).query).trim();
          if (!query) return text("Provide a non-empty query.", true);
          try {
            const memories = await client().recall(query, { budget: settings.recallBudget, maxTokens: settings.recallMaxTokens, signal: AbortSignal.any([ctx.signal, ...(signal ? [signal] : [])]) });
            if (!memories.length) return text("No memories found for this query.");
            return text(memories.map((memory, index) => `${index + 1}. ${memory}`).join("\n"));
          } catch (error) { return text(errorText(error), true); }
        },
      },
      {
        name: "hindsight_reflect",
        label: "Reflect on memory",
        description: "Ask the learner's long-term memory (Hindsight) a broader question and get a synthesized answer drawn from all past sessions. Slower than hindsight_recall; use it when a list of memories is not enough.",
        parameters: {
          type: "object",
          properties: { query: { type: "string", minLength: 1, maxLength: 1000, description: "The question about the learner to answer from memory." } },
          required: ["query"], additionalProperties: false,
        },
        executionMode: "parallel",
        async execute(_id, params, signal) {
          if (!isConfigured(settings)) return notConfigured();
          const query = String((params as { query: string }).query).trim();
          if (!query) return text("Provide a non-empty query.", true);
          try {
            const answer = await client().reflect(query, { budget: settings.reflectBudget, signal: AbortSignal.any([ctx.signal, ...(signal ? [signal] : [])]) });
            return text(answer || "Memory has no answer to this question yet.");
          } catch (error) { return text(errorText(error), true); }
        },
      },
      {
        name: "hindsight_retain",
        label: "Save to memory",
        description: "Save one durable fact about the learner to long-term memory (Hindsight): a goal, preference, persistent misconception or demonstrated mastery. Routine session content is saved automatically; do not use this for it.",
        parameters: {
          type: "object",
          properties: {
            content: { type: "string", minLength: 1, maxLength: 4000, description: "The fact to remember, written so it makes sense on its own later." },
            context: { type: "string", maxLength: 500, description: "Optional short note on where this came from." },
          },
          required: ["content"], additionalProperties: false,
        },
        executionMode: "sequential",
        async execute(_id, params, signal) {
          if (!isConfigured(settings)) return notConfigured();
          const input = params as { content: string; context?: string };
          const content = String(input.content).trim();
          if (!content) return text("Provide non-empty content.", true);
          const note = typeof input.context === "string" && input.context.trim() ? input.context.trim() : "LearnHarness tutor note";
          try {
            await client().retain({
              content,
              context: note,
              document_id: `learnharness-note:${randomUUID()}`,
              timestamp: new Date().toISOString(),
              tags: ["source:learnharness", "kind:note"],
              metadata: { chatId: context.chatId, agent: context.agent },
            }, { signal: AbortSignal.any([ctx.signal, ...(signal ? [signal] : [])]) });
            return text("Saved to long-term memory (processed asynchronously).");
          } catch (error) { return text(errorText(error), true); }
        },
      },
    ];

    const contributionDisposers: (() => void)[] = [];
    const updateContributions = () => {
      contributionDisposers.splice(0).forEach(dispose => dispose());
      if (!isConfigured(settings)) return;
      contributionDisposers.push(ctx.registerInstructions({ agents: [...AGENTS], text: INSTRUCTIONS }));
      contributionDisposers.push(ctx.registerTools({ agents: [...AGENTS], create: tools }));
    };
    updateContributions();

    // ─── Settings bridge ─────────────────────────────────────────────────────

    const unregisterGet = ctx.handle("get-settings", () => { assertActive(); return { ...settings }; });
    const unregisterSet = ctx.handle("set-setting", input => {
      assertActive();
      const change = parseChange(input);
      if (settings[change.key] === change.value) return { ...settings };
      if (settings.revision === Number.MAX_SAFE_INTEGER) throw new Error("Settings revision limit reached.");
      const next = { ...settings, [change.key]: change.value, revision: settings.revision + 1 } as Settings;
      writeAtomic(ctx.dataDirectory, SETTINGS_FILE, next);
      const wasConfigured = isConfigured(settings);
      settings = next;
      if (wasConfigured !== isConfigured(settings)) updateContributions();
      ctx.events.emit("settings-changed", { ...settings });
      return { ...settings };
    });

    // ─── Auto-retain ─────────────────────────────────────────────────────────

    const retainChat = async (chatId: string) => {
      if (!settings.autoRetain || !isConfigured(settings)) return;
      const record = ctx.learning.getSession(chatId);
      if (!record) return;
      const transcript = renderTranscript(record);
      if (!transcript) return;
      const kind = sessionKind(record);
      const context = `LearnHarness ${kind} session: ${record.title}`;
      const hash = createHash("sha256").update(JSON.stringify([settings.apiUrl, settings.bankId, context, transcript])).digest("hex");
      if (retained.chats[chatId] === hash) return;
      await client().retain({
        content: transcript,
        context,
        document_id: `learnharness:${chatId}`,
        timestamp: record.createdAt,
        tags: ["source:learnharness", `kind:${kind}`],
        metadata: { chatId, title: record.title },
      }, { signal: ctx.signal });
      if (ctx.signal.aborted) return;
      retained = { version: RETAINED_VERSION, chats: { ...retained.chats, [chatId]: hash } };
      writeAtomic(ctx.dataDirectory, RETAINED_FILE, retained);
    };

    const running = new Map<string, Promise<void>>();
    const rerun = new Set<string>();
    const scheduleRetain = (chatId: string) => {
      if (running.has(chatId)) { rerun.add(chatId); return; }
      const task = (async () => {
        try {
          do {
            rerun.delete(chatId);
            try { await retainChat(chatId); }
            catch (error) { if (!ctx.signal.aborted) reportRetainError(chatId, error); }
          } while (rerun.has(chatId) && !ctx.signal.aborted);
        } finally { running.delete(chatId); }
      })();
      running.set(chatId, task);
    };

    options.exposeIdle?.(async () => { while (running.size) await Promise.all([...running.values()]); });

    const unsubscribe = ctx.events.on(event => {
      if (event.type === "turn-settled" && !ctx.signal.aborted) scheduleRetain(event.chatId);
    });

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      unsubscribe(); unregisterGet(); unregisterSet();
      contributionDisposers.splice(0).forEach(dispose => dispose());
    };
  };
}

export const activate = createBackend();

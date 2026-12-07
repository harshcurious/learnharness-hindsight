import test from "node:test";
import assert from "node:assert/strict";
import type { ChatRecord } from "learnharness-plugin-api";
import { ITEM_LIMIT, renderTranscript, sessionKind, truncate } from "../src/transcript.ts";

function record(messages: unknown[], extra: Partial<ChatRecord> = {}): ChatRecord {
  return { id: "chat_1", title: "Idempotency", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", messages, ...extra } as ChatRecord;
}

test("keeps learner text, tutor text and send_to_user, drops thinking", () => {
  const out = renderTranscript(record([
    { id: "u1", role: "user", content: "Teach me idempotency", timestamp: 1 },
    { id: "a1", role: "assistant", content: [
      { type: "thinking", thinking: "secret plan" },
      { type: "text", text: "Let's start." },
      { type: "toolCall", id: "c1", name: "send_to_user", arguments: { message: "Here is an overview." } },
    ] },
    { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "send_to_user", content: [{ type: "text", text: "Message received for display." }] },
  ]));
  assert.equal(out, "Learner: Teach me idempotency\n\nTutor: Let's start.\n\nTutor: Here is an overview.");
  assert.doesNotMatch(out, /secret plan|Message received/);
});

test("keeps built-in question calls and their results, drops other tools", () => {
  const out = renderTranscript(record([
    { id: "a1", role: "assistant", content: [
      { type: "toolCall", id: "q1", name: "quiz", arguments: { question: "What is a retry?", options: ["A", "B"] } },
      { type: "toolCall", id: "w1", name: "web_search", arguments: { query: "x" } },
    ] },
    { id: "r1", role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [{ type: "text", text: "{\"kind\":\"quiz\",\"correct\":true}" }] },
    { id: "r2", role: "toolResult", toolCallId: "w1", toolName: "web_search", content: [{ type: "text", text: "search results" }] },
  ]));
  assert.equal(out, '[Tutor called quiz] {"question":"What is a retry?","options":["A","B"]}\n\n[Result of quiz] {"kind":"quiz","correct":true}');
});

test("keeps practice problem/conclude and plugin question tools tagged in lhQuestions", () => {
  const out = renderTranscript(record([
    { id: "a1", role: "assistant", content: [
      { type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Design X" } },
    ] },
    { id: "a2", role: "assistant", lhQuestions: { "1": { type: "flash" } }, content: [
      { type: "text", text: "Card time." },
      { type: "toolCall", id: "f1", name: "flashcard_ask", arguments: { front: "Q" } },
      { type: "toolCall", id: "f2", name: "other_plugin_tool", arguments: {} },
    ] },
    { id: "r1", role: "toolResult", toolCallId: "f1", toolName: "flashcard_ask", content: [{ type: "text", text: "remembered" }] },
  ], { kind: "practice" }));
  assert.match(out, /\[Tutor called problem\] \{"statement":"Design X"\}/);
  assert.match(out, /\[Tutor called flashcard_ask\]/);
  assert.match(out, /\[Result of flashcard_ask\] remembered/);
  assert.doesNotMatch(out, /other_plugin_tool/);
});

test("drops custom messages and images; handles text-block user content", () => {
  const out = renderTranscript(record([
    { id: "c1", role: "custom", customType: "side-question", content: "side", display: false },
    { id: "u1", role: "user", content: [{ type: "image", data: "...", mimeType: "image/png" }, { type: "text", text: "see picture" }] },
  ]));
  assert.equal(out, "Learner: see picture");
});

test("truncates long items and returns empty for empty sessions", () => {
  const long = "x".repeat(ITEM_LIMIT + 50);
  assert.equal(truncate(long).length, ITEM_LIMIT + "… [truncated]".length);
  assert.equal(renderTranscript(record([])), "");
  assert.equal(sessionKind({}), "teaching");
  assert.equal(sessionKind({ kind: "practice" }), "practice");
});

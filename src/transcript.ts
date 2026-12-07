/** Render a saved LearnHarness session into the transcript text retained in Hindsight.
 *
 * Kept: learner text, tutor text (assistant text blocks and `send_to_user` messages),
 * and question/answer tool calls with their results. Dropped: thinking, images, other
 * tools and custom messages (side questions, steers, handoffs). */
import type { ChatRecord } from "learnharness-plugin-api";

/** Built-in question-posing tools (teach + probe names) and the practice pose/verdict tools. */
export const QUESTION_TOOLS: ReadonlySet<string> = new Set([
  "quiz", "probe", "ask_user_question", "explain", "recall", "problem", "conclude",
]);
export const TUTOR_MESSAGE_TOOL = "send_to_user";
export const ITEM_LIMIT = 2000;

export function truncate(text: string, limit = ITEM_LIMIT): string {
  return text.length > limit ? `${text.slice(0, limit)}… [truncated]` : text;
}

type Block = { type?: unknown; text?: unknown; name?: unknown; id?: unknown; arguments?: unknown };

function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: Block) => block && block.type === "text" && typeof block.text === "string")
    .map((block: Block) => (block.text as string).trim())
    .filter(Boolean)
    .join("\n");
}

function compactJson(value: unknown): string {
  try { return JSON.stringify(value ?? {}); } catch { return "{}"; }
}

/** Content indices of plugin question tool calls, from the host's occurrence annotations. */
function pluginQuestionIndices(message: Record<string, unknown>): Set<number> {
  const annotations = message.lhQuestions;
  const indices = new Set<number>();
  if (annotations && typeof annotations === "object") {
    for (const key of Object.keys(annotations)) {
      const index = Number(key);
      if (Number.isSafeInteger(index) && index >= 0) indices.add(index);
    }
  }
  return indices;
}

export function sessionKind(record: Pick<ChatRecord, "kind">): "teaching" | "practice" {
  return record.kind === "practice" ? "practice" : "teaching";
}

export function renderTranscript(record: ChatRecord): string {
  const lines: string[] = [];
  const keptCalls = new Set<string>();
  for (const raw of record.messages) {
    const message = raw as unknown as Record<string, unknown>;
    switch (message.role) {
      case "user": {
        const text = textOf(message.content);
        if (text) lines.push(`Learner: ${truncate(text)}`);
        break;
      }
      case "assistant": {
        const content = Array.isArray(message.content) ? (message.content as Block[]) : [];
        const pluginQuestions = pluginQuestionIndices(message);
        content.forEach((block, index) => {
          if (!block) return;
          if (block.type === "text" && typeof block.text === "string") {
            const text = block.text.trim();
            if (text) lines.push(`Tutor: ${truncate(text)}`);
            return;
          }
          if (block.type !== "toolCall" || typeof block.name !== "string") return;
          if (block.name === TUTOR_MESSAGE_TOOL) {
            const args = block.arguments as { message?: unknown } | undefined;
            const text = typeof args?.message === "string" ? args.message.trim() : "";
            if (text) lines.push(`Tutor: ${truncate(text)}`);
            return;
          }
          if (QUESTION_TOOLS.has(block.name) || pluginQuestions.has(index)) {
            if (typeof block.id === "string") keptCalls.add(block.id);
            lines.push(`[Tutor called ${block.name}] ${truncate(compactJson(block.arguments))}`);
          }
        });
        break;
      }
      case "toolResult": {
        if (typeof message.toolCallId !== "string" || !keptCalls.has(message.toolCallId)) break;
        const text = textOf(message.content);
        if (text) lines.push(`[Result of ${String(message.toolName)}] ${truncate(text)}`);
        break;
      }
      default:
        break; // custom messages (side questions, steers, handoffs, markers) are not retained
    }
  }
  return lines.join("\n\n");
}

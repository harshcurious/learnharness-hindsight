/** Settings shape, defaults and validation shared by the backend and the settings page. */

export const BUDGETS = ["low", "mid", "high"] as const;
export type Budget = (typeof BUDGETS)[number];

export interface Settings {
  /** Monotonic counter so a frontend never adopts an older snapshot. */
  revision: number;
  /** Hindsight API base URL, e.g. https://hindsight.example.com. Empty = plugin inert. */
  apiUrl: string;
  /** Optional bearer token. Stored in plain text (file mode 0600). */
  apiToken: string;
  /** The single per-learner memory bank. */
  bankId: string;
  /** Save each settled session transcript to Hindsight. */
  autoRetain: boolean;
  recallBudget: Budget;
  recallMaxTokens: number;
  reflectBudget: Budget;
}

export type SettingKey = Exclude<keyof Settings, "revision">;

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  revision: 0,
  apiUrl: "",
  apiToken: "",
  bankId: "learnharness",
  autoRetain: true,
  recallBudget: "mid",
  recallMaxTokens: 2048,
  reflectBudget: "low",
});

export const RECALL_MAX_TOKENS_MIN = 256;
export const RECALL_MAX_TOKENS_MAX = 8192;
export const BANK_ID_MAX = 128;

/** Returns an error message, or undefined when valid. Empty means "not configured". */
export function validateApiUrl(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  let url: URL;
  try { url = new URL(trimmed); } catch { return "Enter a full URL, e.g. https://hindsight.example.com"; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Use an http:// or https:// URL.";
  if (url.search || url.hash) return "Remove the query string or fragment.";
  return undefined;
}

export function normalizeApiUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function validateBankId(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return "Bank id cannot be empty.";
  if (trimmed.length > BANK_ID_MAX) return `Bank id must be at most ${BANK_ID_MAX} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "Bank id cannot contain control characters.";
  return undefined;
}

export function validateApiToken(value: string): string | undefined {
  if (/[\u0000-\u001f\u007f]/.test(value)) return "Token cannot contain control characters.";
  return undefined;
}

export function validateRecallMaxTokens(value: number): string | undefined {
  if (!Number.isSafeInteger(value) || value < RECALL_MAX_TOKENS_MIN || value > RECALL_MAX_TOKENS_MAX) {
    return `Enter a whole number from ${RECALL_MAX_TOKENS_MIN} to ${RECALL_MAX_TOKENS_MAX}.`;
  }
  return undefined;
}

function isBudget(value: unknown): value is Budget {
  return typeof value === "string" && (BUDGETS as readonly string[]).includes(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strict parse of a stored or transmitted settings object. Throws on anything invalid. */
export function parseSettings(value: unknown): Settings {
  if (!record(value)) throw new Error("Settings must be an object.");
  const { revision, apiUrl, apiToken, bankId, autoRetain, recallBudget, recallMaxTokens, reflectBudget } = value;
  if (!Number.isSafeInteger(revision) || (revision as number) < 0) throw new Error("Invalid settings revision.");
  if (typeof apiUrl !== "string" || validateApiUrl(apiUrl)) throw new Error("Invalid API URL in settings.");
  if (typeof apiToken !== "string" || validateApiToken(apiToken)) throw new Error("Invalid API token in settings.");
  if (typeof bankId !== "string" || validateBankId(bankId)) throw new Error("Invalid bank id in settings.");
  if (typeof autoRetain !== "boolean") throw new Error("Invalid auto-retain flag in settings.");
  if (!isBudget(recallBudget) || !isBudget(reflectBudget)) throw new Error("Invalid budget in settings.");
  if (typeof recallMaxTokens !== "number" || validateRecallMaxTokens(recallMaxTokens)) throw new Error("Invalid recall max tokens in settings.");
  return {
    revision: revision as number,
    apiUrl: normalizeApiUrl(apiUrl),
    apiToken,
    bankId: bankId.trim(),
    autoRetain,
    recallBudget,
    recallMaxTokens,
    reflectBudget,
  };
}

export type SettingChange =
  | { key: "apiUrl" | "apiToken" | "bankId" | "recallBudget" | "reflectBudget"; value: string }
  | { key: "autoRetain"; value: boolean }
  | { key: "recallMaxTokens"; value: number };

/** Validate one settings change coming from the frontend; returns the normalized value. */
export function parseChange(input: unknown): SettingChange {
  if (!record(input) || typeof input.key !== "string") throw new Error("Invalid settings change.");
  const { key, value } = input;
  switch (key) {
    case "apiUrl": {
      if (typeof value !== "string") throw new Error("API URL must be text.");
      const error = validateApiUrl(value);
      if (error) throw new Error(error);
      return { key, value: normalizeApiUrl(value) };
    }
    case "apiToken": {
      if (typeof value !== "string") throw new Error("Token must be text.");
      const error = validateApiToken(value);
      if (error) throw new Error(error);
      return { key, value: value.trim() };
    }
    case "bankId": {
      if (typeof value !== "string") throw new Error("Bank id must be text.");
      const error = validateBankId(value);
      if (error) throw new Error(error);
      return { key, value: value.trim() };
    }
    case "recallBudget":
    case "reflectBudget":
      if (!isBudget(value)) throw new Error("Budget must be low, mid or high.");
      return { key, value };
    case "autoRetain":
      if (typeof value !== "boolean") throw new Error("Auto-retain must be on or off.");
      return { key, value };
    case "recallMaxTokens": {
      if (typeof value !== "number") throw new Error("Recall max tokens must be a number.");
      const error = validateRecallMaxTokens(value);
      if (error) throw new Error(error);
      return { key, value };
    }
    default:
      throw new Error(`Unknown setting: ${key}`);
  }
}

export function isConfigured(settings: Settings): boolean {
  return settings.apiUrl !== "";
}

export const AGENTS = ["prober", "teacher", "practice"] as const;

export const INSTRUCTIONS =
  "Long-term memory (Hindsight) holds what is known about this learner across all past sessions. " +
  "At the start of a session, and whenever the learner's history matters (earlier topics, misconceptions, goals, preferences), " +
  "call hindsight_recall with a focused query before deciding what to ask or teach. " +
  "Use hindsight_reflect for a synthesized answer to a broader question about the learner; it is slower. " +
  "Call hindsight_retain only for durable facts worth keeping across sessions (goals, preferences, persistent misconceptions, demonstrated mastery), " +
  "not routine turn content, which is saved automatically. " +
  "Memory can be stale or incomplete: treat it as a hint and verify by probing rather than assuming mastery.";

/** Minimal Hindsight HTTP API client: recall, reflect and retain on one bank. */
import type { Budget } from "./contract.ts";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  apiUrl: string;
  apiToken: string;
  bankId: string;
  fetch?: FetchLike;
}

export interface RetainItem {
  content: string;
  context?: string;
  document_id?: string;
  timestamp?: string;
  tags?: string[];
  metadata?: Record<string, string>;
}

export const RECALL_TIMEOUT_MS = 20_000;
export const REFLECT_TIMEOUT_MS = 180_000;
export const RETAIN_TIMEOUT_MS = 30_000;

export class HindsightError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "HindsightError";
  }
}

export class HindsightClient {
  readonly #apiUrl: string;
  readonly #apiToken: string;
  readonly #bankId: string;
  readonly #fetch: FetchLike;

  constructor(options: ClientOptions) {
    this.#apiUrl = options.apiUrl.replace(/\/+$/, "");
    this.#apiToken = options.apiToken;
    this.#bankId = options.bankId;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  bankUrl(suffix = ""): string {
    return `${this.#apiUrl}/v1/default/banks/${encodeURIComponent(this.#bankId)}${suffix}`;
  }

  /** Raw memories ranked for the query; no LLM in the loop. */
  async recall(query: string, options: { budget: Budget; maxTokens: number; signal?: AbortSignal }): Promise<string[]> {
    const body = await this.#post("/memories/recall", { query, budget: options.budget, max_tokens: options.maxTokens }, RECALL_TIMEOUT_MS, options.signal, true);
    if (body === null) return [];
    const results = (body as { results?: unknown }).results;
    if (!Array.isArray(results)) throw new HindsightError("Hindsight recall returned an unexpected response.");
    return results
      .map(item => (typeof item === "object" && item !== null && typeof (item as { text?: unknown }).text === "string" ? (item as { text: string }).text.trim() : ""))
      .filter(Boolean);
  }

  /** A synthesized answer over the bank. */
  async reflect(query: string, options: { budget: Budget; signal?: AbortSignal }): Promise<string> {
    const body = await this.#post("/reflect", { query, budget: options.budget }, REFLECT_TIMEOUT_MS, options.signal, false);
    const text = (body as { text?: unknown } | null)?.text;
    if (typeof text !== "string") throw new HindsightError("Hindsight reflect returned an unexpected response.");
    return text.trim();
  }

  /** Enqueue one memory for asynchronous extraction. A repeated document_id replaces the document. */
  async retain(item: RetainItem, options: { signal?: AbortSignal } = {}): Promise<void> {
    await this.#post("/memories", { items: [item], async: true }, RETAIN_TIMEOUT_MS, options.signal, false);
  }

  /** POST JSON; returns parsed JSON, or null for a tolerated 404 (bank not created yet). */
  async #post(suffix: string, payload: unknown, timeoutMs: number, signal: AbortSignal | undefined, tolerate404: boolean): Promise<unknown> {
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
    if (this.#apiToken) headers.Authorization = `Bearer ${this.#apiToken}`;
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const url = this.bankUrl(suffix);
    let response: Response;
    try {
      response = await this.#fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: combined });
    } catch (error) {
      if (signal?.aborted) throw new HindsightError("Hindsight request cancelled.");
      if (timeout.aborted) throw new HindsightError(`Hindsight did not answer within ${Math.round(timeoutMs / 1000)}s.`);
      throw new HindsightError(`Hindsight is unreachable at ${this.#apiUrl}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (response.status === 404 && tolerate404) return null;
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.text()).slice(0, 300); } catch { /* body unavailable */ }
      const hint = response.status === 401 || response.status === 403
        ? (this.#apiToken ? " (the configured API token was rejected)" : " (no API token is configured)")
        : "";
      throw new HindsightError(`Hindsight ${suffix} failed: HTTP ${response.status}${hint}${detail ? ` — ${detail}` : ""}`, response.status);
    }
    try { return await response.json(); }
    catch { throw new HindsightError(`Hindsight ${suffix} returned a non-JSON response.`); }
  }
}

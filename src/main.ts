/** Frontend: the plugin's Settings page. Values are owned and persisted by the backend. */
import type { PluginFrontendContext, PluginSettingsSchema, PluginWidgetHandle } from "learnharness-plugin-api";
import {
  BUDGETS, RECALL_MAX_TOKENS_MAX, RECALL_MAX_TOKENS_MIN, parseSettings,
  validateApiToken, validateApiUrl, validateBankId, validateRecallMaxTokens,
  type SettingKey, type Settings,
} from "./contract.ts";

const BUDGET_OPTIONS = BUDGETS.map(value => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }));

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
  let current: Settings | undefined;
  let registration: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  let disposed = false;
  let resync: Promise<void> = Promise.resolve();
  const subscriptions: (() => void)[] = [];

  const save = async (key: SettingKey, value: unknown) => {
    const accepted = await ctx.call("set-setting", { key, value });
    if (!disposed && !ctx.signal.aborted) apply(accepted);
  };

  const rows = (s: Settings): PluginSettingsSchema["rows"] => [
    {
      key: "apiUrl", type: "text", label: "API URL",
      description: "Base URL of your Hindsight server, e.g. https://hindsight.example.com. Memory stays off until this is set.",
      value: s.apiUrl, validate: validateApiUrl, onChange: value => save("apiUrl", value),
    },
    {
      key: "apiToken", type: "text", label: "API token",
      description: "Optional bearer token. Stored in plain text in this plugin's data folder.",
      value: s.apiToken, validate: validateApiToken, onChange: value => save("apiToken", value),
    },
    {
      key: "bankId", type: "text", label: "Bank id",
      description: "The Hindsight memory bank shared by all your sessions.",
      value: s.bankId, validate: validateBankId, onChange: value => save("bankId", value),
    },
    {
      key: "autoRetain", type: "toggle", label: "Auto-retain sessions",
      description: "After each turn, save the session transcript (learner and tutor text, questions and answers) to memory.",
      value: s.autoRetain, onChange: value => save("autoRetain", value),
    },
    {
      key: "recallBudget", type: "dropdown", label: "Recall budget",
      description: "How hard hindsight_recall searches.", options: BUDGET_OPTIONS,
      value: s.recallBudget, onChange: value => save("recallBudget", value),
    },
    {
      key: "recallMaxTokens", type: "number", label: "Recall max tokens",
      description: "Upper bound on the size of recalled memories returned to the tutor.",
      min: RECALL_MAX_TOKENS_MIN, max: RECALL_MAX_TOKENS_MAX, step: 256,
      value: s.recallMaxTokens, validate: validateRecallMaxTokens, onChange: value => save("recallMaxTokens", value),
    },
    {
      key: "reflectBudget", type: "dropdown", label: "Reflect budget",
      description: "How much reasoning hindsight_reflect spends on a synthesized answer.", options: BUDGET_OPTIONS,
      value: s.reflectBudget, onChange: value => save("reflectBudget", value),
    },
  ];

  function apply(value: unknown): void {
    if (disposed || ctx.signal.aborted) return;
    const next = parseSettings(value);
    if (current && next.revision < current.revision) return;
    current = next;
    if (registration) registration.update({ rows: rows(next) });
    else registration = ctx.registerSettings({ rows: rows(next) });
  }

  function refresh(): Promise<void> {
    const task = resync.catch(() => {}).then(async () => {
      if (!disposed && !ctx.signal.aborted) apply(await ctx.call("get-settings"));
    });
    resync = task;
    return task;
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    subscriptions.splice(0).forEach(unsubscribe => unsubscribe());
    registration?.dispose();
  };
  ctx.cleanup(dispose);
  subscriptions.push(ctx.onNotification(event => {
    if (event.topic === "settings-changed") apply(event.data);
  }));
  subscriptions.push(ctx.onResync(() => {
    void refresh().catch(error => { if (!disposed) console.error("Hindsight memory settings resync failed; keeping the last accepted settings.", error); });
  }));
  try { await refresh(); }
  catch (error) { dispose(); throw error; }
  return dispose;
}

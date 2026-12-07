import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, isConfigured, parseChange, parseSettings, validateApiUrl } from "../src/contract.ts";

test("defaults are valid and unconfigured", () => {
  assert.deepEqual(parseSettings({ ...DEFAULT_SETTINGS }), DEFAULT_SETTINGS);
  assert.equal(isConfigured(DEFAULT_SETTINGS), false);
  assert.equal(DEFAULT_SETTINGS.bankId, "learnharness");
  assert.equal(DEFAULT_SETTINGS.autoRetain, true);
  assert.equal(DEFAULT_SETTINGS.recallBudget, "mid");
  assert.equal(DEFAULT_SETTINGS.recallMaxTokens, 2048);
  assert.equal(DEFAULT_SETTINGS.reflectBudget, "low");
});

test("API URL validation and normalization", () => {
  assert.equal(validateApiUrl(""), undefined);
  assert.equal(validateApiUrl("https://h.example.com"), undefined);
  assert.ok(validateApiUrl("ftp://h.example.com"));
  assert.ok(validateApiUrl("not a url"));
  assert.ok(validateApiUrl("https://h.example.com/?x=1"));
  assert.deepEqual(parseChange({ key: "apiUrl", value: " https://h.example.com/ " }), { key: "apiUrl", value: "https://h.example.com" });
});

test("parseChange rejects invalid values and unknown keys", () => {
  assert.throws(() => parseChange({ key: "bankId", value: "  " }));
  assert.throws(() => parseChange({ key: "recallBudget", value: "max" }));
  assert.throws(() => parseChange({ key: "recallMaxTokens", value: 100 }));
  assert.throws(() => parseChange({ key: "recallMaxTokens", value: 300.5 }));
  assert.throws(() => parseChange({ key: "autoRetain", value: "yes" }));
  assert.throws(() => parseChange({ key: "revision", value: 3 }));
  assert.deepEqual(parseChange({ key: "recallMaxTokens", value: 4096 }), { key: "recallMaxTokens", value: 4096 });
});

test("parseSettings rejects corrupt files", () => {
  assert.throws(() => parseSettings(null));
  assert.throws(() => parseSettings({ ...DEFAULT_SETTINGS, revision: -1 }));
  assert.throws(() => parseSettings({ ...DEFAULT_SETTINGS, apiUrl: "nope" }));
});

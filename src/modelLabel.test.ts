import assert from "node:assert/strict";
import test from "node:test";
import {
  getCustomModelAbbreviation,
  isSingleCharAbbreviation,
  MAX_MODEL_ABBREVIATION_ENTRIES,
  MAX_MODEL_ABBREVIATION_LENGTH,
  modelChipLabel,
  normalizeModelAbbreviations,
  resolveDefaultModelAbbreviation,
  setModelAbbreviationEntry,
} from "./modelLabel";

test("model initials mode shows only the uppercased first character by default", () => {
  assert.equal(modelChipLabel("deepseek-v4.1-flash", false), "deepseek-v4.1-flash");
  assert.equal(modelChipLabel("deepseek-v4.1-flash", true), "D");
  assert.equal(modelChipLabel("hy4-flash", true), "H");
  assert.equal(modelChipLabel("GLM-5.4", true), "G");
  assert.equal(modelChipLabel("glm-5.4", true), "G");
  assert.equal(modelChipLabel("4o-mini", true), "4");
  assert.equal(modelChipLabel("", true), "");
});

test("custom model abbreviations follow provider/model > model > wildcard > initial priority", () => {
  const abbr = {
    "*": "模型: {initial}",
    "GLM-5.4": "G5.4",
    "custom/GLM-5.4": "自建G5",
  };
  assert.equal(modelChipLabel("GLM-5.4", false, abbr, "custom"), "GLM-5.4");
  assert.equal(modelChipLabel("GLM-5.4", true, abbr, "custom"), "自建G5");
  assert.equal(modelChipLabel("GLM-5.4", true, abbr, "builtin:bigmodel-coding-plan"), "G5.4");
  assert.equal(modelChipLabel("glm-5.4", true, abbr), "G5.4");
  assert.equal(modelChipLabel("deepseek-v4.1-flash", true, abbr, "deepseek"), "模型: D");
  assert.equal(resolveDefaultModelAbbreviation("GLM-5.4", abbr), "模型: G");
  assert.equal(resolveDefaultModelAbbreviation("GLM-5.4", {}), "G");
});

test("templates expand {initial}, {abbr}, {model}, and {provider} safely in a single pass", () => {
  assert.equal(modelChipLabel("GLM-5.4", true, { "*": "Model: {initial}" }), "Model: G");
  assert.equal(modelChipLabel("GLM-5.4", true, { "*": "{provider}:{initial}" }, "zhipu"), "zhipu:G");
  assert.equal(modelChipLabel("GLM-5.4", true, { "GLM-5.4": "⚡{model}" }), "⚡GLM-5.4");
  // {abbr} wraps per-model custom abbreviations and falls back to initial for unconfigured models.
  const wrapped = { "*": "model: {abbr}", "GLM-5.4": "G5", "custom/GLM-5.4": "CG5" };
  assert.equal(modelChipLabel("GLM-5.4", true, wrapped), "model: G5");
  assert.equal(modelChipLabel("GLM-5.4", true, wrapped, "custom"), "model: CG5");
  assert.equal(modelChipLabel("deepseek-v4.1-flash", true, wrapped), "model: D");
  assert.equal(resolveDefaultModelAbbreviation("GLM-5.4", wrapped), "model: G");
  // A model ID or custom label containing a placeholder token must not trigger recursive expansion.
  assert.equal(modelChipLabel("{provider}-1", true, { "*": "{model}" }, "secret"), "{provider}-1");
  assert.equal(modelChipLabel("GLM-5.4", true, { "*": "m:{abbr}", "GLM-5.4": "{provider}" }, "secret"), "m:secret");
  // Empty expansion falls back to default initial so the chip is never blank.
  assert.equal(modelChipLabel("GLM-5.4", true, { "*": "{provider}" }), "G");
});

test("normalization strips invalid entries, control chars, prototype keys, and enforces limits", () => {
  const raw: Record<string, unknown> = {
    "  GLM-5.4  ": "  G5\n4\t ",
    "glm-5.4": "G54-latest",
    "": "ignored",
    "bad-val": "   \r\n  ",
    "non-string": 42,
    "long": "A".repeat(MAX_MODEL_ABBREVIATION_LENGTH + 10),
    "emoji": "🚀".repeat(MAX_MODEL_ABBREVIATION_LENGTH + 2),
  };
  Object.defineProperty(raw, "__proto__", { value: "polluted", enumerable: true });
  const normalized = normalizeModelAbbreviations(raw);
  assert.deepEqual(normalized, {
    "glm-5.4": "G54-latest",
    "long": "A".repeat(MAX_MODEL_ABBREVIATION_LENGTH),
    "emoji": "🚀".repeat(MAX_MODEL_ABBREVIATION_LENGTH),
  });
  assert.equal(Object.prototype.hasOwnProperty.call(normalized, "__proto__"), false);

  const huge: Record<string, string> = {};
  for (let i = 0; i < MAX_MODEL_ABBREVIATION_ENTRIES + 25; i++) huge[`m${i}`] = `M${i}`;
  assert.equal(Object.keys(normalizeModelAbbreviations(huge)).length, MAX_MODEL_ABBREVIATION_ENTRIES);
});

test("getCustomModelAbbreviation and setModelAbbreviationEntry update and delete case-insensitively", () => {
  const initial = { "*": "模型: {initial}", "builtin/GLM-5.4": "G5", "deepseek-v4": "DS" };
  assert.deepEqual(getCustomModelAbbreviation(initial, "GLM-5.4", "builtin"), { key: "builtin/GLM-5.4", value: "G5" });
  assert.equal(getCustomModelAbbreviation(initial, "hy4-flash", "builtin"), undefined);

  const updated = setModelAbbreviationEntry(initial, "DEEPSEEK-V4", "DS4");
  assert.deepEqual(updated, { "*": "模型: {initial}", "builtin/GLM-5.4": "G5", "DEEPSEEK-V4": "DS4" });

  const cleared = setModelAbbreviationEntry(updated, "builtin/GLM-5.4", "   ");
  assert.deepEqual(cleared, { "*": "模型: {initial}", "DEEPSEEK-V4": "DS4" });

  assert.equal(isSingleCharAbbreviation("G"), true);
  assert.equal(isSingleCharAbbreviation("智"), true);
  assert.equal(isSingleCharAbbreviation("🚀"), true);
  assert.equal(isSingleCharAbbreviation("G5"), false);
  assert.equal(isSingleCharAbbreviation("模型: G"), false);
});

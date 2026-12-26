import assert from "node:assert/strict";
import test from "node:test";
import { modelChipLabel } from "./modelLabel";
import { translate } from "./i18n";

test("model initials mode shows only the uppercased first character", () => {
  assert.equal(modelChipLabel("deepseek-v4.1-flash", false), "deepseek-v4.1-flash");
  assert.equal(modelChipLabel("deepseek-v4.1-flash", true), "D");
  assert.equal(modelChipLabel("hy4-flash", true), "H");
  assert.equal(modelChipLabel("GLM-5.4", true), "G");
  assert.equal(modelChipLabel("glm-5.4", true), "G");
  assert.equal(modelChipLabel("4o-mini", true), "4");
  assert.equal(modelChipLabel("", true), "");
});

test("initials-only labels are prefixed with the localized model label", () => {
  const label = modelChipLabel("deepseek-v4.1-flash", true);
  assert.equal(translate("模型：{0}", "zh-CN", { 0: label }), "模型：D");
  assert.equal(translate("模型：{0}", "zh-TW", { 0: label }), "模型：D");
  assert.equal(translate("模型：{0}", "en", { 0: label }), "Model: D");
});

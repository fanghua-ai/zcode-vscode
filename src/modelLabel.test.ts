import assert from "node:assert/strict";
import test from "node:test";
import { modelChipLabel } from "./modelLabel";

test("model initials mode shows only the uppercased first character", () => {
  assert.equal(modelChipLabel("deepseek-v4.1-flash", false), "deepseek-v4.1-flash");
  assert.equal(modelChipLabel("deepseek-v4.1-flash", true), "D");
  assert.equal(modelChipLabel("hy4-flash", true), "H");
  assert.equal(modelChipLabel("GLM-5.4", true), "G");
  assert.equal(modelChipLabel("glm-5.4", true), "G");
  assert.equal(modelChipLabel("4o-mini", true), "4");
  assert.equal(modelChipLabel("", true), "");
});

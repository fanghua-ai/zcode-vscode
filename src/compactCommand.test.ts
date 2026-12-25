import assert from "node:assert/strict";
import test from "node:test";
import { parseCompactCommand } from "./compactCommand";

test("compact commands carry optional instructions and accept the compress alias", () => {
  assert.deepEqual(parseCompactCommand("/compact"), { displayText: "/compact" });
  assert.deepEqual(parseCompactCommand("  /COMPACT  summarize decisions\nkeep file paths  "), {
    instructions: "summarize decisions\nkeep file paths",
    displayText: "/COMPACT  summarize decisions\nkeep file paths",
  });
  assert.deepEqual(parseCompactCommand("/compress keep open tasks"), {
    instructions: "keep open tasks",
    displayText: "/compress keep open tasks",
  });
  assert.equal(parseCompactCommand("/compactness"), null);
  assert.equal(parseCompactCommand("/compact-extra"), null);
  assert.equal(parseCompactCommand("please /compact this"), null);
  assert.equal(parseCompactCommand("[/compact](file)"), null);
});

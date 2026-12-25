import assert from "node:assert/strict";
import test from "node:test";
import { planFileRewind } from "./fileRewind";

test("single-file rewind restores modified files and rejects external edits", () => {
  const patches = [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ["-b", "+B"] }];
  assert.deepEqual(planFileRewind("restore", "a\nB\nc", patches), { action: "write", content: "a\nb\nc" });
  assert.deepEqual(planFileRewind("restore", "a\r\nB\r\nc\r\n", patches), { action: "write", content: "a\r\nb\r\nc\r\n" });
  assert.deepEqual(planFileRewind("restore", "a\nother\nc", patches), { action: "error", reason: "stale" });
});

test("single-file rewind deletes files created by the turn", () => {
  assert.deepEqual(planFileRewind("delete", "hello\n", []), { action: "delete" });
  assert.deepEqual(planFileRewind("delete", null, []), { action: "error", reason: "missing" });
});

test("single-file rewind rebuilds a deleted file only from a complete deletion", () => {
  const deleted = [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, lines: ["-a", "-b"] }];
  assert.deepEqual(planFileRewind("restore", null, deleted), { action: "write", content: "a\nb\n" });
  assert.deepEqual(planFileRewind("restore", null, [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 1, lines: ["-a", "-b", "+c"] }]), { action: "error", reason: "missing" });
  assert.deepEqual(planFileRewind("restore", null, [{ oldStart: 2, oldLines: 1, newStart: 0, newLines: 0, lines: ["-b"] }]), { action: "error", reason: "missing" });
});

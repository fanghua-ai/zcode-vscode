import test from "node:test";
import assert from "node:assert/strict";
import { parseFileChange } from "./toolFiles";

const display = {
  kind: "file_diff", filePath: "src/example.ts", additions: 8, deletions: 2, truncated: true,
  structuredPatch: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ["-old", "+new"] }],
};

test("desktop file stats take precedence over input snippets and work without input", () => {
  const change = parseFileChange("Edit", { file_path: "example.ts", old_string: "old", new_string: "new" },
    { text: "Success", display });
  assert.deepEqual(change, { path: "src/example.ts", before: "old", after: "new", kind: "edit", added: 8, removed: 2,
    diffPreview: "@@ -3,1 +3,1 @@\n-old\n+new", diffTruncated: true });
  assert.equal(parseFileChange("ApplyPatch", undefined, { display })?.added, 8);
  assert.equal(parseFileChange("Write", undefined, undefined, { display })?.kind, "write");
});

test("legacy edits retain snippet counts and other tool displays stay independent", () => {
  const input = { file_path: "example.ts", old_string: "old\n", new_string: "one\ntwo\n" };
  assert.equal(parseFileChange("Edit", input, { display: { ...display, additions: -1 } })?.added, 2);
  assert.equal(parseFileChange("Read", { file_path: "example.ts" })?.added, undefined);
  assert.equal(parseFileChange("mcp__github__create_issue", { path: "reference.txt", content: "description" }), null);
  assert.equal(parseFileChange("Bash", { command: "git diff" }, { display: { kind: "bash_output" } }), null);
});

test("local hunk and line caps mark file_diff previews as truncated", () => {
  const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["+x"] };
  const manyHunks = parseFileChange("Edit", undefined, {
    display: { kind: "file_diff", filePath: "a.ts", additions: 9, deletions: 0, structuredPatch: Array(9).fill(hunk) },
  });
  assert.equal(manyHunks?.diffTruncated, true);
  const longHunk = parseFileChange("Edit", undefined, {
    display: { kind: "file_diff", filePath: "b.ts", additions: 161, deletions: 0, structuredPatch: [{ ...hunk, lines: Array(161).fill("+x") }] },
  });
  assert.equal(longHunk?.diffTruncated, true);
});

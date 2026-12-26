import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { existingWorkspaceFile, existingWorkspaceTarget, previewFilesForReply } from "./filePreview";

test("generated Markdown gets a card only when this turn changed the existing workspace file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-preview-"));
  try {
    const root = path.join(dir, "workspace");
    fs.mkdirSync(root);
    const generated = path.join(root, "test-hello.md");
    const older = path.join(root, "older.md");
    const outside = path.join(dir, "outside.md");
    for (const file of [generated, older, outside]) fs.writeFileSync(file, "test");
    const candidates = [older, generated, generated, outside];
    assert.deepEqual(previewFilesForReply(root, candidates, ["test-hello.md"], "active"), [
      { path: "test-hello.md", name: "test-hello.md", kind: "markdown", extension: "MD" },
    ]);
    assert.deepEqual(previewFilesForReply(root, candidates, ["test-hello.md"], "reverted"), []);
    assert.deepEqual(previewFilesForReply(root, candidates, [], "active"), []);
    assert.equal(existingWorkspaceFile(root, "../outside.md"), null);
    let linked = false;
    try { fs.symlinkSync(outside, path.join(root, "linked.md")); linked = true; }
    catch (e) { if (process.platform !== "win32") throw e; }
    if (linked) assert.equal(existingWorkspaceFile(root, "linked.md"), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("PDF and Office files can be previewed without a file-change summary", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-preview-docs-"));
  try {
    fs.writeFileSync(path.join(root, "report.pdf"), "pdf");
    fs.writeFileSync(path.join(root, "sheet.xlsx"), "xlsx");
    assert.deepEqual(previewFilesForReply(root, ["report.pdf", "sheet.xlsx", "missing.docx"], [], undefined)
      .map(card => [card.name, card.kind]), [["sheet.xlsx", "spreadsheet"], ["report.pdf", "pdf"]]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("workspace preview paths use the shared boundary rules", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-preview-bounds-"));
  try {
    fs.mkdirSync(path.join(root, "docs"));
    fs.writeFileSync(path.join(root, "docs", "plan.md"), "plan");
    assert.equal(existingWorkspaceFile(root, "docs/plan.md")?.relative, path.join("docs", "plan.md"));
    assert.equal(existingWorkspaceFile(root, path.join(root, "docs", "plan.md"))?.relative, path.join("docs", "plan.md"));
    for (const bad of ["", "a\0b", "docs", "missing.md", "file:///etc/passwd", "https://x/y.md", "//server/share/a.md", "\\\\server\\share\\a.md"]) {
      assert.equal(existingWorkspaceFile(root, bad), null, bad);
    }
    assert.equal(existingWorkspaceFile("", "docs/plan.md"), null);
    // Windows UNC paths outside the workspace are refused on strings alone (the host does not exist).
    assert.equal(existingWorkspaceFile("C:\\work", "\\\\attacker\\share\\a.md", "win32"), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("multi-root workspaces resolve secondary roots and in-workspace directories", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-preview-multiroot-"));
  try {
    const rootA = path.join(dir, "root-a");
    const rootB = path.join(dir, "root-b");
    fs.mkdirSync(path.join(rootA, "docs"), { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    const fileB = path.join(rootB, "guide.md");
    fs.writeFileSync(fileB, "guide");
    const targetFile = existingWorkspaceTarget([rootA, rootB], fileB);
    assert.equal(targetFile?.isDirectory, false);
    assert.equal(targetFile?.relative, "guide.md");
    const targetDir = existingWorkspaceTarget([rootA, rootB], path.join(rootA, "docs"));
    assert.equal(targetDir?.isDirectory, true);
    assert.equal(targetDir?.relative, "docs");
    assert.deepEqual(
      previewFilesForReply([rootA, rootB], [fileB, fileB], [fileB], "active").map(c => c.path),
      ["guide.md"]
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

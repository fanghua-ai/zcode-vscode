import { reverseApplyGitText, restoreDeletedGitText, type StructuredPatch } from "./conversation";

export type FileRewindPlan =
  | { action: "write"; content: string }
  | { action: "delete" }
  | { action: "error"; reason: "stale" | "missing" };

/**
 * Decide whether a file recorded by the turn was newly created, for runtimes
 * or preview responses that did not supply an explicit rewind action. A new
 * empty file has no hunks, so the all-additions test alone would miss it.
 */
export function inferCreatedFileRewind(
  file: { additions: number; deletions: number; patches: readonly StructuredPatch[] },
  current: string | null,
): boolean {
  if (current === null) return false;
  if (!file.patches.length) return current === "" && file.additions === 0 && file.deletions === 0;
  return file.patches.every(hunk => hunk.oldStart === 0 && hunk.oldLines === 0);
}

/**
 * Plan a single-file rewind from the current disk text and the turn's patches.
 * `delete` is chosen by the backend checkpoint preview for files the turn created.
 */
export function planFileRewind(
  action: "restore" | "delete",
  current: string | null,
  patches: readonly StructuredPatch[],
): FileRewindPlan {
  if (action === "delete") {
    if (current === null) return { action: "error", reason: "missing" };
    if (patches.length) {
      const before = reverseApplyGitText(current, patches);
      if (before !== "") return { action: "error", reason: "stale" };
    }
    return { action: "delete" };
  }
  if (current !== null) {
    const before = reverseApplyGitText(current, patches);
    return before === null ? { action: "error", reason: "stale" } : { action: "write", content: before };
  }
  // A file removed by the turn can only be rebuilt when its patches cover the whole deletion.
  const before = restoreDeletedGitText(patches);
  return before === null ? { action: "error", reason: "missing" } : { action: "write", content: before };
}

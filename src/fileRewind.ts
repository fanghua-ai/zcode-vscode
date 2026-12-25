import { reverseApplyGitText, restoreDeletedGitText, type StructuredPatch } from "./conversation";

export type FileRewindPlan =
  | { action: "write"; content: string }
  | { action: "delete" }
  | { action: "error"; reason: "stale" | "missing" };

/**
 * Plan a single-file rewind from the current disk text and the turn's patches.
 * `delete` is chosen by the backend checkpoint preview for files the turn created.
 */
export function planFileRewind(
  action: "restore" | "delete",
  current: string | null,
  patches: readonly StructuredPatch[],
): FileRewindPlan {
  if (action === "delete") return current === null ? { action: "error", reason: "missing" } : { action: "delete" };
  if (current !== null) {
    const before = reverseApplyGitText(current, patches);
    return before === null ? { action: "error", reason: "stale" } : { action: "write", content: before };
  }
  // A file removed by the turn can only be rebuilt when its patches cover the whole deletion.
  const before = restoreDeletedGitText(patches);
  return before === null ? { action: "error", reason: "missing" } : { action: "write", content: before };
}

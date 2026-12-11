export interface FileChange {
  path: string;
  before?: string;
  after?: string;
  added?: number;
  removed?: number;
  diffPreview?: string;
  diffTruncated?: boolean;
  kind: "edit" | "write" | "read";
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return v as Record<string, unknown>;
  }
  if (typeof v === "string") {
    const t = v.trim();
    if (!t.startsWith("{") && !t.startsWith("[")) return null;
    try {
      const parsed = JSON.parse(t) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function readString(rec: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === "string") return v;
  }
  return undefined;
}

function countLines(text: string): number {
  if (!text) return 0;
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  if (text.charCodeAt(text.length - 1) === 10) n--;
  return n;
}

function extractBeforeAfter(raw: unknown): { before: string; after: string } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const before = readString(rec, ["old_string", "oldString", "oldText", "before"]);
  const after = readString(rec, ["new_string", "newString", "newText", "after", "content"]);
  if (before !== undefined && after !== undefined) return { before, after };
  const meta = asRecord(rec.metadata);
  const filediff = meta ? asRecord(meta.filediff) : null;
  if (filediff) {
    const b = readString(filediff, ["old_string", "oldString", "oldText", "before"]);
    const a = readString(filediff, ["new_string", "newString", "newText", "after", "content"]);
    if (b !== undefined && a !== undefined) return { before: b, after: a };
  }
  return null;
}

/** Desktop publishes exact stats and a bounded patch preview on tool output. */
function readFileDiff(...sources: unknown[]): Pick<FileChange, "path" | "added" | "removed" | "diffPreview" | "diffTruncated"> | undefined {
  for (const source of sources) {
    const envelope = asRecord(source);
    const display = asRecord(envelope?.display) ?? envelope;
    if (display?.kind !== "file_diff") continue;
    const { filePath, additions, deletions, structuredPatch } = display;
    if (typeof filePath !== "string" || !filePath.trim() ||
        typeof additions !== "number" || !Number.isSafeInteger(additions) || additions < 0 ||
        typeof deletions !== "number" || !Number.isSafeInteger(deletions) || deletions < 0) continue;
    let locallyTruncated = false;
    const hunks = Array.isArray(structuredPatch) ? structuredPatch : [];
    if (hunks.length > 8) locallyTruncated = true;
    const preview = hunks.slice(0, 8).flatMap(raw => {
      const hunk = asRecord(raw);
      if (!hunk || !Array.isArray(hunk.lines) || ![hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines]
        .every(value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0)) return [];
      if (hunk.lines.length > 160) locallyTruncated = true;
      const lines = hunk.lines.slice(0, 160).filter((line): line is string => typeof line === "string");
      return lines.length ? [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...lines] : [];
    }).join("\n");
    return { path: filePath, added: additions, removed: deletions, diffPreview: preview.slice(0, 64 * 1024),
      diffTruncated: display.truncated === true || locallyTruncated || preview.length > 64 * 1024 };
  }
  return undefined;
}

export function parseFileChange(
  toolName: string,
  input?: unknown,
  output?: unknown,
  display?: unknown
): FileChange | null {
  const rec = asRecord(input);
  const inputPath = rec
    ? readString(rec, ["path", "file_path", "filePath", "file", "target"])
    : undefined;
  const result = asRecord(output);
  const native = readFileDiff(result, display, result?.metadata);
  const path = native?.path ?? inputPath;
  // Older servers lack file_diff. Only infer changes for known file tools.
  const name = toolName.split(/__|[.:]/).at(-1)?.replace(/[_-]/g, "").toLowerCase() ?? "";
  const isWrite = /^(?:write|writefile|createfile)$/.test(name);
  const isEdit = !!native || /^(?:edit|editfile|patch|patchfile|replace|replacefile|applypatch|multiedit)$/.test(name);
  const isRead = /^(?:read|readfile)$/.test(name);
  if (!path || (!isEdit && !isWrite && !isRead)) return null;

  const snippet = extractBeforeAfter(input) ?? extractBeforeAfter(output);
  let before = snippet?.before;
  let after = snippet?.after;
  if (isWrite && rec) {
    after =
      after ??
      readString(rec, ["contents", "content", "text"]);
    if (after !== undefined && before === undefined) before = "";
  }
  const kind: FileChange["kind"] = isWrite ? "write" : isEdit ? "edit" : "read";
  const added = after !== undefined ? countLines(after) : undefined;
  const removed = before !== undefined ? countLines(before) : undefined;
  return {
    path,
    before,
    after,
    added: isEdit || isWrite ? added : undefined,
    removed: isEdit || isWrite ? removed : undefined,
    ...native,
    kind,
  };
}

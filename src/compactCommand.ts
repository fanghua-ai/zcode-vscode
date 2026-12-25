/** A `/compact` or `/compress` line the app-server runs as manual compaction, not as a prompt. */
export interface CompactCommand {
  instructions?: string;
  displayText: string;
}

const COMPACT_LINE = /^\/(?:compact|compress)(?:\s+([\s\S]*))?$/i;

/**
 * Desktop runs `/compact [instructions]` through the manual compaction path.
 * A resolved `sendText` command is not parsed for compaction by the app-server,
 * so the extension must dispatch it explicitly through `session/compact`.
 */
export function parseCompactCommand(text: string): CompactCommand | null {
  const trimmed = text.trim();
  const match = COMPACT_LINE.exec(trimmed);
  if (!match) return null;
  const instructions = (match[1] ?? "").trim();
  return { ...(instructions ? { instructions } : {}), displayText: trimmed };
}

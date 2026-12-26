import * as fs from "fs";
import * as path from "path";
import { isInsideRoot, realpathAllowMissing, resolveFileTarget } from "./workspaceFiles";
import { workspacePathKey } from "./workspacePath";

export type PreviewFile = { path: string; name: string; kind: string; extension: string };

const previewExtensions: Record<string, string> = {
  md: "markdown", html: "html", htm: "html", docx: "document", xlsx: "spreadsheet",
  pptx: "presentation", pdf: "pdf", mp4: "video", mov: "video", webm: "video",
  m4v: "video", mp3: "audio", wav: "audio", m4a: "audio", ogg: "audio",
  opus: "audio", flac: "audio", weba: "audio",
};

function normalizeRoots(root: string | readonly string[]): string[] {
  return (typeof root === "string" ? [root] : root).filter(Boolean);
}

/**
 * Resolve model-provided paths only inside the active workspace, after symlinks. The boundary rules are the
 * shared ones in workspaceFiles.ts (plain paths only, UNC and link-to-share checks on Windows); unlike the
 * open-file commands there is no "open anyway" prompt, so anything outside the workspace is simply null.
 */
export function existingWorkspaceTarget(
  root: string | readonly string[],
  filePath: string,
  platform: NodeJS.Platform = process.platform
): { absolute: string; relative: string; isDirectory: boolean } | null {
  const roots = normalizeRoots(root);
  if (!roots.length) return null;
  const target = resolveFileTarget(roots, filePath, platform);
  if (!target?.insideWorkspace) return null;
  try {
    const stat = fs.statSync(target.absolute);
    if (!stat.isFile() && !stat.isDirectory()) return null;
    const matchedRoot = roots.find(entry => isInsideRoot(realpathAllowMissing(entry), target.absolute)) ?? roots[0];
    const relative = path.relative(realpathAllowMissing(matchedRoot), target.absolute);
    if (stat.isFile() && !relative) return null;
    return { absolute: target.absolute, relative: relative || ".", isDirectory: stat.isDirectory() };
  } catch { return null; }
}

export function existingWorkspaceFile(
  root: string | readonly string[],
  filePath: string,
  platform: NodeJS.Platform = process.platform
): { absolute: string; relative: string } | null {
  const target = existingWorkspaceTarget(root, filePath, platform);
  if (!target || target.isDirectory) return null;
  return { absolute: target.absolute, relative: target.relative };
}

export function previewFileKind(filePath: string): { kind: string; extension: string } | null {
  const extension = path.extname(filePath).slice(1).toLowerCase();
  const kind = previewExtensions[extension];
  return kind ? { kind, extension: extension.toUpperCase() } : null;
}

/** Desktop's card rule: source-like Markdown/HTML must be active changes in this turn. */
export function previewFilesForReply(
  root: string | readonly string[],
  candidates: readonly string[],
  changedPaths: readonly string[],
  fileChangesState?: string,
  platform: NodeJS.Platform = process.platform,
): PreviewFile[] {
  const changed = new Set(
    changedPaths
      .map(file => existingWorkspaceFile(root, file, platform)?.absolute)
      .filter((abs): abs is string => !!abs)
      .map(abs => workspacePathKey(abs, platform))
  );
  const seen = new Set<string>();
  const cards: PreviewFile[] = [];
  for (const candidate of candidates.slice(0, 15).reverse()) {
    const kind = previewFileKind(candidate);
    if (!kind) continue;
    const resolved = existingWorkspaceFile(root, candidate, platform);
    if (!resolved) continue;
    const key = workspacePathKey(resolved.absolute, platform);
    if (seen.has(key)) continue;
    if ((kind.kind === "markdown" || kind.kind === "html") &&
        (fileChangesState === "reverted" || !changed.has(key))) continue;
    seen.add(key);
    cards.push({ path: resolved.relative, name: path.basename(resolved.absolute), ...kind });
    if (cards.length === 10) break;
  }
  return cards;
}

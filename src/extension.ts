import { allowedDesktopPlugins, DESKTOP_PLUGIN_CHOICES } from "./desktopPluginChoices";
import { rankWorkspaceFiles, workspaceDirectories, workspaceSearchPatterns } from "./fileSearch";
import { existingWorkspaceFile, existingWorkspaceTarget, previewFileKind, previewFilesForReply } from "./filePreview";
import { isPlainFilePath, linksAvoidForeignShares, resolveFileTarget } from "./workspaceFiles";
import { prepareFileContext } from "./fileContext";
import { decodeImage, imageMime } from "./imageAttachments";
import { readImageAttachments, IMAGE_MAX_BYTES, type ImageAttachment } from "./attachmentTypes";
import { createHash, randomUUID } from "crypto";
import { resolveDesktopVersion, redactHome, redactDiagnosticText, issueCategory, recentDiagnosticEvents, recordDiagnosticEvent, type IssueCategory } from "./diagnostics";
import { errorGuidance, COMMUNITY_URL, type RecoveryAction, type RecoveryStage } from "./errorGuidance";
import { hostT as t, userFacingError } from "./hostI18n";
import { resolveUiLanguage, LANGUAGE_SETTINGS, type LanguageSetting } from "./i18n";
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ZCodeClient, ZCodeEvent, SessionSummary, SendStatusUnknownError, isModelRegistryRejection, type AvailableModel } from "./zcodeClient";
import { FileChange } from "./toolFiles";
import {
  ContextChip,
  SessionReference,
  buildPrompt,
} from "./promptContext";
import { getNonce, getWebviewHtml, type ComposerChrome } from "./webviewHtml";
import {
  PickerModel,
  ResolvedRuntime,
  createStartupPlanChecks,
  desktopFamilyFingerprint,
  resolveBinaryPath,
  localLoginCanOverlapSpawn,
  readPickerResolution,
  registeredStartPlanProvider,
  isAccountPlanProvider,
  isSessionModelAvailable,
  resolveRuntime,
  resolveRuntimeForSession,
  runtimeEnv,
  syncCliConfig,
  type ResolveResult,
} from "./desktop";
import { disposeLog, getLog, logDebug, logError, logInfo, logWarn, readRedactedLog } from "./log";
import { MAX_MESSAGE_TEXT, parseWebviewMessage } from "./webviewMessages";
import { TurnSpeedReader, type TurnSpeedMap, type TurnSpeedResult, type TurnSpeedStats } from "./turnSpeed";
import { desktopPluginForSkill, withDesktopPluginSkillPrompts } from "./desktopPluginSkillPrompts";
import {
  MATH_FONT_VERSION, MATH_FONTS_SHA256, formulaFontMode, installMathFontPack,
  loadMathFontPack, mathFontDataHref, mathFontFaceCss, mathFontPackReady,
} from "./mathFonts";
import { StartupTiming } from "./startupTiming";
import { defenderExclusionCommand, isSlowWindowsStartup, pluginScanFolders } from "./startupSlowness";
import { SendTiming } from "./sendTiming";
import { locateAppServer } from "./serverPath";
import { materializeGitDiff, type FileRewindPreview, type StructuredPatch } from "./conversation";
import { inferCreatedFileRewind, planFileRewind } from "./fileRewind";
import { DiffDocuments } from "./diffDocuments";
import { sameWorkspacePath, preferredWorkspacePath } from "./workspacePath";
import { normalizeNewSessionDefaults, type NewSessionDefaults, type SessionModelChoice } from "./newSessionDefaults";
import {
  normalizeModelAbbreviations,
  sanitizeModelAbbreviationKey,
  setModelAbbreviationEntry,
  type ModelAbbreviations,
} from "./modelLabel";
import { bootstrapV2Dir, desktopLoginCredentialIssue, readConfiguredProviderApiKey, readStartPlanAuth, readV2Config, readV2Settings, setDesktopCredentialBinary, v2Dir } from "./credentials";
import { BUILTIN_QUOTA_ADAPTERS, buildQuotaAdapterRegistry, fetchQuotaAdapter, quotaSecretStorageKey, type QuotaAdapterConfig } from "./quotaAdapters";
import {
  loadTaskFlags,
  loadSessionArchiveTimes,
  loadOverriddenTitles,
  persistCliSession,
  setSessionDisplayTitle,
  SessionSyncError,
  setTaskArchived,
  setTaskDeleted,
  setTaskPinned,
  upsertDesktopTask,
  indexListedDesktopTasks,
  type DesktopTask,
  listSessionQuestions,
  nativeSqliteAvailable,
  disposeSqliteSnapshots,
  cleanupOrphanedSqliteSnapshots,
  type SessionQuestion,
} from "./taskIndex";

const LAST_SESSION_KEY = "zcode.lastSessionId";
const LAST_BINARY_KEY = "zcode.lastBinaryPath";
const SESSION_MODELS_KEY = "zcode.sessionModels";
const NEW_SESSION_DEFAULTS_KEY = "newSessionDefaults";
const PLAN_RECOVERY_MODEL_KEY = "zcode.planRecoveryModel";
const REVERTED_TURN_FILES_KEY = "zcode.revertedTurnFiles";
const DEFENDER_NOTICE_KEY = "zcode.defenderNoticeDismissed";
const START_PLAN_PROVIDER = /^(?:account|builtin):(?:bigmodel|zai)-start-plan$/;

function startPlanId(providerId: string): string | undefined {
  return START_PLAN_PROVIDER.test(providerId) ? providerId.slice(providerId.indexOf(":") + 1) : undefined;
}

function samePickerModel(left: SessionModelChoice, right: SessionModelChoice): boolean {
  const plan = startPlanId(left.providerId);
  return plan
    ? plan === startPlanId(right.providerId) && left.modelId.toLowerCase() === right.modelId.toLowerCase()
    : left.providerId === right.providerId && left.modelId === right.modelId;
}

/** Keep adapters scoped to the current VS Code profile's user settings. */
export function configuredQuotaAdapters(config = vscode.workspace.getConfiguration("zcode")): QuotaAdapterConfig[] {
  const inspected = config.inspect<unknown>("quotaAdapters");
  const raw = inspected?.globalValue !== undefined ? inspected.globalValue : inspected?.defaultValue ?? [];
  return buildQuotaAdapterRegistry(raw);
}

type WorkspacePathResolution = { path: string; blocked?: never } | { path?: never; blocked: true };
type WorkspacePathSettings = { globalValue?: unknown; workspaceValue?: unknown; workspaceFolderValue?: unknown };

/** Project settings select a directory inside the folders the user opened. */
export function resolveStartupWorkspacePath(
  config: { inspect(section: string): WorkspacePathSettings | undefined },
  folders: readonly { uri: { fsPath: string } }[] | undefined,
  trusted: boolean,
): WorkspacePathResolution {
  const roots = folders?.map(folder => folder.uri.fsPath).filter(Boolean) ?? [];
  const settings = config.inspect("workspacePath");
  const settingPath = (value: unknown) => typeof value === "string" ? value.trim() : undefined;
  const userPath = settingPath(settings?.globalValue) ?? "";
  const projectPath = settingPath(settings?.workspaceFolderValue) ?? settingPath(settings?.workspaceValue);
  if (projectPath === undefined) return { path: userPath || roots[0] || "" };
  if (!projectPath) return { path: roots[0] || "" };

  if (!trusted || !isPlainFilePath(projectPath) || (!roots.length && !path.isAbsolute(projectPath))) return { blocked: true };
  const candidate = path.resolve(roots[0] ?? "", projectPath);
  // Matching User Settings are explicit consent, including to an external directory.
  if (path.isAbsolute(userPath) && sameWorkspacePath(candidate, path.resolve(userPath))) return { path: userPath };
  try {
    const target = resolveFileTarget(roots, candidate);
    if (target?.insideWorkspace && fs.statSync(target.absolute).isDirectory()) {
      // An explicitly opened root can itself be a link. Keep its spelling for existing session keys.
      const openedRoot = roots.find(root => sameWorkspacePath(candidate, path.resolve(root)));
      return { path: openedRoot ?? target.absolute };
    }
  } catch { /* Unreadable or missing paths require a user choice. */ }
  return { blocked: true };
}

export async function fetchConfiguredProviderQuota(context: vscode.ExtensionContext, providerId: string) {
  const adapter = configuredQuotaAdapters().find(item => item.providerId === providerId);
  if (!adapter) return null;
  const picker = await readPickerResolution();
  if (!quotaProviderIsSelectable(providerId, picker)) return null;
  if (adapter.apiKeySource === "zcode") {
    const credential = await readConfiguredProviderApiKey(adapter.providerId, adapter.providerTemplateId);
    const builtin = BUILTIN_QUOTA_ADAPTERS.find(item => item.id === adapter.id && item.providerId === adapter.providerId);
    // Only packaged presets can supply a fixed host for legacy credentials without a base URL.
    const baseURL = credential?.baseURL ?? builtin?.providerBaseURL;
    if (!credential || !baseURL) return null;
    return fetchQuotaAdapter(adapter, credential.apiKey, baseURL);
  }
  const secret = adapter.auth === "none" ? undefined : await context.secrets.get(quotaSecretStorageKey(adapter.id));
  return fetchQuotaAdapter(adapter, secret);
}

export function quotaProviderIsSelectable(
  providerId: string,
  resolution: Awaited<ReturnType<typeof readPickerResolution>>
): boolean {
  if (!resolution.providerInventoryAuthoritative || providerId.startsWith("account:") || providerId.startsWith("builtin:")) return true;
  return resolution.managedProviderIds.includes(providerId) && resolution.picker.some(model =>
    model.providerId === providerId && model.hasKey && !model.disabledReason
  );
}

export function mergeAvailablePickerModels(
  configured: readonly PickerModel[],
  available: readonly AvailableModel[],
  disabledModelKeys: ReadonlySet<string> = new Set(),
  managedProviderIds: ReadonlySet<string> = new Set(),
  providerInventoryAuthoritative = false
): PickerModel[] {
  // Start Plan login can expose a builtin alias while the live registry
  // requires the account provider ID for switching.
  const liveStartPlanAliases = new Set(available.flatMap(({ providerId, modelId }) =>
    /^account:(?:bigmodel|zai)-start-plan$/.test(providerId) && modelId?.trim()
      ? [`builtin:${providerId.slice("account:".length)}\0${modelId.toLowerCase()}`]
      : []
  ));
  const isStartPlanAlias = (model: { providerId: string; modelId: string }) =>
    liveStartPlanAliases.has(`${model.providerId}\0${model.modelId.toLowerCase()}`);
  const merged = configured
    .filter(model => !isStartPlanAlias(model) && !disabledModelKeys.has(`${model.providerId}\0${model.modelId}`))
    .map(model => ({ ...model }));
  const indexes = new Map(merged.map((model, index) => [`${model.providerId}\0${model.modelId}`, index]));
  for (const model of available) {
    if (!model.providerId?.trim() || !model.modelId?.trim()) continue;
    if (isStartPlanAlias(model)) continue;
    const isAccountOrBuiltin = model.providerId.startsWith("account:") || model.providerId.startsWith("builtin:");
    if (providerInventoryAuthoritative && !isAccountOrBuiltin && !managedProviderIds.has(model.providerId)) continue;
    const key = `${model.providerId}\0${model.modelId}`;
    if (disabledModelKeys.has(key)) continue;
    if (managedProviderIds.has(model.providerId) && !indexes.has(key)) continue;
    const index = indexes.get(key);
    if (index !== undefined) {
      const existing = merged[index];
      merged[index] = {
        ...existing,
        providerName: model.providerLabel?.trim() || existing.providerName,
        label: model.label?.trim() || existing.label,
        hasKey: true,
        ...(model.disabledReason ? { disabledReason: model.disabledReason } : { disabledReason: undefined }),
      };
      continue;
    }
    indexes.set(key, merged.length);
    merged.push({
      providerId: model.providerId,
      providerName: model.providerLabel?.trim() || model.providerId,
      kind: "unknown",
      modelId: model.modelId,
      label: model.label?.trim() || model.modelId,
      // A model advertised as available by the active app-server is selectable
      // even when it is absent from config.json (for example, a desktop shortcut).
      hasKey: true,
      ...(model.disabledReason ? { disabledReason: model.disabledReason } : {}),
    });
  }
  return merged;
}

function localAttachmentUris(values: readonly string[]): vscode.Uri[] {
  const uris: vscode.Uri[] = [];
  for (const value of values.slice(0, 20)) {
    try {
      const uri = vscode.Uri.parse(value, true);
      if (uri.scheme === "file" && !uri.authority && !uri.query && !uri.fragment) uris.push(uri);
    } catch { /* Ignore malformed drag data. */ }
  }
  return uris;
}

export function activate(context: vscode.ExtensionContext) {
  getLog();
  context.subscriptions.push({ dispose: disposeLog });
  context.subscriptions.push({ dispose: disposeSqliteSnapshots });
  void cleanupOrphanedSqliteSnapshots().catch(() => undefined);
  logInfo("ZCode extension activating");

  const provider = new ZCodeViewProvider(context);
  void provider.flushPendingBooleanSettings();

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("zcode.chatView", provider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );

  const register = (id: string, fn: () => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  register("zcode.openChat", () =>
    vscode.commands.executeCommand("workbench.view.extension.zcode-sidebar")
  );
  register("zcode.newSession", () => void provider.newSession().catch(e => logWarn("zcode.newSession failed", e)));
  register("zcode.stopGeneration", () => provider.stopGeneration());
  register("zcode.switchSession", () => void provider.quickSwitchSession().catch(e => logWarn("zcode.switchSession failed", e)));
  register("zcode.selectModel", () => provider.quickSelectModel());
  register("zcode.showLog", () => getLog().show(true));
  register("zcode.find", () => provider.openFind());
  const registerContextCommand = <Args extends unknown[]>(id: string, run: (...args: Args) => unknown) => {
    // VS Code reads menu titles from the manifest. Each language entry invokes the same handler.
    for (const command of [id, `${id}.zh-CN`, `${id}.zh-TW`, `${id}.en`]) {
      context.subscriptions.push(vscode.commands.registerCommand(command, run));
    }
  };
  registerContextCommand("zcode.sendSelection", () => provider.insertEditorContext("selection"));
  registerContextCommand("zcode.sendCurrentFile", () => provider.insertEditorContext("file"));
  registerContextCommand("zcode.addExplorerFiles",
    (uri?: vscode.Uri, selection?: vscode.Uri[]) => provider.insertExplorerResources(selection?.length ? selection : uri ? [uri] : []));
  registerContextCommand("zcode.addExplorerFolders",
    (uri?: vscode.Uri, selection?: vscode.Uri[]) => provider.insertExplorerResources(selection?.length ? selection : uri ? [uri] : []));
  registerContextCommand("zcode.addTerminalSelection", () => provider.insertTerminalSelection());
  registerContextCommand("zcode.addProblems", () => provider.insertProblems());
  register("zcode.showChromeSettings", () => provider.showChromeSettings());
  register("zcode.setQuotaApiKey", () => provider.setQuotaApiKey());

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("zcode.language")) provider.pushLanguage();
      if (e.affectsConfiguration("zcode.formulaFonts")) provider.syncMathFonts();
      if (e.affectsConfiguration("zcode.modelInitialsOnly")) provider.handleBooleanSettingConfigChange("modelInitialsOnly");
      if (e.affectsConfiguration("zcode.modelAbbreviations")) provider.handleModelAbbreviationsConfigChange();
      if (e.affectsConfiguration("zcode.showTurnSpeed")) provider.handleBooleanSettingConfigChange("showTurnSpeed");
      if (e.affectsConfiguration("zcode.quotaAdapters")) provider.refreshQuota();
      if (["binaryPath", "nodePath", "model", "allowedDesktopPlugins"].some(key => e.affectsConfiguration(`zcode.${key}`))) {
        logInfo("ZCode settings changed; restarting session");
        void provider.restart("Settings changed");
      } else {
        if (e.affectsConfiguration("zcode.workspacePath")) void provider.applyWorkspacePathSetting();
        if (e.affectsConfiguration("zcode.showSuppressedPluginSkills")) provider.refreshListedSkills();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void provider.restart("Workspace folders changed");
    }),
    watchDesktopFamily(() => {
      logInfo("ZCode desktop personal/team selection changed; restarting");
      void provider.restart("Desktop login selection changed");
    }),
    watchDesktopProviderModels(() => {
      void provider.refreshDesktopModels();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => provider.pushEditorContext()),
    vscode.window.onDidChangeTextEditorSelection(() =>
      provider.pushEditorContext()
    )
  );

  context.subscriptions.push({ dispose: () => provider.dispose() });
}

export function deactivate() {
  // provider dispose is registered on activate
}

const DIRECTORY_WATCH_RETRY_MS = 2000;
const DIRECTORY_WATCH_CHECK_MS = 5000;

/** Retry directory watches that are missing, replaced (inode changed), or have failed, and dispose both timers and watcher. */
export function createRetryingDirectoryWatch(deps: {
  exists: () => boolean;
  watch: (onError: (error: unknown) => void, checkNow: () => void) => { close(): void };
  schedule: (run: () => void, delayMs: number) => { cancel(): void };
  log: (error: unknown) => void;
  retryMs?: number;
  identity?: () => string | undefined;
  scheduleInterval?: (run: () => void, intervalMs: number) => { cancel(): void };
  checkIntervalMs?: number;
  onRebind?: () => void;
}): { dispose(): void } {
  let current: { close(): void } | undefined;
  let pending: { cancel(): void } | undefined;
  let interval: { cancel(): void } | undefined;
  let watchedIdentity: string | undefined;
  let hadWatcher = false;
  let disposed = false;
  const retryMs = deps.retryMs ?? DIRECTORY_WATCH_RETRY_MS;
  const checkIntervalMs = deps.checkIntervalMs ?? DIRECTORY_WATCH_CHECK_MS;
  const closeCurrent = () => {
    interval?.cancel();
    interval = undefined;
    watchedIdentity = undefined;
    const open = current;
    current = undefined;
    if (!open) return;
    try { open.close(); } catch { /* already closed */ }
  };
  const checkNow = () => {
    if (disposed || !current || !deps.identity) return;
    const next = deps.identity();
    if (next === watchedIdentity) return;
    // The directory was deleted or replaced with a new inode; rebind so Unix watchers do not stall on an unlinked directory.
    closeCurrent();
    if (next !== undefined) {
      arm();
    } else if (!disposed) {
      pending = deps.schedule(arm, retryMs);
    }
  };
  const scheduleRetry = () => {
    if (disposed) return;
    pending?.cancel();
    pending = deps.schedule(arm, retryMs);
  };
  const arm = () => {
    if (disposed) return;
    pending = undefined;
    if (current) return;
    if (!deps.exists()) {
      scheduleRetry();
      return;
    }
    let shouldNotifyRebind = false;
    try {
      const rebinding = hadWatcher;
      watchedIdentity = deps.identity?.();
      current = deps.watch((error) => {
        deps.log(error);
        closeCurrent();
        scheduleRetry();
      }, checkNow);
      hadWatcher = true;
      if (deps.identity && deps.scheduleInterval) {
        interval = deps.scheduleInterval(checkNow, checkIntervalMs);
      }
      shouldNotifyRebind = rebinding;
    } catch (error) {
      closeCurrent();
      watchedIdentity = undefined;
      deps.log(error);
      scheduleRetry();
      return;
    }
    if (shouldNotifyRebind && !disposed) deps.onRebind?.();
  };
  arm();
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      pending?.cancel();
      pending = undefined;
      closeCurrent();
    },
  };
}

function directoryIdentity(dir: string): string | undefined {
  try {
    const stat = fs.statSync(dir, { bigint: true });
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return undefined;
  }
}

function watchDirectory(dir: string, onName: (name: string) => void, logLabel: string): vscode.Disposable {
  return createRetryingDirectoryWatch({
    exists: () => fs.existsSync(dir),
    identity: () => directoryIdentity(dir),
    watch: (onError, checkNow) => {
      const watcher = fs.watch(dir, (event, filename) => {
        onName(filename?.toString() ?? "");
        if (event === "rename") checkNow();
      });
      watcher.on("error", onError);
      return watcher;
    },
    schedule: (run, delayMs) => {
      const timer = setTimeout(run, delayMs);
      timer.unref?.();
      return { cancel: () => clearTimeout(timer) };
    },
    scheduleInterval: (run, intervalMs) => {
      const timer = setInterval(run, intervalMs);
      timer.unref?.();
      return { cancel: () => clearInterval(timer) };
    },
    onRebind: () => onName(""),
    log: (error) => logWarn(logLabel, error),
  });
}

function watchDesktopFamily(onChange: () => void): vscode.Disposable {
  const bootstrapDir = bootstrapV2Dir();
  const resolvedBootstrap = path.resolve(bootstrapDir);
  let watchedDataDir = "";
  let dataWatcher: vscode.Disposable | null = null;
  let last = desktopFamilyFingerprint();
  let timer: NodeJS.Timeout | undefined;
  const syncDataWatcher = () => {
    const resolvedData = path.resolve(v2Dir());
    const target = resolvedData === resolvedBootstrap ? "" : resolvedData;
    if (target === watchedDataDir) return;
    dataWatcher?.dispose();
    dataWatcher = null;
    watchedDataDir = target;
    if (target) {
      dataWatcher = watchDirectory(target, (name) => {
        if (!name || name === "config.json") fire();
      }, "Could not watch ZCode desktop data directory");
    }
  };
  const fire = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      syncDataWatcher();
      const next = desktopFamilyFingerprint();
      if (next === last) return;
      last = next;
      onChange();
    }, 400);
  };
  const bootstrapWatcher = watchDirectory(bootstrapDir, (name) => {
    if (!name || name === "setting.json" || (!watchedDataDir && name === "config.json")) fire();
  }, "Could not watch ZCode desktop settings");
  syncDataWatcher();
  return {
    dispose: () => {
      if (timer) clearTimeout(timer);
      bootstrapWatcher.dispose();
      dataWatcher?.dispose();
    },
  };
}

/** Refresh shortcut model metadata without restarting the app-server process. */
function watchDesktopProviderModels(onChange: () => void): vscode.Disposable {
  const bootstrapDir = bootstrapV2Dir();
  const resolvedBootstrap = path.resolve(bootstrapDir);
  let watchedDataDir = "";
  let dataWatcher: vscode.Disposable | null = null;
  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      syncDataWatcher();
      onChange();
    }, 350);
  };
  const syncDataWatcher = () => {
    const resolvedData = path.resolve(v2Dir());
    const target = resolvedData === resolvedBootstrap ? "" : resolvedData;
    if (target === watchedDataDir) return;
    dataWatcher?.dispose();
    dataWatcher = null;
    watchedDataDir = target;
    if (target) {
      dataWatcher = watchDirectory(target, (name) => {
        if (!name || name === "provider_config.json") schedule();
      }, "Could not watch ZCode provider shortcuts");
    }
  };
  const bootstrapWatcher = watchDirectory(bootstrapDir, (name) => {
    if (!name || name === "setting.json" || (!watchedDataDir && name === "provider_config.json")) {
      schedule();
    }
  }, "Could not watch ZCode provider shortcuts");
  syncDataWatcher();
  return {
    dispose: () => {
      if (timer) clearTimeout(timer);
      bootstrapWatcher.dispose();
      dataWatcher?.dispose();
    },
  };
}

export class ZCodeViewProvider implements vscode.WebviewViewProvider {
  private readonly diffDocs = new DiffDocuments();
  private client: ZCodeClient | null = null;
  private view?: vscode.WebviewView;
  private viewVisibilityListener?: vscode.Disposable;
  private viewMessageListener?: vscode.Disposable;
  private viewDisposeListener?: vscode.Disposable;
  private starting: Promise<void> | null = null;
  private disposed = false;
  private mathFontTask?: Promise<void>;
  private mathFontPhase: "idle" | "downloading" | "failed" = "idle";
  private mathFontCssCache?: { key: string; css: string };
  private mathFontReported = "";
  private timing: StartupTiming | null = null;
  private appServerPath = "";
  private defenderNoticeShown = false;
  private readonly sendTiming = new SendTiming(data => logInfo("send timing", data));
  private webviewEpoch = 0;
  private pushedEpoch = -1;
  private questionIndexCache: { key: string; questions: SessionQuestion[] } | null = null;
  private readSessionQuestions: (sessionId: string) => SessionQuestion[] = listSessionQuestions;
  private runtime: ResolvedRuntime | null = null;
  private startPlanModelProvider?: string;
  private recoveringAccountPlan = false;
  private recoveryModel?: SessionModelChoice;
  private readonly turnSpeeds = new TurnSpeedReader();
  private readonly turnSpeedTimers = new Map<string, NodeJS.Timeout>();
  private flushingPendingBooleanSettings = false;
  private lastHistoryTurnIds: string[] = [];
  // Speed stats and root aliases already sent to this webview. Unchanged replies are
  // skipped on incremental transcript syncs, while background continuations update the
  // originating reply's stats and add new continuation-to-root aliases.
  private sentTurnSpeedSignatures = new Map<string, string>();
  private sentTurnSpeedRoots = new Map<string, string>();
  private sentTurnSpeedView: { ticket: number | undefined; sessionId: string | null | undefined } | null = null;

  private clearSentTurnSpeeds(): void {
    this.sentTurnSpeedSignatures.clear();
    this.sentTurnSpeedRoots.clear();
  }

  private turnSpeedStatsSignature(s: TurnSpeedStats): string {
    return `${s.outputTokens}:${s.requests}:${s.genMs}:${s.avgTtftMs}`;
  }

  private rememberSentTurnSpeeds(speeds: TurnSpeedMap, roots: Record<string, string>): void {
    for (const [key, stats] of Object.entries(speeds)) {
      this.sentTurnSpeedSignatures.set(key, this.turnSpeedStatsSignature(stats));
    }
    for (const [alias, root] of Object.entries(roots)) {
      this.sentTurnSpeedRoots.set(alias, root);
    }
  }

  private persistedRecoveryModel(): SessionModelChoice | undefined {
    const raw = this.context.globalState?.get<unknown>(PLAN_RECOVERY_MODEL_KEY);
    const model = normalizeNewSessionDefaults({ model: raw }).model;
    return model && !isAccountPlanProvider(model.providerId) ? model : undefined;
  }

  private setRecoveryModel(model: SessionModelChoice | undefined): void {
    this.recoveryModel = model;
    void this.context.globalState?.update?.(PLAN_RECOVERY_MODEL_KEY, model);
  }

  private setResolvedRuntime(runtime: ResolvedRuntime): void {
    this.runtime = runtime;
    if (isAccountPlanProvider(runtime.providerId)) {
      this.recoveringAccountPlan = false;
      this.setRecoveryModel(undefined);
    }
    this.startPlanModelProvider = registeredStartPlanProvider(this.appServerPath, runtime.providerId);
  }
  private sessions: SessionSummary[] = [];
  private picker: PickerModel[] = [];
  private disabledModelKeys = new Set<string>();
  private managedProviderIds = new Set<string>();
  private providerInventoryAuthoritative = false;
  private desktopAppVersion: string | null = null;
  private resolveSessionModelRuntime = (model: Parameters<typeof resolveRuntimeForSession>[0]) =>
    resolveRuntimeForSession(model, this.desktopAppVersion);
  private pickerRefreshRevision = 0;
  /** `stale` keeps the last valid catalog on screen until the next successful read replaces it. */
  private livePicker: { client: ZCodeClient; sessionId: string; models: AvailableModel[]; stale?: boolean } | null = null;
  private liveCatalogReads = 0;
  private currentModel?: { providerId: string; modelId: string };
  /** Chosen while a reply is running. That reply keeps its model; the next question applies this one. */
  private pendingModel: { sessionId: string; providerId: string; modelId: string } | null = null;
  /** Model switch separators wait for each session's next question; rapid re-picks collapse within that session. */
  private readonly pendingSwitchBanners = new Map<string, { from?: { providerId: string; modelId: string }; to: { providerId: string; modelId: string } }>();
  private readonly sessionsWithUserMessages = new Set<string>();
  private readonly backgroundBashOutputPaths = new Map<string, string>();
  private modelAbbreviationChanges: Promise<void> = Promise.resolve();

  private rememberBackgroundBashOutputPath(cacheKey: string, outputPath: string): void {
    if (!this.backgroundBashOutputPaths.has(cacheKey) && this.backgroundBashOutputPaths.size >= 64) {
      const oldest = this.backgroundBashOutputPaths.keys().next().value;
      if (oldest !== undefined) this.backgroundBashOutputPaths.delete(oldest);
    }
    this.backgroundBashOutputPaths.set(cacheKey, outputPath);
  }
  private workspacePath = "";
  private fileSearchCache?: { root: string; query: string; at: number; files: string[] };
  private fileSearchCancellation?: vscode.CancellationTokenSource;
  private recentFiles: string[] = [];
  private diagnosticStatus = "disconnected";
  private startupPhase: "starting" | "restoring" | null = null;
  private startupPhaseSince = 0;
  private startupPhaseTimer: NodeJS.Timeout | undefined;
  private sessionListRequest = 0;
  private sessionListLimit = 80;
  private sessionListHasMore = false;
  private sessionListViews: Record<"active" | "archived", {
    sessions: SessionSummary[];
    state: "unknown" | "ready" | "failed";
    loaded: boolean;
  }> = {
    active: { sessions: [], state: "unknown", loaded: false },
    archived: { sessions: [], state: "unknown", loaded: false },
  };
  private recentIssues: Array<{at: string; category: IssueCategory}> = [];
  private pendingContextChips: ContextChip[] = [];
  private pendingContextText: string[] = [];
  private readingTerminalSelection = false;
  private rewindInFlight = false;
  private contextViewReady = false;

  private readRevertedTurnFilesStore(): Record<string, Record<string, string[]>> {
    const raw = this.context.workspaceState?.get<unknown>(REVERTED_TURN_FILES_KEY);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, Record<string, string[]>> = {};
    for (const [sessionId, turns] of Object.entries(raw as Record<string, unknown>)) {
      if (!turns || typeof turns !== "object" || Array.isArray(turns)) continue;
      const validTurns: Record<string, string[]> = {};
      for (const [turnId, paths] of Object.entries(turns as Record<string, unknown>)) {
        if (!Array.isArray(paths)) continue;
        const clean = paths.filter((p): p is string => typeof p === "string" && !!p);
        if (clean.length) validTurns[turnId] = clean;
      }
      if (Object.keys(validTurns).length) out[sessionId] = validTurns;
    }
    return out;
  }

  private recordRevertedTurnFiles(sessionId: string, turnId: string | undefined, paths: readonly string[]): void {
    if (!sessionId || !turnId || !paths.length) return;
    const store = this.readRevertedTurnFilesStore();
    const sessionTurns = { ...(store[sessionId] ?? {}) };
    const merged = new Set(sessionTurns[turnId] ?? []);
    for (const filePath of paths) if (filePath) merged.add(filePath);
    sessionTurns[turnId] = [...merged];
    store[sessionId] = sessionTurns;
    const entries = Object.entries(store);
    const trimmed = entries.length > 50 ? Object.fromEntries(entries.slice(-50)) : store;
    void this.context.workspaceState?.update?.(REVERTED_TURN_FILES_KEY, trimmed);
  }

  private revertedTurnFilesForSession(sessionId: string): Record<string, string[]> | null {
    const turns = this.readRevertedTurnFilesStore()[sessionId];
    return turns && Object.keys(turns).length ? turns : null;
  }

  private resetSessionListCache(): void {
    this.sessions = [];
    this.sessionListLimit = 80;
    this.sessionListHasMore = false;
    this.sessionListViews = {
      active: { sessions: [], state: "unknown", loaded: false },
      archived: { sessions: [], state: "unknown", loaded: false },
    };
    this.post({ type: "sessions", sessions: [], referenceSessions: [], includeArchived: false, notice: "ready" });
  }

  private adoptWorkspace(next: string): void {
    if (this.workspacePath && !sameWorkspacePath(this.workspacePath, next)) this.resetSessionListCache();
    this.workspacePath = next;
  }

  constructor(private readonly context: vscode.ExtensionContext) {
    this.context.subscriptions.push(
      this.diffDocs,
      vscode.workspace.registerTextDocumentContentProvider(DiffDocuments.scheme, this.diffDocs)
    );
  }

  private switchTicket = 0;
  private newSessionPrepToken = 0;
  private lastStartupFailure?: { message: string; stage?: RecoveryStage };
  private failedViewChange?: { type: "session_error"; viewGen: number; message: string; failedSwitchTo?: string; failedCreate?: boolean };
  private currentViewReset?: { type: "view_reset"; viewGen: number; clear?: true; targetSessionId?: string };

  private viewScope(): () => boolean {
    const client = this.client;
    const sessionId = client?.currentSessionId;
    const ticket = this.switchTicket;
    return () => client === this.client && sessionId === client?.currentSessionId && ticket === this.switchTicket;
  }

  private interfaceLanguage() {
    const configured = vscode.workspace.getConfiguration("zcode").get<string>("language", "auto");
    const setting: LanguageSetting = LANGUAGE_SETTINGS.includes(configured as LanguageSetting) ? configured as LanguageSetting : "auto";
    return { setting, locale: resolveUiLanguage(setting, vscode.env.language), vscodeLanguage: vscode.env.language };
  }

  pushLanguage(): void {
    const language = this.interfaceLanguage();
    this.post({ type: "ui_language", language: language.locale, setting: language.setting });
  }

  private readBooleanSetting(key: "showTurnSpeed" | "modelInitialsOnly", fallback: boolean): boolean {
    const config = vscode.workspace.getConfiguration("zcode");
    const inspected = config.inspect<boolean>(key);
    const explicit =
      inspected?.workspaceFolderValue ??
      inspected?.workspaceValue ??
      inspected?.globalValue ??
      inspected?.workspaceFolderLanguageValue ??
      inspected?.workspaceLanguageValue ??
      inspected?.globalLanguageValue;
    if (typeof explicit === "boolean") return explicit;
    const pending = this.context.globalState?.get<unknown>(`pendingSetting:${key}`);
    if (typeof pending === "boolean") return pending;
    const value = config.get<boolean>(key, fallback);
    return typeof value === "boolean" ? value : fallback;
  }

  private async updateBooleanSetting(key: "showTurnSpeed" | "modelInitialsOnly", enabled: boolean): Promise<void> {
    const fallbackKey = `pendingSetting:${key}`;
    try {
      await vscode.workspace.getConfiguration("zcode").update(key, enabled, vscode.ConfigurationTarget.Global);
      if (this.context.globalState?.get(fallbackKey) !== undefined) {
        await this.context.globalState.update(fallbackKey, undefined);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // After an in-place extension update ("Restart Extensions" without Reload Window),
      // VS Code's workbench may not have registered newly contributed settings yet.
      // Persist in globalState so the panel toggle works immediately, and migrate into
      // User Settings once VS Code registers the configuration on a later window reload.
      if (/not a registered configuration/i.test(message) && this.context.globalState) {
        await this.context.globalState.update(fallbackKey, enabled);
        logDebug(`stored ${key} in globalState until window reload registers configuration`, { enabled });
        return;
      }
      throw error;
    }
  }

  async flushPendingBooleanSettings(): Promise<void> {
    if (!this.context.globalState) return;
    this.flushingPendingBooleanSettings = true;
    try {
      const config = vscode.workspace.getConfiguration("zcode");
      for (const key of ["showTurnSpeed", "modelInitialsOnly"] as const) {
        const fallbackKey = `pendingSetting:${key}`;
        const pending = this.context.globalState.get<unknown>(fallbackKey);
        if (typeof pending !== "boolean") continue;
        const inspected = config.inspect<boolean>(key);
        if (inspected?.defaultValue === undefined) continue;
        const explicit =
          inspected.workspaceFolderValue ??
          inspected.workspaceValue ??
          inspected.globalValue;
        try {
          if (typeof explicit !== "boolean") {
            await config.update(key, pending, vscode.ConfigurationTarget.Global);
          }
          await this.context.globalState.update(fallbackKey, undefined);
        } catch (error) {
          logWarn(`pending ${key} setting migration failed`, error);
        }
      }
      const pendingAbbrKey = "pendingSetting:modelAbbreviations";
      await this.serializeModelAbbreviationChange(async () => {
        const pendingAbbr = this.context.globalState?.get<unknown>(pendingAbbrKey);
        if (!pendingAbbr || typeof pendingAbbr !== "object" || Array.isArray(pendingAbbr)) return;
        const freshConfig = vscode.workspace.getConfiguration("zcode");
        const inspected = freshConfig.inspect<unknown>("modelAbbreviations");
        if (inspected?.defaultValue === undefined) return;
        const explicit = inspected.globalValue;
        try {
          if (!explicit || typeof explicit !== "object" || Array.isArray(explicit)) {
            await freshConfig.update("modelAbbreviations", normalizeModelAbbreviations(pendingAbbr), vscode.ConfigurationTarget.Global);
          }
          await this.context.globalState.update(pendingAbbrKey, undefined);
        } catch (error) {
          logWarn("pending modelAbbreviations setting migration failed", error);
        }
      });
    } finally {
      this.flushingPendingBooleanSettings = false;
    }
  }

  private serializeModelAbbreviationChange(task: () => Promise<void>): Promise<void> {
    const operation = this.modelAbbreviationChanges.catch(() => {}).then(task);
    this.modelAbbreviationChanges = operation;
    return operation;
  }

  handleBooleanSettingConfigChange(key: "showTurnSpeed" | "modelInitialsOnly"): void {
    const fallbackKey = `pendingSetting:${key}`;
    if (!this.flushingPendingBooleanSettings && this.context.globalState?.get(fallbackKey) !== undefined) {
      const inspected = vscode.workspace.getConfiguration("zcode").inspect<boolean>(key);
      if (inspected?.defaultValue !== undefined) {
        void this.context.globalState.update(fallbackKey, undefined);
      }
    }
    if (key === "modelInitialsOnly") this.pushModelInitialsOnly();
    else this.pushShowTurnSpeed();
  }

  private modelAbbreviations(): ModelAbbreviations {
    const config = vscode.workspace.getConfiguration("zcode");
    const inspected = config.inspect<unknown>("modelAbbreviations");
    const explicit = inspected?.globalValue;
    if (explicit && typeof explicit === "object" && !Array.isArray(explicit)) {
      return normalizeModelAbbreviations(explicit);
    }
    const pending = this.context.globalState?.get<unknown>("pendingSetting:modelAbbreviations");
    if (pending && typeof pending === "object" && !Array.isArray(pending)) {
      return normalizeModelAbbreviations(pending);
    }
    return normalizeModelAbbreviations(config.get<unknown>("modelAbbreviations", {}));
  }

  private async updateModelAbbreviations(abbreviations: ModelAbbreviations): Promise<void> {
    const normalized = normalizeModelAbbreviations(abbreviations);
    const fallbackKey = "pendingSetting:modelAbbreviations";
    try {
      await vscode.workspace.getConfiguration("zcode").update("modelAbbreviations", normalized, vscode.ConfigurationTarget.Global);
      if (this.context.globalState?.get(fallbackKey) !== undefined) {
        await this.context.globalState.update(fallbackKey, undefined);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not a registered configuration/i.test(message) && this.context.globalState) {
        await this.context.globalState.update(fallbackKey, normalized);
        logDebug("stored modelAbbreviations in globalState until window reload registers configuration", { count: Object.keys(normalized).length });
        return;
      }
      throw error;
    }
  }

  handleModelAbbreviationsConfigChange(): void {
    const fallbackKey = "pendingSetting:modelAbbreviations";
    if (!this.flushingPendingBooleanSettings && this.context.globalState?.get(fallbackKey) !== undefined) {
      const inspected = vscode.workspace.getConfiguration("zcode").inspect<unknown>("modelAbbreviations");
      if (inspected?.defaultValue !== undefined) {
        void this.context.globalState.update(fallbackKey, undefined);
      }
    }
    this.pushModelAbbreviations();
  }

  pushModelAbbreviations(): void {
    this.post({ type: "model_abbreviations", abbreviations: this.modelAbbreviations() });
  }

  private modelInitialsOnly(): boolean {
    return this.readBooleanSetting("modelInitialsOnly", false);
  }

  pushModelInitialsOnly(): void {
    this.post({ type: "model_initials_only", enabled: this.modelInitialsOnly() });
  }

  private showTurnSpeed(): boolean {
    return this.readBooleanSetting("showTurnSpeed", true);
  }

  private clearTurnSpeedTimers(): void {
    for (const timer of this.turnSpeedTimers.values()) clearTimeout(timer);
    this.turnSpeedTimers.clear();
  }

  private extractCompletedTurnIds(items: unknown[], activeSince?: number): string[] {
    const runningTurnIds = new Set<string>();
    for (const raw of items) {
      const item = raw as { turnId?: unknown; running?: unknown } | null;
      if (item?.running === true && typeof item.turnId === "string" && item.turnId) {
        runningTurnIds.add(item.turnId);
      }
    }
    if (activeSince && activeSince > 0 && items.length) {
      const tail = items.at(-1) as { role?: unknown; turnId?: unknown } | null;
      if (tail?.role === "user" && typeof tail.turnId === "string" && tail.turnId) {
        runningTurnIds.add(tail.turnId);
      }
    }
    const turnIds: string[] = [];
    for (const raw of items) {
      const id = (raw as { turnId?: unknown } | null)?.turnId;
      if (typeof id === "string" && id.length > 0 && !runningTurnIds.has(id)) turnIds.push(id);
    }
    return [...new Set(turnIds)];
  }

  private turnSpeedResultSignature(result: TurnSpeedResult): string {
    const speeds = Object.keys(result.speeds).sort().map(key => {
      const s = result.speeds[key];
      return [key, s.outputTokens, s.requests, s.genMs, s.avgTtftMs];
    });
    const roots = Object.keys(result.roots).sort().map(key => [key, result.roots[key]]);
    return JSON.stringify([speeds, roots]);
  }

  pushShowTurnSpeed(sendSpeeds = true): void {
    const enabled = this.showTurnSpeed();
    this.post({ type: "show_turn_speed", enabled });
    const sessionId = this.client?.currentSessionId;
    if (sendSpeeds && enabled && sessionId && this.lastHistoryTurnIds.length) {
      const { speeds, roots } = this.turnSpeeds.readWithRoots(sessionId, this.lastHistoryTurnIds);
      if (Object.keys(speeds).length || Object.keys(roots).length) {
        this.post({
          type: "turn_speeds",
          sessionId,
          ...(Object.keys(speeds).length ? { speeds } : {}),
          ...(Object.keys(roots).length ? { roots } : {}),
        });
        this.rememberSentTurnSpeeds(speeds, roots);
      }
    }
  }

  private scheduleTurnSpeedLookup(sessionId: string, turnId: string): void {
    const timerKey = `${sessionId}\0${turnId}`;
    const existing = this.turnSpeedTimers.get(timerKey);
    if (existing) {
      clearTimeout(existing);
      this.turnSpeedTimers.delete(timerKey);
    }
    const delays = [0, 500, 1500];
    let lastPostedSignature: string | null = null;
    const schedule = (nextIndex: number) => {
      if (nextIndex >= delays.length) return;
      const timer = setTimeout(() => {
        if (this.turnSpeedTimers.get(timerKey) === timer) this.turnSpeedTimers.delete(timerKey);
        attempt(nextIndex);
      }, delays[nextIndex]);
      timer.unref?.();
      this.turnSpeedTimers.set(timerKey, timer);
    };
    const attempt = (index: number) => {
      if (this.disposed || this.client?.currentSessionId !== sessionId || !this.showTurnSpeed()) return;
      // Force a fresh read: final model_usage rows of a multi-request turn or background
      // continuation may still be committing when turn.completed fires. Always confirm once
      // after the immediate read so partial mid-turn rows cannot lock in stale stats.
      const result = this.turnSpeeds.readWithRoots(sessionId, [turnId], true);
      const hits = Object.keys(result.speeds).length;
      logDebug("turnSpeed lookup", { hits, attempt: index });
      if (hits > 0) {
        const signature = this.turnSpeedResultSignature(result);
        const changed = signature !== lastPostedSignature;
        if (changed) {
          lastPostedSignature = signature;
          this.post({
            type: "turn_speeds",
            sessionId,
            speeds: result.speeds,
            ...(Object.keys(result.roots).length ? { roots: result.roots } : {}),
          });
          this.rememberSentTurnSpeeds(result.speeds, result.roots);
          // Re-check once after an initial or updated hit to catch a final request row
          // still landing in SQLite; stop immediately when the confirmation read matches.
          schedule(index + 1);
        }
        return;
      }
      schedule(index + 1);
    };
    attempt(0);
  }

  private currentFormulaFontMode() {
    return formulaFontMode(vscode.workspace.getConfiguration("zcode").get("formulaFonts", "auto"));
  }

  private mathFontDirectory(): string | undefined {
    const root = this.context.globalStorageUri?.fsPath;
    return root ? path.join(root, "math-fonts", MATH_FONT_VERSION) : undefined;
  }

  /** Tell the open page whether formula fonts are available. Does not reload it. */
  private pushMathFonts(): void {
    const mode = this.currentFormulaFontMode();
    const directory = this.mathFontDirectory();
    const ready = !!directory && mathFontPackReady(directory, MATH_FONTS_SHA256);
    let status = mode === "off" ? "disabled"
      : ready ? "ready"
      : this.mathFontPhase === "downloading" ? "downloading"
      : this.mathFontPhase === "failed" ? "failed"
      : "absent";
    let css = "";
    if (status === "ready" && directory && this.view) {
      try {
        css = this.mathFontCssFor(directory);
      } catch (error) {
        logWarn("Could not build formula font CSS", error);
        this.mathFontCssCache = undefined;
      }
    }
    if (status === "ready" && this.view && !css) status = "failed";
    const report = `${mode}:${status}`;
    if (report !== this.mathFontReported) {
      this.mathFontReported = report;
      logInfo("formula fonts", { mode, status, ...(css ? { cssBytes: css.length } : {}) });
    }
    this.post({ type: "math_fonts", mode, status, css });
  }

  private mathFontCssFor(directory: string): string {
    const key = `${directory}\0${MATH_FONTS_SHA256}`;
    if (this.mathFontCssCache?.key === key) return this.mathFontCssCache.css;
    const css = mathFontFaceCss(file => mathFontDataHref(fs.readFileSync(path.join(directory, "fonts", file))));
    this.mathFontCssCache = { key, css };
    return css;
  }

  syncMathFonts(): void {
    if (this.currentFormulaFontMode() === "on") {
      void this.ensureMathFonts().catch(error => logWarn("Formula font setup failed", error));
      return;
    }
    this.mathFontPhase = "idle";
    this.pushMathFonts();
  }

  private async enableMathFonts(): Promise<void> {
    try {
      await vscode.workspace.getConfiguration("zcode").update("formulaFonts", "on", vscode.ConfigurationTarget.Global);
    } catch (error) {
      logWarn("Could not enable formula fonts", error);
      this.mathFontPhase = "failed";
      this.pushMathFonts();
      return;
    }
    await this.ensureMathFonts(true);
  }

  private async ensureMathFonts(force = false): Promise<void> {
    if (!force && this.currentFormulaFontMode() !== "on") {
      this.pushMathFonts();
      return;
    }
    const directory = this.mathFontDirectory();
    if (!directory) {
      this.mathFontPhase = "failed";
      this.pushMathFonts();
      return;
    }
    if (mathFontPackReady(directory, MATH_FONTS_SHA256)) {
      this.mathFontPhase = "idle";
      this.pushMathFonts();
      return;
    }
    if (!this.mathFontTask) {
      this.mathFontPhase = "downloading";
      this.pushMathFonts();
      this.mathFontTask = this.installMathFonts(directory).finally(() => { this.mathFontTask = undefined; });
    }
    await this.mathFontTask;
  }

  private async installMathFonts(directory: string): Promise<void> {
    try {
      const bytes = await loadMathFontPack();
      await installMathFontPack(bytes, directory, MATH_FONTS_SHA256);
      this.mathFontPhase = "idle";
    } catch (error) {
      logWarn("Formula font download failed", error);
      this.mathFontPhase = "failed";
    }
    this.pushMathFonts();
  }

  private composerChrome(): ComposerChrome {
    const saved = this.context.globalState?.get<Partial<ComposerChrome>>("composerChrome") ?? {};
    const on = (key: keyof ComposerChrome) => saved[key] !== false;
    const off = (key: keyof ComposerChrome) => saved[key] === true;
    return {
      showQuestionJump: on("showQuestionJump"),
      showUsageChevron: on("showUsageChevron"),
      showContextRing: on("showContextRing"),
      showFiveHourRing: on("showFiveHourRing"),
      showConnectionStatus: on("showConnectionStatus"),
      sessionControlsIcons: off("sessionControlsIcons"),
      foldSessionControls: off("foldSessionControls"),
      frostedGlass: on("frostedGlass"),
    };
  }

  pushChrome(): void {
    this.post({ type: "composer_chrome", chrome: this.composerChrome() });
  }

  private newSessionDefaults(): NewSessionDefaults {
    const defaults = normalizeNewSessionDefaults(this.context.globalState?.get<unknown>(NEW_SESSION_DEFAULTS_KEY));
    if (defaults.model && this.recoveringAccountPlan && isAccountPlanProvider(defaults.model.providerId)) {
      delete defaults.model;
    }
    return defaults;
  }

  private pushNewSessionDefaults(): void {
    this.post({
      type: "new_session_defaults",
      defaults: this.newSessionDefaults(),
      models: this.modelChoices(),
      currentModel: this.currentModel,
    });
  }

  private postHistory(
    page: { items: unknown[]; truncated: boolean; queue?: import("./conversation").ConversationQueueItem[] },
    viewGen?: number,
    renderSource: "snapshot" | "transcript-sync" = "snapshot"
  ): void {
    const sessionId = this.client?.currentSessionId;
    const activeSince = this.client?.activitySince(sessionId);
    if (sessionId && page.items.some(item =>
      typeof item === "object" && item !== null && (item as { role?: unknown }).role === "user")) {
      this.sessionsWithUserMessages.add(sessionId);
    }
    this.client?.noteHistoryDelivered(page.items);
    this.timing?.addCount("historyPosts");
    this.timing?.note("historyItems", page.items.length);
    const completedTurnIds = this.extractCompletedTurnIds(page.items, activeSince);
    // A snapshot repaints everything, so it carries the whole session. The frequent
    // transcript syncs only add what is new: a completed reply never changes.
    const fullSpeeds = renderSource === "snapshot";
    const sameView = !fullSpeeds && viewGen === this.sentTurnSpeedView?.ticket && sessionId === this.sentTurnSpeedView?.sessionId;
    if (!sameView) {
      this.clearSentTurnSpeeds();
      this.sentTurnSpeedView = { ticket: viewGen, sessionId };
      this.lastHistoryTurnIds = completedTurnIds;
    } else if (completedTurnIds.length) {
      this.lastHistoryTurnIds = [...new Set([...this.lastHistoryTurnIds, ...completedTurnIds])];
    }
    const turnSpeeds: TurnSpeedMap = {};
    const turnSpeedRoots: Record<string, string> = {};
    if (sessionId && this.showTurnSpeed() && completedTurnIds.length) {
      const result = this.turnSpeeds.readWithRoots(sessionId, completedTurnIds);
      for (const [key, stats] of Object.entries(result.speeds)) {
        if (fullSpeeds || this.sentTurnSpeedSignatures.get(key) !== this.turnSpeedStatsSignature(stats)) {
          turnSpeeds[key] = stats;
        }
      }
      for (const [alias, root] of Object.entries(result.roots)) {
        if (fullSpeeds || this.sentTurnSpeedRoots.get(alias) !== root) {
          turnSpeedRoots[alias] = root;
        }
      }
    }
    logDebug("turnSpeed history", {
      source: renderSource, requested: completedTurnIds.length, sent: Object.keys(turnSpeeds).length,
    });
    this.post({
      type: "history",
      items: page.items,
      truncated: page.truncated,
      ...(Object.keys(turnSpeeds).length ? { turnSpeeds } : {}),
      ...(Object.keys(turnSpeedRoots).length ? { turnSpeedRoots } : {}),
      queue: page.queue ?? this.client?.queuedMessages(),
      activity: this.client?.conversationActivity?.(),
      renderSource,
      ...(typeof viewGen === "number" ? { viewGen } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(activeSince ? { activeSince } : {}),
    });
    this.rememberSentTurnSpeeds(turnSpeeds, turnSpeedRoots);
    const questionsStarted = Date.now();
    const questions = sessionId ? this.sessionQuestions(sessionId, page.items) : [];
    // A truncated page may contain only assistant rows. The existing question
    // index still proves this is an established conversation, not a new chat.
    if (sessionId && questions.length) this.sessionsWithUserMessages.add(sessionId);
    const questionIndexMs = Date.now() - questionsStarted;
    this.timing?.add("questionIndex", questionIndexMs);
    if (renderSource === "transcript-sync") {
      logInfo("transcript sync index", { itemCount: page.items.length, indexedQuestionCount: questions.length, questionIndexMs });
    }
    this.post({
      type: "question_index",
      questions,
      ...(typeof viewGen === "number" ? { viewGen } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
  }

  /** The database scan is repeated only when the delivered user rows change. */
  private sessionQuestions(sessionId: string, items: unknown[]): SessionQuestion[] {
    const users = items.flatMap((item) => {
      const row = item as { role?: unknown; id?: unknown; text?: unknown };
      return row?.role === "user" && typeof row.id === "string" && row.id ? [{ id: row.id, text: typeof row.text === "string" ? row.text : "" }] : [];
    });
    const digest = createHash("sha1");
    for (const user of users) digest.update(user.id).update("\u0000").update(user.text).update("\u0001");
    const key = `${sessionId}\u0000${digest.digest("hex")}`;
    const cached = this.questionIndexCache;
    if (cached?.key === key) {
      this.timing?.addCount("questionIndexCacheHits");
      return cached.questions;
    }
    const questions = this.readSessionQuestions(sessionId);
    // A row the database has not persisted yet must be re-read next time.
    const indexed = new Set(questions.map((question) => question.id));
    this.questionIndexCache = users.every((user) => indexed.has(user.id)) ? { key, questions } : null;
    return questions;
  }

  private finishTiming(timing: StartupTiming): void {
    timing.dispose();
    const snapshot = timing.snapshot();
    logInfo("session timing", snapshot);
    if (this.timing === timing) this.timing = null;
    this.client?.clearTiming(timing);
    if (isSlowWindowsStartup(process.platform, snapshot)) {
      void this.offerDefenderExclusion(Number(snapshot["session/resume"])).catch(error => {
        logWarn("Slow startup guidance failed", error);
        void vscode.window.showErrorMessage(t("启动提示操作未完成，请重试或查看日志。"));
      });
    }
  }

  private beginStartupPhase(phase: "starting" | "restoring"): void {
    this.startupPhase = phase;
    this.startupPhaseSince = Date.now();
    this.postStartupPhase();
    if (this.startupPhaseTimer) clearInterval(this.startupPhaseTimer);
    this.startupPhaseTimer = setInterval(() => this.postStartupPhase(), 1000);
    this.startupPhaseTimer.unref?.();
  }

  private postStartupPhase(): void {
    if (!this.startupPhase) return;
    const waitedSeconds = Math.floor((Date.now() - this.startupPhaseSince) / 1000);
    this.post({
      type: "status",
      status: "connecting",
      phase: this.startupPhase,
      ...(waitedSeconds >= 8 ? { waitedSeconds } : {}),
    });
  }

  private clearStartupPhase(): void {
    this.startupPhase = null;
    if (!this.startupPhaseTimer) return;
    clearInterval(this.startupPhaseTimer);
    this.startupPhaseTimer = undefined;
  }

  /** Explain the measured Defender cost of a cold plugin scan; the user decides. */
  private async offerDefenderExclusion(resumeMs: number): Promise<void> {
    if (this.defenderNoticeShown || this.context.globalState.get<boolean>(DEFENDER_NOTICE_KEY)) return;
    const folders = pluginScanFolders(this.appServerPath, os.homedir(), fs.existsSync);
    if (!folders.length) return;
    this.defenderNoticeShown = true;
    const details = t("查看原因和处理方法");
    const never = t("不再提示");
    const choice = await vscode.window.showWarningMessage(
      t("本次启动恢复会话用了 {0} 秒，Windows 上常见原因是 Microsoft Defender 实时扫描 ZCode 插件文件。",
        { 0: Math.round(resumeMs / 1000) }),
      details, never);
    if (choice === never) {
      await this.context.globalState.update(DEFENDER_NOTICE_KEY, true);
      return;
    }
    if (choice !== details) return;
    const copy = t("复制排除命令");
    const picked = await vscode.window.showWarningMessage(
      t("启动变慢的原因"),
      {
        modal: true,
        detail: t("长时间未启动后，ZCode 服务端恢复会话前会同步读取插件文件。Microsoft Defender 会在首次打开时逐个扫描这些文件，可能耗时数十秒；短时间内重新打开会命中扫描缓存，所以通常只有几秒。\n\n可选处理：在管理员 PowerShell 中把下列目录加入 Defender 排除项：\n{0}\n\n排除后这些目录不再被实时扫描，请自行权衡。不要排除 Code.exe 进程。复制的命令包含撤销方法。",
          { 0: folders.join("\n") }),
      },
      copy);
    if (picked !== copy) return;
    await vscode.env.clipboard.writeText(defenderExclusionCommand(folders,
      t("在管理员 PowerShell 中运行；只排除 ZCode 插件目录，不要排除 Code.exe。"),
      t("如需撤销，去掉下一行开头的 # 后运行：")));
    void vscode.window.showInformationMessage(t("已复制。请在管理员 PowerShell 中运行，然后重启 VS Code。"));
  }

  private paintTitle(title?: string, sessionId = this.client?.currentSessionId): void {
    const next = (title || this.client?.currentTitle || "").trim();
    if (!next) return;
    const update = (sessions: SessionSummary[]) => sessions.map(session => session.sessionId === sessionId ? { ...session, title: next } : session);
    this.sessions = update(this.sessions);
    for (const view of Object.values(this.sessionListViews)) view.sessions = update(view.sessions);
    this.post({ type: "session_title", title: next, sessionId });
    if (this.view && sessionId === this.client?.currentSessionId) this.view.title = next;
  }

  private indexCurrentSession(title?: string): void {
    const sessionId = this.client?.currentSessionId;
    if (!sessionId || !this.workspacePath) return;
    const task = {
      workspacePath: this.workspacePath,
      sessionId,
      title: title || this.client?.currentTitle || "新会话",
      model: this.currentModel
        ? `${this.currentModel.providerId}/${this.currentModel.modelId}`
        : this.runtime
          ? `${this.runtime.providerId}/${this.runtime.modelId}`
          : undefined,
      updatedAt: Date.now(),
      mode: this.client?.currentMode(),
    };
    if (!persistCliSession(task)) return;
    upsertDesktopTask(task);
  }

  private releaseViewListeners(): void {
    this.viewVisibilityListener?.dispose();
    this.viewMessageListener?.dispose();
    this.viewDisposeListener?.dispose();
    this.viewVisibilityListener = this.viewMessageListener = this.viewDisposeListener = undefined;
  }

  resolveWebviewView(webviewView: vscode.WebviewView) {
    this.releaseViewListeners();
    this.view = webviewView;
    this.contextViewReady = false;
    // The view is destroyed when the user closes or moves it; drop it so nothing posts into a disposed webview.
    this.viewDisposeListener = webviewView.onDidDispose?.(() => {
      if (this.view !== webviewView) return;
      this.releaseViewListeners();
      this.view = undefined;
      this.client?.setViewVisible(false);
      this.setRunningPollVisibility(false);
    });
    this.viewVisibilityListener = webviewView.onDidChangeVisibility?.(() => {
      if (this.view !== webviewView) return;
      const visible = webviewView.visible === true;
      this.client?.setViewVisible(visible);
      this.setRunningPollVisibility(visible);
    });
    const visible = webviewView.visible === true;
    this.client?.setViewVisible(visible);
    this.setRunningPollVisibility(visible);
    webviewView.webview.options = {
      enableScripts: true,
      // Fonts are inlined as data URIs. The cache directory is not a webview resource.
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };
    const nonce = getNonce();
    webviewView.webview.html = getWebviewHtml(
      webviewView.webview,
      this.context.extensionUri,
      nonce,
      this.interfaceLanguage(),
      this.composerChrome(),
      this.allowedDesktopPlugins(),
      this.modelInitialsOnly(),
      this.showTurnSpeed()
    );

    // A rebuilt webview starts without any speed data.
    this.clearSentTurnSpeeds();
    this.sentTurnSpeedView = null;
    this.viewMessageListener = webviewView.webview.onDidReceiveMessage((raw: unknown) => {
      const parsed = parseWebviewMessage(raw);
      if (!parsed.ok) {
        logDebug("Dropped webview message", parsed.rejection);
        return;
      }
      const msg = parsed.message;
      const isCurrent = this.viewScope();
      if (msg.type === "stop") {
        if (!msg.sessionId || msg.sessionId !== this.client?.currentSessionId) return;
        void this.stopGeneration();
        return;
      }
      if (msg.type === "insert" && (msg.text || readImageAttachments(msg.attachments).length)) {
        const sessionId = msg.sessionId;
        const client = this.client;
        let planModeApplied = false;
        const operation = client && !!sessionId && sessionId === client.currentSessionId
          ? this.withSendModel(client, async () => {
              if (msg.planMode) {
                await client.setMode("plan");
                if (client !== this.client || sessionId !== client.currentSessionId) {
                  throw new Error(t("会话已切换，请在当前会话重新发送。"));
                }
                planModeApplied = true;
              }
              const payload = buildPrompt(msg.text || "", prepareFileContext(msg.chips ?? [], this.workspacePath, vscode.workspace.textDocuments ?? []), this.sessionReferences(msg.sessionRefs));
              return client.insertQueuedMessage(payload, { immediate: !!msg.immediate, commandId: msg.queueItemId, attachments: readImageAttachments(msg.attachments) });
            })
          : Promise.reject(new Error(t("会话已切换，请在当前会话重新发送。")));
        void operation.then(commandId => {
          this.post({ type: "queue_admitted", commandId, sessionId });
        }).catch(e => {
          if (e instanceof SendStatusUnknownError) {
            this.post({ type: "send_unconfirmed", commandId: msg.queueItemId, sessionId,
              message: userFacingError(e), running: e.running, insertion: true });
            return;
          }
          logError("insert message failed", e);
          if (msg.planMode && !planModeApplied && client && client === this.client && sessionId === client.currentSessionId) {
            this.post({ type: "session_controls", ...client.confirmedControls() });
          }
          // Recovery belongs to the original draft even after the user switches.
          this.post({ type: "queue_rejected", commandId: msg.queueItemId, sessionId,
            text: msg.recoveryText ?? msg.text, chips: msg.chips ?? [], ...(msg.sessionRefs?.length ? { sessionRefs: msg.sessionRefs } : {}), ...(readImageAttachments(msg.attachments).length ? { attachments: readImageAttachments(msg.attachments) } : {}), ...(msg.keepDraft === false ? { keepDraft: false } : {}), message: userFacingError(e) });
        });
        return;
      }
      if (["queueEdit", "queueDelete", "queueSendNow", "queueReorder"].includes(msg.type) && msg.queueItemId) {
        const client = this.client;
        const sessionId = msg.sessionId;
        if (!client || !sessionId || sessionId !== client.currentSessionId) {
          if (msg.type === "queueEdit") this.post({ type: "queue_edit_result", sessionId,
            queueItemId: msg.queueItemId, requestId: msg.requestId, viewGen: msg.viewGen, ok: false,
            message: t("会话已切换，请在当前会话重新发送。") });
          return;
        }
        const stillOwned = () => client === this.client && client.currentSessionId === sessionId;
        const operation = msg.type === "queueEdit" ? client.editQueuedMessage(msg.queueItemId, msg.text || "")
          : msg.type === "queueDelete" ? client.deleteQueuedMessage(msg.queueItemId)
          : msg.type === "queueReorder" ? client.reorderQueuedMessage(msg.queueItemId, msg.beforeQueueItemId ?? null)
          : this.withSendModel(client, () => client.sendQueuedNow(msg.queueItemId!));
        const editResult = (ok: boolean, error?: unknown) => {
          if (msg.type === "queueEdit") this.post({ type: "queue_edit_result", sessionId,
            queueItemId: msg.queueItemId, requestId: msg.requestId, viewGen: msg.viewGen, ok,
            ...(error ? { message: userFacingError(error) } : {}) });
        };
        const refresh = () => {
          if (isCurrent() && stillOwned()) this.post({ type: "queue_sync", sessionId, items: client.queuedMessages() ?? [] });
        };
        void operation.then(() => { editResult(true); if (msg.type !== "queueReorder" && msg.type !== "queueEdit") refresh(); }).catch(e => {
          editResult(false, e);
          if (!isCurrent()) return;
          refresh();
          logError("queue command failed", e);
          if (msg.type !== "queueEdit") this.post({ type: "toast", text: userFacingError(e) });
        });
        return;
      }
      if (msg.type === "userInputAnswer" && msg.requestId && msg.action) {
        this.client?.answerUserInput(msg.requestId, {
          action: msg.action,
          content: msg.content,
          reason: msg.reason,
        });
        return;
      }
      if (msg.type === "permissionAnswer" && msg.requestId && msg.optionId) {
        this.client?.answerPermission(msg.requestId, msg.optionId);
        return;
      }
      void this.onWebviewMessage(msg).catch((e) => {
        if (!isCurrent()) return;
        const message = userFacingError(e);
        logError("webview message failed", e);
        this.post({ type: "session_error", message });
      });
    });

    if (!this.client) {
      void this.startZCode();
    }
  }

  private async copyDiagnostics(): Promise<void> {
    const runtime = this.client?.diagnosticSummary();
    const home = os.homedir();
    const rawWorkspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || home;
    const report = {
      format: "zcode-diagnostics-v1", generatedAt: new Date().toISOString(),
      platform: process.platform, architecture: process.arch,
      vscodeVersion: vscode.version, extensionVersion: this.context.extension?.packageJSON?.version ?? "unknown",
      desktopVersion: this.desktopAppVersion ?? "unknown",
      nodeVersion: process.version, status: this.diagnosticStatus,
      workspace: {
        vscodePath: redactHome(rawWorkspace, home),
        configuredPath: redactHome(vscode.workspace.getConfiguration("zcode").get<string>("workspacePath") || "", home),
        effectivePath: redactHome(this.workspacePath, home),
        folderCount: vscode.workspace.workspaceFolders?.length ?? 0,
      },
      runtime: runtime ? {
        binaryPath: redactHome(runtime.binaryPath, home), nodePath: redactHome(runtime.nodePath, home),
        serverReady: runtime.serverReady, sessionAttached: runtime.sessionAttached,
        synchronizationFailures: runtime.synchronizationFailures,
        pendingPermissions: runtime.pendingPermissions, pendingQuestions: runtime.pendingQuestions,
      } : null,
      recentIssues: this.recentIssues,
      recentDiagnosticEvents: recentDiagnosticEvents(),
      // Deliberately omit raw errors, messages, session IDs, settings and credentials.
    };
    try {
      await vscode.env.clipboard.writeText(redactDiagnosticText(JSON.stringify(report, null, 2), home));
      this.post({type: "toast", text: t("诊断信息已脱敏并复制，请自行再检查一遍。")});
    } catch (error) {
      logWarn("copyDiagnostics failed", error);
      this.post({ type: "toast", text: userFacingError(error) });
    }
  }

  private async runWebviewSessionAction(sessionId: string, actionRequestId: string | undefined, operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
    } finally {
      if (actionRequestId) this.post({ type: "session_action_complete", sessionId, actionRequestId });
    }
  }

  private async onWebviewMessage(msg: WebviewIn): Promise<void> {
    switch (msg.type) {
      case "stopBackgroundActivity": {
        const { sessionId, workId } = msg;
        const client = this.client;
        if (!sessionId || sessionId !== client?.currentSessionId || !workId) break;
        const ticket = this.switchTicket;
        let message: string | undefined;
        try {
          await client.stopBackgroundActivity(workId);
        } catch (error) {
          message = userFacingError(error);
        }
        if (client === this.client && sessionId === client.currentSessionId && ticket === this.switchTicket) {
          this.post({ type: "background_activity_stop_result", sessionId, workId, message });
        }
        break;
      }
      case "readBackgroundBashOutput": {
        const { sessionId, workId } = msg;
        const client = this.client;
        if (!sessionId || sessionId !== client?.currentSessionId || !workId) {
          if (msg.requestId) {
            this.post({
              type: "background_bash_output",
              sessionId: sessionId || "",
              workId: workId || "",
              requestId: msg.requestId,
              result: { kind: "unavailable", workId: workId || "" },
            });
          }
          break;
        }
        const ticket = this.switchTicket;
        const result = await client.readBackgroundBashOutput(workId);
        if (client === this.client && sessionId === client.currentSessionId && ticket === this.switchTicket) {
          if (result.kind === "output" && result.outputPath) {
            this.rememberBackgroundBashOutputPath(`${sessionId}\0${workId}`, result.outputPath);
          }
          this.post({
            type: "background_bash_output",
            sessionId,
            workId,
            ...(msg.requestId ? { requestId: msg.requestId } : {}),
            result,
          });
        }
        break;
      }
      case "openBackgroundBashOutputFile": {
        const { sessionId, workId } = msg;
        const client = this.client;
        if (!sessionId || sessionId !== client?.currentSessionId || !workId) break;
        const ticket = this.switchTicket;
        const cacheKey = `${sessionId}\0${workId}`;
        let outputPath = this.backgroundBashOutputPaths.get(cacheKey);
        if (!outputPath) {
          const fetched = await client.readBackgroundBashOutput(workId);
          if (client !== this.client || sessionId !== client.currentSessionId || ticket !== this.switchTicket) break;
          if (fetched.kind === "output" && fetched.outputPath) {
            outputPath = fetched.outputPath;
            this.rememberBackgroundBashOutputPath(cacheKey, outputPath);
          }
        }
        const safePath = !!outputPath
          && path.isAbsolute(outputPath)
          && isPlainFilePath(outputPath)
          && !/^[\\/]{2}/.test(outputPath)
          && (process.platform !== "win32" || linksAvoidForeignShares([], outputPath));
        if (!safePath) {
          this.post({ type: "toast", text: t("无法获取后台输出文件路径。") });
          break;
        }
        try {
          const stat = await fs.promises.stat(outputPath!);
          if (!stat.isFile()) {
            this.post({ type: "toast", text: t("无法获取后台输出文件路径。") });
            break;
          }
          if (client !== this.client || sessionId !== client.currentSessionId || ticket !== this.switchTicket) break;
          await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(outputPath!), { preview: true });
        } catch (error) {
          logWarn("openBackgroundBashOutputFile failed", error);
          this.post({ type: "toast", text: t("无法打开后台输出文件：{0}", { 0: userFacingError(error) }) });
        }
        break;
      }
      case "refreshQuota": {
        const client = this.client;
        if (!client) {
          this.post({
            type: "quota_refresh_complete",
            ...(msg.requestId ? { requestId: msg.requestId } : {}),
            ok: false,
            hasQuota: false,
            message: t("尚未连接到 ZCode。"),
          });
          break;
        }
        let outcome: { ok: boolean; hasQuota: boolean; message?: string; superseded?: boolean };
        try {
          outcome = await client.refreshQuotaNow({ manual: true });
        } catch (error) {
          logWarn("refreshQuota failed", error);
          outcome = { ok: false, hasQuota: false, message: userFacingError(error) };
        }
        if (this.disposed || client !== this.client) break;
        this.post({
          type: "quota_refresh_complete",
          ...(msg.requestId ? { requestId: msg.requestId } : {}),
          ...outcome,
        });
        break;
      }
      case "historyRenderTiming": {
        const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;
        const source = msg.historyRenderSource === "transcript-sync" || msg.historyRenderSource === "older" ? msg.historyRenderSource : "snapshot";
        logInfo("history render", {
          source,
          syncMs: count(msg.historySyncMs),
          twoFrameMs: count(msg.historyFrameMs),
          itemCount: count(msg.historyItemCount),
          previousDomRows: count(msg.historyPreviousDomRows),
          currentDomRows: count(msg.historyCurrentDomRows),
          truncated: msg.historyTruncated === true,
          visible: msg.historyVisible === true,
          renderMode: msg.historyRenderMode === "append" ? "append" : "full",
        });
        break;
      }
      case "responsePainted":
        if (msg.sessionId && msg.timingId) this.sendTiming.visible(msg.sessionId, msg.timingId, msg.frameWaitMs);
        break;
      case "copyDiagnostics":
        await this.copyDiagnostics();
        break;
      case "copyLog": {
        try {
          const text = readRedactedLog(os.homedir());
          if (text) await vscode.env.clipboard.writeText(text);
          this.post({ type: "toast", text: t(text ? "日志已脱敏并复制，分享前请再检查一遍。" : "当前没有可复制的日志。") });
        } catch (error) {
          logWarn("copyLog failed", error);
          this.post({ type: "toast", text: userFacingError(error) });
        }
        break;
      }
      case "setLanguage": {
        if (!LANGUAGE_SETTINGS.includes(msg.language as LanguageSetting)) {
          this.pushLanguage();
          break;
        }
        try {
          await vscode.workspace.getConfiguration("zcode").update("language", msg.language, vscode.ConfigurationTarget.Global);
        } catch (error) {
          logWarn("language setting save failed", error);
          this.post({ type: "toast", text: userFacingError(error) });
        } finally {
          this.pushLanguage();
        }
        break;
      }
      case "setModelInitialsOnly": {
        if (typeof msg.enabled !== "boolean") break;
        try {
          await this.updateBooleanSetting("modelInitialsOnly", msg.enabled);
        } catch (error) {
          logWarn("model initials setting save failed", error);
        } finally {
          this.pushModelInitialsOnly();
        }
        break;
      }
      case "setModelAbbreviation": {
        const key = sanitizeModelAbbreviationKey(msg.abbreviationKey);
        if (!key) {
          this.pushModelAbbreviations();
          break;
        }
        await this.serializeModelAbbreviationChange(async () => {
          try {
            const next = setModelAbbreviationEntry(this.modelAbbreviations(), key, msg.abbreviation ?? "");
            await this.updateModelAbbreviations(next);
          } catch (error) {
            logWarn("model abbreviation setting save failed", error);
          } finally {
            this.pushModelAbbreviations();
          }
        });
        break;
      }
      case "setShowTurnSpeed": {
        if (typeof msg.enabled !== "boolean") break;
        try {
          await this.updateBooleanSetting("showTurnSpeed", msg.enabled);
        } catch (error) {
          logWarn("turn speed setting save failed", error);
        } finally {
          this.pushShowTurnSpeed();
        }
        break;
      }
      case "setDesktopPlugins": {
        if (typeof msg.enabled !== "boolean" || !DESKTOP_PLUGIN_CHOICES.some(choice => choice.id === msg.text)) break;
        try { await this.updateDesktopPlugin(msg.text!, msg.enabled); }
        finally { this.pushDesktopPlugins(); }
        break;
      }
      case "installMathFonts":
        await this.enableMathFonts();
        break;
      case "setChrome": {
        const current = this.composerChrome();
        const key = msg.chromeKey as keyof ComposerChrome | undefined;
        if (!key || !(key in current) || typeof msg.enabled !== "boolean") break;
        try {
          await this.context.globalState.update("composerChrome", { ...current, [key]: msg.enabled });
        } catch (e) {
          logWarn("composer chrome save failed", e);
        } finally {
          this.pushChrome();
        }
        break;
      }
      case "setNewSessionDefaults": {
        const defaults = normalizeNewSessionDefaults(msg.defaults);
        try {
          await this.context.globalState.update(NEW_SESSION_DEFAULTS_KEY, defaults);
        } catch (error) {
          logWarn("new-session defaults save failed", error);
        } finally {
          this.pushNewSessionDefaults();
        }
        break;
      }
      case "refreshReferenceCatalog":
        if (msg.sessionId && msg.sessionId === this.client?.currentSessionId) {
          this.client.refreshSkillCatalog();
          this.client.refreshSubagentCatalog();
        }
        break;
      case "loadSubagentDetails": {
        const client = this.client;
        if (!client || typeof msg.sessionId !== "string" || msg.sessionId !== client.currentSessionId
            || typeof msg.parentToolCallId !== "string" || !msg.parentToolCallId || msg.parentToolCallId.length > 256
            || typeof msg.childSessionId !== "string" || !msg.childSessionId || msg.childSessionId.length > 256) break;
        await client.loadSubagentDetails(msg.parentToolCallId, msg.childSessionId);
        break;
      }
      case "ready": {
        // The page posts "ready" once per load. A reload without a new
        // resolveWebviewView (Reload Webviews, renderer recovery) is still a
        // blank page that needs the full state again.
        const epoch = ++this.webviewEpoch;
        this.contextViewReady = false;
        this.clearSentTurnSpeeds();
        this.sentTurnSpeedView = null;
        this.pushLanguage();
        this.pushChrome();
        this.pushModelInitialsOnly();
        this.pushModelAbbreviations();
        this.pushShowTurnSpeed(false);
        this.pushDesktopPlugins();
        this.pushNewSessionDefaults();
        void this.syncMathFonts();
        const pendingStartup = this.starting;
        const activeViewHandoff = this.currentViewReset?.viewGen === this.switchTicket
          && (this.client?.viewChanging || this.failedViewChange?.viewGen === this.switchTicket);
        const needsStartup = !!pendingStartup
          || (!this.liveClient && !this.lastStartupFailure)
          || (!!this.liveClient && this.liveClient.sessionAttached === false && !activeViewHandoff && !this.lastStartupFailure);
        if (needsStartup) {
          // Local context can reach the composer while login or resume is pending.
          this.postStartupPhase();
          this.contextViewReady = true;
          this.flushContextChips();
          this.flushOpenSettings();
          this.flushOpenFind();
          await (pendingStartup ?? this.startZCode({ resetClient: !!this.client }));
        }
        if (epoch !== this.webviewEpoch) break;
        if (this.lastStartupFailure && !this.attachedClient) {
          this.post({
            type: "session_error",
            message: this.lastStartupFailure.message,
            ...(this.lastStartupFailure.stage ? { recoveryStage: this.lastStartupFailure.stage } : {}),
          });
        } else if (this.liveClient && this.pushedEpoch !== epoch) {
          const reset = this.currentViewReset;
          const failure = this.failedViewChange?.viewGen === this.switchTicket ? this.failedViewChange : undefined;
          if (reset?.viewGen === this.switchTicket && (this.client?.viewChanging || failure)) {
            // Restore the handoff, including any failure already delivered to the old page.
            this.post(reset);
            if (failure) this.post(failure);
          } else if (this.attachedClient) {
            await this.pushSessionState({ forceHistory: true });
            this.client?.refreshSkillCatalog();
            this.client?.refreshSubagentCatalog();
          }
        }
        if (epoch !== this.webviewEpoch) break;
        this.pushEditorContext();
        this.contextViewReady = true;
        this.flushContextChips();
        this.flushOpenSettings();
        this.flushOpenFind();
        break;
      }
      case "fileReferenceDetails": {
        const document=(vscode.workspace.textDocuments ?? []).find(doc=>msg.path && sameWorkspacePath(doc.uri.fsPath,msg.path));
        this.post({type:"file_reference_details",path:msg.path,sessionId:msg.sessionId,requestId:msg.requestId,dirty:document?.isDirty});
        break;
      }
      case "searchWorkspaceFiles": {
        const root=this.workspacePath,query=(msg.text || "").slice(0,128);
        if (!msg.requestId) break;
        this.fileSearchCancellation?.cancel();this.fileSearchCancellation?.dispose();
        const cancellation=new vscode.CancellationTokenSource();this.fileSearchCancellation=cancellation;
        if (!root) { this.post({type:"workspace_files",requestId:msg.requestId,sessionId:msg.sessionId,files:[],error:"noWorkspace"});break; }
        try {
          this.pushEditorContext();
          let cache=this.fileSearchCache;
          if (!cache || cache.root!==root || cache.query!==query || Date.now()-cache.at>15000) {
            const lists=await Promise.all(workspaceSearchPatterns(query).map(pattern=>vscode.workspace.findFiles(new vscode.RelativePattern(root,pattern),"**/{.git,node_modules,.venv,venv,dist,build,out}/**",query ? 5000 : 1000,cancellation.token)));
            if(cancellation.token.isCancellationRequested || root!==this.workspacePath)break;
            cache={root,query,at:Date.now(),files:lists.flat().map(uri=>path.relative(root,uri.fsPath))};
            if(root===this.workspacePath)this.fileSearchCache=cache;
          }
          const recent=[...this.recentFiles,...(vscode.workspace.textDocuments ?? []).filter(doc=>doc.uri.scheme==="file").map(doc=>doc.uri.fsPath)].map(file=>path.relative(root,file)).filter(file=>file && !path.isAbsolute(file) && file!==".." && !file.startsWith(".."+path.sep) && !/(^|[\\/])(?:node_modules|\.git|dist|build|out|\.venv|venv)([\\/]|$)/.test(file));
          const files=rankWorkspaceFiles([...recent,...cache.files],query,40,recent).map(relPath=>({relPath,path:path.join(root,relPath)}));
          const folders=rankWorkspaceFiles(workspaceDirectories([...recent,...cache.files]),query,15).map(relPath=>({relPath,path:path.join(root,relPath)}));
          if(!cancellation.token.isCancellationRequested)this.post({type:"workspace_files",requestId:msg.requestId,sessionId:msg.sessionId,files,folders});
        } catch {
          if(!cancellation.token.isCancellationRequested)this.post({type:"workspace_files",requestId:msg.requestId,sessionId:msg.sessionId,files:[],error:"searchFailed"});
        }
        break;
      }
      case "pickAttachments": {
        const client = this.client;
        const owner = client?.currentSessionId;
        if (!client || !owner || (msg.sessionId && msg.sessionId !== owner)) break;
        const files = await vscode.window.showOpenDialog({ canSelectMany: true, canSelectFolders: false, defaultUri: vscode.Uri.file(this.workspacePath || os.homedir()) });
        this.post({type:"attachment_picker_closed", sessionId:owner});
        if (!files) break;
        await this.attachFiles(files, client, owner, msg.maxImages, msg.edit === true, msg.editRequestId);
        break;
      }
      case "attachFileUris": {
        const client = this.client; const owner = msg.sessionId;
        if (!client || !owner || owner !== client.currentSessionId || !Array.isArray(msg.uris)) break;
        await this.attachFiles(localAttachmentUris(msg.uris), client, owner, msg.maxImages, msg.edit === true, msg.editRequestId);
        break;
      }
      case "uploadImage": {
        const client = this.client;
        const owner = msg.sessionId;
        try {
          if (!client || !owner) throw new Error(t("会话已切换，请在当前会话重新发送。"));
          const bytes = decodeImage(msg.dataUrl || "");
          const attachment = await client.uploadImage(bytes, msg.fileName || "image.png", owner);
          this.post({ type: "image_ready", sessionId: owner, imageId: msg.imageId, attachment, ...(msg.edit ? {edit:true, editRequestId:msg.editRequestId} : {}) });
        } catch (error) { this.post({ type: "image_failed", sessionId: owner, imageId: msg.imageId, message: userFacingError(error), ...(msg.edit ? {edit:true, editRequestId:msg.editRequestId} : {}) }); }
        break;
      }
      case "thumbnailImage":
      case "previewImage": {
        try {
          const attachment = readImageAttachments(msg.attachments)[0];
          if (!this.client || !msg.sessionId || !attachment) break;
          const bytes = await this.client.readImage(attachment, msg.sessionId, Number.isSafeInteger(msg.rowId) && msg.entityId && Number.isSafeInteger(msg.attachmentIndex) && msg.attachmentIndex! >= 0 ? {target:{rowId:msg.rowId!,entityId:msg.entityId},attachmentIndex:msg.attachmentIndex!} : undefined);
          this.post({ type: msg.type === "thumbnailImage" ? "image_thumbnail" : "image_preview", requestId: msg.requestId, dataUrl: "data:" + attachment.mime + ";base64," + bytes.toString("base64") });
        } catch (error) {
          if(msg.type === "thumbnailImage")this.post({type:"image_thumbnail",requestId:msg.requestId});
          else this.post({ type: "toast", message: userFacingError(error) });
        }
        break;
      }
      case "send": {
        let sessionId = msg.sessionId || this.client?.currentSessionId;
        const timingId = randomUUID();
        let planModeApplied = false;
        if (sessionId && sessionId === this.client?.currentSessionId) this.sendTiming.start(sessionId, timingId, msg.sentAt);
        try {
          if (!this.liveClient) await this.startZCode({ resetClient: !!this.client });
          const client = this.client;
          sessionId ||= client?.currentSessionId;
          const isCurrent = this.viewScope();
          if (!client || (!msg.text && !readImageAttachments(msg.attachments).length)) throw new Error(t("当前没有可发送的内容。"));
          if (msg.planMode && (!msg.sessionId || msg.sessionId !== client.currentSessionId)) throw new Error(t("会话已切换，请在当前会话重新发送。"));
          if (msg.sessionId && msg.sessionId !== client.currentSessionId) throw new Error(t("会话已切换，请在当前会话重新发送。"));
          await this.withSendModel(client, async () => {
            if (msg.planMode) {
              await client.setMode("plan");
              if (client !== this.client || !sessionId || client.currentSessionId !== sessionId) {
                throw new Error(t("会话已切换，请在当前会话重新发送。"));
              }
              planModeApplied = true;
            }
            const prompt = buildPrompt(msg.text || "", prepareFileContext(msg.chips ?? [], this.workspacePath, vscode.workspace.textDocuments ?? []), this.sessionReferences(msg.sessionRefs));
            this.sendTiming.mark(timingId, "promptPreparedMs");
            const sentSessionId = sessionId ?? client.currentSessionId ?? "";
            const hadPriorUserMessage = this.sessionsWithUserMessages.has(sentSessionId);
            await client.sendMessage(prompt, readImageAttachments(msg.attachments), msg.commandId);
            this.sendTiming.admitted(timingId);
            this.flushSwitchBanner(sentSessionId, hadPriorUserMessage);
            if (sentSessionId) this.sessionsWithUserMessages.add(sentSessionId);
            this.post({ type: "send_admitted", commandId: msg.commandId, sessionId: sessionId ?? undefined });
            if (isCurrent()) this.indexCurrentSession();
          });
        } catch (error) {
          if (error instanceof SendStatusUnknownError) {
            this.sendTiming.end("timeout", timingId);
            this.post({ type: "send_unconfirmed", commandId: msg.commandId, sessionId,
              message: userFacingError(error), running: error.running });
            break;
          }
          this.sendTiming.end("rejected", timingId);
          logError("send message failed", error);
          const client = this.client;
          if (msg.planMode && !planModeApplied && client && client.currentSessionId === sessionId) {
            this.post({ type: "session_controls", ...client.confirmedControls() });
          }
          this.post({ type: "send_rejected", commandId: msg.commandId, sessionId,
            text: msg.recoveryText ?? msg.text, chips: msg.chips ?? [], ...(msg.sessionRefs?.length ? { sessionRefs: msg.sessionRefs } : {}), ...(readImageAttachments(msg.attachments).length ? { attachments: readImageAttachments(msg.attachments) } : {}), ...(msg.keepDraft === false ? { keepDraft: false } : {}), message: userFacingError(error) });
        }
        break;
      }
      case "stop":
        await this.client?.stopGeneration();
        break;
      case "newSession":
        await this.newSession();
        break;
      case "listSessions":
        try {
          await this.refreshSessions(!!msg.includeArchived, undefined, msg.listVisible === true, msg.loadMore === true);
        } finally {
          // Even superseded/hidden failures must release the requesting button.
          if (msg.requestId) this.post({ type: "session_list_complete", requestId: msg.requestId });
        }
        break;
      case "switchSession":
        if (msg.sessionId) await this.switchSession(msg.sessionId);
        break;
      case "loadOlder":
      case "loadThrough": {
        const client = this.client;
        const sessionId = client?.currentSessionId;
        const viewGen = this.switchTicket;
        if (!client || !sessionId || !msg.oldestId || (msg.type === "loadThrough" && !msg.messageId)) break;
        if ((msg.sessionId && msg.sessionId !== sessionId) || (msg.viewGen !== undefined && msg.viewGen !== viewGen)) break;
        const isCurrent = () => client === this.client && sessionId === client.currentSessionId && viewGen === this.switchTicket;
        try {
          const page = await client.olderMessages(msg.oldestId, msg.type === "loadThrough" ? msg.messageId : undefined);
          if (isCurrent()) {
            const olderTurnIds = this.extractCompletedTurnIds(page.items);
            if (olderTurnIds.length) {
              this.lastHistoryTurnIds = [...new Set([...olderTurnIds, ...this.lastHistoryTurnIds])];
            }
            const result = this.showTurnSpeed() && olderTurnIds.length
              ? this.turnSpeeds.readWithRoots(sessionId, olderTurnIds)
              : { speeds: {}, roots: {} };
            this.rememberSentTurnSpeeds(result.speeds, result.roots);
            this.post({
              type: "historyOlder",
              sessionId,
              viewGen,
              requestId: msg.requestId,
              items: page.items,
              more: page.more,
              ...(Object.keys(result.speeds).length ? { turnSpeeds: result.speeds } : {}),
              ...(Object.keys(result.roots).length ? { turnSpeedRoots: result.roots } : {}),
              ...(msg.type === "loadThrough" ? { jumpId: msg.messageId } : {}),
            });
          }
        } catch (error) {
          logWarn("history page load failed", error);
          if (isCurrent()) this.post({ type: "history_load_failed", sessionId, viewGen, requestId: msg.requestId,
            ...(msg.type === "loadThrough" ? { jumpId: msg.messageId } : {}), message: userFacingError(error) });
        }
        break;
      }
      case "archiveSession":
        if (msg.sessionId) await this.runWebviewSessionAction(msg.sessionId, msg.actionRequestId, () => this.archiveSession(msg.sessionId!, true));
        break;
      case "unarchiveSession":
        if (msg.sessionId) await this.runWebviewSessionAction(msg.sessionId, msg.actionRequestId, () => this.archiveSession(msg.sessionId!, false));
        break;
      case "pinSession":
        if (msg.sessionId) await this.runWebviewSessionAction(msg.sessionId, msg.actionRequestId, () => this.pinSession(msg.sessionId!, true));
        break;
      case "unpinSession":
        if (msg.sessionId) await this.runWebviewSessionAction(msg.sessionId, msg.actionRequestId, () => this.pinSession(msg.sessionId!, false));
        break;
      case "deleteSession":
        if (msg.sessionId) await this.runWebviewSessionAction(msg.sessionId, msg.actionRequestId, () => this.deleteSession(msg.sessionId!));
        break;
      case "renameSession":
        if (msg.sessionId) {
          await this.runWebviewSessionAction(msg.sessionId, msg.actionRequestId, async () => {
            if (msg.commit && msg.title) {
              if (msg.actionRequestId) this.post({ type: "session_action_started", sessionId: msg.sessionId, actionRequestId: msg.actionRequestId, action: "rename" });
              await this.applyRename(msg.sessionId!, msg.title!);
            } else await this.renameSession(msg.sessionId!, msg.title, msg.actionRequestId);
          });
        }
        break;
      case "selectModel": {
        if (!msg.providerId || !msg.modelId) break;
        const client = this.client;
        if (!msg.restart && (!client || !msg.sessionId
          || msg.sessionId !== client.currentSessionId || msg.viewGen !== this.switchTicket)) break;
        await this.selectModel(msg.providerId, msg.modelId, !!msg.restart);
        break;
      }
      case "retry":
        await this.startZCode({ force: true });
        break;
      case "retryTurn": {
        const client = this.client;
        const sessionId = msg.sessionId;
        const rowId = msg.rowId;
        const entityId = msg.entityId;
        const ticket = this.switchTicket;
        try {
          if (
            !client || !sessionId || sessionId !== client.currentSessionId ||
            (msg.viewGen !== undefined && msg.viewGen !== ticket) ||
            typeof rowId !== "number" || !Number.isInteger(rowId) || !entityId
          ) {
            throw new Error(t("会话已切换，请在当前会话重新发送。"));
          }
          await this.withSendModel(client, async () => {
            if (client !== this.client || client.currentSessionId !== sessionId || ticket !== this.switchTicket) {
              throw new Error(t("会话已切换，请在当前会话重新发送。"));
            }
            await client.retryTurn({ rowId, entityId });
          });
        } catch (error) {
          logWarn("retryTurn failed", error);
          this.post({ type: "toast", text: t("重新生成失败：{0}", { 0: userFacingError(error) }) });
        } finally {
          if (msg.requestId) this.post({ type: "turn_action_complete", action: "retryTurn", requestId: msg.requestId });
        }
        break;
      }
      case "forkAssistant": {
        const client = this.client;
        const sessionId = msg.sessionId;
        const rowId = msg.rowId;
        const entityId = msg.entityId;
        const ticket = this.switchTicket;
        try {
          if (
            !client || !sessionId || sessionId !== client.currentSessionId ||
            (msg.viewGen !== undefined && msg.viewGen !== ticket) ||
            typeof rowId !== "number" || !Number.isInteger(rowId) || !entityId
          ) {
            throw new Error(t("会话已切换，请在当前会话重新发送。"));
          }
          const childSessionId = await client.forkAssistant({ rowId, entityId });
          if (client === this.client && ticket === this.switchTicket) {
            try {
              await this.switchSession(childSessionId);
              if (client === this.client && client.currentSessionId === childSessionId) {
                this.post({ type: "toast", text: t("已从此处分叉出新会话") });
              }
            } catch (switchError) {
              logWarn("forkAssistant switchSession failed", switchError);
              void this.refreshSessions(false);
              this.post({ type: "toast", text: t("分叉会话失败：{0}", { 0: userFacingError(switchError) }) });
            }
          } else if (client === this.client) {
            void this.refreshSessions(false);
          }
        } catch (error) {
          logWarn("forkAssistant failed", error);
          this.post({ type: "toast", text: t("分叉会话失败：{0}", { 0: userFacingError(error) }) });
        } finally {
          if (msg.requestId) this.post({ type: "turn_action_complete", action: "forkAssistant", requestId: msg.requestId });
        }
        break;
      }
      case "insertCode": {
        const code = msg.text ?? "";
        if (!code) break;
        await this.insertCodeIntoEditor(code, msg.codeLanguage);
        break;
      }
      case "retryLast": {
        const ticket = this.switchTicket;
        const attachments = readImageAttachments(msg.attachments);
        let planModeApplied = false;
        let client = this.client;
        let sessionId = msg.sessionId || client?.currentSessionId;
        if (!msg.text && !attachments.length) break;
        try {
          if (!this.liveClient) {
            await this.startZCode({ resetClient: !!this.client });
            client = this.client;
            sessionId ||= client?.currentSessionId;
          }
          const assertRetryOwner = (candidate: ZCodeClient | null): ZCodeClient => {
            if (!candidate || candidate !== this.client || !sessionId || candidate.currentSessionId !== sessionId || ticket !== this.switchTicket) {
              throw new Error(t("会话已切换，请在当前会话重新发送。"));
            }
            return candidate;
          };
          const retryClient = assertRetryOwner(client);
          await this.withSendModel(retryClient, async () => {
            const activeClient = assertRetryOwner(client);
            if (msg.planMode) {
              await activeClient.setMode("plan");
              assertRetryOwner(activeClient);
              planModeApplied = true;
            }
            const prompt = buildPrompt(msg.text || "", prepareFileContext(msg.chips ?? [], this.workspacePath, vscode.workspace.textDocuments ?? []), this.sessionReferences(msg.sessionRefs));
            const sentSessionId = sessionId ?? activeClient.currentSessionId ?? "";
            const hadPriorUserMessage = this.sessionsWithUserMessages.has(sentSessionId);
            await activeClient.sendMessage(prompt, attachments, msg.commandId);
            this.flushSwitchBanner(sentSessionId, hadPriorUserMessage);
            if (sentSessionId) this.sessionsWithUserMessages.add(sentSessionId);
            if (msg.commandId) this.post({ type: "send_admitted", commandId: msg.commandId, sessionId });
            if (activeClient === this.client && activeClient.currentSessionId === sessionId && ticket === this.switchTicket) this.indexCurrentSession();
          });
        } catch (error) {
          if (error instanceof SendStatusUnknownError) {
            this.post({ type: "send_unconfirmed", commandId: msg.commandId, sessionId,
              message: userFacingError(error), running: error.running });
            break;
          }
          logError("retry last message failed", error);
          if (msg.planMode && !planModeApplied && client && client === this.client && client.currentSessionId === sessionId && ticket === this.switchTicket) {
            this.post({ type: "session_controls", ...client.confirmedControls() });
          }
          this.post({
            type: "send_rejected",
            sessionId,
            ...(msg.commandId ? { commandId: msg.commandId } : {}),
            text: msg.recoveryText ?? msg.text,
            chips: msg.chips ?? [],
            ...(msg.sessionRefs?.length ? { sessionRefs: msg.sessionRefs } : {}),
            ...(attachments.length ? { attachments } : {}),
            message: userFacingError(error),
          });
        }
        break;
      }
      case "openRecoverySettings":
        if (msg.setting === "binaryPath" || msg.setting === "nodePath") await this.runRecoveryAction(msg.setting);
        break;
      case "openWorkspacePathSettings":
        await this.openWorkspacePathSettings();
        break;
      case "promptDesktopPluginSkill": {
        const name = msg.text?.trim() || "";
        const plugin = desktopPluginForSkill(name);
        if (!plugin) break;
        const enable = t("允许此插件");
        const open = t("打开设置");
        const action = await vscode.window.showInformationMessage(
          t("{0} 所属插件已关闭。允许后会记住并重启当前会话，仍遵循桌面端原有开关。", { 0: name }),
          enable,
          open,
        );
        if (action === enable) {
          await this.updateDesktopPlugin(plugin, true);
        } else if (action === open) {
          this.showChromeSettings("enable-desktop-plugins");
        }
        break;
      }
      case "openCommunity":
        try {
          await vscode.env.openExternal(vscode.Uri.parse(COMMUNITY_URL));
        } catch (error) {
          logWarn("openCommunity failed", error);
          this.post({ type: "toast", text: userFacingError(error) });
        }
        break;
      case "showLog":
        getLog().show(true);
        break;
      case "openFile":
        if (msg.path) await this.openWorkspaceFile(msg.path);
        break;
      case "openMarkdownFile":
        if (msg.path && msg.sessionId && msg.sessionId === this.client?.currentSessionId) {
          await this.openMarkdownFile(msg.path, msg.line, msg.endLine);
        }
        break;
      case "openDiff":
        if (msg.fileChange) {
          try {
            await this.openFileDiff(msg.fileChange);
          } catch (error) {
            logWarn("openFileDiff failed", error);
            vscode.window.showErrorMessage(t("无法打开 {0}：{1}", { 0: msg.fileChange.path, 1: userFacingError(error) }));
          }
        }
        break;
      case "editLast": {
        if (!msg.editRequestId || !msg.commandId) break;
        const rejectEdit = (message: string) => {
          this.post({
            type: "query_edit_rejected",
            sessionId: msg.sessionId,
            viewGen: msg.viewGen,
            editRequestId: msg.editRequestId,
            commandId: msg.commandId,
            entityId: msg.entityId,
            message,
          });
        };
        if (msg.viewGen !== this.switchTicket || !this.client || !msg.sessionId || msg.sessionId !== this.client.currentSessionId) {
          rejectEdit(t("会话已切换，请在当前会话重新发送。"));
          break;
        }
        if ((!msg.text && !readImageAttachments(msg.attachments).length) || msg.rowId == null || !msg.entityId) {
          rejectEdit(t("这次编辑没有生效"));
          break;
        }
        const client = this.client;
        const sessionId = msg.sessionId;
        const isCurrent = this.viewScope();
        try {
          const editedPrompt = buildPrompt(msg.text || "", [], this.sessionReferences(msg.sessionRefs, { allowFallbackTitle: true }));
          await this.withSendModel(client, () => client.editUserQuery(
            { rowId: msg.rowId!, entityId: msg.entityId! },
            editedPrompt,
            msg.workspaceMode === "rewind" ? "rewind" : "preserve",
            readImageAttachments(msg.attachments)
          ));
          if (!isCurrent() || client !== this.client || client.currentSessionId !== sessionId) break;
          this.post({ type: "query_rewound", text: editedPrompt, sessionId, viewGen: msg.viewGen, editRequestId: msg.editRequestId, commandId: msg.commandId, entityId: msg.entityId, attachments: readImageAttachments(msg.attachments) });
          this.flushSwitchBanner(sessionId, msg.rowId > 1);
          this.indexCurrentSession();
        } catch (e) {
          if (!isCurrent()) break;
          logWarn("editUserQuery failed", e);
          rejectEdit(userFacingError(e));
        }
        break;
      }
      case "loadFileChanges":
        if (this.client && msg.rowId != null && msg.entityId && msg.turnId) {
          const isCurrent = this.viewScope();
          try {
            const files = await this.client.conversationFileChanges({
              rowId: msg.rowId,
              entityId: msg.entityId,
            });
            if (!isCurrent()) break;
            this.post({ type: "file_changes", turnId: msg.turnId, requestId: msg.requestId, files });
          } catch (e) {
            if (!isCurrent()) break;
            logWarn("fileChanges failed", e);
            this.post({
              type: "file_changes",
              requestId: msg.requestId,
              turnId: msg.turnId,
              files: [],
              error: userFacingError(e),
            });
          }
        }
        break;
      case "loadPreviewFiles":
        if (this.client && msg.sessionId === this.client.currentSessionId && msg.turnId && msg.signature &&
            Array.isArray(msg.previewCandidates)) {
          const isCurrent = this.viewScope();
          const candidates = msg.previewCandidates.filter((value): value is string =>
            typeof value === "string" && value.length <= 2048).slice(0, 15);
          const needsChanges = candidates.some(value => {
            const kind = previewFileKind(value)?.kind;
            return kind === "markdown" || kind === "html";
          });
          let changedPaths: string[] = [];
          if (needsChanges && msg.fileChangesState !== "reverted" && msg.rowId != null && msg.entityId) {
            try {
              const files = await this.client.conversationFileChanges({ rowId: msg.rowId, entityId: msg.entityId });
              changedPaths = files.map(file => file.path);
            } catch (e) {
              logWarn("Could not verify preview file changes", e);
            }
          }
          if (!isCurrent()) break;
          this.post({ type: "preview_files", sessionId: msg.sessionId, turnId: msg.turnId,
            signature: msg.signature,
            cards: previewFilesForReply(this.workspaceRoots(), candidates, changedPaths, msg.fileChangesState) });
        }
        break;
      case "rewindFiles":
        if (this.client && !this.rewindInFlight && msg.sessionId && msg.sessionId === this.client.currentSessionId && msg.rowId != null && msg.entityId) {
          const client = this.client;
          const sessionId = msg.sessionId;
          const isCurrent = this.viewScope();
          const target = { rowId: msg.rowId, entityId: msg.entityId };
          const skipPaths = msg.skipPaths ?? [];
          this.rewindInFlight = true;
          try {
            if (skipPaths.length) {
              // A prior per-file revert changed disk state, so the backend's
              // whole-turn plan would reject it as externally modified.
              const reverted = await this.rewindRemainingFiles(client, target, skipPaths);
              if (!isCurrent() || client !== this.client || client.currentSessionId !== sessionId) break;
              if (reverted.length) {
                this.recordRevertedTurnFiles(sessionId, msg.turnId, reverted);
                this.post({ type: "files_reverted", sessionId, turnId: msg.turnId, paths: reverted });
              }
            } else {
              await client.rewindTurnFiles(target);
              if (!isCurrent() || client !== this.client || client.currentSessionId !== sessionId) break;
            }
            this.post({ type: "toast", text: t("已撤销这些文件改动") });
          } catch (e) {
            if (!isCurrent()) break;
            logWarn("applyFileRewind failed", e);
            this.post({ type: "toast", text: userFacingError(e) });
          } finally {
            this.rewindInFlight = false;
          }
        }
        break;
      case "rewindFile":
        if (this.client && !this.rewindInFlight && msg.sessionId && msg.sessionId === this.client.currentSessionId &&
            msg.rowId != null && msg.entityId && msg.path && msg.turnId) {
          const client = this.client;
          const sessionId = msg.sessionId;
          const isCurrent = this.viewScope();
          this.rewindInFlight = true;
          try {
            await this.rewindFile(client, { rowId: msg.rowId, entityId: msg.entityId }, msg.path);
            if (!isCurrent() || client !== this.client || client.currentSessionId !== sessionId) break;
            this.recordRevertedTurnFiles(sessionId, msg.turnId, [msg.path]);
            this.post({ type: "file_reverted", sessionId, turnId: msg.turnId, path: msg.path });
          } catch (e) {
            if (!isCurrent()) break;
            logWarn("rewindFile failed", e);
            this.post({ type: "toast", text: userFacingError(e) });
          } finally {
            this.rewindInFlight = false;
          }
        }
        break;
      case "openGitDiff":
        if (msg.path && msg.patches) {
          try {
            await this.openGitDiff(msg.path, msg.patches, !!msg.reverted);
          } catch (error) {
            logWarn("openGitDiff failed", error);
            vscode.window.showErrorMessage(t("无法打开 {0}：{1}", { 0: msg.path, 1: userFacingError(error) }));
          }
        }
        break;
      case "copy":
        if (msg.text) {
          try {
            await vscode.env.clipboard.writeText(msg.text);
            this.post({ type: "copied" });
          } catch (error) {
            logWarn("copy failed", error);
            this.post({ type: "toast", text: userFacingError(error) });
          }
        }
        break;
      case "permissionAnswer":
        if (msg.requestId && msg.optionId) {
          this.client?.answerPermission(msg.requestId, msg.optionId);
        }
        break;
      case "userInputAnswer":
        if (msg.requestId && msg.action) {
          this.client?.answerUserInput(msg.requestId, {
            action: msg.action,
            content: msg.content,
            reason: msg.reason,
          });
        }
        break;
      case "setMode":
        if (msg.mode && msg.sessionId && msg.sessionId === this.client?.currentSessionId
          && (msg.viewGen === undefined || msg.viewGen === this.switchTicket)) {
          const client = this.client;
          const ticket = this.switchTicket;
          try {
            await client.setMode(msg.mode);
          } catch (e) {
            logError("setMode failed", e);
            if (client !== this.client || msg.sessionId !== client.currentSessionId || ticket !== this.switchTicket) break;
            this.post({ type: "session_controls", ...client.confirmedControls() });
            vscode.window.showErrorMessage(t("切换权限模式失败：{0}", { 0: userFacingError(e) }));
          }
        }
        break;
      case "setThoughtLevel":
        if (msg.thoughtLevel && msg.sessionId && msg.sessionId === this.client?.currentSessionId && msg.viewGen === this.switchTicket) {
          const client = this.client;
          const ticket = this.switchTicket;
          try {
            await client?.setThoughtLevel(msg.thoughtLevel);
          } catch (e) {
            logError("setThoughtLevel failed", e);
            if (client !== this.client || msg.sessionId !== client?.currentSessionId || ticket !== this.switchTicket) break;
            this.post({ type: "session_controls", ...client.confirmedControls() });
            vscode.window.showErrorMessage(
              t("切换推理强度失败：{0}", { 0: userFacingError(e) })
            );
          }
        }
        break;
    }
  }

  private sessionReferences(
    references?: SessionReference[],
    options?: { allowFallbackTitle?: boolean }
  ): SessionReference[] {
    if (!Array.isArray(references)) return [];
    const available = new Map(this.sessionListViews.active.sessions.map(session => [session.sessionId, session.title]));
    const archived = options?.allowFallbackTitle
      ? new Map(this.sessionListViews.archived.sessions.map(session => [session.sessionId, session.title]))
      : undefined;
    const seen = new Set<string>();
    return references.flatMap(reference => {
      if (!reference || typeof reference.sessionId !== "string" || !/^sess_[A-Za-z0-9_-]+$/.test(reference.sessionId)) {
        throw new Error(t("引用的会话已不可用，请重新搜索后添加。"));
      }
      if (seen.has(reference.sessionId)) return [];
      const fallback = options?.allowFallbackTitle && typeof reference.title === "string" ? reference.title.trim() : "";
      const title = available.get(reference.sessionId) ?? archived?.get(reference.sessionId) ?? (fallback || undefined);
      if (!title) throw new Error(t("引用的会话已不可用，请重新搜索后添加。"));
      seen.add(reference.sessionId);
      return [{ sessionId: reference.sessionId, title }];
    });
  }

  async newSession(): Promise<void> {
    const waitingForStartup = !!this.starting;
    // A user action must still run after the shared startup promise settles.
    while (this.starting) await this.starting.catch(() => undefined);
    if (this.disposed) return;
    const client = this.liveClient;
    if (!client || (waitingForStartup && !client.sessionAttached)) {
      await this.startZCode({ createNew: true, resetClient: !!this.client });
      return;
    }
    const prep = ++this.newSessionPrepToken;
    const initialTicket = this.switchTicket;
    const prepStale = () => prep !== this.newSessionPrepToken || initialTicket !== this.switchTicket || client !== this.client;
    let ticket: number | undefined;
    let recoveryLogin: ResolveResult | undefined;
    let creating = false;
    try {
      const defaults = this.newSessionDefaults();
      const modelOverride = defaults.model
        ? ""
        : vscode.workspace.getConfiguration("zcode").get<string>("model") || "";
      const recoveryModel = !defaults.model && !modelOverride && this.recoveringAccountPlan ? this.recoveryModel : undefined;
      if (recoveryModel) defaults.model = recoveryModel;
      const resolved = await resolveRuntime({
        appVersion: this.desktopAppVersion,
        modelOverride,
        preferredProviderId: defaults.model?.providerId,
        preferredModelId: defaults.model?.modelId,
        strictPreferredProvider: !!recoveryModel,
      });
      if (prepStale()) return;
      this.picker = resolved.picker;
      this.disabledModelKeys = new Set(resolved.disabledModelKeys ?? []);
      this.managedProviderIds = new Set(resolved.managedProviderIds ?? []);
      this.providerInventoryAuthoritative = resolved.providerInventoryAuthoritative ?? false;
      if (resolved.ok && resolved.runtime) {
        this.setResolvedRuntime(resolved.runtime);
        client.setDefaultRuntime(resolved.runtime);
        syncCliConfig(resolved.runtime, readV2Config(), false);
      } else if (resolved.planUnavailable || this.recoveringAccountPlan) {
        // Never create a chat with a previously denied plan. Keep the current
        // conversation in place until the user chooses a recovery action.
        this.showLoginSetup(resolved, initialTicket);
        return;
      } else if (resolved.failedStartPlanFamily) {
        // An inconclusive balance response can reuse only this account's
        // already verified Start runtime, never a stale personal or paid key.
        const previous = this.runtime;
        const family = resolved.failedStartPlanFamily;
        const auth = previous && startPlanId(previous.providerId) === family + "-start-plan"
          ? await readStartPlanAuth(family) : null;
        if (prepStale()) return;
        if (!auth || !previous || auth.apiKey !== previous.apiKey || previous !== this.runtime) {
          this.showLoginSetup(resolved, initialTicket);
          return;
        }
        client.setDefaultRuntime(previous);
      } else if (!this.runtime) {
        vscode.window.showErrorMessage(
          resolved.reason || t("无法复用当前 ZCode 桌面端登录。")
        );
        this.showLoginSetup(resolved, initialTicket);
        return;
      }
      await client.prepareViewChange();
      if (prepStale()) {
        if (initialTicket === this.switchTicket && client === this.client) client.endViewChange();
        return;
      }
      ticket = ++this.switchTicket;
      this.clearTurnSpeedTimers();
      this.lastHistoryTurnIds = [];
      this.currentViewReset = { type: "view_reset", clear: true, viewGen: ticket };
      this.post(this.currentViewReset);
      creating = true;
      if (recoveryModel) recoveryLogin = resolved;
      await client.newSession(defaults, recoveryModel, ticket);
      recoveryLogin = undefined;
      if (ticket !== this.switchTicket || client !== this.client) return;
      if (client.currentSessionId) this.rememberSession(client.currentSessionId);
      await this.pushSessionState({ kind: "created" });
    } catch (e) {
      const currentOwner = ticket !== undefined
        ? ticket === this.switchTicket && client === this.client
        : !prepStale();
      if (currentOwner) {
        if (recoveryLogin) {
          logError("New session with selected API key failed", e);
          this.disposeClient();
          this.showLoginSetup({ ...recoveryLogin, reason: userFacingError(e), hint: undefined }, ticket ?? initialTicket, "create");
          return;
        }
        const sessionId = client.currentSessionId;
        if (creating && sessionId && ticket !== undefined) {
          this.post({ type: "session_ready", sessionId, kind: "created", title: client.currentTitle || t("新会话"), viewGen: ticket });
          this.post({ type: "stream_release" });
        }
        if (ticket !== undefined) client.endViewChange();
        const failure = ticket !== undefined
          ? { type: "session_error" as const, viewGen: ticket, message: userFacingError(e), failedCreate: creating && !sessionId }
          : { type: "session_error" as const, message: userFacingError(e) };
        if ("failedCreate" in failure && failure.failedCreate) this.failedViewChange = failure;
        this.post(creating ? failure : { type: "session_error", message: failure.message });
        if (client.currentSessionId && !client.sessionAttached && this.runtime && START_PLAN_PROVIDER.test(this.runtime.providerId)) {
          this.currentModel = undefined;
          this.post({ type: "models", needsSelection: true, available: this.modelChoices() });
        }
        logError("New session initialization failed", e);
      }
      throw e;
    } finally {
      if (ticket !== undefined && ticket === this.switchTicket && client === this.client) client.endViewChange();
    }
  }

  async stopGeneration(): Promise<void> {
    const isCurrent = this.viewScope();
    try { await this.client?.stopGeneration(); }
    catch (e) {
      if (isCurrent()) vscode.window.showErrorMessage(t("停止失败：{0}", { 0: userFacingError(e) }));
    }
  }

  pushEditorContext(): void {
    // Remember navigation for search ranking; never attach editor context implicitly.
    const uri=vscode.window.activeTextEditor?.document.uri;
    if(uri?.scheme==="file")this.recentFiles=[uri.fsPath,...this.recentFiles.filter(file=>!sameWorkspacePath(file,uri.fsPath))].slice(0,30);
  }

  private async attachFiles(files: readonly vscode.Uri[], client: ZCodeClient, owner: string, maxImages = 8, edit = false, editRequestId?: string): Promise<void> {
    let addedImages = 0;
    const limit = Number.isSafeInteger(maxImages) ? Math.max(0, Math.min(8, maxImages)) : 8;
    let warned = false;
        for (const uri of files.slice(0, 20)) {
          if (uri?.scheme !== "file" || uri.authority) continue;
          const stat = await fs.promises.stat(uri.fsPath).catch(() => undefined);
          if (!stat) continue;
          if (stat.isDirectory()) {
            if (!edit) {
              const relPath = path.relative(this.workspacePath || os.homedir(), uri.fsPath) || ".";
              this.post({ type: "file_added", sessionId: owner, chip: { path: uri.fsPath, relPath, isDirectory: true } });
            }
            continue;
          }
          if (!stat.isFile()) continue;
          if (/\.(png|jpe?g|webp|gif)$/i.test(uri.fsPath)) {
            if (addedImages >= limit) { if (!warned) this.post({type:"toast", text:t("最多添加 8 张图片。")}); warned = true; continue; }
            const id = randomUUID();
            const routed = edit ? { edit: true, editRequestId } : {};
            try {
              if (stat.size > IMAGE_MAX_BYTES) throw new Error(t("每张图片不能超过 20 MB。"));
              const bytes = await fs.promises.readFile(uri.fsPath);
              const mime = imageMime(bytes);
              if (!mime) throw new Error(t("请选择 PNG、JPEG、WebP 或 GIF 图片。"));
              addedImages++;
              this.post({ type: "image_pending", sessionId: owner, imageId: id, fileName: path.basename(uri.fsPath), mime, bytes: bytes.length, ...routed });
              const attachment = await client.uploadImage(bytes, path.basename(uri.fsPath), owner);
              this.post({ type: "image_ready", sessionId: owner, imageId: id, attachment, dataUrl: "data:" + mime + ";base64," + bytes.toString("base64"), ...routed });
            } catch (error) { this.post({ type: "image_failed", sessionId: owner, imageId: id, message: userFacingError(error), ...routed }); }
          } else if (!edit) {
            const chip = this.readFileChip(uri);
            if (!chip) { this.post({type:"toast", text:t("未保存的文件过大，请选中需要引用的内容。")}); continue; }
            this.post({ type: "file_added", sessionId: owner, chip });
          }
        }
  }

  private async localFileStat(uri: vscode.Uri): Promise<fs.Stats | undefined> {
    if (uri?.scheme !== "file" || uri.authority) return;
    const stat = await fs.promises.stat(uri.fsPath).catch(() => undefined);
    if (stat?.isFile()) return stat;
  }

  private readFileChip(uri: vscode.Uri): ContextChip | null {
    const document = (vscode.workspace.textDocuments ?? []).find(doc =>
      doc.uri.scheme === "file" && sameWorkspacePath(doc.uri.fsPath, uri.fsPath));
    const snapshot = document?.isDirty ? document.getText() : undefined;
    if (snapshot !== undefined && snapshot.length > 1024 * 1024) return null;
    return { path: uri.fsPath, relPath: path.relative(this.workspacePath || os.homedir(), uri.fsPath),
      ...(snapshot !== undefined ? { snapshot, languageId: document?.languageId } : {}) };
  }

  async insertExplorerFiles(files: readonly vscode.Uri[]): Promise<void> {
    const candidates = files.slice(0, 20);
    const valid = await Promise.all(candidates.map(uri => this.localFileStat(uri)));
    const chips: ContextChip[] = [];
    let oversized = false;
    for (const [index, uri] of candidates.entries()) {
      if (!valid[index]) continue;
      const chip = this.readFileChip(uri);
      if (chip) chips.push(chip);
      else oversized = true;
    }
    if (oversized) vscode.window.showInformationMessage(t("未保存的文件过大，请选中需要引用的内容。"));
    if (chips.length) await this.insertContextChips(chips);
  }

  private async localDirectoryStat(uri: vscode.Uri): Promise<fs.Stats | undefined> {
    if (uri?.scheme !== "file" || uri.authority) return;
    const stat = await fs.promises.stat(uri.fsPath).catch(() => undefined);
    if (stat?.isDirectory()) return stat;
  }

  async insertExplorerFolders(folders: readonly vscode.Uri[]): Promise<void> {
    const candidates = folders.slice(0, 20);
    const valid = await Promise.all(candidates.map(uri => this.localDirectoryStat(uri)));
    const chips: ContextChip[] = [];
    for (const [index, uri] of candidates.entries()) {
      if (!valid[index]) continue;
      // A workspace-root folder has an empty relative path; keep an explicit "." link target.
      const relPath = path.relative(this.workspacePath || os.homedir(), uri.fsPath) || ".";
      chips.push({ path: uri.fsPath, relPath, isDirectory: true });
    }
    if (chips.length) await this.insertContextChips(chips);
  }

  async insertExplorerResources(resources: readonly vscode.Uri[]): Promise<void> {
    const candidates = resources.slice(0, 20);
    const stats = await Promise.all(candidates.map(async uri => {
      if (uri?.scheme !== "file" || uri.authority) return undefined;
      return fs.promises.stat(uri.fsPath).catch(() => undefined);
    }));
    const chips: ContextChip[] = [];
    let oversized = false;
    for (const [index, uri] of candidates.entries()) {
      const stat = stats[index];
      if (!stat) continue;
      if (stat.isDirectory()) {
        const relPath = path.relative(this.workspacePath || os.homedir(), uri.fsPath) || ".";
        chips.push({ path: uri.fsPath, relPath, isDirectory: true });
      } else if (stat.isFile()) {
        const chip = this.readFileChip(uri);
        if (chip) chips.push(chip);
        else oversized = true;
      }
    }
    if (oversized) vscode.window.showInformationMessage(t("未保存的文件过大，请选中需要引用的内容。"));
    if (chips.length) await this.insertContextChips(chips);
  }

  private flushContextChips(): void {
    if (!this.view || !this.contextViewReady) return;
    for (const chip of this.pendingContextChips.splice(0)) this.post({ type: "addChip", chip });
    for (const text of this.pendingContextText.splice(0)) this.post({ type: "addContextText", text });
  }

  private async insertContextChips(chips: ContextChip[]): Promise<void> {
    this.pendingContextChips.push(...chips);
    await vscode.commands.executeCommand("workbench.view.extension.zcode-sidebar");
    this.flushContextChips();
  }

  private async insertContextText(label: string, text: string): Promise<void> {
    if (text.length > 64 * 1024) {
      vscode.window.showInformationMessage(t("引用内容过长，请减少选择的内容。"));
      return;
    }
    // A longer fence keeps copied output containing Markdown markers intact.
    const fenceLength = (text.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length + 1), 3);
    const fence = "`".repeat(fenceLength);
    this.pendingContextText.push([label, fence + "text", text, fence].join("\n"));
    await vscode.commands.executeCommand("workbench.view.extension.zcode-sidebar");
    this.flushContextChips();
  }

  async insertTerminalSelection(): Promise<void> {
    if (this.readingTerminalSelection) return;
    this.readingTerminalSelection = true;
    let selection: string | undefined;
    try {
      if (vscode.window.activeTerminal) {
        // The stable terminal API exposes Copy Selection. A native no-op must
        // leave every clipboard format intact, including screenshots.
        const previous = await vscode.env.clipboard.readText();
        await vscode.commands.executeCommand("workbench.action.terminal.copySelection");
        const copied = await vscode.env.clipboard.readText();
        if (copied.trim() && copied !== previous) {
          selection = copied;
          if (previous && await vscode.env.clipboard.readText() === copied) {
            await vscode.env.clipboard.writeText(previous);
          }
        } else if (copied.trim()) {
          // Copy-on-selection can make these equal. A command invoked directly
          // without a selection looks identical, so let the user verify the text.
          const accept = t("加入对话");
          const choice = await vscode.window.showInformationMessage(
            t("将这段剪贴板文字加入对话？"), { modal: true, detail: copied.slice(0, 200) }, accept);
          if (choice !== accept) return;
          selection = copied;
        }
      }
    } catch {
      vscode.window.showWarningMessage(t("无法读取终端选区，请重新选择后重试。"));
      return;
    } finally {
      this.readingTerminalSelection = false;
    }
    if (!selection) {
      vscode.window.showInformationMessage(t("请先在终端中选中要加入对话的文本。"));
      return;
    }
    await this.insertContextText(t("终端选区"), selection);
  }

  async insertProblems(): Promise<void> {
    const severityLabels = [t("错误"), t("警告"), t("信息"), t("诊断提示")];
    const items = vscode.languages.getDiagnostics().flatMap(([uri, diagnostics]) => {
      const file = uri.scheme === "file" ? vscode.workspace.asRelativePath(uri, true) : uri.toString();
      return diagnostics.map(diagnostic => {
        const { line, character } = diagnostic.range.start;
        const location = `${file}:${line + 1}:${character + 1}`;
        const code = typeof diagnostic.code === "object" ? diagnostic.code.value : diagnostic.code;
        const source = [diagnostic.source, code].filter(value => value !== undefined && value !== "").join(" ");
        const severity = severityLabels[diagnostic.severity];
        return {
          label: diagnostic.message.split(/\r?\n/, 1)[0],
          description: location,
          detail: [severity, source].filter(Boolean).join(" · "),
          text: `${location} [${[severity, source].filter(Boolean).join(" ")}] ${diagnostic.message}`,
        };
      });
    });
    if (!items.length) {
      vscode.window.showInformationMessage(t("当前没有可加入对话的问题。"));
      return;
    }
    const selected = await vscode.window.showQuickPick(items, {
      canPickMany: true, matchOnDescription: true, matchOnDetail: true,
      placeHolder: t("选择要加入 ZCode 对话的问题"),
    });
    if (selected?.length) await this.insertContextText(t("VS Code 问题"), selected.map(item => item.text).join("\n\n"));
  }

  private readEditorChip(implicit: boolean): ContextChip | null {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") return null;
    const sel = editor.selection;
    const hasSel = !sel.isEmpty;
    if (!implicit && !hasSel && editor.document.isDirty && editor.document.getText().length > 1024 * 1024) return null;
    let endLine = sel.end.line + 1;
    if (hasSel && sel.end.character === 0 && sel.end.line > sel.start.line) {
      endLine = sel.end.line;
    }
    return {
      path: editor.document.uri.fsPath,
      relPath: path.relative(this.workspacePath || os.homedir(), editor.document.uri.fsPath),
      languageId: editor.document.languageId,
      sourceDirty: editor.document.isDirty,
      implicit,
      ...(!implicit && !hasSel && editor.document.isDirty ? { snapshot: editor.document.getText() } : {}),
      ...(hasSel
        ? {
            selectionStart: sel.start.line + 1,
            selectionEnd: endLine,
            selectedText: editor.document.getText(sel),
          }
        : {}),
    };
  }

  async insertEditorContext(kind: "selection" | "file"): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showInformationMessage(t("没有打开的编辑器。"));
      return;
    }
    if (kind === "selection" && editor.selection.isEmpty) {
      vscode.window.showInformationMessage(t("请先选中一段文本。"));
      return;
    }
    if (kind === "file" && editor.document.uri.scheme === "file" && editor.document.isDirty && editor.document.getText().length > 1024 * 1024) {
      vscode.window.showInformationMessage(t("未保存的文件过大，请选中需要引用的内容。"));
      return;
    }
    const chip = this.readEditorChip(false);
    if (!chip) {
      vscode.window.showInformationMessage(t("当前没有可发送的内容。"));
      return;
    }
    if (kind === "file") {
      delete chip.selectionStart;
      delete chip.selectionEnd;
      delete chip.selectedText;
      if (editor.document.isDirty) {
        const snapshot = editor.document.getText();
        if (snapshot.length > 1024 * 1024) { vscode.window.showInformationMessage(t("未保存的文件过大，请选中需要引用的内容。")); return; }
        chip.snapshot = snapshot;
      }
    } else if ((chip.selectedText?.length ?? 0) > MAX_MESSAGE_TEXT) {
      vscode.window.showInformationMessage(t("文件引用过长或无效，请缩小选区或移除该引用。"));
      return;
    }
    await this.insertContextChips([chip]);
  }

  private workspaceRoots(): string[] {
    return [this.workspacePath, ...(vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath)].filter(Boolean);
  }

  /** Resolve a webview path; files outside the workspace need an explicit modal confirmation. */
  private async confirmedFileTarget(filePath: string): Promise<string | undefined> {
    const target = resolveFileTarget(this.workspaceRoots(), filePath);
    if (!target) {
      vscode.window.showErrorMessage(t("无法打开此文件：路径无效。"));
      return undefined;
    }
    if (target.insideWorkspace) return target.absolute;
    const open = t("仍然打开");
    const choice = await vscode.window.showWarningMessage(
      t("{0} 不在当前工作区内，确定要打开吗？", { 0: target.absolute }), { modal: true }, open);
    return choice === open ? target.absolute : undefined;
  }

  private async openWorkspaceFile(filePath: string): Promise<void> {
    const abs = await this.confirmedFileTarget(filePath);
    if (!abs) return;
    const uri = vscode.Uri.file(abs);
    try {
      const stat = await fs.promises.stat(abs).catch(() => undefined);
      if (stat?.isDirectory()) {
        await vscode.commands.executeCommand("revealInExplorer", uri);
      } else {
        await vscode.commands.executeCommand("vscode.open", uri, { preview: true });
      }
    } catch (e) {
      vscode.window.showErrorMessage(t("无法打开 {0}：{1}", { 0: filePath, 1: userFacingError(e) }));
    }
  }

  private async openMarkdownFile(filePath: string, line?: number, endLine?: number): Promise<void> {
    const target = existingWorkspaceTarget(this.workspaceRoots(), filePath);
    if (!target) {
      vscode.window.showErrorMessage(t("无法打开此文件：文件不在当前工作区内或已被移动。"));
      return;
    }
    try {
      const uri = vscode.Uri.file(target.absolute);
      if (target.isDirectory) {
        await vscode.commands.executeCommand("revealInExplorer", uri);
        return;
      }
      const selection = Number.isSafeInteger(line) && line! > 0 && line! <= 10000000
        ? new vscode.Range(line! - 1, 0, Number.isSafeInteger(endLine) && endLine! >= line! && endLine! <= 10000000 ? endLine! - 1 : line! - 1, 0)
        : undefined;
      await vscode.commands.executeCommand("vscode.open", uri, { preview: true, ...(selection ? { selection } : {}) });
    } catch (e) {
      vscode.window.showErrorMessage(t("无法打开 {0}：{1}", { 0: filePath, 1: userFacingError(e) }));
    }
  }

  private async openGitDiff(
    filePath: string,
    patches: StructuredPatch[],
    reverted: boolean
  ): Promise<void> {
    const name = path.basename(filePath);
    let disk: string | null = null;
    if (!reverted) {
      // Reverted diffs are rebuilt from the patches alone; only a disk read needs the boundary check.
      const abs = await this.confirmedFileTarget(filePath);
      if (!abs) return;
      try {
        if (fs.existsSync(abs)) {
          const buf = fs.readFileSync(abs);
          if (!buf.includes(0)) disk = buf.toString("utf8");
        }
      } catch (e) {
        logWarn("Could not read file for git diff", e);
      }
    }
    const diff = materializeGitDiff(disk, patches);
    const beforeUri = this.diffDocs.uri("before", filePath, diff.before);
    const afterUri = this.diffDocs.uri("after", filePath, diff.after);
    try {
      await vscode.commands.executeCommand(
        "vscode.diff",
        beforeUri,
        afterUri,
        t("{0}（ZCode 改动）", { 0: name }),
        { preview: true }
      );
    } catch (error) {
      this.diffDocs.release(beforeUri);
      this.diffDocs.release(afterUri);
      throw error;
    }
  }

  /** Restore one file from a turn's recorded patches; other files in the turn stay as they are. */
  private async rewindFile(
    client: ZCodeClient,
    target: { rowId: number; entityId: string },
    filePath: string
  ): Promise<void> {
    const prepared = await this.prepareFileRewinds(client, target, [filePath]);
    if (!prepared.length) throw new Error(t("无法恢复该文件的改动，请使用整轮撤销。"));
    await this.applyFileRewinds(prepared);
  }

  /** Rewind every file in the turn that has not already been reverted locally. */
  private async rewindRemainingFiles(
    client: ZCodeClient,
    target: { rowId: number; entityId: string },
    skipPaths: readonly string[]
  ): Promise<string[]> {
    const prepared = await this.prepareFileRewinds(client, target, null, skipPaths);
    await this.applyFileRewinds(prepared);
    return prepared.map(item => item.path);
  }

  private async prepareFileRewinds(
    client: ZCodeClient,
    target: { rowId: number; entityId: string },
    selectedPaths: readonly string[] | null,
    skipPaths: readonly string[] = []
  ): Promise<Array<{ path: string; absolute: string; current: string | null; plan: ReturnType<typeof planFileRewind> }>> {
    const roots = this.workspaceRoots();
    const pathsEqual = (leftPath: string, rightPath: string) => {
      const left = resolveFileTarget(roots, leftPath);
      const right = resolveFileTarget(roots, rightPath);
      return !!left && !!right && sameWorkspacePath(left.absolute, right.absolute);
    };
    const allFiles = await client.conversationFileChanges(target);
    const files = allFiles.filter(file =>
      !skipPaths.some(skip => pathsEqual(file.path, skip)) &&
      (!selectedPaths || selectedPaths.some(selected => pathsEqual(file.path, selected)))
    );
    if (!files.length) return [];
    let preview: FileRewindPreview | null = null;
    try {
      preview = await client.conversationFileRewindPreview(target);
    } catch (e) {
      logWarn("file rewind preview failed", e);
    }
    const remaining = selectedPaths === null;
    const patchFallbackError = () => t(remaining
      ? "部分剩余文件无法通过补丁撤销（如二进制文件或非连续改动）。"
      : "无法恢复该文件的改动，请使用整轮撤销。");
    const prepared: Array<{ path: string; absolute: string; current: string | null; plan: ReturnType<typeof planFileRewind> }> = [];
    for (const file of files) {
      const resolved = resolveFileTarget(roots, file.path);
      if (!resolved || !resolved.insideWorkspace) throw new Error(t("无法撤销工作区外的文件改动。"));
      if (file.discontinuous) throw new Error(patchFallbackError());
      const dirty = (vscode.workspace.textDocuments ?? []).some(document =>
        document.uri.scheme === "file" && document.isDirty && sameWorkspacePath(document.uri.fsPath, resolved.absolute));
      if (dirty) throw new Error(t("文件在编辑器中有未保存修改，请先处理后再单文件撤销。"));
      let action: "restore" | "delete" | undefined;
      if (preview) {
        const safe = preview.safeFiles.find(entry => pathsEqual(entry.path, file.path));
        if (safe) action = safe.action;
        else if (preview.ignoredFiles.some(entry => pathsEqual(entry.path, file.path))) {
          throw new Error(t("该文件由终端命令修改，无法单文件撤销。"));
        } else {
          const unsafe = preview.unsafeFiles.find(entry => pathsEqual(entry.path, file.path));
          if (unsafe) {
            throw new Error(unsafe.reason === "external_modified"
              ? t("文件已被其他操作修改，无法单文件撤销。")
              : patchFallbackError());
          }
        }
      }
      let current: string | null = null;
      try {
        const buffer = await fs.promises.readFile(resolved.absolute);
        if (buffer.includes(0)) throw new Error("binary");
        current = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(patchFallbackError());
      }
      if (!action) {
        // Older desktop runtimes have no fileRewindPreview: infer a created
        // file from its patch shape, including an empty file with no hunks.
        action = inferCreatedFileRewind(file, current) ? "delete" : "restore";
      }
      if (action === "restore" && !file.patches.length) throw new Error(patchFallbackError());
      const plan = planFileRewind(action, current, file.patches);
      if (plan.action === "error") {
        throw new Error(plan.reason === "stale"
          ? t("文件已被其他操作修改，无法单文件撤销。")
          : patchFallbackError());
      }
      prepared.push({ path: file.path, absolute: resolved.absolute, current, plan });
    }
    return prepared;
  }

  private async applyFileRewinds(
    prepared: ReadonlyArray<{ absolute: string; current: string | null; plan: ReturnType<typeof planFileRewind> }>
  ): Promise<void> {
    const applied: Array<{ absolute: string; current: string | null }> = [];
    try {
      for (const item of prepared) {
        if (item.plan.action === "delete") {
          await fs.promises.rm(item.absolute, { force: true });
        } else if (item.plan.action === "write") {
          await fs.promises.mkdir(path.dirname(item.absolute), { recursive: true });
          await fs.promises.writeFile(item.absolute, item.plan.content, "utf8");
        } else {
          throw new Error(t("无法恢复该文件的改动，请使用整轮撤销。"));
        }
        applied.push({ absolute: item.absolute, current: item.current });
      }
    } catch (error) {
      for (const item of applied.reverse()) {
        try {
          if (item.current === null) {
            await fs.promises.rm(item.absolute, { force: true });
          } else {
            await fs.promises.mkdir(path.dirname(item.absolute), { recursive: true });
            await fs.promises.writeFile(item.absolute, item.current, "utf8");
          }
        } catch (rollbackError) {
          logWarn("file rewind rollback failed", rollbackError);
        }
      }
      throw error;
    }
  }

  private async openFileDiff(change: FileChange): Promise<void> {
    const name = path.basename(change.path);
    const before = change.before ?? "";
    const snippetDiff =
      change.kind === "edit" && typeof change.after === "string";
    // Snippet diffs stay virtual; opening the real file on the right needs the boundary check.
    const abs = snippetDiff ? undefined : await this.confirmedFileTarget(change.path);
    if (!snippetDiff && !abs) return;
    const beforeUri = this.diffDocs.uri("before", change.path, before);
    // Prefer the real workspace file on the right when this is a live write;
    // snippet edits and missing files stay on the virtual readonly scheme.
    const afterUri =
      abs && fs.existsSync(abs)
        ? vscode.Uri.file(abs)
        : this.diffDocs.uri("after", change.path, change.after ?? "");
    try {
      await vscode.commands.executeCommand(
        "vscode.diff",
        beforeUri,
        afterUri,
        t("{0}（ZCode 改动）", { 0: name }),
        { preview: true }
      );
    } catch (error) {
      this.diffDocs.release(beforeUri);
      if (afterUri.scheme === DiffDocuments.scheme) this.diffDocs.release(afterUri);
      throw error;
    }
  }

  async quickSwitchSession(): Promise<void> {
    if (!this.liveClient) {
      while (this.starting) await this.starting.catch(() => undefined);
      if (this.disposed) return;
      if (!this.liveClient) await this.startZCode({ resetClient: !!this.client });
      if (!this.liveClient) return;
    }
    await this.refreshSessions(false, undefined, true);
    for (;;) {
      const active = this.sessionListViews.active;
      if (active.state === "failed" && !active.loaded) {
        vscode.window.showInformationMessage(t("会话列表加载失败"));
        return;
      }
      if (active.sessions.length === 0 && !this.sessionListHasMore) {
        vscode.window.showInformationMessage(t("此工作区还没有会话。"));
        return;
      }
      const hasPinnedSplit = active.sessions.some(s => s.pinned) && active.sessions.some(s => !s.pinned);
      const items: Array<vscode.QuickPickItem & { sessionId?: string; loadMore?: boolean }> = [];
      let lastSection = "";
      for (const s of active.sessions) {
        if (hasPinnedSplit) {
          const section = s.pinned ? "pinned" : "recent";
          if (section !== lastSection) {
            items.push({ label: s.pinned ? t("已置顶") : t("最近会话"), kind: vscode.QuickPickItemKind.Separator });
            lastSection = section;
          }
        }
        const title = s.title || t("未命名");
        items.push({
          label: s.pinned ? `$(pin) ${title}` : title,
          description: s.model?.modelId,
          detail: s.sessionId,
          sessionId: s.sessionId,
        });
      }
      if (this.sessionListHasMore) items.push({ label: t("加载更多会话"), loadMore: true });
      const picked = await vscode.window.showQuickPick(items, { placeHolder: t("切换 ZCode 会话") });
      if (!picked) return;
      if (picked.loadMore) await this.refreshSessions(false, undefined, true, true);
      else {
        if (picked.sessionId) await this.switchSession(picked.sessionId);
        return;
      }
    }
  }

  async quickSelectModel(): Promise<void> {
    if (!this.liveClient) {
      while (this.starting) await this.starting.catch(() => undefined);
      if (this.disposed) return;
      if (!this.liveClient) await this.startZCode({ resetClient: !!this.client });
      if (!this.liveClient) return;
    }
    if (this.client?.viewChanging) return;
    const items = this.modelChoices();
    if (items.length === 0) {
      this.showStartupError(t("暂时没有可用的模型。"), "retry");
      return;
    }
    const picks: Array<
      vscode.QuickPickItem & { m?: PickerModel }
    > = [];
    let lastGroup = "";
    for (const m of items) {
      if (m.providerName !== lastGroup) {
        picks.push({ label: m.providerName, kind: vscode.QuickPickItemKind.Separator });
        lastGroup = m.providerName;
      }
      picks.push({
        label: m.modelId,
        description: m.providerName,
        detail: m.disabledReason,
        m,
      });
    }
    const client = this.client;
    const sessionId = client?.currentSessionId;
    const ticket = this.switchTicket;
    const picked = await vscode.window.showQuickPick(picks, {
      placeHolder: t("选择 ZCode 模型"),
      matchOnDescription: true,
    });
    if (picked?.m && client === this.client && sessionId === client?.currentSessionId && ticket === this.switchTicket) {
      await this.selectModel(picked.m.providerId, picked.m.modelId);
    }
  }

  private modelChoices(): PickerModel[] {
    const client = this.client;
    const sessionId = client?.currentSessionId;
    const liveLoaded = !!client && !!this.livePicker && this.livePicker.client === client && this.livePicker.sessionId === sessionId;
    let live = liveLoaded ? this.livePicker!.models : [];
    let configured = this.picker;
    const runtime = this.runtime;
    const family = /^(?:account|builtin):(bigmodel|zai)-start-plan$/.exec(runtime?.providerId ?? "")?.[1];
    if (this.recoveringAccountPlan || (!runtime && this.starting)) {
      // Both desktop templates and the backend catalog can retain a plan
      // after the account can no longer use it.
      configured = configured.filter(model => !isAccountPlanProvider(model.providerId));
      live = live.filter(model => !isAccountPlanProvider(model.providerId));
    } else if (runtime && family) {
      const accountId = `account:${family}-start-plan`;
      const isStart = (id: string) => id === `builtin:${family}-start-plan` || id === accountId;
      const isPersonal = (id: string) => id === `builtin:${family}-coding-plan` || id === `account:${family}-individual-coding-plan`;
      const modelIds = Object.keys(runtime.models);
      const verifiedIds = new Set(modelIds.map(id => id.toLowerCase()));
      const registeredProvider = this.startPlanModelProvider ?? (live.some(model => model.providerId === accountId) ? accountId : undefined);
      const providerId = registeredProvider ?? runtime.providerId;
      configured = configured.filter(model => !isStart(model.providerId) && !isPersonal(model.providerId));
      live = live.filter(model => !isPersonal(model.providerId)
        && (!isStart(model.providerId) || (verifiedIds.has(model.modelId.toLowerCase())
          && (!registeredProvider || model.providerId === providerId))));
      for (const modelId of modelIds) {
        const liveId = live.find(model => model.providerId === providerId && model.modelId.toLowerCase() === modelId.toLowerCase())?.modelId;
        // Session snapshots can omit entitled models. Use them for spelling
        // and explicit disablement, and let the backend validate a switch.
        configured.push({ providerId, modelId: liveId ?? modelId, providerName: runtime.providerName,
          kind: runtime.kind, label: modelId, hasKey: true });
      }
    }
    return mergeAvailablePickerModels(
      configured,
      live,
      this.disabledModelKeys,
      this.managedProviderIds,
      this.providerInventoryAuthoritative
    ).filter((p) => p.hasKey && !p.disabledReason);
  }

  async refreshDesktopModels(): Promise<void> {
    const revision = ++this.pickerRefreshRevision;
    try {
      const resolution = await readPickerResolution();
      if (revision !== this.pickerRefreshRevision) return;
      this.picker = resolution.picker;
      this.disabledModelKeys = new Set(resolution.disabledModelKeys);
      this.managedProviderIds = new Set(resolution.managedProviderIds);
      this.providerInventoryAuthoritative = resolution.providerInventoryAuthoritative;
      this.markLiveCatalogStale();
      await this.pushModels();
    } catch (error) {
      logWarn("Could not refresh desktop model shortcuts", error);
    }
  }

  /** Source label for the switch banner, e.g. the desktop's “(团队套餐)”. */
  private modelSourceLabel(model: { providerId: string; modelId: string } | undefined): string | undefined {
    if (!model) return undefined;
    const entry = this.picker.find((p) => p.providerId === model.providerId && p.modelId === model.modelId);
    return entry?.providerName || undefined;
  }

  async restart(reason: string): Promise<void> {
    logInfo("Restarting ZCode", reason);
    this.pushDesktopPlugins();
    await this.startZCode({ force: true, resetClient: true });
  }

  private async openWorkspacePathSettings(): Promise<void> {
    await vscode.commands.executeCommand("workbench.action.openGlobalSettings", { query: "@id:zcode.workspacePath" });
  }

  async applyWorkspacePathSetting(): Promise<void> {
    const resolved = resolveStartupWorkspacePath(vscode.workspace.getConfiguration("zcode"), vscode.workspace.workspaceFolders, vscode.workspace.isTrusted);
    if (this.client && resolved.blocked) {
      const action = t("打开设置");
      const picked = await vscode.window.showWarningMessage(t("请打开目标文件夹，或在用户设置中确认 ZCode 的工作区路径。"), action);
      if (picked === action) await this.openWorkspacePathSettings();
      return;
    }
    if (this.client && sameWorkspacePath(resolved.path ?? "", this.workspacePath)) return;
    await this.restart("Workspace path changed");
  }

  private sessionIsArchived(sessionId: string, flags = loadTaskFlags(this.workspacePath)): boolean {
    const archiveTimes = loadSessionArchiveTimes([sessionId]);
    const archived = archiveTimes.has(sessionId) ? archiveTimes.get(sessionId)
      : this.sessions.find(session => session.sessionId === sessionId)?.archivedAt;
    return !!archived || flags.archived.includes(sessionId);
  }

  private async switchSession(sessionId: string): Promise<void> {
    const waitingForStartup = !!this.starting;
    while (this.starting) await this.starting.catch(() => undefined);
    if (this.disposed) return;
    const flags = loadTaskFlags(this.workspacePath);
    if (flags.deleted.includes(sessionId)) {
      this.post({ type: "toast", text: t("会话已删除") });
      return;
    }
    if (this.sessionIsArchived(sessionId, flags)) {
      this.post({ type: "toast", text: t("请先取消归档再打开") });
      return;
    }
    const client = this.liveClient;
    if (!client || (waitingForStartup && !client.sessionAttached)) {
      await this.startZCode({ resumeSessionId: sessionId, resetClient: !!this.client });
      return;
    }
    if (client.currentSessionId === sessionId && client.sessionAttached && !client.viewChanging) return;
    const timing = new StartupTiming("switch", true);
    this.timing = timing;
    client.setTiming(timing);
    const ticket = ++this.switchTicket;
    try {
      await client.prepareViewChange();
      if (ticket !== this.switchTicket || client !== this.client) return;
      this.clearTurnSpeedTimers();
      this.lastHistoryTurnIds = [];
      this.currentViewReset = { type: "view_reset", targetSessionId: sessionId, viewGen: ticket };
      this.post(this.currentViewReset);
      this.currentModel = undefined;
      try {
        const history = await client.switchSession(sessionId, ticket);
        if (ticket !== this.switchTicket || client !== this.client) return;
        this.rememberSession(sessionId);
        this.post({
          type: "session_ready",
          sessionId,
          title: client.currentTitle || "新会话",
          kind: "resumed",
          viewGen: ticket,
        });
        this.paintTitle(client.currentTitle);
        if (!client.historyDelivered(sessionId)) this.postHistory(history, ticket);
        // History is visible now. Resume streaming before loading sidebar metadata.
        client.endViewChange();
        await this.refreshSessions();
        if (ticket !== this.switchTicket || client !== this.client) return;
        await this.pushModels();
        if (ticket === this.switchTicket && client === this.client) await client.emitSessionControls();
      } catch (e) {
        if (ticket !== this.switchTicket || client !== this.client) return;
        logError("Session switch failed", e);
        // The switch increments the view generation, so the original webview
        // request handler can no longer report this failure in its own scope.
        if (client.sessionAttached) this.post({ type: "stream_release" });
        const failure = { type: "session_error" as const, message: userFacingError(e), viewGen: ticket,
          ...(!client.sessionAttached ? { failedSwitchTo: sessionId } : {}) };
        if (failure.failedSwitchTo) this.failedViewChange = failure;
        this.post(failure);
        throw e;
      } finally {
        if (ticket === this.switchTicket && client === this.client) client.endViewChange();
      }
    } finally {
      this.finishTiming(timing);
    }
  }

  private modelSelectionQueue?: { tail: Promise<void>; isCurrent: () => boolean };
  private modelSelection?: { result: Promise<boolean>; isCurrent: () => boolean };

  private inModelOrder<T>(run: () => Promise<T>): Promise<T> {
    const previous = this.modelSelectionQueue;
    const isCurrent = this.viewScope();
    const operation = previous?.isCurrent() ? previous.tail.then(run) : run();
    const clear = () => {
      if (this.modelSelectionQueue === queue) this.modelSelectionQueue = undefined;
    };
    const queue = { tail: operation.then(clear, clear), isCurrent };
    this.modelSelectionQueue = queue;
    return operation;
  }

  private async selectModel(providerId: string, modelId: string, restart = false): Promise<void> {
    if (!restart && this.client?.viewChanging) return;
    const isCurrent = this.viewScope();
    const result = this.inModelOrder(async () => isCurrent() && this.selectModelNow(providerId, modelId, restart));
    const selection = { isCurrent, result };
    this.modelSelection = selection;
    try {
      await result;
    } finally {
      if (this.modelSelection === selection) this.modelSelection = undefined;
    }
  }

  /** Keep the model stable from applying a queued selection through admitting its message. */
  private withSendModel<T>(client: ZCodeClient, send: () => Promise<T>): Promise<T> {
    const isCurrent = this.viewScope();
    // Only sends already waiting on this selection inherit its result.
    const selection = this.modelSelection?.isCurrent() ? this.modelSelection.result : undefined;
    return this.inModelOrder(async () => {
      const selected = selection ? await selection : true;
      if (!isCurrent()) throw new Error(t("会话已切换，请在当前会话重新发送。"));
      if (!selected) throw new Error(t("切换模型失败，消息未发送。请确认模型后重试。"));
      if (this.pendingModelFor(client.currentSessionId)) {
        const applied = await this.applyPendingModel(client);
        if (!isCurrent()) throw new Error(t("会话已切换，请在当前会话重新发送。"));
        if (!applied) throw new Error(t("该模型已不可用，请刷新模型列表后重新选择。"));
      }
      return send();
    });
  }

  private async selectModelNow(
    providerId: string,
    modelId: string,
    restart = false
  ): Promise<boolean> {
    const selectionIsCurrent = this.viewScope();
    await this.refreshStartPlanCatalog(providerId);
    if (!selectionIsCurrent()) return false;
    const model = this.startPlanSelection({ providerId, modelId });
    providerId = model.providerId;
    modelId = model.modelId;
    const recoverWithKey = restart || (!this.liveClient && this.recoveringAccountPlan
      && this.picker.some(choice => choice.access === "api-key" && samePickerModel(choice, model)));
    if (!recoverWithKey && this.disabledModelKeys.has(`${providerId}\0${modelId}`)) {
      await this.pushModels();
      if (!selectionIsCurrent()) return false;
      vscode.window.showWarningMessage(t("该模型已在 ZCode 桌面端禁用，请先启用后再选择。"));
      return false;
    }
    if (!recoverWithKey && this.modelUnavailable({ providerId, modelId })) {
      await this.pushModels();
      if (!selectionIsCurrent()) return false;
      vscode.window.showWarningMessage(t("该模型已不可用，请刷新模型列表后重新选择。"));
      void this.refreshDesktopModels();
      return false;
    }
    const client = this.liveClient;
    if (recoverWithKey || !client) {
      await this.startZCode({
        force: true,
        ...(!client && this.client ? { resetClient: true } : {}),
        // The recovery picker opens a chat with the chosen model without
        // resuming a conversation still bound to the unavailable plan.
        createNew: recoverWithKey,
        strictPreferredProvider: recoverWithKey,
        preferredProviderId: providerId,
        preferredModelId: modelId,
      });
      return true;
    }

    const sessionId = client.currentSessionId;
    const ticket = this.switchTicket;
    const isCurrent = () => client === this.client && sessionId === client.currentSessionId && ticket === this.switchTicket;
    if (sessionId && client.isGenerating()) {
      this.pendingModel = { sessionId, providerId, modelId };
      this.postModelChoices(model);
      return true;
    }
    if (this.pendingModel?.sessionId === sessionId) this.pendingModel = null;
    const previous = this.currentModel;
    try {
      const runtime = await this.resolveSessionModelRuntime({ providerId, modelId });
      if (!isCurrent()) return false;
      const isStartPlan = START_PLAN_PROVIDER.test(providerId);
      if (isStartPlan) ({ providerId, modelId } = this.startPlanSelection({ providerId, modelId }));
      if (runtime === false || (isStartPlan && this.modelUnavailable({ providerId, modelId }))) {
        vscode.window.showWarningMessage(t("该模型已不可用，请刷新模型列表后重新选择。"));
        await this.pushModels();
        return false;
      }
      if (runtime) {
        client.setSessionRuntime(runtime);
        syncCliConfig(runtime, readV2Config(), false);
      }
      await client.setModel(providerId, modelId);
      if (!isCurrent()) return false;
      this.currentModel = { providerId, modelId };
      if (this.recoveringAccountPlan && !isAccountPlanProvider(providerId)) {
        this.setRecoveryModel(this.currentModel);
      }
      this.rememberSessionModel(client.currentSessionId, this.currentModel);
      this.indexCurrentSession();
      await this.pushModels();
      if (isCurrent() && (previous?.providerId !== providerId || previous?.modelId !== modelId)) {
        this.noteSwitchBanner(previous, this.currentModel);
      }
      return true;
    } catch (e) {
      if (!isCurrent()) return false;
      logError("setModel failed", e);
      this.currentModel = client.confirmedModel();
      const rejected = isModelRegistryRejection(e);
      if (rejected) this.markLiveCatalogStale();
      await this.pushModels(true);
      if (!isCurrent()) return false;
      if (rejected) vscode.window.showWarningMessage(t("该模型已不可用，请刷新模型列表后重新选择。"));
      else vscode.window.showErrorMessage(t("切换模型失败：{0}", { 0: userFacingError(e) }));
      return false;
    }
  }

  private pendingModelFor(
    sessionId?: string | null
  ): { providerId: string; modelId: string } | undefined {
    if (!this.pendingModel || !sessionId || this.pendingModel.sessionId !== sessionId) return undefined;
    return { providerId: this.pendingModel.providerId, modelId: this.pendingModel.modelId };
  }

  private startPlanSelection(model: SessionModelChoice): SessionModelChoice {
    const plan = startPlanId(model.providerId);
    if (!plan) return model;
    // A partial snapshot can omit an account provider that we already selected.
    const match = this.modelChoices().find(choice => choice.providerId === `account:${plan}` && samePickerModel(model, choice));
    return match ? { providerId: match.providerId, modelId: match.modelId } : model;
  }

  private postModelChoices(current?: SessionModelChoice): void {
    const available = this.modelChoices();
    const match = current && startPlanId(current.providerId) && available.find(choice => samePickerModel(current, choice));
    this.post({ type: "models", current: match ? { providerId: match.providerId, modelId: match.modelId } : current, available });
  }

  /**
   * For Start Plan, the picker keeps entitled models even if the session only
   * lists a subset. An outdated session catalog cannot establish disablement.
   */
  private modelUnavailable(model: { providerId: string; modelId: string }): boolean {
    if (this.disabledModelKeys.has(`${model.providerId}\0${model.modelId}`)) return true;
    if (this.recoveringAccountPlan && isAccountPlanProvider(model.providerId)) return true;
    const isStartPlan = START_PLAN_PROVIDER.test(model.providerId);
    if (isStartPlan ? this.liveCatalogState() !== "fresh" : !this.providerInventoryAuthoritative) return false;
    return !this.modelChoices().some(choice => samePickerModel(model, choice));
  }

  private async applyPendingModel(client: ZCodeClient): Promise<boolean> {
    const sessionId = client.currentSessionId;
    const pending = this.pendingModel;
    if (!pending || pending.sessionId !== sessionId) return true;
    const isCurrent = this.viewScope();
    const previous = this.currentModel ? { ...this.currentModel } : undefined;
    const isStartPlan = START_PLAN_PROVIDER.test(pending.providerId);
    if (isStartPlan) {
      await this.refreshStartPlanCatalog(pending.providerId);
      if (!isCurrent()) return false;
    }
    let model = this.startPlanSelection({ providerId: pending.providerId, modelId: pending.modelId });
    const runtime = await this.resolveSessionModelRuntime(model);
    if (!isCurrent()) return false;
    // The aliases share credentials. Reconcile the wire ID with the catalog
    // again after the credential lookup, which may have overlapped a refresh.
    if (isStartPlan) model = this.startPlanSelection(model);
    if (runtime === false || this.modelUnavailable(model)) {
      if (this.pendingModel === pending) this.pendingModel = null;
      this.currentModel = client.confirmedModel() ?? this.currentModel;
      vscode.window.showWarningMessage(t("该模型已不可用，请刷新模型列表后重新选择。"));
      await this.pushModels();
      return false;
    }
    if (runtime && typeof runtime === "object") {
      client.setSessionRuntime(runtime);
      syncCliConfig(runtime, readV2Config(), false);
    }
    try {
      await client.setModel(model.providerId, model.modelId);
    } catch (error) {
      if (!isModelRegistryRejection(error) || !isCurrent()) throw error;
      logError("Queued model switch rejected by the session registry", error);
      if (this.pendingModel === pending) this.pendingModel = null;
      this.currentModel = client.confirmedModel() ?? this.currentModel;
      this.markLiveCatalogStale();
      vscode.window.showWarningMessage(t("该模型已不可用，请刷新模型列表后重新选择。"));
      await this.pushModels(true);
      return false;
    }
    if (!isCurrent()) return false;
    if (this.pendingModel === pending) this.pendingModel = null;
    this.currentModel = model;
    this.rememberSessionModel(sessionId, model);
    this.noteSwitchBanner(previous, model);
    return true;
  }

  /** Hold the separator until the next message goes out; re-picks only update the target. */
  private noteSwitchBanner(
    from: { providerId: string; modelId: string } | undefined,
    to: { providerId: string; modelId: string }
  ): void {
    const sessionId = this.client?.currentSessionId;
    if (!sessionId) return;
    if (from && from.providerId === to.providerId && from.modelId === to.modelId) {
      this.pendingSwitchBanners.delete(sessionId);
      return;
    }
    const pending = this.pendingSwitchBanners.get(sessionId);
    const base = pending?.from ?? from;
    const target = pending?.to.providerId === to.providerId && pending?.to.modelId === to.modelId
      ? pending.to
      : to;
    if (base && base.providerId === target.providerId && base.modelId === target.modelId) {
      this.pendingSwitchBanners.delete(sessionId);
      return;
    }
    this.pendingSwitchBanners.set(sessionId, { ...(base ? { from: base } : {}), to: target });
  }

  /** The separator becomes part of the transcript in front of the newly sent question. */
  private flushSwitchBanner(sessionId: string, hasPriorUserMessage: boolean): void {
    const banner = this.pendingSwitchBanners.get(sessionId);
    if (!banner) return;
    this.pendingSwitchBanners.delete(sessionId);
    if (!hasPriorUserMessage) return;
    this.post({
      type: "model_switched",
      sessionId,
      from: banner.from ? { ...banner.from, source: this.modelSourceLabel(banner.from) } : undefined,
      to: { ...banner.to, source: this.modelSourceLabel(banner.to) },
    });
  }

  /** Serialize read-modify-write updates from individual plugin switches. */
  private pluginSettingChanges: Promise<void> = Promise.resolve();

  private updateDesktopPlugin(id: string, allowed: boolean): Promise<void> {
    const operation = this.pluginSettingChanges.catch(() => {}).then(async () => {
      const current = this.allowedDesktopPlugins();
      const next = allowedDesktopPlugins(allowed ? [...current, id] : current.filter(item => item !== id));
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        try {
          await vscode.workspace.getConfiguration("zcode").update("allowedDesktopPlugins", next, vscode.ConfigurationTarget.Global);
        } catch (error) {
          logError("Could not save plugin choices", error);
          this.pushDesktopPlugins();
          const message = error instanceof Error ? error.message : String(error);
          if (/allowedDesktopPlugins.*not a registered configuration/i.test(message)) {
            const reload = t("重新加载窗口");
            const selected = await vscode.window.showInformationMessage(
              t("VS Code 尚未注册新版插件设置。请重新加载窗口后，再允许此插件。"), reload,
            );
            if (selected === reload) await vscode.commands.executeCommand("workbench.action.reloadWindow");
          } else {
            vscode.window.showErrorMessage(t("保存插件设置失败：{0}", { 0: userFacingError(error) }));
          }
        }
      }
    });
    this.pluginSettingChanges = operation;
    return operation;
  }

  private allowedDesktopPlugins(): string[] {
    return allowedDesktopPlugins(vscode.workspace.getConfiguration("zcode").get("allowedDesktopPlugins"));
  }

  private pushDesktopPlugins(): void {
    this.post({ type: "desktop_plugins", allowed: this.allowedDesktopPlugins() });
  }

  private desktopPluginOverlay(): { suppressDesktopPlugins?: boolean; desktopPluginOverlayPath?: string; allowedDesktopPlugins?: string[] } {
    if (this.allowedDesktopPlugins().length === DESKTOP_PLUGIN_CHOICES.length) return {};
    return {
      suppressDesktopPlugins: true,
      desktopPluginOverlayPath: path.join(this.context.extensionPath, "dist", "desktopPluginOverlayPreload.cjs"),
      allowedDesktopPlugins: this.allowedDesktopPlugins(),
    };
  }

  private async startZCode(opts?: {
    force?: boolean;
    resetClient?: boolean;
    createNew?: boolean;
    resumeSessionId?: string;
    preferredProviderId?: string;
    preferredModelId?: string;
    strictPreferredProvider?: boolean;
  }): Promise<void> {
    while (this.starting) {
      if (!opts?.force) return this.starting;
      // More than one restart may be waiting on the same launch. Check the
      // current launch again before taking ownership of the slot.
      await this.starting.catch(() => undefined);
    }
    if (this.disposed) return;
    const startup = Promise.resolve().then(() => {
      if (this.disposed) return;
      if (opts?.resetClient) this.disposeClient();
      return this.startZCodeInner(opts);
    });
    this.starting = startup;
    try {
      await startup;
    } finally {
      if (this.starting === startup) this.starting = null;
    }
  }

  private async startZCodeInner(opts?: {
    force?: boolean;
    createNew?: boolean;
    resumeSessionId?: string;
    preferredProviderId?: string;
    preferredModelId?: string;
    strictPreferredProvider?: boolean;
  }): Promise<void> {
    const timing = new StartupTiming("open", true);
    let startupChecks: ReturnType<typeof createStartupPlanChecks> | undefined;
    this.timing = timing;
    this.lastStartupFailure = undefined;
    try {
    const config = vscode.workspace.getConfiguration("zcode");
    const resolvedWorkspace = resolveStartupWorkspacePath(config, vscode.workspace.workspaceFolders, vscode.workspace.isTrusted);
    let workspacePath = resolvedWorkspace.path;
    if (!workspacePath) {
      this.adoptWorkspace("");
      this.clearStartupPhase();
      this.post({ type: "workspace_required", ...(resolvedWorkspace.blocked ? { pathBlocked: true } : {}) });
      return;
    }
    this.adoptWorkspace(workspacePath);
    this.beginStartupPhase("starting");
    let binaryPath: string;
    const locateStarted = Date.now();
    try {
      binaryPath = await locateAppServer(config.get<string>("binaryPath") || "", {
        preferred: this.context.globalState.get<string>(LAST_BINARY_KEY) || "",
      });
      if (this.disposed) return;
      this.appServerPath = binaryPath;
      setDesktopCredentialBinary(binaryPath);
      timing.add("locateBinary", Date.now() - locateStarted);
    } catch (e) {
      if (this.disposed) return;
      timing.add("locateBinary", Date.now() - locateStarted);
      const message = userFacingError(e);
      logError("Could not locate ZCode app-server", e);
      this.clearStartupPhase();
      this.lastStartupFailure = { message };
      this.showStartupError(message);
      this.post({ type: "session_error", message });
      return;
    }
    const nodePath = config.get<string>("nodePath") || "";
    const defaults = this.newSessionDefaults();
    if (opts?.createNew && opts.preferredProviderId && opts.preferredModelId) {
      defaults.model = { providerId: opts.preferredProviderId, modelId: opts.preferredModelId };
    }
    const requiredModel = opts?.strictPreferredProvider ? defaults.model : undefined;
    const modelOverride = opts?.createNew && defaults.model ? "" : config.get<string>("model") || "";
    workspacePath = preferredWorkspacePath(workspacePath, readV2Settings()?.recentProjects);
    this.adoptWorkspace(workspacePath);

    const loginStarted = Date.now();
    const desktopVersion = await resolveDesktopVersion(binaryPath);
    if (this.disposed) return;
    this.desktopAppVersion = desktopVersion.appVersion;
    logInfo("Resolved ZCode desktop version", desktopVersion);
    recordDiagnosticEvent("desktop_version", desktopVersion);
    startupChecks = createStartupPlanChecks();
    const planChecks = () => startupChecks;
    const remembered =
      opts?.resumeSessionId ||
      (opts?.createNew ? undefined : this.context.workspaceState?.get<string>(LAST_SESSION_KEY));
    const loginRequest = {
      ...startupChecks,
      appVersion: this.desktopAppVersion,
      modelOverride,
      preferredProviderId: opts?.preferredProviderId ?? (opts?.createNew ? defaults.model?.providerId : undefined),
      preferredModelId: opts?.preferredModelId ?? (opts?.createNew ? defaults.model?.modelId : undefined),
      strictPreferredProvider: opts?.strictPreferredProvider,
    };
    const overlapLogin = localLoginCanOverlapSpawn(loginRequest);
    if (overlapLogin) timing.note("loginOverlap", true);
    const loginPromise = this.settleStartupLogin(loginRequest, {
      newSessionDefault:
        !opts?.preferredProviderId && !modelOverride && defaults.model && !isAccountPlanProvider(defaults.model.providerId)
          ? defaults.model
          : undefined,
      rememberedModel:
        !opts?.preferredProviderId && !modelOverride && remembered
          ? this.sessionModelFor(remembered)
          : undefined,
      allowPersistedRecovery:
        !opts?.preferredProviderId && !modelOverride && !opts?.strictPreferredProvider,
    });
    if (overlapLogin) {
      await this.startWhileLoginRuns(timing, loginStarted, loginPromise, {
        binaryPath,
        nodePath,
        workspacePath,
        remembered,
        createNew: opts?.createNew,
        newSessionDefaults: defaults,
        requiredModel,
        planChecks,
      });
      return;
    }
    let resolved = await loginPromise;
    if (this.disposed) return;
    let loginNetwork = resolved.exchangedLogin === true;
    this.picker = resolved.picker;
    this.disabledModelKeys = new Set(resolved.disabledModelKeys ?? []);
    this.managedProviderIds = new Set(resolved.managedProviderIds ?? []);
    this.providerInventoryAuthoritative = resolved.providerInventoryAuthoritative ?? false;

    timing.add("resolveRuntime", Date.now() - loginStarted);
    timing.note("loginNetwork", loginNetwork);
    if (!resolved.ok || !resolved.runtime) {
      this.clearStartupPhase();
      this.showLoginSetup(resolved);
      return;
    }

    const runtime = resolved.runtime;
    if (!runtime) return;
    this.setResolvedRuntime(runtime);
    if (resolved.warning) {
      vscode.window.showWarningMessage(`ZCode: ${resolved.warning}`);
    }
    try {
      this.syncStartupConfig(runtime, timing);
    } catch (error) {
      this.failStartupPreparation(error);
      return;
    }

    this.disposeClient();

    this.beginStartupPhase(remembered ? "restoring" : "starting");

    const client = new ZCodeClient({
      binaryPath,
      desktopAppVersion: this.desktopAppVersion,
      nodePath: nodePath || undefined,
      workspacePath,
      env: runtimeEnv(runtime),
      ...this.desktopPluginOverlay(),
      compileCachePath: path.join(this.context.globalStorageUri.fsPath, "runtime-compile-cache"),
      runtime,
      resolveSessionRuntime: (model) => resolveRuntimeForSession(model, this.desktopAppVersion, planChecks()),
      isSessionModelAvailable,
      rememberedModel: (sessionId) => this.sessionModelFor(sessionId),
      startPlanAccess: () => planChecks()?.startPlanAccess,
      fetchProviderQuota: (providerId) => fetchConfiguredProviderQuota(this.context, providerId),
      onEvent: (event) => {
        if (this.client === client) this.handleZCodeEvent(event);
      },
    });
    this.client = client;
    client.setViewVisible(this.view?.visible === true);
    client.setTiming(timing);
    this.startRunningPoll();

    try {
      await client.start({
        createNew: opts?.createNew,
        resumeSessionId: remembered,
        applyModel: !!opts?.createNew,
        newSessionDefaults: defaults,
        requiredModel,
        chooseResume: (listed, rejected) => this.chooseStartupSession(listed, remembered, rejected),
      });
      if (this.client !== client) return;
      void this.context.globalState.update(LAST_BINARY_KEY, binaryPath);
      if (this.client.currentSessionId) {
        this.rememberSession(this.client.currentSessionId);
      }
      if (requiredModel && this.recoveringAccountPlan && !isAccountPlanProvider(requiredModel.providerId)) {
        this.setRecoveryModel(requiredModel);
      }
      await this.pushSessionState({ startupList: client.takeStartupSessions() });
    } catch (e) {
      if (this.client !== client) return;
      const message = userFacingError(e);
      logError("ZCode startup failed", e);
      const stage = remembered ? "restore" : opts?.createNew ? "create" : "startup";
      this.clearStartupPhase();
      if (requiredModel) {
        this.disposeClient();
        this.showLoginSetup({ ...resolved, reason: message, hint: undefined }, undefined, stage);
        return;
      }
      this.lastStartupFailure = { message, stage };
      this.showStartupError(message, undefined, stage);
      this.post({ type: "session_error", message, recoveryStage: stage });
    }
    } finally {
      startupChecks = undefined;
      this.finishTiming(timing);
    }
  }

  private async settleStartupLogin(
    request: NonNullable<Parameters<typeof resolveRuntime>[0]>,
    recoveryContext?: {
      newSessionDefault?: SessionModelChoice;
      rememberedModel?: SessionModelChoice;
      allowPersistedRecovery?: boolean;
    }
  ): Promise<ResolveResult> {
    let resolved = await resolveRuntime(request);
    if (resolved.ok && resolved.runtime) return resolved;
    logWarn("Could not reuse desktop defaults", resolved.reason);
    if (
      (resolved.planUnavailable || resolved.accountPlanUnavailable) &&
      !request.strictPreferredProvider &&
      !request.preferredProviderId &&
      !request.modelOverride
    ) {
      const seen = new Set<string>();
      const candidates: SessionModelChoice[] = [];
      for (const candidate of [
        recoveryContext?.newSessionDefault,
        recoveryContext?.allowPersistedRecovery !== false ? this.persistedRecoveryModel() : undefined,
        recoveryContext?.rememberedModel,
      ]) {
        if (!candidate || isAccountPlanProvider(candidate.providerId)) continue;
        const key = `${candidate.providerId}\0${candidate.modelId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(candidate);
      }
      for (const candidate of candidates) {
        const fallback = await resolveRuntime({
          appVersion: request.appVersion,
          preferredProviderId: candidate.providerId,
          preferredModelId: candidate.modelId,
          strictPreferredProvider: true,
        });
        if (fallback.ok && fallback.runtime) {
          this.recoveringAccountPlan = true;
          this.setRecoveryModel({
            providerId: fallback.runtime.providerId,
            modelId: fallback.runtime.modelId,
          });
          logWarn("Desktop plan unavailable; reusing user-selected API-key model", {
            providerId: fallback.runtime.providerId,
            modelId: fallback.runtime.modelId,
          });
          return { ...fallback, exchangedLogin: resolved.exchangedLogin || fallback.exchangedLogin };
        }
      }
    }
    if (resolved.planUnavailable || request.strictPreferredProvider) return resolved;
    if (resolved.accountPlanUnavailable) {
      const settings = readV2Settings();
      const provider = request.preferredProviderId || request.modelOverride?.split("/")[0];
      const explicitFamily = /^(?:account|builtin):(bigmodel|zai)-(?:.*coding-plan|start-plan)$/.exec(provider ?? "")?.[1];
      const family = resolved.failedStartPlanFamily ?? (provider ? explicitFamily : settings?.providerFamilyDomain);
      if (family === "bigmodel" || family === "zai") {
        const startPlan = !!resolved.failedStartPlanFamily || (provider ? START_PLAN_PROVIDER.test(provider)
          : settings?.providerFamilyConnectionSelections?.[family]?.kind === "start-plan");
        const issue = await desktopLoginCredentialIssue(family, startPlan);
        if (issue) return { ...resolved, reason: issue, hint: undefined };
      }
      return resolved;
    }
    const fallbackPick = resolved.picker.find(p => p.hasKey && p.access === "api-key");
    if (!fallbackPick) return resolved;
    const fallback = await resolveRuntime({
      appVersion: request.appVersion,
      preferredProviderId: fallbackPick.providerId,
      preferredModelId: fallbackPick.modelId,
    });
    if (!fallback.ok || !fallback.runtime) {
      return { ...resolved, exchangedLogin: resolved.exchangedLogin || fallback.exchangedLogin };
    }
    logWarn("Starting with a fallback provider so sessions still load", {
      providerId: fallback.runtime.providerId,
    });
    return { ...fallback, exchangedLogin: resolved.exchangedLogin || fallback.exchangedLogin };
  }

  private showLoginSetup(resolved: ResolveResult, retainedViewGen?: number, recoveryStage?: RecoveryStage): void {
    this.lastStartupFailure = undefined;
    this.setRecoveryModel(undefined);
    if (resolved.accountPlanUnavailable) this.recoveringAccountPlan = true;
    const picker = resolved.picker.filter(model =>
      model.access === "api-key" && model.hasKey && !model.disabledReason && model.modelId !== "(default)"
    );
    this.post({
      type: "setup",
      reason: resolved.reason,
      hint: resolved.hint,
      planUnavailable: resolved.planUnavailable,
      ...(recoveryStage ? { recoveryStage } : {}),
      ...(retainedViewGen !== undefined ? { viewGen: retainedViewGen } : {}),
      picker,
    });
    this.post({ type: "models", available: picker });
    this.pushNewSessionDefaults();
  }

  /** Spawn the app-server while the desktop plan key is still being exchanged. */
  private async startWhileLoginRuns(
    timing: StartupTiming,
    loginStarted: number,
    loginPromise: Promise<ResolveResult>,
    launch: {
      binaryPath: string;
      nodePath: string;
      workspacePath: string;
      remembered?: string;
      createNew?: boolean;
      newSessionDefaults?: NewSessionDefaults;
      requiredModel?: SessionModelChoice;
      planChecks?: () => ReturnType<typeof createStartupPlanChecks> | undefined;
    }
  ): Promise<void> {
    this.disposeClient();
    this.beginStartupPhase(launch.remembered ? "restoring" : "starting");
    const client = new ZCodeClient({
      binaryPath: launch.binaryPath,
      desktopAppVersion: this.desktopAppVersion,
      nodePath: launch.nodePath || undefined,
      workspacePath: launch.workspacePath,
      ...this.desktopPluginOverlay(),
      pendingLogin: loginPromise,
      compileCachePath: path.join(this.context.globalStorageUri.fsPath, "runtime-compile-cache"),
      resolveSessionRuntime: (model) => resolveRuntimeForSession(model, this.desktopAppVersion, launch.planChecks?.()),
      isSessionModelAvailable,
      rememberedModel: (sessionId) => this.sessionModelFor(sessionId),
      startPlanAccess: () => launch.planChecks?.()?.startPlanAccess,
      fetchProviderQuota: (providerId) => fetchConfiguredProviderQuota(this.context, providerId),
      onEvent: (event) => {
        if (this.client === client) this.handleZCodeEvent(event);
      },
    });
    this.client = client;
    client.setViewVisible(this.view?.visible === true);
    client.setTiming(timing);
    this.startRunningPoll();
    // Observe rejection immediately, even when configuration failure returns first.
    const startup = client.start({
      createNew: launch.createNew,
      resumeSessionId: launch.remembered,
      applyModel: !!launch.createNew,
      newSessionDefaults: launch.newSessionDefaults,
      requiredModel: launch.requiredModel,
      chooseResume: (listed, rejected) => this.chooseStartupSession(listed, launch.remembered, rejected),
    }).then(
      () => ({ status: "fulfilled" as const }),
      reason => ({ status: "rejected" as const, reason })
    );
    const settled = loginPromise.then((resolved) => {
      timing.add("resolveRuntime", Date.now() - loginStarted);
      timing.note("loginNetwork", resolved.exchangedLogin === true);
      if (this.client !== client) return false;
      this.picker = resolved.picker;
      this.disabledModelKeys = new Set(resolved.disabledModelKeys ?? []);
      this.managedProviderIds = new Set(resolved.managedProviderIds ?? []);
      this.providerInventoryAuthoritative = resolved.providerInventoryAuthoritative ?? false;
      if (!resolved.ok || !resolved.runtime) return false;
      this.setResolvedRuntime(resolved.runtime);
      if (resolved.warning) vscode.window.showWarningMessage(`ZCode: ${resolved.warning}`);
      this.syncStartupConfig(resolved.runtime, timing);
      client.setDefaultRuntime(resolved.runtime);
      return true;
    });
    const ready = await settled.then(
      value => ({ status: "fulfilled" as const, value }),
      reason => ({ status: "rejected" as const, reason })
    );
    if (this.client !== client) return;
    if (ready.status === "rejected") {
      // Config failed while the backend may still be starting. Stop this
      // attempt immediately; its later result must not replace the error.
      this.disposeClient();
      this.failStartupPreparation(ready.reason);
      return;
    }
    if (ready.value === false) {
      const resolved = await loginPromise.catch(() => null);
      if (this.client !== client) return;
      this.clearStartupPhase();
      this.disposeClient();
      this.showLoginSetup(resolved ?? { ok: false, picker: this.picker });
      return;
    }
    const started = await startup;
    if (this.client !== client) return;
    if (started.status === "rejected") {
      const message = userFacingError(started.reason);
      logError("ZCode startup failed", started.reason);
      const stage = launch.remembered ? "restore" : launch.createNew ? "create" : "startup";
      this.clearStartupPhase();
      this.lastStartupFailure = { message, stage };
      this.showStartupError(message, undefined, stage);
      this.post({ type: "session_error", message, recoveryStage: stage });
      return;
    }
    void this.context.globalState.update(LAST_BINARY_KEY, launch.binaryPath);
    if (client.currentSessionId) this.rememberSession(client.currentSessionId);
    await this.pushSessionState({ startupList: client.takeStartupSessions() });
  }

  private async runRecoveryAction(action: RecoveryAction): Promise<void> {
    if (action === "binaryPath" || action === "nodePath") {
      await vscode.commands.executeCommand("workbench.action.openSettings", `@id:zcode.${action}`);
    } else if (action === "pickModel") await this.quickSelectModel();
    else await this.startZCode({ force: true });
  }

  private syncStartupConfig(runtime: ResolvedRuntime, timing: StartupTiming): void {
    const started = Date.now();
    try {
      syncCliConfig(runtime, readV2Config());
    } finally {
      timing.add("syncCliConfig", Date.now() - started);
    }
  }

  private failStartupPreparation(error: unknown): void {
    const message = userFacingError(error);
    logError("ZCode startup preparation failed", error);
    this.clearStartupPhase();
    this.lastStartupFailure = { message };
    this.showStartupError(message);
    this.post({ type: "session_error", message });
  }

  private showStartupError(message: string, recoveryOverride?: RecoveryAction, stage?: RecoveryStage): void {
    const guidance = errorGuidance(message, stage);
    const action = recoveryOverride ?? guidance.action;
    const primary = t(recoveryOverride === "retry" ? "重新读取登录" : guidance.label);
    const logLabel = t("打开日志"), communityLabel = t("社区提问");
    void vscode.window.showErrorMessage(`${t(guidance.title)}\n${t(guidance.hint)}`, primary, logLabel, communityLabel)
      .then(async choice => {
        if (choice === primary) await this.runRecoveryAction(action);
        else if (choice === logLabel) getLog().show(true);
        else if (choice === communityLabel) await vscode.env.openExternal(vscode.Uri.parse(COMMUNITY_URL));
      }).then(undefined, error => logWarn("Recovery action failed", error));
  }

  private async pushSessionState(opts?: { forceHistory?: boolean; startupList?: SessionSummary[]; kind?: "created" }): Promise<void> {
    const client = this.client;
    const sessionId = client?.currentSessionId;
    const ticket = this.switchTicket;
    if (!client || !sessionId) return;
    const epoch = this.webviewEpoch;
    const isCurrent = () => client === this.client && sessionId === client.currentSessionId && ticket === this.switchTicket;
    this.lastStartupFailure = undefined;
    this.clearStartupPhase();
    this.post({ type: "session_ready", sessionId, title: client.currentTitle || "新会话", viewGen: ticket,
      slashCommands: client.currentSlashCommands, ...(opts?.kind ? { kind: opts.kind } : {}) });
    this.paintTitle(client.currentTitle);
    if (opts?.forceHistory || !client.historyDelivered(sessionId)) {
      const history = await client.loadHistory();
      if (!isCurrent()) return;
      this.postHistory(history, ticket);
    }
    const wasLive = !client.viewChanging;
    client.endViewChange();
    if (wasLive && opts?.forceHistory) client.replayLiveState?.();
    const indexStarted = Date.now();
    this.indexCurrentSession();
    this.timing?.add("currentTaskIndex", Date.now() - indexStarted);
    await this.refreshSessions(false, opts?.startupList);
    if (!isCurrent()) return;
    const current = this.sessions.find((s) => s.sessionId === sessionId);
    if (current?.title) this.paintTitle(current.title);
    await this.pushModels();
    if (isCurrent()) await client.emitSessionControls();
    if (isCurrent()) {
      this.pushedEpoch = epoch;
      this.timing?.mark("metadataReadyMs");
    }
  }

  private async refreshSessions(includeArchived = false, startupList?: SessionSummary[], listVisible = false, loadMore = false): Promise<void> {
    const client = this.client;
    const ticket = this.switchTicket;
    if (!client) return;
    const view = includeArchived ? "archived" : "active";
    const workspacePath = this.workspacePath;
    const request = ++this.sessionListRequest;
    const currentRequest = () => client === this.client && ticket === this.switchTicket
      && request === this.sessionListRequest && sameWorkspacePath(workspacePath, this.workspacePath);
    try {
      const limit = startupList ? 80 : loadMore ? this.sessionListLimit * 2 : this.sessionListLimit;
      const page = !startupList && (listVisible || limit > 80)
        ? await client.listSessionsPage(true, limit)
        : { sessions: startupList ?? await client.listSessions(true), hasMore: undefined };
      if (!currentRequest()) return;
      const serverList = page.sessions;
      this.sessionListLimit = limit;
      this.sessionListHasMore = page.hasMore ?? serverList.length >= limit;
      const indexStarted = Date.now();
      const archiveTimes = loadSessionArchiveTimes(serverList.map(s => s.sessionId));
      const listed = serverList.map(s => archiveTimes.has(s.sessionId)
        ? { ...s, archivedAt: archiveTimes.get(s.sessionId) || undefined }
        : s);
      // Persistent flags are authoritative and must be read after the list returns.
      const flags = this.workspacePath
        ? loadTaskFlags(this.workspacePath)
        : { archived: [], deleted: [], pinned: [] };
      const archived = new Set(flags.archived);
      const deleted = new Set(flags.deleted);
      const pinned = new Set(flags.pinned);
      const overridden = loadOverriddenTitles(this.workspacePath);
      const available = listed
        .map((s) => {
          const title = overridden[s.sessionId] || s.title;
          const model = s.model || this.sessionModelFor(s.sessionId);
          return { ...s, title, model };
        })
        .filter((s) => !deleted.has(s.sessionId))
        .map((s) => {
          const archivedAt = s.archivedAt || (archived.has(s.sessionId) ? 1 : undefined);
          return {
            ...s,
            archivedAt,
            pinned: !archivedAt && pinned.has(s.sessionId),
          };
        });
      // Both tabs come from the same all-session response. Keep references
      // independent of the tab currently displayed, including restores/deletes.
      const activeSessions = available
        .filter(s => !s.archivedAt)
        .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
      this.sessionListViews.active = { sessions: activeSessions, state: "ready", loaded: true };
      this.sessionListViews.archived = { sessions: available.filter(s => !!s.archivedAt), state: "ready", loaded: true };
      const displayed = this.sessionListViews[view].sessions;
      this.sessions = displayed;
      this.post({
        type: "sessions",
        sessions: displayed,
        referenceSessions: this.sessionListViews.active.sessions.map(({ sessionId, title }) => ({ sessionId, title })),
        currentId: client.currentSessionId,
        includeArchived,
        notice: "ready",
        hasMore: this.sessionListHasMore,
      });
      const tasks: DesktopTask[] = [];
      for (const s of listed) {
        const ws = this.workspacePath || s.workspacePath || "";
        if (!ws || deleted.has(s.sessionId)) continue;
        tasks.push({
          workspacePath: ws,
          sessionId: s.sessionId,
          title: s.title,
          model: s.model
            ? `${s.model.providerId}/${s.model.modelId}`
            : undefined,
          status: s.status === "waiting" || s.status === "paused" ? "running"
            : s.status === "running" || s.status === "completed" || s.status === "error" ? s.status : undefined,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          archived: archived.has(s.sessionId) || !!s.archivedAt,
          mode:
            s.sessionId === client.currentSessionId
              ? client.currentMode()
              : undefined,
        });
      }
      const indexed = await indexListedDesktopTasks(tasks, currentRequest);
      // A server list may be paginated. Never delete desktop tasks absent from it.
      this.timing?.add("sessionListIndex", Date.now() - indexStarted);
      this.timing?.addCount("sessionListIndexCount", indexed);
    } catch (e) {
      if (!currentRequest()) return;
      logWarn("listSessions failed", e);
      const cached = this.sessionListViews[view];
      cached.state = "failed";
      // The webview keeps one list. A hidden failure must not replace the
      // page currently on screen, and a page with no cache cannot borrow the other.
      if (!listVisible) return;
      this.post({
        type: "sessions",
        sessions: cached.loaded ? cached.sessions : [],
        referenceSessions: this.sessionListViews.active.sessions.map(({ sessionId, title }) => ({ sessionId, title })),
        currentId: this.client?.currentSessionId,
        includeArchived,
        notice: cached.loaded ? "stale" : "initial",
        hasMore: this.sessionListHasMore,
      });
    }
  }

  private async runSessionOperation(
    action: () => string,
    operation: (saved: () => void) => Promise<void>
  ): Promise<void> {
    let saved = false;
    try {
      await operation(() => { saved = true; });
    } catch (e) {
      logError("session management operation failed", e);
      // Management failures must never terminate the running conversation UI.
      // Report even after a switch: the user still needs the operation's outcome.
      this.post({ type: "toast", text: e instanceof SessionSyncError ? userFacingError(e) : saved
        ? t("{0}已保存，但后续同步未完成：{1}", { 0: action(), 1: userFacingError(e) })
        : t("{0}未能完成：{1}", { 0: action(), 1: userFacingError(e) }) });
    }
  }

  private async applyRename(sessionId: string, title: string): Promise<void> {
    await this.runSessionOperation(() => t("重命名会话"), async saved => {
      const next = title.trim();
      if (!next) return;
      if (this.workspacePath) {
        setSessionDisplayTitle(this.workspacePath, sessionId, next);
        saved();
      }
      if (this.client?.currentSessionId === sessionId) {
        await this.client.renameSession(next);
      }
      this.paintTitle(next, sessionId);
      await this.refreshSessions();
      this.post({ type: "toast", text: t("已重命名") });
    });
  }

  private async renameSession(sessionId: string, suggested?: string, actionRequestId?: string): Promise<void> {
    const workspacePath = this.workspacePath;
    const current =
      suggested ||
      this.sessions.find((s) => s.sessionId === sessionId)?.title ||
      (this.client?.currentSessionId === sessionId
        ? this.client.currentTitle
        : "") ||
      "";
    const value = await vscode.window.showInputBox({
      prompt: t("会话名称"),
      value: current,
      placeHolder: t("输入新的会话名称"),
    });
    if (value == null) return;
    if (!sameWorkspacePath(workspacePath, this.workspacePath)) {
      this.post({ type: "toast", text: t("工作区已切换，请在原工作区重试。") });
      return;
    }
    if (value.trim() && actionRequestId) this.post({ type: "session_action_started", sessionId, actionRequestId, action: "rename" });
    await this.applyRename(sessionId, value);
  }

  private async deleteSession(sessionId: string): Promise<void> {
    await this.runSessionOperation(() => t("删除会话"), async saved => {
      const workspacePath = this.workspacePath;
      if (!workspacePath) return;
      const session = this.sessions.find((s) => s.sessionId === sessionId);
      if (!this.sessionIsArchived(sessionId)) {
        this.post({ type: "toast", text: t("请先归档再删除") });
        return;
      }
      const title = session?.title || t("该会话");
      const deleteLabel = t("删除");
      const choice = await vscode.window.showWarningMessage(
        t("删除会话「{0}」？会从侧栏移除，与 ZCode 桌面端删除一致。", { 0: title }),
        { modal: true },
        deleteLabel
      );
      if (choice !== deleteLabel) return;
      if (!sameWorkspacePath(workspacePath, this.workspacePath)) {
        this.post({ type: "toast", text: t("工作区已切换，请在原工作区重试。") });
        return;
      }
      setTaskDeleted(workspacePath, sessionId);
      saved();
      const client = this.client;
      const ticket = this.switchTicket;
      if (this.client?.currentSessionId === sessionId) {
        const listed = await this.client.listSessions(false);
        const next = this.nextUsableSession(listed, [sessionId]);
        if (client === this.client && ticket === this.switchTicket && client?.currentSessionId === sessionId) {
          if (next) await this.switchSession(next.sessionId);
          else await this.newSession();
        }
      }
      // Deleting only starts from the archived tab; keep the list there instead
      // of bouncing the user back to the active tab.
      await this.refreshSessions(true);
      this.post({ type: "toast", text: t("会话已删除") });
    });
  }

  private async archiveSession(sessionId: string, archived: boolean): Promise<void> {
    await this.runSessionOperation(() => t(archived ? "归档会话" : "恢复会话"), async saved => {
      if (!this.workspacePath) return;
      const current = this.client;
      const live = archived && current?.attachedNewSessionId === sessionId && !this.sessionsWithUserMessages.has(sessionId);
      const controls = live ? current.confirmedControls() : undefined;
      const model = live ? current.confirmedModel() : undefined;
      setTaskArchived(this.workspacePath, sessionId, archived, controls && {
        title: current?.currentTitle || t("新会话"),
        model: model && `${model.providerId}/${model.modelId}`,
        mode: controls.mode,
        baseMode: controls.baseMode || "build",
        planEnabled: !!controls.planEnabled,
      });
      saved();
      const client = this.client;
      const ticket = this.switchTicket;
      if (archived && client?.currentSessionId === sessionId) {
        const listed = await client.listSessions(false);
        const next = this.nextUsableSession(listed, [sessionId]);
        if (client === this.client && ticket === this.switchTicket && client.currentSessionId === sessionId) {
          if (next) await this.switchSession(next.sessionId);
          else await this.newSession();
        }
      }
      await this.refreshSessions(!archived);
      this.post({
        type: "toast",
        text: t(archived ? "会话已归档" : "会话已恢复"),
      });
    });
  }

  private async pinSession(sessionId: string, pinned: boolean): Promise<void> {
    await this.runSessionOperation(() => t(pinned ? "置顶会话" : "取消置顶会话"), async saved => {
      if (!this.workspacePath) return;
      const current = this.client;
      const live = pinned && current?.attachedNewSessionId === sessionId && !this.sessionsWithUserMessages.has(sessionId);
      const controls = live ? current.confirmedControls() : undefined;
      const model = live ? current.confirmedModel() : undefined;
      setTaskPinned(this.workspacePath, sessionId, pinned, controls && {
        title: current?.currentTitle || t("新会话"),
        model: model && `${model.providerId}/${model.modelId}`,
        mode: controls.mode,
        baseMode: controls.baseMode || "build",
        planEnabled: !!controls.planEnabled,
      });
      saved();
      await this.refreshSessions(false);
      this.post({
        type: "toast",
        text: t(pinned ? "会话已置顶" : "已取消置顶"),
      });
    });
  }

  private markLiveCatalogStale(client = this.client, sessionId = client?.currentSessionId): void {
    if (client && this.livePicker?.client === client && this.livePicker.sessionId === sessionId) this.livePicker.stale = true;
  }

  private liveCatalogState(): "fresh" | "stale" | "missing" {
    const client = this.client;
    if (!client?.currentSessionId || this.livePicker?.client !== client || this.livePicker.sessionId !== client.currentSessionId) {
      return "missing";
    }
    return this.livePicker.stale ? "stale" : "fresh";
  }

  /** Refresh model spelling and disabled states before a Start Plan switch. */
  private async refreshStartPlanCatalog(providerId: string): Promise<void> {
    if (START_PLAN_PROVIDER.test(providerId) && this.client?.currentSessionId && this.liveCatalogState() !== "fresh") {
      await this.pushModels();
    }
  }

  private async pushModels(forceRead = false): Promise<void> {
    const client = this.client;
    const sessionId = client?.currentSessionId;
    const ticket = this.switchTicket;
    const pendingModel = this.pendingModelFor(sessionId);
    const hasFreshCurrent = !forceRead && !!client && client.hasFreshSessionModel() && !!(pendingModel || this.currentModel);
    const sameSession = !!client && this.livePicker?.client === client && this.livePicker.sessionId === sessionId;
    const staleCatalog = sameSession && !!this.livePicker!.stale;
    const hasLiveCatalog = sameSession && !staleCatalog;
    if (client && sessionId && (!hasLiveCatalog || !hasFreshCurrent)) {
      const read = ++this.liveCatalogReads;
      let known = false;
      try {
        const live = await client.readAvailableModels(!forceRead && !staleCatalog);
        if (client !== this.client || sessionId !== client.currentSessionId || ticket !== this.switchTicket) return;
        if (read === this.liveCatalogReads) {
          known = live.known;
          if (live.known) {
            this.livePicker = {
              client,
              sessionId,
              models: live.available,
            };
          }
          if (live.current && !pendingModel && !hasFreshCurrent) this.currentModel = live.current;
        }
      } catch (e) {
        logWarn("Could not read live session model", e);
      }
      // A later read owns the catalog. An unknown one keeps the last valid list and is read again.
      if (read === this.liveCatalogReads && !known) this.markLiveCatalogStale(client, sessionId);
    }
    const pending = this.pendingModelFor(this.client?.currentSessionId);
    this.postModelChoices(pending ?? this.currentModel ?? (this.runtime
      ? { providerId: this.runtime.providerId, modelId: this.runtime.modelId }
      : undefined));
    this.pushNewSessionDefaults();
  }

  /** Merge CLI archive facts before choosing, even before the first list refresh. */
  private sessionExclusions(
    extra: Iterable<string> = [],
    listed: Array<{ sessionId: string; archivedAt?: number }> = []
  ): Set<string> {
    const flags = this.workspacePath
      ? loadTaskFlags(this.workspacePath)
      : { archived: [], deleted: [] };
    const excluded = new Set([...flags.archived, ...flags.deleted, ...extra]);
    const archiveTimes = loadSessionArchiveTimes(listed.map(session => session.sessionId));
    for (const session of listed) {
      // An explicit CLI null also overrides an old archivedAt in a server page.
      if (archiveTimes.has(session.sessionId) ? archiveTimes.get(session.sessionId) : session.archivedAt) {
        excluded.add(session.sessionId);
      }
    }
    return excluded;
  }

  private nextUsableSession(
    listed: Array<{ sessionId: string; archivedAt?: number }>,
    extra: string[] = []
  ): { sessionId: string; archivedAt?: number } | undefined {
    const excluded = this.sessionExclusions(extra, listed);
    return listed.find((s) => !excluded.has(s.sessionId));
  }

  private chooseStartupSession(
    listed: SessionSummary[],
    remembered: string | undefined,
    rejected: ReadonlySet<string>
  ): string | undefined {
    const candidates = remembered && !listed.some(session => session.sessionId === remembered)
      ? [...listed, { sessionId: remembered }] : listed;
    const excluded = this.sessionExclusions(rejected, candidates);
    if (remembered && !excluded.has(remembered)) return remembered;
    return listed.find((s) => !excluded.has(s.sessionId))?.sessionId;
  }

  private rememberSession(sessionId: string): void {
    void this.context.workspaceState.update(LAST_SESSION_KEY, sessionId);
  }

  private sessionModels(): Record<string, { providerId: string; modelId: string }> {
    return (
      this.context.workspaceState.get<
        Record<string, { providerId: string; modelId: string }>
      >(SESSION_MODELS_KEY) ?? {}
    );
  }

  private sessionModelFor(
    sessionId?: string | null
  ): { providerId: string; modelId: string } | undefined {
    if (!sessionId) return undefined;
    return this.sessionModels()[sessionId];
  }

  private rememberSessionModel(
    sessionId: string | null | undefined,
    model: { providerId: string; modelId: string }
  ): void {
    if (!sessionId || !model.providerId || !model.modelId) return;
    const all = { ...this.sessionModels(), [sessionId]: model };
    void this.context.workspaceState.update(SESSION_MODELS_KEY, all);
  }

  private handleZCodeEvent(event: ZCodeEvent) {
    if (event.type === "model_info") {
      const model = event.data as { providerId: string; modelId: string };
      this.rememberSessionModel(this.client?.currentSessionId, model);
      this.currentModel = model;
    }
    if (!this.view) return;
    switch (event.type) {
      case "session_ready": {
        const data = event.data as {
          sessionId: string;
          title?: string;
          kind?: string;
          viewGen?: number;
          slashCommands?: Array<{ name: string; description: string; inputHint: string }>;
        };
        if (data.viewGen !== undefined && data.viewGen !== this.switchTicket) break;
        this.post({
          type: "session_ready",
          sessionId: data.sessionId,
          title: data.title || "新会话",
          kind: data.kind,
          viewGen: data.viewGen,
          slashCommands: data.slashCommands ?? [],
        });
        this.paintTitle(data.title);
        break;
      }
      case "skill_catalog": {
        const data = event.data as {
          sessionId: string;
          skills?: Array<{ name: string; description: string; path: string }>;
        };
        if (data.sessionId === this.client?.currentSessionId) {
          const config = vscode.workspace.getConfiguration("zcode");
          const skills = withDesktopPluginSkillPrompts(
            data.skills ?? [],
            this.allowedDesktopPlugins(),
            config.get<boolean>("showSuppressedPluginSkills") !== false,
          );
          this.post({ type: "skill_catalog", sessionId: data.sessionId, skills });
        }
        break;
      }
      case "subagent_catalog": {
        const data = event.data as { sessionId: string; agents: Array<{ name: string; description: string; source: string }> };
        if (data.sessionId === this.client?.currentSessionId) this.post({ type: "subagent_catalog", ...data });
        break;
      }
      case "subagent_details": {
        const data = event.data as { sessionId: string; parentToolCallId: string; activity: unknown };
        if (data.sessionId === this.client?.currentSessionId) this.post({ type: "subagent_details", ...data });
        break;
      }
      case "assistant_text":
        this.post({
          type: "assistant_text",
          text: (event.data as { text: string }).text,
        });
        break;
      case "transcript_sync": {
        const data = event.data as { sessionId: string; items: unknown[]; truncated: boolean };
        if (data.sessionId === this.client?.currentSessionId) this.postHistory(data, this.switchTicket, "transcript-sync");
        break;
      }
      case "assistant_text_delta":
        this.post({
          type: "assistant_text_delta",
          ...(event.data as object),
          partId: (event.data as { partId?: string }).partId,
          delta: (event.data as { delta: string }).delta,
          fullText: (event.data as { fullText: string }).fullText,
        });
        break;
      case "assistant_reasoning_delta":
        this.post({
          type: "assistant_reasoning_delta",
          ...(event.data as object),
          partId: (event.data as { partId?: string }).partId,
          delta: (event.data as { delta: string }).delta,
          fullText: (event.data as { fullText: string }).fullText,
        });
        break;
      case "tool_call":
        this.post({ type: "tool_call", ...(event.data as object) });
        break;
      case "status":
        this.post({
          type: "status",
          ...(event.data as { status: string; message?: string }),
        });
        break;
      case "sync_status":
        this.post({type: "sync_status", ...(event.data as object)});
        break;
      case "session_error":
        this.post({
          type: "session_error",
          message: (event.data as { message?: string }).message,
        });
        break;
      case "session_defaults_warning":
        this.post({ type: "toast", text: (event.data as { message: string }).message });
        break;
      case "session_title": {
        const data = event.data as { title: string; sessionId?: string };
        this.paintTitle(data.title);
        this.indexCurrentSession(data.title);
        break;
      }
      case "model_info": {
        const pending = this.pendingModelFor(this.client?.currentSessionId);
        this.postModelChoices(pending ?? this.currentModel);
        break;
      }
      case "permission_request":
        this.post({ type: "permission_request", ...(event.data as object) });
        break;
      case "user_input_request":
        this.post({ type: "user_input_request", ...(event.data as object) });
        break;
      case "session_controls":
        this.post({ type: "session_controls", ...(event.data as object) });
        break;
      case "queue_sync":
        this.post({ type: "queue_sync", ...(event.data as object) });
        break;
      case "conversation_activity":
        this.post({ type: "conversation_activity", ...(event.data as object) });
        break;
      case "goal_state":
        this.post({ type: "goal_state", ...(event.data as object) });
        break;
      case "context_usage":
        this.post({ type: "context_usage", ...(event.data as object) });
        break;
      case "conversation_sync":
        this.post({ type: "conversation_sync", ...(event.data as object) });
        break;
      case "session_activity":
        this.post({ type: "session_activity", ...(event.data as object) });
        break;
      case "turn_completed": {
        const data = event.data as { sessionId?: string; turnId?: string };
        if (data.sessionId && data.sessionId === this.client?.currentSessionId && data.turnId && this.showTurnSpeed()) {
          this.scheduleTurnSpeedLookup(data.sessionId, data.turnId);
        }
        break;
      }
    }
  }

  private runningPoll: NodeJS.Timeout | undefined;

  private startRunningPoll(): void {
    this.setRunningPollVisibility(this.view?.visible === true);
  }

  private setRunningPollVisibility(visible: boolean): void {
    if (!visible) {
      if (this.runningPoll) clearInterval(this.runningPoll);
      this.runningPoll = undefined;
      return;
    }
    if (!this.client || this.runningPoll) return;
    // Catch up immediately after reopening the panel, then resume the regular
    // poll. Hidden panels do not need to keep background badges current.
    this.client.pollBackgroundRuns();
    // An unsupported runtime cannot read session storage; avoid repeatedly retrying at the normal rate.
    this.runningPoll = setInterval(() => this.client?.pollBackgroundRuns(), nativeSqliteAvailable() ? 1500 : 15000);
    this.runningPoll.unref?.();
  }

  private get liveClient(): ZCodeClient | null {
    return this.client && this.client.isAlive !== false ? this.client : null;
  }

  private get attachedClient(): ZCodeClient | null {
    const client = this.liveClient;
    return client && client.sessionAttached !== false ? client : null;
  }

  private async insertCodeIntoEditor(code: string, codeLanguage?: string): Promise<void> {
    try {
      const editor = vscode.window.activeTextEditor;
      const scheme = editor?.document?.uri?.scheme;
      const isWritableFs = typeof vscode.workspace.fs?.isWritableFileSystem === "function"
        ? (scheme ? vscode.workspace.fs.isWritableFileSystem(scheme) === true : false)
        : scheme === "file";
      const canEdit = !!editor
        && !!editor.document
        && !editor.document.isClosed
        && Array.isArray(editor.selections)
        && editor.selections.length > 0
        && !!scheme
        && (scheme === "untitled" || scheme === "vscode-notebook-cell" || isWritableFs);
      if (canEdit) {
        let ok = false;
        try {
          ok = await editor.edit(editBuilder => {
            for (const selection of editor.selections) {
              editBuilder.replace(selection, code);
            }
          });
        } catch (editError) {
          logWarn("insertCodeIntoEditor active editor edit failed; falling back to untitled tab", editError);
          ok = false;
        }
        if (ok) {
          editor.revealRange?.(editor.selection);
          this.post({ type: "toast", text: t("已插入到编辑器") });
          return;
        }
      }
      const normalizedLang = normalizeCodeLanguageId(codeLanguage);
      const doc = await vscode.workspace.openTextDocument({
        content: code,
        ...(normalizedLang ? { language: normalizedLang } : {}),
      });
      await vscode.window.showTextDocument(doc, { preview: false });
      this.post({ type: "toast", text: t("已在新标签页打开代码") });
    } catch (error) {
      logWarn("insertCodeIntoEditor failed", error);
      this.post({ type: "toast", text: t("无法插入代码：{0}", { 0: userFacingError(error) }) });
    }
  }

  private pendingOpenSettings: string | null = null;
  private pendingOpenFind = false;

  showChromeSettings(focus?: string): void {
    this.pendingOpenSettings = focus ?? "";
    void vscode.commands.executeCommand("workbench.view.extension.zcode-sidebar").then(() => {
      this.flushOpenSettings();
    }, () => undefined);
  }

  openFind(): void {
    this.pendingOpenFind = true;
    void vscode.commands.executeCommand("workbench.view.extension.zcode-sidebar").then(() => {
      this.flushOpenFind();
    }, () => undefined);
  }

  refreshQuota(): void {
    this.client?.refreshQuotaNow();
  }

  refreshListedSkills(): void {
    this.client?.refreshSkillCatalog();
  }

  async setQuotaApiKey(): Promise<void> {
    const choices = configuredQuotaAdapters()
      .filter(adapter => adapter.auth !== "none" && adapter.apiKeySource !== "zcode")
      .map(adapter => ({ label: adapter.displayName, description: adapter.providerId, adapter }));
    if (choices.length === 0) {
      const action = await vscode.window.showInformationMessage(
        t("当前没有可保存密钥的额度适配器，请检查 zcode.quotaAdapters。"),
        t("打开设置")
      );
      if (action) await vscode.commands.executeCommand("workbench.action.openSettings", "zcode.quotaAdapters");
      return;
    }
    const selected = await vscode.window.showQuickPick(choices, { placeHolder: t("选择要保存 API Key 的额度适配器") });
    if (!selected) return;
    const value = await vscode.window.showInputBox({
      title: selected.adapter.displayName,
      prompt: t("API Key 将保存在 VS Code 安全存储中，不会写入 settings.json。留空可删除已有密钥。"),
      placeHolder: t("输入 API Key"),
      password: true,
      ignoreFocusOut: true,
    });
    if (value === undefined) return;
    const key = quotaSecretStorageKey(selected.adapter.id);
    try {
      if (value.trim()) await this.context.secrets.store(key, value.trim());
      else await this.context.secrets.delete(key);
    } catch {
      await vscode.window.showErrorMessage(t("无法访问 VS Code 安全存储，额度 API Key 未保存。"));
      return;
    }
    await vscode.window.showInformationMessage(t("额度适配器密钥已更新：{0}", { 0: selected.adapter.displayName }));
    this.refreshQuota();
  }

  private flushOpenSettings(): void {
    if (this.pendingOpenSettings === null || !this.view || !this.contextViewReady) return;
    const focus = this.pendingOpenSettings;
    this.pendingOpenSettings = null;
    this.post({ type: "openSettings", ...(focus ? { focus } : {}) });
  }

  private flushOpenFind(): void {
    if (!this.pendingOpenFind || !this.view || !this.contextViewReady) return;
    this.pendingOpenFind = false;
    this.post({ type: "openFind" });
  }

  private post(msg: Record<string, unknown>): void {
    if (msg.type === "view_reset") this.sendTiming.clear();
    if (["assistant_text_delta", "assistant_reasoning_delta"].includes(String(msg.type)) && msg.streaming !== false &&
        typeof (msg.fullText ?? msg.delta) === "string" && String(msg.fullText ?? msg.delta).length > 0) {
      const sessionId = this.client?.currentSessionId;
      const timingId = sessionId ? this.sendTiming.firstOutput(sessionId) : undefined;
      if (timingId) msg = { ...msg, timingId, sessionId };
    }
    if (msg.type === "status") {
      const status = String(msg.status || "");
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : this.client?.currentSessionId;
      if (sessionId && status === "running") this.sendTiming.running(sessionId);
      if (sessionId && ["completedSuccess", "completedInterrupted", "error", "exited"].includes(status)) {
        this.sendTiming.endForSession(sessionId, status === "completedSuccess" ? "completed" : "interrupted");
      }
      if (["connecting", "resolving_credentials", "running", "stopping", "completedSuccess", "completedInterrupted", "exited", "error"].includes(status)) this.diagnosticStatus = status;
    } else if (msg.type === "session_ready") this.diagnosticStatus = "connected";
    else if (msg.type === "setup") this.diagnosticStatus = "setup_required";
    if (msg.type === "setup" || msg.type === "session_error" || msg.type === "status" && ["error", "exited"].includes(String(msg.status))) {
      this.recentIssues.push({at: new Date().toISOString(), category: issueCategory(String(msg.reason || msg.message || msg.status || ""))});
      this.recentIssues = this.recentIssues.slice(-10);
    }
    const fields = msg.type === "toast" ? ["text"]
      : msg.type === "setup" ? ["reason", "hint"]
      : msg.type === "status" || msg.type === "session_error" ? ["message"]
      : msg.type === "file_changes" ? ["error"] : [];
    const localized = { ...msg };
    for (const field of fields) {
      if (typeof localized[field] === "string") localized[field] = t(localized[field] as string);
    }
    void this.view?.webview.postMessage(localized);
    if (msg.type === "session_ready" && typeof msg.sessionId === "string") {
      const turns = this.revertedTurnFilesForSession(msg.sessionId);
      if (turns) void this.view?.webview.postMessage({ type: "reverted_turn_files", sessionId: msg.sessionId, turns });
    }
  }

  private disposeClient(): void {
    const previous = this.client;
    const previousSessionId = previous?.currentSessionId ?? undefined;
    this.currentViewReset = undefined;
    this.failedViewChange = undefined;
    this.currentModel = undefined;
    this.pendingModel = null;
    this.backgroundBashOutputPaths.clear();
    this.sendTiming.clear();
    if (this.runningPoll) {
      clearInterval(this.runningPoll);
      this.runningPoll = undefined;
    }
    this.indexCurrentSession();
    this.client?.dispose();
    this.client = null;
    if (previous && !this.disposed) {
      this.post({
        type: "status",
        status: "disconnected",
        ...(previousSessionId ? { sessionId: previousSessionId } : {}),
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearTurnSpeedTimers();
    this.fileSearchCancellation?.cancel();this.fileSearchCancellation?.dispose();
    this.releaseViewListeners();
    this.clearStartupPhase();
    this.disposeClient();
  }
}

export type WebviewIn = {
  workId?: string;
  timingId?: string;
  frameWaitMs?: number;
  historySyncMs?: number;
  historyFrameMs?: number;
  historyItemCount?: number;
  historyPreviousDomRows?: number;
  historyCurrentDomRows?: number;
  historyTruncated?: boolean;
  historyVisible?: boolean;
  historyRenderSource?: string;
  historyRenderMode?: string;
  renderSource?: string;
  sentAt?: number;
  setting?: "binaryPath" | "nodePath";
  type: string;
  attachments?: ImageAttachment[];
  imageId?: string;
  maxImages?: number;
  attachmentIndex?: number;
  dataUrl?: string;
  uris?: string[];
  fileName?: string;
  language?: LanguageSetting;
  codeLanguage?: string;
  chrome?: ComposerChrome;
  defaults?: NewSessionDefaults;
  chromeKey?: string;
  enabled?: boolean;
  text?: string;
  abbreviationKey?: string;
  abbreviation?: string;
  sessionId?: string;
  parentToolCallId?: string;
  childSessionId?: string;
  providerId?: string;
  modelId?: string;
  restart?: boolean;
  includeArchived?: boolean;
  listVisible?: boolean;
  loadMore?: boolean;
  requestId?: string;
  actionRequestId?: string;
  optionId?: string;
  mode?: string;
  planMode?: boolean;
  recoveryText?: string;
  thoughtLevel?: string;
  viewGen?: number;
  title?: string;
  commit?: boolean;
  action?: "accept" | "decline" | "cancel";
  content?: unknown;
  reason?: string;
  path?: string;
  fileChange?: FileChange;
  previewCandidates?: string[];
  signature?: string;
  fileChangesState?: string;
  chips?: ContextChip[];
  sessionRefs?: SessionReference[];
  chip?: ContextChip;
  edit?: boolean;
  editRequestId?: string;
  line?: number;
  endLine?: number;
  immediate?: boolean;
  keepDraft?: boolean;
  queueItemId?: string;
  beforeQueueItemId?: string | null;
  commandId?: string;
  oldestId?: string;
  messageId?: string;
  rowId?: number;
  entityId?: string;
  workspaceMode?: "preserve" | "rewind";
  turnId?: string;
  patches?: StructuredPatch[];
  reverted?: boolean;
  skipPaths?: string[];
};

const CODE_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescriptreact",
  js: "javascript",
  jsx: "javascriptreact",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  shell: "shellscript",
  yml: "yaml",
  md: "markdown",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  cs: "csharp",
  "c#": "csharp",
  ps1: "powershell",
  pwsh: "powershell",
  dockerfile: "dockerfile",
  kt: "kotlin",
  objc: "objective-c",
  text: "plaintext",
  txt: "plaintext",
};

function normalizeCodeLanguageId(raw?: string): string | undefined {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (!cleaned || cleaned === "code") return undefined;
  return CODE_LANGUAGE_ALIASES[cleaned] ?? (/^[a-z0-9_+#.-]{1,32}$/.test(cleaned) ? cleaned : undefined);
}

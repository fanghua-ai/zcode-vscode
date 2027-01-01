import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import * as fs from "node:fs";
import * as os from "node:os";
import nodeOs from "node:os";
import * as path from "node:path";
import type * as vscode from "vscode";
import { configuredQuotaAdapters, createRetryingDirectoryWatch, fetchConfiguredProviderQuota, mergeAvailablePickerModels, quotaProviderIsSelectable, resolveStartupWorkspacePath, ZCodeViewProvider } from "./extension";
import type { PickerModel, ResolvedRuntime } from "./desktop";
import { readConfiguredProviderApiKey } from "./credentials";
import { SendStatusUnknownError, ZCodeClient } from "./zcodeClient";
import { StartupTiming } from "./startupTiming";
import { TurnSpeedReader } from "./turnSpeed";

const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (file: string) => { exec(sql: string): void; close(): void } };
import type { AvailableModel } from "./zcodeClient";
import { Uri, env as testEnv, setTestLanguage, setTestFiles, workspace, window as testWindow, commands, recoveryCalls, recoveryNotices, setInformationChoice, configUpdates, resetConfigValues, setConfigInspection } from "./testSupport/vscode";
import { DiffDocuments } from "./diffDocuments";

function deferred() {
  let resolve!: (value?: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const fixtureDisposals = new Set<() => void>();
afterEach(() => {
  for (const dispose of fixtureDisposals) dispose();
  fixtureDisposals.clear();
});
function fixture() {
  const posted: Array<{ type: string; [key: string]: unknown }> = [];
  const visibility: boolean[] = [];
  let backgroundPolls = 0;
  const response = deferred();
  const provider = new ZCodeViewProvider({ extensionUri: "file:///unused", extensionPath: "/unused", subscriptions: [], workspaceState: { get: () => undefined, update: async () => {} } } as unknown as vscode.ExtensionContext);
  const state = provider as unknown as {
    client: { currentSessionId: string; currentMode: () => string; confirmedModel: () => {providerId: string; modelId: string} | undefined; confirmedControls: () => Partial<import("./zcodeClient").SessionControls>; setViewVisible: (visible: boolean) => void; pollBackgroundRuns: () => void; dispose: () => void; editUserQuery: () => Promise<unknown>; insertQueuedMessage: (text?: unknown) => Promise<unknown>; conversationFileChanges: () => Promise<unknown>; sendMessage: (...args: unknown[]) => Promise<unknown>; setMode: (mode: string) => Promise<void>; setModel: (...args: unknown[]) => Promise<unknown>; hasFreshSessionModel: () => boolean; readAvailableModels: () => Promise<{ current?: { providerId: string; modelId: string }; available: AvailableModel[]; known: boolean }>;
      activitySince: () => number | undefined; noteHistoryDelivered: () => void; queuedMessages: () => unknown[] };
    switchTicket: number;
    webviewEpoch: number;
    pushedEpoch: number;
    post: (message: { type: string }) => void;
    indexCurrentSession: () => void;
    onWebviewMessage: (message: unknown) => Promise<void>;
    pushSessionState: (opts?: { forceHistory?: boolean }) => Promise<void>;
    startRunningPoll: () => void;
    postHistory: (page: { items: unknown[]; truncated: boolean }, viewGen?: number, renderSource?: "snapshot" | "transcript-sync") => void;
    readSessionQuestions: (sessionId: string) => Array<{ id: string; text: string }>;
    picker: PickerModel[];
    disabledModelKeys: Set<string>;
    currentModel?: { providerId: string; modelId: string };
    pendingModel: { sessionId: string; providerId: string; modelId: string } | null;
    pushModels: (forceRead?: boolean) => Promise<void>;
    modelChoices: () => PickerModel[];
    resolveSessionModelRuntime: (model: { providerId: string; modelId: string }) => Promise<import("./desktop").ResolvedRuntime | null | false>;
  };
  const activeClient = { currentSessionId: "A", currentMode: () => "build", confirmedModel: () => state.currentModel, confirmedControls: () => ({mode:"build"}), setViewVisible: (visible: boolean) => { visibility.push(visible); }, pollBackgroundRuns: () => { backgroundPolls++; }, dispose: () => {}, editUserQuery: () => response.promise, insertQueuedMessage: () => response.promise, conversationFileChanges: () => response.promise, sendMessage: () => response.promise, setMode: async () => {}, setModel: async () => {}, hasFreshSessionModel: () => false, readAvailableModels: async () => ({ available: [], known: true }),
    activitySince: () => undefined, noteHistoryDelivered: () => {}, queuedMessages: () => [] };
  Object.assign(activeClient, {
    listSessionsPage: async (includeArchived = false) => ({
      sessions: await (state.client as unknown as { listSessions: (archived: boolean) => Promise<unknown[]> }).listSessions(includeArchived),
      hasMore: false,
    }),
  });
  state.client = activeClient;
  const pollState = provider as unknown as { runningPoll?: NodeJS.Timeout; dispose: () => void };
  state.post = message => posted.push(message);
  state.indexCurrentSession = () => {};
  let handler!: (message: unknown) => void;
  let onVisibilityChange = () => {};
  let onViewDispose = () => {};
  const releasedListeners: string[] = [];
  const view = {
    visible: true,
    onDidChangeVisibility: (callback: () => void) => { onVisibilityChange = callback; return { dispose() { releasedListeners.push("visibility"); } }; },
    onDidDispose: (callback: () => void) => { onViewDispose = callback; return { dispose() { releasedListeners.push("dispose"); } }; },
    webview: { cspSource: "file:", asWebviewUri: (uri: unknown) => uri, onDidReceiveMessage: (callback: typeof handler) => { handler = callback; return { dispose() { releasedListeners.push("message"); } }; } },
  };
  provider.resolveWebviewView(view as unknown as vscode.WebviewView);
  const dispose = () => {
    fixtureDisposals.delete(dispose);
    provider.dispose();
  };
  fixtureDisposals.add(dispose);
  const switchToB = () => {
    state.client.currentSessionId = "B";
    state.switchTicket++;
  };
  const setVisible = (visible: boolean) => { view.visible = visible; onVisibilityChange(); };
  const disposeView = () => onViewDispose();
  const selectModelFromView = (model: { providerId: string; modelId: string }) => state.onWebviewMessage({
    type: "selectModel", ...model, sessionId: state.client.currentSessionId, viewGen: state.switchTicket,
  });
  return { state, posted, response, handler, switchToB, setVisible, disposeView, releasedListeners, provider, view, visibility, pollState, backgroundPolls: () => backgroundPolls, dispose, selectModelFromView };
}

test("Explorer files wait for the composer and preserve unsaved text in a multi-selection", async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-explorer-files-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const a = path.join(folder, "a.ts");
  const b = path.join(folder, "b.ts");
  fs.writeFileSync(a, "saved");
  fs.writeFileSync(b, "saved");
  const file = (value: string) => Uri.file(value) as unknown as vscode.Uri;
  const f = fixture();
  t.after(f.dispose);
  Object.assign(f.provider, { workspacePath: folder });
  Object.assign(f.state.client, { refreshSkillCatalog() {}, refreshSubagentCatalog() {} });
  f.state.pushSessionState = async () => {};
  const docs = Object.getOwnPropertyDescriptor(workspace, "textDocuments");
  Object.defineProperty(workspace, "textDocuments", { configurable: true,
    value: [{ uri: file(b), isDirty: true, getText: () => "", languageId: "typescript" }] });
  t.after(() => {
    if (docs) Object.defineProperty(workspace, "textDocuments", docs);
    else Reflect.deleteProperty(workspace, "textDocuments");
  });
  await f.provider.insertExplorerFiles([file(a), file(folder), file(b)]);
  assert.equal(f.posted.some(msg => msg.type === "addChip"), false);
  assert.equal(recoveryCalls.at(-1)?.command, "workbench.view.extension.zcode-sidebar");
  await f.state.onWebviewMessage({ type: "ready" });
  assert.deepEqual(f.posted.filter(msg => msg.type === "addChip").map(msg => msg.chip), [
    { path: a, relPath: "a.ts" },
    { path: b, relPath: "b.ts", snapshot: "", languageId: "typescript" },
  ]);
});

test("Explorer folders wait for the composer and keep path-only references", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-explorer-folders-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, "a");
  const nested = path.join(root, "b", "nested");
  fs.mkdirSync(a);
  fs.mkdirSync(nested, { recursive: true });
  const fileInFolder = path.join(a, "file.ts");
  fs.writeFileSync(fileInFolder, "content");
  const uri = (value: string) => Uri.file(value) as unknown as vscode.Uri;
  const f = fixture();
  t.after(f.dispose);
  Object.assign(f.provider, { workspacePath: root });
  Object.assign(f.state.client, { refreshSkillCatalog() {}, refreshSubagentCatalog() {} });
  f.state.pushSessionState = async () => {};
  await f.provider.insertExplorerFolders([uri(a), uri(fileInFolder), uri(nested), uri(root)]);
  assert.equal(f.posted.some(msg => msg.type === "addChip"), false);
  assert.equal(recoveryCalls.at(-1)?.command, "workbench.view.extension.zcode-sidebar");
  await f.state.onWebviewMessage({ type: "ready" });
  assert.deepEqual(f.posted.filter(msg => msg.type === "addChip").map(msg => msg.chip), [
    { path: a, relPath: "a", isDirectory: true },
    { path: nested, relPath: path.join("b", "nested"), isDirectory: true },
    { path: root, relPath: ".", isDirectory: true },
  ]);
});

test("terminal command without a selection preserves non-text clipboard formats", async t => {
  const f = fixture();
  t.after(f.dispose);
  // An image-only clipboard reads as empty text. Any writeText would destroy it.
  Object.defineProperty(testWindow, "activeTerminal", { configurable: true, value: {} });
  Object.defineProperty(testEnv.clipboard, "readText", { configurable: true, value: async () => "" });
  t.after(() => {
    Reflect.deleteProperty(testWindow, "activeTerminal");
    Reflect.deleteProperty(testEnv.clipboard, "readText");
  });
  const writes = t.mock.method(testEnv.clipboard, "writeText");
  await f.provider.insertTerminalSelection();
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(recoveryCalls.at(-1)?.command, "workbench.action.terminal.copySelection");
  assert.equal(f.posted.some(msg => msg.type === "addContextText"), false);
});

test("Markdown file links open workspace images and reject stale or escaping paths", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-markdown-link-"));
  try {
    const root = path.join(dir, "workspace");
    fs.mkdirSync(root);
    const image = path.join(root, "chart.png");
    const outside = path.join(dir, "outside.png");
    fs.writeFileSync(image, "image");
    fs.writeFileSync(outside, "outside");
    let linked = false;
    try { fs.symlinkSync(outside, path.join(root, "linked.png")); linked = true; }
    catch (e) { if (process.platform !== "win32") throw e; }
    const f = fixture();
    (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
    recoveryCalls.length = 0;
    recoveryNotices.length = 0;
    await f.state.onWebviewMessage({ type: "openMarkdownFile", path: image, sessionId: "A" });
    assert.equal(recoveryCalls.at(-1)?.command, "vscode.open");
    assert.equal((recoveryCalls.at(-1)?.args?.[0] as { fsPath: string }).fsPath, fs.realpathSync(image));
    assert.deepEqual(recoveryCalls.at(-1)?.args?.[1], { preview: true });
    await f.state.onWebviewMessage({ type: "openMarkdownFile", path: "chart.png", sessionId: "A" });
    assert.equal((recoveryCalls.at(-1)?.args?.[0] as { fsPath: string }).fsPath, fs.realpathSync(image));
    const opened = recoveryCalls.length;
    const rejected = [outside, path.join(root, "missing.png"), ...(linked ? [path.join(root, "linked.png")] : [])];
    for (const file of rejected) {
      await f.state.onWebviewMessage({ type: "openMarkdownFile", path: file, sessionId: "A" });
    }
    await f.state.onWebviewMessage({ type: "openMarkdownFile", path: image, sessionId: "B" });
    assert.equal(recoveryCalls.length, opened, "an unsafe or stale link reached vscode.open");
    assert.equal(recoveryNotices.length, rejected.length, "rejected local links gave no actionable feedback");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("failed diff commands release virtual documents from both opening paths", async () => {
  const originalExecute = commands.executeCommand;
  const failedDiffUris: Array<{ toString(): string }> = [];
  commands.executeCommand = async (command: string, ...args: unknown[]) => {
    if (command === "vscode.diff") {
      failedDiffUris.push(args[0] as { toString(): string }, args[1] as { toString(): string });
      throw new Error("DIFF_REJECTED");
    }
    return originalExecute(command, ...args);
  };
  try {
    const f = fixture();
    const state = f.state as typeof f.state & {
      diffDocs: DiffDocuments;
      openGitDiff: (filePath: string, patches: unknown[], reverted: boolean) => Promise<void>;
      openFileDiff: (change: { path: string; kind: "edit"; before: string; after: string }) => Promise<void>;
    };
    await assert.rejects(state.openGitDiff("file.ts", [], true), /DIFF_REJECTED/);
    assert.equal(state.diffDocs.provideTextDocumentContent(failedDiffUris[0] as never), "");
    assert.equal(state.diffDocs.provideTextDocumentContent(failedDiffUris[1] as never), "");
    await assert.rejects(state.openFileDiff({ path: "file.ts", kind: "edit", before: "old", after: "new" }), /DIFF_REJECTED/);
    assert.equal(state.diffDocs.provideTextDocumentContent(failedDiffUris[2] as never), "");
    assert.equal(state.diffDocs.provideTextDocumentContent(failedDiffUris[3] as never), "");
    f.dispose();
  } finally {
    commands.executeCommand = originalExecute;
  }
});

test("generated-file preview uses this turn's changed paths and ignores a late session result", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-preview-host-"));
  try {
    const file = path.join(root, "test-hello.md");
    fs.writeFileSync(file, "test");
    const f = fixture();
    (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
    f.state.client.conversationFileChanges = async () => [{ path: "test-hello.md", additions: 1, deletions: 0, patches: [] }];
    const request = { type: "loadPreviewFiles", sessionId: "A", turnId: "turn-1", signature: "v1",
      previewCandidates: [file], rowId: 12, entityId: "header-1", fileChangesState: "active" };
    await f.state.onWebviewMessage(request);
    assert.deepEqual(f.posted.find(message => message.type === "preview_files")?.cards,
      [{ path: "test-hello.md", name: "test-hello.md", kind: "markdown", extension: "MD" }]);
    f.posted.length = 0;
    await f.state.onWebviewMessage({ ...request, signature: "reverted", fileChangesState: "reverted" });
    assert.deepEqual(f.posted.find(message => message.type === "preview_files")?.cards, []);
    f.posted.length = 0;
    let finish!: (files: never[]) => void;
    f.state.client.conversationFileChanges = () => new Promise(resolve => { finish = resolve; });
    const pending = f.state.onWebviewMessage({ ...request, signature: "late" });
    f.switchToB();
    finish([{ path: "test-hello.md", additions: 1, deletions: 0, patches: [] }] as never[]);
    await pending;
    assert.equal(f.posted.some(message => message.type === "preview_files"), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("model picker includes enabled backend shortcuts, excludes desktop-disabled models, and stays session-scoped", async () => {
  const f = fixture();
  f.state.disabledModelKeys = new Set(["moonshot-kimi\0k3"]);
  const deepseek: AvailableModel = {
    providerId: "deepseek",
    modelId: "deepseek-flash",
    label: "deepseek-flash",
    providerLabel: "DeepSeek",
  };
  f.state.picker = [{
    providerId: "configured-provider",
    providerName: "Configured provider",
    kind: "openai-compatible",
    modelId: "configured-model",
    label: "configured-model",
    hasKey: true,
  }];
  f.state.currentModel = { providerId: "account:team", modelId: "current-model" };
  f.state.client.hasFreshSessionModel = () => true;
  let finishA!: (value: { available: AvailableModel[]; known: boolean }) => void;
  f.state.client.readAvailableModels = () => new Promise(resolve => { finishA = resolve; });

  const staleRead = f.state.pushModels();
  f.switchToB();
  finishA({ available: [deepseek], known: true });
  await staleRead;
  assert.deepEqual(f.state.modelChoices().map(model => model.providerId), ["configured-provider"],
    "a delayed catalog from session A leaked into session B");

  f.state.client.readAvailableModels = async () => ({ available: [{
    providerId: "deepseek",
    modelId: "deepseek-v4-pro",
    label: "deepseek-v4-pro",
    providerLabel: "DeepSeek",
  }, {
    providerId: "moonshot-kimi",
    modelId: "k3",
    label: "k3",
    providerLabel: "Kimi",
  }], known: true });
  await f.state.pushModels();
  const posted = f.posted.filter(message => message.type === "models").at(-1);
  const available = posted?.available as PickerModel[];
  assert.deepEqual(available.map(model => [model.providerId, model.modelId]), [
    ["configured-provider", "configured-model"],
    ["deepseek", "deepseek-v4-pro"],
  ], "a desktop-disabled model must not be re-added from the live backend catalog");
  assert.equal(available[1].providerName, "DeepSeek");
  assert.equal(available[1].hasKey, true);
});

test("desktop-managed shortcut and OAuth providers reject stale live catalog models", () => {
  const current: PickerModel = {
    providerId: "sampleVendor",
    providerName: "sampleVendor",
    kind: "unknown",
    modelId: "qwen3.8-max",
    label: "qwen3.8-max",
    hasKey: true,
  };
  const officialOAuthModel: PickerModel = {
    providerId: "account:bigmodel-team-coding-plan",
    providerName: "BigModel Team",
    kind: "anthropic",
    modelId: "GLM-5.3",
    label: "GLM-5.3",
    hasKey: true,
  };
  const available: AvailableModel[] = [
    { providerId: "sampleVendor", modelId: "qwen3.8-max", label: "qwen3.8-max" },
    { providerId: "sampleVendor", modelId: "glm-5.2", label: "glm-5.2" },
    { providerId: "sampleVendor", modelId: "removed-from-shortcuts", label: "removed-from-shortcuts" },
    { providerId: "account:bigmodel-team-coding-plan", modelId: "GLM-5.3", label: "GLM-5.3" },
    { providerId: "account:bigmodel-team-coding-plan", modelId: "removed-official-model", label: "removed-official-model" },
    { providerId: "other-provider", modelId: "live-model", label: "live-model" },
  ];
  const merged = mergeAvailablePickerModels(
    [current, officialOAuthModel],
    available,
    new Set(),
    new Set(["sampleVendor", "account:bigmodel-team-coding-plan"])
  );
  assert.deepEqual(merged.map(model => [model.providerId, model.modelId]), [
    ["sampleVendor", "qwen3.8-max"],
    ["account:bigmodel-team-coding-plan", "GLM-5.3"],
    ["other-provider", "live-model"],
  ], "keep configured official OAuth models but reject stale models from both managed catalogs");
});

test("the Start Plan picker prefers the live account provider over its login alias", () => {
  const configured: PickerModel = {
    providerId: "builtin:bigmodel-start-plan",
    providerName: "Start Plan",
    kind: "anthropic",
    modelId: "glm-5.3",
    label: "GLM-5.3",
    hasKey: true,
  };
  const account = { providerId: "account:bigmodel-start-plan", modelId: "GLM-5.3", label: "GLM-5.3" };
  const custom = { ...account, providerId: "custom" };
  assert.equal(mergeAvailablePickerModels([configured], [])[0].providerId, configured.providerId);
  assert.deepEqual(mergeAvailablePickerModels([configured], [configured, account, custom])
    .map(model => [model.providerId, model.modelId]), [
    [account.providerId, account.modelId],
    [custom.providerId, custom.modelId],
  ]);
});

test("Start Plan choices keep entitled models omitted by the session and hide stale personal options", async () => {
  const f = fixture();
  const providerId = "account:bigmodel-start-plan";
  const personal = { providerId: "account:bigmodel-individual-coding-plan", modelId: "GLM-5.3", label: "GLM-5.3" };
  const custom = { ...personal, providerId: "custom" };
  Object.assign(f.state, {
    runtime: { providerId: "builtin:bigmodel-start-plan", providerName: "Start Plan", kind: "anthropic",
      models: { "GLM-5.3": {}, "GLM-5.3-Flash": {} } },
    picker: [{ ...personal, providerName: "Personal", kind: "anthropic", hasKey: true }],
    livePicker: { client: f.state.client, sessionId: "A", models: [
      personal, custom, { ...personal, providerId, modelId: "glm-5.3-flash" },
      { ...personal, providerId: "builtin:bigmodel-start-plan" },
      { ...personal, providerId, modelId: "UNVERIFIED" },
    ] },
  });
  assert.deepEqual(f.state.modelChoices().map(model => [model.providerId, model.modelId]), [
    [providerId, "GLM-5.3"], [providerId, "glm-5.3-flash"], ["custom", "GLM-5.3"],
  ]);

  const switched: string[] = [];
  f.state.pushModels = async () => {};
  f.state.resolveSessionModelRuntime = async model => { switched.push(model.modelId); return false; };
  Object.assign(f.state.client, { isGenerating: () => false });
  await f.selectModelFromView({ providerId, modelId: "GLM-5.3" });
  await f.selectModelFromView({ providerId, modelId: "glm-5.3-flash" });
  await f.selectModelFromView({ providerId, modelId: "UNVERIFIED" });
  assert.deepEqual(switched, ["GLM-5.3", "glm-5.3-flash"]);

  Object.assign(f.state, { livePicker: null });
  assert.deepEqual(f.state.modelChoices().map(model => [model.providerId, model.modelId]), [
    ["builtin:bigmodel-start-plan", "GLM-5.3"], ["builtin:bigmodel-start-plan", "GLM-5.3-Flash"],
  ], "the plan list covers a catalog that has not loaded yet");
  f.dispose();
});

test("plan recovery keeps the API-key model choices when desktop and backend catalogs still list GLM", async t => {
  const f = fixture();
  t.after(f.dispose);
  const personal: PickerModel = { providerId: "account:bigmodel-individual-coding-plan", providerName: "Personal",
    modelId: "GLM-5.3", label: "GLM-5.3", kind: "anthropic", hasKey: true };
  const deepseek: PickerModel = { providerId: "deepseek", providerName: "DeepSeek", modelId: "deepseek-v4-pro",
    label: "deepseek-v4-pro", kind: "openai-compatible", hasKey: true, access: "api-key" };
  const another: PickerModel = { ...deepseek, providerId: "another", providerName: "Another", modelId: "another-model" };
  const state = f.state as typeof f.state & {
    showLoginSetup: (result: import("./desktop").ResolveResult) => void;
    setResolvedRuntime: (runtime: ResolvedRuntime) => void;
    startZCode: (options: unknown) => Promise<void>;
  };
  const runtime = { providerId: deepseek.providerId, providerName: deepseek.providerName, modelId: deepseek.modelId,
    models: { [deepseek.modelId]: {} }, kind: deepseek.kind, apiKey: "TEST-DEEPSEEK",
    baseURL: "https://example.test", source: "vscode-override" as const };
  const rows = [personal, deepseek, another];
  state.picker = rows;
  state.showLoginSetup({ ok: false, accountPlanUnavailable: true, planUnavailable: true, picker: rows });
  assert.deepEqual(f.posted.find(msg => msg.type === "setup")?.picker, [deepseek, another]);

  let startupOptions: unknown;
  state.startZCode = async options => { startupOptions = options; state.setResolvedRuntime(runtime); };
  await state.onWebviewMessage({ type: "selectModel", providerId: deepseek.providerId, modelId: deepseek.modelId, restart: true });
  assert.deepEqual(startupOptions, { force: true, createNew: true, strictPreferredProvider: true,
    preferredProviderId: deepseek.providerId, preferredModelId: deepseek.modelId });

  // A metadata refresh rebuilds the local list even when the new backend still
  // advertises an account model. Neither source should restore it.
  state.picker = rows;
  Object.assign(state, { livePicker: { client: state.client, sessionId: "A", models: [
    { ...personal, providerId: "builtin:bigmodel-coding-plan" }, deepseek,
  ] } });
  assert.deepEqual(state.modelChoices().map(model => model.providerId), ["deepseek", "another"]);
  state.setResolvedRuntime({ ...runtime, providerId: personal.providerId, modelId: personal.modelId, source: "desktop-personal-oauth" });
  assert.ok(state.modelChoices().some(model => model.providerId === personal.providerId));
});

function startPlanFixture() {
  const f = fixture();
  const providerId = "account:bigmodel-start-plan";
  Object.assign(f.state, {
    runtime: { providerId, providerName: "Start Plan", kind: "anthropic", modelId: "GLM-5.3", models: { "GLM-5.3": {}, "GLM-5.3-Flash": {} } },
    startPlanModelProvider: providerId,
    picker: [],
  });
  const flash: AvailableModel = { providerId, modelId: "GLM-5.3-Flash", label: "GLM-5.3-Flash" };
  return { f, providerId, flash, ids: () => f.state.modelChoices().map(model => model.modelId) };
}

test("the model menu keeps both Start Plan options when new chats return only their current model", async t => {
  const { f, flash } = startPlanFixture();
  t.after(f.dispose);
  const glm = { ...flash, modelId: "GLM-5.3", label: "GLM-5.3" };
  const expected = [glm.modelId, flash.modelId];
  for (const model of [flash, glm]) {
    const current = { providerId: model.providerId, modelId: model.modelId };
    f.state.client.currentSessionId = `new-${current.modelId}`;
    f.state.switchTicket++;
    f.state.client.readAvailableModels = async () => ({ current, available: [model], known: true });
    await f.state.pushModels();
    const menu = f.posted.filter(message => message.type === "models").at(-1);
    assert.deepEqual((menu?.available as PickerModel[]).map(model => model.modelId), expected);
    assert.deepEqual(menu?.current, current);
  }
});

test("sending applies a queued Start Plan selection after the catalog changes its alias", async t => {
  const { f, providerId, flash } = startPlanFixture();
  t.after(f.dispose);
  const builtin = "builtin:bigmodel-start-plan";
  Object.assign(f.state, {
    runtime: { providerId: builtin, providerName: "Start Plan", kind: "anthropic", modelId: "GLM-5.3",
      models: { "GLM-5.3": {}, "GLM-5.3-Flash": {} } },
    startPlanModelProvider: undefined,
  });
  Object.assign(f.state.client, { isGenerating: () => true });
  f.state.resolveSessionModelRuntime = async () => null;
  const calls: unknown[][] = [];
  f.state.client.setModel = async (...args) => { calls.push(args); };
  await f.selectModelFromView({ providerId: builtin, modelId: "GLM-5.3" });
  assert.equal(f.state.pendingModel?.providerId, builtin);
  f.state.client.readAvailableModels = async () => ({ known: true, available: [flash] });
  Object.assign(f.state, { livePicker: null });
  Object.assign(f.state.client, {
    sendMessage: async () => { calls.push(["send"]); },
  });
  Object.assign(f.state.client, { isGenerating: () => false });
  await f.state.onWebviewMessage({ type: "send", sessionId: "A", text: "test message" });
  assert.deepEqual(calls, [[providerId, "GLM-5.3"], ["send"]]);
  assert.equal(f.state.pendingModel, null);
});

test("the picker highlights the account entry when the active Start Plan model uses a builtin alias", async t => {
  const { f, flash } = startPlanFixture();
  t.after(f.dispose);
  f.state.client.readAvailableModels = async () => ({
    known: true,
    current: { providerId: "builtin:bigmodel-start-plan", modelId: "GLM-5.3" },
    available: [flash],
  });
  await f.state.pushModels(true);
  assert.equal(f.state.currentModel?.providerId, "builtin:bigmodel-start-plan");
  const menu = f.posted.filter(message => message.type === "models").at(-1);
  const current = menu?.current as { providerId: string; modelId: string };
  assert.ok((menu?.available as PickerModel[]).some(model =>
    model.providerId === current.providerId && model.modelId === current.modelId));
});

test("account selection survives a later snapshot listing only the builtin alias", async t => {
  const { f, providerId, flash } = startPlanFixture();
  t.after(f.dispose);
  const builtin = "builtin:bigmodel-start-plan";
  Object.assign(f.state, {
    startPlanModelProvider: undefined,
    runtime: { providerId: builtin, providerName: "Start Plan", kind: "anthropic", modelId: flash.modelId,
      models: { "GLM-5.3": {}, "GLM-5.3-Flash": {} } },
  });
  let generating = true;
  const calls: string[] = [];
  Object.assign(f.state.client, {
    isGenerating: () => generating,
    readAvailableModels: async () => ({ known: true, available: [flash] }),
    setModel: async (id: string) => { calls.push(id); },
    sendMessage: async () => { calls.push("send"); },
  });
  f.state.resolveSessionModelRuntime = async () => null;
  await f.selectModelFromView({ providerId, modelId: "GLM-5.3" });
  assert.equal(f.state.pendingModel?.providerId, providerId);
  f.state.client.readAvailableModels = async () => ({ known: true, available: [{ ...flash, providerId: builtin }] });
  await f.state.pushModels(true);
  const menu = f.posted.filter(message => message.type === "models").at(-1)!;
  const current = menu.current as { providerId: string; modelId: string };
  const highlighted = (menu.available as PickerModel[]).some(model =>
    model.providerId === current.providerId && model.modelId === current.modelId);
  generating = false;
  await f.state.onWebviewMessage({ type: "send", sessionId: "A", text: "test" });
  assert.deepEqual({ highlighted, calls }, { highlighted: true, calls: [providerId, "send"] });
});

test("new account catalog arriving during credential lookup does not invalidate queued builtin selection", async t => {
  const { f, flash } = startPlanFixture();
  t.after(f.dispose);
  const builtin = "builtin:bigmodel-start-plan";
  Object.assign(f.state, {
    startPlanModelProvider: undefined,
    runtime: { providerId: builtin, providerName: "Start Plan", kind: "anthropic", modelId: flash.modelId,
      models: { "GLM-5.3": {}, "GLM-5.3-Flash": {} } },
  });
  let generating = true;
  const calls: string[] = [];
  Object.assign(f.state.client, {
    isGenerating: () => generating,
    readAvailableModels: async () => ({ known: true, available: [{ ...flash, providerId: builtin }] }),
    setModel: async (id: string) => { calls.push(id); },
    sendMessage: async () => { calls.push("send"); },
  });
  const resolving = deferred();
  const release = deferred();
  const authLookups: string[] = [];
  f.state.resolveSessionModelRuntime = async model => {
    authLookups.push(model.providerId);
    resolving.resolve();
    await release.promise;
    return null;
  };
  await f.selectModelFromView({ providerId: builtin, modelId: "GLM-5.3" });
  generating = false;
  const send = f.state.onWebviewMessage({ type: "send", sessionId: "A", text: "test" });
  await resolving.promise;
  f.state.client.readAvailableModels = async () => ({ known: true, available: [flash] });
  await f.state.pushModels(true);
  release.resolve();
  await send;
  assert.deepEqual(calls, [flash.providerId, "send"]);
  assert.deepEqual(authLookups, [builtin]);
});

test("an unreadable session catalog neither hides Start Plan models nor replaces the last valid one", async () => {
  const { f, providerId, flash, ids } = startPlanFixture();
  f.state.client.hasFreshSessionModel = () => true;
  f.state.currentModel = { providerId, modelId: "GLM-5.3" };
  let reads = 0;
  let reply: { available: AvailableModel[]; known: boolean } = { available: [], known: false };
  f.state.client.readAvailableModels = async () => { reads++; return reply; };
  await f.state.pushModels();
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"], "an unknown catalog falls back to the plan list");
  await f.state.pushModels();
  assert.equal(reads, 2, "an unknown catalog is read again even while the current model is fresh");
  reply = { available: [flash], known: true };
  await f.state.pushModels();
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"]);
  reply = { available: [], known: false };
  await f.state.pushModels(true);
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"], "a failed refresh keeps the plan choices");
  f.dispose();
});

test("desktop refreshes and failed reads make the cached session catalog read again before switching", async () => {
  const { f, providerId, flash, ids } = startPlanFixture();
  const glm: AvailableModel = { ...flash, modelId: "GLM-5.3", label: "GLM-5.3" };
  const state = f.state as unknown as { refreshDesktopModels: () => Promise<void> };
  f.state.client.hasFreshSessionModel = () => true;
  f.state.currentModel = { providerId, modelId: "GLM-5.3-Flash" };
  let reads = 0;
  let reply: { available: AvailableModel[]; known: boolean } = { available: [flash], known: true };
  f.state.client.readAvailableModels = async () => { reads++; return reply; };
  await f.state.pushModels();
  await f.state.pushModels();
  assert.equal(reads, 1, "a fresh catalog is reused");

  reply = { available: [flash, glm], known: true };
  await state.refreshDesktopModels();
  assert.equal(reads, 2, "a desktop change reads the backend catalog again");
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"]);

  reply = { available: [], known: false };
  await f.state.pushModels(true);
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"], "a failed read keeps the last valid list on screen");
  reply = { available: [flash], known: true };
  const switched: string[] = [];
  f.state.resolveSessionModelRuntime = async model => { switched.push(model.modelId); return false; };
  Object.assign(f.state.client, { isGenerating: () => false });
  await f.selectModelFromView({ providerId, modelId: "GLM-5.3" });
  assert.deepEqual(switched, ["GLM-5.3"], "an omitted model still reaches runtime resolution");
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"]);
  f.switchToB();
  reply = { available: [glm], known: true };
  await f.state.pushModels();
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"], "switching to a session with the other model keeps both choices");
  f.dispose();
});

test("only a Start Plan switch re-reads a missing or outdated session catalog first", async () => {
  const { f, providerId, flash } = startPlanFixture();
  const state = f.state as unknown as { livePicker: { stale?: boolean } | null; refreshDesktopModels: () => Promise<void> };
  state.refreshDesktopModels = async () => {};
  f.state.client.hasFreshSessionModel = () => true;
  f.state.currentModel = { providerId, modelId: "GLM-5.3-Flash" };
  let reads = 0;
  f.state.client.readAvailableModels = async () => { reads++; return { available: [flash], known: true }; };
  const switched: Array<[string, number]> = [];
  f.state.resolveSessionModelRuntime = async model => { switched.push([model.modelId, reads]); return false; };
  Object.assign(f.state.client, { isGenerating: () => false });

  await f.selectModelFromView({ providerId, modelId: "GLM-5.3" });
  assert.deepEqual(switched, [["GLM-5.3", 1]], "a catalog that never loaded is read before judging the switch");
  assert.equal(reads, 1);
  state.livePicker!.stale = true;
  await f.selectModelFromView({ providerId, modelId: "GLM-5.3-Flash" });
  assert.deepEqual(switched.at(-1), ["GLM-5.3-Flash", 2], "an outdated catalog is read again before judging the switch");

  state.livePicker!.stale = true;
  await f.selectModelFromView({ providerId: "custom", modelId: "custom-model" });
  assert.deepEqual(switched.at(-1), ["custom-model", 2], "another provider's switch does not wait for the session catalog");
  f.dispose();
});

test("an unreadable catalog leaves Start Plan switches to the backend, whose registry rejection is handled", async t => {
  const { f, providerId, flash } = startPlanFixture();
  const warnings: string[] = [];
  const errors: string[] = [];
  t.mock.method(testWindow, "showWarningMessage", async (message: string) => { warnings.push(message); return undefined; });
  t.mock.method(testWindow, "showErrorMessage", async (message: string) => { errors.push(message); return undefined; });
  const state = f.state as unknown as {
    livePicker: { client: unknown; sessionId: string; models: AvailableModel[]; stale?: boolean } | null;
    pendingModel: { sessionId: string; providerId: string; modelId: string } | null;
    applyPendingModel: (client: unknown) => Promise<boolean>;
  };
  const confirmed = { providerId, modelId: "GLM-5.3-Flash" };
  state.livePicker = { client: f.state.client, sessionId: "A", models: [flash], stale: true };
  Object.assign(f.state, { providerInventoryAuthoritative: true });
  f.state.currentModel = confirmed;
  f.state.client.readAvailableModels = async () => ({ available: [], known: false });
  f.state.resolveSessionModelRuntime = async () => null;
  const attempted: unknown[][] = [];
  let failure: Error = Object.assign(new Error('provider "account:bigmodel-start-plan" is not in the workspace model registry'),
    { reasonCode: "provider.notInRegistry" });
  Object.assign(f.state.client, {
    isGenerating: () => false,
    confirmedModel: () => confirmed,
    setModel: async (...args: unknown[]) => { attempted.push(args); throw failure; },
  });

  await f.selectModelFromView({ providerId, modelId: "GLM-5.3" });
  assert.deepEqual(attempted, [[providerId, "GLM-5.3"]], "an outdated list cannot prove the model is gone");
  assert.deepEqual(f.state.currentModel, confirmed);
  assert.match(warnings.at(-1) ?? "", /该模型已不可用|no longer available/);
  assert.deepEqual(errors, [], "a registry rejection is explained, not shown as a raw failure");
  assert.equal(state.livePicker?.stale, true);

  state.pendingModel = { sessionId: "A", providerId, modelId: "GLM-5.3" };
  f.state.currentModel = { providerId, modelId: "GLM-5.3" };
  assert.equal(await state.applyPendingModel(f.state.client), false);
  assert.equal(state.pendingModel, null, "a rejected queued choice is not retried on every send");
  assert.deepEqual(f.state.currentModel, confirmed);

  failure = new Error("ECONNRESET");
  state.pendingModel = { sessionId: "A", providerId, modelId: "GLM-5.3" };
  await assert.rejects(state.applyPendingModel(f.state.client), /ECONNRESET/);
  assert.equal(state.pendingModel?.modelId, "GLM-5.3", "a transport failure keeps the queued choice for a retry");

  f.state.disabledModelKeys.add(`${providerId}\0GLM-5.3`);
  attempted.length = 0;
  await f.selectModelFromView({ providerId, modelId: "GLM-5.3" });
  assert.equal(await state.applyPendingModel(f.state.client), false);
  assert.equal(state.pendingModel, null);
  assert.deepEqual(attempted, [], "an explicit disable still blocks direct and queued switches");
  f.dispose();
});

test("an earlier catalog read cannot overwrite a later result", async () => {
  const { f, flash, ids } = startPlanFixture();
  const glm: AvailableModel = { ...flash, modelId: "GLM-5.3", label: "GLM-5.3" };
  const replies: Array<(value: { available: AvailableModel[]; known: boolean }) => void> = [];
  f.state.client.readAvailableModels = () => new Promise(resolve => { replies.push(resolve); });
  const older = f.state.pushModels(true);
  const newer = f.state.pushModels(true);
  replies[1]({ available: [flash, glm], known: true });
  await newer;
  replies[0]({ available: [flash], known: true });
  await older;
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"], "the later catalog wins");

  const state = f.state as unknown as { livePicker: { stale?: boolean } | null };
  const olderSuccess = f.state.pushModels(true);
  const newerFailure = f.state.pushModels(true);
  replies[3]({ available: [], known: false });
  await newerFailure;
  replies[2]({ available: [flash], known: true });
  await olderSuccess;
  assert.equal(state.livePicker?.stale, true, "an earlier success cannot clear a later failure");
  assert.deepEqual(ids(), ["GLM-5.3", "GLM-5.3-Flash"]);
  f.dispose();
});

test("a queued Start Plan switch allows entitled models omitted by the session", async () => {
  const { f, providerId, flash } = startPlanFixture();
  const state = f.state as unknown as {
    livePicker: unknown; pendingModel: { sessionId: string; providerId: string; modelId: string } | null;
    applyPendingModel: (client: unknown) => Promise<boolean>; context: { workspaceState: { update?: unknown } };
  };
  state.livePicker = { client: f.state.client, sessionId: "A", models: [flash] };
  state.context.workspaceState.update = async () => {};
  const applied: unknown[][] = [];
  f.state.client.setModel = async (...args: unknown[]) => { applied.push(args); };
  f.state.pushModels = async () => {};
  f.state.resolveSessionModelRuntime = async () => null;
  state.pendingModel = { sessionId: "A", providerId, modelId: "GLM-5.3" };
  assert.equal(await state.applyPendingModel(f.state.client), true);
  assert.equal(state.pendingModel, null);
  state.pendingModel = { sessionId: "A", providerId, modelId: "GLM-5.3-Flash" };
  assert.equal(await state.applyPendingModel(f.state.client), true);
  assert.deepEqual(applied, [[providerId, "GLM-5.3"], [providerId, "GLM-5.3-Flash"]]);
  f.dispose();
});

test("authoritative desktop provider inventory rejects deleted providers from the live catalog", () => {
  const current: PickerModel = {
    providerId: "active-provider",
    providerName: "Active provider",
    kind: "openai-compatible",
    modelId: "active-model",
    label: "active-model",
    hasKey: true,
  };
  const account: PickerModel = {
    providerId: "account:bigmodel-team-coding-plan",
    providerName: "BigModel Team",
    kind: "anthropic",
    modelId: "GLM-5.3",
    label: "GLM-5.3",
    hasKey: true,
  };
  const merged = mergeAvailablePickerModels(
    [current, account],
    [
      { providerId: "active-provider", modelId: "active-model", label: "active-model" },
      { providerId: "deleted-sample-provider", modelId: "sample-model", label: "sample-model" },
      { providerId: "newly-cached-provider", modelId: "stale-model", label: "stale-model" },
      { providerId: "account:bigmodel-team-coding-plan", modelId: "GLM-5.3", label: "GLM-5.3" },
    ],
    new Set(),
    new Set(["active-provider"]),
    true
  );
  assert.deepEqual(merged.map(model => [model.providerId, model.modelId]), [
    ["active-provider", "active-model"],
    ["account:bigmodel-team-coding-plan", "GLM-5.3"],
  ]);
});

test("model changes before the first question stay silent even if history echoes before send admission", async () => {
  const f = fixture();
  const state = f.state as typeof f.state & {
    noteSwitchBanner: (from: { providerId: string; modelId: string }, to: { providerId: string; modelId: string }) => void;
  };
  const first = { providerId: "provider", modelId: "first" };
  const second = { providerId: "provider", modelId: "second" };
  state.noteSwitchBanner(first, second);
  const sending = state.onWebviewMessage({ type: "send", sessionId: "A", commandId: "first-send", text: "first question" });
  state.postHistory({ items: [{ id: "first-user", role: "user", text: "first question" }], truncated: false });
  f.response.resolve();
  await sending;
  assert.equal(f.posted.filter(message => message.type === "model_switched").length, 0);
  assert.equal(f.posted.filter(message => message.type === "send_admitted").length, 1);

  state.noteSwitchBanner(second, first);
  await state.onWebviewMessage({ type: "send", sessionId: "A", commandId: "second-send", text: "second question" });
  const marks = f.posted.filter(message => message.type === "model_switched");
  assert.equal(marks.length, 1);
  assert.equal(marks[0].sessionId, "A");
  assert.equal((marks[0].to as { modelId: string }).modelId, "first");
  f.dispose();
});

test("a model-switch notice stays with its session while another conversation sends", async () => {
  const f = fixture();
  const state = f.state as typeof f.state & {
    noteSwitchBanner: (from: { providerId: string; modelId: string }, to: { providerId: string; modelId: string }) => void;
  };
  state.postHistory({ items: [{ id: "A-user", role: "user", text: "earlier A question" }], truncated: false });
  state.noteSwitchBanner({ providerId: "provider", modelId: "A-old" }, { providerId: "provider", modelId: "A-new" });
  f.switchToB();
  state.postHistory({ items: [{ id: "B-user", role: "user", text: "earlier B question" }], truncated: false });
  f.response.resolve();
  await state.onWebviewMessage({ type: "send", sessionId: "B", commandId: "B-send", text: "new B question" });
  assert.equal(f.posted.filter(message => message.type === "model_switched").length, 0,
    "B displayed A's pending model change");

  state.client.currentSessionId = "A";
  state.switchTicket++;
  await state.onWebviewMessage({ type: "send", sessionId: "A", commandId: "A-send", text: "new A question" });
  const marks = f.posted.filter(message => message.type === "model_switched");
  assert.equal(marks.length, 1);
  assert.equal(marks[0].sessionId, "A");
  assert.equal((marks[0].to as { modelId: string }).modelId, "A-new");
  f.dispose();
});

test("model changes in a truncated restored conversation retain their notice when the loaded tail has no question", async () => {
  const f = fixture();
  const state = f.state as typeof f.state & {
    noteSwitchBanner: (from: { providerId: string; modelId: string }, to: { providerId: string; modelId: string }) => void;
  };
  state.readSessionQuestions = () => [{ id: "older-user", text: "an earlier question outside the loaded page" }];
  state.postHistory({ items: [{ id: "tail-answer", role: "assistant", text: "last part of a long reply" }], truncated: true });
  state.noteSwitchBanner({ providerId: "provider", modelId: "old" }, { providerId: "provider", modelId: "new" });
  f.response.resolve();
  await state.onWebviewMessage({ type: "send", sessionId: "A", commandId: "restored-send", text: "follow-up question" });
  const marks = f.posted.filter(message => message.type === "model_switched");
  assert.equal(marks.length, 1);
  assert.equal(marks[0].sessionId, "A");
  assert.equal((marks[0].from as { modelId: string }).modelId, "old");
  assert.equal((marks[0].to as { modelId: string }).modelId, "new");
  f.dispose();
});

test("panel visibility pauses background SQLite polling and immediately catches up when shown", () => {
  const f = fixture();
  f.state.startRunningPoll();
  assert.equal(f.backgroundPolls(), 1, "visible panel did not perform initial status catch-up");
  assert.ok(f.pollState.runningPoll, "visible panel did not start the poll timer");
  f.setVisible(false);
  assert.equal(f.pollState.runningPoll, undefined, "hidden panel kept the background poll timer");
  assert.equal(f.backgroundPolls(), 1, "hidden panel performed an unnecessary poll");
  f.setVisible(true);
  assert.ok(f.pollState.runningPoll, "visible panel did not resume the poll timer");
  assert.equal(f.backgroundPolls(), 2, "showing the panel did not immediately refresh background status");
  assert.deepEqual(f.visibility, [true, false, true]);
  f.setVisible(false);
  f.dispose();
});

test("a disposed webview view is dropped and its listeners are released", () => {
  const f = fixture();
  const viewState = f.provider as unknown as { view?: unknown };
  f.state.startRunningPoll();
  assert.ok(f.pollState.runningPoll);
  f.disposeView();
  assert.equal(viewState.view, undefined, "disposed view was kept");
  assert.equal(f.pollState.runningPoll, undefined, "disposed view kept the background poll timer");
  assert.deepEqual([...f.releasedListeners].sort(), ["dispose", "message", "visibility"]);
  assert.equal(f.visibility.at(-1), false);
  f.setVisible(true);
  assert.equal(f.pollState.runningPoll, undefined, "a stale visibility event revived the poll");
  f.dispose();
});

test("resolving a new view releases the previous view's listeners first", () => {
  const f = fixture();
  f.provider.resolveWebviewView(f.view as unknown as vscode.WebviewView);
  assert.deepEqual([...f.releasedListeners].sort(), ["dispose", "message", "visibility"]);
  f.dispose();
});

test("every page load receives the session state, even without a new resolveWebviewView", async () => {
  const f = fixture();
  const slashCommands = [{ name: "goal", description: "Set the session goal", inputHint: "/goal [objective]" }];
  let historyReads = 0;
  const refreshed: string[] = [];
  Object.assign(f.state.client, {
    currentSlashCommands: slashCommands, historyDelivered: () => true,
    loadHistory: async () => { historyReads++; return { items: [], truncated: false }; },
    endViewChange: () => {}, emitSessionControls: async () => {},
    refreshSkillCatalog: () => refreshed.push("skills"), refreshSubagentCatalog: () => refreshed.push("agents"),
  });
  Object.assign(f.provider, { refreshSessions: async () => {} });
  await f.state.onWebviewMessage({ type: "ready" });
  assert.equal(historyReads, 1);
  // Reload Webviews / renderer recovery: the same view posts "ready" again from a blank page.
  await f.state.onWebviewMessage({ type: "ready" });
  assert.equal(historyReads, 2, "a reloaded page stayed blank");
  assert.deepEqual(f.posted.filter(message => message.type === "session_ready").map(message => message.slashCommands), [slashCommands, slashCommands]);
  assert.deepEqual(refreshed, ["skills", "agents", "skills", "agents"]);
  f.dispose();
});

test("reloading during a session switch restores its loading state", async () => {
  const f = fixture();
  const reset = { type: "view_reset", targetSessionId: "B", viewGen: 2 };
  Object.assign(f.provider, { currentViewReset: reset, switchTicket: 2 });
  Object.assign(f.state.client, { viewChanging: true, currentSessionId: "B" });
  f.state.pushSessionState = async () => { assert.fail("partial session was treated as ready"); };
  await f.state.onWebviewMessage({ type: "ready" });
  const transitions = f.posted.filter(message => message.type === "view_reset" || message.type === "session_ready");
  assert.deepEqual(transitions, [reset]);
});

test("a reloaded panel replays a failed handoff until the next session change", async () => {
  const f = fixture();
  const reset = { type: "view_reset", targetSessionId: "B", viewGen: 2 };
  const failure = { type: "session_error", failedSwitchTo: "B", message: "resume unavailable", viewGen: 2 };
  Object.assign(f.provider, { currentViewReset: reset, failedViewChange: failure, switchTicket: 2 });
  Object.assign(f.state.client, { viewChanging: false, currentSessionId: "B", sessionAttached: false });
  f.state.pushSessionState = async () => { assert.fail("failed switch was advertised as ready"); };
  await f.state.onWebviewMessage({ type: "ready" });
  const transitions = () => f.posted.filter(message => ["view_reset", "session_error", "session_ready"].includes(message.type));
  assert.deepEqual(transitions(), [reset, failure]);
  f.posted.length = 0;
  const retry = { ...reset, viewGen: 3 };
  Object.assign(f.provider, { currentViewReset: retry, switchTicket: 3 });
  Object.assign(f.state.client, { viewChanging: true });
  await f.state.onWebviewMessage({ type: "ready" });
  assert.deepEqual(transitions(), [retry]);
});

test("webview session actions acknowledge only after their operation settles", async () => {
  const f = fixture();
  const state = f.state as typeof f.state & {
    archiveSession: (id: string, archived: boolean) => Promise<void>;
    deleteSession: (id: string) => Promise<void>;
  };
  const gate = deferred();
  state.archiveSession = async (id, archived) => {
    assert.deepEqual([id, archived], ["A", true]);
    await gate.promise;
  };
  const archiving = f.state.onWebviewMessage({ type: "archiveSession", sessionId: "A", actionRequestId: "archive-1" });
  assert.deepEqual(f.posted, [], "archive acknowledged before its operation completed");
  gate.resolve();
  await archiving;
  assert.deepEqual(f.posted, [{ type: "session_action_complete", sessionId: "A", actionRequestId: "archive-1" }]);

  f.posted.length = 0;
  state.deleteSession = async () => { throw new Error("delete failed"); };
  await assert.rejects(f.state.onWebviewMessage({ type: "deleteSession", sessionId: "A", actionRequestId: "delete-2" }), /delete failed/);
  assert.deepEqual(f.posted, [{ type: "session_action_complete", sessionId: "A", actionRequestId: "delete-2" }], "failed operation left the UI pending");
  f.dispose();
});

test("history posts carry a reply's speed once, and a snapshot carries every speed again", t => {
  const f = fixture();
  t.after(f.dispose);
  // Point the provider at a throwaway database holding one reply made of two requests.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-turn-speed-post-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, "db.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, assistant_message_id TEXT, parent_user_message_id TEXT,
    query_source TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER, output_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0, tool_call_count INTEGER NOT NULL DEFAULT 0)`);
  db.exec(`INSERT INTO model_usage (id,session_id,turn_id,query_source,status,started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,output_tokens) VALUES
    ('r1','A','turn_1','main_turn','completed',0,100,2100,2100,100,200),
    ('r2','A','turn_1','main_turn','completed',3000,3100,5100,2100,100,200)`);
  db.close();
  (f.provider as unknown as { turnSpeeds: TurnSpeedReader }).turnSpeeds = new TurnSpeedReader(dbPath);

  const page = { items: [{ id: "q1", role: "user", text: "FIRST", turnId: "turn_1" }], truncated: false };
  type HistoryPost = { turnSpeeds?: Record<string, unknown> };
  const lastHistory = () => f.posted.filter(message => message.type === "history").at(-1) as HistoryPost | undefined;
  f.state.postHistory(page, 1);
  assert.deepEqual(Object.keys(lastHistory()?.turnSpeeds ?? {}), ["turn_1"], "the first post did not carry the reply's speed");
  f.state.postHistory(page, 1, "transcript-sync");
  assert.equal("turnSpeeds" in (lastHistory() ?? {}), false, "an incremental sync resent a reply that never changes");
  f.state.postHistory(page, 1, "snapshot");
  assert.deepEqual(Object.keys(lastHistory()?.turnSpeeds ?? {}), ["turn_1"], "a snapshot must repaint every speed");
  f.switchToB();
  f.state.postHistory(page, 2);
  assert.equal("turnSpeeds" in (lastHistory() ?? {}), false, "another session's history carried the old speeds");
});

test("running turns are not cached prematurely and turn_completed retries pick up late rows", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  t.after(f.dispose);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-turn-speed-live-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, "db.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, assistant_message_id TEXT, parent_user_message_id TEXT,
    query_source TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER, output_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0, tool_call_count INTEGER NOT NULL DEFAULT 0)`);
  db.exec(`INSERT INTO model_usage (id,session_id,turn_id,query_source,status,started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,output_tokens) VALUES
    ('r1','A','turn_live','main_turn','completed',0,100,1100,1100,100,200)`);
  db.close();
  (f.provider as unknown as { turnSpeeds: TurnSpeedReader }).turnSpeeds = new TurnSpeedReader(dbPath);

  // Mid-turn transcript sync must skip running turns so partial stats never poison the cache.
  f.state.postHistory({
    items: [
      { id: "q1", role: "user", text: "WORK", turnId: "turn_live" },
      { id: "a1", role: "assistant", text: "working...", turnId: "turn_live", running: true },
    ],
    truncated: false,
  }, 1, "transcript-sync");
  const midHistory = f.posted.filter(m => m.type === "history").at(-1) as { turnSpeeds?: Record<string, unknown> };
  assert.equal("turnSpeeds" in midHistory, false, "running turn speed should not be cached or sent mid-turn");

  // Trigger turn_completed while the final request row has not yet landed.
  const provider = f.provider as unknown as {
    scheduleTurnSpeedLookup: (sessionId: string, turnId: string) => void;
  };
  provider.scheduleTurnSpeedLookup("A", "turn_live");
  const speedPosts = () => f.posted.filter(m => m.type === "turn_speeds") as unknown as Array<{ speeds: Record<string, { outputTokens: number; requests: number }> }>;
  assert.equal(speedPosts().length, 1);
  assert.equal(speedPosts()[0].speeds.turn_live.outputTokens, 200);

  // Final request lands before the 500ms confirmation check.
  const db2 = new DatabaseSync(dbPath);
  db2.exec(`INSERT INTO model_usage (id,session_id,turn_id,query_source,status,started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,output_tokens) VALUES
    ('r2','A','turn_live','main_turn','completed',2000,2100,3100,1100,100,400)`);
  db2.close();
  t.mock.timers.tick(500);
  assert.equal(speedPosts().length, 2, "confirmation check must publish late-flushed request");
  assert.equal(speedPosts()[1].speeds.turn_live.outputTokens, 600);
  assert.equal(speedPosts()[1].speeds.turn_live.requests, 2);

  // When nothing else changes at 1500ms, no redundant post is emitted.
  t.mock.timers.tick(1500);
  assert.equal(speedPosts().length, 2, "unchanged confirmation check should not repost");
});

test("incremental transcript-sync delivers updated merged turn speeds and continuation roots after background continuation", t => {
  const f = fixture();
  t.after(f.dispose);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-turn-speed-bg-sync-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, "db.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, assistant_message_id TEXT, parent_user_message_id TEXT,
    query_source TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER, output_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0, tool_call_count INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data TEXT NOT NULL);`);
  db.exec(`INSERT INTO message (id, session_id, data) VALUES
    ('msg_q', 'A', '${JSON.stringify({ role: "user", anchor: { origin: "realUser", turnId: "turn_root" } })}');
    INSERT INTO model_usage (id,session_id,turn_id,parent_user_message_id,query_source,status,started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,output_tokens) VALUES
    ('r1','A','turn_root','msg_q','main_turn','completed',0,100,6600,6600,100,853)`);
  db.close();
  (f.provider as unknown as { turnSpeeds: TurnSpeedReader }).turnSpeeds = new TurnSpeedReader(dbPath);

  type HistoryPost = { turnSpeeds?: Record<string, { outputTokens: number }>; turnSpeedRoots?: Record<string, string> };
  const lastHistory = () => f.posted.filter(m => m.type === "history").at(-1) as HistoryPost | undefined;

  // Initial turn completes and caches/sends turn_root & msg_q speeds.
  f.state.postHistory({
    items: [
      { id: "msg_q", role: "user", text: "PARSE", turnId: "msg_q" },
      { id: "a1", role: "assistant", text: "Parsing...", turnId: "msg_q" },
    ],
    truncated: false,
  }, 1, "transcript-sync");
  assert.equal(lastHistory()?.turnSpeeds?.turn_root?.outputTokens, 853);
  assert.equal(lastHistory()?.turnSpeedRoots?.msg_q, "turn_root");

  // Background continuation commits its message + model_usage rows and finishes.
  const db2 = new DatabaseSync(dbPath);
  db2.exec(`INSERT INTO message (id, session_id, data) VALUES
    ('msg_bg', 'A', '${JSON.stringify({ role: "user", anchor: { origin: "backgroundResult", turnId: "turn_root" } })}');
    INSERT INTO model_usage (id,session_id,turn_id,parent_user_message_id,query_source,status,started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,output_tokens) VALUES
    ('r2','A','turn_cont','msg_bg','main_turn','completed',7000,7100,11230,4230,100,532)`);
  db2.close();

  f.state.postHistory({
    items: [
      { id: "msg_q", role: "user", text: "PARSE", turnId: "msg_q" },
      { id: "a1", role: "assistant", text: "Parsing...", turnId: "msg_q" },
      { id: "hdr_bg", role: "assistant", text: "", turnId: "msg_bg", backgroundTurnStart: true },
      { id: "a2", role: "assistant", text: "Full summary.", turnId: "msg_bg" },
    ],
    truncated: false,
  }, 1, "transcript-sync");
  const contHistory = lastHistory();
  assert.equal(contHistory?.turnSpeeds?.turn_root?.outputTokens, 1385, "incremental sync must push updated merged speed");
  assert.equal(contHistory?.turnSpeedRoots?.msg_bg, "turn_root", "incremental sync must push continuation message root alias");
  assert.equal(contHistory?.turnSpeedRoots?.turn_cont, "turn_root", "incremental sync must push continuation turn root alias");

  // A subsequent unchanged transcript-sync sends neither speeds nor roots again.
  f.state.postHistory({
    items: [
      { id: "msg_q", role: "user", text: "PARSE", turnId: "msg_q" },
      { id: "a1", role: "assistant", text: "Parsing...", turnId: "msg_q" },
      { id: "hdr_bg", role: "assistant", text: "", turnId: "msg_bg", backgroundTurnStart: true },
      { id: "a2", role: "assistant", text: "Full summary.", turnId: "msg_bg" },
    ],
    truncated: false,
  }, 1, "transcript-sync");
  const repeat = lastHistory();
  assert.equal("turnSpeeds" in (repeat ?? {}), false);
  assert.equal("turnSpeedRoots" in (repeat ?? {}), false);
});

test("loadOlder includes turnSpeeds and setShowTurnSpeed rolls back on save error", async t => {
  const f = fixture();
  t.after(f.dispose);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-turn-speed-older-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, "db.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE model_usage (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT, assistant_message_id TEXT, parent_user_message_id TEXT,
    query_source TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, first_token_at INTEGER, completed_at INTEGER,
    duration_ms INTEGER, time_to_first_token_ms INTEGER, output_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0, tool_call_count INTEGER NOT NULL DEFAULT 0)`);
  db.exec(`INSERT INTO model_usage (id,session_id,turn_id,query_source,status,started_at,first_token_at,completed_at,duration_ms,time_to_first_token_ms,output_tokens) VALUES
    ('r_old','A','turn_old','main_turn','completed',0,100,1100,1100,100,300)`);
  db.close();
  (f.provider as unknown as { turnSpeeds: TurnSpeedReader }).turnSpeeds = new TurnSpeedReader(dbPath);
  (f.state.client as unknown as { olderMessages: () => Promise<{ items: unknown[]; more: boolean }> }).olderMessages = async () => ({
    items: [
      { id: "q_old", role: "user", text: "OLD", turnId: "turn_old" },
      { id: "a_old", role: "assistant", text: "OLD_ANS", turnId: "turn_old" },
    ],
    more: false,
  });

  await f.state.onWebviewMessage({ type: "loadOlder", sessionId: "A", viewGen: f.state.switchTicket, oldestId: "q_cur", requestId: "req-1" });
  const olderPost = f.posted.find(m => m.type === "historyOlder") as { turnSpeeds?: Record<string, { outputTokens: number }> } | undefined;
  assert.equal(olderPost?.turnSpeeds?.turn_old?.outputTokens, 300, "historyOlder must carry speeds for older turns");

  // Re-enabling showTurnSpeed after loading older pages must still include older turns.
  f.posted.length = 0;
  f.provider.pushShowTurnSpeed();
  const rePush = f.posted.find(m => m.type === "turn_speeds") as { speeds?: Record<string, { outputTokens: number }> } | undefined;
  assert.equal(rePush?.speeds?.turn_old?.outputTokens, 300, "re-enabling speed should keep older loaded turns");

  // Failed configuration update still pushes back the effective value via finally.
  f.posted.length = 0;
  const origGetConfig = workspace.getConfiguration;
  (workspace as unknown as { getConfiguration: () => unknown }).getConfiguration = () => {
    const cfg = origGetConfig();
    return {
      ...cfg,
      update: async () => { throw new Error("disk read-only"); },
    };
  };
  t.after(() => { (workspace as unknown as { getConfiguration: typeof origGetConfig }).getConfiguration = origGetConfig; });
  await f.state.onWebviewMessage({ type: "setShowTurnSpeed", enabled: false });
  assert.ok(f.posted.some(m => m.type === "show_turn_speed" && m.enabled === true), "failed save did not restore toggle state");
});

test("setShowTurnSpeed falls back to globalState when configuration is not yet registered and migrates later", async t => {
  resetConfigValues();
  t.after(resetConfigValues);
  const store = new Map<string, unknown>();
  const globalState = {
    get: <T>(key: string) => store.get(key) as T | undefined,
    update: async (key: string, value: unknown) => {
      if (value === undefined) store.delete(key);
      else store.set(key, value);
    },
  };
  const provider = new ZCodeViewProvider({
    extensionUri: "file:///unused",
    extensionPath: "/unused",
    subscriptions: [],
    globalState,
    workspaceState: { get: () => undefined, update: async () => {} },
  } as unknown as vscode.ExtensionContext);
  t.after(() => provider.dispose());
  const posted: Array<{ type: string; [key: string]: unknown }> = [];
  const state = provider as unknown as {
    post: (msg: { type: string }) => void;
    onWebviewMessage: (msg: unknown) => Promise<void>;
  };
  state.post = msg => posted.push(msg);

  // Simulate VS Code after "Restart Extensions" where the newly added setting is unregistered.
  const origGetConfig = workspace.getConfiguration;
  (workspace as unknown as { getConfiguration: () => unknown }).getConfiguration = () => {
    const cfg = origGetConfig();
    return {
      ...cfg,
      update: async () => {
        throw new Error("Unable to write to User Settings because zcode.showTurnSpeed is not a registered configuration.");
      },
    };
  };
  t.after(() => { (workspace as unknown as { getConfiguration: typeof origGetConfig }).getConfiguration = origGetConfig; });

  await state.onWebviewMessage({ type: "setShowTurnSpeed", enabled: false });
  assert.equal(store.get("pendingSetting:showTurnSpeed"), false);
  assert.ok(posted.some(m => m.type === "show_turn_speed" && m.enabled === false), "toggle did not turn off via globalState fallback");

  // Once VS Code reloads and registers the setting, pending value migrates to User Settings.
  (workspace as unknown as { getConfiguration: typeof origGetConfig }).getConfiguration = origGetConfig;
  setConfigInspection("showTurnSpeed", { defaultValue: true });
  await provider.flushPendingBooleanSettings();
  assert.equal(store.has("pendingSetting:showTurnSpeed"), false, "pending fallback was not cleared after migration");
  assert.equal(workspace.getConfiguration().get("showTurnSpeed", true), false, "pending value was not migrated to User Settings");
});

test("question index is re-read from the database only when delivered user rows change", () => {
  const f = fixture();
  let reads = 0;
  f.state.readSessionQuestions = () => { reads++; return [{ id: "q1", text: "FIRST" }, { id: "q2", text: "SECOND" }]; };
  const items = [{ id: "q1", role: "user", text: "FIRST" }, { id: "a1", role: "assistant", text: "ANSWER" }];
  f.state.postHistory({ items, truncated: false }, 1);
  f.state.postHistory({ items: [...items, { id: "a2", role: "assistant", text: "MORE" }], truncated: false }, 1);
  assert.equal(reads, 1, "assistant-only changes re-scanned the database");
  f.state.postHistory({ items: [...items, { id: "q2", role: "user", text: "SECOND" }], truncated: false }, 1);
  assert.equal(reads, 2, "a new question did not refresh the index");
  f.state.postHistory({ items: [...items, { id: "q2", role: "user", text: "SECOND (edited)" }], truncated: false }, 1);
  assert.equal(reads, 3, "an edited question did not refresh the index");
  // A row that the database has not persisted yet must not pin a stale index.
  f.state.postHistory({ items: [...items, { id: "q3", role: "user", text: "THIRD" }], truncated: false }, 1);
  f.state.postHistory({ items: [...items, { id: "q3", role: "user", text: "THIRD" }], truncated: false }, 1);
  assert.equal(reads, 5, "an unpersisted question was cached");
  const indexes = f.posted.filter(message => message.type === "question_index");
  assert.equal(indexes.length, 6);
  assert.deepEqual(indexes[1].questions, [{ id: "q1", text: "FIRST" }, { id: "q2", text: "SECOND" }]);
  assert.equal(indexes[1].sessionId, "A");
  f.dispose();
});

test("session refresh distinguishes a failed first load from a stale list", async () => {
  const f = fixture();
  const state = f.state as unknown as {
    client: { currentSessionId?: string; listSessions: (includeArchived?: boolean) => Promise<unknown[]> };
    sessionListViews: Record<"active" | "archived", {
      sessions: Array<{ sessionId: string; title: string; archivedAt?: number }>;
      state: "unknown" | "ready" | "failed";
      loaded: boolean;
    }>;
    refreshSessions: (includeArchived?: boolean, startupList?: unknown, listVisible?: boolean) => Promise<void>;
  };
  const ids = (message: { [key: string]: unknown } | undefined) => {
    const sessions = message?.sessions;
    return Array.isArray(sessions)
      ? sessions.map(session => String((session as { sessionId?: string }).sessionId))
      : [];
  };
  state.client.listSessions = async () => { throw new Error("list unavailable"); };
  await state.refreshSessions(false, undefined, true);
  assert.equal(f.posted.at(-1)?.notice, "initial");
  assert.deepEqual(f.posted.at(-1)?.sessions, []);

  const active = { sessionId: "A", title: "Active chat" };
  const archived = { sessionId: "C", title: "Archived chat", archivedAt: 5 };
  state.sessionListViews.active = { sessions: [active], state: "ready", loaded: true };
  state.sessionListViews.archived = { sessions: [archived], state: "ready", loaded: true };
  const before = f.posted.length;
  await state.refreshSessions(true);
  assert.equal(f.posted.length, before, "hidden stale failure replaced the displayed list");
  await state.refreshSessions(true, undefined, true);
  assert.equal(f.posted.at(-1)?.notice, "stale");
  assert.equal(f.posted.at(-1)?.includeArchived, true);
  assert.deepEqual(ids(f.posted.at(-1)), ["C"]);
  await state.refreshSessions(false, undefined, true);
  assert.equal(f.posted.at(-1)?.notice, "stale");
  assert.equal(f.posted.at(-1)?.includeArchived, false);
  assert.deepEqual(ids(f.posted.at(-1)), ["A"]);

  const archivedOnly = fixture();
  const archivedState = archivedOnly.state as unknown as typeof state;
  archivedState.client.listSessions = async () => { throw new Error("list unavailable"); };
  archivedState.sessionListViews.archived = { sessions: [archived], state: "ready", loaded: true };
  await archivedState.refreshSessions(false, undefined, true);
  assert.equal(archivedOnly.posted.at(-1)?.notice, "initial");
  assert.equal(archivedOnly.posted.at(-1)?.includeArchived, false);
  assert.deepEqual(archivedOnly.posted.at(-1)?.sessions, []);
  const activeOnly = fixture();
  const activeState = activeOnly.state as unknown as typeof state;
  activeState.client.listSessions = async () => { throw new Error("list unavailable"); };
  activeState.sessionListViews.active = { sessions: [active], state: "ready", loaded: true };
  await activeState.refreshSessions(true, undefined, true);
  assert.equal(activeOnly.posted.at(-1)?.notice, "initial");
  assert.equal(activeOnly.posted.at(-1)?.includeArchived, true);
  assert.deepEqual(activeOnly.posted.at(-1)?.sessions, []);

  let releaseFresh!: () => void;
  const fresh = new Promise<void>(resolve => { releaseFresh = resolve; });
  state.client.listSessions = async () => { await fresh; return [{ sessionId: "B", title: "Fresh chat" }]; };
  const refreshing = state.refreshSessions(false, undefined, true);
  state.client.listSessions = async () => { throw new Error("newer failure"); };
  await state.refreshSessions(false, undefined, true);
  releaseFresh();
  await refreshing;
  assert.equal(f.posted.at(-1)?.notice, "stale");
  assert.deepEqual(ids(f.posted.at(-1)), ["A"]);

  const moved = fixture();
  const movedState = moved.state as unknown as typeof state & { adoptWorkspace: (workspacePath: string) => void };
  let workspace = "/work/a";
  movedState.client.listSessions = async () => workspace === "/work/a"
    ? [{ sessionId: "A", title: "Directory A" }]
    : Promise.reject(new Error("directory B unavailable"));
  movedState.adoptWorkspace("/work/a");
  await movedState.refreshSessions(false, undefined, true);
  movedState.adoptWorkspace("/work/b");
  workspace = "/work/b";
  await movedState.refreshSessions(false, undefined, true);
  assert.equal(moved.posted.at(-1)?.notice, "initial");
  assert.equal(moved.posted.at(-1)?.currentId, "A");
  assert.deepEqual(moved.posted.at(-1)?.sessions, []);
  await movedState.refreshSessions(true, undefined, true);
  assert.equal(moved.posted.at(-1)?.notice, "initial");
  assert.deepEqual(moved.posted.at(-1)?.sessions, []);
  archivedOnly.dispose();
  activeOnly.dispose();
  moved.dispose();
});

test("the composer receives local context while backend startup is pending", async () => {
  const f = fixture();
  const startup = deferred();
  Object.assign(f.state, {
    starting: startup.promise,
    pendingContextText: ["terminal output"],
    pushSessionState: async () => {},
  });
  Object.assign(f.state.client, { refreshSkillCatalog() {}, refreshSubagentCatalog() {} });
  const ready = f.state.onWebviewMessage({ type: "ready" });
  assert.ok(f.posted.some(message => message.type === "addContextText" && message.text === "terminal output"));
  assert.ok(!f.posted.some(message => message.type === "session_ready"));
  startup.resolve();
  await ready;
});

test("startup status names the phase and reports a long wait without technical details", () => {
  const f = fixture();
  const state = f.state as unknown as {
    startupPhase: "starting" | "restoring" | null;
    startupPhaseSince: number;
    postStartupPhase: () => void;
    clearStartupPhase: () => void;
  };
  const originalNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    state.startupPhase = "restoring";
    state.startupPhaseSince = now;
    state.postStartupPhase();
    assert.deepEqual(f.posted.at(-1), { type: "status", status: "connecting", phase: "restoring" });
    now += 8_000;
    state.postStartupPhase();
    assert.deepEqual(f.posted.at(-1), { type: "status", status: "connecting", phase: "restoring", waitedSeconds: 8 });
    state.clearStartupPhase();
    assert.equal(state.startupPhase, null);
  } finally {
    Date.now = originalNow;
  }
});

test("fixtures remain active across event-loop turns until the test releases them", async () => {
  const f = fixture();
  const client = f.state.client;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.client, client);
  assert.deepEqual(f.releasedListeners, []);
  f.switchToB();
  assert.equal(client.currentSessionId, "B");
  f.dispose();
  assert.equal(f.state.client, null);
  assert.deepEqual(f.releasedListeners.sort(), ["dispose", "message", "visibility"]);
});

const startupRuntime: ResolvedRuntime = {
  providerId: "configured-provider", providerName: "Configured", kind: "openai-compatible",
  baseURL: "https://example.test/v1", apiKey: "TEST-ONLY-KEY", modelId: "configured-model",
  models: {}, source: "custom-provider",
};

test("startup config write failures stop the notice and report the filesystem error", t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-startup-config-"));
  t.mock.method(nodeOs, "homedir", () => home);
  fs.mkdirSync(path.join(home, ".zcode"));
  fs.writeFileSync(path.join(home, ".zcode", "cli"), "not-a-directory");
  const f = fixture();
  const state = f.state as unknown as {
    beginStartupPhase: (phase: "starting") => void;
    startupPhase: string | null;
    startupPhaseTimer?: NodeJS.Timeout;
    syncStartupConfig: (runtime: ResolvedRuntime, timing: StartupTiming) => void;
    failStartupPreparation: (error: unknown) => void;
  };
  const timing = new StartupTiming("open");
  try {
    state.beginStartupPhase("starting");
    assert.ok(state.startupPhaseTimer);
    const notices = recoveryNotices.length;
    assert.throws(() => state.syncStartupConfig(startupRuntime, timing), error => {
      assert.equal((error as NodeJS.ErrnoException).code, "EEXIST");
      state.failStartupPreparation(error);
      return true;
    });
    assert.equal(state.startupPhase, null);
    assert.equal(state.startupPhaseTimer, undefined);
    assert.equal(recoveryNotices.length, notices + 1);
    assert.ok(f.posted.some(message => message.type === "session_error" && /EEXIST/.test(String(message.message))));
  } finally {
    timing.dispose();
    f.dispose();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

for (const lateResult of ["success", "failure"] as const) {
  test(`parallel config failure returns before backend startup and ignores late ${lateResult}`, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-startup-pending-"));
    t.mock.method(nodeOs, "homedir", () => home);
    fs.mkdirSync(path.join(home, ".zcode"));
    fs.writeFileSync(path.join(home, ".zcode", "cli"), "not-a-directory");
    const pendingStart = deferred();
    let actualClient: ZCodeClient | undefined;
    const start = t.mock.method(ZCodeClient.prototype, "start", function (this: ZCodeClient) {
      actualClient = this;
      return pendingStart.promise.then(() => undefined);
    });
    const originalDispose = ZCodeClient.prototype.dispose;
    const dispose = t.mock.method(ZCodeClient.prototype, "dispose", function (this: ZCodeClient) {
      originalDispose.call(this);
    });
    const f = fixture();
    const state = f.state as unknown as {
      context: { globalStorageUri: { fsPath: string }; extensionPath: string };
      client: ZCodeClient | null;
      startupPhase: string | null;
      startupPhaseTimer?: NodeJS.Timeout;
      startWhileLoginRuns: (timing: StartupTiming, started: number, login: Promise<unknown>, launch: unknown) => Promise<void>;
    };
    state.context = { globalStorageUri: { fsPath: path.join(home, "storage") }, extensionPath: "/unused" };
    const timing = new StartupTiming("open");
    try {
      const notices = recoveryNotices.length;
      const startup = state.startWhileLoginRuns(timing, Date.now(),
        Promise.resolve({ ok: true, runtime: startupRuntime, picker: [] }), {
          binaryPath: path.join(home, "unused-binary"), nodePath: "", workspacePath: home,
        });
      // Give all immediate continuations a turn; the backend promise stays pending.
      let finished = false;
      void startup.then(() => { finished = true; });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(start.mock.callCount(), 1);
      assert.ok(actualClient);
      assert.equal(finished, true, "configuration failure waited for backend startup");
      await startup;
      assert.equal(state.client, null);
      assert.equal(dispose.mock.callCount(), 1);
      assert.equal(dispose.mock.calls[0].this, actualClient);
      assert.equal(state.startupPhase, null);
      assert.equal(state.startupPhaseTimer, undefined);
      assert.equal(f.pollState.runningPoll, undefined);
      assert.equal(recoveryNotices.length, notices + 1);
      assert.ok(f.posted.some(message => message.type === "session_error" && /EEXIST/.test(String(message.message))));
      const beforeLateResult = f.posted.length;
      if (lateResult === "success") pendingStart.resolve();
      else pendingStart.reject(new Error("late backend startup failure"));
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(f.posted.slice(beforeLateResult), []);
      assert.equal(dispose.mock.callCount(), 1);
    } finally {
      pendingStart.resolve();
      timing.dispose();
      f.dispose();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}

test("late accepted edit cannot rewind a different session's transcript", async () => {
  const f = fixture();
  const edit = f.state.onWebviewMessage({ type: "editLast", sessionId: "A", viewGen: f.state.switchTicket, editRequestId: "attempt-A", commandId: "edit-command-A", rowId: 1, entityId: "user-A", text: "edit-A" });
  f.switchToB(); f.response.resolve(); await edit;
  assert.deepEqual(f.posted, []);
  f.dispose();
});

test("editing a question preserves validated conversation references in the backend rewrite", async () => {
  const f = fixture();
  const sessionId = "sess_11111111-1111-4111-8111-111111111111";
  let rewrittenText = "";
  const state = f.state as unknown as {
    sessionListViews: { active: { sessions: Array<{ sessionId: string; title: string; archivedAt?: number }>; state: string; loaded: boolean } };
    client: { currentSessionId: string; editUserQuery: (target: unknown, text: string, mode: string, attachments?: unknown) => Promise<unknown> };
    onWebviewMessage: (message: unknown) => Promise<void>;
  };
  state.sessionListViews.active = { sessions: [{ sessionId, title: "Referenced conversation" }], state: "ready", loaded: true };
  state.client.editUserQuery = async (_target, text) => { rewrittenText = text; };

  await state.onWebviewMessage({
    type: "editLast",
    viewGen: f.state.switchTicket, editRequestId: "attempt-A", commandId: "edit-command-A",
    sessionId: "A",
    rowId: 1,
    entityId: "user-A",
    text: "Explain this conversation",
    sessionRefs: [{ sessionId, title: "stale title from the webview" }],
  });

  assert.equal(rewrittenText, "[#Referenced conversation](#sess_11111111-1111-4111-8111-111111111111)\n\nExplain this conversation");
  assert.deepEqual(f.posted, [{ type: "query_rewound", text: rewrittenText, sessionId: "A", viewGen: f.state.switchTicket, editRequestId: "attempt-A", commandId: "edit-command-A", entityId: "user-A", attachments: [] }]);
  f.dispose();
});

test("conversation references remain available across active and archived list pages", async () => {
  const f = fixture();
  const active = { sessionId: "sess_reference", title: "Referenced conversation" };
  const archived = { sessionId: "sess_archived", title: "Archived conversation", archivedAt: 1 };
  let listed: Array<{ sessionId: string; title: string; archivedAt?: number }> = [active, archived];
  const state = f.state as unknown as {
    client: { listSessions: () => Promise<typeof listed> };
    refreshSessions: (includeArchived?: boolean, startupList?: unknown, listVisible?: boolean) => Promise<void>;
    sessionReferences: (references: Array<{ sessionId: string; title: string }>) => typeof listed;
    adoptWorkspace: (workspacePath: string) => void;
    applyRename: (sessionId: string, title: string) => Promise<void>;
  };
  state.client.listSessions = async () => listed;
  await state.refreshSessions(false);
  assert.deepEqual(state.sessionReferences([active]), [active]);
  await state.refreshSessions(true);
  assert.deepEqual(state.sessionReferences([active]), [active], "viewing archives invalidated an active reference");
  assert.deepEqual((f.posted.at(-1)?.sessions as typeof listed).map(session => session.sessionId), [archived.sessionId]);
  assert.deepEqual(f.posted.at(-1)?.referenceSessions, [active]);
  assert.throws(() => state.sessionReferences([archived]), /不可用/);

  listed = [{ ...active, archivedAt: 5 }, archived];
  await state.refreshSessions(true);
  assert.throws(() => state.sessionReferences([active]), /不可用/, "archived references must be rejected");
  listed = [active, archived];
  await state.refreshSessions(true);
  assert.deepEqual(state.sessionReferences([active]), [active], "restored references were not refreshed from the archive page");

  state.client.listSessions = async () => { throw new Error("offline"); };
  await state.refreshSessions(true, undefined, true);
  assert.deepEqual(f.posted.at(-1)?.referenceSessions, [active]);
  assert.deepEqual(state.sessionReferences([active]), [active], "a transient list failure discarded the active catalog");
  await state.applyRename(active.sessionId, "Renamed reference");
  assert.deepEqual(state.sessionReferences([active]), [{ ...active, title: "Renamed reference" }], "a failed list refresh discarded the successfully renamed title");
  state.adoptWorkspace("/work/a");
  state.adoptWorkspace("/work/b");
  assert.deepEqual(f.posted.at(-1)?.referenceSessions, []);
  const resetMessages = f.posted.length;
  await state.refreshSessions(false);
  assert.equal(f.posted.length, resetMessages, "a hidden failed refresh must not be needed to clear workspace references");
  assert.throws(() => state.sessionReferences([active]), /不可用/, "references leaked across workspace boundaries");
  f.dispose();
});

test("late rejected queue insert cannot mark another session as failed", async () => {
  const f = fixture();
  f.handler({ type: "insert", sessionId: "A", text: "insert-A", queueItemId: "command-A" });
  f.switchToB(); f.response.reject(new Error("failed in A"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.posted, [{ type: "queue_rejected", commandId: "command-A", sessionId: "A", text: "insert-A", chips: [], message: "failed in A" }]);
  assert.ok(!f.posted.some(message => message.type === "session_error"));
  f.dispose();
});

test("late accepted queue insert is acknowledged to its source session without recovery", async () => {
  const f = fixture();
  f.handler({ type: "insert", sessionId: "A", text: "insert-A", queueItemId: "command-A" });
  f.switchToB();
  f.response.resolve("command-A");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.posted, [{ type: "queue_admitted", commandId: "command-A", sessionId: "A" }]);
  f.dispose();
});

test("a queue acknowledgement timeout is unconfirmed in the source session", async () => {
  const f = fixture();
  f.handler({ type: "insert", sessionId: "A", text: "insert-A", queueItemId: "command-A" });
  f.switchToB();
  f.response.reject(new SendStatusUnknownError(true));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.posted.length, 1);
  assert.deepEqual({ ...f.posted[0], message: undefined }, {
    type: "send_unconfirmed", sessionId: "A", commandId: "command-A", running: true, insertion: true, message: undefined,
  });
});

test("restart requests waiting on the same startup keep the next launch serialized", async () => {
  const f = fixture();
  const state = f.provider as unknown as {
    startZCode: () => Promise<void>; startZCodeInner: () => Promise<unknown>; disposeClient: () => void;
  };
  const launches: ReturnType<typeof deferred>[] = [];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let resets = 0;
  const disposeClient = state.disposeClient.bind(state);
  state.disposeClient = () => { resets++; disposeClient(); };
  state.startZCodeInner = () => {
    const launch = deferred();
    launches.push(launch);
    return launch.promise;
  };
  const first = state.startZCode();
  const one = f.provider.restart("one");
  const two = f.provider.restart("two");
  await tick();
  assert.equal(launches.length, 1);
  assert.equal(resets, 0);
  launches[0].resolve();
  await first;
  await tick();
  assert.equal(launches.length, 2);
  assert.equal(resets, 1);
  launches[1].resolve();
  await one;
  await tick();
  assert.equal(launches.length, 3);
  assert.equal(resets, 2);
  launches[2].resolve();
  await two;
});

for (const attached of [true, false]) test(`a new-chat request during cold startup is applied after startup settles (attached: ${attached})`, async () => {
  const f = fixture();
  const state = f.provider as unknown as {
    client: object | null; runtime: ResolvedRuntime | null;
    startZCode: () => Promise<void>; startZCodeInner: (options?: { createNew?: boolean }) => Promise<void>;
  };
  const launch = deferred();
  const calls: string[] = [];
  const client = Object.assign(f.state.client, {
    sessionAttached: attached, prepareViewChange: async () => {}, endViewChange: () => {},
    newSession: async () => { calls.push("create in attached client"); },
  });
  state.client = null;
  // Allow the existing resolved runtime to be used with the fixture's empty login files.
  state.runtime = { providerId: "fixture", modelId: "fixture" } as ResolvedRuntime;
  f.state.pushSessionState = async () => {};
  state.startZCodeInner = async options => {
    if (options?.createNew) { calls.push("create in a new client"); return; }
    calls.push("restore");
    await launch.promise;
    state.client = client;
  };
  const startup = state.startZCode();
  const newChat = f.provider.newSession();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["restore"]);
  launch.resolve();
  await Promise.all([startup, newChat]);
  assert.deepEqual(calls, ["restore", attached ? "create in attached client" : "create in a new client"]);
});

test("a model pick must belong to the current visible attachment", async () => {
  const f = fixture();
  f.state.switchTicket = 3;
  const selection = { type: "selectModel", providerId: "sample", modelId: "target" };
  Object.assign(f.state.client, { isGenerating: () => true, viewChanging: true });
  await f.selectModelFromView(selection);
  Object.assign(f.state.client, { viewChanging: false });
  await f.state.onWebviewMessage(selection);
  await f.state.onWebviewMessage({ ...selection, sessionId: "old-chat", viewGen: 3 });
  await f.state.onWebviewMessage({ ...selection, sessionId: "A", viewGen: 2 });
  assert.equal(f.state.pendingModel ?? null, null);
  await f.selectModelFromView(selection);
  assert.deepEqual(f.state.pendingModel, { sessionId: "A", providerId: "sample", modelId: "target" });
});

test("a superseded attachment cannot select the visible chat or replace its slash commands", () => {
  const f = fixture();
  const state = f.provider as unknown as { handleZCodeEvent: (event: { type: "session_ready"; data: object }) => void };
  f.state.switchTicket = 2;
  const ready = (sessionId: string, viewGen: number) => state.handleZCodeEvent({
    type: "session_ready", data: { sessionId, viewGen, kind: "resumed", slashCommands: [{ name: sessionId }] },
  });
  ready("B", 1);
  assert.equal(f.posted.length, 0);
  ready("C", 2);
  const selected = f.posted.filter(message => message.type === "session_ready");
  assert.equal(selected.length, 1);
  assert.equal(selected[0].sessionId, "C");
  assert.deepEqual(selected[0].slashCommands, [{ name: "C" }]);
});

test("a failed create without a session ID does not reconnect the previous composer", async () => {
  const f = fixture();
  Object.assign(f.state, { runtime: { providerId: "fixture", modelId: "fixture" } });
  Object.assign(f.state.client, {
    prepareViewChange: async () => {}, endViewChange: () => {},
    newSession: async () => {
      Object.assign(f.state.client, { currentSessionId: null });
      throw new Error("session/create timed out");
    },
  });
  await assert.rejects(f.provider.newSession(), /session\/create timed out/);
  const reset = f.posted.find(message => message.type === "view_reset");
  assert.ok(reset?.clear);
  assert.ok(f.posted.some(message => message.type === "session_error" && message.failedCreate && message.viewGen === reset.viewGen));
  assert.ok(!f.posted.some(message => message.type === "session_ready" || message.type === "stream_release"));
});

test("queued /plan switches its owning session before inserting the task body", async () => {
  const f = fixture();
  const order: string[] = [];
  f.state.client.setMode = async mode => { order.push(`mode:${mode}`); };
  f.state.client.insertQueuedMessage = async (text: unknown) => { order.push(`insert:${String(text)}`); return "plan-queue-A"; };
  f.handler({
    type: "insert", sessionId: "A", queueItemId: "plan-queue-A", text: "Explain the change",
    planMode: true, recoveryText: "/plan Explain the change",
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ["mode:plan", "insert:Explain the change"]);
  assert.deepEqual(f.posted, [{ type: "queue_admitted", commandId: "plan-queue-A", sessionId: "A" }]);
  f.dispose();
});

test("queued /plan mode failure restores controls and its original command draft", async () => {
  const f = fixture();
  let inserts = 0;
  f.state.client.setMode = async () => { throw new Error("mode unavailable"); };
  f.state.client.insertQueuedMessage = async () => { inserts++; return "plan-queue-A"; };
  f.handler({
    type: "insert", sessionId: "A", queueItemId: "plan-queue-A", text: "Explain the change",
    planMode: true, recoveryText: "/plan Explain the change",
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(inserts, 0);
  assert.deepEqual(f.posted[0], { type: "session_controls", mode: "build" });
  assert.equal(f.posted[1].type, "queue_rejected");
  assert.equal(f.posted[1].text, "/plan Explain the change");
  f.dispose();
});

test("queue mutations require their exact owning session", async () => {
  const f = fixture();
  const calls: string[] = [];
  const client = f.state.client as typeof f.state.client & {
    editQueuedMessage: () => Promise<void>; deleteQueuedMessage: () => Promise<void>;
  };
  client.editQueuedMessage = async () => { calls.push("edit"); };
  client.deleteQueuedMessage = async () => { calls.push("delete"); };
  f.handler({ type: "queueEdit", sessionId: "A", queueItemId: "q-A", text: "updated" });
  f.handler({ type: "queueDelete", sessionId: "A", queueItemId: "q-A" });
  f.switchToB();
  f.handler({ type: "queueEdit", sessionId: "A", queueItemId: "q-A", text: "wrong session" });
  f.handler({ type: "queueDelete", queueItemId: "q-A" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["edit", "delete"]);
  f.dispose();
});

test("account plan login failure does not silently start an available paid provider", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-start-no-fallback-"));
  const originalHome = nodeOs.homedir; nodeOs.homedir = () => root;
  t.after(() => { nodeOs.homedir = originalHome; fs.rmSync(root, { recursive: true, force: true }); });
  const dir = path.join(root, ".zcode/v2"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: { bigmodel: { kind: "start-plan" } },
  }));
  fs.writeFileSync(path.join(dir, "credentials.json"), "{}");
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    paid: { kind: "anthropic", options: { apiKey: "TEST-PAID-KEY" }, models: { paid: {} } },
  } }));
  const f = fixture();
  const state = f.state as unknown as { settleStartupLogin: (request: {}) => Promise<import("./desktop").ResolveResult> };
  const resolved = await state.settleStartupLogin({});
  assert.ok(resolved.picker.some(model => model.providerId === "paid" && model.hasKey));
  assert.equal(resolved.ok, false);
  assert.equal(resolved.runtime, undefined);
  f.dispose();
});

for (const reopen of [false, true]) test(`queue send-now stops after a pending model change loses session ownership (reopen=${reopen})`, async () => {
  const f = fixture();
  let resolveRuntime!: (runtime: null) => void;
  f.state.pendingModel = { sessionId: "A", providerId: "provider", modelId: "new-model" };
  f.state.resolveSessionModelRuntime = () => new Promise(resolve => { resolveRuntime = resolve; });
  let sends = 0;
  let switches = 0;
  f.state.client.setModel = async () => { switches++; };
  (f.state.client as typeof f.state.client & { sendQueuedNow: () => Promise<void> }).sendQueuedNow = async () => { sends++; };
  f.handler({ type: "queueSendNow", sessionId: "A", queueItemId: "q-A" });
  f.switchToB();
  if (reopen) {
    f.state.client.currentSessionId = "A";
    f.state.switchTicket++;
  }
  resolveRuntime(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sends, 0, "queued item was sent in the newly selected session");
  assert.equal(switches, 0, "the old model change reached the newly selected session");
  f.dispose();
});

test("file rewind requires the session that owns its turn target", async () => {
  const f = fixture();
  let rewinds = 0;
  (f.state.client as typeof f.state.client & { rewindTurnFiles: () => Promise<void> }).rewindTurnFiles = async () => { rewinds++; };
  f.switchToB();
  await f.state.onWebviewMessage({ type: "rewindFiles", sessionId: "A", rowId: 8, entityId: "turn-A" });
  await f.state.onWebviewMessage({ type: "rewindFiles", rowId: 8, entityId: "turn-A" });
  assert.equal(rewinds, 0, "A's file change target reached B");
  f.dispose();
});

test("provider quota adapters are gated by the authoritative desktop picker", () => {
  const authoritative = { providerInventoryAuthoritative: true, managedProviderIds: ["kimi"],
    picker: [{ providerId: "kimi", modelId: "kimi-k3", hasKey: true }] } as Parameters<typeof quotaProviderIsSelectable>[1];
  assert.equal(quotaProviderIsSelectable("kimi", authoritative), true);
  assert.equal(quotaProviderIsSelectable("deepseek", authoritative), false, "removed shortcut still exposes its quota");
  assert.equal(quotaProviderIsSelectable("builtin:bigmodel-coding-plan", authoritative), true);
  assert.equal(quotaProviderIsSelectable("deepseek", { ...authoritative, providerInventoryAuthoritative: false }), true,
    "an unreadable desktop inventory should preserve the existing fallback behavior");
});

test("queue reorder is scoped to the active session and forwards both queue IDs", async () => {
  const f = fixture();
  const calls: Array<[string, string | null]> = [];
  (f.state.client as typeof f.state.client & { reorderQueuedMessage: (id: string, before: string | null) => Promise<void> })
    .reorderQueuedMessage = async (id, before) => { calls.push([id, before]); };
  f.handler({ type: "queueReorder", sessionId: "B", queueItemId: "third", beforeQueueItemId: "first" });
  f.handler({ type: "queueReorder", sessionId: "A", queueItemId: "third", beforeQueueItemId: "first" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [["third", "first"]]);
  f.dispose();
});

test("late file list cannot populate the next session's file cards", async () => {
  const f = fixture();
  const loading = f.state.onWebviewMessage({ type: "loadFileChanges", rowId: 1, entityId: "turn-A", turnId: "A" });
  f.switchToB(); f.response.resolve([{ path: "from-A.ts" }]); await loading;
  assert.deepEqual(f.posted, []);
  f.dispose();
});

test("queue rejection belongs to that input, preserving the running turn", async () => {
  const f = fixture();
  f.handler({ type: "insert", sessionId: "A", text: "insert-A", queueItemId: "command-A" });
  f.response.reject(new Error("queue rejected"));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.posted, [{ type: "queue_rejected", commandId: "command-A", sessionId: "A", text: "insert-A", chips: [], message: "queue rejected" }]);
  f.dispose();
});


test("late rejected send recovers only its original draft and preserves selected context", async () => {
  const f = fixture();
  const chips = [{ path: "/project/a.ts", relPath: "a.ts", selectedText: "captured" }];
  const sending = f.state.onWebviewMessage({ type: "send", sessionId: "A", commandId: "send-A", text: "draft-A", chips });
  f.switchToB(); f.response.reject(new Error("send failed")); await sending;
  assert.deepEqual(f.posted, [{ type: "send_rejected", sessionId: "A", commandId: "send-A", text: "draft-A", chips, message: "send failed" }]);
  f.dispose();
});
test("late accepted send acknowledges original input without indexing the new session", async () => {
  const f = fixture();
  let indexed = false; f.state.indexCurrentSession = () => { indexed = true; };
  const sending = f.state.onWebviewMessage({ type: "send", sessionId: "A", commandId: "send-A", text: "draft-A" });
  f.switchToB(); f.response.resolve(); await sending;
  assert.deepEqual(f.posted, [{ type: "send_admitted", sessionId: "A", commandId: "send-A" }]);
  assert.equal(indexed, false);
  f.dispose();
});
test("send for a stale session is rejected without calling the new session", async () => {
  const f = fixture();
  f.switchToB();
  let called = false; f.state.client.sendMessage = async () => { called = true; };
  await f.state.onWebviewMessage({ type: "send", sessionId: "A", commandId: "send-A", text: "draft-A" });
  assert.equal(called, false);
  assert.equal(f.posted[0].type, "send_rejected");
  assert.equal(f.posted[0].sessionId, "A");
  f.dispose();
});

test("/plan sends its task only after the owning session enters plan mode", async () => {
  const f = fixture();
  const order: string[] = [];
  f.state.client.setMode = async mode => { order.push(`mode:${mode}`); };
  f.state.client.sendMessage = async text => { order.push(`send:${String(text)}`); };
  await f.state.onWebviewMessage({
    type: "send", sessionId: "A", commandId: "plan-A", text: "Explain the change",
    planMode: true, recoveryText: "/plan Explain the change",
  });
  assert.deepEqual(order, ["mode:plan", "send:Explain the change"]);
  assert.deepEqual(f.posted, [{ type: "send_admitted", commandId: "plan-A", sessionId: "A" }]);
  f.dispose();
});

test("/plan does not send its task if the session changes during the mode switch", async () => {
  const f = fixture();
  let sends = 0;
  f.state.client.setMode = async () => { f.switchToB(); };
  f.state.client.sendMessage = async () => { sends++; };
  await f.state.onWebviewMessage({
    type: "send", sessionId: "A", commandId: "plan-A", text: "Explain the change",
    planMode: true, recoveryText: "/plan Explain the change",
  });
  assert.equal(sends, 0);
  assert.equal(f.posted[0].type, "send_rejected");
  assert.equal(f.posted[0].sessionId, "A");
  assert.equal(f.posted[0].text, "/plan Explain the change");
  f.dispose();
});

test("/plan mode failure restores the current mode and the complete retry command", async () => {
  const f = fixture();
  let sends = 0;
  f.state.client.setMode = async () => { throw new Error("mode unavailable"); };
  f.state.client.sendMessage = async () => { sends++; };
  await f.state.onWebviewMessage({
    type: "send", sessionId: "A", commandId: "plan-A", text: "Explain the change",
    planMode: true, recoveryText: "/plan Explain the change",
  });
  assert.equal(sends, 0);
  assert.deepEqual(f.posted.slice(0, 1), [{ type: "session_controls", mode: "build" }]);
  assert.equal(f.posted[1].type, "send_rejected");
  assert.equal(f.posted[1].text, "/plan Explain the change");
  f.dispose();
});

test("retryLast acknowledges admission and associates a rejected retry with its recovery draft", async () => {
  const f = fixture();
  f.state.client.sendMessage = async () => {};
  await f.state.onWebviewMessage({ type: "retryLast", sessionId: "A", commandId: "retry-ok", text: "QUESTION" });
  assert.deepEqual(f.posted, [{ type: "send_admitted", sessionId: "A", commandId: "retry-ok" }]);
  f.posted.length = 0;
  f.state.client.sendMessage = async () => { throw new Error("retry rejected"); };
  await f.state.onWebviewMessage({ type: "retryLast", sessionId: "A", commandId: "retry-failed", text: "EXPANDED_QUESTION", recoveryText: "ORIGINAL_QUESTION" });
  assert.deepEqual(f.posted, [{ type: "send_rejected", sessionId: "A", commandId: "retry-failed", text: "ORIGINAL_QUESTION", chips: [], message: "retry rejected" }]);
  f.dispose();
});

test("legacy send and retry timeouts report an unconfirmed outcome separately from rejection", async () => {
  const f = fixture();
  f.state.client.sendMessage = async () => { throw new SendStatusUnknownError(true); };
  for (const type of ["send", "retryLast"]) {
    await f.state.onWebviewMessage({ type, sessionId: "A", commandId: type, text: "QUESTION" });
  }
  assert.deepEqual(f.posted.map(({type, sessionId, commandId, running}) => ({type, sessionId, commandId, running})),
    ["send", "retryLast"].map(commandId => ({ type: "send_unconfirmed", sessionId: "A", commandId, running: true })));
});

test("retryLast reapplies a rejected Plan shortcut before sending and restores controls on failure", async () => {
  const f = fixture();
  const order: string[] = [];
  f.state.client.setMode = async mode => { order.push(mode); };
  f.state.client.sendMessage = async text => { order.push(String(text)); };
  const retry = { type: "retryLast", sessionId: "A", commandId: "plan-retry", text: "Plan task", recoveryText: "/plan Plan task", planMode: true };
  await f.state.onWebviewMessage(retry);
  assert.deepEqual(order, ["plan", "Plan task"]);
  assert.deepEqual(f.posted, [{ type: "send_admitted", sessionId: "A", commandId: "plan-retry" }]);
  f.posted.length = 0;
  order.length = 0;
  f.state.client.setMode = async () => { throw new Error("mode unavailable"); };
  await f.state.onWebviewMessage(retry);
  assert.deepEqual(order, []);
  assert.deepEqual(f.posted, [
    { type: "session_controls", mode: "build" },
    { type: "send_rejected", sessionId: "A", commandId: "plan-retry", text: "/plan Plan task", chips: [], message: "mode unavailable" },
  ]);
  f.dispose();
});

test("retryLast cannot send into another session after reapplying Plan mode", async () => {
  const f = fixture();
  let sends = 0;
  f.state.client.setMode = async () => { f.switchToB(); };
  f.state.client.sendMessage = async () => { sends++; };
  await f.state.onWebviewMessage({ type: "retryLast", sessionId: "A", commandId: "plan-retry", text: "A task", planMode: true });
  assert.equal(sends, 0);
  assert.equal(f.posted.at(-1)?.type, "send_rejected");
  assert.equal(f.posted.at(-1)?.sessionId, "A");
  assert.equal(f.posted.at(-1)?.commandId, "plan-retry");
  f.dispose();
});

test("retryLast rejects the original question after the user switches sessions", async () => {
  const f = fixture();
  let sends = 0;
  f.state.client.sendMessage = async () => { sends++; };
  f.switchToB();
  await f.state.onWebviewMessage({ type: "retryLast", sessionId: "A", text: "QUESTION_FROM_A" });
  assert.equal(sends, 0, "retry sent A's question to the active B session");
  assert.deepEqual(f.posted.at(-1), {
    type: "send_rejected", sessionId: "A", text: "QUESTION_FROM_A", chips: [],
    message: "会话已切换，请在当前会话重新发送。",
  });
  f.dispose();
});

test("retryLast rechecks session ownership after applying a pending model", async () => {
  const f = fixture();
  const state = f.state as typeof f.state & {
    pendingModel: { sessionId: string; providerId: string; modelId: string } | null;
  };
  f.state.resolveSessionModelRuntime = async () => null;
  const modelChange = deferred();
  let sends = 0;
  f.state.client.setModel = () => modelChange.promise;
  f.state.client.sendMessage = async () => { sends++; };
  state.pendingModel = { sessionId: "A", providerId: "provider", modelId: "target" };
  const retry = f.state.onWebviewMessage({ type: "retryLast", sessionId: "A", text: "QUESTION_FROM_A" });
  await new Promise<void>(resolve => setImmediate(resolve));
  f.switchToB();
  modelChange.resolve();
  await retry;
  assert.equal(sends, 0, "retry sent after the active session changed during model setup");
  assert.ok(f.posted.some(message => message.type === "send_rejected" && message.sessionId === "A"));
  assert.ok(!f.posted.some(message => message.type === "send_admitted"));
  f.dispose();
});

for (const language of ["zh-CN", "zh-TW", "en"]) {
  test(`rename failure remains a localized management notice after switching (${language})`, async () => {
    setTestLanguage(language);
    try {
      const f = fixture();
      const state = f.state as unknown as {
        client: { renameSession: () => Promise<unknown> };
        applyRename: (id: string, title: string) => Promise<void>;
      };
      state.client.renameSession = () => f.response.promise;
      const rename = state.applyRename("A", "new name");
      f.switchToB(); f.response.reject(new Error("RPC refused")); await rename;
      assert.equal(f.posted.length, 1);
      assert.equal(f.posted[0].type, "toast");
      assert.match(String(f.posted[0].text), /RPC refused/);
      if (language === "en") assert.match(String(f.posted[0].text), /^Rename session could not be completed:/);
      if (language === "zh-TW") assert.match(String(f.posted[0].text), /^重新命名會話未能完成：/);
      assert.ok(!f.posted.some(message => message.type === "session_error"));
      f.dispose();
    } finally { setTestLanguage("auto"); }
  });
}


test("workspace mention search stays scoped and responses retain request ownership", async () => {
 const f = fixture(); const state = f.state as typeof f.state & {workspacePath:string}; state.workspacePath=path.resolve("/test/work");
 setTestFiles([path.join(state.workspacePath,"src","main.ts"),path.join(state.workspacePath,".vscode","settings.json")]);
 await state.onWebviewMessage({type:"searchWorkspaceFiles",requestId:"search-A",sessionId:"A",text:"main"});
 assert.deepEqual(f.posted.pop(),{type:"workspace_files",requestId:"search-A",sessionId:"A",files:[{path:path.join(state.workspacePath,"src","main.ts"),relPath:path.join("src","main.ts")}],folders:[]});
 f.switchToB();
 await state.onWebviewMessage({type:"searchWorkspaceFiles",requestId:"search-B",sessionId:"B",text:"settings"});
 assert.deepEqual(f.posted.pop(),{type:"workspace_files",requestId:"search-B",sessionId:"B",files:[{path:path.join(state.workspacePath,".vscode","settings.json"),relPath:path.join(".vscode","settings.json")}],folders:[]});
 assert.deepEqual(f.posted,[]); setTestFiles([]);
  f.dispose();
});

test("workspace mention search lists matching folders alongside files", async () => {
 const f=fixture(); const state=f.state as typeof f.state & {workspacePath:string}; state.workspacePath=path.resolve("/test/work");
 setTestFiles([path.join(state.workspacePath,"src","foo","a.ts"),path.join(state.workspacePath,"src","main.ts")]);
 await state.onWebviewMessage({type:"searchWorkspaceFiles",requestId:"search-folder",sessionId:"A",text:"foo"});
 assert.deepEqual(f.posted.pop(),{
   type:"workspace_files",requestId:"search-folder",sessionId:"A",
   files:[{path:path.join(state.workspacePath,"src","foo","a.ts"),relPath:path.join("src","foo","a.ts")}],
   folders:[{path:path.join(state.workspacePath,"src","foo"),relPath:path.join("src","foo")}],
 });
 setTestFiles([]);
 f.dispose();
});

test("typed file search uses targeted native patterns and cancels stale queries", async () => {
 const f=fixture();const state=f.state as typeof f.state & {workspacePath:string};state.workspacePath="/test/work";
 const finder=workspace as unknown as {findFiles:(pattern:{pattern:string},exclude:string,limit:number,token:{isCancellationRequested:boolean})=>Promise<Array<{fsPath:string}>>};
 const original=finder.findFiles;const pending=deferred();const tokens:Array<{isCancellationRequested:boolean}>=[];
 finder.findFiles=async(pattern,_exclude,limit,token)=>{assert.notEqual(pattern.pattern,"**/*");assert.equal(limit,5000);tokens.push(token);if(pattern.pattern.includes("[aA]"))return await pending.promise as Array<{fsPath:string}>;return [{fsPath:"/test/work/b.ts"}];};
 try {
  const first=state.onWebviewMessage({type:"searchWorkspaceFiles",requestId:"old-search",sessionId:"A",text:"a"});
  await state.onWebviewMessage({type:"searchWorkspaceFiles",requestId:"new-search",sessionId:"A",text:"b"});
  assert.equal(tokens[0].isCancellationRequested,true);pending.resolve([{fsPath:"/test/work/a.ts"}]);await first;
  assert.equal(f.posted.length,1);assert.equal(f.posted[0].requestId,"new-search");
 } finally {finder.findFiles=original;}
});

test("recovery buttons open only known settings and the fixed community destination", async()=>{
  const provider = new ZCodeViewProvider({extensionUri:"file:///unused",subscriptions:[]} as unknown as vscode.ExtensionContext);
  const state = provider as unknown as {onWebviewMessage:(message:Record<string,unknown>)=>Promise<void>};
  recoveryCalls.length=0;
  try {
    await state.onWebviewMessage({type:"openRecoverySettings",setting:"binaryPath"});
    await state.onWebviewMessage({type:"openRecoverySettings",setting:"nodePath"});
    await state.onWebviewMessage({type:"openRecoverySettings",setting:"arbitrary.command"});
    await state.onWebviewMessage({type:"openCommunity",url:"https://untrusted.invalid"});
    assert.deepEqual(recoveryCalls,[
      {command:"workbench.action.openSettings",args:["@id:zcode.binaryPath"]},
      {command:"workbench.action.openSettings",args:["@id:zcode.nodePath"]},
      {url:"https://marketplace.visualstudio.com/items?itemName=fanghua.zcode-desktop-chat#qna"},
    ]);
  } finally {recoveryCalls.length=0;provider.dispose();}
});

test("enabling a suppressed desktop skill is remembered for later MCP startup", async () => {
  const provider = new ZCodeViewProvider({ extensionUri: "file:///unused", extensionPath: "/unused", subscriptions: [] } as unknown as vscode.ExtensionContext);
  const state = provider as unknown as { onWebviewMessage: (message: Record<string, unknown>) => Promise<void> };
  const before = configUpdates.length;
  recoveryNotices.length = 0;
  setTestLanguage("en");
  setInformationChoice(0);
  try {
    await state.onWebviewMessage({ type: "promptDesktopPluginSkill", text: "docx" });
    assert.match(recoveryNotices.at(-1)?.message ?? "", /docx/);
    assert.match(recoveryNotices.at(-1)?.message ?? "", /remembered/i);
    assert.deepEqual(configUpdates.slice(before), [{ key: "allowedDesktopPlugins", value: ["documents"], target: 1 }]);
    setInformationChoice(1);
    await state.onWebviewMessage({ type: "promptDesktopPluginSkill", text: "pdf" });
    assert.equal((provider as unknown as { pendingOpenSettings: string | null }).pendingOpenSettings, "enable-desktop-plugins");
  } finally {
    setInformationChoice(undefined);
    setTestLanguage("auto");
    recoveryNotices.length = 0;
    resetConfigValues();
    provider.dispose();
  }
});

test("the chat settings switch remembers whether desktop plugins start", async () => {
  const provider = new ZCodeViewProvider({ extensionUri: "file:///unused", extensionPath: "/unused", subscriptions: [] } as unknown as vscode.ExtensionContext);
  const state = provider as unknown as { onWebviewMessage: (message: Record<string, unknown>) => Promise<void> };
  const before = configUpdates.length;
  try {
    await state.onWebviewMessage({ type: "setDesktopPlugins", text: "documents", enabled: true });
    await state.onWebviewMessage({ type: "setDesktopPlugins", text: "documents", enabled: false });
    assert.deepEqual(configUpdates.slice(before), [
      { key: "allowedDesktopPlugins", value: ["documents"], target: 1 },
      { key: "allowedDesktopPlugins", value: [], target: 1 },
    ]);
  } finally {
    resetConfigValues();
    provider.dispose();
  }
});

test("concurrent plugin choices preserve each other and reject unknown plugins", async () => {
  const f = fixture();
  const before = configUpdates.length;
  try {
    await Promise.all([
      f.state.onWebviewMessage({ type: "setDesktopPlugins", text: "documents", enabled: true }),
      f.state.onWebviewMessage({ type: "setDesktopPlugins", text: "pdf", enabled: true }),
    ]);
    await f.state.onWebviewMessage({ type: "setDesktopPlugins", text: "unknown", enabled: true });
    assert.deepEqual(configUpdates.slice(before).map(update => update.value), [["documents"], ["documents", "pdf"]]);
  } finally { resetConfigValues(); f.provider.dispose(); }
});

test("unregistered plugin settings offer window reload without a session failure", async t => {
  const f = fixture();
  const original = workspace.getConfiguration.bind(workspace);
  t.mock.method(workspace, "getConfiguration", () => ({ ...original(), update: async () => {
    throw new Error("Unable to write to User Settings because zcode.allowedDesktopPlugins is not a registered configuration.");
  } }));
  recoveryNotices.length = 0;
  recoveryCalls.length = 0;
  setTestLanguage("en");
  setInformationChoice(0);
  try {
    await f.state.onWebviewMessage({ type: "setDesktopPlugins", text: "documents", enabled: true });
    assert.match(recoveryNotices.at(-1)?.message ?? "", /has not registered/);
    assert.ok(recoveryCalls.some(call => call.command === "workbench.action.reloadWindow"));
    assert.ok(!f.posted.some(message => message.type === "session_error"));
    assert.deepEqual(f.posted.find(message => message.type === "desktop_plugins")?.allowed, []);
  } finally { setInformationChoice(undefined); setTestLanguage("auto"); f.provider.dispose(); }
});

test("startup notifications describe the exact setting and include actionable buttons",()=>{
  const provider=new ZCodeViewProvider({extensionUri:"file:///unused",subscriptions:[]} as unknown as vscode.ExtensionContext);
  const state=provider as unknown as {showStartupError:(message:string)=>void};
  recoveryNotices.length=0;
  try {
    setTestLanguage("en");state.showStartupError("zcode.binaryPath does not exist");
    assert.match(recoveryNotices[0].message,/full path of resources\/glm\/zcode.cjs/);
    assert.deepEqual(recoveryNotices[0].items,["Set ZCode path","Open log","Ask the community"]);
  } finally {setTestLanguage("auto");recoveryNotices.length=0;provider.dispose();}
});


test("reasoning changes reject missing or foreign ownership and suppress stale failures", async () => {
  const f = fixture();
  const client = f.state.client as typeof f.state.client & {setThoughtLevel:(level:string)=>Promise<void>};
  const pending = deferred(); const calls:string[]=[];
  client.setThoughtLevel = async level => { calls.push(level); await pending.promise; };
  recoveryNotices.length = 0;
  await f.state.onWebviewMessage({type:"setThoughtLevel",thoughtLevel:"high"});
  await f.state.onWebviewMessage({type:"setThoughtLevel",sessionId:"B",viewGen:f.state.switchTicket,thoughtLevel:"high"});
  assert.deepEqual(calls, []);
  const operation = f.state.onWebviewMessage({type:"setThoughtLevel",sessionId:"A",viewGen:f.state.switchTicket,thoughtLevel:"low"});
  assert.deepEqual(calls, ["low"]);
  f.switchToB(); pending.reject(new Error("old failure")); await operation;
  assert.deepEqual(recoveryNotices, []);
  f.state.client.currentSessionId = "A";
  await f.state.onWebviewMessage({type:"setThoughtLevel",sessionId:"A",viewGen:f.state.switchTicket-1,thoughtLevel:"high"});
  assert.deepEqual(calls,["low"]);
  f.dispose();
});

test("a model QuickPick result belongs to the chat and switch generation that opened it", async () => {
  const f = fixture();
  const pick = deferred();
  const original = testWindow.showQuickPick;
  testWindow.showQuickPick = async () => pick.promise;
  const model = {providerId:"vendor",modelId:"model",providerName:"Vendor",kind:"openai-compatible",label:"Model",hasKey:true};
  f.state.picker = [model];
  const selected:unknown[]=[];
  (f.state as unknown as {selectModel:(...args:unknown[])=>Promise<void>}).selectModel = async (...args) => { selected.push(args); };
  try {
    const operation = (f.state as unknown as {quickSelectModel:()=>Promise<void>}).quickSelectModel();
    f.switchToB(); f.state.client.currentSessionId = "A";
    pick.resolve({m:model}); await operation;
    assert.deepEqual(selected, [], "returning to the same chat must not revive an old picker");
    testWindow.showQuickPick = async () => ({m:model});
    await (f.state as unknown as {quickSelectModel:()=>Promise<void>}).quickSelectModel();
    assert.deepEqual(selected, [["vendor","model"]]);
  } finally { testWindow.showQuickPick = original; }
});

test("local file link line ranges reach the editor while workspace containment still applies", async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"zcode-line-link-"));
  try {
    fs.writeFileSync(path.join(root,"source#draft.ts"),"first\nsecond\nthird\n");
    const f=fixture();(f.state as typeof f.state & {workspacePath:string}).workspacePath=root;
    recoveryCalls.length=0;
    await f.state.onWebviewMessage({type:"openMarkdownFile",sessionId:"A",path:"./source#draft.ts",line:2,endLine:3});
    const options=recoveryCalls.at(-1)?.args?.[1] as {selection:{start:{line:number};end:{line:number}}};
    assert.equal(options.selection.start.line,1);assert.equal(options.selection.end.line,2);
    const count=recoveryCalls.length;
    await f.state.onWebviewMessage({type:"openMarkdownFile",sessionId:"A",path:"../outside.ts",line:2});
    assert.equal(recoveryCalls.length,count);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test("edit rejection returns its attempt and command identity for draft-preserving recovery", async () => {
  const f=fixture();
  f.state.client.editUserQuery=async()=>{throw new Error("EDIT_FAILED");};
  await f.state.onWebviewMessage({type:"editLast",sessionId:"A",viewGen:f.state.switchTicket,editRequestId:"attempt",commandId:"submission",rowId:2,entityId:"question",text:"KEEP_EDIT"});
  assert.deepEqual(f.posted,[{type:"query_edit_rejected",sessionId:"A",viewGen:f.state.switchTicket,editRequestId:"attempt",commandId:"submission",entityId:"question",message:"EDIT_FAILED"}]);
  f.dispose();
});


for (const type of ["loadOlder", "loadThrough"]) test(`${type} failures have a retryable response without changing session status`, async () => {
  const f = fixture();
  Object.assign(f.state.client, { olderMessages: () => f.response.promise });
  const action = f.state.onWebviewMessage({ type, sessionId: "A", viewGen: f.state.switchTicket,
    requestId: "history-attempt", oldestId: "oldest", messageId: "target" });
  f.response.reject(new Error("Simulated page failure"));
  await action;
  assert.deepEqual(f.posted, [{ type: "history_load_failed", sessionId: "A", viewGen: f.state.switchTicket,
    requestId: "history-attempt", ...(type === "loadThrough" ? { jumpId: "target" } : {}), message: "Simulated page failure" }]);
  Object.assign(f.state.client, { olderMessages: async () => ({ items: [{ id: "earlier", role: "user", text: "EARLIER_TEXT" }], more: false }) });
  await f.state.onWebviewMessage({ type, sessionId: "A", viewGen: f.state.switchTicket,
    requestId: "history-retry", oldestId: "oldest", messageId: "target" });
  assert.deepEqual(f.posted.at(-1), { type: "historyOlder", sessionId: "A", viewGen: f.state.switchTicket,
    requestId: "history-retry", items: [{ id: "earlier", role: "user", text: "EARLIER_TEXT" }], more: false,
    ...(type === "loadThrough" ? { jumpId: "target" } : {}) });
  f.dispose();
});

test("history failures and success replies cannot reach a newly selected session", async () => {
  for (const fail of [false, true]) {
    const f = fixture();
    Object.assign(f.state.client, { olderMessages: () => f.response.promise });
    const action = f.state.onWebviewMessage({ type: "loadOlder", sessionId: "A", viewGen: f.state.switchTicket, oldestId: "oldest" });
    f.switchToB();
    if (fail) f.response.reject(new Error("Late failure"));
    else f.response.resolve({ items: [], more: true });
    await action;
    assert.deepEqual(f.posted, []);
    f.dispose();
  }
});

test("queue edit replies retain attempt ownership after a session switch", async () => {
  for (const fail of [false, true]) {
    const f = fixture();
    Object.assign(f.state.client, { editQueuedMessage: () => f.response.promise });
    const viewGen = f.state.switchTicket;
    f.handler({ type: "queueEdit", sessionId: "A", queueItemId: "item", text: "REPLACEMENT", requestId: "queue-attempt", viewGen });
    f.switchToB();
    if (fail) f.response.reject(new Error("Queue rejected"));
    else f.response.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.posted, [{ type: "queue_edit_result", sessionId: "A", queueItemId: "item",
      requestId: "queue-attempt", viewGen, ok: !fail, ...(fail ? { message: "Queue rejected" } : {}) }]);
    f.dispose();
  }
});


for (const control of ["mode", "thought"]) test(`failed ${control} changes restore full confirmed controls and suppress late failures`, async () => {
  for (const switchAway of [false, true]) {
    const f = fixture();
    const confirmed = { mode: "plan", baseMode: "build", planEnabled: true, thoughtEnabled: true,
      thoughtLevel: "low", thoughtLevels: [{ value: "low", label: "Low" }] };
    Object.assign(f.state.client, { confirmedControls: () => confirmed,
      setMode: () => f.response.promise, setThoughtLevel: () => f.response.promise });
    recoveryNotices.length = 0;
    const action = f.state.onWebviewMessage({ type: control === "mode" ? "setMode" : "setThoughtLevel",
      sessionId: "A", viewGen: f.state.switchTicket, mode: "yolo", thoughtLevel: "high" });
    if (switchAway) f.switchToB();
    f.response.reject(new Error("CONTROL_REJECTED"));
    await action;
    assert.deepEqual(f.posted, switchAway ? [] : [{ type: "session_controls", ...confirmed }]);
    assert.equal(recoveryNotices.length, switchAway ? 0 : 1);
    f.dispose();
  }
});

for (const phase of ["resolve", "switch"]) test(`model ${phase} failure restores the current model selection`, async () => {
  const f = fixture();
  const current = { providerId: "sample", modelId: "confirmed" };
  f.state.currentModel = { providerId: "sample", modelId: "pending-display" };
  Object.assign(f.state.client, { confirmedModel: () => current, isGenerating: () => false, setModel: async () => { throw new Error("MODEL_REJECTED"); } });
  f.state.resolveSessionModelRuntime = async () => {
    if (phase === "resolve") throw new Error("MODEL_RESOLUTION_REJECTED");
    return null;
  };
  f.state.pushModels = async () => { f.posted.push({ type: "models", current: f.state.currentModel }); };
  await (f.state as unknown as {selectModel:(provider: string, model: string) => Promise<void>}).selectModel("sample", "rejected");
  assert.deepEqual(f.posted, [{ type: "models", current }]);
  assert.deepEqual(f.state.currentModel, current);
  f.dispose();
});

for (const unavailable of [true, false]) test(`a send waiting for a failed model selection keeps the message (unavailable: ${unavailable})`, async () => {
  const f = fixture();
  const resolving = deferred();
  const checked = deferred();
  let sends = 0;
  Object.assign(f.state.client, {
    isGenerating: () => false,
    setModel: async () => { throw new Error("MODEL_REJECTED"); },
    sendMessage: async () => { sends++; },
  });
  f.state.resolveSessionModelRuntime = async () => {
    resolving.resolve();
    await checked.promise;
    return unavailable ? false : null;
  };
  const selection = f.selectModelFromView({ providerId: "sample", modelId: "target" });
  await resolving.promise;
  const message = { type: "send", sessionId: "A", text: "Keep this draft" };
  const sending = f.state.onWebviewMessage({ ...message, commandId: "waiting" });
  checked.resolve();
  await Promise.all([selection, sending]);
  assert.equal(sends, 0);
  const rejection = f.posted.find(item => item.type === "send_rejected");
  assert.equal(rejection?.commandId, "waiting");
  assert.equal(rejection?.text, message.text);

  await f.state.onWebviewMessage({ ...message, commandId: "manual-retry" });
  assert.equal(sends, 1, "a failed selection must not block a later explicit send");
});

test("a queued model remains provisional if the registry rejects it and the catalog cannot be read", async () => {
  const { f, providerId } = startPlanFixture();
  const confirmed = { providerId, modelId: "GLM-5.3-Flash" };
  const target = { providerId, modelId: "GLM-5.3" };
  const client = new ZCodeClient({
    binaryPath: "/unused", desktopAppVersion: null, workspacePath: "/unused", onEvent: () => {},
  });
  let generating = true;
  const attempts: string[] = [];
  Object.assign(client, {
    sessionId: "A",
    sessionReadable: true,
    sessionModel: confirmed,
    isGenerating: () => generating,
    sendRequest: async (method: string) => {
      attempts.push(method);
      if (method === "v4/command") return { status: "rejected", reasonCode: "provider.notInRegistry" };
      throw new Error("Session catalog unavailable");
    },
  });
  Object.assign(f.state, { client, currentModel: confirmed });
  f.state.resolveSessionModelRuntime = async () => null;

  await f.selectModelFromView(target);
  assert.deepEqual(f.state.pendingModel, { sessionId: "A", ...target });
  assert.deepEqual(f.posted.filter(message => message.type === "models").at(-1)?.current, target);
  assert.deepEqual(client.confirmedModel(), confirmed);
  assert.deepEqual(f.state.currentModel, confirmed);

  generating = false;
  attempts.length = 0;
  const state = f.state as unknown as { applyPendingModel: (client: ZCodeClient) => Promise<boolean> };
  assert.equal(await state.applyPendingModel(client), false);
  assert.ok(attempts.includes("v4/command"));
  assert.equal(attempts.at(-1), "session/read");
  assert.equal(f.state.pendingModel, null);
  assert.deepEqual(f.posted.filter(message => message.type === "models").at(-1)?.current, confirmed);
  assert.deepEqual(client.confirmedModel(), confirmed);
  f.dispose();
});

for (const outcome of ["accepted", "rejected"]) test(`a queued model switch ${outcome} by the server preserves a newer choice`, async () => {
  const { f, providerId } = startPlanFixture();
  const state = f.state as unknown as {
    applyPendingModel: (client: unknown) => Promise<boolean>;
    context: { workspaceState: { update?: unknown } };
  };
  state.context.workspaceState.update = async () => {};
  const confirmed = { providerId, modelId: "GLM-5.3-Flash" };
  const first = { providerId, modelId: "GLM-5.3" };
  const latest = { providerId: "another-provider", modelId: "another-model" };
  const started = deferred();
  const response = deferred();
  const attempted: unknown[][] = [];
  Object.assign(f.state.client, {
    confirmedModel: () => confirmed,
    isGenerating: () => true,
    readAvailableModels: async () => ({ available: [], known: false }),
    setModel: async (...args: unknown[]) => {
      attempted.push(args);
      if (attempted.length !== 1) return;
      started.resolve();
      await response.promise;
    },
  });
  f.state.currentModel = confirmed;
  f.state.resolveSessionModelRuntime = async () => null;
  await f.selectModelFromView(first);
  const applying = state.applyPendingModel(f.state.client);
  await started.promise;
  await f.selectModelFromView(latest);
  if (outcome === "accepted") response.resolve();
  else response.reject(Object.assign(new Error("registry rejection"), { reasonCode: "provider.notInRegistry" }));
  assert.equal(await applying, outcome === "accepted");
  assert.deepEqual(f.state.pendingModel, { sessionId: "A", ...latest });
  assert.deepEqual(f.state.currentModel, outcome === "accepted" ? first : confirmed);
  assert.equal(await state.applyPendingModel(f.state.client), true);
  assert.equal(f.state.pendingModel, null);
  assert.deepEqual(attempted, [[first.providerId, first.modelId], [latest.providerId, latest.modelId]]);
});

test("send admits the message before a later direct model selection can apply", async () => {
  const { f, providerId } = startPlanFixture();
  const first = { providerId, modelId: "GLM-5.3" };
  const latest = { providerId: "another-provider", modelId: "another-model" };
  const checking = deferred();
  const resume = deferred();
  const admitting = deferred();
  const admit = deferred();
  const operations: string[] = [];
  let generating = true;
  let actual = { providerId, modelId: "GLM-5.3-Flash" };
  Object.assign(f.state.client, {
    isGenerating: () => generating,
    confirmedModel: () => actual,
    readAvailableModels: async () => ({ available: [], known: false }),
    setModel: async (providerId: string, modelId: string) => {
      actual = { providerId, modelId };
      operations.push(`switch:${modelId}`);
    },
    sendMessage: async () => {
      operations.push(`send:${actual.modelId}`);
      admitting.resolve();
      await admit.promise;
    },
  });
  f.state.currentModel = actual;
  const state = f.state as unknown as { context: { workspaceState: { update?: unknown } } };
  state.context.workspaceState.update = async () => {};
  f.state.resolveSessionModelRuntime = async model => {
    if (model.modelId === first.modelId) {
      checking.resolve();
      await resume.promise;
    }
    return null;
  };

  await f.selectModelFromView(first);
  generating = false;
  const send = f.state.onWebviewMessage({ type: "send", sessionId: "A", text: "test message" });
  await checking.promise;
  const nextPick = f.selectModelFromView(latest);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(operations, []);
  resume.resolve();
  await admitting.promise;
  assert.deepEqual(operations, [`switch:${first.modelId}`, `send:${first.modelId}`]);
  admit.resolve();
  await Promise.all([send, nextPick]);
  assert.deepEqual(operations, [`switch:${first.modelId}`, `send:${first.modelId}`, `switch:${latest.modelId}`]);
  assert.deepEqual(f.state.currentModel, latest);
});

test("loading older session pages exposes active sessions hidden behind archived records", async () => {
  const f = fixture();
  const state = f.provider as unknown as {
    client: {listSessionsPage:(archived:boolean,limit:number)=>Promise<{sessions:Array<{sessionId:string;title:string;archivedAt?:number}>;hasMore:boolean}>};
    refreshSessions:(archived?:boolean,startupList?:unknown,visible?:boolean,more?:boolean)=>Promise<void>;
    sessionListLimit:number;
  };
  const archived = Array.from({length:80},(_,i)=>({sessionId:`archived-${i}`,title:`Old ${i}`,archivedAt:1}));
  const active = {sessionId:"older-active",title:"Older active conversation"};
  const limits:number[]=[];
  state.client.listSessionsPage=async(_archived,limit)=>{limits.push(limit);return {sessions:limit===80?archived:[...archived,active],hasMore:limit===80};};
  await state.refreshSessions(false,undefined,true);
  assert.deepEqual(f.posted.at(-1)?.sessions,[]);
  assert.equal(f.posted.at(-1)?.hasMore,true);
  await f.state.onWebviewMessage({type:"listSessions",listVisible:true,loadMore:true});
  assert.deepEqual(limits,[80,160]);
  assert.deepEqual((f.posted.at(-1)?.sessions as Array<{sessionId:string}>).map(session=>session.sessionId),[active.sessionId]);
  assert.deepEqual(f.posted.at(-1)?.referenceSessions,[active]);
  assert.equal(f.posted.at(-1)?.hasMore,false);
  await state.refreshSessions(false,undefined,true);
  assert.equal(limits.at(-1),160,"a refresh must not silently truncate an expanded list");
});

test("failed load-more retains its page and workspace changes reset the limit", async () => {
  const f=fixture();
  const state=f.provider as unknown as {
    client:{listSessionsPage:(archived:boolean,limit:number)=>Promise<{sessions:Array<{sessionId:string;title:string}>;hasMore:boolean}>};
    refreshSessions:(archived?:boolean,startupList?:unknown,visible?:boolean,more?:boolean)=>Promise<void>;
    sessionListLimit:number;adoptWorkspace:(path:string)=>void;
  };
  state.adoptWorkspace("/project-a");
  const cached={sessionId:"cached",title:"Existing chat"};
  state.client.listSessionsPage=async()=>({sessions:[cached],hasMore:true});
  await state.refreshSessions(false,undefined,true);
  state.client.listSessionsPage=async()=>{throw Error("temporarily unavailable");};
  await state.refreshSessions(false,undefined,true,true);
  assert.equal(state.sessionListLimit,80);
  assert.equal(f.posted.at(-1)?.notice,"stale");
  assert.equal(f.posted.at(-1)?.hasMore,true);
  assert.deepEqual((f.posted.at(-1)?.sessions as Array<{sessionId:string}>).map(session=>session.sessionId),[cached.sessionId]);
  state.adoptWorkspace("/project-b");
  assert.equal(state.sessionListLimit,80);
  assert.deepEqual(f.posted.at(-1)?.sessions,[]);
});

test("quick switch can load past a page consisting only of archived sessions", async t => {
  const f=fixture();
  const state=f.provider as unknown as {client:{listSessionsPage:(archived:boolean,limit:number)=>Promise<{sessions:Array<{sessionId:string;title:string;archivedAt?:number}>;hasMore:boolean}>}};
  state.client.listSessionsPage=async(_archived,limit)=>({sessions:limit===80?[{sessionId:"old",title:"Archived",archivedAt:1}]:[{sessionId:"active",title:"Active"}],hasMore:limit===80});
  t.mock.method(testWindow,"showQuickPick",async (items: Array<{sessionId?:string;loadMore?:boolean}>)=>items[0]);
  const selected:string[]=[];
  t.mock.method(f.provider as unknown as {switchSession:(id:string)=>Promise<void>},"switchSession",async (id:string)=>{selected.push(id);});
  await f.provider.quickSwitchSession();
  assert.deepEqual(selected,["active"]);
});

test("a rejected slow-startup guidance action reports failure instead of escaping its caller", async () => {
  const f=fixture();
  const state=f.provider as unknown as {finishTiming:(timing:{dispose:()=>void;snapshot:()=>Record<string,string|number>})=>void;offerDefenderExclusion:()=>Promise<void>};
  Object.assign(f.state.client,{clearTiming:()=>{}});
  const descriptor=Object.getOwnPropertyDescriptor(process,"platform")!;
  Object.defineProperty(process,"platform",{value:"win32"});
  recoveryNotices.length=0;
  state.offerDefenderExclusion=async()=>{throw Error("CLIPBRD_E_CANT_OPEN");};
  try {
    state.finishTiming({dispose(){},snapshot:()=>({kind:"open","session/resume":21000})});
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(recoveryNotices.some(notice=>notice.message.includes("启动提示操作未完成")));
  }finally{Object.defineProperty(process,"platform",descriptor);}
});

test("a superseded foreground page still completes when its hidden replacement fails", async () => {
  const f=fixture();
  const state=f.provider as unknown as {
    client:{listSessions:()=>Promise<unknown[]>;listSessionsPage:()=>Promise<{sessions:Array<{sessionId:string;title:string}>;hasMore:boolean}>};
    refreshSessions:(archived?:boolean,startupList?:unknown,visible?:boolean,more?:boolean)=>Promise<void>;
  };
  state.client.listSessionsPage=async()=>({sessions:[{sessionId:"A",title:"Cached"}],hasMore:true});
  await state.refreshSessions(false,undefined,true);
  let release!:(page:{sessions:Array<{sessionId:string;title:string}>;hasMore:boolean})=>void;
  state.client.listSessionsPage=()=>new Promise(resolve=>{release=resolve;});
  const more=f.state.onWebviewMessage({type:"listSessions",listVisible:true,loadMore:true,requestId:"foreground-more"});
  state.client.listSessions=async()=>{throw Error("hidden refresh failed");};
  await state.refreshSessions(false);
  release({sessions:[{sessionId:"late",title:"Stale page"}],hasMore:false});
  await more;
  assert.equal(f.posted.filter(message=>message.type==="sessions").length,1,"a hidden failure or obsolete page replaced cached rows");
  assert.deepEqual(f.posted.at(-1),{type:"session_list_complete",requestId:"foreground-more"});
});


test("model selections serialize delayed resolution and switching in selection order", async () => {
  const f = fixture();
  const first = deferred(), second = deferred(), switching = deferred();
  const resolved: string[] = [], switched: string[] = [];
  Object.assign(f.state.client, { isGenerating: () => false, setModel: async (_provider: string, model: string) => {
    switched.push(model);
    if (model === "first") await switching.promise;
  } });
  f.state.resolveSessionModelRuntime = async model => {
    resolved.push(model.modelId);
    await (model.modelId === "first" ? first : second).promise;
    return null;
  };
  f.state.pushModels = async () => {};
  const select = f.state as unknown as { selectModel(provider: string, model: string): Promise<void> };
  const a = select.selectModel("sample", "first");
  const b = select.selectModel("sample", "second");
  second.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(resolved, ["first"]);
  assert.deepEqual(switched, []);
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(switched, ["first"]);
  assert.deepEqual(resolved, ["first"]);
  switching.resolve();
  await Promise.all([a, b]);
  assert.deepEqual(switched, ["first", "second"]);
  assert.deepEqual(f.state.currentModel, { providerId: "sample", modelId: "second" });
});

test("quota adapters read user settings and only allow packaged hosts for missing desktop base URLs", async t => {
  const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(manifest.contributes.configuration.properties["zcode.quotaAdapters"].scope, "window",
    "application scope would ignore quota adapters stored in non-default VS Code profiles");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-quota-scope-"));
  t.mock.method(nodeOs, "homedir", () => home);
  t.after(() => { setConfigInspection("quotaAdapters", undefined); fs.rmSync(home, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(home, ".zcode", "v2"), { recursive: true });
  fs.writeFileSync(path.join(home, ".zcode", "v2", "config.json"), JSON.stringify({
    provider: Object.fromEntries(["deepseek", "moonshot-kimi", "custom/global"].map(provider => [provider, { options: { apiKey: "TEST-ONLY-KEY" } }])),
  }));
  const workspaceOnly = {
    id: "workspace-only", providerId: "custom/workspace", displayName: "Workspace",
    endpoint: "https://quota.example.test/usage", auth: "none",
    fields: [{ label: "Quota", remainingCountPath: "/remaining" }],
  };
  const globalOnly = { ...workspaceOnly, id: "global-only", providerId: "custom/global", displayName: "Global",
    auth: "bearer", apiKeySource: "zcode", providerBaseURL: "https://quota.example.test" };
  setConfigInspection("quotaAdapters", { workspaceValue: [workspaceOnly], globalValue: [globalOnly], defaultValue: [] });
  const mixed = configuredQuotaAdapters();
  assert.ok(mixed.some(item => item.providerId === "custom/global"));
  assert.equal(mixed.some(item => item.providerId === "custom/workspace"), false);
  const otherProfile = { ...globalOnly, id: "profile-other", providerId: "custom/profile-other" };
  setConfigInspection("quotaAdapters", { globalValue: [otherProfile], workspaceValue: [workspaceOnly] });
  const other = configuredQuotaAdapters();
  assert.ok(other.some(item => item.providerId === "custom/profile-other"));
  assert.equal(other.some(item => item.providerId === "custom/global" || item.providerId === "custom/workspace"), false);
  setConfigInspection("quotaAdapters", { workspaceValue: [workspaceOnly], workspaceFolderValue: [workspaceOnly], defaultValue: [] });
  assert.equal(configuredQuotaAdapters().some(item => item.providerId === "custom/workspace"), false);
  const credential = await readConfiguredProviderApiKey("deepseek");
  assert.equal(credential?.apiKey, "TEST-ONLY-KEY");
  assert.equal(credential?.baseURL, undefined);
  const https = require("https") as typeof import("https");
  const targets: string[] = [];
  t.mock.method(https, "request", (url: URL) => { targets.push(url.origin); throw new Error("fixture stops request"); });
  setConfigInspection("quotaAdapters", { globalValue: [globalOnly] });
  const context = { secrets: { get: async () => { throw new Error("secret storage"); } } } as never;
  assert.equal(await fetchConfiguredProviderQuota(context, "custom/global"), null);
  assert.deepEqual(targets, []);
  await assert.rejects(fetchConfiguredProviderQuota(context, "deepseek"), /request-failed/);
  await assert.rejects(fetchConfiguredProviderQuota(context, "moonshot-kimi"), /request-failed/);
  assert.deepEqual(targets, ["https://api.deepseek.com", "https://api.moonshot.cn"]);
});

test("trusted workspaces keep their own opened directory overrides across projects", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-workspace-path-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const first = path.join(directory, "first");
  const second = path.join(directory, "second");
  const nested = path.join(first, "nested");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(second);
  const folders = [first, second].map(fsPath => ({ uri: { fsPath } }));
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({ globalValue: directory, workspaceValue: second }) }, folders, true), { path: second });
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({ globalValue: directory, workspaceValue: "nested" }) }, folders, true), { path: fs.realpathSync(nested) });
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({ workspaceValue: second }) }, folders, false), { blocked: true });
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({ globalValue: directory, workspaceValue: "" }) }, folders, true), { path: first });
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({ globalValue: directory, workspaceValue: directory }) }, folders, true), { path: directory });
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({ globalValue: second, workspaceValue: directory }) }, folders, true), { blocked: true });
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({ globalValue: second }) }, undefined, true), { path: second });
  assert.deepEqual(resolveStartupWorkspacePath({ inspect: () => ({}) }, undefined, true), { path: "" });
});

test("workspace paths reject escaping symlinks while retaining an explicitly opened root alias", t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-workspace-links-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, "root");
  const nested = path.join(root, "nested");
  const external = path.join(directory, "root-external");
  const rootAlias = path.join(directory, "alias");
  const nestedAlias = path.join(root, "nested-link");
  const escape = path.join(root, "escape");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(external);
  fs.symlinkSync(root, rootAlias, linkType);
  fs.symlinkSync(external, escape, linkType);
  fs.symlinkSync(nested, nestedAlias, linkType);
  fs.writeFileSync(path.join(root, "file.txt"), "fixture");
  const resolve = (workspaceValue: string) => resolveStartupWorkspacePath({ inspect: () => ({ workspaceValue }) }, [{ uri: { fsPath: rootAlias } }], true);
  assert.deepEqual(resolve(rootAlias), { path: rootAlias });
  assert.deepEqual(resolve(nestedAlias), { path: fs.realpathSync(nested) });
  for (const entry of [escape, external, "escape", "../root-external", "not-found", "file.txt"]) {
    assert.deepEqual(resolve(entry), { blocked: true }, entry);
  }
});

test("startup blocks an external project path without switching directories and offers User Settings", async () => {
  const f = fixture();
  const state = f.state as typeof f.state & { startZCodeInner: () => Promise<void>; workspacePath: string };
  Object.assign(state.client, { clearTiming() {} });
  const previous = workspace.workspaceFolders;
  workspace.workspaceFolders = [{ uri: { fsPath: path.join(os.tmpdir(), "opened") } }];
  setConfigInspection("workspacePath", { workspaceValue: path.join(os.tmpdir(), "not-opened") });
  try {
    await state.startZCodeInner();
    assert.equal(state.workspacePath, "");
    assert.ok(f.posted.some(message => message.type === "workspace_required" && message.pathBlocked === true));
    assert.equal(f.posted.some(message => JSON.stringify(message).includes(os.homedir())), false);
    f.handler({ type: "openWorkspacePathSettings" });
    assert.equal(recoveryCalls.at(-1)?.command, "workbench.action.openGlobalSettings");
  } finally {
    workspace.workspaceFolders = previous;
    setConfigInspection("workspacePath", undefined);
  }
});

test("editing an invalid or unchanged workspace path leaves the active session connected", async t => {
  const f = fixture();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-workspace-restart-"));
  const first = path.join(directory, "first");
  const second = path.join(directory, "second");
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  const previous = workspace.workspaceFolders;
  workspace.workspaceFolders = [first, second].map(fsPath => ({ uri: { fsPath } }));
  t.after(() => {
    workspace.workspaceFolders = previous;
    setConfigInspection("workspacePath", undefined);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  Object.assign(f.provider, { workspacePath: first });
  const restart = t.mock.method(f.provider, "restart", async () => {});
  const warn = t.mock.method(testWindow, "showWarningMessage", async () => undefined);
  setConfigInspection("workspacePath", { workspaceValue: directory });
  await f.provider.applyWorkspacePathSetting();
  assert.equal(warn.mock.callCount(), 1);
  setConfigInspection("workspacePath", { workspaceValue: first });
  await f.provider.applyWorkspacePathSetting();
  assert.equal(restart.mock.callCount(), 0);
  setConfigInspection("workspacePath", { workspaceValue: second });
  await f.provider.applyWorkspacePathSetting();
  assert.equal(restart.mock.callCount(), 1);
});

test("directory watch retries and dispose does not close an already closed watcher", () => {
  const events: string[] = [];
  let onError: (error: unknown) => void = () => {};
  let exists = false;
  const handle = createRetryingDirectoryWatch({
    exists: () => exists,
    watch: (report) => {
      events.push("watch");
      onError = report;
      return { close() { events.push("close"); if (events.filter(item => item === "close").length > 1) throw new Error("closed twice"); } };
    },
    schedule: (run) => { events.push("retry"); return { cancel() { events.push("cancel"); void run; } }; },
    log: () => events.push("log"),
  });
  assert.deepEqual(events, ["retry"]);
  handle.dispose();
  assert.deepEqual(events, ["retry", "cancel"]);
  exists = true;
  let failed = false;
  const started = createRetryingDirectoryWatch({
    exists: () => true,
    watch: (report) => {
      onError = report;
      return { close() { if (failed) throw new Error("closed twice"); failed = true; } };
    },
    schedule: () => ({ cancel() {} }),
    log: () => {},
  });
  onError(new Error("watch failed"));
  started.dispose();
  assert.equal(failed, true);
});

test("directory watch rebinds when the directory inode is replaced or deleted and recreated", () => {
  const events: string[] = [];
  let identity: string | undefined = "1:100";
  let retryRun: (() => void) | undefined;
  let intervalRun: (() => void) | undefined;
  const handle = createRetryingDirectoryWatch({
    exists: () => identity !== undefined,
    identity: () => identity,
    watch: () => {
      events.push(`watch:${identity}`);
      return { close() { events.push("close"); } };
    },
    schedule: (run) => {
      retryRun = run;
      events.push("retry");
      return { cancel() { events.push("cancel-retry"); } };
    },
    scheduleInterval: (run) => {
      intervalRun = run;
      return { cancel() { events.push("cancel-interval"); } };
    },
    onRebind: () => events.push("rebind"),
    log: () => events.push("log"),
  });
  assert.deepEqual(events, ["watch:1:100"]);
  // Directory replaced in place with a new inode: immediately rebinds and notifies.
  identity = "1:200";
  intervalRun?.();
  assert.deepEqual(events, ["watch:1:100", "cancel-interval", "close", "watch:1:200", "rebind"]);
  // Directory removed, then recreated later: retries until back, then rebinds and notifies.
  identity = undefined;
  intervalRun?.();
  assert.equal(events.at(-1), "retry");
  identity = "1:300";
  retryRun?.();
  assert.deepEqual(events.slice(-2), ["watch:1:300", "rebind"]);
  handle.dispose();
});

test("disposeClient broadcasts disconnected status during restarts but not on provider dispose", () => {
  const f = fixture();
  const state = f.provider as unknown as { disposeClient: () => void };
  f.posted.length = 0;
  state.disposeClient();
  assert.deepEqual(
    f.posted.filter(m => m.type === "status"),
    [{ type: "status", status: "disconnected", sessionId: "A" }],
    "active client teardown should notify webview to clear stale state",
  );

  // Provider teardown sets disposed=true first and must not post to a tearing-down view.
  const f2 = fixture();
  f2.posted.length = 0;
  f2.provider.dispose();
  assert.equal(f2.posted.some(m => m.type === "status" && m.status === "disconnected"), false);
});

test("showChromeSettings waits until the webview signals ready before posting", async () => {
  const f = fixture();
  const state = f.state as typeof f.state & {
    view: unknown;
    contextViewReady: boolean;
    startZCode: () => Promise<void>;
  };
  state.view = { webview: { postMessage: (msg: { type: string }) => f.posted.push(msg) } };
  state.client = null as unknown as typeof state.client;
  state.contextViewReady = false;
  state.startZCode = async () => {};
  f.provider.showChromeSettings("language");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.posted.some(m => m.type === "openSettings"), false);
  await f.state.onWebviewMessage({ type: "ready" });
  assert.deepEqual(f.posted.find(m => m.type === "openSettings"), { type: "openSettings", focus: "language" });
});

test("pushSessionState replays live state on forceHistory and recovers dead clients", async () => {
  const f = fixture();
  let replayed = 0;
  Object.assign(f.state.client, {
    viewChanging: false,
    isAlive: true,
    loadHistory: async () => ({ items: [], truncated: false }),
    endViewChange: () => {},
    replayLiveState: () => { replayed++; },
    emitSessionControls: async () => {},
    listSessionsPage: async () => ({ sessions: [], hasMore: false }),
  });
  await f.state.pushSessionState({ forceHistory: true });
  assert.equal(replayed, 1);

  const restarts: Array<Record<string, unknown>> = [];
  (f.state as typeof f.state & { startZCode: (opts?: Record<string, unknown>) => Promise<void> }).startZCode = async (opts = {}) => {
    restarts.push(opts);
  };
  Object.assign(f.state.client, { isAlive: false, sessionAttached: false });
  await f.provider.newSession();
  await (f.provider as unknown as { switchSession: (id: string) => Promise<void> }).switchSession("B");
  assert.deepEqual(restarts, [
    { createNew: true, resetClient: true },
    { resumeSessionId: "B", resetClient: true },
  ]);
});

test("settleStartupLogin persists and reuses explicit API-key recovery models across reloads", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-recovery-persist-"));
  const originalHome = nodeOs.homedir;
  nodeOs.homedir = () => root;
  t.after(() => {
    nodeOs.homedir = originalHome;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const dir = path.join(root, ".zcode/v2");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: { bigmodel: { kind: "start-plan" } },
  }));
  fs.writeFileSync(path.join(dir, "credentials.json"), "{}");
  const writeProviders = (includeCustom: boolean) => {
    fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
      providerConfigRules: { providerRules: [
        ...(includeCustom ? [{
          providerId: "custom-ok",
          providerName: "Custom OK",
          config: {
            access: { type: "api-key", apiKey: "TEST-CUSTOM" },
            api: { type: "openai-chat-completions", baseUrl: "https://custom.example.test" },
            modelOrder: ["custom-model"],
          },
        }] : []),
        {
          providerId: "other-paid",
          providerName: "Other Paid",
          config: {
            access: { type: "api-key", apiKey: "TEST-OTHER" },
            api: { type: "openai-chat-completions", baseUrl: "https://other.example.test" },
            modelOrder: ["other-model"],
          },
        },
      ] },
    } }));
  };
  writeProviders(true);

  const globalStore = new Map<string, unknown>();
  const makeView = () => {
    const p = new ZCodeViewProvider({
      extensionUri: "file:///unused",
      extensionPath: "/unused",
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => {} },
      globalState: {
        get: (key: string) => globalStore.get(key),
        update: async (key: string, value: unknown) => {
          if (value === undefined) globalStore.delete(key);
          else globalStore.set(key, value);
        },
      },
    } as unknown as vscode.ExtensionContext);
    t.after(() => p.dispose());
    return p as unknown as {
      recoveringAccountPlan: boolean;
      setResolvedRuntime: (runtime: ResolvedRuntime) => void;
      showLoginSetup: (result: import("./desktop").ResolveResult) => void;
      settleStartupLogin: (
        request: Record<string, unknown>,
        recoveryContext?: {
          newSessionDefault?: { providerId: string; modelId: string };
          rememberedModel?: { providerId: string; modelId: string };
          allowPersistedRecovery?: boolean;
        }
      ) => Promise<import("./desktop").ResolveResult>;
    };
  };

  const deniedRequest = {
    appVersion: "4.2.0",
    personalPlanEntitlement: async () => false,
    startPlanAccess: async () => "unavailable" as const,
  };

  // 1. Reuses newSessionDefault when desktop plan is unavailable and persists recovery model.
  const view1 = makeView();
  const r1 = await view1.settleStartupLogin(deniedRequest, {
    newSessionDefault: { providerId: "custom-ok", modelId: "custom-model" },
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.runtime?.providerId, "custom-ok");
  assert.equal(r1.runtime?.modelId, "custom-model");
  assert.equal(view1.recoveringAccountPlan, true);
  assert.deepEqual(globalStore.get("zcode.planRecoveryModel"), { providerId: "custom-ok", modelId: "custom-model" });

  // 2. Across reload (fresh view), persisted recovery model is reused even without newSessionDefault.
  const view2 = makeView();
  const r2 = await view2.settleStartupLogin(deniedRequest, { allowPersistedRecovery: true });
  assert.equal(r2.ok, true);
  assert.equal(r2.runtime?.providerId, "custom-ok");
  assert.equal(view2.recoveringAccountPlan, true);

  // 3. Removing the persisted recovery provider fails loudly instead of falling back to another paid provider.
  writeProviders(false);
  const view3 = makeView();
  const r3 = await view3.settleStartupLogin(deniedRequest, { allowPersistedRecovery: true });
  assert.equal(r3.ok, false);
  assert.equal(r3.planUnavailable, true);
  view3.showLoginSetup(r3);
  assert.equal(globalStore.has("zcode.planRecoveryModel"), false);

  // 4. Reuses rememberedModel from the workspace session if available.
  const r4 = await view3.settleStartupLogin(deniedRequest, {
    rememberedModel: { providerId: "other-paid", modelId: "other-model" },
  });
  assert.equal(r4.ok, true);
  assert.equal(r4.runtime?.providerId, "other-paid");
  assert.deepEqual(globalStore.get("zcode.planRecoveryModel"), { providerId: "other-paid", modelId: "other-model" });

  // 5. Restoring an account plan clears recoveringAccountPlan and persisted recovery model.
  view3.setResolvedRuntime({
    providerId: "account:bigmodel-individual-coding-plan",
    providerName: "Coding Plan",
    modelId: "GLM-5.4",
    models: { "GLM-5.4": {} },
    kind: "anthropic",
    apiKey: "TEST-PAT",
    baseURL: "https://example.test",
    source: "desktop-personal-oauth",
  });
  assert.equal(view3.recoveringAccountPlan, false);
  assert.equal(globalStore.has("zcode.planRecoveryModel"), false);
});

test("single-file rewind restores one modified file and reports its revert", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-rewind-file-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "a.ts");
  fs.writeFileSync(file, "after\n");
  const f = fixture();
  t.after(f.dispose);
  (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
  const client = f.state.client as unknown as { conversationFileChanges: () => Promise<unknown>; conversationFileRewindPreview: () => Promise<unknown> };
  client.conversationFileChanges = async () => [{
    path: "a.ts", additions: 1, deletions: 1,
    patches: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-before", "+after"] }],
  }];
  client.conversationFileRewindPreview = async () => ({
    canApply: true, safeFiles: [{ path: "a.ts", action: "restore" }], unsafeFiles: [], ignoredFiles: [],
  });
  await f.state.onWebviewMessage({ type: "rewindFile", sessionId: "A", rowId: 3, entityId: "turn-A", turnId: "turn-A", path: "a.ts" });
  assert.equal(fs.readFileSync(file, "utf8"), "before\n");
  assert.deepEqual(f.posted.filter(message => message.type === "file_reverted"), [
    { type: "file_reverted", sessionId: "A", turnId: "turn-A", path: "a.ts" },
  ]);
});

test("single-file rewind deletes files the turn created", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-rewind-create-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "created.ts");
  fs.writeFileSync(file, "created\n");
  const f = fixture();
  t.after(f.dispose);
  (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
  const client = f.state.client as unknown as { conversationFileChanges: () => Promise<unknown>; conversationFileRewindPreview: () => Promise<unknown> };
  client.conversationFileChanges = async () => [{
    path: "created.ts", additions: 1, deletions: 0,
    patches: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ["+created"] }],
  }];
  client.conversationFileRewindPreview = async () => ({
    canApply: true, safeFiles: [{ path: "created.ts", action: "delete" }], unsafeFiles: [], ignoredFiles: [],
  });
  await f.state.onWebviewMessage({ type: "rewindFile", sessionId: "A", rowId: 3, entityId: "turn-A", turnId: "turn-A", path: "created.ts" });
  assert.equal(fs.existsSync(file), false);
  assert.equal(f.posted.some(message => message.type === "file_reverted"), true);
});

test("single-file rewind deletes empty files the turn created without a preview", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-rewind-empty-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "empty.txt");
  fs.writeFileSync(file, "");
  const f = fixture();
  t.after(f.dispose);
  (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
  const client = f.state.client as unknown as { conversationFileChanges: () => Promise<unknown>; conversationFileRewindPreview: () => Promise<unknown> };
  client.conversationFileChanges = async () => [{
    path: "empty.txt", additions: 0, deletions: 0, patches: [],
  }];
  client.conversationFileRewindPreview = async () => { throw new Error("unsupported"); };
  await f.state.onWebviewMessage({ type: "rewindFile", sessionId: "A", rowId: 3, entityId: "turn-A", turnId: "turn-A", path: "empty.txt" });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(f.posted.filter(message => message.type === "file_reverted"), [
    { type: "file_reverted", sessionId: "A", turnId: "turn-A", path: "empty.txt" },
  ]);
});

test("unified rewind after a per-file revert restores only the remaining files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-rewind-remaining-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const modified = path.join(root, "a.ts");
  const empty = path.join(root, "empty.txt");
  const already = path.join(root, "done.ts");
  fs.writeFileSync(modified, "after\n");
  fs.writeFileSync(empty, "");
  fs.writeFileSync(already, "before\n");
  const f = fixture();
  t.after(f.dispose);
  (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
  let backendRewinds = 0;
  const client = f.state.client as unknown as {
    conversationFileChanges: () => Promise<unknown>;
    conversationFileRewindPreview: () => Promise<unknown>;
    rewindTurnFiles: () => Promise<void>;
  };
  client.rewindTurnFiles = async () => { backendRewinds++; };
  client.conversationFileChanges = async () => [{
    path: "a.ts", additions: 1, deletions: 1,
    patches: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-before", "+after"] }],
  }, {
    path: "empty.txt", additions: 0, deletions: 0, patches: [],
  }, {
    path: "done.ts", additions: 1, deletions: 1,
    patches: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-before", "+after"] }],
  }];
  client.conversationFileRewindPreview = async () => ({
    canApply: true,
    safeFiles: [
      { path: "a.ts", action: "restore" },
      { path: "empty.txt", action: "delete" },
    ],
    unsafeFiles: [{ path: "done.ts", reason: "external_modified" }],
    ignoredFiles: [],
  });
  await f.state.onWebviewMessage({
    type: "rewindFiles", sessionId: "A", rowId: 8, entityId: "turn-A", turnId: "turn-A", skipPaths: ["done.ts"],
  });
  assert.equal(backendRewinds, 0);
  assert.equal(fs.readFileSync(modified, "utf8"), "before\n");
  assert.equal(fs.existsSync(empty), false);
  assert.equal(fs.readFileSync(already, "utf8"), "before\n");
  assert.deepEqual(f.posted.filter(message => message.type === "files_reverted"), [
    { type: "files_reverted", sessionId: "A", turnId: "turn-A", paths: ["a.ts", "empty.txt"] },
  ]);
  assert.equal(f.posted.some(message => message.type === "toast" && String(message.text).includes("已撤销")), true);
});

test("single-file rewind refuses files changed by another operation", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-rewind-stale-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "a.ts");
  fs.writeFileSync(file, "external\n");
  const f = fixture();
  t.after(f.dispose);
  (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
  const client = f.state.client as unknown as { conversationFileChanges: () => Promise<unknown>; conversationFileRewindPreview: () => Promise<unknown> };
  client.conversationFileChanges = async () => [{
    path: "a.ts", additions: 1, deletions: 1,
    patches: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-before", "+after"] }],
  }];
  client.conversationFileRewindPreview = async () => ({
    canApply: true, safeFiles: [{ path: "a.ts", action: "restore" }], unsafeFiles: [], ignoredFiles: [],
  });
  await f.state.onWebviewMessage({ type: "rewindFile", sessionId: "A", rowId: 3, entityId: "turn-A", turnId: "turn-A", path: "a.ts" });
  assert.equal(fs.readFileSync(file, "utf8"), "external\n");
  assert.equal(f.posted.some(message => message.type === "file_reverted"), false);
  assert.equal(f.posted.some(message => message.type === "toast"), true);
});

test("model initials-only setting updates the configuration and pushes webview state", async t => {
  const f = fixture();
  t.after(f.dispose);
  const state = f.state as unknown as { onWebviewMessage: (message: unknown) => Promise<void> };
  const before = configUpdates.length;
  await state.onWebviewMessage({ type: "setModelInitialsOnly", enabled: true });
  assert.deepEqual(configUpdates.slice(before), [{ key: "modelInitialsOnly", value: true, target: 1 }]);
  assert.deepEqual(f.posted.filter(message => message.type === "model_initials_only").at(-1), { type: "model_initials_only", enabled: true });
  await state.onWebviewMessage({ type: "setModelInitialsOnly", enabled: false });
  assert.deepEqual(configUpdates.slice(before + 1), [{ key: "modelInitialsOnly", value: false, target: 1 }]);
  assert.deepEqual(f.posted.filter(message => message.type === "model_initials_only").at(-1), { type: "model_initials_only", enabled: false });
  await state.onWebviewMessage({ type: "setModelInitialsOnly", enabled: "yes" });
  assert.equal(configUpdates.length, before + 2);
});

test("per-file rewind persists reverted paths for session_ready replay and ignores concurrent rewind requests", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-rewind-persist-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "a.ts");
  fs.writeFileSync(file, "after\n");
  const f = fixture();
  t.after(f.dispose);
  const store = new Map<string, unknown>();
  Object.assign((f.state as unknown as { context: { workspaceState: unknown } }).context, {
    workspaceState: {
      get: (key: string) => store.get(key),
      update: async (key: string, value: unknown) => { store.set(key, value); },
    },
  });
  (f.state as typeof f.state & { workspacePath: string }).workspacePath = root;
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const client = f.state.client as unknown as { conversationFileChanges: () => Promise<unknown>; conversationFileRewindPreview: () => Promise<unknown> };
  client.conversationFileChanges = async () => {
    calls++;
    await gate;
    return [{
      path: "a.ts", additions: 1, deletions: 1,
      patches: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-before", "+after"] }],
    }];
  };
  client.conversationFileRewindPreview = async () => ({
    canApply: true, safeFiles: [{ path: "a.ts", action: "restore" }], unsafeFiles: [], ignoredFiles: [],
  });
  const first = f.state.onWebviewMessage({ type: "rewindFile", sessionId: "A", rowId: 3, entityId: "turn-A", turnId: "turn-A", path: "a.ts" });
  const second = f.state.onWebviewMessage({ type: "rewindFile", sessionId: "A", rowId: 3, entityId: "turn-A", turnId: "turn-A", path: "a.ts" });
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 1, "concurrent rewindFile should be ignored while one is in flight");
  const webviewPosted: Array<Record<string, unknown>> = [];
  Object.assign(f.provider as unknown as Record<string, unknown>, {
    view: { webview: { postMessage: (msg: Record<string, unknown>) => { webviewPosted.push(msg); } } },
  });
  (ZCodeViewProvider.prototype as unknown as { post: (msg: Record<string, unknown>) => void }).post.call(f.provider, {
    type: "session_ready", sessionId: "A", title: "A",
  });
  assert.deepEqual(
    webviewPosted.filter(message => message.type === "reverted_turn_files").at(-1),
    { type: "reverted_turn_files", sessionId: "A", turns: { "turn-A": ["a.ts"] } }
  );
});

test("ready pushes model_initials_only and dragged folders attach as directory chips", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-drag-folder-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "src");
  fs.mkdirSync(folder);
  const f = fixture();
  t.after(f.dispose);
  Object.assign(f.provider, { workspacePath: root });
  Object.assign(f.state.client, { refreshSkillCatalog() {}, refreshSubagentCatalog() {} });
  f.state.pushSessionState = async () => {};
  const state = f.state as unknown as { onWebviewMessage: (message: unknown) => Promise<void> };
  await state.onWebviewMessage({ type: "setModelInitialsOnly", enabled: true });
  t.after(() => { resetConfigValues(); });
  f.posted.length = 0;
  await state.onWebviewMessage({ type: "ready" });
  assert.deepEqual(
    f.posted.filter(message => message.type === "model_initials_only").at(-1),
    { type: "model_initials_only", enabled: true }
  );
  const attachFiles = (f.state as unknown as {
    attachFiles: (files: readonly unknown[], client: unknown, owner: string, maxImages?: number, edit?: boolean, editRequestId?: string) => Promise<void>;
  }).attachFiles.bind(f.provider);
  f.posted.length = 0;
  await attachFiles([Uri.file(folder)], f.state.client, "A");
  assert.deepEqual(
    f.posted.filter(message => message.type === "file_added").map(message => message.chip),
    [{ path: folder, relPath: "src", isDirectory: true }]
  );
  f.posted.length = 0;
  await attachFiles([Uri.file(folder)], f.state.client, "A", 8, true, "edit-1");
  assert.equal(f.posted.some(message => message.type === "file_added"), false);
});

test("mixed explorer multi-selection adds both files and folders; editLast rejects stale guards cleanly", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-mixed-explorer-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fileA = path.join(root, "a.ts");
  const dirB = path.join(root, "sub");
  fs.writeFileSync(fileA, "export const a = 1;");
  fs.mkdirSync(dirB);
  const f = fixture();
  t.after(f.dispose);
  Object.assign(f.provider, { workspacePath: root });
  Object.assign(f.state.client, { refreshSkillCatalog() {}, refreshSubagentCatalog() {} });
  f.state.pushSessionState = async () => {};
  await f.provider.insertExplorerResources([Uri.file(fileA) as unknown as vscode.Uri, Uri.file(dirB) as unknown as vscode.Uri]);
  await f.state.onWebviewMessage({ type: "ready" });
  assert.deepEqual(f.posted.filter(msg => msg.type === "addChip").map(msg => msg.chip), [
    { path: fileA, relPath: "a.ts" },
    { path: dirB, relPath: "sub", isDirectory: true },
  ]);

  f.posted.length = 0;
  await f.state.onWebviewMessage({
    type: "editLast", sessionId: "A", viewGen: f.state.switchTicket + 9,
    editRequestId: "edit-stale", commandId: "cmd-stale", rowId: 1, entityId: "user-1", text: "updated",
  });
  assert.equal(f.posted.some(msg => msg.type === "query_edit_rejected" && msg.editRequestId === "edit-stale"), true);

  let rewritten = "";
  (f.state.client as unknown as { editUserQuery: (_target: unknown, text: string) => Promise<void> }).editUserQuery = async (_target, text) => { rewritten = text; };
  f.posted.length = 0;
  await f.state.onWebviewMessage({
    type: "editLast", sessionId: "A", viewGen: f.state.switchTicket,
    editRequestId: "edit-archived-ref", commandId: "cmd-archived-ref", rowId: 1, entityId: "user-1",
    text: "follow up", sessionRefs: [{ sessionId: "sess_archived_missing", title: "Old Archived Chat" }],
  });
  assert.match(rewritten, /\[#Old Archived Chat\]\(#sess_archived_missing\)/);
  assert.equal(f.posted.some(msg => msg.type === "query_rewound" && msg.editRequestId === "edit-archived-ref"), true);

  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "openMarkdownFile", path: dirB, sessionId: "A" });
  assert.equal(recoveryCalls.at(-1)?.command, "revealInExplorer");
});

test("background bash output caches server path for opening, refreshQuota posts completion, and pinSession pins/sorts sessions", async t => {
  const f = fixture();
  t.after(f.dispose);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-bash-out-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const outputPath = path.join(tmpDir, "zcode-bash-out-test.log");
  fs.writeFileSync(outputPath, "line 1\n");
  Object.assign(f.state.client, {
    readBackgroundBashOutput: async (workId: string) => ({
      kind: "output",
      workId,
      status: "running",
      output: "line 1\n",
      truncated: false,
      outputPath,
    }),
    refreshQuotaNow: async (opts?: { manual?: boolean }) => ({
      ok: true,
      hasQuota: opts?.manual === true,
    }),
  });

  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "readBackgroundBashOutput", sessionId: "A", workId: "bash-1", requestId: "req-1" });
  const bashReply = f.posted.find(msg => msg.type === "background_bash_output");
  assert.ok(bashReply);
  assert.equal(bashReply.workId, "bash-1");
  assert.equal(bashReply.requestId, "req-1");
  assert.equal((bashReply.result as { output?: string }).output, "line 1\n");

  recoveryCalls.length = 0;
  await f.state.onWebviewMessage({ type: "openBackgroundBashOutputFile", sessionId: "A", workId: "bash-1" });
  assert.equal(recoveryCalls.at(-1)?.command, "vscode.open");
  assert.equal((recoveryCalls.at(-1)?.args?.[0] as { fsPath?: string })?.fsPath, outputPath);

  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "refreshQuota", requestId: "q-1" });
  assert.deepEqual(
    f.posted.find(msg => msg.type === "quota_refresh_complete"),
    { type: "quota_refresh_complete", requestId: "q-1", ok: true, hasQuota: true },
  );
});

test("retryTurn, forkAssistant, openFind, and insertCode dispatch expected host actions", async t => {
  const f = fixture();
  t.after(f.dispose);
  let retried: unknown;
  let forked: unknown;
  let switchedTo = "";
  Object.assign(f.state.client, {
    retryTurn: async (target: unknown) => { retried = target; },
    forkAssistant: async (target: unknown) => { forked = target; return "CHILD_FORK_1"; },
  });
  Object.assign(f.provider as unknown as Record<string, unknown>, {
    switchSession: async (id: string) => { switchedTo = id; },
    refreshSessions: async () => {},
  });

  f.posted.length = 0;
  await f.state.onWebviewMessage({
    type: "retryTurn", sessionId: "A", viewGen: f.state.switchTicket, rowId: 12, entityId: "a12", requestId: "rt-1",
  });
  assert.deepEqual(retried, { rowId: 12, entityId: "a12" });
  assert.deepEqual(
    f.posted.find(msg => msg.type === "turn_action_complete"),
    { type: "turn_action_complete", action: "retryTurn", requestId: "rt-1" },
  );

  f.posted.length = 0;
  await f.state.onWebviewMessage({
    type: "forkAssistant", sessionId: "A", viewGen: f.state.switchTicket, rowId: 12, entityId: "a12", requestId: "fk-1",
  });
  assert.deepEqual(forked, { rowId: 12, entityId: "a12" });
  assert.equal(switchedTo, "CHILD_FORK_1");
  assert.deepEqual(
    f.posted.find(msg => msg.type === "turn_action_complete"),
    { type: "turn_action_complete", action: "forkAssistant", requestId: "fk-1" },
  );

  f.posted.length = 0;
  (f.provider as unknown as { contextViewReady: boolean }).contextViewReady = true;
  f.provider.openFind();
  await Promise.resolve();
  assert.equal(f.posted.some(msg => msg.type === "openFind"), true);

  const win = testWindow as unknown as Record<string, unknown>;
  const ws = workspace as unknown as Record<string, unknown>;
  const prevEditor = win.activeTextEditor;
  const prevShow = win.showTextDocument;
  const prevOpen = ws.openTextDocument;
  t.after(() => {
    win.activeTextEditor = prevEditor;
    win.showTextDocument = prevShow;
    ws.openTextDocument = prevOpen;
  });

  const edits: string[] = [];
  let revealed = false;
  win.activeTextEditor = {
    document: { isClosed: false, uri: { scheme: "file" } },
    selection: { start: 0, end: 0 },
    selections: [{ start: 0, end: 0 }],
    async edit(cb: (b: { replace: (_sel: unknown, val: string) => void }) => void) {
      cb({ replace: (_sel, val) => edits.push(val) });
      return true;
    },
    revealRange() { revealed = true; },
  };
  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "insertCode", text: "const x = 1;", codeLanguage: "ts" });
  assert.deepEqual(edits, ["const x = 1;"]);
  assert.equal(revealed, true);
  assert.equal(f.posted.some(msg => msg.type === "toast" && msg.text === "已插入到编辑器"), true);

  let openedOptions: Record<string, unknown> | undefined;
  let shownDoc: unknown;
  win.activeTextEditor = {
    document: { isClosed: false, uri: { scheme: "vscode-scm" } },
    selection: { start: 0, end: 0 },
    selections: [{ start: 0, end: 0 }],
    async edit() { throw new Error("should not edit scm input"); },
  };
  ws.openTextDocument = async (opts: Record<string, unknown>) => { openedOptions = opts; return { uri: "untitled:1" }; };
  win.showTextDocument = async (doc: unknown) => { shownDoc = doc; };
  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "insertCode", text: "print(1)", codeLanguage: "py" });
  assert.deepEqual(openedOptions, { content: "print(1)", language: "python" });
  assert.deepEqual(shownDoc, { uri: "untitled:1" });
  assert.equal(f.posted.some(msg => msg.type === "toast" && msg.text === "已在新标签页打开代码"), true);
});

test("model abbreviations save per-model and wildcard entries and support unregistered fallback migration", async (t) => {
  const store = new Map<string, unknown>();
  const globalState = {
    get: <T>(key: string) => store.get(key) as T | undefined,
    update: async (key: string, value: unknown) => {
      if (value === undefined) store.delete(key);
      else store.set(key, value);
    },
  };
  const provider = new ZCodeViewProvider({
    extensionUri: "file:///unused",
    extensionPath: "/unused",
    subscriptions: [],
    globalState,
    workspaceState: { get: () => undefined, update: async () => {} },
  } as unknown as vscode.ExtensionContext);
  t.after(() => provider.dispose());
  const posted: Array<{ type: string; [key: string]: unknown }> = [];
  const state = provider as unknown as {
    post: (msg: { type: string }) => void;
    onWebviewMessage: (msg: unknown) => Promise<void>;
  };
  state.post = msg => posted.push(msg);

  // Unregistered configuration fallback before Window Reload.
  const origGetConfig = workspace.getConfiguration;
  (workspace as unknown as { getConfiguration: () => unknown }).getConfiguration = () => {
    const cfg = origGetConfig();
    return {
      ...cfg,
      update: async () => {
        throw new Error("Unable to write to User Settings because zcode.modelAbbreviations is not a registered configuration.");
      },
    };
  };
  t.after(() => { (workspace as unknown as { getConfiguration: typeof origGetConfig }).getConfiguration = origGetConfig; });

  await state.onWebviewMessage({ type: "setModelAbbreviation", abbreviationKey: "*", abbreviation: "模型: {initial}" });
  await state.onWebviewMessage({ type: "setModelAbbreviation", abbreviationKey: "GLM-5.4", abbreviation: "G5.4" });
  assert.deepEqual(store.get("pendingSetting:modelAbbreviations"), { "*": "模型: {initial}", "GLM-5.4": "G5.4" });
  assert.deepEqual(
    posted.filter(m => m.type === "model_abbreviations").at(-1)?.abbreviations,
    { "*": "模型: {initial}", "GLM-5.4": "G5.4" },
  );

  // Once VS Code reloads and registers zcode.modelAbbreviations, migrate into User Settings.
  (workspace as unknown as { getConfiguration: typeof origGetConfig }).getConfiguration = origGetConfig;
  setConfigInspection("modelAbbreviations", { defaultValue: {} });
  await provider.flushPendingBooleanSettings();
  assert.equal(store.has("pendingSetting:modelAbbreviations"), false, "pending modelAbbreviations fallback was not cleared");
  assert.deepEqual(
    workspace.getConfiguration().get("modelAbbreviations", {}),
    { "*": "模型: {initial}", "GLM-5.4": "G5.4" },
  );

  // Clearing a single entry removes only that entry while keeping the wildcard template.
  posted.length = 0;
  await state.onWebviewMessage({ type: "setModelAbbreviation", abbreviationKey: "glm-5.4", abbreviation: "   " });
  assert.deepEqual(workspace.getConfiguration().get("modelAbbreviations", {}), { "*": "模型: {initial}" });
  assert.deepEqual(posted.at(-1), { type: "model_abbreviations", abbreviations: { "*": "模型: {initial}" } });

  // External config change notifies the webview.
  posted.length = 0;
  await workspace.getConfiguration().update("modelAbbreviations", { "deepseek-v4.1-flash": "DS" }, 1);
  provider.handleModelAbbreviationsConfigChange();
  assert.deepEqual(posted.at(-1), { type: "model_abbreviations", abbreviations: { "deepseek-v4.1-flash": "DS" } });

  // Concurrent setModelAbbreviation calls are serialized so neither update overwrites the other.
  const baseGetConfig = workspace.getConfiguration;
  (workspace as unknown as { getConfiguration: () => unknown }).getConfiguration = () => {
    const cfg = baseGetConfig();
    return {
      ...cfg,
      update: async (key: string, value: unknown, target: number) => {
        await new Promise(resolve => setTimeout(resolve, 15));
        await cfg.update(key, value, target);
      },
    };
  };
  await Promise.all([
    state.onWebviewMessage({ type: "setModelAbbreviation", abbreviationKey: "GLM-5.4", abbreviation: "G5" }),
    state.onWebviewMessage({ type: "setModelAbbreviation", abbreviationKey: "*", abbreviation: "model: {abbr}" }),
  ]);
  (workspace as unknown as { getConfiguration: typeof baseGetConfig }).getConfiguration = baseGetConfig;
  assert.deepEqual(
    workspace.getConfiguration().get("modelAbbreviations", {}),
    { "deepseek-v4.1-flash": "DS", "GLM-5.4": "G5", "*": "model: {abbr}" },
  );
});

test("insertCode falls back to untitled tab for zcode-diff and throwing editors, and bash output guards session/UNC paths", async (t) => {
  const f = fixture();
  const win = testWindow as unknown as Record<string, unknown>;
  const ws = workspace as unknown as Record<string, unknown>;
  const prevEditor = win.activeTextEditor;
  const prevShow = win.showTextDocument;
  const prevOpen = ws.openTextDocument;
  t.after(() => {
    win.activeTextEditor = prevEditor;
    win.showTextDocument = prevShow;
    ws.openTextDocument = prevOpen;
  });

  const opened: Array<Record<string, unknown>> = [];
  ws.openTextDocument = async (opts: Record<string, unknown>) => { opened.push(opts); return { uri: `untitled:${opened.length}` }; };
  win.showTextDocument = async () => {};

  // zcode-diff virtual scheme must not be mutated; opens untitled tab instead.
  win.activeTextEditor = {
    document: { isClosed: false, uri: { scheme: "zcode-diff" } },
    selection: { start: 0, end: 0 },
    selections: [{ start: 0, end: 0 }],
    async edit() { throw new Error("must not edit zcode-diff"); },
  };
  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "insertCode", text: "const a = 1;", codeLanguage: "ts" });
  assert.equal(opened.length, 1);
  assert.equal(f.posted.some(m => m.type === "toast" && m.text === "已在新标签页打开代码"), true);

  // A throwing active editor falls back cleanly to untitled tab instead of failing.
  win.activeTextEditor = {
    document: { isClosed: false, uri: { scheme: "file" } },
    selection: { start: 0, end: 0 },
    selections: [{ start: 0, end: 0 }],
    async edit() { throw new Error("editor disposed"); },
  };
  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "insertCode", text: "const b = 2;", codeLanguage: "js" });
  assert.equal(opened.length, 2);
  assert.equal(f.posted.some(m => m.type === "toast" && m.text === "已在新标签页打开代码"), true);

  // Mismatched session on readBackgroundBashOutput still settles requestId with unavailable.
  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "readBackgroundBashOutput", sessionId: "OTHER", workId: "w1", requestId: "req-1" });
  assert.deepEqual(f.posted.at(-1), {
    type: "background_bash_output",
    sessionId: "OTHER",
    workId: "w1",
    requestId: "req-1",
    result: { kind: "unavailable", workId: "w1" },
  });

  // UNC path from server is refused in openBackgroundBashOutputFile.
  (f.state.client as unknown as { readBackgroundBashOutput: () => Promise<unknown> }).readBackgroundBashOutput = async () => ({
    kind: "output", workId: "w2", status: "running", output: "hi", truncated: false, outputPath: "//evil-host/share/out.log",
  });
  f.posted.length = 0;
  await f.state.onWebviewMessage({ type: "openBackgroundBashOutputFile", sessionId: "A", workId: "w2" });
  assert.equal(f.posted.some(m => m.type === "toast" && m.text === "无法获取后台输出文件路径。"), true);
});

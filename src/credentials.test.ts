import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { cliDir, createStartupStartPlanCheck, type V2Provider, desktopLoginCredentialIssue, hasPlanOAuthToken, usesProjectTokens, usesLegacyPlanKeys, tryPlanOAuth, fetchPlanQuota, readStartPlanAuth, readStartPlanAccess, readConfiguredProviderApiKey, readCredentialsWithRetry, readStoredPlanApiKeyWithRetry, readV2ConfigWithRetry, readV2Settings, resolveApiKey, pickOrgAndProject, planAuthErrorDetails, invalidatePlanAuth, v2Dir, zcodeDir } from "./credentials";
import { readDesktopJsonWithRetry } from "./desktopJson";
import { appServerEnv, createStartupPlanChecks, desktopFamilyFingerprint, isSessionModelAvailable, localLoginCanOverlapSpawn, mergeDesktopApiProviders, readPlanSelection, syncCliConfig, resolveProviderRequestAuth, resolveRuntime, resolveRuntimeForSession } from "./desktop";
import { ZCodeClient } from "./zcodeClient";
import { ZCodeViewProvider } from "./extension";
import type { ExtensionContext } from "vscode";

const os = require("os") as typeof import("os");
const writableFs = require("fs") as typeof import("fs");
function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-login-test-"));
  const original = os.homedir; os.homedir = () => root;
  const dir = path.join(root, ".zcode", "v2"); fs.mkdirSync(dir, { recursive: true });
  t.after(() => { os.homedir = original; fs.rmSync(root, { recursive: true, force: true }); });
  return dir;
}

test("quota adapters can reuse only the exact ZCode shortcut provider key and host", async t => {
  const dir = fixture(t), file = path.join(dir, "provider_config.json");
  fs.writeFileSync(file, JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: "custom-provider", config: { access: { type: "api-key", apiKey: "TEST-ONLY-REUSED-KEY" }, api: { baseUrl: "http://api.example.test/v1" } } },
    { providerId: "another-provider", config: { access: { type: "api-key", apiKey: "MUST-NOT-BE-USED" }, api: { baseUrl: "https://other.example.test/v1" } } },
  ] } } }));

  assert.deepEqual(await readConfiguredProviderApiKey("custom-provider"), {
    apiKey: "TEST-ONLY-REUSED-KEY",
    baseURL: "http://api.example.test/v1",
  });
  assert.equal(await readConfiguredProviderApiKey("missing-provider"), null);

  const root = path.dirname(path.dirname(dir));
  fs.mkdirSync(path.join(root, ".zcode", "cli"), { recursive: true });
  fs.writeFileSync(path.join(root, ".zcode", "cli", "config.json"), JSON.stringify({ provider: {
    "cli-provider": { options: { apiKey: "TEST-ONLY-CLI-KEY", baseURL: "https://cli.example.test/v1" } },
  } }));
  assert.deepEqual(await readConfiguredProviderApiKey("cli-provider"), {
    apiKey: "TEST-ONLY-CLI-KEY",
    baseURL: "https://cli.example.test/v1",
  });

  const rootConfig = JSON.parse(fs.readFileSync(file, "utf8"));
  const ambiguousRule = {
    providerId: "cli-provider",
    config: { access: { type: "api-key", apiKey: "AMBIGUOUS-KEY" }, api: { baseUrl: "https://ambiguous.example.test" } },
  };
  rootConfig.config.providerConfigRules.providerRules.push(ambiguousRule, { ...ambiguousRule });
  fs.writeFileSync(file, JSON.stringify(rootConfig));
  assert.deepEqual(await readConfiguredProviderApiKey("cli-provider"), {
    apiKey: "TEST-ONLY-CLI-KEY",
    baseURL: "https://cli.example.test/v1",
  }, "ambiguous shortcut rules are ignored rather than selecting a key");
});

test("provider shortcut credentials can omit a base URL and still require the configured template", async t => {
  const dir = fixture(t), file = path.join(dir, "provider_config.json");
  fs.writeFileSync(file, JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: "deepseek", templateId: "deepseek", config: { access: { type: "api-key", apiKey: "TEST-ONLY-DEEPSEEK-KEY" } } },
    { providerId: "moonshot-kimi", templateId: "moonshot-kimi", config: { access: { type: "api-key", apiKey: "TEST-ONLY-KIMI-KEY" } } },
  ] } } }));

  assert.deepEqual(await readConfiguredProviderApiKey("deepseek", "deepseek"), {
    apiKey: "TEST-ONLY-DEEPSEEK-KEY",
  });
  assert.equal(await readConfiguredProviderApiKey("deepseek", "another-template"), null);
  assert.deepEqual(await readConfiguredProviderApiKey("moonshot-kimi", "moonshot-kimi"), {
    apiKey: "TEST-ONLY-KIMI-KEY",
  });
  assert.equal(await readConfiguredProviderApiKey("moonshot-kimi", "another-template"), null);
});

test("partial desktop config recovers before startup chooses a provider", async t => {
  const dir = fixture(t), file = path.join(dir, "config.json");
  fs.writeFileSync(file, '{"provider":'); fs.writeFileSync(path.join(dir, "setting.json"), '{}');
  const timer = setTimeout(() => fs.writeFileSync(file, JSON.stringify({provider:{fake:{enabled:true,options:{apiKey:'TEST-ONLY',baseURL:'http://localhost'},models:{test:{}}}}})), 30);
  t.after(() => clearTimeout(timer));
  const result = await resolveRuntime();
  assert.equal(result.ok, true); assert.equal(result.runtime?.providerId, "fake");
});

test("desktop shortcut model list removes stale CLI models and contributes current models", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    sampleVendor: {
      name: "sampleVendor",
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-STALE-KEY", baseURL: "https://example.test/v1" },
      models: { "glm-5.2": {} },
    },
  } }));
  fs.writeFileSync(path.join(dir, "setting.json"), "{}");
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({
    schemaVersion: 1,
    config: {
      providerOrder: ["sampleVendor"],
      providerConfigRules: {
        providerRules: [{
          providerId: "sampleVendor",
          providerName: "sampleVendor",
          config: {
            access: { type: "api-key", apiKey: "TEST-ONLY-SHORTCUT-KEY" },
            modelOrder: ["kimi-k3", "qwen3.8-max", "deepseek-v4-pro", "deepseek-v4-flash"],
            personalModelIds: ["kimi-k3", "qwen3.8-max", "deepseek-v4-pro", "deepseek-v4-flash"],
          },
        }],
      },
    },
  }));

  const result = await resolveRuntime();
  assert.deepEqual(
    result.picker.filter(model => model.providerId === "sampleVendor").map(model => model.modelId),
    ["kimi-k3", "qwen3.8-max", "deepseek-v4-pro", "deepseek-v4-flash"]
  );
  assert.deepEqual(result.disabledModelKeys, ["sampleVendor\0glm-5.2"]);
  assert.deepEqual(result.managedProviderIds, ["sampleVendor"]);
  assert.equal(JSON.stringify(result.picker).includes("TEST-ONLY"), false);
});

test("deleted desktop provider cannot become the runtime from a stale config row", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    "deleted-sample": {
      name: "Removed sample provider",
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-DELETED-KEY", baseURL: "http://localhost" },
      models: { "sample-model": {} },
    },
    "active-provider": {
      name: "Active provider",
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-ACTIVE-KEY", baseURL: "http://localhost" },
      models: { "active-model": {} },
    },
  } }));
  fs.writeFileSync(path.join(dir, "setting.json"), "{}");
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    providerConfigRules: { providerRules: [{
      providerId: "active-provider",
      providerName: "Active provider",
      config: {
        access: { type: "api-key", apiKey: "TEST-ONLY-ACTIVE-KEY" },
        modelOrder: ["active-model"],
      },
    }] },
  } }));

  const result = await resolveRuntime({
    preferredProviderId: "deleted-sample",
    preferredModelId: "sample-model",
  });
  assert.equal(result.ok, true);
  assert.equal(result.runtime?.providerId, "active-provider");
  assert.deepEqual(result.picker.map(model => model.providerId), ["active-provider"]);
  assert.equal(JSON.stringify(result.picker).includes("TEST-ONLY"), false);
  assert.equal(await resolveRuntimeForSession({ providerId: "deleted-sample", modelId: "sample-model" }), false,
    "an old session must not reuse the deleted provider's stale key");
});

test("a disabled saved default model falls back to the provider's enabled model", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    sampleVendor: {
      name: "sampleVendor",
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-SAMPLE-KEY", baseURL: "https://example.test/v1" },
      models: { "disabled-model": {}, "enabled-model": {} },
    },
  } }));
  fs.writeFileSync(path.join(dir, "setting.json"), "{}");
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    providerConfigRules: { providerRules: [{
      providerId: "sampleVendor",
      providerName: "sampleVendor",
      config: {
        access: { type: "api-key", apiKey: "TEST-ONLY-SAMPLE-KEY" },
        modelOrder: ["disabled-model", "enabled-model"],
      },
    }] },
    modelConfigRules: {
      providerModelRules: [{ providerId: "sampleVendor", modelId: "disabled-model", config: { enabled: false } }],
      manualProviderModelRules: [],
    },
  } }));

  const result = await resolveRuntime({ preferredProviderId: "sampleVendor", preferredModelId: "disabled-model" });
  assert.equal(result.ok, true);
  assert.deepEqual([result.runtime?.providerId, result.runtime?.modelId], ["sampleVendor", "enabled-model"]);
  assert.deepEqual(result.picker.map(model => model.modelId), ["enabled-model"]);
  assert.equal(await resolveRuntimeForSession({ providerId: "sampleVendor", modelId: "disabled-model" }), false,
    "resuming a session on an explicitly disabled model must not revive the stale provider config");

  const providerConfig = JSON.parse(fs.readFileSync(path.join(dir, "provider_config.json"), "utf8"));
  providerConfig.config.modelConfigRules.providerModelRules[0].config.enabled = true;
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify(providerConfig));
  const reenabled = await resolveRuntime({ preferredProviderId: "sampleVendor", preferredModelId: "disabled-model" });
  assert.deepEqual([reenabled.runtime?.providerId, reenabled.runtime?.modelId], ["sampleVendor", "disabled-model"]);
  assert.deepEqual(reenabled.picker.map(model => model.modelId), ["disabled-model", "enabled-model"]);
});

test("disabling a desktop provider removes its cached model from normal runtime selection", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    "disabled-provider": {
      name: "Disabled provider",
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-DISABLED-KEY", baseURL: "https://example.test/v1" },
      models: { "disabled-model": {} },
    },
    "active-provider": {
      name: "Active provider",
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-ACTIVE-KEY", baseURL: "https://example.test/v1" },
      models: { "active-model": {} },
    },
  } }));
  fs.writeFileSync(path.join(dir, "setting.json"), "{}");
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    providerConfigRules: { providerRules: [{
      providerId: "disabled-provider",
      enabled: false,
      config: {
        access: { type: "api-key", apiKey: "TEST-ONLY-DISABLED-KEY" },
        modelOrder: ["disabled-model"],
      },
    }, {
      providerId: "active-provider",
      config: {
        access: { type: "api-key", apiKey: "TEST-ONLY-ACTIVE-KEY" },
        modelOrder: ["active-model"],
      },
    }] },
  } }));

  const result = await resolveRuntime();
  assert.equal(result.ok, true);
  assert.deepEqual([result.runtime?.providerId, result.runtime?.modelId], ["active-provider", "active-model"]);
  assert.equal(await resolveRuntimeForSession({ providerId: "disabled-provider", modelId: "disabled-model" }), false);
});

test("the built-in API-key path also avoids a disabled desktop model", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel": {
      name: "BigModel API",
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-BIGMODEL-KEY", baseURL: "https://example.test/v1" },
      models: { "disabled-model": {}, "enabled-model": {} },
    },
  } }));
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    modelProviderFamilyModes: { bigmodel: "apiKey" },
  }));
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    providerConfigRules: { providerRules: [{
      providerId: "builtin:bigmodel",
      config: {
        access: { type: "api-key", apiKey: "TEST-ONLY-BIGMODEL-KEY" },
        modelOrder: ["disabled-model", "enabled-model"],
      },
    }] },
    modelConfigRules: {
      providerModelRules: [{ providerId: "builtin:bigmodel", modelId: "disabled-model", config: { enabled: false } }],
      manualProviderModelRules: [],
    },
  } }));

  const result = await resolveRuntime();
  assert.equal(result.ok, true);
  assert.deepEqual([result.runtime?.providerId, result.runtime?.modelId], ["builtin:bigmodel", "enabled-model"]);
});

test("the current desktop shortcut inventory wins over a stale CLI provider-disabled flag", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    "active-shortcut": {
      name: "Active shortcut",
      enabled: false,
      kind: "openai-compatible",
      options: { apiKey: "TEST-ONLY-SHORTCUT-KEY", baseURL: "https://example.test/v1" },
      models: { "active-model": {} },
    },
  } }));
  fs.writeFileSync(path.join(dir, "setting.json"), "{}");
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    providerConfigRules: { providerRules: [{
      providerId: "active-shortcut",
      enabled: true,
      config: {
        access: { type: "api-key", apiKey: "TEST-ONLY-SHORTCUT-KEY" },
        modelOrder: ["active-model"],
      },
    }] },
  } }));

  const result = await resolveRuntime();
  assert.equal(result.ok, true);
  assert.deepEqual([result.runtime?.providerId, result.runtime?.modelId], ["active-shortcut", "active-model"]);
});

test("Windows-style sharing violations recover without replacing credentials", async t => {
  const dir = fixture(t), file = path.join(dir, "credentials.json");
  fs.writeFileSync(file, JSON.stringify({'account-provider:coding-plan:account:bigmodel-individual-coding-plan:account:test:api-key':'TEST-ONLY'}));
  const read = writableFs.readFileSync; let attempts = 0;
  writableFs.readFileSync = ((name: fs.PathOrFileDescriptor, ...args: unknown[]) => {
    if (name === file && ++attempts <= 2) throw Object.assign(new Error('Sharing violation'), {code:'EBUSY'});
    return (read as (...args: unknown[]) => unknown)(name, ...args);
  }) as typeof fs.readFileSync;
  t.after(() => { writableFs.readFileSync = read; });
  assert.equal(await readStoredPlanApiKeyWithRetry('account:bigmodel-individual-coding-plan'), 'TEST-ONLY');
  assert.equal(attempts, 3);
  assert.equal(fs.readFileSync(file,'utf8').includes('TEST-ONLY'), true);
});

test("atomic credential replacement and UTF-8 BOM are supported", async t => {
  const dir = fixture(t), file = path.join(dir, "credentials.json");
  const timer = setTimeout(() => fs.writeFileSync(file, '\uFEFF{"oauth:bigmodel:access_token":"TEST-TOKEN"}'), 30);
  t.after(() => clearTimeout(timer));
  assert.equal((await readCredentialsWithRetry())['oauth:bigmodel:access_token'], 'TEST-TOKEN');
});

test("permanent invalid config stops retrying and still returns no desktop defaults", async t => {
  const dir = fixture(t); fs.writeFileSync(path.join(dir,'config.json'), 'null');
  assert.equal(await readV2ConfigWithRetry(), null);
});

test("non-transient file errors are not retried", async t => {
  const dir = fixture(t), file = path.join(dir,'config.json');
  const read = writableFs.readFileSync; let attempts = 0;
  writableFs.readFileSync = ((name: fs.PathOrFileDescriptor, ...args: unknown[]) => {
    if (name === file) { attempts++; throw Object.assign(new Error('I/O failure'), {code:'EIO'}); }
    return (read as (...args: unknown[]) => unknown)(name, ...args);
  }) as typeof fs.readFileSync;
  t.after(() => { writableFs.readFileSync = read; });
  await assert.rejects(readDesktopJsonWithRetry(file), {code:'EIO'}); assert.equal(attempts, 1);
});

test("encrypted credentials keep the same secret and cannot be reused with a wrong secret", async t => {
  const dir = fixture(t), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm',crypto.createHash('sha256').update('TEST-SECRET').digest(),iv);
  const data = Buffer.concat([cipher.update('TEST-TOKEN'),cipher.final()]);
  const token = 'enc:v1:'+iv.toString('base64url')+'.'+cipher.getAuthTag().toString('base64url')+'.'+data.toString('base64url');
  fs.writeFileSync(path.join(dir,'credentials.json'),JSON.stringify({'oauth:bigmodel:access_token':token}));
  assert.equal((await readCredentialsWithRetry({ZCODE_CREDENTIAL_SECRET:'TEST-SECRET'}))['oauth:bigmodel:access_token'],'TEST-TOKEN');
  assert.deepEqual(await readCredentialsWithRetry({ZCODE_CREDENTIAL_SECRET:'WRONG-SECRET'}),{});
});

for (const transient of [true, false]) {
  test(`read-only login exchange ${transient ? "recovers a connection reset" : "does not retry authentication rejection"}`, async t => {
    const https = require("https") as typeof import("https");
    const { EventEmitter } = require("events") as typeof import("events");
    const get = https.get; let calls = 0;
    https.get = ((url: string, _options: unknown, callback: (response: unknown) => void) => {
      calls++; const request = new EventEmitter() as import("events").EventEmitter & {setTimeout: () => void; destroy: () => void};
      request.setTimeout = () => {}; request.destroy = () => {};
      process.nextTick(() => {
        if (transient && calls === 1) { request.emit("error", Object.assign(new Error("Reset"),{code:"ECONNRESET"})); return; }
        const response = new EventEmitter(); callback(response);
        const data = url.includes("/copy/") ? {secretKey:"TEST-SECRET"} : [{name:"zcode-team-api-key",apiKey:"TEST-KEY",keyType:2}];
        response.emit("data", JSON.stringify({code:transient ? 200 : 401,data})); response.emit("end");
      });
      return request;
    }) as unknown as typeof https.get;
    t.after(() => { https.get = get; });
    const request = resolveApiKey("bigmodel","TEST-TOKEN",{organizationId:"test-org",projectId:"test-project"});
    if (transient) { assert.equal(await request,"TEST-KEY.TEST-SECRET"); assert.equal(calls,3); }
    else { await assert.rejects(request,/list_keys: rejected/); assert.equal(calls,1); }
  });
}

function mockPlanQuotaApi(t: TestContext, issueToken?: () => unknown, listedKeys?: unknown[]) {
  const https = require("https") as typeof import("https");
  const { EventEmitter } = require("events") as typeof import("events");
  const originalGet = https.get;
  const originalRequest = https.request;
  const requests: Array<{ method: string; host: string; path: string; headers: Record<string, string>; body?: string }> = [];
  let holdRequest: ((method: string, requestPath: string, headers: Record<string, string>) => Promise<void>) | undefined;
  let overrideResponse: ((requestPath: string, payload: unknown) => { payload: unknown; status?: number }) | undefined;
  const respond = (method: string, host: string, requestPath: string, headers: Record<string, string>, body: string, callback: (response: unknown) => void) => {
    requests.push({ method, host, path: requestPath, headers, ...(body ? { body } : {}) });
    let payload: unknown;
    if (requestPath === "/api/biz/customer/getCustomerInfo") {
      payload = { code: 200, data: { organizations: [{ organizationId: "org-current", projects: [{ projectId: "project-current" }] }] } };
    } else if (requestPath.startsWith("/api/v1/zcode-plan/billing/balance")) {
      payload = { code: 0, data: { plans: [], balances: [] } };
    } else if (requestPath === "/api/biz/subscription/list") {
      payload = { code: 200, data: [{ productName: "Coding Plan", status: "VALID", inCurrentPeriod: true }] };
    } else if (requestPath === "/api/biz/team/subscribe/product/querySubscribeDetail") {
      payload = { code: 200, data: { hasSubscription: true, status: "EFFECTIVE", memberGrantStatus: "VALID" } };
    } else if (requestPath.endsWith("/api_keys")) {
      const isTeam = headers["bigmodel-organization"] === "org-current";
      payload = { code: 200, data: [{ name: isTeam ? "zcode-team-api-key" : "zcode-api-key", keyType: isTeam ? 2 : 1, apiKey: isTeam ? "TEST-TEAM-KEY-ID" : "TEST-PERSONAL-KEY-ID" }] };
      if (listedKeys) payload = { code: 200, data: method === "GET" ? listedKeys : {
        ...JSON.parse(body), apiKey: "TEST-CREATED-KEY-ID",
      } };
    } else if (requestPath.endsWith("/access_tokens")) {
      payload = issueToken?.() ?? { code: 200, data: { accessToken: "TEST-PAT", tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600 } };
    } else if (requestPath.includes("/copy/")) {
      payload = { code: 200, data: { secretKey: "TEST-ONLY-SECRET" } };
    } else if (requestPath.startsWith("/api/monitor/usage/quota/limit")) {
      payload = { code: 200, data: { limits: [
        { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 25, remaining: 75000, nextResetTime: 1900000000 },
        { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 40, remaining: 60000, nextResetTime: 1901000000 },
      ] } };
    } else {
      throw new Error(`Unexpected simulated plan request: ${method} ${host}${requestPath}`);
    }
    const override = overrideResponse?.(requestPath, payload);
    const response = new EventEmitter();
    Object.assign(response, { statusCode: override?.status ?? 200, complete: true, destroy() {} });
    callback(response);
    response.emit("data", JSON.stringify(override?.payload ?? payload));
    response.emit("end");
  };
  https.get = ((input: string | URL, options: { headers?: Record<string, string> }, callback: (response: unknown) => void) => {
    const url = new URL(String(input));
    const request = new EventEmitter() as import("events").EventEmitter & { setTimeout: () => void; destroy: () => void };
    request.setTimeout = () => {};
    request.destroy = () => {};
    const headers = options?.headers ?? {};
    const requestPath = url.pathname + url.search;
    const gate = holdRequest?.("GET", requestPath, headers);
    const send = () => process.nextTick(() => respond("GET", url.hostname, requestPath, headers, "", callback));
    if (gate) void gate.then(send, send);
    else send();
    return request;
  }) as unknown as typeof https.get;
  const post = (options: import("https").RequestOptions, callback: (response: unknown) => void) => {
    const request = new EventEmitter() as import("events").EventEmitter & { setTimeout: () => void; destroy: () => void; write: (data: string) => void; end: () => void };
    let body = "";
    request.setTimeout = () => {};
    request.destroy = () => {};
    request.write = (data: string) => { body += data; };
    request.end = () => {
      const headers = options.headers as Record<string, string> ?? {};
      const requestPath = String(options.path ?? "/");
      const send = () => process.nextTick(() => respond(String(options.method ?? "GET"), String(options.hostname ?? options.host ?? ""), requestPath, headers, body, callback));
      void Promise.resolve(holdRequest?.(String(options.method ?? "GET"), requestPath, headers)).then(send, send);
    };
    return request;
  };
  https.request = post as unknown as typeof https.request;
  t.after(() => { https.get = originalGet; https.request = originalRequest; });
  return { requests, hold(next: typeof holdRequest) { holdRequest = next; },
    respond(next: typeof overrideResponse) { overrideResponse = next; } };
}

for (const appVersion of ["3.14.4", "3.16.2"]) {
for (const family of ["bigmodel", "zai"] as const) {
 for (const teamPlan of [false, true]) {
  for (const route of ["headers", "align"] as const) {
   for (const failed of [false, true]) {
    test(`${appVersion} ${family} ${teamPlan ? "team" : "personal"} 401 invalidates OAuth cache before ${route}, refresh fails=${failed}`, async t => {
      const dir = fixture(t);
      const kind = teamPlan ? "team-coding-plan" : "individual-coding-plan";
      const providerId = `account:${family}-${kind}`;
      const team = teamPlan ? { organizationId: "org-current", projectId: "project-current" } : undefined;
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ [`oauth:${family}:access_token`]: "TEST-OAUTH" }));
      fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family,
        modelProviderFamilyModes: { [family]: "oauth" },
        providerFamilyConnectionSelections: { [family]: { kind, ...team } } }));
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
        [providerId]: { name: "Fake", kind: "openai-compatible", options: { apiKey: "TEST-CONFIG-KEY", baseURL: "http://127.0.0.1:9" }, models: { test: {} } },
      } }));
      fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
        providerConfigRules: { providerRules: [] }, modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      } }));
      const keys = [{ name: teamPlan ? "zcode-team-api-key" : "zcode-api-key", apiKey: "TEST-OLD-KEY-ID", keyType: teamPlan ? 2 : 1 }];
      let issued = 0;
      const { requests } = mockPlanQuotaApi(t, usesProjectTokens(appVersion) ? () => ({ code: 200, data: {
        accessToken: `TEST-PAT-${++issued}`, tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
      } }) : undefined, keys);
      const initial = await resolveRuntime({ preferredProviderId: providerId, preferredModelId: "test", appVersion });
      assert.ok(initial.ok && initial.runtime);
      const oldKey = initial.runtime.apiKey;
      assert.equal(requests.filter(r => r.path.endsWith("/api_keys")).length, 1);
      keys[0].apiKey = "TEST-NEW-KEY-ID";
      const https = require("https") as typeof import("https");
      const get = https.get;
      if (failed) https.get = (() => {
        const request = new (require("events").EventEmitter)(); request.destroy = () => {};
        process.nextTick(() => request.emit("error", new Error("TEST-OFFLINE")));
        return request;
      }) as typeof https.get;
      const client = new ZCodeClient({ binaryPath: "/unused", workspacePath: "/test", runtime: initial.runtime,
        resolveSessionRuntime: model => resolveRuntimeForSession(model, appVersion), onEvent: () => {} });
      const state = client as unknown as {
        loginStale: boolean; sessionRuntime: { apiKey: string } | null; sessionId: string | null; desktopAppVersion: string;
        pending: Map<number, unknown>; write: (reply: unknown) => void; handleLine: (line: string) => void;
        handleProviderRuntimeHeaders: (id: number, params: unknown) => Promise<void>;
        alignSessionRuntime: (model: { providerId: string; modelId: string }) => Promise<void>;
      };
      const replies: Array<{ result: { headersApplied: boolean; requestAuth?: { apiKey: string } } }> = [];
      state.write = reply => replies.push(reply as typeof replies[number]);
      state.sessionId = "A";
      state.desktopAppVersion = appVersion;
      state.pending.set(1, { resolve() {}, reject() {} });
      try {
        state.handleLine(JSON.stringify({ id: 1, error: { code: 401, message: "Unauthorized" } }));
        assert.equal(state.loginStale, true);
        if (route === "headers") {
          await state.handleProviderRuntimeHeaders(2, { providerId });
          assert.equal(replies[0].result.headersApplied, !failed);
          assert.notEqual(replies[0].result.requestAuth?.apiKey, oldKey);
        } else {
          await state.alignSessionRuntime({ providerId, modelId: "test" });
          assert.notEqual(state.sessionRuntime?.apiKey, oldKey);
          assert.equal(state.sessionRuntime === null, failed);
        }
        assert.equal(state.loginStale, failed);
        if (!failed) assert.equal(requests.filter(r => r.path.endsWith("/api_keys")).length, 2);
      } finally { https.get = get; client.dispose(); }
    });
   }
  }
 }
}
}

for (const teamPlan of [false, true]) {
test(`legacy ${teamPlan ? "team" : "personal"} login never falls back to a rejected key or installs a result after account change`, async t => {
  const dir = fixture(t), file = path.join(dir, "credentials.json");
  fs.writeFileSync(file, JSON.stringify({ "oauth:bigmodel:access_token": "TEST-OAUTH" }));
  void mockPlanQuotaApi(t);
  const https = require("https") as typeof import("https");
  const get = https.get;
  let mode = "normal";
  https.get = ((...args: unknown[]) => {
    if (String(args[0]).endsWith("/api_keys")) {
      if (mode === "fail") {
        const request = new (require("events").EventEmitter)();
        request.destroy = () => {};
        process.nextTick(() => request.emit("error", new Error("TEST-OFFLINE")));
        return request;
      }
      if (mode === "switch") fs.writeFileSync(file, JSON.stringify({ "oauth:bigmodel:access_token": "TEST-NEW-ACCOUNT" }));
    }
    return (get as unknown as (...values: unknown[]) => unknown)(...args);
  }) as typeof https.get;
  const team = teamPlan ? { organizationId: "org-current", projectId: "project-current" } : undefined;
  const resolve = (fingerprint?: string) => tryPlanOAuth("bigmodel", team, "3.14.4", fingerprint);
  try {
    const first = await resolve();
    assert.ok(first?.apiKey);
    mode = "fail";
    assert.equal(await resolve(crypto.createHash("sha256").update(first.apiKey).digest("hex")), null);
    assert.equal(await resolve(), null, "failed refresh must not revive the rejected cache");
    mode = "switch";
    assert.equal(await resolve(), null, "a pending result belongs to the account that started it");
    mode = "normal";
    assert.ok((await resolve())?.apiKey, "the new account can retry normally");
  } finally { https.get = get; }
});
}

for (const family of ["bigmodel", "zai"] as const) {
 for (const teamPlan of [false, true]) {
  test(`${family} legacy ${teamPlan ? "team" : "personal"} login shares startup exchanges and invalidates on expiry, rejection and account changes`, async t => {
    const dir = fixture(t), file = path.join(dir, "credentials.json");
    const credentials = { [`oauth:${family}:access_token`]: "TEST-OAUTH" };
    fs.writeFileSync(file, JSON.stringify(credentials));
    const planApi = mockPlanQuotaApi(t); const { requests } = planApi;
    const team = teamPlan ? { organizationId: "org-current", projectId: "project-current" } : undefined;
    const resolve = (rejected?: string) => tryPlanOAuth(family, team, "3.14.4", rejected);
    const lists = () => requests.filter(r => r.path.endsWith("/api_keys")).length;
    const [first, concurrent] = await Promise.all([resolve(), resolve()]);
    assert.ok(first?.apiKey);
    assert.equal(first.apiKey, concurrent?.apiKey);
    assert.equal(lists(), 1);
    await fetchPlanQuota({ family, kind: teamPlan ? "team-coding-plan" : "individual-coding-plan", team }, "3.14.4");
    assert.equal(lists(), 1, "quota must reuse the same startup login");
    const originalNow = Date.now;
    let elapsed = 0;
    Date.now = () => originalNow() + elapsed;
    t.after(() => { Date.now = originalNow; });
    elapsed = 31_000;
    await resolve();
    assert.equal(lists(), 2, "legacy keys are revalidated after the short startup window");
    await resolve(crypto.createHash("sha256").update(first.apiKey).digest("hex"));
    assert.equal(lists(), 3, "a rejected key must not be reused");
    fs.writeFileSync(file, JSON.stringify({ [`oauth:${family}:access_token`]: "TEST-NEW-LOGIN" }));
    await resolve();
    assert.equal(lists(), 4);
    await tryPlanOAuth(family, { organizationId: "org-current", projectId: "project-other" }, "3.14.4");
    assert.equal(lists(), 5, "another project must not reuse the first project's login");
    elapsed += 31_000;
    const started = new Set<string>();
    let releaseExchanges!: () => void;
    const overlapping = new Promise<void>(resolve => { releaseExchanges = resolve; });
    planApi.hold(async (_method, requestPath, headers) => {
      if (!requestPath.endsWith("/api_keys")) return;
      started.add(headers["bigmodel-project"] || "personal");
      if (started.size === 2) releaseExchanges();
      await overlapping;
    });
    const personal = tryPlanOAuth(family, undefined, "3.14.4");
    const teamAuthPromise = tryPlanOAuth(family, { organizationId: "org-current", projectId: "project-concurrent" }, "3.14.4");
    for (let i = 0; i < 40 && started.size < 2; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...started].sort(), ["personal", "project-concurrent"]);
    const [personalAuth, teamAuth] = await Promise.all([personal, teamAuthPromise]);
    assert.ok(personalAuth?.apiKey && teamAuth?.apiKey);
    assert.notEqual(personalAuth.apiKey, teamAuth.apiKey);
    planApi.hold(undefined);
    fs.writeFileSync(file, "{}");
    assert.equal(await resolve(), null, "signing out must not reuse cached credentials");
  });
 }
}

for (const family of ["bigmodel", "zai"] as const) {
  test(`${family} Start Plan never falls back to OAuth personal API key exchange`, async t => {
    const dir = fixture(t), file = path.join(dir, "credentials.json");
    const credentials = { [`oauth:${family}:access_token`]: "TEST-OAUTH" };
    fs.writeFileSync(file, JSON.stringify(credentials));
    const planApi = mockPlanQuotaApi(t); const { requests } = planApi;
    const providerId = `account:${family}-start-plan`;
    const resolve = () => resolveProviderRequestAuth(providerId, "3.16.2");
    assert.equal(await resolve(), null);
    assert.equal(requests.length, 0);
    fs.writeFileSync(file, JSON.stringify({ ...credentials,
      [`account-provider:coding-plan:${providerId}:account:test:api-key`]: "TEST-STORED-KEY" }));
    assert.equal((await resolve())?.apiKey, "TEST-STORED-KEY", "cached OAuth must not hide a new desktop key");
    assert.equal(requests.length, 0);
  });
}

for (const family of ["bigmodel", "zai"] as const) {
  for (const kind of ["individual-coding-plan", "team-coding-plan"] as const) {
    test(`${family} ${kind} quota uses the selected OAuth account and scope`, async t => {
      const dir = fixture(t);
      const storedLogin = family === "zai" ? "TEST-ZAI-DESKTOP-BUSINESS" : "TEST-BIGMODEL-OAUTH";
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ [`oauth:${family}:access_token`]: storedLogin }));
      const planApi = mockPlanQuotaApi(t); const { requests } = planApi;
      const team = kind === "team-coding-plan" ? { organizationId: "org-current", projectId: "project-current" } : undefined;
      const quota = await fetchPlanQuota({ family, kind, ...(team ? { team } : {}) }, "3.14.4");

      assert.deepEqual(quota.map(row => [row.label, row.remainingPercent, row.remainingCount]), [
        ["5 小时", 75, 75000], ["每周", 60, 60000],
      ]);
      const host = family === "zai" ? "api.z.ai" : "bigmodel.cn";
      const quotaRequest = requests.find(request => request.path.startsWith("/api/monitor/usage/quota/limit"));
      assert.ok(quotaRequest, "quota request missing");
      assert.equal(quotaRequest.host, host);
      assert.equal(quotaRequest.path, kind === "team-coding-plan" ? "/api/monitor/usage/quota/limit?type=2" : "/api/monitor/usage/quota/limit");
      assert.equal(quotaRequest.headers.Authorization, `${kind === "team-coding-plan" ? "TEST-TEAM-KEY-ID" : "TEST-PERSONAL-KEY-ID"}.TEST-ONLY-SECRET`);
      const customerRequest = requests.find(request => request.path === "/api/biz/customer/getCustomerInfo");
      const keyListRequest = requests.find(request => request.path.endsWith("/api_keys"));
      assert.ok(keyListRequest, "selected account and project key were not resolved");
      const businessToken = family === "zai" ? `Bearer ${storedLogin}` : storedLogin;
      assert.equal(keyListRequest.headers.Authorization, businessToken);
      if (kind === "team-coding-plan") {
        assert.equal(customerRequest, undefined, "team scope must use the desktop-selected project directly");
        assert.equal(quotaRequest.headers["bigmodel-organization"], "org-current");
        assert.equal(quotaRequest.headers["bigmodel-project"], "project-current");
        assert.equal(keyListRequest.headers["bigmodel-organization"], "org-current");
        assert.equal(keyListRequest.headers["bigmodel-project"], "project-current");
      } else {
        assert.ok(customerRequest, "personal scope must resolve its unambiguous desktop organization/project");
        assert.equal(customerRequest.headers.Authorization, businessToken);
        assert.equal(quotaRequest.headers["bigmodel-organization"], undefined);
      }
      assert.equal(requests.some(request => request.path === "/api/auth/z/login"), false,
        "Desktop credentials must never be exchanged as raw OAuth tokens");
    });
  }
}

for (const failure of ["no-entitlement", "expired", "pending", "other-account", "no-jwt", "http-error"] as const) {
  test(`Start Plan ${failure} does not reuse personal keys or silently select paid API`, async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
      "oauth:active_provider": failure === "other-account" ? "zai" : "bigmodel",
      "oauth:bigmodel:access_token": "TEST-OAUTH", ...(failure === "no-jwt" ? {} : { zcodejwttoken: "TEST-START-JWT" }),
    }));
    fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: "bigmodel",
      providerFamilyConnectionSelections: { bigmodel: { kind: "start-plan" } },
    }));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
      "builtin:bigmodel-start-plan": { kind: "anthropic", models: { "GLM-5.3-Flash": {} } },
      paid: { kind: "anthropic", options: { apiKey: "TEST-PAID-KEY" }, models: { paid: {} } },
    } }));
    const api = mockPlanQuotaApi(t);
    api.respond((requestPath, payload) => requestPath.includes("billing/balance") ? {
      status: failure === "http-error" ? 403 : 200,
      payload: { code: 0, data: { server_time: 2000000000,
        plans: failure === "no-entitlement" ? [] : [{ plan_id: "zcode-v3-start-plan", status: "active",
          ...(failure === "expired" ? { ends_at: 1900000000 } : {}),
          ...(failure === "pending" ? { entitlements: [{ effective_at: 2100000000 }] } : {}),
        }], balances: [],
      } },
    } : { payload });
    const resolved = await resolveRuntime({ appVersion: "3.17.2" });
    assert.equal(resolved.ok, false);
    assert.equal(resolved.accountPlanUnavailable, true);
    assert.equal(resolved.planUnavailable, ["no-entitlement", "expired", "pending"].includes(failure));
    assert.deepEqual(resolved.picker.map(({ providerId, access }) => [providerId, access]), [["paid", "api-key"]]);
    assert.equal(api.requests.some(request => request.path.includes("api_keys") || request.path.includes("subscription/list")), false);
    if (failure === "other-account" || failure === "no-jwt") assert.equal(api.requests.length, 0);
    const model = {providerId: "builtin:bigmodel-start-plan", modelId: "GLM-5.3-Flash"};
    assert.equal(await resolveRuntimeForSession(model, "3.17.2"), resolved.planUnavailable ? false : null);

  });
}

for (const selection of [undefined, "individual-coding-plan", "team-coding-plan"] as const) {
  test(`${selection ?? "missing"} selection preserves available personal/team Coding Plan`, async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:active_provider": "bigmodel",
      "oauth:bigmodel:access_token": "TEST-OAUTH", zcodejwttoken: "TEST-START-JWT" }));
    fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: "bigmodel",
      ...(selection ? { providerFamilyConnectionSelections: { bigmodel: { kind: selection,
        ...(selection === "team-coding-plan" ? { organizationId: "org-current", projectId: "project-current" } : {}),
      } } } : {}),
    }));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
      "builtin:bigmodel-coding-plan": { kind: "anthropic", models: { "GLM-5.3": {} } },
    } }));
    const api = mockPlanQuotaApi(t);
    const resolved = await resolveRuntime({ appVersion: "3.14.4" });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.runtime?.providerId, "builtin:bigmodel-coding-plan");
    assert.equal(resolved.runtime?.apiKey, selection === "team-coding-plan" ? "TEST-TEAM-KEY-ID.TEST-ONLY-SECRET" : "TEST-PERSONAL-KEY-ID.TEST-ONLY-SECRET");
    if (selection === "team-coding-plan") assert.equal(api.requests.some(request => request.path.includes("billing/balance")), false);
  });
}

for (const family of ["bigmodel", "zai"] as const) {
  for (const appVersion of ["3.14.4", "3.17.1"]) {
    test(`${family} ${appVersion} keeps personal Coding Plan when the entitlement service is inconclusive`, async t => {
      const dir = fixture(t);
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
        "oauth:active_provider": family, [`oauth:${family}:access_token`]: "TEST-DESKTOP-TOKEN",
        zcodejwttoken: "TEST-START-JWT",
      }));
      fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family,
        providerFamilyConnectionSelections: { [family]: { kind: "individual-coding-plan" } },
      }));
      const providerId = `builtin:${family}-coding-plan`;
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
        [providerId]: { kind: "anthropic", models: { "GLM-5.3": {} } },
      } }));
      const api = mockPlanQuotaApi(t);
      for (const response of [
        { status: 503, payload: {} },
        { status: 200, payload: { code: 500 } },
        { status: 200, payload: { code: 200, data: [{ productName: "Coding Plan", status: "VALID" }] } },
      ]) {
        api.respond((requestPath, payload) => requestPath.endsWith("/subscription/list") ? response : { payload });
        const resolved = await resolveRuntime({ appVersion });
        assert.equal(resolved.ok, true);
        assert.equal(resolved.runtime?.providerId, providerId);
        assert.ok(resolved.runtime?.apiKey && resolved.runtime.apiKey !== "TEST-START-JWT");
      }
      assert.ok(api.requests.some(request => request.path.endsWith("/subscription/list")));
      assert.equal(api.requests.some(request => request.path.includes("billing/balance")), false);
    });
  }
}

for (const family of ["bigmodel", "zai"] as const) {
  for (const appVersion of ["3.14.4", "3.17.1"]) {
    test(`${family} ${appVersion} keeps personal Coding Plan when both plans are available and no choice was saved`, async t => {
      const dir = fixture(t);
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
        "oauth:active_provider": family, [`oauth:${family}:access_token`]: "TEST-DESKTOP-TOKEN",
        zcodejwttoken: "TEST-START-JWT",
      }));
      fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family }));
      const providerId = `builtin:${family}-coding-plan`;
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
        [providerId]: { kind: "anthropic", models: { "GLM-5.3": {} } },
      } }));
      const api = mockPlanQuotaApi(t);
      api.respond((requestPath, payload) => ({ payload: requestPath.includes("billing/balance") ? {
        code: 0, data: {
          plans: [{ user_plan_id: "start", plan_id: "zcode-start-plan", status: "active" }],
          balances: [{ user_plan_id: "start", capabilities: ["model:GLM-5.3"] }],
        },
      } : payload }));
      const resolved = await resolveRuntime({ appVersion });
      assert.equal(resolved.runtime?.providerId, providerId);
      assert.equal(api.requests.some(request => request.path.includes("billing/balance")), false);
      api.respond((requestPath, payload) => requestPath.endsWith("getCustomerInfo")
        ? { status: 503, payload: {} } : { payload });
      // Use a different account token to exercise a fresh exchange.
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
        "oauth:active_provider": family, [`oauth:${family}:access_token`]: "TEST-SECOND-DESKTOP-TOKEN",
        zcodejwttoken: "TEST-START-JWT",
      }));
      const failed = await resolveRuntime({ appVersion });
      assert.equal(failed.ok, false);
      assert.equal(api.requests.some(request => request.path.includes("billing/balance")), false);
    });
  }
}

for (const change of ["switch", "sign-out", "expired request"] as const) {
  test(`Start Plan discards an in-flight balance after ${change}`, async t => {
    const file = path.join(fixture(t), "credentials.json");
    const save = (jwt?: string) => fs.writeFileSync(file, JSON.stringify(
      jwt ? { "oauth:active_provider": "bigmodel", zcodejwttoken: jwt } : {}));
    save("TEST-OLD-JWT");
    const api = mockPlanQuotaApi(t);
    api.hold(async (_method, _path, headers) => {
      if (headers.Authorization === "Bearer TEST-OLD-JWT") {
        save(change === "sign-out" ? undefined : "TEST-NEW-JWT");
      }
    });
    api.respond(() => {
      const old = api.requests.at(-1)?.headers.Authorization === "Bearer TEST-OLD-JWT";
      if (old && change === "expired request") return { status: 401, payload: {} };
      return { payload: { code: 0, data: {
        plans: [{ user_plan_id: "start", plan_id: "zcode-start-plan", status: "active" }],
        balances: [{ user_plan_id: "start", capabilities: [old ? "model:GLM-5.3" : "model:GLM-5.3-Flash"] }],
      } } };
    });
    const access = await readStartPlanAccess("bigmodel", "3.17.2");
    if (change === "sign-out") {
      assert.equal(access, null);
      assert.equal(api.requests.length, 1);
    } else {
      assert.equal(access?.auth.apiKey, "TEST-NEW-JWT");
      assert.deepEqual(access?.models, ["GLM-5.3-Flash"]);
      assert.deepEqual(api.requests.map(request => request.headers.Authorization), ["Bearer TEST-OLD-JWT", "Bearer TEST-NEW-JWT"]);
    }
  });
}

test("Start model names use desktop canonical IDs, deduplicate case-insensitively and preserve unknown spelling", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:active_provider": "bigmodel", zcodejwttoken: "TEST-START-JWT" }));
  const api = mockPlanQuotaApi(t);
  api.respond(() => ({ payload: { code: 0, data: {
    plans: [{ user_plan_id: "start", plan_id: "zcode-v3-start-plan", status: "active" }],
    balances: [
      { user_plan_id: "start", capabilities: ["model:glm-5.4", "model:glm-5.3-flash", "model:GLM-5.3-Flash", "model:gLm-4.7-fLaShX", "model:glm-Next-Preview"] },
      { user_plan_id: "start", show_name: "GLM-5.3-FLASH" },
      { user_plan_id: "start", capabilities: ["model:GLM-NEXT-PREVIEW", "model:CustomMODEL", "model:custommodel"] },
      { user_plan_id: "start", show_name: "UnKnown-Display-Name" },
    ],
  } } }));
  assert.deepEqual((await readStartPlanAccess("bigmodel"))?.models,
    ["GLM-5.4", "GLM-5.3-Flash", "GLM-4.7-FlashX", "glm-Next-Preview", "CustomMODEL", "UnKnown-Display-Name"]);
});

test("Start Plan request headers use the current desktop login and stop after sign-out", async t => {
  const file = path.join(fixture(t), "credentials.json");
  const save = (jwt?: string) => fs.writeFileSync(file, JSON.stringify(
    jwt ? { "oauth:active_provider": "bigmodel", zcodejwttoken: jwt } : {}));
  const providerId = "account:bigmodel-start-plan";
  const client = new ZCodeClient({ binaryPath: "/unused", workspacePath: "/test", onEvent: () => {},
    runtime: { providerId, providerName: "Start Plan", modelId: "GLM-5.3", models: {},
      kind: "anthropic", baseURL: "https://example.invalid", apiKey: "TEST-STARTUP-JWT", source: "desktop-personal-oauth" },
  });
  t.after(() => client.dispose());
  const replies: Array<{ result: { headersApplied: boolean; requestAuth?: { apiKey: string } } }> = [];
  const state = client as unknown as {
    write: (reply: (typeof replies)[number]) => void;
    handleProviderRuntimeHeaders: (id: number, params: unknown) => Promise<void>;
  };
  state.write = reply => replies.push(reply);
  save("TEST-ROTATED-JWT");
  await state.handleProviderRuntimeHeaders(1, { providerId });
  save();
  await state.handleProviderRuntimeHeaders(2, { providerId });
  assert.deepEqual(replies.map(reply => [reply.result.headersApplied, reply.result.requestAuth?.apiKey]),
    [[true, "TEST-ROTATED-JWT"], [false, undefined]]);
});

test("missing selection with no personal entitlement and no Start credential requires login", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "TEST-OAUTH" }));
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: "bigmodel" }));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { kind: "anthropic", models: { "GLM-5.3": {} } },
    paid: { kind: "anthropic", options: { apiKey: "TEST-PAID-KEY" }, models: { paid: {} } },
  } }));
  const api = mockPlanQuotaApi(t);
  api.respond((requestPath, payload) => ({ payload: requestPath.includes("subscription/list") ? { code: 200, data: [] } : payload }));
  const resolved = await resolveRuntime();
  assert.equal(resolved.ok, false);
  assert.equal(resolved.accountPlanUnavailable, true);
  assert.equal(resolved.planUnavailable, false, "missing Start credentials cannot confirm Start entitlement");
});

for (const selection of ["desktop selection", "old CLI default"] as const) {
  test(`an expired account with a ${selection} offers only models backed by API keys`, async t => {
    const dir = fixture(t);
    const personal = "account:bigmodel-individual-coding-plan";
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
      "oauth:active_provider": "bigmodel", "oauth:bigmodel:access_token": "TEST-OAUTH", zcodejwttoken: "TEST-JWT",
    }));
    fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
      providerFamilyDomain: "bigmodel",
      ...(selection === "desktop selection" ? { providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } } } : {}),
    }));
    const builtin = path.join(dir, "runtime/provider/test/zcode-builtin.json");
    fs.mkdirSync(path.dirname(builtin), { recursive: true });
    fs.writeFileSync(builtin, JSON.stringify({ config: { providerConfigRules: { providerRules: [
      { providerId: personal, providerName: "BigModel Individual Coding Plan",
        config: { builtinModelIds: ["GLM-5.3", "GLM-5.3-Flash"] } },
    ] } } }));
    const cli = path.join(path.dirname(dir), "cli/config.json");
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, JSON.stringify({ model: `${personal}/GLM-5.3` }));
    fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: { providerConfigRules: { providerRules: [
      { providerId: "deepseek", providerName: "DeepSeek", config: {
        access: { type: "api-key", apiKey: "TEST-DEEPSEEK" },
        api: { type: "openai-chat-completions", baseUrl: "https://deepseek.example.test" },
        modelOrder: ["deepseek-flash", "deepseek-v4-pro"],
      } },
      { providerId: "another", providerName: "Another", config: {
        access: { type: "api-key", apiKey: "TEST-ANOTHER" },
        api: { type: "anthropic-messages", baseUrl: "https://another.example.test" },
        modelOrder: ["another-model"],
      } },
    ] } } }));
    const api = mockPlanQuotaApi(t);
    api.respond((requestPath, payload) => ({
      payload: requestPath === "/api/biz/subscription/list" ? { code: 200, data: [] }
        : requestPath.includes("billing/balance") ? { code: 0, data: {
          server_time: 2000000000, plans: [{ plan_id: "zcode-v3-start-plan", status: "active", ends_at: 1900000000 }], balances: [],
        } } : payload,
    }));
    const appVersion = "3.18.2";
    const result = await resolveRuntime({ appVersion });
    assert.equal(result.ok, false);
    assert.equal(result.planUnavailable, true);
    assert.ok(api.requests.some(request => request.path.includes("billing/balance")));
    assert.deepEqual(result.picker.map(({ providerId, modelId, access }) => [providerId, modelId, access]), [
      ["deepseek", "deepseek-flash", "api-key"], ["deepseek", "deepseek-v4-pro", "api-key"], ["another", "another-model", "api-key"],
    ]);
    assert.doesNotMatch(JSON.stringify(result.picker), /TEST-(?:DEEPSEEK|ANOTHER)/);

    // Keep the window open with the login from before expiry. Neither a
    // stale menu selection nor New Chat may reach the corresponding RPC.
    const current = { providerId: "deepseek", modelId: "deepseek-flash" };
    const calls: string[] = [];
    const posted: Array<{type: string; planUnavailable?: boolean; picker?: unknown[]}> = [];
    const provider = new ZCodeViewProvider({ subscriptions: [], workspaceState: {get() {}},
      globalState: {get() {}} } as unknown as ExtensionContext);
    const client = {
      currentSessionId: "sess_existing", isGenerating: () => false, confirmedModel: () => current,
      prepareViewChange: async () => {}, endViewChange() {}, setModel: async () => { calls.push("switch"); },
      newSession: async () => { calls.push("create"); },
    };
    Object.assign(provider, { client, desktopAppVersion: appVersion, currentModel: current,
      runtime: { providerId: personal, modelId: "GLM-5.3", source: "desktop-personal-oauth" },
      post: (msg: typeof posted[number]) => posted.push(msg), pushModels: async () => {}, pushSessionState: async () => {} });
    await (provider as unknown as {selectModel(id: string, model: string): Promise<void>}).selectModel(personal, "GLM-5.3");
    await provider.newSession();
    assert.equal(calls.length, 0);
    assert.equal(posted.some(msg => msg.type === "view_reset"), false);
    const setup = posted.find(msg => msg.type === "setup");
    assert.equal(setup?.planUnavailable, true);
    assert.deepEqual(setup?.picker, result.picker);


    api.requests.length = 0;
    const picked = await resolveRuntime({
      appVersion, strictPreferredProvider: true, preferredProviderId: "deepseek", preferredModelId: "deepseek-v4-pro",
    });
    assert.equal(picked.runtime?.modelId, "deepseek-v4-pro");
    assert.equal(picked.runtime?.apiKey, "TEST-DEEPSEEK");
    assert.equal(api.requests.length, 0);

    // After explicit recovery, subsequent chats must validate that same key;
    // removing it must not silently choose the other metered provider.
    const recoveryModel = { providerId: "deepseek", modelId: "deepseek-v4-pro" };
    Object.assign(provider, { recoveryModel, runtime: picked.runtime });
    Object.assign(client, { setDefaultRuntime() {}, currentSessionId: null,
      newSession: async (defaults: {model?: unknown}, required: unknown) => {
        assert.deepEqual(defaults.model, recoveryModel);
        assert.deepEqual(required, recoveryModel);
        calls.push("create with chosen key");
      } });
    await provider.newSession();
    const providerFile = path.join(dir, "provider_config.json");
    const originalProviders = fs.readFileSync(providerFile);
    fs.writeFileSync(providerFile, JSON.stringify({config:{providerConfigRules:{providerRules:[]}}}));
    await provider.newSession();
    assert.deepEqual(calls, ["create with chosen key"]);
    assert.equal(posted.filter(msg => msg.type === "setup").length, 2);

    fs.writeFileSync(providerFile, originalProviders);
    Object.assign(provider, { recoveryModel });
    Object.assign(client, { currentSessionId: "NEW", dispose() { calls.push("dispose"); },
      newSession: async () => { throw new Error("Backend rejected the recovered model"); } });
    posted.length = 0;
    await provider.newSession();
    assert.equal(calls.at(-1), "dispose");
    assert.equal(posted.some(msg => msg.type === "session_ready"), false);
    assert.deepEqual(posted.find(msg => msg.type === "setup")?.picker, result.picker);
  });
}

for (const family of ["bigmodel", "zai"] as const) {
  for (const selection of [undefined, "start-plan", "individual-coding-plan"] as const) {
    test(`${family} Start-only account resolves ${selection ?? "missing"} selection to JWT and entitled models`, async t => {
      const dir = fixture(t);
      fs.writeFileSync(path.join(dir, "telemetry-state.json"), JSON.stringify({ deviceMid: "a383f8b6-2933-48c1-b7da-b3e7faf51a51" }));
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
        "oauth:active_provider": family, [`oauth:${family}:access_token`]: "TEST-OAUTH", zcodejwttoken: "TEST-START-JWT",
      }));
      fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family,
        ...(selection ? { providerFamilyConnectionSelections: { [family]: { kind: selection } } } : {}),
      }));
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
        [`builtin:${family}-coding-plan`]: { kind: "anthropic", models: { "GLM-5.3": {} } },
        [`builtin:${family}-start-plan`]: { kind: "anthropic", options: { baseURL: "https://wrong.example.test" }, models: { "GLM-5.3": {} } },
        paid: { kind: "anthropic", options: { apiKey: "TEST-PAID-KEY" }, models: { paid: {} } },
      } }));
      const api = mockPlanQuotaApi(t);
      api.respond((requestPath, payload) => ({ payload: requestPath.startsWith("/api/v1/zcode-plan/billing/balance") ? {
        code: "0", data: { server_time: 2000000000,
          plans: [{ user_plan_id: "start", plan_id: "zcode-v3-start-plan", status: "active" }],
          balances: [{ user_plan_id: "start", show_name: "套餐额度", capabilities: ["model:glm-5.3-flash"], total_units: 100, remaining_units: 80 }],
        },
      } : requestPath === "/api/biz/subscription/list" ? { code: 200, data: [] } : payload }));
      const resolved = await resolveRuntime({ appVersion: "3.17.2" });
      assert.equal(resolved.ok, true);
      assert.equal(resolved.runtime?.providerId, `builtin:${family}-start-plan`);
      assert.equal(resolved.runtime?.apiKey, "TEST-START-JWT");
      assert.equal(resolved.runtime?.baseURL, "https://zcode.z.ai/api/v1/zcode-plan/anthropic");
      assert.equal(resolved.runtime?.modelId, "GLM-5.3-Flash");
      assert.deepEqual(Object.keys(resolved.runtime?.models ?? {}), ["GLM-5.3-Flash"]);
      assert.ok(resolved.picker.some(model => model.providerId === `builtin:${family}-start-plan` && model.modelId === "GLM-5.3-Flash"));
      const rulesDir = path.join(dir, "runtime/provider/test"); fs.mkdirSync(rulesDir, { recursive: true });
      fs.writeFileSync(path.join(rulesDir, "zcode-builtin.json"), JSON.stringify({ config: { providerConfigRules: { providerRules:
        ["individual-coding-plan", "start-plan"].map(kind => ({ providerId: `account:${family}-${kind}`, config: {
          access: { type: "zhipu-account", mode: kind, accountType: family }, builtinModelIds: ["GLM-5.3"],
        } })),
      } } }));
      const client = new ZCodeClient({ binaryPath: "/unused", workspacePath: "/test", pendingLogin: Promise.resolve(resolved), onEvent: () => {} });
      const internal = client as unknown as { syncAccountProviders: () => Promise<void>; sendRequest: (method: string, payload: unknown) => Promise<void> };
      let sync: { states: Record<string, { entitled: boolean }>; providers: Record<string, { builtinModelIds: string[] }> } | undefined;
      internal.sendRequest = async (_method, payload) => { sync = payload as typeof sync; };
      await internal.syncAccountProviders(); client.dispose();
      assert.equal(sync?.states[`account:${family}-start-plan`].entitled, true);
      assert.equal(sync?.states[`account:${family}-individual-coding-plan`].entitled, false);
      assert.deepEqual(sync?.providers[`account:${family}-start-plan`].builtinModelIds, ["GLM-5.3-Flash"]);
      assert.equal((await resolveProviderRequestAuth(`account:${family}-start-plan`, "3.17.2"))?.apiKey, "TEST-START-JWT");
      const quota = await fetchPlanQuota({ family, kind: "start-plan" }, "3.17.2");
      assert.equal(quota[0]?.remainingPercent, 80);
      const balanceRequest = api.requests.find(request => request.path.includes("billing/balance"));
      assert.equal(balanceRequest?.headers.Authorization, "Bearer TEST-START-JWT");
      assert.equal(balanceRequest?.headers["X-Device-Mid"], "a383f8b6-2933-48c1-b7da-b3e7faf51a51");
      assert.equal(balanceRequest?.headers["X-ZCode-App-Version"], "3.17.2");
      assert.match(balanceRequest?.path ?? "", /app_version=3.17.2/);
      if (selection === "start-plan") assert.equal(api.requests.some(request => request.path.includes("/api_keys")), false,
        "An explicit Start Plan selection must not exchange personal/team keys");
      const savedPersonal = await resolveRuntime({ appVersion: "3.17.2",
        preferredProviderId: `builtin:${family}-coding-plan`, preferredModelId: "GLM-5.3" });
      assert.equal(savedPersonal.runtime?.providerId, `builtin:${family}-start-plan`, "stale new-session personal defaults must not hide Start Plan");
      assert.equal(await resolveRuntimeForSession({ providerId: `builtin:${family}-coding-plan`, modelId: "GLM-5.3" }, "3.17.2"), false,
        "confirmed absence of a personal plan must block that model without substituting Start Plan");
      const restored = await resolveRuntimeForSession({ providerId: `account:${family}-start-plan`, modelId: "GLM-5.3-Flash" }, "3.17.2");
      assert.ok(restored, "lowercase balance capability must allow restoring a saved canonical model");
      assert.equal(restored.modelId, "GLM-5.3-Flash");
      assert.equal(await resolveRuntimeForSession({ providerId: `account:${family}-start-plan`, modelId: "GLM-5.3" }, "3.17.2"), false,
        "a model absent from the confirmed Start entitlement list must be unavailable");

      api.respond((p, payload) => p.includes("billing/balance") ? { status: 503, payload: {} }
        : { payload: p.includes("subscription/list") ? { code: 200, data: [] } : payload });
      for (const preferredProviderId of [undefined, `builtin:${family}-coding-plan`]) {
        const retry = await resolveRuntime({ appVersion: "3.17.2", preferredProviderId });
        assert.equal(retry.ok, false);
        assert.equal(retry.planUnavailable, false);
        assert.equal(retry.failedStartPlanFamily, family);
      }

      const calls: string[] = [];
      const provider = new ZCodeViewProvider({ subscriptions: [], globalState: {get() {}},
        workspaceState: {get() {}} } as unknown as ExtensionContext);
      Object.assign(provider, { runtime: resolved.runtime, desktopAppVersion: "3.17.2", pushSessionState: async () => {},
        client: { prepareViewChange: async () => {}, endViewChange() {}, setDefaultRuntime(runtime: unknown) {
          assert.equal(runtime, resolved.runtime);
        }, newSession: async () => { calls.push("create"); } },
        post: (msg: {type: string}) => { if (msg.type === "setup") calls.push("setup"); } });
      await provider.newSession();
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
        "oauth:active_provider": family, [`oauth:${family}:access_token`]: "TEST-OAUTH", zcodejwttoken: "OTHER-START-JWT",
      }));
      await provider.newSession();
      assert.deepEqual(calls, ["create", "setup"], "only the previously verified Start login may continue after 503");
    });
  }
  for (const scenario of ["balance offline", "model replaced", "replacement rejected"] as const) {
    test(`${family} new Start chat through first send: ${scenario}`, async t => {
      const dir = fixture(t);
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
        "oauth:active_provider": family, zcodejwttoken: "TEST-START-JWT",
      }));
      fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family,
        providerFamilyConnectionSelections: { [family]: { kind: "start-plan" } },
      }));
      const api = mockPlanQuotaApi(t);
      const original = { providerId: `account:${family}-start-plan`, modelId: "GLM-5.3-Flash" };
      const replacement = { ...original, modelId: "GLM-5.3" };
      let entitledModel = original.modelId;
      let offline = false;
      api.respond((p, payload) => {
        if (!p.includes("billing/balance")) return { payload };
        if (offline) return { status: 503, payload: {} };
        return { payload: { code: 0, data: {
          plans: [{ user_plan_id: "start", plan_id: "zcode-v3-start-plan", status: "active" }],
          balances: [{ user_plan_id: "start", capabilities: ["model:" + entitledModel.toLowerCase()] }],
        } } };
      });
      const appVersion = "3.17.2";
      const initial = await resolveRuntime({ appVersion });
      assert.ok(initial.runtime);
      offline = scenario === "balance offline";
      if (!offline) entitledModel = replacement.modelId;
      let current = offline ? { providerId: `account:${family}-individual-coding-plan`, modelId: "GLM-5.3" } : original;
      const snapshot = () => ({ session: { sessionId: "NEW" }, settings: {
        model: { current, available: [{ ref: original }] },
      } });
      const switches: typeof original[] = [];
      const sends: typeof original[] = [];
      const client = new ZCodeClient({ binaryPath: "/unused", workspacePath: "/test", runtime: initial.runtime,
        resolveSessionRuntime: m => resolveRuntimeForSession(m, appVersion), isSessionModelAvailable, onEvent() {} });
      t.after(() => client.dispose());
      Object.assign(client, {
        subscribeConversation: async () => {}, startPlanQuota() {}, refreshSkillCatalog() {}, refreshSubagentCatalog() {},
        sendRequest: async (method: string, params: {type?: string; payload?: {provider: string; model: string}}) => {
          if (method === "session/create") return { session: { sessionId: "NEW" } };
          if (method === "session/subscribe") return { snapshot: snapshot() };
          if (method === "session/read") return snapshot();
          if (method === "v4/command" && params.type === "switchModelConfig") {
            const target = { providerId: params.payload!.provider, modelId: params.payload!.model };
            switches.push(target);
            if (scenario === "replacement rejected") throw new Error("Model unavailable in workspace");
            current = target;
            return { status: "accepted" };
          }
          if (method === "session/send" || (method === "v4/command" && params.type === "sendText")) sends.push(current);
          return {};
        },
      });
      const view = new ZCodeViewProvider({ subscriptions: [], globalState: {get() {}},
        workspaceState: {get() {}} } as unknown as ExtensionContext);
      let offeredModels: string[] | undefined;
      Object.assign(view, { client, runtime: initial.runtime, desktopAppVersion: appVersion,
        newSessionDefaults: () => ({ model: original }), rememberSession() {}, pushSessionState: async () => {},
        post(msg: {type: string; needsSelection?: boolean; available?: {modelId: string}[]}) {
          if (msg.type === "models" && msg.needsSelection) offeredModels = msg.available?.map(m => m.modelId);
        } });
      const expected = offline ? original : replacement;
      if (scenario === "replacement rejected") {
        await assert.rejects(view.newSession());
        await assert.rejects(client.sendMessage("test"));
        await assert.rejects(client.insertQueuedMessage("queued"));
        assert.deepEqual(sends, []);
        assert.deepEqual(offeredModels, [replacement.modelId]);
      } else {
        await view.newSession();
        await client.sendMessage("test");
        assert.deepEqual(client.confirmedModel(), expected);
        assert.deepEqual(sends, [expected]);
      }
      assert.ok(switches.length > 0);
      for (const target of switches) assert.deepEqual(target, expected);
    });
  }
  test(`${family} Start Plan uses the ZCode JWT balance buckets`, async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:active_provider": family, zcodejwttoken: "TEST-ZCODE-JWT" }));
    const https = require("https") as typeof import("https");
    const { EventEmitter } = require("events") as typeof import("events");
    const originalGet = https.get;
    const requests: Array<{ host: string; path: string; authorization?: string }> = [];
    https.get = ((input: string | URL, options: { headers?: Record<string, string> }, callback: (response: unknown) => void) => {
      const url = new URL(String(input));
      requests.push({ host: url.hostname, path: url.pathname + url.search, authorization: options.headers?.Authorization });
      const response = new EventEmitter();
      const request = new EventEmitter() as import("events").EventEmitter & { setTimeout: () => void; destroy: () => void };
      request.setTimeout = () => {};
      request.destroy = () => {};
      process.nextTick(() => {
        callback(response);
        response.emit("data", JSON.stringify({
          code: 0,
          data: {
            server_time: 2000000000,
            plans: [
              { user_plan_id: "trial-active", plan_id: "zcode-start-plan-trial", name: "Start Plan", status: "active", starts_at: 1900000000, ends_at: 2100000000 },
              { user_plan_id: "other-active", plan_id: "coding-plan-pro", name: "Coding Plan Pro", status: "active" },
              { user_plan_id: "trial-expired", plan_id: "zcode-start-plan-old", name: "Start Plan", status: "active", starts_at: 1800000000, ends_at: 1999999999 },
            ],
            balances: [
              { user_plan_id: "trial-active", plan_id: "zcode-start-plan-trial", show_name: "GLM-5.3", total_units: "3000000", remaining_units: "2400000", available_units: "2200000", expires_at: 2000100000 },
              { user_plan_id: "trial-active", plan_id: "zcode-start-plan-trial", show_name: "GLM-5.3-Flash", total_units: 5000000, remaining_units: 2500000, available_units: 2400000, expires_at: 2000200000 },
              { user_plan_id: "other-active", plan_id: "coding-plan-pro", show_name: "Unrelated plan", total_units: 100, remaining_units: 99, expires_at: 2000200000 },
              { user_plan_id: "trial-expired", plan_id: "zcode-start-plan-old", show_name: "Expired trial", total_units: 100, remaining_units: 80, expires_at: 2000200000 },
              { user_plan_id: "orphan", plan_id: "missing-plan", show_name: "Unattributed", total_units: 100, remaining_units: 50, expires_at: 2000200000 },
            ],
          },
        }));
        response.emit("end");
      });
      return request;
    }) as unknown as typeof https.get;
    t.after(() => { https.get = originalGet; });

    const quota = await fetchPlanQuota({ family, kind: "start-plan" }, "3.14.4");
    assert.deepEqual(quota.map(row => [row.label, row.remainingPercent, row.remainingCount, row.nextResetTime]), [
      ["GLM-5.3", 80, 2400000, 2000100000000],
      ["GLM-5.3-Flash", 50, 2500000, 2000200000000],
    ]);
    assert.deepEqual(requests, [{
      host: "zcode.z.ai",
      path: "/api/v1/zcode-plan/billing/balance?app_version=3.14.4",
      authorization: "Bearer TEST-ZCODE-JWT",
    }]);
  });
}


test("Start model quotas keep separate gift periods without granting extra models", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel", zcodejwttoken: "TEST-JWT",
  }));
  const daily = { user_plan_id: "trial", show_name: "Daily", capabilities: ["model:GLM-5.4-Flash"],
    total_units: 100, remaining_units: 80 };
  const night = { ...daily, user_plan_id: "gift", bucket_id: "night", period_start: 2000, period_end: 3000 };
  mockPlanQuotaApi(t).respond(() => ({ payload: { code: 0, data: {
    server_time: 2100,
    plans: [
      { user_plan_id: "trial", name: "Start Plan", status: "active" },
      { user_plan_id: "gift", name: "Night promotion", status: "active" },
    ],
    balances: [daily, night, night, { ...night, period_start: 900, period_end: 2000 },
      { ...night, bucket_id: "unrelated", capabilities: ["model:Other"] }],
  } } }));
  const access = await readStartPlanAccess("bigmodel");
  assert.deepEqual(access?.models, ["GLM-5.4-Flash"]);
  assert.deepEqual(access.quota.map(row => [row.startBucket?.models, row.startBucket?.planName,
    row.startBucket?.startsAt, row.startBucket?.endsAt]), [
    [["GLM-5.4-Flash"], "Start Plan", undefined, undefined],
    [["GLM-5.4-Flash"], "Night promotion", 2000000, 3000000],
  ]);
});

test("Start model catalog and quota use the same active balance periods", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel", zcodejwttoken: "TEST-JWT",
  }));
  let now = 2100;
  const bucket = (model: string, start: number, end: number) => ({
    user_plan_id: "trial", capabilities: ["model:" + model], period_start: start, period_end: end,
    total_units: 100, remaining_units: 80,
  });
  mockPlanQuotaApi(t).respond(() => ({ payload: { code: 0, data: {
    server_time: now, plans: [{ user_plan_id: "trial", name: "Start Plan", status: "active" }],
    balances: [bucket("Current", 1500, 2100), bucket("Current", 2100, 2200),
      bucket("ExpiredOnly", 1500, 2100), bucket("FutureOnly", 2200, 2300)],
  } } }));
  const access = await readStartPlanAccess("bigmodel");
  assert.deepEqual(access?.models, ["Current"]);
  assert.deepEqual(access?.quota.map(row => row.startBucket?.models), [["Current"], ["FutureOnly"]]);
  now = 2200;
  assert.deepEqual((await readStartPlanAccess("bigmodel"))?.models, ["FutureOnly"]);
  now = 2300;
  assert.equal(await readStartPlanAccess("bigmodel"), null);
});

test("Start Plan startup shares its validated balance across login, resume and quota", async t => {
  const dir = fixture(t);
  const family = "bigmodel";
  const version = "3.19.1";
  const model = { providerId: "builtin:bigmodel-start-plan", modelId: "GLM-5.3-Flash" };
  const credentials = (jwt?: string) => fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": family, zcodejwttoken: jwt,
  }));
  credentials("TEST-FIRST");
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family,
    providerFamilyConnectionSelections: { [family]: { kind: "start-plan" } },
  }));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {} }));
  const api = mockPlanQuotaApi(t);
  api.respond(() => ({ payload: { code: 0, data: {
    plans: [{ user_plan_id: "trial", plan_id: "zcode-start-plan", status: "active" }],
    balances: [{ user_plan_id: "trial", capabilities: ["model:glm-5.3-flash"], total_units: 100, remaining_units: 80 }],
  } } }));
  const check = createStartupStartPlanCheck();
  assert.equal((await resolveRuntime({ appVersion: version, startPlanAccess: check })).runtime?.apiKey, "TEST-FIRST");
  const resumed = await resolveRuntimeForSession(model, version, { startPlanAccess: check });
  assert.ok(resumed && resumed.apiKey === "TEST-FIRST");
  const quota = await fetchPlanQuota({ family, kind: "start-plan" }, version, check);
  assert.equal(quota[0]?.remainingPercent, 80);
  assert.equal(api.requests.length, 1);

  credentials("TEST-SECOND");
  assert.equal((await resolveRuntime({ appVersion: version, startPlanAccess: check })).runtime?.apiKey, "TEST-SECOND");
  assert.equal(api.requests.at(-1)?.headers.Authorization, "Bearer TEST-SECOND");
  await fetchPlanQuota({ family, kind: "start-plan" }, "3.19.2", check);
  assert.equal(api.requests.length, 3);
  assert.match(api.requests.at(-1)!.path, /app_version=3\.19\.2/);
  credentials();
  assert.deepEqual(await fetchPlanQuota({ family, kind: "start-plan" }, "3.19.2", check), []);
  assert.equal(api.requests.length, 3);
});

test("personal Coding Plan reuses only a confirmed subscription for the same startup credential", async t => {
  const dir = fixture(t);
  const family = "bigmodel";
  const version = "3.19.1";
  const model = { providerId: "account:bigmodel-individual-coding-plan", modelId: "GLM-5.3" };
  const login = (value: string) => fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": family, "oauth:bigmodel:access_token": value,
  }));
  login("TEST-OAUTH-FIRST");
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family,
    providerFamilyConnectionSelections: { [family]: { kind: "individual-coding-plan" } },
  }));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    "builtin:bigmodel-coding-plan": { kind: "anthropic", models: { "GLM-5.3": {} } },
  } }));
  let issued = 0;
  const api = mockPlanQuotaApi(t, () => ({ code: 200, data: {
    accessToken: "TEST-PAT-" + ++issued, tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
  } }));
  const subscriptionCalls = () => api.requests.filter(r => r.path.endsWith("/subscription/list"));
  const checks = createStartupPlanChecks();
  assert.equal((await resolveRuntime({ appVersion: version, ...checks })).runtime?.apiKey, "TEST-PAT-1");
  assert.ok(await resolveRuntimeForSession(model, version, checks));
  assert.equal(subscriptionCalls().length, 1);
  assert.ok(await resolveRuntimeForSession(model, version));
  assert.equal(subscriptionCalls().length, 2, "a later operation should check independently");

  login("TEST-OAUTH-SECOND");
  assert.ok(await resolveRuntimeForSession(model, version, checks));
  assert.equal(subscriptionCalls().length, 3);
  assert.equal(subscriptionCalls().at(-1)?.headers.Authorization, "TEST-PAT-2");

  await assert.rejects(async () => {
    api.respond(() => ({ status: 503, payload: {} }));
    await checks.personalPlanEntitlement(family, "TEST-UNAVAILABLE");
  });
  api.respond((_path, payload) => ({ payload }));
  assert.equal(await checks.personalPlanEntitlement(family, "TEST-UNAVAILABLE"), true);
  assert.equal(subscriptionCalls().length, 5);
});

test("Coding Plan authentication preserves legacy desktops and recognizes PAT releases", () => {
  for (const version of [null, "", "invalid", "3.12.3", "3.14.4", "3.15.0"]) assert.equal(usesProjectTokens(version), false);
  for (const version of ["3.15.1", "3.16.2", "4.0.0"]) {
    assert.equal(usesProjectTokens(version), true);
  }
  for (const version of ["3.12.3", "3.14.4", "3.15.0"]) assert.equal(usesLegacyPlanKeys(version), true);
  for (const version of [null, "", "invalid", "3.15.1", "3.17.2"]) assert.equal(usesLegacyPlanKeys(version), false);
});

for (const family of ["bigmodel", "zai"] as const) {
  test(`${family} unknown desktop version can reuse a stored personal key when project tokens cannot be issued`, async t => {
    const dir = fixture(t);
    const providerId = `account:${family}-individual-coding-plan`;
    const key = "TEST-STORED-LEGACY-KEY";
    const stored = { [`account-provider:coding-plan:${providerId}:account:old:api-key`]: key };
    const file = path.join(dir, "credentials.json");
    fs.writeFileSync(file, JSON.stringify(stored));
    fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: family,
      providerFamilyConnectionSelections: { [family]: { kind: "individual-coding-plan" } },
    }));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
      [`builtin:${family}-coding-plan`]: { kind: "anthropic", models: { "GLM-5.3": {} } },
    } }));
    const api = mockPlanQuotaApi(t);
    const quota = { family, kind: "individual-coding-plan" } as const;
    assert.equal((await resolveProviderRequestAuth(providerId, null))?.apiKey, key);
    assert.equal((await resolveRuntime({ appVersion: null })).runtime?.apiKey, key);
    assert.equal((await fetchPlanQuota(quota, null)).length, 2);
    assert.ok(api.requests.some(request => request.path === "/api/biz/subscription/list" && request.headers.Authorization === key));
    assert.ok(api.requests.some(request => request.path === "/api/monitor/usage/quota/limit" && request.headers.Authorization === key));
    assert.equal(await resolveProviderRequestAuth(providerId, "3.17.2"), null);
    const rejected = crypto.createHash("sha256").update(key).digest("hex");
    assert.equal(await resolveProviderRequestAuth(providerId, null, rejected), null);
    assert.equal(await tryPlanOAuth(family, { organizationId: "org-current", projectId: "project-current" }, null), null);

    fs.writeFileSync(file, JSON.stringify({ ...stored, [`oauth:${family}:access_token`]: "TEST-LOGIN" }));
    let status = 503;
    api.respond((requestPath, payload) => requestPath.endsWith("/access_tokens")
      ? { status, payload: { code: status } } : { payload });
    for (const transient of [503, 429]) {
      status = transient;
      assert.equal((await resolveRuntime({ appVersion: null })).runtime?.apiKey, key);
      assert.equal((await resolveProviderRequestAuth(providerId, null))?.apiKey, key);
      assert.equal(await resolveProviderRequestAuth(providerId, null, rejected), null);
      assert.equal(await resolveProviderRequestAuth(providerId, "3.17.2"), null);
      assert.equal(await tryPlanOAuth(family, { organizationId: "org-current", projectId: "project-current" }, null), null);
    }
    for (const rejectedStatus of [401, 403]) {
      status = rejectedStatus;
      assert.equal(await resolveProviderRequestAuth(providerId, null), null);
    }
    status = 404;
    assert.equal((await resolveProviderRequestAuth(providerId, null))?.apiKey, key);
    api.respond((requestPath, payload) => {
      if (!requestPath.endsWith("/access_tokens")) return { payload };
      fs.writeFileSync(file, JSON.stringify({ ...stored, [`oauth:${family}:access_token`]: "OTHER-LOGIN" }));
      return { status: 503, payload: { code: 503 } };
    });
    assert.equal(await resolveProviderRequestAuth(providerId, null), null, "an account switch during issuance prevents fallback");
    assert.equal(api.requests.some(request => request.path.includes("/copy/")), false);
    assert.equal(api.requests.some(request => request.path.includes("/api/auth/z/login")), false);
  });

  test(`${family} unknown desktop version issues a project token before any legacy key`, async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
      [`oauth:${family}:access_token`]: "TEST-LOGIN",
      [`account-provider:coding-plan:account:${family}-individual-coding-plan:account:old:api-key`]: "TEST-OLD-KEY",
    }));
    const { requests } = mockPlanQuotaApi(t);
    assert.equal((await resolveProviderRequestAuth(`account:${family}-individual-coding-plan`, null))?.apiKey, "TEST-PAT");
    const issue = requests.find(r => r.path.endsWith("/access_tokens"));
    assert.deepEqual(JSON.parse(issue?.body ?? "null"), { clientType: "zcode", clientVersion: "3.15.1" });
    assert.equal(requests.some(r => r.path.includes("/copy/")), false);
  });

  test(`${family} unknown desktop version uses the legacy key only when project tokens are unsupported`, async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ [`oauth:${family}:access_token`]: "TEST-LOGIN" }));
    const api = mockPlanQuotaApi(t);
    let failure: { status: number; code: number } = { status: 200, code: 404 };
    api.respond((requestPath, payload) => requestPath.endsWith("/access_tokens")
      ? { status: failure.status, payload: { code: failure.code } } : { payload });
    for (const next of [{ status: 503, code: 503 }, { status: 429, code: 429 }, { status: 403, code: 403 }, { status: 401, code: 401 }]) {
      failure = next;
      assert.equal(await tryPlanOAuth(family, undefined, null), null, `HTTP ${next.status} keeps the project-token error`);
    }
    assert.equal(api.requests.some(r => r.path.includes("/copy/") || r.method === "POST" && r.path.endsWith("/api_keys")), false);
    for (const next of [{ status: 200, code: 404 }, { status: 404, code: 404 }]) {
      failure = next;
      api.requests.length = 0;
      assert.equal((await tryPlanOAuth(family, undefined, null))?.apiKey, "TEST-PERSONAL-KEY-ID.TEST-ONLY-SECRET");
      assert.ok(api.requests.some(r => r.path.endsWith("/access_tokens")), "the project token is always tried first");
    }
    assert.ok(api.requests.length > 0);
    failure = { status: 404, code: 404 };
    api.requests.length = 0;
    assert.equal(await tryPlanOAuth(family, undefined, "3.17.2"), null, "a known PAT desktop never copies legacy secrets");
    assert.equal(api.requests.some(r => r.path.includes("/copy/")), false);
  });
}

test("a 401 prevents both runtime refresh paths from reinstalling a stored personal key", async t => {
  const dir = fixture(t);
  const file = path.join(dir, "credentials.json");
  const providerId = "account:bigmodel-individual-coding-plan";
  const model = { providerId, modelId: "test" };
  const saveKey = (apiKey: string) => fs.writeFileSync(file, JSON.stringify({
    [`account-provider:coding-plan:${providerId}:account:old:api-key`]: apiKey,
  }));
  saveKey("TEST-OLD-STORED-KEY");
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    [providerId]: { kind: "anthropic", models: { test: {} } },
  } }));
  mockPlanQuotaApi(t);
  const initial = await resolveRuntime({ preferredProviderId: providerId, preferredModelId: "test", appVersion: null });
  assert.ok(initial.ok && initial.runtime);
  const client = new ZCodeClient({
    binaryPath: "/unused", workspacePath: "/test", desktopAppVersion: null, runtime: initial.runtime,
    resolveSessionRuntime: candidate => resolveRuntimeForSession(candidate, null), onEvent: () => {},
  });
  t.after(() => client.dispose());
  const state = client as unknown as {
    loginStale: boolean; sessionRuntime: { apiKey: string } | null; sessionId: string;
    pending: Map<number, unknown>; write: (reply: unknown) => void; handleLine: (line: string) => void;
    handleProviderRuntimeHeaders: (id: number, params: unknown) => Promise<void>;
    alignSessionRuntime: (candidate: typeof model) => Promise<void>;
  };
  const replies: Array<{ result: { headersApplied: boolean; requestAuth?: { apiKey: string } } }> = [];
  state.write = reply => replies.push(reply as typeof replies[number]);
  state.sessionId = "A";
  state.pending.set(1, { reject() {} });
  state.handleLine(JSON.stringify({ id: 1, error: { code: 401, message: "Unauthorized" } }));

  await state.handleProviderRuntimeHeaders(2, { providerId });
  assert.equal(replies.at(-1)?.result.headersApplied, false);
  await state.alignSessionRuntime(model);
  assert.equal(state.sessionRuntime?.apiKey, undefined);
  assert.equal(state.loginStale, true);

  saveKey("TEST-NEW-STORED-KEY");
  await state.alignSessionRuntime(model);
  assert.equal(state.sessionRuntime?.apiKey, "TEST-NEW-STORED-KEY");
  await state.handleProviderRuntimeHeaders(3, { providerId });
  assert.equal(replies.at(-1)?.result.requestAuth?.apiKey, "TEST-NEW-STORED-KEY");
  assert.equal(state.loginStale, false);
});

for (const linked of [false, true]) test(`PAT refresh keeps a still-valid token through temporary outages only (linked=${linked})`, async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:bigmodel:access_token": "TEST-LOGIN",
    ...(linked ? {
      "oauth:active_provider": "bigmodel",
      "oauth:bigmodel:user_info": JSON.stringify({id:"person",username:"test",displayName:"Test"}),
      "oauth:linked_bigmodel": JSON.stringify({userId:"person",customerId:"customer",accessToken:"TEST-LINKED"}),
    } : {}),
  }));
  let issued = 0;
  let status = 200;
  const api = mockPlanQuotaApi(t, () => ({ code: 200, data: {
    accessToken: `TEST-PAT-${status === 200 ? ++issued : "UNUSED"}`, tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
  } }));
  api.respond((requestPath, payload) => requestPath.endsWith("/access_tokens") && status !== 200
    ? { status, payload: { code: status } } : { payload });
  const issues = () => api.requests.filter(r => r.path.endsWith("/access_tokens")).length;
  const resolve = (rejected?: string) => tryPlanOAuth("bigmodel", undefined, "3.17.2", rejected);
  assert.equal((await resolve())?.apiKey, "TEST-PAT-1");

  const originalNow = Date.now;
  t.after(() => { Date.now = originalNow; });
  Date.now = () => originalNow() + 500_000;
  status = 503;
  const [deferred, shared] = await Promise.all([resolve(), resolve()]);
  assert.equal(deferred?.apiKey, "TEST-PAT-1");
  assert.equal(shared?.apiKey, "TEST-PAT-1");
  assert.equal(issues(), 2);
  assert.equal((await resolve())?.apiKey, "TEST-PAT-1", "retries wait for the short backoff");
  assert.equal(issues(), 2);

  status = 401;
  Date.now = () => originalNow() + 510_000;
  assert.equal(await resolve(), null, "authentication failures never reuse the old token");
  status = 200;
  assert.equal((await resolve())?.apiKey, "TEST-PAT-2");

  status = 503;
  Date.now = () => originalNow() + 1_010_000;
  const fingerprint = crypto.createHash("sha256").update("TEST-PAT-2").digest("hex");
  assert.equal(await resolve(fingerprint), null, "a rejected token is not kept");
  status = 200;
  assert.equal((await resolve())?.apiKey, "TEST-PAT-3");
  status = 503;
  Date.now = () => originalNow() + 2_000_000;
  assert.equal(await resolve(), null, "an expired token is not kept");
});

test("PAT refresh never reuses the previous account's token after an outage", async t => {
  const dir = fixture(t);
  const file = path.join(dir, "credentials.json");
  fs.writeFileSync(file, JSON.stringify({ "oauth:bigmodel:access_token": "TEST-LOGIN-A" }));
  let status = 200;
  const api = mockPlanQuotaApi(t);
  api.respond((requestPath, payload) => requestPath.endsWith("/access_tokens") && status !== 200
    ? { status, payload: { code: status } } : { payload });
  const resolve = () => tryPlanOAuth("bigmodel", undefined, "3.17.2");
  assert.equal((await resolve())?.apiKey, "TEST-PAT");

  const originalNow = Date.now;
  t.after(() => { Date.now = originalNow; });
  Date.now = () => originalNow() + 500_000;
  status = 503;
  api.hold(async (_method, requestPath) => {
    if (requestPath.endsWith("/access_tokens")) fs.writeFileSync(file, JSON.stringify({ "oauth:bigmodel:access_token": "TEST-LOGIN-B" }));
  });
  assert.equal(await resolve(), null);
  api.hold(undefined);
  fs.writeFileSync(file, JSON.stringify({ "oauth:bigmodel:access_token": "TEST-LOGIN-A" }));
  assert.equal((await resolve())?.apiKey, "TEST-PAT", "the same account still survives the outage");

  Date.now = () => originalNow() + 595_000;
  const read = writableFs.readFileSync;
  t.after(() => { writableFs.readFileSync = read; });
  api.hold(async (_method, requestPath) => {
    if (!requestPath.endsWith("/access_tokens")) return;
    writableFs.readFileSync = ((name: fs.PathOrFileDescriptor, ...args: unknown[]) => {
      if (String(name).endsWith("credentials.json")) {
        Date.now = () => originalNow() + 700_000;
        writableFs.readFileSync = read;
      }
      return (read as (...values: unknown[]) => unknown)(name, ...args);
    }) as typeof fs.readFileSync;
  });
  assert.equal(await resolve(), null, "a token that expires while credentials are re-read is not returned");
});

for (const family of ["bigmodel", "zai"] as const) {
  for (const teamPlan of [false, true]) {
    test(`${family} ${teamPlan ? "team" : "personal"} PAT uses endpoint-specific headers, shares refresh, and never copies secrets`, async t => {
      const dir = fixture(t);
      const login = family === "zai" ? "TEST-DESKTOP-BUSINESS" : "TEST-OAUTH";
      const credentials = { [`oauth:${family}:access_token`]: login };
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify(credentials));
      let issued = 0;
      const { requests } = mockPlanQuotaApi(t, () => ({ code: "200", data: {
        accessToken: `TEST-PAT-${++issued}`, tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
      } }));
      const team = teamPlan ? { organizationId: "org-current", projectId: "project-current" } : undefined;
      const resolve = () => tryPlanOAuth(family, team, "3.16.2");
      const [first, shared] = await Promise.all([resolve(), resolve()]);
      assert.equal(first?.apiKey, "TEST-PAT-1");
      assert.deepEqual(shared, first);
      assert.equal(issued, 1);
      assert.equal((await resolve())?.apiKey, "TEST-PAT-1");
      assert.equal(requests.find(r => r.path.endsWith("getCustomerInfo"))?.headers.Authorization, login);
      assert.equal(requests.find(r => r.path.endsWith("/api_keys"))?.headers.Authorization, !team && family === "zai" ? `Bearer ${login}` : login);
      const issue = requests.find(r => r.path.endsWith("/access_tokens"));
      assert.equal(issue?.headers.Authorization, `Bearer ${login}`);
      assert.deepEqual(JSON.parse(issue?.body ?? "null"), { clientType: "zcode", clientVersion: "3.16.2" });
      assert.equal(requests.some(r => r.path.includes("/copy/")), false);
      assert.equal(requests.some(r => r.path === "/api/auth/z/login"), false);
      assert.equal(first?.apiKeyId, teamPlan ? "TEST-TEAM-KEY-ID" : "TEST-PERSONAL-KEY-ID");

      const originalNow = Date.now;
      Date.now = () => originalNow() + 500_000;
      t.after(() => { Date.now = originalNow; });
      assert.equal((await resolve())?.apiKey, "TEST-PAT-2", "refresh before expiry");
      const fingerprint = crypto.createHash("sha256").update("TEST-PAT-2").digest("hex");
      assert.equal((await tryPlanOAuth(family, team, "3.16.2", fingerprint))?.apiKey, "TEST-PAT-3");
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ ...credentials, [`oauth:${family}:access_token`]: "TEST-OTHER-LOGIN" }));
      assert.equal((await resolve())?.apiKey, "TEST-PAT-4", "a new login cannot reuse the old token");
    });
  }
}

for (const data of [
  { enable: false },
  { accessToken: "TEST-PAT", tokenType: "Bearer", expiresIn: 600 },
  { accessToken: "TEST-PAT", tokenType: "Bearer", expiresIn: 600, expiresAt: 1 },
]) {
  test(`disabled or malformed PAT does not fall back to stored keys: ${JSON.stringify(data)}`, async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
      "oauth:bigmodel:access_token": "TEST-OAUTH",
      "account-provider:coding-plan:account:bigmodel-individual-coding-plan:account:old:api-key": "TEST-OLD-KEY",
    }));
    const { requests } = mockPlanQuotaApi(t, () => ({ code: 200, data }));
    assert.equal(await tryPlanOAuth("bigmodel", undefined, "3.16.2"), null);
    assert.equal(requests.some(r => r.path.includes("/copy/")), false);
    assert.deepEqual(await fetchPlanQuota({ family: "bigmodel", kind: "individual-coding-plan" }, "3.16.2"), []);
    assert.equal(requests.some(r => r.path.includes("/quota/limit")), false);
  });
}


for (const family of ["bigmodel", "zai"] as const) test(`${family} request-time legacy login exchanges only when the stored key was rejected`, async t => {
  const dir = fixture(t);
  const providerId = `account:${family}-individual-coding-plan`;
  const stored = "TEST-STORED-LEGACY-KEY";
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    [`oauth:${family}:access_token`]: "TEST-OAUTH",
    [`account-provider:coding-plan:${providerId}:account:old:api-key`]: stored,
  }));
  const { requests } = mockPlanQuotaApi(t);
  assert.equal((await resolveProviderRequestAuth(providerId, "3.14.4"))?.apiKey, stored);
  assert.equal(requests.length, 0);
  const fingerprint = crypto.createHash("sha256").update(stored).digest("hex");
  assert.equal((await resolveProviderRequestAuth(providerId, "3.14.4", fingerprint))?.apiKey,
    "TEST-PERSONAL-KEY-ID.TEST-ONLY-SECRET");
  assert.equal(requests.filter(request => request.path.endsWith("/api_keys")).length, 1);
});

for (const version of ["3.14.4", "3.15.1", "3.16.2"]) {
  test(`runtime and request-time login select the correct authentication for desktop ${version}`, async t => {
    const dir = fixture(t);
    const providerId = "account:zai-individual-coding-plan";
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: { [providerId]: {
      kind: "anthropic", models: { "glm-test": {} }, options: { apiKey: "TEST-STALE-CONFIG-KEY" },
    } } }));
    fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
      providerFamilyDomain: "zai", modelProviderFamilyModes: { zai: "oauth" },
    }));
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
      "oauth:zai:access_token": "TEST-OAUTH",
      [`account-provider:coding-plan:${providerId}:account:old:api-key`]: "TEST-LEGACY-ACCOUNT-KEY",
    }));
    const { requests } = mockPlanQuotaApi(t, () => ({ code: 200, data: {
      enable: true, accessToken: "TEST-PAT", tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
    } }));
    const result = await resolveRuntime({ preferredProviderId: providerId, preferredModelId: "glm-test", appVersion: version });
    assert.equal(result.ok, true);
    const expected = version === "3.14.4" ? "TEST-LEGACY-ACCOUNT-KEY" : "TEST-PAT";
    assert.equal(result.runtime?.apiKey, expected);
    assert.equal((await resolveProviderRequestAuth(providerId, version))?.apiKey, expected);
    const session = await resolveRuntimeForSession({ providerId, modelId: "glm-test" }, version);
    assert.ok(session);
    assert.equal(session.apiKey, expected);
    assert.equal(result.runtime?.apiKeyId, version === "3.14.4" ? undefined : "TEST-PERSONAL-KEY-ID");
    if (version === "3.14.4") assert.ok(requests.every(request => request.path === "/api/biz/subscription/list"),
      "stored keys still require entitlement validation, without repeating key exchange");
  });
}

test("PAT refresh failures do not reuse the last token and can recover on the next request", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "TEST-OAUTH" }));
  let fail = false;
  void mockPlanQuotaApi(t, () => fail ? { code: 403, data: {} } : { code: 0, data: {
    accessToken: "TEST-PAT", tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
  } });
  assert.equal((await tryPlanOAuth("bigmodel", undefined, "3.16.2"))?.apiKey, "TEST-PAT");
  const originalNow = Date.now;
  Date.now = () => originalNow() + 700_000;
  t.after(() => { Date.now = originalNow; });
  fail = true;
  assert.equal(await tryPlanOAuth("bigmodel", undefined, "3.16.2"), null);
  fail = false;
  assert.equal((await tryPlanOAuth("bigmodel", undefined, "3.16.2"))?.apiKey, "TEST-PAT");
});

test("PAT creation uses the dedicated Coding Plan key and usage scene", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "TEST-OAUTH" }));
  const { requests } = mockPlanQuotaApi(t, () => ({ code: 200, data: {
    accessToken: "TEST-PAT", tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
  } }), []);
  const result = await tryPlanOAuth("bigmodel", { organizationId: "org-current", projectId: "project-current" }, "3.16.2");
  assert.equal(result?.apiKeyId, "TEST-CREATED-KEY-ID");
  assert.deepEqual(JSON.parse(requests.find(r => r.method === "POST" && r.path.endsWith("/api_keys"))?.body ?? "null"), {
    name: "zcode-team-api-key", keyType: 2, usageScene: 1,
  });
});

test("3.19 linked BigModel team login offers its model and admits the first message", async t => {
  const dir = fixture(t);
  const appVersion = "3.19.0";
  const model = { providerId: "account:bigmodel-team-coding-plan", modelId: "GLM-5.3" };
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "zai_cn",
    "oauth:zai_cn:access_token": "TEST-SESSION",
    "oauth:zai_cn:user_info": JSON.stringify({ user_id: "person" }),
    "oauth:linked_bigmodel": JSON.stringify({ userId: "person", customerId: "customer", accessToken: "TEST-LINKED" }),
  }));
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: { bigmodel: {
      kind: "team-coding-plan", organizationId: "org-current", projectId: "project-current",
    } },
  }));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
    [model.providerId]: { kind: "anthropic", models: { [model.modelId]: {} } },
  } }));
  const catalog = path.join(dir, "runtime", "provider", "test", "zcode-builtin.json");
  fs.mkdirSync(path.dirname(catalog), { recursive: true });
  fs.writeFileSync(catalog, JSON.stringify({ config: { providerConfigRules: { providerRules: [{
    providerId: model.providerId, providerName: "Fixture team plan",
    config: { access: { type: "zhipu-account", accountType: "bigmodel", mode: "team-coding-plan" },
      builtinModelIds: [model.modelId] },
  }] } } }));
  const api = mockPlanQuotaApi(t);
  const resolved = await resolveRuntime({ appVersion });
  assert.ok(resolved.runtime, "linked team credentials must resolve on startup");
  assert.ok(resolved.picker.some(m => m.providerId === model.providerId && m.modelId === model.modelId
    && m.providerName === "Fixture team plan" && !m.disabledReason));
  assert.equal(resolved.runtime.apiKey, "TEST-PAT");
  assert.equal(api.requests.find(r => r.path.endsWith("getCustomerInfo"))?.headers.Authorization, "TEST-LINKED");

  const client = new ZCodeClient({ binaryPath: "/unused", workspacePath: "/test", runtime: resolved.runtime,
    resolveSessionRuntime: m => resolveRuntimeForSession(m, appVersion), isSessionModelAvailable, onEvent() {} });
  t.after(() => client.dispose());
  const snapshot = { session: { sessionId: "NEW" }, settings: { model: { current: model, available: [{ ref: model }] } } };
  const sends: unknown[] = [];
  Object.assign(client, {
    subscribeConversation: async () => {}, startPlanQuota() {}, refreshSkillCatalog() {}, refreshSubagentCatalog() {},
    sendRequest: async (method: string, params: { type?: string }) => {
      if (method === "session/create") return { session: snapshot.session };
      if (method === "session/subscribe") return { snapshot };
      if (method === "session/read") return snapshot;
      if (method === "session/send" || (method === "v4/command" && params.type === "sendText")) sends.push(params);
      return {};
    },
  });
  await client.newSession({ model }, model);
  await client.sendMessage("linked team first message");
  assert.deepEqual(client.confirmedModel(), model);
  assert.equal(sends.length, 1);
  assert.match(JSON.stringify(sends[0]), /linked team first message/);
});

for (const active of ["bigmodel", "zai", "zai_cn"]) for (const teamPlan of [true, false]) {
  test(`3.19 BigModel ${teamPlan ? "team" : "personal"} exchange uses the business credential linked to the active ${active} login`, async t => {
    const dir = fixture(t);
    const credentials = {
      "oauth:active_provider": active,
      [`oauth:${active}:access_token`]: "TEST-SESSION",
      [`oauth:${active}:user_info`]: JSON.stringify(active === "bigmodel" ? { id: "person", username: "test", displayName: "Test" } : { user_id: "person" }),
      "oauth:linked_bigmodel": JSON.stringify({ userId: "person", customerId: "customer", accessToken: "TEST-LINKED" }),
    };
    const write = () => fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify(credentials));
    write();
    const api = mockPlanQuotaApi(t);
    const team = teamPlan ? { organizationId: "org-current", projectId: "project-current" } : undefined;
    assert.ok(await tryPlanOAuth("bigmodel", team, "3.19.0"));
    assert.equal(api.requests.find(r => r.path.endsWith("getCustomerInfo"))?.headers.Authorization, "TEST-LINKED");
    credentials["oauth:linked_bigmodel"] = JSON.stringify({userId:"someone-else",customerId:"customer",accessToken:"TEST-FOREIGN"});
    write();
    await tryPlanOAuth("bigmodel", team, "3.19.0");
    assert.ok(!api.requests.some(r => r.headers.Authorization?.includes("TEST-FOREIGN")));
  });
}

for (const [active, linked, bigmodel, zai] of [
  ["bigmodel", false, true, false], ["zai_cn", false, true, false],
  ["zai", false, false, true], ["zai", true, true, true],
] as const) {
  test(`Start Plan JWT follows the desktop family for ${active} with linked account=${linked}`, async t => {
    fs.writeFileSync(path.join(fixture(t), "credentials.json"), JSON.stringify({
      "oauth:active_provider": active, [`oauth:${active}:access_token`]: "TEST-LOGIN",
      [`oauth:${active}:user_info`]: JSON.stringify({user_id:"person"}), zcodejwttoken:"TEST-JWT",
      ...(linked ? {"oauth:linked_bigmodel":JSON.stringify({userId:"person",customerId:"customer",accessToken:"TEST-BUSINESS"})} : {}),
    }));
    for (const [family, allowed] of [["bigmodel",bigmodel],["zai",zai]] as const) {
      assert.equal((await readStartPlanAuth(family))?.apiKey, allowed ? "TEST-JWT" : undefined);
    }
  });
}

test("a team outside customerInfo cannot obtain a project token", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "TEST-OAUTH" }));
  const planApi = mockPlanQuotaApi(t); const { requests } = planApi;
  assert.equal(await tryPlanOAuth("bigmodel", { organizationId: "org-other", projectId: "project-other" }, "3.16.2"), null);
  assert.equal(requests.length, 1);
});

for (const version of ["3.14.4", "3.16.2"]) {
  for (const team of [false, true]) {
    for (const prefixed of [false, true]) {
      test(`Desktop Z.ai business credentials ${version} ${team ? "team" : "personal"} ${prefixed ? "with" : "without"} Bearer skip re-exchange`, async t => {
        const dir = fixture(t);
        fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
          "oauth:zai:access_token": `${prefixed ? "Bearer " : ""}TEST-DESKTOP-BUSINESS`,
        }));
        const api = mockPlanQuotaApi(t, () => ({ code: "200", data: {
          accessToken: "TEST-PROJECT-TOKEN", tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
        } }));
        api.respond((requestPath, payload) => ({ payload: {
          ...payload as object, code: "200",
          ...(requestPath.endsWith("getCustomerInfo") ? { data: { organizations: [
            { organizationId: "other-org", projects: [{ projectId: "other-project", projectType: 1 }] },
            { organizationId: "org-current", organizationName: "默认机构", projects: [
              { projectId: "team-project", projectType: "2", projectName: "默认项目" },
              { projectId: "other-personal", projectType: 1 },
              { projectId: "project-current", projectType: 1, projectName: "默认项目" },
            ] },
          ] } } : {}),
        } }));
        const selectedTeam = team ? { organizationId: "org-current", projectId: "team-project" } : undefined;
        const result = await tryPlanOAuth("zai", selectedTeam, version);
        assert.ok(result?.apiKey);
        const keyRequest = api.requests.find(request => request.path.endsWith("/api_keys"))!;
        assert.ok(keyRequest.path.includes(`/organization/org-current/projects/${team ? "team-project" : "project-current"}/`));
        assert.equal(keyRequest.headers.Authorization, version === "3.16.2" && team
          ? "TEST-DESKTOP-BUSINESS" : "Bearer TEST-DESKTOP-BUSINESS");
        assert.equal(api.requests.some(request => request.path.includes("/api/auth/z/login")), false);
        assert.equal(api.requests.some(request => request.headers.Authorization?.includes("Bearer Bearer")), false);
        assert.equal(api.requests.some(request => request.path.includes("/copy/")), version === "3.14.4");
      });
    }
  }
}

for (const version of ["3.14.4", "3.16.2"]) {
  for (const team of [false, true]) {
    test(`Plan ${version} ${team ? "team" : "personal"} never reuses a key with the wrong name/type`, async t => {
      const dir = fixture(t);
      fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:zai:access_token": "TEST-BUSINESS" }));
      const api = mockPlanQuotaApi(t, () => ({ code: 200, data: {
        accessToken: "TEST-PAT", tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
      } }), [{ name: team ? "zcode-team-api-key" : "unrelated-key", apiKey: "TEST-WRONG-KEY", keyType: 1 }]);
      assert.ok(await tryPlanOAuth("zai", team ? { organizationId: "org-current", projectId: "project-current" } : undefined, version));
      const created = api.requests.find(request => request.method === "POST" && request.path.endsWith("/api_keys"))!;
      assert.ok(created);
      assert.deepEqual(JSON.parse(created.body!), { name: team ? "zcode-team-api-key" : "zcode-api-key",
        ...(team ? { keyType: 2 } : {}), ...(version === "3.16.2" ? { usageScene: 1 } : {}) });
      assert.equal(api.requests.some(request => request.path.includes("TEST-WRONG-KEY")), false);
    });
  }
}

test("personal project selection excludes team-only organizations and matches Desktop's defaults", () => {
  const organizations = [
    { organizationId: "team-only", organizationName: "默认机构", projects: [{ projectId: "team", projectType: " 2 " }] },
    { organizationId: "first", projects: [{ projectId: "first-project" }] },
    { organizationId: "personal", organizationName: "个人默认机构", projects: [
      { projectId: "another" }, { projectId: "default", projectName: "默认项目" },
    ] },
  ];
  assert.deepEqual(pickOrgAndProject({ organizations }), { organizationId: "personal", projectId: "default" });
  assert.deepEqual(pickOrgAndProject({ organizations: organizations.slice(0, 2) }), { organizationId: "first", projectId: "first-project" });
  assert.equal(pickOrgAndProject({ organizations: organizations.slice(0, 1) }), null);
});

for (const [failurePath, expectedStage] of [["getCustomerInfo", "customer_info"], ["/api_keys", "list_keys"], ["/copy/", "copy_secret"]]) {
  test(`Plan HTTP failure at ${expectedStage} retains status/stage without leaking server secrets`, async t => {
    fixture(t);
    const api = mockPlanQuotaApi(t);
    api.respond((requestPath, payload) => requestPath.includes(failurePath)
      ? { status: 403, payload: { code: 403, msg: "TEST-SERVER-SECRET", data: { secretKey: "TEST-SECRET" } } }
      : { payload });
    await assert.rejects(resolveApiKey("zai", "Bearer TEST-PRIVATE-BUSINESS"), error => {
      const details = planAuthErrorDetails(error);
      assert.equal(details.stage, expectedStage);
      assert.equal(details.status, 403);
      assert.equal(details.category, "http");
      assert.equal(details.code, "HTTP_STATUS");
      assert.doesNotMatch(JSON.stringify(details) + String(error), /TEST-/);
      return true;
    });
  });
}

for (const rejected of [true, false]) {
  test(`Plan copy diagnostics distinguish ${rejected ? "business rejection" : "missing secret"}`, async t => {
    fixture(t);
    const api = mockPlanQuotaApi(t);
    api.respond((requestPath, payload) => requestPath.includes("/copy/")
      ? { payload: { code: rejected ? "401" : "200", msg: "TEST-RAW-SECRET", data: {} } } : { payload });
    await assert.rejects(resolveApiKey("zai", "Bearer TEST-BUSINESS"), error => {
      const details = planAuthErrorDetails(error);
      assert.equal(details.stage, "copy_secret");
      assert.equal(details.status, 200);
      assert.equal(details.resultCode, rejected ? "401" : "200");
      assert.equal(details.category, rejected ? "business" : "invalid_response");
      assert.doesNotMatch(JSON.stringify(details) + String(error), /TEST-/);
      return true;
    });
  });
}

test("Plan diagnostics never project arbitrary error messages, names or codes", () => {
  const error = Object.assign(new Error("TEST-PRIVATE-TOKEN"), { name: "TEST-PRIVATE-KEY", code: "TEST-PRIVATE-SECRET" });
  assert.doesNotMatch(JSON.stringify(planAuthErrorDetails(error)), /TEST-/);
});


for (const stale of [false, true]) {
  for (const [type, kind] of [["openai-chat-completions", "openai-compatible"], ["anthropic-messages", "anthropic"], ["openai-responses", "openai"]]) {
    test(`chat uses current ${type} credentials and endpoint with ${stale ? "stale" : "no"} legacy config`, async t => {
      const dir = fixture(t);
      const providerId = stale ? "example-coding-plan" : "example-start-plan";
      const legacy: Record<string, V2Provider> = stale ? { [providerId]: {
        kind: "openai-compatible", options: { apiKey: "TEST-OLD-KEY", baseURL: "https://old.example.test/v1" },
        models: { "old-model": {} },
      } } : {};
      fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: legacy }));
      fs.writeFileSync(path.join(dir, "setting.json"), "{}");
      fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: { providerConfigRules: { providerRules: [{
        providerId, providerName: "Current provider", config: {
          access: { type: "api-key", apiKey: "TEST-NEW-KEY" },
          api: { type, baseUrl: "https://new.example.test/v1" }, modelOrder: ["current-model"],
        },
      }] } } }));
      const result = await resolveRuntime({ preferredProviderId: providerId, preferredModelId: "current-model" });
      assert.equal(result.ok, true);
      assert.equal(result.runtime?.apiKey, "TEST-NEW-KEY");
      assert.equal(result.runtime?.baseURL, "https://new.example.test/v1");
      assert.equal(result.runtime?.kind, kind);
      assert.equal(JSON.stringify(result.picker).includes("TEST-NEW-KEY"), false);
      const session = await resolveRuntimeForSession({ providerId, modelId: "current-model" });
      assert.ok(session);
      assert.equal(session.apiKey, "TEST-NEW-KEY");
      const automatic = await resolveRuntime();
      assert.equal(automatic.runtime?.apiKey, "TEST-NEW-KEY");
      const file = syncCliConfig(result.runtime!, { provider: legacy });
      const synced = JSON.parse(fs.readFileSync(file, "utf8")).provider[providerId];
      assert.deepEqual([synced.options.apiKey, synced.options.baseURL, synced.kind],
        ["TEST-NEW-KEY", "https://new.example.test/v1", kind]);
      if (stale) assert.equal(await resolveRuntimeForSession({ providerId, modelId: "old-model" }), false);
    });
  }
}

test("desktop API templates supply protocol and endpoint without mixing stale settings", () => {
  const personal = { config: { providerConfigRules: { providerRules: [{
    providerId: "shortcut", templateId: "example", config: {
      access: { apiKey: "TEST-CURRENT-KEY" }, personalModelIds: ["custom-model"],
    },
  }] } } };
  const builtin = { config: { providerConfigRules: { templateRules: [{
    templateId: "example", config: {
      access: { type: "api-key" }, api: { type: "anthropic-messages", baseUrl: "https://template.example.test" },
      builtinModelIds: ["template-model"],
    },
  }] } } };
  const providers = mergeDesktopApiProviders({ shortcut: {
    kind: "openai-compatible", options: { apiKey: "TEST-OLD-KEY", baseURL: "https://old.example.test" },
  } }, personal, builtin);
  assert.equal(providers.shortcut.kind, "anthropic");
  assert.equal(providers.shortcut.options?.apiKey, "TEST-CURRENT-KEY");
  assert.equal(providers.shortcut.options?.baseURL, "https://template.example.test");
  assert.deepEqual(Object.keys(providers.shortcut.models ?? {}), ["custom-model", "template-model"]);
});

test("clearing a current desktop key cannot resurrect the legacy key", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: { sample: {
    options: { apiKey: "TEST-OLD-KEY", baseURL: "https://old.example.test" }, models: { model: {} },
  } } }));
  fs.writeFileSync(path.join(dir, "setting.json"), "{}");
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: { providerConfigRules: { providerRules: [{
    providerId: "sample", config: { access: { type: "api-key", apiKey: "" }, modelOrder: ["model"] },
  }] } } }));
  assert.equal((await resolveRuntime({ preferredProviderId: "sample", preferredModelId: "model", strictPreferredProvider: true })).ok, false);
  assert.equal(await resolveRuntimeForSession({ providerId: "sample", modelId: "model" }), false);
});


test("CLI synchronization updates or removes credentials for providers other than the selected one", t => {
  const dir = fixture(t);
  const legacy = { sample: { options: { apiKey: "TEST-OLD-KEY", baseURL: "https://old.example.test" }, models: { model: {} } } };
  const runtime = {
    providerId: "active", providerName: "Active", modelId: "model", models: { model: {} },
    kind: "openai-compatible", baseURL: "https://active.example.test", apiKey: "TEST-ACTIVE-KEY", source: "custom-provider" as const,
  };
  for (const key of ["TEST-NEW-KEY", ""]) {
    fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: { providerConfigRules: { providerRules: [
      { providerId: "sample", config: {
        access: { type: "api-key", apiKey: key }, api: { type: "anthropic-messages", baseUrl: "https://new.example.test" }, modelOrder: ["model"],
      } },
      { providerId: "active", config: { access: { type: "api-key", apiKey: "TEST-ACTIVE-KEY" }, modelOrder: ["model"] } },
    ] } } }));
    const file = syncCliConfig(runtime, { provider: legacy });
    const provider = JSON.parse(fs.readFileSync(file, "utf8")).provider.sample;
    if (key) assert.deepEqual([provider.options.apiKey, provider.options.baseURL, provider.kind],
      ["TEST-NEW-KEY", "https://new.example.test", "anthropic"]);
    else assert.equal(provider, undefined);
  }
});

test("plan quota failures keep the server message out of the error", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "account-provider:coding-plan:account:bigmodel-individual-coding-plan:account:old:api-key": "TEST-STORED-LEGACY-KEY",
  }));
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } },
  }));
  const api = mockPlanQuotaApi(t);
  api.respond((requestPath) => requestPath.startsWith("/api/monitor/usage/quota/limit")
    ? { payload: { code: 500, msg: "SECRET_SERVER_TEXT apiKey=LEAKED" } }
    : undefined as unknown as { payload: unknown });
  await assert.rejects(fetchPlanQuota({ family: "bigmodel", kind: "individual-coding-plan" }, "3.14.4"), (error: Error) => {
    const rendered = `${error.message}\n${JSON.stringify(error)}`;
    assert.match(error.message, /quota: rejected/);
    assert.doesNotMatch(rendered, /SECRET_SERVER_TEXT|LEAKED/);
    return true;
  });
});

test("API-key mode selects the configured provider instance over the legacy alias", async t => {
  const dir = fixture(t);
  for (const family of ["bigmodel", "zai"]) {
    const legacyId = `builtin:${family}`;
    const providerId = `migrated-${family}`;
    const modelId = "GLM-5.3";
    fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
      providerFamilyDomain: family, modelProviderFamilyModes: { [family]: "apiKey" },
    }));
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ provider: {
      [legacyId]: { options: { apiKey: "TEST-STALE" }, models: { [modelId]: {} } },
    } }));
    fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
      defaultModelSelection: { providerId, modelId },
      providerConfigRules: { providerRules: [{
        providerId, templateId: `${family}-standard-api`,
        config: { access: { type: "api-key", apiKey: "TEST-CURRENT" }, modelOrder: [modelId] },
      }] },
    } }));
    const result = await resolveRuntime({ appVersion: "3.18.2" });
    assert.equal(result.runtime?.providerId, providerId);
    assert.equal(result.runtime?.source, "desktop-apikey");
    assert.deepEqual([...new Set(result.picker.map(model => model.providerId))], [providerId]);
    assert.equal(result.picker.filter(model => model.modelId === modelId).length, 1);
    assert.equal(await resolveRuntimeForSession({ providerId: legacyId, modelId }), false);
    assert.equal((await resolveRuntime({ preferredProviderId: providerId, preferredModelId: modelId,
      strictPreferredProvider: true })).runtime?.apiKey, "TEST-CURRENT");
  }
});

test("invalidatePlanAuth during an in-flight PAT refresh preserves the pending refresh", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "oauth:bigmodel:access_token": "TEST-OAUTH" }));
  let issueCount = 0;
  let releaseIssue!: () => void;
  const issueGate = new Promise<void>(resolve => { releaseIssue = resolve; });
  const api = mockPlanQuotaApi(t);
  api.hold(async (_method, requestPath) => {
    if (requestPath.endsWith("/access_tokens") && issueCount === 1) await issueGate;
  });
  api.respond(requestPath => {
    if (!requestPath.endsWith("/access_tokens")) return undefined as unknown as { payload: unknown };
    issueCount++;
    return { payload: { code: 200, data: {
      enable: true, accessToken: issueCount === 1 ? "TEST-PAT-OLD" : "TEST-PAT-NEW",
      tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600,
    } } };
  });
  assert.equal((await tryPlanOAuth("bigmodel", undefined, "3.16.2"))?.apiKey, "TEST-PAT-OLD");
  const originalNow = Date.now;
  Date.now = () => originalNow() + 500_000;
  t.after(() => { Date.now = originalNow; });
  const refreshing = tryPlanOAuth("bigmodel", undefined, "3.16.2");
  await new Promise(resolve => setTimeout(resolve, 20));
  invalidatePlanAuth("TEST-PAT-OLD");
  releaseIssue();
  const refreshed = await refreshing;
  assert.equal(refreshed?.apiKey, "TEST-PAT-NEW");
});

test("4.2.0 stale linked BigModel snapshot falls back to primary OAuth token on 401 and caches primary PAT", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "TEST-PRIMARY-FRESH",
    "oauth:bigmodel:user_info": JSON.stringify({ id: "person", username: "test", displayName: "Test" }),
    "oauth:linked_bigmodel": JSON.stringify({ userId: "person", customerId: "customer", accessToken: "TEST-STALE-LINKED" }),
  }));
  const api = mockPlanQuotaApi(t);
  api.respond((requestPath, payload) => {
    if (requestPath === "/api/biz/customer/getCustomerInfo" && api.requests.at(-1)?.headers.Authorization === "TEST-STALE-LINKED") {
      return { status: 200, payload: { code: 401, msg: "登录状态已过期", success: false } };
    }
    return { payload };
  });
  const first = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.equal(first?.apiKey, "TEST-PAT");
  assert.equal(api.requests.filter(r => r.path.endsWith("getCustomerInfo")).length, 2);

  const beforeSecond = api.requests.length;
  const second = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.equal(second?.apiKey, "TEST-PAT");
  assert.equal(api.requests.length, beforeSecond, "cached primary PAT must skip repeating the stale 401");
});

test("cross-account isolation rejects leftover bigmodel OAuth token when another provider is active", async t => {
  const dir = fixture(t);
  for (const active of ["zai", "zai_cn"] as const) {
    fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
      "oauth:active_provider": active,
      [`oauth:${active}:access_token`]: "TEST-ACTIVE",
      "oauth:bigmodel:access_token": "TEST-LEFTOVER-BIGMODEL",
    }));
    const api = mockPlanQuotaApi(t);
    assert.equal(hasPlanOAuthToken("bigmodel"), false);
    assert.equal(await tryPlanOAuth("bigmodel", undefined, "4.2.0"), null);
    assert.equal(api.requests.length, 0);
  }
});

test("4.x coding_plan_not_entitled allows verified Coding Plan providers while keeping Start Plan and inactive families disabled", async t => {
  const dir = fixture(t);
  const modelId = "GLM-5.3";
  const writeDesktop = (codingEntitledReason: string | undefined, startDisabledReason = "coding_plan_not_entitled") => {
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
      provider: {
        "builtin:bigmodel-coding-plan": {
          name: "Coding Plan", kind: "anthropic", enabled: false,
          ...(codingEntitledReason ? { systemDisabledReason: codingEntitledReason } : {}),
          options: { baseURL: "https://bigmodel.cn/v1" },
          models: { [modelId]: {} },
        },
        "builtin:bigmodel-start-plan": {
          name: "Start Plan", kind: "anthropic", enabled: false,
          systemDisabledReason: startDisabledReason,
          options: { apiKey: "TEST-START", baseURL: "https://zcode.z.ai/v1" },
          models: { [modelId]: {} },
        },
      },
    }));
  };
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    modelProviderFamilyModes: { bigmodel: "oauth" },
    providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } },
  }));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "TEST-OAUTH",
  }));
  mockPlanQuotaApi(t);

  writeDesktop("coding_plan_not_entitled");
  const entitledChecks = { personalPlanEntitlement: async () => true };
  const resolved = await resolveRuntime({ appVersion: "4.2.0", ...entitledChecks });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.runtime?.providerId, "builtin:bigmodel-coding-plan");
  assert.equal(resolved.runtime?.apiKey, "TEST-PAT");
  assert.equal(await isSessionModelAvailable({ providerId: "builtin:bigmodel-coding-plan", modelId }), true);
  const sessionResolved = await resolveRuntimeForSession({ providerId: "builtin:bigmodel-coding-plan", modelId }, "4.2.0", entitledChecks);
  assert.ok(sessionResolved && sessionResolved.providerId === "builtin:bigmodel-coding-plan");

  // Truly unentitled accounts still reject instead of reviving the disabled plan, and Start Plan stays off.
  const deniedChecks = { personalPlanEntitlement: async () => false, startPlanAccess: async () => "unavailable" as const };
  const denied = await resolveRuntime({ appVersion: "4.2.0", ...deniedChecks });
  assert.equal(denied.ok, false);
  assert.equal(denied.planUnavailable, true);
  assert.equal(await resolveRuntimeForSession({ providerId: "builtin:bigmodel-coding-plan", modelId }, "4.2.0", deniedChecks), false);
  assert.equal(await isSessionModelAvailable({ providerId: "builtin:bigmodel-start-plan", modelId }), false);

  writeDesktop("oauth_provider_inactive");
  assert.equal(await isSessionModelAvailable({ providerId: "builtin:bigmodel-coding-plan", modelId }), false);
  assert.equal(await resolveRuntimeForSession({ providerId: "builtin:bigmodel-coding-plan", modelId }, "4.2.0", entitledChecks), false);
});

test("4.x defaultModelSelection resolves custom and standard API-key providers without modelProviderFamilyModes", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } },
  }));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "TEST-OAUTH",
  }));
  const api = mockPlanQuotaApi(t);

  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    defaultModelSelection: { providerId: "custom-api", modelId: "custom-model" },
    providerConfigRules: { providerRules: [{
      providerId: "custom-api",
      providerName: "Custom API",
      config: {
        access: { type: "api-key", apiKey: "TEST-CUSTOM" },
        api: { type: "openai-chat-completions", baseUrl: "https://custom.example.test" },
        modelOrder: ["custom-model"],
      },
    }] },
  } }));
  const custom = await resolveRuntime({ appVersion: "4.2.0" });
  assert.equal(custom.ok, true);
  assert.equal(custom.runtime?.providerId, "custom-api");
  assert.equal(custom.runtime?.modelId, "custom-model");
  assert.equal(custom.runtime?.apiKey, "TEST-CUSTOM");
  assert.equal(custom.runtime?.source, "custom-provider");
  assert.equal(api.requests.length, 0);

  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    defaultModelSelection: { providerId: "migrated-bigmodel", modelId: "GLM-5.4" },
    providerConfigRules: { providerRules: [{
      providerId: "migrated-bigmodel",
      templateId: "bigmodel-standard-api",
      config: { access: { type: "api-key", apiKey: "TEST-STD" }, modelOrder: ["GLM-5.4"] },
    }] },
  } }));
  const standard = await resolveRuntime({ appVersion: "4.2.0" });
  assert.equal(standard.ok, true);
  assert.equal(standard.runtime?.providerId, "migrated-bigmodel");
  assert.equal(standard.runtime?.modelId, "GLM-5.4");
  assert.equal(standard.runtime?.apiKey, "TEST-STD");
  assert.equal(standard.runtime?.source, "desktop-apikey");
  assert.equal(api.requests.length, 0);
});

test("4.x migrated setting.json without plan selection falls back to custom API-key provider when plan is unavailable", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: {},
  }));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "TEST-OAUTH",
  }));
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    providerConfigRules: { providerRules: [{
      providerId: "deepseek",
      providerName: "DeepSeek",
      config: {
        access: { type: "api-key", apiKey: "TEST-DEEPSEEK" },
        api: { type: "openai-chat-completions", baseUrl: "https://deepseek.example.test" },
        modelOrder: ["deepseek-chat"],
      },
    }] },
  } }));
  mockPlanQuotaApi(t);
  const deniedChecks = { personalPlanEntitlement: async () => false, startPlanAccess: async () => "unavailable" as const };

  const migrated = await resolveRuntime({ appVersion: "4.2.0", ...deniedChecks });
  assert.equal(migrated.ok, true);
  assert.equal(migrated.runtime?.providerId, "deepseek");
  assert.equal(migrated.runtime?.source, "custom-provider");

  // Explicit oauth mode with empty selection map still surfaces planUnavailable instead of silently using paid providers.
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    modelProviderFamilyModes: { bigmodel: "oauth" },
    providerFamilyConnectionSelections: {},
  }));
  const explicitOauth = await resolveRuntime({ appVersion: "4.2.0", ...deniedChecks });
  assert.equal(explicitOauth.ok, false);
  assert.equal(explicitOauth.planUnavailable, true);

  // Migrated empty selection map without any configured API key still reports planUnavailable.
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: {},
  }));
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({ config: {
    providerConfigRules: { providerRules: [] },
  } }));
  const noKeys = await resolveRuntime({ appVersion: "4.2.0", ...deniedChecks });
  assert.equal(noKeys.ok, false);
  assert.equal(noKeys.planUnavailable, true);
});

test("unlinked zai_cn account with empty providerFamilyDomain resolves Start Plan", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "telemetry-state.json"), JSON.stringify({ deviceMid: "a383f8b6-2933-48c1-b7da-b3e7faf51a51" }));
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: "" }));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "zai_cn",
    "oauth:zai_cn:access_token": "TEST-CN-OAUTH",
    "oauth:zai_cn:user_info": JSON.stringify({ user_id: "cn-person" }),
    zcodejwttoken: "TEST-START-JWT",
  }));
  assert.equal(readPlanSelection()?.family, "bigmodel");
  assert.equal(readPlanSelection()?.kind, "start-plan");
  assert.equal(localLoginCanOverlapSpawn(), true);

  let activePlan = true;
  const api = mockPlanQuotaApi(t);
  api.respond((requestPath, payload) => requestPath.includes("billing/balance") ? {
    payload: {
      code: 0,
      data: {
        server_time: 2000000000,
        plans: activePlan ? [{ user_plan_id: "start", plan_id: "zcode-v3-start-plan", status: "active" }] : [],
        balances: activePlan ? [{ user_plan_id: "start", capabilities: ["model:glm-5.3-flash"], total_units: 100, remaining_units: 90 }] : [],
      },
    },
  } : { payload });

  const resolved = await resolveRuntime({ appVersion: "4.2.0" });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.runtime?.providerId, "builtin:bigmodel-start-plan");
  assert.equal(resolved.runtime?.modelId, "GLM-5.3-Flash");
  assert.equal(resolved.runtime?.apiKey, "TEST-START-JWT");

  activePlan = false;
  const denied = await resolveRuntime({ appVersion: "4.2.0" });
  assert.equal(denied.ok, false);
  assert.equal(denied.planUnavailable, true);
  assert.equal(denied.failedStartPlanFamily, "bigmodel");
});

test("accountScope remains stable across OAuth/linked token rotation and changes across account or team switch", async t => {
  const dir = fixture(t);
  const credFile = path.join(dir, "credentials.json");
  let creds: Record<string, string> = {
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "TEST-PRIMARY-1",
    "oauth:bigmodel:user_info": JSON.stringify({ id: "user-1" }),
    "oauth:linked_bigmodel": JSON.stringify({ userId: "user-1", customerId: "cust-1", accessToken: "TEST-LINKED-1" }),
    zcodejwttoken: "TEST-JWT-1",
  };
  const write = () => fs.writeFileSync(credFile, JSON.stringify(creds));
  write();
  mockPlanQuotaApi(t);

  const first = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.ok(first?.accountScope);

  // Rotating linked_bigmodel token preserves accountScope for the same account.
  creds = {
    ...creds,
    "oauth:linked_bigmodel": JSON.stringify({ userId: "user-1", customerId: "cust-1", accessToken: "TEST-LINKED-2" }),
  };
  write();
  const rotatedLinked = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.equal(rotatedLinked?.accountScope, first.accountScope);

  // Changing JWT (new login lifecycle) changes accountScope.
  creds = { ...creds, zcodejwttoken: "TEST-JWT-2" };
  write();
  const reLogged = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.notEqual(reLogged?.accountScope, first.accountScope);

  // Team selection includes team project identity in accountScope.
  const teamAuth = await tryPlanOAuth("bigmodel", { organizationId: "org-current", projectId: "project-current" }, "4.2.0");
  assert.ok(teamAuth?.accountScope);
  assert.notEqual(teamAuth.accountScope, reLogged?.accountScope);
});

test("custom dataBaseDir and ZCODE_DESKTOP_HOME_DIR redirect credentials and provider config while keeping bootstrap setting.json", async t => {
  const bootstrapDir = fixture(t);
  const bootstrapHome = path.dirname(path.dirname(bootstrapDir));
  const customRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-custom-data-"));
  const customV2 = path.join(customRoot, ".zcode", "v2");
  fs.mkdirSync(customV2, { recursive: true });
  t.after(() => fs.rmSync(customRoot, { recursive: true, force: true }));

  fs.writeFileSync(path.join(bootstrapDir, "setting.json"), JSON.stringify({
    dataBaseDir: customRoot,
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } },
  }));
  fs.writeFileSync(path.join(customV2, "provider_config.json"), JSON.stringify({
    config: {
      defaultModelSelection: { providerId: "custom-dir-api", modelId: "custom-model" },
      providerConfigRules: {
        providerRules: [{
          providerId: "custom-dir-api",
          providerName: "Custom Dir API",
          config: {
            access: { type: "api-key", apiKey: "TEST-CUSTOM-DIR-KEY" },
            api: { type: "openai-chat-completions", baseUrl: "https://dir.example.test" },
            modelOrder: ["custom-model"],
          },
        }],
      },
    },
  }));

  assert.equal(zcodeDir(), path.join(path.resolve(customRoot), ".zcode"));
  assert.equal(v2Dir(), path.join(path.resolve(customRoot), ".zcode", "v2"));
  assert.equal(cliDir(), path.join(path.resolve(bootstrapHome), ".zcode", "cli"));
  assert.equal(appServerEnv("/bin/zcode").ZCODE_DATA_BASE_DIR, path.resolve(customRoot));
  assert.equal(readV2Settings()?.providerFamilyDomain, "bigmodel");
  assert.notEqual(
    desktopFamilyFingerprint({ providerFamilyDomain: "bigmodel", dataBaseDir: "/a" }),
    desktopFamilyFingerprint({ providerFamilyDomain: "bigmodel", dataBaseDir: "/b" })
  );

  const resolved = await resolveRuntime({ appVersion: "4.2.0" });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.runtime?.providerId, "custom-dir-api");
  assert.equal(resolved.runtime?.apiKey, "TEST-CUSTOM-DIR-KEY");

  const envHome = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-env-home-"));
  fs.mkdirSync(path.join(envHome, ".zcode", "v2"), { recursive: true });
  fs.writeFileSync(path.join(envHome, ".zcode", "v2", "setting.json"), JSON.stringify({ providerFamilyDomain: "zai" }));
  const prevEnv = process.env.ZCODE_DESKTOP_HOME_DIR;
  const prevDataBaseEnv = process.env.ZCODE_DATA_BASE_DIR;
  process.env.ZCODE_DESKTOP_HOME_DIR = envHome;
  delete process.env.ZCODE_DATA_BASE_DIR;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.ZCODE_DESKTOP_HOME_DIR;
    else process.env.ZCODE_DESKTOP_HOME_DIR = prevEnv;
    if (prevDataBaseEnv === undefined) delete process.env.ZCODE_DATA_BASE_DIR;
    else process.env.ZCODE_DATA_BASE_DIR = prevDataBaseEnv;
    fs.rmSync(envHome, { recursive: true, force: true });
  });
  assert.equal(zcodeDir(), path.join(envHome, ".zcode"));
  assert.equal(readV2Settings()?.providerFamilyDomain, "zai");
});

test("custom non-empty providerFamilyDomain does not infer Start Plan and unentitled inferred Start Plan falls back to custom provider", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "zai_cn",
    zcodejwttoken: "TEST-UNLINKED-JWT",
  }));
  fs.writeFileSync(path.join(dir, "provider_config.json"), JSON.stringify({
    config: {
      defaultModelSelection: { providerId: "custom-fallback", modelId: "custom-model" },
      providerConfigRules: {
        providerRules: [{
          providerId: "custom-fallback",
          providerName: "Custom Fallback",
          config: {
            access: { type: "api-key", apiKey: "TEST-FALLBACK-KEY" },
            api: { type: "openai-chat-completions", baseUrl: "https://fallback.example.test" },
            modelOrder: ["custom-model"],
          },
        }],
      },
    },
  }));

  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({ providerFamilyDomain: "custom.example" }));
  assert.equal(readPlanSelection(), null);

  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({}));
  const fallback = await resolveRuntime({
    appVersion: "4.2.0",
    startPlanAccess: async () => "unavailable",
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.runtime?.providerId, "custom-fallback");
  assert.equal(fallback.runtime?.apiKey, "TEST-FALLBACK-KEY");
});

test("stale zcodejwttoken in oauth:bigmodel:access_token is filtered and unreadable enc:v2:env is diagnosed", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "Bearer TEST-SAME-JWT",
    zcodejwttoken: "TEST-SAME-JWT",
  }));
  const api = mockPlanQuotaApi(t);
  assert.equal(await tryPlanOAuth("bigmodel", undefined, "4.2.0"), null);
  assert.equal(api.requests.length, 0);

  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "enc:v2:env:000000000000000000000000:aabbcc.ddeeff.112233",
  }));
  assert.equal(await desktopLoginCredentialIssue("bigmodel", false), "ZCODE_CREDENTIAL_KEYCHAIN_UNAVAILABLE");
});

test("Team Plan subscription entitlement rejects expired or unassigned teams and keeps transient failures", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "setting.json"), JSON.stringify({
    providerFamilyDomain: "bigmodel",
    providerFamilyConnectionSelections: {
      bigmodel: { kind: "team-coding-plan", productId: "prod-1", organizationId: "org-current", projectId: "project-current" },
    },
  }));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "TEST-OAUTH",
  }));

  let detailResponse: { status?: number; payload: unknown } = {
    payload: { code: 200, data: { hasSubscription: true, status: "EFFECTIVE", memberGrantStatus: "VALID" } },
  };
  const api = mockPlanQuotaApi(t);
  api.respond((requestPath, payload) =>
    requestPath === "/api/biz/team/subscribe/product/querySubscribeDetail" ? detailResponse : { payload }
  );

  const valid = await resolveRuntime({ appVersion: "4.2.0" });
  assert.equal(valid.ok, true);
  assert.equal(valid.runtime?.source, "desktop-team-oauth");

  for (const data of [
    { hasSubscription: false },
    { hasSubscription: true, status: "EXPIRED", memberGrantStatus: "VALID" },
    { hasSubscription: true, status: "EFFECTIVE", memberGrantStatus: "UNASSIGNED" },
  ]) {
    detailResponse = { payload: { code: 200, data } };
    const denied = await resolveRuntime({ appVersion: "4.2.0" });
    assert.equal(denied.ok, false);
    assert.equal(denied.planUnavailable, true);
  }

  detailResponse = { status: 503, payload: { code: 503 } };
  const outage = await resolveRuntime({ appVersion: "4.2.0" });
  assert.equal(outage.ok, true);
});

test("PAT location cache skips redundant api_keys discovery, retries transient 503 once on initial issue, and recovers on 404", async t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "TEST-PAT-CACHE-OAUTH",
  }));
  let issued = 0;
  let tokenOverride: ((attempt: number) => { status?: number; payload: unknown }) | undefined;
  let tokenAttempts = 0;
  const api = mockPlanQuotaApi(t);
  api.respond((requestPath, payload) => {
    if (!requestPath.endsWith("/access_tokens")) return { payload };
    tokenAttempts++;
    if (tokenOverride) return tokenOverride(tokenAttempts);
    return { payload: { code: 200, data: { accessToken: `TEST-PAT-${++issued}`, tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600 } } };
  });

  // Initial issue fails 503 once, retries once without valid fallback, and succeeds.
  tokenOverride = attempt => attempt === 1
    ? { status: 503, payload: { code: 503 } }
    : { payload: { code: 200, data: { accessToken: `TEST-PAT-${++issued}`, tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600 } } };
  const first = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.equal(first?.apiKey, "TEST-PAT-1");
  assert.equal(api.requests.filter(r => r.path.endsWith("/api_keys")).length, 1);

  // Routine pre-expiry refresh reuses cached location without calling getCustomerInfo or api_keys again.
  const originalNow = Date.now;
  t.after(() => { Date.now = originalNow; });
  Date.now = () => originalNow() + 500_000;
  tokenOverride = undefined;
  const second = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.equal(second?.apiKey, "TEST-PAT-2");
  assert.equal(api.requests.filter(r => r.path.endsWith("/api_keys")).length, 1);

  // Next refresh hits 404 on /access_tokens -> clears cached location and re-discovers api_keys once.
  Date.now = () => originalNow() + 1_000_000;
  tokenAttempts = 0;
  tokenOverride = attempt => attempt === 1
    ? { status: 404, payload: { code: 404 } }
    : { payload: { code: 200, data: { accessToken: `TEST-PAT-${++issued}`, tokenType: "Bearer", expiresIn: 600, expiresAt: Date.now() / 1000 + 600 } } };
  const recovered = await tryPlanOAuth("bigmodel", undefined, "4.2.0");
  assert.equal(recovered?.apiKey, "TEST-PAT-3");
  assert.equal(api.requests.filter(r => r.path.endsWith("/api_keys")).length, 2);
});

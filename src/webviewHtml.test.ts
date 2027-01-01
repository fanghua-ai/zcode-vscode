import assert from "node:assert/strict";
import test from "node:test";
import { getWebviewHtml } from "./webviewHtml";
import type { Webview, Uri } from "vscode";

test("model initials-only setting renders the composer switch, subpanel, and initial root state", () => {
  const webview = { cspSource: "test:", asWebviewUri: () => "test:webview.js" } as unknown as Webview;
  const off = getWebviewHtml(webview, {} as Uri, "nonce");
  assert.ok(off.includes('data-model-initials-only="false"'));
  assert.match(off, /<input type="checkbox" id="model-initials-only">/);
  assert.match(off, /<div id="model-abbr-panel" hidden>/);
  assert.match(off, /<select id="model-abbr-model"/);
  assert.match(off, /id="model-abbr-preview"/);
  assert.match(off, /id="model-abbr-default-preview"/);
  assert.match(off, /id="model-abbr-current"/);
  assert.match(off, /id="model-abbr-default"/);
  assert.doesNotMatch(off, /id="open-model-abbr-settings"/);
  const on = getWebviewHtml(webview, {} as Uri, "nonce", undefined, undefined, undefined, true);
  assert.ok(on.includes('data-model-initials-only="true"'));
  assert.match(on, /<input type="checkbox" id="model-initials-only" checked>/);
  assert.match(on, /<div id="model-abbr-panel">/);
});

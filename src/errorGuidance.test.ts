import assert from "node:assert/strict";
import test from "node:test";
import { errorGuidance, COMMUNITY_URL } from "./errorGuidance";
import { translate } from "./i18n";
import { traditionalMessages } from "./i18n.zhTW";
const cases: Array<[string,string,string]> = [
  ["已设置的 zcode.binaryPath 不存在：D:\\Custom\\zcode.cjs","installation","binaryPath"],
  ["Cannot find module '/custom/zcode.cjs'\nNode.js v24","installation","binaryPath"],
  ["spawn node ENOENT","runtime","nodePath"],
  ["No available model","model","pickModel"],
  ["provider.notInRegistry","model","pickModel"],
  ["ZCode error -32031: 模型已不可用","model","pickModel"],
  ["401 Unauthorized","login","retry"],
  ["ZCODE_CREDENTIAL_FORMAT_UNSUPPORTED","compatibility","retry"],
  ["ZCODE_CREDENTIAL_KEYCHAIN_UNAVAILABLE","login","retry"],
  ["模型驗證需要重新整理，請確認桌面端的憑證有效，點選「重新讀取登入」後重試。","login","retry"],
  ["余额不足 1113","quota","retry"],
  ["Method not found","compatibility","retry"],
  ['ZCode error -32602: Unrecognized key: "apiKey"',"compatibility","retry"],
  ['ZCode error -32602: Unrecognized key: "quota"',"compatibility","retry"],
  ['ZCode error -32601: Unknown method login',"compatibility","retry"],
  ['ZCode error -32602: Unrecognized key: "zcode.nodePath"',"compatibility","retry"],
  ["ZCode error -32602: Invalid params — Unrecognized key: \"newField\"","compatibility","retry"],
  ["ECONNRESET","network","retry"],
  ["ZCode process exited","network","retry"],
  ["EPERM: permission denied","access","retry"],
  ["会话同步失败：无法读取快照","synchronization","retry"],
  ["會話同步失敗：無法讀取快照","synchronization","retry"],
  ["Session sync failed: snapshot unavailable","synchronization","retry"],
  ["SQLite error: database is locked","general","retry"],
  ["Unexpected failure: <script>中文原始诊断</script>","general","retry"],
];
test("common diagnostics map to actionable recovery instead of log-only errors",()=>{
  for(const [source,category,action] of cases){const guidance=errorGuidance(source);assert.equal(guidance.category,category,source);assert.equal(guidance.action,action);assert.ok(guidance.hint.length);}
  assert.match(errorGuidance(cases[0][0]).hint,/zcode\.binaryPath.*resources\/glm\/zcode\.cjs/);
  assert.match(errorGuidance("No available model").hint,/重新选择.*重试/);
  assert.match(errorGuidance("ZCode error -32602: Unrecognized key: \"newField\"").hint,/核对桌面端与扩展版本/);
  assert.notEqual(errorGuidance("会话同步失败").category,"compatibility");
  assert.equal(errorGuidance("会话同步失败：401 Unauthorized").category,"login");
  assert.equal(errorGuidance("Session sync failed: ZCode error -32602: Invalid params").category,"compatibility");
  assert.equal(errorGuidance("会话同步失败：request timed out").category,"synchronization");
  assert.equal(errorGuidance("已设置的 zcode.binaryPath 是目录，请填写 resources/glm/zcode.cjs 的完整路径：/opt/ZCode").category,"installation");
  assert.equal(errorGuidance("無可用模型").category,"model");
  assert.equal(errorGuidance("無法沿用目前 ZCode 桌面端登入。").category,"login");
  assert.equal(errorGuidance("Connected on port 40100 in 11130ms").category,"general");
  assert.notEqual(errorGuidance("Model API returned invalid params").category,"compatibility");
  assert.match(errorGuidance('ZCode error -32602: Invalid params').hint,/回退到之前可用的桌面端版本/);
});
test("unknown failures retain their operation; known causes take precedence", () => {
  for (const stage of ["login", "create", "restore", "startup"] as const) {
    const guidance = errorGuidance("opaque backend failure", stage);
    assert.equal(guidance.category, stage);
    for (const key of [guidance.title, guidance.hint]) {
      assert.notEqual(translate(key, "en"), key);
      assert.ok(traditionalMessages[key]);
    }
    assert.match(errorGuidance("ZCode error -32601: Unknown method", stage).hint, /如果最近升级.*回退/);
    for (const cause of ["401 Unauthorized", "ECONNRESET", "余额不足", "No available model", "opaque backend failure"]) {
      assert.doesNotMatch(errorGuidance(cause, stage).hint, /回退/);
    }
  }
  assert.match(errorGuidance("ZCODE_CREDENTIAL_FORMAT_UNSUPPORTED").hint, /如果最近升级.*回退/);
});
test("all recovery labels and instructions are translated without translating diagnostics",()=>{
  for(const [source] of cases){const guidance=errorGuidance(source);for(const key of [guidance.title,guidance.hint,guidance.label]){
    assert.doesNotMatch(translate(key,"en"),/[\u4e00-\u9fff]/);
    assert.ok(traditionalMessages[key],key);
  }}
  assert.equal(new URL(COMMUNITY_URL).hostname,"marketplace.visualstudio.com");
});

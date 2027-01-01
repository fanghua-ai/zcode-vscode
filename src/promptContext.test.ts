import assert from "node:assert/strict";
import test from "node:test";
import { buildPrompt, chipTitle, parsePromptDisplay, fileMarkdownRef, stripSessionReferences, extractLeadingSkills, extractLeadingAgents, markdownLinkRef } from "./promptContext";
import { translate } from "./i18n";

test("serialized subagent mentions restore qualified names and the prompt", () => {
  assert.deepEqual(extractLeadingAgents("@Explore @demo:reviewer Please review"), {
    agents: [{ name: "Explore" }, { name: "demo:reviewer" }], text: "Please review",
  });
});

test("skill references restore as selections and retain a prompt beginning with a code fence", () => {
  const first = { name: "alpha", path: "/My Skills/alpha/SKILL.md" };
  const second = { name: "beta", path: "C:\\Skills\\beta\\SKILL.md" };
  const text = `${markdownLinkRef(`$${first.name}`, first.path)}\n\n${markdownLinkRef(`$${second.name}`, second.path)}\n\n\`\`\`js\nconsole.log(1)\n\`\`\``;
  const parsed = parsePromptDisplay(text);
  assert.equal(parsed.chips.length, 2);
  assert.equal(parsed.body, "```js\nconsole.log(1)\n```");
  assert.deepEqual(extractLeadingSkills(text), { text: parsed.body, skills: [first, { ...second, path: "C:/Skills/beta/SKILL.md" }] });
});
test("special file names and line ranges round trip without broken Markdown", () => {
  const chip={path:"/work/a (1)#%.ts",relPath:"a (1)#%.ts",selectionStart:2,selectionEnd:3,selectedText:"sample"};
  assert.match(fileMarkdownRef(chip), /<\.\/a \(1\)%23%25.ts#L2-L3>/);
  const display=parsePromptDisplay(buildPrompt("explain",[chip]));
  assert.equal(display.body,"explain"); assert.equal(display.chips[0].title,"./a (1)#%.ts (L2-L3)");
});
test("unsaved snapshots containing code fences remain a single reference", () => {
  const snapshot="# code\n```ts\nconst a=1\n```\n````";
  const prompt=buildPrompt("review",[{path:"/w/a.md",relPath:"a.md",snapshot,languageId:"markdown"}]);
  assert.ok(prompt.includes("`````md\n"+snapshot+"\n`````"));
  assert.deepEqual(parsePromptDisplay(prompt),{body:"review",chips:[{label:"a.md",title:"./a.md"}],sessionRefs:[]});
});
test("folder references serialize as path-only Markdown links without snapshot content", () => {
  const folder = { path: "/work/src/foo", relPath: "src/foo", isDirectory: true };
  const disguised = { path: "/work/lib", relPath: "lib", isDirectory: true, snapshot: "# must not be sent" };
  const prompt = buildPrompt("inspect", [folder, disguised]);
  assert.equal(prompt, "[foo/](./src/foo)\n\n[lib/](./lib)\n\ninspect");
  assert.deepEqual(parsePromptDisplay(prompt), {
    body: "inspect",
    chips: [{ label: "foo/", title: "./src/foo" }, { label: "lib/", title: "./lib" }],
    sessionRefs: [],
  });
});
test("workspace root and outside-workspace folders keep valid relative link targets", () => {
  assert.equal(fileMarkdownRef({ path: "/work/repo", relPath: ".", isDirectory: true }), "[repo/](./)");
  assert.equal(fileMarkdownRef({ path: "/work/repo", relPath: "", isDirectory: true }), "[repo/](./)");
  assert.equal(fileMarkdownRef({ path: "C:\\work\\shared\\lib", relPath: "..\\shared\\lib", isDirectory: true }), "[lib/](../shared/lib)");
});

test("Windows duplicate references coalesce while POSIX case and distinct selections remain", () => {
  assert.equal(parsePromptDisplay(buildPrompt("q",[{path:"e:\\Work\\a.ts",relPath:"a.ts"},{path:"E:/work/a.ts",relPath:"a.ts",implicit:true}])).chips.length,1);
  assert.equal(parsePromptDisplay(buildPrompt("q",[{path:"/w/a.ts",relPath:"a.ts"},{path:"/w/A.ts",relPath:"A.ts"}])).chips.length,2);
});

test("workspace conversation references serialize in desktop format and round trip separately from files", () => {
  const reference={sessionId:"sess_11111111-1111-4111-8111-111111111111",title:"示例会话标题"};
  const prompt=buildPrompt("这个对话里学到了什么？",[{path:"/work/src/main.ts",relPath:"src/main.ts"}],[reference,reference,{sessionId:"invalid",title:"ignored"}]);
  assert.match(prompt,/^\[#示例会话标题\]\(#sess_11111111-1111-4111-8111-111111111111\)/);
  assert.ok(prompt.indexOf("[#示例会话标题]")<prompt.indexOf("[main.ts]"));
  assert.deepEqual(parsePromptDisplay(prompt),{
    body:"这个对话里学到了什么？",
    chips:[{label:"main.ts",title:"./src/main.ts"}],
    sessionRefs:[reference],
  });
  assert.equal(stripSessionReferences(prompt),"[main.ts](./src/main.ts)\n\n这个对话里学到了什么？");
});

test("conversation titles are kept on one safe Markdown line", () => {
  const prompt = buildPrompt("question", [], [{
    sessionId: "sess_11111111-1111-4111-8111-111111111111",
    title: "First line\n[second]",
  }]);
  assert.ok(prompt.startsWith("[#First line \\[second\\]](#sess_11111111-1111-4111-8111-111111111111)\n\nquestion"));
  assert.deepEqual(parsePromptDisplay(prompt).sessionRefs, [{
    sessionId: "sess_11111111-1111-4111-8111-111111111111",
    title: "First line [second]",
  }]);
});

test("chipTitle localizes hidden and implicit tooltips while keeping default Chinese fallback", () => {
  const hiddenChip = { path: "/w/src/a.ts", relPath: "src/a.ts", hidden: true };
  const implicitChip = { path: "/w/src/a.ts", relPath: "src/a.ts", implicit: true };
  assert.equal(chipTitle(hiddenChip), "已对模型隐藏 · 点击重新附带：src/a.ts");
  assert.equal(chipTitle(implicitChip), "当前打开的文件（点击可对模型隐藏）：src/a.ts");
  assert.equal(chipTitle(hiddenChip, (k, v) => translate(k, "en", v)), "Hidden from model · Click to attach again: src/a.ts");
  assert.equal(chipTitle(implicitChip, (k, v) => translate(k, "en", v)), "Currently open file (click to hide from model): src/a.ts");
  assert.equal(chipTitle(hiddenChip, (k, v) => translate(k, "zh-TW", v)), "已對模型隱藏 · 點擊重新附帶：src/a.ts");
  assert.equal(chipTitle(implicitChip, (k, v) => translate(k, "zh-TW", v)), "目前開啟的檔案（點擊可對模型隱藏）：src/a.ts");
});

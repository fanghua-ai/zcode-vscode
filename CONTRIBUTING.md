# 开发与贡献 / Contributing

[中文](#中文) · [English](#english)

## 中文

欢迎提交问题反馈、文档改进和聚焦单一主题的 PR！本扩展由个人业余维护，回复不一定实时；涉及较大改动、架构调整或默认 UI 行为变更前，建议先开 Issue 对齐方向再开始实现。

### 从哪里开始

- [开发环境与验证](docs/development.md)：环境要求、构建、`npm run verify` 与浏览器/宿主回归测试。
- [架构与协议边界](docs/architecture.md)：核心模块入口、会话数据流与不可破坏的约束。
- [发布流程](docs/releasing.md)：通道约定、版本号、打包审计与 OIDC 发布链路。
- [安全政策](SECURITY.md)：安全漏洞私有报告与日志脱敏说明。

### 项目定位与范围边界

- **专注核心体验**：在 VS Code 侧边栏里轻量、稳定地复用本机 ZCode 桌面端的登录、模型与会话，并与工作区代码/文件/Diff 无缝衔接。
- **不做重型搬运**：不重复建设 IDE 已有能力（终端、编辑器、白板），原则上不搬运桌面端的重型管理后台（MCP/Skill/Hook 全套配置面板、自动化定时任务、Bot 通道等）或易变的运营活动弹窗。
- **默认体验克制**：面向窄侧边栏的紧缩型开关（如缩写模型名称、图标化/折叠控件）默认关闭，按需开启。

### 分支模型与 PR 流程

1. **目标分支**：所有常规修复、功能改进与文档改动**默认基于 `main` 提交 PR**。仓库平时只维护 `main` 一条公开分支；仅当进入大改动公测期时才会按需拉出 `preview` 分支（公测结束合入 `main` 发稳定版后删除），此时仅针对 `preview` 独有新特性的修复才提向 `preview`。
2. **保持 PR 聚焦与干净**：一次 PR 只解决一个清晰主题；不要自行推进 `package.json` 的版本号或更改正式扩展标识（`fanghua.zcode-desktop-chat`）。
3. **更新日志**：用户可感知的变化请写入 [CHANGELOG.md](CHANGELOG.md) 顶部的 `## 未发布 / Unreleased`（中文与 English 对应）。不要记录测试数量、新增单测或内部验证过程，也不要修改已发布版本段落。
4. **合入方式**：通过审查与 CI 后，维护者通常会以 **Squash Merge** 合入以保留贡献记录，必要时会在发版前跟进小幅边界修复或文案润色。

### 改动自检清单（高频踩坑）

- **本地 SQLite 读取**：统一复用 `src/taskIndex.ts` 的 `withReadOnlySqlite()`（自带 `busy_timeout` 与无 `-shm` 时的只读 WAL 快照回退），禁止直接裸开 `DatabaseSync`；查询较新数据表（如 `model_usage`）前先检查表是否存在，兼容旧版桌面端。
- **新增设置项或开关**：同步更新 `package.json`、`package.nls*.json`（3 份）、`src/i18n.ts` / `src/i18n.zhTW.ts`、`src/webviewMessages.ts`，在 `ready` 推送当前值、保存回调在 `finally` 中回推状态；新增布尔配置复用 `updateBooleanSetting()` 以兼容 VS Code 就地重启扩展宿主（Restart Extensions）时尚未注册新配置的场景。
- **Webview 界面与多语言**：单色图标优先接入 `src/lucideIcons.ts`；动态悬停提示使用 `setTitled()` + `tipLines()` 多行排版，并在 `applyInterfaceLanguage()` 中同步刷新带参数文案；避免 `<button>` 嵌套 `<button>`。
- **回归验证**：提交前请运行 `npm run verify`；涉及 Webview / 交互 / 样式改动请一并运行 `npm run test:browser`（如本机无 Chrome 请在 PR 说明中注明），并在 PR 描述里写明实际验证过的系统与 ZCode 桌面端版本。自动化通过不能替代未覆盖平台的实测。

### 排查材料、隐私与许可

- 日常问题与建议请提交到 [GitHub Issues](https://github.com/fanghua-ai/zcode-vscode/issues) 或 [Marketplace Q&A](https://marketplace.visualstudio.com/items?itemName=fanghua.zcode-desktop-chat#qna)，附上系统、VS Code／扩展／桌面端版本、操作步骤和脱敏日志。安全问题请参阅 [SECURITY.md](SECURITY.md)。
- 严禁公开凭据文件、令牌、API Key、带签名的图片地址、私有源码或完整会话库；诊断信息分享前请自行复查。回归样例只保留复现所需结构与边界条件，所有会话 ID、标题、路径、供应商名、正文及数字必须使用虚构数据，保留中文、路径大小写、编码与特殊标点等触发条件。
- 项目代码采用 [MITNC-1.0 许可证](LICENSE)（MIT + No Claude License）；向本仓库提交贡献即视为同意按仓库当前许可证发布。发布包另含 [第三方声明](THIRD-PARTY-NOTICES.txt)，ZCode 桌面端、运行时、账号和商标不属于本仓库。

---

## English

Issues, documentation improvements, and small, focused pull requests are welcome. This extension is maintained on a best-effort basis; for large features, architectural changes, or default UI behavior changes, please open an Issue to align before implementing.

- **Guides**: [Development & verification](docs/development.md) · [Architecture & boundaries](docs/architecture.md) · [Releasing](docs/releasing.md) · [Security](SECURITY.md)
- **Scope**: Keep the extension lightweight, reliable, and tightly integrated with VS Code workspaces while reusing the local ZCode Desktop runtime. Heavy desktop admin panels, IDE duplicates (terminals/whiteboards), and volatile promotional popups are out of scope.
- **Branching & PRs**:
  - Target **`main`** by default. `main` is the only permanent public branch; a `preview` branch is created only during active pre-release testing cycles and deleted after merging into `main` (target `preview` only for fixes to preview-only code).
  - Do not bump the version or change the extension identity in `package.json`. Add user-facing Chinese + English entries under `## 未发布 / Unreleased` in [CHANGELOG.md](CHANGELOG.md) (no test counts or internal verification notes).
  - Run `npm run verify` (and `npm run test:browser` for Webview changes when Chrome is available), and note which OS and ZCode Desktop versions you actually tested.
  - Reuse `withReadOnlySqlite()` from `src/taskIndex.ts` for any read-only SQLite access, keep all three locales (`zh-CN`, `zh-TW`, `en`) aligned, use `src/lucideIcons.ts` / `setTitled()` / `tipLines()` for new UI controls, and keep all test fixtures synthetic and redacted.
- **License**: Contributions are licensed under [MITNC-1.0](LICENSE). ZCode Desktop, its runtime, accounts, and trademarks are not part of this repository.

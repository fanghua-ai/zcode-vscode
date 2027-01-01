# 打包与发布

## 通道与分支模型

- **稳定版（`main`，偶数次版本号，如 `2.4.5`、`2.6.0`）**：唯一长期公开分支，接收所有常规 PR 与日常稳定版发布。稳定版 VSIX 不得携带 `PreRelease` 标记。
- **预览版（`preview`，奇数次版本号，如 `2.5.0`、`2.5.1`）**：**按需启用**的公测灰度分支，仅在大版本桌面端协议适配、核心重构或跨平台提前验证时从 `main` 拉出；打包必须传 `npm run package -- --pre-release` 并确认 `extension.vsixmanifest` 包含 `<Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="true" />`。公测稳定后，整理合入 `main` 发布下一个偶数稳定整版，然后删除 `preview` 分支。
- **GitHub Release**：仅整版（如 `X.Y.0`）创建 GitHub Release 与对应 tag；补丁版（如 `X.Y.1`）仅推送分支并上传插件市场，不创建 Release 或 tag。

## 准备版本

1. 确认发布范围和工作区状态，完成 [开发验证](development.md)。版本号由维护者确定，不自动推进。
2. 同步 `package.json` 和 `package-lock.json` 根版本。扩展名称为 `zcode-desktop-chat`，发布者为 `fanghua`；贡献者自行发布派生扩展时需使用自己的发布者和扩展标识。
3. 将 `CHANGELOG.md` 顶部的 `## 未发布 / Unreleased` 定版为 `## <版本> — YYYY-MM-DD`（中文和 English 两组条目，只描述用户可感知的变化，保留已发布记录；测试与内部维护过程写入提交或 PR 说明）。
4. 在发布分支以单次 `release: <版本>` 提交整理本次发版变动，执行 `npm ci` 与 `npm run verify`（正式包打包会自动设置 `ZCODE_RELEASE_CHECK=1`，要求更新日志首段具有匹配的版本和有效日期）。
5. 推送至对应发布分支，等待 GitHub Actions 的 `CI`（Linux / Windows / macOS 与浏览器、剪贴板回归）及 `SQLite host compatibility` 矩阵全部通过。

## 文件清单

`.vscodeignore` 采用白名单策略，只允许运行资产和用户文档进入 VSIX。`npm run check:package` 使用 VSCE 的实际文件收集接口验证必需文件，并确认安装包不含公式字体。

增加运行资产时同时更新白名单与审计脚本。公式布局 CSS、KaTeX 许可证和 `THIRD-PARTY-NOTICES.txt` 必须保留；公式 WOFF2 不进入 VSIX；开发文档、源码、测试、`.github/`、备份、个人配置、凭据及 source map 不得进入 VSIX。

## 公式字体

字体包由 `node scripts/pack-math-fonts.mjs <zip>` 从当前安装的 KaTeX 生成，包含 WOFF2、KaTeX 的 MIT `LICENSE` 和 `OFL.txt`。页面内联这些 WOFF2，因为 VS Code 会把 webview 里的 `.woff2` 标成 `application/unknown`，浏览器不会把它当作字体。当前公开附件是 `math-fonts-0.19.0` 上的 `katex-0.19.0-woff2.zip`，其 SHA-256 必须与 `src/mathFonts.ts` 中的 `MATH_FONTS_SHA256` 一致。公开客户端开始使用某个地址后，不要在原址替换附件：旧版本把哈希写死，替换后会无法下载。字体或许可文件变化时，发布新的修订标签和附件，更新 `MATH_FONTS_URL` 与哈希，并保留旧附件。只发布扩展、不改字体包时不必重复上传。

## 安装与 Marketplace 发布

- **自动发布（推荐）**：当发布分支的 CI 全绿后，维护者手动触发 `.github/workflows/publish-marketplace.yml`（选择 `target_branch` 为 `main` 或 `preview`，支持 `dry_run` 预演）。工作流会校验正式包身份、奇偶通道、`PreRelease` 标记与文件清单，并通过 VS Code Marketplace OIDC Trusted Publishing 完成上传，仓库不保存长期 PAT。
- **手动安装 VSIX**：在 VS Code 中执行 **Extensions: Install from VSIX…** 选择对应通道的 `zcode-desktop-chat-<版本>.vsix`，完成后由使用者执行 **Developer: Reload Window**。打包成功不等于安装或发布；脚本不会自动上传或操作正在运行的桌面窗口。

<!--
  请默认基于 `main` 分支提交 PR（仅当仓库存在活跃的 `preview` 公测分支、且本 PR 专门针对 `preview` 独有新特性时才提向 `preview`）。
  Please target `main` by default (target `preview` only when an active `preview` branch exists and your change specifically fixes preview-only code).
-->

## 改动摘要 / Summary

- 解决的问题或新增能力 / What changed and why:
- 关联 Issue（如有）/ Related issue(s): Closes #

## 验证情况 / Verification

- [ ] `npm run verify`（类型检查、单元测试、生产构建、包文件审计）通过
- [ ] `npm run test:browser` 通过（涉及 Webview / 交互 / 样式改动时勾选；如本机无 Chrome 请注明）
- **实测环境 / Tested environment**：<!-- 例如：Windows 11 + VS Code 1.110 + ZCode Desktop 4.2.1，或「仅自动化测试，未在真机实测」 -->

## 提交前自检 / Checklist

- [ ] 本 PR 聚焦单一主题，未修改 `package.json` 的扩展版本号或正式发布身份
- [ ] 用户可感知的改动已写入 `CHANGELOG.md` 顶部的 `## 未发布 / Unreleased`（中文与 English 对应，不写测试数量或内部验证过程）
- [ ] 新增文案或设置项已同步三语（`src/i18n.ts`、`src/i18n.zhTW.ts`、`package.nls*.json`）
- [ ] 所有测试与样例均使用脱敏后的虚构数据，不含真实凭据、令牌、私有路径或业务对话
- [ ] 我确认向本仓库提交的贡献按仓库当前许可证（`MITNC-1.0`）发布

# 安全政策 / Security Policy

## 中文

本扩展会在本机读取 ZCode 桌面端的登录配置与会话库、执行工作区文件 Diff/撤销，并通过 stdio 与本机 `app-server` 通信。

### 报告安全漏洞

如果你发现涉及以下内容的潜在安全问题，**请不要直接提交公开 Issue 或在插件市场 Q&A 披露**：

- 凭据、Token、API Key 泄露或脱敏遗漏；
- 路径穿越、符号链接越权访问或工作区外文件误删；
- Webview XSS、CSP 绕过或剪贴板/附件权限越界；
- 本地 SQLite 注入或进程参数注入。

请通过 GitHub 仓库的 **Security → Advisories → Report a vulnerability**（私有安全报告）提交，并尽量附上影响范围、最小复现步骤及脱敏样例。如果私有报告入口不可用，可先在 Issue 中仅说明「需私下反馈安全问题」，不要附带任何利用细节或敏感数据。

### 常规排障提醒

分享普通 Bug 诊断信息或日志前，请务必自行再检查一遍，确保不包含真实 API Key、Token、带签名图片链接、内部域名、真实业务代码或完整会话数据库。

---

## English

This extension reads local ZCode Desktop configuration and session stores, performs workspace diff/rewind operations, and communicates with the local `app-server` over stdio.

### Reporting a Vulnerability

If you discover a potential security issue — such as credential/token leakage, path traversal or unintended file deletion outside the workspace, Webview XSS / CSP bypass, or SQLite/process argument injection — **please do not disclose it in a public Issue or Marketplace Q&A**.

Please report it privately via GitHub **Security → Advisories → Report a vulnerability** with scope, minimal reproduction steps, and synthetic/redacted examples. Before sharing ordinary troubleshooting logs publicly, always review them to make sure no real API keys, tokens, signed URLs, private paths, or real conversations remain.

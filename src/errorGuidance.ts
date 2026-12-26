/** Recovery instructions are extension-owned; the original diagnostic stays separate. */
export const COMMUNITY_URL = "https://marketplace.visualstudio.com/items?itemName=fanghua.zcode-desktop-chat#qna";
export type RecoveryAction = "pickModel" | "retry" | "binaryPath" | "nodePath";
export interface ErrorGuidance { category: string; title: string; hint: string; action: RecoveryAction; label: string }
export type RecoveryStage = "login" | "create" | "restore" | "startup";
export function errorGuidance(message: string, stage?: RecoveryStage): ErrorGuidance {
  if (message === "ZCODE_CREDENTIAL_FORMAT_UNSUPPORTED") return {
    category: "compatibility", title: "当前扩展不支持此 ZCode 凭据格式", action: "retry", label: "重新读取登录",
    hint: "请更新扩展后重新读取登录。如果最近升级了 ZCode 桌面端且仍无法读取凭据，可考虑暂时回退到之前可用的桌面端版本。",
  };
  if (message === "ZCODE_CREDENTIAL_KEYCHAIN_UNAVAILABLE") return {
    category: "login", title: "无法读取 ZCode 系统钥匙串凭据", action: "retry", label: "重新读取登录",
    hint: "请确认系统钥匙串已解锁，并允许访问 ZCode 的凭据，然后重新读取登录。",
  };
  // Explicit RPC schema failures take precedence over field names such as apiKey or quota.
  if (/\bZCode error -3260[12]\b|unrecognized key|method not found|unknown method|schema mismatch|协议.*不匹配|版本.*不支持/i.test(message)) return {
    category:"compatibility", title:"当前版本可能不支持这项操作", action:"retry", label:"重新连接",
    hint:"ZCode 服务端未识别这项请求，或请求参数不符合要求。请核对桌面端与扩展版本，更新扩展后重试。如果最近升级了 ZCode 桌面端且问题仍在，可考虑暂时回退到之前可用的桌面端版本。",
  };
  if (/zcode\.nodePath|Node\.js.*(?:not found|无法|不存在)|node runtime|spawn.*node.*ENOENT|运行时.*(?:不存在|无法启动)/i.test(message)) return {
    category:"runtime", title:"无法启动 ZCode 运行时", action:"nodePath", label:"设置运行时路径",
    hint:"请先更新 VS Code 并重新连接。若使用自定义 Node.js，在设置 zcode.nodePath 中填写 Node 可执行文件的完整路径。",
  };
  if (/zcode\.binaryPath|Cannot find module|找不到.*app-server|app-server.*(?:not found|invalid.*path)|找不到.*ZCode|ZCode.*安装路径/i.test(message)) return {
    category:"installation", title:"没有找到 ZCode 安装文件", action:"binaryPath", label:"设置 ZCode 路径",
    hint:"请确认已安装 ZCode。自定义安装位置请在设置 zcode.binaryPath 中填写 resources/glm/zcode.cjs 的完整路径，而不是安装文件夹；保存后重新连接。",
  };
  if (/\b1113\b|余额不足|餘額不足|无可用资源包|無可用資源包|insufficient.*(?:balance|quota)|quota|rate.?limit|\b429\b|额度.*(?:不足|用尽)|額度.*(?:不足|用盡)/i.test(message)) return {
    category:"quota", title:"当前额度暂时无法使用", action:"retry", label:"重新读取登录",
    hint:"请在桌面端检查剩余额度和重置时间。可以稍后重试，或切换到仍有额度的项目后重新读取登录。",
  };
  if (/\b(?:401|403)\b|unauthorized|oauth|login|credentials|api.?key|API\s*金鑰|登录|登入|凭据|憑據|憑證|鉴权|無法沿用|无法复用团队套餐|無法沿用團隊方案|Could not reuse/i.test(message)) return {
    category:"login", title:"需要重新确认 ZCode 登录", action:"retry", label:"重新读取登录",
    hint:"请打开 ZCode 桌面端，确认已登录且当前项目有可用模型，再点击重新读取登录后重试。",
  };
  if (/-32031|no.*(?:available |usable )?model|[没沒]有.*模型|模型.*(?:不可用|未就绪|未就緒)|[无無]可用模型|model.*(?:unavailable|not.?found|not.*available|no longer.*available)|provider\.notInRegistry|config\.invalid/i.test(message)) return {
    category:"model", title:"模型尚未准备好", action:"pickModel", label:"切换模型",
    hint:"请先重新选择一次模型后重试。若仍没有可用模型，请在桌面端确认模型能正常对话，再重新读取登录。",
  };
  if (/会话同步失败|會話同步失敗|Session sync failed/i.test(message)) return {
    category:"synchronization", title:"会话暂时未能同步", action:"retry", label:"重新连接",
    hint:"请重新连接以恢复当前会话的聊天记录。若仍无法同步，请复制诊断信息并反馈。",
  };
  if (/ETIMEDOUT|ECONN|ENOTFOUND|fetch failed|network|timed? ?out|timeout|网络|網路|超时|逾時|process exited|进程已退出|處理程序已結束|app-server.*(?:退出|結束)/i.test(message)) return {
    category:"network", title:"暂时无法连接到 ZCode 或模型服务", action:"retry", label:"重新连接",
    hint:"请检查网络、代理和桌面端是否能正常对话，再重新连接后重试。",
  };
  if (/EACCES|EPERM|permission denied|access denied|拒绝访问|拒絕存取|权限不足|權限不足/i.test(message)) return {
    category:"access", title:"当前文件或目录无法访问", action:"retry", label:"重新连接",
    hint:"请检查工作区、ZCode 安装目录和用户数据目录的读写权限，以及是否被安全软件拦截，处理后重试。",
  };
  if (stage === "create") return {
    category: "create", title: "未能创建新会话", hint: "请重试新建会话。若问题持续，请展开错误详情并复制脱敏日志反馈。",
    action: "retry", label: "重新连接",
  };
  if (stage === "restore") return {
    category: "restore", title: "未能打开已有会话", hint: "请重新打开这条会话。若仍失败，可在 ZCode 桌面端确认同一工作区里能否打开它。",
    action: "retry", label: "重新连接",
  };
  if (stage === "startup") return {
    category: "startup", title: "未能启动聊天服务", hint: "请重新连接。若仍失败，请展开错误详情并复制脱敏日志反馈。",
    action: "retry", label: "重新连接",
  };
  if (stage === "login") return {
    category: "login", title: "无法完成桌面端登录检查", hint: "请确认同一账号可在 ZCode 桌面端发送消息，再点击重新读取登录。若仍失败，请复制脱敏日志反馈。",
    action: "retry", label: "重新读取登录",
  };
  return {
    category:"general", title:"这次操作未能完成", action:"retry", label:"重新连接",
    hint:"请先重试。若是发送或模型初始化失败，可重新选择一次模型；仍失败时重新读取登录。问题持续时，可复制诊断信息到社区提问。",
  };
}

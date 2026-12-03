/**
 * Static catalog for settings search. It only describes settings that already
 * exist, so every result can navigate to a real page (and usually a real row).
 */
export const SETTINGS_SEARCH_PAGES = {
  general: ["通用", "General"],
  keybindings: ["快捷键", "Keybindings"],
  appearance: ["外观", "Appearance"],
  providers: ["提供商", "Providers"],
  usage: ["用量", "Usage"],
  "usage/config": ["用量与价格", "Usage & pricing"],
  "mcp-servers": ["MCP", "MCP"],
  skills: ["Skills", "Skills"],
  history: ["历史与归档", "History"],
  diagnostics: ["诊断", "Diagnostics"],
  storage: ["存储", "Storage"],
} as const;

export type SettingsSearchPage = keyof typeof SETTINGS_SEARCH_PAGES;

export type SettingsSearchEntry = {
  /** Stable identifier; never reuse it for another setting. */
  id: string;
  title: readonly [zh: string, en: string];
  page: SettingsSearchPage;
  /** Matches the `data-setting-key` attribute on the destination row. */
  anchor?: string;
  keywords: readonly string[];
};

export const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  {
    id: "language.interface",
    title: ["界面语言", "Interface language"],
    page: "general",
    anchor: "language-interface",
    keywords: ["语言", "language", "locale", "简体中文", "english", "region", "区域"],
  },
  {
    id: "input.send-shortcut",
    title: ["发送方式", "Send shortcut"],
    page: "general",
    anchor: "input-send-shortcut",
    keywords: ["发送", "send", "enter", "ctrl", "cmd", "换行", "newline", "键盘", "快捷键"],
  },
  {
    id: "keybindings.page",
    title: ["快捷键", "Keybindings"],
    page: "keybindings",
    keywords: ["快捷键", "keybindings", "keybinding", "键盘", "keyboard", "绑定", "rebind", "导入", "import", "导出", "export", "重置", "reset", "冲突", "conflict"],
  },
  {
    id: "input.shortcut.send",
    title: ["发送消息快捷键", "Send message shortcut"],
    page: "keybindings",
    anchor: "input-shortcut-send",
    keywords: ["发送", "send", "快捷键", "keybinding", "shortcut", "绑定", "rebind", "composer"],
  },
  {
    id: "input.shortcut.newline",
    title: ["输入换行快捷键", "Insert line break shortcut"],
    page: "keybindings",
    anchor: "input-shortcut-newline",
    keywords: ["换行", "newline", "line break", "快捷键", "keybinding", "shortcut", "绑定", "composer"],
  },
  {
    id: "input.shortcut.steer",
    title: ["发送并引导快捷键", "Send and steer shortcut"],
    page: "keybindings",
    anchor: "input-shortcut-steer",
    keywords: ["引导", "steer", "发送", "快捷键", "keybinding", "shortcut", "绑定", "composer"],
  },
  {
    id: "input.shortcut.togglePlan",
    title: ["计划模式快捷键", "Toggle Plan mode shortcut"],
    page: "keybindings",
    anchor: "input-shortcut-togglePlan",
    keywords: ["计划", "plan", "模式", "快捷键", "keybinding", "shortcut", "绑定", "composer"],
  },
  {
    id: "chat.response-display",
    title: ["回复显示方式", "Response display"],
    page: "general",
    anchor: "chat-response-display",
    keywords: ["回复", "response", "streaming", "逐段", "整轮", "paragraph", "turn", "显示"],
  },
  {
    id: "chat.session-order",
    title: ["会话排序", "Session order"],
    page: "general",
    anchor: "chat-session-order",
    keywords: ["会话", "session", "排序", "order", "sort", "最近更新", "创建时间"],
  },
  {
    id: "chat.archive-confirm",
    title: ["归档前确认", "Confirm before archiving"],
    page: "general",
    anchor: "chat-archive-confirm",
    keywords: ["归档", "archive", "确认", "confirm", "会话", "session"],
  },
  {
    id: "appearance.theme",
    title: ["主题", "Theme"],
    page: "appearance",
    anchor: "appearance-theme",
    keywords: ["主题", "theme", "浅色", "深色", "light", "dark", "system", "系统"],
  },
  {
    id: "appearance.motion",
    title: ["动态效果", "Motion"],
    page: "appearance",
    anchor: "appearance-motion",
    keywords: ["动态效果", "motion", "animation", "动画", "减少动态效果", "reduce motion"],
  },
  {
    id: "appearance.sidebar-density",
    title: ["侧栏密度", "Sidebar density"],
    page: "appearance",
    anchor: "appearance-density",
    keywords: ["侧栏", "sidebar", "密度", "density", "紧凑", "compact", "舒适", "comfortable"],
  },
  {
    id: "appearance.message-font-size",
    title: ["正文字号", "Message font size"],
    page: "appearance",
    anchor: "appearance-message-font",
    keywords: ["字号", "font", "size", "文字大小", "正文", "message", "font size", "13px", "14px", "16px"],
  },
  {
    id: "appearance.composer-font-size",
    title: ["输入框字号", "Composer font size"],
    page: "appearance",
    anchor: "appearance-composer-font",
    keywords: ["字号", "font", "size", "输入框", "composer", "prompt", "font size"],
  },
  {
    id: "appearance.code-font-size",
    title: ["代码字号", "Code font size"],
    page: "appearance",
    anchor: "appearance-code-font",
    keywords: ["字号", "font", "size", "代码", "code", "font size"],
  },
  {
    id: "appearance.terminal-font-size",
    title: ["终端字号", "Terminal font size"],
    page: "appearance",
    anchor: "appearance-terminal-font",
    keywords: ["字号", "font", "size", "终端", "terminal", "xterm", "font size"],
  },
  {
    id: "appearance.chat-width",
    title: ["对话宽度", "Chat width"],
    page: "appearance",
    anchor: "appearance-chat-width",
    keywords: ["宽度", "width", "对话", "chat", "lane", "standard", "wide", "full", "填满"],
  },
  {
    id: "appearance.code-wrap",
    title: ["代码自动换行", "Wrap code"],
    page: "appearance",
    anchor: "appearance-code-wrap",
    keywords: ["代码", "code", "换行", "wrap", "自动换行", "word wrap"],
  },
  {
    id: "appearance.diff-layout",
    title: ["Diff 布局", "Diff layout"],
    page: "appearance",
    anchor: "appearance-diff-layout",
    keywords: ["diff", "布局", "layout", "统一", "unified", "分栏", "split", "对比"],
  },
  {
    id: "providers.list",
    title: ["提供商列表", "Provider list"],
    page: "providers",
    anchor: "providers-list",
    keywords: ["提供商", "provider", "列表", "list", "实例", "instance", "启用", "enable"],
  },
  {
    id: "providers.add",
    title: ["添加提供商", "Add provider"],
    page: "providers",
    anchor: "providers-add",
    keywords: ["添加", "add", "提供商", "provider", "新实例", "create"],
  },
  {
    id: "providers.reset",
    title: ["重置默认实例", "Reset default instance"],
    page: "providers",
    anchor: "providers-reset",
    keywords: ["重置", "reset", "默认", "default", "实例", "instance", "提供商", "provider"],
  },
  {
    id: "providers.auth",
    title: ["提供商登录与账号", "Provider sign-in & account"],
    page: "providers",
    anchor: "providers-auth",
    keywords: ["登录", "sign in", "sign-in", "auth", "认证", "账号", "account", "退出登录", "logout", "提供商", "provider"],
  },
  {
    id: "providers.models",
    title: ["提供商模型", "Provider models"],
    page: "providers",
    anchor: "providers-models",
    keywords: ["模型", "model", "models", "提供商", "provider", "自定义模型", "custom model"],
  },
  {
    id: "providers.usage",
    title: ["提供商用量", "Provider usage"],
    page: "usage",
    keywords: ["用量", "usage", "提供商", "provider", "统计", "usage stats"],
  },
  {
    id: "usage.pricing",
    title: ["模型价格", "Model pricing"],
    page: "usage/config",
    anchor: "usage-pricing",
    keywords: ["价格", "pricing", "price", "计费", "cost", "token", "模型", "model", "美元", "usd"],
  },
  {
    id: "usage.aliases",
    title: ["模型别名", "Model aliases"],
    page: "usage/config",
    anchor: "usage-aliases",
    keywords: ["别名", "alias", "aliases", "映射", "mapping", "模型", "model"],
  },
  {
    id: "usage.cursor-keychain",
    title: ["Cursor Keychain 用量", "Cursor Keychain usage"],
    page: "usage/config",
    anchor: "usage-cursor",
    keywords: ["cursor", "keychain", "用量", "usage", "钥匙串", "凭据", "credentials"],
  },
  {
    id: "usage.hubs",
    title: ["CLIProxyAPI Hub", "CLIProxyAPI hubs"],
    page: "usage/config",
    anchor: "usage-hubs",
    keywords: ["hub", "hubs", "cliproxyapi", "proxy", "用量", "usage", "管理密钥", "management key"],
  },
  {
    id: "extensions.mcp-servers",
    title: ["MCP 服务器", "MCP servers"],
    page: "mcp-servers",
    anchor: "mcp-servers",
    keywords: ["mcp", "服务器", "server", "servers", "工具", "tools", "扩展", "external access"],
  },
  {
    id: "extensions.skills",
    title: ["Skills", "Skills"],
    page: "skills",
    anchor: "skills",
    keywords: ["skills", "技能", "自定义", "customize", "扩展", "native skills"],
  },
  {
    id: "history.archived",
    title: ["已归档会话", "Archived sessions"],
    page: "history",
    anchor: "history-archived",
    keywords: ["归档", "archive", "archived", "会话", "sessions", "恢复", "restore", "删除", "delete"],
  },
  {
    id: "diagnostics.page",
    title: ["诊断", "Diagnostics"],
    page: "diagnostics",
    keywords: ["诊断", "diagnostics", "日志", "logs", "健康", "health", "排查", "troubleshooting"],
  },
  {
    id: "storage.page",
    title: ["存储", "Storage"],
    page: "storage",
    keywords: ["存储", "storage", "磁盘", "disk", "空间", "space", "清理", "cleanup", "数据", "data"],
  },
  {
    id: "chat.notification-mode",
    title: ["会话通知方式", "Session notifications"],
    page: "general",
    anchor: "chat-notification-mode",
    keywords: ["通知", "notification", "notifications", "系统通知", "system", "提醒", "alert", "完成", "complete", "失败", "failed", "提示音", "sound", "声音", "audio"],
  },
  {
    id: "chat.in-app-notifications",
    title: ["应用内通知", "In-app notifications"],
    page: "general",
    anchor: "chat-in-app-notifications",
    keywords: ["应用内通知", "in-app", "in app", "通知", "notification", "toast", "提醒", "横幅", "banner"],
  },
  {
    id: "chat.timestamp-format",
    title: ["时间格式", "Timestamp format"],
    page: "general",
    anchor: "chat-timestamp-format",
    keywords: ["时间", "time", "时间格式", "timestamp", "format", "格式", "12 小时", "24 小时", "12-hour", "24-hour", "clock", "时钟", "hour"],
  },
  {
    id: "chat.unpin-confirm",
    title: ["取消置顶前确认", "Confirm before unpinning"],
    page: "general",
    anchor: "chat-unpin-confirm",
    keywords: ["取消置顶", "unpin", "置顶", "pin", "确认", "confirm", "会话", "session", "确认操作"],
  },
  {
    id: "chat.browser-defaults",
    title: ["恢复 Agent Chat 默认设置", "Restore Agent Chat defaults"],
    page: "general",
    anchor: "chat-browser-defaults",
    keywords: ["恢复默认", "reset", "restore defaults", "默认", "defaults", "清除", "clear", "浏览器", "browser", "偏好", "preferences"],
  },
];

export function settingsSearchPath(page: SettingsSearchPage): string {
  return `/agent/settings/${page}`;
}

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/\s+/g, " ")
    .trim();
}

function searchableText(entry: SettingsSearchEntry): string {
  return normalize([
    entry.title[0],
    entry.title[1],
    ...entry.keywords,
  ].join(" "));
}

/**
 * Every whitespace-separated token must match, in catalog order. An empty query
 * returns no results so the sidebar can keep showing its normal navigation.
 */
export function searchSettings(query: string): SettingsSearchEntry[] {
  const normalized = normalize(query);
  if (!normalized) return [];
  const tokens = normalized.split(" ");
  return SETTINGS_SEARCH_ENTRIES.filter((entry) => {
    const text = searchableText(entry);
    return tokens.every((token) => text.includes(token));
  });
}

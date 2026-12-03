import { Hono } from "hono";
import { getChatDefaults } from "./chat-defaults.ts";

export const settingsRoutes = new Hono();
settingsRoutes.onError((error, c) => {
  console.error("Chat defaults request failed:", error instanceof Error ? error.name : "unknown");
  return c.json({ error: "无法读取最近使用的会话模型，请检查本机 Agent 存储。", code: "settings_error" }, 500);
});
settingsRoutes.get("/settings/chat-defaults", (c) => c.json(getChatDefaults()));

import { createHash } from "node:crypto";
import type { ExecutionEnvironment } from "@agent-workspace/contracts/chat";
import type { NativeSessionRef, ProviderCapabilities } from "@agent-workspace/contracts/provider";

/** Content-free identity for the instructions applied to a native session. */
export function systemPromptDigest(systemPrompt: string): string {
  return createHash("sha256").update(systemPrompt).digest("hex");
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value as Record<string, unknown>).sort()
    .map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
}

/** Stable identity for the frozen execution environment; presentation fields still participate. */
export function executionEnvironmentDigest(environment: ExecutionEnvironment | undefined): string {
  return createHash("sha256").update(canonical(environment ?? null)).digest("hex");
}

export type ProviderBindingPlanInput = {
  status: "ready" | "error" | "closed";
  providerInstanceId: string;
  driver: string;
  instanceRevision: number;
  cwd: string;
  nativeSession: NativeSessionRef;
  boundaryMessageId: string;
  boundaryGenerationId: string;
  systemPromptDigest: string;
  environmentDigest: string;
};

export type ProviderRuntimePlanInput = {
  providerInstanceId: string;
  instanceRevision: number;
  driver: string;
  modelId: string;
  capabilities: Pick<ProviderCapabilities, "nativeResume" | "modelTransition">;
};

export type ChatContextPlanInput = {
  binding?: ProviderBindingPlanInput | undefined;
  runtime: ProviderRuntimePlanInput;
  currentSystemPromptDigest: string;
  currentEnvironmentDigest: string;
  currentCwd: string;
  /** Current accepted branch, oldest to newest. The latest user input is included. */
  branchMessageIds: readonly string[];
};

export type ChatContextPlan =
  | {
      mode: "native";
      reason: string;
      boundaryMessageId: string;
      session: { resume: NativeSessionRef };
      /** True when there is accepted history after the binding boundary. */
      delta: boolean;
    }
  | {
      mode: "handoff";
      reason: string;
      strategy: "delta_since_target_last_seen" | "full_thread_summary";
      boundaryMessageId?: string;
    };

const full = (reason: string): ChatContextPlan => ({ mode: "handoff", reason, strategy: "full_thread_summary" });

/**
 * Decides whether the next turn may resume the target Provider's native session.
 * Mirrors t3code's ProviderSessionTransitionPolicy `reuse` / `create_with_handoff`
 * split, restricted to the identity v4 can prove locally.
 */
export function planChatContext(input: ChatContextPlanInput): ChatContextPlan {
  const { binding, runtime } = input;
  if (!binding) return full("目标 Provider 尚无原生会话；使用整段可见历史交接。");
  if (binding.status !== "ready")
    return full(binding.status === "error"
      ? "目标 Provider 上次原生执行失败；创建新原生会话并整段交接。"
      : "目标 Provider 原生会话已关闭；创建新原生会话并整段交接。");
  if (binding.providerInstanceId !== runtime.providerInstanceId || binding.driver !== runtime.driver)
    return full("Provider 身份已变化；不能复用旧原生会话。");
  if (binding.instanceRevision !== runtime.instanceRevision)
    return full("Provider 配置版本已变化；不能复用旧原生会话。");
  if (binding.cwd !== input.currentCwd)
    return full("执行目录已变化；不能复用旧原生会话。");
  if (binding.systemPromptDigest !== input.currentSystemPromptDigest)
    return full("系统指令已变化；新指令必须进入新的原生会话。");
  if (binding.environmentDigest !== input.currentEnvironmentDigest)
    return full("执行环境已变化；不能复用旧原生会话。");
  if (!runtime.capabilities.nativeResume)
    return full("当前 Agent 不支持原生续接；使用整段可见历史交接。");
  if (binding.nativeSession.providerInstanceId !== runtime.providerInstanceId ||
      binding.nativeSession.driver !== runtime.driver ||
      binding.nativeSession.instanceRevision !== runtime.instanceRevision ||
      (binding.nativeSession.cwd !== undefined && binding.nativeSession.cwd !== input.currentCwd))
    return full("保存的原生会话身份不完整或不匹配；不能复用。");
  const boundaryIndex = input.branchMessageIds.indexOf(binding.boundaryMessageId);
  if (boundaryIndex < 0)
    return full("原生会话边界已不在当前消息分支中；使用整段可见历史交接。");
  const modelCompatible = binding.nativeSession.modelId === runtime.modelId ||
    runtime.capabilities.modelTransition === "native";
  if (!modelCompatible)
    return full("模型变化需要显式交接；不能直接续接旧原生会话。");
  const delta = boundaryIndex < input.branchMessageIds.length - 1;
  return {
    mode: "native",
    reason: delta
      ? "目标 Provider 已有原生会话；续接并只发送边界之后的增量。"
      : "目标 Provider 已有原生会话；续接并只发送本轮输入。",
    boundaryMessageId: binding.boundaryMessageId,
    session: { resume: binding.nativeSession },
    delta,
  };
}

/**
 * Pure provider-handoff helpers. They accept the content-free public contract
 * views, so nothing here can render a native session ID or raw history.
 */

import type {
  ContextHandoffDeliveryStatus,
  ContextHandoffStrategy,
  ContextHandoffSummary,
  ProviderBindingSummary,
} from "@agent-workspace/contracts/chat";

export type HandoffText = { zh: string; en: string };

export type ProviderSwitchAction = "resume" | "first-handoff" | "new-native-thread";

export type ProviderSwitchHint = {
  action: ProviderSwitchAction;
  strategy: ContextHandoffStrategy;
  /** True only when the target provider already saw part of this conversation. */
  delta: boolean;
  text: HandoffText;
};

const STRATEGIES: readonly ContextHandoffStrategy[] = ["delta_since_target_last_seen", "full_thread_summary"];
const DELIVERIES: readonly ContextHandoffDeliveryStatus[] = ["pending", "inline", "injected", "failed"];

/** Finds the binding owned by one configured provider instance. */
export function findProviderBinding(
  bindings: readonly ProviderBindingSummary[] | undefined,
  providerInstanceId: string,
): ProviderBindingSummary | undefined {
  if (!bindings?.length || !providerInstanceId) return undefined;
  return bindings.find(binding => binding.providerInstanceId === providerInstanceId);
}

/**
 * Mirrors t3code switch semantics in display terms: a ready binding for the
 * selected provider resumes its native thread (delta when it already saw a
 * generation), an errored binding starts a new native thread, and anything
 * else is the provider's first full handoff.
 */
export function providerSwitchHint(
  binding: ProviderBindingSummary | undefined,
  providerInstanceId: string,
): ProviderSwitchHint {
  const current = binding && binding.providerInstanceId === providerInstanceId ? binding : undefined;
  if (!current) {
    return {
      action: "first-handoff",
      strategy: "full_thread_summary",
      delta: false,
      text: {
        zh: "此 Provider 尚无原生会话：首次切换将进行完整上下文交接。",
        en: "This Provider has no native thread yet: the first switch sends a full context handoff.",
      },
    };
  }
  if (current.status === "error") {
    return {
      action: "new-native-thread",
      strategy: "full_thread_summary",
      delta: false,
      text: {
        zh: "此 Provider 上次会话异常：将新建原生会话并完整交接上下文。",
        en: "This Provider's last session failed: start a new native thread with a full context handoff.",
      },
    };
  }
  if (current.status === "closed") {
    return {
      action: "first-handoff",
      strategy: "full_thread_summary",
      delta: false,
      text: {
        zh: "此 Provider 的原生会话已关闭：将重新开始并完整交接上下文。",
        en: "This Provider's native thread is closed: restart it with a full context handoff.",
      },
    };
  }
  if (!current.lastGenerationId) {
    return {
      action: "resume",
      strategy: "full_thread_summary",
      delta: false,
      text: {
        zh: "继续此 Provider 的原生会话，并交接完整上下文。",
        en: "Resume this Provider's native thread with a full context handoff.",
      },
    };
  }
  return {
    action: "resume",
    strategy: "delta_since_target_last_seen",
    delta: true,
    text: {
      zh: "继续此 Provider 的原生会话，仅交接该 Provider 尚未看到的增量上下文。",
      en: "Resume this Provider's native thread and hand off only the context it has not seen yet.",
    },
  };
}

const STRATEGY_LABELS: Record<ContextHandoffStrategy, HandoffText> = {
  delta_since_target_last_seen: { zh: "增量交接", en: "Delta handoff" },
  full_thread_summary: { zh: "完整摘要", en: "Full summary" },
};

const DELIVERY_LABELS: Record<ContextHandoffDeliveryStatus, HandoffText> = {
  pending: { zh: "待投递", en: "Delivery pending" },
  inline: { zh: "随消息内联", en: "Delivered inline" },
  injected: { zh: "已注入上下文", en: "Injected into context" },
  failed: { zh: "投递失败", en: "Delivery failed" },
};

/** Display-only summary: strategy, coverage, omissions and delivery, never IDs. */
export function contextHandoffLabel(handoff: ContextHandoffSummary): HandoffText {
  const strategy = STRATEGY_LABELS[handoff.strategy];
  const zh = [`上下文交接 · ${strategy.zh}`, `覆盖 ${handoff.coveredGenerationCount} 轮`, `省略 ${handoff.omittedItems} 项`];
  const en = [`Context handoff · ${strategy.en}`, `${handoff.coveredGenerationCount} turns covered`, `${handoff.omittedItems} items omitted`];
  if (handoff.delivery) {
    const delivery = DELIVERY_LABELS[handoff.delivery];
    zh.push(delivery.zh);
    en.push(delivery.en);
  }
  return { zh: zh.join(" · "), en: en.join(" · ") };
}

/** Omission warning; absent when every item fit into the handoff. */
export function contextHandoffWarning(handoff: ContextHandoffSummary): HandoffText | undefined {
  if (handoff.omittedItems <= 0) return undefined;
  return {
    zh: `有 ${handoff.omittedItems} 项上下文因长度限制未交接。`,
    en: `${handoff.omittedItems} context items were omitted from the handoff due to size limits.`,
  };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function summaryOf(value: unknown): ContextHandoffSummary | undefined {
  const record = recordOf(value);
  if (!record) return undefined;
  const id = record.id;
  const strategy = record.strategy;
  const from = record.fromProviderInstanceId;
  const to = record.toProviderInstanceId;
  const covered = count(record.coveredGenerationCount);
  const omitted = count(record.omittedItems);
  if (typeof id !== "string" || !id) return undefined;
  if (typeof strategy !== "string" || !STRATEGIES.includes(strategy as ContextHandoffStrategy)) return undefined;
  if (typeof from !== "string" || !from || typeof to !== "string" || !to) return undefined;
  if (covered === undefined || omitted === undefined) return undefined;
  const delivery = record.delivery;
  if (delivery !== undefined && (typeof delivery !== "string" || !DELIVERIES.includes(delivery as ContextHandoffDeliveryStatus))) return undefined;
  return {
    id,
    strategy: strategy as ContextHandoffStrategy,
    fromProviderInstanceId: from,
    toProviderInstanceId: to,
    coveredGenerationCount: covered,
    omittedItems: omitted,
    ...(delivery === undefined ? {} : { delivery: delivery as ContextHandoffDeliveryStatus }),
  };
}

/**
 * Reads an optional handoff summary off a generation record. Older records have
 * no summary, and a legacy `{ mode, reason }` handoff stays untouched.
 */
export function readContextHandoff(value: unknown): ContextHandoffSummary | undefined {
  const record = recordOf(value);
  if (!record) return undefined;
  return summaryOf(record.contextHandoff) ?? summaryOf(record.handoff);
}

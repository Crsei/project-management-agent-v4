import type { RemoteThread } from "@agent-workspace/contracts/chat";

/**
 * Pure classification for Session notifications. The server derives
 * `sidebar.activity.status` from generations and live interactions; `completed`
 * is projected as `idle`, so completion is observed as an active state settling
 * back to idle.
 */
export type ThreadActivityStatus = RemoteThread["sidebar"]["activity"]["status"];
export type ThreadNotificationKind =
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "waiting_input"
  | "waiting_approval";

/** The smallest thread projection needed to classify a transition. */
export type ThreadActivitySnapshot = {
  remoteId: string;
  status: ThreadActivityStatus;
  generationId?: string;
};

export type ThreadNotificationSignal = ThreadActivitySnapshot & {
  kind: ThreadNotificationKind;
  /** One notification per thread, Server generation and outcome. */
  dedupeKey: string;
};

export function threadActivitySnapshot(thread: RemoteThread): ThreadActivitySnapshot {
  return {
    remoteId: thread.remoteId,
    status: thread.sidebar.activity.status,
    ...(thread.sidebar.activity.generationId ? { generationId: thread.sidebar.activity.generationId } : {}),
  };
}

function notificationKind(previous: ThreadActivitySnapshot, next: ThreadActivitySnapshot): ThreadNotificationKind | undefined {
  if (previous.status === next.status) return undefined;
  switch (next.status) {
    case "idle":
      return previous.status === "running" || previous.status === "queued" ? "completed" : undefined;
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "interrupted":
      return "interrupted";
    case "waiting_input":
      return "waiting_input";
    case "waiting_approval":
      return "waiting_approval";
    default:
      // Starting or continuing a generation is not a notification.
      return undefined;
  }
}

/**
 * Return the notification for a real transition, or undefined for the first
 * sighting of a thread, an unchanged snapshot, or a non-notifiable change.
 */
export function classifyThreadTransition(
  previous: ThreadActivitySnapshot | undefined,
  next: ThreadActivitySnapshot,
): ThreadNotificationSignal | undefined {
  if (!previous) return undefined;
  const kind = notificationKind(previous, next);
  if (!kind) return undefined;
  const generationId = next.generationId || previous.generationId || undefined;
  return {
    remoteId: next.remoteId,
    status: next.status,
    ...(generationId ? { generationId } : {}),
    kind,
    dedupeKey: `${next.remoteId}:${generationId ?? "current"}:${kind}`,
  };
}

export type ThreadNotificationDeduper = {
  /** True exactly once per thread+generation+outcome. */
  accept(signal: ThreadNotificationSignal): boolean;
};

export function createThreadNotificationDeduper(limit = 200): ThreadNotificationDeduper {
  const seen = new Set<string>();
  return {
    accept(signal) {
      if (seen.has(signal.dedupeKey)) return false;
      seen.add(signal.dedupeKey);
      if (seen.size > limit) {
        const oldest = seen.values().next();
        if (!oldest.done) seen.delete(oldest.value);
      }
      return true;
    },
  };
}

export type ThreadNotificationSuppression = {
  remoteId: string;
  /** The locally selected Session, if any. */
  activeThreadId?: string | null;
  documentVisible: boolean;
  documentFocused: boolean;
};

/**
 * The active Session only silences notifications while the user can actually
 * see it. A background tab or an unfocused window still notifies.
 */
export function shouldSuppressThreadNotification(input: ThreadNotificationSuppression): boolean {
  return !!input.activeThreadId
    && input.remoteId === input.activeThreadId
    && input.documentVisible
    && input.documentFocused;
}

type AudioContextConstructor = typeof AudioContext;

function audioContextConstructor(): AudioContextConstructor | undefined {
  if (typeof window === "undefined") return undefined;
  const scope = window as Window & { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor };
  return scope.AudioContext ?? scope.webkitAudioContext;
}

let audioContext: AudioContext | null = null;

export function notificationSoundSupported(): boolean {
  return audioContextConstructor() !== undefined;
}

function ensureAudioContext(): AudioContext | null {
  if (audioContext) return audioContext;
  const Constructor = audioContextConstructor();
  if (!Constructor) return null;
  try {
    audioContext = new Constructor();
  } catch {
    audioContext = null;
  }
  return audioContext;
}

/**
 * Must be called from a user gesture handler; browsers only allow an audio
 * context to start there. Returns false when the platform has no Web Audio.
 */
export function unlockNotificationSound(): boolean {
  const context = ensureAudioContext();
  if (!context) return false;
  if (context.state === "suspended") void context.resume().catch(() => {});
  return true;
}

/** Play a short, asset-free two-tone cue. Returns false when unavailable. */
export function playNotificationSound(): boolean {
  const context = ensureAudioContext();
  if (!context) return false;
  if (context.state === "suspended") void context.resume().catch(() => {});
  try {
    const now = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, now);
    oscillator.frequency.exponentialRampToValueAtTime(660, now + 0.18);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.26);
  } catch {
    return false;
  }
  return true;
}

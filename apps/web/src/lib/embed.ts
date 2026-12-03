/**
 * Parent-window contract for the Paseo embed. PM never trusts the frame: the
 * parent validates `event.origin` and `event.source`, and top-level PM emits
 * nothing. Messages carry no credentials or business payloads.
 */
export type PmEmbedEvent =
  | { type: "pm:ready" }
  | { type: "pm:route"; path: string }
  | { type: "pm:auth"; actorId: string }
  | { type: "pm:logout" }
  | { type: "pm:unauthorized"; status: number }
  | { type: "pm:workspace-lost" }
  | { type: "pm:error"; message: string }
  | { type: "pm:exit" };

export function isPmEmbedded(): boolean {
  return typeof window !== "undefined" && window.self !== window.top;
}

export function postPmEmbed(event: PmEmbedEvent): void {
  if (!isPmEmbedded()) return;
  window.parent.postMessage({ source: "dovspace-pm", version: 1, ...event }, window.location.origin);
}

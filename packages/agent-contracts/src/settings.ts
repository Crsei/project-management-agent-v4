import { z } from "zod";
import { interactionModeSchema, providerOptionSelectionSchema, type RemoteSettings } from "./chat.ts";

export const chatDefaultSelectionSchema = z.object({
  providerInstanceId: z.string().trim().min(1).max(256),
  model: z.string().trim().min(1).max(256),
  modelOptions: z.array(providerOptionSelectionSchema).max(100).optional(),
  interactionMode: interactionModeSchema.optional(),
}).strict();
export type ChatDefaultSelection = z.infer<typeof chatDefaultSelectionSchema>;
/** New sessions copy the most recent valid thread selection once at creation. */
export type ChatDefaultsResponse = {
  selection: ChatDefaultSelection | null;
};

/** An unset conversation is configurable, but cannot send until a pair is saved. */
export const UNSELECTED_THREAD_SETTINGS: Readonly<RemoteSettings> = Object.freeze({
  providerInstanceId: "",
  model: "",
  systemPrompt: "",
  temperature: 1,
});

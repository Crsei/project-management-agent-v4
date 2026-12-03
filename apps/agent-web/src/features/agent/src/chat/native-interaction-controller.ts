import { useCallback, useEffect, useRef, useState } from "react";
import type { GenerationOutputStatus, NativeInteractionResponse, NativeOutputItem } from "@agent-workspace/contracts/output";
import { WorkspaceClientError } from "@agent-workspace/client-runtime";
import { workspaceClient } from "../network";
import { clampIndex, isInteractionComplete, mergeQuestionAnswers } from "./native-interaction-model";
import { canRespondToInteraction, isGenerationActive, isItemActive } from "./output-presenter";

type AnswerMap = Record<string, string | string[]>;
type TextMap = Record<string, string>;

/**
 * Shared submit/selection state for an actionable native request. The inline
 * history card and the composer-attached card must use the same protocol; only
 * their presentation differs.
 */
export function useNativeInteractionController(
  generationId: string,
  item: NativeOutputItem,
  generationStatus: GenerationOutputStatus,
  options?: { keyboard?: boolean },
) {
  const request = item.request;
  const questions = request?.questions ?? [];
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [freeText, setFreeText] = useState<TextMap>({});
  const [questionIndex, setQuestionIndex] = useState(0);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState<"answer" | "cancel">();
  const [closed, setClosed] = useState(false);
  const [error, setError] = useState<string>();
  const advanceTimer = useRef<number | undefined>(undefined);
  const active = isItemActive(item) && isGenerationActive(generationStatus);
  const index = clampIndex(questionIndex, questions.length);
  const current = questions[index];
  const enabled = canRespondToInteraction(item, generationStatus) && !submitted && !closed;
  const complete = isInteractionComplete(questions, answers, freeText);

  useEffect(() => {
    if (!request?.respondable || !active) { setAnswers({}); setFreeText({}); }
  }, [request?.respondable, request?.id, active]);
  useEffect(() => {
    setQuestionIndex(0); setSubmitted(undefined); setClosed(false); setError(undefined);
  }, [request?.id]);
  useEffect(() => () => {
    if (advanceTimer.current !== undefined) window.clearTimeout(advanceTimer.current);
  }, []);

  const submit = useCallback(async (response: NativeInteractionResponse) => {
    if (!request || !enabled || pending) return;
    setPending(true); setError(undefined);
    try {
      await workspaceClient.json(`/api/chat/generations/${encodeURIComponent(generationId)}/requests/${encodeURIComponent(request.id)}/respond`, { method: "POST", body: JSON.stringify(response) });
      setAnswers({}); setFreeText({}); setSubmitted(response.cancelled ? "cancel" : "answer");
    } catch (cause) {
      if (cause instanceof WorkspaceClientError && cause.code === "native_interaction_closed") {
        setAnswers({}); setFreeText({}); setClosed(true);
      }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setPending(false); }
  }, [generationId, pending, request, enabled]);

  const goTo = useCallback((next: number) => {
    if (advanceTimer.current !== undefined) window.clearTimeout(advanceTimer.current);
    advanceTimer.current = undefined;
    setQuestionIndex(clampIndex(next, questions.length));
  }, [questions.length]);

  const selectOption = useCallback((optionId: string) => {
    if (!enabled || !current) return;
    if (current.multiple) {
      setAnswers(previous => {
        const existing = Array.isArray(previous[current.id]) ? previous[current.id] as string[] : [];
        return { ...previous, [current.id]: existing.includes(optionId) ? existing.filter(id => id !== optionId) : [...existing, optionId] };
      });
      return;
    }
    setFreeText(previous => ({ ...previous, [current.id]: "" }));
    setAnswers(previous => ({ ...previous, [current.id]: optionId }));
    // Keep the provider's question order; advance only when another question remains.
    if (index < questions.length - 1) {
      if (advanceTimer.current !== undefined) window.clearTimeout(advanceTimer.current);
      advanceTimer.current = window.setTimeout(() => {
        advanceTimer.current = undefined;
        setQuestionIndex(value => clampIndex(value + 1, questions.length));
      }, 200);
    }
  }, [enabled, current, index, questions.length]);

  const setFreeTextAnswer = useCallback((questionId: string, value: string) => {
    setFreeText(previous => ({ ...previous, [questionId]: value }));
    if (value && !current?.multiple) setAnswers(previous => ({ ...previous, [questionId]: "" }));
  }, [current?.multiple]);

  const submitAnswers = useCallback(async () => {
    if (!complete) return;
    await submit({ answers: mergeQuestionAnswers(questions, answers, freeText) });
  }, [answers, complete, freeText, questions, submit]);

  useEffect(() => {
    if (!enabled || !current || options?.keyboard === false) return;
    const handler = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable=true]")) return;
      const digit = Number.parseInt(event.key, 10);
      if (Number.isNaN(digit) || digit < 1 || digit > 9) return;
      const option = current.options?.[digit - 1];
      if (!option) return;
      event.preventDefault();
      selectOption(option.id);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [enabled, current, selectOption, options?.keyboard]);

  return {
    request, questions, current, index, answers, freeText, active, enabled, complete,
    pending, submitted, closed, error, submit, submitAnswers, goTo, selectOption, setFreeTextAnswer,
  };
}

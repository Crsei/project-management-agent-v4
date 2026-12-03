import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import type { GenerationOutputStatus, NativeOutputItem } from "@agent-workspace/contracts/output";
import { useI18n } from "@pm/ui/lib/i18n-provider";
import { useAgentText } from "../i18n";
import { Markdown } from "./markdown";
import { isQuestionAnswered } from "./native-interaction-model";
import { useNativeInteractionController } from "./native-interaction-controller";

/** Inline history card for a native request; the composer card owns active responses. */
export function NativeInteraction({ generationId, item, generationStatus }: { generationId: string; item: NativeOutputItem; generationStatus: GenerationOutputStatus }) {
  const t = useAgentText();
  const { locale } = useI18n();
  const interaction = useNativeInteractionController(generationId, item, generationStatus);
  const { request, questions, current, index, answers, freeText, enabled, complete,
    pending, submitted, closed, error, submit, submitAnswers, goTo, selectOption, setFreeTextAnswer } = interaction;
  if (!request) return <p>{t("请求详情不可用，无法响应。", "Request details unavailable; cannot respond.")}</p>;
  const fieldset = current && <fieldset key={current.id} disabled={!enabled || pending}>
    <legend>{current.title || t("需要回答", "Input needed")}</legend>
    <div className="native-question-prompt"><Markdown content={current.prompt} locale={locale === "en" ? "en" : "zh-CN"} /></div>
    {current.options?.length ? <div className="native-question-options" role={current.multiple ? "group" : "radiogroup"} aria-label={current.title || current.prompt}>
      {current.options.map((option, optionIndex) => {
        const selected = current.multiple
          ? Array.isArray(answers[current.id]) && (answers[current.id] as string[]).includes(option.id)
          : answers[current.id] === option.id;
        return <button key={option.id} type="button" className="native-question-option" data-selected={selected || undefined}
          role={current.multiple ? "checkbox" : "radio"} aria-checked={selected}
          disabled={!enabled || pending} onClick={() => selectOption(option.id)}>
          {optionIndex < 9 && <span className="native-option-key" aria-hidden="true">{optionIndex + 1}</span>}
          <span className="native-option-label">{option.label}{option.description && <small>{option.description}</small>}</span>
          {selected && <Check aria-hidden="true" className="native-option-check" />}
        </button>;
      })}
    </div> : null}
    {(current.allowText || !current.options?.length) && <input className="native-text-input" type={current.secret ? "password" : "text"} autoComplete="off" aria-label={current.prompt} placeholder={t("输入回答", "Type your answer")} value={freeText[current.id] ?? ""} onChange={event => {
      setFreeTextAnswer(current.id, event.target.value);
    }} />}
  </fieldset>;
  return <div className="native-interaction">
    {request.detail && <p className="native-request-detail">{request.detail}</p>}
    {!enabled && <p role="status">{submitted === "cancel" ? t("已取消回答，等待运行继续。", "Response cancelled; waiting for the run to continue.") : submitted === "answer" ? t("响应已提交，等待运行继续。", "Response submitted; waiting for the run to continue.") : request.unavailableReason || (closed || request.respondable ? t("请求已结束或过期，无法响应。", "This request has ended or expired and cannot be answered.") : t("当前请求不可响应。", "This request cannot be answered."))}</p>}
    {request.kind === "approval" && <div className="native-buttons">{request.options?.map(option => <button key={option.id} type="button" disabled={!enabled || pending} title={option.description} onClick={() => void submit({ optionId: option.id })}>{option.label}</button>)}</div>}
    {request.kind === "user_input" && <form onSubmit={event => {
      event.preventDefault();
      void submitAnswers();
    }}>
      {questions.length > 1 && <nav className="native-question-progress" aria-label={t("问题导航", "Question navigation")}>
        <button type="button" disabled={index === 0 || pending} aria-label={t("上一题", "Previous question")} onClick={() => goTo(index - 1)}><ChevronLeft aria-hidden="true" /></button>
        <span>{t(`问题 ${index + 1}/${questions.length}`, `Question ${index + 1} of ${questions.length}`)}</span>
        <button type="button" disabled={index >= questions.length - 1 || pending} aria-label={t("下一题", "Next question")} onClick={() => goTo(index + 1)}><ChevronRight aria-hidden="true" /></button>
      </nav>}
      {fieldset}
      <div className="native-interaction-actions">
        {index < questions.length - 1
          ? <button type="button" disabled={!enabled || pending || !current || !isQuestionAnswered(current, answers, freeText)} onClick={() => goTo(index + 1)}>{t("下一题", "Next question")}</button>
          : <button type="submit" disabled={!enabled || pending || !complete}>{pending ? t("提交中…", "Submitting…") : t("提交回答", "Submit answer")}</button>}
        <button type="button" disabled={!enabled || pending} onClick={() => void submit({ cancelled: true })}>{t("取消回答", "Cancel answer")}</button>
      </div>
    </form>}
    {error && <p role="alert">{t("响应未提交：", "Response not submitted: ")}{error}</p>}
  </div>;
}

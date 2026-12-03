import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  MessageCircleQuestion,
  ShieldQuestion,
} from "lucide-react";
import type { GenerationOutputStatus, NativeOutputItem } from "@agent-workspace/contracts/output";
import { useI18n } from "@pm/ui/lib/i18n-provider";
import { useAgentText } from "../i18n";
import { Markdown } from "./markdown";
import { isQuestionAnswered } from "./native-interaction-model";
import { useNativeInteractionController } from "./native-interaction-controller";
import "./composer-pending-card.css";

/**
 * Composer-attached action card for a native request. Layout follows t3code's
 * pending-user-input banner: neutral collapsible header, one question, option
 * rows with number shortcuts, then a custom answer and explicit actions.
 */
export function ComposerPendingCard({ generationId, item, generationStatus }: {
  generationId: string;
  item: NativeOutputItem;
  generationStatus: GenerationOutputStatus;
}) {
  const t = useAgentText();
  const { locale } = useI18n();
  const [collapsed, setCollapsed] = useState(false);
  const { request, questions, current, index, answers, freeText, enabled, complete,
    pending, submitted, closed, error, submit, submitAnswers, goTo, selectOption, setFreeTextAnswer } =
    useNativeInteractionController(generationId, item, generationStatus, { keyboard: !collapsed });
  if (!request) return <p className="composer-pending-card-error">{t("请求详情不可用，无法响应。", "Request details unavailable; cannot respond.")}</p>;
  const status = submitted === "cancel"
    ? t("已取消回答，等待运行继续。", "Response cancelled; waiting for the run to continue.")
    : submitted === "answer"
      ? t("响应已提交，等待运行继续。", "Response submitted; waiting for the run to continue.")
      : request.unavailableReason || (closed || request.respondable
        ? t("请求已结束或过期，无法响应。", "This request has ended or expired and cannot be answered.")
        : t("当前请求不可响应。", "This request cannot be answered."));
  const approval = request.kind === "approval";
  const Icon = approval ? ShieldQuestion : MessageCircleQuestion;
  const heading = approval ? request.title : current?.title || request.title || t("需要回答", "Input needed");
  return <section className="composer-pending-card" data-kind={request.kind} data-collapsed={collapsed || undefined} aria-label={heading}>
    <button type="button" className="composer-pending-card-header" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
      <Icon aria-hidden="true" className="composer-pending-card-icon" />
      <span className="composer-pending-card-title">{heading}</span>
      {!approval && questions.length > 1 && <span className="composer-pending-card-count">{index + 1}/{questions.length}</span>}
      <span className="composer-pending-card-toggle">{collapsed ? <ChevronDown aria-hidden="true" /> : <ChevronUp aria-hidden="true" />}</span>
    </button>
    {!collapsed && <div className="composer-pending-card-body">
      {request.detail && <p className="composer-pending-card-detail">{request.detail}</p>}
      {!enabled && <p className="composer-pending-card-status" role="status">{status}</p>}
      {approval ? <>
        {request.options?.length ? <div className="composer-pending-card-options" role="group" aria-label={heading}>
          {request.options.map(option => <button key={option.id} type="button" className="composer-pending-card-option" disabled={!enabled || pending} title={option.description} onClick={() => void submit({ optionId: option.id })}>
            <span className="composer-pending-card-option-copy">
              <span className="composer-pending-card-option-label">{option.label}</span>
              {option.description && <span className="composer-pending-card-option-description">{option.description}</span>}
            </span>
          </button>)}
        </div> : null}
        <div className="composer-pending-card-actions">
          <button type="button" className="composer-pending-card-cancel" disabled={!enabled || pending} onClick={() => void submit({ cancelled: true })}>{t("取消", "Cancel")}</button>
        </div>
      </> : current && <>
        <div className="composer-pending-card-prompt"><Markdown content={current.prompt} locale={locale === "en" ? "en" : "zh-CN"} /></div>
        {current.multiple && <p className="composer-pending-card-hint">{t("可选择多项。", "Select one or more options.")}</p>}
        {current.options?.length ? <div className="composer-pending-card-options" role={current.multiple ? "group" : "radiogroup"} aria-label={current.title || current.prompt}>
          {current.options.map((option, optionIndex) => {
            const selected = current.multiple
              ? Array.isArray(answers[current.id]) && (answers[current.id] as string[]).includes(option.id)
              : answers[current.id] === option.id;
            return <button key={option.id} type="button" className="composer-pending-card-option" data-selected={selected || undefined}
              role={current.multiple ? "checkbox" : "radio"} aria-checked={selected}
              disabled={!enabled || pending} onClick={() => selectOption(option.id)}>
              <span className="composer-pending-card-option-copy">
                <span className="composer-pending-card-option-label">{option.label}</span>
                {option.description && <span className="composer-pending-card-option-description">{option.description}</span>}
              </span>
              {selected ? <Check aria-hidden="true" className="composer-pending-card-option-check" />
                : optionIndex < 9 ? <kbd className="composer-pending-card-option-key" aria-hidden="true">{optionIndex + 1}</kbd> : null}
            </button>;
          })}
        </div> : null}
        {(current.allowText || !current.options?.length) && <textarea className="composer-pending-card-answer" rows={2} autoComplete="off"
          aria-label={current.prompt} placeholder={t("输入回答；也可选择上方选项", "Type an answer; options above are optional")}
          value={freeText[current.id] ?? ""} disabled={!enabled || pending}
          onChange={event => setFreeTextAnswer(current.id, event.target.value)} />}
        <div className="composer-pending-card-actions">
          {index > 0 && <button type="button" className="composer-pending-card-secondary" disabled={!enabled || pending} onClick={() => goTo(index - 1)}><ChevronLeft aria-hidden="true" />{t("上一题", "Previous")}</button>}
          {index < questions.length - 1
            ? <button type="button" className="composer-pending-card-primary" disabled={!enabled || pending || !isQuestionAnswered(current, answers, freeText)} onClick={() => goTo(index + 1)}>{t("下一题", "Next")}<ChevronRight aria-hidden="true" /></button>
            : <button type="button" className="composer-pending-card-primary" disabled={!enabled || pending || !complete} onClick={() => void submitAnswers()}>{pending ? t("提交中…", "Submitting…") : t("提交回答", "Submit answer")}</button>}
          <button type="button" className="composer-pending-card-cancel" disabled={!enabled || pending} onClick={() => void submit({ cancelled: true })}>{t("取消回答", "Cancel answer")}</button>
        </div>
      </>}
      {error && <p className="composer-pending-card-error" role="alert">{t("响应未提交：", "Response not submitted: ")}{error}</p>}
    </div>}
  </section>;
}

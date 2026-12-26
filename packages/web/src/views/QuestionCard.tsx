import { text } from "@super-agent2/catalog";
import type { QuestionEntry } from "@super-agent2/protocol";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useQuestionDraft } from "../live/device-drafts.js";
import { hubApi } from "../hub/api.js";
import { Icon } from "../parts/icons.js";
import { cardAddress } from "../parts/app-path.js";

const letter = (index: number) => String.fromCharCode(65 + index);

export function QuestionCard({ entry, topic, onSubmitted, board = false, focused = false }: {
  readonly entry: QuestionEntry;
  readonly topic?: ReactNode;
  readonly board?: boolean;
  readonly focused?: boolean;
  readonly onSubmitted?: ((id: string) => void) | undefined;
}) {
  const inputGroup = useId();
  const { draft, update, clear } = useQuestionDraft(entry.id);
  useEffect(() => { if (entry.answer !== null) clear(); }, [entry.answer, clear]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [closed, setClosed] = useState<QuestionEntry["answer"]>(null);
  const reply = entry.answer ?? closed;
  if (reply?.kind === "withdrawn" || reply?.kind === "dismissed") {
    return <div>
      {topic}
      <article className={`question-card question-card--${reply.kind} conversation-interaction-card question-prompt`}>
        {entry.questions.map((question) => <p key={question.id} className="question-prompt-header question-prompt-title">{question.prompt}</p>)}
        <p role="status" className="question-prompt-closed">{reply.kind === "dismissed" ? text("question.dismissed") : text("question.withdrawn", { reason: reply.reason })}</p>
      </article>
    </div>;
  }
  if (reply !== null || submitted) return null;
  const answers = entry.questions.map((question) => draft[question.id] ?? { question: question.id, options: [], text: "" });
  const ready = entry.questions.every((question, index) => !question.required || !!answers[index]?.text.trim() || (answers[index]?.options.length ?? 0) > 0);
  const dismiss = async () => {
    if (busy) return;
    setBusy(true);
    const result = await hubApi.dismissQuestion(entry.conversation, entry.id);
    setBusy(false);
    setFailed(!result.ok);
    if (result.ok) {
      clear();
      setClosed(result.value.answer);
      if (board) onSubmitted?.(entry.id);
    }
  };
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const result = await hubApi.answerQuestions(entry.conversation, entry.id, answers);
    setBusy(false);
    setFailed(!result.ok);
    if (result.ok) {
      clear();
      setSubmitted(true);
      onSubmitted?.(entry.id);
    }
  };
  return <div className={board ? "wb-question" : undefined} data-card={board ? `question:${entry.id}` : undefined}>
    {board ? null : topic}<article className={`question-card conversation-interaction-card question-prompt${focused ? " wcard--focus" : ""}`}>
    {board ? topic : null}
    {entry.questions.map((question, index) => {
      const answer = answers[index]!;
      const typed = answer.text.trim() !== "";
      const placeholder = question.options.length ? text("question.noteOrAnswer") : text("question.answer");
      return <fieldset key={question.id} className="question-prompt-question" disabled={busy}>
        <legend className="question-prompt-header"><span className="question-prompt-title">{question.prompt}{question.required ? <span className="question-prompt-required">{` · ${text("question.required")}`}</span> : null}</span></legend>
        <div className="question-prompt-options ui-questionnaire-choices" role={question.multiple || !question.options.length ? "group" : "radiogroup"} aria-label={question.prompt}>{question.options.map((option, place) => {
          const checked = answer.options.includes(option.id);
          return <label key={option.id} className="question-prompt-option ui-questionnaire-choice" data-checked={checked ? "" : undefined}>
            <input className="ui-questionnaire-choice-input" type={question.multiple ? "checkbox" : "radio"} name={`${inputGroup}-${question.id}`} checked={checked} onChange={(event) => update({ ...answer, options: question.multiple ? event.target.checked ? [...answer.options, option.id] : answer.options.filter((id) => id !== option.id) : [option.id] })} />
            <kbd className="ui-kbd question-prompt-letter" aria-hidden="true">{letter(place)}</kbd>
            <span className="question-prompt-option-text"><span className="question-prompt-option-label">{option.label}{option.recommended ? ` · ${text("question.recommended")}` : ""}</span>{option.detail ? <small className="question-prompt-option-description">{option.detail}</small> : null}</span>
          </label>;
        })}
          <label className="question-prompt-option question-prompt-custom" data-checked={typed ? "" : undefined}>
            {question.options.length === 0 ? null : <kbd className="ui-kbd question-prompt-letter" aria-hidden="true">{letter(question.options.length)}</kbd>}
            <input className="ui-input question-prompt-custom-input" value={answer.text} aria-label={`${question.prompt} ${placeholder}`} placeholder={placeholder} onChange={(event) => update({ ...answer, text: event.target.value })} />
          </label>
        </div>
        {!question.multiple && answer.options.length > 0 ? <button type="button" className="ui-button ui-button-variant-ghost ui-button-size-sm" onClick={() => update({ ...answer, options: [] })}>{text("question.clearSelection")}</button> : null}
      </fieldset>;
    })}
    {failed ? <p role="alert" className="question-prompt-error">{text("question.failed")}</p> : null}
    <footer className="question-prompt-footer card-actions">
      <span className="question-prompt-actions">
        <button className="ui-button ui-button-variant-default ui-button-size-sm question-prompt-pill" type="button" disabled={!ready || busy} onClick={() => void submit()}>{text("question.submit")}</button>
        {board ? null : <a className="ui-button ui-button-variant-secondary ui-button-size-sm question-prompt-pill" href={cardAddress(`question:${entry.id}`)}>{text("conversation.chains.workbench")}</a>}
      </span>
    </footer>
    <button type="button" className="ui-button ui-button-variant-ghost ui-icon-button question-dismiss" aria-label={text("question.dismiss")} disabled={busy} onClick={() => void dismiss()}><Icon name="x" size={16} /></button>
  </article></div>;
}

import { text } from "@super-agent2/catalog";
import type { QuestionAnswer, QuestionEntry } from "@super-agent2/protocol";
import { useId, useState, type ReactNode } from "react";
import { hubApi } from "../hub/api.js";
import { cardAddress } from "../parts/app-path.js";
import { Icon } from "../parts/icons.js";

const letter = (index: number) => String.fromCharCode(65 + index);

export function QuestionCard({ entry, topic, onSubmitted, onReplied, board = false, focused = false }: {
  readonly entry: QuestionEntry;
  readonly topic?: ReactNode;
  readonly board?: boolean;
  readonly focused?: boolean;
  readonly onReplied?: (answer: NonNullable<QuestionEntry["answer"]>) => void;
  readonly onSubmitted?: ((id: string) => void) | undefined;
}) {
  const inputGroup = useId();
  const [draft, setDraft] = useState<Readonly<Record<string, QuestionAnswer>>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const reply = entry.answer;
  if (reply?.kind === "withdrawn") {
    return <div>
      {topic}
      <article className="question-card question-card--withdrawn conversation-interaction-card question-prompt">
        {entry.questions.map((question) => <p key={question.id} className="question-prompt-header question-prompt-title">{question.prompt}</p>)}
        <p role="status" className="question-prompt-closed">{text("question.withdrawn", { reason: reply.reason })}</p>
      </article>
    </div>;
  }
  if (reply !== null || submitted) {
    return board ? <article className="question-card question-card--replied conversation-interaction-card question-prompt">
      {topic}
      <p role="status" className="question-prompt-closed question-prompt-done"><Icon name="check" />{text("question.replied")}</p>
      {reply?.kind === "card" ? <ul className="question-prompt-answers">{entry.questions.map((question) => {
        const answer = reply.answers.find((item) => item.question === question.id);
        if (answer === undefined) return null;
        const chosen = answer.text || question.options.filter((option) => answer.options.includes(option.id)).map((option) => option.label).join("、");
        return <li key={question.id} className={chosen ? "question-prompt-section" : "question-prompt-section question-prompt-answer-skipped"}>
          <strong className="question-prompt-title">{question.prompt}</strong>
          <span className="question-prompt-answer"><kbd className="ui-kbd question-prompt-letter" data-answered={chosen ? "" : undefined} aria-hidden="true">{chosen ? <Icon name="check" /> : "–"}</kbd><span>{chosen || text("question.skipped")}</span></span>
        </li>;
      })}</ul> : reply?.kind === "message" ? <p className="question-prompt-answers">{reply.text}</p> : null}
    </article> : null;
  }
  const answers = entry.questions.map((question) => draft[question.id] ?? { question: question.id, options: [], text: "" });
  const ready = entry.questions.every((question, index) => !question.required || !!answers[index]?.text.trim() || (answers[index]?.options.length ?? 0) > 0);
  const update = (answer: QuestionAnswer) => setDraft((current) => ({ ...current, [answer.question]: answer }));
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const result = await hubApi.answerQuestions(entry.conversation, entry.id, answers);
    setBusy(false);
    setFailed(!result.ok);
    if (result.ok) {
      setSubmitted(true);
      onSubmitted?.(entry.id);
      onReplied?.({ kind: "card", answers: answers.map((answer) => ({ ...answer, text: answer.text.trim() })) });
    }
  };
  return <div className={board ? "wb-question" : undefined} data-card={board ? `question:${entry.id}` : undefined}>
    {board ? null : topic}<article className={`question-card conversation-interaction-card question-prompt${focused ? " wcard--focus" : ""}`}>
    {board ? topic : null}
    {entry.questions.map((question, index) => {
      const answer = answers[index]!;
      const typed = answer.text.trim() !== "";
      return <fieldset key={question.id} className="question-prompt-question" disabled={busy}>
        <legend className="question-prompt-header"><span className="question-prompt-title">{question.prompt}{question.required ? <span className="question-prompt-required">{` · ${text("question.required")}`}</span> : null}</span></legend>
        <div className="question-prompt-options ui-questionnaire-choices" role={question.multiple ? "group" : "radiogroup"} aria-label={question.prompt}>{question.options.map((option, place) => {
          const checked = answer.options.includes(option.id);
          return <label key={option.id} className="question-prompt-option ui-questionnaire-choice" data-checked={checked && !typed ? "" : undefined} data-disabled={typed ? "" : undefined}>
            <input className="ui-questionnaire-choice-input" type={question.multiple ? "checkbox" : "radio"} name={`${inputGroup}-${question.id}`} disabled={typed} checked={checked} onChange={(event) => update({ ...answer, options: question.multiple ? event.target.checked ? [...answer.options, option.id] : answer.options.filter((id) => id !== option.id) : [option.id] })} />
            <kbd className="ui-kbd question-prompt-letter" aria-hidden="true">{letter(place)}</kbd>
            <span className="question-prompt-option-text"><span className="question-prompt-option-label">{option.label}{option.recommended ? ` · ${text("question.recommended")}` : ""}</span>{option.detail ? <small className="question-prompt-option-description">{option.detail}</small> : null}</span>
          </label>;
        })}
          <label className="question-prompt-option question-prompt-custom" data-checked={typed ? "" : undefined}>
            <kbd className="ui-kbd question-prompt-letter" aria-hidden="true">{letter(question.options.length)}</kbd>
            <input className="ui-input question-prompt-custom-input" value={answer.text} aria-label={`${question.prompt} ${text("question.answer")}`} placeholder={text("question.answer")} onChange={(event) => update({ ...answer, text: event.target.value, options: event.target.value.trim() ? [] : answer.options })} />
          </label>
        </div>
      </fieldset>;
    })}
    {failed ? <p role="alert" className="question-prompt-error">{text("question.failed")}</p> : null}
    <footer className="question-prompt-footer card-actions">
      <span className="question-prompt-actions">
        <button className="ui-button ui-button-variant-default ui-button-size-sm question-prompt-pill" type="button" disabled={!ready || busy} onClick={() => void submit()}>{text("question.submit")}</button>
        {board ? null : <a className="ui-button ui-button-variant-secondary ui-button-size-sm question-prompt-pill" href={cardAddress(`question:${entry.id}`)}>{text("conversation.chains.workbench")}</a>}
      </span>
    </footer>
  </article></div>;
}

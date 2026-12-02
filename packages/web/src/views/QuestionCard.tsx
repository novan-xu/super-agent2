import { text } from "@super-agent2/catalog";
import type { QuestionAnswer, QuestionEntry } from "@super-agent2/protocol";
import { useId, useState, type ReactNode } from "react";
import { hubApi } from "../hub/api.js";
import { cardAddress } from "../parts/app-path.js";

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
      <article className="question-card question-card--withdrawn">
        {entry.questions.map((question) => <p key={question.id}>{question.prompt}</p>)}
        <p role="status">{text("question.withdrawn", { reason: reply.reason })}</p>
      </article>
    </div>;
  }
  if (reply !== null || submitted) {
    return board ? <article className="question-card question-card--replied">
      {topic}
      <p role="status">{text("question.replied")}</p>
      {reply?.kind === "card" ? <ul>{entry.questions.map((question) => {
        const answer = reply.answers.find((item) => item.question === question.id);
        return answer === undefined ? null : <li key={question.id}>
          <strong>{question.prompt}</strong>
          <span>{answer.text || question.options.filter((option) => answer.options.includes(option.id)).map((option) => option.label).join("、") || text("question.skipped")}</span>
        </li>;
      })}</ul> : reply?.kind === "message" ? <p>{reply.text}</p> : null}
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
    {board ? null : topic}<article className={focused ? "question-card wcard--focus" : "question-card"}>
    {board ? topic : null}
    {entry.questions.map((question, index) => {
      const answer = answers[index]!;
      return <fieldset key={question.id} disabled={busy}>
        <legend>{question.prompt}{question.required ? ` · ${text("question.required")}` : ""}</legend>
        <div className="question-options">{question.options.map((option) => <label key={option.id} className="question-option">
          <input type={question.multiple ? "checkbox" : "radio"} name={`${inputGroup}-${question.id}`} disabled={answer.text.trim() !== ""} checked={answer.options.includes(option.id)} onChange={(event) => update({ ...answer, options: question.multiple ? event.target.checked ? [...answer.options, option.id] : answer.options.filter((id) => id !== option.id) : [option.id] })} />
          <span>{option.label}{option.recommended ? ` · ${text("question.recommended")}` : ""}{option.detail ? <small>{option.detail}</small> : null}</span>
        </label>)}</div>
        <input className="ui-input" data-size="md" value={answer.text} aria-label={`${question.prompt} ${text("question.answer")}`} placeholder={text("question.answer")} onChange={(event) => update({ ...answer, text: event.target.value, options: event.target.value.trim() ? [] : answer.options })} />
      </fieldset>;
    })}
    <div className="card-actions">
      <button className="ui-button ui-button-variant-default ui-button-size-default" type="button" disabled={!ready || busy} onClick={() => void submit()}>{text("question.submit")}</button>
      {board ? null : <a className="ui-button ui-button-variant-ghost ui-button-size-default" href={cardAddress(`question:${entry.id}`)}>{text("conversation.chains.workbench")}</a>}
    </div>
    {failed ? <p role="alert">{text("question.failed")}</p> : null}
  </article></div>;
}

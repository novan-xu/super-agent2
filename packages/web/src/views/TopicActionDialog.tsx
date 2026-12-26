import { text } from "@super-agent2/catalog";
import type { Conversation } from "@super-agent2/protocol";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../parts/icons.js";
import { newTopicOption, type TopicActions, type TopicEdit, titleOf } from "./TopicActions.js";
import { TopicChooser, type TopicChoiceRows } from "./TopicBrowser.js";

type Operation = "rename" | "archive" | "merge" | "undoMerge" | "move";
const operationText = {
  rename: "conversation.rename",
  archive: "conversation.archive",
  merge: "conversation.merge",
  undoMerge: "conversation.undoMerge",
  move: "conversation.move",
} as const;

export function TopicActionDialog({ edit, list, actions, done, ...rows }: TopicChoiceRows & {
  readonly edit: TopicEdit;
  readonly list: readonly Conversation[];
  readonly actions: TopicActions;
  readonly done: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [operation, setOperation] = useState<Operation | null>(edit.message === undefined ? null : "move");
  const [title, setTitle] = useState(edit.topic?.title ?? "");
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  const chooser = useRef<HTMLDialogElement>(null);
  const choosing = operation === "merge" || operation === "move";
  const source = edit.message === undefined ? edit.topic.id : edit.source;
  const label = operation === null ? titleOf(edit.topic) : text(operationText[operation]);
  const targets = list.filter((topic) => !topic.machine && topic.id !== source && topic.mergedInto === undefined && (operation !== "merge" || !topic.mergePending));
  const mergedSources = edit.topic?.mergedSources ?? [];
  const firstMerged = mergedSources[0];
  const chosen = targets.find((topic) => topic.id === destination);
  const chosenTitle = destination === newTopicOption ? text("conversation.newTopic") : chosen && titleOf(chosen);
  const openChooser = () => { if (chooser.current?.open === false) chooser.current.showModal(); };
  const choose = (conversation: string) => {
    setDestination(conversation);
    chooser.current?.close();
  };
  const submit = async () => {
    if (operation === null || busy || (choosing && chosenTitle === undefined)) {
      return;
    }
    setBusy(true);
    const ok = operation === "rename" ? await actions.rename(source, title)
      : operation === "archive" ? await actions.archive(source)
      : operation === "merge" ? await actions.merge(source, destination)
      : operation === "undoMerge" ? await actions.undoMerge(destination, source)
      : edit.message !== undefined && await actions.move(source, edit.message, destination === newTopicOption ? null : destination);
    if (ok) {
      dialog.current?.close();
    } else {
      setBusy(false);
    }
  };
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => { if (choosing) openChooser(); }, [choosing]);

  return (<>
    <dialog className="ui-dialog-content ui-confirm-dialog topic-action-dialog" ref={dialog} aria-label={label} onClose={done}>
      <div className="dlg-in">
        <div className="dlg-head">
          <h2 className="ui-text-truncate">{label}</h2>
          <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" type="button" aria-label={text("conversation.close")} onClick={() => dialog.current?.close()}>
            <Icon name="x" />
          </button>
        </div>
        {operation === null ? (
          <div className="topic-action-options">
            <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={() => setOperation("rename")}>{text("conversation.rename")}</button>
            {edit.topic?.system || edit.topic?.mergePending ? null : (
              <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={() => setOperation("merge")}>{text("conversation.merge")}</button>
            )}
            {firstMerged === undefined || edit.topic?.mergePending ? null : (
              <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={() => { setDestination(firstMerged.id); setOperation("undoMerge"); }}>{text("conversation.undoMerge")}</button>
            )}
            {edit.topic?.topicState === "archived" ? null : (
              <button className="ui-button ui-button-variant-outline ui-button-size-default" type="button" onClick={() => setOperation("archive")}>{text("conversation.archive")}</button>
            )}
          </div>
        ) : (
          <form className="topic-action-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            {operation === "rename" ? (
              <input className="ui-input" data-size="md" aria-label={text("conversation.topicName")} value={title} maxLength={120}
                required onChange={(event) => setTitle(event.target.value)} />
            ) : operation === "archive" ? <p className="dlg-text">{titleOf(edit.topic)}</p> : operation === "undoMerge" ? (
              <select className="ui-native-select" data-size="md" aria-label={text("conversation.undoMerge")} value={destination} required
                onChange={(event) => setDestination(event.target.value)}>
                {mergedSources.map((topic) => <option key={topic.id} value={topic.id}>{titleOf(topic)}</option>)}
              </select>
            ) : (
              <button className="ui-button ui-button-variant-outline ui-button-size-default topic-destination" type="button" aria-haspopup="dialog"
                aria-label={chosenTitle === undefined ? undefined : text("conversation.destinationIs", { topic: chosenTitle })} onClick={openChooser}>
                <span className="ui-text-truncate">{chosenTitle ?? text("conversation.chooseDestination")}</span>
                <Icon name="search" size={16} />
              </button>
            )}
            <div className="dlg-actions">
              <button className="ui-button ui-button-variant-default ui-button-size-default" type="submit" disabled={busy || (choosing && chosenTitle === undefined)}>{text(operationText[operation])}</button>
            </div>
          </form>
        )}
      </div>
    </dialog>
    {choosing ? <TopicChooser {...rows} dialog={chooser} topics={targets} chosen={destination} choose={choose}
      create={operation === "move" ? () => choose(newTopicOption) : undefined} /> : null}
  </>);
}

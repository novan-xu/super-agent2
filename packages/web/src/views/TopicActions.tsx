import { text } from "@super-agent2/catalog";
import type { Conversation, TopicMove } from "@super-agent2/protocol";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../parts/icons.js";

export interface TopicActions {
  rename(source: string, title: string): Promise<boolean>;
  archive(source: string): Promise<boolean>;
  merge(source: string, destination: string): Promise<boolean>;
  undoMerge(source: string, destination: string): Promise<boolean>;
  move(source: string, message: string, destination: TopicMove["destination"]): Promise<boolean>;
}

export const newTopicOption = ":new";

export type TopicEdit = { readonly topic: Conversation; readonly message?: never } | { readonly topic?: never; readonly source: string; readonly message: string };

export function titleOf(topic: { readonly title: string } | undefined): string {
  return topic?.title || text("conversation.untitled");
}

export function TopicActionButton({ topic, edit }: { readonly topic: Conversation; readonly edit: (topic: TopicEdit) => void }) {
  return (
    <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button topic-actions-button" type="button" aria-haspopup="dialog"
      aria-label={text("conversation.actionsFor", { topic: titleOf(topic) })} onClick={() => edit({ topic })}>
      <Icon name="more" size={16} />
    </button>
  );
}

export function NewTopicDialog({ create, done }: {
  readonly create: (title: string) => Promise<boolean>;
  readonly done: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="ui-dialog-content ui-confirm-dialog topic-action-dialog" ref={dialog} aria-label={text("conversation.newTopic")} onClose={done}>
    <div className="dlg-in">
      <div className="dlg-head">
        <h2>{text("conversation.newTopic")}</h2>
        <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" type="button" aria-label={text("conversation.close")} onClick={() => dialog.current?.close()}><Icon name="x" /></button>
      </div>
      <form className="topic-action-form" onSubmit={async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        if (await create(title.trim())) dialog.current?.close();
        else setBusy(false);
      }}>
        <input className="ui-input" data-size="md" aria-label={text("conversation.topicName")} value={title} maxLength={120}
          placeholder={text("conversation.topicName")} onChange={(event) => setTitle(event.target.value)} />
        <div className="dlg-actions"><button className="ui-button ui-button-variant-default ui-button-size-default" type="submit" disabled={busy}>{text("conversation.newTopic")}</button></div>
      </form>
    </div>
  </dialog>;
}

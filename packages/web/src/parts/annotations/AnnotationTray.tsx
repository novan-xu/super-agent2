import { text } from "@super-agent2/catalog";
import { useState } from "react";
import { attachmentPath } from "../../hub/api.js";
import { replaceGroup, type AnnotationGroup, type Point } from "../../live/annotations.js";
import { Icon } from "../icons.js";
import { AnnotationDialog } from "./AnnotationDialog.js";
import { useImageEditor } from "./AnnotationHost.js";
import { NotePopup } from "./NotePopup.js";

export function AnnotationTray({ draftKey, groups, disabled }: { draftKey: string; groups: AnnotationGroup[]; disabled: boolean }) {
  const editImage = useImageEditor();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<{ number: number; anchor: Point }>();
  const count = groups.reduce((sum, group) => sum + group.marks.length, 0);
  const editGroup = groups.find(group => group.marks.some(mark => mark.number === editing?.number));
  const editMark = editGroup?.marks.find(mark => mark.number === editing?.number);
  if (!count) return null;
  const close = () => { setEditing(undefined); setOpen(false); };
  const remove = (group: AnnotationGroup, number: number) => {
    replaceGroup(draftKey, { ...group, png: undefined, marks: group.marks.filter(mark => mark.number !== number) });
    if (count === 1) close();
  };
  return <>
    <button type="button" className="ann-pill" disabled={disabled} onClick={() => setOpen(true)}><Icon name="chat" size={16} />
      {text("annotation.pill", { count, sources: groups.length })}</button>
    {open && <AnnotationDialog sheet title={text("annotation.tray")} close={close}>
      <header className="ann-header"><Icon name="chat" /><strong>{text("annotation.tray")}</strong>
        <button type="button" onClick={close} aria-label={text("viewer.close")}><Icon name="x" /></button></header>
      <div className="ann-groups">{groups.map(group => <section key={group.source}>
        <header><img src={attachmentPath(group.original)} alt="" /><strong>{group.name}</strong>
          <button type="button" onClick={() => {
            close(); editImage?.({ name: group.name, mime: group.mime, size: 0, url: attachmentPath(group.original) }, draftKey, group);
          }}>{text("annotation.resume")}</button></header>
        {group.marks.map(mark => <div key={mark.number} className="ann-row">
          <span className="ann-number">{mark.number}</span><span>{mark.note}</span>
          <button type="button" onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setEditing({ number: mark.number, anchor: { x: rect.left, y: rect.bottom } });
          }}>{text("annotation.edit")}</button>
          <button type="button" className="ann-remove" onClick={() => remove(group, mark.number)}>{text("annotation.delete")}</button>
        </div>)}
      </section>)}</div>
      {editing && editGroup && editMark && <NotePopup initial={editMark.note} anchor={editing.anchor} number={editing.number} cancel={() => setEditing(undefined)}
        save={note => { replaceGroup(draftKey, { ...editGroup, marks: editGroup.marks.map(mark => mark.number === editing.number ? { ...mark, note } : mark) }); setEditing(undefined); }} />}
    </AnnotationDialog>}
  </>;
}

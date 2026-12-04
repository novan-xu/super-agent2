import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function AnnotationDialog({ title, sheet, close, children }: {
  title: string; sheet?: boolean; close: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} aria-label={title} className={sheet ? "ann-dialog ann-sheet" : "ann-dialog"}
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); close(); }}>
    {children}
  </dialog>, document.body);
}

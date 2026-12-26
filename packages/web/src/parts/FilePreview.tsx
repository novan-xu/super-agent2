import { createContext, type ReactNode, useContext } from "react";
import { type MediaView, type ViewFile } from "../live/file-preview.js";
import { addressPath, type Address, browserAddress } from "./route.js";
import { chunk, lazyView } from "./lazy.js";
import { TicketPopup } from "./TicketPopup.js";

export const fileViewerChunk = chunk(() => import("./FileViewer.js").then((module) => module.FileViewer));
const FileViewer = lazyView(fileViewerChunk, <div className="view-pending" aria-busy="true" />);

type ShowPreview = (files: readonly ViewFile[], index: number) => void;
const PreviewContext = createContext<ShowPreview | undefined>(undefined);

export function useFilePreview(): ShowPreview | undefined {
  return useContext(PreviewContext);
}

export function FilePreviewProvider({ children, open }: { readonly children: ReactNode; readonly open: ShowPreview }) {
  return <PreviewContext.Provider value={open}>{children}</PreviewContext.Provider>;
}

export function FilePreviewPage({ address, files, open, close, dismiss }: {
  readonly address: Address;
  readonly files?: readonly ViewFile[] | undefined;
  readonly open: ShowPreview;
  readonly close?: (() => void) | undefined;
  readonly dismiss?: (() => void) | undefined;
}) {
  const preview = address.preview;
  if (preview === undefined) return null;
  const index = files?.findIndex(({ url }) => url === preview.file.url) ?? -1;
  const group = index < 0 ? [preview.file] : files!;
  const external = preview.standalone ? undefined : addressPath({ ...address, preview: { file: preview.file, standalone: true } });
  return <FileViewer files={group} index={Math.max(0, index)} onSelect={(selected) => open(group, selected)} close={close} dismiss={dismiss} external={external} />;
}

export function MediaPopup({ view, select, close }: { readonly view: MediaView; readonly select: (index: number) => void; readonly close: () => void }) {
  const file = view.files[view.index];
  if (file === undefined) return null;
  const external = addressPath({ ...browserAddress(), preview: { file, standalone: true } });
  return <TicketPopup className="media-popup" label={file.name} close={close} closeButton={false} onKeyDown={(event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target instanceof HTMLMediaElement) return;
    const next = view.index + (event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0);
    if (next === view.index || next < 0 || next >= view.files.length) return;
    event.preventDefault();
    select(next);
  }}>
    {(dismiss) => <FileViewer files={view.files} index={view.index} onSelect={select} dismiss={dismiss} external={external} />}
  </TicketPopup>;
}
